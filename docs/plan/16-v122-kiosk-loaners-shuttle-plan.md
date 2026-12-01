# OpenMechanic V1.22 Architecture & Implementation Plan: After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch (`v0.22.0` / `Z67`)

> **Owner:** V1.22 Architect (`@v122-architect`)  
> **Target Release:** OpenMechanic V1.22 (`v0.22.0`)  
> **Stage:** V1.22 Stage 1 Strategic Architecture & Contract Freeze (Gate 1 Target)  
> **Reference Codebase Inspected:**
> - [packages/db/migrations/0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql)
> - [packages/db/migrations/0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql)
> - [packages/db/migrations/0005_retention_booking_and_backups.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0005_retention_booking_and_backups.sql)
> - [packages/db/migrations/0010_customer_companion_app.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0010_customer_companion_app.sql)
> - [packages/db/migrations/0021_warranty_cores_rma_and_sublets.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0021_warranty_cores_rma_and_sublets.sql)
> - [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts)
> - [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts)
> - [packages/db/src/client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts)
> - [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts)
> - [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts)
> - [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts)
> - [packages/contracts/src/v114.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v114.ts)
> - [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts)
> - [packages/finance/src/warranty-cores.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/warranty-cores.ts)
> - [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts)
> - [apps/api/src/db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts)
> - [apps/api/src/events.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/events.ts)
> - [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts)
> - [apps/api/src/routes/booking.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/booking.ts)
> - [apps/api/src/routes/intake.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/intake.ts)
> - [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx)
> - [apps/web/src/app/(portal)/layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/layout.tsx)
> - [apps/web/src/app/(portal)/book/[slug]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/book/%5Bslug%5D/page.tsx)
> - [apps/web/src/components/portal/SignaturePad.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/portal/SignaturePad.tsx)

---

## 1. Executive Summary & V1.22 Invariants

OpenMechanic V1.22 (`v0.22.0`, UI milestone `Z67`) completes front-desk customer logistics with an integrated **After-Hours Key-Drop Kiosk, Courtesy Loaner Car Agreements, and Shuttle Dispatch** module:

1. **PostgreSQL 17 Schema, RLS & Idempotent Demo Seed (`0022_kiosk_loaners_and_shuttle.sql` + `packages/db/src/schema.ts` + `packages/db/src/seed.ts`):**
   - Adds `shops.after_hours_kiosk_enabled` (`BOOLEAN NOT NULL DEFAULT true`) and four strictly tenant-scoped tables: `kiosk_dropoffs`, `loaner_vehicles`, `loaner_agreements`, and `shuttle_requests`.
   - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` with `NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid` so unset/`''` never raises `22P02`), `REVOKE ALL FROM PUBLIC, om_portal`, and `< 15 ms` composite indexes (`0` `Seq Scan`).
   - Enforces single active loaner agreement per vehicle at the database layer via `CREATE UNIQUE INDEX uq_loaner_agreements_active_vehicle ON public.loaner_agreements (shop_id, loaner_vehicle_id) WHERE status IN ('ACTIVE', 'OVERDUE');`.
   - Adds audited `SECURITY DEFINER` function `public.resolve_shop_kiosk_slug(p_slug TEXT)` (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO om_portal, om_app;`) returning non-sensitive shop metadata plus active/pending drop-off count check (`pending_dropoff_count`) without leaking PII or pricing.
   - **Zero `seedTwoShops()` Edits:** `0` diff lines in `seedTwoShops()`; adds standalone idempotent `seedV122KioskLoanerDemo(poolOrClient, seed)`.
2. **Strict Contracts & Pure `BigInt` Loaner Math (`packages/contracts/src/v122.ts`, `packages/finance/src/loaners.ts`):**
   - Pure Zod `.strict()` DTOs, bounded public kiosk request validation, and SVG XSS firewall (`validateAndSanitizeSignatureSvg`, `sanitizeSignatureSvgForRender`).
   - Pure `BigInt` integer-cent math in `packages/finance/src/loaners.ts`:
     - `computeLoanerReturnSummary`: calculates billing `daysOut`, `lateDays`, `excessMiles`, `rentalChargeCents`, `excessMileageFeeCents`, `fuelFeeCents`, `lateFeeCents`, `damageFeeCents`, and `totalChargeCents`.
     - `evaluateVehicleComplianceStatus`: evaluates insurance & registration expiry against `asOfDate` (`VALID`, `EXPIRING_30D`, `EXPIRED`).
     - `evaluateFuelDelta`: evaluates integer `0..100` fuel percentages (`fuelOutPct`, `fuelInPct`, `fuelDeficitPct`, `signedDeltaPct`, `requiresRefuelFee`).
     - Backed by a **10,000-run `fast-check` property test** with `25_000` ms timeout.
3. **Disjoint Backend API (`apps/api/src/routes/kiosk-loaners-shuttle.ts`) & Web UI (`Z67`):**
   - **Public Kiosk API:** `GET /v1/public/kiosk/:slug` and `POST /v1/public/kiosk/:slug` with SVG XSS sanitization, bounded payloads (`<= 64 KB`, max 6 walkaround photos, max 16 KB SVG), per-IP/slug rate limiting (`429`), key-tag generation (`KD-XXXXX`), and zero PII/cost leak.
   - **Staff API:** Kiosk queue + 1-click **Convert to RO** (`WAITING_KEYS -> CHECKED_IN -> CONVERTED_TO_RO` atomically matching/creating customer + vehicle, locking `shops.next_ro_number`, creating draft `INTAKE` RO + initial job), Loaner Fleet + Checkout/Return agreements (enforcing `409 LOANER_NOT_AVAILABLE` and `BigInt` return fee calculation), and Shuttle Dispatch (`REQUESTED | ASSIGNED | EN_ROUTE | COMPLETED | CANCELLED`).
   - **Web UI (`Z67`):** Public responsive `/kiosk/[slug]` check-in flow with `SignaturePad`, walkaround notes/photos, and Key-Tag Receipt screen + Staff `/counter/loaners` 3-tab hub (`Kiosk, Loaners & Shuttle`, sidebar `data-testid="nav-loaners"`) + Printable Loaner Agreement mode (`/counter/loaners/agreements/[id]/print`).

### Anti-Regression Guardrails
- **Zero `seedTwoShops()` Edits:** `0` diff lines in `seedTwoShops()`.
- **Zero Existing Enum Breakage:** Do not modify `RoleCodeValues` (`enums.ts` remains 6 canonical roles) or `IdempotencyScopeValues` (`enums.ts` remains 11 scopes).
- **`BigInt` Integer-Cent Math:** Zero IEEE-754 floating-point dollar math in `packages/finance/src/loaners.ts` or backend persistence.
- **`DEBRAND_CLEAN`:** Zero legacy brand strings anywhere in migration, code, tests, or UI.

---

## 2. Stage 2A: Migration `0022_kiosk_loaners_and_shuttle.sql`, Drizzle Schema & Seed

**Target Files (`db-builder`):**
- `packages/db/migrations/0022_kiosk_loaners_and_shuttle.sql`
- `packages/db/src/schema.ts` (append `afterHoursKioskEnabled` on `shops` + Section `29. V1.22 After-Hours Key-Drop Kiosk, Loaner Vehicles & Shuttle Dispatch` + export in `schema`)
- `packages/db/src/seed.ts` (add `seedV122KioskLoanerDemo` ONLY; invoke from `seedGenuineMotorsDemoExtras`; **`0` diff lines in `seedTwoShops`**)
- `packages/db/src/client.test.ts` (assert Drizzle `getTableName` exports for all 4 new tables)

