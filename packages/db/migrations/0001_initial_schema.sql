-- OpenMechanic Stage 2A — 0001_initial_schema.sql
-- PostgreSQL 17 canonical relational schema
-- All monetary columns use BIGINT minor-unit cents.
-- All quantities use NUMERIC(10,4); labor/flagged hours use NUMERIC(8,2).
-- All timestamps use TIMESTAMPTZ (UTC).

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- RFC 9562 UUIDv7 generator for PostgreSQL 17
CREATE OR REPLACE FUNCTION uuid_generate_v7()
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
  v_time timestamp with time zone := clock_timestamp();
  v_unix_ms bigint;
  v_rand bytea;
  v_bytes bytea;
BEGIN
  v_unix_ms := floor(extract(epoch FROM v_time) * 1000)::bigint;
  v_rand := gen_random_bytes(10);

  -- 48-bit big-endian Unix timestamp in milliseconds
  v_bytes := set_byte(
    set_byte(
      set_byte(
        set_byte(
          set_byte(
            set_byte(
              decode('000000000000', 'hex') || v_rand,
              0, ((v_unix_ms >> 40) & 255)::int
            ),
            1, ((v_unix_ms >> 32) & 255)::int
          ),
          2, ((v_unix_ms >> 24) & 255)::int
        ),
        3, ((v_unix_ms >> 16) & 255)::int
      ),
      4, ((v_unix_ms >> 8) & 255)::int
    ),
    5, (v_unix_ms & 255)::int
  );

  -- Set version 7 (0111xxxx at byte 6) and RFC 4122/9562 variant (10xxxxxx at byte 8)
  v_bytes := set_byte(v_bytes, 6, (get_byte(v_bytes, 6) & 15) | 112);
  v_bytes := set_byte(v_bytes, 8, (get_byte(v_bytes, 8) & 63) | 128);

  RETURN encode(v_bytes, 'hex')::uuid;
END;
$$;

-- ============================================================================
-- 1. Tenancy & IAM
-- ============================================================================

CREATE TABLE organizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  billing_tier TEXT NOT NULL DEFAULT 'SELF_HOSTED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE shops (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  state_code TEXT NOT NULL,
  compliance_profile TEXT NOT NULL CHECK (compliance_profile IN ('CA_BAR', 'FL_559', 'NY_82', 'STANDARD')),
  state_reg_label TEXT,
  state_reg_number TEXT,
  epa_number TEXT,
  warranty_terms_text TEXT,
  shop_supplies_disclosure_text TEXT,
  encrypted_provider_secrets_jsonb JSONB,
  encryption_key_id INTEGER NOT NULL DEFAULT 1,
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles',
  next_ro_number INTEGER NOT NULL DEFAULT 1001 CHECK (next_ro_number >= 1),
  next_invoice_number INTEGER NOT NULL DEFAULT 1001 CHECK (next_invoice_number >= 1),
  ro_number_offset INTEGER NOT NULL DEFAULT 1001 CHECK (ro_number_offset >= 1),
  invoice_number_offset INTEGER NOT NULL DEFAULT 1001 CHECK (invoice_number_offset >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shops_organization_id ON shops (organization_id);

CREATE TABLE roles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES shops(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code IN ('OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER', 'TECH', 'BOOKKEEPER')),
  permissions_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_roles_system_code ON roles (code) WHERE shop_id IS NULL;
CREATE UNIQUE INDEX uq_roles_shop_code ON roles (shop_id, code) WHERE shop_id IS NOT NULL;

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  hourly_base_rate_cents BIGINT NOT NULL DEFAULT 0 CHECK (hourly_base_rate_cents >= 0),
  flat_rate_cents BIGINT NOT NULL DEFAULT 0 CHECK (flat_rate_cents >= 0),
  pin_hash TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_users_email_lower ON users (lower(btrim(email)));
CREATE INDEX idx_users_shop_id ON users (shop_id);
CREATE INDEX idx_users_organization_id ON users (organization_id);

CREATE TABLE user_shop_roles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, user_id, role_id)
);

