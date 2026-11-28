import type { DiscountTaxScope, LineType } from '@openmechanic/contracts';
import { FinanceMathError, minBigInt, mulDivHalfUp } from './rounding.js';

export interface PromoCouponCalcLineInput {
  lineType: LineType;
  lineSubtotalCents: bigint;
  discountAmountCents?: bigint;
  discountTaxScope?: DiscountTaxScope;
}

export interface PromoCouponCalcInput {
  discountType: 'FIXED_CENTS' | 'PERCENT_BPS';
  discountValue: bigint;
  minRoSubtotalCents: bigint;
  maxDiscountCents: bigint | null;
  appliesToScope: 'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY';
  lines: readonly PromoCouponCalcLineInput[];
}

export interface PromoCouponCalcResult {
  eligibleSubtotalCents: bigint;
  existingDiscountCents: bigint;
  remainingEligibleCents: bigint;
  discountCents: bigint;
  discountTaxScope: DiscountTaxScope;
}

export interface CampaignRoiInput {
  recipientsTargeted: bigint;
  sentCount: bigint;
  suppressedCount: bigint;
  failedCount: bigint;
  attributedRos: readonly {
    invoiceGrandTotalCents: bigint;
    promoDiscountCents: bigint;
  }[];
}

export interface CampaignRoiMetricsResult {
  recipientsTargeted: bigint;
  sentCount: bigint;
  suppressedCount: bigint;
  failedCount: bigint;
  attributedRoCount: bigint;
  attributedGrossRevenueCents: bigint;
  attributedDiscountCents: bigint;
  conversionRateBps: bigint;
  revenuePerSentCents: bigint;
}

function absBigInt(n: bigint): bigint {
  return n < 0n ? -n : n;
}

function mapScopeToDiscountTaxScope(
  scope: 'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY',
): DiscountTaxScope {
  if (scope === 'LABOR_ONLY') return 'LABOR_ONLY';
  if (scope === 'PARTS_ONLY') return 'PARTS_ONLY';
  return 'PRO_RATA_BY_SUBTOTAL';
}

function lineMatchesPromoScope(
  lineType: LineType,
  scope: 'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY',
): boolean {
  if (lineType === 'DISCOUNT' || lineType === 'CORE_DEPOSIT') {
    return false;
  }
  if (scope === 'PARTS_ONLY') {
    return lineType === 'PART';
  }
  if (scope === 'LABOR_ONLY') {
    return lineType === 'REPAIR_LABOR' || lineType === 'DIAGNOSTIC_LABOR';
  }
  return true;
}

function discountMatchesTargetScope(
  existingScope: DiscountTaxScope | undefined,
  targetAppliesTo: 'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY',
): boolean {
  if (targetAppliesTo === 'ALL') {
    return true;
  }
  const mappedTarget = mapScopeToDiscountTaxScope(targetAppliesTo);
  return (
    existingScope === undefined ||
    existingScope === 'PRO_RATA_BY_SUBTOTAL' ||
    existingScope === mappedTarget
  );
}

/**
 * Computes pure BigInt promo coupon discount cents, accounting for any existing
 * DISCOUNT line items on the RO so total discounts can never exceed eligible subtotal.
 */
export function calculatePromoDiscountCents(input: PromoCouponCalcInput): PromoCouponCalcResult {
  if (input.discountValue <= 0n) {
    throw new FinanceMathError('Promo discountValue must be > 0n');
  }
  if (input.minRoSubtotalCents < 0n) {
    throw new FinanceMathError('Promo minRoSubtotalCents must be >= 0n');
  }
  if (input.maxDiscountCents !== null && input.maxDiscountCents <= 0n) {
    throw new FinanceMathError('Promo maxDiscountCents must be null or > 0n');
  }
  if (input.discountType === 'PERCENT_BPS' && input.discountValue > 10_000n) {
    throw new FinanceMathError('Promo PERCENT_BPS discountValue must be <= 10000n');
  }

  let eligibleSubtotalCents = 0n;
  let existingDiscountCents = 0n;

  for (const line of input.lines) {
    if (line.lineType === 'DISCOUNT') {
      if (discountMatchesTargetScope(line.discountTaxScope, input.appliesToScope)) {
        const mag =
          line.discountAmountCents !== undefined
            ? absBigInt(line.discountAmountCents)
            : absBigInt(line.lineSubtotalCents);
        existingDiscountCents += mag;
      }
      continue;
    }

    if (line.lineSubtotalCents < 0n) {
      throw new FinanceMathError('Non-DISCOUNT RO lineSubtotalCents must be >= 0n');
    }
    if (lineMatchesPromoScope(line.lineType, input.appliesToScope)) {
      eligibleSubtotalCents += line.lineSubtotalCents;
    }
  }

  const remainingEligibleCents =
    eligibleSubtotalCents > existingDiscountCents
      ? eligibleSubtotalCents - existingDiscountCents
      : 0n;

  if (eligibleSubtotalCents < input.minRoSubtotalCents || remainingEligibleCents <= 0n) {
    throw new FinanceMathError(
      'RO eligible subtotal does not meet coupon minimum or remaining balance',
    );
  }

  const rawDiscountCents =
    input.discountType === 'FIXED_CENTS'
      ? input.discountValue
      : mulDivHalfUp(remainingEligibleCents, input.discountValue, 10_000n);

  const cappedDiscountCents =
    input.maxDiscountCents !== null && rawDiscountCents > input.maxDiscountCents
      ? input.maxDiscountCents
      : rawDiscountCents;

  const discountCents = minBigInt(cappedDiscountCents, remainingEligibleCents);

  return {
    eligibleSubtotalCents,
    existingDiscountCents,
    remainingEligibleCents,
    discountCents,
    discountTaxScope: mapScopeToDiscountTaxScope(input.appliesToScope),
  };
}

/**
 * Computes pure BigInt attribution & conversion metrics for a campaign or shop rollup.
 */
export function calculateCampaignRoiMetrics(input: CampaignRoiInput): CampaignRoiMetricsResult {
  if (
    input.recipientsTargeted < 0n ||
    input.sentCount < 0n ||
    input.suppressedCount < 0n ||
    input.failedCount < 0n
  ) {
    throw new FinanceMathError('Campaign count metrics must be non-negative BigInts');
  }

  let attributedGrossRevenueCents = 0n;
  let attributedDiscountCents = 0n;

  for (const ro of input.attributedRos) {
    if (ro.invoiceGrandTotalCents < 0n || ro.promoDiscountCents < 0n) {
      throw new FinanceMathError('Attributed RO totals and discounts must be >= 0n');
    }
    attributedGrossRevenueCents += ro.invoiceGrandTotalCents;
    attributedDiscountCents += ro.promoDiscountCents;
  }

  const attributedRoCount = BigInt(input.attributedRos.length);
  const conversionRateBps =
    input.sentCount > 0n ? mulDivHalfUp(attributedRoCount, 10_000n, input.sentCount) : 0n;
  const revenuePerSentCents =
    input.sentCount > 0n ? mulDivHalfUp(attributedGrossRevenueCents, 1n, input.sentCount) : 0n;

  return {
    recipientsTargeted: input.recipientsTargeted,
    sentCount: input.sentCount,
    suppressedCount: input.suppressedCount,
    failedCount: input.failedCount,
    attributedRoCount,
    attributedGrossRevenueCents,
    attributedDiscountCents,
    conversionRateBps,
    revenuePerSentCents,
  };
}
