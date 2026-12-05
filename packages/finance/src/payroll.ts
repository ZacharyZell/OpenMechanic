import type {
  CommissionBasis,
  CommissionScope,
  DiscountTaxScope,
  EfficiencyBonusMode,
  PayPlanType,
} from '@openmechanic/contracts';
import { BPS_SCALE } from './matrices.js';
import {
  FinanceMathError,
  maxBigInt,
  minBigInt,
  mulDivHalfUp,
} from './rounding.js';

// ============================================================================
// V1.18 Pure BigInt Payroll, Efficiency, CA § 226.2 & Commission Engine
// ============================================================================

export const MAX_MANUAL_ADJUSTMENT_CENTS = 5_000_000n; // ±$50,000.00
export const MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS = 20_000n; // ±200.00h

function assertNonNegative(val: bigint, label: string): void {
  if (val < 0n) {
    throw new FinanceMathError(`${label} must be >= 0n (received ${val.toString()})`);
  }
}

// ----------------------------------------------------------------------------
// 1. Efficiency & Efficiency Bonus Tiers
// ----------------------------------------------------------------------------

export interface EfficiencyTierInput {
  minEfficiencyBps: bigint;
  bonusMode: EfficiencyBonusMode;
  bonusPerFlaggedHourCents: bigint;
  flatBonusCents: bigint;
  minClockedMinutes: bigint;
}

export interface EfficiencyTierSelectionResult {
  selectedTier: EfficiencyTierInput | null;
  efficiencyBonusCents: bigint;
}

/**
 * Computes technician efficiency in basis points (10_000n = 100.00%).
 * Example: 1.00 flagged hour (100n hundredths) in 60n productive minutes -> 10_000n.
 */
export function calculateEfficiencyBps(
  flaggedHoursHundredths: bigint,
  productiveClockedMinutes: bigint,
): bigint {
  if (productiveClockedMinutes <= 0n || flaggedHoursHundredths <= 0n) {
    return 0n;
  }
  return mulDivHalfUp(flaggedHoursHundredths * 60n, 100n, productiveClockedMinutes);
}

export interface EvaluateTechEfficiencyStatusInput {
  flaggedHundredths: bigint;
  clockedMinutes: bigint;
  minClockMinutes?: bigint;
}

export interface EvaluateTechEfficiencyStatusResult {
  efficiencyBps: bigint;
  clockedIncomplete: boolean;
  anomalyFlagged: boolean;
}

/**
 * Evaluates technician efficiency in basis points while flagging incomplete
 * or un-clocked timecards (>300.00% on insufficient clocked minutes, or 0 clocked/flagged)
 * so reports avoid displaying distorted spikes like 988.9% or 1,029.2%.
 */
export function evaluateTechEfficiencyStatus(
  input: EvaluateTechEfficiencyStatusInput,
): EvaluateTechEfficiencyStatusResult {
  const minClockMinutes = input.minClockMinutes ?? 60n;
  const efficiencyBps = calculateEfficiencyBps(
    input.flaggedHundredths,
    input.clockedMinutes,
  );
  const anomalyFlagged = efficiencyBps > 30_000n;
  const clockedIncomplete =
    input.clockedMinutes <= 0n ||
    input.flaggedHundredths <= 0n ||
    (input.clockedMinutes < minClockMinutes && anomalyFlagged);

  return {
    efficiencyBps,
    clockedIncomplete,
    anomalyFlagged,
  };
}

/**
 * Selects the highest qualifying efficiency tier where both efficiencyBps and
 * paidClockedMinutes meet minimums, and computes the exact BigInt bonus.
 */
export function selectHighestEfficiencyTier(
  tiers: readonly EfficiencyTierInput[],
  efficiencyBps: bigint,
  paidClockedMinutes: bigint,
  productiveMinutes: bigint = paidClockedMinutes,
  netFlaggedHundredths: bigint = 0n,
): EfficiencyTierSelectionResult {
  assertNonNegative(efficiencyBps, 'efficiencyBps');
  assertNonNegative(paidClockedMinutes, 'paidClockedMinutes');
  assertNonNegative(productiveMinutes, 'productiveMinutes');
  assertNonNegative(netFlaggedHundredths, 'netFlaggedHundredths');

  let best: EfficiencyTierInput | null = null;
  for (const tier of tiers) {
    assertNonNegative(tier.minEfficiencyBps, 'tier.minEfficiencyBps');
    assertNonNegative(tier.bonusPerFlaggedHourCents, 'tier.bonusPerFlaggedHourCents');
    assertNonNegative(tier.flatBonusCents, 'tier.flatBonusCents');
    assertNonNegative(tier.minClockedMinutes, 'tier.minClockedMinutes');

    if (efficiencyBps >= tier.minEfficiencyBps && paidClockedMinutes >= tier.minClockedMinutes) {
      if (best === null || tier.minEfficiencyBps > best.minEfficiencyBps) {
        best = tier;
      }
    }
  }

  if (best === null) {
    return { selectedTier: null, efficiencyBonusCents: 0n };
  }

  let efficiencyBonusCents = 0n;
  switch (best.bonusMode) {
    case 'FLAT_AMOUNT':
      efficiencyBonusCents = best.flatBonusCents;
      break;
    case 'PER_FLAGGED_HOUR_ALL':
      efficiencyBonusCents = mulDivHalfUp(
        maxBigInt(0n, netFlaggedHundredths),
        best.bonusPerFlaggedHourCents,
        100n,
      );
      break;
    case 'PER_FLAGGED_HOUR_EXCESS': {
      const thresholdHundredths = mulDivHalfUp(
        productiveMinutes * best.minEfficiencyBps,
        1n,
        60n * 100n,
      );
      const excessHundredths = maxBigInt(0n, netFlaggedHundredths - thresholdHundredths);
      efficiencyBonusCents = mulDivHalfUp(
        excessHundredths,
        best.bonusPerFlaggedHourCents,
        100n,
      );
      break;
    }
  }

  return { selectedTier: best, efficiencyBonusCents };
}