CREATE INDEX idx_user_shop_roles_user_id ON user_shop_roles (user_id);

-- ============================================================================
-- 2. Templates, Tax & Pricing Matrices
-- ============================================================================

CREATE TABLE tax_jurisdiction_profiles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  parts_taxable BOOLEAN NOT NULL DEFAULT true,
  repair_labor_taxable BOOLEAN NOT NULL DEFAULT false,
  diag_labor_taxable BOOLEAN NOT NULL DEFAULT false,
  sublet_taxable BOOLEAN NOT NULL DEFAULT false,
  shop_supply_taxable BOOLEAN NOT NULL DEFAULT false,
  hazmat_taxable BOOLEAN NOT NULL DEFAULT false,
  core_taxable BOOLEAN NOT NULL DEFAULT false,
  refund_tax_on_core_return BOOLEAN NOT NULL DEFAULT true,
  tax_calculation_mode TEXT NOT NULL DEFAULT 'BUCKET_HALF_UP' CHECK (tax_calculation_mode IN ('BUCKET_HALF_UP', 'LINE_HALF_UP')),
  combined_rate_ppm INTEGER NOT NULL CHECK (combined_rate_ppm >= 0 AND combined_rate_ppm <= 1000000),
  components_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  shop_supply_rule_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tax_jurisdiction_profiles_shop_id ON tax_jurisdiction_profiles (shop_id);

CREATE TABLE labor_matrices (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  base_rate_cents BIGINT NOT NULL CHECK (base_rate_cents >= 0),
  mode TEXT NOT NULL CHECK (mode IN ('FLAT', 'TIERED_HOURS')),
  tiers_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_labor_matrices_shop_id ON labor_matrices (shop_id);

CREATE TABLE parts_matrices (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('MULTIPLIER', 'TARGET_GP', 'COMPOUND_GRADUATED')),
  min_gp_floor_bps INTEGER NOT NULL DEFAULT 0 CHECK (min_gp_floor_bps >= 0 AND min_gp_floor_bps < 9900),
  tiers_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_parts_matrices_shop_id ON parts_matrices (shop_id);

CREATE TABLE canned_jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'GENERAL',
  customer_description TEXT,
  default_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00 CHECK (default_hours >= 0),
  is_smart_job BOOLEAN NOT NULL DEFAULT false,
  smart_placeholders_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, code)
);

CREATE TABLE canned_job_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  canned_job_id UUID NOT NULL REFERENCES canned_jobs(id) ON DELETE CASCADE,
  line_type TEXT NOT NULL CHECK (line_type IN ('PART', 'REPAIR_LABOR', 'DIAGNOSTIC_LABOR', 'SUBLET', 'SHOP_SUPPLY', 'HAZMAT_FEE', 'TIRE_FEE', 'CORE_DEPOSIT', 'DISCOUNT')),
  description TEXT NOT NULL,
  qty NUMERIC(10,4) NOT NULL DEFAULT 1.0000,
  billed_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00,
  unit_cost_cents BIGINT NOT NULL DEFAULT 0,
  unit_price_cents BIGINT NOT NULL DEFAULT 0,
  is_placeholder BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_canned_job_lines_job ON canned_job_lines (shop_id, canned_job_id, sort_order);

