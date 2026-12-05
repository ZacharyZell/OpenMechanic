import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApplyRoPromoBodySchema,
  assertTeardownReadyForAuth,
  buildSmsShareUri,
  CustomerApprovalPreviewDtoSchema,
  DiscountTaxScopeSchema,
  ExternalDeepLinkLauncher,
  formatSmsApprovalBody,
  JobOptionTierSchema,
  JobWorkStatusSchema,
  LineTypeSchema,
  NhtsaVehicleProvider,
  OldPartsReturnPrefSchema,
  PartConditionSchema,
  RoLaneStatusSchema,
  RoRevisionTypeSchema,
  TeardownMetaSchema,
} from '@openmechanic/contracts';
import {
  FinanceMathError,
  assertTransitionRepairOrder,
  assertTransitionRoRevision,
  calculatePromoDiscountCents,
  evaluatePoSlaStatus,
  qtyToMicro,
  validateBarCeilingOverrun,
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
import { reconcileRoPartStock, type RoStockReservationDelta } from '../inventory-service.js';
import { harvestConfirmedFixesForRo } from '../repair-info-harvester.js';
import { formatPromoDto } from './campaigns.js';

const UpdateRoBodySchema = z.object({
  expected_version: z.number().int().positive(),
  lane_status: RoLaneStatusSchema.optional(),
  bay_label: z.string().nullable().optional(),
  key_tag: z.string().nullable().optional(),
  is_waiter: z.boolean().optional(),
  lead_tech_user_id: z.string().uuid().nullable().optional(),
  odometer_in: z.number().int().nonnegative().nullable().optional(),
  odometer_out: z.number().int().nonnegative().nullable().optional(),
  customer_concern: z.string().nullable().optional(),
  is_teardown: z.boolean().optional(),
  teardown_meta_jsonb: TeardownMetaSchema.nullable().optional(),
  old_parts_return_pref: OldPartsReturnPrefSchema.optional(),
  promised_at: z.string().datetime({ offset: true }).nullable().optional(),
});

const CreateJobBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  option_group_id: z.string().uuid().nullable().optional(),
  option_tier: JobOptionTierSchema.optional().default('SINGLE'),
  title: z.string().trim().min(1),
  customer_description: z.string().nullable().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  canned_job_id: z.string().uuid().nullable().optional(),
  inspection_item_id: z.string().uuid().nullable().optional(),
  sort_order: z.number().int().nonnegative().optional(),
});

const UpdateJobBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  title: z.string().trim().min(1).optional(),
  customer_description: z.string().nullable().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  work_status: JobWorkStatusSchema.optional(),
  approval_status: z.enum(['PROPOSED', 'AUTHORIZED', 'DECLINED', 'DEFERRED']).optional(),
  option_tier: JobOptionTierSchema.optional(),
});

const CreateLineItemBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  job_id: z.string().uuid(),
  line_type: LineTypeSchema,
  discount_tax_scope: DiscountTaxScopeSchema.nullable().optional(),
  part_condition: PartConditionSchema.optional().default('NONE'),
  description: z.string().trim().min(1),
  sku: z.string().trim().nullable().optional(),
  brand: z.string().trim().nullable().optional(),
  vendor_id: z.string().uuid().nullable().optional(),
  inventory_item_id: z.string().uuid().nullable().optional(),
  qty: z.number().finite().nonnegative().optional().default(1),
  billed_hours: z.number().finite().nonnegative().optional().default(0),
  flagged_hours: z.number().finite().nonnegative().optional().default(0),
  unit_cost_cents: z.number().int().nonnegative().optional().default(0),
  unit_price_cents: z.number().int().nonnegative().optional(),
  core_cost_cents: z.number().int().nonnegative().optional().default(0),
  core_price_cents: z.number().int().nonnegative().optional().default(0),
  discount_cents: z.number().int().nonnegative().optional().default(0),
  labor_rate_cents: z.number().int().nonnegative().optional(),
  is_taxable: z.boolean().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  sort_order: z.number().int().nonnegative().optional(),
});

const UpdateLineItemBodySchema = z.object({
  expected_version: z.number().int().positive(),
  ro_expected_version: z.number().int().positive().optional(),
  line_type: LineTypeSchema.optional(),
  inventory_item_id: z.string().uuid().nullable().optional(),
  description: z.string().trim().min(1).optional(),
  sku: z.string().trim().nullable().optional(),
  brand: z.string().trim().nullable().optional(),
  part_condition: PartConditionSchema.optional(),
  qty: z.number().finite().nonnegative().optional(),
  billed_hours: z.number().finite().nonnegative().optional(),
  flagged_hours: z.number().finite().nonnegative().optional(),
  unit_cost_cents: z.number().int().nonnegative().optional(),
  unit_price_cents: z.number().int().nonnegative().optional(),
  core_cost_cents: z.number().int().nonnegative().optional(),
  core_price_cents: z.number().int().nonnegative().optional(),
  discount_cents: z.number().int().nonnegative().optional(),
  discount_tax_scope: DiscountTaxScopeSchema.nullable().optional(),
  labor_rate_cents: z.number().int().nonnegative().optional(),
  is_taxable: z.boolean().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
});

const DeleteLineItemQuerySchema = z.object({
  expected_version: z.coerce.number().int().positive().optional(),
});

const ApplyCannedJobBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  canned_job_id: z.string().uuid(),
  option_tier: JobOptionTierSchema.optional().default('SINGLE'),
  option_group_id: z.string().uuid().nullable().optional(),
});

const CreateRevisionBodySchema = z.object({
  revision_type: RoRevisionTypeSchema.optional(),
  teardown_meta_jsonb: TeardownMetaSchema.optional(),
  teardown_meta: TeardownMetaSchema.optional(),
  expires_in_hours: z.number().int().positive().max(24 * 30).optional().default(24 * 7),
});

const RecordManualAuthBodySchema = z.object({
  ro_revision_id: z.string().uuid(),
  channel: z.enum(['PORTAL_ESIGN', 'SMS_CONFIRM', 'PHONE_ORAL', 'IN_PERSON_SIGN', 'FLEET_PO']),
  authorizer_name: z.string().trim().min(1),
  authorizer_contact: z.string().trim().min(1),
  old_parts_return_ack: z.union([z.boolean(), OldPartsReturnPrefSchema]).optional().default(false),
  authorized_job_ids: z.array(z.string().uuid()).optional(),
  declined_job_ids: z.array(z.string().uuid()).optional(),
});

function formatLineItemRow(row: DbLineItemRow) {
  return {
    ...row,
    qty: Number(row.qty),
    billed_hours: Number(row.billed_hours),
    flagged_hours: Number(row.flagged_hours),
    unit_cost_cents: Number(row.unit_cost_cents),
    unit_price_cents: Number(row.unit_price_cents),
    core_cost_cents: Number(row.core_cost_cents),
    core_price_cents: Number(row.core_price_cents),
    discount_cents: Number(row.discount_cents),
    line_subtotal_cents: Number(row.line_subtotal_cents),
    labor_rate_cents: Number(row.labor_rate_cents),
  };
}

const STARTER_CANNED_JOBS = [
  {
    code: 'OIL-SYN',
    title: 'Full Synthetic Oil & Filter Service',
    category: 'MAINTENANCE',
    customer_description: 'Drain and refill with full synthetic motor oil, replace OEM filter, and perform multi-point fluid check.',
    default_hours: '0.50',
    lines: [
      { line_type: 'REPAIR_LABOR', description: 'Synthetic Oil & Filter Change Labor', qty: '1.0000', billed_hours: '0.50', unit_cost_cents: 0, unit_price_cents: 0 },
      { line_type: 'PART', description: 'Full Synthetic Motor Oil (5 Qt)', qty: '5.0000', billed_hours: '0.00', unit_cost_cents: 650, unit_price_cents: 1350 },
      { line_type: 'PART', description: 'Spin-On Oil Filter', qty: '1.0000', billed_hours: '0.00', unit_cost_cents: 550, unit_price_cents: 1450 },
    ],
  },
  {
    code: 'BRK-FRT',
    title: 'Front Brake Pads & Rotors Replacement',
    category: 'BRAKES',
    customer_description: 'Replace front disc brake pads and rotors, clean and lubricate caliper slides, and road test.',
    default_hours: '1.80',
    lines: [
      { line_type: 'REPAIR_LABOR', description: 'Front Brake Pad & Rotor R&R Labor', qty: '1.0000', billed_hours: '1.80', unit_cost_cents: 0, unit_price_cents: 0 },
      { line_type: 'PART', description: 'Ceramic Front Brake Pad Set', qty: '1.0000', billed_hours: '0.00', unit_cost_cents: 4200, unit_price_cents: 9400 },
      { line_type: 'PART', description: 'Coated Front Brake Rotor', qty: '2.0000', billed_hours: '0.00', unit_cost_cents: 5400, unit_price_cents: 11200 },
    ],
  },
  {
    code: 'DIAG-CHK',
    title: 'Check Engine Light / OBD-II Diagnostic',
    category: 'DIAGNOSTICS',
    customer_description: 'Scan fault codes, review freeze-frame data, and test primary circuit integrity.',
    default_hours: '1.00',
    lines: [
      { line_type: 'DIAGNOSTIC_LABOR', description: 'OBD-II & Electrical System Diagnostics', qty: '1.0000', billed_hours: '1.00', unit_cost_cents: 0, unit_price_cents: 0 },
    ],
  },
] as const;

async function ensureStarterCannedJobs(
  client: import('pg').PoolClient,
  shopId: string,
): Promise<void> {
  const countRes = await client.query<{ cnt: string }>(
    'SELECT count(*) AS cnt FROM canned_jobs WHERE shop_id = $1',
    [shopId],
  );
  if (Number(countRes.rows[0]?.cnt ?? '0') > 0) return;

  for (const job of STARTER_CANNED_JOBS) {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO canned_jobs (shop_id, code, title, category, customer_description, default_hours)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (shop_id, code) DO NOTHING
       RETURNING id`,
      [shopId, job.code, job.title, job.category, job.customer_description, job.default_hours],
    );
    const cjId = inserted.rows[0]?.id;
    if (!cjId) continue;

    for (let idx = 0; idx < job.lines.length; idx += 1) {
      const l = job.lines[idx]!;
      await client.query(
        `INSERT INTO canned_job_lines (
           shop_id, canned_job_id, line_type, description, qty, billed_hours,
           unit_cost_cents, unit_price_cents, sort_order
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          shopId,
          cjId,
          l.line_type,
          l.description,
          l.qty,
          l.billed_hours,
          l.unit_cost_cents,
          l.unit_price_cents,
          idx + 1,
        ],
      );
    }
  }
}

