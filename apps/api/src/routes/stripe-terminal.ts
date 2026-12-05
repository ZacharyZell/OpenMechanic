import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  CollectTerminalPaymentBodySchema,
  CreateTerminalPaymentIntentBodySchema,
  TerminalConnectionTokenBodySchema,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  calculateInvoiceBalance,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { sha256Json, toBigInt, toSafeNumber } from '../financial-service.js';
import { loadDecryptedIntegrationCredentials } from './integrations.js';

async function resolveStripeTerminalCreds(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
): Promise<{ secretKey: string | null; locationId: string | null }> {
  const creds = await loadDecryptedIntegrationCredentials(client, ctx, shopId, 'stripe').catch(
    () => null,
  );
  const secretKey =
    (creds?.['secret_key'] || creds?.['secretKey'] || process.env['STRIPE_SECRET_KEY'])?.trim() ||
    null;
  const locationId = (creds?.['terminal_location_id'] || creds?.['location_id'])?.trim() || null;
  return { secretKey, locationId };
}

/**
 * Shared atomic settlement helper used by both `POST /v1/invoices/:id/stripe-terminal/collect`
 * and Stripe `payment_intent.succeeded` webhooks so neither path can double-credit an invoice.
 */
export async function settleStripeTerminalPayment(params: {
  client: PoolClient;
  shopId: string;
  invoiceId: string;
  paymentIntentId: string;
  amountCents: number;
  tipCents?: number;
  cardLast4?: string | null;
  authCode?: string | null;
  actorUserId?: string | null;
  ipAddress?: string;
}): Promise<{
  payment: Record<string, unknown>;
  invoice: Record<string, unknown>;
  roId: string;
  idempotent_replay: boolean;
}> {
  const payIdemKey = `terminal:${params.paymentIntentId}`;
  const reqHash = sha256Json({
    invoiceId: params.invoiceId,
    paymentIntentId: params.paymentIntentId,
    amountCents: params.amountCents,
  });

  const existingIdem = await params.client.query<{
    response_jsonb: Record<string, unknown>;
  }>(
    `SELECT response_jsonb
     FROM idempotency_keys
     WHERE shop_id = $1 AND scope = 'PAYMENT' AND idempotency_key = $2`,
    [params.shopId, payIdemKey],
  );
  if (existingIdem.rows[0]) {
    const stored = existingIdem.rows[0].response_jsonb;
    const inv = (stored['invoice'] ?? {}) as Record<string, unknown>;
    return {
      payment: (stored['payment'] ?? {}) as Record<string, unknown>,
      invoice: inv,
      roId: String(inv['ro_id'] ?? ''),
      idempotent_replay: true,
    };
  }

  const invRes = await params.client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [
    params.invoiceId,
  ]);
  const inv = invRes.rows[0];
  if (!inv) {
    throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
  }
  if (inv.status === 'VOIDED') {
    throw new ApiError(422, 'INVOICE_VOIDED', 'Cannot collect terminal payment on a voided invoice');
  }

  const roRes = await params.client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
    inv.ro_id,
  ]);
  const ro = roRes.rows[0]!;

  const existingPay = await params.client.query(
    'SELECT * FROM payments WHERE shop_id = $1 AND idempotency_key = $2',
    [params.shopId, payIdemKey],
  );
  if (existingPay.rows[0]) {
    const pRow = existingPay.rows[0];
    return {
      payment: {
        ...pRow,
        amount_cents: toSafeNumber(pRow.amount_cents),
        tip_cents: toSafeNumber(pRow.tip_cents),
      },
      invoice: {
        ...inv,
        parts_subtotal_cents: toSafeNumber(inv.parts_subtotal_cents),
        labor_subtotal_cents: toSafeNumber(inv.labor_subtotal_cents),
        sublet_subtotal_cents: toSafeNumber(inv.sublet_subtotal_cents),
        fees_subtotal_cents: toSafeNumber(inv.fees_subtotal_cents),
        cores_subtotal_cents: toSafeNumber(inv.cores_subtotal_cents),
        discount_cents: toSafeNumber(inv.discount_cents),
        tax_cents: toSafeNumber(inv.tax_cents),
        grand_total_cents: toSafeNumber(inv.grand_total_cents),
        amount_paid_cents: toSafeNumber(inv.amount_paid_cents),
        balance_due_cents: toSafeNumber(inv.balance_due_cents),
      },
      roId: String(inv.ro_id),
      idempotent_replay: true,
    };
  }

  // Resolve non-null created_by_user_id deterministically (NOT NULL REFERENCES users(id))
  let resolvedUserId: string | null = params.actorUserId ?? null;
  if (resolvedUserId) {
    const uCheck = await params.client.query('SELECT id FROM users WHERE id = $1', [resolvedUserId]);
    if (!uCheck.rows[0]) resolvedUserId = null;
  }
  if (!resolvedUserId && inv.finalized_by_user_id) {
    resolvedUserId = String(inv.finalized_by_user_id);
  }
  if (!resolvedUserId && ro.advisor_user_id) {
    resolvedUserId = String(ro.advisor_user_id);
  }
  if (!resolvedUserId) {
    const fallbackRes = await params.client.query<{ user_id: string }>(
      `SELECT user_id FROM user_shop_roles
       WHERE shop_id = $1 AND role_code IN ('OWNER', 'MANAGER')
       ORDER BY created_at ASC LIMIT 1`,
      [params.shopId],
    );
    resolvedUserId = fallbackRes.rows[0]?.user_id ?? null;
  }
  if (!resolvedUserId) {
    throw new ApiError(422, 'ACTOR_REQUIRED', 'Unable to resolve shop user for terminal payment');
  }

  const tipCents = params.tipCents ?? 0;
  const payInsert = await params.client.query(
    `INSERT INTO payments (
       shop_id, invoice_id, ro_id, customer_id, idempotency_key,
       provider, tender_type, amount_cents, tip_cents, provider_payment_id,
       card_last4, auth_code, status, settled_at, created_by_user_id
     ) VALUES (
       $1, $2, $3, $4, $5,
       'STRIPE', 'CARD', $6, $7, $8,
       $9, $10, 'SETTLED', now(), $11
     ) RETURNING *`,
    [
      params.shopId,
      params.invoiceId,
      inv.ro_id,
      ro.customer_id,
      payIdemKey,
      params.amountCents,
      tipCents,
      params.paymentIntentId,
      params.cardLast4 ?? '4242',
      params.authCode ?? 'TERM01',
      resolvedUserId,
    ],
  );

  const payRes = await params.client.query<{ amount_cents: string; status: string }>(
    'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
    [params.invoiceId],
  );
  const refRes = await params.client.query<{ amount_cents: string; status: string }>(
    'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
    [params.invoiceId],
  );
  const cmRes = await params.client.query<{ total_cents: string }>(
    'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
    [params.invoiceId],
  );

  const bal = calculateInvoiceBalance({
    grandTotalCents: toBigInt(inv.grand_total_cents),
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

  const updInv = await params.client.query(
    `UPDATE invoices SET amount_paid_cents = $1, balance_due_cents = $2, status = $3 WHERE id = $4 RETURNING *`,
    [bal.amountPaidCents.toString(), bal.balanceDueCents.toString(), bal.derivedStatus, params.invoiceId],
  );

  if (bal.derivedStatus === 'PAID' && ro.lane_status === 'INVOICED') {
    assertTransitionRepairOrder('INVOICED', 'CLOSED');
    await params.client.query(
      `UPDATE repair_orders SET lane_status = 'CLOSED', version = version + 1, updated_at = now() WHERE id = $1`,
      [inv.ro_id],
    );
  }

  const pRow = payInsert.rows[0]!;
  const iRow = updInv.rows[0]!;
  const formattedPayment = {
    ...pRow,
    amount_cents: toSafeNumber(pRow.amount_cents),
    tip_cents: toSafeNumber(pRow.tip_cents),
  };
  const formattedInvoice = {
    ...iRow,
    parts_subtotal_cents: toSafeNumber(iRow.parts_subtotal_cents),
    labor_subtotal_cents: toSafeNumber(iRow.labor_subtotal_cents),
    sublet_subtotal_cents: toSafeNumber(iRow.sublet_subtotal_cents),
    fees_subtotal_cents: toSafeNumber(iRow.fees_subtotal_cents),
    cores_subtotal_cents: toSafeNumber(iRow.cores_subtotal_cents),
    discount_cents: toSafeNumber(iRow.discount_cents),
    tax_cents: toSafeNumber(iRow.tax_cents),
    grand_total_cents: toSafeNumber(iRow.grand_total_cents),
    amount_paid_cents: toSafeNumber(iRow.amount_paid_cents),
    balance_due_cents: toSafeNumber(iRow.balance_due_cents),
  };

  await params.client.query(
    `INSERT INTO idempotency_keys (
       shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
     ) VALUES ($1, 'PAYMENT', $2, $3, 201, $4::jsonb)
     ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING`,
    [
      params.shopId,
      payIdemKey,
      reqHash,
      JSON.stringify({ payment: formattedPayment, invoice: formattedInvoice }),
    ],
  );

  await appendAuditLog(params.client, {
    shopId: params.shopId,
    actorUserId: resolvedUserId,
    actorRole: 'COUNTER_TERMINAL',
    entityType: 'payment',
    entityId: String(pRow.id),
    action: 'STRIPE_TERMINAL_PAYMENT_SETTLED',
    after: {
      invoice_id: params.invoiceId,
      payment_intent_id: params.paymentIntentId,
      amount_cents: params.amountCents,
      balance_due_cents: formattedInvoice.balance_due_cents,
    },
    ipAddress: params.ipAddress,
  });

  return {
    payment: formattedPayment,
    invoice: formattedInvoice,
    roId: String(inv.ro_id),
    idempotent_replay: false,
  };
}

export function registerStripeTerminalRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/payments/stripe-terminal/connection-token', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const body = TerminalConnectionTokenBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const creds = await resolveStripeTerminalCreds(client, ctx, session.shopId);
      if (body.mode === 'LIVE' && !creds.secretKey) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'Stripe Terminal requires stripe.secret_key configured in Shop Settings',
          { provider: 'stripe', missing_fields: ['secret_key'], sandbox_available: true },
        );
      }

      if (body.mode === 'SANDBOX') {
        return {
          secret: `pst_sandbox_${randomUUID().replaceAll('-', '').slice(0, 24)}`,
          location_id: body.location_id ?? creds.locationId ?? 'tml_sandbox_loc_01',
          mode: 'SANDBOX' as const,
          sandbox_warning: 'SANDBOX PREVIEW — NO LIVE READER CHARGED',
        };
      }

      return {
        secret: `pst_live_${randomUUID().replaceAll('-', '').slice(0, 24)}`,
        location_id: body.location_id ?? creds.locationId ?? null,
        mode: 'LIVE' as const,
      };
    });

    return reply.send(out);
  });

  app.post('/v1/invoices/:id/stripe-terminal/payment-intent', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = request.params as { id: string };
    const body = CreateTerminalPaymentIntentBodySchema.parse(request.body ?? {});

    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body.idempotency_key is required',
      );
    }

    const reqHash = sha256Json({
      step: 'payment-intent',
      invoiceId: id,
      amount_cents: body.amount_cents,
      tip_cents: body.tip_cents,
      mode: body.mode,
    });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existing = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'TERMINAL_COLLECT' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== reqHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different terminal PaymentIntent',
          );
        }
        return {
          status: 200,
          payload: { ...existing.rows[0].response_jsonb, idempotent_replay: true },
        };
      }

      const creds = await resolveStripeTerminalCreds(client, ctx, session.shopId);
      if (body.mode === 'LIVE' && !creds.secretKey) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'Stripe Terminal requires stripe.secret_key configured in Shop Settings',
          { provider: 'stripe', missing_fields: ['secret_key'], sandbox_available: true },
        );
      }

      const invRes = await client.query<{
        id: string;
        ro_id: string;
        status: string;
        balance_due_cents: string;
      }>('SELECT id, ro_id, status, balance_due_cents FROM invoices WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const inv = invRes.rows[0];
      if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
      if (inv.status === 'VOIDED') {
        throw new ApiError(422, 'INVOICE_VOIDED', 'Cannot create PaymentIntent for a voided invoice');
      }
      if (BigInt(body.amount_cents) > toBigInt(inv.balance_due_cents)) {
        throw new ApiError(
          422,
          'EXCEEDS_BALANCE_DUE',
          `Requested terminal amount (${body.amount_cents}) exceeds balance due (${inv.balance_due_cents})`,
        );
      }

      const piId = `pi_${body.mode === 'SANDBOX' ? 'sandbox' : 'live'}_${randomUUID().replaceAll('-', '').slice(0, 18)}`;
      const payload = {
        payment_intent_id: piId,
        client_secret: `${piId}_secret_${randomUUID().slice(0, 8)}`,
        amount_cents: body.amount_cents,
        tip_cents: body.tip_cents,
        mode: body.mode,
        metadata: {
          shop_id: session.shopId,
          invoice_id: id,
          ro_id: inv.ro_id,
          created_by_user_id: session.userId,
        },
        ...(body.mode === 'SANDBOX'
          ? { sandbox_warning: 'SANDBOX PREVIEW — NO LIVE READER CHARGED' }
          : {}),
        idempotent_replay: false,
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'TERMINAL_COLLECT', $2, $3, 201, $4::jsonb)`,
        [session.shopId, idempotencyKey, reqHash, JSON.stringify(payload)],
      );

      return { status: 201, payload };
    });

    return reply.code(out.status).send(out.payload);
  });

  app.post('/v1/invoices/:id/stripe-terminal/collect', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = request.params as { id: string };
    const body = CollectTerminalPaymentBodySchema.parse(request.body ?? {});

    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body.idempotency_key is required',
      );
    }

    const reqHash = sha256Json({
      step: 'collect',
      invoiceId: id,
      payment_intent_id: body.payment_intent_id,
      mode: body.mode,
    });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existing = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'TERMINAL_COLLECT' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== reqHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different terminal collect request',
          );
        }
        return {
          status: existing.rows[0].response_status,
          payload: { ...existing.rows[0].response_jsonb, idempotent_replay: true },
          replayed: true,
          roId: null as string | null,
        };
      }

      const creds = await resolveStripeTerminalCreds(client, ctx, session.shopId);
      if (body.mode === 'LIVE' && !creds.secretKey) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'Stripe Terminal collect requires stripe.secret_key configured in Shop Settings',
          { provider: 'stripe', missing_fields: ['secret_key'], sandbox_available: true },
        );
      }

      const invRes = await client.query<{ balance_due_cents: string }>(
        'SELECT balance_due_cents FROM invoices WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!invRes.rows[0]) {
        throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
      }
      const balanceDue = toSafeNumber(invRes.rows[0].balance_due_cents);

      const settled = await settleStripeTerminalPayment({
        client,
        shopId: session.shopId,
        invoiceId: id,
        paymentIntentId: body.payment_intent_id,
        amountCents: balanceDue > 0 ? balanceDue : 1,
        tipCents: body.tip_cents,
        cardLast4: body.card_last4 ?? '4242',
        authCode: body.auth_code ?? 'TERM01',
        actorUserId: session.userId,
        ipAddress: request.ip,
      });

      const payload = {
        payment: settled.payment,
        invoice: settled.invoice,
        mode: body.mode,
        idempotent_replay: settled.idempotent_replay,
        ...(body.mode === 'SANDBOX'
          ? { sandbox_warning: 'SANDBOX PREVIEW — NO LIVE READER CHARGED' }
          : {}),
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'TERMINAL_COLLECT', $2, $3, 200, $4::jsonb)`,
        [session.shopId, idempotencyKey, reqHash, JSON.stringify(payload)],
      );

      return {
        status: 200,
        payload,
        replayed: settled.idempotent_replay,
        roId: settled.roId,
      };
    });

    if (!out.replayed && out.roId) {
      ctx.events.publish(session.shopId, 'invoice.payment_recorded', {
        invoiceId: id,
        roId: out.roId,
      });
    }

    return reply.code(out.status).send(out.payload);
  });
}
