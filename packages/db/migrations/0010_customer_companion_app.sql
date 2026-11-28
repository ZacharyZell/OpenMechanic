-- OpenMechanic V1.9 — 0010_customer_companion_app.sql
-- Customer Companion App (/drivers): Shop Discovery Extensions, Public Mechanic Profiles,
-- RO-Verified Customer Reviews, Appointment Triage Extensions, FORCE RLS & Audited RPCs

-- ============================================================================
-- 1. Shops: Public Discovery Extensions
-- ============================================================================

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS amenities_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS business_hours_jsonb JSONB NOT NULL DEFAULT '{"mon":"08:00-17:00","tue":"08:00-17:00","wed":"08:00-17:00","thu":"08:00-17:00","fri":"08:00-17:00","sat":"08:30-14:00","sun":null}'::jsonb;

-- ============================================================================
-- 2. Mechanic Profiles (Opt-In Public Technician Showcase)
-- ============================================================================

CREATE TABLE public.mechanic_profiles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'Certified Automotive Technician',
  bio TEXT,
  years_experience SMALLINT NOT NULL DEFAULT 1 CHECK (years_experience >= 0 AND years_experience <= 80),
  ase_certifications JSONB NOT NULL DEFAULT '[]'::jsonb,
  specialties JSONB NOT NULL DEFAULT '[]'::jsonb,
  avatar_color TEXT NOT NULL DEFAULT '#1D4ED8',
  is_public BOOLEAN NOT NULL DEFAULT true,
  accepting_requests BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_mechanic_profiles_shop_user UNIQUE (shop_id, user_id),
  CONSTRAINT chk_mechanic_profiles_bio_len CHECK (bio IS NULL OR char_length(bio) <= 400)
);

CREATE INDEX idx_mechanic_profiles_shop_public
  ON public.mechanic_profiles (shop_id, is_public, accepting_requests);

ALTER TABLE public.mechanic_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mechanic_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.mechanic_profiles
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mechanic_profiles TO om_app;
REVOKE ALL ON public.mechanic_profiles FROM om_portal;

-- ============================================================================
-- 3. Customer Reviews (RO-Verified Anti-Sybil Consumer Reviews)
-- ============================================================================

CREATE TABLE public.customer_reviews (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  overall_rating SMALLINT NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  communication_rating SMALLINT NOT NULL CHECK (communication_rating BETWEEN 1 AND 5),
  transparency_rating SMALLINT NOT NULL CHECK (transparency_rating BETWEEN 1 AND 5),
  workmanship_rating SMALLINT NOT NULL CHECK (workmanship_rating BETWEEN 1 AND 5),
  timeliness_rating SMALLINT NOT NULL CHECK (timeliness_rating BETWEEN 1 AND 5),
  reviewer_display_name TEXT NOT NULL,
  vehicle_summary TEXT NOT NULL,
  service_summary TEXT,
  comment TEXT,
  shop_response_text TEXT,
  shop_responded_at TIMESTAMPTZ,
  is_verified_ro BOOLEAN NOT NULL DEFAULT true,
  is_published BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id),
  CONSTRAINT chk_customer_reviews_comment_len CHECK (comment IS NULL OR char_length(comment) <= 1500),
  CONSTRAINT chk_customer_reviews_response_len CHECK (shop_response_text IS NULL OR char_length(shop_response_text) <= 1000)
);

CREATE INDEX idx_customer_reviews_shop_pub_created
  ON public.customer_reviews (shop_id, is_published, created_at DESC);

CREATE INDEX idx_customer_reviews_shop_tech
  ON public.customer_reviews (shop_id, tech_user_id)
  WHERE tech_user_id IS NOT NULL AND is_published = true;

ALTER TABLE public.customer_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_reviews FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.customer_reviews
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON public.customer_reviews TO om_app;
REVOKE DELETE ON public.customer_reviews FROM om_app;
REVOKE ALL ON public.customer_reviews FROM om_portal;