// ----------------------------------------------------------------------------
// 2. Commission Rate Resolution, Discount Allocation & Margin-Protected Math
// ----------------------------------------------------------------------------

export interface CommissionTierInput {
  minGpBps: bigint;
  rateBps: bigint;
}

export interface DiscountBucketsInput {
  partsCents: bigint;
  laborCents: bigint;
  otherCents: bigint;
}

export interface DiscountBucketAllocation {
  partsReductionCents: bigint;
  laborReductionCents: bigint;
  otherReductionCents: bigint;
  preTaxReductionCents: bigint;
}

export interface CommissionSourceLine {
  lineType: string;
  extendedPriceCents: bigint;
  costCents?: bigint;
  discountTaxScope?: DiscountTaxScope;
  isDeclinedJob?: boolean;
}

export interface CommissionCreditMemoInput {
  partsCreditCents?: bigint;
  laborCreditCents?: bigint;
  otherCreditCents?: bigint;
  preTaxCreditCents?: bigint;
  amountCents?: bigint;
  isCoreMemo?: boolean;
}

export interface CalculateCommissionMetricsInput {
  basis: CommissionBasis;
  scope: CommissionScope;
  baseRateBps: bigint;
  tiers: readonly CommissionTierInput[];
  minGpGateBps: bigint;
  lines: readonly CommissionSourceLine[];
  creditMemos?: readonly CommissionCreditMemoInput[];
}

export interface CommissionMetricsResult {
  scope: CommissionScope;
  basis: CommissionBasis;
  laborRevenueCents: bigint;
  partsRevenueCents: bigint;
  otherRevenueCents: bigint;
  totalRevenueCents: bigint;
  partsCostCents: bigint;
  laborCostCents: bigint;
  otherCostCents: bigint;
  totalCostCents: bigint;
  basisCents: bigint;
  realizedGpBps: bigint;
  effectiveRateBps: bigint;
  commissionCents: bigint;
}

/**
 * Resolves effective commission rate in basis points after enforcing minGpGateBps
 * and selecting the highest qualifying GP tier.
 */
export function resolveCommissionRateBps(
  baseRateBps: bigint,
  tiers: readonly CommissionTierInput[],
  realizedGpBps: bigint,
  minGpGateBps: bigint,
): bigint {
  assertNonNegative(baseRateBps, 'baseRateBps');
  assertNonNegative(minGpGateBps, 'minGpGateBps');
  if (baseRateBps > BPS_SCALE) {
    throw new FinanceMathError('baseRateBps must be <= 10000n');
  }
  if (minGpGateBps > BPS_SCALE) {
    throw new FinanceMathError('minGpGateBps must be <= 10000n');
  }

  if (minGpGateBps > 0n && realizedGpBps < minGpGateBps) {
    return 0n;
  }

  if (tiers.length > 0) {
    let bestTier: CommissionTierInput | null = null;
    for (const tier of tiers) {
      assertNonNegative(tier.minGpBps, 'tier.minGpBps');
      assertNonNegative(tier.rateBps, 'tier.rateBps');
      if (tier.rateBps > BPS_SCALE) {
        throw new FinanceMathError('tier.rateBps must be <= 10000n');
      }
      if (realizedGpBps >= tier.minGpBps) {
        if (bestTier === null || tier.minGpBps > bestTier.minGpBps) {
          bestTier = tier;
        }
      }
    }
    if (bestTier !== null) {
      return bestTier.rateBps;
    }
  }

  return baseRateBps;
}

/**
 * Allocates a discount magnitude strictly according to discount_tax_scope, assigning
 * pro-rata rounding remainder pennies to the largest bucket so reductions sum exactly.
 */
