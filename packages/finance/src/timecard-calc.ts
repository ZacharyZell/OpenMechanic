import { mulDivHalfUp } from './rounding.js';

export type TimecardRoundingMode = 'none' | '5m' | '6m' | '15m';
export type TimecardOvertimeRule = 'ca_daily_8h' | 'standard_weekly_40h';

export interface TimecardDayInput {
  date: string;
  day_label?: string;
  am_in: string | null;
  lunch_out: string | null;
  lunch_in: string | null;
  pm_out: string | null;
  notes?: string | null;
}

export interface TimecardDayCalculation {
  date: string;
  dayLabel: string;
  rawAmInMinutes: number | null;
  rawLunchOutMinutes: number | null;
  rawLunchInMinutes: number | null;
  rawPmOutMinutes: number | null;
  amInMinutes: number | null;
  lunchOutMinutes: number | null;
  lunchInMinutes: number | null;
  pmOutMinutes: number | null;
  amInFormatted: string;
  lunchOutFormatted: string;
  lunchInFormatted: string;
  pmOutFormatted: string;
  grossSpanMinutes: number;
  lunchMinutes: number;
  netWorkedMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
  doubleTimeMinutes: number;
  mealBreakWarning: boolean;
  mealBreakWarningMessage: string | null;
  validationError: string | null;
  hasWorkedShift: boolean;
  formattedNetHm: string;
  formattedNetDecimal: string;
}

export interface TimecardWeekCalculation {
  roundingMode: TimecardRoundingMode;
  overtimeRule: TimecardOvertimeRule;
  days: TimecardDayCalculation[];
  totalGrossSpanMinutes: number;
  totalLunchMinutes: number;
  totalNetMinutes: number;
  totalRegularMinutes: number;
  totalOvertimeMinutes: number;
  totalDoubleTimeMinutes: number;
  mealWarningCount: number;
  hasValidationErrors: boolean;
  formattedTotalHm: string;
  formattedTotalDecimal: string;
  formattedTotalRegularDecimal: string;
  formattedTotalOvertimeDecimal: string;
  formattedTotalDoubleTimeDecimal: string;
}

const HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Parses a strict 24-hour `HH:MM` string into integer minutes from midnight `[0..1439]`.
 */
