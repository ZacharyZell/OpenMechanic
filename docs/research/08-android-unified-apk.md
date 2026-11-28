# OpenMechanic V1.11 Research: Unified Login Mode Toggle & Foldable-Ready Native Android APK

**Owner:** `android-researcher`  
**Target Artifact:** `docs/research/08-android-unified-apk.md`  
**Audience:** `@android-architect`, `@critic-gate`, `@coordinator`, and V1.11 Engineering Swarm  
**Scope:** Codebase audit, local Android toolchain verification, UX/security architecture, and build/distribution best practices for OpenMechanic V1.11 across four pillars:
1. **Unified All-in-One Login Mode Toggle (`Shop Staff` $\leftrightarrow$ `Customer / Driver`):** Preserving `Shop Staff` default on `/` so all existing staff & setup E2E suites (`stage3`–`stage12`) pass untouched, strictly isolating consumer capabilities (`Find Mechanics`, `Free Virtual Diagnosis`, `Book Service`, `Approval Code`) from staff login (`TECH` $\to$ `/bay`, `SERVICE_ADVISOR`/`MANAGER`/`OWNER`/`PARTS_MANAGER`/`BOOKKEEPER` $\to$ `/counter`), and providing clean bidirectional switching (`DriverAppShell` `/?mode=staff`).
2. **Android 15 (`API 35`) Foldable Continuity & Edge-to-Edge UX:** `android:resizeableActivity="true"`, `configChanges` preventing `WebView` reload across Samsung Galaxy Z Fold cover (`344dp`) $\leftrightarrow$ unfolded (`720dp+`) transitions, `WindowInsetsCompat` (`systemBars | displayCutout | ime`) edge-to-edge layout safety, and `#1D4ED8` adaptive launcher icons sourced from `apps/web/public/icons/icon-512.png`.
3. **WebView Security, Camera/File Chooser & Play Compliance:** Pure Kotlin `ServerUrlValidator` same-origin enforcement with OS `Intent.ACTION_VIEW` isolation for external links (`Stripe`, `ALLDATA`, `ProDemand`, `tel:`, `sms:`, `mailto:`), `WebChromeClient.onPermissionRequest` (`getUserMedia` VIN scanner) + `FileProvider` `onShowFileChooser` (DVI camera/gallery upload) with runtime `CAMERA` permission, and `network_security_config.xml` supporting shop LAN HTTP.
4. **Reproducible Signing, Monorepo Isolation & Private Distribution:** Persistent external keystore (`$HOME/.openmechanic/android-release.keystore`), `.gitignore` protections, strict absence of `package.json` inside `apps/android/` so `pnpm`/Turbo stay `9/9` clean, `apksigner` + `aapt2` verification, and private `gdrive` upload (zero `--type anyone` sharing).

---

## Executive Summary & Baseline Audit

### Verified OpenMechanic Codebase Findings
1. **Root Entry Page (`apps/web/src/app/page.tsx:1–725`):**
   - Renders `AppTopBar` (`activeSurface="home"`), hero section with conditional `Set Up Your Shop` (`data-testid="setup-shop-cta"`, lines 187–197) when `!isInitialized` or `Book Service Online` (`data-testid="book-service-online-cta"`, lines 199–212) when `publicSlug` exists, a `First-Run Setup Required` banner (`data-testid="setup-wizard-banner"`, lines 217–246), the left-column `Sign In to Shop` / `Active Shop Session` card (lines 250–461), and right-column surface launch cards including `Customer Companion App (/drivers)` (`data-testid="driver-app-card"`, `data-testid="driver-app-cta"`, lines 631–672).
   - **Critical E2E Invariants Verified Across `tests/e2e/`:**
     - `stage3-v11.spec.ts` through `stage12-v110.spec.ts` navigate to `/` and immediately click `demo-advisor-login`, `demo-tech-login`, or `demo-owner-login`.
     - `stage6-v14.spec.ts:318` navigates to `/` and waits for `book-service-online-cta` to be visible.
     - `stage10-v18.spec.ts:290–308` navigates to `/` on an uninitialized DB, asserts `setup-wizard-banner` and `setup-shop-cta` are visible, asserts `demo-*-login` count is `0` and body text does not contain `"genuine"`, then clicks `setup-shop-cta`.
     - `stage11-v19.spec.ts:308–311` navigates to `/` and **immediately waits for `driver-app-cta` to be visible and clicks it** to navigate to `/drivers`.
   - **Current Role-Redirect Gap (`apps/web/src/app/page.tsx:343–346`):**
     - The email/password `<form onSubmit>` calls `handleSignIn(email, password, '/counter')` unconditionally. If a technician (`role_code === 'TECH'` per `packages/contracts/src/enums.ts:21–28`) signs in via the email/password form rather than the 1-click demo button, they are incorrectly routed to `/counter` instead of `/bay`.