export function allocateDiscountToBuckets(
  discountCents: bigint,
  scope: DiscountTaxScope,
  buckets: DiscountBucketsInput,
): DiscountBucketAllocation {
  assertNonNegative(buckets.partsCents, 'buckets.partsCents');
  assertNonNegative(buckets.laborCents, 'buckets.laborCents');
  assertNonNegative(buckets.otherCents, 'buckets.otherCents');

  const mag = discountCents < 0n ? -discountCents : discountCents;
  if (mag === 0n) {
    return {
      partsReductionCents: 0n,
      laborReductionCents: 0n,
      otherReductionCents: 0n,
      preTaxReductionCents: 0n,
    };
  }

  switch (scope) {
    case 'LABOR_ONLY':
      return {
        partsReductionCents: 0n,
        laborReductionCents: mag,
        otherReductionCents: 0n,
        preTaxReductionCents: 0n,
      };
    case 'PARTS_ONLY':
      return {
        partsReductionCents: mag,
        laborReductionCents: 0n,
        otherReductionCents: 0n,
        preTaxReductionCents: 0n,
      };
    case 'PRE_TAX_NON_TAXABLE':
      return {
        partsReductionCents: 0n,
        laborReductionCents: 0n,
        otherReductionCents: 0n,
        preTaxReductionCents: mag,
      };
    case 'PRO_RATA_BY_SUBTOTAL': {
      const total = buckets.partsCents + buckets.laborCents + buckets.otherCents;
      if (total <= 0n) {
        return {
          partsReductionCents: 0n,
          laborReductionCents: 0n,
          otherReductionCents: 0n,
          preTaxReductionCents: mag,
        };
      }

      let partsReduction = mulDivHalfUp(mag, buckets.partsCents, total);
      let laborReduction = mulDivHalfUp(mag, buckets.laborCents, total);
      let otherReduction = mulDivHalfUp(mag, buckets.otherCents, total);
      const remainder = mag - (partsReduction + laborReduction + otherReduction);

      if (remainder !== 0n) {
        if (buckets.partsCents >= buckets.laborCents && buckets.partsCents >= buckets.otherCents) {
          partsReduction += remainder;
        } else if (buckets.laborCents >= buckets.otherCents) {
          laborReduction += remainder;
        } else {
          otherReduction += remainder;
        }
      }

      return {
        partsReductionCents: partsReduction,
        laborReductionCents: laborReduction,
        otherReductionCents: otherReduction,
        preTaxReductionCents: 0n,
      };
    }
  }
}

/**
 * Computes net commissionable revenue, realized GP bps, and payout across all 5
 * commission bases, allocating discounts by discountTaxScope, subtracting non-core
 * credit memos, and excluding tax, CORE_DEPOSIT, and DECLINED jobs.
 */
export function calculateCommissionMetrics(
  input: CalculateCommissionMetricsInput,
): CommissionMetricsResult {
  let grossParts = 0n;
  let grossLabor = 0n;
  let grossOther = 0n;
  let partsCostCents = 0n;
  let laborCostCents = 0n;
  let otherCostCents = 0n;

  const discountLines: Array<{ amountCents: bigint; scope: DiscountTaxScope }> = [];

  for (const line of input.lines) {
    if (line.isDeclinedJob) continue;
    const upperType = line.lineType.toUpperCase();
    if (upperType === 'CORE_DEPOSIT' || upperType === 'TAX') continue;

    if (upperType === 'DISCOUNT') {
      discountLines.push({
        amountCents: line.extendedPriceCents,
        scope: line.discountTaxScope ?? 'PRO_RATA_BY_SUBTOTAL',
      });
      continue;
    }

    const rev = maxBigInt(0n, line.extendedPriceCents);
    const cost = maxBigInt(0n, line.costCents ?? 0n);

    if (upperType === 'LABOR') {
      grossLabor += rev;
      laborCostCents += cost;
    } else if (upperType === 'PART') {
      grossParts += rev;
      partsCostCents += cost;
    } else {
      grossOther += rev;
      otherCostCents += cost;
    }
  }

  let partsReductions = 0n;
  let laborReductions = 0n;
  let otherReductions = 0n;
  let preTaxReductions = 0n;

  for (const d of discountLines) {
    const alloc = allocateDiscountToBuckets(d.amountCents, d.scope, {
      partsCents: grossParts,
      laborCents: grossLabor,
      otherCents: grossOther,
    });
    partsReductions += alloc.partsReductionCents;
    laborReductions += alloc.laborReductionCents;
    otherReductions += alloc.otherReductionCents;
    preTaxReductions += alloc.preTaxReductionCents;
  }

  for (const memo of input.creditMemos ?? []) {
    if (memo.isCoreMemo) continue;
    const pCredit = maxBigInt(0n, memo.partsCreditCents ?? 0n);
    const lCredit = maxBigInt(0n, memo.laborCreditCents ?? 0n);
    const oCredit = maxBigInt(0n, memo.otherCreditCents ?? 0n);
    const preCredit = maxBigInt(0n, memo.preTaxCreditCents ?? 0n);

    if (pCredit > 0n || lCredit > 0n || oCredit > 0n || preCredit > 0n) {
      partsReductions += pCredit;
      laborReductions += lCredit;
      otherReductions += oCredit;
      preTaxReductions += preCredit;
    } else if (memo.amountCents !== undefined && memo.amountCents !== 0n) {
      const alloc = allocateDiscountToBuckets(memo.amountCents, 'PRO_RATA_BY_SUBTOTAL', {
        partsCents: grossParts,
        laborCents: grossLabor,
        otherCents: grossOther,
      });
      partsReductions += alloc.partsReductionCents;
      laborReductions += alloc.laborReductionCents;
      otherReductions += alloc.otherReductionCents;
      preTaxReductions += alloc.preTaxReductionCents;
    }
  }

  const netParts = maxBigInt(0n, grossParts - partsReductions);
  const netLabor = maxBigInt(0n, grossLabor - laborReductions);
  const netOther = maxBigInt(0n, grossOther - otherReductions);
  const totalRevenueCents = maxBigInt(0n, netParts + netLabor + netOther - preTaxReductions);
  const totalCostCents = partsCostCents + laborCostCents + otherCostCents;

  const realizedGpBps =
    totalRevenueCents > 0n
      ? mulDivHalfUp(totalRevenueCents - totalCostCents, BPS_SCALE, totalRevenueCents)
      : 0n;

  let basisCents = 0n;
  switch (input.basis) {
    case 'LABOR_REVENUE':
      basisCents = netLabor;
      break;
    case 'PARTS_REVENUE':
      basisCents = netParts;
      break;
    case 'TOTAL_REVENUE':
      basisCents = totalRevenueCents;
      break;
    case 'PARTS_GROSS_PROFIT':
      basisCents = maxBigInt(0n, netParts - partsCostCents);
      break;
    case 'TOTAL_GROSS_PROFIT':
      basisCents = maxBigInt(0n, totalRevenueCents - totalCostCents);
      break;
  }

  const effectiveRateBps = resolveCommissionRateBps(
    input.baseRateBps,
    input.tiers,
    realizedGpBps,
    input.minGpGateBps,
  );

  const commissionCents = mulDivHalfUp(basisCents, effectiveRateBps, BPS_SCALE);

  return {
    scope: input.scope,
    basis: input.basis,
    laborRevenueCents: netLabor,
    partsRevenueCents: netParts,
    otherRevenueCents: netOther,
    totalRevenueCents,
    partsCostCents,
    laborCostCents,
    otherCostCents,
    totalCostCents,
    basisCents,
    realizedGpBps,
    effectiveRateBps,
    commissionCents,
  };
}

