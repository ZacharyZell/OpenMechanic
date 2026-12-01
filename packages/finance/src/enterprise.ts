import {
  InsufficientStockError,
  calculateInventoryExtendedValueCents,
  calculateWeightedMovingAverageCostCents,
  type WeightedMovingAverageCostInput,
} from './inventory.js';
import { BPS_SCALE } from './matrices.js';
import { calculateEfficiencyBps } from './payroll.js';
import { FinanceMathError, mulDivHalfUp } from './rounding.js';

// ============================================================================
// V1.23 Pure BigInt Multi-Location Rollup & Inter-Shop Transfer Math (Z68)
// ZERO IEEE-754 floating-point arithmetic is permitted for money or ratios.
// ============================================================================

export interface EnterpriseShopRawMetricsInput {
  roCount: bigint;
  openWipCount: bigint;
  openWipCents: bigint;
  closedInvoiceCount: bigint;
  invoicedTotalCents: bigint;
  salesTaxCollectedCents: bigint;
  partsRevenueCents: bigint;
  partsCostCents: bigint;
  laborRevenueCents: bigint;
  laborBilledHundredths: bigint;
  totalRevenueCents: bigint;
  totalCostCents: bigint;
  techFlaggedHundredths: bigint;
  techClockedMinutes: bigint;
  inventorySkuCount: bigint;
  inventoryValueCents: bigint;
  inboundTransfersOpenCount?: bigint;
  outboundTransfersOpenCount?: bigint;
}

export interface EnterpriseShopKpisResult {
  aroCents: bigint;
  partsGpBps: bigint;
  totalGpBps: bigint;
  effectiveLaborRateCents: bigint;
  techEfficiencyBps: bigint;
}

export interface EnterpriseConsolidatedRollupResult extends EnterpriseShopKpisResult {
  shopCount: number;
  roCount: bigint;
  openWipCount: bigint;
  openWipCents: bigint;
  closedInvoiceCount: bigint;
  invoicedTotalCents: bigint;
  salesTaxCollectedCents: bigint;
  partsRevenueCents: bigint;
  partsCostCents: bigint;
  laborRevenueCents: bigint;
  laborBilledHundredths: bigint;
  totalRevenueCents: bigint;
  totalCostCents: bigint;
  techFlaggedHundredths: bigint;
  techClockedMinutes: bigint;
  inventorySkuCount: bigint;
  inventoryValueCents: bigint;
  openTransfersCount: bigint;
}

export interface TransferStockConservationInput {
  sourceBeforeOnHandMicro: bigint;
  sourceBeforeReservedMicro: bigint;
  destBeforeOnHandMicro: bigint;
  shippedMicro: bigint;
  receivedMicro: bigint;
}

export interface TransferStockConservationResult {
  sourceAfterOnHandMicro: bigint;
  destAfterOnHandMicro: bigint;
  varianceMicro: bigint;
  totalBeforeMicro: bigint;
  totalAfterIncludingVarianceMicro: bigint;
}

function assertNonNegativeBigInt(value: bigint, label: string): void {
  if (value < 0n) {
    throw new FinanceMathError(`${label} must be >= 0n (received ${value.toString()})`);
  }
}

/**
 * Signed round-half-away-from-zero division over positive BigInt mulDivHalfUp.
 * Supports negative numerators (e.g. negative gross profit margin when cost > revenue).
 */
export function mulDivHalfUpSigned(a: bigint, b: bigint, denom: bigint): bigint {
  if (denom <= 0n) {
    throw new FinanceMathError(`mulDivHalfUpSigned denominator must be > 0n, got ${denom}`);
  }
  const product = a * b;
  if (product === 0n) {
    return 0n;
  }
  if (product < 0n) {
    return -mulDivHalfUp(-product, 1n, denom);
  }
  return mulDivHalfUp(product, 1n, denom);
}

/**
 * Converts integer basis points (10_000n = 100.00%) to a 2-decimal display percent.
 */
export function bpsToPercentNumber(bps: bigint): number {
  return Number(bps) / 100;
}

