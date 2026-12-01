-- OpenMechanic V1.19 Migration: OBD-II Scan Sessions & Tenant Plate-to-VIN Cache
-- Strict tenant isolation (ENABLE + FORCE RLS), append-only scan history, <15ms composite indexes.

-- ============================================================================
-- 1. obd_scan_sessions
-- ============================================================================
CREATE TABLE public.obd_scan_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE CASCADE,
  inspection_id UUID NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  scanned_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  scan_phase TEXT NOT NULL
    CHECK (scan_phase IN ('PRE_SCAN', 'DIAGNOSTIC', 'POST_SCAN')),
  transport_type TEXT NOT NULL
    CHECK (transport_type IN ('ANDROID_SPP', 'WEB_BLE', 'SIMULATOR', 'MANUAL_PASTE')),
  adapter_name TEXT,
  protocol_name TEXT,
  ecu_vin VARCHAR(17),
  vin_match_status TEXT NOT NULL DEFAULT 'NOT_AVAILABLE'
    CHECK (vin_match_status IN ('MATCH', 'MISMATCH', 'VEHICLE_VIN_MISSING', 'NOT_AVAILABLE')),
  battery_voltage_mv INTEGER
    CHECK (battery_voltage_mv IS NULL OR (battery_voltage_mv >= 0 AND battery_voltage_mv <= 60000)),
  odometer_km INTEGER
    CHECK (odometer_km IS NULL OR (odometer_km >= 0 AND odometer_km <= 5000000)),
  mil_on BOOLEAN NOT NULL DEFAULT false,
  confirmed_dtc_count INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_dtc_count >= 0),
  readiness_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(readiness_jsonb) = 'object'),
  freeze_frame_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(freeze_frame_jsonb) = 'object'),
  dtcs_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(dtcs_jsonb) = 'array'),
  raw_summary_text TEXT
    CHECK (raw_summary_text IS NULL OR char_length(raw_summary_text) <= 16384),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_obd_scan_sessions_shop_insp_created
  ON public.obd_scan_sessions (shop_id, inspection_id, created_at DESC);

CREATE INDEX idx_obd_scan_sessions_shop_ro_created
  ON public.obd_scan_sessions (shop_id, ro_id, created_at DESC);

CREATE INDEX idx_obd_scan_sessions_shop_vehicle_created
  ON public.obd_scan_sessions (shop_id, vehicle_id, created_at DESC);

-- ============================================================================
-- 2. Extend inspection_dtcs for Mode 0A ('PERMANENT') & Scan Session Lineage
-- ============================================================================
DO $$
DECLARE
  chk_name TEXT;
BEGIN
  SELECT conname INTO chk_name
  FROM pg_constraint
  WHERE conrelid = 'public.inspection_dtcs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%status%';

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.inspection_dtcs DROP CONSTRAINT %I;', chk_name);
  END IF;
END
$$;

ALTER TABLE public.inspection_dtcs
  ADD CONSTRAINT chk_inspection_dtcs_status
  CHECK (status IN ('ACTIVE', 'PENDING', 'PERMANENT', 'HISTORY', 'CLEARED'));

ALTER TABLE public.inspection_dtcs
  ADD COLUMN IF NOT EXISTS last_scan_session_id UUID
    REFERENCES public.obd_scan_sessions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS freeze_frame_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ============================================================================
-- 3. plate_lookup_cache (Strictly Tenant-Scoped Plate-to-VIN Cache)
-- ============================================================================
CREATE TABLE public.plate_lookup_cache (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  state_code TEXT NOT NULL CHECK (state_code ~ '^[A-Z]{2}$'),
  plate_normalized TEXT NOT NULL CHECK (char_length(plate_normalized) BETWEEN 2 AND 10),
  provider TEXT NOT NULL,
  vin VARCHAR(17) NOT NULL,
  vin_check_digit_valid BOOLEAN NOT NULL DEFAULT false,
  year INTEGER,
  make TEXT,
  model TEXT,
  trim TEXT,
  engine TEXT,
  transmission TEXT,
  drivetrain TEXT,
  commercial_payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(commercial_payload_jsonb) = 'object'),
  nhtsa_decode_jsonb JSONB,
  safety_alerts_jsonb JSONB,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, state_code, plate_normalized)
);

CREATE INDEX idx_plate_lookup_cache_shop_plate_exp
  ON public.plate_lookup_cache (shop_id, state_code, plate_normalized, expires_at DESC);

CREATE INDEX idx_vehicles_shop_plate_norm
  ON public.vehicles (
    shop_id,
    upper(plate_state),
    upper(regexp_replace(license_plate, '[^A-Za-z0-9]', '', 'g'))
  )
  WHERE license_plate IS NOT NULL AND plate_state IS NOT NULL;

-- ============================================================================
-- 4. Extend shop_integrations.provider CHECK (preserve 11 existing + 'plate_to_vin')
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
    EXECUTE format('ALTER TABLE public.shop_integrations DROP CONSTRAINT %I;', c_name);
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
    'haynespro',
    'quickbooks',
    'plate_to_vin'
  ));

-- ============================================================================
-- 5. Strict Tenant RLS & Role Grants (ENABLE + FORCE RLS; zero om_portal access)
-- ============================================================================
ALTER TABLE public.obd_scan_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.obd_scan_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.plate_lookup_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plate_lookup_cache FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.obd_scan_sessions
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.plate_lookup_cache
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON public.obd_scan_sessions, public.plate_lookup_cache FROM PUBLIC;
REVOKE ALL ON public.obd_scan_sessions, public.plate_lookup_cache FROM om_portal;

-- Scan sessions are append-only diagnostic artifacts for om_app
GRANT SELECT, INSERT ON public.obd_scan_sessions TO om_app;
REVOKE UPDATE, DELETE ON public.obd_scan_sessions FROM om_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.plate_lookup_cache TO om_app;