2. **Driver Companion Shell (`apps/web/src/components/ui/DriverAppShell.tsx:1–328`):**
   - Renders three staff-portal return links pointing to `href="/"`: desktop top bar `"Shop Staff Sign-In"` (lines 182–187), consumer footer `"Shop Staff Portal →"` (lines 263–268), and mobile bottom nav `"Shop Login"` (lines 303–309).
   - Switching these to `href="/?mode=staff"` guarantees explicit return to `Shop Staff` mode regardless of prior URL state.
3. **Health Endpoint & Web/API Proxy (`apps/web/next.config.ts`, `apps/api/src/server.ts:192`):**
   - `apps/web/next.config.*` proxies `/api/v1/:path*` $\to$ `${API_INTERNAL_URL}/v1/:path*`, and `apps/api/src/server.ts:192` exposes `GET /v1/health` (also tested at `/api/v1/health` in `apps/api/tests/api.test.ts:188,1177`). Probing `<serverUrl>/api/v1/health` from Android validates both the Next.js front door and API connectivity.
4. **Web Camera, File Upload & External URI Surfaces:**
   - **Live VIN Barcode Scanner (`apps/web/src/components/ui/VinBarcodeScannerModal.tsx:95–145`):** Uses `navigator.mediaDevices.getUserMedia(...)` + `BarcodeDetector`. In Android `WebView`, this requires `WebChromeClient.onPermissionRequest` granting `PermissionRequest.RESOURCE_VIDEO_CAPTURE` after runtime `CAMERA` permission—`onShowFileChooser` alone is insufficient.
   - **DVI Photo/Video & Logo Upload (`apps/web/src/components/bay/DviBuilder.tsx:958–969`, `apps/web/src/app/(counter)/counter/settings/page.tsx:1008`):** Uses `<input type="file" accept="image/*" capture="environment">` and `accept="image/*,video/*"`, requiring `WebChromeClient.onShowFileChooser` + `FileProvider` URI output.
   - **External Destinations:**
     - `tel:` (`apps/web/src/app/(drivers)/drivers/page.tsx:347`, `[slug]/page.tsx:315`, `CustomerPortalClient.tsx:450,470`)
     - `sms:` (`apps/web/src/lib/platform.ts:78–91`, `counter/schedule/page.tsx:1072`)
     - External `https://` (`https://my.alldata.com/...`, `https://www2.prodemand.com/...` in `BayWorkbench.tsx:115–121` & `ro-types.ts:407–411`, Stripe Checkout `checkout_url` in `api-client.ts:702`, and `window.open(url, '_blank', 'noopener,noreferrer')` in `CounterShell.tsx:261`, `reports/page.tsx:287,308`).
5. **Monorepo & `.gitignore` Baseline:**
   - `pnpm-workspace.yaml` defines `packages/*`, `tests/*`, `apps/*`. Currently `pnpm -r list --depth -1` reports **9 workspace packages** (`@openmechanic/contracts`, `@openmechanic/adapters`, `@openmechanic/finance`, `@openmechanic/web`, `@openmechanic/db`, `@openmechanic/api`, `@openmechanic/worker`, `@openmechanic/e2e`, `@openmechanic/rls-tests`).
   - `.gitignore` currently covers `build/` and `dist/`, **not** `*.apk`, `*.aab`, `*.keystore`, `*.jks`, `.gradle/`, `local.properties`, or `apps/android/.idea/`.
   - `apps/web/public/icons/icon-512.png` exists (`512x512`, 8-bit RGBA PNG, `5,608` bytes), alongside `icon.svg` (`#1D4ED8` rounded background + white wrench silhouette).

