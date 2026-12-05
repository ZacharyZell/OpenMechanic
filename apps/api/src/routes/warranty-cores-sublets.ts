import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  CreatePartsCoreReturnBodySchema,
  CreatePartsRmaClaimBodySchema,
  CreateSubletWorkOrderBodySchema,
  CreateWarrantyClaimBodySchema,
  MIN_SUBLET_GP_FLOOR_BPS,
  PartsCoreReturnDtoSchema,
  PartsRmaClaimDtoSchema,
  PatchPartsCoreReturnBodySchema,
  PatchPartsRmaClaimBodySchema,
  PatchSubletWorkOrderBodySchema,
  PatchWarrantyClaimBodySchema,
  QboCoaMappingSchema,
  RoWarrantySubletSummaryDtoSchema,
  SubletWorkOrderDtoSchema,
  SyncCoresFromRoBodySchema,
  SyncSubletToRoBodySchema,
  UuidSchema,
  WarrantyClaimDtoSchema,
  WarrantyHubSummaryDtoSchema,
  WarrantySplitPayBodySchema,
  type PartsCoreReturnDto,
  type PartsRmaClaimDto,
  type SubletWorkOrderDto,
  type WarrantyClaimDto,
  type WarrantyHubSummaryDto,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  calculateCoreReturnCredit,
  calculateInvoiceBalance,
  computeRmaClaimVariance,
  computeSubletMargin,
  computeWarrantyInvoiceSplit,
  evaluateCoreAgingStatus,
  minBigInt,
  mulDivHalfUp,
  qtyToMicro,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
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
import { harvestConfirmedFixesForRo } from '../repair-info-harvester.js';

const CORE_RMA_SUBLET_ROLES = [
  'OWNER',
  'MANAGER',
  'SERVICE_ADVISOR',
  'PARTS_MANAGER',
  'BOOKKEEPER',
] as const;

const WARRANTY_CLAIM_WRITE_ROLES = [
  'OWNER',
  'MANAGER',
  'SERVICE_ADVISOR',
  'BOOKKEEPER',
] as const;

function safeNum(v: unknown): number {
  return toSafeNumber(v as string | number | bigint | null | undefined);
}

function safeBig(v: unknown): bigint {
  return toBigInt(v as string | number | bigint | null | undefined);
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value ?? '').trim();
  return str.slice(0, 10);
}

function toIsoDateOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return toIsoDate(value);
}

function toIsoTs(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const str = String(value ?? '');
  const ms = Date.parse(str);
  return Number.isNaN(ms) ? str : new Date(ms).toISOString();
}

function toIsoTsOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return toIsoTs(value);
}

function addUtcDaysIso(dateStr: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim().slice(0, 10));
  if (!m) {
    throw new ApiError(400, 'INVALID_DATE', `Invalid YYYY-MM-DD calendar date: ${dateStr}`);
  }
  const baseMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(baseMs + days * 86_400_000).toISOString().slice(0, 10);
}