### 2.1 Exact Migration SQL (`packages/db/migrations/0022_kiosk_loaners_and_shuttle.sql`)

```sql
-- OpenMechanic V1.22 Migration: After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch
-- Strict tenant isolation (ENABLE + FORCE RLS om_app, 22P02-safe), REVOKE ALL FROM PUBLIC & om_portal,
-- unique partial mutex uq_loaner_agreements_active_vehicle, and <15ms composite indexes.

-- ============================================================================
-- 0. Shops Toggle for Public After-Hours Key-Drop Kiosk
-- ============================================================================
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS after_hours_kiosk_enabled BOOLEAN NOT NULL DEFAULT true;

-- ============================================================================
-- 1. kiosk_dropoffs (After-Hours Key-Drop Submissions & RO Conversion Queue)
-- ============================================================================
CREATE TABLE public.kiosk_dropoffs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  key_tag_code TEXT NOT NULL
    CHECK (char_length(btrim(key_tag_code)) BETWEEN 3 AND 24),
  customer_name TEXT NOT NULL
    CHECK (char_length(btrim(customer_name)) BETWEEN 1 AND 160),
  customer_phone TEXT NOT NULL
    CHECK (char_length(btrim(customer_phone)) BETWEEN 7 AND 32),
  customer_email TEXT
    CHECK (customer_email IS NULL OR char_length(customer_email) <= 254),
  sms_opt_in BOOLEAN NOT NULL DEFAULT true,
  vehicle_year INTEGER
    CHECK (vehicle_year IS NULL OR vehicle_year BETWEEN 1950 AND 2100),
  vehicle_make TEXT NOT NULL
    CHECK (char_length(btrim(vehicle_make)) BETWEEN 1 AND 80),
  vehicle_model TEXT NOT NULL
    CHECK (char_length(btrim(vehicle_model)) BETWEEN 1 AND 80),
  vehicle_color TEXT
    CHECK (vehicle_color IS NULL OR char_length(vehicle_color) <= 48),
  license_plate TEXT
    CHECK (license_plate IS NULL OR char_length(license_plate) <= 20),
  plate_state TEXT
    CHECK (plate_state IS NULL OR char_length(plate_state) <= 8),
  vin VARCHAR(17),
  odometer INTEGER
    CHECK (odometer IS NULL OR odometer >= 0),
  concern_summary TEXT NOT NULL
    CHECK (char_length(btrim(concern_summary)) BETWEEN 2 AND 1500),
  walkaround_notes TEXT
    CHECK (walkaround_notes IS NULL OR char_length(walkaround_notes) <= 1500),
  walkaround_photos_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(walkaround_photos_jsonb) = 'array'),
  signature_svg TEXT
    CHECK (signature_svg IS NULL OR octet_length(signature_svg) <= 16384),
  authorized_diag_cents BIGINT NOT NULL DEFAULT 0
    CHECK (authorized_diag_cents >= 0),
  authorization_accepted BOOLEAN NOT NULL DEFAULT false,
  authorized_at TIMESTAMPTZ,
  dropoff_locker_number TEXT
    CHECK (dropoff_locker_number IS NULL OR char_length(dropoff_locker_number) <= 32),
  key_received_at TIMESTAMPTZ,
  preferred_pickup_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'WAITING_KEYS'
    CHECK (status IN ('WAITING_KEYS', 'CHECKED_IN', 'CONVERTED_TO_RO', 'CANCELLED')),
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  vehicle_id UUID REFERENCES public.vehicles(id) ON DELETE SET NULL,
  converted_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  converted_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  converted_at TIMESTAMPTZ,
  source_ip TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_kiosk_dropoffs_shop_key_tag UNIQUE (shop_id, key_tag_code)
);

CREATE INDEX idx_kiosk_dropoffs_shop_status_created
  ON public.kiosk_dropoffs (shop_id, status, created_at DESC);

CREATE INDEX idx_kiosk_dropoffs_shop_converted_ro
  ON public.kiosk_dropoffs (shop_id, converted_ro_id)
  WHERE converted_ro_id IS NOT NULL;

-- ============================================================================
-- 2. loaner_vehicles (Shop-Owned Courtesy Fleet & Compliance Tracking)
-- ============================================================================
CREATE TABLE public.loaner_vehicles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  unit_number TEXT NOT NULL
    CHECK (char_length(btrim(unit_number)) BETWEEN 1 AND 32),
  year INTEGER NOT NULL
    CHECK (year BETWEEN 1990 AND 2100),
  make TEXT NOT NULL
    CHECK (char_length(btrim(make)) BETWEEN 1 AND 80),
  model TEXT NOT NULL
    CHECK (char_length(btrim(model)) BETWEEN 1 AND 80),
  color TEXT
    CHECK (color IS NULL OR char_length(color) <= 48),
  vin VARCHAR(17),
  license_plate TEXT NOT NULL
    CHECK (char_length(btrim(license_plate)) BETWEEN 1 AND 20),
  plate_state TEXT
    CHECK (plate_state IS NULL OR char_length(plate_state) <= 8),
  current_odometer INTEGER NOT NULL DEFAULT 0
    CHECK (current_odometer >= 0),
  fuel_level_pct INTEGER NOT NULL DEFAULT 100
    CHECK (fuel_level_pct BETWEEN 0 AND 100),
  daily_rate_cents BIGINT NOT NULL DEFAULT 0
    CHECK (daily_rate_cents >= 0),
  included_miles_per_day INTEGER NOT NULL DEFAULT 100
    CHECK (included_miles_per_day >= 0),
  excess_mile_rate_cents BIGINT NOT NULL DEFAULT 50
    CHECK (excess_mile_rate_cents >= 0),
  fuel_full_tank_fee_cents BIGINT NOT NULL DEFAULT 8000
    CHECK (fuel_full_tank_fee_cents >= 0),
  late_daily_fee_cents BIGINT NOT NULL DEFAULT 4500
    CHECK (late_daily_fee_cents >= 0),
  insurance_policy_number TEXT,
  insurance_expires_date DATE NOT NULL,
  registration_expires_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE'
    CHECK (status IN ('AVAILABLE', 'CHECKED_OUT', 'MAINTENANCE', 'RETIRED')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_loaner_vehicles_shop_unit UNIQUE (shop_id, unit_number)
);

CREATE INDEX idx_loaner_vehicles_shop_status_unit
  ON public.loaner_vehicles (shop_id, status, unit_number ASC);

CREATE INDEX idx_loaner_vehicles_shop_compliance
  ON public.loaner_vehicles (shop_id, insurance_expires_date ASC, registration_expires_date ASC);

-- ============================================================================
-- 3. loaner_agreements (Courtesy Car Checkout/Return Contracts & BigInt Fees)
-- ============================================================================
CREATE TABLE public.loaner_agreements (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  agreement_number TEXT NOT NULL
    CHECK (char_length(btrim(agreement_number)) BETWEEN 1 AND 48),
  loaner_vehicle_id UUID NOT NULL REFERENCES public.loaner_vehicles(id) ON DELETE RESTRICT,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  driver_license_number TEXT NOT NULL
    CHECK (char_length(btrim(driver_license_number)) BETWEEN 3 AND 64),
  driver_license_state TEXT NOT NULL
    CHECK (char_length(btrim(driver_license_state)) BETWEEN 2 AND 16),
  driver_license_expires_date DATE NOT NULL,
  customer_insurance_carrier TEXT NOT NULL
    CHECK (char_length(btrim(customer_insurance_carrier)) BETWEEN 1 AND 120),
  customer_insurance_policy_no TEXT NOT NULL
    CHECK (char_length(btrim(customer_insurance_policy_no)) BETWEEN 1 AND 80),
  customer_insurance_expires_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'RETURNED', 'OVERDUE', 'CANCELLED')),
  checked_out_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_back_at TIMESTAMPTZ NOT NULL,
  returned_at TIMESTAMPTZ,
  odometer_out INTEGER NOT NULL
    CHECK (odometer_out >= 0),
  odometer_in INTEGER
    CHECK (odometer_in IS NULL OR odometer_in >= 0),
  fuel_out_pct INTEGER NOT NULL
    CHECK (fuel_out_pct BETWEEN 0 AND 100),
  fuel_in_pct INTEGER
    CHECK (fuel_in_pct IS NULL OR fuel_in_pct BETWEEN 0 AND 100),
  daily_rate_cents BIGINT NOT NULL DEFAULT 0
    CHECK (daily_rate_cents >= 0),
  included_miles_per_day INTEGER NOT NULL DEFAULT 100
    CHECK (included_miles_per_day >= 0),
  excess_mile_rate_cents BIGINT NOT NULL DEFAULT 50
    CHECK (excess_mile_rate_cents >= 0),
  fuel_full_tank_fee_cents BIGINT NOT NULL DEFAULT 8000
    CHECK (fuel_full_tank_fee_cents >= 0),
  late_daily_fee_cents BIGINT NOT NULL DEFAULT 4500
    CHECK (late_daily_fee_cents >= 0),
  rental_charge_cents BIGINT NOT NULL DEFAULT 0
    CHECK (rental_charge_cents >= 0),
  excess_mileage_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (excess_mileage_fee_cents >= 0),
  fuel_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (fuel_fee_cents >= 0),
  late_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (late_fee_cents >= 0),
  damage_fee_cents BIGINT NOT NULL DEFAULT 0
    CHECK (damage_fee_cents >= 0),
  total_charge_cents BIGINT NOT NULL DEFAULT 0
    CHECK (total_charge_cents >= 0),
  damage_notes_out TEXT
    CHECK (damage_notes_out IS NULL OR char_length(damage_notes_out) <= 1500),
  damage_notes_in TEXT
    CHECK (damage_notes_in IS NULL OR char_length(damage_notes_in) <= 1500),
  signature_svg TEXT
    CHECK (signature_svg IS NULL OR octet_length(signature_svg) <= 16384),
  signed_at TIMESTAMPTZ,
  checked_out_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  checked_in_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_loaner_agreements_shop_number UNIQUE (shop_id, agreement_number),
  CONSTRAINT chk_loaner_agreements_odo_order CHECK (
    odometer_in IS NULL OR odometer_in >= odometer_out
  ),
  CONSTRAINT chk_loaner_agreements_due_after_out CHECK (due_back_at >= checked_out_at)
);

-- Guarantees at most ONE active/overdue agreement per loaner vehicle
CREATE UNIQUE INDEX uq_loaner_agreements_active_vehicle
  ON public.loaner_agreements (shop_id, loaner_vehicle_id)
  WHERE status IN ('ACTIVE', 'OVERDUE');

CREATE INDEX idx_loaner_agreements_shop_status_due
  ON public.loaner_agreements (shop_id, status, due_back_at ASC);

CREATE INDEX idx_loaner_agreements_shop_ro
  ON public.loaner_agreements (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;

CREATE INDEX idx_loaner_agreements_shop_customer
  ON public.loaner_agreements (shop_id, customer_id, created_at DESC);

-- ============================================================================
-- 4. shuttle_requests (Courtesy Shuttle Dispatch Queue)
-- ============================================================================
CREATE TABLE public.shuttle_requests (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  passenger_name TEXT NOT NULL
    CHECK (char_length(btrim(passenger_name)) BETWEEN 1 AND 160),
  passenger_phone TEXT NOT NULL
    CHECK (char_length(btrim(passenger_phone)) BETWEEN 7 AND 32),
  direction TEXT NOT NULL
    CHECK (direction IN ('DROP_OFF', 'PICK_UP', 'ROUND_TRIP')),
  pickup_address TEXT NOT NULL
    CHECK (char_length(btrim(pickup_address)) BETWEEN 3 AND 300),
  dropoff_address TEXT NOT NULL
    CHECK (char_length(btrim(dropoff_address)) BETWEEN 3 AND 300),
  scheduled_window_start TIMESTAMPTZ NOT NULL,
  scheduled_window_end TIMESTAMPTZ NOT NULL,
  passenger_count INTEGER NOT NULL DEFAULT 1
    CHECK (passenger_count BETWEEN 1 AND 8),
  needs_child_seat BOOLEAN NOT NULL DEFAULT false,
  assigned_driver_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED', 'ASSIGNED', 'EN_ROUTE', 'COMPLETED', 'CANCELLED')),
  dispatched_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  notes TEXT,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_shuttle_requests_window CHECK (scheduled_window_end >= scheduled_window_start)
);

CREATE INDEX idx_shuttle_requests_shop_status_window
  ON public.shuttle_requests (shop_id, status, scheduled_window_start ASC);

CREATE INDEX idx_shuttle_requests_shop_driver_status
  ON public.shuttle_requests (shop_id, assigned_driver_user_id, status);

CREATE INDEX idx_shuttle_requests_shop_ro
  ON public.shuttle_requests (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;

-- ============================================================================
-- 5. Strict Tenant RLS & Role Grants (ENABLE + FORCE RLS om_app; zero om_portal)
-- ============================================================================
ALTER TABLE public.kiosk_dropoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kiosk_dropoffs FORCE ROW LEVEL SECURITY;

ALTER TABLE public.loaner_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loaner_vehicles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.loaner_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loaner_agreements FORCE ROW LEVEL SECURITY;

ALTER TABLE public.shuttle_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shuttle_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.kiosk_dropoffs
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.loaner_vehicles
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.loaner_agreements
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.shuttle_requests
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON
  public.kiosk_dropoffs,
  public.loaner_vehicles,
  public.loaner_agreements,
  public.shuttle_requests
FROM PUBLIC;

REVOKE ALL ON
  public.kiosk_dropoffs,
  public.loaner_vehicles,
  public.loaner_agreements,
  public.shuttle_requests
FROM om_portal;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.kiosk_dropoffs,
  public.loaner_vehicles,
  public.loaner_agreements,
  public.shuttle_requests
TO om_app;

-- ============================================================================
-- 6. Audited SECURITY DEFINER Public Kiosk Slug Lookup RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.resolve_shop_kiosk_slug(p_slug TEXT)
RETURNS TABLE (
  shop_id UUID,
  public_slug TEXT,
  name TEXT,
  phone TEXT,
  address TEXT,
  timezone TEXT,
  state_code TEXT,
  warranty_terms_text TEXT,
  business_hours_jsonb JSONB,
  logo_storage_key TEXT,
  logo_updated_at TIMESTAMPTZ,
  kiosk_enabled BOOLEAN,
  pending_dropoff_count BIGINT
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
    s.timezone,
    s.state_code,
    s.warranty_terms_text,
    s.business_hours_jsonb,
    s.logo_storage_key,
    s.logo_updated_at,
    s.after_hours_kiosk_enabled AS kiosk_enabled,
    (
      SELECT pg_catalog.count(*)
      FROM public.kiosk_dropoffs kd
      WHERE kd.shop_id = s.id
        AND kd.status IN ('WAITING_KEYS', 'CHECKED_IN')
    ) AS pending_dropoff_count
  FROM public.shops s
  WHERE pg_catalog.lower(s.public_slug) = pg_catalog.lower(pg_catalog.btrim(p_slug))
    AND s.after_hours_kiosk_enabled = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_shop_kiosk_slug(TEXT) TO om_portal, om_app;
```

