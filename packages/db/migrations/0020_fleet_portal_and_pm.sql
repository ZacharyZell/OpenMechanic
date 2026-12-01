-- OpenMechanic V1.20 Migration: Commercial Fleet Portal, PM Schedules & Consolidated Billing
-- Reuses 0009 customers fleet columns (is_fleet, net_terms_days, credit_limit_cents, billing_email, account_code).
-- Strict tenant isolation (ENABLE + FORCE RLS), append-only PO authorizations, <15ms composite indexes.

-- ============================================================================
-- 0. Supporting Partial Index on Existing customers Fleet Flag (0009 Columns)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_customers_shop_fleet
  ON public.customers (shop_id, is_fleet, company_name)
  WHERE is_fleet = true OR customer_type = 'FLEET';

-- ============================================================================
-- 1. fleet_account_policies
-- ============================================================================
CREATE TABLE public.fleet_account_policies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  po_required BOOLEAN NOT NULL DEFAULT true,
  po_regex_pattern TEXT
    CHECK (po_regex_pattern IS NULL OR char_length(po_regex_pattern) <= 128),
  auto_approve_cap_cents BIGINT
    CHECK (auto_approve_cap_cents IS NULL OR auto_approve_cap_cents >= 0),
  require_dot_tracking BOOLEAN NOT NULL DEFAULT false,
  pm_due_soon_miles INTEGER NOT NULL DEFAULT 500
    CHECK (pm_due_soon_miles >= 0 AND pm_due_soon_miles <= 10000),
  pm_due_soon_days INTEGER NOT NULL DEFAULT 14
    CHECK (pm_due_soon_days >= 0 AND pm_due_soon_days <= 180),
  dot_expiring_window_days INTEGER NOT NULL DEFAULT 30
    CHECK (dot_expiring_window_days >= 1 AND dot_expiring_window_days <= 180),
  fleet_manager_name TEXT,
  fleet_manager_phone TEXT,
  fleet_manager_email TEXT,
  billing_cycle_day INTEGER NOT NULL DEFAULT 1
    CHECK (billing_cycle_day BETWEEN 1 AND 28),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_fleet_account_policies_shop_customer UNIQUE (shop_id, customer_id)
);

CREATE INDEX idx_fleet_account_policies_shop_updated
  ON public.fleet_account_policies (shop_id, updated_at DESC);

-- ============================================================================
-- 2. fleet_vehicle_pm_rules
-- ============================================================================
CREATE TABLE public.fleet_vehicle_pm_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  pm_tier TEXT NOT NULL
    CHECK (pm_tier IN ('PM_A', 'PM_B', 'PM_C', 'DOT_ANNUAL', 'CUSTOM')),
  title TEXT NOT NULL
    CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  canned_job_id UUID REFERENCES public.canned_jobs(id) ON DELETE SET NULL,
  interval_miles INTEGER
    CHECK (interval_miles IS NULL OR interval_miles > 0),
  interval_days INTEGER
    CHECK (interval_days IS NULL OR interval_days > 0),
  last_service_odometer INTEGER
    CHECK (last_service_odometer IS NULL OR last_service_odometer >= 0),
  last_service_date DATE,
  next_due_mileage INTEGER
    CHECK (next_due_mileage IS NULL OR next_due_mileage >= 0),
  next_due_date DATE,
  dot_inspection_tracked BOOLEAN NOT NULL DEFAULT false,
  dot_last_inspected_date DATE,
  dot_annual_due_date DATE,
  dot_inspector_name TEXT,
  dot_decal_number TEXT,
  last_service_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (interval_miles IS NOT NULL OR interval_days IS NOT NULL OR dot_inspection_tracked = true)
);

CREATE INDEX idx_fleet_vehicle_pm_rules_shop_cust_veh
  ON public.fleet_vehicle_pm_rules (shop_id, customer_id, vehicle_id, is_active);

CREATE INDEX idx_fleet_vehicle_pm_rules_shop_veh_due
  ON public.fleet_vehicle_pm_rules (
    shop_id,
    vehicle_id,
    next_due_date ASC NULLS LAST,
    next_due_mileage ASC NULLS LAST
  );

CREATE INDEX idx_fleet_vehicle_pm_rules_shop_dot
  ON public.fleet_vehicle_pm_rules (shop_id, customer_id, dot_annual_due_date ASC NULLS LAST)
  WHERE is_active = true AND dot_inspection_tracked = true;

