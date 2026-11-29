-- OpenMechanic V1.13 Migration: Stockroom Inventory, Cycle Counts, Tire/DOT,
-- QBO Two-Way Sync, Stripe Terminal Tap-to-Pay, Live 2-Way SMS Inbox & Scheduled NHTSA Sync

-- ============================================================================
-- 1. Extend existing inventory_items, customers, customer_messages & vehicle_service_specs
-- ============================================================================

ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'PART'
    CHECK (category IN ('PART', 'TIRE', 'FLUID', 'SUPPLY', 'BATTERY', 'CORE')),
  ADD COLUMN IF NOT EXISTS part_condition TEXT NOT NULL DEFAULT 'NEW_AFTERMARKET'
    CHECK (part_condition IN ('NEW_OEM', 'NEW_AFTERMARKET', 'REMAN', 'USED', 'CUSTOMER_SUPPLIED')),
  ADD COLUMN IF NOT EXISTS tire_size TEXT,
  ADD COLUMN IF NOT EXISTS is_tire BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS preferred_vendor_id UUID REFERENCES public.vendors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_counted_at TIMESTAMPTZ;

ALTER TABLE public.inventory_items
  ADD CONSTRAINT inventory_items_qty_on_hand_nonneg CHECK (qty_on_hand >= 0),
  ADD CONSTRAINT inventory_items_qty_reserved_nonneg CHECK (qty_reserved >= 0),
  ADD CONSTRAINT inventory_items_qty_available_nonneg CHECK (qty_on_hand >= qty_reserved);

CREATE INDEX IF NOT EXISTS idx_inventory_items_shop_bin
  ON public.inventory_items (shop_id, bin_location, sku);

CREATE INDEX IF NOT EXISTS idx_inventory_items_shop_low_stock
  ON public.inventory_items (shop_id, reorder_point)
  WHERE (qty_on_hand - qty_reserved) <= reorder_point;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS sms_opted_out_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sms_opt_out BOOLEAN GENERATED ALWAYS AS (
    NOT sms_opt_in OR sms_opted_out_at IS NOT NULL
  ) STORED;

ALTER TABLE public.customer_messages
  ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT 'LOCAL'
    CHECK (delivery_status IN ('LOCAL', 'QUEUED', 'SENT', 'DELIVERED', 'FAILED')),
  ADD COLUMN IF NOT EXISTS delivery_error TEXT;

CREATE INDEX IF NOT EXISTS idx_customer_messages_shop_cust_created
  ON public.customer_messages (shop_id, customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_customer_messages_shop_unread
  ON public.customer_messages (shop_id, created_at DESC)
  WHERE direction = 'INBOUND' AND read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_sort
  ON public.vehicle_service_specs (lower(make), lower(model), year_to DESC NULLS LAST, lower(coalesce(engine, '')));

CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_make_trgm
  ON public.vehicle_service_specs USING GIN (make gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_model_trgm
  ON public.vehicle_service_specs USING GIN (model gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_vehicle_service_specs_engine_trgm
  ON public.vehicle_service_specs USING GIN (coalesce(engine, '') gin_trgm_ops);

-- ============================================================================
-- 2. Extend shop_integrations.provider (11) & idempotency_keys.scope (10)
-- ============================================================================

DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.shop_integrations'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%twilio%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.shop_integrations DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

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
    'haynespro',
    'quickbooks'
  ));

DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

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
    'TERMINAL_COLLECT'
  ));

-- ============================================================================
-- 3. Four New V1.13 Tables
-- ============================================================================