-- ============================================================================
-- 3. CRM & Fleet
-- ============================================================================

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_type TEXT NOT NULL DEFAULT 'RETAIL' CHECK (customer_type IN ('RETAIL', 'FLEET')),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  company_name TEXT,
  phone_e164 TEXT,
  email TEXT,
  sms_opt_in BOOLEAN NOT NULL DEFAULT false,
  tax_exempt BOOLEAN NOT NULL DEFAULT false,
  tax_exempt_cert_no TEXT,
  fee_exempt BOOLEAN NOT NULL DEFAULT false,
  fleet_credit_limit_cents BIGINT NOT NULL DEFAULT 0 CHECK (fleet_credit_limit_cents >= 0),
  payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days IN (0, 15, 30)),
  default_labor_matrix_id UUID REFERENCES labor_matrices(id) ON DELETE SET NULL,
  default_parts_matrix_id UUID REFERENCES parts_matrices(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_customers_shop_id ON customers (shop_id);
CREATE INDEX idx_customers_shop_phone ON customers (shop_id, phone_e164);

CREATE TABLE vehicles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  vin VARCHAR(17),
  vin_check_digit_valid BOOLEAN,
  license_plate TEXT,
  plate_state TEXT,
  year INTEGER,
  make TEXT,
  model TEXT,
  trim TEXT,
  engine TEXT,
  transmission TEXT,
  drivetrain TEXT,
  gvwr TEXT,
  odometer_last INTEGER CHECK (odometer_last IS NULL OR odometer_last >= 0),
  odometer_unit TEXT NOT NULL DEFAULT 'MI' CHECK (odometer_unit IN ('MI', 'KM')),
  nhtsa_decode_jsonb JSONB,
  override_labor_rate_cents BIGINT CHECK (override_labor_rate_cents IS NULL OR override_labor_rate_cents >= 0),
  notes TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_vehicles_shop_customer ON vehicles (shop_id, customer_id);
CREATE INDEX idx_vehicles_shop_vin ON vehicles (shop_id, vin);

-- ============================================================================
-- 4. Vendors, Provider Accounts & Inventory
-- ============================================================================

CREATE TABLE vendors (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  account_number TEXT,
  adapter_type TEXT NOT NULL DEFAULT 'MANUAL' CHECK (adapter_type IN ('MANUAL', 'PARTSTECH', 'NEXPART', 'WORLDPAC', 'LOCAL_CSV')),
  encrypted_credentials_jsonb JSONB,
  encryption_key_id INTEGER NOT NULL DEFAULT 1,
  payment_terms TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_vendors_shop_id ON vendors (shop_id);

CREATE TABLE shop_provider_accounts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_account_id TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_account_id)
);

CREATE INDEX idx_shop_provider_accounts_shop ON shop_provider_accounts (shop_id);

CREATE TABLE inventory_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  brand TEXT,
  description TEXT NOT NULL,
  bin_location TEXT,
  qty_on_hand NUMERIC(10,4) NOT NULL DEFAULT 0.0000,
  qty_reserved NUMERIC(10,4) NOT NULL DEFAULT 0.0000,
  reorder_point NUMERIC(10,4) NOT NULL DEFAULT 0.0000,
  avg_cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (avg_cost_cents >= 0),
  default_retail_cents BIGINT NOT NULL DEFAULT 0 CHECK (default_retail_cents >= 0),
  default_core_cents BIGINT NOT NULL DEFAULT 0 CHECK (default_core_cents >= 0),
  is_consumable_supply BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, sku)
);

-- ============================================================================
-- 5. Repair Orders, Revisions, Authorizations & Approval Portal
-- ============================================================================

