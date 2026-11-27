-- OpenMechanic V1.6 — 0007_shop_branding_logo.sql
-- Custom Shop Branding Logo Columns & Audited SECURITY DEFINER Public Resolver

-- ============================================================================
-- 1. Shops: Custom Branding Logo Metadata
-- ============================================================================

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS logo_storage_key TEXT;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS logo_mime_type TEXT
  CHECK (logo_mime_type IS NULL OR logo_mime_type IN ('image/png', 'image/jpeg', 'image/webp'));

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS logo_updated_at TIMESTAMPTZ;

-- ============================================================================
-- 2. Audited SECURITY DEFINER Public Shop Logo Lookup RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_shop_logo(p_shop_id UUID)
RETURNS TABLE (
  logo_storage_key TEXT,
  logo_mime_type TEXT,
  logo_updated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.logo_storage_key,
    s.logo_mime_type,
    s.logo_updated_at
  FROM public.shops s
  WHERE s.id = p_shop_id
    AND s.logo_storage_key IS NOT NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_logo(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_shop_logo(UUID) TO om_portal, om_app;