// ----------------------------------------------------------------------------
// 3. California Labor Code § 226.2 Piece-Rate Rest Break & Non-Productive Pay
// ----------------------------------------------------------------------------

export interface Ca2262BreakPayInput {
  ca2262Enabled: boolean;
  payPlanType: PayPlanType;
  pieceEarningsCents: bigint;
  productiveMinutes: bigint;
  nonProductiveMinutes: bigint;
  restBreakMinutes: bigint;
  unpaidMealMinutes: bigint;
  planNonProductiveRateCents: bigint;
  minimumWageCents: bigint;
}

export interface Ca2262BreakPayResult {
  productiveMinutes: bigint;
  nonProductiveMinutes: bigint;
  restBreakMinutes: bigint;
  unpaidMealMinutes: bigint;
  avgProductiveHourlyCents: bigint;
  restBreakRateCents: bigint;
  nonProductiveRateCents: bigint;
  restBreakPayCents: bigint;
  nonProductivePayCents: bigint;
}

/**
 * Separates productive, non-productive, rest break, and unpaid meal minutes.
 * When ca2262Enabled and on a piece-rate plan, computes separate rest break pay at
 * max(avg_productive_hourly, minimum_wage) and non-productive pay at max(plan_rate, min_wage).
 */
export function calculateCa2262BreakPay(input: Ca2262BreakPayInput): Ca2262BreakPayResult {
  assertNonNegative(input.pieceEarningsCents, 'pieceEarningsCents');
  assertNonNegative(input.productiveMinutes, 'productiveMinutes');
  assertNonNegative(input.nonProductiveMinutes, 'nonProductiveMinutes');
  assertNonNegative(input.restBreakMinutes, 'restBreakMinutes');
  assertNonNegative(input.unpaidMealMinutes, 'unpaidMealMinutes');
  assertNonNegative(input.planNonProductiveRateCents, 'planNonProductiveRateCents');
  assertNonNegative(input.minimumWageCents, 'minimumWageCents');

  const isPieceRatePlan =
    input.payPlanType === 'FLAT_RATE' || input.payPlanType === 'FLAT_RATE_WITH_GUARANTEE';

  if (!input.ca2262Enabled || !isPieceRatePlan) {
    return {
      productiveMinutes: input.productiveMinutes,
      nonProductiveMinutes: input.nonProductiveMinutes,
      restBreakMinutes: input.restBreakMinutes,
      unpaidMealMinutes: input.unpaidMealMinutes,
      avgProductiveHourlyCents: 0n,
      restBreakRateCents: 0n,
      nonProductiveRateCents: 0n,
      restBreakPayCents: 0n,
      nonProductivePayCents: 0n,
    };
  }

  const avgProductiveHourlyCents =
    input.productiveMinutes > 0n
      ? mulDivHalfUp(input.pieceEarningsCents, 60n, input.productiveMinutes)
      : 0n;
  const restBreakRateCents = maxBigInt(avgProductiveHourlyCents, input.minimumWageCents);
  const nonProductiveRateCents = maxBigInt(input.planNonProductiveRateCents, input.minimumWageCents);

  const restBreakPayCents = mulDivHalfUp(input.restBreakMinutes, restBreakRateCents, 60n);
  const nonProductivePayCents = mulDivHalfUp(
    input.nonProductiveMinutes,
    nonProductiveRateCents,
    60n,
  );

  return {
    productiveMinutes: input.productiveMinutes,
    nonProductiveMinutes: input.nonProductiveMinutes,
    restBreakMinutes: input.restBreakMinutes,
    unpaidMealMinutes: input.unpaidMealMinutes,
    avgProductiveHourlyCents,
    restBreakRateCents,
    nonProductiveRateCents,
    restBreakPayCents,
    nonProductivePayCents,
  };
}

