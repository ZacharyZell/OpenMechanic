-- OpenMechanic V1.15 Migration: QBO OAuth 2.0 Single-Use States,
-- Chart-of-Accounts Mapping & Auto-Sync Settings

-- ============================================================================
-- 1. qbo_oauth_states (single-use CSRF & session-bound OAuth state tokens)
-- ============================================================================
CREATE TABLE public.qbo_oauth_states (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'sandbox')),
  redirect_uri TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/counter/settings',
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_qbo_oauth_states_shop_expires
  ON public.qbo_oauth_states (shop_id, expires_at DESC)
  WHERE consumed_at IS NULL;

-- ============================================================================
-- 2. qbo_sync_settings (per-shop COA mapping, cached QBO accounts & auto-sync)
-- ============================================================================
CREATE TABLE public.qbo_sync_settings (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  auto_sync_on_finalize BOOLEAN NOT NULL DEFAULT false,
  daily_auto_sync_enabled BOOLEAN NOT NULL DEFAULT false,
  daily_sync_hour_local SMALLINT NOT NULL DEFAULT 22
    CHECK (daily_sync_hour_local >= 0 AND daily_sync_hour_local <= 23),
  coa_mapping_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  cached_accounts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  accounts_fetched_at TIMESTAMPTZ,
  last_auto_sync_at TIMESTAMPTZ,
  last_auto_sync_status TEXT
    CHECK (last_auto_sync_status IS NULL OR last_auto_sync_status IN ('SUCCEEDED', 'PARTIAL', 'FAILED')),
  last_auto_sync_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_qbo_sync_settings_daily_due
  ON public.qbo_sync_settings (daily_sync_hour_local, last_auto_sync_at)
  WHERE daily_auto_sync_enabled = true;

-- ============================================================================
-- 3. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & om_portal Isolation
-- ============================================================================
DO $$
DECLARE
  tbl TEXT;
  strict_tables TEXT[] := ARRAY['qbo_oauth_states', 'qbo_sync_settings'];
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

-- ============================================================================
-- 4. Audited SECURITY DEFINER Zero-Secret Worker Candidate Lookup RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_qbo_daily_sync_candidates()
RETURNS TABLE (
  shop_id UUID,
  timezone TEXT,
  daily_sync_hour_local SMALLINT,
  last_auto_sync_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    q.shop_id,
    s.timezone,
    q.daily_sync_hour_local,
    q.last_auto_sync_at
  FROM public.qbo_sync_settings q
  JOIN public.shops s ON s.id = q.shop_id
  WHERE q.daily_auto_sync_enabled = true
  ORDER BY q.last_auto_sync_at ASC NULLS FIRST, q.shop_id ASC;
$$;

REVOKE ALL ON FUNCTION public.list_qbo_daily_sync_candidates() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_qbo_daily_sync_candidates() FROM om_portal;
GRANT EXECUTE ON FUNCTION public.list_qbo_daily_sync_candidates() TO om_app;
