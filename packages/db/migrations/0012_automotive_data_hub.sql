-- OpenMechanic V1.12 Migration: Automotive Data Hub, NHTSA Bulk TSBs,
-- Objective Maintenance Intervals & Partner-Gated Wholesaler Punchout

-- ============================================================================
-- 1. Extend vehicle_service_specs & purchase_orders
-- ============================================================================

ALTER TABLE public.vehicle_service_specs
  ADD COLUMN IF NOT EXISTS transmission_fluid_spec TEXT,
  ADD COLUMN IF NOT EXISTS brake_fluid_spec TEXT,
  ADD COLUMN IF NOT EXISTS fuel_type TEXT;

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS is_sandbox BOOLEAN NOT NULL DEFAULT false;

-- ============================================================================
-- 2. Extend idempotency_keys.scope CHECK (preserve all 7 existing + V1.12)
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
  CHECK (scope IN (
    'PO_SUBMIT',
    'MARKETPLACE_ORDER',
    'PAYMENT',
    'PORTAL_AUTH',
    'BATCH_PAYMENT',
    'CAMPAIGN_SEND',
    'PROMO_REDEEM',
    'WHOLESALER_CART_IMPORT'
  ));

-- ============================================================================
-- 3. Extend shop_integrations.provider CHECK (preserve 7 existing + 3 labor adapters)
-- ============================================================================

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.shop_integrations'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%twilio%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.shop_integrations DROP CONSTRAINT %I', c_name);
  END IF;
END
$$;

ALTER TABLE public.shop_integrations
  ADD CONSTRAINT shop_integrations_provider_check
  CHECK (lower(provider) IN (
    'twilio',
    'stripe',
    'partstech',
    'worldpac',
    'nexpart',
    'carfax',
    'smtp',
    'motor_daas',
    'autodata',
    'haynespro'
  ));

-- ============================================================================
-- 4. Five New V1.12 Tables
-- ============================================================================

-- 4.1 Objective Vehicle Maintenance Schedules (global defaults shop_id IS NULL + shop overrides)
CREATE TABLE public.vehicle_maintenance_schedules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES shops(id) ON DELETE CASCADE,
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  engine TEXT,
  fuel_type TEXT,
  service_code TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'MAINTENANCE',
  interval_miles INTEGER CHECK (interval_miles IS NULL OR interval_miles > 0),
  interval_months INTEGER CHECK (interval_months IS NULL OR interval_months > 0),
  is_severe_duty BOOLEAN NOT NULL DEFAULT false,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to),
  CHECK (interval_miles IS NOT NULL OR interval_months IS NOT NULL)
);

CREATE UNIQUE INDEX uq_vehicle_maintenance_schedules_key
  ON public.vehicle_maintenance_schedules (
    coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(make),
    lower(model),
    coalesce(year_from, 0),
    coalesce(year_to, 0),
    coalesce(lower(fuel_type), ''),
    coalesce(lower(engine), ''),
    service_code,
    is_severe_duty
  );

CREATE INDEX idx_vehicle_maintenance_schedules_ymm
  ON public.vehicle_maintenance_schedules (lower(make), lower(model), year_from, year_to);

-- 4.2 Public-Domain NHTSA ODI TSB Records (Zero Tenant PII)
CREATE TABLE public.nhtsa_tsb_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  tsb_id TEXT NOT NULL,
  nhtsa_id TEXT,
  document_id TEXT,
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  model_year INTEGER CHECK (model_year IS NULL OR (model_year >= 1900 AND model_year <= 2100)),
  component TEXT,
  summary TEXT NOT NULL,
  issue_date TEXT,
  mfr_comm_type TEXT,
  source_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_nhtsa_tsb_records_natural_key
  ON public.nhtsa_tsb_records (
    lower(make),
    lower(model),
    coalesce(model_year, 0),
    tsb_id,
    coalesce(nhtsa_id, '')
  );

CREATE INDEX idx_nhtsa_tsb_records_ymm
  ON public.nhtsa_tsb_records (lower(make), lower(model), model_year);

CREATE INDEX idx_nhtsa_tsb_records_summary_trgm
  ON public.nhtsa_tsb_records USING GIN (summary gin_trgm_ops);

