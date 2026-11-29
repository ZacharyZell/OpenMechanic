# OpenMechanic V1.17 Research: Universal Role-Based & Multi-Device Onboarding Ergonomics

**Owner:** `v117-researcher`  
**Target Artifact:** `docs/research/14-universal-role-and-device-onboarding.md`  
**Audience:** `@v117-architect`, `@coordinator`, and V1.17 Engineering Swarm  
**Scope:** Ergonomics, strict role-level secret & cost isolation, public Driver `localStorage` onboarding, native Android 3-step First-Launch Device Setup Wizard, and responsive/accessible (`1440px`/`720px`/`344px`, `daylight`/`underlift`) specifications across Counter, Bay, Drivers, and Android APK.

---

## Executive Summary & Verified Codebase Baseline

OpenMechanic V1.16 shipped the 7-step Shop Onboarding Wizard (`/counter/onboarding`) and non-blocking `OnboardingBanner` on `/counter` (`apps/web/src/app/(counter)/counter/onboarding/page.tsx`, `apps/web/src/components/counter/OnboardingBanner.tsx`, `apps/api/src/routes/onboarding.ts`), backed by `shop_onboarding_state` (`packages/db/migrations/0016_shop_onboarding_state.sql`).

However, V1.16 only onboards **shop owners and managers** configuring shop-wide settings. Four major user and device cohorts still land in live operational screens with zero guided onboarding:

1. **Counter Staff (`SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`):**
   - `GET /v1/onboarding/state` currently restricts access to `['OWNER', 'MANAGER', 'SERVICE_ADVISOR']` (`apps/api/src/routes/onboarding.ts:812`), blocking `PARTS_MANAGER` and `BOOKKEEPER` with `403 FORBIDDEN`.
   - Even `SERVICE_ADVISOR` sees only a read-only banner/view of Owner shop-configuration steps (`onboarding/page.tsx:211-214, 725-737`) rather than an actionable, role-specific Counter readiness checklist.
2. **Technicians (`TECH` on `/bay`):**
   - Logging in as `TECH` redirects directly to `/bay` (`apps/web/src/app/page.tsx:149`), rendering `BayWorkbench` (`apps/web/src/components/bay/BayWorkbench.tsx`) inside `BayLayout` (`apps/web/src/app/(bay)/layout.tsx`) with `AppTopBar` (`activeSurface="bay"`, `touchMode={true}`).
   - Technicians have no `/bay/onboarding` route or checklist teaching the single-active-job timer mutex, mobile DVI photo annotation + offline outbox, VIN barcode scanner, and zero-scraping Repair Info / FSM manual workflow—and must **never** see wholesale part costs, markup floors, or shop financial settings.
3. **Public Drivers / Customers (`/drivers`):**
   - `apps/web/src/app/(drivers)/drivers/page.tsx`, `/drivers/diagnose`, and `/drivers/[slug]` run inside `DriverAppShell` (`apps/web/src/components/ui/DriverAppShell.tsx`) with zero authentication (`portalPool` / public endpoints in `apps/api/src/routes/drivers.ts`).
   - Drivers have no `/drivers/onboarding` quick-start guide explaining shop search & verified reviews, non-binding Virtual Pre-Diagnosis, direct booking + SMS approval links, and PWA home-screen install.
4. **Native Android APK (`MainActivity.kt`):**
   - On first launch (`apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt:145-160`), the app loads `BuildConfig.DEFAULT_SERVER_URL` (`http://127.0.0.1:3000` in `apps/android/app/build.gradle.kts:11`) directly into `WebView` without asking whether the device is a **Shop Staff / Bay Tablet** or a **Driver Companion**, without guiding LAN URL + live `/api/v1/health` verification, and without pre-explaining Android `CAMERA` permission before a technician tries to scan a VIN or capture DVI photos.

