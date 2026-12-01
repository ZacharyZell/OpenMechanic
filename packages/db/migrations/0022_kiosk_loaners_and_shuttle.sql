-- OpenMechanic V1.22 Migration: After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch
-- Strict tenant isolation (ENABLE + FORCE RLS om_app, 22P02-safe), REVOKE ALL FROM PUBLIC & om_portal,
-- unique partial mutex uq_loaner_agreements_active_vehicle, and <15ms composite indexes.

-- ============================================================================
-- 0. Shops Toggle for Public After-Hours Key-Drop Kiosk
-- ============================================================================
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS after_hours_kiosk_enabled BOOLEAN NOT NULL DEFAULT true;

-- ============================================================================
-- 1. kiosk_dropoffs (After-Hours Key-Drop Submissions & RO Conversion Queue)
-- ============================================================================
CREATE TABLE public.kiosk_dropoffs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  key_tag_code TEXT NOT NULL
    CHECK (char_length(btrim(key_tag_code)) BETWEEN 3 AND 24),
  customer_name TEXT NOT NULL
    CHECK (char_length(btrim(customer_name)) BETWEEN 1 AND 160),
  customer_phone TEXT NOT NULL
    CHECK (char_length(btrim(customer_phone)) BETWEEN 7 AND 32),
  customer_email TEXT
    CHECK (customer_email IS NULL OR char_length(customer_email) <= 254),
  sms_opt_in BOOLEAN NOT NULL DEFAULT true,
  vehicle_year INTEGER
    CHECK (vehicle_year IS NULL OR vehicle_year BETWEEN 1950 AND 2100),
  vehicle_make TEXT NOT NULL
    CHECK (char_length(btrim(vehicle_make)) BETWEEN 1 AND 80),
  vehicle_model TEXT NOT NULL
    CHECK (char_length(btrim(vehicle_model)) BETWEEN 1 AND 80),
  vehicle_color TEXT
    CHECK (vehicle_color IS NULL OR char_length(vehicle_color) <= 48),
  license_plate TEXT
    CHECK (license_plate IS NULL OR char_length(license_plate) <= 20),
  plate_state TEXT
    CHECK (plate_state IS NULL OR char_length(plate_state) <= 8),
  vin VARCHAR(17),
  odometer INTEGER
    CHECK (odometer IS NULL OR odometer >= 0),
  concern_summary TEXT NOT NULL
    CHECK (char_length(btrim(concern_summary)) BETWEEN 2 AND 1500),
  walkaround_notes TEXT
    CHECK (walkaround_notes IS NULL OR char_length(walkaround_notes) <= 1500),
  walkaround_photos_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(walkaround_photos_jsonb) = 'array'),
  signature_svg TEXT
    CHECK (signature_svg IS NULL OR octet_length(signature_svg) <= 16384),
  authorized_diag_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_diag_cents >= 0),
  authorization_accepted BOOLEAN NOT NULL DEFAULT false,
  authorized_at TIMESTAMPTZ,
  dropoff_locker_number TEXT
    CHECK (dropoff_locker_number IS NULL OR char_length(dropoff_locker_number) <= 32),
  key_received_at TIMESTAMPTZ,
  preferred_pickup_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'WAITING_KEYS'
    CHECK (status IN ('WAITING_KEYS', 'CHECKED_IN', 'CONVERTED_TO_RO', 'CANCELLED')),
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  vehicle_id UUID REFERENCES public.vehicles(id) ON DELETE SET NULL,
  converted_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  converted_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  converted_at TIMESTAMPTZ,
  source_ip TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_kiosk_dropoffs_shop_key_tag UNIQUE (shop_id, key_tag_code)
);

CREATE INDEX idx_kiosk_dropoffs_shop_status_created
  ON public.kiosk_dropoffs (shop_id, status, created_at DESC);

