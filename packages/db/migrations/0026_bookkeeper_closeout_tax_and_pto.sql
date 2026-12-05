-- OpenMechanic V1.26 Migration: Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon-Fri ADP/PTO Workbench
-- 1. shop_closeout_settings, daily_closeout_batches, ro_bookkeeper_audits (with strict 22P02-safe ENABLE + FORCE RLS)
-- 2. shop_payroll_settings V1.26 payday/PTO/ADP earnings-code extensions + payroll_period_lines PTO columns
-- 3. employee_pto_profiles, pto_requests (trg_pto_requests_lifecycle), pto_ledger_entries (trg_pto_ledger_append_only)
-- 4. Performance indexes on invoices, payments, and tech_time_entries (< 15 ms query plans)

-- ============================================================================
-- 1. shop_closeout_settings
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.shop_closeout_settings (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  qbd_deposit_bank_account TEXT NOT NULL DEFAULT 'Checking',
  qbd_undeposited_funds_account TEXT NOT NULL DEFAULT 'Undeposited Funds',
  qbd_clearing_account TEXT NOT NULL DEFAULT 'OpenMechanic Daily Clearing',
  qbd_parts_cogs_account TEXT NOT NULL DEFAULT 'Cost of Goods Sold:Parts',
  qbd_inventory_asset_account TEXT NOT NULL DEFAULT 'Inventory Asset',
  qbd_payroll_wage_account TEXT NOT NULL DEFAULT 'Payroll Expenses:Wages',
  qbd_payroll_pto_account TEXT NOT NULL DEFAULT 'Payroll Expenses:PTO & Sick',
  qbd_payroll_liability_account TEXT NOT NULL DEFAULT 'Payroll Liabilities',
  enable_iif_cogs_split BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shop_closeout_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_closeout_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.shop_closeout_settings;
CREATE POLICY tenant_isolation ON public.shop_closeout_settings
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.shop_closeout_settings FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_closeout_settings TO om_app;

-- ============================================================================
-- 2. daily_closeout_batches
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.daily_closeout_batches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  business_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'CLOSED', 'REOPENED')),
  ro_count INTEGER NOT NULL DEFAULT 0 CHECK (ro_count >= 0),
  card_settled_cents BIGINT NOT NULL DEFAULT 0,
  cash_settled_cents BIGINT NOT NULL DEFAULT 0,
  check_settled_cents BIGINT NOT NULL DEFAULT 0,
  ach_settled_cents BIGINT NOT NULL DEFAULT 0,
  fleet_ar_charged_cents BIGINT NOT NULL DEFAULT 0,
  warranty_esc_cents BIGINT NOT NULL DEFAULT 0,
  tips_cents BIGINT NOT NULL DEFAULT 0,
  sales_tax_cents BIGINT NOT NULL DEFAULT 0,
  parts_cogs_cents BIGINT NOT NULL DEFAULT 0,
  counted_cash_cents BIGINT,
  cash_variance_cents BIGINT NOT NULL DEFAULT 0,
  notes TEXT,
  closed_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ,
  reopened_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  reopened_at TIMESTAMPTZ,
  reopen_reason TEXT,
  last_iif_exported_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, business_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_closeout_batches_shop_date
  ON public.daily_closeout_batches (shop_id, business_date DESC);

CREATE INDEX IF NOT EXISTS idx_daily_closeout_batches_shop_status
  ON public.daily_closeout_batches (shop_id, status, business_date DESC);

ALTER TABLE public.daily_closeout_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_closeout_batches FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.daily_closeout_batches;
CREATE POLICY tenant_isolation ON public.daily_closeout_batches
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.daily_closeout_batches FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.daily_closeout_batches TO om_app;

-- ============================================================================
-- 3. ro_bookkeeper_audits
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ro_bookkeeper_audits (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE CASCADE,
  business_date DATE NOT NULL,
  audit_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (audit_status IN ('PENDING', 'VERIFIED', 'FLAGGED')),
  flag_reason TEXT,
  audited_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  audited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, ro_id)
);

CREATE INDEX IF NOT EXISTS idx_ro_bookkeeper_audits_shop_date_status
  ON public.ro_bookkeeper_audits (shop_id, business_date DESC, audit_status);

ALTER TABLE public.ro_bookkeeper_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ro_bookkeeper_audits FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.ro_bookkeeper_audits;
CREATE POLICY tenant_isolation ON public.ro_bookkeeper_audits
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.ro_bookkeeper_audits FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ro_bookkeeper_audits TO om_app;

