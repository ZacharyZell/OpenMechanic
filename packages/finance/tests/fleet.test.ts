import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeFleetCreditUtilization,
  computeNextPmTargets,
  evaluateDotComplianceStatus,
  evaluateDotStatus,
  evaluateEffectiveSpendingCap,
  evaluateFleetSpendingCap,
  evaluatePmRuleStatus,
  summarizeFleetCreditUtilization,
} from '../src/index.js';

describe('V1.20 Commercial Fleet BigInt Finance, PM & DOT Compliance', () => {
  it('evaluates PO regex, BigInt spending caps, and credit limits strictly at cent boundaries', () => {
    const atCap = evaluateFleetSpendingCap({
      roTotalCents: 150_000n,
      autoApproveCapCents: 150_000n,
      poRequired: true,
      fleetPoNumber: 'NBF-PO-2026-099',
      poRegexPattern: '^NBF-PO-[0-9]{4}-[0-9]{2,}$',
      openArCents: 100_000n,
      creditLimitCents: 1_500_000n,
    });
    expect(atCap.exceedsSpendingCap).toBe(false);
    expect(atCap.overCapCents).toBe(0n);
    expect(atCap.autoApproveEligible).toBe(true);

    const oneCentOver = evaluateEffectiveSpendingCap({
      roTotalCents: 150_001n,
      autoApproveCapCents: 150_000n,
      poRequired: true,
      fleetPoNumber: 'NBF-PO-2026-099',
      poRegexPattern: '^NBF-PO-[0-9]{4}-[0-9]{2,}$',
      openArCents: 100_000n,
      creditLimitCents: 1_500_000n,
    });
    expect(oneCentOver.exceedsSpendingCap).toBe(true);
    expect(oneCentOver.overCapCents).toBe(1n);
    expect(oneCentOver.autoApproveEligible).toBe(false);

    const badPo = evaluateFleetSpendingCap({
      roTotalCents: 50_000n,
      autoApproveCapCents: 150_000n,
      poRequired: true,
      fleetPoNumber: 'BAD-PO',
      poRegexPattern: '^NBF-PO-[0-9]{4}-[0-9]{2,}$',
      openArCents: 100_000n,
      creditLimitCents: 1_500_000n,
    });
    expect(badPo.poPatternValid).toBe(false);
    expect(badPo.autoApproveEligible).toBe(false);

    const creditExceeded = evaluateFleetSpendingCap({
      roTotalCents: 100_001n,
      autoApproveCapCents: null,
      poRequired: false,
      fleetPoNumber: null,
      poRegexPattern: null,
      openArCents: 1_400_000n,
      creditLimitCents: 1_500_000n,
    });
    expect(creditExceeded.exceedsCreditLimit).toBe(true);
    expect(creditExceeded.remainingCreditCents).toBe(100_000n);
  });

  it('evaluates dual mileage/UTC-calendar PM status and next cycle targets', () => {
    expect(
      evaluatePmRuleStatus({
        currentOdometer: 48620,
        nextDueMileage: 48500,
        nextDueDate: '2026-12-30',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'OVERDUE', milesRemaining: -120, daysRemaining: 29 });

    expect(
      evaluatePmRuleStatus({
        currentOdometer: 62480,
        nextDueMileage: 62800,
        nextDueDate: '2027-02-01',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'DUE_SOON', milesRemaining: 320, daysRemaining: 62 });

    expect(
      evaluatePmRuleStatus({
        currentOdometer: 50000,
        nextDueMileage: 55000,
        nextDueDate: '2026-12-15',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'DUE_SOON', milesRemaining: 5000, daysRemaining: 14 });

    expect(
      evaluatePmRuleStatus({
        currentOdometer: 50000,
        nextDueMileage: 55000,
        nextDueDate: '2026-12-16',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'OK', milesRemaining: 5000, daysRemaining: 15 });

    expect(
      computeNextPmTargets({
        lastServiceOdometer: 62480,
        lastServiceDate: '2026-12-01',
        intervalMiles: 5000,
        intervalDays: 180,
      }),
    ).toEqual({ nextDueMileage: 67480, nextDueDate: '2027-05-30' });
  });

  it('evaluates FMCSA DOT 30-day compliance boundaries and BigInt credit utilization', () => {
    expect(
      evaluateDotComplianceStatus({
        dotInspectionTracked: false,
        dotAnnualDueDate: '2026-12-10',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'NOT_TRACKED', daysRemaining: null });

    expect(
      evaluateDotStatus({
        dotInspectionTracked: true,
        dotAnnualDueDate: '2026-11-30',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'EXPIRED', daysRemaining: -1 });

    expect(
      evaluateDotStatus({
        dotInspectionTracked: true,
        dotAnnualDueDate: '2026-12-01',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'EXPIRING_30D', daysRemaining: 0 });

    expect(
      evaluateDotStatus({
        dotInspectionTracked: true,
        dotAnnualDueDate: '2026-12-31',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'EXPIRING_30D', daysRemaining: 30 });

    expect(
      evaluateDotStatus({
        dotInspectionTracked: true,
        dotAnnualDueDate: '2027-01-01',
        asOfDate: '2026-12-01',
      }),
    ).toEqual({ status: 'COMPLIANT', daysRemaining: 31 });

    const util = computeFleetCreditUtilization({
      openArCents: 100_215n,
      creditLimitCents: 1_500_000n,
    });
    expect(util.utilizationBps).toBe(668);
    expect(util.availableCreditCents).toBe(1_399_785n);
    expect(util.isOverLimit).toBe(false);
    expect(util.isNearLimit).toBe(false);

    const nearLimit = summarizeFleetCreditUtilization({
      openArCents: 1_200_000n,
      creditLimitCents: 1_500_000n,
    });
    expect(nearLimit.utilizationBps).toBe(8000);
    expect(nearLimit.isNearLimit).toBe(true);
  });

  it('Property 12 (10,000 runs): Fleet BigInt spending cap & utilization preserve exact cent identities', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 0n, max: 5_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 1n, max: 20_000_000n }),
        (roTotalCents, capCents, openArCents, creditLimitCents) => {
          const res = evaluateFleetSpendingCap({
            roTotalCents,
            autoApproveCapCents: capCents,
            poRequired: false,
            fleetPoNumber: null,
            poRegexPattern: null,
            openArCents,
            creditLimitCents,
          });
          expect(res.overCapCents >= 0n).toBe(true);
          if (roTotalCents > capCents) {
            expect(res.exceedsSpendingCap).toBe(true);
            expect(capCents + res.overCapCents).toBe(roTotalCents);
          } else {
            expect(res.exceedsSpendingCap).toBe(false);
            expect(res.overCapCents).toBe(0n);
          }
          expect(res.projectedArCents).toBe(openArCents + roTotalCents);

          const util = computeFleetCreditUtilization({ openArCents, creditLimitCents });
          expect(util.availableCreditCents !== null && util.availableCreditCents >= 0n).toBe(true);
          expect(util.utilizationBps >= 0).toBe(true);
          if (openArCents <= creditLimitCents) {
            expect(openArCents + util.availableCreditCents!).toBe(creditLimitCents);
          }
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);
});
