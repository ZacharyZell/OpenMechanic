import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  AccrueVacationBodySchema,
  AdjustPayrollPeriodLineBodySchema,
  BookkeeperCreateTimeEntryBodySchema,
  BookkeeperPatchTimeEntryBodySchema,
  CommissionTierSchema,
  CommitTimecardScanBodySchema,
  CommitTimecardScanResponseSchema,
  CreatePayrollPeriodBodySchema,
  DecisionPtoRequestBodySchema,
  EfficiencyTierSchema,
  ExportTimecardScanBodySchema,
  PAYROLL_STATUTORY_DISCLAIMER,
  PayPlanTypeSchema,
  PayrollExportFormatSchema,
  PayrollPeriodDetailResponseSchema,
  PayrollPeriodLineJobBreakdownSchema,
  PayrollPeriodLineSchema,
  PayrollPeriodSchema,
  QbdPayrollJournalResponseSchema,
  RunJan1SickResetBodySchema,
  SelfServiceMyStubsResponseSchema,
  SelfServicePayStubDetailSchema,
  SelfServicePayStubSummarySchema,
  SelfServicePlanSummarySchema,
  SelfServiceStubJobLineSchema,
  ShopPayrollSettingsSchema,
  ShopPayrollV126SettingsSchema,
  TimecardCalendarDateSchema,
  TimecardOvertimeRuleSchema,
  TimecardRoundingModeSchema,
  TimecardScanResponseSchema,
  UpdateShopPayrollV126SettingsBodySchema,
  UpsertEmployeePayPlansBodySchema,
  UpsertEmployeePtoProfilesBodySchema,
  VoidPayrollPeriodBodySchema,
  WeeklyTimecardGridResponseSchema,
  type CommissionBasis,
  type CommissionScope,
  type CommissionTier,
  type DiscountTaxScope,
  type EfficiencyTier,
  type PayPlanType,
  type PayrollCadence,
  type PayrollExportFormat,
  type PayrollPeriod,
  type PayrollPeriodDetailResponse,
  type PayrollPeriodLine,
  type PayrollPeriodLineJobBreakdown,
  type ShopPayrollSettings,
  type ShopPayrollV126Settings,
  type UpsertEmployeePayPlanItem,
} from '@openmechanic/contracts';
import {
  calculateCommissionMetrics,
  calculateEmployeePayrollLine,
  calculateTimecardWeek,
  computeJan1SickReset,
  computeMonFriWeekAndPayday,
  computeWeeklyVacationAccrualMinutes,
  formatCentsAsDollars,
  formatHundredthsAsDecimal,
  formatMinutesAsDecimalHours,
  formatMinutesToHhMm,
  hoursToHundredths,
  maxBigInt,
  mulDivHalfUp,
  qtyToMicro,
  resolveVacationMilestoneTier,
  sanitizeIifField,
  type CommissionCreditMemoInput,
  type CommissionSourceLine,
} from '@openmechanic/finance';
import { ApiError, appendAuditLog, requireAuth } from '../auth.js';
import { requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import { serializeCsvRfc4180 } from '../lib/csv.js';
import {
  MAX_TIMECARD_IMAGE_BYTES,
  scanTimecardImage,
  validateTimecardImageBuffer,
} from '../lib/timecard-ocr.js';
import { buildTimecardCsvString, buildTimecardXlsxBuffer } from '../lib/timecard-xlsx.js';
import {
  ensureEmployeePtoProfileRow,
  listShopPtoProfiles,
  listShopPtoRequests,
  loadPtoPolicyForShop,
  serializeVacationMilestonesForDb,
} from '../lib/pto-service.js';
import { loadCloseoutSettings } from './closeout.js';

interface ShopClockInfo {
  timezone: string;
  localToday: string; // YYYY-MM-DD in shop timezone
  dow: number; // 0=Sun..6=Sat in shop timezone
}

interface ActiveUserWithPlanRow {
  user_id: string;
  full_name: string;
  email: string;
  role_code: string;
  user_hourly_cents: string;
  user_flat_cents: string;
  plan_id: string | null;
  pay_plan_type: PayPlanType | null;
  hourly_rate_cents: string | null;
  flat_rate_cents: string | null;
  non_productive_rate_cents: string | null;
  guarantee_hours_hundredths: number | null;
  guarantee_floor_cents: string | null;
  period_salary_cents: string | null;
  efficiency_tiers_jsonb: unknown;
  commission_basis: CommissionBasis | null;
  commission_scope: CommissionScope | null;
  commission_rate_bps: number | null;
  commission_tiers_jsonb: unknown;
  min_gp_gate_bps: number | null;
  period_draw_cents: string | null;
  payroll_external_id: string | null;
  effective_from: string | Date | null;
  notes: string | null;
  plan_created_at: Date | string | null;
  plan_updated_at: Date | string | null;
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

function addCalendarDays(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function calendarDaysBetween(aYmd: string, bYmd: string): number {
  const aMs = Date.parse(`${aYmd}T00:00:00Z`);
  const bMs = Date.parse(`${bYmd}T00:00:00Z`);
  return Math.round((bMs - aMs) / 86_400_000);
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function resolveCalendarPeriodWindow(
  preset: 'THIS_WEEK' | 'LAST_WEEK' | 'CURRENT_PERIOD' | 'PREVIOUS_PERIOD',
  settings: ShopPayrollSettings,
  clock: ShopClockInfo,
): { periodStart: string; periodEnd: string } {
  const weekDelta = (clock.dow - settings.week_start_day + 7) % 7;
  const thisWeekStart = addCalendarDays(clock.localToday, -weekDelta);

  if (preset === 'THIS_WEEK') {
    return { periodStart: thisWeekStart, periodEnd: addCalendarDays(thisWeekStart, 6) };
  }
  if (preset === 'LAST_WEEK') {
    const start = addCalendarDays(thisWeekStart, -7);
    return { periodStart: start, periodEnd: addCalendarDays(start, 6) };
  }

  const isPrev = preset === 'PREVIOUS_PERIOD';
  switch (settings.cadence) {
    case 'WEEKLY': {
      const start = isPrev ? addCalendarDays(thisWeekStart, -7) : thisWeekStart;
      return { periodStart: start, periodEnd: addCalendarDays(start, 6) };
    }
    case 'BIWEEKLY': {
      const anchor = settings.biweekly_anchor_date ?? '2024-01-01';
      const diff = calendarDaysBetween(anchor, clock.localToday);
      const idx = Math.floor(diff / 14) - (isPrev ? 1 : 0);
      const start = addCalendarDays(anchor, idx * 14);
      return { periodStart: start, periodEnd: addCalendarDays(start, 13) };
    }
    case 'SEMI_MONTHLY': {
      const [yStr, mStr, dStr] = clock.localToday.split('-');
      let year = Number(yStr);
      let month = Number(mStr);
      const day = Number(dStr);
      let firstHalf = day <= 15;
      if (isPrev) {
        if (firstHalf) {
          month -= 1;
          if (month < 1) {
            month = 12;
            year -= 1;
          }
          firstHalf = false;
        } else {
          firstHalf = true;
        }
      }
      const mm = String(month).padStart(2, '0');
      const lastDay = String(daysInMonth(year, month)).padStart(2, '0');
      if (firstHalf) {
        return { periodStart: `${year}-${mm}-01`, periodEnd: `${year}-${mm}-15` };
      }
      return { periodStart: `${year}-${mm}-16`, periodEnd: `${year}-${mm}-${lastDay}` };
    }
    case 'MONTHLY': {
      const [yStr, mStr] = clock.localToday.split('-');
      let year = Number(yStr);
      let month = Number(mStr) - (isPrev ? 1 : 0);
      if (month < 1) {
        month = 12;
        year -= 1;
      }
      const mm = String(month).padStart(2, '0');
      const lastDay = String(daysInMonth(year, month)).padStart(2, '0');
      return { periodStart: `${year}-${mm}-01`, periodEnd: `${year}-${mm}-${lastDay}` };
    }
  }
}

async function loadShopClock(client: PoolClient, shopId: string): Promise<ShopClockInfo> {
  const res = await client.query<{
    timezone: string;
    local_today: string;
    dow: number;
  }>(
    `SELECT COALESCE(NULLIF(btrim(timezone), ''), 'America/Los_Angeles') AS timezone,
            to_char((now() AT TIME ZONE COALESCE(NULLIF(btrim(timezone), ''), 'America/Los_Angeles'))::date, 'YYYY-MM-DD') AS local_today,
            EXTRACT(DOW FROM (now() AT TIME ZONE COALESCE(NULLIF(btrim(timezone), ''), 'America/Los_Angeles')))::int AS dow
     FROM shops
     WHERE id = $1
     LIMIT 1`,
    [shopId],
  );
  const row = res.rows[0];
  return {
    timezone: row?.timezone ?? 'America/Los_Angeles',
    localToday: row?.local_today ?? new Date().toISOString().slice(0, 10),
    dow: Number(row?.dow ?? 1),
  };
}

async function loadShopPayrollSettings(
  client: PoolClient,
  shopId: string,
): Promise<{ settings: ShopPayrollV126Settings; timezone: string }> {
  const { timezone, policy } = await loadPtoPolicyForShop(client, shopId);
  const res = await client.query<Record<string, unknown>>(
    `SELECT * FROM shop_payroll_settings WHERE shop_id = $1 LIMIT 1`,
    [shopId],
  );
  const row = res.rows[0];
  const base = ShopPayrollSettingsSchema.parse(
    row
      ? {
          shop_id: row.shop_id,
          cadence: row.cadence,
          week_start_day: Number(row.week_start_day),
          biweekly_anchor_date: row.biweekly_anchor_date
            ? toDateStr(row.biweekly_anchor_date as string | Date)
            : null,
          overtime_threshold_minutes: Number(row.overtime_threshold_minutes),
          overtime_multiplier_bps: Number(row.overtime_multiplier_bps),
          ca_226_2_enabled: Boolean(row.ca_226_2_enabled),
          minimum_wage_cents: toSafeNumber(row.minimum_wage_cents as string | number),
          flag_attribution_mode: row.flag_attribution_mode,
          default_export_provider: row.default_export_provider,
          adp_company_code: row.adp_company_code ?? null,
          adp_batch_id: row.adp_batch_id ?? null,
          created_at: toIso(row.created_at as Date | string),
          updated_at: toIso(row.updated_at as Date | string),
        }
      : { shop_id: shopId },
  );

  const settings = ShopPayrollV126SettingsSchema.parse({
    shop_id: base.shop_id,
    cadence: base.cadence,
    week_start_day: base.week_start_day,
    biweekly_anchor_date: base.biweekly_anchor_date,
    overtime_threshold_minutes: base.overtime_threshold_minutes,
    overtime_multiplier_bps: base.overtime_multiplier_bps,
    ca_226_2_enabled: base.ca_226_2_enabled,
    minimum_wage_cents: base.minimum_wage_cents,
    flag_attribution_mode: base.flag_attribution_mode,
    default_export_provider: base.default_export_provider,
    adp_company_code: base.adp_company_code,
    adp_batch_id: base.adp_batch_id,
    workweek_days: policy.workweek_days,
    payday_offset_days: policy.payday_offset_days,
    prep_cutoff_day: policy.prep_cutoff_day,
    sick_frontload_minutes: policy.sick_frontload_minutes,
    sick_reset_month: policy.sick_reset_month,
    sick_reset_day: policy.sick_reset_day,
    sick_allow_rollover: policy.sick_allow_rollover,
    sick_waiting_period_days: policy.sick_waiting_period_days,
    vacation_milestones: policy.vacation_milestones,
    vacation_cap_multiplier_bps: policy.vacation_cap_multiplier_bps,
    adp_sick_code: policy.adp_sick_code,
    adp_vacation_code: policy.adp_vacation_code,
    updated_at: base.updated_at ?? new Date().toISOString(),
  });
  return { settings, timezone };
}

function parseEfficiencyTiers(raw: unknown): EfficiencyTier[] {
  if (!Array.isArray(raw)) return [];
  const out: EfficiencyTier[] = [];
  for (const item of raw) {
    const parsed = EfficiencyTierSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function parseCommissionTiers(raw: unknown): CommissionTier[] {
  if (!Array.isArray(raw)) return [];
  const out: CommissionTier[] = [];
  for (const item of raw) {
    const parsed = CommissionTierSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function mapUserPlanRow(shopId: string, row: ActiveUserWithPlanRow) {
  const userHourly = toBigInt(row.user_hourly_cents);
  const userFlat = toBigInt(row.user_flat_cents);
  const inferredType: PayPlanType =
    row.pay_plan_type ?? (userFlat > 0n ? 'FLAT_RATE' : 'HOURLY');
  const hourlyCents =
    row.hourly_rate_cents !== null ? toSafeNumber(row.hourly_rate_cents) : toSafeNumber(userHourly);
  const flatCents =
    row.flat_rate_cents !== null ? toSafeNumber(row.flat_rate_cents) : toSafeNumber(userFlat);

  return {
    id: row.plan_id,
    shop_id: shopId,
    user_id: row.user_id,
    employee_name: row.full_name,
    employee_email: row.email,
    role_code: row.role_code,
    has_explicit_plan: row.plan_id !== null,
    pay_plan_type: inferredType,
    hourly_rate_cents: hourlyCents,
    flat_rate_cents: flatCents,
    non_productive_rate_cents:
      row.non_productive_rate_cents !== null ? toSafeNumber(row.non_productive_rate_cents) : 0,
    guarantee_hours_hundredths: row.guarantee_hours_hundredths ?? 0,
    guarantee_floor_cents:
      row.guarantee_floor_cents !== null ? toSafeNumber(row.guarantee_floor_cents) : 0,
    period_salary_cents:
      row.period_salary_cents !== null ? toSafeNumber(row.period_salary_cents) : 0,
    efficiency_tiers: parseEfficiencyTiers(row.efficiency_tiers_jsonb),
    commission_basis: row.commission_basis ?? null,
    commission_scope: row.commission_scope ?? 'ADVISOR_OWN_ROS',
    commission_rate_bps: row.commission_rate_bps ?? 0,
    commission_tiers: parseCommissionTiers(row.commission_tiers_jsonb),
    min_gp_gate_bps: row.min_gp_gate_bps ?? 0,
    period_draw_cents:
      row.period_draw_cents !== null ? toSafeNumber(row.period_draw_cents) : 0,
    payroll_external_id: row.payroll_external_id ?? null,
    effective_from: row.effective_from ? toDateStr(row.effective_from) : null,
    notes: row.notes ?? null,
    updated_at: toIsoOrNull(row.plan_updated_at),
  };
}

async function listActiveUsersWithPlans(
  client: PoolClient,
  shopId: string,
): Promise<ActiveUserWithPlanRow[]> {
  const res = await client.query<ActiveUserWithPlanRow>(
    `SELECT DISTINCT ON (u.id)
            u.id AS user_id,
            u.full_name,
            u.email,
            r.code AS role_code,
            u.hourly_base_rate_cents::text AS user_hourly_cents,
            u.flat_rate_cents::text AS user_flat_cents,
            epp.id AS plan_id,
            epp.pay_plan_type,
            epp.hourly_rate_cents::text AS hourly_rate_cents,
            epp.flat_rate_cents::text AS flat_rate_cents,
            epp.non_productive_rate_cents::text AS non_productive_rate_cents,
            epp.guarantee_hours_hundredths,
            epp.guarantee_floor_cents::text AS guarantee_floor_cents,
            epp.period_salary_cents::text AS period_salary_cents,
            epp.efficiency_tiers_jsonb,
            epp.commission_basis,
            epp.commission_scope,
            epp.commission_rate_bps,
            epp.commission_tiers_jsonb,
            epp.min_gp_gate_bps,
            epp.period_draw_cents::text AS period_draw_cents,
            epp.payroll_external_id,
            epp.effective_from,
            epp.notes,
            epp.created_at AS plan_created_at,
            epp.updated_at AS plan_updated_at
     FROM user_shop_roles usr
     JOIN users u ON u.id = usr.user_id
     JOIN roles r ON r.id = usr.role_id
     LEFT JOIN employee_pay_plans epp
       ON epp.shop_id = usr.shop_id AND epp.user_id = u.id AND epp.is_active = true
     WHERE usr.shop_id = $1 AND u.is_active = true
     ORDER BY u.id, u.full_name ASC`,
    [shopId],
  );
  return res.rows.sort((a, b) => a.full_name.localeCompare(b.full_name));
}

function formatPeriodRow(row: Record<string, unknown>): PayrollPeriod {
  return PayrollPeriodSchema.parse({
    id: row.id,
    shop_id: row.shop_id,
    cadence: row.cadence,
    period_start: toDateStr(row.period_start as Date | string),
    period_end: toDateStr(row.period_end as Date | string),
    period_start_at: toIso(row.period_start_at as Date | string),
    period_end_at: toIso(row.period_end_at as Date | string),
    status: row.status,
    employee_count: Number(row.employee_count),
    total_flagged_hours: Number(row.total_flagged_hours),
    total_clocked_minutes: Number(row.total_clocked_minutes),
    total_gross_cents: toSafeNumber(row.total_gross_cents as string | number),
    payroll_disclaimer: String(row.payroll_disclaimer),
    approved_by_user_id: (row.approved_by_user_id as string | null) ?? null,
    approved_at: toIsoOrNull(row.approved_at as Date | string | null),
    locked_by_user_id: (row.locked_by_user_id as string | null) ?? null,
    locked_at: toIsoOrNull(row.locked_at as Date | string | null),
    voided_by_user_id: (row.voided_by_user_id as string | null) ?? null,
    voided_at: toIsoOrNull(row.voided_at as Date | string | null),
    void_reason: (row.void_reason as string | null) ?? null,
    last_exported_at: toIsoOrNull(row.last_exported_at as Date | string | null),
    last_export_provider: (row.last_export_provider as string | null) ?? null,
    created_by_user_id: String(row.created_by_user_id),
    created_at: toIso(row.created_at as Date | string),
    updated_at: toIso(row.updated_at as Date | string),
  });
}

type PayrollPeriodLineWithPto = PayrollPeriodLine & {
  sick_minutes_used: number;
  vacation_minutes_used: number;
  sick_pay_cents: number;
  vacation_pay_cents: number;
};

type PayrollPeriodDetailWithPto = Omit<PayrollPeriodDetailResponse, 'lines'> & {
  lines: PayrollPeriodLineWithPto[];
};

function formatPeriodLineRow(row: Record<string, unknown>): PayrollPeriodLineWithPto {
  const rawBreakdown = Array.isArray(row.job_breakdown_jsonb) ? row.job_breakdown_jsonb : [];
  const jobBreakdown = rawBreakdown.map((item) => PayrollPeriodLineJobBreakdownSchema.parse(item));

  const base = PayrollPeriodLineSchema.parse({
    id: row.id,
    shop_id: row.shop_id,
    payroll_period_id: row.payroll_period_id,
    user_id: row.user_id,
    status: row.status,
    employee_name: String(row.employee_name),
    employee_email: String(row.employee_email),
    role_code: String(row.role_code),
    payroll_external_id: (row.payroll_external_id as string | null) ?? null,
    pay_plan_type: row.pay_plan_type,
    plan_snapshot:
      row.plan_snapshot_jsonb &&
      typeof row.plan_snapshot_jsonb === 'object' &&
      !Array.isArray(row.plan_snapshot_jsonb)
        ? (row.plan_snapshot_jsonb as Record<string, unknown>)
        : {},
    billed_hours: Number(row.billed_hours),
    flagged_hours: Number(row.flagged_hours),
    productive_minutes: Number(row.productive_minutes),
    non_productive_minutes: Number(row.non_productive_minutes),
    rest_break_minutes: Number(row.rest_break_minutes),
    unpaid_meal_minutes: Number(row.unpaid_meal_minutes),
    regular_minutes: Number(row.regular_minutes),
    overtime_minutes: Number(row.overtime_minutes),
    efficiency_bps: Number(row.efficiency_bps),
    piece_earnings_cents: toSafeNumber(row.piece_earnings_cents as string | number),
    hourly_earnings_cents: toSafeNumber(row.hourly_earnings_cents as string | number),
    overtime_earnings_cents: toSafeNumber(row.overtime_earnings_cents as string | number),
    guarantee_topup_cents: toSafeNumber(row.guarantee_topup_cents as string | number),
    efficiency_bonus_cents: toSafeNumber(row.efficiency_bonus_cents as string | number),
    salary_cents: toSafeNumber(row.salary_cents as string | number),
    commission_basis_cents: toSafeNumber(row.commission_basis_cents as string | number),
    realized_gp_bps: Number(row.realized_gp_bps),
    commission_cents: toSafeNumber(row.commission_cents as string | number),
    draw_topup_cents: toSafeNumber(row.draw_topup_cents as string | number),
    non_productive_pay_cents: toSafeNumber(row.non_productive_pay_cents as string | number),
    rest_break_pay_cents: toSafeNumber(row.rest_break_pay_cents as string | number),
    adjustment_cents: toSafeNumber(row.adjustment_cents as string | number),
    adjustment_hours: Number(row.adjustment_hours),
    adjustment_reason: (row.adjustment_reason as string | null) ?? null,
    adjusted_by_user_id: (row.adjusted_by_user_id as string | null) ?? null,
    adjusted_at: toIsoOrNull(row.adjusted_at as Date | string | null),
    gross_pay_cents: toSafeNumber(row.gross_pay_cents as string | number),
    job_breakdown: jobBreakdown,
    created_at: toIso(row.created_at as Date | string),
    updated_at: toIso(row.updated_at as Date | string),
  });

  return {
    ...base,
    sick_minutes_used: Math.max(0, Number(row.sick_minutes_used ?? 0)),
    vacation_minutes_used: Math.max(0, Number(row.vacation_minutes_used ?? 0)),
    sick_pay_cents: toSafeNumber((row.sick_pay_cents as string | number | undefined) ?? 0),
    vacation_pay_cents: toSafeNumber((row.vacation_pay_cents as string | number | undefined) ?? 0),
  };
}

async function queryOpenTimersInWindow(
  client: PoolClient,
  shopId: string,
  periodStartAtIso: string,
  periodEndAtIso: string,
) {
  const res = await client.query<{
    id: string;
    tech_user_id: string;
    tech_name: string;
    entry_kind: string;
    started_at: Date | string;
  }>(
    `SELECT t.id, t.tech_user_id, u.full_name AS tech_name, t.entry_kind, t.started_at
     FROM tech_time_entries t
     JOIN users u ON u.id = t.tech_user_id
     WHERE t.shop_id = $1
       AND t.ended_at IS NULL
       AND t.started_at >= $2::timestamptz
       AND t.started_at < $3::timestamptz
       AND t.entry_kind IN ('JOB_WORK', 'SHIFT_CLOCK', 'NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK')
     ORDER BY t.started_at ASC`,
    [shopId, periodStartAtIso, periodEndAtIso],
  );
  return res.rows.map((r) => ({
    id: r.id,
    tech_user_id: r.tech_user_id,
    tech_name: r.tech_name,
    entry_kind: r.entry_kind,
    started_at: toIso(r.started_at),
  }));
}

async function loadPeriodDetail(
  client: PoolClient,
  shopId: string,
  periodId: string,
): Promise<PayrollPeriodDetailWithPto> {
  const pRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM payroll_periods WHERE shop_id = $1 AND id = $2 LIMIT 1`,
    [shopId, periodId],
  );
  const pRow = pRes.rows[0];
  if (!pRow) {
    throw new ApiError(404, 'PAYROLL_PERIOD_NOT_FOUND', 'Payroll period not found');
  }
  const period = formatPeriodRow(pRow);

  const lRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM payroll_period_lines
     WHERE shop_id = $1 AND payroll_period_id = $2
     ORDER BY employee_name ASC`,
    [shopId, periodId],
  );
  const lines = lRes.rows.map(formatPeriodLineRow);

  const openTimers = await queryOpenTimersInWindow(
    client,
    shopId,
    period.period_start_at,
    period.period_end_at,
  );

  const unflaggedRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM jobs j
     JOIN repair_orders ro ON ro.id = j.ro_id
     WHERE j.shop_id = $1
       AND j.work_status = 'COMPLETED'
       AND ro.lane_status <> 'VOIDED'
       AND j.updated_at >= $2::timestamptz
       AND j.updated_at < $3::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM tech_time_entries t
         WHERE t.shop_id = j.shop_id
           AND t.job_id = j.id
           AND t.entry_kind IN ('FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')
       )`,
    [shopId, period.period_start_at, period.period_end_at],
  );

  const parsed = PayrollPeriodDetailResponseSchema.parse({
    period,
    lines,
    readiness: {
      open_timers_count: openTimers.length,
      open_timers: openTimers,
      unflagged_completed_jobs_count: Number(unflaggedRes.rows[0]?.cnt ?? 0),
    },
    payroll_disclaimer: period.payroll_disclaimer,
    payrollDisclaimer: period.payroll_disclaimer,
  });

  return {
    ...parsed,
    lines,
  };
}

function buildEmployeePlanSnapshot(
  mapped: ReturnType<typeof mapUserPlanRow>,
  settings: ShopPayrollSettings,
): Record<string, unknown> {
  return {
    pay_plan_type: mapped.pay_plan_type,
    hourly_rate_cents: mapped.hourly_rate_cents,
    flat_rate_cents: mapped.flat_rate_cents,
    non_productive_rate_cents: mapped.non_productive_rate_cents,
    guarantee_hours_hundredths: mapped.guarantee_hours_hundredths,
    guarantee_floor_cents: mapped.guarantee_floor_cents,
    period_salary_cents: mapped.period_salary_cents,
    efficiency_tiers: mapped.efficiency_tiers,
    commission_basis: mapped.commission_basis,
    commission_scope: mapped.commission_scope,
    commission_rate_bps: mapped.commission_rate_bps,
    commission_tiers: mapped.commission_tiers,
    min_gp_gate_bps: mapped.min_gp_gate_bps,
    period_draw_cents: mapped.period_draw_cents,
    payroll_external_id: mapped.payroll_external_id,
    overtime_threshold_minutes: settings.overtime_threshold_minutes,
    overtime_multiplier_bps: settings.overtime_multiplier_bps,
    ca_226_2_enabled: settings.ca_226_2_enabled,
    minimum_wage_cents: settings.minimum_wage_cents,
  };
}

function computeLineFromSnapshot(params: {
  snapshot: Record<string, unknown>;
  rawFlaggedHoursHundredths: bigint;
  billedHoursHundredths: bigint;
  productiveMinutes: bigint;
  nonProductiveMinutes: bigint;
  restBreakMinutes: bigint;
  unpaidMealMinutes: bigint;
  sickMinutesUsed?: bigint;
  vacationMinutesUsed?: bigint;
  ptoHourlyRateCents?: bigint;
  commissionMetrics?: {
    basisCents: bigint;
    realizedGpBps: bigint;
    commissionCents: bigint;
  };
  adjustmentCents: bigint;
  adjustmentHoursHundredths: bigint;
  adjustmentReason: string | null;
}) {
  const s = params.snapshot;
  const effTiers = parseEfficiencyTiers(s.efficiency_tiers).map((t) => ({
    minEfficiencyBps: BigInt(t.min_efficiency_bps),
    bonusMode: t.bonus_mode,
    bonusPerFlaggedHourCents: BigInt(t.bonus_per_flagged_hour_cents),
    flatBonusCents: BigInt(t.flat_bonus_cents),
    minClockedMinutes: BigInt(t.min_clocked_minutes),
  }));
  const hourly = BigInt(Math.max(0, Number(s.hourly_rate_cents ?? 0)));
  const flat = BigInt(Math.max(0, Number(s.flat_rate_cents ?? 0)));
  const minWage = BigInt(Math.max(0, Number(s.minimum_wage_cents ?? 1650)));
  const ptoRate =
    params.ptoHourlyRateCents ??
    (hourly > 0n ? hourly : flat > minWage ? flat : minWage);

  return calculateEmployeePayrollLine({
    payPlanType: PayPlanTypeSchema.parse(s.pay_plan_type),
    rawFlaggedHoursHundredths: params.rawFlaggedHoursHundredths,
    billedHoursHundredths: params.billedHoursHundredths,
    productiveMinutes: params.productiveMinutes,
    nonProductiveMinutes: params.nonProductiveMinutes,
    restBreakMinutes: params.restBreakMinutes,
    unpaidMealMinutes: params.unpaidMealMinutes,
    sickMinutesUsed: params.sickMinutesUsed ?? 0n,
    vacationMinutesUsed: params.vacationMinutesUsed ?? 0n,
    ptoHourlyRateCents: ptoRate,
    hourlyRateCents: hourly,
    flatRateCents: flat,
    nonProductiveRateCents: BigInt(Math.max(0, Number(s.non_productive_rate_cents ?? 0))),
    guaranteeHoursHundredths: BigInt(Math.max(0, Number(s.guarantee_hours_hundredths ?? 0))),
    guaranteeFloorCents: BigInt(Math.max(0, Number(s.guarantee_floor_cents ?? 0))),
    periodSalaryCents: BigInt(Math.max(0, Number(s.period_salary_cents ?? 0))),
    efficiencyTiers: effTiers,
    overtimeThresholdMinutes: BigInt(Math.max(0, Number(s.overtime_threshold_minutes ?? 2400))),
    overtimeMultiplierBps: BigInt(Math.max(10000, Number(s.overtime_multiplier_bps ?? 15000))),
    ca2262Enabled: s.ca_226_2_enabled !== false,
    minimumWageCents: minWage,
    commissionMetrics: params.commissionMetrics,
    periodDrawCents: BigInt(Math.max(0, Number(s.period_draw_cents ?? 0))),
    adjustmentCents: params.adjustmentCents,
    adjustmentHoursHundredths: params.adjustmentHoursHundredths,
    adjustmentReason: params.adjustmentReason,
  });
}

async function computeAndPopulateDraftLines(
  client: PoolClient,
  shopId: string,
  periodId: string,
  periodStart: string,
  periodEnd: string,
  periodStartAtIso: string,
  periodEndAtIso: string,
  settings: ShopPayrollV126Settings,
  existingAdjustmentsByUser: ReadonlyMap<
    string,
    {
      adjustmentCents: bigint;
      adjustmentHoursHundredths: bigint;
      adjustmentReason: string | null;
      adjustedByUserId: string | null;
      adjustedAt: string | null;
    }
  >,
): Promise<void> {
  const usersWithPlans = await listActiveUsersWithPlans(client, shopId);

  const ptoRes = await client.query<{
    user_id: string;
    pto_type: string;
    requested_minutes: number;
  }>(
    `SELECT user_id, pto_type, requested_minutes
     FROM pto_requests
     WHERE shop_id = $1
       AND pto_type IN ('SICK', 'VACATION')
       AND (status = 'APPROVED' OR (status = 'APPLIED' AND applied_payroll_period_id = $2))
       AND start_date >= $3::date
       AND start_date <= $4::date`,
    [shopId, periodId, periodStart, periodEnd],
  );
  const ptoMinutesByUser = new Map<string, { sick: bigint; vacation: bigint }>();
  for (const r of ptoRes.rows) {
    const prev = ptoMinutesByUser.get(r.user_id) ?? { sick: 0n, vacation: 0n };
    const mins = BigInt(Math.max(0, Number(r.requested_minutes ?? 0)));
    if (r.pto_type === 'SICK') prev.sick += mins;
    else if (r.pto_type === 'VACATION') prev.vacation += mins;
    ptoMinutesByUser.set(r.user_id, prev);
  }

  const timeEntriesRes = await client.query<{
    tech_user_id: string;
    entry_kind: string;
    ro_id: string | null;
    ro_number: number | null;
    ro_lane_status: string | null;
    job_id: string | null;
    job_title: string | null;
    job_updated_at: Date | string | null;
    year: number | null;
    make: string | null;
    model: string | null;
    clocked_minutes: number;
    flagged_hours: string;
    override_reason: string | null;
    started_at: Date | string;
    ended_at: Date | string | null;
  }>(
    `SELECT t.tech_user_id, t.entry_kind, t.ro_id, ro.ro_number, ro.lane_status AS ro_lane_status,
            t.job_id, j.title AS job_title, j.updated_at AS job_updated_at,
            v.year, v.make, v.model,
            t.clocked_minutes, t.flagged_hours, t.override_reason, t.started_at, t.ended_at
     FROM tech_time_entries t
     LEFT JOIN repair_orders ro ON ro.id = t.ro_id
     LEFT JOIN vehicles v ON v.id = ro.vehicle_id
     LEFT JOIN jobs j ON j.id = t.job_id
     WHERE t.shop_id = $1
       AND t.started_at >= $2::timestamptz
       AND t.started_at < $3::timestamptz
       AND (t.pay_period_id IS NULL OR t.pay_period_id = $4)
     ORDER BY t.started_at ASC`,
    [shopId, periodStartAtIso, periodEndAtIso, periodId],
  );

  const billedRes = await client.query<{
    tech_id: string;
    billed_hours: string;
  }>(
    `SELECT COALESCE(li.tech_user_id, j.tech_user_id) AS tech_id,
            COALESCE(SUM(li.billed_hours), 0)::text AS billed_hours
     FROM line_items li
     JOIN jobs j ON j.id = li.job_id
     JOIN repair_orders ro ON ro.id = li.ro_id
     WHERE li.shop_id = $1
       AND ro.lane_status <> 'VOIDED'
       AND j.approval_status <> 'DECLINED'
       AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
       AND COALESCE(li.tech_user_id, j.tech_user_id) IS NOT NULL
       AND ro.updated_at >= $2::timestamptz
       AND ro.updated_at < $3::timestamptz
     GROUP BY COALESCE(li.tech_user_id, j.tech_user_id)`,
    [shopId, periodStartAtIso, periodEndAtIso],
  );

  const billedByTech = new Map<string, bigint>();
  for (const r of billedRes.rows) {
    billedByTech.set(r.tech_id, hoursToHundredths(r.billed_hours));
  }

  // Load job billed_hours lookup for breakdown display
  const jobIds = Array.from(
    new Set(
      timeEntriesRes.rows
        .map((r) => r.job_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );
  const jobBilledMap = new Map<string, number>();
  if (jobIds.length > 0) {
    const jbRes = await client.query<{ job_id: string; billed_hours: string }>(
      `SELECT job_id, COALESCE(SUM(billed_hours), 0)::text AS billed_hours
       FROM line_items
       WHERE shop_id = $1
         AND job_id = ANY($2::uuid[])
         AND line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
       GROUP BY job_id`,
      [shopId, jobIds],
    );
    for (const r of jbRes.rows) {
      jobBilledMap.set(r.job_id, Number(r.billed_hours));
    }
  }

  // Load finalized non-voided invoices in period window once (only if any user uses commission)
  const needsCommission = usersWithPlans.some(
    (u) =>
      (u.pay_plan_type === 'SALARY_PLUS_COMMISSION' || u.pay_plan_type === 'COMMISSION_ONLY') &&
      u.commission_basis !== null,
  );

  interface InvoiceLineDbRow {
    invoice_id: string;
    ro_id: string;
    advisor_user_id: string | null;
    line_type: string;
    line_subtotal_cents: string;
    discount_cents: string;
    discount_tax_scope: DiscountTaxScope | null;
    qty: string;
    unit_cost_cents: string;
    approval_status: string;
    line_tech_id: string | null;
    job_tech_id: string | null;
  }

  let invoiceLines: InvoiceLineDbRow[] = [];
  let creditMemoRows: Array<{
    invoice_id: string;
    advisor_user_id: string | null;
    subtotal_cents: string;
    core_return_id: string | null;
  }> = [];

  if (needsCommission) {
    const invLinesRes = await client.query<InvoiceLineDbRow>(
      `SELECT i.id AS invoice_id, i.ro_id, ro.advisor_user_id,
              li.line_type, li.line_subtotal_cents::text, li.discount_cents::text,
              li.discount_tax_scope, li.qty::text, li.unit_cost_cents::text,
              j.approval_status, li.tech_user_id AS line_tech_id, j.tech_user_id AS job_tech_id
       FROM invoices i
       JOIN repair_orders ro ON ro.id = i.ro_id
       JOIN line_items li ON li.ro_id = i.ro_id
       JOIN jobs j ON j.id = li.job_id
       WHERE i.shop_id = $1
         AND i.status <> 'VOIDED'
         AND ro.lane_status <> 'VOIDED'
         AND i.finalized_at >= $2::timestamptz
         AND i.finalized_at < $3::timestamptz`,
      [shopId, periodStartAtIso, periodEndAtIso],
    );
    invoiceLines = invLinesRes.rows;

    const cmRes = await client.query<{
      invoice_id: string;
      advisor_user_id: string | null;
      subtotal_cents: string;
      core_return_id: string | null;
    }>(
      `SELECT cm.invoice_id, ro.advisor_user_id, cm.subtotal_cents::text, cm.core_return_id
       FROM credit_memos cm
       JOIN invoices i ON i.id = cm.invoice_id
       JOIN repair_orders ro ON ro.id = i.ro_id
       WHERE cm.shop_id = $1
         AND i.status <> 'VOIDED'
         AND cm.created_at >= $2::timestamptz
         AND cm.created_at < $3::timestamptz`,
      [shopId, periodStartAtIso, periodEndAtIso],
    );
    creditMemoRows = cmRes.rows;
  }

  let totalFlaggedHundredths = 0n;
  let totalClockedMinutes = 0n;
  let totalGrossCents = 0n;
  let employeeCount = 0;

  for (const userRow of usersWithPlans) {
    const userEntries = timeEntriesRes.rows.filter((t) => t.tech_user_id === userRow.user_id);
    const userPto = ptoMinutesByUser.get(userRow.user_id) ?? { sick: 0n, vacation: 0n };
    const hasActivity =
      userEntries.length > 0 ||
      billedByTech.has(userRow.user_id) ||
      userRow.plan_id !== null ||
      userRow.role_code === 'TECH' ||
      userPto.sick > 0n ||
      userPto.vacation > 0n ||
      existingAdjustmentsByUser.has(userRow.user_id);

    if (!hasActivity) continue;

    const mapped = mapUserPlanRow(shopId, userRow);
    const snapshot = buildEmployeePlanSnapshot(mapped, settings);
    const flatRateBig = BigInt(Math.max(0, mapped.flat_rate_cents));

    let productiveMinutes = 0n;
    let nonProductiveMinutes = 0n;
    let restBreakMinutes = 0n;
    let unpaidMealMinutes = 0n;
    let rawFlaggedHundredths = 0n;
    const jobBreakdown: PayrollPeriodLineJobBreakdown[] = [];

    for (const e of userEntries) {
      if (e.entry_kind === 'JOB_WORK' || e.entry_kind === 'SHIFT_CLOCK') {
        productiveMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
      } else if (e.entry_kind === 'NON_PRODUCTIVE_BREAK') {
        nonProductiveMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
      } else if (e.entry_kind === 'REST_BREAK') {
        restBreakMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
      } else if (e.entry_kind === 'MEAL_BREAK') {
        unpaidMealMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
      } else if (e.entry_kind === 'FLAT_RATE_FLAG' || e.entry_kind === 'FLAG_ADJUSTMENT') {
        if (e.ro_lane_status === 'VOIDED') continue;
        if (
          settings.flag_attribution_mode === 'REQUIRE_INVOICED' &&
          e.ro_lane_status !== 'INVOICED' &&
          e.ro_lane_status !== 'CLOSED'
        ) {
          continue;
        }
        const hrsHundredths = hoursToHundredths(e.flagged_hours);
        rawFlaggedHundredths += hrsHundredths;

        const isPiece =
          mapped.pay_plan_type === 'FLAT_RATE' ||
          mapped.pay_plan_type === 'FLAT_RATE_WITH_GUARANTEE';
        const lineEarnCents = isPiece
          ? mulDivHalfUp(maxBigInt(0n, hrsHundredths), flatRateBig, 100n)
          : 0n;

        const vehLabel = [e.year, e.make, e.model].filter(Boolean).join(' ') || 'Vehicle';
        jobBreakdown.push(
          PayrollPeriodLineJobBreakdownSchema.parse({
            ...(e.ro_id ? { ro_id: e.ro_id } : {}),
            ro_number: e.ro_number ?? 'Manual',
            ...(e.job_id ? { job_id: e.job_id } : {}),
            vehicle_label: vehLabel,
            job_title: e.job_title ?? (e.override_reason || 'Flagged Hours'),
            completed_at: toIsoOrNull(e.job_updated_at ?? e.ended_at ?? e.started_at),
            billed_hours: e.job_id ? (jobBilledMap.get(e.job_id) ?? Number(hrsHundredths) / 100) : 0,
            flagged_hours: Number(hrsHundredths) / 100,
            line_earnings_cents: toSafeNumber(lineEarnCents),
            override_reason: e.override_reason ?? null,
          }),
        );
      }
    }

    rawFlaggedHundredths = maxBigInt(0n, rawFlaggedHundredths);
    const billedHundredths = billedByTech.get(userRow.user_id) ?? rawFlaggedHundredths;

    let commissionMetrics:
      | { basisCents: bigint; realizedGpBps: bigint; commissionCents: bigint }
      | undefined;

    if (
      (mapped.pay_plan_type === 'SALARY_PLUS_COMMISSION' ||
        mapped.pay_plan_type === 'COMMISSION_ONLY') &&
      mapped.commission_basis !== null
    ) {
      const scope = mapped.commission_scope;
      const scopedLines = invoiceLines.filter((l) => {
        if (scope === 'SHOP_WIDE') return true;
        if (scope === 'ADVISOR_OWN_ROS') return l.advisor_user_id === userRow.user_id;
        return (l.line_tech_id ?? l.job_tech_id) === userRow.user_id;
      });
      const sourceLines: CommissionSourceLine[] = scopedLines.map((l) => {
        const lt = l.line_type.toUpperCase();
        const normalizedType =
          lt === 'REPAIR_LABOR' || lt === 'DIAGNOSTIC_LABOR'
            ? 'LABOR'
            : lt === 'PART'
              ? 'PART'
              : lt === 'CORE_DEPOSIT'
                ? 'CORE_DEPOSIT'
                : lt === 'DISCOUNT'
                  ? 'DISCOUNT'
                  : 'OTHER';
        const extendedPriceCents =
          normalizedType === 'DISCOUNT'
            ? toBigInt(l.discount_cents || l.line_subtotal_cents)
            : toBigInt(l.line_subtotal_cents);
        const qtyMicro = qtyToMicro(l.qty);
        const unitCost = toBigInt(l.unit_cost_cents);
        const costCents = mulDivHalfUp(qtyMicro, unitCost, 10_000n);
        return {
          lineType: normalizedType,
          extendedPriceCents,
          costCents,
          discountTaxScope: l.discount_tax_scope ?? undefined,
          isDeclinedJob: l.approval_status === 'DECLINED',
        };
      });

      const scopedInvoiceIds = new Set(scopedLines.map((l) => l.invoice_id));
      const scopedMemos: CommissionCreditMemoInput[] = creditMemoRows
        .filter((cm) => {
          if (scope === 'SHOP_WIDE') return true;
          if (scope === 'ADVISOR_OWN_ROS') return cm.advisor_user_id === userRow.user_id;
          return scopedInvoiceIds.has(cm.invoice_id);
        })
        .map((cm) => ({
          amountCents: toBigInt(cm.subtotal_cents),
          isCoreMemo: cm.core_return_id !== null,
        }));

      const commRes = calculateCommissionMetrics({
        basis: mapped.commission_basis,
        scope,
        baseRateBps: BigInt(mapped.commission_rate_bps),
        tiers: mapped.commission_tiers.map((t) => ({
          minGpBps: BigInt(t.min_gp_bps),
          rateBps: BigInt(t.rate_bps),
        })),
        minGpGateBps: BigInt(mapped.min_gp_gate_bps),
        lines: sourceLines,
        creditMemos: scopedMemos,
      });

      commissionMetrics = {
        basisCents: commRes.basisCents,
        realizedGpBps: commRes.realizedGpBps,
        commissionCents: commRes.commissionCents,
      };
    }

    const adj = existingAdjustmentsByUser.get(userRow.user_id);
    const adjCents = adj?.adjustmentCents ?? 0n;
    const adjHoursHundredths = adj?.adjustmentHoursHundredths ?? 0n;
    const adjReason = adj?.adjustmentReason ?? null;

    const computed = computeLineFromSnapshot({
      snapshot,
      rawFlaggedHoursHundredths: rawFlaggedHundredths,
      billedHoursHundredths: billedHundredths,
      productiveMinutes,
      nonProductiveMinutes,
      restBreakMinutes,
      unpaidMealMinutes,
      sickMinutesUsed: userPto.sick,
      vacationMinutesUsed: userPto.vacation,
      commissionMetrics,
      adjustmentCents: adjCents,
      adjustmentHoursHundredths: adjHoursHundredths,
      adjustmentReason: adjReason,
    });

    await client.query(
      `INSERT INTO payroll_period_lines (
         shop_id, payroll_period_id, user_id, status,
         employee_name, employee_email, role_code, payroll_external_id,
         pay_plan_type, plan_snapshot_jsonb,
         billed_hours, flagged_hours,
         productive_minutes, non_productive_minutes, rest_break_minutes, unpaid_meal_minutes,
         regular_minutes, overtime_minutes, efficiency_bps,
         piece_earnings_cents, hourly_earnings_cents, overtime_earnings_cents,
         guarantee_topup_cents, efficiency_bonus_cents, salary_cents,
         commission_basis_cents, realized_gp_bps, commission_cents, draw_topup_cents,
         non_productive_pay_cents, rest_break_pay_cents,
         sick_minutes_used, vacation_minutes_used, sick_pay_cents, vacation_pay_cents,
         adjustment_cents, adjustment_hours, adjustment_reason, adjusted_by_user_id, adjusted_at,
         gross_pay_cents, job_breakdown_jsonb
       ) VALUES (
         $1, $2, $3, 'DRAFT',
         $4, $5, $6, $7,
         $8, $9::jsonb,
         $10, $11,
         $12, $13, $14, $15,
         $16, $17, $18,
         $19, $20, $21,
         $22, $23, $24,
         $25, $26, $27, $28,
         $29, $30,
         $38, $39, $40, $41,
         $31, $32, $33, $34, $35,
         $36, $37::jsonb
       )
       ON CONFLICT (shop_id, payroll_period_id, user_id) DO UPDATE SET
         employee_name = EXCLUDED.employee_name,
         employee_email = EXCLUDED.employee_email,
         role_code = EXCLUDED.role_code,
         payroll_external_id = EXCLUDED.payroll_external_id,
         pay_plan_type = EXCLUDED.pay_plan_type,
         plan_snapshot_jsonb = EXCLUDED.plan_snapshot_jsonb,
         billed_hours = EXCLUDED.billed_hours,
         flagged_hours = EXCLUDED.flagged_hours,
         productive_minutes = EXCLUDED.productive_minutes,
         non_productive_minutes = EXCLUDED.non_productive_minutes,
         rest_break_minutes = EXCLUDED.rest_break_minutes,
         unpaid_meal_minutes = EXCLUDED.unpaid_meal_minutes,
         regular_minutes = EXCLUDED.regular_minutes,
         overtime_minutes = EXCLUDED.overtime_minutes,
         efficiency_bps = EXCLUDED.efficiency_bps,
         piece_earnings_cents = EXCLUDED.piece_earnings_cents,
         hourly_earnings_cents = EXCLUDED.hourly_earnings_cents,
         overtime_earnings_cents = EXCLUDED.overtime_earnings_cents,
         guarantee_topup_cents = EXCLUDED.guarantee_topup_cents,
         efficiency_bonus_cents = EXCLUDED.efficiency_bonus_cents,
         salary_cents = EXCLUDED.salary_cents,
         commission_basis_cents = EXCLUDED.commission_basis_cents,
         realized_gp_bps = EXCLUDED.realized_gp_bps,
         commission_cents = EXCLUDED.commission_cents,
         draw_topup_cents = EXCLUDED.draw_topup_cents,
         non_productive_pay_cents = EXCLUDED.non_productive_pay_cents,
         rest_break_pay_cents = EXCLUDED.rest_break_pay_cents,
         sick_minutes_used = EXCLUDED.sick_minutes_used,
         vacation_minutes_used = EXCLUDED.vacation_minutes_used,
         sick_pay_cents = EXCLUDED.sick_pay_cents,
         vacation_pay_cents = EXCLUDED.vacation_pay_cents,
         adjustment_cents = EXCLUDED.adjustment_cents,
         adjustment_hours = EXCLUDED.adjustment_hours,
         adjustment_reason = EXCLUDED.adjustment_reason,
         adjusted_by_user_id = EXCLUDED.adjusted_by_user_id,
         adjusted_at = EXCLUDED.adjusted_at,
         gross_pay_cents = EXCLUDED.gross_pay_cents,
         job_breakdown_jsonb = EXCLUDED.job_breakdown_jsonb,
         updated_at = now()`,
      [
        shopId,
        periodId,
        userRow.user_id,
        mapped.employee_name,
        mapped.employee_email,
        mapped.role_code,
        mapped.payroll_external_id,
        mapped.pay_plan_type,
        JSON.stringify(snapshot),
        formatHundredthsAsDecimal(computed.billedHoursHundredths),
        formatHundredthsAsDecimal(computed.netFlaggedHoursHundredths),
        Number(computed.productiveMinutes),
        Number(computed.nonProductiveMinutes),
        Number(computed.restBreakMinutes),
        Number(computed.unpaidMealMinutes),
        Number(computed.regularMinutes),
        Number(computed.overtimeMinutes),
        Number(computed.efficiencyBps),
        computed.pieceEarningsCents.toString(),
        computed.hourlyEarningsCents.toString(),
        computed.overtimeEarningsCents.toString(),
        computed.guaranteeTopupCents.toString(),
        computed.efficiencyBonusCents.toString(),
        computed.salaryCents.toString(),
        computed.commissionBasisCents.toString(),
        Number(computed.realizedGpBps),
        computed.commissionCents.toString(),
        computed.drawTopupCents.toString(),
        computed.nonProductivePayCents.toString(),
        computed.restBreakPayCents.toString(),
        computed.adjustmentCents.toString(),
        formatHundredthsAsDecimal(computed.adjustmentHoursHundredths),
        adjReason,
        adj?.adjustedByUserId ?? null,
        adj?.adjustedAt ?? null,
        computed.grossPayCents.toString(),
        JSON.stringify(jobBreakdown),
        Number(computed.sickMinutesUsed),
        Number(computed.vacationMinutesUsed),
        computed.sickPayCents.toString(),
        computed.vacationPayCents.toString(),
      ],
    );

    employeeCount += 1;
    totalFlaggedHundredths += computed.netFlaggedHoursHundredths;
    totalClockedMinutes += computed.paidClockedMinutes;
    totalGrossCents += computed.grossPayCents;
  }

  await client.query(
    `UPDATE payroll_periods
     SET employee_count = $2,
         total_flagged_hours = $3,
         total_clocked_minutes = $4,
         total_gross_cents = $5,
         updated_at = now()
     WHERE id = $1`,
    [
      periodId,
      employeeCount,
      formatHundredthsAsDecimal(totalFlaggedHundredths),
      Number(totalClockedMinutes),
      totalGrossCents.toString(),
    ],
  );
}

function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: 'Employee', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: '' };
  return {
    firstName: parts[0]!,
    lastName: parts.slice(1).join(' '),
  };
}

function formatPayrollPeriodCsv(
  format: PayrollExportFormat,
  period: PayrollPeriod,
  lines: readonly PayrollPeriodLine[],
  settings: ShopPayrollSettings,
): string {
  const isHourlyPlan = (pt: PayPlanType) =>
    pt === 'HOURLY' || pt === 'HOURLY_PLUS_EFFICIENCY_BONUS';

  if (format === 'gusto') {
    const headers = [
      'first_name',
      'last_name',
      'employee_email',
      'gusto_employee_id',
      'regular_hours',
      'overtime_hours',
      'double_overtime_hours',
      'pto_hours',
      'sick_hours',
      'non_productive_hours',
      'rest_break_hours',
      'flagged_hours',
      'piece_rate_earnings',
      'commission_amount',
      'bonus_amount',
      'reimbursement_amount',
      'notes',
    ];
    const rows = lines.map((line) => {
      const { firstName, lastName } = splitFullName(line.employee_name);
      const hourly = isHourlyPlan(line.pay_plan_type);
      const regHours = hourly
        ? formatMinutesAsDecimalHours(BigInt(line.regular_minutes))
        : '0.00';
      const otHours = hourly
        ? formatMinutesAsDecimalHours(BigInt(line.overtime_minutes))
        : '0.00';
      const adjCents = BigInt(line.adjustment_cents);
      const bonusCents =
        BigInt(line.efficiency_bonus_cents) +
        BigInt(line.guarantee_topup_cents) +
        BigInt(line.non_productive_pay_cents) +
        BigInt(line.rest_break_pay_cents) +
        (adjCents > 0n ? adjCents : 0n);

      return [
        firstName,
        lastName,
        line.employee_email,
        line.payroll_external_id ?? '',
        regHours,
        otHours,
        '0.00',
        '0.00',
        '0.00',
        formatMinutesAsDecimalHours(BigInt(line.non_productive_minutes)),
        formatMinutesAsDecimalHours(BigInt(line.rest_break_minutes)),
        formatHundredthsAsDecimal(hoursToHundredths(line.flagged_hours)),
        formatCentsAsDollars(BigInt(line.piece_earnings_cents)),
        formatCentsAsDollars(BigInt(line.commission_cents) + BigInt(line.draw_topup_cents)),
        formatCentsAsDollars(bonusCents),
        '0.00',
        line.adjustment_reason ?? '',
      ];
    });
    return serializeCsvRfc4180(headers, rows);
  }

  if (format === 'adp') {
    const headers = [
      'Co Code',
      'Batch ID',
      'File #',
      'Employee Name',
      'Reg Hours',
      'O/T Hours',
      'Hours 3 Code',
      'Hours 3 Amount',
      'Hours 4 Code',
      'Hours 4 Amount',
      'Earnings 3 Code',
      'Earnings 3 Amount',
      'Earnings 4 Code',
      'Earnings 4 Amount',
    ];
    const coCode = settings.adp_company_code ?? 'OPENMECH';
    const batchId = settings.adp_batch_id ?? period.period_start;

    const rows = lines.map((line) => {
      const hourly = isHourlyPlan(line.pay_plan_type);
      const regHours = hourly
        ? formatMinutesAsDecimalHours(BigInt(line.regular_minutes))
        : '0.00';
      const otHours = hourly
        ? formatMinutesAsDecimalHours(BigInt(line.overtime_minutes))
        : '0.00';
      const pieceCents = BigInt(line.piece_earnings_cents);
      const commTotalCents = BigInt(line.commission_cents) + BigInt(line.draw_topup_cents);
      const useComm = commTotalCents > 0n && pieceCents === 0n;
      const adjCents = BigInt(line.adjustment_cents);
      const guarCents = BigInt(line.guarantee_topup_cents);
      const effCents = BigInt(line.efficiency_bonus_cents);
      const bonusCents =
        effCents +
        guarCents +
        BigInt(line.non_productive_pay_cents) +
        BigInt(line.rest_break_pay_cents) +
        (adjCents > 0n ? adjCents : 0n);

      return [
        coCode,
        batchId,
        line.payroll_external_id ?? '',
        line.employee_name,
        regHours,
        otHours,
        'NPROD',
        formatMinutesAsDecimalHours(BigInt(line.non_productive_minutes)),
        'REST',
        formatMinutesAsDecimalHours(BigInt(line.rest_break_minutes)),
        useComm ? 'COMM' : 'FLAT',
        formatCentsAsDollars(useComm ? commTotalCents : pieceCents),
        guarCents > 0n && effCents === 0n ? 'GUAR' : 'BON',
        formatCentsAsDollars(bonusCents),
      ];
    });
    return serializeCsvRfc4180(headers, rows);
  }

  if (format === 'qbo') {
    const headers = [
      'Employee Name',
      'Employee ID',
      'Pay Period Start',
      'Pay Period End',
      'Regular Hours',
      'Overtime Hours',
      'Non-Productive Hours',
      'Rest Break Hours',
      'Flagged Hours',
      'Piece Rate Earnings',
      'Commission',
      'Bonus',
      'Gross Estimated',
    ];
    const rows = lines.map((line) => {
      const hourly = isHourlyPlan(line.pay_plan_type);
      const adjCents = BigInt(line.adjustment_cents);
      const bonusCents =
        BigInt(line.efficiency_bonus_cents) +
        BigInt(line.guarantee_topup_cents) +
        BigInt(line.non_productive_pay_cents) +
        BigInt(line.rest_break_pay_cents) +
        (adjCents > 0n ? adjCents : 0n);

      return [
        line.employee_name,
        line.payroll_external_id ?? line.user_id,
        period.period_start,
        period.period_end,
        hourly ? formatMinutesAsDecimalHours(BigInt(line.regular_minutes)) : '0.00',
        hourly ? formatMinutesAsDecimalHours(BigInt(line.overtime_minutes)) : '0.00',
        formatMinutesAsDecimalHours(BigInt(line.non_productive_minutes)),
        formatMinutesAsDecimalHours(BigInt(line.rest_break_minutes)),
        formatHundredthsAsDecimal(hoursToHundredths(line.flagged_hours)),
        formatCentsAsDollars(BigInt(line.piece_earnings_cents)),
        formatCentsAsDollars(BigInt(line.commission_cents) + BigInt(line.draw_topup_cents)),
        formatCentsAsDollars(bonusCents),
        formatCentsAsDollars(BigInt(line.gross_pay_cents)),
      ];
    });
    return serializeCsvRfc4180(headers, rows);
  }

  // Canonical OpenMechanic CSV (openmechanic / csv)
  const headers = [
    'pay_period_start',
    'pay_period_end',
    'employee_id',
    'payroll_external_id',
    'full_name',
    'email',
    'role_code',
    'pay_plan_type',
    'billed_hours',
    'flagged_hours',
    'productive_hours',
    'non_productive_hours',
    'rest_break_hours',
    'unpaid_meal_hours',
    'overtime_hours',
    'efficiency_pct',
    'piece_earnings_dollars',
    'hourly_earnings_dollars',
    'guarantee_topup_dollars',
    'efficiency_bonus_dollars',
    'commission_dollars',
    'non_productive_pay_dollars',
    'rest_break_pay_dollars',
    'gross_estimated_dollars',
  ];
  const rows = lines.map((line) => [
    period.period_start,
    period.period_end,
    line.user_id,
    line.payroll_external_id ?? '',
    line.employee_name,
    line.employee_email,
    line.role_code,
    line.pay_plan_type,
    formatHundredthsAsDecimal(hoursToHundredths(line.billed_hours)),
    formatHundredthsAsDecimal(hoursToHundredths(line.flagged_hours)),
    formatMinutesAsDecimalHours(BigInt(line.productive_minutes)),
    formatMinutesAsDecimalHours(BigInt(line.non_productive_minutes)),
    formatMinutesAsDecimalHours(BigInt(line.rest_break_minutes)),
    formatMinutesAsDecimalHours(BigInt(line.unpaid_meal_minutes)),
    formatMinutesAsDecimalHours(BigInt(line.overtime_minutes)),
    formatHundredthsAsDecimal(BigInt(line.efficiency_bps)),
    formatCentsAsDollars(BigInt(line.piece_earnings_cents)),
    formatCentsAsDollars(BigInt(line.hourly_earnings_cents) + BigInt(line.overtime_earnings_cents)),
    formatCentsAsDollars(BigInt(line.guarantee_topup_cents)),
    formatCentsAsDollars(BigInt(line.efficiency_bonus_cents)),
    formatCentsAsDollars(BigInt(line.commission_cents) + BigInt(line.draw_topup_cents)),
    formatCentsAsDollars(BigInt(line.non_productive_pay_cents)),
    formatCentsAsDollars(BigInt(line.rest_break_pay_cents)),
    formatCentsAsDollars(BigInt(line.gross_pay_cents)),
  ]);
  return serializeCsvRfc4180(headers, rows);
}

function formatPayrollPeriodAdpV126Csv(
  period: PayrollPeriod,
  lines: readonly PayrollPeriodLineWithPto[],
  settings: ShopPayrollV126Settings,
): string {
  const isHourlyPlan = (pt: PayPlanType) =>
    pt === 'HOURLY' || pt === 'HOURLY_PLUS_EFFICIENCY_BONUS';
  const headers = [
    'Co Code',
    'Batch ID',
    'File #',
    'Employee Name',
    'Reg Hours',
    'O/T Hours',
    'Hours 3 Code',
    'Hours 3 Amount',
    'Hours 4 Code',
    'Hours 4 Amount',
    'Hours 5 Code',
    'Hours 5 Amount',
    'Hours 6 Code',
    'Hours 6 Amount',
    'Earnings 3 Code',
    'Earnings 3 Amount',
    'Earnings 4 Code',
    'Earnings 4 Amount',
  ];
  const coCode = settings.adp_company_code ?? 'OPENMECH';
  const batchId = settings.adp_batch_id ?? period.period_start;

  const rows = lines.map((line) => {
    const hourly = isHourlyPlan(line.pay_plan_type);
    const regHours = hourly
      ? formatMinutesAsDecimalHours(BigInt(line.regular_minutes))
      : '0.00';
    const otHours = hourly
      ? formatMinutesAsDecimalHours(BigInt(line.overtime_minutes))
      : '0.00';
    const pieceCents = BigInt(line.piece_earnings_cents);
    const commTotalCents = BigInt(line.commission_cents) + BigInt(line.draw_topup_cents);
    const useComm = commTotalCents > 0n && pieceCents === 0n;
    const adjCents = BigInt(line.adjustment_cents);
    const guarCents = BigInt(line.guarantee_topup_cents);
    const effCents = BigInt(line.efficiency_bonus_cents);
    const bonusCents =
      effCents +
      guarCents +
      BigInt(line.non_productive_pay_cents) +
      BigInt(line.rest_break_pay_cents) +
      (adjCents > 0n ? adjCents : 0n);

    return [
      coCode,
      batchId,
      line.payroll_external_id ?? '',
      line.employee_name,
      regHours,
      otHours,
      settings.adp_sick_code || 'SICK',
      formatMinutesAsDecimalHours(BigInt(line.sick_minutes_used ?? 0)),
      settings.adp_vacation_code || 'VAC',
      formatMinutesAsDecimalHours(BigInt(line.vacation_minutes_used ?? 0)),
      'NPROD',
      formatMinutesAsDecimalHours(BigInt(line.non_productive_minutes)),
      'REST',
      formatMinutesAsDecimalHours(BigInt(line.rest_break_minutes)),
      useComm ? 'COMM' : 'FLAT',
      formatCentsAsDollars(useComm ? commTotalCents : pieceCents),
      guarCents > 0n && effCents === 0n ? 'GUAR' : 'BON',
      formatCentsAsDollars(bonusCents),
    ];
  });
  return serializeCsvRfc4180(headers, rows);
}

export function registerPayrollRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ============================================================================
  // 1. Shop Payroll Settings (OWNER | MANAGER | BOOKKEEPER read; OWNER | MANAGER write)
  // ============================================================================
  app.get('/v1/payroll/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');

    const out = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadShopPayrollSettings(client, session.shopId),
    );
    return reply.send(out);
  });

  app.put('/v1/payroll/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const body = UpdateShopPayrollV126SettingsBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const before = await loadShopPayrollSettings(client, session.shopId);
      const next = {
        ...before.settings,
        ...body,
      };
      const paydayDow =
        next.payday_offset_days >= 0 && next.payday_offset_days <= 31
          ? (5 + next.payday_offset_days) % 7
          : 5;
      const tiersJson = serializeVacationMilestonesForDb(next.vacation_milestones);

      await client.query(
        `INSERT INTO shop_payroll_settings (
           shop_id, cadence, week_start_day, biweekly_anchor_date,
           overtime_threshold_minutes, overtime_multiplier_bps,
           ca_226_2_enabled, minimum_wage_cents, flag_attribution_mode,
           default_export_provider, adp_company_code, adp_batch_id,
           payday_day_of_week, pto_sick_annual_minutes, pto_vacation_tiers_jsonb,
           adp_sick_code, adp_vacation_code, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15::jsonb, $16, $17, now()
         )
         ON CONFLICT (shop_id) DO UPDATE SET
           cadence = EXCLUDED.cadence,
           week_start_day = EXCLUDED.week_start_day,
           biweekly_anchor_date = EXCLUDED.biweekly_anchor_date,
           overtime_threshold_minutes = EXCLUDED.overtime_threshold_minutes,
           overtime_multiplier_bps = EXCLUDED.overtime_multiplier_bps,
           ca_226_2_enabled = EXCLUDED.ca_226_2_enabled,
           minimum_wage_cents = EXCLUDED.minimum_wage_cents,
           flag_attribution_mode = EXCLUDED.flag_attribution_mode,
           default_export_provider = EXCLUDED.default_export_provider,
           adp_company_code = EXCLUDED.adp_company_code,
           adp_batch_id = EXCLUDED.adp_batch_id,
           payday_day_of_week = EXCLUDED.payday_day_of_week,
           pto_sick_annual_minutes = EXCLUDED.pto_sick_annual_minutes,
           pto_vacation_tiers_jsonb = EXCLUDED.pto_vacation_tiers_jsonb,
           adp_sick_code = EXCLUDED.adp_sick_code,
           adp_vacation_code = EXCLUDED.adp_vacation_code,
           updated_at = now()`,
        [
          session.shopId,
          next.cadence,
          next.week_start_day,
          next.biweekly_anchor_date ?? null,
          next.overtime_threshold_minutes,
          next.overtime_multiplier_bps,
          next.ca_226_2_enabled,
          next.minimum_wage_cents,
          next.flag_attribution_mode,
          next.default_export_provider,
          next.adp_company_code ?? null,
          next.adp_batch_id ?? null,
          paydayDow,
          next.sick_frontload_minutes,
          JSON.stringify(tiersJson),
          next.adp_sick_code,
          next.adp_vacation_code,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_payroll_settings',
        entityId: session.shopId,
        action: 'UPDATE_PAYROLL_SETTINGS',
        before: before.settings,
        after: next,
        ipAddress: request.ip,
      });

      return loadShopPayrollSettings(client, session.shopId);
    });

    return reply.send(out);
  });

  // ============================================================================
  // 2. Employee Pay Plans (OWNER | MANAGER | BOOKKEEPER read; OWNER | MANAGER write)
  // ============================================================================
  app.get('/v1/payroll/pay-plans', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');

    const plans = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const rows = await listActiveUsersWithPlans(client, session.shopId);
      return rows.map((r) => mapUserPlanRow(session.shopId, r));
    });

    return reply.send({ plans });
  });

  app.put('/v1/payroll/pay-plans', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const parsed = UpsertEmployeePayPlansBodySchema.parse(request.body ?? {});

    const items: UpsertEmployeePayPlanItem[] = Array.isArray(parsed)
      ? parsed
      : 'plans' in parsed
        ? parsed.plans
        : [parsed];

    const plans = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const memberCheck = await client.query<{ user_id: string }>(
        `SELECT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND u.is_active = true AND usr.user_id = ANY($2::uuid[])`,
        [session.shopId, items.map((i) => i.user_id)],
      );
      const validIds = new Set(memberCheck.rows.map((r) => r.user_id));
      for (const item of items) {
        if (!validIds.has(item.user_id)) {
          throw new ApiError(
            404,
            'EMPLOYEE_NOT_FOUND',
            `User ${item.user_id} is not an active member of this shop`,
          );
        }
      }

      for (const item of items) {
        await client.query(
          `UPDATE employee_pay_plans
           SET is_active = false, updated_at = now()
           WHERE shop_id = $1 AND user_id = $2 AND is_active = true`,
          [session.shopId, item.user_id],
        );

        const ins = await client.query<{ id: string }>(
          `INSERT INTO employee_pay_plans (
             shop_id, user_id, pay_plan_type,
             hourly_rate_cents, flat_rate_cents, non_productive_rate_cents,
             guarantee_hours_hundredths, guarantee_floor_cents, period_salary_cents,
             efficiency_tiers_jsonb, commission_basis, commission_scope,
             commission_rate_bps, commission_tiers_jsonb, min_gp_gate_bps,
             period_draw_cents, payroll_external_id, effective_from, is_active, notes
           ) VALUES (
             $1, $2, $3,
             $4, $5, $6,
             $7, $8, $9,
             $10::jsonb, $11, $12,
             $13, $14::jsonb, $15,
             $16, $17, COALESCE($18::date, CURRENT_DATE), true, $19
           ) RETURNING id`,
          [
            session.shopId,
            item.user_id,
            item.pay_plan_type,
            item.hourly_rate_cents,
            item.flat_rate_cents,
            item.non_productive_rate_cents,
            item.guarantee_hours_hundredths,
            item.guarantee_floor_cents,
            item.period_salary_cents,
            JSON.stringify(item.efficiency_tiers ?? []),
            item.commission_basis ?? null,
            item.commission_scope ?? 'ADVISOR_OWN_ROS',
            item.commission_rate_bps ?? 0,
            JSON.stringify(item.commission_tiers ?? []),
            item.min_gp_gate_bps ?? 0,
            item.period_draw_cents ?? 0,
            item.payroll_external_id ?? null,
            item.effective_from ?? null,
            item.notes ?? null,
          ],
        );

        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'employee_pay_plan',
          entityId: ins.rows[0]!.id,
          action: 'UPSERT_EMPLOYEE_PAY_PLAN',
          after: {
            user_id: item.user_id,
            pay_plan_type: item.pay_plan_type,
            hourly_rate_cents: item.hourly_rate_cents,
            flat_rate_cents: item.flat_rate_cents,
            commission_basis: item.commission_basis,
            commission_rate_bps: item.commission_rate_bps,
          },
          ipAddress: request.ip,
        });
      }

      const refreshed = await listActiveUsersWithPlans(client, session.shopId);
      return refreshed.map((r) => mapUserPlanRow(session.shopId, r));
    });

    return reply.send({ plans });
  });

  // ============================================================================
  // 3. Payroll Periods CRUD, Recalculation, Approve, Lock & Void
  // ============================================================================
  app.get('/v1/payroll/periods', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');

    const periods = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM payroll_periods
         WHERE shop_id = $1
         ORDER BY period_start DESC, created_at DESC
         LIMIT 100`,
        [session.shopId],
      );
      return res.rows.map(formatPeriodRow);
    });

    return reply.send({ periods });
  });

  app.post('/v1/payroll/periods', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const body = CreatePayrollPeriodBodySchema.parse(request.body ?? {});

    const { detail, created } = await runTenantTx(
      ctx,
      session.shopId,
      session.userId,
      async (client) => {
        const { settings } = await loadShopPayrollSettings(client, session.shopId);
        const clock = await loadShopClock(client, session.shopId);

        let periodStart: string;
        let periodEnd: string;
        let cadence: PayrollCadence = settings.cadence;

        if ('preset' in body) {
          const win = resolveCalendarPeriodWindow(body.preset, settings, clock);
          periodStart = win.periodStart;
          periodEnd = win.periodEnd;
          if (body.preset === 'THIS_WEEK' || body.preset === 'LAST_WEEK') {
            cadence = 'WEEKLY';
          }
        } else {
          periodStart = body.period_start;
          periodEnd = body.period_end;
        }

        const boundsRes = await client.query<{
          period_start_at: Date | string;
          period_end_at: Date | string;
        }>(
          `SELECT (($1::date)::timestamp AT TIME ZONE $3) AS period_start_at,
                  ((($2::date + 1)::timestamp) AT TIME ZONE $3) AS period_end_at`,
          [periodStart, periodEnd, clock.timezone],
        );
        const periodStartAtIso = toIso(boundsRes.rows[0]!.period_start_at);
        const periodEndAtIso = toIso(boundsRes.rows[0]!.period_end_at);

        const existingRes = await client.query<{ id: string; status: string }>(
          `SELECT id, status
           FROM payroll_periods
           WHERE shop_id = $1
             AND period_start = $2::date
             AND period_end = $3::date
             AND status <> 'VOIDED'
           LIMIT 1
           FOR UPDATE`,
          [session.shopId, periodStart, periodEnd],
        );
        const existing = existingRes.rows[0];

        if (existing && (existing.status === 'APPROVED' || existing.status === 'LOCKED')) {
          throw new ApiError(
            409,
            'PAYROLL_PERIOD_ALREADY_FINALIZED',
            `Payroll period ${periodStart} to ${periodEnd} is already ${existing.status}; void it before re-running`,
            { period_id: existing.id, status: existing.status },
          );
        }

        const existingAdjustments = new Map<
          string,
          {
            adjustmentCents: bigint;
            adjustmentHoursHundredths: bigint;
            adjustmentReason: string | null;
            adjustedByUserId: string | null;
            adjustedAt: string | null;
          }
        >();

        let periodId: string;
        let isNew = false;

        if (existing) {
          periodId = existing.id;
          const prevLines = await client.query<{
            user_id: string;
            adjustment_cents: string;
            adjustment_hours: string;
            adjustment_reason: string | null;
            adjusted_by_user_id: string | null;
            adjusted_at: Date | string | null;
          }>(
            `SELECT user_id, adjustment_cents::text, adjustment_hours::text,
                    adjustment_reason, adjusted_by_user_id, adjusted_at
             FROM payroll_period_lines
             WHERE shop_id = $1 AND payroll_period_id = $2`,
            [session.shopId, periodId],
          );
          for (const pl of prevLines.rows) {
            const adjC = toBigInt(pl.adjustment_cents);
            const adjH = hoursToHundredths(pl.adjustment_hours);
            if (adjC !== 0n || adjH !== 0n) {
              existingAdjustments.set(pl.user_id, {
                adjustmentCents: adjC,
                adjustmentHoursHundredths: adjH,
                adjustmentReason: pl.adjustment_reason,
                adjustedByUserId: pl.adjusted_by_user_id,
                adjustedAt: toIsoOrNull(pl.adjusted_at),
              });
            }
          }
          await client.query(
            `UPDATE payroll_periods
             SET cadence = $2,
                 period_start_at = $3::timestamptz,
                 period_end_at = $4::timestamptz,
                 updated_at = now()
             WHERE id = $1`,
            [periodId, cadence, periodStartAtIso, periodEndAtIso],
          );
        } else {
          isNew = true;
          const ins = await client.query<{ id: string }>(
            `INSERT INTO payroll_periods (
               shop_id, cadence, period_start, period_end,
               period_start_at, period_end_at, status,
               payroll_disclaimer, created_by_user_id
             ) VALUES (
               $1, $2, $3::date, $4::date,
               $5::timestamptz, $6::timestamptz, 'DRAFT',
               $7, $8
             ) RETURNING id`,
            [
              session.shopId,
              cadence,
              periodStart,
              periodEnd,
              periodStartAtIso,
              periodEndAtIso,
              PAYROLL_STATUTORY_DISCLAIMER,
              session.userId,
            ],
          );
          periodId = ins.rows[0]!.id;
        }

        await computeAndPopulateDraftLines(
          client,
          session.shopId,
          periodId,
          periodStart,
          periodEnd,
          periodStartAtIso,
          periodEndAtIso,
          settings,
          existingAdjustments,
        );

        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'payroll_period',
          entityId: periodId,
          action: isNew ? 'CREATE_PAYROLL_PERIOD' : 'RECALCULATE_PAYROLL_PERIOD',
          after: { period_start: periodStart, period_end: periodEnd, cadence },
          ipAddress: request.ip,
        });

        const detail = await loadPeriodDetail(client, session.shopId, periodId);
        return { detail, created: isNew };
      },
    );

    return reply.code(created ? 201 : 200).send(detail);
  });

  app.get('/v1/payroll/periods/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');
    const { id } = request.params as { id: string };

    const detail = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadPeriodDetail(client, session.shopId, id),
    );
    return reply.send(detail);
  });

  app.patch('/v1/payroll/periods/:id/lines/:lineId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const { id, lineId } = request.params as { id: string; lineId: string };
    const body = AdjustPayrollPeriodLineBodySchema.parse(request.body ?? {});

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const pRes = await client.query<{ status: string }>(
        `SELECT status FROM payroll_periods WHERE shop_id = $1 AND id = $2 LIMIT 1 FOR UPDATE`,
        [session.shopId, id],
      );
      const pRow = pRes.rows[0];
      if (!pRow) {
        throw new ApiError(404, 'PAYROLL_PERIOD_NOT_FOUND', 'Payroll period not found');
      }
      if (pRow.status !== 'DRAFT') {
        throw new ApiError(
          409,
          'PAYROLL_PERIOD_NOT_DRAFT',
          `Cannot adjust line when payroll period status is ${pRow.status}`,
        );
      }

      const lRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM payroll_period_lines
         WHERE shop_id = $1 AND payroll_period_id = $2 AND id = $3
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, id, lineId],
      );
      const lineRow = lRes.rows[0];
      if (!lineRow) {
        throw new ApiError(404, 'PAYROLL_LINE_NOT_FOUND', 'Payroll period line not found');
      }

      const snapshot =
        lineRow.plan_snapshot_jsonb &&
        typeof lineRow.plan_snapshot_jsonb === 'object' &&
        !Array.isArray(lineRow.plan_snapshot_jsonb)
          ? (lineRow.plan_snapshot_jsonb as Record<string, unknown>)
          : {};

      const prevAdjHoursHundredths = hoursToHundredths(lineRow.adjustment_hours as string | number);
      const currentNetFlagged = hoursToHundredths(lineRow.flagged_hours as string | number);
      const rawFlagged = maxBigInt(0n, currentNetFlagged - prevAdjHoursHundredths);
      const billedHundredths = hoursToHundredths(lineRow.billed_hours as string | number);
      const nextAdjHoursHundredths = hoursToHundredths(body.adjustment_hours.toFixed(2));
      const nextAdjCents = BigInt(body.adjustment_cents);

      const hasCommission =
        snapshot.commission_basis !== null &&
        snapshot.commission_basis !== undefined &&
        (snapshot.pay_plan_type === 'SALARY_PLUS_COMMISSION' ||
          snapshot.pay_plan_type === 'COMMISSION_ONLY');

      const computed = computeLineFromSnapshot({
        snapshot,
        rawFlaggedHoursHundredths: rawFlagged,
        billedHoursHundredths: billedHundredths,
        productiveMinutes: BigInt(Number(lineRow.productive_minutes)),
        nonProductiveMinutes: BigInt(Number(lineRow.non_productive_minutes)),
        restBreakMinutes: BigInt(Number(lineRow.rest_break_minutes)),
        unpaidMealMinutes: BigInt(Number(lineRow.unpaid_meal_minutes)),
        sickMinutesUsed: BigInt(Math.max(0, Number(lineRow.sick_minutes_used ?? 0))),
        vacationMinutesUsed: BigInt(Math.max(0, Number(lineRow.vacation_minutes_used ?? 0))),
        commissionMetrics: hasCommission
          ? {
              basisCents: toBigInt(lineRow.commission_basis_cents as string | number),
              realizedGpBps: BigInt(Number(lineRow.realized_gp_bps ?? 0)),
              commissionCents: toBigInt(lineRow.commission_cents as string | number),
            }
          : undefined,
        adjustmentCents: nextAdjCents,
        adjustmentHoursHundredths: nextAdjHoursHundredths,
        adjustmentReason: body.adjustment_reason,
      });

      const updLine = await client.query<Record<string, unknown>>(
        `UPDATE payroll_period_lines
         SET flagged_hours = $2,
             regular_minutes = $3,
             overtime_minutes = $4,
             efficiency_bps = $5,
             piece_earnings_cents = $6,
             hourly_earnings_cents = $7,
             overtime_earnings_cents = $8,
             guarantee_topup_cents = $9,
             efficiency_bonus_cents = $10,
             non_productive_pay_cents = $11,
             rest_break_pay_cents = $12,
             adjustment_cents = $13,
             adjustment_hours = $14,
             adjustment_reason = $15,
             adjusted_by_user_id = $16,
             adjusted_at = now(),
             gross_pay_cents = $17,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [
          lineId,
          formatHundredthsAsDecimal(computed.netFlaggedHoursHundredths),
          Number(computed.regularMinutes),
          Number(computed.overtimeMinutes),
          Number(computed.efficiencyBps),
          computed.pieceEarningsCents.toString(),
          computed.hourlyEarningsCents.toString(),
          computed.overtimeEarningsCents.toString(),
          computed.guaranteeTopupCents.toString(),
          computed.efficiencyBonusCents.toString(),
          computed.nonProductivePayCents.toString(),
          computed.restBreakPayCents.toString(),
          computed.adjustmentCents.toString(),
          formatHundredthsAsDecimal(computed.adjustmentHoursHundredths),
          body.adjustment_reason,
          session.userId,
          computed.grossPayCents.toString(),
        ],
      );

      const totalsRes = await client.query<{
        emp_cnt: number;
        sum_flagged: string;
        sum_gross: string;
      }>(
        `SELECT count(*)::int AS emp_cnt,
                COALESCE(SUM(flagged_hours), 0)::text AS sum_flagged,
                COALESCE(SUM(gross_pay_cents), 0)::text AS sum_gross
         FROM payroll_period_lines
         WHERE shop_id = $1 AND payroll_period_id = $2`,
        [session.shopId, id],
      );
      const t = totalsRes.rows[0]!;
      await client.query(
        `UPDATE payroll_periods
         SET employee_count = $2,
             total_flagged_hours = $3,
             total_gross_cents = $4,
             updated_at = now()
         WHERE id = $1`,
        [id, t.emp_cnt, t.sum_flagged, t.sum_gross],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'payroll_period_line',
        entityId: lineId,
        action: 'ADJUST_PAYROLL_PERIOD_LINE',
        before: {
          adjustment_cents: toSafeNumber(lineRow.adjustment_cents as string | number),
          adjustment_hours: Number(lineRow.adjustment_hours),
          gross_pay_cents: toSafeNumber(lineRow.gross_pay_cents as string | number),
        },
        after: {
          adjustment_cents: body.adjustment_cents,
          adjustment_hours: body.adjustment_hours,
          adjustment_reason: body.adjustment_reason,
          gross_pay_cents: toSafeNumber(computed.grossPayCents),
        },
        ipAddress: request.ip,
      });

      const updPeriodRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM payroll_periods WHERE id = $1 LIMIT 1`,
        [id],
      );
      return {
        line: formatPeriodLineRow(updLine.rows[0]!),
        period: formatPeriodRow(updPeriodRes.rows[0]!),
      };
    });

    return reply.send(result);
  });

  app.post('/v1/payroll/periods/:id/approve', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const { id } = request.params as { id: string };

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const pRes = await client.query<{
        id: string;
        status: string;
        period_start_at: Date | string;
        period_end_at: Date | string;
      }>(
        `SELECT id, status, period_start_at, period_end_at
         FROM payroll_periods
         WHERE shop_id = $1 AND id = $2
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, id],
      );
      const periodRow = pRes.rows[0];
      if (!periodRow) {
        throw new ApiError(404, 'PAYROLL_PERIOD_NOT_FOUND', 'Payroll period not found');
      }
      if (periodRow.status !== 'DRAFT') {
        throw new ApiError(
          409,
          'PAYROLL_PERIOD_NOT_DRAFT',
          `Cannot approve payroll period in status ${periodRow.status}`,
        );
      }

      const openTimers = await queryOpenTimersInWindow(
        client,
        session.shopId,
        toIso(periodRow.period_start_at),
        toIso(periodRow.period_end_at),
      );
      if (openTimers.length > 0) {
        throw new ApiError(
          422,
          'OPEN_TIME_ENTRIES_IN_PERIOD',
          `Close ${openTimers.length} open time punch(es) before approving this payroll period`,
          { open_timers: openTimers },
        );
      }

      await client.query(
        `UPDATE payroll_periods
         SET status = 'APPROVED',
             approved_by_user_id = $2,
             approved_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [id, session.userId],
      );
      await client.query(
        `UPDATE payroll_period_lines
         SET status = 'APPROVED', updated_at = now()
         WHERE shop_id = $1 AND payroll_period_id = $2`,
        [session.shopId, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'payroll_period',
        entityId: id,
        action: 'APPROVE_PAYROLL_PERIOD',
        before: { status: 'DRAFT' },
        after: { status: 'APPROVED' },
        ipAddress: request.ip,
      });

      return loadPeriodDetail(client, session.shopId, id);
    });

    return reply.send(detail);
  });

  app.post('/v1/payroll/periods/:id/lock', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const { id } = request.params as { id: string };

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const pRes = await client.query<{
        id: string;
        status: string;
        period_start: Date | string;
        period_end: Date | string;
        period_start_at: Date | string;
        period_end_at: Date | string;
      }>(
        `SELECT id, status, period_start, period_end, period_start_at, period_end_at
         FROM payroll_periods
         WHERE shop_id = $1 AND id = $2
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, id],
      );
      const periodRow = pRes.rows[0];
      if (!periodRow) {
        throw new ApiError(404, 'PAYROLL_PERIOD_NOT_FOUND', 'Payroll period not found');
      }
      if (periodRow.status !== 'APPROVED') {
        throw new ApiError(
          409,
          'PAYROLL_PERIOD_NOT_APPROVED',
          `Cannot lock payroll period in status ${periodRow.status}; approve first`,
        );
      }

      const startAtIso = toIso(periodRow.period_start_at);
      const endAtIso = toIso(periodRow.period_end_at);

      // Part XXXIII Guardrail #2: re-check NOT EXISTS unclosed timers inside lock before freezing entries
      const openTimers = await queryOpenTimersInWindow(client, session.shopId, startAtIso, endAtIso);
      if (openTimers.length > 0) {
        throw new ApiError(
          422,
          'OPEN_TIME_ENTRIES_IN_PERIOD',
          `Close ${openTimers.length} open time punch(es) before locking this payroll period`,
          { open_timers: openTimers },
        );
      }

      await client.query(
        `UPDATE payroll_periods
         SET status = 'LOCKED',
             locked_by_user_id = $2,
             locked_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [id, session.userId],
      );
      await client.query(
        `UPDATE payroll_period_lines
         SET status = 'LOCKED', updated_at = now()
         WHERE shop_id = $1 AND payroll_period_id = $2`,
        [session.shopId, id],
      );
      const lockEntriesRes = await client.query<{ id: string }>(
        `UPDATE tech_time_entries
         SET is_locked_for_payroll = true,
             pay_period_id = $1
         WHERE shop_id = $2
           AND started_at >= $3::timestamptz
           AND started_at < $4::timestamptz
           AND is_locked_for_payroll = false
         RETURNING id`,
        [id, session.shopId, startAtIso, endAtIso],
      );
      await client.query(
        `UPDATE pto_requests
         SET status = 'APPLIED',
             applied_payroll_period_id = $1,
             updated_at = now()
         WHERE shop_id = $2
           AND status = 'APPROVED'
           AND pto_type IN ('SICK', 'VACATION')
           AND start_date >= $3::date
           AND start_date <= $4::date`,
        [id, session.shopId, toDateStr(periodRow.period_start), toDateStr(periodRow.period_end)],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'payroll_period',
        entityId: id,
        action: 'LOCK_PAYROLL_PERIOD',
        before: { status: 'APPROVED' },
        after: { status: 'LOCKED', locked_entries_count: lockEntriesRes.rows.length },
        ipAddress: request.ip,
      });

      return loadPeriodDetail(client, session.shopId, id);
    });

    return reply.send(detail);
  });

  app.post('/v1/payroll/periods/:id/void', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.run_approve');
    const { id } = request.params as { id: string };
    const body = VoidPayrollPeriodBodySchema.parse(request.body ?? {});

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const pRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM payroll_periods WHERE shop_id = $1 AND id = $2 LIMIT 1 FOR UPDATE`,
        [session.shopId, id],
      );
      const periodRow = pRes.rows[0];
      if (!periodRow) {
        throw new ApiError(404, 'PAYROLL_PERIOD_NOT_FOUND', 'Payroll period not found');
      }
      if (periodRow.status === 'VOIDED') {
        throw new ApiError(409, 'PAYROLL_PERIOD_ALREADY_VOIDED', 'Payroll period is already voided');
      }

      const prevStatus = periodRow.status;

      // Step 1: Set parent period VOIDED so immutability triggers permit atomic line void + entry unlock
      await client.query(
        `UPDATE payroll_periods
         SET status = 'VOIDED',
             void_reason = $2,
             voided_by_user_id = $3,
             voided_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [id, body.void_reason, session.userId],
      );

      // Step 2: Set lines VOIDED
      await client.query(
        `UPDATE payroll_period_lines
         SET status = 'VOIDED', updated_at = now()
         WHERE shop_id = $1 AND payroll_period_id = $2`,
        [session.shopId, id],
      );

      // Step 3: Atomically unlock locked tech_time_entries tied to this period
      const unlockRes = await client.query<{ id: string }>(
        `UPDATE tech_time_entries
         SET is_locked_for_payroll = false,
             pay_period_id = NULL
         WHERE shop_id = $1
           AND pay_period_id = $2
           AND is_locked_for_payroll = true
         RETURNING id`,
        [session.shopId, id],
      );

      // Step 4 (Gate 1 Catch #2): Strictly AFTER Step 1 sets payroll_periods.status = 'VOIDED',
      // revert APPLIED pto_requests back to APPROVED (satisfied by trg_pto_requests_lifecycle)
      await client.query(
        `UPDATE pto_requests
         SET status = 'APPROVED',
             applied_payroll_period_id = NULL,
             updated_at = now()
         WHERE shop_id = $1
           AND applied_payroll_period_id = $2
           AND status = 'APPLIED'`,
        [session.shopId, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'payroll_period',
        entityId: id,
        action: 'VOID_PAYROLL_PERIOD',
        before: { status: prevStatus },
        after: {
          status: 'VOIDED',
          void_reason: body.void_reason,
          unlocked_entries_count: unlockRes.rows.length,
        },
        ipAddress: request.ip,
      });

      return loadPeriodDetail(client, session.shopId, id);
    });

    return reply.send(detail);
  });

  // ============================================================================
  // 4. Payroll CSV Exports (Gusto / ADP / QBO / OpenMechanic RFC-4180)
  // ============================================================================
  app.get('/v1/payroll/periods/:id/export', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');
    const { id } = request.params as { id: string };
    const query = request.query as { format?: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { settings } = await loadShopPayrollSettings(client, session.shopId);
      const rawFmt = (query.format ?? settings.default_export_provider ?? 'openmechanic')
        .trim()
        .toLowerCase();
      const normalizedFmt = rawFmt === 'csv' ? 'openmechanic' : rawFmt;
      const format: PayrollExportFormat = PayrollExportFormatSchema.parse(normalizedFmt);

      const detail = await loadPeriodDetail(client, session.shopId, id);
      const csv = formatPayrollPeriodCsv(format, detail.period, detail.lines, settings);

      if (detail.period.status !== 'VOIDED') {
        await client.query(
          `UPDATE payroll_periods
           SET last_exported_at = now(),
               last_export_provider = $2,
               updated_at = now()
           WHERE id = $1`,
          [id, format.toUpperCase()],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'payroll_period',
        entityId: id,
        action: 'EXPORT_PAYROLL_CSV',
        after: { format, employee_count: detail.lines.length },
        ipAddress: request.ip,
      });

      return {
        csv,
        format,
        filename: `openmechanic-payroll-${format}-${detail.period.period_start}-to-${detail.period.period_end}.csv`,
      };
    });

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${out.filename}"`)
      .header('X-OpenMechanic-Payroll-Notice', PAYROLL_STATUTORY_DISCLAIMER)
      .send(out.csv);
  });

  // ============================================================================
  // 5. Employee Self-Service My Pay Stubs (.strict() DTO, Zero Coworker Leakage)
  // ============================================================================
  app.get('/v1/payroll/my-stubs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const payload = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        payroll_period_id: string;
        cadence: string;
        period_start: Date | string;
        period_end: Date | string;
        status: 'APPROVED' | 'LOCKED';
        pay_plan_type: string;
        flagged_hours: string;
        productive_minutes: number;
        non_productive_minutes: number;
        rest_break_minutes: number;
        unpaid_meal_minutes: number;
        efficiency_bps: number;
        gross_pay_cents: string;
        locked_at: Date | string | null;
      }>(
        `SELECT l.id, l.payroll_period_id, p.cadence, p.period_start, p.period_end,
                l.status, l.pay_plan_type, l.flagged_hours,
                l.productive_minutes, l.non_productive_minutes,
                l.rest_break_minutes, l.unpaid_meal_minutes,
                l.efficiency_bps, l.gross_pay_cents::text, p.locked_at
         FROM payroll_period_lines l
         JOIN payroll_periods p ON p.id = l.payroll_period_id AND p.shop_id = l.shop_id
         WHERE l.shop_id = $1
           AND l.user_id = $2
           AND l.status IN ('APPROVED', 'LOCKED')
           AND p.status IN ('APPROVED', 'LOCKED')
         ORDER BY p.period_start DESC, l.created_at DESC
         LIMIT 50`,
        [session.shopId, session.userId],
      );

      const stubs = res.rows.map((r) =>
        SelfServicePayStubSummarySchema.parse({
          id: r.id,
          payroll_period_id: r.payroll_period_id,
          cadence: r.cadence,
          period_start: toDateStr(r.period_start),
          period_end: toDateStr(r.period_end),
          status: r.status,
          pay_plan_type: r.pay_plan_type,
          flagged_hours: Number(r.flagged_hours),
          productive_minutes: Number(r.productive_minutes),
          non_productive_minutes: Number(r.non_productive_minutes),
          rest_break_minutes: Number(r.rest_break_minutes),
          unpaid_meal_minutes: Number(r.unpaid_meal_minutes),
          efficiency_bps: Number(r.efficiency_bps),
          gross_pay_cents: toSafeNumber(r.gross_pay_cents),
          locked_at: toIsoOrNull(r.locked_at),
        }),
      );

      return SelfServiceMyStubsResponseSchema.parse({
        stubs,
        payroll_disclaimer: PAYROLL_STATUTORY_DISCLAIMER,
        payrollDisclaimer: PAYROLL_STATUTORY_DISCLAIMER,
      });
    });

    return reply.send(payload);
  });

  app.get('/v1/payroll/my-stubs/:periodId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { periodId } = request.params as { periodId: string };

    const detail = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT l.*, p.cadence, p.period_start, p.period_end, p.locked_at, p.payroll_disclaimer
         FROM payroll_period_lines l
         JOIN payroll_periods p ON p.id = l.payroll_period_id AND p.shop_id = l.shop_id
         WHERE l.shop_id = $1
           AND l.payroll_period_id = $2
           AND l.user_id = $3
           AND l.status IN ('APPROVED', 'LOCKED')
           AND p.status IN ('APPROVED', 'LOCKED')
         LIMIT 1`,
        [session.shopId, periodId, session.userId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'PAYROLL_STUB_NOT_FOUND', 'Pay stub not found or not yet approved');
      }

      const snap =
        row.plan_snapshot_jsonb &&
        typeof row.plan_snapshot_jsonb === 'object' &&
        !Array.isArray(row.plan_snapshot_jsonb)
          ? (row.plan_snapshot_jsonb as Record<string, unknown>)
          : {};

      const planSummary = SelfServicePlanSummarySchema.parse({
        pay_plan_type: row.pay_plan_type,
        hourly_rate_cents: Math.max(0, Number(snap.hourly_rate_cents ?? 0)),
        flat_rate_cents: Math.max(0, Number(snap.flat_rate_cents ?? 0)),
        non_productive_rate_cents: Math.max(0, Number(snap.non_productive_rate_cents ?? 0)),
        guarantee_hours_hundredths: Math.max(0, Number(snap.guarantee_hours_hundredths ?? 0)),
        guarantee_floor_cents: Math.max(0, Number(snap.guarantee_floor_cents ?? 0)),
        period_salary_cents: Math.max(0, Number(snap.period_salary_cents ?? 0)),
        commission_basis: snap.commission_basis ?? null,
        commission_rate_bps: Math.max(0, Number(snap.commission_rate_bps ?? 0)),
        period_draw_cents: Math.max(0, Number(snap.period_draw_cents ?? 0)),
      });

      const rawBreakdown = Array.isArray(row.job_breakdown_jsonb) ? row.job_breakdown_jsonb : [];
      const jobBreakdown = rawBreakdown.map((item) => {
        const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return SelfServiceStubJobLineSchema.parse({
          ro_number: obj.ro_number ?? 'Manual',
          vehicle_label: String(obj.vehicle_label ?? 'Vehicle'),
          job_title: String(obj.job_title ?? 'Job'),
          completed_at: toIsoOrNull(obj.completed_at as string | Date | null),
          flagged_hours: Math.max(0, Number(obj.flagged_hours ?? 0)),
          line_earnings_cents: Math.max(0, Number(obj.line_earnings_cents ?? 0)),
          override_reason: (obj.override_reason as string | null) ?? null,
        });
      });

      const disclaimer = String(row.payroll_disclaimer ?? PAYROLL_STATUTORY_DISCLAIMER);

      return SelfServicePayStubDetailSchema.parse({
        id: row.id,
        payroll_period_id: row.payroll_period_id,
        cadence: row.cadence,
        period_start: toDateStr(row.period_start as Date | string),
        period_end: toDateStr(row.period_end as Date | string),
        status: row.status,
        pay_plan_type: row.pay_plan_type,
        flagged_hours: Number(row.flagged_hours),
        productive_minutes: Number(row.productive_minutes),
        non_productive_minutes: Number(row.non_productive_minutes),
        rest_break_minutes: Number(row.rest_break_minutes),
        unpaid_meal_minutes: Number(row.unpaid_meal_minutes),
        efficiency_bps: Number(row.efficiency_bps),
        gross_pay_cents: toSafeNumber(row.gross_pay_cents as string | number),
        locked_at: toIsoOrNull(row.locked_at as Date | string | null),
        employee_name: String(row.employee_name),
        role_code: String(row.role_code),
        regular_minutes: Number(row.regular_minutes),
        overtime_minutes: Number(row.overtime_minutes),
        piece_earnings_cents: toSafeNumber(row.piece_earnings_cents as string | number),
        hourly_earnings_cents: toSafeNumber(row.hourly_earnings_cents as string | number),
        overtime_earnings_cents: toSafeNumber(row.overtime_earnings_cents as string | number),
        guarantee_topup_cents: toSafeNumber(row.guarantee_topup_cents as string | number),
        efficiency_bonus_cents: toSafeNumber(row.efficiency_bonus_cents as string | number),
        salary_cents: toSafeNumber(row.salary_cents as string | number),
        commission_basis_cents: toSafeNumber(row.commission_basis_cents as string | number),
        commission_cents: toSafeNumber(row.commission_cents as string | number),
        draw_topup_cents: toSafeNumber(row.draw_topup_cents as string | number),
        non_productive_pay_cents: toSafeNumber(row.non_productive_pay_cents as string | number),
        rest_break_pay_cents: toSafeNumber(row.rest_break_pay_cents as string | number),
        adjustment_cents: toSafeNumber(row.adjustment_cents as string | number),
        adjustment_hours: Number(row.adjustment_hours),
        adjustment_reason: (row.adjustment_reason as string | null) ?? null,
        plan_summary: planSummary,
        job_breakdown: jobBreakdown,
        payroll_disclaimer: disclaimer,
        payrollDisclaimer: disclaimer,
      });
    });

      return reply.send(detail);
  });

  // ============================================================================
  // 6. V1.26 Weekly Mon-Fri Timecard Grid & Inline Bookkeeper Punch Fixes
  // ============================================================================
  app.get('/v1/payroll/timecard-grid', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');
    const query = request.query as { week?: string };

    if (query.week && !/^\d{4}-\d{2}-\d{2}$/.test(query.week)) {
      throw new ApiError(400, 'INVALID_WEEK_DATE', 'week must be YYYY-MM-DD');
    }

    const grid = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clock = await loadShopClock(client, session.shopId);
      const { settings } = await loadShopPayrollSettings(client, session.shopId);
      const anchor = query.week || clock.localToday;
      const win = computeMonFriWeekAndPayday(anchor, settings.payday_offset_days);
      const nextWeekMon = addCalendarDays(win.periodStartYmd, 7);

      const boundsRes = await client.query<{
        start_at: Date | string;
        end_at: Date | string;
      }>(
        `SELECT (($1::date::timestamp) AT TIME ZONE $3) AS start_at,
                (($2::date::timestamp) AT TIME ZONE $3) AS end_at`,
        [win.periodStartYmd, nextWeekMon, clock.timezone],
      );
      const startAtIso = toIso(boundsRes.rows[0]!.start_at);
      const endAtIso = toIso(boundsRes.rows[0]!.end_at);

      const usersWithPlans = await listActiveUsersWithPlans(client, session.shopId);

      const punchesRes = await client.query<{
        id: string;
        tech_user_id: string;
        entry_kind: string;
        started_at: Date | string;
        ended_at: Date | string | null;
        local_date: string;
        clocked_minutes: number;
        flagged_hours: string;
        override_reason: string | null;
        is_locked_for_payroll: boolean;
      }>(
        `SELECT id, tech_user_id, entry_kind, started_at, ended_at,
                to_char((started_at AT TIME ZONE $4)::date, 'YYYY-MM-DD') AS local_date,
                clocked_minutes, flagged_hours::text, override_reason, is_locked_for_payroll
         FROM tech_time_entries
         WHERE shop_id = $1
           AND started_at >= $2::timestamptz
           AND started_at < $3::timestamptz
         ORDER BY started_at ASC`,
        [session.shopId, startAtIso, endAtIso, clock.timezone],
      );

      const ptoRes = await client.query<{
        user_id: string;
        pto_type: string;
        start_date: Date | string;
        end_date: Date | string;
        requested_minutes: number;
      }>(
        `SELECT user_id, pto_type, start_date, end_date, requested_minutes
         FROM pto_requests
         WHERE shop_id = $1
           AND status IN ('APPROVED', 'APPLIED')
           AND pto_type IN ('SICK', 'VACATION')
           AND end_date >= $2::date
           AND start_date <= $3::date`,
        [session.shopId, win.periodStartYmd, win.periodEndYmd],
      );

      const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
      const daysMeta = dayLabels.map((lbl, idx) => {
        const d = addCalendarDays(win.periodStartYmd, idx);
        return { date: d, day_label: `${lbl} ${d.slice(5).replace('-', '/')}` };
      });
      const monFriSet = new Set(daysMeta.map((d) => d.date));

      let weekendPunchCount = 0;
      let openPunchTotal = 0;
      for (const p of punchesRes.rows) {
        if (!monFriSet.has(p.local_date)) {
          weekendPunchCount += 1;
        }
        if (
          p.ended_at === null &&
          ['SHIFT_CLOCK', 'JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK'].includes(
            p.entry_kind,
          )
        ) {
          openPunchTotal += 1;
        }
      }

      const employees = usersWithPlans.map((u) => {
        const mapped = mapUserPlanRow(session.shopId, u);
        const userPunches = punchesRes.rows.filter((p) => p.tech_user_id === u.user_id);
        const userPtos = ptoRes.rows.filter((r) => r.user_id === u.user_id);

        let totalClockedMinutes = 0;
        let totalBreakMinutes = 0;
        let totalFlaggedHundredths = 0n;
        let totalSickMinutes = 0;
        let totalVacationMinutes = 0;
        let openPunchCount = 0;

        const days = daysMeta.map((dm) => {
          const dayPunches = userPunches.filter((p) => p.local_date === dm.date);
          let dayClocked = 0;
          let dayBreaks = 0;
          let dayFlaggedH = 0n;
          let hasOpen = false;

          const formattedPunches = dayPunches.map((p) => {
            const mins = Math.max(0, Number(p.clocked_minutes ?? 0));
            const flagH = hoursToHundredths(p.flagged_hours);
            if (p.entry_kind === 'SHIFT_CLOCK' || p.entry_kind === 'JOB_WORK') {
              dayClocked += mins;
            } else if (
              p.entry_kind === 'REST_BREAK' ||
              p.entry_kind === 'MEAL_BREAK' ||
              p.entry_kind === 'NON_PRODUCTIVE_BREAK'
            ) {
              dayBreaks += mins;
            } else if (p.entry_kind === 'FLAT_RATE_FLAG' || p.entry_kind === 'FLAG_ADJUSTMENT') {
              dayFlaggedH += flagH;
            }
            if (
              p.ended_at === null &&
              ['SHIFT_CLOCK', 'JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK'].includes(
                p.entry_kind,
              )
            ) {
              hasOpen = true;
              openPunchCount += 1;
            }
            return {
              id: p.id,
              entry_kind: p.entry_kind,
              started_at: toIso(p.started_at),
              ended_at: toIsoOrNull(p.ended_at),
              clocked_minutes: mins,
              flagged_hours: Number(p.flagged_hours),
              override_reason: p.override_reason ?? null,
              is_locked_for_payroll: Boolean(p.is_locked_for_payroll),
            };
          });

          let daySick = 0;
          let dayVac = 0;
          for (const pr of userPtos) {
            const sDate = toDateStr(pr.start_date);
            const eDate = toDateStr(pr.end_date);
            if (dm.date >= sDate && dm.date <= eDate) {
              const overlapDays = daysMeta.filter((x) => x.date >= sDate && x.date <= eDate).length || 1;
              const share = Math.round(Number(pr.requested_minutes) / overlapDays);
              if (pr.pto_type === 'SICK') daySick += share;
              else if (pr.pto_type === 'VACATION') dayVac += share;
            }
          }

          totalClockedMinutes += dayClocked;
          totalBreakMinutes += dayBreaks;
          totalFlaggedHundredths += dayFlaggedH;
          totalSickMinutes += daySick;
          totalVacationMinutes += dayVac;

          return {
            date: dm.date,
            day_label: dm.day_label,
            clocked_minutes: dayClocked,
            break_minutes: dayBreaks,
            flagged_hours_hundredths: Number(dayFlaggedH),
            sick_minutes: daySick,
            vacation_minutes: dayVac,
            has_open_punch: hasOpen,
            punches: formattedPunches,
          };
        });

        return {
          user_id: u.user_id,
          employee_name: mapped.employee_name,
          role_code: mapped.role_code,
          pay_plan_type: u.pay_plan_type,
          total_clocked_minutes: totalClockedMinutes,
          total_break_minutes: totalBreakMinutes,
          total_flagged_hours_hundredths: Number(totalFlaggedHundredths),
          total_sick_minutes: totalSickMinutes,
          total_vacation_minutes: totalVacationMinutes,
          open_punch_count: openPunchCount,
          days,
        };
      });

      return WeeklyTimecardGridResponseSchema.parse({
        period_start: win.periodStartYmd,
        period_end: win.periodEndYmd,
        payday_date: win.paydayYmd,
        prep_cutoff_date: win.prepCutoffYmd,
        weekend_punch_count: weekendPunchCount,
        open_punch_total: openPunchTotal,
        days: daysMeta,
        employees,
      });
    });

    return reply.send(grid);
  });

  app.patch('/v1/payroll/time-entries/:entryId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const { entryId } = request.params as { entryId: string };
    const body = BookkeeperPatchTimeEntryBodySchema.parse(request.body ?? {});

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{
        id: string;
        started_at: Date | string;
        ended_at: Date | string | null;
        clocked_minutes: number;
        is_locked_for_payroll: boolean;
        pay_period_id: string | null;
      }>(
        `SELECT id, started_at, ended_at, clocked_minutes, is_locked_for_payroll, pay_period_id
         FROM tech_time_entries
         WHERE shop_id = $1 AND id = $2
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, entryId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'TIME_ENTRY_NOT_FOUND', 'Time entry not found');
      }
      if (existing.is_locked_for_payroll) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'Time entry is locked to a finalized payroll period; void the payroll period before editing',
          { pay_period_id: existing.pay_period_id },
        );
      }

      const nextStartedIso = body.started_at ?? toIso(existing.started_at);
      const nextEndedIso =
        body.ended_at !== undefined ? body.ended_at : toIsoOrNull(existing.ended_at);
      if (nextEndedIso && Date.parse(nextEndedIso) < Date.parse(nextStartedIso)) {
        throw new ApiError(400, 'INVALID_TIME_RANGE', 'ended_at must be on or after started_at');
      }

      const computedMinutes =
        body.clocked_minutes !== undefined
          ? body.clocked_minutes
          : nextEndedIso
            ? Math.max(0, Math.round((Date.parse(nextEndedIso) - Date.parse(nextStartedIso)) / 60_000))
            : existing.clocked_minutes;

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE tech_time_entries
         SET started_at = $2::timestamptz,
             ended_at = $3::timestamptz,
             clocked_minutes = $4,
             override_reason = $5,
             adjusted_by_user_id = $6
         WHERE id = $1
         RETURNING *`,
        [
          entryId,
          nextStartedIso,
          nextEndedIso,
          computedMinutes,
          body.override_reason,
          session.userId,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'tech_time_entry',
        entityId: entryId,
        action: 'BOOKKEEPER_PATCH_TIME_ENTRY',
        before: {
          started_at: toIso(existing.started_at),
          ended_at: toIsoOrNull(existing.ended_at),
          clocked_minutes: existing.clocked_minutes,
        },
        after: {
          started_at: nextStartedIso,
          ended_at: nextEndedIso,
          clocked_minutes: computedMinutes,
          override_reason: body.override_reason,
        },
        ipAddress: request.ip,
      });

      const row = updRes.rows[0]!;
      return {
        ...row,
        clocked_minutes: toSafeNumber(row.clocked_minutes as string | number),
        flagged_hours: Number(row.flagged_hours),
      };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', { kind: 'time_entry_patched', entryId });
    return reply.send({ entry: updated });
  });

  app.post('/v1/payroll/time-entries', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const body = BookkeeperCreateTimeEntryBodySchema.parse(request.body ?? {});

    const created = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const empRes = await client.query<{ user_id: string }>(
        `SELECT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2 AND u.is_active = true
         LIMIT 1`,
        [session.shopId, body.user_id],
      );
      if (!empRes.rows[0]) {
        throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee is not active in this shop');
      }

      const lockedRes = await client.query<{ id: string }>(
        `SELECT id
         FROM payroll_periods
         WHERE shop_id = $1
           AND status = 'LOCKED'
           AND period_start_at <= $2::timestamptz
           AND period_end_at > $2::timestamptz
         LIMIT 1`,
        [session.shopId, body.started_at],
      );
      if (lockedRes.rows[0]) {
        throw new ApiError(
          409,
          'PAYROLL_ENTRY_LOCKED',
          'This date falls inside a locked payroll period; void the payroll period before adding punches',
          { pay_period_id: lockedRes.rows[0].id },
        );
      }

      const mins = Math.max(
        0,
        Math.round((Date.parse(body.ended_at) - Date.parse(body.started_at)) / 60_000),
      );
      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, started_at, ended_at,
           clocked_minutes, flagged_hours, override_reason, adjusted_by_user_id
         ) VALUES (
           $1, $2, $3, $4::timestamptz, $5::timestamptz,
           $6, 0.00, $7, $8
         ) RETURNING *`,
        [
          session.shopId,
          body.user_id,
          body.entry_kind,
          body.started_at,
          body.ended_at,
          mins,
          body.override_reason,
          session.userId,
        ],
      );

      const row = insRes.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'tech_time_entry',
        entityId: String(row.id),
        action: 'BOOKKEEPER_CREATE_TIME_ENTRY',
        after: {
          user_id: body.user_id,
          entry_kind: body.entry_kind,
          clocked_minutes: mins,
          override_reason: body.override_reason,
        },
        ipAddress: request.ip,
      });

      return {
        ...row,
        clocked_minutes: toSafeNumber(row.clocked_minutes as string | number),
        flagged_hours: Number(row.flagged_hours),
      };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', { kind: 'time_entry_created' });
    return reply.code(201).send({ entry: created });
  });

  // ============================================================================
  // 7. V1.26 PTO Profiles, Jan-1 Sick Reset, Vacation Accruals & Requests
  // ============================================================================
  app.get('/v1/payroll/pto/profiles', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const data = await listShopPtoProfiles(client, session.shopId);
      return {
        profiles: data.profiles,
        milestones: data.milestones,
        sick_allow_rollover: data.policy.sick_allow_rollover,
        sick_frontload_minutes: data.policy.sick_frontload_minutes,
        local_today: data.localToday,
      };
    });

    return reply.send(out);
  });

  app.put('/v1/payroll/pto/profiles', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const body = UpsertEmployeePtoProfilesBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clock = await loadShopClock(client, session.shopId);
      const validMembers = await client.query<{ user_id: string }>(
        `SELECT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND u.is_active = true AND usr.user_id = ANY($2::uuid[])`,
        [session.shopId, body.profiles.map((p) => p.user_id)],
      );
      const validIds = new Set(validMembers.rows.map((r) => r.user_id));

      for (const item of body.profiles) {
        if (!validIds.has(item.user_id)) {
          throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', `Employee ${item.user_id} not found`);
        }

        await ensureEmployeePtoProfileRow(client, session.shopId, item.user_id, item.hire_date);
        const curRes = await client.query<{
          id: string;
          hire_date: Date | string;
          sick_balance_minutes: number;
          vacation_balance_minutes: number;
        }>(
          `SELECT id, hire_date, sick_balance_minutes, vacation_balance_minutes
           FROM employee_pto_profiles
           WHERE shop_id = $1 AND user_id = $2
           FOR UPDATE`,
          [session.shopId, item.user_id],
        );
        const cur = curRes.rows[0]!;
        const nextSick =
          item.sick_balance_minutes !== undefined
            ? item.sick_balance_minutes
            : cur.sick_balance_minutes;
        const nextVac =
          item.vacation_balance_minutes !== undefined
            ? item.vacation_balance_minutes
            : cur.vacation_balance_minutes;

        await client.query(
          `UPDATE employee_pto_profiles
           SET hire_date = $2::date,
               sick_balance_minutes = $3,
               vacation_balance_minutes = $4,
               updated_at = now()
           WHERE id = $1`,
          [cur.id, item.hire_date, nextSick, nextVac],
        );

        const sickDelta = nextSick - cur.sick_balance_minutes;
        if (sickDelta !== 0) {
          await client.query(
            `INSERT INTO pto_ledger_entries (
               shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
               effective_date, notes, created_by_user_id
             ) VALUES (
               $1, $2, 'SICK', 'BOOKKEEPER_ADJUSTMENT', $3, $4, $5::date, $6, $7
             )`,
            [
              session.shopId,
              item.user_id,
              sickDelta,
              nextSick,
              clock.localToday,
              item.adjustment_note?.trim() || 'Bookkeeper sick balance adjustment',
              session.userId,
            ],
          );
        }

        const vacDelta = nextVac - cur.vacation_balance_minutes;
        if (vacDelta !== 0) {
          await client.query(
            `INSERT INTO pto_ledger_entries (
               shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
               effective_date, notes, created_by_user_id
             ) VALUES (
               $1, $2, 'VACATION', 'BOOKKEEPER_ADJUSTMENT', $3, $4, $5::date, $6, $7
             )`,
            [
              session.shopId,
              item.user_id,
              vacDelta,
              nextVac,
              clock.localToday,
              item.adjustment_note?.trim() || 'Bookkeeper vacation balance adjustment',
              session.userId,
            ],
          );
        }

        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'employee_pto_profile',
          entityId: cur.id,
          action: 'UPSERT_PTO_PROFILE',
          before: {
            hire_date: toDateStr(cur.hire_date),
            sick_balance_minutes: cur.sick_balance_minutes,
            vacation_balance_minutes: cur.vacation_balance_minutes,
          },
          after: {
            hire_date: item.hire_date,
            sick_balance_minutes: nextSick,
            vacation_balance_minutes: nextVac,
          },
          ipAddress: request.ip,
        });
      }

      const refreshed = await listShopPtoProfiles(client, session.shopId);
      return {
        profiles: refreshed.profiles,
        milestones: refreshed.milestones,
        sick_allow_rollover: refreshed.policy.sick_allow_rollover,
        sick_frontload_minutes: refreshed.policy.sick_frontload_minutes,
        local_today: refreshed.localToday,
      };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', { kind: 'pto_profiles_updated' });
    return reply.send(out);
  });

  app.post('/v1/payroll/pto/run-jan1-sick-reset', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const body = RunJan1SickResetBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { localToday, policy } = await loadPtoPolicyForShop(client, session.shopId);
      const targetYear = body.year ?? Number(localToday.slice(0, 4));
      const jan1Date = `${targetYear}-${String(policy.sick_reset_month).padStart(2, '0')}-${String(policy.sick_reset_day).padStart(2, '0')}`;

      const members = await client.query<{ user_id: string }>(
        `SELECT DISTINCT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND u.is_active = true`,
        [session.shopId],
      );

      let grantedCount = 0;
      let skippedCount = 0;
      let totalExpiredMinutes = 0;
      let totalGrantedMinutes = 0;

      for (const m of members.rows) {
        await ensureEmployeePtoProfileRow(client, session.shopId, m.user_id, localToday);
        const profRes = await client.query<{
          id: string;
          sick_balance_minutes: number;
          sick_annual_grant_minutes: number | null;
          last_sick_reset_year: number | null;
        }>(
          `SELECT id, sick_balance_minutes, sick_annual_grant_minutes, last_sick_reset_year
           FROM employee_pto_profiles
           WHERE shop_id = $1 AND user_id = $2
           FOR UPDATE`,
          [session.shopId, m.user_id],
        );
        const prof = profRes.rows[0]!;
        if (prof.last_sick_reset_year !== null && prof.last_sick_reset_year >= targetYear) {
          skippedCount += 1;
          continue;
        }

        const reset = computeJan1SickReset({
          currentBalanceMinutes: BigInt(Math.max(0, prof.sick_balance_minutes)),
          frontloadMinutes: BigInt(
            prof.sick_annual_grant_minutes ?? policy.sick_frontload_minutes,
          ),
          allowRollover: policy.sick_allow_rollover,
        });

        if (reset.expiredMinutes > 0n) {
          await client.query(
            `INSERT INTO pto_ledger_entries (
               shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
               effective_date, notes, created_by_user_id
             ) VALUES (
               $1, $2, 'SICK', 'ANNUAL_RESET', $3, 0, $4::date, $5, $6
             )`,
            [
              session.shopId,
              m.user_id,
              -Number(reset.expiredMinutes),
              jan1Date,
              `Jan 1 (${targetYear}) unused sick leave expired (zero carryover)`,
              session.userId,
            ],
          );
          totalExpiredMinutes += Number(reset.expiredMinutes);
        }

        await client.query(
          `INSERT INTO pto_ledger_entries (
             shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
             effective_date, notes, created_by_user_id
           ) VALUES (
             $1, $2, 'SICK', 'ANNUAL_RESET', $3, $4, $5::date, $6, $7
           )`,
          [
            session.shopId,
            m.user_id,
            Number(reset.grantedMinutes),
            Number(reset.nextBalanceMinutes),
            jan1Date,
            `CA Paid Sick Leave Jan 1 (${targetYear}) front-load grant`,
            session.userId,
          ],
        );

        await client.query(
          `UPDATE employee_pto_profiles
           SET sick_balance_minutes = $2,
               last_sick_reset_year = $3,
               updated_at = now()
           WHERE id = $1`,
          [prof.id, Number(reset.nextBalanceMinutes), targetYear],
        );

        grantedCount += 1;
        totalGrantedMinutes += Number(reset.grantedMinutes);
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'pto_ledger_entry',
        entityId: session.shopId,
        action: 'RUN_JAN1_SICK_RESET',
        after: {
          year: targetYear,
          granted_count: grantedCount,
          skipped_count: skippedCount,
          total_expired_minutes: totalExpiredMinutes,
          total_granted_minutes: totalGrantedMinutes,
        },
        ipAddress: request.ip,
      });

      const refreshed = await listShopPtoProfiles(client, session.shopId);
      return {
        year: targetYear,
        granted_count: grantedCount,
        skipped_count: skippedCount,
        total_expired_minutes: totalExpiredMinutes,
        total_granted_minutes: totalGrantedMinutes,
        profiles: refreshed.profiles,
      };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', { kind: 'jan1_sick_reset' });
    return reply.send(out);
  });

  app.post('/v1/payroll/pto/accrue-vacation', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const body = AccrueVacationBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { localToday, policy } = await loadPtoPolicyForShop(client, session.shopId);
      const asOf = body.as_of_date ?? localToday;
      const win = computeMonFriWeekAndPayday(asOf, policy.payday_offset_days);
      const weekEnd = win.periodEndYmd;
      const year = Number(weekEnd.slice(0, 4));
      const dayOfYear = Math.max(
        1,
        Math.floor(
          (Date.parse(`${weekEnd}T00:00:00Z`) - Date.parse(`${year}-01-01T00:00:00Z`)) /
            86_400_000,
        ) + 1,
      );
      const weeksCompletedInYear = Math.min(52, Math.max(1, Math.ceil(dayOfYear / 7)));
      const tierInputs = policy.vacation_milestones.map((m) => ({
        minYears: m.min_years,
        annualHours: m.annual_hours,
      }));
      const capBps =
        policy.vacation_cap_multiplier_bps !== null
          ? BigInt(policy.vacation_cap_multiplier_bps)
          : null;

      const members = await client.query<{ user_id: string }>(
        `SELECT DISTINCT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND u.is_active = true`,
        [session.shopId],
      );

      let accruedCount = 0;
      let skippedCount = 0;
      let totalAccruedMinutes = 0;

      for (const m of members.rows) {
        await ensureEmployeePtoProfileRow(client, session.shopId, m.user_id, localToday);
        const profRes = await client.query<{
          id: string;
          hire_date: Date | string;
          vacation_balance_minutes: number;
          vacation_annual_override_minutes: number | null;
          last_vacation_accrued_week: Date | string | null;
        }>(
          `SELECT id, hire_date, vacation_balance_minutes,
                  vacation_annual_override_minutes, last_vacation_accrued_week
           FROM employee_pto_profiles
           WHERE shop_id = $1 AND user_id = $2
           FOR UPDATE`,
          [session.shopId, m.user_id],
        );
        const prof = profRes.rows[0]!;
        const lastWeek = prof.last_vacation_accrued_week
          ? toDateStr(prof.last_vacation_accrued_week)
          : null;
        if (lastWeek && lastWeek >= weekEnd) {
          skippedCount += 1;
          continue;
        }

        const hireDate = toDateStr(prof.hire_date);
        const tier = resolveVacationMilestoneTier(hireDate, weekEnd, tierInputs);
        const annualMinutes = BigInt(
          prof.vacation_annual_override_minutes ?? tier.annualHours * 60,
        );

        const ytdRes = await client.query<{ ytd_minutes: string }>(
          `SELECT COALESCE(SUM(delta_minutes), 0)::text AS ytd_minutes
           FROM pto_ledger_entries
           WHERE shop_id = $1
             AND user_id = $2
             AND pto_type = 'VACATION'
             AND entry_kind = 'WEEKLY_ACCRUAL'
             AND EXTRACT(YEAR FROM effective_date)::int = $3`,
          [session.shopId, m.user_id, year],
        );
        const alreadyAccruedYtd = BigInt(Math.max(0, Number(ytdRes.rows[0]?.ytd_minutes ?? '0')));

        const acc = computeWeeklyVacationAccrualMinutes({
          annualMinutes,
          weeksCompletedInYear,
          alreadyAccruedYtdMinutes: alreadyAccruedYtd,
          currentBalanceMinutes: BigInt(Math.max(0, prof.vacation_balance_minutes)),
          capMultiplierBps: capBps,
        });

        if (acc.accrualMinutes > 0n) {
          await client.query(
            `INSERT INTO pto_ledger_entries (
               shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
               effective_date, notes, created_by_user_id
             ) VALUES (
               $1, $2, 'VACATION', 'WEEKLY_ACCRUAL', $3, $4, $5::date, $6, $7
             )`,
            [
              session.shopId,
              m.user_id,
              Number(acc.accrualMinutes),
              Number(acc.nextBalanceMinutes),
              weekEnd,
              `Weekly vacation accrual (week ${weeksCompletedInYear}/52, ${tier.completedYears}y tenure -> ${tier.annualHours}h/yr)`,
              session.userId,
            ],
          );
          totalAccruedMinutes += Number(acc.accrualMinutes);
          accruedCount += 1;
        } else {
          skippedCount += 1;
        }

        await client.query(
          `UPDATE employee_pto_profiles
           SET vacation_balance_minutes = $2,
               last_vacation_accrued_week = $3::date,
               updated_at = now()
           WHERE id = $1`,
          [prof.id, Number(acc.nextBalanceMinutes), weekEnd],
        );
      }

      const refreshed = await listShopPtoProfiles(client, session.shopId);
      return {
        as_of_date: asOf,
        week_end: weekEnd,
        weeks_completed_in_year: weeksCompletedInYear,
        accrued_count: accruedCount,
        skipped_count: skippedCount,
        total_accrued_minutes: totalAccruedMinutes,
        profiles: refreshed.profiles,
      };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', { kind: 'vacation_accrued' });
    return reply.send(out);
  });

  app.get('/v1/payroll/pto/requests', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');
    const query = request.query as { status?: string; user_id?: string };

    const requests = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      listShopPtoRequests(client, session.shopId, {
        status: query.status?.trim() || undefined,
        userId: query.user_id?.trim() || undefined,
      }),
    );

    return reply.send({ requests });
  });

  app.post('/v1/payroll/pto/requests/:id/decision', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const { id } = request.params as { id: string };
    const body = DecisionPtoRequestBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      // Gate 1 Catch #2: lock BOTH pto_requests AND employee_pto_profiles FOR UPDATE
      const reqRes = await client.query<{
        id: string;
        user_id: string;
        pto_type: string;
        start_date: Date | string;
        requested_minutes: number;
        status: string;
      }>(
        `SELECT id, user_id, pto_type, start_date, requested_minutes, status
         FROM pto_requests
         WHERE shop_id = $1 AND id = $2
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, id],
      );
      const reqRow = reqRes.rows[0];
      if (!reqRow) {
        throw new ApiError(404, 'PTO_REQUEST_NOT_FOUND', 'PTO request not found');
      }
      if (reqRow.status !== 'PENDING') {
        throw new ApiError(
          409,
          'PTO_REQUEST_NOT_PENDING',
          `PTO request is already in status ${reqRow.status}`,
        );
      }

      const { localToday, policy } = await loadPtoPolicyForShop(client, session.shopId);
      await ensureEmployeePtoProfileRow(client, session.shopId, reqRow.user_id, localToday);
      const profRes = await client.query<{
        id: string;
        hire_date: Date | string;
        sick_balance_minutes: number;
        vacation_balance_minutes: number;
      }>(
        `SELECT id, hire_date, sick_balance_minutes, vacation_balance_minutes
         FROM employee_pto_profiles
         WHERE shop_id = $1 AND user_id = $2
         LIMIT 1
         FOR UPDATE`,
        [session.shopId, reqRow.user_id],
      );
      const prof = profRes.rows[0]!;
      const requestDate = toDateStr(reqRow.start_date);

      if (body.decision === 'DENY') {
        await client.query(
          `UPDATE pto_requests
           SET status = 'DENIED',
               decision_notes = $2,
               reviewed_by_user_id = $3,
               reviewed_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [id, body.review_note ?? null, session.userId],
        );
      } else {
        if (reqRow.pto_type === 'SICK') {
          const hireDate = toDateStr(prof.hire_date);
          const eligibleDate = new Date(`${hireDate}T00:00:00Z`);
          eligibleDate.setUTCDate(eligibleDate.getUTCDate() + policy.sick_waiting_period_days);
          const eligibleYmd = eligibleDate.toISOString().slice(0, 10);
          if (requestDate < eligibleYmd) {
            throw new ApiError(
              422,
              'PTO_SICK_WAITING_PERIOD',
              `Employee is not eligible for Paid Sick Leave until ${eligibleYmd}`,
            );
          }
        }

        const isSick = reqRow.pto_type === 'SICK';
        const curBal = isSick ? prof.sick_balance_minutes : prof.vacation_balance_minutes;
        if (curBal < reqRow.requested_minutes) {
          throw new ApiError(
            422,
            'INSUFFICIENT_PTO_BALANCE',
            `Insufficient ${reqRow.pto_type.toLowerCase()} balance (${(curBal / 60).toFixed(2)}h available vs ${(reqRow.requested_minutes / 60).toFixed(2)}h requested)`,
          );
        }
        const nextBal = curBal - reqRow.requested_minutes;

        if (isSick) {
          await client.query(
            `UPDATE employee_pto_profiles SET sick_balance_minutes = $2, updated_at = now() WHERE id = $1`,
            [prof.id, nextBal],
          );
        } else {
          await client.query(
            `UPDATE employee_pto_profiles SET vacation_balance_minutes = $2, updated_at = now() WHERE id = $1`,
            [prof.id, nextBal],
          );
        }

        await client.query(
          `INSERT INTO pto_ledger_entries (
             shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
             pto_request_id, effective_date, notes, created_by_user_id
           ) VALUES (
             $1, $2, $3, 'REQUEST_DEDUCTION', $4, $5, $6, $7::date, $8, $9
           )`,
          [
            session.shopId,
            reqRow.user_id,
            reqRow.pto_type,
            -reqRow.requested_minutes,
            nextBal,
            id,
            requestDate,
            body.review_note?.trim() || `Approved ${reqRow.pto_type.toLowerCase()} request`,
            session.userId,
          ],
        );

        await client.query(
          `UPDATE pto_requests
           SET status = 'APPROVED',
               decision_notes = $2,
               reviewed_by_user_id = $3,
               reviewed_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [id, body.review_note ?? null, session.userId],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'pto_request',
        entityId: id,
        action: body.decision === 'APPROVE' ? 'APPROVE_PTO_REQUEST' : 'DENY_PTO_REQUEST',
        after: {
          decision: body.decision,
          review_note: body.review_note ?? null,
          requested_minutes: reqRow.requested_minutes,
        },
        ipAddress: request.ip,
      });

      const list = await listShopPtoRequests(client, session.shopId);
      const updatedReq = list.find((r) => r.id === id)!;
      const profilesData = await listShopPtoProfiles(client, session.shopId);
      return { request: updatedReq, profiles: profilesData.profiles };
    });

    ctx.events.publish(session.shopId, 'payroll.updated', {
      kind: 'pto_request_decided',
      requestId: id,
    });
    return reply.send(out);
  });

  // ============================================================================
  // 8. V1.26 ADP RUN CSV (w/ SICK & VAC Codes) & QBD Payroll Journal
  // ============================================================================
  app.get('/v1/payroll/periods/:id/adp.csv', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');
    const { id } = request.params as { id: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { settings } = await loadShopPayrollSettings(client, session.shopId);
      const detail = await loadPeriodDetail(client, session.shopId, id);
      const csv = formatPayrollPeriodAdpV126Csv(detail.period, detail.lines, settings);

      if (detail.period.status !== 'VOIDED') {
        await client.query(
          `UPDATE payroll_periods
           SET last_exported_at = now(),
               last_export_provider = 'ADP',
               updated_at = now()
           WHERE id = $1`,
          [id],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'payroll_period',
        entityId: id,
        action: 'EXPORT_PAYROLL_ADP_V126_CSV',
        after: { employee_count: detail.lines.length },
        ipAddress: request.ip,
      });

      return {
        csv,
        filename: `openmechanic-adp-payroll-${detail.period.period_start}-to-${detail.period.period_end}.csv`,
      };
    });

    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${out.filename}"`)
      .header('X-OpenMechanic-Payroll-Notice', PAYROLL_STATUTORY_DISCLAIMER)
      .send(out.csv);
  });

  app.get('/v1/payroll/periods/:id/qbd-journal', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'payroll.view_rates');
    const { id } = request.params as { id: string };
    const query = request.query as { format?: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { settings } = await loadShopPayrollSettings(client, session.shopId);
      const closeoutExt = await loadCloseoutSettings(client, session.shopId);
      const detail = await loadPeriodDetail(client, session.shopId, id);
      const paydayDate = addCalendarDays(detail.period.period_end, settings.payday_offset_days);

      let techWagesCents = 0n;
      let staffWagesCents = 0n;
      let ptoExpenseCents = 0n;
      let totalGrossCents = 0n;

      for (const line of detail.lines) {
        const lineGross = BigInt(line.gross_pay_cents);
        const linePto = BigInt(line.sick_pay_cents ?? 0) + BigInt(line.vacation_pay_cents ?? 0);
        const regularWages = maxBigInt(0n, lineGross - linePto);
        totalGrossCents += lineGross;
        ptoExpenseCents += linePto;
        if (line.role_code === 'TECH') {
          techWagesCents += regularWages;
        } else {
          staffWagesCents += regularWages;
        }
      }

      const journalLines: Array<{
        account_name: string;
        memo: string;
        debit_cents: number;
        credit_cents: number;
      }> = [];

      const wageAcct = closeoutExt.qbd_payroll_wage_account;
      const ptoAcct = closeoutExt.qbd_payroll_pto_account;
      const liabilityAcct = closeoutExt.qbd_payroll_liability_account;

      if (techWagesCents > 0n) {
        journalLines.push({
          account_name: `${wageAcct} - Technicians`,
          memo: `Pay period ${detail.period.period_start} to ${detail.period.period_end} (Tech Wages & Piece-Rate)`,
          debit_cents: Number(techWagesCents),
          credit_cents: 0,
        });
      }
      if (staffWagesCents > 0n) {
        journalLines.push({
          account_name: `${wageAcct} - Advisors & Counter`,
          memo: `Pay period ${detail.period.period_start} to ${detail.period.period_end} (Counter, Advisor & Bookkeeper Wages)`,
          debit_cents: Number(staffWagesCents),
          credit_cents: 0,
        });
      }
      if (ptoExpenseCents > 0n) {
        journalLines.push({
          account_name: ptoAcct,
          memo: `Paid Sick Leave & Earned Vacation used (${detail.period.period_start} to ${detail.period.period_end})`,
          debit_cents: Number(ptoExpenseCents),
          credit_cents: 0,
        });
      }
      if (totalGrossCents > 0n) {
        journalLines.push({
          account_name: liabilityAcct,
          memo: `Gross payroll liability for payday ${paydayDate} (ADP RUN batch)`,
          debit_cents: 0,
          credit_cents: Number(totalGrossCents),
        });
      }

      const totalDebits = techWagesCents + staffWagesCents + ptoExpenseCents;
      const payload = QbdPayrollJournalResponseSchema.parse({
        payroll_period_id: detail.period.id,
        period_start: detail.period.period_start,
        period_end: detail.period.period_end,
        payday_date: paydayDate,
        status: detail.period.status,
        total_debits_cents: Number(totalDebits),
        total_credits_cents: Number(totalGrossCents),
        balanced: true,
        lines: journalLines,
      });

      return { payload, detail };
    });

    if (query.format === 'iif') {
      const [y, m, d] = out.payload.payday_date.split('-');
      const mmDdYyyy = `${m}/${d}/${y}`;
      const docNum = `PAY-${out.payload.period_end.replace(/-/g, '')}`;
      const iifRows: string[] = [
        '!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
        '!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
        '!ENDTRNS',
      ];
      if (out.payload.lines.length >= 2) {
        const first = out.payload.lines[0]!;
        const firstSigned = BigInt(first.debit_cents) - BigInt(first.credit_cents);
        iifRows.push(
          [
            'TRNS',
            '',
            'GENERAL JOURNAL',
            mmDdYyyy,
            sanitizeIifField(first.account_name),
            '',
            formatCentsAsDollars(firstSigned),
            docNum,
            sanitizeIifField(first.memo),
          ].join('\t'),
        );
        for (const l of out.payload.lines.slice(1)) {
          const signed = BigInt(l.debit_cents) - BigInt(l.credit_cents);
          iifRows.push(
            [
              'SPL',
              '',
              'GENERAL JOURNAL',
              mmDdYyyy,
              sanitizeIifField(l.account_name),
              '',
              formatCentsAsDollars(signed),
              docNum,
              sanitizeIifField(l.memo),
            ].join('\t'),
          );
        }
        iifRows.push('ENDTRNS');
      }
      return reply
        .header('Content-Type', 'text/plain; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="openmechanic-qbd-payroll-${out.payload.period_end}.iif"`,
        )
        .send(`${iifRows.join('\r\n')}\r\n`);
    }

    return reply.send(out.payload);
  });

  // ============================================================================
  // 10. V1.31 Paper Time Card Photo Scanner, Digital Workbook Export & Commit
  // ============================================================================
  app.post('/v1/payroll/timecard-scanner/scan', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);

    let imageBuffer: Buffer | null = null;
    let rawWeekStart: string | undefined;
    let rawRoundingMode: string | undefined;
    let rawOvertimeRule: string | undefined;

    if (request.isMultipart()) {
      try {
        for await (const part of request.parts({
          limits: { fileSize: MAX_TIMECARD_IMAGE_BYTES + 4096, files: 1 },
        })) {
          if (part.type === 'file') {
            if (!imageBuffer) {
              imageBuffer = await part.toBuffer();
            } else {
              await part.toBuffer();
            }
          } else if (part.fieldname === 'week_start_date') {
            rawWeekStart = typeof part.value === 'string' ? part.value.trim() : undefined;
          } else if (part.fieldname === 'rounding_mode') {
            rawRoundingMode = typeof part.value === 'string' ? part.value.trim() : undefined;
          } else if (part.fieldname === 'overtime_rule') {
            rawOvertimeRule = typeof part.value === 'string' ? part.value.trim() : undefined;
          }
        }
      } catch (err) {
        const fastifyErr = err as { code?: string; statusCode?: number };
        if (fastifyErr.code === 'FST_REQ_FILE_TOO_LARGE' || fastifyErr.statusCode === 413) {
          throw new ApiError(413, 'IMAGE_TOO_LARGE', 'Timecard photo exceeds the 12 MB upload limit');
        }
        throw err;
      }
    } else {
      const body = (request.body ?? {}) as {
        data_url?: string;
        image_base64?: string;
        week_start_date?: string;
        rounding_mode?: string;
        overtime_rule?: string;
      };
      rawWeekStart = typeof body.week_start_date === 'string' ? body.week_start_date.trim() : undefined;
      rawRoundingMode = typeof body.rounding_mode === 'string' ? body.rounding_mode.trim() : undefined;
      rawOvertimeRule = typeof body.overtime_rule === 'string' ? body.overtime_rule.trim() : undefined;
      const rawB64 =
        typeof body.data_url === 'string' && body.data_url.includes(',')
          ? body.data_url.split(',').slice(1).join(',')
          : typeof body.image_base64 === 'string'
            ? body.image_base64
            : '';
      if (rawB64.trim()) {
        imageBuffer = Buffer.from(rawB64.trim(), 'base64');
      }
    }

    if (!imageBuffer) {
      throw new ApiError(400, 'INVALID_IMAGE', 'Multipart timecard photo file is required');
    }
    const detected = validateTimecardImageBuffer(imageBuffer);

    const roundingMode = TimecardRoundingModeSchema.parse(rawRoundingMode || 'none');
    const overtimeRule = TimecardOvertimeRuleSchema.parse(rawOvertimeRule || 'ca_daily_8h');
    const explicitWeekStart = rawWeekStart
      ? TimecardCalendarDateSchema.parse(rawWeekStart)
      : null;

    const contextMeta = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clock = await loadShopClock(client, session.shopId);
      const { settings } = await loadShopPayrollSettings(client, session.shopId);
      const win = computeMonFriWeekAndPayday(
        explicitWeekStart || clock.localToday,
        settings.payday_offset_days,
      );
      const users = await listActiveUsersWithPlans(client, session.shopId);
      return {
        weekStartYmd: win.periodStartYmd,
        employees: users.map((u) => ({ user_id: u.user_id, full_name: u.full_name })),
      };
    });

    const scanResult = await scanTimecardImage({
      imageBuf: imageBuffer,
      detected,
      weekStartYmd: contextMeta.weekStartYmd,
      roundingMode,
      overtimeRule,
      config: ctx.config,
      geminiFetchFn: ctx.geminiFetchFn,
    });

    let matchedUserId: string | null = null;
    if (scanResult.employee_name_detected) {
      const needle = scanResult.employee_name_detected.trim().toLowerCase();
      const exact = contextMeta.employees.find((e) => e.full_name.trim().toLowerCase() === needle);
      if (exact) {
        matchedUserId = exact.user_id;
      } else if (needle.length >= 3) {
        const partials = contextMeta.employees.filter((e) => {
          const hay = e.full_name.trim().toLowerCase();
          return hay.includes(needle) || needle.includes(hay);
        });
        if (partials.length === 1) {
          matchedUserId = partials[0]!.user_id;
        }
      }
    }

    return reply.send(
      TimecardScanResponseSchema.parse({
        ocr_provider: scanResult.ocr_provider,
        ocr_warnings: scanResult.ocr_warnings,
        employee_name_detected: scanResult.employee_name_detected,
        matched_user_id: matchedUserId,
        week_start_date: contextMeta.weekStartYmd,
        rounding_mode: roundingMode,
        overtime_rule: overtimeRule,
        days: scanResult.days,
      }),
    );
  });

  app.post('/v1/payroll/timecard-scanner/export', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const body = ExportTimecardScanBodySchema.parse(request.body ?? {});

    const calc = calculateTimecardWeek(body.days, body.rounding_mode, body.overtime_rule);
    if (calc.hasValidationErrors) {
      const firstErr = calc.days.find((d) => d.validationError)?.validationError;
      throw new ApiError(400, 'INVALID_TIMECARD_ROW', firstErr ?? 'Invalid timecard punch timestamps');
    }

    const safeDate = body.week_start_date.replace(/[^a-zA-Z0-9._-]/g, '');
    const exportInput = {
      employeeName: body.employee_name,
      weekStartDate: body.week_start_date,
      roundingMode: body.rounding_mode,
      overtimeRule: body.overtime_rule,
      days: body.days,
    };

    if (body.format === 'csv') {
      const csvText = buildTimecardCsvString(exportInput);
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="openmechanic-timecard-${safeDate}.csv"`)
        .send(csvText);
    }

    const xlsxBuf = buildTimecardXlsxBuffer(exportInput);
    return reply
      .header(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      )
      .header('Content-Disposition', `attachment; filename="openmechanic-timecard-${safeDate}.xlsx"`)
      .send(xlsxBuf);
  });

  app.post('/v1/payroll/timecard-scanner/commit', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax']);
    const body = CommitTimecardScanBodySchema.parse(request.body ?? {});

    const calc = calculateTimecardWeek(body.days, body.rounding_mode, body.overtime_rule);
    if (calc.hasValidationErrors) {
      const firstErr = calc.days.find((d) => d.validationError)?.validationError;
      throw new ApiError(400, 'INVALID_TIMECARD_ROW', firstErr ?? 'Invalid timecard punch timestamps');
    }

    const workedDays = calc.days.filter(
      (d) => d.hasWorkedShift && d.amInMinutes !== null && d.pmOutMinutes !== null,
    );

    const committed = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const empRes = await client.query<{ user_id: string }>(
        `SELECT usr.user_id
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2 AND u.is_active = true AND usr.is_active = true
         LIMIT 1`,
        [session.shopId, body.user_id],
      );
      if (!empRes.rows[0]) {
        throw new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'Employee is not active in this shop');
      }

      const clock = await loadShopClock(client, session.shopId);
      const workedDates = Array.from(new Set(workedDays.map((d) => d.date)));

      interface ResolvedDayTimestamps {
        day: (typeof workedDays)[number];
        rawNote: string;
        amInTs: string;
        lunchOutTs: string | null;
        lunchInTs: string | null;
        pmOutTs: string;
      }

      const resolvedDays: ResolvedDayTimestamps[] = [];
      for (const day of workedDays) {
        const amInHhMm = formatMinutesToHhMm(day.amInMinutes!);
        const pmOutHhMm = formatMinutesToHhMm(day.pmOutMinutes!);
        const lOutHhMm = day.lunchOutMinutes !== null ? formatMinutesToHhMm(day.lunchOutMinutes) : null;
        const lInHhMm = day.lunchInMinutes !== null ? formatMinutesToHhMm(day.lunchInMinutes) : null;

        const tsRes = await client.query<{
          am_in_ts: Date | string;
          lunch_out_ts: Date | string | null;
          lunch_in_ts: Date | string | null;
          pm_out_ts: Date | string;
        }>(
          `SELECT
             (($1::date + $2::time)::timestamp AT TIME ZONE $6) AS am_in_ts,
             CASE WHEN $3::text IS NOT NULL THEN (($1::date + $3::time)::timestamp AT TIME ZONE $6) ELSE NULL END AS lunch_out_ts,
             CASE WHEN $4::text IS NOT NULL THEN (($1::date + $4::time)::timestamp AT TIME ZONE $6) ELSE NULL END AS lunch_in_ts,
             (($1::date + $5::time)::timestamp AT TIME ZONE $6) AS pm_out_ts`,
          [day.date, amInHhMm, lOutHhMm, lInHhMm, pmOutHhMm, clock.timezone],
        );
        const tsRow = tsRes.rows[0]!;
        const amInTs = toIso(tsRow.am_in_ts);
        const pmOutTs = toIso(tsRow.pm_out_ts);

        const lockedPeriodRes = await client.query<{ id: string }>(
          `SELECT id
           FROM payroll_periods
           WHERE shop_id = $1
             AND status = 'LOCKED'
             AND period_start_at <= $3::timestamptz
             AND period_end_at > $2::timestamptz
           LIMIT 1`,
          [session.shopId, amInTs, pmOutTs],
        );
        if (lockedPeriodRes.rows[0]) {
          throw new ApiError(
            409,
            'PAYROLL_ENTRY_LOCKED',
            'One or more dates fall inside a locked payroll period; void the payroll period before committing punches',
            { pay_period_id: lockedPeriodRes.rows[0].id, date: day.date },
          );
        }

        const srcDay = body.days.find((item) => item.date === day.date);
        resolvedDays.push({
          day,
          rawNote: srcDay?.notes?.trim() ?? '',
          amInTs,
          lunchOutTs: tsRow.lunch_out_ts ? toIso(tsRow.lunch_out_ts) : null,
          lunchInTs: tsRow.lunch_in_ts ? toIso(tsRow.lunch_in_ts) : null,
          pmOutTs,
        });
      }

      if (workedDates.length > 0) {
        const lockedEntryRes = await client.query<{ id: string }>(
          `SELECT id
           FROM tech_time_entries
           WHERE shop_id = $1
             AND tech_user_id = $2
             AND is_locked_for_payroll = true
             AND to_char((started_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') = ANY($4::text[])
           LIMIT 1`,
          [session.shopId, body.user_id, clock.timezone, workedDates],
        );
        if (lockedEntryRes.rows[0]) {
          throw new ApiError(
            409,
            'PAYROLL_ENTRY_LOCKED',
            'Existing time entries on one or more dates are locked for payroll',
            { entry_id: lockedEntryRes.rows[0].id },
          );
        }
      }

      let replacedEntriesCount = 0;
      if (workedDates.length > 0) {
        if (body.replace_existing) {
          const delRes = await client.query<{ id: string }>(
            `DELETE FROM tech_time_entries
             WHERE shop_id = $1
               AND tech_user_id = $2
               AND is_locked_for_payroll = false
               AND entry_kind IN ('SHIFT_CLOCK', 'MEAL_BREAK')
               AND to_char((started_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') = ANY($4::text[])
             RETURNING id`,
            [session.shopId, body.user_id, clock.timezone, workedDates],
          );
          replacedEntriesCount = delRes.rowCount ?? 0;
        } else {
          const existingRes = await client.query<{ id: string }>(
            `SELECT id
             FROM tech_time_entries
             WHERE shop_id = $1
               AND tech_user_id = $2
               AND entry_kind IN ('SHIFT_CLOCK', 'MEAL_BREAK')
               AND to_char((started_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') = ANY($4::text[])
             LIMIT 1`,
            [session.shopId, body.user_id, clock.timezone, workedDates],
          );
          if (existingRes.rows[0]) {
            throw new ApiError(
              409,
              'TIMECARD_DAY_ALREADY_EXISTS',
              'Shift punches already exist on one or more scanned dates; enable "Replace existing day punches" to overwrite unlocked entries',
            );
          }
        }
      }

      const entryIds: string[] = [];
      let committedDays = 0;
      let totalNetMinutes = 0;
      let totalLunchMinutes = 0;

      const insertSegment = async (
        entryKind: 'SHIFT_CLOCK' | 'MEAL_BREAK',
        startedAtIso: string,
        endedAtIso: string,
        clockedMinutes: number,
        reason: string,
      ) => {
        if (clockedMinutes <= 0) return;
        const ins = await client.query<{ id: string }>(
          `INSERT INTO tech_time_entries (
             shop_id, tech_user_id, entry_kind, started_at, ended_at,
             clocked_minutes, flagged_hours, override_reason, adjusted_by_user_id
           ) VALUES (
             $1, $2, $3, $4::timestamptz, $5::timestamptz,
             $6, 0.00, $7, $8
           ) RETURNING id`,
          [
            session.shopId,
            body.user_id,
            entryKind,
            startedAtIso,
            endedAtIso,
            clockedMinutes,
            reason,
            session.userId,
          ],
        );
        entryIds.push(ins.rows[0]!.id);
      };

      for (const item of resolvedDays) {
        const d = item.day;
        const reasonText = (
          item.rawNote ? `${body.override_reason} (${item.rawNote})` : body.override_reason
        ).slice(0, 500);
        const beforeCount = entryIds.length;

        if (
          d.lunchOutMinutes !== null &&
          d.lunchInMinutes !== null &&
          item.lunchOutTs &&
          item.lunchInTs &&
          d.lunchMinutes > 0
        ) {
          const morningMins = Math.max(0, d.lunchOutMinutes - d.amInMinutes!);
          const afternoonMins = Math.max(0, d.pmOutMinutes! - d.lunchInMinutes);
          await insertSegment('SHIFT_CLOCK', item.amInTs, item.lunchOutTs, morningMins, reasonText);
          await insertSegment('MEAL_BREAK', item.lunchOutTs, item.lunchInTs, d.lunchMinutes, reasonText);
          await insertSegment('SHIFT_CLOCK', item.lunchInTs, item.pmOutTs, afternoonMins, reasonText);
          totalNetMinutes += morningMins + afternoonMins;
          totalLunchMinutes += d.lunchMinutes;
        } else if (d.netWorkedMinutes > 0) {
          await insertSegment('SHIFT_CLOCK', item.amInTs, item.pmOutTs, d.netWorkedMinutes, reasonText);
          totalNetMinutes += d.netWorkedMinutes;
        }

        if (entryIds.length > beforeCount) {
          committedDays += 1;
        }
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'tech_time_entry',
        entityId: body.user_id,
        action: 'TIME_CARD_SCAN_COMMITTED',
        after: {
          week_start_date: body.week_start_date,
          rounding_mode: body.rounding_mode,
          overtime_rule: body.overtime_rule,
          committed_days: committedDays,
          inserted_entries_count: entryIds.length,
          replaced_entries_count: replacedEntriesCount,
          total_net_minutes: totalNetMinutes,
          total_lunch_minutes: totalLunchMinutes,
          entry_ids: entryIds,
        },
        ipAddress: request.ip,
      });

      return CommitTimecardScanResponseSchema.parse({
        user_id: body.user_id,
        week_start_date: body.week_start_date,
        committed_days: committedDays,
        inserted_entries_count: entryIds.length,
        replaced_entries_count: replacedEntriesCount,
        total_net_minutes: totalNetMinutes,
        total_lunch_minutes: totalLunchMinutes,
        entry_ids: entryIds,
      });
    });

    ctx.events.publish(session.shopId, 'payroll.updated', {
      kind: 'timecard_scan_committed',
      userId: body.user_id,
      weekStartDate: body.week_start_date,
    });

    return reply.code(201).send(committed);
  });
}
