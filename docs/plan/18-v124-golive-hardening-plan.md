# OpenMechanic V1.24 Architecture & Implementation Plan: Real-Shop Go-Live Hardening & Production Readiness Suite (`v0.24.0` / `Z69`)

> **Owner:** V1.24 Architect (`@v124-architect`)  
> **Target Release:** OpenMechanic V1.24 (`v0.24.0`)  
> **Stage:** V1.24 Stage 1 Strategic Architecture & Contract Freeze (Gate 1 Target)  
> **Reference Codebase Inspected:**
> - [apps/api/src/routes/backups.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/backups.ts)
> - [apps/api/src/routes/import.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/import.ts)
> - [apps/api/src/routes/print.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/print.ts)
> - [apps/api/src/routes/integrations.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/integrations.ts)
> - [apps/api/src/routes/accounting-sync.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/accounting-sync.ts)
> - [apps/api/src/routes/onboarding.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/onboarding.ts)
> - [apps/api/src/routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts)
> - [apps/api/src/config.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/config.ts)
> - [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts)
> - [apps/api/src/events.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/events.ts)
> - [packages/contracts/src/crypto.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/crypto.ts)
> - [packages/contracts/src/nhtsa.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/nhtsa.ts)
> - [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts)
> - [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts)
> - [packages/db/src/migrate.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/migrate.ts)
> - [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts)
> - [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [packages/db/migrations/0005_retention_booking_and_backups.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0005_retention_booking_and_backups.sql)
> - [packages/db/migrations/0022_kiosk_loaners_and_shuttle.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0022_kiosk_loaners_and_shuttle.sql)
> - [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx)
> - [apps/web/src/app/(counter)/counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx)
> - [apps/web/src/app/(counter)/counter/onboarding/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/onboarding/page.tsx)
> - [apps/web/src/app/(counter)/counter/ro/[id]/receipt/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/ro/[id]/receipt/page.tsx)
> - [apps/web/src/app/(counter)/counter/ro/[id]/sticker/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/ro/[id]/sticker/page.tsx)
> - [apps/android/app/build.gradle.kts](file:///Users/zacharyzell/OpenMechanic/apps/android/app/build.gradle.kts)

---

## 1. Executive Summary & V1.24 Invariants

OpenMechanic V1.24 (`v0.24.0`, UI milestone `Z69`) delivers the **Real-Shop Go-Live Hardening & Production Readiness Suite** so independent auto repair shops switching from legacy shop management systems or launching on day one can verify database/RLS health, prove encrypted backup restorability, dry-run CSV migrations with zero writes, calibrate thermal printers/stickers/key tags, and inspect integration pre-flight statuses without exposing secrets:

1. **PostgreSQL 17 Schema, `22P02`-Safe `FORCE RLS` & Seed (`0024_golive_backup_and_diagnostics.sql` + `packages/db/src/schema.ts` + `packages/db/src/seed.ts`):**
   - Adds `public.backup_verification_drills` (`id`, `shop_id`, `backup_job_id`, `encryption_algo`, `sha256_checksum`, `verified_table_counts_jsonb`, `restore_duration_ms`, `status` `PASSED | FAILED`, `error_summary`, `run_by_user_id`, `verified_at`).
   - Adds `public.golive_readiness_checks` (`id`, `shop_id`, `overall_status` `READY | WARNINGS | BLOCKED`, `score_pct`, `checks_jsonb`, `run_by_user_id`, `created_at`).
   - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` policy using the established UUID-regex `CASE` guard so non-UUID `app.current_shop_id` values like `'portal_guest'` or `''` never raise `22P02` and always fail closed), `REVOKE ALL FROM PUBLIC, om_portal`, and 5 `< 15 ms` composite/partial indexes (`0` `Seq Scan`).
   - **Zero `seedTwoShops()` Edits:** `0` diff lines in `seedTwoShops()`. Adds standalone idempotent `seedV124GoLiveDemo(poolOrClient, seed?)` (invoked from `seedGenuineMotorsDemoExtras`) seeding 1 `PASSED` AES-256-GCM verification drill and 1 baseline readiness snapshot for Shop A (`Genuine Motors`).
2. **Strict Contracts & Pure Readiness / CSV Dry-Run Logic (`packages/contracts/src/v124.ts`, `packages/finance/src/golive.ts`):**
   - Pure Zod `.strict()` DTOs and request/response schemas in `packages/contracts/src/v124.ts`.
   - Pure deterministic domain logic in `packages/finance/src/golive.ts`:
     - `computeGoLiveReadinessScore(checks)` computing exact integer `score_pct` (`0..100`) and `overall_status` (`READY | WARNINGS | BLOCKED`).
     - `analyzeCsvDryRunRows({ dataset, csvText, existingRecords })` normalizing, validating, and deduping `CUSTOMERS`, `VEHICLES` (reusing `normalizeVin` + `validateVinCheckDigit` from `@openmechanic/contracts`), and `PARTS` (integer-cent decimal string parsing without IEEE-754 float drift) against both intra-CSV rows and existing shop records with zero DB writes.
3. **Disjoint Backend API (`apps/api/src/routes/golive.ts`) & Web UI (`Z69`):**
   - Endpoints:
     - `GET /v1/golive/readiness` (live DB migration `_schema_migrations` `0024` head check, `FORCE RLS` verification, media storage writability probe, shop/tax/labor/parts/canned-job configuration audit, backup recency/drill status, print header readiness, and zero-secret integration metadata pre-flight).
     - `POST /v1/golive/backup-drill` (**in-memory read-only** AES-256-GCM `encryptTenantSecret` -> `SHA-256` ciphertext digest -> `decryptTenantSecret` -> JSON parse & exact per-table row count verification, with optional `simulate_tamper` verification; zero mutations to operational tables and zero plaintext/ciphertext backup persistence).
     - `POST /v1/golive/import-dry-run` (`CUSTOMERS | VEHICLES | PARTS` zero-write preview + duplicate detection).
     - `GET /v1/golive/print-calibration/:format` (`thermal_80mm | oil_sticker | key_tag`).
   - Web UI: `/counter/go-live` (`Go-Live Readiness`, `data-testid="nav-golive"` in `CounterShell.tsx`, plus cross-links from `/counter/settings` and `/counter/onboarding`) with Readiness Scorecard + deep-link Fixes, 1-Click Backup Drill + History, CSV Dry-Run Validator (file upload or paste), Hardware Print Calibration Bench, and Integrations Pre-Flight cards.
4. **Stage 3 QA, Android `1.24.0`/`12400` Bump & `v0.24.0` Release Checklist:**
   - `tests/rls/` penetration (`42501` `om_portal`, `22P02`-safe `om_app`) and `< 15 ms` `EXPLAIN ANALYZE` (`0` `Seq Scan`).
   - Playwright E2E `tests/e2e/stage26-v124.spec.ts` with Light (`daylight`) & Dark (`underlift`) full `@axe-core/playwright` (`0` violations), `0px` horizontal overflow at `1440px`/`720px`/`344px`, and 6 `Z69-*.png` 1:1 visual close-ups.
   - Android `apps/android/app/build.gradle.kts` bump to `versionName = "1.24.0"` / `versionCode = 12400` + unit tests, `docs/CROSS-PLATFORM.md` Section 24, `DEBRAND_CLEAN`, and `NO_SECRET_LITERALS`.

### Anti-Regression Guardrails
- **Zero `seedTwoShops()` Edits:** `0` diff lines inside `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts).
- **Zero Breaking Enum Changes:** Do not modify `RoleCodeValues` (`6` canonical roles), `IdempotencyScopeValues` (`11` scopes), or `InventoryMovementTypeValues` in [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts).
- **Strict Zero-Write Invariants:** `POST /v1/golive/backup-drill` MUST NOT `INSERT`/`UPDATE`/`DELETE` any operational table (`customers`, `vehicles`, `repair_orders`, `invoices`, `inventory_items`, `canned_jobs`, `vendors`, `shops`), and `POST /v1/golive/import-dry-run` MUST perform zero writes (`INSERT`/`UPDATE`/`DELETE`) anywhere.
- **Zero Secret Leakage:** Never read or return `users.password_hash`, `shop_integrations.encrypted_config_jsonb`, raw OAuth tokens, raw API keys, or encryption keyring material in any `/v1/golive/*` response, `audit_logs` payload, or `backup_verification_drills` row.
- **`TECH` `403` RBAC:** Every `/v1/golive/*` endpoint rejects `TECH` with `403`, and `CounterShell.tsx` hides `nav-golive` for `TECH` while `/counter/go-live` renders an inline `403` Access Restricted card (`z69-golive-forbidden`) if visited directly by a `TECH`.
- **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero legacy brand strings or secret literals anywhere.

---

## 2. Stage 2A: Migration `0024_golive_backup_and_diagnostics.sql`, Drizzle Schema & Seed

**Target Files (`db-builder`):**
- `packages/db/migrations/0024_golive_backup_and_diagnostics.sql`
- `packages/db/src/schema.ts` (append Section `31. V1.24 Real-Shop Go-Live Hardening & Production Readiness` + export in `schema`)
- `packages/db/src/seed.ts` (add `seedV124GoLiveDemo` ONLY; invoke from `seedGenuineMotorsDemoExtras`; **`0` diff lines in `seedTwoShops()`**)
- `packages/db/src/client.test.ts` (assert Drizzle `getTableName` exports for `backupVerificationDrills` and `goliveReadinessChecks`)

### 2.1 Exact Migration SQL (`packages/db/migrations/0024_golive_backup_and_diagnostics.sql`)

```sql
-- OpenMechanic V1.24 Migration: Real-Shop Go-Live Hardening & Production Readiness
-- Adds backup_verification_drills and golive_readiness_checks with strict 22P02-safe
-- ENABLE + FORCE ROW LEVEL SECURITY (om_app only), REVOKE ALL FROM PUBLIC/om_portal,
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
```

### 2.2 Drizzle Schema Additions (`packages/db/src/schema.ts`)

Append Section `31. V1.24 Real-Shop Go-Live Hardening & Production Readiness` to [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts) and include both tables in the `schema` export:
- `backupVerificationDrills = pgTable('backup_verification_drills', ...)` mapping `id`, `shopId`, `backupJobId` (referencing `shopBackupSnapshots.id`, `onDelete: 'set null'`), `encryptionAlgo`, `sha256Checksum`, `verifiedTableCountsJsonb`, `restoreDurationMs`, `status`, `errorSummary`, `runByUserId`, `verifiedAt`.
- `goliveReadinessChecks = pgTable('golive_readiness_checks', ...)` mapping `id`, `shopId`, `overallStatus`, `scorePct`, `checksJsonb`, `runByUserId`, `createdAt`.
- Assert `getTableName(backupVerificationDrills) === 'backup_verification_drills'` and `getTableName(goliveReadinessChecks) === 'golive_readiness_checks'` in [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts).

### 2.3 Standalone Idempotent Demo Seed (`seedV124GoLiveDemo`)

**Invariant:** `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST have **`0` diff lines**.

Add `export interface SeedV124GoLiveDemoResult` and `export async function seedV124GoLiveDemo(poolOrClient: Pool | PoolClient, seed?: Partial<SeedResult>): Promise<SeedV124GoLiveDemoResult>` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), and invoke `await seedV124GoLiveDemo(pool, seed);` at the end of `seedGenuineMotorsDemoExtras(pool, seed)`.

`seedV124GoLiveDemo` idempotently seeds for Shop A (`Genuine Motors`):
1. **Resolving Shop A & Actor (`owner@multishop.local` or fallback `advisor@shopa.local`):**
   - Queries `shopAId` (`ORDER BY created_at ASC LIMIT 1` if `seed?.shopAId` omitted) and `runByUserId` (`seed?.multiShopOwnerId ?? owner@multishop.local ?? seed?.advisorAId`).
2. **1 Passed AES-256-GCM Backup Verification Drill (`backup_verification_drills`):**
   - Counts live Shop A rows across `customers`, `vehicles`, `repair_orders`, `invoices`, `inventory_items`, `canned_jobs`, `vendors`.
   - Inserts 1 `PASSED` drill row (`WHERE NOT EXISTS (SELECT 1 FROM public.backup_verification_drills WHERE shop_id = $1)`) with `encryption_algo = 'AES-256-GCM'`, deterministic 64-char hex `sha256_checksum` (`SHA-256` of seeded summary marker), `verified_table_counts_jsonb`, `restore_duration_ms = 14`, `status = 'PASSED'`, `error_summary = NULL`, `run_by_user_id`.
3. **1 Baseline Go-Live Readiness Snapshot (`golive_readiness_checks`):**
   - Inserts 1 baseline readiness snapshot (`WHERE NOT EXISTS (SELECT 1 FROM public.golive_readiness_checks WHERE shop_id = $1)`) with `overall_status = 'WARNINGS'`, `score_pct = 86`, and `checks_jsonb` containing structured diagnostic items (`database_migration_head`, `rls_isolation`, `storage_writability`, `shop_compliance_profile`, `pricing_and_tax`, `backup_verification_drill`, `print_calibration_ready`, `integrations_preflight`).

---

## 3. Stage 2A Contracts (`packages/contracts/src/v124.ts`) & Pure Go-Live Domain Engine (`packages/finance/src/golive.ts`)

### 3.1 Contracts (`packages/contracts/src/v124.ts` & `packages/contracts/src/index.ts`)

Export `export * from './v124.js';` in [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts) (leaving [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts) untouched). Define strict `.strict()` Zod schemas:
- **Enums / Literals:**
  - `GoLiveOverallStatusValues = ['READY', 'WARNINGS', 'BLOCKED'] as const`
  - `GoLiveCheckStatusValues = ['PASS', 'WARN', 'FAIL'] as const`
  - `GoLiveCheckCategoryValues = ['DATABASE', 'BACKUP', 'SHOP_CONFIG', 'FINANCE_TAX', 'PRINTING', 'INTEGRATIONS', 'SECURITY'] as const`
  - `BackupDrillStatusValues = ['PASSED', 'FAILED'] as const`
  - `CsvDryRunDatasetValues = ['CUSTOMERS', 'VEHICLES', 'PARTS'] as const`
  - `PrintCalibrationFormatValues = ['thermal_80mm', 'oil_sticker', 'key_tag'] as const`
- **Readiness & Backup Drill DTOs:**
  - `GoLiveReadinessCheckItemSchema`: `{ key, category, label, status, blocking, detail, fix_href, fix_label }`
  - `IntegrationPreflightItemSchema`: `{ provider, label, category, configured, is_active, status ('CONFIGURED'|'INACTIVE'|'UNCONFIGURED'), masked_preview, last_verified_at, fix_href }` (**strictly zero secret/token/key fields**)
  - `BackupVerificationDrillDtoSchema`: `{ id, shop_id, backup_job_id, encryption_algo, sha256_checksum, verified_table_counts, restore_duration_ms, status, error_summary, run_by_user_id, verified_at }`
  - `GoLiveReadinessResponseSchema`: `{ shop_id, shop_name, migration_head, rls_enforced_tables, storage_backend, storage_writable, overall_status, score_pct, pass_count, warning_count, blocking_count, checked_at, snapshot_id, checks, latest_backup_drill, backup_drill_history, integrations_preflight }`
  - `RunBackupDrillBodySchema`: `{ label?: string, backup_job_id?: UuidSchema, simulate_tamper?: boolean }` (default `simulate_tamper: false`)
  - `RunBackupDrillResponseSchema`: `{ drill: BackupVerificationDrillDto, in_memory_only: z.literal(true), encrypted_envelope_meta: { version: z.literal(1), algorithm: z.literal('aes-256-gcm'), encryption_key_id: z.string(), aad: z.string(), ciphertext_byte_size: z.number().int().nonnegative() } }`
- **CSV Dry-Run DTOs:**
  - `CsvDryRunBodySchema`: `{ dataset: CsvDryRunDatasetSchema, csv_text: z.string().min(1).max(2_000_000), source_hint: z.string().trim().max(64).optional() }`
  - `CsvDryRunIssueSchema`: `{ row_number, severity ('ERROR'|'WARNING'), code, field, message }`
  - `CsvDryRunDuplicateSchema`: `{ row_number, match_source ('INTRA_CSV'|'EXISTING_DB'), match_key, field, existing_id: UuidSchema.nullable() }`
  - `CsvDryRunPreviewRowSchema`: `{ row_number, status ('VALID'|'WARNING'|'ERROR'), is_duplicate, normalized: z.record(z.string(), z.unknown()) }`
  - `CsvDryRunResponseSchema`: `{ dry_run: z.literal(true), dataset, detected_headers, total_rows, valid_rows, warning_rows, error_rows, duplicate_count, existing_db_duplicates, intra_csv_duplicates, issues, duplicates, preview_rows }`
- **Print Calibration DTO:**
  - `PrintCalibrationPayloadSchema`: `{ format, label, dimensions_mm, dimensions_in, shop_header: { name, phone, address, state_reg_label, state_reg_number, epa_number, public_slug }, sample_payload: z.record(z.string(), z.unknown()), calibration_marks: z.array(z.string()), printer_profile_hints: z.array(z.string()), generated_at }`

### 3.2 Pure Readiness Scoring & CSV Dry-Run Analyzer (`packages/finance/src/golive.ts`)

Export from `packages/finance/src/golive.ts` and re-export in [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts):

1. **`computeGoLiveReadinessScore(checks: readonly GoLiveCheckScoreInput[]): GoLiveReadinessScoreResult`**
   - Pure deterministic integer-weight scorer (`weight` defaults to `10` if omitted; rejects negative weights via `FinanceMathError`):
     - `PASS`: earns `weight` points.
     - `WARN`: earns `Math.floor(weight / 2)` points (`50%` credit).
     - `FAIL`: earns `0` points.
   - `scorePct`: if `totalWeight === 0`, returns `0`; otherwise integer half-up `Math.round((earnedWeight * 100) / totalWeight)` clamped `[0, 100]`.
   - `overallStatus`:
     - `'BLOCKED'` if `checks.length === 0`, `blockingCount > 0`, or any check has `status === 'FAIL'`.
     - `'WARNINGS'` if zero `'FAIL'` checks and `warningCount > 0`.
     - `'READY'` if all checks have `status === 'PASS'`.
2. **`analyzeCsvDryRunRows(input: AnalyzeCsvDryRunInput): AnalyzeCsvDryRunOutput`**
   - Pure RFC-4180 CSV parser (BOM strip, quoted cell + `""` escape handling, CRLF/LF normalization, max row guard, case-insensitive/punctuation-stripped header mapping supporting Tekmetric, Shopmonkey, Mitchell 1, Shop-Ware, AutoLeap, R.O. Writer, and generic OpenMechanic headers).
   - Pure normalization + validation + deduplication with **zero I/O or DB mutation**:
     - **`CUSTOMERS`:**
       - Maps `first_name` / `last_name` / `Customer Name` / `Cust Name` / `company_name`; splits combined full name when `first_name`+`last_name` are absent.
       - Normalizes phone to E.164 (`+1XXXXXXXXXX` for 10-digit North American numbers, `+<digits>` for 11–15 digits) and email (`trim().toLowerCase()`).
       - Errors: missing customer/company name (`MISSING_NAME`), malformed email (`INVALID_EMAIL`), missing both phone and email (`MISSING_CONTACT`). Warnings: unparseable/short phone (`INVALID_PHONE`).
       - Duplicates (`INTRA_CSV` and `EXISTING_DB`): matches normalized `email` and normalized `phone_e164` against `existingCustomers` and prior rows in the CSV.
     - **`VEHICLES`:**
       - Normalizes VIN via `normalizeVin` from `@openmechanic/contracts`.
       - Validates 17-char alphanumeric format excluding `I`/`O`/`Q` (`INVALID_VIN_FORMAT` -> `ERROR`) and ISO 3779 check digit via `validateVinCheckDigit` (`INVALID_VIN_CHECK_DIGIT` -> `ERROR` when VIN length is 17 and check digit fails); validates `year` integer in `[1900, currentYear + 2]`; requires either a valid/supplied `vin` or `make`+`model` (`MISSING_VEHICLE_IDENTITY` -> `ERROR`).
       - Duplicates (`INTRA_CSV` and `EXISTING_DB`): matches normalized `vin` (and normalized `license_plate` when VIN is absent) against `existingVehicles` and prior rows.
     - **`PARTS`:**
       - Normalizes `sku` (`trim().toUpperCase()`), `description`, `brand`, `bin_location`, `category`.
       - Parses dollar strings (e.g., `"$45.99"`, `"1,250.00"`) into exact integer cents via string decimal parsing (zero IEEE-754 float math!) and parses `qty_on_hand` / `reorder_point` numbers.
       - Errors: missing `sku` (`MISSING_SKU`), missing `description` (`MISSING_DESCRIPTION`), negative `qty_on_hand` (`NEGATIVE_QTY`), negative `unit_cost_cents` or `default_retail_cents` (`NEGATIVE_PRICE`).
       - Warnings: `default_retail_cents > 0 && default_retail_cents < unit_cost_cents` (`BELOW_COST_RETAIL`).
       - Duplicates (`INTRA_CSV` and `EXISTING_DB`): matches normalized `sku` against `existingPartSkus` and prior rows.
   - Unit tests in `packages/contracts/tests/v124.test.ts` and `packages/finance/tests/golive.test.ts`.

---

## 4. Stage 2B: Disjoint Backend API (`apps/api/src/routes/golive.ts`)

**Target Files (`api-builder`):**
- `apps/api/src/events.ts` (add `'golive.updated'` to `DomainEventType`)
- `apps/api/src/routes/golive.ts` (`registerGoLiveRoutes(app, ctx)`)
- `apps/api/src/server.ts` (register `registerGoLiveRoutes(app, ctx)`)
- `apps/api/tests/golive.test.ts`

### 4.1 Endpoints, RBAC & Security Matrix

All routes call `requireAuth(request, ctx.config)` and execute tenant queries strictly inside `runTenantTx(ctx, session.shopId, session.userId, ...)`.

| Method & Path | Allowed Roles | `TECH` / Unauthorized | Core Behavior & Invariants |
| :--- | :--- | :--- | :--- |
| `GET /v1/golive/readiness` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | `TECH` -> **`403`** | Runs read-only live checks across PG17 `_schema_migrations` (`0024_*`), `pg_class` `FORCE RLS` status, `mediaStorageDir` writability probe (temp probe file created + immediately unlinked), shop profile/compliance, tax/labor/parts matrices & canned jobs, backup recency & AES-256-GCM drill history, print header readiness, and `shop_integrations` / `qbo_sync_settings` pre-flight metadata (**never selects or returns `encrypted_config_jsonb` or secrets**). Optional `?persist=true` saves a snapshot row into `golive_readiness_checks`. |
| `POST /v1/golive/backup-drill` | `OWNER`, `MANAGER` | `TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` -> **`403`** | **In-memory read-only drill:** reads tenant operational tables (`shops`, `customers`, `vehicles`, `repair_orders`, `invoices`, `inventory_items`, `canned_jobs`, `vendors`) strictly omitting `users.password_hash` and `shop_integrations.encrypted_config_jsonb`; serializes JSON bundle; encrypts via `encryptTenantSecret(..., { keyring: ctx.config.keyring, shopId: session.shopId, entityId: 'backup-drill' })` (`AES-256-GCM`); hashes ciphertext via `SHA-256`; optionally flips a ciphertext byte in memory when `simulate_tamper: true`; decrypts via `decryptTenantSecret` & verifies schema + exact per-table record counts without mutating any operational table; inserts audit row in `backup_verification_drills` (`PASSED` or `FAILED`) + `audit_logs`. |
| `POST /v1/golive/import-dry-run` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | `TECH` -> **`403`** | **Zero-write preview:** inside `runTenantTx`, selects existing shop keys (`customers.email`/`phone_e164`, `vehicles.vin`/`license_plate`, `inventory_items.sku`) read-only, runs `analyzeCsvDryRunRows`, and returns normalized preview, validation errors/warnings, and intra-CSV + DB duplicate matches. Zero `INSERT`/`UPDATE`/`DELETE` queries. |
| `GET /v1/golive/print-calibration/:format` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` | `TECH` -> **`403`**; unknown `:format` -> **`400`** | Validates `:format IN ('thermal_80mm', 'oil_sticker', 'key_tag')`. Loads shop header (`name`, `phone`, `address`, `state_reg_label`, `state_reg_number`, `epa_number`, `public_slug`) and returns deterministic sample calibration payload, physical mm/inch dimensions, ruler calibration marks, and printer setup hints. |

### 4.2 Detailed Readiness Checks & Integration Pre-Flight Rules

`GET /v1/golive/readiness` evaluates **8 deterministic checks** (using `computeGoLiveReadinessScore`):
1. `database_migration_head` (`DATABASE`, weight `15`, blocking `true`): Verifies `_schema_migrations` includes `0024_golive_backup_and_diagnostics.sql` and `SELECT 1` succeeds.
2. `rls_tenant_isolation` (`SECURITY`, weight `15`, blocking `true`): Verifies `relrowsecurity = true AND relforcerowsecurity = true` in `pg_class` for `customers`, `vehicles`, `repair_orders`, `invoices`, `backup_verification_drills`, and `golive_readiness_checks`.
3. `storage_writability` (`DATABASE`, weight `10`, blocking `true`): For `local` media backend, ensures `path.resolve(ctx.config.mediaStorageDir, 'backups', session.shopId)` is writable via an atomic write+unlink probe; for `s3`, verifies `s3Endpoint` and `s3Bucket` are configured.
4. `shop_profile_compliance` (`SHOP_CONFIG`, weight `15`, blocking `true`): Verifies `shops.name`, `shops.phone` or `shops.address`, `shops.state_code`, and `state_reg_number` when `compliance_profile` is `'CA_BAR'`, `'FL_559'`, or `'NY_82'` (`fix_href: '/counter/settings'`).
5. `pricing_tax_matrices` (`FINANCE_TAX`, weight `15`, blocking `true`): Verifies default `tax_jurisdiction_profiles`, default `labor_matrices` (`base_rate_cents > 0`), default `parts_matrices`, and `canned_jobs` count (`WARN` if 0 canned jobs, `FAIL` if missing tax or labor matrix; `fix_href: '/counter/onboarding?step=rates_and_jobs'`).
6. `backup_verification_drill` (`BACKUP`, weight `15`, blocking `false`): `PASS` if latest `backup_verification_drills` row has `status = 'PASSED'` within 7 days; `WARN` if missing, stale (`> 7` days), or latest failed (`fix_href: '#backup-drill'`).
7. `print_hardware_headers` (`PRINTING`, weight `10`, blocking `false`): `PASS` if shop `name`, `phone`, and `address` are populated for thermal receipts, oil stickers, and key tags; `WARN` if phone/address incomplete (`fix_href: '/counter/settings'`).
8. `integrations_preflight` (`INTEGRATIONS`, weight `5`, blocking `false`): `PASS` if at least one core live integration (`twilio`, `stripe`, `quickbooks`, `plate_to_vin`, `smtp`) is `is_active = true` and configured; `WARN` otherwise (`fix_href: '/counter/settings?tab=byo_integrations'`).

For `integrations_preflight`, query ONLY metadata columns (`provider, masked_preview, account_label, is_active, last_verified_at`) from `shop_integrations` plus `qbo_sync_settings` (`coa_mapping_jsonb` key count only) across the 5 Go-Live providers: `twilio`, `stripe`, `quickbooks`, `plate_to_vin`, and `smtp`.

---

## 5. Stage 2B: Web UI (`apps/web` — `Z69`)

**Target Files (`counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `goliveApi` + TypeScript DTOs matching `packages/contracts/src/v124.ts`)
- `apps/web/src/components/counter/CounterShell.tsx`:
  - Add `sectionLabel` for `pathname.startsWith('/counter/go-live') ? 'Go-Live Readiness' : ...`.
  - Add `'Go-Live Readiness'` entry in `shopOfficeLinks` (`href: '/counter/go-live'`, `testId: 'nav-golive'`, `Icon: ShieldCheck`), visible when `session?.activeShop.role_code !== 'TECH'`.
- `apps/web/src/app/(counter)/counter/settings/page.tsx`:
  - Add a **Go-Live Readiness** link button (`data-testid="settings-golive-link"`, `href="/counter/go-live"`) in the header alongside `Setup Wizard` and inside the `backups` tab.
- `apps/web/src/app/(counter)/counter/onboarding/page.tsx`:
  - Add a **Run Go-Live Readiness & Backup Drill** cross-link (`data-testid="onboarding-golive-link"`, `href="/counter/go-live"`) in Step 7 (`launch_ready`).
- `apps/web/src/app/(counter)/counter/go-live/page.tsx`
- `apps/web/src/components/counter/golive/GoLiveHubClient.tsx`

### 5.1 Go-Live Readiness Workspace (`/counter/go-live`, `data-testid="z69-golive-hub"`)

1. **Role Guard:** If `session?.activeShop.role_code === 'TECH'`, renders an inline `403` Access Restricted card (`data-testid="z69-golive-forbidden"`) and skips `/v1/golive/*` fetches.
2. **Readiness Scorecard & Deep-Link Fixes (`data-testid="z69-readiness-scorecard"`):**
   - Hero status banner showing `overall_status` badge (`READY` / `WARNINGS` / `BLOCKED`), numeric `score_pct`% (`tabular-nums`), pass/warning/blocking counts, migration head (`0024`), RLS status (`FORCE RLS Active`), and **Re-Check Readiness** button.
   - Structured check rows grouped cleanly with status pill (`PASS` / `WARN` / `FAIL`), diagnostic detail, and contextual **Fix** `<Link>` (`fix_href`) jumping directly to `/counter/settings`, `/counter/onboarding`, or in-page anchor.
3. **1-Click AES-256-GCM Backup Drill & History (`data-testid="z69-backup-drill"`):**
   - **Run AES-256-GCM Verification Drill** primary button (`data-testid="golive-run-drill-btn"`) + optional **Simulate Tamper Check** button (`data-testid="golive-tamper-drill-btn"`) so shops/operators can prove both successful decryption and tamper rejection.
   - Displays latest drill status (`PASSED` / `FAILED`), `encryption_algo` (`AES-256-GCM`), `restore_duration_ms`, `sha256_checksum`, verified per-table row counts (`customers`, `vehicles`, `repair_orders`, `invoices`, `inventory_items`, `canned_jobs`, `vendors`), and recent drill history table/cards (`0px` overflow at `344px`).
4. **Zero-Write CSV Migration Dry-Run Validator (`data-testid="z69-csv-dry-run"`):**
   - Dataset pills (`Customers`, `Vehicles`, `Parts`), **Load Sample CSV** button (pre-loaded valid + duplicate + bad-VIN demo rows or clean sample), `<input type="file" accept=".csv,text/csv" />`, CSV `<textarea>`, and **Validate CSV (Zero Writes)** button (`data-testid="golive-dryrun-submit-btn"`).
   - Summary KPI strip (`Total Rows`, `Valid`, `Warnings`, `Errors`, `Duplicates (DB / CSV)`), itemized issues list (row #, severity, code, message), and normalized preview table (with mobile card layout below `md` for `0px` overflow at `344px`).
5. **Hardware Print Calibration Bench (`data-testid="z69-print-calibration"`):**
   - Format tabs (`80mm Thermal Receipt`, `2"x2" Oil Sticker`, `Key Tag Label`), high-contrast white physical-proportion print preview card (`data-testid="golive-calibration-preview"`) with shop header, BAR/state reg #, millimeter/inch alignment marks, and **Print Test Sheet** (`window.print()`) action.
6. **Integrations Pre-Flight Cards (`data-testid="z69-integrations-preflight"`):**
   - Responsive grid of 5 cards (`Twilio SMS`, `Stripe Terminal`, `QuickBooks Online`, `Plate-to-VIN`, `SMTP Email`) showing `CONFIGURED` / `INACTIVE` / `UNCONFIGURED` badges, `masked_preview` only (zero secrets), `last_verified_at`, and **Configure** link to `/counter/settings`.

---

## 6. Stage 3 QA, RLS/EXPLAIN `< 15 ms`, Visual Close-Ups, Android `1.24.0` & `v0.24.0` Release Checklist

### 6.1 Database RLS & EXPLAIN Latency Proofs (`tests/rls/`)
- **`tests/rls/rls-penetration.test.ts`:**
  1. Assert `backup_verification_drills` and `golive_readiness_checks` have `relrowsecurity = true` and `relforcerowsecurity = true`.
  2. Assert `om_portal` receives `42501` on `SELECT`, `INSERT`, `UPDATE`, `DELETE` on both tables.
  3. Assert `om_app` cross-shop isolation: Shop A sees only Shop A's drills/checks; Shop B sees `0` Shop A rows and receives `42501` when inserting/updating/deleting with Shop A's `shop_id`.
  4. Assert `'portal_guest'`, `'not-a-uuid'`, `''`, and unset/NULL `app.current_shop_id` never raise `22P02` and fail closed (`0` rows returned, `42501` on writes).
- **`tests/rls/explain-latency.test.ts`:**
  - Call `seedV124GoLiveDemo(pg.adminPool, pg.seed)`.
  - With `SET LOCAL enable_seqscan = off`, assert `Execution Time < 15 ms` and `0` `Seq Scan` across all 5 indexes:
    - `idx_backup_verification_drills_shop_verified`
    - `idx_backup_verification_drills_shop_status`
    - `idx_backup_verification_drills_job`
    - `idx_golive_readiness_checks_shop_created`
    - `idx_golive_readiness_checks_shop_status`

### 6.2 Unit, API & Security Tests
- **`packages/contracts/tests/v124.test.ts`:** Strict `.strict()` schema validation, `print-calibration` format enum, `CsvDryRunBodySchema` bounds, zero secret fields allowed in `IntegrationPreflightItemSchema`.
- **`packages/finance/tests/golive.test.ts`:** `computeGoLiveReadinessScore` (`READY`, `WARNINGS`, `BLOCKED`, empty array, negative weight throw) + `analyzeCsvDryRunRows` across `CUSTOMERS`, `VEHICLES`, and `PARTS` (Tekmetric/Shopmonkey/Mitchell headers, quoted commas, malformed email, ISO 3779 check-digit rejection, intra-CSV & existing-DB duplicates, dollar-to-cent parsing without float drift).
- **`apps/api/tests/golive.test.ts`:**
  - `GET /v1/golive/readiness`: verifies migration head `0024`, `FORCE RLS` flags, storage writability, masked-only integrations (`encrypted_config_jsonb`, raw keys/tokens never echoed), and `TECH` `403`.
  - `POST /v1/golive/backup-drill`: verifies `PASSED` AES-256-GCM round-trip, `SHA-256` 64-char digest, exact table counts, zero mutation to `customers`/`vehicles`/`repair_orders`/`invoices`, tamper simulation recording `FAILED`, `SERVICE_ADVISOR` & `TECH` `403`, and Shop B isolation.
  - `POST /v1/golive/import-dry-run`: verifies zero rows inserted into `customers`/`vehicles`/`inventory_items`, accurate duplicate detection against seeded DB rows + intra-CSV rows, VIN check-digit flagging, and `TECH` `403`.
  - `GET /v1/golive/print-calibration/:format`: verifies all 3 formats (`thermal_80mm`, `oil_sticker`, `key_tag`), `400` on invalid format, and `TECH` `403`.

### 6.3 Playwright E2E, `axe-core`, Responsive & Visual Close-Ups (`tests/e2e/stage26-v124.spec.ts`)
1. **Owner Go-Live Flow (`/counter/go-live`):**
   - Sign in via `demo-owner-login`, click `nav-golive` (`Go-Live Readiness`).
   - Verify `z69-readiness-scorecard` renders score %, migration `0024`, `FORCE RLS`, and deep-link Fixes.
   - Click `golive-run-drill-btn`, verify new `PASSED` AES-256-GCM drill row appears with `64`-char SHA-256 checksum & table counts.
   - Run CSV Dry-Run Validator with sample/mixed rows (`CUSTOMERS` + `VEHICLES`), confirm `dry_run: true`, duplicate & invalid-VIN flags, and zero DB mutation.
   - Switch between `80mm Thermal Receipt`, `2"x2" Oil Sticker`, and `Key Tag Label` on the Print Calibration Bench.
   - Verify Integrations Pre-Flight cards show masked/unconfigured statuses with zero leaked secrets.
   - Verify cross-links from `/counter/settings` (`settings-golive-link`) and `/counter/onboarding` (`onboarding-golive-link`).
2. **RBAC Guard Check:**
   - Sign in via `demo-tech-login`, confirm `nav-golive` is hidden and direct navigation to `/counter/go-live` renders `z69-golive-forbidden`.
3. **Responsive & `axe-core` Sweep:**
   - Sweep `/counter/go-live` across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes (`0px` horizontal overflow, `0` `@axe-core/playwright` violations).
4. **1:1 Cropped Visual Close-Ups (`saveLocatorCloseup` -> `docs/screenshots/`):**
   - `Z69-golive-scorecard-light-1440.png`
   - `Z69-golive-scorecard-dark-1440.png`
   - `Z69-golive-backup-csv-light-1440.png`
   - `Z69-golive-print-integrations-dark-1440.png`
   - `Z69-golive-mobile-344.png`
   - `Z69-closeup-print-calibration-light.png`

### 6.4 Android `1.24.0` / `12400` Bump, Documentation & `v0.24.0` Release Checklist
- [ ] Bump [apps/android/app/build.gradle.kts](file:///Users/zacharyzell/OpenMechanic/apps/android/app/build.gradle.kts) to `versionCode = 12400` and `versionName = "1.24.0"` and run Android unit tests (`./gradlew testDebugUnitTest`).
- [ ] Add Section 24 to [docs/CROSS-PLATFORM.md](file:///Users/zacharyzell/OpenMechanic/docs/CROSS-PLATFORM.md) and update `README.md` with V1.24 (`v0.24.0`) + verified `docs/screenshots/Z69-*.png` links (`MISSING=0`).
- [ ] `git diff packages/db/src/seed.ts` shows **`0` diff lines** inside `seedTwoShops()`.
- [ ] `RoleCodeValues` (`6`) and `IdempotencyScopeValues` (`11`) remain untouched in [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts).
- [ ] `pnpm typecheck` passes (`0` errors across all workspace packages).
- [ ] `pnpm build` passes across all workspace packages and Next.js pages.
- [ ] `pnpm test` passes (`packages/contracts`, `packages/db`, `packages/finance`, `tests/rls` `< 15 ms` / `0 Seq Scan`, `apps/api`).
- [ ] `pnpm --filter @openmechanic/e2e test:e2e` passes all specs including `stage26-v124.spec.ts` (`0` `axe-core` violations, `0px` overflow across `1440px`/`720px`/`344px`, and all 6 `Z69-*.png` screenshots inspected 1:1).
- [ ] `DEBRAND_CLEAN` and `NO_SECRET_LITERALS` scans return `0` matches.
