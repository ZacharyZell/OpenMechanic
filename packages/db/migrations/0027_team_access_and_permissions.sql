-- OpenMechanic V1.27 Migration: Team, Employee Profiles, Staff Login & Granular Permissions (Z72)
-- 1. Extend public.users (phone, job_title, must_change_password, token_version, pin lockout, lifecycle timestamps)
-- 2. Extend public.user_shop_roles (permission_overrides_jsonb, is_active, updated_at, single-active-role partial unique index)
-- 3. Create public.staff_invite_tokens with 22P02-safe ENABLE + FORCE RLS (om_app only, om_portal denied)
-- 4. Update public.users tenant_isolation_update for self-service & multi-shop org OWNER management
-- 5. Audited SECURITY DEFINER helpers (SET search_path = pg_catalog, public; REVOKE ALL FROM PUBLIC, om_portal; GRANT EXECUTE TO om_app)

-- ============================================================================
-- 1. Extend public.users
-- ============================================================================
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS job_title TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1
    CHECK (token_version >= 1),
  ADD COLUMN IF NOT EXISTS pin_failed_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (pin_failed_attempts >= 0),
  ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;

-- ============================================================================
-- 2. Extend public.user_shop_roles & Enforce Single-Active-Role per (shop_id, user_id)
-- ============================================================================
ALTER TABLE public.user_shop_roles
  ADD COLUMN IF NOT EXISTS permission_overrides_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(permission_overrides_jsonb) = 'object'),
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Idempotently deactivate any duplicate active memberships per (shop_id, user_id), keeping highest-privilege role active
WITH ranked_roles AS (
  SELECT
    usr.id,
    ROW_NUMBER() OVER (
      PARTITION BY usr.shop_id, usr.user_id
      ORDER BY
        CASE r.code
          WHEN 'OWNER' THEN 1
          WHEN 'MANAGER' THEN 2
          WHEN 'PARTS_MANAGER' THEN 3
          WHEN 'BOOKKEEPER' THEN 4
          WHEN 'SERVICE_ADVISOR' THEN 5
          ELSE 6
        END ASC,
        usr.created_at ASC,
        usr.id ASC
    ) AS rn
  FROM public.user_shop_roles usr
  JOIN public.roles r ON r.id = usr.role_id
  WHERE usr.is_active = true
)
UPDATE public.user_shop_roles usr
SET is_active = false,
    updated_at = now()
