# OpenMechanic V1.20 Architecture & Implementation Plan: Commercial Fleet Portal, PM Schedules & Consolidated Billing (`v0.20.0` / `Z65`)

> **Owner:** V1.20 Architect (`@v120-architect`)  
> **Target Release:** OpenMechanic V1.20 (`v0.20.0`)  
> **Stage:** V1.20 Stage 1 Strategic Architecture & Contract Freeze (Gate 1 Target)  
> **Reference Codebase Inspected:**
> - [packages/db/migrations/0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql)
> - [packages/db/migrations/0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql)
> - [packages/db/migrations/0009_setup_specs_and_fleet_ar.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0009_setup_specs_and_fleet_ar.sql)
> - [packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql)
> - [packages/db/migrations/0019_obd_scans_and_plate_lookup.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0019_obd_scans_and_plate_lookup.sql)
> - [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts)
> - [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts)
> - [packages/contracts/src/entities.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/entities.ts)
> - [packages/contracts/src/portal.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/portal.ts)
> - [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts)
> - [packages/finance/src/state-machines.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/state-machines.ts)
> - [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts)
> - [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts)
> - [apps/api/src/events.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/events.ts)
> - [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts)
> - [apps/api/src/lib/csv.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/lib/csv.ts)
> - [apps/api/src/routes/crm.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/crm.ts)
> - [apps/api/src/routes/portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts)
> - [apps/api/src/routes/repair-orders.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/repair-orders.ts)
> - [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx)
> - [apps/web/src/app/(counter)/counter/customers/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/customers/page.tsx)
> - [apps/web/src/app/(counter)/counter/customers/[id]/statement/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/customers/%5Bid%5D/statement/page.tsx)
> - [apps/web/src/app/(portal)/layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/layout.tsx)
> - [apps/web/src/app/(portal)/approve/[token]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/approve/%5Btoken%5D/page.tsx)
> - [apps/web/src/components/portal/CustomerPortalClient.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/portal/CustomerPortalClient.tsx)

---

## 1. Executive Summary & V1.20 Invariants

OpenMechanic V1.20 (`v0.20.0`, UI milestone `Z65`) delivers a complete **Commercial Fleet Portal, Preventive Maintenance (PM-A/PM-B/PM-C & FMCSA/DOT) Scheduler, and Consolidated Fleet Billing Hub** built natively on top of V1.8's existing `customers` fleet AR foundation (`0009_setup_specs_and_fleet_ar.sql`) and BAR-compliant authorization ledger:

