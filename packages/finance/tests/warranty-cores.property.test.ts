import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeRmaClaimVariance,
  computeSubletMargin,
  computeWarrantyInvoiceSplit,
  evaluateCoreAgingStatus,
} from '../src/index.js';

describe('V1.21 Warranty, Core & Sublet Property Invariants (10,000 runs)', () => {
  it('Property 13 (10,000 runs): Warranty split, core aging monotonicity, RMA conservation & sublet profit hold cleanly', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 5_000_000n }), // grandTotalCents
        fc.bigInt({ min: 0n, max: 5_000_000n }), // authorizedTotalCents
        fc.bigInt({ min: 0n, max: 500_000n }), // deductibleCents
        fc.integer({ min: -30, max: 60 }), // daysDelta
        fc.bigInt({ min: 0n, max: 500_000n }), // partsClaimCents
        fc.bigInt({ min: 0n, max: 500_000n }), // laborClaimCents
        fc.bigInt({ min: 0n, max: 1_000_000n }), // creditedCents
        fc.bigInt({ min: 0n, max: 500_000n }), // vendorCostCents
        fc.bigInt({ min: 0n, max: 800_000n }), // customerPriceCents
        (
          grandTotalCents,
          authorizedTotalCents,
          deductibleCents,
          daysDelta,
          partsClaimCents,
          laborClaimCents,
          creditedCents,
          vendorCostCents,
          customerPriceCents,
        ) => {
          const split = computeWarrantyInvoiceSplit({
            grandTotalCents,
            authorizedTotalCents,
            deductibleCents,
          });
          expect(split.warrantyPayableCents >= 0n).toBe(true);
          expect(split.customerPayableCents >= 0n).toBe(true);
          expect(split.warrantyPayableCents <= authorizedTotalCents).toBe(true);
          expect(split.warrantyPayableCents + split.customerPayableCents).toBe(grandTotalCents);
          expect(split.effectiveDeductibleAppliedCents + split.uncoveredDeltaCents).toBe(
            split.customerPayableCents,
          );

          const asOf = new Date(Date.UTC(2026, 11, 1));
          const deadline = new Date(Date.UTC(2026, 11, 1 + daysDelta));
          const aging = evaluateCoreAgingStatus({
            status: 'IN_CORE_BIN',
            returnDeadlineDate: deadline,
            asOfDate: asOf,
          });
          if (daysDelta < 0) {
            expect(aging.agingStatus).toBe('OVERDUE');
          } else if (daysDelta <= 7) {
            expect(aging.agingStatus).toBe('EXPIRING_7D');
          } else {
            expect(aging.agingStatus).toBe('OPEN');
          }

          const rma = computeRmaClaimVariance({
            partsClaimCents,
            laborClaimCents,
            creditedCents,
          });
          expect(rma.creditedCents + rma.varianceCents).toBe(rma.totalClaimCents);

          const sublet = computeSubletMargin({
            vendorCostCents,
            customerPriceCents,
            minGpFloorBps: 2000,
          });
          expect(sublet.vendorCostCents + sublet.profitCents).toBe(customerPriceCents);
          if (customerPriceCents > 0n) {
            expect(sublet.meetsFloor).toBe(sublet.gpBps >= 2000);
          }
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);
});
