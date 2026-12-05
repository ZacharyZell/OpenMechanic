# OpenMechanic V1.28 (`v0.28.0` / `Z73`) Architectural & UX Specification: Zero-Config Mobile Access, Permanent HTTPS & iOS Ready

> **Owner:** V1.28 Architect (`@v128-architect`)  
> **Target Release:** OpenMechanic V1.28 (`v0.28.0` — UI Milestone `Z73`)  
> **Primary Research Source:** [25-zero-config-mobile-ios-https.md](file:///Users/zacharyzell/OpenMechanic/docs/research/25-zero-config-mobile-ios-https.md)  
> **Key Baseline References:**
> - [server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts), [config.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/config.ts), [routes/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/auth.ts), [routes/setup.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/setup.ts), [routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts)
> - [build.gradle.kts](file:///Users/zacharyzell/OpenMechanic/apps/android/app/build.gradle.kts), [DeviceSetupState.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt), [MainActivity.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt), [ServerUrlValidator.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/ServerUrlValidator.kt), [strings.xml](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/res/values/strings.xml), [DeviceSetupStateTest.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt)
> - [layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/layout.tsx), [manifest.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/manifest.ts), [globals.css](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/globals.css), [page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/page.tsx), [AppTopBar.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/ui/AppTopBar.tsx), [QrCodeSvg.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/ui/QrCodeSvg.tsx), [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [platform.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/platform.ts)
> - [stage7-v15.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage7-v15.spec.ts), [stage11-v19.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage11-v19.spec.ts), [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts), [stage29-v127.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage29-v127.spec.ts)

---

## 1. Executive Summary & Architectural Goals

OpenMechanic V1.28 (`v0.28.0` / `Z73`) makes remote & mobile shop access zero-configuration over permanent HTTPS (e.g. Cloudflare Tunnel) while preserving simultaneous plain-HTTP access on the shop Mac (`http://127.0.0.1:3100`) and local LAN tablets (`http://<LAN_IP>:3100`), plus first-class iOS Safari & Standalone PWA readiness:

1. **Reverse-Proxy-Aware HTTPS/HTTP Session Cookies (`apps/api/**`):**
   - Enable `trustProxy: true` in Fastify (`server.ts`) so `request.protocol` and `request.ip` honor `X-Forwarded-Proto` / `X-Forwarded-For` behind Cloudflare Tunnel and Next.js `/api/v1/:path*` rewrites.
   - Replace static `config.appOrigin.startsWith('https://')` cookie `Secure` calculation with per-request `isRequestHttps(request, config)` across all `setSessionCookie` and `clearSessionCookie` call sites. Public HTTPS logins receive `Secure; HttpOnly; SameSite=Lax; Max-Age=604800`, while local plain-HTTP logins on `127.0.0.1:3100` / `<LAN_IP>:3100` receive usable non-`Secure` cookies even when `APP_ORIGIN=https://shop.example.com`.
   - Fix `GET /v1/shop/network-info` so `https://` `appOrigin` does not produce invalid `https://<LAN_IP>` URLs and defaults `primary_origin` to the permanent HTTPS `appOrigin`.
2. **Android Zero-Config Auto-Launch & Stale IP Auto-Migration (`apps/android/**`):**
   - When an APK is compiled with a non-loopback `BuildConfig.DEFAULT_SERVER_URL` (e.g. `https://shop.example.com`), fresh installs auto-complete setup (`setupCompleted = true`, `setupVersion = CURRENT_SETUP_VERSION`) and launch straight into login (`/?mode=staff`).
   - In-place APK upgrades automatically migrate stale loopback or private LAN HTTP URLs (`http://<LAN_IP>:3000`) to the new `https://` default and track `KEY_LAST_BUILD_DEFAULT_URL`, while **preserving** user-customized `https://` URLs and keeping the 3-step Setup Wizard intact for generic loopback builds (`http://127.0.0.1:3000`).
   - Clean up the native shell header (`Shop Staff / Bay` / `Driver Companion` instead of raw URL when using the configured default), keep `⚙ Setup` accessible, provide a friendly reconnect overlay (`Retry` primary, `Server Settings (Advanced)` secondary), and bump `versionCode = 12800`, `versionName = "1.28.0"`.
3. **iOS Safari Standalone PWA Polish, Install Hint & Counter Mobile Access QR Card (`apps/web/**`):**
   - Polish `CounterShell.tsx` (`safe-pt` on `counter-topbar` and mobile drawer `<aside>`, `safe-pb` on mobile drawer and persistent `<footer>`) and `AppTopBar.tsx` (`safe-px` / drawer `safe-pb`) for iPhone notch / Dynamic Island / home-indicator clearance.
   - Extract the zero-dependency, zero-external-call ISO/IEC 18004 QR encoder into pure TypeScript `apps/web/src/lib/qr-svg.ts` (tested in `apps/web/tests/qr-svg.test.ts`, discovered directly by `apps/web/package.json`'s `vitest run --passWithNoTests`) and wire `QrCodeSvg.tsx` to use it without duplicating math.
   - Add dismissible (`localStorage`) `IosInstallHint` (`apps/web/src/components/mobile/IosInstallHint.tsx`) + `"Install on iPhone or Android"` modal on `apps/web/src/app/page.tsx`.
   - Add `MobileAccessSettingsCard` (`apps/web/src/components/counter/MobileAccessSettingsCard.tsx`) inside the General (`profile`) tab of `/counter/settings` (rendering offline SVG QRs for Staff Sign-In `/`, Bay `/bay`, and Booking `/book/<slug>` + iOS/Android guides) while leaving `settings-tab-integrations` (`MechanicProfilesSettingsSection`) and `settings-tab-bay_qr` (`z26-bay-qr`) 100% intact.

---

## 2. Non-Negotiable Hard Invariants & Ownership Boundaries

### 2.1 Hard Invariants (Zero-Regression Guarantees)

1. **Zero Database or Contract Enum Changes (`0` diff lines):**
   - `seedTwoShops()` in [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST remain at **0 diff lines**.
   - `packages/contracts/src/enums.ts` MUST remain at **0 diff lines**.
   - V1.28 requires zero SQL migrations (`packages/db/**` untouched).
2. **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:**
   - Zero occurrences of prohibited legacy brand names or hardcoded secrets/tokens.
   - **Strict Privacy / Tunnel Security Rule:** NEVER write any personal domain names, Cloudflare Tunnel IDs/tokens, or private LAN IP addresses (other than RFC 5737 / generic documentation placeholders such as `https://shop.example.com` or existing test/hint strings like `192.168.1.50`) in any git-tracked source, test, or doc file.
3. **Next.js Client Bundler Invariant (`ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`):**
   - All client components (`'use client'`), including `IosInstallHint.tsx`, `MobileAccessSettingsCard.tsx`, `page.tsx`, and `settings/page.tsx`, MUST ONLY use **`import type`** from `@openmechanic/contracts`.
4. **`CounterShell` Simple Mode (`1280×800`) & Settings Tab Compatibility:**
   - `CounterShell` Simple mode `primaryLinks.length` MUST remain **`<= 10`** (verified in `stage27-v125.spec.ts` / `stage29-v127.spec.ts`). Do NOT add any new link to `primaryLinks`.
   - `settings-tab-integrations` in `apps/web/src/app/(counter)/counter/settings/page.tsx` MUST continue to render `MechanicProfilesSettingsSection` (`data-testid="settings-mechanic-profiles"`) and `Add Shop Location` untouched (`stage11-v19.spec.ts:579-580`).
   - `settings-tab-bay_qr` (`data-testid="z26-bay-qr"`, `qr-code-bay`, `qr-code-booking`) MUST remain intact (`stage7-v15.spec.ts:416-456`).
5. **Android Backward-Compatibility Invariant:**
   - Preserve all existing public method/property signatures in `DeviceSetupState` (`parseDeviceSetupMode`, `normalizeLanServerUrl`, `resolveDefaultServerUrl`, `shouldShowWizardOnLaunch`, `clampWizardStep`, `canAdvanceFromStep`, `nextStep`, `previousStep`, `buildLaunchUrl`, `buildHealthCheckUrl`, `loadSnapshot(prefs, buildDefaultUrl = FALLBACK_SERVER_URL)`, `saveCompletedSetup`, `saveServerUrl`) so all existing assertions in `DeviceSetupStateTest.kt` and `ServerUrlValidatorTest.kt` pass without relaxation.
   - `isLoopbackHost` MUST include `"10.0.2.2"` (Android emulator host loopback alias) alongside `"127.0.0.1"`, `"127.*"`, `"localhost"`, `"::1"`, `"[::1]"` so `DeviceSetupStateTest.sharedPreferencesHelpers_loadPersistAndSanitizeSnapshot` (`loadSnapshot(prefs, "http://10.0.2.2:3000/")` -> `setupCompleted == false`) stays 100% green.

### 2.2 Disjoint Stage 2 File Ownership Boundaries

| Agent / Stage | Exclusive File Ownership | Forbidden Paths |
| :--- | :--- | :--- |
| **`api-builder`** | `apps/api/src/server.ts`, `apps/api/src/auth.ts`, `apps/api/src/routes/auth.ts`, `apps/api/src/routes/setup.ts`, `apps/api/src/routes/settings.ts`, `apps/api/tests/v128.test.ts` | `apps/android/**`, `apps/web/**`, `packages/**`, `tests/e2e/**` |
| **`android-builder`** | `apps/android/app/build.gradle.kts`, `apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt`, `apps/android/app/src/main/java/com/openmechanic/app/MainActivity.kt`, `apps/android/app/src/main/res/values/strings.xml`, `apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt` | `apps/api/**`, `apps/web/**`, `packages/**`, `tests/e2e/**` |
| **`web-mobile-builder`** | `apps/web/src/lib/qr-svg.ts`, `apps/web/tests/qr-svg.test.ts`, `apps/web/src/components/ui/QrCodeSvg.tsx`, `apps/web/src/components/ui/AppTopBar.tsx`, `apps/web/src/components/counter/CounterShell.tsx`, `apps/web/src/components/mobile/IosInstallHint.tsx`, `apps/web/src/components/counter/MobileAccessSettingsCard.tsx`, `apps/web/src/app/page.tsx`, `apps/web/src/app/(counter)/counter/settings/page.tsx`, `apps/web/src/app/layout.tsx` | `apps/api/**`, `apps/android/**`, `packages/**`, `tests/e2e/**` |
| **`v128-qa-verifier`** | `tests/e2e/stage30-v128.spec.ts`, `docs/screenshots/Z73-*.png` | Production files unless routing a verified fix |

---

## 3. Detailed Design: Track 1 — API Reverse-Proxy HTTPS/HTTP Cookie Support (`apps/api/**`)

### 3.1 `apps/api/src/server.ts`
1. **Enable `trustProxy: true` in Fastify (`L110-117`):**
   ```ts
   const app = Fastify({
     trustProxy: true,
     logger: options.logger ?? false,
     bodyLimit: 55 * 1024 * 1024,
     rewriteUrl: (req) => {
       const url = req.url ?? '/';
       return url.startsWith('/api/v1/') ? url.slice(4) : url;
     },
   });
   ```
   - Allows `request.protocol` to honor `X-Forwarded-Proto` and `request.ip` to honor `X-Forwarded-For` when running on `127.0.0.1:4100` behind Next.js + Cloudflare Tunnel (fixing PIN rate-limit IP bucketing and `audit_logs.ip_address`).
2. **Pass `ctx.config, request` to `clearSessionCookie` in `preHandler` (`L286`):**
   ```ts
   clearSessionCookie(reply, ctx.config, request);
   ```

### 3.2 `apps/api/src/auth.ts`
1. **Header Helper & `isRequestHttps(request, config)`:**
   Add a small private `firstHeaderValue(raw: string | string[] | undefined): string | undefined` helper that extracts the first non-empty string, splits comma-separated proxy lists (`split(',')[0]`), trims, and lowercases.
   Implement `export function isRequestHttps(request: FastifyRequest | undefined, config: ApiConfig): boolean`:
   - **Step 1 (No `request` provided):** If `!request`, return `config.appOrigin.startsWith('https://')`.
   - **Step 2 (`x-forwarded-proto`):**
     - `const xfProto = firstHeaderValue(request.headers['x-forwarded-proto']);`
     - If `xfProto === 'https'` → return `true`.
     - If `xfProto === 'http'` → return `false`.
   - **Step 3 (`cf-visitor`):**
     - Read raw `request.headers['cf-visitor']` (string or first element of `string[]`).
     - Parse safely inside `try { ... } catch {}`:
       - If `parsed?.scheme?.toLowerCase() === 'https'` → return `true`.
       - If `parsed?.scheme?.toLowerCase() === 'http'` → return `false`.
   - **Step 4 (`request.protocol`):**
     - If `request.protocol?.toLowerCase() === 'https'` → return `true`.
   - **Step 5 (`origin` / `referer`):**
     - `const origin = firstHeaderValue(request.headers.origin);`
     - If `origin?.startsWith('https://')` → return `true`.
     - If `origin?.startsWith('http://')` → return `false`.
     - `const referer = firstHeaderValue(request.headers.referer);`
     - If `referer?.startsWith('https://')` → return `true`.
     - If `referer?.startsWith('http://')` → return `false`.
   - **Step 6 (Present `request` with no HTTPS signal):** Return `false`.
     - *Rationale:* When `APP_ORIGIN=https://shop.example.com`, a local browser/tablet logging in at `http://127.0.0.1:3100` or `http://<LAN_IP>:3100` through Next.js rewrites sends `http://` `origin`/`referer` and no `x-forwarded-proto`/`cf-visitor`. Returning `false` prevents browsers from silently dropping `Secure` cookies over plain local HTTP while all Cloudflare Tunnel requests (`x-forwarded-proto: https`, `cf-visitor: {"scheme":"https"}`) receive `Secure`.
2. **Update `setSessionCookie` (`L173-187`) & `clearSessionCookie` (`L189-191`):**
   ```ts
   export function setSessionCookie(
     reply: FastifyReply,
     session: Omit<AuthSession, 'exp'>,
     config: ApiConfig,
     request?: FastifyRequest,
   ): string {
     const token = signSessionToken(session, config.sessionSecret);
     reply.setCookie(SESSION_COOKIE_NAME, token, {
       httpOnly: true,
       sameSite: 'lax',
       secure: isRequestHttps(request, config),
       path: '/',
       maxAge: SESSION_TTL_SEC,
     });
     return token;
   }

   export function clearSessionCookie(
     reply: FastifyReply,
     config?: ApiConfig,
     request?: FastifyRequest,
   ): void {
     const secure = config ? isRequestHttps(request, config) : false;
     reply.clearCookie(SESSION_COOKIE_NAME, {
       path: '/',
       httpOnly: true,
       sameSite: 'lax',
       secure,
     });
   }
   ```

### 3.3 Route Call Sites (`routes/auth.ts`, `routes/setup.ts`) & `routes/settings.ts`
1. **`apps/api/src/routes/auth.ts`:** Pass `request` as the 4th argument to all 5 `setSessionCookie` calls:
   - `POST /v1/auth/login` (`L193`)
   - `POST /v1/auth/pin-login` (`L317`)
   - `POST /v1/auth/switch-shop` (`L448`)
   - `POST /v1/auth/change-password` (`L540`)
   - `POST /v1/public/invites/:token/accept` (`L758`)
   - Update `POST /v1/auth/logout` (`L362-363`) from `_request` to `request` and call `clearSessionCookie(reply, ctx.config, request)`.
2. **`apps/api/src/routes/setup.ts`:** Pass `request` as the 4th argument to `setSessionCookie` in `POST /v1/public/bootstrap` (`L164`).
3. **`apps/api/src/routes/settings.ts` (`GET /v1/shop/network-info`, `L540-609`):**
   - Separate `appOrigin` parsing from LAN HTTP URL construction:
     - `appIsHttps = appOrigin.startsWith('https://')`
     - LAN interface entries (`lanEntries`) always use local HTTP (`scheme = appIsHttps ? 'http:' : parsedScheme`, `lanPort = appIsHttps ? (process.env.WEB_PORT?.trim() || '3100') : parsedPort || '3100'`) so LAN IPs never advertise uncertified `https://<LAN_IP>` URLs.
     - `primaryOrigin`: when `appIsHttps` (or non-loopback `appOrigin`), set `primaryOrigin = appOrigin` so `primary_urls` (`bay_url`, `counter_url`, `booking_url`) default to the permanent HTTPS domain; otherwise preserve `lanEntries[0]?.origin ?? appOrigin` for pure-local HTTP compatibility (`v15.test.ts` remains green).

### 3.4 API Unit & Integration Tests (`apps/api/tests/v128.test.ts`)
Create `apps/api/tests/v128.test.ts` (ephemeral PG17 + `buildApp` configured with `APP_ORIGIN: 'https://shop.example.com'`):
1. **Unit tests for `isRequestHttps(request, config)`:**
   - `request = undefined` falls back to `config.appOrigin.startsWith('https://')` (`true` for `https://shop.example.com`, `false` for `http://127.0.0.1:3100`).
   - `x-forwarded-proto: https` (and `'https, http'`) → `true`; `x-forwarded-proto: http` → `false` even with `APP_ORIGIN=https://shop.example.com`.
   - `cf-visitor: '{"scheme":"https"}'` → `true`; `cf-visitor: '{"scheme":"http"}'` → `false`; malformed JSON falls through safely.
   - `request.protocol === 'https'` → `true`.
   - `origin: 'https://shop.example.com'` / `referer: 'https://shop.example.com/bay'` → `true`; `origin: 'http://127.0.0.1:3100'` → `false` even with `APP_ORIGIN=https://shop.example.com`.
2. **Integration tests via `app.inject` (with `APP_ORIGIN: 'https://shop.example.com'`):**
   - `POST /v1/auth/login` with `x-forwarded-proto: https` sets `om_session` with `HttpOnly`, `SameSite=Lax`, and `Secure`.
   - `POST /v1/auth/login` with `cf-visitor: '{"scheme":"https"}'` sets `om_session` with `Secure`.
   - `POST /v1/auth/login` over plain local HTTP (`origin: 'http://127.0.0.1:3100'`, no HTTPS proxy headers) sets `om_session` **without** `Secure` despite `APP_ORIGIN=https://shop.example.com`.
   - `POST /v1/auth/pin-login`, `POST /v1/auth/switch-shop`, `POST /v1/auth/change-password`, `POST /v1/public/invites/:token/accept`, and `POST /v1/public/bootstrap` (tested on a clean uninitialized instance or dedicated test case) all honor HTTPS vs plain HTTP per-request.
   - `POST /v1/auth/logout` returns `Set-Cookie` clearing `om_session` with `; Secure` when `x-forwarded-proto: https` and without `Secure` over plain HTTP.
   - `trustProxy: true`: `POST /v1/auth/pin-login` / `POST /v1/auth/login` behind `x-forwarded-for: 203.0.113.42` honors client IP in `request.ip` / `audit_logs.ip_address`.
   - `GET /v1/shop/network-info` with `APP_ORIGIN=https://shop.example.com`: `primary_origin === 'https://shop.example.com'` and all `lan_urls` entries use `http://` (never `https://<LAN_IP>`).

---

## 4. Detailed Design: Track 2 — Android Zero-Config Auto-Launch & Stale IP Migration (`apps/android/**`)

### 4.1 `DeviceSetupState.kt` (`apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt`)

1. **Add Constant & Friendly Display Subtitle:**
   - Add `const val KEY_LAST_BUILD_DEFAULT_URL = "last_build_default_url"` alongside existing `KEY_*` constants.
   - Add `val displaySubtitle: String` on `DeviceSetupMode` (`"Shop Staff / Bay"` for `SHOP_STAFF_BAY`, `"Driver Companion"` for `DRIVER_COMPANION`) while preserving `storageValue`, `initialPath`, `shortLabel`, `title`, and `subtitle`.
2. **Host Classification Helpers:**
   ```kotlin
   private fun extractHost(urlOrHost: String?): String? {
       val raw = urlOrHost?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: return null
       return if (raw.contains("://")) {
           try {
               URI(raw).host?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }
           } catch (_: Exception) {
               null
           }
       } else {
           raw.removePrefix("[").removeSuffix("]")
       }
   }

   fun isLoopbackHost(host: String?): Boolean {
       val h = extractHost(host) ?: return false
       return h == "localhost" ||
           h == "127.0.0.1" ||
           h.startsWith("127.") ||
           h == "::1" ||
           h == "10.0.2.2" // Android emulator host loopback alias
   }

   fun isPrivateLanHost(host: String?): Boolean {
       val h = extractHost(host) ?: return false
       if (isLoopbackHost(h)) return false
       if (h.endsWith(".local")) return true
       if (!h.contains('.')) return true // single-label local hostname

       val parts = h.split('.')
       if (parts.size == 4) {
           val o1 = parts[0].toIntOrNull()
           val o2 = parts[1].toIntOrNull()
           val o3 = parts[2].toIntOrNull()
           val o4 = parts[3].toIntOrNull()
           if (o1 != null && o2 != null && o3 != null && o4 != null &&
               o1 in 0..255 && o2 in 0..255 && o3 in 0..255 && o4 in 0..255
           ) {
               if (o1 == 10) return true
               if (o1 == 172 && o2 in 16..31) return true
               if (o1 == 192 && o2 == 168) return true
               if (o1 == 169 && o2 == 254) return true
           }
       }
       return false
   }

   fun isConfiguredBuildDefaultUrl(buildDefaultUrl: String?): Boolean {
       val normalized = normalizeLanServerUrl(buildDefaultUrl) ?: return false
       val host = extractHost(normalized) ?: return false
       return !isLoopbackHost(host)
   }
   ```
3. **Auto-Migration in `loadSnapshot(prefs: SharedPreferences, buildDefaultUrl: String? = FALLBACK_SERVER_URL): DeviceSetupSnapshot`:**
   - Normalize `normalizedBuildDefault = normalizeLanServerUrl(buildDefaultUrl)`.
   - Compute `isConfiguredDefault = isConfiguredBuildDefaultUrl(normalizedBuildDefault)`.
   - Read existing `om_prefs`:
     - `var setupCompleted = prefs.getBoolean(KEY_SETUP_COMPLETED, false)`
     - `var setupVersion = prefs.getInt(KEY_SETUP_VERSION, 0)`
     - `val mode = parseDeviceSetupMode(prefs.getString(KEY_DEVICE_MODE, null))`
     - `val rawSavedUrl = normalizeLanServerUrl(prefs.getString(KEY_SERVER_URL, null))`
     - `val lastBuildDefault = normalizeLanServerUrl(prefs.getString(KEY_LAST_BUILD_DEFAULT_URL, null))`
   - **Branch A (`isConfiguredDefault && normalizedBuildDefault != null`):**
     - Determine `savedHost = extractHost(rawSavedUrl)`.
     - Determine `shouldMigrateUrl`:
       1. `rawSavedUrl == null` (missing or corrupted stored URL)
       2. `lastBuildDefault != null && rawSavedUrl == lastBuildDefault && rawSavedUrl != normalizedBuildDefault` (user was on previous build's baked default, so follow the new build default)
       3. `normalizedBuildDefault.startsWith("https://") && rawSavedUrl != normalizedBuildDefault && (isLoopbackHost(savedHost) || isPrivateLanHost(savedHost))` (stale loopback or private LAN HTTP URL auto-migrates when upgrading to permanent `https://`)
     - Determine `resolvedUrl = if (shouldMigrateUrl) normalizedBuildDefault else rawSavedUrl!!`.
     - If `!setupCompleted || setupVersion < CURRENT_SETUP_VERSION || shouldMigrateUrl || lastBuildDefault != normalizedBuildDefault`:
       - Mark `setupCompleted = true`, `setupVersion = maxOf(setupVersion, CURRENT_SETUP_VERSION)`.
       - Persist atomically in `prefs.edit()`:
         - `putBoolean(KEY_SETUP_COMPLETED, true)`
         - `putInt(KEY_SETUP_VERSION, setupVersion)`
         - `putString(KEY_DEVICE_MODE, mode.storageValue)`
         - `putString(KEY_SERVER_URL, resolvedUrl)`
         - `putString(KEY_LAST_BUILD_DEFAULT_URL, normalizedBuildDefault)`
         - `.apply()`
     - **Note on user-customized `https://` URLs:** If `rawSavedUrl` is e.g. `"https://custom-shop.example.com"` and `lastBuildDefault` was `"https://shop.example.com"`, then `rawSavedUrl != lastBuildDefault`, `!isLoopbackHost`, and `!isPrivateLanHost`, so `shouldMigrateUrl == false` and `resolvedUrl` remains `"https://custom-shop.example.com"`!
   - **Branch B (`!isConfiguredDefault`, e.g. generic `http://127.0.0.1:3000` or `http://10.0.2.2:3000`):**
     - Preserve existing behavior verbatim:
       - `val savedUrl = rawSavedUrl ?: resolveDefaultServerUrl(buildDefaultUrl)`
       - Do NOT force `setupCompleted = true` (fresh install stays `setupCompleted = false`, `setupVersion = 0`, opening the 3-step Setup Wizard).
       - Return `DeviceSetupSnapshot(setupCompleted, setupVersion, mode, savedUrl)`.

### 4.2 `MainActivity.kt` & `strings.xml` & `build.gradle.kts`

1. **Auto-Launch Straight Into Login (`MainActivity.kt`):**
   - `onCreate()` already calls `DeviceSetupState.loadSnapshot(prefs(), BuildConfig.DEFAULT_SERVER_URL)` and only opens the wizard when `DeviceSetupState.shouldShowWizardOnLaunch(activeSetupCompleted, activeSetupVersion)` is `true` (`L272`). Because `loadSnapshot` sets `setupCompleted = true` and `setupVersion = CURRENT_SETUP_VERSION` for configured builds, fresh installs and upgraded installs launch straight into `loadActiveServer()` (`<serverUrl>/?mode=staff`).
2. **Clean Non-Technical Header Subtitle (`MainActivity.kt:1545-1558`):**
   - In `updateServerSubtitle()`:
     - Compute `configuredDefault = DeviceSetupState.normalizeLanServerUrl(BuildConfig.DEFAULT_SERVER_URL)`.
     - Compute `usingConfiguredDefault = DeviceSetupState.isConfiguredBuildDefaultUrl(configuredDefault) && activeServerUrl == configuredDefault`.
     - If `activeSetupCompleted && usingConfiguredDefault`:
       `serverSubtitleView.text = activeDeviceMode.displaySubtitle` (`"Shop Staff / Bay"` or `"Driver Companion"` — clean, non-technical, no raw URL).
     - Else if `activeSetupCompleted`:
       `serverSubtitleView.text = "${activeDeviceMode.shortLabel} \u00b7 $hostPort"`.
     - Else:
       `serverSubtitleView.text = "Setup \u00b7 $hostPort"`.
3. **Header Setup Button & Friendly Reconnect Overlay (`strings.xml` & `MainActivity.kt`):**
   - Keep `<string name="header_setup_label">\u2699 Setup</string>` (clean, accessible).
   - Update `<string name="error_open_settings">Server Settings (Advanced)</string>` (was `"Device Setup Wizard"`), keeping `<string name="error_retry">Retry</string>` as the primary button on `errorOverlay`.
   - In `onReceivedError` (`L1312-1315`), show a friendly message when `usingConfiguredDefault` is true:
     `"Unable to reach the shop server. Check Wi-Fi or cellular connection and tap Retry."` (and keep `($activeServerUrl)` detail when custom/local server is active).
4. **Version Bump (`apps/android/app/build.gradle.kts:45-46`):**
   - `versionCode = 12800`
   - `versionName = "1.28.0"`
5. **Expanded Unit Tests (`apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt`):**
   - Keep all existing tests untouched and passing.
   - Add tests for:
     - `isLoopbackHost` (`127.0.0.1`, `127.0.1.1`, `localhost`, `::1`, `[::1]`, `10.0.2.2` vs `192.168.1.50`, `shop.example.com`).
     - `isPrivateLanHost` (`10.0.0.5`, `172.16.0.1`, `172.31.255.254`, `192.168.1.50`, `169.254.1.10`, `shop.local`, `shopserver` vs `172.32.0.1`, `8.8.8.8`, `shop.example.com`).
     - `isConfiguredBuildDefaultUrl` (`false` for loopback/null/invalid; `true` for `https://shop.example.com` and `http://192.168.1.50:3000`).
     - Zero-config fresh install with `https://shop.example.com`: `setupCompleted == true`, `setupVersion == CURRENT_SETUP_VERSION`, `shouldShowWizardOnLaunch == false`, `serverUrl == "https://shop.example.com"`, `KEY_LAST_BUILD_DEFAULT_URL == "https://shop.example.com"`.
     - Loopback fresh install with `http://127.0.0.1:3000`: `setupCompleted == false`, `shouldShowWizardOnLaunch == true`.
     - Stale LAN IP migration (`savedUrl = "http://192.168.1.50:3000"`, `setupCompleted = true`, upgraded to `https://shop.example.com`) -> migrates to `"https://shop.example.com"`.
     - Stale loopback migration (`savedUrl = "http://127.0.0.1:3000"`, `setupCompleted = true`, upgraded to `https://shop.example.com`) -> migrates to `"https://shop.example.com"`.
     - Uncustomized build-default upgrade (`savedUrl == lastBuildDefault == "https://old.example.com"`, upgraded to `"https://new.example.com"`) -> migrates to `"https://new.example.com"`.
     - User-customized HTTPS URL preservation (`savedUrl = "https://custom.example.com"`, `lastBuildDefault = "https://shop.example.com"`, upgraded to `"https://new.example.com"`) -> keeps `"https://custom.example.com"` intact.

---

## 5. Detailed Design: Track 3 — Web iOS Standalone PWA Polish, Install Hint & Counter Mobile Access QR Card (`apps/web/**`)

### 5.1 Web Test Layout Verification
- Checked `apps/web/package.json`: `"test": "vitest run --passWithNoTests"`.
- Checked `apps/web/`: no `vitest.config.ts` or existing `*.test.ts` files exist yet; `apps/web/tsconfig.json` includes `**/*.ts` and `**/*.tsx`.
- Therefore **`apps/web/tests/qr-svg.test.ts`** is automatically discovered by `pnpm --filter @openmechanic/web test` (Vitest default `**/*.{test,spec}.?(c|m)[jt]s?(x)`) AND typechecked by `pnpm --filter @openmechanic/web typecheck` (`tsc --noEmit`).

### 5.2 iOS Standalone Safe-Area Polish (`CounterShell.tsx`, `AppTopBar.tsx`, `layout.tsx`)
1. **`apps/web/src/app/layout.tsx`:** Already configures `viewportFit: 'cover'`, `appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'OpenMechanic' }`, `apple-touch-icon.png` (`180×180`), and `min-h-safe-screen`. Verify zero changes needed (or keep exact existing export).
2. **`apps/web/src/components/ui/AppTopBar.tsx`:**
   - Keep `safe-pt` on `<header>` (`L127`), add `safe-px` to the inner flex row (`L134`) for iPhone landscape notch clearance, and add `safe-pb` to the mobile navigation drawer container (`L266`) so drawer items clear the home indicator on iOS standalone.
3. **`apps/web/src/components/counter/CounterShell.tsx`:**
   - **`counter-topbar` (`L972-975`):** Replace fixed `h-[52px]` with `min-h-[52px] safe-pt` so `env(safe-area-inset-top)` expands above the 52px toolbar rather than compressing button hit targets inside `h-[52px]`! (Use an inner wrapper or `py-1.5 min-h-[52px]` so desktop height stays 52px when `safe-area-inset-top` is `0px`, preserving `1280×800` layout metrics).
   - **Mobile Slide-Over Drawer (`L961-966`):** Add `safe-pt safe-pb` to `<aside aria-label="Mobile Counter Sidebar">` so the close button clears the Dynamic Island / status bar and `Backups & Exports` clears the bottom home indicator.
   - **Desktop Sidebar (`L941-950`):** Add `safe-pb` for iPadOS standalone home-indicator clearance.
   - **Persistent Footer (`L1159`):** Add `safe-pb` to `<footer>` so footer shortcuts/status clear the bottom home indicator.
   - **Invariant Check:** Leave `primaryLinks` (`L476-560`) completely untouched (`<= 10`).

### 5.3 Pure-TS Deterministic QR SVG Module (`apps/web/src/lib/qr-svg.ts` & `QrCodeSvg.tsx` & `apps/web/tests/qr-svg.test.ts`)
1. **`apps/web/src/lib/qr-svg.ts`** (pure TypeScript, zero React/`'use client'`, zero network calls):
   - Extract the ISO/IEC 18004 GF(256) Reed-Solomon Version 1–10 EC Level M encoder currently in `apps/web/src/components/ui/QrCodeSvg.tsx` into `apps/web/src/lib/qr-svg.ts`:
     - `export interface QrMatrixResult { size: number; version: number; modules: boolean[][] }`
     - `export interface QrSvgPathData { matrixSize: number; moduleCount: number; version: number; pathData: string }`
     - `export interface RenderQrSvgOptions { size?: number; label?: string; quietZone?: number; fgColor?: string; bgColor?: string }`
     - `export function encodeQrMatrix(text: string): QrMatrixResult`
     - `export function buildQrSvgPath(value: string, quietZone = 2): QrSvgPathData` (falls back safely to `'https://localhost:3100'` if `value.trim()` is empty).
     - `export function renderQrSvgString(value: string, options?: RenderQrSvgOptions): string` (deterministic self-contained `<svg xmlns="http://www.w3.org/2000/svg" ...>` with XML-escaped `aria-label`, `<rect>`, and `<path>`).
2. **`apps/web/src/components/ui/QrCodeSvg.tsx`:**
   - Import `buildQrSvgPath` from `@/lib/qr-svg` instead of duplicating the encoder logic. Keep all existing props (`value`, `size`, `label`, `className`, `testId`) and `data-testid` / DOM structure identical so `stage7-v15.spec.ts` and `FleetHubClient.tsx` keep passing.
3. **`apps/web/tests/qr-svg.test.ts`:**
   - Verify deterministic output (`renderQrSvgString(url)` called twice produces identical strings).
   - Verify V1 (`21×21`) matrix for short payload and automatic version scaling (e.g. V3+ for `https://shop.example.com/book/genuine-motors`).
   - Verify 3 corner 7×7 finder patterns, row/col 6 timing patterns, and dark module `(4 * version + 9, 8) === true`.
   - Verify `renderQrSvgString` escapes XML special chars (`&`, `<`, `>`, `"`) in `label`, includes `shape-rendering="crispEdges"`, and contains zero external image/script URLs (`qrserver`, `googleapis`, `quickchart`).
   - Verify empty/whitespace fallback never throws.

### 5.4 iOS Safari Install Hint & Home `"Install on iPhone or Android"` Modal
1. **`apps/web/src/components/mobile/IosInstallHint.tsx` (`'use client'`):**
   - Pure UI component (no `@openmechanic/contracts` runtime import).
   - Props:
     ```ts
     export interface IosInstallHintProps {
       forceVisible?: boolean;
       onOpenInstallModal?: () => void;
       className?: string;
       testId?: string;
     }
     ```
   - Storage key: `om.iosInstallHint.dismissed` in `window.localStorage`.
   - In `useEffect` (SSR hydration-safe):
     - Checks `detectPlatform() === 'ios'` and standalone mode (`window.matchMedia?.('(display-mode: standalone)').matches || Boolean((window.navigator as { standalone?: boolean }).standalone)`).
     - Reads `localStorage.getItem('om.iosInstallHint.dismissed') === '1'`.
     - Shows banner when `forceVisible || (platform === 'ios' && !isStandalone && !dismissed)`.
   - Renders:
     - Clear title: `"Add OpenMechanic to Your iPhone / iPad Home Screen"`
     - 3 concise steps: `1. Open in Safari` → `2. Tap Share (↑)` → `3. Tap Add to Home Screen`
     - Optional `"Full Install Guide"` button (if `onOpenInstallModal` supplied, `min-h-[44px]`)
     - Dismiss button (`min-h-[44px] min-w-[44px]`, `data-testid="ios-install-hint-dismiss"`, `aria-label="Dismiss iPhone install hint"`) that sets `localStorage` to `'1'` and hides the banner.
     - Note: Every interactive element `>= 44×44px` and text `>= 12px` (`text-xs` / `text-sm`).
2. **`apps/web/src/app/page.tsx`:**
   - Capture optional browser `beforeinstallprompt` event in state (if supported by Chromium/Android) so Android Chrome users get a 1-tap `"Install Web App"` trigger when available.
   - Render `<IosInstallHint onOpenInstallModal={() => setInstallModalOpen(true)} />` cleanly inside the home main container (visible automatically on non-standalone iOS Safari, unobtrusive on desktop/Android).
   - Inside the `"Install as Cross-Platform App (PWA)"` card (`L1305-1349`), add a prominent `"Install on iPhone or Android"` button (`data-testid="open-install-guide-btn"`, `size="touch"` / `min-h-[44px]`) opening a `<ModalSheet testId="mobile-install-guide-modal" title="Install on iPhone or Android">`:
     - **Tab/Section 1 — iPhone & iPad (iOS Safari):** Always-visible step-by-step Share (`↑`) → Add to Home Screen guide + note that Face ID / Bay PIN keeps Home Screen sign-in instant.
     - **Tab/Section 2 — Android (Phone & Shop Tablet):** 1-tap browser install button (when `beforeinstallprompt` is ready) or `Chrome ⋮ → Install app` instructions, plus Android Shop Companion APK note (`Staff / Bay` + `Driver Companion` + OBD-II & VIN barcode scanner).
     - **Scan from Desktop to Phone:** Offline `<QrCodeSvg value={currentHomeUrl} size={148} testId="install-guide-qr" />` + Copy Link button (`min-h-[44px]`) so an advisor/owner at the counter PC can scan `/` directly onto their iPhone or Android device.

### 5.5 Counter Settings `MobileAccessSettingsCard` (`apps/web/src/components/counter/MobileAccessSettingsCard.tsx` & `settings/page.tsx`)
1. **`apps/web/src/components/counter/MobileAccessSettingsCard.tsx` (`'use client'`):**
   - **Strict Import Guard:** Zero runtime imports from `@openmechanic/contracts` (only `import type` if any; uses `QrCodeSvg` from `@/components/ui`, `copyToClipboard` from `@/lib/platform`, and `type ShopNetworkInfoResponse` from `@/lib/api-client`).
   - Props:
     ```ts
     export interface MobileAccessSettingsCardProps {
       networkInfo: ShopNetworkInfoResponse | null;
       publicSlug?: string | null;
       onNotify?: (message: string) => void;
       onOpenBayQrTab?: () => void;
     }
     ```
   - Origin selection logic:
     - Computes `browserOrigin` (`window.location.origin` on mount, defaulting cleanly on SSR).
     - Computes `configuredHttpsOrigin`: `networkInfo?.app_origin?.startsWith('https://') ? networkInfo.app_origin : browserOrigin?.startsWith('https://') ? browserOrigin : null`.
     - Defaults active origin to `configuredHttpsOrigin ?? browserOrigin ?? networkInfo?.primary_origin ?? 'http://127.0.0.1:3100'`, with toggle buttons (`Permanent HTTPS / Active Origin` vs any `networkInfo.lan_urls` HTTP LAN entries) so shops can switch between their permanent HTTPS URL and local Wi-Fi LAN fallback if needed.
   - Displays (`data-testid="z73-mobile-access-card"`):
     - Status badge: `"Permanent HTTPS Active"` (pass) when active origin starts with `https://`, or `"Local HTTP Mode"` (monitor) when accessed over local HTTP, explaining that camera VIN/DVI & iOS standalone work best over HTTPS.
     - 3 responsive QR cards (`grid-cols-1 md:grid-cols-3`):
       1. **Staff & Phone Login** (`/` — `testId="mobile-access-qr-staff"`)
       2. **Shop Bay Tablet / Phone** (`/bay` — `testId="mobile-access-qr-bay"`)
       3. **Customer Online Booking** (`/book/${slug}` or `/drivers` — `testId="mobile-access-qr-booking"`)
     - Each card includes a `min-h-[44px]` Copy URL button (`data-testid="mobile-access-copy-staff"` / `...-bay` / `...-booking`) and `>= 12px` readable URL text (`break-all`).
     - Includes concise iPhone (`Safari → Share → Add to Home Screen`) & Android (`OpenMechanic APK or Chrome → Install app`) setup callout + `"Open Full Bay QR & LAN Hosts →"` button (`min-h-[44px]`) calling `onOpenBayQrTab`.
2. **Mount in `apps/web/src/app/(counter)/counter/settings/page.tsx`:**
   - In the default **`profile` (General / Shop Profile & BAR)** tab (`L1195`), wrap the tab content in `<div className="flex flex-col gap-4">` and render `<MobileAccessSettingsCard networkInfo={networkInfo} publicSlug={publicSlug} onNotify={setSuccessMsg} onOpenBayQrTab={() => setActiveTab('bay_qr')} />` **outside/below** `<form onSubmit={handleSaveProfile}>` so its buttons never accidentally submit the shop profile form.
   - Leave `settings-tab-integrations` (`MechanicProfilesSettingsSection`, `Add Shop Location`) and `settings-tab-bay_qr` (`z26-bay-qr`) completely intact.

---

## 6. Stage 3 Verification, E2E (`tests/e2e/stage30-v128.spec.ts`) & Visual QA Criteria

### 6.1 Automated Test & Build Gates
1. **Typecheck & Build:** `pnpm typecheck` (`9/9` packages) and `pnpm build` (`9/9` packages).
2. **Web Unit Tests:** `pnpm --filter @openmechanic/web test` running `apps/web/tests/qr-svg.test.ts` (all tests green, zero skipped).
3. **API Unit & Integration Tests:** `pnpm --filter @openmechanic/api test` (including `apps/api/tests/v128.test.ts`, `v15.test.ts`, `v127.test.ts`).
4. **Android Unit Tests & APK Build Verification:**
   - `cd apps/android && ./gradlew --no-daemon :app:testDebugUnitTest` (all existing + new `DeviceSetupStateTest.kt` + `ServerUrlValidatorTest.kt` + `Elm327ProtocolTest.kt` green).
   - Verify `versionCode = 12800` and `versionName = "1.28.0"` in `apps/android/app/build.gradle.kts`, and verify `./gradlew assembleDebug` / `lintDebug` (or release build script check without leaking secrets).
5. **Client Contracts & Hygiene Audits:**
   - Verify **0 diff lines** in `packages/db/src/seed.ts` (`seedTwoShops()`) and `packages/contracts/src/enums.ts`.
   - Verify `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK` across all `'use client'` files in `apps/web/src/`.
   - Verify `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and zero personal domains, Cloudflare Tunnel tokens/IDs, or real private LAN IPs in `git diff`.

### 6.2 Playwright E2E Suite (`tests/e2e/stage30-v128.spec.ts`)
1. **Home `/` & iOS Install Hint + `"Install on iPhone or Android"` Modal:**
   - Emulate iPhone/iOS Safari context (`userAgent: ...iPhone...`, non-standalone) on `/` -> verify `IosInstallHint` (`data-testid="ios-install-hint"`) renders cleanly without hydration errors, dismisses via `ios-install-hint-dismiss`, and stays dismissed after reload (`localStorage`).
   - Click `"Install on iPhone or Android"` (`data-testid="open-install-guide-btn"`) -> verify `mobile-install-guide-modal` opens with iPhone Safari instructions, Android instructions, and offline `<svg>` QR (`install-guide-qr`) with zero external QR image hosts.
   - Verify Light (`daylight`) + Dark (`underlift`) `@axe-core/playwright` (`0` violations), `0px` horizontal overflow at `1440×900`, `720×1024`, `390×844`, `344×740`, `>= 44×44px` tap targets on mobile, `>= 12px` text, and `>= 16px` inputs.
2. **Counter Settings `MobileAccessSettingsCard` & Regression Guards:**
   - Sign in as Shop A Owner/Advisor, navigate to `/counter/settings`.
   - Verify `CounterShell` Simple mode (`1280×800`) has `topLinkCount <= 10` and `scrollHeight <= clientHeight + 2`.
   - Verify `z73-mobile-access-card` renders cleanly in the default General (`profile`) tab with 3 offline inline SVG QRs (`mobile-access-qr-staff`, `mobile-access-qr-bay`, `mobile-access-qr-booking`), Copy URL feedback, and `"Open Full Bay QR & LAN Hosts →"` switching to `settings-tab-bay_qr` (`z26-bay-qr`).
   - Verify `settings-tab-integrations` still renders `settings-mechanic-profiles` and `Add Shop Location`.
   - Verify Light/Dark `@axe-core/playwright` (`0` violations) and `0px` horizontal overflow across `1440`, `720`, `390`, `344px` on `/counter/settings` (plus `/bay` safe-area/mobile check at `390×844`).
3. **API Proxy Cookie Round-Trip in E2E:**
   - Verify `/api/v1/auth/login` through the E2E front-door proxy over plain HTTP sets a working `om_session` cookie (not rejected as `Secure` over HTTP), and verify `POST /v1/auth/login` / `POST /v1/auth/logout` directly against the API with `x-forwarded-proto: https` sets/clears `; Secure` (`apps/api/tests/v128.test.ts` covers full reverse-proxy cookie matrix).

### 6.3 Visual QA & Required Screenshots (`docs/screenshots/Z73-*.png`)
Capture in both the active brain screenshot dir and `docs/screenshots/` and inspect every PNG 1:1 (zero clipping, zero overlap, crisp contrast in Light & Dark):
1. `Z73-home-ios-install-hint-390.png` — `/` on `390×844` (iOS Safari UA) showing `IosInstallHint` banner + Staff Sign-In cleanly with zero overflow.
2. `Z73-install-modal-closeup.png` — **1:1 cropped close-up** (`locator.screenshot()` on `mobile-install-guide-modal`) showing `"Install on iPhone or Android"` instructions + inline SVG QR.
3. `Z73-settings-mobile-access-1440.png` — `/counter/settings` (`1440×900`, `daylight`) showing `MobileAccessSettingsCard` mounted below Shop Profile.
4. `Z73-mobile-access-qr-closeup.png` — **1:1 cropped close-up** (`locator.screenshot()` on `z73-mobile-access-card`) showing the 3 offline SVG QRs (Staff `/`, Bay `/bay`, Booking `/book/...`) and Copy URL buttons.
5. `Z73-settings-mobile-access-dark-390.png` — `/counter/settings` (`390×844`, `underlift` dark mode) showing `MobileAccessSettingsCard` stacked cleanly on phone width with `safe-pt`/`safe-pb` `CounterShell`.
6. `Z73-counter-mobile-drawer-390.png` — `/counter` (`390×844`) with mobile slide-over navigation drawer open verifying `safe-pt`/`safe-pb` spacing and zero clipping.
