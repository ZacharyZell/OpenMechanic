# OpenMechanic V1.20 Research: Commercial Fleet Portal, PM Schedules, DOT Compliance & Consolidated Billing

**Owner:** `v120-researcher`  
**Target Artifact:** `docs/research/17-commercial-fleet-portal-and-pm.md`  
**Audience:** `@v120-architect`, `@critic-gate`, `@coordinator`, and V1.20 Engineering Swarm  
**Scope:** Verified codebase audit and technical specification across three pillars:
1. **Commercial Automotive Fleet Workflows:** Local contractor, delivery, and municipal fleet accounts; PO # enforcement and per-RO auto-approval spending ceilings; PM-A / PM-B / PM-C dual mileage + calendar triggers (`500 mi` / `14 day` Due Soon window); FMCSA/DOT annual inspection (`49 CFR § 396.17`) 365-day expiry tracking & 14-month audit retention (`§ 396.21`); consolidated monthly Net-30 statements with FIFO batch AR aging; and printable compliance & statement packets.
2. **`/fleet/[token]` Portal Security & Zero-Leakage Model:** 256-bit random URL-safe token -> SHA-256 `BYTEA` stored in `fleet_portal_tokens`, audited `SECURITY DEFINER` `resolve_fleet_portal_token(bytea)` (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`), strict cross-customer & cross-shop isolation, and explicit DTO projection banning `unit_cost_cents`, `core_cost_cents`, `gp_percent`, `vendor_id`, and `tech_note`.
3. **Exact Anti-Regression Guardrails:** `DEBRAND_CLEAN`, `BigInt` integer cents, zero edits to `seedTwoShops()`, and preservation of existing `idempotency_keys.scope` CHECK constraints and RLS invariants.

---

## Executive Summary & Verified Codebase Baseline

| Pillar / Subsystem | Verified Baseline in Repo | Critical V1.20 Gaps & Design Targets |
| :--- | :--- | :--- |
| **1. Fleet Customer Schema & Seed** | `packages/db/migrations/0001_initial_schema.sql:218–238, 337` defines `customers.customer_type IN ('RETAIL','FLEET')`, `fleet_credit_limit_cents BIGINT`, `payment_terms_days IN (0,15,30)`, and `repair_orders.fleet_po_number TEXT`. `packages/db/migrations/0009_setup_specs_and_fleet_ar.sql:242–254` adds `is_fleet BOOLEAN`, `net_terms_days INTEGER DEFAULT 30`, `credit_limit_cents BIGINT`, `billing_email TEXT`, and `account_code TEXT`. `packages/db/src/schema.ts:219–252` maps all columns with `bigint(..., { mode: 'bigint' })`. `packages/db/src/seed.ts:794–946` seeds *North Bay Fleet & Contracting* (`Travis Holden`, `NBF-001`, Net 30, `$15,000` credit limit, `2022 Chevrolet Silverado 2500HD`, RO `#1101`, PO `NBF-PO-2026-041`, Open Invoice `#1001` for `$1,002.15`) inside `seedGenuineMotorsDemoExtras()`. | `customers` lacks `require_po_number`, `auto_approve_ceiling_cents`, `statement_day_of_month`, and `fleet_billing_contact`; `vehicles` lacks `unit_number` (fleet asset ID), `dot_applicable`, `dot_last_inspected_at`, `dot_expires_at`, and `avg_daily_miles`; `apps/api/src/routes/intake.ts:117–144` does not persist V1.8 fleet fields (`is_fleet`, `net_terms_days`, `credit_limit_cents`, `billing_email`, `account_code`); `apps/api/src/routes/repair-orders.ts:46–60` (`UpdateRoBodySchema`) does not expose `fleet_po_number` for post-intake edits. |
| **2. Consolidated AR Statements & FIFO Batch Payments** | `apps/api/src/routes/crm.ts:686–879` (`GET /v1/customers/:id/statement`) computes 5 BigInt AR aging buckets (`current_cents`, `days_1_30_cents`, `days_31_60_cents`, `days_61_90_cents`, `days_90_plus_cents`), open invoices in FIFO order (`COALESCE(i.ar_due_date, i.finalized_at) ASC, i.finalized_at ASC, i.invoice_number ASC`), available credit, and recent payments. `crm.ts:881–1144` (`POST /v1/customers/:id/batch-payment`) uses `pg_advisory_xact_lock`, `BATCH_PAYMENT` idempotency, `FOR UPDATE OF i`, `FLEET_ON_ACCOUNT` -> `FLEET_AR`, `calculateInvoiceBalance()`, and transitions `INVOICED -> CLOSED`. `apps/web/src/app/(counter)/counter/customers/[id]/statement/page.tsx` renders the internal statement & print view. | `apps/api/src/routes/invoices-exports.ts:258–262` computes `ar_due_date` from `payment_terms_days` only (`Number(custRes.rows[0]?.payment_terms_days ?? 0)`), ignoring `net_terms_days` when `is_fleet = true`; `crm.ts` statement only returns `OPEN`/`PARTIALLY_PAID` invoices and has no monthly period (`YYYY-MM`) consolidated billing filter or external fleet manager portal endpoint. |
| **3. Portal Token Security & Zero-Leakage DTO** | `packages/db/migrations/0002_rls_and_triggers.sql:50–52, 272–295` configures `om_portal` (`NOBYPASSRLS`, zero direct table grants) and `resolve_approval_token(bytea)` (`SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`). `apps/api/src/routes/portal.ts:50–62` hashes raw tokens via SHA-256 on `ctx.portalPool`, then runs `runTenantTx(ctx, resolved.shop_id, 'portal_guest', ...)`. `packages/contracts/src/entities.ts:1083–1208` (`toPortalApprovalDTO`) strips `unit_cost_cents`, `core_cost_cents`, `gp_percent`, `vendor_id`, `flagged_hours`, `encrypted_secrets`, and `tech_note`. | No `fleet_portal_tokens` table, no `resolve_fleet_portal_token(bytea)` RPC, no `/fleet/[token]` Next.js route (`apps/web/src/app/(portal)/`), and no `toFleetPortalDTO` / fleet manager multi-vehicle dashboard, RO PO approval, PM schedule tracker, DOT expiry roster, or printable fleet compliance summary. |
| **4. PM Schedules & DOT 49 CFR 396.17** | `packages/db/migrations/0012_automotive_data_hub.sql:89–109` defines `vehicle_maintenance_schedules` (global + shop-level YMM/engine intervals by `interval_miles` / `interval_months`). `packages/db/migrations/0005_retention_booking_and_backups.sql:76–106` defines `retention_followups` (`OIL_SERVICE_DUE`, `ANNUAL_INSPECTION`). | Neither table tracks commercial fleet **PM-A / PM-B / PM-C** tiers per fleet vehicle (`last_completed_odometer`, `last_completed_at`, `500 mi` / `14 day` Due Soon window, `OVERDUE` / `DUE_SOON` / `OK`), nor FMCSA **49 CFR § 396.17** 365-day annual inspection certificates, decal numbers, qualified inspector metadata, and 14-month audit retention (`§ 396.21`). |

---

## 1. Commercial Automotive Fleet-Customer Workflows

### 1.1 Commercial Fleet Segments & Account Profile Rules

Independent automotive and light/medium-duty repair shops serve three primary commercial fleet segments with distinct billing, authorization, and compliance workflows:

| Fleet Segment | Typical Vehicles | Operational Needs & Controls |
| :--- | :--- | :--- |
| **Local Trade Contractors** (HVAC, Plumbing, Electrical, General Contracting — e.g., *North Bay Fleet & Contracting*) | Class 2b–5 pickups & utility vans (Silverado 2500HD/3500HD, Ford F-250/F-350, Transit, Sprinter) | Contract hourly labor rate (`vehicles.override_labor_rate_cents` or fleet `labor_matrices`), Net-30 consolidated billing, per-RO pre-approved ceiling (e.g., `$500.00`) so drivers do not stall in bays, mandatory PO # on ROs above ceiling or on all ROs. |
| **Last-Mile Delivery & Courier Fleets** | Cargo vans, step vans, 16–26 ft box trucks | High-mileage PM-A/PM-B cadence (`5,000–7,500 mi` intervals), rapid turnaround, centralized dispatcher portal (`/fleet/[token]`) to authorize repairs and track unit downtime across 10–50+ VINs. |
| **Municipal, Utility & Public Works Fleets** | Service trucks, light-duty sedans, GVWR > 10,001 lb work trucks | Strict `tax_exempt` / `tax_exempt_cert_no` handling, mandatory PO # before work begins (`require_po_number = true`), itemized monthly Net-30/45 statements, and auditable FMCSA/DOT annual inspection logs. |

**Recommended Fleet Account Extensions (`customers`):**
- Preserve existing `customer_type`, `is_fleet`, `net_terms_days` (default `30`), `credit_limit_cents` (nullable `BIGINT`, fallback to `fleet_credit_limit_cents`), `billing_email`, and `account_code` (`packages/db/migrations/0009_setup_specs_and_fleet_ar.sql:242–247`).
- Add fleet governance columns:
  - `require_po_number BOOLEAN NOT NULL DEFAULT false` — When `true`, ROs for this customer require a non-empty `fleet_po_number` before transitioning into `IN_BAY` or finalizing an invoice (`422 FLEET_PO_REQUIRED`), unless explicitly overridden/recorded via `FLEET_PO` authorization.
  - `auto_approve_ceiling_cents BIGINT NOT NULL DEFAULT 0 CHECK (auto_approve_ceiling_cents >= 0)` — Per-RO pre-authorized spending ceiling (e.g., `50000` = `$500.00`). Separate from `credit_limit_cents` (total open AR exposure across all fleet vehicles).
  - `fleet_manager_name TEXT`, `fleet_manager_phone TEXT` — Primary dispatcher/fleet manager contact distinct from AP `billing_email`.
  - `statement_cycle_day SMALLINT NOT NULL DEFAULT 1 CHECK (statement_cycle_day BETWEEN 1 AND 28)` — Anchor day for consolidated monthly statements.
- **Invoice AR Due Date Fix:** `apps/api/src/routes/invoices-exports.ts:258–262` must resolve effective terms as:
  `const effectiveTermsDays = customer.is_fleet || customer.customer_type === 'FLEET' ? Number(customer.net_terms_days || customer.payment_terms_days || 30) : Number(customer.payment_terms_days ?? 0);`
  so Net-30 fleet accounts whose `net_terms_days = 30` (from `0009`) always receive an accurate `ar_due_date` at finalization.

**Recommended Vehicle Fleet Extensions (`vehicles`):**
- `unit_number TEXT` — Fleet-assigned asset tag (e.g., `"TRUCK-12"`, `"VAN-04"`), indexed `(shop_id, customer_id, unit_number)` for fast dispatcher lookup alongside `vin` and `license_plate`.
- `dot_applicable BOOLEAN NOT NULL DEFAULT false` — Marks CMVs subject to 49 CFR § 396.17 (auto-suggested when `gvwr` indicates >= 10,001 lbs, manually toggleable).

---

### 1.2 PO # Requirements & Per-RO Auto-Approval Spending Ceilings

Commercial fleets use two complementary authorization controls to minimize bay idle time while protecting budget governance:

1. **Per-RO Pre-Approved Ceiling (`customers.auto_approve_ceiling_cents`):**
   - **Rule:** When an active RO estimate's `grand_total_cents <= customer.auto_approve_ceiling_cents` (and `auto_approve_ceiling_cents > 0n`), AND if `require_po_number = true` then `ro.fleet_po_number` is present (or supplied at intake/blanket PO), the advisor or fleet intake workflow can record a pre-authorized `FLEET_PO` authorization event (`channel = 'FLEET_PO'`, `authorizer_name = 'Pre-Approved Fleet Ceiling'`, `authorized_total_cents = min(estimate_total, auto_approve_ceiling_cents)` or exact estimate total) without waiting for a callback.
   - **Overage / Supplement Escalation:** As soon as added jobs or a supplement push `grand_total_cents > auto_approve_ceiling_cents`, **two gates enforce safety**:
     1. Existing state statutory BAR/NY/FL ceiling check (`repair-orders.ts:836–843`, `invoices-exports.ts:205–212`) blocks `IN_BAY` / `INVOICED` with `422 BAR_CEILING_EXCEEDED`.
     2. Fleet Portal (`/fleet/[token]`) highlights the RO as **`AWAITING FLEET APPROVAL`** with the delta over the pre-approved ceiling, allowing the fleet manager to enter/confirm `fleet_po_number` and click **Approve RO & Issue PO** (writing an immutable `authorization_events` row with `channel = 'PORTAL_ESIGN'` or `'FLEET_PO'` and advancing the RO to `IN_BAY` or `WAITING_PARTS`).
2. **Aggregate Credit Limit Guard (`credit_limit_cents`):**
   - At RO creation or invoice finalization on `FLEET_ON_ACCOUNT`, compute `projected_ar_cents = open_ar_cents + estimate_or_invoice_cents` using `BigInt`.
   - When `credit_limit_cents > 0n` and `projected_ar_cents > credit_limit_cents`, surface a **Credit Limit Warning** on Counter RO & Fleet Portal (`credit_utilization_pct >= 100%`) and optionally block on-account release without manager override or immediate card/ACH payment.

---

### 1.3 PM-A / PM-B / PM-C Dual Mileage + Calendar Triggers (`500 mi` / `14 day` Due Soon Window)

Commercial fleets standardize recurring maintenance into three cumulative tiers so every truck stays on a predictable shop cadence:

| Tier | Standard Scope | Default Mileage Interval | Default Calendar Interval | Examples of Linked Canned Jobs |
| :--- | :--- | :--- | :--- | :--- |
| **PM-A** | **Minor / Lube-Oil-Filter & Safety Walkaround** | `5,000 mi` (gas) / `7,500 mi` (diesel/full-syn) | `6 months` (`180 days`) | Engine oil & filter, fluid top-off, tire pressure & tread check, lights/wipers/horn, brake lining visual. |
| **PM-B** | **Intermediate / Chassis, Filters & Pull-Wheel Brake Check** | `15,000 mi` | `12 months` (`365 days`) | Includes PM-A + tire rotation, engine air/cabin/fuel filters, chassis lubrication, wheel-off brake & suspension inspection, battery CCA test. |
| **PM-C** | **Major / Driveline Fluids & Overhaul Interval** | `30,000 mi` (or `60,000 mi` heavy duty) | `24 months` (`730 days`) | Includes PM-B + transmission fluid/filter, differential & transfer case service, coolant & brake fluid exchange, belts/hoses, DPF/DEF or spark plugs. |

**Data Model (`fleet_pm_schedules`):**
Each active fleet vehicle has up to 3 tier rows (`UNIQUE (shop_id, vehicle_id, pm_tier)` where `pm_tier IN ('PM_A', 'PM_B', 'PM_C')`):
- `interval_miles INTEGER` (nullable if time-only, e.g. `5000`)
- `interval_days INTEGER` (nullable if mileage-only, e.g. `180`, `365`, `730`) — storing integer `interval_days` avoids month-length ambiguity in SQL/TS date math (with UI presets `6 mo = 180d`, `12 mo = 365d`, `24 mo = 730d`).
- `due_soon_miles INTEGER NOT NULL DEFAULT 500 CHECK (due_soon_miles >= 0)`
- `due_soon_days INTEGER NOT NULL DEFAULT 14 CHECK (due_soon_days >= 0)`
- `last_completed_at DATE` (or `TIMESTAMPTZ`), `last_completed_odometer INTEGER`, `last_ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL`
- `canned_job_id UUID REFERENCES canned_jobs(id) ON DELETE SET NULL` — enables 1-click "Create PM RO" from Counter or "Request PM Appointment" from `/fleet/[token]`.
- `is_active BOOLEAN NOT NULL DEFAULT true`

**Deterministic Dual-Trigger Evaluation Algorithm (Whichever Comes First):**

Let `currentOdometer = vehicle.odometer_last` (integer) and `todayUtc = UTC date (YYYY-MM-DD)`:
1. If `last_completed_odometer != null` and `interval_miles != null`:
   - `next_due_miles = last_completed_odometer + interval_miles`
   - `miles_remaining = currentOdometer != null ? next_due_miles - currentOdometer : null`
2. If `last_completed_at != null` and `interval_days != null`:
   - `next_due_date = addUtcDays(last_completed_at, interval_days)`
   - `days_remaining = diffUtcDays(next_due_date, todayUtc)`
3. **Worst-of Status Resolution (`OVERDUE` > `DUE_SOON` > `OK` > `NEEDS_BASELINE`):**
   - If `(miles_remaining !== null && miles_remaining <= 0)` OR `(days_remaining !== null && days_remaining <= 0)` -> **`OVERDUE`**
   - Else if `(miles_remaining !== null && miles_remaining <= due_soon_miles /* 500 */)` OR `(days_remaining !== null && days_remaining <= due_soon_days /* 14 */)` -> **`DUE_SOON`**
   - Else if `(miles_remaining !== null || days_remaining !== null)` -> **`OK`**
   - Else -> **`NEEDS_BASELINE`** (no prior completion recorded yet).
4. **Automatic Completion Advance:** When an RO moves to `INVOICED` or `CLOSED` (with `odometer_out ?? odometer_in` recorded), any active `fleet_pm_schedules` row whose `canned_job_id` matches an `AUTHORIZED` job on that RO (or is explicitly marked in RO/PM log) updates `last_completed_at`, `last_completed_odometer`, and `last_ro_id` inside the same tenant transaction, plus appends a `fleet_pm_service_logs` audit entry.

---

### 1.4 FMCSA / DOT Annual Inspection (`49 CFR § 396.17`) 365-Day Expiry Tracking

Commercial Motor Vehicles (CMVs) operated by contractor, delivery, and municipal fleets (typically GVWR/GCWR >= 10,001 lbs, e.g., Class 3+ trucks, box trucks, and truck-trailer combinations) are governed by **49 CFR § 396.17 (Periodic Inspection)** and **Appendix A to Part 396**:

- **365-Day Validity Clock (`§ 396.17`):**
  - Every regulated CMV must pass a periodic (annual) inspection at least once every **12 months (365 days)**.
  - Formula: `expires_at = inspected_at + 365 days` (stored explicitly as `DATE` alongside `inspected_at DATE` so exact anniversary/365-day rule is unambiguous).
  - Proof of inspection (completed report or FMCSA decal/sticker) must be carried on or in the vehicle.
- **14-Month Record Retention (`§ 396.21`):**
  - Motor carriers must retain the original or a copy of each periodic inspection report for **14 months** from the date of inspection so FMCSA safety auditors can verify continuous compliance without lapses.
  - Therefore, `dot_inspections` MUST be **append-only / non-destructive** (`REVOKE DELETE ON public.dot_inspections FROM om_app` — or soft-void/supersede only, never hard-deleted), preserving full historical certificates beyond the 14-month statutory window!
- **Status Classification & Alert Windows:**
  - `days_until_expiry = diffUtcDays(expires_at, todayUtc)`
  - **`EXPIRED`**: `days_until_expiry <= 0` (vehicle is out of DOT compliance — critical red badge in Counter & `/fleet/[token]`).
  - **`EXPIRING_SOON`**: `1 <= days_until_expiry <= 30` (or configurable `14` / `30` days warning badge so fleet dispatchers schedule before expiry).
  - **`CURRENT`**: `days_until_expiry > 30`.
  - **`OUT_OF_SERVICE`**: latest inspection has `result = 'FAIL_OOS'` (defects found under Appendix A not yet repaired & re-inspected).
- **Tracked Attributes (`dot_inspections`):**
  - `id`, `shop_id`, `vehicle_id`, `ro_id` (optional link to OpenMechanic RO), `inspected_at DATE NOT NULL`, `expires_at DATE NOT NULL` (default `inspected_at + 365`), `result TEXT CHECK (result IN ('PASS', 'PASS_REPAIRED', 'FAIL_OOS'))`, `decal_number TEXT`, `inspector_name TEXT NOT NULL`, `inspector_qualification_ref TEXT` (`§ 396.19` qualification basis/state cert #), `odometer_at_inspection INTEGER`, `notes TEXT`, `created_by_user_id`, `created_at`.

---

### 1.5 Consolidated Monthly Net-30 Statements & FIFO Batch AR Aging

Building directly on `GET /v1/customers/:id/statement` (`apps/api/src/routes/crm.ts:686–879`) and `POST /v1/customers/:id/batch-payment` (`crm.ts:881–1144`):

1. **Monthly Consolidated Statement Period (`?month=YYYY-MM` optional query param):**
   - **Open AR & Aging View (Default):** Returns all `OPEN` and `PARTIALLY_PAID` invoices (`balance_due_cents > 0`) sorted strictly in **FIFO order**: `COALESCE(i.ar_due_date, i.finalized_at) ASC, i.finalized_at ASC, i.invoice_number ASC`.
   - **Monthly Statement Period (`YYYY-MM`):** Adds period activity summary (`period_start`, `period_end`, `opening_balance_cents`, `period_invoiced_cents`, `period_payments_cents`, `closing_balance_cents`) and includes all invoices finalized within the month (including those already `PAID` during the month) plus vehicle `unit_number`, `vin`, `license_plate`, `ro_number`, and `fleet_po_number` for fleet AP reconciliation.
   - **5-Bucket AR Aging (Integer `BigInt` Cents):**
     - `daysPastDue = floor((asOfMs - dueAnchorMs) / 86_400_000)` where `dueAnchorMs = Date.parse(ar_due_date ?? finalized_at)`:
     - `<= 0` -> `current_cents`
     - `1..30` -> `days_1_30_cents`
     - `31..60` -> `days_31_60_cents`
     - `61..90` -> `days_61_90_cents`
     - `> 90` -> `days_90_plus_cents`
2. **FIFO Batch Payment Allocation (`POST /v1/customers/:id/batch-payment`):**
   - Already implemented in `crm.ts:881–1144` with `pg_advisory_xact_lock`, `idempotency_keys.scope = 'BATCH_PAYMENT'`, `FOR UPDATE OF i`, `FLEET_ON_ACCOUNT` / `FLEET_AR`, `calculateInvoiceBalance()`, and `INVOICED -> CLOSED` RO transitions.
   - **V1.20 Enhancement:** Allow Fleet Portal `/fleet/[token]` to display the live consolidated statement, aging buckets, credit limit utilization bar, and recent batch payments (read-only by default, or Stripe BYO portal payment if shop has Stripe configured & `can_view_ar = true`), and expose CSV / Print-ready statement export.

---

### 1.6 Printable Compliance Summaries & Monthly Statements

Both Counter (`/counter/customers/[id]/statement` & Fleet Tab) and Fleet Portal (`/fleet/[token]`) must provide `@media print` clean printable summaries (`data-testid` anchored, crisp tabular alignment, `0px` clipped columns, `break-inside: avoid` on unit cards/invoice tables):

1. **Printable Fleet Compliance Packet:**
   - **Header:** Shop Name, State Reg # (`state_reg_label` + `state_reg_number`), Phone, Address, Shop Logo (`logo_url`), Fleet Account Name (`company_name`), Account Code (`account_code`), Generated Timestamp.
   - **Summary KPI Strip:** Total Fleet Units, PM Compliance % (`OK` vs `DUE_SOON` vs `OVERDUE`), DOT Compliant vs `EXPIRING_SOON` vs `EXPIRED`.
   - **Unit-by-Unit Compliance Table:** Unit #, Year/Make/Model, VIN (full 17-char), Plate, Current Odometer, PM-A Status (Next Due Mi / Date), PM-B Status, PM-C Status, DOT `49 CFR § 396.17` Last Inspected Date, DOT Expiry Date (365-day), Decal #, Inspector Name.
   - **DOT Audit History Appendix (14-Month Trail):** Chronological log of completed DOT inspections per unit (`inspected_at`, `expires_at`, `result`, `decal_number`, `inspector_name`, `ro_number`) satisfying `49 CFR § 396.21` auditor inspection.
2. **Printable Monthly Consolidated Statement & Remittance Stub:**
   - Shop Remit-To details, Account Code, Net Terms (`Net 30`), Credit Limit, Available Credit, 5-Bucket Aging Table, FIFO Invoice Schedule (`Invoice #`, `Date`, `Due Date`, `RO #`, `PO #`, `Unit / Vehicle`, `Total`, `Paid`, `Balance Due`), Recent Payments, and tear-off Check/ACH Remittance Stub.

---

## 2. Security Model for `/fleet/[token]`

The `/fleet/[token]` portal exposes multi-vehicle fleet data, open AR statements, and RO authorization capabilities to an unauthenticated fleet manager holding a bearer capability link — matching OpenMechanic's existing `/approve/[token]` zero-trust `om_portal` architecture.

### 2.1 Token Generation, Hashing & `fleet_portal_tokens` Schema

- **Cryptographic Token Entropy:** Generate 256 bits (`32` bytes) via Node `crypto.randomBytes(32).toString('base64url')` (43 URL-safe characters `[A-Za-z0-9_-]`, zero modulo bias).
- **Zero Plaintext Storage:** Return the raw token **only once** upon creation (for SMS/Email/Copy-Link sharing). Persist **only** `token_hash = sha256(rawToken)` as `BYTEA` (32 bytes, `UNIQUE NOT NULL`) in `public.fleet_portal_tokens`:
  ```sql
  CREATE TABLE public.fleet_portal_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
    shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
    customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
    label TEXT NOT NULL DEFAULT 'Fleet Manager Portal',
    recipient_email TEXT,
    can_approve_ros BOOLEAN NOT NULL DEFAULT true,
    can_view_ar BOOLEAN NOT NULL DEFAULT true,
    can_request_service BOOLEAN NOT NULL DEFAULT true,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    last_viewed_at TIMESTAMPTZ,
    created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  ```
- **RLS on `fleet_portal_tokens`:**
  - `ALTER TABLE public.fleet_portal_tokens ENABLE ROW LEVEL SECURITY;`
  - `ALTER TABLE public.fleet_portal_tokens FORCE ROW LEVEL SECURITY;`
  - `CREATE POLICY tenant_isolation ON public.fleet_portal_tokens FOR ALL TO om_app USING (...) WITH CHECK (...);`
  - `REVOKE ALL ON public.fleet_portal_tokens FROM PUBLIC, om_portal;`

### 2.2 Audited `SECURITY DEFINER` RPC: `resolve_fleet_portal_token(bytea)`

Exact structural parity with `public.resolve_approval_token(bytea)` (`packages/db/migrations/0002_rls_and_triggers.sql:272–295`):

```sql
CREATE OR REPLACE FUNCTION public.resolve_fleet_portal_token(p_token_hash BYTEA)
RETURNS TABLE (
  token_id UUID,
  shop_id UUID,
  customer_id UUID,
  can_approve_ros BOOLEAN,
  can_view_ar BOOLEAN,
  can_request_service BOOLEAN,
  expires_at TIMESTAMPTZ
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
    fpt.can_approve_ros,
    fpt.can_view_ar,
    fpt.can_request_service,
    fpt.expires_at
  FROM public.fleet_portal_tokens fpt
  JOIN public.customers c ON c.id = fpt.customer_id
  WHERE fpt.token_hash = p_token_hash
    AND fpt.revoked_at IS NULL
    AND fpt.expires_at > pg_catalog.now()
    AND c.shop_id = fpt.shop_id
    AND (c.is_fleet = true OR c.customer_type = 'FLEET')
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_fleet_portal_token(BYTEA) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_fleet_portal_token(BYTEA) TO om_portal, om_app;
```

**Security Properties:**
1. **`om_portal` Least-Privilege Isolation:** `ctx.portalPool` connects as `om_portal`, which has `NOBYPASSRLS` and **zero direct table `SELECT`/`INSERT`/`UPDATE`/`DELETE` privileges**. It can *only* call `resolve_fleet_portal_token($1)` with the SHA-256 digest of the incoming token.
2. **Search-Path Hardening:** `SET search_path = pg_catalog, public` prevents object-shadowing attacks inside `SECURITY DEFINER`.
3. **Revocation & Fleet-Status Enforcement:** Revoking a token (`revoked_at = now()`) or demoting a customer out of fleet status immediately invalidates the link (`404 FLEET_PORTAL_TOKEN_INVALID`).

### 2.3 Cross-Customer & Cross-Shop Isolation Within `runTenantTx`

Once `ctx.portalPool` resolves `(token_id, shop_id, customer_id)`, the API opens a tenant-scoped transaction `runTenantTx(ctx, resolved.shop_id, 'fleet_portal_guest', async (client) => ...)` (`app.current_shop_id` enforced by `FORCE ROW LEVEL SECURITY`):
- **Cross-Shop Isolation:** Postgres RLS guarantees zero rows from any other `shop_id` can ever be read or written.
- **Cross-Customer Isolation (Application Defense-in-Depth):** Because RLS isolates by `shop_id` (not `customer_id`), **every query** in `/v1/fleet-portal/:token*` routes MUST include an explicit predicate binding to `resolved.customer_id`:
  - `WHERE c.id = $1` (`customers`)
  - `WHERE v.customer_id = $1` (`vehicles`, `fleet_pm_schedules`, `dot_inspections`)
  - `WHERE ro.customer_id = $1` (`repair_orders`, `ro_revisions`, `jobs`, `line_items`, `inspections`)
  - `JOIN repair_orders ro ON ro.id = i.ro_id WHERE ro.customer_id = $1` (`invoices`, `payments`)
- **Action Scoping & Idempotency:**
  - `POST /v1/fleet-portal/:token/repair-orders/:roId/authorize`: verifies `ro.customer_id = resolved.customer_id` AND `resolved.can_approve_ros === true`, requires `fleet_po_number` if `customer.require_po_number === true`, validates `ro_revision_id` belongs to `ro.id`, records `authorization_events` (`channel = 'PORTAL_ESIGN'` or `'FLEET_PO'`), and uses `idempotency_keys` (`scope = 'PORTAL_AUTH'` or `'FLEET_PORTAL_AUTH'`).
  - `GET /v1/fleet-portal/:token/repair-orders/:roId`: verifies `ro.customer_id = resolved.customer_id` before delegating to `toPortalApprovalDTO()`.
  - **DVI Media Blob Access:** If `/fleet/[token]` displays inspection photos for an active fleet RO, `/v1/media/:id/blob` (`apps/api/src/routes/dvi-media.ts:1181–1241`) or a dedicated `/v1/fleet-portal/:token/media/:mediaId/blob` route must resolve `fleet_portal_tokens` and verify `ins.ro_id -> ro.customer_id = resolved.customer_id AND im.needs_advisor_review = false` before streaming the object.

### 2.4 Strict Zero-Leakage DTO Projection (`toFleetPortalDTO`)

Matching `toPortalApprovalDTO()` (`packages/contracts/src/entities.ts:1083–1208`), all `/v1/fleet-portal/:token*` responses MUST pass through explicit Zod-validated projection functions (`FleetPortalOverviewDTOSchema`, `FleetPortalRoDetailDTOSchema`, `FleetPortalStatementDTOSchema`) that whitelist safe fields and **never** spread raw DB rows.

| Forbidden Field / Category | Origin Tables | Enforcement Rule |
| :--- | :--- | :--- |
| **`unit_cost_cents`, `core_cost_cents`** | `line_items`, `canned_job_lines`, `inventory_items` | Never selected in portal SQL queries and stripped by `toFleetPortalRoDetailDTO` / `toPortalApprovalDTO`. |
| **`gp_percent`, `realized_gp_bps`, `margin_cents`, `markup_bps`** | Computed pricing / `parts_matrices` / `payroll_period_lines` | Never computed or returned in any `/v1/fleet-portal/*` response. |
| **`vendor_id`, `vendor_name`, `purchase_orders`, `po_lines`** | `line_items.vendor_id`, `vendors`, `purchase_orders` | Never selected or exposed to fleet portal guests. |
| **`tech_note`** | `inspection_items.tech_note` | Strictly omitted (`inspection_items.advisor_note` and `measurement_text` only; internal tech notes stay counter/bay-only). |
| **`flagged_hours`, tech pay rates, `encrypted_provider_secrets_jsonb`** | `line_items.flagged_hours`, `users`, `shops`, `shop_integrations` | Strictly omitted; only customer-facing `billed_hours`, `unit_price_cents`, `line_subtotal_cents`, and public shop disclosures are returned. |
| **Token hashes & other customers' PII** | `fleet_portal_tokens.token_hash`, `customers`, `invoices` | Never returned; `token_hash` never leaves DB queries. |

---

## 3. Exact Anti-Regression Rules & Migration Invariants

1. **`DEBRAND_CLEAN` (Zero Legacy Demo Strings):**
   - All V1.20 SQL migrations, Drizzle schemas, Zod contracts, API routes, web UI components, E2E/API tests, and docs MUST achieve **0 matches** against banned legacy demo brand strings.
   - Use only canonical OpenMechanic entities: **Genuine Motors** (Shop A, Novato CA), **Hudson Valley Motors** (Shop B, White Plains NY), and **North Bay Fleet & Contracting** (`Travis Holden`, `NBF-001`).

2. **`BigInt` Integer Cents Discipline:**
   - All financial columns in Postgres MUST be `BIGINT` (`bigint('...', { mode: 'bigint' })` in `packages/db/src/schema.ts`).
   - All backend financial math — `auto_approve_ceiling_cents`, `credit_limit_cents`, `available_credit_cents`, `open_ar_cents`, 5 AR aging buckets, monthly statement opening/closing balances, and FIFO batch allocations — MUST use `BigInt` (`toBigInt`, `mulDivHalfUp`, `calculateInvoiceBalance` from `@openmechanic/finance`). Never perform floating-point dollar math (`parseFloat(...) * 100` in server routes or finance packages). Convert to JSON-safe integer numbers via `toSafeNumber()` only at the response serialization boundary.

3. **Zero Modifications to `seedTwoShops()`:**
   - `seedTwoShops()` in `packages/db/src/seed.ts:52–668` MUST remain **100% untouched**.
   - `tests/rls/rls-penetration.test.ts:76–88` asserts Shop A has **exactly `1` customer** (`Elena Vance`), `100` ROs, and `210` line items immediately after `seedTwoShops()`.
   - Any V1.20 demo fleet portal token, PM-A/PM-B/PM-C schedule baselines, and DOT `49 CFR § 396.17` inspection records for *North Bay Fleet & Contracting* (`Travis Holden`, `2022 Chevrolet Silverado 2500HD`, `1GC4YNEY9NF128490`) MUST be added **strictly** inside `seedGenuineMotorsDemoExtras()` (`packages/db/src/seed.ts:674+`) or an idempotent V1.20 demo helper called after `seedTwoShops()`.

4. **Preserve `idempotency_keys.scope` CHECK Constraint:**
   - `packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql:106–119` defines the current 10-value `idempotency_keys_scope_check`:
     `('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH', 'BATCH_PAYMENT', 'CAMPAIGN_SEND', 'PROMO_REDEEM', 'WHOLESALER_CART_IMPORT', 'QBO_SYNC', 'TERMINAL_COLLECT')`.
   - Note that `0009` only had 5 values; any V1.20 migration adding new idempotency scopes (e.g., `'FLEET_PORTAL_AUTH'` or `'FLEET_PORTAL_BOOK'`) MUST preserve **all 10 existing values** when dropping and recreating `idempotency_keys_scope_check`.

5. **Strict RLS + Least-Privilege Grants on All New Tables:**
   - Every new table (`fleet_portal_tokens`, `fleet_pm_schedules`, `fleet_pm_service_logs`, `dot_inspections`) MUST have:
     - `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`
     - Symmetric `tenant_isolation` policy for `om_app` (`USING` & `WITH CHECK` comparing `shop_id` to `NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid`)
     - `REVOKE ALL ON <table> FROM PUBLIC, om_portal`
     - Append-only protection on `dot_inspections` and `fleet_pm_service_logs` (`REVOKE DELETE ON ... FROM om_app`) to guarantee FMCSA `49 CFR § 396.21` 14-month audit integrity.
   - Composite indexes starting with `(shop_id, ...)` to keep all fleet roster, PM due calculation, statement, and portal queries `< 15 ms` (`EXPLAIN ANALYZE` verified).
