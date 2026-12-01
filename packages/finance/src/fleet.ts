import type { FleetDotStatus, FleetPmStatus } from '@openmechanic/contracts';
import { FinanceMathError } from './rounding.js';

// ============================================================================
// V1.20 Pure BigInt Fleet Finance, Spending Caps, PM Triggers & DOT Compliance
// ============================================================================

export interface EvaluateFleetSpendingCapInput {
  roTotalCents: bigint;
  autoApproveCapCents: bigint | null;
  poRequired: boolean;
  fleetPoNumber: string | null | undefined;
  poRegexPattern: string | null | undefined;
  openArCents: bigint;
  creditLimitCents: bigint | null;
}

export interface EvaluateFleetSpendingCapResult {
  trimmedPoNumber: string | null;
  poPresent: boolean;
  poPatternValid: boolean;
  exceedsSpendingCap: boolean;
  overCapCents: bigint;
  projectedArCents: bigint;
  hasCreditLimit: boolean;
  exceedsCreditLimit: boolean;
  remainingCreditCents: bigint | null;
  autoApproveEligible: boolean;
}

function assertNonNegBigInt(val: bigint, label: string): void {
  if (val < 0n) {
    throw new FinanceMathError(`${label} must be >= 0n (received ${val.toString()})`);
  }
}

/**
 * Evaluates PO presence/regex, BigInt spending cap, and credit limit headroom.
 */
export function evaluateFleetSpendingCap(
  input: EvaluateFleetSpendingCapInput,
): EvaluateFleetSpendingCapResult {
  assertNonNegBigInt(input.roTotalCents, 'roTotalCents');
  assertNonNegBigInt(input.openArCents, 'openArCents');
  if (input.autoApproveCapCents !== null) {
    assertNonNegBigInt(input.autoApproveCapCents, 'autoApproveCapCents');
  }
  if (input.creditLimitCents !== null) {
    assertNonNegBigInt(input.creditLimitCents, 'creditLimitCents');
  }

  const trimmedPoNumber = input.fleetPoNumber?.trim() || null;
  const poPresent = trimmedPoNumber !== null;

  let poPatternValid = true;
  if (input.poRegexPattern && input.poRegexPattern.trim().length > 0 && poPresent) {
    const pat = input.poRegexPattern.trim();
    if (pat.length > 128) {
      poPatternValid = false;
    } else {
      try {
        const re = new RegExp(pat);
        poPatternValid = re.test(trimmedPoNumber);
      } catch {
        poPatternValid = false;
      }
    }
  } else if (input.poRequired && !poPresent) {
    poPatternValid = false;
  }

  const exceedsSpendingCap =
    input.autoApproveCapCents !== null && input.roTotalCents > input.autoApproveCapCents;
  const overCapCents =
    exceedsSpendingCap && input.autoApproveCapCents !== null
      ? input.roTotalCents - input.autoApproveCapCents
      : 0n;

  const projectedArCents = input.openArCents + input.roTotalCents;
  const hasCreditLimit = input.creditLimitCents !== null && input.creditLimitCents > 0n;
  const exceedsCreditLimit = hasCreditLimit && projectedArCents > input.creditLimitCents!;
  const remainingCreditCents = hasCreditLimit
    ? input.creditLimitCents! > input.openArCents
      ? input.creditLimitCents! - input.openArCents
      : 0n
    : null;

  const autoApproveEligible =
    (!input.poRequired || (poPresent && poPatternValid)) &&
    !exceedsSpendingCap &&
    !exceedsCreditLimit;

  return {
    trimmedPoNumber,
    poPresent,
    poPatternValid,
    exceedsSpendingCap,
    overCapCents,
    projectedArCents,
    hasCreditLimit,
    exceedsCreditLimit,
    remainingCreditCents,
    autoApproveEligible,
  };
}

export const evaluateEffectiveSpendingCap = evaluateFleetSpendingCap;

