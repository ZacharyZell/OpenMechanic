-- OpenMechanic V1.3 — 0004_vendor_catalog_and_adapters.sql
-- Vendor Catalog Items (CSV import + unified search) & Encrypted BYO Shop Integrations / Webhooks

-- ============================================================================
-- 1. Vendor Catalog Items
-- ============================================================================

CREATE TABLE vendor_catalog_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  vendor_id UUID NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  part_number TEXT,
  description TEXT NOT NULL,
  brand TEXT,
  category TEXT,
  unit_cost_cents BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_cents >= 0),
  core_cents BIGINT NOT NULL DEFAULT 0 CHECK (core_cents >= 0),
  list_price_cents BIGINT CHECK (list_price_cents IS NULL OR list_price_cents >= 0),
  pack_qty INTEGER NOT NULL DEFAULT 1 CHECK (pack_qty >= 1),
  in_stock_qty INTEGER CHECK (in_stock_qty IS NULL OR in_stock_qty >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, vendor_id, sku)
);

CREATE INDEX idx_vendor_catalog_items_shop_sku ON vendor_catalog_items (shop_id, sku);
CREATE INDEX idx_vendor_catalog_items_shop_part_number ON vendor_catalog_items (shop_id, part_number);
CREATE INDEX idx_vendor_catalog_items_shop_description ON vendor_catalog_items (shop_id, description);
CREATE INDEX idx_vendor_catalog_items_sku_trgm ON vendor_catalog_items USING GIN (sku gin_trgm_ops);
CREATE INDEX idx_vendor_catalog_items_part_number_trgm ON vendor_catalog_items USING GIN (part_number gin_trgm_ops);
CREATE INDEX idx_vendor_catalog_items_description_trgm ON vendor_catalog_items USING GIN (description gin_trgm_ops);

ALTER TABLE public.vendor_catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_catalog_items FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.vendor_catalog_items
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vendor_catalog_items TO om_app;
REVOKE ALL ON public.vendor_catalog_items FROM om_portal;

-- ============================================================================
-- 2. Encrypted BYO Shop Integrations & Webhook Replay Extensions
-- ============================================================================

CREATE TABLE shop_integrations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (lower(provider) IN ('twilio', 'stripe', 'partstech', 'worldpac', 'nexpart', 'carfax')),
  encrypted_config_jsonb JSONB,
  encryption_key_id TEXT NOT NULL DEFAULT 'v1',
  masked_preview TEXT,
  account_label TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, provider)
);

CREATE INDEX idx_shop_integrations_shop ON shop_integrations (shop_id, provider);

ALTER TABLE public.shop_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_integrations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.shop_integrations
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_integrations TO om_app;
REVOKE ALL ON public.shop_integrations FROM om_portal;

ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS event_type TEXT;
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS signature_verified BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.webhook_events ADD COLUMN IF NOT EXISTS error_message TEXT;

CREATE INDEX IF NOT EXISTS idx_webhook_events_shop_provider_event
  ON webhook_events (shop_id, provider, provider_event_id);
