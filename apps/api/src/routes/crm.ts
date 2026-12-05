import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CustomerTypeSchema, type LineType } from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  calculateInvoiceBalance,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  computeRoFinancialSummary,
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  resolveNewLineItemFinancials,
  sha256Json,
  toBigInt,
  toSafeNumber,
  type DbLineItemRow,
} from '../financial-service.js';
import { buildShopLogoUrl } from './settings.js';

const PatchVehicleBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  override_labor_rate_cents: z.number().int().nonnegative().nullable().optional(),
  odometer_last: z.number().int().nonnegative().nullable().optional(),
  license_plate: z.string().trim().nullable().optional(),
  plate_state: z.string().trim().max(4).nullable().optional(),
  notes: z.string().nullable().optional(),
});

const RequoteDeclinedBodySchema = z
  .object({
    job_id: z.string().uuid().optional(),
    declined_job_id: z.string().uuid().optional(),
    target_ro_id: z.string().uuid().nullable().optional(),
  })
  .refine((v) => Boolean(v.job_id || v.declined_job_id), {
    message: 'job_id or declined_job_id is required',
  });

const BatchPaymentBodySchema = z.object({
  amount_cents: z.number().int().positive(),
  tender_type: z
    .enum(['CARD', 'CASH', 'CHECK', 'ACH', 'WARRANTY_ESC', 'FLEET_ON_ACCOUNT'])
    .optional()
    .default('CHECK'),
  provider: z
    .enum(['STRIPE', 'SQUARE', 'HELCIM', 'MANUAL_TERMINAL', 'CASH', 'CHECK', 'ACH', 'FLEET_AR'])
    .optional(),
  card_last4: z.string().trim().max(4).nullable().optional(),
  reference: z.string().trim().max(120).nullable().optional(),
  reference_no: z.string().trim().max(120).nullable().optional(),
  auth_code: z.string().trim().max(80).nullable().optional(),
  invoice_ids: z.array(z.string().uuid()).optional(),
  idempotency_key: z.string().trim().min(1).optional(),
});

function formatCustomerDisplayName(c: {
  company_name?: unknown;
  first_name?: unknown;
  last_name?: unknown;
}): string {
  const company = typeof c.company_name === 'string' ? c.company_name.trim() : '';
  if (company) return company;
  const first = typeof c.first_name === 'string' ? c.first_name.trim() : '';
  const last = typeof c.last_name === 'string' ? c.last_name.trim() : '';
  return `${first} ${last}`.trim() || 'Customer';
}

