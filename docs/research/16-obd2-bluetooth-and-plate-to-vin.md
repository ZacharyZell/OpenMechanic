# OpenMechanic V1.19 Research: Live OBD-II Bluetooth Scanner (Android SPP + Web BLE), Pre/Post-Scan DVI Workflows & Hardened Plate-to-VIN Intake

**Owner:** `v119-researcher`  
**Target Artifact:** `docs/research/16-obd2-bluetooth-and-plate-to-vin.md`  
**Audience:** `@v119-architect`, `@critic-gate`, `@coordinator`, and V1.19 Engineering Swarm  
**Scope:** Codebase audit and end-to-end technical design across four pillars:
1. **SAE J1979 / ELM327 Read-Only AT & OBD-II Command Protocol:** Safe initialization (`ATZ`, `ATE0`, `ATL0`, `ATS0`, `ATSP0`), battery telemetry (`ATRV` in integer millivolts), `0902` ISO-TP multi-frame VIN reassembly (CAN 11-bit `7E8` & 29-bit extended headers + legacy KWP/J1850), `0101` MIL & spark/compression readiness monitors, `03` Confirmed / `07` Pending / `0A` Permanent 2-byte `P`/`C`/`B`/`U` DTC nibble decoding, `02xx` freeze-frame PIDs (`0202`, `0205`, `020C`, `020D`, `0206`, `0207`), and a **hard invariant NEVER auto-issuing `Mode 04` Clear**.
2. **Android Classic Bluetooth SPP (`00001101-0000-1000-8000-00805F9B34FB`) + Android 12+ Permissions + Origin-Verified WebView Bridge vs. Web Bluetooth BLE GATT:** Extending `AndroidManifest.xml` and `MainActivity.kt` with `BLUETOOTH_CONNECT` / `BLUETOOTH_SCAN` (`neverForLocation`) and a `ServerUrlValidator`-gated `@JavascriptInterface` alongside browser-side Web Bluetooth GATT transport (`FFF0`, `FFE0`, `18F0`, Nordic UART) and graceful manual/paste fallback.
3. **Pre-Scan / Diagnostic / Post-Scan DVI Workflow:** ECU VIN mismatch alerts against `vehicles.vin`, atomic `obd_scan_sessions` + `inspection_dtcs` upsert + `measurements_jsonb.battery` sync, and 1-click deep links into ALLDATA / Repair Info **DTC Diagnostic Trees & Confirmed Fixes**.
4. **Hardened Plate-to-VIN BYO Commercial Adapter + NHTSA Chaining:** Encrypted per-shop credentials in `shop_integrations` (`428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` + `SANDBOX` preview), chaining into `NhtsaVehicleProvider.decodeVin` + `getSafetyAlerts`, SSRF private/loopback/metadata IP blocking (DNS-resolved IP check + `redirect: 'manual'`), and strict RLS-enforced tenant caching (`plate_lookup_cache`).

---

## Executive Summary & Verified Codebase Baseline

| Pillar | Verified Baseline in Repo | Critical V1.19 Gaps & Opportunities |
| :--- | :--- | :--- |
| **1. OBD-II / ELM327 Protocol & Safety** | `apps/api/src/routes/dvi-media.ts:26–101, 524–646` parses manual `code` or `scan_text` regex `/[PBCU][0-9A-F]{4}/gi` and upserts `inspection_dtcs`. `packages/db/migrations/0006_dvi_measurements_and_dtcs.sql:15–48` constrains `status IN ('ACTIVE', 'PENDING', 'HISTORY', 'CLEARED')` and `measurements_jsonb` (`battery.voltage`). | No ELM327/SAE J1979 parser or read-only command state machine; no `0902` ISO-TP multi-frame VIN extraction, `0101` readiness monitor decoding, `03`/`07`/`0A` mode differentiation, `02xx` structured freeze-frame telemetry, or `ATRV` battery millivolt capture; `inspection_dtcs` lacks a native `'PERMANENT'` status or `is_permanent` / structured `freeze_frame_jsonb` column. |
| **2. Android SPP & Web BLE Transport** | `apps/android/app/src/main/AndroidManifest.xml:4–14` declares `INTERNET`, `ACCESS_NETWORK_STATE`, `CAMERA`. `apps/android/app/build.gradle.kts:39–46` sets `minSdk = 26`, `targetSdk = 35`, `compileSdk = 35`. `MainActivity.kt:1221–1351` configures `WebView` with `ServerUrlValidator.classifyNavigation(...) == NavigationDecision.IN_APP` (`ServerUrlValidator.kt:82–162`). | Zero Bluetooth permissions (`BLUETOOTH_CONNECT`, `BLUETOOTH_SCAN` `neverForLocation`) in `AndroidManifest.xml`; zero `@JavascriptInterface` OBD bridge in `MainActivity.kt`; no Web Bluetooth BLE GATT adapter for Chrome/Edge PWA fallback (`WebView` does not expose `navigator.bluetooth`). |
| **3. Pre/Post-Scan & Repair Info Links** | `apps/web/src/components/bay/DviBuilder.tsx:1367–1625` renders manual single-DTC add, `Paste OBD-II Scan Tool Report` (`scan_text`), `Repair Info` link (`/counter/repair-info?ro_id=...&dtc=...&year=...&make=...&model=...&tab=fixes` at `L1545–1558`), `Tech Intel & Tip` (`JobIntelPanel`), and `+ Add Diag Job` (`POST /v1/inspections/:id/dtcs/:dtcId/create-job` at `dvi-media.ts:679–873`). `apps/api/src/routes/repair-info.ts:998–1388` exposes `dtc-trees`, `confirmed-fixes`, and `add-to-ro`. | No live scanner connection card in `DviBuilder.tsx`; no Pre-Scan / Diagnostic / Post-Scan phase tracking (`obd_scan_sessions`) or Pre-vs-Post diff; no ECU `0902` VIN vs. `vehicles.vin` mismatch alert; `counter/repair-info/page.tsx:249–251` lands on `tab=fixes` (`Confirmed Fixes` + `DTC Diagnostic Trees`) cleanly, and external BYO ALLDATA links (`ro-types.ts:401–450`) can be enriched with DTC context. |
| **4. Plate-to-VIN + NHTSA + SSRF** | `apps/api/src/routes/intake.ts:79–107` exposes `POST /v1/intake/vin-decode` using `NhtsaVehicleProvider` (`packages/contracts/src/nhtsa.ts:126–331`, `2500ms` timeout). `packages/contracts/src/adapters.ts:101–110` already defines optional `decodePlate?(plate, state, shopCreds)` on `VehicleDataProvider`! `apps/api/src/routes/integrations.ts:11–28, 163–188` stores encrypted per-shop credentials in `shop_integrations`. `apps/web/src/app/(counter)/counter/intake/page.tsx:55–56, 318–337` already renders `License Plate` + `Plate State` inputs (`plateInput`, `plateState`). | No `POST /v1/intake/plate-to-vin` route or `Decode Plate → VIN` button on `/counter/intake`; no `plate_to_vin` (or multi-vendor plate) provider implementation in `integrations.ts` / adapters; `SafeHttpUrlSchema` (`packages/contracts/src/data-hub.ts:20–45`) does not resolve DNS or block RFC 1918 / loopback (`127.0.0.1`, `::1`, `10/8`, `172.16/12`, `192.168/16`) IPs; no `plate_lookup_cache` tenant table exists yet. |

