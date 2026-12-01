-- OpenMechanic V1.18 Migration: Weekly-First Payroll Engine, Pay Plans & Period Lines
-- Strict tenant + actor isolation (ENABLE + FORCE RLS), locked time-entry triggers,
-- APPROVED/LOCKED/VOIDED line immutability, and atomic void->unlock.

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

  IF OLD.status = 'APPROVED' THEN
    -- Restrict APPROVED transitions strictly to LOCKED or VOIDED with all financial/snapshot columns unchanged
    IF NEW.status IN ('LOCKED', 'VOIDED')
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
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Cannot mutate financial or snapshot columns on APPROVED payroll_period_lines row; transition must be to LOCKED or VOIDED (id=%)', OLD.id;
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

-- employee_pay_plans: employees read ONLY own row; OWNER|MANAGER|BOOKKEEPER read all in shop; OWNER|MANAGER write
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

-- payroll_periods: shop-scoped SELECT (employees see APPROVED|LOCKED headers for own stubs join; OWNER|MANAGER|BOOKKEEPER see all); OWNER|MANAGER write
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