async function buildFullRoDetail(
  client: import('pg').PoolClient,
  shopId: string,
  roId: string,
) {
  const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1', [roId]);
  const ro = roRes.rows[0];
  if (!ro) {
    throw new ApiError(404, 'RO_NOT_FOUND', `Repair order ${roId} not found`);
  }

  const pricingCtx = await loadShopPricingContext(client, shopId);
  const custVehPricing = await loadCustomerAndVehiclePricing(
    client,
    ro.customer_id as string,
    ro.vehicle_id as string,
  );

  const custRes = await client.query('SELECT * FROM customers WHERE id = $1', [ro.customer_id]);
  const vehRes = await client.query('SELECT * FROM vehicles WHERE id = $1', [ro.vehicle_id]);
  const jobsRes = await client.query(
    'SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC, created_at ASC',
    [roId],
  );
  const linesRes = await client.query<DbLineItemRow>(
    'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC, created_at ASC',
    [roId],
  );
  const revsRes = await client.query(
    'SELECT * FROM ro_revisions WHERE ro_id = $1 ORDER BY revision_number DESC',
    [roId],
  );
  const authRes = await client.query(
    'SELECT * FROM authorization_events WHERE ro_id = $1 ORDER BY authorized_at DESC',
    [roId],
  );
  const inspRes = await client.query(
    'SELECT * FROM inspections WHERE ro_id = $1 ORDER BY created_at DESC LIMIT 1',
    [roId],
  );
  const poRes = await client.query(
    'SELECT * FROM purchase_orders WHERE ro_id = $1 ORDER BY created_at DESC',
    [roId],
  );
  const coreRes = await client.query(
    'SELECT * FROM core_returns WHERE ro_id = $1 ORDER BY created_at ASC',
    [roId],
  );
  const invRes = await client.query(
    'SELECT * FROM invoices WHERE ro_id = $1 ORDER BY finalized_at DESC',
    [roId],
  );

  const activeRev = revsRes.rows.find(
    (r) => r.id === ro.active_authorized_revision_id || r.status === 'AUTHORIZED',
  );
  const activeAuthEvent = activeRev
    ? authRes.rows.find((a) => a.ro_revision_id === activeRev.id)
    : undefined;
  const authorizedCeilingCents = activeRev
    ? toBigInt(
        activeAuthEvent?.authorized_total_cents ??
          (toBigInt(ro.promised_ceiling_cents) > 0n
            ? ro.promised_ceiling_cents
            : activeRev.authorized_ceiling_cents),
      )
    : toBigInt(ro.promised_ceiling_cents);

  const declinedJobIds = new Set(
    jobsRes.rows
      .filter((j) => j.approval_status === 'DECLINED')
      .map((j) => j.id as string),
  );

  const financialSummary = computeRoFinancialSummary({
    lines: linesRes.rows,
    pricingCtx,
    customerTaxExempt: custVehPricing.customerTaxExempt,
    taxExemptCertNo: custVehPricing.taxExemptCertNo,
    authorizedCeilingCents,
    hasActiveAuthorizedRevision: Boolean(activeRev),
    excludeDeclinedJobIds: declinedJobIds.size > 0 ? declinedJobIds : undefined,
  });

  const vehicle = vehRes.rows[0]!;
  const deepLinks = new ExternalDeepLinkLauncher().buildAllLinks({
    vin: (vehicle.vin as string | null) ?? undefined,
    year: (vehicle.year as number | null) ?? undefined,
    make: (vehicle.make as string | null) ?? undefined,
    model: (vehicle.model as string | null) ?? undefined,
    engine: (vehicle.engine as string | null) ?? undefined,
  });

  let inspectionDetail = null;
  const inspectionRow = inspRes.rows[0];
  if (inspectionRow) {
    const itemsRes = await client.query(
      'SELECT * FROM inspection_items WHERE inspection_id = $1 ORDER BY sort_order ASC',
      [inspectionRow.id],
    );
    const mediaRes = await client.query(
      'SELECT * FROM inspection_media WHERE inspection_id = $1 ORDER BY created_at ASC',
      [inspectionRow.id],
    );
    inspectionDetail = {
      ...inspectionRow,
      items: itemsRes.rows,
      media: mediaRes.rows.map((m) => ({
        ...m,
        byte_size: Number(m.byte_size),
        url: `/v1/media/${m.id}/blob`,
      })),
    };
  }

  const lineItemsByJob = new Map<string, ReturnType<typeof formatLineItemRow>[]>();
  for (const li of linesRes.rows) {
    const formatted = formatLineItemRow(li);
    const list = lineItemsByJob.get(li.job_id) ?? [];
    list.push(formatted);
    lineItemsByJob.set(li.job_id, list);
  }

  const jobsWithLines = jobsRes.rows.map((j) => ({
    ...j,
    line_items: lineItemsByJob.get(j.id as string) ?? [],
  }));

  const mappedRevisions = revsRes.rows.map((r) => ({
    ...r,
    authorized_ceiling_cents: toSafeNumber(r.authorized_ceiling_cents),
    parts_subtotal_cents: toSafeNumber(r.parts_subtotal_cents),
    labor_subtotal_cents: toSafeNumber(r.labor_subtotal_cents),
    sublet_subtotal_cents: toSafeNumber(r.sublet_subtotal_cents),
    fees_subtotal_cents: toSafeNumber(r.fees_subtotal_cents),
    cores_subtotal_cents: toSafeNumber(r.cores_subtotal_cents),
    discount_cents: toSafeNumber(r.discount_cents),
    tax_cents: toSafeNumber(r.tax_cents),
    grand_total_cents: toSafeNumber(r.grand_total_cents),
  }));

  const mappedAuthEvents = authRes.rows.map((a) => ({
    ...a,
    delta_cents: toSafeNumber(a.delta_cents),
    authorized_total_cents: toSafeNumber(a.authorized_total_cents),
  }));

  const mappedInvoices = invRes.rows.map((inv) => ({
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
  }));

  const activeInvoice =
    mappedInvoices.find((inv) => inv.status !== 'VOIDED') ?? mappedInvoices[0] ?? null;

  const roObj = {
    ...ro,
    promised_ceiling_cents: toSafeNumber(ro.promised_ceiling_cents),
  };

  const pendingDeltaCents = activeRev
    ? financialSummary.grand_total_cents - Number(authorizedCeilingCents)
    : 0;

  let appliedPromo = null;
  if (ro.promo_coupon_id) {
    const promoRes = await client.query(
      `SELECT id, shop_id, code, title, description, discount_type, discount_value,
              min_ro_subtotal_cents, max_discount_cents, applies_to_scope,
              starts_at, expires_at, max_redemptions, redemption_count,
              show_on_storefront, is_active, created_at, updated_at
       FROM promo_coupons WHERE id = $1`,
      [ro.promo_coupon_id],
    );
    if (promoRes.rows[0]) {
      appliedPromo = formatPromoDto(promoRes.rows[0]);
    }
  }

  const apptPromoRes = await client.query<{ promo_code: string | null }>(
    `SELECT promo_code FROM appointments
     WHERE ro_id = $1 AND promo_code IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`,
    [roId],
  );
  const promoDiscountCents = ro.promo_coupon_id
    ? linesRes.rows
        .filter((l) => l.line_type === 'DISCOUNT')
        .reduce((acc, l) => acc + Math.abs(toSafeNumber(l.line_subtotal_cents)), 0)
    : 0;

  return {
    ro: roObj,
    repair_order: roObj,
    shop: pricingCtx.shop,
    promo_coupon_id: (ro.promo_coupon_id as string | null) ?? null,
    attributed_campaign_id: (ro.attributed_campaign_id as string | null) ?? null,
    promo_coupon: appliedPromo,
    applied_promo: appliedPromo,
    booked_promo_code: apptPromoRes.rows[0]?.promo_code ?? null,
    promo_discount_cents: promoDiscountCents,
    customer: {
      ...custRes.rows[0],
      fleet_credit_limit_cents: toSafeNumber(custRes.rows[0]?.fleet_credit_limit_cents),
    },
    vehicle: {
      ...vehicle,
      override_labor_rate_cents:
        vehicle.override_labor_rate_cents !== null
          ? toSafeNumber(vehicle.override_labor_rate_cents)
          : null,
    },
    jobs: jobsWithLines,
    line_items: linesRes.rows.map(formatLineItemRow),
    financials: {
      ...financialSummary,
      ...financialSummary.counter_metrics,
      authorized_ceiling_cents: activeRev
        ? Number(authorizedCeilingCents)
        : null,
      pending_delta_cents: pendingDeltaCents,
    },
    financial_summary: financialSummary,
    revisions: mappedRevisions,
    authorizations: mappedAuthEvents,
    authorization_events: mappedAuthEvents,
    inspection: inspectionDetail,
    purchase_orders: poRes.rows,
    core_returns: coreRes.rows.map((c) => ({
      ...c,
      customer_core_cents: toSafeNumber(c.customer_core_cents),
      customer_core_tax_cents: toSafeNumber(c.customer_core_tax_cents),
      vendor_core_cents: toSafeNumber(c.vendor_core_cents),
    })),
    invoice: activeInvoice,
    invoices: mappedInvoices,
    repair_links: deepLinks,
  };
}

