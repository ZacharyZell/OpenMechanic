import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  COMPLIANCE_PROFILE_DEFAULTS,
  PaymentProviderTypeSchema,
  TenderTypeSchema,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  calculateInvoiceBalance,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  computeRoFinancialSummary,
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  sha256Json,
  toBigInt,
  toSafeNumber,
  type DbLineItemRow,
} from '../financial-service.js';
import { consumeRoPartStockAtInvoice } from '../inventory-service.js';
import { escapeCsvCellRfc4180 } from '../lib/csv.js';
import { triggerAutoSyncOnFinalize } from '../qbo-service.js';
import { harvestConfirmedFixesForRo } from '../repair-info-harvester.js';

const FinalizeInvoiceBodySchema = z.object({
  odometer_out: z.number().int().nonnegative().optional(),
});

const RecordPaymentBodySchema = z.object({
  idempotency_key: z.string().trim().min(1).optional(),
  provider: PaymentProviderTypeSchema,
  tender_type: TenderTypeSchema,
  amount_cents: z.number().int().positive(),
  tip_cents: z.number().int().nonnegative().optional().default(0),
  card_last4: z.string().length(4).nullable().optional(),
  auth_code: z.string().trim().nullable().optional(),
  provider_payment_id: z.string().trim().nullable().optional(),
});

const VoidInvoiceBodySchema = z.object({
  void_reason: z.string().trim().min(1),
});

function escapeCsvCell(val: unknown): string {
  return escapeCsvCellRfc4180(val);
}

