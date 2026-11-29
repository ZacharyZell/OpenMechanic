# OpenMechanic V1.17 Architecture & Implementation Plan: Universal Role-Based & Multi-Device Onboarding (`v0.17.0`)

> **Owner:** V1.17 Architect (`@v117-architect`)  
> **Target Release:** OpenMechanic V1.17 (`v0.17.0`)  
> **Stage:** V1.17 Stage 1 Architecture & Implementation Plan (Gate 1 Target)  
> **Research Input:** [docs/research/14-universal-role-and-device-onboarding.md](file:///Users/zacharyzell/OpenMechanic/docs/research/14-universal-role-and-device-onboarding.md)  
> **Reference Plan & Codebase Inspected:** [docs/plan/10-v116-onboarding-wizard-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/10-v116-onboarding-wizard-plan.md), [apps/api/src/db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts), [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts), [packages/db/migrations/0016_shop_onboarding_state.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0016_shop_onboarding_state.sql), [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), [packages/contracts/src/v116.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v116.ts), [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), [apps/api/src/routes/onboarding.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/onboarding.ts), [apps/api/src/routes/bay-timecard.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/bay-timecard.ts), [apps/api/src/routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts), [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [apps/web/src/components/counter/OnboardingBanner.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/OnboardingBanner.tsx), [apps/web/src/app/(counter)/counter/onboarding/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/onboarding/page.tsx), [apps/web/src/app/(bay)/bay/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(bay)/bay/page.tsx), [apps/web/src/app/(bay)/layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(bay)/layout.tsx), [apps/web/src/components/bay/BayWorkbench.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/BayWorkbench.tsx), [apps/web/src/app/(drivers)/drivers/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/page.tsx), [apps/web/src/components/ui/DriverAppShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/ui/DriverAppShell.tsx), [apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt), [apps/android/app/src/main/java/com/openmechanic/app/ServerUrlValidator.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/ServerUrlValidator.kt), [tests/e2e/stage18-v116.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage18-v116.spec.ts), [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [tests/rls/explain-latency.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/explain-latency.test.ts).

---

## 1. Executive Summary & V1.17 Scope Boundaries

OpenMechanic V1.17 (`v0.17.0`) expands V1.16's Owner/Manager shop onboarding into a **universal role-based and multi-device onboarding system** across every shop role, public Driver companion, and native Android APK without regressing any existing V1.5–V1.16 flows:

1. **Per-User + Per-Role PostgreSQL State (`0017_user_role_onboarding.sql`):**
   - Adds `public.user_role_onboarding` with composite primary key `(shop_id, user_id, role_code)`, partial index `idx_user_role_onboarding_incomplete`, and strict `ENABLE + FORCE ROW LEVEL SECURITY` scoped to **both** `app.current_shop_id` and `app.current_user_id` (verified in [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts) lines 40–41, with fail-closed non-UUID `app.current_user_id` guard).
   - Revokes all privileges from `PUBLIC` and `om_portal`; grants DML to `om_app`; leaves `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) **100% untouched**.
2. **Role-Scoped Contracts & Secret Isolation (`packages/contracts/src/v117.ts`):**
   - Defines strongly typed `RoleOnboardingStepId` unions for every `RoleCode` (`OWNER`/`MANAGER` 7-step parity + 5-step curriculums for `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`, and `TECH`), plus 4-step `DriverOnboardingStepId` (`om.driver.onboarding.v1`).
   - Defines discriminated role-specific `signals` schemas where `TechRoleSignalsSchema` strictly **omits** wholesale `unit_cost_cents`, `avg_cost_cents`, `parts_matrices`, `min_gp_floor_bps`, `labor_rate_cents`, `tax_rate_ppm`, payroll rates, and BYO integration secrets/statuses.
   - Enforces `<= 4096` bytes, `<= 32` top-level keys, and deep prototype-key (`__proto__`, `constructor`, `prototype`) rejection on `UpdateRoleOnboardingRequestSchema.preferences`.
3. **Personal Role Onboarding API (`apps/api/src/routes/role-onboarding.ts`):**
   - Exposes `GET /v1/onboarding/me`, `PATCH /v1/onboarding/me`, `POST /v1/onboarding/me/complete`, and `POST /v1/onboarding/me/reset` for every authenticated shop role on their own `(shop_id, user_id, role_code)` + `audit_logs`.
   - Preserves all existing `/v1/onboarding/*` endpoints in [apps/api/src/routes/onboarding.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/onboarding.ts) (`OWNER|MANAGER` RBAC on writes, `TECH` `403` on `/v1/onboarding/state` and `/v1/onboarding/starter-packs`).
4. **Universal Web Onboarding UI (`apps/web` — `Z62`):**
   - **Counter (`/counter` & `/counter/onboarding`):** `OWNER|MANAGER` continue using the 7-step Shop Setup Wizard (`z61-onboarding-wizard` + `z61-onboarding-banner`); `SERVICE_ADVISOR`, `PARTS_MANAGER`, and `BOOKKEEPER` get role-tailored 5-step workflows (`z62-role-onboarding-wizard` + `z62-role-onboarding-banner`); `TECH` visiting `/counter/onboarding` still sees `onboarding-rbac-readonly` + disabled `onboarding-next-btn` (preserving `stage18-v116.spec.ts` L645–649) with a direct launcher to `/bay/onboarding`.
   - **Bay Tablet (`/bay` & `/bay/onboarding`):** Gloved `density-touch` 5-step technician wizard (`z62-bay-onboarding-wizard`), interactive camera/VIN scanner test step, and compact dismissible banner + launcher on `/bay` calling **exclusively** `/v1/onboarding/me` (never `/v1/shop/settings` or `/v1/onboarding/state`).
   - **Public Drivers (`/drivers` & `/drivers/onboarding`):** Zero-login, zero-PII 4-step Driver Companion guide backed by `localStorage` (`om.driver.onboarding.v1`) with a compact dismissible banner and guide launcher on `/drivers`.
5. **Native Android 3-Step First-Launch Device Setup Wizard (`apps/android`):**
   - Extracts pure-Kotlin `DeviceSetupState.kt` (`DeviceRoleMode`: `SHOP_STAFF_BAY` -> `/?mode=staff`, `DRIVER_COMPANION` -> `/drivers`) tested by `DeviceSetupStateTest.kt` (JUnit 4).
   - Implements a native 3-step setup overlay in `MainActivity.kt` (Step 1: Device Role; Step 2: LAN/HTTPS Server URL + live `/api/v1/health` probe + offline escape hatch; Step 3: `CAMERA` permission + skip hatch), re-openable anytime from the top header gear/setup button.

### Explicit Invariants
- **`seedTwoShops()` 100% Untouched:** Zero edits to `seedTwoShops()`, preserving Shop A's baseline (`1` customer, `100` ROs, `210` line items).
- **Zero E2E Regressions:** `stage7-v15`, `stage10-v18`, `stage11-v19`, `stage13-v111`, `stage15-v113`, and `stage18-v116` remain 100% green alongside `stage19-v117`.
- **Zero Cost / Secret Leakage to `TECH` or Drivers:** Enforced at SQL query, Zod schema, route RBAC, and web fetch layers.
- **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy demo shop strings across all new/modified files, docs, tests, and Android resources.

---

## 2. Database Migration `0017_user_role_onboarding.sql` & Drizzle Schema

**Target Files (Stage 2A `db-builder`):**
- `packages/db/migrations/0017_user_role_onboarding.sql`
- `packages/db/src/schema.ts`

### 2.1 Verification of `app.current_shop_id` & `app.current_user_id` GUC Behavior

Verified in [apps/api/src/db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts#L24-L31) and [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts#L24-L57):
- Every tenant transaction invokes `withTenantTx(pool, shopId, actorId, fn)`, which executes inside `BEGIN`:
  1. `SELECT set_config('app.current_shop_id', $1, true)` (`shopId` validated as UUID)
  2. `SELECT set_config('app.current_user_id', $1, true)` (`actorId` validated as non-empty string)
- **Important Edge Case Identified:** `withTenantTx` permits non-UUID `actorId` strings for unauthenticated/system actors (e.g., `'portal_guest'` verified in [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts#L124)). If an RLS policy naively runs `NULLIF(pg_catalog.current_setting('app.current_user_id', true), '')::uuid`, any query or probe executed while `app.current_user_id = 'portal_guest'` would raise `22P02 invalid input syntax for type uuid` instead of failing closed!
- **Solution:** Wrap `app.current_user_id` in a regex `CASE` check so non-UUID or empty GUCs evaluate to `NULL::uuid`, causing `user_id = NULL::uuid` to fail closed safely (returning `0` rows on `SELECT` and raising `42501` on `INSERT`/`UPDATE`/`DELETE`) while keeping `user_id` typed as `uuid` for index efficiency.

### 2.2 Migration SQL Specification (`packages/db/migrations/0017_user_role_onboarding.sql`)

```sql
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
```

### 2.3 Drizzle Schema (`packages/db/src/schema.ts`)

Import `primaryKey` from `'drizzle-orm/pg-core'` at the top of [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts) and append:

```ts
// ============================================================================
// 24. V1.17 Per-User + Per-Role Onboarding State
// ============================================================================

export const userRoleOnboarding = pgTable(
  'user_role_onboarding',
  {
    shopId: uuid('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleCode: text('role_code').notNull(),
    currentStep: text('current_step').notNull(),
    completedStepsJsonb: jsonb('completed_steps_jsonb').notNull().default([]),
    skippedStepsJsonb: jsonb('skipped_steps_jsonb').notNull().default([]),
    preferencesJsonb: jsonb('preferences_jsonb').notNull().default({}),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.shopId, table.userId, table.roleCode] }),
  ],
);
```

Leave `seedTwoShops()` in `packages/db/src/seed.ts` **100% untouched**.

---

## 3. Contracts Specification (`packages/contracts/src/`)

**Target Files (Stage 2A `db-builder`):**
- `packages/contracts/src/v117.ts`
- `packages/contracts/src/index.ts` (add `export * from './v117.js';`)
- `packages/contracts/tests/contracts.test.ts`

### 3.1 `packages/contracts/src/v117.ts`

```ts
import { z } from 'zod';
import { UuidSchema } from './entities.js';
import { RoleCodeSchema, ShopAmenitySchema, type RoleCode } from './enums.js';
import {
  OnboardingMetadataSchema,
  OnboardingStepIdValues,
  OnboardingStepStatusSchema,
} from './v116.js';

// ============================================================================
// V1.17 Universal Role-Based & Public Driver Onboarding Contracts
// ============================================================================

export const OwnerManagerStepIdValues = OnboardingStepIdValues;
export const OwnerManagerStepIdSchema = z.enum(OwnerManagerStepIdValues);
export type OwnerManagerStepId = z.infer<typeof OwnerManagerStepIdSchema>;

export const ServiceAdvisorStepIdValues = [
  'advisor_desk_setup',
  'advisor_intake_vin',
  'advisor_estimates_bar',
  'advisor_comms_approvals',
  'advisor_ready',
] as const;
export const ServiceAdvisorStepIdSchema = z.enum(ServiceAdvisorStepIdValues);
export type ServiceAdvisorStepId = z.infer<typeof ServiceAdvisorStepIdSchema>;

export const PartsManagerStepIdValues = [
  'parts_catalog_bins',
  'parts_vendors_punchout',
  'parts_po_receiving',
  'parts_cores_returns',
  'parts_ready',
] as const;
export const PartsManagerStepIdSchema = z.enum(PartsManagerStepIdValues);
export type PartsManagerStepId = z.infer<typeof PartsManagerStepIdSchema>;

export const BookkeeperStepIdValues = [
  'bookkeeper_tax_tenders',
  'bookkeeper_qbo_status',
  'bookkeeper_exports',
  'bookkeeper_reports',
  'bookkeeper_ready',
] as const;
export const BookkeeperStepIdSchema = z.enum(BookkeeperStepIdValues);
export type BookkeeperStepId = z.infer<typeof BookkeeperStepIdSchema>;

export const TechStepIdValues = [
  'tech_bay_queue',
  'tech_dvi_offline',
  'tech_vin_camera',
  'tech_repair_info',
  'tech_ready',
] as const;
export const TechStepIdSchema = z.enum(TechStepIdValues);
export type TechStepId = z.infer<typeof TechStepIdSchema>;

export const RoleOnboardingStepIdValues = [
  ...OwnerManagerStepIdValues,
  ...ServiceAdvisorStepIdValues,
  ...PartsManagerStepIdValues,
  ...BookkeeperStepIdValues,
  ...TechStepIdValues,
] as const;
export const RoleOnboardingStepIdSchema = z.enum(RoleOnboardingStepIdValues);
export type RoleOnboardingStepId = z.infer<typeof RoleOnboardingStepIdSchema>;

export const ROLE_ONBOARDING_STEPS_BY_ROLE: Record<RoleCode, readonly RoleOnboardingStepId[]> = {
  OWNER: OwnerManagerStepIdValues,
  MANAGER: OwnerManagerStepIdValues,
  SERVICE_ADVISOR: ServiceAdvisorStepIdValues,
  PARTS_MANAGER: PartsManagerStepIdValues,
  BOOKKEEPER: BookkeeperStepIdValues,
  TECH: TechStepIdValues,
};

export function isStepValidForRole(roleCode: RoleCode, stepId: RoleOnboardingStepId): boolean {
  return (ROLE_ONBOARDING_STEPS_BY_ROLE[roleCode] as readonly string[]).includes(stepId);
}

export const RoleOnboardingStepSummarySchema = z.object({
  step_id: RoleOnboardingStepIdSchema,
  title: z.string(),
  description: z.string(),
  estimated_seconds: z.number().int().positive(),
  required: z.boolean(),
  status: OnboardingStepStatusSchema,
  auto_detected: z.boolean(),
  auto_signals: z.array(z.string()),
  manually_completed: z.boolean(),
  skipped: z.boolean(),
});
export type RoleOnboardingStepSummary = z.infer<typeof RoleOnboardingStepSummarySchema>;

// ============================================================================
// Role-Specific Live Signals (Strict Cost/Secret Isolation for TECH)
// ============================================================================

export const OwnerManagerRoleSignalsSchema = z
  .object({
    role_code: z.enum(['OWNER', 'MANAGER']),
    shop_configured: z.boolean(),
    labor_rate_cents: z.number().int().nonnegative(),
    tax_rate_ppm: z.number().int().nonnegative(),
    canned_jobs_count: z.number().int().nonnegative(),
    bay_count: z.number().int().nonnegative(),
    team_count: z.number().int().nonnegative(),
    qbo_connected: z.boolean(),
    customers_count: z.number().int().nonnegative(),
  })
  .strict();

export const ServiceAdvisorRoleSignalsSchema = z
  .object({
    role_code: z.literal('SERVICE_ADVISOR'),
    bay_count: z.number().int().nonnegative(),
    has_business_hours: z.boolean(),
    repair_orders_count: z.number().int().nonnegative(),
    customers_count: z.number().int().nonnegative(),
    canned_jobs_count: z.number().int().nonnegative(),
    compliance_profile: z.string(),
    twilio_configured: z.boolean(),
    inbox_messages_count: z.number().int().nonnegative(),
  })
  .strict();

export const PartsManagerRoleSignalsSchema = z
  .object({
    role_code: z.literal('PARTS_MANAGER'),
    inventory_count: z.number().int().nonnegative(),
    low_stock_count: z.number().int().nonnegative(),
    vendors_count: z.number().int().nonnegative(),
    wholesale_parts_configured: z.boolean(),
    open_po_count: z.number().int().nonnegative(),
    received_po_count: z.number().int().nonnegative(),
    open_core_returns_count: z.number().int().nonnegative(),
  })
  .strict();

export const BookkeeperRoleSignalsSchema = z
  .object({
    role_code: z.literal('BOOKKEEPER'),
    tax_rate_ppm: z.number().int().nonnegative(),
    parts_taxable: z.boolean(),
    repair_labor_taxable: z.boolean(),
    invoices_count: z.number().int().nonnegative(),
    payments_count: z.number().int().nonnegative(),
    fleet_ar_open_count: z.number().int().nonnegative(),
    qbo_connected: z.boolean(),
    qbo_coa_mapped_count: z.number().int().nonnegative(),
  })
  .strict();

// TECH signals strictly omit ALL part costs, markup floors, labor/tax rates, payroll rates, and BYO secrets/statuses
export const TechRoleSignalsSchema = z
  .object({
    role_code: z.literal('TECH'),
    bay_count: z.number().int().nonnegative(),
    assigned_ro_count: z.number().int().nonnegative(),
    active_timer_running: z.boolean(),
    dvi_count: z.number().int().nonnegative(),
    fsm_documents_count: z.number().int().nonnegative(),
  })
  .strict();

export const RoleOnboardingSignalsSchema = z.discriminatedUnion('role_code', [
  OwnerManagerRoleSignalsSchema,
  ServiceAdvisorRoleSignalsSchema,
  PartsManagerRoleSignalsSchema,
  BookkeeperRoleSignalsSchema,
  TechRoleSignalsSchema,
]);
export type RoleOnboardingSignals = z.infer<typeof RoleOnboardingSignalsSchema>;

// Reuses V1.16 OnboardingMetadataSchema (<= 4096 bytes, <= 32 keys, no __proto__/constructor/prototype)
export const RoleOnboardingPreferencesSchema = OnboardingMetadataSchema;

export const RoleOnboardingStateResponseSchema = z.object({
  shop_id: UuidSchema,
  user_id: UuidSchema,
  role_code: RoleCodeSchema,
  current_step: RoleOnboardingStepIdSchema,
  completed_steps: z.array(RoleOnboardingStepIdSchema),
  skipped_steps: z.array(RoleOnboardingStepIdSchema),
  dismissed_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  is_complete: z.boolean(),
  is_dismissed: z.boolean(),
  progress_done: z.number().int().nonnegative(),
  progress_total: z.number().int().positive(),
  progress_pct: z.number().int().min(0).max(100),
  preferences: z.record(z.string(), z.unknown()),
  steps: z.array(RoleOnboardingStepSummarySchema),
  signals: RoleOnboardingSignalsSchema,
  updated_at: z.string().nullable(),
});
export type RoleOnboardingStateResponse = z.infer<typeof RoleOnboardingStateResponseSchema>;

export const UpdateRoleOnboardingRequestSchema = z
  .object({
    current_step: RoleOnboardingStepIdSchema.optional(),
    mark_completed: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    unmark_completed: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    mark_skipped: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    unmark_skipped: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    dismissed: z.boolean().optional(),
    preferences: RoleOnboardingPreferencesSchema.optional(),
  })
  .strict();
export type UpdateRoleOnboardingRequest = z.infer<typeof UpdateRoleOnboardingRequestSchema>;

// ============================================================================
// Public Driver Client-Side Onboarding Contract (localStorage: om.driver.onboarding.v1)
// ============================================================================

export const DRIVER_ONBOARDING_STORAGE_KEY = 'om.driver.onboarding.v1' as const;

export const DriverOnboardingStepIdValues = [
  'find_shop',
  'virtual_estimate',
  'book_and_approve',
  'pwa_install',
] as const;
export const DriverOnboardingStepIdSchema = z.enum(DriverOnboardingStepIdValues);
export type DriverOnboardingStepId = z.infer<typeof DriverOnboardingStepIdSchema>;

export const DriverOnboardingPreferencesSchema = z
  .object({
    preferred_city_or_zip: z.string().trim().max(80).optional(),
    preferred_amenities: z.array(ShopAmenitySchema).max(12).optional(),
  })
  .strict();

export const DriverOnboardingLocalStateSchema = z
  .object({
    version: z.literal(1),
    current_step: DriverOnboardingStepIdSchema,
    completed_steps: z.array(DriverOnboardingStepIdSchema).max(4),
    skipped_steps: z.array(DriverOnboardingStepIdSchema).max(4),
    dismissed_at: z.string().nullable(),
    completed_at: z.string().nullable(),
    preferences: DriverOnboardingPreferencesSchema,
    updated_at: z.string().nullable(),
  })
  .strict();
export type DriverOnboardingLocalState = z.infer<typeof DriverOnboardingLocalStateSchema>;
```

### 3.2 Contract Unit Tests (`packages/contracts/tests/contracts.test.ts`)
- Verify `ROLE_ONBOARDING_STEPS_BY_ROLE` / `isStepValidForRole` accepts role-matched step IDs and rejects cross-role step IDs (e.g., `tech_bay_queue` rejected for `BOOKKEEPER`, `bookkeeper_tax_tenders` rejected for `TECH`).
- Verify `UpdateRoleOnboardingRequestSchema` enforces `.strict()`, rejects `preferences > 4096 bytes`, `> 32` keys, and nested `__proto__` / `constructor` / `prototype` keys.
- Verify `TechRoleSignalsSchema` `.strict()` rejects any extra cost/margin keys (`unit_cost_cents`, `min_gp_floor_bps`, `labor_rate_cents`, `hourly_base_rate_cents`).
- Verify `DriverOnboardingLocalStateSchema` rejects unknown keys (so PII fields like `email`, `phone`, `full_name` are structurally rejected).

---

## 4. Stage 2 Disjoint File Ownership Matrix

| Agent | Exclusive Write Scope (Zero Overlap) |
| :--- | :--- |
| **Stage 2A (`db-builder`)** | `packages/db/migrations/0017_user_role_onboarding.sql`, `packages/db/src/schema.ts`, `packages/contracts/src/v117.ts`, `packages/contracts/src/index.ts`, `packages/contracts/tests/contracts.test.ts` |
| **Stage 2B (`api-builder`)** | `apps/api/src/routes/role-onboarding.ts`, `apps/api/src/server.ts`, `apps/api/tests/v117.test.ts` |
| **Stage 2B (`web-ui-builder`)** | `apps/web/src/lib/api-client.ts`, `apps/web/src/lib/driver-onboarding.ts`, `apps/web/src/components/counter/OnboardingBanner.tsx`, `apps/web/src/components/counter/RoleOnboardingWizard.tsx`, `apps/web/src/app/(counter)/counter/onboarding/page.tsx`, `apps/web/src/components/bay/BayOnboardingBanner.tsx`, `apps/web/src/components/bay/BayWorkbench.tsx`, `apps/web/src/app/(bay)/bay/onboarding/page.tsx`, `apps/web/src/components/drivers/DriverOnboardingBanner.tsx`, `apps/web/src/components/ui/DriverAppShell.tsx`, `apps/web/src/app/(drivers)/drivers/page.tsx`, `apps/web/src/app/(drivers)/drivers/onboarding/page.tsx` |
| **Stage 2B (`android-builder`)** | `apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt`, `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt`, `apps/android/app/src/main/res/values/strings.xml`, `apps/android/app/src/main/res/values/colors.xml`, `apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt` |
| **Stage 3 (`qa-security-verifier`)** | `tests/rls/rls-penetration.test.ts`, `tests/rls/explain-latency.test.ts`, `tests/e2e/stage19-v117.spec.ts` |

*(Note: `apps/api/src/routes/onboarding.ts`, `packages/db/src/seed.ts`, and `apps/android/app/src/main/java/com/openmechanic/app/ServerUrlValidator.kt` stay untouched.)*

---

## 5. Backend API Specification (`apps/api/`)

**Target Files (Stage 2B `api-builder`):**
- `apps/api/src/routes/role-onboarding.ts`
- `apps/api/src/server.ts` (import & call `registerRoleOnboardingRoutes(app, ctx)`)
- `apps/api/tests/v117.test.ts`

### 5.1 Endpoint Contracts, Auth & Audit Logs

| Endpoint | Auth & Isolation | Behavior & Audit Log |
| :--- | :--- | :--- |
| **`GET /v1/onboarding/me`** | `requireAuth` (all 6 `RoleCode` values) | Pure read inside `runTenantTx(ctx, session.shopId, session.userId, ...)`. Queries `user_role_onboarding WHERE shop_id = $1 AND user_id = $2 AND role_code = $3` plus **strictly role-scoped** live DB signals. Never inserts or updates rows on `GET`. |
| **`PATCH /v1/onboarding/me`** | `requireAuth` | Validates `body` with `UpdateRoleOnboardingRequestSchema`. Rejects with `400 VALIDATION_ERROR` if any step in `current_step`, `mark_completed`, `unmark_completed`, `mark_skipped`, or `unmark_skipped` is not valid for `session.roleCode` (`!isStepValidForRole(session.roleCode, step)`). Upserts `(shop_id, user_id, role_code)` (marking completed removes from skipped, and vice versa; `dismissed: true` sets `now()`, `false` clears `NULL`; shallow-merges sanitized `preferences` and re-validates serialized size `<= 4096` bytes!). Appends `audit_logs` (`entityType: 'user_role_onboarding'`, `entityId: session.userId`, `action: 'ROLE_ONBOARDING_UPDATED'`). |
| **`POST /v1/onboarding/me/complete`** | `requireAuth` | Upserts `completed_at = COALESCE(user_role_onboarding.completed_at, now())`, sets `current_step` to the role's final ready step (`launch_ready` / `advisor_ready` / `parts_ready` / `bookkeeper_ready` / `tech_ready`), adds that step to `completed_steps_jsonb`. Appends `audit_logs` (`action: 'ROLE_ONBOARDING_COMPLETED'`). |
| **`POST /v1/onboarding/me/reset`** | `requireAuth` | Resets `current_step` to role's first step, clears `completed_steps_jsonb = '[]'::jsonb`, `skipped_steps_jsonb = '[]'::jsonb`, `dismissed_at = NULL`, `completed_at = NULL` (preserving safe `preferences_jsonb` unless empty). Appends `audit_logs` (`action: 'ROLE_ONBOARDING_RESET'`). |

All audit log entries pass `entityId: session.userId` (which is a valid `UUID` matching `audit_logs.entity_id UUID NOT NULL`) and include `role_code: session.roleCode` in both `before` and `after` JSONB payloads.

### 5.2 Role-Scoped Live Signal Queries & Strict Cost/Secret Isolation

Each role branches into an isolated signal loader inside `loadRoleOnboardingSnapshot(client, session.shopId, session.userId, session.roleCode)`:

1. **`TECH` (`loadTechSignals`):**
   - Queries **only**:
     - `shops`: `SELECT bay_labels_jsonb FROM shops WHERE id = $1 LIMIT 1`
     - `repair_orders`: `SELECT count(*)::int AS cnt FROM repair_orders WHERE shop_id = $1 AND lane_status IN ('INTAKE','INSPECTION','AWAITING_AUTH','WAITING_PARTS','IN_BAY','QC_ROAD_TEST') AND (lead_tech_user_id = $2 OR lead_tech_user_id IS NULL)`
     - `tech_time_entries`: `SELECT EXISTS (SELECT 1 FROM tech_time_entries WHERE shop_id = $1 AND tech_user_id = $2 AND ended_at IS NULL AND entry_kind = 'JOB_WORK') AS active`
     - `inspections`: `SELECT count(*)::int AS cnt FROM inspections WHERE shop_id = $1 AND tech_user_id = $2`
     - `shop_fsm_documents`: `SELECT count(*)::int AS cnt FROM shop_fsm_documents WHERE shop_id = $1`
   - **Auto-detected steps:**
     - `tech_bay_queue`: `signals.bay_count > 0 && (signals.assigned_ro_count > 0 || signals.active_timer_running)`
     - `tech_dvi_offline`: `signals.dvi_count > 0`
     - `tech_vin_camera`: `Boolean(preferences.camera_tested === true)`
     - `tech_repair_info`: `signals.fsm_documents_count > 0`
     - `tech_ready`: `completedAt !== null`
   - **Hard Isolation Guarantee:** Never queries `parts_matrices`, `labor_matrices`, `tax_jurisdiction_profiles`, `canned_job_lines`, `inventory_items.avg_cost_cents`, `po_lines`, `users.*_rate_cents`, `shop_integrations`, or `qbo_sync_settings`.

2. **`SERVICE_ADVISOR` (`loadServiceAdvisorSignals`):**
   - Queries `shops` (`bay_labels_jsonb`, `business_hours_jsonb`, `compliance_profile`), `repair_orders` count, `customers` count, `canned_jobs` active count, `shop_integrations` (`provider = 'twilio' AND is_active = true AND encrypted_config_jsonb IS NOT NULL` boolean only), `customer_messages` count (`WHERE shop_id = $1`).
   - **Auto-detected steps:** `advisor_desk_setup` (`bay_count > 0 && has_business_hours`), `advisor_intake_vin` (`repair_orders_count > 0 || customers_count > 0`), `advisor_estimates_bar` (`canned_jobs_count > 0`), `advisor_comms_approvals` (`twilio_configured || inbox_messages_count > 0`), `advisor_ready` (`completedAt !== null`).

3. **`PARTS_MANAGER` (`loadPartsManagerSignals`):**
   - Queries `inventory_items` (`count(*)::int` and `count(*) FILTER (WHERE qty_on_hand <= reorder_point)::int`), `vendors` count, `shop_integrations` (`provider IN ('partstech','worldpac','nexpart') AND is_active = true AND encrypted_config_jsonb IS NOT NULL` boolean only), `purchase_orders` (`open_po_count` for `DRAFT/SUBMITTED/ACKNOWLEDGED/PARTIALLY_RECEIVED`, `received_po_count` for `RECEIVED/BILLED`), `core_returns` (`open_core_returns_count` where `vendor_status <> 'VENDOR_CREDITED' AND vendor_status <> 'FORFEITED'`).
   - **Auto-detected steps:** `parts_catalog_bins` (`inventory_count > 0`), `parts_vendors_punchout` (`vendors_count > 0 || wholesale_parts_configured`), `parts_po_receiving` (`open_po_count > 0 || received_po_count > 0`), `parts_cores_returns` (`open_core_returns_count > 0`), `parts_ready` (`completedAt !== null`).

4. **`BOOKKEEPER` (`loadBookkeeperSignals`):**
   - Queries `tax_jurisdiction_profiles` (`combined_rate_ppm`, `parts_taxable`, `repair_labor_taxable` ordered by `is_default DESC, created_at ASC LIMIT 1`), `invoices` (`count(*)::int`, plus `count(*) FILTER (WHERE balance_due_cents > 0 AND status IN ('OPEN','PARTIALLY_PAID'))::int` as `fleet_ar_open_count`), `payments` (`count(*)::int`), `shop_integrations` (`provider = 'quickbooks'`), `qbo_sync_settings` (`coa_mapping_jsonb` mapped key count — zero OAuth tokens/secrets).
   - **Auto-detected steps:** `bookkeeper_tax_tenders` (`tax_rate_ppm >= 0 && invoices_count > 0`), `bookkeeper_qbo_status` (`qbo_connected`), `bookkeeper_exports` (`invoices_count > 0 || payments_count > 0`), `bookkeeper_reports` (`invoices_count > 0`), `bookkeeper_ready` (`completedAt !== null`).

5. **`OWNER` / `MANAGER` (`loadOwnerManagerRoleSignals`):**
   - Derives compact summary signals (`shop_configured`, `labor_rate_cents`, `tax_rate_ppm`, `canned_jobs_count`, `bay_count`, `team_count`, `qbo_connected`, `customers_count`) across `OnboardingStepIdValues` so `GET /v1/onboarding/me` succeeds cleanly for every role without breaking `/v1/onboarding/state`.

### 5.3 Preserving Existing `/v1/onboarding/*` Endpoints
- [apps/api/src/routes/onboarding.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/onboarding.ts) remains **untouched**.
- `TECH`, `PARTS_MANAGER`, `BOOKKEEPER`, and `SERVICE_ADVISOR` continue receiving `403 FORBIDDEN` on `PATCH /v1/onboarding/state`, `POST /v1/onboarding/starter-packs`, `POST /v1/onboarding/complete`, and `POST /v1/onboarding/reset`.
- `TECH`, `PARTS_MANAGER`, and `BOOKKEEPER` continue receiving `403 FORBIDDEN` on `GET /v1/onboarding/state`.

### 5.4 API Integration Tests (`apps/api/tests/v117.test.ts`)
Must verify against real ephemeral PG17 (`om_app` / `om_portal`):
1. `GET /v1/onboarding/me` returns `200` and role-specific 5-step (or 7-step for `OWNER`/`MANAGER`) state for all 6 roles (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`, `TECH`) without inserting a row on `GET`.
2. **Strict `TECH` Secret & Cost Isolation:** `GET /v1/onboarding/me` as `TECH` validates against `TechRoleSignalsSchema` and `JSON.stringify(res.json())` contains **zero** occurrences of `unit_cost_cents`, `avg_cost_cents`, `min_gp_floor_bps`, `parts_matrix`, `labor_rate_cents`, `tax_rate_ppm`, `hourly_base_rate_cents`, `flat_rate_cents`, `qbo_`, `stripe_`, or `twilio_`. Also confirms `TECH` receives `403` on `GET /v1/onboarding/state` and `POST /v1/onboarding/starter-packs`.
3. **Cross-Role Step Validation & Preferences Sanitization:** `PATCH /v1/onboarding/me` rejects cross-role step IDs (`400`), rejects `preferences > 4096` bytes (`400`), rejects `> 32` keys (`400`), rejects `__proto__` / `constructor` / `prototype` keys (`400`), and enforces `4096`-byte ceiling on merged preferences too.
4. **Lifecycle & Audit Logs:** `PATCH /v1/onboarding/me` -> `POST /v1/onboarding/me/complete` -> `POST /v1/onboarding/me/reset` updates only the caller's `(shop_id, user_id, role_code)` row and appends `ROLE_ONBOARDING_UPDATED`, `ROLE_ONBOARDING_COMPLETED`, `ROLE_ONBOARDING_RESET` rows in `audit_logs`.
5. **Same-Shop Multi-User & Cross-Shop RLS:** Two users in Shop A (`advisorA` and `techA`) have isolated `user_role_onboarding` rows; direct SQL as `techA` cannot `SELECT`/`INSERT`/`UPDATE` `advisorA`'s row (`0` rows / `42501`), `shopB` sees `0` rows from `shopA`, and `om_portal` gets `42501`.

---

## 6. Frontend UI Specification (`apps/web/` — `Z62`)

**Target Files (Stage 2B `web-ui-builder`):**
- `apps/web/src/lib/api-client.ts`
- `apps/web/src/lib/driver-onboarding.ts`
- `apps/web/src/components/counter/OnboardingBanner.tsx`
- `apps/web/src/components/counter/RoleOnboardingWizard.tsx`
- `apps/web/src/app/(counter)/counter/onboarding/page.tsx`
- `apps/web/src/components/bay/BayOnboardingBanner.tsx`
- `apps/web/src/components/bay/BayWorkbench.tsx`
- `apps/web/src/app/(bay)/bay/onboarding/page.tsx`
- `apps/web/src/components/drivers/DriverOnboardingBanner.tsx`
- `apps/web/src/components/ui/DriverAppShell.tsx`
- `apps/web/src/app/(drivers)/drivers/page.tsx`
- `apps/web/src/app/(drivers)/drivers/onboarding/page.tsx`

### 6.1 `apps/web/src/lib/api-client.ts`
Add `roleOnboardingApi`:
- `getMe: () => apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me')`
- `updateMe: (body: UpdateRoleOnboardingRequest) => apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me', { method: 'PATCH', body })`
- `completeMe: () => apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me/complete', { method: 'POST', body: {} })`
- `resetMe: () => apiFetch<RoleOnboardingStateResponse>('/v1/onboarding/me/reset', { method: 'POST', body: {} })`

### 6.2 Role-Aware Counter Banner (`OnboardingBanner.tsx`) & `/counter/onboarding/page.tsx`
1. **`OnboardingBanner.tsx` on `/counter`:**
   - `OWNER | MANAGER`: unchanged V1.16 behavior (`onboardingApi.getState()`, `data-testid="z61-onboarding-banner"`, `onboarding-banner-continue`, `onboarding-banner-dismiss`).
   - `SERVICE_ADVISOR | PARTS_MANAGER | BOOKKEEPER`: fetches `roleOnboardingApi.getMe()` on mount; renders `data-testid="z62-role-onboarding-banner"` only when `!state.is_complete && !state.is_dismissed`, displaying role title (`Service Advisor Checklist`, `Parts Desk Checklist`, `Bookkeeper Checklist`), `tabular-nums` progress (`X of 5 steps ready (Y%)`), `<Link href="/counter/onboarding">` (`data-testid="role-onboarding-banner-continue"`), and `Dismiss` (`data-testid="role-onboarding-banner-dismiss"` calling `roleOnboardingApi.updateMe({ dismissed: true })`).
   - `TECH` or unauthenticated: returns `null`.
2. **`/counter/onboarding/page.tsx`:**
   - Wait until `authChecked` resolves from `useCounterShell()`.
   - If `OWNER | MANAGER`: renders existing V1.16 7-step `z61-onboarding-wizard` untouched.
   - If `SERVICE_ADVISOR | PARTS_MANAGER | BOOKKEEPER`: renders `<RoleOnboardingWizard />` (`data-testid="z62-role-onboarding-wizard"`):
     - Master-detail layout (`1440px` sticky `280px` step rail + workspace; `720px`/`344px` compact top sticky header `Step N of 5 · X%` with `48px` `All Steps` toggle `data-testid="role-onboarding-mobile-steps-toggle"`).
     - Programmatic focus on `h2` (`tabIndex={-1}`, `data-testid="role-onboarding-step-heading"`) on step change; WCAG 1.4.1 icon+text status pills (`Done`, `Current`, `Skipped`, `Pending`).
     - Interactive controls per role:
       - `SERVICE_ADVISOR`: Step 1 includes live `Simple` vs `Pro` Counter UI Mode toggle (`useCounterShell().setUiMode(...)` + persisted in `preferences.ui_mode`), Steps 2–4 display live signals (`repair_orders_count`, `canned_jobs_count`, `compliance_profile`, `twilio_configured`, `inbox_messages_count`) + direct deep-links (`/counter/intake`, `/counter/inbox`, `/counter`), Step 5 completes -> `/counter`.
       - `PARTS_MANAGER`: Steps 1–4 display live signals (`inventory_count`, `low_stock_count`, `vendors_count`, `wholesale_parts_configured`, `open_po_count`, `received_po_count`, `open_core_returns_count`) + deep-links (`/counter/inventory`, `/counter/parts`), Step 5 completes -> `/counter/parts`.
       - `BOOKKEEPER`: Steps 1–4 display live signals (`tax_rate_ppm`, `parts_taxable`, `repair_labor_taxable`, `invoices_count`, `payments_count`, `fleet_ar_open_count`, `qbo_connected`, `qbo_coa_mapped_count/8`) + quick sidebar export instructions + deep-links (`/counter/reports`, `/counter/settings`), Step 5 completes -> `/counter/reports`.
     - Shared footer controls: `Back` (`role-onboarding-back-btn`), `Skip for now` (`role-onboarding-skip-btn` on steps 2–4), `Save & Continue` (`role-onboarding-next-btn`), and on final step `Complete Setup` (`role-onboarding-complete-btn`). Also offers `Re-run Checklist` (`role-onboarding-reset-btn`) when already completed.
   - If `TECH` navigates directly to `/counter/onboarding`: preserves `data-testid="onboarding-rbac-readonly"` and disabled `data-testid="onboarding-next-btn"` (so `stage18-v116.spec.ts` L645–649 passes 100%) and displays a `<Link href="/bay/onboarding" data-testid="onboarding-go-bay-onboarding">` CTA guiding them to the Technician Bay Onboarding Wizard.

### 6.3 Bay Technician Onboarding (`Z62` on `/bay` & `/bay/onboarding`)
1. **`BayOnboardingBanner.tsx` & `BayWorkbench.tsx`:**
   - Mount `<BayOnboardingBanner />` near the top of `BayWorkbench` (`apps/web/src/components/bay/BayWorkbench.tsx`):
     - Calls **only** `roleOnboardingApi.getMe()` on mount. Renders `data-testid="z62-bay-onboarding-banner"` only when `!state.is_complete && !state.is_dismissed`.
     - Touch-friendly (`min-h-[48px]`, `2px` `--border-strong`, zero glare shadows): displays `Bay Setup: X of 5 steps ready (Y%)`, `<Link href="/bay/onboarding">` (`data-testid="bay-onboarding-banner-launch"`), and `Dismiss` (`data-testid="bay-onboarding-banner-dismiss"`).
   - Add a persistent compact **`Bay Guide`** link (`data-testid="bay-onboarding-launcher"`, `min-h-[48px]`) in `BayWorkbench`'s top toolbar alongside `Scan VIN` and `Refresh` so technicians can open `/bay/onboarding` even after dismissing or completing the banner.
2. **`apps/web/src/app/(bay)/bay/onboarding/page.tsx` (`data-testid="z62-bay-onboarding-wizard"`):**
   - Wrapped automatically in `BayLayout` (`density-touch`), `>= 48px`–`56px` touch targets, `gap-[14px]`, `2px` `--border-strong`.
   - Calls **exclusively** `roleOnboardingApi` (`/v1/onboarding/me`) — zero calls to `/v1/shop/settings`, `/v1/shop/integrations`, or `/v1/onboarding/state`.
   - 5 Steps:
     1. `tech_bay_queue`: Bay Queue, `PartsReadinessPill` (`At Counter`, `Ordered · ETA`, `Backordered`), single-active-job timer mutex, `Flag Complete`, `CA Labor Code § 226.2` note + live `bay_count`, `assigned_ro_count`, `active_timer_running`.
     2. `tech_dvi_offline`: 60px `PASS / MONITOR / URGENT` inspection buttons, `PhotoAnnotatorModal`, and `OfflineOutboxBar` lift-bay offline queueing + live `dvi_count`.
     3. `tech_vin_camera`: Interactive **Test VIN Camera / Scanner** button (`data-testid="bay-onboarding-test-camera-btn"`) opening `<VinBarcodeScannerModal />` plus a **"Mark Scanner Ready"** / auto-complete action saving `{ camera_tested: true }` via `roleOnboardingApi.updateMe({ preferences: { camera_tested: true }, mark_completed: ['tech_vin_camera'] })`.
     4. `tech_repair_info`: Zero-scraping Repair Info modal, NHTSA Recalls/TSBs, `/counter/data-hub` specs, and Shop FSM Manuals + live `fsm_documents_count`.
     5. `tech_ready`: 5-step readiness summary + **`Complete Bay Setup & Return to Queue`** (`data-testid="bay-onboarding-complete-btn"`) -> `roleOnboardingApi.completeMe()` -> `router.push('/bay')`.
   - Responsive `344px` / `720px` / `1440px` with sticky compact mobile stepper (`data-testid="bay-onboarding-mobile-steps-toggle"`), `0px` horizontal overflow, and `daylight` / `underlift` semantic token compliance.

### 6.4 Public Driver Onboarding (`Z62` on `/drivers` & `/drivers/onboarding`)
1. **`apps/web/src/lib/driver-onboarding.ts`:**
   - Pure client-side store reading/writing `window.localStorage` key `om.driver.onboarding.v1` wrapped in `try/catch` and validated through `DriverOnboardingLocalStateSchema`.
   - Default initial state: `{ version: 1, current_step: 'find_shop', completed_steps: [], skipped_steps: [], dismissed_at: null, completed_at: null, preferences: {}, updated_at: null }`.
   - Helpers: `loadDriverOnboardingState()`, `saveDriverOnboardingState()`, `markDriverStepCompleted()`, `skipDriverStep()`, `dismissDriverOnboarding()`, `completeDriverOnboarding()`, `resetDriverOnboarding()`. Never stores any PII or wholesale/cost attributes.
2. **`DriverOnboardingBanner.tsx` & `apps/web/src/app/(drivers)/drivers/page.tsx` & `DriverAppShell.tsx`:**
   - Mount `<DriverOnboardingBanner />` at top of `z43-driver-directory` in `/drivers/page.tsx`: renders `data-testid="z62-driver-onboarding-banner"` when `!state.completed_at && !state.dismissed_at`, showing `New to OpenMechanic? 4-Step Quick Guide (X/4)`, `<Link href="/drivers/onboarding">` (`data-testid="driver-onboarding-banner-start"`), and `Dismiss` (`data-testid="driver-onboarding-banner-dismiss"`).
   - Add a subtle **`Quick Guide`** link (`data-testid="driver-onboarding-launcher"`) in `DriverAppShell.tsx`'s footer (adjacent to `Shop Staff Portal ->`) AND in the `/drivers` hero action stack (below `Virtual Pre-Diagnosis`) so `DriverAppShell`'s `344px` top header stays collision-free for `stage11-v19` and `stage13-v111`.
3. **`apps/web/src/app/(drivers)/drivers/onboarding/page.tsx` (`data-testid="z62-driver-onboarding-wizard"`):**
   - Wrapped in `DriverAppShell`: 4 interactive steps (`find_shop`, `virtual_estimate`, `book_and_approve`, `pwa_install`), `48px` touch targets, sticky mobile `All Steps` drawer (`data-testid="driver-onboarding-mobile-steps-toggle"`).
   - Step 1 lets drivers optionally pick non-PII `preferred_city_or_zip` and `preferred_amenities` (`WIFI`, `WAITER_LOUNGE`, `SHUTTLE`, `LOANER_CARS`) saved to `om.driver.onboarding.v1`.
   - Step 4 highlights `Daylight` / `Under-Lift` glare theme switching (`ThemeToggle`) and iOS/Android PWA install steps.
   - Primary completion CTA (`data-testid="driver-onboarding-complete-btn"`) calls `completeDriverOnboarding()` and navigates to `/drivers`.

---

## 7. Native Android Setup Wizard Specification (`apps/android/`)

**Target Files (Stage 2B `android-builder`):**
- `apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt`
- `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt`
- `apps/android/app/src/main/res/values/strings.xml`
- `apps/android/app/src/main/res/values/colors.xml`
- `apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt`

### 7.1 `DeviceSetupState.kt` (Pure Kotlin, Zero Android Dependencies)

```kotlin
package com.openmechanic.app

enum class DeviceRoleMode(
    val storageValue: String,
    val initialPath: String,
    val title: String,
    val subtitle: String,
) {
    SHOP_STAFF_BAY(
        storageValue = "SHOP_STAFF_BAY",
        initialPath = "/?mode=staff",
        title = "Shop Staff / Bay Tablet",
        subtitle = "Counter dispatch, Bay queue, DVI photos & VIN barcode scans",
    ),
    DRIVER_COMPANION(
        storageValue = "DRIVER_COMPANION",
        initialPath = "/drivers",
        title = "Driver Companion",
        subtitle = "Find trusted local shops, virtual estimates & online booking",
    ),
}

data class DeviceSetupSnapshot(
    val setupCompleted: Boolean,
    val setupVersion: Int,
    val deviceMode: DeviceRoleMode,
    val serverUrl: String,
)

object DeviceSetupState {
    const val CURRENT_SETUP_VERSION = 1
    const val MIN_STEP = 1
    const val MAX_STEP = 3
    const val FALLBACK_SERVER_URL = "http://127.0.0.1:3000"

    fun parseDeviceRoleMode(raw: String?): DeviceRoleMode {
        val normalized = raw?.trim()?.uppercase()
        return DeviceRoleMode.entries.firstOrNull { it.storageValue == normalized }
            ?: DeviceRoleMode.SHOP_STAFF_BAY
    }

    fun shouldShowWizardOnLaunch(setupCompleted: Boolean, setupVersion: Int): Boolean {
        return !setupCompleted || setupVersion < CURRENT_SETUP_VERSION
    }

    fun clampWizardStep(step: Int): Int {
        return step.coerceIn(MIN_STEP, MAX_STEP)
    }

    fun resolveDefaultServerUrl(buildDefaultUrl: String?): String {
        return ServerUrlValidator.normalizeServerUrl(buildDefaultUrl) ?: FALLBACK_SERVER_URL
    }

    fun buildLaunchUrl(serverUrl: String?, mode: DeviceRoleMode): String? {
        val normalizedOrigin = ServerUrlValidator.normalizeServerUrl(serverUrl) ?: return null
        return "$normalizedOrigin${mode.initialPath}"
    }
}
```

### 7.2 `MainActivity.kt` Native 3-Step Setup Wizard & Header Gear Re-Open
1. **`SharedPreferences` Keys (`"om_prefs"`):**
   - `KEY_SERVER_URL = "server_url"`
   - `KEY_DEVICE_MODE = "device_mode"`
   - `KEY_SETUP_COMPLETED = "setup_completed"`
   - `KEY_SETUP_VERSION = "setup_version"`
2. **Header Gear / Setup Button (`buildContentView`):**
   - Replace `"Server"` with a gear-prefixed `"⚙ Setup"` button (`contentDescription = getString(R.string.header_settings_desc)`, `minimumWidth = dp(44)`, `minimumHeight = dp(44)`), opening the 3-step setup overlay pre-filled with current `activeDeviceMode` and `activeServerUrl`.
3. **Scrollable 3-Step Native Overlay (`setupOverlay` inside `contentFrame`):**
   - Accessible WCAG AA/AAA colors (`colors.xml`: `om_surface`, `om_surface_alt`, `om_text_primary`, `om_text_secondary`, `om_primary`, `om_pass_bg` `#F0FDF4`, `om_pass_fg` `#166534`, `om_error_bg` `#FEF2F2`, `om_error_fg` `#991B1B`).
   - Top header row inside overlay: Step progress pill (`Step 1 of 3` / `Step 2 of 3` / `Step 3 of 3`) + optional **`Cancel`** button (visible when `setupCompleted == true` so re-opening from the gear button lets the user return without losing WebView state).
   - **Step 1 (Device Role):** Two `>= 56dp` selectable cards (`Shop Staff / Bay Tablet` vs `Driver Companion`) with `2dp` active `#1D4ED8` border + **`Continue`** (`minHeight = 48dp`).
   - **Step 2 (Shop Server URL & Health Probe):** `EditText` (`TYPE_TEXT_VARIATION_URI`) + `Use Default URL` preset chip + **`Test & Continue`** calling `probeHealth(normalized)` on `probeExecutor` (`/api/v1/health`, `4000ms` timeout). On 2xx -> shows green status (`Connected · HTTP 200`), saves draft URL, advances to Step 3. On failure -> shows red status + reveals **`Save URL & Continue Anyway`** escape hatch. **`Back`** returns to Step 1.
   - **Step 3 (Camera Permission & Launch):** Explains role-specific camera usage (VIN barcode + DVI photos for Bay/Staff; VIN sticker for Drivers) + live badge (`Camera Granted` vs `Not Yet Granted`) + **`Allow Camera`** (`setupCameraPermissionLauncher` requesting `Manifest.permission.CAMERA`) + **`Launch OpenMechanic`** (or **`Skip for now & Launch`** when not granted). Persists `server_url`, `device_mode`, `setup_completed = true`, `setup_version = 1` and loads `DeviceSetupState.buildLaunchUrl(activeServerUrl, activeDeviceMode)` in `webView`.
   - **Lifecycle (`onSaveInstanceState`):** Saves `wizardVisible`, `wizardStep`, `draftMode`, `draftUrl` so screen rotation / foldable posture changes preserve the active setup step cleanly.

### 7.3 `DeviceSetupStateTest.kt` (JUnit 4)
Verify:
- `parseDeviceRoleMode` defaults unknown/null/blank values to `SHOP_STAFF_BAY` and maps `DRIVER_COMPANION` case-insensitively.
- `shouldShowWizardOnLaunch` returns `true` on fresh launch (`false, 0`) and outdated version (`true, 0`), and `false` once completed at current version (`true, 1`).
- `buildLaunchUrl` canonicalizes trailing slashes/uppercase/default ports (`"HTTPS://Shop.Example.COM:443/"` + `DRIVER_COMPANION` -> `"https://shop.example.com/drivers"`, `"http://192.168.1.50:3000/"` + `SHOP_STAFF_BAY` -> `"http://192.168.1.50:3000/?mode=staff"`) and returns `null` for unsafe/invalid URLs (`"javascript:alert(1)"`, `"https://shop.example.com/counter"`, `""`).
- `clampWizardStep` bounds values into `1..3`.

---

## 8. Stage 3 & Gate 2 Acceptance Criteria (`qa-security-verifier`)

### 8.1 RLS & `EXPLAIN ANALYZE` Proofs
- **`tests/rls/rls-penetration.test.ts`:**
  - Verify `relrowsecurity = true` and `relforcerowsecurity = true` on `public.user_role_onboarding`.
  - Verify `om_portal` `SELECT` on `user_role_onboarding` fails with SQLSTATE `42501`.
  - Verify **cross-shop** isolation (`shopB` cannot read/insert/update `shopA`'s `user_role_onboarding` rows -> `0` rows / `42501`).
  - Verify **same-shop cross-user** isolation (`techA` inside `shopA` cannot read/insert/update `advisorA`'s `user_role_onboarding` row -> `0` rows on `SELECT`, `42501` on `INSERT`/`UPDATE`).
  - Verify **non-UUID `actorId` (`'portal_guest'`)** inside `withTenantTx` fails closed (`0` rows / `42501`) without throwing `22P02`.
  - Verify `seedTwoShops()` Shop A baseline (`1` customer, `100` ROs, `210` line items) remains untouched.
- **`tests/rls/explain-latency.test.ts`:**
  - Run `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` `< 15 ms` with **zero `Seq Scan`** on:
    - `user_role_onboarding` composite PK lookup by `(shop_id, user_id, role_code)` (`user_role_onboarding_pkey`)
    - `user_role_onboarding` incomplete lookup (`idx_user_role_onboarding_incomplete` with `WHERE completed_at IS NULL AND dismissed_at IS NULL`).

### 8.2 Full-Stack Playwright E2E & Visual Matrix (`tests/e2e/stage19-v117.spec.ts`)
1. **Counter Staff Roles (`SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`) on `/counter` & `/counter/onboarding`:**
   - Sign in as `SERVICE_ADVISOR` -> verify `z62-role-onboarding-banner` on `/counter` -> click `role-onboarding-banner-continue` -> complete 5-step Advisor flow (toggling `Simple`/`Pro` preference, advancing steps, completing) -> return to `/counter` -> banner hidden across reload; verify reset restores banner and dismiss persists.
   - Sign in as `PARTS_MANAGER` and `BOOKKEEPER` (seeded/created in test setup via `adminPool`) -> verify tailored 5-step checklists on `/counter/onboarding`, `role-onboarding-complete-btn`, and `403` on `POST /v1/onboarding/starter-packs`.
2. **Technician Bay Onboarding (`/bay` & `/bay/onboarding`) & Secret Isolation:**
   - Sign in as `TECH` -> land on `/bay` -> verify `z62-bay-onboarding-banner` and `bay-onboarding-launcher` -> navigate to `/bay/onboarding` (`z62-bay-onboarding-wizard`).
   - Intercept/record all network requests from `/bay` and `/bay/onboarding` -> assert **zero** calls to `/v1/shop/settings`, `/v1/shop/integrations`, or `/v1/onboarding/state`, and assert `/v1/onboarding/me` JSON payload contains **zero** cost/margin/payroll/secret fields.
   - Walk all 5 steps including `bay-onboarding-test-camera-btn` (`camera_tested` saved in DB), complete via `bay-onboarding-complete-btn` -> return to `/bay` -> banner hidden across reload.
   - Verify `TECH` visiting `/counter/onboarding` still sees `onboarding-rbac-readonly` + disabled `onboarding-next-btn` + `onboarding-go-bay-onboarding` link, and gets `403` on `POST /v1/onboarding/starter-packs`.
3. **Public Driver Onboarding (`/drivers` & `/drivers/onboarding` via `localStorage`):**
   - Open `/drivers` unauthenticated -> verify `z62-driver-onboarding-banner` without blocking `z43-driver-directory` search/cards -> click `driver-onboarding-banner-start` -> walk all 4 steps on `/drivers/onboarding` (`z62-driver-onboarding-wizard`) -> verify `localStorage.getItem('om.driver.onboarding.v1')` updates cleanly with zero PII/wholesale fields -> click `driver-onboarding-complete-btn` -> land on `/drivers` with banner hidden across reload -> verify `driver-onboarding-launcher` still re-opens `/drivers/onboarding`.
4. **Responsive & Contrast Sweeps (`daylight` & `underlift`):**
   - Assert **`0px` horizontal overflow** (`scrollWidth <= clientWidth`) and **`0` `axe-core` violations** across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` on:
     - `/counter` with `z62-role-onboarding-banner` & `/counter/onboarding` (`SERVICE_ADVISOR`)
     - `/bay` with `z62-bay-onboarding-banner` & `/bay/onboarding` (`TECH`)
     - `/drivers` with `z62-driver-onboarding-banner` & `/drivers/onboarding` (Public Driver)

### 8.3 `Z62` 1:1 Screenshot Deliverables & Full Light/Dark Views
1. `Z62-ROLE-ONBOARDING-COUNTER.png` — 1:1 locator closeup of `z62-role-onboarding-wizard` (`SERVICE_ADVISOR` 5-step rail + workspace).
2. `Z62-BAY-ONBOARDING-BANNER.png` — 1:1 locator closeup of `z62-bay-onboarding-banner` on `/bay`.
3. `Z62-BAY-ONBOARDING-WIZARD.png` — 1:1 locator closeup of `z62-bay-onboarding-wizard` on `/bay/onboarding`.
4. `Z62-DRIVER-ONBOARDING-BANNER.png` — 1:1 locator closeup of `z62-driver-onboarding-banner` on `/drivers`.
5. `Z62-DRIVER-ONBOARDING-WIZARD.png` — 1:1 locator closeup of `z62-driver-onboarding-wizard` on `/drivers/onboarding`.
6. Full Light/Dark views (`1440×900` + `344×882`):
   - `full-role-onboarding-daylight.png`, `full-role-onboarding-underlift.png`
   - `full-bay-onboarding-daylight.png`, `full-bay-onboarding-underlift.png`, `full-bay-onboarding-narrow-daylight.png`
   - `full-driver-onboarding-daylight.png`, `full-driver-onboarding-underlift.png`, `full-driver-onboarding-narrow-daylight.png`

### 8.4 Gate 2 Hygiene, Android Build & Regression Checklist
- `pnpm typecheck` (all packages pass)
- `pnpm build` (all apps build cleanly)
- `pnpm test` (unit + `apps/api/tests/v117.test.ts` + `v116.test.ts` pass)
- `pnpm --filter @openmechanic/rls-tests test` (all RLS + `< 15 ms` `EXPLAIN ANALYZE` proofs pass)
- `pnpm --filter @openmechanic/e2e test:e2e` — all prior specs (`stage7-v15`, `stage10-v18`, `stage11-v19`, `stage13-v111`, `stage15-v113`, `stage18-v116`) + `stage19-v117` 100% green
- `cd apps/android && ./gradlew testDebugUnitTest assembleDebug` — `DeviceSetupStateTest` + `ServerUrlValidatorTest` pass and debug APK builds cleanly
- **`DEBRAND_CLEAN`:** `rg -rn -i` against banned legacy demo strings across `packages/db/migrations/0017*`, `packages/contracts/src/v117.ts`, `apps/api/src/routes/role-onboarding.ts`, `apps/api/tests/v117.test.ts`, `apps/web/src`, `apps/android`, `docs/plan/11-v117-universal-onboarding-plan.md`, `docs/research/14-universal-role-and-device-onboarding.md`, and `tests/e2e/stage19-v117.spec.ts` returns **0 matches**.