1. **PostgreSQL Schema, RLS & Security Definer Token Resolution (`0020_fleet_portal_and_pm.sql` + `packages/db/src/schema.ts`):**
   - Adds four strict tenant-scoped tables: `fleet_account_policies`, `fleet_vehicle_pm_rules`, `fleet_portal_tokens`, and `fleet_po_authorizations`.
   - **Zero duplicate customer columns:** Strictly reuses `customers.is_fleet`, `net_terms_days`, `credit_limit_cents`, `billing_email`, and `account_code` added in [0009_setup_specs_and_fleet_ar.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0009_setup_specs_and_fleet_ar.sql#L242-L254).
   - Extends `idempotency_keys_scope_check` (preserving all 10 scopes from `0013` and adding `'FLEET_PORTAL_AUTH'`).
   - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`), `REVOKE ALL FROM PUBLIC, om_portal`, append-only trigger + `REVOKE UPDATE, DELETE` on `fleet_po_authorizations`, and adds `SECURITY DEFINER` `public.resolve_fleet_portal_token(bytea)` (`SET search_path = pg_catalog, public`, `GRANT EXECUTE TO om_portal, om_app`).
   - Composite indexes guarantee `< 15 ms` query execution with `0` `Seq Scan`.
   - **Post-Seed Isolation:** Zero changes to `seedTwoShops()`; adds standalone idempotent `seedV120FleetDemo(poolOrClient, seed)`.
2. **Strict Contracts & `BigInt` Fleet Finance Engine (`packages/contracts/src/v120.ts`, `packages/finance/src/fleet.ts`):**
   - Pure Zod `.strict()` `FleetPortalSnapshotDTOSchema` + `toFleetPortalSnapshotDTO()` redactor stripping all internal cost, GP%/margin, vendor, `flagged_hours`, `tech_note`, `token_hash`, and cross-customer/cross-shop fields.
   - Pure `BigInt` integer-cents math in `packages/finance/src/fleet.ts` for PO spending cap checks, dual mileage/calendar PM status (`OVERDUE | DUE_SOON | OK`), DOT 49 CFR 396.17 annual inspection status (`EXPIRED | EXPIRING_30D | COMPLIANT | NOT_TRACKED`), and credit utilization (`BPS`).
3. **Fleet Staff & Token-Portal API (`apps/api/src/routes/fleet-portal.ts`):**
   - Staff endpoints under `/v1/fleet/*` with strict RBAC (`TECH` receives `403 FORBIDDEN` on policy/PM mutations, portal token creation/revocation, and billing statements).
   - Unauthenticated Fleet Manager Portal endpoints under `/v1/public/fleet/:token*` using `resolve_fleet_portal_token(bytea)` -> `runTenantTx`, enforcing `@openmechanic/finance` FSM transitions, BAR `authorization_events` (`channel = 'FLEET_PO'`), `fleet_po_authorizations`, inventory reservation reconciliation, idempotent `FLEET_PORTAL_AUTH`, RFC-4180 formula-safe CSV statement export, and DOT compliance summary.
4. **Web Counter Hub & Fleet Manager Portal (`apps/web` — `Z65`):**
   - Staff Fleet Hub at `/counter/fleet` + sidebar link (`nav-fleet`) in `CounterShell.tsx` + bidirectional cross-links on `/counter/customers` and `/counter/customers/[id]/statement`.
   - Unauthenticated Daylight & Under-Lift Fleet Manager Portal at `/fleet/[token]` (`344px`, `720px`, `1440px`, `0px` horizontal overflow, `0` `axe-core` contrast violations, printable `@media print` DOT compliance & statement views).

### Explicit Safety & Anti-Regression Invariants
- **Zero `seedTwoShops()` Edits:** Shop A baseline (`1` customer, `100` ROs, `210` line items) in `seedTwoShops()` stays 100% untouched so existing `rls-penetration.test.ts` and `explain-latency.test.ts` assertions never drift. All V1.20 fleet seed data lives exclusively in `seedV120FleetDemo()`.
- **Zero Duplicate `customers` Columns:** All account-level billing fields live on the existing `0009` `customers` columns (`is_fleet`, `net_terms_days`, `credit_limit_cents`, `billing_email`, `account_code`).
- **Zero Portal Cost / Internal Note Leakage:** `FleetPortalSnapshotDTOSchema` is `.strict()` and `toFleetPortalSnapshotDTO()` explicitly projects allowlisted fields only — `unit_cost_cents`, `core_cost_cents`, `gp_percent`, `margin_bps`, `vendor_id`, `flagged_hours`, `tech_note`, `token_hash`, and `encrypted_credentials_jsonb` are strictly unreachable.
- **256-Bit Hash-Only Token Storage:** Raw portal tokens (`randomBytes(32).toString('base64url')`) are returned once on creation and never persisted; only SHA-256 `BYTEA` digests are stored in `fleet_portal_tokens.token_hash`.
- **`BigInt` Integer-Cent Math:** All spending cap, open AR, credit limit, and utilization basis-point math uses `BigInt` (`0` IEEE-754 dollar floats).
- **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy brand strings across all new or modified files.

---

## 2. Stage 2A: Database Migration `0020_fleet_portal_and_pm.sql`, Schema & Seed

**Target Files (`db-builder`):**
- `packages/db/migrations/0020_fleet_portal_and_pm.sql`
- `packages/db/src/schema.ts`
- `packages/db/src/seed.ts` (add `seedV120FleetDemo` ONLY; zero edits to `seedTwoShops`)
- `packages/db/src/client.test.ts` (assert new schema exports)

### 2.1 Exact Migration SQL (`packages/db/migrations/0020_fleet_portal_and_pm.sql`)

```sql
-- OpenMechanic V1.20 Migration: Commercial Fleet Portal, PM Schedules & Consolidated Billing
-- Reuses 0009 customers fleet columns (is_fleet, net_terms_days, credit_limit_cents, billing_email, account_code).
-- Strict tenant isolation (ENABLE + FORCE RLS), append-only PO authorizations, <15ms composite indexes.

-- ============================================================================
-- 0. Supporting Partial Index on Existing customers Fleet Flag (0009 Columns)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_customers_shop_fleet
  ON public.customers (shop_id, is_fleet, company_name)
  WHERE is_fleet = true OR customer_type = 'FLEET';

-- ============================================================================
-- 1. fleet_account_policies
-- ============================================================================
CREATE TABLE public.fleet_account_policies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  po_required BOOLEAN NOT NULL DEFAULT true,
  po_regex_pattern TEXT
    CHECK (po_regex_pattern IS NULL OR char_length(po_regex_pattern) <= 128),
  auto_approve_cap_cents BIGINT
    CHECK (auto_approve_cap_cents IS NULL OR auto_approve_cap_cents >= 0),
  require_dot_tracking BOOLEAN NOT NULL DEFAULT false,
  pm_due_soon_miles INTEGER NOT NULL DEFAULT 500
    CHECK (pm_due_soon_miles >= 0 AND pm_due_soon_miles <= 10000),
  pm_due_soon_days INTEGER NOT NULL DEFAULT 14
    CHECK (pm_due_soon_days >= 0 AND pm_due_soon_days <= 180),
  dot_expiring_window_days INTEGER NOT NULL DEFAULT 30
    CHECK (dot_expiring_window_days >= 1 AND dot_expiring_window_days <= 180),
  fleet_manager_name TEXT,
  fleet_manager_phone TEXT,
  fleet_manager_email TEXT,
  billing_cycle_day INTEGER NOT NULL DEFAULT 1
    CHECK (billing_cycle_day BETWEEN 1 AND 28),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_fleet_account_policies_shop_customer UNIQUE (shop_id, customer_id)
);

CREATE INDEX idx_fleet_account_policies_shop_updated
  ON public.fleet_account_policies (shop_id, updated_at DESC);

-- ============================================================================
-- 2. fleet_vehicle_pm_rules
-- ============================================================================
CREATE TABLE public.fleet_vehicle_pm_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  pm_tier TEXT NOT NULL
    CHECK (pm_tier IN ('PM_A', 'PM_B', 'PM_C', 'DOT_ANNUAL', 'CUSTOM')),
  title TEXT NOT NULL
    CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  canned_job_id UUID REFERENCES public.canned_jobs(id) ON DELETE SET NULL,
  interval_miles INTEGER
    CHECK (interval_miles IS NULL OR interval_miles > 0),
  interval_days INTEGER
    CHECK (interval_days IS NULL OR interval_days > 0),
  last_service_odometer INTEGER
    CHECK (last_service_odometer IS NULL OR last_service_odometer >= 0),
  last_service_date DATE,
  next_due_mileage INTEGER
    CHECK (next_due_mileage IS NULL OR next_due_mileage >= 0),
  next_due_date DATE,
  dot_inspection_tracked BOOLEAN NOT NULL DEFAULT false,
  dot_last_inspected_date DATE,
  dot_annual_due_date DATE,
  dot_inspector_name TEXT,
  dot_decal_number TEXT,
  last_service_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (interval_miles IS NOT NULL OR interval_days IS NOT NULL OR dot_inspection_tracked = true)
);

CREATE INDEX idx_fleet_vehicle_pm_rules_shop_cust_veh
  ON public.fleet_vehicle_pm_rules (shop_id, customer_id, vehicle_id, is_active);

CREATE INDEX idx_fleet_vehicle_pm_rules_shop_veh_due
  ON public.fleet_vehicle_pm_rules (
    shop_id,
    vehicle_id,
    next_due_date ASC NULLS LAST,
    next_due_mileage ASC NULLS LAST
  );

CREATE INDEX idx_fleet_vehicle_pm_rules_shop_dot
  ON public.fleet_vehicle_pm_rules (shop_id, customer_id, dot_annual_due_date ASC NULLS LAST)
  WHERE is_active = true AND dot_inspection_tracked = true;

-- ============================================================================
-- 3. fleet_portal_tokens
-- ============================================================================
CREATE TABLE public.fleet_portal_tokens (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  token_hash BYTEA NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT 'Fleet Manager Portal'
    CHECK (char_length(btrim(label)) BETWEEN 1 AND 120),
  recipient_name TEXT,
  recipient_email TEXT,
  can_approve_estimates BOOLEAN NOT NULL DEFAULT true,
  can_view_statements BOOLEAN NOT NULL DEFAULT true,
  can_view_dot_compliance BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revoked_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_fleet_portal_tokens_shop_cust_created
  ON public.fleet_portal_tokens (shop_id, customer_id, created_at DESC);

-- ============================================================================
-- 4. fleet_po_authorizations (Strictly Append-Only PO Authorization Ledger)
-- ============================================================================
CREATE TABLE public.fleet_po_authorizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE RESTRICT,
  ro_revision_id UUID NOT NULL REFERENCES public.ro_revisions(id) ON DELETE RESTRICT,
  authorization_event_id UUID REFERENCES public.authorization_events(id) ON DELETE RESTRICT,
  fleet_portal_token_id UUID REFERENCES public.fleet_portal_tokens(id) ON DELETE SET NULL,
  fleet_po_number TEXT
    CHECK (fleet_po_number IS NULL OR char_length(btrim(fleet_po_number)) BETWEEN 1 AND 80),
  authorizer_name TEXT NOT NULL
    CHECK (char_length(btrim(authorizer_name)) >= 1),
  authorizer_contact TEXT NOT NULL,
  authorized_total_cents BIGINT NOT NULL CHECK (authorized_total_cents >= 0),
  policy_cap_cents BIGINT,
  exceeded_auto_approve_cap BOOLEAN NOT NULL DEFAULT false,
  credit_limit_override BOOLEAN NOT NULL DEFAULT false,
  decision TEXT NOT NULL DEFAULT 'APPROVED'
    CHECK (decision IN ('APPROVED', 'DECLINED')),
  notes TEXT,
  ip_address TEXT,
  user_agent TEXT,
  authorized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (decision = 'APPROVED' AND authorization_event_id IS NOT NULL)
    OR decision = 'DECLINED'
  )
);

CREATE INDEX idx_fleet_po_auth_shop_cust_auth
  ON public.fleet_po_authorizations (shop_id, customer_id, authorized_at DESC);

CREATE INDEX idx_fleet_po_auth_shop_ro_auth
  ON public.fleet_po_authorizations (shop_id, ro_id, authorized_at DESC);

CREATE INDEX idx_fleet_po_auth_shop_rev
  ON public.fleet_po_authorizations (shop_id, ro_revision_id);

-- ============================================================================
-- 5. Extend idempotency_keys.scope CHECK (preserve all 10 existing + FLEET_PORTAL_AUTH)
-- ============================================================================
DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I;', c_name);
  END IF;
END
$$;

ALTER TABLE public.idempotency_keys
  ADD CONSTRAINT idempotency_keys_scope_check
  CHECK (scope IN (
    'PO_SUBMIT',
    'MARKETPLACE_ORDER',
    'PAYMENT',
    'PORTAL_AUTH',
    'BATCH_PAYMENT',
    'CAMPAIGN_SEND',
    'PROMO_REDEEM',
    'WHOLESALER_CART_IMPORT',
    'QBO_SYNC',
    'TERMINAL_COLLECT',
    'FLEET_PORTAL_AUTH'
  ));

-- ============================================================================
-- 6. Strict Tenant RLS, Role Grants & Append-Only Trigger
-- ============================================================================
ALTER TABLE public.fleet_account_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_account_policies FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fleet_vehicle_pm_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_vehicle_pm_rules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fleet_portal_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_portal_tokens FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fleet_po_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fleet_po_authorizations FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.fleet_account_policies
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.fleet_vehicle_pm_rules
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.fleet_portal_tokens
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.fleet_po_authorizations
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON
  public.fleet_account_policies,
  public.fleet_vehicle_pm_rules,
  public.fleet_portal_tokens,
  public.fleet_po_authorizations
FROM PUBLIC;

REVOKE ALL ON
  public.fleet_account_policies,
  public.fleet_vehicle_pm_rules,
  public.fleet_portal_tokens,
  public.fleet_po_authorizations
FROM om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.fleet_account_policies,
  public.fleet_vehicle_pm_rules
TO om_app;

GRANT SELECT, INSERT, UPDATE ON public.fleet_portal_tokens TO om_app;
REVOKE DELETE ON public.fleet_portal_tokens FROM om_app;

GRANT SELECT, INSERT ON public.fleet_po_authorizations TO om_app;
REVOKE UPDATE, DELETE ON public.fleet_po_authorizations FROM om_app;

CREATE TRIGGER trg_fleet_po_authorizations_append_only
  BEFORE UPDATE OR DELETE ON public.fleet_po_authorizations
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ============================================================================
-- 7. SECURITY DEFINER Fleet Portal Token Resolver
-- ============================================================================
CREATE OR REPLACE FUNCTION public.resolve_fleet_portal_token(p_token_hash bytea)
RETURNS TABLE (
  token_id uuid,
  shop_id uuid,
  customer_id uuid,
  can_approve_estimates boolean,
  can_view_statements boolean,
  can_view_dot_compliance boolean,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    fpt.id AS token_id,
    fpt.shop_id,
    fpt.customer_id,
    fpt.can_approve_estimates,
    fpt.can_view_statements,
    fpt.can_view_dot_compliance,
    fpt.expires_at
  FROM public.fleet_portal_tokens fpt
  JOIN public.customers c
    ON c.id = fpt.customer_id
   AND c.shop_id = fpt.shop_id
  WHERE fpt.token_hash = p_token_hash
    AND fpt.revoked_at IS NULL
    AND fpt.expires_at > pg_catalog.now()
    AND (c.is_fleet = true OR c.customer_type = 'FLEET')
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_fleet_portal_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_fleet_portal_token(bytea) TO om_portal, om_app;
```

### 2.2 Drizzle Schema Updates (`packages/db/src/schema.ts`)

Append section `27. V1.20 Commercial Fleet Portal, PM Schedules & Consolidated Billing` to [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts) exporting:
- `fleetAccountPolicies = pgTable('fleet_account_policies', { ... })` (`autoApproveCapCents: bigint('auto_approve_cap_cents', { mode: 'bigint' })`, `poRequired`, `poRegexPattern`, `requireDotTracking`, `pmDueSoonMiles`, `pmDueSoonDays`, `dotExpiringWindowDays`, `fleetManagerName`, `fleetManagerPhone`, `fleetManagerEmail`, `billingCycleDay`, `notes`, `createdAt`, `updatedAt`).
- `fleetVehiclePmRules = pgTable('fleet_vehicle_pm_rules', { ... })` (`pmTier`, `title`, `cannedJobId`, `intervalMiles`, `intervalDays`, `lastServiceOdometer`, `lastServiceDate: date('last_service_date')`, `nextDueMileage`, `nextDueDate: date('next_due_date')`, `dotInspectionTracked`, `dotLastInspectedDate: date('dot_last_inspected_date')`, `dotAnnualDueDate: date('dot_annual_due_date')`, `dotInspectorName`, `dotDecalNumber`, `lastServiceRoId`, `isActive`, `notes`, `createdAt`, `updatedAt`).
- `fleetPortalTokens = pgTable('fleet_portal_tokens', { ... })` (`tokenHash: bytea('token_hash')`, `label`, `recipientName`, `recipientEmail`, `canApproveEstimates`, `canViewStatements`, `canViewDotCompliance`, `createdByUserId`, `expiresAt`, `revokedAt`, `revokedByUserId`, `lastViewedAt`, `createdAt`).
- `fleetPoAuthorizations = pgTable('fleet_po_authorizations', { ... })` (`roId`, `roRevisionId`, `authorizationEventId`, `fleetPortalTokenId`, `fleetPoNumber`, `authorizerName`, `authorizerContact`, `authorizedTotalCents: bigint(..., { mode: 'bigint' })`, `policyCapCents: bigint(..., { mode: 'bigint' })`, `exceededAutoApproveCap`, `creditLimitOverride`, `decision`, `notes`, `ipAddress`, `userAgent`, `authorizedAt`).

Update [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts) to verify `fleetAccountPolicies`, `fleetVehiclePmRules`, `fleetPortalTokens`, and `fleetPoAuthorizations` table exports and names.

### 2.3 Post-Seed Isolation: `seedV120FleetDemo()` (`packages/db/src/seed.ts`)

**Hard Invariant:** `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts#L52) MUST NOT be modified in any way.

Add `seedV120FleetDemo(poolOrClient: Pool | PoolClient, seed: SeedResult): Promise<SeedV120FleetDemoResult>` following the exact pattern of `seedV113DemoExtras` / `seedV114DemoExtras`:
1. Looks up Shop A's fleet customer (`company_name = 'North Bay Fleet & Contracting'` or `account_code = 'NBF-001'`). **If absent** (for example when called directly after `seedTwoShops()` in isolation without full demo extras), idempotently inserts `North Bay Fleet & Contracting` (`Travis Holden`, `is_fleet = true`, `net_terms_days = 30`, `credit_limit_cents = 1500000`, `billing_email = 'ap@northbayfleet.example'`, `account_code = 'NBF-001'`) and its `2022 Chevrolet Silverado 2500HD` (`1GC4YNEY9NF128490`, plate `8NBF250`, `48,620 mi`).
2. Idempotently inserts/preserves `fleet_account_policies` (`ON CONFLICT (shop_id, customer_id) DO NOTHING`) with:
   - `po_required = true`, `po_regex_pattern = '^NBF-PO-[0-9]{4}-[0-9]{2,}$'`, `auto_approve_cap_cents = 150000` (`$1,500.00`), `require_dot_tracking = true`, `pm_due_soon_miles = 500`, `pm_due_soon_days = 14`, `dot_expiring_window_days = 30`, `fleet_manager_name = 'Travis Holden'`, `fleet_manager_phone = '+14155550250'`, `fleet_manager_email = 'ap@northbayfleet.example'`.
3. Idempotently ensures a second commercial unit exists for `North Bay Fleet & Contracting` (checked by `(shop_id, vin = '1FDRU8PG9PKA44120')`): `2023 Ford Transit 350 HD Box Van`, plate `9NBF350` (`CA`), `odometer_last = 62480`.
4. Idempotently inserts 4 `fleet_vehicle_pm_rules` rows (guarded by `(shop_id, vehicle_id, pm_tier, title)` lookup if absent) demonstrating every status:
   - Silverado `PM_A` (`Oil & Fuel Filter Service`, interval `5000 mi` / `180 days`, `next_due_mileage = 48500` vs `48620` -> **`OVERDUE`**).
   - Silverado `DOT_ANNUAL` (`FMCSA 49 CFR 396.17 Annual DOT Inspection`, `dot_inspection_tracked = true`, `dot_annual_due_date = current_date + 18` -> **`EXPIRING_30D`**).
   - Transit `PM_B` (`Intermediate Chassis, Tires & Brake Inspection`, interval `10000 mi` / `180 days`, `next_due_mileage = 62800` vs `62480` -> **`DUE_SOON`**).
   - Transit `DOT_ANNUAL` (`FMCSA Annual DOT Inspection`, `dot_inspection_tracked = true`, `dot_annual_due_date = current_date + 210` -> **`COMPLIANT`**).
5. Idempotently creates 1 `AWAITING_AUTH` repair order (`ro_number = 1102`, if no `AWAITING_AUTH` RO exists for `North Bay Fleet & Contracting`) on the `2023 Ford Transit 350 HD` with a `SENT` `ro_revisions` estimate (`$1,185.00` total, within the `$1,500.00` auto-approve cap, zero `unit_cost_cents` exposed on portal) so `/fleet/[token]` has a live estimate ready for PO authorization immediately on launch.
6. Idempotently ensures a deterministic demo `fleet_portal_tokens` entry (`token = 'v120-north-bay-fleet-demo-token'`, `token_hash = sha256(token)`) for local dev/showcase convenience (never blocking fresh token creation via `/v1/fleet/accounts/:customerId/portal-tokens`).

---

## 3. Stage 2A: Contracts (`packages/contracts`) & `BigInt` Finance (`packages/finance`)

**Target Files (`contracts-builder` & `finance-builder`):**
- `packages/contracts/src/enums.ts` (append `'FLEET_PORTAL_AUTH'` to `IdempotencyScopeValues`)
- `packages/contracts/src/v120.ts`
- `packages/contracts/src/index.ts` (export `./v120.js`)
- `packages/contracts/tests/v120.test.ts`
- `packages/finance/src/fleet.ts`
- `packages/finance/src/index.ts` (export `./fleet.js`)
- `packages/finance/tests/fleet.test.ts`

### 3.1 `packages/contracts/src/v120.ts` — Strict Schemas & `toFleetPortalSnapshotDTO()`

#### Enums & Constants
- `FleetPmTierValues = ['PM_A', 'PM_B', 'PM_C', 'DOT_ANNUAL', 'CUSTOM'] as const`
- `FleetPmStatusValues = ['OVERDUE', 'DUE_SOON', 'OK'] as const`
- `FleetDotStatusValues = ['EXPIRED', 'EXPIRING_30D', 'COMPLIANT', 'NOT_TRACKED'] as const`
- `FleetPoDecisionValues = ['APPROVED', 'DECLINED'] as const`
- `MAX_FLEET_PO_LEN = 80`, `MAX_FLEET_PO_REGEX_LEN = 128`, `MAX_FLEET_PORTAL_LABEL_LEN = 120`.

#### Staff Request / Response Schemas (`.strict()`)
- `FleetPolicyUpsertBodySchema`:
  - `po_required: z.boolean()`
  - `po_regex_pattern: z.string().trim().max(128).nullable().optional()`
  - `auto_approve_cap_cents: z.number().int().nonnegative().nullable().optional()`
  - `require_dot_tracking: z.boolean().optional()`
  - `pm_due_soon_miles: z.number().int().min(0).max(10000).optional()`
  - `pm_due_soon_days: z.number().int().min(0).max(180).optional()`
  - `dot_expiring_window_days: z.number().int().min(1).max(180).optional()`
  - `fleet_manager_name: z.string().trim().max(120).nullable().optional()`
  - `fleet_manager_phone: z.string().trim().max(40).nullable().optional()`
  - `fleet_manager_email: z.string().trim().email().nullable().optional()` (or empty string normalized to `null`)
  - `billing_cycle_day: z.number().int().min(1).max(28).optional()`
  - `notes: z.string().trim().max(1000).nullable().optional()`
  - Optional customer AR updates (written directly to existing `0009` `customers` columns): `net_terms_days?: number`, `credit_limit_cents?: number | null`, `billing_email?: string | null`, `account_code?: string | null`.
- `CreateFleetPmRuleBodySchema` (`.strict()` + `.refine` requiring `interval_miles != null || interval_days != null || dot_inspection_tracked === true`):
  - `pm_tier`, `title`, `canned_job_id?`, `interval_miles?`, `interval_days?`, `last_service_odometer?`, `last_service_date?` (`/^\d{4}-\d{2}-\d{2}$/`), `next_due_mileage?`, `next_due_date?`, `dot_inspection_tracked?`, `dot_last_inspected_date?`, `dot_annual_due_date?`, `dot_inspector_name?`, `dot_decal_number?`, `notes?`.
- `UpdateFleetPmRuleBodySchema` (`.strict()`, partial fields + `is_active?: boolean`).
- `MarkFleetPmServicedBodySchema` (`.strict()`):
  - `service_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)`
  - `service_odometer: z.number().int().nonnegative().nullable().optional()`
  - `ro_id: z.string().uuid().nullable().optional()`
  - `dot_inspector_name: z.string().trim().max(120).nullable().optional()`
  - `dot_decal_number: z.string().trim().max(64).nullable().optional()`
  - `notes: z.string().trim().max(500).nullable().optional()`
- `CreateFleetPortalTokenBodySchema` (`.strict()`):
  - `label: z.string().trim().min(1).max(120).optional().default('Fleet Manager Portal')`
  - `recipient_name: z.string().trim().max(120).nullable().optional()`
  - `recipient_email: z.string().trim().max(160).nullable().optional()`
  - `can_approve_estimates: z.boolean().optional().default(true)`
  - `can_view_statements: z.boolean().optional().default(true)`
  - `can_view_dot_compliance: z.boolean().optional().default(true)`
  - `expires_in_days: z.number().int().min(1).max(365).optional().default(30)`
- `FleetPortalApprovalBodySchema` (`.strict()`):
  - `ro_id: z.string().uuid()`
  - `ro_revision_id: z.string().uuid()`
  - `decision: FleetPoDecisionSchema` (`'APPROVED' | 'DECLINED'`)
  - `fleet_po_number: z.string().trim().max(80).nullable().optional()`
  - `authorizer_name: z.string().trim().min(1).max(120)`
  - `authorizer_contact: z.string().trim().min(1).max(160)`
  - `old_parts_return_ack: z.union([z.boolean(), OldPartsReturnPrefSchema]).optional().default(false)`
  - `old_parts_return_pref: OldPartsReturnPrefSchema.optional()`
  - `authorized_job_ids: z.array(z.string().uuid()).optional()`
  - `declined_job_ids: z.array(z.string().uuid()).optional()`
  - `confirm_over_cap: z.boolean().optional().default(false)`
  - `notes: z.string().trim().max(500).nullable().optional()`
  - `idempotency_key: z.string().trim().min(1).max(160).optional()`

#### Strict Customer/Fleet-Facing Snapshot DTO & Pure Redactor (`FleetPortalSnapshotDTOSchema` + `toFleetPortalSnapshotDTO`)
- Every nested object inside `FleetPortalSnapshotDTOSchema` uses `.strict()` so Zod immediately rejects any unexpected/leaked field (`unit_cost_cents`, `core_cost_cents`, `gp_percent`, `margin_bps`, `vendor_id`, `flagged_hours`, `tech_note`, `token_hash`, `encrypted_credentials_jsonb`, `shop_id`, `password_hash`):
  - `FleetPortalLineItemDTOSchema`: `{ id, line_type, part_condition, description, sku, brand, qty, billed_hours, unit_price_cents, core_price_cents, discount_cents, line_subtotal_cents, is_taxable, sort_order }` (exact parity with `PortalApprovalDTO` customer line items).
  - `FleetPortalJobDTOSchema`: `{ id, option_group_id, option_tier, title, customer_description, approval_status, sort_order, line_items: FleetPortalLineItemDTOSchema[] }`.
  - `FleetPortalPendingApprovalDTOSchema`: `{ ro_id, ro_number, ro_revision_id, revision_number, revision_type, status, vehicle_id, vehicle_label, vin, license_plate, odometer_in, customer_concern, fleet_po_number, promised_at, parts_subtotal_cents, labor_subtotal_cents, sublet_subtotal_cents, fees_subtotal_cents, cores_subtotal_cents, discount_cents, tax_cents, grand_total_cents, within_auto_approve_cap, over_cap_cents, exceeds_credit_limit, created_at, jobs }`.
  - `FleetPortalPmRuleDTOSchema`: `{ id, pm_tier, title, interval_miles, interval_days, last_service_odometer, last_service_date, next_due_mileage, next_due_date, pm_status, miles_remaining, days_remaining, dot_inspection_tracked, dot_last_inspected_date, dot_annual_due_date, dot_status, dot_days_remaining, dot_inspector_name, dot_decal_number }`.
  - `FleetPortalVehicleDTOSchema`: `{ id, year, make, model, trim, vin, license_plate, plate_state, odometer_last, odometer_unit, worst_pm_status, dot_status, dot_annual_due_date, pm_rules }`.
  - `FleetPortalStatementDTOSchema`: `{ total_ar_cents, open_invoice_count, credit_limit_cents, available_credit_cents, net_terms_days, aging: { current_cents, days_1_30_cents, days_31_60_cents, days_61_90_cents, days_90_plus_cents }, open_invoices: [...], recent_payments: [...] }` (nullable when `can_view_statements === false`).
  - `FleetPortalPoAuthHistoryDTOSchema`: `{ id, ro_id, ro_number, fleet_po_number, authorizer_name, authorized_total_cents, decision, exceeded_auto_approve_cap, authorized_at }`.
- **`toFleetPortalSnapshotDTO(raw: RawFleetPortalSource): FleetPortalSnapshotDTO`:**
  - Pure function (zero DB/Node dependencies) constructing the exact allowlisted object shape and returning `FleetPortalSnapshotDTOSchema.parse(projected)`.
  - If `raw.permissions.can_view_statements === false`, forces `statement: null`.
  - If `raw.permissions.can_view_dot_compliance === false`, strips/omits `dot_last_inspected_date`, `dot_annual_due_date`, `dot_inspector_name`, `dot_decal_number` (setting `dot_status: 'NOT_TRACKED'` / `null` dates) and clears `dot_expired_count` / `dot_expiring_30d_count` to `0`.

### 3.2 `packages/finance/src/fleet.ts` — Pure `BigInt` Fleet Finance & PM Rules

All functions are pure, deterministic, and perform all monetary comparisons/calculations in `BigInt`:

1. **`evaluateFleetSpendingCap(input)`:**
   ```ts
   export interface EvaluateFleetSpendingCapInput {
     roTotalCents: bigint;
     autoApproveCapCents: bigint | null;
     poRequired: boolean;
     fleetPoNumber: string | null | undefined;
     poRegexPattern: string | null | undefined;
     openArCents: bigint;
     creditLimitCents: bigint | null;
   }
   ```
   - Normalizes `trimmedPo = fleetPoNumber?.trim() || null`.
   - Checks `poPresent = Boolean(trimmedPo)`.
   - Validates `poPatternValid`: if `poRequired && poPresent && poRegexPattern`, compiles `new RegExp(poRegexPattern)` inside `try/catch` (returning `false` if invalid or mismatched; enforces non-empty safe pattern <= 128 chars).
   - Computes:
     - `exceedsSpendingCap = autoApproveCapCents !== null && roTotalCents > autoApproveCapCents`
     - `overCapCents = exceedsSpendingCap && autoApproveCapCents !== null ? roTotalCents - autoApproveCapCents : 0n`
     - `projectedArCents = openArCents + roTotalCents`
     - `hasCreditLimit = creditLimitCents !== null && creditLimitCents > 0n`
     - `exceedsCreditLimit = hasCreditLimit && projectedArCents > creditLimitCents!`
     - `remainingCreditCents = hasCreditLimit ? (creditLimitCents! > openArCents ? creditLimitCents! - openArCents : 0n) : null`
     - `autoApproveEligible = (!poRequired || (poPresent && poPatternValid)) && !exceedsSpendingCap && !exceedsCreditLimit`

2. **`evaluatePmRuleStatus(input)`:**
   - Inputs: `currentOdometer: number | null`, `nextDueMileage: number | null`, `nextDueDate: string | Date | null`, `asOfDate: string | Date`, `dueSoonMiles = 500`, `dueSoonDays = 14`.
   - Normalizes dates to UTC midnight integer epoch days (`Math.floor(Date.UTC(y, m, d) / 86_400_000)`) so DST/timezone offsets never create off-by-one errors.
   - `milesRemaining = currentOdometer !== null && nextDueMileage !== null ? nextDueMileage - currentOdometer : null`
   - `daysRemaining = nextDueDate !== null ? dueEpochDay - asOfEpochDay : null`
   - Status:
     - `'OVERDUE'` if `(milesRemaining !== null && milesRemaining <= 0)` OR `(daysRemaining !== null && daysRemaining <= 0)` (i.e., `currentOdometer >= nextDueMileage` or `asOfDate >= nextDueDate`).
     - `'DUE_SOON'` if not overdue AND (`(milesRemaining !== null && milesRemaining <= dueSoonMiles)` OR `(daysRemaining !== null && daysRemaining <= dueSoonDays)`).
     - `'OK'` otherwise.

3. **`computeNextPmTargets(input)`:**
   - Inputs: `lastServiceOdometer: number | null`, `lastServiceDate: string | Date`, `intervalMiles: number | null`, `intervalDays: number | null`.
   - Computes `nextDueMileage = lastServiceOdometer !== null && intervalMiles !== null ? lastServiceOdometer + intervalMiles : null`.
   - Computes `nextDueDate = intervalDays !== null ? addUtcDaysIso(lastServiceDate, intervalDays) : null` (`YYYY-MM-DD`).

4. **`evaluateDotComplianceStatus(input)`:**
   - Inputs: `dotInspectionTracked: boolean`, `dotAnnualDueDate: string | Date | null`, `asOfDate: string | Date`, `expiringWindowDays = 30`.
   - Returns `'NOT_TRACKED'` if `!dotInspectionTracked || !dotAnnualDueDate`.
   - `daysRemaining = dueEpochDay - asOfEpochDay`.
   - Returns `'EXPIRED'` if `daysRemaining < 0`, `'EXPIRING_30D'` if `daysRemaining <= expiringWindowDays`, else `'COMPLIANT'`.

5. **`computeFleetCreditUtilization(input)`:**
   - Inputs: `openArCents: bigint`, `creditLimitCents: bigint | null`.
   - Uses `BigInt` half-up rounding for `utilizationBps`:
     - If `creditLimitCents === null || creditLimitCents <= 0n`: `utilizationBps = 0`, `availableCreditCents = null`, `isOverLimit = false`, `isNearLimit = false`.
     - Else: `utilizationBps = Number((openArCents * 10000n + creditLimitCents / 2n) / creditLimitCents)`, `availableCreditCents = creditLimitCents > openArCents ? creditLimitCents - openArCents : 0n`, `isOverLimit = openArCents > creditLimitCents`, `isNearLimit = utilizationBps >= 8000`.

---

## 4. Stage 2B: Backend API (`apps/api/src/routes/fleet-portal.ts`)

**Target Files (`api-builder`):**
- `apps/api/src/events.ts` (add `'fleet.policy_updated'`, `'fleet.pm_updated'`, `'fleet.po_authorized'` to `DomainEventType`)
- `apps/api/src/routes/fleet-portal.ts` (`registerFleetPortalRoutes(app, ctx)`)
- `apps/api/src/routes/invoices-exports.ts` (ensure `ar_due_date` coalesces `NULLIF(cust.net_terms_days, 0)` with `cust.payment_terms_days` at line 258 so fleet accounts using `0009`'s `net_terms_days` receive accurate Net-30 due dates on finalized invoices)
- `apps/api/src/server.ts` (import & call `registerFleetPortalRoutes(app, ctx)`)
- `apps/api/tests/v120.test.ts`

### 4.1 Staff Fleet Endpoints (`/v1/fleet/*`)

All staff endpoints require `requireAuth(request, ctx.config)` and execute inside `runTenantTx(ctx, session.shopId, session.userId, ...)`:

| Method & Path | Allowed Roles (`TECH` Policy) | Behavior & Responses |
| :--- | :--- | :--- |
| `GET /v1/fleet/accounts` | All authenticated staff (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`, `TECH`) | Lists customers where `is_fleet = true OR customer_type = 'FLEET'`, joined with `fleet_account_policies`, `vehicles` + `fleet_vehicle_pm_rules`, open RO counts, open AR totals, credit utilization (`computeFleetCreditUtilization`), active portal token count, and computed `overdue_pm_count` / `due_soon_pm_count` / `dot_expired_count` / `dot_expiring_30d_count`. |
| `GET /v1/fleet/accounts/:customerId` | All authenticated staff | `404 CUSTOMER_NOT_FOUND` if missing or not a fleet account. Returns `{ customer, policy, vehicles (with PM rules & computed statuses), pending_approvals, open_ros, statement_summary, portal_tokens (masked metadata only, no token_hash), po_authorizations }`. |
| `PUT /v1/fleet/accounts/:customerId/policy` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` (**`TECH` & `PARTS_MANAGER` -> `403 FORBIDDEN`**) | Validates `FleetPolicyUpsertBodySchema`. If `po_regex_pattern` provided, verifies valid `RegExp` (`400 INVALID_PO_REGEX` on syntax error). Upserts `fleet_account_policies` (`ON CONFLICT (shop_id, customer_id) DO UPDATE`) and optionally updates existing `0009` `customers` columns (`net_terms_days`, `credit_limit_cents`, `billing_email`, `account_code`, `is_fleet = true`). Appends `audit_logs` (`UPSERT_FLEET_POLICY`), publishes `fleet.policy_updated`. |
| `POST /v1/fleet/vehicles/:vehicleId/pm-rules` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` (**`TECH`, `PARTS_MANAGER`, `BOOKKEEPER` -> `403 FORBIDDEN`**) | Verifies vehicle belongs to fleet customer (`404 VEHICLE_NOT_FOUND`). Computes initial `next_due_mileage` / `next_due_date` via `computeNextPmTargets` when not explicitly overridden. If `dot_inspection_tracked` and `dot_last_inspected_date` set without `dot_annual_due_date`, computes `+365` days. Inserts `fleet_vehicle_pm_rules`, appends `audit_logs` (`CREATE_FLEET_PM_RULE`), publishes `fleet.pm_updated`, returns `201`. |
| `PATCH /v1/fleet/pm-rules/:ruleId` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` (**`TECH` -> `403 FORBIDDEN`**) | Updates PM rule intervals, due targets, DOT fields, or `is_active`. Appends `audit_logs`, publishes `fleet.pm_updated`. |
| `POST /v1/fleet/pm-rules/:ruleId/mark-serviced` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` (**`TECH` -> `403 FORBIDDEN`**) | Validates `MarkFleetPmServicedBodySchema`. Locks rule + vehicle (`FOR UPDATE`), computes next cycle via `computeNextPmTargets`, sets `last_service_odometer`, `last_service_date`, `last_service_ro_id`, updates `dot_last_inspected_date` + `dot_annual_due_date` (`+365` days) when `dot_inspection_tracked`, updates `vehicles.odometer_last = GREATEST(COALESCE(odometer_last, 0), service_odometer)` if higher, appends `audit_logs` (`MARK_FLEET_PM_SERVICED`), publishes `fleet.pm_updated`. |
| `POST /v1/fleet/accounts/:customerId/portal-tokens` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` (**`TECH`, `PARTS_MANAGER` -> `403 FORBIDDEN`**) | Generates 256-bit `randomBytes(32).toString('base64url')`, computes `sha256` `BYTEA`, inserts `fleet_portal_tokens`, appends `audit_logs` (`CREATE_FLEET_PORTAL_TOKEN`), returns `201` with `{ token_record, raw_token, portal_path: '/fleet/' + rawToken, portal_url }`. |
| `POST /v1/fleet/accounts/:customerId/portal-tokens/:tokenId/revoke` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` (**`TECH`, `PARTS_MANAGER` -> `403 FORBIDDEN`**) | Sets `revoked_at = now(), revoked_by_user_id = session.userId` where `revoked_at IS NULL`. Appends `audit_logs` (`REVOKE_FLEET_PORTAL_TOKEN`). |
| `GET /v1/fleet/accounts/:customerId/statement` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` (**`TECH` -> `403 FORBIDDEN`**) | Query `?format=json\|csv`. Returns consolidated statement (aging buckets, open invoices with `fleet_po_number` + vehicle label/VIN, credit utilization, recent payments). When `format=csv`, responds `text/csv; charset=utf-8` using `serializeCsvRfc4180` (`apps/api/src/lib/csv.ts`) to neutralize CSV formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`). |
| `GET /v1/fleet/accounts/:customerId/dot-compliance` | All authenticated staff | Returns per-vehicle FMCSA 49 CFR 396.17 compliance summary (`EXPIRED`, `EXPIRING_30D`, `COMPLIANT`, `NOT_TRACKED`) and account totals. |

### 4.2 Unauthenticated Fleet Manager Portal Endpoints (`/v1/public/fleet/:token*`)

Every endpoint calls `resolveFleetPortalToken(ctx, token)`:
```ts
const tokenHash = createHash('sha256').update(rawToken).digest();
const res = await ctx.portalPool.query<{
  token_id: string;
  shop_id: string;
  customer_id: string;
  can_approve_estimates: boolean;
  can_view_statements: boolean;
  can_view_dot_compliance: boolean;
  expires_at: string;
}>('SELECT * FROM public.resolve_fleet_portal_token($1)', [tokenHash]);
```
If no row is returned -> throws `404 FLEET_PORTAL_TOKEN_INVALID`. Then executes inside `runTenantTx(ctx, resolved.shop_id, 'portal_guest', ...)`:

1. **`GET /v1/public/fleet/:token`:**
   - Updates `fleet_portal_tokens.last_viewed_at = now()` where `id = $1`.
   - Loads shop, customer (scoped strictly to `resolved.customer_id`), `fleet_account_policies`, vehicles + active `fleet_vehicle_pm_rules`, pending `SENT` `ro_revisions` for this `customer_id` (with `jobs` and `line_items`), open `invoices` + `payments` (only when `resolved.can_view_statements`), and `fleet_po_authorizations`.
   - Computes `pm_status`, `dot_status`, `within_auto_approve_cap`, `over_cap_cents`, `exceeds_credit_limit`, `aging`, and `credit_utilization` via `@openmechanic/finance`.
   - Passes the entire raw object through **`toFleetPortalSnapshotDTO(...)`** (`.strict()` parse) before `reply.send(dto)`.
2. **`POST /v1/public/fleet/:token/approvals`:**
   - Checks `resolved.can_approve_estimates` (`403 PORTAL_PERMISSION_DENIED` if false).
   - Validates `FleetPortalApprovalBodySchema`.
   - Resolves `idempotencyKey` from `Idempotency-Key` header or `body.idempotency_key` (or deterministic fallback `fleet_auth:${resolved.token_id}:${body.ro_revision_id}`), hashes request payload (`sha256Json`), and checks `idempotency_keys` (`scope = 'FLEET_PORTAL_AUTH'`). On conflict with differing `request_hash` -> `409 IDEMPOTENCY_KEY_REUSED`; on match -> returns replayed `200` payload (`idempotent_replay: true`).
   - Locks `repair_orders` (`FOR UPDATE`) and verifies `ro.customer_id === resolved.customer_id` (`404 RO_NOT_FOUND` on cross-customer access!). Locks `ro_revisions` (`FOR UPDATE`) and verifies `rev.ro_id === ro.id`.
   - If `rev.status === 'AUTHORIZED'` and `ro.active_authorized_revision_id === rev.id`, returns idempotent replay payload if matching.
   - Enforces **`assertTransitionRoRevision(rev.status, body.decision === 'APPROVED' ? 'AUTHORIZED' : 'DECLINED')`**.
   - On `'APPROVED'`:
     - Recomputes exact authorized totals via `computeRoFinancialSummary` (`BigInt` cents) accounting for any `declined_job_ids` / `authorized_job_ids`.
     - Calls **`evaluateFleetSpendingCap`** (`@openmechanic/finance`):
       - If `policy.po_required` and `!poPresent` -> `422 FLEET_PO_REQUIRED`.
       - If `poPresent && !poPatternValid` -> `422 INVALID_FLEET_PO_FORMAT`.
       - If `exceedsSpendingCap && !body.confirm_over_cap` -> `422 FLEET_CAP_EXCEEDED` (returning `{ cap_cents, ro_total_cents, over_cap_cents }`).
       - If `exceedsCreditLimit && !body.confirm_over_cap` -> `422 FLEET_CREDIT_LIMIT_EXCEEDED` (returning `{ credit_limit_cents, open_ar_cents, ro_total_cents, projected_ar_cents }`).
     - Supersedes any older `AUTHORIZED` revision (`assertTransitionRoRevision('AUTHORIZED', 'SUPERSEDED')`).
     - Updates `jobs.approval_status`, `line_items.is_locked_by_auth = true`, reconciles inventory reservations via `reconcileRoPartStock(...)` (same pattern as [portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts#L361-L395)).
     - Inserts BAR-compliant `authorization_events` with `channel = 'FLEET_PO'`, `authorizer_name`, `authorizer_contact`, `signature_svg_or_s3_key: 'FLEET_PO:' + trimmedPo`, `old_parts_return_ack`, `delta_cents`, `authorized_total_cents`, `recorded_by_user_id: null`.
     - Inserts append-only `fleet_po_authorizations` referencing `authorization_event_id`, `fleet_portal_token_id`, `fleet_po_number`, `policy_cap_cents`, `exceeded_auto_approve_cap`, `credit_limit_override`, `decision: 'APPROVED'`.
     - Updates `repair_orders` (`fleet_po_number`, `active_authorized_revision_id`, `promised_ceiling_cents`, `lane_status` via `assertTransitionRepairOrder` -> `'WAITING_PARTS'` if open POs exist else `'IN_BAY'`, `locked_financial_version + 1`).
   - On `'DECLINED'`:
     - Marks jobs `'DECLINED'`, releases any reserved stock via `reconcileRoPartStock`, updates `ro_revisions.status = 'DECLINED'`, inserts `fleet_po_authorizations` (`decision = 'DECLINED'`, `authorization_event_id = NULL`).
   - Records `idempotency_keys` (`scope = 'FLEET_PORTAL_AUTH'`), appends `audit_logs`, publishes SSE (`portal.customer_authorized`, `fleet.po_authorized`, `ro.lane_changed`), returns `200`.
3. **`GET /v1/public/fleet/:token/statement.csv`:**
   - Checks `resolved.can_view_statements` (`403` if false).
   - Streams sanitized consolidated fleet AR statement CSV (`serializeCsvRfc4180`) with headers `['Invoice #', 'RO #', 'PO #', 'Vehicle', 'VIN', 'Plate', 'Finalized Date', 'Due Date', 'Days Past Due', 'Status', 'Invoice Total ($)', 'Paid ($)', 'Balance Due ($)']` (zero cost/margin/internal columns).
4. **`GET /v1/public/fleet/:token/dot-compliance`:**
   - Checks `resolved.can_view_dot_compliance` (`403` if false).
   - Returns `{ shop, fleet_account, generated_at, summary, vehicles }` for printable FMCSA 49 CFR 396.17 compliance report.

---

## 5. Stage 2B: Web Counter Hub & Fleet Manager Portal (`apps/web` — `Z65`)

**Target Files (`counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `fleetApi`, `publicFleetApi`, and V1.20 TypeScript interfaces)
- `apps/web/src/components/counter/CounterShell.tsx` (add `/counter/fleet` `"Fleet Accounts"` link with `testId: 'nav-fleet'` in `dailyDeskLinks` and header title `'Commercial Fleet Hub'`)
- `apps/web/src/app/(counter)/counter/customers/page.tsx` (add `"Manage in Fleet Hub →"` link `data-testid="customer-open-fleet-hub"` for fleet customers)
- `apps/web/src/app/(counter)/counter/customers/[id]/statement/page.tsx` (add `"Back to Fleet Hub"` cross-link)
- `apps/web/src/app/(counter)/counter/fleet/page.tsx` (Staff Commercial Fleet Hub)
- `apps/web/src/components/counter/fleet/FleetHubClient.tsx` (modular fleet hub tabs: Vehicles & PM/DOT, Pending PO Approvals, Consolidated Billing & CSV, Policy & Portal Links)
- `apps/web/src/app/(fleet-portal)/layout.tsx` (dedicated responsive Daylight/Under-Lift shell up to `max-w-5xl` so `/approve/[token]`'s `max-w-2xl` stays untouched)
- `apps/web/src/app/(fleet-portal)/fleet/[token]/page.tsx` (SSR-assisted + client fallback `/fleet/[token]` page)
- `apps/web/src/components/portal/FleetManagerPortalClient.tsx` (Daylight & Under-Lift Fleet Manager Portal UI)

### 5.1 Staff Commercial Fleet Hub (`/counter/fleet`, `data-testid="z65-fleet-hub"`)
- **Responsive Shell:** Built inside `CounterShell`, tested at `1440px`, `720px`, and `344px` (`0px` overflow) in `daylight` and `underlift` themes.
- **Account Switcher & KPI Strip:** Lists all fleet accounts with account code (`NBF-001`), Net Terms (`Net 30`), Credit Utilization bar (`$1,002.15 / $15,000.00`), Pending PO count, Overdue/Due Soon PM count, and DOT Alert count.
- **4 Workspace Tabs:**
  1. **`Vehicles & PM / DOT` (`data-testid="fleet-tab-pm"`):** Per-unit cards/table with VIN (`mono-code`), plate, current odometer, PM rules (`PM_A`, `PM_B`, `PM_C`, `DOT_ANNUAL`) with color-coded + icon + text WCAG 2.2 badges (`OVERDUE`, `DUE_SOON`, `OK`, `EXPIRED`, `EXPIRING_30D`, `COMPLIANT`), **+ Add PM / DOT Rule** form/modal (`data-testid="fleet-add-pm-btn"`), and **Mark Serviced** action (`data-testid="fleet-mark-serviced-${rule.id}"`).
  2. **`Pending Approvals & PO Log` (`data-testid="fleet-tab-approvals"`):** Pending `AWAITING_AUTH` ROs showing cap status (`Within $1,500 Cap` vs `Over Cap`), link to `/counter/ro/[id]`, and immutable `fleet_po_authorizations` audit table.
  3. **`Consolidated Billing` (`data-testid="fleet-tab-billing"`):** AR aging cards (`Current`, `1-30`, `31-60`, `61-90`, `90+`), open invoices table with PO # & unit, **Download Consolidated CSV** (`/api/v1/fleet/accounts/${id}/statement?format=csv`), **Print Statement**, and **Record FIFO Batch Payment →** link to `/counter/customers/${id}/statement`.
  4. **`Policy & Portal Links` (`data-testid="fleet-tab-portal"`):** Policy editor (`po_required`, `po_regex_pattern`, `auto_approve_cap_cents`, `require_dot_tracking`, `pm_due_soon_miles`, `pm_due_soon_days`, `net_terms_days`, `credit_limit_cents`, `billing_email`, `account_code`) + **Generate Fleet Portal Link** (`data-testid="fleet-create-token-btn"`) revealing copyable `/fleet/${rawToken}` URL + `QrCodeSvg` + active/revoked token table with **Revoke** (`data-testid="fleet-revoke-token-${t.id}"`).

### 5.2 Unauthenticated Fleet Manager Portal (`/fleet/[token]`)
- **Zero Auth Required (256-Bit Token Scoped):** Renders gracefully on `344px` mobile, `720px` tablet, and `1440px` desktop (`0px` horizontal overflow) in both `daylight` and `underlift` themes (`ThemeToggle` in top bar).
- **Header (`data-testid="z65-fleet-portal-header"`):** Shop name/logo, Fleet Account display name, account code, Net Terms badge, and credit utilization bar.
- **Pending Approvals & PO Sign-Off (`data-testid="z65-fleet-portal-approvals"`):**
  - Displays each pending RO with unit year/make/model, VIN (`mono-code`), plate, odometer, itemized jobs & line items (`tabular-nums`, zero internal cost/GP%/tech notes), and spending cap indicator.
  - Inline PO Authorization form (`fleet-po-number-input`, `fleet-authorizer-name-input`, `fleet-authorizer-contact-input`, optional `fleet-over-cap-checkbox` when over `auto_approve_cap_cents`), **`Approve with PO #`** (`data-testid="fleet-approve-po-btn"`) and **`Decline`** (`data-testid="fleet-decline-po-btn"`) actions sending `Idempotency-Key`.
- **Fleet Roster, PM & DOT Compliance (`data-testid="z65-fleet-portal-vehicles"`):**
  - Filterable by `All Units`, `PM Attention`, `DOT Alerts`.
  - Printable **FMCSA / DOT Compliance Summary** (`window.print()`, `.print-paper`).
- **Consolidated Statement & CSV (`data-testid="z65-fleet-portal-statement"`):**
  - Aging breakdown + open invoices + **`Download Statement CSV`** (`/api/v1/public/fleet/${token}/statement.csv`) + **`Print Statement`**.

---

## 6. Stage 3 QA, RLS/EXPLAIN `< 15 ms`, Visual Close-Ups & `v0.20.0` Release Criteria

### 6.1 Database RLS & EXPLAIN Latency Proofs (`tests/rls/`)
- **`tests/rls/rls-penetration.test.ts`:**
  1. Assert `fleet_account_policies`, `fleet_vehicle_pm_rules`, `fleet_portal_tokens`, and `fleet_po_authorizations` all have `relrowsecurity = true` and `relforcerowsecurity = true`.
  2. Assert `om_portal` receives `42501` on direct `SELECT` / `INSERT` / `UPDATE` / `DELETE` across all 4 tables, while `resolve_fleet_portal_token(bytea)` succeeds only for non-revoked, non-expired tokens belonging to `is_fleet = true` customers.
  3. Assert `om_app` cannot `UPDATE` or `DELETE` `fleet_po_authorizations` (`42501` / append-only) and cannot `DELETE` `fleet_portal_tokens` (`42501`).
  4. Assert Shop A cannot read or insert Shop B rows (`42501` on cross-tenant `INSERT`, `0` rows on `SELECT`).
- **`tests/rls/explain-latency.test.ts`:**
  - With `SET LOCAL enable_seqscan = off`, assert `Execution Time < 15 ms` and `0` `Seq Scan` on:
    1. `customers` fleet lookup via `idx_customers_shop_fleet`.
    2. `fleet_account_policies` by `(shop_id, customer_id)` via `uq_fleet_account_policies_shop_customer`.
    3. `fleet_vehicle_pm_rules` by `(shop_id, customer_id, vehicle_id, is_active)` via `idx_fleet_vehicle_pm_rules_shop_cust_veh` and DOT query via `idx_fleet_vehicle_pm_rules_shop_dot`.
    4. `fleet_portal_tokens` hash lookup via `fleet_portal_tokens_token_hash_key` and list via `idx_fleet_portal_tokens_shop_cust_created`.
    5. `fleet_po_authorizations` history query via `idx_fleet_po_auth_shop_cust_auth`.

### 6.2 Unit, Finance & API Integration Tests
- **`packages/contracts/tests/v120.test.ts`:**
  - Strict `.strict()` rejection test for `FleetPortalSnapshotDTOSchema` and `toFleetPortalSnapshotDTO()` zero-leakage assertions verifying `unit_cost_cents`, `core_cost_cents`, `gp_percent`, `margin_bps`, `vendor_id`, `flagged_hours`, `tech_note`, `token_hash`, and `encrypted_credentials_jsonb` are stripped and rejected if injected.
  - Permission gating checks (`can_view_statements = false` -> `statement: null`; `can_view_dot_compliance = false` -> DOT fields redacted).
- **`packages/finance/tests/fleet.test.ts`:**
  - `BigInt` spending cap boundary tests (at cap, 1 cent over cap, invalid PO regex, credit limit boundary).
  - Dual PM trigger boundary tests (exact mileage due, 500 mi Due Soon, 14 days Due Soon, UTC calendar midnight boundary).
  - DOT 30-day window tests (`-1d` -> `EXPIRED`, `0d` -> `EXPIRING_30D`, `30d` -> `EXPIRING_30D`, `31d` -> `COMPLIANT`, untracked -> `NOT_TRACKED`).
  - Credit utilization `BigInt` half-up BPS calculations.
- **`apps/api/tests/v120.test.ts`:**
  - Staff RBAC enforcement: `TECH` receives `403 FORBIDDEN` on `PUT /policy`, `POST /pm-rules`, `POST /mark-serviced`, `POST /portal-tokens`, `POST /revoke`, and `GET /statement`.
  - Token lifecycle: mint -> `GET /v1/public/fleet/:token` (`200`, zero forbidden keys) -> `POST /approvals` (`FLEET_CAP_EXCEEDED` `422` when over cap without confirmation -> `200` within cap or confirmed -> verifies `authorization_events` `channel = 'FLEET_PO'`, `fleet_po_authorizations` row, `repair_orders.lane_status`, `ro_revisions.status = 'AUTHORIZED'`, idempotent replay + `409 IDEMPOTENCY_KEY_REUSED`) -> cross-customer RO isolation (`404`) -> CSV export formula-injection neutralization (`'=CMD(...)` prefixed with `'`) -> revoke token -> subsequent public portal request returns `404`.

### 6.3 Playwright E2E & `Z65` Visual QA (`tests/e2e/stage22-v120.spec.ts`)
1. **Staff Fleet Hub Flow (`/counter/fleet`):**
   - Sign in as Owner/Advisor, navigate via sidebar `nav-fleet` to `/counter/fleet`, verify `North Bay Fleet & Contracting` (`NBF-001`) + both seeded units (`Silverado 2500HD` & `Transit 350 HD`) + `OVERDUE`/`DUE_SOON`/`EXPIRING_30D`/`COMPLIANT` badges.
   - Update policy (cap / PO regex), create a new PM rule (`PM_C`), click **Mark Serviced** and verify next due mileage/date advances to `OK`.
   - Generate a new 256-bit Fleet Portal link (`fleet-create-token-btn`), verify `/customers` cross-link (`customer-open-fleet-hub`), and verify consolidated CSV download.
2. **Unauthenticated Fleet Manager Portal Flow (`/fleet/[token]`):**
   - Open the minted `/fleet/[token]` URL in an unauthenticated browser context (`storageState: undefined`).
   - Verify pending `AWAITING_AUTH` estimate renders with zero cost/GP%/tech-note fields; enter valid PO # (`NBF-PO-2026-099`), authorizer name/contact, and click **Approve with PO #**.
   - Verify RO transitions out of pending approvals, appears in PO Authorization history, and verify back in `/counter/ro/[id]` that `fleet_po_number = 'NBF-PO-2026-099'` and `FLEET_PO` BAR authorization event exist.
   - Verify consolidated statement CSV download & DOT compliance printable view, then revoke token and confirm `/fleet/[token]` shows revoked/expired error state.
3. **`Z65-*` 1:1 Element Visual Close-Ups & Responsive Sweep:**
   - Capture 1:1 cropped close-ups via `saveLocatorCloseup`:
     - `Z65-FLEET-HUB-PM.png` (`data-testid="z65-fleet-hub"`)
     - `Z65-CUSTOMERS-FLEET-CROSSLINK.png` (`data-testid="customer-open-fleet-hub"` area)
     - `Z65-FLEET-PORTAL-APPROVAL.png` (`data-testid="z65-fleet-portal-approvals"`)
     - `Z65-FLEET-PORTAL-STATEMENT.png` (`data-testid="z65-fleet-portal-statement"`)
   - Sweep `/counter/fleet` and `/fleet/[token]` across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes asserting `0px` horizontal overflow and `0` `axe-core` color-contrast/accessibility violations.

### 6.4 `v0.20.0` Release Verification Checklist
- `pnpm typecheck`, `pnpm build`, and `pnpm test` pass `100%` across all workspace packages.
- `tests/rls/rls-penetration.test.ts` and `tests/rls/explain-latency.test.ts` pass (`< 15 ms`, `0` `Seq Scan`).
- `tests/e2e/stage22-v120.spec.ts` passes with all `Z65-*` visual captures inspected at 1:1.
- `DEBRAND_CLEAN` check returns `0` matches of banned legacy brand strings across the workspace.
- Secret-literal scan clean; `git status` free of `.env*`, `.apk`, `.keystore`, `.dmg`, or `.zip` build artifacts.