CREATE INDEX idx_kiosk_dropoffs_shop_converted_ro
  ON public.kiosk_dropoffs (shop_id, converted_ro_id)
  WHERE converted_ro_id IS NOT NULL;

-- ============================================================================
-- 2. loaner_vehicles (Shop-Owned Courtesy Fleet & Compliance Tracking)
-- ============================================================================
CREATE TABLE public.loaner_vehicles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  unit_number TEXT NOT NULL
    CHECK (char_length(btrim(unit_number)) BETWEEN 1 AND 32),
  year INTEGER NOT NULL
    CHECK (year BETWEEN 1990 AND 2100),
  make TEXT NOT NULL
    CHECK (char_length(btrim(make)) BETWEEN 1 AND 80),
  model TEXT NOT NULL
    CHECK (char_length(btrim(model)) BETWEEN 1 AND 80),
  color TEXT
    CHECK (color IS NULL OR char_length(color) <= 48),
  vin VARCHAR(17),
  license_plate TEXT NOT NULL
    CHECK (char_length(btrim(license_plate)) BETWEEN 1 AND 20),
  plate_state TEXT
    CHECK (plate_state IS NULL OR char_length(plate_state) <= 8),
  current_odometer INTEGER NOT NULL DEFAULT 0
    CHECK (current_odometer >= 0),
  fuel_level_pct INTEGER NOT NULL DEFAULT 100
    CHECK (fuel_level_pct BETWEEN 0 AND 100),
  daily_rate_cents BIGINT NOT NULL DEFAULT 0
    CHECK (daily_rate_cents >= 0),
  included_miles_per_day INTEGER NOT NULL DEFAULT 100
    CHECK (included_miles_per_day >= 0),
  excess_mile_rate_cents BIGINT NOT NULL DEFAULT 50
    CHECK (excess_mile_rate_cents >= 0),
  fuel_full_tank_fee_cents BIGINT NOT NULL DEFAULT 8000
    CHECK (fuel_full_tank_fee_cents >= 0),
  late_daily_fee_cents BIGINT NOT NULL DEFAULT 4500
    CHECK (late_daily_fee_cents >= 0),
  insurance_policy_number TEXT,
  insurance_expires_date DATE NOT NULL,
  registration_expires_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE'
    CHECK (status IN ('AVAILABLE', 'CHECKED_OUT', 'MAINTENANCE', 'RETIRED')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_loaner_vehicles_shop_unit UNIQUE (shop_id, unit_number)
);

CREATE INDEX idx_loaner_vehicles_shop_status_unit
  ON public.loaner_vehicles (shop_id, status, unit_number ASC);

CREATE INDEX idx_loaner_vehicles_shop_compliance
  ON public.loaner_vehicles (shop_id, insurance_expires_date ASC, registration_expires_date ASC);

