import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  CreateFleetPmRuleBodySchema,
  CreateFleetPortalTokenBodySchema,
  FleetDotComplianceSummaryDtoSchema,
  FleetPolicyUpsertBodySchema,
  FleetPortalApprovalBodySchema,
  FleetPortalInvoiceDetailDtoSchema,
  FleetPortalSnapshotDTOSchema,
  formatPoPatternExample,
  MarkFleetPmServicedBodySchema,
  toFleetPortalSnapshotDTO,
  UpdateFleetPmRuleBodySchema,
  UuidSchema,
  type FleetAccountPolicy,
  type FleetConsolidatedStatementDto,
  type FleetDotComplianceSummaryDto,
  type FleetDotStatus,
  type FleetPmStatus,
  type FleetPortalPmRuleDTO,
  type FleetPortalTokenMeta,
  type FleetPortalVehicleDTO,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  assertTransitionRoRevision,
  computeFleetCreditUtilization,
  computeNextPmTargets,
  evaluateDotComplianceStatus,
  evaluateFleetSpendingCap,
  evaluatePmRuleStatus,
  qtyToMicro,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth, requireRoles } from '../auth.js';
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
import { reconcileRoPartStock, type RoStockReservationDelta } from '../inventory-service.js';
import { serializeCsvRfc4180 } from '../lib/csv.js';

const STAFF_FLEET_MANAGER_ROLES = ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'] as const;
const STAFF_BILLING_ROLES = ['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'BOOKKEEPER'] as const;

function safeNum(v: unknown): number {
  return toSafeNumber(v as string | number | bigint | null | undefined);
}

function safeBig(v: unknown): bigint {
  return toBigInt(v as string | number | bigint | null | undefined);
}

function toIsoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const str = String(value).trim();
  return str ? str.slice(0, 10) : null;
}

function toIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const str = String(value ?? '');
  const ms = Date.parse(str);
  return Number.isNaN(ms) ? str : new Date(ms).toISOString();
}

function toIsoTimestampOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return toIsoTimestamp(value);
}

function addUtcDaysIso(dateStr: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim().slice(0, 10));
  if (!m) {
    throw new ApiError(400, 'INVALID_DATE', `Invalid YYYY-MM-DD date: ${dateStr}`);
  }
  const baseMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(baseMs + days * 86_400_000).toISOString().slice(0, 10);
}

function formatFleetDisplayName(row: Record<string, unknown>): string {
  const company = row['company_name'] ? String(row['company_name']).trim() : '';
  if (company) return company;
  const full = [row['first_name'], row['last_name']]
    .map((v) => (v ? String(v).trim() : ''))
    .filter(Boolean)
    .join(' ');
  return full || 'Fleet Account';
}

function formatVehicleLabel(row: Record<string, unknown>): string {
  const label = [row['year'], row['make'], row['model']]
    .map((v) => (v !== null && v !== undefined && v !== '' ? String(v) : ''))
    .filter(Boolean)
    .join(' ');
  return label || 'Vehicle';
}

function mapPolicyRow(row: Record<string, unknown>): FleetAccountPolicy {
  return {
    id: String(row['id']),
    shop_id: String(row['shop_id']),
    customer_id: String(row['customer_id']),
    po_required: Boolean(row['po_required']),
    po_regex_pattern: row['po_regex_pattern'] ? String(row['po_regex_pattern']) : null,
    auto_approve_cap_cents:
      row['auto_approve_cap_cents'] !== null && row['auto_approve_cap_cents'] !== undefined
        ? safeNum(row['auto_approve_cap_cents'])
        : null,
    require_dot_tracking: Boolean(row['require_dot_tracking']),
    pm_due_soon_miles: Number(row['pm_due_soon_miles'] ?? 500),
    pm_due_soon_days: Number(row['pm_due_soon_days'] ?? 14),
    dot_expiring_window_days: Number(row['dot_expiring_window_days'] ?? 30),
    fleet_manager_name: row['fleet_manager_name'] ? String(row['fleet_manager_name']) : null,
    fleet_manager_phone: row['fleet_manager_phone'] ? String(row['fleet_manager_phone']) : null,
    fleet_manager_email: row['fleet_manager_email'] ? String(row['fleet_manager_email']) : null,
    billing_cycle_day: Number(row['billing_cycle_day'] ?? 1),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTimestamp(row['created_at']),
    updated_at: toIsoTimestamp(row['updated_at']),
  };
}

function mapTokenMetaRow(row: Record<string, unknown>): FleetPortalTokenMeta {
  return {
    id: String(row['id']),
    customer_id: String(row['customer_id']),
    label: String(row['label']),
    recipient_name: row['recipient_name'] ? String(row['recipient_name']) : null,
    recipient_email: row['recipient_email'] ? String(row['recipient_email']) : null,
    can_approve_estimates: Boolean(row['can_approve_estimates']),
    can_view_statements: Boolean(row['can_view_statements']),
    can_view_dot_compliance: Boolean(row['can_view_dot_compliance']),
    expires_at: toIsoTimestamp(row['expires_at']),
    revoked_at: toIsoTimestampOrNull(row['revoked_at']),
    last_viewed_at: toIsoTimestampOrNull(row['last_viewed_at']),
    created_at: toIsoTimestamp(row['created_at']),
  };
}

function worstPmRank(status: FleetPmStatus): number {
  if (status === 'OVERDUE') return 2;
  if (status === 'DUE_SOON') return 1;
  return 0;
}

function worstDotRank(status: FleetDotStatus): number {
  if (status === 'EXPIRED') return 3;
  if (status === 'EXPIRING_30D') return 2;
  if (status === 'COMPLIANT') return 1;
  return 0;
}

interface PolicyEvaluationDefaults {
  po_required: boolean;
  po_regex_pattern: string | null;
  auto_approve_cap_cents: number | null;
  require_dot_tracking: boolean;
  pm_due_soon_miles: number;
  pm_due_soon_days: number;
  dot_expiring_window_days: number;
  fleet_manager_name: string | null;
  fleet_manager_phone: string | null;
}

function extractEffectivePolicy(row: Record<string, unknown> | undefined): PolicyEvaluationDefaults {
  return {
    po_required: row ? Boolean(row['po_required']) : true,
    po_regex_pattern: row?.['po_regex_pattern'] ? String(row['po_regex_pattern']) : null,
    auto_approve_cap_cents:
      row && row['auto_approve_cap_cents'] !== null && row['auto_approve_cap_cents'] !== undefined
        ? safeNum(row['auto_approve_cap_cents'])
        : null,
    require_dot_tracking: row ? Boolean(row['require_dot_tracking']) : false,
    pm_due_soon_miles: row ? Number(row['pm_due_soon_miles'] ?? 500) : 500,
    pm_due_soon_days: row ? Number(row['pm_due_soon_days'] ?? 14) : 14,
    dot_expiring_window_days: row ? Number(row['dot_expiring_window_days'] ?? 30) : 30,
    fleet_manager_name: row?.['fleet_manager_name'] ? String(row['fleet_manager_name']) : null,
    fleet_manager_phone: row?.['fleet_manager_phone'] ? String(row['fleet_manager_phone']) : null,
  };
}

function evaluateVehiclePmRules(
  vehicleRow: Record<string, unknown>,
  ruleRows: Array<Record<string, unknown>>,
  policy: PolicyEvaluationDefaults,
  asOfDate: string,
): {
  worstPmStatus: FleetPmStatus;
  dotStatus: FleetDotStatus;
  dotAnnualDueDate: string | null;
  pmRules: Array<FleetPortalPmRuleDTO & {
    vehicle_id: string;
    canned_job_id: string | null;
    is_active: boolean;
    notes: string | null;
  }>;
} {
  const currentOdo =
    vehicleRow['odometer_last'] !== null && vehicleRow['odometer_last'] !== undefined
      ? Number(vehicleRow['odometer_last'])
      : null;

  let worstPm: FleetPmStatus = 'OK';
  let worstDot: FleetDotStatus = 'NOT_TRACKED';
  let earliestDotDue: string | null = null;

  const pmRules = ruleRows.map((r) => {
    const nextDueMileage =
      r['next_due_mileage'] !== null && r['next_due_mileage'] !== undefined
        ? Number(r['next_due_mileage'])
        : null;
    const nextDueDate = toIsoDate(r['next_due_date']);
    const pmEval = evaluatePmRuleStatus({
      currentOdometer: currentOdo,
      nextDueMileage,
      nextDueDate,
      asOfDate,
      dueSoonMiles: policy.pm_due_soon_miles,
      dueSoonDays: policy.pm_due_soon_days,
    });

    const dotTracked = Boolean(r['dot_inspection_tracked']);
    const dotAnnualDue = toIsoDate(r['dot_annual_due_date']);
    const dotEval = evaluateDotComplianceStatus({
      dotInspectionTracked: dotTracked,
      dotAnnualDueDate: dotAnnualDue,
      asOfDate,
      expiringWindowDays: policy.dot_expiring_window_days,
    });

    if (Boolean(r['is_active'] ?? true)) {
      if (worstPmRank(pmEval.status) > worstPmRank(worstPm)) {
        worstPm = pmEval.status;
      }
      if (worstDotRank(dotEval.status) > worstDotRank(worstDot)) {
        worstDot = dotEval.status;
      }
      if (dotTracked && dotAnnualDue && (!earliestDotDue || dotAnnualDue < earliestDotDue)) {
        earliestDotDue = dotAnnualDue;
      }
    }

    return {
      id: String(r['id']),
      vehicle_id: String(r['vehicle_id']),
      pm_tier: r['pm_tier'] as FleetPortalPmRuleDTO['pm_tier'],
      title: String(r['title']),
      canned_job_id: r['canned_job_id'] ? String(r['canned_job_id']) : null,
      interval_miles:
        r['interval_miles'] !== null && r['interval_miles'] !== undefined
          ? Number(r['interval_miles'])
          : null,
      interval_days:
        r['interval_days'] !== null && r['interval_days'] !== undefined
          ? Number(r['interval_days'])
          : null,
      last_service_odometer:
        r['last_service_odometer'] !== null && r['last_service_odometer'] !== undefined
          ? Number(r['last_service_odometer'])
          : null,
      last_service_date: toIsoDate(r['last_service_date']),
      next_due_mileage: nextDueMileage,
      next_due_date: nextDueDate,
      pm_status: pmEval.status,
      miles_remaining: pmEval.milesRemaining,
      days_remaining: pmEval.daysRemaining,
      dot_inspection_tracked: dotTracked,
      dot_last_inspected_date: toIsoDate(r['dot_last_inspected_date']),
      dot_annual_due_date: dotAnnualDue,
      dot_status: dotEval.status,
      dot_days_remaining: dotEval.daysRemaining,
      dot_inspector_name: r['dot_inspector_name'] ? String(r['dot_inspector_name']) : null,
      dot_decal_number: r['dot_decal_number'] ? String(r['dot_decal_number']) : null,
      is_active: Boolean(r['is_active'] ?? true),
      notes: r['notes'] ? String(r['notes']) : null,
    };
  });

  return {
    worstPmStatus: worstPm,
    dotStatus: worstDot,
    dotAnnualDueDate: earliestDotDue,
    pmRules,
  };
}