CREATE TABLE repair_orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_number INTEGER NOT NULL CHECK (ro_number >= 1),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  advisor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  lead_tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  bay_label TEXT,
  key_tag TEXT,
  is_waiter BOOLEAN NOT NULL DEFAULT false,
  fleet_po_number TEXT,
  lane_status TEXT NOT NULL DEFAULT 'INTAKE' CHECK (
    lane_status IN (
      'INTAKE', 'INSPECTION', 'AWAITING_AUTH', 'WAITING_PARTS',
      'IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP', 'INVOICED', 'CLOSED', 'VOIDED'
    )
  ),
  odometer_in INTEGER CHECK (odometer_in IS NULL OR odometer_in >= 0),
  odometer_out INTEGER CHECK (odometer_out IS NULL OR odometer_out >= 0),
  customer_concern TEXT,
  is_teardown BOOLEAN NOT NULL DEFAULT false,
  teardown_meta_jsonb JSONB,
  old_parts_return_pref TEXT NOT NULL DEFAULT 'NOT_REQUESTED' CHECK (
    old_parts_return_pref IN ('NOT_REQUESTED', 'RETURN_REQUESTED', 'WAIVED', 'EXEMPT_CORE_OR_WARRANTY')
  ),
  promised_at TIMESTAMPTZ,
  active_authorized_revision_id UUID,
  locked_financial_version INTEGER NOT NULL DEFAULT 0,
  finalized_invoice_id UUID,
  promised_ceiling_cents BIGINT NOT NULL DEFAULT 0 CHECK (promised_ceiling_cents >= 0),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, ro_number)
);

-- Composite performance index for Dispatch Board (target < 15 ms on 100+ active ROs)
CREATE INDEX idx_repair_orders_dispatch_board ON repair_orders (shop_id, lane_status, updated_at DESC);
CREATE INDEX idx_repair_orders_vehicle ON repair_orders (shop_id, vehicle_id);
CREATE INDEX idx_repair_orders_customer ON repair_orders (shop_id, customer_id);

CREATE TABLE ro_revisions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
  revision_type TEXT NOT NULL CHECK (revision_type IN ('INITIAL_ESTIMATE', 'SUPPLEMENT', 'TEARDOWN', 'REVERSAL')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'AUTHORIZED', 'DECLINED', 'SUPERSEDED')),
  snapshot_jsonb JSONB NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  authorized_ceiling_cents BIGINT NOT NULL DEFAULT 0 CHECK (authorized_ceiling_cents >= 0),
  parts_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  labor_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  sublet_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  fees_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  cores_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  tax_cents BIGINT NOT NULL DEFAULT 0,
  grand_total_cents BIGINT NOT NULL DEFAULT 0,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, ro_id, revision_number)
);

CREATE INDEX idx_ro_revisions_shop_ro ON ro_revisions (shop_id, ro_id, revision_number DESC);

CREATE TABLE authorization_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
  ro_revision_id UUID NOT NULL REFERENCES ro_revisions(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('PORTAL_ESIGN', 'SMS_CONFIRM', 'PHONE_ORAL', 'IN_PERSON_SIGN', 'FLEET_PO')),
  authorizer_name TEXT NOT NULL,
  authorizer_contact TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  signature_svg_or_s3_key TEXT,
  old_parts_return_ack BOOLEAN NOT NULL DEFAULT false,
  delta_cents BIGINT NOT NULL DEFAULT 0,
  authorized_total_cents BIGINT NOT NULL DEFAULT 0,
  recorded_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  authorized_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_authorization_events_shop_ro ON authorization_events (shop_id, ro_id, authorized_at DESC);

