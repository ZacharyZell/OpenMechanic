import type { PoolClient } from 'pg';
import {
  EmployeePtoProfileDtoSchema,
  PtoLedgerEntryDtoSchema,
  PtoRequestDtoSchema,
  TechPtoSummaryResponseSchema,
  VacationMilestoneTierSchema,
  type EmployeePtoProfileDto,
  type PtoLedgerEntryDto,
  type PtoLedgerEntryKind,
  type PtoRequestDto,
  type PtoRequestStatus,
  type PtoType,
  type TechPtoSummaryResponse,
  type VacationMilestoneTier,
} from '@openmechanic/contracts';
import { resolveVacationMilestoneTier } from '@openmechanic/finance';

export const DEFAULT_VACATION_MILESTONES: VacationMilestoneTier[] = [
  { min_years: 0, annual_hours: 0 },
  { min_years: 1, annual_hours: 40 },
  { min_years: 3, annual_hours: 80 },
  { min_years: 5, annual_hours: 120 },
];

export interface ShopPayrollExtendedConfig {
  workweek_days: number[];
  payday_offset_days: number;
  prep_cutoff_day: number;
  sick_frontload_minutes: number;
  sick_reset_month: number;
  sick_reset_day: number;
  sick_allow_rollover: boolean;
  sick_waiting_period_days: number;
  vacation_milestones: VacationMilestoneTier[];
  vacation_cap_multiplier_bps: number | null;
  adp_sick_code: string;
  adp_vacation_code: string;
  payday_day_of_week: number;
}

export function toIso(raw: Date | string): string {
  return raw instanceof Date ? raw.toISOString() : new Date(String(raw)).toISOString();
}

export function toIsoOrNull(raw: Date | string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function toDateStr(raw: Date | string | null | undefined): string {
  if (!raw) return new Date().toISOString().slice(0, 10);
  if (raw instanceof Date) return raw.toISOString().slice(0, 10);
  return String(raw).slice(0, 10);
}

export function addDaysYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function parseVacationMilestones(raw: unknown): VacationMilestoneTier[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_VACATION_MILESTONES;
  }
  const parsed: VacationMilestoneTier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const direct = VacationMilestoneTierSchema.safeParse(obj);
    if (direct.success) {
      parsed.push(direct.data);
      continue;
    }
    const minYears =
      typeof obj.minYears === 'number'
        ? Math.max(0, Math.floor(obj.minYears))
        : typeof obj.minMonths === 'number'
          ? Math.max(0, Math.floor(obj.minMonths / 12))
          : null;
    const annualHours =
      typeof obj.annualHours === 'number' ? Math.max(0, Math.floor(obj.annualHours)) : null;
    if (minYears !== null && annualHours !== null) {
      const tier = VacationMilestoneTierSchema.safeParse({
        min_years: minYears,
        annual_hours: annualHours,
      });
      if (tier.success) parsed.push(tier.data);
    }
  }
  if (parsed.length === 0) return DEFAULT_VACATION_MILESTONES;
  return parsed.sort((a, b) => a.min_years - b.min_years);
}

export function serializeVacationMilestonesForDb(
  milestones: readonly VacationMilestoneTier[],
): Array<Record<string, unknown>> {
  const sorted = [...milestones].sort((a, b) => a.min_years - b.min_years);
  return sorted.map((tier, idx) => {
    const next = sorted[idx + 1];
    return {
      minYears: tier.min_years,
      minMonths: tier.min_years * 12,
      maxMonths: next ? next.min_years * 12 - 1 : null,
      annualHours: tier.annual_hours,
    };
  });
}