async function buildFleetStatement(
  client: PoolClient,
  shopId: string,
  customerRow: Record<string, unknown>,
): Promise<{
  statement: FleetConsolidatedStatementDto;
  openArCentsBig: bigint;
  creditLimitCentsBig: bigint | null;
  utilizationBps: number;
}> {
  const customerId = String(customerRow['id']);
  const invRes = await client.query<{
    invoice_id: string;
    invoice_number: number;
    ro_id: string;
    ro_number: number;
    fleet_po_number: string | null;
    year: number | null;
    make: string | null;
    model: string | null;
    vin: string | null;
    license_plate: string | null;
    finalized_at: string | Date | null;
    ar_due_date: string | Date | null;
    status: string;
    grand_total_cents: string;
    amount_paid_cents: string;
    balance_due_cents: string;
  }>(
    `SELECT i.id AS invoice_id, i.invoice_number, i.ro_id, ro.ro_number, ro.fleet_po_number,
            v.year, v.make, v.model, v.vin, v.license_plate,
            i.finalized_at, i.ar_due_date, i.status,
            i.grand_total_cents, i.amount_paid_cents, i.balance_due_cents
     FROM invoices i
     JOIN repair_orders ro ON ro.id = i.ro_id
     LEFT JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE i.shop_id = $1
       AND ro.customer_id = $2
       AND i.status IN ('OPEN', 'PARTIALLY_PAID')
       AND i.balance_due_cents > 0
     ORDER BY COALESCE(i.ar_due_date, i.finalized_at) ASC, i.finalized_at ASC, i.invoice_number ASC`,
    [shopId, customerId],
  );

  const nowMs = Date.now();
  let currentCents = 0n;
  let d130Cents = 0n;
  let d3160Cents = 0n;
  let d6190Cents = 0n;
  let d90PlusCents = 0n;
  let totalArCents = 0n;

  const openInvoices = invRes.rows.map((row) => {
    const balance = safeBig(row.balance_due_cents);
    const dueIso = toIsoDate(row.ar_due_date);
    const finalizedIso = toIsoTimestampOrNull(row.finalized_at);
    const dueAnchorMs = dueIso
      ? Date.parse(`${dueIso}T00:00:00Z`)
      : finalizedIso
        ? Date.parse(finalizedIso)
        : nowMs;
    const daysPastDue = Math.floor((nowMs - dueAnchorMs) / 86_400_000);
    if (daysPastDue <= 0) currentCents += balance;
    else if (daysPastDue <= 30) d130Cents += balance;
    else if (daysPastDue <= 60) d3160Cents += balance;
    else if (daysPastDue <= 90) d6190Cents += balance;
    else d90PlusCents += balance;
    totalArCents += balance;

    return {
      invoice_id: row.invoice_id,
      invoice_number: Number(row.invoice_number),
      ro_id: row.ro_id,
      ro_number: Number(row.ro_number),
      fleet_po_number: row.fleet_po_number,
      vehicle_label: formatVehicleLabel(row as unknown as Record<string, unknown>),
      vin: row.vin,
      license_plate: row.license_plate,
      finalized_at: finalizedIso,
      ar_due_date: dueIso,
      days_past_due: Math.max(0, daysPastDue),
      status: row.status,
      grand_total_cents: safeNum(row.grand_total_cents),
      amount_paid_cents: safeNum(row.amount_paid_cents),
      balance_due_cents: Number(balance),
    };
  });

  const payRes = await client.query<{
    id: string;
    invoice_id: string | null;
    invoice_number: number | null;
    amount_cents: string;
    tender_type: string;
    provider_payment_id: string | null;
    auth_code: string | null;
    settled_at: string | Date | null;
    created_at: string | Date;
  }>(
    `SELECT p.id, p.invoice_id, COALESCE(i.invoice_number, 1) AS invoice_number,
            p.amount_cents, p.tender_type, p.provider_payment_id, p.auth_code,
            p.settled_at, p.created_at
     FROM payments p
     LEFT JOIN invoices i ON i.id = p.invoice_id
     WHERE p.shop_id = $1
       AND p.customer_id = $2
       AND p.invoice_id IS NOT NULL
       AND p.status = 'SETTLED'
     ORDER BY COALESCE(p.settled_at, p.created_at) DESC
     LIMIT 30`,
    [shopId, customerId],
  );

  const rawLimit = customerRow['credit_limit_cents'] ?? customerRow['fleet_credit_limit_cents'] ?? null;
  const creditLimitCentsBig = rawLimit !== null ? safeBig(rawLimit) : null;
  const util = computeFleetCreditUtilization({
    openArCents: totalArCents,
    creditLimitCents: creditLimitCentsBig,
  });

  const netTermsDays = Number(
    customerRow['net_terms_days'] ?? customerRow['payment_terms_days'] ?? 30,
  );

  const statement: FleetConsolidatedStatementDto = {
    total_ar_cents: Number(totalArCents),
    open_invoice_count: openInvoices.length,
    credit_limit_cents: creditLimitCentsBig !== null ? Number(creditLimitCentsBig) : null,
    available_credit_cents:
      util.availableCreditCents !== null ? Number(util.availableCreditCents) : null,
    net_terms_days: netTermsDays,
    aging: {
      current_cents: Number(currentCents),
      days_1_30_cents: Number(d130Cents),
      days_31_60_cents: Number(d3160Cents),
      days_61_90_cents: Number(d6190Cents),
      days_90_plus_cents: Number(d90PlusCents),
    },
    open_invoices: openInvoices,
    recent_payments: payRes.rows.map((p) => ({
      payment_id: p.id,
      invoice_id: p.invoice_id!,
      invoice_number: Number(p.invoice_number ?? 1),
      amount_cents: safeNum(p.amount_cents),
      tender_type: p.tender_type,
      reference: p.auth_code ?? p.provider_payment_id ?? null,
      paid_at: toIsoTimestamp(p.settled_at ?? p.created_at),
    })),
  };

  return {
    statement,
    openArCentsBig: totalArCents,
    creditLimitCentsBig,
    utilizationBps: util.utilizationBps,
  };
}

function buildStatementCsvBuffer(statement: FleetConsolidatedStatementDto): string {
  const headers = [
    'Invoice #',
    'RO #',
    'PO #',
    'Vehicle',
    'VIN',
    'Plate',
    'Finalized Date',
    'Due Date',
    'Days Past Due',
    'Status',
    'Invoice Total ($)',
    'Paid ($)',
    'Balance Due ($)',
  ];
  const rows = statement.open_invoices.map((inv) => [
    inv.invoice_number,
    inv.ro_number,
    inv.fleet_po_number ?? '',
    inv.vehicle_label ?? '',
    inv.vin ?? '',
    inv.license_plate ?? '',
    inv.finalized_at ? inv.finalized_at.slice(0, 10) : '',
    inv.ar_due_date ?? '',
    inv.days_past_due,
    inv.status,
    (inv.grand_total_cents / 100).toFixed(2),
    (inv.amount_paid_cents / 100).toFixed(2),
    (inv.balance_due_cents / 100).toFixed(2),
  ]);
  return serializeCsvRfc4180(headers, rows);
}

async function loadPendingApprovalsForCustomer(
  client: PoolClient,
  shopId: string,
  customerId: string,
  policy: PolicyEvaluationDefaults,
  openArCentsBig: bigint,
  creditLimitCentsBig: bigint | null,
): Promise<Array<Record<string, unknown>>> {
  const revRes = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT ON (rev.ro_id)
            rev.id AS ro_revision_id,
            rev.ro_id,
            rev.revision_number,
            rev.revision_type,
            rev.status AS rev_status,
            rev.parts_subtotal_cents,
            rev.labor_subtotal_cents,
            rev.sublet_subtotal_cents,
            rev.fees_subtotal_cents,
            rev.cores_subtotal_cents,
            rev.discount_cents,
            rev.tax_cents,
            rev.grand_total_cents,
            rev.created_at AS rev_created_at,
            ro.ro_number,
            ro.vehicle_id,
            ro.odometer_in,
            ro.customer_concern,
            ro.fleet_po_number,
            ro.promised_at,
            v.year,
            v.make,
            v.model,
            v.vin,
            v.license_plate
     FROM ro_revisions rev
     JOIN repair_orders ro ON ro.id = rev.ro_id
     JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE ro.shop_id = $1
       AND ro.customer_id = $2
       AND rev.status = 'SENT'
       AND ro.lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS', 'IN_BAY')
     ORDER BY rev.ro_id, rev.revision_number DESC, rev.created_at DESC`,
    [shopId, customerId],
  );

  if (revRes.rows.length === 0) return [];

  const roIds = revRes.rows.map((r) => String(r['ro_id']));
  const jobsRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM jobs
     WHERE shop_id = $1 AND ro_id = ANY($2::uuid[])
     ORDER BY sort_order ASC`,
    [shopId, roIds],
  );
  const linesRes = await client.query<DbLineItemRow>(
    `SELECT * FROM line_items
     WHERE shop_id = $1 AND ro_id = ANY($2::uuid[])
     ORDER BY sort_order ASC`,
    [shopId, roIds],
  );

  const pricingCtx = await loadShopPricingContext(client, shopId);

  const linesByJob = new Map<string, Array<Record<string, unknown>>>();
  for (const li of linesRes.rows) {
    const arr = linesByJob.get(li.job_id) ?? [];
    arr.push({
      id: li.id,
      line_type: li.line_type,
      part_condition: li.part_condition ?? 'NONE',
      description: li.description,
      sku: li.sku ?? null,
      brand: li.brand ?? null,
      qty: Number(li.qty),
      billed_hours: Number(li.billed_hours),
      unit_price_cents: safeNum(li.unit_price_cents),
      core_price_cents: safeNum(li.core_price_cents),
      discount_cents: safeNum(li.discount_cents),
      line_subtotal_cents: safeNum(li.line_subtotal_cents),
      is_taxable: Boolean(li.is_taxable),
      sort_order: Number(li.sort_order ?? 0),
    });
    linesByJob.set(li.job_id, arr);
  }

  const out: Array<Record<string, unknown>> = [];
  for (const rev of revRes.rows) {
    const roId = String(rev['ro_id']);
    const roJobRows = jobsRes.rows.filter((j) => String(j['ro_id']) === roId);
    const declinedIds = new Set(
      roJobRows.filter((j) => j['approval_status'] === 'DECLINED').map((j) => String(j['id'])),
    );
    const roJobs = roJobRows.map((j) => ({
      id: j['id'],
      option_group_id: j['option_group_id'] ?? null,
      option_tier: j['option_tier'] ?? 'SINGLE',
      title: j['title'],
      customer_description: j['customer_description'] ?? null,
      approval_status: j['approval_status'],
      sort_order: Number(j['sort_order'] ?? 0),
      line_items: linesByJob.get(String(j['id'])) ?? [],
    }));

    const roLines = linesRes.rows.filter((l) => l.ro_id === roId);
    let liveSummary = null;
    if (roLines.length > 0) {
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        customerId,
        String(rev['vehicle_id']),
      );
      liveSummary = computeRoFinancialSummary({
        lines: roLines,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents: 0n,
        hasActiveAuthorizedRevision: false,
        excludeDeclinedJobIds: declinedIds.size > 0 ? declinedIds : undefined,
      });
    }

    const grandTotalCents = BigInt(
      liveSummary ? liveSummary.grand_total_cents : safeNum(rev['grand_total_cents']),
    );
    const capCheck = evaluateFleetSpendingCap({
      roTotalCents: grandTotalCents,
      autoApproveCapCents:
        policy.auto_approve_cap_cents !== null ? BigInt(policy.auto_approve_cap_cents) : null,
      poRequired: policy.po_required,
      fleetPoNumber: rev['fleet_po_number'] ? String(rev['fleet_po_number']) : null,
      poRegexPattern: policy.po_regex_pattern,
      openArCents: openArCentsBig,
      creditLimitCents: creditLimitCentsBig,
    });

    out.push({
      ro_id: roId,
      ro_number: Number(rev['ro_number']),
      ro_revision_id: String(rev['ro_revision_id']),
      revision_number: Number(rev['revision_number']),
      revision_type: rev['revision_type'],
      status: rev['rev_status'],
      vehicle_id: String(rev['vehicle_id']),
      vehicle_label: formatVehicleLabel(rev),
      vin: rev['vin'] ? String(rev['vin']) : null,
      license_plate: rev['license_plate'] ? String(rev['license_plate']) : null,
      odometer_in:
        rev['odometer_in'] !== null && rev['odometer_in'] !== undefined
          ? Number(rev['odometer_in'])
          : null,
      customer_concern: rev['customer_concern'] ? String(rev['customer_concern']) : null,
      fleet_po_number: rev['fleet_po_number'] ? String(rev['fleet_po_number']) : null,
      promised_at: toIsoTimestampOrNull(rev['promised_at']),
      parts_subtotal_cents: liveSummary
        ? liveSummary.parts_subtotal_cents
        : safeNum(rev['parts_subtotal_cents']),
      labor_subtotal_cents: liveSummary
        ? liveSummary.labor_subtotal_cents
        : safeNum(rev['labor_subtotal_cents']),
      sublet_subtotal_cents: liveSummary
        ? liveSummary.sublet_subtotal_cents
        : safeNum(rev['sublet_subtotal_cents']),
      fees_subtotal_cents: liveSummary
        ? liveSummary.fees_subtotal_cents
        : safeNum(rev['fees_subtotal_cents']),
      cores_subtotal_cents: liveSummary
        ? liveSummary.cores_subtotal_cents
        : safeNum(rev['cores_subtotal_cents']),
      discount_cents: liveSummary
        ? liveSummary.discount_cents
        : safeNum(rev['discount_cents']),
      tax_cents: liveSummary ? liveSummary.tax_cents : safeNum(rev['tax_cents']),
      grand_total_cents: Number(grandTotalCents),
      within_auto_approve_cap: !capCheck.exceedsSpendingCap,
      over_cap_cents: Number(capCheck.overCapCents),
      exceeds_credit_limit: capCheck.exceedsCreditLimit,
      created_at: toIsoTimestamp(rev['rev_created_at']),
      jobs: roJobs,
    });
  }

  return out;
}

async function resolveFleetPortalToken(ctx: AppContext, rawToken: string) {
  const cleaned = rawToken.trim();
  if (!cleaned) {
    throw new ApiError(404, 'FLEET_PORTAL_TOKEN_INVALID', 'Fleet portal link is invalid');
  }
  const tokenHash = createHash('sha256').update(cleaned).digest();
  const res = await ctx.portalPool.query<{
    token_id: string;
    shop_id: string;
    customer_id: string;
    can_approve_estimates: boolean;
    can_view_statements: boolean;
    can_view_dot_compliance: boolean;
    expires_at: string | Date;
  }>('SELECT * FROM public.resolve_fleet_portal_token($1)', [tokenHash]);
  const resolved = res.rows[0];
  if (!resolved) {
    throw new ApiError(
      404,
      'FLEET_PORTAL_TOKEN_INVALID',
      'Fleet portal link is invalid, expired, or revoked',
    );
  }
  return {
    ...resolved,
    expires_at: toIsoTimestamp(resolved.expires_at),
  };
}