CREATE TABLE approval_tokens (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  ro_revision_id UUID NOT NULL REFERENCES ro_revisions(id) ON DELETE CASCADE,
  token_hash BYTEA NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_approval_tokens_shop_ro ON approval_tokens (shop_id, ro_id);

-- ============================================================================
-- 6. Digital Vehicle Inspections (DVI)
-- ============================================================================

CREATE TABLE inspections (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  template_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'FULL_DVI' CHECK (mode IN ('QUICK_CHECK', 'FULL_DVI')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'IN_PROGRESS', 'SUBMITTED')),
  intro_video_media_id UUID,
  tech_summary TEXT,
  submitted_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_inspections_shop_ro ON inspections (shop_id, ro_id);

CREATE TABLE inspection_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  inspection_id UUID NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  condition TEXT NOT NULL DEFAULT 'UNCHECKED' CHECK (condition IN ('UNCHECKED', 'PASS', 'MONITOR', 'URGENT', 'NA')),
  measurement_text TEXT,
  tech_note TEXT,
  advisor_note TEXT,
  suggested_canned_job_id UUID REFERENCES canned_jobs(id) ON DELETE SET NULL,
  updated_by_device_id TEXT,
  condition_updated_at TIMESTAMPTZ,
  measurement_updated_at TIMESTAMPTZ,
  tech_note_updated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_inspection_items_inspection ON inspection_items (shop_id, inspection_id, sort_order);

CREATE TABLE inspection_media (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  inspection_id UUID NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  inspection_item_id UUID REFERENCES inspection_items(id) ON DELETE CASCADE,
  client_media_uuid UUID NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('PHOTO', 'VIDEO')),
  s3_key TEXT NOT NULL,
  thumb_s3_key TEXT,
  annotation_jsonb JSONB,
  mime_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  duration_sec INTEGER CHECK (duration_sec IS NULL OR duration_sec >= 0),
  upload_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (upload_status IN ('PENDING', 'UPLOADED', 'FAILED')),
  needs_advisor_review BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, client_media_uuid)
);

CREATE INDEX idx_inspection_media_inspection ON inspection_media (shop_id, inspection_id);

-- ============================================================================
-- 7. Jobs, Line Items, Purchase Orders, Cores & Warranty/RMA
-- ============================================================================

CREATE TABLE jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  option_group_id UUID,
  option_tier TEXT NOT NULL DEFAULT 'SINGLE' CHECK (option_tier IN ('SINGLE', 'GOOD', 'BETTER', 'BEST')),
  title TEXT NOT NULL,
  customer_description TEXT,
  tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  canned_job_id UUID REFERENCES canned_jobs(id) ON DELETE SET NULL,
  inspection_item_id UUID REFERENCES inspection_items(id) ON DELETE SET NULL,
  approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'AUTHORIZED', 'DECLINED', 'DEFERRED')),
  work_status TEXT NOT NULL DEFAULT 'NOT_STARTED' CHECK (work_status IN ('NOT_STARTED', 'WAITING_PARTS', 'IN_PROGRESS', 'COMPLETED')),
  authorized_revision_id UUID REFERENCES ro_revisions(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Composite performance index for Counter RO Load
CREATE INDEX idx_jobs_shop_ro_sort ON jobs (shop_id, ro_id, sort_order);

CREATE TABLE purchase_orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  po_number TEXT NOT NULL,
  ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  vendor_order_id TEXT,
  vendor_invoice_no TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (
    status IN ('DRAFT', 'SUBMITTED', 'ACKNOWLEDGED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'BILLED', 'CANCELLED')
  ),
  expected_at TIMESTAMPTZ,
  ordered_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, idempotency_key),
  UNIQUE (shop_id, po_number)
);

CREATE INDEX idx_purchase_orders_shop_ro ON purchase_orders (shop_id, ro_id);

