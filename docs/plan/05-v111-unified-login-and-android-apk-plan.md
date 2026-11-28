# OpenMechanic V1.11 Architecture & Implementation Plan: Unified Login Mode Toggle & Foldable-Ready Native Android APK

> **Owner:** Android & Unified Entry Architect (`@android-architect`)  
> **Stage:** V1.11 Stage 1 Longview Strategic Plan (Pre-Build Gate 1 Target)  
> **Research Input:** [docs/research/08-android-unified-apk.md](file:///Users/zacharyzell/OpenMechanic/docs/research/08-android-unified-apk.md)  
> **Baseline Codebase & Environment Inspected:**  
> - Web: `apps/web/src/app/page.tsx`, `apps/web/src/components/ui/DriverAppShell.tsx`, `apps/web/src/components/ui/AppTopBar.tsx`, `apps/web/src/components/ui/VinBarcodeScannerModal.tsx`, `apps/web/src/components/bay/DviBuilder.tsx`, `apps/web/src/lib/api-client.ts`, `apps/web/src/lib/platform.ts`, `apps/web/src/app/manifest.ts`, `apps/web/src/app/layout.tsx`, `apps/web/src/app/globals.css`, `apps/web/src/styles/tokens.css`, `apps/web/next.config.ts`, `apps/web/public/icons/{icon-512.png,icon.svg}`  
> - Monorepo & Packaging: `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `scripts/build-mac-dmg.sh`, `tests/e2e/stage3-v11.spec.ts`–`stage12-v110.spec.ts`  
> - Host Toolchain Verified: JDK `21.0.13` (`java`, `keytool`), Gradle `8.13` (`gradle-8.13-bin`), AGP `8.9.1`, Kotlin `2.1.20`, Android SDK `platforms/android-35`, `build-tools/35.0.0/{apksigner,aapt2}`, `adb`, AVD `Medium_Phone_API_37.0`, `gdrive` CLI.

---

## 1. Executive Summary & V1.11 Architectural Goals

OpenMechanic V1.11 delivers a **single unified entry point** for both repair shop personnel and vehicle owners across web, PWA, and a **foldable-ready native Android APK** (`com.openmechanic.app`):

1. **Web Unified Mode Toggle (`/` & `DriverAppShell.tsx`):**
   - Adds a segmented **`Shop Staff`** $\leftrightarrow$ **`Customer / Driver`** mode switch (`login-mode-toggle`) at the top of the `/` entry card, synced with `?mode=staff` / `?mode=driver`.
   - **Zero-Regression Default:** `/` defaults to **`Shop Staff`** whenever `?mode` is absent or unrecognized, preserving every existing `/` `data-testid` (`setup-shop-cta`, `setup-wizard-banner`, `book-service-online-cta`, `driver-app-card`, `driver-app-cta`, `demo-advisor-login`, `demo-tech-login`, `demo-owner-login`) so all existing E2E suites (`stage3`–`stage12`) pass without modification.
   - **Strict Role & Capability Isolation:** `Customer / Driver` mode renders **only** consumer capabilities (`Find Mechanics`, `Free Virtual Diagnosis`, `Book Service`, and `Approval Code` lookup) and hides all staff forms, demo logins, active shop session controls, setup banners, and internal shop cards.
   - **Role-Aware Staff Redirect:** Fixes `apps/web/src/app/page.tsx` email/password sign-in so `TECH` accounts route directly to `/bay`, while `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, and `BOOKKEEPER` route to `/counter`.
   - **Bidirectional Return:** Updates `DriverAppShell.tsx` staff-portal links to `/?mode=staff` with `data-testid="driver-switch-to-staff"` visible across `344px`, `720px`, and `1440px`.

2. **Foldable-Ready Native Kotlin Android App (`apps/android/`):**
   - Pure Gradle `8.13` / AGP `8.9.1` / Kotlin `2.1.20` Android `API 35` (`compileSdk = 35`, `targetSdk = 35`, `minSdk = 26`, JDK `21`) project—with **zero `package.json`** inside `apps/android/` so `pnpm` and `turbo` stay strictly `9/9` clean.
   - Samsung Galaxy Z Fold & tablet continuity (`resizeableActivity="true"`, full `configChanges` preserving `WebView` state across `344dp` cover $\leftrightarrow$ `720dp+` unfolded screens) + Android 15 edge-to-edge `WindowInsetsCompat` (`systemBars | displayCutout | ime`).
   - Pure Kotlin `ServerUrlValidator` (unit-tested in JVM JUnit 4) enforcing same-origin in-app browsing, blocking dangerous schemes (`javascript:`, `file:`, `data:`, `content:`, `blob:`, `intent:`, `about:`), and isolating external `http(s)`/`tel:`/`sms:`/`mailto:` links to OS `Intent.ACTION_VIEW`.
   - Both web camera paths supported: `WebChromeClient.onPermissionRequest` (`RESOURCE_VIDEO_CAPTURE` for `VinBarcodeScannerModal.tsx`) and `FileProvider` `onShowFileChooser` (for `DviBuilder.tsx` camera/gallery capture) gated by runtime `CAMERA` permission.
   - Reproducible signed APK pipeline (`scripts/build-android-apk.sh`) using a persistent external keystore (`$HOME/.openmechanic/android-release.keystore`), verified via `apksigner verify --verbose` and `aapt2 dump badging`, and distributed privately via `gdrive mutate upload` (zero `--type anyone`).

### Explicit Non-Goals (YAGNI Guardrails)
- **No `package.json` or Node/Capacitor bridge in `apps/android/`:** `apps/android/` is native Kotlin + Gradle only; the web app remains standard Next.js.
- **No native reimplementation of Counter/Bay/Driver screens:** All business logic, offline IndexedDB DVI outbox, and role auth live in the OpenMechanic web app served from the shop's configured server URL.
- **No public Google Drive link sharing:** Release APKs are uploaded privately to Google Drive without `--type anyone`.

---

## 2. Pillar 1: Web Unified Mode Toggle (`apps/web`)

### 2.1 Exact `data-testid` Contract & Mode Routing

| `data-testid` | File | Mode / Surface | Behavior & Target |
| :--- | :--- | :--- | :--- |
| `login-mode-toggle` | `apps/web/src/app/page.tsx` | `/` (Both modes) | Segmented switch container (`role="group" aria-label="Portal mode"`), positioned inside the primary entry card above mode-specific content. |
| `login-mode-staff` | `apps/web/src/app/page.tsx` | `/` (Both modes) | Button (`aria-pressed={mode === 'staff'}`), label `"Shop Staff"`, `min-h-[44px]`. Sets mode to `'staff'` and updates URL query via `router.replace('/?mode=staff', { scroll: false })`. |
| `login-mode-driver` | `apps/web/src/app/page.tsx` | `/` (Both modes) | Button (`aria-pressed={mode === 'driver'}`), label `"Customer / Driver"`, `min-h-[44px]`. Sets mode to `'driver'` and updates URL query via `router.replace('/?mode=driver', { scroll: false })`. |
| `driver-mode-directory-btn` | `apps/web/src/app/page.tsx` | `/` (`mode === 'driver'` only) | Primary action (`min-h-[48px]`) linking to `/drivers` (`"Find Mechanics"`). |
| `driver-mode-diagnose-btn` | `apps/web/src/app/page.tsx` | `/` (`mode === 'driver'` only) | Action (`min-h-[48px]`) linking to `/drivers/diagnose` (`"Free Virtual Diagnosis"`). |
| `driver-mode-book-btn` | `apps/web/src/app/page.tsx` | `/` (`mode === 'driver'` only) | Action (`min-h-[48px]`) linking to `/book/${encodeURIComponent(publicSlug)}` when `isInitialized && publicSlug`, else `/drivers` (`"Book Service"`). |
| `driver-mode-token-input` | `apps/web/src/app/page.tsx` | `/` (`mode === 'driver'` only) | Accessible labeled `<Input>` (`min-h-[48px]`, `touchSize`) accepting a raw approval token or pasted approval URL (`https://.../approve/<token>`). |
| `driver-mode-token-submit` | `apps/web/src/app/page.tsx` | `/` (`mode === 'driver'` only) | Submit `<Button>` (`min-h-[48px]`, `"View Estimate & Approve"`). Parses token safely (see § 2.3) and navigates to `/approve/${encodeURIComponent(token)}`. |
| `driver-switch-to-staff` | `apps/web/src/components/ui/DriverAppShell.tsx` | `/drivers*` (All viewports) | Single visible `<Link href="/?mode=staff">` in the sticky header right-slot (`min-h-[36px]`, compact `"Staff"` on `< 640px`, `"Shop Staff Sign-In"` on `>= 640px`). |

### 2.2 Preserved `/` `data-testid`s & Zero-Regression Contract
In default `Shop Staff` mode (`?mode` absent, `?mode=staff`, or any value other than `'driver'`):
- **Hero CTAs:** `setup-shop-cta` (when `!isInitialized`) and `book-service-online-cta` (when `isInitialized && publicSlug`) remain rendered with identical testids and targets.
- **Setup Banner:** `setup-wizard-banner` remains rendered when `!isInitialized`.
- **Demo Staff Quick Sign-In:** `demo-advisor-login`, `demo-tech-login`, and `demo-owner-login` remain rendered when `demoEnabled && !session` (and strictly absent when `!demoEnabled` or `!isInitialized`, preserving `stage10-v18.spec.ts:295–297`).
- **Customer Companion Surface Card:** `driver-app-card` and `driver-app-cta` remain rendered in the right-hand launch grid in `Shop Staff` mode so `stage11-v19.spec.ts:309–310` finds and clicks `driver-app-cta` immediately after navigating to `/`.

### 2.3 Strict Separation in `Customer / Driver` Mode (`?mode=driver`)
When `mode === 'driver'`:
- **Hidden Elements (Strict Isolation):**
  - The staff email/password form, `demo-advisor-login`, `demo-tech-login`, `demo-owner-login`, active staff session block (`Open Counter`, `Open Bay PWA`, shop switcher, `Sign Out`), `setup-wizard-banner`, and all right-column staff surface cards (`Service Counter`, `Shop Bay PWA`, `Parts & Core Ledger`, `Schedule & Comms`, `CRM & Fleet History`, `Owner Reports`, `Zero-Login Portal`, `driver-app-card`) are **not rendered** in the DOM.
  - Hero CTA switches cleanly from `setup-shop-cta` / `book-service-online-cta` (or preserves `book-service-online-cta` if appropriate, while omitting staff setup CTAs): specifically, in `driver` mode omit `setup-shop-cta` and `setup-wizard-banner` so unauthenticated consumers never see shop initialization/staff controls; show `book-service-online-cta` when `isInitialized && publicSlug` and show a clean consumer-friendly layout (`lg:col-span-12` or centered `max-w-3xl` consumer card + plain-English "How OpenMechanic Drivers Works" 3-step info card with zero internal terminology like `RO`, `GP%`, `BAR revision locks`, or `Net-30 A/R`).
- **Approval Code Token Normalization:**
  ```ts
  export function extractApprovalToken(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const approveMatch = trimmed.match(/\/approve\/([^/?#]+)/i);
    if (approveMatch?.[1]) {
      try {
        return decodeURIComponent(approveMatch[1]).trim();
      } catch {
        return approveMatch[1].trim();
      }
    }
    return trimmed.replace(/^\/+/, '');
  }
  ```
  - If `extractApprovalToken(tokenInput)` is empty on submit, show inline `role="alert"` validation (`"Enter the approval code or link sent by your shop."`) instead of navigating.
  - Otherwise `router.push(`/approve/${encodeURIComponent(token)}`)`.

### 2.4 Query-Param Sync (`?mode=driver` / `?mode=staff`) & SSR Safety
- Next.js 15 App Router requires `useSearchParams()` inside a `<Suspense>` boundary during static/prerender build (`next build`).
- Refactor `apps/web/src/app/page.tsx`:
  - Export `HomePage()` wrapping `<Suspense fallback={<HomeLoadingFallback />}><HomePageContent /></Suspense>`.
  - Inside `HomePageContent`:
    ```ts
    const searchParams = useSearchParams();
    const urlMode = searchParams.get('mode') === 'driver' ? 'driver' : 'staff';
    const [mode, setMode] = useState<'staff' | 'driver'>(urlMode);

    useEffect(() => {
      setMode(urlMode);
    }, [urlMode]);

    function handleModeChange(nextMode: 'staff' | 'driver') {
      setMode(nextMode);
      setErrorMsg(null);
      router.replace(nextMode === 'driver' ? '/?mode=driver' : '/?mode=staff', {
        scroll: false,
      });
    }
    ```
  - Because `HomeLoadingFallback` renders the clean `Shop Staff` shell skeleton and `urlMode` defaults to `'staff'` whenever `?mode` is absent, both initial SSR HTML and first hydration render in `Shop Staff` mode with zero flash and zero `next build` Suspense errors.

### 2.5 Role-Aware Post-Login Redirect (`apps/web/src/app/page.tsx`)
Update `handleSignIn`:
```ts
async function handleSignIn(
  targetEmail: string,
  targetPassword: string,
  redirectPath?: string,
) {
  setErrorMsg(null);
  setLoading(true);
  try {
    const res = await authApi.login({
      email: targetEmail.trim(),
      password: targetPassword,
    });
    setSession(res);
    const resolvedDestination =
      redirectPath ??
      (res.activeShop.role_code === 'TECH' ? '/bay' : '/counter');
    router.push(resolvedDestination);
  } catch (err) {
    // ...existing ApiError handling...
  } finally {
    setLoading(false);
  }
}
```
And update the email/password form `<form onSubmit>` from `handleSignIn(email, password, '/counter')` to `handleSignIn(email, password)` (omitting the hardcoded `'/counter'`).
- `TECH` $\to$ `/bay`
- `OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` $\to$ `/counter`
- Demo buttons (`demo-advisor-login` $\to$ `/counter`, `demo-tech-login` $\to$ `/bay`, `demo-owner-login` $\to$ `/counter`) continue working identically.

### 2.6 `DriverAppShell.tsx` Bidirectional Staff Switch Updates
In `apps/web/src/components/ui/DriverAppShell.tsx`:
1. **Top Bar (`L182–187`):** Replace `hidden md:inline-flex` link `href="/"` with a **single** responsive `<Link href="/?mode=staff" data-testid="driver-switch-to-staff">` visible at all breakpoints (`344px` shows compact `"Staff"` via `<span className="sm:hidden">Staff</span>`; `>= 640px` shows `"Shop Staff Sign-In"` via `<span className="hidden sm:inline">Shop Staff Sign-In</span>`). Ensure `min-h-[36px]` (or `min-h-[44px]` matching header height) and `shrink-0`, keeping `"OpenMechanic Drivers"` `min-w-0 truncate` so `344px` has `0px` horizontal overflow.
2. **Footer (`L263–268`):** Update `href="/"` $\to$ `href="/?mode=staff"`.
3. **Mobile Bottom Nav (`L303–309`):** Update `href="/"` $\to$ `href="/?mode=staff"`.
*(Only the top-bar `<Link>` carries `data-testid="driver-switch-to-staff"` so Playwright strict mode always resolves a single visible element across `1440px`, `720px`, and `344px`.)*

### 2.7 `DEBRAND_CLEAN` & Accessibility Standards
- Zero occurrences of `"genuine"` (case-insensitive) anywhere in `apps/web/src` or `apps/android/`.
- Zero `axe-core` `color-contrast` violations across `daylight` and `underlift` themes at `1440px`, `720px`, and `344px`. Use existing semantic tokens (`--bg-surface`, `--bg-surface-alt`, `--accent-solid`, `--accent-solid-fg`, `--text-primary`, `--text-secondary`, `--border-strong`) so active/inactive mode toggle buttons achieve $\ge 4.5:1$ contrast in both themes.

---

## 3. Pillar 2: Native Kotlin Android Project (`apps/android/` + `.gitignore` + `scripts/build-android-apk.sh`)

### 3.1 Monorepo Isolation & `.gitignore` Hardening
- **`apps/android/` MUST contain ZERO `package.json` files.** `pnpm-workspace.yaml` globs `"apps/*"`; keeping `package.json` out of `apps/android/` preserves the exact **9 workspace packages** in `pnpm -r list --depth -1` and leaves `pnpm build`, `pnpm typecheck`, `pnpm test`, and `pnpm lint` (`turbo.json`) untouched.
- **`.gitignore` additions:**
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

### 3.2 Directory Layout (`apps/android/`)
```text
apps/android/
├── gradlew
├── gradlew.bat
├── gradle.properties
├── settings.gradle.kts
├── build.gradle.kts
├── gradle/
│   └── wrapper/
│       ├── gradle-wrapper.jar
│       └── gradle-wrapper.properties
└── app/
    ├── build.gradle.kts
    ├── proguard-rules.pro
    ├── src/
    │   ├── main/
    │   │   ├── AndroidManifest.xml
    │   │   ├── java/com/openmechanic/app/
    │   │   │   ├── MainActivity.kt
    │   │   │   └── ServerUrlValidator.kt
    │   │   └── res/
    │   │       ├── mipmap-anydpi-v26/
    │   │       │   ├── ic_launcher.xml
    │   │       │   └── ic_launcher_round.xml
    │   │       ├── mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/
    │   │       │   ├── ic_launcher.png
    │   │       │   ├── ic_launcher_round.png
    │   │       │   └── ic_launcher_foreground.png
    │   │       ├── values/
    │   │       │   ├── colors.xml
    │   │       │   ├── strings.xml
    │   │       │   └── themes.xml
    │   │       └── xml/
    │   │           ├── file_paths.xml
    │   │           └── network_security_config.xml
    │   └── test/
    │       └── java/com/openmechanic/app/
    │           └── ServerUrlValidatorTest.kt
```

### 3.3 Gradle 8.13 & SDK 35 Configuration
Exact versions pinned to the verified local Gradle cache (avoiding uncached artifacts):
- **`gradle-wrapper.properties`:**
  `distributionUrl=https\://services.gradle.org/distributions/gradle-8.13-bin.zip`
- **`gradle.properties`:**
  ```properties
  org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
  android.useAndroidX=true
  kotlin.code.style=official
  android.nonTransitiveRClass=true
  ```
- **Root `apps/android/build.gradle.kts`:**
  ```kotlin
  plugins {
      id("com.android.application") version "8.9.1" apply false
      id("org.jetbrains.kotlin.android") version "2.1.20" apply false
  }
  ```
- **`apps/android/settings.gradle.kts`:**
  ```kotlin
  pluginManagement {
      repositories {
          google()
          mavenCentral()
          gradlePluginPortal()
      }
  }
  dependencyResolutionManagement {
      repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
      repositories {
          google()
          mavenCentral()
      }
  }
  rootProject.name = "OpenMechanicAndroid"
  include(":app")
  ```
- **`apps/android/app/build.gradle.kts`:**
  - `namespace = "com.openmechanic.app"`
  - `compileSdk = 35`
  - `defaultConfig`:
    - `applicationId = "com.openmechanic.app"`
    - `minSdk = 26`
    - `targetSdk = 35`
    - `versionCode = 11100`
    - `versionName = "1.11.0"`
    - `testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"`
    - `val defaultServerUrl = (project.findProperty("OPENMECHANIC_SERVER_URL") as String?)?.trim().takeUnless { it.isNullOrEmpty() } ?: "http://127.0.0.1:3000"`
    - `val escapedUrl = defaultServerUrl.replace("\\", "\\\\").replace("\"", "\\\"")`
    - `buildConfigField("String", "DEFAULT_SERVER_URL", "\"$escapedUrl\"")`
  - `buildFeatures { buildConfig = true }`
  - `compileOptions { sourceCompatibility = JavaVersion.VERSION_21; targetCompatibility = JavaVersion.VERSION_21 }`
  - `kotlin { jvmToolchain(21) }`
  - `signingConfigs`:
    - `create("release")`: reads `OPENMECHANIC_KEYSTORE_PATH` (Gradle property or env var, defaulting to `${System.getProperty("user.home")}/.openmechanic/android-release.keystore`), `OPENMECHANIC_KEYSTORE_PASSWORD`, `OPENMECHANIC_KEY_ALIAS` (default `"openmechanic"`), `OPENMECHANIC_KEY_PASSWORD`.
    - In `buildTypes.release`: if keystore file + passwords are provided, attach `signingConfig = signingConfigs.getByName("release")`; `isMinifyEnabled = true`, `isShrinkResources = true`, `proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")`.
  - **Dependencies (all verified cached locally with `minCompileSdk <= 35`):**
    - `implementation("androidx.core:core-ktx:1.15.0")`
    - `implementation("androidx.appcompat:appcompat:1.7.0")`
    - `implementation("androidx.activity:activity-ktx:1.10.1")`
    - `testImplementation("junit:junit:4.13.2")`
  - **ProGuard (`proguard-rules.pro`):** Keep `com.openmechanic.app.**` and standard `WebView` / `BuildConfig` metadata needed cleanly; no JS `@JavascriptInterface` bridges are exposed (reducing attack surface).

### 3.4 Adaptive Launcher Icons (`apps/web/public/icons/icon-512.png`)
- Generate Android mipmap assets deterministically from `apps/web/public/icons/icon-512.png` (using Python `Pillow` or macOS `sips` / `ImageMagick`, whichever is installed—never hand-coded dummy PNGs):
  - **Background (`res/values/colors.xml`):** `<color name="ic_launcher_background">#1D4ED8</color>` (matching `apps/web/src/app/manifest.ts` `theme_color`).
  - **Adaptive Foreground (`ic_launcher_foreground.png` in `mdpi` `108px`, `hdpi` `162px`, `xhdpi` `216px`, `xxhdpi` `324px`, `xxxhdpi` `432px`):** Composite the central wrench glyph / scaled `icon-512.png` cleanly inside the inner `66/108` (`~61%`) safe circle over transparent background (stripping or matching `#1D4ED8` rounded-rect edges so Samsung squircle, Pixel circle, and tear-drop adaptive masks show zero border seams or clipped wrench tips).
  - **Legacy Icons (`ic_launcher.png` & `ic_launcher_round.png` in `mdpi` `48px` through `xxxhdpi` `192px`):** Full-bleed `#1D4ED8` + centered wrench for older launchers.
  - **`res/mipmap-anydpi-v26/ic_launcher.xml` & `ic_launcher_round.xml`:** Point `<background android:drawable="@color/ic_launcher_background" />` and `<foreground android:drawable="@mipmap/ic_launcher_foreground" />`.

### 3.5 `ServerUrlValidator.kt` & `ServerUrlValidatorTest.kt`
Pure Kotlin (zero `android.*` imports) in `com.openmechanic.app`:

```kotlin
enum class NavigationDecision {
    IN_APP,
    EXTERNAL_INTENT,
    BLOCKED,
}

object ServerUrlValidator {
    fun normalizeServerUrl(raw: String?): String?
    fun classifyNavigation(targetUrl: String?, configuredServerUrl: String): NavigationDecision
}
```

**Exact Validation & Classification Rules:**
1. **`normalizeServerUrl(raw: String?): String?`:**
   - Return `null` if `raw` is `null` or blank after `.trim()`.
   - Reject embedded whitespace/control characters (`<= 0x20` or `0x7F`).
   - Parse via `java.net.URI(trimmed)`:
     - Require `scheme` lowercase in `{"http", "https"}`.
     - Reject `rawUserInfo != null`, `rawQuery != null`, `rawFragment != null`.
     - Require non-blank `host` (if `URI.host` is null—e.g., underscores or invalid authority—return `null`).
     - Validate `port`: either `-1` or `1..65535`.
     - Compute canonical port: omit if `port == -1` or `(scheme == "http" && port == 80)` or `(scheme == "https" && port == 443)`; otherwise include `:$port`.
     - Preserve optional non-root normalized base path ONLY? No—server root URLs should normalize trailing slashes to `scheme://host[:port]` (or reject non-empty path other than `"/"` so users paste `http://192.168.1.50:3000`, not a broken subpath; or strip trailing `/` on `"/"` and reject unexpected paths—actually rejecting non-root paths or stripping trailing `/`? Let's specify: strip trailing `/` so `"https://shop.example.com/"` -> `"https://shop.example.com"`, and reject paths other than `""` / `"/"` OR wait: what if someone self-hosts under `https://host/shop`? Better to strip trailing slashes on `"/"` and reject query/fragment/userinfo; if path is empty or `"/"`, return `"$scheme://${host.lowercase()}$portSuffix"`; if non-empty subpath, keep normalized path without trailing slash OR strip to origin? In OpenMechanic Next.js is always mounted at root `/`, because `manifest.ts` `start_url: '/'` and `/api/v1/*` rewrites assume root! Returning canonical origin `"$scheme://${host.lowercase()}$portSuffix"` when path is `""` or `"/"` and returning `null` for non-root paths prevents accidental broken base URLs like `https://shop.example.com/counter` being saved as the Server URL!).
2. **`classifyNavigation(targetUrl: String?, configuredServerUrl: String): NavigationDecision`:**
   - Return `BLOCKED` if `targetUrl` is `null`, blank, or contains ASCII control characters (`< 0x20` or `0x7F`).
   - Extract scheme cleanly (before `:`):
     - Explicitly **`BLOCKED`**: `javascript`, `file`, `data`, `content`, `blob`, `intent`, `vbscript`, `about` (note: internal WebView `about:blank` won't go through `shouldOverrideUrlLoading`, and any page link to `about:*` is blocked).
     - **`EXTERNAL_INTENT`**: `tel`, `sms`, `mailto` — require non-blank scheme-specific part (`target.substringAfter(':').isNotBlank()`), no newlines/control chars.
     - **`http` / `https`**:
       - Parse `targetUri` via `URI(trimmed)` with non-null lowercase `scheme` (`http` or `https`), non-null `host`, valid port (`-1` or `1..65535`). If malformed -> `BLOCKED`.
       - Parse `configuredOrigin = normalizeServerUrl(configuredServerUrl)` -> if `null`, return `BLOCKED`.
       - Compare `(targetScheme, targetHost.lowercase(), effectivePort)` against `(configuredScheme, configuredHost.lowercase(), configuredEffectivePort)` where effective port is `80` (`http`) or `443` (`https`) when `port == -1`:
         - Equal $\to$ **`IN_APP`**
         - Not equal $\to$ **`EXTERNAL_INTENT`** (routes Stripe Checkout, ALLDATA, ProDemand, external links to OS browser via `Intent.ACTION_VIEW`).
     - Any unknown/custom scheme $\to$ **`BLOCKED`**.

3. **`ServerUrlValidatorTest.kt` (JUnit 4 Suite):**
   Covers:
   - `normalizeServerUrl`: trims whitespace, lowercases scheme/host, strips trailing `/`, strips default `:80`/`:443`, preserves `:3000` / `:4100`, accepts IPv4 (`192.168.1.50:3000`, `127.0.0.1:3000`), accepts IPv6 (`http://[::1]:3000`), rejects blank, missing scheme, `javascript:`, `file:`, `ftp:`, embedded `user:pass@`, `?query`, `#fragment`, non-root path, out-of-range port.
   - `classifyNavigation`: same-origin `/` `/counter` `/bay` `/drivers` `/approve/tok` -> `IN_APP`; default-port equivalence (`https://shop.com:443/bay` vs `https://shop.com`) -> `IN_APP`; cross-origin HTTPS (`https://checkout.stripe.com/...`, `https://my.alldata.com/...`) & scheme downgrade (`http://shop.com` when configured `https://shop.com`) -> `EXTERNAL_INTENT`; `tel:+14155550100`, `sms:+14155550100?body=Hi`, `mailto:service@shop.com` -> `EXTERNAL_INTENT`; `javascript:alert(1)`, `file:///etc/hosts`, `data:text/html,...`, `content://...`, `intent://...`, `blob:https://...`, malformed URIs -> `BLOCKED`.

### 3.6 `MainActivity.kt` & `AndroidManifest.xml` Architecture

#### `AndroidManifest.xml`
- Permissions & optional hardware features:
  - `<uses-permission android:name="android.permission.INTERNET" />`
  - `<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />`
  - `<uses-permission android:name="android.permission.CAMERA" />`
  - `<uses-feature android:name="android.hardware.camera" android:required="false" />`
  - `<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />`
- `<application>`:
  - `android:allowBackup="false"` (protects shop session cookies/localStorage from unencrypted cloud auto-backup)
  - `android:icon="@mipmap/ic_launcher"`
  - `android:roundIcon="@mipmap/ic_launcher_round"`
  - `android:label="@string/app_name"` (`"OpenMechanic"`)
  - `android:theme="@style/Theme.OpenMechanic"` (`Theme.AppCompat.DayNight.NoActionBar`)
  - `android:resizeableActivity="true"`
  - `android:usesCleartextTraffic="true"`
  - `android:networkSecurityConfig="@xml/network_security_config"`
- `<activity android:name=".MainActivity">`:
  - `android:exported="true"`
  - `android:launchMode="singleTop"`
  - `android:resizeableActivity="true"`
  - `android:windowSoftInputMode="adjustResize"`
  - `android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|uiMode|density|fontScale"`
  - `MAIN` + `LAUNCHER` intent-filter.
- `<provider android:name="androidx.core.content.FileProvider">`:
  - `android:authorities="${applicationId}.fileprovider"`
  - `android:exported="false"`
  - `android:grantUriPermissions="true"`
  - `<meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/file_paths" />`

#### `res/xml/network_security_config.xml` & `res/xml/file_paths.xml`
- `network_security_config.xml`: `<base-config cleartextTrafficPermitted="true" />` (permits shop LAN `http://192.168.x.x:3000`, `http://127.0.0.1:3000`, and `https://` cloud deployments; WebView navigation remains strictly origin-locked by `ServerUrlValidator`).
- `file_paths.xml`: `<cache-path name="camera_media" path="camera/" />` for temporary camera photos passed via `FileProvider`.

#### `MainActivity.kt` Key Behaviors
1. **Edge-to-Edge & Foldable Continuity (`WindowInsetsCompat`):**
   - Call `enableEdgeToEdge()` before `setContentView(rootLayout)`.
   - Apply `ViewCompat.setOnApplyWindowInsetsListener(rootLayout)` consuming `WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()` as `rootLayout.setPadding(insets.left, insets.top, insets.right, insets.bottom)` and returning `WindowInsetsCompat.CONSUMED`.
   - Update `WindowInsetsControllerCompat(window, rootLayout).isAppearanceLightStatusBars` / `isAppearanceLightNavigationBars` cleanly to match the native utility header (`#1D4ED8` dark/saturated bar -> light icons = `false` for status bar).
   - Because `configChanges` includes `screenSize|smallestScreenSize|screenLayout|orientation|density|uiMode|fontScale`, folding/unfolding a Galaxy Z Fold (`344dp` $\leftrightarrow$ `720dp+`) updates layout bounds and CSS breakpoints in-place without destroying `WebView` state.
2. **Compact Native Utility Header + Server Settings (`SharedPreferences`):**
   - Top `44dp` native bar (`#1D4ED8` background, `#FFFFFF` foreground) sitting cleanly above the `WebView` inside a vertical `LinearLayout` (so it never overlaps `AppTopBar` or `DriverAppShell`):
     - Left: `"OpenMechanic"` + subtle current server host subtitle (e.g. `127.0.0.1:3000`).
     - Right: `Reload` icon button (`minWidth = 44dp, minHeight = 44dp`, `contentDescription="Reload page"`) and `Server Settings` button (`minWidth = 44dp, minHeight = 44dp`, `contentDescription="Server settings"`).
   - `SharedPreferences("om_prefs", MODE_PRIVATE)` stores `"server_url"`, defaulting to `ServerUrlValidator.normalizeServerUrl(BuildConfig.DEFAULT_SERVER_URL) ?: "http://127.0.0.1:3000"`.
3. **Server Settings Dialog w/ Live `/api/v1/health` Probe:**
   - Opens an `AlertDialog` with an `EditText` pre-filled with the active `serverUrl`, an inline status/error `TextView`, a **`Test & Save`** action, and `Cancel`.
   - Validates input via `ServerUrlValidator.normalizeServerUrl(raw)`. Rejects invalid/non-HTTP(S) URLs immediately without network calls.
   - Runs a background `Thread` / `Executors.newSingleThreadExecutor()` HTTP `GET` probe to `"$normalized/api/v1/health"` (`connectTimeout = 4000`, `readTimeout = 4000`, `HttpURLConnection`):
     - If HTTP `200..299` (expecting `{"status":"ok",...}` or healthy API response), persists to `SharedPreferences`, clears any offline error overlay, and calls `webView.loadUrl(normalized)`.
     - If probe fails (e.g. `ConnectException`, `SocketTimeoutException`, HTTP `>= 500`), displays clear diagnostic message in the dialog (`"Could not reach /api/v1/health (...)"`) with an option to **`Save Anyway`** or edit the URL so technicians can pre-configure a shop server while temporarily off-LAN.
4. **Unable-to-Connect Retry Overlay:**
   - Displayed over the `WebView` whenever `WebViewClient.onReceivedError` fires with `request.isForMainFrame == true` or `onReceivedSslError` fires (where `handler.cancel()` is always called fail-closed!).
   - Does **not** intercept normal app HTTP `404`/`410` responses (e.g., expired `/approve/:token` pages render the web app's friendly error UI).
   - Shows plain-English error summary (server URL + error description), **`Retry`** button (`minHeight = 48dp`), and **`Server Settings`** button (`minHeight = 48dp`).
5. **WebView Security Hardening & External `Intent.ACTION_VIEW` Isolation:**
   - `WebSettings`:
     - `javaScriptEnabled = true`
     - `domStorageEnabled = true`
     - `databaseEnabled = true`
     - `allowFileAccess = false`
     - `allowContentAccess = false`
     - `allowFileAccessFromFileURLs = false`
     - `allowUniversalAccessFromFileURLs = false`
     - `mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW`
     - `setSupportMultipleWindows(true)`
     - `mediaPlaybackRequiresUserGesture = false`
   - `shouldOverrideUrlLoading`: routes `request.url.toString()` through `ServerUrlValidator.classifyNavigation(url, activeServerUrl)`:
     - `IN_APP` $\to$ `false`
     - `EXTERNAL_INTENT` $\to$ `launchExternalIntent(url)` wrapped in `try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: ActivityNotFoundException) { Toast... }` and returns `true`
     - `BLOCKED` $\to$ returns `true` (dropped silently)
   - `WebChromeClient.onCreateWindow`: creates a temporary transport `WebView` with a `WebViewClient` whose `shouldOverrideUrlLoading` passes the target URL through `ServerUrlValidator.classifyNavigation` (`IN_APP` loads in main `webView`; `EXTERNAL_INTENT` launches `Intent.ACTION_VIEW`; `BLOCKED` drops) and destroys the temporary `WebView`.
6. **Dual Camera / File Chooser + Runtime `CAMERA` Permission:**
   - **Live VIN Barcode Scanner (`onPermissionRequest`):**
     - Verifies `request.origin.toString()` matches `activeServerUrl` origin (via `ServerUrlValidator.classifyNavigation(request.origin.toString(), activeServerUrl) == IN_APP`) and `request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)`.
     - If `CAMERA` permission is already granted, calls `request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))`.
     - Otherwise stores `pendingWebPermissionRequest`, invokes `cameraPermissionLauncher.launch(Manifest.permission.CAMERA)`, and grants/denies on callback.
   - **DVI Photo/Video & File Upload (`onShowFileChooser`):**
     - Cancels any non-null `pendingFilePathCallback?.onReceiveValue(null)` first to prevent WebView input deadlock.
     - Saves `pendingFilePathCallback = filePathCallback`.
     - Checks `fileChooserParams.acceptTypes`; when image/camera capture is requested (or default), checks `ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)`:
       - If missing and capture is desired (`fileChooserParams.isCaptureEnabled` or `image/*`), requests `CAMERA` first via `fileChooserCameraLauncher` (even if denied, falls back gracefully to gallery/file picker `ACTION_GET_CONTENT` so the user is never stuck!).
       - When `CAMERA` is granted, creates `File(File(cacheDir, "camera").apply { mkdirs() }, "om_capture_${System.currentTimeMillis()}.jpg")`, gets `pendingCameraUri = FileProvider.getUriForFile(this, "${BuildConfig.APPLICATION_ID}.fileprovider", photoFile)`, builds `MediaStore.ACTION_IMAGE_CAPTURE` intent (`EXTRA_OUTPUT = pendingCameraUri`, `FLAG_GRANT_WRITE_URI_PERMISSION or FLAG_GRANT_READ_URI_PERMISSION`), and combines it with `Intent.ACTION_GET_CONTENT` (`CATEGORY_OPENABLE`, `EXTRA_ALLOW_MULTIPLE` if `MODE_OPEN_MULTIPLE`) in `Intent.createChooser(...)`.
     - In `fileChooserLauncher` (`ActivityResultContracts.StartActivityForResult()`): resolves selected clipData/data URIs or falls back to `pendingCameraUri` if camera intent succeeded (`RESULT_OK` with empty `data`), delivers `Array<Uri>` to `pendingFilePathCallback`, and clears `pendingFilePathCallback` & `pendingCameraUri`.
7. **Predictive Back (`OnBackPressedDispatcher`):**
   - Registers an `OnBackPressedCallback(true)` on `onBackPressedDispatcher`: if `webView.canGoBack()`, hides error overlay (if shown) and calls `webView.goBack()`; otherwise disables callback temporarily, calls `onBackPressedDispatcher.onBackPressed()`, and re-enables on resume if needed.

### 3.7 Reproducible Build, Signing & Verification Script (`scripts/build-android-apk.sh`)
- **CLI Interface:**
  ```bash
  bash scripts/build-android-apk.sh \
    [--server-url <url>] \
    [--out-dir <dir>] \
    [--apk-name <filename.apk>]
  ```
  Defaults: `--server-url "http://127.0.0.1:3000"`, `--out-dir "$ROOT_DIR/dist/android"`, `--apk-name "openmechanic-v1.11.apk"`.
- **Execution Pipeline:**
  1. Validate `--server-url` starts with `http://` or `https://` and contains no whitespace/query/fragment.
  2. Discover `JAVA_HOME` (JDK 21), `ANDROID_SDK_ROOT` (`$HOME/Library/Android/sdk` fallback), `apksigner`, and `aapt2` (`build-tools/35.0.0` or latest `35.*`+ in SDK). Fail fast with actionable diagnostic if missing.
  3. **External Keystore Management (`$HOME/.openmechanic/`):**
     - `mkdir -p "$HOME/.openmechanic" && chmod 700 "$HOME/.openmechanic"`
     - `KEYSTORE_PATH="${OPENMECHANIC_KEYSTORE_PATH:-$HOME/.openmechanic/android-release.keystore}"`
     - `CREDS_FILE="$HOME/.openmechanic/keystore.properties"`
     - If `$KEYSTORE_PATH` does **not** exist:
       - Resolve `KEYSTORE_PASSWORD`, `KEY_PASSWORD`, `KEY_ALIAS` (`openmechanic`) from env vars or generate random hex passwords via `openssl rand -hex 16`, persist to `$CREDS_FILE` (`chmod 600`), and run JDK 21 `keytool -genkeypair -v -keystore "$KEYSTORE_PATH" -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 10000 -alias "$KEY_ALIAS" -dname "CN=OpenMechanic, OU=Engineering, O=OpenMechanic, L=San Francisco, ST=CA, C=US"`.
     - If `$KEYSTORE_PATH` **already exists**, **never overwrite** it; read credentials from env vars or `$CREDS_FILE` (preserving upgrade signature continuity across releases).
  4. Run Gradle inside `apps/android/`:
     `./gradlew --no-daemon testReleaseUnitTest assembleRelease -POPENMECHANIC_SERVER_URL="$SERVER_URL" -POPENMECHANIC_KEYSTORE_PATH="$KEYSTORE_PATH" ...`
  5. Copy `apps/android/app/build/outputs/apk/release/app-release.apk` to `$OUT_DIR/$APK_NAME` (and compute `shasum -a 256`).
  6. Run mandatory verification gates:
     - `"$APKSIGNER" verify --verbose --print-certs "$APK_OUT"` (must exit `0` and confirm v2/v3 signature).
     - `"$AAPT2" dump badging "$APK_OUT"` (assert `package: name='com.openmechanic.app'`, `sdkVersion:'26'`, `targetSdkVersion:'35'`, `application-label:'OpenMechanic'`, `android.permission.INTERNET`, `android.permission.CAMERA`).

---

## 4. Disjoint Stage 2 Ownership, Stage 3 Verification & Gate 2 Criteria

### 4.1 Disjoint Stage 2 Ownership Map
Every Stage 2 worker has a **strictly disjoint** file write scope:

| Stage 2 Worker | Exclusive Write Scope | Must NOT Touch |
| :--- | :--- | :--- |
| **`design-system-owner`** | `apps/web/src/app/page.tsx`, `apps/web/src/components/ui/DriverAppShell.tsx` | `apps/android/**`, `scripts/**`, `.gitignore`, `apps/api/**`, `packages/**`, `tests/**` |
| **`android-builder`** | `apps/android/**` (excluding `package.json`, which is forbidden) | `apps/web/**`, `apps/api/**`, `packages/**`, `scripts/**`, `.gitignore`, `tests/**` |
| **`release-packager`** | `.gitignore`, `scripts/build-android-apk.sh`, `dist/android/**` (gitignored build output), private `gdrive mutate upload` | `apps/web/**`, `apps/api/**`, `packages/**`, `apps/android/app/src/**`, `tests/**` |
| **`qa-security-verifier`** *(Stage 3)* | `tests/e2e/stage13-v111.spec.ts`, Stage 3 verification screenshots/reports | Production source files (`apps/**`, `packages/**`, `scripts/**`) |

*(Note: `release-packager` runs after `android-builder` completes `apps/android/` so `scripts/build-android-apk.sh` tests, builds, signs, verifies, and privately uploads the finished APK cleanly.)*

### 4.2 Stage 3 Verification Matrix
1. **Web Unified Mode Toggle & Auth E2E (`tests/e2e/stage13-v111.spec.ts` — `Z51`):**
   - **Default `Shop Staff` Mode:** Visit `/` $\to$ assert `login-mode-toggle`, `login-mode-staff` (`aria-pressed="true"`), `login-mode-driver` (`aria-pressed="false"`), `book-service-online-cta`, `driver-app-cta`, and `demo-*-login` are all visible.
   - **Query Sync & `Customer / Driver` Isolation:** Click `login-mode-driver` $\to$ assert URL updates to `/?mode=driver`, `driver-mode-directory-btn`, `driver-mode-diagnose-btn`, `driver-mode-book-btn`, `driver-mode-token-input`, `driver-mode-token-submit` are visible, and `demo-advisor-login`, `demo-tech-login`, `demo-owner-login`, `setup-wizard-banner`, `driver-app-card`, and `"Open Counter"` / `"Open Bay PWA"` have `count() === 0`.
   - **Direct `/?mode=driver` Load + Approval Code Flow:** Navigate directly to `/?mode=driver`, enter seeded portal token (`shopA_valid_portal_token_256bit_entropy_seed_value` and test full-URL paste extraction), submit `driver-mode-token-submit`, assert navigation to `/approve/...`.
   - **Bidirectional Return (`DriverAppShell`):** Click `driver-mode-directory-btn` $\to$ `/drivers`, click `driver-switch-to-staff` $\to$ assert navigation to `/?mode=staff` and `Shop Staff` mode restored.
   - **Role-Aware Email/Password Sign-In:** Sign in via the email/password form as `tech@shopa.local` $\to$ assert redirect to `/bay`; sign out, sign in via email/password form as `advisor@shopa.local` $\to$ assert redirect to `/counter`.
   - **Viewport & Dual-Theme Accessibility Sweep:** Assert `0px` horizontal overflow and `0` `axe-core` `color-contrast` violations across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes on `/` (`staff` and `driver` modes) and `/drivers`.
2. **Full 12-Spec + `Z51` E2E Regression:**
   - Run all existing Playwright specs (`stage3-v11.spec.ts`, `stage3-visual-qa.spec.ts`, `stage4-v12.spec.ts`, `stage5-v13.spec.ts`, `stage6-v14.spec.ts`, `stage7-v15.spec.ts`, `stage8-v16.spec.ts`, `stage9-v17.spec.ts`, `stage10-v18.spec.ts`, `stage11-v19.spec.ts`, `stage12-v110.spec.ts`) **plus** `stage13-v111.spec.ts` with zero regressions.
3. **Android Unit, Build, Signing & Manifest Verification:**
   - `./gradlew --no-daemon testReleaseUnitTest` passes 100% of `ServerUrlValidatorTest.kt`.
   - `scripts/build-android-apk.sh` produces signed release APK, passes `apksigner verify --verbose --print-certs`, and passes `aapt2 dump badging` (`com.openmechanic.app`, `minSdkVersion 26`, `targetSdkVersion 35`, `INTERNET`, `CAMERA`).
4. **Monorepo & Workspace Cleanliness:**
   - `! test -f apps/android/package.json`
   - `pnpm -r list --depth -1` reports strictly 9 packages.
   - `pnpm typecheck`, `pnpm build`, and `pnpm test` pass cleanly.
5. **Optional `Medium_Phone` Emulator Smoke & Screenshot:**
   - If emulator AVD `Medium_Phone_API_37.0` boots cleanly with `adb reverse tcp:3000 tcp:3000` (pointing at running OpenMechanic web/API), `adb install -r <apk>`, `adb shell am start -n com.openmechanic.app/.MainActivity`, verify WebView loads `/` (`Shop Staff` + toggle visible) without crash (`logcat` clean) and capture `adb exec-out screencap -p` evidence.

### 4.3 Gate 2 & Private Google Drive Distribution Acceptance Criteria
V1.11 Gate 2 passes **only when all** of the following are verified with concrete tool outputs:
1. **`DEBRAND_CLEAN`:** `rg -rn -i "genuine" apps/web/src apps/api/src apps/android` returns **zero** matches.
2. **Zero Secrets / Zero Keystore in Git:** `git status` shows zero `.apk`, `.aab`, `.keystore`, `.jks`, `.gradle/`, or `local.properties` files tracked or untracked inside the working tree; keystore resides strictly at `$HOME/.openmechanic/android-release.keystore` (`0700` dir).
3. **9/9 Monorepo Clean:** `pnpm -r list --depth -1` lists 9 packages; `pnpm typecheck && pnpm build` exit `0`.
4. **All Tests Green:** `ServerUrlValidatorTest.kt` JUnit suite + `stage3`–`stage13` E2E + `axe-core` + `1440px`/`720px`/`344px` overflow sweeps pass `100%`.
5. **Signed & Verified Release APK:** `apksigner verify --verbose --print-certs` and `aapt2 dump badging` pass on the final APK.
6. **Private Google Drive Upload Only:** `gdrive mutate upload <apk-path>` succeeds, returning the private Drive file ID/URL, and **`gdrive mutate share --type anyone` is NEVER executed** (permissions remain strictly private to the owner's Google Drive account).