### 2.2 Drizzle Schema Additions (`packages/db/src/schema.ts`)

1. On `shops` table definition in [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), add:
   - `afterHoursKioskEnabled: boolean('after_hours_kiosk_enabled').notNull().default(true),`
2. Append Section `29. V1.22 After-Hours Key-Drop Kiosk, Loaner Vehicles & Shuttle Dispatch`:
   - `kioskDropoffs = pgTable('kiosk_dropoffs', ...)` using `bigint('authorized_diag_cents', { mode: 'bigint' })` and `jsonb('walkaround_photos_jsonb').$type<Array<{ label: string; url_or_key: string }>>()`.
   - `loanerVehicles = pgTable('loaner_vehicles', ...)` using `bigint(..., { mode: 'bigint' })` for `dailyRateCents`, `excessMileRateCents`, `fuelFullTankFeeCents`, `lateDailyFeeCents`, and `date(...)` for `insuranceExpiresDate` / `registrationExpiresDate`.
   - `loanerAgreements = pgTable('loaner_agreements', ...)` using `bigint(..., { mode: 'bigint' })` for all rate/fee/charge columns (`dailyRateCents`, `excessMileRateCents`, `fuelFullTankFeeCents`, `lateDailyFeeCents`, `rentalChargeCents`, `excessMileageFeeCents`, `fuelFeeCents`, `lateFeeCents`, `damageFeeCents`, `totalChargeCents`).
   - `shuttleRequests = pgTable('shuttle_requests', ...)` mapping `roId`, `customerId`, `assignedDriverUserId`, `scheduledWindowStart`, `scheduledWindowEnd`, `passengerCount`, `needsChildSeat`, `status`.
