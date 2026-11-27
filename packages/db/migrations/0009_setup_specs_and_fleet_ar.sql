-- OpenMechanic V1.8 — 0009_setup_specs_and_fleet_ar.sql
-- Universal First-Run /setup Bootstrap RPCs, Batch Payment Scope, Fleet AR Columns & Objective Vehicle Service Specs

-- ============================================================================
-- 1. Shops: Currency, Default Bays & Repair Data URL Template
-- ============================================================================

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS default_currency TEXT NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS bay_labels_jsonb JSONB NOT NULL DEFAULT '["Bay 1","Bay 2","Bay 3","Bay 4"]'::jsonb,
  ADD COLUMN IF NOT EXISTS repair_data_url_template TEXT;

-- ============================================================================
-- 2. Audited SECURITY DEFINER First-Run Bootstrap RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.bootstrap_status()
RETURNS TABLE (
  initialized boolean,
  shop_count integer,
  default_shop_name text,
  default_slug text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    EXISTS (SELECT 1 FROM public.organizations) AS initialized,
    (SELECT pg_catalog.count(*)::integer FROM public.shops) AS shop_count,
    (
      SELECT s.name
      FROM public.shops s
      ORDER BY (s.public_slug IS NULL) ASC, s.created_at ASC, s.id ASC
      LIMIT 1
    ) AS default_shop_name,
    (
      SELECT s.public_slug
      FROM public.shops s
      ORDER BY (s.public_slug IS NULL) ASC, s.created_at ASC, s.id ASC
      LIMIT 1
    ) AS default_slug;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_status() TO PUBLIC, om_portal, om_app;

CREATE OR REPLACE FUNCTION public.bootstrap_first_shop(
  p_shop_name text,
  p_public_slug text,
  p_phone text DEFAULT NULL,
  p_address text DEFAULT NULL,
  p_state_code text DEFAULT 'CA',
  p_compliance_profile text DEFAULT 'STANDARD',
  p_timezone text DEFAULT 'America/Los_Angeles',
  p_labor_rate_cents bigint DEFAULT 15000,
  p_tax_rate_bps integer DEFAULT 825,
  p_default_currency text DEFAULT 'USD',
  p_owner_email text DEFAULT '',
  p_owner_full_name text DEFAULT 'Shop Owner',
  p_owner_password_hash text DEFAULT ''
)
RETURNS TABLE (
  org_id uuid,
  shop_id uuid,
  user_id uuid,
  public_slug text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_id uuid;
  v_shop_id uuid;
  v_user_id uuid;
  v_owner_role_id uuid;
  v_role_code text;
  v_slug text;
  v_clean_name text;
  v_clean_email text;
  v_clean_state text;
  v_clean_profile text;
  v_clean_currency text;
  v_rate_ppm integer;
  v_labor_cents bigint;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('om:bootstrap_first_shop'));

  IF EXISTS (SELECT 1 FROM public.organizations) THEN
    RAISE EXCEPTION 'ALREADY_INITIALIZED';
  END IF;

  v_clean_name := NULLIF(pg_catalog.btrim(COALESCE(p_shop_name, '')), '');
  IF v_clean_name IS NULL THEN
    RAISE EXCEPTION 'SHOP_NAME_REQUIRED';
  END IF;

  v_clean_email := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_owner_email, '')));
  IF v_clean_email = '' THEN
    RAISE EXCEPTION 'OWNER_EMAIL_REQUIRED';
  END IF;

  IF NULLIF(pg_catalog.btrim(COALESCE(p_owner_password_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'OWNER_PASSWORD_HASH_REQUIRED';
  END IF;

  v_slug := pg_catalog.btrim(
    pg_catalog.regexp_replace(
      pg_catalog.lower(COALESCE(NULLIF(pg_catalog.btrim(p_public_slug), ''), v_clean_name)),
      '[^a-z0-9]+',
      '-',
      'g'
    ),
    '-'
  );
  IF v_slug = '' THEN
    v_slug := 'main-shop';
  END IF;

  v_clean_state := COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(COALESCE(p_state_code, ''))), ''), 'CA');
  v_clean_profile := CASE
    WHEN p_compliance_profile IN ('CA_BAR', 'FL_559', 'NY_82', 'STANDARD') THEN p_compliance_profile
    ELSE 'STANDARD'
  END;
  v_clean_currency := COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(COALESCE(p_default_currency, ''))), ''), 'USD');
  v_rate_ppm := LEAST(1000000, GREATEST(0, COALESCE(p_tax_rate_bps, 0) * 100));
  v_labor_cents := GREATEST(0, COALESCE(p_labor_rate_cents, 15000));

  -- Ensure canonical system roles exist
  FOREACH v_role_code IN ARRAY ARRAY['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER', 'TECH', 'BOOKKEEPER'] LOOP
    IF NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.shop_id IS NULL AND r.code = v_role_code) THEN
      INSERT INTO public.roles (shop_id, code, permissions_jsonb)
      VALUES (NULL, v_role_code, pg_catalog.jsonb_build_array(pg_catalog.lower(v_role_code) || ':*'));
    END IF;
  END LOOP;

  SELECT r.id INTO v_owner_role_id
  FROM public.roles r
  WHERE r.shop_id IS NULL AND r.code = 'OWNER'
  LIMIT 1;

  INSERT INTO public.organizations (name, slug, billing_tier)
  VALUES (v_clean_name, v_slug, 'SELF_HOSTED')
  RETURNING id INTO v_org_id;

  INSERT INTO public.shops (
    organization_id, name, phone, address, state_code, compliance_profile,
    timezone, public_slug, online_booking_enabled, default_currency, bay_labels_jsonb
  ) VALUES (
    v_org_id,
    v_clean_name,
    NULLIF(pg_catalog.btrim(COALESCE(p_phone, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_address, '')), ''),
    v_clean_state,
    v_clean_profile,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_timezone, '')), ''), 'America/Los_Angeles'),
    v_slug,
    true,
    v_clean_currency,
    '["Bay 1","Bay 2","Bay 3","Bay 4"]'::jsonb
  )
  RETURNING id INTO v_shop_id;

  INSERT INTO public.tax_jurisdiction_profiles (
    shop_id, name, parts_taxable, repair_labor_taxable, diag_labor_taxable,
    sublet_taxable, shop_supply_taxable, hazmat_taxable, core_taxable,
    refund_tax_on_core_return, tax_calculation_mode, combined_rate_ppm, is_default
  ) VALUES (
    v_shop_id, 'Default Shop Tax', true, false, false, false, false, false, false,
    true, 'BUCKET_HALF_UP', v_rate_ppm, true
  );

  INSERT INTO public.labor_matrices (
    shop_id, name, base_rate_cents, mode, tiers_jsonb, is_default
  ) VALUES (
    v_shop_id, 'Standard Retail Labor', v_labor_cents, 'FLAT', '[]'::jsonb, true
  );

  INSERT INTO public.parts_matrices (
    shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default
  ) VALUES (
    v_shop_id, 'Standard Parts Matrix', 'MULTIPLIER', 4000,
    '[{"minCostCents":0,"maxCostCents":10000000,"multiplierBps":18500}]'::jsonb, true
  );

  INSERT INTO public.users (
    organization_id, shop_id, email, password_hash, full_name, is_active
  ) VALUES (
    v_org_id,
    v_shop_id,
    v_clean_email,
    p_owner_password_hash,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_owner_full_name, '')), ''), 'Shop Owner'),
    true
  )
  RETURNING id INTO v_user_id;

  INSERT INTO public.user_shop_roles (shop_id, user_id, role_id)
  VALUES (v_shop_id, v_user_id, v_owner_role_id);

  RETURN QUERY SELECT v_org_id, v_shop_id, v_user_id, v_slug;
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_first_shop(
  text, text, text, text, text, text, text, bigint, integer, text, text, text, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_first_shop(
  text, text, text, text, text, text, text, bigint, integer, text, text, text, text
) TO om_portal, om_app;

-- ============================================================================
-- 3. Extend idempotency_keys.scope CHECK for BATCH_PAYMENT
-- ============================================================================

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I', c_name);
  END IF;
END
$$;

ALTER TABLE public.idempotency_keys
  ADD CONSTRAINT idempotency_keys_scope_check
  CHECK (scope IN ('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH', 'BATCH_PAYMENT'));

-- ============================================================================
-- 4. Fleet AR Columns on customers
-- ============================================================================

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS is_fleet BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS net_terms_days INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS credit_limit_cents BIGINT CHECK (credit_limit_cents IS NULL OR credit_limit_cents >= 0),
  ADD COLUMN IF NOT EXISTS billing_email TEXT,
  ADD COLUMN IF NOT EXISTS account_code TEXT;

UPDATE public.customers
SET is_fleet = (customer_type = 'FLEET'),
    net_terms_days = CASE WHEN payment_terms_days > 0 THEN payment_terms_days ELSE 30 END,
    credit_limit_cents = CASE WHEN fleet_credit_limit_cents > 0 THEN fleet_credit_limit_cents ELSE credit_limit_cents END,
    billing_email = COALESCE(billing_email, email)
WHERE customer_type = 'FLEET';

-- ============================================================================
-- 5. Objective Vehicle Mechanical Quick-Specs Table
-- ============================================================================

CREATE TABLE public.vehicle_service_specs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  engine TEXT,
  oil_viscosity TEXT,
  oil_capacity_quarts TEXT,
  oil_filter_part TEXT,
  drain_plug_torque_ft_lb INTEGER CHECK (drain_plug_torque_ft_lb IS NULL OR drain_plug_torque_ft_lb >= 0),
  lug_nut_torque_ft_lb INTEGER CHECK (lug_nut_torque_ft_lb IS NULL OR lug_nut_torque_ft_lb >= 0),
  tire_psi_front INTEGER CHECK (tire_psi_front IS NULL OR tire_psi_front >= 0),
  tire_psi_rear INTEGER CHECK (tire_psi_rear IS NULL OR tire_psi_rear >= 0),
  coolant_spec TEXT,
  spark_plug_gap_in TEXT,
  battery_bci_group TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to)
);

CREATE UNIQUE INDEX uq_vehicle_service_specs_ymm
  ON public.vehicle_service_specs (
    lower(make),
    lower(model),
    year_from,
    year_to,
    coalesce(lower(engine), '')
  );

CREATE INDEX idx_vehicle_service_specs_make_model
  ON public.vehicle_service_specs (lower(make), lower(model));

ALTER TABLE public.vehicle_service_specs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_service_specs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_auth_select ON public.vehicle_service_specs
  FOR SELECT TO om_app
  USING (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);

CREATE POLICY tenant_auth_insert ON public.vehicle_service_specs
  FOR INSERT TO om_app
  WITH CHECK (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);

CREATE POLICY tenant_auth_update ON public.vehicle_service_specs
  FOR UPDATE TO om_app
  USING (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL)
  WITH CHECK (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);

GRANT SELECT, INSERT, UPDATE ON public.vehicle_service_specs TO om_app;
REVOKE ALL ON public.vehicle_service_specs FROM om_portal;
