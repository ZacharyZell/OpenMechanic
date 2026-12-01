import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  analyzeCsvDryRunRows,
  computeGoLiveReadinessScore,
  type GoLiveCheckScoreInput,
} from '../src/index.js';

const checkArb: fc.Arbitrary<GoLiveCheckScoreInput> = fc.record({
  key: fc.string({ minLength: 1, maxLength: 16 }),
  status: fc.constantFrom<'PASS' | 'WARN' | 'FAIL'>('PASS', 'WARN', 'FAIL'),
  blocking: fc.boolean(),
  weight: fc.integer({ min: 1, max: 30 }),
});

describe('V1.24 Go-Live Scoring & CSV Dry-Run Property Invariants (10,000 runs)', () => {
  it(
    'Property 16 (10,000 runs): Readiness scorePct is bounded [0,100], status classification is exact, and CSV row totals conserve',
    () => {
      fc.assert(
        fc.property(
          fc.array(checkArb, { minLength: 1, maxLength: 12 }),
          fc.array(
            fc.record({
              first: fc.constantFrom('Alex', 'Jordan', 'Taylor', ''),
              last: fc.constantFrom('Rivera', 'Lee', 'Brooks', ''),
              phone: fc.constantFrom('4155550101', '7075550144', '123', ''),
              email: fc.constantFrom('a@example.com', 'b@example.com', 'bad', ''),
            }),
            { minLength: 0, maxLength: 6 },
          ),
          (checks, csvRows) => {
            const res = computeGoLiveReadinessScore(checks);
            expect(res.scorePct).toBeGreaterThanOrEqual(0);
            expect(res.scorePct).toBeLessThanOrEqual(100);
            expect(res.passCount + res.warningCount).toBeLessThanOrEqual(checks.length);

            const hasFail = checks.some((c) => c.status === 'FAIL');
            const hasBlockingIssue = checks.some((c) => c.blocking && c.status !== 'PASS');
            const hasWarn = checks.some((c) => c.status === 'WARN');

            if (hasFail || hasBlockingIssue) {
              expect(res.overallStatus).toBe('BLOCKED');
            } else if (hasWarn) {
              expect(res.overallStatus).toBe('WARNINGS');
            } else {
              expect(res.overallStatus).toBe('READY');
              expect(res.scorePct).toBe(100);
            }

            const lines = ['first_name,last_name,phone,email'];
            for (const r of csvRows) {
              lines.push(`${r.first},${r.last},${r.phone},${r.email}`);
            }
            const dryRun = analyzeCsvDryRunRows({
              dataset: 'CUSTOMERS',
              csvText: lines.join('\n'),
            });
            expect(dryRun.dry_run).toBe(true);
            expect(dryRun.valid_rows + dryRun.warning_rows + dryRun.error_rows).toBe(
              dryRun.total_rows,
            );
            expect(dryRun.existing_db_duplicates + dryRun.intra_csv_duplicates).toBe(
              dryRun.duplicate_count,
            );
          },
        ),
        { numRuns: 10_000 },
      );
    },
    25_000,
  );
});