3. Include `kioskDropoffs`, `loanerVehicles`, `loanerAgreements`, `shuttleRequests` in the `schema` export and assert `getTableName(...)` for all 4 in [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts).

### 2.3 Standalone Idempotent Demo Seed (`seedV122KioskLoanerDemo`)

**Invariant:** `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST have **`0` diff lines**.

Add `export interface SeedV122KioskLoanerDemoResult` and `export async function seedV122KioskLoanerDemo(poolOrClient: Pool | PoolClient, seed?: Partial<SeedResult>): Promise<SeedV122KioskLoanerDemoResult>` in `packages/db/src/seed.ts`, and invoke `await seedV122KioskLoanerDemo(pool, seed);` at the end of `seedGenuineMotorsDemoExtras(pool, seed)`.

`seedV122KioskLoanerDemo` idempotently seeds for Shop A (`Genuine Motors`):
1. **2 Night-Drop Submissions (`kiosk_dropoffs`)** (idempotent via `ON CONFLICT (shop_id, key_tag_code) DO NOTHING`):
   - `key_tag_code = 'KD-101'`: `status = 'WAITING_KEYS'`, `customer_name = 'Jordan Morales'`, `customer_phone = '+14155550188'`, `customer_email = 'jordan.morales@demo.example'`, `vehicle_year = 2021`, `vehicle_make = 'Subaru'`, `vehicle_model = 'Outback'`, `vehicle_color = 'Silver'`, `license_plate = '8SUB901'`, `plate_state = 'CA'`, `odometer = 54210`, `concern_summary = 'Check engine light flashing above 50 mph and slight brake pedal pulsation.'`, `walkaround_notes = 'Minor scuff on passenger rear bumper corner.'`, `authorized_diag_cents = 18500`, `authorization_accepted = true`, `dropoff_locker_number = 'Locker 3'`, valid SVG signature.
   - `key_tag_code = 'KD-102'`: `status = 'CHECKED_IN'`, `customer_name = 'Elena Vance'`, `customer_phone = '+14155550142'`, `customer_id = seed.customerAId`, `vehicle_id = seed.vehicleAId`, `vehicle_year = 2019`, `vehicle_make = 'Honda'`, `vehicle_model = 'Accord'`, `vehicle_color = 'Blue'`, `license_plate = '7HON412'`, `plate_state = 'CA'`, `odometer = 64420`, `concern_summary = '60k maintenance service & rear brake squeal when reversing.'`, `walkaround_notes = 'Clean body walkaround.'`, `authorized_diag_cents = 0`, `authorization_accepted = true`, `dropoff_locker_number = 'Locker 1'`, `key_received_at = now() - interval '1 hour'`, valid SVG signature.
2. **2 Loaner Vehicles (`loaner_vehicles`) & 1 Active Loaner Agreement (`loaner_agreements`):**
   - `unit_number = 'LNR-01'` (`ON CONFLICT (shop_id, unit_number) DO NOTHING`): `2023 Toyota Corolla LE`, `color = 'White'`, `license_plate = '9LNR101'`, `plate_state = 'CA'`, `vin = '5YFB4MDE3PP000101'`, `current_odometer = 18420`, `fuel_level_pct = 100`, `daily_rate_cents = 0`, `included_miles_per_day = 100`, `excess_mile_rate_cents = 50`, `fuel_full_tank_fee_cents = 8000`, `late_daily_fee_cents = 4500`, `insurance_policy_number = 'GM-FLEET-101'`, `insurance_expires_date = CURRENT_DATE + 180`, `registration_expires_date = CURRENT_DATE + 240`, `status = 'CHECKED_OUT'`.
   - Active Agreement `agreement_number = 'LA-2026-001'` (`ON CONFLICT (shop_id, agreement_number) DO NOTHING` — and only insert if `LNR-01` has no active agreement): `loaner_vehicle_id = LNR-01`, `customer_id = seed.customerAId`, `ro_id = seed.roAId ?? null`, `driver_license_number = 'D7492018'`, `driver_license_state = 'CA'`, `driver_license_expires_date = CURRENT_DATE + 540`, `customer_insurance_carrier = 'State Farm'`, `customer_insurance_policy_no = 'SF-9920144'`, `customer_insurance_expires_date = CURRENT_DATE + 120`, `status = 'ACTIVE'`, `checked_out_at = now() - interval '1 day'`, `due_back_at = now() + interval '1 day'`, `odometer_out = 18420`, `fuel_out_pct = 100`, `damage_notes_out = 'Clean exterior; minor curb scuff on front-right wheel cover.'`, valid SVG signature.
   - `unit_number = 'LNR-02'` (`ON CONFLICT (shop_id, unit_number) DO NOTHING`): `2024 Mazda CX-5 Select`, `color = 'Gray'`, `license_plate = '9LNR202'`, `plate_state = 'CA'`, `vin = 'JM3KFBCM8R0000202'`, `current_odometer = 9150`, `fuel_level_pct = 100`, `daily_rate_cents = 3500`, `included_miles_per_day = 120`, `excess_mile_rate_cents = 50`, `fuel_full_tank_fee_cents = 8500`, `late_daily_fee_cents = 5500`, `insurance_policy_number = 'GM-FLEET-202'`, `insurance_expires_date = CURRENT_DATE + 15` (triggers `EXPIRING_30D` compliance warning badge), `registration_expires_date = CURRENT_DATE + 210`, `status = 'AVAILABLE'`.
3. **2 Shuttle Rides (`shuttle_requests`):** (idempotent existence check by `(shop_id, passenger_name, direction)` before inserting):
   - Ride 1 (`REQUESTED`): `passenger_name = 'Marcus Sterling'`, `passenger_phone = '+14155550191'`, `direction = 'DROP_OFF'`, `pickup_address = 'Genuine Motors — 412 Bel Marin Keys Blvd, Novato, CA'`, `dropoff_address = '880 Rowland Blvd, Suite 200, Novato, CA'`, `scheduled_window_start = now() + interval '30 minutes'`, `scheduled_window_end = now() + interval '60 minutes'`, `passenger_count = 1`, `status = 'REQUESTED'`.
   - Ride 2 (`ASSIGNED`): `passenger_name = 'Elena Vance'`, `passenger_phone = '+14155550142'`, `customer_id = seed.customerAId`, `ro_id = seed.roAId ?? null`, `direction = 'PICK_UP'`, `pickup_address = '1450 Grant Ave, Novato, CA'`, `dropoff_address = 'Genuine Motors — 412 Bel Marin Keys Blvd, Novato, CA'`, `scheduled_window_start = now() + interval '2 hours'`, `scheduled_window_end = now() + interval '2 hours 30 minutes'`, `passenger_count = 1`, `assigned_driver_user_id = advisorAId`, `status = 'ASSIGNED'`, `dispatched_at = now() - interval '10 minutes'`.

---

## 3. Stage 2A Contracts (`packages/contracts/src/v122.ts`) & Pure `BigInt` Finance (`packages/finance/src/loaners.ts`)

### 3.1 Contracts & SVG XSS Sanitizer (`packages/contracts/src/v122.ts`)

Export from `packages/contracts/src/v122.ts` and add `export * from './v122.js';` to [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts):

- **Enums:**
  - `KioskDropoffStatusValues = ['WAITING_KEYS', 'CHECKED_IN', 'CONVERTED_TO_RO', 'CANCELLED'] as const`
  - `LoanerVehicleStatusValues = ['AVAILABLE', 'CHECKED_OUT', 'MAINTENANCE', 'RETIRED'] as const`
  - `LoanerComplianceStatusValues = ['VALID', 'EXPIRING_30D', 'EXPIRED'] as const`
  - `LoanerAgreementStatusValues = ['ACTIVE', 'RETURNED', 'OVERDUE', 'CANCELLED'] as const`
  - `ShuttleDirectionValues = ['DROP_OFF', 'PICK_UP', 'ROUND_TRIP'] as const`
  - `ShuttleRequestStatusValues = ['REQUESTED', 'ASSIGNED', 'EN_ROUTE', 'COMPLETED', 'CANCELLED'] as const`
- **SVG Signature XSS Sanitizer (`validateAndSanitizeSignatureSvg` & `sanitizeSignatureSvgForRender`):**
  - Enforces max `16_384` bytes (`16 KB`), single balanced `<svg ...>...</svg>` root, strict element allowlist (`svg`, `g`, `path`, `rect`, `circle`, `line`, `polyline`, `polygon`), strict attribute allowlist (`xmlns`, `viewBox`, `width`, `height`, `d`, `fill`, `stroke`, `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `points`, `x`, `y`, `x1`, `y1`, `x2`, `y2`, `cx`, `cy`, `r`, `rx`, `ry`, `transform`), strips/blocks `<script>`, `<foreignObject>`, `<image>`, `<use>`, `<animate*>`, `<iframe`, `on*=`, `javascript:`, `vbscript:`, `data:text/html`, `href`, `xlink:href`, XML `<!DOCTYPE` / `<!ENTITY`, and CSS `url(...)`.
  - `sanitizeSignatureSvgForRender(rawSvg)` returns an inert `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60" width="240" height="60"/>` if stored content fails validation.