### Local Android Toolchain Verification (Verified on Host)
| Component | Verified Local Path / Version | Status |
| :--- | :--- | :--- |
| **Android SDK Root** | `$HOME/Library/Android/sdk` | Present |
| **Platform SDKs** | `platforms/android-35` (`android-36`, `android-37.0` also present) | Ready (`API 35`) |
| **Build Tools (`apksigner`, `aapt2`)** | `$HOME/Library/Android/sdk/build-tools/35.0.0/{apksigner,aapt2}` | Ready (`35.0.0`) |
| **ADB & Emulator** | `platform-tools/adb`, AVD `Medium_Phone_API_37.0` | Ready |
| **JDK 21** | `/Users/zacharyzell/Library/Java/JavaVirtualMachines/jdk-21.0.13+9/Contents/Home` (`21.0.13`) + `keytool` | Ready |
| **Gradle 8.13** | `$HOME/.gradle/wrapper/dists/gradle-8.13-bin/5xuhj0ry160q40clulazy9h7d/gradle-8.13` | Cached locally |
| **Cached Gradle Plugins / Libs** | `com.android.tools.build:gradle:8.9.1`, `kotlin-gradle-plugin:2.1.20`, `androidx.core:core-ktx:1.15.0`/`1.16.0`, `androidx.appcompat:appcompat:1.7.0`/`1.7.1`, `androidx.activity:activity-ktx`, `junit` | Cached locally (`androidx.webkit` & `material` are NOT cached; prefer `AppCompatActivity` + platform `android.webkit.WebView` + `WindowInsetsCompat`) |
| **Keystore Dir** | `$HOME/.openmechanic/` | Does not exist yet (script will create `0700` dir & keystore) |
| **Google Drive CLI** | `gdrive` CLI present; `zacharyzell55@gmail.com` connected in Antigravity `gdrive` plugin | Ready for private upload |

---

## Pillar 1: Unified All-in-One Login Mode Toggle (`Shop Staff` $\leftrightarrow$ `Customer / Driver`)

### 1.1 Default Behavior & Zero-Regression Contract
To keep `stage3`–`stage12` 100% green without editing any existing test:
- **Default state on `/`:** When `?mode` is absent or `?mode=staff` (or any unrecognized value), `/` renders in **`Shop Staff`** mode.
- **Preserved `data-testid`s in `Shop Staff` mode:**
  - `setup-shop-cta` and `setup-wizard-banner` (when `!isInitialized`)
  - `book-service-online-cta` (when `isInitialized && publicSlug`)
  - `demo-advisor-login`, `demo-tech-login`, `demo-owner-login` (when `demoEnabled && !session`)
  - `driver-app-card` and `driver-app-cta` (in the right-hand surface grid so `stage11-v19.spec.ts:309–310` finds and clicks `driver-app-cta` immediately after visiting `/`).
- **Role-Aware Redirect on Staff Sign-In (`apps/web/src/app/page.tsx`):**
  - Update `handleSignIn(targetEmail, targetPassword, explicitRedirectPath?)` so that if `explicitRedirectPath` is not supplied, it derives destination from `res.activeShop.role_code`:
    ```ts
    const targetPath =
      redirectPath ??
      (res.activeShop.role_code === 'TECH' ? '/bay' : '/counter');
    router.push(targetPath);
    ```
  - This covers `'OWNER'`, `'MANAGER'`, `'SERVICE_ADVISOR'`, `'PARTS_MANAGER'`, `'BOOKKEEPER'` $\to$ `/counter`, and `'TECH'` $\to$ `/bay`.

