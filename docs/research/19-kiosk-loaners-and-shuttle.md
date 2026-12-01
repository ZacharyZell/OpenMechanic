# OpenMechanic V1.22 Research: After-Hours Key-Drop Kiosk, Loaner Car Agreements & Courtesy Shuttle Dispatch (Z67)

**Owner:** `v122-researcher`  
**Target Artifact:** `docs/research/19-kiosk-loaners-and-shuttle.md`  
**Audience:** `@v122-architect`, `@critic-gate`, `@coordinator`, and V1.22 Engineering Swarm  
**Scope:** Verified codebase audit and technical specification covering:
1. **After-Hours Key-Drop Kiosk (`/kiosk/[slug]`):** Public QR/lobby-tablet check-in capturing customer contact, vehicle Year/Make/Model/Plate/VIN, reported odometer, key tag assignment (`KEY-YYYY-XXXX`), customer concern, optional walkaround photos & interactive damage diagram / e-signature SVG, authorization timestamp, and staff 1-click **Convert to RO** (`WAITING_KEYS -> CHECKED_IN -> CONVERTED_TO_RO`), with strict unauthenticated `om_portal` security bounds.
2. **Loaner Car Agreements:** Shop-owned courtesy fleet (`AVAILABLE | CHECKED_OUT | MAINTENANCE | RETIRED`), insurance & registration expiry alerts (`EXPIRED | EXPIRING_30D | VALID`), atomic checkout/return (`409 LOANER_NOT_AVAILABLE`, driver license & customer insurance expiry validation), odometer out/in + fuel level `0–100%` delta, `BigInt` integer-cent fee computation (daily, late, excess-mile, fuel, damage), damage notes out/in, sanitized e-signature SVG, and printable loaner contract.
3. **Courtesy Shuttle Dispatch:** Drop-off / pick-up queue optionally linked to ROs and customers, scheduled time windows, assigned driver (`users`), and strict status lifecycle (`REQUESTED | ASSIGNED | EN_ROUTE | COMPLETED | CANCELLED`).
4. **PostgreSQL 17 Security & Anti-Regression Invariants:** `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` least-privilege grants, `REVOKE ALL FROM PUBLIC, om_portal`, `BigInt` math, `0` diff lines in `seedTwoShops()`, and `DEBRAND_CLEAN`.

---

## Executive Summary & Verified Codebase Baseline

| Subsystem | Verified Baseline in Repo | V1.22 Gaps & Design Targets |
| :--- | :--- | :--- |
| **1. Public Shop Slug & Portal Layout** | `packages/db/migrations/0005_retention_booking_and_backups.sql:8–9, 155–185` adds `shops.public_slug TEXT UNIQUE`, `shops.online_booking_enabled BOOLEAN NOT NULL DEFAULT true`, and `resolve_public_booking_shop(p_slug)`. `packages/db/migrations/0010_customer_companion_app.sql:259–311` adds `resolve_public_driver_shop(p_slug)` (`SECURITY DEFINER`, `GRANT EXECUTE ... TO om_portal, om_app`). `apps/web/src/app/(portal)/layout.tsx:4–25`, `apps/web/src/app/(portal)/book/[slug]/page.tsx:24–444`, and `apps/web/src/components/portal/SignaturePad.tsx:17–173` provide the unauthenticated `(portal)` layout, slug lookup UI, and pointer-to-SVG signature capture. | **Gaps:** (1) **Zero** `/kiosk/[slug]` route, kiosk drop-off table, or after-hours key-drop API exists. (2) `shops` has `online_booking_enabled` but no `kiosk_enabled` toggle or `kiosk_instructions_text` (e.g., lockbox/key-slot instructions). (3) `apps/api/src/routes/booking.ts` has **zero** rate limiting, honeypot, or payload size caps beyond `server.ts:100`'s global `55 MB` `bodyLimit`. |
| **2. Intake & RO Conversion** | `packages/db/migrations/0001_initial_schema.sql:326–361` defines `repair_orders` (`key_tag`, `lane_status`, `odometer_in`, `customer_concern`, `ro_number`). `apps/api/src/routes/intake.ts:264–378` (`POST /v1/repair-orders`) and `apps/api/src/routes/schedule-comms.ts:580–680` (`POST /v1/appointments/:id/check-in`) lock `shops FOR UPDATE` to atomically compute `Math.max(next_ro_number, ro_number_offset)`, bump `next_ro_number`, insert `repair_orders` (`lane_status = 'INTAKE'`) + initial `jobs`, update `vehicles.odometer_last = GREATEST(...)`, append `audit_logs`, and publish SSE events. | **Gaps:** No `kiosk_dropoffs` staging queue (`WAITING_KEYS -> CHECKED_IN -> CONVERTED_TO_RO`) and no 1-click **Convert to RO** endpoint linking/upserting customer + vehicle + draft `INTAKE` RO atomically with `key_tag = 'KEY-YYYY-XXXX'`. |
| **3. SVG & Photo Security** | `packages/contracts/src/v114.ts:71–160, 398–470` provides `validateAndSanitizeWiringSvg()`, rejecting `<script>`, `on*=` handlers, `<foreignObject>`, `<!DOCTYPE>`, `<![CDATA[`, and unsafe URIs with `422 UNSAFE_SVG_CONTENT`. `apps/api/src/routes/settings.ts:51–80, 488–525` validates raster uploads via magic bytes (`PNG`, `JPEG`, `WebP` only, `2 MB` cap) and serves with `X-Content-Type-Options: nosniff`. | **Security Gap Observed:** `apps/api/src/routes/portal.ts:33, 443` accepts `signature_svg: z.string().trim().min(1)` without running an SVG XSS validator! V1.22 kiosk and loaner endpoints MUST enforce strict SVG allowlist validation (`422 UNSAFE_SVG_CONTENT`) on every `signature_svg` and damage diagram SVG before persistence or render. |
| **4. Loaner Courtesy Fleet** | `packages/db/migrations/0001_initial_schema.sql:243–267` tracks customer `vehicles` only. `apps/api/src/routes/print.ts:15–250` establishes the structured `print-payload` pattern (`shop`, `customer`, `vehicle`, `totals`, `signature_svg_or_s3_key`). | **Gaps:** **Zero** `loaner_vehicles` or `loaner_agreements` tables, **zero** atomic availability locking (`409 LOANER_NOT_AVAILABLE`), **zero** insurance/registration expiry alerts, **zero** `BigInt` odometer/fuel/late fee math, and **zero** printable loaner contract endpoint. |
| **5. Courtesy Shuttle Dispatch** | `packages/db/migrations/0001_initial_schema.sql:102–114` defines shop `users`. `packages/db/migrations/0003_appointments_and_messages.sql:8–40` defines `appointments` (`ENABLE + FORCE RLS`, `REVOKE ALL FROM om_portal`). | **Gaps:** **Zero** `shuttle_requests` table, queue lifecycle (`REQUESTED \| ASSIGNED \| EN_ROUTE \| COMPLETED \| CANCELLED`), driver assignment, or counter/mobile dispatch UI. |
| **6. Seed Data (`seedTwoShops`)** | `packages/db/src/seed.ts:52–668` creates Shop A (`next_ro_number = 1102`, `1` customer `Elena Vance`, `1` vehicle `2019 Honda Accord` `1HGCM82633A004352` `8XYZ123`, `100` ROs `#1001–#1100`, `210` line items, users `advisorA`, `techA`, `multiShopOwner`) and Shop B (`Hudson Valley Motors`). `0005` assigns Shop A's `public_slug`. | **Invariant:** `seedTwoShops()` MUST have **0 diff lines** (`tests/rls/rls-penetration.test.ts` asserts Shop A has `1` customer immediately after `seedTwoShops()`). All V1.22 demo fixtures MUST live in a new idempotent helper (e.g., `seedV122KioskLoanersShuttleDemo()`) called after `seedTwoShops()`. |

