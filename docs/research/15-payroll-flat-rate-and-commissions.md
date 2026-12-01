# OpenMechanic V1.18 Research: Weekly Shop Payroll, 6 Pay Plans (Integer-Cent Math), CA § 226.2 Compliance, Gusto/ADP/QB CSV Exports & Self-Service Tech Stub Isolation

**Owner:** `v118-researcher`  
**Target Artifact:** `docs/research/15-payroll-flat-rate-and-commissions.md`  
**Audience:** `@v118-architect`, `@critic-gate`, `@coordinator`, and V1.18 Engineering Swarm  
**Scope:** End-to-end payroll, flat-rate productivity, advisor/manager commission formulas, CA Labor Code § 226.2 separation, payroll provider CSV exports with RFC-4180 formula-injection neutralization, and strict self-service Tech My Pay Stubs isolation.

---

## Executive Summary & Verified Codebase Baseline

OpenMechanic already enforces Guardrail #1 (`mulDivHalfUp` integer-cent math in `packages/finance/src/rounding.ts`) and Guardrail #10 (`billed_hours`, `flagged_hours`, and `clocked_minutes` separation in `tech_time_entries`, `apps/api/src/routes/bay-timecard.ts`, and `apps/api/src/routes/reports.ts`). However, turning timecard logs into fast, accurate weekly shop payroll requires closing **seven concrete gaps** verified in the current repository:

| Area | Verified Baseline in Repo | Critical V1.18 Gaps & Findings |
| :--- | :--- | :--- |
| **Schema & Pay Plans** | `users` has `hourly_base_rate_cents`, `flat_rate_cents` (`packages/db/migrations/0001_initial_schema.sql:109-110`); `tech_time_entries` has `entry_kind IN ('SHIFT_CLOCK', 'JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')`, `pay_period_id UUID`, and `is_locked_for_payroll BOOLEAN` (`0001_initial_schema.sql:768-782`). | No `pay_runs` / `pay_periods` table (so `pay_period_id` is currently unreferenced); no `staff_pay_plans` table for the 6 pay plans, guarantees, efficiency bonus tiers, or advisor/manager commission rules; no immutable `payroll_stubs` snapshot table; `entry_kind` merges paid rest breaks and general non-productive wait time under `NON_PRODUCTIVE_BREAK` without distinguishing unpaid `MEAL_BREAK`. |
| **Efficiency Math Bug** | `apps/api/src/routes/reports.ts:315-318` computes `efficiency_pct` in `computePayrollReport`; `reports.ts:419-424` computes `efficiency_bps` in `/v1/reports/tech-efficiency`. | **Verified 10x bug in `reports.ts:317`:** `mulDivHalfUp(flaggedHundredths * 60n, 10n, BigInt(clockedMinutes))` divided by `100` yields `10.0%` instead of `100.0%` when `1.00` flagged hour equals `60` clocked minutes (`reports.ts:421` correctly uses `100n` to yield `10_000` bps = `100.0%`). V1.18 must move efficiency & payroll math into `packages/finance` with property tests. |
| **Pay-Period Cadence & UX** | `apps/api/src/routes/reports.ts:17-29` defaults `parseDateRange` to trailing 90 days (`now - 90d`) in UTC; `reports.ts:704-715` already buckets trends by Monday-start weeks in UTC. `shops.timezone` defaults to `'America/Los_Angeles'` (`0001_initial_schema.sql:81`). | No `WEEKLY` (Mon–Sun) default payroll cadence, no `BIWEEKLY`/`SEMI_MONTHLY`/`MONTHLY` support, no DST-safe shop-timezone boundary conversion, and no 1-click **"Run This Week"** / **"Run Last Week"** workflow. |
| **Commission & GP% Attribution** | `line_items` stores `unit_cost_cents`, `unit_price_cents`, `discount_cents`, `line_subtotal_cents`, `tech_user_id`, `line_type`, `discount_tax_scope` (`0001_initial_schema.sql:548-585`). `invoices` stores `finalized_at`, `status`, and `credit_memos` stores reversals (`0001_initial_schema.sql:664-707`). | `reports.ts:262-274` attributes `billed_hours` by `ro.created_at` instead of `invoices.finalized_at`, ignores `credit_memos` clawbacks and `discount_tax_scope` allocation, and has no advisor/manager GP% or parts/labor commission calculator. |
| **CA § 226.2 & CSV Parsers** | `bay-timecard.ts:22-23` and `reports.ts:14-15` emit `PAYROLL_DISCLAIMER`; `BayWorkbench.tsx:811-817` and `reports/page.tsx:556-564` render the disclaimer. | `GET /v1/reports/payroll.csv` (`reports.ts:460`) prepends `# ${PAYROLL_DISCLAIMER}` as row 1, which breaks strict RFC-4180 payroll importers (Gusto, ADP, QuickBooks). CSV exports must keep row 1 as the pure header row and deliver the mandatory disclaimer in UI, JSON, PDF stubs, and export manifests. |
| **CSV Formula Neutralization** | `reports.ts:31-38` (`escapeCsvCell`) prefixes `/^[=+\-@\t\r]/` with `'` and quotes `,`, `"`, `\n`, `\r`. | `apps/api/src/routes/invoices-exports.ts:46-52` lacks formula-injection neutralization and `\r` quoting; `reports.ts:33` misses leading whitespace before trigger characters (e.g., ` =CMD(...)`) and uses `\n` instead of RFC-4180 `\r\n`. |
| **Coworker Pay & Rate Leakage** | `GET /v1/reports/payroll` (`reports.ts:346`), `GET /v1/reports/payroll.csv` (`reports.ts:451`), and `GET /v1/team` (`settings.ts:625`) only call `requireAuth`—**no `requireRoles` check**! | **Security Gap:** Any authenticated `TECH` can currently query `/v1/reports/payroll`, `/v1/reports/payroll.csv`, or `/v1/team` and read every coworker's `hourly_base_rate_cents`, `flat_rate_cents`, and earnings metrics. No self-service `/v1/payroll/my-stubs` endpoint or per-user `FORCE ROW LEVEL SECURITY` stub table exists yet. |

---

## 1. Weekly-First Shop Payroll Cadence & Fast 1-Click Run UX

### 1.1 Supported Cadences (`WEEKLY` Mon–Sun Default)

Independent auto repair shops overwhelmingly pay technicians and advisors **weekly** (Monday through Sunday) to keep flat-rate flag reconciliations tight and prevent comeback disputes from compounding across multiple weeks.

