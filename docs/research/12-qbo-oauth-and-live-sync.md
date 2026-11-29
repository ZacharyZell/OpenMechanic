# OpenMechanic V1.15 Research: 1-Click QuickBooks Online OAuth 2.0, Auto Token Refresh, Live QBO v3 Push/Pull & Chart-of-Accounts Auto-Mapper

**Owner:** `v115-researcher`  
**Target Artifact:** `docs/research/12-qbo-oauth-and-live-sync.md`  
**Audience:** `@v115-architect`, `@critic-gate`, `@coordinator`, and V1.15 (`v0.15.0`) Engineering Swarm  
**Scope:** Codebase baseline audit and implementation specification across four V1.15 pillars:
1. **Intuit OAuth 2.0 Flow & Zero-Jargon Business UX**
2. **60-Minute Access Token Expiry & Rolling Refresh Token Rotation**
3. **Live `QuickBooksAdapter` v3 Push/Pull Without Holding DB Locks Over Network I/O + COA Auto-Mapper**
4. **Auto-Sync Hooks & Background Scheduler (`qbo-scheduler.ts`)**

---

## Executive Summary & Verified Codebase Baseline

| Pillar | Existing Verified Baseline | Critical V1.15 Gaps to Close |
| :--- | :--- | :--- |
| **1. Intuit OAuth 2.0 & Business UX** | `apps/api/src/routes/integrations.ts:11-28, 121-276` (`INTEGRATION_PROVIDERS` includes `'quickbooks'`, `encryptTenantSecret` with AAD `shop_id:shop`), `apps/web/src/app/(counter)/counter/settings/page.tsx:213-245` (`BYO_PROVIDER_SPECS` manual paste of 6 fields: `client_id`, `client_secret`, `realm_id`, `access_token`, `refresh_token`, `environment`), `apps/web/next.config.ts:5-14` (`/api/v1/:path*` rewrite to `:4100`), `apps/api/src/server.ts:90-93` (`rewriteUrl`) | Shop owners must manually copy/paste raw OAuth tokens; no `GET /v1/accounting/qbo/oauth/config`, `POST /v1/accounting/qbo/oauth/start`, `GET /v1/accounting/qbo/oauth/callback`, or `POST /v1/accounting/qbo/oauth/disconnect`; no `qbo_oauth_states` table for single-use hashed CSRF `state`; no dual-mode **Platform-Managed** (`QBO_CLIENT_ID`/`QBO_CLIENT_SECRET`) vs **Self-Hosted Shop BYO** OAuth UI with 1-click Copy Redirect URL. |
| **2. 60-Min Expiry & Rolling Refresh** | `apps/api/src/routes/accounting-sync.ts:43-93` (`resolveQboCredentials` reads static `access_token` and `realm_id`), `packages/contracts/src/crypto.ts:140-200` (`encryptTenantSecret` / `decryptTenantSecret`), `packages/contracts/src/adapters.ts:391-398` (`QboSyncCredentials` already declares optional `clientId`, `clientSecret`, `refreshToken`) | Access tokens expire after `3600s` (60 min) and refresh tokens roll on every refresh; current code never checks expiry, never calls Intuit's token endpoint, never rotates encrypted `access_token` + `refresh_token`, never retries once on `401`, and never marks `reconnect_required` on `invalid_grant`. |
| **3. Live QBO v3 Push/Pull & COA Mapper** | `apps/adapters/src/providers/accounting.ts:437-786` (`QuickBooksAdapter` builds `Invoice`/`Payment`/`Bill` payloads and calls `fetchFn`), `apps/api/src/routes/accounting-sync.ts:134-532` (`/v1/accounting/qbo/sync` & `/pull`), `packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql:201-220` (`accounting_sync_records`), `packages/contracts/src/adapters.ts:348-358` (`ChartOfAccountsMapping`), `apps/worker/src/jobs/accounting-batch.ts:9-19` (`DEFAULT_COA_MAPPING`) | `accounting-sync.ts` **never invokes `QuickBooksAdapter`** in `LIVE` mode (fakes `qbo-inv-...` IDs on push; `pull` only handles `SANDBOX`!). Worse, `accounting-sync.ts` wraps everything inside a single `runTenantTx`, which would hold PostgreSQL pool connections & `FOR UPDATE` locks across external Intuit HTTPS latency if live calls were added naively. No `Account` query or `suggestCoaMapping(accounts)` exists, and `pullUpdates` omits `SELECT * FROM Invoice`. |
| **4. Auto-Sync Hooks & Scheduler** | `apps/api/src/routes/invoices-exports.ts:110-398` (`POST /v1/repair-orders/:id/finalize-invoice`), `apps/api/src/events.ts:5-30` (`ShopEventBus`, `'invoice.finalized'`, `'accounting.synced'`), `apps/worker/src/jobs/nhtsa-scheduler.ts:31-158` (`runDueNhtsaSyncSchedules`), `apps/worker/src/index.ts:145-174` (`tickWorkerOnce`) | No `qbo_sync_settings` table (`auto_sync_on_finalize`, `daily_auto_sync_enabled`, `daily_sync_hour_local`, `coa_mapping_jsonb`, `cached_accounts_jsonb`); no best-effort post-finalize auto-sync hook; no `apps/worker/src/jobs/qbo-scheduler.ts` (`runDueQboAutoSyncs`). |