### 1.2 Strict Isolation in `Customer / Driver` Mode (`?mode=driver`)
When the user switches the segmented mode toggle (`data-testid="login-mode-toggle"`) to `Customer / Driver` (`data-testid="login-mode-driver"`) or lands directly on `/?mode=driver`:
- **Visible Consumer Capabilities ONLY:**
  1. **Find Mechanics** (`data-testid="driver-mode-directory-btn"` $\to$ `/drivers`) — Browse verified shops, ratings, ASE profiles, and live availability.
  2. **Free Virtual Diagnosis** (`data-testid="driver-mode-diagnose-btn"` $\to$ `/drivers/diagnose`) — Symptom triage, VIN decode, CA BAR ballpark Good/Better/Best ranges, NHTSA ParkIt recall checks.
  3. **Book Service** (`data-testid="driver-mode-book-btn"` $\to$ `/book/${encodeURIComponent(publicSlug)}` when `isInitialized && publicSlug`, else `/drivers`) — Direct appointment booking.
  4. **Approval Code** (`data-testid="driver-mode-token-input"` + `data-testid="driver-mode-token-submit"`) — Lets a customer paste or type their SMS portal token/code (stripping full URL prefixes if pasted, e.g. `https://.../approve/<token>` $\to$ `<token>`) and navigate cleanly to `/approve/${encodeURIComponent(trimmedToken)}`.
- **Strictly Hidden in `Customer / Driver` Mode:**
  - Staff email/password form, `demo-advisor-login` / `demo-tech-login` / `demo-owner-login`, active shop session switcher, `First-Run Setup Required` banner, and all internal staff surface cards (`Service Counter`, `Shop Bay PWA`, `Parts & Core Ledger`, `Schedule & Comms`, `CRM & Fleet History`, `Owner Reports`, `Zero-Login Portal` preview, `driver-app-card`).
  - Keep `DEBRAND_CLEAN` and zero internal terminology (`RO`, `GP%`, `BAR revision locks`, `Net-30 A/R`) out of the `Customer / Driver` card copy.

### 1.3 Query-Param Sync & Next.js App Router SSR Safety
- **Avoiding `useSearchParams()` Suspense Build Failure:** In Next.js 15 App Router, calling `useSearchParams()` directly in a client page without a `<Suspense>` boundary fails `next build`. Either:
  1. Wrap a `<HomePageContent />` inside `<Suspense>` in `apps/web/src/app/page.tsx`, OR
  2. Sync `?mode=driver` / `?mode=staff` safely inside `useEffect` via `new URLSearchParams(window.location.search).get('mode')` and `window.history.replaceState` / `router.replace('/?mode=...', { scroll: false })`.
  Option (1) with `<Suspense fallback={null}>` (or server-safe initial `'staff'` default synced on mount) works cleanly in both SSR and client navigation while preserving `Shop Staff` as the initial SSR render!
- **Bidirectional Switching (`DriverAppShell.tsx`):**
  - Update the three links in `apps/web/src/components/ui/DriverAppShell.tsx` (`L183`, `L264`, `L304`) from `href="/"` to `href="/?mode=staff"` (and add `data-testid="driver-switch-to-staff"` to the primary header/footer/mobile staff-login links or top-bar switch control as specified in the plan).

---

## Pillar 2: Android 15 (`API 35`) Foldable Continuity & Edge-to-Edge UX

### 2.1 SDK & Gradle Compatibility Baseline
- **`compileSdk = 35`**, **`targetSdk = 35`**, **`minSdk = 26`** (Android 8.0 Oreo, covering Adaptive Icons and `WebView` modern features).
- **Toolchain Pairing:** Gradle `8.13` + Android Gradle Plugin `8.9.1` + Kotlin `2.1.20` + Java `21` (`JavaVersion.VERSION_21`, `jvmToolchain(21)`). All three (`gradle-8.13-bin`, `AGP 8.9.1`, `kotlin-gradle-plugin 2.1.20`, `JDK 21.0.13`) are already verified cached on the build host.
- **Minimal Dependency Footprint:** Use `androidx.core:core-ktx`, `androidx.appcompat:appcompat`, `androidx.activity:activity-ktx`, and standard `android.webkit.WebView` (avoiding uncached third-party/Compose dependencies that slow builds or inflate APK size).