---

## 1. Auto Repair Shop Operational Workflows & Edge Cases

### 1.1 After-Hours Key-Drop Kiosk (`/kiosk/[slug]`)

#### Operational Reality in Independent Repair Shops
Customers frequently drop vehicles off outside shop business hours (6:00 PM – 7:30 AM) using an exterior lockbox/drop-slot with paper envelopes, or check in on a lobby tablet during the morning rush while advisors are on the phone. Paper drop envelopes routinely fail because:
- Handwriting is illegible (wrong phone digit or un-decoded VIN/plate).
- No odometer reading or signed diagnostic/repair authorization timestamp is captured, creating state-bureau (BAR/NY/FL) compliance risk before the technician pulls the car in.
- Multiple keys arrive overnight without a deterministic physical tag matching the envelope to the morning RO.

OpenMechanic V1.22 replaces paper envelopes with a zero-login `/kiosk/[slug]` web & QR/tablet workflow backed by a `kiosk_dropoffs` staging queue and 1-click **Convert to RO**.

#### Status Lifecycle & Mode Semantics
`kiosk_dropoffs.status` transitions cleanly through `@openmechanic/finance` state-machine guards:
- **`WAITING_KEYS`**: Submitted remotely (e.g., driver scans QR code in driveway or fills out pre-drop form from home) before placing keys in the drop slot, or queued pending key-envelope verification.
- **`CHECKED_IN`**: Keys physically placed in the drop box / tablet lobby check-in completed (includes `keys_dropped_at TIMESTAMPTZ` and assigned `key_tag`).
- **`CONVERTED_TO_RO`**: Advisor clicked **Convert to RO**; linked atomically to `ro_id`, `customer_id`, and `vehicle_id`. Terminal for workflow mutations.
- **`CANCELLED`**: Customer never dropped keys, duplicate entry voided, or test submission dismissed by staff (`cancelled_reason` recorded).

Allowed transitions (`KIOSK_DROPOFF_TRANSITIONS`):
- `WAITING_KEYS` -> `['CHECKED_IN', 'CONVERTED_TO_RO', 'CANCELLED']` (staff can convert directly if customer walked keys to the counter)
- `CHECKED_IN` -> `['CONVERTED_TO_RO', 'CANCELLED']`
- `CONVERTED_TO_RO` -> `[]` (terminal)
- `CANCELLED` -> `[]` (terminal)

#### Captured Check-In Data & Key Tag Generation
1. **Customer Contact:** `first_name`, `last_name`, `phone_e164` (normalized via US 10/11-digit helper matching `booking.ts:87–92`), optional `email`, `sms_opt_in` (transactional SMS updates only — never auto-enable `marketing_sms_opt_in` per `0011_scheduler_campaigns_and_retention.sql:5–7`).
2. **Vehicle & Mileage:** `vehicle_year` (`1950–2100`), `vehicle_make`, `vehicle_model`, `license_plate`, `plate_state`, optional `vin` (17-char normalized uppercase), `reported_odometer` (`INTEGER >= 0`), `odometer_unit` (`MI | KM`).
3. **Key Tag Assignment (`KEY-YYYY-XXXX`):**
   - Server-generated deterministic tag per shop/year (e.g., `KEY-2026-0001`, `KEY-2026-0002`) via advisory lock `pg_advisory_xact_lock(hashtext(shop_id || ':kiosk_key_tag:' || year))` querying `MAX` sequence for `(shop_id, year)`, with `UNIQUE (shop_id, key_tag)` enforced in Postgres.
   - If the shop uses pre-numbered physical key envelopes/lockers, support an optional `key_tag_override` on staff `CHECKED_IN` / `Convert to RO` while keeping `KEY-YYYY-XXXX` as the canonical default displayed prominently on the customer's confirmation screen ("Write **KEY-2026-0001** on the drop envelope before placing keys in the slot").