- **Walkaround Photo Bounds (`WalkaroundPhotoItemSchema`):**
  - Array of max `6` items: `{ label: z.string().trim().min(1).max(80), url_or_key: z.string().trim().min(1).max(512) }` rejecting `javascript:` / `data:text/html` / `<script` protocols.
- **Strict `.strict()` Request & DTO Schemas:**
  - `PublicKioskShopInfoDtoSchema`: `shop_id`, `public_slug`, `name`, `phone`, `address`, `timezone`, `state_code`, `warranty_terms_text`, `business_hours_jsonb`, `logo_url`, `kiosk_enabled`, `pending_dropoff_count`.
  - `PublicKioskSubmitBodySchema` (`.strict()`): `customer_name`, `customer_phone`, `customer_email?`, `sms_opt_in?`, `vehicle_year?`, `vehicle_make`, `vehicle_model`, `vehicle_color?`, `license_plate?`, `plate_state?`, `vin?`, `odometer?`, `concern_summary`, `walkaround_notes?`, `walkaround_photos?` (max 6), `signature_svg` (required, non-empty, `<= 16_384` bytes), `authorized_diag_cents?`, `authorization_accepted` (`z.literal(true)`), `dropoff_locker_number?`, `preferred_pickup_at?`.
  - `PublicKioskReceiptDtoSchema`: `id`, `key_tag_code`, `status`, `dropoff_locker_number`, `vehicle_label`, `authorized_diag_cents`, `authorized_at`, `created_at`, `shop_name`, `shop_phone`.
  - `KioskDropoffDtoSchema`, `PatchKioskDropoffStatusBodySchema` (`status: 'WAITING_KEYS' | 'CHECKED_IN' | 'CANCELLED'`, `dropoff_locker_number?`, `notes?`), `ConvertKioskDropoffToRoBodySchema` (`lead_tech_user_id?`, `bay_label?`, `is_waiter?`, `promised_at?`).
  - `LoanerVehicleDtoSchema` (includes computed `compliance_status: LoanerComplianceStatus`, `insurance_days_remaining`, `registration_days_remaining`, `active_agreement_id`), `CreateLoanerVehicleBodySchema`, `PatchLoanerVehicleBodySchema`.
  - `LoanerAgreementDtoSchema`, `CreateLoanerAgreementBodySchema`, `ReturnLoanerAgreementBodySchema` (`odometer_in`, `fuel_in_pct` (`0..100`), `returned_at?`, `damage_fee_cents?`, `damage_notes_in?`, `mark_maintenance?`, `notes?`).
  - `ShuttleRequestDtoSchema`, `CreateShuttleRequestBodySchema`, `PatchShuttleRequestStatusBodySchema` (`status`, `assigned_driver_user_id?`, `notes?`).

### 3.2 Pure `BigInt` Loaner Math (`packages/finance/src/loaners.ts`)

Export from `packages/finance/src/loaners.ts` and re-export in [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts):