| Cohort / Surface | Current Verified Baseline | V1.17 Universal Onboarding Gap |
| :--- | :--- | :--- |
| **Shop Roles (`RoleCodeValues`)** | `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `TECH`, `BOOKKEEPER` (`packages/contracts/src/enums.ts:21-28`). `withTenantTx` sets both `app.current_shop_id` and `app.current_user_id` (`packages/db/src/client.ts:40-41`). | `shop_onboarding_state` is keyed only by `shop_id` (no per-user/per-role progress table `user_role_onboarding`). |
| **Counter Staff (`SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`)** | `OnboardingBanner` (`apps/web/src/components/counter/OnboardingBanner.tsx:15-17`) only renders for `OWNER` and `MANAGER`. | No role-specific 5-step workflows; `PARTS_MANAGER` and `BOOKKEEPER` get `403` on `/v1/onboarding/state`. |
| **Bay Technician (`TECH`)** | `BayWorkbench.tsx` (queue, timer mutex, `VinBarcodeScannerModal`, `ModalSheet` Repair Info) + `DviBuilder.tsx` + `OfflineOutboxBar.tsx`. | No `/bay/onboarding` route, no Bay onboarding banner/launcher, and `GET /v1/shop/settings` (`settings.ts:324-330`) is not safe for `TECH` to call because it includes `unit_cost_cents` and payroll rates. |
| **Public Drivers (`/drivers`)** | `DriverAppShell.tsx` + `/drivers` (`z43-driver-directory`) + `/drivers/diagnose` (`VirtualDiagnosisWidget`) + `/drivers/[slug]`. Uses `localStorage` keys (`om-driver-install-dismissed-until`, `om-driver-virtual-diagnosis`). | No `/drivers/onboarding` route or dismissible `localStorage` (`om.driver.onboarding.v1`) launch banner. |
| **Android APK (`apps/android`)** | `MainActivity.kt` has `PREFS_NAME = "om_prefs"`, `KEY_SERVER_URL = "server_url"`, `probeHealth` (`/api/v1/health`), `ServerUrlValidator.normalizeServerUrl`, and `ActivityResultContracts.RequestPermission` for `CAMERA`, plus a `Server` header button (`showServerSettingsDialog`). | No 3-step First-Launch Device Setup Wizard (`DeviceMode`, LAN `/api/v1/health` probe, `CAMERA` permission step) and no gear/settings re-open flow for changing device mode + server URL together. |

---

## 1. Role-Specific Shop Staff Onboarding Ergonomics

### 1.1 Architectural Separation: Shop Setup (`OWNER`/`MANAGER`) vs. Role Readiness (`SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`, `TECH`)

A shop owner configures **shop-level truth** once (`shop_onboarding_state`: address, tax rate, parts markup curve, starter canned jobs, QBO OAuth, CSV migration). By contrast, a newly hired Service Advisor, Parts Manager, Bookkeeper, or Technician needs **role-scoped readiness** (`user_role_onboarding` keyed by `(shop_id, user_id, role_code)`):

- **`OWNER` & `MANAGER`:** Continue using the 7-step Shop Setup Wizard on `/counter/onboarding` (`shop_onboarding_state` + `/v1/onboarding/*`), preserving 100% of V1.16 behavior and `stage18-v116.spec.ts` assertions.
- **`SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER`:** Access a tailored **5-step Role Onboarding Wizard** on `/counter/onboarding` backed by `/v1/onboarding/me`, plus a role-aware `OnboardingBanner` on `/counter` that links straight to `/counter/onboarding`.
- **`TECH`:** Uses a dedicated, gloved-touch **5-step Bay Onboarding Wizard** on `/bay/onboarding` (inside `BayLayout` with `density-touch` ergonomics), paired with a compact, dismissible banner and top launcher on `/bay` (`BayWorkbench`). Technicians never need to open `/counter/onboarding`.

> **Key Ergonomic Rule:** Every staff role wizard must take **`<= 3–5 minutes`**, never lock out `/counter` or `/bay` (non-blocking dismissible banner + sidebar/header launcher), pre-populate live read-only status signals from PostgreSQL, and allow **1-click `Skip for now`** on optional steps.

### 1.2 Role-by-Role 5-Step Curriculum & Live Signals

#### A. `SERVICE_ADVISOR` — Service Counter & Customer Flow (`/counter/onboarding`, 5 Steps, ~4 min)

| Step # | `step_id` | Plain-English Title | Target Action / Ergonomics | Safe Live DB Signal (No Secrets) |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `advisor_desk_setup` | Counter Desk & Simple/Pro Mode | Choose preferred `Simple` vs `Pro` keyboard-shortcut mode (`om.counter.uiMode` preference) and confirm active bays/hours. | `bay_count > 0` + active shop name/hours |
| **2** | `advisor_intake_vin` | 30-Second Intake & VIN Decode | Walkthrough of `/counter/intake`: 17-char VIN/barcode scan, NHTSA vPIC + recall lookup, waiter/key-tag flags, and initial customer auth. | `repair_orders_count` + `customers_count` |
| **3** | `advisor_estimates_bar` | Estimates, Canned Jobs & BAR Lock | How canned jobs (`/`) + parts matrix pricing work, and how Authorized `v1` locks trigger `v2` delta re-authorization (`Zero-Tolerance` / state compliance). | `canned_jobs_count` + `compliance_profile` (no raw `min_gp_floor_bps` needed unless allowed; GP floor % is Counter-visible) |
| **4** | `advisor_comms_approvals` | SMS Approvals & Digital Portal | Verify SMS Inbox (`/counter/inbox`) and customer `/approve/[token]` workflow (zero-config OS `sms:` share link always works even if Twilio is unconfigured). | `twilio_configured` (boolean) + `inbox_threads_count` |
| **5** | `advisor_ready` | Ready at the Service Counter | Checklist review + **`Complete Advisor Setup`** -> `/counter` (or `/counter/intake`). | `completed_at IS NOT NULL` |

#### B. `PARTS_MANAGER` — Inventory, PO Receiving & Cores (`/counter/onboarding`, 5 Steps, ~4 min)

| Step # | `step_id` | Plain-English Title | Target Action / Ergonomics | Safe Live DB Signal (No Secrets) |
| :-: | :-: | :--- | :--- | :--- |
| **1** | `parts_catalog_bins` | Inventory SKUs & Bin Locations | Review active stock SKUs, bin locations, reorder points, and tire inventory tracking (`/counter/inventory`). | `inventory_count` + `low_stock_count` |
| **2** | `parts_vendors_punchout` | Vendors & Wholesale Punchout | Confirm active local/wholesale vendors (`vendors` table) and whether PartsTech / Nexpart / Worldpac punchout is connected (boolean badge only—no keys). | `vendors_count` + `wholesale_parts_configured` (boolean) |
| **3** | `parts_po_receiving` | Purchase Orders & Bay Readiness | Walkthrough of `/counter/parts`: creating POs, receiving `EXACT`/`SHORT_SHIP`/`BACKORDER`/`DAMAGED_RMA`, and how receiving auto-flips Bay `parts_readiness` to `AT_COUNTER`. | `open_po_count` + `received_po_count` |
| **4** | `parts_cores_returns` | Core Tracking & Vendor Credits | How refundable `CORE_DEPOSIT` lines link to `core_returns` (`customer_status` vs `vendor_status` credit memos) so core dollars never distort GP%. | `open_core_returns_count` |
| **5** | `parts_ready` | Ready at the Parts Desk | Checklist review + **`Complete Parts Setup`** -> `/counter/parts`. | `completed_at IS NOT NULL` |

#### C. `BOOKKEEPER` — Tax, QuickBooks Clearing & Exports (`/counter/onboarding`, 5 Steps, ~4 min)

| Step # | `step_id` | Plain-English Title | Target Action / Ergonomics | Safe Live DB Signal (No Secrets) |
| :-: | :-: | :--- | :--- | :--- |
| **1** | `bookkeeper_tax_tenders` | Sales Tax Rules & Zero-Spread Tenders | Read-only verification of active tax rate (`combined_rate_ppm`), Parts vs Labor taxability flags, and built-in Cash/Check/Fleet AR/External Terminal tenders. | `tax_rate_ppm` + `invoices_count` |
| **2** | `bookkeeper_qbo_status` | QuickBooks Clearing & COA Mapping | Check QBO connection & 8-slot COA mapping status (`qbo_coa_mapped_count / 8`) without exposing OAuth tokens/client secrets; link to `/counter/settings` or QBO panel. | `qbo_connected` (boolean) + `qbo_coa_mapped_count` |
| **3** | `bookkeeper_exports` | CSV, QuickBooks IIF & JSON Backups | One-click preview/guidance for **Accounting CSV**, **QuickBooks IIF**, and **Full JSON Backup** from the Counter sidebar (`Backups & Exports`). | `invoices_count` + `payments_count` |
| **4** | `bookkeeper_reports` | KPI, Sales Tax, AR Aging & Payroll | Direct tour of `/counter/reports`: Sales Tax liability breakdown, Fleet AR Aging (`30/60/90+`), Trends, and Payroll CSV export (`CA Labor Code § 226.2` note). | `invoices_count` + `fleet_ar_open_count` |
| **5** | `bookkeeper_ready` | Ready for Close & Reconciliation | Checklist review + **`Complete Bookkeeper Setup`** -> `/counter/reports`. | `completed_at IS NOT NULL` |

#### D. `TECH` — Shop Bay Tablet & Gloved Workflow (`/bay/onboarding`, 5 Steps, ~3 min)

Designed for **`density-touch`** (`apps/web/src/styles/tokens.css:150-158`: `--hit-min: 48px`, `--hit-primary: 56px`, `--target-gutter: 14px`, `2px` `--border-strong`, zero box-shadow glare):

| Step # | `step_id` | Plain-English Title | Target Action / Ergonomics | Safe Live DB Signal (Zero Cost/Margin) |
| :-: | :-: | :--- | :--- | :--- |
| **1** | `tech_bay_queue` | Bay Queue & Single-Job Timer Mutex | Explains `My Bay Queue`, `PartsReadinessPill` (`At Counter`, `Ordered · ETA`, `Backordered`), and how tapping **Switch Timer Here** auto-pauses the previous job (`bay-timecard.ts:150-160`), plus `Flag Complete` and `CA Labor Code § 226.2` note. | `assigned_ro_count` + `active_timer_running` (boolean) |
| **2** | `tech_dvi_offline` | Mobile DVI, Photo Markup & Offline Outbox | Explains `PASS / MONITOR / URGENT` `60px` buttons, `PhotoAnnotatorModal` (`Circle`, `Arrow`, `Text`), and `OfflineOutboxBar` queue when Wi-Fi drops under a lift. | `dvi_count` (tech's inspections count) |
| **3** | `tech_vin_camera` | VIN Barcode Scan & Camera Permission | Interactive test/preview button to open `VinBarcodeScannerModal` or verify device camera / USB HID scanner readiness without needing an active RO. | `preferences.camera_tested` (saved in `user_role_onboarding.preferences_jsonb`) |
| **4** | `tech_repair_info` | Repair Info, NHTSA Recalls & Shop Manuals | Explains 1-tap `Repair Info` modal (`NHTSA Recalls & ODI TSBs`, BYO commercial deep-links, `/counter/data-hub` specs, and shop FSM PDFs—zero scraping). | `fsm_documents_count` (count only) |
| **5** | `tech_ready` | Ready in the Bay | Summary checklist + **`Complete Bay Setup & Return to Queue`** -> `/bay`. | `completed_at IS NOT NULL` |

---

## 2. Strict Role-Level Secret & Cost Isolation

Protecting wholesale part costs, profit margins, payroll rates, and third-party API secrets is a **hard security boundary** in OpenMechanic. V1.17 must enforce isolation at the **route guard, SQL query, Zod DTO, and frontend fetch layers**:

### 2.1 Verified Baseline Audit & Gaps to Guard Against

1. **V1.16 `/v1/onboarding/*` Guards (`apps/api/src/routes/onboarding.ts`):**
   - `POST /v1/onboarding/starter-packs` (`onboarding.ts:948`), `PATCH /v1/onboarding/state` (`:826`), `POST /v1/onboarding/complete` (`:1229`), and `POST /v1/onboarding/reset` (`:1289`) already require `['OWNER', 'MANAGER']`. **`TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, and `BOOKKEEPER` must remain blocked (`403`) from `POST /v1/onboarding/starter-packs` and shop-level onboarding mutations.**
   - `GET /v1/onboarding/state` (`onboarding.ts:812`) requires `['OWNER', 'MANAGER', 'SERVICE_ADVISOR']` and returns `OnboardingSignalsDto` (`packages/contracts/src/v116.ts:44-68`), which includes `parts_min_gp_floor_bps` (`4000` = `40%`), `labor_rate_cents`, `tax_rate_ppm`, and `qbo_coa_mapped_count`. **`TECH` and public Drivers must NEVER have access to `GET /v1/onboarding/state`.**
2. **Existing `GET /v1/shop/settings` & `GET /v1/shop/integrations` Footgun (`settings.ts:324`, `integrations.ts:191`):**
   - Verified in codebase: `GET /v1/shop/settings` (`apps/api/src/routes/settings.ts:187-330`) currently only calls `requireAuth` and returns `parts_matrix`, `canned_jobs[].lines[].unit_cost_cents` (`:240`), `team[].hourly_base_rate_cents` (`:309`), and `team[].flat_rate_cents` (`:310`).
   - **Mandatory V1.17 Rule:** `/bay/onboarding` and `OnboardingBanner` on `/bay` **MUST NOT** call `GET /v1/shop/settings`, `GET /v1/shop/integrations`, or `GET /v1/onboarding/state`. They must communicate **exclusively** with `/v1/onboarding/me` (plus optional safe bay endpoints like `/v1/bay/queue` if needed).
3. **Existing Bay & Driver Baselines Already Clean:**
   - `GET /v1/bay/queue` (`apps/api/src/routes/bay-timecard.ts:26-135`) returns only RO numbers, lane status, bay label, key tag, vehicle YMM/VIN/plate, `parts_readiness`/`parts_eta`, and job `billed_hours`/`flagged_hours` — **zero `unit_cost_cents`, zero `unit_price_cents`, zero `parts_matrices`, zero GP%**.
   - Public driver endpoints (`apps/api/src/routes/drivers.ts:386-1047`) use `PublicShopDirectoryItemDTO`, `PublicShopDetailDTO`, and `toPublicVirtualDiagnosisDTO()` — returning customer-facing ballpark ranges and public amenities/reviews with **zero `unit_cost_cents`, zero wholesale vendor costs, and zero GP%**.

### 2.2 Role Isolation Matrix for V1.17

| Data Category | `OWNER` / `MANAGER` | `SERVICE_ADVISOR` | `PARTS_MANAGER` | `BOOKKEEPER` | `TECH` (`/bay/onboarding`) | Public Driver (`/drivers/onboarding`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`POST /v1/onboarding/starter-packs`** | Allow | **Deny (403)** | **Deny (403)** | **Deny (403)** | **Deny (403)** | **No Auth / Denied** |
| **Part `unit_cost_cents` / `avg_cost_cents`** | Allow | Allow (RO margin) | Allow (PO/Inventory) | Read-only Reports | **NEVER RETURNED** | **NEVER RETURNED** |
| **Parts Markup Tiers & `min_gp_floor_bps` / Margin %** | Allow | Allow (RO GP strip) | Summary / Floor notice | Summary Reports | **NEVER RETURNED** | **NEVER RETURNED** |
| **Staff Hourly / Flat-Rate Pay (`users.*_rate_cents`)** | Allow | **Omit in `/me`** | **Omit in `/me`** | Payroll Reports | **NEVER RETURNED** | **NEVER RETURNED** |
| **Encrypted Secrets (`encrypted_config_jsonb`, OAuth tokens)** | Never plaintext | Never plaintext | Never plaintext | Never plaintext | **Not even boolean integration status** | **NEVER RETURNED** |
| **Shop Customer PII (`customers` table)** | Shop-scoped | Shop-scoped | Shop-scoped | Shop-scoped | Bay RO display only | **ZERO Shop PII** (`localStorage` only) |

### 2.3 Per-User RLS & Input Sanitization (`withTenantTx`)

- Verified in `packages/db/src/client.ts:40-41`: `withTenantTx` sets **both** `app.current_shop_id` AND `app.current_user_id` via `set_config(..., true)`.
- Therefore, `user_role_onboarding` can enforce `ENABLE + FORCE ROW LEVEL SECURITY` using **both** `shop_id = NULLIF(current_setting('app.current_shop_id', true), '')::uuid` **AND** `user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid`, plus `REVOKE ALL FROM PUBLIC, om_portal` and `GRANT SELECT, INSERT, UPDATE, DELETE TO om_app`.
- Every `/v1/onboarding/me` request must sanitize `preferences` (`<= 4096` bytes, `<= 32` keys, rejecting `__proto__`, `constructor`, `prototype`, mirroring `OnboardingMetadataSchema` in `packages/contracts/src/v116.ts:91-146`), and write `audit_logs` on state mutation/completion/reset.

---

## 3. Public Driver / Customer Onboarding UX (`/drivers/onboarding` via `localStorage`)

### 3.1 Zero-Account, Zero-PII Architecture

OpenMechanic Drivers (`/drivers`) is intentionally a **zero-login consumer companion** (`DriverAppShell.tsx:38`). Adding server-side user accounts or database tables for unauthenticated drivers would introduce PII retention, spam vectors, and login friction. Instead, Driver onboarding must be **100% client-side** using `window.localStorage` under the canonical key:

```text
om.driver.onboarding.v1
```

This aligns cleanly with existing Driver `localStorage` keys (`om-driver-install-dismissed-until` in `DriverAppShell.tsx:27` and `om-driver-virtual-diagnosis` in `VirtualDiagnosisWidget.tsx:44`).

#### Exact `om.driver.onboarding.v1` JSON Shape (Zero PII / Zero Wholesale)

```json
{
  "version": 1,
  "current_step": "find_shop",
  "completed_steps": ["find_shop"],
  "skipped_steps": [],
  "dismissed_at": null,
  "completed_at": null,
  "preferences": {
    "preferred_city_or_zip": "Redwood City, CA",
    "preferred_amenities": ["WIFI", "WAITER_LOUNGE"]
  },
  "updated_at": "2026-11-29T17:45:00.000Z"
}
```

- **Strict Zero-PII Policy:** Never store driver full name, email, phone number, street address, license plate, or credit card details in `om.driver.onboarding.v1`. Only non-identifying onboarding step state and optional search filter hints (`preferred_city_or_zip`, `preferred_amenities`) may be stored.
- **Resilience:** Wrap all `window.localStorage.getItem` / `setItem` calls in `try/catch` (matching `DriverAppShell.tsx:65-72, 112-119`) so Safari Private Browsing or disabled storage degrades gracefully to React component state without throwing.

### 3.2 4-Step Public Driver Onboarding Flow (`/drivers/onboarding`)

| Step # | `step_id` | Title | Consumer Value & Interaction | Direct Deep-Link Action |
| :-: | :--- | :--- | :--- | :--- |
| **1** | `find_shop` | Find Trusted Local Shops | Explains RO-verified star ratings, state registration badges (`BAR ARD #`, `NY DMV`, `FL MV`), and amenity filters (`Wi-Fi`, `Loaner Cars`, `Shuttle`, `After-Hours Drop`). Optional non-PII city/amenity selector pre-populates links to `/drivers`. | `Browse Shop Directory` (`/drivers`) |
| **2** | `virtual_estimate` | Preview Ballpark Repair Ranges | Explains `Virtual Pre-Diagnosis` (`/drivers/diagnose`): symptom triage + optional 17-char VIN decode (via public NHTSA vPIC, no account needed) returning non-binding **Good / Better / Best** retail ranges (`CA BAR 16 CCR § 3353` & `B&P § 9884.9` disclosure). | `Try Virtual Estimator` (`/drivers/diagnose`) |
| **3** | `book_and_approve` | Direct Bay Booking & SMS Approvals | Explains choosing your preferred ASE-certified mechanic + open bay slot on `/drivers/[slug]`, and how paperless SMS approval links (`/approve/[token]`) work once your car is on the lift (with photo/DVI evidence). | `Check Shop Availability` (`/drivers`) |
| **4** | `pwa_install` | Save App & Shop Glare Mode | Shows Android Chrome 1-tap `Install App` (`beforeinstallprompt`), iOS Safari `Share -> Add to Home Screen` instructions, and `Daylight` / `Under-Lift` theme toggle preview. | `Finish & Explore Shops` (`/drivers`) |

### 3.3 Non-Blocking Directory Integration (`/drivers`)

- Render a compact, dismissible **`DriverOnboardingBanner`** at the top of `/drivers` (`apps/web/src/app/(drivers)/drivers/page.tsx`) when `completed_at === null && dismissed_at === null` in `om.driver.onboarding.v1`.
- Preserve `data-testid="z43-driver-directory"`, hero Diagnose CTA, search input, amenity chips, and shop cards (`stage11-v19.spec.ts` / `stage13-v111.spec.ts` / `stage15-v113.spec.ts` must remain 100% untouched/passing).
- Provide a subtle **`Guide`** / **`Setup Guide`** link in `DriverAppShell` (or banner + footer) so drivers who dismissed the banner can re-open `/drivers/onboarding` anytime.

---

## 4. Native Android 3-Step First-Launch Device Setup Wizard

### 4.1 Baseline Analysis (`MainActivity.kt` & `ServerUrlValidator.kt`)

Inspecting `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt` and `ServerUrlValidator.kt` reveals a strong foundation we can extend without adding heavy Compose/Fragment dependencies:
- **Pure-Kotlin Validation Ready (`ServerUrlValidator.kt:32-162`):** `normalizeServerUrl(raw)` already strictly validates `http://`/`https://`, strips default `:80`/`:443`, rejects paths/queries/userinfo/whitespace, and returns canonical `scheme://host[:port]`. `classifyNavigation()` keeps navigation pinned to the configured origin.
- **Health Probe Ready (`MainActivity.kt:748-764`):** `probeHealth(normalizedServerUrl)` runs on `probeExecutor = Executors.newSingleThreadExecutor()` with `4000ms` timeouts against `$normalizedServerUrl/api/v1/health` (`GET`, no redirects, expects `200..299`).
- **Camera Permission Ready (`AndroidManifest.xml:6`, `MainActivity.kt:87-112, 506-546`):** `Manifest.permission.CAMERA` is declared (`required="false"` hardware feature), and `MainActivity` already has `ActivityResultContracts.RequestPermission()` launchers.
- **Header Chrome (`MainActivity.kt:220-279`):** Top bar has title + subtitle (`serverSubtitleView`), `Reload` button, and `Server` settings button (`createHeaderButton`).
- **Unit Test Harness (`apps/android/app/build.gradle.kts:93-95`):** `unitTests.isReturnDefaultValues = true` with `junit:4.13.2` already runs fast JVM tests (`ServerUrlValidatorTest.kt`).

### 4.2 Pure-Kotlin `DeviceSetupState` & 3-Step Native Wizard Flow

Extract pure state/routing logic into `DeviceSetupState.kt` (unit-testable on the JVM in `DeviceSetupStateTest.kt` with zero Android framework mocking required):

```text
DeviceRoleMode:
  - SHOP_STAFF_BAY   ("Shop Staff / Bay Tablet")  -> initial path: "/bay" or "/?mode=staff" (recommended: "/?mode=staff" so Counter Advisors & Bay Techs both sign in and auto-route by role: TECH -> /bay, Counter -> /counter)
  - DRIVER_COMPANION ("Driver Companion")         -> initial path: "/drivers"
```

*Note on Landing Path for `SHOP_STAFF_BAY`:* `apps/web/src/app/page.tsx:149` automatically redirects `TECH` -> `/bay` and Counter roles -> `/counter` upon login (`/?mode=staff`). Using `/?mode=staff` (or offering a subtle sub-option / landing directly on `/?mode=staff`) ensures a shared shop tablet works for both Bay Techs and Advisors while `DRIVER_COMPANION` goes straight to `/drivers` (zero-login consumer companion).

#### Native 3-Step Setup Overlay (Rendered before loading WebView on first launch, or when Gear button is tapped)

| Step | Screen Content | User Controls & Validation | Persistence (`om_prefs` `SharedPreferences`) |
| :-: | :--- | :--- | :--- |
| **Step 1 of 3**<br>*Device Purpose* | **"How will this device be used?"**<br>Two `>=56dp`-tall selectable cards with crisp `2dp` active border:<br>1. **Shop Staff / Bay Tablet** (*Counter dispatch, Bay queue, DVI photos & VIN barcode scans*)<br>2. **Driver Companion** (*Find local independent shops, virtual estimates & online booking*) | Tap card to select `DeviceRoleMode`; **`Continue`** (`minHeight = 48dp`). | `device_mode` (`"SHOP_STAFF_BAY"` \| `"DRIVER_COMPANION"`) |
| **Step 2 of 3**<br>*Shop Server URL & Health* | **"Connect to OpenMechanic Server"**<br>- Text input pre-filled with `activeServerUrl` (`BuildConfig.DEFAULT_SERVER_URL` or saved URL), hint `http://192.168.1.50:3000` or `https://shop.example.com`.<br>- Quick preset chip (e.g., `Use Default LAN URL` if `BuildConfig.DEFAULT_SERVER_URL` differs from current input).<br>- Live **`Test Connection`** button calling `probeHealth(normalized)` on `probeExecutor` -> displays `Connected (HTTP 200 · /api/v1/health)` in green (`#166534` on `#F0FDF4`) or actionable error in red (`#991B1B` on `#FEF2F2`). | **`Test & Continue`** (validates via `ServerUrlValidator.normalizeServerUrl`, probes `/api/v1/health`; advances on 2xx).<br>If probe fails offline: reveals **`Save URL & Continue Anyway`** escape hatch.<br>**`Back`** returns to Step 1. | `server_url` (normalized origin) |
| **Step 3 of 3**<br>*Camera & Launch* | **"Camera Access for VIN & DVI Photos"**<br>Plain-English rationale:<br>- *Shop Staff / Bay:* Scan 17-char doorjamb VIN barcodes & capture annotated DVI inspection photos.<br>- *Driver Companion:* Capture VIN stickers during pre-diagnosis.<br>Live status badge: `Camera Granted ✓` vs `Not Yet Granted`. | Primary: **`Allow Camera`** (triggers `ActivityResultContracts.RequestPermission()` for `Manifest.permission.CAMERA`, updates status live) OR **`Launch OpenMechanic`** (when granted).<br>Secondary: **`Skip for now`** (never hard-blocks launch on devices without camera or denied permission).<br>**`Back`** returns to Step 2. | `setup_completed = true`<br>`setup_version = 1` |

#### Header Gear Re-Open & Lifecycle Safety

1. **Header Gear Button (`MainActivity.kt:269-274`):** Replace or augment the `"Server"` header button with a clear **`Setup` / Gear (`⚙`)** button (`contentDesc = "Device setup and server settings"`, `minWidth >= 44dp`, `minHeight >= 44dp`) that re-opens the 3-step Device Setup Wizard pre-populated with current `device_mode` and `server_url`—plus an instant **`Cancel`** button to return to the active WebView without losing session state.
2. **Rotation & Process Death (`onSaveInstanceState`):** Persist wizard visibility and current step (`1..3`) in `outState` alongside `webView.saveState(outState)`. Only show the wizard automatically on cold start when `setup_completed == false` (and do not hijack deep links if already configured).
3. **Same-Origin WebView Security Preserved:** `DeviceSetupState.buildLaunchUrl(serverUrl, deviceMode)` always concatenates validated `ServerUrlValidator.normalizeServerUrl(serverUrl)` + static route (`"/?mode=staff"` or `"/drivers"`), keeping `allowFileAccess = false`, `mixedContentMode = MIXED_CONTENT_NEVER_ALLOW`, and `ServerUrlValidator.classifyNavigation()` intact.

---

## 5. Responsive Layouts (`1440px` / `720px` / `344px`) & `daylight`/`underlift` `axe-core` Contrast Compliance

### 5.1 Viewport Ergonomic Matrix (Zero Horizontal Overflow Mandate)

All web onboarding pages (`/counter/onboarding`, `/bay/onboarding`, `/drivers/onboarding`) and banners (`OnboardingBanner` on `/counter`, `BayOnboardingBanner` on `/bay`, `DriverOnboardingBanner` on `/drivers`) must pass **`document.documentElement.scrollWidth <= window.innerWidth`** (`0px` overflow) at all three reference viewports:

| Viewport | Target Device / Surface | Stepper & Banner Layout | Touch Geometry & Gutters |
| :--- | :--- | :--- | :--- |
| **`344 × 882`** (`VP-NARROW`) | Foldable cover screen / compact phone (Drivers, Bay handheld, Counter mobile) | **Wizard:** Sticky compact top step summary (`Step N of 5 · X%`) + **`All Steps`** drawer button (`min-h-[48px]`). Never render horizontal multi-pill tabs at `344px`.<br>**Banners:** Vertical flex wrap (`flex-col sm:flex-row`) so badge, progress text, `Continue Setup`, and `Dismiss` stack cleanly without right-edge clipping. | All buttons, step rows, toggles, and banner actions `>= 48px` (`min-h-[48px]`); `>= 56px` primary actions on `/bay/onboarding`. Single-column `grid-cols-1` cards/inputs (`min-w-0`, `break-words`). |
| **`720 × 1024`** (`VP-TABLET`) | Unfolded Samsung Fold / Bay Tablet (`AppTopBar` drawer active below `1280px`) | **Wizard:** Compact sticky step header + expandable drawer (`lg:hidden` below `1024px`) OR 2-column step cards; form inputs `sm:grid-cols-2`.<br>**Banners:** Single or 2-line wrap with `Continue` + `Dismiss` aligned cleanly (`min-h-[44px]`/`[48px]`). | `>= 48px` touch targets on Counter/Drivers, `>= 56px` with `14px` (`gap-[14px]`) gutters on `/bay/onboarding`. `2px` `--border-strong` card borders for shop floor glare. |
| **`1440 × 900`** (`VP-DESKTOP`) | Service Counter desktop monitor (`CounterShell` 228px sidebar + main pane) | **Wizard:** Master-detail split (`lg:flex-row`): sticky left `280px` `<nav aria-label="Onboarding steps">` step rail + fluid right workspace (`flex-1 min-w-0`) with docked footer (`Back`, `Skip for now`, `Save & Continue`).<br>**Banners:** Single horizontal bar above page content. | Comfortable `36px–44px` Counter hit targets (`48px+` on Bay/Drivers); keyboard `Tab` order and programmatic focus to step `<h2>` (`tabIndex={-1}`). |

### 5.2 `daylight` & `underlift` `axe-core` Contrast Audit (`apps/web/src/styles/tokens.css`)

Verified directly against `apps/web/src/styles/tokens.css:6-138`:

1. **Semantic Tokens Only — Zero Hardcoded Light Colors:**
   - Never use `bg-white`, `bg-slate-50`, `text-slate-600`, or `border-gray-200` on onboarding cards, step rails, banners, or native Android overlays.
   - Use `--bg-canvas` (`#FFFFFF` / `#090D12`), `--bg-surface` (`#F8FAFC` / `#111827`), `--bg-surface-alt` (`#F1F5F9` / `#1E293B`), `--text-primary` (`#0F172A` / `#F8FAFC`), `--text-secondary` (`#334155` / `#CBD5E1`), and `--text-muted` (`#475569` / `#94A3B8`).
2. **Accent & Status Foreground Pairing Rules (`>=4.5:1` AA / `>=7.0:1` AAA):**
   - Primary solid buttons/active pills: `bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]` (`#FFFFFF` on `#1D4ED8` daylight `~6.7:1`; `#FFFFFF` on `#2563EB` underlift `~5.17:1`). Note: **avoid `text-white` on `var(--accent-primary)` in `underlift`**, because `--accent-primary` in dark mode is `#60A5FA` (light sky blue, which fails white-on-sky contrast!). Always use `--accent-solid` for solid button/badge fills and `--accent-primary` only for text/border accents on dark/light surfaces.
   - Monitor / Warning banners: `bg-[var(--monitor-bg)] text-[var(--monitor-fg)] border-[var(--monitor-solid)]` (`#92400E` on `#FFFBEB` in daylight; `#FDE68A` on `#3B2305` in underlift). If using `--monitor-solid` fill (`#F59E0B` / `#FBBF24`), pair exclusively with `--monitor-solid-fg` (`#0F172A` / `#090D12`), **never** white text.
   - Pass / Ready badges & alerts: `bg-[var(--pass-bg)] text-[var(--pass-fg)]` (`#166534` on `#F0FDF4`; `#BBF7D0` on `#052E16`), or `bg-[var(--pass-solid)] text-[var(--pass-solid-fg)]`.
   - Urgent / Error alerts: `bg-[var(--urgent-bg)] text-[var(--urgent-fg)] border-[var(--urgent-solid)]` (`#991B1B` on `#FEF2F2`; `#FECACA` on `#3B0D12`).
3. **Non-Color State & Accessibility Requirements (WCAG 2.2):**
   - **SC 1.4.1 (Use of Color):** Every step status (`Done`, `Current`, `Skipped`, `Pending`) pairs color with a distinct Lucide icon (`CheckCircle2`, `Circle`, `MinusCircle`) and explicit text badge.
   - **Tabular Numbers:** Apply `.tabular-nums` (`font-variant-numeric: tabular-nums`) to step numbers (`Step 2 of 5`), completion percentages (`60%`), and readiness counts (`3 / 5 Ready`).
   - **Native Android Contrast:** In `apps/android/app/src/main/res/values/colors.xml`, `om_primary` (`#1D4ED8`) with `#FFFFFF` text (`~6.7:1`), `om_text_primary` (`#0F172A`) on `om_surface` (`#FFFFFF`, `~17.8:1`), and `om_text_secondary` (`#475569`) on `om_surface` (`#FFFFFF`, `~7.5:1`) all exceed WCAG AA/AAA floors. Any Dark/Error states in the native Android 3-step setup wizard must maintain `>=4.5:1` contrast (e.g. `#991B1B` on `#FEF2F2` or `#166534` on `#F0FDF4`).

---

## 6. Key Constraints & Contracts for Architecture (`@v117-architect`)

1. **Strict Debranding (`DEBRAND_CLEAN`):** `0` matches of legacy demo shop names across migrations, contracts, routes, web UI, Android strings, tests, and docs.
2. **Zero Regressions on Existing E2E Suites:** Preserve `/setup` -> `/counter` navigation (`stage10-v18.spec.ts`), `OWNER`/`MANAGER` 7-step wizard + `z61-*` test IDs (`stage18-v116.spec.ts`), `/bay` queue/timer/DVI (`stage7-v15.spec.ts`), and `/drivers` directory/diagnose/booking (`stage11-v19.spec.ts`, `stage13-v111.spec.ts`, `stage15-v113.spec.ts`).
3. **Per-User + Per-Role RLS Isolation:** Use `user_role_onboarding` PK `(shop_id, user_id, role_code)` with `ENABLE + FORCE ROW LEVEL SECURITY` checking both `app.current_shop_id` and `app.current_user_id` (verified set in `withTenantTx`), `REVOKE ALL FROM PUBLIC, om_portal`, and zero edits to `seedTwoShops()`.
4. **Strict Cost & Secret Boundary:** `/v1/onboarding/me` for `TECH` must never query or expose `unit_cost_cents`, `parts_matrices`, `min_gp_floor_bps`, `labor_rate_cents`, `tax_rate_ppm`, staff pay rates, or `shop_integrations` secrets, and `TECH` must remain `403` on `/v1/onboarding/*` shop-level endpoints.
5. **Public Driver `localStorage` Contract:** `/drivers/onboarding` and `/drivers` banner store non-PII step state purely in `om.driver.onboarding.v1`, never blocking search or requiring login.
6. **Android Pure-Kotlin Testability:** Isolate `DeviceSetupState` logic from Android framework views so `DeviceSetupStateTest.kt` runs fast under JUnit 4 alongside `ServerUrlValidatorTest.kt`.

---

## 7. Verified Codebase & Standards References

1. **V1.16 Onboarding Research & Implementation:** `docs/research/13-shop-onboarding-wizard.md`, `apps/web/src/app/(counter)/counter/onboarding/page.tsx`, `apps/web/src/components/counter/OnboardingBanner.tsx`, `apps/api/src/routes/onboarding.ts`, `packages/contracts/src/v116.ts`, `packages/db/migrations/0016_shop_onboarding_state.sql`.
2. **Shop Bay Surface & RBAC:** `apps/web/src/app/(bay)/bay/page.tsx`, `apps/web/src/app/(bay)/layout.tsx`, `apps/web/src/components/bay/BayWorkbench.tsx`, `apps/web/src/components/ui/AppTopBar.tsx`, `apps/web/src/components/ui/VinBarcodeScannerModal.tsx`, `apps/api/src/routes/bay-timecard.ts`.
3. **Drivers Public Companion:** `apps/web/src/app/(drivers)/drivers/page.tsx`, `apps/web/src/app/(drivers)/drivers/diagnose/page.tsx`, `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx`, `apps/web/src/components/ui/DriverAppShell.tsx`, `apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx`, `apps/api/src/routes/drivers.ts`.
4. **Role & Tenant Guards:** `packages/contracts/src/enums.ts` (`RoleCodeValues`), `packages/db/src/client.ts` (`withTenantTx`), `apps/api/src/routes/settings.ts`, `apps/api/src/routes/integrations.ts`, `apps/api/src/routes/parts.ts`, `apps/api/src/routes/reports.ts`.
5. **Native Android Wrapper:** `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt`, `ServerUrlValidator.kt`, `apps/android/app/src/main/AndroidManifest.xml`, `apps/android/app/build.gradle.kts`, `apps/android/app/src/main/res/values/strings.xml`, `colors.xml`.
6. **Design System & Accessibility:** `apps/web/src/styles/tokens.css`, `docs/research/03-ui-ux-best-practices-and-blueprint.md`, [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/).