FROM ranked_roles rr
WHERE usr.id = rr.id
  AND rr.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_shop_roles_active_membership
  ON public.user_shop_roles (shop_id, user_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_user_shop_roles_shop_user_active
  ON public.user_shop_roles (shop_id, user_id, is_active);

-- ============================================================================
-- 3. Create public.staff_invite_tokens (ENABLE + FORCE RLS, om_app only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.staff_invite_tokens (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  token_hash BYTEA NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_staff_invite_tokens_shop_user
  ON public.staff_invite_tokens (shop_id, user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_staff_invite_tokens_token_hash
  ON public.staff_invite_tokens (token_hash);

ALTER TABLE public.staff_invite_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_invite_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.staff_invite_tokens;
CREATE POLICY tenant_isolation ON public.staff_invite_tokens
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

REVOKE ALL ON public.staff_invite_tokens FROM PUBLIC, om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_invite_tokens TO om_app;

-- ============================================================================
-- 4. Multi-Shop & Self-Service Safe public.user_shop_roles & public.users RLS Policies
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_shop_organization_id(p_shop_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.organization_id
  FROM public.shops s
  WHERE s.id = p_shop_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_shop_organization_id(uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.get_shop_organization_id(uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.is_shop_owner_actor(p_shop_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_shop_roles actor_usr
    JOIN public.roles actor_r ON actor_r.id = actor_usr.role_id
    WHERE actor_usr.shop_id = p_shop_id
      AND actor_usr.user_id = p_user_id
      AND actor_usr.is_active = true
      AND actor_r.code = 'OWNER'
  );
$$;

REVOKE ALL ON FUNCTION public.is_shop_owner_actor(uuid, uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.is_shop_owner_actor(uuid, uuid) TO om_app;

DROP POLICY IF EXISTS tenant_isolation ON public.user_shop_roles;
CREATE POLICY tenant_isolation ON public.user_shop_roles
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

DROP POLICY IF EXISTS tenant_isolation_select ON public.users;
CREATE POLICY tenant_isolation_select ON public.users
  FOR SELECT TO om_app
  USING (
    users.shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
    OR EXISTS (
      SELECT 1
      FROM public.user_shop_roles usr
      WHERE usr.user_id = users.id
        AND usr.shop_id = (
          CASE
            WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
            ELSE NULL::uuid
          END
        )
    )
  );

DROP POLICY IF EXISTS tenant_isolation_update ON public.users;
CREATE POLICY tenant_isolation_update ON public.users
  FOR UPDATE TO om_app
  USING (
    users.shop_id = (
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
    OR (
      users.id = (
        CASE
          WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
          ELSE NULL::uuid
        END
      )
      AND EXISTS (
        SELECT 1
        FROM public.user_shop_roles usr
        WHERE usr.user_id = users.id
          AND usr.shop_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
              ELSE NULL::uuid
            END
          )
          AND usr.is_active = true
      )
    )
    OR (
      users.organization_id = public.get_shop_organization_id(
        CASE
          WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
          ELSE NULL::uuid
        END
      )
      AND EXISTS (
        SELECT 1
        FROM public.user_shop_roles target_usr
        WHERE target_usr.user_id = users.id
          AND target_usr.shop_id = (
            CASE
              WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
              ELSE NULL::uuid
            END
          )
      )
      AND public.is_shop_owner_actor(
        CASE
          WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
          ELSE NULL::uuid
        END,
        CASE
          WHEN pg_catalog.current_setting('app.current_user_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN pg_catalog.current_setting('app.current_user_id', true)::uuid
          ELSE NULL::uuid
        END
      )
    )
  )
  WITH CHECK (
    users.organization_id = public.get_shop_organization_id(
      CASE
        WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
        ELSE NULL::uuid
      END
    )
    AND (
      users.shop_id = (
        CASE
          WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid
          ELSE NULL::uuid
        END
      )
      OR public.get_shop_organization_id(users.shop_id) = users.organization_id
    )
  );

-- ============================================================================
-- 5. Audited SECURITY DEFINER Pre-Tenant & Live Session Helpers
-- Note: Existing public.authenticate_user_lookup(text) is preserved untouched.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.authenticate_user_lookup_v2(p_email text)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  default_shop_id uuid,
  email text,
  password_hash text,
  full_name text,
  phone text,
  job_title text,
  is_active boolean,
  must_change_password boolean,
  token_version integer,
  last_login_at timestamptz,
  password_changed_at timestamptz,
  has_pin boolean,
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
    u.phone,
    u.job_title,
    u.is_active,
    u.must_change_password,
    u.token_version,
    u.last_login_at,
    u.password_changed_at,
    (u.pin_hash IS NOT NULL) AS has_pin,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'shop_id', usr.shop_id,
            'role_code', r.code,
            'permission_overrides', usr.permission_overrides_jsonb
          )
          ORDER BY usr.shop_id, r.code
        )
        FROM public.user_shop_roles usr
        JOIN public.roles r ON r.id = usr.role_id
        WHERE usr.user_id = u.id
          AND usr.is_active = true
      ),
      '[]'::jsonb
    ) AS shop_memberships
  FROM public.users u
  WHERE pg_catalog.lower(pg_catalog.btrim(u.email)) = pg_catalog.lower(pg_catalog.btrim(p_email))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.authenticate_user_lookup_v2(text) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.authenticate_user_lookup_v2(text) TO om_app;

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
    AND usr.is_active = true
  ORDER BY s.name, r.code;
$$;

REVOKE ALL ON FUNCTION public.list_user_shops(uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.list_user_shops(uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.get_user_org_authorized_shops(p_user_id uuid, p_org_id uuid)
RETURNS TABLE (
  shop_id uuid,
  organization_id uuid,
  shop_name text,
  state_code text,
  timezone text,
  compliance_profile text,
  public_slug text,
  role_code text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    sub.shop_id,
    sub.organization_id,
    sub.shop_name,
    sub.state_code,
    sub.timezone,
    sub.compliance_profile,
    sub.public_slug,
    sub.role_code
  FROM (
    SELECT DISTINCT ON (s.id)
      s.id AS shop_id,
      s.organization_id,
      s.name AS shop_name,
      s.state_code,
      s.timezone,
      s.compliance_profile,
      s.public_slug,
      r.code AS role_code
    FROM public.user_shop_roles usr
    JOIN public.users u ON u.id = usr.user_id
    JOIN public.shops s ON s.id = usr.shop_id
    JOIN public.roles r ON r.id = usr.role_id
    WHERE usr.user_id = p_user_id
      AND u.is_active = true
      AND usr.is_active = true
      AND s.organization_id = p_org_id
    ORDER BY
      s.id,
      CASE r.code
        WHEN 'OWNER' THEN 1
        WHEN 'MANAGER' THEN 2
        WHEN 'PARTS_MANAGER' THEN 3
        WHEN 'BOOKKEEPER' THEN 4
        WHEN 'SERVICE_ADVISOR' THEN 5
        ELSE 6
      END ASC
  ) sub
  ORDER BY sub.shop_name ASC;
$$;

REVOKE ALL ON FUNCTION public.get_user_org_authorized_shops(uuid, uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.get_user_org_authorized_shops(uuid, uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.verify_user_session_state(p_user_id uuid, p_shop_id uuid)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  shop_id uuid,
  email text,
  full_name text,
  phone text,
  job_title text,
  is_active boolean,
  membership_active boolean,
  must_change_password boolean,
  token_version integer,
  has_pin boolean,
  last_login_at timestamptz,
  password_changed_at timestamptz,
  role_code text,
  permission_overrides_jsonb jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    u.id AS user_id,
    u.organization_id,
    s.id AS shop_id,
    u.email,
    u.full_name,
    u.phone,
    u.job_title,
    u.is_active,
    usr.is_active AS membership_active,
    u.must_change_password,
    u.token_version,
    (u.pin_hash IS NOT NULL) AS has_pin,
    u.last_login_at,
    u.password_changed_at,
    r.code AS role_code,
    usr.permission_overrides_jsonb
  FROM public.users u
  JOIN public.user_shop_roles usr ON usr.user_id = u.id AND usr.shop_id = p_shop_id
  JOIN public.roles r ON r.id = usr.role_id
  JOIN public.shops s ON s.id = p_shop_id
  WHERE u.id = p_user_id
  ORDER BY usr.is_active DESC, usr.updated_at DESC, usr.created_at DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.verify_user_session_state(uuid, uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.verify_user_session_state(uuid, uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.authenticate_pin_lookup(
  p_email text,
  p_shop_id uuid DEFAULT NULL,
  p_shop_slug text DEFAULT NULL
)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  shop_id uuid,
  shop_name text,
  email text,
  full_name text,
  phone text,
  job_title text,
  pin_hash text,
  is_active boolean,
  membership_active boolean,
  must_change_password boolean,
  token_version integer,
  pin_failed_attempts integer,
  pin_locked_until timestamptz,
  last_login_at timestamptz,
  password_changed_at timestamptz,
  role_code text,
  permission_overrides_jsonb jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    u.id AS user_id,
    u.organization_id,
    usr.shop_id,
    s.name AS shop_name,
    u.email,
    u.full_name,
    u.phone,
    u.job_title,
    u.pin_hash,
    u.is_active,
    usr.is_active AS membership_active,
    u.must_change_password,
    u.token_version,
    u.pin_failed_attempts,
    u.pin_locked_until,
    u.last_login_at,
    u.password_changed_at,
    r.code AS role_code,
    usr.permission_overrides_jsonb
  FROM public.users u
  JOIN public.user_shop_roles usr ON usr.user_id = u.id
  JOIN public.shops s ON s.id = usr.shop_id
  JOIN public.roles r ON r.id = usr.role_id
  WHERE pg_catalog.lower(pg_catalog.btrim(u.email)) = pg_catalog.lower(pg_catalog.btrim(p_email))
    AND (p_shop_id IS NULL OR usr.shop_id = p_shop_id)
    AND (p_shop_slug IS NULL OR pg_catalog.lower(pg_catalog.btrim(s.public_slug)) = pg_catalog.lower(pg_catalog.btrim(p_shop_slug)))
  ORDER BY usr.is_active DESC, (usr.shop_id = u.shop_id) DESC, usr.created_at ASC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.authenticate_pin_lookup(text, uuid, text) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.authenticate_pin_lookup(text, uuid, text) TO om_app;

CREATE OR REPLACE FUNCTION public.record_pin_attempt(p_user_id uuid, p_success boolean)
RETURNS TABLE (
  pin_failed_attempts integer,
  pin_locked_until timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_success THEN
    RETURN QUERY
    UPDATE public.users u
    SET pin_failed_attempts = 0,
        pin_locked_until = NULL,
        last_login_at = pg_catalog.now()
    WHERE u.id = p_user_id
    RETURNING u.pin_failed_attempts, u.pin_locked_until;
  ELSE
    RETURN QUERY
    UPDATE public.users u
    SET pin_failed_attempts = u.pin_failed_attempts + 1,
        pin_locked_until = CASE
          WHEN u.pin_failed_attempts + 1 >= 5 THEN pg_catalog.now() + interval '15 minutes'
          ELSE u.pin_locked_until
        END
    WHERE u.id = p_user_id
    RETURNING u.pin_failed_attempts, u.pin_locked_until;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.record_pin_attempt(uuid, boolean) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.record_pin_attempt(uuid, boolean) TO om_app;

CREATE OR REPLACE FUNCTION public.record_password_login_success(p_user_id uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  UPDATE public.users
  SET last_login_at = pg_catalog.now()
  WHERE id = p_user_id;
$$;

REVOKE ALL ON FUNCTION public.record_password_login_success(uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.record_password_login_success(uuid) TO om_app;

CREATE OR REPLACE FUNCTION public.resolve_staff_invite_token(p_token_hash bytea)
RETURNS TABLE (
  invite_id uuid,
  shop_id uuid,
  shop_name text,
  organization_id uuid,
  user_id uuid,
  email text,
  full_name text,
  role_code text,
  expires_at timestamptz,
  used_at timestamptz,
  revoked_at timestamptz,
  user_is_active boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    sit.id AS invite_id,
    sit.shop_id,
    s.name AS shop_name,
    s.organization_id,
    sit.user_id,
    u.email,
    u.full_name,
    r.code AS role_code,
    sit.expires_at,
    sit.used_at,
    sit.revoked_at,
    u.is_active AS user_is_active
  FROM public.staff_invite_tokens sit
  JOIN public.shops s ON s.id = sit.shop_id
  JOIN public.users u ON u.id = sit.user_id
  JOIN public.user_shop_roles usr ON usr.user_id = u.id AND usr.shop_id = sit.shop_id
  JOIN public.roles r ON r.id = usr.role_id
  WHERE sit.token_hash = p_token_hash
  ORDER BY usr.is_active DESC, usr.updated_at DESC, usr.created_at DESC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_staff_invite_token(bytea) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.resolve_staff_invite_token(bytea) TO om_app;

CREATE OR REPLACE FUNCTION public.find_org_user_by_email(p_org_id uuid, p_email text)
RETURNS TABLE (
  user_id uuid,
  same_org boolean,
  is_active boolean,
  full_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    CASE WHEN u.organization_id = p_org_id THEN u.id ELSE NULL::uuid END AS user_id,
    (u.organization_id = p_org_id) AS same_org,
    CASE WHEN u.organization_id = p_org_id THEN u.is_active ELSE false END AS is_active,
    CASE WHEN u.organization_id = p_org_id THEN u.full_name ELSE NULL::text END AS full_name
  FROM public.users u
  WHERE pg_catalog.lower(pg_catalog.btrim(u.email)) = pg_catalog.lower(pg_catalog.btrim(p_email))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_org_user_by_email(uuid, text) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.find_org_user_by_email(uuid, text) TO om_app;

CREATE OR REPLACE FUNCTION public.count_active_user_memberships(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT pg_catalog.count(*)::bigint
  FROM public.user_shop_roles usr
  WHERE usr.user_id = p_user_id
    AND usr.is_active = true;
$$;

REVOKE ALL ON FUNCTION public.count_active_user_memberships(uuid) FROM PUBLIC, om_portal;
GRANT EXECUTE ON FUNCTION public.count_active_user_memberships(uuid) TO om_app;
