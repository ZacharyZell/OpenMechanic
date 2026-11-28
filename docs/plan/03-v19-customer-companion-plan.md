# OpenMechanic V1.9 Architecture & Implementation Plan: Customer Companion App (`/drivers`)

> **Owner:** Driver Architect (`@driver-architect`)  
> **Stage:** V1.9 Stage 1 Architectural Contract (Pre-Build Gate 1 Target)  
> **Research Input:** [docs/research/06-customer-companion-app.md](file:///Users/zacharyzell/OpenMechanic/docs/research/06-customer-companion-app.md)  
> **Baseline Codebase Inspected:** `0001_initial_schema.sql`–`0009_setup_specs_and_fleet_ar.sql`, `packages/db/src/{schema.ts,seed.ts}`, `packages/contracts/src/{index.ts,enums.ts,entities.ts,job-intel.ts,nhtsa.ts,portal.ts}`, `packages/finance/src/{index.ts,rounding.ts,line-calc.ts,matrices.ts,tax.ts}`, `apps/api/src/{server.ts,db.ts,financial-service.ts}`, `apps/api/src/routes/{booking.ts,portal.ts,settings.ts,schedule-comms.ts,intake.ts,setup.ts}`, `apps/web/src/app/{layout.tsx,page.tsx,manifest.ts,(portal)/layout.tsx,(portal)/book/[slug]/page.tsx,(portal)/approve/[token]/page.tsx,(counter)/counter/settings/page.tsx}`, `apps/web/src/components/portal/CustomerPortalClient.tsx`, `apps/web/src/styles/tokens.css`, `apps/web/public/sw.js`, `tests/rls/rls-penetration.test.ts`.

---

## 1. Executive Summary & V1.9 Scope Boundaries

OpenMechanic V1.9 introduces a **zero-login, mobile-first Consumer Companion PWA (`/drivers`)** that connects everyday drivers directly to participating independent repair shops without intermediaries, lead-selling fees, or wholesale/PII leakage:

1. **Multi-Shop & Self-Hosted Driver Directory (`/drivers`):** Drivers discover shops (`online_booking_enabled = true`) via an audited `SECURITY DEFINER` `public.list_public_shops(...)` RPC with zero-PostGIS rectangular bounding-box + clamped Haversine proximity ranking, service/amenity filters, BAR/State registration trust badges, warranty terms, verified star ratings, and next available bay slot preview.
2. **Boomer-Proof Virtual Pre-Diagnosis & `Good / Better / Best` Ballpark Estimator (`/drivers/diagnose`):** A 3-tap visual symptom triage engine (`14` deterministic general automotive rules + `classifySaeJ2012Dtc` + NHTSA vPIC/Recalls) producing deterministic `DO_NOT_DRIVE` / `SERVICE_SOON` / `ROUTINE` safety triage, mandatory **CA BAR `16 CCR § 3353` / `B&P § 9884.9`** non-binding preliminary assessment disclosures, and `BigInt`-computed `Economy (GOOD)` / `OE-Equivalent (BETTER)` / `OEM (BEST)` retail estimate ranges with zero wholesale cost exposure.
3. **Shop Storefront, Opt-In ASE Mechanic Profiles & Live Slot Booking (`/drivers/[slug]`):** Displays published mechanic profiles (`display_name`, ASE A1–A9/L1/L3/G1/C1/Master badges, specialties, years experience, 4-category verified ratings), RO-verified reviews, and a live shop-timezone bay + per-mechanic slot picker backed by `shops.bay_labels_jsonb`, `shops.business_hours_jsonb`, and `pg_advisory_xact_lock` concurrency protection on `POST /v1/public/book/:slug/requests` (persisting `preferred_tech_user_id`, `safety_triage_level`, and `virtual_diagnosis_jsonb`).
4. **RO-Verified Anti-Sybil Customer Reviews (`/approve/[token]` + Counter Settings):** Customers with completed Repair Orders (`READY_PICKUP`, `INVOICED`, `CLOSED`) submit a single 4-category review (`Communication`, `Price Transparency`, `Workmanship`, `Timeliness` + `Overall`) via `POST /v1/portal/:token/review`, enforced at the database layer by `uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id)`.

### Explicit Non-Goals (YAGNI Guardrails for V1.9)
- **No consumer account/password system:** `/drivers` remains 100% zero-login; review verification relies exclusively on cryptographic SHA-256 `approval_tokens`.
- **No PostGIS extension:** Pure-SQL rectangular bounding box + clamped Haversine (`DOUBLE PRECISION`) keeps macOS/Windows/Docker installs zero-dependency.
- **No copyrighted OEM repair flowcharts or ACES/PIES dumps:** Virtual triage uses original general automotive engineering rules, `classifySaeJ2012Dtc`, and public-domain NHTSA vPIC/Recalls only.
- **No `PORTAL_ESIGN` reuse for ballpark selections:** Selecting a `Good / Better / Best` tier in `/drivers/diagnose` never writes to `authorization_events` or `ro_revisions`; binding authorization still occurs exclusively on `/approve/[token]` after hands-on physical inspection.

---

## 2. Database Migration Contract (`packages/db/migrations/0010_customer_companion_app.sql`)

All DDL below belongs in `packages/db/migrations/0010_customer_companion_app.sql` and must be mirrored in `packages/db/src/schema.ts`.

### 2.1 `shops` Public Discovery Extensions
Add non-breaking public storefront fields (preserving `bootstrap_first_shop` and existing shop queries):
```sql
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS amenities_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS business_hours_jsonb JSONB NOT NULL DEFAULT '{"mon":"08:00-17:00","tue":"08:00-17:00","wed":"08:00-17:00","thu":"08:00-17:00","fri":"08:00-17:00","sat":"08:30-14:00","sun":null}'::jsonb;
```

### 2.2 `mechanic_profiles` (Opt-In Public Technician Profiles)
Public-safe technician showcase rows linked to `users(id)` within a tenant shop. Never stores email, phone, password/PIN hashes, or payroll rates:
```sql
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
```

### 2.3 `customer_reviews` (RO-Verified Anti-Sybil Consumer Reviews)
Tied strictly to a completed `repair_orders` row via `uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id)` so at most one review can ever exist per RO per shop, even under concurrent submissions:
```sql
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
```

### 2.4 `appointments` Companion Extensions
Stores requested technician preference, sanitized virtual pre-diagnosis summary, and deterministic safety triage level for Counter Schedule advisors:
```sql
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS preferred_tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS virtual_diagnosis_jsonb JSONB,
  ADD COLUMN IF NOT EXISTS safety_triage_level TEXT
    CHECK (safety_triage_level IS NULL OR safety_triage_level IN ('ROUTINE', 'SERVICE_SOON', 'DO_NOT_DRIVE'));

CREATE INDEX IF NOT EXISTS idx_appointments_shop_tech_start
  ON public.appointments (shop_id, tech_user_id, scheduled_start)
  WHERE tech_user_id IS NOT NULL;
```

### 2.5 Mandatory `ENABLE + FORCE ROW LEVEL SECURITY` & `om_portal` Isolation
Every new table in `0010` enforces `ENABLE + FORCE ROW LEVEL SECURITY` (satisfying `tests/rls/rls-penetration.test.ts`), symmetric `om_app` tenant isolation, `REVOKE DELETE` on `customer_reviews` (prevents silent deletion of negative verified reviews; moderation uses `is_published` + `audit_logs`), and `REVOKE ALL FROM om_portal`:
```sql
-- mechanic_profiles
ALTER TABLE public.mechanic_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mechanic_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.mechanic_profiles
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mechanic_profiles TO om_app;
REVOKE ALL ON public.mechanic_profiles FROM om_portal;

-- customer_reviews
ALTER TABLE public.customer_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_reviews FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.customer_reviews
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON public.customer_reviews TO om_app;
REVOKE DELETE ON public.customer_reviews FROM om_app;
REVOKE ALL ON public.customer_reviews FROM om_portal;
```

### 2.6 Audited `SECURITY DEFINER` Public Discovery & Token RPCs
All cross-tenant public lookups callable by `om_portal` use `SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`, and an explicit non-PII column whitelist:

```sql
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
```

- **Backward Compatibility:** `public.resolve_public_booking_shop(TEXT)` (`0005`) and `public.resolve_approval_token(BYTEA)` (`0002`) stay completely intact.
- **Note on `resolve_driver_review_token` vs `resolve_approval_token`:** `POST /v1/portal/:token/review` and `GET /v1/portal/:token/review-eligibility` can use `public.resolve_approval_token(p_token_hash)` directly (matching `portal.ts:46-58`) OR add `public.resolve_driver_review_token(p_token_hash BYTEA)` allowing non-revoked tokens within a 90-day post-expiry review window when `ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')`. Adding `resolve_driver_review_token(p_token_hash BYTEA)` is cleaner because a customer returning 2 weeks after pickup (after a 7-day approval token expires) can still leave their verified review while still failing closed if `revoked_at IS NOT NULL`:
```sql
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
```

### 2.7 Seed Guardrail (`seedTwoShops` Untouched; V1.9 Fixtures in `seedGenuineMotorsDemoExtras`)
- **`seedTwoShops(pool)` MUST remain 100% untouched.** In particular, Shop A customer count MUST stay `1` (`Elena Vance`) and Shop A `users` list MUST stay `['advisor@shopa.local', 'owner@multishop.local', 'tech@shopa.local']` so `tests/rls/rls-penetration.test.ts:80-88` passes without modification.
- **All V1.9 demo fixtures live exclusively inside `seedGenuineMotorsDemoExtras(pool, seed)`** (idempotent `ON CONFLICT DO NOTHING` / conditional check):
  1. Update Shop A (`Genuine Motors`) `amenities_jsonb` (`["WIFI", "WAITER_LOUNGE", "AFTER_HOURS_DROP", "SHUTTLE"]`) and `business_hours_jsonb` (`Mon–Fri 08:00-17:00`, `Sat 08:30-14:00`).
  2. Insert a published `mechanic_profiles` row for `seed.techAId` (`Casey C.`, `"Master Diagnostic & Brake Specialist"`, `11` years experience, ASE `["MASTER_A1_A8", "L1", "A5", "A6", "A8"]`, specialties `["Brakes & Suspension", "Check Engine & Electrical", "GM / Asian Imports"]`), plus a 2nd Shop A demo technician (`'marcus@shopa.local'`, role `TECH`, published as `Marcus R.`, `"Hybrid & Underbody Specialist"`, `8` years experience, ASE `["A4", "A5", "A7", "L3"]`) created **exclusively inside `seedGenuineMotorsDemoExtras`**.
  3. Seed `3` verified `customer_reviews` rows on existing closed Shop A ROs (`closedRo8`, `closedRo17`, `closedRo26`) with realistic 4-category ratings (`4.7–5.0`), sanitized `reviewer_display_name` (`"Elena V."`, `"David K."`, `"Rachel B."`), `vehicle_summary` (`"2019 Honda Accord"`, `"2018 GMC Yukon"`, `"2021 Toyota 4Runner"`), and `tech_user_id` linked to `seed.techAId` / `marcusId` (`ON CONFLICT (shop_id, ro_id) DO NOTHING`).
  4. Ensure Shop A has at least one `READY_PICKUP` / `CLOSED` RO with an `approval_tokens` row (e.g., `'shopA_completed_ro_review_token_seed_value'` on `closedRo8`) so `/approve/:token` E2E & API review tests can immediately test verified review submission without mutating RO #1001's `AWAITING_AUTH` workflow!

---

## 3. Pure Domain Contracts & `BigInt` Pricing Math

### 3.1 `packages/contracts/src/drivers.ts` (Re-exported from `index.ts`)
Defines strict public DTOs and shop editor schemas:
- **Enums & Labels:**
  - `AseCertificationCodeSchema`: `z.enum(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'L1', 'L3', 'G1', 'C1', 'MASTER_A1_A8'])` + `ASE_CERT_LABELS` plain-English map (e.g. `A5 -> "ASE A5 · Brakes Certified"`).
  - `ShopAmenitySchema`: `z.enum(['WIFI', 'WAITER_LOUNGE', 'SHUTTLE', 'LOANER_CARS', 'AFTER_HOURS_DROP', 'EV_CHARGING', 'ADA_ACCESSIBLE'])` + `SHOP_AMENITY_LABELS`.
- **Mechanic & Review Schemas (all public DTOs `.strict()`):**
  - `MechanicRatingSummarySchema` (`.strict()`): `{ avg_overall: number | null, avg_communication: number | null, avg_transparency: number | null, avg_workmanship: number | null, avg_timeliness: number | null, review_count: number }`
  - `PublicMechanicProfileDTOSchema` (`.strict()`): `{ user_id: UuidSchema, display_name: z.string().min(1), title: z.string().min(1), bio: z.string().nullable(), years_experience: z.number().int().min(0).max(80), ase_certifications: z.array(AseCertificationCodeSchema), specialties: z.array(z.string().min(1)), avatar_color: z.string().min(1), accepting_requests: z.boolean(), rating_summary: MechanicRatingSummarySchema }`
  - `UpsertMechanicProfileBodySchema` (`.strict()`): `{ display_name: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(120), bio: z.string().trim().max(400).nullable().optional(), years_experience: z.number().int().min(0).max(80), ase_certifications: z.array(AseCertificationCodeSchema).max(14), specialties: z.array(z.string().trim().min(1).max(60)).max(10), avatar_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(), is_public: z.boolean(), accepting_requests: z.boolean() }`
  - `PublicCustomerReviewDTOSchema` (`.strict()`): `{ id: UuidSchema, tech_user_id: UuidSchema.nullable(), tech_display_name: z.string().nullable(), overall_rating: z.number().int().min(1).max(5), communication_rating: z.number().int().min(1).max(5), transparency_rating: z.number().int().min(1).max(5), workmanship_rating: z.number().int().min(1).max(5), timeliness_rating: z.number().int().min(1).max(5), reviewer_display_name: z.string().min(1), vehicle_summary: z.string().min(1), service_summary: z.string().nullable(), comment: z.string().nullable(), shop_response_text: z.string().nullable(), shop_responded_at: IsoDateTimeSchema.nullable(), is_verified_ro: z.literal(true), created_at: IsoDateTimeSchema }`
  - `CreatePortalReviewBodySchema` (`.strict()`): `{ overall_rating: z.number().int().min(1).max(5), communication_rating: z.number().int().min(1).max(5), transparency_rating: z.number().int().min(1).max(5), workmanship_rating: z.number().int().min(1).max(5), timeliness_rating: z.number().int().min(1).max(5), service_summary: z.string().trim().max(160).nullable().optional(), comment: z.string().trim().max(1500).nullable().optional() }`
  - `ShopReviewBreakdownSchema` (`.strict()`): 4-category averages + `overall_avg` + `total_reviews`.
- **Shop Directory & Slot Schemas (`.strict()`):**
  - `PublicShopDirectoryItemDTOSchema` (`.strict()`): `{ shop_id, public_slug, name, phone, address, state_code, compliance_profile, state_reg_label, state_reg_number, warranty_terms_text, timezone, bay_count, amenities, business_hours, logo_url, distance_miles, mechanic_count, avg_overall_rating, verified_review_count }`
  - `PublicDriverSlotSchema` (`.strict()`): `{ start_iso, end_iso, start, end, label, day_label, available_bays, available, available_tech_user_ids: z.array(UuidSchema) }`
  - `PublicShopDetailDTOSchema` (`.strict()`): `{ shop: PublicShopDirectoryItemDTOSchema, mechanics: z.array(PublicMechanicProfileDTOSchema), review_breakdown: ShopReviewBreakdownSchema, reviews: z.array(PublicCustomerReviewDTOSchema), slots: z.array(PublicDriverSlotSchema) }`

### 3.2 `packages/contracts/src/virtual-triage.ts` (Re-exported from `index.ts`)
- **Safety Triage & Symptom Catalog (`>= 12` Rules — `14` Rules across `6` Categories):**
  - `SafetyTriageLevelSchema`: `z.enum(['ROUTINE', 'SERVICE_SOON', 'DO_NOT_DRIVE'])`
  - `SymptomCategoryIdSchema`: `z.enum(['BRAKES', 'CHECK_ENGINE', 'COOLING_AC', 'BATTERY_ELECTRICAL', 'STEERING_SUSPENSION', 'MAINTENANCE_TIRES'])`
  - `DRIVER_SYMPTOM_RULES`: `readonly DriverSymptomRule[]` (14 rules):
    1. `brakes-grinding` (`BRAKES`, `DO_NOT_DRIVE` — *"Grinding metal-on-metal when braking"*, `1.20–2.50h`, pad+rotor replacement range)
    2. `brakes-soft-pedal` (`BRAKES`, `DO_NOT_DRIVE` — *"Soft, sinking, or spongy brake pedal"*, `1.00–2.20h`, hydraulic/caliper/master cylinder inspection)
    3. `brakes-squealing` (`BRAKES`, `SERVICE_SOON` — *"High-pitched squeak when stopping"*, `1.20–1.80h`, escalates to `DO_NOT_DRIVE` if `pedal_soft === true` or `grinding === true`)
    4. `brakes-pulsing` (`BRAKES`, `SERVICE_SOON` — *"Steering wheel or pedal shakes while braking"*, `1.50–2.20h`)
    5. `cel-flashing` (`CHECK_ENGINE`, `DO_NOT_DRIVE` — *"Flashing Check Engine light or severe misfire"*, `1.00–2.50h`)
    6. `cel-steady` (`CHECK_ENGINE`, `SERVICE_SOON` — *"Steady Check Engine light on"*, `1.00–1.50h`, escalates to `DO_NOT_DRIVE` if `light_flashing === true`)
    7. `cooling-overheating` (`COOLING_AC`, `DO_NOT_DRIVE` — *"Temp gauge red, steam, or coolant pour"*, `1.00–2.50h`)
    8. `cooling-ac-warm` (`COOLING_AC`, `SERVICE_SOON` — *"A/C blowing warm air"*, `1.20–2.00h`)
    9. `battery-no-crank` (`BATTERY_ELECTRICAL`, `SERVICE_SOON` — *"Clicking or won't crank"*, `0.60–1.50h`)
    10. `battery-slow-crank` (`BATTERY_ELECTRICAL`, `SERVICE_SOON` — *"Slow start or battery warning light"*, `0.60–1.40h`)
    11. `steering-clunk-pull` (`STEERING_SUSPENSION`, `SERVICE_SOON` — *"Clunk over bumps or pulling to one side"*, `1.00–2.20h`, escalates to `DO_NOT_DRIVE` if `severe_wheel_wobble === true`)
    12. `steering-vibration` (`STEERING_SUSPENSION`, `SERVICE_SOON` — *"Vibration at highway speed"*, `0.80–1.50h`)
    13. `maint-fluid-leak` (`COOLING_AC`, `DO_NOT_DRIVE` — *"Active fuel smell or heavy fluid drip under car"*, `0.80–2.00h`)
    14. `maint-oil-service` (`MAINTENANCE_TIRES`, `ROUTINE` — *"Scheduled synthetic oil service & safety inspection"*, `0.60–1.00h`)
  - **DTC Integration:** Imports and reuses `classifySaeJ2012Dtc` directly from `./job-intel.js`. When a driver enters a DTC code (e.g., `P0420`, `P0300`, `P1456`), returns `dtc_classification: { code, system, is_generic, subsystem_hint, consumer_summary }` — for manufacturer-specific (`!is_generic`) codes, `consumer_summary` strictly reads `"Manufacturer-specific subsystem fault requiring hands-on shop scan verification"` (zero OEM manual prose).
  - **NHTSA Recall Escalation:** If `nhtsa_recalls` contains any recall with `parkIt === true` or `parkOutSide === true`, `safety_level` deterministically escalates to `'DO_NOT_DRIVE'`.
  - **CA BAR `16 CCR § 3353` / `B&P § 9884.9` Legal Disclaimer (`buildVirtualDiagnosisDisclaimer`):**
    - Emits `{ version: '2026-V1', compliance_profile, binding: false, text }` stating explicitly that this is a **non-binding preliminary virtual assessment** under **CA BAR `16 CCR § 3353` & `B&P Code § 9884.9`**, requires a **hands-on physical inspection** (and separate written teardown authorization under `16 CCR § 3353(c)` if disassembly is required), and requires customer authorization of an itemized written shop estimate prior to work.
- **`.strict()` DTO & Forbidden-Key Redaction Guard (`PublicVirtualDiagnosisDTOSchema` & `toPublicVirtualDiagnosisDTO`):**
  - `PublicVirtualDiagnosisPartTierSchema` (`.strict()`): `{ option_tier: z.enum(['GOOD', 'BETTER', 'BEST']), brand_tier: z.enum(['ECONOMY', 'OE_EQUIVALENT', 'OEM']), label: z.string().min(1), part_condition_label: z.string().min(1), warranty_label: z.string().min(1), labor_hours_min: z.number().nonnegative(), labor_hours_max: z.number().nonnegative(), parts_min_cents: NonNegativeCentsSchema, parts_max_cents: NonNegativeCentsSchema, labor_min_cents: NonNegativeCentsSchema, labor_max_cents: NonNegativeCentsSchema, tax_min_cents: NonNegativeCentsSchema, tax_max_cents: NonNegativeCentsSchema, total_min_cents: NonNegativeCentsSchema, total_max_cents: NonNegativeCentsSchema }`
  - `PublicVirtualDiagnosisDTOSchema` (`.strict()`): `{ diagnosis_id, shop_slug: z.string().nullable(), symptom_id, symptom_label, category, safety_level, safety_headline, safety_guidance, followup_answers: z.record(z.string(), z.boolean()), vehicle: z.object({ year: z.number().int().nullable(), make: z.string().nullable(), model: z.string().nullable(), trim: z.string().nullable(), engine: z.string().nullable(), vin_provided: z.boolean() }).strict(), dtc_classification: z.object({ code, system, is_generic, subsystem_hint, consumer_summary }).strict().nullable(), nhtsa_recalls: z.array(z.object({ campaign_number, component, summary, remedy, park_it: z.boolean(), park_outside: z.boolean() }).strict()), possible_systems: z.array(z.string().min(1)), recommended_inspection: z.string().min(1), part_tiers: z.array(PublicVirtualDiagnosisPartTierSchema).length(3), legal_disclaimer: z.object({ version: z.string().min(1), compliance_profile: ComplianceProfileSchema, binding: z.literal(false), text: z.string().min(1) }).strict(), generated_at: IsoDateTimeSchema }`
  - **Recursive Forbidden-Key Guard (`FORBIDDEN_PUBLIC_KEYS`):** Before calling `PublicVirtualDiagnosisDTOSchema.parse(...)`, `toPublicVirtualDiagnosisDTO(raw)` recursively scans all nested objects/arrays of both `raw` (if pre-constructed public payload) and the final projected object, throwing an explicit `Error` if any key in `FORBIDDEN_PUBLIC_KEYS` is present:
    `unit_cost_cents`, `core_cost_cents`, `avg_cost_cents`, `vendor_id`, `vendor_name`, `gp_bps`, `min_gp_floor_bps`, `markup_multiplier`, `multiplierBps`, `multiplier_bps`, `tiers_jsonb`, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, `flagged_hours`, `password_hash`, `pin_hash`, `phone_e164`, `email`, `tech_note`, `rawPayload`, `raw_payload`, `encrypted_provider_secrets_jsonb`, `encrypted_credentials_jsonb`, `token_hash`.

### 3.3 `packages/finance/src/virtual-estimate.ts` (Re-exported from `index.ts`)
Pure **`BigInt` cents** virtual estimate range calculator (zero IEEE-754 floating-point math for money):
```ts
export interface VirtualRepairEstimateInput {
  laborRateCents: bigint;
  laborHoursMinHundredths: bigint; // e.g., 120n = 1.20 hrs
  laborHoursMaxHundredths: bigint; // e.g., 200n = 2.00 hrs
  basePartsCostMinCents: bigint;
  basePartsCostMaxCents: bigint;
  partsMatrix: PartsMatrixSpec | null;
  taxProfile: TaxProfileSpec;
  isDiagnosticLabor?: boolean;
  tierMultipliersBps?: {
    ECONOMY: bigint;       // default 7800n (0.78x)
    OE_EQUIVALENT: bigint; // default 10000n (1.00x)
    OEM: bigint;           // default 13500n (1.35x)
  };
}

export interface VirtualTierRangeCents {
  optionTier: 'GOOD' | 'BETTER' | 'BEST';
  brandTier: 'ECONOMY' | 'OE_EQUIVALENT' | 'OEM';
  partsLowCents: bigint;
  partsHighCents: bigint;
  laborLowCents: bigint;
  laborHighCents: bigint;
  taxLowCents: bigint;
  taxHighCents: bigint;
  totalLowCents: bigint;
  totalHighCents: bigint;
}

export interface VirtualRepairEstimateResult {
  laborLowCents: bigint;
  laborHighCents: bigint;
  tiers: readonly [VirtualTierRangeCents, VirtualTierRangeCents, VirtualTierRangeCents];
}
```
**Deterministic Invariants inside `calculateVirtualRepairEstimateRange`:**
1. Validates all inputs (`laborRateCents >= 0n`, `0n <= laborHoursMinHundredths <= laborHoursMaxHundredths`, `0n <= basePartsCostMinCents <= basePartsCostMaxCents`, `0n <= combinedRatePpm <= 1_000_000n`), throwing `FinanceMathError` on violations.
2. Computes `laborLowCents = mulDivHalfUp(laborHoursMinHundredths, laborRateCents, 100n)` and `laborHighCents = mulDivHalfUp(laborHoursMaxHundredths, laborRateCents, 100n)`.
3. For each tier (`ECONOMY` -> `GOOD`, `OE_EQUIVALENT` -> `BETTER`, `OEM` -> `BEST`):
   - `costLow = mulDivHalfUp(basePartsCostMinCents, multBps, 10_000n)`
   - `costHigh = mulDivHalfUp(basePartsCostMaxCents, multBps, 10_000n)`
   - If `partsMatrix` is provided and `tiers.length > 0`, calls `calculatePartSellPrice(cost, partsMatrix).unitSellCents`; otherwise applies safe default retail multiplier `mulDivHalfUp(cost, 18_500n, 10_000n)`. Ensures `partsHighCents = maxBigInt(partsLowCents, rawPartsHighCents)`.
   - Computes `taxLowCents` and `taxHighCents` using `calculateRoTotalsAndTax` (passing `PART` + `REPAIR_LABOR`/`DIAGNOSTIC_LABOR` lines so state-specific `partsTaxable` vs `repairLaborTaxable` rules from `tax.ts` — e.g. CA parts-only tax vs NY parts+labor tax — are obeyed identically to real ROs!).
   - Sets `totalLowCents = partsLowCents + laborLowCents + taxLowCents` and `totalHighCents = partsHighCents + laborHighCents + taxHighCents`.
4. Never returns `unitCostCents` or `gpBps` in `VirtualRepairEstimateResult`.

---

## 4. Exact Backend API Routes (`apps/api`)

### 4.1 `apps/api/src/routes/drivers.ts` (Registered in `apps/api/src/server.ts`)
Accepts injectable `nhtsaProvider: NhtsaVehicleProvider` (same pattern as `intake.ts` & `job-intel.ts` for offline deterministic tests).

1. **`GET /v1/public/drivers/shops`**
   - **Query Params:** `lat?`, `lng?`, `radius_miles?` (default `50`), `q?`, `amenity?`, `limit?` (default `50`).
   - **Execution:** Queries `ctx.portalPool` -> `public.list_public_shops(...)` (zero direct table access on `om_portal`). Filters optional `amenity` in-memory/SQL against `amenities_jsonb`, builds `logo_url` via `buildShopLogoUrl`, and validates each item through `PublicShopDirectoryItemDTOSchema`.
   - **Response (`200 OK`):** `{ shops: PublicShopDirectoryItemDTO[] }`.

2. **`GET /v1/public/drivers/shops/:slug`**
   - **Execution:**
     1. Calls `ctx.portalPool.query('SELECT * FROM public.resolve_public_driver_shop($1)', [slug])`. Returns `404 SHOP_NOT_FOUND` if missing or `online_booking_enabled = false`.
     2. Inside `runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => ...)`:
        - Loads published `mechanic_profiles` joined with active `users` (`WHERE mp.is_public = true AND u.is_active = true`, selecting ONLY `mp.user_id, mp.display_name, mp.title, mp.bio, mp.years_experience, mp.ase_certifications, mp.specialties, mp.avatar_color, mp.accepting_requests` — **never** `u.email`, `u.password_hash`, `u.hourly_base_rate_cents`, `u.flat_rate_cents`) + per-tech `customer_reviews` aggregates (`is_published = true`).
        - Loads published `customer_reviews` (`is_published = true AND is_verified_ro = true`, `ORDER BY created_at DESC LIMIT 25`) + shop-level 4-category averages (`ShopReviewBreakdownSchema`).
        - Loads active `appointments` (`status NOT IN ('CANCELLED', 'NO_SHOW')`) over the next 7 open shop days and computes **shop-timezone bay + per-mechanic slot windows** using `shops.timezone`, `shops.bay_labels_jsonb` (capacity = array length, fallback 4), `shops.business_hours_jsonb`, a `90-minute` minimum lead-time buffer, and per-slot `available_tech_user_ids` (all `accepting_requests` public mechanics without an overlapping active appointment in that `[start, end)` window).
     3. Parses entire payload with `PublicShopDetailDTOSchema.parse(...)`.

3. **`POST /v1/public/drivers/diagnose`**
   - **Body:** `{ shop_slug?: string | null, symptom_id: string, followup_answers?: Record<string, boolean>, dtc_code?: string | null, vin?: string | null, year?: number | null, make?: string | null, model?: string | null, trim?: string | null }`.
   - **Execution:**
     1. Look up deterministic rule in `DRIVER_SYMPTOM_RULES` by `symptom_id` (`400 INVALID_SYMPTOM_ID` if unknown).
     2. If `vin` provided (17 chars), call `nhtsaProvider.decodeVin(vin)` + `nhtsaProvider.getSafetyAlerts(...)` (2.5s timeout, clean offline degradation). Also call `nhtsaProvider.getSafetyAlerts({ year, make, model })` if YMM provided without VIN.
     3. Evaluate `classifyDriverDtc(dtc_code)` if `dtc_code` provided.
     4. Evaluate deterministic safety escalation: rule base `safety_level` + follow-up escalation (`DO_NOT_DRIVE` > `SERVICE_SOON` > `ROUTINE`) + NHTSA `parkIt || parkOutSide` -> `'DO_NOT_DRIVE'`.
     5. If `shop_slug` provided, resolve via `ctx.portalPool` -> `resolve_public_driver_shop(shop_slug)` and load shop's `loadShopPricingContext(client, shop.shop_id)` inside `runTenantTx` (fallback to standard public baseline `$165/hr` labor rate, `18500n` multiplier, `CA` `8.5%` retail profile when `shop_slug` omitted).
     6. Compute `calculateVirtualRepairEstimateRange(...)` in pure `BigInt` cents.
     7. Assemble `PublicVirtualDiagnosisDTO` via `toPublicVirtualDiagnosisDTO(...)` (runs recursive `FORBIDDEN_PUBLIC_KEYS` check + `.strict()` Zod parse).
   - **Response (`200 OK`):** `PublicVirtualDiagnosisDTO`.

4. **`POST /v1/public/drivers/decode-vin`**
   - **Body:** `{ vin: string }`.
   - **Execution:** Normalizes VIN, validates check digit (`validateVinCheckDigit`), calls `nhtsaProvider.decodeVin(vin)` + `nhtsaProvider.getSafetyAlerts(...)`, strips `rawPayload`, and returns `.strict()` `PublicVinDecodeResponseDTOSchema` (`{ vin, vin_check_digit_valid, decoded, year, make, model, trim, engine, transmission, drivetrain, recalls, fallback_reason }`).

### 4.2 `apps/api/src/routes/booking.ts` (Extended Public Booking Endpoint)
- **`GET /v1/public/book/:slug`:** Upgrades `buildUpcomingSlotWindows` to share the shop-timezone / `bay_labels_jsonb` / `business_hours_jsonb` slot builder (preserving `slots.length >= 4` and all V1.4 fields for `v14.test.ts` & `stage6-v14.spec.ts`).
- **`POST /v1/public/book/:slug/requests`:**
  - Extend `PublicBookingRequestBodySchema` to accept optional `preferred_tech_user_id: z.string().uuid().nullable().optional()` and `virtual_diagnosis_jsonb: PublicVirtualDiagnosisDTOSchema.nullable().optional()` (or sanitized diagnosis payload validated through `toPublicVirtualDiagnosisDTO` / `PublicVirtualDiagnosisDTOSchema`).
  - Inside `runTenantTx(ctx, shop.shop_id, 'portal_guest', ...)`:
    1. Acquire slot lock: `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext($1 || ':' || $2))` (`[shop.shop_id, preferredStart.toISOString()]`).
    2. Check total overlapping active appointments (`status NOT IN ('CANCELLED', 'NO_SHOW')`) against bay capacity (`bay_labels_jsonb` length, fallback `4`); if full, throw `ApiError(409, 'SLOT_UNAVAILABLE', 'Selected appointment slot is full')`.
    3. If `preferred_tech_user_id` provided: verify a matching `mechanic_profiles` row exists for `(shop.shop_id, preferred_tech_user_id)` with `is_public = true AND accepting_requests = true` (`422 INVALID_PREFERRED_TECH`), and verify zero overlapping active appointments where `tech_user_id = $preferred_tech_user_id` (`409 TECH_SLOT_UNAVAILABLE`).
    4. Extract `safety_triage_level = body.virtual_diagnosis_jsonb?.safety_level ?? null`; if `safety_triage_level === 'DO_NOT_DRIVE'`, force `is_waiter = false`.
    5. Insert `appointments` storing `tech_user_id = preferred_tech_user_id ?? null`, `preferred_tech_user_id = body.preferred_tech_user_id ?? null`, `virtual_diagnosis_jsonb = body.virtual_diagnosis_jsonb ?? null`, `safety_triage_level`.
  - **Response Sanitization (Preserving V1.4 Contract):** Return `201 Created` with `{ appointment: { id, shop_id, ro_id, advisor_user_id, tech_user_id, preferred_tech_user_id, bay_label, scheduled_start, scheduled_end, estimated_hours, is_waiter, status, source, request_ref, concern_summary, notes, safety_triage_level, virtual_diagnosis_jsonb, vehicle_label, version, created_at }, request_ref, status: 'REQUESTED', shop_name, shop_phone }` — **strictly omitting** `customer_id`, `vehicle_id`, `customer_phone`, and `email` so unauthenticated callers cannot enumerate CRM customer records!

### 4.3 `apps/api/src/routes/portal.ts` (Verified Review Submission)
- **`GET /v1/portal/:token/review-eligibility`:**
  - Resolves token via `public.resolve_driver_review_token(tokenHash)` on `ctx.portalPool`.
  - Inside `runTenantTx(ctx, resolved.shop_id, 'portal_guest', ...)`, checks `repair_orders.lane_status` + `lead_tech_user_id` + existing `customer_reviews` row for `(shop_id, ro_id)` + `mechanic_profiles.display_name`.
  - Returns `{ eligible: boolean, reason?: 'RO_NOT_COMPLETED' | 'ALREADY_REVIEWED', ro_number, lane_status, tech_user_id, tech_display_name, vehicle_summary, existing_review }`.
- **`POST /v1/portal/:token/review`:**
  - Resolves token via `public.resolve_driver_review_token(tokenHash)` on `ctx.portalPool` (`404 PORTAL_TOKEN_INVALID` if invalid/revoked).
  - Parses body with `CreatePortalReviewBodySchema`.
  - Inside `runTenantTx(ctx, resolved.shop_id, 'portal_guest', ...)`:
    1. Lock RO (`SELECT ro.id, ro.ro_number, ro.lane_status, ro.customer_id, ro.vehicle_id, ro.lead_tech_user_id FROM repair_orders ro WHERE ro.id = $1 FOR UPDATE`).
    2. Require `['READY_PICKUP', 'INVOICED', 'CLOSED'].includes(ro.lane_status)` -> else `422 RO_NOT_COMPLETED`.
    3. Pre-check `customer_reviews` for `(shop_id, ro_id)` -> `409 REVIEW_ALREADY_EXISTS` (and catch PG `23505` on `uq_customer_reviews_shop_ro` -> `409 REVIEW_ALREADY_EXISTS` for concurrent double-submits).
    4. Derive `reviewer_display_name` strictly server-side from `customers` (`"${first_name} ${last_name[0]}."` or `"Verified Driver"`) and `vehicle_summary` from `vehicles` (`[year, make, model].filter(Boolean).join(' ')`).
    5. Insert into `customer_reviews` (`is_verified_ro = true`, `is_published = true`) and append `audit_logs` (`CREATE_CUSTOMER_REVIEW`).
  - Returns `201 Created` `{ review: PublicCustomerReviewDTO }`.

### 4.4 `apps/api/src/routes/settings.ts` & `schedule-comms.ts`
- **`GET /v1/shop/mechanics`:** `requireAuth`. Lists active shop team members (`users` joined via `user_shop_roles` in `session.shopId`) left-joined with `mechanic_profiles` and verified review averages.
- **`PATCH /v1/shop/mechanics/:userId`:** `requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`. Validates `userId` belongs to `session.shopId` (`404 TEAM_MEMBER_NOT_FOUND`), parses `UpsertMechanicProfileBodySchema`, upserts `mechanic_profiles` (`ON CONFLICT (shop_id, user_id) DO UPDATE`), logs `UPSERT_MECHANIC_PROFILE` to `audit_logs`, returns `{ mechanic }`.
- **`GET /v1/shop/reviews`:** `requireAuth`. Returns shop's `customer_reviews` + 4-category breakdown + mechanic name for Counter Settings review management.
- **`PATCH /v1/shop/reviews/:id`:** `requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`. Allows adding `shop_response_text` (sets `shop_responded_at = now()`) or toggling `is_published` with mandatory `audit_logs` (`MODERATE_CUSTOMER_REVIEW`).
- **`PATCH /v1/shop/settings`:** Extend `UpdateSettingsBodySchema.shop` to optionally accept `amenities_jsonb` (`z.array(ShopAmenitySchema)`) and `business_hours_jsonb` so shops can configure storefront amenities and hours in Counter Settings.
- **`schedule-comms.ts`:** Update `GET /v1/appointments` to join `pref_tech.full_name AS preferred_tech_name` (`preferred_tech_user_id`, `safety_triage_level`, `virtual_diagnosis_jsonb`) and update `POST /v1/appointments/:id/confirm` to default `tech_user_id = COALESCE($2, tech_user_id, preferred_tech_user_id)`.

---

## 5. Exact Frontend PWA Routes & Components (`apps/web`)

### 5.1 PWA Manifests & Installability
1. **`apps/web/src/app/manifest.ts`:** Keep shop `start_url: '/'` intact and add `shortcuts` array (`/drivers`, `/drivers/diagnose`, `/counter`, `/bay`) so desktop/mobile launchers expose quick shortcuts to both driver and shop surfaces.
2. **`apps/web/src/app/drivers/manifest.webmanifest/route.ts`:** Serves consumer-scoped Web App Manifest (`application/manifest+json`) with `start_url: '/drivers'`, `scope: '/drivers'`, `display: 'standalone'`, `name: 'OpenMechanic Drivers — Estimates & Service Booking'`, `short_name: 'Drivers'`, existing `/icons/icon-192.png`, `/icons/icon-512.png`, `/icons/icon.svg`, and shortcuts (`/drivers`, `/drivers/diagnose`).
3. **`apps/web/src/components/drivers/DriverAppShell.tsx` + `apps/web/src/app/(drivers)/layout.tsx`:**
   - `(drivers)/layout.tsx` sets metadata linking `/drivers/manifest.webmanifest` and wraps children in `<DriverAppShell>`.
   - `DriverAppShell` applies `.density-portal min-h-safe-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)] w-full max-w-full overflow-x-clip`, sticky top bar (`Find a Shop` `/drivers`, `Virtual Estimate` `/drivers/diagnose`, `ThemeToggle size="compact" compactLabel`), `DriverInstallPrompt` (`beforeinstallprompt` + iOS Safari `Share -> Add to Home Screen` guidance, suppressed in `standalone` mode, `48px+` buttons, 14-day dismiss in `localStorage`), and clean footer reminder (`16 CCR § 3353` / Shop Login `/` link).

### 5.2 Driver Companion Pages & Widgets
1. **`apps/web/src/app/(drivers)/drivers/page.tsx` (`/drivers`):**
   - Search input (`city, shop name, or state`) + "Use My Location" geolocation button (`navigator.geolocation`) + amenity filter chips (`WIFI`, `WAITER_LOUNGE`, `SHUTTLE`, `AFTER_HOURS_DROP`).
   - Quick hero banner with CTA to **`Virtual Pre-Diagnosis & Ballpark`** (`/drivers/diagnose`).
   - Responsive directory grid (`grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4`): each shop card (`data-testid="driver-shop-card-${shop.public_slug}"`) renders logo, shop name, address/distance, BAR/State reg badge, warranty summary, verified rating (`★ 4.9 · N verified visits`), published mechanic count, and 2 `48px+` CTAs (`Shop Profile & Book` -> `/drivers/[slug]`, `Estimate Cost` -> `/drivers/diagnose?shop=${shop.public_slug}`).
2. **`apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx` + `apps/web/src/app/(drivers)/drivers/diagnose/page.tsx` (`/drivers/diagnose`):**
   - **Step 1 (Visual Symptom Picker):** 6 large (`>= 64px`) symptom category cards expanding into the 14 plain-English symptom triggers + optional follow-up yes/no toggle chips (`min-h-[48px]`).
   - **Step 2 (Vehicle & Optional OBD-II Code):** 17-char VIN input with `Decode VIN` button (`POST /v1/public/drivers/decode-vin` showing NHTSA decoded YMM + open recall alerts) OR manual Year/Make/Model inputs + optional OBD-II code (`P0420`, `P0300`).
   - **Step 3 (Safety Triage, CA BAR Disclaimer & `Good / Better / Best` Ranges):**
     - Full-width safety alert banner (`data-testid="diagnosis-safety-banner"`): Crimson `DO_NOT_DRIVE` (`--urgent-bg` / `--urgent-fg` / `--urgent-solid`, `OctagonAlert`, *"Arrange a tow rather than driving"*), Amber `SERVICE_SOON`, or Calm `ROUTINE`.
     - Prominent **CA BAR `16 CCR § 3353` Preliminary Virtual Assessment Disclaimer** (`data-testid="diagnosis-bar-disclaimer"`).
     - `3` tier cards (`GOOD · Economy`, `BETTER · OE-Equivalent`, `BEST · Genuine OEM`, `data-testid="diagnosis-tier-${tier.brand_tier}"`) showing `part_condition_label`, `warranty_label`, `parts_min–max`, `labor_min–max`, `tax_min–max`, and `total_min–max` in `tabular-nums`, with 1-tap **"Book Inspection at Shop"** CTA carrying the serialized `PublicVirtualDiagnosisDTO` to `/drivers/[slug]` (via `sessionStorage` + query flag `from_diagnosis=1`).
3. **`apps/web/src/app/(drivers)/drivers/[slug]/page.tsx` (`/drivers/[slug]`):**
   - Shop header (logo, name, phone `tel:`, address, BAR/State reg, warranty, amenities, business hours).
   - **Certified Mechanics Section (`data-testid="driver-mechanics-list"`):** Interactive mechanic cards (`Any Certified Mechanic` default + each published `mechanic_profiles` card showing ASE badges with plain-English tooltips, specialties, years experience, and 4-category ratings). Selecting a mechanic filters slot availability (`available_tech_user_ids.includes(selectedTechId)`).
   - **Verified Customer Reviews Section (`data-testid="driver-reviews-list"`):** 4-category progress breakdown (`Communication`, `Price Transparency`, `Workmanship`, `Timeliness`) + RO-verified review cards (`Verified Visit` badge, vehicle summary, comment, optional shop response).
   - **Live Slot Picker & Booking Form (`data-testid="driver-booking-form"`):** Displays attached Virtual Pre-Diagnosis badge (with `DO_NOT_DRIVE` auto-disabling `is_waiter`!), shop-timezone slots (`48px` touch buttons), contact + vehicle fields, submits `POST /v1/public/book/:slug/requests` with `preferred_tech_user_id` & `virtual_diagnosis_jsonb`, and renders confirmation with `request_ref` + non-binding reminder.
4. **`apps/web/src/components/portal/CustomerPortalClient.tsx` (`/approve/[token]`):**
   - Fetches `/v1/portal/:token/review-eligibility` when token loads. When `eligible` or `existing_review` is present (for `READY_PICKUP` / `INVOICED` / `CLOSED` ROs), renders **Verified Service Review Card** (`data-testid="portal-verified-review-card"`) with 5 interactive star rows (`Overall`, `Communication`, `Price Transparency`, `Workmanship`, `Timeliness`), comment box, and `Submit Verified Review` button (`POST /v1/portal/:token/review`).
5. **`apps/web/src/app/(counter)/counter/settings/page.tsx`:**
   - Inside `Team & Adapters` tab (or dedicated `Public Driver Profiles & Reviews` section in `Team & Adapters`), adds:
     - Shop Amenities checkboxes + Business Hours editor (`PATCH /v1/shop/settings`).
     - Per-tech **Public Mechanic Profile Editor** (`display_name`, `title`, `years_experience`, ASE cert toggle pills, specialties, bio, `is_public`, `accepting_requests`, `Save Public Profile` -> `PATCH /v1/shop/mechanics/:userId`).
     - **Verified Customer Reviews** panel (`GET /v1/shop/reviews`) with reply / publish toggle (`PATCH /v1/shop/reviews/:id`).
   - Also surface `preferred_tech_name`, `safety_triage_level`, and `virtual_diagnosis_jsonb` summary badge on `/counter/schedule` appointment cards (`apps/web/src/app/(counter)/counter/schedule/page.tsx`).
6. **`apps/web/src/app/page.tsx`:**
   - Adds a **Customer Companion App (`/drivers`)** launch card (`data-testid="driver-app-cta"`) linking to `/drivers` and `/drivers/diagnose` (with zero hardcoded demo shop names -> `DEBRAND_CLEAN`).

---

## 6. Disjoint Stage 2 Ownership Map & Gate Acceptance Criteria

### 6.1 Disjoint Worker Ownership Map
| Stage 2 Worker | Exclusive Write Scope | Must NOT Touch |
| :--- | :--- | :--- |
| **`db-rls-builder`** | `packages/db/migrations/0010_customer_companion_app.sql`, `packages/db/src/{schema.ts,seed.ts}`, `packages/db/src/client.test.ts` | `packages/contracts/**`, `packages/finance/**`, `apps/**` |
| **`contracts-finance-builder`** | `packages/contracts/src/{drivers.ts,virtual-triage.ts,index.ts}`, `packages/contracts/tests/contracts.test.ts`, `packages/finance/src/{virtual-estimate.ts,index.ts}`, `packages/finance/tests/{finance.test.ts,finance.property.test.ts}` | `packages/db/**`, `apps/**` |
| **`api-drivers-builder`** | `apps/api/src/server.ts`, `apps/api/src/routes/{drivers.ts,booking.ts,portal.ts,settings.ts,schedule-comms.ts}`, `apps/api/tests/v19.test.ts` | `packages/db/**`, `packages/contracts/**`, `packages/finance/**`, `apps/web/**` |
| **`drivers-pwa-ui-builder`** | `apps/web/src/app/manifest.ts`, `apps/web/src/app/page.tsx`, `apps/web/src/app/drivers/manifest.webmanifest/route.ts`, `apps/web/src/app/(drivers)/**`, `apps/web/src/components/drivers/**`, `apps/web/src/lib/drivers-api.ts` | `apps/api/**`, `packages/**`, `CustomerPortalClient.tsx`, `settings/page.tsx` |
| **`portal-settings-ui-builder`** | `apps/web/src/lib/api-client.ts`, `apps/web/src/components/portal/CustomerPortalClient.tsx`, `apps/web/src/app/(counter)/counter/settings/page.tsx`, `apps/web/src/app/(counter)/counter/schedule/page.tsx` | `apps/api/**`, `packages/**`, `apps/web/src/app/(drivers)/**`, `apps/web/src/components/drivers/**` |
| **`qa-security-verifier`** | `tests/e2e/stage11-v19.spec.ts`, `tests/rls/rls-penetration.test.ts` (if adding `0010` tables check) | Production source files |

*(Note: `apps/web/src/lib/drivers-api.ts` is separated from `apps/web/src/lib/api-client.ts` so `drivers-pwa-ui-builder` and `portal-settings-ui-builder` have zero file overlap!)*

### 6.2 Gate 1 & Stage 2 Verification Criteria
1. **Database & RLS Proofs (`tests/rls/rls-penetration.test.ts` & `apps/api/tests/v19.test.ts`):**
   - `mechanic_profiles` and `customer_reviews` pass `ENABLE + FORCE ROW LEVEL SECURITY` assertion; `om_portal` fails with `42501` on direct `SELECT/INSERT/UPDATE/DELETE` against both tables.
   - `seedTwoShops()` stays 100% untouched (Shop A customer count = `1`, `tests/rls/rls-penetration.test.ts:80` passes).
   - `public.list_public_shops(...)` returns non-PII rows via `om_portal`, honors clamped Haversine bounding box, and never exposes `email`, `phone_e164`, `password_hash`, `unit_cost_cents`, or `gp_bps`.
   - `POST /v1/portal/:token/review` enforces `422 RO_NOT_COMPLETED` on open ROs and `409 REVIEW_ALREADY_EXISTS` on duplicate `(shop_id, ro_id)` (`uq_customer_reviews_shop_ro`).
   - `POST /v1/public/book/:slug/requests` enforces `409 SLOT_UNAVAILABLE` / `409 TECH_SLOT_UNAVAILABLE`, forces `is_waiter = false` on `DO_NOT_DRIVE`, and never echoes `customer_id`, `vehicle_id`, or `customer_phone`.
2. **Contracts & Pure `BigInt` Property Tests (`packages/contracts` & `packages/finance`):**
   - `toPublicVirtualDiagnosisDTO` strips/rejects all forbidden wholesale & PII keys; 14 symptom rules + `classifySaeJ2012Dtc` + CA BAR `16 CCR § 3353` disclaimer + `DO_NOT_DRIVE` NHTSA `ParkIt` escalation verified.
   - 10,000-run property test for `calculateVirtualRepairEstimateRange` proving exact `BigInt` determinism, `0n <= low <= high`, `ECONOMY <= OE_EQUIVALENT <= OEM`, and zero float drift.
3. **E2E Playwright + Dual-Theme Visual QA (`tests/e2e/stage11-v19.spec.ts` `Z43`–`Z46`):**
   - `Z43`: `/drivers` shop directory + filter + `/drivers/manifest.webmanifest` & `/` Driver App CTA.
   - `Z44`: `/drivers/diagnose` visual symptom triage (`DO_NOT_DRIVE` crimson alert + `SERVICE_SOON` `Good / Better / Best` ballpark + CA BAR `16 CCR § 3353` disclaimer + NHTSA VIN decode).
   - `Z45`: `/drivers/[slug]` ASE mechanic profile selection (`preferred_tech_user_id`), verified 4-category reviews, live slot booking -> Counter Schedule advisor view.
   - `Z46`: `/approve/[token]` verified review submission -> persisted on `/drivers/[slug]` + duplicate blocked + Counter Settings public mechanic profile editor.
   - `0px` horizontal overflow and `0` `axe-core` `color-contrast` violations across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes.
   - **`DEBRAND_CLEAN`:** `rg -rn -i "genuine" apps/web/src apps/api/src` returns zero matches.
