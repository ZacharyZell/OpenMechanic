import { describe, expect, it } from 'vitest';
import {
  FinanceMathError,
  computeLoanerReturnSummary,
  evaluateFuelDelta,
  evaluateVehicleComplianceStatus,
} from '../src/index.js';

describe('V1.22 BigInt Loaner Compliance, Fuel Delta & Return Fee Calculations', () => {
  it('evaluates 0..100 integer fuel deltas and UTC calendar vehicle compliance boundaries', () => {
    expect(evaluateFuelDelta({ fuelOutPct: 100, fuelInPct: 75 })).toEqual({
      fuelOutPct: 100,
      fuelInPct: 75,
      signedDeltaPct: -25,
      fuelDeficitPct: 25,
      requiresRefuelFee: true,
    });
    expect(evaluateFuelDelta({ fuelOutPct: 80, fuelInPct: 90 })).toEqual({
      fuelOutPct: 80,
      fuelInPct: 90,
      signedDeltaPct: 10,
      fuelDeficitPct: 0,
      requiresRefuelFee: false,
    });
    expect(() => evaluateFuelDelta({ fuelOutPct: 101, fuelInPct: 50 })).toThrow(FinanceMathError);

    expect(
      evaluateVehicleComplianceStatus({
        insuranceExpiresDate: '2026-11-30',
        registrationExpiresDate: '2027-06-01',
        asOfDate: '2026-12-01',
      }),
    ).toMatchObject({ complianceStatus: 'EXPIRED', isEligibleForCheckout: false });

    expect(
      evaluateVehicleComplianceStatus({
        insuranceExpiresDate: '2026-12-16',
        registrationExpiresDate: '2027-06-01',
        asOfDate: '2026-12-01',
      }),
    ).toMatchObject({ complianceStatus: 'EXPIRING_30D', minDaysRemaining: 15, isEligibleForCheckout: true });

    expect(
      evaluateVehicleComplianceStatus({
        insuranceExpiresDate: '2027-01-15',
        registrationExpiresDate: '2027-06-01',
        asOfDate: '2026-12-01',
      }),
    ).toMatchObject({ complianceStatus: 'VALID', isEligibleForCheckout: true });
  });

  it('computes pure BigInt loaner rental, excess mileage, fuel, late, and damage fees', () => {
    // 2.5 days out -> 3 days; 1 day late; 450 miles driven - 300 included = 150 excess * 50c = $75.00;
    // 25% fuel deficit * $80 = $20.00; $35 * 3 rental = $105.00; 1 * $45 late = $45.00; $15.00 damage
    const summary = computeLoanerReturnSummary({
      checkedOutAt: '2026-12-01T08:00:00Z',
      dueBackAt: '2026-12-03T08:00:00Z',
      returnedAt: '2026-12-03T20:00:00Z',
      odometerOut: 10_000,
      odometerIn: 10_450,
      fuelOutPct: 100,
      fuelInPct: 75,
      dailyRateCents: 3500n,
      includedMilesPerDay: 100,
      excessMileRateCents: 50n,
      fuelFullTankFeeCents: 8000n,
      lateDailyFeeCents: 4500n,
      damageFeeCents: 1500n,
    });
    expect(summary).toEqual({
      daysOut: 3,
      lateDays: 1,
      milesDriven: 450,
      includedMiles: 300,
      excessMiles: 150,
      fuelDeficitPct: 25,
      rentalChargeCents: 10_500n,
      excessMileageFeeCents: 7500n,
      fuelFeeCents: 2000n,
      lateFeeCents: 4500n,
      damageFeeCents: 1500n,
      totalChargeCents: 26_000n,
    });

    expect(() =>
      computeLoanerReturnSummary({
        checkedOutAt: '2026-12-01T08:00:00Z',
        dueBackAt: '2026-12-03T08:00:00Z',
        returnedAt: '2026-12-02T08:00:00Z',
        odometerOut: 10_000,
        odometerIn: 9_999,
        fuelOutPct: 100,
        fuelInPct: 100,
        dailyRateCents: 0n,
        includedMilesPerDay: 100,
        excessMileRateCents: 50n,
        fuelFullTankFeeCents: 8000n,
        lateDailyFeeCents: 4500n,
      }),
    ).toThrow(FinanceMathError);
  });
});