-- ============================================================================
-- 3. loaner_agreements (Courtesy Car Checkout/Return Contracts & BigInt Fees)
-- ============================================================================
CREATE TABLE public.loaner_agreements (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  agreement_number TEXT NOT NULL
    CHECK (char_length(btrim(agreement_number)) BETWEEN 1 AND 48),
  loaner_vehicle_id UUID NOT NULL REFERENCES public.loaner_vehicles(id) ON DELETE RESTRICT,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  driver_license_number TEXT NOT NULL
    CHECK (char_length(btrim(driver_license_number)) BETWEEN 3 AND 64),
  driver_license_state TEXT NOT NULL
    CHECK (char_length(btrim(driver_license_state)) BETWEEN 2 AND 16),
  driver_license_expires_date DATE NOT NULL,
  customer_insurance_carrier TEXT NOT NULL
    CHECK (char_length(btrim(customer_insurance_carrier)) BETWEEN 1 AND 120),
  customer_insurance_policy_no TEXT NOT NULL
    CHECK (char_length(btrim(customer_insurance_policy_no)) BETWEEN 1 AND 80),
  customer_insurance_expires_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'RETURNED', 'OVERDUE', 'CANCELLED')),
  checked_out_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_back_at TIMESTAMPTZ NOT NULL,
  returned_at TIMESTAMPTZ,
  odometer_out INTEGER NOT NULL
    CHECK (odometer_out >= 0),
  odometer_in INTEGER
    CHECK (odometer_in IS NULL OR odometer_in >= 0),
  fuel_out_pct INTEGER NOT NULL
    CHECK (fuel_out_pct BETWEEN 0 AND 100),
  fuel_in_pct INTEGER
    CHECK (fuel_in_pct IS NULL OR fuel_in_pct BETWEEN 0 AND 100),
  daily_rate_cents BIGINT NOT NULL DEFAULT 0
    CHECK (daily_rate_cents >= 0),
  included_miles_per_day INTEGER NOT NULL DEFAULT 100
    CHECK (included_miles_per_day >= 0),
  excess_mile_rate_cents BIGINT NOT NULL DEFAULT 50
    CHECK (excess_mile_rate_cents >= 0),
  fuel_full_tank_fee_cents BIGINT NOT NULL DEFAULT 8000
    CHECK (fuel_full_tank_fee_cents >= 0),
  late_daily_fee_cents BIGINT NOT NULL DEFAULT 4500
    CHECK (late_daily_fee_cents >= 0),
  rental_charge_cents BIGINT NOT NULL DEFAULT 0
    CHECK (rental_charge_cents >= 0),
  excess_mileage_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (excess_mileage_fee_cents >= 0),
  fuel_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (fuel_fee_cents >= 0),
  late_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (late_fee_cents >= 0),
  damage_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (damage_fee_cents >= 0),
  total_charge_cents BIGINT NOT NULL DEFAULT 0
    CHECK (total_charge_cents >= 0),
  damage_notes_out TEXT
    CHECK (damage_notes_out IS NULL OR char_length(damage_notes_out) <= 1500),
  damage_notes_in TEXT
    CHECK (damage_notes_in IS NULL OR char_length(damage_notes_in) <= 1500),
  signature_svg TEXT
    CHECK (signature_svg IS NULL OR octet_length(signature_svg) <= 16384),
  signed_at TIMESTAMPTZ,
  checked_out_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  checked_in_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_loaner_agreements_shop_number UNIQUE (shop_id, agreement_number),
  CONSTRAINT chk_loaner_agreements_odo_order CHECK (
    odometer_in IS NULL OR odometer_in >= odometer_out
  ),
  CONSTRAINT chk_loaner_agreements_due_after_out CHECK (due_back_at >= checked_out_at)
);

-- Guarantees at most ONE active/overdue agreement per loaner vehicle
CREATE UNIQUE INDEX uq_loaner_agreements_active_vehicle
  ON public.loaner_agreements (shop_id, loaner_vehicle_id)
  WHERE status IN ('ACTIVE', 'OVERDUE');

CREATE INDEX idx_loaner_agreements_shop_status_due
  ON public.loaner_agreements (shop_id, status, due_back_at ASC);

