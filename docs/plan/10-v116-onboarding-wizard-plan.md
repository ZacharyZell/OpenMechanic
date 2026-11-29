# OpenMechanic V1.16 Architecture & Implementation Plan: 7-Step Shop Onboarding Wizard, Starter Packs & OAuth Resumption (`v0.16.0`)

> **Owner:** V1.16 Architect (`@v116-architect`)  
> **Target Release:** OpenMechanic V1.16 (`v0.16.0`)  
> **Stage:** V1.16 Stage 1 Architecture & Implementation Plan (Gate 1 Target)  
> **Research Input:** [docs/research/13-shop-onboarding-wizard.md](file:///Users/zacharyzell/OpenMechanic/docs/research/13-shop-onboarding-wizard.md)  
> **Reference Plan & Codebase Inspected:** [docs/plan/09-v115-qbo-oauth-and-live-sync-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/09-v115-qbo-oauth-and-live-sync-plan.md), [apps/api/src/routes/setup.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/setup.ts), [apps/api/src/routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [apps/api/src/routes/accounting-sync.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/accounting-sync.ts), [apps/api/src/routes/import.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/import.ts), [apps/api/src/routes/scheduler.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/scheduler.ts), [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [packages/contracts/src/v115.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v115.ts), [packages/contracts/src/entities.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/entities.ts), [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts), [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [apps/web/src/components/counter/QboSettingsCard.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/QboSettingsCard.tsx), [apps/web/src/app/(portal)/setup/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/setup/page.tsx), [apps/web/src/app/(counter)/counter/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/page.tsx), [apps/web/src/app/(counter)/counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [tests/e2e/stage10-v18.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage10-v18.spec.ts), [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [tests/rls/explain-latency.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/explain-latency.test.ts).

---

## 1. Executive Summary & V1.16 Scope Boundaries

OpenMechanic V1.16 (`v0.16.0`) bridges the gap between the 60-second first-run server bootstrap (`/setup`) and a fully configured, ready-to-dispatch repair shop without forcing an upfront lock wall or touching existing demo seed invariants:

1. **PostgreSQL Per-Shop Onboarding State (`0016_shop_onboarding_state.sql`):**
   - Adds `public.shop_onboarding_state` keyed by `shop_id` with `current_step`, `completed_steps_jsonb`, `skipped_steps_jsonb`, `dismissed_at`, `completed_at`, `starter_packs_applied_at`, and `metadata_jsonb`.
   - Enforces mandatory `ENABLE + FORCE ROW LEVEL SECURITY` for `om_app`, `REVOKE ALL` from `om_portal` and `PUBLIC`, and leaves `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) **100% untouched**.
2. **Contracts & OAuth `return_to` Extension (`packages/contracts/src/v116.ts`, `v115.ts`, `index.ts`):**
   - Defines strongly typed Zod schemas for the 7 canonical onboarding steps (`OnboardingStepId`), live DB signals (`OnboardingSignalsDto`), state snapshot (`OnboardingStateResponse`), mutations (`UpdateOnboardingStateRequest`), and starter packs (`ApplyStarterPacksRequest`, `ApplyStarterPacksResponse`).
   - Extends `QBO_ALLOWED_RETURN_TO_REGEX` in [packages/contracts/src/v115.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v115.ts) from `/counter/(settings|reports)` to `/counter/(settings|reports|onboarding)` while preserving all open-redirect firewall rejections (`..`, `//`, `\`, `http:`, `https:`, `javascript:`, whitespace).
3. **Live-Signal Onboarding API & Idempotent Starter Packs (`apps/api/src/routes/onboarding.ts`):**
   - `GET /v1/onboarding/state`: Computes live completion signals across real tenant tables (`shops`, `tax_jurisdiction_profiles`, `labor_matrices`, `parts_matrices`, `canned_jobs`, `user_shop_roles`+`users`, `shop_integrations`, `qbo_sync_settings`, `shop_fsm_documents`, `customers`, `vehicles`, `legacy_ro_archive`) merged with persisted `shop_onboarding_state` (pure read—no side-effect row insertion on `GET`).
   - Strict `OWNER | MANAGER` RBAC + `audit_logs` on all mutations (`PATCH /v1/onboarding/state`, `POST /v1/onboarding/starter-packs`, `POST /v1/onboarding/complete`, `POST /v1/onboarding/reset`).
   - Idempotent `POST /v1/onboarding/starter-packs` installs a 5-tier `COMPOUND_GRADUATED` parts markup matrix (`40.00%` minimum GP floor, matching `PartsMatrixTierSchema` and `@openmechanic/finance`) and 6 essential `canned_jobs` (`OIL-SYN`, `DIAG-CHK`, `BRK-FRT`, `TIRE-ROT`, `BATT-SVC`, `AC-SERV`) scaled to the shop's active `labor_matrices.base_rate_cents`, skipping existing codes cleanly (`ON CONFLICT (shop_id, code) DO NOTHING`).
4. **Responsive 7-Step Wizard (`Z61`), Non-Blocking Counter Banner & Navigation (`apps/web/`):**
   - Ships `/counter/onboarding` (`Z61`) with responsive ergonomics across `344px` (`VP-NARROW`), `720px` (`VP-TABLET`), and `1440px` (`VP-DESKTOP`) in both Light (`daylight`) and Dark (`underlift`) themes, WCAG 2.2 AA/AAA contrast, `aria-current="step"`, `h2` focus management, and QBO OAuth resumption (`/counter/onboarding?step=accounting_and_payments&qbo=connected`).
   - Ships `OnboardingBanner.tsx` on `/counter` that **never blocks or auto-redirects**, preserving [tests/e2e/stage10-v18.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage10-v18.spec.ts) L268–370 (`/setup` -> `/counter` -> `counter-sidebar` assertions).
   - Adds a `Setup Wizard` link under `Shop Office` in [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx) and a `Launch Setup Wizard` / `Reset & Re-run Wizard` control in [apps/web/src/app/(counter)/counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx).

### Explicit Invariants
- **`seedTwoShops()` 100% Untouched:** Zero edits to `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), preserving Shop A's baseline (`1` customer, `100` ROs, `210` line items) checked by [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts).
- **`/setup` & `stage10-v18.spec.ts` L268–370 Preserved:** `apps/web/src/app/(portal)/setup/page.tsx` keeps its 3-step bootstrap flow and `router.push('/counter')` redirect.
- **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy demo shop names across all new/modified files, starter packs, copy, tests, and docs.

---

## 2. Database Migration `0016_shop_onboarding_state.sql` & Drizzle Schema

**Target Files (Stage 2A `db-builder`):**
- `packages/db/migrations/0016_shop_onboarding_state.sql`
- `packages/db/src/schema.ts`

### 2.1 Migration SQL Specification (`packages/db/migrations/0016_shop_onboarding_state.sql`)

```sql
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
```

### 2.2 Drizzle Schema (`packages/db/src/schema.ts`)
Append `shopOnboardingState` under a new V1.16 section matching every column, type, nullability, and default in `0016_shop_onboarding_state.sql`:

```ts
// ============================================================================
// 23. V1.16 Per-Shop Onboarding Wizard State
// ============================================================================

export const shopOnboardingState = pgTable('shop_onboarding_state', {
  shopId: uuid('shop_id')
    .primaryKey()
    .references(() => shops.id, { onDelete: 'cascade' }),
  currentStep: text('current_step').notNull().default('shop_profile'),
  completedStepsJsonb: jsonb('completed_steps_jsonb').notNull().default([]),
  skippedStepsJsonb: jsonb('skipped_steps_jsonb').notNull().default([]),
  dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  starterPacksAppliedAt: timestamp('starter_packs_applied_at', { withTimezone: true }),
  metadataJsonb: jsonb('metadata_jsonb').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
```

Leave `seedTwoShops()` in `packages/db/src/seed.ts` **100% untouched**.

---

## 3. Contracts Specification (`packages/contracts/src/`)

**Target Files (Stage 2A `db-builder`):**
- `packages/contracts/src/v116.ts`
- `packages/contracts/src/v115.ts` (update `QBO_ALLOWED_RETURN_TO_REGEX` and messages)
- `packages/contracts/src/index.ts` (add `export * from './v116.js';`)
- `packages/contracts/tests/contracts.test.ts`

### 3.1 `packages/contracts/src/v116.ts`

```ts
import { z } from 'zod';
import { UuidSchema } from './entities.js';

export const OnboardingStepIdValues = [
  'shop_profile',
  'rates_and_jobs',
  'team_and_schedule',
  'accounting_and_payments',
  'parts_and_repair_data',
  'data_migration',
  'launch_ready',
] as const;

export const OnboardingStepIdSchema = z.enum(OnboardingStepIdValues);
export type OnboardingStepId = z.infer<typeof OnboardingStepIdSchema>;

export const OnboardingStepStatusValues = [
  'COMPLETED',
  'SKIPPED',
  'IN_PROGRESS',
  'PENDING',
] as const;
export const OnboardingStepStatusSchema = z.enum(OnboardingStepStatusValues);
export type OnboardingStepStatus = z.infer<typeof OnboardingStepStatusSchema>;

export const OnboardingStepSummarySchema = z.object({
  step_id: OnboardingStepIdSchema,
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
export type OnboardingStepSummary = z.infer<typeof OnboardingStepSummarySchema>;

export const OnboardingSignalsDtoSchema = z.object({
  shop_configured: z.boolean(),
  has_logo: z.boolean(),
  has_compliance_reg: z.boolean(),
  labor_rate_cents: z.number().int().nonnegative(),
  tax_rate_ppm: z.number().int().nonnegative(),
  has_parts_matrix_tiers: z.boolean(),
  parts_matrix_mode: z.string().nullable(),
  parts_min_gp_floor_bps: z.number().int().nonnegative(),
  canned_jobs_count: z.number().int().nonnegative(),
  has_business_hours: z.boolean(),
  bay_count: z.number().int().nonnegative(),
  team_count: z.number().int().nonnegative(),
  qbo_connected: z.boolean(),
  qbo_coa_mapped_count: z.number().int().nonnegative(),
  stripe_configured: z.boolean(),
  twilio_configured: z.boolean(),
  wholesale_parts_configured: z.boolean(),
  repair_data_template_configured: z.boolean(),
  commercial_labor_data_configured: z.boolean(),
  fsm_documents_count: z.number().int().nonnegative(),
  customers_count: z.number().int().nonnegative(),
  vehicles_count: z.number().int().nonnegative(),
  legacy_ro_archive_count: z.number().int().nonnegative(),
});
export type OnboardingSignalsDto = z.infer<typeof OnboardingSignalsDtoSchema>;

export const OnboardingStateResponseSchema = z.object({
  shop_id: UuidSchema,
  current_step: OnboardingStepIdSchema,
  completed_steps: z.array(OnboardingStepIdSchema),
  skipped_steps: z.array(OnboardingStepIdSchema),
  dismissed_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  starter_packs_applied_at: z.string().nullable(),
  is_complete: z.boolean(),
  is_dismissed: z.boolean(),
  progress_done: z.number().int().nonnegative(),
  progress_total: z.number().int().positive(),
  progress_pct: z.number().int().min(0).max(100),
  metadata: z.record(z.string(), z.unknown()),
  steps: z.array(OnboardingStepSummarySchema),
  signals: OnboardingSignalsDtoSchema,
  updated_at: z.string().nullable(),
});
export type OnboardingStateResponse = z.infer<typeof OnboardingStateResponseSchema>;

export const UpdateOnboardingStateRequestSchema = z
  .object({
    current_step: OnboardingStepIdSchema.optional(),
    mark_completed: z.array(OnboardingStepIdSchema).max(7).optional(),
    unmark_completed: z.array(OnboardingStepIdSchema).max(7).optional(),
    mark_skipped: z.array(OnboardingStepIdSchema).max(7).optional(),
    unmark_skipped: z.array(OnboardingStepIdSchema).max(7).optional(),
    dismissed: z.boolean().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type UpdateOnboardingStateRequest = z.infer<
  typeof UpdateOnboardingStateRequestSchema
>;

export const ApplyStarterPacksRequestSchema = z
  .object({
    apply_parts_matrix: z.boolean().optional().default(true),
    overwrite_parts_matrix: z.boolean().optional().default(false),
    apply_canned_jobs: z.boolean().optional().default(true),
    overwrite_canned_jobs: z.boolean().optional().default(false),
  })
  .strict();
export type ApplyStarterPacksRequest = z.infer<typeof ApplyStarterPacksRequestSchema>;

export const ApplyStarterPacksResponseSchema = z.object({
  parts_matrix_applied: z.boolean(),
  parts_matrix_skipped_reason: z.string().nullable(),
  canned_jobs_created: z.number().int().nonnegative(),
  canned_jobs_skipped: z.number().int().nonnegative(),
  created_codes: z.array(z.string()),
  skipped_codes: z.array(z.string()),
  state: OnboardingStateResponseSchema,
});
export type ApplyStarterPacksResponse = z.infer<
  typeof ApplyStarterPacksResponseSchema
>;
```

### 3.2 `packages/contracts/src/v115.ts` (`return_to` Allowlist Extension)
Update lines 26–75 of [packages/contracts/src/v115.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v115.ts):
- Replace `QBO_ALLOWED_RETURN_TO_REGEX` with:
  ```ts
  export const QBO_ALLOWED_RETURN_TO_REGEX =
    /^\/counter\/(settings|reports|onboarding)(\?[a-zA-Z0-9_=&%-]*)?$/;
  ```
- Update `normalizeQboReturnTo` and `QboOAuthStartBodySchema` error message to:
  `'return_to must be an internal /counter/settings, /counter/reports, or /counter/onboarding path'`.
- Keep all rejections (`..`, `//`, `\`, `http:`, `https:`, `javascript:`, whitespace/control chars) untouched.

### 3.3 Contract Tests (`packages/contracts/tests/contracts.test.ts`)
- Verify `OnboardingStepIdSchema` accepts all 7 step IDs and rejects unknown steps.
- Verify `UpdateOnboardingStateRequestSchema` rejects unknown keys (`.strict()`).
- Verify `ApplyStarterPacksRequestSchema` defaults (`apply_parts_matrix: true`, `overwrite_parts_matrix: false`, `apply_canned_jobs: true`, `overwrite_canned_jobs: false`).
- Verify `QboOAuthStartBodySchema` accepts `/counter/onboarding?step=accounting_and_payments` while continuing to reject `https://evil.example`, `//evil.example`, `/counter/../admin`, `/portal/login`, and whitespace/CRLF injection.

---

## 4. Stage 2 Disjoint File Ownership Matrix

| Agent | Exclusive Write Scope (Zero Overlap) |
| :--- | :--- |
| **Stage 2A (`db-builder`)** | `packages/db/migrations/0016_shop_onboarding_state.sql`, `packages/db/src/schema.ts`, `packages/contracts/src/v116.ts`, `packages/contracts/src/v115.ts`, `packages/contracts/src/index.ts`, `packages/contracts/tests/contracts.test.ts` |
| **Stage 2B (`api-builder`)** | `apps/api/src/routes/onboarding.ts`, `apps/api/src/routes/accounting-sync.ts` (verify `return_to` error-redirect handling if needed), `apps/api/src/server.ts`, `apps/api/tests/v116.test.ts` |
| **Stage 2B (`counter-ui-builder`)** | `apps/web/src/lib/api-client.ts`, `apps/web/src/components/counter/QboSettingsCard.tsx`, `apps/web/src/components/counter/CounterShell.tsx`, `apps/web/src/components/counter/OnboardingBanner.tsx`, `apps/web/src/app/(counter)/counter/page.tsx`, `apps/web/src/app/(counter)/counter/settings/page.tsx`, `apps/web/src/app/(counter)/counter/onboarding/page.tsx` |
| **Stage 3 (`qa-security-verifier`)** | `tests/rls/rls-penetration.test.ts`, `tests/rls/explain-latency.test.ts`, `tests/e2e/stage18-v116.spec.ts` |

---

## 5. Backend API Specification (`apps/api/`)

**Target Files (Stage 2B `api-builder`):**
- `apps/api/src/routes/onboarding.ts`
- `apps/api/src/routes/accounting-sync.ts`
- `apps/api/src/server.ts`
- `apps/api/tests/v116.test.ts`

### 5.1 Live Signal Derivation & Step Computation (`apps/api/src/routes/onboarding.ts`)

`loadOnboardingStateSnapshot(client, shopId)` runs inside `runTenantTx(ctx, session.shopId, session.userId, ...)` and queries the shop's real tables without mutating any rows:

1. **Queries Executed Inside Tenant Tx:**
   - `shops`: `name, phone, address, state_code, compliance_profile, state_reg_number, bay_labels_jsonb, business_hours_jsonb, repair_data_url_template, logo_storage_key`
   - `labor_matrices`: default `base_rate_cents` (`ORDER BY is_default DESC, created_at ASC LIMIT 1`)
   - `tax_jurisdiction_profiles`: default `combined_rate_ppm` (`ORDER BY is_default DESC, created_at ASC LIMIT 1`)
   - `parts_matrices`: default `mode, min_gp_floor_bps, tiers_jsonb` (`ORDER BY is_default DESC, created_at ASC LIMIT 1`)
   - `canned_jobs`: `count(*)::int` where `is_active = true`
   - `user_shop_roles` JOIN `users`: `count(*)::int` where `u.is_active = true`
   - `shop_integrations`: active providers (`provider`, `is_active`, `encrypted_config_jsonb IS NOT NULL`)
   - `qbo_sync_settings`: `coa_mapping_jsonb`
   - `shop_fsm_documents`: `count(*)::int`
   - `customers`, `vehicles`, `legacy_ro_archive`: `count(*)::int` each
   - `shop_onboarding_state`: `SELECT * FROM shop_onboarding_state WHERE shop_id = $1` (may return 0 rows on uninitialized shops; treat missing row as default `current_step = 'shop_profile'`, `completed_steps = []`, `skipped_steps = []`, `dismissed_at = null`, `completed_at = null`).

2. **Signal Derivation Rules (`auto_detected` per Step):**
   - **`shop_profile`:** `Boolean(shop.name?.trim()) && Boolean(shop.state_code?.trim()) && (Boolean(shop.phone?.trim()) || Boolean(shop.address?.trim()))`
   - **`rates_and_jobs`:** `labor_rate_cents > 0 && has_parts_matrix_tiers && canned_jobs_count >= 1`
   - **`team_and_schedule`:** `has_business_hours && bay_count >= 1` (where `has_business_hours` checks `business_hours_jsonb` is a non-null object with at least one weekday key populated, and `bay_count` is `Array.isArray(bay_labels_jsonb) ? bay_labels_jsonb.length : 0`)
   - **`accounting_and_payments`:** `qbo_connected || stripe_configured` (note: `qbo_connected` checks `shop_integrations` `provider = 'quickbooks'` `is_active = true`, or `qbo_coa_mapped_count > 0`)
   - **`parts_and_repair_data`:** `wholesale_parts_configured || repair_data_template_configured || commercial_labor_data_configured || fsm_documents_count > 0`
   - **`data_migration`:** `legacy_ro_archive_count > 0 || customers_count > 0`
   - **`launch_ready`:** `completed_at !== null`

3. **Step Status Precedence:**
   For each of the 7 steps:
   - If `completed_at !== null` and `step_id === 'launch_ready'`: `'COMPLETED'`
   - Else if `completed_steps.includes(step_id) || auto_detected`: `'COMPLETED'`
   - Else if `skipped_steps.includes(step_id)`: `'SKIPPED'`
   - Else if `step_id === current_step`: `'IN_PROGRESS'`
   - Else: `'PENDING'`
   - Progress counters: `progress_total = 7`, `progress_done = count(status === 'COMPLETED' || status === 'SKIPPED')` (or track completed/resolved steps cleanly; keep `progress_pct = Math.round((progress_done / 7) * 100)`).

### 5.2 Endpoint Contracts & RBAC

| Endpoint | Auth & RBAC | Behavior & Audit Log |
| :--- | :--- | :--- |
| **`GET /v1/onboarding/state`** | `requireAuth` (any authenticated shop member; RLS-scoped) | Read-only snapshot with live DB signals + step summaries. Never writes on `GET`. |
| **`PATCH /v1/onboarding/state`** | `requireAuth` + `requireRoles(session, ['OWNER', 'MANAGER'])` | Upserts `shop_onboarding_state`. Applies `current_step`, `mark_completed`/`unmark_completed`, `mark_skipped`/`unmark_skipped` (mutually exclusive: marking completed removes from skipped, and vice versa), `dismissed` (`true` -> `now()`, `false` -> `NULL`), and shallow-merges `metadata`. Appends `audit_logs` (`action: 'ONBOARDING_STATE_UPDATED'`). |
| **`POST /v1/onboarding/starter-packs`** | `requireAuth` + `requireRoles(session, ['OWNER', 'MANAGER'])` | Idempotently installs 5-tier `COMPOUND_GRADUATED` parts matrix + 6 canned jobs (details in §5.3). Updates `starter_packs_applied_at = now()`, adds `'rates_and_jobs'` to `completed_steps_jsonb`. Appends `audit_logs` (`action: 'ONBOARDING_STARTER_PACKS_APPLIED'`). |
| **`POST /v1/onboarding/complete`** | `requireAuth` + `requireRoles(session, ['OWNER', 'MANAGER'])` | Upserts `completed_at = now()`, `current_step = 'launch_ready'`, ensures `'launch_ready'` in `completed_steps_jsonb`. Appends `audit_logs` (`action: 'ONBOARDING_COMPLETED'`). |
| **`POST /v1/onboarding/reset`** | `requireAuth` + `requireRoles(session, ['OWNER', 'MANAGER'])` | Clears `completed_at = NULL`, `dismissed_at = NULL`, sets `current_step = 'shop_profile'`, clears `completed_steps_jsonb = '[]'::jsonb`, `skipped_steps_jsonb = '[]'::jsonb` (preserving real shop data & starter packs). Appends `audit_logs` (`action: 'ONBOARDING_RESET'`). |

All audit entries use `appendAuditLog(client, { shopId: session.shopId, actorUserId: session.userId, actorRole: session.roleCode, entityType: 'shop_onboarding_state', entityId: session.shopId, action, before, after, ipAddress: request.ip })`.

### 5.3 Idempotent Starter Packs Specification (`POST /v1/onboarding/starter-packs`)

1. **5-Tier `COMPOUND_GRADUATED` Parts Markup Matrix:**
   - Default matrix name: `'Industry Standard Graduated Matrix'`
   - `mode`: `'COMPOUND_GRADUATED'`
   - `min_gp_floor_bps`: `4000` (`40.00%`)
   - `tiers_jsonb` (conforms strictly to `PartsMatrixTierSchema` and `calculatePartSellPrice` in [packages/finance/src/matrices.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/matrices.ts)):
     ```json
     [
       { "minCostCents": 0,     "maxCostCents": 500,   "multiplierBps": 30000, "label": "Fasteners, Bulbs & Gaskets ($0-$5)" },
       { "minCostCents": 500,   "maxCostCents": 2500,  "multiplierBps": 24000, "label": "Filters, Belts & Sensors ($5-$25)" },
       { "minCostCents": 2500,  "maxCostCents": 10000, "multiplierBps": 19000, "label": "Pads, Rotors & Coils ($25-$100)" },
       { "minCostCents": 10000, "maxCostCents": 30000, "multiplierBps": 17000, "label": "Alternators, Calipers & Struts ($100-$300)" },
       { "minCostCents": 30000, "maxCostCents": null,  "multiplierBps": 16700, "label": "Major Assemblies ($300+)" }
     ]
     ```
   - **Idempotency Guard:** Query `SELECT id, mode, tiers_jsonb FROM parts_matrices WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`.
     - Note: `/setup` (`bootstrap_first_shop`) inserts a single-tier `MULTIPLIER` placeholder (`Standard Parts Matrix`, `1` tier `18500`). Also allow applying when `tiers_jsonb` has `<= 1` tier and `name === 'Standard Parts Matrix'` OR `tiers_jsonb` is empty, **OR** `overwrite_parts_matrix === true`! If the shop has already customized its parts matrix (`tiers_jsonb.length > 1` or custom name) and `overwrite_parts_matrix === false`, skip updating `parts_matrices` (`parts_matrix_applied: false`, `parts_matrix_skipped_reason: 'CUSTOM_PARTS_MATRIX_EXISTS'`). Wait: let's make this crystal clear and predictable:
       - Apply if: no `parts_matrices` row exists, OR `tiers_jsonb` is empty, OR (`name === 'Standard Parts Matrix'` and `mode === 'MULTIPLIER'` and `tiers.length <= 1` — i.e., the untouched `/setup` placeholder!), OR `body.overwrite_parts_matrix === true`.
       - Otherwise skip (`parts_matrix_applied: false`). That way a fresh `/setup` shop gets the 5-tier curve in 1 click without needing `overwrite_parts_matrix`, while a re-run after starter pack install (`name === 'Industry Standard Graduated Matrix'`) is idempotent (`parts_matrix_applied: false`, `parts_matrix_skipped_reason: 'STARTER_OR_CUSTOM_MATRIX_ALREADY_CONFIGURED'`), and an explicit `overwrite_parts_matrix: true` always updates it!

2. **6 Essential Canned Jobs (`canned_jobs` + `canned_job_lines`):**
   Query active `labor_matrices.base_rate_cents` (fallback `16500` cents = `$165.00/hr`) so every labor line has realistic `unit_price_cents = Math.round(baseRateCents * billedHours)`:

   | `code` | `title` | `category` | `default_hours` | `lines` (`line_type`, `description`, `qty`, `billed_hours`, `unit_cost_cents`, `unit_price_cents`, `is_placeholder`) |
   | :--- | :--- | :--- | :---: | :--- |
   | `OIL-SYN` | Full Synthetic Oil Service & 27-Pt Safety DVI | `MAINTENANCE` | `0.60` | 1. `PART` Full Synthetic Motor Oil (5 qt, `qty: 5`, `is_placeholder: true`, `$0`)<br>2. `PART` Spin-On / Cartridge Oil Filter (`qty: 1`, `is_placeholder: true`, `$0`)<br>3. `REPAIR_LABOR` Drain/Refill Oil, Replace Filter & 27-Pt DVI (`0.60h`, `rate * 0.60`)<br>4. `HAZMAT_FEE` Waste Oil & Filter Disposal (`qty: 1`, `$4.50` / `450` cents) |
   | `DIAG-CHK` | Check Engine Light & Computer Diagnostic (L1) | `DIAGNOSTICS` | `1.00` | 1. `DIAGNOSTIC_LABOR` OBD-II Scan, Live Data & Circuit Testing (`1.00h`, `rate * 1.00`) |
   | `BRK-FRT` | Front Brake Pads & Rotors Service | `BRAKES` | `1.60` | 1. `PART` Front Ceramic Brake Pad Set (`qty: 1`, `is_placeholder: true`, `$0`)<br>2. `PART` Front Coated Brake Rotors (`qty: 2`, `is_placeholder: true`, `$0`)<br>3. `REPAIR_LABOR` R&R Front Pads/Rotors, Clean & Lube Slides (`1.60h`, `rate * 1.60`)<br>4. `SHOP_SUPPLY` Brake Cleaner & Caliper Hardware Lube (`qty: 1`, `$12.00` / `1200` cents) |
   | `TIRE-ROT` | 4-Wheel Tire Rotation, Balance & Tread Check | `TIRES` | `0.70` | 1. `REPAIR_LABOR` Rotate, Spin-Balance & Set Cold Tire Pressures (`0.70h`, `rate * 0.70`) |
   | `BATT-SVC` | Battery Test, Replacement & Charging Check | `ELECTRICAL` | `0.50` | 1. `PART` Automotive Replacement Battery (`qty: 1`, `is_placeholder: true`, `$0`)<br>2. `CORE_DEPOSIT` Refundable Battery Core Deposit (`qty: 1`, `$22.00` / `2200` cents)<br>3. `REPAIR_LABOR` Load Test Alternator/Starter & Replace Battery (`0.50h`, `rate * 0.50`) |
   | `AC-SERV` | A/C Performance Check, Evacuate & Recharge | `HVAC` | `1.20` | 1. `PART` Refrigerant & UV Leak Dye (`qty: 1`, `is_placeholder: true`, `$0`)<br>2. `REPAIR_LABOR` Recover, Vacuum Leak Test & Recharge to Spec (`1.20h`, `rate * 1.20`) |

   - **Idempotency SQL:**
     - Default (`overwrite_canned_jobs: false`):
       `INSERT INTO canned_jobs (shop_id, code, title, category, customer_description, default_hours, is_smart_job) VALUES (...) ON CONFLICT (shop_id, code) DO NOTHING RETURNING id`
       Insert `canned_job_lines` **only** if `RETURNING id` produced a row; otherwise increment `canned_jobs_skipped` and push `code` to `skipped_codes`.
     - If `overwrite_canned_jobs: true`:
       `INSERT INTO canned_jobs (...) VALUES (...) ON CONFLICT (shop_id, code) DO UPDATE SET title = EXCLUDED.title, category = EXCLUDED.category, customer_description = EXCLUDED.customer_description, default_hours = EXCLUDED.default_hours, is_smart_job = EXCLUDED.is_smart_job, is_active = true RETURNING id`, then `DELETE FROM canned_job_lines WHERE canned_job_id = $1` and re-insert lines cleanly.

### 5.4 `apps/api/src/routes/accounting-sync.ts` & `server.ts`
- **`server.ts`:** Import and call `registerOnboardingRoutes(app, ctx)`.
- **`accounting-sync.ts`:**
  - `POST /v1/accounting/qbo/oauth/start` already calls `normalizeQboReturnTo(body.return_to)` using [packages/contracts/src/v115.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v115.ts). Once `QBO_ALLOWED_RETURN_TO_REGEX` includes `onboarding`, `POST /v1/accounting/qbo/oauth/start` with `{ return_to: '/counter/onboarding?step=accounting_and_payments' }` persists `return_to` in `qbo_oauth_states`.
  - `GET /v1/accounting/qbo/oauth/callback` already runs `buildSafeRedirectTarget(safeReturnTo, { qbo: 'connected' })` (which uses `new URL(safePath, 'http://localhost')` + `url.searchParams.set(...)`), producing `/counter/onboarding?step=accounting_and_payments&qbo=connected` (or `&qbo=error&reason=...`).
  - Verify `buildSafeRedirectTarget` handles any error path cleanly once `stateRow.return_to` is retrieved.

### 5.5 API Integration Tests (`apps/api/tests/v116.test.ts`)
Must verify against real PG17 (`om_app` / `om_portal`):
1. `GET /v1/onboarding/state` returns default `shop_profile` step + accurate derived live signals across real tables (without creating a `shop_onboarding_state` row on `GET`).
2. Strict RBAC: `TECH` and `SERVICE_ADVISOR` receive `403 FORBIDDEN` on `PATCH /v1/onboarding/state`, `POST /v1/onboarding/starter-packs`, `POST /v1/onboarding/complete`, and `POST /v1/onboarding/reset`; `OWNER` and `MANAGER` succeed and write `audit_logs` rows for every mutation.
3. `PATCH /v1/onboarding/state`: persists `current_step`, `mark_completed`, `mark_skipped` (mutually exclusive), and `dismissed: true/false`.
4. `POST /v1/onboarding/starter-packs`:
   - First call applies the 5-tier `COMPOUND_GRADUATED` parts matrix (`min_gp_floor_bps: 4000`) and creates all 6 `canned_jobs` (`canned_jobs_created: 6`, `canned_jobs_skipped: 0`) with labor prices scaled from `labor_matrices.base_rate_cents`.
   - Second call is idempotent (`canned_jobs_created: 0`, `canned_jobs_skipped: 6`, zero duplicate `canned_jobs` or `canned_job_lines`).
   - Third call with `overwrite_parts_matrix: true` updates a customized matrix and records `before`/`after` in `audit_logs`.
5. `POST /v1/onboarding/complete` sets `completed_at` and `is_complete: true`; `POST /v1/onboarding/reset` clears `completed_at` and `dismissed_at` while keeping shop data intact.
6. QBO OAuth `return_to` flow: `POST /v1/accounting/qbo/oauth/start` accepts `/counter/onboarding?step=accounting_and_payments` (rejects `https://evil.example` and `//evil.example` with `400 VALIDATION_ERROR`), and `GET /v1/accounting/qbo/oauth/callback` redirects `302` to `/counter/onboarding?step=accounting_and_payments&qbo=connected`.

---

## 6. Frontend UI Specification (`apps/web/` — `Z61`)

**Target Files (Stage 2B `counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts`
- `apps/web/src/components/counter/QboSettingsCard.tsx`
- `apps/web/src/components/counter/CounterShell.tsx`
- `apps/web/src/components/counter/OnboardingBanner.tsx`
- `apps/web/src/app/(counter)/counter/page.tsx`
- `apps/web/src/app/(counter)/counter/settings/page.tsx`
- `apps/web/src/app/(counter)/counter/onboarding/page.tsx`

### 6.1 `apps/web/src/lib/api-client.ts`
Add `onboardingApi`:
- `getState: () => apiFetch<OnboardingStateResponse>('/v1/onboarding/state')`
- `updateState: (body: UpdateOnboardingStateRequest) => apiFetch<OnboardingStateResponse>('/v1/onboarding/state', { method: 'PATCH', body })`
- `applyStarterPacks: (body?: ApplyStarterPacksRequest) => apiFetch<ApplyStarterPacksResponse>('/v1/onboarding/starter-packs', { method: 'POST', body: body ?? {} })`
- `complete: () => apiFetch<OnboardingStateResponse>('/v1/onboarding/complete', { method: 'POST', body: {} })`
- `reset: () => apiFetch<OnboardingStateResponse>('/v1/onboarding/reset', { method: 'POST', body: {} })`

### 6.2 `apps/web/src/components/counter/QboSettingsCard.tsx`
Add optional props without changing existing `/counter/settings` behavior:
```ts
export function QboSettingsCard({
  summary,
  onChanged,
  returnTo = '/counter/settings',
  onBeforeOAuthRedirect,
}: {
  summary?: ShopIntegrationSummary;
  onChanged: () => Promise<void> | void;
  returnTo?: string;
  onBeforeOAuthRedirect?: () => Promise<void> | void;
})
```
In `handleConnect()`, call `await onBeforeOAuthRedirect?.()` before `qboApi.startOAuth({ environment, return_to: returnTo })`. All existing `data-testid`s (`integration-card-quickbooks`, `qbo-connect-btn`, `qbo-fetch-accounts-btn`, `qbo-coa-select-*`, etc.) stay intact.

### 6.3 `apps/web/src/components/counter/OnboardingBanner.tsx` & `/counter/page.tsx`
- **`OnboardingBanner.tsx` (`data-testid="z61-onboarding-banner"`):**
  - Uses `useCounterShell()` to verify `session` is authenticated and `session.activeShop.role_code === 'OWNER' || session.activeShop.role_code === 'MANAGER'`.
  - Fetches `onboardingApi.getState()` on mount; renders **only** when `!state.is_complete && !state.is_dismissed`.
  - Never blocks `/counter` dispatch interactions, never covers `counter-sidebar`, and uses semantic `--bg-surface`, `--border-strong`, `--accent-solid`, `--text-primary`, `--text-secondary` tokens (full `daylight` + `underlift` contrast).
  - Elements & `data-testid`s:
    - Progress counter (`tabular-nums`): e.g. `Shop Setup: 2 of 7 steps ready (29%)`
    - Primary CTA link to `/counter/onboarding`: `data-testid="onboarding-banner-continue"` (`Continue Setup`)
    - Dismiss button (`min-h-[36px] sm:min-h-[40px]`, `min-h-[44px]` on narrow): `data-testid="onboarding-banner-dismiss"` (`Dismiss`) calling `onboardingApi.updateState({ dismissed: true })` and hiding cleanly.
- **`apps/web/src/app/(counter)/counter/page.tsx`:**
  - Mount `<OnboardingBanner />` directly inside the main container above/below the header toolbar without altering `counter-sidebar` or `dispatch-summary-strip` behavior (`stage10-v18.spec.ts` L344–348 remains 100% green).

### 6.4 `CounterShell.tsx` & `/counter/settings/page.tsx`
- **`CounterShell.tsx`:**
  - Import `ListChecks` from `lucide-react`.
  - Add `/counter/onboarding` -> `'Shop Setup Wizard'` in `sectionLabel`.
  - Add `{ href: '/counter/onboarding', label: 'Setup Wizard', shortcut: null, active: pathname.startsWith('/counter/onboarding'), Icon: ListChecks, testId: 'nav-onboarding' }` in `shopOfficeLinks`.
- **`apps/web/src/app/(counter)/counter/settings/page.tsx`:**
  - Add a clean **Setup Wizard Launcher** button (`data-testid="settings-launch-onboarding-btn"`) in the page header bar alongside `Reload`: navigates to `/counter/onboarding` (and if onboarding was previously completed/dismissed, offers a 1-click **"Re-open Setup Wizard"** button `data-testid="settings-reset-onboarding-btn"` calling `onboardingApi.reset()` then navigating to `/counter/onboarding`).

### 6.5 `Z61` 7-Step Wizard (`apps/web/src/app/(counter)/counter/onboarding/page.tsx`)
Outer root: `data-testid="z61-onboarding-wizard"`.

#### Responsive & A11y Layout
- **Desktop (`>=1024px`, `VP-DESKTOP` `1440px`):** Two-column master-detail layout:
  - Left sticky rail (`w-[280px] shrink-0`): `<nav aria-label="Onboarding steps"><ol>` displaying all 7 steps (`data-testid="onboarding-step-nav-${stepId}"`) with step number, title, estimated time, and WCAG 1.4.1 icon+text status pill (`Done` / `Current` / `Skipped` / `Pending`) and `aria-current="step"`.
  - Right workspace (`flex-1 min-w-0`): Active step card + sticky action footer (`Back`, `Skip for now`, `Save & Continue`).
- **Tablet (`720px`, `VP-TABLET`) & Foldable (`344px`, `VP-NARROW`):**
  - Compact sticky top progress header (`Step N of 7 · X%`) with `48px` **`All Steps`** toggle button (`data-testid="onboarding-mobile-steps-toggle"`, `aria-expanded`) that opens an accessible vertical step-list drawer/panel so `344px` screens never wrap 7 horizontal pills or overflow `0px`.
  - Form inputs stack cleanly (`grid-cols-1 sm:grid-cols-2`), all interactive buttons/toggles maintain `min-h-[48px]` on `< sm`, and `h2` (`tabIndex={-1}`, `data-testid="onboarding-step-heading"`) receives programmatic focus whenever `currentStep` changes.
- **Role Guard:** If signed-in user is not `OWNER` or `MANAGER`, display a friendly read-only checklist notice (`data-testid="onboarding-rbac-readonly"`) explaining that only a Shop Owner or Manager can modify onboarding settings.

#### 7-Step Content & Exact `data-testid` Contract

1. **Step 1 — `shop_profile` (`Shop Identity & Compliance`):**
   - Inputs: Shop Name (`data-testid="onboarding-shop-name"`), Phone (`data-testid="onboarding-shop-phone"`), Address (`data-testid="onboarding-shop-address"`), State Code (`data-testid="onboarding-state-code"`), Compliance Profile (`data-testid="onboarding-compliance-profile"`), Timezone (`data-testid="onboarding-timezone"`), optional Logo upload + collapsible Compliance & RO/Invoice Offset section (`ro_number_offset`, `invoice_number_offset`, `state_reg_number`, `epa_number`).
   - `Save & Continue` persists via `settingsApi.updateSettings({ shop: ... })` + `onboardingApi.updateState({ mark_completed: ['shop_profile'], current_step: 'rates_and_jobs' })`.

2. **Step 2 — `rates_and_jobs` (`Rates, Markup & Canned Jobs`):**
   - Inputs: Hourly Labor Rate `$` (`data-testid="onboarding-labor-rate"`), Sales Tax `%` (`data-testid="onboarding-tax-rate"`), and **"Parts taxable, Labor non-taxable"** toggle.
   - **Starter Pack Panel (`data-testid="z61-starter-pack-card"`):**
     - Displays the 5-tier `COMPOUND_GRADUATED` markup curve preview (`3.00x` -> `1.67x`, `40.00%` min GP floor) with live example pricing (`tabular-nums`) and the 6 canned job badges (`OIL-SYN`, `DIAG-CHK`, `BRK-FRT`, `TIRE-ROT`, `BATT-SVC`, `AC-SERV`).
     - Primary 1-click button: `data-testid="onboarding-apply-starter-packs-btn"` (`Install Industry Parts Matrix & 6 Canned Jobs`).
     - Status pill (`role="status"`, `data-testid="onboarding-starter-packs-status"`): shows created/skipped counts cleanly on first click and repeat clicks.
   - `Save & Continue` saves rate/tax via `settingsApi.updateSettings(...)` and advances to `team_and_schedule`.

3. **Step 3 — `team_and_schedule` (`Hours, Bays & Team`):**
   - Quick hours preset buttons (`Mon–Fri 8:00–17:00`, `Mon–Sat + Sat Half-Day`) + 7-day inputs (`business_hours`), Service Bays CSV/chip editor (`data-testid="onboarding-bay-labels"`), and read-only active Team Roster list (`GET /v1/team`) with a `$0 / seat` badge and link to `/counter/scheduler`.
   - `Save & Continue` saves `bay_labels_jsonb` + `business_hours_jsonb` via `settingsApi.updateSettings` & `schedulerApi.updateBusinessHours`, marks `team_and_schedule` complete, advances to `accounting_and_payments`.

4. **Step 4 — `accounting_and_payments` (`QuickBooks & Payments`):**
   - Embeds `<QboSettingsCard returnTo="/counter/onboarding?step=accounting_and_payments" onBeforeOAuthRedirect={...} onChanged={...} />`.
   - Reads `?step=accounting_and_payments` and `?qbo=connected` / `?qbo=error&reason=...` on mount, renders `data-testid="onboarding-qbo-banner"` (`role="status"` / `role="alert"`), and cleans transient `qbo`/`reason` query params via `window.history.replaceState` while keeping `?step=accounting_and_payments`.
   - Includes a collapsible **Optional Stripe / Twilio BYO Keys** drawer and a clear **Cash / Check / External Terminal Ready** confirmation badge.

5. **Step 5 — `parts_and_repair_data` (`Parts & Repair Data`):**
   - Shows active free NHTSA vPIC VIN Decode, NHTSA Safety Recalls / TSBs, and Shop FSM Manuals badges.
   - Single input for Repair Data Deep-Link Template (`data-testid="onboarding-repair-data-template"`) with preset placeholder chips (`{vin}`, `{year}`, `{make}`, `{model}`) + collapsible BYO Wholesale Parts (`partstech`, `worldpac`, `nexpart`) & Commercial Labor Data (`motor_daas`, `autodata`, `haynespro`) credential quick-save + link to `/counter/repair-info`.

6. **Step 6 — `data_migration` (`Import Old Shop Data`):**
   - Competitor source selector (`AUTO`, `TEKMETRIC`, `SHOPMONKEY`, `SHOP_WARE`, `AUTOLEAP`, `MITCHELL1`, `RO_WRITER`, `CSV_JSON`), CSV file input / textarea (`data-testid="onboarding-import-csv-input"`), **Load Sample CSV** button (`data-testid="onboarding-import-sample-btn"`), **Run Dry-Run Preview** (`data-testid="onboarding-import-dryrun-btn"` -> shows `data-testid="onboarding-import-preview"` with `Customers New`, `Deduped`, `Vehicles New`, `Legacy ROs`), and **Commit Import** (`data-testid="onboarding-import-commit-btn"`).
   - Explicit **`Skip for now`** (`data-testid="onboarding-skip-step-btn"`) and link to `/counter/import`.

7. **Step 7 — `launch_ready` (`Review & Launch Counter`):**
   - 7-step readiness scorecard (`data-testid="onboarding-review-scorecard"`) showing live `Done` / `Skipped` / `Pending` status per step with 1-click `Edit` jump buttons + `tabular-nums` shop readiness summary (Labor Rate, Parts GP Floor, Canned Jobs, Bays, QBO Status, Customers/Vehicles).
   - Primary CTA: **`Complete Setup & Launch Counter`** (`data-testid="onboarding-complete-btn"`) -> calls `onboardingApi.complete()` and navigates to `/counter`.

Shared footer controls across steps 1–6:
- `Back` (`data-testid="onboarding-back-btn"`)
- `Skip for now` (`data-testid="onboarding-skip-btn"`, available on steps 3–6)
- `Save & Continue` (`data-testid="onboarding-next-btn"`)

---

## 7. Stage 3 & Gate 2 Verification Criteria (`qa-security-verifier`)

### 7.1 RLS & `EXPLAIN ANALYZE` Proofs
- **`tests/rls/rls-penetration.test.ts`:**
  - Verify `relrowsecurity = true` and `relforcerowsecurity = true` on `public.shop_onboarding_state`.
  - Verify `om_portal` `SELECT` on `shop_onboarding_state` fails with SQLSTATE `42501`.
  - Verify cross-tenant `SELECT` returns `0` rows and cross-tenant `INSERT` / `UPDATE` with Shop B `shop_id` inside Shop A transaction fails with SQLSTATE `42501`.
  - Verify `seedTwoShops()` Shop A baseline (`1` customer, `100` ROs, `210` line items) remains untouched.
- **`tests/rls/explain-latency.test.ts`:**
  - Run `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` `< 15 ms` with **zero `Seq Scan`** on:
    - `shop_onboarding_state` primary-key lookup by `shop_id` (`shop_onboarding_state_pkey`)
    - `shop_onboarding_state` incomplete lookup (`idx_shop_onboarding_state_incomplete` with `WHERE completed_at IS NULL AND dismissed_at IS NULL`).

### 7.2 Full-Stack Playwright E2E & Visual Matrix (`tests/e2e/stage18-v116.spec.ts`)
1. **Counter Banner & Wizard Launch:**
   - Sign in as Shop Owner -> land on `/counter` -> verify `z61-onboarding-banner` is visible without blocking dispatch board -> click `onboarding-banner-continue` -> land on `/counter/onboarding` (`z61-onboarding-wizard`).
2. **7-Step End-to-End Walkthrough:**
   - Step 1 (`shop_profile`): update shop phone/address -> `onboarding-next-btn`.
   - Step 2 (`rates_and_jobs`): click `onboarding-apply-starter-packs-btn` -> verify `z61-starter-pack-card` status confirms 6 canned jobs + 5-tier parts matrix installed; click again to verify idempotency (`0` duplicates, `6` skipped) -> `onboarding-next-btn`.
   - Step 3 (`team_and_schedule`): verify hours & bay labels save -> `onboarding-next-btn`.
   - Step 4 (`accounting_and_payments`): configure mock BYO QBO keys in embedded `QboSettingsCard`, click `qbo-connect-btn`, intercept Intuit authorize URL and navigate to `/api/v1/accounting/qbo/oauth/callback?code=...&state=...&realmId=...` -> verify browser lands back at `/counter/onboarding?step=accounting_and_payments&qbo=connected` with `onboarding-qbo-banner` and `Connected` badge -> `onboarding-next-btn`.
   - Step 5 (`parts_and_repair_data`): enter `repair_data_url_template` -> `onboarding-next-btn`.
   - Step 6 (`data_migration`): click `onboarding-import-sample-btn` -> `onboarding-import-dryrun-btn` -> verify `onboarding-import-preview` -> skip or commit -> `onboarding-next-btn`.
   - Step 7 (`launch_ready`): verify `onboarding-review-scorecard`, click `onboarding-complete-btn` -> redirect to `/counter` -> verify `z61-onboarding-banner` is hidden.
3. **Settings Launcher, Reset & Banner Dismiss:**
   - Navigate to `/counter/settings` -> click `settings-reset-onboarding-btn` -> return to `/counter/onboarding` -> navigate to `/counter` -> verify `z61-onboarding-banner` reappears -> click `onboarding-banner-dismiss` -> reload `/counter` and verify banner remains dismissed.
4. **Responsive & Contrast Sweeps (`daylight` & `underlift`):**
   - Assert **`0px` horizontal overflow** (`scrollWidth <= clientWidth`) and **`0` `axe-core` `color-contrast` violations** across `1440px` (`VP-DESKTOP`), `720px` (`VP-TABLET`), and `344px` (`VP-NARROW`) on `/counter/onboarding` (both Light & Dark modes) and `/counter` with `z61-onboarding-banner` visible.

### 7.3 `Z61` 1:1 Screenshot Deliverables
1. `Z61-ONBOARDING-BANNER.png` — 1:1 locator closeup of `z61-onboarding-banner` on `/counter`.
2. `Z61-ONBOARDING-WIZARD.png` — 1:1 locator closeup of `z61-onboarding-wizard` (7-step rail + active workspace).
3. `Z61-ONBOARDING-STARTER-PACK.png` — 1:1 locator closeup of `z61-starter-pack-card` (5-tier markup curve + 6 canned jobs).
4. `full-onboarding-daylight.png` & `full-onboarding-underlift.png` — `1440×900` full-page captures in Light & Dark modes.
5. `full-onboarding-tablet-daylight.png` (`720×1024`) & `full-onboarding-narrow-daylight.png` (`344×882`) — responsive layout captures.

### 7.4 Gate 2 Hygiene & Regression Checklist
- `pnpm typecheck` (all packages pass)
- `pnpm build` (all apps build cleanly)
- `pnpm test` (unit + `apps/api/tests/v116.test.ts` + `v115.test.ts` + `v113.test.ts` pass)
- `pnpm --filter @openmechanic/rls-tests test` (all RLS + `< 15 ms` `EXPLAIN ANALYZE` proofs pass)
- `pnpm --filter @openmechanic/e2e test:e2e` (all specs including `stage10-v18.spec.ts` and `stage18-v116.spec.ts` pass)
- **`DEBRAND_CLEAN`:** `rg -rn -i` against banned demo strings across `apps/web/src`, `apps/api/src`, `apps/worker/src`, `apps/adapters/src`, `packages/contracts/src`, `packages/db/src/data`, `docs/plan/10-v116-onboarding-wizard-plan.md`, `docs/research/13-shop-onboarding-wizard.md`, and `tests/` returns **0 matches**.