| Cadence (`PayrollCadence`) | Period Window Rule (in `shops.timezone`) | Anchor / Configuration Fields on `shops` / `payroll_settings` |
| :--- | :--- | :--- |
| **`WEEKLY` (Default)** | **Monday `00:00:00` (inclusive) -> next Monday `00:00:00` (exclusive)** (`Mon–Sun`). | `week_start_day` defaults to `1` (ISO Monday; configurable `0` Sun–`6` Sat if a shop overrides). |
| **`BIWEEKLY`** | **14 consecutive local calendar days** `[anchor + 14k days, anchor + 14(k+1) days)`. | Requires `pay_period_anchor_date` (`DATE`, e.g., `'2026-01-05'` Monday). |
| **`SEMI_MONTHLY`** | Period A: **`1st` -> `16th` (`1st–15th`)**; Period B: **`16th` -> `1st` of next month (`16th–EOM`)**. | Fixed calendar halves; handles 28/29/30/31-day months automatically. |
| **`MONTHLY`** | **`1st` of month `00:00:00` -> `1st` of next month `00:00:00`**. | Fixed calendar month in `shops.timezone`. |

### 1.2 DST-Safe Local-to-UTC Boundary Calculation

Never compute pay-period boundaries using `86400_000` millisecond addition or UTC midnight (`reports.ts:705`), because a shop in `America/Los_Angeles` loses/gains an hour on spring-forward (23-hour day) and fall-back (25-hour day) Sundays, and a late-afternoon Pacific invoice at 17:00 PST is already `01:00 UTC` the next day.

1. Represent pay-period bounds natively as **local calendar dates** (`period_start_date DATE`, `period_end_date DATE` inclusive, e.g., `2026-11-23` to `2026-11-29`).
2. Convert `[period_start_date 00:00:00, (period_end_date + 1 day) 00:00:00)` in `shops.timezone` to a half-open UTC `TIMESTAMPTZ` interval `[period_start_at, period_end_at)` using PostgreSQL's native IANA timezone engine (or deterministic `Intl.DateTimeFormat` offset lookup in TypeScript):
   ```sql
   -- Exact DST-safe half-open interval in shop's IANA timezone
   (p_start_date::timestamp AT TIME ZONE s.timezone) AS period_start_at,
   ((p_end_date + 1)::timestamp AT TIME ZONE s.timezone) AS period_end_at
   ```
3. All SQL range filters for punches, flags, invoices, and credit memos MUST use half-open predicates:
   `ts >= period_start_at AND ts < period_end_at` (never `<=` on `23:59:59`, which drops `.001–.999` sub-second events or double-counts boundary instants).

### 1.3 Fast 1-Click "Run This Week" / "Run Last Week" UX & Pay-Run Lifecycle

Counter managers and bookkeepers should be able to preview and close weekly payroll in **under 30 seconds** without touching a calendar picker:

1. **Primary Action Strip (Top of Counter Payroll View):**
   - **1-Click `Run Last Week`** (Primary CTA on Mondays/Tuesdays; immediately resolves the completed Mon–Sun period prior to today in `shops.timezone`, opens or creates the `DRAFT` run, and loads live calculated stubs).
   - **1-Click `Run This Week`** (Secondary CTA; loads the current in-progress Mon–Sun period for mid-week spot checks or Friday close-out).
   - **Cadence Picker Fallback** (`Previous Period`, `Current Period`, or custom range) for `BIWEEKLY` / `SEMI_MONTHLY` / `MONTHLY` shops.
2. **Pre-Lock Readiness Checks (Non-Blocking Warnings vs. Hard Blockers):**
   - **Hard Blocker before Lock:** Any `tech_time_entries` row in `[period_start_at, period_end_at)` with `ended_at IS NULL` (an active open timer/shift punch) — manager gets a 1-click **"Clock Out / Close at Period End"** or **"Inspect Punch"** action.
   - **Soft Review Warnings:** Jobs marked `work_status = 'COMPLETED'` in the period with `flagged_hours = 0` (unflagged work), or `FLAT_RATE_FLAG` entries on ROs not yet `INVOICED`/`CLOSED` (configurable shop policy: `FLAG_ON_COMPLETE` default vs. `REQUIRE_INVOICED`).
3. **Immutable Pay-Run State Machine (`DRAFT -> REVIEWED -> LOCKED -> EXPORTED` + `VOIDED`):**
   - **`DRAFT` / `REVIEWED`:** Live preview computed from `tech_time_entries`, `invoices` (`finalized_at` in period, `status <> 'VOIDED'`), `credit_memos`, and each user's active `staff_pay_plans` row. Manager can enter manual `FLAG_ADJUSTMENT` (comeback/warranty chargebacks with mandatory `override_reason`) or one-off `bonus_cents`/`reimbursement_cents`.
   - **`LOCKED` (Finalized Pay Run):** Inside a single `withTenantTx` transaction:
     1. Snapshots every employee's plan parameters, time totals, itemized job/RO earnings, commission basis, and CA § 226.2 buckets into immutable `payroll_stubs` rows (`trigger`-protected against financial mutation once locked, matching `invoices` in `0002_rls_and_triggers.sql:362`).
     2. Stamps `UPDATE tech_time_entries SET pay_period_id = $1, is_locked_for_payroll = true` for all included entries so a finalized time entry can never be edited or double-paid in an overlapping run.
     3. Future edits to `staff_pay_plans` or `users` rates NEVER alter historical `LOCKED` stubs.
   - **`EXPORTED`:** Records export format (`GUSTO`, `ADP`, `QUICKBOOKS`, `OPENMECHANIC_CSV`), actor, and timestamp in `audit_logs`. If a payroll correction is needed after locking, void the run (`VOIDED` with `void_reason`, releasing `is_locked_for_payroll = false` on `tech_time_entries` unless already paid, or issue an explicit off-cycle adjustment in the next run).

---

## 2. Exact Integer-Cent Formulas for All 6 Pay Plans & Commissions (Zero Float Drift)

### 2.1 Canonical `BigInt` Primitives & Units

All monetary math in `packages/finance/src/payroll.ts` MUST obey Guardrail #1: **zero IEEE-754 floating-point arithmetic (`Number` division/multiplication) for cents, hours, or rates**. Reuse `packages/finance/src/rounding.ts` and `packages/finance/src/line-calc.ts`:

| Quantity | Canonical Representation | Scale / Type | Source / Helper |
| :--- | :--- | :--- | :--- |
| Money | Integer minor units (cents) | `bigint` (`100n = $1.00`) | `BIGINT` in PostgreSQL |
| Hours (billed / flagged / break) | Hundredths of an hour | `bigint` (`150n = 1.50 hrs`) | `hoursToHundredths` (`100n`) |
| Clocked / Break Duration | Whole minutes | `bigint` (`90n = 1.50 hrs`) | `INTEGER` `clocked_minutes` |
| Quantities (parts) | Ten-thousandths (`10^-4`) | `bigint` (`10_000n = 1.0000`) | `qtyToMicro` (`10_000n`) |
| Rates / GP% / Efficiency | Basis points (`10^-4`) | `bigint` (`10_000n = 100.00%`) | `BPS_SCALE` (`10_000n`) |
| Rounding Rule | Half away from zero | `mulDivHalfUp(a, b, denom)` | `packages/finance/src/rounding.ts:17` |

