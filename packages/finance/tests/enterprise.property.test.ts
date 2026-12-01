import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeEnterpriseShopKpis,
  computeStockConservationDelta,
  computeTransferInventoryWeightedAvgCostCents,
  consolidateEnterpriseRollup,
  type EnterpriseShopRawMetricsInput,
} from '../src/index.js';

const shopRawArb: fc.Arbitrary<EnterpriseShopRawMetricsInput> = fc.record({
  roCount: fc.bigInt({ min: 0n, max: 5_000n }),
  openWipCount: fc.bigInt({ min: 0n, max: 1_000n }),
  openWipCents: fc.bigInt({ min: 0n, max: 500_000_000n }),
  closedInvoiceCount: fc.bigInt({ min: 0n, max: 5_000n }),
  invoicedTotalCents: fc.bigInt({ min: 0n, max: 500_000_000n }),
  salesTaxCollectedCents: fc.bigInt({ min: 0n, max: 50_000_000n }),
  partsRevenueCents: fc.bigInt({ min: 0n, max: 250_000_000n }),
  partsCostCents: fc.bigInt({ min: 0n, max: 300_000_000n }),
  laborRevenueCents: fc.bigInt({ min: 0n, max: 250_000_000n }),
  laborBilledHundredths: fc.bigInt({ min: 0n, max: 500_000n }),
  totalRevenueCents: fc.bigInt({ min: 0n, max: 500_000_000n }),
  totalCostCents: fc.bigInt({ min: 0n, max: 550_000_000n }),
  techFlaggedHundredths: fc.bigInt({ min: 0n, max: 500_000n }),
  techClockedMinutes: fc.bigInt({ min: 0n, max: 30_000_000n }),
  inventorySkuCount: fc.bigInt({ min: 0n, max: 10_000n }),
  inventoryValueCents: fc.bigInt({ min: 0n, max: 500_000_000n }),
  inboundTransfersOpenCount: fc.bigInt({ min: 0n, max: 100n }),
  outboundTransfersOpenCount: fc.bigInt({ min: 0n, max: 100n }),
});

describe('V1.23 Enterprise Multi-Location & Stock Conservation Property Invariants (10,000 runs)', () => {
  it(
    'Property 15 (10,000 runs): Enterprise rollup additive totals, weighted ratios, moving-avg cost bounds & stock conservation hold',
    () => {
      fc.assert(
        fc.property(
          fc.array(shopRawArb, { minLength: 1, maxLength: 6 }),
          fc.bigInt({ min: 0n, max: 1_000_000n }), // srcReserved
          fc.bigInt({ min: 1n, max: 500_000n }), // srcExtraAvailable
          fc.bigInt({ min: 0n, max: 1_000_000n }), // destBefore
          fc.integer({ min: 1, max: 100 }), // shipPct
          fc.integer({ min: 0, max: 100 }), // recvPct
          fc.bigInt({ min: 0n, max: 500_000n }), // destAvgCostCents
          fc.bigInt({ min: 0n, max: 500_000n }), // transferUnitCostCents
          (
            shops,
            srcReserved,
            srcExtraAvailable,
            destBefore,
            shipPct,
            recvPct,
            destAvgCostCents,
            transferUnitCostCents,
          ) => {
            const consolidated = consolidateEnterpriseRollup(shops);
            expect(consolidated.shopCount).toBe(shops.length);
            expect(consolidated.invoicedTotalCents).toBe(
              shops.reduce((acc, s) => acc + s.invoicedTotalCents, 0n),
            );
            expect(consolidated.inventoryValueCents).toBe(
              shops.reduce((acc, s) => acc + s.inventoryValueCents, 0n),
            );

            // Consolidated KPIs match direct computeEnterpriseShopKpis over summed numerators/denominators
            const direct = computeEnterpriseShopKpis({
              roCount: consolidated.roCount,
              openWipCount: consolidated.openWipCount,
              openWipCents: consolidated.openWipCents,
              closedInvoiceCount: consolidated.closedInvoiceCount,
              invoicedTotalCents: consolidated.invoicedTotalCents,
              salesTaxCollectedCents: consolidated.salesTaxCollectedCents,
              partsRevenueCents: consolidated.partsRevenueCents,
              partsCostCents: consolidated.partsCostCents,
              laborRevenueCents: consolidated.laborRevenueCents,
              laborBilledHundredths: consolidated.laborBilledHundredths,
              totalRevenueCents: consolidated.totalRevenueCents,
              totalCostCents: consolidated.totalCostCents,
              techFlaggedHundredths: consolidated.techFlaggedHundredths,
              techClockedMinutes: consolidated.techClockedMinutes,
              inventorySkuCount: consolidated.inventorySkuCount,
              inventoryValueCents: consolidated.inventoryValueCents,
            });
            expect(consolidated.aroCents).toBe(direct.aroCents);
            expect(consolidated.partsGpBps).toBe(direct.partsGpBps);
            expect(consolidated.totalGpBps).toBe(direct.totalGpBps);
            expect(consolidated.effectiveLaborRateCents).toBe(direct.effectiveLaborRateCents);
            expect(consolidated.techEfficiencyBps).toBe(direct.techEfficiencyBps);

            // Stock conservation + weighted-average receiving cost bounds
            const srcOnHand = srcReserved + srcExtraAvailable;
            const shippedMicro =
              (srcExtraAvailable * BigInt(shipPct)) / 100n || 1n;
            const receivedMicro = (shippedMicro * BigInt(recvPct)) / 100n;

            const delta = computeStockConservationDelta({
              sourceBeforeOnHandMicro: srcOnHand,
              sourceBeforeReservedMicro: srcReserved,
              destBeforeOnHandMicro: destBefore,
              shippedMicro,
              receivedMicro,
            });
            expect(delta.sourceAfterOnHandMicro >= srcReserved).toBe(true);
            expect(delta.totalAfterIncludingVarianceMicro).toBe(delta.totalBeforeMicro);

            const nextAvg = computeTransferInventoryWeightedAvgCostCents({
              existingQtyMicro: destBefore,
              existingAvgCostCents: destAvgCostCents,
              receivedQtyMicro: receivedMicro,
              receivedUnitCostCents: transferUnitCostCents,
            });

            if (receivedMicro === 0n) {
              expect(nextAvg).toBe(destAvgCostCents);
            } else if (destBefore === 0n) {
              expect(nextAvg).toBe(transferUnitCostCents);
            } else {
              const lo =
                destAvgCostCents < transferUnitCostCents
                  ? destAvgCostCents
                  : transferUnitCostCents;
              const hi =
                destAvgCostCents > transferUnitCostCents
                  ? destAvgCostCents
                  : transferUnitCostCents;
              expect(nextAvg >= lo && nextAvg <= hi).toBe(true);
            }
          },
        ),
        { numRuns: 10_000 },
      );
    },
    25_000,
  );
});