---

## 1. SAE J1979 / ELM327 Read-Only AT & OBD-II Protocol Specification

### 1.1 Strict Read-Only Safety Invariant (NEVER Auto-Issue `Mode 04`)

> [!CAUTION]
> **HARD INVARIANT — ZERO AUTOMATIC `Mode 04` CLEAR:**  
> OpenMechanic MUST **never** automatically send OBD-II Service/Mode `04` (`04` — Clear/Reset Emission-Related Diagnostic Information) during adapter initialization, pre-scan, post-scan, disconnect, timeout recovery, or retry. Issuing `Mode 04` wipes MIL status, stored/pending DTCs, freeze-frame evidence needed for warranty/diagnostic verification, and resets all continuous/non-continuous readiness monitors to `NOT_READY` (which can cause a customer vehicle to fail state emissions/smog inspection such as California BAR OBD Inspection).

To enforce this at the protocol boundary:
1. **Command Allowlist (Defense-in-Depth):** Both the Android `@JavascriptInterface` native bridge and the TypeScript Web Bluetooth / parser layer MUST enforce an explicit **read-only allowlist** of permitted AT commands and OBD-II service modes (`01`, `02`, `03`, `07`, `09`, `0A`).
2. **Forbidden Commands Blocked Outright:** Any attempt to transmit Mode `04`, Mode `08` (bidirectional actuator test), `AT BI` (bypass init), `AT PP` (programmable parameters), `AT BRD` / `AT BRT` (baud/timeout tampering), or UDS write services (`0x2E`, `0x31`, `0x14` ClearDiagnosticInformation) MUST be rejected before writing to the RFCOMM socket or BLE characteristic.

### 1.2 ELM327 Initialization & Battery Telemetry Sequence

Every scan session runs a deterministic sequential command pipeline framed by CR (`\r`, `0x0D`) outbound and ELM327 prompt `>` (`0x3E`) inbound (with per-command `AbortController` / socket timeouts: `2500ms` for AT commands, `5000ms–8000ms` for `ATSP0` auto-protocol search and multi-frame OBD requests):

| Step | Command | Purpose & Expected Response | Notes / Edge Cases |
| :--- | :--- | :--- | :--- |
| 1 | `ATZ` | Reset ELM327/STN chip (`ELM327 v1.5` / `v2.1` / `STN11xx` / `STN22xx`). | Allow `1500ms` settle; strip `\r`, `\n`, `\0`, and echoed `ATZ` if echo was on before `ATE0`. |
| 2 | `ATE0` | Echo off (`OK`). | Required so subsequent responses do not echo the transmitted command. |
| 3 | `ATL0` | Linefeeds off (`OK`). | Responses terminate cleanly with `\r>` instead of `\r\n>`. |
| 4 | `ATS0` | Spaces off (`OK`) — optional, or handle both spaced & spaceless hex in parser! | **Recommendation:** Issue `ATS0` for compact frames, **AND** normalize whitespace (`replace(/\s+/g, '')`) in the parser because some cheap clones ignore `ATS0` or leave spaces in headers. |
| 5 | `ATRV` | Read DLC Pin 16 (`B+`) voltage (`12.6V` or `12.6`). | Parse **strictly as integer millivolts** (`12.6V` -> `12600` mV via string decimal splitting, zero float math drift) and convert to `Volts` (`12.6`) when updating `inspections.measurements_jsonb.battery.voltage`. Flag `< 11800` mV (`11.8V`) as low battery warning before KOEO diagnostics. |
| 6 | `ATSP0` | Auto-detect vehicle bus protocol (`OK` / `SEARCHING...`). | Trigger first `0100` PID support probe so ELM327 locks onto ISO 15765-4 CAN (`11-bit 500k` / `29-bit 500k` / `250k`), ISO 9141-2, KWP2000, or SAE J1850 PWM/VPW. |
| 7 | `ATDPN` | Describe Protocol by Number (e.g., `A6` = Auto ISO 15765-4 11-bit 500kbps, `A7` = 29-bit 500kbps). | Used to choose whether `ATH1` header parsing expects 3-hex-char 11-bit (`7E8`) or 8-hex-char 29-bit (`18DAF110`) CAN IDs. |

> **Handling `ATH1` vs. `ATH0`:** Toggle `ATH1` (Headers On) specifically when polling `0902` (multi-ECU VIN responses) and `03`/`07`/`0A` (so multi-module responses from ECM `7E8` and TCM `7E9` are never interleaved/corrupted), then optionally return to `ATH0` or parse headers uniformly across all OBD frames! Parsing with `ATH1` enabled on CAN avoids multi-ECU ISO-TP frame collisions.

### 1.3 `0902` ISO-TP Multi-Frame VIN Extraction (11-Bit `7E8`, 29-Bit & Legacy Buses)

Vehicle Identification Number (17 ASCII bytes) exceeds a single 8-byte CAN frame and uses **ISO 15765-2 (ISO-TP)** segmentation. On ELM327 (`ATH1` enabled):

