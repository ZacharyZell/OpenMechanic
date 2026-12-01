import type { LoanerComplianceStatus } from '@openmechanic/contracts';
import { FinanceMathError, mulDivHalfUp } from './rounding.js';

// ============================================================================
// V1.22 Pure BigInt Loaner Vehicle Compliance, Fuel Delta & Return Fee Engine
// ============================================================================

export interface FuelDeltaInput {
  fuelOutPct: number;
  fuelInPct: number;
}

export interface FuelDeltaResult {
  fuelOutPct: number;
  fuelInPct: number;
  signedDeltaPct: number;
  fuelDeficitPct: number;
  requiresRefuelFee: boolean;
}

export interface VehicleComplianceInput {
  insuranceExpiresDate: string | Date;
  registrationExpiresDate: string | Date;
  asOfDate: string | Date;
  expiringWindowDays?: number;
}

export interface VehicleComplianceResult {
  complianceStatus: LoanerComplianceStatus;
  insuranceDaysRemaining: number;
  registrationDaysRemaining: number;
  minDaysRemaining: number;
  isEligibleForCheckout: boolean;
}

export interface LoanerReturnSummaryInput {
  checkedOutAt: string | Date;
  dueBackAt: string | Date;
  returnedAt: string | Date;
  odometerOut: number;
  odometerIn: number;
  fuelOutPct: number;
  fuelInPct: number;
  dailyRateCents: bigint;
  includedMilesPerDay: number;
  excessMileRateCents: bigint;
  fuelFullTankFeeCents: bigint;
  lateDailyFeeCents: bigint;
  damageFeeCents?: bigint;
}

export interface LoanerReturnSummaryResult {
  daysOut: number;
  lateDays: number;
  milesDriven: number;
  includedMiles: number;
  excessMiles: number;
  fuelDeficitPct: number;
  rentalChargeCents: bigint;
  excessMileageFeeCents: bigint;
  fuelFeeCents: bigint;
  lateFeeCents: bigint;
  damageFeeCents: bigint;
  totalChargeCents: bigint;
}

function assertNonNegInt(val: number, label: string): void {
  if (!Number.isInteger(val) || val < 0) {
    throw new FinanceMathError(`${label} must be a non-negative integer (received ${val})`);
  }
}

function assertNonNegBigInt(val: bigint, label: string): void {
  if (val < 0n) {
    throw new FinanceMathError(`${label} must be >= 0n (received ${val.toString()})`);
  }
}

function parseUtcEpochDay(dateInput: string | Date): number {
  const iso =
    dateInput instanceof Date
      ? dateInput.toISOString().slice(0, 10)
      : dateInput.trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) {
    throw new FinanceMathError(`Invalid calendar date "${String(dateInput)}"`);
  }
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function parseTimestampMs(ts: string | Date, label: string): number {
  const ms = ts instanceof Date ? ts.getTime() : Date.parse(ts);
  if (!Number.isFinite(ms)) {
    throw new FinanceMathError(`Invalid timestamp for ${label}`);
  }
  return ms;
}

/**
 * Evaluates 0..100 integer fuel level delta between checkout and return.
 */
export function evaluateFuelDelta(input: FuelDeltaInput): FuelDeltaResult {
  if (!Number.isInteger(input.fuelOutPct) || input.fuelOutPct < 0 || input.fuelOutPct > 100) {
    throw new FinanceMathError('fuelOutPct must be an integer in 0..100');
  }
  if (!Number.isInteger(input.fuelInPct) || input.fuelInPct < 0 || input.fuelInPct > 100) {
    throw new FinanceMathError('fuelInPct must be an integer in 0..100');
  }
  const signedDeltaPct = input.fuelInPct - input.fuelOutPct;
  const fuelDeficitPct = Math.max(0, input.fuelOutPct - input.fuelInPct);
  return {
    fuelOutPct: input.fuelOutPct,
    fuelInPct: input.fuelInPct,
    signedDeltaPct,
    fuelDeficitPct,
    requiresRefuelFee: fuelDeficitPct > 0,
  };
}

/**
 * Evaluates courtesy loaner vehicle insurance & registration compliance using UTC calendar days.
 */
