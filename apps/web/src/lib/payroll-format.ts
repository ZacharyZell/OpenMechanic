import type {
  CommissionBasis,
  CommissionScope,
  EfficiencyBonusMode,
  FlagAttributionMode,
  PayPlanType,
  PayrollCadence,
  PayrollExportFormat,
  PayrollExportProvider,
  PayrollPeriodStatus,
} from '@openmechanic/contracts';

export const PAYROLL_STATUTORY_DISCLAIMER_TEXT =
  'Informational shop payroll and commission summary only. Separately tracks Hours Clocked, Customer Billed Hours, Flat-Rate Hours Flagged, Productive & Non-Productive Shop Time, and Paid Rest & Unpaid Meal Breaks. OpenMechanic does not perform tax withholding, garnishments, or official wage-statement issuance; verify all final payouts with your payroll provider.';

export const PAYROLL_CADENCE_OPTIONS: readonly {
  value: PayrollCadence;
  label: string;
}[] = [
  { value: 'WEEKLY', label: 'Weekly (Default)' },
  { value: 'BIWEEKLY', label: 'Biweekly (Every 2 Weeks)' },
  { value: 'SEMI_MONTHLY', label: 'Semi-Monthly (1–15 / 16–End)' },
  { value: 'MONTHLY', label: 'Monthly' },
];