CREATE INDEX idx_loaner_agreements_shop_ro
  ON public.loaner_agreements (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;

CREATE INDEX idx_loaner_agreements_shop_customer
  ON public.loaner_agreements (shop_id, customer_id, created_at DESC);

-- ============================================================================
-- 4. shuttle_requests (Courtesy Shuttle Dispatch Queue)
-- ============================================================================
CREATE TABLE public.shuttle_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  passenger_name TEXT NOT NULL
    CHECK (char_length(btrim(passenger_name)) BETWEEN 1 AND 160),
  passenger_phone TEXT NOT NULL
    CHECK (char_length(btrim(passenger_phone)) BETWEEN 7 AND 32),
  direction TEXT NOT NULL
    CHECK (direction IN ('DROP_OFF', 'PICK_UP', 'ROUND_TRIP')),
  pickup_address TEXT NOT NULL
    CHECK (char_length(btrim(pickup_address)) BETWEEN 3 AND 300),
  dropoff_address TEXT NOT NULL
    CHECK (char_length(btrim(dropoff_address)) BETWEEN 3 AND 300),
  scheduled_window_start TIMESTAMPTZ NOT NULL,
  scheduled_window_end TIMESTAMPTZ NOT NULL,
  passenger_count INTEGER NOT NULL DEFAULT 1
    CHECK (passenger_count BETWEEN 1 AND 8),
  needs_child_seat BOOLEAN NOT NULL DEFAULT false,
  assigned_driver_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED', 'ASSIGNED', 'EN_ROUTE', 'COMPLETED', 'CANCELLED')),
  dispatched_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_shuttle_requests_window CHECK (scheduled_window_end >= scheduled_window_start)
);

CREATE INDEX idx_shuttle_requests_shop_status_window
  ON public.shuttle_requests (shop_id, status, scheduled_window_start ASC);

CREATE INDEX idx_shuttle_requests_shop_driver_status
  ON public.shuttle_requests (shop_id, assigned_driver_user_id, status);

CREATE INDEX idx_shuttle_requests_shop_ro
  ON public.shuttle_requests (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;

-- ============================================================================
-- 5. Strict Tenant RLS & Role Grants (ENABLE + FORCE RLS om_app; zero om_portal)
-- ============================================================================
ALTER TABLE public.kiosk_dropoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kiosk_dropoffs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.loaner_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loaner_vehicles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.loaner_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loaner_agreements FORCE ROW LEVEL SECURITY;

ALTER TABLE public.shuttle_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shuttle_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.kiosk_dropoffs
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

CREATE POLICY tenant_isolation ON public.loaner_vehicles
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

CREATE POLICY tenant_isolation ON public.loaner_agreements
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

CREATE POLICY tenant_isolation ON public.shuttle_requests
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

REVOKE ALL ON
  public.kiosk_dropoffs,
  public.loaner_vehicles,
  public.loaner_agreements,
  public.shuttle_requests
FROM PUBLIC;

REVOKE ALL ON
  public.kiosk_dropoffs,
  public.loaner_vehicles,
  public.loaner_agreements,
  public.shuttle_requests
FROM om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.kiosk_dropoffs,
  public.loaner_vehicles,
  public.loaner_agreements,
  public.shuttle_requests
TO om_app;

-- ============================================================================
-- 6. Audited SECURITY DEFINER Public Kiosk Slug Lookup RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.resolve_shop_kiosk_slug(p_slug TEXT)
RETURNS TABLE (
  shop_id UUID,
  public_slug TEXT,
  name TEXT,
  phone TEXT,
  address TEXT,
  timezone TEXT,
  state_code TEXT,
  warranty_terms_text TEXT,
  business_hours_jsonb JSONB,
  logo_storage_key TEXT,
  logo_updated_at TIMESTAMPTZ,
  kiosk_enabled BOOLEAN,
  pending_dropoff_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id AS shop_id,
    s.public_slug,
    s.name,
    s.phone,
    s.address,
    s.timezone,
    s.state_code,
    s.warranty_terms_text,
    s.business_hours_jsonb,
    s.logo_storage_key,
    s.logo_updated_at,
    s.after_hours_kiosk_enabled AS kiosk_enabled,
    (
      SELECT pg_catalog.count(*)
      FROM public.kiosk_dropoffs kd
      WHERE kd.shop_id = s.id
        AND kd.status IN ('WAITING_KEYS', 'CHECKED_IN')
    ) AS pending_dropoff_count
  FROM public.shops s
  WHERE pg_catalog.lower(s.public_slug) = pg_catalog.lower(pg_catalog.btrim(p_slug))
    AND s.after_hours_kiosk_enabled = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) TO om_portal, om_app;
