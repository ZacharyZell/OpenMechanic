# OpenMechanic V1.24 Research: Real-Shop Go-Live Hardening & Production Readiness Suite (Z69)

**Owner:** `v124-researcher`  
**Target Artifact:** `docs/research/21-golive-hardening-and-readiness.md`  
**Audience:** `@v124-architect`, `@critic-gate`, `@coordinator`, and V1.24 Engineering Swarm  
**Scope:** Verified codebase audit and technical specification for V1.24 (`Z69`):
1. **Production Readiness Audit Checks** tailored to an independent auto repair shop migrating from legacy SMS platforms (Shopmonkey, Tekmetric, Mitchell 1 Manager SE, Shop-Ware, AutoLeap, R.O. Writer, or paper) or launching Day 1:
   - PostgreSQL 17 connection & migration head (`0024`) check, live `ENABLE + FORCE ROW LEVEL SECURITY` verification check, disk/media storage (`local` & `s3`) writability check, backup recency, and an **AES-256-GCM Backup-and-Restore Verification Drill** (encrypts a tenant snapshot in memory, computes SHA-256 over the encrypted payload/ciphertext, decrypts & validates JSON schema and exact per-table record counts without mutating live production tables, plus tamper-failure detection).
   - **Zero-Write CSV Migration Dry-Run Validator** (`CUSTOMERS | VEHICLES | PARTS`) supporting common Shopmonkey, Tekmetric, Mitchell 1, and generic CSV headers; email/phone/VIN (`17`-char ISO 3779 check digit & malformed VIN flagging) validation; existing DB duplicate detection; and intra-CSV duplicate detection without inserting a single row.
   - **Hardware Print Calibration Bench** producing deterministic test payloads and printer profile specs for `80mm` thermal receipts, `2"x2"` oil change window stickers, and key-tag labels.
   - **Live Integration Pre-Flight Statuses** inspecting Twilio, Stripe Terminal, QuickBooks Online OAuth (`qbo_sync_settings` + `shop_integrations`), Plate-to-VIN, and SMTP/Resend without ever echoing raw tokens, keys, or credentials.
2. **Security & Anti-Regression Invariants:** `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` `22P02`-safe UUID-regex `CASE` guard), `REVOKE ALL FROM PUBLIC, om_portal`, `TECH` `403`, zero edits to `seedTwoShops()`, `DEBRAND_CLEAN`, and `NO_SECRET_LITERALS`.

---

## Executive Summary & Verified Codebase Baseline

