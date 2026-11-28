# OpenMechanic V1.12 Research: Automotive Data Hub, NHTSA Bulk TSBs, Wholesaler Punchout & Commercial Labor-Guide Adapters

**Owner:** `datahub-researcher`  
**Target Artifact:** `docs/research/09-automotive-data-hub-and-wholesalers.md`  
**Audience:** `@datahub-architect`, `@critic-gate`, `@coordinator`, and V1.12 Engineering Swarm  
**Scope:** Codebase audit, legal/IP boundaries, PostgreSQL 17 caching & indexing, partner-gated wholesaler punchout + `BigInt` pricing/commission ledger, and commercial labor-guide adapter architecture across four pillars:
1. **Legal & IP Firewall:** Separating uncopyrightable objective mechanical facts (fluid specs, lug/drain torques, tire PSI, BCI battery, spark gap, general mileage/month maintenance intervals) and U.S. public-domain NHTSA ODI TSB/recall flat-files from copyrighted OEM procedures, wiring diagrams, and ACES/PIES reference tables, plus strict `https://static.nhtsa.gov/` SSRF allowlisting.
2. **NHTSA ODI TSB Bulk Flat-File & Recall Caching:** Reusing `parseNhtsaTsbStream` / `syncNhtsaTsbs` (`apps/worker/src/jobs/nhtsa-tsb-sync.ts`), batch `ON CONFLICT` upserts, `(lower(make), lower(model), model_year)` B-tree + `pg_trgm` GIN indexing on `summary`, and caching live recall responses locally without leaking shop-scoped data.
3. **Official Partner-Gated Wholesaler Punchout (`PartsTech`, `Nexpart`, `Worldpac`):** `WHOLESALER_CART_IMPORT` idempotency, `428 PARTNER_CREDENTIALS_REQUIRED` when unconfigured in `LIVE` mode, clearly-badged opt-in `SANDBOX` workflow for preview/testing, `BigInt` customer retail sell price calculation via `calculatePartSellPrice` (strictly excluding core charges from markup), linked PO creation (`po_source`), and commission/rebate ledger accounting (`calculateMarketplaceFeeCents`).
4. **Commercial Labor-Guide Adapters (`MOTOR DaaS`, `Autodata`, `HaynesPro`):** Implementing `KnowledgeAndLaborProvider` (`packages/contracts/src/adapters.ts`) paired seamlessly with automatic closed-RO historical `percentile_cont(0.5)` / `percentile_cont(0.75)` labor times, `job_intel_playbooks`, `canned_jobs`, and objective maintenance intervals.

---

## Executive Summary & Codebase Baseline Audit

### Verified OpenMechanic Codebase Baseline
1. **Objective Service Specs (`packages/db/migrations/0009_setup_specs_and_fleet_ar.sql`, `apps/api/src/routes/vehicle-specs.ts`, `apps/web/src/components/counter/VehicleQuickSpecsCard.tsx`):**
   - `public.vehicle_service_specs` (`0009` lines 260–312) already stores objective mechanical specs (`oil_viscosity`, `oil_capacity_quarts`, `oil_filter_part`, `drain_plug_torque_ft_lb`, `lug_nut_torque_ft_lb`, `tire_psi_front`, `tire_psi_rear`, `coolant_spec`, `spark_plug_gap_in`, `battery_bci_group`, `notes`) with `ENABLE + FORCE ROW LEVEL SECURITY` scoped to authenticated `om_app` sessions (`current_setting('app.current_shop_id', true)::uuid IS NOT NULL`) and `REVOKE ALL ... FROM om_portal`.
   - `VehicleQuickSpecsCard.tsx` (`data-testid="z42-vehicle-quick-specs"`) renders copyable spec chips plus `ExternalDeepLinkLauncher` links (`ALLDATA`, `PRO_DEMAND`, `IDENTIFIX` from `packages/contracts/src/deep-links.ts`) and custom `shops.repair_data_url_template`.
   - **V1.12 Gap:** `vehicle_service_specs` currently lacks `transmission_fluid_spec`, `brake_fluid_spec`, and `fuel_type`, and has no seeded catalog of common US vehicles or objective mileage/month maintenance intervals.
2. **NHTSA Public-Domain Providers & Worker (`packages/contracts/src/nhtsa.ts`, `apps/worker/src/jobs/nhtsa-tsb-sync.ts`, `apps/api/src/routes/job-intel.ts`):**
   - `NhtsaVehicleProvider` (`packages/contracts/src/nhtsa.ts:126–331`) queries `vpic.nhtsa.dot.gov/api/vehicles` and `api.nhtsa.gov/recalls/recallsByVehicle` with a `2500ms` `AbortController` timeout and returns `vinSpecificRecallVerified: false`.
   - `apps/worker/src/jobs/nhtsa-tsb-sync.ts` implements `parseNhtsaTsbStream` (line 241) and `syncNhtsaTsbs` (line 327) with `DEFAULT_NHTSA_ODI_TSB_URL = 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt'`, streaming chunk decoding, delimiter auto-detection (`\t`, `|`, `,`), header normalization, `AbortController`, and exponential backoff retries.
   - **V1.12 Gaps:**
     - `syncNhtsaTsbs` accepts an arbitrary `feedUrl?: string` **without SSRF validation** (`https://static.nhtsa.gov/` allowlist missing).
     - `syncNhtsaTsbs` currently returns parsed records in memory (`matchedRecords`); there are **no PostgreSQL persistence tables** (`nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`) yet, and `maxRecords` breaks out of the `for await` loop at line 404 before `parseNhtsaTsbStream` reaches line 307 (`options.onStats`), leaving `totalLinesRead = 0` on early termination.
     - `job-intel.ts` (`GET /v1/job-intel/lookup`) calls live `nhtsaProvider.getSafetyAlerts` and `complaintsFetcher` on every lookup without a PostgreSQL recall/TSB cache, so offline or timed-out NHTSA requests return empty arrays (`nhtsaDegraded: true`).