export function registerRepairOrderRoutes(app: FastifyInstance, ctx: AppContext): void {
  const nhtsa = new NhtsaVehicleProvider({ timeoutMs: 2500 });

  app.get('/v1/dispatch', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      lane_status?: string;
      q?: string;
      waiter?: string;
      is_waiter?: string;
    };

    const rows = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.lane_status) {
        params.push(query.lane_status);
        clauses.push(`ro.lane_status = $${params.length}`);
      }
      if (query.waiter === 'true' || query.is_waiter === 'true') {
        clauses.push('ro.is_waiter = true');
      } else if (query.is_waiter === 'false') {
        clauses.push('ro.is_waiter = false');
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(c.first_name ILIKE $${params.length} OR c.last_name ILIKE $${params.length} OR c.company_name ILIKE $${params.length} OR v.vin ILIKE $${params.length} OR v.license_plate ILIKE $${params.length} OR CAST(ro.ro_number AS TEXT) ILIKE $${params.length})`,
        );
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT ro.id, ro.ro_number, ro.lane_status, ro.bay_label, ro.key_tag, ro.is_waiter,
                ro.customer_concern, ro.odometer_in, ro.promised_at, ro.promised_ceiling_cents,
                ro.is_teardown, ro.lead_tech_user_id, ro.version, ro.updated_at,
                c.id AS customer_id, c.first_name, c.last_name, c.company_name, c.customer_type,
                v.id AS vehicle_id, v.year, v.make, v.model, v.vin, v.license_plate,
                u.full_name AS lead_tech_name,
                COALESCE(SUM(li.line_subtotal_cents), 0) AS subtotal_cents
         FROM repair_orders ro
         JOIN customers c ON c.id = ro.customer_id
         JOIN vehicles v ON v.id = ro.vehicle_id
         LEFT JOIN users u ON u.id = ro.lead_tech_user_id
         LEFT JOIN line_items li ON li.ro_id = ro.id
         ${whereSql}
         GROUP BY ro.id, c.id, v.id, u.full_name
         ORDER BY ro.updated_at DESC
         LIMIT 200`,
        params,
      );

      const roIds = res.rows.map((r) => r.id as string);
      const poRowsByRo = new Map<
        string,
        Array<{
          status: string;
          promised_eta_at: string | null;
          delivered_at: string | null;
          sla_status: string;
          delivery_method: string | null;
          vendor_name: string | null;
          branch_name: string | null;
          has_backordered_line: boolean;
        }>
      >();

      if (roIds.length > 0) {
        const poRes = await client.query<{
          ro_id: string;
          status: string;
          promised_eta_at: string | null;
          delivered_at: string | null;
          sla_status: string;
          delivery_method: string | null;
          vendor_name: string | null;
          branch_name: string | null;
          has_backordered_line: boolean;
        }>(
          `SELECT po.ro_id, po.status, po.promised_eta_at, po.delivered_at,
                  po.sla_status, po.delivery_method,
                  v.name AS vendor_name, sb.branch_name,
                  EXISTS (
                    SELECT 1 FROM po_lines pl
                    WHERE pl.po_id = po.id AND pl.status = 'BACKORDERED'
                  ) AS has_backordered_line
           FROM purchase_orders po
           JOIN vendors v ON v.id = po.vendor_id
           LEFT JOIN supplier_branches sb ON sb.id = po.supplier_branch_id
           WHERE po.ro_id = ANY($1::uuid[])
             AND po.status <> 'CANCELLED'
           ORDER BY po.promised_eta_at ASC NULLS LAST`,
          [roIds],
        );

        for (const p of poRes.rows) {
          const list = poRowsByRo.get(p.ro_id) ?? [];
          list.push(p);
          poRowsByRo.set(p.ro_id, list);
        }
      }

      const wipRes = await client.query<{ open_wip_cents: string }>(
        `SELECT COALESCE(SUM(li.line_subtotal_cents), 0) AS open_wip_cents
         FROM repair_orders ro
         LEFT JOIN line_items li ON li.ro_id = ro.id
         LEFT JOIN jobs j ON j.id = li.job_id
         WHERE ro.lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS', 'IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP')
           AND (j.id IS NULL OR j.approval_status <> 'DECLINED')`,
      );

      const kioskRes = await client.query<{
        id: string;
        key_tag_code: string;
        customer_name: string;
        vehicle_year: number | null;
        vehicle_make: string;
        vehicle_model: string;
        status: string;
        created_at: Date | string;
      }>(
        `SELECT id, key_tag_code, customer_name, vehicle_year, vehicle_make, vehicle_model, status, created_at
         FROM kiosk_dropoffs
         WHERE status IN ('WAITING_KEYS', 'CHECKED_IN')
         ORDER BY created_at ASC
         LIMIT 20`,
      );

      return {
        roRows: res.rows,
        poRowsByRo,
        openWipCents: toSafeNumber(wipRes.rows[0]?.open_wip_cents ?? '0'),
        pendingKioskDropoffs: kioskRes.rows.map((k) => ({
          id: k.id,
          key_tag_code: k.key_tag_code,
          customer_name: k.customer_name,
          vehicle_label: [k.vehicle_year, k.vehicle_make, k.vehicle_model].filter(Boolean).join(' '),
          status: k.status,
          created_at: k.created_at instanceof Date ? k.created_at.toISOString() : String(k.created_at),
        })),
      };
    });

    const now = new Date();
    const cards = rows.roRows.map((r) => {
      const subtotal = toSafeNumber(r.subtotal_cents);
      const customerName =
        (r.company_name as string | null) ||
        `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim() ||
        'Customer';
      const vehicleLabel =
        [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle';

      const pos = rows.poRowsByRo.get(r.id as string) ?? [];
      let openPoCount = 0;
      let receivedPoCount = 0;
      let earliestEtaAt: string | null = null;
      let maxLateMinutes = 0;
      let primaryVendorName: string | null = null;
      let primaryBranchName: string | null = null;
      let deliveryMethod: string | null = null;
      type DispatchPartsSlaStatus =
        | 'NONE'
        | 'DELIVERED'
        | 'ON_TRACK'
        | 'DUE_SOON'
        | 'LATE'
        | 'BACKORDERED';
      let worstSla: DispatchPartsSlaStatus = 'NONE';

      const slaRank: Record<DispatchPartsSlaStatus, number> = {
        NONE: 0,
        DELIVERED: 1,
        ON_TRACK: 2,
        DUE_SOON: 3,
        LATE: 4,
        BACKORDERED: 5,
      };

      for (const po of pos) {
        const isClosed = po.status === 'RECEIVED' || po.status === 'BILLED';
        if (isClosed) {
          receivedPoCount += 1;
          if (slaRank['DELIVERED'] > slaRank[worstSla]) {
            worstSla = 'DELIVERED';
          }
          continue;
        }

        openPoCount += 1;
        if (!primaryVendorName) primaryVendorName = po.vendor_name;
        if (!primaryBranchName) primaryBranchName = po.branch_name;
        if (!deliveryMethod) deliveryMethod = po.delivery_method;
        if (po.promised_eta_at && (!earliestEtaAt || po.promised_eta_at < earliestEtaAt)) {
          earliestEtaAt = po.promised_eta_at;
        }

        if (po.has_backordered_line) {
          worstSla = 'BACKORDERED';
          continue;
        }

        const evalRes = evaluatePoSlaStatus({
          status: po.status,
          promisedEtaAt: po.promised_eta_at ? new Date(po.promised_eta_at) : null,
          deliveredAt: po.delivered_at ? new Date(po.delivered_at) : null,
          hasBackorderedLine: false,
          now,
        });

        let candidate: DispatchPartsSlaStatus = 'ON_TRACK';
        if (evalRes.effective === 'LATE' || evalRes.effective === 'MISSED' || po.sla_status === 'LATE' || po.sla_status === 'MISSED') {
          candidate = 'LATE';
          maxLateMinutes = Math.max(maxLateMinutes, evalRes.lateMinutes);
        } else if (evalRes.effective === 'AT_RISK' || po.sla_status === 'AT_RISK') {
          candidate = 'DUE_SOON';
        }

        if (slaRank[candidate] > slaRank[worstSla]) {
          worstSla = candidate;
        }
      }

      const laneStatus = r.lane_status as string;
      let dispatchStage: 'TO_START' | 'WAITING_PARTS' | 'IN_PROGRESS' | 'FINISHED' = 'TO_START';
      if (['READY_PICKUP', 'INVOICED', 'CLOSED'].includes(laneStatus)) {
        dispatchStage = 'FINISHED';
      } else if (
        laneStatus === 'WAITING_PARTS' ||
        (['INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'IN_BAY', 'QC_ROAD_TEST'].includes(laneStatus) &&
          openPoCount > 0 &&
          (worstSla === 'LATE' || worstSla === 'BACKORDERED'))
      ) {
        dispatchStage = 'WAITING_PARTS';
      } else if (['IN_BAY', 'QC_ROAD_TEST'].includes(laneStatus)) {
        dispatchStage = 'IN_PROGRESS';
      }

      return {
        ...r,
        customer_name: customerName,
        vehicle_label: vehicleLabel,
        promised_ceiling_cents: toSafeNumber(r.promised_ceiling_cents),
        subtotal_cents: subtotal,
        grand_total_cents: subtotal,
        dispatch_stage: dispatchStage,
        parts_eta_summary: {
          open_po_count: openPoCount,
          received_po_count: receivedPoCount,
          earliest_eta_at: earliestEtaAt,
          sla_status: worstSla,
          late_minutes: maxLateMinutes,
          primary_vendor_name: primaryVendorName,
          primary_branch_name: primaryBranchName,
          delivery_method: deliveryMethod,
        },
      };
    });

    return reply.send({
      cards,
      repair_orders: cards,
      open_wip_cents: rows.openWipCents,
      pending_kiosk_dropoffs_count: rows.pendingKioskDropoffs.length,
      pending_kiosk_dropoffs: rows.pendingKioskDropoffs,
    });
  });

  app.get('/v1/repair-orders/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      return buildFullRoDetail(client, session.shopId, id);
    });

    return reply.send(detail);
  });

  app.get('/v1/repair-orders/:id/safety-alerts', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const vehicle = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        year: number | null;
        make: string | null;
        model: string | null;
        vin: string | null;
        engine: string | null;
      }>(
        `SELECT v.year, v.make, v.model, v.vin, v.engine
         FROM repair_orders ro JOIN vehicles v ON v.id = ro.vehicle_id
         WHERE ro.id = $1`,
        [id],
      );
      return res.rows[0];
    });

    if (!vehicle) {
      throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
    }

    const deepLinks = new ExternalDeepLinkLauncher().buildAllLinks({
      vin: vehicle.vin ?? undefined,
      year: vehicle.year ?? undefined,
      make: vehicle.make ?? undefined,
      model: vehicle.model ?? undefined,
      engine: vehicle.engine ?? undefined,
    });

    const safetyAlerts =
      vehicle.year && vehicle.make && vehicle.model
        ? await nhtsa.getSafetyAlerts({
            year: vehicle.year,
            make: vehicle.make,
            model: vehicle.model,
          })
        : {
            recalls: [],
            tsbSummaries: [],
            vinSpecificRecallVerified: false,
          };

    return reply.send({ safety_alerts: safetyAlerts, repair_links: deepLinks });
  });

  app.patch('/v1/repair-orders/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = UpdateRoBodySchema.parse(request.body);

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      if (ro.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order was modified by another user', {
          current_version: ro.version,
          server_record: ro,
        });
      }

      if (body.lane_status && body.lane_status !== ro.lane_status) {
        assertTransitionRepairOrder(ro.lane_status, body.lane_status);

        // Enforce BAR ceiling before transitioning into active work / ready lanes
        if (
          body.lane_status === 'IN_BAY' ||
          body.lane_status === 'QC_ROAD_TEST' ||
          body.lane_status === 'READY_PICKUP'
        ) {
          const snapshot = await buildFullRoDetail(client, session.shopId, id);
          if (
            (snapshot.shop.compliance_profile === 'CA_BAR' ||
              snapshot.shop.compliance_profile === 'NY_82' ||
              snapshot.shop.compliance_profile === 'FL_559') &&
            !ro.active_authorized_revision_id
          ) {
            throw new ApiError(
              422,
              'BAR_AUTHORIZATION_REQUIRED',
              `Cannot move RO to ${body.lane_status} without customer estimate authorization under ${snapshot.shop.compliance_profile}`,
            );
          }
          if (snapshot.financial_summary.bar_ceiling.requires_reauthorization) {
            throw new ApiError(
              422,
              'BAR_CEILING_EXCEEDED',
              `Estimate exceeds authorized ceiling by ${snapshot.financial_summary.bar_ceiling.overage_cents} cents; supplemental customer authorization required`,
              { bar_ceiling: snapshot.financial_summary.bar_ceiling },
            );
          }
        }
      }

      const nextTeardownMeta =
        body.teardown_meta_jsonb !== undefined ? body.teardown_meta_jsonb : ro.teardown_meta_jsonb;

      await client.query(
        `UPDATE repair_orders
         SET lane_status = COALESCE($1, lane_status),
             bay_label = CASE WHEN $2::boolean THEN $3 ELSE bay_label END,
             key_tag = CASE WHEN $4::boolean THEN $5 ELSE key_tag END,
             is_waiter = COALESCE($6, is_waiter),
             lead_tech_user_id = CASE WHEN $7::boolean THEN $8 ELSE lead_tech_user_id END,
             odometer_in = CASE WHEN $9::boolean THEN $10 ELSE odometer_in END,
             odometer_out = CASE WHEN $11::boolean THEN $12 ELSE odometer_out END,
             customer_concern = CASE WHEN $13::boolean THEN $14 ELSE customer_concern END,
             is_teardown = COALESCE($15, is_teardown),
             teardown_meta_jsonb = $16::jsonb,
             old_parts_return_pref = COALESCE($17, old_parts_return_pref),
             promised_at = CASE WHEN $18::boolean THEN $19 ELSE promised_at END,
             version = version + 1,
             updated_at = now()
         WHERE id = $20`,
        [
          body.lane_status ?? null,
          body.bay_label !== undefined,
          body.bay_label ?? null,
          body.key_tag !== undefined,
          body.key_tag ?? null,
          body.is_waiter ?? null,
          body.lead_tech_user_id !== undefined,
          body.lead_tech_user_id ?? null,
          body.odometer_in !== undefined,
          body.odometer_in ?? null,
          body.odometer_out !== undefined,
          body.odometer_out ?? null,
          body.customer_concern !== undefined,
          body.customer_concern ?? null,
          body.is_teardown ?? null,
          nextTeardownMeta ? JSON.stringify(nextTeardownMeta) : null,
          body.old_parts_return_pref ?? null,
          body.promised_at !== undefined,
          body.promised_at ?? null,
          id,
        ],
      );

      if (body.lane_status === 'VOIDED' && ro.lane_status !== 'VOIDED') {
        const trackedRes = await client.query<{
          id: string;
          inventory_item_id: string;
          qty: string;
        }>(
          `SELECT li.id, li.inventory_item_id, li.qty
           FROM line_items li
           JOIN jobs j ON j.id = li.job_id
           WHERE li.ro_id = $1
             AND li.line_type = 'PART'
             AND li.inventory_item_id IS NOT NULL
             AND j.approval_status NOT IN ('DECLINED', 'DEFERRED')`,
          [id],
        );
        const deltas: RoStockReservationDelta[] = trackedRes.rows
          .map((li) => ({
            inventoryItemId: li.inventory_item_id,
            reserveDeltaMicro: -qtyToMicro(li.qty),
            roId: id,
            roLineItemId: li.id,
            reason: 'Repair order voided — stock reservation released',
          }))
          .filter((d) => d.reserveDeltaMicro !== 0n);
        if (deltas.length > 0) {
          await reconcileRoPartStock({
            client,
            shopId: session.shopId,
            userId: session.userId,
            deltas,
          });
        }
      }

      if (body.lane_status === 'INVOICED' || body.lane_status === 'CLOSED') {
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
        entityType: 'repair_order',
        entityId: id,
        action: body.lane_status ? `LANE_${body.lane_status}` : 'UPDATE',
        before: { lane_status: ro.lane_status, version: ro.version },
        after: { lane_status: body.lane_status ?? ro.lane_status, version: ro.version + 1 },
        ipAddress: request.ip,
      });

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { ok: true, ...full };
    });

    if (body.lane_status) {
      ctx.events.publish(session.shopId, 'ro.lane_changed', {
        roId: id,
        laneStatus: detail.repair_order.lane_status,
      });
    } else {
      ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    }

    return reply.send(detail);
  });

  app.post('/v1/repair-orders/:id/jobs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = CreateJobBodySchema.parse(request.body);

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      if (body.expected_version !== undefined && ro.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order version mismatch', {
          current_version: ro.version,
          server_record: ro,
        });
      }

      const sortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM jobs WHERE ro_id = $1',
        [id],
      );
      const sortOrder = body.sort_order ?? (sortRes.rows[0]?.max_sort ?? 0) + 1;

      const jobInsertRes = await client.query(
        `INSERT INTO jobs (
           shop_id, ro_id, option_group_id, option_tier, title, customer_description,
           tech_user_id, canned_job_id, inspection_item_id, sort_order
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          session.shopId,
          id,
          body.option_group_id ?? null,
          body.option_tier,
          body.title,
          body.customer_description ?? null,
          body.tech_user_id ?? null,
          body.canned_job_id ?? null,
          body.inspection_item_id ?? null,
          sortOrder,
        ],
      );

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { job: jobInsertRes.rows[0]!, ...full };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    return reply.code(201).send(detail);
  });

  app.patch('/v1/repair-orders/:id/jobs/:jobId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id, jobId } = request.params as { id: string; jobId: string };
    const body = UpdateJobBodySchema.parse(request.body);

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const jobRes = await client.query(
        'SELECT * FROM jobs WHERE id = $1 AND ro_id = $2 FOR UPDATE',
        [jobId, id],
      );
      const job = jobRes.rows[0];
      if (!job) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found');

      if (body.expected_version !== undefined && job.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Job version mismatch', {
          current_version: job.version,
          server_record: job,
        });
      }

      if (body.work_status === 'IN_PROGRESS') {
        const snapshot = await buildFullRoDetail(client, session.shopId, id);
        if (
          (snapshot.shop.compliance_profile === 'CA_BAR' ||
            snapshot.shop.compliance_profile === 'NY_82' ||
            snapshot.shop.compliance_profile === 'FL_559') &&
          job.approval_status !== 'AUTHORIZED'
        ) {
          throw new ApiError(
            422,
            'BAR_AUTHORIZATION_REQUIRED',
            'Job must be authorized by customer before starting work',
          );
        }
        if (snapshot.financial_summary.bar_ceiling.requires_reauthorization) {
          throw new ApiError(
            422,
            'BAR_CEILING_EXCEEDED',
            `Estimate exceeds authorized ceiling by ${snapshot.financial_summary.bar_ceiling.overage_cents} cents`,
            { bar_ceiling: snapshot.financial_summary.bar_ceiling },
          );
        }
      }

      await client.query(
        `UPDATE jobs
         SET title = COALESCE($1, title),
             customer_description = CASE WHEN $2::boolean THEN $3 ELSE customer_description END,
             tech_user_id = CASE WHEN $4::boolean THEN $5 ELSE tech_user_id END,
             work_status = COALESCE($6, work_status),
             approval_status = COALESCE($7, approval_status),
             option_tier = COALESCE($8, option_tier),
             version = version + 1,
             updated_at = now()
         WHERE id = $9`,
        [
          body.title ?? null,
          body.customer_description !== undefined,
          body.customer_description ?? null,
          body.tech_user_id !== undefined,
          body.tech_user_id ?? null,
          body.work_status ?? null,
          body.approval_status ?? null,
          body.option_tier ?? null,
          jobId,
        ],
      );

      if (body.approval_status && body.approval_status !== job.approval_status) {
        const wasActive =
          job.approval_status !== 'DECLINED' && job.approval_status !== 'DEFERRED';
        const nextActive =
          body.approval_status !== 'DECLINED' && body.approval_status !== 'DEFERRED';
        if (wasActive !== nextActive) {
          const trackedRes = await client.query<{
            id: string;
            inventory_item_id: string;
            qty: string;
          }>(
            `SELECT id, inventory_item_id, qty
             FROM line_items
             WHERE job_id = $1 AND line_type = 'PART' AND inventory_item_id IS NOT NULL`,
            [jobId],
          );
          const deltas: RoStockReservationDelta[] = trackedRes.rows
            .map((li) => {
              const qMicro = qtyToMicro(li.qty);
              return {
                inventoryItemId: li.inventory_item_id,
                reserveDeltaMicro: nextActive ? qMicro : -qMicro,
                roId: id,
                roLineItemId: li.id,
                reason: nextActive
                  ? 'Job restored to active — stock re-reserved'
                  : `Job marked ${body.approval_status} — stock released`,
              };
            })
            .filter((d) => d.reserveDeltaMicro !== 0n);
          if (deltas.length > 0) {
            await reconcileRoPartStock({
              client,
              shopId: session.shopId,
              userId: session.userId,
              deltas,
            });
          }
        }
      }

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { ok: true, ...full };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    return reply.send(detail);
  });

  app.post('/v1/repair-orders/:id/line-items', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = CreateLineItemBodySchema.parse(request.body);
    if (body.line_type === 'DISCOUNT' || body.discount_cents > 0) {
      requirePermission(session, 'ro.discounts_apply');
    }

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      if (ro.lane_status === 'INVOICED' || ro.lane_status === 'CLOSED' || ro.lane_status === 'VOIDED') {
        throw new ApiError(422, 'RO_LOCKED', `Cannot add line items to ${ro.lane_status} RO`);
      }

      if (body.expected_version !== undefined && ro.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order version mismatch', {
          current_version: ro.version,
          server_record: ro,
        });
      }

      const jobCheck = await client.query<{ id: string; approval_status: string }>(
        'SELECT id, approval_status FROM jobs WHERE id = $1 AND ro_id = $2',
        [body.job_id, id],
      );
      if (!jobCheck.rows[0]) {
        throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found on this RO');
      }
      const parentJobActive =
        jobCheck.rows[0].approval_status !== 'DECLINED' &&
        jobCheck.rows[0].approval_status !== 'DEFERRED';

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const resolved = resolveNewLineItemFinancials({
        lineType: body.line_type,
        qty: body.qty,
        billedHours: body.billed_hours,
        unitCostCents: body.unit_cost_cents,
        unitPriceCents: body.unit_price_cents,
        corePriceCents: body.core_price_cents,
        discountCents: body.discount_cents,
        discountTaxScope: body.discount_tax_scope ?? null,
        laborRateCents: body.labor_rate_cents,
        isTaxableOverride: body.is_taxable,
        pricingCtx,
        customerLaborMatrix: custVehPricing.customerLaborMatrix,
        customerPartsMatrix: custVehPricing.customerPartsMatrix,
        vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
      });

      const sortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
        [id],
      );
      const sortOrder = body.sort_order ?? (sortRes.rows[0]?.max_sort ?? 0) + 1;

      const insertedLineRes = await client.query<DbLineItemRow>(
        `INSERT INTO line_items (
           shop_id, ro_id, job_id, line_type, discount_tax_scope, part_condition,
           description, sku, brand, vendor_id, inventory_item_id, qty, billed_hours,
           flagged_hours, unit_cost_cents, unit_price_cents, core_cost_cents, core_price_cents,
           discount_cents, line_subtotal_cents, is_taxable, tax_category, labor_rate_cents,
           matrix_tier_label, tech_user_id, sort_order
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12, $13,
           $14, $15, $16, $17, $18,
           $19, $20, $21, $22, $23,
           $24, $25, $26
         ) RETURNING *`,
        [
          session.shopId,
          id,
          body.job_id,
          body.line_type,
          body.discount_tax_scope ?? null,
          body.part_condition,
          body.description,
          body.sku ?? null,
          body.brand ?? null,
          body.vendor_id ?? null,
          body.inventory_item_id ?? null,
          body.qty.toFixed(4),
          body.billed_hours.toFixed(2),
          body.flagged_hours.toFixed(2),
          body.unit_cost_cents,
          resolved.unitPriceCents.toString(),
          body.core_cost_cents,
          body.core_price_cents,
          body.discount_cents,
          resolved.lineSubtotalCents.toString(),
          resolved.isTaxable,
          resolved.taxCategory,
          resolved.laborRateCents.toString(),
          resolved.matrixTierLabel,
          body.tech_user_id ?? null,
          sortOrder,
        ],
      );

      if (body.line_type === 'PART' && body.inventory_item_id && parentJobActive) {
        const qMicro = qtyToMicro(body.qty);
        if (qMicro > 0n) {
          await reconcileRoPartStock({
            client,
            shopId: session.shopId,
            userId: session.userId,
            deltas: [
              {
                inventoryItemId: body.inventory_item_id,
                reserveDeltaMicro: qMicro,
                roId: id,
                roLineItemId: insertedLineRes.rows[0]!.id,
                reason: `Reserved for RO line: ${body.description}`,
              },
            ],
          });
        }
      }

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { line_item: formatLineItemRow(insertedLineRes.rows[0]!), ...full };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    return reply.code(201).send(detail);
  });

  app.patch('/v1/repair-orders/:id/line-items/:lineItemId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id, lineItemId } = request.params as { id: string; lineItemId: string };
    const body = UpdateLineItemBodySchema.parse(request.body);
    if (body.line_type === 'DISCOUNT' || (body.discount_cents !== undefined && body.discount_cents > 0)) {
      requirePermission(session, 'ro.discounts_apply');
    }

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      if (body.ro_expected_version !== undefined && ro.version !== body.ro_expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order version mismatch', {
          current_version: ro.version,
          server_record: ro,
        });
      }

      const liRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE id = $1 AND ro_id = $2 FOR UPDATE',
        [lineItemId, id],
      );
      const li = liRes.rows[0];
      if (!li) throw new ApiError(404, 'LINE_ITEM_NOT_FOUND', 'Line item not found');
      if (li.line_type === 'DISCOUNT') {
        requirePermission(session, 'ro.discounts_apply');
      }

      if (li.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Line item was modified by another user', {
          current_version: li.version,
          server_record: formatLineItemRow(li),
        });
      }

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const nextLineType = body.line_type ?? li.line_type;
      const nextInventoryItemId =
        body.inventory_item_id !== undefined ? body.inventory_item_id : li.inventory_item_id;
      const nextQty = body.qty ?? Number(li.qty);
      const nextBilledHours = body.billed_hours ?? Number(li.billed_hours);
      const nextUnitCostCents = body.unit_cost_cents ?? Number(li.unit_cost_cents);
      const nextUnitPriceCents = body.unit_price_cents ?? Number(li.unit_price_cents);
      const nextCorePriceCents = body.core_price_cents ?? Number(li.core_price_cents);
      const nextDiscountCents = body.discount_cents ?? Number(li.discount_cents);
      const nextLaborRateCents = body.labor_rate_cents ?? Number(li.labor_rate_cents);

      const parentJobRes = await client.query<{ approval_status: string }>(
        'SELECT approval_status FROM jobs WHERE id = $1',
        [li.job_id],
      );
      const jobActive =
        parentJobRes.rows[0]?.approval_status !== 'DECLINED' &&
        parentJobRes.rows[0]?.approval_status !== 'DEFERRED';

      const stockDeltas: RoStockReservationDelta[] = [];
      if (li.line_type === 'PART' && li.inventory_item_id && jobActive) {
        const oldMicro = qtyToMicro(li.qty);
        if (oldMicro > 0n) {
          stockDeltas.push({
            inventoryItemId: li.inventory_item_id,
            reserveDeltaMicro: -oldMicro,
            roId: id,
            roLineItemId: li.id,
            reason: 'RO line item modified — prior reservation released',
          });
        }
      }
      if (nextLineType === 'PART' && nextInventoryItemId && jobActive) {
        const newMicro = qtyToMicro(nextQty);
        if (newMicro > 0n) {
          stockDeltas.push({
            inventoryItemId: nextInventoryItemId,
            reserveDeltaMicro: newMicro,
            roId: id,
            roLineItemId: li.id,
            reason: 'RO line item modified — updated stock reserved',
          });
        }
      }
      if (stockDeltas.length > 0) {
        await reconcileRoPartStock({
          client,
          shopId: session.shopId,
          userId: session.userId,
          deltas: stockDeltas,
        });
      }

      const resolved = resolveNewLineItemFinancials({
        lineType: nextLineType,
        qty: nextQty,
        billedHours: nextBilledHours,
        unitCostCents: nextUnitCostCents,
        unitPriceCents: nextUnitPriceCents,
        corePriceCents: nextCorePriceCents,
        discountCents: nextDiscountCents,
        discountTaxScope:
          body.discount_tax_scope !== undefined
            ? body.discount_tax_scope
            : li.discount_tax_scope,
        laborRateCents: nextLaborRateCents,
        isTaxableOverride: body.is_taxable ?? li.is_taxable,
        pricingCtx,
        customerLaborMatrix: custVehPricing.customerLaborMatrix,
        customerPartsMatrix: custVehPricing.customerPartsMatrix,
        vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
      });

      const updatedLiRes = await client.query<DbLineItemRow>(
        `UPDATE line_items
         SET line_type = $22,
             inventory_item_id = $23,
             description = COALESCE($1, description),
             sku = CASE WHEN $2::boolean THEN $3 ELSE sku END,
             brand = CASE WHEN $4::boolean THEN $5 ELSE brand END,
             part_condition = COALESCE($6, part_condition),
             qty = $7,
             billed_hours = $8,
             flagged_hours = $9,
             unit_cost_cents = $10,
             unit_price_cents = $11,
             core_cost_cents = $12,
             core_price_cents = $13,
             discount_cents = $14,
             discount_tax_scope = $15,
             line_subtotal_cents = $16,
             is_taxable = $17,
             labor_rate_cents = $18,
             tech_user_id = CASE WHEN $19::boolean THEN $20 ELSE tech_user_id END,
             version = version + 1,
             updated_at = now()
         WHERE id = $21
         RETURNING *`,
        [
          body.description ?? null,
          body.sku !== undefined,
          body.sku ?? null,
          body.brand !== undefined,
          body.brand ?? null,
          body.part_condition ?? null,
          nextQty.toFixed(4),
          nextBilledHours.toFixed(2),
          (body.flagged_hours ?? Number(li.flagged_hours)).toFixed(2),
          nextUnitCostCents,
          resolved.unitPriceCents.toString(),
          body.core_cost_cents ?? Number(li.core_cost_cents),
          nextCorePriceCents,
          nextDiscountCents,
          body.discount_tax_scope !== undefined
            ? body.discount_tax_scope
            : li.discount_tax_scope,
          resolved.lineSubtotalCents.toString(),
          resolved.isTaxable,
          resolved.laborRateCents.toString(),
          body.tech_user_id !== undefined,
          body.tech_user_id ?? null,
          lineItemId,
          nextLineType,
          nextInventoryItemId,
        ],
      );

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { line_item: formatLineItemRow(updatedLiRes.rows[0]!), ...full };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    return reply.send(detail);
  });

  app.delete('/v1/repair-orders/:id/line-items/:lineItemId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id, lineItemId } = request.params as { id: string; lineItemId: string };
    const query = DeleteLineItemQuerySchema.parse(request.query);

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const liRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE id = $1 AND ro_id = $2 FOR UPDATE',
        [lineItemId, id],
      );
      const li = liRes.rows[0];
      if (!li) throw new ApiError(404, 'LINE_ITEM_NOT_FOUND', 'Line item not found');
      if (li.line_type === 'DISCOUNT') {
        requirePermission(session, 'ro.discounts_apply');
      }

      if (query.expected_version !== undefined && li.version !== query.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Line item version mismatch', {
          current_version: li.version,
        });
      }

      if (li.is_locked_by_auth) {
        throw new ApiError(
          422,
          'LINE_LOCKED_BY_AUTH',
          'Cannot delete an authorized line item; issue a supplement or reversal instead',
        );
      }

      if (li.line_type === 'PART' && li.inventory_item_id) {
        const jobRes = await client.query<{ approval_status: string }>(
          'SELECT approval_status FROM jobs WHERE id = $1',
          [li.job_id],
        );
        const jobActive =
          jobRes.rows[0]?.approval_status !== 'DECLINED' &&
          jobRes.rows[0]?.approval_status !== 'DEFERRED';
        const qMicro = qtyToMicro(li.qty);
        if (jobActive && qMicro > 0n) {
          await reconcileRoPartStock({
            client,
            shopId: session.shopId,
            userId: session.userId,
            deltas: [
              {
                inventoryItemId: li.inventory_item_id,
                reserveDeltaMicro: -qMicro,
                roId: id,
                roLineItemId: li.id,
                reason: 'RO line item deleted — stock reservation released',
              },
            ],
          });
        }
      }

      await client.query('DELETE FROM line_items WHERE id = $1', [lineItemId]);

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { ok: true, ...full };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    return reply.send(detail);
  });

  app.get('/v1/canned-jobs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string };

    const cannedJobs = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await ensureStarterCannedJobs(client, session.shopId);

      const q = query.q?.trim();
      const jobsRes = q
        ? await client.query(
            `SELECT * FROM canned_jobs
             WHERE is_active = true AND (title ILIKE $1 OR code ILIKE $1 OR category ILIKE $1)
             ORDER BY category, title`,
            [`%${q}%`],
          )
        : await client.query(
            'SELECT * FROM canned_jobs WHERE is_active = true ORDER BY category, title',
          );

      const linesRes = await client.query(
        'SELECT * FROM canned_job_lines ORDER BY sort_order ASC',
      );
      const linesByJob = new Map<string, Array<Record<string, unknown>>>();
      for (const line of linesRes.rows) {
        const list = linesByJob.get(line.canned_job_id as string) ?? [];
        list.push({
          ...line,
          qty: Number(line.qty),
          billed_hours: Number(line.billed_hours),
          unit_cost_cents: Number(line.unit_cost_cents),
          unit_price_cents: Number(line.unit_price_cents),
        });
        linesByJob.set(line.canned_job_id as string, list);
      }

      return jobsRes.rows.map((j) => ({
        ...j,
        default_hours: Number(j.default_hours),
        lines: linesByJob.get(j.id as string) ?? [],
      }));
    });

    return reply.send({ canned_jobs: cannedJobs });
  });

  app.post('/v1/repair-orders/:id/apply-canned-job', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = ApplyCannedJobBodySchema.parse(request.body);

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await ensureStarterCannedJobs(client, session.shopId);

      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      if (body.expected_version !== undefined && ro.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order version mismatch', {
          current_version: ro.version,
          server_record: ro,
        });
      }

      const cjRes = await client.query('SELECT * FROM canned_jobs WHERE id = $1', [
        body.canned_job_id,
      ]);
      const cannedJob = cjRes.rows[0];
      if (!cannedJob) {
        throw new ApiError(404, 'CANNED_JOB_NOT_FOUND', 'Canned job not found');
      }

      const cjLinesRes = await client.query(
        'SELECT * FROM canned_job_lines WHERE canned_job_id = $1 ORDER BY sort_order ASC',
        [body.canned_job_id],
      );

      const jobSortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM jobs WHERE ro_id = $1',
        [id],
      );
      const jobSort = (jobSortRes.rows[0]?.max_sort ?? 0) + 1;

      const jobInsert = await client.query<{ id: string }>(
        `INSERT INTO jobs (
           shop_id, ro_id, option_group_id, option_tier, title, customer_description,
           tech_user_id, canned_job_id, sort_order
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          session.shopId,
          id,
          body.option_group_id ?? null,
          body.option_tier,
          cannedJob.title,
          cannedJob.customer_description ?? null,
          ro.lead_tech_user_id ?? null,
          cannedJob.id,
          jobSort,
        ],
      );
      const newJobId = jobInsert.rows[0]!.id;

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const lineSortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
        [id],
      );
      let nextLineSort = (lineSortRes.rows[0]?.max_sort ?? 0) + 1;

      for (const cjl of cjLinesRes.rows) {
        const lineType = cjl.line_type as z.infer<typeof LineTypeSchema>;
        const explicitPrice = Number(cjl.unit_price_cents) > 0 ? Number(cjl.unit_price_cents) : undefined;
        const resolved = resolveNewLineItemFinancials({
          lineType,
          qty: cjl.qty as string,
          billedHours: cjl.billed_hours as string,
          unitCostCents: Number(cjl.unit_cost_cents),
          unitPriceCents: explicitPrice,
          pricingCtx,
          customerLaborMatrix: custVehPricing.customerLaborMatrix,
          customerPartsMatrix: custVehPricing.customerPartsMatrix,
          vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
        });

        await client.query(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description,
             qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
             line_subtotal_cents, is_taxable, tax_category, labor_rate_cents,
             matrix_tier_label, tech_user_id, sort_order
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             $12, $13, $14, $15,
             $16, $17, $18
           )`,
          [
            session.shopId,
            id,
            newJobId,
            lineType,
            lineType === 'PART' ? 'OEM' : 'NONE',
            cjl.description,
            cjl.qty,
            cjl.billed_hours,
            cjl.billed_hours,
            cjl.unit_cost_cents,
            resolved.unitPriceCents.toString(),
            resolved.lineSubtotalCents.toString(),
            resolved.isTaxable,
            resolved.taxCategory,
            resolved.laborRateCents.toString(),
            resolved.matrixTierLabel,
            ro.lead_tech_user_id ?? null,
            nextLineSort,
          ],
        );
        nextLineSort += 1;
      }

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      return { ok: true, ...full };
    });

    ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
    return reply.code(201).send(detail);
  });

  app.post('/v1/repair-orders/:id/revisions', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = CreateRevisionBodySchema.parse(request.body ?? {});

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      const teardownMetaInput = body.teardown_meta_jsonb ?? body.teardown_meta;
      if (teardownMetaInput) {
        await client.query(
          'UPDATE repair_orders SET teardown_meta_jsonb = $1::jsonb, updated_at = now() WHERE id = $2',
          [JSON.stringify(teardownMetaInput), id],
        );
        ro.teardown_meta_jsonb = teardownMetaInput;
      }

      if (ro.is_teardown) {
        try {
          assertTeardownReadyForAuth(ro.teardown_meta_jsonb);
        } catch (err) {
          throw new ApiError(
            422,
            'TEARDOWN_META_REQUIRED',
            'All 5 16 CCR § 3353(c) teardown fields including non_restorable_ack=true are required before sending teardown authorization',
            { zod_error: err instanceof Error ? err.message : String(err) },
          );
        }
      }

      const detail = await buildFullRoDetail(client, session.shopId, id);
      const existingRevs = await client.query<{
        id: string;
        revision_number: number;
        status: string;
      }>(
        'SELECT id, revision_number, status FROM ro_revisions WHERE ro_id = $1 ORDER BY revision_number DESC',
        [id],
      );

      const nextRevNumber = (existingRevs.rows[0]?.revision_number ?? 0) + 1;
      const revType =
        body.revision_type ??
        (ro.is_teardown
          ? 'TEARDOWN'
          : nextRevNumber === 1
            ? 'INITIAL_ESTIMATE'
            : 'SUPPLEMENT');

      for (const prev of existingRevs.rows) {
        if (prev.status === 'DRAFT' || prev.status === 'SENT') {
          assertTransitionRoRevision(prev.status as 'DRAFT' | 'SENT', 'SUPERSEDED');
          await client.query(`UPDATE ro_revisions SET status = 'SUPERSEDED' WHERE id = $1`, [
            prev.id,
          ]);
        }
      }

      const snapshotPayload = {
        ro_id: id,
        ro_number: ro.ro_number,
        revision_number: nextRevNumber,
        revision_type: revType,
        compliance_profile: detail.shop.compliance_profile,
        is_teardown: Boolean(ro.is_teardown),
        teardown_meta: ro.teardown_meta_jsonb ?? null,
        old_parts_return_pref: ro.old_parts_return_pref,
        jobs: detail.jobs,
        line_items: detail.line_items,
        totals: detail.financial_summary,
      };
      const snapshotSha = sha256Json(snapshotPayload);
      const fs = detail.financial_summary;

      const revInsert = await client.query(
        `INSERT INTO ro_revisions (
           shop_id, ro_id, revision_number, revision_type, status,
           snapshot_jsonb, snapshot_sha256, authorized_ceiling_cents,
           parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents,
           fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents,
           grand_total_cents, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, 'SENT',
           $5::jsonb, $6, $7,
           $8, $9, $10,
           $11, $12, $13, $14,
           $15, $16
         ) RETURNING *`,
        [
          session.shopId,
          id,
          nextRevNumber,
          revType,
          JSON.stringify(snapshotPayload),
          snapshotSha,
          fs.grand_total_cents,
          fs.parts_subtotal_cents,
          fs.labor_subtotal_cents,
          fs.sublet_subtotal_cents,
          fs.fees_subtotal_cents,
          fs.cores_subtotal_cents,
          fs.discount_cents,
          fs.tax_cents,
          fs.grand_total_cents,
          session.userId,
        ],
      );
      const revision = revInsert.rows[0]!;

      // Generate 256-bit cryptographically random token and persist only SHA-256 hash
      const rawToken = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(rawToken).digest();
      await client.query(
        `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval)`,
        [session.shopId, id, revision.id, tokenHash, String(body.expires_in_hours)],
      );

      if (ro.lane_status === 'INTAKE' || ro.lane_status === 'INSPECTION') {
        assertTransitionRepairOrder(ro.lane_status, 'AWAITING_AUTH');
        await client.query(
          `UPDATE repair_orders SET lane_status = 'AWAITING_AUTH', version = version + 1, updated_at = now() WHERE id = $1`,
          [id],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'ro_revision',
        entityId: revision.id as string,
        action: 'SEND_FOR_APPROVAL',
        after: {
          revision_number: nextRevNumber,
          grand_total_cents: fs.grand_total_cents,
          snapshot_sha256: snapshotSha,
        },
        ipAddress: request.ip,
      });

      const portalPath = `/approve/${rawToken}`;
      const approvalUrl = `${ctx.config.appOrigin.replace(/\/+$/, '')}${portalPath}`;
      const vehicleLabel = [detail.vehicle.year, detail.vehicle.make, detail.vehicle.model]
        .filter(Boolean)
        .join(' ') || 'Vehicle';
      const totalFormatted = `$${(fs.grand_total_cents / 100).toFixed(2)}`;
      const smsInput = {
        toPhoneE164: (detail.customer.phone_e164 as string | null) ?? '',
        shopName: detail.shop.name,
        roNumber: ro.ro_number as number,
        vehicleLabel,
        approvalUrl,
        totalFormatted,
      };

      return {
        revision: {
          ...revision,
          authorized_ceiling_cents: toSafeNumber(revision.authorized_ceiling_cents),
          parts_subtotal_cents: toSafeNumber(revision.parts_subtotal_cents),
          labor_subtotal_cents: toSafeNumber(revision.labor_subtotal_cents),
          sublet_subtotal_cents: toSafeNumber(revision.sublet_subtotal_cents),
          fees_subtotal_cents: toSafeNumber(revision.fees_subtotal_cents),
          cores_subtotal_cents: toSafeNumber(revision.cores_subtotal_cents),
          discount_cents: toSafeNumber(revision.discount_cents),
          tax_cents: toSafeNumber(revision.tax_cents),
          grand_total_cents: toSafeNumber(revision.grand_total_cents),
        },
        portalPath,
        portalToken: rawToken,
        approvalUrl,
        smsShareUri: buildSmsShareUri(smsInput),
        copyMessageText: formatSmsApprovalBody(smsInput),
      };
    });

    ctx.events.publish(session.shopId, 'ro.updated', {
      roId: id,
      revisionId: result.revision.id,
    });

    return reply.code(201).send(result);
  });

  app.get('/v1/repair-orders/:id/approval-preview', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const detail = await buildFullRoDetail(client, session.shopId, id);
      const revRes = await client.query<{
        id: string;
        revision_number: number;
      }>(
        `SELECT id, revision_number
         FROM ro_revisions
         WHERE ro_id = $1
         ORDER BY revision_number DESC
         LIMIT 1`,
        [id],
      );
      const latestRev = revRes.rows[0];
      const fs = detail.financial_summary;
      const custName =
        detail.customer.company_name ||
        `${detail.customer.first_name ?? ''} ${detail.customer.last_name ?? ''}`.trim() ||
        'Customer';
      const vehicleLabel =
        [detail.vehicle.year, detail.vehicle.make, detail.vehicle.model].filter(Boolean).join(' ') ||
        'Vehicle';
      const placeholderUrl = `${ctx.config.appOrigin.replace(/\/+$/, '')}/approve/preview`;
      const smsInput = {
        toPhoneE164: (detail.customer.phone_e164 as string | null) ?? '',
        shopName: detail.shop.name,
        roNumber: detail.repair_order.ro_number as number,
        vehicleLabel,
        approvalUrl: placeholderUrl,
        totalFormatted: `$${(fs.grand_total_cents / 100).toFixed(2)}`,
      };

      const preview = CustomerApprovalPreviewDtoSchema.parse({
        ro_id: id,
        ro_number: detail.repair_order.ro_number as number,
        ro_revision_id: latestRev?.id ?? id,
        revision_number: latestRev?.revision_number ?? 1,
        customer_name: custName,
        recipient_phone: (detail.customer.phone_e164 as string | null) ?? null,
        recipient_email: (detail.customer.email as string | null) ?? null,
        magic_link_url: placeholderUrl,
        sms_preview_text: formatSmsApprovalBody(smsInput),
        parts_subtotal_cents: fs.parts_subtotal_cents,
        labor_subtotal_cents: fs.labor_subtotal_cents,
        fees_subtotal_cents: fs.fees_subtotal_cents,
        discount_cents: fs.discount_cents,
        tax_cents: fs.tax_cents,
        grand_total_cents: fs.grand_total_cents,
        job_count: detail.jobs.filter((j) => j.approval_status !== 'DECLINED').length,
      });

      return {
        ...preview,
        has_existing_revision: Boolean(latestRev),
      };
    });

    return reply.send(out);
  });

  app.post('/v1/repair-orders/:id/reissue-approval-link', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = z
      .object({
        expires_in_hours: z.number().int().min(1).max(720).optional().default(72),
      })
      .parse(request.body ?? {});

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const detail = await buildFullRoDetail(client, session.shopId, id);
      const revRes = await client.query<{
        id: string;
        revision_number: number;
        parts_subtotal_cents: string | number;
        labor_subtotal_cents: string | number;
        fees_subtotal_cents: string | number;
        discount_cents: string | number;
        tax_cents: string | number;
        grand_total_cents: string | number;
      }>(
        `SELECT id, revision_number, parts_subtotal_cents, labor_subtotal_cents,
                fees_subtotal_cents, discount_cents, tax_cents, grand_total_cents
         FROM ro_revisions
         WHERE ro_id = $1 AND status IN ('SENT', 'AUTHORIZED')
         ORDER BY CASE WHEN status = 'SENT' THEN 0 ELSE 1 END, revision_number DESC
         LIMIT 1`,
        [id],
      );
      const rev = revRes.rows[0];
      if (!rev) {
        throw new ApiError(
          404,
          'NO_SENT_REVISION',
          'No estimate revision has been sent yet; create and send an estimate first',
        );
      }

      const rawToken = randomBytes(32).toString('base64url');
      const tokenHash = createHash('sha256').update(rawToken).digest();
      await client.query(
        `INSERT INTO approval_tokens (shop_id, ro_id, ro_revision_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval)`,
        [session.shopId, id, rev.id, tokenHash, String(body.expires_in_hours)],
      );

      const portalPath = `/approve/${rawToken}`;
      const approvalUrl = `${ctx.config.appOrigin.replace(/\/+$/, '')}${portalPath}`;
      const custName =
        detail.customer.company_name ||
        `${detail.customer.first_name ?? ''} ${detail.customer.last_name ?? ''}`.trim() ||
        'Customer';
      const vehicleLabel =
        [detail.vehicle.year, detail.vehicle.make, detail.vehicle.model].filter(Boolean).join(' ') ||
        'Vehicle';
      const grandTotalCents = toSafeNumber(rev.grand_total_cents);
      const smsInput = {
        toPhoneE164: (detail.customer.phone_e164 as string | null) ?? '',
        shopName: detail.shop.name,
        roNumber: detail.repair_order.ro_number as number,
        vehicleLabel,
        approvalUrl,
        totalFormatted: `$${(grandTotalCents / 100).toFixed(2)}`,
      };

      const preview = CustomerApprovalPreviewDtoSchema.parse({
        ro_id: id,
        ro_number: detail.repair_order.ro_number as number,
        ro_revision_id: String(rev.id),
        revision_number: Number(rev.revision_number),
        customer_name: custName,
        recipient_phone: (detail.customer.phone_e164 as string | null) ?? null,
        recipient_email: (detail.customer.email as string | null) ?? null,
        magic_link_url: approvalUrl,
        sms_preview_text: formatSmsApprovalBody(smsInput),
        parts_subtotal_cents: toSafeNumber(rev.parts_subtotal_cents),
        labor_subtotal_cents: toSafeNumber(rev.labor_subtotal_cents),
        fees_subtotal_cents: toSafeNumber(rev.fees_subtotal_cents),
        discount_cents: toSafeNumber(rev.discount_cents),
        tax_cents: toSafeNumber(rev.tax_cents),
        grand_total_cents: grandTotalCents,
        job_count: detail.jobs.filter((j) => j.approval_status !== 'DECLINED').length,
      });

      return {
        ...preview,
        portalPath,
        portalToken: rawToken,
        approvalUrl,
        smsShareUri: buildSmsShareUri(smsInput),
      };
    });

    return reply.code(201).send(result);
  });

  app.post('/v1/repair-orders/:id/authorizations', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.estimate_write');
    const { id } = request.params as { id: string };
    const body = RecordManualAuthBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      const revRes = await client.query(
        'SELECT * FROM ro_revisions WHERE id = $1 AND ro_id = $2 FOR UPDATE',
        [body.ro_revision_id, id],
      );
      const rev = revRes.rows[0];
      if (!rev) throw new ApiError(404, 'REVISION_NOT_FOUND', 'Revision not found');

      if (ro.is_teardown) {
        assertTeardownReadyForAuth(ro.teardown_meta_jsonb);
      }

      if (rev.status !== 'AUTHORIZED') {
        assertTransitionRoRevision(rev.status, 'AUTHORIZED');
        await client.query(`UPDATE ro_revisions SET status = 'AUTHORIZED' WHERE id = $1`, [
          rev.id,
        ]);
      }

      const priorRevRes = await client.query<{ id: string; grand_total_cents: string }>(
        `SELECT id, grand_total_cents FROM ro_revisions WHERE ro_id = $1 AND status = 'AUTHORIZED' AND id <> $2`,
        [id, rev.id],
      );
      let prevTotal = 0n;
      for (const prev of priorRevRes.rows) {
        prevTotal = toBigInt(prev.grand_total_cents);
        assertTransitionRoRevision('AUTHORIZED', 'SUPERSEDED');
        await client.query(`UPDATE ro_revisions SET status = 'SUPERSEDED' WHERE id = $1`, [
          prev.id,
        ]);
      }

      const oldPartsAckBool =
        typeof body.old_parts_return_ack === 'boolean'
          ? body.old_parts_return_ack
          : body.old_parts_return_ack === 'RETURN_REQUESTED';

      const jobsRes = await client.query('SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC', [
        id,
      ]);
      const authSet = body.authorized_job_ids ? new Set(body.authorized_job_ids) : null;
      const declineSet = new Set(body.declined_job_ids ?? []);
      const declinedIds = new Set<string>();

      const authStockDeltas: RoStockReservationDelta[] = [];
      for (const job of jobsRes.rows) {
        const jobId = job.id as string;
        const wasActive =
          job.approval_status !== 'DECLINED' && job.approval_status !== 'DEFERRED';
        const nextApproval: 'AUTHORIZED' | 'DECLINED' =
          declineSet.has(jobId) || (authSet && !authSet.has(jobId))
            ? 'DECLINED'
            : 'AUTHORIZED';
        if (nextApproval === 'DECLINED') declinedIds.add(jobId);
        const nextActive = nextApproval !== 'DECLINED';

        await client.query(
          `UPDATE jobs
           SET approval_status = $1,
               authorized_revision_id = CASE WHEN $1 = 'AUTHORIZED' THEN $2 ELSE authorized_revision_id END,
               version = version + 1,
               updated_at = now()
           WHERE id = $3`,
          [nextApproval, rev.id, jobId],
        );
        if (nextApproval === 'AUTHORIZED') {
          await client.query('UPDATE line_items SET is_locked_by_auth = true WHERE job_id = $1', [
            jobId,
          ]);
        }

        if (wasActive !== nextActive) {
          const trackedRes = await client.query<{
            id: string;
            inventory_item_id: string;
            qty: string;
          }>(
            `SELECT id, inventory_item_id, qty
             FROM line_items
             WHERE job_id = $1 AND line_type = 'PART' AND inventory_item_id IS NOT NULL`,
            [jobId],
          );
          for (const li of trackedRes.rows) {
            const qMicro = qtyToMicro(li.qty);
            if (qMicro <= 0n) continue;
            authStockDeltas.push({
              inventoryItemId: li.inventory_item_id,
              reserveDeltaMicro: nextActive ? qMicro : -qMicro,
              roId: id,
              roLineItemId: li.id,
              reason: nextActive
                ? 'Manual authorization re-approved declined job'
                : 'Job declined during authorization',
            });
          }
        }
      }

      if (authStockDeltas.length > 0) {
        await reconcileRoPartStock({
          client,
          shopId: session.shopId,
          userId: session.userId,
          deltas: authStockDeltas,
        });
      }

      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [id],
      );
      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );
      const authorizedTotals = computeRoFinancialSummary({
        lines: linesRes.rows,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents: 0n,
        hasActiveAuthorizedRevision: false,
        excludeDeclinedJobIds: declinedIds.size > 0 ? declinedIds : undefined,
      });

      const authorizedTotalCents = BigInt(authorizedTotals.grand_total_cents);
      const deltaCents = authorizedTotalCents - prevTotal;

      const authRes = await client.query(
        `INSERT INTO authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           ip_address, user_agent, old_parts_return_ack, delta_cents,
           authorized_total_cents, recorded_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          session.shopId,
          id,
          rev.id,
          body.channel,
          body.authorizer_name,
          body.authorizer_contact,
          request.ip,
          request.headers['user-agent'] ?? null,
          oldPartsAckBool,
          deltaCents.toString(),
          authorizedTotalCents.toString(),
          session.userId,
        ],
      );

      let nextLane = ro.lane_status as string;
      if (ro.lane_status === 'AWAITING_AUTH') {
        assertTransitionRepairOrder('AWAITING_AUTH', 'IN_BAY');
        nextLane = 'IN_BAY';
      }

      await client.query(
        `UPDATE repair_orders
         SET active_authorized_revision_id = $1,
             promised_ceiling_cents = $2,
             lane_status = $3,
             version = version + 1,
             updated_at = now()
         WHERE id = $4`,
        [rev.id, authorizedTotalCents.toString(), nextLane, id],
      );

      return {
        authorization: {
          ...authRes.rows[0]!,
          delta_cents: toSafeNumber(authRes.rows[0]!.delta_cents),
          authorized_total_cents: toSafeNumber(authRes.rows[0]!.authorized_total_cents),
        },
      };
    });

    ctx.events.publish(session.shopId, 'portal.customer_authorized', { roId: id });
    return reply.code(201).send(out);
  });

  app.post('/v1/repair-orders/:id/apply-promo', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'ro.discounts_apply');
    const { id } = request.params as { id: string };
    const body = ApplyRoPromoBodySchema.parse(request.body ?? {});
    const normalizedCode = body.promo_code.trim().toUpperCase();
    const headerIdem = request.headers['idempotency-key'];
    const bodyWithOptionalIdem = request.body as { idempotency_key?: string } | undefined;
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) ||
      bodyWithOptionalIdem?.idempotency_key?.trim() ||
      null;

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const reqHash = sha256Json({ roId: id, promoCode: normalizedCode });
      if (idempotencyKey) {
        const existingIdem = await client.query<{
          request_hash: string;
          response_status: number;
          response_jsonb: Record<string, unknown>;
        }>(
          `SELECT request_hash, response_status, response_jsonb
           FROM idempotency_keys
           WHERE shop_id = $1 AND scope = 'PROMO_REDEEM' AND idempotency_key = $2`,
          [session.shopId, idempotencyKey],
        );
        if (existingIdem.rows[0]) {
          if (existingIdem.rows[0].request_hash !== reqHash) {
            throw new ApiError(
              409,
              'IDEMPOTENCY_KEY_REUSED',
              'Idempotency-Key was already used for a different promo redemption',
            );
          }
          return {
            status: existingIdem.rows[0].response_status,
            payload: { ...existingIdem.rows[0].response_jsonb, idempotent_replay: true },
            replayed: true,
          };
        }
      }

      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }
      if (ro.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Repair order version mismatch', {
          current_version: ro.version,
        });
      }
      if (ro.lane_status === 'INVOICED' || ro.lane_status === 'CLOSED') {
        throw new ApiError(
          409,
          'RO_ALREADY_INVOICED',
          'Cannot apply promo code to an invoiced or closed repair order',
        );
      }
      if (ro.promo_coupon_id) {
        throw new ApiError(
          409,
          'PROMO_ALREADY_APPLIED',
          'A promo coupon has already been applied to this repair order',
        );
      }

      const promoRes = await client.query(
        `SELECT * FROM promo_coupons WHERE code = $1 FOR UPDATE`,
        [normalizedCode],
      );
      const promo = promoRes.rows[0];
      if (!promo) {
        throw new ApiError(404, 'PROMO_NOT_FOUND', `Promo code ${normalizedCode} not found`);
      }
      if (!promo.is_active) {
        throw new ApiError(422, 'PROMO_INACTIVE', `Promo code ${normalizedCode} is inactive`);
      }
      const nowMs = Date.now();
      if (promo.starts_at && Date.parse(promo.starts_at) > nowMs) {
        throw new ApiError(422, 'PROMO_NOT_STARTED', `Promo code ${normalizedCode} is not active yet`);
      }
      if (promo.expires_at && Date.parse(promo.expires_at) <= nowMs) {
        throw new ApiError(422, 'PROMO_EXPIRED', `Promo code ${normalizedCode} has expired`);
      }
      if (
        promo.max_redemptions !== null &&
        promo.max_redemptions !== undefined &&
        Number(promo.redemption_count) >= Number(promo.max_redemptions)
      ) {
        throw new ApiError(
          422,
          'PROMO_REDEMPTION_LIMIT_REACHED',
          `Promo code ${normalizedCode} has reached its maximum redemptions`,
        );
      }

      const jobsRes = await client.query<{ id: string }>(
        'SELECT id FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC, created_at ASC LIMIT 1',
        [id],
      );
      const targetJobId = jobsRes.rows[0]?.id;
      if (!targetJobId) {
        throw new ApiError(422, 'RO_HAS_NO_JOBS', 'Repair order must have at least one job before applying a promo');
      }

      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [id],
      );

      let calc;
      try {
        calc = calculatePromoDiscountCents({
          discountType: promo.discount_type,
          discountValue: toBigInt(promo.discount_value),
          minRoSubtotalCents: toBigInt(promo.min_ro_subtotal_cents),
          maxDiscountCents:
            promo.max_discount_cents !== null && promo.max_discount_cents !== undefined
              ? toBigInt(promo.max_discount_cents)
              : null,
          appliesToScope: promo.applies_to_scope,
          lines: linesRes.rows.map((l) => ({
            lineType: l.line_type,
            lineSubtotalCents: toBigInt(l.line_subtotal_cents),
            discountAmountCents:
              l.line_type === 'DISCOUNT' ? toBigInt(l.discount_cents) : undefined,
            discountTaxScope: l.discount_tax_scope ?? undefined,
          })),
        });
      } catch (err) {
        if (err instanceof FinanceMathError) {
          throw new ApiError(422, 'PROMO_ELIGIBILITY_FAILED', err.message);
        }
        throw err;
      }

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      const resolved = resolveNewLineItemFinancials({
        lineType: 'DISCOUNT',
        qty: 1,
        billedHours: 0,
        unitCostCents: 0,
        unitPriceCents: 0,
        corePriceCents: 0,
        discountCents: Number(calc.discountCents),
        discountTaxScope: calc.discountTaxScope,
        laborRateCents: 0,
        pricingCtx,
        customerLaborMatrix: custVehPricing.customerLaborMatrix,
        customerPartsMatrix: custVehPricing.customerPartsMatrix,
        vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
      });

      const sortRes = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
        [id],
      );
      const sortOrder = (sortRes.rows[0]?.max_sort ?? 0) + 1;

      await client.query(
        `INSERT INTO line_items (
           shop_id, ro_id, job_id, line_type, discount_tax_scope, part_condition,
           description, qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           core_cost_cents, core_price_cents, discount_cents, line_subtotal_cents,
           is_taxable, tax_category, labor_rate_cents, sort_order
         ) VALUES (
           $1, $2, $3, 'DISCOUNT', $4, 'NONE',
           $5, 1.0000, 0.00, 0.00, 0, 0,
           0, 0, $6, $7,
           $8, $9, 0, $10
         )`,
        [
          session.shopId,
          id,
          targetJobId,
          calc.discountTaxScope,
          `Promo ${promo.code}: ${promo.title}`,
          calc.discountCents.toString(),
          resolved.lineSubtotalCents.toString(),
          resolved.isTaxable,
          resolved.taxCategory,
          sortOrder,
        ],
      );

      await client.query(
        `UPDATE promo_coupons
         SET redemption_count = redemption_count + 1, updated_at = now()
         WHERE id = $1`,
        [promo.id],
      );

      // Attribute recent campaign send (within 30d) for this customer if not already attributed
      let inferredCampaignId: string | null = (ro.attributed_campaign_id as string | null) ?? null;
      if (!inferredCampaignId) {
        const campHit = await client.query<{ campaign_id: string }>(
          `SELECT cd.campaign_id
           FROM campaign_deliveries cd
           JOIN campaigns c ON c.id = cd.campaign_id
           WHERE cd.customer_id = $1
             AND cd.campaign_id IS NOT NULL
             AND cd.status IN ('SENT', 'MANUAL_URI')
             AND COALESCE(cd.sent_at, cd.created_at) >= now() - interval '30 days'
             AND (c.promo_coupon_id = $2 OR c.promo_coupon_id IS NULL)
           ORDER BY CASE WHEN c.promo_coupon_id = $2 THEN 0 ELSE 1 END,
                    COALESCE(cd.sent_at, cd.created_at) DESC
           LIMIT 1`,
          [ro.customer_id, promo.id],
        );
        inferredCampaignId = campHit.rows[0]?.campaign_id ?? null;
      }

      await client.query(
        `UPDATE repair_orders
         SET promo_coupon_id = $1,
             attributed_campaign_id = COALESCE(attributed_campaign_id, $2),
             version = version + 1,
             updated_at = now()
         WHERE id = $3`,
        [promo.id, inferredCampaignId, id],
      );

      const full = await buildFullRoDetail(client, session.shopId, id);
      const responsePayload = {
        ...full,
        promo_discount_cents: Number(calc.discountCents),
      };

      if (idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_keys (
             shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
           ) VALUES ($1, 'PROMO_REDEEM', $2, $3, 200, $4::jsonb)`,
          [session.shopId, idempotencyKey, reqHash, JSON.stringify(responsePayload)],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_order',
        entityId: id,
        action: 'APPLY_PROMO_COUPON',
        after: {
          promo_code: promo.code,
          promo_coupon_id: promo.id,
          discount_cents: Number(calc.discountCents),
          attributed_campaign_id: inferredCampaignId,
        },
        ipAddress: request.ip,
      });

      return { status: 200, payload: responsePayload, replayed: false };
    });

    if (!out.replayed) {
      ctx.events.publish(session.shopId, 'ro.updated', { roId: id });
      ctx.events.publish(session.shopId, 'campaign.updated', { kind: 'promo_redemption', roId: id });
    }
    return reply.code(out.status).send(out.payload);
  });
}
