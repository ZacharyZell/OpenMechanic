import type { CoreAgingBucket, PartsCoreReturnStatus } from '@openmechanic/contracts';
import { BPS_SCALE } from './matrices.js';
import { FinanceMathError, minBigInt, mulDivHalfUp } from './rounding.js';

// ============================================================================
// V1.21 Pure BigInt Warranty Split Billing, Core Aging, RMA & Sublet Math
// ============================================================================

export interface WarrantyInvoiceSplitInput {
  grandTotalCents: bigint;
  authorizedTotalCents: bigint;
  deductibleCents: bigint;
}

export interface WarrantyInvoiceSplitResult {
  grandTotalCents: bigint;
  authorizedTotalCents: bigint;
  deductibleCents: bigint;
  grossCoveredCents: bigint;
  effectiveDeductibleAppliedCents: bigint;
  uncoveredDeltaCents: bigint;
  warrantyPayableCents: bigint;
  customerPayableCents: bigint;
}

function assertNonNegBigInt(val: bigint, label: string): void {
  if (val < 0n) {
    throw new FinanceMathError(`${label} must be >= 0n (received ${val.toString()})`);
  }
}

/**
 * Computes exact BigInt split between extended warranty company and customer,
 * preserving warrantyPayableCents + customerPayableCents === grandTotalCents.
 */
export function computeWarrantyInvoiceSplit(
  input: WarrantyInvoiceSplitInput,
): WarrantyInvoiceSplitResult {
  assertNonNegBigInt(input.grandTotalCents, 'grandTotalCents');
  assertNonNegBigInt(input.authorizedTotalCents, 'authorizedTotalCents');
  assertNonNegBigInt(input.deductibleCents, 'deductibleCents');

  const grossCoveredCents = minBigInt(input.grandTotalCents, input.authorizedTotalCents);
  const warrantyPayableCents =
    grossCoveredCents > input.deductibleCents ? grossCoveredCents - input.deductibleCents : 0n;
  const customerPayableCents = input.grandTotalCents - warrantyPayableCents;
  const effectiveDeductibleAppliedCents = grossCoveredCents - warrantyPayableCents;
  const uncoveredDeltaCents = input.grandTotalCents - grossCoveredCents;

  return {
    grandTotalCents: input.grandTotalCents,
    authorizedTotalCents: input.authorizedTotalCents,
    deductibleCents: input.deductibleCents,
    grossCoveredCents,
    effectiveDeductibleAppliedCents,
    uncoveredDeltaCents,
    warrantyPayableCents,
    customerPayableCents,
  };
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

export interface CoreAgingInput {
  status: PartsCoreReturnStatus;
  returnDeadlineDate: string | Date;
  asOfDate: string | Date;
  expiringWindowDays?: number;
}

export interface CoreAgingResult {
  agingStatus: CoreAgingBucket;
  daysRemaining: number;
  isActionable: boolean;
}

/**
 * Evaluates vendor core return aging status using DST-safe UTC epoch calendar days.
 */
export function evaluateCoreAgingStatus(input: CoreAgingInput): CoreAgingResult {
  const expiringWindowDays = input.expiringWindowDays ?? 7;
  if (expiringWindowDays < 0 || !Number.isInteger(expiringWindowDays)) {
    throw new FinanceMathError('expiringWindowDays must be a non-negative integer');
  }

  const daysRemaining =
    parseUtcEpochDay(input.returnDeadlineDate) - parseUtcEpochDay(input.asOfDate);

  if (input.status === 'VENDOR_CREDITED' || input.status === 'CUSTOMER_CREDITED') {
    return { agingStatus: 'CREDITED', daysRemaining, isActionable: false };
  }
  if (input.status === 'FORFEITED') {
    return { agingStatus: 'FORFEITED', daysRemaining, isActionable: false };
  }

  if (daysRemaining < 0) {
    return { agingStatus: 'OVERDUE', daysRemaining, isActionable: true };
  }
  if (daysRemaining <= expiringWindowDays) {
    return { agingStatus: 'EXPIRING_7D', daysRemaining, isActionable: true };
  }
  return { agingStatus: 'OPEN', daysRemaining, isActionable: true };
}

export interface RmaClaimVarianceInput {
  partsClaimCents: bigint;
  laborClaimCents: bigint;
  creditedCents: bigint;
}

export interface RmaClaimVarianceResult {
  totalClaimCents: bigint;
  creditedCents: bigint;
  varianceCents: bigint;
  recoveryBps: number;
}

/**
 * Computes defective RMA parts + labor claim total, vendor recovery variance, and BPS.
 */
export function computeRmaClaimVariance(input: RmaClaimVarianceInput): RmaClaimVarianceResult {
  assertNonNegBigInt(input.partsClaimCents, 'partsClaimCents');
  assertNonNegBigInt(input.laborClaimCents, 'laborClaimCents');
  assertNonNegBigInt(input.creditedCents, 'creditedCents');

  const totalClaimCents = input.partsClaimCents + input.laborClaimCents;
  const varianceCents = totalClaimCents - input.creditedCents;
  const recoveryBps =
    totalClaimCents > 0n
      ? Number(mulDivHalfUp(input.creditedCents, BPS_SCALE, totalClaimCents))
      : 0;

  return {
    totalClaimCents,
    creditedCents: input.creditedCents,
    varianceCents,
    recoveryBps,
  };
}

export interface SubletMarginInput {
  vendorCostCents: bigint;
  customerPriceCents: bigint;
  minGpFloorBps?: number;
}

export interface SubletMarginResult {
  vendorCostCents: bigint;
  customerPriceCents: bigint;
  profitCents: bigint;
  gpBps: number;
  gpPercent: number;
  meetsFloor: boolean;
}

/**
 * Computes BigInt sublet gross profit cents, GP basis points, and advisory GP floor compliance.
 */
export function computeSubletMargin(input: SubletMarginInput): SubletMarginResult {
  assertNonNegBigInt(input.vendorCostCents, 'vendorCostCents');
  assertNonNegBigInt(input.customerPriceCents, 'customerPriceCents');
  const minGpFloorBps = input.minGpFloorBps ?? 2000;
  if (!Number.isInteger(minGpFloorBps) || minGpFloorBps < 0 || minGpFloorBps > 10_000) {
    throw new FinanceMathError('minGpFloorBps must be an integer in 0..10000');
  }

  const profitCents = input.customerPriceCents - input.vendorCostCents;
  const gpBps =
    input.customerPriceCents > 0n
      ? Number(mulDivHalfUp(profitCents, BPS_SCALE, input.customerPriceCents))
      : input.vendorCostCents > 0n
        ? -10_000
        : 0;
  const gpPercent = gpBps / 100;
  const meetsFloor =
    input.customerPriceCents === 0n ? input.vendorCostCents === 0n : gpBps >= minGpFloorBps;

  return {
    vendorCostCents: input.vendorCostCents,
    customerPriceCents: input.customerPriceCents,
    profitCents,
    gpBps,
    gpPercent,
    meetsFloor,
  };
}