function validateShopRawMetrics(input: EnterpriseShopRawMetricsInput): void {
  assertNonNegativeBigInt(input.roCount, 'roCount');
  assertNonNegativeBigInt(input.openWipCount, 'openWipCount');
  assertNonNegativeBigInt(input.openWipCents, 'openWipCents');
  assertNonNegativeBigInt(input.closedInvoiceCount, 'closedInvoiceCount');
  assertNonNegativeBigInt(input.invoicedTotalCents, 'invoicedTotalCents');
  assertNonNegativeBigInt(input.salesTaxCollectedCents, 'salesTaxCollectedCents');
  assertNonNegativeBigInt(input.partsRevenueCents, 'partsRevenueCents');
  assertNonNegativeBigInt(input.partsCostCents, 'partsCostCents');
  assertNonNegativeBigInt(input.laborRevenueCents, 'laborRevenueCents');
  assertNonNegativeBigInt(input.laborBilledHundredths, 'laborBilledHundredths');
  assertNonNegativeBigInt(input.totalRevenueCents, 'totalRevenueCents');
  assertNonNegativeBigInt(input.totalCostCents, 'totalCostCents');
  assertNonNegativeBigInt(input.techFlaggedHundredths, 'techFlaggedHundredths');
  assertNonNegativeBigInt(input.techClockedMinutes, 'techClockedMinutes');
  assertNonNegativeBigInt(input.inventorySkuCount, 'inventorySkuCount');
  assertNonNegativeBigInt(input.inventoryValueCents, 'inventoryValueCents');
  if (input.inboundTransfersOpenCount !== undefined) {
    assertNonNegativeBigInt(input.inboundTransfersOpenCount, 'inboundTransfersOpenCount');
  }
  if (input.outboundTransfersOpenCount !== undefined) {
    assertNonNegativeBigInt(input.outboundTransfersOpenCount, 'outboundTransfersOpenCount');
  }
}

/**
 * Computes exact BigInt per-shop enterprise KPIs (ARO, GP bps, ELR, Tech Efficiency bps).
 */
export function computeEnterpriseShopKpis(
  input: EnterpriseShopRawMetricsInput,
): EnterpriseShopKpisResult {
  validateShopRawMetrics(input);

  const aroCents =
    input.closedInvoiceCount > 0n
      ? mulDivHalfUp(input.invoicedTotalCents, 1n, input.closedInvoiceCount)
      : 0n;

  const partsGpBps =
    input.partsRevenueCents > 0n
      ? mulDivHalfUpSigned(
          input.partsRevenueCents - input.partsCostCents,
          BPS_SCALE,
          input.partsRevenueCents,
        )
      : 0n;

  const totalGpBps =
    input.totalRevenueCents > 0n
      ? mulDivHalfUpSigned(
          input.totalRevenueCents - input.totalCostCents,
          BPS_SCALE,
          input.totalRevenueCents,
        )
      : 0n;

  const effectiveLaborRateCents =
    input.laborBilledHundredths > 0n
      ? mulDivHalfUp(input.laborRevenueCents, 100n, input.laborBilledHundredths)
      : 0n;

  const techEfficiencyBps = calculateEfficiencyBps(
    input.techFlaggedHundredths,
    input.techClockedMinutes,
  );

  return {
    aroCents,
    partsGpBps,
    totalGpBps,
    effectiveLaborRateCents,
    techEfficiencyBps,
  };
}

/**
 * Consolidates raw numerators/denominators across authorized shops before computing
 * exact weighted KPI ratios (never averaging pre-rounded per-shop percentages).
 */
