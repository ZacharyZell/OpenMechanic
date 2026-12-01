import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  AdjustPayrollPeriodLineBodySchema,
  CommissionTierSchema,
  CreatePayrollPeriodBodySchema,
  EfficiencyTierSchema,
  PAYROLL_STATUTORY_DISCLAIMER,
  PayPlanTypeSchema,
  PayrollExportFormatSchema,
  PayrollPeriodDetailResponseSchema,
  PayrollPeriodLineJobBreakdownSchema,
  PayrollPeriodLineSchema,
  PayrollPeriodSchema,
  SelfServiceMyStubsResponseSchema,
  SelfServicePayStubDetailSchema,
  SelfServicePayStubSummarySchema,
  SelfServicePlanSummarySchema,
  SelfServiceStubJobLineSchema,
  ShopPayrollSettingsSchema,
  UpdateShopPayrollSettingsBodySchema,
  UpsertEmployeePayPlansBodySchema,
  VoidPayrollPeriodBodySchema,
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
  type UpsertEmployeePayPlanItem,
} from '@openmechanic/contracts';
import {
  calculateCommissionMetrics,
  calculateEmployeePayrollLine,
  formatCentsAsDollars,
  formatHundredthsAsDecimal,
  formatMinutesAsDecimalHours,
  hoursToHundredths,
  maxBigInt,
  mulDivHalfUp,
  qtyToMicro,
  type CommissionCreditMemoInput,
  type CommissionSourceLine,
} from '@openmechanic/finance';
import { ApiError, appendAuditLog, requireAuth, requireRoles } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import { serializeCsvRfc4180 } from '../lib/csv.js';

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
): Promise<{ settings: ShopPayrollSettings; timezone: string }> {
  const clock = await loadShopClock(client, shopId);
  const res = await client.query<Record<string, unknown>>(
    `SELECT * FROM shop_payroll_settings WHERE shop_id = $1 LIMIT 1`,
    [shopId],
  );
  const row = res.rows[0];
  if (!row) {
    return {
      settings: ShopPayrollSettingsSchema.parse({ shop_id: shopId }),
      timezone: clock.timezone,
    };
  }
  const settings = ShopPayrollSettingsSchema.parse({
    shop_id: row.shop_id,
    cadence: row.cadence,
    week_start_day: Number(row.week_start_day),
    biweekly_anchor_date: row.biweekly_anchor_date ? toDateStr(row.biweekly_anchor_date as string | Date) : null,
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
  });
  return { settings, timezone: clock.timezone };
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

function formatPeriodLineRow(row: Record<string, unknown>): PayrollPeriodLine {
  const rawBreakdown = Array.isArray(row.job_breakdown_jsonb) ? row.job_breakdown_jsonb : [];
  const jobBreakdown = rawBreakdown.map((item) => PayrollPeriodLineJobBreakdownSchema.parse(item));

  return PayrollPeriodLineSchema.parse({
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
): Promise<PayrollPeriodDetailResponse> {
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

  return PayrollPeriodDetailResponseSchema.parse({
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

  return calculateEmployeePayrollLine({
    payPlanType: PayPlanTypeSchema.parse(s.pay_plan_type),
    rawFlaggedHoursHundredths: params.rawFlaggedHoursHundredths,
    billedHoursHundredths: params.billedHoursHundredths,
    productiveMinutes: params.productiveMinutes,
    nonProductiveMinutes: params.nonProductiveMinutes,
    restBreakMinutes: params.restBreakMinutes,
    unpaidMealMinutes: params.unpaidMealMinutes,
    hourlyRateCents: BigInt(Math.max(0, Number(s.hourly_rate_cents ?? 0))),
    flatRateCents: BigInt(Math.max(0, Number(s.flat_rate_cents ?? 0))),
    nonProductiveRateCents: BigInt(Math.max(0, Number(s.non_productive_rate_cents ?? 0))),
    guaranteeHoursHundredths: BigInt(Math.max(0, Number(s.guarantee_hours_hundredths ?? 0))),
    guaranteeFloorCents: BigInt(Math.max(0, Number(s.guarantee_floor_cents ?? 0))),
    periodSalaryCents: BigInt(Math.max(0, Number(s.period_salary_cents ?? 0))),
    efficiencyTiers: effTiers,
    overtimeThresholdMinutes: BigInt(Math.max(0, Number(s.overtime_threshold_minutes ?? 2400))),
    overtimeMultiplierBps: BigInt(Math.max(10000, Number(s.overtime_multiplier_bps ?? 15000))),
    ca2262Enabled: s.ca_226_2_enabled !== false,
    minimumWageCents: BigInt(Math.max(0, Number(s.minimum_wage_cents ?? 1650))),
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
  periodStartAtIso: string,
  periodEndAtIso: string,
  settings: ShopPayrollSettings,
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
    const hasActivity =
      userEntries.length > 0 ||
      billedByTech.has(userRow.user_id) ||
      userRow.plan_id !== null ||
      userRow.role_code === 'TECH' ||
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

export function registerPayrollRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ============================================================================
  // 1. Shop Payroll Settings (OWNER | MANAGER | BOOKKEEPER read; OWNER | MANAGER write)
  // ============================================================================
  app.get('/v1/payroll/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER']);

    const out = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadShopPayrollSettings(client, session.shopId),
    );
    return reply.send(out);
  });

  app.put('/v1/payroll/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER']);
    const body = UpdateShopPayrollSettingsBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const before = await loadShopPayrollSettings(client, session.shopId);
      const next = {
        ...before.settings,
        ...body,
      };

      await client.query(
        `INSERT INTO shop_payroll_settings (
           shop_id, cadence, week_start_day, biweekly_anchor_date,
           overtime_threshold_minutes, overtime_multiplier_bps,
           ca_226_2_enabled, minimum_wage_cents, flag_attribution_mode,
           default_export_provider, adp_company_code, adp_batch_id, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now()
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
    requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER']);

    const plans = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const rows = await listActiveUsersWithPlans(client, session.shopId);
      return rows.map((r) => mapUserPlanRow(session.shopId, r));
    });

    return reply.send({ plans });
  });

  app.put('/v1/payroll/pay-plans', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER']);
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
    requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER']);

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
    requireRoles(session, ['OWNER', 'MANAGER']);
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
    requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER']);
    const { id } = request.params as { id: string };

    const detail = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadPeriodDetail(client, session.shopId, id),
    );
    return reply.send(detail);
  });

  app.patch('/v1/payroll/periods/:id/lines/:lineId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER']);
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
      const updPeriod = await client.query<Record<string, unknown>>(
        `UPDATE payroll_periods
         SET employee_count = $2,
             total_flagged_hours = $3,
             total_gross_cents = $4,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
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

      return {
        line: formatPeriodLineRow(updLine.rows[0]!),
        period: formatPeriodRow(updPeriod.rows[0]!),
      };
    });

    return reply.send(result);
  });

  app.post('/v1/payroll/periods/:id/approve', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER']);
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
    requireRoles(session, ['OWNER', 'MANAGER']);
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
    requireRoles(session, ['OWNER', 'MANAGER']);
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
    requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER']);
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
}