3. **Wholesaler Punchout & Finance Primitives (`apps/adapters/src/providers/parts.ts`, `apps/adapters/src/server.ts`, `packages/finance/src/{matrices,marketplace}.ts`, `apps/api/src/routes/{integrations,marketplace,parts}.ts`):**
   - `PartsTechAdapter`, `NexpartAdapter`, and `WorldpacAdapter` (`apps/adapters/src/providers/parts.ts:85–407`) implement `PartsProcurementProvider`, enforce `assertOfficialPartsApiOnly` (blocking `rockauto.com`, `autozone.com`, `autozonepro.com`, `oreillyauto.com`, `firstcallonline.com` with `403 SCRAPING_FORBIDDEN`), and throw `PartnerCredentialsRequiredError` (`428 PARTNER_CREDENTIALS_REQUIRED`) when keys are missing.
   - `packages/finance/src/matrices.ts` exposes `BigInt` `calculatePartSellPrice(unitCostCents, matrix)` and `calculatePartLinePricing` (strictly excluding `corePriceCents` from markup and GP%).
   - `packages/finance/src/marketplace.ts` exposes `BigInt` `calculatePoPartsSubtotalCents` and `calculateMarketplaceFeeCents` (capped at `MAX_MARKETPLACE_COMMISSION_BPS = 2500`, strictly excluding core charges, freight, and sales tax).
   - `purchase_orders.po_source` (`0008` line 130) already allows `('MANUAL', 'MARKETPLACE', 'PARTSTECH', 'NEXPART', 'WORLDPAC')`.
   - **V1.12 Gaps:**
     - **Credential key mismatch:** `apps/web/src/app/(counter)/counter/settings/page.tsx:132–162` saves `partstech` (`api_key`, `account_number`), `worldpac` (`username`, `password`, `account_number`), and `nexpart` (`username`, `password`, `seller_id`) in `shop_integrations`, whereas `apps/adapters/src/providers/parts.ts` checks `apiKey` + `partnerKey` (PartsTech), `partnerId` + `username` + `password` (Nexpart), and `apiToken` + `accountNumber` (Worldpac). V1.12 must normalize/bridge `shop_integrations` credential keys cleanly!
     - `idempotency_keys.scope` CHECK (`0011` lines 40–49) has 7 scopes (`PO_SUBMIT`, `MARKETPLACE_ORDER`, `PAYMENT`, `PORTAL_AUTH`, `BATCH_PAYMENT`, `CAMPAIGN_SEND`, `PROMO_REDEEM`) and needs `'WHOLESALER_CART_IMPORT'` added without dropping any existing scope.
     - No `wholesaler_punchout_sessions` table or API route exists yet to launch punchouts, return `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode, support an explicitly badged opt-in `SANDBOX` preview flow, or idempotently import carts into RO `line_items` + linked `purchase_orders`.
4. **Commercial Labor Guides & Closed-RO Historical Times (`packages/contracts/src/adapters.ts`, `apps/api/src/routes/job-intel.ts`, `packages/db/migrations/0011_scheduler_campaigns_and_retention.sql`):**
   - `KnowledgeAndLaborProvider` (`packages/contracts/src/adapters.ts:133–146`) defines `searchLaborTimes`, `lookupDtc`, `searchLocalManuals?`, and `buildExternalDeepLinks`, but **zero adapters** currently implement it in `apps/adapters/`.
   - `shop_integrations.provider` CHECK (`0011` lines 71–73) permits 7 providers (`'twilio'`, `'stripe'`, `'partstech'`, `'worldpac'`, `'nexpart'`, `'carfax'`, `'smtp'`) and needs `'motor_daas'`, `'autodata'`, `'haynespro'` added while preserving all 7 existing values.
   - `apps/api/src/routes/job-intel.ts:224–293` already computes `percentile_cont(0.25)`, `percentile_cont(0.50)`, and `percentile_cont(0.75)` over closed/invoiced/ready RO `tech_time_entries` (`JOB_WORK`, `5..1440` min) with `YMM` (`sample_count >= 3`) $\to$ `SHOP_WIDE` fallback and `underbilled_warning`.

---

## Pillar 1: Legal & IP Firewall

### 1.1 U.S. Copyright Separation: Objective Facts & Public Domain vs. Proprietary OEM IP

OpenMechanic operates as an open-source, Apache-2.0 / self-hostable shop management platform. Bundling or scraping copyrighted automotive repair manuals, wiring diagrams, or commercial flat-rate labor books would expose both the project and self-hosting shops to severe copyright and DMCA/EULA liability. V1.12 enforces a strict four-zone data firewall:

| Data Category | Legal Basis | Permissible Storage & Display in OpenMechanic | Strictly Prohibited |
| :--- | :--- | :--- | :--- |
| **Objective Mechanical Specifications** (`oil_viscosity`, `oil_capacity_quarts`, `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type`, `drain_plug_torque_ft_lb`, `lug_nut_torque_ft_lb`, `tire_psi_front/rear`, `coolant_spec`, `spark_plug_gap_in`, `battery_bci_group`) | **17 U.S.C. § 102(b)** & *Feist Publications, Inc. v. Rural Telephone Service Co.*, 499 U.S. 340 (1991) — facts, physical measurements, and numerical constants lack copyrightable authorship. | Store in `vehicle_service_specs`, seed curated North American objective spec catalogs, edit per-shop, copy to clipboard, and surface on Bay/Counter/Data Hub views. | Copying prose repair narratives, sequence-of-operations steps, or OEM graphic tables verbatim from factory service manuals or commercial portals. |
| **General Maintenance Intervals** (e.g., 5,000–7,500 mi / 6-mo oil & filter, 30,000 mi / 24–36 mo brake fluid flush, 60,000–100,000 mi spark plugs/coolant) | **17 U.S.C. § 102(b)** — mileage/month cadence facts and standard preventative service categories. | Store in `vehicle_maintenance_schedules` (`make`, `model`, `year_from`, `year_to`, `service_code`, `title`, `interval_miles`, `interval_months`, `is_severe_duty`), evaluate deterministically against vehicle odometer. | Reproducing proprietary OEM maintenance schedule PDF artwork, copyrighted inspection checklists verbatim, or ACES/PIES `PCdb` taxonomy dumps. |
| **NHTSA vPIC, Recalls, Complaints & ODI TSB Metadata/Summaries** | **17 U.S.C. § 105** — works of the U.S. federal government are in the **public domain** domestically ([NHTSA Datasets & APIs](https://www.nhtsa.gov/nhtsa-datasets-and-apis)). | Stream & persist ODI flat-file fields (`tsb_id`, `nhtsa_id`, `document_id`, `make`, `model`, `model_year`, `component`, `summary`, `issue_date`, `mfr_comm_type`) and cache `api.nhtsa.gov` recall metadata (`campaign_number`, `component`, `summary`, `consequence`, `remedy`, `park_it`, `park_outside`). | Mirroring or redistributing full-text automaker-authored PDF attachments hosted under NHTSA manufacturer communications (`49 CFR § 579.5`), which remain automaker-copyrighted. |
| **Commercial Repair Data, Wiring Diagrams & Flat-Rate Labor Books** (`MOTOR DaaS`, `Autodata`, `HaynesPro`, `ALLDATA`, `ProDemand`, `Identifix`, `Auto Care ACES/PIES`) | **Proprietary / Commercial License** — copyrighted compilations, illustrations, and licensed labor-time estimates. | 1. **Zero-scraping deep links** (`ExternalDeepLinkLauncher`, `repair_data_url_template`) opening the shop's own browser subscription.<br>2. **Partner-gated BYO adapters** (`motor_daas`, `autodata`, `haynespro`) requiring active tenant credentials in `shop_integrations`; HTTP `428` when unconfigured.<br>3. **Tenant-private FSM uploads** (`shop_fsm_documents` strictly isolated by `shop_id` RLS). | Bundling ACES `VCdb`/`PCdb` tables, bundling `MOTOR`/`Autodata`/`HaynesPro` databases, caching licensed commercial labor times globally across tenants, or scraping web portals (`assertOfficialPartsApiOnly`). |

> [!IMPORTANT]
> **Cross-Tenant & Seed Hygiene Rule (`DEBRAND_CLEAN`):** Seeded catalogs (`us-vehicle-specs.ts`, `maintenance-schedules.ts`, `nhtsa-tsb-sample.ts`) must contain strictly objective/public-domain data and use clean, generic or real public-domain manufacturer/model identifiers with zero references to prohibited competitor or non-genuine demo strings (`DEBRAND_CLEAN`).

### 1.2 Strict `https://static.nhtsa.gov/` SSRF Allowlisting

