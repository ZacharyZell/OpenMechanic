import { describe, expect, it } from 'vitest';
import {
  computeRmaClaimVariance,
  computeSubletMargin,
  computeWarrantyInvoiceSplit,
  evaluateCoreAgingStatus,
} from '../src/index.js';

describe('V1.21 BigInt Warranty Split Billing, Core Aging, RMA Variance & Sublet Margin', () => {
  it('enforces exact warranty + customer split invariant across partial authorization and deductible boundaries', () => {
    // Demo case: $1,370.04 invoice, $1,285.04 authorized, $100 deductible -> $1,185.04 warranty + $185.00 customer
    const demo = computeWarrantyInvoiceSplit({
      grandTotalCents: 137_004n,
      authorizedTotalCents: 128_504n,
      deductibleCents: 10_000n,
    });
    expect(demo.warrantyPayableCents).toBe(118_504n);
    expect(demo.customerPayableCents).toBe(18_500n);
    expect(demo.uncoveredDeltaCents).toBe(8_500n);
    expect(demo.effectiveDeductibleAppliedCents).toBe(10_000n);
    expect(demo.warrantyPayableCents + demo.customerPayableCents).toBe(137_004n);

    // Deductible exceeding gross covered clamps warranty payable to 0n cleanly
    const highDed = computeWarrantyInvoiceSplit({
      grandTotalCents: 50_000n,
      authorizedTotalCents: 20_000n,
      deductibleCents: 25_000n,
    });
    expect(highDed.warrantyPayableCents).toBe(0n);
    expect(highDed.customerPayableCents).toBe(50_000n);
  });

  it('evaluates vendor core aging buckets across OVERDUE, EXPIRING_7D, OPEN, CREDITED, and FORFEITED', () => {
    expect(
      evaluateCoreAgingStatus({
        status: 'IN_CORE_BIN',
        returnDeadlineDate: '2026-11-30',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ agingStatus: 'OVERDUE', daysRemaining: -1, isActionable: true });

    expect(
      evaluateCoreAgingStatus({
        status: 'AWAITING_PICKUP',
        returnDeadlineDate: '2026-12-08',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ agingStatus: 'EXPIRING_7D', daysRemaining: 7, isActionable: true });

    expect(
      evaluateCoreAgingStatus({
        status: 'SHIPPED_TO_VENDOR',
        returnDeadlineDate: '2026-12-09',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ agingStatus: 'OPEN', daysRemaining: 8, isActionable: true });

    expect(
      evaluateCoreAgingStatus({
        status: 'VENDOR_CREDITED',
        returnDeadlineDate: '2026-11-01',
        asOfDate: '2026-12-01',
      }).agingStatus,
    ).toBe('CREDITED');

    expect(
      evaluateCoreAgingStatus({
        status: 'FORFEITED',
        returnDeadlineDate: '2026-11-01',
        asOfDate: '2026-12-01',
      }).agingStatus,
    ).toBe('FORFEITED');
  });

  it('computes RMA recovery variance and sublet GP% floor checks', () => {
    const rma = computeRmaClaimVariance({
      partsClaimCents: 42_500n,
      laborClaimCents: 27_750n,
      creditedCents: 50_000n,
    });
    expect(rma.totalClaimCents).toBe(70_250n);
    expect(rma.varianceCents).toBe(20_250n);
    expect(rma.recoveryBps).toBe(7117);

    // $95 cost -> $165 customer = $70 profit / $165 = 42.42% (4242 bps)
    const subletOk = computeSubletMargin({
      vendorCostCents: 9500n,
      customerPriceCents: 16500n,
    });
    expect(subletOk.profitCents).toBe(7000n);
    expect(subletOk.gpBps).toBe(4242);
    expect(subletOk.meetsFloor).toBe(true);

    const subletLow = computeSubletMargin({
      vendorCostCents: 9000n,
      customerPriceCents: 10000n,
      minGpFloorBps: 2000,
    });
    expect(subletLow.gpBps).toBe(1000);
    expect(subletLow.meetsFloor).toBe(false);
  });
});