CREATE TABLE line_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  job_id UUID NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  line_type TEXT NOT NULL CHECK (
    line_type IN (
      'PART', 'REPAIR_LABOR', 'DIAGNOSTIC_LABOR', 'SUBLET',
      'SHOP_SUPPLY', 'HAZMAT_FEE', 'TIRE_FEE', 'CORE_DEPOSIT', 'DISCOUNT'
    )
  ),
  discount_tax_scope TEXT CHECK (
    discount_tax_scope IS NULL OR
    discount_tax_scope IN ('PRO_RATA_BY_SUBTOTAL', 'PARTS_ONLY', 'LABOR_ONLY', 'PRE_TAX_NON_TAXABLE')
  ),
  part_condition TEXT NOT NULL DEFAULT 'NONE' CHECK (part_condition IN ('NEW', 'OEM', 'USED', 'REBUILT', 'RECONDITIONED', 'NONE')),
  description TEXT NOT NULL,
  sku TEXT,
  brand TEXT,
  vendor_id UUID REFERENCES vendors(id) ON DELETE SET NULL,
  inventory_item_id UUID REFERENCES inventory_items(id) ON DELETE SET NULL,
  po_line_id UUID,
  qty NUMERIC(10,4) NOT NULL DEFAULT 1.0000,
  billed_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00,
  flagged_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00,
  unit_cost_cents BIGINT NOT NULL DEFAULT 0,
  unit_price_cents BIGINT NOT NULL DEFAULT 0,
  core_cost_cents BIGINT NOT NULL DEFAULT 0,
  core_price_cents BIGINT NOT NULL DEFAULT 0,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  line_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  is_taxable BOOLEAN NOT NULL DEFAULT true,
  tax_category TEXT NOT NULL CHECK (tax_category IN ('PARTS', 'LABOR', 'DIAG_LABOR', 'SUBLET', 'FEE', 'CORE', 'EXEMPT')),
  labor_rate_cents BIGINT NOT NULL DEFAULT 0,
  matrix_tier_label TEXT,
  tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  is_locked_by_auth BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_line_items_discount_scope CHECK (line_type <> 'DISCOUNT' OR discount_tax_scope IS NOT NULL)
);

-- Composite performance index for 50-line RO load (target < 15 ms)
CREATE INDEX idx_line_items_shop_ro_sort ON line_items (shop_id, ro_id, sort_order);
CREATE INDEX idx_line_items_shop_job_sort ON line_items (shop_id, job_id, sort_order);

CREATE TABLE po_lines (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  po_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  ro_line_item_id UUID REFERENCES line_items(id) ON DELETE SET NULL,
  sku TEXT NOT NULL,
  brand TEXT,
  description TEXT NOT NULL,
  qty_ordered NUMERIC(10,4) NOT NULL CHECK (qty_ordered > 0),
  qty_received NUMERIC(10,4) NOT NULL DEFAULT 0.0000 CHECK (qty_received >= 0),
  qty_returned NUMERIC(10,4) NOT NULL DEFAULT 0.0000 CHECK (qty_returned >= 0),
  unit_cost_cents BIGINT NOT NULL DEFAULT 0,
  core_cost_cents BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'BACKORDERED', 'RECEIVED', 'RETURNED', 'CANCELLED')),
  received_at TIMESTAMPTZ,
  bin_location TEXT
);

CREATE INDEX idx_po_lines_shop_po ON po_lines (shop_id, po_id);

CREATE TABLE core_returns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
  ro_line_item_id UUID NOT NULL REFERENCES line_items(id) ON DELETE RESTRICT,
  po_line_id UUID REFERENCES po_lines(id) ON DELETE SET NULL,
  unit_index INTEGER NOT NULL CHECK (unit_index >= 1),
  vendor_id UUID REFERENCES vendors(id) ON DELETE SET NULL,
  part_sku TEXT,
  description TEXT NOT NULL,
  customer_core_cents BIGINT NOT NULL DEFAULT 0 CHECK (customer_core_cents >= 0),
  customer_core_tax_cents BIGINT NOT NULL DEFAULT 0 CHECK (customer_core_tax_cents >= 0),
  vendor_core_cents BIGINT NOT NULL DEFAULT 0 CHECK (vendor_core_cents >= 0),
  customer_status TEXT NOT NULL DEFAULT 'CHARGED_TO_CUSTOMER' CHECK (
    customer_status IN ('CHARGED_TO_CUSTOMER', 'OLD_CORE_RETURNED', 'CREDITED_TO_CUSTOMER', 'EXEMPT_WAIVED')
  ),
  vendor_status TEXT NOT NULL DEFAULT 'PENDING_REMOVAL' CHECK (
    vendor_status IN ('PENDING_REMOVAL', 'IN_CORE_BIN', 'AWAITING_PICKUP', 'SHIPPED_TO_VENDOR', 'VENDOR_CREDITED', 'FORFEITED')
  ),
  vendor_credit_memo_no TEXT,
  pickup_driver_name TEXT,
  pickup_slip_media_key TEXT,
  credited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (ro_line_item_id, unit_index)
);