1. **11-Bit CAN (`ATDPN` `6` or `8`, e.g., `7E8` = ECM, `7E9` = TCM):**
   - Typical raw lines from `0902`:
     ```text
     7E8 10 14 49 02 01 31 48 47
     7E8 21 43 56 31 46 33 30 4A
     7E8 22 41 30 30 30 30 30 31
     ```
   - **Decoding rules per ECU CAN ID (`7E8`, `7E9`, ...):**
     - Group frames by source CAN ID (`7E8` preferred over `7E9` when multiple modules answer).
     - **First Frame (`FF`):** PCI high nibble `1` (`10 14` -> `0x014` = `20` total payload bytes: `49 02 01` + 17 VIN ASCII bytes). Remaining 6 bytes of FF carry `49 02 01` (Service `0x49`, PID `0x02`, NODI item count `0x01`) + first 3 VIN bytes (`31 48 47` -> `"1HG"`).
     - **Consecutive Frames (`CF`):** PCI high nibble `2`, sequence nibble `1..F` wrapping (`21`, `22`, `23`...). Append 7 data bytes per CF, slicing to exact `totalLength` (`20` bytes total), ignoring trailing `00` / `55` / `AA` CAN padding.
   - **Alternate Multi-Line ELM327 (`ATH0`) Format:** Some ELM327 adapters reassemble ISO-TP internally when `ATH0` is active and emit:
     ```text
     014
     0: 49 02 01 31 48 47
     1: 43 56 31 46 33 30 4A
     2: 41 30 30 30 30 30 31
     ```
     The parser MUST support both `ATH1` raw CAN headers (`7E8 10 ...` / `7E8 21 ...`) and `ATH0` colon-indexed (`0: ...`, `1: ...`) formats.

2. **29-Bit Extended CAN (`ATDPN` `7` or `9`, e.g., Honda/GM/heavy-duty `18DAF110`):**
   - With `ATH1`, ELM327 outputs an 8-hex-char 29-bit CAN ID (`18DAF110` = physical response from ECM `0x10` to scan tool `0xF1`, or `18DAF118` = TCM `0x18`), followed by the identical ISO-TP `10 14 49 02 01 ...` / `21 ...` / `22 ...` payload bytes.
   - Regex header splitter: match `^([0-9A-F]{3}|[0-9A-F]{8})([0-9A-F]+)$` (after stripping spaces).

3. **Legacy Non-CAN Protocols (ISO 9141-2, KWP2000, SAE J1850 PWM/VPW — pre-2008 vehicles):**
   - Multiple 7-byte responses each begin with header + `49 02 <msgNum>` (`01..05`) and 4 payload bytes (often left-padded with `0x00` in message `01`: `49 02 01 00 00 00 31`).
   - Strip leading `0x00` bytes before converting printable ASCII (`0x30..0x39`, `0x41..0x5A`), then run `normalizeVin()` + `validateVinCheckDigit()` (`packages/contracts/src/nhtsa.ts:48–76`).

### 1.4 `0101` MIL Status & Spark vs. Compression Readiness Monitors

Command `0101` returns 4 data bytes after `41 01`: `[A, B, C, D]`:
- **Byte `A`:**
  - Bit `7` (`(A & 0x80) !== 0`): **`milOn`** (Check Engine Light / Malfunction Indicator Lamp commanded ON).
  - Bits `6..0` (`A & 0x7F`): **`confirmedDtcCount`** (number of emission-related confirmed DTCs reported by the ECU).
- **Byte `B`:**
  - Bit `3` (`(B & 0x08) !== 0`): **`ignitionType`**: `false` (`0`) = **Spark Ignition (Gasoline/Hybrid)**; `true` (`1`) = **Compression Ignition (Diesel)**.
  - **Common Continuous Monitors (Bits `0..2` availability, Bits `4..6` NOT-ready/incomplete):**
    - Bit `0` avail / Bit `4` incomplete: `Misfire`
    - Bit `1` avail / Bit `5` incomplete: `Fuel System`
    - Bit `2` avail / Bit `6` incomplete: `Components` (Comprehensive Component Monitor)
    - *(Note SAE J1979 inverted polarity: for completion bits, `0` = Ready / Complete, `1` = Not Ready / Incomplete!)*
- **Bytes `C` (Availability) & `D` (Incompleteness — `0` = Ready, `1` = Not Ready):**

| Bit | Spark Ignition (`B.3 == 0`) | Compression Ignition (`B.3 == 1`) |
| :--- | :--- | :--- |
| `0` | Catalyst | NMHC Catalyst |
| `1` | Heated Catalyst | NOx / SCR Aftertreatment |
| `2` | Evaporative System (EVAP) | *(Reserved)* |
| `3` | Secondary Air System | Boost Pressure |
| `4` | *(Reserved / A/C Refrigerant on pre-2009)* | *(Reserved)* |
| `5` | Oxygen Sensor | Exhaust Gas Sensor |
| `6` | Oxygen Sensor Heater | PM Filter Monitoring |
| `7` | EGR / VVT System | EGR and/or VVT System |

### 1.5 Modes `03`, `07`, `0A` 2-Byte DTC Nibble Decoding (`P` / `C` / `B` / `U`)

- **Command -> Response SID & Status Mapping:**
  - `03` -> response SID `43` -> **Confirmed DTCs** -> `inspection_dtcs.status = 'ACTIVE'`
  - `07` -> response SID `47` -> **Pending DTCs** -> `inspection_dtcs.status = 'PENDING'`
  - `0A` -> response SID `4A` -> **Permanent DTCs** (emission-related codes that survive `Mode 04` / battery disconnect until the ECU self-monitors pass) -> map to `'PERMANENT'` (if V1.19 migration `0019` extends `inspection_dtcs.status` CHECK constraint & `DtcStatusSchema` at `packages/contracts/src/portal.ts:54`, OR store `status = 'ACTIVE'` with `is_permanent BOOLEAN = true` — **Recommendation:** add `'PERMANENT'` to `DtcStatusSchema` and `inspection_dtcs.status` check constraint so `ON CONFLICT (shop_id, inspection_id, code, status)` preserves Confirmed `ACTIVE` and `PERMANENT` codes distinctly!).
- **CAN vs. Non-CAN Byte Alignment:**
  - On **ISO 15765-4 CAN**, byte 0 after the CAN header is the ISO-TP length (`06 43 02 01 33 03 00`), followed by SID `43`, **DTC count byte** (`02`), and then `count * 2` DTC bytes (`01 33`, `03 00`). If `> 3` DTCs exist, ISO-TP multi-frame (`10 LL 43 count ...` + `21 ...`) is used!
  - On **legacy non-CAN (J1850 / ISO 9141-2 / KWP2000)**, there is **no count byte** after `43`/`47`/`4A`—each response carries up to 3 padded 2-byte DTCs (`43 01 33 03 00 00 00`).
