import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  AuditRoCloseoutBodySchema,
  CloseDailyBatchBodySchema,
  DailyCloseoutResponseSchema,
  ShopCloseoutSettingsSchema,
  UpdateShopCloseoutSettingsBodySchema,
  type CloseoutCatchupDayDto,
  type CloseoutRoEntryDto,
  type DailyCloseoutResponse,
  type DailyCloseoutStatus,
  type RoAuditStatus,
  type ShopCloseoutSettings,
} from '@openmechanic/contracts';
import {
  buildQbdDepositIif,
  formatCentsAsDollars,
  maxBigInt,
  mulDivHalfUp,
  qtyToMicro,
  type QbdDepositRoInput,
} from '@openmechanic/finance';
import { ApiError, appendAuditLog, requireAuth, requireRoles } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import { serializeCsvRfc4180 } from '../lib/csv.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ExtendedShopCloseoutSettings {
  settings: ShopCloseoutSettings;
  qbd_payroll_wage_account: string;
  qbd_payroll_pto_account: string;
  qbd_payroll_liability_account: string;
}

function assertValidYmd(raw: string, fieldName = 'date'): string {
  if (!ISO_DATE_RE.test(raw)) {
    throw new ApiError(400, 'INVALID_DATE', `${fieldName} must be in YYYY-MM-DD format`);
  }
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw new ApiError(400, 'INVALID_DATE', `Invalid calendar date for ${fieldName}`);
  }
  return raw;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function toIso(raw: Date | string): string {
  return raw instanceof Date ? raw.toISOString() : new Date(String(raw)).toISOString();
}

