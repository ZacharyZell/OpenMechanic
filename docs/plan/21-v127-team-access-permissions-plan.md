# OpenMechanic V1.27 (`v0.27.0` / `Z72`) Architectural & UX Specification: Team, Employee Profiles, Staff Login & Granular Permissions

> **Owner:** V1.27 Architect (`@v127-architect`)  
> **Target Release:** OpenMechanic V1.27 (`v0.27.0` — UI Milestone `Z72`)  
> **Primary Research Source:** [24-team-access-permissions-auth.md](file:///Users/zacharyzell/OpenMechanic/docs/research/24-team-access-permissions-auth.md)  
> **Key Baseline References:**
> - [0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql), [0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql), [0023_multi_location_and_transfers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0023_multi_location_and_transfers.sql), [0026_bookkeeper_closeout_tax_and_pto.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0026_bookkeeper_closeout_tax_and_pto.sql)
> - [schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts), [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), [index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts), [virtual-triage.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/virtual-triage.ts)
> - [auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts), [server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [routes/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/auth.ts), [routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts)
> - [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/page.tsx), [layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(bay)/layout.tsx), [BayWorkbench.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/BayWorkbench.tsx)
> - [security-definer-crypto.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/security-definer-crypto.test.ts), [rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [stage11-v19.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage11-v19.spec.ts), [stage20-v118.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage20-v118.spec.ts), [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts)

---

## 1. Executive Summary & Architectural Goals

OpenMechanic V1.27 (`v0.27.0` / `Z72`) closes the identity, access-control, and staff onboarding loop so independent auto repair shops can safely add, configure, onboard, and offboard staff at **$0 / seat**:

1. **Full Staff Lifecycle & One-Time Hashed Invites / Temp Passwords:**
   - Owners and authorized managers can add employees via **72-hour single-use invite link** (`/invite/[token]`, SHA-256 `BYTEA` at rest) or **one-time temporary password** with a forced server-side `must_change_password` gate.
   - Supports multi-location organizations cleanly: adding an email that already exists in the same `organization_id` attaches a `user_shop_roles` membership in the active shop rather than colliding on `users.email`.
2. **Live Session Revocation & Shop-Floor 4–6 Digit Bay PIN Login:**
   - Adds `users.token_version` and a Fastify `preHandler` calling `public.verify_user_session_state(p_user_id, p_shop_id)` so deactivation, password resets, and role/permission changes take effect **immediately** on the next API request.
   - Adds zero-PII-enumeration 4–6 digit Bay PIN login (`POST /v1/auth/pin-login`) using salted `scryptSync` + `timingSafeEqual` and DB-persisted 5-attempt / 15-minute lockout (`pin_failed_attempts`, `pin_locked_until`), plus a touch-friendly Bay PIN keypad on `/bay` and `"Quick Bay PIN"` tab on `/`.
3. **16-Capability Plain-English Granular Permissions:**
   - Replaces coarse `requireAuth`-only gaps and rigid role-only checks with `requirePermission(session, perm)` / `requireAnyPermission(session, perms)` backed by `ROLE_DEFAULT_PERMISSIONS` + per-shop `user_shop_roles.permission_overrides_jsonb`.
   - Enforces **Last-Owner Protection** (`409 LAST_OWNER_PROTECTED`), **Self-Deactivation Block** (`409 CANNOT_DEACTIVATE_SELF`), and **Anti-Privilege-Escalation** (`MANAGER` cannot create/modify/reset/deactivate `OWNER` or grant capabilities they do not hold).

---

## 2. Non-Negotiable Hard Invariants & Ownership Boundaries

### 2.1 Hard Invariants (Zero-Regression Guarantees)

1. **`seedTwoShops()` Untouched (`0` diff lines):** `seedTwoShops()` in [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST remain at **0 diff lines**. All V1.27 demo fixtures (e.g., setting a demo Bay PIN on `tech@shopa.local` / seeding a demo pending invite or V1.27 team demo staff) live strictly in a new idempotent `seedV127TeamDemo(poolOrClient, seed?)` helper appended after `seedV126BookkeeperDemo` and exported from `@openmechanic/db`.
   - **Backward-Compatibility Fixture Rules for `seedV127TeamDemo`:**
     - **Do NOT** change passwords, emails, roles, or `is_active` for any existing seeded user (`advisor@shopa.local`, `tech@shopa.local`, `advisor@shopb.local`, `owner@multishop.local`, `parts@shopa.local`, `bookkeeper@shopa.local`, etc.).
     - **Do NOT** set `must_change_password = true` on any existing seeded account used by existing Vitest or E2E suites.
     - **Do NOT** alter `repair_orders`, `invoices`, `line_items`, `core_returns`, `customer_messages`, or `payroll_periods` counts asserted by earlier stages.
     -Note on `rls-penetration.test.ts:94-98`: `rls-penetration.test.ts` uses `seedTwoShops()` directly (not `seedV127TeamDemo`), so keeping `seedTwoShops()` at `0` diff lines preserves `rls-penetration.test.ts` `3` Shop A users / `2` Shop B users assertions 100%.
2. **`packages/contracts/src/enums.ts` Untouched (`0` diff lines):** Zero edits to `enums.ts`. All V1.27 permission enums, defaults, and Zod DTOs live in `packages/contracts/src/v127.ts` and are re-exported from [index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts).
3. **Synthetic JWT Audit Confirmation (Zero Blocker):**
   - Verified directly across all **26** `apps/api/tests/*.test.ts` files, all **4** `tests/rls/*.test.ts` files, and `packages/db/src/client.test.ts`: **0 tests** construct synthetic/non-DB `userId`s with `signSessionToken`. All 26 API integration suites start ephemeral PG17, run `seedTwoShops()`, and authenticate via `POST /v1/auth/login`.
   - Therefore, live Fastify `preHandler` DB session validation via `verify_user_session_state(p_user_id, p_shop_id)` adds zero friction and breaks zero existing tests (305/305 Vitest + 71/71 E2E).
4. **Preserve Exact Existing `SECURITY DEFINER` Signatures Tested in `security-definer-crypto.test.ts`:**
   - [security-definer-crypto.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/security-definer-crypto.test.ts#L46-L103) verifies `public.authenticate_user_lookup(text)` returns exact columns and `shop_memberships` objects `[{ shop_id, role_code }]`. Keep `authenticate_user_lookup(text)` signature/output intact and introduce `public.authenticate_user_lookup_v2(text)` for V1.27 login metadata!
5. **Next.js Client Bundler Rule:** Client components (`'use client'`) MUST only use **`import type`** from `@openmechanic/contracts` (`contracts/src/crypto.ts` imports `node:crypto`). Runtime permission labels, category metadata, `ROLE_DEFAULT_PERMISSIONS_CLIENT`, and `computeEffectivePermissionsClient` live in client-safe [display-labels.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/display-labels.ts).
6. **`CounterShell` `Simple` Mode (`1280×800`) & Settings Tab Compatibility:**
   - [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts#L519-L520) enforces `topLinkCount <= 10` (`primaryLinks` already has 10 items). **Do NOT** add a link to `primaryLinks`; Team & Access lives inside `/counter/settings` (new `Team & Access` tab `settings-tab-team`, plus quick link from `Team & Adapters`).
   - [stage11-v19.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage11-v19.spec.ts#L579-L580) clicks `settings-tab-integrations` and waits for `settings-mechanic-profiles`. Keep `MechanicProfilesSettingsSection` and `Add Shop Location` rendered inside `settings-tab-integrations`!
7. **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero matches of prohibited legacy brand terms and zero hardcoded secret/password literals in source. Never log plaintext passwords, temp passwords, PINs, raw invite tokens, `password_hash`, `pin_hash`, or `token_hash` in `audit_logs`, HTTP responses (other than one-time creation/reset response), or server logs.

### 2.2 Strictly Disjoint Stage Ownership Boundaries

| Stage / Agent | Exclusive File Ownership | Forbidden Paths |
| :--- | :--- | :--- |
| **Stage 2A: `db-v12-builder`** | `packages/db/**` (`migrations/0027_team_access_and_permissions.sql`, `schema.ts`, `seed.ts`), `packages/contracts/**` (`src/v127.ts`, `src/index.ts`) | `apps/api/**`, `apps/web/**`, `tests/e2e/**` |
| **Stage 2B: `api-builder`** | `apps/api/**` (`src/auth.ts`, `src/server.ts`, `src/lib/permissions.ts`, `src/routes/auth.ts`, `src/routes/team.ts`, and permission wiring in `src/routes/*.ts`) | `packages/**`, `apps/web/**`, `tests/e2e/**` |
| **Stage 2B: `counter-ui-builder`** | `apps/web/src/lib/**`, `apps/web/src/components/ui/**`, `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/(portal)/**`, `apps/web/src/app/page.tsx` | `apps/api/**`, `packages/**`, `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**` |
| **Stage 2B: `bay-portal-ui-builder`** | `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**` | `apps/api/**`, `packages/**`, `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/lib/**`, `apps/web/src/components/ui/**` |
| **Stage 3: `v127-qa-verifier`** | `tests/rls/**`, `apps/api/tests/v127.test.ts` (or Stage 2B API unit test), `tests/e2e/stage29-v127.spec.ts`, `docs/screenshots/Z72-*.png` | Production code unless bugfix routed to Stage 2A/2B |

> **Stage 2B Coordination Rule:** `bay-portal-ui-builder` calls `apiFetch` (already exported from `@/lib/api-client`) and uses `import type` from `@openmechanic/contracts` directly inside `BayPinSignInCard.tsx` and `BayPasswordPinModal.tsx`, avoiding any cross-edits to `apps/web/src/lib/**`.

---

## 3. Stage 2A Plan (`db-v12-builder`: `packages/db`, `packages/contracts`)

### 3.1 Migration: `packages/db/migrations/0027_team_access_and_permissions.sql`

#### A. Extend `public.users`
Use idempotent `ALTER TABLE public.users ADD COLUMN IF NOT EXISTS ...`:
- `phone TEXT`
- `job_title TEXT`
- `must_change_password BOOLEAN NOT NULL DEFAULT false`
- `token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version >= 1)`
- `pin_failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (pin_failed_attempts >= 0)`
- `pin_locked_until TIMESTAMPTZ`
- `last_login_at TIMESTAMPTZ`
- `password_changed_at TIMESTAMPTZ`
- `deactivated_at TIMESTAMPTZ`

#### B. Extend `public.user_shop_roles` & Single-Active-Role Semantics
1. Add columns:
   - `permission_overrides_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permission_overrides_jsonb) = 'object')`
   - `is_active BOOLEAN NOT NULL DEFAULT true`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
2. **Preserve `UNIQUE (shop_id, user_id, role_id)`** (required by existing `ON CONFLICT (shop_id, user_id, role_id) DO NOTHING` in `seed.ts` and tests) while enforcing clean **single-active-role per `(shop_id, user_id)`**:
   - First run an idempotent cleanup block inside `0027` that deactivates any duplicate active rows per `(shop_id, user_id)` keeping the highest-privilege role active.
   - Add partial unique index:
     ```sql
     CREATE UNIQUE INDEX IF NOT EXISTS uq_user_shop_roles_active_membership
       ON public.user_shop_roles (shop_id, user_id)
       WHERE is_active = true;
     ```
   - Add composite lookup index `idx_user_shop_roles_shop_user_active ON public.user_shop_roles (shop_id, user_id, is_active)`.
   - When a user's role in a shop is changed (`PATCH /v1/team/members/:userId`), the API deletes any stale `(shop_id, user_id, old_role_id)` row or updates `role_id` in place inside `runTenantTx`, preserving single-row-per-`(shop_id, user_id)` hygiene.

#### C. New Table: `public.staff_invite_tokens`
```sql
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
```
- **RLS & Privileges:**
  - `ALTER TABLE public.staff_invite_tokens ENABLE ROW LEVEL SECURITY;`
  - `ALTER TABLE public.staff_invite_tokens FORCE ROW LEVEL SECURITY;`
  - `tenant_isolation` `FOR ALL TO om_app` using the `22P02`-safe UUID-regex `CASE` guard on `app.current_shop_id` (both `USING` and `WITH CHECK`).
  - `REVOKE ALL ON public.staff_invite_tokens FROM PUBLIC, om_portal;`
  - `GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_invite_tokens TO om_app;`

#### D. `users` Multi-Shop & Self-Service `UPDATE` RLS Policy
In [0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql#L112-L115), `tenant_isolation_update` on `public.users` restricted `UPDATE` strictly to `users.shop_id = current_shop_id`. That blocks:
- Self-service `change-password` / `set-pin` when a multi-shop user is currently switched to Shop B (`users.shop_id = shopA`).
- An organization `OWNER` in Shop B managing an existing employee whose home `users.shop_id = shopA` when that employee holds a `user_shop_roles` row in Shop B.

Replace `tenant_isolation_update` on `public.users` in `0027` with a `22P02`-safe UUID-regex `CASE` guard policy (wrapping **both** `pg_catalog.current_setting('app.current_shop_id', true)` **and** `pg_catalog.current_setting('app.current_user_id', true)` in `CASE WHEN ... ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ...::uuid ELSE NULL::uuid END`) allowing `UPDATE` to `om_app` when:
1. `users.shop_id = current_shop_id_uuid` (existing home-shop management), **OR**
2. **Self-service**: `users.id = current_user_id_uuid` AND `EXISTS (SELECT 1 FROM public.user_shop_roles usr WHERE usr.user_id = users.id AND usr.shop_id = current_shop_id_uuid AND usr.is_active = true)`, **OR**
3. **Org `OWNER` in active shop**: `users.organization_id = (SELECT s.organization_id FROM public.shops s WHERE s.id = current_shop_id_uuid)` AND `EXISTS (SELECT 1 FROM public.user_shop_roles target_usr WHERE target_usr.user_id = users.id AND target_usr.shop_id = current_shop_id_uuid)` AND `EXISTS (SELECT 1 FROM public.user_shop_roles actor_usr JOIN public.roles actor_r ON actor_r.id = actor_usr.role_id WHERE actor_usr.user_id = current_user_id_uuid AND actor_usr.shop_id = current_shop_id_uuid AND actor_usr.is_active = true AND actor_r.code = 'OWNER')`.
- **`WITH CHECK`:** Enforces `users.organization_id = (SELECT s.organization_id FROM public.shops s WHERE s.id = current_shop_id_uuid)` AND `(users.shop_id = current_shop_id_uuid OR EXISTS (SELECT 1 FROM public.shops s2 WHERE s2.id = users.shop_id AND s2.organization_id = users.organization_id))` — preserving `42501` rejection on any cross-org `shop_id` tampering!

#### E. Audited `SECURITY DEFINER` Helpers
Every helper MUST pin `SET search_path = pg_catalog, public`, `REVOKE ALL ON FUNCTION ... FROM PUBLIC, om_portal`, and `GRANT EXECUTE ON FUNCTION ... TO om_app`:

1. **`public.authenticate_user_lookup_v2(p_email text)`** (`STABLE`):
   - Preserves existing `authenticate_user_lookup(text)` untouched for `security-definer-crypto.test.ts` parity.
   - Returns: `user_id uuid`, `organization_id uuid`, `default_shop_id uuid`, `email text`, `password_hash text`, `full_name text`, `phone text`, `job_title text`, `is_active boolean`, `must_change_password boolean`, `token_version integer`, `last_login_at timestamptz`, `password_changed_at timestamptz`, `has_pin boolean`, `shop_memberships jsonb` (filtering `usr.is_active = true`).
2. **`public.list_user_shops(p_user_id uuid)`** (`STABLE`, `CREATE OR REPLACE` keeping exact return columns):
   - Adds `AND usr.is_active = true` so shop-deactivated memberships disappear immediately from `/v1/auth/login`, `/v1/auth/me`, `/v1/auth/switch-shop`, and `/v1/reports/org-rollup`.
3. **`public.verify_user_session_state(p_user_id uuid, p_shop_id uuid)`** (`STABLE`):
   - Joins `users u`, `user_shop_roles usr`, `roles r`, `shops s` where `u.id = p_user_id AND usr.user_id = u.id AND usr.shop_id = p_shop_id AND s.id = p_shop_id`.
   - Returns: `user_id uuid`, `organization_id uuid`, `shop_id uuid`, `email text`, `full_name text`, `phone text`, `job_title text`, `is_active boolean`, `membership_active boolean`, `must_change_password boolean`, `token_version integer`, `has_pin boolean`, `last_login_at timestamptz`, `password_changed_at timestamptz`, `role_code text`, `permission_overrides_jsonb jsonb`.
4. **`public.authenticate_pin_lookup(p_email text, p_shop_id uuid DEFAULT NULL, p_shop_slug text DEFAULT NULL)`** (`STABLE`):
   - Matches **strictly** by unique normalized email `lower(btrim(u.email)) = lower(btrim(p_email))` (no non-unique phone fallback, eliminating collision risk).
   - Filters by `usr.shop_id = p_shop_id` if provided, else `s.public_slug = lower(btrim(p_shop_slug))` if provided, else orders `usr.shop_id = u.shop_id DESC, usr.created_at ASC` and returns `LIMIT 1`.
   - Returns: `user_id uuid`, `organization_id uuid`, `shop_id uuid`, `shop_name text`, `email text`, `full_name text`, `phone text`, `job_title text`, `pin_hash text`, `is_active boolean`, `membership_active boolean`, `must_change_password boolean`, `token_version integer`, `pin_failed_attempts integer`, `pin_locked_until timestamptz`, `last_login_at timestamptz`, `password_changed_at timestamptz`, `role_code text`, `permission_overrides_jsonb jsonb`.
5. **`public.record_pin_attempt(p_user_id uuid, p_success boolean)`** (`VOLATILE`) & **`public.record_password_login_success(p_user_id uuid)`** (`VOLATILE`):
   - `record_pin_attempt` resets `pin_failed_attempts = 0, pin_locked_until = NULL, last_login_at = now()` on success; on failure increments `pin_failed_attempts` and sets `pin_locked_until = now() + interval '15 minutes'` when `pin_failed_attempts + 1 >= 5`, returning `(pin_failed_attempts integer, pin_locked_until timestamptz)`.
   - `record_password_login_success` updates `last_login_at = now()` on password login.
6. **`public.resolve_staff_invite_token(p_token_hash bytea)`** (`STABLE`):
   - Joins `staff_invite_tokens sit`, `shops s`, `users u`, `user_shop_roles usr`, `roles r` where `sit.token_hash = p_token_hash`.
   - Returns: `invite_id uuid`, `shop_id uuid`, `shop_name text`, `organization_id uuid`, `user_id uuid`, `email text`, `full_name text`, `role_code text`, `expires_at timestamptz`, `used_at timestamptz`, `revoked_at timestamptz`, `user_is_active boolean`.
7. **`public.find_org_user_by_email(p_org_id uuid, p_email text)`** (`STABLE`):
   - Checks `public.users` by `lower(btrim(email)) = lower(btrim(p_email))` and returns `user_id uuid, same_org boolean, is_active boolean, full_name text` (returns zero details when `same_org = false` — i.e., `CASE WHEN u.organization_id = p_org_id THEN u.id ELSE NULL END`, `CASE WHEN u.organization_id = p_org_id THEN u.full_name ELSE NULL END` so cross-org PII is never exposed!).
8. **`public.count_active_user_memberships(p_user_id uuid)`** (`STABLE`):
   - Returns `bigint`: `SELECT COUNT(*)::bigint FROM public.user_shop_roles usr WHERE usr.user_id = p_user_id AND usr.is_active = true`.
   - Used during `POST /v1/team/members/:userId/deactivate` so multi-shop staff deactivated from one shop (even their home shop) remain globally active (`users.is_active = true`) while holding active memberships in other shops, and are deactivated globally (`users.is_active = false, deactivated_at = now()`) **only** when remaining active memberships `=== 0`.

### 3.2 Drizzle Schema & Seed (`packages/db/src/schema.ts`, `packages/db/src/seed.ts`)

1. **`schema.ts`:**
   - Extend `users` with `phone`, `jobTitle`, `mustChangePassword`, `tokenVersion`, `pinFailedAttempts`, `pinLockedUntil`, `lastLoginAt`, `passwordChangedAt`, `deactivatedAt`.
   - Extend `userShopRoles` with `permissionOverridesJsonb`, `isActive`, `updatedAt`.
   - Add `staffInviteTokens` Drizzle table definition (`staff_invite_tokens`).
2. **`seed.ts`:**
   - Keep `seedTwoShops()` at **0 diff lines**.
   - Add `seedV127TeamDemo(poolOrClient, seed?)` (called at the end of `seedV114DemoExtras` / Shop A demo wrapper and exported from `packages/db/src/index.ts`):
     - Sets a demo 4-digit Bay PIN (`'2468'` hashed with `$scrypt$...`) on `tech@shopa.local` (`Casey Chen`) and `phone` / `job_title` metadata on existing Shop A demo staff (`Jordan Taylor` — Owner, `Alex Rivera` — Lead Service Advisor, `Casey Chen` — Master Technician, `Sam Brooks` — Parts Manager, `Sandra Morales` — Bookkeeper).
     - Adds 1 Shop A `MANAGER` account (`manager@shopa.local`, `Elena Rostova` or `Dana Mercer`, PIN `'1357'`, password via placeholder `$argon2id$v=19$m=65536,t=3,p=4$dummyhashManagerA` so demo password works) if not present — idempotent `ON CONFLICT (email) DO NOTHING`.
     - Ensures 1 deterministic pending `staff_invite_tokens` row for a demo invited technician (`newtech@shopa.local`, `TOKEN_HASH` of deterministic dev token if needed, or created fresh in E2E) — careful not to alter `rls-penetration.test.ts` (which only calls `seedTwoShops()`).

### 3.3 Contracts (`packages/contracts/src/v127.ts` & `index.ts`)

Create `packages/contracts/src/v127.ts` and export `* from './v127.js'` in `packages/contracts/src/index.ts` (**0 diff lines** in `enums.ts`):

1. **16 Granular Permissions (`PermissionCodeValues` / `PermissionCodeSchema`):**
   ```ts
   export const PermissionCodeValues = [
     // Group 1: Counter & Pricing
     'ro.estimate_write',
     'ro.discounts_apply',
     'billing.invoice_collect',
     'billing.void_refund',
     // Group 2: Parts & Inventory
     'parts.inventory_manage',
     'parts.po_order_receive',
     'parts.cores_rma_sublets',
     // Group 3: Accounting, Reports & Payroll
     'reports.financial_view',
     'accounting.closeout_tax',
     'payroll.view_rates',
     'payroll.run_approve',
     'enterprise.rollup_transfers',
     // Group 4: Shop Admin
     'shop.settings_edit',
     'shop.integrations_manage',
     'shop.backups_import',
     'team.manage',
   ] as const;
   export const PermissionCodeSchema = z.enum(PermissionCodeValues);
   export type PermissionCode = z.infer<typeof PermissionCodeSchema>;
   ```
2. **4 Categories (`PermissionCategoryValues` / `PermissionCategorySchema`):**
   `['COUNTER', 'PARTS', 'ACCOUNTING', 'ADMIN'] as const`.
3. **Default Role Matrix (`ROLE_DEFAULT_PERMISSIONS: Readonly<Record<RoleCode, readonly PermissionCode[]>>`):**

| Capability | `OWNER` | `MANAGER` | `SERVICE_ADVISOR` | `PARTS_MANAGER` | `BOOKKEEPER` | `TECH` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `ro.estimate_write` | ✓ | ✓ | ✓ | — | — | — |
| `ro.discounts_apply` | ✓ | ✓ | ✓ | — | — | — |
| `billing.invoice_collect` | ✓ | ✓ | ✓ | — | ✓ | — |
| `billing.void_refund` | ✓ | ✓ | — | — | — | — |
| `parts.inventory_manage` | ✓ | ✓ | ✓ | ✓ | — | — |
| `parts.po_order_receive` | ✓ | ✓ | ✓ | ✓ | — | — |
| `parts.cores_rma_sublets` | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `reports.financial_view` | ✓ | ✓ | ✓ | — | ✓ | — |
| `accounting.closeout_tax` | ✓ | ✓ | — | — | ✓ | — |
| `payroll.view_rates` | ✓ | ✓ | — | — | ✓ | — |
| `payroll.run_approve` | ✓ | ✓ | — | — | — | — |
| `enterprise.rollup_transfers` | ✓ | ✓ | — | ✓ | — | — |
| `shop.settings_edit` | ✓ | ✓ | — | — | — | — |
| `shop.integrations_manage` | ✓ | ✓ | ✓ | — | — | — |
| `shop.backups_import` | ✓ | ✓ | — | — | — | — |
| `team.manage` | ✓ | ✓ | — | — | — | — |

   > **Why `SERVICE_ADVISOR` & `BOOKKEEPER` Defaults Match Every Existing Test:**
   > - `SERVICE_ADVISOR` has `accounting.closeout_tax: false` -> `/v1/closeout*` returns `403` (`v126.test.ts:203`).
   > - `GET /v1/reports/sales-tax` & `GET /v1/exports/*` accept `accounting.closeout_tax` OR `reports.financial_view` -> `SERVICE_ADVISOR` keeps `200` (`v126.test.ts:218`, `api.test.ts:981-1002`), while `TECH` & `PARTS_MANAGER` receive `403`.
   > - `PATCH /v1/shop/settings` & `/v1/canned-jobs` accept `shop.settings_edit` OR `ro.estimate_write` -> `SERVICE_ADVISOR` keeps `200` (`stage3.test.ts`), while `onboarding.ts` & `scheduler.ts` & `POST /v1/shop/logo` require `shop.settings_edit` (`403` for `SERVICE_ADVISOR` per `v116.test.ts:287`).
   > - `BOOKKEEPER` has `payroll.run_approve: false`, `payroll.view_rates: true`, `accounting.closeout_tax: true` -> `PUT /payroll/settings`, `PUT /pay-plans`, `POST /periods`, `approve`, `lock`, `void` remain `403` (`stage20-v118` & `v126.test.ts`), while Timecard Grid & PTO admin routes accept `payroll.run_approve` OR `accounting.closeout_tax` (`200` for `BOOKKEEPER`, `403` for `TECH`/`ADVISOR`/`PARTS`).
   > - `OWNER`-only non-delegable invariants: `POST /v1/shops`, `GET /v1/reports/org-rollup`, and creating/editing/resetting/deactivating an `OWNER` always require `session.roleCode === 'OWNER'`.

4. **`PermissionOverridesSchema` & `computeEffectivePermissions(roleCode, overrides)`:**
   - `PermissionOverridesSchema = z.record(PermissionCodeSchema, z.boolean()).default({})` (with prototype-key guard rejecting `__proto__`, `constructor`, `prototype`).
   - `computeEffectivePermissions(roleCode: RoleCode, overrides?: Record<string, boolean> | null): PermissionCode[]`:
     - Starts from `new Set(ROLE_DEFAULT_PERMISSIONS[roleCode])`.
     - If `roleCode === 'OWNER'`, always returns all 16 `PermissionCodeValues` (an `OWNER` cannot accidentally lock themselves out of shop capabilities via overrides).
     - Otherwise applies each valid `PermissionCode` entry (`true` adds, `false` removes) and returns sorted/canonical `PermissionCode[]`.
5. **Zod Schemas for Team, PIN/Password Auth & Invites:**
   - `BayPinSchema = z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits')`
   - `PasswordInputSchema = z.string().min(8, 'Password must be at least 8 characters').max(128)`
   - `CreateTeamMemberBodySchema`, `UpdateTeamMemberBodySchema`, `ResetMemberPasswordBodySchema`
   - `TeamMemberDetailDtoSchema`, `TeamMembersListResponseSchema`
   - `ChangePasswordBodySchema`, `SetPinBodySchema`, `PinLoginBodySchema`
   - `InvitePreviewResponseSchema`, `AcceptInviteBodySchema`

---

## 4. Stage 2B Plan — Backend API (`api-builder`: `apps/api/**`)

### 4.1 Auth, Live Session Verification & Permission Guards

1. **`apps/api/src/lib/permissions.ts` (New):**
   - `hasPermission(session: AuthSession, perm: PermissionCode): boolean`
   - `requirePermission(session: AuthSession, perm: PermissionCode): void` (throws `403 FORBIDDEN` with `code: 'MISSING_PERMISSION'`, `details: { required_permission: perm }`)
   - `requireAnyPermission(session: AuthSession, perms: readonly PermissionCode[]): void`
   - `computeEffectivePermissions` re-used from `@openmechanic/contracts`.
2. **`apps/api/src/auth.ts`:**
   - Extend `AuthSession` with `tokenVersion: number`, `authMethod?: 'PASSWORD' | 'PIN' | 'INVITE'`, `mustChangePassword?: boolean`, `effectivePermissions?: PermissionCode[]`.
   - Maintain a module-local `WeakMap<FastifyRequest, AuthSession>` (`setResolvedRequestSession` / `getResolvedRequestSession`) read synchronously by `requireAuth(request, config)`!
   - Add `generateReadableTempPassword(): string` (CSPRNG `randomBytes`, >= 12 chars, zero hardcoded secrets) and `hashInviteToken(rawToken: string): Buffer` (`createHash('sha256').update(rawToken, 'utf8').digest()`).
3. **`apps/api/src/server.ts`:**
   - Register `registerTeamRoutes(app, ctx)` alongside existing routes.
   - Add Fastify `preHandler` hook:
     - If `extractSession(request, ctx.config)` is `null`: return (unauthenticated).
     - Exempt public/auth-entry URLs (`/v1/health`, `/v1/public/*`, `/v1/portal/*`, `/v1/webhooks/*`, `/v1/auth/login`, `/v1/auth/pin-login`, `/v1/auth/logout`).
     - Query `SELECT * FROM public.verify_user_session_state($1, $2)` using `[parsed.userId, parsed.shopId]`.
     - If missing, `!is_active`, `!membership_active`, or `Number(row.token_version) !== (parsed.tokenVersion ?? 1)`: clear cookie and throw `401 SESSION_REVOKED`.
     - If `row.must_change_password === true` and route is NOT `GET /v1/auth/me`, `POST /v1/auth/logout`, or `POST /v1/auth/change-password`: throw `403 PASSWORD_CHANGE_REQUIRED`.
     - Populate `setResolvedRequestSession(request, hydratedSession)` with live `roleCode`, `fullName`, `email`, `tokenVersion`, `mustChangePassword`, and `effectivePermissions`.

### 4.2 Auth & Invite Routes (`apps/api/src/routes/auth.ts`)

1. **`POST /v1/auth/login`:** Use `authenticate_user_lookup_v2($1)`, verify password, check `is_active` & active memberships, call `record_password_login_success`, issue cookie with `tokenVersion`, `authMethod: 'PASSWORD'`, and return extended `user` + `activeShop` (`effective_permissions`, `permission_overrides`) + `shops` + `token`.
2. **`GET /v1/auth/me`:** Return extended `user` (`phone`, `job_title`, `must_change_password`, `has_pin`, `last_login_at`, `password_changed_at`) + `activeShop` (`effective_permissions`, `permission_overrides`, `logo_url`) + `shops` + `auth_method` (`'PASSWORD' | 'PIN' | 'INVITE'`).
3. **`POST /v1/auth/switch-shop`:** Preserve `tokenVersion` & `authMethod`, recompute `effective_permissions` for target shop, refresh cookie & return extended `activeShop`.
4. **`POST /v1/auth/change-password`:**
   - Requires `requireAuth`.
   - **Unconditionally requires and verifies `current_password`** against `users.password_hash` (including when `must_change_password = true`, where the user enters the temporary password they just used to sign in, AND when `session.authMethod === 'PIN'`).
   - Rejects `new_password === current_password` (`400`) or `new_password.toLowerCase() === email.toLowerCase()` (`400`).
   - Updates `password_hash`, `must_change_password = false`, `password_changed_at = now()`, `token_version = token_version + 1` inside `runTenantTx`, logs `CHANGE_PASSWORD`, issues fresh cookie (`authMethod: 'PASSWORD'`).
5. **`POST /v1/auth/set-pin`:**
   - Requires `requireAuth`.
   - Validates `SetPinBodySchema` (`pin: 4-6 digits | null`, optional `current_password`). If `session.authMethod === 'PIN'`, unconditionally require `current_password` verification so a Bay PIN session cannot silently overwrite PIN/password without password verification.
   - Stores `hashPasswordScrypt(pin)` (or `null` to clear), resets `pin_failed_attempts = 0, pin_locked_until = NULL`, logs `SET_BAY_PIN` / `CLEAR_BAY_PIN`.
6. **`POST /v1/auth/pin-login`:**
   - Public, rate-limited (`in-memory sliding window` 20 attempts / 5 min per IP+email -> `429 RATE_LIMITED`).
   - Calls `authenticate_pin_lookup(body.email, body.shop_id ?? null, body.shop_slug ?? null)`.
   - If `!user || !user.is_active || !user.membership_active || !user.pin_hash`: immediately return uniform `401 INVALID_PIN_CREDENTIALS` **without** mutating `pin_failed_attempts` or returning `429 PIN_LOCKED` (never leak lockout state for users without a PIN or inactive accounts).
   - If `user.pin_locked_until` is in the future -> `429 PIN_LOCKED` (`retry_after_seconds`).
   - Verifies `verifyPassword(body.pin, user.pin_hash, ctx.config)`:
     - Mismatch -> `record_pin_attempt(user.user_id, false)` -> if `pin_failed_attempts >= 5`, log `PIN_LOGIN_LOCKED` and return `429 PIN_LOCKED`; else `401 INVALID_PIN_CREDENTIALS`.
     - Match -> `record_pin_attempt(user.user_id, true)`, issue `om_session` (`authMethod: 'PIN'`, `tokenVersion: user.token_version`), return extended `AuthSessionResponse`.
7. **`GET /v1/public/invites/:token` & `POST /v1/public/invites/:token/accept`:**
   - `GET`: hashes raw token with SHA-256, calls `resolve_staff_invite_token`, returns `404` / `410` (`INVITE_REVOKED`, `INVITE_ALREADY_USED`, `INVITE_EXPIRED`) or safe preview (`shop_name`, `full_name`, `email`, `role_code`, `expires_at`).
   - `POST /accept`: validates `password` (`8–128` chars) + optional `pin` (`4–6` digits), opens `runTenantTx(ctx, invite.shop_id, invite.user_id)` and executes in exact RLS-safe order:
     1. Atomically redeem `staff_invite_tokens`: `UPDATE staff_invite_tokens SET used_at = now() WHERE id = $1 AND token_hash = $2 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING id` (if 0 rows -> `410 INVITE_ALREADY_USED`).
     2. **Strictly BEFORE updating `users`:** activate `UPDATE public.user_shop_roles SET is_active = true, updated_at = now() WHERE shop_id = $1 AND user_id = $2` (so `users` `tenant_isolation_update` Condition 2 `usr.is_active = true` matches even if `users.shop_id !== invite.shop_id`).
     3. Update `users`: `password_hash = hashPasswordScrypt(body.password)`, `pin_hash = COALESCE($pinHash, pin_hash)`, `must_change_password = false`, `password_changed_at = now()`, `last_login_at = now()`, `token_version = token_version + 1`, `is_active = true`, `deactivated_at = NULL`.
     4. Log `ACCEPT_STAFF_INVITE`, set `om_session` (`authMethod: 'INVITE'`, `tokenVersion: newTokenVersion`), return `AuthSessionResponse`.

### 4.3 Team Management Routes (`apps/api/src/routes/team.ts`)

Register under `registerTeamRoutes(app, ctx)`:
- **`GET /v1/team/members`:** `requireAnyPermission(session, ['team.manage', 'payroll.view_rates'])`. Masks pay rates unless `hasPermission(session, 'payroll.view_rates')`. Never returns `password_hash`, `pin_hash`, or `token_hash`.
- **`POST /v1/team/members`:** `requirePermission(session, 'team.manage')`. Enforces `OWNER`-only creation of `OWNER` role (`403`) and capability grant cap (`403`).
  - **Existing same-org user (`find_org_user_by_email` returns `same_org === true`):** Never overwrite their existing `users.password_hash`, `users.pin_hash`, or set `users.is_active = false`. If they already hold an active membership in `session.shopId`, return `409 TEAM_MEMBER_ALREADY_EXISTS`; otherwise insert/reactivate their `user_shop_roles` row in `session.shopId` (`is_active = true` when `existingUser.is_active === true`, preserving existing credentials; if `!existingUser.is_active` and `mode === 'INVITE'`, keep `user_shop_roles.is_active = false` and issue a 72h invite token).
  - **New user (`mode === 'INVITE'`):** Insert `users` with unguessable CSPRNG `hashPasswordScrypt(randomBytes(32).toString('hex'))` (satisfying `users.password_hash NOT NULL`), `is_active = false`, `must_change_password = false`, and `user_shop_roles` with `is_active = false` until invite acceptance; create 72h SHA-256 `staff_invite_tokens` row and return one-time `invite_url` + `invite_token`; log `INVITE_STAFF`.
  - **New user (`mode === 'TEMP_PASSWORD'`):** Insert `users` with `hashPasswordScrypt(tempPassword)`, `is_active = true`, `must_change_password = true`, and `user_shop_roles` with `is_active = true`; return one-time `temp_password`; log `CREATE_STAFF_TEMP_PASSWORD`.
- **`PATCH /v1/team/members/:userId`:** `requirePermission(session, 'team.manage')`. Enforces `OWNER` anti-escalation, capability grant cap, Last-Owner check (`409 LAST_OWNER_PROTECTED`) before role demotion, atomic single-active-role replacement on `user_shop_roles`, optional `pin` set/clear/unlock, and safe multi-shop `users` profile guard (`MANAGER` in Shop B cannot mutate global `users` columns for a user whose home `users.shop_id !== session.shopId`). Logs `UPDATE_STAFF_ROLE_PERMS` / `SET_BAY_PIN`.
- **`POST /v1/team/members/:userId/reset-password`:** `requirePermission(session, 'team.manage')`. Blocks non-`OWNER` resetting an `OWNER` (`403`). Supports `{ mode: 'TEMP_PASSWORD' | 'INVITE', temp_password? }`. Increments `token_version = token_version + 1`, revokes prior pending invites when issuing a new invite, sets `must_change_password = true` for temp password, logs `SET_TEMP_PASSWORD` / `INVITE_STAFF`.
- **`POST /v1/team/members/:userId/deactivate`:** `requirePermission(session, 'team.manage')`. Blocks self (`409 CANNOT_DEACTIVATE_SELF`), non-`OWNER` on `OWNER` (`403`), and Last Owner (`409 LAST_OWNER_PROTECTED` via `FOR UPDATE`). Inside `runTenantTx`: (1) sets `user_shop_roles.is_active = false, updated_at = now()` for `session.shopId`, (2) revokes pending `staff_invite_tokens` (`revoked_at = now()`), (3) increments `users.token_version = token_version + 1`, and (4) calls `public.count_active_user_memberships(userId)` — setting global `users.is_active = false, deactivated_at = now()` **ONLY** when remaining active memberships `=== 0` (preserving Shop B access for multi-shop staff still active in Shop B!). Logs `DEACTIVATE_STAFF`.
- **`POST /v1/team/members/:userId/reactivate`:** `requirePermission(session, 'team.manage')`. Blocks non-`OWNER` on `OWNER` (`403`). Re-enables `user_shop_roles.is_active = true`, `users.is_active = true, deactivated_at = NULL`, logs `REACTIVATE_STAFF`.

### 4.4 Granular Permission Wiring Across Existing Routes

Wire `requirePermission` / `requireAnyPermission` cleanly across existing routes while maintaining **100% pass rate** on all 305 Vitest + 71 E2E tests:
- **`repair-orders.ts`:**
  - `POST /v1/repair-orders/:id/apply-promo` -> `requirePermission(session, 'ro.discounts_apply')`.
  - `POST /v1/repair-orders/:id/line-items` & `PATCH /v1/repair-orders/:id/line-items/:lineItemId` -> `requirePermission(session, 'ro.estimate_write')`, PLUS if `line_type === 'DISCOUNT'` or `discount_cents > 0` (or modifying existing discount) -> `requirePermission(session, 'ro.discounts_apply')`.
  - Other RO/job/revision/authorization write routes -> `requirePermission(session, 'ro.estimate_write')`.
- **`invoices-exports.ts` & `stripe-terminal.ts` & `crm.ts`:**
  - `POST /v1/repair-orders/:id/finalize-invoice`, `POST /v1/invoices/:id/payments`, `POST /v1/customers/:id/batch-payment`, `stripe-terminal.ts` routes -> `requirePermission(session, 'billing.invoice_collect')`.
  - `POST /v1/invoices/:id/void` -> `requirePermission(session, 'billing.void_refund')`.
  - `GET /v1/invoices/:id`, `GET /v1/customers/:id/statement` -> `requirePermission(session, 'reports.financial_view')`.
  - `GET /v1/exports/accounting*` -> `requireAnyPermission(session, ['accounting.closeout_tax', 'reports.financial_view'])`.
  - `GET /v1/exports/shop-backup.json` & `/v1/exports/backup` -> `requireAnyPermission(session, ['shop.backups_import', 'reports.financial_view'])`.
- **`reports.ts`:**
  - `GET /v1/reports/kpi`, `ar-aging`, `trends`, `advisor-performance` -> `requirePermission(session, 'reports.financial_view')`.
  - `GET /v1/reports/sales-tax` -> `requireAnyPermission(session, ['accounting.closeout_tax', 'reports.financial_view'])`.
  - `GET /v1/reports/payroll` & `payroll.csv` -> `requirePermission(session, 'reports.financial_view')`, masking rate fields unless `hasPermission(session, 'payroll.view_rates')`.
  - `GET /v1/reports/org-rollup` -> remains `requireRoles(session, ['OWNER'])`.
- **`closeout.ts`:**
  - All 7 `/v1/closeout*` routes -> `requirePermission(session, 'accounting.closeout_tax')` (keeping `resolve_flag: true` restricted to `OWNER | MANAGER`).
- **`payroll.ts` & `bay-timecard.ts`:**
  - `GET` payroll/timecard-grid/PTO/adp.csv/qbd-journal -> `requirePermission(session, 'payroll.view_rates')`.
  - `PUT /settings`, `PUT /pay-plans`, `POST /periods`, `PATCH /lines/:lineId`, `POST /approve`, `POST /lock`, `POST /void` -> `requirePermission(session, 'payroll.run_approve')`.
  - `PATCH/POST /time-entries`, `PUT /pto/profiles`, `POST /pto/run-jan1-sick-reset`, `POST /pto/accrue-vacation`, `POST /pto/requests/:id/decision`, and editing *another* tech's entry in `bay-timecard.ts` -> `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])`.
  - Self-service `/v1/payroll/my-stubs*`, `/v1/tech/pto`, and own shift/job punches remain open to all active authenticated staff (`requireAuth`).
- **`parts.ts`, `tires.ts`, `catalog.ts`, `marketplace.ts`, `wholesaler-punchout.ts`, `warranty-cores-sublets.ts`:**
  - Inventory adjustments/counts/tires/catalog-import -> `requirePermission(session, 'parts.inventory_manage')`.
  - PO create/submit/receive/delivery & marketplace/punchout orders -> `requirePermission(session, 'parts.po_order_receive')`.
  - Core/RMA/warranty/sublet writes -> `requirePermission(session, 'parts.cores_rma_sublets')`.
- **`settings.ts`, `backups.ts`, `golive.ts`, `import.ts`, `integrations.ts`, `accounting-sync.ts`, `scheduler.ts`, `onboarding.ts`, `enterprise.ts`, `intake.ts`, `fleet-portal.ts`, `kiosk-loaners-shuttle.ts`, `campaigns.ts`, `data-hub.ts`:**
  - `backups.ts` & `golive.ts` `backup-drill` -> `requirePermission(session, 'shop.backups_import')`.
  - `import.ts` `dry-run`/`commit`/`presets` -> `requireAnyPermission(session, ['shop.backups_import', 'ro.estimate_write', 'parts.inventory_manage', 'accounting.closeout_tax'])`.
  - `settings.ts` `POST/DELETE /shop/logo`, `PATCH /mechanics/:userId`, `PATCH /reviews/:id`, `scheduler.ts` admin writes, `onboarding.ts` writes -> `requirePermission(session, 'shop.settings_edit')`.
  - `PATCH /v1/shop/settings` & `POST/PATCH/DELETE /v1/canned-jobs` -> `requireAnyPermission(session, ['shop.settings_edit', 'ro.estimate_write'])`.
  - `integrations.ts` writes & `accounting-sync.ts` OAuth/settings -> `requirePermission(session, 'shop.integrations_manage')`; QBO sync/pull/accounts -> `requireAnyPermission(session, ['accounting.closeout_tax', 'shop.integrations_manage'])`.
  - `POST /v1/shops` -> remains `OWNER`-only.
  - `enterprise.ts` -> `GET /rollup` allows `['enterprise.rollup_transfers', 'accounting.closeout_tax']` (preserving `BOOKKEEPER` read & `SERVICE_ADVISOR` `403`); transfer approve/ship/receive -> `requirePermission(session, 'enterprise.rollup_transfers')`; transfer read/create keeps `TRANSFER_READ_ROLES`/`TRANSFER_CREATE_ROLES` parity while checking `hasPermission(session, 'enterprise.rollup_transfers') || session.roleCode === 'SERVICE_ADVISOR'`.

---

## 5. Stage 2B Plan — Counter, Public Invite & Bay Web UI

### 5.1 Counter, Portal & Shared Client UI (`counter-ui-builder`)

Exclusive paths: `apps/web/src/lib/**`, `apps/web/src/components/ui/**`, `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/(portal)/**`, `apps/web/src/app/page.tsx`.

1. **`apps/web/src/lib/display-labels.ts` & `api-client.ts`:**
   - In `display-labels.ts` (client-safe, `import type` only): add `ROLE_DISPLAY_LABELS`, `PERMISSION_CATEGORY_LABELS`, `PERMISSION_CATALOG` (all 16 capabilities grouped in 4 categories with plain-English titles + descriptions), `ROLE_DEFAULT_PERMISSIONS_CLIENT`, and `computeEffectivePermissionsClient(roleCode, overrides)`.
   - In `api-client.ts`: extend `AuthSessionResponse` (`user.must_change_password`, `user.has_pin`, `user.phone`, `user.job_title`, `activeShop.effective_permissions`, `activeShop.permission_overrides`); add `authApi.changePassword`, `authApi.setPin`, `authApi.pinLogin`, `authApi.getInvite`, `authApi.acceptInvite`; add `teamApi` (`listMembers`, `createMember`, `updateMember`, `resetPassword`, `deactivateMember`, `reactivateMember`).
2. **Counter Settings → `Team & Access` Tab ([settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx)):**
   - Keep `settings-tab-integrations` (`Team & Adapters`) with `MechanicProfilesSettingsSection` and `Add Shop Location` intact for `stage11-v19.spec.ts` compatibility, adding a `"Manage Logins, PINs & Permissions →"` button that switches to `settings-tab-team`.
   - Add `settings-tab-team` (`Team & Access`) rendering `TeamAccessSection` (`apps/web/src/components/counter/team/TeamAccessSection.tsx`, `data-testid="z72-team-access-section"`):
     - Roster table/cards showing Name, Job Title, Email, Phone, Role badge, Status badges (`Active`, `Must Change Password`, `Bay PIN Set`, `PIN Locked`, `Invite Pending`, `Deactivated`), Last Login, and `Manage` button.
     - **`AddEmployeeModal` (`z72-add-employee-modal`):** Full Name, Email, Phone, Job Title, Role select (omits `OWNER` unless actor is `OWNER`), Onboarding mode (`Invite Link (72h)` vs `Temporary Password`), optional initial Bay PIN (`4–6` digits), optional hourly/flat rate.
     - **`CredentialsShareModal` (`z72-credentials-share-modal`):** One-time display of copyable `/invite/<token>` URL or generated temporary password with explicit `"Shown once"` notice.
     - **`TeamMemberModal` (`z72-team-member-modal`):** 3 tabs (`Profile & Role`, `Permissions`, `Login & Bay PIN`):
       - *Profile & Role:* Edit profile, role, pay rates (masked if `!payroll.view_rates`), Deactivate / Reactivate button (disabled on self or last Owner).
       - *Permissions:* 4 plain-English category groups × 16 checkboxes with `Default` / `Granted` / `Revoked` badges and `Reset to Role Defaults` button; capabilities not held by actor are disabled.
       - *Login & Bay PIN:* Issue Temp Password, Re-issue 72h Invite Link, Set/Clear/Unlock 4–6 digit Bay PIN.
3. **`CounterShell.tsx`:**
   - **Keep `primaryLinks` at 10 items** (`stage27-v125.spec.ts:519` parity).
   - Add `"Password & PIN"` button (`data-testid="counter-account-security-btn"`) in sidebar user footer opening `AccountSecurityModal` (`z72-account-security-modal`), which always prompts for `Current / Temporary Password` on password change and when `session.auth_method === 'PIN'` on PIN updates.
   - Enforce forced non-dismissible `AccountSecurityModal` whenever `session?.user.must_change_password === true` (requiring `Current / Temporary Password` + `New Password` + `Confirm Password`).
   - Respect `effective_permissions` for restricted nav items & action visibility while preserving `TECH` `counter-tech-forbidden` and `BOOKKEEPER` `stage20-v118` parity.
4. **Public `/invite/[token]` Setup Page (`apps/web/src/app/(portal)/invite/[token]/page.tsx`, `data-testid="z72-invite-accept-page"`):**
   - Loads `GET /v1/public/invites/:token`; handles expired/revoked/used/not-found cleanly; shows Shop Name, Name, Email, Role badge, Password + Confirm Password (`>= 8` chars), and optional 4–6 digit Bay PIN; submits `POST /v1/public/invites/:token/accept` and redirects `TECH` -> `/bay`, others -> `/counter`.
5. **Home `/` Quick Bay PIN Tab & Forced Password Gate ([page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/page.tsx)):**
   - Add `Email & Password` | `Quick Bay PIN` switcher (`login-method-email` / `login-method-pin`) inside the Staff Sign-In card.
   - `Quick Bay PIN` (`z72-quick-pin-login`): Work Email + touch-friendly 4–6 digit PIN input/keypad (`>= 44px` buttons, `>= 16px` font) calling `POST /v1/auth/pin-login`.
   - Forced `must_change_password` gate (`z72-forced-password-gate`): blocks redirect until temporary password is rotated via `POST /v1/auth/change-password` (prompting for `Current / Temporary Password` + `New Password` + `Confirm Password`).

### 5.2 Bay Workbench & Touch PIN Pad UI (`bay-portal-ui-builder`)

Exclusive paths: `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**`.

1. **`BayPinSignInCard.tsx` (rendered in `apps/web/src/app/(bay)/layout.tsx` when `!session`, and as a `"Switch Tech (PIN)"` modal inside `BayWorkbench.tsx`):**
   - Touch-optimized (`>= 48×48px` digit keys `0–9`, Backspace, Clear) PIN keypad paired with Work Email input (plus `localStorage`-remembered recent emails on the tablet—never fetched pre-auth).
   - Calls `apiFetch('/v1/auth/pin-login', ...)` and enforces forced password change (with `Current / Temporary Password` input) if `user.must_change_password === true`.
2. **`BayPasswordPinModal.tsx` (`testId="z72-bay-password-pin-modal"`):**
   - Opened from a new `"Password & PIN"` button (`data-testid="bay-password-pin-btn"`, `min-h-[44px] sm:min-h-[48px]`) in `BayWorkbench.tsx` toolbar.
   - Allows the signed-in tech to set/update their 4–6 digit Bay PIN (`POST /v1/auth/set-pin`) or rotate their password (`POST /v1/auth/change-password`). Always prompts for `current_password` on password rotation, and visibly prompts for `current_password` on Bay PIN updates whenever `session.auth_method === 'PIN'` (matching `§4.2 #4–5`).

---

## 6. Stage 3 Verification & Visual Matrix (`v127-qa-verifier`)

### 6.1 RLS, Query-Plan & API Integration Verification

1. **RLS & `EXPLAIN ANALYZE` (`tests/rls/`):**
   - Assert `staff_invite_tokens` has `ENABLE + FORCE ROW LEVEL SECURITY`, `om_portal` denied (`42501`), `22P02`-safe cross-shop isolation, and `security-definer-crypto.test.ts` checks all new `0027` `SECURITY DEFINER` helpers (`search_path=pg_catalog, public`, `PUBLIC` & `om_portal` revoked, `om_app` granted).
   - Verify `users` multi-shop `UPDATE` RLS allows `OWNER` in Shop B to manage a Shop B member whose home `users.shop_id` is Shop A, allows self-service PIN/password update in active shop, and rejects cross-org `shop_id` tampering (`42501`).
   - Run `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on `verify_user_session_state`, `authenticate_pin_lookup`, `resolve_staff_invite_token`, and `staff_invite_tokens` lookup (`< 15 ms`, `0` unintended `Seq Scan`).
2. **API Integration Suite (`apps/api/tests/v127.test.ts`):**
   - Invite creation (72h SHA-256 `BYTEA`), invalid/revoked/expired/single-use `410` handling, and accept-invite onboarding (`200` + session).
   - Temp password creation -> `must_change_password` `403 PASSWORD_CHANGE_REQUIRED` on operational routes -> `change-password` unlocks routes & bumps `token_version`.
   - Bay PIN set, `pin-login` success, PIN-session password-change guard (requires `current_password`), and 5-failed-attempt `429 PIN_LOCKED` lockout + admin unlock.
   - Granular permission overrides: toggle `ro.discounts_apply` OFF on `SERVICE_ADVISOR` -> `403 MISSING_PERMISSION` on `apply-promo`; toggle `ro.discounts_apply` ON -> `200`.
   - Last-Owner Protection (`409 LAST_OWNER_PROTECTED`), Self-Deactivation (`409 CANNOT_DEACTIVATE_SELF`), `MANAGER`-vs-`OWNER` escalation (`403`), immediate session revocation (`401 SESSION_REVOKED`) on deactivate/password-reset, and multi-shop existing-user add.
   - `audit_logs` hygiene check: zero plaintext passwords, PINs, or raw invite tokens anywhere in `audit_logs`.

### 6.2 Playwright E2E (`tests/e2e/stage29-v127.spec.ts`) & Visual Matrix

1. **E2E Scenarios:**
   - **Team CRUD & Invite Flow:** Owner opens `/counter/settings` -> `Team & Access`, adds employee via Invite Link, copies `/invite/[token]`, opens `/invite/[token]` in fresh context, sets password + 4-digit PIN, verifies landing on `/bay` or `/counter`.
   - **Temp Password & Forced Change:** Owner issues temp password -> employee logs in on `/` -> forced `z72-forced-password-gate` -> rotates password -> operational routes succeed.
   - **Granular Permission Override Live Effect:** Owner opens `TeamMemberModal` -> `Permissions` tab, revokes `ro.discounts_apply` from `SERVICE_ADVISOR`, verifies advisor immediately gets `403` / blocked discount action without re-login, then restores default.
   - **Bay PIN Keypad & Lockout:** On `/bay` (`390×844`), tech logs in with 4-digit Bay PIN keypad (`>= 48px` buttons), opens `"Password & PIN"` modal, updates PIN; tests 5 wrong PINs -> `PIN_LOCKED` banner.
   - **Regression & Accessibility Gates:**
     - `CounterShell` `Simple` mode (`1280×800`): `topLinkCount <= 10`, `scrollHeight <= clientHeight + 2`.
     - `settings-tab-integrations` still renders `settings-mechanic-profiles` and `Add Shop Location`.
     - Light (`daylight`) + Dark (`underlift`) `@axe-core/playwright` (`0` violations) on `/counter/settings`, `/invite/[token]`, `/`, `/bay`.
     - `0px` horizontal overflow at `1440×900`, `720×1024`, `390×844`, `344×740`, `>= 12px` operational text, `>= 16px` mobile inputs, `>= 44×44px` tap targets on `/bay`.
2. **8 Required Screenshots (`docs/screenshots/Z72-*.png` + brain dir copy):**
   1. `Z72-team-roster-1440.png` — `/counter/settings` (`Team & Access` tab, `1440×900`).
   2. `Z72-add-employee-invite-1440.png` — `AddEmployeeModal` / `CredentialsShareModal` (`1440×900`).
   3. `Z72-member-permissions-closeup.png` — **1:1 cropped close-up** (`locator.screenshot()` on `z72-team-member-modal`) showing `Permissions` tab across 4 plain-English categories.
   4. `Z72-member-pin-security-1440.png` — `TeamMemberModal` `Login & Bay PIN` tab (`1440×900`).
   5. `Z72-invite-accept-1440.png` — Public `/invite/[token]` onboarding page (`1440×900`).
   6. `Z72-home-quick-pin-1440.png` — `/` Staff Sign-In `Quick Bay PIN` tab (`1440×900`).
   7. `Z72-bay-pin-pad-390.png` — `/bay` touch PIN login keypad (`390×844`).
   8. `Z72-bay-password-pin-closeup-390.png` — **1:1 cropped close-up** (`locator.screenshot()` on `z72-bay-password-pin-modal`) at `390×844`.