### 2.2 Samsung Galaxy Z Fold Continuity (`344dp` Cover $\leftrightarrow$ `720dp+` Unfolded)
- **`AndroidManifest.xml` Flags:**
  - `<application android:resizeableActivity="true" ...>` and `<activity android:name=".MainActivity" android:resizeableActivity="true" android:exported="true" android:launchMode="singleTop" ...>`
  - **`android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|uiMode|density|fontScale"`**:
    - Folding or unfolding a Galaxy Z Fold triggers `screenSize`, `smallestScreenSize`, `screenLayout`, and often `density`/`orientation` changes simultaneously.
    - Including all of these in `configChanges` prevents Android from tearing down `MainActivity` and reloading the `WebView`—preserving active DVI photo queues, shop timers, scroll state, and form inputs across cover (`344dp`) and unfolded (`720dp+`) screens.
    - When `onConfigurationChanged` fires, CSS media queries (`sm:`, `lg:`, `xl:`) and `AppTopBar` / `DriverAppShell` breakpoints adapt instantaneously inside the live WebView.

### 2.3 Android 15 Edge-to-Edge, Display Cutout & IME Handling
- Under Android 15 (`targetSdk = 35`), **edge-to-edge is enforced by default**, and `android:windowSoftInputMode="adjustResize"` alone is ignored unless insets are handled via `WindowInsetsCompat`.
- **`MainActivity.onCreate` Inset Strategy:**
  - Call `enableEdgeToEdge()` (or `WindowCompat.setDecorFitsSystemWindows(window, false)`).
  - Attach `ViewCompat.setOnApplyWindowInsetsListener(rootContainer)` consuming:
    ```kotlin
    val insets = windowInsets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
            WindowInsetsCompat.Type.displayCutout() or
            WindowInsetsCompat.Type.ime()
    )
    view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
    WindowInsetsCompat.CONSUMED
    ```
  - **Why native root padding beats relying solely on CSS `env(safe-area-inset-*)` in `WebView`:** Android `WebView` does not consistently populate `env(safe-area-inset-bottom)` or `ime()` height across OEM WebView builds. Applying `systemBars() or displayCutout() or ime()` natively on the root container guarantees:
    1. Galaxy Z Fold camera cutout / hinge area never clips `AppTopBar` or `DriverAppShell` headers.
    2. Android 15 gesture navigation bar never overlaps `driver-mobile-bottom-nav` (`DriverAppShell.tsx:273–311`).
    3. Opening the soft keyboard on VIN intake, RO line items, or `driver-mode-token-input` resizes the WebView viewport smoothly instead of obscuring the input field.
- **Status/Nav Bar Contrast:** Style status bar icon appearance cleanly against `#1D4ED8` / surface colors (`WindowInsetsControllerCompat`).

### 2.4 Adaptive Launcher Icon (`#1D4ED8`)
- Source asset: `apps/web/public/icons/icon-512.png` (`512x512` RGBA PNG) and `apps/web/public/icons/icon.svg` (`#1D4ED8` rounded square + white wrench).
- Android Adaptive Icon specification (`res/mipmap-anydpi-v26/ic_launcher.xml` & `ic_launcher_round.xml`):
  - `<background android:drawable="@color/ic_launcher_background"/>` where `ic_launcher_background = #1D4ED8` (matching `apps/web/src/app/manifest.ts:14` `theme_color`).
  - `<foreground android:drawable="@mipmap/ic_launcher_foreground"/>` scaled inside the `108dp` canvas with the wrench artwork centered within the inner `66dp` (`~61%`) safe circle so Samsung One UI squircle, Pixel circle, and rounded-square masks never clip the wrench tips.
  - Provide legacy PNG mipmaps (`mdpi`–`xxxhdpi`) for `minSdk = 26` compatibility / older launchers.

---

## Pillar 3: WebView Security, Camera/Media & Play Compliance