function buildDotComplianceSummary(
  shopName: string,
  customerRow: Record<string, unknown>,
  vehicles: FleetPortalVehicleDTO[],
): FleetDotComplianceSummaryDto {
  let compliantCount = 0;
  let expiringCount = 0;
  let expiredCount = 0;
  let notTrackedCount = 0;

  for (const v of vehicles) {
    if (v.dot_status === 'EXPIRED') expiredCount++;
    else if (v.dot_status === 'EXPIRING_30D') expiringCount++;
    else if (v.dot_status === 'COMPLIANT') compliantCount++;
    else notTrackedCount++;
  }

  return FleetDotComplianceSummaryDtoSchema.parse({
    shop_name: shopName,
    account_id: String(customerRow['id']),
    account_name: formatFleetDisplayName(customerRow),
    account_code: customerRow['account_code'] ? String(customerRow['account_code']) : null,
    generated_at: new Date().toISOString(),
    summary: {
      total_vehicles: vehicles.length,
      compliant_count: compliantCount,
      expiring_30d_count: expiringCount,
      expired_count: expiredCount,
      not_tracked_count: notTrackedCount,
    },
    vehicles: vehicles.map((v) => ({
      id: v.id,
      year: v.year,
      make: v.make,
      model: v.model,
      trim: v.trim,
      vin: v.vin,
      license_plate: v.license_plate,
      plate_state: v.plate_state,
      odometer_last: v.odometer_last,
      odometer_unit: v.odometer_unit,
      worst_pm_status: v.worst_pm_status,
      dot_status: v.dot_status,
      dot_annual_due_date: v.dot_annual_due_date,
      pm_rules: v.pm_rules.map((r) => ({
        id: r.id,
        pm_tier: r.pm_tier,
        title: r.title,
        interval_miles: r.interval_miles,
        interval_days: r.interval_days,
        last_service_odometer: r.last_service_odometer,
        last_service_date: r.last_service_date,
        next_due_mileage: r.next_due_mileage,
        next_due_date: r.next_due_date,
        pm_status: r.pm_status,
        miles_remaining: r.miles_remaining,
        days_remaining: r.days_remaining,
        dot_inspection_tracked: r.dot_inspection_tracked,
        dot_last_inspected_date: r.dot_last_inspected_date,
        dot_annual_due_date: r.dot_annual_due_date,
        dot_status: r.dot_status,
        dot_days_remaining: r.dot_days_remaining,
        dot_inspector_name: r.dot_inspector_name,
        dot_decal_number: r.dot_decal_number,
      })),
    })),
  });
}

async function loadFleetVehiclesWithPm(
  client: PoolClient,
  shopId: string,
  customerId: string,
  policy: PolicyEvaluationDefaults,
  asOfDate: string,
) {
  const vehRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM vehicles
     WHERE shop_id = $1 AND customer_id = $2
     ORDER BY year DESC NULLS LAST, make ASC NULLS LAST, model ASC NULLS LAST, created_at ASC`,
    [shopId, customerId],
  );
  const rulesRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM fleet_vehicle_pm_rules
     WHERE shop_id = $1 AND customer_id = $2 AND is_active = true
     ORDER BY next_due_date ASC NULLS LAST, next_due_mileage ASC NULLS LAST, created_at ASC`,
    [shopId, customerId],
  );
  const activeRoRes = await client.query<Record<string, unknown>>(
    `SELECT DISTINCT ON (vehicle_id)
            id, ro_number, lane_status, vehicle_id
     FROM repair_orders
     WHERE shop_id = $1
       AND customer_id = $2
       AND lane_status NOT IN ('INVOICED', 'CLOSED', 'VOIDED')
     ORDER BY vehicle_id, updated_at DESC`,
    [shopId, customerId],
  );
  const activeRoByVehicle = new Map<string, Record<string, unknown>>();
  for (const r of activeRoRes.rows) {
    activeRoByVehicle.set(String(r['vehicle_id']), r);
  }

  let overduePmCount = 0;
  let dueSoonPmCount = 0;
  let dotExpiredCount = 0;
  let dotExpiringCount = 0;

  const staffVehicles: Array<FleetPortalVehicleDTO & {
    active_ro: {
      id: string;
      ro_number: number;
      status: string;
      lane: string;
      lane_status: string;
      status_label: string;
    } | null;
  }> = [];

  for (const v of vehRes.rows) {
    const vehId = String(v['id']);
    const vehRules = rulesRes.rows.filter((r) => String(r['vehicle_id']) === vehId);
    const evalOut = evaluateVehiclePmRules(v, vehRules, policy, asOfDate);

    for (const rule of evalOut.pmRules) {
      if (rule.pm_status === 'OVERDUE') overduePmCount++;
      else if (rule.pm_status === 'DUE_SOON') dueSoonPmCount++;
    }
    if (evalOut.dotStatus === 'EXPIRED') dotExpiredCount++;
    else if (evalOut.dotStatus === 'EXPIRING_30D') dotExpiringCount++;

    const roRow = activeRoByVehicle.get(vehId);
    staffVehicles.push({
      id: vehId,
      year: v['year'] !== null && v['year'] !== undefined ? Number(v['year']) : null,
      make: v['make'] ? String(v['make']) : null,
      model: v['model'] ? String(v['model']) : null,
      trim: v['trim'] ? String(v['trim']) : null,
      vin: v['vin'] ? String(v['vin']) : null,
      license_plate: v['license_plate'] ? String(v['license_plate']) : null,
      plate_state: v['plate_state'] ? String(v['plate_state']) : null,
      odometer_last:
        v['odometer_last'] !== null && v['odometer_last'] !== undefined
          ? Number(v['odometer_last'])
          : null,
      odometer_unit: String(v['odometer_unit'] ?? 'MI'),
      worst_pm_status: evalOut.worstPmStatus,
      dot_status: evalOut.dotStatus,
      dot_annual_due_date: evalOut.dotAnnualDueDate,
      pm_rules: evalOut.pmRules,
      active_ro: roRow
        ? {
            id: String(roRow['id']),
            ro_number: Number(roRow['ro_number']),
            status: String(roRow['lane_status']),
            lane: String(roRow['lane_status']),
            lane_status: String(roRow['lane_status']),
            status_label: 'In Shop',
          }
        : null,
    });
  }

  const pmUrgencyRank = (s: FleetPmStatus): number =>
    s === 'OVERDUE' ? 0 : s === 'DUE_SOON' ? 1 : 2;
  const dotUrgencyRank = (s: FleetDotStatus): number =>
    s === 'EXPIRED' ? 0 : s === 'EXPIRING_30D' ? 1 : s === 'COMPLIANT' ? 2 : 3;

  staffVehicles.sort((a, b) => {
    const pmDiff = pmUrgencyRank(a.worst_pm_status) - pmUrgencyRank(b.worst_pm_status);
    if (pmDiff !== 0) return pmDiff;
    const dotDiff = dotUrgencyRank(a.dot_status) - dotUrgencyRank(b.dot_status);
    if (dotDiff !== 0) return dotDiff;
    if (a.active_ro && !b.active_ro) return -1;
    if (!a.active_ro && b.active_ro) return 1;
    return (a.make ?? '').localeCompare(b.make ?? '');
  });

  return {
    vehicles: staffVehicles,
    counts: {
      overduePmCount,
      dueSoonPmCount,
      dotExpiredCount,
      dotExpiringCount,
    },
  };
}

