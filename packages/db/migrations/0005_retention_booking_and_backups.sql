-- OpenMechanic V1.4 — 0005_retention_booking_and_backups.sql
-- Retention Follow-Ups, Public Online Booking Portal, and Verified Shop Backups

-- ============================================================================
-- 1. Shops: Public Online Booking Slug & Toggle
-- ============================================================================

ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS public_slug TEXT UNIQUE;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS online_booking_enabled BOOLEAN NOT NULL DEFAULT true;

WITH slugged AS (
  SELECT
    id,
    CASE
      WHEN lower(btrim(name)) = 'genuine motors' THEN 'genuine-motors'
      ELSE COALESCE(
        NULLIF(trim(both '-' FROM regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g')), ''),
        'shop'
      )
    END AS base_slug
  FROM public.shops
  WHERE public_slug IS NULL
),
ranked AS (
  SELECT
    id,
    base_slug,
    row_number() OVER (PARTITION BY base_slug ORDER BY id) AS rn
  FROM slugged
)
UPDATE public.shops s
SET public_slug = CASE
  WHEN r.rn = 1 THEN r.base_slug
  ELSE r.base_slug || '-' || substr(s.id::text, 1, 6)
END
FROM ranked r
WHERE s.id = r.id
  AND s.public_slug IS NULL;

-- ============================================================================
-- 2. Appointments: Online Booking Request Status & Source Attribution
-- ============================================================================

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.appointments'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%BOOKED%'
    AND pg_get_constraintdef(oid) LIKE '%CHECKED_IN%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.appointments DROP CONSTRAINT %I', c_name);
  END IF;
END
$$;

ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_status_check
  CHECK (status IN ('REQUESTED', 'BOOKED', 'CONFIRMED', 'CHECKED_IN', 'NO_SHOW', 'CANCELLED'));

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'COUNTER'
  CHECK (source IN ('COUNTER', 'ONLINE_BOOKING', 'FOLLOWUP'));

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS request_ref TEXT;

-- ============================================================================
-- 3. Retention Follow-Ups (Declined Jobs, Oil Service, Annual Inspection)
-- ============================================================================

CREATE TABLE retention_followups (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  source_ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  source_job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('DECLINED_JOB', 'OIL_SERVICE_DUE', 'ANNUAL_INSPECTION', 'POST_VISIT_CHECKIN')),
  title TEXT NOT NULL,
  reason_summary TEXT,
  due_date DATE NOT NULL,
  estimated_cents BIGINT NOT NULL DEFAULT 0 CHECK (estimated_cents >= 0),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'SENT', 'BOOKED', 'DISMISSED', 'SNOOZED')),
  snoozed_until DATE,
  sent_at TIMESTAMPTZ,
  sent_channel TEXT,
  booked_appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_retention_followups_dedup
  ON retention_followups (
    shop_id,
    vehicle_id,
    kind,
    COALESCE(source_job_id, source_ro_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX idx_retention_followups_shop_status_due
  ON retention_followups (shop_id, status, due_date);

ALTER TABLE public.retention_followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retention_followups FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.retention_followups
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.retention_followups TO om_app;
REVOKE ALL ON public.retention_followups FROM om_portal;

-- ============================================================================
-- 4. Verified Shop Backup Snapshots
-- ============================================================================

CREATE TABLE shop_backup_snapshots (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'JSON_BUNDLE' CHECK (format IN ('JSON_BUNDLE')),
  schema_version TEXT NOT NULL,
  record_counts_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  sha256_checksum TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  storage_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shop_backup_snapshots_shop_created
  ON shop_backup_snapshots (shop_id, created_at DESC);

ALTER TABLE public.shop_backup_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_backup_snapshots FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.shop_backup_snapshots
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON public.shop_backup_snapshots TO om_app;
REVOKE ALL ON public.shop_backup_snapshots FROM om_portal;

-- ============================================================================
-- 5. Audited SECURITY DEFINER Public Booking Lookup RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_public_booking_shop(p_slug TEXT)
RETURNS TABLE (
  shop_id UUID,
  name TEXT,
  phone TEXT,
  address TEXT,
  timezone TEXT,
  state_code TEXT,
  warranty_terms_text TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id AS shop_id,
    s.name,
    s.phone,
    s.address,
    s.timezone,
    s.state_code,
    s.warranty_terms_text
  FROM public.shops s
  WHERE pg_catalog.lower(s.public_slug) = pg_catalog.lower(pg_catalog.btrim(p_slug))
    AND s.online_booking_enabled = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_public_booking_shop(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_public_booking_shop(TEXT) TO om_portal, om_app;
