-- OpenMechanic V1.7 — 0008_parts_marketplace_and_job_intel.sql
-- Local Parts Marketplace, Cross-Reference Interchange, Supplier SLA/Reviews, and Job Intel Playbooks

-- ============================================================================
-- 1. Shops: Geographic Anchor Coordinates
-- ============================================================================

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;

-- ============================================================================
-- 2. Supplier Branches (Local Geo-Ranked Warehouses & Commission Contracts)
-- ============================================================================

CREATE TABLE public.supplier_branches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  branch_code TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  state_code TEXT,
  postal_code TEXT,
  phone TEXT,
  latitude DOUBLE PRECISION CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude DOUBLE PRECISION CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  delivery_radius_miles INTEGER NOT NULL DEFAULT 25 CHECK (delivery_radius_miles >= 0 AND delivery_radius_miles <= 500),
  hotshot_eta_minutes INTEGER NOT NULL DEFAULT 45 CHECK (hotshot_eta_minutes >= 5 AND hotshot_eta_minutes <= 10080),
  cutoff_time_local TIME NOT NULL DEFAULT '16:30:00',
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
  supports_hotshot BOOLEAN NOT NULL DEFAULT true,
  supports_will_call BOOLEAN NOT NULL DEFAULT true,
  marketplace_commission_bps INTEGER NOT NULL DEFAULT 0
    CHECK (marketplace_commission_bps >= 0 AND marketplace_commission_bps <= 2500),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, vendor_id, branch_code)
);

CREATE INDEX idx_supplier_branches_shop_vendor
  ON public.supplier_branches (shop_id, vendor_id);

CREATE INDEX idx_supplier_branches_shop_geo
  ON public.supplier_branches (shop_id, latitude, longitude)
  WHERE is_active = true AND latitude IS NOT NULL AND longitude IS NOT NULL;

ALTER TABLE public.vendor_catalog_items
  ADD COLUMN IF NOT EXISTS supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_vendor_catalog_items_shop_branch
  ON public.vendor_catalog_items (shop_id, supplier_branch_id)
  WHERE supplier_branch_id IS NOT NULL;

-- ============================================================================
-- 3. Part Interchange Codes (Normalized Multi-Tier Cross-Reference)
-- ============================================================================

CREATE TABLE public.part_interchange_codes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_catalog_item_id UUID REFERENCES vendor_catalog_items(id) ON DELETE CASCADE,
  oem_part_number TEXT NOT NULL,
  oem_part_norm TEXT GENERATED ALWAYS AS (
    regexp_replace(upper(oem_part_number), '[^A-Z0-9]', '', 'g')
  ) STORED,
  interchange_sku TEXT NOT NULL,
  interchange_sku_norm TEXT GENERATED ALWAYS AS (
    regexp_replace(upper(interchange_sku), '[^A-Z0-9]', '', 'g')
  ) STORED,
  brand TEXT,
  brand_tier TEXT NOT NULL CHECK (brand_tier IN ('OEM', 'OE_EQUIVALENT', 'PREMIUM', 'ECONOMY')),
  year_from SMALLINT CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to SMALLINT CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  make_norm TEXT,
  model_norm TEXT,
  engine_spec TEXT,
  source_type TEXT NOT NULL DEFAULT 'SHOP_UPLOAD'
    CHECK (source_type IN ('SHOP_UPLOAD', 'SUPPLIER_FEED', 'PO_HISTORY')),
  confidence_score SMALLINT NOT NULL DEFAULT 80 CHECK (confidence_score >= 0 AND confidence_score <= 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to)
);