| Subsystem | Verified Baseline in Repo | V1.24 Gaps & Design Targets |
| :--- | :--- | :--- |
| **1. Backups & AES-256-GCM Crypto** | `apps/api/src/routes/backups.ts:56–648` persists plaintext `JSON_BUNDLE` (`schema_version: '1.4.0'`) snapshots under `<mediaStorageDir>/backups/<shopId>/<snapshotId>.json` and metadata (`sha256_checksum`, `record_counts_jsonb`, `byte_size`) in `public.shop_backup_snapshots` (`0005_retention_booking_and_backups.sql:123–149`). `POST /v1/shop/backups/:id/verify` (`backups.ts:265–312`) only hashes the plaintext JSON file on disk; `POST /v1/shop/backups/restore-preview` (`backups.ts:382–415`) validates 5 restorable tables (`canned_jobs`, `vendors`, `vendor_catalog_items`, `customers`, `vehicles`) while omitting `users.password_hash` and `shop_integrations.encrypted_config_jsonb`. Meanwhile, `packages/contracts/src/crypto.ts:9–258` provides AES-256-GCM `encryptTenantSecret()` / `decryptTenantSecret()` with `EncryptedSecretEnvelopeSchema`, 12-byte random IV, 16-byte auth tag, and tenant AAD (`shopId:entityId`). | **Gaps:** (1) No automated, zero-mutation **AES-256-GCM Backup-and-Restore Verification Drill** exists that tests round-trip encryption -> SHA-256 checksum -> decryption -> schema & exact per-table count validation -> tamper-rejection proof; (2) no persisted `backup_verification_drills` history table for auditability; (3) no readiness check verifies backup recency (`<= 24h`/`<= 7d`) or keyring health (`ctx.config.keyring`). |
| **2. Legacy CSV Migration (`import.ts` & `catalog.ts`)** | `apps/api/src/routes/import.ts:60–510` implements `parseCsvText()`, 7 competitor presets (`TEKMETRIC`, `SHOPMONKEY`, `SHOP_WARE`, `AUTOLEAP`, `MITCHELL1`, `RO_WRITER`, `CSV_JSON`), `detectCompetitorPreset()`, and `POST /v1/import/dry-run` (plus `POST /v1/import/commit`). Uses `normalizeVin()` and `validateVinCheckDigit()` from `@openmechanic/contracts` (`packages/contracts/src/nhtsa.ts:48–76`). `apps/api/src/routes/catalog.ts:104–279` handles vendor catalog CSV import (`POST /v1/vendors/:vendorId/catalog/import`) with direct DB writes and no dry-run mode. `apps/api/src/routes/parts.ts:221–310` manages `inventory_items` without CSV import. | **Gaps:** (1) `import.ts` only handles combined Customer+Vehicle+RO rows — **no `PARTS` (`inventory_items`) CSV dry-run validator exists**; (2) `import.ts` lacks strict entity-mode validation (`CUSTOMERS | VEHICLES | PARTS`), email syntax validation, malformed-VIN length/character error flagging (not just check-digit warnings), and explicit separation of **intra-CSV duplicates** vs **existing DB duplicates**; (3) `import.ts` only calls `requireAuth` (does not return `403` for `TECH`). |
| **3. Hardware Thermal & Label Printing** | `apps/api/src/routes/print.ts:14–410` serves `GET /v1/repair-orders/:id/print-payload`, `/print-data`, and `/stickers` (`interval_miles`, `interval_months`, `oil_spec`) for existing ROs. `apps/web/src/app/globals.css:174–216` defines `@page om-sticker-2x2` (`2in 2in`, `0.05in` margin) and `@page om-receipt-80mm` (`80mm auto`, `2mm` margin). `apps/web/src/app/(counter)/counter/ro/[id]/receipt/page.tsx` and `sticker/page.tsx` render the 80mm receipt and `2"x2"` sticker. Key tags exist operationally on `repair_orders.key_tag` (`0001:335`) and `kiosk_dropoffs.key_tag_code` (`0022:17`, e.g. `KD-101`). | **Gaps:** (1) All existing print endpoints require a committed RO ID, preventing pre-go-live bench calibration on a fresh shop; (2) **zero** `key_tag` print payload or `@page` label profile exists; (3) no unified `GET /v1/golive/print-calibration/:format` (`thermal_80mm | oil_sticker | key_tag`) endpoint returns deterministic payloads + hardware profile dimensions/checksums. |
| **4. Integrations & Secret Hygiene** | `apps/api/src/routes/integrations.ts:12–374` manages `shop_integrations` (`twilio`, `stripe`, `partstech`, `worldpac`, `nexpart`, `carfax`, `smtp`, `motor_daas`, `autodata`, `haynespro`, `quickbooks`, `plate_to_vin`) with `EncryptedSecretEnvelopeSchema` and `maskSecretValue()` (`4****4`). `apps/api/src/routes/accounting-sync.ts:470–517` (`GET /v1/accounting/qbo/status`) and `apps/api/src/qbo-service.ts` inspect `qbo_sync_settings` and QBO tokens without echoing secrets. `apps/api/src/routes/stripe-terminal.ts:18–31` resolves `stripe.secret_key` + `terminal_location_id`. `apps/api/src/plate-service.ts:212–278` enforces SSRF allowlists on `plate_to_vin`. `apps/api/src/routes/schedule-comms.ts:166–220` dispatches Twilio SMS; `apps/api/src/routes/campaigns.ts:467–475` reads `smtp`. | **Gaps:** (1) Operators have no single pre-flight diagnostic view across Twilio, Stripe Terminal, QuickBooks Online OAuth (`qbo_sync_settings`), Plate-to-VIN, and SMTP/Resend; (2) no automated check verifies whether `shop_integrations.encrypted_config_jsonb` decrypts cleanly under the active `ctx.config.keyring` (catching wrong `ENCRYPTION_MASTER_KEY` before Day 1); (3) `RESEND_API_KEY` / `SMTP_*` env fallbacks and QBO token expiry / COA mapping completeness are scattered across 4 routes. |
| **5. Onboarding, DB Migrations & Seed** | `apps/api/src/routes/onboarding.ts:30–819` evaluates 7 steps (`shop_profile` .. `launch_ready`) against `shop_onboarding_state` (`0016_shop_onboarding_state.sql`). `packages/db/src/migrate.ts:55–88` tracks migrations in `_schema_migrations` (`0001`..`0023`). `packages/db/src/seed.ts:52–668` defines `seedTwoShops()`; `tests/rls/rls-penetration.test.ts` asserts exact Shop A/B baselines. | **Targets:** Add `0024_golive_backup_and_diagnostics.sql` with `backup_verification_drills` and `golive_readiness_checks`, `ENABLE + FORCE ROW LEVEL SECURITY` (`22P02`-safe), `REVOKE ALL FROM PUBLIC, om_portal`, `TECH` `403`, `0` edits to `seedTwoShops()`, and idempotent `seedV124GoLiveDemo()` after `seedV123MultiShopDemo()`. |

---

## 1. Production Readiness Audit Checks (Real-Shop Day 1 & Legacy Cutover)

When an independent repair shop cuts over from Shopmonkey, Tekmetric, Mitchell 1 Manager SE, or paper tickets, failures on Day 1 cluster into five operational areas: database/migration drift, broken tenant isolation or unverified backups, dirty customer/vehicle/parts CSV imports, uncalibrated thermal/sticker/key-tag printers, and misconfigured payment/SMS/accounting/email keys.

### 1.1 Infrastructure, PostgreSQL 17, Migration Head (`0024`), RLS & Media Storage Checks

Every readiness evaluation (`GET /v1/golive/readiness`) executes inside `runTenantTx(ctx, session.shopId, session.userId, ...)` (so PostgreSQL runs as `om_app` with `app.current_shop_id` and `app.current_user_id` bound) plus lightweight host/storage probes:

1. **PostgreSQL 17 Connectivity & Version Check (`pg_connectivity`):**
   - Execute `SELECT version() AS pg_version, current_user AS db_role, current_setting('app.current_shop_id', true) AS bound_shop_id;` inside `runTenantTx`.
   - Pass criteria: query succeeds `< 50 ms`, PostgreSQL major version `>= 17` (`PostgreSQL 17`), `db_role === 'om_app'`, and `bound_shop_id === session.shopId`.
   - Status mapping: `PASS` if PG 17+ and `om_app`; `WARN` if non-`om_app` role in local dev; `FAIL` (`BLOCKED`) on connection error.

