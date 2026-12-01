import { describe, expect, it } from 'vitest';
import {
  FinanceMathError,
  InsufficientStockError,
  bpsToPercentNumber,
  computeEnterpriseShopKpis,
  computeStockConservationDelta,
  computeTransferInventoryWeightedAvgCostCents,
  computeTransferLineCostCents,
  consolidateEnterpriseRollup,
  mulDivHalfUpSigned,
} from '../src/index.js';

describe('V1.23 Enterprise Multi-Location & Transfer BigInt Math', () => {
  it('computes per-shop KPIs, signed negative GP margins, and weighted consolidated rollup', () => {
    expect(mulDivHalfUpSigned(-5n, 10000n, 3n)).toBe(-16667n);
    expect(bpsToPercentNumber(-1234n)).toBe(-12.34);

    // Zero denominators return 0n safely
    const zeroKpis = computeEnterpriseShopKpis({
      roCount: 0n,
      openWipCount: 0n,
      openWipCents: 0n,
      closedInvoiceCount: 0n,
      invoicedTotalCents: 0n,
      salesTaxCollectedCents: 0n,
      partsRevenueCents: 0n,
      partsCostCents: 0n,
      laborRevenueCents: 0n,
      laborBilledHundredths: 0n,
      totalRevenueCents: 0n,
      totalCostCents: 0n,
      techFlaggedHundredths: 0n,
      techClockedMinutes: 0n,
      inventorySkuCount: 0n,
      inventoryValueCents: 0n,
    });
    expect(zeroKpis).toEqual({
      aroCents: 0n,
      partsGpBps: 0n,
      totalGpBps: 0n,
      effectiveLaborRateCents: 0n,
      techEfficiencyBps: 0n,
    });

    // Negative GP edge case
    const lossShop = computeEnterpriseShopKpis({
      roCount: 1n,
      openWipCount: 0n,
      openWipCents: 0n,
      closedInvoiceCount: 1n,
      invoicedTotalCents: 10_000n,
      salesTaxCollectedCents: 0n,
      partsRevenueCents: 10_000n,
      partsCostCents: 12_500n,
      laborRevenueCents: 0n,
      laborBilledHundredths: 0n,
      totalRevenueCents: 10_000n,
      totalCostCents: 12_500n,
      techFlaggedHundredths: 0n,
      techClockedMinutes: 0n,
      inventorySkuCount: 1n,
      inventoryValueCents: 12_500n,
    });
    expect(lossShop.partsGpBps).toBe(-2500n);
    expect(lossShop.totalGpBps).toBe(-2500n);

    // Weighted rollup never averages unweighted shop percentages
    const consolidated = consolidateEnterpriseRollup([
      {
        roCount: 10n,
        openWipCount: 2n,
        openWipCents: 50_000n,
        closedInvoiceCount: 1n,
        invoicedTotalCents: 100_000n,
        salesTaxCollectedCents: 9_000n,
        partsRevenueCents: 40_000n,
        partsCostCents: 20_000n,
        laborRevenueCents: 51_000n,
        laborBilledHundredths: 300n,
        totalRevenueCents: 91_000n,
        totalCostCents: 20_000n,
        techFlaggedHundredths: 300n,
        techClockedMinutes: 150n,
        inventorySkuCount: 5n,
        inventoryValueCents: 150_000n,
        outboundTransfersOpenCount: 1n,
      },
      {
        roCount: 20n,
        openWipCount: 3n,
        openWipCents: 75_000n,
        closedInvoiceCount: 3n,
        invoicedTotalCents: 60_000n,
        salesTaxCollectedCents: 5_400n,
        partsRevenueCents: 20_000n,
        partsCostCents: 14_000n,
        laborRevenueCents: 34_600n,
        laborBilledHundredths: 200n,
        totalRevenueCents: 54_600n,
        totalCostCents: 14_000n,
        techFlaggedHundredths: 200n,
        techClockedMinutes: 150n,
        inventorySkuCount: 3n,
        inventoryValueCents: 50_000n,
        outboundTransfersOpenCount: 0n,
      },
    ]);

    expect(consolidated.shopCount).toBe(2);
    expect(consolidated.aroCents).toBe(40_000n); // 160_000 / 4
    expect(consolidated.partsGpBps).toBe(4333n); // (60_000 - 34_000) / 60_000 = 43.33%
    expect(consolidated.effectiveLaborRateCents).toBe(17120n); // 85_600 / 5.00h
    expect(consolidated.openTransfersCount).toBe(1n);
  });

  it('enforces transfer weighted-average cost and stock conservation invariants', () => {
    expect(computeTransferLineCostCents(20_000n, 5_400n)).toBe(10_800n);

    expect(
      computeTransferInventoryWeightedAvgCostCents({
        existingQtyMicro: 20_000n,
        existingAvgCostCents: 5_000n,
        receivedQtyMicro: 20_000n,
        receivedUnitCostCents: 6_000n,
      }),
    ).toBe(5_500n);

    // Zero receive preserves existing average cost
    expect(
      computeTransferInventoryWeightedAvgCostCents({
        existingQtyMicro: 20_000n,
        existingAvgCostCents: 5_000n,
        receivedQtyMicro: 0n,
        receivedUnitCostCents: 6_000n,
      }),
    ).toBe(5_000n);

    const conserved = computeStockConservationDelta({
      sourceBeforeOnHandMicro: 80_000n,
      sourceBeforeReservedMicro: 20_000n,
      destBeforeOnHandMicro: 10_000n,
      shippedMicro: 30_000n,
      receivedMicro: 30_000n,
    });
    expect(conserved.sourceAfterOnHandMicro).toBe(50_000n);
    expect(conserved.destAfterOnHandMicro).toBe(40_000n);
    expect(conserved.varianceMicro).toBe(0n);
    expect(conserved.totalAfterIncludingVarianceMicro).toBe(conserved.totalBeforeMicro);

    expect(() =>
      computeStockConservationDelta({
        sourceBeforeOnHandMicro: 50_000n,
        sourceBeforeReservedMicro: 30_000n,
        destBeforeOnHandMicro: 0n,
        shippedMicro: 25_000n,
        receivedMicro: 25_000n,
      }),
    ).toThrow(InsufficientStockError);

    expect(() =>
      computeStockConservationDelta({
        sourceBeforeOnHandMicro: 50_000n,
        sourceBeforeReservedMicro: 0n,
        destBeforeOnHandMicro: 0n,
        shippedMicro: 20_000n,
        receivedMicro: 25_000n,
      }),
    ).toThrow(FinanceMathError);
  });
});