---

## Pillar 1: Intuit OAuth 2.0 Flow & Zero-Jargon Business UX

### 1.1 Dual-Mode Credential Resolution (Platform-Managed vs. Self-Hosted Shop BYO)

Independent repair shop owners should not have to register an Intuit Developer app when running on a managed OpenMechanic instance, while self-hosted shops running on their own domain need a clean 3-step BYO setup without touching raw access/refresh tokens.

| Mode | Where Client Credentials Live | Shop Owner Experience | Resolution Precedence |
| :--- | :--- | :--- | :--- |
| **Self-Hosted Shop BYO OAuth** | Encrypted in `shop_integrations` (`provider = 'quickbooks'`, `encrypted_config_jsonb`: `client_id`, `client_secret`, `environment`) | Expands collapsible 3-step setup card on `/counter/settings`, clicks **Copy Redirect URL** (`<origin>/api/v1/accounting/qbo/oauth/callback`), pastes Intuit `Client ID` & `Client Secret`, clicks **Save**, then clicks **Connect to QuickBooks**. | **Priority 1** (when shop row has both non-empty `client_id` and `client_secret`). |
| **Platform-Managed OAuth** | Operator environment variables `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET` (plus optional `QBO_ENVIRONMENT=production\|sandbox` and `QBO_REDIRECT_URI` override) in `apps/api/src/config.ts` | Zero developer setup: shop owner sees a single **Connect to QuickBooks** button and connects in 1 click. | **Priority 2** (fallback when shop has not saved BYO `client_id` + `client_secret`). |
| **Unconfigured** | Neither shop BYO nor platform env vars present | UI shows **"Setup Required"** badge and opens the 3-step self-hosted BYO setup instructions; `POST /v1/accounting/qbo/oauth/start` returns `428 PARTNER_CREDENTIALS_REQUIRED`. | N/A |

**Credential Preservation Rule:** Saving OAuth tokens (`access_token`, `refresh_token`, `realm_id`, `company_name`, expiry timestamps) on callback **must merge** with any existing shop BYO `client_id` / `client_secret` in `shop_integrations.encrypted_config_jsonb` rather than overwriting the JSON blob, and disconnecting OAuth (`POST /oauth/disconnect`) should clear `access_token`, `refresh_token`, `realm_id`, and set `is_active = false` while optionally preserving shop BYO `client_id`/`client_secret` (or offering explicit delete via `DELETE /v1/shop/integrations/quickbooks`) so reconnecting does not force re-entering app keys.

### 1.2 Exact Intuit OAuth 2.0 Endpoints & Parameters

| Step | Method & Endpoint | Key Parameters / Headers | Notes |
| :--- | :--- | :--- | :--- |
| **1. User Consent Redirect** | `GET https://appcenter.intuit.com/connect/oauth2` | `client_id`, `scope=com.intuit.quickbooks.accounting`, `redirect_uri`, `response_type=code`, `state` | Exact scope string: `com.intuit.quickbooks.accounting`. |
| **2. Code Exchange / Token Refresh** | `POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` | `Authorization: Basic ${base64(client_id + ':' + client_secret)}`, `Content-Type: application/x-www-form-urlencoded`, `Accept: application/json`; body `grant_type=authorization_code&code=...&redirect_uri=...` (or `grant_type=refresh_token&refresh_token=...`) | Returns `{ access_token, refresh_token, expires_in (3600), x_refresh_token_expires_in (~8726400), token_type: 'bearer' }`. |
| **3. Token Revocation** | `POST https://developer.api.intuit.com/v2/oauth2/tokens/revoke` | `Authorization: Basic ${base64(client_id + ':' + client_secret)}`, `Content-Type: application/json`, `Accept: application/json`; body `{ token: refresh_token || access_token }` | Best-effort revocation during disconnect; always clear local tokens even if Intuit returns `400`/`401` (already revoked). |
| **4. Company Info Lookup** | `GET https://${qboHost}/v3/company/${realmId}/companyinfo/${realmId}?minorversion=73` | `Authorization: Bearer ${access_token}`, `Accept: application/json` | Fetches `CompanyInfo.CompanyName` so the UI displays a human-friendly badge (e.g., `"Connected: Acme Auto Repair"`) instead of raw Realm IDs. |

