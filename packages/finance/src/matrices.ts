import type { LaborMatrixMode, PartsMatrixMode } from '@openmechanic/contracts';
import { FinanceMathError, minBigInt, mulDivHalfUp } from './rounding.js';

export const BPS_SCALE = 10_000n;
export const MAX_TARGET_GP_BPS = 9899n;

export interface PartsMatrixTierSpec {
  minCostCents: bigint;
  maxCostCents: bigint | null;
  multiplierBps?: bigint;
  targetGpBps?: bigint;
  label?: string;
}

export interface PartsMatrixSpec {
  mode: PartsMatrixMode;
  minGpFloorBps: bigint;
  tiers: readonly PartsMatrixTierSpec[];
}

export interface PartsMarkupResult {
  unitSellCents: bigint;
  tierLabel: string | null;
  gpBps: bigint;
  floorApplied: boolean;
}

function findMatchingPartsTier(
  costCents: bigint,
  tiers: readonly PartsMatrixTierSpec[],
): PartsMatrixTierSpec {
  const sorted = [...tiers].sort((a, b) =>
    a.minCostCents < b.minCostCents ? -1 : a.minCostCents > b.minCostCents ? 1 : 0,
  );
  for (const tier of sorted) {
    const withinMin = costCents >= tier.minCostCents;
    const withinMax = tier.maxCostCents === null || costCents <= tier.maxCostCents;
    if (withinMin && withinMax) {
      return tier;
    }
  }
  const fallback = sorted.at(-1);
  if (!fallback) {
    throw new FinanceMathError('Parts matrix must define at least one tier');
  }
  return fallback;
}

/**
 * Calculates parts gross profit in basis points (10_000n = 100.00%).
 * Strictly excludes core charges per Core Exclusion Invariant.
 */
export function calculatePartsGpBps(input: {
  partsRetailCents: bigint;
  partsCostCents: bigint;
}): bigint {
  if (input.partsRetailCents < 0n || input.partsCostCents < 0n) {
    throw new FinanceMathError('Parts retail and cost must be >= 0n');
  }
  if (input.partsRetailCents === 0n) {
    return 0n;
  }
  return mulDivHalfUp(
    input.partsRetailCents - input.partsCostCents,
    BPS_SCALE,
    input.partsRetailCents,
  );
}

/**
 * Applies tiered or compound-graduated parts markup matrix to part unit cost ONLY.
 * Never pass core_price_cents / core_cost_cents through this function.
 */