-- 4.3 Public-Domain NHTSA Recall Cache (Zero Tenant PII)
CREATE TABLE public.nhtsa_recall_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  model_year INTEGER NOT NULL CHECK (model_year >= 1900 AND model_year <= 2100),
  campaign_number TEXT NOT NULL,
  component TEXT NOT NULL,
  summary TEXT NOT NULL,
  consequence TEXT,
  remedy TEXT,
  report_received_date TEXT,
  park_it BOOLEAN NOT NULL DEFAULT false,
  park_outside BOOLEAN NOT NULL DEFAULT false,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_nhtsa_recall_records_ymm_campaign
  ON public.nhtsa_recall_records (lower(make), lower(model), model_year, campaign_number);

CREATE INDEX idx_nhtsa_recall_records_ymm
  ON public.nhtsa_recall_records (lower(make), lower(model), model_year);

-- 4.4 NHTSA ODI Sync Run Audit Trail
CREATE TABLE public.nhtsa_sync_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES shops(id) ON DELETE CASCADE,
  triggered_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  feed_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  total_lines_read INTEGER NOT NULL DEFAULT 0 CHECK (total_lines_read >= 0),
  parsed_count INTEGER NOT NULL DEFAULT 0 CHECK (parsed_count >= 0),
  upserted_count INTEGER NOT NULL DEFAULT 0 CHECK (upserted_count >= 0),
  skipped_malformed_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_malformed_count >= 0),
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX idx_nhtsa_sync_runs_started
  ON public.nhtsa_sync_runs (started_at DESC);

-- 4.5 Partner-Gated Wholesaler Punchout Sessions (Strictly Tenant-Scoped)
CREATE TABLE public.wholesaler_punchout_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('partstech', 'nexpart', 'worldpac')),
  mode TEXT NOT NULL DEFAULT 'LIVE' CHECK (mode IN ('LIVE', 'SANDBOX')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IMPORTED', 'EXPIRED', 'CANCELLED')),
  session_token TEXT NOT NULL,
  launch_url TEXT,
  callback_url TEXT,
  vin VARCHAR(17),
  year INTEGER,
  make TEXT,
  model TEXT,
  cart_items_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  imported_po_id UUID REFERENCES purchase_orders(id) ON DELETE SET NULL,
  idempotency_key TEXT,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  imported_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_wholesaler_punchout_sessions_shop_created
  ON public.wholesaler_punchout_sessions (shop_id, created_at DESC);

CREATE INDEX idx_wholesaler_punchout_sessions_shop_ro
  ON public.wholesaler_punchout_sessions (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;

-- ============================================================================
-- 5. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & om_portal Revocation
-- ============================================================================

-- A. vehicle_maintenance_schedules
ALTER TABLE public.vehicle_maintenance_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_maintenance_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_auth_select ON public.vehicle_maintenance_schedules
  FOR SELECT TO om_app
  USING (
    NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
    AND (shop_id IS NULL OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  );
CREATE POLICY tenant_isolation_insert ON public.vehicle_maintenance_schedules
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_update ON public.vehicle_maintenance_schedules
  FOR UPDATE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_delete ON public.vehicle_maintenance_schedules
  FOR DELETE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicle_maintenance_schedules TO om_app;
REVOKE ALL ON public.vehicle_maintenance_schedules FROM om_portal;

-- B. nhtsa_tsb_records & nhtsa_recall_records
DO $$
DECLARE
  tbl TEXT;
  public_catalog_tables TEXT[] := ARRAY['nhtsa_tsb_records', 'nhtsa_recall_records'];
BEGIN
  FOREACH tbl IN ARRAY public_catalog_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_select ON public.%I FOR SELECT TO om_app
        USING (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_insert ON public.%I FOR INSERT TO om_app
        WITH CHECK (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_update ON public.%I FOR UPDATE TO om_app
        USING (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL)
        WITH CHECK (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END
$$;

-- C. nhtsa_sync_runs
ALTER TABLE public.nhtsa_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nhtsa_sync_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_auth_select ON public.nhtsa_sync_runs
  FOR SELECT TO om_app
  USING (
    NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
    AND (shop_id IS NULL OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  );
CREATE POLICY tenant_isolation_insert ON public.nhtsa_sync_runs
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_update ON public.nhtsa_sync_runs
  FOR UPDATE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON public.nhtsa_sync_runs TO om_app;
REVOKE ALL ON public.nhtsa_sync_runs FROM om_portal;

-- D. wholesaler_punchout_sessions
ALTER TABLE public.wholesaler_punchout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wholesaler_punchout_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.wholesaler_punchout_sessions
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.wholesaler_punchout_sessions TO om_app;
REVOKE ALL ON public.wholesaler_punchout_sessions FROM om_portal;