In `apps/worker/src/jobs/nhtsa-tsb-sync.ts:330`, `syncNhtsaTsbs` currently forwards `options.feedUrl` directly to `fetchFn(feedUrl, ...)`. Once an authenticated API route (e.g., `POST /v1/data-hub/nhtsa/sync`) triggers `syncNhtsaTsbs` with an optional operator-supplied `feed_url`, an unvalidated URL creates a classic **Server-Side Request Forgery (SSRF)** vector against cloud metadata (`169.254.169.254`), Docker internal services (`postgres:5432`, `adapters:4200`), or shop LAN hosts.

**Mandatory SSRF Defense-in-Depth Rules for `assertAllowedNhtsaFeedUrl(rawUrl: string)`:**
1. **Strict Scheme & Exact Hostname Allowlist:**
   - Parse with `new URL(rawUrl)`. Reject invalid URLs with `NhtsaSyncError('INVALID_FEED_URL', ..., 400)`.
   - Require `url.protocol === 'https:'` (never `http:`, `file:`, `ftp:`, `data:`).
   - Require `url.hostname.toLowerCase() === 'static.nhtsa.gov'` (exact host match—never substring `includes('static.nhtsa.gov')` which `static.nhtsa.gov.evil.com` or `?q=static.nhtsa.gov` could bypass!).
   - Require `url.port === '' || url.port === '443'`.
   - Reject embedded credentials: `url.username !== '' || url.password !== ''`.
   - Restrict path prefix to `/odi/ffdd/` (e.g., `/odi/ffdd/tsbs/...`), blocking arbitrary paths even on the host.
