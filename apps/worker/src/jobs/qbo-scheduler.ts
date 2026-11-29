import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  EncryptedSecretEnvelopeSchema,
  QboAccountOptionSchema,
  QboCoaMappingSchema,
  decryptTenantSecret,
  encryptTenantSecret,
  type QboAccountOption,
  type QboCoaMapping,
  type SecretKeyring,
} from '@openmechanic/contracts';
import { withTenantTx } from '@openmechanic/db';
import {
  assertTransitionRepairOrder,
  calculateInvoiceBalance,
} from '@openmechanic/finance';
import {
  AccountingAdapterError,
  QuickBooksAdapter,
  refreshOAuthTokens,
} from '../../../adapters/src/providers/accounting.js';

export interface QboDailyCandidateRow {
  shop_id: string;
  timezone: string;
  daily_sync_hour_local: number;
  last_auto_sync_at: string | null;
}

export interface QboAutoSyncOutcome {
  shop_id: string;
  status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'SKIPPED';
  synced_count: number;
  failed_count: number;
  recorded_payments: number;
  error_message: string | null;
}

export interface RunDueQboAutoSyncsResult {
  candidates_checked: number;
  synced_shops: number;
  failed_shops: number;
  outcomes: QboAutoSyncOutcome[];
}

function getLocalDateAndHour(
  date: Date,
  timeZone: string | null | undefined,
): { dateKey: string; hour: number } {
  const tz = timeZone && timeZone.trim() ? timeZone.trim() : 'America/Los_Angeles';
  const formatWithTz = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
    return {
      dateKey: `${get('year')}-${get('month')}-${get('day')}`,
      hour: Number.parseInt(get('hour'), 10) || 0,
    };
  };
  try {
    return formatWithTz(tz);
  } catch {
    return formatWithTz('America/Los_Angeles');
  }
}

/**
 * Pure local-timezone daily scheduler guard:
 * due iff localHour >= dailySyncHourLocal AND lastAutoSyncAt is null or from an earlier local calendar day.
 */
export function isShopDueForDailyQboSync(input: {
  now: Date;
  timeZone?: string | null;
  dailySyncHourLocal: number;
  lastAutoSyncAt?: Date | string | null;
}): boolean {
  const nowLocal = getLocalDateAndHour(input.now, input.timeZone);
  if (nowLocal.hour < input.dailySyncHourLocal) {
    return false;
  }
  if (!input.lastAutoSyncAt) {
    return true;
  }
  const lastDate =
    input.lastAutoSyncAt instanceof Date
      ? input.lastAutoSyncAt
      : new Date(input.lastAutoSyncAt);
  if (Number.isNaN(lastDate.getTime())) {
    return true;
  }
  const lastLocal = getLocalDateAndHour(lastDate, input.timeZone);
  return lastLocal.dateKey < nowLocal.dateKey;
}

function toBigInt(val: unknown): bigint {
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return BigInt(Math.trunc(val));
  if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) return BigInt(val.trim());
  return 0n;
}

function redactTokenErrorMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(access_token|refresh_token|client_secret)=[^&\s]+/gi, '$1=[REDACTED]')
    .slice(0, 500);
}

/**
 * Background QBO daily auto-sync worker job.
 * Zero PG locks are held over Intuit HTTPS I/O (Short Read Tx -> HTTPS I/O -> Short Commit Tx).
 */
