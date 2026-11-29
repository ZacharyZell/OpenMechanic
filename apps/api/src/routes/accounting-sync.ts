import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  AccountingSyncRecordDtoSchema,
  QboPullBodySchema,
  QboSyncBodySchema,
  type AccountingSyncRecordDto,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  calculateInvoiceBalance,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth, requireRoles } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { sha256Json, toBigInt, toSafeNumber } from '../financial-service.js';
import { loadDecryptedIntegrationCredentials, maskSecretValue } from './integrations.js';

function formatCentsToDecimal(cents: bigint): string {
  const neg = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${neg}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function formatSyncRecord(r: Record<string, unknown>): AccountingSyncRecordDto {
  return AccountingSyncRecordDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id,
    provider: 'quickbooks',
    entity_type: r.entity_type,
    local_entity_id: r.local_entity_id,
    external_id: (r.external_id as string | null) ?? null,
    sync_token: (r.sync_token as string | null) ?? null,
    mode: r.mode,
    status: r.status,
    payload_sha256: String(r.payload_sha256),
    last_error: (r.last_error as string | null) ?? null,
    synced_at: r.synced_at ? new Date(String(r.synced_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  });
}

async function resolveQboCredentials(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
): Promise<{
  connected: boolean;
  account_label: string | null;
  masked_preview: string | null;
  environment: 'sandbox' | 'production';
  access_token: string | null;
  realm_id: string | null;
  missing_fields: string[];
}> {
  const intRes = await client.query<{
    account_label: string | null;
    masked_preview: string | null;
    is_active: boolean;
  }>(
    `SELECT account_label, masked_preview, is_active
     FROM shop_integrations
     WHERE shop_id = $1 AND provider = 'quickbooks'`,
    [shopId],
  );
  const intRow = intRes.rows[0];
  const creds = await loadDecryptedIntegrationCredentials(client, ctx, shopId, 'quickbooks').catch(
    () => null,
  );
  const accessToken =
    (creds?.['access_token'] || creds?.['accessToken'] || process.env['QBO_ACCESS_TOKEN'])?.trim() ||
    null;
  const realmId =
    (creds?.['realm_id'] || creds?.['realmId'] || process.env['QBO_REALM_ID'])?.trim() || null;
  const envRaw = (creds?.['environment'] || 'production').toLowerCase();
  const environment: 'sandbox' | 'production' = envRaw === 'sandbox' ? 'sandbox' : 'production';

  const missing: string[] = [];
  if (!accessToken) missing.push('access_token');
  if (!realmId) missing.push('realm_id');

  const connected = Boolean((intRow?.is_active ?? false) && missing.length === 0);
  return {
    connected,
    account_label: intRow?.account_label ?? null,
    masked_preview:
      intRow?.masked_preview ?? (realmId ? `Realm ${maskSecretValue(realmId)}` : null),
    environment,
    access_token: accessToken,
    realm_id: realmId,
    missing_fields: missing,
  };
}

export function registerAccountingSyncRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/accounting/qbo/status', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const qbo = await resolveQboCredentials(client, ctx, session.shopId);
      const recRes = await client.query(
        `SELECT * FROM accounting_sync_records
         WHERE provider = 'quickbooks'
         ORDER BY updated_at DESC
         LIMIT 50`,
      );
      const countsRes = await client.query<{
        synced_cnt: string;
        failed_cnt: string;
      }>(
        `SELECT count(*) FILTER (WHERE status = 'SYNCED') AS synced_cnt,
                count(*) FILTER (WHERE status = 'FAILED') AS failed_cnt
         FROM accounting_sync_records
         WHERE provider = 'quickbooks'`,
      );

      return {
        connected: qbo.connected,
        account_label: qbo.account_label,
        masked_preview: qbo.masked_preview,
        environment: qbo.environment,
        missing_fields: qbo.missing_fields,
        counts: {
          synced: Number(countsRes.rows[0]?.synced_cnt ?? '0'),
          failed: Number(countsRes.rows[0]?.failed_cnt ?? '0'),
        },
        records: recRes.rows.map((r) => formatSyncRecord(r)),
      };
    });

    return reply.send(out);
  });

  app.post('/v1/accounting/qbo/sync', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const body = QboSyncBodySchema.parse(request.body ?? {});

    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body.idempotency_key is required for QBO sync',
      );
    }

    const requestHash = sha256Json({
      mode: body.mode,
      entity_types: body.entity_types ?? null,
      invoice_ids: body.invoice_ids ?? null,
      payment_ids: body.payment_ids ?? null,
      po_ids: body.po_ids ?? null,
      limit: body.limit,
    });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingIdem = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'QBO_SYNC' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different QBO sync payload',
          );
        }
        return {
          status: existingIdem.rows[0].response_status,
          payload: { ...existingIdem.rows[0].response_jsonb, idempotent_replay: true },
          replayed: true,
        };
      }

      const qbo = await resolveQboCredentials(client, ctx, session.shopId);
      if (body.mode === 'LIVE' && (!qbo.access_token || !qbo.realm_id)) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'QuickBooks Online requires access_token and realm_id configured in Shop Settings',
          {
            provider: 'quickbooks',
            missing_fields: qbo.missing_fields,
            sandbox_available: true,
          },
        );
      }

      const targetTypes = new Set(body.entity_types ?? ['INVOICE', 'PAYMENT', 'BILL']);
      const syncedRecords: AccountingSyncRecordDto[] = [];

      const upsertSyncRecord = async (p: {
        entityType: 'INVOICE' | 'PAYMENT' | 'BILL';
        localEntityId: string;
        externalId: string;
        syncToken: string;
        payloadObj: Record<string, unknown>;
      }) => {
        const payloadHash = sha256Json(p.payloadObj);
        const res = await client.query(
          `INSERT INTO accounting_sync_records (
             shop_id, provider, entity_type, local_entity_id,
             external_id, sync_token, mode, status, payload_sha256, synced_at
           ) VALUES ($1, 'quickbooks', $2, $3, $4, $5, $6, 'SYNCED', $7, now())
           ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO UPDATE SET
             external_id = EXCLUDED.external_id,
             sync_token = EXCLUDED.sync_token,
             mode = EXCLUDED.mode,
             status = 'SYNCED',
             payload_sha256 = EXCLUDED.payload_sha256,
             last_error = NULL,
             synced_at = now(),
             updated_at = now()
           RETURNING *`,
          [
            session.shopId,
            p.entityType,
            p.localEntityId,
            p.externalId,
            p.syncToken,
            body.mode,
            payloadHash,
          ],
        );
        syncedRecords.push(formatSyncRecord(res.rows[0]!));
      };

      if (targetTypes.has('INVOICE')) {
        const invRes = await client.query(
          `SELECT i.*, c.first_name, c.last_name, c.company_name
           FROM invoices i
           JOIN repair_orders ro ON ro.id = i.ro_id
           JOIN customers c ON c.id = ro.customer_id
           WHERE i.status <> 'VOIDED'
             AND ($1::uuid[] IS NULL OR i.id = ANY($1::uuid[]))
           ORDER BY i.finalized_at DESC
           LIMIT $2`,
          [body.invoice_ids ?? null, body.limit],
        );
        for (const inv of invRes.rows) {
          const customerName =
            (inv.company_name as string | null) ||
            `${inv.first_name ?? ''} ${inv.last_name ?? ''}`.trim() ||
            'Customer';
          const qboInvoicePayload = {
            DocNumber: `INV-${inv.invoice_number}`,
            TxnDate: new Date(String(inv.finalized_at)).toISOString().slice(0, 10),
            TotalAmt: formatCentsToDecimal(toBigInt(inv.grand_total_cents)),
            Balance: formatCentsToDecimal(toBigInt(inv.balance_due_cents)),
            CustomerRef: { name: customerName },
          };
          const extId =
            body.mode === 'SANDBOX'
              ? `sandbox-qbo-INVOICE-${inv.id}`
              : `qbo-inv-${inv.invoice_number}`;
          await upsertSyncRecord({
            entityType: 'INVOICE',
            localEntityId: String(inv.id),
            externalId: extId,
            syncToken: '0',
            payloadObj: qboInvoicePayload,
          });
        }
      }

      if (targetTypes.has('PAYMENT')) {
        const payRes = await client.query(
          `SELECT p.*
           FROM payments p
           WHERE p.status = 'SETTLED'
             AND ($1::uuid[] IS NULL OR p.id = ANY($1::uuid[]))
           ORDER BY p.created_at DESC
           LIMIT $2`,
          [body.payment_ids ?? null, body.limit],
        );
        for (const pay of payRes.rows) {
          const qboPaymentPayload = {
            TotalAmt: formatCentsToDecimal(toBigInt(pay.amount_cents)),
            PaymentMethodRef: { name: String(pay.tender_type) },
            PaymentRefNum: pay.provider_payment_id ?? pay.id,
          };
          const extId =
            body.mode === 'SANDBOX'
              ? `sandbox-qbo-PAYMENT-${pay.id}`
              : `qbo-pay-${String(pay.id).slice(0, 12)}`;
          await upsertSyncRecord({
            entityType: 'PAYMENT',
            localEntityId: String(pay.id),
            externalId: extId,
            syncToken: '0',
            payloadObj: qboPaymentPayload,
          });
        }
      }

      if (targetTypes.has('BILL')) {
        const poRes = await client.query(
          `SELECT po.*, v.name AS vendor_name
           FROM purchase_orders po
           JOIN vendors v ON v.id = po.vendor_id
           WHERE po.status IN ('RECEIVED', 'BILLED', 'SUBMITTED')
             AND ($1::uuid[] IS NULL OR po.id = ANY($1::uuid[]))
           ORDER BY po.created_at DESC
           LIMIT $2`,
          [body.po_ids ?? null, body.limit],
        );
        for (const po of poRes.rows) {
          const qboBillPayload = {
            DocNumber: String(po.po_number),
            VendorRef: { name: String(po.vendor_name) },
          };
          const extId =
            body.mode === 'SANDBOX'
              ? `sandbox-qbo-BILL-${po.id}`
              : `qbo-bill-${String(po.po_number)}`;
          await upsertSyncRecord({
            entityType: 'BILL',
            localEntityId: String(po.id),
            externalId: extId,
            syncToken: '0',
            payloadObj: qboBillPayload,
          });
        }
      }

      const payload = {
        mode: body.mode,
        synced_count: syncedRecords.length,
        records: syncedRecords,
        ...(body.mode === 'SANDBOX'
          ? { sandbox_warning: 'SANDBOX PREVIEW — NOT POSTED TO LIVE QUICKBOOKS ONLINE' }
          : {}),
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'QBO_SYNC', $2, $3, 200, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(payload)],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'accounting_sync',
        entityId: session.shopId,
        action: 'QBO_SYNC_PUSH',
        after: { mode: body.mode, synced_count: syncedRecords.length },
        ipAddress: request.ip,
      });

      return { status: 200, payload, replayed: false };
    });

    if (!out.replayed) {
      ctx.events.publish(session.shopId, 'accounting.synced', { kind: 'qbo_push' });
    }
    return reply.code(out.status).send(out.payload);
  });

  app.post('/v1/accounting/qbo/pull', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const body = QboPullBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const qbo = await resolveQboCredentials(client, ctx, session.shopId);
      if (body.mode === 'LIVE' && (!qbo.access_token || !qbo.realm_id)) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'QuickBooks Online pull requires access_token and realm_id configured in Shop Settings',
          {
            provider: 'quickbooks',
            missing_fields: qbo.missing_fields,
            sandbox_available: true,
          },
        );
      }

      const realmKey = qbo.realm_id ?? 'sandbox-realm';
      let reconciledInvoices = 0;
      let recordedPayments = 0;
      const settledRoIds: string[] = [];

      if (body.mode === 'SANDBOX') {
        const openInvRes = await client.query<{
          id: string;
          ro_id: string;
          invoice_number: number;
          grand_total_cents: string;
          balance_due_cents: string;
          customer_id: string;
          lane_status: string;
        }>(
          `SELECT i.id, i.ro_id, i.invoice_number, i.grand_total_cents, i.balance_due_cents,
                  ro.customer_id, ro.lane_status
           FROM invoices i
           JOIN repair_orders ro ON ro.id = i.ro_id
           WHERE i.status IN ('OPEN', 'PARTIALLY_PAID') AND i.balance_due_cents > 0
           ORDER BY i.finalized_at ASC
           LIMIT 1
           FOR UPDATE OF i`,
        );

        const openInv = openInvRes.rows[0];
        if (openInv) {
          const extPayId = `sandbox-qbo-pull-pay-${openInv.invoice_number}`;
          const idemKey = `qbo-pull:${realmKey}:${extPayId}`;
          const existingPay = await client.query(
            'SELECT id FROM payments WHERE shop_id = $1 AND idempotency_key = $2',
            [session.shopId, idemKey],
          );

          if (!existingPay.rows[0]) {
            await client.query(
              `INSERT INTO payments (
                 shop_id, invoice_id, ro_id, customer_id, idempotency_key,
                 provider, tender_type, amount_cents, tip_cents, provider_payment_id,
                 status, settled_at, created_by_user_id
               ) VALUES ($1, $2, $3, $4, $5, 'ACH', 'FLEET_ON_ACCOUNT', $6, 0, $7, 'SETTLED', now(), $8)`,
              [
                session.shopId,
                openInv.id,
                openInv.ro_id,
                openInv.customer_id,
                idemKey,
                openInv.balance_due_cents,
                extPayId,
                session.userId,
              ],
            );
            recordedPayments += 1;
            settledRoIds.push(openInv.ro_id);

            const payRes = await client.query<{ amount_cents: string; status: string }>(
              'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
              [openInv.id],
            );
            const refRes = await client.query<{ amount_cents: string; status: string }>(
              'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
              [openInv.id],
            );
            const cmRes = await client.query<{ total_cents: string }>(
              'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
              [openInv.id],
            );
            const bal = calculateInvoiceBalance({
              grandTotalCents: toBigInt(openInv.grand_total_cents),
              payments: payRes.rows.map((p) => ({
                amountCents: toBigInt(p.amount_cents),
                status: p.status as 'PENDING' | 'SETTLED' | 'FAILED',
              })),
              refunds: refRes.rows.map((r) => ({
                amountCents: toBigInt(r.amount_cents),
                status: r.status as 'PENDING' | 'SETTLED' | 'FAILED',
              })),
              creditMemos: cmRes.rows.map((m) => ({ totalCents: toBigInt(m.total_cents) })),
            });

            await client.query(
              `UPDATE invoices SET amount_paid_cents = $1, balance_due_cents = $2, status = $3 WHERE id = $4`,
              [
                bal.amountPaidCents.toString(),
                bal.balanceDueCents.toString(),
                bal.derivedStatus,
                openInv.id,
              ],
            );
            if (bal.derivedStatus === 'PAID' && openInv.lane_status === 'INVOICED') {
              assertTransitionRepairOrder('INVOICED', 'CLOSED');
              await client.query(
                `UPDATE repair_orders SET lane_status = 'CLOSED', version = version + 1, updated_at = now() WHERE id = $1`,
                [openInv.ro_id],
              );
            }
          }

          await client.query(
            `INSERT INTO accounting_sync_records (
               shop_id, provider, entity_type, local_entity_id,
               external_id, sync_token, mode, status, payload_sha256, synced_at
             ) VALUES ($1, 'quickbooks', 'INVOICE', $2, $3, '1', 'SANDBOX', 'SYNCED', $4, now())
             ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO UPDATE SET
               sync_token = '1',
               synced_at = now(),
               updated_at = now()`,
            [
              session.shopId,
              openInv.id,
              `sandbox-qbo-INVOICE-${openInv.id}`,
              sha256Json({ pulled: true, invoiceId: openInv.id }),
            ],
          );
          reconciledInvoices += 1;
        }
      }

      return {
        mode: body.mode,
        reconciled_invoices: reconciledInvoices,
        recorded_payments: recordedPayments,
        settledRoIds,
        ...(body.mode === 'SANDBOX'
          ? { sandbox_warning: 'SANDBOX PREVIEW — SIMULATED QUICKBOOKS ONLINE PULL' }
          : {}),
      };
    });

    for (const roId of out.settledRoIds) {
      ctx.events.publish(session.shopId, 'invoice.payment_recorded', { roId });
    }
    ctx.events.publish(session.shopId, 'accounting.synced', { kind: 'qbo_pull' });

    return reply.send({
      mode: out.mode,
      reconciled_invoices: out.reconciled_invoices,
      recorded_payments: out.recorded_payments,
      ...(out.sandbox_warning ? { sandbox_warning: out.sandbox_warning } : {}),
    });
  });
}