-- ============================================================================
-- 4. shop_payroll_settings & payroll_period_lines V1.26 Extensions
-- ============================================================================
ALTER TABLE public.shop_payroll_settings
  ADD COLUMN IF NOT EXISTS payday_day_of_week SMALLINT NOT NULL DEFAULT 5
    CHECK (payday_day_of_week BETWEEN 0 AND 6),
  ADD COLUMN IF NOT EXISTS pto_sick_annual_minutes INTEGER NOT NULL DEFAULT 2400
    CHECK (pto_sick_annual_minutes >= 0 AND pto_sick_annual_minutes <= 14400),
  ADD COLUMN IF NOT EXISTS pto_vacation_accrual_mode TEXT NOT NULL DEFAULT 'MILESTONE_ANNUAL'
    CHECK (pto_vacation_accrual_mode IN ('MILESTONE_ANNUAL', 'NONE')),
  ADD COLUMN IF NOT EXISTS pto_vacation_tiers_jsonb JSONB NOT NULL DEFAULT '[{"minMonths":0,"maxMonths":23,"annualHours":40},{"minMonths":24,"maxMonths":59,"annualHours":80},{"minMonths":60,"maxMonths":null,"annualHours":120}]'::jsonb
    CHECK (jsonb_typeof(pto_vacation_tiers_jsonb) = 'array'),
  ADD COLUMN IF NOT EXISTS pto_require_approval_for_adp BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS adp_regular_code TEXT NOT NULL DEFAULT 'REG',
  ADD COLUMN IF NOT EXISTS adp_overtime_code TEXT NOT NULL DEFAULT 'OT',
  ADD COLUMN IF NOT EXISTS adp_sick_code TEXT NOT NULL DEFAULT 'SICK',
  ADD COLUMN IF NOT EXISTS adp_vacation_code TEXT NOT NULL DEFAULT 'VAC',
  ADD COLUMN IF NOT EXISTS adp_pto_other_code TEXT NOT NULL DEFAULT 'PTO';

ALTER TABLE public.payroll_period_lines
  ADD COLUMN IF NOT EXISTS sick_minutes_used INTEGER NOT NULL DEFAULT 0
    CHECK (sick_minutes_used >= 0),
  ADD COLUMN IF NOT EXISTS vacation_minutes_used INTEGER NOT NULL DEFAULT 0
    CHECK (vacation_minutes_used >= 0),
  ADD COLUMN IF NOT EXISTS sick_pay_cents BIGINT NOT NULL DEFAULT 0
    CHECK (sick_pay_cents >= 0),
  ADD COLUMN IF NOT EXISTS vacation_pay_cents BIGINT NOT NULL DEFAULT 0
    CHECK (vacation_pay_cents >= 0);

-- ============================================================================
-- 5. employee_pto_profiles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.employee_pto_profiles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  hire_date DATE NOT NULL DEFAULT CURRENT_DATE,
  sick_balance_minutes INTEGER NOT NULL DEFAULT 0
    CHECK (sick_balance_minutes >= 0),
  vacation_balance_minutes INTEGER NOT NULL DEFAULT 0
    CHECK (vacation_balance_minutes >= 0),
  sick_annual_grant_minutes INTEGER
    CHECK (sick_annual_grant_minutes IS NULL OR (sick_annual_grant_minutes >= 0 AND sick_annual_grant_minutes <= 14400)),
  vacation_annual_override_minutes INTEGER
    CHECK (vacation_annual_override_minutes IS NULL OR (vacation_annual_override_minutes >= 0 AND vacation_annual_override_minutes <= 28800)),
  last_sick_reset_year INTEGER,
  last_vacation_accrued_week DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_employee_pto_profiles_shop_user
  ON public.employee_pto_profiles (shop_id, user_id);

ALTER TABLE public.employee_pto_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_pto_profiles FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.employee_pto_profiles;
CREATE POLICY tenant_isolation ON public.employee_pto_profiles
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.employee_pto_profiles FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_pto_profiles TO om_app;

