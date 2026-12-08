# OpenMechanic Cross-Platform Setup, PWA & Shop Hardware Guide

OpenMechanic runs identically across **Windows 10/11**, **macOS**, **iOS / iPadOS**, **Android**, and **Docker** (`ghcr.io` multi-arch images or source builds) using a unified Next.js 15 PWA (`apps/web` on `:3100` local / `:3000` Docker) and Fastify 5 API (`apps/api` on `:4100` local / `:3001` Docker).

---

## 0. 1-Click Release Downloads & Pre-Built Docker (`v0.5.0`)

- **Pre-Built Docker Compose (`ghcr.io`):** Pull multi-arch (`linux/amd64`, `linux/arm64`) release images for `api`, `web`, and `worker` alongside PostgreSQL 17, Valkey 8, Garage S3, and Caddy 2 without compiling locally:
  ```bash
  cp deploy/.env.example deploy/.env
  # Edit deploy/.env with strong secrets, then start:
  docker compose -f deploy/compose.ghcr.yaml up -d
  ```
- **macOS 1-Click Installer (`.dmg`):** Download `OpenMechanic-macOS-installer.dmg` from [GitHub Releases](https://github.com/ZacharyZell/OpenMechanic/releases) (or build locally via `bash scripts/build-mac-dmg.sh`), mount it, and double-click **`Install OpenMechanic.command`**.
- **Windows 10/11 1-Click Installer (`.zip`):** Download `OpenMechanic-Windows-installer.zip` from [GitHub Releases](https://github.com/ZacharyZell/OpenMechanic/releases) (or build via `bash scripts/package-windows-bundle.sh`), extract it, and double-click **`Install-OpenMechanic.cmd`** (see `WINDOWS-QUICKSTART.txt`).

---

## 1. Local Development & Same-Origin Architecture

Prerequisites:
- **Node.js >= 22** and **pnpm >= 10** (`pnpm@12.23.0`)
- **PostgreSQL 17** (native installer, Homebrew `postgresql@17`, or `deploy/compose.yaml`)

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev:api   # http://127.0.0.1:4100
pnpm dev:web   # http://localhost:3100
```

### Same-Origin Cookie Proxy (`/api/v1/*`)
`apps/web/next.config.ts` rewrites `/api/v1/:path*` to `${API_INTERNAL_URL || 'http://127.0.0.1:4100'}/v1/:path*`. Because browser requests stay same-origin against the web host, signed `HttpOnly; SameSite=Lax` session cookies work reliably on Safari (macOS/iOS), Chrome/Edge (Windows/Android), and LAN IP or Tailscale hostnames without cross-site cookie blocking.

---

## 2. Windows 10/11 (Native App & Scheduled Task)

The native Windows installer ([`scripts/install-windows-app.ps1`](../scripts/install-windows-app.ps1)) works in both **Windows PowerShell 5.1** and **PowerShell 7+**.

### Install

```powershell
# Demo install (seeds sample multi-tenant shop data):
powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1

# Clean production shop install (skips demo seed — opens /setup wizard on first run):
powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1 -CleanInstall
```

If your local PostgreSQL 17 superuser requires an explicit username/password (or custom port), set `PGUSER` / `PGPASSWORD` first:

```powershell
$env:PGUSER = "postgres"
$env:PGPASSWORD = "your_postgres_password"
powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1 -CleanInstall
```

**What `install-windows-app.ps1` sets up:**
1. Validates **Node.js >= 22**, **pnpm >= 10**, and **PostgreSQL 17** (`pg_isready`, `psql`, `createdb`), printing `winget` / `corepack` install instructions if any tool is missing.
2. Starts the `postgresql-x64-17` Windows service (if stopped) and ensures the `openmechanic` database exists.
3. Creates `.env` with fresh 32-byte random hex `SESSION_SECRET` and `ENCRYPTION_MASTER_KEY` values (if `.env` does not already exist; sets `ENABLE_DEMO_LOGIN=false` when `-CleanInstall` is passed).
4. Runs `pnpm install`, PostgreSQL migrations, the sample demo seed (unless `-CleanInstall` is passed), and `pnpm build`.
5. Creates `%LOCALAPPDATA%\OpenMechanic\start-openmechanic.cmd` and registers the **`OpenMechanicServer`** Windows Scheduled Task to run the API (`:4100`) and Web PWA (`:3100`) automatically at logon.
6. Creates **Desktop** (`%USERPROFILE%\Desktop\OpenMechanic.lnk`) and **Start Menu** (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\OpenMechanic.lnk`) shortcuts that launch Microsoft Edge or Google Chrome in frameless `--app=http://localhost:3100` mode (falling back to your default browser).

**Counter Hotkeys (Windows):** `Ctrl+K` (Command Palette), `F9` (New Intake), `F10` (Dispatch Board).

### Uninstall (Windows)

```powershell
# Stops server processes, removes OpenMechanicServer task and shortcuts (keeps Postgres data & .data\media):
powershell -ExecutionPolicy Bypass -File scripts\uninstall-windows-app.ps1

# Optional: also drop the 'openmechanic' PostgreSQL database and remove .data\media + browser profile:
powershell -ExecutionPolicy Bypass -File scripts\uninstall-windows-app.ps1 -PurgeData
```

---

## 3. macOS (Native App & LaunchAgent)

OpenMechanic includes a complete native macOS bundle and `launchd` service:

```bash
# 1. Setup Postgres 17, .env, migrations, demo seed (or pass --clean to skip demo seed and use /setup), and build:
pnpm setup:mac              # demo install
# or: bash scripts/setup-mac.sh --clean

# 2. Build /Applications/OpenMechanic.app and install LaunchAgent (com.openmechanic.server):
pnpm install:mac-app
```

- **App Bundle:** `/Applications/OpenMechanic.app` (or `~/Applications/OpenMechanic.app` if `/Applications` is not writable), launching Chrome `--app=http://localhost:3100` or Safari fallback.
- **Background Service:** `~/Library/LaunchAgents/com.openmechanic.server.plist` (auto-starts `scripts/start-mac.sh` on login; logs in `~/Library/Logs/OpenMechanic/`).
- **Counter Hotkeys (macOS):** `⌘K` (Command Palette), `F9` (New Intake), `F10` (Dispatch Board).

### Uninstall (macOS)

```bash
pnpm uninstall:mac-app
```

---

## 4. iOS / iPadOS, Android PWA, Mobile Bay QR, Public Booking & Tailscale Setup

Bay tablets, phones, and customer mobile browsers require a **Secure Context (HTTPS)** for camera capture (`navigator.mediaDevices`), live barcode detection, and Service Worker offline caching. You can expose your shop server over HTTPS using either **Caddy LAN TLS** or **Tailscale**.

### Mobile & Bay QR Connect (`/counter/settings` -> `Mobile & Bay QR`)
- Open **Settings -> Mobile & Bay QR** on the counter desktop to display **100% offline-rendered SVG QR codes** (`QrCodeSvg`) for **Bay DVI Mode** (`/bay`), **Counter** (`/counter`), and **Public Booking** (`/book/<slug>`).
- Switch between detected LAN IPv4 addresses (`os.networkInterfaces()`) and `APP_ORIGIN` (Caddy / Tailscale hostname), or tap **[Copy URL]** to share directly with bay tablets and phones.

### Public Online Booking (`/book/[slug]`)
- Every shop has a dedicated, zero-PII public booking page (e.g. `https://<your-shop-host>/book/<shop-slug>` or `http://localhost:3100/book/<shop-slug>` locally), powered by the scoped `resolve_public_booking_shop` database RPC so customer records remain completely isolated.
- Incoming customer requests land in `/counter/schedule` under **Online Booking Requests** (`REQUESTED` status) with real-time SSE updates and one-click **[Confirm & Assign Bay]**.

### Option A: Tailscale (`tailscale serve`) — Recommended for Multi-Device & Remote Bay Access
Tailscale gives your shop desktop, bay iPads, Android tablets, and phones zero-config encrypted HTTPS (`https://<machine-name>.<tailnet>.ts.net`) without router port-forwarding or manual certificate trust steps:

1. Install **Tailscale** on the shop host (Windows/macOS/Linux) and on each technician tablet/phone, signed into the same tailnet.
2. On the shop host running OpenMechanic on port `3100`, expose it cleanly with trusted Tailscale HTTPS:
   ```bash
   tailscale serve --bg http://127.0.0.1:3100
   ```
3. Update `APP_ORIGIN` and `CORS_ORIGINS` in `.env` to include your `https://<machine>.<tailnet>.ts.net` URL and restart the OpenMechanic server.
4. Open `https://<machine>.<tailnet>.ts.net` on iOS/Android to install the PWA.

### Option B: Shop LAN HTTPS via Caddy (`deploy/compose.yaml`)
In Docker deployments, **Caddy 2** automatically provisions LAN TLS (`tls internal`) or public ACME certificates:
- **iOS & iPadOS (Safari):**
  - Open the HTTPS shop URL in Safari -> tap **Share** -> **Add to Home Screen**.
  - When using Caddy's `internal` LAN CA, install and enable full trust for the Caddy root certificate under **Settings -> General -> About -> Certificate Trust Settings**.
  - *Offline Sync Note:* iOS Safari does not support Web Background Sync; OpenMechanic automatically flushes the IndexedDB DVI media outbox on `online`, `visibilitychange`, `focus`, and manual retry.
- **Android (Chrome / Edge):**
  - Open the HTTPS shop URL -> tap **Install app** / **Add to Home screen**.
  - Supports Service Worker Background Sync in addition to automatic `online` / `visibilitychange` queue flushing, plus responsive layouts for narrow foldable covers (`344px`), phones (`390px`), and unfolded tablets (`720px+`).

---

## 5. Shop Hardware Tips

### USB Keyboard-Wedge VIN Barcode Scanners
- Most 1D/2D shop barcode scanners (Honeywell, Zebra, Symbol, Tera) operate as **USB HID keyboard wedges** out of the box—no proprietary driver needed on Windows or macOS.
- On `/counter/intake`, click **Scan VIN Barcode** (or focus the VIN input) and scan the door-jamb or windshield Code 39 / Code 128 / DataMatrix VIN label.
- **Scanner Configuration Tip:** Program the scanner's suffix/terminator to **`CR` / `Enter`** (standard default on most scanners) and strip leading `I` prefixes if your scanner adds an ISO VIN prefix so the 17-character VIN normalizes and triggers NHTSA vPIC decoding immediately.

### Camera `BarcodeDetector` (Tablets & Laptops)
- The **Scan VIN Barcode** modal uses the browser's hardware-accelerated **`BarcodeDetector` API** (`code_39`, `code_128`, `data_matrix`, `qr_code`) over `navigator.mediaDevices.getUserMedia`.
- **Browser Support:** Works natively in **Chrome & Edge** on **Android, Windows, and macOS** when served over **`https://`** (Caddy TLS or `tailscale serve`) or `http://localhost`.
- **iOS Safari Fallback:** Safari on iOS/iPadOS does not currently expose `window.BarcodeDetector`; the modal automatically presents the keyboard-wedge / manual 17-character VIN entry fallback without breaking intake workflows.

### 2" × 1" Thermal Oil-Change & Service Reminder Stickers
- Open any Repair Order (`/counter/ro/[id]`) and click **Print Sticker** (route `/counter/ro/[id]/stickers`) to generate a high-contrast service reminder label containing shop name/phone, vehicle, mileage, next service mileage/date, and oil specification.
- **Printer Setup (Dymo LabelWriter / Zebra ZD / Brother QL):**
  1. Load **2" × 1"** (50.8mm × 25.4mm) direct-thermal labels.
  2. In the browser Print dialog, select the thermal printer, set **Paper Size** to `2" × 1"` (or custom `2in × 1in`), set **Margins** to `None`, and uncheck **Headers and footers**.
  3. OpenMechanic's `@media print` `.thermal-sticker-2x1` stylesheet formats the sticker edge-to-edge for crisp thermal output, while standard RO Print (`/counter/ro/[id]/print`) remains formatted for 8.5" × 11" statutory BAR estimates and invoices.

---

## 6. Verified Shop Backups & Cross-Platform Restore (`v0.4.0`)

- **Owner / Manager RBAC:** Open **Settings -> Backups** (`/counter/settings`) to create, verify (`SHA-256`), download (`JSON_BUNDLE`), or dry-run restore shop snapshots (`canned_jobs`, `vendors`, `vendor_catalog_items`, `customers`, `vehicles`).
- **Secret-Free Portability:** Backup bundles deliberately exclude user password hashes, integration secrets, and immutable ledger tables (`audit_logs`, `invoices`, `payments`, `authorization_events`), making them safe to move between **Windows** (`.data\media\backups\<shopId>\`), **macOS** (`.data/media/backups/<shopId>/`), and **Docker** deployments.

---

## 7. Competitor Shop Migration & Bay Diagnostics (`v0.5.0`)

### Competitor CSV Migration Presets (`/counter/import`)
- Open **Legacy Import** (`/counter/import`) to migrate existing shop data from **Mitchell 1**, **Tekmetric**, **Shop-Ware**, **AutoLeap**, **Shopmonkey**, **RO Writer**, or generic **CSV/JSON** exports.
- Header auto-detection (`detectCompetitorPreset`) maps vendor column synonyms automatically, provides per-preset **[Load Sample CSV]** templates, and computes **VIN & phone deduplication** (`CREATE` vs. `MERGE`) in dry-run before committing.

### Bay DVI Measurements Matrix & OBD-II DTC Parser (`/bay` & `/approve/:token`)
- **Tire / Brake / Battery Matrix:** Technicians enter FL/FR/RL/RR tire tread (`32nds`), PSI, and DOT codes, brake pad measurements (`mm`), and battery CCA/voltage/health (`GOOD`, `MARGINAL`, `REPLACE`), which render visually in both Bay DVI and the Customer Approval Portal (`VehicleHealthVisualCard` — zero internal costs or staff notes).
- **OBD-II Scan-Report DTC Parser:** Paste raw Bluetooth/tablet OBD-II scan text (e.g., `P0420`, `P0171`, `C0035`, `U0100`) or enter codes manually; OpenMechanic parses `[PBCU]xxxx` codes into `POWERTRAIN` / `BODY` / `CHASSIS` / `NETWORK` severity badges and lets advisors click **[+ Add Diag Job]** to create a linked diagnostic labor line item on the RO.

---

## 8. First-Run Setup Wizard, Multi-Shop Rollup, Fleet AR & Quick-Specs (`v0.8.0`)

- **Universal First-Run Setup (`/setup`):** When installed with `--clean` (`setup-mac.sh`) or `-CleanInstall` (`install-windows-app.ps1`) or on a blank Docker database, opening `http://localhost:3100` guides the owner to `/setup` to configure shop info, labor/tax rates, and the initial Owner account via `POST /v1/public/bootstrap` (advisory-locked; returns `409` once initialized).
- **Multi-Shop & Owner Accounting (`/counter/reports`):** Owners can add additional shop locations from Settings/Header, view the **Multi-Shop Central Office Rollup** (evaluated per-shop inside `runTenantTx`), export formula-safe **Sales Tax Filing CSVs**, and inspect the **Advisor Performance Leaderboard**.
- **Fleet AR Statements & Batch Payments (`/counter/customers/[id]/statement`):** Print Net-30 Fleet AR statements (`@media print`) with `Current / 1–30 / 31–60 / 61–90 / 90+` aging buckets and apply idempotent **FIFO Batch Payments** across open invoices.
- **Vehicle Quick-Specs & External Repair Data Launcher:** Counter RO detail and Bay DVI surface objective `vehicle_service_specs` (oil viscosity/capacity, drain plug & lug nut torque, tire PSI, coolant, spark plug gap, BCI battery group) alongside 1-click deep links to your shop's BYO **ALLDATA** or **ProDemand** subscription configured in Settings.

---

## 9. Customer Companion App PWA (`/drivers`, `v0.9.0`)

- **Dedicated Consumer PWA Manifest:** `/drivers` serves a consumer-scoped Web App Manifest (`/drivers/manifest.webmanifest` with `start_url: '/drivers'`, `scope: '/drivers'`, `display: 'standalone'`) and `DriverAppShell` (`beforeinstallprompt` install prompt on Chrome/Edge/Android + Safari Add-to-Home-Screen instructions on iOS, plus a `344px+` mobile bottom tab bar).
- **Shop Discovery & ASE Mechanic Selection (`/drivers`, `/drivers/[slug]`):** Powered by `om_portal` least-privilege `SECURITY DEFINER` RPCs (`list_public_shops`, `resolve_public_driver_shop`) with geolocation radius, amenity filters, shop hours, ASE mechanic profiles, and advisory-locked slot booking (`POST /v1/public/book/:slug/requests`).
- **Virtual Pre-Diagnosis & CA BAR Compliance (`/drivers/diagnose`):** Evaluates 15 symptom rules, NHTSA VIN + recall `ParkIt` escalation, and `BigInt` Economy / OE-Equivalent / OEM retail ballpark tiers with zero wholesale cost fields, surfacing `DO_NOT_DRIVE` safety banners (disabling waiter bookings) and the mandatory CA BAR `16 CCR § 3353` / `B&P § 9884.9` non-binding disclaimer.
- **RO-Verified Reviews & Moderation (`/approve/:token`, `/counter/settings`):** Customers with completed ROs (`READY_PICKUP`, `INVOICED`, `CLOSED`) can submit one anti-Sybil review per RO (`uq_customer_reviews_shop_ro`), while Owners/Managers configure ASE mechanic profiles, shop amenities/hours, and review moderation in **Shop Settings**.

---

## 10. Business Scheduler, Lifecycle Campaigns & TCPA Compliance (`v0.10.0`)

- **Hours, Shifts, Holidays & Bay Capacity (`/counter/scheduler`):** Configure Mon–Sun shop operating hours, `CLOSED` / `MODIFIED_HOURS` holiday overrides, per-employee weekly shifts & staggered lunch breaks, and Manager PTO approvals (`APPROVED` / `DENIED`). All rules sync automatically into `/drivers/[slug]` and `/book/[slug]` live slot availability (`409 SLOT_UNAVAILABLE` on closed slots) and feed the 7-day tech-hour vs. booked-bay capacity strip.
- **Specials, Retention Automations & Segmented Campaigns (`/counter/campaigns`):** Enable 6 automated lifecycle rules (`48h` / `2h` reminders, `DECLINED_JOB_FOLLOWUP`, `OIL_SERVICE_DUE`, `24h` post-visit review invites, `180d` win-back), publish trackable promo coupons (`BRAKE25`, `OIL15`) onto `/drivers/[slug]` Current Shop Specials, apply promos directly on Repair Orders (`ro-apply-promo-btn` with `BigInt` discount calculation & `expected_version` locking), and track Closed-RO revenue ROI.
- **TCPA / CAN-SPAM Guardrails & Zero-PII `/unsubscribe/[token]`:** Marketing messages strictly require explicit `marketing_sms_opt_in` / `marketing_email_opt_in`, defer outside shop-local `08:00`–`20:00` quiet hours (`DEFERRED_QUIET_HOURS`), enforce a 14-day frequency cap, honor Twilio `STOP`/`START` keywords across shared-phone households, support BYO `smtp` + `twilio` or zero-config manual `sms:` links, and expose a zero-login, zero-PII preference page at `/unsubscribe/[token]` via `public.resolve_unsubscribe_token`.

---

## 11. Unified Entry Toggle & Native Foldable-Ready Android APK (`v0.11.0`)

- **Unified Login Mode Toggle (`/`):** The root entry page supports a 2-segment **`Shop Staff` <-> `Customer / Driver`** toggle (`?mode=staff` default / `?mode=driver`). In `Customer / Driver` mode, staff login forms, demo buttons, and setup banners stay hidden while drivers get direct buttons for **Find Mechanics** (`/drivers`), **Free Virtual Diagnosis** (`/drivers/diagnose`), **Book Service**, and **Estimate Approval Code** lookup (`/approve/<token>`). Staff sign-in routes `TECH` users to `/bay` and Counter/Owner roles to `/counter`, and `DriverAppShell` links back via **`Shop Staff Sign-In`** (`/?mode=staff`).
- **Native Foldable-Ready Android APK (`apps/android/`):** Built cleanly outside `pnpm-workspace.yaml` (`com.openmechanic.app`, `minSdk 26`, `targetSdk 35`, Kotlin 2.1.20 / AGP 8.9.1 / Gradle 8.13):
  - **Foldable & Edge-to-Edge Continuity:** Uses `WindowInsetsCompat` display-cutout/IME padding and `resizeableActivity="true"` with full `configChanges` so Samsung Galaxy Z Fold cover (`344dp`) <-> unfolded (`720dp+`) transitions never reload the WebView.
  - **Security & Hardware Permissions:** `ServerUrlValidator` keeps configured OpenMechanic server pages inside the WebView while dispatching external `http(s)` links (Stripe, ALLDATA, ProDemand) and `tel:`/`sms:`/`mailto:` URIs via `Intent.ACTION_VIEW`; `network_security_config.xml` permits shop LAN HTTP; runtime `CAMERA` + `FileProvider` support VIN scanning and DVI photo capture.
  - **Build & Sign Release APK:**
    ```bash
    bash scripts/build-android-apk.sh \
      --server-url http://10.0.2.2:3100 \
      --out-dir /tmp/openmechanic-v0.11.0 \
      --apk-name OpenMechanic-android.apk
    ```
    Keystores are stored outside git at `$HOME/.openmechanic/android-release.keystore` and verified with `apksigner verify --verbose` (APK Signature Scheme v2) and `aapt2 dump badging`.

---

## 12. Automotive Data Hub, NHTSA Bulk TSBs & Wholesaler Punchout (`v0.12.0`)

- **Objective Vehicle Dossier & Legal IP Firewall (`/counter/data-hub`):** Bundles 190+ US objective mechanical specs (`oil_viscosity`, `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type`, torque, PSI, BCI battery — non-copyrightable facts under `17 U.S.C. § 102(b)`) and fuel-filtered mileage maintenance interval evaluation (`DUE_NOW` / `UPCOMING` / `OK`).
- **SSRF-Allowlisted NHTSA ODI TSBs & Recalls:** Syncs official US public-domain flat files strictly from `https://static.nhtsa.gov/odi/ffdd/` (`redirect: 'manual'`, `400 INVALID_FEED_URL` on non-allowlisted hosts) and caches federal YMM safety recalls locally (`vin_specific_recall_verified: false` safety notice).
- **BYO Commercial Labor-Guide Adapters (`apps/adapters`):** Combines closed-RO `P50`/`P75` actual labor benchmarks, shop playbooks, and canned jobs with `428 PARTNER_CREDENTIALS_REQUIRED`-gated BYO adapters for **MOTOR DaaS** (`motor_daas`), **Autodata** (`autodata`), and **HaynesPro** (`haynespro`) configured in **Shop Settings**.
- **Official Wholesaler Punchout (`/counter/parts`):** Supports **PartsTech**, **WHI Nexpart**, and **Worldpac speedDIAL** via official API keys in `LIVE` mode (`428` when unconfigured) or clearly badged `SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER` mode, importing carts idempotently (`WHOLESALER_CART_IMPORT`, `409 PUNCHOUT_ALREADY_IMPORTED`) with `BigInt` Parts Matrix markup and zero-markup core pass-through.

---

## 13. Stockroom Inventory, Tires/DOT, QBO, Stripe Terminal, Thermal 2x2 / 80mm Print & SMS Inbox (`v0.13.0`)

- **Stockroom Inventory, Cycle Counts & Tires/DOT (`/counter/inventory`):** Tracks live on-hand vs. RO-reserved stock (`RO_RESERVE`, `RO_CONSUME`, `RO_RELEASE`) using `ORDER BY id ASC FOR UPDATE` locks, `409 INSUFFICIENT_STOCK` non-negative guards, weighted moving-average `BigInt` cost on PO receive, immutable `inventory_movements` ledger, batch cycle counts with shrinkage calculation, and 49 CFR § 574.5 DOT TIN validation (8–13 chars + 6-year age advisory + TPMS relearn notes).
- **QuickBooks Online (QBO) Two-Way Sync & Stripe Terminal Tap-to-Pay:** Configure `quickbooks` credentials and Stripe `terminal_location_id` in **Shop Settings**. Both `/counter/reports` QBO Sync and `/counter/ro/[id]` Stripe Terminal Tap-to-Pay enforce `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode when unconfigured and offer badged `SANDBOX` preview flows with `QBO_SYNC` / `TERMINAL_COLLECT` / `PAYMENT` idempotency.
- **Thermal `2" × 2"` Oil Stickers & `80mm` POS Receipts:** Print `2in × 2in` direct-thermal oil reminders (`/counter/ro/[id]/sticker`, `@page om-sticker-2x2`) and `80mm` thermal POS receipts (`/counter/ro/[id]/receipt`, `@page om-receipt-80mm`, zero cost/GP% fields) by selecting the matching label/roll paper size, **Margins: None**, and disabling headers/footers.
- **Live 2-Way SMS Inbox & Mobile VIN Scanner:** `/counter/inbox` provides unified customer SMS threads with real-time SSE unread badges, TCPA `STOP`/`START` enforcement (`422 SMS_OPTED_OUT`), and native `sms:` fallback, while `VinBarcodeScannerModal` is mounted across Intake, `/counter/data-hub`, and `/bay`. Also bundles `1,300+` US objective quick-specs, `175` maintenance schedules, and SSRF-hardened scheduled NHTSA background sync.

---

## 14. ALLDATA-Grade Repair Info Engine: Wiring, Torque SOPs & Confirmed Fixes (`v0.14.0`)

- **Interactive Wiring Diagram & Pinout Viewer (`/counter/repair-info`):** Includes 5 original Apache-2.0 generic reference circuits (OBD-II J1962 16-Pin DLC, Starter & Charging, CAN-Bus 60-Ohm Termination, Dual Cooling Fan Relay, Fuel Pump Relay & Inertia Cutoff) with touch/mouse pan, zoom, dark canvas mode, wire highlighting, and connector pinout inspection. Custom shop SVG uploads pass a strict allowlist sanitizer rejecting `<script>`, `on*`, `javascript:`, `<foreignObject>`, external `<use>`, `<!DOCTYPE>`, and `<![CDATA[` (`422 UNSAFE_SVG_CONTENT`).
- **Step-by-Step Repair Procedures & Torque Verification:** Bundles 12 original general automotive SOPs plus tenant-isolated import from uploaded `shop_fsm_documents` PDFs/manuals. Technicians check off steps and enter actual fastener readings (`FT_LB`, `NM`, `IN_LB`) with automatic `In Spec` / `Out of Spec` verification saved per RO (`ro_procedure_progress`).
- **DTC Diagnostic Trees, Confirmed Fixes & BYO Adapter Hydration:** Walks techs through Pass/Fail test branches (linked directly from `/counter/ro/[id]`, `/bay`, and `/bay/dvi/[roId]` DTC rows), auto-harvests anonymized shop Confirmed Fixes when ROs finalize/close (zero wholesale cost or customer PII exposure) for 1-click Add-to-RO, and hydrates commercial `MOTOR DaaS`, `Autodata`, or `HaynesPro` data (`428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` without keys, or badged `SANDBOX` preview).

---

## 15. QuickBooks Online (QBO) OAuth 2.0, Auto Token Refresh & COA Auto-Mapper (`v0.15.0`)

- **Platform-Managed vs. Self-Hosted BYO OAuth:**
  - **Platform-Managed:** When `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET` are configured on the server, shop owners open **Settings -> BYO Integrations** (`/counter/settings?tab=byo_integrations`) or **Money & Reports** (`/counter/reports`) and click **Connect to QuickBooks** with zero credential entry.
  - **Self-Hosted Shop BYO:** Expand **Self-Hosted App Credentials (3-Step Setup)** on the QuickBooks card, copy the displayed Redirect URL (`<origin>/api/v1/accounting/qbo/oauth/callback`), paste it into your Intuit Developer App, and save your encrypted `Client ID` and `Client Secret` (AES-256-GCM).
- **Security & Rolling Auto-Refresh:** OAuth `/start` binds a single-use SHA-256 `state_hash` to `(shop_id, user_id)` with a 10-minute TTL and atomic callback consumption; Intuit token/API requests enforce a strict Intuit domain allowlist (`oauth.platform.intuit.com`, `developer.api.intuit.com`, `quickbooks.api.intuit.com`, `sandbox-quickbooks.api.intuit.com`) with `redirect: 'manual'`. Access tokens refresh automatically before the 60-minute expiration (`QBO_INVALID_GRANT` sets `RECONNECT_REQUIRED`), and **Disconnect** revokes Intuit OAuth tokens while preserving BYO app keys.
- **8-Slot COA Auto-Mapper & Scheduled Sync:** Click **Fetch Accounts & Auto-Map** to populate all 8 accounting slots (`Parts Sales`, `Labor Sales`, `Sublet Sales`, `Shop Supplies & Fees`, `Sales Tax Payable`, `Core Deposit Liability`, `Discounts Given`, `Clearing / Deposit Bank Account`), enable **Auto-sync on invoice finalize** and **Daily automatic background sync** (`apps/worker/src/jobs/qbo-scheduler.ts`), and reconcile QBO `Payment` / `Invoice` updates idempotently (`qbo-pull:<realmKey>:<externalPaymentId>`).

---

## 16. Guided 7-Step Shop Onboarding Wizard (`v0.16.0`)

- **Guided 7-Step Setup (`/counter/onboarding`):** After initial bootstrap (`/setup`), shop Owners and Managers can complete full shop configuration in under 10 minutes across 7 structured steps (`shop_profile`, `rates_and_jobs`, `team_and_schedule`, `accounting_and_payments`, `parts_and_repair_data`, `data_migration`, `launch_ready`) persisted in PostgreSQL (`0016_shop_onboarding_state.sql` with `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` tenant policy, and `REVOKE ALL FROM om_portal, PUBLIC`).
- **Idempotent 1-Click Starter Packs:** Step 2 (`rates_and_jobs`) installs a 5-tier `COMPOUND_GRADUATED` industry parts markup curve (`40.00%` GP floor) and 6 essential canned jobs (`OIL-SYN`, `DIAG-CHK`, `BRK-FRT`, `TIRE-ROT`, `BATT-SVC`, `AC-SERV`) scaled to the shop's hourly labor rate—safe to re-run idempotently without duplicating matrices or jobs.
- **OAuth `return_to` Wizard Resumption:** Starting QuickBooks OAuth from Step 4 (`accounting_and_payments`) preserves `return_to` inside the single-use SHA-256 `state_hash` record so Intuit redirects cleanly back to `/counter/onboarding?step=accounting_and_payments&qbo=connected`.
- **Cross-Platform & Foldable Parity (`1440px`, `720px`, `344px`, Android APK):** Renders a master-detail step rail on desktop (`1440px`), responsive single-column forms on tablets (`720px`), and a compact `All Steps` drawer on narrow foldable covers (`344px`) and the native Android APK, paired with a dismissible `/counter` progress banner (`Continue Setup ->` / `Dismiss`).

---

## 17. Universal Role-Based & Device Onboarding System (`v0.17.0`)

- **Role-Aware Staff Wizards (`0017_user_role_onboarding.sql`):** Stores per-user, per-shop checklist progress in `user_role_onboarding` (`ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` policy, `REVOKE ALL FROM PUBLIC, om_portal`).
  - **Counter Roles (`/counter/onboarding`):** Automatically renders a tailored 5-step quick-start for `SERVICE_ADVISOR`, `PARTS_MANAGER`, and `BOOKKEEPER` alongside the 7-step `OWNER` / `MANAGER` wizard.
  - **Bay Technician (`/bay/onboarding`):** Glove-friendly 5-step onboarding covering Bay Queue job timers, lift-bay offline DVI, VIN barcode scanner, specs/FSM manuals, and parts readiness—strictly omitting wholesale part costs, GP%, and shop secrets.
- **Zero-Login Driver Quick-Start (`/drivers/onboarding`):** Saves 4-step consumer preferences (`om.driver.onboarding.v1` in `localStorage`) completely client-side with zero account creation or PII/wholesale leakage, launching directly into `/drivers` or `/drivers/diagnose`.
- **Desktop, Foldable (`344px`/`720px`) & Native Android First-Launch Wizard (`v1.17.0` / `11700`):** Responsive `All Steps` stepper drawer scales cleanly from `1440px` desktop monitors to `720px` unfolded tablets and `344px` narrow foldable cover screens; the native Android APK (`apps/android/`) adds `DeviceSetupState.kt` and a 3-step First-Launch Device Setup Wizard configuring Shop Server URL, Camera/Media readiness, and Shop Staff vs. Driver mode (`?mode=staff` / `?mode=driver`).

---

## 18. Weekly-First Payroll, Pay Plans & CA 226.2 Engine (`v0.18.0`)

- **Weekly-First Payroll Workspace (`/counter/payroll`, `0018_payroll_engine.sql`):** Defaults to `WEEKLY` (Monday–Sunday shop timezone) with 1-click **Run This Week** / **Run Last Week**, while supporting `BIWEEKLY`, `SEMI_MONTHLY`, and `MONTHLY` cadences across 6 deterministic `BigInt` pay plans (`HOURLY`, `FLAT_RATE`, `FLAT_WITH_GUARANTEE`, `TIERED_FLAT_RATE`, `SALARY`, `SALARY_PLUS_COMMISSION`).
- **CA Labor Code § 226.2 Separation, Period Locking & CSV Exports:** Tracks `billed_hours`, `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, and `unpaid_meal_minutes` separately; blocks `APPROVE`/`LOCK` when open timers exist inside the window; preserves immutable `LOCKED` snapshots alongside atomic `VOIDED` unlock; and exports RFC-4180 formula-neutralized CSVs for Gusto, ADP RUN, QuickBooks Payroll, and Canonical OpenMechanic Payroll.
- **Bay Self-Service `My Pay Stubs` Across Desktop, Foldable & Android APK:** Technicians tap **My Pay Stubs** directly inside `/bay` (at `1440px` desktop, `720px` tablet, `344px` foldable cover, or inside the native Android APK) to view and print strictly their own `APPROVED`/`LOCKED` pay stubs (`403` / zero cross-user leakage guaranteed by `0018` RLS).

---

## 19. Live OBD-II Bluetooth Scanner & Plate-to-VIN Auto-Intake (`v0.19.0`)

- **Android Classic Bluetooth SPP (`v1.19.0` / `versionCode 11900`):** The native Android wrapper (`apps/android/`) pairs ELM327 / OBDLink Classic Bluetooth adapters via `Elm327Protocol.kt` and an origin-verified JavaScript bridge (`AndroidObdBridge.kt`) using Android 12+ `BLUETOOTH_CONNECT` and `BLUETOOTH_SCAN` (`usesPermissionFlags="neverForLocation"`), enforcing strictly read-only SAE J1979 / ISO-TP reads (Mode `04` DTC clear blocked in both Kotlin and the API).
- **Web Bluetooth BLE + Simulator / Raw ELM327 Hex (`1440px` / `720px` / `344px`):** Desktop and tablet Chrome/Edge browsers connect directly to BLE OBD-II dongles via Web Bluetooth (`navigator.bluetooth`), while any device (including iOS/foldable covers at `344px`) can import Raw ELM327 Hex logs or run the deterministic SAE J1979 Simulator, persisting Pre-Scan/Diagnostic/Post-Scan history, Pre-vs-Post diffs, ECU VIN mismatch alerts, Mode `02` Freeze-Frame, I/M Readiness, and `PERMANENT` (Mode `0A`) DTCs into PG17 (`0019_obd_scans_and_plate_lookup.sql` with `ENABLE + FORCE RLS` & `REVOKE ALL FROM om_portal`).
- **SSRF-Hardened Plate-to-VIN Auto-Intake (`/counter/intake`, `plate_to_vin`):** Configure BYO Plate-to-VIN credentials in **Settings -> BYO Integrations** (`plate_to_vin`) or preview in `SANDBOX` mode; outbound `PlateToVinProvider` calls validate HTTPS allowlists and block private/loopback/link-local SSRF targets while caching normalized `(state, plate)` lookups inside tenant-scoped `plate_lookup_cache` for instant RO check-in.

---

## 20. Commercial Fleet Manager Portal, PM Schedules & Consolidated Billing (`v0.20.0`)

OpenMechanic V1.20 (`v0.20.0`) adds an end-to-end **Commercial Fleet Manager Portal**, **Preventive Maintenance (PM-A / PM-B / PM-C) & FMCSA/DOT Compliance Engine**, **PO Auto-Approval Policies**, and **Net-30 Consolidated Billing** across desktop, tablet, and foldable mobile screens:

- **Shop Staff Fleet Hub (`/counter/fleet`):** Configure per-account **Net-30 Credit Limits**, **Auto-Approve Spending Caps**, **PO # Regex Validation**, and **PM Interval Policies** (`PM-A`, `PM-B`, `PM-C` mileage + calendar windows plus FMCSA `49 CFR 396.17` 365-day annual DOT inspection tracking with `OVERDUE` / `DUE_SOON` / `OK` and `EXPIRED` / `EXPIRING_30D` / `COMPLIANT` status badges). Generate SHA-256 hashed 256-bit portal invite links (`/fleet/[token]`) with 1-click instant revocation, export Net-30 consolidated CSV statements, and reconcile FIFO batch AR payments.
- **Public Unauthenticated Fleet Manager Portal (`/fleet/[token]`):** Gives fleet managers passwordless, zero-friction access from desktop (`1440px`), tablet (`720px`), and narrow foldables (`344px`) in both **Daylight (`Light`)** and **Under-Lift (`Dark`)** themes with zero horizontal overflow. Managers can review pending estimates, inspect unit/DOT/PM compliance health, print a formatted DOT/PM compliance sheet, download consolidated Net-30 statements (`Current`, `1–30`, `31–60`, `61–90`, `90+` aging buckets), and click **Authorize with PO** or **Decline** (persisted via `authorization_events` `FLEET_PO` and `@openmechanic/finance` FSM).
- **Strict Zero-Leakage & Database Isolation (`0020_fleet_portal_and_pm.sql`):** All fleet portal responses are filtered through strict `.strict()` Zod DTOs so internal shop fields (`unit_cost_cents`, `core_cost_cents`, `gp_percent`, `vendor_id`, `tech_note`) are never serialized to external fleet tokens. PostgreSQL 17 migration `0020_fleet_portal_and_pm.sql` enforces `ENABLE + FORCE ROW LEVEL SECURITY`, `om_portal` `42501` privilege isolation, and `SECURITY DEFINER` token-scoped lookup functions.
- **Native Android App Parity (`1.20.0` / `versionCode 12000`):** Bumps `apps/android/app/build.gradle.kts` to `versionName = "1.20.0"` (`versionCode = 12000`) alongside the V1.20 `/tmp/openmechanic-v0.20.0` Android APK build pipeline while preserving Classic Bluetooth SPP OBD-II scanning and mobile Fleet Portal access.

---

## 21. Warranty Split Billing, Core & RMA Returns & Sublets (`v0.21.0`)

OpenMechanic V1.21 (`v0.21.0`) adds a unified **Warranty, Cores & Sublets Hub (`/counter/warranties`)**, an inline RO summary card (`/counter/ro/[id]`), and a `/counter/parts` cross-link (`Warranty, Cores & Sublets`) across desktop, tablet, and foldable mobile devices:

- **4-Tab Counter Operations (`/counter/warranties`):**
  1. **Parts Cores & Aging:** Tracks core return deadlines (`OVERDUE`, `EXPIRING_7D`, `OPEN`, `CREDITED`), supports 1-click idempotent RO core extraction (`Sync Cores from ROs`), and issues customer credit memos upon reconciliation.
  2. **Defective RMAs & Labor Claims:** Tracks vendor parts RMAs and warranty labor recovery claims alongside claimed-vs-credited variance reconciliation.
  3. **Extended Warranty & Split Billing:** Coordinates third-party extended service contract (`WARRANTY_ESC`) authorizations, deductibles, split payments (warranty escrow payout + optional customer uncovered balance/deductible collection), and QBO sync queuing.
  4. **Sublet Work Orders:** Manages outside vendor sublet POs (alignment, ADAS calibration, machine shop) with automatic `< 20%` gross profit (`GP`) floor warnings and BAR-ceiling-checked RO line synchronization.
- **Responsive Cards, Tables & Daylight / Under-Lift Parity (`1440px` / `720px` / `344px`):** On `1440px` desktop and `720px` tablet viewports, `/counter/warranties` renders dense operational tables, KPI strip cards, and split-pay / RO-sync modals; on `344px` foldable cover screens, tabs and filter pills wrap cleanly into stacked mobile cards with `0px` horizontal overflow. Both **Daylight (`Light`)** and **Under-Lift (`Dark`)** palettes pass `@axe-core/playwright` contrast checks (`0` violations).
- **Database Isolation & `BigInt` Split-Billing Invariants (`0021_warranty_cores_rma_and_sublets.sql`):** All four V1.21 tables (`parts_core_returns`, `parts_rma_claims`, `warranty_claims`, `sublet_work_orders`) enforce `ENABLE + FORCE ROW LEVEL SECURITY`, fail-closed `app.current_shop_id` UUID handling (`22P02`-safe against `'portal_guest'` / empty / `NULL`), explicit `om_portal` (`42501`) denials, and 13 composite/partial indexes (`0` `Seq Scan`s under `EXPLAIN ANALYZE`). Warranty split calculations execute in exact `BigInt` cents inside `@openmechanic/finance`, guaranteeing `warrantyPayableCents + customerPayableCents === grandTotalCents` across every invoice split.
- **REST API Endpoints (`apps/api/src/routes/warranty-cores-sublets.ts`):**
  - Summary & inline RO card: `GET /v1/warranty-hub/summary`, `GET /v1/repair-orders/:roId/warranty-sublet-summary`
  - Parts cores: `GET /v1/parts-cores`, `POST /v1/parts-cores`, `POST /v1/parts-cores/sync-from-ro`, `PATCH /v1/parts-cores/:id`
  - Defective RMAs & labor claims: `GET /v1/parts-rmas`, `POST /v1/parts-rmas`, `PATCH /v1/parts-rmas/:id`
  - Extended warranty claims & split payments: `GET /v1/warranty-claims`, `POST /v1/warranty-claims`, `PATCH /v1/warranty-claims/:id`, `POST /v1/warranty-claims/:id/split-pay`
  - Sublet work orders: `GET /v1/sublets`, `POST /v1/sublets`, `PATCH /v1/sublets/:id`, `POST /v1/sublets/:id/sync-to-ro`

---

## 22. After-Hours Key-Drop Kiosk, Loaner Agreements & Shuttle Dispatch (`v0.22.0`)

OpenMechanic V1.22 (`v0.22.0`) delivers an unauthenticated customer **After-Hours Key-Drop Kiosk (`/kiosk/[slug]`)** alongside the staff 3-tab **`/counter/loaners`** hub (`After-Hours Kiosk`, `Loaner Fleet & Agreements`, and `Shuttle Dispatch`) across desktop, tablet, and foldable phones:

- **Public After-Hours Key-Drop Kiosk (`/kiosk/[slug]`):** Designed for lobby tablets and QR phone scans at `1440px` desktop, `720px` tablet, and `344px` foldable mobile with `0px` horizontal overflow in both **Daylight (`Light`)** and **Under-Lift (`Dark`)** themes (`0` `@axe-core/playwright` contrast violations). Customers enter contact/vehicle info, concern & walkaround notes, raster-only walkaround photo URLs, diagnostic pre-authorization limits, and a touch/mouse `<SignaturePad />`, receiving an immediate **`KD-*` Key-Tag Receipt** screen for the drop-box envelope.
- **Staff 3-Tab Operations Hub (`/counter/loaners` & `/counter/loaners/agreements/[id]/print`):**
  1. **After-Hours Kiosk:** Tracks `WAITING_KEYS`, `KEYS_RECEIVED`, `CONVERTED_TO_RO`, and `CANCELLED` submissions with rendered drop-box signatures and atomic **Convert to RO** creation.
  2. **Loaner Fleet & Agreements:** Monitors courtesy unit availability, insurance/registration expiration alerts, database-enforced single-active-checkout mutex (`uq_loaner_agreements_active_vehicle`), printable loaner agreements (`/counter/loaners/agreements/[id]/print`), and an exact **`BigInt` Loaner Return Calculator** (daily base rate, excess mileage overage, fuel deficit charge, daily late fee, and damage fee).
  3. **Shuttle Dispatch:** Assigns shop drivers to `Pick-Up` / `Drop-Off` rides and advances ride status (`Requested` -> `Assigned` -> `En Route` -> `Completed` / `Cancelled`).
- **SVG XSS Firewall, Rate Limits & Database Isolation (`0022_kiosk_loaners_and_shuttle.sql`):** Public submissions on `POST /v1/public/kiosk/:slug` enforce a `65,536`-byte (`64 KB`) body limit, per-IP/slug sliding-window rate limiting, raster-only photo URL/MIME checks (blocking `svg+xml` / `<svg>` / active script payloads in both walkaround photos and signature data), and `resolve_shop_kiosk_slug` scoped resolution. Migration `0022_kiosk_loaners_and_shuttle.sql` enforces `ENABLE + FORCE ROW LEVEL SECURITY`, fail-closed `app.current_shop_id` UUID guards, `om_portal` (`42501`) table isolation, and partial unique mutex index `uq_loaner_agreements_active_vehicle` (`14` composite/partial indexes verified at `0` `Seq Scan`s).
- **REST API Endpoints (`apps/api/src/routes/kiosk-loaners-shuttle.ts`):**
  - Public kiosk: `GET /v1/public/kiosk/:slug`, `POST /v1/public/kiosk/:slug` (`bodyLimit: 65_536`)
  - Hub & drop-offs: `GET /v1/kiosk-loaners-shuttle/summary`, `GET /v1/kiosk/dropoffs`, `PATCH /v1/kiosk/dropoffs/:id/status`, `POST /v1/kiosk/dropoffs/:id/convert-to-ro`
  - Loaner fleet & agreements: `GET /v1/loaners/vehicles`, `POST /v1/loaners/vehicles`, `PATCH /v1/loaners/vehicles/:id`, `GET /v1/loaners/agreements`, `GET /v1/loaners/agreements/:id/print-payload`, `POST /v1/loaners/agreements`, `POST /v1/loaners/agreements/:id/return`
  - Shuttle dispatch: `GET /v1/shuttle/requests`, `POST /v1/shuttle/requests`, `PATCH /v1/shuttle/requests/:id/status`

---

## 23. Multi-Location Owner Rollup & Inter-Shop Parts Transfers (`v0.23.0`)

OpenMechanic V1.23 (`v0.23.0`) adds **`/counter/enterprise`** (`Shop Office -> Multi-Location`) for owners, multi-shop managers, bookkeepers, and parts managers (`OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER`):

- **Executive KPI Ribbon & Location Benchmarking (`30D` / `90D` / `YTD`):** Compares consolidated and per-branch metrics (**Consolidated Revenue**, **ARO**, **Consolidated GP%**, **Parts GP%**, **Effective Labor Rate**, **Tech Efficiency %**, **Org Stockroom Value**, and **Open WIP**) side by side (*Shop A* + *Petaluma Branch*), with formula-safe RFC-4180 CSV export.
- **Responsive Mobile Cards, Keyboard-Accessible Tables & Daylight / Under-Lift Parity (`1440px` / `720px` / `344px`):** Both `1440px` desktop/tablet benchmark matrices and inter-shop transfer tables render inside keyboard-scrollable `role="region"` (`tabIndex={0}`) wrappers, collapsing cleanly into stacked metric cards on `344px` foldables with `0px` horizontal overflow and `0` `@axe-core/playwright` violations across **Daylight (`Light`)** and **Under-Lift (`Dark`)** palettes.
- **Cross-Org Security Boundary (`0023_multi_location_and_transfers.sql`):** Composite unique FK target `uq_shops_id_org` prevents cross-organization transfer inserts at the database level; `inter_shop_transfers` and `inter_shop_transfer_lines` enforce dual-shop `ENABLE + FORCE ROW LEVEL SECURITY` (requiring both source and destination shop org alignment + `om_portal` isolation), while `SECURITY DEFINER` RPCs `get_user_org_authorized_shops` and `get_org_shop_rollup_metrics` restrict cross-location queries strictly to the caller's authorized organization shops.
- **Stock Conservation & Weighted Moving Average Cost Math:** Inter-shop parts transfers advance atomically through `REQUESTED -> APPROVED -> IN_TRANSIT -> RECEIVED` (or `CANCELLED`) under row locks, conserving total organization stockroom units and updating destination weighted moving average unit cost in integer cents alongside immutable `TRANSFER_OUT` and `TRANSFER_IN` stock movement records.
- **REST API Endpoints (`apps/api/src/routes/enterprise.ts`):**
  - Multi-location rollup & stock lookup: `GET /v1/enterprise/rollup`, `GET /v1/enterprise/source-stock`
  - Inter-shop transfers: `GET /v1/enterprise/transfers`, `POST /v1/enterprise/transfers`, `POST /v1/enterprise/transfers/:id/approve`, `POST /v1/enterprise/transfers/:id/ship`, `POST /v1/enterprise/transfers/:id/receive`, `POST /v1/enterprise/transfers/:id/cancel`

---

## 24. Real-Shop Go-Live Hardening & Production Readiness Suite (`v0.24.0`)

OpenMechanic V1.24 (`v0.24.0`) adds **`/counter/go-live`** (`Shop Office -> Go-Live Readiness`, cross-linked from `/counter/settings` and `/counter/onboarding`) to validate real-shop cutover readiness across desktop, tablet, foldable mobile, and Android wrapper environments:

- **Go-Live Scorecard, Backup Drill, CSV Dry-Run & Print Calibration (`1440px` / `720px` / `344px`):**
  1. **Live Readiness Scorecard:** Checks PostgreSQL 17 migration head (`0024_golive_backup_and_diagnostics.sql`), `FORCE ROW LEVEL SECURITY` coverage (`6/6` core multi-tenant tables), atomic media/backup storage writability, shop registration/contact compliance, default tax/labor/parts matrices & canned jobs, backup drill recency, and thermal print headers, with deep-link Fix shortcuts (`Configure BYO Keys`).
  2. **AES-256-GCM Backup & Restore Verification Drill:** Runs a strictly in-memory, read-only encryption/SHA-256/decryption round-trip across tenant operational rows (never modifying live tables and excluding password hashes/secrets) plus an interactive tamper-detection simulation.
  3. **Zero-Write CSV Migration Dry-Run Validator:** Validates Tekmetric, Shopmonkey, Mitchell 1, Shop-Ware, AutoLeap, or generic CSV files for Customers, Vehicles (ISO 3779 VIN check digit), and Parts (`INTRA_CSV` vs `EXISTING_DB` duplicate detection) with zero database writes.
  4. **Hardware Print Calibration Bench & Masked Integrations Pre-Flight:** Renders `80mm Thermal Receipt`, `2"x2" Oil Sticker`, and `Key Tag Label` alignment calibration sheets (`0mm` margin, `40mm` center axis, `72mm` printable width, `80mm` roll edge) alongside zero-secret integration cards for **Twilio SMS**, **Stripe Payments & Terminal**, **QuickBooks Online**, **Plate-to-VIN Lookup**, and **SMTP Email**.
- **Daylight, Under-Lift & Foldable Mobile Parity (`Z69`):** Long schema migration badges (`Head: 0024_golive_backup_and_diagnostics.sql`), status chips, and readiness cards wrap cleanly down to `344px` foldable screens (`0px` horizontal overflow) and pass `@axe-core/playwright` contrast checks (`0` violations) across both **Daylight (`Light`)** and **Under-Lift (`Dark`)** palettes.
- **Database Isolation, Migration Grants & Zero-Secret / Zero-Write Contracts (`0024_golive_backup_and_diagnostics.sql`):** Enforces `ENABLE + FORCE ROW LEVEL SECURITY`, `om_portal` (`42501`) isolation, and explicit least-privilege `SELECT` grant on `public._schema_migrations` (`om_app` read-only head check without exposing mutation privileges). Backup verification drills exclude `password_hash`, encrypted secret blobs, and OAuth/webhook tokens; integration pre-flight cards serialize masked prefixes only (never raw keys or tokens); and CSV dry-runs execute strictly read-only against tenant-scoped lookups.
- **REST API Endpoints (`apps/api/src/routes/golive.ts`) & Native Android `1.24.0`:**
  - Endpoints: `GET /v1/golive/readiness`, `POST /v1/golive/backup-drill`, `POST /v1/golive/import-dry-run`, `GET /v1/golive/print-calibration/:format`
  - Android parity: Bumps `apps/android/app/build.gradle.kts` to `versionName = "1.24.0"` (`versionCode = 12400`) alongside the `/tmp/openmechanic-v0.24.0` Android APK build output.

---

## 25. Plain-English UX Hardening, Tech Shift Clock & HD Safety Gates (`v0.25.0`)

OpenMechanic V1.25 (`v0.25.0` / `Z70`) polishes every advisor, technician, customer, and fleet workflow for everyday usability across desktop, tablet, foldable phones (`344px`–`390px`), and the native Android wrapper:

- **`Simple` 9-Link Counter Navigation & `TECH` Guard:** Counter `Simple` mode highlights the 9 everyday links (`Cars in Shop`, `Appointments`, `Customers & Fleet`, `Parts & Cores`, `SMS Inbox`, `Payroll`, `Money & Reports`, `Multi-Location`, `Shop Settings`) while tucking secondary utilities inside **More Shop Tools**, and enforces strict `TECH` role route guards so technicians stay scoped to `/bay` workbench & bay tools.
- **Technician Shift Clock-In & Meal/Rest Break Engine (`0025_v125_ux_hardening.sql`):** Technicians clock into shifts, toggle **Rest Break** / **Meal Break**, and clock out directly from `/bay` (`344px` foldable and desktop/tablet) via `POST /v1/tech/shift/clock-in`, `POST /v1/tech/shift/clock-out`, `POST /v1/tech/shift/break-start`, and `POST /v1/tech/shift/break-end`, backed by `uq_tech_time_entries_single_active_shift` (preventing concurrent active shift duplicates) and honest `Clocked hrs incomplete` badges on `/counter/reports`.
- **Repair Info HD Torque Safety Gate (`/counter/repair-info` & `/bay`):** Procedures display a prominent **Generic Shop Reference — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening** safety gate banner and electrical isolation warnings above procedural checklists.
- **Plain-English Portals, Estimate Previews & Kiosk Photo Security (`kiosk_walkaround_photos`):**
  - Counter `Review & Send Estimate` previews show explicit Parts/Labor/Tax/Grand Total currency lines and exact SMS text before sending; **Money & Shop Reports** surfaces **Who Owes Me Money (Unpaid Invoices / A/R)** with overdue sorting.
  - Customer Approval (`/approve/:token`), After-Hours Kiosk (`/kiosk/[slug]`), and Fleet PO (`/fleet/[token]`) portals render crisp `390px` mobile cards with inline validation (`>= 44x44px` touch targets, `>= 16px` mobile inputs, `0` `< 12px` operational text, and `0` `@axe-core/playwright` violations across 13 Light/Dark routes).
  - Public walkaround photo uploads (`POST /v1/public/kiosk/:slug/photos` & `GET /v1/public/kiosk/:slug/photos/:photoId`) enforce a `2 MB` cap, magic-byte PNG/JPEG/WEBP verification (blocking SVG/HTML), `X-Content-Type-Options: nosniff`, `kiosk_walkaround_photos` `ENABLE + FORCE ROW LEVEL SECURITY` (`22P02`-safe, `om_portal` isolation, `idx_kiosk_walkaround_photos_shop_created` `0.044 ms`), and rate limits.
- **Native Android App Parity (`1.25.0` / `versionCode 12500`):** Bumps `apps/android/app/build.gradle.kts` to `versionName = "1.25.0"` (`versionCode = 12500`) alongside the `/tmp/openmechanic-v0.25.0` Android APK build pipeline (`53` Vitest files / `292` tests, `26` E2E specs / `68` tests, `46` RLS/EXPLAIN checks).

---

## 26. Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon-Fri ADP & PTO Workbench (`v0.26.0`)

OpenMechanic V1.26 (`v0.26.0` / `Z71`) delivers a complete **Bookkeeper Daily Closeout, CA CDTFA-401-A Monthly Sales Tax, and Weekly Mon–Fri Payroll / CA SB 616 PTO Suite** across desktop (`1440px`), tablet (`720px`), mobile (`390px` / `344px`), and the native Android wrapper:

- **Daily Closeout & Bank Deposit Audit (`/counter/closeout`):** Reconciles settled **Credit Card batches**, **Checks**, and **Cash** against invoiced Repair Orders in `America/Los_Angeles` while explicitly excluding On-Account / Fleet A/R (`EXCLUDED`). Supports multi-day catch-up navigation, per-RO Visual Audit (`Verify OK` / `Flag for Owner` discrepancy resolution), Close Day batch lock (`POST /v1/closeout/:date/close`), a 5-column printable **QuickBooks Desktop `Make Deposits` Worksheet** (`Received From / RO #`, `From Account`, `Memo`, `Chk No. / Method`, `Amount`), flat batch CSV (`GET /v1/closeout/:date/deposit.csv`), and zero-sum QuickBooks Desktop `.iif` `DEPOSIT` exports (`TRNS + sum(SPL) === 0n` in `MM/DD/YYYY`, `GET /v1/closeout/:date/deposit.iif`).
- **CA CDTFA-401-A Monthly Sales Tax & 1-Row-per-RO CSV (`/counter/reports`):** Aggregates monthly (`GET /v1/reports/sales-tax?month=YYYY-MM`) into exact **CDTFA-401-A Lines 1–19**, separating **Parts (Taxable)**, **Combined Non-Taxable Labor (Repair + Diagnostic combined per 18 CCR 1546)**, **Shop Supplies**, **Hazmat / Environmental Fees**, **Sublet (Taxable vs. Non-Taxable)**, **Sales to Resellers** (with Resale Certificate `#` audit table), and **Discounts** without spurious Core/Tire/Fleet columns, alongside a 1-page printable CDTFA Summary and 1-row-per-RO CSV download.
- **Weekly Mon–Fri Digital Timecard Grid -> Following Friday Payday (`/counter/payroll`):** Advisors and bookkeepers review/fix punches (`GET /v1/payroll/timecard-grid`, `PATCH /v1/tech/time-entries/:entryId`) across Mon–Fri workweeks flowing into the following Friday payday, approve/deny technician PTO requests (`GET/POST /v1/payroll/pto/requests`, `POST /v1/payroll/pto/requests/:id/decision`), export **ADP RUN CSV with `SICK`/`VAC`** (`GET /v1/payroll/periods/:id/adp.csv`), and download balanced **QuickBooks Desktop Payroll Journal `.iif`** entries (`GET /v1/payroll/periods/:id/qbd-journal`).
- **CA SB 616 Jan-1 `40h` Front-Loaded Sick Reset, Vacation Milestones & Bay `Time Off` (`/bay`):** Runs Jan-1 `40h` (`2,400` mins) front-loaded CA Paid Sick Leave resets with zero rollover (`POST /v1/payroll/pto/run-jan1-sick-reset`) and hire-date milestone Vacation accrual with carryover (`POST /v1/payroll/pto/accrue-vacation`), while technicians check balances and submit requests (`GET /v1/tech/pto`, `POST /v1/tech/pto`) from a `>= 48px` tap-target `/bay` **Time Off** modal (`390×844` & `344×740`).
- **PG17 `FORCE RLS` Security (`0026_bookkeeper_closeout_tax_and_pto.sql`) & Native Android `1.26.0`:** Adds 6 tenant-scoped tables (`shop_closeout_settings`, `daily_closeout_batches`, `ro_bookkeeper_audits`, `employee_pto_profiles`, `pto_requests`, append-only `pto_ledger_entries`) with `ENABLE + FORCE ROW LEVEL SECURITY`, `om_portal` isolation, `10` indexed queries verified at `0` `Seq Scan`, and bumps `apps/android/app/build.gradle.kts` to `versionName = "1.26.0"` (`versionCode = 12600`) (`56` Vitest files / `305` tests, `27` E2E specs / `71` tests, `48` RLS/EXPLAIN checks).

---

## 27. Team, Employee Profiles, Staff Login & Granular Permissions (`v0.27.0`)

OpenMechanic V1.27 (`v0.27.0` / `Z72`) adds `$0 / Seat` unlimited shop team management, granular per-member capability overrides, one-time employee invite links, forced temporary-password rotation, and shop-floor Bay Quick PIN login across desktop, tablet, foldable mobile (`390px`/`344px`), and the native Android wrapper:

- **Team & Access Management (`Shop Settings -> Team & Access`):** View all shop staff, active logins, pending setup/resets, and Bay PIN enrollment status in a searchable/filterable roster. Owners/managers create employees (`+ Add Employee`) with either a **72-hour single-use invite link** (`/invite/[token]`, SHA-256 hashed in `staff_invite_tokens`, returning `410` on replay) or a **temporary password** enforcing `403 PASSWORD_CHANGE_REQUIRED` until rotated. Deactivation (`POST /v1/team/members/:userId/deactivate`) immediately increments `token_version` so active sessions reject with `401 SESSION_REVOKED`, while strict anti-privilege-escalation and last-owner safeguards block non-owner tampering with `OWNER` accounts.
- **16 Granular Capabilities across 4 Categories (`COUNTER`, `PARTS`, `ACCOUNTING`, `ADMIN`):** Overrides layer cleanly on top of each role's baseline defaults (`computeEffectivePermissions`), letting owners revoke or grant specific capabilities (e.g., `ro.discounts_apply`) with immediate server-side `403 MISSING_PERMISSION` enforcement and 1-click **Reset to Role Defaults**.
- **Shop-Floor Quick Bay PIN (`4–6 Digits`) & Lockout Protection (`/` & `/bay`):** Large `>= 48px` touch keypads on the staff sign-in page (`Quick Bay PIN`) and `/bay` (`390px` mobile) authenticate `scrypt`-hashed 4–6 digit PINs via timing-safe comparison (`POST /v1/auth/pin-login`), enforce a 5-attempt / 15-minute `429 PIN_LOCKED` lockout resettable by owners/managers, and require the user's current account password before changing or clearing a PIN while signed into a `PIN` session (`POST /v1/auth/set-pin`).
- **PG17 `FORCE RLS` & `SECURITY DEFINER` Guarantees (`0027_team_access_and_permissions.sql`):** Enforces `ENABLE + FORCE ROW LEVEL SECURITY` on `staff_invite_tokens` (explicitly revoking `PUBLIC` and `om_portal`) alongside 11 `SECURITY DEFINER` auth/membership helpers pinning `search_path = pg_catalog, public` (`om_portal` `42501` revoked) with `0` `Seq Scan`s (`0.003–0.013 ms`).
- **REST API Endpoints & Native Android `1.27.0` (`versionCode 12700`):**
  - Team management (`apps/api/src/routes/team.ts`): `GET /v1/team/members`, `POST /v1/team/members`, `PATCH /v1/team/members/:userId`, `POST /v1/team/members/:userId/reset-password`, `POST /v1/team/members/:userId/deactivate`, `POST /v1/team/members/:userId/reactivate`
  - Auth, PIN & Invites (`apps/api/src/routes/auth.ts`): `POST /v1/auth/login`, `POST /v1/auth/pin-login`, `POST /v1/auth/change-password`, `POST /v1/auth/set-pin`, `GET /v1/public/invites/:token`, `POST /v1/public/invites/:token/accept`
  - Android parity: Bumps `apps/android/app/build.gradle.kts` to `versionName = "1.27.0"` (`versionCode = 12700`), verified with `./gradlew :app:testDebugUnitTest`, `:app:lintVitalRelease`, and signed release APK (`OpenMechanic-v0.27.0-android.apk`).

---

## 28. Zero-Config Mobile Access, Permanent HTTPS & iOS Standalone PWA (`v0.28.0`)

OpenMechanic V1.28 (`v0.28.0` / `Z73`) eliminates manual IP entry and LAN breakage across iPhone/iPad Safari, Android Chrome PWA, and the native Android wrapper (`apps/android/`):

- **Zero-External-Call Offline QR Codes (`QrCodeSvg`) & Settings Mobile Access (`MobileAccessSettingsCard`):** Both the **Install on iPhone or Android** modal on `/` and **Shop Settings -> Mobile Access** (`/counter/settings`) generate offline SVG QR matrices purely in-browser (`apps/web/src/lib/qr-svg.ts`, zero third-party QR image fetches) for **Staff & Phone Login** (`/`), **Shop Bay Tablet / Phone** (`/bay`), and **Customer Online Booking** (`/book/<slug>`), with instant origin switching between the active origin (`https://shop.example.com` when behind TLS) and LAN fallback plus 1-click Copy Link buttons (`GET /v1/shop/network-info`).
- **iOS Safari Home-Screen Standalone PWA Readiness:** Detects non-standalone iOS Safari sessions (`IosInstallHint`) to show a dismissible `390px`-friendly **Add OpenMechanic to Your iPhone / iPad Home Screen** banner (`Share -> Add to Home Screen`), pairs with `viewportFit: 'cover'` and `safe-pt` / `safe-pb` notch-safe headers (`AppTopBar`), persists dismissal in `localStorage`, and unlocks camera VIN/DVI capture when served over HTTPS (`https://shop.example.com`).
- **Reverse-Proxy-Aware `Secure` Cookie & Origin Resolution (`apps/api/src/auth.ts`):** Inspects `x-forwarded-proto` and `cf-visitor` request headers alongside `Origin`/`Host` so session cookies automatically include `Secure; HttpOnly; SameSite=Lax` when terminated behind a reverse proxy or TLS tunnel (`https://shop.example.com`) while still allowing local plain HTTP (`http://localhost:3100`) logins to persist cleanly on the same backend.
- **Android Zero-Config Auto-Launch & Stale URL Migration (`1.28.0` / `versionCode 12800`):** `DeviceSetupState` (`apps/android/`) checks `BuildConfig.DEFAULT_SERVER_URL`: when compiled with a configured shop origin (e.g., `https://shop.example.com`), the app skips the 3-step setup wizard on first launch and automatically migrates stale cached origins whenever `KEY_LAST_BUILD_DEFAULT_URL` advances across APK upgrades, while keeping the setup wizard active for generic loopback builds (`http://127.0.0.1:3000`). Verified across `28/28` Android JUnit tests (`DeviceSetupStateTest` 13, `Elm327ProtocolTest` 10, `ServerUrlValidatorTest` 5), `60` Vitest files / `326` tests, and `29` Playwright E2E specs / `77` tests (`0` `@axe-core/playwright` violations, `0px` horizontal overflow across `1440/720/390/344px`).

---

## 29. Multi-Persona UX Audit, Concise Front & Meta Back-Office (`v0.29.0`)

OpenMechanic V1.29 (`v0.29.0` / `Z74`) implements the findings of our 4-persona usability and visual audit (`docs/research/26-multi-persona-ux-visual-audit.md`) across Shop Owners, Service Advisors & Bay Technicians, Customers/Drivers, and Bookkeepers:

- **Concise Front (`/` Role-Aware Launchpad, Zero-401 Guard & Mobile Fold):**
  - Replaced dead-end unauthenticated `/counter*` links with a zero-401 logged-out gate (`counter-auth-required`) and plain-English role overview cards (`Service Counter & Advisors`, `Bay Technicians & Inspections`, `Owner & Bookkeeper Office`) while keeping `/?mode=driver` isolated for customers.
  - Signed-in staff see a tailored **Role-Aware Quick Launch** grid (`OWNER`, `BOOKKEEPER`, `SERVICE_ADVISOR`, `TECH`) including a 1-click **Sales Tax & Payments** deep-link (`/counter/reports?section=sales-tax`).
  - Repositioned `IosInstallHint` cleanly below the Sign-In card on `390×844` iPhone Safari (`y < 320` for `login-mode-toggle`), verified across both Playwright and live iPhone 17 Simulator Safari (`Z74-ios-simulator-v129.png`).
- **Customer & Shop Bay Ergonomics (`/invite/[token]` & `/bay`):**
  - `PortalHeaderBar` renders clean external onboarding framing (`Staff Account Setup`) on `/invite/[token]` without leaking internal staff navigation.
  - `/bay` wraps all 6 touch toolbar actions cleanly with `>= 44px` tap height across `344×740` foldables, `390×844` phones, and `720×1024` tablets (`0` clipping, `0px` horizontal overflow, and zero `PWA`/`mutex` technical jargon).
- **Meta Back-Office Clarity (`CounterShell`, `BackOfficeNavStrip`, `/counter/closeout`, `/counter/reports`, `/counter/payroll`, `/counter/settings`):**
  - Organizes `CounterShell` Simple mode into **FRONT DESK** and **BOOKS & OFFICE** (`<= 10` top links above `1280×800` fold + responsive `counter-topbar-role-badge`), paired with a persistent 5-link **`BackOfficeNavStrip`** (`Daily Closeout`, `Monthly Sales Tax`, `Weekly Payroll`, `Money & Profit`, `Team & Settings`).
  - Upgrades `/counter/closeout` with a 3-step closeout guide, an expandable inline **Order Inspector** (`parts`/`cost`/`labor`/`sublet`/`tenders`), humanized tender/timezone labels (`ACH / Bank Transfer`, `Extended Warranty`, `Pacific Time`), and `/counter/payroll` export clarity (`ADP RUN + PTO (.csv)` vs `Full Payroll Spreadsheet (.csv)` and `Shop Time`), alongside `(415)` phone formatting and a full plain-English copy scrub (`30/30` Playwright E2E specs = `80/80` tests, `60/60` Vitest files = `326/326` tests, `9/9` typecheck + build).

---

## 30. Shop-Discretion Dispatch & Private Team Profiles (`v0.30.0`)

OpenMechanic V1.30 (`v0.30.0` / `Z75`) enforces a strict full-stack privacy boundary across customer portals, public directories, and shop scheduling so individual mechanic names, bios, ratings, user UUIDs, and shift/PTO schedules are never exposed publicly while preserving internal team skill tracking and bay dispatch:

- **Contracts & Anonymous Rollup (`packages/contracts/src/drivers.ts`):** Adds anonymous `shop_certifications`, `shop_specialties`, and `tech_assignment_policy: 'SHOP_DISCRETION'` onto `PublicShopDirectoryItemDTOSchema` and `PublicShopDetailDTOSchema.shop` while keeping `mechanics: []` and `available_tech_user_ids: []` empty across public directory, storefront, and slot responses (`packages/contracts/src/enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, and `packages/db/src/seed.ts` unchanged).
- **Backend Privacy Enforcement (`drivers.ts`, `booking.ts`, `portal.ts`, `settings.ts`):**
  - `apps/api/src/routes/drivers.ts`: Aggregates active team ASE certifications and specialties anonymously into `shop_certifications` and `shop_specialties`, computes open appointment capacity from business hours, holidays, bays, and shop bookings without leaking staff schedules or PTO (`available_tech_user_ids: []`, `mechanics: []`, `mechanic_count: 0`), and strips `tech_user_id: null` / `tech_display_name: null` from public reviews.
  - `apps/api/src/routes/booking.ts`: Fails closed with **`422 TECH_ASSIGNMENT_SHOP_ONLY`** before any DB/schedule lookup whenever `preferred_tech_user_id` is non-null, and always persists `preferred_tech_user_id = null` and `tech_user_id = null` on public booking submissions.
  - `apps/api/src/routes/portal.ts`: Scrubs technician identity fields from customer review eligibility/submission payloads so `/approve/:token` omits `"Serviced by ..."`.
  - `apps/api/src/routes/settings.ts`: `PATCH /v1/shop/mechanics/:userId` stores internal skills, certifications, specialties, and notes while forcing `is_public = false` and `accepting_requests = false` server-side.
- **Public Driver Storefront, Counter Settings & Dispatch (`(drivers)/*`, `/counter/settings`, `/counter/schedule`):**
  - Public driver pages (`/?mode=driver`, `/drivers`, `/drivers/[slug]`) replace technician selection cards with **Shop Certifications & Specialties** (`driver-shop-credentials`) and a Shop-Discretion Dispatch notice across desktop (`1440px`), tablet (`720px`), `390px`/`344px` mobile (`Daylight` & `Under-Lift`), and live iPhone 17 Simulator Safari (`Z75-ios-simulator-v130.png`).
  - **Shop Settings -> `Reviews & Team Skills`** (`settings-tab-integrations`) renders **Verified Customer Reviews** (`settings-customer-reviews`) above **Internal Technician Skills & Certifications (Private)** (`settings-mechanic-profiles`) with zero public-publish or slot-request checkboxes; `/counter/schedule` displays shop-discretion booking requests without `Tech Req:` badges while keeping technician assignment strictly internal.
  - Verified across `stage32-v130.spec.ts` (`31/31` Playwright E2E specs = `82/82` tests, `0` Axe violations, `0px` horizontal overflow across `1440/720/390/344px`) and `11/11` workspace test tasks (`29` API files / `111` tests incl. `v130.test.ts`, `4` RLS files / `51` tests).

---

## 31. Paper Time Card Photo Scanner & Digital Excel Timecard (`v0.31.0`)

OpenMechanic V1.31 (`v0.31.0` / `Z76`) converts snapped photos of paper dot-matrix punch cards into verified digital timesheets, formatted Excel workbooks, and committed weekly payroll punches with zero external npm dependencies:

- **Deterministic Integer-Minute Math (`packages/finance/src/timecard-calc.ts`) & Contracts (`packages/contracts/src/payroll.ts`):** Computes exact integer-minute net hours, lunch deductions, punch rounding (`none`, `5m`, `6m`, `15m`), overtime rules (`ca_daily_8h` with `>12h` double-time vs `standard_weekly_40h`), and CA Labor Code § 512 meal-break warnings (`> 5h` shift missing a `>= 30m` meal break) shared between API validation and the live browser workbench (`packages/finance/package.json` subpath export, `enums.ts`/`schema.ts`/`migrations/**`/`seed.ts`/`pnpm-lock.yaml` unchanged).
- **3-Tier Hybrid OCR Pipeline (`apps/api/src/lib/timecard-ocr.ts`):** Enforces strict magic-byte image validation (`400 INVALID_IMAGE` for non-PNG/JPEG/WEBP payloads), routes optionally to **Tier 1 Gemini Vision** (`GEMINI_API_KEY` via native `fetch` with header-only `x-goog-api-key`), falls back locally to **Tier 2 macOS Apple Vision** (`execFile('/usr/bin/swift', ...)` with `finally` temp-file cleanup) or **Tesseract** (`parseDotMatrixOcrLines` normalizing stamp artifacts like `PH`/`AM` noise), and degrades gracefully to **Tier 3 Manual** entry when no OCR backend is available.
- **Zero-Dependency OOXML `.xlsx` & Formula-Safe `.csv` (`apps/api/src/lib/timecard-xlsx.ts`):** Streams real OOXML `.xlsx` ZIP workbooks (`PK\x03\x04` using Node 22 `zlib.crc32`) containing styled headers, Excel formulas (`<f>`) paired with cached numeric `<v>` values, `t="inlineStr"` cells, and formula-injection-sanitized RFC-4180 `.csv` downloads.
- **Endpoints, Segment Storage & RBAC (`apps/api/src/routes/payroll.ts`):**
  - `POST /v1/payroll/timecard-scanner/scan`, `POST /v1/payroll/timecard-scanner/export`, `POST /v1/payroll/timecard-scanner/commit`
  - Commits each scanned workday as two `SHIFT_CLOCK` segments (`AM In -> Lunch Out`, `Lunch In -> PM Out`) plus `MEAL_BREAK` (`Lunch Out -> Lunch In`) so `GET /v1/payroll/timecard-grid` and payroll periods compute exact net worked and break totals with zero lunch double-counting, enforcing `409 PAYROLL_ENTRY_LOCKED` before any `replace_existing` write (preserving `JOB_WORK` entries) and permitting `OWNER | MANAGER | BOOKKEEPER` while returning `403` to `TECH` and `SERVICE_ADVISOR` (`BOOKKEEPER` keeps `403` on period finalize/lock).
- **Responsive Workbench (`TimecardScannerModal.tsx` & `tests/e2e/stage33-v131.spec.ts`):** Desktop (`1440px`) and tablet (`720px`) display side-by-side zoom/rotate card inspection and a 9-column editable sheet in both **Daylight (`Light`)** and **Under-Lift (`Dark`)** palettes; `390px`/`344px` phones and live iPhone 17 Simulator Safari (`Z76-07-ios-simulator.png`) render stacked day cards with `>= 44px` controls, `0` `@axe-core/playwright` violations, and `0px` horizontal overflow (`32/32` Playwright E2E specs = `83/83` tests, `11/11` workspace test tasks incl. `30` API files / `116` tests & `4` RLS files / `51` tests).