export const WEEK_START_DAY_OPTIONS: readonly {
  value: number;
  label: string;
}[] = [
  { value: 1, label: 'Monday (Mon–Sun)' },
  { value: 0, label: 'Sunday (Sun–Sat)' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
];

export const PAY_PLAN_OPTIONS: readonly {
  value: PayPlanType;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  {
    value: 'FLAT_RATE',
    label: 'Flat-Rate Flagged Hours',
    shortLabel: 'Flat Rate',
    description: 'Paid per flagged hour plus optional efficiency tier bonus and CA § 226.2 break pay.',
  },
  {
    value: 'HOURLY',
    label: 'Hourly Clocked + Overtime',
    shortLabel: 'Hourly',
    description: 'Paid on regular and overtime clocked minutes.',
  },
  {
    value: 'FLAT_RATE_WITH_GUARANTEE',
    label: 'Flat-Rate with Guarantee Floor',
    shortLabel: 'Flat + Guarantee',
    description: 'Flat-rate flagged earnings topped up to a weekly hours or dollar guarantee floor.',
  },
  {
    value: 'HOURLY_PLUS_EFFICIENCY_BONUS',
    label: 'Hourly + Efficiency Tier Bonus',
    shortLabel: 'Hourly + Bonus',
    description: 'Hourly clocked base plus efficiency tier bonus on high billed-to-clocked production.',
  },
  {
    value: 'SALARY_PLUS_COMMISSION',
    label: 'Base Salary + Commission',
    shortLabel: 'Salary + Comm',
    description: 'Fixed per-period salary plus sales/GP% commission with optional GP gate.',
  },
  {
    value: 'COMMISSION_ONLY',
    label: 'Commission Only (w/ Optional Draw)',
    shortLabel: 'Commission Only',
    description: 'Commission earnings with optional recoverable per-period draw top-up.',
  },
];

export const COMMISSION_BASIS_OPTIONS: readonly {
  value: CommissionBasis;
  label: string;
}[] = [
  { value: 'LABOR_REVENUE', label: 'Labor Revenue (Net of Discounts)' },
  { value: 'PARTS_REVENUE', label: 'Parts Revenue (Net of Discounts)' },
  { value: 'TOTAL_REVENUE', label: 'Total Revenue (Excl. Tax & Cores)' },
  { value: 'PARTS_GROSS_PROFIT', label: 'Parts Gross Profit ($)' },
  { value: 'TOTAL_GROSS_PROFIT', label: 'Total Gross Profit ($)' },
];

export const COMMISSION_SCOPE_OPTIONS: readonly {
  value: CommissionScope;
  label: string;
}[] = [
  { value: 'ADVISOR_OWN_ROS', label: 'Advisor Own ROs' },
  { value: 'SHOP_WIDE', label: 'Shop-Wide Eligible Invoices' },
  { value: 'TECH_ASSIGNED_LINES', label: 'Tech Assigned Jobs/Lines' },
];

export const EFFICIENCY_BONUS_MODE_OPTIONS: readonly {
  value: EfficiencyBonusMode;
  label: string;
}[] = [
  { value: 'PER_FLAGGED_HOUR_ALL', label: 'Per Flagged Hour (All Hours)' },
  { value: 'PER_FLAGGED_HOUR_EXCESS', label: 'Per Flagged Hour (Excess Over Clocked)' },
  { value: 'FLAT_AMOUNT', label: 'Flat Period Bonus ($)' },
];

export const FLAG_ATTRIBUTION_OPTIONS: readonly {
  value: FlagAttributionMode;
  label: string;
}[] = [
  { value: 'FLAG_ON_COMPLETE', label: 'Flag on Tech Complete (Standard)' },
  { value: 'REQUIRE_INVOICED', label: 'Require RO Invoiced/Closed' },
];

export const PAYROLL_EXPORT_PROVIDER_OPTIONS: readonly {
  value: PayrollExportProvider;
  format: PayrollExportFormat;
  label: string;
}[] = [
  { value: 'GUSTO', format: 'gusto', label: 'Gusto CSV' },
  { value: 'ADP', format: 'adp', label: 'ADP RUN Standard (.csv)' },
  { value: 'QBO', format: 'qbo', label: 'QuickBooks Payroll CSV' },
  { value: 'OPENMECHANIC', format: 'openmechanic', label: 'Full Payroll Spreadsheet (.csv)' },
];

export const PAYROLL_STATUS_BADGE_MAP: Record<
  PayrollPeriodStatus,
  { label: string; variant: 'neutral' | 'monitor' | 'pass' | 'urgent' }
> = {
  DRAFT: { label: 'Draft', variant: 'monitor' },
  APPROVED: { label: 'Approved', variant: 'pass' },
  LOCKED: { label: 'Locked', variant: 'pass' },
  VOIDED: { label: 'Voided', variant: 'urgent' },
};

export function getPayPlanLabel(plan: PayPlanType, short = false): string {
  const found = PAY_PLAN_OPTIONS.find((item) => item.value === plan);
  if (!found) return plan;
  return short ? found.shortLabel : found.label;
}

export function getCommissionBasisLabel(basis: CommissionBasis | null): string {
  if (!basis) return 'None';
  return COMMISSION_BASIS_OPTIONS.find((b) => b.value === basis)?.label ?? basis;
}

function groupDigitsWithCommas(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function safeBigIntFromIntegerLike(value: number | bigint): bigint {
  if (typeof value === 'bigint') return value;
  if (!Number.isFinite(value)) return 0n;
  return BigInt(Math.round(value));
}

/**
 * Pure BigInt integer-cents currency formatter ($1,234.56 / -$12.34) with zero float division.
 */
export function formatCentsBigInt(centsInput: number | bigint): string {
  const cents = safeBigIntFromIntegerLike(centsInput);
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = groupDigitsWithCommas((abs / 100n).toString());
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}$${whole}.${frac}`;
}

/**
 * Formats integer cents as plain decimal input string (e.g. 2550 -> "25.50") using BigInt.
 */
export function formatCentsPlainInput(centsInput: number | bigint): string {
  const cents = safeBigIntFromIntegerLike(centsInput);
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Parses a signed or unsigned dollar decimal string into exact integer cents using string/BigInt arithmetic.
 */
export function parseDollarsToCentsInt(raw: string, allowNegative = false): number | null {
  const trimmed = raw.trim().replace(/[$,\s]/g, '');
  if (!trimmed) return 0;
  const match = /^([+-])?(\d+)(?:\.(\d*))?$/.exec(trimmed);
  if (!match) return null;
  const neg = match[1] === '-';
  if (neg && !allowNegative) return null;
  const wholePart = match[2] ?? '0';
  const fracRaw = match[3] ?? '';
  const padded = `${fracRaw}000`;
  const twoDigits = BigInt(padded.slice(0, 2));
  const thirdDigit = Number(padded[2] ?? '0');
  let cents = BigInt(wholePart) * 100n + twoDigits + (thirdDigit >= 5 ? 1n : 0n);
  if (neg) cents = -cents;
  return Number(cents);
}

/**
 * Converts minutes to hundredths of an hour with half-up BigInt rounding: e.g. 90 -> "1.50".
 */
export function formatMinutesAsHoursBigInt(minutesInput: number | bigint): string {
  const minutes = safeBigIntFromIntegerLike(minutesInput);
  const neg = minutes < 0n;
  const abs = neg ? -minutes : minutes;
  const hundredths = (abs * 100n + 30n) / 60n;
  const whole = (hundredths / 100n).toString();
  const frac = (hundredths % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Formats decimal hours (from number hundredths or raw number) cleanly via integer hundredths BigInt.
 */
export function formatHoursNumberBigInt(hours: number): string {
  const hundredths = Number.isFinite(hours) ? BigInt(Math.round(hours * 100)) : 0n;
  const neg = hundredths < 0n;
  const abs = neg ? -hundredths : hundredths;
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/**
 * Formats basis points (10_000 = 100.00%) into a percentage string via pure BigInt math.
 */
export function formatBpsAsPercentBigInt(bpsInput: number | bigint, decimals: 1 | 2 = 1): string {
  const bps = safeBigIntFromIntegerLike(bpsInput);
  const neg = bps < 0n;
  const abs = neg ? -bps : bps;
  if (decimals === 1) {
    const tenths = (abs + 5n) / 10n;
    const whole = (tenths / 10n).toString();
    const frac = (tenths % 10n).toString();
    return `${neg ? '-' : ''}${whole}.${frac}%`;
  }
  const whole = (abs / 100n).toString();
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}%`;
}

/**
 * Replaces raw backend column names inside statutory payroll disclaimers with plain-English labels.
 */
export function sanitizePayrollDisclaimer(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return PAYROLL_STATUTORY_DISCLAIMER_TEXT;
  return trimmed
    .replace(/\bflagged_hours\b/gi, 'Flat-Rate Hours Flagged')
    .replace(/\bclocked_minutes\b/gi, 'Hours Clocked')
    .replace(/\bnon_productive_minutes\b/gi, 'Shop / Non-Productive Time')
    .replace(/\bproductive_minutes\b/gi, 'Productive Time')
    .replace(/\bbilled_hours\b/gi, 'Customer Billed Hours')
    .replace(/\brest_break_minutes\b/gi, 'Paid Rest Breaks')
    .replace(/\bunpaid_meal_minutes\b/gi, 'Unpaid Meal Breaks');
}
