import { calculatePartSellPrice, type PartsMatrixSpec } from './matrices.js';
import { FinanceMathError, maxBigInt, mulDivHalfUp } from './rounding.js';
import { calculateRoTotalsAndTax, type TaxProfileSpec } from './tax.js';

export interface VirtualRepairEstimateInput {
  laborRateCents: bigint;
  laborHoursMinHundredths: bigint;
  laborHoursMaxHundredths: bigint;
  basePartsCostMinCents: bigint;
  basePartsCostMaxCents: bigint;
  partsMatrix: PartsMatrixSpec | null;
  taxProfile: TaxProfileSpec;
  isDiagnosticLabor?: boolean;
  tierMultipliersBps?: {
    ECONOMY: bigint;
    OE_EQUIVALENT: bigint;
    OEM: bigint;
  };
}

export interface VirtualTierRangeCents {
  optionTier: 'GOOD' | 'BETTER' | 'BEST';
  brandTier: 'ECONOMY' | 'OE_EQUIVALENT' | 'OEM';
  partsLowCents: bigint;
  partsHighCents: bigint;
  laborLowCents: bigint;
  laborHighCents: bigint;
  taxLowCents: bigint;
  taxHighCents: bigint;
  totalLowCents: bigint;
  totalHighCents: bigint;
}

export interface VirtualRepairEstimateResult {
  laborLowCents: bigint;
  laborHighCents: bigint;
  tiers: readonly [VirtualTierRangeCents, VirtualTierRangeCents, VirtualTierRangeCents];
}

const DEFAULT_TIER_MULTIPLIERS_BPS = {
  ECONOMY: 7_800n,
  OE_EQUIVALENT: 10_000n,
  OEM: 13_500n,
} as const;

function computeRetailPartsCents(
  costCents: bigint,
  partsMatrix: PartsMatrixSpec | null,
): bigint {
  if (costCents === 0n) {
    return 0n;
  }
  if (partsMatrix && partsMatrix.tiers.length > 0) {
    return calculatePartSellPrice(costCents, partsMatrix).unitSellCents;
  }
  return mulDivHalfUp(costCents, 18_500n, 10_000n);
}

/**
 * Pure BigInt retail repair range estimator for the Driver Companion App (`/drivers/diagnose`).
 * Zero IEEE-754 floating-point math; never emits wholesale cost or GP% fields.
 */
export function calculateVirtualRepairEstimateRange(
  input: VirtualRepairEstimateInput,
): VirtualRepairEstimateResult {
  if (input.laborRateCents < 0n) {
    throw new FinanceMathError(`laborRateCents must be >= 0n, got ${input.laborRateCents}`);
  }
  if (
    input.laborHoursMinHundredths < 0n ||
    input.laborHoursMaxHundredths < input.laborHoursMinHundredths
  ) {
    throw new FinanceMathError(
      'laborHoursMinHundredths must be >= 0n and <= laborHoursMaxHundredths',
    );
  }
  if (
    input.basePartsCostMinCents < 0n ||
    input.basePartsCostMaxCents < input.basePartsCostMinCents
  ) {
    throw new FinanceMathError(
      'basePartsCostMinCents must be >= 0n and <= basePartsCostMaxCents',
    );
  }
  if (
    input.taxProfile.combinedRatePpm < 0n ||
    input.taxProfile.combinedRatePpm > 1_000_000n
  ) {
    throw new FinanceMathError(
      `combinedRatePpm must be in [0n, 1000000n], got ${input.taxProfile.combinedRatePpm}`,
    );
  }

  const laborLowCents = mulDivHalfUp(input.laborHoursMinHundredths, input.laborRateCents, 100n);
  const laborHighCents = mulDivHalfUp(input.laborHoursMaxHundredths, input.laborRateCents, 100n);
  const multipliers = input.tierMultipliersBps ?? DEFAULT_TIER_MULTIPLIERS_BPS;
  const laborLineType = input.isDiagnosticLabor ? 'DIAGNOSTIC_LABOR' : 'REPAIR_LABOR';

  const tierDefs: ReadonlyArray<{
    optionTier: 'GOOD' | 'BETTER' | 'BEST';
    brandTier: 'ECONOMY' | 'OE_EQUIVALENT' | 'OEM';
    multBps: bigint;
  }> = [
    { optionTier: 'GOOD', brandTier: 'ECONOMY', multBps: multipliers.ECONOMY },
    { optionTier: 'BETTER', brandTier: 'OE_EQUIVALENT', multBps: multipliers.OE_EQUIVALENT },
    { optionTier: 'BEST', brandTier: 'OEM', multBps: multipliers.OEM },
  ];

  const computed = tierDefs.map((td) => {
    if (td.multBps < 0n) {
      throw new FinanceMathError(`Tier multiplier must be >= 0n, got ${td.multBps}`);
    }
    const costLow = mulDivHalfUp(input.basePartsCostMinCents, td.multBps, 10_000n);
    const costHigh = mulDivHalfUp(input.basePartsCostMaxCents, td.multBps, 10_000n);

    const partsLowCents = computeRetailPartsCents(costLow, input.partsMatrix);
    const rawPartsHighCents = computeRetailPartsCents(costHigh, input.partsMatrix);
    const partsHighCents = maxBigInt(partsLowCents, rawPartsHighCents);

    const lowTotals = calculateRoTotalsAndTax({
      profile: input.taxProfile,
      customerTaxExempt: false,
      lines: [
        {
          id: `${td.brandTier}-parts-low`,
          lineType: 'PART',
          lineSubtotalCents: partsLowCents,
        },
        {
          id: `${td.brandTier}-labor-low`,
          lineType: laborLineType,
          lineSubtotalCents: laborLowCents,
        },
      ],
    });

    const highTotals = calculateRoTotalsAndTax({
      profile: input.taxProfile,
      customerTaxExempt: false,
      lines: [
        {
          id: `${td.brandTier}-parts-high`,
          lineType: 'PART',
          lineSubtotalCents: partsHighCents,
        },
        {
          id: `${td.brandTier}-labor-high`,
          lineType: laborLineType,
          lineSubtotalCents: laborHighCents,
        },
      ],
    });

    const taxLowCents = lowTotals.taxCents;
    const taxHighCents = maxBigInt(taxLowCents, highTotals.taxCents);

    return {
      optionTier: td.optionTier,
      brandTier: td.brandTier,
      partsLowCents,
      partsHighCents,
      laborLowCents,
      laborHighCents,
      taxLowCents,
      taxHighCents,
      totalLowCents: partsLowCents + laborLowCents + taxLowCents,
      totalHighCents: partsHighCents + laborHighCents + taxHighCents,
    } satisfies VirtualTierRangeCents;
  });

  return {
    laborLowCents,
    laborHighCents,
    tiers: [computed[0]!, computed[1]!, computed[2]!],
  };
}