**Minute-to-Hour Conversion Identity:**  
To convert `minutes` directly into **cents** at an hourly rate `rateCents`, always divide by `60n` inside `mulDivHalfUp(minutes, rateCents, 60n)` — NEVER convert minutes to rounded decimal hours first (which introduces double-rounding drift on 10-minute / 20-minute punches). When exporting decimal hours (`0.00`) to CSV, convert `minutes` once at formatting time via `hundredths = mulDivHalfUp(minutes, 100n, 60n)`.

**Canonical Technician Efficiency Formula (Fixing `reports.ts:317`):**
```ts
// Productive clocked minutes exclude unpaid meals and (per shop setting) non-productive breaks
// efficiencyRatio = (flaggedHours) / (productiveClockedMinutes / 60)
//                 = (flaggedHundredths * 60) / (productiveClockedMinutes * 100)
// In basis points (10_000n = 100.00%):
// efficiencyBps = (flaggedHundredths * 60 * 10_000) / (productiveClockedMinutes * 100)
//               = mulDivHalfUp(flaggedHundredths * 60n, 100n, productiveClockedMinutes)
export function calculateEfficiencyBps(
  flaggedHoursHundredths: bigint,
  productiveClockedMinutes: bigint,
): bigint {
  if (productiveClockedMinutes <= 0n || flaggedHoursHundredths <= 0n) return 0n;
  return mulDivHalfUp(flaggedHoursHundredths * 60n, 100n, productiveClockedMinutes);
}
```
*Sanity check:* `1.00` flagged hour (`100n`) in `60n` minutes -> `mulDivHalfUp(6000n, 100n, 60n) = 10_000n` (`100.00%`).

---

### 2.2 Exact Formulas for All 6 Pay Plans (`PayPlanType`)

Let each employee's active `staff_pay_plans` configuration define `pay_plan_type` plus integer-cent / bps parameters. For a given pay period `[period_start_at, period_end_at)`:

- `productiveMinutes` = sum of `clocked_minutes` for `JOB_WORK` + `SHIFT_CLOCK` (excluding `NON_PRODUCTIVE_BREAK`, `REST_BREAK`, `MEAL_BREAK`).
- `nonProductiveMinutes` = sum of `clocked_minutes` for `NON_PRODUCTIVE_BREAK` (wait/meetings/shop tasks).
- `restBreakMinutes` = sum of `clocked_minutes` for `REST_BREAK` (paid statutory rest/recovery periods).
- `paidClockedMinutes` = `productiveMinutes + nonProductiveMinutes + restBreakMinutes` (if `SHIFT_CLOCK` already spans the whole shift minus unpaid meal, deduct `nonProductiveMinutes + restBreakMinutes` when computing productive-only denominators to avoid double-counting!).
- `netFlaggedHoursHundredths` = `sum(FLAT_RATE_FLAG.flagged_hours_hundredths) + sum(signed FLAG_ADJUSTMENT.flagged_hours_hundredths)` (where comebacks/warranty chargebacks carry negative `flagged_hours`, clamped or tracked explicitly as `netFlaggedPayFloor = maxBigInt(0n, ...)`).

#### Plan 1: `FLAT_RATE`
Paid per flagged hour produced (`flat_rate_cents`), plus separate CA § 226.2 rest-break and non-productive compensation where applicable.
```ts
const pieceEarningsCents = mulDivHalfUp(
  maxBigInt(0n, netFlaggedHoursHundredths),
  plan.flatRateCents,
  100n,
);
// Separate CA § 226.2 pay (see Section 3 for average hourly rate rule):
// nonProductivePayCents + restBreakPayCents (0n if shop is non-piece-rate-break jurisdiction & configured off)
const grossEstimatedCents =
  pieceEarningsCents + nonProductivePayCents + restBreakPayCents + adjustmentsCents;
```
*Worked Example:* `44.50` flagged hrs (`4450n`) @ `$38.00/hr` (`3800n`) = `mulDivHalfUp(4450n, 3800n, 100n) = 169_100n` (`$1,691.00`).

#### Plan 2: `HOURLY`
Paid strictly on clocked time (`hourly_base_rate_cents`), including paid `NON_PRODUCTIVE_BREAK` and `REST_BREAK` minutes (and excluding unpaid `MEAL_BREAK`).
```ts
// OpenMechanic splits regular vs shop-configured weekly OT threshold (e.g., 2400n mins = 40.00 hrs)
// for estimation, while always exporting raw minutes to Gusto/ADP/QB for statutory OT calculation.
const regularMinutes = minBigInt(paidClockedMinutes, weeklyRegularThresholdMinutes);
const overtimeMinutes = maxBigInt(0n, paidClockedMinutes - regularMinutes);

const regularPayCents = mulDivHalfUp(regularMinutes, plan.hourlyBaseRateCents, 60n);
// OT multiplier in bps (default 15_000n = 1.50x):
const overtimePayCents = mulDivHalfUp(
  overtimeMinutes * plan.overtimeMultiplierBps,
  plan.hourlyBaseRateCents,
  60n * BPS_SCALE,
);
const grossEstimatedCents = regularPayCents + overtimePayCents + adjustmentsCents;
```
*Worked Example:* `42` hrs `15` mins (`2535n` mins) @ `$28.00/hr` (`2800n`) with `2400n` regular threshold and `1.5x` (`15_000n`):  
`regularPayCents = mulDivHalfUp(2400n, 2800n, 60n) = 112_000n` (`$1,120.00`).  
`overtimePayCents = mulDivHalfUp(135n * 15_000n, 2800n, 60n * 10_000n) = 9_450n` (`$94.50`).  
Total = `$1,214.50`.

#### Plan 3: `FLAT_RATE_WITH_GUARANTEE`
Guarantees a minimum floor per pay period—configured either as **guaranteed hours** (`guarantee_hours_hundredths * guarantee_rate_cents`, where `guarantee_rate_cents` defaults to `hourly_base_rate_cents` or `flat_rate_cents`) or a **fixed dollar floor** (`guarantee_floor_cents`).
```ts
const pieceEarningsCents = mulDivHalfUp(
  maxBigInt(0n, netFlaggedHoursHundredths),
  plan.flatRateCents,
  100n,
);

const guaranteeFloorCents =
  plan.guaranteeFloorCents > 0n
    ? plan.guaranteeFloorCents
    : mulDivHalfUp(plan.guaranteeHoursHundredths, plan.guaranteeRateCents, 100n);

// Note: Only if shop policy includes separate §226.2 buckets, compare piece + separate pay or piece-only per policy
const guaranteeTopUpCents = maxBigInt(0n, guaranteeFloorCents - pieceEarningsCents);
const grossEstimatedCents = pieceEarningsCents + guaranteeTopUpCents + adjustmentsCents;
```
*Invariant:* `guaranteeTopUpCents` is stored as its own explicit line item on the stub so the shop owner immediately sees when a technician fell short of guarantee (e.g., flagged `26.00` hrs @ `$35/hr` = `$910.00` vs `35.00` hr guarantee @ `$32/hr` = `$1,120.00` -> `guaranteeTopUpCents = 21_000n` = `$210.00`).