// ----------------------------------------------------------------------------
// 4. Unified 6-Plan Employee Payroll Line Calculation & Invariant Verification
// ----------------------------------------------------------------------------

export interface EmployeePayrollLineInput {
  payPlanType: PayPlanType;
  rawFlaggedHoursHundredths: bigint;
  billedHoursHundredths?: bigint;
  productiveMinutes: bigint;
  nonProductiveMinutes: bigint;
  restBreakMinutes: bigint;
  unpaidMealMinutes: bigint;
  hourlyRateCents?: bigint;
  flatRateCents?: bigint;
  nonProductiveRateCents?: bigint;
  guaranteeHoursHundredths?: bigint;
  guaranteeFloorCents?: bigint;
  periodSalaryCents?: bigint;
  efficiencyTiers?: readonly EfficiencyTierInput[];
  overtimeThresholdMinutes?: bigint;
  overtimeMultiplierBps?: bigint;
  ca2262Enabled?: boolean;
  minimumWageCents?: bigint;
  commissionMetrics?: {
    basisCents: bigint;
    realizedGpBps: bigint;
    commissionCents: bigint;
  };
  periodDrawCents?: bigint;
  adjustmentCents?: bigint;
  adjustmentHoursHundredths?: bigint;
  adjustmentReason?: string | null;
  sickMinutesUsed?: bigint;
  vacationMinutesUsed?: bigint;
  ptoHourlyRateCents?: bigint;
}

export interface EmployeePayrollLineResult {
  payPlanType: PayPlanType;
  billedHoursHundredths: bigint;
  rawFlaggedHoursHundredths: bigint;
  netFlaggedHoursHundredths: bigint;
  productiveMinutes: bigint;
  nonProductiveMinutes: bigint;
  restBreakMinutes: bigint;
  unpaidMealMinutes: bigint;
  paidClockedMinutes: bigint;
  regularMinutes: bigint;
  overtimeMinutes: bigint;
  efficiencyBps: bigint;
  pieceEarningsCents: bigint;
  hourlyEarningsCents: bigint;
  overtimeEarningsCents: bigint;
  guaranteeTopupCents: bigint;
  efficiencyBonusCents: bigint;
  salaryCents: bigint;
  commissionBasisCents: bigint;
  realizedGpBps: bigint;
  commissionCents: bigint;
  drawTopupCents: bigint;
  nonProductivePayCents: bigint;
  restBreakPayCents: bigint;
  sickMinutesUsed: bigint;
  vacationMinutesUsed: bigint;
  sickPayCents: bigint;
  vacationPayCents: bigint;
  adjustmentCents: bigint;
  adjustmentHoursHundredths: bigint;
  grossPayCents: bigint;
}

/**
 * Computes a complete employee payroll line across all 6 pay plan models with
 * bounded manual adjustments and CA § 226.2 separation.
 */