function toIsoOrNull(raw: Date | string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toDateStr(raw: Date | string | null | undefined): string {
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  return String(raw).slice(0, 10);
}

function formatYmdToMmDdYyyy(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${m}/${d}/${y}`;
}

export async function loadShopTimezoneAndToday(
  client: PoolClient,
  shopId: string,
): Promise<{ shopName: string; timezone: string; localToday: string; stateCode: string; stateRegNumber: string | null }> {
  const res = await client.query<{
    name: string;
    timezone: string;
    local_today: string;
    state_code: string;
    state_reg_number: string | null;
  }>(
    `SELECT name,
            COALESCE(NULLIF(btrim(timezone), ''), 'America/Los_Angeles') AS timezone,
            to_char((now() AT TIME ZONE COALESCE(NULLIF(btrim(timezone), ''), 'America/Los_Angeles'))::date, 'YYYY-MM-DD') AS local_today,
            state_code,
            state_reg_number
     FROM shops
     WHERE id = $1
     LIMIT 1`,
    [shopId],
  );
  const row = res.rows[0];
  return {
    shopName: row?.name ?? 'OpenMechanic Shop',
    timezone: row?.timezone ?? 'America/Los_Angeles',
    localToday: row?.local_today ?? new Date().toISOString().slice(0, 10),
    stateCode: row?.state_code ?? 'CA',
    stateRegNumber: row?.state_reg_number ?? null,
  };
}

export async function loadCloseoutSettings(
  client: PoolClient,
  shopId: string,
): Promise<ExtendedShopCloseoutSettings> {
  const shopInfo = await loadShopTimezoneAndToday(client, shopId);
  const rowRes = await client.query<{
    qbd_deposit_bank_account: string;
    qbd_undeposited_funds_account: string;
    qbd_clearing_account: string;
    qbd_parts_cogs_account: string;
    qbd_inventory_asset_account: string;
    qbd_payroll_wage_account: string;
    qbd_payroll_pto_account: string;
    qbd_payroll_liability_account: string;
    enable_iif_cogs_split: boolean;
    updated_at: Date | string;
  }>(
    `SELECT qbd_deposit_bank_account, qbd_undeposited_funds_account, qbd_clearing_account,
            qbd_parts_cogs_account, qbd_inventory_asset_account,
            qbd_payroll_wage_account, qbd_payroll_pto_account, qbd_payroll_liability_account,
            enable_iif_cogs_split, updated_at
     FROM shop_closeout_settings
     WHERE shop_id = $1
     LIMIT 1`,
    [shopId],
  );
  const row = rowRes.rows[0];

  const auditOverrideRes = await client.query<{ after_jsonb: unknown }>(
    `SELECT after_jsonb
     FROM audit_logs
     WHERE shop_id = $1
       AND entity_type = 'shop_closeout_settings'
       AND entity_id = $1
       AND action = 'UPDATE_CLOSEOUT_SETTINGS'
     ORDER BY created_at DESC
     LIMIT 1`,
    [shopId],
  );
  const extraRaw = auditOverrideRes.rows[0]?.after_jsonb;
  const extra =
    extraRaw && typeof extraRaw === 'object' && !Array.isArray(extraRaw)
      ? (extraRaw as Record<string, unknown>)
      : null;

  const defaultPermit =
    row && shopInfo.stateCode === 'CA' && shopInfo.stateRegNumber ? 'SR-EA-102-994812' : null;
  const permitVal =
    extra && 'cdtfa_sellers_permit_no' in extra
      ? ((extra.cdtfa_sellers_permit_no as string | null) ?? null)
      : defaultPermit;

  const settings = ShopCloseoutSettingsSchema.parse({
    shop_id: shopId,
    bank_account_name: row?.qbd_deposit_bank_account ?? 'Checking',
    undeposited_funds_account: row?.qbd_undeposited_funds_account ?? 'Undeposited Funds',
    cc_clearing_account: row?.qbd_clearing_account ?? 'OpenMechanic Daily Clearing',
    parts_sales_account: String(extra?.parts_sales_account ?? 'Parts Sales'),
    parts_cogs_account: row?.qbd_parts_cogs_account ?? 'Cost of Goods Sold:Parts',
    inventory_asset_account: row?.qbd_inventory_asset_account ?? 'Inventory Asset',
    labor_sales_account: String(extra?.labor_sales_account ?? 'Labor Sales'),
    sublet_sales_account: String(extra?.sublet_sales_account ?? 'Sublet Sales'),
    shop_supplies_account: String(extra?.shop_supplies_account ?? 'Shop Supplies & Fees'),
    hazmat_fees_account: String(extra?.hazmat_fees_account ?? 'Hazmat & Env Fees'),
    sales_tax_payable_account: String(extra?.sales_tax_payable_account ?? 'Sales Tax Payable'),
    discounts_given_account: String(extra?.discounts_given_account ?? 'Discounts Given'),
    include_cogs_journal_in_iif: row?.enable_iif_cogs_split ?? true,
    cdtfa_sellers_permit_no: permitVal,
    updated_at: row ? toIso(row.updated_at) : new Date().toISOString(),
  });

  return {
    settings,
    qbd_payroll_wage_account: row?.qbd_payroll_wage_account ?? 'Payroll Expenses:Wages',
    qbd_payroll_pto_account: row?.qbd_payroll_pto_account ?? 'Payroll Expenses:PTO & Sick',
    qbd_payroll_liability_account: row?.qbd_payroll_liability_account ?? 'Payroll Liabilities',
  };
}

function mapDbAuditToDto(
  dbStatus: string | null | undefined,
  flagReason: string | null | undefined,
  auditedAt: Date | string | null | undefined,
): {
  auditStatus: RoAuditStatus;
  ownerFlagNote: string | null;
  ownerFlagResolvedAt: string | null;
  ownerResolutionNote: string | null;
} {
  if (dbStatus === 'FLAGGED') {
    return {
      auditStatus: 'FLAGGED_FOR_OWNER',
      ownerFlagNote: flagReason ?? null,
      ownerFlagResolvedAt: null,
      ownerResolutionNote: null,
    };
  }
  if (dbStatus === 'VERIFIED') {
    const resolvedPrefix = '[RESOLVED] ';
    if (flagReason && flagReason.startsWith(resolvedPrefix)) {
      return {
        auditStatus: 'AUDITED',
        ownerFlagNote: null,
        ownerFlagResolvedAt: toIsoOrNull(auditedAt),
        ownerResolutionNote: flagReason.slice(resolvedPrefix.length) || null,
      };
    }
    return {
      auditStatus: 'AUDITED',
      ownerFlagNote: flagReason ?? null,
      ownerFlagResolvedAt: null,
      ownerResolutionNote: null,
    };
  }
  return {
    auditStatus: 'PENDING',
    ownerFlagNote: null,
    ownerFlagResolvedAt: null,
    ownerResolutionNote: null,
  };
}

interface CloseoutComputedDay {
  batchDate: string;
  shopName: string;
  timezone: string;
  settings: ShopCloseoutSettings;
  ros: CloseoutRoEntryDto[];
  ccBatchCents: bigint;
  checksTotalCents: bigint;
  cashTotalCents: bigint;
  onAccountArCents: bigint;
  bankDepositTotalCents: bigint;
  totalInvoicedCents: bigint;
  totalTaxCents: bigint;
  totalCogsCents: bigint;
  mismatchCount: number;
  flaggedRoCount: number;
  auditedRoCount: number;
  batchRow: {
    id: string;
    status: string;
    notes: string | null;
    closed_by_user_id: string | null;
    closed_at: Date | string | null;
  } | null;
}

async function computeDailyCloseout(
  client: PoolClient,
  shopId: string,
  batchDate: string,
): Promise<CloseoutComputedDay> {
  const shopInfo = await loadShopTimezoneAndToday(client, shopId);
  const { settings } = await loadCloseoutSettings(client, shopId);

  const invRes = await client.query<{
    invoice_id: string;
    invoice_number: number;
    ro_id: string;
    ro_number: number;
    customer_id: string;
    customer_type: string;
    payment_terms_days: number;
    first_name: string;
    last_name: string;
    company_name: string | null;
    tax_exempt: boolean;
    tax_exempt_cert_no: string | null;
    tax_cents: string;
    discount_cents: string;
    grand_total_cents: string;
    balance_due_cents: string;
    invoice_status: string;
    finalized_at: Date | string;
    audit_status: string | null;
    flag_reason: string | null;
    audited_at: Date | string | null;
    audited_by_name: string | null;
  }>(
    `SELECT i.id AS invoice_id,
            i.invoice_number,
            i.ro_id,
            ro.ro_number,
            c.id AS customer_id,
            c.customer_type,
            c.payment_terms_days,
            c.first_name,
            c.last_name,
            c.company_name,
            c.tax_exempt,
            c.tax_exempt_cert_no,
            i.tax_cents::text,
            i.discount_cents::text,
            i.grand_total_cents::text,
            i.balance_due_cents::text,
            i.status AS invoice_status,
            i.finalized_at,
            rba.audit_status,
            rba.flag_reason,
            rba.audited_at,
            au.full_name AS audited_by_name
     FROM invoices i
     JOIN repair_orders ro ON ro.id = i.ro_id
     JOIN customers c ON c.id = ro.customer_id
     LEFT JOIN ro_bookkeeper_audits rba ON rba.shop_id = i.shop_id AND rba.ro_id = i.ro_id
     LEFT JOIN users au ON au.id = rba.audited_by_user_id
     WHERE i.shop_id = $1
       AND i.status <> 'VOIDED'
       AND ro.lane_status <> 'VOIDED'
       AND (
         (i.finalized_at AT TIME ZONE $2)::date = $3::date
         OR EXISTS (
           SELECT 1
           FROM payments p
           WHERE p.shop_id = i.shop_id
             AND p.invoice_id = i.id
             AND p.status = 'SETTLED'
             AND (p.settled_at AT TIME ZONE $2)::date = $3::date
         )
       )
     ORDER BY ro.ro_number ASC, i.invoice_number ASC`,
    [shopId, shopInfo.timezone, batchDate],
  );

  const roIds = invRes.rows.map((r) => r.ro_id);
  const invoiceIds = invRes.rows.map((r) => r.invoice_id);

  const lineMap = new Map<
    string,
    {
      partsCents: bigint;
      partsCogsCents: bigint;
      laborCents: bigint;
      subletCents: bigint;
      shopSuppliesCents: bigint;
      hazmatCents: bigint;
      discountCents: bigint;
    }
  >();

  if (roIds.length > 0) {
    const linesRes = await client.query<{
      ro_id: string;
      line_type: string;
      qty: string;
      unit_cost_cents: string;
      line_subtotal_cents: string;
      discount_cents: string;
    }>(
      `SELECT li.ro_id,
              li.line_type,
              li.qty::text,
              li.unit_cost_cents::text,
              li.line_subtotal_cents::text,
              li.discount_cents::text
       FROM line_items li
       JOIN jobs j ON j.id = li.job_id
       WHERE li.shop_id = $1
         AND li.ro_id = ANY($2::uuid[])
         AND j.approval_status <> 'DECLINED'`,
      [shopId, roIds],
    );

    for (const li of linesRes.rows) {
      let acc = lineMap.get(li.ro_id);
      if (!acc) {
        acc = {
          partsCents: 0n,
          partsCogsCents: 0n,
          laborCents: 0n,
          subletCents: 0n,
          shopSuppliesCents: 0n,
          hazmatCents: 0n,
          discountCents: 0n,
        };
        lineMap.set(li.ro_id, acc);
      }

      const sub = toBigInt(li.line_subtotal_cents);
      if (li.line_type === 'PART') {
        acc.partsCents += maxBigInt(0n, sub);
        const qtyMicro = qtyToMicro(li.qty);
        const unitCost = toBigInt(li.unit_cost_cents);
        acc.partsCogsCents += mulDivHalfUp(qtyMicro, unitCost, 10_000n);
      } else if (li.line_type === 'REPAIR_LABOR' || li.line_type === 'DIAGNOSTIC_LABOR') {
        acc.laborCents += maxBigInt(0n, sub);
      } else if (li.line_type === 'SUBLET') {
        acc.subletCents += maxBigInt(0n, sub);
      } else if (li.line_type === 'SHOP_SUPPLY') {
        acc.shopSuppliesCents += maxBigInt(0n, sub);
      } else if (li.line_type === 'HAZMAT_FEE' || li.line_type === 'TIRE_FEE') {
        acc.hazmatCents += maxBigInt(0n, sub);
      } else if (li.line_type === 'DISCOUNT') {
        const disc = toBigInt(li.discount_cents || li.line_subtotal_cents);
        acc.discountCents += disc < 0n ? -disc : disc;
      }
    }
  }

  const pmtMap = new Map<
    string,
    Array<{
      payment_id: string;
      tender_type: string;
      amount_cents: number;
      card_last4: string | null;
      auth_code: string | null;
      settled_at: string | null;
    }>
  >();

  if (invoiceIds.length > 0) {
    const pmtsRes = await client.query<{
      id: string;
      invoice_id: string;
      tender_type: string;
      amount_cents: string;
      card_last4: string | null;
      auth_code: string | null;
      settled_at: Date | string | null;
    }>(
      `SELECT id, invoice_id, tender_type, amount_cents::text, card_last4, auth_code, settled_at
       FROM payments
       WHERE shop_id = $1
         AND invoice_id = ANY($2::uuid[])
         AND status = 'SETTLED'
       ORDER BY settled_at ASC NULLS LAST, created_at ASC`,
      [shopId, invoiceIds],
    );

    for (const p of pmtsRes.rows) {
      const arr = pmtMap.get(p.invoice_id) ?? [];
      arr.push({
        payment_id: p.id,
        tender_type: p.tender_type,
        amount_cents: toSafeNumber(p.amount_cents),
        card_last4: p.card_last4 ?? null,
        auth_code: p.auth_code ?? null,
        settled_at: toIsoOrNull(p.settled_at),
      });
      pmtMap.set(p.invoice_id, arr);
    }
  }

  const ros: CloseoutRoEntryDto[] = [];
  let ccBatchCents = 0n;
  let checksTotalCents = 0n;
  let cashTotalCents = 0n;
  let onAccountArCents = 0n;
  let totalInvoicedCents = 0n;
  let totalTaxCents = 0n;
  let totalCogsCents = 0n;
  let mismatchCount = 0;
  let flaggedRoCount = 0;
  let auditedRoCount = 0;

  for (const row of invRes.rows) {
    const gl = lineMap.get(row.ro_id) ?? {
      partsCents: 0n,
      partsCogsCents: 0n,
      laborCents: 0n,
      subletCents: 0n,
      shopSuppliesCents: 0n,
      hazmatCents: 0n,
      discountCents: 0n,
    };
    const invDiscount = toBigInt(row.discount_cents);
    const effectiveDiscount = gl.discountCents > 0n ? gl.discountCents : maxBigInt(0n, invDiscount);
    const taxCents = maxBigInt(0n, toBigInt(row.tax_cents));
    const grandTotalCents = maxBigInt(0n, toBigInt(row.grand_total_cents));

    const payments = pmtMap.get(row.invoice_id) ?? [];
    let roCc = 0n;
    let roCheck = 0n;
    let roCash = 0n;
    let roAr = 0n;

    for (const p of payments) {
      const amt = BigInt(p.amount_cents);
      if (p.tender_type === 'CARD' || p.tender_type === 'ACH') {
        roCc += amt;
      } else if (p.tender_type === 'CHECK') {
        roCheck += amt;
      } else if (p.tender_type === 'CASH') {
        roCash += amt;
      } else if (p.tender_type === 'FLEET_ON_ACCOUNT' || p.tender_type === 'WARRANTY_ESC') {
        roAr += amt;
      } else {
        roCash += amt;
      }
    }

    if (
      roAr === 0n &&
      row.invoice_status === 'OPEN' &&
      row.customer_type === 'FLEET' &&
      row.payment_terms_days > 0
    ) {
      roAr = maxBigInt(0n, toBigInt(row.balance_due_cents));
    }

    const paidTotalCents = roCc + roCheck + roCash;
    const accountedTotalCents = paidTotalCents + roAr;
    const mismatchBig = accountedTotalCents - grandTotalCents;
    const isOutOfBalance = mismatchBig !== 0n;

    ccBatchCents += roCc;
    checksTotalCents += roCheck;
    cashTotalCents += roCash;
    onAccountArCents += roAr;
    totalInvoicedCents += grandTotalCents;
    totalTaxCents += taxCents;
    totalCogsCents += gl.partsCogsCents;
    if (isOutOfBalance) mismatchCount += 1;

    const mappedAudit = mapDbAuditToDto(row.audit_status, row.flag_reason, row.audited_at);
    if (mappedAudit.auditStatus === 'FLAGGED_FOR_OWNER') flaggedRoCount += 1;
    if (mappedAudit.auditStatus === 'AUDITED') auditedRoCount += 1;

    const cert = row.tax_exempt_cert_no?.trim() || null;
    const isReseller = Boolean(row.tax_exempt && cert !== null);
    const customerName =
      row.company_name?.trim() ||
      `${row.first_name} ${row.last_name}`.trim() ||
      'Customer';

    ros.push({
      ro_id: row.ro_id,
      ro_number: row.ro_number,
      invoice_id: row.invoice_id,
      invoice_number: row.invoice_number,
      customer_id: row.customer_id,
      customer_name: customerName,
      is_reseller: isReseller,
      resale_cert_no: isReseller ? cert : null,
      finalized_at: toIso(row.finalized_at),
      parts_cents: Number(gl.partsCents),
      parts_cogs_cents: Number(gl.partsCogsCents),
      labor_cents: Number(gl.laborCents),
      sublet_cents: Number(gl.subletCents),
      shop_supplies_cents: Number(gl.shopSuppliesCents),
      hazmat_cents: Number(gl.hazmatCents),
      tax_cents: Number(taxCents),
      discount_cents: Number(effectiveDiscount),
      grand_total_cents: Number(grandTotalCents),
      cc_cents: Number(roCc),
      check_cents: Number(roCheck),
      cash_cents: Number(roCash),
      on_account_ar_cents: Number(roAr),
      paid_total_cents: Number(paidTotalCents),
      mismatch_cents: Number(mismatchBig),
      is_out_of_balance: isOutOfBalance,
      payments,
      audit_status: mappedAudit.auditStatus,
      owner_flag_note: mappedAudit.ownerFlagNote,
      owner_flag_resolved_at: mappedAudit.ownerFlagResolvedAt,
      owner_resolution_note: mappedAudit.ownerResolutionNote,
      audited_by_name: row.audited_by_name ?? null,
      audited_at: toIsoOrNull(row.audited_at),
    });
  }

  const batchRes = await client.query<{
    id: string;
    status: string;
    notes: string | null;
    closed_by_user_id: string | null;
    closed_at: Date | string | null;
  }>(
    `SELECT id, status, notes, closed_by_user_id, closed_at
     FROM daily_closeout_batches
     WHERE shop_id = $1 AND business_date = $2::date
     LIMIT 1`,
    [shopId, batchDate],
  );

  return {
    batchDate,
    shopName: shopInfo.shopName,
    timezone: shopInfo.timezone,
    settings,
    ros,
    ccBatchCents,
    checksTotalCents,
    cashTotalCents,
    onAccountArCents,
    bankDepositTotalCents: ccBatchCents + checksTotalCents + cashTotalCents,
    totalInvoicedCents,
    totalTaxCents,
    totalCogsCents,
    mismatchCount,
    flaggedRoCount,
    auditedRoCount,
    batchRow: batchRes.rows[0] ?? null,
  };
}

async function listCatchupDays(
  client: PoolClient,
  shopId: string,
  timezone: string,
  fromDate: string,
  toDate: string,
  explicitRange: boolean,
): Promise<CloseoutCatchupDayDto[]> {
  const daysRes = await client.query<{
    business_date: Date | string;
    batch_status: string | null;
  }>(
    `WITH candidate_dates AS (
       SELECT DISTINCT (i.finalized_at AT TIME ZONE $2)::date AS business_date
       FROM invoices i
       JOIN repair_orders ro ON ro.id = i.ro_id
       WHERE i.shop_id = $1
         AND i.status <> 'VOIDED'
         AND ro.lane_status <> 'VOIDED'
         AND (i.finalized_at AT TIME ZONE $2)::date BETWEEN $3::date AND $4::date
       UNION
       SELECT business_date
       FROM daily_closeout_batches
       WHERE shop_id = $1
         AND business_date BETWEEN $3::date AND $4::date
     )
     SELECT cd.business_date,
            dcb.status AS batch_status
     FROM candidate_dates cd
     LEFT JOIN daily_closeout_batches dcb
       ON dcb.shop_id = $1 AND dcb.business_date = cd.business_date
     ORDER BY cd.business_date DESC
     LIMIT 31`,
    [shopId, timezone, fromDate, toDate],
  );

  const out: CloseoutCatchupDayDto[] = [];
  for (const row of daysRes.rows) {
    const dStr = toDateStr(row.business_date);
    if (!explicitRange && row.batch_status === 'CLOSED') {
      continue;
    }
    const dayData = await computeDailyCloseout(client, shopId, dStr);
    const status: DailyCloseoutStatus =
      dayData.batchRow?.status === 'CLOSED'
        ? 'CLOSED'
        : dayData.ros.length > 0 && dayData.auditedRoCount === dayData.ros.length
          ? 'AUDITED'
          : 'OPEN';
    out.push({
      batch_date: dStr,
      status,
      ro_count: dayData.ros.length,
      deposit_total_cents: Number(dayData.bankDepositTotalCents),
      mismatch_count: dayData.mismatchCount,
      flagged_count: dayData.flaggedRoCount,
    });
  }
  return out;
}

function buildDailyCloseoutResponsePayload(
  shopId: string,
  day: CloseoutComputedDay,
  catchupDays: CloseoutCatchupDayDto[],
): DailyCloseoutResponse {
  const status: DailyCloseoutStatus =
    day.batchRow?.status === 'CLOSED'
      ? 'CLOSED'
      : day.ros.length > 0 && day.auditedRoCount === day.ros.length
        ? 'AUDITED'
        : 'OPEN';

  return DailyCloseoutResponseSchema.parse({
    shop_name: day.shopName,
    timezone: day.timezone,
    batch: {
      id: day.batchRow?.id ?? null,
      shop_id: shopId,
      batch_date: day.batchDate,
      status,
      cc_batch_cents: Number(day.ccBatchCents),
      checks_total_cents: Number(day.checksTotalCents),
      cash_total_cents: Number(day.cashTotalCents),
      on_account_ar_cents: Number(day.onAccountArCents),
      bank_deposit_total_cents: Number(day.bankDepositTotalCents),
      total_invoiced_cents: Number(day.totalInvoicedCents),
      total_tax_cents: Number(day.totalTaxCents),
      total_cogs_cents: Number(day.totalCogsCents),
      mismatch_count: day.mismatchCount,
      flagged_ro_count: day.flaggedRoCount,
      audited_ro_count: day.auditedRoCount,
      ro_count: day.ros.length,
      bookkeeper_notes: day.batchRow?.notes ?? null,
      closed_by_user_id: day.batchRow?.closed_by_user_id ?? null,
      closed_at: toIsoOrNull(day.batchRow?.closed_at),
    },
    settings: day.settings,
    ros: day.ros,
    catchup_days: catchupDays,
  });
}

async function syncDailyCloseoutBatchAggregate(
  client: PoolClient,
  shopId: string,
  day: CloseoutComputedDay,
): Promise<void> {
  let cardSettled = 0n;
  let achSettled = 0n;
  let cashSettled = 0n;
  let checkSettled = 0n;
  let fleetAr = 0n;
  let warrantyEsc = 0n;

  for (const ro of day.ros) {
    for (const p of ro.payments) {
      const amt = BigInt(p.amount_cents);
      if (p.tender_type === 'CARD') cardSettled += amt;
      else if (p.tender_type === 'ACH') achSettled += amt;
      else if (p.tender_type === 'CASH') cashSettled += amt;
      else if (p.tender_type === 'CHECK') checkSettled += amt;
      else if (p.tender_type === 'FLEET_ON_ACCOUNT') fleetAr += amt;
      else if (p.tender_type === 'WARRANTY_ESC') warrantyEsc += amt;
      else cashSettled += amt;
    }
  }

  await client.query(
    `INSERT INTO daily_closeout_batches (
       shop_id, business_date, status, ro_count,
       card_settled_cents, cash_settled_cents, check_settled_cents, ach_settled_cents,
       fleet_ar_charged_cents, warranty_esc_cents, sales_tax_cents, parts_cogs_cents
     ) VALUES (
       $1, $2::date, 'OPEN', $3,
       $4, $5, $6, $7,
       $8, $9, $10, $11
     )
     ON CONFLICT (shop_id, business_date) DO UPDATE SET
       ro_count = EXCLUDED.ro_count,
       card_settled_cents = EXCLUDED.card_settled_cents,
       cash_settled_cents = EXCLUDED.cash_settled_cents,
       check_settled_cents = EXCLUDED.check_settled_cents,
       ach_settled_cents = EXCLUDED.ach_settled_cents,
       fleet_ar_charged_cents = EXCLUDED.fleet_ar_charged_cents,
       warranty_esc_cents = EXCLUDED.warranty_esc_cents,
       sales_tax_cents = EXCLUDED.sales_tax_cents,
       parts_cogs_cents = EXCLUDED.parts_cogs_cents,
       updated_at = now()`,
    [
      shopId,
      day.batchDate,
      day.ros.length,
      cardSettled.toString(),
      cashSettled.toString(),
      checkSettled.toString(),
      achSettled.toString(),
      fleetAr.toString(),
      warrantyEsc.toString(),
      day.totalTaxCents.toString(),
      day.totalCogsCents.toString(),
    ],
  );
}

export function registerCloseoutRoutes(app: FastifyInstance, ctx: AppContext): void {
  // 1. Settings Read / Write
  app.get('/v1/closeout/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ext = await loadCloseoutSettings(client, session.shopId);
      return ext.settings;
    });
    return reply.send({ settings: out });
  });

  app.put('/v1/closeout/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');
    const body = UpdateShopCloseoutSettingsBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const before = await loadCloseoutSettings(client, session.shopId);
      const next = {
        ...before.settings,
        ...body,
        cdtfa_sellers_permit_no:
          body.cdtfa_sellers_permit_no !== undefined
            ? body.cdtfa_sellers_permit_no
            : before.settings.cdtfa_sellers_permit_no,
      };

      await client.query(
        `INSERT INTO shop_closeout_settings (
           shop_id, qbd_deposit_bank_account, qbd_undeposited_funds_account,
           qbd_clearing_account, qbd_parts_cogs_account, qbd_inventory_asset_account,
           enable_iif_cogs_split, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, now()
         )
         ON CONFLICT (shop_id) DO UPDATE SET
           qbd_deposit_bank_account = EXCLUDED.qbd_deposit_bank_account,
           qbd_undeposited_funds_account = EXCLUDED.qbd_undeposited_funds_account,
           qbd_clearing_account = EXCLUDED.qbd_clearing_account,
           qbd_parts_cogs_account = EXCLUDED.qbd_parts_cogs_account,
           qbd_inventory_asset_account = EXCLUDED.qbd_inventory_asset_account,
           enable_iif_cogs_split = EXCLUDED.enable_iif_cogs_split,
           updated_at = now()`,
        [
          session.shopId,
          next.bank_account_name,
          next.undeposited_funds_account,
          next.cc_clearing_account,
          next.parts_cogs_account,
          next.inventory_asset_account,
          next.include_cogs_journal_in_iif,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_closeout_settings',
        entityId: session.shopId,
        action: 'UPDATE_CLOSEOUT_SETTINGS',
        before: before.settings,
        after: next,
        ipAddress: request.ip,
      });

      const refreshed = await loadCloseoutSettings(client, session.shopId);
      return refreshed.settings;
    });

    ctx.events.publish(session.shopId, 'closeout.updated', { action: 'settings_updated' });
    return reply.send({ settings: out });
  });

  // 2. Daily Closeout & Catch-up Range
  app.get('/v1/closeout', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');
    const query = request.query as { date?: string; from?: string; to?: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const info = await loadShopTimezoneAndToday(client, session.shopId);
      const batchDate = query.date ? assertValidYmd(query.date, 'date') : info.localToday;
      const explicitRange = Boolean(query.from || query.to);
      const fromDate = query.from
        ? assertValidYmd(query.from, 'from')
        : addDaysYmd(batchDate, -14);
      const toDate = query.to ? assertValidYmd(query.to, 'to') : batchDate;

      const day = await computeDailyCloseout(client, session.shopId, batchDate);
      const catchup = await listCatchupDays(
        client,
        session.shopId,
        info.timezone,
        fromDate,
        toDate,
        explicitRange,
      );

      return buildDailyCloseoutResponsePayload(session.shopId, day, catchup);
    });

    return reply.send(out);
  });

  // 3. Per-RO Visual Audit / Flag for Owner / Resolve Flag
  app.post('/v1/closeout/ro/:roId/audit', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');
    const { roId } = request.params as { roId: string };
    const body = AuditRoCloseoutBodySchema.parse(request.body ?? {});

    if (body.resolve_flag) {
      requireRoles(session, ['OWNER', 'MANAGER']);
    }

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query<{ id: string; ro_number: number }>(
        `SELECT id, ro_number FROM repair_orders WHERE shop_id = $1 AND id = $2 LIMIT 1`,
        [session.shopId, roId],
      );
      if (!roRes.rows[0]) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const existingAudit = await client.query<{ audit_status: string; flag_reason: string | null }>(
        `SELECT audit_status, flag_reason
         FROM ro_bookkeeper_audits
         WHERE shop_id = $1 AND ro_id = $2
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, roId],
      );

      let nextDbStatus: 'PENDING' | 'VERIFIED' | 'FLAGGED' = 'PENDING';
      let nextFlagReason: string | null = null;

      if (body.resolve_flag) {
        nextDbStatus = 'VERIFIED';
        const resNote = body.owner_resolution_note?.trim();
        nextFlagReason = resNote ? `[RESOLVED] ${resNote}` : null;
      } else if (body.audit_status === 'FLAGGED_FOR_OWNER') {
        nextDbStatus = 'FLAGGED';
        nextFlagReason = body.owner_flag_note?.trim() ?? null;
      } else if (body.audit_status === 'AUDITED') {
        nextDbStatus = 'VERIFIED';
        nextFlagReason = null;
      }

      await client.query(
        `INSERT INTO ro_bookkeeper_audits (
           shop_id, ro_id, business_date, audit_status, flag_reason,
           audited_by_user_id, audited_at
         ) VALUES (
           $1, $2, $3::date, $4, $5, $6, now()
         )
         ON CONFLICT (shop_id, ro_id) DO UPDATE SET
           business_date = EXCLUDED.business_date,
           audit_status = EXCLUDED.audit_status,
           flag_reason = EXCLUDED.flag_reason,
           audited_by_user_id = EXCLUDED.audited_by_user_id,
           audited_at = now(),
           updated_at = now()`,
        [session.shopId, roId, body.batch_date, nextDbStatus, nextFlagReason, session.userId],
      );

      const day = await computeDailyCloseout(client, session.shopId, body.batch_date);
      await syncDailyCloseoutBatchAggregate(client, session.shopId, day);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'ro_bookkeeper_audit',
        entityId: roId,
        action: body.resolve_flag ? 'RESOLVE_RO_CLOSEOUT_FLAG' : 'AUDIT_RO_CLOSEOUT',
        before: existingAudit.rows[0] ?? null,
        after: {
          batch_date: body.batch_date,
          audit_status: nextDbStatus,
          flag_reason: nextFlagReason,
        },
        ipAddress: request.ip,
      });

      const catchup = await listCatchupDays(
        client,
        session.shopId,
        day.timezone,
        addDaysYmd(body.batch_date, -14),
        body.batch_date,
        false,
      );
      return buildDailyCloseoutResponsePayload(session.shopId, day, catchup);
    });

    ctx.events.publish(session.shopId, 'closeout.updated', {
      roId,
      batchDate: body.batch_date,
    });
    return reply.send(out);
  });

  // 4. Close Daily Batch
  app.post('/v1/closeout/:date/close', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');
    const { date } = request.params as { date: string };
    const batchDate = assertValidYmd(date, 'date');
    const body = CloseDailyBatchBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const day = await computeDailyCloseout(client, session.shopId, batchDate);
      if (day.flaggedRoCount > 0 && !body.acknowledge_flags) {
        throw new ApiError(
          422,
          'CLOSEOUT_OPEN_FLAGS',
          `${day.flaggedRoCount} RO(s) are still flagged for the owner. Resolve flags or pass acknowledge_flags=true with a note.`,
          { flagged_ro_count: day.flaggedRoCount },
        );
      }
      if (day.flaggedRoCount > 0 && body.acknowledge_flags && !body.bookkeeper_notes?.trim()) {
        throw new ApiError(
          400,
          'CLOSEOUT_NOTE_REQUIRED',
          'bookkeeper_notes is required when closing a day with acknowledged open flags',
        );
      }

      await syncDailyCloseoutBatchAggregate(client, session.shopId, day);
      await client.query(
        `UPDATE daily_closeout_batches
         SET status = 'CLOSED',
             notes = COALESCE($3, notes),
             closed_by_user_id = $4,
             closed_at = now(),
             updated_at = now()
         WHERE shop_id = $1 AND business_date = $2::date`,
        [session.shopId, batchDate, body.bookkeeper_notes ?? null, session.userId],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'daily_closeout_batch',
        entityId: day.batchRow?.id ?? session.shopId,
        action: 'CLOSE_DAILY_BATCH',
        after: {
          batch_date: batchDate,
          ro_count: day.ros.length,
          bank_deposit_total_cents: Number(day.bankDepositTotalCents),
          acknowledge_flags: body.acknowledge_flags,
        },
        ipAddress: request.ip,
      });

      const refreshed = await computeDailyCloseout(client, session.shopId, batchDate);
      const catchup = await listCatchupDays(
        client,
        session.shopId,
        refreshed.timezone,
        addDaysYmd(batchDate, -14),
        batchDate,
        false,
      );
      return buildDailyCloseoutResponsePayload(session.shopId, refreshed, catchup);
    });

    ctx.events.publish(session.shopId, 'closeout.updated', {
      batchDate,
      status: 'CLOSED',
    });
    return reply.send(out);
  });

  // 5. QuickBooks Desktop Balanced TRNSTYPE=DEPOSIT .iif Export
  app.get('/v1/closeout/:date/deposit.iif', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');
    const { date } = request.params as { date: string };
    const batchDate = assertValidYmd(date, 'date');

    const iifText = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const day = await computeDailyCloseout(client, session.shopId, batchDate);
      const iifRos: QbdDepositRoInput[] = day.ros.map((ro) => ({
        roNumber: ro.ro_number,
        customerName: ro.customer_name,
        partsCents: BigInt(ro.parts_cents),
        partsCogsCents: BigInt(ro.parts_cogs_cents),
        laborCents: BigInt(ro.labor_cents),
        subletCents: BigInt(ro.sublet_cents),
        shopSuppliesCents: BigInt(ro.shop_supplies_cents),
        hazmatCents: BigInt(ro.hazmat_cents),
        taxCents: BigInt(ro.tax_cents),
        discountCents: BigInt(ro.discount_cents),
        grandTotalCents: BigInt(ro.grand_total_cents),
        payments: ro.payments.map((p) => ({
          tenderType: p.tender_type,
          amountCents: BigInt(p.amount_cents),
          cardLast4: p.card_last4,
          authCode: p.auth_code,
        })),
      }));

      const generated = buildQbdDepositIif({
        batchDateMmDdYyyy: formatYmdToMmDdYyyy(batchDate),
        settings: {
          bankAccountName: day.settings.bank_account_name,
          ccClearingAccount: day.settings.cc_clearing_account,
          partsSalesAccount: day.settings.parts_sales_account,
          partsCogsAccount: day.settings.parts_cogs_account,
          inventoryAssetAccount: day.settings.inventory_asset_account,
          laborSalesAccount: day.settings.labor_sales_account,
          subletSalesAccount: day.settings.sublet_sales_account,
          shopSuppliesAccount: day.settings.shop_supplies_account,
          hazmatFeesAccount: day.settings.hazmat_fees_account,
          salesTaxPayableAccount: day.settings.sales_tax_payable_account,
          discountsGivenAccount: day.settings.discounts_given_account,
          includeCogsJournalInIif: day.settings.include_cogs_journal_in_iif,
        },
        ros: iifRos,
      });

      await client.query(
        `UPDATE daily_closeout_batches
         SET last_iif_exported_at = now(), updated_at = now()
         WHERE shop_id = $1 AND business_date = $2::date`,
        [session.shopId, batchDate],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'daily_closeout_batch',
        entityId: day.batchRow?.id ?? session.shopId,
        action: 'EXPORT_QBD_DEPOSIT_IIF',
        after: { batch_date: batchDate, ro_count: day.ros.length },
        ipAddress: request.ip,
      });

      return generated;
    });

    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename="openmechanic-qbd-deposit-${batchDate}.iif"`,
      )
      .send(iifText);
  });

  // 6. Flat RFC-4180 Bank Deposit & RO Audit CSV Export
  app.get('/v1/closeout/:date/deposit.csv', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'accounting.closeout_tax');
    const { date } = request.params as { date: string };
    const batchDate = assertValidYmd(date, 'date');

    const csvText = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const day = await computeDailyCloseout(client, session.shopId, batchDate);
      const batchStatus: DailyCloseoutStatus =
        day.batchRow?.status === 'CLOSED'
          ? 'CLOSED'
          : day.ros.length > 0 && day.auditedRoCount === day.ros.length
            ? 'AUDITED'
            : 'OPEN';

      const headers = [
        'Batch Date',
        'Batch Status',
        'RO #',
        'Invoice #',
        'Customer Name',
        'Tenders',
        'Credit Card Batch',
        'Checks',
        'Cash',
        'On Account / Fleet AR',
        'Invoice Total',
        'Variance',
        'Parts Sales',
        'Parts COGS',
        'Labor Sales',
        'Sublet',
        'Shop Supplies',
        'Hazmat',
        'Sales Tax',
        'Discounts',
        'Audit Status',
        'Flag Note',
      ];

      const rows = day.ros.map((ro) => {
        const tenders =
          ro.payments.length > 0
            ? Array.from(new Set(ro.payments.map((p) => p.tender_type))).join(' + ')
            : 'UNPAID';
        return [
          batchDate,
          batchStatus,
          `RO-${ro.ro_number}`,
          `INV-${ro.invoice_number}`,
          ro.customer_name,
          tenders,
          formatCentsAsDollars(BigInt(ro.cc_cents)),
          formatCentsAsDollars(BigInt(ro.check_cents)),
          formatCentsAsDollars(BigInt(ro.cash_cents)),
          formatCentsAsDollars(BigInt(ro.on_account_ar_cents)),
          formatCentsAsDollars(BigInt(ro.grand_total_cents)),
          formatCentsAsDollars(BigInt(ro.mismatch_cents)),
          formatCentsAsDollars(BigInt(ro.parts_cents)),
          formatCentsAsDollars(BigInt(ro.parts_cogs_cents)),
          formatCentsAsDollars(BigInt(ro.labor_cents)),
          formatCentsAsDollars(BigInt(ro.sublet_cents)),
          formatCentsAsDollars(BigInt(ro.shop_supplies_cents)),
          formatCentsAsDollars(BigInt(ro.hazmat_cents)),
          formatCentsAsDollars(BigInt(ro.tax_cents)),
          formatCentsAsDollars(BigInt(ro.discount_cents)),
          ro.audit_status,
          ro.owner_flag_note ?? ro.owner_resolution_note ?? '',
        ];
      });

      return serializeCsvRfc4180(headers, rows);
    });

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename="openmechanic-closeout-deposit-${batchDate}.csv"`,
      )
      .send(csvText);
  });
}