2. **Redirect & DNS Rebinding Hardening:**
   - Pass `redirect: 'manual'` (or `'error'`) in `fetchFn(feedUrl, { ... })` so a `301`/`302` redirect cannot pivot an allowed `https://static.nhtsa.gov/...` request to an internal IP (`http://127.0.0.1/...` or `http://169.254.169.254/...`). If `3xx` redirects on `static.nhtsa.gov` must ever be followed, re-run `assertAllowedNhtsaFeedUrl(location)` on every hop (max 2 hops).
3. **Test Harness Isolation:**
   - Unit tests that supply a mock `fetchFn` with a `https://static.nhtsa.gov/odi/ffdd/tsbs/test.csv` URL pass the exact allowlist naturally (`apps/worker/tests/worker.test.ts:97` already uses `https://static.nhtsa.gov/odi/ffdd/tsbs/test.csv`!). Only if an explicit `allowLocalTestUrl` internal test flag is ever needed should it remain strictly unexposed from HTTP request schemas.

---

## Pillar 2: NHTSA ODI TSB Bulk Flat-File & Recall Caching

### 2.1 Streaming Parser Reuse & Hardening (`nhtsa-tsb-sync.ts`)

`apps/worker/src/jobs/nhtsa-tsb-sync.ts` already provides a production-quality streaming foundation:
- **`parseNhtsaTsbStream(chunks, options)`** (lines 241–308):
  - Decodes `Uint8Array` chunks incrementally via `new TextDecoder('utf-8')` (`{ stream: true }`), safely handling multi-byte UTF-8 sequences split across TCP chunk boundaries.
  - Auto-detects `\t` (NHTSA ODI flat-file native format), `|`, or RFC-4180 quoted `,` delimiters on the first non-empty line (`detectDelimiter`, lines 84–91).
  - Detects optional header rows (`looksLikeHeaderRow`, lines 125–133) or falls back to `DEFAULT_HEADER_COLUMNS` (`NHTSA_ID`, `MFR_COMM_ID`, `MFR_COMMTYPE`, `DATE_RECEIVED`, `BULLETIN_NO`, `MAKE`, `MODEL`, `MODEL_YR`, `COMPONENT`, `SUMMARY`).
  - Normalizes `YYYYMMDD` dates (`20240315` $\to$ `2024-03-15`), validates 4-digit model years (`1900..2100`), uppercases `make`/`model`, and derives deterministic `tsbId = bulletinNo || nhtsaId || ${make}-${model}-${modelYear ?? 'NA'}-${issueDate ?? 'NA'}`.
- **Recommended V1.12 Enhancements to `nhtsa-tsb-sync.ts`:**
  1. **Call `assertAllowedNhtsaFeedUrl(feedUrl)`** at the start of `syncNhtsaTsbs` before any retry loop (marking `INVALID_FEED_URL` non-retryable in `isRetryableError`).
  2. **Emit `onStats` inside a `finally` block** in `parseNhtsaTsbStream` so `totalLinesRead` and `skippedMalformedCount` are always reported even when `maxRecords` breaks early (`line 404`), and cancel the response body stream cleanly on early break (`await stream.return?.()`).
  3. **Canonical Deduplication Key for Batch Upserts:**
     - Real NHTSA ODI TSB flat files (`TSBS_RECEIVED_2020-2024.txt`) often contain multiple rows for the same `nhtsa_id` + `(make, model, model_year)` or missing `bulletin_no`.
     - Define a deterministic natural uniqueness key on `nhtsa_tsb_records` using a generated or expression unique index:
       `(lower(make), lower(model), coalesce(model_year, 0), coalesce(nhtsa_id, ''), tsb_id)`
       (or `source_key` SHA-256 / normalized composite `(lower(make), lower(model), coalesce(model_year, 0), tsb_id)`).
     - Before issuing a batch multi-row `INSERT ... ON CONFLICT DO UPDATE`, deduplicate records within each `onBatch` chunk (`batchSize = 200`–`500`) by that exact conflict key in a `Map`—preventing PostgreSQL `ERROR: ON CONFLICT DO UPDATE command cannot affect row a second time`!
  4. **Bulk `UNNEST` Batch Upsert Pattern:**
     - Passing parallel typed arrays (`UNNEST($1::text[], $2::text[], $3::int[], ...)`) executes **1 round-trip per 250–500 TSBs** instead of 250–500 sequential `INSERT` statements, allowing 100k+ ODI flat-file rows to ingest cleanly in worker memory without OOM or connection pool starvation.
  5. **Sync Audit Trail (`nhtsa_sync_runs`):**
     - Record `id`, `feed_url`, `status` (`RUNNING | SUCCEEDED | FAILED`), `total_lines_read`, `parsed_count`, `upserted_count`, `skipped_malformed_count`, `error_message`, `started_at`, `finished_at`.

### 2.2 PostgreSQL 17 Indexing Strategy (`(lower(make), lower(model), model_year)` + `pg_trgm` GIN)

`pg_trgm` is already enabled in `packages/db/migrations/0001_initial_schema.sql` (`vendor_catalog_items` and `job_intel_playbooks` already use `gin_trgm_ops`). For `nhtsa_tsb_records` and `nhtsa_recall_records`:

1. **Primary Vehicle Lookup (B-Tree):**
   ```sql
   CREATE INDEX idx_nhtsa_tsb_ymm
     ON public.nhtsa_tsb_records (lower(make), lower(model), model_year);

   CREATE INDEX idx_nhtsa_recall_ymm
     ON public.nhtsa_recall_records (lower(make), lower(model), model_year);
   ```
   - Supports exact `(lower(make), lower(model), model_year)` dossier lookups (`WHERE lower(make) = lower($1) AND lower(model) = lower($2) AND ($3::int IS NULL OR model_year = $3)`) in `< 1–2 ms` even at hundreds of thousands of rows.