- **SAE J2012 2-Byte Nibble Decoding (`[b1, b2]`):**
  - Skip `0x00 0x00` padding pairs.
  - **System Prefix (`(b1 >> 6) & 0x03`):** `0 -> 'P'` (Powertrain), `1 -> 'C'` (Chassis), `2 -> 'B'` (Body), `3 -> 'U'` (Network).
  - **2nd Character (`(b1 >> 4) & 0x03`):** `'0' | '1' | '2' | '3'` (Standardized `0`/`2` vs. Manufacturer-Specific `1`/`3`).
  - **3rd Character (`b1 & 0x0F`):** hex `'0'..'F'`.
  - **4th & 5th Characters (`b2`):** `b2.toString(16).toUpperCase().padStart(2, '0')`.
  - Example: `0x04 0x20` -> `P0420`; `0x40 0x35` -> `C0035`; `0x90 0x00` -> `B1000`; `0xC1 0x00` -> `U0100`. All decoded strings satisfy `^[PBCU][0-9A-F]{4}$` (`packages/db/migrations/0006_dvi_measurements_and_dtcs.sql:21`).

### 1.6 `02xx` Freeze-Frame Snapshot PIDs

When Mode `03` or `07` returns at least one DTC (or `020200` returns a non-`0000` DTC), query **Freeze Frame `00`** (note: CAN requires the trailing frame number byte `00`, e.g., `020200`; pre-CAN accepts `0202` or `020200` — try `02<PID>00` first and fall back to `02<PID>` if `NO DATA` / `7F 02 12`):

| Command | PID | Parameter | Exact Decoding Formula (Integer / Fixed-Point) | Formatted Summary Example |
| :--- | :--- | :--- | :--- | :--- |
| `020200` | `02` | Freeze-Frame Triggering DTC | Same 2-byte SAE J2012 nibble decode (`[A, B]`); `0000` = no freeze frame stored. | `Trigger: P0300` |
| `020500` | `05` | Engine Coolant Temp | `tempC = A - 40` (`-40..215 °C`); `tempF = Math.round((tempC * 9) / 5 + 32)`. | `ECT: 91°C (196°F)` |
| `020C00` | `0C` | Engine Speed (RPM) | `rpm = Math.round(((A << 8) | B) / 4)` (`0..16383 rpm`). | `RPM: 2450` |
| `020D00` | `0D` | Vehicle Speed | `kph = A` (`0..255 km/h`); `mph = Math.round((A * 621371) / 1000000)`. | `Speed: 64 km/h (40 mph)` |
| `020600` | `06` | Short-Term Fuel Trim (B1) | `stftPctTenths = Math.round(((A - 128) * 1000) / 128)` (`-100.0%` to `+99.2%`). | `STFT B1: +4.7%` |
| `020700` | `07` | Long-Term Fuel Trim (B1) | `ltftPctTenths = Math.round(((A - 128) * 1000) / 128)` (`-100.0%` to `+99.2%`). | `LTFT B1: +16.4%` |

These structured fields populate `freeze_frame_jsonb` on the scan/DTC record AND generate a concise human-readable `freeze_frame_note` (e.g., `"FF[P0171]: 2,450 RPM · 40 mph · ECT 196°F · STFT +4.7% · LTFT +16.4%"`) compatible with `inspection_dtcs.freeze_frame_note` (`dvi-media.ts:99`).

---

## 2. Android Classic SPP RFCOMM & WebView Bridge vs. Web Bluetooth BLE GATT

### 2.1 Android Baseline & Manifest Permissions (`API 26–35`)

Verified current state:
- `apps/android/app/build.gradle.kts:39–46`: `compileSdk = 35`, `minSdk = 26`, `targetSdk = 35`.
- `apps/android/app/src/main/AndroidManifest.xml:4–6`: currently declares only `INTERNET`, `ACCESS_NETWORK_STATE`, `CAMERA`.
- `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt:1221–1351`: configures `WebView` with `javaScriptEnabled = true`, `allowFileAccess = false`, `allowContentAccess = false`, `MIXED_CONTENT_NEVER_ALLOW`, and enforces `ServerUrlValidator.classifyNavigation(..., activeServerUrl) == NavigationDecision.IN_APP` on `onCreateWindow` (`L1291`) and `onPermissionRequest` (`L1310–1313`).

**Required `AndroidManifest.xml` Additions:**
```xml
<!-- Legacy Bluetooth permissions (Android 8.0–11 / API 26–30) -->
<uses-permission
    android:name="android.permission.BLUETOOTH"
    android:maxSdkVersion="30" />
<uses-permission
    android:name="android.permission.BLUETOOTH_ADMIN"
    android:maxSdkVersion="30" />

<!-- Android 12+ (API 31+) runtime Bluetooth permissions — no location needed -->
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
<uses-permission
    android:name="android.permission.BLUETOOTH_SCAN"
    android:usesPermissionFlags="neverForLocation" />

<uses-feature
    android:name="android.hardware.bluetooth"
    android:required="false" />
```
- **Why `neverForLocation` matters:** Setting `android:usesPermissionFlags="neverForLocation"` on `BLUETOOTH_SCAN` allows discovery of unbonded OBD-II dongles on Android 12+ (`API 31+`) **without** requesting `ACCESS_FINE_LOCATION` or showing scary GPS-tracking prompts to shop technicians.
- **Bonded-Device Fast Path:** For paired adapters (e.g., OBDLink MX+, Veepeak OBDCheck, BAFX Classic), `BluetoothManager.adapter.bondedDevices` + `device.createRfcommSocketToServiceRecord(SPP_UUID)` only requires `BLUETOOTH_CONNECT` on Android 12+ (and zero runtime prompt on API 26–30).

### 2.2 Classic Bluetooth SPP RFCOMM Architecture (`00001101-0000-1000-8000-00805F9B34FB`)

- **Standard SPP UUID:** `UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")`.
- **RFCOMM Connection Lifecycle (`ObdBluetoothManager.kt`):**
  1. Always call `adapter.cancelDiscovery()` before `socket.connect()` (discovery degrades RFCOMM throughput and causes connection timeouts).
  2. Connect on a dedicated single-thread `ExecutorService` (`obdIoExecutor`), never on the UI or WebView JS binder thread.
  3. Primary `createRfcommSocketToServiceRecord(SPP_UUID)` with optional fallback to `createInsecureRfcommSocketToServiceRecord(SPP_UUID)` if SDP/pairing PIN negotiation stalls on generic adapters.
  4. **Prompt-Delimited Line Reader:** Read bytes into a `ByteArrayOutputStream` / `StringBuilder` until `>` (`0x3E`) is received (or timeout expires), normalize `\r` delimiters, and reject/ignore `\0`.
  5. Clean shutdown on `MainActivity.onDestroy()` (`close()` socket streams and shut down `obdIoExecutor`).