export async function loadPtoPolicyForShop(
  client: PoolClient,
  shopId: string,
): Promise<{
  timezone: string;
  localToday: string;
  dow: number;
  policy: ShopPayrollExtendedConfig;
}> {
  const clockRes = await client.query<{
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
  const clock = clockRes.rows[0] ?? {
    timezone: 'America/Los_Angeles',
    local_today: new Date().toISOString().slice(0, 10),
    dow: 1,
  };

  const sRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM shop_payroll_settings WHERE shop_id = $1 LIMIT 1`,
    [shopId],
  );
  const row = sRes.rows[0];

  const auditRes = await client.query<{ after_jsonb: unknown }>(
    `SELECT after_jsonb
     FROM audit_logs
     WHERE shop_id = $1
       AND entity_type = 'shop_payroll_settings'
       AND entity_id = $1
       AND action = 'UPDATE_PAYROLL_SETTINGS'
     ORDER BY created_at DESC
     LIMIT 1`,
    [shopId],
  );
  const extraRaw = auditRes.rows[0]?.after_jsonb;
  const extra =
    extraRaw && typeof extraRaw === 'object' && !Array.isArray(extraRaw)
      ? (extraRaw as Record<string, unknown>)
      : null;

  const milestones = parseVacationMilestones(row?.pto_vacation_tiers_jsonb);
  const paydayDow = Number(row?.payday_day_of_week ?? 5);

  const workweekDays = Array.isArray(extra?.workweek_days)
    ? (extra.workweek_days as number[]).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
    : [1, 2, 3, 4, 5];

  return {
    timezone: clock.timezone,
    localToday: clock.local_today,
    dow: Number(clock.dow),
    policy: {
      workweek_days: workweekDays.length > 0 ? workweekDays : [1, 2, 3, 4, 5],
      payday_offset_days:
        typeof extra?.payday_offset_days === 'number' ? extra.payday_offset_days : 7,
      prep_cutoff_day:
        typeof extra?.prep_cutoff_day === 'number' ? extra.prep_cutoff_day : 1,
      sick_frontload_minutes: Number(row?.pto_sick_annual_minutes ?? 2400),
      sick_reset_month:
        typeof extra?.sick_reset_month === 'number' ? extra.sick_reset_month : 1,
      sick_reset_day:
        typeof extra?.sick_reset_day === 'number' ? extra.sick_reset_day : 1,
      sick_allow_rollover:
        typeof extra?.sick_allow_rollover === 'boolean' ? extra.sick_allow_rollover : false,
      sick_waiting_period_days:
        typeof extra?.sick_waiting_period_days === 'number' ? extra.sick_waiting_period_days : 90,
      vacation_milestones: milestones,
      vacation_cap_multiplier_bps:
        typeof extra?.vacation_cap_multiplier_bps === 'number'
          ? extra.vacation_cap_multiplier_bps
          : extra?.vacation_cap_multiplier_bps === null
            ? null
            : 15000,
      adp_sick_code: String(row?.adp_sick_code ?? 'SICK'),
      adp_vacation_code: String(row?.adp_vacation_code ?? 'VAC'),
      payday_day_of_week: paydayDow,
    },
  };
}

export async function ensureEmployeePtoProfileRow(
  client: PoolClient,
  shopId: string,
  userId: string,
  defaultHireDate: string,
): Promise<void> {
  await client.query(
    `INSERT INTO employee_pto_profiles (
       shop_id, user_id, hire_date, sick_balance_minutes, vacation_balance_minutes
     ) VALUES ($1, $2, $3::date, 0, 0)
     ON CONFLICT (shop_id, user_id) DO NOTHING`,
    [shopId, userId, defaultHireDate],
  );
}

export async function listShopPtoProfiles(
  client: PoolClient,
  shopId: string,
  filterUserId?: string,
): Promise<{
  profiles: EmployeePtoProfileDto[];
  milestones: VacationMilestoneTier[];
  policy: ShopPayrollExtendedConfig;
  localToday: string;
}> {
  const { localToday, policy } = await loadPtoPolicyForShop(client, shopId);
  const currentYear = Number(localToday.slice(0, 4));

  const usersRes = await client.query<{
    user_id: string;
    full_name: string;
    email: string;
    role_code: string;
    profile_id: string | null;
    hire_date: Date | string | null;
    sick_balance_minutes: number | null;
    vacation_balance_minutes: number | null;
    last_sick_reset_year: number | null;
    last_vacation_accrued_week: Date | string | null;
  }>(
    `SELECT DISTINCT ON (u.id)
            u.id AS user_id,
            u.full_name,
            u.email,
            r.code AS role_code,
            epp.id AS profile_id,
            epp.hire_date,
            epp.sick_balance_minutes,
            epp.vacation_balance_minutes,
            epp.last_sick_reset_year,
            epp.last_vacation_accrued_week
     FROM user_shop_roles usr
     JOIN users u ON u.id = usr.user_id
     JOIN roles r ON r.id = usr.role_id
     LEFT JOIN employee_pto_profiles epp
       ON epp.shop_id = usr.shop_id AND epp.user_id = u.id
     WHERE usr.shop_id = $1
       AND u.is_active = true
       ${filterUserId ? 'AND u.id = $2' : ''}
     ORDER BY u.id, u.full_name ASC`,
    filterUserId ? [shopId, filterUserId] : [shopId],
  );

  const ytdRes = await client.query<{ user_id: string; ytd_minutes: string }>(
    `SELECT user_id, COALESCE(SUM(delta_minutes), 0)::text AS ytd_minutes
     FROM pto_ledger_entries
     WHERE shop_id = $1
       AND pto_type = 'VACATION'
       AND entry_kind = 'WEEKLY_ACCRUAL'
       AND EXTRACT(YEAR FROM effective_date)::int = $2
     GROUP BY user_id`,
    [shopId, currentYear],
  );
  const ytdMap = new Map<string, number>();
  for (const r of ytdRes.rows) {
    ytdMap.set(r.user_id, Math.max(0, Number(r.ytd_minutes)));
  }

  const tierInputs = policy.vacation_milestones.map((m) => ({
    minYears: m.min_years,
    annualHours: m.annual_hours,
  }));

  const profiles = usersRes.rows
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
    .map((row) => {
      const hireDate = row.hire_date ? toDateStr(row.hire_date) : localToday;
      const tier = resolveVacationMilestoneTier(hireDate, localToday, tierInputs);
      const sickEligibleDate = addDaysYmd(hireDate, policy.sick_waiting_period_days);
      return EmployeePtoProfileDtoSchema.parse({
        id: row.profile_id ?? null,
        shop_id: shopId,
        user_id: row.user_id,
        employee_name: row.full_name,
        employee_email: row.email,
        role_code: row.role_code,
        hire_date: hireDate,
        completed_years: tier.completedYears,
        vacation_annual_hours: tier.annualHours,
        sick_granted_year: row.last_sick_reset_year ?? null,
        sick_balance_minutes: Math.max(0, Number(row.sick_balance_minutes ?? 0)),
        vacation_balance_minutes: Math.max(0, Number(row.vacation_balance_minutes ?? 0)),
        vacation_accrued_ytd_minutes: ytdMap.get(row.user_id) ?? 0,
        last_accrued_through: row.last_vacation_accrued_week
          ? toDateStr(row.last_vacation_accrued_week)
          : null,
        sick_eligible_date: sickEligibleDate,
        is_sick_eligible: localToday >= sickEligibleDate,
      });
    });

  return {
    profiles,
    milestones: policy.vacation_milestones,
    policy,
    localToday,
  };
}

function mapDbPtoTypeToContract(raw: string): PtoType {
  return raw === 'SICK' ? 'SICK' : 'VACATION';
}

function mapDbPtoStatusToContract(raw: string): PtoRequestStatus {
  if (raw === 'APPROVED' || raw === 'DENIED' || raw === 'APPLIED') return raw;
  return 'PENDING';
}

export async function listShopPtoRequests(
  client: PoolClient,
  shopId: string,
  options?: { userId?: string; status?: string },
): Promise<PtoRequestDto[]> {
  const params: unknown[] = [shopId];
  const clauses = ['pr.shop_id = $1', `pr.pto_type IN ('SICK', 'VACATION')`, `pr.status <> 'CANCELLED'`];
  if (options?.userId) {
    params.push(options.userId);
    clauses.push(`pr.user_id = $${params.length}`);
  }
  if (options?.status) {
    params.push(options.status);
    clauses.push(`pr.status = $${params.length}`);
  }

  const res = await client.query<{
    id: string;
    shop_id: string;
    user_id: string;
    employee_name: string;
    pto_type: string;
    start_date: Date | string;
    requested_minutes: number;
    reason: string | null;
    status: string;
    reviewed_by_user_id: string | null;
    reviewed_by_name: string | null;
    reviewed_at: Date | string | null;
    decision_notes: string | null;
    applied_payroll_period_id: string | null;
    created_at: Date | string;
  }>(
    `SELECT pr.id, pr.shop_id, pr.user_id, u.full_name AS employee_name,
            pr.pto_type, pr.start_date, pr.requested_minutes, pr.reason, pr.status,
            pr.reviewed_by_user_id, ru.full_name AS reviewed_by_name, pr.reviewed_at,
            pr.decision_notes, pr.applied_payroll_period_id, pr.created_at
     FROM pto_requests pr
     JOIN users u ON u.id = pr.user_id
     LEFT JOIN users ru ON ru.id = pr.reviewed_by_user_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY pr.created_at DESC
     LIMIT 200`,
    params,
  );

  return res.rows.map((r) => {
    const mins = Math.max(1, Number(r.requested_minutes));
    const hundredths = Math.max(1, Math.round((mins * 100) / 60));
    return PtoRequestDtoSchema.parse({
      id: r.id,
      shop_id: r.shop_id,
      user_id: r.user_id,
      employee_name: r.employee_name,
      pto_type: mapDbPtoTypeToContract(r.pto_type),
      request_date: toDateStr(r.start_date),
      hours_requested_hundredths: hundredths,
      minutes_requested: mins,
      reason: r.reason?.trim() || 'Time off request',
      status: mapDbPtoStatusToContract(r.status),
      reviewed_by_user_id: r.reviewed_by_user_id ?? null,
      reviewed_by_name: r.reviewed_by_name ?? null,
      reviewed_at: toIsoOrNull(r.reviewed_at),
      review_note: r.decision_notes ?? null,
      applied_payroll_period_id: r.applied_payroll_period_id ?? null,
      created_at: toIso(r.created_at),
    });
  });
}

function mapDbLedgerKindToContract(dbKind: string, deltaMinutes: number): PtoLedgerEntryKind {
  if (dbKind === 'ANNUAL_RESET') {
    return deltaMinutes < 0 ? 'JAN1_SICK_RESET_EXPIRE' : 'JAN1_SICK_GRANT';
  }
  if (dbKind === 'WEEKLY_ACCRUAL') return 'VACATION_ACCRUAL';
  if (dbKind === 'REQUEST_DEDUCTION') return 'REQUEST_USAGE_DEBIT';
  return 'MANUAL_ADJUSTMENT';
}

export async function listEmployeePtoLedger(
  client: PoolClient,
  shopId: string,
  userId: string,
): Promise<PtoLedgerEntryDto[]> {
  const res = await client.query<{
    id: string;
    user_id: string;
    pto_type: string;
    entry_kind: string;
    delta_minutes: number;
    balance_after_minutes: number;
    effective_date: Date | string;
    notes: string | null;
    created_at: Date | string;
  }>(
    `SELECT id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes,
            effective_date, notes, created_at
     FROM pto_ledger_entries
     WHERE shop_id = $1 AND user_id = $2 AND pto_type IN ('SICK', 'VACATION')
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [shopId, userId],
  );

  return res.rows.map((r) => {
    const eff = toDateStr(r.effective_date);
    return PtoLedgerEntryDtoSchema.parse({
      id: r.id,
      user_id: r.user_id,
      pto_type: mapDbPtoTypeToContract(r.pto_type),
      entry_kind: mapDbLedgerKindToContract(r.entry_kind, r.delta_minutes),
      delta_minutes: Number(r.delta_minutes),
      balance_after_minutes: Math.max(0, Number(r.balance_after_minutes)),
      effective_date: eff,
      reference_key: `${r.entry_kind.toLowerCase()}-${eff}-${r.id.slice(0, 8)}`,
      note: r.notes ?? null,
      created_at: toIso(r.created_at),
    });
  });
}

export async function buildTechPtoSummary(
  client: PoolClient,
  shopId: string,
  userId: string,
): Promise<TechPtoSummaryResponse> {
  const { profiles, milestones, policy, localToday } = await listShopPtoProfiles(
    client,
    shopId,
    userId,
  );
  let profile = profiles[0];
  if (!profile) {
    await ensureEmployeePtoProfileRow(client, shopId, userId, localToday);
    const reloaded = await listShopPtoProfiles(client, shopId, userId);
    profile = reloaded.profiles[0]!;
  } else if (!profile.id) {
    await ensureEmployeePtoProfileRow(client, shopId, userId, profile.hire_date);
    const reloaded = await listShopPtoProfiles(client, shopId, userId);
    profile = reloaded.profiles[0]!;
  }

  const requests = await listShopPtoRequests(client, shopId, { userId });
  const ledger = await listEmployeePtoLedger(client, shopId, userId);

  return TechPtoSummaryResponseSchema.parse({
    profile,
    milestones,
    sick_allow_rollover: policy.sick_allow_rollover,
    sick_frontload_minutes: policy.sick_frontload_minutes,
    requests,
    ledger,
  });
}