-- ============================================================================
-- 4. Appointments Companion Extensions
-- ============================================================================

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS preferred_tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS virtual_diagnosis_jsonb JSONB,
  ADD COLUMN IF NOT EXISTS safety_triage_level TEXT
    CHECK (safety_triage_level IS NULL OR safety_triage_level IN ('ROUTINE', 'SERVICE_SOON', 'DO_NOT_DRIVE'));

CREATE INDEX IF NOT EXISTS idx_appointments_shop_tech_start
  ON public.appointments (shop_id, tech_user_id, scheduled_start)
  WHERE tech_user_id IS NOT NULL;

-- ============================================================================
-- 5. Audited SECURITY DEFINER Public Discovery & Token RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.list_public_shops(
  p_lat DOUBLE PRECISION DEFAULT NULL,
  p_lng DOUBLE PRECISION DEFAULT NULL,
  p_max_radius_miles DOUBLE PRECISION DEFAULT 50,
  p_query TEXT DEFAULT NULL,
  p_limit INTEGER DEFAULT 50
)
RETURNS TABLE (
  shop_id UUID,
  public_slug TEXT,
  name TEXT,
  phone TEXT,
  address TEXT,
  state_code TEXT,
  compliance_profile TEXT,
  state_reg_label TEXT,
  state_reg_number TEXT,
  warranty_terms_text TEXT,
  timezone TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  bay_count INTEGER,
  amenities_jsonb JSONB,
  business_hours_jsonb JSONB,
  logo_storage_key TEXT,
  logo_updated_at TIMESTAMPTZ,
  distance_miles DOUBLE PRECISION,
  mechanic_count INTEGER,
  avg_overall_rating DOUBLE PRECISION,
  verified_review_count INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH params AS (
    SELECT
      CASE WHEN p_lat IS NOT NULL AND p_lng IS NOT NULL THEN true ELSE false END AS has_geo,
      LEAST(500.0, GREATEST(1.0, COALESCE(p_max_radius_miles, 50.0))) AS max_miles,
      LEAST(100, GREATEST(1, COALESCE(p_limit, 50))) AS row_limit,
      NULLIF(pg_catalog.btrim(COALESCE(p_query, '')), '') AS q_clean
  ),
  bounds AS (
    SELECT
      has_geo,
      max_miles,
      row_limit,
      q_clean,
      max_miles / 69.0 AS dlat,
      max_miles / (69.0 * GREATEST(0.1, pg_catalog.cos(pg_catalog.radians(COALESCE(p_lat, 0))))) AS dlng
    FROM params
  ),
  scored AS (
    SELECT
      s.id AS shop_id,
      s.public_slug,
      s.name,
      s.phone,
      s.address,
      s.state_code,
      s.compliance_profile,
      s.state_reg_label,
      s.state_reg_number,
      s.warranty_terms_text,
      s.timezone,
      s.latitude,
      s.longitude,
      GREATEST(
        1,
        CASE
          WHEN pg_catalog.jsonb_typeof(s.bay_labels_jsonb) = 'array'
            THEN pg_catalog.jsonb_array_length(s.bay_labels_jsonb)
          ELSE 4
        END
      )::integer AS bay_count,
      s.amenities_jsonb,
      s.business_hours_jsonb,
      s.logo_storage_key,
      s.logo_updated_at,
      CASE
        WHEN b.has_geo AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL THEN
          3958.7613 * pg_catalog.acos(
            LEAST(1.0, GREATEST(-1.0,
              pg_catalog.cos(pg_catalog.radians(p_lat)) * pg_catalog.cos(pg_catalog.radians(s.latitude))
              * pg_catalog.cos(pg_catalog.radians(s.longitude) - pg_catalog.radians(p_lng))
              + pg_catalog.sin(pg_catalog.radians(p_lat)) * pg_catalog.sin(pg_catalog.radians(s.latitude))
            ))
          )
        ELSE NULL
      END AS distance_miles,
      (
        SELECT pg_catalog.count(*)::integer
        FROM public.mechanic_profiles mp
        JOIN public.users u ON u.id = mp.user_id
        WHERE mp.shop_id = s.id AND mp.is_public = true AND u.is_active = true
      ) AS mechanic_count,
      (
        SELECT pg_catalog.round(pg_catalog.avg(cr.overall_rating)::numeric, 2)::double precision
        FROM public.customer_reviews cr
        WHERE cr.shop_id = s.id AND cr.is_published = true AND cr.is_verified_ro = true
      ) AS avg_overall_rating,
      (
        SELECT pg_catalog.count(*)::integer
        FROM public.customer_reviews cr
        WHERE cr.shop_id = s.id AND cr.is_published = true AND cr.is_verified_ro = true
      ) AS verified_review_count
    FROM public.shops s
    CROSS JOIN bounds b
    WHERE s.online_booking_enabled = true
      AND s.public_slug IS NOT NULL
      AND (
        b.q_clean IS NULL
        OR s.name ILIKE ('%' || b.q_clean || '%')
        OR COALESCE(s.address, '') ILIKE ('%' || b.q_clean || '%')
        OR s.state_code ILIKE b.q_clean
      )
      AND (
        NOT b.has_geo
        OR s.latitude IS NULL
        OR s.longitude IS NULL
        OR (
          s.latitude BETWEEN (p_lat - b.dlat) AND (p_lat + b.dlat)
          AND s.longitude BETWEEN (p_lng - b.dlng) AND (p_lng + b.dlng)
        )
      )
  )
  SELECT sc.*
  FROM scored sc
  CROSS JOIN bounds b
  WHERE NOT b.has_geo
     OR sc.distance_miles IS NULL
     OR sc.distance_miles <= b.max_miles
  ORDER BY
    sc.distance_miles ASC NULLS LAST,
    sc.avg_overall_rating DESC NULLS LAST,
    sc.verified_review_count DESC,
    sc.name ASC
  LIMIT (SELECT row_limit FROM bounds);
$$;

REVOKE ALL ON FUNCTION public.list_public_shops(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_shops(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, INTEGER) TO om_portal, om_app;

CREATE OR REPLACE FUNCTION public.resolve_public_driver_shop(p_slug TEXT)
RETURNS TABLE (
  shop_id UUID,
  public_slug TEXT,
  name TEXT,
  phone TEXT,
  address TEXT,
  state_code TEXT,
  compliance_profile TEXT,
  state_reg_label TEXT,
  state_reg_number TEXT,
  warranty_terms_text TEXT,
  timezone TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  bay_labels_jsonb JSONB,
  amenities_jsonb JSONB,
  business_hours_jsonb JSONB,
  logo_storage_key TEXT,
  logo_updated_at TIMESTAMPTZ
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
    s.state_code,
    s.compliance_profile,
    s.state_reg_label,
    s.state_reg_number,
    s.warranty_terms_text,
    s.timezone,
    s.latitude,
    s.longitude,
    s.bay_labels_jsonb,
    s.amenities_jsonb,
    s.business_hours_jsonb,
    s.logo_storage_key,
    s.logo_updated_at
  FROM public.shops s
  WHERE pg_catalog.lower(s.public_slug) = pg_catalog.lower(pg_catalog.btrim(p_slug))
    AND s.online_booking_enabled = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_public_driver_shop(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_public_driver_shop(TEXT) TO om_portal, om_app;

CREATE OR REPLACE FUNCTION public.resolve_driver_review_token(p_token_hash BYTEA)
RETURNS TABLE (
  shop_id UUID,
  ro_id UUID,
  ro_revision_id UUID
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    at.shop_id,
    at.ro_id,
    at.ro_revision_id
  FROM public.approval_tokens at
  WHERE at.token_hash = p_token_hash
    AND at.revoked_at IS NULL
    AND at.expires_at > (pg_catalog.now() - interval '90 days')
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_driver_review_token(BYTEA) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_driver_review_token(BYTEA) TO om_portal, om_app;
