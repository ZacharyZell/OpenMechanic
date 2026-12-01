# OpenMechanic V1.19 Architecture & Implementation Plan: Live OBD-II Bluetooth Scanner (Android SPP + Web BLE), Pre/Post-Scan DVI & Hardened Plate-to-VIN Intake (`v0.19.0`)

> **Owner:** V1.19 Architect (`@v119-architect`)  
> **Target Release:** OpenMechanic V1.19 (`v0.19.0`)  
> **Stage:** V1.19 Stage 1 Architecture & Implementation Plan (Gate 1 Target)  
> **Research Input:** [docs/research/16-obd2-bluetooth-and-plate-to-vin.md](file:///Users/zacharyzell/OpenMechanic/docs/research/16-obd2-bluetooth-and-plate-to-vin.md)  
> **Reference Codebase Inspected:** [packages/db/migrations/0006_dvi_measurements_and_dtcs.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0006_dvi_measurements_and_dtcs.sql), [packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql), [packages/db/migrations/0014_repair_info_wiring_and_confirmed_fixes.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0014_repair_info_wiring_and_confirmed_fixes.sql), [packages/db/migrations/0018_payroll_engine.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0018_payroll_engine.sql), [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [packages/db/src/client.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.test.ts), [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts), [packages/contracts/src/nhtsa.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/nhtsa.ts), [packages/contracts/src/portal.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/portal.ts), [apps/adapters/src/index.ts](file:///Users/zacharyzell/OpenMechanic/apps/adapters/src/index.ts), [apps/adapters/src/providers/labor-data.ts](file:///Users/zacharyzell/OpenMechanic/apps/adapters/src/providers/labor-data.ts), [apps/api/src/routes/dvi-media.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/dvi-media.ts), [apps/api/src/routes/intake.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/intake.ts), [apps/api/src/routes/integrations.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/integrations.ts), [apps/api/src/routes/repair-info.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/repair-info.ts), [apps/api/src/events.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/events.ts), [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [apps/web/src/app/(counter)/counter/intake/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/intake/page.tsx), [apps/web/src/app/(counter)/counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [apps/web/src/app/(bay)/bay/dvi/[roId]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(bay)/bay/dvi/%5BroId%5D/page.tsx), [apps/web/src/components/bay/DviBuilder.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/DviBuilder.tsx), [apps/web/src/components/bay/BayWorkbench.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/BayWorkbench.tsx), [apps/android/app/build.gradle.kts](file:///Users/zacharyzell/OpenMechanic/apps/android/app/build.gradle.kts), [apps/android/app/src/main/AndroidManifest.xml](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/AndroidManifest.xml), [apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt), [apps/android/app/src/main/java/com/openmechanic/app/ServerUrlValidator.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/ServerUrlValidator.kt).

---

## 1. Executive Summary & V1.19 Invariants

OpenMechanic V1.19 (`v0.19.0`) adds two shop-floor diagnostic & intake accelerators while preserving strict multi-tenant RLS isolation, zero-scraping compliance, and read-only vehicle safety:

1. **PostgreSQL OBD Scan Sessions & Tenant Plate Cache (`0019_obd_scans_and_plate_lookup.sql` + `packages/db/src/schema.ts`):**
   - Adds `obd_scan_sessions` (linked to `shop_id`, `ro_id`, `inspection_id`, `vehicle_id`, `scanned_by_user_id`, `scan_phase`, integer `battery_voltage_mv`, integer `odometer_km`, `readiness_jsonb`, `freeze_frame_jsonb`, `dtcs_jsonb`, bounded `raw_summary_text <= 16384` chars) and `plate_lookup_cache` (`UNIQUE (shop_id, state_code, plate_normalized)`).
   - Extends `inspection_dtcs` with `'PERMANENT'` status, `last_scan_session_id`, and `freeze_frame_jsonb`, and extends `shop_integrations.provider` CHECK constraint with `'plate_to_vin'`.
   - Adds composite indexes (`< 15 ms`), `ENABLE + FORCE ROW LEVEL SECURITY` for `om_app`, `REVOKE ALL FROM PUBLIC, om_portal`, and leaves `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) **100% untouched**.
2. **Pure SAE J1979 / ELM327 Parser, Simulator & Strict V1.19 Contracts (`packages/contracts/src/elm327.ts`, `packages/contracts/src/v119.ts`, `packages/contracts/src/portal.ts`, `packages/contracts/src/index.ts`):**
   - Pure TypeScript SAE J1979/ISO-TP parser (`parseElm327RawResponse`) handling `ATRV` integer millivolts, `0902` VIN reassembly (11-bit `7E8`, 29-bit `18DAF110`, `ATH0` colon-indexed, legacy KWP/J1850), `0101` MIL + spark/compression readiness monitors, `03`/`07`/`0A` DTC nibble decoding (`P`/`C`/`B`/`U`), `02xx` freeze-frame telemetry (`0202`, `0205`, `020C`, `020D`, `0206`, `0207`), deterministic simulator frame generator (`generateElm327SimulatorFrames`), and strict read-only command allowlist (**never** issuing `Mode 04` Clear).
   - Strict bounded Zod DTOs (`<= 4096` chars per raw frame field, `<= 16384` chars for `raw_summary_text`).
3. **SSRF-Hardened Plate-to-VIN Adapter (`apps/adapters/src/providers/plate-to-vin.ts`, `apps/adapters/src/index.ts`):**
   - `PlateToVinProvider` enforcing strict `https://` + host allowlist, DNS-resolved private/loopback/link-local/IPv6 IP blocking, `redirect: 'manual'` (`3xx` rejected), `4000 ms` timeout, plate/state normalization, BYO commercial lookup (`428 PARTNER_CREDENTIALS_REQUIRED` when unconfigured in `LIVE`), deterministic `SANDBOX` fallback, and `NhtsaVehicleProvider` VIN decode + safety alerts chaining.
4. **OBD Scan & Plate-to-VIN API (`apps/api/src/routes/obd-scans.ts`, `integrations.ts`, `events.ts`, `server.ts`):**
   - `POST /v1/inspections/:inspectionId/obd-scans` and `GET /v1/inspections/:inspectionId/obd-scans`: ECU VIN mismatch detection against `vehicles.vin`, `inspection_dtcs` upsert, `measurements_jsonb.battery.voltage` sync, matching against `dtc_diagnostic_trees` & `confirmed_fixes`, `dvi.obd_scanned` SSE broadcast, `audit_logs`, and `POST /v1/inspections/:inspectionId/obd-scans/:scanId/apply-ecu-vin`.
   - `POST /v1/vehicles/plate-to-vin`: 4-step pipeline (**Local Vehicle -> `plate_lookup_cache` -> BYO Commercial/`SANDBOX` -> NHTSA vPIC chaining**).
   - `integrations.ts`: adds `'plate_to_vin'` to `INTEGRATION_PROVIDERS`, validates any supplied `base_url` against HTTPS SSRF rules before encrypting.
5. **Web UI (`apps/web` — `Z64`):**
   - `ObdLiveScannerModal.tsx` (`data-testid="z64-obd-scanner-modal"`) on `/bay/dvi/[roId]` (`DviBuilder.tsx`) + quick link on `/bay` (`BayWorkbench.tsx`), supporting Android SPP bridge, Web Bluetooth BLE GATT (`FFF0`/`FFE0`/`18F0`/Nordic UART), and Deterministic Simulator / Raw Hex Paste, Pre/Diag/Post phase diff, VIN mismatch banner, readiness grid, freeze-frame chips, and 1-click links into Repair Info DTC Trees, Confirmed Fixes, and BYO ALLDATA.
   - **Plate-to-VIN Lookup Bar** (`data-testid="z64-plate-lookup-bar"`) on `/counter/intake` (`apps/web/src/app/(counter)/counter/intake/page.tsx`) auto-populating VIN, YMM, recalls, and local vehicle match.
   - **Settings `plate_to_vin` card** in `/counter/settings` (`apps/web/src/app/(counter)/counter/settings/page.tsx`).
6. **Android Native Classic SPP & Origin-Verified Bridge (`apps/android` — `11900` / `"1.19.0"`):**
   - `AndroidManifest.xml` Android 8–15 Bluetooth permissions (`BLUETOOTH_CONNECT`, `BLUETOOTH_SCAN` `neverForLocation`, legacy `maxSdkVersion="30"`).
   - Pure JVM `Elm327Protocol.kt` + `Elm327ProtocolTest.kt` JUnit 4 test suite.
   - `AndroidObdBridge.kt` + `MainActivity.kt` integration enforcing `ServerUrlValidator.classifyNavigation(...) == NavigationDecision.IN_APP` and `SHOP_STAFF_BAY` mode on every `@JavascriptInterface` call.
   - `apps/android/app/build.gradle.kts` bumped to `versionCode = 11900`, `versionName = "1.19.0"`.
7. **Stage 3 Acceptance:** `tests/e2e/stage21-v119.spec.ts`, `0019` RLS/EXPLAIN `< 15 ms` tests, `Z64` 1:1 cropped + Light/Dark captures across `1440px`/`720px`/`344px`, and `DEBRAND_CLEAN` (`0` matches of banned legacy brand string).

### Explicit Safety & Isolation Invariants
- **NEVER Auto-Issue `Mode 04` Clear:** Enforced in both TypeScript (`elm327.ts`, `obd-scans.ts`) and Kotlin (`Elm327Protocol.kt`, `AndroidObdBridge.kt`) via explicit read-only command allowlists.
- **Zero `seedTwoShops()` Edits:** Shop A baseline (`1` customer, `100` ROs, `210` line items) stays untouched.
- **Zero Cross-Tenant Leakage & Portal Blocking:** `obd_scan_sessions` and `plate_lookup_cache` enforce `ENABLE + FORCE ROW LEVEL SECURITY` for `om_app` and `REVOKE ALL FROM PUBLIC, om_portal`.
- **Origin-Verified Android WebView Bridge:** `AndroidObdBridge` fails closed unless `ServerUrlValidator.classifyNavigation(currentUrl, activeServerUrl) == NavigationDecision.IN_APP` and `DeviceSetupMode.SHOP_STAFF_BAY` is active.
- **SSRF Zero-Trust Outbound HTTP:** `PlateToVinProvider` enforces `https://` host allowlist + DNS-resolved private/loopback/link-local/IPv6 IP blocking + `redirect: 'manual'` + `4000 ms` timeout.
- **`DEBRAND_CLEAN`:** Zero occurrences of banned legacy demo brand strings across all new or modified files.

---

## 2. Database Migration `0019_obd_scans_and_plate_lookup.sql` & Drizzle Schema

**Target Files (Stage 2A `db-builder`):**
- `packages/db/migrations/0019_obd_scans_and_plate_lookup.sql`
- `packages/db/src/schema.ts`
- `packages/db/src/client.test.ts` (assert `obdScanSessions` and `plateLookupCache` table exports)

### 2.1 Migration SQL Specification (`packages/db/migrations/0019_obd_scans_and_plate_lookup.sql`)

```sql
-- OpenMechanic V1.19 Migration: OBD-II Scan Sessions & Tenant Plate-to-VIN Cache
-- Strict tenant isolation (ENABLE + FORCE RLS), immutable scan history, <15ms composite indexes.

-- ============================================================================
-- 1. obd_scan_sessions
-- ============================================================================
CREATE TABLE public.obd_scan_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE CASCADE,
  inspection_id UUID NOT NULL REFERENCES public.inspections(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  scanned_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  scan_phase TEXT NOT NULL
    CHECK (scan_phase IN ('PRE_SCAN', 'DIAGNOSTIC', 'POST_SCAN')),
  transport_type TEXT NOT NULL
    CHECK (transport_type IN ('ANDROID_SPP', 'WEB_BLE', 'SIMULATOR', 'MANUAL_PASTE')),
  adapter_name TEXT,
  protocol_name TEXT,
  ecu_vin VARCHAR(17),
  vin_match_status TEXT NOT NULL DEFAULT 'NOT_AVAILABLE'
    CHECK (vin_match_status IN ('MATCH', 'MISMATCH', 'VEHICLE_VIN_MISSING', 'NOT_AVAILABLE')),
  battery_voltage_mv INTEGER
    CHECK (battery_voltage_mv IS NULL OR (battery_voltage_mv >= 0 AND battery_voltage_mv <= 60000)),
  odometer_km INTEGER
    CHECK (odometer_km IS NULL OR (odometer_km >= 0 AND odometer_km <= 5000000)),
  mil_on BOOLEAN NOT NULL DEFAULT false,
  confirmed_dtc_count INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_dtc_count >= 0),
  readiness_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(readiness_jsonb) = 'object'),
  freeze_frame_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(freeze_frame_jsonb) = 'object'),
  dtcs_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(dtcs_jsonb) = 'array'),
  raw_summary_text TEXT
    CHECK (raw_summary_text IS NULL OR char_length(raw_summary_text) <= 16384),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_obd_scan_sessions_shop_insp_created
  ON public.obd_scan_sessions (shop_id, inspection_id, created_at DESC);

CREATE INDEX idx_obd_scan_sessions_shop_ro_created
  ON public.obd_scan_sessions (shop_id, ro_id, created_at DESC);

CREATE INDEX idx_obd_scan_sessions_shop_vehicle_created
  ON public.obd_scan_sessions (shop_id, vehicle_id, created_at DESC);

-- ============================================================================
-- 2. Extend inspection_dtcs for Mode 0A ('PERMANENT') & Scan Session Lineage
-- ============================================================================
DO $$
DECLARE
  chk_name TEXT;
BEGIN
  SELECT conname INTO chk_name
  FROM pg_constraint
  WHERE conrelid = 'public.inspection_dtcs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%status%';

  IF chk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.inspection_dtcs DROP CONSTRAINT %I;', chk_name);
  END IF;
END
$$;

ALTER TABLE public.inspection_dtcs
  ADD CONSTRAINT chk_inspection_dtcs_status
  CHECK (status IN ('ACTIVE', 'PENDING', 'PERMANENT', 'HISTORY', 'CLEARED'));

ALTER TABLE public.inspection_dtcs
  ADD COLUMN IF NOT EXISTS last_scan_session_id UUID
    REFERENCES public.obd_scan_sessions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS freeze_frame_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ============================================================================
-- 3. plate_lookup_cache (Strictly Tenant-Scoped Plate-to-VIN Cache)
-- ============================================================================
CREATE TABLE public.plate_lookup_cache (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  state_code TEXT NOT NULL CHECK (state_code ~ '^[A-Z]{2}$'),
  plate_normalized TEXT NOT NULL CHECK (char_length(plate_normalized) BETWEEN 2 AND 10),
  provider TEXT NOT NULL,
  vin VARCHAR(17) NOT NULL,
  vin_check_digit_valid BOOLEAN NOT NULL DEFAULT false,
  year INTEGER,
  make TEXT,
  model TEXT,
  trim TEXT,
  engine TEXT,
  transmission TEXT,
  drivetrain TEXT,
  commercial_payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(commercial_payload_jsonb) = 'object'),
  nhtsa_decode_jsonb JSONB,
  safety_alerts_jsonb JSONB,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, state_code, plate_normalized)
);

CREATE INDEX idx_plate_lookup_cache_shop_plate_exp
  ON public.plate_lookup_cache (shop_id, state_code, plate_normalized, expires_at DESC);

CREATE INDEX idx_vehicles_shop_plate_norm
  ON public.vehicles (
    shop_id,
    upper(plate_state),
    upper(regexp_replace(license_plate, '[^A-Za-z0-9]', '', 'g'))
  )
  WHERE license_plate IS NOT NULL AND plate_state IS NOT NULL;

-- ============================================================================
-- 4. Extend shop_integrations.provider CHECK (preserve 11 existing + 'plate_to_vin')
-- ============================================================================
DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.shop_integrations'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%twilio%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.shop_integrations DROP CONSTRAINT %I;', c_name);
  END IF;
END
$$;

ALTER TABLE public.shop_integrations
  ADD CONSTRAINT shop_integrations_provider_check
  CHECK (lower(provider) IN (
    'twilio',
    'stripe',
    'partstech',
    'worldpac',
    'nexpart',
    'carfax',
    'smtp',
    'motor_daas',
    'autodata',
    'haynespro',
    'quickbooks',
    'plate_to_vin'
  ));

-- ============================================================================
-- 5. Strict Tenant RLS & Role Grants (ENABLE + FORCE RLS; zero om_portal access)
-- ============================================================================
ALTER TABLE public.obd_scan_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.obd_scan_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.plate_lookup_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plate_lookup_cache FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.obd_scan_sessions
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

CREATE POLICY tenant_isolation ON public.plate_lookup_cache
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

REVOKE ALL ON public.obd_scan_sessions, public.plate_lookup_cache FROM PUBLIC;
REVOKE ALL ON public.obd_scan_sessions, public.plate_lookup_cache FROM om_portal;

-- Scan sessions are append-only diagnostic artifacts for om_app
GRANT SELECT, INSERT ON public.obd_scan_sessions TO om_app;
REVOKE UPDATE, DELETE ON public.obd_scan_sessions FROM om_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.plate_lookup_cache TO om_app;
```

### 2.2 Drizzle Schema Updates (`packages/db/src/schema.ts`)

1. Update `inspectionDtcs` (around [schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts#L1070-L1094)) to include:
   - `lastScanSessionId: uuid('last_scan_session_id')` (nullable foreign reference to `obd_scan_sessions.id`)
   - `freezeFrameJsonb: jsonb('freeze_frame_jsonb').notNull().default({})`
2. Append section `26. V1.19 Live OBD-II Scan Sessions & Tenant Plate-to-VIN Cache`:
   - `obdScanSessions = pgTable('obd_scan_sessions', { ... })` matching every column and type above (`batteryVoltageMv: integer('battery_voltage_mv')`, `odometerKm: integer('odometer_km')`, `readinessJsonb`, `freezeFrameJsonb`, `dtcsJsonb`, `rawSummaryText`, etc.).
   - `plateLookupCache = pgTable('plate_lookup_cache', { ... })` matching every column above (`stateCode`, `plateNormalized`, `provider`, `vin`, `vinCheckDigitValid`, `year`, `make`, `model`, `trim`, `engine`, `transmission`, `drivetrain`, `commercialPayloadJsonb`, `nhtsaDecodeJsonb`, `safetyAlertsJsonb`, `hitCount`, `fetchedAt`, `expiresAt`, `createdAt`, `updatedAt`).

---

## 3. Pure ELM327 Parser, Simulator & V1.19 Contracts (`packages/contracts`)

**Target Files (Stage 2A `contracts-builder`):**
- `packages/contracts/src/portal.ts` (extend `DtcStatusSchema` with `'PERMANENT'`)
- `packages/contracts/src/elm327.ts`
- `packages/contracts/src/v119.ts`
- `packages/contracts/src/index.ts` (export `./elm327.js` and `./v119.js`)
- `packages/contracts/tests/elm327.test.ts` (pure unit test suite)

### 3.1 `packages/contracts/src/elm327.ts` — Pure SAE J1979 / ISO-TP Parser & Simulator

Zero Node-only or DOM-only dependencies so both backend (`apps/api`) and frontend (`apps/web`) import the exact same deterministic parser.

#### A. Read-Only Command Allowlist (`NEVER Mode 04`)
```ts
export const ELM327_ALLOWED_AT_COMMANDS = [
  'ATZ', 'ATE0', 'ATL0', 'ATS0', 'ATSP0', 'ATH0', 'ATH1', 'ATRV', 'ATDPN',
] as const;

export const ELM327_ALLOWED_OBD_PREFIXES = [
  '0100', '0101', '01A6',
  '0202', '020200', '0205', '020500', '0206', '020600',
  '0207', '020700', '020C', '020C00', '020D', '020D00',
  '03', '07', '0902', '0A',
] as const;

export function isReadOnlyObdCommand(rawCommand: string): boolean
```
- Normalizes `rawCommand.trim().toUpperCase().replace(/\s+/g, '')`.
- Rejects anything not in the exact allowlist (explicitly blocking `04`, `08`, `AT BI`, `AT PP`, `AT BRD`, `AT BRT`, `14`, `2E`, `31`).
- `assertReadOnlyObdCommand(cmd)` throws `Elm327ReadOnlyViolationError` if a forbidden command is ever constructed or passed.

#### B. Pure Parsers
1. **`parseElm327BatteryMv(raw: string): number | null`:**
   - Matches `(\d+(?:\.\d+)?)\s*V?` in `ATRV` output; converts via integer decimal splitting (`whole * 1000 + fracPaddedTo3`)—zero IEEE-754 float math—and clamps `0..60000` mV (`12.6V -> 12600`, `14.18V -> 14180`).
2. **`parseElm327Vin0902(raw: string): string | null`:**
   - Strips `\r`, `\0`, `>`, `SEARCHING...`, `NO DATA`.
   - Supports three framing styles:
     - **CAN `ATH1` (11-bit `^[0-9A-F]{3}` e.g. `7E8`, `7E9`, or 29-bit `^[0-9A-F]{8}` e.g. `18DAF110`):** Groups frames by ECU header ID (preferring `7E8` or `18DAF110`). Reassembles ISO-TP First Frame (`10 LL ...`, `totalLen = ((b0 & 0x0F) << 8) | b1`) + Consecutive Frames (`21..2F`, wrapping sequence) sliced to `totalLen`, strips `49 02 01` header and trailing CAN padding (`00`/`55`/`AA`), converts printable ASCII (`0x30..0x39`, `0x41..0x5A`) to 17-char VIN.
     - **CAN `ATH0` colon-indexed multi-line (`014\n0: 49 02 01 ...\n1: ...\n2: ...`):** Strips `<index>:` prefixes, concatenates hex bytes, strips `49 02 01`, decodes 17 ASCII chars.
     - **Legacy KWP2000 / ISO 9141-2 / J1850 (`49 02 01 00 00 00 31`, `49 02 02 ...`):** Strips optional 3-byte legacy header + `49 02 <idx>` + leading `0x00` padding, concatenates printable ASCII across messages `01..05`.
   - Normalizes via `normalizeVin()` and verifies 17-char format `/^[A-HJ-NPR-Z0-9]{17}$/`.
3. **`parseElm327Readiness0101(raw: string): ObdReadinessSummary | null`:**
   - Extracts `[A, B, C, D]` following `41 01` (with or without CAN length byte & header).
   - `mil_on = (A & 0x80) !== 0`, `confirmed_dtc_count = A & 0x7F`.
   - `ignition_type = (B & 0x08) !== 0 ? 'COMPRESSION' : 'SPARK'`.
   - Builds `monitors` array (`id`, `label`, `category: 'CONTINUOUS' | 'NON_CONTINUOUS'`, `supported`, `ready`) using SAE J1979 inverted polarity (`0` = Ready, `1` = Not Ready) for Continuous (`Misfire`, `Fuel System`, `Components`) and Spark vs. Compression Non-Continuous (`Catalyst`/`NMHC Catalyst`, `Heated Catalyst`/`NOx SCR`, `EVAP`, `Secondary Air`/`Boost Pressure`, `O2 Sensor`/`Exhaust Gas Sensor`, `O2 Sensor Heater`/`PM Filter`, `EGR/VVT`).
4. **`parseElm327Dtcs(raw: string, mode: '03' | '07' | '0A'): ParsedObdDtc[]`:**
   - Expected response SID: `'03' -> 0x43`, `'07' -> 0x47`, `'0A' -> 0x4A`; status mapping: `'03' -> 'ACTIVE'`, `'07' -> 'PENDING'`, `'0A' -> 'PERMANENT'`.
   - Handles single-frame CAN (`[len] [43/47/4A] [count] [dtc1_hi] [dtc1_lo] ...`), multi-frame CAN ISO-TP (`10 LL [43/47/4A] [count] ...` + `21 ...`), and legacy non-CAN (`[43/47/4A] [dtc1_hi] [dtc1_lo] ...` without count byte).
   - Decodes 2-byte pairs `[b1, b2]` (skipping `0x0000` padding) into `^[PBCU][0-9A-F]{4}$`:
     - System char `['P', 'C', 'B', 'U'][(b1 >> 6) & 0x03]`
     - 2nd digit `String((b1 >> 4) & 0x03)`
     - 3rd digit `(b1 & 0x0F).toString(16).toUpperCase()`
     - 4th–5th digits `b2.toString(16).toUpperCase().padStart(2, '0')`
   - Deduplicates by `(code, status)` preserving order.
5. **`parseElm327FreezeFrame(frames: Record<string, string | undefined>): ObdFreezeFrameSnapshot`:**
   - Decodes `0202`/`020200` (`42 02 [00] A B` -> `trigger_dtc`), `0205`/`020500` (`coolant_temp_c = A - 40`, `coolant_temp_f`), `020C`/`020C00` (`engine_rpm = Math.round(((A << 8) | B) / 4)`), `020D`/`020D00` (`vehicle_speed_kmh = A`, `vehicle_speed_mph`), `0206`/`020600` (`stft_b1_pct_tenths`), `0207`/`020700` (`ltft_b1_pct_tenths`), plus `summary_note` string.
6. **`parseElm327RawResponse(input: Elm327RawFramesInput | string): ParsedElm327ScanResult`:**
   - Unified entry point accepting either structured `Elm327RawFramesInput` (`{ atrv, atdpn, pid0101, mode03, mode07, mode0A, mode0902, pid01A6, freezeFrame, rawTranscript }`) OR a single raw ELM327 transcript string (splitting command/response blocks).
   - Rejects with `Elm327ReadOnlyViolationError` if any command token in `rawTranscript` or keys attempts `Mode 04` (`^04\b`).
   - Returns `{ protocol_name, ecu_vin, vin_check_digit_valid, battery_voltage_mv, odometer_km, readiness, freeze_frame, dtcs, raw_summary_text }` with `raw_summary_text` deterministically truncated to `<= 16384` chars.
7. **`generateElm327SimulatorFrames(preset: Elm327SimulatorPreset, overrideVin?: string): Elm327SimulatorOutput`:**
   - Deterministic presets:
     - `'MISFIRE_P0300_P0420'`: 11-bit CAN `7E8`, `ATRV` `12.6V`, `0101` MIL ON + 2 confirmed, `03` `P0300` + `P0420`, `07` `P0171`, `0A` `P0420`, `02xx` freeze frame (`2450 RPM`, `91°C`, `64 km/h`, `LTFT +16.4%`).
     - `'CLEAN_POST_SCAN'`: MIL OFF, `0` DTCs on `03`/`07`/`0A`, all monitors `READY`, `14.1V`.
     - `'VIN_MISMATCH_P0171'`: 29-bit CAN `18DAF110`, mismatched valid VIN `1FTFW1E84MFA00001` (valid check digit), `P0171` Confirmed.
     - `'DIESEL_COMPRESSION_P0401'`: `0101` Compression ignition (`B.3 = 1`), `P0401` Confirmed.
   - All generated frames round-trip cleanly through `parseElm327RawResponse()`.

### 3.2 `packages/contracts/src/v119.ts` — Strict Bounded Zod DTOs

- **Bounded Constants:** `MAX_ELM327_FRAME_LEN = 4096`, `MAX_OBD_RAW_SUMMARY_LEN = 16384`, `MAX_OBD_DTCS_PER_SCAN = 64`.
- **Enums:**
  - `ObdScanPhaseValues = ['PRE_SCAN', 'DIAGNOSTIC', 'POST_SCAN'] as const`
  - `ObdTransportTypeValues = ['ANDROID_SPP', 'WEB_BLE', 'SIMULATOR', 'MANUAL_PASTE'] as const`
  - `VinMatchStatusValues = ['MATCH', 'MISMATCH', 'VEHICLE_VIN_MISSING', 'NOT_AVAILABLE'] as const`
  - `PlateLookupSourceValues = ['LOCAL_VEHICLE', 'CACHE', 'COMMERCIAL_LIVE', 'SANDBOX'] as const`
  - `PlateVendorDriverValues = ['carfax', 'vinaudit', 'vehicledatabases', 'custom_https'] as const`
- **OBD Request/Response Schemas:**
  - `Elm327RawFramesInputSchema` (`.strict()`): every string field (`atrv`, `atdpn`, `pid0101`, `mode03`, `mode07`, `mode0A`, `mode0902`, `pid01A6`, `rawTranscript`, and `freezeFrame` record values) strictly bounded `.max(4096)` (and `rawTranscript` `.max(16384)`).
  - `CreateObdScanBodySchema` (`.strict()`): `scan_phase`, `transport_type`, optional `adapter_name` `.max(120)`, optional `protocol_name` `.max(64)`, optional `odometer_km` int `0..5_000_000`, optional `raw_frames: Elm327RawFramesInputSchema`, optional pre-parsed `ecu_vin`, `battery_voltage_mv` int `0..60_000`, `readiness`, `freeze_frame`, `dtcs` (`.max(64)`), `raw_summary_text` `.max(16384)`, `mark_missing_active_cleared` boolean default `false`. Refined to forbid any raw command containing `04` Clear.
  - `ObdScanMatchedDtcSchema`: `code`, `system`, `severity`, `status`, `description`, `freeze_frame_note`, `matched_tree` (`{ id, title, source_type } | null`), `confirmed_fixes_count`, `top_confirmed_fix` (`{ id, fix_title, median_labor_hours, success_count } | null`), `repair_info_url`, `alldata_url`.
  - `ObdScanDiffSchema`: `baseline_scan_id`, `resolved_codes: string[]`, `remaining_codes: string[]`, `new_codes: string[]`.
  - `ObdScanSessionDtoSchema`, `CreateObdScanResponseSchema`, `ListObdScansResponseSchema`, `ApplyEcuVinResponseSchema`.
- **Plate-to-VIN Request/Response Schemas:**
  - `PlateToVinBodySchema` (`.strict()`): `plate` (`.min(2).max(16)`), `state_code` (`.trim().toUpperCase().regex(/^[A-Z]{2}$/)`), `mode` (`'LIVE' | 'SANDBOX'`, default `'LIVE'`), `force_refresh` (`boolean`, default `false`), `include_safety_alerts` (`boolean`, default `true`).
  - `PlateToVinResponseSchema`: `source`, `cache_hit`, `is_sandbox`, `provider`, `plate_normalized`, `state_code`, `vin`, `vin_check_digit_valid`, `local_vehicle`, `decode`, `safety_alerts`, `fetched_at`, `expires_at`.

---

## 4. SSRF-Hardened Plate-to-VIN Provider (`apps/adapters/src/providers/plate-to-vin.ts`)

**Target Files (Stage 2A `adapters-builder`):**
- `apps/adapters/src/providers/plate-to-vin.ts`
- `apps/adapters/src/index.ts` (export `./providers/plate-to-vin.js`)
- `apps/adapters/tests/plate-to-vin.test.ts`

### 4.1 Plate Normalization & Vendor Allowlist
- `normalizeLicensePlate(raw: string)`: `raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')` — must be `2..10` alphanumeric chars, otherwise throws `PlateAdapterError('INVALID_PLATE', 400)`.
- `normalizeStateCode(raw: string)`: `raw.trim().toUpperCase()` — must match `/^[A-Z]{2}$/`, otherwise throws `PlateAdapterError('INVALID_STATE_CODE', 400)`.
- **Built-in Official Vendor Allowlist:**
  ```ts
  export const PLATE_VENDOR_ALLOWLIST: Record<PlateVendorDriver, {
    defaultBaseUrl: string;
    allowedHosts: readonly string[];
  }> = {
    carfax: { defaultBaseUrl: 'https://api.carfax.com', allowedHosts: ['api.carfax.com'] },
    vinaudit: { defaultBaseUrl: 'https://api.vinaudit.com', allowedHosts: ['api.vinaudit.com'] },
    vehicledatabases: { defaultBaseUrl: 'https://api.vehicledatabases.com', allowedHosts: ['api.vehicledatabases.com'] },
    autocheck: { defaultBaseUrl: 'https://api.autocheck.com', allowedHosts: ['api.autocheck.com'] },
    custom_https: { defaultBaseUrl: '', allowedHosts: [] }, // requires shop-configured allowlisted hostname
  };
  ```

### 4.2 Strict HTTPS SSRF Guard (`assertSafePlateApiUrl`)
Every outbound commercial Plate-to-VIN URL (both default and shop-configured `base_url`) MUST pass `assertSafePlateApiUrl(rawUrl, allowedHosts, dnsLookupFn)`:
1. **Protocol & Structure:**
   - Parse with `new URL(rawUrl)`.
   - Require `url.protocol === 'https:'` (reject `http:`, `file:`, `ftp:`, `data:`, etc. with `403 PLATE_SSRF_BLOCKED`).
   - Reject `url.username !== '' || url.password !== ''`.
   - Reject non-standard ports (`url.port !== '' && url.port !== '443'`).
   - Reject literal IP hosts (`net.isIP(hostname) !== 0`) including decimal/octal/IPv6-literal forms (`127.0.0.1`, `2130706433`, `[::1]`) and localhost/internal domain suffixes (`localhost`, `*.localhost`, `*.local`, `*.internal`, `metadata.google.internal`).
   - Enforce **strict host allowlist**: `hostname` must be in `allowedHosts` (or for `custom_https`, match shop's configured `allowed_host` / explicit `allowlistedHosts` option after passing public-DNS validation).
2. **DNS Resolution & Private/Special IPv4/IPv6 Blocking:**
   - Call `await dnsLookupFn(hostname, { all: true, verbatim: true })` (defaulting to `node:dns/promises` `lookup`). Reject empty results.
   - Check **every** resolved IP address (`isBlockedIpAddress(ip)`):
     - **IPv4 Blocked Ranges:** `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`.
     - **IPv6 Blocked Ranges:** `::/128`, `::1/128`, `::ffff:0:0/96` (extract embedded IPv4 — both dotted `::ffff:127.0.0.1` and hex `::ffff:7f00:1` — and run IPv4 CIDR check!), `fc00::/7` (ULA), `fe80::/10` (link-local), `ff00::/8` (multicast).
3. **Fetch Execution Hardening:**
   - `redirect: 'manual'` — if `res.status >= 300 && res.status < 400`, immediately throw `PlateAdapterError('UPSTREAM_REDIRECT_BLOCKED', 502)`.
   - `AbortController` timeout strictly set to **`4000` ms** (`4s`).

### 4.3 Sandbox Fallback & NHTSA vPIC Chaining
- **`SANDBOX` Mode:** Zero outbound HTTP to commercial plate vendors. Deterministically maps well-known demo/test plates (e.g., `CA` + `7ABC123` -> `1HGCV1F30JA000001` 2018 Honda Accord; `CA` + `8XYZ999` -> `1FTFW1E84MFA00001` 2021 Ford F-150; any other `(state_code, plate_normalized)` deterministically selects from a pool of ISO 3779 check-digit-valid VIN fixtures), marks `is_sandbox: true`, `provider: 'SANDBOX'`.
- **`LIVE` Mode:** Requires decrypted `shop_integrations` credentials (`api_key` and `vendor_driver`). If absent, throws `PartnerCredentialsRequiredError('plate_to_vin', ['api_key', 'vendor_driver'])` (mapped to HTTP `428 PARTNER_CREDENTIALS_REQUIRED` with `sandbox_available: true`).
- **NHTSA vPIC Chaining:** Once `vin` is obtained, calls `nhtsaProvider.decodeVin(vin)` and (when `includeSafetyAlerts` and core YMM decoded) `nhtsaProvider.getSafetyAlerts({ year, make, model })`. If NHTSA fails or times out, preserves the commercial/sandbox YMM with `decode.decoded = false` and `fallbackReason`.

---

## 5. Backend API Specification (`apps/api/src/`)

**Target Files (Stage 2B `api-builder`):**
- `apps/api/src/events.ts` (add `'dvi.obd_scanned'` to `DomainEventType`)
- `apps/api/src/routes/integrations.ts` (add `'plate_to_vin'` to `INTEGRATION_PROVIDERS`, `buildMaskedPreview`, `PutIntegrationBodySchema` flat fields `vendor_driver`, `base_url`, `api_secret`, and `assertSafePlateApiUrl` check on `base_url`)
- `apps/api/src/routes/obd-scans.ts` (register `registerObdScanRoutes(app, ctx, options)`)
- `apps/api/src/server.ts` (wire `registerObdScanRoutes` + optional `BuildAppOptions` overrides: `plateToVinProvider?: PlateToVinProvider`, `plateFetchFn?: typeof fetch`, `plateDnsLookupFn?: PlateDnsLookupFn`)
- `apps/api/tests/v119.test.ts`

### 5.1 OBD Scan Endpoints (`apps/api/src/routes/obd-scans.ts`)

| Endpoint | Roles | Behavior & Error Codes |
| :--- | :--- | :--- |
| `POST /v1/inspections/:inspectionId/obd-scans` | Authenticated shop staff (`TECH`, `SERVICE_ADVISOR`, `MANAGER`, `OWNER`, `PARTS_MANAGER`, `BOOKKEEPER`) | 1. Validate `inspectionId` UUID & `CreateObdScanBodySchema`. Reject any `Mode 04` command (`400 COMMAND_FORBIDDEN_READ_ONLY`).<br>2. If `raw_frames` is present, parse deterministically via `parseElm327RawResponse(body.raw_frames)`.<br>3. Inside `runTenantTx`: lock `inspections` row (`FOR UPDATE`), join `repair_orders` & `vehicles` (`404 INSPECTION_NOT_FOUND` if missing).<br>4. Compute `vin_match_status`: `'MATCH'` if `ecu_vin === vehicle.vin`, `'MISMATCH'` if both present and differ, `'VEHICLE_VIN_MISSING'` if `ecu_vin` present & `vehicle.vin` null, else `'NOT_AVAILABLE'`.<br>5. Insert immutable `obd_scan_sessions` row (`battery_voltage_mv`, `odometer_km`, `readiness_jsonb`, `freeze_frame_jsonb`, `dtcs_jsonb`, `raw_summary_text <= 16384`).<br>6. If `battery_voltage_mv != null`, merge `battery.voltage = Number((battery_voltage_mv / 1000).toFixed(2))` into `inspections.measurements_jsonb` (preserving tires/brakes/CCA). If `odometer_km != null`, update `vehicles.odometer_last` (`GREATEST`) when appropriate.<br>7. For each decoded DTC (`ACTIVE` / `PENDING` / `PERMANENT`), upsert `inspection_dtcs` on `(shop_id, inspection_id, code, status)` updating `last_scan_session_id`, `freeze_frame_jsonb`, `freeze_frame_note`, `scan_tool_source`. On `POST_SCAN` with `mark_missing_active_cleared: true`, mark `ACTIVE` codes on this inspection not in Mode `03` as `'CLEARED'`.<br>8. Match all current inspection DTCs against `dtc_diagnostic_trees` (`shop_id IS NULL OR shop_id = $shopId`) and `confirmed_fixes` (`shop_id = $shopId`), building `matched_dtcs` with 1-click `repair_info_url` and `alldata_url` (`/counter/repair-info?...` & `https://my.alldata.com/repair/#/search?...`).<br>9. Append `audit_logs` (`OBD_SCAN_RECORDED`, plus `OBD_ECU_VIN_MISMATCH` if `vin_match_status === 'MISMATCH'`).<br>10. Publish SSE `dvi.obd_scanned` (with `{ roId, inspectionId, scanId, scanPhase, vinMatchStatus, dtcCount }`) and `dvi.updated`. Return `201`. |
| `GET /v1/inspections/:inspectionId/obd-scans` | Authenticated shop staff | Lists `obd_scan_sessions` for `inspectionId` (`ORDER BY created_at DESC`), computes `pre_vs_post_diff` (earliest `PRE_SCAN` vs latest `POST_SCAN` or latest scan), and returns enriched `matched_dtcs` + `vehicle_vin` + `ro_id`. `404` if inspection missing. |
| `POST /v1/inspections/:inspectionId/obd-scans/:scanId/apply-ecu-vin` | Authenticated shop staff | When scan has a valid 17-char `ecu_vin` and `vehicles.vin` is null (or `force_overwrite: true` for `OWNER|MANAGER|SERVICE_ADVISOR`), updates `vehicles.vin`, `vin_check_digit_valid`, runs `nhtsaProvider.decodeVin` outside PG lock, updates YMM if blank, logs `APPLY_OBD_ECU_VIN` to `audit_logs`, publishes `ro.updated` + `dvi.obd_scanned`. |

### 5.2 Plate-to-VIN Endpoint (`POST /v1/vehicles/plate-to-vin`)

| Step | Execution & Lock Hygiene |
| :--- | :--- |
| **1. Validate & Normalize** | Parse `PlateToVinBodySchema` (`plate`, `state_code`, `mode`, `force_refresh`, `include_safety_alerts`). Normalize `plate_normalized` (`2..10` A-Z0-9) and `state_code` (`^[A-Z]{2}$`). |
| **2. Local Vehicle Check** | Inside `runTenantTx`, query `vehicles` joined with `customers` where `upper(plate_state) = $1 AND upper(regexp_replace(license_plate, '[^A-Za-z0-9]', '', 'g')) = $2` using `idx_vehicles_shop_plate_norm`. If found with a 17-char `vin` and `!force_refresh`: return `200` with `source: 'LOCAL_VEHICLE'`, `local_vehicle`, `vin`, `decode`, `safety_alerts` (chaining NHTSA outside TX if `nhtsa_decode_jsonb` absent). |
| **3. Tenant Cache Check** | If `!force_refresh`, inside `runTenantTx`, check `plate_lookup_cache` for `(shop_id, state_code, plate_normalized)` where `expires_at > now()`. On hit, increment `hit_count = hit_count + 1`, append `audit_logs` (`PLATE_TO_VIN_LOOKUP`, `cache_hit: true`), and return `200` with `source: 'CACHE'`, `cache_hit: true`. |
| **4. Credentials & Outbound Lookup (Outside PG Locks)** | Inside short `runTenantTx`, load decrypted `shop_integrations` for `'plate_to_vin'`. Close TX **before** network calls! If `mode === 'LIVE'` and unconfigured, return **`428 PARTNER_CREDENTIALS_REQUIRED`** (`{ code: 'PARTNER_CREDENTIALS_REQUIRED', provider: 'plate_to_vin', missing_fields: ['api_key', 'vendor_driver'], configured: false, sandbox_available: true }`). Otherwise call `plateToVinProvider.lookupPlate(...)` (enforces SSRF checks, `redirect: 'manual'`, `4s` timeout, `SANDBOX` fallback) + `NhtsaVehicleProvider` chaining. |
| **5. Persist Cache & Audit** | Inside `runTenantTx`, `INSERT INTO plate_lookup_cache ... ON CONFLICT (shop_id, state_code, plate_normalized) DO UPDATE SET ... expires_at = now() + interval '30 days'`, append `audit_logs` (`PLATE_TO_VIN_LOOKUP`), and return `200` with `source: 'SANDBOX' | 'COMMERCIAL_LIVE'`. |

---

## 6. Web Counter & Bay UI Specification (`apps/web` — `Z64`)

**Target Files (Stage 2B `counter-ui-builder` & `bay-ui-builder`):**
- `apps/web/src/lib/api-client.ts` (add `obdApi` + `plateLookupApi` + exported V1.19 types)
- `apps/web/src/components/bay/ObdLiveScannerModal.tsx` (`Z64` Live OBD-II Scanner Modal)
- `apps/web/src/components/bay/DviBuilder.tsx` (add **Live OBD-II Scan** button + `PRE_SCAN`/`POST_SCAN` summary strip + ECU VIN Mismatch alert + support `?openObd=1` query param)
- `apps/web/src/components/bay/BayWorkbench.tsx` (add **OBD Scan** quick link `data-testid="bay-quick-obd-${item.ro_id}"` on each RO action row linking to `/bay/dvi/${item.ro_id}?openObd=1`)
- `apps/web/src/app/(counter)/counter/intake/page.tsx` (add **Plate-to-VIN Lookup Bar** `data-testid="z64-plate-lookup-bar"`)
- `apps/web/src/app/(counter)/counter/settings/page.tsx` (add `plate_to_vin` integration card to `INTEGRATION_CATALOG`)

### 6.1 `ObdLiveScannerModal.tsx` (`data-testid="z64-obd-scanner-modal"`)

- **3 Transport Modes:**
  1. **Android Bluetooth SPP (`window.OpenMechanicObdBridge`):** Auto-detected inside OpenMechanic Android APK; lists paired adapters (`listBondedAdapters()`), connects via RFCOMM SPP, runs read-only AT+OBD sequence, streams step progress via `window.__onOmObdEvent`.
  2. **Web Bluetooth BLE GATT (`navigator.bluetooth`):** Shown when browser supports Web Bluetooth in secure context; requests device with `optionalServices` (`0000fff0-...`, `0000ffe0-...`, `000018f0-...`, `6e400001-...`), chunks writes `<= 20` bytes, reads `ATRV`, `ATDPN`, `0902`, `0101`, `03`, `07`, `0A`, `02xx`.
  3. **Simulator / Raw ELM327 Hex Paste (`data-testid="obd-transport-simulator"`):** Always available on desktop/tablet/headless QA; lets tech select a deterministic simulator preset (`MISFIRE_P0300_P0420`, `CLEAN_POST_SCAN`, `VIN_MISMATCH_P0171`, `DIESEL_COMPRESSION_P0401`) or paste raw ELM327 hex responses, preview parsed readiness/voltage/VIN/DTCs/freeze-frame locally, and submit **`Save Read-Only Scan`** (`POST /v1/inspections/:inspectionId/obd-scans`).
- **Safety Badge:** Persistent read-only indicator: `Read-Only SAE J1979 (Mode 04 Clear Blocked)`.
- **Pre/Diag/Post Phase Selector (`data-testid="obd-phase-PRE_SCAN"`, `DIAGNOSTIC`, `POST_SCAN`):** Shows Pre-vs-Post diff (`Resolved`, `Remaining`, `New`) and ECU VIN status banner (`MATCH`, `VEHICLE_VIN_MISSING` w/ 1-click **"Save ECU VIN to Vehicle"**, `MISMATCH` urgent warning `data-testid="obd-vin-mismatch-banner"`).
- **1-Click Repair Links per Scanned DTC:**
  - **DTC Tree & Confirmed Fixes** (`/counter/repair-info?ro_id=...&dtc=P0300&year=...&make=...&model=...&tab=fixes`) showing matched tree title and confirmed fix count badge.
  - **BYO ALLDATA** (`https://my.alldata.com/repair/#/search?...` opening in new tab / external browser).
  - **+ Add Diag Job** (creates `DIAGNOSTIC_LABOR` job via existing `dviApi.createJobFromDtc`).

### 6.2 Plate-to-VIN Lookup Bar (`data-testid="z64-plate-lookup-bar"`) on `/counter/intake`

- Placed prominently at the top of the Vehicle Intake card (`apps/web/src/app/(counter)/counter/intake/page.tsx`):
  - `License Plate` input (`data-testid="intake-plate-input"`), `State` 2-letter input (`data-testid="intake-plate-state"`), **`Lookup Plate → VIN`** primary button (`data-testid="plate-lookup-btn"`), and **`Sandbox Preview`** button (`data-testid="plate-sandbox-btn"` — also offered inline when `LIVE` returns `428 PARTNER_CREDENTIALS_REQUIRED` alongside a link to `/counter/settings`).
  - Displays source badge (`Local Vehicle Hit`, `Tenant Cache Hit`, `Live Commercial`, `Sandbox Preview`), auto-populates `vinInput`, `decodeResponse`, `safetyAlerts`, and YMM (`year`, `make`, `model`, `trim`, `engine`, `transmission`, `drivetrain`), and if `local_vehicle` matched an existing customer vehicle, highlights a 1-click **"Select Existing Customer"** shortcut.

### 6.3 Settings `plate_to_vin` Card (`/counter/settings`)

- Added to `INTEGRATION_CATALOG` in [settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx#L180-L255):
  - `provider: 'plate_to_vin'`, `title: 'Plate-to-VIN Commercial Lookup'`, `category: 'Vehicle History'`
  - Fields: `vendor_driver` (`carfax | vinaudit | vehicledatabases | custom_https`), `api_key` (secret), `api_secret` (secret, optional), `base_url` (optional HTTPS allowlisted endpoint).

---

## 7. Android Native SPP & Origin-Verified Bridge (`apps/android`)

**Target Files (Stage 2B `android-builder`):**
- `apps/android/app/build.gradle.kts` (`versionCode = 11900`, `versionName = "1.19.0"`)
- `apps/android/app/src/main/AndroidManifest.xml`
- `apps/android/app/src/main/java/com/openmechanic/app/Elm327Protocol.kt`
- `apps/android/app/src/main/java/com/openmechanic/app/AndroidObdBridge.kt`
- `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt`
- `apps/android/app/src/test/java/com/openmechanic/app/Elm327ProtocolTest.kt`

### 7.1 `AndroidManifest.xml` Permissions
- Legacy API 26–30: `<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />` and `<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />`.
- Android 12+ (API 31+): `<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />` and `<uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" />`.
- Feature declaration: `<uses-feature android:name="android.hardware.bluetooth" android:required="false" />`.

### 7.2 `Elm327Protocol.kt` (Pure JVM Kotlin)
- `const val SPP_UUID_STRING = "00001101-0000-1000-8000-00805F9B34FB"`
- `isAllowedReadOnlyCommand(rawCmd: String): Boolean` — exact match against `ATZ`, `ATE0`, `ATL0`, `ATS0`, `ATSP0`, `ATH0`, `ATH1`, `ATRV`, `ATDPN`, `0100`, `0101`, `01A6`, `0202`/`020200`, `0205`/`020500`, `0206`/`020600`, `0207`/`020700`, `020C`/`020C00`, `020D`/`020D00`, `03`, `07`, `0902`, `0A`. Rejects `04`, `08`, `AT BI`, `AT PP`, `AT BRD`, `14`, `2E`, `31`.
- Pure parsers mirroring `elm327.ts`: `parseBatteryMillivolts(raw)`, `parseIsoTpVin0902(raw)`, `parseReadiness0101(raw)`, `parseDtcs(raw, mode)`, `parseFreezeFrame(frames)`.

### 7.3 `AndroidObdBridge.kt` & `MainActivity.kt` Origin-Verified Integration
- Registered via `webView.addJavascriptInterface(androidObdBridge, "OpenMechanicObdBridge")`.
- **Origin & Role Gate on Every `@JavascriptInterface` Call:**
  - Captures `lastCommittedUrl` on main thread (`onPageStarted` / `onPageFinished` / `doUpdateVisitedHistory`) and queries `webView.url` on main thread (`Handler(Looper.getMainLooper())` + `CountDownLatch(1)` with `500ms` timeout).
  - Verifies **both** `ServerUrlValidator.classifyNavigation(currentUrl, activeServerUrl) == NavigationDecision.IN_APP` **and** `activeDeviceMode == DeviceSetupMode.SHOP_STAFF_BAY`. Returns `{ "ok": false, "error": "ORIGIN_FORBIDDEN" }` on any mismatch.
- **RFCOMM SPP Lifecycle:**
  - Single-thread `Executors.newSingleThreadExecutor()` (`obdIoExecutor`), `adapter.cancelDiscovery()` before `connect()`, primary `createRfcommSocketToServiceRecord(UUID.fromString(SPP_UUID_STRING))` with fallback `createInsecureRfcommSocketToServiceRecord`, `>` prompt-delimited reader with `3500ms` per-command read timeout, and clean `shutdown()` inside `MainActivity.onDestroy()`.
  - Requests `Manifest.permission.BLUETOOTH_CONNECT` via `ActivityResultContracts.RequestPermission()` on Android 12+ (`Build.VERSION.SDK_INT >= 31`) when needed.
- **Safe JS Event Dispatch:** Escapes JSON via `JSONObject.quote(payload)` and re-checks `ServerUrlValidator.classifyNavigation(webView.url, activeServerUrl) == NavigationDecision.IN_APP` inside `webView.post { ... }` before invoking `window.__onOmObdEvent(...)`.

---

## 8. Stage 3 Acceptance, RLS / EXPLAIN `< 15 ms` & Visual QA Plan

### 8.1 Database RLS & EXPLAIN `< 15 ms` (`tests/rls/`)
- **`tests/rls/rls-penetration.test.ts`:**
  - Confirm `obd_scan_sessions` and `plate_lookup_cache` have `relrowsecurity = true` and `relforcerowsecurity = true`.
  - Confirm `om_portal` gets `42501` (`SELECT`/`INSERT`) on both tables; `om_app` gets `42501` on `UPDATE`/`DELETE` on `obd_scan_sessions`.
  - Confirm Shop A cannot read or insert Shop B `obd_scan_sessions` or `plate_lookup_cache` rows (`42501` on cross-tenant `INSERT`, `0` rows on `SELECT`).
- **`tests/rls/explain-latency.test.ts`:**
  - Assert `Execution Time < 15 ms` with `enable_seqscan = off` and zero `Seq Scan` on:
    1. `obd_scan_sessions` by `(shop_id, inspection_id)` via `idx_obd_scan_sessions_shop_insp_created`.
    2. `plate_lookup_cache` by `(shop_id, state_code, plate_normalized)` via `idx_plate_lookup_cache_shop_plate_exp`.
    3. `vehicles` normalized plate lookup via `idx_vehicles_shop_plate_norm`.

### 8.2 Unit, Adapter & API Tests
- `packages/contracts/tests/elm327.test.ts`: 11-bit `7E8`, 29-bit `18DAF110`, `ATH0`, legacy KWP `0902` VINs; `0101` MIL + Spark vs Compression; `03`/`07`/`0A` `P`/`C`/`B`/`U` nibbles + multi-frame ISO-TP; `02xx` freeze frame; `ATRV` integer mV; simulator round-trip; `Mode 04` rejection.
- `apps/adapters/tests/plate-to-vin.test.ts`: strict `https://` allowlist, DNS private/loopback/link-local/IPv6 blocking (`127.0.0.1`, `10.0.0.1`, `172.16.0.1`, `192.168.1.1`, `169.254.169.254`, `::1`, `fc00::1`, `::ffff:127.0.0.1`), `redirect: 'manual'` `302` rejection, `4000ms` timeout, `SANDBOX` fallback, NHTSA chaining.
- `apps/api/tests/v119.test.ts`: `POST/GET /v1/inspections/:inspectionId/obd-scans` (VIN mismatch, `inspection_dtcs` upsert incl. `PERMANENT`, `measurements_jsonb.battery.voltage` sync, DTC tree + confirmed fixes matching, `dvi.obd_scanned` SSE, `audit_logs`, `Mode 04` `400` rejection), `POST /v1/vehicles/plate-to-vin` (local vehicle -> cache -> `428` LIVE -> `SANDBOX` -> NHTSA), and `PUT /v1/shop/integrations/plate_to_vin`.
- `apps/android`: `./gradlew testDebugUnitTest assembleDebug` verifying `Elm327ProtocolTest.kt` + `ServerUrlValidatorTest.kt` + `versionCode = 11900` / `versionName = "1.19.0"`.

### 8.3 Playwright E2E & `Z64` Visual QA (`tests/e2e/stage21-v119.spec.ts`)
1. **Counter Plate-to-VIN Intake Flow:** Open `/counter/intake`, configure/test `plate_to_vin` (verify `428` -> `SANDBOX` fallback + NHTSA vPIC YMM auto-fill + `plate_lookup_cache` repeat hit badge + Settings `plate_to_vin` card).
2. **Bay Live OBD-II Pre-Scan & Post-Scan Flow:** Open `/bay`, click quick **OBD Scan** link into `/bay/dvi/[roId]?openObd=1`, run `PRE_SCAN` using Simulator (`MISFIRE_P0300_P0420`), verify `ATRV` battery voltage, readiness monitors, freeze-frame chips, `P0300`/`P0420`/`P0171` upserted into `inspection_dtcs` with matched Repair Info DTC Tree & Confirmed Fix links, test `VIN_MISMATCH_P0171` urgent mismatch banner, then run `CLEAN_POST_SCAN` (`POST_SCAN`) and verify Pre-vs-Post diff (`Resolved: P0300, P0420`).
3. **`Z64` Visual Captures & Accessibility:**
   - Capture 1:1 cropped element close-ups (`Z64-OBD-SCANNER-MODAL.png`, `Z64-PLATE-LOOKUP-BAR.png`, `Z64-SETTINGS-PLATE-CARD.png`) + full Light (`daylight`) and Dark (`underlift`) captures across `1440px`, `720px`, and `344px` with `0px` horizontal overflow and `0` `axe-core` contrast violations.
   - Verify `DEBRAND_CLEAN` (`0` matches of banned legacy brand string).