export function registerFleetPortalRoutes(app: FastifyInstance, ctx: AppContext): void {
  // --------------------------------------------------------------------------
  // 1. Staff Fleet Hub Endpoints (/v1/fleet/*)
  // --------------------------------------------------------------------------

  app.get('/v1/fleet/accounts', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers
         WHERE shop_id = $1 AND (is_fleet = true OR customer_type = 'FLEET')
         ORDER BY COALESCE(company_name, first_name || ' ' || last_name) ASC`,
        [session.shopId],
      );

      if (custRes.rows.length === 0) {
        return {
          accounts: [],
          summary: {
            fleet_account_count: 0,
            tracked_vehicle_count: 0,
            overdue_pm_count: 0,
            due_soon_pm_count: 0,
            dot_alert_count: 0,
            total_open_ar_cents: 0,
          },
        };
      }

      const custIds = custRes.rows.map((c) => String(c['id']));
      const policiesRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = ANY($2::uuid[])`,
        [session.shopId, custIds],
      );
      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM vehicles WHERE shop_id = $1 AND customer_id = ANY($2::uuid[])`,
        [session.shopId, custIds],
      );
      const rulesRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_vehicle_pm_rules
         WHERE shop_id = $1 AND customer_id = ANY($2::uuid[]) AND is_active = true`,
        [session.shopId, custIds],
      );
      const activeRoRes = await client.query<{ customer_id: string; cnt: string }>(
        `SELECT customer_id, count(*) AS cnt
         FROM repair_orders
         WHERE shop_id = $1 AND customer_id = ANY($2::uuid[])
           AND lane_status NOT IN ('INVOICED', 'CLOSED', 'VOIDED')
         GROUP BY customer_id`,
        [session.shopId, custIds],
      );
      const pendingRevRes = await client.query<{ customer_id: string; cnt: string }>(
        `SELECT ro.customer_id, count(DISTINCT rev.ro_id) AS cnt
         FROM ro_revisions rev
         JOIN repair_orders ro ON ro.id = rev.ro_id
         WHERE ro.shop_id = $1 AND ro.customer_id = ANY($2::uuid[])
           AND rev.status = 'SENT'
           AND ro.lane_status IN ('INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS', 'IN_BAY')
         GROUP BY ro.customer_id`,
        [session.shopId, custIds],
      );
      const arRes = await client.query<{ customer_id: string; total_ar: string }>(
        `SELECT ro.customer_id, COALESCE(SUM(i.balance_due_cents), 0) AS total_ar
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         WHERE i.shop_id = $1 AND ro.customer_id = ANY($2::uuid[])
           AND i.status IN ('OPEN', 'PARTIALLY_PAID')
           AND i.balance_due_cents > 0
         GROUP BY ro.customer_id`,
        [session.shopId, custIds],
      );
      const tokRes = await client.query<{ customer_id: string; cnt: string }>(
        `SELECT customer_id, count(*) AS cnt
         FROM fleet_portal_tokens
         WHERE shop_id = $1 AND customer_id = ANY($2::uuid[])
           AND revoked_at IS NULL AND expires_at > now()
         GROUP BY customer_id`,
        [session.shopId, custIds],
      );

      let totalTrackedVehicles = 0;
      let totalOverduePm = 0;
      let totalDueSoonPm = 0;
      let totalDotAlerts = 0;
      let totalOpenArCents = 0n;

      const accounts = custRes.rows.map((cust) => {
        const cid = String(cust['id']);
        const policyRow = policiesRes.rows.find((p) => String(p['customer_id']) === cid);
        const effPolicy = extractEffectivePolicy(policyRow);
        const custVehicles = vehRes.rows.filter((v) => String(v['customer_id']) === cid);
        const custRules = rulesRes.rows.filter((r) => String(r['customer_id']) === cid);

        let overduePm = 0;
        let dueSoonPm = 0;
        let dotAlertCount = 0;
        for (const v of custVehicles) {
          const vRules = custRules.filter((r) => String(r['vehicle_id']) === String(v['id']));
          const evalOut = evaluateVehiclePmRules(v, vRules, effPolicy, asOfDate);
          for (const rule of evalOut.pmRules) {
            if (rule.pm_status === 'OVERDUE') overduePm++;
            else if (rule.pm_status === 'DUE_SOON') dueSoonPm++;
          }
          if (evalOut.dotStatus === 'EXPIRED' || evalOut.dotStatus === 'EXPIRING_30D') {
            dotAlertCount++;
          }
        }

        const openArRaw = arRes.rows.find((r) => r.customer_id === cid)?.total_ar ?? '0';
        const openArBig = safeBig(openArRaw);
        const rawLimit = cust['credit_limit_cents'] ?? cust['fleet_credit_limit_cents'] ?? null;
        const limitBig = rawLimit !== null ? safeBig(rawLimit) : null;
        const util = computeFleetCreditUtilization({
          openArCents: openArBig,
          creditLimitCents: limitBig,
        });

        totalTrackedVehicles += custVehicles.length;
        totalOverduePm += overduePm;
        totalDueSoonPm += dueSoonPm;
        totalDotAlerts += dotAlertCount;
        totalOpenArCents += openArBig;

        return {
          id: cid,
          customer_id: cid,
          display_name: formatFleetDisplayName(cust),
          first_name: String(cust['first_name'] ?? ''),
          last_name: String(cust['last_name'] ?? ''),
          company_name: cust['company_name'] ? String(cust['company_name']) : null,
          account_code: cust['account_code'] ? String(cust['account_code']) : null,
          billing_email: cust['billing_email']
            ? String(cust['billing_email'])
            : cust['email']
              ? String(cust['email'])
              : null,
          net_terms_days: Number(cust['net_terms_days'] ?? cust['payment_terms_days'] ?? 30),
          credit_limit_cents: limitBig !== null ? Number(limitBig) : null,
          open_ar_cents: Number(openArBig),
          utilization_bps: util.utilizationBps,
          vehicle_count: custVehicles.length,
          active_ro_count: Number(activeRoRes.rows.find((r) => r.customer_id === cid)?.cnt ?? '0'),
          pending_approval_count: Number(
            pendingRevRes.rows.find((r) => r.customer_id === cid)?.cnt ?? '0',
          ),
          overdue_pm_count: overduePm,
          due_soon_pm_count: dueSoonPm,
          dot_alert_count: dotAlertCount,
          active_token_count: Number(tokRes.rows.find((r) => r.customer_id === cid)?.cnt ?? '0'),
          policy: policyRow ? mapPolicyRow(policyRow) : null,
        };
      });

      return {
        accounts,
        summary: {
          fleet_account_count: accounts.length,
          tracked_vehicle_count: totalTrackedVehicles,
          overdue_pm_count: totalOverduePm,
          due_soon_pm_count: totalDueSoonPm,
          dot_alert_count: totalDotAlerts,
          total_open_ar_cents: Number(totalOpenArCents),
        },
      };
    });

    return reply.send(data);
  });

  app.post('/v1/fleet/accounts/:customerId/enable', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_FLEET_MANAGER_ROLES]);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<Record<string, unknown>>(
        `UPDATE customers
         SET customer_type = 'FLEET',
             is_fleet = true,
             updated_at = now()
         WHERE id = $1 AND shop_id = $2
         RETURNING *`,
        [customerId, session.shopId],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `INSERT INTO fleet_account_policies (shop_id, customer_id)
         VALUES ($1, $2)
         ON CONFLICT (shop_id, customer_id) DO UPDATE SET updated_at = fleet_account_policies.updated_at
         RETURNING *`,
        [session.shopId, customerId],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'customer',
        entityId: customerId,
        action: 'ENABLE_FLEET_ACCOUNT',
        after: { is_fleet: true, customer_type: 'FLEET' },
        ipAddress: request.ip,
      });

      return {
        account: {
          ...customer,
          display_name: formatFleetDisplayName(customer),
          credit_limit_cents:
            customer['credit_limit_cents'] !== null && customer['credit_limit_cents'] !== undefined
              ? safeNum(customer['credit_limit_cents'])
              : null,
          fleet_credit_limit_cents: safeNum(customer['fleet_credit_limit_cents']),
        },
        policy: mapPolicyRow(policyRes.rows[0]!),
      };
    });

    ctx.events.publish(session.shopId, 'fleet.policy_updated', {
      customerId,
      action: 'ENABLE',
    });

    return reply.send(out);
  });

  app.get('/v1/fleet/accounts/:customerId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);
    const asOfDate = new Date().toISOString().slice(0, 10);
    const includeBilling = (STAFF_BILLING_ROLES as readonly string[]).includes(session.roleCode);

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers
         WHERE id = $1 AND shop_id = $2 AND (is_fleet = true OR customer_type = 'FLEET')`,
        [customerId, session.shopId],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Fleet customer account not found');
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [session.shopId, customerId],
      );
      const policyRow = policyRes.rows[0];
      const effPolicy = extractEffectivePolicy(policyRow);

      const vehOut = await loadFleetVehiclesWithPm(
        client,
        session.shopId,
        customerId,
        effPolicy,
        asOfDate,
      );
      const stmtOut = await buildFleetStatement(client, session.shopId, customer);
      const pendingApprovals = await loadPendingApprovalsForCustomer(
        client,
        session.shopId,
        customerId,
        effPolicy,
        stmtOut.openArCentsBig,
        stmtOut.creditLimitCentsBig,
      );

      const tokensRes = includeBilling
        ? await client.query<Record<string, unknown>>(
            `SELECT id, customer_id, label, recipient_name, recipient_email,
                    can_approve_estimates, can_view_statements, can_view_dot_compliance,
                    expires_at, revoked_at, last_viewed_at, created_at
             FROM fleet_portal_tokens
             WHERE shop_id = $1 AND customer_id = $2
             ORDER BY created_at DESC`,
            [session.shopId, customerId],
          )
        : { rows: [] as Array<Record<string, unknown>> };

      const poAuthRes = await client.query<Record<string, unknown>>(
        `SELECT fpa.*, ro.ro_number
         FROM fleet_po_authorizations fpa
         JOIN repair_orders ro ON ro.id = fpa.ro_id
         WHERE fpa.shop_id = $1 AND fpa.customer_id = $2
         ORDER BY fpa.authorized_at DESC
         LIMIT 50`,
        [session.shopId, customerId],
      );

      return {
        account: {
          id: String(customer['id']),
          display_name: formatFleetDisplayName(customer),
          first_name: String(customer['first_name'] ?? ''),
          last_name: String(customer['last_name'] ?? ''),
          company_name: customer['company_name'] ? String(customer['company_name']) : null,
          phone_e164: customer['phone_e164'] ? String(customer['phone_e164']) : null,
          email: customer['email'] ? String(customer['email']) : null,
          is_fleet: Boolean(customer['is_fleet']),
          customer_type: String(customer['customer_type']),
          account_code: customer['account_code'] ? String(customer['account_code']) : null,
          billing_email: customer['billing_email'] ? String(customer['billing_email']) : null,
          net_terms_days: Number(
            customer['net_terms_days'] ?? customer['payment_terms_days'] ?? 30,
          ),
          credit_limit_cents:
            stmtOut.creditLimitCentsBig !== null ? Number(stmtOut.creditLimitCentsBig) : null,
          open_ar_cents: Number(stmtOut.openArCentsBig),
          utilization_bps: stmtOut.utilizationBps,
        },
        policy: policyRow
          ? mapPolicyRow(policyRow)
          : {
              id: null,
              shop_id: session.shopId,
              customer_id: customerId,
              ...effPolicy,
              billing_cycle_day: 1,
              notes: null,
            },
        vehicles: vehOut.vehicles,
        tokens: tokensRes.rows.map(mapTokenMetaRow),
        po_authorizations: poAuthRes.rows.map((a) => ({
          id: String(a['id']),
          ro_id: String(a['ro_id']),
          ro_number: Number(a['ro_number']),
          ro_revision_id: String(a['ro_revision_id']),
          authorization_event_id: a['authorization_event_id']
            ? String(a['authorization_event_id'])
            : null,
          fleet_portal_token_id: a['fleet_portal_token_id']
            ? String(a['fleet_portal_token_id'])
            : null,
          fleet_po_number: a['fleet_po_number'] ? String(a['fleet_po_number']) : null,
          authorizer_name: String(a['authorizer_name']),
          authorizer_contact: String(a['authorizer_contact']),
          authorized_total_cents: safeNum(a['authorized_total_cents']),
          policy_cap_cents:
            a['policy_cap_cents'] !== null && a['policy_cap_cents'] !== undefined
              ? safeNum(a['policy_cap_cents'])
              : null,
          exceeded_auto_approve_cap: Boolean(a['exceeded_auto_approve_cap']),
          credit_limit_override: Boolean(a['credit_limit_override']),
          decision: a['decision'],
          notes: a['notes'] ? String(a['notes']) : null,
          authorized_at: toIsoTimestamp(a['authorized_at']),
        })),
        pending_approvals: pendingApprovals,
        statement: includeBilling ? stmtOut.statement : null,
      };
    });

    return reply.send(detail);
  });

  app.put('/v1/fleet/accounts/:customerId/policy', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_BILLING_ROLES]);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);
    const body = FleetPolicyUpsertBodySchema.parse(request.body ?? {});

    if (body.po_regex_pattern && body.po_regex_pattern.trim().length > 0) {
      try {
        new RegExp(body.po_regex_pattern.trim());
      } catch (err) {
        throw new ApiError(
          400,
          'INVALID_PO_REGEX',
          `Invalid PO regex pattern: ${(err as Error).message}`,
        );
      }
    }

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [customerId, session.shopId],
      );
      const cust = custRes.rows[0];
      if (!cust) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      await client.query(
        `UPDATE customers
         SET customer_type = 'FLEET',
             is_fleet = true,
             net_terms_days = COALESCE($1, net_terms_days),
             credit_limit_cents = CASE WHEN $2::boolean THEN $3 ELSE credit_limit_cents END,
             billing_email = CASE WHEN $4::boolean THEN $5 ELSE billing_email END,
             account_code = CASE WHEN $6::boolean THEN $7 ELSE account_code END,
             updated_at = now()
         WHERE id = $8`,
        [
          body.net_terms_days ?? null,
          body.credit_limit_cents !== undefined,
          body.credit_limit_cents ?? null,
          body.billing_email !== undefined,
          body.billing_email ?? null,
          body.account_code !== undefined,
          body.account_code ?? null,
          customerId,
        ],
      );

      const policyRes = await client.query<Record<string, unknown>>(
        `INSERT INTO fleet_account_policies (
           shop_id, customer_id, po_required, po_regex_pattern, auto_approve_cap_cents,
           require_dot_tracking, pm_due_soon_miles, pm_due_soon_days, dot_expiring_window_days,
           fleet_manager_name, fleet_manager_phone, fleet_manager_email, billing_cycle_day, notes
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13, $14
         )
         ON CONFLICT (shop_id, customer_id) DO UPDATE SET
           po_required = EXCLUDED.po_required,
           po_regex_pattern = EXCLUDED.po_regex_pattern,
           auto_approve_cap_cents = EXCLUDED.auto_approve_cap_cents,
           require_dot_tracking = EXCLUDED.require_dot_tracking,
           pm_due_soon_miles = EXCLUDED.pm_due_soon_miles,
           pm_due_soon_days = EXCLUDED.pm_due_soon_days,
           dot_expiring_window_days = EXCLUDED.dot_expiring_window_days,
           fleet_manager_name = EXCLUDED.fleet_manager_name,
           fleet_manager_phone = EXCLUDED.fleet_manager_phone,
           fleet_manager_email = EXCLUDED.fleet_manager_email,
           billing_cycle_day = EXCLUDED.billing_cycle_day,
           notes = EXCLUDED.notes,
           updated_at = now()
         RETURNING *`,
        [
          session.shopId,
          customerId,
          body.po_required,
          body.po_regex_pattern?.trim() || null,
          body.auto_approve_cap_cents ?? null,
          body.require_dot_tracking ?? false,
          body.pm_due_soon_miles ?? 500,
          body.pm_due_soon_days ?? 14,
          body.dot_expiring_window_days ?? 30,
          body.fleet_manager_name ?? null,
          body.fleet_manager_phone ?? null,
          body.fleet_manager_email ?? null,
          body.billing_cycle_day ?? 1,
          body.notes ?? null,
        ],
      );
      const policy = mapPolicyRow(policyRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_account_policy',
        entityId: policy.id,
        action: 'UPSERT_FLEET_POLICY',
        after: {
          customer_id: customerId,
          po_required: policy.po_required,
          po_regex_pattern: policy.po_regex_pattern,
          auto_approve_cap_cents: policy.auto_approve_cap_cents,
          net_terms_days: body.net_terms_days ?? null,
          credit_limit_cents: body.credit_limit_cents ?? null,
        },
        ipAddress: request.ip,
      });

      return policy;
    });

    ctx.events.publish(session.shopId, 'fleet.policy_updated', {
      customerId,
      policyId: updated.id,
    });

    return reply.send({ policy: updated });
  });

  app.get('/v1/fleet/accounts/:customerId/pm-rules', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<{ id: string }>(
        `SELECT id FROM customers WHERE id = $1 AND shop_id = $2`,
        [customerId, session.shopId],
      );
      if (!custRes.rows[0]) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [session.shopId, customerId],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);
      const vehOut = await loadFleetVehiclesWithPm(
        client,
        session.shopId,
        customerId,
        effPolicy,
        asOfDate,
      );
      return {
        customer_id: customerId,
        vehicles: vehOut.vehicles,
        pm_rules: vehOut.vehicles.flatMap((v) => v.pm_rules),
      };
    });

    return reply.send(out);
  });

  const createPmRuleHandler = async (
    request: import('fastify').FastifyRequest,
    reply: import('fastify').FastifyReply,
  ) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_FLEET_MANAGER_ROLES]);
    const params = z
      .object({
        customerId: UuidSchema.optional(),
        vehicleId: UuidSchema,
      })
      .parse(request.params);
    const body = CreateFleetPmRuleBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const created = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM vehicles WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [params.vehicleId, session.shopId],
      );
      const vehicle = vehRes.rows[0];
      if (!vehicle) {
        throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');
      }
      const customerId = String(vehicle['customer_id']);
      if (params.customerId && params.customerId !== customerId) {
        throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle does not belong to this fleet account');
      }

      const lastServiceOdo =
        body.last_service_odometer ??
        (vehicle['odometer_last'] !== null && vehicle['odometer_last'] !== undefined
          ? Number(vehicle['odometer_last'])
          : null);
      const lastServiceDate = body.last_service_date ?? asOfDate;
      const computedTargets = computeNextPmTargets({
        lastServiceOdometer: lastServiceOdo,
        lastServiceDate,
        intervalMiles: body.interval_miles ?? null,
        intervalDays: body.interval_days ?? null,
      });

      const nextDueMileage = body.next_due_mileage ?? computedTargets.nextDueMileage;
      const nextDueDate = body.next_due_date ?? computedTargets.nextDueDate;
      const dotAnnualDueDate =
        body.dot_annual_due_date ??
        (body.dot_inspection_tracked && body.dot_last_inspected_date
          ? addUtcDaysIso(body.dot_last_inspected_date, 365)
          : null);

      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO fleet_vehicle_pm_rules (
           shop_id, customer_id, vehicle_id, pm_tier, title, canned_job_id,
           interval_miles, interval_days, last_service_odometer, last_service_date,
           next_due_mileage, next_due_date, dot_inspection_tracked, dot_last_inspected_date,
           dot_annual_due_date, dot_inspector_name, dot_decal_number, notes
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12, $13, $14,
           $15, $16, $17, $18
         ) RETURNING *`,
        [
          session.shopId,
          customerId,
          params.vehicleId,
          body.pm_tier,
          body.title,
          body.canned_job_id ?? null,
          body.interval_miles ?? null,
          body.interval_days ?? null,
          lastServiceOdo,
          body.last_service_date ?? null,
          nextDueMileage,
          nextDueDate,
          body.dot_inspection_tracked ?? false,
          body.dot_last_inspected_date ?? null,
          dotAnnualDueDate,
          body.dot_inspector_name ?? null,
          body.dot_decal_number ?? null,
          body.notes ?? null,
        ],
      );
      const ruleRow = insRes.rows[0]!;

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [session.shopId, customerId],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);
      const evaluated = evaluateVehiclePmRules(vehicle, [ruleRow], effPolicy, asOfDate);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_vehicle_pm_rule',
        entityId: String(ruleRow['id']),
        action: 'CREATE_FLEET_PM_RULE',
        after: {
          customer_id: customerId,
          vehicle_id: params.vehicleId,
          pm_tier: body.pm_tier,
          title: body.title,
          next_due_mileage: nextDueMileage,
          next_due_date: nextDueDate,
        },
        ipAddress: request.ip,
      });

      return { customerId, pm_rule: evaluated.pmRules[0]! };
    });

    ctx.events.publish(session.shopId, 'fleet.pm_updated', {
      customerId: created.customerId,
      vehicleId: params.vehicleId,
      ruleId: created.pm_rule.id,
    });

    return reply.status(201).send({ pm_rule: created.pm_rule });
  };

  app.post('/v1/fleet/accounts/:customerId/vehicles/:vehicleId/pm-rules', createPmRuleHandler);
  app.post('/v1/fleet/vehicles/:vehicleId/pm-rules', createPmRuleHandler);

  app.patch('/v1/fleet/pm-rules/:ruleId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_FLEET_MANAGER_ROLES]);
    const { ruleId } = z.object({ ruleId: UuidSchema }).parse(request.params);
    const body = UpdateFleetPmRuleBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_vehicle_pm_rules WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [ruleId, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'PM_RULE_NOT_FOUND', 'Fleet PM rule not found');
      }

      const nextIntervalMiles =
        body.interval_miles !== undefined
          ? body.interval_miles
          : existing['interval_miles'] !== null
            ? Number(existing['interval_miles'])
            : null;
      const nextIntervalDays =
        body.interval_days !== undefined
          ? body.interval_days
          : existing['interval_days'] !== null
            ? Number(existing['interval_days'])
            : null;
      const nextDotTracked =
        body.dot_inspection_tracked !== undefined
          ? body.dot_inspection_tracked
          : Boolean(existing['dot_inspection_tracked']);

      if (nextIntervalMiles === null && nextIntervalDays === null && !nextDotTracked) {
        throw new ApiError(
          400,
          'PM_TRIGGER_REQUIRED',
          'At least one of interval_miles, interval_days, or dot_inspection_tracked=true is required',
        );
      }

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE fleet_vehicle_pm_rules
         SET pm_tier = COALESCE($1, pm_tier),
             title = COALESCE($2, title),
             canned_job_id = CASE WHEN $3::boolean THEN $4 ELSE canned_job_id END,
             interval_miles = CASE WHEN $5::boolean THEN $6 ELSE interval_miles END,
             interval_days = CASE WHEN $7::boolean THEN $8 ELSE interval_days END,
             last_service_odometer = CASE WHEN $9::boolean THEN $10 ELSE last_service_odometer END,
             last_service_date = CASE WHEN $11::boolean THEN $12 ELSE last_service_date END,
             next_due_mileage = CASE WHEN $13::boolean THEN $14 ELSE next_due_mileage END,
             next_due_date = CASE WHEN $15::boolean THEN $16 ELSE next_due_date END,
             dot_inspection_tracked = COALESCE($17, dot_inspection_tracked),
             dot_last_inspected_date = CASE WHEN $18::boolean THEN $19 ELSE dot_last_inspected_date END,
             dot_annual_due_date = CASE WHEN $20::boolean THEN $21 ELSE dot_annual_due_date END,
             dot_inspector_name = CASE WHEN $22::boolean THEN $23 ELSE dot_inspector_name END,
             dot_decal_number = CASE WHEN $24::boolean THEN $25 ELSE dot_decal_number END,
             is_active = COALESCE($26, is_active),
             notes = CASE WHEN $27::boolean THEN $28 ELSE notes END,
             updated_at = now()
         WHERE id = $29
         RETURNING *`,
        [
          body.pm_tier ?? null,
          body.title ?? null,
          body.canned_job_id !== undefined,
          body.canned_job_id ?? null,
          body.interval_miles !== undefined,
          body.interval_miles ?? null,
          body.interval_days !== undefined,
          body.interval_days ?? null,
          body.last_service_odometer !== undefined,
          body.last_service_odometer ?? null,
          body.last_service_date !== undefined,
          body.last_service_date ?? null,
          body.next_due_mileage !== undefined,
          body.next_due_mileage ?? null,
          body.next_due_date !== undefined,
          body.next_due_date ?? null,
          body.dot_inspection_tracked ?? null,
          body.dot_last_inspected_date !== undefined,
          body.dot_last_inspected_date ?? null,
          body.dot_annual_due_date !== undefined,
          body.dot_annual_due_date ?? null,
          body.dot_inspector_name !== undefined,
          body.dot_inspector_name ?? null,
          body.dot_decal_number !== undefined,
          body.dot_decal_number ?? null,
          body.is_active ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          ruleId,
        ],
      );
      const updatedRow = updRes.rows[0]!;

      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM vehicles WHERE id = $1`,
        [updatedRow['vehicle_id']],
      );
      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [session.shopId, updatedRow['customer_id']],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);
      const evaluated = evaluateVehiclePmRules(vehRes.rows[0]!, [updatedRow], effPolicy, asOfDate);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_vehicle_pm_rule',
        entityId: ruleId,
        action: 'UPDATE_FLEET_PM_RULE',
        after: { ...body },
        ipAddress: request.ip,
      });

      return {
        customerId: String(updatedRow['customer_id']),
        vehicleId: String(updatedRow['vehicle_id']),
        pm_rule: evaluated.pmRules[0]!,
      };
    });

    ctx.events.publish(session.shopId, 'fleet.pm_updated', {
      customerId: out.customerId,
      vehicleId: out.vehicleId,
      ruleId,
    });

    return reply.send({ pm_rule: out.pm_rule });
  });

  app.delete('/v1/fleet/pm-rules/:ruleId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_FLEET_MANAGER_ROLES]);
    const { ruleId } = z.object({ ruleId: UuidSchema }).parse(request.params);

    const deleted = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        customer_id: string;
        vehicle_id: string;
        title: string;
      }>(
        `DELETE FROM fleet_vehicle_pm_rules
         WHERE id = $1 AND shop_id = $2
         RETURNING id, customer_id, vehicle_id, title`,
        [ruleId, session.shopId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'PM_RULE_NOT_FOUND', 'Fleet PM rule not found');
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_vehicle_pm_rule',
        entityId: ruleId,
        action: 'DELETE_FLEET_PM_RULE',
        before: { title: row.title, vehicle_id: row.vehicle_id },
        ipAddress: request.ip,
      });
      return row;
    });

    ctx.events.publish(session.shopId, 'fleet.pm_updated', {
      customerId: deleted.customer_id,
      vehicleId: deleted.vehicle_id,
      ruleId: deleted.id,
      deleted: true,
    });

    return reply.send({ deleted: true, id: deleted.id });
  });

  app.post('/v1/fleet/pm-rules/:ruleId/mark-serviced', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_FLEET_MANAGER_ROLES]);
    const { ruleId } = z.object({ ruleId: UuidSchema }).parse(request.params);
    const body = MarkFleetPmServicedBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ruleRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_vehicle_pm_rules WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [ruleId, session.shopId],
      );
      const rule = ruleRes.rows[0];
      if (!rule) {
        throw new ApiError(404, 'PM_RULE_NOT_FOUND', 'Fleet PM rule not found');
      }

      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM vehicles WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [rule['vehicle_id'], session.shopId],
      );
      const vehicle = vehRes.rows[0];
      if (!vehicle) {
        throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');
      }

      const currentVehOdo =
        vehicle['odometer_last'] !== null && vehicle['odometer_last'] !== undefined
          ? Number(vehicle['odometer_last'])
          : null;
      const effectiveOdo = body.service_odometer ?? currentVehOdo;

      const intervalMiles =
        rule['interval_miles'] !== null && rule['interval_miles'] !== undefined
          ? Number(rule['interval_miles'])
          : null;
      const intervalDays =
        rule['interval_days'] !== null && rule['interval_days'] !== undefined
          ? Number(rule['interval_days'])
          : null;

      const nextTargets = computeNextPmTargets({
        lastServiceOdometer: effectiveOdo,
        lastServiceDate: body.service_date,
        intervalMiles,
        intervalDays,
      });

      const dotTracked = Boolean(rule['dot_inspection_tracked']);
      const nextDotLastDate = dotTracked
        ? body.service_date
        : toIsoDate(rule['dot_last_inspected_date']);
      const nextDotDueDate = dotTracked
        ? addUtcDaysIso(body.service_date, 365)
        : toIsoDate(rule['dot_annual_due_date']);

      const updRuleRes = await client.query<Record<string, unknown>>(
        `UPDATE fleet_vehicle_pm_rules
         SET last_service_odometer = $1,
             last_service_date = $2,
             next_due_mileage = $3,
             next_due_date = $4,
             last_service_ro_id = COALESCE($5, last_service_ro_id),
             dot_last_inspected_date = $6,
             dot_annual_due_date = $7,
             dot_inspector_name = COALESCE($8, dot_inspector_name),
             dot_decal_number = COALESCE($9, dot_decal_number),
             notes = COALESCE($10, notes),
             updated_at = now()
         WHERE id = $11
         RETURNING *`,
        [
          effectiveOdo,
          body.service_date,
          nextTargets.nextDueMileage,
          nextTargets.nextDueDate,
          body.ro_id ?? null,
          nextDotLastDate,
          nextDotDueDate,
          body.dot_inspector_name ?? null,
          body.dot_decal_number ?? null,
          body.notes ?? null,
          ruleId,
        ],
      );
      const updatedRuleRow = updRuleRes.rows[0]!;

      let finalVehRow = vehicle;
      if (body.service_odometer !== undefined && body.service_odometer !== null) {
        const vehUpd = await client.query<Record<string, unknown>>(
          `UPDATE vehicles
           SET odometer_last = GREATEST(COALESCE(odometer_last, 0), $1),
               version = version + 1,
               updated_at = now()
           WHERE id = $2
           RETURNING *`,
          [body.service_odometer, vehicle['id']],
        );
        finalVehRow = vehUpd.rows[0]!;
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [session.shopId, rule['customer_id']],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);
      const evaluated = evaluateVehiclePmRules(
        finalVehRow,
        [updatedRuleRow],
        effPolicy,
        asOfDate,
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_vehicle_pm_rule',
        entityId: ruleId,
        action: 'MARK_FLEET_PM_SERVICED',
        after: {
          service_date: body.service_date,
          service_odometer: body.service_odometer ?? null,
          next_due_mileage: nextTargets.nextDueMileage,
          next_due_date: nextTargets.nextDueDate,
          dot_annual_due_date: nextDotDueDate,
        },
        ipAddress: request.ip,
      });

      return {
        customerId: String(rule['customer_id']),
        vehicleId: String(rule['vehicle_id']),
        pm_rule: evaluated.pmRules[0]!,
        vehicle_odometer_last:
          finalVehRow['odometer_last'] !== null && finalVehRow['odometer_last'] !== undefined
            ? Number(finalVehRow['odometer_last'])
            : null,
      };
    });

    ctx.events.publish(session.shopId, 'fleet.pm_updated', {
      customerId: out.customerId,
      vehicleId: out.vehicleId,
      ruleId,
      action: 'MARK_SERVICED',
    });

    return reply.send({
      pm_rule: out.pm_rule,
      vehicle_odometer_last: out.vehicle_odometer_last,
    });
  });

  app.post('/v1/fleet/accounts/:customerId/portal-tokens', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_BILLING_ROLES]);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);
    const body = CreateFleetPortalTokenBodySchema.parse(request.body ?? {});

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest();
    const expiresAt = new Date(Date.now() + body.expires_in_days * 86_400_000).toISOString();

    const tokenMeta = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<{ id: string }>(
        `SELECT id FROM customers
         WHERE id = $1 AND shop_id = $2 AND (is_fleet = true OR customer_type = 'FLEET')`,
        [customerId, session.shopId],
      );
      if (!custRes.rows[0]) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Fleet customer account not found');
      }

      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO fleet_portal_tokens (
           shop_id, customer_id, token_hash, label, recipient_name, recipient_email,
           can_approve_estimates, can_view_statements, can_view_dot_compliance,
           created_by_user_id, expires_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9,
           $10, $11
         ) RETURNING id, customer_id, label, recipient_name, recipient_email,
                     can_approve_estimates, can_view_statements, can_view_dot_compliance,
                     expires_at, revoked_at, last_viewed_at, created_at`,
        [
          session.shopId,
          customerId,
          tokenHash,
          body.label,
          body.recipient_name ?? null,
          body.recipient_email ?? null,
          body.can_approve_estimates,
          body.can_view_statements,
          body.can_view_dot_compliance,
          session.userId,
          expiresAt,
        ],
      );
      const meta = mapTokenMetaRow(insRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_portal_token',
        entityId: meta.id,
        action: 'CREATE_FLEET_PORTAL_TOKEN',
        after: {
          customer_id: customerId,
          label: meta.label,
          can_approve_estimates: meta.can_approve_estimates,
          can_view_statements: meta.can_view_statements,
          can_view_dot_compliance: meta.can_view_dot_compliance,
          expires_at: meta.expires_at,
        },
        ipAddress: request.ip,
      });

      return meta;
    });

    const portalPath = `/fleet/${rawToken}`;
    const baseOrigin = ctx.config.appOrigin.replace(/\/+$/, '');
    return reply.status(201).send({
      token_meta: tokenMeta,
      portal_url: portalPath,
      portal_full_url: `${baseOrigin}${portalPath}`,
      raw_token: rawToken,
    });
  });

  const revokeTokenHandler = async (
    request: import('fastify').FastifyRequest,
    reply: import('fastify').FastifyReply,
  ) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_BILLING_ROLES]);
    const params = z
      .object({
        customerId: UuidSchema.optional(),
        tokenId: UuidSchema,
      })
      .parse(request.params);

    const tokenMeta = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE fleet_portal_tokens
         SET revoked_at = COALESCE(revoked_at, now()),
             revoked_by_user_id = COALESCE(revoked_by_user_id, $1)
         WHERE id = $2
           AND shop_id = $3
           AND ($4::uuid IS NULL OR customer_id = $4)
         RETURNING id, customer_id, label, recipient_name, recipient_email,
                   can_approve_estimates, can_view_statements, can_view_dot_compliance,
                   expires_at, revoked_at, last_viewed_at, created_at`,
        [session.userId, params.tokenId, session.shopId, params.customerId ?? null],
      );
      const row = updRes.rows[0];
      if (!row) {
        throw new ApiError(404, 'FLEET_TOKEN_NOT_FOUND', 'Fleet portal token not found');
      }

      const meta = mapTokenMetaRow(row);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'fleet_portal_token',
        entityId: meta.id,
        action: 'REVOKE_FLEET_PORTAL_TOKEN',
        after: { customer_id: meta.customer_id, revoked_at: meta.revoked_at },
        ipAddress: request.ip,
      });

      return meta;
    });

    return reply.send({ revoked: true, token_meta: tokenMeta });
  };

  app.delete('/v1/fleet/portal-tokens/:tokenId', revokeTokenHandler);
  app.post('/v1/fleet/accounts/:customerId/portal-tokens/:tokenId/revoke', revokeTokenHandler);

  const staffStatementHandler = async (
    request: import('fastify').FastifyRequest,
    reply: import('fastify').FastifyReply,
  ) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...STAFF_BILLING_ROLES]);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);
    const { format } = z
      .object({ format: z.enum(['json', 'csv']).optional().default('json') })
      .parse(request.query ?? {});

    const statement = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers WHERE id = $1 AND shop_id = $2`,
        [customerId, session.shopId],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }
      const stmtOut = await buildFleetStatement(client, session.shopId, customer);
      return stmtOut.statement;
    });

    if (format === 'csv') {
      const csv = buildStatementCsvBuffer(statement);
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="fleet-statement-${customerId}.csv"`)
        .send(csv);
    }

    return reply.send(statement);
  };

  app.get('/v1/fleet/accounts/:customerId/consolidated-statement', staffStatementHandler);
  app.get('/v1/fleet/accounts/:customerId/statement', staffStatementHandler);

  app.get('/v1/fleet/accounts/:customerId/dot-compliance', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { customerId } = z.object({ customerId: UuidSchema }).parse(request.params);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{ name: string }>('SELECT name FROM shops WHERE id = $1', [
        session.shopId,
      ]);
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers WHERE id = $1 AND shop_id = $2`,
        [customerId, session.shopId],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [session.shopId, customerId],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);
      const vehOut = await loadFleetVehiclesWithPm(
        client,
        session.shopId,
        customerId,
        effPolicy,
        asOfDate,
      );
      return buildDotComplianceSummary(
        shopRes.rows[0]?.name ?? 'Shop',
        customer,
        vehOut.vehicles.map(({ active_ro: _omit, ...veh }) => veh),
      );
    });

    return reply.send(summary);
  });

  // --------------------------------------------------------------------------
  // 2. Unauthenticated Fleet Manager Token Portal (/v1/public/fleet/:token*)
  // --------------------------------------------------------------------------

  app.get('/v1/public/fleet/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await resolveFleetPortalToken(ctx, token);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const snapshot = await runTenantTx(ctx, resolved.shop_id, 'fleet_portal_guest', async (client) => {
      await client.query(
        `UPDATE fleet_portal_tokens SET last_viewed_at = now() WHERE id = $1`,
        [resolved.token_id],
      );

      const shopRes = await client.query<Record<string, unknown>>(
        `SELECT name, phone, address, compliance_profile, state_reg_label, state_reg_number
         FROM shops WHERE id = $1`,
        [resolved.shop_id],
      );
      const shop = shopRes.rows[0];
      if (!shop) {
        throw new ApiError(404, 'SHOP_NOT_FOUND', 'Shop not found');
      }

      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers
         WHERE id = $1 AND shop_id = $2 AND (is_fleet = true OR customer_type = 'FLEET')`,
        [resolved.customer_id, resolved.shop_id],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Fleet customer not found');
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [resolved.shop_id, resolved.customer_id],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);

      const vehOut = await loadFleetVehiclesWithPm(
        client,
        resolved.shop_id,
        resolved.customer_id,
        effPolicy,
        asOfDate,
      );
      const stmtOut = await buildFleetStatement(client, resolved.shop_id, customer);
      const pendingApprovals = await loadPendingApprovalsForCustomer(
        client,
        resolved.shop_id,
        resolved.customer_id,
        effPolicy,
        stmtOut.openArCentsBig,
        stmtOut.creditLimitCentsBig,
      );

      const poAuthRes = await client.query<Record<string, unknown>>(
        `SELECT fpa.*, ro.ro_number
         FROM fleet_po_authorizations fpa
         JOIN repair_orders ro ON ro.id = fpa.ro_id
         WHERE fpa.shop_id = $1 AND fpa.customer_id = $2
         ORDER BY fpa.authorized_at DESC
         LIMIT 25`,
        [resolved.shop_id, resolved.customer_id],
      );

      const baseSnapshot = toFleetPortalSnapshotDTO({
        shop: {
          name: String(shop['name']),
          phone: shop['phone'] ? String(shop['phone']) : null,
          address: shop['address'] ? String(shop['address']) : null,
          compliance_profile: String(shop['compliance_profile']),
          state_reg_label: shop['state_reg_label'] ? String(shop['state_reg_label']) : null,
          state_reg_number: shop['state_reg_number'] ? String(shop['state_reg_number']) : null,
        },
        fleet_account: {
          id: String(customer['id']),
          display_name: formatFleetDisplayName(customer),
          company_name: customer['company_name'] ? String(customer['company_name']) : null,
          account_code: customer['account_code'] ? String(customer['account_code']) : null,
          billing_email: customer['billing_email'] ? String(customer['billing_email']) : null,
          net_terms_days: Number(
            customer['net_terms_days'] ?? customer['payment_terms_days'] ?? 30,
          ),
          credit_limit_cents:
            stmtOut.creditLimitCentsBig !== null ? Number(stmtOut.creditLimitCentsBig) : null,
          open_ar_cents: Number(stmtOut.openArCentsBig),
          utilization_bps: stmtOut.utilizationBps,
        },
        permissions: {
          can_approve_estimates: resolved.can_approve_estimates,
          can_view_statements: resolved.can_view_statements,
          can_view_dot_compliance: resolved.can_view_dot_compliance,
          expires_at: resolved.expires_at,
        },
        policy: { ...effPolicy },
        summary: {
          vehicle_count: vehOut.vehicles.length,
          pending_approval_count: pendingApprovals.length,
          overdue_pm_count: vehOut.counts.overduePmCount,
          due_soon_pm_count: vehOut.counts.dueSoonPmCount,
          dot_expired_count: vehOut.counts.dotExpiredCount,
          dot_expiring_30d_count: vehOut.counts.dotExpiringCount,
        },
        pending_approvals: pendingApprovals,
        vehicles: vehOut.vehicles.map(({ active_ro: _omit, ...veh }) => veh as unknown as Record<string, unknown>),
        statement: resolved.can_view_statements
          ? (stmtOut.statement as unknown as Record<string, unknown>)
          : null,
        po_authorizations: poAuthRes.rows.map((a) => ({
          id: String(a['id']),
          ro_id: String(a['ro_id']),
          ro_number: Number(a['ro_number']),
          fleet_po_number: a['fleet_po_number'] ? String(a['fleet_po_number']) : null,
          authorizer_name: String(a['authorizer_name']),
          authorized_total_cents: safeNum(a['authorized_total_cents']),
          decision: a['decision'],
          exceeded_auto_approve_cap: Boolean(a['exceeded_auto_approve_cap']),
          authorized_at: toIsoTimestamp(a['authorized_at']),
        })),
      });

      const activeRoMap = new Map(
        vehOut.vehicles.map((v) => [
          v.id,
          v.active_ro
            ? {
                id: v.active_ro.id,
                ro_number: v.active_ro.ro_number,
                lane_status: v.active_ro.lane,
                status_label: 'In Shop',
              }
            : null,
        ]),
      );

      return {
        ...baseSnapshot,
        vehicles: baseSnapshot.vehicles.map((v) => ({
          ...v,
          active_ro: activeRoMap.get(v.id) ?? null,
        })),
      };
    });

    return reply.send(FleetPortalSnapshotDTOSchema.parse(snapshot));
  });

  app.post('/v1/public/fleet/:token/approvals', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await resolveFleetPortalToken(ctx, token);
    if (!resolved.can_approve_estimates) {
      throw new ApiError(
        403,
        'PORTAL_PERMISSION_DENIED',
        'This fleet portal link does not allow estimate authorization',
      );
    }

    const body = FleetPortalApprovalBodySchema.parse(request.body ?? {});
    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) ||
      body.idempotency_key?.trim() ||
      `fleet_auth:${resolved.token_id}:${body.ro_revision_id}:${body.decision}`;

    const requestHash = sha256Json({
      ro_id: body.ro_id,
      ro_revision_id: body.ro_revision_id,
      decision: body.decision,
      fleet_po_number: body.fleet_po_number?.trim() || null,
      authorizer_name: body.authorizer_name,
      authorizer_contact: body.authorizer_contact,
      authorized_job_ids: body.authorized_job_ids ?? null,
      declined_job_ids: body.declined_job_ids ?? null,
      confirm_over_cap: body.confirm_over_cap,
    });

    const out = await runTenantTx(ctx, resolved.shop_id, 'fleet_portal_guest', async (client) => {
      // Lock repair_orders first and strictly scope to resolved.customer_id (Gate 1 #3)
      const roRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM repair_orders WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [body.ro_id, resolved.shop_id],
      );
      const ro = roRes.rows[0];
      if (!ro || String(ro['customer_id']) !== resolved.customer_id) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found for this fleet account');
      }

      const revRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM ro_revisions WHERE id = $1 AND ro_id = $2 FOR UPDATE`,
        [body.ro_revision_id, ro['id']],
      );
      const rev = revRes.rows[0];
      if (!rev) {
        throw new ApiError(404, 'REVISION_NOT_FOUND', 'Repair order revision not found');
      }

      // Check idempotency key after locking RO & revision
      const existingIdem = await client.query<{
        request_hash: string;
        response_jsonb: Record<string, unknown>;
      }>(
        `SELECT request_hash, response_jsonb
         FROM idempotency_keys
         WHERE shop_id = $1 AND scope = 'FLEET_PORTAL_AUTH' AND idempotency_key = $2`,
        [resolved.shop_id, idempotencyKey],
      );
      if (existingIdem.rows[0]) {
        if (existingIdem.rows[0].request_hash !== requestHash) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different approval payload',
          );
        }
        return {
          payload: existingIdem.rows[0].response_jsonb,
          replayed: true,
          laneChanged: false,
        };
      }

      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers WHERE id = $1 AND shop_id = $2`,
        [resolved.customer_id, resolved.shop_id],
      );
      const customer = custRes.rows[0]!;
      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [resolved.shop_id, resolved.customer_id],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);

      const revStatus = String(rev['status']) as 'DRAFT' | 'SENT' | 'AUTHORIZED' | 'DECLINED' | 'SUPERSEDED';
      const targetRevStatus = body.decision === 'APPROVED' ? 'AUTHORIZED' : 'DECLINED';
      assertTransitionRoRevision(revStatus, targetRevStatus);

      const jobsRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM jobs WHERE ro_id = $1 ORDER BY sort_order ASC`,
        [ro['id']],
      );

      if (body.decision === 'DECLINED') {
        const stockTransitionDeltas: RoStockReservationDelta[] = [];
        for (const job of jobsRes.rows) {
          const jobId = String(job['id']);
          const wasActive =
            job['approval_status'] !== 'DECLINED' && job['approval_status'] !== 'DEFERRED';
          await client.query(
            `UPDATE jobs
             SET approval_status = 'DECLINED', version = version + 1, updated_at = now()
             WHERE id = $1`,
            [jobId],
          );
          if (wasActive) {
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
              stockTransitionDeltas.push({
                inventoryItemId: li.inventory_item_id,
                reserveDeltaMicro: -qMicro,
                roId: String(ro['id']),
                roLineItemId: li.id,
                reason: 'Fleet manager declined estimate via Fleet Portal',
              });
            }
          }
        }
        if (stockTransitionDeltas.length > 0) {
          await reconcileRoPartStock({
            client,
            shopId: resolved.shop_id,
            userId: null,
            deltas: stockTransitionDeltas,
          });
        }

        await client.query(`UPDATE ro_revisions SET status = 'DECLINED' WHERE id = $1`, [rev['id']]);

        const poAuthIns = await client.query<Record<string, unknown>>(
          `INSERT INTO fleet_po_authorizations (
             shop_id, customer_id, ro_id, ro_revision_id, authorization_event_id,
             fleet_portal_token_id, fleet_po_number, authorizer_name, authorizer_contact,
             authorized_total_cents, policy_cap_cents, exceeded_auto_approve_cap,
             credit_limit_override, decision, notes, ip_address, user_agent
           ) VALUES (
             $1, $2, $3, $4, NULL,
             $5, $6, $7, $8,
             $9, $10, false,
             false, 'DECLINED', $11, $12, $13
           ) RETURNING *`,
          [
            resolved.shop_id,
            resolved.customer_id,
            ro['id'],
            rev['id'],
            resolved.token_id,
            body.fleet_po_number?.trim() || null,
            body.authorizer_name,
            body.authorizer_contact,
            safeNum(rev['grand_total_cents']),
            effPolicy.auto_approve_cap_cents,
            body.notes ?? null,
            request.ip,
            request.headers['user-agent'] ?? null,
          ],
        );

        await appendAuditLog(client, {
          shopId: resolved.shop_id,
          actorUserId: null,
          actorRole: 'FLEET_PORTAL_MANAGER',
          entityType: 'ro_revision',
          entityId: String(rev['id']),
          action: 'FLEET_PORTAL_DECLINE',
          after: {
            ro_id: ro['id'],
            authorizer_name: body.authorizer_name,
            decision: 'DECLINED',
          },
          ipAddress: request.ip,
        });

        const declinePayload = {
          authorized: false,
          decision: 'DECLINED' as const,
          ro_id: String(ro['id']),
          ro_revision_id: String(rev['id']),
          lane_status: String(ro['lane_status']),
          fleet_po_authorization: {
            ...poAuthIns.rows[0]!,
            authorized_total_cents: safeNum(poAuthIns.rows[0]!['authorized_total_cents']),
            policy_cap_cents:
              poAuthIns.rows[0]!['policy_cap_cents'] !== null
                ? safeNum(poAuthIns.rows[0]!['policy_cap_cents'])
                : null,
          },
        };

        await client.query(
          `INSERT INTO idempotency_keys (
             shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
           ) VALUES ($1, 'FLEET_PORTAL_AUTH', $2, $3, 200, $4::jsonb)
           ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING`,
          [resolved.shop_id, idempotencyKey, requestHash, JSON.stringify(declinePayload)],
        );

        return { payload: declinePayload, replayed: false, laneChanged: false };
      }

      // Decision === 'APPROVED'
      const authSet = body.authorized_job_ids ? new Set(body.authorized_job_ids) : null;
      const declineSet = new Set(body.declined_job_ids ?? []);
      const declinedIds = new Set<string>();
      for (const job of jobsRes.rows) {
        const jobId = String(job['id']);
        if (declineSet.has(jobId) || (authSet && !authSet.has(jobId))) {
          declinedIds.add(jobId);
        }
      }

      const linesRes = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [ro['id']],
      );
      const pricingCtx = await loadShopPricingContext(client, resolved.shop_id);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        String(ro['customer_id']),
        String(ro['vehicle_id']),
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

      const stmtOut = await buildFleetStatement(client, resolved.shop_id, customer);
      const capCheck = evaluateFleetSpendingCap({
        roTotalCents: authorizedTotalCents,
        autoApproveCapCents:
          effPolicy.auto_approve_cap_cents !== null ? BigInt(effPolicy.auto_approve_cap_cents) : null,
        poRequired: effPolicy.po_required,
        fleetPoNumber: body.fleet_po_number ?? (ro['fleet_po_number'] ? String(ro['fleet_po_number']) : null),
        poRegexPattern: effPolicy.po_regex_pattern,
        openArCents: stmtOut.openArCentsBig,
        creditLimitCents: stmtOut.creditLimitCentsBig,
      });

      if (effPolicy.po_required && !capCheck.poPresent) {
        throw new ApiError(
          422,
          'FLEET_PO_REQUIRED',
          'A valid purchase order (PO #) is required by this fleet account policy',
        );
      }
      if (capCheck.poPresent && !capCheck.poPatternValid) {
        const example = formatPoPatternExample(effPolicy.po_regex_pattern, 'PO-2026-01').replace(
          /^e\.g\.,\s*/i,
          '',
        );
        throw new ApiError(
          422,
          'INVALID_FLEET_PO_FORMAT',
          `PO # "${capCheck.trimmedPoNumber}" does not match the required format (must look like ${example})`,
        );
      }
      if (capCheck.exceedsSpendingCap && !body.confirm_over_cap) {
        throw new ApiError(
          422,
          'FLEET_CAP_EXCEEDED',
          `Estimate total exceeds per-RO auto-approve cap`,
          {
            cap_cents: effPolicy.auto_approve_cap_cents,
            ro_total_cents: Number(authorizedTotalCents),
            over_cap_cents: Number(capCheck.overCapCents),
          },
        );
      }
      if (capCheck.exceedsCreditLimit && !body.confirm_over_cap) {
        throw new ApiError(
          422,
          'FLEET_CREDIT_LIMIT_EXCEEDED',
          `Projected AR balance exceeds account credit limit`,
          {
            credit_limit_cents: stmtOut.creditLimitCentsBig ? Number(stmtOut.creditLimitCentsBig) : null,
            open_ar_cents: Number(stmtOut.openArCentsBig),
            ro_total_cents: Number(authorizedTotalCents),
            projected_ar_cents: Number(capCheck.projectedArCents),
          },
        );
      }

      // Supersede any older AUTHORIZED revision
      const priorAuthRevs = await client.query<{ id: string; grand_total_cents: string }>(
        `SELECT id, grand_total_cents FROM ro_revisions
         WHERE ro_id = $1 AND status = 'AUTHORIZED' AND id <> $2`,
        [ro['id'], rev['id']],
      );
      let previousTotalCents = 0n;
      for (const prev of priorAuthRevs.rows) {
        previousTotalCents = safeBig(prev.grand_total_cents);
        assertTransitionRoRevision('AUTHORIZED', 'SUPERSEDED');
        await client.query(`UPDATE ro_revisions SET status = 'SUPERSEDED' WHERE id = $1`, [prev.id]);
      }

      const stockTransitionDeltas: RoStockReservationDelta[] = [];
      for (const job of jobsRes.rows) {
        const jobId = String(job['id']);
        const wasActive =
          job['approval_status'] !== 'DECLINED' && job['approval_status'] !== 'DEFERRED';
        const nextApproval = declinedIds.has(jobId) ? 'DECLINED' : 'AUTHORIZED';
        const nextActive = nextApproval !== 'DECLINED';

        await client.query(
          `UPDATE jobs
           SET approval_status = $1,
               authorized_revision_id = CASE WHEN $1 = 'AUTHORIZED' THEN $2 ELSE authorized_revision_id END,
               version = version + 1,
               updated_at = now()
           WHERE id = $3`,
          [nextApproval, rev['id'], jobId],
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
            stockTransitionDeltas.push({
              inventoryItemId: li.inventory_item_id,
              reserveDeltaMicro: nextActive ? qMicro : -qMicro,
              roId: String(ro['id']),
              roLineItemId: li.id,
              reason: nextActive
                ? 'Fleet portal approved previously declined job'
                : 'Fleet portal declined job',
            });
          }
        }
      }

      if (stockTransitionDeltas.length > 0) {
        await reconcileRoPartStock({
          client,
          shopId: resolved.shop_id,
          userId: null,
          deltas: stockTransitionDeltas,
        });
      }

      await client.query(`UPDATE ro_revisions SET status = 'AUTHORIZED' WHERE id = $1`, [rev['id']]);

      const oldPartsAckBool =
        typeof body.old_parts_return_ack === 'boolean'
          ? body.old_parts_return_ack
          : body.old_parts_return_ack === 'RETURN_REQUESTED';

      const deltaCents = authorizedTotalCents - previousTotalCents;
      const poSigLabel = capCheck.trimmedPoNumber ? `FLEET_PO:${capCheck.trimmedPoNumber}` : 'FLEET_PO';

      const authInsert = await client.query<Record<string, unknown>>(
        `INSERT INTO authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           ip_address, user_agent, signature_svg_or_s3_key, old_parts_return_ack,
           delta_cents, authorized_total_cents, recorded_by_user_id
         ) VALUES ($1, $2, $3, 'FLEET_PO', $4, $5, $6, $7, $8, $9, $10, $11, NULL)
         RETURNING *`,
        [
          resolved.shop_id,
          ro['id'],
          rev['id'],
          body.authorizer_name,
          body.authorizer_contact,
          request.ip,
          request.headers['user-agent'] ?? null,
          poSigLabel,
          oldPartsAckBool,
          deltaCents.toString(),
          authorizedTotalCents.toString(),
        ],
      );
      const authEvent = authInsert.rows[0]!;

      const poAuthIns = await client.query<Record<string, unknown>>(
        `INSERT INTO fleet_po_authorizations (
           shop_id, customer_id, ro_id, ro_revision_id, authorization_event_id,
           fleet_portal_token_id, fleet_po_number, authorizer_name, authorizer_contact,
           authorized_total_cents, policy_cap_cents, exceeded_auto_approve_cap,
           credit_limit_override, decision, notes, ip_address, user_agent
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12,
           $13, 'APPROVED', $14, $15, $16
         ) RETURNING *`,
        [
          resolved.shop_id,
          resolved.customer_id,
          ro['id'],
          rev['id'],
          authEvent['id'],
          resolved.token_id,
          capCheck.trimmedPoNumber,
          body.authorizer_name,
          body.authorizer_contact,
          authorizedTotalCents.toString(),
          effPolicy.auto_approve_cap_cents !== null
            ? String(effPolicy.auto_approve_cap_cents)
            : null,
          capCheck.exceedsSpendingCap,
          capCheck.exceedsCreditLimit,
          body.notes ?? null,
          request.ip,
          request.headers['user-agent'] ?? null,
        ],
      );

      const openPoRes = await client.query<{ cnt: string }>(
        `SELECT count(*) AS cnt FROM purchase_orders
         WHERE ro_id = $1 AND status NOT IN ('RECEIVED', 'BILLED', 'CANCELLED')`,
        [ro['id']],
      );
      const targetLane = Number(openPoRes.rows[0]?.cnt ?? '0') > 0 ? 'WAITING_PARTS' : 'IN_BAY';

      const currentLane = String(ro['lane_status']) as Parameters<
        typeof assertTransitionRepairOrder
      >[0];
      let nextLane = currentLane;
      if (currentLane === 'AWAITING_AUTH' || currentLane === 'WAITING_PARTS') {
        if (currentLane !== targetLane) {
          assertTransitionRepairOrder(currentLane, targetLane);
          nextLane = targetLane;
        }
      } else if (currentLane === 'INTAKE' || currentLane === 'INSPECTION') {
        assertTransitionRepairOrder(currentLane, 'AWAITING_AUTH');
        assertTransitionRepairOrder('AWAITING_AUTH', targetLane);
        nextLane = targetLane;
      }

      const nextOldPartsPref =
        body.old_parts_return_pref ??
        (typeof body.old_parts_return_ack === 'string'
          ? body.old_parts_return_ack
          : oldPartsAckBool
            ? 'RETURN_REQUESTED'
            : String(ro['old_parts_return_pref']));

      await client.query(
        `UPDATE repair_orders
         SET active_authorized_revision_id = $1,
             promised_ceiling_cents = $2,
             lane_status = $3,
             fleet_po_number = COALESCE($4, fleet_po_number),
             old_parts_return_pref = $5,
             locked_financial_version = locked_financial_version + 1,
             version = version + 1,
             updated_at = now()
         WHERE id = $6`,
        [
          rev['id'],
          authorizedTotalCents.toString(),
          nextLane,
          capCheck.trimmedPoNumber,
          nextOldPartsPref,
          ro['id'],
        ],
      );

      await appendAuditLog(client, {
        shopId: resolved.shop_id,
        actorUserId: null,
        actorRole: 'FLEET_PORTAL_MANAGER',
        entityType: 'ro_revision',
        entityId: String(rev['id']),
        action: 'FLEET_PORTAL_AUTHORIZE',
        after: {
          ro_id: ro['id'],
          fleet_po_number: capCheck.trimmedPoNumber,
          authorizer_name: body.authorizer_name,
          authorized_total_cents: Number(authorizedTotalCents),
          exceeded_auto_approve_cap: capCheck.exceedsSpendingCap,
          lane_status: nextLane,
        },
        ipAddress: request.ip,
      });

      const approvePayload = {
        authorized: true,
        decision: 'APPROVED' as const,
        ro_id: String(ro['id']),
        ro_revision_id: String(rev['id']),
        fleet_po_number: capCheck.trimmedPoNumber,
        lane_status: nextLane,
        authorized_total_cents: Number(authorizedTotalCents),
        authorization_event: {
          ...authEvent,
          delta_cents: safeNum(authEvent['delta_cents']),
          authorized_total_cents: safeNum(authEvent['authorized_total_cents']),
        },
        fleet_po_authorization: {
          ...poAuthIns.rows[0]!,
          authorized_total_cents: safeNum(poAuthIns.rows[0]!['authorized_total_cents']),
          policy_cap_cents:
            poAuthIns.rows[0]!['policy_cap_cents'] !== null
              ? safeNum(poAuthIns.rows[0]!['policy_cap_cents'])
              : null,
        },
      };

      await client.query(
        `INSERT INTO idempotency_keys (
           shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
         ) VALUES ($1, 'FLEET_PORTAL_AUTH', $2, $3, 200, $4::jsonb)
         ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING`,
        [resolved.shop_id, idempotencyKey, requestHash, JSON.stringify(approvePayload)],
      );

      return {
        payload: approvePayload,
        replayed: false,
        laneChanged: nextLane !== currentLane,
      };
    });

    if (!out.replayed) {
      ctx.events.publish(resolved.shop_id, 'portal.customer_authorized', {
        roId: body.ro_id,
        revisionId: body.ro_revision_id,
        channel: 'FLEET_PO',
      });
      ctx.events.publish(resolved.shop_id, 'fleet.po_authorized', {
        customerId: resolved.customer_id,
        roId: body.ro_id,
        revisionId: body.ro_revision_id,
        decision: body.decision,
      });
      if (out.laneChanged) {
        ctx.events.publish(resolved.shop_id, 'ro.lane_changed', {
          roId: body.ro_id,
          laneStatus: out.payload['lane_status'],
        });
      }
    }

    return reply.send({ ...out.payload, idempotent_replay: out.replayed });
  });

  app.get('/v1/public/fleet/:token/statement.csv', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await resolveFleetPortalToken(ctx, token);
    if (!resolved.can_view_statements) {
      throw new ApiError(
        403,
        'PORTAL_PERMISSION_DENIED',
        'This fleet portal link does not permit statement downloads',
      );
    }

    const csv = await runTenantTx(ctx, resolved.shop_id, 'fleet_portal_guest', async (client) => {
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers WHERE id = $1 AND shop_id = $2`,
        [resolved.customer_id, resolved.shop_id],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Fleet customer not found');
      }
      const stmtOut = await buildFleetStatement(client, resolved.shop_id, customer);
      return buildStatementCsvBuffer(stmtOut.statement);
    });

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="fleet-statement.csv"`)
      .send(csv);
  });

  app.get('/v1/public/fleet/:token/dot-compliance', async (request, reply) => {
    const { token } = request.params as { token: string };
    const resolved = await resolveFleetPortalToken(ctx, token);
    if (!resolved.can_view_dot_compliance) {
      throw new ApiError(
        403,
        'PORTAL_PERMISSION_DENIED',
        'This fleet portal link does not permit viewing DOT compliance records',
      );
    }
    const asOfDate = new Date().toISOString().slice(0, 10);

    const summary = await runTenantTx(ctx, resolved.shop_id, 'fleet_portal_guest', async (client) => {
      const shopRes = await client.query<{ name: string }>('SELECT name FROM shops WHERE id = $1', [
        resolved.shop_id,
      ]);
      const custRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM customers WHERE id = $1 AND shop_id = $2`,
        [resolved.customer_id, resolved.shop_id],
      );
      const customer = custRes.rows[0];
      if (!customer) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Fleet customer not found');
      }

      const policyRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM fleet_account_policies WHERE shop_id = $1 AND customer_id = $2`,
        [resolved.shop_id, resolved.customer_id],
      );
      const effPolicy = extractEffectivePolicy(policyRes.rows[0]);
      const vehOut = await loadFleetVehiclesWithPm(
        client,
        resolved.shop_id,
        resolved.customer_id,
        effPolicy,
        asOfDate,
      );
      return buildDotComplianceSummary(
        shopRes.rows[0]?.name ?? 'Shop',
        customer,
        vehOut.vehicles.map(({ active_ro: _omit, ...veh }) => veh),
      );
    });

    return reply.send(summary);
  });

  app.get('/v1/public/fleet/:token/invoices/:invoiceId', async (request, reply) => {
    const { token, invoiceId: rawInvoiceId } = request.params as {
      token: string;
      invoiceId: string;
    };
    const invoiceId = UuidSchema.parse(rawInvoiceId);
    const resolved = await resolveFleetPortalToken(ctx, token);
    if (!resolved.can_view_statements) {
      throw new ApiError(
        403,
        'PORTAL_PERMISSION_DENIED',
        'This fleet portal link does not permit viewing itemized invoices',
      );
    }

    const detail = await runTenantTx(ctx, resolved.shop_id, 'fleet_portal_guest', async (client) => {
      const invRes = await client.query<Record<string, unknown>>(
        `SELECT i.id AS invoice_id, i.invoice_number, i.ro_id, i.finalized_at, i.ar_due_date,
                i.status, i.parts_subtotal_cents, i.labor_subtotal_cents,
                i.sublet_subtotal_cents, i.fees_subtotal_cents, i.cores_subtotal_cents,
                i.discount_cents, i.tax_cents, i.grand_total_cents,
                i.amount_paid_cents, i.balance_due_cents,
                ro.ro_number, ro.fleet_po_number, ro.customer_concern,
                ro.odometer_in, ro.odometer_out,
                v.id AS vehicle_id, v.year, v.make, v.model, v.vin, v.license_plate
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id AND ro.shop_id = i.shop_id
         LEFT JOIN vehicles v ON v.id = ro.vehicle_id
         WHERE i.id = $1
           AND i.shop_id = $2
           AND ro.customer_id = $3
           AND i.status <> 'VOIDED'
         LIMIT 1`,
        [invoiceId, resolved.shop_id, resolved.customer_id],
      );
      const row = invRes.rows[0];
      if (!row) {
        throw new ApiError(404, 'INVOICE_NOT_FOUND', 'Fleet invoice not found');
      }

      const linesRes = await client.query<Record<string, unknown>>(
        `SELECT li.id, li.line_type, li.part_condition, li.description, li.sku, li.brand,
                li.qty, li.billed_hours, li.unit_price_cents, li.core_price_cents,
                li.discount_cents, li.line_subtotal_cents, li.is_taxable, li.sort_order
         FROM line_items li
         JOIN jobs j ON j.id = li.job_id AND j.shop_id = li.shop_id
         WHERE li.ro_id = $1
           AND li.shop_id = $2
           AND j.approval_status <> 'DECLINED'
         ORDER BY li.sort_order ASC, li.created_at ASC`,
        [row['ro_id'], resolved.shop_id],
      );

      const paymentsRes = await client.query<Record<string, unknown>>(
        `SELECT id AS payment_id, invoice_id, amount_cents, tender_type,
                auth_code, provider_payment_id, settled_at, created_at
         FROM payments
         WHERE invoice_id = $1 AND shop_id = $2 AND status = 'SETTLED'
         ORDER BY COALESCE(settled_at, created_at) DESC`,
        [invoiceId, resolved.shop_id],
      );

      const dueAnchorMs = row['ar_due_date']
        ? Date.parse(String(row['ar_due_date']))
        : row['finalized_at']
          ? Date.parse(String(row['finalized_at']))
          : Date.now();
      const daysPastDue = Math.max(0, Math.floor((Date.now() - dueAnchorMs) / 86_400_000));
      const vehicleLabel =
        [row['year'], row['make'], row['model']].filter(Boolean).join(' ').trim() || null;

      return FleetPortalInvoiceDetailDtoSchema.parse({
        invoice: {
          invoice_id: String(row['invoice_id']),
          invoice_number: Number(row['invoice_number']),
          ro_id: String(row['ro_id']),
          ro_number: Number(row['ro_number']),
          fleet_po_number: row['fleet_po_number'] ? String(row['fleet_po_number']) : null,
          vehicle_label: vehicleLabel,
          vin: row['vin'] ? String(row['vin']) : null,
          license_plate: row['license_plate'] ? String(row['license_plate']) : null,
          finalized_at: row['finalized_at'] ? toIsoTimestamp(row['finalized_at']) : null,
          ar_due_date: row['ar_due_date']
            ? String(
                row['ar_due_date'] instanceof Date
                  ? row['ar_due_date'].toISOString().slice(0, 10)
                  : row['ar_due_date'],
              ).slice(0, 10)
            : null,
          days_past_due: daysPastDue,
          status: String(row['status']),
          parts_subtotal_cents: safeNum(row['parts_subtotal_cents']),
          labor_subtotal_cents: safeNum(row['labor_subtotal_cents']),
          sublet_subtotal_cents: safeNum(row['sublet_subtotal_cents']),
          fees_subtotal_cents: safeNum(row['fees_subtotal_cents']),
          cores_subtotal_cents: safeNum(row['cores_subtotal_cents']),
          discount_cents: safeNum(row['discount_cents']),
          tax_cents: safeNum(row['tax_cents']),
          grand_total_cents: safeNum(row['grand_total_cents']),
          amount_paid_cents: safeNum(row['amount_paid_cents']),
          balance_due_cents: safeNum(row['balance_due_cents']),
        },
        ro: {
          id: String(row['ro_id']),
          ro_number: Number(row['ro_number']),
          fleet_po_number: row['fleet_po_number'] ? String(row['fleet_po_number']) : null,
          customer_concern: row['customer_concern'] ? String(row['customer_concern']) : null,
          odometer_in:
            row['odometer_in'] !== null && row['odometer_in'] !== undefined
              ? Number(row['odometer_in'])
              : null,
          odometer_out:
            row['odometer_out'] !== null && row['odometer_out'] !== undefined
              ? Number(row['odometer_out'])
              : null,
        },
        vehicle: row['vehicle_id']
          ? {
              id: String(row['vehicle_id']),
              year:
                row['year'] !== null && row['year'] !== undefined ? Number(row['year']) : null,
              make: row['make'] ? String(row['make']) : null,
              model: row['model'] ? String(row['model']) : null,
              vin: row['vin'] ? String(row['vin']) : null,
              license_plate: row['license_plate'] ? String(row['license_plate']) : null,
            }
          : null,
        lines: linesRes.rows.map((li) => ({
          id: String(li['id']),
          line_type: li['line_type'],
          part_condition: li['part_condition'] ?? 'NONE',
          description: String(li['description']),
          sku: li['sku'] ? String(li['sku']) : null,
          brand: li['brand'] ? String(li['brand']) : null,
          qty: Number(li['qty']),
          billed_hours: Number(li['billed_hours'] ?? 0),
          unit_price_cents: safeNum(li['unit_price_cents']),
          core_price_cents: safeNum(li['core_price_cents']),
          discount_cents: safeNum(li['discount_cents']),
          line_subtotal_cents: safeNum(li['line_subtotal_cents']),
          is_taxable: Boolean(li['is_taxable']),
          sort_order: Number(li['sort_order'] ?? 0),
        })),
        payments: paymentsRes.rows.map((p) => ({
          payment_id: String(p['payment_id']),
          invoice_id: String(p['invoice_id']),
          invoice_number: Number(row['invoice_number']),
          amount_cents: safeNum(p['amount_cents']),
          tender_type: String(p['tender_type']),
          reference: p['auth_code']
            ? String(p['auth_code'])
            : p['provider_payment_id']
              ? String(p['provider_payment_id'])
              : null,
          paid_at: toIsoTimestamp(p['settled_at'] ?? p['created_at']),
        })),
      });
    });

    return reply.send(detail);
  });
}