1. **`evaluateFuelDelta(input)`**
   ```ts
   export interface FuelDeltaInput {
     fuelOutPct: number;
     fuelInPct: number;
   }
   export interface FuelDeltaResult {
     fuelOutPct: number;
     fuelInPct: number;
     signedDeltaPct: number;
     fuelDeficitPct: number;
     requiresRefuelFee: boolean;
   }
   ```
   - Validates `fuelOutPct` and `fuelInPct` are integers in `0..100` (throws `FinanceMathError` otherwise).
   - `signedDeltaPct = fuelInPct - fuelOutPct`, `fuelDeficitPct = Math.max(0, fuelOutPct - fuelInPct)`, `requiresRefuelFee = fuelDeficitPct > 0`.

2. **`evaluateVehicleComplianceStatus(input)`**
   ```ts
   export interface VehicleComplianceInput {
     insuranceExpiresDate: string | Date;
     registrationExpiresDate: string | Date;
     asOfDate: string | Date;
     expiringWindowDays?: number; // default 30
   }
   export interface VehicleComplianceResult {
     complianceStatus: LoanerComplianceStatus; // 'VALID' | 'EXPIRING_30D' | 'EXPIRED'
     insuranceDaysRemaining: number;
     registrationDaysRemaining: number;
     minDaysRemaining: number;
     isEligibleForCheckout: boolean;
   }
   ```
   - Uses DST-safe UTC epoch calendar days (`parseUtcEpochDay`).
   - `minDaysRemaining < 0` -> `'EXPIRED'` (`isEligibleForCheckout: false`); `0 <= minDaysRemaining <= expiringWindowDays` -> `'EXPIRING_30D'` (`isEligibleForCheckout: true`); `> expiringWindowDays` -> `'VALID'` (`isEligibleForCheckout: true`).

3. **`computeLoanerReturnSummary(input)`**
   ```ts
   export interface LoanerReturnSummaryInput {
     checkedOutAt: string | Date;
     dueBackAt: string | Date;
     returnedAt: string | Date;
     odometerOut: number;
     odometerIn: number;
     fuelOutPct: number;
     fuelInPct: number;
     dailyRateCents: bigint;
     includedMilesPerDay: number;
     excessMileRateCents: bigint;
     fuelFullTankFeeCents: bigint;
     lateDailyFeeCents: bigint;
     damageFeeCents?: bigint;
   }
   export interface LoanerReturnSummaryResult {
     daysOut: number;
     lateDays: number;
     milesDriven: number;
     includedMiles: number;
     excessMiles: number;
     fuelDeficitPct: number;
     rentalChargeCents: bigint;
     excessMileageFeeCents: bigint;
     fuelFeeCents: bigint;
     lateFeeCents: bigint;
     damageFeeCents: bigint;
     totalChargeCents: bigint;
   }
   ```
   - Validates non-negative integers & `BigInt` values, `odometerIn >= odometerOut`, `returnedAt >= checkedOutAt` (or clamps elapsed ms `>= 0` while rejecting `odometerIn < odometerOut` via `FinanceMathError`).
   - Math:
     - `daysOut = Math.max(1, Math.ceil(Math.max(0, returnedMs - checkedOutMs) / 86_400_000))`
     - `lateDays = returnedMs > dueBackMs ? Math.ceil((returnedMs - dueBackMs) / 86_400_000) : 0`
     - `milesDriven = odometerIn - odometerOut`
     - `includedMiles = daysOut * includedMilesPerDay`
     - `excessMiles = Math.max(0, milesDriven - includedMiles)`
     - `rentalChargeCents = BigInt(daysOut) * dailyRateCents`
     - `excessMileageFeeCents = BigInt(excessMiles) * excessMileRateCents`
     - `fuelFeeCents = fuelDeficitPct > 0 ? mulDivHalfUp(fuelFullTankFeeCents, BigInt(fuelDeficitPct), 100n) : 0n`
     - `lateFeeCents = BigInt(lateDays) * lateDailyFeeCents`
     - `totalChargeCents = rentalChargeCents + excessMileageFeeCents + fuelFeeCents + lateFeeCents + damageFeeCents`

4. **10,000-Run Property Test (`packages/finance/tests/loaners.property.test.ts`):**
   - Uses `fast-check` with `{ numRuns: 10000 }` and explicit Vitest timeout `25_000` ms.
   - Asserts exact fee component conservation (`totalChargeCents === sum(5 fee components)`), non-negativity, `daysOut >= 1`, `lateDays >= 0`, `excessMiles >= 0`, fuel deficit symmetry, and compliance boundary ordering across arbitrary combinations.

---

## 4. Stage 2B: Disjoint Backend API (`apps/api/src/routes/kiosk-loaners-shuttle.ts`)

**Target Files (`api-builder`):**
- `apps/api/src/events.ts` (add `'kiosk.updated' | 'loaner.updated' | 'shuttle.updated'` to `DomainEventType`)
- `apps/api/src/routes/kiosk-loaners-shuttle.ts` (`registerKioskLoanersShuttleRoutes(app, ctx)`)
- `apps/api/src/server.ts` (register `registerKioskLoanersShuttleRoutes(app, ctx)`)
- `apps/api/tests/kiosk-loaners-shuttle.test.ts`

### 4.1 Public Kiosk Endpoints (Unauthenticated, `om_portal` RPC + `portal_guest` `runTenantTx`)

| Method & Path | Security / Bounds | Behavior |
| :--- | :--- | :--- |
| `GET /v1/public/kiosk/:slug` | Calls `ctx.portalPool.query('SELECT * FROM public.resolve_shop_kiosk_slug($1)', [slug])`. Zero PII/cost leak. | Returns `404 SHOP_KIOSK_NOT_FOUND` if unknown/disabled; otherwise resolves shop logo via `resolveShopLogoViaRpc` and returns `PublicKioskShopInfoDto` (including `pending_dropoff_count`). |
| `POST /v1/public/kiosk/:slug` | Sliding-window rate limit (`15 req / 5 min` per IP+slug -> `429`), body size `<= 64 KB`, `PublicKioskSubmitBodySchema.strict()`, `validateAndSanitizeSignatureSvg` (`400 UNSAFE_SIGNATURE_SVG`), bounded `walkaround_photos` (`<= 6`). | Resolves shop via `resolve_shop_kiosk_slug($1)` (`om_portal`), generates collision-checked `key_tag_code` (`KD-XXXXX`), writes `kiosk_dropoffs` inside `runTenantTx(ctx, shop.shop_id, 'portal_guest', ...)` with `audit_logs` (`PUBLIC_KIOSK`), publishes `kiosk.updated`, returns `201` `PublicKioskReceiptDto` (key-tag receipt, zero PII/cost leaks). |

### 4.2 Staff Endpoints & Exact RBAC Matrix

All staff routes require `requireAuth(request, ctx.config)` and execute inside `runTenantTx(ctx, session.shopId, session.userId, ...)`:

| Method & Path | Allowed Roles (`requireRoles`) | `TECH` Result | Core Behavior |
| :--- | :--- | :--- | :--- |
| `GET /v1/kiosk-loaners-shuttle/summary` | All staff (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`, `TECH`) | `200` (read-only) | Returns hub KPI counters (`waiting_keys_count`, `checked_in_count`, `available_loaners_count`, `active_agreements_count`, `compliance_alerts_count`, `open_shuttle_count`). |
| `GET /v1/kiosk/dropoffs` | All staff | `200` (read-only) | Lists `kiosk_dropoffs` (`?status=`), applying `sanitizeSignatureSvgForRender` on read. |
| `PATCH /v1/kiosk/dropoffs/:id/status` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` | **`403 FORBIDDEN`** | Transitions `WAITING_KEYS <-> CHECKED_IN -> CANCELLED` (blocks mutating `CONVERTED_TO_RO`), sets `key_received_at`, appends `audit_logs`, publishes `kiosk.updated`. |
| `POST /v1/kiosk/dropoffs/:id/convert-to-ro` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` | **`403 FORBIDDEN`** | Atomically locks drop-off (`409` if already converted), matches/upserts `customers` + `vehicles`, locks `shops.next_ro_number FOR UPDATE`, creates draft `INTAKE` `repair_orders` (`key_tag = dropoff.key_tag_code`, `odometer_in`, `customer_concern`) + initial `jobs` row, updates `converted_ro_id`, appends `audit_logs`, publishes `kiosk.updated` + `ro.created`, returns `201`. |
| `GET /v1/loaners/vehicles` | All staff | `200` (read-only) | Lists `loaner_vehicles` enriched with `evaluateVehicleComplianceStatus` and active agreement summary. |
| `POST /v1/loaners/vehicles` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Creates a courtesy fleet unit (`409` on duplicate `unit_number`), appends `audit_logs`, publishes `loaner.updated`, returns `201`. |
| `PATCH /v1/loaners/vehicles/:id` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Updates rates, odometer, fuel, compliance dates, or `MAINTENANCE`/`RETIRED` status (blocks retiring while `CHECKED_OUT`), appends `audit_logs`, publishes `loaner.updated`. |
| `GET /v1/loaners/agreements` | All staff | `200` (read-only) | Lists `loaner_agreements` joined with vehicle, customer, and RO #, sanitizing `signature_svg` on read. |
| `GET /v1/loaners/agreements/:id/print-payload` | All staff | `200` (read-only) | Returns full printable loaner contract payload (shop info, logo, vehicle, customer, DL/insurance, rates, `signature_svg`, return summary). |
| `POST /v1/loaners/agreements` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` | **`403 FORBIDDEN`** | Validates `signature_svg`, DL/insurance expiry (`422 DRIVER_CREDENTIALS_EXPIRED`), locks `loaner_vehicles FOR UPDATE`, rejects `409 LOANER_NOT_AVAILABLE` if not `AVAILABLE` (or `23505` on `uq_loaner_agreements_active_vehicle`), rejects `422 LOANER_COMPLIANCE_EXPIRED` if vehicle insurance/registration expired, inserts `ACTIVE` agreement, sets vehicle `CHECKED_OUT`, appends `audit_logs`, publishes `loaner.updated`, returns `201`. |
| `POST /v1/loaners/agreements/:id/return` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER` | **`403 FORBIDDEN`** | Locks agreement & vehicle, validates `odometer_in >= odometer_out`, computes `BigInt` fees via `computeLoanerReturnSummary`, sets agreement `RETURNED` and vehicle `AVAILABLE` (or `MAINTENANCE`), appends `audit_logs`, publishes `loaner.updated`. |
| `GET /v1/shuttle/requests` | All staff | `200` (read-only) | Lists `shuttle_requests` joined with RO #, customer, and assigned driver name (`users.full_name`). |
| `POST /v1/shuttle/requests` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR` | **`403 FORBIDDEN`** | Creates courtesy shuttle ride (`REQUESTED` or `ASSIGNED` if `assigned_driver_user_id` supplied), appends `audit_logs`, publishes `shuttle.updated`, returns `201`. |
| `PATCH /v1/shuttle/requests/:id/status` | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, OR assigned driver (`session.userId === existing.assigned_driver_user_id`) for `EN_ROUTE`/`COMPLETED` | **`403 FORBIDDEN`** for unassigned `TECH` / `PARTS_MANAGER` / `BOOKKEEPER` | Updates driver assignment and/or status (`REQUESTED | ASSIGNED | EN_ROUTE | COMPLETED | CANCELLED`), sets `dispatched_at` / `completed_at`, appends `audit_logs`, publishes `shuttle.updated`. |

---

## 5. Stage 2B: Web UI (`apps/web` — `Z67`)

**Target Files (`counter-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `kioskPublicApi` + `kioskLoanersShuttleApi` + TypeScript DTOs)
- `apps/web/src/components/counter/CounterShell.tsx` (add `'Kiosk, Loaners & Shuttle'` in `dailyDeskLinks` with `href: '/counter/loaners'`, `testId: 'nav-loaners'`, icon `CarFront`, and `sectionLabel` for `/counter/loaners`)
- `apps/web/src/app/(portal)/kiosk/[slug]/page.tsx` & `apps/web/src/components/portal/KioskCheckinClient.tsx` (Public After-Hours Key-Drop Kiosk)
- `apps/web/src/app/(counter)/counter/loaners/page.tsx` & `apps/web/src/components/counter/loaners/LoanersHubClient.tsx` (Staff 3-Tab Hub)
- `apps/web/src/app/(counter)/counter/loaners/agreements/[id]/print/page.tsx` (Printable Loaner Agreement Mode)

### 5.1 Public Kiosk (`/kiosk/[slug]`, `data-testid="z67-public-kiosk"`)
- Uses `PortalLayout` (`ThemeToggle` for `daylight` / `underlift`, `max-w-2xl`, `0px` overflow at `344px`/`720px`/`1440px`).
- Displays shop header (logo, name, address, phone, business hours, and pending night-drop queue indicator).
- Responsive form:
  - Customer Name, Phone, Email (optional), SMS notification opt-in
  - Vehicle Year, Make, Model, Color, License Plate, State, VIN (optional), Odometer
  - Service Concern + Walkaround Condition Notes + Walkaround Photo Notes/URLs (add/remove up to 6)
  - Optional Pre-Authorized Diagnostic Limit (`$0` / `$185` / custom) + authorization checkbox + reusable `<SignaturePad />`
- Submission transitions cleanly to the **Key-Tag Receipt Screen** (`data-testid="z67-kiosk-receipt"`) showing large `mono-code` Key-Tag (`KD-XXXXX`), drop-box locker prompt, timestamp, and shop phone — zero PII/cost internals exposed.

### 5.2 Staff Hub (`/counter/loaners`, `data-testid="z67-loaners-hub"`)
- **Header & KPI Strip (`tabular-nums`):**
  - Title: `Kiosk, Loaners & Shuttle` + **Open Public Kiosk →** link (`/kiosk/${publicSlug}`).
  - 4 KPI cards: **Night-Drop Queue**, **Loaner Fleet Availability**, **Active Agreements & Overdue**, **Shuttle Rides**.
- **3 Workspace Tabs:**
  1. **After-Hours Kiosk (`data-testid="loaners-tab-kiosk"`):**
     - Displays `KD-101` (`WAITING_KEYS`), `KD-102` (`CHECKED_IN`), and new kiosk submissions with vehicle, concern, walkaround notes, sanitized SVG signature preview, status actions (`Mark Keys Received`, `Cancel`), and **Convert to RO** (`data-testid="kiosk-convert-ro-btn-${id}"`) linking straight to `/counter/ro/${converted_ro_id}`.
  2. **Loaner Fleet & Agreements (`data-testid="loaners-tab-fleet"`):**
     - **+ Add Loaner Vehicle** button & **Check Out Loaner** modal (`SignaturePad`, DL & insurance expiry inputs, odometer/fuel out, due back).
     - Fleet cards (`LNR-01`, `LNR-02`) showing status (`AVAILABLE`, `CHECKED_OUT`, `MAINTENANCE`), odometer, fuel bar, and insurance/registration compliance badge (`VALID`, `EXPIRING_30D`, `EXPIRED`).
     - Agreements list showing `LA-2026-001`, driver/customer, due back, **Return Loaner** button (live `computeLoanerReturnSummary` fee calculator modal), and **Print Agreement** link (`/counter/loaners/agreements/${id}/print`).
  3. **Shuttle Dispatch (`data-testid="loaners-tab-shuttle"`):**
     - **+ New Shuttle Request** modal (`DROP_OFF | PICK_UP | ROUND_TRIP`, passenger, pickup/dropoff addresses, scheduled window, RO/driver selector).
     - Dispatch cards with status badges and 1-click transitions (`Assign Driver`, `Start Route`, `Complete`, `Cancel`).

### 5.3 Printable Loaner Agreement (`/counter/loaners/agreements/[id]/print`, `data-testid="z67-loaner-print"`)
- Renders shop branding, agreement #, vehicle details & VIN/plate, customer & driver's license / insurance verification, out/in odometer & fuel levels, rate schedule & itemized `BigInt` return charges, damage walkaround notes, and customer SVG signature with `Print Agreement` action (`window.print()`) and `print:shadow-none print:border-none` styling.

---

## 6. Stage 3 QA, RLS/EXPLAIN `< 15 ms`, Visual Close-Ups & `v0.22.0` Release Checklist

### 6.1 Database RLS & EXPLAIN Latency Proofs (`tests/rls/`)
- **`tests/rls/rls-penetration.test.ts`:**
  1. Assert `kiosk_dropoffs`, `loaner_vehicles`, `loaner_agreements`, and `shuttle_requests` have `relrowsecurity = true` and `relforcerowsecurity = true`.
  2. Assert `om_portal` gets `42501` on direct `SELECT`, `INSERT`, `UPDATE`, `DELETE` across all 4 tables, while `SELECT * FROM public.resolve_shop_kiosk_slug($1)` succeeds via `om_portal` and returns non-sensitive shop metadata + `pending_dropoff_count`.
  3. Assert `om_app` cross-shop isolation (Shop B sees `0` Shop A rows, `42501` on cross-shop `INSERT`/`UPDATE`).
  4. Assert `'portal_guest'` actorId and empty/unset `app.current_shop_id` never raise `22P02` and fail closed.
- **`tests/rls/explain-latency.test.ts`:**
  - Call `seedV122KioskLoanerDemo(pg.adminPool, pg.seed)`.
  - With `SET LOCAL enable_seqscan = off`, assert `Execution Time < 15 ms` and `0` `Seq Scan` across `idx_kiosk_dropoffs_shop_status_created`, `idx_loaner_vehicles_shop_status_unit`, `idx_loaner_vehicles_shop_compliance`, `uq_loaner_agreements_active_vehicle`, `idx_loaner_agreements_shop_status_due`, `idx_shuttle_requests_shop_status_window`, and `idx_shuttle_requests_shop_driver_status`.

### 6.2 Unit, Property & API Integration Tests
- **`packages/contracts/tests/v122.test.ts`:** Zod `.strict()` validation, walkaround photo bounds (`<= 6`), and SVG XSS firewall rejections (`<script>`, `onload=`, `javascript:`, `<foreignObject>`, `> 16 KB`).
- **`packages/finance/tests/loaners.test.ts` & `packages/finance/tests/loaners.property.test.ts`:**
  - Unit boundary tests (same-day return -> `daysOut = 1`, exact fuel match vs deficit, excess miles, late days, compliance `-1d`/`0d`/`30d`/`31d`).
  - **10,000-run `fast-check` property test** (`25_000` ms timeout) asserting zero cent drift and invariant conservation.
- **`apps/api/tests/kiosk-loaners-shuttle.test.ts`:**
  - Public kiosk GET/POST (zero PII/cost leak, SVG XSS rejection `400`, rate limit `429`).
  - Staff RBAC (`TECH` gets `403` on kiosk status/convert-to-ro, loaner vehicle/checkout/return, and unassigned shuttle dispatch; assigned driver can advance own shuttle status; `OWNER`/`MANAGER`/`SERVICE_ADVISOR` succeed).
  - Atomic `convert-to-ro` (creates customer, vehicle, RO + initial job, increments `shops.next_ro_number`, blocks duplicate conversion `409`).
  - Single active loaner mutex (`409 LOANER_NOT_AVAILABLE` on second checkout of `CHECKED_OUT` vehicle; `RETURNED` unlocks vehicle for re-checkout).

### 6.3 Playwright E2E, `axe-core`, Responsive & Visual Close-Ups (`tests/e2e/stage24-v122.spec.ts`)
1. **Public Kiosk Flow (`/kiosk/genuine-motors`):** Submit after-hours drop-off with `SignaturePad` stroke + walkaround notes; assert `z67-kiosk-receipt` key-tag screen (`KD-*`).
2. **Staff 3-Tab Hub (`/counter/loaners`):**
   - Sign in -> click `nav-loaners` (`Kiosk, Loaners & Shuttle`).
   - **Tab 1 (Kiosk):** Verify `KD-101`, `KD-102`, and newly submitted kiosk drop-off; click **Convert to RO** and verify RO creation.
   - **Tab 2 (Loaners):** Verify `LNR-01` (`CHECKED_OUT`), `LNR-02` (`AVAILABLE`, `EXPIRING_30D`); check out `LNR-02`, open **Print Agreement** (`/counter/loaners/agreements/[id]/print`), return vehicle with odometer/fuel delta, and verify computed total fee.
   - **Tab 3 (Shuttle):** Verify seeded rides, create new shuttle request, transition `REQUESTED -> ASSIGNED -> EN_ROUTE -> COMPLETED`.
3. **Responsive & `axe-core` Sweep:**
   - Sweep `/kiosk/genuine-motors`, `/counter/loaners`, and `/counter/loaners/agreements/[id]/print` across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes (`0px` horizontal overflow, `0` `axe-core` violations).
4. **1:1 Cropped Visual Close-Ups (`saveLocatorCloseup`):**
   - `Z67-kiosk-public-light-1440.png`
   - `Z67-kiosk-receipt-mobile-344.png`
   - `Z67-loaners-kiosk-tab-light-1440.png`
   - `Z67-loaners-fleet-dark-1440.png`
   - `Z67-shuttle-dispatch-light-1440.png`
   - `Z67-closeup-loaner-return-math-dark.png`

### 6.4 `v0.22.0` Release Checklist
- [ ] `git diff packages/db/src/seed.ts` shows **`0` diff lines** inside `seedTwoShops()`.
- [ ] `pnpm typecheck` passes with `0` errors.
- [ ] `pnpm build` passes across all workspace packages and Next.js static/dynamic pages.
- [ ] `pnpm test` passes (including `loaners.property.test.ts` 10,000 runs, `rls-penetration.test.ts`, `explain-latency.test.ts` `< 15 ms` / `0 Seq Scan`, and `kiosk-loaners-shuttle.test.ts`).
- [ ] `pnpm --filter @openmechanic/e2e test:e2e` passes all specs including `stage24-v122.spec.ts` (`0` `axe-core` violations, `0px` overflow across `1440px`/`720px`/`344px`, and all `Z67-*.png` screenshots inspected).
- [ ] `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` scans return `0` matches.