function parseUtcEpochDay(dateInput: string | Date): number {
  let iso: string;
  if (dateInput instanceof Date) {
    iso = dateInput.toISOString().slice(0, 10);
  } else {
    iso = dateInput.trim().slice(0, 10);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) {
    throw new FinanceMathError(`Invalid calendar date "${String(dateInput)}"`);
  }
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function addUtcDaysIso(dateInput: string | Date, deltaDays: number): string {
  const epochDay = parseUtcEpochDay(dateInput);
  const target = new Date((epochDay + deltaDays) * 86_400_000);
  return target.toISOString().slice(0, 10);
}

export interface EvaluatePmRuleStatusInput {
  currentOdometer: number | null;
  nextDueMileage: number | null;
  nextDueDate: string | Date | null;
  asOfDate: string | Date;
  dueSoonMiles?: number;
  dueSoonDays?: number;
}

export interface EvaluatePmRuleStatusResult {
  status: FleetPmStatus;
  milesRemaining: number | null;
  daysRemaining: number | null;
}

/**
 * Dual mileage + UTC calendar date PM status evaluator (500 mi / 14 day default Due Soon window).
 */
export function evaluatePmRuleStatus(
  input: EvaluatePmRuleStatusInput,
): EvaluatePmRuleStatusResult {
  const dueSoonMiles = input.dueSoonMiles ?? 500;
  const dueSoonDays = input.dueSoonDays ?? 14;

  const milesRemaining =
    input.currentOdometer !== null && input.nextDueMileage !== null
      ? input.nextDueMileage - input.currentOdometer
      : null;

  const asOfDay = parseUtcEpochDay(input.asOfDate);
  const daysRemaining =
    input.nextDueDate !== null ? parseUtcEpochDay(input.nextDueDate) - asOfDay : null;

  let status: FleetPmStatus = 'OK';
  if (
    (milesRemaining !== null && milesRemaining <= 0) ||
    (daysRemaining !== null && daysRemaining <= 0)
  ) {
    status = 'OVERDUE';
  } else if (
    (milesRemaining !== null && milesRemaining <= dueSoonMiles) ||
    (daysRemaining !== null && daysRemaining <= dueSoonDays)
  ) {
    status = 'DUE_SOON';
  }

  return { status, milesRemaining, daysRemaining };
}

export interface ComputeNextPmTargetsInput {
  lastServiceOdometer: number | null;
  lastServiceDate: string | Date;
  intervalMiles: number | null;
  intervalDays: number | null;
}

export interface ComputeNextPmTargetsResult {
  nextDueMileage: number | null;
  nextDueDate: string | null;
}

export function computeNextPmTargets(
  input: ComputeNextPmTargetsInput,
): ComputeNextPmTargetsResult {
  const nextDueMileage =
    input.lastServiceOdometer !== null && input.intervalMiles !== null
      ? input.lastServiceOdometer + input.intervalMiles
      : null;
  const nextDueDate =
    input.intervalDays !== null ? addUtcDaysIso(input.lastServiceDate, input.intervalDays) : null;
  return { nextDueMileage, nextDueDate };
}

export interface EvaluateDotComplianceInput {
  dotInspectionTracked: boolean;
  dotAnnualDueDate: string | Date | null;
  asOfDate: string | Date;
  expiringWindowDays?: number;
}

export interface EvaluateDotComplianceResult {
  status: FleetDotStatus;
  daysRemaining: number | null;
}

/**
 * Evaluates FMCSA 49 CFR § 396.17 annual DOT inspection compliance status.
 */
export function evaluateDotComplianceStatus(
  input: EvaluateDotComplianceInput,
): EvaluateDotComplianceResult {
  if (!input.dotInspectionTracked || !input.dotAnnualDueDate) {
    return { status: 'NOT_TRACKED', daysRemaining: null };
  }
  const expiringWindowDays = input.expiringWindowDays ?? 30;
  const daysRemaining =
    parseUtcEpochDay(input.dotAnnualDueDate) - parseUtcEpochDay(input.asOfDate);

  if (daysRemaining < 0) {
    return { status: 'EXPIRED', daysRemaining };
  }
  if (daysRemaining <= expiringWindowDays) {
    return { status: 'EXPIRING_30D', daysRemaining };
  }
  return { status: 'COMPLIANT', daysRemaining };
}

export const evaluateDotStatus = evaluateDotComplianceStatus;

export interface FleetCreditUtilizationInput {
  openArCents: bigint;
  creditLimitCents: bigint | null;
}

export interface FleetCreditUtilizationResult {
  openArCents: bigint;
  creditLimitCents: bigint | null;
  availableCreditCents: bigint | null;
  utilizationBps: number;
  isOverLimit: boolean;
  isNearLimit: boolean;
}

/**
 * Summarizes commercial fleet AR utilization using BigInt half-up basis points.
 */
export function computeFleetCreditUtilization(
  input: FleetCreditUtilizationInput,
): FleetCreditUtilizationResult {
  assertNonNegBigInt(input.openArCents, 'openArCents');
  if (input.creditLimitCents !== null) {
    assertNonNegBigInt(input.creditLimitCents, 'creditLimitCents');
  }

  if (input.creditLimitCents === null || input.creditLimitCents <= 0n) {
    return {
      openArCents: input.openArCents,
      creditLimitCents: input.creditLimitCents,
      availableCreditCents: null,
      utilizationBps: 0,
      isOverLimit: false,
      isNearLimit: false,
    };
  }

  const utilizationBpsBig =
    (input.openArCents * 10_000n + input.creditLimitCents / 2n) / input.creditLimitCents;
  const utilizationBps = Number(utilizationBpsBig);
  const availableCreditCents =
    input.creditLimitCents > input.openArCents ? input.creditLimitCents - input.openArCents : 0n;

  return {
    openArCents: input.openArCents,
    creditLimitCents: input.creditLimitCents,
    availableCreditCents,
    utilizationBps,
    isOverLimit: input.openArCents > input.creditLimitCents,
    isNearLimit: utilizationBps >= 8000,
  };
}

export const summarizeFleetCreditUtilization = computeFleetCreditUtilization;