export function evaluateVehicleComplianceStatus(
  input: VehicleComplianceInput,
): VehicleComplianceResult {
  const expiringWindowDays = input.expiringWindowDays ?? 30;
  assertNonNegInt(expiringWindowDays, 'expiringWindowDays');

  const asOfDay = parseUtcEpochDay(input.asOfDate);
  const insuranceDaysRemaining = parseUtcEpochDay(input.insuranceExpiresDate) - asOfDay;
  const registrationDaysRemaining = parseUtcEpochDay(input.registrationExpiresDate) - asOfDay;
  const minDaysRemaining = Math.min(insuranceDaysRemaining, registrationDaysRemaining);

  let complianceStatus: LoanerComplianceStatus = 'VALID';
  if (minDaysRemaining < 0) {
    complianceStatus = 'EXPIRED';
  } else if (minDaysRemaining <= expiringWindowDays) {
    complianceStatus = 'EXPIRING_30D';
  }

  return {
    complianceStatus,
    insuranceDaysRemaining,
    registrationDaysRemaining,
    minDaysRemaining,
    isEligibleForCheckout: complianceStatus !== 'EXPIRED',
  };
}

/**
 * Computes courtesy loaner agreement return charges in pure BigInt integer cents.
 */
export function computeLoanerReturnSummary(
  input: LoanerReturnSummaryInput,
): LoanerReturnSummaryResult {
  assertNonNegInt(input.odometerOut, 'odometerOut');
  assertNonNegInt(input.odometerIn, 'odometerIn');
  if (input.odometerIn < input.odometerOut) {
    throw new FinanceMathError('odometerIn must be >= odometerOut');
  }
  assertNonNegInt(input.includedMilesPerDay, 'includedMilesPerDay');
  assertNonNegBigInt(input.dailyRateCents, 'dailyRateCents');
  assertNonNegBigInt(input.excessMileRateCents, 'excessMileRateCents');
  assertNonNegBigInt(input.fuelFullTankFeeCents, 'fuelFullTankFeeCents');
  assertNonNegBigInt(input.lateDailyFeeCents, 'lateDailyFeeCents');
  const damageFeeCents = input.damageFeeCents ?? 0n;
  assertNonNegBigInt(damageFeeCents, 'damageFeeCents');

  const checkedOutMs = parseTimestampMs(input.checkedOutAt, 'checkedOutAt');
  const dueBackMs = parseTimestampMs(input.dueBackAt, 'dueBackAt');
  const returnedMs = parseTimestampMs(input.returnedAt, 'returnedAt');

  const daysOut = Math.max(1, Math.ceil(Math.max(0, returnedMs - checkedOutMs) / 86_400_000));
  const lateDays = returnedMs > dueBackMs ? Math.ceil((returnedMs - dueBackMs) / 86_400_000) : 0;

  const milesDriven = input.odometerIn - input.odometerOut;
  const includedMiles = daysOut * input.includedMilesPerDay;
  const excessMiles = Math.max(0, milesDriven - includedMiles);

  const fuelDelta = evaluateFuelDelta({
    fuelOutPct: input.fuelOutPct,
    fuelInPct: input.fuelInPct,
  });

  const rentalChargeCents = BigInt(daysOut) * input.dailyRateCents;
  const excessMileageFeeCents = BigInt(excessMiles) * input.excessMileRateCents;
  const fuelFeeCents =
    fuelDelta.fuelDeficitPct > 0
      ? mulDivHalfUp(input.fuelFullTankFeeCents, BigInt(fuelDelta.fuelDeficitPct), 100n)
      : 0n;
  const lateFeeCents = BigInt(lateDays) * input.lateDailyFeeCents;
  const totalChargeCents =
    rentalChargeCents + excessMileageFeeCents + fuelFeeCents + lateFeeCents + damageFeeCents;

  return {
    daysOut,
    lateDays,
    milesDriven,
    includedMiles,
    excessMiles,
    fuelDeficitPct: fuelDelta.fuelDeficitPct,
    rentalChargeCents,
    excessMileageFeeCents,
    fuelFeeCents,
    lateFeeCents,
    damageFeeCents,
    totalChargeCents,
  };
}