function formatCoreDto(row: Record<string, unknown>, asOfDate: string): PartsCoreReturnDto {
  const status = row['status'] as PartsCoreReturnDto['status'];
  const returnDeadlineDate = toIsoDate(row['return_deadline_date']);
  const aging = evaluateCoreAgingStatus({
    status,
    returnDeadlineDate,
    asOfDate,
  });

  return PartsCoreReturnDtoSchema.parse({
    id: String(row['id']),
    ro_id: row['ro_id'] ? String(row['ro_id']) : null,
    ro_number:
      row['ro_number'] !== null && row['ro_number'] !== undefined ? Number(row['ro_number']) : null,
    ro_line_item_id: row['ro_line_item_id'] ? String(row['ro_line_item_id']) : null,
    po_id: row['po_id'] ? String(row['po_id']) : null,
    po_line_id: row['po_line_id'] ? String(row['po_line_id']) : null,
    vendor_id: row['vendor_id'] ? String(row['vendor_id']) : null,
    vendor_name: row['vendor_name'] ? String(row['vendor_name']) : null,
    part_sku: row['part_sku'] ? String(row['part_sku']) : null,
    part_description: String(row['part_description']),
    qty: Number(row['qty']),
    customer_core_cents: safeNum(row['customer_core_cents']),
    customer_core_tax_cents: safeNum(row['customer_core_tax_cents']),
    vendor_core_cents: safeNum(row['vendor_core_cents']),
    vendor_credited_cents: safeNum(row['vendor_credited_cents']),
    status,
    aging_status: aging.agingStatus,
    days_remaining: aging.daysRemaining,
    return_deadline_date: returnDeadlineDate,
    rma_number: row['rma_number'] ? String(row['rma_number']) : null,
    vendor_credit_memo_no: row['vendor_credit_memo_no']
      ? String(row['vendor_credit_memo_no'])
      : null,
    pickup_driver_name: row['pickup_driver_name'] ? String(row['pickup_driver_name']) : null,
    credit_memo_id: row['credit_memo_id'] ? String(row['credit_memo_id']) : null,
    shipped_at: toIsoTsOrNull(row['shipped_at']),
    credited_at: toIsoTsOrNull(row['credited_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

function formatRmaDto(row: Record<string, unknown>): PartsRmaClaimDto {
  const partsCents = safeBig(row['parts_claim_cents']);
  const laborCents = safeBig(row['labor_claim_cents']);
  const creditedCents = safeBig(row['credited_cents']);
  const variance = computeRmaClaimVariance({
    partsClaimCents: partsCents,
    laborClaimCents: laborCents,
    creditedCents,
  });

  return PartsRmaClaimDtoSchema.parse({
    id: String(row['id']),
    claim_number: String(row['claim_number']),
    claim_type: row['claim_type'],
    status: row['status'],
    vendor_id: String(row['vendor_id']),
    vendor_name: String(row['vendor_name'] ?? 'Vendor'),
    original_ro_id: row['original_ro_id'] ? String(row['original_ro_id']) : null,
    original_ro_number:
      row['original_ro_number'] !== null && row['original_ro_number'] !== undefined
        ? Number(row['original_ro_number'])
        : null,
    replacement_ro_id: row['replacement_ro_id'] ? String(row['replacement_ro_id']) : null,
    part_sku: row['part_sku'] ? String(row['part_sku']) : null,
    part_description: String(row['part_description']),
    qty: Number(row['qty']),
    rma_number: row['rma_number'] ? String(row['rma_number']) : null,
    tracking_number: row['tracking_number'] ? String(row['tracking_number']) : null,
    vendor_credit_memo_no: row['vendor_credit_memo_no']
      ? String(row['vendor_credit_memo_no'])
      : null,
    failure_reason: String(row['failure_reason']),
    install_date: toIsoDateOrNull(row['install_date']),
    install_odometer:
      row['install_odometer'] !== null && row['install_odometer'] !== undefined
        ? Number(row['install_odometer'])
        : null,
    failure_odometer:
      row['failure_odometer'] !== null && row['failure_odometer'] !== undefined
        ? Number(row['failure_odometer'])
        : null,
    parts_claim_cents: Number(partsCents),
    labor_claim_cents: Number(laborCents),
    total_claim_cents: Number(variance.totalClaimCents),
    credited_cents: Number(creditedCents),
    variance_cents: Number(variance.varianceCents),
    recovery_bps: variance.recoveryBps,
    submitted_at: toIsoTsOrNull(row['submitted_at']),
    shipped_at: toIsoTsOrNull(row['shipped_at']),
    resolved_at: toIsoTsOrNull(row['resolved_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

function formatSubletDto(row: Record<string, unknown>): SubletWorkOrderDto {
  const vendorCostCents = safeBig(row['vendor_cost_cents']);
  const customerPriceCents = safeBig(row['customer_price_cents']);
  const margin = computeSubletMargin({
    vendorCostCents,
    customerPriceCents,
    minGpFloorBps: MIN_SUBLET_GP_FLOOR_BPS,
  });

  return SubletWorkOrderDtoSchema.parse({
    id: String(row['id']),
    sublet_po_number: String(row['sublet_po_number']),
    ro_id: String(row['ro_id']),
    ro_number: Number(row['ro_number']),
    job_id: row['job_id'] ? String(row['job_id']) : null,
    ro_line_item_id: row['ro_line_item_id'] ? String(row['ro_line_item_id']) : null,
    vendor_id: String(row['vendor_id']),
    vendor_name: String(row['vendor_name'] ?? 'Sublet Vendor'),
    category: row['category'],
    description: String(row['description']),
    vendor_invoice_no: row['vendor_invoice_no'] ? String(row['vendor_invoice_no']) : null,
    vendor_cost_cents: Number(vendorCostCents),
    customer_price_cents: Number(customerPriceCents),
    profit_cents: Number(margin.profitCents),
    gp_bps: margin.gpBps,
    meets_gp_floor: margin.meetsFloor,
    is_taxable: Boolean(row['is_taxable']),
    status: row['status'],
    dispatched_at: toIsoTsOrNull(row['dispatched_at']),
    completed_at: toIsoTsOrNull(row['completed_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

function formatWarrantyClaimDto(
  row: Record<string, unknown>,
  fallbackGrandTotalCents: bigint,
): WarrantyClaimDto {
  const invGrandTotalCents =
    row['invoice_grand_total_cents'] !== null && row['invoice_grand_total_cents'] !== undefined
      ? safeBig(row['invoice_grand_total_cents'])
      : fallbackGrandTotalCents;
  const invBalanceDueCents =
    row['invoice_balance_due_cents'] !== null && row['invoice_balance_due_cents'] !== undefined
      ? safeBig(row['invoice_balance_due_cents'])
      : invGrandTotalCents;

  const authorizedTotalCents = safeBig(row['authorized_total_cents']);
  const deductibleCents = safeBig(row['deductible_cents']);
  const split = computeWarrantyInvoiceSplit({
    grandTotalCents: invGrandTotalCents,
    authorizedTotalCents,
    deductibleCents,
  });

  const isSplitPaid = row['status'] === 'SPLIT_PAID' || row['status'] === 'CLOSED';
  const warrantyPayable = isSplitPaid
    ? safeNum(row['warranty_payable_cents'])
    : Number(split.warrantyPayableCents);
  const customerResp = isSplitPaid
    ? safeNum(row['customer_responsibility_cents'])
    : Number(split.customerPayableCents);

  const custName =
    row['company_name'] && String(row['company_name']).trim()
      ? String(row['company_name']).trim()
      : [row['first_name'], row['last_name']].filter(Boolean).join(' ').trim() || 'Customer';

  const vehicleLabel =
    [row['veh_year'], row['veh_make'], row['veh_model']].filter(Boolean).join(' ').trim() ||
    'Vehicle';

  return WarrantyClaimDtoSchema.parse({
    id: String(row['id']),
    ro_id: String(row['ro_id']),
    ro_number: Number(row['ro_number']),
    invoice_id: row['active_invoice_id']
      ? String(row['active_invoice_id'])
      : row['invoice_id']
        ? String(row['invoice_id'])
        : null,
    invoice_number:
      row['invoice_number'] !== null && row['invoice_number'] !== undefined
        ? Number(row['invoice_number'])
        : null,
    invoice_status: row['invoice_status'] ? String(row['invoice_status']) : null,
    invoice_grand_total_cents: Number(invGrandTotalCents),
    invoice_balance_due_cents: Number(invBalanceDueCents),
    customer_name: custName,
    vehicle_label: vehicleLabel,
    provider_name: String(row['provider_name']),
    contract_number: String(row['contract_number']),
    claim_number: row['claim_number'] ? String(row['claim_number']) : null,
    adjuster_name: row['adjuster_name'] ? String(row['adjuster_name']) : null,
    adjuster_phone: row['adjuster_phone'] ? String(row['adjuster_phone']) : null,
    adjuster_email: row['adjuster_email'] ? String(row['adjuster_email']) : null,
    authorization_code: row['authorization_code'] ? String(row['authorization_code']) : null,
    deductible_cents: Number(deductibleCents),
    authorized_labor_rate_cents:
      row['authorized_labor_rate_cents'] !== null &&
      row['authorized_labor_rate_cents'] !== undefined
        ? safeNum(row['authorized_labor_rate_cents'])
        : null,
    authorized_parts_cents: safeNum(row['authorized_parts_cents']),
    authorized_labor_cents: safeNum(row['authorized_labor_cents']),
    authorized_sublet_cents: safeNum(row['authorized_sublet_cents']),
    authorized_tax_cents: safeNum(row['authorized_tax_cents']),
    authorized_total_cents: Number(authorizedTotalCents),
    warranty_payable_cents: warrantyPayable,
    customer_responsibility_cents: customerResp,
    warranty_paid_cents: safeNum(row['warranty_paid_cents']),
    warranty_payment_id: row['warranty_payment_id'] ? String(row['warranty_payment_id']) : null,
    customer_payment_id: row['customer_payment_id'] ? String(row['customer_payment_id']) : null,
    status: row['status'],
    submitted_at: toIsoTsOrNull(row['submitted_at']),
    approved_at: toIsoTsOrNull(row['approved_at']),
    split_paid_at: toIsoTsOrNull(row['split_paid_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

async function computeCurrentRoGrandTotalsMap(
  client: PoolClient,
  shopId: string,
  roIds: string[],
): Promise<Map<string, bigint>> {
  const result = new Map<string, bigint>();
  if (roIds.length === 0) return result;

  const roRes = await client.query<{
    id: string;
    customer_id: string;
    vehicle_id: string;
  }>(`SELECT id, customer_id, vehicle_id FROM repair_orders WHERE shop_id = $1 AND id = ANY($2::uuid[])`, [
    shopId,
    roIds,
  ]);
  const linesRes = await client.query<DbLineItemRow>(
    `SELECT * FROM line_items WHERE shop_id = $1 AND ro_id = ANY($2::uuid[]) ORDER BY sort_order ASC`,
    [shopId, roIds],
  );
  const declinedJobsRes = await client.query<{ ro_id: string; id: string }>(
    `SELECT ro_id, id FROM jobs WHERE shop_id = $1 AND ro_id = ANY($2::uuid[]) AND approval_status = 'DECLINED'`,
    [shopId, roIds],
  );
  const pricingCtx = await loadShopPricingContext(client, shopId);

  for (const ro of roRes.rows) {
    const roLines = linesRes.rows.filter((l) => l.ro_id === ro.id);
    if (roLines.length === 0) {
      result.set(ro.id, 0n);
      continue;
    }
    const declinedSet = new Set(
      declinedJobsRes.rows.filter((j) => j.ro_id === ro.id).map((j) => j.id),
    );
    const custVehPricing = await loadCustomerAndVehiclePricing(
      client,
      ro.customer_id,
      ro.vehicle_id,
    );
    const fs = computeRoFinancialSummary({
      lines: roLines,
      pricingCtx,
      customerTaxExempt: custVehPricing.customerTaxExempt,
      taxExemptCertNo: custVehPricing.taxExemptCertNo,
      authorizedCeilingCents: 0n,
      hasActiveAuthorizedRevision: false,
      excludeDeclinedJobIds: declinedSet.size > 0 ? declinedSet : undefined,
    });
    result.set(ro.id, BigInt(fs.grand_total_cents));
  }

  return result;
}

async function generateUniqueDocNumber(
  client: PoolClient,
  shopId: string,
  table: 'parts_rma_claims' | 'sublet_work_orders',
  column: 'claim_number' | 'sublet_po_number',
  prefix: string,
): Promise<string> {
  const year = new Date().getUTCFullYear();
  const countRes = await client.query<{ cnt: string }>(
    `SELECT count(*) AS cnt FROM ${table} WHERE shop_id = $1`,
    [shopId],
  );
  let seq = Number(countRes.rows[0]?.cnt ?? '0') + 1;
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = `${prefix}-${year}-${String(seq + attempt).padStart(4, '0')}`;
    const existsRes = await client.query<{ id: string }>(
      `SELECT id FROM ${table} WHERE shop_id = $1 AND ${column} = $2`,
      [shopId, candidate],
    );
    if (!existsRes.rows[0]) return candidate;
  }
  return `${prefix}-${year}-${Date.now().toString().slice(-6)}`;
}

async function fetchWarrantyClaimJoinedRow(
  client: PoolClient,
  shopId: string,
  claimId: string,
): Promise<Record<string, unknown> | null> {
  const res = await client.query<Record<string, unknown>>(
    `SELECT wc.*,
            ro.ro_number,
            c.first_name, c.last_name, c.company_name,
            v.year AS veh_year, v.make AS veh_make, v.model AS veh_model,
            COALESCE(inv_direct.id, inv_ro.id) AS active_invoice_id,
            COALESCE(inv_direct.invoice_number, inv_ro.invoice_number) AS invoice_number,
            COALESCE(inv_direct.status, inv_ro.status) AS invoice_status,
            COALESCE(inv_direct.grand_total_cents, inv_ro.grand_total_cents) AS invoice_grand_total_cents,
            COALESCE(inv_direct.balance_due_cents, inv_ro.balance_due_cents) AS invoice_balance_due_cents
     FROM warranty_claims wc
     JOIN repair_orders ro ON ro.id = wc.ro_id
     JOIN customers c ON c.id = ro.customer_id
     JOIN vehicles v ON v.id = ro.vehicle_id
     LEFT JOIN invoices inv_direct ON inv_direct.id = wc.invoice_id
     LEFT JOIN LATERAL (
       SELECT i.id, i.invoice_number, i.status, i.grand_total_cents, i.balance_due_cents
       FROM invoices i
       WHERE i.ro_id = wc.ro_id AND i.status <> 'VOIDED'
       ORDER BY i.finalized_at DESC
       LIMIT 1
     ) inv_ro ON wc.invoice_id IS NULL
     WHERE wc.shop_id = $1 AND wc.id = $2`,
    [shopId, claimId],
  );
  return res.rows[0] ?? null;
}

export function registerWarrantyCoresSubletsRoutes(app: FastifyInstance, ctx: AppContext): void {
  // --------------------------------------------------------------------------
  // 1. Warranty, Cores, RMAs & Sublets Hub Summary
  // --------------------------------------------------------------------------
  app.get('/v1/warranty-hub/summary', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const coresRes = await client.query<Record<string, unknown>>(
        `SELECT status, return_deadline_date, vendor_core_cents
         FROM parts_core_returns
         WHERE shop_id = $1`,
        [session.shopId],
      );
      let overdueCores = 0;
      let expiringCores = 0;
      let openCores = 0;
      let unrecoveredCoreCents = 0n;
      for (const row of coresRes.rows) {
        const aging = evaluateCoreAgingStatus({
          status: row['status'] as PartsCoreReturnDto['status'],
          returnDeadlineDate: toIsoDate(row['return_deadline_date']),
          asOfDate,
        });
        if (!aging.isActionable) continue;
        openCores++;
        unrecoveredCoreCents += safeBig(row['vendor_core_cents']);
        if (aging.agingStatus === 'OVERDUE') overdueCores++;
        else if (aging.agingStatus === 'EXPIRING_7D') expiringCores++;
      }

      const rmasRes = await client.query<Record<string, unknown>>(
        `SELECT status, parts_claim_cents, labor_claim_cents, credited_cents
         FROM parts_rma_claims
         WHERE shop_id = $1 AND status IN ('OPEN', 'SHIPPED', 'CREDIT_PENDING')`,
        [session.shopId],
      );
      let unrecoveredRmaCents = 0n;
      for (const row of rmasRes.rows) {
        const v = computeRmaClaimVariance({
          partsClaimCents: safeBig(row['parts_claim_cents']),
          laborClaimCents: safeBig(row['labor_claim_cents']),
          creditedCents: safeBig(row['credited_cents']),
        });
        if (v.varianceCents > 0n) {
          unrecoveredRmaCents += v.varianceCents;
        }
      }

      const wcRes = await client.query<Record<string, unknown>>(
        `SELECT wc.id, wc.ro_id, wc.status, wc.authorized_total_cents, wc.deductible_cents,
                inv.grand_total_cents AS invoice_grand_total_cents,
                inv.balance_due_cents AS invoice_balance_due_cents
         FROM warranty_claims wc
         LEFT JOIN LATERAL (
           SELECT i.grand_total_cents, i.balance_due_cents
           FROM invoices i
           WHERE i.ro_id = wc.ro_id AND i.status <> 'VOIDED'
           ORDER BY i.finalized_at DESC
           LIMIT 1
         ) inv ON true
         WHERE wc.shop_id = $1 AND wc.status IN ('DRAFT', 'SUBMITTED', 'ADJUSTER_REVIEW', 'APPROVED')`,
        [session.shopId],
      );
      const wcRoIds = [...new Set(wcRes.rows.map((r) => String(r['ro_id'])))];
      const roTotalsMap = await computeCurrentRoGrandTotalsMap(client, session.shopId, wcRoIds);

      let warrantyReceivableCents = 0n;
      for (const row of wcRes.rows) {
        const gt =
          row['invoice_grand_total_cents'] !== null && row['invoice_grand_total_cents'] !== undefined
            ? safeBig(row['invoice_grand_total_cents'])
            : (roTotalsMap.get(String(row['ro_id'])) ?? safeBig(row['authorized_total_cents']));
        const split = computeWarrantyInvoiceSplit({
          grandTotalCents: gt,
          authorizedTotalCents: safeBig(row['authorized_total_cents']),
          deductibleCents: safeBig(row['deductible_cents']),
        });
        warrantyReceivableCents += split.warrantyPayableCents;
      }

      const subRes = await client.query<Record<string, unknown>>(
        `SELECT vendor_cost_cents, customer_price_cents
         FROM sublet_work_orders
         WHERE shop_id = $1 AND status IN ('REQUESTED', 'DISPATCHED', 'COMPLETED', 'INVOICED_ON_RO')`,
        [session.shopId],
      );
      let sumSubletCost = 0n;
      let sumSubletPrice = 0n;
      for (const s of subRes.rows) {
        sumSubletCost += safeBig(s['vendor_cost_cents']);
        sumSubletPrice += safeBig(s['customer_price_cents']);
      }
      const aggMargin = computeSubletMargin({
        vendorCostCents: sumSubletCost,
        customerPriceCents: sumSubletPrice,
        minGpFloorBps: MIN_SUBLET_GP_FLOOR_BPS,
      });

      const dto: WarrantyHubSummaryDto = WarrantyHubSummaryDtoSchema.parse({
        overdue_cores_count: overdueCores,
        expiring_cores_count: expiringCores,
        open_cores_count: openCores,
        unrecovered_core_cents: Number(unrecoveredCoreCents),
        open_rmas_count: rmasRes.rows.length,
        unrecovered_rma_cents: Number(unrecoveredRmaCents),
        pending_warranty_claims_count: wcRes.rows.length,
        warranty_receivable_cents: Number(warrantyReceivableCents),
        active_sublets_count: subRes.rows.length,
        avg_sublet_gp_bps: aggMargin.gpBps,
      });
      return dto;
    });

    return reply.send(summary);
  });

  // --------------------------------------------------------------------------
  // 2. Parts Core Returns (/v1/parts-cores*)
  // --------------------------------------------------------------------------
  app.get('/v1/parts-cores', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = z
      .object({
        status: z.string().optional(),
        aging: z.string().optional(),
        vendor_id: UuidSchema.optional(),
        ro_id: UuidSchema.optional(),
      })
      .parse(request.query ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const cores = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['pcr.shop_id = $1'];
      const params: unknown[] = [session.shopId];

      if (query.status) {
        params.push(query.status);
        clauses.push(`pcr.status = $${params.length}`);
      }
      if (query.vendor_id) {
        params.push(query.vendor_id);
        clauses.push(`pcr.vendor_id = $${params.length}`);
      }
      if (query.ro_id) {
        params.push(query.ro_id);
        clauses.push(`pcr.ro_id = $${params.length}`);
      }

      const res = await client.query<Record<string, unknown>>(
        `SELECT pcr.*, ro.ro_number, v.name AS vendor_name
         FROM parts_core_returns pcr
         LEFT JOIN repair_orders ro ON ro.id = pcr.ro_id
         LEFT JOIN vendors v ON v.id = pcr.vendor_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY pcr.return_deadline_date ASC, pcr.created_at DESC`,
        params,
      );

      let mapped = res.rows.map((r) => formatCoreDto(r, asOfDate));
      if (query.aging) {
        mapped = mapped.filter((c) => c.aging_status === query.aging);
      }
      return mapped;
    });

    return reply.send({ cores });
  });

  app.post('/v1/parts-cores', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const body = CreatePartsCoreReturnBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const core = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO parts_core_returns (
           shop_id, ro_id, ro_line_item_id, po_id, po_line_id, vendor_id,
           part_sku, part_description, qty, customer_core_cents, customer_core_tax_cents,
           vendor_core_cents, return_deadline_date, status, notes, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11,
           $12, $13, $14, $15, $16
         ) RETURNING id`,
        [
          session.shopId,
          body.ro_id ?? null,
          body.ro_line_item_id ?? null,
          body.po_id ?? null,
          body.po_line_id ?? null,
          body.vendor_id ?? null,
          body.part_sku ?? null,
          body.part_description,
          body.qty,
          body.customer_core_cents,
          body.customer_core_tax_cents,
          body.vendor_core_cents,
          body.return_deadline_date,
          body.status,
          body.notes ?? null,
          session.userId,
        ],
      );
      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT pcr.*, ro.ro_number, v.name AS vendor_name
         FROM parts_core_returns pcr
         LEFT JOIN repair_orders ro ON ro.id = pcr.ro_id
         LEFT JOIN vendors v ON v.id = pcr.vendor_id
         WHERE pcr.id = $1`,
        [insRes.rows[0]!['id']],
      );
      const dto = formatCoreDto(fullRes.rows[0]!, asOfDate);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'parts_core_return',
        entityId: dto.id,
        action: 'CREATE_PARTS_CORE_RETURN',
        after: dto,
        ipAddress: request.ip,
      });

      return dto;
    });

    ctx.events.publish(session.shopId, 'core.updated', { coreId: core.id, roId: core.ro_id });
    return reply.status(201).send({ core });
  });

  app.post('/v1/parts-cores/sync-from-ro', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const body = SyncCoresFromRoBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);
    const defaultDeadline = addUtcDaysIso(asOfDate, body.default_return_window_days);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const pricingCtx = await loadShopPricingContext(client, session.shopId);

      const linesRes = await client.query<Record<string, unknown>>(
        `SELECT li.id AS ro_line_item_id, li.ro_id, li.po_line_id, li.vendor_id,
                li.sku, li.description, li.qty, li.line_type,
                li.core_cost_cents, li.core_price_cents, li.unit_cost_cents, li.unit_price_cents,
                li.is_taxable, pl.po_id
         FROM line_items li
         JOIN repair_orders ro ON ro.id = li.ro_id
         LEFT JOIN po_lines pl ON pl.id = li.po_line_id
         WHERE li.shop_id = $1
           AND ro.lane_status NOT IN ('VOIDED')
           AND ($2::uuid IS NULL OR li.ro_id = $2)
           AND (li.core_cost_cents > 0 OR li.core_price_cents > 0 OR li.line_type = 'CORE_DEPOSIT')
         ORDER BY li.created_at ASC`,
        [session.shopId, body.ro_id ?? null],
      );

      let syncedCount = 0;
      let skippedCount = 0;

      for (const li of linesRes.rows) {
        const qMicro = qtyToMicro(String(li['qty'] ?? '1'));
        const unitCustCore =
          safeBig(li['core_price_cents']) > 0n
            ? safeBig(li['core_price_cents'])
            : li['line_type'] === 'CORE_DEPOSIT'
              ? safeBig(li['unit_price_cents'])
              : 0n;
        const unitVendCore =
          safeBig(li['core_cost_cents']) > 0n
            ? safeBig(li['core_cost_cents'])
            : li['line_type'] === 'CORE_DEPOSIT'
              ? safeBig(li['unit_cost_cents'])
              : 0n;

        // Guardrail #2: exact BigInt qty scaling via mulDivHalfUp
        const scaledCustCore = mulDivHalfUp(unitCustCore, qMicro, 10_000n);
        const scaledVendCore = mulDivHalfUp(unitVendCore, qMicro, 10_000n);

        // Apply core tax only when shop coreTaxable === true
        const coreTaxCents =
          pricingCtx.taxProfile.coreTaxable && Boolean(li['is_taxable'])
            ? mulDivHalfUp(scaledCustCore, pricingCtx.taxProfile.combinedRatePpm, 1_000_000n)
            : 0n;

        const ins = await client.query<{ id: string }>(
          `INSERT INTO parts_core_returns (
             shop_id, ro_id, ro_line_item_id, po_id, po_line_id, vendor_id,
             part_sku, part_description, qty, customer_core_cents, customer_core_tax_cents,
             vendor_core_cents, return_deadline_date, status, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             $12, $13, 'PENDING_REMOVAL', $14
           )
           ON CONFLICT (shop_id, ro_line_item_id) WHERE ro_line_item_id IS NOT NULL DO NOTHING
           RETURNING id`,
          [
            session.shopId,
            li['ro_id'],
            li['ro_line_item_id'],
            li['po_id'] ?? null,
            li['po_line_id'] ?? null,
            li['vendor_id'] ?? null,
            li['sku'] ?? null,
            String(li['description']),
            Number(li['qty'] ?? 1),
            scaledCustCore.toString(),
            coreTaxCents.toString(),
            scaledVendCore.toString(),
            defaultDeadline,
            session.userId,
          ],
        );
        if (ins.rows[0]) syncedCount++;
        else skippedCount++;
      }

      const listRes = await client.query<Record<string, unknown>>(
        `SELECT pcr.*, ro.ro_number, v.name AS vendor_name
         FROM parts_core_returns pcr
         LEFT JOIN repair_orders ro ON ro.id = pcr.ro_id
         LEFT JOIN vendors v ON v.id = pcr.vendor_id
         WHERE pcr.shop_id = $1 AND ($2::uuid IS NULL OR pcr.ro_id = $2)
         ORDER BY pcr.return_deadline_date ASC, pcr.created_at DESC`,
        [session.shopId, body.ro_id ?? null],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'parts_core_return',
        entityId: body.ro_id ?? session.shopId,
        action: 'SYNC_PARTS_CORES_FROM_RO',
        after: { ro_id: body.ro_id ?? null, synced_count: syncedCount, skipped_count: skippedCount },
        ipAddress: request.ip,
      });

      return {
        synced_count: syncedCount,
        skipped_count: skippedCount,
        cores: listRes.rows.map((r) => formatCoreDto(r, asOfDate)),
      };
    });

    ctx.events.publish(session.shopId, 'core.updated', {
      roId: body.ro_id ?? null,
      syncedCount: out.synced_count,
    });
    return reply.send(out);
  });

  app.patch('/v1/parts-cores/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchPartsCoreReturnBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM parts_core_returns WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'CORE_RETURN_NOT_FOUND', 'Parts core return not found');
      }

      let creditMemoId: string | null = existing['credit_memo_id']
        ? String(existing['credit_memo_id'])
        : null;
      let nextStatus = body.status ?? (existing['status'] as string);

      // Guardrail #1: Customer credit memo insertion MUST leave credit_memos.core_return_id = NULL
      if (body.issue_customer_credit_memo) {
        if (creditMemoId) {
          throw new ApiError(
            409,
            'CORE_CREDIT_MEMO_ALREADY_ISSUED',
            'A customer credit memo has already been issued for this core return',
          );
        }
        if (!existing['ro_id']) {
          throw new ApiError(
            422,
            'RO_REQUIRED',
            'Core return must be linked to a Repair Order to issue a customer credit memo',
          );
        }

        const invRes = await client.query<Record<string, unknown>>(
          `SELECT * FROM invoices
           WHERE ro_id = $1 AND shop_id = $2 AND status <> 'VOIDED'
           ORDER BY finalized_at DESC
           LIMIT 1
           FOR UPDATE`,
          [existing['ro_id'], session.shopId],
        );
        const inv = invRes.rows[0];
        if (!inv) {
          throw new ApiError(
            422,
            'INVOICE_REQUIRED',
            'An active finalized invoice is required on the RO before issuing a core credit memo',
          );
        }

        const pricingCtx = await loadShopPricingContext(client, session.shopId);
        const creditCalc = calculateCoreReturnCredit({
          units: [
            {
              unitIndex: 1,
              customerCoreCents: safeBig(existing['customer_core_cents']),
              customerCoreTaxCents: safeBig(existing['customer_core_tax_cents']),
              customerStatus: 'OLD_CORE_RETURNED',
            },
          ],
          refundTaxOnCoreReturn: pricingCtx.taxProfile.refundTaxOnCoreReturn,
        });

        const cmNumber = `CM-PCR-${Date.now()}-${id.slice(0, 6).toUpperCase()}`;
        const cmInsert = await client.query<{ id: string }>(
          `INSERT INTO credit_memos (
             shop_id, invoice_id, credit_memo_number, reason, lines_jsonb,
             subtotal_cents, tax_cents, total_cents, core_return_id, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, NULL, $9)
           RETURNING id`,
          [
            session.shopId,
            inv['id'],
            cmNumber,
            `Parts core credit: ${String(existing['part_description'])}`,
            JSON.stringify([
              {
                parts_core_return_id: id,
                part_sku: existing['part_sku'] ?? null,
                description: existing['part_description'],
                qty: Number(existing['qty']),
                subtotal_cents: Number(creditCalc.subtotalCents),
                tax_cents: Number(creditCalc.taxCents),
                total_cents: Number(creditCalc.totalCreditCents),
              },
            ]),
            creditCalc.subtotalCents.toString(),
            creditCalc.taxCents.toString(),
            creditCalc.totalCreditCents.toString(),
            session.userId,
          ],
        );
        creditMemoId = cmInsert.rows[0]!.id;
        if (!body.status) {
          nextStatus = 'CUSTOMER_CREDITED';
        }

        const payRes = await client.query<{ amount_cents: string; status: string }>(
          'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
          [inv['id']],
        );
        const refRes = await client.query<{ amount_cents: string; status: string }>(
          'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
          [inv['id']],
        );
        const cmRes = await client.query<{ total_cents: string }>(
          'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
          [inv['id']],
        );
        const bal = calculateInvoiceBalance({
          grandTotalCents: safeBig(inv['grand_total_cents']),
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
        await client.query(
          `UPDATE invoices
           SET amount_paid_cents = $1, balance_due_cents = $2, status = $3
           WHERE id = $4`,
          [
            bal.amountPaidCents.toString(),
            bal.balanceDueCents.toString(),
            bal.derivedStatus,
            inv['id'],
          ],
        );
      }

      const markShipped = nextStatus === 'SHIPPED_TO_VENDOR';
      const markCredited =
        nextStatus === 'VENDOR_CREDITED' || nextStatus === 'CUSTOMER_CREDITED';

      await client.query(
        `UPDATE parts_core_returns
         SET status = $1,
             rma_number = CASE WHEN $2::boolean THEN $3 ELSE rma_number END,
             vendor_credit_memo_no = CASE WHEN $4::boolean THEN $5 ELSE vendor_credit_memo_no END,
             vendor_credited_cents = COALESCE($6, vendor_credited_cents),
             pickup_driver_name = CASE WHEN $7::boolean THEN $8 ELSE pickup_driver_name END,
             return_deadline_date = COALESCE($9, return_deadline_date),
             credit_memo_id = COALESCE($10, credit_memo_id),
             notes = CASE WHEN $11::boolean THEN $12 ELSE notes END,
             shipped_at = CASE WHEN $13::boolean THEN COALESCE(shipped_at, now()) ELSE shipped_at END,
             credited_at = CASE WHEN $14::boolean THEN COALESCE(credited_at, now()) ELSE credited_at END,
             updated_at = now()
         WHERE id = $15`,
        [
          nextStatus,
          body.rma_number !== undefined,
          body.rma_number ?? null,
          body.vendor_credit_memo_no !== undefined,
          body.vendor_credit_memo_no ?? null,
          body.vendor_credited_cents ?? null,
          body.pickup_driver_name !== undefined,
          body.pickup_driver_name ?? null,
          body.return_deadline_date ?? null,
          creditMemoId,
          body.notes !== undefined,
          body.notes ?? null,
          markShipped,
          markCredited,
          id,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT pcr.*, ro.ro_number, v.name AS vendor_name
         FROM parts_core_returns pcr
         LEFT JOIN repair_orders ro ON ro.id = pcr.ro_id
         LEFT JOIN vendors v ON v.id = pcr.vendor_id
         WHERE pcr.id = $1`,
        [id],
      );
      const dto = formatCoreDto(fullRes.rows[0]!, asOfDate);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'parts_core_return',
        entityId: id,
        action: 'UPDATE_PARTS_CORE_RETURN',
        after: { ...dto, issue_customer_credit_memo: Boolean(body.issue_customer_credit_memo) },
        ipAddress: request.ip,
      });

      return dto;
    });

    ctx.events.publish(session.shopId, 'core.updated', { coreId: out.id, roId: out.ro_id });
    return reply.send({ core: out });
  });

  // --------------------------------------------------------------------------
  // 3. Parts RMA & Labor Claims (/v1/parts-rmas*)
  // --------------------------------------------------------------------------
  app.get('/v1/parts-rmas', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = z
      .object({
        status: z.string().optional(),
        claim_type: z.string().optional(),
        vendor_id: UuidSchema.optional(),
        ro_id: UuidSchema.optional(),
      })
      .parse(request.query ?? {});

    const rmas = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['prc.shop_id = $1'];
      const params: unknown[] = [session.shopId];

      if (query.status) {
        params.push(query.status);
        clauses.push(`prc.status = $${params.length}`);
      }
      if (query.claim_type) {
        params.push(query.claim_type);
        clauses.push(`prc.claim_type = $${params.length}`);
      }
      if (query.vendor_id) {
        params.push(query.vendor_id);
        clauses.push(`prc.vendor_id = $${params.length}`);
      }
      if (query.ro_id) {
        params.push(query.ro_id);
        clauses.push(`(prc.original_ro_id = $${params.length} OR prc.replacement_ro_id = $${params.length})`);
      }

      const res = await client.query<Record<string, unknown>>(
        `SELECT prc.*, v.name AS vendor_name, ro.ro_number AS original_ro_number
         FROM parts_rma_claims prc
         JOIN vendors v ON v.id = prc.vendor_id
         LEFT JOIN repair_orders ro ON ro.id = prc.original_ro_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY prc.created_at DESC`,
        params,
      );
      return res.rows.map(formatRmaDto);
    });

    return reply.send({ rmas });
  });

  app.post('/v1/parts-rmas', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const body = CreatePartsRmaClaimBodySchema.parse(request.body ?? {});

    const rma = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vendRes = await client.query<{ id: string }>(
        'SELECT id FROM vendors WHERE id = $1 AND shop_id = $2',
        [body.vendor_id, session.shopId],
      );
      if (!vendRes.rows[0]) {
        throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found');
      }

      const claimNumber = await generateUniqueDocNumber(
        client,
        session.shopId,
        'parts_rma_claims',
        'claim_number',
        'RMA',
      );

      const insRes = await client.query<{ id: string }>(
        `INSERT INTO parts_rma_claims (
           shop_id, claim_number, claim_type, status, vendor_id,
           original_ro_id, replacement_ro_id, ro_line_item_id, po_id, po_line_id,
           part_sku, part_description, qty, rma_number, tracking_number,
           failure_reason, install_date, install_odometer, failure_odometer,
           parts_claim_cents, labor_claim_cents, submitted_at, notes, created_by_user_id
         ) VALUES (
           $1, $2, $3, 'OPEN', $4,
           $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14,
           $15, $16, $17, $18,
           $19, $20, now(), $21, $22
         ) RETURNING id`,
        [
          session.shopId,
          claimNumber,
          body.claim_type,
          body.vendor_id,
          body.original_ro_id ?? null,
          body.replacement_ro_id ?? null,
          body.ro_line_item_id ?? null,
          body.po_id ?? null,
          body.po_line_id ?? null,
          body.part_sku ?? null,
          body.part_description,
          body.qty,
          body.rma_number ?? null,
          body.tracking_number ?? null,
          body.failure_reason,
          body.install_date ?? null,
          body.install_odometer ?? null,
          body.failure_odometer ?? null,
          body.parts_claim_cents,
          body.labor_claim_cents,
          body.notes ?? null,
          session.userId,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT prc.*, v.name AS vendor_name, ro.ro_number AS original_ro_number
         FROM parts_rma_claims prc
         JOIN vendors v ON v.id = prc.vendor_id
         LEFT JOIN repair_orders ro ON ro.id = prc.original_ro_id
         WHERE prc.id = $1`,
        [insRes.rows[0]!.id],
      );
      const dto = formatRmaDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'parts_rma_claim',
        entityId: dto.id,
        action: 'CREATE_PARTS_RMA_CLAIM',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'rma.updated', {
      rmaId: rma.id,
      roId: rma.original_ro_id,
    });
    return reply.status(201).send({ rma });
  });

  app.patch('/v1/parts-rmas/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchPartsRmaClaimBodySchema.parse(request.body ?? {});

    const rma = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM parts_rma_claims WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'RMA_CLAIM_NOT_FOUND', 'Parts RMA claim not found');
      }

      const nextStatus = body.status ?? (existing['status'] as string);
      const markShipped = nextStatus === 'SHIPPED';
      const markResolved = nextStatus === 'CREDITED' || nextStatus === 'DENIED';

      await client.query(
        `UPDATE parts_rma_claims
         SET status = $1,
             rma_number = CASE WHEN $2::boolean THEN $3 ELSE rma_number END,
             tracking_number = CASE WHEN $4::boolean THEN $5 ELSE tracking_number END,
             vendor_credit_memo_no = CASE WHEN $6::boolean THEN $7 ELSE vendor_credit_memo_no END,
             parts_claim_cents = COALESCE($8, parts_claim_cents),
             labor_claim_cents = COALESCE($9, labor_claim_cents),
             credited_cents = COALESCE($10, credited_cents),
             notes = CASE WHEN $11::boolean THEN $12 ELSE notes END,
             shipped_at = CASE WHEN $13::boolean THEN COALESCE(shipped_at, now()) ELSE shipped_at END,
             resolved_at = CASE WHEN $14::boolean THEN COALESCE(resolved_at, now()) ELSE resolved_at END,
             updated_at = now()
         WHERE id = $15`,
        [
          nextStatus,
          body.rma_number !== undefined,
          body.rma_number ?? null,
          body.tracking_number !== undefined,
          body.tracking_number ?? null,
          body.vendor_credit_memo_no !== undefined,
          body.vendor_credit_memo_no ?? null,
          body.parts_claim_cents ?? null,
          body.labor_claim_cents ?? null,
          body.credited_cents ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          markShipped,
          markResolved,
          id,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT prc.*, v.name AS vendor_name, ro.ro_number AS original_ro_number
         FROM parts_rma_claims prc
         JOIN vendors v ON v.id = prc.vendor_id
         LEFT JOIN repair_orders ro ON ro.id = prc.original_ro_id
         WHERE prc.id = $1`,
        [id],
      );
      const dto = formatRmaDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'parts_rma_claim',
        entityId: id,
        action: 'UPDATE_PARTS_RMA_CLAIM',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'rma.updated', {
      rmaId: rma.id,
      roId: rma.original_ro_id,
    });
    return reply.send({ rma });
  });

  // --------------------------------------------------------------------------
  // 4. Extended Warranty Claims & Split-Pay (/v1/warranty-claims*)
  // --------------------------------------------------------------------------
  app.get('/v1/warranty-claims', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = z
      .object({
        status: z.string().optional(),
        ro_id: UuidSchema.optional(),
      })
      .parse(request.query ?? {});

    const claims = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['wc.shop_id = $1'];
      const params: unknown[] = [session.shopId];

      if (query.status) {
        params.push(query.status);
        clauses.push(`wc.status = $${params.length}`);
      }
      if (query.ro_id) {
        params.push(query.ro_id);
        clauses.push(`wc.ro_id = $${params.length}`);
      }

      const res = await client.query<Record<string, unknown>>(
        `SELECT wc.*,
                ro.ro_number,
                c.first_name, c.last_name, c.company_name,
                v.year AS veh_year, v.make AS veh_make, v.model AS veh_model,
                COALESCE(inv_direct.id, inv_ro.id) AS active_invoice_id,
                COALESCE(inv_direct.invoice_number, inv_ro.invoice_number) AS invoice_number,
                COALESCE(inv_direct.status, inv_ro.status) AS invoice_status,
                COALESCE(inv_direct.grand_total_cents, inv_ro.grand_total_cents) AS invoice_grand_total_cents,
                COALESCE(inv_direct.balance_due_cents, inv_ro.balance_due_cents) AS invoice_balance_due_cents
         FROM warranty_claims wc
         JOIN repair_orders ro ON ro.id = wc.ro_id
         JOIN customers c ON c.id = ro.customer_id
         JOIN vehicles v ON v.id = ro.vehicle_id
         LEFT JOIN invoices inv_direct ON inv_direct.id = wc.invoice_id
         LEFT JOIN LATERAL (
           SELECT i.id, i.invoice_number, i.status, i.grand_total_cents, i.balance_due_cents
           FROM invoices i
           WHERE i.ro_id = wc.ro_id AND i.status <> 'VOIDED'
           ORDER BY i.finalized_at DESC
           LIMIT 1
         ) inv_ro ON wc.invoice_id IS NULL
         WHERE ${clauses.join(' AND ')}
         ORDER BY wc.created_at DESC`,
        params,
      );

      const needLiveTotals = res.rows
        .filter((r) => r['invoice_grand_total_cents'] === null || r['invoice_grand_total_cents'] === undefined)
        .map((r) => String(r['ro_id']));
      const totalsMap = await computeCurrentRoGrandTotalsMap(
        client,
        session.shopId,
        [...new Set(needLiveTotals)],
      );

      return res.rows.map((r) =>
        formatWarrantyClaimDto(r, totalsMap.get(String(r['ro_id'])) ?? 0n),
      );
    });

    return reply.send({ warranty_claims: claims });
  });

  app.post('/v1/warranty-claims', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const body = CreateWarrantyClaimBodySchema.parse(request.body ?? {});

    const claim = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{ id: string }>(
        'SELECT id FROM repair_orders WHERE id = $1 AND shop_id = $2',
        [body.ro_id, session.shopId],
      );
      if (!roRes.rows[0]) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const authorizedTotalBig =
        BigInt(body.authorized_parts_cents) +
        BigInt(body.authorized_labor_cents) +
        BigInt(body.authorized_sublet_cents) +
        BigInt(body.authorized_tax_cents);

      const invRes = await client.query<{ id: string; grand_total_cents: string }>(
        `SELECT id, grand_total_cents FROM invoices
         WHERE ro_id = $1 AND shop_id = $2 AND status <> 'VOIDED'
         ORDER BY finalized_at DESC LIMIT 1`,
        [body.ro_id, session.shopId],
      );
      const totalsMap = invRes.rows[0]
        ? new Map([[body.ro_id, toBigInt(invRes.rows[0].grand_total_cents)]])
        : await computeCurrentRoGrandTotalsMap(client, session.shopId, [body.ro_id]);
      const gt = totalsMap.get(body.ro_id) ?? authorizedTotalBig;

      const split = computeWarrantyInvoiceSplit({
        grandTotalCents: gt,
        authorizedTotalCents: authorizedTotalBig,
        deductibleCents: BigInt(body.deductible_cents),
      });

      const submittedAt = body.status !== 'DRAFT' ? new Date().toISOString() : null;
      const approvedAt = body.status === 'APPROVED' ? new Date().toISOString() : null;

      const ins = await client.query<{ id: string }>(
        `INSERT INTO warranty_claims (
           shop_id, ro_id, invoice_id, provider_name, contract_number, claim_number,
           adjuster_name, adjuster_phone, adjuster_email, authorization_code,
           deductible_cents, authorized_labor_rate_cents,
           authorized_parts_cents, authorized_labor_cents, authorized_sublet_cents, authorized_tax_cents,
           authorized_total_cents, warranty_payable_cents, customer_responsibility_cents,
           status, submitted_at, approved_at, notes, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12,
           $13, $14, $15, $16,
           $17, $18, $19,
           $20, $21, $22, $23, $24
         ) RETURNING id`,
        [
          session.shopId,
          body.ro_id,
          invRes.rows[0]?.id ?? null,
          body.provider_name,
          body.contract_number,
          body.claim_number ?? null,
          body.adjuster_name ?? null,
          body.adjuster_phone ?? null,
          body.adjuster_email ?? null,
          body.authorization_code ?? null,
          body.deductible_cents,
          body.authorized_labor_rate_cents ?? null,
          body.authorized_parts_cents,
          body.authorized_labor_cents,
          body.authorized_sublet_cents,
          body.authorized_tax_cents,
          authorizedTotalBig.toString(),
          split.warrantyPayableCents.toString(),
          split.customerPayableCents.toString(),
          body.status,
          submittedAt,
          approvedAt,
          body.notes ?? null,
          session.userId,
        ],
      );

      const joined = await fetchWarrantyClaimJoinedRow(client, session.shopId, ins.rows[0]!.id);
      const dto = formatWarrantyClaimDto(joined!, gt);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'warranty_claim',
        entityId: dto.id,
        action: 'CREATE_WARRANTY_CLAIM',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'warranty.updated', {
      claimId: claim.id,
      roId: claim.ro_id,
    });
    return reply.status(201).send({ warranty_claim: claim });
  });

  app.patch('/v1/warranty-claims/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchWarrantyClaimBodySchema.parse(request.body ?? {});

    const claim = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM warranty_claims WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'WARRANTY_CLAIM_NOT_FOUND', 'Warranty claim not found');
      }

      const touchesFinancials =
        body.deductible_cents !== undefined ||
        body.authorized_parts_cents !== undefined ||
        body.authorized_labor_cents !== undefined ||
        body.authorized_sublet_cents !== undefined ||
        body.authorized_tax_cents !== undefined ||
        body.authorized_labor_rate_cents !== undefined;

      if (
        touchesFinancials &&
        (existing['status'] === 'SPLIT_PAID' || existing['status'] === 'CLOSED')
      ) {
        throw new ApiError(
          422,
          'CLAIM_ALREADY_SPLIT_PAID',
          'Cannot modify financial amounts after warranty claim has been split-paid',
        );
      }

      const nextParts = body.authorized_parts_cents ?? safeNum(existing['authorized_parts_cents']);
      const nextLabor = body.authorized_labor_cents ?? safeNum(existing['authorized_labor_cents']);
      const nextSublet = body.authorized_sublet_cents ?? safeNum(existing['authorized_sublet_cents']);
      const nextTax = body.authorized_tax_cents ?? safeNum(existing['authorized_tax_cents']);
      const nextDeductible = body.deductible_cents ?? safeNum(existing['deductible_cents']);
      const authorizedTotalBig =
        BigInt(nextParts) + BigInt(nextLabor) + BigInt(nextSublet) + BigInt(nextTax);

      const roId = String(existing['ro_id']);
      const invRes = await client.query<{ grand_total_cents: string }>(
        `SELECT grand_total_cents FROM invoices
         WHERE ro_id = $1 AND shop_id = $2 AND status <> 'VOIDED'
         ORDER BY finalized_at DESC LIMIT 1`,
        [roId, session.shopId],
      );
      const totalsMap = invRes.rows[0]
        ? new Map([[roId, toBigInt(invRes.rows[0].grand_total_cents)]])
        : await computeCurrentRoGrandTotalsMap(client, session.shopId, [roId]);
      const gt = totalsMap.get(roId) ?? authorizedTotalBig;

      const split = computeWarrantyInvoiceSplit({
        grandTotalCents: gt,
        authorizedTotalCents: authorizedTotalBig,
        deductibleCents: BigInt(nextDeductible),
      });

      const nextStatus = body.status ?? (existing['status'] as string);
      const markSubmitted = nextStatus !== 'DRAFT';
      const markApproved = nextStatus === 'APPROVED';

      await client.query(
        `UPDATE warranty_claims
         SET provider_name = COALESCE($1, provider_name),
             contract_number = COALESCE($2, contract_number),
             claim_number = CASE WHEN $3::boolean THEN $4 ELSE claim_number END,
             adjuster_name = CASE WHEN $5::boolean THEN $6 ELSE adjuster_name END,
             adjuster_phone = CASE WHEN $7::boolean THEN $8 ELSE adjuster_phone END,
             adjuster_email = CASE WHEN $9::boolean THEN $10 ELSE adjuster_email END,
             authorization_code = CASE WHEN $11::boolean THEN $12 ELSE authorization_code END,
             deductible_cents = $13,
             authorized_labor_rate_cents = CASE WHEN $14::boolean THEN $15 ELSE authorized_labor_rate_cents END,
             authorized_parts_cents = $16,
             authorized_labor_cents = $17,
             authorized_sublet_cents = $18,
             authorized_tax_cents = $19,
             authorized_total_cents = $20,
             warranty_payable_cents = $21,
             customer_responsibility_cents = $22,
             status = $23,
             submitted_at = CASE WHEN $24::boolean THEN COALESCE(submitted_at, now()) ELSE submitted_at END,
             approved_at = CASE WHEN $25::boolean THEN COALESCE(approved_at, now()) ELSE approved_at END,
             notes = CASE WHEN $26::boolean THEN $27 ELSE notes END,
             updated_at = now()
         WHERE id = $28`,
        [
          body.provider_name ?? null,
          body.contract_number ?? null,
          body.claim_number !== undefined,
          body.claim_number ?? null,
          body.adjuster_name !== undefined,
          body.adjuster_name ?? null,
          body.adjuster_phone !== undefined,
          body.adjuster_phone ?? null,
          body.adjuster_email !== undefined,
          body.adjuster_email ?? null,
          body.authorization_code !== undefined,
          body.authorization_code ?? null,
          nextDeductible,
          body.authorized_labor_rate_cents !== undefined,
          body.authorized_labor_rate_cents ?? null,
          nextParts,
          nextLabor,
          nextSublet,
          nextTax,
          authorizedTotalBig.toString(),
          split.warrantyPayableCents.toString(),
          split.customerPayableCents.toString(),
          nextStatus,
          markSubmitted,
          markApproved,
          body.notes !== undefined,
          body.notes ?? null,
          id,
        ],
      );

      const joined = await fetchWarrantyClaimJoinedRow(client, session.shopId, id);
      const dto = formatWarrantyClaimDto(joined!, gt);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'warranty_claim',
        entityId: id,
        action: 'UPDATE_WARRANTY_CLAIM',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'warranty.updated', {
      claimId: claim.id,
      roId: claim.ro_id,
    });
    return reply.send({ warranty_claim: claim });
  });

  app.post('/v1/warranty-claims/:id/split-pay', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'billing.invoice_collect');
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = WarrantySplitPayBodySchema.parse(request.body ?? {});

    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key?.trim() || '';

    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body.idempotency_key is required for split-pay',
      );
    }

    const requestHash = sha256Json({ claimId: id, ...body, idempotency_key: idempotencyKey });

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
            'Idempotency-Key was already used with a different split-pay payload',
          );
        }
        return {
          status: existingIdem.rows[0].response_status,
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
          roClosed: false,
          roId: null as string | null,
          invoiceId: null as string | null,
        };
      }

      // Guardrail #3: exact lock order warranty_claims -> repair_orders -> invoices
      const claimRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM warranty_claims WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const claim = claimRes.rows[0];
      if (!claim) {
        throw new ApiError(404, 'WARRANTY_CLAIM_NOT_FOUND', 'Warranty claim not found');
      }
      if (claim['status'] === 'SPLIT_PAID' || claim['status'] === 'CLOSED') {
        throw new ApiError(
          422,
          'CLAIM_ALREADY_SPLIT_PAID',
          'Warranty claim has already been split-paid',
        );
      }
      if (claim['status'] === 'DENIED') {
        throw new ApiError(422, 'CLAIM_NOT_APPROVED', 'Denied warranty claim cannot be split-paid');
      }

      const roRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM repair_orders WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [claim['ro_id'], session.shopId],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const invRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM invoices
         WHERE ro_id = $1 AND shop_id = $2 AND status <> 'VOIDED'
         ORDER BY finalized_at DESC
         LIMIT 1
         FOR UPDATE`,
        [ro['id'], session.shopId],
      );
      const inv = invRes.rows[0];
      if (!inv) {
        throw new ApiError(
          422,
          'INVOICE_REQUIRED',
          'RO must be finalized to an active invoice before posting warranty split-pay',
        );
      }

      const grandTotalCents = safeBig(inv['grand_total_cents']);
      const balanceDueCents = safeBig(inv['balance_due_cents']);
      const split = computeWarrantyInvoiceSplit({
        grandTotalCents,
        authorizedTotalCents: safeBig(claim['authorized_total_cents']),
        deductibleCents: safeBig(claim['deductible_cents']),
      });

      const actualWarrantyPostCents = minBigInt(split.warrantyPayableCents, balanceDueCents);
      const mappedWarrantyProvider =
        body.warranty_provider === 'CARD' ? 'MANUAL_TERMINAL' : body.warranty_provider;
      const warrantyAuthRef =
        body.warranty_ref_number?.trim() ||
        (claim['authorization_code'] ? String(claim['authorization_code']) : null) ||
        (claim['claim_number'] ? String(claim['claim_number']) : null) ||
        String(claim['contract_number']);

      let warrantyPaymentId: string | null = null;
      if (actualWarrantyPostCents > 0n) {
        const wPayIns = await client.query<{ id: string }>(
          `INSERT INTO payments (
             shop_id, invoice_id, ro_id, customer_id, idempotency_key,
             provider, tender_type, amount_cents, tip_cents, auth_code,
             status, settled_at, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, 'WARRANTY_ESC', $7, 0, $8, 'SETTLED', now(), $9)
           RETURNING id`,
          [
            session.shopId,
            inv['id'],
            ro['id'],
            ro['customer_id'],
            `warranty-esc:${idempotencyKey}`,
            mappedWarrantyProvider,
            actualWarrantyPostCents.toString(),
            warrantyAuthRef,
            session.userId,
          ],
        );
        warrantyPaymentId = wPayIns.rows[0]!.id;
      }

      const remainingAfterWarranty =
        balanceDueCents > actualWarrantyPostCents ? balanceDueCents - actualWarrantyPostCents : 0n;
      let customerPaymentId: string | null = null;
      if (body.collect_customer_share && body.customer_payment && remainingAfterWarranty > 0n) {
        const cPayIns = await client.query<{ id: string }>(
          `INSERT INTO payments (
             shop_id, invoice_id, ro_id, customer_id, idempotency_key,
             provider, tender_type, amount_cents, tip_cents, card_last4, auth_code,
             status, settled_at, created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, 'SETTLED', now(), $11)
           RETURNING id`,
          [
            session.shopId,
            inv['id'],
            ro['id'],
            ro['customer_id'],
            `warranty-cust:${idempotencyKey}`,
            body.customer_payment.provider,
            body.customer_payment.tender_type,
            remainingAfterWarranty.toString(),
            body.customer_payment.card_last4 ?? null,
            body.customer_payment.auth_code ?? null,
            session.userId,
          ],
        );
        customerPaymentId = cPayIns.rows[0]!.id;
      }

      const payRes = await client.query<{ amount_cents: string; status: string }>(
        'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
        [inv['id']],
      );
      const refRes = await client.query<{ amount_cents: string; status: string }>(
        'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
        [inv['id']],
      );
      const cmRes = await client.query<{ total_cents: string }>(
        'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
        [inv['id']],
      );
      const bal = calculateInvoiceBalance({
        grandTotalCents,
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

      const updatedInvRes = await client.query<Record<string, unknown>>(
        `UPDATE invoices
         SET amount_paid_cents = $1, balance_due_cents = $2, status = $3
         WHERE id = $4
         RETURNING *`,
        [
          bal.amountPaidCents.toString(),
          bal.balanceDueCents.toString(),
          bal.derivedStatus,
          inv['id'],
        ],
      );

      let roClosed = false;
      const usedFleetOnAccount = body.customer_payment?.tender_type === 'FLEET_ON_ACCOUNT';
      if ((bal.derivedStatus === 'PAID' || usedFleetOnAccount) && ro['lane_status'] === 'INVOICED') {
        assertTransitionRepairOrder('INVOICED', 'CLOSED');
        await client.query(
          `UPDATE repair_orders
           SET lane_status = 'CLOSED', version = version + 1, updated_at = now()
           WHERE id = $1`,
          [ro['id']],
        );
        await harvestConfirmedFixesForRo({
          client,
          shopId: session.shopId,
          roId: String(ro['id']),
          userId: session.userId,
        });
        roClosed = true;
      }

      await client.query(
        `UPDATE warranty_claims
         SET status = 'SPLIT_PAID',
             invoice_id = $1,
             warranty_payable_cents = $2,
             customer_responsibility_cents = $3,
             warranty_paid_cents = $4,
             warranty_payment_id = $5,
             customer_payment_id = $6,
             split_paid_at = now(),
             updated_at = now()
         WHERE id = $7`,
        [
          inv['id'],
          split.warrantyPayableCents.toString(),
          split.customerPayableCents.toString(),
          actualWarrantyPostCents.toString(),
          warrantyPaymentId,
          customerPaymentId,
          id,
        ],
      );

      // QBO COA mapping hook + accounting_sync_records (PAYMENT)
      const qboSettingsRes = await client.query<{ coa_mapping_jsonb: unknown }>(
        'SELECT coa_mapping_jsonb FROM qbo_sync_settings WHERE shop_id = $1',
        [session.shopId],
      );
      const coaMapping = QboCoaMappingSchema.parse(
        qboSettingsRes.rows[0]?.coa_mapping_jsonb ?? {},
      );
      if (warrantyPaymentId) {
        await client.query(
          `INSERT INTO accounting_sync_records (
             shop_id, provider, entity_type, local_entity_id,
             mode, status, payload_sha256
           ) VALUES ($1, 'quickbooks', 'PAYMENT', $2, 'SANDBOX', 'PENDING', $3)
           ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO NOTHING`,
          [
            session.shopId,
            warrantyPaymentId,
            sha256Json({
              paymentId: warrantyPaymentId,
              invoiceId: inv['id'],
              amountCents: actualWarrantyPostCents.toString(),
              tenderType: 'WARRANTY_ESC',
              clearingBankAccount: coaMapping.clearingBankAccount,
            }),
          ],
        );
      }

      const joined = await fetchWarrantyClaimJoinedRow(client, session.shopId, id);
      const dto = formatWarrantyClaimDto(joined!, grandTotalCents);
      const invRow = updatedInvRes.rows[0]!;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'warranty_claim',
        entityId: id,
        action: 'WARRANTY_SPLIT_PAY',
        after: {
          invoice_id: inv['id'],
          warranty_payable_cents: Number(split.warrantyPayableCents),
          customer_responsibility_cents: Number(split.customerPayableCents),
          warranty_paid_cents: Number(actualWarrantyPostCents),
          warranty_payment_id: warrantyPaymentId,
          customer_payment_id: customerPaymentId,
          qbo_clearing_account: coaMapping.clearingBankAccount,
        },
        ipAddress: request.ip,
      });

      const responsePayload = {
        warranty_claim: dto,
        invoice: {
          ...invRow,
          parts_subtotal_cents: safeNum(invRow['parts_subtotal_cents']),
          labor_subtotal_cents: safeNum(invRow['labor_subtotal_cents']),
          sublet_subtotal_cents: safeNum(invRow['sublet_subtotal_cents']),
          fees_subtotal_cents: safeNum(invRow['fees_subtotal_cents']),
          cores_subtotal_cents: safeNum(invRow['cores_subtotal_cents']),
          discount_cents: safeNum(invRow['discount_cents']),
          tax_cents: safeNum(invRow['tax_cents']),
          grand_total_cents: safeNum(invRow['grand_total_cents']),
          amount_paid_cents: safeNum(invRow['amount_paid_cents']),
          balance_due_cents: safeNum(invRow['balance_due_cents']),
        },
        warranty_payment_id: warrantyPaymentId,
        customer_payment_id: customerPaymentId,
        idempotent_replay: false,
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'PAYMENT', $2, $3, 200, $4::jsonb)`,
        [session.shopId, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
      );

      return {
        status: 200,
        payload: responsePayload,
        replayed: false,
        roClosed,
        roId: String(ro['id']),
        invoiceId: String(inv['id']),
      };
    });

    if (!out.replayed) {
      ctx.events.publish(session.shopId, 'invoice.payment_recorded', {
        invoiceId: out.invoiceId,
        roId: out.roId,
        tenderType: 'WARRANTY_ESC',
      });
      ctx.events.publish(session.shopId, 'warranty.updated', {
        claimId: id,
        roId: out.roId,
        action: 'SPLIT_PAID',
      });
      if (out.roClosed) {
        ctx.events.publish(session.shopId, 'ro.lane_changed', {
          roId: out.roId,
          laneStatus: 'CLOSED',
        });
      }
    }

    return reply.code(out.status).send({
      ...out.payload,
      idempotent_replay: out.replayed,
    });
  });

  // --------------------------------------------------------------------------
  // 5. Sublet Work Orders (/v1/sublets*)
  // --------------------------------------------------------------------------
  app.get('/v1/sublets', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = z
      .object({
        status: z.string().optional(),
        category: z.string().optional(),
        vendor_id: UuidSchema.optional(),
        ro_id: UuidSchema.optional(),
      })
      .parse(request.query ?? {});

    const sublets = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['swo.shop_id = $1'];
      const params: unknown[] = [session.shopId];

      if (query.status) {
        params.push(query.status);
        clauses.push(`swo.status = $${params.length}`);
      }
      if (query.category) {
        params.push(query.category);
        clauses.push(`swo.category = $${params.length}`);
      }
      if (query.vendor_id) {
        params.push(query.vendor_id);
        clauses.push(`swo.vendor_id = $${params.length}`);
      }
      if (query.ro_id) {
        params.push(query.ro_id);
        clauses.push(`swo.ro_id = $${params.length}`);
      }

      const res = await client.query<Record<string, unknown>>(
        `SELECT swo.*, ro.ro_number, v.name AS vendor_name
         FROM sublet_work_orders swo
         JOIN repair_orders ro ON ro.id = swo.ro_id
         JOIN vendors v ON v.id = swo.vendor_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY swo.created_at DESC`,
        params,
      );
      return res.rows.map(formatSubletDto);
    });

    return reply.send({ sublets });
  });

  app.post('/v1/sublets', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const body = CreateSubletWorkOrderBodySchema.parse(request.body ?? {});

    const sublet = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{ id: string }>(
        'SELECT id FROM repair_orders WHERE id = $1 AND shop_id = $2',
        [body.ro_id, session.shopId],
      );
      if (!roRes.rows[0]) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const vendRes = await client.query<{ id: string }>(
        'SELECT id FROM vendors WHERE id = $1 AND shop_id = $2',
        [body.vendor_id, session.shopId],
      );
      if (!vendRes.rows[0]) {
        throw new ApiError(404, 'VENDOR_NOT_FOUND', 'Vendor not found');
      }

      const poNum = await generateUniqueDocNumber(
        client,
        session.shopId,
        'sublet_work_orders',
        'sublet_po_number',
        'SUB',
      );

      const insRes = await client.query<{ id: string }>(
        `INSERT INTO sublet_work_orders (
           shop_id, sublet_po_number, ro_id, job_id, vendor_id, category,
           description, vendor_invoice_no, vendor_cost_cents, customer_price_cents,
           is_taxable, status, notes, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, 'REQUESTED', $12, $13
         ) RETURNING id`,
        [
          session.shopId,
          poNum,
          body.ro_id,
          body.job_id ?? null,
          body.vendor_id,
          body.category,
          body.description,
          body.vendor_invoice_no ?? null,
          body.vendor_cost_cents,
          body.customer_price_cents,
          body.is_taxable,
          body.notes ?? null,
          session.userId,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT swo.*, ro.ro_number, v.name AS vendor_name
         FROM sublet_work_orders swo
         JOIN repair_orders ro ON ro.id = swo.ro_id
         JOIN vendors v ON v.id = swo.vendor_id
         WHERE swo.id = $1`,
        [insRes.rows[0]!.id],
      );
      const dto = formatSubletDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'sublet_work_order',
        entityId: dto.id,
        action: 'CREATE_SUBLET_WORK_ORDER',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'sublet.updated', {
      subletId: sublet.id,
      roId: sublet.ro_id,
    });
    return reply.status(201).send({ sublet });
  });

  app.patch('/v1/sublets/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchSubletWorkOrderBodySchema.parse(request.body ?? {});

    const sublet = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM sublet_work_orders WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'SUBLET_NOT_FOUND', 'Sublet work order not found');
      }

      const nextStatus = body.status ?? (existing['status'] as string);
      const markDispatched = nextStatus === 'DISPATCHED';
      const markCompleted = nextStatus === 'COMPLETED' || nextStatus === 'INVOICED_ON_RO';

      const nextCost = body.vendor_cost_cents ?? safeNum(existing['vendor_cost_cents']);
      const nextPrice = body.customer_price_cents ?? safeNum(existing['customer_price_cents']);
      const nextDesc = body.description ?? String(existing['description']);
      const nextTaxable = body.is_taxable ?? Boolean(existing['is_taxable']);
      const nextVendorId = body.vendor_id ?? String(existing['vendor_id']);

      const touchesLineFields =
        body.vendor_cost_cents !== undefined ||
        body.customer_price_cents !== undefined ||
        body.description !== undefined ||
        body.is_taxable !== undefined ||
        body.vendor_id !== undefined;

      if (existing['ro_line_item_id'] && touchesLineFields) {
        const lineRes = await client.query<{ is_locked_by_auth: boolean }>(
          'SELECT is_locked_by_auth FROM line_items WHERE id = $1 FOR UPDATE',
          [existing['ro_line_item_id']],
        );
        if (lineRes.rows[0]?.is_locked_by_auth) {
          throw new ApiError(
            422,
            'RO_ESTIMATE_LOCKED',
            'Linked sublet RO line item is locked by an active authorized revision',
          );
        }
        if (lineRes.rows[0]) {
          await client.query(
            `UPDATE line_items
             SET description = $1,
                 vendor_id = $2,
                 unit_cost_cents = $3,
                 unit_price_cents = $4,
                 line_subtotal_cents = $4,
                 is_taxable = $5,
                 version = version + 1,
                 updated_at = now()
             WHERE id = $6`,
            [nextDesc, nextVendorId, nextCost, nextPrice, nextTaxable, existing['ro_line_item_id']],
          );
        }
      }

      await client.query(
        `UPDATE sublet_work_orders
         SET vendor_id = $1,
             category = COALESCE($2, category),
             description = $3,
             vendor_invoice_no = CASE WHEN $4::boolean THEN $5 ELSE vendor_invoice_no END,
             vendor_cost_cents = $6,
             customer_price_cents = $7,
             is_taxable = $8,
             status = $9,
             notes = CASE WHEN $10::boolean THEN $11 ELSE notes END,
             dispatched_at = CASE WHEN $12::boolean THEN COALESCE(dispatched_at, now()) ELSE dispatched_at END,
             completed_at = CASE WHEN $13::boolean THEN COALESCE(completed_at, now()) ELSE completed_at END,
             updated_at = now()
         WHERE id = $14`,
        [
          nextVendorId,
          body.category ?? null,
          nextDesc,
          body.vendor_invoice_no !== undefined,
          body.vendor_invoice_no ?? null,
          nextCost,
          nextPrice,
          nextTaxable,
          nextStatus,
          body.notes !== undefined,
          body.notes ?? null,
          markDispatched,
          markCompleted,
          id,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT swo.*, ro.ro_number, v.name AS vendor_name
         FROM sublet_work_orders swo
         JOIN repair_orders ro ON ro.id = swo.ro_id
         JOIN vendors v ON v.id = swo.vendor_id
         WHERE swo.id = $1`,
        [id],
      );
      const dto = formatSubletDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'sublet_work_order',
        entityId: id,
        action: 'UPDATE_SUBLET_WORK_ORDER',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'sublet.updated', {
      subletId: sublet.id,
      roId: sublet.ro_id,
    });
    return reply.send({ sublet });
  });

  app.post('/v1/sublets/:id/sync-to-ro', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.cores_rma_sublets');
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = SyncSubletToRoBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const subRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM sublet_work_orders WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const sublet = subRes.rows[0];
      if (!sublet) {
        throw new ApiError(404, 'SUBLET_NOT_FOUND', 'Sublet work order not found');
      }

      const roRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM repair_orders WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [sublet['ro_id'], session.shopId],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      // Guardrail #4: reject RO_ESTIMATE_LOCKED when locked or authorized without editable DRAFT revision
      if (
        ro['lane_status'] === 'INVOICED' ||
        ro['lane_status'] === 'CLOSED' ||
        ro['lane_status'] === 'VOIDED'
      ) {
        throw new ApiError(
          422,
          'RO_ESTIMATE_LOCKED',
          `Cannot sync sublet to ${String(ro['lane_status'])} RO`,
        );
      }

      const revRes = await client.query<{ status: string }>(
        `SELECT status FROM ro_revisions WHERE ro_id = $1`,
        [ro['id']],
      );
      const hasAuthorizedRev =
        Boolean(ro['active_authorized_revision_id']) ||
        revRes.rows.some((r) => r.status === 'AUTHORIZED');
      const hasDraftRev = revRes.rows.some((r) => r.status === 'DRAFT');
      if (hasAuthorizedRev && !hasDraftRev) {
        throw new ApiError(
          422,
          'RO_ESTIMATE_LOCKED',
          'RO has an active authorized revision without an editable DRAFT revision',
        );
      }

      let targetJobId = body.job_id ?? (sublet['job_id'] ? String(sublet['job_id']) : null);
      if (!targetJobId) {
        const jobRes = await client.query<{ id: string }>(
          `SELECT id FROM jobs
           WHERE ro_id = $1 AND shop_id = $2 AND approval_status <> 'DECLINED'
           ORDER BY sort_order ASC LIMIT 1`,
          [ro['id'], session.shopId],
        );
        targetJobId = jobRes.rows[0]?.id ?? null;
      }
      if (!targetJobId) {
        throw new ApiError(422, 'JOB_REQUIRED', 'RO must have at least one active job for sublet sync');
      }

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const effectiveTaxable =
        Boolean(sublet['is_taxable']) || pricingCtx.taxProfile.subletTaxable;

      let lineItemId = sublet['ro_line_item_id'] ? String(sublet['ro_line_item_id']) : null;
      if (lineItemId) {
        const lineRes = await client.query<{ is_locked_by_auth: boolean }>(
          'SELECT is_locked_by_auth FROM line_items WHERE id = $1 FOR UPDATE',
          [lineItemId],
        );
        if (lineRes.rows[0]?.is_locked_by_auth) {
          throw new ApiError(
            422,
            'RO_ESTIMATE_LOCKED',
            'Linked sublet line item is locked by authorization',
          );
        }
        await client.query(
          `UPDATE line_items
           SET job_id = $1,
               vendor_id = $2,
               description = $3,
               unit_cost_cents = $4,
               unit_price_cents = $5,
               line_subtotal_cents = $5,
               is_taxable = $6,
               version = version + 1,
               updated_at = now()
           WHERE id = $7`,
          [
            targetJobId,
            sublet['vendor_id'],
            sublet['description'],
            sublet['vendor_cost_cents'],
            sublet['customer_price_cents'],
            effectiveTaxable,
            lineItemId,
          ],
        );
      } else {
        const sortRes = await client.query<{ max_sort: number | null }>(
          'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE job_id = $1',
          [targetJobId],
        );
        const nextSort = (sortRes.rows[0]?.max_sort ?? 0) + 1;

        const liIns = await client.query<{ id: string }>(
          `INSERT INTO line_items (
             shop_id, ro_id, job_id, line_type, part_condition, description,
             vendor_id, qty, billed_hours, flagged_hours,
             unit_cost_cents, unit_price_cents, line_subtotal_cents,
             is_taxable, tax_category, sort_order
           ) VALUES (
             $1, $2, $3, 'SUBLET', 'NONE', $4,
             $5, 1, 0, 0,
             $6, $7, $7,
             $8, 'SUBLET', $9
           ) RETURNING id`,
          [
            session.shopId,
            ro['id'],
            targetJobId,
            sublet['description'],
            sublet['vendor_id'],
            sublet['vendor_cost_cents'],
            sublet['customer_price_cents'],
            effectiveTaxable,
            nextSort,
          ],
        );
        lineItemId = liIns.rows[0]!.id;
      }

      await client.query(
        `UPDATE sublet_work_orders
         SET job_id = $1,
             ro_line_item_id = $2,
             status = CASE WHEN status IN ('REQUESTED', 'DISPATCHED', 'COMPLETED') THEN 'INVOICED_ON_RO' ELSE status END,
             completed_at = COALESCE(completed_at, now()),
             updated_at = now()
         WHERE id = $3`,
        [targetJobId, lineItemId, id],
      );

      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [ro['id']],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT swo.*, ro.ro_number, v.name AS vendor_name
         FROM sublet_work_orders swo
         JOIN repair_orders ro ON ro.id = swo.ro_id
         JOIN vendors v ON v.id = swo.vendor_id
         WHERE swo.id = $1`,
        [id],
      );
      const dto = formatSubletDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'sublet_work_order',
        entityId: id,
        action: 'SYNC_SUBLET_TO_RO',
        after: { ro_id: ro['id'], job_id: targetJobId, ro_line_item_id: lineItemId },
        ipAddress: request.ip,
      });

      return { sublet: dto, ro_line_item_id: lineItemId };
    });

    ctx.events.publish(session.shopId, 'sublet.updated', {
      subletId: out.sublet.id,
      roId: out.sublet.ro_id,
    });
    ctx.events.publish(session.shopId, 'ro.updated', { roId: out.sublet.ro_id });

    return reply.send(out);
  });

  // --------------------------------------------------------------------------
  // 6. RO-Scoped Summary (/v1/repair-orders/:roId/warranty-sublet-summary)
  // --------------------------------------------------------------------------
  app.get('/v1/repair-orders/:roId/warranty-sublet-summary', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { roId } = z.object({ roId: UuidSchema }).parse(request.params);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{ id: string }>(
        'SELECT id FROM repair_orders WHERE id = $1 AND shop_id = $2',
        [roId, session.shopId],
      );
      if (!roRes.rows[0]) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const totalsMap = await computeCurrentRoGrandTotalsMap(client, session.shopId, [roId]);
      const roGrandTotal = totalsMap.get(roId) ?? 0n;

      const claimsRes = await client.query<Record<string, unknown>>(
        `SELECT wc.*,
                ro.ro_number,
                c.first_name, c.last_name, c.company_name,
                v.year AS veh_year, v.make AS veh_make, v.model AS veh_model,
                COALESCE(inv_direct.id, inv_ro.id) AS active_invoice_id,
                COALESCE(inv_direct.invoice_number, inv_ro.invoice_number) AS invoice_number,
                COALESCE(inv_direct.status, inv_ro.status) AS invoice_status,
                COALESCE(inv_direct.grand_total_cents, inv_ro.grand_total_cents) AS invoice_grand_total_cents,
                COALESCE(inv_direct.balance_due_cents, inv_ro.balance_due_cents) AS invoice_balance_due_cents
         FROM warranty_claims wc
         JOIN repair_orders ro ON ro.id = wc.ro_id
         JOIN customers c ON c.id = ro.customer_id
         JOIN vehicles v ON v.id = ro.vehicle_id
         LEFT JOIN invoices inv_direct ON inv_direct.id = wc.invoice_id
         LEFT JOIN LATERAL (
           SELECT i.id, i.invoice_number, i.status, i.grand_total_cents, i.balance_due_cents
           FROM invoices i
           WHERE i.ro_id = wc.ro_id AND i.status <> 'VOIDED'
           ORDER BY i.finalized_at DESC
           LIMIT 1
         ) inv_ro ON wc.invoice_id IS NULL
         WHERE wc.shop_id = $1 AND wc.ro_id = $2
         ORDER BY wc.created_at DESC`,
        [session.shopId, roId],
      );

      const subletsRes = await client.query<Record<string, unknown>>(
        `SELECT swo.*, ro.ro_number, v.name AS vendor_name
         FROM sublet_work_orders swo
         JOIN repair_orders ro ON ro.id = swo.ro_id
         JOIN vendors v ON v.id = swo.vendor_id
         WHERE swo.shop_id = $1 AND swo.ro_id = $2
         ORDER BY swo.created_at DESC`,
        [session.shopId, roId],
      );

      const coresRes = await client.query<Record<string, unknown>>(
        `SELECT pcr.*, ro.ro_number, v.name AS vendor_name
         FROM parts_core_returns pcr
         LEFT JOIN repair_orders ro ON ro.id = pcr.ro_id
         LEFT JOIN vendors v ON v.id = pcr.vendor_id
         WHERE pcr.shop_id = $1 AND pcr.ro_id = $2
         ORDER BY pcr.return_deadline_date ASC`,
        [session.shopId, roId],
      );

      const rmasRes = await client.query<Record<string, unknown>>(
        `SELECT prc.*, v.name AS vendor_name, ro.ro_number AS original_ro_number
         FROM parts_rma_claims prc
         JOIN vendors v ON v.id = prc.vendor_id
         LEFT JOIN repair_orders ro ON ro.id = prc.original_ro_id
         WHERE prc.shop_id = $1 AND (prc.original_ro_id = $2 OR prc.replacement_ro_id = $2)
         ORDER BY prc.created_at DESC`,
        [session.shopId, roId],
      );

      return RoWarrantySubletSummaryDtoSchema.parse({
        ro_id: roId,
        warranty_claims: claimsRes.rows.map((r) => formatWarrantyClaimDto(r, roGrandTotal)),
        sublets: subletsRes.rows.map(formatSubletDto),
        cores: coresRes.rows.map((r) => formatCoreDto(r, asOfDate)),
        rmas: rmasRes.rows.map(formatRmaDto),
      });
    });

    return reply.send(summary);
  });
}