2. **Migration Head Verification (`migration_head_0024`):**
   - Query `public._schema_migrations` (`packages/db/src/migrate.ts:56–64`):
     ```sql
     SELECT filename, applied_at
     FROM public._schema_migrations
     ORDER BY filename DESC
     LIMIT 1;
     ```
   - Also check `SELECT EXISTS (SELECT 1 FROM public._schema_migrations WHERE filename = '0024_golive_backup_and_diagnostics.sql') AS has_0024;`.
   - Note on `om_app` catalog/table privileges: `_schema_migrations` is created by `runMigrations` without `REVOKE ALL FROM om_app`; if a hardened production DB revokes `SELECT` on `_schema_migrations` from `om_app`, fall back gracefully to verifying `to_regclass('public.backup_verification_drills') IS NOT NULL AND to_regclass('public.golive_readiness_checks') IS NOT NULL` (or grant `SELECT` on `_schema_migrations` to `om_app` in `0024`) so the check never false-fails with `42501`!
   - Pass criteria: `0024_golive_backup_and_diagnostics.sql` is applied and `backup_verification_drills` + `golive_readiness_checks` exist. Missing head -> `FAIL` (`BLOCKED`).

3. **Live RLS & Least-Privilege Verification (`rls_enforcement`):**
   - Query PostgreSQL system catalogs (`pg_class`, `pg_namespace`, `pg_roles` — globally readable metadata without touching other tenants' rows):
     - Verify `om_app` has `rolbypassrls = false` and `rolsuper = false`.
     - Verify `relrowsecurity = true AND relforcerowsecurity = true` on critical tenant-isolated tables:
       `shops`, `customers`, `vehicles`, `repair_orders`, `invoices`, `payments`, `inventory_items`, `shop_integrations`, `shop_backup_snapshots`, `backup_verification_drills`, `golive_readiness_checks`.
     - Verify `om_portal` has `0` table privileges on sensitive PII/financial/secret tables (`customers`, `shop_integrations`, `shop_backup_snapshots`, `backup_verification_drills`, `golive_readiness_checks`) via `has_table_privilege('om_portal', c.oid, 'SELECT,INSERT,UPDATE,DELETE') = false`.
   - Pass criteria: all checked tables have `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` has `NOBYPASSRLS`, and `om_portal` is blocked. Any gap -> `FAIL` (`BLOCKED`).

4. **Disk / Media Storage Writability Check (`media_storage_writable`):**
   - Inspect `ctx.config.mediaBackend` (`apps/api/src/config.ts:17–24`, `'local' | 's3'`) and `ctx.mediaStore` (`apps/api/src/media-store.ts:41–64`):
     - When `mediaBackend === 'local'`: verify `ctx.config.mediaStorageDir` (and `<mediaStorageDir>/backups/<shopId>`) can be created (`mkdir(..., { recursive: true })`), written with a zero-PII probe file (`golive-probe-<uuid>.tmp`), read back, and immediately unlinked (`rm(..., { force: true })`), plus check `fs.statfs()` free space if available (warn if `< 512 MiB` free).
     - When `mediaBackend === 's3'`: execute a scoped `putObject` -> `readObject` -> `deleteObject` probe under `health-probes/<shopId>/<uuid>.txt` via `ctx.mediaStore` with a short timeout (`<= 3000 ms`).
   - Why this matters for real shops: DVI photos/videos, uploaded shop logos (`settings.ts:383`), and backup snapshots (`backups.ts:84`) all depend on `mediaStorageDir` or Garage/S3 being mounted and writable by the API container user. Failure -> `FAIL` (`BLOCKED`).

5. **Shop Core Configuration & Backup Recency (`shop_profile_and_compliance`, `pricing_and_tax`, `backup_recency`, `backup_drill_verified`):**
   - **Shop Profile & Compliance:** Reuse `shops` fields (`name`, `phone`, `address`, `state_code`, `compliance_profile`, `state_reg_number`, `epa_number`, `bay_labels_jsonb`, `business_hours_jsonb`) and `labor_matrices` / `tax_jurisdiction_profiles` / `parts_matrices` (`base_rate_cents > 0`, `tax_jurisdiction_profiles` present, active team `>= 1`).
   - **Backup Recency (`backup_recency`):** Query `shop_backup_snapshots` (`ORDER BY created_at DESC LIMIT 1`).
     - `PASS`: latest snapshot exists and is `<= 24 hours` old (`<= 7 days` in staging/demo? Better: `<= 24h` = `PASS`, `24h..7d` = `WARN`, `> 7d` or none = `WARN` / `FAIL` depending on severity; specifically for Day-1 readiness, missing snapshot or `> 7 days` should be `WARN` or `FAIL` — note `seedV124GoLiveDemo` seeds a fresh snapshot + passed drill so seeded Shop A scores cleanly!).
   - **AES-256-GCM Restore Drill Recency (`backup_drill_verified`):** Query `backup_verification_drills` (`WHERE shop_id = $1 ORDER BY verified_at DESC LIMIT 1`).
     - `PASS`: latest drill has `status = 'PASSED'` within `7 days`.
     - `WARN`: no drill run yet or last drill `> 7 days` old.
     - `FAIL` (`BLOCKED`): latest drill has `status = 'FAILED'`.

---

### 1.2 AES-256-GCM Backup-and-Restore Verification Drill (`POST /v1/golive/backup-drill`)

#### Why Existing `backups.ts` Is Insufficient
- `apps/api/src/routes/backups.ts:166–204` writes **unencrypted** JSON to `<mediaStorageDir>/backups/<shopId>/<snapshotId>.json` and checks SHA-256 of the plaintext file (`POST /v1/shop/backups/:id/verify`).
- It never exercises `ctx.config.keyring` (`ENCRYPTION_KEYRING_JSON` / `ENCRYPTION_MASTER_KEY`), never verifies AES-256-GCM authentication tags, and never confirms that a snapshot's decrypted JSON re-parses cleanly through `BackupBundleSchema` with exact row-count parity.

#### Exact AES-256-GCM Drill Protocol (Zero Mutation to Live Operational Tables)
1. **Authorization & RBAC:**
   - Require `requireAuth(request, ctx.config)` and `requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER'])` (explicitly rejecting `TECH` with `403 FORBIDDEN`).
2. **Step 1 — Read-Only Tenant Snapshot Extraction (Inside `runTenantTx`):**
   - Capture start monotonic timer (`performance.now()`).
   - Query the tenant's live operational tables scoped by `om_app` RLS (explicitly omitting `users.password_hash` and `shop_integrations.encrypted_config_jsonb`, mirroring `backups.ts:88–164`):
     - `shops` (safe metadata columns only), `tax_jurisdiction_profiles`, `labor_matrices`, `parts_matrices`, `canned_jobs`, `canned_job_lines`, `vendors` (safe columns only, omitting `encrypted_credentials_jsonb`!), `vendor_catalog_items`, `customers`, `vehicles`, `repair_orders`, `jobs`, `line_items`, `ro_revisions`, `authorization_events`, `invoices`, `payments`, `credit_memos`, `purchase_orders`, `po_lines`, `core_returns`, `inventory_items`, `inspections`, `inspection_items`, `tech_time_entries`, `appointments`, `customer_messages`, `retention_followups`, `shop_integrations` (metadata only: `id, shop_id, provider, encryption_key_id, masked_preview, account_label, is_active, last_verified_at`).
   - **Critical Security Catch in `backups.ts:102–104`:** Note that `backups.ts` already projects safe columns from `vendors` (`id, shop_id, name, account_number, adapter_type, payment_terms, is_active, created_at`) and omits `encrypted_credentials_jsonb`; the drill MUST enforce the exact same column projection so neither `password_hash`, `encrypted_credentials_jsonb`, nor `encrypted_config_jsonb` ever enters the bundle!
   - Compute exact expected `sourceCounts` (`Record<string, number>`) for each table in the snapshot.
   - Serialize bundle JSON (`schema_version: '1.4.0'`, `exported_at`, `shop`, and all table arrays).
3. **Step 2 — AES-256-GCM Encryption Using `@openmechanic/contracts` (`crypto.ts`):**
   - Call `encryptTenantSecret(plaintextJson, { keyring: ctx.config.keyring, shopId: session.shopId, entityId: 'backup_drill' })` (`packages/contracts/src/crypto.ts:140–174`).
   - This derives the 32-byte AES-256 key via `decodeAes256Key(keyring.keys[activeKeyId])`, binds mandatory GCM AAD `${session.shopId}:backup_drill`, generates a fresh 12-byte random IV (`GCM_IV_BYTES`), produces `ciphertext_b64` + 16-byte `auth_tag_b64`, and returns an `EncryptedSecretEnvelope` (`version: 1`, `algorithm: 'aes-256-gcm'`).
   - Optionally (when testing a stored snapshot via `backup_job_id`), also verify the referenced `shop_backup_snapshots` row exists and its on-disk SHA-256 matches `sha256_checksum` before encrypting/drilling.
4. **Step 3 — SHA-256 Ciphertext Integrity Hash:**
   - Compute `sha256_checksum = createHash('sha256').update(Buffer.from(envelope.ciphertext_b64, 'base64')).digest('hex')` (or canonical envelope/ciphertext buffer — document clearly and use consistently; hashing the decoded ciphertext bytes `Buffer.from(envelope.ciphertext_b64, 'base64')` directly hashes the AES-256-GCM ciphertext and detects any bit-flip in ciphertext). Also verify `timingSafeEqual` against the recomputed SHA-256 before decryption!
5. **Step 4 — Tamper-Failure Detection & In-Memory Decryption Verification:**
   - **Self-Check / Tamper Simulation Mode:**
     - Support an optional boolean request flag `simulate_tamper?: boolean` (default `false`) **and/or** an internal non-mutating tamper verification:
       - In normal mode (`simulate_tamper: false`): decrypt the untouched `envelope` in memory via `decryptTenantSecret(envelope, { keyring: ctx.config.keyring, shopId: session.shopId, entityId: 'backup_drill' })`. Also perform an in-memory **cloned-envelope negative tamper probe** (flip 1 byte in a cloned copy of `ciphertext_b64` or `auth_tag_b64` and assert `decryptTenantSecret()` throws `TenantSecretCryptoError` -> `tamper_detection_verified: true`) without failing the legitimate drill!
       - When `simulate_tamper: true` (for explicit QA / admin drill failure testing): flip a byte in `envelope.ciphertext_b64` (or `auth_tag_b64`) **before** the primary verify/decrypt step, causing SHA-256 / GCM auth-tag verification to fail, catching `TenantSecretCryptoError`, persisting a `FAILED` row in `backup_verification_drills` with `error_summary` (safe message, zero key/plaintext leakage), and returning HTTP `200` (with `status: 'FAILED'`) or `409` per contract (recommended: return the recorded `backup_verification_drills` result with `status: 'FAILED'` and `tamper_detected: true`, or `422`/`409` if caller demands failure status — recording the `FAILED` audit row in `backup_verification_drills` and returning `{ drill, tamper_detected: true }` lets the UI show both the failed drill record in history and the exact error summary!).
   - **Schema & Exact Per-Table Count Validation (In Memory ONLY):**
     - Parse decrypted JSON string (`JSON.parse(decryptedPlaintext)`).
     - Validate against strict Zod `BackupDrillBundleSchema` (requiring `schema_version`, `exported_at`, `shop`, and array types for every included table).
     - Compare `decryptedCounts[table] === sourceCounts[table]` for **every** table in the bundle. Any mismatch throws a validation error and marks the drill `FAILED`.
     - **Zero live-table mutations:** Never `INSERT`, `UPDATE`, or `DELETE` on `customers`, `vehicles`, `repair_orders`, `invoices`, `payments`, `inventory_items`, `vendors`, or `canned_jobs`!
6. **Step 5 — Persist Audit Record Only:**
   - Insert 1 row into `public.backup_verification_drills` (`id`, `shop_id`, `backup_job_id`, `encryption_algo: 'AES-256-GCM'`, `sha256_checksum`, `verified_table_counts_jsonb`, `restore_duration_ms`, `status: 'PASSED' | 'FAILED'`, `error_summary`, `run_by_user_id`, `verified_at`).
   - Append an immutable `audit_logs` entry (`action: 'RUN_BACKUP_VERIFICATION_DRILL'`).
   - **Never** persist or return plaintext bundle data, raw encryption keys, IV/tag secrets, or `password_hash`/`encrypted_config_jsonb`.

---

### 1.3 Zero-Write CSV Migration Dry-Run Validator (`POST /v1/golive/import-dry-run`)

Independent repair shops switching from Shopmonkey, Tekmetric, Mitchell 1 Manager SE, Shop-Ware, AutoLeap, or R.O. Writer typically export three separate CSVs: **Customers**, **Vehicles**, and **Parts / Inventory**. Running an unvalidated import corrupts CRM dedup, creates orphan vehicles with broken VINs, or zeroes out stockroom costs.

#### Supported Entity Modes & Legacy Header Normalization
Accept `{ entity_type: 'CUSTOMERS' | 'VEHICLES' | 'PARTS', source_system?: 'AUTO' | 'SHOPMONKEY' | 'TEKMETRIC' | 'MITCHELL1' | 'SHOP_WARE' | 'AUTOLEAP' | 'RO_WRITER' | 'CSV_JSON', csv_text: string }` (capped safely, e.g., `<= 2 MiB` / `<= 5,000` rows per dry-run request to stay fast and memory-bounded).

Reuse `parseCsvText()` / RFC-4180 quote-safe parsing (`apps/api/src/routes/import.ts:189–247`, stripping UTF-8 BOM `\uFEFF` as in `catalog.ts:18`) and `detectCompetitorPreset()` (`import.ts:162–187`). Map flexible normalized header keys (lowercased alphanumeric):

1. **`CUSTOMERS` Mode:**
   - **Common Legacy Headers:**
     - Name: `first_name` / `firstname` / `cust_first`, `last_name` / `lastname` / `cust_last`, or combined `customer_name` / `cust_name` / `full_name` / `name`, `company_name` / `company` / `fleet_name` / `business_name`.
     - Contact: `phone` / `phone_e164` / `customer_phone` / `mobile` / `mobile_number` / `cell` / `telephone`, `email` / `customer_email` / `email_address`.
     - Flags/Terms: `customer_type` (`RETAIL | FLEET`), `sms_opt_in`, `tax_exempt`, `payment_terms_days`.
   - **Validation Rules:**
     - Must have at least a non-empty name (`first_name`+`last_name`, `customer_name`, or `company_name`) -> else `INVALID` (`MISSING_CUSTOMER_NAME`).
     - Must have at least one contact method (`phone` or `email`) -> `WARNING` if both missing (`MISSING_CONTACT_INFO`).
     - **Email validation:** If email present, validate strict practical format `/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/` -> `INVALID` (`INVALID_EMAIL_FORMAT`) if malformed.
     - **Phone validation:** Normalize digits via `normalizePhoneE164()` (`import.ts:264–271`); if raw phone present but `< 7` or `> 15` digits -> `INVALID` (`INVALID_PHONE_NUMBER`).
   - **Duplicate Detection (Read-Only):**
     - Load existing shop `customers` (`id, phone_e164, email, first_name, last_name`) inside `runTenantTx`.
     - Track `dbPhones`, `dbEmails` AND `csvPhones`, `csvEmails` separately!
     - If matches `dbPhones` or `dbEmails` -> flag `DUPLICATE_DB` (existing customer in DB).
     - Else if matches earlier row in the same CSV (`csvPhones` / `csvEmails`) -> flag `DUPLICATE_CSV` (intra-CSV duplicate).

2. **`VEHICLES` Mode:**
   - **Common Legacy Headers:**
     - VIN: `vin` / `vehicle_vin` / `veh_vin`.
     - YMM: `year` / `model_year` / `vehicle_year` / `veh_yr`, `make` / `vehicle_make` / `veh_mk`, `model` / `vehicle_model` / `veh_mdl`, `trim`.
     - Plate/Odo: `license_plate` / `lic_plate` / `plate` / `tag`, `plate_state` / `state`, `odometer` / `mileage` / `odometer_last`.
     - Owner link: `customer_email` / `email`, `customer_phone` / `phone`, `customer_name` / `cust_name`.
   - **Validation Rules:**
     - **VIN validation (`packages/contracts/src/nhtsa.ts:48–76`):**
       - Normalize with `normalizeVin(rawVin)`.
       - If VIN is present:
         - Check length === `17` and allowed ISO 3779 charset `/^[A-HJ-NPR-Z0-9]{17}$/` (note: letters `I`, `O`, `Q` are forbidden in ISO 3779 VINs). If length !== 17 or contains forbidden characters (`I`, `O`, `Q`, symbols) -> flag `INVALID` (`MALFORMED_VIN`, e.g., `"VIN must be 17 valid ISO 3779 characters (I/O/Q excluded)"`).
         - If length === 17 and valid charset, run `validateVinCheckDigit(vin)`: if position-9 check digit fails -> flag `WARNING` (`VIN_CHECK_DIGIT_FAILED`, keeping pre-1981/grey-market/typo awareness explicit, or configurable flag `vin_check_digit_valid: false`).
       - If VIN is missing, require `make` AND `model` (and `year` `1900..2100` if supplied) -> else `INVALID` (`MISSING_VEHICLE_IDENTITY`).
     - If `year` is supplied and outside `1900..2100` or non-numeric -> `INVALID` (`INVALID_VEHICLE_YEAR`).
     - If `odometer` is supplied and negative or non-numeric -> `INVALID` (`INVALID_ODOMETER`).
   - **Duplicate Detection (Read-Only):**
     - Load existing shop `vehicles` (`id, vin, license_plate, plate_state`) inside `runTenantTx`.
     - Check `vin` (uppercased) against `dbVins` (`DUPLICATE_DB`) and `csvVins` (`DUPLICATE_CSV`).
     - If VIN absent and `license_plate` present, also check `(plate_state, normalized_plate)` against DB and CSV as a secondary duplicate signal (`DUPLICATE_DB` / `DUPLICATE_CSV`).

3. **`PARTS` Mode (`inventory_items` Schema Alignment):**
   - **Common Legacy Headers:**
     - SKU: `sku` / `part_number` / `part_no` / `item_number` / `code`.
     - Description & Brand: `description` / `part_name` / `name` / `title`, `brand` / `manufacturer` / `mfg`.
     - Stock & Location: `qty_on_hand` / `qty` / `quantity` / `on_hand` / `stock`, `reorder_point` / `min_qty` / `reorder`, `bin_location` / `bin` / `location`.
     - Money: `avg_cost` / `cost` / `unit_cost` / `avg_cost_cents`, `retail_price` / `price` / `list_price` / `default_retail_cents`, `core_charge` / `core_cents`.
     - Classification: `category` (`PART | TIRE | FLUID | SUPPLY | BATTERY | CORE`), `part_condition` (`NEW_OEM | NEW_AFTERMARKET | REMAN | USED | CUSTOMER_SUPPLIED`), `tire_size`.
   - **Validation Rules:**
     - `sku` required (`1..120` chars) and `description` required (`1..400` chars) -> else `INVALID` (`MISSING_SKU` / `MISSING_DESCRIPTION`).
     - `qty_on_hand` and `reorder_point` must parse as non-negative numbers (`>= 0`) -> else `INVALID` (`NEGATIVE_OR_INVALID_QTY`).
     - Money fields parsed deterministically in `BigInt` cents (reusing the `parseMoneyToCents` string-splitting pattern from `catalog.ts:58–75`, zero float drift!): cost/retail/core must be `>= 0` (`INVALID` if negative or unparseable). Warn if `retail_cents > 0 && cost_cents > retail_cents` (`BELOW_COST_RETAIL_WARNING`).
   - **Duplicate Detection (Read-Only):**
     - Load existing shop `inventory_items` (`id, sku`) inside `runTenantTx` (note `UNIQUE (shop_id, sku)` in `0001_initial_schema.sql:319`).
     - Normalized uppercase/trimmed `sku` matching `dbSkus` -> `DUPLICATE_DB`; matching earlier row in CSV `csvSkus` -> `DUPLICATE_CSV`.

4. **Strict Zero-Write Guarantee:**
   - `POST /v1/golive/import-dry-run` MUST execute **only `SELECT` queries** (plus optional `SET TRANSACTION READ ONLY` inside `runTenantTx` for defense in depth!). Zero rows may be inserted into `customers`, `vehicles`, `inventory_items`, `legacy_ro_archive`, or `dryRunCache`.
   - Returns summary counts (`total_rows`, `valid_rows`, `warning_rows`, `invalid_rows`, `db_duplicate_rows`, `csv_duplicate_rows`, `detected_source_system`, `headers_mapped`) plus a bounded preview (`rows`, e.g., up to first 100 rows with per-row `row_number`, `status`, `issues[]`, `normalized`).

---

### 1.4 Hardware Print Calibration Bench (`GET /v1/golive/print-calibration/:format`)

Before taking real customers at the counter, a shop needs to calibrate three physical printers from the browser (`window.print()` / `@page` CSS) or ESC/POS/label bridge:

| Format (`:format`) | Target Hardware & CSS Profile (`globals.css`) | Dimensions & Character Budget | Deterministic Calibration Payload |
| :--- | :--- | :--- | :--- |
| **`thermal_80mm`** | Epson TM-T88VI / Star TSP143 / Bixolon SRP-350 (`80mm` continuous thermal roll). Matches `@page om-receipt-80mm { size: 80mm auto; margin: 2mm; }` (`globals.css:199–216`). | Paper width `80mm`, printable width `76mm`, `42` chars/line monospace (`9pt`), `203 DPI` (`~576 dots` printable width). | Shop header (`shops.name`, `phone`, `address`, `state_reg_label` + `state_reg_number`, `epa_number`), fixed calibration RO `#9999` / `INV #CAL-80MM`, sample customer/vehicle (`2021 Honda Accord • 1HGCV1F37JA000001`), 2 sample lines (Parts + Labor), exact `BigInt` subtotal/tax/total (`$245.50`), ruler line (`1234567890...42`), and deterministic `calibration_checksum`. |
| **`oil_sticker`** | Zebra ZD411 / Dymo LabelWriter / Brother QL (`2"x2"` static-cling thermal label). Matches `@page om-sticker-2x2 { size: 2in 2in; margin: 0.05in; }` (`globals.css:174–197`). | `2.00 in × 2.00 in` (`50.8mm × 50.8mm`), printable `1.90 in × 1.90 in`, `203 DPI` (`~384 × 384 dots`). | Shop name + phone, `RO #9999`, `NEXT OIL SERVICE DUE` (`67,500 MI` / deterministic `nextServiceDate`), oil grade badge (`0W-20 Full Synthetic`), sample vehicle (`2021 Honda Accord`), `VIN *000001`, alignment corner ticks, and `calibration_checksum`. |
| **`key_tag`** | Dymo 30252 / Zebra `1.125" × 3.5"` or `2.25" × 1.25"` key-ring / hang-tag thermal label (mirrors `repair_orders.key_tag` + `kiosk_dropoffs.key_tag_code` `KD-101` conventions). | `2.25 in × 1.25 in` (`57mm × 32mm`), printable `2.10 in × 1.15 in`, `203 DPI` (`~426 × 233 dots`). New `@page om-key-tag` CSS rule in `globals.css`. | Shop short name, bold `KEY TAG: CAL-101`, `RO #9999`, customer last name (`CALIBRATION, TEST`), vehicle (`2021 Honda Accord — Silver`), last-6 VIN (`*000001`), plate (`8CAL101`), `BAY: B1`, barcode/Code-39 text representation (`*CAL-101*`), and `calibration_checksum`. |

- **Determinism:** Calibration payloads MUST be 100% deterministic for a given shop state (no `randomUUID()` or shifting wall-clock timestamps inside the hashed/printable calibration block — or separate `generated_at` metadata from deterministic `calibration_lines` / `payload` and `calibration_checksum`) so tests and repeated prints verify identical layout/alignment.
- **RBAC:** `OWNER | MANAGER | SERVICE_ADVISOR | PARTS_MANAGER | BOOKKEEPER` allowed; `TECH` blocked with `403 FORBIDDEN`.

---

### 1.5 Live Integration Pre-Flight Statuses (Zero Secret Leakage Guarantee)

`GET /v1/golive/readiness` (and integration pre-flight sub-section) inspects **5 critical external integrations** by reading `shop_integrations` (`provider`, `encrypted_config_jsonb`, `encryption_key_id`, `masked_preview`, `account_label`, `is_active`, `last_verified_at`), `qbo_sync_settings`, and sanitized `process.env` presence flags **without ever returning raw tokens, API keys, client secrets, passwords, or decrypted credential JSON**:

| Integration | DB / Env Sources Inspected | Pre-Flight Checks Performed | Safe Output Fields Only (Zero Secrets) |
| :--- | :--- | :--- | :--- |
| **1. Twilio (SMS)** | `shop_integrations` (`provider = 'twilio'`) + `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` env fallback (`schedule-comms.ts:166–178`, `settings.ts:281`). | Verify row `is_active`, decrypt `encrypted_config_jsonb` in memory via `decryptTenantSecret()` to confirm valid JSON containing `account_sid`, `auth_token`, and `from_number` (`from_phone`). | `status` (`CONFIGURED \| PARTIAL \| NOT_CONFIGURED \| DECRYPT_ERROR`), `mode` (`BYO \| ENV \| NONE`), `masked_preview`, `has_from_number`, `missing_fields[]`, `last_verified_at`. |
| **2. Stripe Terminal (Payments)** | `shop_integrations` (`provider = 'stripe'`) + `STRIPE_SECRET_KEY` env fallback (`stripe-terminal.ts:18–31`, `settings.ts:277`). | Verify `is_active`, decrypt in memory to check `secret_key`, `publishable_key`, `webhook_secret`, and `terminal_location_id` (required for physical Counter BBPOS/WisePOS reader!). | `status`, `mode`, `masked_preview`, `has_publishable_key`, `has_webhook_secret`, `has_terminal_location_id`, `missing_fields[]`, `last_verified_at`. **Never** call `connection-token` or return `secret_key` / `pst_*`. |
| **3. QuickBooks Online OAuth (`qbo_sync_settings`)** | `shop_integrations` (`provider = 'quickbooks'`) + `qbo_sync_settings` (`0015:27–46`) + `ctx.config.qboClientId` / `qboClientSecret`. | Inspect `loadQboIntegrationState` & `getOrBuildQboSyncSettings` (`accounting-sync.ts:474–507`): verify decrypts cleanly, check `realm_id`, `refresh_token` presence, `access_token_expires_at` / `refresh_token_expires_at`, `reconnect_required`, `environment` (`production \| sandbox`), and `coa_mapping_jsonb` mapped slot count (`0..8`). | `status`, `connected`, `environment`, `oauth_mode` (`shop_byo \| platform_env \| unconfigured`), `token_health`, `reconnect_required`, `coa_mapped_count`, `auto_sync_on_finalize`, `masked_preview`, `missing_fields[]`. **Never** echo `access_token`, `refresh_token`, or `client_secret`. |
| **4. Plate-to-VIN** | `shop_integrations` (`provider = 'plate_to_vin'`) + `plate-service.ts:212–278` (`assertSafePlateApiUrl`). | Decrypt in memory to verify `vendor_driver` (`carfax \| vinaudit \| vehicledatabases \| autocheck \| custom_https`), `api_key`/`api_token`/`partner_key` presence, and run static SSRF URL allowlist check (`assertSafePlateApiUrl`, zero outbound network call needed). Always report built-in free `NHTSA vPIC` fallback as available. | `status`, `vendor_driver`, `ssrf_url_valid`, `nhtsa_fallback_available: true`, `masked_preview`, `missing_fields[]`, `last_verified_at`. |
| **5. SMTP / Resend (Email)** | `shop_integrations` (`provider = 'smtp'`) + `RESEND_API_KEY` / `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` env fallback. | Decrypt `smtp` envelope in memory to verify `host`, `port`, `from_email` (`username`/`password`), OR detect `RESEND_API_KEY` / `SMTP_HOST` env configuration. | `status`, `transport` (`SMTP_BYO \| RESEND_ENV \| SMTP_ENV \| NONE`), `masked_preview` (`host • from_email` or `re_****`), `missing_fields[]`, `last_verified_at`. **Never** echo `RESEND_API_KEY` or SMTP `password`. |

#### Secret Leak Prevention Rules
- **Fail-Closed Decryption:** If `decryptTenantSecret()` throws `TenantSecretCryptoError` (e.g., rotated/wrong `ENCRYPTION_MASTER_KEY`), catch it, mark that integration `DECRYPT_ERROR` with code `KEYRING_DECRYPT_FAILED`, and **never** include the raw error stack or envelope ciphertext in the API response.
- **No Raw Credential Keys:** API response DTOs MUST be parsed through strict Zod response schemas (`.strict()` or explicit field allowlists) so no accidental `...row` spread can leak `encrypted_config_jsonb`, `password_hash`, `access_token`, `refresh_token`, `secret_key`, `auth_token`, or `api_key`.

---

## 2. Security & Anti-Regression Invariants

### 2.1 Database RLS, `22P02`-Safe Policy & Least-Privilege Grants (`0024_golive_backup_and_diagnostics.sql`)

Every new V1.24 table (`public.backup_verification_drills`, `public.golive_readiness_checks`) MUST enforce:
1. **`ENABLE + FORCE ROW LEVEL SECURITY`** for `om_app` (`NOBYPASSRLS`):
   ```sql
   ALTER TABLE public.backup_verification_drills ENABLE ROW LEVEL SECURITY;
   ALTER TABLE public.backup_verification_drills FORCE ROW LEVEL SECURITY;
   ```
2. **`22P02`-Safe UUID Regex `CASE` Guard** (matching `0023_multi_location_and_transfers.sql:153–158`):
   ```sql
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
   ```
   - **Why `CASE` regex over `NULLIF(..., '')::uuid`:** If any connection or test sets `app.current_shop_id` to a non-UUID string (e.g., `'invalid'` or `'shop-a'`), `NULLIF(..., '')::uuid` raises `SQLSTATE 22P02` (`invalid input syntax for type uuid`), whereas the regex `CASE` safely evaluates to `NULL::uuid` and denies all rows (`0` rows on `SELECT`, `42501` on write).
3. **`PUBLIC` & `om_portal` Isolation:**
   ```sql
   REVOKE ALL ON public.backup_verification_drills, public.golive_readiness_checks FROM PUBLIC, om_portal;
   GRANT SELECT, INSERT, UPDATE, DELETE ON public.backup_verification_drills, public.golive_readiness_checks TO om_app;
   ```
   - Any `om_portal` query against either table MUST fail immediately with `SQLSTATE 42501` (`permission denied`).
4. **`< 15 ms` Composite Indexes:**
   - `CREATE INDEX idx_backup_verification_drills_shop_verified ON public.backup_verification_drills (shop_id, verified_at DESC);`
   - `CREATE INDEX idx_golive_readiness_checks_shop_created ON public.golive_readiness_checks (shop_id, created_at DESC);`

### 2.2 API RBAC (`TECH` `403`) & Tenant Containment

- Every `/v1/golive/*` endpoint (`GET /v1/golive/readiness`, `POST /v1/golive/backup-drill`, `POST /v1/golive/import-dry-run`, `GET /v1/golive/print-calibration/:format`) MUST:
  - Call `requireAuth(request, ctx.config)`.
  - Enforce `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER', 'BOOKKEEPER'])` on read/dry-run/print-calibration endpoints and `requireRoles(session, ['OWNER', 'MANAGER', 'BOOKKEEPER'])` on `POST /v1/golive/backup-drill` — explicitly rejecting `TECH` with `403 FORBIDDEN`.
  - Derive `shopId` exclusively from `session.shopId` (never from request body/query) and execute all DB queries inside `runTenantTx(ctx, session.shopId, session.userId, ...)`.

### 2.3 Seed Isolation, Debrand & Secret-Literal Hygiene

1. **Zero Edits to `seedTwoShops()` (`packages/db/src/seed.ts:52–668`):**
   - `seedTwoShops()` MUST have **0 diff lines** so existing RLS/baseline assertions in `tests/rls/rls-penetration.test.ts` remain untouched.
   - Add standalone idempotent `seedV124GoLiveDemo(poolOrClient, seed)` invoked after `seedV123MultiShopDemo(pool, seed)` inside `seedGenuineMotorsDemoExtras()`, seeding 1 passed AES-256-GCM drill (`backup_verification_drills`) and 1 baseline readiness snapshot (`golive_readiness_checks`) for Shop A (`seed.shopAId`) only.
2. **`DEBRAND_CLEAN`:**
   - Zero internal/legacy codenames or third-party trademark misuse in source, migrations, UI strings, or comments. (Competitor names `Shopmonkey`, `Tekmetric`, `Mitchell 1`, `Shop-Ware`, `AutoLeap`, `R.O. Writer` appear strictly as CSV migration preset labels matching existing `apps/api/src/routes/import.ts:60–160`.)
3. **`NO_SECRET_LITERALS`:**
   - Zero hardcoded API keys, Stripe `sk_live_`/`pk_live_`, Twilio `AC...`/`SK...`, Resend `re_...`, or private keys in source or tests. Tests must construct synthetic values dynamically or use clearly fake test-only strings matching existing repo patterns.
