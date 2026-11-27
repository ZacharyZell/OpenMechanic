import { FinanceMathError, maxBigInt, mulDivHalfUp } from './rounding.js';

export const MAX_MARKETPLACE_COMMISSION_BPS = 2500;

export type PoSlaStatus = 'PENDING' | 'ON_TIME' | 'AT_RISK' | 'LATE' | 'MISSED';

export interface CalculateMarketplaceFeeInput {
  partsSubtotalCents: bigint;
  commissionBps: number;
  cancelled?: boolean;
}

/**
 * Computes pure BigInt marketplace attribution fee in integer cents using round-half-up.
 * Strictly excludes core charges, freight, and sales tax; returns 0n when cancelled.
 */
export function calculateMarketplaceFeeCents(input: CalculateMarketplaceFeeInput): bigint;
export function calculateMarketplaceFeeCents(
  partsSubtotalCents: bigint,
  commissionBps: number,
  cancelled?: boolean,
): bigint;
export function calculateMarketplaceFeeCents(
  arg1: bigint | CalculateMarketplaceFeeInput,
  arg2?: number,
  arg3?: boolean,
): bigint {
  const partsSubtotalCents = typeof arg1 === 'bigint' ? arg1 : arg1.partsSubtotalCents;
  const commissionBps = typeof arg1 === 'bigint' ? arg2 : arg1.commissionBps;
  const cancelled = typeof arg1 === 'bigint' ? Boolean(arg3) : Boolean(arg1.cancelled);

  if (partsSubtotalCents < 0n) {
    throw new FinanceMathError(`partsSubtotalCents must be >= 0n, got ${partsSubtotalCents}`);
  }
  if (
    commissionBps === undefined ||
    !Number.isInteger(commissionBps) ||
    commissionBps < 0 ||
    commissionBps > MAX_MARKETPLACE_COMMISSION_BPS
  ) {
    throw new FinanceMathError(
      `commissionBps must be an integer between 0 and ${MAX_MARKETPLACE_COMMISSION_BPS}, got ${String(commissionBps)}`,
    );
  }

  if (cancelled || partsSubtotalCents === 0n || commissionBps === 0) {
    return 0n;
  }

  return mulDivHalfUp(partsSubtotalCents, BigInt(commissionBps), 10000n);
}

export interface PoPartsFeeLineInput {
  qtyMicro: bigint;
  unitCostCents: bigint;
  cancelled?: boolean;
}

/**
 * Sums net attributable PO parts subtotal in integer cents from 10^4 fixed-point micro-quantities
 * and unit cost cents. Strictly excludes core_cost_cents, freight, and sales tax.
 */
export function calculatePoPartsSubtotalCents(
  lines: ReadonlyArray<PoPartsFeeLineInput>,
): bigint {
  let subtotal = 0n;
  for (const line of lines) {
    if (line.cancelled) {
      continue;
    }
    if (line.qtyMicro < 0n) {
      throw new FinanceMathError(`PO line qtyMicro must be >= 0n, got ${line.qtyMicro}`);
    }
    if (line.unitCostCents < 0n) {
      throw new FinanceMathError(`PO line unitCostCents must be >= 0n, got ${line.unitCostCents}`);
    }
    if (line.qtyMicro === 0n || line.unitCostCents === 0n) {
      continue;
    }
    subtotal += mulDivHalfUp(line.qtyMicro, line.unitCostCents, 10000n);
  }
  return maxBigInt(0n, subtotal);
}

export interface PromisedEtaInput {
  orderedAt: Date;
  cutoffTimeLocal: string;
  timezone: string;
  hotshotEtaMinutes: number;
}

function getLocalWallClockParts(
  date: Date,
  timezone: string,
): { year: number; month: number; day: number; weekday: string; timeStr: string; hour: number; minute: number; second: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = fmt.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const second = Number(get('second'));
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: get('weekday'),
    timeStr: `${hh}:${mm}:${ss}`,
    hour,
    minute,
    second,
  };
}

function getTimeZoneOffsetMs(date: Date, timezone: string): number {
  const local = getLocalWallClockParts(date, timezone);
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
  );
  return asUtc - date.getTime();
}

function localWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): Date {
  const approxUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getTimeZoneOffsetMs(new Date(approxUtc), timezone);
  const candidate = approxUtc - offset1;
  const offset2 = getTimeZoneOffsetMs(new Date(candidate), timezone);
  return new Date(approxUtc - offset2);
}

/**
 * Computes promised delivery ETA based on branch local cutoff time and hotshot duration.
 * Orders placed after cutoff roll to the next business day (skipping Sunday) at 09:00 local + ETA.
 */
export function computePromisedEtaAt(input: PromisedEtaInput): Date {
  const { orderedAt, cutoffTimeLocal, timezone, hotshotEtaMinutes } = input;
  const normalizedCutoff =
    cutoffTimeLocal.length === 5 ? `${cutoffTimeLocal}:00` : cutoffTimeLocal;
  const local = getLocalWallClockParts(orderedAt, timezone);

  if (local.timeStr <= normalizedCutoff) {
    return new Date(orderedAt.getTime() + hotshotEtaMinutes * 60_000);
  }

  // Advance to next calendar day at 09:00 local; if Sunday, roll one more day to Monday
  const nextCalUtc = new Date(Date.UTC(local.year, local.month - 1, local.day + 1, 12, 0, 0));
  const nextWeekday = getLocalWallClockParts(nextCalUtc, timezone).weekday;
  const dayOffset = nextWeekday === 'Sun' ? 2 : 1;
  const targetCal = new Date(Date.UTC(local.year, local.month - 1, local.day + dayOffset, 12, 0, 0));
  const targetLocal = getLocalWallClockParts(targetCal, timezone);
  const nextOpenUtc = localWallClockToUtc(
    targetLocal.year,
    targetLocal.month,
    targetLocal.day,
    9,
    0,
    0,
    timezone,
  );
  return new Date(nextOpenUtc.getTime() + hotshotEtaMinutes * 60_000);
}

export interface EvaluatePoSlaInput {
  status: string;
  promisedEtaAt: Date | null;
  deliveredAt: Date | null;
  hasBackorderedLine: boolean;
  now?: Date;
}

export interface EvaluatedPoSla {
  stored: PoSlaStatus;
  effective: PoSlaStatus;
  lateMinutes: number;
}

/**
 * Deterministic PO SLA evaluator separating persisted `stored` status from live `effective` read state.
 */
export function evaluatePoSlaStatus(input: EvaluatePoSlaInput): EvaluatedPoSla {
  const now = input.now ?? new Date();
  const { status, promisedEtaAt, deliveredAt, hasBackorderedLine } = input;

  let stored: PoSlaStatus = 'PENDING';
  if (
    status === 'CANCELLED' ||
    (hasBackorderedLine && promisedEtaAt !== null && now.getTime() > promisedEtaAt.getTime())
  ) {
    stored = 'MISSED';
  } else if (deliveredAt !== null) {
    if (promisedEtaAt === null || deliveredAt.getTime() <= promisedEtaAt.getTime()) {
      stored = 'ON_TIME';
    } else {
      stored = 'LATE';
    }
  }

  if (deliveredAt !== null) {
    const lateMinutes =
      promisedEtaAt !== null && deliveredAt.getTime() > promisedEtaAt.getTime()
        ? Math.max(1, Math.floor((deliveredAt.getTime() - promisedEtaAt.getTime()) / 60_000))
        : 0;
    return { stored, effective: stored, lateMinutes };
  }

  if (stored === 'MISSED') {
    const lateMinutes =
      promisedEtaAt !== null && now.getTime() > promisedEtaAt.getTime()
        ? Math.max(1, Math.floor((now.getTime() - promisedEtaAt.getTime()) / 60_000))
        : 0;
    return { stored, effective: 'MISSED', lateMinutes };
  }

  if (promisedEtaAt === null) {
    return { stored, effective: 'PENDING', lateMinutes: 0 };
  }

  const diffMs = promisedEtaAt.getTime() - now.getTime();
  if (diffMs < 0) {
    return {
      stored,
      effective: 'LATE',
      lateMinutes: Math.max(1, Math.floor(-diffMs / 60_000)),
    };
  }
  if (diffMs <= 15 * 60_000) {
    return { stored, effective: 'AT_RISK', lateMinutes: 0 };
  }
  return { stored, effective: 'ON_TIME', lateMinutes: 0 };
}