### 3.1 `ServerUrlValidator` Same-Origin Enforcement & External Intent Isolation
Implement `ServerUrlValidator.kt` as a **pure Kotlin** module (zero `android.*` framework dependencies so it runs fast in local JVM JUnit tests without Robolectric or an emulator):
1. **`normalizeServerUrl(raw: String): String?`:**
   - Trim whitespace; reject blank inputs.
   - Parse with `java.net.URI` (or strict regex/URI validation). Allow **only** `http` and `https` schemes.
   - Reject userinfo (`user:pass@host`), query strings, fragments, and non-network schemes (`javascript:`, `file:`, `data:`, `content:`, `intent:`).
   - Normalize trailing slashes (`https://shop.example.com/` $\to$ `https://shop.example.com`).
2. **`classifyNavigation(targetUrl: String, configuredOrigin: String): NavigationDecision`:**
   - **`BLOCKED`:** Any `javascript:`, `file:`, `data:`, `content:`, `blob:` (top-level navigation), `intent:`, or malformed URI. Never loaded in `WebView` and never fired as an OS `Intent`.
   - **`IN_APP`:** `http` or `https` URL whose normalized `(scheme, lowercase host, effective port)` (`80` for `http`, `443` for `https`) strictly equals `configuredOrigin`.
   - **`EXTERNAL_INTENT`:**
     - Any valid `http://` or `https://` URL whose origin differs from `configuredOrigin` (e.g., Stripe Checkout `checkout_url`, `https://my.alldata.com/...`, `https://www2.prodemand.com/...`, external shop repair manual links).
     - Any valid `tel:`, `sms:`, or `mailto:` URI (matching `DriverDirectory` click-to-call `tel:` and `CounterSchedule` `sms:` fallback).
   - **Dispatch Rule in `WebViewClient.shouldOverrideUrlLoading` & `WebChromeClient.onCreateWindow`:**
     - `IN_APP` $\to$ return `false` (allow WebView to navigate normally; for `onCreateWindow`, load into the active WebView or handle cleanly).
     - `EXTERNAL_INTENT` $\to$ launch `Intent(Intent.ACTION_VIEW, Uri.parse(url))` wrapped in `try/catch (_: ActivityNotFoundException)` (shows a non-fatal Toast/Snackbar if a Wi-Fi bay tablet has no Phone/SMS app) and return `true`.
     - `BLOCKED` $\to$ return `true` (silently drop).

### 3.2 `WebView` Security Hardening & Lifecycle Controls
- **`WebSettings` Hardening:**
  - `javaScriptEnabled = true`
  - `domStorageEnabled = true` (needed for `om-theme`, `om-driver-install-dismissed-until`, and IndexedDB offline bay DVI queue)
  - `allowFileAccess = false`, `allowContentAccess = false`, `allowFileAccessFromFileURLs = false`, `allowUniversalAccessFromFileURLs = false`
  - `mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW` (Next.js rewrites `/api/v1/*` on the same origin, avoiding mixed HTTP/HTTPS requests)
  - `setSupportMultipleWindows(true)` + `WebChromeClient.onCreateWindow` so `window.open(..., '_blank', 'noopener,noreferrer')` (`CounterShell.tsx:261`, `reports/page.tsx:287,308`) routes through `ServerUrlValidator.classifyNavigation` instead of failing silently!
- **Back Navigation (`OnBackPressedDispatcher`):**
  - Register `OnBackPressedCallback` on `onBackPressedDispatcher` (required on Android 13+/15 predictive back): if `webView.canGoBack()`, call `webView.goBack()`; otherwise disable callback temporarily and invoke `onBackPressedDispatcher.onBackPressed()` to exit cleanly.
- **Error Recovery & Server Settings:**
  - Handle `WebViewClient.onReceivedError` (main frame `request.isForMainFrame == true`) with a native "Unable to Connect" overlay (`Retry` + `Server Settings`) instead of exposing Chromium's raw `net::ERR_CONNECTION_REFUSED` error page.
  - Native Server Settings dialog persists URL in `SharedPreferences` (defaulting to `BuildConfig.DEFAULT_SERVER_URL`), validates syntax via `ServerUrlValidator.normalizeServerUrl`, and runs a live non-blocking HTTP probe against `<url>/api/v1/health` (falling back to HTTP reachability check) before saving and reloading.