CREATE INDEX idx_core_returns_shop_ro ON core_returns (shop_id, ro_id);

CREATE TABLE warranty_rma_claims (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  original_ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
  original_po_line_id UUID REFERENCES po_lines(id) ON DELETE SET NULL,
  replacement_ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
  claim_type TEXT NOT NULL CHECK (claim_type IN ('PART_WARRANTY', 'DEFECTIVE_RMA', 'UNUSED_RETURN')),
  rma_number TEXT,
  install_date TIMESTAMPTZ,
  install_odometer INTEGER,
  failure_odometer INTEGER,
  part_credit_cents BIGINT NOT NULL DEFAULT 0,
  labor_claim_cents BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RMA_ISSUED', 'SHIPPED', 'CREDITED', 'DENIED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_warranty_rma_claims_shop ON warranty_rma_claims (shop_id, original_ro_id);

-- ============================================================================
-- 8. Invoicing, Credit Memos, Payments & Refunds
-- ============================================================================

CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
  invoice_number INTEGER NOT NULL CHECK (invoice_number >= 1),
  authorized_revision_id UUID NOT NULL REFERENCES ro_revisions(id) ON DELETE RESTRICT,
  snapshot_jsonb JSONB NOT NULL,
  parts_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  labor_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  sublet_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  fees_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  cores_subtotal_cents BIGINT NOT NULL DEFAULT 0,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  tax_cents BIGINT NOT NULL DEFAULT 0,
  grand_total_cents BIGINT NOT NULL DEFAULT 0,
  amount_paid_cents BIGINT NOT NULL DEFAULT 0,
  balance_due_cents BIGINT NOT NULL DEFAULT 0,
  ar_due_date TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIALLY_PAID', 'PAID', 'VOIDED')),
  void_reason TEXT,
  finalized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalized_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  UNIQUE (shop_id, invoice_number)
);

-- Allow void-and-reissue while preventing duplicate non-voided invoices per RO
CREATE UNIQUE INDEX uq_invoices_shop_ro_active ON invoices (shop_id, ro_id) WHERE status <> 'VOIDED';
CREATE INDEX idx_invoices_shop_status ON invoices (shop_id, status, finalized_at DESC);

CREATE TABLE credit_memos (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  credit_memo_number TEXT NOT NULL,
  reason TEXT NOT NULL,
  lines_jsonb JSONB NOT NULL,
  subtotal_cents BIGINT NOT NULL DEFAULT 0,
  tax_cents BIGINT NOT NULL DEFAULT 0,
  total_cents BIGINT NOT NULL DEFAULT 0,
  core_return_id UUID REFERENCES core_returns(id) ON DELETE RESTRICT,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, credit_memo_number)
);

-- Prevent double-refunding any individual core unit
CREATE UNIQUE INDEX uq_credit_memos_core_return ON credit_memos (core_return_id) WHERE core_return_id IS NOT NULL;
CREATE INDEX idx_credit_memos_shop_invoice ON credit_memos (shop_id, invoice_id);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  invoice_id UUID REFERENCES invoices(id) ON DELETE RESTRICT,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (
    provider IN ('STRIPE', 'SQUARE', 'HELCIM', 'MANUAL_TERMINAL', 'CASH', 'CHECK', 'ACH', 'FLEET_AR')
  ),
  tender_type TEXT NOT NULL CHECK (
    tender_type IN ('CARD', 'CASH', 'CHECK', 'ACH', 'WARRANTY_ESC', 'FLEET_ON_ACCOUNT')
  ),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  tip_cents BIGINT NOT NULL DEFAULT 0 CHECK (tip_cents >= 0),
  provider_payment_id TEXT,
  card_last4 VARCHAR(4),
  auth_code TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SETTLED', 'FAILED')),
  settled_at TIMESTAMPTZ,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, idempotency_key)
);

