-- OpenMechanic V1.16 Migration: Per-Shop Onboarding Wizard State
-- Strict tenant isolation with ENABLE + FORCE ROW LEVEL SECURITY

-- ============================================================================
-- 1. shop_onboarding_state
-- ============================================================================
CREATE TABLE public.shop_onboarding_state (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  current_step TEXT NOT NULL DEFAULT 'shop_profile'
    CHECK (current_step IN (
      'shop_profile',
      'rates_and_jobs',
      'team_and_schedule',
      'accounting_and_payments',
      'parts_and_repair_data',
      'data_migration',
      'launch_ready'
    )),
  completed_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(completed_steps_jsonb) = 'array'),
  skipped_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(skipped_steps_jsonb) = 'array'),
  dismissed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  starter_packs_applied_at TIMESTAMPTZ,
  metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata_jsonb) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shop_onboarding_state_incomplete
  ON public.shop_onboarding_state (updated_at DESC)
  WHERE completed_at IS NULL AND dismissed_at IS NULL;

-- ============================================================================
-- 2. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & om_portal Isolation
-- ============================================================================
ALTER TABLE public.shop_onboarding_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_onboarding_state FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.shop_onboarding_state
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON public.shop_onboarding_state FROM PUBLIC;
REVOKE ALL ON public.shop_onboarding_state FROM om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shop_onboarding_state TO om_app;