### 3.3 Camera (`getUserMedia` + `onShowFileChooser`) & `FileProvider`
OpenMechanic uses **two distinct web camera pathways**, and the Android APK must support both:
1. **Live VIN Barcode Scanner (`VinBarcodeScannerModal.tsx:140`):**
   - Calls `navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })`.
   - Implement `WebChromeClient.onPermissionRequest(request: PermissionRequest)`:
     - Verify `request.origin` matches `configuredOrigin` and requested resources include `PermissionRequest.RESOURCE_VIDEO_CAPTURE`.
     - If `ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED`, call `request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))`.
     - Otherwise store pending `PermissionRequest`, launch `ActivityResultContracts.RequestPermission()` for `Manifest.permission.CAMERA`, and grant/deny upon callback.
2. **DVI Photo/Video & Logo Picker (`DviBuilder.tsx:958–969`, `settings/page.tsx:1008`):**
   - `<input type="file" accept="image/*" capture="environment">` triggers `WebChromeClient.onShowFileChooser`.
   - Declare `androidx.core.content.FileProvider` (`android:authorities="${applicationId}.fileprovider"`, `exported="false"`, `grantUriPermissions="true"`) with `res/xml/file_paths.xml` (`<cache-path name="camera_media" path="camera/" />`).
   - Hold a single `pendingFilePathCallback: ValueCallback<Array<Uri>>?`, canceling any stale callback before opening a new chooser so WebView never deadlocks future file inputs.
   - Check runtime `Manifest.permission.CAMERA` before including `MediaStore.ACTION_IMAGE_CAPTURE` (`EXTRA_OUTPUT` set to `FileProvider.getUriForFile(...)`) alongside `Intent.ACTION_GET_CONTENT` (`type = "image/*"` or `"*/*"` with `MIME_TYPES` from `fileChooserParams.acceptTypes`).
   - **Manifest Hardware Declaration:** Declare `<uses-permission android:name="android.permission.CAMERA" />` paired with `<uses-feature android:name="android.hardware.camera" android:required="false" />` so camera-less tablets/foldable external displays remain eligible on Play.

### 3.4 `network_security_config.xml` & Shop LAN HTTP Support
- Independent auto repair shops frequently self-host OpenMechanic on a shop LAN server (`http://192.168.x.x:3000`, `http://shop-server.local:3000`, or local test `http://127.0.0.1:3000`), while cloud/Caddy deployments serve `https://`.
- Configure `res/xml/network_security_config.xml` with `<base-config cleartextTrafficPermitted="true">` and reference `android:networkSecurityConfig="@xml/network_security_config"` + `android:usesCleartextTraffic="true"` in `AndroidManifest.xml`.
- **Security & Play Store Rationale:** Because `ServerUrlValidator` restricts `WebView` in-app loading strictly to the user-configured `configuredOrigin` and forces all third-party URLs out to the OS browser, enabling cleartext at the transport layer permits local LAN shop servers without exposing third-party WebView navigation to unencrypted interception. (Note: if ever publishing to Google Play Console rather than direct/MDM shop APK distribution, Play requires an App Content / Network Security declaration justifying LAN cleartext support or scoping to HTTPS + RFC-1918 local subnets.)

---

## Pillar 4: Reproducible Signing, Monorepo Isolation & Private Distribution

### 4.1 Monorepo Isolation (`pnpm` & `turbo` 9/9 Clean)
- `pnpm-workspace.yaml` globs `"apps/*"`. Any `package.json` placed inside `apps/android/` would immediately register a 10th workspace package and break `pnpm build`, `pnpm typecheck`, `pnpm test`, or `pnpm lint`.
- **Hard Rule:** **NEVER** create `package.json` inside `apps/android/`. `apps/android/` is a pure Gradle/Kotlin subproject built exclusively via `./gradlew` or `scripts/build-android-apk.sh`.