CREATE INDEX idx_payments_shop_invoice ON payments (shop_id, invoice_id);
CREATE INDEX idx_payments_shop_ro ON payments (shop_id, ro_id);

CREATE TABLE refunds (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  credit_memo_id UUID REFERENCES credit_memos(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  reason TEXT NOT NULL,
  provider_refund_id TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SETTLED', 'FAILED')),
  refunded_at TIMESTAMPTZ,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, idempotency_key)
);

CREATE INDEX idx_refunds_shop_invoice ON refunds (shop_id, invoice_id);

-- ============================================================================
-- 9. Payroll & Timekeeping
-- ============================================================================

CREATE TABLE tech_time_entries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  tech_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entry_kind TEXT NOT NULL CHECK (
    entry_kind IN ('SHIFT_CLOCK', 'JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')
  ),
  ro_id UUID REFERENCES repair_orders(id) ON DELETE RESTRICT,
  job_id UUID REFERENCES jobs(id) ON DELETE RESTRICT,
  line_item_id UUID REFERENCES line_items(id) ON DELETE RESTRICT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  clocked_minutes INTEGER NOT NULL DEFAULT 0 CHECK (clocked_minutes >= 0),
  flagged_hours NUMERIC(8,2) NOT NULL DEFAULT 0.00,
  override_reason TEXT,
  adjusted_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  pay_period_id UUID,
  is_locked_for_payroll BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Single-active-job mutex per technician per shop
CREATE UNIQUE INDEX uq_tech_time_entries_single_active_job
  ON tech_time_entries (shop_id, tech_user_id)
  WHERE ended_at IS NULL AND entry_kind = 'JOB_WORK';

CREATE INDEX idx_tech_time_entries_shop_tech ON tech_time_entries (shop_id, tech_user_id, started_at DESC);

-- ============================================================================
-- 10. Audit, Idempotency, Webhooks, Legacy Archive & Shop FSM Knowledge
-- ============================================================================

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  actor_user_id UUID,
  actor_role TEXT,
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  action TEXT NOT NULL,
  before_jsonb JSONB,
  after_jsonb JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_shop_entity ON audit_logs (shop_id, entity_type, entity_id, created_at DESC);

CREATE TABLE idempotency_keys (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('PO_SUBMIT', 'PAYMENT', 'PORTAL_AUTH')),
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER,
  response_jsonb JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, scope, idempotency_key)
);

CREATE TABLE webhook_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  payload_jsonb JSONB NOT NULL,
  processed_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'RECEIVED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);

CREATE INDEX idx_webhook_events_shop ON webhook_events (shop_id, created_at DESC);

CREATE TABLE legacy_ro_archive (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  source_system TEXT NOT NULL CHECK (source_system IN ('RO_WRITER', 'MITCHELL1', 'TEKMETRIC', 'SHOPMONKEY', 'CSV')),
  legacy_ro_number TEXT NOT NULL,
  vin VARCHAR(17),
  customer_name TEXT,
  closed_at TIMESTAMPTZ,
  raw_jsonb JSONB NOT NULL,
  search_tsv TSVECTOR,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_legacy_ro_archive_shop ON legacy_ro_archive (shop_id, closed_at DESC);
CREATE INDEX idx_legacy_ro_archive_search_tsv ON legacy_ro_archive USING GIN (search_tsv);

CREATE TABLE shop_fsm_documents (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  make TEXT,
  model_year_range TEXT,
  s3_key TEXT NOT NULL,
  page_count INTEGER CHECK (page_count IS NULL OR page_count >= 1),
  ocr_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (ocr_status IN ('PENDING', 'PROCESSING', 'READY', 'FAILED')),
  uploaded_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shop_fsm_documents_shop ON shop_fsm_documents (shop_id);
