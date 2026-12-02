import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  evaluateTechEfficiencyStatus,
  parseCurrencyInputToCents,
} from '../src/index.js';

describe('V1.25 Currency Parsing & Tech Efficiency Guard', () => {
  it('parses currency strings into exact BigInt cents without float drift or 0.450000 corruption', () => {
    expect(parseCurrencyInputToCents('45.00')).toBe(4500n);
    expect(parseCurrencyInputToCents('$45.00')).toBe(4500n);
    expect(parseCurrencyInputToCents('$1,234.5')).toBe(123450n);
    expect(parseCurrencyInputToCents('  $ 0.99 ')).toBe(99n);
    expect(parseCurrencyInputToCents('.50')).toBe(50n);
    expect(parseCurrencyInputToCents('100.')).toBe(10000n);
    expect(parseCurrencyInputToCents('')).toBeNull();
    expect(parseCurrencyInputToCents('-10.00')).toBeNull();
    expect(parseCurrencyInputToCents('abc')).toBeNull();
  });

  it('evaluates tech efficiency completeness and anomaly flags accurately', () => {
    expect(
      evaluateTechEfficiencyStatus({ flaggedHundredths: 900n, clockedMinutes: 520n }),
    ).toEqual({
      efficiencyBps: 10385n,
      clockedIncomplete: false,
      anomalyFlagged: false,
    });

    expect(
      evaluateTechEfficiencyStatus({ flaggedHundredths: 8570n, clockedMinutes: 0n }),
    ).toEqual({
      efficiencyBps: 0n,
      clockedIncomplete: true,
      anomalyFlagged: false,
    });

    expect(
      evaluateTechEfficiencyStatus({ flaggedHundredths: 500n, clockedMinutes: 30n }),
    ).toEqual({
      efficiencyBps: 100000n,
      clockedIncomplete: true,
      anomalyFlagged: true,
    });
  });

  it(
    'Property 17 (10,000 runs): parseCurrencyInputToCents preserves exact decimal cent identity',
    () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 1_000_000 }),
          fc.integer({ min: 0, max: 99 }),
          fc.boolean(),
          (dollars, cents, withDollarSign) => {
            const formatted = `${withDollarSign ? '$' : ''}${dollars.toLocaleString('en-US')}.${String(cents).padStart(2, '0')}`;
            const parsed = parseCurrencyInputToCents(formatted);
            expect(parsed).toBe(BigInt(dollars) * 100n + BigInt(cents));
          },
        ),
        { numRuns: 10_000 },
      );
    },
    25_000,
  );
});