export function calculatePartSellPrice(
  unitCostCents: bigint,
  matrix: PartsMatrixSpec,
): PartsMarkupResult {
  if (unitCostCents < 0n) {
    throw new FinanceMathError('unitCostCents must be >= 0n');
  }
  if (matrix.minGpFloorBps < 0n || matrix.minGpFloorBps > MAX_TARGET_GP_BPS) {
    throw new FinanceMathError(
      `minGpFloorBps must be between 0n and ${MAX_TARGET_GP_BPS}n, got ${matrix.minGpFloorBps}`,
    );
  }
  if (matrix.tiers.length === 0) {
    throw new FinanceMathError('Parts matrix must have at least one tier');
  }

  if (unitCostCents === 0n) {
    return {
      unitSellCents: 0n,
      tierLabel: matrix.tiers[0]?.label ?? null,
      gpBps: 0n,
      floorApplied: false,
    };
  }

  let unitSellCents = 0n;
  let tierLabel: string | null = null;

  if (matrix.mode === 'MULTIPLIER') {
    const tier = findMatchingPartsTier(unitCostCents, matrix.tiers);
    if (tier.multiplierBps === undefined || tier.multiplierBps < 0n) {
      throw new FinanceMathError('MULTIPLIER tier requires non-negative multiplierBps');
    }
    unitSellCents = mulDivHalfUp(unitCostCents, tier.multiplierBps, BPS_SCALE);
    tierLabel = tier.label ?? null;
  } else if (matrix.mode === 'TARGET_GP') {
    const tier = findMatchingPartsTier(unitCostCents, matrix.tiers);
    if (
      tier.targetGpBps === undefined ||
      tier.targetGpBps < 0n ||
      tier.targetGpBps >= 9900n
    ) {
      throw new FinanceMathError(
        `TARGET_GP tier requires 0n <= targetGpBps < 9900n, got ${tier.targetGpBps}`,
      );
    }
    unitSellCents = mulDivHalfUp(
      unitCostCents,
      BPS_SCALE,
      BPS_SCALE - tier.targetGpBps,
    );
    tierLabel = tier.label ?? null;
  } else {
    // COMPOUND_GRADUATED
    const sorted = [...matrix.tiers].sort((a, b) =>
      a.minCostCents < b.minCostCents ? -1 : a.minCostCents > b.minCostCents ? 1 : 0,
    );
    for (const bracket of sorted) {
      if (bracket.multiplierBps === undefined || bracket.multiplierBps < 0n) {
        throw new FinanceMathError(
          'COMPOUND_GRADUATED bracket requires non-negative multiplierBps',
        );
      }
      if (bracket.maxCostCents !== null && bracket.maxCostCents <= bracket.minCostCents) {
        throw new FinanceMathError('Bracket maxCostCents must exceed minCostCents');
      }
      if (unitCostCents <= bracket.minCostCents) {
        continue;
      }
      const upper =
        bracket.maxCostCents === null
          ? unitCostCents
          : minBigInt(unitCostCents, bracket.maxCostCents);
      const slice = upper - bracket.minCostCents;
      if (slice > 0n) {
        unitSellCents += mulDivHalfUp(slice, bracket.multiplierBps, BPS_SCALE);
        tierLabel = bracket.label ?? tierLabel;
      }
    }
  }

  let floorApplied = false;
  if (matrix.minGpFloorBps > 0n) {
    const floorSellCents = mulDivHalfUp(
      unitCostCents,
      BPS_SCALE,
      BPS_SCALE - matrix.minGpFloorBps,
    );
    if (unitSellCents < floorSellCents) {
      unitSellCents = floorSellCents;
      floorApplied = true;
    }
  }

  return {
    unitSellCents,
    tierLabel,
    gpBps: calculatePartsGpBps({
      partsRetailCents: unitSellCents,
      partsCostCents: unitCostCents,
    }),
    floorApplied,
  };
}

/**
 * Convenience helper computing part line pricing while strictly isolating core charges
 * from markup and Parts GP%.
 */
export function calculatePartLinePricing(input: {
  unitCostCents: bigint;
  corePriceCents: bigint;
  matrix: PartsMatrixSpec;
}): PartsMarkupResult & { corePriceCents: bigint } {
  if (input.corePriceCents < 0n) {
    throw new FinanceMathError('corePriceCents must be >= 0n');
  }
  const markup = calculatePartSellPrice(input.unitCostCents, input.matrix);
  return {
    ...markup,
    corePriceCents: input.corePriceCents,
  };
}

// ---------------------------------------------------------------------------
// Hierarchical Labor Rate Resolution
// ---------------------------------------------------------------------------

export interface LaborMatrixTierSpec {
  minHoursHundredths: bigint;
  maxHoursHundredths: bigint | null;
  rateCents?: bigint;
  multiplierBps?: bigint;
  label?: string;
}

export interface LaborMatrixSpec {
  baseRateCents: bigint;
  mode: LaborMatrixMode;
  tiers: readonly LaborMatrixTierSpec[];
}

export type LaborRateSource =
  | 'LINE_OVERRIDE'
  | 'VEHICLE_OVERRIDE'
  | 'CUSTOMER_MATRIX'
  | 'SHOP_MATRIX'
  | 'SHOP_BASE_RATE';

