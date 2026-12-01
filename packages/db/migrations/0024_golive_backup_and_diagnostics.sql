-- OpenMechanic V1.24 Migration: Real-Shop Go-Live Hardening & Production Readiness
-- Adds backup_verification_drills and golive_readiness_checks with strict 22P02-safe
-- ENABLE + FORCE ROW LEVEL SECURITY (om_app only), REVOKE ALL FROM PUBLIC/om_portal,
-- explicit SELECT grant on public._schema_migrations for om_app (never om_portal),
-- and <15ms composite/partial indexes.

-- ============================================================================
-- 1. backup_verification_drills (AES-256-GCM In-Memory Backup/Verify Audit Log)
-- ============================================================================
CREATE TABLE public.backup_verification_drills (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  backup_job_id UUID REFERENCES public.shop_backup_snapshots(id) ON DELETE SET NULL,
  encryption_algo TEXT NOT NULL DEFAULT 'AES-256-GCM'
    CHECK (encryption_algo IN ('AES-256-GCM')),
  sha256_checksum TEXT NOT NULL
    CHECK (sha256_checksum ~ '^[0-9a-f]{64}$'),
  verified_table_counts_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  restore_duration_ms INTEGER NOT NULL DEFAULT 0
    CHECK (restore_duration_ms >= 0),
  status TEXT NOT NULL
    CHECK (status IN ('PASSED', 'FAILED')),
  error_summary TEXT
    CHECK (error_summary IS NULL OR char_length(error_summary) <= 1000),
  run_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_backup_verification_drills_shop_verified
  ON public.backup_verification_drills (shop_id, verified_at DESC);

CREATE INDEX idx_backup_verification_drills_shop_status
  ON public.backup_verification_drills (shop_id, status, verified_at DESC);

CREATE INDEX idx_backup_verification_drills_job
  ON public.backup_verification_drills (shop_id, backup_job_id)
  WHERE backup_job_id IS NOT NULL;

-- ============================================================================
-- 2. golive_readiness_checks (Persisted Go-Live Diagnostic Snapshots)
-- ============================================================================
CREATE TABLE public.golive_readiness_checks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  overall_status TEXT NOT NULL
    CHECK (overall_status IN ('READY', 'WARNINGS', 'BLOCKED')),
  score_pct INTEGER NOT NULL
    CHECK (score_pct >= 0 AND score_pct <= 100),
  checks_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  run_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_golive_readiness_checks_shop_created
  ON public.golive_readiness_checks (shop_id, created_at DESC);

CREATE INDEX idx_golive_readiness_checks_shop_status
  ON public.golive_readiness_checks (shop_id, overall_status, created_at DESC);

-- ============================================================================
-- 3. Strict 22P02-Safe ENABLE + FORCE ROW LEVEL SECURITY & Role Grants
-- ============================================================================
ALTER TABLE public.backup_verification_drills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_verification_drills FORCE ROW LEVEL SECURITY;

ALTER TABLE public.golive_readiness_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.golive_readiness_checks FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.backup_verification_drills
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

CREATE POLICY tenant_isolation ON public.golive_readiness_checks
  FOR ALL TO om_app
  USING (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  )
  WITH CHECK (
    shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
  );

REVOKE ALL ON
  public.backup_verification_drills,
  public.golive_readiness_checks
FROM PUBLIC, om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.backup_verification_drills,
  public.golive_readiness_checks
TO om_app;

-- ============================================================================
-- 4. Least-Privilege SELECT on public._schema_migrations for om_app (never om_portal)
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public._schema_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._schema_migrations FROM PUBLIC, om_portal;
    GRANT SELECT ON TABLE public._schema_migrations TO om_app;
  END IF;
END $$;