4. **Customer Concern & Authorization:**
   - `customer_concern` (required, 3–2000 chars), optional `appointment_id` (if matched/selected) or `preferred_pickup_note` ("Need by 5 PM", "Will pick up tomorrow"), `after_hours_drop_box_ack` boolean.
   - `signature_svg` (required on final check-in authorization, captured via `<SignaturePad />` at `apps/web/src/components/portal/SignaturePad.tsx`, `viewBox="0 0 560 180"`).
   - `authorized_at TIMESTAMPTZ NOT NULL` recorded server-side (`now()`), plus `submitted_ip` and `submitted_user_agent` for non-repudiation.
5. **Walkaround Photos & Interactive Damage Diagram:**
   - **Damage Markers / Diagram (`damage_zones_jsonb` + optional `damage_diagram_svg`):** Structured array of `{ zone: 'FRONT_BUMPER' | 'HOOD' | 'LF_FENDER' | 'RF_FENDER' | 'LF_DOOR' | 'LR_DOOR' | 'RF_DOOR' | 'RR_DOOR' | 'REAR_BUMPER' | 'ROOF' | 'WINDSHIELD', kind: 'SCRATCH' | 'DENT' | 'CRACK' | 'SCUFF', x_pct: 0..100, y_pct: 0..100, note?: string }` rendered over a static, trusted top-down vehicle silhouette SVG (never user-supplied arbitrary HTML), OR a strictly sanitized vector-only `damage_diagram_svg`.
   - **Walkaround Photos (`kiosk_media_keys_jsonb` / `kiosk_dropoff_media`):** Up to **4** raster photos (`image/jpeg`, `image/png`, `image/webp` only, max `5 MB` per photo), validated via magic bytes (`detectRasterImageFormat`, mirroring `settings.ts:51–80`), stored in `ctx.mediaStore` under `kiosk/{shop_id}/{dropoff_id}/{uuid}.{ext}`, and served only to authenticated shop staff (`requireAuth` + `runTenantTx`) with `X-Content-Type-Options: nosniff` (never publicly readable via `om_portal` to prevent scraping other drivers' license plates/photos).

#### Staff 1-Click **Convert to RO** Transaction Flow
In `POST /v1/kiosk-dropoffs/:id/convert-to-ro` (authenticated counter staff: `OWNER | MANAGER | SERVICE_ADVISOR`), inside a **single `runTenantTx`**:
1. Lock the dropoff row: `SELECT * FROM kiosk_dropoffs WHERE id = $1 FOR UPDATE`.
   - If not found -> `404 KIOSK_DROPOFF_NOT_FOUND`.
   - If `status === 'CANCELLED'` -> `422 KIOSK_DROPOFF_CANCELLED`.
   - If `status === 'CONVERTED_TO_RO' && ro_id`: idempotency check — return existing `repair_order` (`already_converted: true`, `200 OK`) or `409` if caller passed a different conflicting action.
2. Lock `shops` row `FOR UPDATE` (`apps/api/src/routes/intake.ts:273` pattern):
   - `roNumber = Math.max(shop.next_ro_number, shop.ro_number_offset)`
   - `UPDATE shops SET next_ro_number = $1 WHERE id = $2` (`roNumber + 1`).
3. **Customer Match / Upsert (Safe Non-Destructive Match):**
   - If `dropoff.matched_customer_id` is set and exists in `shop_id`, use it; else match by normalized last-10 phone digits (`booking.ts:309–314`) or `lower(email)` (`booking.ts:318–321`).
   - If no match, `INSERT INTO customers` with `customer_type = 'RETAIL'`, `sms_opt_in = dropoff.sms_opt_in`.
   - *Edge Case Guard:* When matching an existing customer, **never** overwrite `tax_exempt`, `customer_type` (`FLEET`), `fleet_credit_limit_cents`, or `marketing_sms_opt_in` from unauthenticated kiosk input.
4. **Vehicle Match / Upsert:**
   - Match within `(shop_id, customer_id)` by `upper(vin)` (if 17-char VIN provided), else by `lower(license_plate)` (if plate provided), else by `lower(make)` + `lower(model)` + `year`.
   - If no match, `INSERT INTO vehicles` (computing `vin_check_digit_valid` via `validateVinCheckDigit()` from `@openmechanic/contracts`).
   - If `dropoff.reported_odometer !== null`, update `vehicles.odometer_last = GREATEST(COALESCE(odometer_last, 0), $1)` (`intake.ts:329`).
5. **Create Draft `INTAKE` RO & Initial Job:**
   - `INSERT INTO repair_orders (shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, key_tag, lane_status, odometer_in, customer_concern, ...)` with `lane_status = 'INTAKE'`, `key_tag = COALESCE($override_key_tag, dropoff.key_tag)`.
   - `INSERT INTO jobs` with initial customer concern description + walkaround damage note summary.
   - If `dropoff.appointment_id` is linked and not yet checked in, mark appointment `CHECKED_IN` and link `ro_id`.
6. **Finalize Kiosk Row, Audit & SSE:**
   - `UPDATE kiosk_dropoffs SET status = 'CONVERTED_TO_RO', ro_id = $roId, matched_customer_id = $custId, matched_vehicle_id = $vehId, converted_at = now(), converted_by_user_id = $userId, version = version + 1, updated_at = now() WHERE id = $id`.
   - Call `appendAuditLog(...)` with `entityType = 'kiosk_dropoff'`, `action = 'CONVERT_TO_RO'`, plus `entityType = 'repair_order'`, `action = 'CREATE'`.
   - Publish `ctx.events.publish(session.shopId, 'ro.created', ...)` and `kiosk.converted`.

#### Security Bounds for Unauthenticated `om_portal` Submission (Critical!)

Inspecting `apps/api/src/db.ts:17–31`, `packages/db/migrations/0002_rls_and_triggers.sql:50–52`, and `apps/api/src/routes/booking.ts:69–85, 185`:

1. **`resolve_shop_kiosk_slug(p_slug TEXT)` `SECURITY DEFINER` RPC:**
   - Executed strictly over **`ctx.portalPool`** (which connects as `om_portal` — `NOBYPASSRLS`, **zero direct table grants**).
   - Must specify `SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) FROM PUBLIC`, and `GRANT EXECUTE ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) TO om_portal, om_app`.
   - Filters `WHERE pg_catalog.lower(s.public_slug) = pg_catalog.lower(pg_catalog.btrim(p_slug)) AND s.kiosk_enabled = true LIMIT 1`.
   - Returns **strictly public non-sensitive columns only:** `(shop_id, public_slug, name, phone, address, state_code, timezone, warranty_terms_text, kiosk_instructions_text, logo_storage_key, logo_updated_at)`. **Never** return `next_ro_number`, `encrypted_provider_secrets_jsonb`, `epa_number`, internal `bay_labels_jsonb`, or user/customer counts.

2. **Write Boundary: `create_kiosk_dropoff(...)` `SECURITY DEFINER` vs `runTenantTx('portal_guest')`:**
   - **Option A — `create_kiosk_dropoff(...)` `SECURITY DEFINER` RPC (Strongest DB-Level `om_portal` Isolation):**
     - `om_portal` calls `SELECT * FROM public.create_kiosk_dropoff(...)` directly on `ctx.portalPool`, so the unauthenticated route **never** touches `ctx.appPool` (`om_app`).
     - Inside PL/pgSQL (`SET search_path = pg_catalog, public`), the function verifies `s.kiosk_enabled = true`, acquires `pg_advisory_xact_lock` to generate `KEY-YYYY-XXXX`, checks idempotency (`client_request_id`), inserts into `public.kiosk_dropoffs`, and appends an immutable `public.audit_logs` row (`actor_role = 'PUBLIC_KIOSK'`).
     - Trade-off: All SVG sanitization, Zod validation, rate-limiting, and optional photo magic-byte checks still happen in Fastify **before** calling `create_kiosk_dropoff(...)`; photo blobs written to `ctx.mediaStore` must be saved only after the RPC returns `(dropoff_id, shop_id)`.
   - **Option B — `resolve_shop_kiosk_slug` via `ctx.portalPool` + `runTenantTx(ctx, shop.shop_id, 'portal_guest', ...)` (Repo Pattern in `booking.ts:185`):**
     - `ctx.portalPool` resolves `shop_id` from `resolve_shop_kiosk_slug(slug)`.
     - API then opens `runTenantTx(ctx, shop.shop_id, 'portal_guest', ...)` (`om_app` with `SET LOCAL app.current_shop_id = shop_id` enforced by `FORCE ROW LEVEL SECURITY`).
     - Trade-off: Allows clean TypeScript transaction orchestration (e.g., matching existing `appointments` by request ref, writing `kiosk_dropoffs` + `audit_logs` + `idempotency_keys` cleanly) and matches `booking.ts` / `portal.ts` / `fleet-portal.ts`.
   - **Recommended Hybrid:** Provide `resolve_shop_kiosk_slug(text)` AND `create_kiosk_dropoff(...)` (`SECURITY DEFINER` granted to `om_portal, om_app`) for the unauthenticated submission path (or restrict `runTenantTx('portal_guest')` strictly to the `kiosk_dropoffs` + `audit_logs` INSERT with zero `SELECT` on `customers`/`vehicles`/`repair_orders` returning to the caller). In **either** pattern, **zero internal shop data or existing customer/vehicle/dropoff records** may ever be queried or returned in `GET /v1/public/kiosk/:slug` or `POST /v1/public/kiosk/:slug/dropoffs`.

3. **SVG `<script>` / `on*=` Sanitization:**
   - Reuse the deterministic tokenizer allowlist architecture of `validateAndSanitizeWiringSvg()` (`packages/contracts/src/v114.ts:398–588`) as `validateAndSanitizeKioskSvg(rawSvg, { maxBytes: 65536 })`.
   - **Reject with `422 UNSAFE_SVG_CONTENT`** (never silently strip and accept malicious probes) on:
     - Any forbidden tag (`script`, `foreignobject`, `iframe`, `object`, `embed`, `applet`, `meta`, `base`, `link`, `html`, `body`, `audio`, `video`, `canvas`, `animate*`, `set`, `style`, `use`, `image`). For signature & damage SVGs, restrict `ALLOWED_KIOSK_SVG_TAGS` strictly to `svg, g, path, rect, circle, ellipse, line, polyline, polygon, title`.
     - Any `on*=` attribute (`onload`, `onerror`, `onclick`, `onmouseover`, etc.), `style` attribute with `expression()`/`url()`, or `href`/`xlink:href` with `javascript:`, `vbscript:`, or `data:`.
     - `<!DOCTYPE`, `<!ENTITY`, `<![CDATA[`, or multiple root elements.
   - Store **only** `check.sanitizedSvg` in Postgres, and re-run defense-in-depth sanitization on render.

4. **Payload Size Limits (Do Not Rely on `server.ts:100`'s `55 MB` Global Limit!):**
   - `apps/api/src/server.ts:100` sets `bodyLimit: 55 * 1024 * 1024` for video/DVI multipart uploads.
   - Public `/v1/public/kiosk/:slug/*` routes MUST configure strict route-level `config` / Fastify `bodyLimit`:
     - `POST /v1/public/kiosk/:slug/dropoffs` JSON body: **`256 * 1024` bytes (256 KB)** max; `signature_svg <= 64 KB`; `damage_diagram_svg <= 64 KB`; `customer_concern <= 2000 chars`.
     - `POST /v1/public/kiosk/:slug/dropoffs/:id/photos` (or multipart): max **4 photos**, **`5 * 1024 * 1024` bytes (5 MB)** each, magic-byte verified `image/jpeg | image/png | image/webp` only (`settings.ts:51–80` pattern; SVGs rejected as photo uploads), scoped by a single-use short-lived `dropoff_upload_token_hash` returned at dropoff creation so attackers cannot upload photos to arbitrary dropoff IDs!

5. **Rate Limiting & Abuse Guards:**
   - Currently `apps/api/src` has **no** rate-limiter middleware. Implement a lightweight, deterministic **sliding-window rate limiter** (using Valkey `INCR` + `PEXPIRE` when `config.valkeyUrl` is active, with an in-memory `Map` fallback for local/test runs):
     - `GET /v1/public/kiosk/:slug`: `60` requests / min per IP.
     - `POST /v1/public/kiosk/:slug/dropoffs`: **`10` submissions / 15 min per `(IP, slug)`** and **`30` submissions / 15 min per `slug`** -> returns `429 RATE_LIMITED` with `Retry-After` header.
     - Honeypot field (`company_website` / `hp_field`): if non-empty, silently reject (`400`) or drop without creating rows.
     - Optional Cloudflare Turnstile verification (`TURNSTILE_SECRET_KEY` env-gated; bypassed in local/offline tests when unset) for public internet deployments.

6. **Zero Internal Shop Data Leak:**
   - Public confirmation DTO (`toPublicKioskReceiptDTO`) returns **only**: `{ dropoff_id, status, key_tag, authorized_at, vehicle_label, shop_name, shop_phone, kiosk_instructions_text, upload_token? }`.
   - Never expose `shop.id` unnecessarily if not needed (or only `public_slug`), never expose `ro_id` / `ro_number` / `matched_customer_id` / `matched_vehicle_id` / `submitted_ip` / other customers' dropoffs / staff names.

---

### 1.2 Loaner Car Agreements & Courtesy Fleet

#### Operational Reality in Independent Repair Shops
Loaner vehicles carry direct liability, insurance, toll/ticket, fuel, and mileage-wear exposure. Counter staff need:
1. **Live Fleet Readiness & Compliance:** Knowing which unit is `AVAILABLE` vs `CHECKED_OUT` vs `MAINTENANCE` vs `RETIRED`, and catching expired shop insurance or DMV registration **before** handing keys to a driver.
2. **Double-Checkout Prevention:** Two advisors clicking "Check Out Loaner #2" simultaneously must never create two active agreements on the same car.
3. **Driver Qualification Gate:** Verifying the customer's driver's license # / expiration and personal auto insurance policy # / expiration (required by nearly all garage-keepers / dealer-loaner insurance underwriters).
4. **Condition & Consumable Accounting:** Recording odometer out/in, fuel gauge `0–100%` (e.g., `100%`, `75%`, `50%`, `25%`, `0%`), exterior/interior walkaround damage notes out/in, and calculating daily/late/excess-mileage/fuel-refill fees in exact `BigInt` integer cents.
5. **Signed Printable Contract:** Capturing customer e-signature SVG at checkout (and optional return sign-off) and printing a clean paper/PDF copy for the glovebox & file.

#### Fleet & Compliance Lifecycle
- **`loaner_vehicles.status`:**
  - `AVAILABLE`: Ready for checkout (provided insurance & registration are not `EXPIRED`).
  - `CHECKED_OUT`: Currently assigned to an `OPEN` `loaner_agreements` row. Enforce partial unique index `uq_loaner_agreements_active_vehicle ON loaner_agreements (shop_id, loaner_vehicle_id) WHERE status = 'OPEN'` as a DB-level double-checkout backstop!
  - `MAINTENANCE`: Out of service for oil change, tires, recall, or body repair.
  - `RETIRED`: Sold or removed from fleet (`CHECKED_OUT -> RETIRED` prohibited; must return first).
- **Insurance & Registration Expiry Tracking (`EXPIRED | EXPIRING_30D | VALID`):**
  - Pure helper `classifyLoanerCompliance(vehicle, todayDateKey)` in `@openmechanic/finance`:
    - Compare `insurance_expires_at` (`DATE`) and `registration_expires_at` (`DATE`) against `todayDateKey` (in shop timezone):
      - `EXPIRED` if `expiresAt < todayDateKey`
      - `EXPIRING_30D` if `todayDateKey <= expiresAt <= todayDateKey + 30 days`
      - `VALID` if `expiresAt > todayDateKey + 30 days`
    - Aggregate `compliance_status`: worst of `(insurance_status, registration_status)` (`EXPIRED > EXPIRING_30D > VALID`).
    - On checkout, if `insurance_status === 'EXPIRED'` or `registration_status === 'EXPIRED'`, reject with `422 LOANER_COMPLIANCE_EXPIRED` (unless `allow_compliance_override` by `OWNER`/`MANAGER` is explicitly excluded — safest default is **hard block** on expired insurance/registration!).

#### Checkout & Return Atomic Flows + `BigInt` Fee Computation
1. **Checkout (`POST /v1/loaners/agreements/checkout`):**
   - Inside `runTenantTx`:
     - Lock vehicle: `SELECT * FROM loaner_vehicles WHERE id = $1 FOR UPDATE`.
     - If missing -> `404 LOANER_NOT_FOUND`.
     - If `vehicle.status !== 'AVAILABLE'` -> **`409 LOANER_NOT_AVAILABLE`** (explicitly required contract!).
     - Validate shop loaner insurance & registration not `EXPIRED` -> `422 LOANER_COMPLIANCE_EXPIRED`.
     - Validate customer exists in `shop_id`; if `ro_id` provided, verify `repair_orders.shop_id = shop_id` and `repair_orders.customer_id = customer_id`.
     - Validate customer's `driver_license_expires_at >= today` (else `422 DRIVER_LICENSE_EXPIRED`) and `customer_insurance_expires_at >= today` (else `422 CUSTOMER_INSURANCE_EXPIRED`).
     - Validate `odometer_out >= COALESCE(vehicle.odometer_current, 0)` (or warn/require `>= 0` if odometer corrected) and `0 <= fuel_level_out_pct <= 100`.
     - Sanitize `checkout_signature_svg` via `validateAndSanitizeKioskSvg()` (`422 UNSAFE_SVG_CONTENT`).
     - Generate `agreement_number` (e.g., `LNR-2026-0001`).
     - Insert `loaner_agreements` (`status = 'OPEN'`), update `loaner_vehicles` (`status = 'CHECKED_OUT'`, `odometer_current = odometer_out`, `fuel_level_pct = fuel_level_out_pct`), append `audit_logs`, publish `loaner.checked_out`.

2. **Return & `BigInt` Fee Computation (`POST /v1/loaners/agreements/:id/return`):**
   - Lock `loaner_agreements FOR UPDATE` and `loaner_vehicles FOR UPDATE`.
   - Verify `agreement.status === 'OPEN'` (else `409 LOANER_AGREEMENT_NOT_OPEN`).
   - Validate `odometer_in >= agreement.odometer_out` (else `422 INVALID_ODOMETER_IN`) and `0 <= fuel_level_in_pct <= 100`.
   - Sanitize optional `return_signature_svg` (`422 UNSAFE_SVG_CONTENT`).
   - Compute charges in `@openmechanic/finance` (`calculateLoanerReturnCharges(input)`) using **strict `BigInt` arithmetic** (`mulDivHalfUp` from `packages/finance/src/rounding.ts:17–34`, **zero floating-point dollar math**):
     - **Billable Days:**
       - `elapsedSeconds = max(0n, returnedAtSec - checkedOutAtSec)`
       - Default 24-hour billing periods with 2-hour (`7200n` sec) return grace window: `billableDays = elapsedSeconds === 0n ? 1n : max(1n, (elapsedSeconds - 7200n + 86399n) / 86400n)` (minimum `1n` day).
       - `dailyFeeCents = billableDays * dailyRateCents` (equals `0n` when shop offers free `$0/day` courtesy loaners).
     - **Late Fee:**
       - If `expectedReturnAtSec !== null && returnedAtSec > expectedReturnAtSec + 7200n`:
         - `lateSeconds = returnedAtSec - (expectedReturnAtSec + 7200n)`
         - `lateDays = (lateSeconds + 86399n) / 86400n`
         - `lateFeeCents = lateDays * lateFeePerDayCents`
       - Else `lateDays = 0n`, `lateFeeCents = 0n`.
     - **Excess Mileage Fee:**
       - `milesDriven = BigInt(odometerIn - odometerOut)`
       - `includedMiles = billableDays * BigInt(includedMilesPerDay)` (if `includedMilesPerDay > 0`; if `null`/unlimited, `excessMiles = 0n`)
       - `excessMiles = milesDriven > includedMiles ? milesDriven - includedMiles : 0n`
       - `excessMileFeeCents = excessMiles * excessMileRateCents`
     - **Fuel Deficit Fee (`0–100%` Delta):**
       - `fuelDeltaPct = fuelOutPct > fuelInPct ? BigInt(fuelOutPct - fuelInPct) : 0n`
       - Note on rounding/units: store `fuel_refill_full_tank_cents BIGINT` (e.g., `8000` cents = `$80.00` full tank) or `fuel_fee_per_pct_cents BIGINT` (`100` cents = `$1.00` per `%`). With `fuel_refill_full_tank_cents`, `fuelFeeCents = mulDivHalfUp(fuelDeltaPct, fuelRefillFullTankCents, 100n)` (exact half-up integer cents!).
     - **Damage & Total:**
       - `damageFeeCents = BigInt(damageFeeCentsInput ?? 0)` (`>= 0n`)
       - `grossChargeCents = dailyFeeCents + lateFeeCents + excessMileFeeCents + fuelFeeCents + damageFeeCents`
       - `waivedCents = minBigInt(BigInt(waivedCentsInput ?? 0), grossChargeCents)`
       - `totalChargeCents = grossChargeCents - waivedCents`
   - Update `loaner_agreements` (`status = 'RETURNED'`, `returned_at`, `odometer_in`, `fuel_level_in_pct`, `damage_notes_in`, `return_signature_svg`, persisted fee columns), update `loaner_vehicles` (`status = body.mark_maintenance ? 'MAINTENANCE' : 'AVAILABLE'`, `odometer_current = odometer_in`, `fuel_level_pct = fuel_level_in_pct`).
   - **Optional RO Fee Sync:** Only when `agreement.ro_id` exists, `body.post_charges_to_ro === true`, and `totalChargeCents > 0n`: check if RO is not `INVOICED`/`CLOSED`/`VOIDED` and handle BAR revision lock safely (insert a `SHOP_SUPPLY`/`SUBLET`-compatible fee line into an unlocked draft job or reject `409 RO_LOCKED_REQUIRES_SUPPLEMENT` if `ro.active_authorized_revision_id` is locked).
   - **Printable Loaner Contract (`GET /v1/loaners/agreements/:id/print-payload`):**
     - Mirrors `apps/api/src/routes/print.ts:15–250`: returns `shop` (`name`, `phone`, `address`, `state_reg_label`, `state_reg_number`, `logo_url`), `customer` (name, phone, email, masked DL last4 or full on staff-authenticated print, insurance company/policy/expiry), `loaner_vehicle` (unit #, YMM, VIN, plate), `agreement` (number, checkout/expected/return timestamps, odometer out/in, miles driven, fuel out/in %, damage notes out/in, `checkout_signature_svg`, `return_signature_svg`, and itemized `BigInt` fee lines).

---

### 1.3 Courtesy Shuttle Dispatch

#### Operational Reality in Independent Repair Shops
Shops without enough loaners rely on a shop shuttle van/sedan driven by a porter, service advisor, or parts runner to take drop-off customers to work/home and pick them up when their RO moves to `READY_PICKUP`.

#### Data Model & State Machine
- **Trip Types (`trip_type`):** `DROP_OFF` (shop -> customer destination) | `PICK_UP` (customer location -> shop).
- **Linkage:**
  - `ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL` (optional — supports pre-RO shuttle requests or standalone courtesy rides).
  - `customer_id UUID REFERENCES customers(id) ON DELETE SET NULL` (optional — if `ro_id` is provided, auto-populate/verify `customer_id` matches `ro.customer_id`).
  - `passenger_name TEXT NOT NULL`, `passenger_phone TEXT NOT NULL` (snapshots for driver mobile view even if customer record changes).
  - `pickup_address TEXT NOT NULL`, `dropoff_address TEXT NOT NULL` (defaulting shop address onto origin for `DROP_OFF` or destination for `PICK_UP`).
  - `scheduled_window_start TIMESTAMPTZ NOT NULL`, `scheduled_window_end TIMESTAMPTZ NOT NULL` (`CHECK (scheduled_window_end > scheduled_window_start)`).
  - `passenger_count INTEGER NOT NULL DEFAULT 1 CHECK (passenger_count BETWEEN 1 AND 8)`.
  - `driver_user_id UUID REFERENCES users(id) ON DELETE SET NULL` (must belong to active shop — verify via `users` / `user_shop_roles`!).
- **Status Lifecycle (`REQUESTED | ASSIGNED | EN_ROUTE | COMPLETED | CANCELLED`):**
  - Enforced via `SHUTTLE_TRANSITIONS` + `assertTransitionShuttle(from, to)` in `@openmechanic/finance/src/state-machines.ts`:
    - `REQUESTED` -> `['ASSIGNED', 'CANCELLED']`
    - `ASSIGNED` -> `['EN_ROUTE', 'REQUESTED', 'CANCELLED']` (allows reassigning back to queue if driver unavailable)
    - `EN_ROUTE` -> `['COMPLETED', 'CANCELLED']`
    - `COMPLETED` -> `[]` (terminal)
    - `CANCELLED` -> `[]` (terminal)
  - **Lifecycle Timestamps & Guards:**
    - Transitioning to `ASSIGNED` or `EN_ROUTE` requires non-null `driver_user_id` (`422 DRIVER_REQUIRED`).
    - Record `assigned_at`, `departed_at`, `completed_at`, `cancelled_at`, `cancellation_reason`.
    - Publish `ctx.events.publish(session.shopId, 'shuttle.updated', ...)` on every create/transition so the Counter Shuttle Queue updates live over `/v1/events/stream`.

---

## 2. PostgreSQL 17 Schema, RLS, `BigInt` & Anti-Regression Invariants

### 2.1 Proposed Migration (`0022_kiosk_loaners_and_shuttle.sql`)

1. **Extend `shops`:**
   ```sql
   ALTER TABLE public.shops
     ADD COLUMN IF NOT EXISTS kiosk_enabled BOOLEAN NOT NULL DEFAULT true,
     ADD COLUMN IF NOT EXISTS kiosk_instructions_text TEXT;
   ```
2. **Extend `idempotency_keys.scope` CHECK (if adding kiosk/loaner scopes):**
   - `packages/db/migrations/0020_fleet_portal_and_pm.sql:180–194` defines 11 existing scopes:
     `('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH', 'BATCH_PAYMENT', 'CAMPAIGN_SEND', 'PROMO_REDEEM', 'WHOLESALER_CART_IMPORT', 'QBO_SYNC', 'TERMINAL_COLLECT', 'FLEET_PORTAL_AUTH')`.
   - Any migration recreating `idempotency_keys_scope_check` MUST preserve **all 11 existing scopes** plus any new V1.22 scopes (e.g., `'KIOSK_DROPOFF'`, `'LOANER_CHECKOUT'`).
3. **New Tenant Tables:**
   - `public.kiosk_dropoffs` (`shop_id`, `key_tag`, `status`, `customer_*`, `vehicle_*`, `reported_odometer`, `odometer_unit`, `customer_concern`, `damage_zones_jsonb`, `damage_diagram_svg`, `media_keys_jsonb`, `signature_svg`, `authorized_at`, `upload_token_hash`, `matched_customer_id`, `matched_vehicle_id`, `appointment_id`, `ro_id`, `converted_at`, `converted_by_user_id`, `submitted_ip`, `submitted_user_agent`, `version`, `created_at`, `updated_at`; `UNIQUE (shop_id, key_tag)`).
   - `public.loaner_vehicles` (`shop_id`, `unit_number`, `year`, `make`, `model`, `trim`, `color`, `vin`, `license_plate`, `plate_state`, `odometer_current`, `fuel_level_pct`, `daily_rate_cents BIGINT`, `late_fee_per_day_cents BIGINT`, `included_miles_per_day`, `excess_mile_rate_cents BIGINT`, `fuel_refill_full_tank_cents BIGINT`, `insurance_provider`, `insurance_policy_no`, `insurance_expires_at DATE`, `registration_expires_at DATE`, `status`, `notes`, `version`, `created_at`, `updated_at`; `UNIQUE (shop_id, unit_number)`).
   - `public.loaner_agreements` (`shop_id`, `agreement_number`, `loaner_vehicle_id`, `customer_id`, `ro_id`, `status`, `driver_license_number`, `driver_license_state`, `driver_license_expires_at DATE`, `customer_insurance_company`, `customer_insurance_policy_no`, `customer_insurance_expires_at DATE`, `checked_out_at`, `expected_return_at`, `returned_at`, `odometer_out`, `odometer_in`, `fuel_level_out_pct`, `fuel_level_in_pct`, `damage_notes_out`, `damage_notes_in`, `checkout_signature_svg`, `return_signature_svg`, `daily_fee_cents BIGINT`, `late_fee_cents BIGINT`, `excess_mile_fee_cents BIGINT`, `fuel_fee_cents BIGINT`, `damage_fee_cents BIGINT`, `waived_cents BIGINT`, `total_charge_cents BIGINT`, `checked_out_by_user_id`, `returned_by_user_id`, `version`, `created_at`, `updated_at`; `UNIQUE (shop_id, agreement_number)` + partial unique index `uq_loaner_agreements_active_vehicle ON (shop_id, loaner_vehicle_id) WHERE status = 'OPEN'`).
   - `public.shuttle_requests` (`shop_id`, `ro_id`, `customer_id`, `driver_user_id`, `trip_type`, `status`, `passenger_name`, `passenger_phone`, `passenger_count`, `pickup_address`, `dropoff_address`, `scheduled_window_start`, `scheduled_window_end`, `notes`, `assigned_at`, `departed_at`, `completed_at`, `cancelled_at`, `cancellation_reason`, `created_by_user_id`, `version`, `created_at`, `updated_at`).

### 2.2 Mandatory PostgreSQL 17 RLS & `om_portal` Isolation

Replicating `0002_rls_and_triggers.sql:120–172` and `0021_warranty_cores_rma_and_sublets.sql:265–316`, **every** new table (`kiosk_dropoffs`, `loaner_vehicles`, `loaner_agreements`, `shuttle_requests`) MUST have:

```sql
ALTER TABLE public.<table_name> ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.<table_name> FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.<table_name>
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON public.<table_name> FROM PUBLIC;
REVOKE ALL ON public.<table_name> FROM om_portal;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.<table_name> TO om_app;
```

**Public `SECURITY DEFINER` RPC Hardening:**
```sql
CREATE OR REPLACE FUNCTION public.resolve_shop_kiosk_slug(p_slug TEXT)
RETURNS TABLE (
  shop_id UUID,
  public_slug TEXT,
  name TEXT,
  phone TEXT,
  address TEXT,
  state_code TEXT,
  timezone TEXT,
  warranty_terms_text TEXT,
  kiosk_instructions_text TEXT,
  logo_storage_key TEXT,
  logo_updated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id AS shop_id,
    s.public_slug,
    s.name,
    s.phone,
    s.address,
    s.state_code,
    s.timezone,
    s.warranty_terms_text,
    s.kiosk_instructions_text,
    s.logo_storage_key,
    s.logo_updated_at
  FROM public.shops s
  WHERE pg_catalog.lower(s.public_slug) = pg_catalog.lower(pg_catalog.btrim(p_slug))
    AND s.kiosk_enabled = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) TO om_portal, om_app;
```
- **Composite Indexes (`< 15 ms` Target):**
  - `idx_kiosk_dropoffs_shop_status_created ON public.kiosk_dropoffs (shop_id, status, created_at DESC)`
  - `idx_loaner_vehicles_shop_status ON public.loaner_vehicles (shop_id, status, unit_number ASC)`
  - `idx_loaner_agreements_shop_status_out ON public.loaner_agreements (shop_id, status, checked_out_at DESC)`
  - `idx_shuttle_requests_shop_status_window ON public.shuttle_requests (shop_id, status, scheduled_window_start ASC)`
- **Penetration Test Coverage Required in Stage 2/3:**
  - Direct `om_portal` `SELECT` / `INSERT` / `UPDATE` / `DELETE` against `kiosk_dropoffs`, `loaner_vehicles`, `loaner_agreements`, and `shuttle_requests` MUST fail with SQLSTATE `42501` (`permission denied`).
  - Cross-shop `om_app` queries (Shop B reading/updating Shop A's kiosk dropoffs, loaners, agreements, or shuttle requests) MUST return 0 rows / fail RLS `WITH CHECK` (`42501`).

### 2.3 `BigInt` Discipline, Zero `seedTwoShops()` Diffs & `DEBRAND_CLEAN`

1. **`BigInt` Integer Cents:**
   - All monetary columns (`daily_rate_cents`, `late_fee_per_day_cents`, `excess_mile_rate_cents`, `fuel_refill_full_tank_cents`, `daily_fee_cents`, `late_fee_cents`, `excess_mile_fee_cents`, `fuel_fee_cents`, `damage_fee_cents`, `waived_cents`, `total_charge_cents`) MUST be `BIGINT` in Postgres and `bigint('...', { mode: 'bigint' })` in `packages/db/src/schema.ts`.
   - All return-charge math MUST run through `@openmechanic/finance` using `BigInt` + `mulDivHalfUp()` (`packages/finance/src/rounding.ts:17–34`) and convert via `toSafeNumber()` only at JSON serialization.
2. **Zero `seedTwoShops()` Modifications:**
   - `seedTwoShops()` (`packages/db/src/seed.ts:52–668`) MUST have **0 diff lines**.
   - Add an idempotent `seedV122KioskLoanersShuttleDemo(pool, seed)` helper invoked after `seedTwoShops()` to populate Shop A demo fixtures:
     - `2` `kiosk_dropoffs` rows (`WAITING_KEYS` and `CHECKED_IN` with `KEY-2026-0001` / `KEY-2026-0002`, sanitized `signature_svg`).
     - `3` `loaner_vehicles` rows (`LNR-01` `AVAILABLE` with valid insurance/registration, `LNR-02` `CHECKED_OUT` linked to an `OPEN` `loaner_agreements` row, `LNR-03` `AVAILABLE` or `MAINTENANCE` with `EXPIRING_30D` registration alert).
     - `3` `shuttle_requests` rows (`REQUESTED`, `ASSIGNED` to `advisorA`/`techA`, `EN_ROUTE`).
3. **`DEBRAND_CLEAN` & Accessibility:**
   - Zero banned legacy brand strings across all V1.22 migrations, contracts, finance helpers, API routes, web pages (`/kiosk/[slug]`, `/counter/kiosk`, `/counter/loaners`, `/counter/shuttle`), tests, and docs.
   - All new UI surfaces MUST support Light (`Daylight`) and Dark (`Under-Lift`) themes, `1440px`, `720px`, and `344px` viewports with `0px` horizontal overflow, `44px+` touch targets (`size="touch"`), and `0` `axe-core` violations.
