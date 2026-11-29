import { QTY_MICRO_SCALE } from './line-calc.js';
import { FinanceMathError, maxBigInt, mulDivHalfUp } from './rounding.js';

export class InsufficientStockError extends FinanceMathError {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientStockError';
  }
}

export interface WeightedMovingAverageCostInput {
  existingQtyMicro: bigint;
  existingAvgCostCents: bigint;
  receivedQtyMicro: bigint;
  receivedUnitCostCents: bigint;
}

export interface CycleCountVarianceInput {
  systemQtyOnHandMicro: bigint;
  qtyReservedMicro: bigint;
  countedQtyMicro: bigint;
  avgCostCents: bigint;
}

export interface CycleCountVarianceResult {
  varianceMicro: bigint;
  varianceValueCents: bigint;
  shrinkageCents: bigint;
  isShrinkage: boolean;
  violatesReserved: boolean;
}

export interface StockAvailabilityInput {
  qtyOnHandMicro: bigint;
  qtyReservedMicro: bigint;
  requestedDeltaMicro: bigint;
}

export interface StockAvailabilityResult {
  availableBeforeMicro: bigint;
  nextReservedMicro: bigint;
  availableAfterMicro: bigint;
}

export interface ConsumeTransitionInput {
  qtyOnHandMicro: bigint;
  qtyReservedMicro: bigint;
  consumeMicro: bigint;
}

export interface ConsumeTransitionResult {
  nextOnHandMicro: bigint;
  nextReservedMicro: bigint;
  unreservedConsumedMicro: bigint;
}

/**
 * Computes extended integer-cent valuation of qty (scaled by 10,000) * avgCostCents.
 */
export function calculateInventoryExtendedValueCents(
  qtyMicro: bigint,
  avgCostCents: bigint,
): bigint {
  if (qtyMicro < 0n || avgCostCents < 0n) {
    throw new FinanceMathError('Inventory qtyMicro and avgCostCents must be >= 0n');
  }
  return mulDivHalfUp(qtyMicro, avgCostCents, QTY_MICRO_SCALE);
}

/**
 * Computes weighted moving-average unit cost in BigInt cents when receiving PO stock.
 */
export function calculateWeightedMovingAverageCostCents(
  input: WeightedMovingAverageCostInput,
): bigint {
  if (
    input.existingQtyMicro < 0n ||
    input.existingAvgCostCents < 0n ||
    input.receivedQtyMicro < 0n ||
    input.receivedUnitCostCents < 0n
  ) {
    throw new FinanceMathError('Inventory weighted average inputs must be non-negative BigInts');
  }
  if (input.receivedQtyMicro <= 0n) {
    return input.existingAvgCostCents;
  }
  if (input.existingQtyMicro <= 0n) {
    return input.receivedUnitCostCents;
  }

  const totalQtyMicro = input.existingQtyMicro + input.receivedQtyMicro;
  const totalWeightedMicroCents =
    input.existingQtyMicro * input.existingAvgCostCents +
    input.receivedQtyMicro * input.receivedUnitCostCents;
  return mulDivHalfUp(totalWeightedMicroCents, 1n, totalQtyMicro);
}

/**
 * Computes exact cycle-count variance, shrinkage, and reservation violation flag.
 */
export function calculateCycleCountVariance(
  input: CycleCountVarianceInput,
): CycleCountVarianceResult {
  if (
    input.systemQtyOnHandMicro < 0n ||
    input.qtyReservedMicro < 0n ||
    input.countedQtyMicro < 0n ||
    input.avgCostCents < 0n
  ) {
    throw new FinanceMathError('Cycle count inputs must be non-negative BigInts');
  }

  const violatesReserved = input.countedQtyMicro < input.qtyReservedMicro;
  const varianceMicro = input.countedQtyMicro - input.systemQtyOnHandMicro;
  const varianceAbsMicro = varianceMicro < 0n ? -varianceMicro : varianceMicro;
  const magValueCents = mulDivHalfUp(varianceAbsMicro, input.avgCostCents, QTY_MICRO_SCALE);
  const varianceValueCents = varianceMicro < 0n ? -magValueCents : magValueCents;
  const isShrinkage = varianceValueCents < 0n;
  const shrinkageCents = isShrinkage ? -varianceValueCents : 0n;

  return {
    varianceMicro,
    varianceValueCents,
    shrinkageCents,
    isShrinkage,
    violatesReserved,
  };
}

/**
 * Validates reservation deltas against available stockroom quantity (`qtyOnHand - qtyReserved`).
 */
export function assertStockAvailable(
  input: StockAvailabilityInput,
): StockAvailabilityResult {
  if (input.qtyOnHandMicro < 0n || input.qtyReservedMicro < 0n) {
    throw new FinanceMathError('Stock balances must be >= 0n');
  }
  const availableBeforeMicro = input.qtyOnHandMicro - input.qtyReservedMicro;
  if (availableBeforeMicro < 0n) {
    throw new InsufficientStockError('Corrupt inventory balance: qtyReserved exceeds qtyOnHand');
  }
  if (input.requestedDeltaMicro > availableBeforeMicro) {
    throw new InsufficientStockError(
      `Insufficient available stock: requested ${input.requestedDeltaMicro}, available ${availableBeforeMicro}`,
    );
  }
  const nextReservedMicro = input.qtyReservedMicro + input.requestedDeltaMicro;
  if (nextReservedMicro < 0n) {
    throw new InsufficientStockError('Cannot release more stock than currently reserved');
  }

  return {
    availableBeforeMicro,
    nextReservedMicro,
    availableAfterMicro: input.qtyOnHandMicro - nextReservedMicro,
  };
}

/**
 * Transitions on-hand & reserved stock during invoice finalization (supporting both
 * pre-reserved lines and unreserved tracked lines).
 */
export function computeInventoryConsumeTransition(
  input: ConsumeTransitionInput,
): ConsumeTransitionResult {
  if (input.qtyOnHandMicro < 0n || input.qtyReservedMicro < 0n || input.consumeMicro < 0n) {
    throw new FinanceMathError('Inventory consume transition inputs must be >= 0n');
  }
  if (input.qtyOnHandMicro < input.consumeMicro) {
    throw new InsufficientStockError(
      `Insufficient on-hand stock to consume ${input.consumeMicro} (on hand ${input.qtyOnHandMicro})`,
    );
  }
  const unreservedAvailableMicro =
    input.qtyOnHandMicro > input.qtyReservedMicro
      ? input.qtyOnHandMicro - input.qtyReservedMicro
      : 0n;
  const unreservedNeededMicro =
    input.consumeMicro > input.qtyReservedMicro
      ? input.consumeMicro - input.qtyReservedMicro
      : 0n;

  if (unreservedNeededMicro > unreservedAvailableMicro) {
    throw new InsufficientStockError(
      `Insufficient unreserved stock: needed ${unreservedNeededMicro}, available ${unreservedAvailableMicro}`,
    );
  }

  return {
    nextOnHandMicro: input.qtyOnHandMicro - input.consumeMicro,
    nextReservedMicro: maxBigInt(0n, input.qtyReservedMicro - input.consumeMicro),
    unreservedConsumedMicro: unreservedNeededMicro,
  };
}