### 2.3 Origin-Verified `@JavascriptInterface` Security Contract

> [!IMPORTANT]
> **WebView Bridge Origin Invariant (`ServerUrlValidator`):**  
> `addJavascriptInterface(obdBridge, "OpenMechanicObdBridge")` exposes native Kotlin methods to **every** document executing inside `webView`. Although `MainActivity.kt` intercepts top-level navigation via `shouldOverrideUrlLoading`, an embedded iframe or transient navigation MUST NEVER invoke Bluetooth!

Every `@JavascriptInterface` method on `ObdWebBridge.kt` MUST enforce:
1. **Main-Thread Origin Check:** Synchronously query `webView.url` on the main thread (via `CountDownLatch` / `runOnUiThread` with short timeout, or track `lastCommittedOrigin` updated in `onPageStarted` / `doUpdateVisitedHistory` and double-checked against `webView.url`) and verify:
   ```kotlin
   ServerUrlValidator.classifyNavigation(currentUrl, activeServerUrl) == NavigationDecision.IN_APP
   ```
   Also check `activeDeviceMode == DeviceSetupMode.SHOP_STAFF_BAY` (do NOT allow `DRIVER_COMPANION` consumer sessions to access shop bay Bluetooth hardware unless explicitly intended—for V1.19, restrict OBD bridge access to `SHOP_STAFF_BAY` mode).
2. **Command Allowlist Enforcement in Kotlin:** Never expose a raw `sendRawCommand(cmd)` to arbitrary strings! Expose high-level methods (`listBondedAdapters()`, `connectAdapter(macOrId)`, `runReadOnlyScan(requestId, optionsJson)`, `disconnect()`) OR validate any command against the strict read-only allowlist regex:
   ```kotlin
   private val ALLOWED_READONLY_CMD = Regex("^(ATZ|ATE0|ATL0|ATS0|ATSP0|ATH[01]|ATRV|ATDPN|010[01]|020[2567CD](00)?|03|07|0902|0A)$")
   ```
   Any command outside this allowlist (including `04` Clear) throws/rejects with `COMMAND_FORBIDDEN_READ_ONLY`.
3. **Async Event Delivery:** Return an immediate JSON ack `{ ok: true, requestId }` from `@JavascriptInterface` and push scan progress/results back to the page via:
   ```kotlin
   val safeJson = JSONObject.quote(payloadJson) // safely escapes JS string literal
   webView.post {
       if (ServerUrlValidator.classifyNavigation(webView.url, activeServerUrl) == NavigationDecision.IN_APP) {
           webView.evaluateJavascript("window.__onOmObdEvent && window.__onOmObdEvent($safeJson);", null)
       }
   }
   ```

### 2.4 Web Bluetooth BLE GATT UUIDs vs. Android Bridge Capability Matrix

Because Android `WebView` does **not** expose `navigator.bluetooth`, while desktop Chrome/Edge and Android Chrome PWAs **do** support Web Bluetooth (over HTTPS or `http://localhost` / `127.0.0.1`), OpenMechanic should expose a unified `ObdTransport` interface in `apps/web/src/lib/obd/`:

| Transport Tier | Environment | Protocol / Service & Characteristic UUIDs | Notes |
| :--- | :--- | :--- | :--- |
| **1. `AndroidSppBridge`** | OpenMechanic Android APK (`WebView` with `window.OpenMechanicObdBridge`) | Classic Bluetooth SPP RFCOMM `00001101-0000-1000-8000-00805F9B34FB` | Works over shop LAN HTTP (`192.168.x.x`) too because native Kotlin handles RFCOMM! |
| **2. `WebBluetoothBle`** | Chrome / Edge / Chromium (`navigator.bluetooth` in Secure Context) | **Profile A (Veepeak / Generic BLE `FFF0`):** Service `0000fff0-0000-1000-8000-00805f9b34fb`, Notify `0000fff1-0000-1000-8000-00805f9b34fb`, Write `0000fff2-0000-1000-8000-00805f9b34fb`<br>**Profile B (Generic `FFE0`):** Service `0000ffe0-0000-1000-8000-00805f9b34fb`, Notify/Write `0000ffe1-0000-1000-8000-00805f9b34fb`<br>**Profile C (Vgate iCar Pro `18F0`):** Service `000018f0-0000-1000-8000-00805f9b34fb`, Notify `00002af0-0000-1000-8000-00805f9b34fb`, Write `00002af1-0000-1000-8000-00805f9b34fb`<br>**Profile D (Nordic UART / OBDLink CX):** Service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`, Write `6e400002-b5a3-f393-e0a9-e50e24dcca9e`, Notify `6e400003-b5a3-f393-e0a9-e50e24dcca9e` | Chunk writes to `<= 20` bytes for BLE 4.0 ATT MTU compatibility; subscribe to notifications before sending `ATZ`; include all 4 service UUIDs in `optionalServices` on `requestDevice()`. |
| **3. `ManualAndPasteFallback`** | Any browser (Safari, Firefox, non-HTTPS LAN tablet without APK) | Existing `Add Single Fault Code` + `Paste OBD-II Scan Tool Report` (`DviBuilder.tsx:1393–1500`) + Raw ELM327 Hex Log Paste | Ensures zero dead-ends in bays without BLE hardware or secure contexts. |

---

## 3. Pre-Scan / Diagnostic / Post-Scan Workflow & ALLDATA Integration

### 3.1 Scan Phase Lifecycle (`PRE_SCAN` -> `DIAGNOSTIC` -> `POST_SCAN`)

In modern collision, warranty, and diagnostic workflows (and California BAR documentation), shops record distinct **Pre-Scan** and **Post-Scan** artifacts on the RO/Inspection:

1. **`PRE_SCAN` (Arrival / Baseline):**
   - Captures `ATRV` resting battery voltage, `0902` ECU VIN, `0101` MIL + readiness monitors, `03` Confirmed / `07` Pending / `0A` Permanent DTCs, and `02xx` freeze-frame telemetry **before** any module unplugging or repair work.
   - Automatically updates `inspections.measurements_jsonb.battery.voltage` (preserving existing `measured_cca`, `rated_cca`, `health_status`, tires, and brakes — matching `PATCH /v1/inspections/:id/measurements` merge logic at `dvi-media.ts:457–482`).
2. **`DIAGNOSTIC` (Mid-Repair Verification):**
   - Captures pinpoint follow-up scans after intermittent test drives or component replacement while preserving the `PRE_SCAN` snapshot immutably.
3. **`POST_SCAN` (Pre-Delivery Verification):**
   - Confirms `03` Confirmed DTCs = `0` and `MIL` = `OFF`, diffs against `PRE_SCAN` (`resolved_codes`, `remaining_codes`, `new_codes`), and displays readiness monitor status (`READY` vs. `NOT_READY` — flagging if a customer must complete a drive cycle before a smog check).

### 3.2 ECU VIN Mismatch Alerts (`0902` vs. `vehicles.vin`)

When `POST /v1/inspections/:id/obd-scans` receives an ECU-reported `ecu_vin`:
1. Normalize (`normalizeVin`) and validate ISO 3779 check digit (`validateVinCheckDigit`).
2. Load the RO's `vehicles.vin` inside `runTenantTx`.
3. Evaluate three deterministic states:
   - **`MATCH`**: `vehicles.vin === ecu_vin` -> mark `vin_match_status = 'MATCH'` and show green `ECU VIN Verified` badge in `DviBuilder.tsx`.
   - **`VEHICLE_VIN_MISSING`**: `vehicles.vin IS NULL` -> mark `vin_match_status = 'VEHICLE_VIN_MISSING'`, prompt the tech/advisor with a 1-click **"Save ECU VIN to Vehicle & Decode Specs"** action (which writes `vehicles.vin`, `vin_check_digit_valid`, and chains `NhtsaVehicleProvider.decodeVin`!).
   - **`MISMATCH`**: `vehicles.vin !== ecu_vin` -> mark `vin_match_status = 'MISMATCH'`, log `OBD_ECU_VIN_MISMATCH` to `audit_logs`, publish `dvi.updated` SSE event, and display a high-contrast **`URGENT` ECU VIN Mismatch Banner** showing both `RO Vehicle VIN` and `ECU Reported VIN`! (Prevents ordering wrong parts for a mis-selected bay vehicle or catches a swapped/uncoded replacement ECM.)

### 3.3 `obd_scan_sessions` Schema & `inspection_dtcs` Upsert Hardening

Verified current `inspection_dtcs` schema (`packages/db/migrations/0006_dvi_measurements_and_dtcs.sql:15–48`):
- Unique index: `idx_inspection_dtcs_dedup ON public.inspection_dtcs (shop_id, inspection_id, code, status)`.
- Status check: `CHECK (status IN ('ACTIVE', 'PENDING', 'HISTORY', 'CLEARED'))`.
- Existing `POST /v1/inspections/:id/dtcs` (`dvi-media.ts:524–646`) only accepts one `status` for all codes in `scan_text` and has no structured freeze-frame JSONB or scan session history.

**Proposed V1.19 Schema Extensions (`0019_obd_scans_and_plate_cache.sql`):**
1. **New table `obd_scan_sessions`** (strictly shop-scoped, `ENABLE + FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM om_portal`):
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE`
   - `inspection_id UUID NOT NULL REFERENCES inspections(id) ON DELETE CASCADE`
   - `ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE`
   - `vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE`
   - `scanned_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL`
   - `scan_phase TEXT NOT NULL CHECK (scan_phase IN ('PRE_SCAN', 'DIAGNOSTIC', 'POST_SCAN'))`
   - `transport_type TEXT NOT NULL CHECK (transport_type IN ('ANDROID_SPP', 'WEB_BLE', 'MANUAL_PASTE'))`
   - `adapter_name TEXT`, `protocol_name TEXT`
   - `ecu_vin VARCHAR(17)`, `vin_match_status TEXT NOT NULL CHECK (vin_match_status IN ('MATCH', 'MISMATCH', 'VEHICLE_VIN_MISSING', 'NOT_AVAILABLE'))`
   - `battery_millivolts INTEGER CHECK (battery_millivolts IS NULL OR (battery_millivolts >= 0 AND battery_millivolts <= 60000))`
   - `mil_on BOOLEAN NOT NULL DEFAULT false`
   - `confirmed_dtc_count INTEGER NOT NULL DEFAULT 0`
   - `readiness_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb`
   - `freeze_frame_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb`
   - `dtcs_snapshot_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
2. **Extend `inspection_dtcs`:**
   - Alter `status` check constraint to allow `'PERMANENT'` (`CHECK (status IN ('ACTIVE', 'PENDING', 'PERMANENT', 'HISTORY', 'CLEARED'))`) and update `DtcStatusSchema` in `packages/contracts/src/portal.ts:54` to `z.enum(['ACTIVE', 'PENDING', 'PERMANENT', 'HISTORY', 'CLEARED'])`.
   - Add `last_scan_session_id UUID REFERENCES public.obd_scan_sessions(id) ON DELETE SET NULL` and `freeze_frame_jsonb JSONB`.
   - In `POST /v1/inspections/:id/obd-scans`, upsert every Mode `03` (`ACTIVE`), `07` (`PENDING`), and `0A` (`PERMANENT`) DTC atomically using the existing `(shop_id, inspection_id, code, status)` conflict key (`dvi-media.ts:591`), and on `POST_SCAN`, optionally transition previously `ACTIVE` codes no longer present in Mode `03` to `'CLEARED'` (or `'HISTORY'` when not cleared by `Mode 04`, preserving audit history).

### 3.4 1-Click Links into ALLDATA, DTC Diagnostic Trees & Confirmed Fixes

Verified integration points already in the repo:
1. **In-App DTC Diagnostic Trees & Confirmed Fixes (`DviBuilder.tsx:1544–1564` -> `counter/repair-info/page.tsx:231–252`):**
   - Every DTC card in `DviBuilder.tsx` already renders a `<Link>` (`data-testid="dtc-repair-info-${dtc.code}"`) to:
     `/counter/repair-info?ro_id=${roId}&dtc=${dtc.code}&year=...&make=...&model=...&tab=fixes`
   - `CounterRepairInfoPage` (`repair-info/page.tsx:231–308`) reads `ro_id`, `dtc`, `year`, `make`, `model`, `tab=fixes` on mount, fetches `GET /v1/repair-info/dtc-trees` and `GET /v1/repair-info/confirmed-fixes` (`repair-info.ts:998–1124`), and lets the technician step through the branching multimeter/fuel-trim diagnostic tree or click **Add Confirmed Fix to RO** (`POST /v1/repair-info/confirmed-fixes/:id/add-to-ro` at `repair-info.ts:1177–1388`).
   - Also in `DviBuilder.tsx:1565–1618`, `Tech Intel & Tip` expands `JobIntelPanel` in-place, and `+ Add Diag Job` calls `POST /v1/inspections/:id/dtcs/:dtcId/create-job` (`dvi-media.ts:679–873`).
2. **External BYO ALLDATA / ProDemand / Identifix 1-Click Launch (`ro-types.ts:401–450` & `VehicleQuickSpecsCard.tsx`):**
   - `buildFallbackDeepLinks` (`ro-types.ts:419–450`) and `ExternalDeepLinkLauncher` (`repair-orders.ts:342, 769`) generate BYO subscription URLs for `ALLDATA` (`https://my.alldata.com/repair/#/search?vin=...&year=...&make=...&model=...`), `PRO_DEMAND`, and `IDENTIFIX` (`isScrapingOrProxy: false`).
   - **V1.19 Enhancement:** Pass `dtc` (e.g., `q=P0420` / `dtc=P0420`) into a per-DTC external ALLDATA/ProDemand/Identifix launch button (opening cleanly via `target="_blank" rel="noopener noreferrer"`, which `MainActivity.kt:1297, 1356` routes via `NavigationDecision.EXTERNAL_INTENT` to the OS browser so the shop's logged-in ALLDATA session stays isolated from the OpenMechanic WebView!).

---

## 4. Plate-to-VIN BYO Commercial Adapter, NHTSA Chaining, SSRF Hardening & Tenant Cache

### 4.1 BYO Commercial Plate-to-VIN Adapter Architecture

Verified baseline:
- `packages/contracts/src/adapters.ts:101–110` already defines `decodePlate?(plate: string, state: string, shopCreds: ShopCreds): Promise<VehicleDecodeResult>` on `VehicleDataProvider`!
- `apps/api/src/routes/integrations.ts:11–28` defines `INTEGRATION_PROVIDERS` and encrypts/decrypts per-shop secrets via `encryptTenantSecret` / `loadDecryptedIntegrationCredentials` (`integrations.ts:163–188`) in `shop_integrations`.
- `apps/api/src/routes/repair-info.ts:1411–1436` establishes the canonical OpenMechanic commercial adapter pattern:
  - **`mode: 'SANDBOX'`** -> deterministic offline preview response (zero external HTTP calls, clearly marked `is_sandbox: true`).
  - **`mode: 'LIVE'`** without shop credentials -> **`428 PARTNER_CREDENTIALS_REQUIRED`** with `{ provider, missing_fields, configured: false, sandbox_available: true }`.

**V1.19 Design (`plate_to_vin` Provider + `POST /v1/intake/plate-to-vin`):**
1. Add `'plate_to_vin'` (or commercial plate vendor key + `vendor_driver` config: e.g., `carfax`, `vinaudit`, `vehicledatabases`, `autocheck`, or generic REST BYO adapter) to `INTEGRATION_PROVIDERS` in `apps/api/src/routes/integrations.ts:11–23`, storing `api_key` / `client_id` / `client_secret` / `vendor_type` / optional `base_url` encrypted in `shop_integrations`.
2. **Input Normalization & Validation:**
   - `plate`: `trim().toUpperCase().replace(/[^A-Z0-9]/g, '')`, length `2..10`.
   - `state`: `trim().toUpperCase()`, `^[A-Z]{2}$` (US states + DC / Canadian provinces).
   - `mode`: `'LIVE' | 'SANDBOX'` (default `'LIVE'`).
   - `force_refresh`: `boolean` (default `false` — allows advisor to bypass stale cache if a license plate was recently transferred).
   - `include_safety_alerts`: `boolean` (default `true`).

### 4.2 NHTSA vPIC VIN Decode & Safety Alert Chaining

Once a VIN is resolved (from `plate_lookup_cache`, `SANDBOX` fixture, or `LIVE` commercial adapter):
1. Normalize and validate check digit via `normalizeVin(vin)` + `validateVinCheckDigit(vin)` (`packages/contracts/src/nhtsa.ts:48–76`).
2. Chain directly into the existing `NhtsaVehicleProvider` (`nhtsa.ts:126–331`, `2500ms` `AbortController` timeout):
   - Call `nhtsaProvider.decodeVin(vin)` to populate authoritative NHTSA vPIC fields (`year`, `make`, `model`, `trim`, `engine`, `transmission`, `drivetrain`, `gvwr`, `rawPayload`).
   - If `include_safety_alerts` and `decoded.decoded && decoded.year && decoded.make && decoded.model`, chain `nhtsaProvider.getSafetyAlerts({ year, make, model })` to return model-year NHTSA safety recalls (`parkIt`, `parkOutside`) and TSBs.
   - **Graceful Degradation:** If NHTSA vPIC times out or fails (`decoded.decoded === false`), preserve the VIN and any YMM metadata returned by the commercial plate adapter so `apps/web/src/app/(counter)/counter/intake/page.tsx` still auto-fills the VIN and YMM fields with a non-blocking notice.

### 4.3 SSRF Hardening: Private/Loopback IP Blocking & `redirect: 'manual'`

Because a BYO commercial plate-to-VIN integration may accept a partner `base_url` (or follow a malicious upstream HTTP `301`/`302`/`307`/`308` redirect), relying only on string checks like `SafeHttpUrlSchema` (`packages/contracts/src/data-hub.ts:20–45`, which checks `0.0.0.0` and `169.254.*` but misses `127.0.0.1`, `::1`, `10/8`, `172.16/12`, `192.168/16`, and DNS rebinding) is **insufficient**.

**Mandatory SSRF Defense-in-Depth (`apps/api/src/lib/ssrf-guard.ts`):**
1. **Strict URL Pre-Flight (`assertSafeExternalHttpsUrl`):**
   - Require `protocol === 'https:'` (in production/default; reject `http:`, `file:`, `ftp:`, `data:`, etc.).
   - Reject embedded credentials (`url.username !== '' || url.password !== ''`).
   - Require standard port (`url.port === '' || url.port === '443'`).
   - Reject literal localhost/metadata hostnames (`localhost`, `*.localhost`, `*.local`, `*.internal`, `metadata.google.internal`).
2. **DNS Resolution & Private/Special IPv4/IPv6 Range Blocking:**
   - Resolve `dns.lookup(hostname, { all: true, verbatim: true })` BEFORE issuing the fetch, and reject if **any** returned address matches:
     - **IPv4 Blocked CIDRs:** `0.0.0.0/8` (this network), `10.0.0.0/8` (RFC 1918), `100.64.0.0/10` (CGNAT RFC 6598), `127.0.0.0/8` (loopback), `169.254.0.0/16` (link-local / AWS/GCP metadata), `172.16.0.0/12` (RFC 1918), `192.0.0.0/24`, `192.0.2.0/24` (TEST-NET-1), `192.168.0.0/16` (RFC 1918), `198.18.0.0/15` (benchmarking), `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4` (multicast), `240.0.0.0/4` (reserved/broadcast `255.255.255.255`).
     - **IPv6 Blocked Ranges:** `::/128` (unspecified), `::1/128` (loopback), `::ffff:0:0/96` (IPv4-mapped IPv6 — unwrap the embedded IPv4 and run the IPv4 check so `::ffff:127.0.0.1` or `::ffff:169.254.169.254` is blocked!), `fc00::/7` (ULA private), `fe80::/10` (link-local), `ff00::/8` (multicast).
   - Also validate literal IP hosts (e.g., `https://2130706433/`, `https://[::1]/`, `https://127.0.0.1/`) via Node's `net.isIP()` / `URL` canonicalization.
3. **Zero Automatic Redirect Following (`redirect: 'manual'`):**
   - Every outbound `fetch()` in the Plate-to-VIN adapter MUST pass `redirect: 'manual'` (matching `apps/api/src/routes/data-hub.ts:678` and `apps/api/src/qbo-service.ts:86`) plus an `AbortController` timeout (e.g., `5000ms`).
   - Treat any `300..399` response from a commercial plate-to-VIN API as an immediate error (`400`/`502 UPSTREAM_REDIRECT_BLOCKED`), **never** auto-following `Location` headers into internal/metadata endpoints.
4. **Testability Hook:** Allow injecting a custom `fetchFn` and `dnsLookupFn` in route/adapter options (matching `registerRepairInfoRoutes(..., { hydrateFetchFn })` at `repair-info.ts:440`) so unit/API tests can deterministically verify both `127.0.0.1`/`169.254.169.254`/`10.0.0.1`/`::1` DNS-rebinding rejection and `302` `redirect: 'manual'` blocking without real network calls.

### 4.4 Tenant-Scoped Cache (`plate_lookup_cache`)

Why strictly tenant-scoped (NOT a global cross-shop table):
- Plate lookups consume a shop's paid BYO commercial API quota and reveal which vehicles/customers visited a specific shop. Cross-tenant sharing would leak customer vehicle visits across competing shops.

**Proposed Schema (`0019_obd_scans_and_plate_cache.sql`):**
```sql
CREATE TABLE public.plate_lookup_cache (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  plate_state TEXT NOT NULL CHECK (plate_state ~ '^[A-Z]{2}$'),
  normalized_plate TEXT NOT NULL CHECK (char_length(normalized_plate) BETWEEN 2 AND 10),
  provider TEXT NOT NULL,
  vin VARCHAR(17) NOT NULL,
  vin_check_digit_valid BOOLEAN NOT NULL DEFAULT false,
  commercial_payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  nhtsa_decode_jsonb JSONB,
  safety_alerts_jsonb JSONB,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '30 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, plate_state, normalized_plate)
);

CREATE INDEX idx_plate_lookup_cache_expiry
  ON public.plate_lookup_cache (shop_id, expires_at);

ALTER TABLE public.plate_lookup_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plate_lookup_cache FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.plate_lookup_cache
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.plate_lookup_cache TO om_app;
REVOKE ALL ON public.plate_lookup_cache FROM om_portal;
```
- **Cache Lookup Behavior:** Inside `runTenantTx`, check `plate_lookup_cache` for `(plate_state, normalized_plate)` where `expires_at > now()` (unless `force_refresh === true`). On hit, increment `hit_count` and return immediately (`cache_hit: true`) with zero external API calls. On miss/expired, execute the BYO commercial adapter + NHTSA chain, upsert into `plate_lookup_cache` (`ON CONFLICT (shop_id, plate_state, normalized_plate) DO UPDATE`), and write an `audit_logs` entry (`PLATE_TO_VIN_LOOKUP`).
- **Counter Intake UX (`apps/web/src/app/(counter)/counter/intake/page.tsx`):** Add a `Lookup VIN by Plate` button next to the existing `License Plate` / `Plate State` inputs (`L318–337`), auto-populating `vinInput`, `decodeResponse`, `safetyAlerts`, and YMM fields (`year`, `make`, `model`, `trim`, `engine`, `transmission`, `drivetrain`) while showing a `Cached` or `SANDBOX` / `LIVE` badge and `428` Shop Settings guidance CTA if credentials are not yet configured.

---

## Verification & Hygiene Guardrails for V1.19 Swarm

1. **Zero `Mode 04` Auto-Clear:** Verified by unit tests on both the TypeScript OBD command engine and Kotlin `ObdWebBridge` allowlist (`04` rejected).
2. **RLS & Portal Isolation:** `obd_scan_sessions` and `plate_lookup_cache` MUST be covered in `tests/rls/rls-penetration.test.ts` (cross-shop `shopB` isolation, `om_portal` `42501` denial, and `'portal_guest'` non-UUID fail-closed check).
3. **SSRF Unit/API Tests:** Verify `assertSafeExternalHttpsUrl` + DNS resolution blocks `127.0.0.1`, `10.0.0.5`, `172.16.0.1`, `192.168.1.1`, `169.254.169.254`, `::1`, `fc00::1`, `::ffff:127.0.0.1`, and blocks `302` redirects (`redirect: 'manual'`).
4. **Android Unit Tests & Origin Guard:** Pure JVM tests in `apps/android/app/src/test/` verifying `ObdWebBridge` command allowlist + `ServerUrlValidator` origin enforcement (`./gradlew testDebugUnitTest assembleDebug`).
5. **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero occurrences of banned demo brand strings and zero hardcoded commercial API keys/secrets anywhere in migrations, routes, adapters, Android code, or docs.
