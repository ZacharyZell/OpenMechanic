# OpenMechanic — Master Architecture & Implementation Plan (Stage 1)

**Owner:** Strategic Planner (`@strategic-planner`)  
**Status:** Stage 1 Master Plan (Submitted for Gate 1 Pre-Build Audit)  
**Synthesizes:**
- [Competitor & Ecosystem Teardown](file:///Users/zacharyzell/OpenMechanic/docs/research/01-competitor-and-ecosystem-teardown.md) (`docs/research/01-competitor-and-ecosystem-teardown.md`)
- [Voice of the Mechanic: Reddit & Review Insights](file:///Users/zacharyzell/OpenMechanic/docs/research/02-reddit-and-review-insights.md) (`docs/research/02-reddit-and-review-insights.md`)
- [UI/UX Best Practices & Design System Blueprint](file:///Users/zacharyzell/OpenMechanic/docs/research/03-ui-ux-best-practices-and-blueprint.md) (`docs/research/03-ui-ux-best-practices-and-blueprint.md`)

---

## 1. Executive Vision, Target ICP & Open-Source Strategy

### 1.1 Vision & Product Wedge
OpenMechanic is an **all-in-one, self-hostable and cloud-ready open-source Shop Management System (SMS)** for independent automotive repair shops. It unifies three fragmented and rent-seeking layers of the automotive aftermarket stack:
1. **Counter Estimating, Workflow & Invoicing (SMS):** Keyboard-first Repair Order (RO) builder, automated tiered parts-markup and hierarchical labor matrices, BAR-compliant digital authorization trails, flat-rate vs. clocked technician timecards, and immutable financial ledgers.
2. **Shop-Floor Bay Inspection & Parts Procurement:** Offline-tolerant Progressive Web App (PWA) for Digital Vehicle Inspections (DVI) with finger-annotated photos/videos, paired with a unified **Purchase Order → Receiving → Core-Return Ledger → Warranty/RMA** workflow.
3. **Open Repair Knowledge & Pluggable Ecosystem:** Zero-cost public-domain vehicle data (NHTSA vPIC, Recalls, Complaints, ODI TSBs) and shop-owned local Factory Service Manual (FSM) search, bridged cleanly via BYO-credential deep-links and partner-certified adapters to commercial ecosystems (PartsTech, WHI Nexpart, Worldpac, ALLDATA, ProDemand, Identifix, MOTOR, QuickBooks, Xero, Stripe/Square/Helcim).

### 1.2 Target ICP (Ideal Customer Profile)
- **Primary ICP (V1 Beachhead): Persona B — 2–6 Bay Independent General Repair Shop**
  - *Profile:* Working owner, 1–2 service advisors at the front counter, 2–5 bay technicians.
  - *Pain Anchors:* Escaping `$300–$500+/mo` SaaS price hikes, per-seat fees, captive payment-processing spreads, fragile QuickBooks syncs, and legacy local SQL Server maintenance (R.O. Writer / Mitchell 1 Manager SE).
- **Secondary ICPs Supported by Same Core:**
  - **Persona A (Solo / Mobile Mechanic):** Single-operator PWA workflow on phone/tablet, offline drive-way tolerance, zero per-seat cost (`$0` self-hosted).
  - **Persona C (7–20 Bay Specialty & Fleet Shop):** Enabled in V1.5/V2 via Fleet Net-30 A/R aging, vehicle-specific fleet rate overrides, dedicated parts/dispatch Kanban, and granular RBAC + immutable audit trails.

### 1.3 Open-Source Licensing Strategy & Anti-Moat Guarantees
- **Recommended License Split (Strict OSI-Compliant, Zero-CLA):**
  - **Core Platform (`apps/web`, `apps/api`, `apps/worker`, `packages/db`, `packages/finance`):** **`AGPL-3.0-only`** with **Developer Certificate of Origin (`DCO`, `Signed-off-by`)** instead of a broad corporate CLA.
    - *Rationale:* Prevents predatory cloud vendors from taking OpenMechanic closed-source as a proprietary SaaS (solving the SaaS loophole via AGPL Section 13), while remaining 100% OSI-approved—explicitly rejecting non-OSI source-available traps like Torqvoice's Elastic License 2.0 (ELv2) or SSPL.
  - **Shared Contracts & Adapter SDK (`packages/contracts`):** **`Apache-2.0`** (explicitly one-way compatible into `AGPL-3.0`).
    - *Rationale:* Allows external adapters (including partner-gated or NDA-encumbered commercial integrations such as certified PartsTech/WHI Nexpart/MOTOR DaaS connectors or shop-specific proprietary ERPs) to execute **out-of-process over HTTP/JSON-RPC** (`apps/adapters/*` or external sidecar containers) across a strict process/network boundary without forcing partner-NDA credentials or commercial vendor SDKs under AGPLv3 copyleft.
  - **Zero Code Borrowing from Incompatible Repos:** Never copy code from `Torqvoice/torqvoice` (ELv2) or proprietary systems. Clean-room TypeScript implementation only; MIT dependencies (such as `Wal33D/dtc-database` code/pack if verified clean) integrate cleanly into Apache-2.0 / AGPL-3.0.
- **Self-Hosted vs. Cloud SaaS Parity:**
  - Feature parity is 100% identical between single-command self-hosted Docker Compose (`$0`) and managed multi-tenant Cloud SaaS.
  - **Explicit Anti-Features (Never Paywalled or Built):**
    1. Zero per-bay or per-user seat taxes in core.
    2. Zero captive payment-processing lock-in or penalties for external card terminals.
    3. Zero bundled/hostage websites or domains.
    4. Zero gated data exports (`1-Click Full Relational JSON/CSV/SQL + Media Bundle` is free in V1 Settings).
    5. Zero artificial "Accounting Link" monthly add-on tax.

### 1.4 Hard Legal, Copyright & Regulatory Boundaries
1. **OEM Repair Manuals & `charm.li` Firewall:** OpenMechanic's repo and container images **NEVER** bundle, mirror, scrape, or proxy copyrighted repair procedures, wiring diagrams, or labor tables from ALLDATA, Mitchell 1 ProDemand, Identifix, MOTOR, or **Operation CHARM (`charm.li`)** (whose *software* is MIT, but whose 1982–2013 manual dataset contains copyrighted OEM/commercial literature).
2. **Auto Care ACES/PIES (`VCdb`, `PCdb`, `PAdb`, `Qdb`) Firewall:** These schemas/databases require paid annual licensing (`~$2,500+/yr`) with strict non-redistribution EULAs. OpenMechanic **NEVER** ships VCdb/PCdb tables in its repo; licensed shops/operators supply their own ACES/PIES feeds or use certified partner adapters.
3. **Parts Portal Anti-Scraping Rule:** Never automate browser DOMs or scrape RockAuto, AutoZone, or O'Reilly (`First Call Online` / `oreillypro.com`), which violates ToS/CFAA and risks banning the shop's commercial account. Access is exclusively via official partner APIs (`PartsTech External API`, `WHI Nexpart NEXLINK/ORDERLINK`, `Worldpac speedDIAL 2.0 OMS`) or Manual/CSV/Paste-Cart entry.
4. **Clean Open Data Core:** Built-in vehicle intelligence uses exclusively US Government public-domain sources: **NHTSA vPIC** (`DecodeVinValues`), **NHTSA Recalls** (`recallsByVehicle`), **NHTSA Complaints**, and **NHTSA ODI TSB / Mfr Comms** flat files (`TSBS_RECEIVED_*.zip`, `MFR_COMMS_RECEIVED_*.zip`).
5. **PCI-DSS Scope Boundary (`SAQ A`):** OpenMechanic **NEVER** stores, transmits through its own form fields, or logs raw card PANs, CVVs, or track data. Online payments use hosted/tokenized flows (`Stripe Checkout/Elements`, `Square Web Payments`, `HelcimPay.js`); counter terminals record external settlement metadata (`card_last4`, `auth_code`, `provider_ref`).
6. **US State BAR Compliance Modes:** Configurable per-shop compliance profile (`CA_BAR`, `FL_559`, `NY_82`, `STANDARD`) enforcing statutory estimate ceilings, teardown disclosures, old-parts return flags, and 3-year immutable record retention.

---

## 2. System & Tech Stack Architecture

### 2.1 High-Level Stack & License Hygiene
Every infrastructure dependency is chosen for **OSI-permissive/open-source license hygiene** (explicitly avoiding Redis RSALv2/SSPL and archived/EOL MinIO):

| Layer | Technology Choice | License | Architectural Role |
| :--- | :--- | :--- | :--- |
| **Monorepo Orchestration** | `pnpm` Workspaces + `Turborepo` | MIT | Deterministic builds, strict package boundaries |
| **Frontend / PWA** | **Next.js 15 (App Router) + React 19 + TypeScript** + Tailwind CSS v4 + Radix UI + `cmdk` + Serwist (Workbox PWA) + `idb` | MIT | Unified app serving Desktop Counter (`/counter/*`), Offline Bay PWA (`/bay/*`), and SSR Zero-Login Customer Portal (`/approve/:token`) |
| **Backend API** | **Fastify 5 + TypeScript** + `fastify-type-provider-zod` + OpenAPI 3.1 | MIT | Transaction-scoped Postgres RLS enforcement, state machines, webhooks, SSE/WebSocket real-time hub |
| **Background Worker** | **BullMQ** on **Valkey 8** | Apache-2.0 / BSD-3-Clause | NHTSA ODI TSB ETL, PDF generation, SMS/email delivery, thumbnailing, accounting exports, webhook retries (Valkey replaces Redis) |
| **Primary Database** | **PostgreSQL 17** (`pgvector` optional for shop-owned FSM PDF RAG) + **PgBouncer** (transaction pooling in cloud mode) | PostgreSQL License | Multi-tenant RLS, integer-cent financial ledger, append-only `ro_revisions` & `audit_logs` |
| **Object Storage (S3)** | **Garage** (single-node default in Compose) or **SeaweedFS** (Apache-2.0 alternative) — **NEVER MinIO** (archived Feb 2026) | AGPLv3 / Apache-2.0 | Stores DVI photos/videos, signed PDF snapshots, shop-owned FSM PDFs via presigned multipart URLs |
| **Ingress / LAN TLS** | **Caddy 2** | Apache-2.0 | Automatic HTTPS (`internal` CA for shop LAN tablets so Camera + Service Worker Secure Context work on `192.168.x.x`, or Let's Encrypt for cloud) |
| **Out-of-Process Adapters** | Standalone Fastify/HTTP microservices in `apps/adapters/*` | Apache-2.0 (SDK) / BYO | Isolates third-party/NDA vendor integrations (PartsTech, Nexpart, Worldpac, MOTOR, QBO/Xero) across TCP/HTTP boundary |

### 2.2 Monorepo Layout
```text
OpenMechanic/
├── apps/
│   ├── web/                  # Next.js 15 UI (Counter, Bay PWA + IndexedDB outbox, Customer Portal)
│   ├── api/                  # Fastify 5 API server, RLS transaction middleware, SSE stream, OpenAPI
│   ├── worker/               # BullMQ worker (NHTSA ETL, PDF render, SMS/Email, QBO/Xero export)
│   └── adapters/             # Out-of-process HTTP adapter runtime (PartsTech, Nexpart, Worldpac, QBO, Stripe)
├── packages/
│   ├── contracts/            # [Apache-2.0] Zod schemas, OpenAPI specs, Adapter interfaces, State enums
│   ├── finance/              # [AGPL-3.0] Pure deterministic integer-cent math, matrices, split-tax engine
│   └── db/                   # [AGPL-3.0] Versioned SQL migrations, RLS policies, Drizzle typed schema, seeders
├── deploy/
│   ├── compose.yaml          # Single-command self-hosted stack (caddy, web, api, worker, postgres, valkey, garage)
│   ├── compose.cloud.yaml    # Production override adding PgBouncer transaction pooler
│   └── Caddyfile             # LAN internal TLS + reverse proxy routing (/api -> api, / -> web, /s3 -> garage)
└── docs/
    ├── research/             # Stage 1 research (locked)
    └── plan/                 # Stage 1 master plan & Gate 1 audit
```

### 2.3 Single-Command Self-Hosted Docker Compose & Cloud Parity
- **Self-Hosted (`docker compose -f deploy/compose.yaml up -d`):** Runs smoothly on a `$300` shop mini-PC (`4 vCPU, 8 GB RAM`) or `$20/mo` VPS:
  - `postgres:17-alpine` (with `pg_trgm`, `pgcrypto`)
  - `valkey:8-alpine`
  - `dxflrs/garage:v1.x` (lightweight S3 store, ~128–512 MB RAM baseline)
  - `caddy:2-alpine` (issues local LAN HTTPS cert or public ACME TLS so bay tablets get `navigator.mediaDevices` and Service Worker Background Sync)
  - `openmechanic-api`, `openmechanic-worker`, `openmechanic-web`
  - **Bucket CORS & Secret Key Provisioning:** `deploy/` Garage init script configures S3 bucket CORS with `ExposeHeaders: ["ETag"]` and `AllowedMethods: ["PUT", "GET", "HEAD"]` for direct browser multipart uploads, and provisions `ENCRYPTION_MASTER_KEY` / `ENCRYPTION_KEYRING_JSON` (versioned by `encryption_key_id`) for tenant secret encryption.
- **Cloud Multi-Tenant Mode (`compose.cloud.yaml`):** Inserts `pgbouncer` (`pool_mode = transaction`) between `api`/`worker` and `postgres`, and swaps `garage` env endpoint to managed S3/R2. Application code executes the **exact same `withTenantTx` transaction path** in both single-shop and multi-tenant deployments so RLS bugs are caught locally before production.

### 2.4 Real-Time Bay & Counter Updates
- `apps/api` publishes domain events (`ro.lane_changed`, `dvi.media_synced`, `po.parts_received`, `portal.customer_authorized`, `tech.timer_changed`) to Valkey Pub/Sub channels scoped by `shop_id`.
- Connected Counter & Bay clients subscribe via **Server-Sent Events (`GET /v1/events/stream`)** authenticated with session cookie/JWT and verified inside `withTenantTx`. SSE survives strict corporate/shop firewalls better than raw WebSockets and auto-reconnects with `Last-Event-ID`.

---

## 3. Stage 2A Contract Freeze Specification (Canonical Domain Model & Invariants)

### 3.1 Multi-Tenant PostgreSQL RLS & Pooler Contract (`S-01`, `S-02`)
1. **Non-Privileged Application Role:** Migrations run as `om_migrator` (table owner). Runtime `apps/api` and `apps/worker` connect **strictly** as `om_app` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`).
2. **Mandatory `ENABLE` + `FORCE ROW LEVEL SECURITY`:** Every tenant-scoped table includes `shop_id UUID NOT NULL` (and `organization_id UUID NOT NULL` on org-level tables) with:
   ```sql
   ALTER TABLE <table_name> ENABLE ROW LEVEL SECURITY;
   ALTER TABLE <table_name> FORCE ROW LEVEL SECURITY;
   CREATE POLICY tenant_isolation ON <table_name>
     FOR ALL TO om_app
     USING (shop_id = NULLIF(current_setting('app.current_shop_id', true), '')::uuid)
     WITH CHECK (shop_id = NULLIF(current_setting('app.current_shop_id', true), '')::uuid);
   ```
3. **Transaction-Scoped `SET LOCAL` Wrapper (`withTenantTx`):** Because PgBouncer transaction pooling reuses physical connections across tenants, `SET` is banned. Every DB operation in `apps/api` and `apps/worker` MUST run through `withTenantTx(shopId, actorId, fn)` which executes:
   ```sql
   BEGIN;
   SELECT set_config('app.current_shop_id', $1, true);
   SELECT set_config('app.current_user_id', $2, true);
   -- domain queries --
   COMMIT;
   ```
   Running any tenant query outside `withTenantTx` fails closed (`NULLIF(..., '')::uuid` evaluates to `NULL`, matching zero rows on `SELECT` and throwing RLS violation on `INSERT`/`UPDATE`).
4. **Pre-Tenant RLS Bootstrap Paths (Login, Multi-Shop Switching & Inbound Webhooks):**
   - **Authentication & Multi-Shop Discovery:** Before a `shop_id` session exists, `POST /v1/auth/login` and `GET /v1/auth/shops` CANNOT query `users` or `user_shop_roles` directly under `FORCE RLS`. Instead, they call two narrowly scoped, audited `SECURITY DEFINER` functions owned by `om_migrator` (`SET search_path = pg_catalog, public`, `REVOKE ALL ON FUNCTION ... FROM PUBLIC`, `GRANT EXECUTE TO om_app`):
     - `authenticate_user_lookup(p_email text)` $\rightarrow$ returns `{ user_id, organization_id, password_hash, is_active, shop_memberships[] }` from `users` + `user_shop_roles`.
     - `list_user_shops(p_user_id uuid)` $\rightarrow$ returns authorized `{ shop_id, role_code }` memberships for multi-shop switching.
     Once verified, the API binds `selectedShopId` into the signed session/JWT and executes all subsequent queries inside `withTenantTx(selectedShopId, userId, fn)`.
   - **Inbound Provider Webhooks (`Stripe`, `Square`, `Helcim`, `PartsTech`):** Webhook endpoints default to shop-scoped URLs (`/v1/webhooks/:provider/:shopId`) so `shopId` is known upfront; the handler opens `withTenantTx(shopId, 'webhook_system', ...)` to load and decrypt that shop's webhook signing secret, verifies the HMAC signature, and then writes `webhook_events`. For providers requiring a single platform-wide endpoint (e.g., Stripe Connect), an audited `SECURITY DEFINER` lookup `resolve_webhook_shop(p_provider text, p_account_id text)` (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_app`) resolves `shop_id` prior to opening `withTenantTx`.
5. **Public Customer Approval Portal Isolation (`S-02`):**
   - Magic URLs use `32-byte` cryptographically random base64url tokens (`256 bits` entropy). Only `token_hash = sha256(raw_token)` is stored in `approval_tokens` (alongside `shop_id`, `ro_id`, `ro_revision_id`, `expires_at`, `revoked_at`).
   - A dedicated, narrowly scoped DB role `om_portal` calls a single audited `SECURITY DEFINER` lookup function `resolve_approval_token(p_token_hash bytea)` (`SET search_path = pg_catalog, public`, `REVOKE ALL ON FUNCTION resolve_approval_token(bytea) FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`) which enforces `WHERE token_hash = p_token_hash AND revoked_at IS NULL AND expires_at > now()` inside the function and returns strictly `{ shop_id, ro_id, ro_revision_id }`. The API handler then opens `withTenantTx(resolved.shop_id, 'portal_guest', ...)` and returns a **strict DTO projection** (`PortalApprovalDTO`) containing **zero** internal part costs, GP% margins, tech-private notes, other vehicles, or other customers.

### 3.2 Canonical Relational Schema (All Core Tables)

All tables use `UUIDv7` primary keys (`id`), `TIMESTAMPTZ` UTC timestamps, and `BIGINT` minor-unit cents for every monetary column.

| Domain | Table | Key Columns & Structural Invariants |
| :--- | :--- | :--- |
| **Tenancy & IAM** | `organizations` | `id`, `name`, `slug`, `billing_tier`, `created_at` |
| | `shops` | `id`, `organization_id` (FK), `name`, `phone`, `address`, `state_code` (`CA`/`FL`/`NY`/etc.), `compliance_profile` (`CA_BAR`/`FL_559`/`NY_82`/`STANDARD`), `state_reg_label` (`BAR ARD #` \| `NY DMV Facility #` \| `FL MV Repair Reg #`), `state_reg_number`, `epa_number`, `warranty_terms_text`, `shop_supplies_disclosure_text`, `encrypted_provider_secrets_jsonb` (`AES-256-GCM`, `encryption_key_id`, AAD `shop_id:shop`), `encryption_key_id`, `timezone`, `next_ro_number`, `next_invoice_number`, `ro_number_offset`, `invoice_number_offset`, `created_at` |
| | `roles` | `id`, `shop_id` (nullable for system presets), `code` (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `TECH`, `BOOKKEEPER`), `permissions_jsonb` |
| | `users` | `id`, `organization_id`, `shop_id` (default), `email`, `password_hash` (Argon2id), `full_name`, `hourly_base_rate_cents`, `flat_rate_cents`, `pin_hash` (optional fast bay kiosk switch), `is_active` |
| | `user_shop_roles` | `id`, `shop_id`, `user_id`, `role_id` (unique `(shop_id, user_id, role_id)`) |
| **CRM & Fleet** | `customers` | `id`, `shop_id`, `customer_type` (`RETAIL` \| `FLEET`), `first_name`, `last_name`, `company_name`, `phone_e164`, `email`, `sms_opt_in`, `tax_exempt`, `tax_exempt_cert_no`, `fee_exempt`, `fleet_credit_limit_cents`, `payment_terms_days` (`0`, `15`, `30`), `default_labor_matrix_id`, `default_parts_matrix_id`, `version` |
| | `vehicles` | `id`, `shop_id`, `customer_id`, `vin` (17-char normalized upper), `vin_check_digit_valid` (bool), `license_plate`, `plate_state`, `year`, `make`, `model`, `trim`, `engine`, `transmission`, `drivetrain`, `gvwr`, `odometer_last`, `odometer_unit` (`MI` \| `KM`), `nhtsa_decode_jsonb`, `override_labor_rate_cents` (per-vehicle fleet override!), `notes`, `version` |
| **DVI** | `inspections` | `id`, `shop_id`, `ro_id`, `vehicle_id`, `tech_user_id`, `template_name`, `mode` (`QUICK_CHECK` \| `FULL_DVI`), `status` (`DRAFT` \| `IN_PROGRESS` \| `SUBMITTED`), `intro_video_media_id`, `tech_summary`, `submitted_at`, `version` |
| | `inspection_items` | `id`, `shop_id`, `inspection_id`, `category`, `label`, `sort_order`, `condition` (`UNCHECKED` \| `PASS` \| `MONITOR` \| `URGENT` \| `NA`), `measurement_text` (e.g. `2mm`), `tech_note`, `advisor_note`, `suggested_canned_job_id`, `updated_by_device_id`, `updated_at`, `version` |
| | `inspection_media` | `id`, `shop_id`, `inspection_id`, `inspection_item_id`, `client_media_uuid` (**unique `(shop_id, client_media_uuid)`** for offline idempotency), `media_type` (`PHOTO` \| `VIDEO`), `s3_key`, `thumb_s3_key`, `annotation_jsonb`, `mime_type`, `byte_size`, `duration_sec`, `upload_status` (`PENDING` \| `UPLOADED` \| `FAILED`), `created_at` |
| **RO & Compliance** | `repair_orders` | `id`, `shop_id`, `ro_number` (unique `(shop_id, ro_number)`), `customer_id`, `vehicle_id`, `advisor_user_id`, `lead_tech_user_id`, `bay_label`, `key_tag`, `is_waiter`, `fleet_po_number`, `lane_status` (`INTAKE` \| `INSPECTION` \| `AWAITING_AUTH` \| `WAITING_PARTS` \| `IN_BAY` \| `QC_ROAD_TEST` \| `READY_PICKUP` \| `INVOICED` \| `CLOSED` \| `VOIDED`), `odometer_in`, `odometer_out`, `customer_concern`, `is_teardown`, `teardown_meta_jsonb`, `old_parts_return_pref` (`NOT_REQUESTED` \| `RETURN_REQUESTED` \| `WAIVED` \| `EXEMPT_CORE_OR_WARRANTY`), `promised_at`, `active_authorized_revision_id`, `locked_financial_version`, `finalized_invoice_id`, `promised_ceiling_cents`, `version` |
| | `ro_revisions` | **Immutable Snapshot Once Non-Draft (Trigger-Protected):** `id`, `shop_id`, `ro_id`, `revision_number` (`1, 2, 3...`), `revision_type` (`INITIAL_ESTIMATE` \| `SUPPLEMENT` \| `TEARDOWN` \| `REVERSAL`), `status` (`DRAFT` \| `SENT` \| `AUTHORIZED` \| `DECLINED` \| `SUPERSEDED` — forward transitions only via state-machine check), `snapshot_jsonb` (frozen once `status <> 'DRAFT'`), `snapshot_sha256`, `authorized_ceiling_cents`, `parts_subtotal_cents`, `labor_subtotal_cents`, `sublet_subtotal_cents`, `fees_subtotal_cents`, `cores_subtotal_cents`, `discount_cents`, `tax_cents`, `grand_total_cents`, `created_by_user_id`, `created_at` (financial/snapshot columns locked against `UPDATE`/`DELETE` once `status <> 'DRAFT'`) |
| | `authorization_events` | **Append-Only:** `id`, `shop_id`, `ro_id`, `ro_revision_id`, `channel` (`PORTAL_ESIGN` \| `SMS_CONFIRM` \| `PHONE_ORAL` \| `IN_PERSON_SIGN` \| `FLEET_PO`), `authorizer_name`, `authorizer_contact` (phone/email), `ip_address`, `user_agent`, `signature_svg_or_s3_key`, `old_parts_return_ack`, `delta_cents`, `authorized_total_cents`, `recorded_by_user_id`, `authorized_at` |
| | `approval_tokens` | `id`, `shop_id`, `ro_id`, `ro_revision_id`, `token_hash` (unique `BYTEA` SHA-256), `expires_at`, `revoked_at`, `last_viewed_at`, `created_at` |
| | `jobs` | `id`, `shop_id`, `ro_id`, `option_group_id` (nullable, links Good/Better/Best alternatives), `option_tier` (`SINGLE` \| `GOOD` \| `BETTER` \| `BEST`), `title`, `customer_description`, `tech_user_id`, `canned_job_id`, `inspection_item_id`, `approval_status` (`PENDING` \| `AUTHORIZED` \| `DECLINED` \| `DEFERRED`), `work_status` (`NOT_STARTED` \| `WAITING_PARTS` \| `IN_PROGRESS` \| `COMPLETED`), `authorized_revision_id`, `sort_order`, `version` |
| | `line_items` | `id`, `shop_id`, `ro_id`, `job_id`, `line_type` (`PART` \| `REPAIR_LABOR` \| `DIAGNOSTIC_LABOR` \| `SUBLET` \| `SHOP_SUPPLY` \| `HAZMAT_FEE` \| `TIRE_FEE` \| `CORE_DEPOSIT` \| `DISCOUNT`), `discount_tax_scope` (`PRO_RATA_BY_SUBTOTAL` \| `PARTS_ONLY` \| `LABOR_ONLY` \| `PRE_TAX_NON_TAXABLE`, required for `DISCOUNT` lines), `part_condition` (`NEW` \| `OEM` \| `USED` \| `REBUILT` \| `RECONDITIONED` \| `NONE`), `description`, `sku`, `brand`, `vendor_id`, `inventory_item_id`, `po_line_id`, `qty` (`NUMERIC(10,4)`, integer-only for core-bearing parts), `billed_hours` (`NUMERIC(8,2)`), `flagged_hours` (`NUMERIC(8,2)`), `unit_cost_cents` (`BIGINT`), `unit_price_cents` (`BIGINT`), `core_cost_cents` (`BIGINT`), `core_price_cents` (`BIGINT`), `discount_cents` (`BIGINT`), `line_subtotal_cents` (`BIGINT`), `is_taxable` (bool), `tax_category` (`PARTS` \| `LABOR` \| `DIAG_LABOR` \| `SUBLET` \| `FEE` \| `CORE` \| `EXEMPT`), `labor_rate_cents`, `matrix_tier_label`, `tech_user_id`, `is_locked_by_auth` (bool), `sort_order`, `version` |
| **Templates & Matrices** | `canned_jobs` | `id`, `shop_id`, `code`, `title`, `category`, `customer_description`, `default_hours` (`NUMERIC(8,2)`), `is_smart_job` (bool), `smart_placeholders_jsonb`, `is_active` |
| | `canned_job_lines` | `id`, `shop_id`, `canned_job_id`, `line_type`, `description`, `qty`, `billed_hours`, `unit_cost_cents`, `unit_price_cents`, `is_placeholder`, `sort_order` |
| | `labor_matrices` | `id`, `shop_id`, `name`, `base_rate_cents`, `mode` (`FLAT` \| `TIERED_HOURS`), `tiers_jsonb` (hour brackets -> effective rate/multiplier), `is_default` |
| | `parts_matrices` | `id`, `shop_id`, `name`, `mode` (`MULTIPLIER` \| `TARGET_GP` \| `COMPOUND_GRADUATED`), `min_gp_floor_bps` (`INTEGER`, e.g., `4000` = `40.00%`), `tiers_jsonb` (`[{ minCostCents, maxCostCents, multiplierBps | targetGpBps }]`), `is_default` |
| **Parts, POs & Cores** | `vendors` | `id`, `shop_id`, `name`, `account_number`, `adapter_type` (`MANUAL` \| `PARTSTECH` \| `NEXPART` \| `WORLDPAC` \| `LOCAL_CSV`), `encrypted_credentials_jsonb` (AES-256-GCM with AAD `shop_id:vendor_id`), `encryption_key_id` (`INTEGER` / key version tag), `payment_terms`, `is_active` |
| | `inventory_items` | `id`, `shop_id`, `sku`, `brand`, `description`, `bin_location`, `qty_on_hand` (`NUMERIC(10,4)`), `qty_reserved` (`NUMERIC(10,4)`), `reorder_point`, `avg_cost_cents`, `default_retail_cents`, `default_core_cents`, `is_consumable_supply` |
| | `purchase_orders` | `id`, `shop_id`, `po_number`, `ro_id` (nullable for stock POs), `vendor_id`, `idempotency_key` (unique `(shop_id, idempotency_key)`), `vendor_order_id`, `vendor_invoice_no`, `status` (`DRAFT` \| `SUBMITTED` \| `ACKNOWLEDGED` \| `PARTIALLY_RECEIVED` \| `RECEIVED` \| `BILLED` \| `CANCELLED`), `expected_at`, `ordered_at`, `version` |
| | `po_lines` | `id`, `shop_id`, `po_id`, `ro_line_item_id`, `sku`, `brand`, `description`, `qty_ordered` (`NUMERIC(10,4)`), `qty_received` (`NUMERIC(10,4)`), `qty_returned` (`NUMERIC(10,4)`), `unit_cost_cents`, `core_cost_cents`, `status` (`OPEN` \| `BACKORDERED` \| `RECEIVED` \| `RETURNED` \| `CANCELLED`), `received_at`, `bin_location` |
| | `core_returns` | **One Row Per Core Unit (`unit_index` `1..qty`, supporting partial multi-unit core returns):** `id`, `shop_id`, `ro_id`, `ro_line_item_id`, `po_line_id`, `unit_index` (`INTEGER`, unique `(ro_line_item_id, unit_index)`), `vendor_id`, `part_sku`, `description`, `customer_core_cents`, `customer_core_tax_cents`, `vendor_core_cents`, `customer_status` (`CHARGED_TO_CUSTOMER` \| `OLD_CORE_RETURNED` \| `CREDITED_TO_CUSTOMER` \| `EXEMPT_WAIVED`), `vendor_status` (`PENDING_REMOVAL` \| `IN_CORE_BIN` \| `AWAITING_PICKUP` \| `SHIPPED_TO_VENDOR` \| `VENDOR_CREDITED` \| `FORFEITED`), `vendor_credit_memo_no`, `pickup_driver_name`, `pickup_slip_media_key`, `credited_at` |
| | `warranty_rma_claims` | `id`, `shop_id`, `original_ro_id`, `original_po_line_id`, `replacement_ro_id`, `vendor_id`, `claim_type` (`PART_WARRANTY` \| `DEFECTIVE_RMA` \| `UNUSED_RETURN`), `rma_number`, `install_date`, `install_odometer`, `failure_odometer`, `part_credit_cents`, `labor_claim_cents`, `status` (`OPEN` \| `RMA_ISSUED` \| `SHIPPED` \| `CREDITED` \| `DENIED`) |
| **Invoicing, Payments & AR** | `invoices` | **Billing Columns Immutable Once Finalized:** `id`, `shop_id`, `ro_id` (**partial unique index `UNIQUE (shop_id, ro_id) WHERE status <> 'VOIDED'`**), `invoice_number` (unique `(shop_id, invoice_number)`), `authorized_revision_id`, `snapshot_jsonb` (freezes line items, `odometer_in`, `odometer_out`, `old_parts_return_pref`, `authorization_events[]`, and shop `state_reg_label`/`state_reg_number`/`epa_number`/`warranty_terms_text`/`shop_supplies_disclosure_text`), `parts_subtotal_cents`, `labor_subtotal_cents`, `sublet_subtotal_cents`, `fees_subtotal_cents`, `cores_subtotal_cents`, `discount_cents`, `tax_cents`, `grand_total_cents`, `amount_paid_cents` (ledger-maintained), `balance_due_cents` (ledger-maintained), `ar_due_date`, `status` (`OPEN` \| `PARTIALLY_PAID` \| `PAID` \| `VOIDED`), `void_reason`, `finalized_at`, `finalized_by_user_id` |
| | `credit_memos` | **Append-Only post-finalization adjustments:** `id`, `shop_id`, `invoice_id`, `credit_memo_number`, `reason`, `lines_jsonb`, `subtotal_cents`, `tax_cents`, `total_cents`, `core_return_id` (nullable unique per core unit), `created_by_user_id`, `created_at` |
| | `payments` | **Append-Only:** `id`, `shop_id`, `invoice_id` (nullable for pre-payment/deposit linked via `ro_id`), `ro_id`, `customer_id`, `idempotency_key` (unique `(shop_id, idempotency_key)`), `provider` (`STRIPE` \| `SQUARE` \| `HELCIM` \| `MANUAL_TERMINAL` \| `CASH` \| `CHECK` \| `ACH` \| `FLEET_AR`), `tender_type` (`CARD` \| `CASH` \| `CHECK` \| `ACH` \| `WARRANTY_ESC` \| `FLEET_ON_ACCOUNT`), `amount_cents`, `tip_cents`, `provider_payment_id`, `card_last4`, `auth_code`, `status` (`PENDING` \| `SETTLED` \| `FAILED`), `settled_at`, `created_by_user_id` |
| | `refunds` | **Append-Only:** `id`, `shop_id`, `payment_id`, `invoice_id`, `credit_memo_id`, `idempotency_key`, `amount_cents`, `reason`, `provider_refund_id`, `status` (`PENDING` \| `SETTLED` \| `FAILED`), `refunded_at`, `created_by_user_id` |
| **Payroll & Timekeeping** | `tech_time_entries` | `id`, `shop_id`, `tech_user_id`, `entry_kind` (`SHIFT_CLOCK` \| `JOB_WORK` \| `NON_PRODUCTIVE_BREAK` \| `FLAT_RATE_FLAG` \| `FLAG_ADJUSTMENT`), `ro_id`, `job_id`, `line_item_id`, `started_at`, `ended_at`, `clocked_minutes` (`INTEGER`), `flagged_hours` (`NUMERIC(8,2)`), `override_reason`, `adjusted_by_user_id`, `pay_period_id`, `is_locked_for_payroll` |
| **Audit, Compliance, Migration & Knowledge** | `audit_logs` | **Append-Only (3+ yr retention, hard-delete revoked from `om_app`):** `id`, `shop_id`, `actor_user_id`, `actor_role`, `entity_type`, `entity_id`, `action`, `before_jsonb`, `after_jsonb`, `ip_address`, `created_at` |
| | `idempotency_keys` | `shop_id`, `scope` (`PO_SUBMIT` \| `PAYMENT` \| `PORTAL_AUTH`), `idempotency_key`, `request_hash`, `response_status`, `response_jsonb`, `created_at` (unique `(shop_id, scope, idempotency_key)`) |
| | `webhook_events` | `id`, `shop_id`, `provider`, `provider_event_id` (unique `(provider, provider_event_id)`), `payload_jsonb`, `processed_at`, `status` |
| | `tax_jurisdiction_profiles` | `id`, `shop_id`, `name`, `parts_taxable`, `repair_labor_taxable`, `diag_labor_taxable`, `sublet_taxable`, `shop_supply_taxable`, `hazmat_taxable`, `core_taxable`, `refund_tax_on_core_return`, `tax_calculation_mode` (`BUCKET_HALF_UP` \| `LINE_HALF_UP`), `combined_rate_ppm` (`INTEGER`, parts per million `10^-6`, e.g., `8.875%` = `88_750`), `components_jsonb` (state/county/city breakdown in `rate_ppm`), `shop_supply_rule_jsonb` |
| | `legacy_ro_archive` | `id`, `shop_id`, `source_system` (`RO_WRITER` \| `MITCHELL1` \| `TEKMETRIC` \| `SHOPMONKEY` \| `CSV`), `legacy_ro_number`, `vin`, `customer_name`, `closed_at`, `raw_jsonb`, `search_tsv` (`tsvector` GIN index) |
| | `shop_fsm_documents` | `id`, `shop_id`, `title`, `make`, `model_year_range`, `s3_key`, `page_count`, `ocr_status`, `uploaded_by_user_id` (strictly shop-owned uploaded PDFs, isolated by RLS) |

### 3.3 Exact Financial Math & Taxability Invariants (`F-01`..`F-06`)
All calculations execute inside `@openmechanic/finance` using **exact integer cents (`BigInt` / safe 53-bit integer cents up to `$90T`)** and deterministic fixed-point arithmetic—never IEEE-754 floating-point `number` multiplication for dollars, and never truncating `BigInt` division prior to rounding:

0. **Canonical Rounding Primitives (`mulDivHalfUp`):**
   - `mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint` computes `product = a * b`, `quotient = product / denom`, `rem = product % denom`, and rounds **symmetric half-away-from-zero** (`if (2n * abs(rem) >= denom) quotient += sign(product)`). All ratio, markup, and tax formulas below MUST use `mulDivHalfUp`—never `(x * y) / denom` before rounding.
1. **Line Subtotal Formula:**
   - Scaled quantity `qtyMicro = BigInt(Math.round(qty * 10_000))`, unit price in cents `unitPriceCents`:
   - `grossLineCents = mulDivHalfUp(qtyMicro, unitPriceCents, 10_000n)`
   - `lineSubtotalCents = grossLineCents - discountCents` (assert `>= 0n` except explicit `DISCOUNT` lines).
   - For labor lines (`REPAIR_LABOR`, `DIAGNOSTIC_LABOR`): `grossLineCents = mulDivHalfUp(hoursHundredths, laborRateCents, 100n)`.
2. **Tiered & Compound Parts Markup Matrix (`parts_matrices`):**
   - `MULTIPLIER`: `sell = mulDivHalfUp(cost, multiplierBps, 10_000n)`.
   - `TARGET_GP`: `sell = mulDivHalfUp(cost, 10_000n, 10_000n - targetGpBps)` (assert `targetGpBps < 9900n`).
   - `COMPOUND_GRADUATED` (Tekmetric/Shop-Ware parity): For each cost bracket `[minCents, maxCents]`, computes `slice = min(cost, maxCents) - minCents` and sums `mulDivHalfUp(slice, bracketMultiplierBps, 10_000n)` across brackets.
   - **Core Exclusion Invariant:** `core_price_cents` is **never** passed through parts markup matrices and is excluded from Parts GP% (`Parts GP% = (partsRetail - partsCost) / partsRetail`).
3. **Hierarchical Labor Rate Resolution:**
   - Resolved in deterministic precedence order: `Line Item Override` $\rightarrow$ `Vehicle Override (vehicles.override_labor_rate_cents)` $\rightarrow$ `Customer/Fleet Default Matrix` $\rightarrow$ `Shop Default Labor Matrix` $\rightarrow$ `Shop Base Rate`.
4. **Shop Supplies & Environmental/Hazmat Rules:**
   - Configurable basis (`LABOR` | `PARTS` | `PARTS_AND_LABOR` | `FLAT` | `PER_TIRE`) with `min_cents` and `max_cap_cents`.
   - Suppressed automatically when `customer.fee_exempt = true` or RO has no eligible basis lines.
   - In `CA_BAR` compliance mode, unitemized percentage "shop supplies" fees are blocked by default (`16 CCR § 3356`); shops must either itemize specific transferred consumables (`SHOP_SUPPLY` SKU/qty) or enable statutory-compliant disclosure mode.
5. **Split Taxability, Discount Allocation & Rounding Rules (`F-02`):**
   - Customer `tax_exempt = true` (with valid `tax_exempt_cert_no`) sets tax to `0` across all lines.
   - Otherwise, each line's `is_taxable` defaults from `tax_jurisdiction_profiles` by `line_type`:
     - **Parts-Only States (e.g., CA, TX, FL, VA):** `PART = true`, `REPAIR_LABOR = false`, `DIAG_LABOR = false`, `SUBLET = configurable`, `CORE_DEPOSIT = profile.core_taxable`.
     - **Full-Service States (e.g., NY, OH, NM, WV, SD):** `PART = true`, `REPAIR_LABOR = true`, `DIAG_LABOR = true`, `SHOP_SUPPLY = true`.
   - **Discount Tax Allocation (`discount_tax_scope`):** Line-level `discount_cents` reduces that line's own bucket before tax. Job-level or RO-level `DISCOUNT` lines MUST declare `discount_tax_scope`:
     - `PRO_RATA_BY_SUBTOTAL` (default): Allocates the discount across taxable vs. non-taxable pre-discount buckets using `mulDivHalfUp(discountCents, bucketSubtotalCents, totalEligibleSubtotalCents)` (any 1-cent rounding remainder assigned deterministically to the largest eligible bucket).
     - `PARTS_ONLY` / `LABOR_ONLY`: Reduces only the targeted bucket (capped at that bucket's subtotal).
     - `PRE_TAX_NON_TAXABLE`: Applies post-tax or only to non-taxable lines (for jurisdictions forbidding tax base reduction on certain coupons).
   - **Tax Rounding Mode (`BUCKET_HALF_UP` default, `LINE_HALF_UP` optional):**
     - `BUCKET_HALF_UP` (matches QuickBooks Online & standard state DOR reporting): Sum post-discount `taxableBaseCents` per tax component (`state`, `county`, `city`) across all taxable lines, with each component rate expressed in parts per million (`rate_ppm`, `1_000_000`ths, e.g., `8.875%` = `88_750` ppm), and compute `mulDivHalfUp(taxableBaseCents, ratePpm, 1_000_000n)`.
6. **Core Charge & Return Reversal Accounting (`F-03`):**
   - Core-bearing parts require positive integer `qty`; finalizing or creating POs automatically generates `qty` individual `core_returns` rows (`unit_index = 1..qty`), enabling partial multi-unit core returns (e.g., 2 calipers billed, 1 old core returned).
   - Customer invoice collects `core_price_cents` (+ `customer_core_tax_cents` if `core_taxable = true`) per unit.
   - Returning an old core unit transitions that unit's `core_returns.customer_status` $\rightarrow$ `OLD_CORE_RETURNED` $\rightarrow$ creates a `credit_memos` + `refunds` (or open RO line reversal if pre-invoice) for `customer_core_cents` (+ `customer_core_tax_cents` if `refund_tax_on_core_return = true`). Unique `(core_return_id)` constraint on `credit_memos` prevents double-refunding any individual unit.
7. **Immutable Invoices & Append-Only Payments/AR (`F-04`, `F-05`):**
   - Finalizing an RO validates mandatory jurisdiction fields (e.g., non-null `odometer_out` under `CA_BAR` and `FL_559`), assigns a gap-free sequential `invoice_number` using `SELECT ... FOR UPDATE` on `shops` (`GREATEST(next_invoice_number, invoice_number_offset)`), snapshots immutable line items, `odometer_in`, `odometer_out`, `old_parts_return_pref`, `authorization_events[]`, and shop statutory disclosures (`state_reg_label`, `state_reg_number`, `epa_number`, `warranty_terms_text`, `shop_supplies_disclosure_text`) into `invoices.snapshot_jsonb`, and protects all billing columns via DB trigger `prevent_finalized_invoice_mutation`.
   - **Scoped Settlement vs. Immutable Billing Separation:** `prevent_finalized_invoice_mutation` strictly forbids `DELETE` and any `UPDATE` to billing/snapshot/tax/total columns (`*subtotal_cents`, `discount_cents`, `tax_cents`, `grand_total_cents`, `snapshot_jsonb`, `invoice_number`, `finalized_at`). Only `amount_paid_cents`, `balance_due_cents`, `status`, and `void_reason` may update—and ONLY inside serialized ledger transactions inserting `payments`/`refunds`/`credit_memos` (verified against `payments`/`refunds`/`credit_memos` sums). Voiding an erroneous invoice transitions `status = 'VOIDED'` with mandatory `void_reason`, allowing a replacement invoice under partial unique index `UNIQUE (shop_id, ro_id) WHERE status <> 'VOIDED'`.
   - Post-finalization price/core/warranty adjustments MUST issue a linked `credit_memos` record, preserving full audit history and avoiding QBO closed-period mutation.
   - `balance_due_cents = invoices.grand_total_cents - sum(settled_payments) + sum(settled_refunds) - sum(credit_memos)`. Supports deposits, split-tender (`cash + card + warranty`), and Fleet Net-30 A/R balances.
8. **Flat-Rate vs. Clocked Hours & FLSA/Piece-Rate Guardrail (`F-06`):**
   - Separates `line_items.billed_hours` (customer invoice), `line_items.flagged_hours` (tech flat-rate productivity, including split-tech allocation and comeback adjustments), `tech_time_entries.clocked_minutes` (actual job/shift clock time), and `NON_PRODUCTIVE_BREAK` time.
   - Explicitly flags in UI/exports that **OpenMechanic tracks productivity & time punches, NOT statutory payroll calculation**: piece-rate jurisdictions (e.g., **CA Labor Code § 226.2** requiring separate hourly pay for non-productive time/rest breaks and weighted regular-rate overtime) must process final wage calculation in a dedicated payroll provider (Gusto/ADP) consuming our exported `clocked_minutes`, `non_productive_minutes`, and `flagged_hours`.

### 3.4 Explicit State Machines

#### A. Repair Order (RO) Lifecycle & BAR Estimate Revision Lock (`L-04`)
```text
[INTAKE] ──(Tech Assigned / Pulled In)──> [INSPECTION (DVI)]
   │                                              │
   └──(Direct Estimate, no DVI)───────────────────┴──> [AWAITING_AUTH]
                                                             │
     ┌──(Customer/Advisor Authorizes Revision vN)────────────┘
     ▼
  Check Parts Readiness:
   ├──(Unreceived PO lines exist)──> [WAITING_PARTS] ──(All PO lines RECEIVED)──> [IN_BAY]
   └──(All parts in stock / labor only)─────────────────────────────────────────> [IN_BAY]
                                                                                     │
   [CLOSED] <──(Paid or Fleet AR Posted)── [INVOICED] <──(Finalize)── [READY_PICKUP] <── [QC_ROAD_TEST]
```
**BAR Ceiling Guardrail (`ro_revisions`):**
- `Draft` lines are freely editable until Revision `v1` is `AUTHORIZED` (locking `authorized_ceiling_cents`).
- Any edit raising total above `authorized_ceiling_cents`:
  - **`CA_BAR` / `NY_82` (`$0` tolerance):** Hard-blocks transitioning added/increased jobs to `IN_PROGRESS` or finalizing `invoices` until a supplemental `ro_revisions` (`v2+`) has a valid `authorization_events` row.
  - **`FL_559`:** Permits up to `max($10, 10%)` capped at `$50` (`5000` cents) above `authorized_ceiling_cents` if configured; anything above triggers the same hard block.
- **Teardown Mode:** `repair_orders.is_teardown = true` enforces all 5 `16 CCR § 3353(c)` fields (`teardown_cost_cents`, `reassembly_cost_cents`, `destroyed_parts_cents`, `max_reassembly_hours`, `non_restorable_ack`) before authorization links can be issued.

#### B. PO, Receiving & Core-Return Lifecycle
```text
PO:       [DRAFT] ─(idempotency_key)─> [SUBMITTED] ─> [ACKNOWLEDGED] ─> [PARTIALLY_RECEIVED] ─> [RECEIVED] ─> [BILLED]
                                                                        └─> [BACKORDERED] (split child po_line)

Core:     [CHARGED_TO_CUSTOMER] ─(tech removes)─> [IN_CORE_BIN] ─> [AWAITING_PICKUP] ─> [SHIPPED_TO_VENDOR] ─> [VENDOR_CREDITED]
          └─(customer returns old core)─> [OLD_CORE_RETURNED] ─> [CREDITED_TO_CUSTOMER] (linked credit_memo)
```

#### C. DVI Workflow & Offline Sync Conflict Semantics (`S-03`)
```text
Bay Tech (Offline/Online)                      Service Advisor (Counter Desktop)
─────────────────────────                      ─────────────────────────────────
[DRAFT] -> [IN_PROGRESS]                       Reads DVI live via SSE
  ├─ Sends sparse dirty-field PATCH on           ├─ Edits pricing, matrices, job titles,
  │  tech fields ONLY (`condition`,              │  approvals (protected by financial
  │  `measurement_text`, `tech_note`)            │  optimistic `version` integer)
  │  with per-field `field_updated_at`           └─ NEVER overwrites tech_note/media
  └─ Appends inspection_media (client_media_uuid)
        │
[SUBMITTED] ──(Media Outbox flushes async)──>  [AWAITING_AUTH]
```
- **Domain-Partitioned Conflict Prevention (`S-03`):** **Technician Bay Actions** (`inspection_items.condition`, `measurement_text`, `tech_note`, `inspection_media` append, `tech_time_entries`) and **Advisor Commercial Actions** (`line_items` pricing/cost/tax, `ro_revisions`, `invoices`, `purchase_orders`) write to **disjoint columns/tables**.
- **Sparse Per-Field DVI Merge (`inspection_items`):** Bay clients MUST send sparse dirty-field `PATCH /v1/inspections/:id/items/:itemId` payloads (including only modified fields + per-field `field_updated_at` timestamps or `expected_version`), never full-row `PUT` overwrites. The API merges non-overlapping fields (`condition`, `measurement_text`, `tech_note`) independently so an offline tablet updating `tech_note` never clobbers a `condition` updated elsewhere.
- **Optimistic Locking (`version`):** Every commercial mutation sends `expected_version`; mismatches return HTTP `409 Conflict` with the server diff so an advisor tab and bay tablet never silently clobber each other. If a tech attempts to modify a DVI item on an RO that the advisor already transitioned to `INVOICED`/`CLOSED`, the offline sync queue routes the tech's captured photos/notes into a **"Needs Advisor Review (Post-Close Attachment)"** conflict bucket (`409`) rather than dropping media.

---

## 4. The Anti-Moat Pluggable Adapter Architecture

All 5 adapter contracts live in `packages/contracts` (`Apache-2.0`) as strict TypeScript interfaces + Zod schemas + OpenAPI HTTP specs so adapters can run either in-process (for pure OSS/MIT/Apache-2.0 adapters) or **out-of-process over HTTP** (`apps/adapters/*`) when wrapping commercial/partner-gated APIs.

### 4.1 `VehicleDataProvider`
- **Built-in V1 OSS Implementation:** `NhtsaVehicleProvider` — calls `vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{vin}?format=json` + `api.nhtsa.gov/recalls/recallsByVehicle` + queries local Postgres mirror of NHTSA ODI `TSBS_RECEIVED` / `MFR_COMMS_RECEIVED` flat files (synced weekly by `apps/worker`). Caches results locally in Postgres + client IndexedDB.
- **Optional Commercial Adapters:** Shop-keyed Plate-to-VIN or Carfax/AutoCheck quick-fill adapters.
```ts
export interface VehicleDataProvider {
  readonly id: string; // e.g. 'nhtsa-public' | 'plate2vin-byo'
  decodeVin(vin: string): Promise<VehicleDecodeResult>;
  decodePlate?(plate: string, state: string, shopCreds: EncryptedCreds): Promise<VehicleDecodeResult>;
  getSafetyAlerts(ymm: { make: string; model: string; year: number }): Promise<{
    recalls: RecallAlert[];
    tsbSummaries: TsbSummary[];
    vinSpecificRecallVerified: boolean; // false for NHTSA YMM endpoint
  }>;
}
```

### 4.2 `KnowledgeAndLaborProvider`
- **Built-in V1 OSS Implementations:**
  1. `ShopCannedAndHistoryProvider`: Shop's own `canned_jobs` + historical RO labor averages.
  2. `OpenDtcProvider`: Offline generic/community DTC descriptions (e.g., MIT `Wal33D/dtc-database`, without claiming official SAE J2012-DA endorsement).
  3. `LocalFsmRagProvider`: Full-text + optional `pgvector` search over **shop-owned uploaded PDF Factory Service Manuals** (`shop_fsm_documents`, strictly isolated by `shop_id` RLS).
  4. `ExternalDeepLinkLauncher`: Generates one-click browser launch URLs/intents passing `{ vin, year, make, model, dtc }` into the shop's already-authenticated **ALLDATA**, **Mitchell 1 ProDemand**, or **Identifix Direct-Hit** browser tab (**zero scraping, zero IP risk**).
- **Optional Paid Adapters (Out-of-Process):** `OpenLaborProjectAdapter` (authenticated paid API key), `MotorDaasAdapter` (requires operator/shop MOTOR B2B license).
```ts
export interface KnowledgeAndLaborProvider {
  readonly id: string;
  searchLaborTimes(q: { vin?: string; ymm: VehicleYmm; keyword: string }, ctx: TenantCtx): Promise<LaborGuideEntry[]>;
  lookupDtc(code: string, ymm?: VehicleYmm): Promise<DtcEntry[]>;
  searchLocalManuals?(shopId: string, query: string, ymm?: VehicleYmm): Promise<FsmSnippet[]>;
  buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[];
}
```

### 4.3 `PartsProcurementProvider`
- **Built-in V1 OSS Implementation:** `LocalAndManualPartsProvider` — searches shop `inventory_items` + shop-uploaded vendor CSV catalogs + manual PO/paste-cart entry (ensuring V1 self-hosters without PartsTech/Nexpart partner keys can still run full PO/Receiving/Core/RMA workflows).
- **Partner-Gated Adapters (`apps/adapters/*` — Official APIs Only, Zero Scraping):**
  - `PartsTechAdapter` (`PartsTech External API` punchout session + structured cart callback; uses shop's own PartsTech credentials/partner onboarding).
  - `NexpartAdapter` (`WHI NEXLINK` punchout + `ORDERLINK` headless order).
  - `WorldpacAdapter` (`speedDIAL 2.0` / `OMS REST API` using shop-issued API tokens).
```ts
export interface PartsProcurementProvider {
  readonly id: string;
  readonly capability: 'LOCAL' | 'DIRECT_API' | 'PUNCHOUT';
  createPunchoutSession?(input: {
    shopId: string; roId: string; vin: string; ymm: VehicleYmm; callbackUrl: string; vendorCreds: ShopVendorCreds;
  }): Promise<{ sessionUrl: string; sessionToken: string }>;
  searchCatalog?(query: { vin?: string; sku?: string; keyword?: string; shopCreds: ShopVendorCreds }): Promise<VendorPartOffer[]>;
  submitOrder(input: {
    poId: string; idempotencyKey: string; vendorId: string; lines: PoOrderLine[]; shopCreds: ShopVendorCreds;
  }): Promise<{ vendorOrderId: string; confirmationNo: string; etaIso?: string; backorderedLines: string[] }>;
  submitReturn(input: {
    poLineId: string; returnType: 'CORE' | 'WARRANTY' | 'DEFECTIVE' | 'UNUSED'; qty: string; reason: string; shopCreds: ShopVendorCreds;
  }): Promise<{ rmaNumber: string; creditStatus: string }>;
}
```

### 4.4 `PaymentProvider` & `AccountingExporter`
- **Built-in V1 OSS Implementations:**
  - `ExternalTerminalPaymentProvider`: Records counter terminal, cash, check, ACH, extended warranty, and Fleet A/R settlements with zero fees or penalties.
  - `CsvAndIifExporter`: Exports balanced **QuickBooks IIF**, **GL Detail/Summary CSV**, and **Clearing-Account Daily Batch** files from immutable `invoices`, `credit_memos`, `payments`, and `refunds`.
- **Pluggable Providers (`BYO Merchant Keys`):** `StripePaymentProvider` (Checkout/Elements + Terminal), `SquarePaymentProvider`, `HelcimPaymentProvider`, `QuickBooksOnlineExporter` (OAuth2 + guided COA mapping + clearing account + closed-period protection), `XeroExporter`.
```ts
export interface PaymentProvider {
  readonly id: string;
  createHostedCheckout?(input: {
    shopId: string; invoiceId: string; amountCents: number; idempotencyKey: string; returnUrl: string; shopCreds: ShopCreds;
  }): Promise<{ checkoutUrl: string; providerIntentId: string }>;
  verifyAndParseWebhook(rawBody: Buffer, headers: Record<string, string>, secret: string): Promise<NormalizedPaymentEvent>;
  refund(input: { providerPaymentId: string; amountCents: number; idempotencyKey: string; shopCreds: ShopCreds }): Promise<{ providerRefundId: string; status: 'PENDING' | 'SETTLED' }>;
}

export interface AccountingExporter {
  readonly id: 'qbo' | 'xero' | 'iif' | 'csv';
  validateCoaMapping(shopId: string, mapping: ChartOfAccountsMapping): Promise<CoaValidationReport>;
  exportBatch(input: { shopId: string; fromIso: string; toIso: string; closedBeforeIso?: string }): Promise<AccountingBatchArtifact>;
}
```

### 4.5 `ImportMigrationProvider`
- **Built-in V1 Pipelines:** Interactive dry-run importer with VIN/phone deduplication, starting RO/Invoice sequence offset, opening A/R + pending core carry-forward, and verbatim `legacy_ro_archive` fallback for:
  1. Universal Normalized CSV / JSON
  2. Shopmonkey Export ZIP/CSV mapper
  3. Tekmetric Customer/Vehicle/RO CSV mapper
  4. R.O. Writer / Mitchell 1 Manager SE CSV/XML export mappers
```ts
export interface ImportMigrationProvider {
  readonly sourceSystem: 'CSV_JSON' | 'SHOPMONKEY' | 'TEKMETRIC' | 'RO_WRITER' | 'MITCHELL1';
  dryRunParse(files: UploadedImportFile[], shopId: string): Promise<ImportDryRunSummary>; // counts, duplicates, unmapped -> legacy_ro_archive
  commitImport(dryRunId: string, options: { roNumberOffset: number; invoiceNumberOffset: number }): Promise<ImportResult>;
}
```

---

## 5. UX & Frontend Integration Plan

Directly realizing [docs/research/03-ui-ux-best-practices-and-blueprint.md](file:///Users/zacharyzell/OpenMechanic/docs/research/03-ui-ux-best-practices-and-blueprint.md):

1. **Unified 3-Surface Tokenized Design System:**
   - **Shared Foundations:** `Inter` UI sans + `JetBrains Mono` for VINs/DTCs/SKUs/POs + mandatory `font-variant-numeric: tabular-nums` on every monetary figure, GP%, hour, timer, odometer, and measurement.
   - **Dual Themes (`daylight` Light & `underlift` Dark):** Mathematically verified WCAG AA (`>=4.5:1`) everywhere and WCAG AAA (`>=7.0:1`) on primary/secondary text (`#0F172A` on `#FFF` = `17.85:1`; `#F8FAFC` on `#090D12` = `18.62:1`). Traffic-light states (`PASS` / `MONITOR` / `URGENT`) always pair hue + distinct Lucide icon (`CheckCircle2` / `AlertTriangle` / `OctagonAlert`) + text label (WCAG 1.4.1 colorblind-safe).
2. **Surface A — Service Counter (`/counter/*`, `1440px+`, `density-compact`):**
   - `Cmd/Ctrl+K` global & RO-scoped command palette + Tekmetric-compatible `F9` (New Intake) / `F10` (New Appointment) configurable hotkey profiles.
   - Spreadsheet-grade Estimate Grid with Nav Mode vs. Edit Mode, inline comboboxes, `/` Smart Canned Job insertion, sticky live GP% / Parts Margin / Effective Labor Rate strip, and `40%` right split-pane (Parts Lookup / Repair Info / DVI Evidence).
   - Tamper-evident **BAR Revision Lock** (`Draft` -> `Authorized v1` -> `Pending Revision v2 (+$Delta)` banner + 5-field Teardown guard).
3. **Surface B — Shop Bay PWA (`/bay/*`, Tablet `720–1024px` & Phone `320–430px`, `density-touch`):**
   - **Glare & Glove Ergonomics:** `>=48px` minimum tap targets (`56–64px` primary inspection/timer controls), `12–16px` dead-zone gutters, flat `2px` structural borders (`--border-strong`), persistent **1-tap Sun / Pit theme toggle** in the top header.
   - **Offline-First Media Outbox (Server-Assisted S3 Multipart):** Client-side canvas resize (`<=1920px` JPEG `0.85`), capped short inspection video (`<=60s` / `50MB` client warning/compression), binary `Blob` storage in IndexedDB (`idb` `media_outbox` store — never base64 in `localStorage`), immediate `URL.createObjectURL` preview, and deterministic **server-assisted multipart upload** against Garage/S3:
     1. `POST /v1/media/multipart/init` (registers `inspection_media` by `client_media_uuid`, creates S3 multipart upload, returns `mediaId`, `uploadId`, initial presigned `UploadPart` URLs).
     2. `PUT <presignedPartUrl>` directly from browser to Garage/S3 (`5–8 MB` chunks), reading the CORS-exposed `ETag` response header (`ExposeHeaders: ["ETag"]`) and persisting `{ partNumber, eTag }` in IndexedDB.
     3. On reconnect/resume, `GET /v1/media/:id/upload-status` has `apps/api` execute S3 `ListParts` server-side using bucket credentials and return uploaded parts + fresh short-lived presigned `UploadPart` URLs for remaining chunks.
     4. `POST /v1/media/:id/complete` has `apps/api` invoke S3 `CompleteMultipartUpload` and mark `upload_status = 'UPLOADED'`, backed by exponential backoff and Service Worker Background Sync (`36px` status strip + Outbox Drawer).
   - **Single-Active-Job Workbench:** Sticky active timer bar enforcing single-active-job mutex (`Clocked` vs. `Flagged` separated, advisor override tags visible) + read-only parts readiness pills (`At Counter` vs. `Ordered ETA`).
4. **Surface C — Customer Approval Portal (`/approve/:token`, `320–430px`, `density-portal`):**
   - Zero-login SSR mobile page (`<2s` first load) with shop tap-to-call/SMS, severity-triaged DVI (`Urgent` expanded -> `Monitor` -> `Pass` collapsed pill), Good/Better/Best interactive option cards, live sticky total footer, and sub-30s BAR signature sheet (with replaced-parts return checkbox + optional BYO `Pay Now`).

---

## 6. Phased Build Roadmap & Governance Plan

### 6.1 Stage Sequence (Strict Scope Discipline — V1 Nails the Core Loop)
- **Stage 2A (Foundation, Contracts & Ledger Core):**
  - Monorepo scaffold, `compose.yaml`, Postgres 17 schema + `FORCE ROW LEVEL SECURITY` + `withTenantTx`, `packages/contracts` (`Apache-2.0`), `packages/finance` deterministic math/tax/matrix engine, NHTSA vPIC/Recalls/ODI TSB ingestion, Auth/RBAC, and **automated Financial Invariant + Cross-Tenant RLS Penetration Test Suite**.
- **Stage 2B (Core RO, DVI, Parts PO & Portal Vertical Slice):**
  - Fastify REST + SSE APIs for Intake, Dispatch Kanban, RO + BAR `ro_revisions`, Mobile DVI + IndexedDB/S3 Outbox, Parts PO/Receiving/`core_returns`, Tech Timecard, Zero-Login Customer Portal, Immutable Invoices + `ExternalTerminal` & `Stripe` `PaymentProvider` + `CSV/IIF` `AccountingExporter` + `CSV` `ImportMigrationProvider`.
- **Stage 3 (Ecosystem Adapters & Persona C Hardening):**
  - Out-of-process adapters (`PartsTech`, `WHI Nexpart`, `Worldpac speedDIAL 2.0`), `QuickBooks Online` & `Xero` OAuth clearing-account sync, Fleet Net-30 A/R aging statements, 2-way SMS inbox, Shopmonkey/Tekmetric/R.O. Writer specialized mappers, and local shop-owned FSM PDF RAG search.
- **Gate 2 (Full Build & Visual QA Sign-Off):**
  - End-to-end Playwright + `axe-core` sweep across `VP-NARROW` (`320/344px`), `VP-MOBILE` (`390/430px`), `VP-TABLET` (`720/1024px`), `VP-DESKTOP` (`1440/1920px`) in both `daylight` and `underlift` themes, colorblind simulation check, and 1:1 inspection of all 8 close-up zones (`Z1-GP-STRIP` through `Z8-PORTAL-SIGN`).

### 6.2 Strict Stage 2 Directory Ownership Map (For Parallel Swarm Builders)
No two parallel builders ever edit the same directory:

| Builder Role | Owned Directories (Exclusive Write Access) | Prohibited Paths |
| :--- | :--- | :--- |
| **`contracts-finance-builder`** | `packages/contracts/**`, `packages/finance/**` | `apps/**`, `packages/db/**` |
| **`db-rls-builder`** | `packages/db/**`, `deploy/**` | `apps/**`, `packages/finance/**` |
| **`api-domain-builder`** | `apps/api/**`, `apps/worker/**` | `apps/web/**`, `packages/db/migrations/**` |
| **`counter-ui-builder`** | `apps/web/src/app/(counter)/**`, `apps/web/src/components/counter/**`, `apps/web/src/lib/keyboard/**` | `apps/api/**`, `apps/web/src/app/(bay)/**`, `apps/web/src/app/(portal)/**` |
| **`bay-portal-ui-builder`** | `apps/web/src/app/(bay)/**`, `apps/web/src/app/(portal)/**`, `apps/web/src/lib/offline/**`, `apps/web/src/sw.ts` | `apps/api/**`, `apps/web/src/app/(counter)/**` |
| **`design-system-owner`** | `apps/web/src/styles/**`, `apps/web/src/components/ui/**` | `apps/api/**`, domain routes |
| **`qa-security-verifier`** | `tests/rls/**`, `tests/e2e/**`, `tests/visual/**` (read-only on `apps/**` & `packages/**`) | Production source files |

### 6.3 Performance, Media & Offline Sync Budgets
| Metric / Target | Hard Budget | Verification Method |
| :--- | :--- | :--- |
| **Customer Portal First Load (`/approve/:token`)** | `< 2.0 s` LCP on throttled 4G (`390×844`) | Playwright + Lighthouse CI |
| **Counter RO Load (`50` line items) & Line-Item Add** | `p95 < 120 ms` API; `< 16 ms` optimistic UI paint | `EXPLAIN ANALYZE` (`< 15 ms` DB query, zero Seq Scan on RLS tables) + k6 smoke |
| **Dispatch Board (`100` active ROs)** | `p95 < 150 ms` initial query | Composite index `(shop_id, lane_status, updated_at)` verified via `EXPLAIN ANALYZE` |
| **VIN Intake (vPIC cached / live)** | `< 150 ms` cached; `< 2.5 s` timeout fallback to manual YMM | Integration test with simulated vPIC timeout |
| **Bay DVI Media Compression & Bounds** | Photos downscaled client-side `<= 1920px`, JPEG `0.85` (`~250–600 KB`); Videos hard-capped `<= 60 s` / `<= 50 MB`, S3 multipart `5–8 MB` chunks | Playwright file-upload test + IndexedDB inspect |
| **Offline Queue Commit Latency** | `< 150 ms` local IndexedDB write before returning control to tech | Browser performance trace in offline mode |

### 6.4 Security, RLS & Financial Invariant Verification Matrix (Required Before Stage 2 Exit)
1. **Cross-Tenant RLS Penetration Tests (`tests/rls/`):**
   - Connect via `PgBouncer` transaction pool as `om_app`: insert Shop A & Shop B records -> run concurrent interleaved transactions setting `app.current_shop_id` -> assert zero cross-tenant rows returned, `INSERT` with mismatched `shop_id` rejected (`42501`), queries outside `withTenantTx` return `0` rows / fail closed, `om_app` cannot `DISABLE ROW LEVEL SECURITY` or `DELETE` `audit_logs` / `invoices`, pre-tenant login/multi-shop/webhook `SECURITY DEFINER` helpers enforce `search_path` and cannot leak cross-org users, and decrypting `vendors.encrypted_credentials_jsonb` fails if GCM AAD (`shop_id:vendor_id`) is tampered across tenants.
2. **Portal Token Scope Tests:**
   - Assert `/approve/:token` returns `404/410` on expired/revoked/mutated tokens, never leaks `unit_cost_cents`, GP%, other customers, or internal tech notes in JSON payload or HTML hydration props.
3. **Concurrency & Idempotency Tests:**
   - Concurrent `POST /pos/:id/submit` and Stripe webhook replays with identical `idempotency_key` / `provider_event_id` execute exactly once.
   - Simultaneous advisor line-price edit + offline bay DVI photo upload resolve cleanly without dropping media or corrupting `ro_revisions` totals.
4. **Financial & BAR Compliance Property Tests (`packages/finance`):**
   - Property-based tests comparing `0` floating-point drift across 10,000 random multi-tier matrix/split-tax/discount/partial-payment/core-refund combinations; `CA_BAR` `$0` overrun block test; `FL_559` `$10/10%/$50` boundary test; finalized invoice immutability trigger test.

---

## 7. Risk Register & Open Decisions for User Approval

### 7.1 Risk Register
| Risk | Likelihood | Impact | Mitigation |
| :--- | :---: | :---: | :--- |
| **PartsTech / WHI Nexpart partner onboarding delays for V1 self-hosters** | High | Medium | V1 ships fully functional `LocalAndManualPartsProvider` (inventory + vendor CSV + manual PO + paste-cart) so shops aren't blocked while partner API keys are provisioned. |
| **Shop LAN Tablets lack HTTPS (blocking PWA Camera & Background Sync)** | High | High | Bundle **Caddy 2** internal/ACME TLS out-of-the-box in `deploy/compose.yaml` with 1-click LAN root cert / Tailscale HTTPS setup docs. |
| **State Sales Tax & Piece-Rate Payroll Complexity (e.g., CA § 226.2)** | Medium | High | Explicit configurable per-line-type tax matrix + `CreditMemo` reversals + explicit payroll disclaimer exporting raw clocked/non-productive/flagged hours rather than computing statutory payroll withholdings. |
| **Contributor / Community Submission of Copyrighted OEM Manuals or VCdb** | Medium | Critical | CI secret/content lint + strict DCO + PR template attestation banning proprietary OEM PDFs, `charm.li` dumps, or Auto Care VCdb/PCdb data in the repo. |
| **Flaky Wi-Fi Duplicate PO Orders or Lost DVI Videos** | High | High | Mandatory `Idempotency-Key` on PO submit + IndexedDB binary `Blob` outbox with S3 presigned multipart `ListParts` resume and deterministic `Outbox` UI. |

### 7.2 Open Decisions Requiring User Sign-Off Before Stage 2A Begins
1. **License Selection Confirmation:**
   - **Recommended:** **`AGPL-3.0-only` Core + `Apache-2.0` Contracts/Adapter SDK** (protects managed SaaS sustainability while enabling out-of-process proprietary/NDA partner adapters).
   - **Alternative:** **`Apache-2.0` Across All Packages** (maximizes frictionless enterprise/MSO forking and embedding, but permits closed-source commercial SaaS forks).
2. **Managed Cloud vs. Pure Self-Hosted First Release Focus:**
   - Architecture supports both identically via Docker Compose + PgBouncer, but Stage 2B polish should prioritize **Single-Shop Self-Hosted Compose** as the Day-1 turnkey deployment target before multi-shop SaaS billing/onboarding automation in Stage 3.
3. **Default SMS / Telephony Provider for V1 Approvals:**
   - Recommend **BYO Twilio** + **OS Share / Click-to-SMS (`sms:?body=...`)** zero-cost fallback for solo/self-hosted shops that don't want A2P 10DLC registration overhead on Day 1.