export function consolidateEnterpriseRollup(
  shops: readonly EnterpriseShopRawMetricsInput[],
): EnterpriseConsolidatedRollupResult {
  let roCount = 0n;
  let openWipCount = 0n;
  let openWipCents = 0n;
  let closedInvoiceCount = 0n;
  let invoicedTotalCents = 0n;
  let salesTaxCollectedCents = 0n;
  let partsRevenueCents = 0n;
  let partsCostCents = 0n;
  let laborRevenueCents = 0n;
  let laborBilledHundredths = 0n;
  let totalRevenueCents = 0n;
  let totalCostCents = 0n;
  let techFlaggedHundredths = 0n;
  let techClockedMinutes = 0n;
  let inventorySkuCount = 0n;
  let inventoryValueCents = 0n;
  let outboundTransfersCount = 0n;

  for (const shop of shops) {
    validateShopRawMetrics(shop);
    roCount += shop.roCount;
    openWipCount += shop.openWipCount;
    openWipCents += shop.openWipCents;
    closedInvoiceCount += shop.closedInvoiceCount;
    invoicedTotalCents += shop.invoicedTotalCents;
    salesTaxCollectedCents += shop.salesTaxCollectedCents;
    partsRevenueCents += shop.partsRevenueCents;
    partsCostCents += shop.partsCostCents;
    laborRevenueCents += shop.laborRevenueCents;
    laborBilledHundredths += shop.laborBilledHundredths;
    totalRevenueCents += shop.totalRevenueCents;
    totalCostCents += shop.totalCostCents;
    techFlaggedHundredths += shop.techFlaggedHundredths;
    techClockedMinutes += shop.techClockedMinutes;
    inventorySkuCount += shop.inventorySkuCount;
    inventoryValueCents += shop.inventoryValueCents;
    // Open org transfers belong uniquely to one from_shop_id within the authorized org slice;
    // fallback to inbound if outbound isn't populated.
    outboundTransfersCount += shop.outboundTransfersOpenCount ?? 0n;
  }

  const kpis = computeEnterpriseShopKpis({
    roCount,
    openWipCount,
    openWipCents,
    closedInvoiceCount,
    invoicedTotalCents,
    salesTaxCollectedCents,
    partsRevenueCents,
    partsCostCents,
    laborRevenueCents,
    laborBilledHundredths,
    totalRevenueCents,
    totalCostCents,
    techFlaggedHundredths,
    techClockedMinutes,
    inventorySkuCount,
    inventoryValueCents,
  });

  return {
    shopCount: shops.length,
    roCount,
    openWipCount,
    openWipCents,
    closedInvoiceCount,
    invoicedTotalCents,
    salesTaxCollectedCents,
    partsRevenueCents,
    partsCostCents,
    laborRevenueCents,
    laborBilledHundredths,
    totalRevenueCents,
    totalCostCents,
    techFlaggedHundredths,
    techClockedMinutes,
    inventorySkuCount,
    inventoryValueCents,
    openTransfersCount: outboundTransfersCount,
    ...kpis,
  };
}

/**
 * Computes extended integer-cent line cost for a transfer qty (scaled by 10,000).
 */
export function computeTransferLineCostCents(
  qtyMicro: bigint,
  unitCostCents: bigint,
): bigint {
  return calculateInventoryExtendedValueCents(qtyMicro, unitCostCents);
}

/**
 * Computes weighted moving-average destination unit cost in BigInt cents when receiving
 * an inter-shop transfer line.
 */
export function computeTransferInventoryWeightedAvgCostCents(
  input: WeightedMovingAverageCostInput,
): bigint {
  return calculateWeightedMovingAverageCostCents(input);
}

/**
 * Validates and computes atomic inter-shop stockroom quantity conservation across
 * ship (from source) and receive (to destination).
 */
export function computeStockConservationDelta(
  input: TransferStockConservationInput,
): TransferStockConservationResult {
  assertNonNegativeBigInt(input.sourceBeforeOnHandMicro, 'sourceBeforeOnHandMicro');
  assertNonNegativeBigInt(input.sourceBeforeReservedMicro, 'sourceBeforeReservedMicro');
  assertNonNegativeBigInt(input.destBeforeOnHandMicro, 'destBeforeOnHandMicro');
  assertNonNegativeBigInt(input.receivedMicro, 'receivedMicro');

  if (input.shippedMicro <= 0n) {
    throw new FinanceMathError('Transfer shippedMicro must be > 0n');
  }

  const availableMicro = input.sourceBeforeOnHandMicro - input.sourceBeforeReservedMicro;
  if (availableMicro < 0n) {
    throw new InsufficientStockError('Corrupt source inventory: reserved exceeds on-hand');
  }
  if (input.shippedMicro > availableMicro) {
    throw new InsufficientStockError(
      `Insufficient unreserved source stock: shipped ${input.shippedMicro}, available ${availableMicro}`,
    );
  }
  if (input.receivedMicro > input.shippedMicro) {
    throw new FinanceMathError(
      `Transfer receivedMicro (${input.receivedMicro}) cannot exceed shippedMicro (${input.shippedMicro})`,
    );
  }

  const sourceAfterOnHandMicro = input.sourceBeforeOnHandMicro - input.shippedMicro;
  const destAfterOnHandMicro = input.destBeforeOnHandMicro + input.receivedMicro;
  const varianceMicro = input.shippedMicro - input.receivedMicro;
  const totalBeforeMicro = input.sourceBeforeOnHandMicro + input.destBeforeOnHandMicro;
  const totalAfterIncludingVarianceMicro =
    sourceAfterOnHandMicro + destAfterOnHandMicro + varianceMicro;

  return {
    sourceAfterOnHandMicro,
    destAfterOnHandMicro,
    varianceMicro,
    totalBeforeMicro,
    totalAfterIncludingVarianceMicro,
  };
}