### 4.2 `.gitignore` Hardening
Append explicit Android build & secret exclusions to `.gitignore`:
```gitignore
# Android / Gradle build & signing artifacts
*.apk
*.aab
*.ap_
*.keystore
*.jks
.gradle/
local.properties
apps/android/.idea/
apps/android/**/build/
apps/android/captures/
```
*(Double protection: the release keystore also lives completely outside the repository at `$HOME/.openmechanic/android-release.keystore`.)*

### 4.3 Reproducible Build, Signing & Verification (`scripts/build-android-apk.sh`)
- **Inputs / CLI Flags:**
  - `--server-url <url>` (defaults to `http://127.0.0.1:3000` or configured shop URL; embedded as `BuildConfig.DEFAULT_SERVER_URL`)
  - `--out-dir <dir>` (default e.g. `dist/android` or `apps/android/app/build/outputs/apk/release`, gitignored via `*.apk` & `dist/`)
  - `--apk-name <name>` (e.g. `openmechanic-v1.11.apk`)
- **Persistent External Keystore:**
  - Path: `$HOME/.openmechanic/android-release.keystore` (directory created with `chmod 700`).
  - If absent, auto-generate with JDK 21 `keytool -genkeypair -v -keystore ... -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 10000 -alias openmechanic` using deterministic/overridable env vars (`OPENMECHANIC_KEYSTORE_PASSWORD`, `OPENMECHANIC_KEY_PASSWORD`, `OPENMECHANIC_KEY_ALIAS`), **never overwriting** an existing keystore so future APK updates install seamlessly over prior versions.
- **Gradle Invocation & Verification:**
  1. Run unit tests (`./gradlew testReleaseUnitTest` / `testDebugUnitTest`) including `ServerUrlValidatorTest.kt`.
  2. Build signed release APK (`./gradlew assembleRelease`).
  3. Verify signature with `$HOME/Library/Android/sdk/build-tools/35.0.0/apksigner verify --verbose --print-certs <apk>` (confirming APK Signature Scheme v2/v3 passes).
  4. Verify manifest & metadata with `$HOME/Library/Android/sdk/build-tools/35.0.0/aapt2 dump badging <apk>` (confirming `package: name='com.openmechanic.app'`, `sdkVersion:'26'`, `targetSdkVersion:'35'`, `application-label:'OpenMechanic'`, `INTERNET`, `CAMERA`).

### 4.4 Private Google Drive Distribution (`gdrive`)
- Confirmed `gdrive` CLI is available and connected to `zacharyzell55@gmail.com` via the Antigravity `gdrive` plugin.
- **Private Upload Policy:**
  - Upload via `gdrive mutate upload <apk-path>` (optionally `--parent <private-folder-id>`).
  - **NEVER** execute `gdrive mutate share --type anyone` or set public link permissions. Access stays strictly private to the authenticated Google Drive account.

---

## Stage 1 Handoff Recommendations for `@android-architect` & `@critic-gate`
1. Preserve every existing `/` `data-testid` in `Shop Staff` default mode (`setup-shop-cta`, `setup-wizard-banner`, `book-service-online-cta`, `driver-app-card`, `driver-app-cta`, `demo-advisor-login`, `demo-tech-login`, `demo-owner-login`).
2. Fix `apps/web/src/app/page.tsx:345` so email/password sign-in routes `TECH` $\to$ `/bay` and all other `RoleCode` values $\to$ `/counter`.
3. Handle **both** `WebChromeClient.onPermissionRequest` (`RESOURCE_VIDEO_CAPTURE` for `VinBarcodeScannerModal.tsx`) **and** `WebChromeClient.onShowFileChooser` (`FileProvider` for `DviBuilder.tsx`), plus `onCreateWindow` (`target="_blank"` external links).
4. Pin Gradle `8.13` + AGP `8.9.1` + Kotlin `2.1.20` + `compileSdk = 35` + `targetSdk = 35` + `minSdk = 26` + JDK `21` to match verified local caches cleanly.