2. **Keyword / Symptom Search Across TSB Summaries (`pg_trgm` GIN):**
   ```sql
   CREATE INDEX idx_nhtsa_tsb_summary_trgm
     ON public.nhtsa_tsb_records USING GIN (summary gin_trgm_ops);
   ```
   - Accelerates `summary ILIKE '%misfire%'` or `summary ILIKE '%shudder%'` combined with YMM predicates via PostgreSQL BitmapAnd / Bitmap Index Scan.
   - Note: For short tokens (`< 3` chars like `AC` or `O2`), `component` / `tsb_id` filters combine with the YMM B-tree index so queries never degrade into full-table scans.

### 2.3 Caching Live Recall Responses Without Leaking Shop-Scoped Data

OpenMechanic enforces strict multi-tenant isolation (`0002_rls_and_triggers.sql`) with two DB roles: `om_app` (authenticated staff session with `app.current_shop_id` set via `runTenantTx`) and `om_portal` (unauthenticated customer portal / driver routes).

**How to Cache Live NHTSA Recalls Safely:**
1. **Zero Tenant Data in Public Catalog Tables:**
   - `nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`, and `vehicle_maintenance_schedules` (for global `NULL` shop_id entries, or pure global tables) **must NEVER contain** `shop_id`, `customer_id`, `vehicle_id`, `vin`, `license_plate`, `ro_id`, or shop notes.
   - Cache key is strictly public-domain YMM: `(lower(make), lower(model), model_year, campaign_number)`.
   - Because NHTSA `recallsByVehicle` returns identical public-domain US DOT data for `(2021, Toyota, 4Runner)` regardless of which shop queries it, caching it in `nhtsa_recall_records` carries **zero cross-tenant leakage**.
2. **Mandatory `ENABLE + FORCE ROW LEVEL SECURITY` + `om_portal` Revocation:**
   - Follow the exact pattern established in `packages/db/migrations/0009_setup_specs_and_fleet_ar.sql:295–312` for `vehicle_service_specs`:
     - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`
     - `ALTER TABLE ... FORCE ROW LEVEL SECURITY;`
     - `om_app` policy requiring `NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL` (on global public-domain tables) or `shop_id IS NULL OR shop_id = current_shop_id` (if a table like `vehicle_maintenance_schedules` supports optional shop-custom overrides alongside global defaults, with `WITH CHECK (shop_id = current_shop_id)` so shops can only write their own overrides and never mutate global rows!).
     - `REVOKE ALL ON ... FROM om_portal;` (portal/driver endpoints never query internal staff catalog tables directly without explicit sanitized server-side projection).
3. **Stale-While-Revalidate / Graceful Offline Cache Flow:**
   - Track `fetched_at TIMESTAMPTZ` (and `expires_at` / `24h` TTL) on `nhtsa_recall_records`.
   - On dossier lookup:
     1. Read cached `nhtsa_recall_records` for `(make, model, year)`.
     2. If fresh (`max(fetched_at) > now() - interval '24 hours'`) or `offline` / live NHTSA API fails (`2500ms` timeout), return cached recalls immediately (`cache_hit: true`, `degraded: liveFailed`).
     3. If stale/empty, fetch live via `NhtsaVehicleProvider.getSafetyAlerts(ymm)`, upsert into `nhtsa_recall_records` (`ON CONFLICT (lower(make), lower(model), model_year, campaign_number) DO UPDATE`), and always return `vin_specific_recall_verified: false` with the reminder to verify VIN-specific completion at `https://www.nhtsa.gov/recalls`.

---

## Pillar 3: Official Partner-Gated Wholesaler Punchout (`PartsTech`, `Nexpart`, `Worldpac`)

### 3.1 Existing Adapter & Credential Inventory (and Key Normalization Fix)

Inspecting `apps/adapters/src/providers/parts.ts`, `apps/api/src/routes/integrations.ts`, and `apps/web/src/app/(counter)/counter/settings/page.tsx` reveals an important integration detail:

| Wholesaler | `PartsProcurementProvider` (`parts.ts`) | Expected Adapter Cred Keys (`parts.ts`) | Current Settings UI Keys (`settings/page.tsx:132–162`) | Required V1.12 Normalization |
| :--- | :--- | :--- | :--- | :--- |
| **PartsTech** | `PartsTechAdapter` (`id = 'partstech'`, `PUNCHOUT`, `https://api.partstech.com`) | `apiKey`, `partnerKey` | `api_key`, `account_number` | Accept `api_key` $\to$ `apiKey`; accept `partner_key` OR `account_number` OR `PARTSTECH_PARTNER_KEY` env fallback; add `partner_key` field in Settings UI. |
| **WHI Nexpart** | `NexpartAdapter` (`id = 'nexpart'`, `PUNCHOUT`, `https://api.nexpart.com`) | `partnerId`, `username`, `password` | `username`, `password`, `seller_id` | Accept `partner_id` OR `seller_id` OR `NEXPART_PARTNER_ID` env fallback $\to$ `partnerId`; `username`, `password`. |
| **Worldpac speedDIAL 2.0** | `WorldpacAdapter` (`id = 'worldpac'`, `DIRECT_API`, `https://oms.worldpac.com`) | `apiToken`, `accountNumber` | `username`, `password`, `account_number` | Accept `api_token` OR `api_key` OR `password` $\to$ `apiToken`; `account_number` $\to$ `accountNumber`. |