export function parseHhMmToMinutes(hhmm: string | null | undefined): number | null {
  if (typeof hhmm !== 'string') return null;
  const trimmed = hhmm.trim();
  if (!trimmed) return null;
  const match = HH_MM_REGEX.exec(trimmed);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Formats integer minutes from midnight `[0..1439]` as `HH:MM`.
 */
export function formatMinutesToHhMm(minutes: number): string {
  const clamped = Math.min(1439, Math.max(0, Math.round(minutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Formats a `HH:MM` string into readable 12-hour clock notation (e.g. `08:02` -> `8:02 AM`).
 */
export function formatMinutesTo12Hour(hhmm: string | null | undefined): string {
  const mins = parseHhMmToMinutes(hhmm);
  if (mins === null) return '—';
  const hh24 = Math.floor(mins / 60);
  const mm = mins % 60;
  const period = hh24 >= 12 ? 'PM' : 'AM';
  const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
  return `${hh12}:${String(mm).padStart(2, '0')} ${period}`;
}

/**
 * Rounds an integer minute-of-day timestamp to the nearest punch-rounding increment.
 */
export function roundMinutesOfDay(minutes: number, mode: TimecardRoundingMode): number {
  const base = Math.min(1439, Math.max(0, Math.round(minutes)));
  if (mode === 'none') return base;
  const step = mode === '5m' ? 5 : mode === '6m' ? 6 : 15;
  const rounded = Math.round(base / step) * step;
  return Math.min(1439, Math.max(0, rounded));
}

/**
 * Formats non-negative integer minutes as `Xh YYm` (e.g. `2350` -> `39h 10m`).
 */
export function formatMinutesHm(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

/**
 * Formats non-negative integer minutes as fixed 2-decimal hours using exact BigInt half-up rounding.
 */
export function formatMinutesDecimalHours(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hundredths = mulDivHalfUp(BigInt(safe), 100n, 60n);
  const intPart = hundredths / 100n;
  const fracPart = hundredths % 100n;
  return `${intPart}.${String(fracPart).padStart(2, '0')}`;
}

const WEEKDAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * Derives a clean default Mon–Fri day label from `YYYY-MM-DD` without local-TZ drift.
 */
export function deriveDayLabelFromYmd(ymd: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return ymd;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const wd = WEEKDAY_NAMES_SHORT[dt.getUTCDay()] ?? 'Day';
  return `${wd} ${match[2]}/${match[3]}`;
}

/**
 * Calculates daily worked hours, lunch duration, CA meal compliance warning, and daily OT/DT split.
 */
export function calculateTimecardDay(
  day: TimecardDayInput,
  roundingMode: TimecardRoundingMode,
  overtimeRule: TimecardOvertimeRule,
): TimecardDayCalculation {
  const dayLabel = day.day_label?.trim() || deriveDayLabelFromYmd(day.date);

  const rawAmIn = parseHhMmToMinutes(day.am_in);
  const rawLunchOut = parseHhMmToMinutes(day.lunch_out);
  const rawLunchIn = parseHhMmToMinutes(day.lunch_in);
  const rawPmOut = parseHhMmToMinutes(day.pm_out);

  const amIn = rawAmIn !== null ? roundMinutesOfDay(rawAmIn, roundingMode) : null;
  const lunchOut = rawLunchOut !== null ? roundMinutesOfDay(rawLunchOut, roundingMode) : null;
  const lunchIn = rawLunchIn !== null ? roundMinutesOfDay(rawLunchIn, roundingMode) : null;
  const pmOut = rawPmOut !== null ? roundMinutesOfDay(rawPmOut, roundingMode) : null;

  let validationError: string | null = null;
  const hasAnyLunch = lunchOut !== null || lunchIn !== null;
  const hasBothLunch = lunchOut !== null && lunchIn !== null;
  const hasAnyShift = amIn !== null || pmOut !== null;
  const hasWorkedShift = amIn !== null && pmOut !== null;

  if ((day.am_in && rawAmIn === null) || (day.pm_out && rawPmOut === null)) {
    validationError = 'Enter valid HH:MM timestamps for AM In and PM Out';
  } else if ((day.lunch_out && rawLunchOut === null) || (day.lunch_in && rawLunchIn === null)) {
    validationError = 'Enter valid HH:MM timestamps for Lunch Out and Lunch In';
  } else if (hasAnyShift && !hasWorkedShift) {
    validationError = 'Both AM In and PM Out are required for a worked shift';
  } else if (!hasWorkedShift && hasAnyLunch) {
    validationError = 'AM In and PM Out are required when a lunch break is entered';
  } else if (hasAnyLunch && !hasBothLunch) {
    validationError = 'Both Lunch Out and Lunch In are required when a lunch break is entered';
  } else if (hasWorkedShift && pmOut < amIn) {
    validationError = 'PM Out must be on or after AM In';
  } else if (hasWorkedShift && hasBothLunch) {
    if (lunchOut < amIn || lunchIn < lunchOut || pmOut < lunchIn) {
      validationError =
        'Punches must follow chronological order (AM In ≤ Lunch Out ≤ Lunch In ≤ PM Out)';
    }
  }

  let grossSpanMinutes = 0;
  let lunchMinutes = 0;
  let netWorkedMinutes = 0;

  if (!validationError && hasWorkedShift) {
    grossSpanMinutes = Math.max(0, pmOut - amIn);
    lunchMinutes = hasBothLunch ? Math.max(0, lunchIn - lunchOut) : 0;
    netWorkedMinutes = Math.max(0, grossSpanMinutes - lunchMinutes);
  }

  const mealBreakWarning =
    !validationError && hasWorkedShift && grossSpanMinutes > 300 && lunchMinutes < 30;
  const mealBreakWarningMessage = mealBreakWarning
    ? lunchMinutes === 0
      ? 'Shift exceeds 5h without a meal break (CA § 512)'
      : 'Shift exceeds 5h with a meal break under 30m (CA § 512)'
    : null;

  let regularMinutes = netWorkedMinutes;
  let overtimeMinutes = 0;
  let doubleTimeMinutes = 0;

  if (overtimeRule === 'ca_daily_8h') {
    regularMinutes = Math.min(480, netWorkedMinutes);
    overtimeMinutes = Math.max(0, Math.min(240, netWorkedMinutes - 480));
    doubleTimeMinutes = Math.max(0, netWorkedMinutes - 720);
  }

  return {
    date: day.date,
    dayLabel,
    rawAmInMinutes: rawAmIn,
    rawLunchOutMinutes: rawLunchOut,
    rawLunchInMinutes: rawLunchIn,
    rawPmOutMinutes: rawPmOut,
    amInMinutes: amIn,
    lunchOutMinutes: lunchOut,
    lunchInMinutes: lunchIn,
    pmOutMinutes: pmOut,
    amInFormatted: amIn !== null ? formatMinutesTo12Hour(formatMinutesToHhMm(amIn)) : '—',
    lunchOutFormatted:
      lunchOut !== null ? formatMinutesTo12Hour(formatMinutesToHhMm(lunchOut)) : '—',
    lunchInFormatted: lunchIn !== null ? formatMinutesTo12Hour(formatMinutesToHhMm(lunchIn)) : '—',
    pmOutFormatted: pmOut !== null ? formatMinutesTo12Hour(formatMinutesToHhMm(pmOut)) : '—',
    grossSpanMinutes,
    lunchMinutes,
    netWorkedMinutes,
    regularMinutes,
    overtimeMinutes,
    doubleTimeMinutes,
    mealBreakWarning,
    mealBreakWarningMessage,
    validationError,
    hasWorkedShift: !validationError && hasWorkedShift,
    formattedNetHm: formatMinutesHm(netWorkedMinutes),
    formattedNetDecimal: formatMinutesDecimalHours(netWorkedMinutes),
  };
}

/**
 * Calculates weekly totals, regular/OT/DT breakdown, and compliance counters matching OOXML formulas.
 */
export function calculateTimecardWeek(
  days: readonly TimecardDayInput[],
  roundingMode: TimecardRoundingMode,
  overtimeRule: TimecardOvertimeRule,
): TimecardWeekCalculation {
  const calculatedDays = days.map((d) => calculateTimecardDay(d, roundingMode, overtimeRule));

  let totalGrossSpanMinutes = 0;
  let totalLunchMinutes = 0;
  let totalNetMinutes = 0;
  let sumDailyRegular = 0;
  let sumDailyOvertime = 0;
  let sumDailyDoubleTime = 0;
  let mealWarningCount = 0;
  let hasValidationErrors = false;

  for (const d of calculatedDays) {
    totalGrossSpanMinutes += d.grossSpanMinutes;
    totalLunchMinutes += d.lunchMinutes;
    totalNetMinutes += d.netWorkedMinutes;
    sumDailyRegular += d.regularMinutes;
    sumDailyOvertime += d.overtimeMinutes;
    sumDailyDoubleTime += d.doubleTimeMinutes;
    if (d.mealBreakWarning) mealWarningCount += 1;
    if (d.validationError) hasValidationErrors = true;
  }

  let totalRegularMinutes = 0;
  let totalOvertimeMinutes = 0;
  let totalDoubleTimeMinutes = 0;

  if (overtimeRule === 'standard_weekly_40h') {
    totalRegularMinutes = Math.min(2400, totalNetMinutes);
    totalOvertimeMinutes = Math.max(0, totalNetMinutes - 2400);
    totalDoubleTimeMinutes = 0;
  } else {
    totalRegularMinutes = Math.min(2400, sumDailyRegular);
    totalOvertimeMinutes = sumDailyOvertime + Math.max(0, sumDailyRegular - 2400);
    totalDoubleTimeMinutes = sumDailyDoubleTime;
  }

  return {
    roundingMode,
    overtimeRule,
    days: calculatedDays,
    totalGrossSpanMinutes,
    totalLunchMinutes,
    totalNetMinutes,
    totalRegularMinutes,
    totalOvertimeMinutes,
    totalDoubleTimeMinutes,
    mealWarningCount,
    hasValidationErrors,
    formattedTotalHm: formatMinutesHm(totalNetMinutes),
    formattedTotalDecimal: formatMinutesDecimalHours(totalNetMinutes),
    formattedTotalRegularDecimal: formatMinutesDecimalHours(totalRegularMinutes),
    formattedTotalOvertimeDecimal: formatMinutesDecimalHours(totalOvertimeMinutes),
    formattedTotalDoubleTimeDecimal: formatMinutesDecimalHours(totalDoubleTimeMinutes),
  };
}