### 1.3 CSRF Protection, Session Binding, Open-Redirect & SSRF Guards

1. **Cryptographically Random Single-Use `state` (`qbo_oauth_states`):**
   - `POST /v1/accounting/qbo/oauth/start` (RBAC: `OWNER`, `MANAGER`, `SERVICE_ADVISOR`) generates `rawState = randomBytes(32).toString('base64url')` and computes `stateHash = createHash('sha256').update(rawState).digest('hex')`.
   - Inserts into `qbo_oauth_states` (`id`, `shop_id NOT NULL`, `user_id NOT NULL`, `state_hash UNIQUE`, `environment`, `redirect_uri`, `return_to`, `expires_at = now() + interval '10 minutes'`, `consumed_at NULL`, `created_at`). Raw `state` is never persisted in PostgreSQL.
2. **Atomic Callback Consumption & Session Binding:**
   - Intuit redirects the browser (`GET`) to `/api/v1/accounting/qbo/oauth/callback?code=...&state=...&realmId=...` (or `?error=access_denied&state=...`).
   - Look at `apps/api/src/auth.ts:120-126`: `om_session` is set with `httpOnly: true, sameSite: 'lax', path: '/'`. Because Intuit's callback is a **top-level `GET` navigation**, browsers include `SameSite=Lax` cookies automatically.
   - **Recommended Auth + RLS Enforcement:** Require `session = extractSession(request, ctx.config)` on callback (fail closed with `401` / redirect `${returnTo}?qbo=error&reason=session_required` if absent) and execute inside `runTenantTx(ctx, session.shopId, session.userId, ...)` so PostgreSQL `ENABLE + FORCE ROW LEVEL SECURITY` (`shop_id = current_setting('app.current_shop_id', true)::uuid`) enforces tenant isolation automatically. Consume atomically via:
     ```sql
     UPDATE public.qbo_oauth_states
     SET consumed_at = now()
     WHERE state_hash = $1
       AND shop_id = $2
       AND user_id = $3
       AND consumed_at IS NULL
       AND expires_at > now()
     RETURNING *;
     ```
   - This single statement prevents replay attacks, cross-user login CSRF, cross-shop state hijacking, and expired-state reuse. (If any test or non-cookie flow needs pre-tenant lookup, a `SECURITY DEFINER` function would be required to locate `shop_id` under `FORCE RLS`, and it still must reject if an authenticated `om_session` does not match `stateRow.shop_id`/`stateRow.user_id`.)
