-- OpenMechanic V1.17 Migration: Per-User + Per-Role Onboarding State
-- Strict tenant + actor isolation with ENABLE + FORCE ROW LEVEL SECURITY

-- ============================================================================
-- 1. user_role_onboarding
-- ============================================================================
CREATE TABLE public.user_role_onboarding (
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role_code TEXT NOT NULL CHECK (
    role_code IN (
      'OWNER',
      'MANAGER',
      'SERVICE_ADVISOR',
      'PARTS_MANAGER',
      'TECH',
      'BOOKKEEPER'
    )
  ),
  current_step TEXT NOT NULL CHECK (
    current_step IN (
      -- OWNER / MANAGER
      'shop_profile',
      'rates_and_jobs',
      'team_and_schedule',
      'accounting_and_payments',
      'parts_and_repair_data',
      'data_migration',
      'launch_ready',
      -- SERVICE_ADVISOR
      'advisor_desk_setup',
      'advisor_intake_vin',
      'advisor_estimates_bar',
      'advisor_comms_approvals',
      'advisor_ready',
      -- PARTS_MANAGER
      'parts_catalog_bins',
      'parts_vendors_punchout',
      'parts_po_receiving',
      'parts_cores_returns',
      'parts_ready',
      -- BOOKKEEPER
      'bookkeeper_tax_tenders',
      'bookkeeper_qbo_status',
      'bookkeeper_exports',
      'bookkeeper_reports',
      'bookkeeper_ready',
      -- TECH
      'tech_bay_queue',
      'tech_dvi_offline',
      'tech_vin_camera',
      'tech_repair_info',
      'tech_ready'
    )
  ),
  completed_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(completed_steps_jsonb) = 'array'),
  skipped_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(skipped_steps_jsonb) = 'array'),
  preferences_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(preferences_jsonb) = 'object'),
  dismissed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, user_id, role_code)
);

CREATE INDEX idx_user_role_onboarding_incomplete
  ON public.user_role_onboarding (shop_id, user_id, updated_at DESC)
  WHERE completed_at IS NULL AND dismissed_at IS NULL;

-- ============================================================================
-- 2. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & om_portal Isolation
-- ============================================================================
ALTER TABLE public.user_role_onboarding ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_role_onboarding FORCE ROW LEVEL SECURITY;

CREATE POLICY user_role_tenant_isolation ON public.user_role_onboarding
  FOR ALL TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND user_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    AND user_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON public.user_role_onboarding FROM PUBLIC;
REVOKE ALL ON public.user_role_onboarding FROM om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_role_onboarding TO om_app;