export function calculateEmployeePayrollLine(
  input: EmployeePayrollLineInput,
): EmployeePayrollLineResult {
  const billedHoursHundredths = input.billedHoursHundredths ?? input.rawFlaggedHoursHundredths;
  const hourlyRateCents = input.hourlyRateCents ?? 0n;
  const flatRateCents = input.flatRateCents ?? 0n;
  const nonProductiveRateCents = input.nonProductiveRateCents ?? 0n;
  const guaranteeHoursHundredths = input.guaranteeHoursHundredths ?? 0n;
  const guaranteeFloorCents = input.guaranteeFloorCents ?? 0n;
  const periodSalaryCents = input.periodSalaryCents ?? 0n;
  const overtimeThresholdMinutes = input.overtimeThresholdMinutes ?? 2400n;
  const overtimeMultiplierBps = input.overtimeMultiplierBps ?? 15_000n;
  const ca2262Enabled = input.ca2262Enabled ?? true;
  const minimumWageCents = input.minimumWageCents ?? 1650n;
  const periodDrawCents = input.periodDrawCents ?? 0n;
  const adjustmentCents = input.adjustmentCents ?? 0n;
  const adjustmentHoursHundredths = input.adjustmentHoursHundredths ?? 0n;
  const sickMinutesUsed = input.sickMinutesUsed ?? 0n;
  const vacationMinutesUsed = input.vacationMinutesUsed ?? 0n;
  const ptoHourlyRateCents = input.ptoHourlyRateCents ?? 0n;

  assertNonNegative(input.rawFlaggedHoursHundredths, 'rawFlaggedHoursHundredths');
  assertNonNegative(billedHoursHundredths, 'billedHoursHundredths');
  assertNonNegative(input.productiveMinutes, 'productiveMinutes');
  assertNonNegative(input.nonProductiveMinutes, 'nonProductiveMinutes');
  assertNonNegative(input.restBreakMinutes, 'restBreakMinutes');
  assertNonNegative(input.unpaidMealMinutes, 'unpaidMealMinutes');
  assertNonNegative(hourlyRateCents, 'hourlyRateCents');
  assertNonNegative(flatRateCents, 'flatRateCents');
  assertNonNegative(nonProductiveRateCents, 'nonProductiveRateCents');
  assertNonNegative(guaranteeHoursHundredths, 'guaranteeHoursHundredths');
  assertNonNegative(guaranteeFloorCents, 'guaranteeFloorCents');
  assertNonNegative(periodSalaryCents, 'periodSalaryCents');
  assertNonNegative(overtimeThresholdMinutes, 'overtimeThresholdMinutes');
  assertNonNegative(overtimeMultiplierBps, 'overtimeMultiplierBps');
  assertNonNegative(minimumWageCents, 'minimumWageCents');
  assertNonNegative(periodDrawCents, 'periodDrawCents');
  assertNonNegative(sickMinutesUsed, 'sickMinutesUsed');
  assertNonNegative(vacationMinutesUsed, 'vacationMinutesUsed');
  assertNonNegative(ptoHourlyRateCents, 'ptoHourlyRateCents');

  if (
    adjustmentCents < -MAX_MANUAL_ADJUSTMENT_CENTS ||
    adjustmentCents > MAX_MANUAL_ADJUSTMENT_CENTS
  ) {
    throw new FinanceMathError(
      `adjustmentCents must stay within ±${MAX_MANUAL_ADJUSTMENT_CENTS.toString()}`,
    );
  }
  if (
    adjustmentHoursHundredths < -MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS ||
    adjustmentHoursHundredths > MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS
  ) {
    throw new FinanceMathError(
      `adjustmentHoursHundredths must stay within ±${MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS.toString()}`,
    );
  }
  if (
    (adjustmentCents !== 0n || adjustmentHoursHundredths !== 0n) &&
    (!input.adjustmentReason || input.adjustmentReason.trim().length === 0)
  ) {
    throw new FinanceMathError(
      'adjustmentReason is required whenever adjustmentCents or adjustmentHoursHundredths is non-zero',
    );
  }

  const netFlaggedHoursHundredths = maxBigInt(
    0n,
    input.rawFlaggedHoursHundredths + adjustmentHoursHundredths,
  );
  const paidClockedMinutes =
    input.productiveMinutes + input.nonProductiveMinutes + input.restBreakMinutes;
  const efficiencyBps = calculateEfficiencyBps(netFlaggedHoursHundredths, input.productiveMinutes);

  let regularMinutes = paidClockedMinutes;
  let overtimeMinutes = 0n;
  let pieceEarningsCents = 0n;
  let hourlyEarningsCents = 0n;
  let overtimeEarningsCents = 0n;
  let guaranteeTopupCents = 0n;
  let efficiencyBonusCents = 0n;
  let salaryCents = 0n;
  let commissionBasisCents = 0n;
  let realizedGpBps = 0n;
  let commissionCents = 0n;
  let drawTopupCents = 0n;
  let nonProductivePayCents = 0n;
  let restBreakPayCents = 0n;

  switch (input.payPlanType) {
    case 'FLAT_RATE': {
      pieceEarningsCents = mulDivHalfUp(netFlaggedHoursHundredths, flatRateCents, 100n);
      const caPay = calculateCa2262BreakPay({
        ca2262Enabled,
        payPlanType: input.payPlanType,
        pieceEarningsCents,
        productiveMinutes: input.productiveMinutes,
        nonProductiveMinutes: input.nonProductiveMinutes,
        restBreakMinutes: input.restBreakMinutes,
        unpaidMealMinutes: input.unpaidMealMinutes,
        planNonProductiveRateCents: nonProductiveRateCents,
        minimumWageCents,
      });
      nonProductivePayCents = caPay.nonProductivePayCents;
      restBreakPayCents = caPay.restBreakPayCents;
      break;
    }

    case 'FLAT_RATE_WITH_GUARANTEE': {
      pieceEarningsCents = mulDivHalfUp(netFlaggedHoursHundredths, flatRateCents, 100n);
      const effectiveFloorCents =
        guaranteeFloorCents > 0n
          ? guaranteeFloorCents
          : mulDivHalfUp(
              guaranteeHoursHundredths,
              hourlyRateCents > 0n ? hourlyRateCents : flatRateCents,
              100n,
            );
      guaranteeTopupCents = maxBigInt(0n, effectiveFloorCents - pieceEarningsCents);
      const caPay = calculateCa2262BreakPay({
        ca2262Enabled,
        payPlanType: input.payPlanType,
        pieceEarningsCents,
        productiveMinutes: input.productiveMinutes,
        nonProductiveMinutes: input.nonProductiveMinutes,
        restBreakMinutes: input.restBreakMinutes,
        unpaidMealMinutes: input.unpaidMealMinutes,
        planNonProductiveRateCents: nonProductiveRateCents,
        minimumWageCents,
      });
      nonProductivePayCents = caPay.nonProductivePayCents;
      restBreakPayCents = caPay.restBreakPayCents;
      break;
    }

    case 'HOURLY': {
      regularMinutes = minBigInt(paidClockedMinutes, overtimeThresholdMinutes);
      overtimeMinutes = maxBigInt(0n, paidClockedMinutes - regularMinutes);
      hourlyEarningsCents = mulDivHalfUp(regularMinutes, hourlyRateCents, 60n);
      overtimeEarningsCents = mulDivHalfUp(
        overtimeMinutes * overtimeMultiplierBps,
        hourlyRateCents,
        60n * BPS_SCALE,
      );
      break;
    }

    case 'HOURLY_PLUS_EFFICIENCY_BONUS': {
      regularMinutes = minBigInt(paidClockedMinutes, overtimeThresholdMinutes);
      overtimeMinutes = maxBigInt(0n, paidClockedMinutes - regularMinutes);
      hourlyEarningsCents = mulDivHalfUp(regularMinutes, hourlyRateCents, 60n);
      overtimeEarningsCents = mulDivHalfUp(
        overtimeMinutes * overtimeMultiplierBps,
        hourlyRateCents,
        60n * BPS_SCALE,
      );
      const tierRes = selectHighestEfficiencyTier(
        input.efficiencyTiers ?? [],
        efficiencyBps,
        paidClockedMinutes,
        input.productiveMinutes,
        netFlaggedHoursHundredths,
      );
      efficiencyBonusCents = tierRes.efficiencyBonusCents;
      break;
    }

    case 'SALARY_PLUS_COMMISSION': {
      salaryCents = periodSalaryCents;
      if (input.commissionMetrics) {
        assertNonNegative(input.commissionMetrics.basisCents, 'commissionMetrics.basisCents');
        assertNonNegative(
          input.commissionMetrics.commissionCents,
          'commissionMetrics.commissionCents',
        );
        commissionBasisCents = input.commissionMetrics.basisCents;
        realizedGpBps = input.commissionMetrics.realizedGpBps;
        commissionCents = input.commissionMetrics.commissionCents;
      }
      break;
    }

    case 'COMMISSION_ONLY': {
      if (input.commissionMetrics) {
        assertNonNegative(input.commissionMetrics.basisCents, 'commissionMetrics.basisCents');
        assertNonNegative(
          input.commissionMetrics.commissionCents,
          'commissionMetrics.commissionCents',
        );
        commissionBasisCents = input.commissionMetrics.basisCents;
        realizedGpBps = input.commissionMetrics.realizedGpBps;
        commissionCents = input.commissionMetrics.commissionCents;
      }
      drawTopupCents = maxBigInt(0n, periodDrawCents - commissionCents);
      break;
    }
  }

  const sickPayCents =
    sickMinutesUsed > 0n && ptoHourlyRateCents > 0n
      ? mulDivHalfUp(sickMinutesUsed, ptoHourlyRateCents, 60n)
      : 0n;
  const vacationPayCents =
    vacationMinutesUsed > 0n && ptoHourlyRateCents > 0n
      ? mulDivHalfUp(vacationMinutesUsed, ptoHourlyRateCents, 60n)
      : 0n;

  const rawGrossCents =
    pieceEarningsCents +
    hourlyEarningsCents +
    overtimeEarningsCents +
    guaranteeTopupCents +
    efficiencyBonusCents +
    salaryCents +
    commissionCents +
    drawTopupCents +
    nonProductivePayCents +
    restBreakPayCents +
    sickPayCents +
    vacationPayCents +
    adjustmentCents;

  const grossPayCents = maxBigInt(0n, rawGrossCents);

  const result: EmployeePayrollLineResult = {
    payPlanType: input.payPlanType,
    billedHoursHundredths,
    rawFlaggedHoursHundredths: input.rawFlaggedHoursHundredths,
    netFlaggedHoursHundredths,
    productiveMinutes: input.productiveMinutes,
    nonProductiveMinutes: input.nonProductiveMinutes,
    restBreakMinutes: input.restBreakMinutes,
    unpaidMealMinutes: input.unpaidMealMinutes,
    paidClockedMinutes,
    regularMinutes,
    overtimeMinutes,
    efficiencyBps,
    pieceEarningsCents,
    hourlyEarningsCents,
    overtimeEarningsCents,
    guaranteeTopupCents,
    efficiencyBonusCents,
    salaryCents,
    commissionBasisCents,
    realizedGpBps,
    commissionCents,
    drawTopupCents,
    nonProductivePayCents,
    restBreakPayCents,
    sickMinutesUsed,
    vacationMinutesUsed,
    sickPayCents,
    vacationPayCents,
    adjustmentCents,
    adjustmentHoursHundredths,
    grossPayCents,
  };

  assertPayrollLineInvariants(result);
  return result;
}