3. **`realmId` & Open-Redirect Validation:**
   - Validate `realmId` matches `/^[0-9]{5,24}$/` (Intuit company realm IDs are numeric strings) before interpolating into `/v3/company/${realmId}/...`.
   - Validate `return_to` on both `/oauth/start` and `/oauth/callback`: allowlist strictly relative counter paths matching `^/counter/(settings|reports)(\?.*)?$` (and disallow `//`, `/\`, `http:`, `https:`, control chars). Default to `/counter/settings`.
4. **Strict Intuit Host Allowlist & SSRF Redirect Protection:**
   - Mirror `assertAllowedNhtsaFeedUrl` (`apps/worker/src/jobs/nhtsa-tsb-sync.ts:60-82`): create `assertAllowedIntuitUrl(rawUrl: string)` allowing **only**:
     - `protocol === 'https:'`
     - `(port === '' || port === '443')` and `username === '' && password === ''`
     - `hostname` in exact allowlist:
       - `oauth.platform.intuit.com`
       - `developer.api.intuit.com`
       - `quickbooks.api.intuit.com`
       - `sandbox-quickbooks.api.intuit.com`
   - Pass `redirect: 'manual'` on every `fetchFn` call to Intuit endpoints; if a `3xx` status is received, reject immediately with `502 QBO_REDIRECT_BLOCKED` (Intuit OAuth token and QBO v3 JSON endpoints never require HTTP redirects).

### 1.4 Next.js Proxy & Redirect Verification

Verified against the current repository configuration:
- `apps/web/next.config.ts:5-14` configures:
  ```ts
  source: '/api/v1/:path*',
  destination: `${process.env.API_INTERNAL_URL || 'http://127.0.0.1:4100'}/v1/:path*`,
  ```
- `apps/web/src` has **no** `middleware.ts` file intercepting `/api/v1/*`.
- `apps/api/src/server.ts:90-93` configures Fastify `rewriteUrl` to strip `/api` from `/api/v1/...` -> `/v1/...`, so both Next.js-proxied requests (`/api/v1/accounting/qbo/oauth/callback`) and direct Fastify calls resolve identically to `GET /v1/accounting/qbo/oauth/callback`.
- **Redirect URI Derivation:** Derive the callback URI from `ctx.config.qboRedirectUri` (if explicitly set) or `${origin}/api/v1/accounting/qbo/oauth/callback` where `origin` comes from `ctx.config.appOrigin` (or validated `Origin`/`Referer`/host against `ctx.config.corsOrigins` so untrusted `Host` headers cannot poison the `redirect_uri` sent to Intuit).
- On success, Fastify responds `302 Found` to `${returnTo}?qbo=connected` (e.g. `/counter/settings?qbo=connected` or `/counter/reports?qbo=connected`); on Intuit denial (`?error=access_denied`) or error, redirects `302 Found` to `${returnTo}?qbo=error&reason=<code>` (never leaking secret values in query params).

---

## Pillar 2: 60-Minute Access Token Expiry & Rolling Refresh Token Rotation

### 2.1 Intuit Token Lifecycle & Encrypted Storage Schema

- **Access Token TTL:** `expires_in = 3600` seconds (60 minutes).
- **Refresh Token TTL & Rolling Rotation:** Intuit refresh tokens carry `x_refresh_token_expires_in` (~100 days), **and every `/oauth2/v1/tokens/bearer` refresh response issues a new `refresh_token` while invalidating the previous one** (or returning the active rolling token). Failing to persist the newly returned `refresh_token` breaks the next refresh permanently.
- **Encrypted Storage in `shop_integrations` (`provider = 'quickbooks'`):**
  Encrypted via `encryptTenantSecret(JSON.stringify(creds), { keyring: ctx.config.keyring, shopId, entityId: 'shop' })` (`packages/contracts/src/crypto.ts:140-174`):
  ```json
  {
    "oauth_mode": "platform | byo",
    "client_id": "optional-shop-byo-client-id",
    "client_secret": "optional-shop-byo-client-secret",
    "environment": "production | sandbox",
    "realm_id": "934145...",
    "company_name": "Acme Auto Repair",
    "access_token": "...",
    "refresh_token": "...",
    "access_token_expires_at": "2026-11-29T04:17:00.000Z",
    "refresh_token_expires_at": "2027-03-09T03:17:00.000Z",
    "reconnect_required": false,
    "last_refresh_error": null,
    "connected_at": "2026-11-29T03:17:00.000Z"
  }
  ```
- **Masked Preview Hygiene:** `buildMaskedPreview('quickbooks', creds)` in `apps/api/src/routes/integrations.ts:142-147` and `GET /v1/accounting/qbo/status` / `GET /v1/accounting/qbo/oauth/config` must **never** expose `access_token`, `refresh_token`, or `client_secret`. Return only `company_name`, `account_label`, `masked_preview`, `environment`, `oauth_mode`, and `token_health` (`'HEALTHY' | 'EXPIRING_SOON' | 'REFRESH_EXPIRED' | 'RECONNECT_REQUIRED' | 'DISCONNECTED'`).

### 2.2 Non-Locking `ensureFreshQboAccessToken` Design

Refreshing over HTTPS **must never** occur inside a PostgreSQL transaction holding row locks:

1. **Step 1 — Short Read Tx (`runTenantTx`):**
   - Load & decrypt `shop_integrations` (`provider = 'quickbooks'`).
   - If `reconnect_required === true` or `!access_token` or `!realm_id`: throw `428 PARTNER_CREDENTIALS_REQUIRED` (`{ provider: 'quickbooks', reconnect_required: true }`).
   - Check `access_token_expires_at` against `Date.now() + 5 * 60_000` (5-minute proactive buffer). If valid and `!forceRefresh`, return credentials immediately — zero HTTP calls.
   - If expired / expiring soon (or `forceRefresh === true`) and `!refresh_token`: mark/throw `428 PARTNER_CREDENTIALS_REQUIRED` (`reconnect_required: true`).
   - Commit and release PG connection before any network I/O.
2. **Step 2 — Single-Flight Coalesced HTTP Refresh (Outside PG Tx):**
   - Deduplicate concurrent refreshes for the same `shopId` in-process via a `Map<string, Promise<RefreshedQboCreds>>` so parallel UI requests or post-finalize hooks do not race two `refresh_token` requests against Intuit (since Intuit invalidates the prior `refresh_token` on the first refresh!).
   - Resolve `client_id` & `client_secret` (shop BYO first, else platform `QBO_CLIENT_ID`/`QBO_CLIENT_SECRET`).
   - Call `refreshOAuthTokens({ clientId, clientSecret, refreshToken, fetchFn })` targeting `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` with `redirect: 'manual'` and `AbortController` timeout (`8000ms`).
3. **Step 3 — Short Atomic Commit Tx (`runTenantTx`):**
   - Acquire `SELECT encrypted_config_jsonb FROM shop_integrations WHERE shop_id = $1 AND provider = 'quickbooks' FOR UPDATE` inside a millisecond-short `runTenantTx`.
   - **On Refresh Success:** Merge `{ ...latestCreds, access_token: res.accessToken, refresh_token: res.refreshToken, access_token_expires_at, refresh_token_expires_at, reconnect_required: false, last_refresh_error: null }`, encrypt with `encryptTenantSecret`, update `shop_integrations` (`is_active = true, last_verified_at = now(), updated_at = now()`), and return fresh `QboSyncCredentials`.
   - **On `invalid_grant` (HTTP 400 with `error === 'invalid_grant'`):** Atomically persist `{ ...latestCreds, access_token: '', refresh_token: '', reconnect_required: true, last_refresh_error: 'invalid_grant' }` (keeping `client_id`/`client_secret`/`realm_id`/`company_name` intact so BYO setup is not lost!), set `is_active = false`, append `audit_logs` (`QBO_TOKEN_REVOKED_OR_EXPIRED`), commit, and throw `428 PARTNER_CREDENTIALS_REQUIRED` with `{ provider: 'quickbooks', reconnect_required: true, reason: 'invalid_grant' }`.
   - **On Transient 5xx/Network Timeout:** Do **not** wipe tokens or mark `reconnect_required = true`; throw `502 QBO_TOKEN_REFRESH_FAILED` so the next request or scheduled run retries cleanly.
4. **Live `401` Single-Retry Wrapper:**
   - Every live QBO v3 operation (`/sync`, `/pull`, `/accounts`) executes with a helper `executeWithQboRetry(ctx, shopId, userId, fn)`:
     1. Calls `ensureFreshQboAccessToken(ctx, shopId, userId, { forceRefresh: false })`.
     2. Executes Intuit v3 HTTPS call(s).
     3. If Intuit responds HTTP `401` (detected via `AccountingAdapterError` status/code), calls `ensureFreshQboAccessToken(..., { forceRefresh: true })` **outside DB lock** and retries the Intuit call **exactly once**. If `401` persists after retry, surface `502 QBO_API_ERROR` (or `428` if refresh returned `invalid_grant`).

---

## Pillar 3: Live `QuickBooksAdapter` v3 Push/Pull Without Holding DB Locks Over Network I/O + COA Auto-Mapper

### 3.1 Critique of Existing `accounting-sync.ts` & `accounting.ts`

1. **`accounting-sync.ts:159-364` (`POST /v1/accounting/qbo/sync`)** runs its entire loop inside `runTenantTx`. Even though it currently writes stub IDs (`qbo-inv-${inv.invoice_number}`), putting real `QuickBooksAdapter.syncInvoice/syncPayment/syncBill` calls inside that transaction would hold a PG pool connection (`appPool` max 20 in `apps/api/src/db.ts:18`) for up to `25 * 8s = 200s`!
2. **`accounting-sync.ts:377-519` (`POST /v1/accounting/qbo/pull`)** holds `FOR UPDATE OF i` on `invoices`, and its `body.mode === 'LIVE'` branch is completely unimplemented (only `if (body.mode === 'SANDBOX')` executes).
3. **`apps/adapters/src/providers/accounting.ts:536-538, 563-565, 608-610`** sets `CustomerRef.value = String(customer.id)` and `VendorRef.value = String(vendor.id)` using OpenMechanic UUIDs, and hardcodes `AccountRef: { name: 'Parts Inventory / COGS' }` (`line 599`) and `ItemRef: { name: String(line.line_type ?? 'Services') }` (`line 504`). In live Intuit QBO v3:
   - Passing a non-QBO UUID in `CustomerRef.value` or `VendorRef.value` triggers QBO `Invalid Reference Id` validation errors. Live push must either resolve/create the QBO `Customer` / `Vendor` by `DisplayName` (or cache/query `SELECT * FROM Customer WHERE DisplayName = '...'`) to obtain QBO's numeric `Id`, or send validated QBO references.
   - `Payment` payloads should include `DepositToAccountRef: { value: coaMapping.clearingBankAccount }` (when configured) so merchant/counter deposits land in the shop's mapped Clearing / Undeposited Funds account instead of QBO's default.
   - `Bill` payloads should map `AccountBasedExpenseLineDetail.AccountRef` from shop COA settings rather than a hardcoded string.
   - `pullUpdates` (`accounting.ts:710-785`) currently only executes `SELECT * FROM Payment...` even though it has parsing code for `QueryResponse.Invoice` (`lines 748-755`). In V1.15 it must query both `Payment` and `Invoice` (using `sinceIso` filter when provided).

### 3.2 Concrete 3-Phase Non-Blocking Sync Pattern

Both `POST /v1/accounting/qbo/sync` and `POST /v1/accounting/qbo/pull` must follow a strict 3-phase boundary:

```
┌─────────────────────────────────────────────────────────────────────────┐
│ PHASE 1: Short PG Read Transaction (runTenantTx, <10ms, COMMIT)         │
│  • Check idempotency_keys (scope = 'QBO_SYNC') -> replay 200 / 409      │
│  • Read shop_integrations ('quickbooks') + qbo_sync_settings (COA map)  │
│  • Load candidate invoices/lines/customers, settled payments, POs/lines │
│  • Load existing accounting_sync_records (external_id, payload_sha256)  │
└─────────────────────────────────────────────────────────────────────────┘
                                    │ (PG connection released!)
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ PHASE 2: Token Refresh + External Intuit v3 HTTPS I/O (NO PG LOCK HELD) │
│  • ensureFreshQboAccessToken() (if expired / <5m buffer)                │
│  • If SANDBOX: build deterministic sandbox payloads & sandbox IDs       │
│  • If LIVE: for each entity, call QuickBooksAdapter (with 401 1x retry) │
│    - INVOICE -> resolve CustomerRef + buildQboInvoicePayload -> POST    │
│    - PAYMENT -> resolve linked qboInvoiceId (from Phase 1 or Phase 2    │
│      newly synced invoices!) + DepositToAccountRef -> POST              │
│    - BILL    -> resolve VendorRef + COA account -> POST                 │
│  • Catch per-entity errors -> record { status: 'FAILED', lastError }    │
│    so 1 bad entity never aborts the rest of the batch                   │
└─────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ PHASE 3: Short Atomic PG Commit Transaction (runTenantTx, <15ms)        │
│  • Upsert accounting_sync_records for every SYNCED and FAILED item      │
│    (preserve prior external_id/sync_token if re-sync fails; clear       │
│     last_error = NULL on SYNCED)                                        │
│  • Insert idempotency_keys (ON CONFLICT DO NOTHING)                     │
│  • Append audit_logs (QBO_SYNC_PUSH / QBO_SYNC_PULL)                    │
│  • After COMMIT: ctx.events.publish(shopId, 'accounting.synced', ...)   │
└─────────────────────────────────────────────────────────────────────────┘
```

**Pull (`POST /v1/accounting/qbo/pull`) 3-Phase Specifics:**
- **Phase 1:** Load `shop_integrations` + `accounting_sync_records` (`entity_type = 'INVOICE'`, `external_id IS NOT NULL`) so external QBO Invoice IDs map back to local `invoices.id`.
- **Phase 2 (outside PG lock):** In `LIVE` mode, call `ensureFreshQboAccessToken` + `QuickBooksAdapter.pullUpdates({ sinceIso, creds })` (fetching QBO `Payment`s and `Invoice`s, with single `401` retry). In `SANDBOX` mode, synthesize preview pull data without external HTTP.
- **Phase 3:** Inside `runTenantTx`, lock matching local `invoices` (`FOR UPDATE OF i`), deduplicate each pulled payment by `idempotency_key = 'qbo-pull:' || realmKey || ':' || externalPaymentId`, insert settled `payments` (`provider = 'ACH'`, `tender_type = 'FLEET_ON_ACCOUNT'`), recompute `calculateInvoiceBalance`, update `invoices`, transition `INVOICED -> CLOSED` + call `harvestConfirmedFixesForRo` (`apps/api/src/repair-info-harvester.ts`) when `PAID`, upsert `accounting_sync_records`, and publish `invoice.payment_recorded` + `accounting.synced`.

### 3.3 Chart-of-Accounts Discovery & Deterministic `suggestCoaMapping(accounts)`

- **QBO Account Query:** `QuickBooksAdapter.fetchAccounts(creds)` issues:
  `GET ${baseUrl}/query?query=${encodeURIComponent('SELECT * FROM Account MAXRESULTS 200')}&minorversion=73`
  normalizing each Intuit `Account` into `{ id, name, fully_qualified_name, account_type, account_sub_type, active, current_balance }`.
- **8 OpenMechanic COA Slots (`QboCoaMappingSchema`):**
  1. `partsSalesAccount`
  2. `laborSalesAccount`
  3. `subletSalesAccount`
  4. `feesAccount`
  5. `salesTaxPayableAccount`
  6. `coreLiabilityAccount`
  7. `discountsAccount`
  8. `clearingBankAccount`
  *(Note: `apps/worker/src/jobs/accounting-batch.ts:9-19` and `packages/contracts/src/adapters.ts:348-358` use `ChartOfAccountsMapping` with `clearingAccount` + `accountsReceivableAccount`; V1.15's `QboCoaMappingSchema` stores the 8 shop-configurable QBO slots above—storing `{ id, name }` or QBO Account ID string—and `clearingBankAccount` maps cleanly to `clearingAccount` when bridging to batch journal generation.)*
- **Deterministic `suggestCoaMapping(accounts)` Heuristics** (filter `active !== false`, score by `AccountSubType` -> `AccountType` + case-insensitive name keywords -> `AccountType` fallback, deterministic tie-break by `name` ascending):

| OpenMechanic COA Slot | Primary Intuit `AccountType` | Exact `AccountSubType` / Name Keyword Match | Safe Fallback |
| :--- | :--- | :--- | :--- |
| `partsSalesAccount` | `Income` | `SalesOfProductIncome` or `/\b(parts?|merchandise|product|retail)\b/i` | First `Income` account |
| `laborSalesAccount` | `Income` | `ServiceFeeIncome` or `/\b(labor|service|repair|tech|diagnostic)\b/i` | First `Income` account |
| `subletSalesAccount` | `Income` | `/\b(sublet|subcontract|outside|tow|alignment)\b/i` | `laborSalesAccount` or first `Income` |
| `feesAccount` | `Income`, `Other Income` | `/\b(fee|suppl|hazmat|tire\s*fee|shop\s*suppl|env)\b/i` | First `Other Income` or `Income` |
| `salesTaxPayableAccount` | `Other Current Liability` | `SalesTaxPayable` or `/\b(sales\s*tax|tax\s*payable|board\s*of\s*equalization)\b/i` | First `Other Current Liability` |
| `coreLiabilityAccount` | `Other Current Liability` | `/\b(core|deposit|escrow|customer\s*deposit)\b/i` | First `Other Current Liability` |
| `discountsAccount` | `Income`, `Other Income` | `DiscountsRefundsGiven` or `/\b(discount|promo|allowance|rebate)\b/i` | First `DiscountsRefundsGiven` |
| `clearingBankAccount` | `Other Current Asset`, `Bank` | `UndepositedFunds` or `/\b(undeposited|clearing|merchant|stripe|checking|operating)\b/i` | First `Bank` or `Other Current Asset` |

---

## Pillar 4: Auto-Sync Hooks & Background Scheduler

### 4.1 `qbo_sync_settings` Table (`0015_qbo_oauth_and_coa_mapping.sql`)

- **Columns:**
  - `shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE`
  - `auto_sync_on_finalize BOOLEAN NOT NULL DEFAULT false`
  - `daily_auto_sync_enabled BOOLEAN NOT NULL DEFAULT false`
  - `daily_sync_hour_local SMALLINT NOT NULL DEFAULT 22 CHECK (daily_sync_hour_local >= 0 AND daily_sync_hour_local <= 23)`
  - `coa_mapping_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb`
  - `cached_accounts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb`
  - `accounts_fetched_at TIMESTAMPTZ`
  - `last_auto_sync_at TIMESTAMPTZ`
  - `last_auto_sync_status TEXT CHECK (last_auto_sync_status IS NULL OR last_auto_sync_status IN ('SUCCEEDED', 'PARTIAL', 'FAILED'))`
  - `last_auto_sync_error TEXT`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **RLS & Isolation:** `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` policy `shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid`, `GRANT SELECT, INSERT, UPDATE, DELETE TO om_app`, `REVOKE ALL FROM om_portal`.
- **Seed Invariant:** Leave `seedTwoShops()` (`packages/db/src/seed.ts:52`) completely untouched (`1` Shop A customer invariant).

### 4.2 Best-Effort Post-Finalize Hook (`apps/api/src/routes/invoices-exports.ts`)

In `POST /v1/repair-orders/:id/finalize-invoice` (`invoices-exports.ts:389-398`), right after `runTenantTx` commits and `ctx.events.publish(session.shopId, 'invoice.finalized', ...)` fires:
1. Never put QBO network calls inside the invoice finalization transaction (`invoices-exports.ts:115-389`).
2. Trigger a best-effort helper (fire-and-forget / `try { ... } catch` isolated so **no** error—including QBO `428`, `401`, `502`, network timeout, or Intuit outage—ever prevents returning `201 Created` `{ invoice }` to the counter advisor):
   - Reads `qbo_sync_settings.auto_sync_on_finalize` and checks active QBO creds in a short read tx.
   - If `auto_sync_on_finalize === true` and QBO is connected (`!reconnect_required`), runs the 3-phase single-invoice push (`entity_types: ['INVOICE']`, `invoice_ids: [invoice.id]`, deterministic `idempotency_key: 'auto-finalize:' + invoice.id`).
   - If QBO fails transiently, records `status = 'FAILED'` + `last_error` in `accounting_sync_records` (outside the invoice tx) so the daily scheduler or manual Retry picks it up.

### 4.3 Background Scheduler (`apps/worker/src/jobs/qbo-scheduler.ts`)

Patterned after `apps/worker/src/jobs/nhtsa-scheduler.ts` (`runDueNhtsaSyncSchedules`) and wired into `apps/worker/src/index.ts` (`tickWorkerOnce`):
1. **Due-Shop Selection:** Query enabled rows (`daily_auto_sync_enabled = true`) joined with `shops.timezone` (note: worker runs per-shop inside `withTenantTx` using each shop's `shop_id` and a system UUID/actor ID, or queries candidate shops via a non-locked read first if RLS requires `app.current_shop_id`—wait: **critical RLS note**!).
   - **Important RLS Consideration:** Because `qbo_sync_settings` has `ENABLE + FORCE ROW LEVEL SECURITY` (`shop_id = current_setting('app.current_shop_id', true)::uuid`), a `worker` connected as `om_app` without `app.current_shop_id` set will see `0` rows from `qbo_sync_settings`! Compare `nhtsa_sync_schedules` (`0013_inventory_tires_qbo_terminal_inbox.sql:289-294`), which worked only when `app.current_shop_id` was set. For `qbo_scheduler.ts`, either:
     - Query `shops` (`SELECT id, timezone FROM public.shops`, since `shops` allows listing or iterate known shop IDs via a `SECURITY DEFINER` helper `list_due_qbo_auto_sync_shops()` returning `(shop_id, timezone, daily_sync_hour_local, last_auto_sync_at)`), OR loop per shop using `withTenantTx(pool, shop.id, SYSTEM_WORKER_ACTOR, ...)`. Using a `SECURITY DEFINER` function `list_qbo_daily_sync_candidates()` (granted only to `om_app`, returning only non-secret scheduling metadata `shop_id, timezone, daily_sync_hour_local, last_auto_sync_at`) preserves strict `FORCE RLS` on `qbo_sync_settings` and `shop_integrations`!
2. **Local-Hour Idempotency Guard:** Compute the shop's current local date (`YYYY-MM-DD`) and local hour (`0..23`) via `Intl.DateTimeFormat('en-US', { timeZone: shopTimezone, ... })`. A shop is due iff `localHour >= daily_sync_hour_local` AND (`last_auto_sync_at` is `NULL` OR its local date in `shopTimezone` is `< todayLocalDate`).
3. **Lock-Free Execution:** For each due shop:
   - **Phase 1 (`withTenantTx`):** Read & decrypt QBO creds + pending unsynced/failed `invoices`, `payments`, `purchase_orders`, and `coa_mapping_jsonb`. Release PG client.
   - **Phase 2 (no PG lock):** Refresh token if needed (`ensureFreshQboAccessToken` equivalent using worker keyring/env), push pending entities + pull QBO updates via `QuickBooksAdapter`.
   - **Phase 3 (`withTenantTx`):** Upsert `accounting_sync_records`, reconcile pulled payments, update `qbo_sync_settings.last_auto_sync_at = now()`, `last_auto_sync_status` (`'SUCCEEDED' | 'PARTIAL' | 'FAILED'`), and `last_auto_sync_error` (so failures advance `last_auto_sync_at` for the day or record `FAILED` without tight-looping every 60s worker tick).

---

## Security, `DEBRAND_CLEAN` & Testing Guardrails

- **`DEBRAND_CLEAN`:** Verified `0` matches across `apps/web/src`, `apps/api/src`, `apps/worker/src`, `apps/adapters/src`, `packages/contracts/src`, and `packages/db/src/data`. All V1.15 research, contracts, UI copy, and test fixtures must maintain `0` banned strings and `0` hardcoded credential literals (`NO_SECRET_LITERALS`).
- **Existing V1.13 Compatibility:** `apps/api/tests/v113.test.ts:670-739` expects `GET /v1/accounting/qbo/status` (`connected: false`), `POST /v1/accounting/qbo/sync` (`428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without creds, `200` in `SANDBOX` mode, `409 IDEMPOTENCY_KEY_REUSED`), and `POST /v1/accounting/qbo/pull` (`200` in `SANDBOX` mode recording `provider = 'ACH'`). All V1.15 changes must preserve these exact status codes and behaviors.