#### Plan 4: `HOURLY_PLUS_EFFICIENCY_BONUS`
Base hourly pay for clocked hours PLUS a tiered bonus triggered when `efficiencyBps` (or `netFlaggedHoursHundredths`) clears shop thresholds. Supports two standard shop bonus modes (`bonus_mode`):
- **`PER_FLAGGED_HOUR_TIER` (most common):** Bonus cents per flagged hour above threshold (e.g., `+200n` `$2.00/flag hr` at `>= 10_000n` 100% eff; `+400n` `$4.00/flag hr` at `>= 12_000n` 120% eff), applied either to **all** flagged hours (`RETROACTIVE_ALL_HOURS`) or **marginal** hours above the tier's equivalent flagged hours (`MARGINAL_HOURS`).
- **`FLAT_PERIOD_BONUS_TIER`:** Fixed lump-sum bonus (`bonus_cents`, e.g., `$150.00`) upon reaching the highest qualifying `min_efficiency_bps` tier (with optional `min_clocked_minutes` attendance gate so a tech working 2 hours at 150% doesn't trigger a full-week bonus).

```ts
const baseHourlyPayCents =
  mulDivHalfUp(regularMinutes, plan.hourlyBaseRateCents, 60n) + overtimePayCents;

const efficiencyBps = calculateEfficiencyBps(
  maxBigInt(0n, netFlaggedHoursHundredths),
  productiveMinutes, // excludes unpaid meals & non-productive breaks
);

// Select highest qualifying tier where efficiencyBps >= tier.minEfficiencyBps
// AND paidClockedMinutes >= tier.minClockedMinutes
const activeTier = selectHighestEfficiencyTier(plan.efficiencyTiers, efficiencyBps, paidClockedMinutes);

let efficiencyBonusCents = 0n;
if (activeTier) {
  if (activeTier.bonusType === 'FLAT_AMOUNT') {
    efficiencyBonusCents = activeTier.bonusAmountCents;
  } else if (activeTier.bonusType === 'PER_FLAGGED_HOUR_ALL') {
    efficiencyBonusCents = mulDivHalfUp(
      maxBigInt(0n, netFlaggedHoursHundredths),
      activeTier.bonusPerFlaggedHourCents,
      100n,
    );
  } else {
    // PER_FLAGGED_HOUR_EXCESS: only flagged hours above (productiveMinutes * tier.minEfficiencyBps / (60 * 100))
    const thresholdFlaggedHundredths = mulDivHalfUp(
      productiveMinutes * activeTier.minEfficiencyBps,
      1n,
      60n * 100n,
    );
    const excessHundredths = maxBigInt(0n, netFlaggedHoursHundredths - thresholdFlaggedHundredths);
    efficiencyBonusCents = mulDivHalfUp(excessHundredths, activeTier.bonusPerFlaggedHourCents, 100n);
  }
}
const grossEstimatedCents = baseHourlyPayCents + efficiencyBonusCents + adjustmentsCents;
```

#### Plan 5: `SALARY_PLUS_COMMISSION`
Fixed base salary per pay period (`period_salary_cents`, or derived from `annual_salary_cents` divided by cadence periods-per-year `52n | 26n | 24n | 12n` via `mulDivHalfUp(annualSalaryCents, 1n, periodsPerYear)`) PLUS commission from Section 2.3.
```ts
const baseSalaryCents =
  plan.periodSalaryCents > 0n
    ? plan.periodSalaryCents
    : mulDivHalfUp(plan.annualSalaryCents, 1n, periodsPerYearForCadence(cadence));
const commissionCents = calculateCommissionCents(plan.commissionRule, attributionMetrics);
const grossEstimatedCents = baseSalaryCents + commissionCents + adjustmentsCents;
```

#### Plan 6: `COMMISSION_ONLY`
100% commission on attributed sales or gross profit (typical for commissioned advisors, parts specialists, or straight-commission writers), with optional recoverable draw tracking (`draw_cents`):
```ts
const commissionCents = calculateCommissionCents(plan.commissionRule, attributionMetrics);
const drawTopUpCents = maxBigInt(0n, plan.periodDrawCents - commissionCents);
// Note: If recoverable draw is enabled, draw_balance_cents tracks prior draw clawback separately
const grossEstimatedCents = commissionCents + drawTopUpCents + adjustmentsCents;
```

---

### 2.3 Advisor / Manager GP% vs. Labor & Parts Commission Formulas (Zero Float Drift)

Service Advisors (`ro.advisor_user_id`) and Shop Managers (`SHOP_WIDE` scope) earn commissions on **realized, finalized business**, NOT unbilled estimates.

#### Attribution Scope & Timing Rules
1. **Attribution Scope:**
   - `ADVISOR_OWN_ROS`: Matches finalized non-voided `invoices` where `ro.advisor_user_id = user.id`.
   - `SHOP_WIDE`: Matches **all** finalized non-voided `invoices` in `shop_id` (used for `MANAGER` or `PARTS_MANAGER`).
   - `TECH_ASSIGNED_LINES`: Matches lines where `COALESCE(li.tech_user_id, j.tech_user_id) = user.id` (for split-tech diagnostics/inspections/commissions).
2. **Realization Boundary (`invoices.finalized_at`):**
   - Only include `invoices` with `status <> 'VOIDED'` and `finalized_at >= period_start_at AND finalized_at < period_end_at`.
   - Subtract `credit_memos` created in `[period_start_at, period_end_at)` (non-core lines) so a post-invoice refund or discount adjustment claws back unearned commission in the period it occurs.
3. **Strict Exclusions:**
   - **Sales tax (`tax_cents`)** is NEVER commissionable.
   - **Core deposits (`CORE_DEPOSIT` / `core_price_cents`)** are pass-through liabilities and NEVER included in revenue or GP commission bases (matching `reports.ts:120` & `reports.ts:754`).
   - **Declined jobs (`j.approval_status = 'DECLINED'`)** are excluded.

#### Exact Line Cost, Discount Allocation & Basis Calculation
Using `invoices.snapshot_jsonb` (or finalized `line_items` frozen at invoice time):
- **Line Cost (`lineCostCents`):**
  - For `PART`, `SUBLET`, `SHOP_SUPPLY`, `HAZMAT_FEE`, `TIRE_FEE`: `mulDivHalfUp(qtyToMicro(li.qty), unitCostCents, 10_000n)` (identical to `reports.ts:106`).
  - For `REPAIR_LABOR`, `DIAGNOSTIC_LABOR`:
    - If `li.unit_cost_cents > 0`, use `mulDivHalfUp(hoursToHundredths(li.billed_hours), unitCostCents, 100n)` (or `li.unit_cost_cents` if stored per-line);
    - Otherwise, if shop enables **Loaded Tech Labor Cost** on GP commissions, look up the assigned tech's `flat_rate_cents` or `hourly_base_rate_cents` * `flagged_hours` (or configurable `default_labor_cost_bps`), and keep **all-in GP% consistent** with `reports.ts:136-142` (`nonCoreRevenueCents - totalCostCents`).
- **Discount Allocation (`discount_tax_scope`):**
  - Line-level `li.discount_cents` is already subtracted inside `li.line_subtotal_cents` (`line-calc.ts:78, 106`).
  - Job/RO-level `DISCOUNT` lines (`line_type = 'DISCOUNT'`) reduce buckets according to `li.discount_tax_scope` (`0001_initial_schema.sql:556`):
    - `LABOR_ONLY` -> reduces `laborRevenueCents`.
    - `PARTS_ONLY` -> reduces `partsRevenueCents`.
    - `PRO_RATA_BY_SUBTOTAL` -> splits `discountMagnitude` across `partsRevenueCents`, `laborRevenueCents`, and `otherRevenueCents` using `mulDivHalfUp(discountMagnitude, bucketSubtotal, totalNonCorePreDiscount)` with remainder assigned deterministically to the largest bucket so bucket reductions sum **exactly** to `discountMagnitude`!
    - `PRE_TAX_NON_TAXABLE` -> reduces `totalRevenueCents` (and `totalGpCents`), not `parts`/`labor` individually unless specified.

#### 5 Commission Bases (`CommissionBasis`) & GP% Tiered Payout
| `CommissionBasis` | Exact `BigInt` Basis Formula (`basisCents`) | Typical Role |
| :--- | :--- | :--- |
| **`LABOR_REVENUE`** | `netLaborRevenueCents` (`REPAIR_LABOR` + `DIAGNOSTIC_LABOR` - labor discounts - labor credit memos) | Service Advisor / Lead Tech |
| **`PARTS_REVENUE`** | `netPartsRevenueCents` (`PART` - parts discounts - parts credit memos; excludes `CORE_DEPOSIT`) | Parts Manager / Advisor |
| **`TOTAL_REVENUE`** | `netPartsRevenueCents + netLaborRevenueCents + netSubletAndFeesCents - unallocatedDiscountsCents` | Advisor / Manager |
| **`PARTS_GROSS_PROFIT`** | `netPartsRevenueCents - partsCostCents` | Parts Manager |
| **`TOTAL_GROSS_PROFIT`** | `totalRevenueCents - totalCostCents` (`partsCost + laborCost + subletCost`) | Service Advisor / Shop Manager |

**GP% Calculation & Commission Gate (Zero Float Drift):**
```ts
// Identical GP% scale to packages/finance calculatePartsGpBps & reports.ts:136-143
const realizedGpBps =
  totalRevenueCents > 0n
    ? mulDivHalfUp(totalRevenueCents - totalCostCents, BPS_SCALE, totalRevenueCents)
    : 0n;

// Optional minimum GP% gate (e.g., advisor gets 0% or reduced tier if shop/advisor GP% < 52.00% = 5200 bps)
// Optional tiered GP% brackets: e.g., <50% GP -> 2.00% (200 bps), 50-54.99% -> 3.00% (300 bps), >=55% -> 4.00% (400 bps)
const effectiveRateBps = resolveCommissionTierRateBps(rule, realizedGpBps);
const commissionCents = mulDivHalfUp(maxBigInt(0n, basisCents), effectiveRateBps, BPS_SCALE);
```
*Worked Example (Advisor GP% Tiered Commission):*  
Advisor writes `$24,000.00` (`2_400_000n`) in non-core pre-tax invoiced sales with `$10,560.00` (`1_056_000n`) total parts/labor/sublet cost:  
- `totalGpCents = 2_400_000n - 1_056_000n = 1_344_000n` (`$13,440.00`).  
- `realizedGpBps = mulDivHalfUp(1_344_000n, 10_000n, 2_400_000n) = 5_600n` (`56.00%` GP).  
- At tier `>= 55.00% GP -> 4.00% of Total GP` (`400n` bps):  
  `commissionCents = mulDivHalfUp(1_344_000n, 400n, 10_000n) = 53_760n` (`$537.60`). Zero float drift.

---

## 3. CA Labor Code § 226.2 Productive vs. Non-Productive Break Separation & Mandatory Disclaimers

### 3.1 Legal Requirements (*Gonzalez v. Downtown LA Motors* & CA Labor Code § 226.2)

Under **California Labor Code § 226.2** (codifying *Gonzalez v. Downtown LA Motors, LP* and *Bluford v. Safeway*), flat-rate / piece-rate automotive technicians **cannot** have their non-productive shop time or statutory rest/recovery periods absorbed ("averaged") into their flat-rate flag earnings:

1. **Rest and Recovery Periods (`REST_BREAK`):**
   - Must be compensated **separately** from piece-rate/flat-rate earnings at an hourly rate **no less than the higher of**:
     - the employee's average hourly rate for the workweek (`totalPieceAndProductiveWages / totalProductiveHoursWorked`), OR
     - the applicable minimum wage.
2. **Other Non-Productive Time (`NON_PRODUCTIVE_BREAK` / `NON_PRODUCTIVE_TIME`):**
   - Time under employer control when not performing piece-rate repair work (waiting for parts/dispatch, shop meetings, bay cleanup, training, warranty paperwork).
   - Must be compensated **separately** at an hourly rate **no less than the applicable minimum wage** (unless the employee also receives an hourly base rate >= minimum wage for **all** hours worked in addition to piece-rate compensation).
3. **Unpaid Meal Breaks (`MEAL_BREAK`):**
   - Off-duty 30+ minute meal periods are **unpaid** and MUST be excluded from both `productiveMinutes` (denominator of efficiency and regular-rate averages) and `paidClockedMinutes`.
4. **Itemized Wage Statement Disclosures (§ 226.2(a)(2)):**
   - Every piece-rate pay stub / report MUST separately itemize:
     1. Total hours of compensable rest and recovery periods, rate of compensation, and gross wages paid for those periods.
     2. Total hours of other non-productive time, rate of compensation, and gross wages paid for that time.

### 3.2 Schema & Timecard Separation Upgrades (`tech_time_entries`)

Currently `packages/db/migrations/0001_initial_schema.sql:768-770` defines:
```sql
entry_kind IN ('SHIFT_CLOCK', 'JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')
```
And `apps/api/src/routes/bay-timecard.ts:226-235` logs `start_break: true` as `'NON_PRODUCTIVE_BREAK'` (`'Shop break / non-productive wait'`).

To support clean CA § 226.2 reporting without breaking existing data:
1. Extend `tech_time_entries.entry_kind` CHECK constraint to add **`REST_BREAK`** (paid statutory 10-min rest/recovery break) and **`MEAL_BREAK`** (unpaid off-duty meal punch), while preserving `NON_PRODUCTIVE_BREAK` for wait/meetings/cleanup.
2. In `/bay` `BayWorkbench` timer controls, present clear greasy-hand buttons (`>= 48px` height):
   - **Start/Switch Job** (`JOB_WORK` — single-active-job mutex auto-pauses previous `JOB_WORK`, `REST_BREAK`, `NON_PRODUCTIVE_BREAK`, or `MEAL_BREAK`)
   - **Pause — Rest Break (Paid)** (`REST_BREAK`)
   - **Pause — Waiting / Shop Task** (`NON_PRODUCTIVE_BREAK`)
   - **Meal Punch (Unpaid)** (`MEAL_BREAK`)
3. Compute CA § 226.2 **Informational / Export-Ready** break buckets in integer cents when shop `compliance_profile = 'CA_BAR'` (or `ca_226_2_enabled = true`):
   ```ts
   // Average hourly productive rate (cents/hr) = mulDivHalfUp(pieceEarningsCents, 60n, productiveMinutes)
   const avgProductiveHourlyCents =
     productiveMinutes > 0n ? mulDivHalfUp(pieceEarningsCents, 60n, productiveMinutes) : 0n;
   const restBreakRateCents = maxBigInt(avgProductiveHourlyCents, shopMinWageCents);
   const nonProductiveRateCents = maxBigInt(plan.nonProductiveRateCents, shopMinWageCents);

   const restBreakPayCents = mulDivHalfUp(restBreakMinutes, restBreakRateCents, 60n);
   const nonProductivePayCents = mulDivHalfUp(nonProductiveMinutes, nonProductiveRateCents, 60n);
   ```

### 3.3 Mandatory Statutory Disclaimer Requirements (All Surfaces)

Per Guardrail #10 (`docs/plan/01-critic-gate1-audit.md:209`), OpenMechanic MUST never falsely claim to replace a licensed payroll processor for statutory tax withholding, FLSA regular-rate overtime blending, or state wage-order compliance:

1. **Canonical Disclaimer Copy (`PAYROLL_DISCLAIMER`):**
   Preserve and align the existing disclaimer in `apps/api/src/routes/bay-timecard.ts:22-23` and `apps/api/src/routes/reports.ts:14-15`:
   > *"OpenMechanic tracks technician productivity (flagged_hours), productive job time (clocked_minutes), non-productive wait time, and rest breaks separately from customer billed_hours. It does NOT perform statutory tax withholding, FLSA overtime regular-rate blending, or legal wage-statement issuance (e.g., CA Labor Code § 226.2); export these figures to your dedicated payroll provider (Gusto, ADP, or QuickBooks Payroll) before issuing final paychecks."*
2. **Where the Disclaimer MUST Appear:**
   - **API JSON Responses:** `payroll_disclaimer` and `payrollDisclaimer` on `/v1/tech/timecard`, `/v1/reports/payroll`, `/v1/reports/tech-efficiency`, `/v1/payroll/runs/*`, and `/v1/payroll/my-stubs*`.
   - **Counter & Bay UI:** Persistent amber/monitor banner (`data-testid="payroll-226-disclaimer"`) in Counter Payroll Run screen, `/counter/reports`, `/bay` Timecard tab, and Tech **My Pay Stubs** view.
   - **Printable / PDF Stub Footer:** Printed at the bottom of every exported/printed pay stub summary.
   - **CSV Exports Rule (Important Parser Fix):** Do **NOT** put `# ${PAYROLL_DISCLAIMER}` as line 1 of `.csv` files (`reports.ts:460`), because Gusto, ADP, and QuickBooks Payroll CSV uploaders treat line 1 strictly as column headers and reject `#` comment rows! Instead:
     - Keep line 1 of every `.csv` file as exact RFC-4180 column headers.
     - Surface the mandatory disclaimer in the UI download modal/banner before download, in the `X-OpenMechanic-Payroll-Notice` response header (optional metadata), and inside a companion `README-226-2-NOTICE.txt` when exporting a multi-file ZIP bundle.

---

## 4. Gusto / ADP / QuickBooks Payroll CSV Exports & RFC-4180 Formula-Injection Neutralization

### 4.1 Supported Export Presets & Exact Column Structures

All numeric dollar columns format integer cents deterministically using `formatCentsAsDollars(cents: bigint)` (pure string digit splitting on `cents / 100n` and `abs(cents % 100n)` — zero float `/ 100`!), and all hour columns format minutes/hundredths as `0.00` decimal strings.

#### A. OpenMechanic Canonical Payroll CSV (`format=openmechanic`)
Replaces/upgrades `/v1/reports/payroll.csv` (removing the `#` comment line 1 that breaks CSV parsers):
```text
pay_period_start,pay_period_end,employee_id,payroll_external_id,full_name,email,role_code,pay_plan_type,billed_hours,flagged_hours,productive_hours,non_productive_hours,rest_break_hours,unpaid_meal_hours,overtime_hours,efficiency_pct,piece_earnings_dollars,hourly_earnings_dollars,guarantee_topup_dollars,efficiency_bonus_dollars,commission_dollars,non_productive_pay_dollars,rest_break_pay_dollars,gross_estimated_dollars
```

#### B. Gusto Payroll Hours & Earnings Import CSV (`format=gusto`)
Matches Gusto's Payroll Time/Earnings CSV import layout (row 1 headers, 1 row per active employee in the pay run):
```text
first_name,last_name,employee_email,gusto_employee_id,regular_hours,overtime_hours,double_overtime_hours,pto_hours,sick_hours,non_productive_hours,rest_break_hours,flagged_hours,piece_rate_earnings,commission_amount,bonus_amount,reimbursement_amount,notes
```
*Mapping rules:*
- Split `full_name` safely (`first_name`, `last_name` with fallback if single token).
- `gusto_employee_id` maps from `staff_pay_plans.payroll_external_id` (blank if unmapped so bookkeeper can match by `employee_email`).
- For `FLAT_RATE` / `FLAT_RATE_WITH_GUARANTEE`: `piece_rate_earnings` receives `pieceEarningsCents` (plus `guaranteeTopUpCents` or separated into `bonus_amount` per shop preference), `non_productive_hours` + `rest_break_hours` export exact hours (`0.00`) for Gusto's CA § 226.2 piece-rate calculator, and `regular_hours` exports `0.00` (so Gusto does not double-pay hourly + piece-rate!).
- For `HOURLY` / `HOURLY_PLUS_EFFICIENCY_BONUS`: `regular_hours` receives `min(paidClockedMinutes, 2400)` as `0.00`, `overtime_hours` receives `max(0, paidClockedMinutes - 2400)` as `0.00`, and `bonus_amount` receives `efficiencyBonusCents`.

#### C. ADP RUN / Workforce Now Batch Import CSV (`format=adp`)
Matches ADP's standard batch payroll import structure using shop-configured `company_code`, `batch_id`, and employee `file_number` (`payroll_external_id`):
```text
Co Code,Batch ID,File #,Employee Name,Reg Hours,O/T Hours,Hours 3 Code,Hours 3 Amount,Hours 4 Code,Hours 4 Amount,Earnings 3 Code,Earnings 3 Amount,Earnings 4 Code,Earnings 4 Amount
```
*Standard ADP Code Mapping (shop-configurable in `payroll_settings`, with sensible defaults):*
- `Hours 3 Code = 'NPROD'`, `Hours 3 Amount = non_productive_hours`
- `Hours 4 Code = 'REST'`, `Hours 4 Amount = rest_break_hours`
- `Earnings 3 Code = 'FLAT'` (or `'COMM'`), `Earnings 3 Amount = piece_earnings_dollars` (or `commission_dollars`)
- `Earnings 4 Code = 'BON'` (or `'GUAR'`), `Earnings 4 Amount = efficiency_bonus_dollars + guarantee_topup_dollars`

#### D. QuickBooks Payroll Time & Earnings CSV (`format=quickbooks`)
Matches QuickBooks Online Payroll / QuickBooks Desktop Time & Earnings import:
```text
Employee Name,Employee ID,Pay Period Start,Pay Period End,Regular Hours,Overtime Hours,Non-Productive Hours,Rest Break Hours,Flagged Hours,Piece Rate Earnings,Commission,Bonus,Gross Estimated
```

---

### 4.2 RFC-4180 Compliance & Formula-Injection Neutralization

Both `apps/api/src/routes/reports.ts:31-38` and `apps/api/src/routes/invoices-exports.ts:46-52` MUST share a single canonical helper in `packages/contracts` or `apps/api/src/lib/csv.ts`:

1. **OWASP CSV Formula-Injection Neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`):**
   - Neutralize **not only** cells starting directly with `[=+\-@\t\r]`, **but also** cells starting with leading spaces/control chars followed by a formula trigger (e.g., `/^[\x00-\x20]*[=+\-@\t\r]/`, or explicitly checking both `^[=+\-@\t\r]` and leading spaces before `=`, `+`, `-`, `@`, `\t`, `\r`) so Excel/LibreOffice Calc cannot strip leading spaces and evaluate ` =HYPERLINK(...)` or `\t=CMD(...)`.
   - Prefix neutralized values with a single apostrophe `'`.
   - **Safe Negative Number Rule:** Because `payroll` hours and earnings columns (`flagged_hours`, `commission_dollars`, etc.) should be non-negative on exported pay stubs (negative adjustments are itemized as positive deduction/clawback amounts or netted before export), any unexpected negative string starting with `-` is still safely neutralized by `/^[=+\-@\t\r]/` (guaranteeing zero bypass vectors). If a shop explicitly exports signed adjustment columns, either keep them unsigned + `adjustment_direction` (`CREDIT`/`DEBIT`) or verify strict numeric regex `^-?\d+\.\d{2}$` only where required—**defaulting to strict neutralization on all 6 trigger characters (`=`, `+`, `-`, `@`, `\t`, `\r`)** per security requirements.
2. **Strict RFC-4180 Quoting & Line Endings:**
   - Wrap any cell containing `,`, `"`, `\n`, or `\r` in double quotes `"..."`, escaping internal `"` as `""`.
   - Join rows with CRLF **`\r\n`** per RFC-4180 § 2.
   - Set `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="..."` with sanitized filename.
   - Fix `apps/api/src/routes/invoices-exports.ts:46-52` immediately during V1.18 so invoice/accounting CSV exports also neutralize `[=+\-@\t\r]` and quote `\r`.

```ts
export function escapeCsvCellRfc4180(val: unknown): string {
  const raw = val === null || val === undefined ? '' : String(val);
  // Neutralize formula injection triggers (=, +, -, @, \t, \r), including after leading spaces
  const neutralized = /^[ \u00A0]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (
    neutralized.includes(',') ||
    neutralized.includes('"') ||
    neutralized.includes('\n') ||
    neutralized.includes('\r')
  ) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function serializeCsvRfc4180(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [
    headers.map(escapeCsvCellRfc4180).join(','),
    ...rows.map((row) => row.map(escapeCsvCellRfc4180).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
```

---

## 5. Self-Service Tech "My Pay Stubs" Isolation (Zero Coworker Pay or Wholesale Cost Leakage)

### 5.1 Closing Existing Shop-Wide Pay & Cost Leaks

Two verified endpoints currently leak coworker pay rates to non-manager roles:
1. `GET /v1/reports/payroll` & `GET /v1/reports/payroll.csv` (`apps/api/src/routes/reports.ts:346, 451`): currently call only `requireAuth(request, ctx.config)` without `requireRoles`.
2. `GET /v1/team` (`apps/api/src/routes/settings.ts:625`): returns `hourly_base_rate_cents` and `flat_rate_cents` for every user in the shop to any authenticated user (including `TECH`).

**V1.18 Mandatory RBAC & Projection Hardening:**
- Gate `GET /v1/reports/payroll`, `GET /v1/reports/payroll.csv`, and all `/v1/payroll/runs*` endpoints strictly behind `requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER'])`.
- Update `GET /v1/team` so `hourly_base_rate_cents`, `flat_rate_cents`, `pay_plan_type`, and `payroll_external_id` are **omitted (`undefined` / stripped)** unless `session.roleCode` is `'OWNER'`, `'MANAGER'`, or `'BOOKKEEPER'` (or `row.id === session.userId` for their own non-secret plan summary).
- Gate `GET /v1/reports/tech-efficiency` so `TECH` either gets `403 FORBIDDEN` or receives **only** their own row (`WHERE tech_user_id = session.userId`) with zero coworker metrics.

### 5.2 Database & RLS Isolation Architecture (`payroll_runs`, `payroll_stubs`, `staff_pay_plans`)

Follow the exact dual-key RLS pattern verified in `packages/db/migrations/0017_user_role_onboarding.sql:76-104` and `packages/db/src/client.ts:40-41` (`app.current_shop_id` + `app.current_user_id`):

1. **Tenant + Actor RLS on Self-Service Tables:**
   - Create `staff_pay_plans` (1 active plan per `(shop_id, user_id)` plus effective-dated history), `payroll_runs` (shop pay periods & status), and `payroll_stubs` (immutable snapshot rows per `(payroll_run_id, user_id)`).
   - Enable **`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`** on all three tables for `om_app`, and `REVOKE ALL FROM PUBLIC, om_portal`.
   - Policy design for `payroll_stubs`:
     - **Option A (Strictest Defense-in-Depth — Recommended):** Set transaction-local `app.current_role_code` inside `withTenantTx` (passed from verified `AuthSession.roleCode`, never from request headers!) alongside `app.current_shop_id` and `app.current_user_id`. Then PostgreSQL itself enforces:
       ```sql
       CREATE POLICY payroll_stubs_tenant_actor_isolation ON public.payroll_stubs
         FOR SELECT TO om_app
         USING (
           shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
           AND (
             pg_catalog.current_setting('app.current_role_code', true) IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
             OR user_id = NULLIF(pg_catalog.current_setting('app.current_user_id', true), '')::uuid
           )
         );
       CREATE POLICY payroll_stubs_admin_write ON public.payroll_stubs
         FOR ALL TO om_app
         USING (
           shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
           AND pg_catalog.current_setting('app.current_role_code', true) IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
         )
         WITH CHECK (
           shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
           AND pg_catalog.current_setting('app.current_role_code', true) IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
         );
       ```
     - Even if an application route handler forgets a `WHERE user_id = $1` clause, PostgreSQL RLS guarantees a `TECH` or `SERVICE_ADVISOR` session receives **0 rows** for any coworker's `payroll_stubs` or `staff_pay_plans`.
2. **Immutability Trigger on Locked Stubs:**
   - Mirror `prevent_finalized_invoice_mutation` (`0002_rls_and_triggers.sql:362`): once `payroll_runs.status IN ('LOCKED', 'EXPORTED')`, a `BEFORE UPDATE OR DELETE` trigger on `payroll_stubs` blocks any mutation of earnings, rates, hours, or `stub_snapshot_jsonb` (`REVOKE DELETE ON payroll_stubs FROM om_app`).

### 5.3 Zero Wholesale Cost & Coworker Leakage DTO (`TechMyPayStubDTO`)

When a technician opens **My Pay Stubs** on `/bay` (new tab/drawer in `BayWorkbench` or `/bay/pay-stubs`) via `GET /v1/payroll/my-stubs` and `GET /v1/payroll/my-stubs/:stubId`:

| Field Category | Explicitly ALLOWED in `TechMyPayStubDTO` | Strictly FORBIDDEN (Never Query/Serialize) |
| :--- | :--- | :--- |
| **Period & Status** | `stub_id`, `pay_run_id`, `cadence`, `period_start_date`, `period_end_date`, `run_status` (`PREVIEW` / `LOCKED` / `EXPORTED`), `payroll_disclaimer` | Other employees' IDs, names, or shop-wide payroll totals |
| **Own Plan & Rates** | Own `pay_plan_type`, own `flat_rate_cents` / `hourly_base_rate_cents` / guarantee / bonus tier summary | Any coworker's `flat_rate_cents`, `hourly_base_rate_cents`, salary, or commission tier |
| **Hours & § 226.2 Buckets** | `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, `unpaid_meal_minutes`, `efficiency_bps` | Customer `billed_hours` if shop hides billed-vs-flagged spread (configurable; default show own `flagged_hours` + own `clocked_minutes`), other techs' hours |
| **Earnings Breakdown** | `piece_earnings_cents`, `hourly_earnings_cents`, `guarantee_topup_cents`, `efficiency_bonus_cents`, `non_productive_pay_cents`, `rest_break_pay_cents`, `adjustments_cents`, `gross_estimated_cents` | Shop gross profit, advisor GP%, shop labor rate (`labor_rate_cents`) |
| **Job Breakdown Lines** | `{ ro_number, vehicle_label, job_title, completed_at, flagged_hours, line_earnings_cents, override_reason }` | **`unit_cost_cents`**, **`core_cost_cents`**, **`unit_price_cents`**, **`parts_gp_bps`**, **`total_gp_bps`**, **`vendor_id`**, **`customer_phone` / `email`**, **`line_subtotal_cents`** |

*Note on `SERVICE_ADVISOR` / `PARTS_MANAGER` My Pay Stubs:* Advisors and Parts Managers accessing `/v1/payroll/my-stubs` may see their own attributed `RO #`, `finalized_at`, `commission_basis_cents`, `realized_gp_bps` (for their own GP-based commission plan only), and `commission_cents`, but still NEVER see any coworker's stub, pay rate, or salary.

---

## 6. Recommended V1.18 Implementation Boundaries (For `@v118-architect`)

1. **`packages/contracts/src/payroll.ts`:** Zod schemas & enums for `PayrollCadenceValues` (`WEEKLY`, `BIWEEKLY`, `SEMI_MONTHLY`, `MONTHLY`), `PayPlanTypeValues` (all 6 plans), `CommissionBasisValues` (`LABOR_REVENUE`, `PARTS_REVENUE`, `TOTAL_REVENUE`, `PARTS_GROSS_PROFIT`, `TOTAL_GROSS_PROFIT`), `PayrollExportFormatValues` (`OPENMECHANIC_CSV`, `GUSTO`, `ADP`, `QUICKBOOKS`), and strict `TechMyPayStubDTO` / `PayrollRunResponseDTO`.
2. **`packages/finance/src/payroll.ts` + `payroll.property.test.ts`:** Pure `BigInt` calculators (`calculateEfficiencyBps`, `calculatePayStub`, `calculateCommissionCents`, `allocateDiscountToBuckets`, `formatCentsAsDollars`) with 10,000+ fast-check property runs verifying zero float drift, non-negative bounds, and exact sum invariants.
3. **`packages/db/migrations/0018_payroll_plans_and_stubs.sql`:** `payroll_settings`, `staff_pay_plans`, `payroll_runs`, `payroll_stubs`, `tech_time_entries` `entry_kind` expansion (`REST_BREAK`, `MEAL_BREAK`), FK `tech_time_entries.pay_period_id -> payroll_runs(id)`, `ENABLE + FORCE ROW LEVEL SECURITY` with dual `shop_id` + `user_id`/`role_code` policies, and locked-stub immutability triggers.
4. **`apps/api/src/routes/payroll.ts` + `apps/api/src/lib/csv.ts`:** 1-click run preview/lock/void, Gusto/ADP/QB/Canonical RFC-4180 CSV exports with formula-injection neutralization, `/v1/payroll/my-stubs*` isolation, and closing the `reports.ts:346` / `settings.ts:625` / `invoices-exports.ts:46` gaps.
5. **UI Surfaces (`apps/web`):** Counter Payroll tab/page with 1-click **"Run This Week"** / **"Run Last Week"**, 6-plan staff config drawer, CA § 226.2 disclaimer banner, and Bay **"My Pay Stubs"** tab (`>= 48px` touch targets, `tabular-nums`, `daylight`/`underlift` tokens, zero wholesale cost or coworker data).