All three adapters strictly enforce `assertOfficialPartsApiOnly` (`403 SCRAPING_FORBIDDEN` for `rockauto.com`, `autozone.com`, `autozonepro.com`, `oreillyauto.com`, `firstcallonline.com`).

### 3.2 `LIVE` Mode `428 PARTNER_CREDENTIALS_REQUIRED` vs. Opt-In `SANDBOX` Workflow

1. **Strict `LIVE` Mode Default:**
   - When `POST /v1/wholesaler/punchout/sessions` is invoked with `mode: 'LIVE'` (the default), the API decrypts `shop_integrations` for `(shop_id, provider)` via `loadDecryptedIntegrationCredentials` (`apps/api/src/routes/integrations.ts:117–142`) and checks `process.env` partner keys.
   - If required partner credentials are missing or `is_active = false`, the API **must fail fast with HTTP `428` (`PARTNER_CREDENTIALS_REQUIRED`)**, returning structured remediation metadata (`provider`, `missing_fields`, `scraping_forbidden: true`, `sandbox_available: true`) so the UI never pretends a live distributor API call succeeded.
2. **Clearly-Badged Opt-In `SANDBOX` Workflow:**
   - Self-hosted shops and demos evaluating OpenMechanic before obtaining commercial PartsTech/Nexpart/Worldpac partner keys need to test the full punchout $\to$ cart import $\to$ matrix markup $\to$ linked PO $\to$ commission ledger workflow end-to-end.
   - Only when the user/client **explicitly opts in** by passing `mode: 'SANDBOX'` (e.g., clicking a clearly-labeled **"Launch Sandbox Punchout Preview"** action in the UI):
     - Create a `wholesaler_punchout_sessions` row with `mode = 'SANDBOX'`, `status = 'OPEN'`, a deterministic sandbox session token, and curated vehicle-aware sample cart items (respecting `DEBRAND_CLEAN` and zero real distributor credentials).
     - UI must display a high-contrast **`SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER`** badge on the punchout drawer, imported cart preview, and any resulting `SANDBOX` PO/session record.

### 3.3 `WHOLESALER_CART_IMPORT` Idempotency

Double-clicks, punchout callback retries, or mobile network drops during cart return must never duplicate RO line items or Purchase Orders:
1. **Enum & DB Constraint Extension:**
   - Add `'WHOLESALER_CART_IMPORT'` to `IdempotencyScopeValues` in `packages/contracts/src/enums.ts:330–338`.
   - In `0012_automotive_data_hub.sql`, drop and re-create `idempotency_keys_scope_check` preserving **all 7 existing scopes** plus `'WHOLESALER_CART_IMPORT'`:
     `('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH', 'BATCH_PAYMENT', 'CAMPAIGN_SEND', 'PROMO_REDEEM', 'WHOLESALER_CART_IMPORT')`.
2. **Transaction Serialization & Payload Hash Check (matching `marketplace.ts:817–854`):**
   - Require `Idempotency-Key` header (or `idempotency_key` body field; `400 IDEMPOTENCY_KEY_REQUIRED` if missing).
   - Acquire `SELECT pg_advisory_xact_lock(hashtext('whs:' || $1 || ':' || $2))` inside `runTenantTx`.
   - Compute `requestHash = sha256Json(body)`.
   - Query `idempotency_keys WHERE shop_id = $1 AND scope = 'WHOLESALER_CART_IMPORT' AND idempotency_key = $2`:
     - If present and `request_hash !== requestHash` $\to$ throw `409 IDEMPOTENCY_KEY_REUSED`.
     - If present and `request_hash === requestHash` $\to$ return stored `response_jsonb` with `idempotent_replay: true` (`200`).
     - Otherwise execute the import, persist `idempotency_keys`, write `audit_logs`, and return `201` (`idempotent_replay: false`).

### 3.4 `BigInt` Retail Pricing (Core Exclusion), Linked PO Creation (`po_source`), & Commission Ledger

Every dollar calculation on cart import must use `@openmechanic/finance` `BigInt` primitives with **zero IEEE-754 floating-point math**:

1. **Customer Retail Sell Price via `calculatePartSellPrice` (`packages/finance/src/matrices.ts:74–196`):**
   - Load shop's active `parts_matrices` (`loadShopPricingContext` from `apps/api/src/financial-service.ts`).
   - Pass **only** `unitCostCents = BigInt(item.unit_cost_cents)` into `calculatePartSellPrice(unitCostCents, pricingCtx.defaultPartsMatrix)` (never include `core_cost_cents`!).
   - Set on created RO `line_items` (when `ro_id` / `job_id` is supplied):
     - `unit_cost_cents`: wholesale part cost (no core)
     - `unit_price_cents`: `Number(markup.unitSellCents)`
     - `core_cost_cents`: `item.core_cost_cents`
     - `core_price_cents`: `item.core_cost_cents` (pass-through 1:1 deposit, zero markup!)
     - `matrix_tier_label`: `markup.tierLabel`
     - `line_subtotal_cents`: `mulDivHalfUp(qtyMicro, markup.unitSellCents, 10000n)` (core tracked separately in `core_price_cents`, matching OpenMechanic's `Core Exclusion Invariant`).
   - Recompute RO job/estimate totals consistently if adding to an open/draft RO (rejecting locked/authorized revisions cleanly or respecting existing `line_items` auth guardrails).

2. **Linked PO Creation (`po_source`) & Commission/Rebate Ledger (`calculateMarketplaceFeeCents`):**
   - Resolve or auto-match the shop's `vendors` row for the wholesaler (`adapter_type IN ('PARTSTECH', 'NEXPART', 'WORLDPAC')`, or explicit `vendor_id`), and optionally `supplier_branch_id`.
   - Set `po_source` to `'PARTSTECH' | 'NEXPART' | 'WORLDPAC'` (`0008` line 130 already enforces this exact CHECK constraint!).
   - Compute commission/rebate strictly via `packages/finance/src/marketplace.ts`:
     ```ts
     const partsSubtotalCents = calculatePoPartsSubtotalCents(
       items.map((l) => ({
         qtyMicro: qtyToMicro(l.qty),
         unitCostCents: BigInt(l.unit_cost_cents), // NEVER core_cost_cents!
       })),
     );
     const estimatedFeeCents = calculateMarketplaceFeeCents({
       partsSubtotalCents,
       commissionBps, // 0..2500 integer bps from supplier_branch or vendor contract
       cancelled: false,
     });
     ```
   - Insert `purchase_orders` (`po_source`, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, `ro_id`, `vendor_id`) and `po_lines` (`ro_line_item_id` linked back to `line_items.po_line_id`).
   - Expose a **Wholesaler & Marketplace Commission Ledger** query (`GET /v1/wholesaler/commissions`) aggregating `purchase_orders` (`po_source`, `status`, net parts spend excluding cores/cancelled lines, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, `mode`/sandbox indicator) so shop owners and marketplace operators can reconcile rebates and attribution fees cleanly.

---

## Pillar 4: Commercial Labor-Guide Adapters (`MOTOR DaaS`, `Autodata`, `HaynesPro`) Paired with Historical Labor Times, Playbooks, Canned Jobs & Maintenance Intervals

### 4.1 `KnowledgeAndLaborProvider` Contract & Commercial Adapter Architecture

`packages/contracts/src/adapters.ts:109–146` already defines `KnowledgeAndLaborProvider`:
```ts
export interface KnowledgeAndLaborProvider {
  readonly id: string;
  searchLaborTimes(
    q: { vin?: string; ymm: VehicleYmm; keyword: string },
    ctx: TenantCtx,
  ): Promise<LaborGuideEntry[]>;
  lookupDtc(code: string, ymm?: VehicleYmm): Promise<DtcEntry[]>;
  searchLocalManuals?(shopId: string, query: string, ymm?: VehicleYmm): Promise<FsmSnippet[]>;
  buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[];
}
```

**Three Commercial Partner-Gated Adapters in `apps/adapters/src/providers/labor-data.ts`:**

| Provider | `shop_integrations.provider` Key | Auth & API Protocol | Required BYO Credentials | Capabilities & Attribution |
| :--- | :--- | :--- | :--- | :--- |
| **MOTOR DaaS** | `'motor_daas'` | RESTful JSON DaaS (`Estimated Work Times`, VMRS/YMME/VIN) | `apiKey` (`api_key`), `partnerId` (`partner_id` / optional `secret_key`) | `LaborGuideEntry.source = 'MOTOR_DAAS'`, `operationCode` (MOTOR/VMRS op code), `laborHours`, `notes` (R&R notes, OEM overlap hints). |
| **Autodata API** | `'autodata'` | RESTful JSON + OAuth 2.0 Bearer (`Repair Times` & `Service Schedules`) | `clientId` (`client_id`), `clientSecret` (`client_secret`) or `apiKey` (`api_key`) | `LaborGuideEntry.source = 'AUTODATA'`, `operationCode`, `laborHours`, `notes`. |
| **HaynesPro WebService** | `'haynespro'` | REST/WebService (`Repair Times`, `Service Times`, `SmartCASE`) | `apiKey` (`api_key`), `distributorId` (`distributor_id` / `username`) | `LaborGuideEntry.source = 'HAYNESPRO'`, `operationCode`, `laborHours`, overlap-time deduction notes in `notes`. |

**Critical Security & Compliance Rules for Commercial Labor Adapters:**
1. **Extend `shop_integrations.provider` CHECK in `0012`:** Preserve all 7 existing values (`'twilio'`, `'stripe'`, `'partstech'`, `'worldpac'`, `'nexpart'`, `'carfax'`, `'smtp'`) and add `'motor_daas'`, `'autodata'`, `'haynespro'`. Update `INTEGRATION_PROVIDERS` in `apps/api/src/routes/integrations.ts` and `adapters` in `apps/api/src/routes/settings.ts`.
2. **Strict `428 PARTNER_CREDENTIALS_REQUIRED` Gate:** Just like `PartsTechAdapter`, if a commercial labor adapter is invoked without active tenant credentials in `shop_integrations`, it throws `428 PARTNER_CREDENTIALS_REQUIRED` (and never scrapes or redistributes cached copyrighted labor times across tenants).
3. **Graceful Degradation in Unified Data Hub Search:** When querying `/v1/data-hub/labor/search`, the unified orchestrator always returns the shop's **zero-license built-in sources** immediately (`200 OK`), and only queries configured commercial adapters (`motor_daas`, `autodata`, `haynespro`) when active credentials exist—listing unconfigured commercial providers cleanly as `configured: false` (`BYO_CREDENTIALS` upgrade prompt) rather than failing the whole search.

### 4.2 Seamless Pairing with Built-In Shop Intelligence

The unified Data Hub pairs commercial `KnowledgeAndLaborProvider` adapters (when licensed by the shop) with **four built-in, zero-copyright-risk intelligence layers** in one unified dossier & labor-search pipeline:

1. **Closed-RO Historical Actual Labor Times (`apps/api/src/routes/job-intel.ts:224–293`):**
   - Queries completed/ready/invoiced ROs (`ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')`) joined with `tech_time_entries` (`entry_kind = 'JOB_WORK'`, `ended_at IS NOT NULL`, `clocked_minutes BETWEEN 5 AND 1440`) and billed `line_items` (`line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')`).
   - Computes PostgreSQL `percentile_cont(0.25)`, `percentile_cont(0.50)` (recommended median), and `percentile_cont(0.75)` (buffer for seized/high-mileage jobs), plus `billed_median_hours` and `underbilled_warning` (`actual_median_hours > billed_median_hours * 1.2`).
   - Prioritizes YMM-specific history (`sample_count >= 3`) with automatic `SHOP_WIDE` fallback, surfaced alongside commercial book times so advisors immediately see *"Commercial Book: 1.8h | Shop Actual P50: 2.3h / P75: 2.8h"*.
2. **Shop & CC-BY-SA Playbooks (`job_intel_playbooks`):**
   - Surfaces `likely_causes_jsonb`, `pre_bid_gotchas` (TTY bolts, rust-belt seize risk, ADAS calibration triggers), `companion_parts_jsonb`, `tech_steps_jsonb`, `typical_hours`, and `verified_count` with strict provenance (`SHOP_AUTHORED`, `COMMUNITY_CC_BY_SA`, `NHTSA_DERIVED`, `HISTORICAL_LEARNED`).
3. **Shop Canned Jobs (`canned_jobs` + `canned_job_lines`):**
   - Matches standardized shop labor+parts packages by keyword/category so advisors can 1-click populate estimates directly from the Data Hub or Labor Search drawer.
4. **Objective Maintenance Intervals (`vehicle_maintenance_schedules` + `evaluateMaintenanceIntervals`):**
   - Deterministic mileage/month evaluation (`evaluateMaintenanceIntervals(mileage, intervals)`) categorizing intervals into `DUE_NOW`, `UPCOMING` (e.g., within `3,000` mi or `3` months), and `OK` based on `interval_miles`, `interval_months`, and `odometer_last`—turning intake mileage + objective specs (`vehicle_service_specs`) into immediate upsell/preventative-service recommendations without commercial API fees.

---

## Summary of Actionable Requirements for `@datahub-architect`

1. **Contracts (`packages/contracts/`):**
   - Preserve all 7 existing `IdempotencyScopeValues` and add `'WHOLESALER_CART_IMPORT'`.
   - Define strict Zod schemas in `packages/contracts/src/data-hub.ts` for: vehicle specs extensions (`transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type`), maintenance intervals + `evaluateMaintenanceIntervals(mileage, intervals)`, NHTSA TSB/recall cache records & sync triggers, unified labor entries (combining `MOTOR_DAAS`/`AUTODATA`/`HAYNESPRO` + `HISTORICAL_P50`/`HISTORICAL_P75` + `PLAYBOOK` + `CANNED_JOB`), wholesaler punchout sessions (`mode: 'LIVE' | 'SANDBOX'`), `WHOLESALER_CART_IMPORT` request/response, and commission ledger summaries.
2. **Database (`0012_automotive_data_hub.sql`):**
   - Add `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type` to `vehicle_service_specs`.
   - Preserve all 7 `idempotency_keys.scope` values + `'WHOLESALER_CART_IMPORT'`.
   - Preserve all 7 `shop_integrations.provider` values + `'motor_daas'`, `'autodata'`, `'haynespro'`.
   - Create `vehicle_maintenance_schedules`, `nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`, and `wholesaler_punchout_sessions`—all with `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL FROM om_portal`.
   - Add `(lower(make), lower(model), model_year)` B-tree indexes and `gin_trgm_ops` GIN index on `nhtsa_tsb_records.summary`.
   - Keep `seedTwoShops()` completely untouched (`1` customer invariant) and call `seedObjectiveCatalogs()` inside `seedGenuineMotorsDemoExtras()`.
3. **Worker & Adapters (`apps/worker/`, `apps/adapters/`):**
   - Add strict `https://static.nhtsa.gov/` SSRF validation (`assertAllowedNhtsaFeedUrl`) + batch `ON CONFLICT` upserts to `nhtsa-tsb-sync.ts`.
   - Normalize `shop_integrations` credential key aliases in `apps/adapters/src/providers/parts.ts`.
   - Implement `MotorDaasAdapter`, `AutodataAdapter`, `HaynesProAdapter` (`KnowledgeAndLaborProvider`) in `apps/adapters/src/providers/labor-data.ts` with `428 PARTNER_CREDENTIALS_REQUIRED` gating.
4. **API & UI (`apps/api/`, `apps/web/`):**
   - Enforce `BigInt` `calculatePartSellPrice` (core excluded from markup), `calculatePoPartsSubtotalCents`, `calculateMarketplaceFeeCents`, and `po_source` on `WHOLESALER_CART_IMPORT`.
   - Return `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode when wholesaler/labor keys are unconfigured; clearly badge opt-in `SANDBOX` punchout sessions and POs.
   - Expose unified Data Hub Dossier (`Z52` `/counter/data-hub`) and Wholesaler Punchout + Commission Ledger (`Z53` `/counter/parts`), plus `VehicleQuickSpecsCard` enhancements and `/counter/settings` commercial labor/parts integration cards.
