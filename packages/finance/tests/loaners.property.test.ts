import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeLoanerReturnSummary,
  evaluateFuelDelta,
  evaluateVehicleComplianceStatus,
} from '../src/index.js';

describe('V1.22 Loaner Return, Fuel & Compliance Property Invariants (10,000 runs)', () => {
  it('Property 14 (10,000 runs): Loaner fee conservation, non-negativity, fuel deficit & compliance ordering hold cleanly', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 14 * 86_400_000 }), // dueOffsetMs
        fc.integer({ min: 0, max: 20 * 86_400_000 }), // returnOffsetMs
        fc.integer({ min: 0, max: 200_000 }), // odoOut
        fc.integer({ min: 0, max: 3_000 }), // milesDriven
        fc.integer({ min: 0, max: 100 }), // fuelOut
        fc.integer({ min: 0, max: 100 }), // fuelIn
        fc.bigInt({ min: 0n, max: 25_000n }), // dailyRate
        fc.integer({ min: 0, max: 250 }), // includedMiles
        fc.bigInt({ min: 0n, max: 500n }), // excessRate
        fc.bigInt({ min: 0n, max: 20_000n }), // tankFee
        fc.bigInt({ min: 0n, max: 20_000n }), // lateFee
        fc.bigInt({ min: 0n, max: 100_000n }), // damageFee
        fc.integer({ min: -30, max: 90 }), // insDeltaDays
        fc.integer({ min: -30, max: 90 }), // regDeltaDays
        (
          dueOffsetMs,
          returnOffsetMs,
          odoOut,
          milesDriven,
          fuelOut,
          fuelIn,
          dailyRate,
          includedMiles,
          excessRate,
          tankFee,
          lateFee,
          damageFee,
          insDeltaDays,
          regDeltaDays,
        ) => {
          const baseMs = Date.UTC(2026, 11, 1, 8, 0, 0);
          const summary = computeLoanerReturnSummary({
            checkedOutAt: new Date(baseMs),
            dueBackAt: new Date(baseMs + dueOffsetMs),
            returnedAt: new Date(baseMs + returnOffsetMs),
            odometerOut: odoOut,
            odometerIn: odoOut + milesDriven,
            fuelOutPct: fuelOut,
            fuelInPct: fuelIn,
            dailyRateCents: dailyRate,
            includedMilesPerDay: includedMiles,
            excessMileRateCents: excessRate,
            fuelFullTankFeeCents: tankFee,
            lateDailyFeeCents: lateFee,
            damageFeeCents: damageFee,
          });

          expect(summary.daysOut >= 1).toBe(true);
          expect(summary.lateDays >= 0).toBe(true);
          expect(summary.excessMiles >= 0).toBe(true);
          expect(summary.totalChargeCents).toBe(
            summary.rentalChargeCents +
              summary.excessMileageFeeCents +
              summary.fuelFeeCents +
              summary.lateFeeCents +
              summary.damageFeeCents,
          );

          const fuel = evaluateFuelDelta({ fuelOutPct: fuelOut, fuelInPct: fuelIn });
          expect(fuel.fuelDeficitPct).toBe(summary.fuelDeficitPct);
          expect(fuel.requiresRefuelFee).toBe(fuelIn < fuelOut);

          const asOf = new Date(Date.UTC(2026, 11, 1));
          const comp = evaluateVehicleComplianceStatus({
            insuranceExpiresDate: new Date(Date.UTC(2026, 11, 1 + insDeltaDays)),
            registrationExpiresDate: new Date(Date.UTC(2026, 11, 1 + regDeltaDays)),
            asOfDate: asOf,
          });
          const minDelta = Math.min(insDeltaDays, regDeltaDays);
          if (minDelta < 0) {
            expect(comp.complianceStatus).toBe('EXPIRED');
            expect(comp.isEligibleForCheckout).toBe(false);
          } else if (minDelta <= 30) {
            expect(comp.complianceStatus).toBe('EXPIRING_30D');
            expect(comp.isEligibleForCheckout).toBe(true);
          } else {
            expect(comp.complianceStatus).toBe('VALID');
            expect(comp.isEligibleForCheckout).toBe(true);
          }
        },
      ),
      { numRuns: 10000 },
    );
  }, 25_000);
});