export function registerCrmRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/customers', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string; type?: string };
    const q = query.q?.trim();
    const typeFilter =
      query.type && CustomerTypeSchema.safeParse(query.type).success
        ? query.type
        : null;

    const customers = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (typeFilter) {
        params.push(typeFilter);
        clauses.push(`c.customer_type = $${params.length}`);
      }
      if (q) {
        params.push(`%${q}%`);
        clauses.push(
          `(c.first_name ILIKE $${params.length}
            OR c.last_name ILIKE $${params.length}
            OR c.company_name ILIKE $${params.length}
            OR c.phone_e164 ILIKE $${params.length}
            OR c.email ILIKE $${params.length}
            OR EXISTS (
              SELECT 1 FROM vehicles v2
              WHERE v2.customer_id = c.id
                AND (v2.vin ILIKE $${params.length} OR v2.license_plate ILIKE $${params.length} OR v2.make ILIKE $${params.length} OR v2.model ILIKE $${params.length})
            ))`,
        );
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT c.id, c.shop_id, c.customer_type, c.first_name, c.last_name, c.company_name,
                c.phone_e164, c.email, c.sms_opt_in, c.tax_exempt, c.tax_exempt_cert_no,
                c.fee_exempt, c.fleet_credit_limit_cents, c.payment_terms_days,
                c.is_fleet, c.net_terms_days, c.credit_limit_cents, c.billing_email, c.account_code,
                c.version,
                (SELECT count(*) FROM vehicles v WHERE v.customer_id = c.id)::int AS vehicle_count,
                (SELECT count(*) FROM repair_orders ro WHERE ro.customer_id = c.id)::int AS ro_count,
                (SELECT COALESCE(SUM(i.balance_due_cents), 0)
                 FROM invoices i
                 JOIN repair_orders ro2 ON ro2.id = i.ro_id
                 WHERE ro2.customer_id = c.id AND i.status IN ('OPEN', 'PARTIALLY_PAID')) AS open_ar_cents
         FROM customers c
         ${whereSql}
         ORDER BY c.updated_at DESC
         LIMIT 100`,
        params,
      );
      const custRows = res.rows;
      const custIds = custRows.map((c) => c.id as string);
      const vehiclesByCustomer = new Map<string, Array<Record<string, unknown>>>();
      if (custIds.length > 0) {
        const vehRes = await client.query(
          `SELECT id, customer_id, year, make, model, vin, license_plate
           FROM vehicles
           WHERE customer_id = ANY($1::uuid[])
           ORDER BY updated_at DESC`,
          [custIds],
        );
        for (const v of vehRes.rows) {
          const cid = v.customer_id as string;
          const list = vehiclesByCustomer.get(cid) ?? [];
          list.push(v);
          vehiclesByCustomer.set(cid, list);
        }
      }

      return custRows.map((c) => ({
        ...c,
        display_name: formatCustomerDisplayName(c),
        vehicles: vehiclesByCustomer.get(c.id as string) ?? [],
      }));
    });

    return reply.send({
      customers: customers.map((c) => ({
        ...c,
        fleet_credit_limit_cents: toSafeNumber(c.fleet_credit_limit_cents),
        credit_limit_cents:
          c.credit_limit_cents !== null && c.credit_limit_cents !== undefined
            ? toSafeNumber(c.credit_limit_cents)
            : null,
        open_ar_cents: toSafeNumber(c.open_ar_cents),
      })),
    });
  });

  app.get('/v1/customers/:id/timeline', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const timeline = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [id]);
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const vehRes = await client.query(
        'SELECT * FROM vehicles WHERE customer_id = $1 ORDER BY updated_at DESC',
        [id],
      );
      const rosRes = await client.query(
        `SELECT ro.*, v.year, v.make, v.model, v.vin, v.license_plate,
                COALESCE(SUM(li.line_subtotal_cents), 0) AS subtotal_cents,
                (SELECT i.grand_total_cents FROM invoices i WHERE i.ro_id = ro.id AND i.status <> 'VOIDED' LIMIT 1) AS invoice_grand_total_cents
         FROM repair_orders ro
         JOIN vehicles v ON v.id = ro.vehicle_id
         LEFT JOIN line_items li ON li.ro_id = ro.id
         WHERE ro.customer_id = $1
         GROUP BY ro.id, v.id
         ORDER BY ro.created_at DESC
         LIMIT 50`,
        [id],
      );

      const declinedJobsRes = await client.query(
        `SELECT j.*, ro.ro_number, ro.vehicle_id, v.year, v.make, v.model
         FROM jobs j
         JOIN repair_orders ro ON ro.id = j.ro_id
         JOIN vehicles v ON v.id = ro.vehicle_id
         WHERE ro.customer_id = $1
           AND j.approval_status IN ('DECLINED', 'DEFERRED')
         ORDER BY j.updated_at DESC`,
        [id],
      );

      const declinedIds = declinedJobsRes.rows.map((j) => j.id as string);
      const declinedLinesByJob = new Map<string, Array<Record<string, unknown>>>();
      if (declinedIds.length > 0) {
        const dlRes = await client.query<DbLineItemRow>(
          'SELECT * FROM line_items WHERE job_id = ANY($1::uuid[]) ORDER BY sort_order ASC',
          [declinedIds],
        );
        for (const l of dlRes.rows) {
          const list = declinedLinesByJob.get(l.job_id) ?? [];
          list.push({
            ...l,
            qty: Number(l.qty),
            billed_hours: Number(l.billed_hours),
            unit_price_cents: toSafeNumber(l.unit_price_cents),
            core_price_cents: toSafeNumber(l.core_price_cents),
            line_subtotal_cents: toSafeNumber(l.line_subtotal_cents),
          });
          declinedLinesByJob.set(l.job_id, list);
        }
      }

      const openInvRes = await client.query(
        `SELECT i.*, ro.ro_number, ro.fleet_po_number
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         WHERE ro.customer_id = $1 AND i.status IN ('OPEN', 'PARTIALLY_PAID')
         ORDER BY i.finalized_at DESC`,
        [id],
      );

      const vins = vehRes.rows
        .map((v) => v.vin as string | null)
        .filter((v): v is string => Boolean(v));
      const fullName =
        (customer.company_name as string | null) ||
        `${customer.first_name ?? ''} ${customer.last_name ?? ''}`.trim();

      const legacyRes = await client.query(
        `SELECT id, source_system, legacy_ro_number, vin, customer_name, closed_at, raw_jsonb
         FROM legacy_ro_archive
         WHERE (array_length($1::text[], 1) > 0 AND vin = ANY($1::text[]))
            OR ($2 <> '' AND customer_name ILIKE $3)
         ORDER BY closed_at DESC NULLS LAST
         LIMIT 25`,
        [vins, fullName, `%${fullName}%`],
      );

      const msgRes = await client.query(
        `SELECT * FROM customer_messages WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 25`,
        [id],
      );

      const mappedRos = rosRes.rows.map((r) => {
        const subtotal = toSafeNumber(r.subtotal_cents);
        const invGrand =
          r.invoice_grand_total_cents !== null && r.invoice_grand_total_cents !== undefined
            ? toSafeNumber(r.invoice_grand_total_cents)
            : subtotal;
        return {
          ...r,
          vehicle_label: [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle',
          promised_ceiling_cents: toSafeNumber(r.promised_ceiling_cents),
          subtotal_cents: subtotal,
          grand_total_cents: invGrand,
        };
      });

      const mappedDeclined = declinedJobsRes.rows.map((j) => {
        const items = declinedLinesByJob.get(j.id as string) ?? [];
        const estTotal = items.reduce(
          (sum, l) => sum + Number(l.line_subtotal_cents ?? 0),
          0,
        );
        return {
          ...j,
          vehicle_label: [j.year, j.make, j.model].filter(Boolean).join(' ') || 'Vehicle',
          estimated_total_cents: estTotal,
          estimated_subtotal_cents: estTotal,
          line_items: items,
        };
      });

      return {
        customer: {
          ...customer,
          display_name: formatCustomerDisplayName(customer),
          fleet_credit_limit_cents: toSafeNumber(customer.fleet_credit_limit_cents),
        },
        vehicles: vehRes.rows.map((v) => ({
          ...v,
          override_labor_rate_cents:
            v.override_labor_rate_cents !== null
              ? toSafeNumber(v.override_labor_rate_cents)
              : null,
        })),
        repair_orders: mappedRos,
        recent_ros: mappedRos,
        declined_jobs: mappedDeclined,
        open_invoices: openInvRes.rows.map((inv) => ({
          ...inv,
          grand_total_cents: toSafeNumber(inv.grand_total_cents),
          amount_paid_cents: toSafeNumber(inv.amount_paid_cents),
          balance_due_cents: toSafeNumber(inv.balance_due_cents),
        })),
        legacy_archive: legacyRes.rows,
        legacy_history: legacyRes.rows,
        messages: msgRes.rows,
      };
    });

    return reply.send(timeline);
  });

  app.get('/v1/vehicles/:id/history', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const history = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vehRes = await client.query('SELECT * FROM vehicles WHERE id = $1', [id]);
      const vehicle = vehRes.rows[0];
      if (!vehicle) {
        throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');
      }

      const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [
        vehicle.customer_id,
      ]);
      const rosRes = await client.query(
        `SELECT ro.*, COALESCE(SUM(li.line_subtotal_cents), 0) AS subtotal_cents,
                (SELECT i.grand_total_cents FROM invoices i WHERE i.ro_id = ro.id AND i.status <> 'VOIDED' LIMIT 1) AS invoice_grand_total_cents
         FROM repair_orders ro
         LEFT JOIN line_items li ON li.ro_id = ro.id
         WHERE ro.vehicle_id = $1
         GROUP BY ro.id
         ORDER BY ro.created_at DESC`,
        [id],
      );
      const declinedRes = await client.query(
        `SELECT j.*, ro.ro_number
         FROM jobs j
         JOIN repair_orders ro ON ro.id = j.ro_id
         WHERE ro.vehicle_id = $1 AND j.approval_status IN ('DECLINED', 'DEFERRED')
         ORDER BY j.updated_at DESC`,
        [id],
      );
      const legacyRes = vehicle.vin
        ? await client.query(
            `SELECT * FROM legacy_ro_archive WHERE vin = $1 ORDER BY closed_at DESC NULLS LAST`,
            [vehicle.vin],
          )
        : { rows: [] };

      return {
        vehicle: {
          ...vehicle,
          override_labor_rate_cents:
            vehicle.override_labor_rate_cents !== null
              ? toSafeNumber(vehicle.override_labor_rate_cents)
              : null,
        },
        customer: custRes.rows[0]
          ? {
              ...custRes.rows[0],
              display_name: formatCustomerDisplayName(custRes.rows[0]),
              fleet_credit_limit_cents: toSafeNumber(custRes.rows[0].fleet_credit_limit_cents),
            }
          : null,
        repair_orders: rosRes.rows.map((r) => {
          const subtotal = toSafeNumber(r.subtotal_cents);
          const invGrand =
            r.invoice_grand_total_cents !== null && r.invoice_grand_total_cents !== undefined
              ? toSafeNumber(r.invoice_grand_total_cents)
              : subtotal;
          return {
            ...r,
            subtotal_cents: subtotal,
            grand_total_cents: invGrand,
          };
        }),
        declined_jobs: declinedRes.rows,
        legacy_history: legacyRes.rows,
      };
    });

    return reply.send(history);
  });

  app.patch('/v1/vehicles/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = PatchVehicleBodySchema.parse(request.body ?? {});

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vehRes = await client.query('SELECT * FROM vehicles WHERE id = $1 FOR UPDATE', [id]);
      const veh = vehRes.rows[0];
      if (!veh) throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');

      if (body.expected_version !== undefined && veh.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Vehicle version mismatch', {
          current_version: veh.version,
        });
      }

      const nextRes = await client.query(
        `UPDATE vehicles
         SET override_labor_rate_cents = CASE WHEN $1::boolean THEN $2 ELSE override_labor_rate_cents END,
             odometer_last = CASE WHEN $3::boolean THEN $4 ELSE odometer_last END,
             license_plate = CASE WHEN $5::boolean THEN $6 ELSE license_plate END,
             plate_state = CASE WHEN $7::boolean THEN $8 ELSE plate_state END,
             notes = CASE WHEN $9::boolean THEN $10 ELSE notes END,
             version = version + 1,
             updated_at = now()
         WHERE id = $11
         RETURNING *`,
        [
          body.override_labor_rate_cents !== undefined,
          body.override_labor_rate_cents ?? null,
          body.odometer_last !== undefined,
          body.odometer_last ?? null,
          body.license_plate !== undefined,
          body.license_plate ?? null,
          body.plate_state !== undefined,
          body.plate_state ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          id,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'vehicle',
        entityId: id,
        action: 'UPDATE_VEHICLE_CRM',
        before: {
          override_labor_rate_cents: veh.override_labor_rate_cents,
          odometer_last: veh.odometer_last,
        },
        after: {
          override_labor_rate_cents: nextRes.rows[0]!.override_labor_rate_cents,
          odometer_last: nextRes.rows[0]!.odometer_last,
        },
        ipAddress: request.ip,
      });

      return {
        ...nextRes.rows[0]!,
        override_labor_rate_cents:
          nextRes.rows[0]!.override_labor_rate_cents !== null
            ? toSafeNumber(nextRes.rows[0]!.override_labor_rate_cents)
            : null,
      };
    });

    return reply.send({ vehicle: updated });
  });

  app.post('/v1/repair-orders/:id/requote-declined', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = RequoteDeclinedBodySchema.parse(request.body);
    const sourceJobId = (body.job_id ?? body.declined_job_id)!;

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const srcJobRes = await client.query(
        `SELECT j.*, ro.customer_id, ro.vehicle_id, ro.old_parts_return_pref
         FROM jobs j
         JOIN repair_orders ro ON ro.id = j.ro_id
         WHERE j.id = $1 AND j.approval_status IN ('DECLINED', 'DEFERRED')`,
        [sourceJobId],
      );
      const srcJob = srcJobRes.rows[0];
      if (!srcJob) {
        throw new ApiError(
          404,
          'DECLINED_JOB_NOT_FOUND',
          'Declined or deferred job not found',
        );
      }

      const srcLinesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE job_id = $1 ORDER BY sort_order ASC',
        [sourceJobId],
      );

      let targetRoId = body.target_ro_id ?? null;
      let targetRoNumber: number;
      let createdNewRo = false;

      if (targetRoId) {
        const targetRes = await client.query(
          'SELECT id, ro_number, lane_status FROM repair_orders WHERE id = $1 FOR UPDATE',
          [targetRoId],
        );
        const targetRo = targetRes.rows[0];
        if (!targetRo) {
          throw new ApiError(404, 'TARGET_RO_NOT_FOUND', 'Target repair order not found');
        }
        if (targetRo.lane_status === 'INVOICED' || targetRo.lane_status === 'CLOSED' || targetRo.lane_status === 'VOIDED') {
          throw new ApiError(422, 'RO_LOCKED', `Cannot clone declined job into ${targetRo.lane_status} RO`);
        }
        targetRoNumber = targetRo.ro_number as number;
      } else {
        const shopRes = await client.query<{ next_ro_number: number; ro_number_offset: number }>(
          'SELECT next_ro_number, ro_number_offset FROM shops WHERE id = $1 FOR UPDATE',
          [session.shopId],
        );
        const shop = shopRes.rows[0]!;
        targetRoNumber = Math.max(shop.next_ro_number, shop.ro_number_offset);
        await client.query('UPDATE shops SET next_ro_number = $1 WHERE id = $2', [
          targetRoNumber + 1,
          session.shopId,
        ]);

        const newRoRes = await client.query<{ id: string }>(
          `INSERT INTO repair_orders (
             shop_id, ro_number, customer_id, vehicle_id, advisor_user_id,
             lane_status, customer_concern, old_parts_return_pref
           ) VALUES ($1, $2, $3, $4, $5, 'INTAKE', $6, $7)
           RETURNING id`,
          [
            session.shopId,
            targetRoNumber,
            srcJob.customer_id,
            srcJob.vehicle_id,
            session.userId,
            `Re-quoted declined recommendation: ${srcJob.title}`,
            srcJob.old_parts_return_pref ?? 'NOT_REQUESTED',
          ],
        );
        targetRoId = newRoRes.rows[0]!.id;
        createdNewRo = true;
      }

      const sortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM jobs WHERE ro_id = $1',
        [targetRoId],
      );
      const nextSort = (sortRes.rows[0]?.max_sort ?? 0) + 1;

      const clonedJobRes = await client.query(
        `INSERT INTO jobs (
           shop_id, ro_id, option_tier, title, customer_description,
           canned_job_id, approval_status, work_status, sort_order
         ) VALUES ($1, $2, 'SINGLE', $3, $4, $5, 'PENDING', 'NOT_STARTED', $6)
         RETURNING *`,
        [
          session.shopId,
          targetRoId,
          srcJob.title,
          srcJob.customer_description ?? null,
          srcJob.canned_job_id ?? null,
          nextSort,
        ],
      );
      const clonedJob = clonedJobRes.rows[0]!;

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        srcJob.customer_id as string,
        srcJob.vehicle_id as string,
      );

      const lineSortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
        [targetRoId],
      );
      let lineSort = (lineSortRes.rows[0]?.max_sort ?? 0) + 1;

      for (const srcLi of srcLinesRes.rows) {
        const resolved = resolveNewLineItemFinancials({
          lineType: srcLi.line_type as LineType,
          qty: srcLi.qty,
          billedHours: srcLi.billed_hours,
          unitCostCents: Number(srcLi.unit_cost_cents),
          unitPriceCents: Number(srcLi.unit_price_cents),
          corePriceCents: Number(srcLi.core_price_cents),
          discountCents: Number(srcLi.discount_cents),
          discountTaxScope: srcLi.discount_tax_scope,
          laborRateCents: Number(srcLi.labor_rate_cents) || undefined,
          isTaxableOverride: srcLi.is_taxable,
          pricingCtx,
          customerLaborMatrix: custVehPricing.customerLaborMatrix,
          customerPartsMatrix: custVehPricing.customerPartsMatrix,
          vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
        });

        await client.query(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, discount_tax_scope, part_condition,
             description, sku, brand, qty, billed_hours, flagged_hours,
             unit_cost_cents, unit_price_cents, core_cost_cents, core_price_cents,
             discount_cents, line_subtotal_cents, is_taxable, tax_category,
             labor_rate_cents, matrix_tier_label, is_locked_by_auth, sort_order
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12,
             $13, $14, $15, $16,
             $17, $18, $19, $20,
             $21, $22, false, $23
           )`,
          [
            session.shopId,
            targetRoId,
            clonedJob.id,
            srcLi.line_type,
            srcLi.discount_tax_scope,
            srcLi.part_condition,
            srcLi.description,
            srcLi.sku,
            srcLi.brand,
            srcLi.qty,
            srcLi.billed_hours,
            srcLi.flagged_hours,
            srcLi.unit_cost_cents,
            resolved.unitPriceCents.toString(),
            srcLi.core_cost_cents,
            srcLi.core_price_cents,
            srcLi.discount_cents,
            resolved.lineSubtotalCents.toString(),
            resolved.isTaxable,
            resolved.taxCategory,
            resolved.laborRateCents.toString(),
            resolved.matrixTierLabel,
            lineSort,
          ],
        );
        lineSort += 1;
      }

      const updatedRoRes = await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1 RETURNING *',
        [targetRoId],
      );

      const allTargetLines = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [targetRoId],
      );

      const financialSummary = computeRoFinancialSummary({
        lines: allTargetLines.rows,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents: 0n,
        hasActiveAuthorizedRevision: false,
      });

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'job',
        entityId: clonedJob.id as string,
        action: 'REQUOTE_DECLINED_JOB',
        after: {
          source_ro_id: id,
          declined_job_id: sourceJobId,
          target_ro_id: targetRoId,
          created_new_ro: createdNewRo,
        },
        ipAddress: request.ip,
      });

      return {
        ro: updatedRoRes.rows[0]!,
        repair_order: updatedRoRes.rows[0]!,
        job: clonedJob,
        cloned_job: clonedJob,
        target_ro_id: targetRoId,
        ro_number: targetRoNumber,
        created_new_ro: createdNewRo,
        financial_summary: financialSummary,
      };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: out.target_ro_id });
    return reply.code(201).send(out);
  });

  app.get('/v1/customers/:id/statement', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'reports.financial_view');
    const { id } = request.params as { id: string };

    const statement = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [id]);
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const shopRes = await client.query<{
        id: string;
        name: string;
        phone: string | null;
        address: string | null;
        default_currency: string | null;
        logo_storage_key: string | null;
        logo_updated_at: string | null;
      }>(
        `SELECT id, name, phone, address, default_currency, logo_storage_key, logo_updated_at
         FROM shops WHERE id = $1`,
        [session.shopId],
      );
      const shopRow = shopRes.rows[0];

      const invRes = await client.query<{
        invoice_id: string;
        invoice_number: number;
        ro_id: string;
        ro_number: number;
        fleet_po_number: string | null;
        vehicle_year: number | null;
        vehicle_make: string | null;
        vehicle_model: string | null;
        license_plate: string | null;
        grand_total_cents: string;
        amount_paid_cents: string;
        balance_due_cents: string;
        finalized_at: string;
        ar_due_date: string | null;
        status: string;
      }>(
        `SELECT i.id AS invoice_id, i.invoice_number, i.ro_id, ro.ro_number, ro.fleet_po_number,
                v.year AS vehicle_year, v.make AS vehicle_make, v.model AS vehicle_model, v.license_plate,
                i.grand_total_cents, i.amount_paid_cents, i.balance_due_cents,
                i.finalized_at, i.ar_due_date, i.status
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         LEFT JOIN vehicles v ON v.id = ro.vehicle_id
         WHERE ro.customer_id = $1
           AND i.status IN ('OPEN', 'PARTIALLY_PAID')
           AND i.balance_due_cents > 0
         ORDER BY COALESCE(i.ar_due_date, i.finalized_at) ASC, i.finalized_at ASC, i.invoice_number ASC`,
        [id],
      );

      const nowMs = Date.now();
      let currentCents = 0n;
      let d130Cents = 0n;
      let d3160Cents = 0n;
      let d6190Cents = 0n;
      let d90PlusCents = 0n;
      let totalArCents = 0n;

      const openInvoices = invRes.rows.map((row) => {
        const balance = toBigInt(row.balance_due_cents);
        const dueAnchorMs = row.ar_due_date
          ? Date.parse(row.ar_due_date)
          : Date.parse(row.finalized_at);
        const daysPastDue = Math.floor((nowMs - dueAnchorMs) / 86400_000);
        if (daysPastDue <= 0) currentCents += balance;
        else if (daysPastDue <= 30) d130Cents += balance;
        else if (daysPastDue <= 60) d3160Cents += balance;
        else if (daysPastDue <= 90) d6190Cents += balance;
        else d90PlusCents += balance;
        totalArCents += balance;

        return {
          invoice_id: row.invoice_id,
          invoice_number: row.invoice_number,
          ro_id: row.ro_id,
          ro_number: row.ro_number,
          fleet_po_number: row.fleet_po_number,
          vehicle_label:
            [row.vehicle_year, row.vehicle_make, row.vehicle_model].filter(Boolean).join(' ') ||
            'Vehicle',
          license_plate: row.license_plate,
          grand_total_cents: toSafeNumber(row.grand_total_cents),
          amount_paid_cents: toSafeNumber(row.amount_paid_cents),
          balance_due_cents: Number(balance),
          finalized_at: row.finalized_at,
          ar_due_date: row.ar_due_date,
          due_date: row.ar_due_date,
          days_past_due: Math.max(0, daysPastDue),
          status: row.status,
        };
      });

      const payRes = await client.query<{
        id: string;
        invoice_id: string | null;
        invoice_number: number | null;
        ro_id: string;
        ro_number: number | null;
        provider: string;
        tender_type: string;
        amount_cents: string;
        auth_code: string | null;
        provider_payment_id: string | null;
        status: string;
        settled_at: string | null;
        created_at: string;
      }>(
        `SELECT p.id, p.invoice_id, i.invoice_number, p.ro_id, ro.ro_number,
                p.provider, p.tender_type, p.amount_cents, p.auth_code,
                p.provider_payment_id, p.status, p.settled_at, p.created_at
         FROM payments p
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN repair_orders ro ON ro.id = p.ro_id
         WHERE p.customer_id = $1
         ORDER BY p.created_at DESC
         LIMIT 50`,
        [id],
      );

      const creditLimitRaw =
        customer.credit_limit_cents ?? customer.fleet_credit_limit_cents ?? null;
      const creditLimitCents = creditLimitRaw !== null ? toBigInt(creditLimitRaw) : 0n;
      const availableCreditCents =
        creditLimitCents > 0n
          ? creditLimitCents > totalArCents
            ? creditLimitCents - totalArCents
            : 0n
          : 0n;
      const netTermsDays =
        customer.customer_type === 'FLEET' || Boolean(customer.is_fleet)
          ? Number(customer.net_terms_days ?? customer.payment_terms_days ?? 30)
          : Number(customer.payment_terms_days ?? customer.net_terms_days ?? 0);

      const aging = {
        current_cents: Number(currentCents),
        days_1_30_cents: Number(d130Cents),
        days_31_60_cents: Number(d3160Cents),
        days_61_90_cents: Number(d6190Cents),
        days_90_plus_cents: Number(d90PlusCents),
        total_ar_cents: Number(totalArCents),
        current: Number(currentCents),
        '1_30': Number(d130Cents),
        '31_60': Number(d3160Cents),
        '61_90': Number(d6190Cents),
        '90_plus': Number(d90PlusCents),
      };

      return {
        as_of: new Date().toISOString(),
        total_ar_cents: Number(totalArCents),
        shop: shopRow
          ? {
              id: shopRow.id,
              name: shopRow.name,
              phone: shopRow.phone,
              address: shopRow.address,
              default_currency: shopRow.default_currency ?? 'USD',
              logo_url: buildShopLogoUrl(
                shopRow.id,
                shopRow.logo_storage_key,
                shopRow.logo_updated_at,
              ),
            }
          : null,
        customer: {
          ...customer,
          display_name: formatCustomerDisplayName(customer),
          fleet_credit_limit_cents: toSafeNumber(customer.fleet_credit_limit_cents),
          credit_limit_cents: creditLimitRaw !== null ? toSafeNumber(creditLimitRaw) : null,
          net_terms_days: netTermsDays,
        },
        summary: {
          total_ar_cents: Number(totalArCents),
          open_invoice_count: openInvoices.length,
          credit_limit_cents: Number(creditLimitCents),
          available_credit_cents: Number(availableCreditCents),
          net_terms_days: netTermsDays,
        },
        aging,
        aging_buckets: aging,
        open_invoices: openInvoices,
        recent_payments: payRes.rows.map((p) => ({
          ...p,
          amount_cents: toSafeNumber(p.amount_cents),
        })),
      };
    });

    return reply.send(statement);
  });

  app.post('/v1/customers/:id/batch-payment', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = request.params as { id: string };
    const body = BatchPaymentBodySchema.parse(request.body ?? {});

    const headerKey = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerKey === 'string' && headerKey.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }

    const requestHash = sha256Json({ customerId: id, ...body });

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('batchpay:' || $1 || ':' || $2))`,
        [session.shopId, idempotencyKey],
      );

      const existingIdem = await client.query<{
        request_hash: string;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'BATCH_PAYMENT' AND idempotency_key = $2`,
        [session.shopId, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key already used with a different batch payment payload',
          );
        }
        return {
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
        };
      }

      const custRes = await client.query<{ id: string }>(
        'SELECT id FROM customers WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!custRes.rows[0]) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const hasSubset = Boolean(body.invoice_ids && body.invoice_ids.length > 0);
      const openInvRes = await client.query<{
        id: string;
        invoice_number: number;
        ro_id: string;
        grand_total_cents: string;
        balance_due_cents: string;
        lane_status: string;
      }>(
        `SELECT i.id, i.invoice_number, i.ro_id, i.grand_total_cents, i.balance_due_cents,
                ro.lane_status
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         WHERE ro.customer_id = $1
           AND i.status IN ('OPEN', 'PARTIALLY_PAID')
           AND i.balance_due_cents > 0
           AND ($2::boolean = false OR i.id = ANY($3::uuid[]))
         ORDER BY COALESCE(i.ar_due_date, i.finalized_at) ASC, i.finalized_at ASC, i.invoice_number ASC
         FOR UPDATE OF i`,
        [id, hasSubset, body.invoice_ids ?? []],
      );

      const eligibleInvoices = openInvRes.rows;
      if (eligibleInvoices.length === 0) {
        throw new ApiError(422, 'NO_OPEN_INVOICES', 'No unpaid open invoices found for customer');
      }

      const totalOpenCents = eligibleInvoices.reduce(
        (acc, inv) => acc + toBigInt(inv.balance_due_cents),
        0n,
      );
      let remainingCents = BigInt(body.amount_cents);
      if (remainingCents > totalOpenCents) {
        throw new ApiError(
          422,
          'OVERPAYMENT_NOT_ALLOWED',
          `Batch payment (${remainingCents}) exceeds total open AR balance (${totalOpenCents})`,
        );
      }

      const resolvedProvider =
        body.provider ??
        (body.tender_type === 'CHECK'
          ? 'CHECK'
          : body.tender_type === 'ACH'
            ? 'ACH'
            : body.tender_type === 'CASH'
              ? 'CASH'
              : body.tender_type === 'FLEET_ON_ACCOUNT'
                ? 'FLEET_AR'
                : 'MANUAL_TERMINAL');

      const allocations: Array<{
        invoice_id: string;
        invoice_number: number;
        ro_id: string;
        payment_id: string;
        applied_cents: number;
        allocated_cents: number;
        remaining_balance_cents: number;
        new_balance_due_cents: number;
        status: string;
        new_status: string;
      }> = [];

      const refVal = body.reference ?? body.reference_no ?? null;
      const last4Val = body.card_last4 ? body.card_last4.slice(-4) : null;

      for (const inv of eligibleInvoices) {
        if (remainingCents <= 0n) break;
        const dueCents = toBigInt(inv.balance_due_cents);
        if (dueCents <= 0n) continue;

        const allocCents = remainingCents < dueCents ? remainingCents : dueCents;
        remainingCents -= allocCents;

        const payInsert = await client.query<{ id: string }>(
          `INSERT INTO payments (
             shop_id, invoice_id, ro_id, customer_id, idempotency_key,
             provider, tender_type, amount_cents, tip_cents,
             provider_payment_id, card_last4, auth_code, status, settled_at, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, 0,
             $9, $10, $11, 'SETTLED', now(), $12
           )
           RETURNING id`,
          [
            session.shopId,
            inv.id,
            inv.ro_id,
            id,
            `batch:${idempotencyKey}:${inv.id}`,
            resolvedProvider,
            body.tender_type,
            allocCents.toString(),
            refVal,
            last4Val,
            body.auth_code ?? refVal,
            session.userId,
          ],
        );

        const payRows = await client.query<{ amount_cents: string; status: string }>(
          'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
          [inv.id],
        );
        const refRows = await client.query<{ amount_cents: string; status: string }>(
          'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
          [inv.id],
        );
        const cmRows = await client.query<{ total_cents: string }>(
          'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
          [inv.id],
        );

        const bal = calculateInvoiceBalance({
          grandTotalCents: toBigInt(inv.grand_total_cents),
          payments: payRows.rows.map((p) => ({
            amountCents: toBigInt(p.amount_cents),
            status: p.status as 'PENDING' | 'SETTLED' | 'FAILED',
          })),
          refunds: refRows.rows.map((r) => ({
            amountCents: toBigInt(r.amount_cents),
            status: r.status as 'PENDING' | 'SETTLED' | 'FAILED',
          })),
          creditMemos: cmRows.rows.map((m) => ({
            totalCents: toBigInt(m.total_cents),
          })),
        });

        await client.query(
          `UPDATE invoices
           SET amount_paid_cents = $1, balance_due_cents = $2, status = $3
           WHERE id = $4`,
          [
            bal.amountPaidCents.toString(),
            bal.balanceDueCents.toString(),
            bal.derivedStatus,
            inv.id,
          ],
        );

        if (bal.derivedStatus === 'PAID' && inv.lane_status === 'INVOICED') {
          assertTransitionRepairOrder('INVOICED', 'CLOSED');
          await client.query(
            `UPDATE repair_orders
             SET lane_status = 'CLOSED', version = version + 1, updated_at = now()
             WHERE id = $1`,
            [inv.ro_id],
          );
        }

        allocations.push({
          invoice_id: inv.id,
          invoice_number: inv.invoice_number,
          ro_id: inv.ro_id,
          payment_id: payInsert.rows[0]!.id,
          applied_cents: Number(allocCents),
          allocated_cents: Number(allocCents),
          remaining_balance_cents: Number(bal.balanceDueCents),
          new_balance_due_cents: Number(bal.balanceDueCents),
          status: bal.derivedStatus,
          new_status: bal.derivedStatus,
        });
      }

      const responsePayload = {
        customer_id: id,
        total_applied_cents: body.amount_cents,
        unapplied_cents: 0,
        remaining_open_ar_cents: Number(totalOpenCents - BigInt(body.amount_cents)),
        allocations,
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'BATCH_PAYMENT', $2, $3, 201, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'customer',
        entityId: id,
        action: 'BATCH_PAYMENT_FIFO',
        after: {
          amount_cents: body.amount_cents,
          tender_type: body.tender_type,
          provider: resolvedProvider,
          allocations,
        },
        ipAddress: request.ip,
      });

      return { payload: responsePayload, replayed: false };
    });

    for (const alloc of (out.payload.allocations as Array<{ invoice_id: string; ro_id: string }>) ?? []) {
      ctx.events.publish(session.shopId, 'invoice.payment_recorded', {
        invoiceId: alloc.invoice_id,
        roId: alloc.ro_id,
      });
    }

    return reply.code(out.replayed ? 200 : 201).send({
      ...out.payload,
      idempotent_replay: out.replayed,
    });
  });
}