-- ============================================================================
-- 3. fleet_portal_tokens
-- ============================================================================
CREATE TABLE public.fleet_portal_tokens (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  token_hash BYTEA NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT 'Fleet Manager Portal'
    CHECK (char_length(btrim(label)) BETWEEN 1 AND 120),
  recipient_name TEXT,
  recipient_email TEXT,
  can_approve_estimates BOOLEAN NOT NULL DEFAULT true,
  can_view_statements BOOLEAN NOT NULL DEFAULT true,
  can_view_dot_compliance BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoked_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_fleet_portal_tokens_shop_cust_created
  ON public.fleet_portal_tokens (shop_id, customer_id, created_at DESC);

-- ============================================================================
-- 4. fleet_po_authorizations (Strictly Append-Only PO Authorization Ledger)
-- ============================================================================
CREATE TABLE public.fleet_po_authorizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE RESTRICT,
  ro_revision_id UUID NOT NULL REFERENCES public.ro_revisions(id) ON DELETE RESTRICT,
  authorization_event_id UUID REFERENCES public.authorization_events(id) ON DELETE RESTRICT,
  fleet_portal_token_id UUID REFERENCES public.fleet_portal_tokens(id) ON DELETE SET NULL,
  fleet_po_number TEXT
    CHECK (fleet_po_number IS NULL OR char_length(btrim(fleet_po_number)) BETWEEN 1 AND 80),
  authorizer_name TEXT NOT NULL
    CHECK (char_length(btrim(authorizer_name)) >= 1),
  authorizer_contact TEXT NOT NULL,
  authorized_total_cents BIGINT NOT NULL CHECK (authorized_total_cents >= 0),
  policy_cap_cents BIGINT,
  exceeded_auto_approve_cap BOOLEAN NOT NULL DEFAULT false,
  credit_limit_override BOOLEAN NOT NULL DEFAULT false,
  decision TEXT NOT NULL DEFAULT 'APPROVED'
    CHECK (decision IN ('APPROVED', 'DECLINED')),
  notes TEXT,
  ip_address TEXT,
  user_agent TEXT,
  authorized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (decision = 'APPROVED' AND authorization_event_id IS NOT NULL)
    OR decision = 'DECLINED'
  )
);

CREATE INDEX idx_fleet_po_auth_shop_cust_auth
  ON public.fleet_po_authorizations (shop_id, customer_id, authorized_at DESC);

CREATE INDEX idx_fleet_po_auth_shop_ro_auth
  ON public.fleet_po_authorizations (shop_id, ro_id, authorized_at DESC);

CREATE INDEX idx_fleet_po_auth_shop_rev
  ON public.fleet_po_authorizations (shop_id, ro_revision_id);

-- ============================================================================
-- 5. Extend idempotency_keys.scope CHECK (preserve all 10 existing + FLEET_PORTAL_AUTH)
-- ============================================================================
DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I;', c_name);
  END IF;
END
$$;

ALTER TABLE public.idempotency_keys
  ADD CONSTRAINT idempotency_keys_scope_check
  CHECK (scope IN (
    'PO_SUBMIT',
    'MARKETPLACE_ORDER',
    'PAYMENT',
    'PORTAL_AUTH',
    'BATCH_PAYMENT',
    'CAMPAIGN_SEND',
    'PROMO_REDEEM',
    'WHOLESALER_CART_IMPORT',
    'QBO_SYNC',
    'TERMINAL_COLLECT',
    'FLEET_PORTAL_AUTH'
  ));

-- ============================================================================
-- 6. Strict Tenant RLS, Role Grants & Append-Only Trigger
-- ============================================================================
ALTER TABLE public.fleet_account_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_account_policies FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fleet_vehicle_pm_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_vehicle_pm_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fleet_portal_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_portal_tokens FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fleet_po_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_po_authorizations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.fleet_account_policies
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.fleet_vehicle_pm_rules
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.fleet_portal_tokens
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.fleet_po_authorizations
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON
  public.fleet_account_policies,
  public.fleet_vehicle_pm_rules,
  public.fleet_portal_tokens,
  public.fleet_po_authorizations
FROM PUBLIC;

REVOKE ALL ON
  public.fleet_account_policies,
  public.fleet_vehicle_pm_rules,
  public.fleet_portal_tokens,
  public.fleet_po_authorizations
FROM om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.fleet_account_policies,
  public.fleet_vehicle_pm_rules
TO om_app;

GRANT SELECT, INSERT, UPDATE ON public.fleet_portal_tokens TO om_app;
REVOKE DELETE ON public.fleet_portal_tokens FROM om_app;

GRANT SELECT, INSERT ON public.fleet_po_authorizations TO om_app;
REVOKE UPDATE, DELETE ON public.fleet_po_authorizations FROM om_app;

CREATE TRIGGER trg_fleet_po_authorizations_append_only
  BEFORE UPDATE OR DELETE ON public.fleet_po_authorizations
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ============================================================================
-- 7. SECURITY DEFINER Fleet Portal Token Resolver
-- ============================================================================
CREATE OR REPLACE FUNCTION public.resolve_fleet_portal_token(p_token_hash bytea)
RETURNS TABLE (
  token_id uuid,
  shop_id uuid,
  customer_id uuid,
  can_approve_estimates boolean,
  can_view_statements boolean,
  can_view_dot_compliance boolean,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    fpt.id AS token_id,
    fpt.shop_id,
    fpt.customer_id,
    fpt.can_approve_estimates,
    fpt.can_view_statements,
    fpt.can_view_dot_compliance,
    fpt.expires_at
  FROM public.fleet_portal_tokens fpt
  JOIN public.customers c
    ON c.id = fpt.customer_id
   AND c.shop_id = fpt.shop_id
  WHERE fpt.token_hash = p_token_hash
    AND fpt.revoked_at IS NULL
    AND fpt.expires_at > pg_catalog.now()
    AND (c.is_fleet = true OR c.customer_type = 'FLEET')
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_fleet_portal_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_fleet_portal_token(bytea) TO om_portal, om_app;