/**
 * Verifies every non-negative earnings bucket, exact sum identity (when raw gross >= 0),
 * and bounded manual adjustment constraints on a computed payroll line.
 */
export function assertPayrollLineInvariants(line: EmployeePayrollLineResult): void {
  const nonNegFields: Array<[bigint, string]> = [
    [line.billedHoursHundredths, 'billedHoursHundredths'],
    [line.rawFlaggedHoursHundredths, 'rawFlaggedHoursHundredths'],
    [line.netFlaggedHoursHundredths, 'netFlaggedHoursHundredths'],
    [line.productiveMinutes, 'productiveMinutes'],
    [line.nonProductiveMinutes, 'nonProductiveMinutes'],
    [line.restBreakMinutes, 'restBreakMinutes'],
    [line.unpaidMealMinutes, 'unpaidMealMinutes'],
    [line.paidClockedMinutes, 'paidClockedMinutes'],
    [line.regularMinutes, 'regularMinutes'],
    [line.overtimeMinutes, 'overtimeMinutes'],
    [line.efficiencyBps, 'efficiencyBps'],
    [line.pieceEarningsCents, 'pieceEarningsCents'],
    [line.hourlyEarningsCents, 'hourlyEarningsCents'],
    [line.overtimeEarningsCents, 'overtimeEarningsCents'],
    [line.guaranteeTopupCents, 'guaranteeTopupCents'],
    [line.efficiencyBonusCents, 'efficiencyBonusCents'],
    [line.salaryCents, 'salaryCents'],
    [line.commissionBasisCents, 'commissionBasisCents'],
    [line.commissionCents, 'commissionCents'],
    [line.drawTopupCents, 'drawTopupCents'],
    [line.nonProductivePayCents, 'nonProductivePayCents'],
    [line.restBreakPayCents, 'restBreakPayCents'],
    [line.sickMinutesUsed, 'sickMinutesUsed'],
    [line.vacationMinutesUsed, 'vacationMinutesUsed'],
    [line.sickPayCents, 'sickPayCents'],
    [line.vacationPayCents, 'vacationPayCents'],
    [line.grossPayCents, 'grossPayCents'],
  ];
  for (const [val, name] of nonNegFields) {
    assertNonNegative(val, name);
  }

  if (
    line.adjustmentCents < -MAX_MANUAL_ADJUSTMENT_CENTS ||
    line.adjustmentCents > MAX_MANUAL_ADJUSTMENT_CENTS
  ) {
    throw new FinanceMathError('adjustmentCents invariant violated');
  }
  if (
    line.adjustmentHoursHundredths < -MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS ||
    line.adjustmentHoursHundredths > MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS
  ) {
    throw new FinanceMathError('adjustmentHoursHundredths invariant violated');
  }

  if (
    line.paidClockedMinutes !==
    line.productiveMinutes + line.nonProductiveMinutes + line.restBreakMinutes
  ) {
    throw new FinanceMathError('paidClockedMinutes must exclude unpaidMealMinutes');
  }

  const earningsSum =
    line.pieceEarningsCents +
    line.hourlyEarningsCents +
    line.overtimeEarningsCents +
    line.guaranteeTopupCents +
    line.efficiencyBonusCents +
    line.salaryCents +
    line.commissionCents +
    line.drawTopupCents +
    line.nonProductivePayCents +
    line.restBreakPayCents +
    line.sickPayCents +
    line.vacationPayCents;

  const rawGross = earningsSum + line.adjustmentCents;
  const expectedGross = maxBigInt(0n, rawGross);
  if (line.grossPayCents !== expectedGross) {
    throw new FinanceMathError(
      `grossPayCents invariant violated: expected ${expectedGross.toString()}, got ${line.grossPayCents.toString()}`,
    );
  }
}

// ----------------------------------------------------------------------------
// 5. Pure BigInt Formatting Helpers (Zero Float Drift)
// ----------------------------------------------------------------------------

export function formatHundredthsAsDecimal(hundredths: bigint): string {
  const neg = hundredths < 0n;
  const abs = neg ? -hundredths : hundredths;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
}

export function formatCentsAsDollars(cents: bigint): string {
  return formatHundredthsAsDecimal(cents);
}

export function formatMinutesAsDecimalHours(minutes: bigint): string {
  const neg = minutes < 0n;
  const abs = neg ? -minutes : minutes;
  const hundredths = mulDivHalfUp(abs, 100n, 60n);
  return formatHundredthsAsDecimal(neg ? -hundredths : hundredths);
}