function formatIifDate(dateInput: string | Date): string {
  const d = new Date(dateInput);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${mm}/${dd}/${yyyy}`;
}

function centsToDollars(cents: number | string | bigint): string {
  const n = typeof cents === 'bigint' ? Number(cents) : Number(cents);
  return (n / 100).toFixed(2);
}

export function registerInvoicesExportsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/invoices/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { id } = request.params as { id: string };

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const invRes = await client.query('SELECT * FROM invoices WHERE id = $1', [id]);
      const inv = invRes.rows[0];
      if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

      const payRes = await client.query('SELECT * FROM payments WHERE invoice_id = $1 ORDER BY created_at ASC', [id]);
      const cmRes = await client.query('SELECT * FROM credit_memos WHERE invoice_id = $1 ORDER BY created_at ASC', [id]);

      return {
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
        payments: payRes.rows.map((p) => ({
          ...p,
          amount_cents: toSafeNumber(p.amount_cents),
          tip_cents: toSafeNumber(p.tip_cents),
        })),
        credit_memos: cmRes.rows.map((cm) => ({
          ...cm,
          subtotal_cents: toSafeNumber(cm.subtotal_cents),
          tax_cents: toSafeNumber(cm.tax_cents),
          total_cents: toSafeNumber(cm.total_cents),
        })),
      };
    });

    return reply.send(data);
  });

  app.post('/v1/repair-orders/:id/finalize-invoice', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = request.params as { id: string };
    const body = FinalizeInvoiceBodySchema.parse(request.body ?? {});

    const invoice = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      if (ro.lane_status === 'VOIDED' || ro.lane_status === 'CLOSED') {
        throw new ApiError(422, 'RO_CANNOT_INVOICE', `Cannot finalize invoice on ${ro.lane_status} RO`);
      }

      const shopRes = await client.query(
        `SELECT * FROM shops WHERE id = $1 FOR UPDATE`,
        [session.shopId],
      );
      const shop = shopRes.rows[0]!;
      const profileDefaults =
        COMPLIANCE_PROFILE_DEFAULTS[
          shop.compliance_profile as keyof typeof COMPLIANCE_PROFILE_DEFAULTS
        ];

      const effectiveOdometerOut =
        body.odometer_out !== undefined ? body.odometer_out : (ro.odometer_out as number | null);

      if (profileDefaults.requireOdometerOut && (effectiveOdometerOut === null || effectiveOdometerOut === undefined)) {
        throw new ApiError(
          422,
          'ODOMETER_OUT_REQUIRED',
          `odometer_out is mandatory before finalizing an invoice under ${shop.compliance_profile}`,
        );
      }

      if (!ro.active_authorized_revision_id) {
        throw new ApiError(
          422,
          'BAR_AUTHORIZATION_REQUIRED',
          'Cannot finalize invoice without an authorized customer estimate revision',
        );
      }

      const revRes = await client.query('SELECT * FROM ro_revisions WHERE id = $1', [
        ro.active_authorized_revision_id,
      ]);
      const jobsRes = await client.query('SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC', [id]);
      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [id],
      );
      const authEventsRes = await client.query(
        'SELECT * FROM authorization_events WHERE ro_id = $1 ORDER BY authorized_at ASC',
        [id],
      );
      const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [ro.customer_id]);
      const vehRes = await client.query('SELECT * FROM vehicles WHERE id = $1', [ro.vehicle_id]);
      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const activeRev = revRes.rows[0];
      if (!activeRev) {
        throw new ApiError(422, 'AUTHORIZED_REVISION_MISSING', 'Authorized revision not found');
      }

      const declinedIds = new Set(
        jobsRes.rows
          .filter((j) => j.approval_status === 'DECLINED')
          .map((j) => j.id as string),
      );

      const activeAuthEvent = authEventsRes.rows
        .filter((a) => a.ro_revision_id === activeRev.id)
        .at(-1);
      const effectiveCeilingCents = toBigInt(
        activeAuthEvent?.authorized_total_cents ??
          (toBigInt(ro.promised_ceiling_cents) > 0n
            ? ro.promised_ceiling_cents
            : activeRev.authorized_ceiling_cents),
      );

      const fs = computeRoFinancialSummary({
        lines: linesRes.rows,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents: effectiveCeilingCents,
        hasActiveAuthorizedRevision: true,
        excludeDeclinedJobIds: declinedIds.size > 0 ? declinedIds : undefined,
      });

      if (fs.bar_ceiling.requires_reauthorization) {
        throw new ApiError(
          422,
          'BAR_CEILING_EXCEEDED',
          `Final total (${fs.grand_total_cents}) exceeds authorized ceiling (${fs.bar_ceiling.authorized_ceiling_cents}) by ${fs.bar_ceiling.overage_cents} cents`,
          { bar_ceiling: fs.bar_ceiling },
        );
      }

      // Consume stockroom inventory for active tracked PART lines before finalizing invoice
      await consumeRoPartStockAtInvoice({
        client,
        shopId: session.shopId,
        userId: session.userId,
        roId: id,
        lines: linesRes.rows.filter((l) => !declinedIds.has(l.job_id)),
      });

      const invoiceNumber = Math.max(
        shop.next_invoice_number as number,
        shop.invoice_number_offset as number,
      );
      await client.query('UPDATE shops SET next_invoice_number = $1 WHERE id = $2', [
        invoiceNumber + 1,
        session.shopId,
      ]);

      const statutorySnapshot = {
        ro_number: ro.ro_number,
        invoice_number: invoiceNumber,
        compliance_profile: shop.compliance_profile,
        shop_disclosures: {
          name: shop.name,
          phone: shop.phone,
          address: shop.address,
          state_code: shop.state_code,
          state_reg_label: shop.state_reg_label,
          state_reg_number: shop.state_reg_number,
          epa_number: shop.epa_number,
          warranty_terms_text: shop.warranty_terms_text,
          shop_supplies_disclosure_text: shop.shop_supplies_disclosure_text,
        },
        customer: custRes.rows[0],
        vehicle: vehRes.rows[0],
        odometer_in: ro.odometer_in,
        odometer_out: effectiveOdometerOut,
        old_parts_return_pref: ro.old_parts_return_pref,
        authorization_events: authEventsRes.rows,
        jobs: jobsRes.rows,
        line_items: linesRes.rows.filter((l) => !declinedIds.has(l.job_id)),
        financial_summary: fs,
      };

      const custRow = custRes.rows[0];
      const isFleetCustomer =
        custRow?.is_fleet === true || String(custRow?.customer_type ?? '') === 'FLEET';
      const custPaymentTerms = isFleetCustomer
        ? Number(custRow?.net_terms_days ?? custRow?.payment_terms_days ?? 0)
        : Number(custRow?.payment_terms_days ?? 0);
      const arDueDate =
        custPaymentTerms > 0
          ? new Date(Date.now() + custPaymentTerms * 86400 * 1000).toISOString()
          : null;

      // Include any pre-payments/deposits already recorded on this RO
      const prePayRes = await client.query<{ id: string; amount_cents: string; status: string }>(
        'SELECT id, amount_cents, status FROM payments WHERE ro_id = $1 AND invoice_id IS NULL',
        [id],
      );

      const bal = calculateInvoiceBalance({
        grandTotalCents: BigInt(fs.grand_total_cents),
        payments: prePayRes.rows.map((p) => ({
          amountCents: toBigInt(p.amount_cents),
          status: p.status as 'PENDING' | 'SETTLED' | 'FAILED',
        })),
        refunds: [],
        creditMemos: [],
      });

      const invInsert = await client.query(
        `INSERT INTO invoices (
           shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
           parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents,
           fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents,
           grand_total_cents, amount_paid_cents, balance_due_cents, ar_due_date,
           status, finalized_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5::jsonb,
           $6, $7, $8,
           $9, $10, $11, $12,
           $13, $14, $15, $16,
           $17, $18
         ) RETURNING *`,
        [
          session.shopId,
          id,
          invoiceNumber,
          activeRev.id,
          JSON.stringify(statutorySnapshot),
          fs.parts_subtotal_cents,
          fs.labor_subtotal_cents,
          fs.sublet_subtotal_cents,
          fs.fees_subtotal_cents,
          fs.cores_subtotal_cents,
          fs.discount_cents,
          fs.tax_cents,
          fs.grand_total_cents,
          bal.amountPaidCents.toString(),
          bal.balanceDueCents.toString(),
          arDueDate,
          bal.derivedStatus,
          session.userId,
        ],
      );
      const createdInvoice = invInsert.rows[0]!;

      if (prePayRes.rows.length > 0) {
        await client.query(
          'UPDATE payments SET invoice_id = $1 WHERE ro_id = $2 AND invoice_id IS NULL',
          [createdInvoice.id, id],
        );
      }

      // Advance RO through canonical state machine to INVOICED
      let currentLane = ro.lane_status as string;
      if (currentLane === 'IN_BAY') {
        assertTransitionRepairOrder('IN_BAY', 'QC_ROAD_TEST');
        currentLane = 'QC_ROAD_TEST';
      }
      if (currentLane === 'QC_ROAD_TEST') {
        assertTransitionRepairOrder('QC_ROAD_TEST', 'READY_PICKUP');
        currentLane = 'READY_PICKUP';
      }
      if (currentLane === 'READY_PICKUP') {
        assertTransitionRepairOrder('READY_PICKUP', 'INVOICED');
        currentLane = 'INVOICED';
      }

      await client.query(
        `UPDATE repair_orders
         SET lane_status = $1,
             odometer_out = COALESCE($2, odometer_out),
             finalized_invoice_id = $3,
             version = version + 1,
             updated_at = now()
         WHERE id = $4`,
        [currentLane, effectiveOdometerOut ?? null, createdInvoice.id, id],
      );

      if (currentLane === 'INVOICED' || currentLane === 'CLOSED') {
        await harvestConfirmedFixesForRo({
          client,
          shopId: session.shopId,
          roId: id,
          userId: session.userId,
        });
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'invoice',
        entityId: createdInvoice.id as string,
        action: 'FINALIZE_INVOICE',
        after: {
          invoice_number: invoiceNumber,
          grand_total_cents: fs.grand_total_cents,
          odometer_out: effectiveOdometerOut,
        },
        ipAddress: request.ip,
      });

      return {
        ...createdInvoice,
        parts_subtotal_cents: toSafeNumber(createdInvoice.parts_subtotal_cents),
        labor_subtotal_cents: toSafeNumber(createdInvoice.labor_subtotal_cents),
        sublet_subtotal_cents: toSafeNumber(createdInvoice.sublet_subtotal_cents),
        fees_subtotal_cents: toSafeNumber(createdInvoice.fees_subtotal_cents),
        cores_subtotal_cents: toSafeNumber(createdInvoice.cores_subtotal_cents),
        discount_cents: toSafeNumber(createdInvoice.discount_cents),
        tax_cents: toSafeNumber(createdInvoice.tax_cents),
        grand_total_cents: toSafeNumber(createdInvoice.grand_total_cents),
        amount_paid_cents: toSafeNumber(createdInvoice.amount_paid_cents),
        balance_due_cents: toSafeNumber(createdInvoice.balance_due_cents),
      };
    });

    ctx.events.publish(session.shopId, 'invoice.finalized', {
      roId: id,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
    });

    await triggerAutoSyncOnFinalize(ctx, {
      shopId: session.shopId,
      userId: session.userId,
      invoiceId: String(invoice.id),
    });

    return reply.code(201).send({ invoice });
  });

  app.post('/v1/invoices/:id/payments', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = request.params as { id: string };
    const body = RecordPaymentBodySchema.parse(request.body);
    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key || '';

    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body idempotency_key is required for payments',
      );
    }

    const requestHash = sha256Json({ invoiceId: id, ...body, idempotency_key: idempotencyKey });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingIdem = await client.query<{
        request_hash: string;
        response_status: number;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_status, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'PAYMENT' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different payment',
          );
        }
        return {
          status: existingIdem.rows[0].response_status,
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
        };
      }

      const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [id]);
      const inv = invRes.rows[0];
      if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
      if (inv.status === 'VOIDED') {
        throw new ApiError(422, 'INVOICE_VOIDED', 'Cannot record payment on a voided invoice');
      }

      const roRes = await client.query<{ customer_id: string; lane_status: string }>(
        'SELECT customer_id, lane_status FROM repair_orders WHERE id = $1 FOR UPDATE',
        [inv.ro_id],
      );
      const ro = roRes.rows[0]!;

      const payInsert = await client.query(
        `INSERT INTO payments (
           shop_id, invoice_id, ro_id, customer_id, idempotency_key,
           provider, tender_type, amount_cents, tip_cents, provider_payment_id,
           card_last4, auth_code, status, settled_at, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'SETTLED', now(), $13)
         RETURNING *`,
        [
          session.shopId,
          id,
          inv.ro_id,
          ro.customer_id,
          idempotencyKey,
          body.provider,
          body.tender_type,
          body.amount_cents,
          body.tip_cents,
          body.provider_payment_id ?? null,
          body.card_last4 ?? null,
          body.auth_code ?? null,
          session.userId,
        ],
      );

      const payRes = await client.query<{ amount_cents: string; status: string }>(
        'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
        [id],
      );
      const refRes = await client.query<{ amount_cents: string; status: string }>(
        'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
        [id],
      );
      const cmRes = await client.query<{ total_cents: string }>(
        'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
        [id],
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
        creditMemos: cmRes.rows.map((m) => ({
          totalCents: toBigInt(m.total_cents),
        })),
      });

      const updatedInv = await client.query(
        `UPDATE invoices SET amount_paid_cents = $1, balance_due_cents = $2, status = $3 WHERE id = $4 RETURNING *`,
        [
          bal.amountPaidCents.toString(),
          bal.balanceDueCents.toString(),
          bal.derivedStatus,
          id,
        ],
      );

      if (
        (bal.derivedStatus === 'PAID' || body.tender_type === 'FLEET_ON_ACCOUNT') &&
        ro.lane_status === 'INVOICED'
      ) {
        assertTransitionRepairOrder('INVOICED', 'CLOSED');
        await client.query(
          `UPDATE repair_orders SET lane_status = 'CLOSED', version = version + 1, updated_at = now() WHERE id = $1`,
          [inv.ro_id],
        );
        await harvestConfirmedFixesForRo({
          client,
          shopId: session.shopId,
          roId: String(inv.ro_id),
          userId: session.userId,
        });
      }

      const paymentRow = payInsert.rows[0]!;
      const invRow = updatedInv.rows[0]!;

      const responsePayload = {
        payment: {
          ...paymentRow,
          amount_cents: toSafeNumber(paymentRow.amount_cents),
          tip_cents: toSafeNumber(paymentRow.tip_cents),
        },
        invoice: {
          ...invRow,
          parts_subtotal_cents: toSafeNumber(invRow.parts_subtotal_cents),
          labor_subtotal_cents: toSafeNumber(invRow.labor_subtotal_cents),
          sublet_subtotal_cents: toSafeNumber(invRow.sublet_subtotal_cents),
          fees_subtotal_cents: toSafeNumber(invRow.fees_subtotal_cents),
          cores_subtotal_cents: toSafeNumber(invRow.cores_subtotal_cents),
          discount_cents: toSafeNumber(invRow.discount_cents),
          tax_cents: toSafeNumber(invRow.tax_cents),
          grand_total_cents: toSafeNumber(invRow.grand_total_cents),
          amount_paid_cents: toSafeNumber(invRow.amount_paid_cents),
          balance_due_cents: toSafeNumber(invRow.balance_due_cents),
        },
        idempotent_replay: false,
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'PAYMENT', $2, $3, 201, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
      );

      return { status: 201, payload: responsePayload, replayed: false, roId: inv.ro_id as string };
    });

    if (!out.replayed) {
      ctx.events.publish(session.shopId, 'invoice.payment_recorded', {
        invoiceId: id,
        roId: out.roId,
      });
    }

    return reply.code(out.status).send({
      ...out.payload,
      idempotent_replay: out.replayed,
    });
  });

  app.post('/v1/invoices/:id/void', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.void_refund');
    const { id } = request.params as { id: string };
    const body = VoidInvoiceBodySchema.parse(request.body);

    const invoice = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [id]);
      const inv = invRes.rows[0];
      if (!inv) throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');

      const updated = await client.query(
        `UPDATE invoices SET status = 'VOIDED', void_reason = $1 WHERE id = $2 RETURNING *`,
        [body.void_reason, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'invoice',
        entityId: id,
        action: 'VOID_INVOICE',
        before: { status: inv.status },
        after: { status: 'VOIDED', void_reason: body.void_reason },
        ipAddress: request.ip,
      });

      return updated.rows[0]!;
    });

    ctx.events.publish(session.shopId, 'invoice.voided', { invoiceId: id });
    return reply.send({ invoice });
  });

  app.get('/v1/exports/accounting.csv', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['accounting.closeout_tax', 'reports.financial_view']);

    const csv = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const invRes = await client.query(
        `SELECT i.invoice_number, i.finalized_at, i.status, i.parts_subtotal_cents,
                i.labor_subtotal_cents, i.sublet_subtotal_cents, i.fees_subtotal_cents,
                i.cores_subtotal_cents, i.discount_cents, i.tax_cents, i.grand_total_cents,
                i.amount_paid_cents, i.balance_due_cents, ro.ro_number
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         ORDER BY i.invoice_number ASC`,
      );
      const payRes = await client.query(
        `SELECT p.id, p.settled_at, p.provider, p.tender_type, p.amount_cents,
                p.tip_cents, p.status, i.invoice_number
         FROM payments p
         LEFT JOIN invoices i ON i.id = p.invoice_id
         ORDER BY p.created_at ASC`,
      );
      const cmRes = await client.query(
        `SELECT cm.credit_memo_number, cm.created_at, cm.reason, cm.subtotal_cents,
                cm.tax_cents, cm.total_cents, i.invoice_number
         FROM credit_memos cm
         JOIN invoices i ON i.id = cm.invoice_id
         ORDER BY cm.created_at ASC`,
      );

      const lines: string[] = [
        [
          'record_type',
          'doc_number',
          'ro_number',
          'date_iso',
          'status',
          'parts_dollars',
          'labor_dollars',
          'sublet_dollars',
          'fees_dollars',
          'cores_dollars',
          'discount_dollars',
          'tax_dollars',
          'total_dollars',
          'paid_dollars',
          'balance_due_dollars',
          'memo',
        ].join(','),
      ];

      for (const inv of invRes.rows) {
        lines.push(
          [
            'INVOICE',
            inv.invoice_number,
            inv.ro_number,
            new Date(inv.finalized_at as string).toISOString(),
            inv.status,
            centsToDollars(inv.parts_subtotal_cents),
            centsToDollars(inv.labor_subtotal_cents),
            centsToDollars(inv.sublet_subtotal_cents),
            centsToDollars(inv.fees_subtotal_cents),
            centsToDollars(inv.cores_subtotal_cents),
            centsToDollars(inv.discount_cents),
            centsToDollars(inv.tax_cents),
            centsToDollars(inv.grand_total_cents),
            centsToDollars(inv.amount_paid_cents),
            centsToDollars(inv.balance_due_cents),
            '',
          ]
            .map(escapeCsvCell)
            .join(','),
        );
      }

      for (const p of payRes.rows) {
        lines.push(
          [
            'PAYMENT',
            p.invoice_number ?? p.id,
            '',
            p.settled_at ? new Date(p.settled_at as string).toISOString() : '',
            p.status,
            '0.00',
            '0.00',
            '0.00',
            '0.00',
            '0.00',
            '0.00',
            '0.00',
            centsToDollars(p.amount_cents),
            centsToDollars(p.amount_cents),
            '0.00',
            `${p.provider}/${p.tender_type}`,
          ]
            .map(escapeCsvCell)
            .join(','),
        );
      }

      for (const cm of cmRes.rows) {
        lines.push(
          [
            'CREDIT_MEMO',
            cm.credit_memo_number,
            '',
            new Date(cm.created_at as string).toISOString(),
            'POSTED',
            '0.00',
            '0.00',
            '0.00',
            '0.00',
            `-${centsToDollars(cm.subtotal_cents)}`,
            '0.00',
            `-${centsToDollars(cm.tax_cents)}`,
            `-${centsToDollars(cm.total_cents)}`,
            '0.00',
            '0.00',
            cm.reason,
          ]
            .map(escapeCsvCell)
            .join(','),
        );
      }

      return lines.join('\n');
    });

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="openmechanic-accounting.csv"')
      .send(csv);
  });

  app.get('/v1/exports/accounting.iif', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['accounting.closeout_tax', 'reports.financial_view']);

    const iif = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const invRes = await client.query(
        `SELECT i.*, c.first_name, c.last_name, c.company_name
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         JOIN customers c ON c.id = ro.customer_id
         WHERE i.status <> 'VOIDED'
         ORDER BY i.invoice_number ASC`,
      );

      const rows: string[] = [
        '!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
        '!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
        '!ENDTRNS',
      ];

      for (const inv of invRes.rows) {
        const custName =
          (inv.company_name as string | null) ||
          `${inv.first_name ?? ''} ${inv.last_name ?? ''}`.trim() ||
          'Customer';
        const dateStr = formatIifDate(inv.finalized_at as string);
        const docNum = `INV-${inv.invoice_number}`;

        rows.push(
          `TRNS\t\tINVOICE\t${dateStr}\tAccounts Receivable\t${custName}\t${centsToDollars(inv.grand_total_cents)}\t${docNum}\tOpenMechanic Invoice`,
        );

        const pushSplit = (accnt: string, centsVal: string | number, memo: string) => {
          const n = Number(centsVal);
          if (n === 0) return;
          rows.push(
            `SPL\t\tINVOICE\t${dateStr}\t${accnt}\t${custName}\t-${(n / 100).toFixed(2)}\t${docNum}\t${memo}`,
          );
        };

        pushSplit('Parts Sales', inv.parts_subtotal_cents, 'Parts');
        pushSplit('Labor Sales', inv.labor_subtotal_cents, 'Labor');
        pushSplit('Sublet Sales', inv.sublet_subtotal_cents, 'Sublet');
        pushSplit('Shop Supplies & Fees', inv.fees_subtotal_cents, 'Fees');
        pushSplit('Core Deposit Liability', inv.cores_subtotal_cents, 'Cores');
        pushSplit('Sales Tax Payable', inv.tax_cents, 'Sales Tax');

        const disc = Number(inv.discount_cents);
        if (disc > 0) {
          rows.push(
            `SPL\t\tINVOICE\t${dateStr}\tDiscounts Given\t${custName}\t${(disc / 100).toFixed(2)}\t${docNum}\tDiscounts`,
          );
        }
        rows.push('ENDTRNS');
      }

      return rows.join('\n');
    });

    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="openmechanic-accounting.iif"')
      .send(iif);
  });

  app.get('/v1/exports/shop-backup.json', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['shop.backups_import', 'reports.financial_view']);

    const backup = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query('SELECT id, name, phone, address, state_code, compliance_profile, state_reg_label, state_reg_number, epa_number, warranty_terms_text, shop_supplies_disclosure_text, timezone, created_at FROM shops');
      const customersRes = await client.query('SELECT * FROM customers');
      const vehiclesRes = await client.query('SELECT * FROM vehicles');
      const rosRes = await client.query('SELECT * FROM repair_orders');
      const jobsRes = await client.query('SELECT * FROM jobs');
      const lineItemsRes = await client.query('SELECT * FROM line_items');
      const revsRes = await client.query('SELECT * FROM ro_revisions');
      const authEventsRes = await client.query('SELECT * FROM authorization_events');
      const invoicesRes = await client.query('SELECT * FROM invoices');
      const paymentsRes = await client.query('SELECT * FROM payments');
      const creditMemosRes = await client.query('SELECT * FROM credit_memos');
      const posRes = await client.query('SELECT * FROM purchase_orders');
      const poLinesRes = await client.query('SELECT * FROM po_lines');
      const coresRes = await client.query('SELECT * FROM core_returns');
      const inventoryRes = await client.query('SELECT * FROM inventory_items');
      const inspectionsRes = await client.query('SELECT * FROM inspections');
      const inspectionItemsRes = await client.query('SELECT * FROM inspection_items');
      const timeEntriesRes = await client.query('SELECT * FROM tech_time_entries');

      return {
        exported_at: new Date().toISOString(),
        schema_version: '1.0',
        shop: shopRes.rows[0] ?? null,
        customers: customersRes.rows,
        vehicles: vehiclesRes.rows,
        repair_orders: rosRes.rows,
        jobs: jobsRes.rows,
        line_items: lineItemsRes.rows,
        ro_revisions: revsRes.rows,
        authorization_events: authEventsRes.rows,
        invoices: invoicesRes.rows,
        payments: paymentsRes.rows,
        credit_memos: creditMemosRes.rows,
        purchase_orders: posRes.rows,
        po_lines: poLinesRes.rows,
        core_returns: coresRes.rows,
        inventory_items: inventoryRes.rows,
        inspections: inspectionsRes.rows,
        inspection_items: inspectionItemsRes.rows,
        tech_time_entries: timeEntriesRes.rows,
      };
    });

    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="openmechanic-shop-backup.json"')
      .send(backup);
  });

  app.get('/v1/exports/accounting', async (request, reply) => {
    const query = request.query as { format?: string };
    const fmt = (query.format ?? 'csv').toLowerCase();
    const targetUrl = fmt === 'iif' ? '/v1/exports/accounting.iif' : '/v1/exports/accounting.csv';
    const res = await app.inject({
      method: 'GET',
      url: targetUrl,
      headers: {
        ...(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      },
    });
    const contentType = res.headers['content-type'];
    const contentDisposition = res.headers['content-disposition'];
    if (contentType) reply.header('Content-Type', contentType);
    if (contentDisposition) reply.header('Content-Disposition', contentDisposition);
    return reply.code(res.statusCode).send(res.body);
  });

  app.get('/v1/exports/backup', async (request, reply) => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/exports/shop-backup.json',
      headers: {
        ...(request.headers.cookie ? { cookie: request.headers.cookie } : {}),
        ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      },
    });
    const contentType = res.headers['content-type'];
    const contentDisposition = res.headers['content-disposition'];
    if (contentType) reply.header('Content-Type', contentType);
    if (contentDisposition) reply.header('Content-Disposition', contentDisposition);
    return reply.code(res.statusCode).send(res.body);
  });
}