CREATE UNIQUE INDEX uq_part_interchange_codes_dedup
  ON public.part_interchange_codes (
    shop_id,
    oem_part_norm,
    interchange_sku_norm,
    brand_tier,
    COALESCE(vendor_catalog_item_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX idx_part_interchange_shop_oem_norm
  ON public.part_interchange_codes (shop_id, oem_part_norm text_pattern_ops);

CREATE INDEX idx_part_interchange_shop_sku_norm
  ON public.part_interchange_codes (shop_id, interchange_sku_norm text_pattern_ops);

CREATE INDEX idx_part_interchange_shop_ymm
  ON public.part_interchange_codes (shop_id, make_norm, model_norm, year_from, year_to);

CREATE INDEX idx_part_interchange_oem_trgm
  ON public.part_interchange_codes USING GIN (oem_part_norm gin_trgm_ops);

CREATE INDEX idx_part_interchange_sku_trgm
  ON public.part_interchange_codes USING GIN (interchange_sku_norm gin_trgm_ops);

-- ============================================================================
-- 4. Purchase Orders: Marketplace SLA, Tracking & Commission Attribution
-- ============================================================================

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_method TEXT NOT NULL DEFAULT 'HOTSHOT_VAN'
    CHECK (delivery_method IN ('HOTSHOT_VAN', 'COURIER', 'SCHEDULED_ROUTE', 'WILL_CALL', 'CARRIER')),
  ADD COLUMN IF NOT EXISTS tracking_number TEXT,
  ADD COLUMN IF NOT EXISTS promised_eta_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (sla_status IN ('PENDING', 'ON_TIME', 'AT_RISK', 'LATE', 'MISSED')),
  ADD COLUMN IF NOT EXISTS marketplace_commission_bps INTEGER NOT NULL DEFAULT 0
    CHECK (marketplace_commission_bps >= 0 AND marketplace_commission_bps <= 2500),
  ADD COLUMN IF NOT EXISTS estimated_marketplace_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (estimated_marketplace_fee_cents >= 0),
  ADD COLUMN IF NOT EXISTS po_source TEXT NOT NULL DEFAULT 'MANUAL'
    CHECK (po_source IN ('MANUAL', 'MARKETPLACE', 'PARTSTECH', 'NEXPART', 'WORLDPAC'));

CREATE INDEX IF NOT EXISTS idx_purchase_orders_shop_sla
  ON public.purchase_orders (shop_id, sla_status, promised_eta_at);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_shop_ro_status
  ON public.purchase_orders (shop_id, ro_id, status, promised_eta_at)
  WHERE ro_id IS NOT NULL;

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
  CHECK (scope IN ('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH'));

-- ============================================================================
-- 5. Supplier Part Reviews (PO-Verified Accountability Gate)
-- ============================================================================

CREATE TABLE public.supplier_part_reviews (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  reviewer_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  fitment_ok BOOLEAN NOT NULL DEFAULT true,
  delivery_on_time BOOLEAN NOT NULL DEFAULT true,
  comeback_flag BOOLEAN NOT NULL DEFAULT false,
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, purchase_order_id)
);

CREATE INDEX idx_supplier_part_reviews_shop_vendor
  ON public.supplier_part_reviews (shop_id, vendor_id, created_at DESC);

CREATE INDEX idx_supplier_part_reviews_shop_branch
  ON public.supplier_part_reviews (shop_id, supplier_branch_id)
  WHERE supplier_branch_id IS NOT NULL;

-- ============================================================================
-- 6. Job Intelligence Playbooks (Strict Legal/Provenance & SAE J2012 Checks)
-- ============================================================================

CREATE TABLE public.job_intel_playbooks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  make TEXT,
  model TEXT,
  year_from SMALLINT CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to SMALLINT CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  engine_pattern TEXT,
  dtc_code TEXT CHECK (dtc_code IS NULL OR dtc_code ~ '^[PBCU][0-9A-FX]{4}$'),
  job_keyword TEXT NOT NULL,
  title TEXT NOT NULL,
  likely_causes_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  pre_bid_gotchas TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  companion_parts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  tech_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  typical_hours NUMERIC(6,2) CHECK (typical_hours IS NULL OR typical_hours >= 0),
  source_type TEXT NOT NULL CHECK (
    source_type IN ('SHOP_AUTHORED', 'COMMUNITY_CC_BY_SA', 'NHTSA_DERIVED', 'HISTORICAL_LEARNED')
  ),
  attribution_text TEXT,
  verified_count INTEGER NOT NULL DEFAULT 0 CHECK (verified_count >= 0),
  last_verified_at TIMESTAMPTZ,
  last_verified_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to),
  CHECK (source_type <> 'COMMUNITY_CC_BY_SA' OR (attribution_text IS NOT NULL AND btrim(attribution_text) <> '')),
  CHECK (dtc_code IS NULL OR dtc_code !~ '^[PBCU][13]' OR (make IS NOT NULL AND btrim(make) <> ''))
);

CREATE INDEX idx_job_intel_playbooks_shop_dtc
  ON public.job_intel_playbooks (shop_id, dtc_code)
  WHERE dtc_code IS NOT NULL;

CREATE INDEX idx_job_intel_playbooks_shop_ymm
  ON public.job_intel_playbooks (shop_id, lower(make), lower(model), year_from, year_to);

CREATE INDEX idx_job_intel_playbooks_keyword_trgm
  ON public.job_intel_playbooks USING GIN (job_keyword gin_trgm_ops);

CREATE INDEX idx_job_intel_playbooks_title_trgm
  ON public.job_intel_playbooks USING GIN (title gin_trgm_ops);

-- ============================================================================
-- 7. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & Least-Privilege Grants
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  v17_tables TEXT[] := ARRAY[
    'supplier_branches',
    'part_interchange_codes',
    'supplier_part_reviews',
    'job_intel_playbooks'
  ];
BEGIN
  FOREACH tbl IN ARRAY v17_tables LOOP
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
END
$$;
