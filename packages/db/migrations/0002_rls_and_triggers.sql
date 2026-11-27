-- OpenMechanic Stage 2A — 0002_rls_and_triggers.sql
-- Least-privilege roles, strict FORCE ROW LEVEL SECURITY, audited SECURITY DEFINER bootstrap helpers,
-- and regulatory/financial immutability triggers.

-- ============================================================================
-- 1. Roles (om_app with NOBYPASSRLS, om_portal minimal role)
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_app') THEN
    CREATE ROLE om_app WITH LOGIN PASSWORD 'om_app_local_dev'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE om_app WITH LOGIN
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_portal') THEN
    CREATE ROLE om_portal WITH LOGIN PASSWORD 'om_portal_local_dev'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE om_portal WITH LOGIN
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO om_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO om_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO om_app;

-- Least-privilege revocations on immutable/append-only tables
REVOKE DELETE ON
  public.audit_logs,
  public.authorization_events,
  public.invoices,
  public.ro_revisions,
  public.credit_memos,
  public.payments,
  public.refunds
FROM om_app;

REVOKE UPDATE ON
  public.audit_logs,
  public.authorization_events,
  public.credit_memos
FROM om_app;

-- om_portal has zero direct table grants; only USAGE on schema + EXECUTE on resolve_approval_token
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM om_portal;
GRANT USAGE ON SCHEMA public TO om_portal;

-- ============================================================================
-- 2. ENABLE + FORCE ROW LEVEL SECURITY & Symmetric Policies on ALL Tenant Tables
-- ============================================================================

-- Organizations: visible only for the org owning the active tenant shop
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON public.organizations
  FOR SELECT TO om_app
  USING (
    EXISTS (
      SELECT 1 FROM public.shops s
      WHERE s.organization_id = organizations.id
        AND s.id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    )
  );

-- Shops: scoped to active shop_id
ALTER TABLE public.shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shops FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.shops
  FOR ALL TO om_app
  USING (id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

-- Roles: system presets (shop_id IS NULL) readable only inside an active tenant tx; shop-custom roles strictly scoped
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON public.roles
  FOR SELECT TO om_app
  USING (
    NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
    AND (
      shop_id IS NULL
      OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    )
  );
CREATE POLICY tenant_isolation_write ON public.roles
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

-- Users: readable if default shop matches or user holds a role in the active shop; writable only in own shop
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_select ON public.users
  FOR SELECT TO om_app
  USING (
    shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    OR EXISTS (
      SELECT 1 FROM public.user_shop_roles usr
      WHERE usr.user_id = users.id
        AND usr.shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
    )
  );
CREATE POLICY tenant_isolation_insert ON public.users
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_update ON public.users
  FOR UPDATE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_delete ON public.users
  FOR DELETE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

-- Standard shop_id tenant-scoped tables (symmetric USING + WITH CHECK)
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'user_shop_roles',
    'tax_jurisdiction_profiles',
    'labor_matrices',
    'parts_matrices',
    'canned_jobs',
    'canned_job_lines',
    'customers',
    'vehicles',
    'vendors',
    'shop_provider_accounts',
    'inventory_items',
    'repair_orders',
    'ro_revisions',
    'authorization_events',
    'approval_tokens',
    'inspections',
    'inspection_items',
    'inspection_media',
    'jobs',
    'purchase_orders',
    'line_items',
    'po_lines',
    'core_returns',
    'warranty_rma_claims',
    'invoices',
    'credit_memos',
    'payments',
    'refunds',
    'tech_time_entries',
    'audit_logs',
    'idempotency_keys',
    'webhook_events',
    'legacy_ro_archive',
    'shop_fsm_documents'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation ON public.%I FOR ALL TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
  END LOOP;
END
$$;

-- ============================================================================
-- 3. Audited SECURITY DEFINER Pre-Tenant Bootstrap Helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.authenticate_user_lookup(p_email text)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  default_shop_id uuid,
  email text,
  password_hash text,
  full_name text,
  is_active boolean,
  shop_memberships jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    u.id AS user_id,
    u.organization_id,
    u.shop_id AS default_shop_id,
    u.email,
    u.password_hash,
    u.full_name,
    u.is_active,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'shop_id', usr.shop_id,
            'role_code', r.code
          )
          ORDER BY usr.shop_id, r.code
        )
        FROM public.user_shop_roles usr
        JOIN public.roles r ON r.id = usr.role_id
        WHERE usr.user_id = u.id
      ),
      '[]'::jsonb
    ) AS shop_memberships
  FROM public.users u
  WHERE pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(p_email))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.authenticate_user_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.authenticate_user_lookup(text) TO om_app;