export async function runDueQboAutoSyncs(
  pool: Pool,
  options: {
    now?: Date;
    fetchFn?: typeof fetch;
    keyring?: SecretKeyring;
    qboClientId?: string | null;
    qboClientSecret?: string | null;
    limit?: number;
  } = {},
): Promise<RunDueQboAutoSyncsResult> {
  if (!options.keyring) {
    return { candidates_checked: 0, synced_shops: 0, failed_shops: 0, outcomes: [] };
  }

  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(25, Math.trunc(options.limit ?? 10)));
  const candRes = await pool.query<QboDailyCandidateRow>(
    `SELECT shop_id, timezone, daily_sync_hour_local, last_auto_sync_at
     FROM public.list_qbo_daily_sync_candidates()`,
  );

  const dueCandidates = candRes.rows
    .filter((row) =>
      isShopDueForDailyQboSync({
        now,
        timeZone: row.timezone,
        dailySyncHourLocal: Number(row.daily_sync_hour_local),
        lastAutoSyncAt: row.last_auto_sync_at,
      }),
    )
    .slice(0, limit);

  const qbo = new QuickBooksAdapter({ fetchFn: options.fetchFn });
  const outcomes: QboAutoSyncOutcome[] = [];
  let syncedShops = 0;
  let failedShops = 0;

  for (const cand of dueCandidates) {
    try {
      // Phase 1: Short tenant-isolated read transaction
      const phase1 = await withTenantTx(pool, cand.shop_id, 'system-qbo-worker', async (client: PoolClient) => {
        const intRes = await client.query<{
          encrypted_config_jsonb: unknown;
          is_active: boolean;
        }>(
          `SELECT encrypted_config_jsonb, is_active
           FROM public.shop_integrations
           WHERE shop_id = $1 AND provider = 'quickbooks'`,
          [cand.shop_id],
        );
        const intRow = intRes.rows[0];
        if (!intRow || !intRow.is_active || !intRow.encrypted_config_jsonb) {
          return { skipReason: 'QuickBooks integration is disconnected or unconfigured' } as const;
        }
        const envelope = EncryptedSecretEnvelopeSchema.parse(intRow.encrypted_config_jsonb);
        const credsBag = JSON.parse(
          decryptTenantSecret(envelope, {
            keyring: options.keyring!,
            shopId: cand.shop_id,
            entityId: 'shop',
          }),
        ) as Record<string, string>;

        if (credsBag.reconnect_required === 'true') {
          return { skipReason: 'QuickBooks reconnect required before auto-sync' } as const;
        }
        const accessToken = (credsBag.access_token || credsBag.accessToken || '').trim();
        const refreshToken = (credsBag.refresh_token || credsBag.refreshToken || '').trim();
        const realmId = (credsBag.realm_id || credsBag.realmId || '').trim();
        if (!accessToken || !realmId) {
          return { skipReason: 'Missing QBO access_token or realm_id' } as const;
        }

        const actorRes = await client.query<{ user_id: string }>(
          `SELECT user_id FROM public.user_shop_roles
           WHERE shop_id = $1
           ORDER BY created_at ASC
           LIMIT 1`,
          [cand.shop_id],
        );
        const actorUserId = actorRes.rows[0]?.user_id ?? null;

        const settingsRes = await client.query<{
          coa_mapping_jsonb: unknown;
          cached_accounts_jsonb: unknown;
          last_auto_sync_at: string | null;
        }>(
          `SELECT coa_mapping_jsonb, cached_accounts_jsonb, last_auto_sync_at
           FROM public.qbo_sync_settings
           WHERE shop_id = $1`,
          [cand.shop_id],
        );
        const sRow = settingsRes.rows[0];
        const coaMapping: QboCoaMapping = QboCoaMappingSchema.parse(sRow?.coa_mapping_jsonb ?? {});
        const cachedAccounts: QboAccountOption[] = Array.isArray(sRow?.cached_accounts_jsonb)
          ? sRow!.cached_accounts_jsonb.map((a) => QboAccountOptionSchema.parse(a))
          : [];

        const invoicesRes = await client.query<Record<string, unknown>>(
          `SELECT i.*, c.id AS cust_id, c.first_name, c.last_name, c.company_name
           FROM public.invoices i
           JOIN public.repair_orders ro ON ro.id = i.ro_id
           JOIN public.customers c ON c.id = ro.customer_id
           LEFT JOIN public.accounting_sync_records asr
             ON asr.shop_id = i.shop_id AND asr.provider = 'quickbooks'
            AND asr.entity_type = 'INVOICE' AND asr.local_entity_id = i.id
           WHERE i.shop_id = $1
             AND (asr.id IS NULL OR asr.status = 'FAILED')
           ORDER BY i.finalized_at ASC
           LIMIT 25`,
          [cand.shop_id],
        );

        const invoiceIds = invoicesRes.rows.map((r) => String(r.id));
        const linesByInv = new Map<string, Array<Record<string, unknown>>>();
        if (invoiceIds.length > 0) {
          const lineRes = await client.query<Record<string, unknown>>(
            `SELECT li.*, i.id AS invoice_id
             FROM public.invoices i
             JOIN public.line_items li ON li.ro_id = i.ro_id
             JOIN public.jobs j ON j.id = li.job_id
             WHERE i.id = ANY($1::uuid[])
               AND j.approval_status NOT IN ('DECLINED', 'DEFERRED')
             ORDER BY li.sort_order ASC`,
            [invoiceIds],
          );
          for (const lr of lineRes.rows) {
            const invId = String(lr.invoice_id);
            const list = linesByInv.get(invId) ?? [];
            list.push(lr);
            linesByInv.set(invId, list);
          }
        }

        const existingMapRes = await client.query<{
          entity_type: string;
          local_entity_id: string;
          external_id: string | null;
          sync_token: string | null;
        }>(
          `SELECT entity_type, local_entity_id, external_id, sync_token
           FROM public.accounting_sync_records
           WHERE shop_id = $1 AND provider = 'quickbooks'`,
          [cand.shop_id],
        );

        return {
          skipReason: null,
          credsBag,
          accessToken,
          refreshToken,
          realmId,
          sandbox: (credsBag.environment ?? '').toLowerCase() === 'sandbox',
          accessTokenExpiresAt: credsBag.access_token_expires_at ?? null,
          actorUserId,
          coaMapping,
          cachedAccounts,
          lastAutoSyncAt: sRow?.last_auto_sync_at ?? null,
          invoices: invoicesRes.rows,
          linesByInv,
          existingMap: existingMapRes.rows,
        } as const;
      });

      if (phase1.skipReason) {
        outcomes.push({
          shop_id: cand.shop_id,
          status: 'SKIPPED',
          synced_count: 0,
          failed_count: 0,
          recorded_payments: 0,
          error_message: phase1.skipReason,
        });
        continue;
      }

      // Phase 2: Token refresh + Intuit HTTPS I/O completely OUTSIDE any PG transaction
      let activeAccessToken = phase1.accessToken;
      let activeRefreshToken = phase1.refreshToken;
      const clientId = (phase1.credsBag.client_id || options.qboClientId || '').trim();
      const clientSecret = (phase1.credsBag.client_secret || options.qboClientSecret || '').trim();

      const expMs = phase1.accessTokenExpiresAt ? Date.parse(phase1.accessTokenExpiresAt) : Number.NaN;
      const needsRefresh =
        Boolean(activeRefreshToken && clientId && clientSecret) &&
        (!Number.isNaN(expMs) && expMs <= now.getTime() + 5 * 60_000);

      if (needsRefresh) {
        try {
          const refreshed = await refreshOAuthTokens({
            clientId,
            clientSecret,
            refreshToken: activeRefreshToken,
            fetchFn: options.fetchFn,
          });
          activeAccessToken = refreshed.accessToken;
          activeRefreshToken = refreshed.refreshToken;
          const nextAccessExp = new Date(now.getTime() + refreshed.expiresIn * 1000).toISOString();
          const nextRefreshExp = new Date(
            now.getTime() + refreshed.xRefreshTokenExpiresIn * 1000,
          ).toISOString();

          await withTenantTx(pool, cand.shop_id, 'system-qbo-worker', async (client) => {
            const cur = await client.query<{ encrypted_config_jsonb: unknown }>(
              `SELECT encrypted_config_jsonb FROM public.shop_integrations
               WHERE shop_id = $1 AND provider = 'quickbooks' FOR UPDATE`,
              [cand.shop_id],
            );
            const curBag = cur.rows[0]?.encrypted_config_jsonb
              ? (JSON.parse(
                  decryptTenantSecret(EncryptedSecretEnvelopeSchema.parse(cur.rows[0].encrypted_config_jsonb), {
                    keyring: options.keyring!,
                    shopId: cand.shop_id,
                    entityId: 'shop',
                  }),
                ) as Record<string, string>)
              : {};
            const merged: Record<string, string> = {
              ...curBag,
              access_token: activeAccessToken,
              refresh_token: activeRefreshToken,
              access_token_expires_at: nextAccessExp,
              refresh_token_expires_at: nextRefreshExp,
              reconnect_required: 'false',
            };
            delete merged.last_refresh_error;
            const env = encryptTenantSecret(JSON.stringify(merged), {
              keyring: options.keyring!,
              shopId: cand.shop_id,
              entityId: 'shop',
            });
            await client.query(
              `UPDATE public.shop_integrations
               SET encrypted_config_jsonb = $1::jsonb,
                   encryption_key_id = $2,
                   is_active = true,
                   last_verified_at = now(),
                   updated_at = now()
               WHERE shop_id = $3 AND provider = 'quickbooks'`,
              [JSON.stringify(env), env.encryption_key_id, cand.shop_id],
            );
          });
        } catch (err) {
          const msg = redactTokenErrorMessage(err instanceof Error ? err.message : String(err));
          const isInvalidGrant = err instanceof AccountingAdapterError && err.code === 'QBO_INVALID_GRANT';
          await withTenantTx(pool, cand.shop_id, 'system-qbo-worker', async (client) => {
            if (isInvalidGrant) {
              const cur = await client.query<{ encrypted_config_jsonb: unknown }>(
                `SELECT encrypted_config_jsonb FROM public.shop_integrations
                 WHERE shop_id = $1 AND provider = 'quickbooks' FOR UPDATE`,
                [cand.shop_id],
              );
              const curBag = cur.rows[0]?.encrypted_config_jsonb
                ? (JSON.parse(
                    decryptTenantSecret(EncryptedSecretEnvelopeSchema.parse(cur.rows[0].encrypted_config_jsonb), {
                      keyring: options.keyring!,
                      shopId: cand.shop_id,
                      entityId: 'shop',
                    }),
                  ) as Record<string, string>)
                : {};
              delete curBag.access_token;
              delete curBag.accessToken;
              delete curBag.refresh_token;
              delete curBag.refreshToken;
              curBag.reconnect_required = 'true';
              curBag.last_refresh_error = msg;
              const env = encryptTenantSecret(JSON.stringify(curBag), {
                keyring: options.keyring!,
                shopId: cand.shop_id,
                entityId: 'shop',
              });
              await client.query(
                `UPDATE public.shop_integrations
                 SET encrypted_config_jsonb = $1::jsonb,
                     is_active = false,
                     updated_at = now()
                 WHERE shop_id = $2 AND provider = 'quickbooks'`,
                [JSON.stringify(env), cand.shop_id],
              );
            }
            await client.query(
              `UPDATE public.qbo_sync_settings
               SET last_auto_sync_at = $1::timestamptz,
                   last_auto_sync_status = 'FAILED',
                   last_auto_sync_error = $2,
                   updated_at = now()
               WHERE shop_id = $3`,
              [now.toISOString(), msg, cand.shop_id],
            );
          });
          failedShops += 1;
          outcomes.push({
            shop_id: cand.shop_id,
            status: 'FAILED',
            synced_count: 0,
            failed_count: 1,
            recorded_payments: 0,
            error_message: msg,
          });
          continue;
        }
      }

      const qboCreds = {
        accessToken: activeAccessToken,
        refreshToken: activeRefreshToken || undefined,
        realmId: phase1.realmId,
        sandbox: phase1.sandbox,
        coaMapping: phase1.coaMapping,
        qboAccounts: phase1.cachedAccounts,
      };

      const pushOutcomes: Array<{
        entityType: 'INVOICE';
        localEntityId: string;
        status: 'SYNCED' | 'FAILED';
        externalId: string | null;
        syncToken: string | null;
        payloadSha256: string;
        lastError: string | null;
      }> = [];

      const custRefCache = new Map<string, string>();
      for (const inv of phase1.invoices) {
        const invId = String(inv.id);
        const custId = String(inv.cust_id ?? inv.customer_id ?? '1');
        const lines = phase1.linesByInv.get(invId) ?? [];
        const customer = {
          id: custId,
          first_name: inv.first_name,
          last_name: inv.last_name,
          company_name: inv.company_name,
        };
        try {
          let qboCustomerId = custRefCache.get(custId);
          if (!qboCustomerId) {
            const ref = await qbo.resolveCustomerRef(customer, qboCreds);
            qboCustomerId = ref.value;
            custRefCache.set(custId, qboCustomerId);
          }
          const synced = await qbo.syncInvoice({
            invoice: inv,
            lines,
            customer,
            creds: qboCreds,
            qboCustomerId,
          });
          pushOutcomes.push({
            entityType: 'INVOICE',
            localEntityId: invId,
            status: 'SYNCED',
            externalId: synced.externalId,
            syncToken: synced.syncToken,
            payloadSha256: synced.payloadSha256,
            lastError: null,
          });
        } catch (err) {
          const prev = phase1.existingMap.find(
            (m) => m.entity_type === 'INVOICE' && m.local_entity_id === invId,
          );
          const errMsg = redactTokenErrorMessage(err instanceof Error ? err.message : String(err));
          pushOutcomes.push({
            entityType: 'INVOICE',
            localEntityId: invId,
            status: 'FAILED',
            externalId: prev?.external_id ?? null,
            syncToken: prev?.sync_token ?? null,
            payloadSha256: createHash('sha256').update(invId).digest('hex'),
            lastError: errMsg,
          });
        }
      }

      let pulledPayments: Awaited<ReturnType<QuickBooksAdapter['pullUpdates']>>['payments'] = [];
      let pullError: string | null = null;
      try {
        const pulled = await qbo.pullUpdates({
          sinceIso: phase1.lastAutoSyncAt ?? undefined,
          creds: qboCreds,
        });
        pulledPayments = pulled.payments;
      } catch (err) {
        pullError = redactTokenErrorMessage(err instanceof Error ? err.message : String(err));
      }

      // Phase 3: Short atomic commit transaction
      const commitSummary = await withTenantTx(
        pool,
        cand.shop_id,
        phase1.actorUserId ?? 'system-qbo-worker',
        async (client) => {
          let syncedCount = 0;
          let failedCount = 0;

          for (const rec of pushOutcomes) {
            if (rec.status === 'SYNCED') syncedCount += 1;
            else failedCount += 1;

            await client.query(
              `INSERT INTO public.accounting_sync_records (
                 shop_id, provider, entity_type, local_entity_id,
                 external_id, sync_token, mode, status, payload_sha256, last_error, synced_at
               ) VALUES (
                 $1, 'quickbooks', $2, $3,
                 $4, $5, $6, $7, $8, $9, CASE WHEN $7 = 'SYNCED' THEN now() ELSE NULL END
               )
               ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO UPDATE SET
                 external_id = COALESCE(EXCLUDED.external_id, accounting_sync_records.external_id),
                 sync_token = COALESCE(EXCLUDED.sync_token, accounting_sync_records.sync_token),
                 mode = EXCLUDED.mode,
                 status = EXCLUDED.status,
                 payload_sha256 = EXCLUDED.payload_sha256,
                 last_error = EXCLUDED.last_error,
                 synced_at = COALESCE(EXCLUDED.synced_at, accounting_sync_records.synced_at),
                 updated_at = now()`,
              [
                cand.shop_id,
                rec.entityType,
                rec.localEntityId,
                rec.externalId,
                rec.syncToken,
                phase1.sandbox ? 'SANDBOX' : 'LIVE',
                rec.status,
                rec.payloadSha256,
                rec.lastError,
              ],
            );
          }

          let recordedPayments = 0;
          if (phase1.actorUserId) {
            const realmKey = phase1.realmId || 'qbo';
            for (const p of pulledPayments) {
              if (!p.qboInvoiceId || p.amountCents <= 0) continue;
              const matchRes = await client.query<{ local_entity_id: string }>(
                `SELECT local_entity_id FROM public.accounting_sync_records
                 WHERE shop_id = $1 AND provider = 'quickbooks' AND entity_type = 'INVOICE' AND external_id = $2
                 LIMIT 1`,
                [cand.shop_id, p.qboInvoiceId],
              );
              const localInvId = matchRes.rows[0]?.local_entity_id;
              if (!localInvId) continue;

              const invRes = await client.query<{
                id: string;
                ro_id: string;
                customer_id: string;
                grand_total_cents: string;
                lane_status: string;
              }>(
                `SELECT i.id, i.ro_id, ro.customer_id, i.grand_total_cents, ro.lane_status
                 FROM public.invoices i
                 JOIN public.repair_orders ro ON ro.id = i.ro_id
                 WHERE i.id = $1 AND i.shop_id = $2
                 FOR UPDATE OF i`,
                [localInvId, cand.shop_id],
              );
              const invRow = invRes.rows[0];
              if (!invRow) continue;

              const idemKey = `qbo-pull:${realmKey}:${p.externalPaymentId}`;
              const existingPay = await client.query(
                `SELECT id FROM public.payments WHERE shop_id = $1 AND idempotency_key = $2`,
                [cand.shop_id, idemKey],
              );
              if (existingPay.rows.length > 0) continue;

              await client.query(
                `INSERT INTO public.payments (
                   shop_id, invoice_id, ro_id, customer_id, idempotency_key,
                   provider, tender_type, amount_cents, tip_cents, provider_payment_id,
                   status, settled_at, created_by_user_id
                 ) VALUES ($1, $2, $3, $4, $5, 'ACH', 'FLEET_ON_ACCOUNT', $6, 0, $7, 'SETTLED', now(), $8)`,
                [
                  cand.shop_id,
                  invRow.id,
                  invRow.ro_id,
                  invRow.customer_id,
                  idemKey,
                  String(p.amountCents),
                  p.externalPaymentId,
                  phase1.actorUserId,
                ],
              );
              recordedPayments += 1;

              const payRows = (
                await client.query<{ amount_cents: string; status: string }>(
                  'SELECT amount_cents, status FROM public.payments WHERE invoice_id = $1',
                  [invRow.id],
                )
              ).rows;
              const refRows = (
                await client.query<{ amount_cents: string; status: string }>(
                  'SELECT amount_cents, status FROM public.refunds WHERE invoice_id = $1',
                  [invRow.id],
                )
              ).rows;
              const cmRows = (
                await client.query<{ total_cents: string }>(
                  'SELECT total_cents FROM public.credit_memos WHERE invoice_id = $1',
                  [invRow.id],
                )
              ).rows;

              const bal = calculateInvoiceBalance({
                grandTotalCents: toBigInt(invRow.grand_total_cents),
                payments: payRows.map((pr) => ({
                  amountCents: toBigInt(pr.amount_cents),
                  status: pr.status as 'PENDING' | 'SETTLED' | 'FAILED',
                })),
                refunds: refRows.map((rr) => ({
                  amountCents: toBigInt(rr.amount_cents),
                  status: rr.status as 'PENDING' | 'SETTLED' | 'FAILED',
                })),
                creditMemos: cmRows.map((cm) => ({ totalCents: toBigInt(cm.total_cents) })),
              });

              await client.query(
                `UPDATE public.invoices
                 SET amount_paid_cents = $1, balance_due_cents = $2, status = $3
                 WHERE id = $4`,
                [
                  bal.amountPaidCents.toString(),
                  bal.balanceDueCents.toString(),
                  bal.derivedStatus,
                  invRow.id,
                ],
              );
              if (bal.derivedStatus === 'PAID' && invRow.lane_status === 'INVOICED') {
                assertTransitionRepairOrder('INVOICED', 'CLOSED');
                await client.query(
                  `UPDATE public.repair_orders
                   SET lane_status = 'CLOSED', version = version + 1, updated_at = now()
                   WHERE id = $1`,
                  [invRow.ro_id],
                );
              }
            }
          }

          const finalStatus: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' =
            pullError || (failedCount > 0 && syncedCount === 0)
              ? 'FAILED'
              : failedCount > 0
                ? 'PARTIAL'
                : 'SUCCEEDED';
          const lastError =
            pullError ?? pushOutcomes.find((o) => o.lastError)?.lastError ?? null;

          await client.query(
            `UPDATE public.qbo_sync_settings
             SET last_auto_sync_at = $1::timestamptz,
                 last_auto_sync_status = $2,
                 last_auto_sync_error = $3,
                 updated_at = now()
             WHERE shop_id = $4`,
            [now.toISOString(), finalStatus, lastError, cand.shop_id],
          );

          return { syncedCount, failedCount, recordedPayments, finalStatus, lastError };
        },
      );

      if (commitSummary.finalStatus === 'FAILED') failedShops += 1;
      else syncedShops += 1;

      outcomes.push({
        shop_id: cand.shop_id,
        status: commitSummary.finalStatus,
        synced_count: commitSummary.syncedCount,
        failed_count: commitSummary.failedCount,
        recorded_payments: commitSummary.recordedPayments,
        error_message: commitSummary.lastError,
      });
    } catch (err) {
      failedShops += 1;
      outcomes.push({
        shop_id: cand.shop_id,
        status: 'FAILED',
        synced_count: 0,
        failed_count: 1,
        recorded_payments: 0,
        error_message: redactTokenErrorMessage(err instanceof Error ? err.message : String(err)),
      });
    }
  }

  return {
    candidates_checked: dueCandidates.length,
    synced_shops: syncedShops,
    failed_shops: failedShops,
    outcomes,
  };
}