-- ============================================================================
-- 6. pto_requests & Lifecycle Immutability Trigger
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pto_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  pto_type TEXT NOT NULL
    CHECK (pto_type IN ('SICK', 'VACATION', 'UNPAID', 'OTHER')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  requested_minutes INTEGER NOT NULL
    CHECK (requested_minutes > 0 AND requested_minutes <= 14400),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'DENIED', 'CANCELLED', 'APPLIED')),
  reason TEXT,
  decision_notes TEXT,
  reviewed_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  applied_payroll_period_id UUID REFERENCES public.payroll_periods(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_pto_requests_shop_status_dates
  ON public.pto_requests (shop_id, status, start_date DESC);

CREATE INDEX IF NOT EXISTS idx_pto_requests_shop_user_dates
  ON public.pto_requests (shop_id, user_id, start_date DESC);

ALTER TABLE public.pto_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pto_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.pto_requests;
CREATE POLICY tenant_isolation ON public.pto_requests
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.pto_requests FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pto_requests TO om_app;

CREATE OR REPLACE FUNCTION public.enforce_pto_request_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('APPROVED', 'APPLIED') THEN
      RAISE EXCEPTION 'Cannot delete APPROVED or APPLIED pto_requests row (id=%, status=%)', OLD.id, OLD.status;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'APPLIED' THEN
    IF NEW.status = 'APPROVED'
      AND NEW.applied_payroll_period_id IS NULL
      AND OLD.applied_payroll_period_id IS NOT NULL
      AND NEW.shop_id IS NOT DISTINCT FROM OLD.shop_id
      AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
      AND NEW.pto_type IS NOT DISTINCT FROM OLD.pto_type
      AND NEW.requested_minutes IS NOT DISTINCT FROM OLD.requested_minutes
      AND EXISTS (
        SELECT 1
        FROM public.payroll_periods pp
        WHERE pp.id = OLD.applied_payroll_period_id
          AND pp.shop_id = OLD.shop_id
          AND pp.status = 'VOIDED'
      )
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'APPLIED pto_requests row can only revert to APPROVED after its applied_payroll_period_id is VOIDED (id=%)', OLD.id;
  END IF;

  IF NEW.status = 'APPLIED' THEN
    IF OLD.status <> 'APPROVED' OR NEW.applied_payroll_period_id IS NULL THEN
      RAISE EXCEPTION 'Transition to APPLIED requires prior status=APPROVED and non-null applied_payroll_period_id (id=%)', OLD.id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pto_requests_lifecycle ON public.pto_requests;
CREATE TRIGGER trg_pto_requests_lifecycle
  BEFORE UPDATE OR DELETE ON public.pto_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_pto_request_lifecycle();

-- ============================================================================
-- 7. pto_ledger_entries (Strictly Append-Only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pto_ledger_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  pto_type TEXT NOT NULL
    CHECK (pto_type IN ('SICK', 'VACATION', 'OTHER')),
  entry_kind TEXT NOT NULL
    CHECK (entry_kind IN ('ANNUAL_RESET', 'WEEKLY_ACCRUAL', 'REQUEST_DEDUCTION', 'PAYROLL_VOID_REVERT', 'BOOKKEEPER_ADJUSTMENT')),
  delta_minutes INTEGER NOT NULL,
  balance_after_minutes INTEGER NOT NULL CHECK (balance_after_minutes >= 0),
  pto_request_id UUID REFERENCES public.pto_requests(id) ON DELETE RESTRICT,
  payroll_period_id UUID REFERENCES public.payroll_periods(id) ON DELETE RESTRICT,
  effective_date DATE NOT NULL DEFAULT CURRENT_DATE,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pto_ledger_entries_shop_user_created
  ON public.pto_ledger_entries (shop_id, user_id, created_at DESC);

ALTER TABLE public.pto_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pto_ledger_entries FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.pto_ledger_entries;
CREATE POLICY tenant_isolation ON public.pto_ledger_entries
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.pto_ledger_entries FROM PUBLIC, om_portal;
GRANT SELECT, INSERT ON public.pto_ledger_entries TO om_app;
REVOKE UPDATE, DELETE ON public.pto_ledger_entries FROM om_app;

DROP TRIGGER IF EXISTS trg_pto_ledger_append_only ON public.pto_ledger_entries;
CREATE TRIGGER trg_pto_ledger_append_only
  BEFORE UPDATE OR DELETE ON public.pto_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ============================================================================
-- 8. Performance Indexes for Closeout, Tax & Mon-Fri Timecard Queries (< 15 ms)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_invoices_shop_finalized_at
  ON public.invoices (shop_id, finalized_at DESC)
  WHERE status <> 'VOIDED';

CREATE INDEX IF NOT EXISTS idx_payments_shop_settled_at
  ON public.payments (shop_id, settled_at DESC)
  WHERE status = 'SETTLED';

-- Note: tech_time_entries weekly Mon-Fri timecard queries use idx_tech_time_entries_shop_started
-- (created in 0018_payroll_engine.sql on (shop_id, started_at, tech_user_id)).