CREATE OR REPLACE FUNCTION public.list_user_shops(p_user_id uuid)
RETURNS TABLE (
  shop_id uuid,
  organization_id uuid,
  shop_name text,
  role_code text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id AS shop_id,
    s.organization_id,
    s.name AS shop_name,
    r.code AS role_code
  FROM public.user_shop_roles usr
  JOIN public.users u ON u.id = usr.user_id
  JOIN public.shops s ON s.id = usr.shop_id
  JOIN public.roles r ON r.id = usr.role_id
  WHERE usr.user_id = p_user_id
    AND u.is_active = true
  ORDER BY s.name, r.code;
$$;

REVOKE ALL ON FUNCTION public.list_user_shops(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_user_shops(uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.resolve_webhook_shop(p_provider text, p_account_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT spa.shop_id
  FROM public.shop_provider_accounts spa
  WHERE spa.provider = p_provider
    AND spa.provider_account_id = p_account_id
    AND spa.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_webhook_shop(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_webhook_shop(text, text) TO om_app;

CREATE OR REPLACE FUNCTION public.resolve_approval_token(p_token_hash bytea)
RETURNS TABLE (
  shop_id uuid,
  ro_id uuid,
  ro_revision_id uuid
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
    AND at.expires_at > pg_catalog.now()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_approval_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_approval_token(bytea) TO om_portal, om_app;

-- ============================================================================
-- 4. Immutability, State-Machine & Search Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_ro_revision_financial_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_allowed boolean := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ro_revisions records cannot be deleted (id=%)', OLD.id;
  END IF;

  -- Enforce forward-only status transitions
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_allowed := CASE OLD.status
      WHEN 'DRAFT' THEN NEW.status IN ('SENT', 'AUTHORIZED', 'DECLINED', 'SUPERSEDED')
      WHEN 'SENT' THEN NEW.status IN ('AUTHORIZED', 'DECLINED', 'SUPERSEDED')
      WHEN 'AUTHORIZED' THEN NEW.status IN ('SUPERSEDED')
      WHEN 'DECLINED' THEN NEW.status IN ('SUPERSEDED')
      WHEN 'SUPERSEDED' THEN false
      ELSE false
    END;

    IF NOT v_allowed THEN
      RAISE EXCEPTION 'Invalid ro_revisions status transition from % to % (id=%)', OLD.status, NEW.status, OLD.id;
    END IF;
  END IF;

  -- Once non-DRAFT, lock all financial, snapshot, and identity columns
  IF OLD.status <> 'DRAFT' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
      OR NEW.ro_id IS DISTINCT FROM OLD.ro_id
      OR NEW.revision_number IS DISTINCT FROM OLD.revision_number
      OR NEW.revision_type IS DISTINCT FROM OLD.revision_type
      OR NEW.snapshot_jsonb IS DISTINCT FROM OLD.snapshot_jsonb
      OR NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256
      OR NEW.authorized_ceiling_cents IS DISTINCT FROM OLD.authorized_ceiling_cents
      OR NEW.parts_subtotal_cents IS DISTINCT FROM OLD.parts_subtotal_cents
      OR NEW.labor_subtotal_cents IS DISTINCT FROM OLD.labor_subtotal_cents
      OR NEW.sublet_subtotal_cents IS DISTINCT FROM OLD.sublet_subtotal_cents
      OR NEW.fees_subtotal_cents IS DISTINCT FROM OLD.fees_subtotal_cents
      OR NEW.cores_subtotal_cents IS DISTINCT FROM OLD.cores_subtotal_cents
      OR NEW.discount_cents IS DISTINCT FROM OLD.discount_cents
      OR NEW.tax_cents IS DISTINCT FROM OLD.tax_cents
      OR NEW.grand_total_cents IS DISTINCT FROM OLD.grand_total_cents
      OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'Cannot mutate financial or snapshot columns on non-DRAFT ro_revisions (id=%, status=%)', OLD.id, OLD.status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ro_revisions_immutability
  BEFORE UPDATE OR DELETE ON public.ro_revisions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_ro_revision_financial_mutation();

CREATE OR REPLACE FUNCTION public.prevent_finalized_invoice_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Finalized invoices cannot be deleted (id=%)', OLD.id;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
    OR NEW.ro_id IS DISTINCT FROM OLD.ro_id
    OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
    OR NEW.authorized_revision_id IS DISTINCT FROM OLD.authorized_revision_id
    OR NEW.snapshot_jsonb IS DISTINCT FROM OLD.snapshot_jsonb
    OR NEW.parts_subtotal_cents IS DISTINCT FROM OLD.parts_subtotal_cents
    OR NEW.labor_subtotal_cents IS DISTINCT FROM OLD.labor_subtotal_cents
    OR NEW.sublet_subtotal_cents IS DISTINCT FROM OLD.sublet_subtotal_cents
    OR NEW.fees_subtotal_cents IS DISTINCT FROM OLD.fees_subtotal_cents
    OR NEW.cores_subtotal_cents IS DISTINCT FROM OLD.cores_subtotal_cents
    OR NEW.discount_cents IS DISTINCT FROM OLD.discount_cents
    OR NEW.tax_cents IS DISTINCT FROM OLD.tax_cents
    OR NEW.grand_total_cents IS DISTINCT FROM OLD.grand_total_cents
    OR NEW.ar_due_date IS DISTINCT FROM OLD.ar_due_date
    OR NEW.finalized_at IS DISTINCT FROM OLD.finalized_at
    OR NEW.finalized_by_user_id IS DISTINCT FROM OLD.finalized_by_user_id
  THEN
    RAISE EXCEPTION 'Cannot mutate immutable billing/snapshot/tax columns on finalized invoice (id=%)', OLD.id;
  END IF;

  IF OLD.status = 'VOIDED' AND (
    NEW.status IS DISTINCT FROM OLD.status
    OR NEW.amount_paid_cents IS DISTINCT FROM OLD.amount_paid_cents
    OR NEW.balance_due_cents IS DISTINCT FROM OLD.balance_due_cents
  ) THEN
    RAISE EXCEPTION 'Cannot mutate or settle a VOIDED invoice (id=%)', OLD.id;
  END IF;

  IF NEW.status = 'VOIDED' AND NULLIF(btrim(COALESCE(NEW.void_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Voiding an invoice requires a non-empty void_reason (id=%)', OLD.id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_invoices_immutability
  BEFORE UPDATE OR DELETE ON public.invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_finalized_invoice_mutation();

CREATE OR REPLACE FUNCTION public.prevent_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Table % is strictly append-only; % is prohibited', TG_TABLE_NAME, TG_OP;
END;
$$;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_append_only_mutation();

CREATE TRIGGER trg_authorization_events_append_only
  BEFORE UPDATE OR DELETE ON public.authorization_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_append_only_mutation();

CREATE OR REPLACE FUNCTION public.populate_legacy_ro_archive_tsv()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.search_tsv IS NULL THEN
    NEW.search_tsv := to_tsvector(
      'english',
      COALESCE(NEW.source_system, '') || ' ' ||
      COALESCE(NEW.legacy_ro_number, '') || ' ' ||
      COALESCE(NEW.vin, '') || ' ' ||
      COALESCE(NEW.customer_name, '')
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_legacy_ro_archive_tsv
  BEFORE INSERT OR UPDATE ON public.legacy_ro_archive
  FOR EACH ROW
  EXECUTE FUNCTION public.populate_legacy_ro_archive_tsv();
