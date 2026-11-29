# OpenMechanic V1.15 Architecture & Implementation Plan: 1-Click QuickBooks Online OAuth 2.0, Auto Token Refresh, Live QBO v3 Push/Pull & Chart-of-Accounts Auto-Mapper (`v0.15.0`)

> **Owner:** V1.15 Architect (`@v115-architect`)  
> **Target Release:** OpenMechanic V1.15 (`v0.15.0`)  
> **Stage:** V1.15 Stage 1 Longview Strategic Plan (Gate 1 Target)  
> **Research Input:** [docs/research/12-qbo-oauth-and-live-sync.md](file:///Users/zacharyzell/OpenMechanic/docs/research/12-qbo-oauth-and-live-sync.md)  
> **Baseline Codebase Inspected:** [apps/adapters/src/providers/accounting.ts](file:///Users/zacharyzell/OpenMechanic/apps/adapters/src/providers/accounting.ts), [apps/api/src/routes/accounting-sync.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/accounting-sync.ts), [apps/api/src/routes/integrations.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/integrations.ts), [apps/api/src/routes/invoices-exports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/invoices-exports.ts), [apps/api/src/routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [apps/api/src/config.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/config.ts), [apps/api/src/db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts), [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [apps/api/src/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts), [packages/contracts/src/adapters.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/adapters.ts), [packages/contracts/src/v113.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/v113.ts), [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts), [packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql), [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), [apps/worker/src/index.ts](file:///Users/zacharyzell/OpenMechanic/apps/worker/src/index.ts), [apps/worker/src/jobs/nhtsa-scheduler.ts](file:///Users/zacharyzell/OpenMechanic/apps/worker/src/jobs/nhtsa-scheduler.ts), [apps/worker/src/jobs/accounting-batch.ts](file:///Users/zacharyzell/OpenMechanic/apps/worker/src/jobs/accounting-batch.ts), [apps/web/next.config.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/next.config.ts), [apps/web/src/lib/api-client.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/api-client.ts), [apps/web/src/components/counter/QboSyncPanel.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/QboSyncPanel.tsx), [apps/web/src/app/(counter)/counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [apps/web/src/app/(counter)/counter/reports/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/reports/page.tsx), [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [tests/rls/explain-latency.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/explain-latency.test.ts).

---

## 1. Executive Summary & V1.15 Scope Boundaries

OpenMechanic V1.15 (`v0.15.0`) replaces manual QuickBooks Online token copy/paste and stubbed sync IDs with production-grade, zero-jargon accounting automation across four pillars:

1. **1-Click Intuit OAuth 2.0 (Dual-Mode Platform-Managed & Self-Hosted Shop BYO):**
   - **Platform-Managed OAuth:** Operator configures `QBO_CLIENT_ID` & `QBO_CLIENT_SECRET` (plus optional `QBO_ENVIRONMENT` / `QBO_REDIRECT_URI`) once; shop owners click **Connect to QuickBooks** in 1 click without touching an Intuit Developer portal.
   - **Self-Hosted Shop BYO OAuth:** Shop owners expand a clean, collapsible 3-step setup card in `/counter/settings`, copy the pre-filled Redirect URL (`<origin>/api/v1/accounting/qbo/oauth/callback`), save their encrypted `client_id` + `client_secret` in `shop_integrations`, and click **Connect to QuickBooks**.
   - **Hardened CSRF, Session Binding, Open-Redirect & SSRF Guards:** Single-use SHA-256 `state_hash` in `qbo_oauth_states` (10-min TTL, bound to `(shop_id, user_id)`, atomic `UPDATE ... WHERE consumed_at IS NULL AND expires_at > now()`), strict `realmId` numeric check, relative-only `/counter/(settings|reports)` `return_to` allowlist, and `assertAllowedIntuitUrl` with `redirect: 'manual'` across all Intuit endpoints.
2. **Automatic 60-Minute Token Refresh & Rolling Refresh-Token Rotation (Zero DB Locks Over Network I/O):**
   - `ensureFreshQboAccessToken` uses a strict 3-step pattern (short PG read -> in-process single-flight HTTPS refresh outside PG -> short `FOR UPDATE` atomic rotation of `access_token`, rolling `refresh_token`, `access_token_expires_at`, `refresh_token_expires_at` via `encryptTenantSecret`).
   - Live `/sync`, `/pull`, and `/accounts` perform a **single automatic `401` retry** after forced refresh; `invalid_grant` clears tokens while preserving BYO `client_id`/`client_secret`, sets `reconnect_required: true` + `is_active: false`, and surfaces `428 PARTNER_CREDENTIALS_REQUIRED`.
3. **Live `QuickBooksAdapter` v3 Push/Pull & 8-Slot Chart-of-Accounts Auto-Mapper (`Z60`):**
   - Replaces stubbed `LIVE` IDs in [accounting-sync.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/accounting-sync.ts) with 3-phase non-blocking execution (**Short Read Tx -> Lock-Free Intuit HTTPS I/O via `QuickBooksAdapter` -> Short Atomic Commit Tx**) with per-entity `SYNCED` / `FAILED` isolation.
   - Adds `fetchCompanyInfo`, `fetchAccounts` (`SELECT * FROM Account MAXRESULTS 200`), deterministic `suggestCoaMapping(accounts)` across 8 OpenMechanic COA slots, live `CustomerRef`/`VendorRef` resolution, COA-mapped `Invoice`/`Payment`/`Bill` payloads, and full `Payment` + `Invoice` `pullUpdates`.
4. **Auto-Sync on Finalize & Daily Background Worker Scheduler (`qbo-scheduler.ts`):**
   - Adds `qbo_sync_settings` (`auto_sync_on_finalize`, `daily_auto_sync_enabled`, `daily_sync_hour_local`, `coa_mapping_jsonb`, `cached_accounts_jsonb`, `last_auto_sync_*`).
   - Post-finalize hook in [invoices-exports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/invoices-exports.ts) executes **after** invoice DB commit on a best-effort basis so a transient Intuit outage never fails `201 Created` customer invoicing.
   - [qbo-scheduler.ts](file:///Users/zacharyzell/OpenMechanic/apps/worker/src/jobs/qbo-scheduler.ts) runs `runDueQboAutoSyncs` via `tickWorkerOnce` with shop-timezone hour/day idempotency and a least-privilege `SECURITY DEFINER` candidate lookup RPC preserving `FORCE RLS`.

### Explicit Invariants & Backward-Compatibility Contracts
- **`seedTwoShops()` 100% Untouched:** Zero edits to `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), preserving Shop A's exact baseline (`1` customer, `100` ROs, `210` line items) verified by [rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts).
- **V1.13 Parity Preserved:** All assertions in `apps/api/tests/v113.test.ts` (`GET /v1/accounting/qbo/status` returning `connected: false` when unconfigured, `POST /v1/accounting/qbo/sync` returning `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without creds, `200` in `SANDBOX` mode, `409 IDEMPOTENCY_KEY_REUSED`, and `POST /v1/accounting/qbo/pull` in `SANDBOX` mode recording `provider = 'ACH'`) remain 100% intact.
- **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero banned demo strings and zero hardcoded Intuit secrets/tokens across all files.

---

## 2. Database Migration `0015_qbo_oauth_and_coa_mapping.sql`

**Target Files (Stage 2A `db-v12-builder`):**
- `packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql`
- `packages/db/src/schema.ts`

### 2.1 Migration SQL Specification

```sql
-- OpenMechanic V1.15 Migration: QBO OAuth 2.0 Single-Use States,
-- Chart-of-Accounts Mapping & Auto-Sync Settings

-- ============================================================================
-- 1. qbo_oauth_states (single-use CSRF & session-bound OAuth state tokens)
-- ============================================================================
CREATE TABLE public.qbo_oauth_states (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL UNIQUE,
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'sandbox')),
  redirect_uri TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/counter/settings',
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_qbo_oauth_states_shop_expires
  ON public.qbo_oauth_states (shop_id, expires_at DESC)
  WHERE consumed_at IS NULL;

-- ============================================================================
-- 2. qbo_sync_settings (per-shop COA mapping, cached QBO accounts & auto-sync)
-- ============================================================================
CREATE TABLE public.qbo_sync_settings (
  shop_id UUID PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  auto_sync_on_finalize BOOLEAN NOT NULL DEFAULT false,
  daily_auto_sync_enabled BOOLEAN NOT NULL DEFAULT false,
  daily_sync_hour_local SMALLINT NOT NULL DEFAULT 22
    CHECK (daily_sync_hour_local >= 0 AND daily_sync_hour_local <= 23),
  coa_mapping_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  cached_accounts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  accounts_fetched_at TIMESTAMPTZ,
  last_auto_sync_at TIMESTAMPTZ,
  last_auto_sync_status TEXT
    CHECK (last_auto_sync_status IS NULL OR last_auto_sync_status IN ('SUCCEEDED', 'PARTIAL', 'FAILED')),
  last_auto_sync_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_qbo_sync_settings_daily_due
  ON public.qbo_sync_settings (daily_sync_hour_local, last_auto_sync_at)
  WHERE daily_auto_sync_enabled = true;

-- ============================================================================
-- 3. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & om_portal Isolation
-- ============================================================================
DO $$
DECLARE
  tbl TEXT;
  strict_tables TEXT[] := ARRAY['qbo_oauth_states', 'qbo_sync_settings'];
BEGIN
  FOREACH tbl IN ARRAY strict_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation ON public.%I FOR ALL TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END $$;

-- ============================================================================
-- 4. Audited SECURITY DEFINER Zero-Secret Worker Candidate Lookup RPC
-- ============================================================================
-- Allows @openmechanic/worker (connected as om_app) to enumerate shops with
-- daily_auto_sync_enabled = true without loosening FORCE RLS on qbo_sync_settings
-- or exposing encrypted credentials. Each shop's actual sync runs inside its own
-- withTenantTx(pool, shop_id, actor, ...) transaction.
CREATE OR REPLACE FUNCTION public.list_qbo_daily_sync_candidates()
RETURNS TABLE (
  shop_id UUID,
  timezone TEXT,
  daily_sync_hour_local SMALLINT,
  last_auto_sync_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    q.shop_id,
    s.timezone,
    q.daily_sync_hour_local,
    q.last_auto_sync_at
  FROM public.qbo_sync_settings q
  JOIN public.shops s ON s.id = q.shop_id
  WHERE q.daily_auto_sync_enabled = true
  ORDER BY q.last_auto_sync_at ASC NULLS FIRST, q.shop_id ASC;
$$;

REVOKE ALL ON FUNCTION public.list_qbo_daily_sync_candidates() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_qbo_daily_sync_candidates() FROM om_portal;
GRANT EXECUTE ON FUNCTION public.list_qbo_daily_sync_candidates() TO om_app;
```

### 2.2 Drizzle Schema (`packages/db/src/schema.ts`)
Append `qboOauthStates` and `qboSyncSettings` table definitions matching every column name, nullability, default, and FK in `0015_qbo_oauth_and_coa_mapping.sql`. Leave `seedTwoShops()` in `packages/db/src/seed.ts` **100% untouched**.

---

## 3. Stage 2A Specification (`db-v12-builder`)

**Exclusive Write Scope:**
- `packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql`
- `packages/db/src/schema.ts`
- `packages/contracts/src/v115.ts`, `packages/contracts/src/adapters.ts`, `packages/contracts/src/index.ts`, `packages/contracts/tests/contracts.test.ts`
- `apps/adapters/src/providers/accounting.ts`, `apps/adapters/tests/adapters.test.ts`
- `apps/worker/src/jobs/qbo-scheduler.ts`, `apps/worker/src/index.ts`, `apps/worker/tests/worker.test.ts`

### 3.1 Contracts (`packages/contracts/src/v115.ts` & `index.ts` & `adapters.ts`)

1. **`packages/contracts/src/v115.ts`:**
   - **`QboEnvironmentSchema`:** `z.enum(['production', 'sandbox'])`
   - **`QboOAuthModeSchema`:** `z.enum(['platform', 'byo', 'unconfigured'])`
   - **`QboTokenHealthSchema`:** `z.enum(['HEALTHY', 'EXPIRING_SOON', 'REFRESH_EXPIRED', 'RECONNECT_REQUIRED', 'DISCONNECTED'])`
   - **`QBO_ALLOWED_RETURN_TO_REGEX` & `normalizeQboReturnTo(raw)`:**
     - Strict open-redirect guard accepting **only** internal relative paths matching `/^\/counter\/(settings|reports)(\?[a-zA-Z0-9_=&%-]*)?$/` (explicitly rejecting `//`, `/\`, `http:`, `https:`, `javascript:`, `..`, whitespace, or control chars). Defaults to `'/counter/settings'` when omitted; throws Zod validation error on disallowed non-empty values in `QboOAuthStartBodySchema`.
   - **`QboOAuthStartBodySchema`:**
     ```ts
     export const QboOAuthStartBodySchema = z
       .object({
         environment: QboEnvironmentSchema.optional(),
         return_to: z
           .string()
           .trim()
           .max(200)
           .refine(isValidQboReturnTo, {
             message: 'return_to must be an internal /counter/settings or /counter/reports path',
           })
           .optional()
           .default('/counter/settings'),
       })
       .strict();
     ```
   - **`QboOAuthConfigDtoSchema` & `QboOAuthConfigDto`:**
     - `oauth_mode`: `QboOAuthModeSchema` (`'platform' | 'byo' | 'unconfigured'`)
     - `platform_configured`: `z.boolean()`
     - `byo_configured`: `z.boolean()`
     - `can_connect`: `z.boolean()`
     - `connected`: `z.boolean()`
     - `reconnect_required`: `z.boolean()`
     - `token_health`: `QboTokenHealthSchema`
     - `environment`: `QboEnvironmentSchema`
     - `redirect_uri`: `z.string()`
     - `company_name`: `z.string().nullable()`
     - `realm_id_masked`: `z.string().nullable()`
     - `access_token_expires_at`: `z.string().nullable()`
     - `refresh_token_expires_at`: `z.string().nullable()`
     - `last_refresh_error`: `z.string().nullable()`
   - **`QboAccountOptionSchema`:**
     - `id`: `z.string().trim().min(1)`
     - `name`: `z.string().trim().min(1)`
     - `fully_qualified_name`: `z.string().trim().min(1)`
     - `account_type`: `z.string().trim().min(1)`
     - `account_sub_type`: `z.string().nullable().default(null)`
     - `active`: `z.boolean().default(true)`
     - `current_balance`: `z.number().nullable().default(null)`
   - **`QboCoaMappingSchema` (8 COA Slots):**
     ```ts
     export const QboCoaMappingSchema = z
       .object({
         partsSalesAccount: z.string().trim().max(120).nullable().optional().default(null),
         laborSalesAccount: z.string().trim().max(120).nullable().optional().default(null),
         subletSalesAccount: z.string().trim().max(120).nullable().optional().default(null),
         feesAccount: z.string().trim().max(120).nullable().optional().default(null),
         salesTaxPayableAccount: z.string().trim().max(120).nullable().optional().default(null),
         coreLiabilityAccount: z.string().trim().max(120).nullable().optional().default(null),
         discountsAccount: z.string().trim().max(120).nullable().optional().default(null),
         clearingBankAccount: z.string().trim().max(120).nullable().optional().default(null),
       })
       .strict();
     ```
   - **`QboSyncSettingsDtoSchema`:**
     - `shop_id`: `UuidSchema`
     - `auto_sync_on_finalize`: `z.boolean()`
     - `daily_auto_sync_enabled`: `z.boolean()`
     - `daily_sync_hour_local`: `z.number().int().min(0).max(23)`
     - `coa_mapping`: `QboCoaMappingSchema`
     - `cached_accounts`: `z.array(QboAccountOptionSchema)`
     - `accounts_fetched_at`: `z.string().nullable()`
     - `last_auto_sync_at`: `z.string().nullable()`
     - `last_auto_sync_status`: `z.enum(['SUCCEEDED', 'PARTIAL', 'FAILED']).nullable()`
     - `last_auto_sync_error`: `z.string().nullable()`
     - `updated_at`: `z.string()`
   - **`UpdateQboSyncSettingsBodySchema`:**
     - `auto_sync_on_finalize`: `z.boolean().optional()`
     - `daily_auto_sync_enabled`: `z.boolean().optional()`
     - `daily_sync_hour_local`: `z.number().int().min(0).max(23).optional()`
     - `coa_mapping`: `QboCoaMappingSchema.partial().optional()`
2. **`packages/contracts/src/adapters.ts`:**
   - Extend `QboSyncCredentials` cleanly (all new fields optional so V1.13 callers require zero changes):
     - `accessTokenExpiresAt?: string | null;`
     - `refreshTokenExpiresAt?: string | null;`
     - `companyName?: string | null;`
     - `coaMapping?: Partial<QboCoaMapping> | null;`
     - `qboAccounts?: readonly QboAccountOption[];`
3. **`packages/contracts/src/index.ts`:** Re-export `export * from './v115.js';`.
4. **Tests (`packages/contracts/tests/contracts.test.ts`):** Verify `QboOAuthStartBodySchema` allows `/counter/settings` & `/counter/reports?tab=qbo`, rejects `https://evil.example`, `//evil.example`, `/counter/../admin`, `/portal/login`; verify `QboCoaMappingSchema`, `UpdateQboSyncSettingsBodySchema` (`hour` `0..23` bounds), and `QboAccountOptionSchema`.

### 3.2 Intuit OAuth, Host Allowlist, Live QBO v3 & COA Mapper (`apps/adapters/src/providers/accounting.ts`)

1. **Intuit Host Allowlist & SSRF Redirect Firewall (`assertAllowedIntuitUrl`):**
   - Exact allowlisted hostnames:
     - `'oauth.platform.intuit.com'`
     - `'developer.api.intuit.com'`
     - `'quickbooks.api.intuit.com'`
     - `'sandbox-quickbooks.api.intuit.com'`
   - Enforces `protocol === 'https:'`, `(port === '' || port === '443')`, `username === '' && password === ''`; throws `AccountingAdapterError('QBO_HOST_FORBIDDEN', ..., 403)` on any non-allowlisted URL.
   - Export helper `intuitFetch(fetchFn, url, init, timeoutMs)` that calls `assertAllowedIntuitUrl(url)`, enforces `AbortController` timeout (`8000ms` default), passes **`redirect: 'manual'`**, and rejects `res.status >= 300 && res.status < 400` with `AccountingAdapterError('QBO_REDIRECT_BLOCKED', ..., 502)`.
   - Also export `QBO_OAUTH_AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2'` and `QBO_OAUTH_SCOPE = 'com.intuit.quickbooks.accounting'` + `buildQboAuthorizeUrl({ clientId, redirectUri, state })`.
2. **OAuth 2.0 Lifecycle Helpers (exported functions + `fetchFn` injection for unit testing):**
   - `exchangeAuthorizationCode({ clientId, clientSecret, code, redirectUri, fetchFn?, timeoutMs? })`:
     - `POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` with `Basic ${base64(clientId:clientSecret)}` and `application/x-www-form-urlencoded` (`grant_type=authorization_code`, `code`, `redirect_uri`).
     - Returns `{ accessToken, refreshToken, expiresIn, xRefreshTokenExpiresIn, tokenType }`.
     - Maps HTTP `400`/`401` Intuit JSON `{ error, error_description }` cleanly to `AccountingAdapterError(error === 'invalid_grant' ? 'QBO_INVALID_GRANT' : 'QBO_OAUTH_EXCHANGE_FAILED', ..., 400|502)`.
   - `refreshOAuthTokens({ clientId, clientSecret, refreshToken, fetchFn?, timeoutMs? })`:
     - `POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` (`grant_type=refresh_token`, `refresh_token`).
     - Returns `{ accessToken, refreshToken, expiresIn, xRefreshTokenExpiresIn, tokenType }`, defaulting `refreshToken` to the prior token only if Intuit omits it (Intuit normally issues a new rolling `refresh_token`).
     - Throws `AccountingAdapterError('QBO_INVALID_GRANT', ..., 401)` when Intuit returns `400`/`401` with `error === 'invalid_grant'` so the API layer can set `reconnect_required = true` without wiping BYO app keys; throws `AccountingAdapterError('QBO_TOKEN_REFRESH_FAILED', ..., 502)` on transient 5xx/timeouts.
   - `revokeOAuthToken({ clientId, clientSecret, token, fetchFn?, timeoutMs? })`:
     - `POST https://developer.api.intuit.com/v2/oauth2/tokens/revoke` with `Basic` header and `{ token }` JSON body; returns `{ revoked: boolean }` without crashing on `400`/`401` already-revoked responses.
3. **Company Info, COA Account Discovery & Deterministic `suggestCoaMapping`:**
   - `fetchCompanyInfo({ creds, fetchFn?, timeoutMs? })`:
     - `GET ${baseUrl}/companyinfo/${encodeURIComponent(realmId)}?minorversion=73` -> returns `{ companyName, legalName, country }`. Propagates `statusCode: 401` (`QBO_UNAUTHORIZED`) on HTTP `401` so `executeWithQboRetry` can trigger a single forced refresh!
   - `fetchAccounts({ creds, fetchFn?, timeoutMs? })`:
     - `GET ${baseUrl}/query?query=${encodeURIComponent('SELECT * FROM Account MAXRESULTS 200')}&minorversion=73`
     - Maps Intuit `QueryResponse.Account[]` to `QboAccountOption[]` sorted deterministically by `name ASC`. Propagates `statusCode: 401` (`QBO_UNAUTHORIZED`) on HTTP `401`.
   - `suggestCoaMapping(accounts: readonly QboAccountOption[]): QboCoaMapping`:
     - Pure deterministic function filtering `active !== false` and scoring each of the 8 slots (`partsSalesAccount`, `laborSalesAccount`, `subletSalesAccount`, `feesAccount`, `salesTaxPayableAccount`, `coreLiabilityAccount`, `discountsAccount`, `clearingBankAccount`) by exact `account_sub_type` -> `account_type` + regex name keywords -> safe `account_type` fallback, breaking ties deterministically by `name.localeCompare` and `id`. Returns `account.id` for each matched slot (or `null`).
4. **Upgraded `QuickBooksAdapter` Payloads, Entity Ref Resolution & Full `pullUpdates`:**
   - Update `postEntity` and `pullUpdates` to route HTTP via `intuitFetch(..., { redirect: 'manual' })` and throw `AccountingAdapterError('QBO_UNAUTHORIZED', ..., 401)` specifically on HTTP `401` (preserving `502 QBO_API_ERROR` on other non-OK statuses).
   - Add `resolveCustomerRef(customer, creds)` and `resolveVendorRef(vendor, creds)` on `QuickBooksAdapter`: queries `SELECT * FROM Customer WHERE DisplayName = '...' MAXRESULTS 1` (or `Vendor`), creating the QBO Customer/Vendor if missing, returning `{ value: qboId, name: displayName }`.
   - Upgrade `buildQboInvoicePayload(invoice, lines, customer, options?)`, `buildQboPaymentPayload(payment, qboInvoiceId, customer, options?)`, and `buildQboBillPayload(po, poLines, vendor, options?)`:
     - **Backward Compatible:** When `options` is omitted, existing behavior (`adapters.test.ts:731-738`) works identically.
     - **COA & Ref Aware:** When `options` includes `coaMapping`, `qboAccounts`, `qboCustomerId`, `qboVendorId`:
       - `buildQboInvoicePayload`: uses `qboCustomerId` in `CustomerRef.value`; maps each line's `line_type` to the shop's COA slot (`PART` -> `partsSalesAccount`, `REPAIR_LABOR`/`DIAGNOSTIC_LABOR` -> `laborSalesAccount`, `SUBLET` -> `subletSalesAccount`, `SHOP_SUPPLIES`/`HAZMAT`/`ENVIRONMENTAL_FEE`/`SHOP_FEE` -> `feesAccount`, `CORE` -> `coreLiabilityAccount`, `DISCOUNT` -> `discountsAccount` with `DiscountLineDetail.DiscountAccountRef`), resolving `{ value, name }` from `qboAccounts` when present; sets `TxnTaxDetail` with `salesTaxPayableAccount` metadata.
       - `buildQboPaymentPayload`: uses `qboCustomerId` in `CustomerRef.value` and emits `DepositToAccountRef` from `coaMapping.clearingBankAccount` when configured.
       - `buildQboBillPayload`: uses `qboVendorId` in `VendorRef.value` and emits `AccountBasedExpenseLineDetail.AccountRef` from `coaMapping.partsSalesAccount` (fallback `'Parts Inventory / COGS'`) resolved against `qboAccounts`.
   - Upgrade `pullUpdates({ sinceIso, creds })`:
     - Executes **both** `SELECT * FROM Payment${sinceFilter} MAXRESULTS 50` and `SELECT * FROM Invoice${sinceFilter} MAXRESULTS 50` against `${auth.baseUrl}/query?...&minorversion=73`, returning merged `{ payments, invoices }`.
5. **Unit Tests (`apps/adapters/tests/adapters.test.ts`):**
   - Allowlist & SSRF redirect blocking (`http://`, non-Intuit host, `302` redirect -> `QBO_REDIRECT_BLOCKED`).
   - `exchangeAuthorizationCode`, `refreshOAuthTokens` (rolling token + `invalid_grant`), `revokeOAuthToken`, `fetchCompanyInfo`, `fetchAccounts`.
   - `suggestCoaMapping` deterministic scoring across realistic QBO account trees (Income, Other Current Liability, Undeposited Funds, Bank, Discounts).
   - COA-mapped `buildQboInvoicePayload`, `buildQboPaymentPayload` (`DepositToAccountRef`), `buildQboBillPayload`, and dual `Payment` + `Invoice` `pullUpdates`.

### 3.3 Background Scheduler (`apps/worker/src/jobs/qbo-scheduler.ts` & `apps/worker/src/index.ts`)

1. **`apps/worker/src/jobs/qbo-scheduler.ts`:**
   - Export `runDueQboAutoSyncs(pool, options?: { now?: Date; fetchFn?: typeof fetch; keyring?: SecretKeyring; qboClientId?: string | null; qboClientSecret?: string | null; limit?: number }): Promise<RunDueQboAutoSyncsResult>`.
   - **Due-Shop Discovery:** Queries `SELECT shop_id, timezone, daily_sync_hour_local, last_auto_sync_at FROM public.list_qbo_daily_sync_candidates()` (no RLS loosening!).
   - **Local-Timezone Hour/Day Idempotency (`isShopDueForDailyQboSync`):**
     - Formats `now` in `shop.timezone` (via `Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })` with safe `'America/Los_Angeles'` fallback).
     - Due iff `localHour >= daily_sync_hour_local` AND (`last_auto_sync_at === null` OR `localDate(last_auto_sync_at) < todayLocalDate`).
   - **3-Phase Lock-Free Per-Shop Sync (Using `withTenantTx`):**
     - **Phase 1 (`withTenantTx`):** Read & decrypt `shop_integrations` (`provider = 'quickbooks'`) + `qbo_sync_settings` + up to 25 unsynced/failed `invoices`, `payments`, `purchase_orders`, and existing `accounting_sync_records`. Release PG connection before HTTPS.
     - **Phase 2 (no PG lock):** Refresh token if expired/within 5 min (via `refreshOAuthTokens`) -> record refreshed encrypted tokens immediately in short `withTenantTx` if rotated -> run `QuickBooksAdapter` push + `pullUpdates` (catching per-entity errors into `FAILED` outcomes).
     - **Phase 3 (`withTenantTx`):** Upsert `accounting_sync_records`, reconcile pulled payments (with `calculateInvoiceBalance` + `INVOICED -> CLOSED` if paid), and update `qbo_sync_settings` (`last_auto_sync_at = now()`, `last_auto_sync_status = 'SUCCEEDED' | 'PARTIAL' | 'FAILED'`, `last_auto_sync_error`). Advancing `last_auto_sync_at` on `FAILED` guarantees a broken credential never tight-loops every 60s worker tick.
2. **`apps/worker/src/index.ts`:**
   - Export `runDueQboAutoSyncs` + types, load optional `keyring` / `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` in `WorkerRuntimeConfig`, and invoke `runDueQboAutoSyncs(runtime.pool, ...)` alongside `runDueNhtsaSyncSchedules` inside `tickWorkerOnce` (isolating errors so neither scheduler starves the other).
3. **Unit Tests (`apps/worker/tests/worker.test.ts`):**
   - `isShopDueForDailyQboSync` timezone boundary tests (before target hour, at/after target hour, already ran today in local TZ, ran yesterday in local TZ).
   - End-to-end mocked `runDueQboAutoSyncs` with expired token refresh + push/pull + `last_auto_sync_status` update and `invalid_grant` safe `FAILED` recording without tight-looping.

---

## 4. Stage 2B Disjoint Ownership & Implementation Contracts

### 4.1 Disjoint File Ownership Matrix

| Agent | Exclusive Write Scope (Zero Overlap) |
| :--- | :--- |
| **Stage 2A (`db-v12-builder`)** | `packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql`, `packages/db/src/schema.ts`, `packages/contracts/src/{v115,adapters,index}.ts`, `packages/contracts/tests/contracts.test.ts`, `apps/adapters/src/providers/accounting.ts`, `apps/adapters/tests/adapters.test.ts`, `apps/worker/src/jobs/qbo-scheduler.ts`, `apps/worker/src/index.ts`, `apps/worker/tests/worker.test.ts` |
| **Stage 2B (`api-builder`)** | `apps/api/src/config.ts`, `apps/api/src/db.ts`, `apps/api/src/server.ts`, `apps/api/src/qbo-service.ts` (shared token/sync service), `apps/api/src/routes/{accounting-sync,integrations,invoices-exports}.ts`, `apps/api/tests/v115.test.ts` |
| **Stage 2B (`counter-ui-builder`)** | `apps/web/src/lib/api-client.ts`, `apps/web/src/components/counter/QboSyncPanel.tsx`, `apps/web/src/app/(counter)/counter/settings/page.tsx` |
| **Stage 3 (`qa-security-verifier`)** | `tests/rls/{rls-penetration,explain-latency}.test.ts`, `tests/e2e/stage17-v115.spec.ts` |

---

### 4.2 `@api-builder` Spec (`apps/api/`)

#### A. Config, Context & DI (`config.ts`, `db.ts`, `server.ts`)
- `apps/api/src/config.ts`: Add `qboClientId: string | null`, `qboClientSecret: string | null`, `qboEnvironment: 'production' | 'sandbox'`, `qboRedirectUri: string | null` loaded from `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_ENVIRONMENT` (default `'production'`), `QBO_REDIRECT_URI`.
- `apps/api/src/db.ts` & `apps/api/src/server.ts`: Add `qboFetchFn?: typeof fetch` to `BuildAppOptions` and `AppContext` (`qboFetchFn: options.qboFetchFn ?? fetch`) so `apps/api/tests/v115.test.ts` can inject deterministic Intuit OAuth/v3 handlers cleanly without monkeypatching global `fetch`.

#### B. Shared QBO OAuth, Token-Refresh & 3-Phase Sync Service (`apps/api/src/qbo-service.ts`)
1. **Dual-Mode Client Resolution (`resolveQboAppClient`):**
   - Checks shop `shop_integrations` (`provider = 'quickbooks'`) decrypted `client_id` & `client_secret` first (`oauth_mode = 'byo'`).
   - Falls back to `ctx.config.qboClientId` & `ctx.config.qboClientSecret` (`oauth_mode = 'platform'`).
   - Otherwise `oauth_mode = 'unconfigured'`.
   - **Redirect URI Derivation:** Uses `ctx.config.qboRedirectUri` if set; otherwise validates the request `Origin` / `Referer` / `Host` against `ctx.config.corsOrigins` (falling back to `ctx.config.appOrigin`) and builds `${origin}/api/v1/accounting/qbo/oauth/callback`.
2. **Non-Locking Token Refresh (`ensureFreshQboAccessToken`) + `401` Single Retry (`executeWithQboRetry`):**
   - **Step 1 (Short Read Tx):** Load & decrypt `shop_integrations` (`provider = 'quickbooks'`). Reject `428 PARTNER_CREDENTIALS_REQUIRED` (`{ provider: 'quickbooks', reconnect_required: true }`) if missing `access_token`/`realm_id` or `reconnect_required === true`. Return immediately if `!forceRefresh` and `access_token_expires_at` is `> Date.now() + 5 * 60_000`.
   - **Step 2 (Single-Flight Outside PG Tx):** Coalesce by `shopId` in an in-process `Map<string, Promise<...>>`. Call `refreshOAuthTokens` (`ctx.qboFetchFn`).
   - **Step 3 (Short `FOR UPDATE` Commit Tx):** Lock `shop_integrations` row (`FOR UPDATE`), merge rotated `access_token`, rolling `refresh_token`, `access_token_expires_at`, `refresh_token_expires_at`, `reconnect_required: false`, `last_refresh_error: null`, encrypt with `encryptTenantSecret`, update `is_active = true, last_verified_at = now()`. On `QBO_INVALID_GRANT`, atomically preserve `client_id`/`client_secret`/`realm_id`/`company_name` while clearing `access_token`/`refresh_token`, setting `reconnect_required = true`, `is_active = false`, appending `audit_logs` (`QBO_TOKEN_REVOKED_OR_EXPIRED`), and throwing `428 PARTNER_CREDENTIALS_REQUIRED`. On transient 5xx/timeout, preserve tokens and throw `502 QBO_TOKEN_REFRESH_FAILED`.
   - **`executeWithQboRetry`:** Runs `ensureFreshQboAccessToken(false)` -> runs callback -> if `AccountingAdapterError` has `statusCode === 401`, calls `ensureFreshQboAccessToken(true)` **outside PG lock** and retries **once**.
3. **3-Phase Non-Blocking Push & Pull (`runQboPushSync`, `runQboPullSync`):**
   - **Phase 1 (Short Read Tx):** Check `idempotency_keys` (`scope = 'QBO_SYNC'`), load QBO creds + `qbo_sync_settings` (`coa_mapping_jsonb`, `cached_accounts_jsonb`), load candidate `invoices` + `line_items` + `customers`, `payments`, `purchase_orders` + `po_lines` + `vendors`, and prior `accounting_sync_records`. Commit & release PG client.
   - **Phase 2 (Lock-Free HTTPS I/O):** In `SANDBOX` mode, synthesize deterministic sandbox records (`sandbox-qbo-...`, `SANDBOX PREVIEW — NOT LIVE QUICKBOOKS ONLINE`). In `LIVE` mode, execute `QuickBooksAdapter` calls inside `executeWithQboRetry` (resolving QBO `CustomerRef`/`VendorRef` once per customer/vendor in the batch, passing `coaMapping` + `cachedAccounts`, chaining newly synced `qboInvoiceId` to same-batch `PAYMENT` pushes, and catching per-entity failures into `{ status: 'FAILED', lastError }` so partial failures never abort healthy entities).
   - **Phase 3 (Short Atomic Commit Tx):** Upsert `accounting_sync_records` (`ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO UPDATE`, preserving existing `external_id`/`sync_token` if a re-sync fails while recording `status = 'FAILED'` + `last_error`), insert `idempotency_keys`, append `audit_logs`, commit, then publish `ctx.events.publish(shopId, 'accounting.synced', ...)`.
4. **Credential Merge Helper (`routes/integrations.ts` & `qbo-service.ts`):**
   - When `PUT /v1/shop/integrations/quickbooks` saves `client_id` / `client_secret` / `environment`, merge with any existing decrypted QBO fields (unless explicitly replaced) and preserve `masked_preview` without returning secrets in any response.

#### C. Complete Route Contract (`apps/api/src/routes/accounting-sync.ts`)

1. **`GET /v1/accounting/qbo/oauth/config`** (`requireAuth`):
   - Returns `QboOAuthConfigDto`: `oauth_mode`, `platform_configured`, `byo_configured`, `can_connect`, `connected`, `reconnect_required`, `token_health`, `environment`, `redirect_uri`, `company_name`, `realm_id_masked`, `access_token_expires_at`, `refresh_token_expires_at`, `last_refresh_error`. Never exposes `client_secret`, `access_token`, or `refresh_token`.
2. **`POST /v1/accounting/qbo/oauth/start`** (`requireAuth` + `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`):
   - Validates body with `QboOAuthStartBodySchema` (`return_to` strictly `/counter/settings` or `/counter/reports`).
   - Resolves app client (`428 PARTNER_CREDENTIALS_REQUIRED` if `unconfigured`).
   - Generates `rawState = randomBytes(32).toString('base64url')`, hashes `stateHash = sha256(rawState)`, inserts into `qbo_oauth_states` (`expires_at = now() + interval '10 minutes'`), appends `audit_logs` (`QBO_OAUTH_START`), and returns `{ authorize_url, environment, redirect_uri, expires_at }`.
3. **`GET /v1/accounting/qbo/oauth/callback`**:
   - Extracts `session = extractSession(request, ctx.config)`. If `!session`, redirects `302` to `/counter/settings?qbo=error&reason=session_required` (zero token exchange, zero DB writes).
   - Inside `runTenantTx(ctx, session.shopId, session.userId, ...)`, atomically consumes `state`:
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
     If missing/expired/already-consumed/wrong-user/wrong-shop -> redirects `302` to `/counter/settings?qbo=error&reason=invalid_or_expired_state`.
   - Re-validates `safeReturnTo = normalizeQboReturnTo(stateRow.return_to)` (open-redirect defense-in-depth).
   - If Intuit returned `?error=...`, redirects `302` to `${safeReturnTo}?qbo=error&reason=access_denied`.
   - Validates `code` non-empty and `realmId` matches `/^[0-9]{5,24}$/` (else redirects `302` to `${safeReturnTo}?qbo=error&reason=invalid_realm_id`).
   - **Outside PG lock:** Resolves app client (`client_id`, `client_secret`), calls `exchangeAuthorizationCode` + best-effort `fetchCompanyInfo`, then inside a short `runTenantTx` merges tokens + `realm_id` + `company_name` + expiry timestamps + `reconnect_required: false` into encrypted `shop_integrations` (`provider = 'quickbooks'`, `is_active = true`), appends `audit_logs` (`QBO_OAUTH_CONNECTED`), publishes `accounting.synced`, and responds `302` to `${safeReturnTo}?qbo=connected`.
4. **`POST /v1/accounting/qbo/oauth/disconnect`** (`requireAuth` + `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`):
   - Reads current tokens in short `runTenantTx`, best-effort revokes via `revokeOAuthToken` outside PG lock (swallowing already-revoked 400/401), then inside short `runTenantTx` clears `access_token`, `refresh_token`, `realm_id`, `company_name`, `access_token_expires_at`, `refresh_token_expires_at`, sets `reconnect_required: false`, `is_active = false` (preserving BYO `client_id`/`client_secret` if present!), appends `audit_logs` (`QBO_OAUTH_DISCONNECTED`), and returns `{ ok: true, connected: false }`.
5. **`GET /v1/accounting/qbo/accounts`** (`requireAuth` + `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`):
   - Supports `?refresh=1` (or refreshes when `cached_accounts` empty or stale).
   - Executes `fetchAccounts` via `executeWithQboRetry` outside PG locks, computes `suggested_mapping = suggestCoaMapping(accounts)`, persists `cached_accounts_jsonb` + `accounts_fetched_at` in `qbo_sync_settings`, and returns `{ accounts, suggested_mapping, fetched_at }`.
6. **`GET /v1/accounting/qbo/settings` & `PUT /v1/accounting/qbo/settings`**:
   - `GET` (`requireAuth`): Returns `QboSyncSettingsDto` (creating default row on-the-fly or returning defaults `{ auto_sync_on_finalize: false, daily_auto_sync_enabled: false, daily_sync_hour_local: 22, coa_mapping: {...}, cached_accounts: [] }`).
   - `PUT` (`requireAuth` + `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`): Validates `UpdateQboSyncSettingsBodySchema`, upserts `qbo_sync_settings`, appends `audit_logs` (`QBO_SETTINGS_UPDATED`), returns `{ settings }`.
7. **`GET /v1/accounting/qbo/status`, `POST /v1/accounting/qbo/sync`, `POST /v1/accounting/qbo/pull`:**
   - Extend `GET /v1/accounting/qbo/status` with `oauth_mode`, `company_name`, `token_health`, `reconnect_required`, `access_token_expires_at`, and `coa_mapped_count` while keeping all existing V1.13 fields intact.
   - Route `POST /v1/accounting/qbo/sync` and `POST /v1/accounting/qbo/pull` through the 3-phase `qbo-service.ts` implementation.

#### D. Best-Effort Post-Finalize Hook (`apps/api/src/routes/invoices-exports.ts`)
In `POST /v1/repair-orders/:id/finalize-invoice`, **after** `runTenantTx` commits and `ctx.events.publish(session.shopId, 'invoice.finalized', ...)` runs:
- Call `triggerAutoSyncOnFinalize(ctx, { shopId: session.shopId, userId: session.userId, invoiceId: String(invoice.id) })` wrapped in `try { ... } catch { /* best-effort: never fail invoice finalization */ }`.
- Checks `qbo_sync_settings.auto_sync_on_finalize` and active QBO creds; if both true, runs `runQboPushSync` (`mode: 'LIVE'`, `entity_types: ['INVOICE']`, `invoice_ids: [invoiceId]`, `idempotency_key: 'auto-finalize:' + invoiceId`) so finalization always returns `201 Created { invoice }` even if Intuit is unreachable.

#### E. API Integration Tests (`apps/api/tests/v115.test.ts`)
Must verify end-to-end against real PG17 + `qboFetchFn`:
1. Dual-mode `GET /v1/accounting/qbo/oauth/config` (`unconfigured`, `platform`, `byo`) without leaking `client_secret` or tokens.
2. `POST /v1/accounting/qbo/oauth/start` open-redirect rejection (`https://evil.example`, `//evil.example`, `/portal/login`) -> `400 VALIDATION_ERROR`; valid `/counter/settings` & `/counter/reports` -> `200` + hashed `qbo_oauth_states` row.
3. `GET /v1/accounting/qbo/oauth/callback`:
   - Rejects missing session, invalid/expired/replayed `state`, cross-user/cross-shop `state`, and non-numeric `realmId` without calling Intuit or mutating `shop_integrations`.
   - Valid callback atomically consumes `state`, exchanges code, fetches `CompanyName`, encrypts & stores `access_token` + `refresh_token`, and redirects `302` to `/counter/settings?qbo=connected`.
4. Automatic token refresh & rolling `refresh_token` rotation when `access_token_expires_at` is expired, single `401` retry on live `POST /sync` & `POST /pull`, and `invalid_grant` marking `reconnect_required: true` while preserving BYO `client_id`/`client_secret` (`428 PARTNER_CREDENTIALS_REQUIRED`).
5. Live 3-phase `POST /sync` (Invoice + Payment + Bill with COA mapping + partial per-entity `FAILED` isolation) and `POST /pull` (`Payment` + `Invoice` reconciliation closing `INVOICED` ROs cleanly).
6. `GET /v1/accounting/qbo/accounts` + `suggestCoaMapping` + `GET/PUT /v1/accounting/qbo/settings`.
7. `auto_sync_on_finalize` best-effort trigger: succeeds when QBO responds 200, and still returns `201 Created` when Intuit returns `503`/timeout while recording `FAILED` in `accounting_sync_records`.
8. `POST /v1/accounting/qbo/oauth/disconnect` revokes token, clears OAuth tokens, and preserves BYO `client_id`/`client_secret` (plus cross-shop RLS isolation on `qbo_oauth_states` & `qbo_sync_settings`).

---

### 4.3 `@counter-ui-builder` Spec (`apps/web/`)

#### A. API Client (`apps/web/src/lib/api-client.ts`)
Extend `QboStatusResponse` (adding `oauth_mode`, `company_name`, `token_health`, `reconnect_required`, `access_token_expires_at`, `coa_mapped_count`) and add V1.15 methods on `qboApi`:
- `getOAuthConfig: () => apiFetch<QboOAuthConfigDto>('/v1/accounting/qbo/oauth/config')`
- `startOAuth: (body: QboOAuthStartBody) => apiFetch<{ authorize_url: string; environment: QboEnvironment; redirect_uri: string; expires_at: string }>('/v1/accounting/qbo/oauth/start', { method: 'POST', body })`
- `disconnectOAuth: () => apiFetch<{ ok: boolean; connected: boolean }>('/v1/accounting/qbo/oauth/disconnect', { method: 'POST', body: {} })`
- `getAccounts: (opts?: { refresh?: boolean }) => apiFetch<{ accounts: QboAccountOption[]; suggested_mapping: QboCoaMapping; fetched_at: string }>('/v1/accounting/qbo/accounts' + (opts?.refresh ? '?refresh=1' : ''))`
- `getSettings: () => apiFetch<{ settings: QboSyncSettingsDto }>('/v1/accounting/qbo/settings')`
- `updateSettings: (body: UpdateQboSyncSettingsBody) => apiFetch<{ settings: QboSyncSettingsDto }>('/v1/accounting/qbo/settings', { method: 'PUT', body })`

#### B. `Z60` Upgraded QuickBooks Sync Panel (`apps/web/src/components/counter/QboSyncPanel.tsx`)
- Preserves `data-testid="z55-qbo-sync-panel"` AND adds `data-testid="z60-qbo-sync-panel"` (wrapper or inner header marker—specifically keep `z55-qbo-sync-panel` on the outer `<Card>` for V1.13 E2E compatibility and place `data-testid="z60-qbo-panel-header"` / `z60` hooks cleanly inside, or `data-testid="z55-qbo-sync-panel"` + `data-z60="true"`!). Let's keep `data-testid="z55-qbo-sync-panel"` on the outer `<Card>` so existing `stage15` tests never break, and use exact `qbo-*` `data-testid`s inside for V1.15!
- **Top Status Badges & 1-Click Connect Action:**
  - Company / Connection Badge (`data-testid="qbo-company-badge"`): `"Connected: <company_name>"` (or `"Not Connected"` / `"Reconnect Required"`).
  - Token-Health Badge (`data-testid="qbo-token-health-badge"`): `HEALTHY` (`pass`), `EXPIRING_SOON` (`warn`), `RECONNECT_REQUIRED` / `REFRESH_EXPIRED` (`urgent`), `DISCONNECTED` (`neutral`).
  - When `!connected` and `oauthConfig?.can_connect`: renders 1-click **"Connect to QuickBooks"** button (`data-testid="qbo-panel-connect-btn"`) calling `qboApi.startOAuth({ return_to: '/counter/reports' })` and navigating `window.location.assign(res.authorize_url)` (or **"Reconnect QuickBooks"** when `reconnect_required`).
  - When `!oauthConfig?.can_connect`: renders link to `/counter/settings?tab=byo_integrations` (`data-testid="qbo-panel-setup-link"`).
  - Reads `?qbo=connected` / `?qbo=error&reason=...` query params on mount to display an immediate status/error banner (`data-testid="qbo-sync-status-banner"`).
  - Retains `qbo-mode-select` (`LIVE` / `SANDBOX`), `qbo-sandbox-badge`, `qbo-sync-push-btn`, `qbo-sync-pull-btn`, and per-entity ledger table showing `SYNCED`, `FAILED` (+ `last_error`), and `SANDBOX_PREVIEW` badges cleanly across `1440px`, `720px`, and `344px` (`0px` horizontal overflow).

#### C. `/counter/settings` QuickBooks OAuth, COA Auto-Mapper & Auto-Sync Card (`apps/web/src/app/(counter)/counter/settings/page.tsx`)
In the `byo_integrations` tab (replacing the generic raw-token 6-input form for `provider === 'quickbooks'` with a dedicated **`Z60` QuickBooks Online Card** while keeping all other `BYO_PROVIDER_SPECS` cards intact):
- **Auto-Tab on OAuth Return:** Extend the `?tab=...` `useEffect` so `?qbo=connected` or `?qbo=error` automatically opens `activeTab = 'byo_integrations'` and surfaces a clear banner (`data-testid="qbo-oauth-callback-banner"`).
- **Exact `data-testid` Contract on the QuickBooks Settings Card:**
  - Outer card: `data-testid="integration-card-quickbooks"`
  - Connection & Company badge: `data-testid="qbo-settings-company-badge"` (e.g. `Connected: Acme Auto Repair` or `Not Connected`)
  - Token-Health badge: `data-testid="qbo-settings-token-health-badge"` (`HEALTHY` | `EXPIRING_SOON` | `REFRESH_EXPIRED` | `RECONNECT_REQUIRED` | `DISCONNECTED`)
  - OAuth Mode badge: `data-testid="qbo-settings-mode-badge"` (`Platform OAuth` | `Self-Hosted BYO` | `Setup Required`)
  - Environment selector (`production` | `sandbox`): `data-testid="qbo-settings-env-select"`
  - **1-Click Connect / Disconnect Buttons:**
    - `data-testid="qbo-connect-btn"` (`Connect to QuickBooks` / `Reconnect QuickBooks`) — calls `qboApi.startOAuth({ environment, return_to: '/counter/settings' })` and navigates to `authorize_url` (enabled whenever `can_connect` is true, OR prompts user to save BYO Client ID & Secret first).
    - `data-testid="qbo-disconnect-btn"` (`Disconnect QuickBooks`) — calls `qboApi.disconnectOAuth()`, refreshes config without losing BYO `client_id`/`client_secret`.
  - **Collapsible 3-Step Self-Hosted Client ID / Client Secret Setup (`<details>` or controlled toggle):**
    - Toggle button: `data-testid="qbo-byo-setup-toggle"` (`Self-Hosted App Credentials (3-Step Setup)`) — auto-expanded when `oauth_mode === 'unconfigured'`, collapsed by default when platform-managed or already connected.
    - Step 1 Redirect URL display + 1-click Copy button: `data-testid="qbo-redirect-uri-text"` (`<origin>/api/v1/accounting/qbo/oauth/callback`) and `data-testid="qbo-copy-redirect-btn"` (`Copy Redirect URL` -> copies to clipboard + sets `Copied!` state).
    - Step 2 Inputs: `data-testid="qbo-byo-client-id-input"` and `data-testid="qbo-byo-client-secret-input"` (`type="password"`).
    - Step 3 Save App Keys button: `data-testid="qbo-byo-save-btn"` (calls `integrationsApi.save('quickbooks', ...)` and refreshes `qboApi.getOAuthConfig()`).
  - **Chart-of-Accounts Auto-Mapper (8 Slots):**
    - Fetch Accounts button: `data-testid="qbo-fetch-accounts-btn"` (`Fetch Accounts & Auto-Map`) — calls `qboApi.getAccounts({ refresh: true })`, populates account options, and applies `suggested_mapping` for any unmapped slots (plus a separate **"Apply Auto-Map Suggestions"** button `data-testid="qbo-automap-btn"` when accounts are already loaded!).
    - 8 `<Select>` dropdowns (full-width `grid-cols-1 sm:grid-cols-2 gap-3`):
      1. `data-testid="qbo-coa-select-partsSalesAccount"` (Parts Sales)
      2. `data-testid="qbo-coa-select-laborSalesAccount"` (Labor Sales)
      3. `data-testid="qbo-coa-select-subletSalesAccount"` (Sublet Sales)
      4. `data-testid="qbo-coa-select-feesAccount"` (Shop Supplies & Fees)
      5. `data-testid="qbo-coa-select-salesTaxPayableAccount"` (Sales Tax Payable)
      6. `data-testid="qbo-coa-select-coreLiabilityAccount"` (Core Deposit Liability)
      7. `data-testid="qbo-coa-select-discountsAccount"` (Discounts Given)
      8. `data-testid="qbo-coa-select-clearingBankAccount"` (Clearing / Deposit Bank Account)
  - **Auto-Sync Schedule Toggles & Save:**
    - `data-testid="qbo-toggle-auto-sync-finalize"` (checkbox/switch: `Auto-sync invoice to QuickBooks on finalize`)
    - `data-testid="qbo-toggle-daily-auto-sync"` (checkbox/switch: `Enable daily automatic background sync`)
    - `data-testid="qbo-daily-sync-hour-select"` (0..23 local hour selector)
    - `data-testid="qbo-save-settings-btn"` (`Save QBO Mapping & Auto-Sync`) — calls `qboApi.updateSettings(...)`.
    - Last auto-sync status line (`data-testid="qbo-last-autosync-status"`).
- **Responsive & Touch-Target Hygiene:** All buttons `min-h-[44px]` or compact consistent height with `shrink-0`, `grid-cols-1 lg:grid-cols-2` / `sm:grid-cols-2`, zero clipped badges or horizontal overflow at `1440px`, `720px`, and `344px`, and WCAG AA contrast in both Light (`Daylight`) and Dark (`Under-Lift`) modes.

---

## 5. Stage 3 & Gate 2 Verification Criteria (`qa-security-verifier`)

### 5.1 RLS & `EXPLAIN ANALYZE` Proofs (`tests/rls/rls-penetration.test.ts`, `explain-latency.test.ts`)
- **`rls-penetration.test.ts`:**
  - Verify `relrowsecurity = true` and `relforcerowsecurity = true` on `qbo_oauth_states` and `qbo_sync_settings`.
  - Verify `om_portal` `SELECT` fails with SQLSTATE `42501` on both `qbo_oauth_states` and `qbo_sync_settings`, and `om_portal` `EXECUTE` fails with `42501` on `public.list_qbo_daily_sync_candidates()`.
  - Verify cross-tenant `SELECT` returns 0 rows and cross-tenant `INSERT` / `UPDATE` with Shop B `shop_id` inside Shop A transaction fails with SQLSTATE `42501` on both `qbo_oauth_states` and `qbo_sync_settings`.
  - Verify `seedTwoShops()` Shop A invariants (`1` customer, `100` ROs, `210` line items) remain unchanged.
- **`explain-latency.test.ts`:**
  - Run `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` `< 15 ms` with **zero `Seq Scan`** on:
    - `qbo_oauth_states` lookup by `state_hash` (`qbo_oauth_states_state_hash_key`) and unconsumed shop states (`idx_qbo_oauth_states_shop_expires`)
    - `qbo_sync_settings` PK lookup (`qbo_sync_settings_pkey`) and daily due scan (`idx_qbo_sync_settings_daily_due`).

### 5.2 Full-Stack Playwright E2E & Visual Matrix (`tests/e2e/stage17-v115.spec.ts`)
- **Settings QBO Card Flow:**
  - Navigate to `/counter/settings?tab=byo_integrations` (`integration-card-quickbooks`).
  - Expand 3-step self-hosted BYO setup (`qbo-byo-setup-toggle`), verify redirect URL contains `/api/v1/accounting/qbo/oauth/callback`, click `qbo-copy-redirect-btn`, enter mock `client_id` & `client_secret`, click `qbo-byo-save-btn`, verify `Self-Hosted BYO` badge (`qbo-settings-mode-badge`).
  - Trigger `qbo-connect-btn` (intercepting the `authorize_url` redirect in Playwright to simulate Intuit redirecting to `/api/v1/accounting/qbo/oauth/callback?code=...&state=...&realmId=...` against a local mock Intuit OAuth/v3 server or mocked route), verify redirect back to `/counter/settings?qbo=connected`, and assert `qbo-settings-company-badge` shows the connected company name and `qbo-settings-token-health-badge` shows `HEALTHY`.
  - Click `qbo-fetch-accounts-btn`, verify all 8 `qbo-coa-select-*` dropdowns auto-map cleanly, toggle `qbo-toggle-auto-sync-finalize` & `qbo-toggle-daily-auto-sync`, click `qbo-save-settings-btn`, reload and verify persistence.
- **`Z60` Reports Sync Panel Flow:**
  - Navigate to `/counter/reports`, verify `qbo-company-badge` + `qbo-token-health-badge` (`HEALTHY`) in `z55-qbo-sync-panel`, execute `LIVE` Push & Pull (plus `SANDBOX` dry-run badge check), and verify `SYNCED` rows in the ledger table.
  - Test Disconnect (`qbo-disconnect-btn`) on `/counter/settings` and verify `Not Connected` state while BYO app keys remain ready for 1-click reconnect.
- **Visual & Accessibility Matrix (Light & Dark Modes, Zero Exceptions):**
  - Capture screenshots at **`1440px`**, **`720px`**, and **`344px`** in both **Light (`Daylight`)** and **Dark (`Under-Lift`)** modes for `/counter/settings?tab=byo_integrations` (QBO card) and `/counter/reports` (`Z60` `QboSyncPanel`), plus **1:1 cropped close-ups** of:
    1. `Z60` QBO Settings Card (Company/Token-Health badges, 1-Click Connect/Disconnect, 8-slot COA Auto-Mapper & Auto-Sync toggles)
    2. `Z60` `QboSyncPanel` on `/counter/reports` (badges, Push/Pull controls, live ledger rows).
  - Assert **`0px` horizontal overflow** (`scrollWidth <= clientWidth`) at `1440px`, `720px`, and `344px`.
  - Assert **`0` `axe-core` `color-contrast` violations** in Light & Dark modes.

### 5.3 Gate 2 Command & Hygiene Checklist
- `pnpm typecheck` (all packages pass)
- `pnpm build` (all apps build cleanly)
- `pnpm test` (unit + `apps/api/tests/v115.test.ts` + `v113.test.ts` pass)
- `pnpm --filter @openmechanic/rls-tests test` (RLS + `< 15 ms` `EXPLAIN ANALYZE` pass)
- `pnpm --filter @openmechanic/e2e test:e2e` (all specs including `stage17-v115.spec.ts` pass)
- **`DEBRAND_CLEAN`:** `rg -rn -i` against banned demo strings across `apps/web/src`, `apps/api/src`, `apps/worker/src`, `apps/adapters/src`, `packages/contracts/src`, `packages/db/src/data`, and `tests/` returns **0 matches**.
- **`NO_SECRET_LITERALS` & Hygiene:** Zero hardcoded Intuit secrets or OAuth tokens anywhere in source/tests, zero leaked `/tmp` directories, zero tracked build artifacts.