export interface LaborRateResolutionInput {
  hoursHundredths: bigint;
  lineOverrideRateCents?: bigint | null;
  vehicleOverrideRateCents?: bigint | null;
  customerMatrix?: LaborMatrixSpec | null;
  shopMatrix?: LaborMatrixSpec | null;
  shopBaseRateCents: bigint;
}

export interface LaborRateResolutionResult {
  rateCents: bigint;
  source: LaborRateSource;
  tierLabel: string | null;
}

export function evaluateLaborMatrix(
  matrix: LaborMatrixSpec,
  hoursHundredths: bigint,
): { rateCents: bigint; tierLabel: string | null } {
  if (matrix.baseRateCents < 0n) {
    throw new FinanceMathError('Labor matrix baseRateCents must be >= 0n');
  }
  if (matrix.mode === 'FLAT' || matrix.tiers.length === 0) {
    return { rateCents: matrix.baseRateCents, tierLabel: null };
  }

  const sorted = [...matrix.tiers].sort((a, b) =>
    a.minHoursHundredths < b.minHoursHundredths
      ? -1
      : a.minHoursHundredths > b.minHoursHundredths
        ? 1
        : 0,
  );
  const matched =
    sorted.find(
      (t) =>
        hoursHundredths >= t.minHoursHundredths &&
        (t.maxHoursHundredths === null || hoursHundredths <= t.maxHoursHundredths),
    ) ?? sorted.at(-1);

  if (!matched) {
    return { rateCents: matrix.baseRateCents, tierLabel: null };
  }
  if (matched.rateCents !== undefined) {
    return { rateCents: matched.rateCents, tierLabel: matched.label ?? null };
  }
  if (matched.multiplierBps !== undefined) {
    return {
      rateCents: mulDivHalfUp(matrix.baseRateCents, matched.multiplierBps, BPS_SCALE),
      tierLabel: matched.label ?? null,
    };
  }
  return { rateCents: matrix.baseRateCents, tierLabel: matched.label ?? null };
}

/**
 * Deterministic hierarchical labor rate resolution:
 * Line Override -> Vehicle Override -> Customer/Fleet Matrix -> Shop Matrix -> Shop Base Rate.
 */
export function resolveLaborRateCents(
  input: LaborRateResolutionInput,
): LaborRateResolutionResult {
  if (input.shopBaseRateCents < 0n) {
    throw new FinanceMathError('shopBaseRateCents must be >= 0n');
  }
  if (
    input.lineOverrideRateCents !== undefined &&
    input.lineOverrideRateCents !== null
  ) {
    if (input.lineOverrideRateCents < 0n) {
      throw new FinanceMathError('lineOverrideRateCents must be >= 0n');
    }
    return {
      rateCents: input.lineOverrideRateCents,
      source: 'LINE_OVERRIDE',
      tierLabel: null,
    };
  }

  if (
    input.vehicleOverrideRateCents !== undefined &&
    input.vehicleOverrideRateCents !== null
  ) {
    if (input.vehicleOverrideRateCents < 0n) {
      throw new FinanceMathError('vehicleOverrideRateCents must be >= 0n');
    }
    return {
      rateCents: input.vehicleOverrideRateCents,
      source: 'VEHICLE_OVERRIDE',
      tierLabel: null,
    };
  }

  if (input.customerMatrix) {
    const resolved = evaluateLaborMatrix(input.customerMatrix, input.hoursHundredths);
    return {
      rateCents: resolved.rateCents,
      source: 'CUSTOMER_MATRIX',
      tierLabel: resolved.tierLabel,
    };
  }

  if (input.shopMatrix) {
    const resolved = evaluateLaborMatrix(input.shopMatrix, input.hoursHundredths);
    return {
      rateCents: resolved.rateCents,
      source: 'SHOP_MATRIX',
      tierLabel: resolved.tierLabel,
    };
  }

  return {
    rateCents: input.shopBaseRateCents,
    source: 'SHOP_BASE_RATE',
    tierLabel: null,
  };
}