-- 3.1 Immutable Stockroom Movement Ledger
CREATE TABLE public.inventory_movements (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  inventory_item_id UUID NOT NULL REFERENCES public.inventory_items(id) ON DELETE RESTRICT,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  ro_line_item_id UUID REFERENCES public.line_items(id) ON DELETE SET NULL,
  po_id UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  movement_type TEXT NOT NULL CHECK (
    movement_type IN (
      'OPENING_BALANCE',
      'RECEIVE_PO',
      'RO_RESERVE',
      'RO_RELEASE',
      'RO_CONSUME',
      'CYCLE_COUNT',
      'ADJUSTMENT'
    )
  ),
  qty_delta NUMERIC(10,4) NOT NULL,
  qty_after NUMERIC(10,4) NOT NULL CHECK (qty_after >= 0),
  reserved_after NUMERIC(10,4) NOT NULL DEFAULT 0.0000 CHECK (reserved_after >= 0),
  unit_cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
  value_delta_cents BIGINT NOT NULL DEFAULT 0,
  bin_location TEXT,
  reason TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_inventory_movements_shop_item_created
  ON public.inventory_movements (shop_id, inventory_item_id, created_at DESC);

CREATE INDEX idx_inventory_movements_shop_ro
  ON public.inventory_movements (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;

-- 3.2 Tire DOT TIN Registrations (49 CFR § 574.5) & TPMS Relearn
CREATE TABLE public.tire_dot_registrations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  inventory_item_id UUID REFERENCES public.inventory_items(id) ON DELETE SET NULL,
  position TEXT NOT NULL CHECK (position IN ('FL', 'FR', 'RL', 'RR', 'SPARE')),
  dot_tin TEXT NOT NULL CHECK (dot_tin ~ '^[A-Z0-9]{4,9}(0[1-9]|[1-4][0-9]|5[0-3])[0-9]{2}$'),
  plant_code TEXT NOT NULL,
  date_code_wwyy CHAR(4) NOT NULL,
  manufactured_week SMALLINT NOT NULL CHECK (manufactured_week BETWEEN 1 AND 53),
  manufactured_year SMALLINT NOT NULL CHECK (manufactured_year BETWEEN 2000 AND 2099),
  tire_brand TEXT,
  tire_model TEXT,
  tire_size TEXT,
  tread_depth_32nds NUMERIC(4,1) CHECK (tread_depth_32nds IS NULL OR (tread_depth_32nds >= 0 AND tread_depth_32nds <= 32)),
  mounted_odometer INTEGER CHECK (mounted_odometer IS NULL OR mounted_odometer >= 0),
  road_hazard_enrolled BOOLEAN NOT NULL DEFAULT false,
  road_hazard_expires_at TIMESTAMPTZ,
  road_hazard_max_miles INTEGER CHECK (road_hazard_max_miles IS NULL OR road_hazard_max_miles > 0),
  tpms_sensor_id TEXT,
  tpms_relearn_mode TEXT NOT NULL DEFAULT 'OBD_TOOL'
    CHECK (tpms_relearn_mode IN ('AUTO_DRIVE', 'OBD_TOOL', 'STATIONARY', 'INDIRECT_ABS')),
  tpms_reset_notes TEXT,
  registration_status TEXT NOT NULL DEFAULT 'REGISTERED'
    CHECK (registration_status IN ('REGISTERED', 'SUBMITTED', 'RETIRED')),
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tire_dot_registrations_shop_vehicle
  ON public.tire_dot_registrations (shop_id, vehicle_id, position, created_at DESC);

CREATE INDEX idx_tire_dot_registrations_shop_dot
  ON public.tire_dot_registrations (shop_id, dot_tin);

-- 3.3 QBO Two-Way Sync Audit & Idempotency Mapping
CREATE TABLE public.accounting_sync_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'quickbooks' CHECK (provider IN ('quickbooks')),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('INVOICE', 'PAYMENT', 'BILL')),
  local_entity_id UUID NOT NULL,
  external_id TEXT,
  sync_token TEXT,
  mode TEXT NOT NULL DEFAULT 'LIVE' CHECK (mode IN ('LIVE', 'SANDBOX')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SYNCED', 'FAILED')),
  payload_sha256 TEXT NOT NULL,
  last_error TEXT,
  synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, provider, entity_type, local_entity_id)
);

CREATE INDEX idx_accounting_sync_records_shop_status
  ON public.accounting_sync_records (shop_id, provider, status, updated_at DESC);

-- 3.4 Scheduled NHTSA ODI Background Sync
CREATE TABLE public.nhtsa_sync_schedules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  feed_url TEXT NOT NULL CHECK (feed_url LIKE 'https://static.nhtsa.gov/odi/ffdd/%'),
  interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 60 AND interval_minutes <= 43200),
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  last_run_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sync_run_id UUID REFERENCES public.nhtsa_sync_runs(id) ON DELETE SET NULL,
  last_status TEXT CHECK (last_status IS NULL OR last_status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_nhtsa_sync_schedules_scope
  ON public.nhtsa_sync_schedules (coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid), feed_url);

CREATE INDEX idx_nhtsa_sync_schedules_due
  ON public.nhtsa_sync_schedules (next_run_at ASC)
  WHERE is_enabled = true;

-- ============================================================================
-- 4. Mandatory ENABLE + FORCE ROW LEVEL SECURITY, Immutability & om_portal Isolation
-- ============================================================================

-- A. tire_dot_registrations & accounting_sync_records
DO $$
DECLARE
  tbl TEXT;
  strict_tables TEXT[] := ARRAY['tire_dot_registrations', 'accounting_sync_records'];
BEGIN
  FOREACH tbl IN ARRAY strict_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation ON public.%I FOR ALL TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END $$;

-- B. inventory_movements (Immutable append-only ledger: REVOKE UPDATE, DELETE FROM om_app)
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_select ON public.inventory_movements
  FOR SELECT TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation_insert ON public.inventory_movements
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT ON public.inventory_movements TO om_app;
REVOKE UPDATE, DELETE ON public.inventory_movements FROM om_app;
REVOKE ALL ON public.inventory_movements FROM om_portal;

-- C. nhtsa_sync_schedules
ALTER TABLE public.nhtsa_sync_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nhtsa_sync_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_auth_select ON public.nhtsa_sync_schedules
  FOR SELECT TO om_app
  USING (
    NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
    AND (shop_id IS NULL OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  );

CREATE POLICY tenant_isolation_insert ON public.nhtsa_sync_schedules
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation_update ON public.nhtsa_sync_schedules
  FOR UPDATE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation_delete ON public.nhtsa_sync_schedules
  FOR DELETE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.nhtsa_sync_schedules TO om_app;
REVOKE ALL ON public.nhtsa_sync_schedules FROM om_portal;
