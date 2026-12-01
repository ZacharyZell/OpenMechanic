# OpenMechanic V1.18 Architecture & Implementation Plan: Weekly-First Payroll, Pay Plans & Flat-Rate Commissions (`v0.18.0`)

> **Owner:** V1.18 Architect (`@v118-architect`)  
> **Target Release:** OpenMechanic V1.18 (`v0.18.0`)  
> **Stage:** V1.18 Stage 1 Architecture & Implementation Plan (Gate 1 Target)  
> **Research Input:** [docs/research/15-payroll-flat-rate-and-commissions.md](file:///Users/zacharyzell/OpenMechanic/docs/research/15-payroll-flat-rate-and-commissions.md)  
> **Reference Codebase Inspected:** [packages/db/migrations/0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql), [packages/db/migrations/0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql), [packages/db/migrations/0017_user_role_onboarding.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0017_user_role_onboarding.sql), [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts), [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), [packages/finance/src/rounding.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/rounding.ts), [packages/finance/src/matrices.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/matrices.ts), [packages/finance/tests/finance.property.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/tests/finance.property.test.ts), [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), [packages/contracts/src/v117.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v117.ts), [apps/api/src/routes/bay-timecard.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/bay-timecard.ts), [apps/api/src/routes/reports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/reports.ts), [apps/api/src/routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [apps/api/src/routes/invoices-exports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/invoices-exports.ts), [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts), [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [apps/web/src/app/(counter)/counter/reports/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/reports/page.tsx), [apps/web/src/components/bay/BayWorkbench.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/BayWorkbench.tsx), [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [tests/rls/explain-latency.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/explain-latency.test.ts).

---

## 1. Executive Summary & V1.18 Scope Boundaries

OpenMechanic V1.18 (`v0.18.0`) delivers a **Weekly-First Payroll, Pay Plans & Flat-Rate Commission Engine** designed for independent auto repair shops with strict integer-cent determinism, multi-tenant + per-user PostgreSQL RLS isolation, California Labor Code § 226.2 break separation, and RFC-4180 Gusto/ADP/QuickBooks payroll CSV exports:

1. **PostgreSQL Payroll Schema, Locking & Dual-Key RLS (`0018_payroll_engine.sql` + `packages/db/src/schema.ts`):**
   - Adds `shop_payroll_settings` (`cadence` default `'WEEKLY'`, `week_start_day` default `1` Mon–Sun, DST-safe `shops.timezone` boundaries, OT & CA § 226.2 configuration), `employee_pay_plans` (all 6 pay plans + efficiency/GP% commission tiers), `payroll_periods` (partial unique `(shop_id, period_start, period_end) WHERE status <> 'VOIDED'`), and `payroll_period_lines` (`UNIQUE (shop_id, payroll_period_id, user_id)`).
   - Adds `idx_tech_time_entries_shop_pay_period`, links `tech_time_entries.pay_period_id -> payroll_periods(id)`, expands `entry_kind` with `'REST_BREAK'` and `'MEAL_BREAK'`, and enforces `BEFORE UPDATE OR DELETE` immutability triggers on locked `tech_time_entries` (`is_locked_for_payroll = true`) and `LOCKED`/`VOIDED` `payroll_period_lines` while supporting clean atomic `void -> unlock` inside a single transaction.
   - Enables `ENABLE + FORCE ROW LEVEL SECURITY` for `om_app`, `REVOKE ALL FROM PUBLIC, om_portal`, and leaves `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) **100% untouched**.
2. **Pure `BigInt` Payroll Finance Engine (`packages/finance/src/payroll.ts`):**
   - Implements zero-float `BigInt` math via `mulDivHalfUp`: canonical `calculateEfficiencyBps` (fixing the 10× bug identified at `reports.ts:317`), tier lookup (`selectHighestEfficiencyTier`, `resolveCommissionRateBps`), all 6 pay plans (`FLAT_RATE`, `HOURLY`, `FLAT_RATE_WITH_GUARANTEE`, `HOURLY_PLUS_EFFICIENCY_BONUS`, `SALARY_PLUS_COMMISSION`, `COMMISSION_ONLY`), all 5 commission bases with `discount_tax_scope` allocation & credit memo clawbacks, CA § 226.2 productive/non-productive/rest/unpaid-meal pay separation, bounded manual adjustments, and `Property 11` (10,000-run `fast-check` with `25_000` ms timeout).
3. **Strict Contracts (`packages/contracts/src/v118.ts`):**
   - Defines Zod schemas and TypeScript types for `shop_payroll_settings`, `employee_pay_plans`, `payroll_periods`, `payroll_period_lines`, bounded manual adjustments, `gusto`/`adp`/`qbo`/`openmechanic` CSV exports, and strict `.strict()` self-service `MyStub` DTOs with zero wholesale cost or coworker data.
4. **Payroll API, Timecard Lock Enforcement & Gap Closures (`apps/api/src/routes/payroll.ts`, `bay-timecard.ts`, `reports.ts`, `settings.ts`, `lib/csv.ts`):**
   - Exposes `GET/PUT /v1/payroll/settings`, `GET/PUT /v1/payroll/pay-plans`, `GET/POST /v1/payroll/periods`, `GET /v1/payroll/periods/:id`, `PATCH /v1/payroll/periods/:id/lines/:lineId`, `POST /v1/payroll/periods/:id/{approve,lock,void}`, `GET /v1/payroll/periods/:id/export`, `GET /v1/payroll/my-stubs`, and `GET /v1/payroll/my-stubs/:periodId`.
   - Enforces strict RBAC (`OWNER | MANAGER` mutate; `OWNER | MANAGER | BOOKKEEPER` read/export; all authenticated employees read **own** `APPROVED | LOCKED` stubs only), `409 PAYROLL_ENTRY_LOCKED` on editing locked `tech_time_entries`, `audit_logs` on every mutation/export, and RFC-4180 OWASP formula neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).
5. **Web Counter & Bay UI (`apps/web` — `Z63`):**
   - Builds `/counter/payroll` (`data-testid="z63-counter-payroll"`) with 1-click **"Run This Week"** / **"Run Last Week"**, Period Review Table, Manual Adjustment modal, Approve/Lock/Void actions, Gusto/ADP/QBO/Canonical CSV download, Printable Pay Stub modal, Pay Plans tab, and Weekly Settings tab.
   - Adds **Payroll** nav link to `CounterShell.tsx` and **"Open Weekly Payroll"** navigation in `/counter/reports`.
   - Adds **My Pay Stubs** button & modal in `/bay` `BayWorkbench.tsx` calling **ONLY** `/v1/payroll/my-stubs` and `/v1/payroll/my-stubs/:periodId`.
6. **Stage 3 Acceptance:**
   - `tests/e2e/stage20-v118.spec.ts`, `0018` RLS penetration + EXPLAIN ANALYZE `< 15 ms` tests, and `Z63` 1:1 cropped close-ups + full Light/Dark views across `1440px`, `720px`, `344px`, `DEBRAND_CLEAN` (`0` matches of banned legacy string).

### Explicit Invariants
- **`seedTwoShops()` 100% Untouched:** Zero modifications to `seedTwoShops()`, preserving Shop A's baseline (`1` customer, `100` ROs, `210` line items).
- **Zero E2E Regressions:** `stage4-v12`, `stage7-v15`, `stage15-v113`, `stage18-v116`, and `stage19-v117` remain 100% green (`reports.ts` keeps `/v1/reports/payroll` and `/v1/reports/payroll.csv` compatible for `SERVICE_ADVISOR` + `v12.test.ts` while gating out `TECH` `403`).
- **Zero Float Drift (Guardrail #1):** Every cent, hour hundredth, minute, basis point, and dollar string format uses `BigInt` and `mulDivHalfUp`.
- **CA Labor Code § 226.2 Boundary (Guardrail #10):** `billed_hours`, `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, and `unpaid_meal_minutes` remain strictly separated; mandatory statutory disclaimer appears in JSON, Counter UI, Bay UI, and Printable Pay Stubs.
- **Zero Coworker Pay or Wholesale Cost Leakage:** Enforced at PostgreSQL RLS, Zod `.strict()`, API RBAC/projection, and `/bay` network fetch layers.
- **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy demo strings across all new or modified files.

---

## 2. Database Migration `0018_payroll_engine.sql` & Drizzle Schema

**Target Files (Stage 2A `db-builder`):**
- `packages/db/migrations/0018_payroll_engine.sql`
- `packages/db/src/schema.ts`
- `packages/db/src/client.test.ts` (add table export assertions for the 4 new tables)

### 2.1 Safe Actor UUID Helper & Role-Aware RLS Design

As established in [0017_user_role_onboarding.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0017_user_role_onboarding.sql#L82-L89) and [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts#L40-L41), `withTenantTx` sets `app.current_shop_id` (UUID) and `app.current_user_id` (text, which can be `'portal_guest'` for non-UUID actors). Therefore, every RLS expression reading `app.current_user_id` **MUST** guard UUID casting with regex:
```sql
CASE
  WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
  ELSE NULL::uuid
END
```
Using `user_shop_roles` + `roles` (both readable under `om_app` tenant RLS) allows PostgreSQL itself to enforce role-scoped self-service isolation on `employee_pay_plans` and `payroll_period_lines` without changing the `withTenantTx` signature:
- **`OWNER | MANAGER | BOOKKEEPER`** in `shop_id`: can `SELECT` all `shop_payroll_settings`, `employee_pay_plans`, `payroll_periods`, and `payroll_period_lines` in their active shop.
- **`OWNER | MANAGER`** in `shop_id`: can `INSERT | UPDATE | DELETE` (where `DELETE` is permitted) on `shop_payroll_settings`, `employee_pay_plans`, `payroll_periods`, and `payroll_period_lines`.
- **`TECH | SERVICE_ADVISOR | PARTS_MANAGER`**:
  - On `payroll_period_lines` (`SELECT`): restricted by RLS to `user_id = current_user_id AND status IN ('APPROVED', 'LOCKED')` — **0 rows** for coworkers and **0 rows** for `DRAFT` or `VOIDED` lines.
  - On `employee_pay_plans` (`SELECT`): restricted by RLS to `user_id = current_user_id`.
  - On all writes (`INSERT | UPDATE | DELETE`) across all 4 tables: denied by RLS (`42501`).

### 2.2 Migration SQL Specification (`packages/db/migrations/0018_payroll_engine.sql`)

```sql
-- OpenMechanic V1.18 Migration: Weekly-First Payroll Engine, Pay Plans & Immutable Period Lines
-- Strict tenant + actor isolation (ENABLE + FORCE RLS), locked time-entry triggers, atomic void->unlock

-- ============================================================================
-- 1. shop_payroll_settings
-- ============================================================================
CREATE TABLE public.shop_payroll_settings (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  cadence TEXT NOT NULL DEFAULT 'WEEKLY'
    CHECK (cadence IN ('WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY', 'MONTHLY')),
  week_start_day SMALLINT NOT NULL DEFAULT 1
    CHECK (week_start_day BETWEEN 0 AND 6),
  biweekly_anchor_date DATE,
  overtime_threshold_minutes INTEGER NOT NULL DEFAULT 2400
    CHECK (overtime_threshold_minutes >= 0 AND overtime_threshold_minutes <= 10080),
  overtime_multiplier_bps INTEGER NOT NULL DEFAULT 15000
    CHECK (overtime_multiplier_bps >= 10000 AND overtime_multiplier_bps <= 30000),
  ca_226_2_enabled BOOLEAN NOT NULL DEFAULT true,
  minimum_wage_cents BIGINT NOT NULL DEFAULT 1650
    CHECK (minimum_wage_cents >= 0),
  flag_attribution_mode TEXT NOT NULL DEFAULT 'FLAG_ON_COMPLETE'
    CHECK (flag_attribution_mode IN ('FLAG_ON_COMPLETE', 'REQUIRE_INVOICED')),
  default_export_provider TEXT NOT NULL DEFAULT 'GUSTO'
    CHECK (default_export_provider IN ('GUSTO', 'ADP', 'QBO', 'OPENMECHANIC')),
  adp_company_code TEXT,
  adp_batch_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. employee_pay_plans
-- ============================================================================
CREATE TABLE public.employee_pay_plans (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  pay_plan_type TEXT NOT NULL CHECK (
    pay_plan_type IN (
      'FLAT_RATE',
      'HOURLY',
      'FLAT_RATE_WITH_GUARANTEE',
      'HOURLY_PLUS_EFFICIENCY_BONUS',
      'SALARY_PLUS_COMMISSION',
      'COMMISSION_ONLY'
    )
  ),
  hourly_rate_cents BIGINT NOT NULL DEFAULT 0 CHECK (hourly_rate_cents >= 0),
  flat_rate_cents BIGINT NOT NULL DEFAULT 0 CHECK (flat_rate_cents >= 0),
  non_productive_rate_cents BIGINT NOT NULL DEFAULT 0 CHECK (non_productive_rate_cents >= 0),
  guarantee_hours_hundredths INTEGER NOT NULL DEFAULT 0 CHECK (guarantee_hours_hundredths >= 0),
  guarantee_floor_cents BIGINT NOT NULL DEFAULT 0 CHECK (guarantee_floor_cents >= 0),
  period_salary_cents BIGINT NOT NULL DEFAULT 0 CHECK (period_salary_cents >= 0),
  efficiency_tiers_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(efficiency_tiers_jsonb) = 'array'),
  commission_basis TEXT CHECK (
    commission_basis IS NULL
    OR commission_basis IN (
      'LABOR_REVENUE',
      'PARTS_REVENUE',
      'TOTAL_REVENUE',
      'PARTS_GROSS_PROFIT',
      'TOTAL_GROSS_PROFIT'
    )
  ),
  commission_scope TEXT NOT NULL DEFAULT 'ADVISOR_OWN_ROS'
    CHECK (commission_scope IN ('ADVISOR_OWN_ROS', 'SHOP_WIDE', 'TECH_ASSIGNED_LINES')),
  commission_rate_bps INTEGER NOT NULL DEFAULT 0
    CHECK (commission_rate_bps >= 0 AND commission_rate_bps <= 10000),
  commission_tiers_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(commission_tiers_jsonb) = 'array'),
  min_gp_gate_bps INTEGER NOT NULL DEFAULT 0
    CHECK (min_gp_gate_bps >= 0 AND min_gp_gate_bps <= 10000),
  period_draw_cents BIGINT NOT NULL DEFAULT 0 CHECK (period_draw_cents >= 0),
  payroll_external_id TEXT,
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_employee_pay_plans_shop_user_active
  ON public.employee_pay_plans (shop_id, user_id)
  WHERE is_active = true;

CREATE INDEX idx_employee_pay_plans_shop_active
  ON public.employee_pay_plans (shop_id, is_active, user_id);

-- ============================================================================
-- 3. payroll_periods
-- ============================================================================
CREATE TABLE public.payroll_periods (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  cadence TEXT NOT NULL
    CHECK (cadence IN ('WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY', 'MONTHLY')),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  period_start_at TIMESTAMPTZ NOT NULL,
  period_end_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'APPROVED', 'LOCKED', 'VOIDED')),
  employee_count INTEGER NOT NULL DEFAULT 0 CHECK (employee_count >= 0),
  total_flagged_hours NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  total_clocked_minutes INTEGER NOT NULL DEFAULT 0 CHECK (total_clocked_minutes >= 0),
  total_gross_cents BIGINT NOT NULL DEFAULT 0 CHECK (total_gross_cents >= 0),
  payroll_disclaimer TEXT NOT NULL,
  approved_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  locked_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  locked_at TIMESTAMPTZ,
  voided_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  last_exported_at TIMESTAMPTZ,
  last_export_provider TEXT,
  created_by_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  CHECK (period_end_at > period_start_at)
);

CREATE UNIQUE INDEX uq_payroll_periods_shop_dates_active
  ON public.payroll_periods (shop_id, period_start, period_end)
  WHERE status <> 'VOIDED';

CREATE INDEX idx_payroll_periods_shop_status_start
  ON public.payroll_periods (shop_id, status, period_start DESC);

-- ============================================================================
-- 4. payroll_period_lines
-- ============================================================================
CREATE TABLE public.payroll_period_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  payroll_period_id UUID NOT NULL REFERENCES public.payroll_periods(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'APPROVED', 'LOCKED', 'VOIDED')),
  employee_name TEXT NOT NULL,
  employee_email TEXT NOT NULL,
  role_code TEXT NOT NULL,
  payroll_external_id TEXT,
  pay_plan_type TEXT NOT NULL CHECK (
    pay_plan_type IN (
      'FLAT_RATE',
      'HOURLY',
      'FLAT_RATE_WITH_GUARANTEE',
      'HOURLY_PLUS_EFFICIENCY_BONUS',
      'SALARY_PLUS_COMMISSION',
      'COMMISSION_ONLY'
    )
  ),
  plan_snapshot_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(plan_snapshot_jsonb) = 'object'),
  billed_hours NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  flagged_hours NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  productive_minutes INTEGER NOT NULL DEFAULT 0 CHECK (productive_minutes >= 0),
  non_productive_minutes INTEGER NOT NULL DEFAULT 0 CHECK (non_productive_minutes >= 0),
  rest_break_minutes INTEGER NOT NULL DEFAULT 0 CHECK (rest_break_minutes >= 0),
  unpaid_meal_minutes INTEGER NOT NULL DEFAULT 0 CHECK (unpaid_meal_minutes >= 0),
  regular_minutes INTEGER NOT NULL DEFAULT 0 CHECK (regular_minutes >= 0),
  overtime_minutes INTEGER NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
  efficiency_bps INTEGER NOT NULL DEFAULT 0 CHECK (efficiency_bps >= 0),
  piece_earnings_cents BIGINT NOT NULL DEFAULT 0 CHECK (piece_earnings_cents >= 0),
  hourly_earnings_cents BIGINT NOT NULL DEFAULT 0 CHECK (hourly_earnings_cents >= 0),
  overtime_earnings_cents BIGINT NOT NULL DEFAULT 0 CHECK (overtime_earnings_cents >= 0),
  guarantee_topup_cents BIGINT NOT NULL DEFAULT 0 CHECK (guarantee_topup_cents >= 0),
  efficiency_bonus_cents BIGINT NOT NULL DEFAULT 0 CHECK (efficiency_bonus_cents >= 0),
  salary_cents BIGINT NOT NULL DEFAULT 0 CHECK (salary_cents >= 0),
  commission_basis_cents BIGINT NOT NULL DEFAULT 0 CHECK (commission_basis_cents >= 0),
  realized_gp_bps INTEGER NOT NULL DEFAULT 0,
  commission_cents BIGINT NOT NULL DEFAULT 0 CHECK (commission_cents >= 0),
  draw_topup_cents BIGINT NOT NULL DEFAULT 0 CHECK (draw_topup_cents >= 0),
  non_productive_pay_cents BIGINT NOT NULL DEFAULT 0 CHECK (non_productive_pay_cents >= 0),
  rest_break_pay_cents BIGINT NOT NULL DEFAULT 0 CHECK (rest_break_pay_cents >= 0),
  adjustment_cents BIGINT NOT NULL DEFAULT 0
    CHECK (adjustment_cents >= -5000000 AND adjustment_cents <= 5000000),
  adjustment_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00
    CHECK (adjustment_hours >= -200.00 AND adjustment_hours <= 200.00),
  adjustment_reason TEXT,
  adjusted_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  adjusted_at TIMESTAMPTZ,
  gross_pay_cents BIGINT NOT NULL DEFAULT 0 CHECK (gross_pay_cents >= 0),
  job_breakdown_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(job_breakdown_jsonb) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, payroll_period_id, user_id)
);

CREATE INDEX idx_payroll_period_lines_period_user
  ON public.payroll_period_lines (shop_id, payroll_period_id, user_id);

CREATE INDEX idx_payroll_period_lines_user_status
  ON public.payroll_period_lines (shop_id, user_id, status, created_at DESC);

-- ============================================================================
-- 5. tech_time_entries Payroll Linkage, Break Kinds & Composite Indexes
-- ============================================================================
DO $$
DECLARE
  chk_name TEXT;
BEGIN
  SELECT conname INTO chk_name
  FROM pg_constraint
  WHERE conrelid = 'public.tech_time_entries'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%entry_kind%';

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.tech_time_entries DROP CONSTRAINT %I;', chk_name);
  END IF;
END
$$;

ALTER TABLE public.tech_time_entries
  ADD CONSTRAINT chk_tech_time_entries_entry_kind
  CHECK (
    entry_kind IN (
      'SHIFT_CLOCK',
      'JOB_WORK',
      'NON_PRODUCTIVE_BREAK',
      'REST_BREAK',
      'MEAL_BREAK',
      'FLAT_RATE_FLAG',
      'FLAG_ADJUSTMENT'
    )
  );

ALTER TABLE public.tech_time_entries
  ADD CONSTRAINT fk_tech_time_entries_pay_period
  FOREIGN KEY (pay_period_id) REFERENCES public.payroll_periods(id) ON DELETE RESTRICT;

CREATE INDEX idx_tech_time_entries_shop_pay_period
  ON public.tech_time_entries (shop_id, pay_period_id, tech_user_id, started_at);

CREATE INDEX idx_tech_time_entries_shop_started
  ON public.tech_time_entries (shop_id, started_at, tech_user_id);

-- ============================================================================
-- 6. Immutability Triggers (Locked Time Entries, Periods & Period Lines)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_locked_tech_time_entry_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_locked_for_payroll = true THEN
      RAISE EXCEPTION 'Cannot delete payroll-locked time entry (id=%)', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.is_locked_for_payroll = true THEN
    -- Allow ONLY atomic void -> unlock when referenced payroll_period is VOIDED
    IF NEW.is_locked_for_payroll = false
      AND NEW.pay_period_id IS NULL
      AND OLD.pay_period_id IS NOT NULL
      AND NEW.id IS NOT DISTINCT FROM OLD.id
      AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id
      AND NEW.tech_user_id IS NOT DISTINCT FROM OLD.tech_user_id
      AND NEW.entry_kind IS NOT DISTINCT FROM OLD.entry_kind
      AND NEW.ro_id IS NOT DISTINCT FROM OLD.ro_id
      AND NEW.job_id IS NOT DISTINCT FROM OLD.job_id
      AND NEW.line_item_id IS NOT DISTINCT FROM OLD.line_item_id
      AND NEW.started_at IS NOT DISTINCT FROM OLD.started_at
      AND NEW.ended_at IS NOT DISTINCT FROM OLD.ended_at
      AND NEW.clocked_minutes IS NOT DISTINCT FROM OLD.clocked_minutes
      AND NEW.flagged_hours IS NOT DISTINCT FROM OLD.flagged_hours
      AND NEW.override_reason IS NOT DISTINCT FROM OLD.override_reason
      AND NEW.adjusted_by_user_id IS NOT DISTINCT FROM OLD.adjusted_by_user_id
      AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
      AND EXISTS (
        SELECT 1
        FROM public.payroll_periods pp
        WHERE pp.id = OLD.pay_period_id
          AND pp.shop_id = OLD.shop_id
          AND pp.status = 'VOIDED'
      )
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Cannot mutate payroll-locked tech_time_entries row (id=%, pay_period_id=%)', OLD.id, OLD.pay_period_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_tech_time_entries_payroll_lock
  BEFORE UPDATE OR DELETE ON public.tech_time_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_locked_tech_time_entry_mutation();

CREATE OR REPLACE FUNCTION public.prevent_payroll_period_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_allowed boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payroll_periods cannot be deleted; void instead (id=%)', OLD.id;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_allowed := CASE OLD.status
      WHEN 'DRAFT' THEN NEW.status IN ('APPROVED', 'VOIDED')
      WHEN 'APPROVED' THEN NEW.status IN ('LOCKED', 'VOIDED')
      WHEN 'LOCKED' THEN NEW.status IN ('VOIDED')
      WHEN 'VOIDED' THEN false
      ELSE false
    END;
    IF NOT v_allowed THEN
      RAISE EXCEPTION 'Invalid payroll_periods status transition from % to % (id=%)', OLD.status, NEW.status, OLD.id;
    END IF;
  END IF;

  IF NEW.status = 'VOIDED' AND NULLIF(btrim(COALESCE(NEW.void_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Voiding a payroll_period requires non-empty void_reason (id=%)', OLD.id;
  END IF;

  IF OLD.status = 'VOIDED' THEN
    RAISE EXCEPTION 'VOIDED payroll_periods are immutable (id=%)', OLD.id;
  END IF;

  IF OLD.status = 'LOCKED' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
      OR NEW.cadence IS DISTINCT FROM OLD.cadence
      OR NEW.period_start IS DISTINCT FROM OLD.period_start
      OR NEW.period_end IS DISTINCT FROM OLD.period_end
      OR NEW.period_start_at IS DISTINCT FROM OLD.period_start_at
      OR NEW.period_end_at IS DISTINCT FROM OLD.period_end_at
      OR NEW.employee_count IS DISTINCT FROM OLD.employee_count
      OR NEW.total_flagged_hours IS DISTINCT FROM OLD.total_flagged_hours
      OR NEW.total_clocked_minutes IS DISTINCT FROM OLD.total_clocked_minutes
      OR NEW.total_gross_cents IS DISTINCT FROM OLD.total_gross_cents
      OR NEW.payroll_disclaimer IS DISTINCT FROM OLD.payroll_disclaimer
      OR NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id
      OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
      OR NEW.locked_by_user_id IS DISTINCT FROM OLD.locked_by_user_id
      OR NEW.locked_at IS DISTINCT FROM OLD.locked_at
      OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Cannot mutate immutable period snapshot columns on LOCKED payroll_periods (id=%)', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payroll_periods_immutability
  BEFORE UPDATE OR DELETE ON public.payroll_periods
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_payroll_period_mutation();

CREATE OR REPLACE FUNCTION public.prevent_payroll_period_line_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('APPROVED', 'LOCKED', 'VOIDED') THEN
      RAISE EXCEPTION 'Cannot delete % payroll_period_lines row (id=%)', OLD.status, OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'VOIDED' THEN
    RAISE EXCEPTION 'Cannot mutate VOIDED payroll_period_lines row (id=%)', OLD.id;
  END IF;

  IF OLD.status = 'LOCKED' THEN
    -- Allow ONLY atomic LOCKED -> VOIDED transition when parent payroll_period is VOIDED
    IF NEW.status = 'VOIDED'
      AND NEW.id IS NOT DISTINCT FROM OLD.id
      AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id
      AND NEW.payroll_period_id IS NOT DISTINCT FROM OLD.payroll_period_id
      AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
      AND NEW.employee_name IS NOT DISTINCT FROM OLD.employee_name
      AND NEW.employee_email IS NOT DISTINCT FROM OLD.employee_email
      AND NEW.role_code IS NOT DISTINCT FROM OLD.role_code
      AND NEW.payroll_external_id IS NOT DISTINCT FROM OLD.payroll_external_id
      AND NEW.pay_plan_type IS NOT DISTINCT FROM OLD.pay_plan_type
      AND NEW.plan_snapshot_jsonb IS NOT DISTINCT FROM OLD.plan_snapshot_jsonb
      AND NEW.billed_hours IS NOT DISTINCT FROM OLD.billed_hours
      AND NEW.flagged_hours IS NOT DISTINCT FROM OLD.flagged_hours
      AND NEW.productive_minutes IS NOT DISTINCT FROM OLD.productive_minutes
      AND NEW.non_productive_minutes IS NOT DISTINCT FROM OLD.non_productive_minutes
      AND NEW.rest_break_minutes IS NOT DISTINCT FROM OLD.rest_break_minutes
      AND NEW.unpaid_meal_minutes IS NOT DISTINCT FROM OLD.unpaid_meal_minutes
      AND NEW.regular_minutes IS NOT DISTINCT FROM OLD.regular_minutes
      AND NEW.overtime_minutes IS NOT DISTINCT FROM OLD.overtime_minutes
      AND NEW.efficiency_bps IS NOT DISTINCT FROM OLD.efficiency_bps
      AND NEW.piece_earnings_cents IS NOT DISTINCT FROM OLD.piece_earnings_cents
      AND NEW.hourly_earnings_cents IS NOT DISTINCT FROM OLD.hourly_earnings_cents
      AND NEW.overtime_earnings_cents IS NOT DISTINCT FROM OLD.overtime_earnings_cents
      AND NEW.guarantee_topup_cents IS NOT DISTINCT FROM OLD.guarantee_topup_cents
      AND NEW.efficiency_bonus_cents IS NOT DISTINCT FROM OLD.efficiency_bonus_cents
      AND NEW.salary_cents IS NOT DISTINCT FROM OLD.salary_cents
      AND NEW.commission_basis_cents IS NOT DISTINCT FROM OLD.commission_basis_cents
      AND NEW.realized_gp_bps IS NOT DISTINCT FROM OLD.realized_gp_bps
      AND NEW.commission_cents IS NOT DISTINCT FROM OLD.commission_cents
      AND NEW.draw_topup_cents IS NOT DISTINCT FROM OLD.draw_topup_cents
      AND NEW.non_productive_pay_cents IS NOT DISTINCT FROM OLD.non_productive_pay_cents
      AND NEW.rest_break_pay_cents IS NOT DISTINCT FROM OLD.rest_break_pay_cents
      AND NEW.adjustment_cents IS NOT DISTINCT FROM OLD.adjustment_cents
      AND NEW.adjustment_hours IS NOT DISTINCT FROM OLD.adjustment_hours
      AND NEW.adjustment_reason IS NOT DISTINCT FROM OLD.adjustment_reason
      AND NEW.adjusted_by_user_id IS NOT DISTINCT FROM OLD.adjusted_by_user_id
      AND NEW.adjusted_at IS NOT DISTINCT FROM OLD.adjusted_at
      AND NEW.gross_pay_cents IS NOT DISTINCT FROM OLD.gross_pay_cents
      AND NEW.job_breakdown_jsonb IS NOT DISTINCT FROM OLD.job_breakdown_jsonb
      AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
      AND EXISTS (
        SELECT 1
        FROM public.payroll_periods pp
        WHERE pp.id = OLD.payroll_period_id
          AND pp.shop_id = OLD.shop_id
          AND pp.status = 'VOIDED'
      )
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Cannot mutate LOCKED payroll_period_lines row (id=%)', OLD.id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payroll_period_lines_immutability
  BEFORE UPDATE OR DELETE ON public.payroll_period_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_payroll_period_line_mutation();

-- ============================================================================
-- 7. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & Least-Privilege Grants
-- ============================================================================
ALTER TABLE public.shop_payroll_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_payroll_settings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.employee_pay_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_pay_plans FORCE ROW LEVEL SECURITY;

ALTER TABLE public.payroll_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_periods FORCE ROW LEVEL SECURITY;

ALTER TABLE public.payroll_period_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_period_lines FORCE ROW LEVEL SECURITY;

-- shop_payroll_settings: shop-scoped SELECT for OWNER|MANAGER|BOOKKEEPER; write for OWNER|MANAGER
CREATE POLICY shop_payroll_settings_select ON public.shop_payroll_settings
  FOR SELECT TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = shop_payroll_settings.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
    )
  );

CREATE POLICY shop_payroll_settings_write ON public.shop_payroll_settings
  FOR ALL TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = shop_payroll_settings.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  )
  WITH CHECK (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = shop_payroll_settings.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  );

-- employee_pay_plans: employees may read ONLY own row; OWNER|MANAGER|BOOKKEEPER read all in shop; OWNER|MANAGER write
CREATE POLICY employee_pay_plans_select ON public.employee_pay_plans
  FOR SELECT TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND (
      user_id = (
        CASE
          WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
          ELSE NULL::uuid
        END
      )
      OR EXISTS (
        SELECT 1
        FROM public.user_shop_roles usr
        JOIN public.roles r ON r.id = usr.role_id
        WHERE usr.shop_id = employee_pay_plans.shop_id
          AND usr.user_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
              ELSE NULL::uuid
            END
          )
          AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
      )
    )
  );

CREATE POLICY employee_pay_plans_write ON public.employee_pay_plans
  FOR ALL TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = employee_pay_plans.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  )
  WITH CHECK (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = employee_pay_plans.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  );

-- payroll_periods: shop-scoped SELECT (employees only see APPROVED|LOCKED headers for own stubs join; OWNER|MANAGER|BOOKKEEPER see all); OWNER|MANAGER write
CREATE POLICY payroll_periods_select ON public.payroll_periods
  FOR SELECT TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND (
      status IN ('APPROVED', 'LOCKED')
      OR EXISTS (
        SELECT 1
        FROM public.user_shop_roles usr
        JOIN public.roles r ON r.id = usr.role_id
        WHERE usr.shop_id = payroll_periods.shop_id
          AND usr.user_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
              ELSE NULL::uuid
            END
          )
          AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
      )
    )
  );

CREATE POLICY payroll_periods_write ON public.payroll_periods
  FOR ALL TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = payroll_periods.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  )
  WITH CHECK (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = payroll_periods.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  );

-- payroll_period_lines: employees read ONLY own APPROVED|LOCKED stubs; OWNER|MANAGER|BOOKKEEPER read all; OWNER|MANAGER write
CREATE POLICY payroll_period_lines_select ON public.payroll_period_lines
  FOR SELECT TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND (
      (
        user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND status IN ('APPROVED', 'LOCKED')
      )
      OR EXISTS (
        SELECT 1
        FROM public.user_shop_roles usr
        JOIN public.roles r ON r.id = usr.role_id
        WHERE usr.shop_id = payroll_period_lines.shop_id
          AND usr.user_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
              ELSE NULL::uuid
            END
          )
          AND r.code IN ('OWNER', 'MANAGER', 'BOOKKEEPER')
      )
    )
  );

CREATE POLICY payroll_period_lines_write ON public.payroll_period_lines
  FOR ALL TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = payroll_period_lines.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  )
  WITH CHECK (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      JOIN public.roles r ON r.id = usr.role_id
      WHERE usr.shop_id = payroll_period_lines.shop_id
        AND usr.user_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
            ELSE NULL::uuid
          END
        )
        AND r.code IN ('OWNER', 'MANAGER')
    )
  );

REVOKE ALL ON public.shop_payroll_settings, public.employee_pay_plans, public.payroll_periods, public.payroll_period_lines FROM PUBLIC;
REVOKE ALL ON public.shop_payroll_settings, public.employee_pay_plans, public.payroll_periods, public.payroll_period_lines FROM om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_payroll_settings, public.employee_pay_plans TO om_app;
GRANT SELECT, INSERT, UPDATE ON public.payroll_periods, public.payroll_period_lines TO om_app;
REVOKE DELETE ON public.payroll_periods, public.payroll_period_lines FROM om_app;
```

### 2.3 Drizzle Schema (`packages/db/src/schema.ts`)

Append Section 25 (`// 25. V1.18 Weekly Payroll Engine, Pay Plans & Period Lines`) to [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts) exporting `shopPayrollSettings`, `employeePayPlans`, `payrollPeriods`, and `payrollPeriodLines` with exact column types (`bigint(..., { mode: 'bigint' })`, `numeric`, `smallint`, `date`, `jsonb`, `timestamp(..., { withTimezone: true })`). Leave `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) **100% untouched**.

---

## 3. Pure `BigInt` Payroll Finance Engine (`packages/finance/src/payroll.ts`)

**Target Files (Stage 2A `contracts-finance-builder`):**
- `packages/finance/src/payroll.ts`
- `packages/finance/src/index.ts` (add `export * from './payroll.js';`)
- `packages/finance/tests/finance.test.ts` (deterministic unit tests for all 6 pay plans, CA § 226.2, efficiency bps, commission tiers, manual adjustment bounds)
- `packages/finance/tests/finance.property.test.ts` (add **Property 11**, 10,000 runs, `25_000` ms timeout)

### 3.1 Exact `BigInt` Primitives & Functions

Reuse `mulDivHalfUp`, `hoursToHundredths`, `minBigInt`, `maxBigInt`, `FinanceMathError` from `./rounding.js` and `BPS_SCALE` (`10_000n`) from `./matrices.js`. **Zero `Number` division or multiplication is allowed for cents, hours, or rates.**

1. **`calculateEfficiencyBps(flaggedHoursHundredths: bigint, productiveClockedMinutes: bigint): bigint`**
   - If `productiveClockedMinutes <= 0n || flaggedHoursHundredths <= 0n`, return `0n`.
   - Exact formula: `mulDivHalfUp(flaggedHoursHundredths * 60n, 100n, productiveClockedMinutes)`.
   - Example: `1.00` flagged hr (`100n`) in `60n` mins -> `mulDivHalfUp(6000n, 100n, 60n) = 10_000n` (`100.00%`).

2. **`selectHighestEfficiencyTier(tiers, efficiencyBps, paidClockedMinutes)`**
   - Filters `tiers` where `efficiencyBps >= tier.minEfficiencyBps && paidClockedMinutes >= tier.minClockedMinutes`, then picks the matching tier with the highest `minEfficiencyBps`.
   - Computes `efficiencyBonusCents`:
     - `'FLAT_AMOUNT'`: `tier.flatBonusCents`
     - `'PER_FLAGGED_HOUR_ALL'`: `mulDivHalfUp(maxBigInt(0n, netFlaggedHundredths), tier.bonusPerFlaggedHourCents, 100n)`
     - `'PER_FLAGGED_HOUR_EXCESS'`: `thresholdHundredths = mulDivHalfUp(productiveMinutes * tier.minEfficiencyBps, 1n, 60n * 100n)`; `excess = maxBigInt(0n, netFlaggedHundredths - thresholdHundredths)`; `mulDivHalfUp(excess, tier.bonusPerFlaggedHourCents, 100n)`.

3. **`resolveCommissionRateBps(baseRateBps, tiers, realizedGpBps, minGpGateBps)`**
   - If `minGpGateBps > 0n && realizedGpBps < minGpGateBps`: returns `0n` (GP gate protects shop margin).
   - Otherwise, if `tiers.length > 0`, selects the highest tier where `realizedGpBps >= tier.minGpBps` and returns `tier.rateBps`; else returns `baseRateBps`.

4. **`calculateCommissionMetrics(input)` & `allocateDiscountToBuckets(discountCents, scope, buckets)`**
   - Allocates RO/job `DISCOUNT` lines strictly by `discountTaxScope`:
     - `'LABOR_ONLY'` -> reduces `laborRevenueCents`
     - `'PARTS_ONLY'` -> reduces `partsRevenueCents`
     - `'PRO_RATA_BY_SUBTOTAL'` -> splits `discountMagnitude` via `mulDivHalfUp` across `{ parts, labor, other }`, assigning exact remainder pennies to the largest bucket so bucket reductions sum **exactly** to `discountMagnitude`
     - `'PRE_TAX_NON_TAXABLE'` -> reduces `totalRevenueCents`
   - Subtracts non-core `credit_memos` in `[period_start_at, period_end_at)`.
   - Excludes `tax_cents`, `CORE_DEPOSIT`, and `DECLINED` jobs.
   - Computes `realizedGpBps = totalRevenueCents > 0n ? mulDivHalfUp(totalRevenueCents - totalCostCents, BPS_SCALE, totalRevenueCents) : 0n`.
   - Supports all 5 `CommissionBasis` modes (`LABOR_REVENUE`, `PARTS_REVENUE`, `TOTAL_REVENUE`, `PARTS_GROSS_PROFIT`, `TOTAL_GROSS_PROFIT`) and returns `{ basisCents, realizedGpBps, effectiveRateBps, commissionCents }`.

5. **`calculateCa2262BreakPay(input)`**
   - Strictly separates `productiveMinutes`, `nonProductiveMinutes`, `restBreakMinutes`, and `unpaidMealMinutes` (unpaid meal is always `0n` pay and excluded from `productiveMinutes` & `paidClockedMinutes`).
   - When `ca2262Enabled` is true and plan is piece-rate (`FLAT_RATE` or `FLAT_RATE_WITH_GUARANTEE`):
     - `avgProductiveHourlyCents = productiveMinutes > 0n ? mulDivHalfUp(pieceEarningsCents, 60n, productiveMinutes) : 0n`
     - `restBreakRateCents = maxBigInt(avgProductiveHourlyCents, minimumWageCents)`
     - `nonProductiveRateCents = maxBigInt(planNonProductiveRateCents, minimumWageCents)`
     - `restBreakPayCents = mulDivHalfUp(restBreakMinutes, restBreakRateCents, 60n)`
     - `nonProductivePayCents = mulDivHalfUp(nonProductiveMinutes, nonProductiveRateCents, 60n)`
   - Otherwise `restBreakPayCents = 0n`, `nonProductivePayCents = 0n` (for `HOURLY` / `HOURLY_PLUS_EFFICIENCY_BONUS`, `nonProductiveMinutes + restBreakMinutes` are already paid inside `paidClockedMinutes`).

6. **All 6 Pay Plans (`calculateEmployeePayrollLine(input)`)**
   - Constant bounds: `MAX_MANUAL_ADJUSTMENT_CENTS = 5_000_000n` (`±$50,000.00`), `MAX_MANUAL_ADJUSTMENT_HOURS_HUNDREDTHS = 20_000n` (`±200.00h`). Throws `FinanceMathError` if exceeded or if non-zero adjustment lacks a non-empty `adjustmentReason`.
   - `netFlaggedHoursHundredths = maxBigInt(0n, rawFlaggedHoursHundredths + adjustmentHoursHundredths)`.
   - Plan formulas:
     - **`FLAT_RATE`:** `pieceEarningsCents = mulDivHalfUp(netFlaggedHoursHundredths, flatRateCents, 100n)` + `nonProductivePayCents` + `restBreakPayCents`.
     - **`HOURLY`:** `regularMinutes = minBigInt(paidClockedMinutes, overtimeThresholdMinutes)`, `overtimeMinutes = maxBigInt(0n, paidClockedMinutes - regularMinutes)`, `hourlyEarningsCents = mulDivHalfUp(regularMinutes, hourlyRateCents, 60n)`, `overtimeEarningsCents = mulDivHalfUp(overtimeMinutes * overtimeMultiplierBps, hourlyRateCents, 60n * BPS_SCALE)`.
     - **`FLAT_RATE_WITH_GUARANTEE`:** `pieceEarningsCents` + `guaranteeTopupCents = maxBigInt(0n, floorCents - pieceEarningsCents)` (where `floorCents = guaranteeFloorCents > 0n ? guaranteeFloorCents : mulDivHalfUp(guaranteeHoursHundredths, hourlyRateCents > 0n ? hourlyRateCents : flatRateCents, 100n)`) + `nonProductivePayCents` + `restBreakPayCents`.
     - **`HOURLY_PLUS_EFFICIENCY_BONUS`:** `hourlyEarningsCents` + `overtimeEarningsCents` + `efficiencyBonusCents`.
     - **`SALARY_PLUS_COMMISSION`:** `salaryCents = periodSalaryCents` + `commissionCents`.
     - **`COMMISSION_ONLY`:** `commissionCents` + `drawTopupCents = maxBigInt(0n, periodDrawCents - commissionCents)`.
   - `rawGrossCents = pieceEarningsCents + hourlyEarningsCents + overtimeEarningsCents + guaranteeTopupCents + efficiencyBonusCents + salaryCents + commissionCents + drawTopupCents + nonProductivePayCents + restBreakPayCents + adjustmentCents`.
   - `grossPayCents = maxBigInt(0n, rawGrossCents)` (negative manual clawback cannot produce negative net pay).
   - `assertPayrollLineInvariants(line)` verifies every non-negative bucket, exact sum identity (when `rawGrossCents >= 0n`), and bounded manual adjustments.

7. **Pure `BigInt` Formatters (Zero Float Drift):**
   - `formatCentsAsDollars(cents: bigint): string` -> e.g. `12345n -> "123.45"`, `-50n -> "-0.50"`
   - `formatMinutesAsDecimalHours(minutes: bigint): string` -> converts via `mulDivHalfUp(minutes, 100n, 60n)` and formats as `"0.00"`
   - `formatHundredthsAsDecimal(hundredths: bigint): string` -> `"0.00"`

### 3.2 `Property 11` (`packages/finance/tests/finance.property.test.ts`)

Add `Property 11 (10,000 runs)` with `{ numRuns: 10000 }` and `25_000` ms timeout:
- Generates arbitrary `PayPlanType` (all 6 plans), `CommissionBasis` (all 5 bases), non-negative rates/salaries/guarantees/draws, flagged hours, productive/non-productive/rest/unpaid-meal minutes, revenue/cost/discount inputs, and bounded manual adjustments.
- Asserts:
  1. `assertPayrollLineInvariants(result)` passes on every run (`grossPayCents >= 0n`, all earnings buckets `>= 0n`, exact sum identity when `rawGross >= 0n`).
  2. `FLAT_RATE_WITH_GUARANTEE`: `pieceEarningsCents + guaranteeTopupCents >= guaranteeFloorCents`.
  3. `COMMISSION_ONLY`: `commissionCents + drawTopupCents >= periodDrawCents`.
  4. `HOURLY`: `regularMinutes + overtimeMinutes === paidClockedMinutes`, and unpaid `MEAL_BREAK` minutes NEVER increase `paidClockedMinutes` or `grossPayCents`.
  5. `calculateEfficiencyBps(100n, 60n) === 10_000n` (`100.00%`) and scales monotonically with `flaggedHoursHundredths`.
  6. `CA § 226.2`: `restBreakPayCents >= mulDivHalfUp(restBreakMinutes, minimumWageCents, 60n)` whenever `restBreakMinutes >= 0n`.

---

## 4. Contracts Specification (`packages/contracts/src/`)

**Target Files (Stage 2A `contracts-finance-builder`):**
- `packages/contracts/src/enums.ts` (update `TechTimeEntryKindValues` to include `'REST_BREAK'` and `'MEAL_BREAK'`)
- `packages/contracts/src/v118.ts`
- `packages/contracts/src/index.ts` (add `export * from './v118.js';`)
- `packages/contracts/tests/contracts.test.ts` (validate `v118.ts` schemas & strictness)

### 4.1 `packages/contracts/src/v118.ts` Schema Inventory

- **Canonical Disclaimer Constant:** `PAYROLL_STATUTORY_DISCLAIMER` explicitly noting separation of `billed_hours`, `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, and `unpaid_meal_minutes`, and stating OpenMechanic does NOT perform tax withholding or statutory FLSA / CA Labor Code § 226.2 regular-rate wage-statement issuance.
- **Enums:**
  - `PayrollCadenceValues` / `PayrollCadenceSchema`: `['WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY', 'MONTHLY']`
  - `PayPlanTypeValues` / `PayPlanTypeSchema`: `['FLAT_RATE', 'HOURLY', 'FLAT_RATE_WITH_GUARANTEE', 'HOURLY_PLUS_EFFICIENCY_BONUS', 'SALARY_PLUS_COMMISSION', 'COMMISSION_ONLY']`
  - `PayrollPeriodStatusValues` / `PayrollPeriodStatusSchema`: `['DRAFT', 'APPROVED', 'LOCKED', 'VOIDED']`
  - `CommissionBasisValues` / `CommissionBasisSchema`: `['LABOR_REVENUE', 'PARTS_REVENUE', 'TOTAL_REVENUE', 'PARTS_GROSS_PROFIT', 'TOTAL_GROSS_PROFIT']`
  - `CommissionScopeValues` / `CommissionScopeSchema`: `['ADVISOR_OWN_ROS', 'SHOP_WIDE', 'TECH_ASSIGNED_LINES']`
  - `PayrollExportFormatValues` / `PayrollExportFormatSchema`: `['gusto', 'adp', 'qbo', 'openmechanic']`
  - `FlagAttributionModeValues`: `['FLAG_ON_COMPLETE', 'REQUIRE_INVOICED']`
- **Settings Schemas:**
  - `ShopPayrollSettingsSchema` & `UpdateShopPayrollSettingsBodySchema` (`.strict()`), enforcing `week_start_day` `0..6`, `overtime_threshold_minutes` `0..10080`, `overtime_multiplier_bps` `10000..30000`, `minimum_wage_cents >= 0`.
- **Pay Plan Schemas:**
  - `EfficiencyTierSchema` (`min_efficiency_bps` `0..50000`, `bonus_mode`, `bonus_per_flagged_hour_cents`, `flat_bonus_cents`, `min_clocked_minutes`)
  - `CommissionTierSchema` (`min_gp_bps` `0..10000`, `rate_bps` `0..10000`)
  - `EmployeePayPlanSchema`, `UpsertEmployeePayPlanItemSchema`, `UpsertEmployeePayPlansBodySchema` (accepts single plan or array of up to 100 plans, validating non-negative integer cents & bps bounds).
- **Period & Period Line Schemas:**
  - `PayrollPeriodPresetValues`: `['THIS_WEEK', 'LAST_WEEK', 'CURRENT_PERIOD', 'PREVIOUS_PERIOD']`
  - `CreatePayrollPeriodBodySchema`: accepts `{ preset }` OR `{ period_start: YYYY-MM-DD, period_end: YYYY-MM-DD }` (refined `period_end >= period_start` and max 93-day window).
  - `PayrollPeriodLineSchema` (with all numeric cent/minute/bps fields + `job_breakdown`)
  - `PayrollPeriodDetailResponseSchema` (`period`, `lines`, `readiness: { open_timers_count, open_timers, unflagged_completed_jobs_count }`, `payroll_disclaimer`, `payrollDisclaimer`)
  - `AdjustPayrollPeriodLineBodySchema` (`.strict()`: `adjustment_cents` int `[-5_000_000, 5_000_000]`, `adjustment_hours` number `[-200, 200]`, `adjustment_reason` non-empty trimmed string `1..500` chars)
  - `VoidPayrollPeriodBodySchema` (`.strict()`: `void_reason` non-empty trimmed string `1..500` chars)
- **Self-Service Stub DTOs (`.strict()` — Zero Cost/Coworker Leakage):**
  - `SelfServiceStubJobLineSchema` (`ro_number`, `vehicle_label`, `job_title`, `completed_at`, `flagged_hours`, `line_earnings_cents`, `override_reason`) — **strictly forbids** `unit_cost_cents`, `core_cost_cents`, `unit_price_cents`, `parts_gp_bps`, `vendor_id`, `customer_phone`, `customer_email`.
  - `SelfServicePayStubSummarySchema` (`.strict()`: `id`, `payroll_period_id`, `cadence`, `period_start`, `period_end`, `status` `'APPROVED' | 'LOCKED'`, `pay_plan_type`, `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, `unpaid_meal_minutes`, `efficiency_bps`, `gross_pay_cents`, `locked_at`)
  - `SelfServicePayStubDetailSchema` (`.strict()` extending summary with own earnings breakdown, own `plan_summary`, `job_breakdown`, `payroll_disclaimer`, `payrollDisclaimer`).
  - `SelfServiceMyStubsResponseSchema` (`.strict()`: `{ stubs, payroll_disclaimer, payrollDisclaimer }`).

---

## 5. Backend API Specification (`apps/api/src/`)

**Target Files (Stage 2B `api-builder`):**
- `apps/api/src/lib/csv.ts` (shared RFC-4180 + OWASP formula-injection helper)
- `apps/api/src/routes/payroll.ts` (register `registerPayrollRoutes(app, ctx)` in `apps/api/src/server.ts`)
- `apps/api/src/routes/bay-timecard.ts` (support `REST_BREAK` / `MEAL_BREAK`, `409 PAYROLL_ENTRY_LOCKED` guards, `PATCH /v1/tech/time-entries/:entryId`)
- `apps/api/src/routes/reports.ts` (fix 10× efficiency bug using `calculateEfficiencyBps`, deny `TECH` `403` on `/v1/reports/payroll*`, filter `/v1/reports/tech-efficiency` for `TECH` to own row only, reuse `escapeCsvCellRfc4180`)
- `apps/api/src/routes/settings.ts` (redact coworker `hourly_base_rate_cents` & `flat_rate_cents` on `GET /v1/team` for non-`OWNER|MANAGER|BOOKKEEPER` callers)
- `apps/api/src/routes/invoices-exports.ts` (use shared `escapeCsvCellRfc4180` so invoice CSVs neutralize `=`, `+`, `-`, `@`, `\t`, `\r` and `\r`)
- `apps/api/tests/v118.test.ts`

### 5.1 Payroll Endpoints, RBAC Matrix & DST-Safe Period Resolution

| Endpoint | Allowed Roles | Behavior & Error Codes |
| :--- | :--- | :--- |
| `GET /v1/payroll/settings` | `OWNER`, `MANAGER`, `BOOKKEEPER` | Returns shop's `shop_payroll_settings` (synthesizing default `'WEEKLY'`, `week_start_day = 1` if no row yet) + `shops.timezone`. `TECH`/`SERVICE_ADVISOR`/`PARTS_MANAGER` -> `403`. |
| `PUT /v1/payroll/settings` | `OWNER`, `MANAGER` | Upserts `shop_payroll_settings`, writes `audit_logs` (`UPDATE_PAYROLL_SETTINGS`). `BOOKKEEPER`/`TECH` -> `403`. |
| `GET /v1/payroll/pay-plans` | `OWNER`, `MANAGER`, `BOOKKEEPER` | Lists all active shop users joined with active `employee_pay_plans` (falling back to `users.hourly_base_rate_cents` / `flat_rate_cents`). |
| `PUT /v1/payroll/pay-plans` | `OWNER`, `MANAGER` | Validates & upserts 1 or batch of `employee_pay_plans` (`is_active = true`), verifying `user_id` belongs to `session.shopId` (`404` if not), writes `audit_logs`. |
| `GET /v1/payroll/periods` | `OWNER`, `MANAGER`, `BOOKKEEPER` | Lists shop's `payroll_periods` ordered by `period_start DESC`. |
| `POST /v1/payroll/periods` | `OWNER`, `MANAGER` | Resolves `THIS_WEEK` / `LAST_WEEK` / `CURRENT_PERIOD` / `PREVIOUS_PERIOD` in `shops.timezone` (DST-safe via SQL `(d::timestamp AT TIME ZONE s.timezone)`). Checks `uq_payroll_periods_shop_dates_active`: if existing `APPROVED` or `LOCKED` period matches `(period_start, period_end)`, returns `409 PAYROLL_PERIOD_ALREADY_FINALIZED`; if existing `DRAFT` period matches, recalculates & refreshes its `payroll_period_lines` preserving manual adjustments; otherwise inserts new `DRAFT` period + computed lines, writes `audit_logs`. |
| `GET /v1/payroll/periods/:id` | `OWNER`, `MANAGER`, `BOOKKEEPER` | Returns `period`, `lines`, `readiness` (open active timers in `[period_start_at, period_end_at)`, unflagged completed jobs), and `payroll_disclaimer`. `404` if missing/other shop. |
| `PATCH /v1/payroll/periods/:id/lines/:lineId` | `OWNER`, `MANAGER` | Requires period `status === 'DRAFT'` (`409 PAYROLL_PERIOD_NOT_DRAFT` otherwise). Validates `AdjustPayrollPeriodLineBodySchema`, recomputes `gross_pay_cents` via `calculateEmployeePayrollLine`, updates `payroll_period_lines` & `payroll_periods` totals, writes `audit_logs`. |
| `POST /v1/payroll/periods/:id/approve` | `OWNER`, `MANAGER` | Requires `DRAFT` (`409` otherwise). Checks for unclosed `tech_time_entries` (`ended_at IS NULL` in `[period_start_at, period_end_at)`): if any exist, throws `422 OPEN_TIME_ENTRIES_IN_PERIOD` listing the open entries. Sets `payroll_periods.status = 'APPROVED'` and `payroll_period_lines.status = 'APPROVED'`, writes `audit_logs`. |
| `POST /v1/payroll/periods/:id/lock` | `OWNER`, `MANAGER` | Requires `APPROVED` (`409` otherwise). Inside single `withTenantTx`: updates `payroll_periods.status = 'LOCKED'`, `payroll_period_lines.status = 'LOCKED'`, and stamps `tech_time_entries SET is_locked_for_payroll = true, pay_period_id = $1 WHERE shop_id = $2 AND started_at >= period_start_at AND started_at < period_end_at AND is_locked_for_payroll = false`, writes `audit_logs`. |
| `POST /v1/payroll/periods/:id/void` | `OWNER`, `MANAGER` | Requires non-empty `void_reason` (`400`) and `status <> 'VOIDED'` (`409` if already `VOIDED`). Inside single `withTenantTx`: (1) updates `payroll_periods SET status = 'VOIDED', void_reason, voided_by_user_id, voided_at`; (2) updates `payroll_period_lines SET status = 'VOIDED'` (permitted by trigger since parent is now `VOIDED`); (3) atomically unlocks `tech_time_entries SET is_locked_for_payroll = false, pay_period_id = NULL WHERE shop_id = $1 AND pay_period_id = $2 AND is_locked_for_payroll = true`, writes `audit_logs`. |
| `GET /v1/payroll/periods/:id/export` | `OWNER`, `MANAGER`, `BOOKKEEPER` | Query `?format=gusto\|adp\|qbo\|openmechanic` (default `'openmechanic'`). Pure RFC-4180 CSV with row 1 column headers (no `#` row), OWASP formula neutralization via `escapeCsvCellRfc4180`, `X-OpenMechanic-Payroll-Notice` header, updates `last_exported_at` / `last_export_provider` (safe on `LOCKED` per trigger), writes `audit_logs` (`EXPORT_PAYROLL_CSV`). |
| `GET /v1/payroll/my-stubs` | All 6 authenticated roles | Queries `payroll_period_lines` joined with `payroll_periods` where `user_id = session.userId AND status IN ('APPROVED', 'LOCKED')`. Parses each row through `SelfServicePayStubSummarySchema.strict()`. Zero coworker data, zero wholesale costs. |
| `GET /v1/payroll/my-stubs/:periodId` | All 6 authenticated roles | Returns single `SelfServicePayStubDetailSchema.strict()` for `(session.shopId, periodId, session.userId)` where `status IN ('APPROVED', 'LOCKED')`. Returns `404` if `DRAFT`, `VOIDED`, or belongs to another user. |

### 5.2 `bay-timecard.ts` Locked Time-Entry Protection (`409`) & Break Separation

1. **`POST /v1/tech/timers/pause`:** Extend `PauseTimerBodySchema` with `break_kind: z.enum(['NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK']).optional().default('NON_PRODUCTIVE_BREAK')`. When `start_break: true`, insert `entry_kind = body.break_kind`.
2. **`POST /v1/tech/timers/start`:** Close open `JOB_WORK`, `NON_PRODUCTIVE_BREAK`, `REST_BREAK`, and `MEAL_BREAK` rows where `is_locked_for_payroll = false`. If a tech's active entry has `is_locked_for_payroll = true`, throw `409 PAYROLL_ENTRY_LOCKED`.
3. **`PATCH /v1/tech/time-entries/:entryId`:** New endpoint for editing/closing a punch (`clocked_minutes`, `flagged_hours`, `ended_at`, `override_reason`; `OWNER | MANAGER` for any shop tech, or `TECH` for own unlocked entry). Queries `SELECT id, is_locked_for_payroll, pay_period_id FROM tech_time_entries WHERE id = $1 FOR UPDATE`; if `is_locked_for_payroll === true`, immediately throws **`new ApiError(409, 'PAYROLL_ENTRY_LOCKED', 'Time entry is locked to a finalized payroll period; void the payroll period before editing')`**! Also maps any DB `P0001` from `trg_tech_time_entries_payroll_lock` to HTTP `409`.
4. **`GET /v1/tech/timecard`:** Include `rest_break_minutes` and `unpaid_meal_minutes` alongside `clocked_minutes`, `non_productive_minutes`, `flagged_hours`, and `billed_hours`, preserving all existing fields for `stage7-v15` and `api.test.ts`.

### 5.3 Shared RFC-4180 CSV Helper (`apps/api/src/lib/csv.ts`)

```ts
export function escapeCsvCellRfc4180(val: unknown): string {
  const raw = val === null || val === undefined ? '' : String(val);
  // Neutralize formula-injection triggers (=, +, -, @, \t, \r), including after leading spaces/NBSP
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

export function serializeCsvRfc4180(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const lines = [
    headers.map(escapeCsvCellRfc4180).join(','),
    ...rows.map((row) => row.map(escapeCsvCellRfc4180).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
```
Exact export column layouts (`gusto`, `adp`, `qbo`, `openmechanic`) follow [docs/research/15-payroll-flat-rate-and-commissions.md § 4.1](file:///Users/zacharyzell/OpenMechanic/docs/research/15-payroll-flat-rate-and-commissions.md#L376-L408) using `formatCentsAsDollars` and `formatMinutesAsDecimalHours` from `@openmechanic/finance`.

---

## 6. Web Counter & Bay UI Specification (`apps/web` — `Z63`)

**Target Files (Stage 2B `counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `payrollApi` + exported V1.18 types)
- `apps/web/src/app/(counter)/counter/payroll/page.tsx` (`Z63` Counter Payroll Workspace)
- `apps/web/src/components/counter/CounterShell.tsx` (add `Payroll` link `data-testid="nav-payroll"` in `shopOfficeLinks` + `sectionLabel`)
- `apps/web/src/app/(counter)/counter/reports/page.tsx` (add **"Open Weekly Payroll"** link `data-testid="reports-open-payroll-link"`)
- `apps/web/src/components/bay/BayWorkbench.tsx` (add **My Pay Stubs** button `data-testid="bay-my-stubs-btn"` + modal `data-testid="z63-bay-my-stubs-modal"`, plus optional Rest Break / Meal Punch quick-pause options)

### 6.1 Counter Payroll Workspace (`/counter/payroll`, `data-testid="z63-counter-payroll"`)

- **RBAC Guard:** If `session` role is `TECH`, `SERVICE_ADVISOR`, or `PARTS_MANAGER`, show a clean `data-testid="payroll-rbac-readonly"` notice (with a link to `/bay` for techs) without firing shop-wide `/v1/payroll/periods` calls that would fail `403`.
- **Weekly-First Header Strip:**
  - Primary 1-click actions: **`Run This Week`** (`data-testid="payroll-run-this-week-btn"`) and **`Run Last Week`** (`data-testid="payroll-run-last-week-btn"`), plus custom `period_start` / `period_end` range modal/popover for non-weekly cadences.
  - Persistent CA Labor Code § 226.2 banner (`data-testid="payroll-226-disclaimer"`).
- **3 Clean Tabs:**
  1. **`Pay Runs & Review` (`data-testid="payroll-tab-runs"`):**
     - Past/active periods selector pills with status badges (`DRAFT`, `APPROVED`, `LOCKED`, `VOIDED`).
     - Readiness alert strip when open timers exist in the period.
     - Period Summary KPI cards (`Employees`, `Total Flagged Hrs`, `Clocked / Non-Prod / Rest Hrs`, `Total Gross`).
     - Action bar (`Approve Period`, `Lock & Freeze Punches`, `Void Period` opening reason modal, and CSV download dropdown/buttons: **Gusto CSV**, **ADP CSV**, **QuickBooks CSV**, **Canonical CSV**).
     - **Period Review Table** (`tabular-nums`, horizontal scroll wrapper for `344px`/`720px`): Employee, Plan Badge, Flagged Hrs, Clocked / §226.2 Break Hrs, Eff %, Base/Piece/Bonus/Comm, §226.2 Break Pay, Adj, Gross Pay, Actions (**`Adjust`** opening Manual Adjustment modal in `DRAFT`; **`Print Stub`** opening Printable Pay Stub modal).
     - **Printable Pay Stub Modal (`data-testid="z63-printable-stub-modal"`):** Clean print-ready breakdown with shop name, period dates, status badge, hours/CA § 226.2 itemization, earnings breakdown, job list, statutory disclaimer footer, and `window.print()` trigger.
  2. **`Pay Plans` (`data-testid="payroll-tab-plans"`):**
     - Lists all active shop team members with their active `pay_plan_type`, base/flat/guarantee/commission parameters, external payroll ID, and **`Configure Plan`** modal supporting all 6 pay plans (`FLAT_RATE`, `HOURLY`, `FLAT_RATE_WITH_GUARANTEE`, `HOURLY_PLUS_EFFICIENCY_BONUS`, `SALARY_PLUS_COMMISSION`, `COMMISSION_ONLY`), dynamic tier editors, and 5 commission bases.
  3. **`Weekly Settings` (`data-testid="payroll-tab-settings"`):**
     - Form backed by `GET/PUT /v1/payroll/settings` (`cadence`, `week_start_day`, `biweekly_anchor_date`, `overtime_threshold_minutes`, `overtime_multiplier_bps`, `ca_226_2_enabled`, `minimum_wage_cents`, `flag_attribution_mode`, `default_export_provider`, `adp_company_code`, `adp_batch_id`).

### 6.2 Bay **My Pay Stubs** Modal (`BayWorkbench.tsx`)

- Touch-sized button (`size="touch"`, `min-h-[48px]`, `data-testid="bay-my-stubs-btn"`) in `BayWorkbench.tsx` header controls alongside `Bay Guide` and `Scan VIN`.
- Opens `ModalSheet` (`data-testid="z63-bay-my-stubs-modal"`) that fetches **ONLY** `GET /api/v1/payroll/my-stubs` and `GET /api/v1/payroll/my-stubs/:periodId`.
- Displays only the signed-in user's own `APPROVED` / `LOCKED` stubs: period date range, pay plan label, flagged hours, productive/non-productive/rest/unpaid-meal hours, efficiency %, itemized earnings, job breakdown (`RO #`, vehicle, job, flagged hours, earnings), and the mandatory CA § 226.2 disclaimer.
- **Hard Network Isolation Invariant:** Opening `/bay` and **My Pay Stubs** as `TECH` triggers **ZERO** requests to `/v1/payroll/periods`, `/v1/payroll/pay-plans`, `/v1/payroll/settings`, `/v1/reports/payroll`, or `/v1/shop/settings`.

---

## 7. Stage 3 Acceptance, RLS / EXPLAIN `< 15 ms` & Visual QA Plan

### 7.1 Database RLS & EXPLAIN `< 15 ms` Tests (`tests/rls/`)

- **`tests/rls/rls-penetration.test.ts`:**
  - Verify `shop_payroll_settings`, `employee_pay_plans`, `payroll_periods`, and `payroll_period_lines` all have `relrowsecurity = true` and `relforcerowsecurity = true`, and `om_portal` has `0` privileges (`42501`).
  - Verify `TECH` (`techAId`) in `withTenantTx` reading `payroll_period_lines` sees **0** `DRAFT` lines, **0** `VOIDED` lines, and **0** coworker (`advisorAId`) `APPROVED`/`LOCKED` lines, and receives `42501` on `INSERT`/`UPDATE`/`DELETE` on all 4 payroll tables.
  - Verify `payroll_periods` & `payroll_period_lines` `DELETE` is revoked from `om_app` (`42501`), locked `tech_time_entries` reject `UPDATE`/`DELETE` (`P0001`), and atomic `LOCKED -> VOIDED` cleanly unlocks `tech_time_entries`.
- **`tests/rls/explain-latency.test.ts`:**
  - Add `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` assertions (`enable_seqscan = off`, `Execution Time < 15 ms`, zero `Seq Scan`):
    1. `tech_time_entries` period scan (`WHERE shop_id = $1 AND pay_period_id = $2` using `idx_tech_time_entries_shop_pay_period` and `WHERE shop_id = $1 AND started_at >= $2 AND started_at < $3` using `idx_tech_time_entries_shop_started`).
    2. `payroll_periods` shop lookup (`idx_payroll_periods_shop_status_start`).
    3. `payroll_period_lines` period & self-service stub lookup (`idx_payroll_period_lines_period_user`, `idx_payroll_period_lines_user_status`).

### 7.2 API Integration Tests (`apps/api/tests/v118.test.ts`)

- Full coverage of:
  1. Default `WEEKLY` Mon–Sun settings & `PUT /v1/payroll/settings`.
  2. Configuring all 6 pay plans (`PUT /v1/payroll/pay-plans`), `BOOKKEEPER` `403` on mutations, `TECH` `403` on all shop payroll routes.
  3. 1-click `THIS_WEEK` / `LAST_WEEK` period creation, DST-safe boundaries, partial unique conflict (`409`) on finalized period, manual adjustment bounds (`400` out of bounds, `409` after approve/lock).
  4. Approve blocker (`422`) when open timer exists -> close timer -> `approve` -> `lock` -> verify `409 PAYROLL_ENTRY_LOCKED` when attempting `PATCH /v1/tech/time-entries/:entryId` on a locked entry -> `void` with `void_reason` -> verify time entry is unlocked and editable again.
  5. Gusto/ADP/QBO/Canonical CSV exports with formula-injection payload (`=CMD(...)`, `+1`, `-1`, `@SUM`, `\t=1`, ` =2`) neutralized with `'`, row 1 pure headers, `audit_logs` recorded.
  6. Self-service `/v1/payroll/my-stubs` & `/v1/payroll/my-stubs/:periodId`: `TECH` sees own `APPROVED`/`LOCKED` stubs only (`404` on `DRAFT`/`VOIDED`/coworker period), `SelfServicePayStubDetailSchema.strict()` passes with zero `unit_cost_cents`, `avg_cost_cents`, or coworker names, and `GET /v1/reports/payroll` rejects `TECH` with `403` while `GET /v1/team` redacts coworker pay rates from `TECH`.

### 7.3 E2E & Visual QA (`tests/e2e/stage20-v118.spec.ts`)

- End-to-end Playwright flow on isolated PostgreSQL 17 + API + Next.js production build:
  1. `OWNER` configures pay plans (Flat Rate Tech + Salary+Commission Advisor), clicks **"Run This Week"**, applies a manual adjustment, approves & locks the period, downloads Gusto CSV (verifies header & neutralized formula), opens Printable Pay Stub modal, and tests Void + unlock.
  2. `TECH` logs into `/bay`, clicks **My Pay Stubs**, verifies own stub renders cleanly with CA § 226.2 disclaimer, zero coworker data, zero wholesale cost strings, and **zero** network requests outside `/v1/payroll/my-stubs*`.
  3. Captures `Z63` 1:1 cropped close-ups (`Z63-COUNTER-PAYROLL.png`, `Z63-PAY-STUB-PRINT.png`, `Z63-BAY-MY-STUBS.png`) + full `daylight` (Light) and `underlift` (Dark) screenshots across `1440px`, `720px`, and `344px` with `0px` horizontal overflow and `0` `axe-core` contrast violations.
  4. Runs `DEBRAND_CLEAN` verification (`0` matches of banned legacy demo string) across all new and modified files.
