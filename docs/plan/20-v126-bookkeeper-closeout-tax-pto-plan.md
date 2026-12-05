# OpenMechanic V1.26 (`v0.26.0` / `Z71`) Architectural & UX Specification: Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon–Fri ADP/PTO Workbench

> **Owner:** V1.26 Architect (`@v126-architect`)  
> **Target Release:** OpenMechanic V1.26 (`v0.26.0` — UI Milestone `Z71`)  
> **Primary Research Source:** [23-bookkeeper-closeout-cdtfa-pto.md](file:///Users/zacharyzell/OpenMechanic/docs/research/23-bookkeeper-closeout-cdtfa-pto.md)  
> **Key Baseline References:**
> - [0018_payroll_engine.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0018_payroll_engine.sql), [0025_v125_ux_hardening.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0025_v125_ux_hardening.sql), [schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), [v118.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v118.ts), [v125.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v125.ts), [payroll.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/payroll.ts), [tax.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/tax.ts), [rounding.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/rounding.ts)
> - [reports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/reports.ts), [invoices-exports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/invoices-exports.ts), [payroll.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/payroll.ts), [bay-timecard.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/bay-timecard.ts)
> - [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [reports/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/reports/page.tsx), [payroll/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/payroll/page.tsx), [BayWorkbench.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/BayWorkbench.tsx), [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts)

---

## 1. Executive Summary & Architectural Goals

OpenMechanic V1.26 (`v0.26.0` / `Z71`) delivers the end-to-end daily, monthly, and weekly workflows a California auto repair bookkeeper runs without spreadsheets or manual re-keying:

1. **Daily Closeout, Bank Deposit Matching & QuickBooks Desktop `.iif` (`DEPOSIT`):**
   - Pairs every closed/invoiced RO for a shop-timezone calendar day with its settled payments grouped by real bank-statement deposit batches (**Credit Card Batch** lump sum, **Checks**, **Cash**), while excluding **On Account / Fleet A/R** invoices from cash deposits.
   - Surfaces per-RO out-of-balance alerts, QuickBooks Desktop GL splits (`Parts`, `Parts COGS` reference, `Labor`, `Sublet`, `Shop Supplies`, `Hazmat`, `Sales Tax`, `Discount`), visual audit verification (`AUDITED`), and `Flag for Owner` escalation notes.
   - Exports a strictly zero-sum balanced QuickBooks Desktop `TRNSTYPE=DEPOSIT` `.iif` (`TRNS + sum(SPL) === 0.00` verified in `BigInt`), a clean flat batch CSV, and a **1-page printable QBD `Make Deposits` entry sheet**.
2. **California CDTFA-401-A & Publication 25 Monthly Sales Tax Workbench:**
   - Upgrades `GET /v1/reports/sales-tax` from coarse `invoices` subtotals to line-level truth (`line_items` + `customers.tax_exempt` / `tax_exempt_cert_no`), mapping cleanly to **CDTFA-401-A** (`Line 1`, `Section A Lines 4, 6, 10, 11`, `Line 12`, `Lines 13–19`).
   - Enforces the exact auto repair category rules: **Parts (Taxable)**, **Combined Non-Taxable Labor (`REPAIR_LABOR + DIAGNOSTIC_LABOR` merged into 1 bucket)**, **Shop Supplies**, **Hazmat / Environmental**, **Sublet (`Taxable` vs `Non-Taxable`)**, **Sales to Resellers** (with Resale Cert #), and **explicitly zero standalone Core, Tire/Battery, or Fleet columns**.
   - Exports a **flat 1-row-per-RO CSV** and a **1-page printable CDTFA-401-A summary**.
3. **Weekly Mon–Fri Payroll, Hire-Date Vacation Milestones, CA SB 616 Jan-1 40h Sick Reset, Digital PTO Requests & ADP/QBD Outputs:**
   - Establishes a **Mon–Fri workweek -> following Friday payday** calendar model (`payday_offset_days = 7`, `prep_cutoff_day = 1` Monday) with an inline **Mon–Fri Weekly Timecard Grid** where bookkeepers fix missed punches before payroll runs.
   - Separates **CA SB 616 Paid Sick Leave** (`40.00h` = `2,400` min Jan 1 upfront front-load, `sick_allow_rollover = false` so unused sick balances expire on Jan 1 before the fresh `40h` grant) from **Vested Vacation** (`hire_date` anniversary tiers e.g. `0y -> 0h`, `1y -> 40h`, `3y -> 80h`, `5y -> 120h`, always carries over, week-52 drift-free `BigInt` accrual).
   - Adds technician **`Time Off`** request submission on `/bay`, bookkeeper **PTO Requests Inbox** & **Milestone Editor** on `/counter/payroll`, **ADP RUN CSV** with `SICK`/`VAC` hours codes, and a balanced **QuickBooks Desktop Payroll Journal** card & `.iif`.

---

## 2. Non-Negotiable Hard Invariants & Ownership Boundaries

### 2.1 Hard Invariants (Zero-Regression Guarantees)

1. **`seedTwoShops()` Untouched (`0` diff lines):** `seedTwoShops()` in [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST remain at **0 diff lines**. All V1.26 fixtures live in a new idempotent `seedV126BookkeeperDemo(poolOrClient, seed?)` function appended after `seedV125UxDemo` and called at the end of the Shop A demo extras wrapper (`seed.ts:3135`) + exported from `@openmechanic/db`.
   - **Backward-Compatibility Fixture Rules for `seedV126BookkeeperDemo`:**
     - **Do NOT** alter `Elena Vance` (`RETAIL`, `Due on Receipt`, overdue balance checked by [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts#L558-L583)), `RO #1001`, `RO #1102`, `Petaluma Branch`, or existing core-return / SMS-inbox counts.
     - **Do NOT** insert any unclosed (`ended_at IS NULL`) `SHIFT_CLOCK` or break row for `tech@shopa.local` (`Casey Chen`)—[stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts#L766-L770) expects `bay-shift-clock-in-btn` to be available or cleanly toggleable. Seed completed (`ended_at IS NOT NULL`) Mon–Thu shift entries on a previous week or closed shift blocks instead.
     - **Do NOT** seed an `APPROVED` or `LOCKED` `payroll_periods` row for `THIS_WEEK`—[stage20-v118.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage20-v118.spec.ts) runs `POST /v1/payroll/periods` with `{ preset: 'THIS_WEEK' }` and expects a mutable `DRAFT` (or new `201`). Seed V1.26's finalized demo payroll period on `LAST_WEEK` (or prior week).
     - **Maintain `BOOKKEEPER` RBAC Parity for [stage20-v118.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage20-v118.spec.ts#L757-L787):** `stage20-v118.spec.ts` asserts `BOOKKEEPER` gets `403` on `POST /v1/payroll/periods` and sees `0` `payroll-run-this-week-btn`, `payroll-approve-btn`, `payroll-lock-btn`, `payroll-void-btn` buttons. Keep `OWNER | MANAGER` exclusive on period `POST /periods`, `/approve`, `/lock`, `/void`, `/lines/:lineId`, `/pay-plans` `PUT`, and `/payroll/settings` `PUT`; grant `BOOKKEEPER` (alongside `OWNER | MANAGER`) full access to V1.26 Closeout (`/v1/closeout/**`), Timecard Grid (`GET /v1/payroll/timecard-grid`, `PATCH/POST /v1/payroll/time-entries`), PTO Profiles/Reset/Accrual/Inbox (`/v1/payroll/pto/**`), ADP CSV, QBD Journal, and CDTFA Sales Tax!
2. **`packages/contracts/src/enums.ts` Untouched (`0` diff lines):** Zero edits to `enums.ts`. All V1.26 schemas/enums live in `packages/contracts/src/v126.ts` and are re-exported from [index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts).
3. **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero case-insensitive matches of the prohibited legacy demo brand name (`DEBRAND_CLEAN` check) anywhere in `apps/web/src`, `apps/api/src`, `README.md`, or `docs/` (`0` matches in this plan and all V1.26 files). Zero hardcoded secret/password literals in source.
4. **Pure `BigInt` Integer Cents & `shops.timezone` Calendar Math:** Zero IEEE-754 floating-point math for money, tax rates, or PTO minute conversions. All daily closeout dates, CDTFA filing month bounds, and Mon–Fri payroll windows evaluate in `shops.timezone` (`AT TIME ZONE`).
5. **Next.js Client Bundler Rule:** Client components (`'use client'`) MUST only use **`import type`** from `@openmechanic/contracts` and import runtime helpers from [display-labels.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/display-labels.ts), [payroll-format.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/payroll-format.ts), and [api-client.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/api-client.ts).
6. **`CounterShell` `Simple` Mode (`1280×800` Fold) Decision:**
   - [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts#L514-L520) enforces `topLinkCount <= 10` (`nav > div:first-child a`) and `scrollHeight <= clientHeight + 2` at `1280×800`.
   - Currently `primaryLinks` in [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx#L455-L527) has **9** items (`Cars in Shop`, `Appointments`, `Customers & Fleet`, `Parts & Cores`, `SMS Inbox`, `Payroll`, `Money & Reports`, `Multi-Location`, `Shop Settings`).
   - **Decision:** Add **`Daily Closeout`** (`/counter/closeout`, `data-testid="nav-closeout"`, `Landmark` or `ClipboardCheck` icon, visible when `role_code !== 'TECH'`) as the **10th** item in `primaryLinks` (right before `Money & Reports`), and tighten `primaryLinks` vertical density slightly (`min-h-[36px]`, `gap-2` on `<nav>`).
   - **Height Proof at `1280×800`:** `800px` viewport − `52px` logo header − `61px` `+ Check In Car` CTA = `687px` available `<nav>` height. `10 × 36px` links (`360px`) + `9 × 2px` gaps (`18px`) + `More Shop Tools` (`40px`) + `Switch To` footer (`98px`) + `nav` padding/gaps (`32px`) = **`548px` <= `687px`** (`139px` headroom, `scrollHeight === clientHeight`, `topLinkCount === 10 <= 10`).
   - Also place a prominent **"Daily Closeout & Deposits →"** quick button inside `/counter/reports` (`Money & Reports`) and `/counter` (`Cars in Shop`) for discoverability.
   - `CounterShell.tsx:436-443` already blocks `TECH` from any `/counter/*` route outside its 5-route allowlist, so `/counter/closeout` automatically displays `data-testid="counter-tech-forbidden"` for `TECH`.

### 2.2 Strictly Disjoint Stage Ownership Boundaries

| Stage / Agent | Exclusive File Ownership | Forbidden Paths |
| :--- | :--- | :--- |
| **Stage 2A: `db-v12-builder`** | `packages/db/**` (`migrations/0026_bookkeeper_closeout_tax_and_pto.sql`, `schema.ts`, `seed.ts`), `packages/contracts/**` (`src/v126.ts`, `src/index.ts`), `packages/finance/**` (`src/v126.ts`, `src/index.ts`, `src/payroll.ts`, `src/tax.ts`) | `apps/api/**`, `apps/web/**`, `tests/e2e/**` |
| **Stage 2B: `api-builder`** | `apps/api/**` (`src/server.ts`, `src/routes/closeout.ts`, `src/routes/reports.ts`, `src/routes/payroll.ts`, `src/routes/bay-timecard.ts`) | `packages/**`, `apps/web/**`, `tests/e2e/**` |
| **Stage 2B: `counter-ui-builder`** | `apps/web/src/components/counter/**`, `apps/web/src/components/payroll/**`, `apps/web/src/components/ui/**`, `apps/web/src/lib/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/page.tsx` | `apps/api/**`, `packages/**`, `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**` |
| **Stage 2B: `bay-portal-ui-builder`** | `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**` | `apps/api/**`, `packages/**`, `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/lib/**`, `apps/web/src/components/ui/**` |
| **Stage 3: `qa-v126-verifier`** | `tests/e2e/stage28-v126.spec.ts`, `tests/rls/**` (V1.26 RLS isolation specs), `docs/screenshots/Z71-*.png` | Production code unless bugfix reassigned to Stage 2A/2B |

> **Stage 2B Coordination Rule:** `counter-ui-builder` owns `apps/web/src/lib/api-client.ts`, `apps/web/src/lib/display-labels.ts`, and `apps/web/src/components/ui/**`. To let `bay-portal-ui-builder` integrate `/v1/tech/pto` cleanly without cross-editing `lib/`, `bay-portal-ui-builder` calls `apiFetch` (already exported from `@/lib/api-client`) with `import type` shapes from `@openmechanic/contracts` directly inside `apps/web/src/components/bay/BayTimeOffModal.tsx` and `BayMyStubsModal.tsx`!

---

## 3. Stage 2A Plan (`db-v12-builder`: `packages/db`, `packages/contracts`, `packages/finance`)

### 3.1 Migration: `packages/db/migrations/0026_bookkeeper_closeout_tax_and_pto.sql`

All new tables MUST use `UUID PRIMARY KEY DEFAULT uuid_generate_v7()`, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, the `22P02`-safe UUID-regex `CASE` guard policy on `om_app`, and `REVOKE ALL ... FROM PUBLIC, om_portal`.

#### A. Daily Closeout & QuickBooks Desktop Deposit Tables

1. **`public.shop_closeout_settings`**
   - `shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE`
   - `bank_account_name TEXT NOT NULL DEFAULT 'Checking'`
   - `undeposited_funds_account TEXT NOT NULL DEFAULT 'Undeposited Funds'`
   - `cc_clearing_account TEXT NOT NULL DEFAULT 'Merchant Card Batch'`
   - `parts_sales_account TEXT NOT NULL DEFAULT 'Parts Sales'`
   - `parts_cogs_account TEXT NOT NULL DEFAULT 'Cost of Goods Sold:Parts'`
   - `inventory_asset_account TEXT NOT NULL DEFAULT 'Inventory Asset'`
   - `labor_sales_account TEXT NOT NULL DEFAULT 'Labor Income'`
   - `sublet_sales_account TEXT NOT NULL DEFAULT 'Sublet Labor Income'`
   - `shop_supplies_account TEXT NOT NULL DEFAULT 'Shop Supplies'`
   - `hazmat_fees_account TEXT NOT NULL DEFAULT 'Hazmat Fees'`
   - `sales_tax_payable_account TEXT NOT NULL DEFAULT 'Sales Tax Payable'`
   - `discounts_given_account TEXT NOT NULL DEFAULT 'Discounts Given'`
   - `include_cogs_journal_in_iif BOOLEAN NOT NULL DEFAULT false`
   - `cdtfa_sellers_permit_no TEXT`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

2. **`public.daily_closeout_batches`**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
   - `batch_date DATE NOT NULL`
   - `status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'AUDITED', 'CLOSED'))`
   - `cc_batch_cents BIGINT NOT NULL DEFAULT 0 CHECK (cc_batch_cents >= 0)`
   - `checks_total_cents BIGINT NOT NULL DEFAULT 0 CHECK (checks_total_cents >= 0)`
   - `cash_total_cents BIGINT NOT NULL DEFAULT 0 CHECK (cash_total_cents >= 0)`
   - `on_account_ar_cents BIGINT NOT NULL DEFAULT 0 CHECK (on_account_ar_cents >= 0)`
   - `total_invoiced_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_invoiced_cents >= 0)`
   - `total_tax_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_tax_cents >= 0)`
   - `total_cogs_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_cogs_cents >= 0)`
   - `mismatch_count INTEGER NOT NULL DEFAULT 0 CHECK (mismatch_count >= 0)`
   - `flagged_ro_count INTEGER NOT NULL DEFAULT 0 CHECK (flagged_ro_count >= 0)`
   - `bookkeeper_notes TEXT`
   - `closed_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT`
   - `closed_at TIMESTAMPTZ`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `UNIQUE (shop_id, batch_date)`
   - Indexes: `(shop_id, batch_date DESC)`, `(shop_id, status, batch_date DESC)`.

3. **`public.ro_bookkeeper_audits`**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
   - `repair_order_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE CASCADE`
   - `batch_id UUID REFERENCES public.daily_closeout_batches(id) ON DELETE SET NULL`
   - `batch_date DATE NOT NULL`
   - `audit_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (audit_status IN ('PENDING', 'AUDITED', 'FLAGGED_FOR_OWNER'))`
   - `owner_flag_note TEXT`
   - `owner_flag_resolved_at TIMESTAMPTZ`
   - `owner_flag_resolved_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT`
   - `owner_resolution_note TEXT`
   - `audited_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT`
   - `audited_at TIMESTAMPTZ`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `UNIQUE (shop_id, repair_order_id)`
   - `CHECK (audit_status <> 'FLAGGED_FOR_OWNER' OR NULLIF(btrim(COALESCE(owner_flag_note, '')), '') IS NOT NULL)`
   - Indexes: `(shop_id, batch_date DESC, audit_status)` and partial index `(shop_id, updated_at DESC) WHERE audit_status = 'FLAGGED_FOR_OWNER' AND owner_flag_resolved_at IS NULL`.

#### B. Mon–Fri Workweek, Hire Dates, Vacation Milestones, Jan-1 40h Sick Reset & PTO Tables

4. **Extend `public.shop_payroll_settings` (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`):**
   - `workweek_days_jsonb JSONB NOT NULL DEFAULT '[1,2,3,4,5]'::jsonb CHECK (jsonb_typeof(workweek_days_jsonb) = 'array')`
   - `payday_offset_days SMALLINT NOT NULL DEFAULT 7 CHECK (payday_offset_days >= 0 AND payday_offset_days <= 31)` (Following Friday = `+7` days after Friday period end, i.e., `Mon + 11d`)
   - `prep_cutoff_day SMALLINT NOT NULL DEFAULT 1 CHECK (prep_cutoff_day BETWEEN 0 AND 6)` (`1` = Monday prep cutoff)
   - `sick_frontload_minutes INTEGER NOT NULL DEFAULT 2400 CHECK (sick_frontload_minutes >= 0 AND sick_frontload_minutes <= 12000)` (`2400` = `40.00h`)
   - `sick_reset_month SMALLINT NOT NULL DEFAULT 1 CHECK (sick_reset_month BETWEEN 1 AND 12)`
   - `sick_reset_day SMALLINT NOT NULL DEFAULT 1 CHECK (sick_reset_day BETWEEN 1 AND 31)`
   - `sick_allow_rollover BOOLEAN NOT NULL DEFAULT false`
   - `sick_waiting_period_days SMALLINT NOT NULL DEFAULT 90 CHECK (sick_waiting_period_days >= 0 AND sick_waiting_period_days <= 365)`
   - `vacation_milestones_jsonb JSONB NOT NULL DEFAULT '[{"min_years":0,"annual_hours":0},{"min_years":1,"annual_hours":40},{"min_years":3,"annual_hours":80},{"min_years":5,"annual_hours":120}]'::jsonb CHECK (jsonb_typeof(vacation_milestones_jsonb) = 'array')`
   - `vacation_cap_multiplier_bps INTEGER CHECK (vacation_cap_multiplier_bps IS NULL OR (vacation_cap_multiplier_bps >= 10000 AND vacation_cap_multiplier_bps <= 50000))`
   - `adp_sick_code TEXT NOT NULL DEFAULT 'SICK'`
   - `adp_vacation_code TEXT NOT NULL DEFAULT 'VAC'`

5. **`public.employee_pto_profiles`**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
   - `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`
   - `hire_date DATE NOT NULL`
   - `sick_granted_year INTEGER CHECK (sick_granted_year IS NULL OR (sick_granted_year >= 2000 AND sick_granted_year <= 2100))`
   - `sick_balance_minutes INTEGER NOT NULL DEFAULT 0 CHECK (sick_balance_minutes >= 0)`
   - `vacation_balance_minutes INTEGER NOT NULL DEFAULT 0 CHECK (vacation_balance_minutes >= 0)`
   - `vacation_accrued_year INTEGER`
   - `vacation_accrued_ytd_minutes INTEGER NOT NULL DEFAULT 0 CHECK (vacation_accrued_ytd_minutes >= 0)`
   - `last_accrued_through DATE`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `UNIQUE (shop_id, user_id)`

6. **`public.pto_requests`**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
   - `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`
   - `pto_type TEXT NOT NULL CHECK (pto_type IN ('SICK', 'VACATION'))`
   - `request_date DATE NOT NULL`
   - `hours_requested_hundredths INTEGER NOT NULL CHECK (hours_requested_hundredths > 0 AND hours_requested_hundredths <= 4000)`
   - `minutes_requested INTEGER NOT NULL CHECK (minutes_requested > 0)`
   - `reason TEXT NOT NULL CHECK (char_length(btrim(reason)) > 0)`
   - `status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'DENIED', 'APPLIED'))`
   - `reviewed_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT`
   - `reviewed_at TIMESTAMPTZ`
   - `review_note TEXT`
   - `applied_payroll_period_id UUID REFERENCES public.payroll_periods(id) ON DELETE SET NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Indexes: `(shop_id, status, request_date DESC)`, `(shop_id, user_id, request_date DESC)`.
   - **Trigger `trg_pto_requests_lifecycle`:**
     - Prevents `DELETE` when `status IN ('APPROVED', 'APPLIED')`.
     - Enforces transitions: `PENDING -> APPROVED | DENIED`, `APPROVED -> APPLIED` (requires `applied_payroll_period_id IS NOT NULL`), and atomic `APPLIED -> APPROVED` ONLY when the previously referenced `payroll_periods` row is `VOIDED` (`applied_payroll_period_id` becomes `NULL`).

7. **`public.pto_ledger_entries` (Append-Only Audit Trail)**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`
   - `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`
   - `pto_type TEXT NOT NULL CHECK (pto_type IN ('SICK', 'VACATION'))`
   - `entry_kind TEXT NOT NULL CHECK (entry_kind IN ('JAN1_SICK_RESET_EXPIRE', 'JAN1_SICK_GRANT', 'VACATION_ACCRUAL', 'REQUEST_USAGE_DEBIT', 'MANUAL_ADJUSTMENT'))`
   - `delta_minutes INTEGER NOT NULL`
   - `balance_after_minutes INTEGER NOT NULL CHECK (balance_after_minutes >= 0)`
   - `effective_date DATE NOT NULL`
   - `reference_key TEXT NOT NULL`
   - `pto_request_id UUID REFERENCES public.pto_requests(id) ON DELETE RESTRICT`
   - `payroll_period_id UUID REFERENCES public.payroll_periods(id) ON DELETE SET NULL`
   - `note TEXT`
   - `created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `UNIQUE (shop_id, reference_key)`
   - **Trigger `trg_pto_ledger_append_only`:** `BEFORE UPDATE OR DELETE` raises exception (append-only).

8. **Extend `public.payroll_period_lines`:**
   - `sick_hours_used NUMERIC(8,2) NOT NULL DEFAULT 0.00`
   - `vacation_hours_used NUMERIC(8,2) NOT NULL DEFAULT 0.00`
   - `sick_pay_cents BIGINT NOT NULL DEFAULT 0 CHECK (sick_pay_cents >= 0)`
   - `vacation_pay_cents BIGINT NOT NULL DEFAULT 0 CHECK (vacation_pay_cents >= 0)`

9. **RLS & Least-Privilege Grants:**
   - Enable + Force RLS on all 6 new tables (`shop_closeout_settings`, `daily_closeout_batches`, `ro_bookkeeper_audits`, `employee_pto_profiles`, `pto_requests`, `pto_ledger_entries`) with the exact `22P02`-safe regex `CASE` guard:
     ```sql
     shop_id = (
       CASE
         WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
         ELSE NULL::uuid
       END
     )
     ```
   - `REVOKE ALL ON ... FROM PUBLIC, om_portal;`
   - `GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_closeout_settings, public.daily_closeout_batches, public.ro_bookkeeper_audits, public.employee_pto_profiles, public.pto_requests TO om_app;`
   - `GRANT SELECT, INSERT ON public.pto_ledger_entries TO om_app;`

### 3.2 Drizzle Schema & Idempotent Seed (`packages/db/src/schema.ts`, `packages/db/src/seed.ts`)

- **`packages/db/src/schema.ts`:** Add Drizzle table definitions matching `0026_bookkeeper_closeout_tax_and_pto.sql` (`shopCloseoutSettings`, `dailyCloseoutBatches`, `roBookkeeperAudits`, `employeePtoProfiles`, `ptoRequests`, `ptoLedgerEntries`, plus additive columns on `shopPayrollSettings` and `payrollPeriodLines`).
- **`packages/db/src/seed.ts` (`seedTwoShops()` = 0 diff lines!):**
  Add `export async function seedV126BookkeeperDemo(poolOrClient, seed?)` (invoked idempotently at the end of the Shop A demo extras seed):
  1. Seed Shop A `shop_closeout_settings` (`Checking`, `Merchant Card Batch`, QBD GL account mappings, `cdtfa_sellers_permit_no = 'SR-EA-102-994812'`).
  2. Seed Shop A `BOOKKEEPER` user (`bookkeeper@shopa.local`, `Sandra Morales`) via `ON CONFLICT` / email check so she is ready for RBAC & login testing.
  3. Seed **Shop A Daily Closeout & CA CDTFA Sales Tax invoices** in the current shop-timezone day (`todayLocal`) with deterministic ROs (`#1120`, `#1121`, `#1122`, `#1123`) that cover every required category:
     - **RO #1120 (Paid via Credit Card — `CARD`):** Parts (`$420.00`, COGS `$210.00`), Repair Labor (`$370.00`), Diagnostic Labor (`$185.00`), Shop Supplies (`$25.00`, non-taxable), CA Sales Tax (`9.25%` on parts = `$38.85`), Total `$1,038.85` -> **Settled `CARD` `$1,038.85`** (`last4: '4242'`).
     - **RO #1121 (Paid via Check — `CHECK`, with Discount + Taxable Sublet):** Parts (`$160.00`, COGS `$80.00`), Sublet Taxable (`$150.00`, `is_taxable = true`), Sublet Non-Taxable (`$120.00`, `is_taxable = false`), Hazmat (`$18.00`, `is_taxable = false`), Discount (`$20.00` `PARTS_ONLY`), CA Tax (`$26.83`), Total `$454.83` -> **Settled `CHECK` `$454.83`** (`auth_code: 'CHK-4412'`).
     - **RO #1122 (Paid via Cash — `CASH`, deliberately out-of-balance by `$5.00` for bookkeeper audit QA!):** Parts (`$100.00`, COGS `$50.00`), Repair Labor (`$185.00`), CA Tax (`$9.25`), Total `$294.25` -> **Settled `CASH` `$289.25`** (`$5.00` short mismatch!).
     - **RO #1123 (Reseller w/ CA Resale Cert # + Fleet On Account — `FLEET_ON_ACCOUNT`):** Customer `Bay Auto Body` (`tax_exempt = true`, `tax_exempt_cert_no = 'SR-CH-230-88412'`), Parts (`$640.00`, COGS `$340.00`), Labor (`$185.00`), Tax `$0.00`, Total `$825.00` -> **On Account / Fleet (`OPEN` / `FLEET_AR`)** (excluded from cash Bank Deposit!).
  4. Seed `employee_pto_profiles` for `Casey Chen` (`tech@shopa.local`, `hire_date` = 3 years + 2 months ago -> `80h/yr` vacation tier, `sick_balance_minutes = 2400` (`40.00h`), `vacation_balance_minutes = 3840` (`64.00h`)), `Alex Rivera` (`advisor@shopa.local`, `hire_date` = 5 years + 4 months ago -> `120h/yr`), and `Sandra Morales` (`bookkeeper@shopa.local`, `hire_date` = 1 year + 6 months ago -> `40h/yr`).
  5. Seed 1 `PENDING` PTO request for `Casey Chen` (`VACATION`, `4.00h` / `400` hundredths, `"Family dentist appointment"`) and completed Mon–Thu `SHIFT_CLOCK` entries from **last week** (never an open shift today!) plus 1 `DRAFT` or `APPROVED` payroll period for **last week** (`LAST_WEEK`, Mon–Fri) — leaving `THIS_WEEK` unfinalized so `stage20-v118` continues passing cleanly.

### 3.3 Shared Contracts (`packages/contracts/src/v126.ts` + `index.ts`)

Create `packages/contracts/src/v126.ts` (and `export * from './v126.js'` in `index.ts`; **0 edits to `enums.ts`**):
- `DailyCloseoutStatusValues = ['OPEN', 'AUDITED', 'CLOSED'] as const`
- `RoAuditStatusValues = ['PENDING', 'AUDITED', 'FLAGGED_FOR_OWNER'] as const`
- `PtoTypeValues = ['SICK', 'VACATION'] as const`
- `PtoRequestStatusValues = ['PENDING', 'APPROVED', 'DENIED', 'APPLIED'] as const`
- `ShopCloseoutSettingsSchema`, `UpdateShopCloseoutSettingsBodySchema`
- `CloseoutRoEntryDtoSchema`, `DailyCloseoutBatchDtoSchema`, `DailyCloseoutResponseSchema`, `AuditRoCloseoutBodySchema`, `CloseDailyBatchBodySchema`
- `Cdtfa401ASummaryDtoSchema`, `SalesTaxRoFlatRowDtoSchema`, `EnhancedSalesTaxReportResponseSchema`
- `VacationMilestoneTierSchema` (`min_years`, `annual_hours`)
- `ShopPayrollV126SettingsSchema`, `UpdateShopPayrollV126SettingsBodySchema`
- `EmployeePtoProfileDtoSchema`, `UpsertEmployeePtoProfilesBodySchema`
- `PtoRequestDtoSchema`, `CreatePtoRequestBodySchema`, `DecisionPtoRequestBodySchema`, `PtoLedgerEntryDtoSchema`, `TechPtoSummaryResponseSchema`
- `TimecardGridDayCellSchema`, `TimecardGridEmployeeRowSchema`, `WeeklyTimecardGridResponseSchema`, `BookkeeperPatchTimeEntryBodySchema`, `BookkeeperCreateTimeEntryBodySchema`
- `QbdPayrollJournalLineSchema`, `QbdPayrollJournalResponseSchema`

### 3.4 Pure Finance Engine (`packages/finance/src/v126.ts`, `tax.ts`, `payroll.ts`, `index.ts`)

1. **CA CDTFA-401-A Classifier (`classifyCaCdtfaInvoiceLines` & `buildCdtfa401ASummary`):**
   - Pure `BigInt` integer cents, zero float math.
   - Maps `PART` -> `partsTaxableCents` (or `salesToResellersCents` if `customerTaxExempt && taxExemptCertNo`), `REPAIR_LABOR + DIAGNOSTIC_LABOR` -> **single combined** `laborNonTaxableCents`, `SHOP_SUPPLY` -> `shopSuppliesTaxableCents` / `shopSuppliesNonTaxableCents`, `HAZMAT_FEE` + `TIRE_FEE` -> `hazmatTaxableCents` / `hazmatNonTaxableCents`, `SUBLET` -> `subletTaxableCents` / `subletNonTaxableCents` (driven by line-level `isTaxableOverride ?? profile.subletTaxable`).
   - Pro-rates `DISCOUNT` lines via `mulDivHalfUp` matching [tax.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/tax.ts).
   - Computes CDTFA-401-A `Line 1` through `Line 19` (`State 6.00%`, `County 0.25%`, `Local 1.00%`, `District = max(0, combinedRatePpm - 72_500)`, `Line 18 Excess Tax = max(0n, collectedTax - line17)`).
2. **QuickBooks Desktop Balanced `DEPOSIT` IIF Builder (`buildQbdDepositIif`):**
   - Enforces `TRNS + sum(SPL) === 0n` in `BigInt` cents per transaction block; throws `FinanceMathError` if unbalanced.
   - Emits 1 lump-sum `TRNSTYPE=DEPOSIT` block for `Credit Card Batch`, 1 for `Checks`, and 1 for `Cash` (never `On Account / Fleet`).
   - Handles partial / split-tender payments across batches by proportionally splitting the RO's GL buckets via `mulDivHalfUp` with exact-cent residual adjustment on the largest positive revenue line so every `TRNS` block sums to `0n`!
   - When `includeCogsJournalInIif` is false (default), records `Parts COGS` in the `MEMO` (`RO #1120 Parts (COGS: $210.00)`); when true, emits a zero-net balanced pair (`+Parts COGS` / `-Inventory Asset`) so bank deposit cash total is never altered.
3. **Tenure Vacation Milestones, Jan-1 Sick Reset & Mon–Fri Payday Math (`packages/finance/src/v126.ts` & `payroll.ts`):**
   - `computeMonFriWeekAndPayday(anchorYmd, paydayOffsetDays = 7)`: computes Monday `periodStart`, Friday `periodEnd` (`Mon + 4d`), following Friday `paydayDate` (`Fri + paydayOffsetDays`), and `prepCutoffDate` (`Mon` after `periodEnd`).
   - `resolveVacationMilestoneTier(hireDateYmd, asOfYmd, milestones)`: computes completed whole years (handling Feb 29 leap hires) and picks highest matching `min_years`.
   - `computeWeeklyVacationAccrualMinutes({ annualHours, weeksCompletedInYear, alreadyAccruedYtdMinutes, currentBalanceMinutes, capMultiplierBps })`: uses `mulDivHalfUp(annualMinutes, BigInt(weeksCompletedInYear), 52n) - alreadyAccruedYtdMinutes` so week 52 lands on **exact `2400` / `4800` / `7200` minutes** with zero drift!
   - Extend `calculateEmployeePayrollLine` (in [payroll.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/payroll.ts)) with optional `sickMinutesUsed?: bigint`, `vacationMinutesUsed?: bigint`, `ptoHourlyRateCents?: bigint`: computes `sickPayCents = mulDivHalfUp(sickMinutesUsed, ptoHourlyRateCents, 60n)` and `vacationPayCents = mulDivHalfUp(vacationMinutesUsed, ptoHourlyRateCents, 60n)` (using base hourly rate or flat-rate fallback / minimum wage floor) and adds them to `grossPayCents` without inflating `overtimeMinutes` (PTO hours are non-worked paid time per FLSA / CA Labor Code!).

---

## 4. Stage 2B Plan — Backend API (`api-builder`: `apps/api/**`)

All edits strictly inside `apps/api/**`. Register `registerCloseoutRoutes(app, ctx)` in [server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts).

### 4.1 Daily Closeout & QBD Deposit Routes (`apps/api/src/routes/closeout.ts`)

- **Strict RBAC:** Every `/v1/closeout*` route calls `requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER'])` -> **`TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER` receive `403`**. (`resolve_flag: true` requires `['OWNER', 'MANAGER']`.)
- **`GET /v1/closeout?date=YYYY-MM-DD` (optional `&from=YYYY-MM-DD&to=YYYY-MM-DD` catch-up mode):**
  - Resolves `batchDate` in `shops.timezone` (`AT TIME ZONE`).
  - Queries finalized non-voided `invoices` whose `finalized_at` falls on `batchDate` in `shops.timezone` **OR** `payments` (`status = 'SETTLED'`) whose `settled_at` falls on `batchDate` in `shops.timezone`, joining `repair_orders`, `customers`, `line_items`, and `ro_bookkeeper_audits`.
  - Computes per-RO GL splits (`parts_cents`, `parts_cogs_cents`, `labor_cents`, `sublet_cents`, `shop_supplies_cents`, `hazmat_cents`, `tax_cents`, `discount_cents`), payment splits (`cc_cents`, `check_cents`, `cash_cents`, `on_account_ar_cents`), and `is_out_of_balance` / `mismatch_cents` (`paid_total_cents - grand_total_cents` when not `FLEET_ON_ACCOUNT` / `OPEN` AR).
  - If `from` & `to` are supplied, also returns `catchup_days[]` summarizing unclosed days in the range (`date`, `status`, `ro_count`, `deposit_total_cents`, `mismatch_count`, `flagged_count`).
- **`POST /v1/closeout/ro/:roId/audit`:** Validates `AuditRoCloseoutBodySchema`, upserts `ro_bookkeeper_audits` (`PENDING` | `AUDITED` | `FLAGGED_FOR_OWNER` with required `owner_flag_note`), supports `resolve_flag: true` (`OWNER | MANAGER` only -> sets `owner_flag_resolved_at = now()`, `owner_resolution_note`), updates parent `daily_closeout_batches` counts, and writes `audit_logs`.
- **`POST /v1/closeout/:date/close`:** Recomputes day totals inside `runTenantTx`, blocks with `422 CLOSEOUT_OPEN_FLAGS` if unresolved `FLAGGED_FOR_OWNER` ROs exist (unless `acknowledge_flags: true` with note), sets `daily_closeout_batches.status = 'CLOSED'`, `closed_by_user_id`, `closed_at = now()`, and writes `audit_logs`.
- **`GET /v1/closeout/settings` & `PUT /v1/closeout/settings`:** Reads/upserts `shop_closeout_settings` GL account names and `cdtfa_sellers_permit_no`.
- **`GET /v1/closeout/:date/deposit.iif`:** Generates balanced QuickBooks Desktop `TRNSTYPE=DEPOSIT` `.iif` (`Content-Type: text/plain; charset=utf-8`, `\r\n` CRLF, `MM/DD/YYYY` in `shops.timezone`) via `buildQbdDepositIif`.
- **`GET /v1/closeout/:date/deposit.csv`:** Flat RFC-4180 CSV (`\r\n`, `escapeCsvCellRfc4180`) listing each deposit batch and per-RO GL breakdown.

### 4.2 Enhanced CA CDTFA-401-A Monthly Sales Tax (`apps/api/src/routes/reports.ts`)

- Add `requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER', 'SERVICE_ADVISOR'])` on `GET /v1/reports/sales-tax` (**strictly `403` for `TECH`!**).
- Support `?month=YYYY-MM` (evaluating `[YYYY-MM-01 00:00:00, next month 00:00:00)` in `shops.timezone`) in addition to `?from=&to=`.
- Load finalized non-voided `invoices` + their non-declined `line_items` + `customers.tax_exempt` / `tax_exempt_cert_no` + `shop_closeout_settings.cdtfa_sellers_permit_no`, and run `classifyCaCdtfaInvoiceLines` + `buildCdtfa401ASummary` from `@openmechanic/finance`.
- Return both backward-compatible top-level keys (`taxable_sales_cents`, `exempt_sales_cents`, `non_taxable_labor_cents`, `collected_tax_cents`, `breakdown`, `summary`, `periods`, `invoices`) AND V1.26 keys (`cdtfa_401a`, `category_totals`, `resellers`, `sellers_permit_no`).
- **`?format=csv`:** Emit RFC-4180 CRLF `\r\n` flat **1-row-per-RO** CSV via `serializeCsvRfc4180`:
  `Period,RO #,Invoice #,Finalized Date,Customer Name,Resale Cert #,Parts (Taxable),Labor (Repair+Diag Non-Taxable),Shop Supplies,Hazmat / Env Fees,Sublet (Taxable),Sublet (Non-Taxable),Sales to Resellers,Discounts,Net Taxable Sales,Tax Collected,Invoice Gross Total`
  (Zero separate Core, Tire/Battery, or Fleet columns!)

### 4.3 Mon–Fri Timecard Grid, PTO Engine, ADP CSV & QBD Journal (`apps/api/src/routes/payroll.ts` & `bay-timecard.ts`)

- **In `apps/api/src/routes/payroll.ts`:**
  1. Extend `GET/PUT /v1/payroll/settings` to read/write the new V1.26 columns (`workweek_days_jsonb`, `payday_offset_days`, `prep_cutoff_day`, `sick_frontload_minutes`, `sick_reset_month`, `sick_reset_day`, `sick_allow_rollover`, `sick_waiting_period_days`, `vacation_milestones_jsonb`, `vacation_cap_multiplier_bps`, `adp_sick_code`, `adp_vacation_code`). Keep `PUT /v1/payroll/settings` `OWNER | MANAGER` only (`stage20-v118` parity).
  2. **`GET /v1/payroll/timecard-grid?week=YYYY-MM-DD`:** (`OWNER | MANAGER | BOOKKEEPER`) returns Mon–Fri (plus optional Sat/Sun badge if punches exist) day-by-day shift/break/flag summary per active shop employee, highlighting open/missed punches and approved PTO on each day, plus `payday_date` and `prep_cutoff_date`.
  3. **`PATCH /v1/payroll/time-entries/:entryId` & `POST /v1/payroll/time-entries`:** (`OWNER | MANAGER | BOOKKEEPER`) allows bookkeepers to fix missed clock-outs (`started_at`, `ended_at`, `clocked_minutes`, `override_reason`) or add a missed Mon–Fri punch (`SHIFT_CLOCK | REST_BREAK | MEAL_BREAK`), returning `409 PAYROLL_ENTRY_LOCKED` if `is_locked_for_payroll = true`.
  4. **`GET /v1/payroll/pto/profiles` & `PUT /v1/payroll/pto/profiles`:** (`OWNER | MANAGER | BOOKKEEPER`) returns/updates `hire_date`, current `sick_balance_minutes`, `vacation_balance_minutes`, computed tenure years & milestone annual entitlement, and manual balance adjustments logged to `pto_ledger_entries`.
  5. **`POST /v1/payroll/pto/run-jan1-sick-reset`:** (`OWNER | MANAGER | BOOKKEEPER`) takes `{ year?: number }`, skips users already granted for `year` (`sick_granted_year === year`), expires unused prior-year sick balance (`sick_allow_rollover = false` -> `JAN1_SICK_RESET_EXPIRE`), grants `sick_frontload_minutes` (`2400` = `40h` -> `JAN1_SICK_GRANT`), and updates `employee_pto_profiles`.
  6. **`POST /v1/payroll/pto/accrue-vacation`:** (`OWNER | MANAGER | BOOKKEEPER`) takes `{ as_of_date?: 'YYYY-MM-DD' }`, computes drift-free weekly accrual per employee via `@openmechanic/finance` using `reference_key = vac-accrual:${userId}:${weekEnd}`, writes `VACATION_ACCRUAL` to `pto_ledger_entries`, and updates `vacation_balance_minutes` + `last_accrued_through`.
  7. **`GET /v1/payroll/pto/requests` & `POST /v1/payroll/pto/requests/:id/decision`:** (`OWNER | MANAGER | BOOKKEEPER`) lists shop PTO requests; decision `{ decision: 'APPROVE' | 'DENY', review_note?: string }` atomically checks `PENDING` status, verifies balance (and 90-day waiting rule warning/block if `pto_type === 'SICK'`), debits `employee_pto_profiles`, and appends `REQUEST_USAGE_DEBIT` to `pto_ledger_entries`.
  8. **Integrate Approved PTO into `computeAndPopulateDraftLines` & `lockPeriod` / `voidPeriod`:**
     - Pull `APPROVED` (and `APPLIED` for this period) `pto_requests` within `[period_start, period_end]`, include `sick_hours_used`, `vacation_hours_used`, `sick_pay_cents`, `vacation_pay_cents` in `payroll_period_lines` & `gross_pay_cents`.
     - On `POST /v1/payroll/periods/:id/lock`, transition matching `APPROVED` `pto_requests` to `APPLIED` with `applied_payroll_period_id = id`. On `/void`, atomically revert `APPLIED` -> `APPROVED` with `applied_payroll_period_id = NULL`.
  9. **ADP RUN CSV (`GET /v1/payroll/periods/:id/adp.csv` & `formatPayrollPeriodCsv('adp', ...)`):** (`OWNER | MANAGER | BOOKKEEPER`) emits Row 1 headers (`Co Code,Batch ID,File #,Employee Name,Reg Hours,O/T Hours,Hours 3 Code,Hours 3 Amount,Hours 4 Code,Hours 4 Amount,Hours 5 Code,Hours 5 Amount,Hours 6 Code,Hours 6 Amount,Earnings 3 Code,Earnings 3 Amount,Earnings 4 Code,Earnings 4 Amount`) with `SICK` (`Hours 3`), `VAC` (`Hours 4`), `NPROD` (`Hours 5`), `REST` (`Hours 6`), `FLAT`/`COMM` (`Earnings 3`), `BON`/`GUAR` (`Earnings 4`) in RFC-4180 CRLF.
  10. **`GET /v1/payroll/periods/:id/qbd-journal` (plus `?format=iif`):** (`OWNER | MANAGER | BOOKKEEPER`) returns balanced QuickBooks Desktop Payroll Journal lines (`Wages Expense - Technicians`, `Wages Expense - Advisors & Counter`, `PTO & Paid Sick Leave Expense`, `Payroll Clearing / Wages Payable`) where `total_debits_cents === total_credits_cents` in `BigInt`.
- **In `apps/api/src/routes/bay-timecard.ts`:**
  - **`GET /v1/tech/pto`:** Any authenticated employee (`TECH`+) fetches only their own `employee_pto_profiles`, `pto_requests`, `pto_ledger_entries`, current tenure tier, and 90-day sick eligibility date.
  - **`POST /v1/tech/pto` (and alias `POST /v1/tech/pto/requests`):** Submits `{ pto_type: 'SICK' | 'VACATION', request_date: 'YYYY-MM-DD', hours_requested: number, reason: string }` (`201 Created`). Validates balance availability against pending + available balance.

---

## 5. Stage 2B Plan — Counter & Bay Web UI

### 5.1 Counter & Bookkeeper UI (`counter-ui-builder`)

Exclusive paths: `apps/web/src/components/counter/**`, `apps/web/src/components/payroll/**`, `apps/web/src/components/ui/**`, `apps/web/src/lib/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/page.tsx`.

1. **`apps/web/src/lib/api-client.ts` & `display-labels.ts`:**
   - Add `closeoutApi` (`getDay`, `auditRo`, `closeDay`, `getSettings`, `updateSettings`, `getDepositIifUrl`, `getDepositCsvUrl`).
   - Extend `payrollApi` (`getTimecardGrid`, `patchTimeEntry`, `createTimeEntry`, `getPtoProfiles`, `updatePtoProfiles`, `runJan1SickReset`, `accrueVacation`, `listPtoRequests`, `decidePtoRequest`, `getAdpCsvUrl`, `getQbdJournal`, `getQbdJournalIifUrl`).
   - Add plain-English labels (`AUDIT_STATUS_LABELS`, `PTO_TYPE_LABELS`, `PTO_STATUS_LABELS`) to `display-labels.ts`.
2. **`CounterShell.tsx`:**
   - Add `Daily Closeout` (`/counter/closeout`, `data-testid="nav-closeout"`) as the 10th link in `primaryLinks` (`topLinkCount <= 10`, `scrollHeight <= clientHeight + 2` at `1280×800`).
   - Add `sectionLabel` `'Daily Closeout & Bank Deposits'` for `/counter/closeout`.
3. **`/counter/closeout` (`apps/web/src/app/(counter)/counter/closeout/page.tsx` + `components/counter/closeout/`):**
   - **Header & Catch-Up Strip:** Date selector (`YYYY-MM-DD`), status pill (`OPEN | AUDITED | CLOSED`), unclosed-days catch-up pills, `QBD GL Accounts` settings modal button, `Download QBD Deposit (.iif)`, `Download Batch CSV`, `Print Make Deposits Sheet`, and `Close Day` CTA.
   - **Bank Deposit Summary Row:** 4 crisp KPI cards (`Credit Card Batch`, `Checks`, `Cash`, `On Account / Fleet A/R [Excluded]`) + `Parts COGS Reference` + `Out-of-Balance Alerts`.
   - **Daily RO Audit & GL Split Table:** Each row displays `RO #` (linked to `/counter/ro/[id]`), Customer, Tender Badge(s), Invoice Total, Amount Paid, Mismatch Badge (`-$5.00` amber/red), GL columns (`Parts / COGS`, `Labor`, `Sublet`, `Supplies`, `Hazmat`, `Tax`, `Discount`), Audit Status (`Pending`, `Audited`, `Flagged for Owner`), and `Verify OK` + `Flag for Owner` (modal for `owner_flag_note`) + `Resolve Flag` (`OWNER`/`MANAGER`) buttons.
   - **1-Page Printable `Make Deposits` Sheet (`print:block` / Preview Toggle):** Renders QBD's exact 5 columns (`Received From / RO #`, `From Account`, `Memo`, `Chk No. / Method`, `Amount`) grouped by `Credit Card Batch` and `Checks & Cash`, with the `On Account / Fleet A/R` & `Total Daily Parts COGS` footer.
4. **`/counter/reports` (`apps/web/src/app/(counter)/counter/reports/page.tsx`):**
   - Add top-level **`Daily Closeout & Deposits →`** link (`data-testid="reports-open-closeout-link"`).
   - Upgrade `z40-sales-tax` into a full **CA CDTFA-401-A Monthly Sales Tax Workbench** (`data-testid="z71-cdtfa-sales-tax"`):
     - Month picker (`YYYY-MM` + existing `Last 30/90/365d` compatibility).
     - Category Breakdown Table (`Parts (Taxable)`, `Labor (Repair + Diagnostic Combined, Non-Taxable)`, `Shop Supplies`, `Hazmat / Env Fees`, `Sublet (Taxable)`, `Sublet (Non-Taxable)`, `Sales to Resellers`, `Discounts`) — **zero Core, Tire/Battery, or Fleet columns**.
     - CDTFA-401-A Worksheet Card (`Line 1` -> `Section A Lines 4, 6, 10, 11` -> `Line 12` -> `Lines 13–19`) + Reseller Certificate Audit Schedule.
     - `Export Flat 1-Row-per-RO CSV` (`export-sales-tax-csv-btn`) & `Print 1-Page CDTFA Summary` (`window.print()`).
5. **`/counter/payroll` (`apps/web/src/app/(counter)/counter/payroll/page.tsx` + `components/counter/payroll/`):**
   - Header badge: `Mon–Fri Workweek · Payday: Following Fri (YYYY-MM-DD)`.
   - Preserve all existing `stage20-v118` testIds and `BOOKKEEPER` RBAC rules (`payroll-run-this-week-btn`, `payroll-approve-btn`, `payroll-lock-btn`, `payroll-void-btn` remain `OWNER | MANAGER` only).
   - Add 2 new tabs alongside `Pay Periods & Review`, `Employee Pay Plans`, `My Pay Stubs`:
     - **`Mon–Fri Timecard Grid` (`payroll-timecard-grid-tab`):** Weekly employee × Mon–Fri table (`Clocked`, `Breaks`, `Flagged`, `PTO`, `Status`) with click-to-edit inline punch modal (`PATCH /v1/payroll/time-entries/:id` / `POST /v1/payroll/time-entries`).
     - **`PTO & Milestones` (`payroll-pto-tab`):**
       - **PTO Requests Inbox:** Pending & historical requests with `Approve` / `Deny` buttons.
       - **Hire Dates & Balances Table:** Edit `hire_date`, view tenure tier (`0y -> 0h`, `1y -> 40h`, `3y -> 80h`, `5y -> 120h`), view Sick (`40.00h` Jan-1 front-load, `No carryover`) & Vacation (`Carries over`) balances.
       - **Milestone Tier Editor** & one-click **`Run Jan 1 40h Sick Reset`** + **`Accrue Weekly Vacation`** actions.
   - Inside `Pay Periods & Review`, add **`ADP RUN CSV (w/ Sick & Vac)`** button (`payroll-export-adp-v126-btn`) and the **QuickBooks Desktop Payroll Journal Entry** card (`z71-qbd-payroll-journal`) with balanced Debits/Credits and `.iif` download.

### 5.2 Bay Workbench UI (`bay-portal-ui-builder`)

Exclusive paths: `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**`.

1. **`BayWorkbench.tsx`:**
   - Add **`Time Off`** button (`data-testid="bay-time-off-btn"`, `min-h-[44px] sm:min-h-[48px]`) right next to `My Pay Stubs` in the toolbar.
2. **`apps/web/src/components/bay/BayTimeOffModal.tsx` (New):**
   - `ModalSheet` (`size="lg"`, `testId="z71-bay-time-off-modal"`), fetching `/v1/tech/pto` via `apiFetch`.
   - Top balance cards: **CA Paid Sick Leave** (`XX.XXh` available, `"40h Jan 1 grant · Does not roll over"`), **Earned Vacation** (`XX.XXh` available, `"Carries over · Tier: X yrs -> Yh/yr"`).
   - **Request Time Off** form (`SICK | VACATION` segmented buttons `min-h-[48px]`, `request_date` `text-base` `>= 16px` input, `hours_requested` input, `reason` input, `Submit Request` button `min-h-[48px]`).
   - **My Requests** list showing status (`Pending`, `Approved`, `Denied`, `Applied to Payroll`) and bookkeeper review note.
3. **`BayMyStubsModal.tsx`:**
   - Surface current `Sick` & `Vacation` balances alongside `This Week's Pending Hours & Est. Pay` (CA Labor Code § 246(i) visibility).

---

## 6. Stage 3 Verification Plan (`qa-v126-verifier`)

### 6.1 Suite & Screenshot Artifacts

- **Test File:** `tests/e2e/stage28-v126.spec.ts` (plus RLS isolation test in `tests/rls/` for all 6 new tables under `om_app` & `om_portal`).
- **8 Required Close-Up Screenshots (`Z71-*.png`)** saved to both `docs/screenshots/` and the active brain screenshots folder:
  1. `Z71-closeout-workbench-1440.png` — `/counter/closeout` daily RO audit table, Bank Deposit batches & GL splits.
  2. `Z71-closeout-flag-print-sheet.png` — `/counter/closeout` `Make Deposits` 5-column printable entry sheet & Flag for Owner state.
  3. `Z71-reports-cdtfa-sales-tax-1440.png` — `/counter/reports` CA CDTFA-401-A Monthly Sales Tax breakdown & Line 1–19 worksheet.
  4. `Z71-payroll-mon-fri-timecard-grid.png` — `/counter/payroll` Mon–Fri Weekly Timecard Grid & inline punch editor.
  5. `Z71-payroll-pto-inbox-milestones.png` — `/counter/payroll` PTO Inbox, Hire-Date Milestone Tiers & Jan-1 Sick Reset controls.
  6. `Z71-payroll-qbd-journal-adp.png` — `/counter/payroll` Pay Period with ADP RUN CSV & QuickBooks Desktop Payroll Journal card.
  7. `Z71-bay-time-off-modal-390.png` — `/bay` `Time Off` modal at `390×844` showing Sick/Vacation balances & submitted request.
  8. `Z71-closeout-mobile-390.png` — `/counter/closeout` at `390×844` verifying zero horizontal overflow.

### 6.2 Mandatory E2E & Compliance Assertions

1. **Zero Regressions:**
   - `CounterShell` `Simple` mode at `1280×800`: `topLinkCount <= 10`, `scrollHeight <= clientHeight + 2`.
   - `TECH` receives `403` on `/v1/closeout*`, `/v1/reports/sales-tax`, `/v1/payroll/pto/profiles`, `/v1/payroll/pto/requests`, `/v1/payroll/timecard-grid`, and sees `counter-tech-forbidden` on `/counter/closeout`.
2. **Financial & Regulatory Verification:**
   - `.iif` `DEPOSIT` export parsed line-by-line: every `TRNS` block satisfies `TRNS + sum(SPL) === 0` in integer cents, excludes `On Account / Fleet`, and formats `DATE` as `MM/DD/YYYY` in `America/Los_Angeles`.
   - CDTFA CSV parsed: exactly `1` row per finalized invoice/RO, combines Repair + Diagnostic Labor into 1 column, separates Shop Supplies, Hazmat, Sublet (Taxable/Non-Taxable), Sales to Resellers + Resale Cert #, and contains **zero** Core, Tire/Battery, or Fleet columns.
   - Jan-1 40h Sick Reset expires unused prior-year sick balance (`sick_allow_rollover = false`) and resets to `2,400` mins (`40.00h`), while Vacation balance carries over and accrues to exact milestone totals without 52-week drift.
   - ADP RUN CSV starts on Row 1 with headers, uses `\r\n`, and exports approved `SICK` (`Hours 3`) and `VAC` (`Hours 4`) hours; QBD Payroll Journal debits === credits.
3. **Accessibility, Viewport & Brand Gate:**
   - Light (`daylight`) + Dark (`underlift`) `@axe-core/playwright` (`0` violations) on `/counter/closeout`, `/counter/reports`, `/counter/payroll`, `/bay`.
   - `0px` horizontal overflow at `1440×900`, `720×1024`, `390×844`, and `344×740`.
   - `>= 44×44px` tap targets on `/bay`, `>= 12px` text floor, `>= 16px` mobile inputs, `DEBRAND_CLEAN` (`0` legacy demo brand matches in `apps/web/src`, `apps/api/src`, `README.md`, `docs/`), and `stage20-v118.spec.ts` + `stage27-v125.spec.ts` remain green.
