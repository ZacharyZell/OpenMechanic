import type { FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import {
  AccountingSyncRecordDtoSchema,
  EncryptedSecretEnvelopeSchema,
  QboAccountOptionSchema,
  QboCoaMappingSchema,
  QboOAuthConfigDtoSchema,
  QboSyncSettingsDtoSchema,
  decryptTenantSecret,
  encryptTenantSecret,
  type AccountingSyncRecordDto,
  type QboAccountOption,
  type QboCoaMapping,
  type QboEnvironment,
  type QboOAuthConfigDto,
  type QboOAuthMode,
  type QboSyncSettingsDto,
  type QboTokenHealth,
} from '@openmechanic/contracts';
import {
  assertTransitionRepairOrder,
  calculateInvoiceBalance,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError } from './auth.js';
import { runTenantTx, type AppContext } from './db.js';
import { sha256Json, toBigInt } from './financial-service.js';
import { harvestConfirmedFixesForRo } from './repair-info-harvester.js';
import { maskSecretValue } from './routes/integrations.js';

export const ALLOWED_INTUIT_HOSTNAMES = new Set<string>([
  'oauth.platform.intuit.com',
  'developer.api.intuit.com',
  'quickbooks.api.intuit.com',
  'sandbox-quickbooks.api.intuit.com',
]);

export const QBO_OAUTH_AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';
export const QBO_OAUTH_SCOPE = 'com.intuit.quickbooks.accounting';

export function formatCentsToDecimal(cents: bigint): string {
  const neg = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${neg}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function asBigInt(val: unknown): bigint {
  if (typeof val === 'bigint' || typeof val === 'number' || typeof val === 'string') {
    return toBigInt(val);
  }
  return 0n;
}

export function assertAllowedIntuitUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError(403, 'QBO_HOST_FORBIDDEN', `Invalid Intuit URL: ${rawUrl}`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    (parsed.port !== '' && parsed.port !== '443') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    !ALLOWED_INTUIT_HOSTNAMES.has(hostname)
  ) {
    throw new ApiError(403, 'QBO_HOST_FORBIDDEN', `Non-allowlisted Intuit host blocked: ${hostname}`);
  }
  return parsed;
}

export async function intuitFetch(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<Response> {
  assertAllowedIntuitUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      throw new ApiError(
        502,
        'QBO_REDIRECT_BLOCKED',
        `Intuit HTTP request attempted a forbidden redirect (${res.status})`,
      );
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function buildIntuitBasicAuthHeader(clientId: string, clientSecret: string): string {
  const encoded = Buffer.from(`${clientId.trim()}:${clientSecret.trim()}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}

export function buildQboAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId.trim(),
    response_type: 'code',
    scope: QBO_OAUTH_SCOPE,
    redirect_uri: input.redirectUri.trim(),
    state: input.state,
  });
  return `${QBO_OAUTH_AUTHORIZE_URL}?${params.toString()}`;
}

export interface QboOAuthTokensResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  xRefreshTokenExpiresIn: number;
  tokenType: string;
}

export async function exchangeAuthorizationCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  fetchFn: typeof fetch;
  timeoutMs?: number;
}): Promise<QboOAuthTokensResult> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code.trim(),
    redirect_uri: input.redirectUri.trim(),
  });
  const res = await intuitFetch(
    input.fetchFn,
    'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
    {
      method: 'POST',
      headers: {
        Authorization: buildIntuitBasicAuthHeader(input.clientId, input.clientSecret),
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    },
    input.timeoutMs ?? 8000,
  );
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    x_refresh_token_expires_in?: number;
    token_type?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token || !json.refresh_token) {
    const errCode =
      json.error === 'invalid_grant' ? 'QBO_INVALID_GRANT' : 'QBO_OAUTH_EXCHANGE_FAILED';
    const status = res.status === 400 || res.status === 401 ? 400 : 502;
    throw new ApiError(
      status,
      errCode,
      json.error_description || json.error || `Intuit token exchange failed (${res.status})`,
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresIn: Number(json.expires_in ?? 3600),
    xRefreshTokenExpiresIn: Number(json.x_refresh_token_expires_in ?? 8_640_000),
    tokenType: json.token_type ?? 'bearer',
  };
}

export async function refreshOAuthTokens(input: {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  fetchFn: typeof fetch;
  timeoutMs?: number;
}): Promise<QboOAuthTokensResult> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken.trim(),
  });
  const res = await intuitFetch(
    input.fetchFn,
    'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
    {
      method: 'POST',
      headers: {
        Authorization: buildIntuitBasicAuthHeader(input.clientId, input.clientSecret),
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    },
    input.timeoutMs ?? 8000,
  );
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    x_refresh_token_expires_in?: number;
    token_type?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    if ((res.status === 400 || res.status === 401) && json.error === 'invalid_grant') {
      throw new ApiError(
        401,
        'QBO_INVALID_GRANT',
        json.error_description || 'QuickBooks Online refresh token is expired or revoked',
      );
    }
    throw new ApiError(
      502,
      'QBO_TOKEN_REFRESH_FAILED',
      json.error_description || json.error || `Intuit token refresh failed (${res.status})`,
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token?.trim() || input.refreshToken.trim(),
    expiresIn: Number(json.expires_in ?? 3600),
    xRefreshTokenExpiresIn: Number(json.x_refresh_token_expires_in ?? 8_640_000),
    tokenType: json.token_type ?? 'bearer',
  };
}

export async function revokeOAuthToken(input: {
  clientId: string;
  clientSecret: string;
  token: string;
  fetchFn: typeof fetch;
  timeoutMs?: number;
}): Promise<{ revoked: boolean }> {
  const res = await intuitFetch(
    input.fetchFn,
    'https://developer.api.intuit.com/v2/oauth2/tokens/revoke',
    {
      method: 'POST',
      headers: {
        Authorization: buildIntuitBasicAuthHeader(input.clientId, input.clientSecret),
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: input.token.trim() }),
    },
    input.timeoutMs ?? 8000,
  );
  if (res.status === 400 || res.status === 401) {
    return { revoked: false };
  }
  if (!res.ok) {
    throw new ApiError(502, 'QBO_REVOKE_FAILED', `Intuit token revoke returned HTTP ${res.status}`);
  }
  return { revoked: true };
}

function qboBaseUrl(realmId: string, environment: QboEnvironment): string {
  const host =
    environment === 'sandbox'
      ? 'https://sandbox-quickbooks.api.intuit.com'
      : 'https://quickbooks.api.intuit.com';
  return `${host}/v3/company/${encodeURIComponent(realmId.trim())}`;
}

export async function fetchCompanyInfo(input: {
  accessToken: string;
  realmId: string;
  environment: QboEnvironment;
  fetchFn: typeof fetch;
  timeoutMs?: number;
}): Promise<{ companyName: string | null; legalName: string | null }> {
  const baseUrl = qboBaseUrl(input.realmId, input.environment);
  const res = await intuitFetch(
    input.fetchFn,
    `${baseUrl}/companyinfo/${encodeURIComponent(input.realmId.trim())}?minorversion=73`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.accessToken.trim()}`,
        Accept: 'application/json',
      },
    },
    input.timeoutMs ?? 8000,
  );
  if (res.status === 401) {
    throw new ApiError(401, 'QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)');
  }
  if (!res.ok) {
    throw new ApiError(502, 'QBO_API_ERROR', `QBO CompanyInfo returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    CompanyInfo?: { CompanyName?: string; LegalName?: string };
  };
  return {
    companyName: json.CompanyInfo?.CompanyName?.trim() || null,
    legalName: json.CompanyInfo?.LegalName?.trim() || null,
  };
}

export async function fetchQboAccounts(input: {
  accessToken: string;
  realmId: string;
  environment: QboEnvironment;
  fetchFn: typeof fetch;
  timeoutMs?: number;
}): Promise<QboAccountOption[]> {
  const baseUrl = qboBaseUrl(input.realmId, input.environment);
  const q = encodeURIComponent('SELECT * FROM Account MAXRESULTS 200');
  const res = await intuitFetch(
    input.fetchFn,
    `${baseUrl}/query?query=${q}&minorversion=73`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.accessToken.trim()}`,
        Accept: 'application/json',
      },
    },
    input.timeoutMs ?? 8000,
  );
  if (res.status === 401) {
    throw new ApiError(401, 'QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)');
  }
  if (!res.ok) {
    throw new ApiError(502, 'QBO_API_ERROR', `QBO Account query returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    QueryResponse?: {
      Account?: Array<{
        Id?: string;
        Name?: string;
        FullyQualifiedName?: string;
        AccountType?: string;
        AccountSubType?: string;
        Active?: boolean;
        CurrentBalance?: number;
      }>;
    };
  };
  const accounts = (json.QueryResponse?.Account ?? [])
    .filter((a) => Boolean(a.Id && a.Name && a.AccountType))
    .map((a) =>
      QboAccountOptionSchema.parse({
        id: String(a.Id),
        name: String(a.Name),
        fully_qualified_name: String(a.FullyQualifiedName ?? a.Name),
        account_type: String(a.AccountType),
        account_sub_type: a.AccountSubType ?? null,
        active: a.Active !== false,
        current_balance: typeof a.CurrentBalance === 'number' ? a.CurrentBalance : null,
      }),
    );

  accounts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return accounts;
}

function pickBestAccountId(
  accounts: readonly QboAccountOption[],
  scorer: (acct: QboAccountOption) => number,
): string | null {
  let bestScore = 0;
  let bestAcct: QboAccountOption | null = null;
  for (const acct of accounts) {
    const score = scorer(acct);
    if (score <= 0) continue;
    if (
      score > bestScore ||
      (score === bestScore &&
        bestAcct !== null &&
        (acct.name.localeCompare(bestAcct.name) < 0 ||
          (acct.name === bestAcct.name && acct.id.localeCompare(bestAcct.id) < 0)))
    ) {
      bestScore = score;
      bestAcct = acct;
    }
  }
  return bestAcct?.id ?? null;
}

export function suggestCoaMapping(accounts: readonly QboAccountOption[]): QboCoaMapping {
  const active = accounts.filter((a) => a.active !== false);

  const scoreIncome = (
    acct: QboAccountOption,
    subTypes: readonly string[],
    keywordRe: RegExp,
  ): number => {
    const t = acct.account_type.toLowerCase();
    const st = (acct.account_sub_type ?? '').toLowerCase();
    const n = acct.fully_qualified_name.toLowerCase();
    const isIncome = t === 'income' || t === 'other income';
    if (!isIncome) return 0;
    if (subTypes.includes(st) && keywordRe.test(n)) return 100;
    if (keywordRe.test(n)) return 80;
    if (subTypes.includes(st)) return 60;
    return t === 'income' ? 20 : 10;
  };

  return {
    partsSalesAccount: pickBestAccountId(active, (a) =>
      scoreIncome(a, ['salesofproductincome'], /\b(part|parts|merchandise|retail)\b/i),
    ),
    laborSalesAccount: pickBestAccountId(active, (a) =>
      scoreIncome(a, ['servicefeeincome'], /\b(labor|service|mechanic|shop\s*labor)\b/i),
    ),
    subletSalesAccount: pickBestAccountId(active, (a) =>
      scoreIncome(a, ['servicefeeincome', 'otherprimaryincome'], /\b(sublet|outside|subcontract|tow)\b/i),
    ),
    feesAccount: pickBestAccountId(active, (a) =>
      scoreIncome(a, ['servicefeeincome', 'otherprimaryincome'], /\b(suppl|hazmat|epa|env|fee|misc)\b/i),
    ),
    salesTaxPayableAccount: pickBestAccountId(active, (a) => {
      const t = a.account_type.toLowerCase();
      const st = (a.account_sub_type ?? '').toLowerCase();
      const n = a.fully_qualified_name.toLowerCase();
      if (st === 'salestaxpayable') return 100;
      if (t.includes('liability') && /\b(sales\s*tax|tax\s*payable)\b/i.test(n)) return 90;
      if (t === 'other current liability' && /\btax\b/i.test(n)) return 60;
      return t === 'other current liability' ? 15 : 0;
    }),
    coreLiabilityAccount: pickBestAccountId(active, (a) => {
      const t = a.account_type.toLowerCase();
      const st = (a.account_sub_type ?? '').toLowerCase();
      const n = a.fully_qualified_name.toLowerCase();
      if (t.includes('liability') && /\bcore\b/i.test(n)) return 100;
      if ((t === 'other current liability' || st === 'othercurrentliabilities') && /\b(deposit|clearing|core)\b/i.test(n)) return 75;
      if (t === 'other current liability' && !/\btax\b/i.test(n)) return 25;
      return 0;
    }),
    discountsAccount: pickBestAccountId(active, (a) => {
      const t = a.account_type.toLowerCase();
      const st = (a.account_sub_type ?? '').toLowerCase();
      const n = a.fully_qualified_name.toLowerCase();
      if (st === 'discountsrefundsgiven' && /\b(discount|promo|coupon|allowance)\b/i.test(n)) return 100;
      if (st === 'discountsrefundsgiven') return 90;
      if ((t === 'income' || t === 'other income' || t === 'expense') && /\b(discount|promo|coupon)\b/i.test(n)) return 75;
      return 0;
    }),
    clearingBankAccount: pickBestAccountId(active, (a) => {
      const t = a.account_type.toLowerCase();
      const st = (a.account_sub_type ?? '').toLowerCase();
      const n = a.fully_qualified_name.toLowerCase();
      if (st === 'undepositedfunds') return 100;
      if ((t === 'other current asset' || t === 'bank') && /\b(undeposited|clearing|merchant)\b/i.test(n)) return 90;
      if (t === 'bank' && /\b(checking|operating|business)\b/i.test(n)) return 70;
      if (t === 'bank') return 50;
      return 0;
    }),
  };
}

export interface LoadedQboState {
  intRow: {
    id: string;
    account_label: string | null;
    masked_preview: string | null;
    is_active: boolean;
  } | null;
  bag: Record<string, string>;
  appClient: {
    mode: QboOAuthMode;
    clientId: string | null;
    clientSecret: string | null;
  };
  environment: QboEnvironment;
  accessToken: string | null;
  refreshToken: string | null;
  realmId: string | null;
  companyName: string | null;
  reconnectRequired: boolean;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  lastRefreshError: string | null;
  tokenHealth: QboTokenHealth;
  connected: boolean;
  missingFields: string[];
}

export function resolveQboAppClient(
  ctx: AppContext,
  bag: Record<string, string>,
): { mode: QboOAuthMode; clientId: string | null; clientSecret: string | null } {
  const byoId = (bag['client_id'] || bag['clientId'] || '').trim();
  const byoSecret = (bag['client_secret'] || bag['clientSecret'] || '').trim();
  if (byoId && byoSecret) {
    return { mode: 'byo', clientId: byoId, clientSecret: byoSecret };
  }
  if (ctx.config.qboClientId && ctx.config.qboClientSecret) {
    return {
      mode: 'platform',
      clientId: ctx.config.qboClientId,
      clientSecret: ctx.config.qboClientSecret,
    };
  }
  return { mode: 'unconfigured', clientId: null, clientSecret: null };
}

export function deriveQboRedirectUri(ctx: AppContext, request: FastifyRequest): string {
  if (ctx.config.qboRedirectUri) {
    return ctx.config.qboRedirectUri;
  }
  const allowedOrigins = new Set(ctx.config.corsOrigins.map((o) => o.replace(/\/+$/, '')));
  let originCandidate = ctx.config.appOrigin.replace(/\/+$/, '');

  const originHeader =
    typeof request.headers.origin === 'string' ? request.headers.origin.trim() : '';
  const refererHeader =
    typeof request.headers.referer === 'string' ? request.headers.referer.trim() : '';
  const hostHeader =
    typeof request.headers['x-forwarded-host'] === 'string'
      ? request.headers['x-forwarded-host'].split(',')[0]!.trim()
      : typeof request.headers.host === 'string'
        ? request.headers.host.trim()
        : '';
  const protoHeader =
    typeof request.headers['x-forwarded-proto'] === 'string'
      ? request.headers['x-forwarded-proto'].split(',')[0]!.trim()
      : request.protocol || 'http';

  const candidates: string[] = [];
  if (originHeader) candidates.push(originHeader.replace(/\/+$/, ''));
  if (refererHeader) {
    try {
      candidates.push(new URL(refererHeader).origin.replace(/\/+$/, ''));
    } catch {
      // Ignore malformed referer
    }
  }
  if (hostHeader) {
    candidates.push(`${protoHeader}://${hostHeader}`.replace(/\/+$/, ''));
  }

  for (const cand of candidates) {
    if (allowedOrigins.has(cand)) {
      originCandidate = cand;
      break;
    }
    if (ctx.config.nodeEnv !== 'production') {
      try {
        const u = new URL(cand);
        if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
          originCandidate = cand;
          break;
        }
      } catch {
        // Ignore invalid URL
      }
    }
  }

  return `${originCandidate}/api/v1/accounting/qbo/oauth/callback`;
}

export async function loadQboIntegrationState(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
): Promise<LoadedQboState> {
  const res = await client.query<{
    id: string;
    encrypted_config_jsonb: unknown;
    account_label: string | null;
    masked_preview: string | null;
    is_active: boolean;
  }>(
    `SELECT id, encrypted_config_jsonb, account_label, masked_preview, is_active
     FROM shop_integrations
     WHERE shop_id = $1 AND provider = 'quickbooks'`,
    [shopId],
  );
  const intRow = res.rows[0] ?? null;
  let bag: Record<string, string> = {};
  if (intRow?.encrypted_config_jsonb) {
    try {
      const env = EncryptedSecretEnvelopeSchema.parse(intRow.encrypted_config_jsonb);
      bag = JSON.parse(
        decryptTenantSecret(env, { keyring: ctx.config.keyring, shopId, entityId: 'shop' }),
      ) as Record<string, string>;
    } catch {
      bag = {};
    }
  }

  const appClient = resolveQboAppClient(ctx, bag);
  const envRaw = (bag['environment'] || ctx.config.qboEnvironment || 'production').toLowerCase();
  const environment: QboEnvironment = envRaw === 'sandbox' ? 'sandbox' : 'production';

  const accessToken =
    (bag['access_token'] || bag['accessToken'] || process.env['QBO_ACCESS_TOKEN'])?.trim() || null;
  const refreshToken =
    (bag['refresh_token'] || bag['refreshToken'])?.trim() || null;
  const realmId =
    (bag['realm_id'] || bag['realmId'] || process.env['QBO_REALM_ID'])?.trim() || null;
  const companyName = (bag['company_name'] || bag['companyName'] || intRow?.account_label || '').trim() || null;
  const reconnectRequired = bag['reconnect_required'] === 'true';
  const accessTokenExpiresAt = bag['access_token_expires_at']?.trim() || null;
  const refreshTokenExpiresAt = bag['refresh_token_expires_at']?.trim() || null;
  const lastRefreshError = bag['last_refresh_error']?.trim() || null;

  const missingFields: string[] = [];
  if (!accessToken) missingFields.push('access_token');
  if (!realmId) missingFields.push('realm_id');

  const connected = Boolean((intRow?.is_active ?? false) && !reconnectRequired && missingFields.length === 0);

  let tokenHealth: QboTokenHealth = 'DISCONNECTED';
  if (reconnectRequired) {
    tokenHealth = 'RECONNECT_REQUIRED';
  } else if (connected) {
    const refreshExpMs = refreshTokenExpiresAt ? Date.parse(refreshTokenExpiresAt) : NaN;
    const accessExpMs = accessTokenExpiresAt ? Date.parse(accessTokenExpiresAt) : NaN;
    if (Number.isFinite(refreshExpMs) && refreshExpMs <= Date.now()) {
      tokenHealth = 'REFRESH_EXPIRED';
    } else if (Number.isFinite(accessExpMs) && accessExpMs <= Date.now() + 15 * 60_000) {
      tokenHealth = 'EXPIRING_SOON';
    } else {
      tokenHealth = 'HEALTHY';
    }
  }

  return {
    intRow: intRow
      ? {
          id: intRow.id,
          account_label: intRow.account_label,
          masked_preview: intRow.masked_preview,
          is_active: intRow.is_active,
        }
      : null,
    bag,
    appClient,
    environment,
    accessToken,
    refreshToken,
    realmId,
    companyName,
    reconnectRequired,
    accessTokenExpiresAt,
    refreshTokenExpiresAt,
    lastRefreshError,
    tokenHealth,
    connected,
    missingFields,
  };
}

export async function saveQboCredsBagTx(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
  params: {
    bag: Record<string, string | undefined | null>;
    isActive: boolean;
    accountLabel?: string | null;
  },
): Promise<void> {
  const cleanBag: Record<string, string> = {};
  for (const [k, v] of Object.entries(params.bag)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      cleanBag[k] = v.trim();
    }
  }
  const envelope = encryptTenantSecret(JSON.stringify(cleanBag), {
    keyring: ctx.config.keyring,
    shopId,
    entityId: 'shop',
  });
  const realmId = cleanBag['realm_id'] || cleanBag['realmId'];
  const clientId = cleanBag['client_id'] || cleanBag['clientId'];
  const envLabel = cleanBag['environment'] || 'production';
  const maskedPreview =
    [
      realmId
        ? `Realm ${maskSecretValue(realmId)}`
        : clientId
          ? `Client ${maskSecretValue(clientId)}`
          : null,
      envLabel,
    ]
      .filter(Boolean)
      .join(' • ') || 'Configured';

  const label =
    params.accountLabel !== undefined
      ? params.accountLabel
      : cleanBag['company_name'] || (realmId ? 'QuickBooks Online' : 'QuickBooks OAuth App');

  await client.query(
    `INSERT INTO shop_integrations (
       shop_id, provider, encrypted_config_jsonb, encryption_key_id,
       masked_preview, account_label, is_active, last_verified_at, updated_at
     ) VALUES ($1, 'quickbooks', $2::jsonb, $3, $4, $5, $6, now(), now())
     ON CONFLICT (shop_id, provider) DO UPDATE SET
       encrypted_config_jsonb = EXCLUDED.encrypted_config_jsonb,
       encryption_key_id = EXCLUDED.encryption_key_id,
       masked_preview = EXCLUDED.masked_preview,
       account_label = COALESCE(EXCLUDED.account_label, shop_integrations.account_label),
       is_active = EXCLUDED.is_active,
       last_verified_at = now(),
       updated_at = now()`,
    [
      shopId,
      JSON.stringify(envelope),
      envelope.encryption_key_id,
      maskedPreview,
      label,
      params.isActive,
    ],
  );
}

export function buildQboOAuthConfigDto(
  ctx: AppContext,
  state: LoadedQboState,
  redirectUri: string,
): QboOAuthConfigDto {
  return QboOAuthConfigDtoSchema.parse({
    oauth_mode: state.appClient.mode,
    platform_configured: Boolean(ctx.config.qboClientId && ctx.config.qboClientSecret),
    byo_configured: Boolean((state.bag['client_id'] || state.bag['clientId']) && (state.bag['client_secret'] || state.bag['clientSecret'])),
    can_connect: state.appClient.mode !== 'unconfigured',
    connected: state.connected,
    reconnect_required: state.reconnectRequired,
    token_health: state.tokenHealth,
    environment: state.environment,
    redirect_uri: redirectUri,
    company_name: state.companyName,
    realm_id_masked: state.realmId ? maskSecretValue(state.realmId) : null,
    access_token_expires_at: state.accessTokenExpiresAt,
    refresh_token_expires_at: state.refreshTokenExpiresAt,
    last_refresh_error: state.lastRefreshError,
  });
}

export interface FreshQboSession {
  accessToken: string;
  realmId: string;
  environment: QboEnvironment;
  companyName: string | null;
}

const inflightQboRefreshes = new Map<string, Promise<FreshQboSession>>();

/**
 * 3-step non-blocking token refresh:
 * 1) Short PG read Tx -> check expiry
 * 2) Single-flight HTTPS refresh outside PG locks
 * 3) Short FOR UPDATE Tx -> persist rotated access_token + rolling refresh_token
 */
export async function ensureFreshQboAccessToken(
  ctx: AppContext,
  shopId: string,
  actorUserId: string,
  forceRefresh = false,
): Promise<FreshQboSession> {
  const step1 = await runTenantTx(ctx, shopId, actorUserId, (client) =>
    loadQboIntegrationState(client, ctx, shopId),
  );

  if (step1.reconnectRequired || !step1.accessToken || !step1.realmId || !(step1.intRow?.is_active ?? false)) {
    throw new ApiError(
      428,
      'PARTNER_CREDENTIALS_REQUIRED',
      'QuickBooks Online is not connected. Click Connect to QuickBooks in Settings.',
      {
        provider: 'quickbooks',
        reconnect_required: true,
        missing_fields: step1.missingFields,
        sandbox_available: true,
      },
    );
  }

  const accessExpMs = step1.accessTokenExpiresAt ? Date.parse(step1.accessTokenExpiresAt) : NaN;
  const needsRefresh =
    forceRefresh || (Number.isFinite(accessExpMs) && accessExpMs <= Date.now() + 5 * 60_000);

  if (!needsRefresh) {
    return {
      accessToken: step1.accessToken,
      realmId: step1.realmId,
      environment: step1.environment,
      companyName: step1.companyName,
    };
  }

  if (!step1.refreshToken || !step1.appClient.clientId || !step1.appClient.clientSecret) {
    if (!forceRefresh && Number.isFinite(accessExpMs) && accessExpMs > Date.now()) {
      return {
        accessToken: step1.accessToken,
        realmId: step1.realmId,
        environment: step1.environment,
        companyName: step1.companyName,
      };
    }
    throw new ApiError(
      428,
      'PARTNER_CREDENTIALS_REQUIRED',
      'QuickBooks Online refresh token or OAuth app credentials missing; reconnect required.',
      { provider: 'quickbooks', reconnect_required: true, sandbox_available: true },
    );
  }

  const existingInflight = inflightQboRefreshes.get(shopId);
  if (existingInflight) {
    return existingInflight;
  }

  const refreshPromise = (async (): Promise<FreshQboSession> => {
    try {
      const tokens = await refreshOAuthTokens({
        clientId: step1.appClient.clientId!,
        clientSecret: step1.appClient.clientSecret!,
        refreshToken: step1.refreshToken!,
        fetchFn: ctx.qboFetchFn,
      });
      const nowMs = Date.now();
      const accessExpIso = new Date(nowMs + tokens.expiresIn * 1000).toISOString();
      const refreshExpIso = new Date(nowMs + tokens.xRefreshTokenExpiresIn * 1000).toISOString();

      await runTenantTx(ctx, shopId, actorUserId, async (client) => {
        await client.query(
          `SELECT id FROM shop_integrations WHERE shop_id = $1 AND provider = 'quickbooks' FOR UPDATE`,
          [shopId],
        );
        const latest = await loadQboIntegrationState(client, ctx, shopId);
        const nextBag: Record<string, string | undefined> = {
          ...latest.bag,
          access_token: tokens.accessToken,
          refresh_token: tokens.refreshToken,
          access_token_expires_at: accessExpIso,
          refresh_token_expires_at: refreshExpIso,
          environment: latest.environment,
          reconnect_required: undefined,
          last_refresh_error: undefined,
        };
        delete nextBag['reconnect_required'];
        delete nextBag['last_refresh_error'];

        await saveQboCredsBagTx(client, ctx, shopId, {
          bag: nextBag,
          isActive: true,
          accountLabel: latest.companyName,
        });
        await appendAuditLog(client, {
          shopId,
          actorUserId,
          actorRole: 'SYSTEM',
          entityType: 'shop_integration',
          entityId: latest.intRow?.id ?? shopId,
          action: 'QBO_TOKEN_REFRESHED',
          after: { access_token_expires_at: accessExpIso },
        });
      });

      return {
        accessToken: tokens.accessToken,
        realmId: step1.realmId!,
        environment: step1.environment,
        companyName: step1.companyName,
      };
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QBO_INVALID_GRANT') {
        await runTenantTx(ctx, shopId, actorUserId, async (client) => {
          await client.query(
            `SELECT id FROM shop_integrations WHERE shop_id = $1 AND provider = 'quickbooks' FOR UPDATE`,
            [shopId],
          );
          const latest = await loadQboIntegrationState(client, ctx, shopId);
          const preservedBag: Record<string, string | undefined> = {
            client_id: latest.bag['client_id'] || latest.bag['clientId'],
            client_secret: latest.bag['client_secret'] || latest.bag['clientSecret'],
            realm_id: latest.realmId ?? undefined,
            company_name: latest.companyName ?? undefined,
            environment: latest.environment,
            oauth_mode: latest.appClient.mode,
            reconnect_required: 'true',
            last_refresh_error: err.message.slice(0, 300),
          };
          await saveQboCredsBagTx(client, ctx, shopId, {
            bag: preservedBag,
            isActive: false,
            accountLabel: latest.companyName,
          });
          await appendAuditLog(client, {
            shopId,
            actorUserId,
            actorRole: 'SYSTEM',
            entityType: 'shop_integration',
            entityId: latest.intRow?.id ?? shopId,
            action: 'QBO_TOKEN_REVOKED_OR_EXPIRED',
            after: { reconnect_required: true },
          });
        });

        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'QuickBooks authorization expired or was revoked. Reconnect QuickBooks Online in Shop Settings.',
          { provider: 'quickbooks', reconnect_required: true, sandbox_available: true },
        );
      }
      throw err;
    } finally {
      inflightQboRefreshes.delete(shopId);
    }
  })();

  inflightQboRefreshes.set(shopId, refreshPromise);
  return refreshPromise;
}

export async function executeWithQboRetry<T>(
  ctx: AppContext,
  shopId: string,
  actorUserId: string,
  fn: (session: FreshQboSession) => Promise<T>,
): Promise<T> {
  const firstSession = await ensureFreshQboAccessToken(ctx, shopId, actorUserId, false);
  try {
    return await fn(firstSession);
  } catch (err) {
    if (err instanceof ApiError && (err.statusCode === 401 || err.code === 'QBO_UNAUTHORIZED')) {
      const refreshedSession = await ensureFreshQboAccessToken(ctx, shopId, actorUserId, true);
      return await fn(refreshedSession);
    }
    throw err;
  }
}

function escapeQboSqlLiteral(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().replace(/'/g, "\\'");
}

function resolveAccountRefFromMapping(
  accountIdOrName: string | null | undefined,
  fallbackName: string,
  accounts?: readonly QboAccountOption[],
): { value?: string; name: string } {
  const raw = accountIdOrName?.trim();
  if (!raw) return { name: fallbackName };
  const match = accounts?.find(
    (a) => a.id === raw || a.name.toLowerCase() === raw.toLowerCase(),
  );
  if (match) {
    return { value: match.id, name: match.name };
  }
  return /^\d+$/.test(raw) ? { value: raw, name: fallbackName } : { name: raw };
}

async function resolveQboNamedEntityRef(
  qboSession: FreshQboSession,
  fetchFn: typeof fetch,
  entity: 'Customer' | 'Vendor',
  displayName: string,
): Promise<{ value: string; name: string }> {
  const baseUrl = qboBaseUrl(qboSession.realmId, qboSession.environment);
  const safeName = displayName.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim() || entity;
  const escaped = escapeQboSqlLiteral(safeName);
  const query = encodeURIComponent(
    `SELECT * FROM ${entity} WHERE DisplayName = '${escaped}' MAXRESULTS 1`,
  );
  const queryRes = await intuitFetch(fetchFn, `${baseUrl}/query?query=${query}&minorversion=73`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${qboSession.accessToken}`,
      Accept: 'application/json',
    },
  });
  if (queryRes.status === 401) {
    throw new ApiError(401, 'QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)');
  }
  if (!queryRes.ok) {
    throw new ApiError(502, 'QBO_API_ERROR', `QBO ${entity} lookup returned HTTP ${queryRes.status}`);
  }
  const queryJson = (await queryRes.json()) as {
    QueryResponse?: Record<string, Array<{ Id?: string; DisplayName?: string }>>;
  };
  const found = queryJson.QueryResponse?.[entity]?.[0];
  if (found?.Id) {
    return { value: found.Id, name: found.DisplayName ?? safeName };
  }

  const createRes = await intuitFetch(
    fetchFn,
    `${baseUrl}/${entity.toLowerCase()}?minorversion=73`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${qboSession.accessToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ DisplayName: safeName }),
    },
  );
  if (createRes.status === 401) {
    throw new ApiError(401, 'QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)');
  }
  if (!createRes.ok) {
    throw new ApiError(502, 'QBO_API_ERROR', `QBO ${entity} create returned HTTP ${createRes.status}`);
  }
  const createJson = (await createRes.json()) as Record<string, { Id?: string; DisplayName?: string }>;
  const created = createJson[entity];
  return { value: created?.Id ?? '1', name: created?.DisplayName ?? safeName };
}

function buildQboInvoicePayload(
  invoice: Record<string, unknown>,
  lines: readonly Record<string, unknown>[],
  customerName: string,
  options: {
    coaMapping?: QboCoaMapping | null;
    qboAccounts?: readonly QboAccountOption[];
    qboCustomerId: string;
  },
): Record<string, unknown> {
  const docNum = String(invoice.invoice_number ?? invoice.id ?? 'INV');
  const txnDate = new Date(String(invoice.finalized_at ?? invoice.created_at ?? Date.now()))
    .toISOString()
    .slice(0, 10);
  const dueDate = invoice.ar_due_date
    ? new Date(String(invoice.ar_due_date)).toISOString().slice(0, 10)
    : txnDate;
  const coa = options.coaMapping ?? null;
  const accts = options.qboAccounts;

  const mapLineTypeAccount = (lineType: string): { value?: string; name: string } | null => {
    if (!coa) return null;
    if (lineType === 'PART') return resolveAccountRefFromMapping(coa.partsSalesAccount, 'Parts Sales', accts);
    if (lineType === 'REPAIR_LABOR' || lineType === 'DIAGNOSTIC_LABOR') {
      return resolveAccountRefFromMapping(coa.laborSalesAccount, 'Labor Sales', accts);
    }
    if (lineType === 'SUBLET') return resolveAccountRefFromMapping(coa.subletSalesAccount, 'Sublet Sales', accts);
    if (lineType === 'CORE' || lineType === 'CORE_DEPOSIT') {
      return resolveAccountRefFromMapping(coa.coreLiabilityAccount, 'Core Deposit Liability', accts);
    }
    if (
      lineType === 'SHOP_SUPPLIES' ||
      lineType === 'SHOP_SUPPLY' ||
      lineType === 'HAZMAT' ||
      lineType === 'HAZMAT_FEE' ||
      lineType === 'ENVIRONMENTAL_FEE' ||
      lineType === 'TIRE_FEE' ||
      lineType === 'SHOP_FEE'
    ) {
      return resolveAccountRefFromMapping(coa.feesAccount, 'Shop Supplies & Fees', accts);
    }
    return null;
  };

  const qboLines: Array<Record<string, unknown>> = lines.map((line, idx) => {
    const subCents = asBigInt(line.line_subtotal_cents);
    const absDecimal = formatCentsToDecimal(subCents < 0n ? -subCents : subCents);
    const lineType = String(line.line_type ?? 'Services');
    if (lineType === 'DISCOUNT') {
      const discountAcct = coa?.discountsAccount
        ? resolveAccountRefFromMapping(coa.discountsAccount, 'Discounts Given', accts)
        : null;
      return {
        Id: String(idx + 1),
        DetailType: 'DiscountLineDetail',
        Amount: Number(absDecimal),
        Description: String(line.description ?? 'Discount'),
        DiscountLineDetail: {
          PercentBased: false,
          ...(discountAcct ? { DiscountAccountRef: discountAcct } : {}),
        },
      };
    }
    const mappedRef = mapLineTypeAccount(lineType);
    return {
      Id: String(idx + 1),
      DetailType: 'SalesItemLineDetail',
      Amount: Number(absDecimal),
      Description: String(line.description ?? 'Service Line'),
      SalesItemLineDetail: {
        Qty: Number(line.qty ?? 1),
        ItemRef: mappedRef ?? { name: lineType },
      },
    };
  });

  if (qboLines.length === 0) {
    const grandDecimal = formatCentsToDecimal(asBigInt(invoice.grand_total_cents));
    const defaultRef = coa?.laborSalesAccount
      ? resolveAccountRefFromMapping(coa.laborSalesAccount, 'Services', accts)
      : { name: 'Services' };
    qboLines.push({
      Id: '1',
      DetailType: 'SalesItemLineDetail',
      Amount: Number(grandDecimal),
      Description: `Repair Order Invoice #${docNum}`,
      SalesItemLineDetail: { Qty: 1, ItemRef: defaultRef },
    });
  }

  const taxCents = asBigInt(invoice.tax_cents);
  const salesTaxRef = coa?.salesTaxPayableAccount
    ? resolveAccountRefFromMapping(coa.salesTaxPayableAccount, 'Sales Tax Payable', accts)
    : null;

  return {
    DocNumber: docNum,
    TxnDate: txnDate,
    DueDate: dueDate,
    CustomerRef: { value: options.qboCustomerId, name: customerName },
    Line: qboLines,
    TxnTaxDetail: {
      TotalTax: Number(formatCentsToDecimal(taxCents)),
      ...(salesTaxRef ? { TxnTaxCodeRef: salesTaxRef } : {}),
    },
    PrivateNote: `OpenMechanic Invoice ${String(invoice.id ?? docNum)}`,
  };
}

function buildQboPaymentPayload(
  payment: Record<string, unknown>,
  qboInvoiceId: string,
  customerName: string,
  options: {
    coaMapping?: QboCoaMapping | null;
    qboAccounts?: readonly QboAccountOption[];
    qboCustomerId: string;
  },
): Record<string, unknown> {
  const totalCents = asBigInt(payment.amount_cents) + asBigInt(payment.tip_cents);
  const totalAmt = Number(formatCentsToDecimal(totalCents));
  const clearingRef = options.coaMapping?.clearingBankAccount
    ? resolveAccountRefFromMapping(
        options.coaMapping.clearingBankAccount,
        'Undeposited Funds',
        options.qboAccounts,
      )
    : null;

  return {
    TotalAmt: totalAmt,
    TxnDate: new Date(String(payment.created_at ?? Date.now())).toISOString().slice(0, 10),
    CustomerRef: { value: options.qboCustomerId, name: customerName },
    ...(clearingRef ? { DepositToAccountRef: clearingRef } : {}),
    PaymentRefNum: String(payment.provider_payment_id ?? payment.id ?? ''),
    Line: [
      {
        Amount: totalAmt,
        LinkedTxn: [{ TxnId: qboInvoiceId, TxnType: 'Invoice' }],
      },
    ],
  };
}

function buildQboBillPayload(
  po: Record<string, unknown>,
  poLines: readonly Record<string, unknown>[],
  vendorName: string,
  options: {
    coaMapping?: QboCoaMapping | null;
    qboAccounts?: readonly QboAccountOption[];
    qboVendorId: string;
  },
): Record<string, unknown> {
  const expenseAcctRef = options.coaMapping?.partsSalesAccount
    ? resolveAccountRefFromMapping(
        options.coaMapping.partsSalesAccount,
        'Parts Inventory / COGS',
        options.qboAccounts,
      )
    : { name: 'Parts Inventory / COGS' };

  const qboLines = poLines.map((line, idx) => {
    const unitCost = asBigInt(line.unit_cost_cents);
    const coreCost = asBigInt(line.core_cost_cents);
    const qtyScaled = BigInt(Math.round(Number(line.qty_ordered ?? 1) * 10000));
    const extCents = ((unitCost + coreCost) * qtyScaled + 5000n) / 10000n;
    return {
      Id: String(idx + 1),
      DetailType: 'AccountBasedExpenseLineDetail',
      Amount: Number(formatCentsToDecimal(extCents)),
      Description: String(line.description ?? line.sku ?? 'Parts Purchase'),
      AccountBasedExpenseLineDetail: { AccountRef: expenseAcctRef },
    };
  });

  return {
    DocNumber: String(po.po_number ?? po.id ?? 'PO'),
    TxnDate: new Date(String(po.ordered_at ?? po.created_at ?? Date.now()))
      .toISOString()
      .slice(0, 10),
    VendorRef: { value: options.qboVendorId, name: vendorName },
    Line: qboLines,
  };
}

async function postQboEntity(
  qboSession: FreshQboSession,
  fetchFn: typeof fetch,
  resource: 'invoice' | 'payment' | 'bill',
  payload: Record<string, unknown>,
): Promise<{ externalId: string; syncToken: string }> {
  const baseUrl = qboBaseUrl(qboSession.realmId, qboSession.environment);
  const res = await intuitFetch(fetchFn, `${baseUrl}/${resource}?minorversion=73`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${qboSession.accessToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (res.status === 401) {
    throw new ApiError(401, 'QBO_UNAUTHORIZED', `QBO ${resource} unauthorized (401)`);
  }
  if (!res.ok) {
    throw new ApiError(502, 'QBO_API_ERROR', `QBO ${resource} sync returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as Record<string, { Id?: string; SyncToken?: string }>;
  const key = resource === 'invoice' ? 'Invoice' : resource === 'payment' ? 'Payment' : 'Bill';
  const entity = json[key];
  return {
    externalId: entity?.Id ?? `qbo-${resource}-${Date.now()}`,
    syncToken: entity?.SyncToken ?? '0',
  };
}

export function formatSyncRecordRow(r: Record<string, unknown>): AccountingSyncRecordDto {
  return AccountingSyncRecordDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id,
    provider: 'quickbooks',
    entity_type: r.entity_type,
    local_entity_id: r.local_entity_id,
    external_id: (r.external_id as string | null) ?? null,
    sync_token: (r.sync_token as string | null) ?? null,
    mode: r.mode,
    status: r.status,
    payload_sha256: String(r.payload_sha256),
    last_error: (r.last_error as string | null) ?? null,
    synced_at: r.synced_at ? new Date(String(r.synced_at)).toISOString() : null,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  });
}

export async function runQboPushSync(
  ctx: AppContext,
  params: {
    shopId: string;
    userId: string;
    mode: 'LIVE' | 'SANDBOX';
    entity_types?: Array<'INVOICE' | 'PAYMENT' | 'BILL'>;
    invoice_ids?: string[];
    payment_ids?: string[];
    po_ids?: string[];
    limit: number;
    idempotencyKey: string;
    ipAddress?: string;
    auditRole?: string;
  },
): Promise<{ status: number; payload: Record<string, unknown>; replayed: boolean }> {
  const { shopId, userId, mode, idempotencyKey } = params;
  const requestHash = sha256Json({
    mode,
    entity_types: params.entity_types ?? null,
    invoice_ids: params.invoice_ids ?? null,
    payment_ids: params.payment_ids ?? null,
    po_ids: params.po_ids ?? null,
    limit: params.limit,
  });

  // Phase 1: Short PG read transaction
  const phase1 = await runTenantTx(ctx, shopId, userId, async (client) => {
    const existingIdem = await client.query<{
      request_hash: string;
      response_status: number;
      response_jsonb: Record<string, unknown>;
    }>(
      `SELECT request_hash, response_status, response_jsonb
       FROM idempotency_keys
       WHERE shop_id = $1 AND scope = 'QBO_SYNC' AND idempotency_key = $2`,
      [shopId, idempotencyKey],
    );
    if (existingIdem.rows[0]) {
      if (existingIdem.rows[0].request_hash !== requestHash) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key was already used for a different QBO sync payload',
        );
      }
      return {
        replayed: true as const,
        status: existingIdem.rows[0].response_status,
        payload: { ...existingIdem.rows[0].response_jsonb, idempotent_replay: true },
      };
    }

    const qboState = await loadQboIntegrationState(client, ctx, shopId);
    if (mode === 'LIVE' && (!qboState.connected || !qboState.accessToken || !qboState.realmId)) {
      throw new ApiError(
        428,
        'PARTNER_CREDENTIALS_REQUIRED',
        'QuickBooks Online requires an active OAuth connection before LIVE sync',
        {
          provider: 'quickbooks',
          reconnect_required: qboState.reconnectRequired,
          missing_fields: qboState.missingFields,
          sandbox_available: true,
        },
      );
    }

    const settingsRes = await client.query<{
      coa_mapping_jsonb: unknown;
      cached_accounts_jsonb: unknown;
    }>('SELECT coa_mapping_jsonb, cached_accounts_jsonb FROM qbo_sync_settings WHERE shop_id = $1', [
      shopId,
    ]);
    const coaMapping = QboCoaMappingSchema.parse(settingsRes.rows[0]?.coa_mapping_jsonb ?? {});
    const cachedAccounts: QboAccountOption[] = Array.isArray(
      settingsRes.rows[0]?.cached_accounts_jsonb,
    )
      ? settingsRes.rows[0]!.cached_accounts_jsonb.map((a) => QboAccountOptionSchema.parse(a))
      : [];

    const targetTypes = new Set(params.entity_types ?? ['INVOICE', 'PAYMENT', 'BILL']);
    let invoices: Array<Record<string, unknown>> = [];
    const linesByInvoice = new Map<string, Array<Record<string, unknown>>>();

    if (targetTypes.has('INVOICE')) {
      const invRes = await client.query<Record<string, unknown>>(
        `SELECT i.*, c.id AS customer_id, c.first_name, c.last_name, c.company_name
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         JOIN customers c ON c.id = ro.customer_id
         WHERE i.status <> 'VOIDED'
           AND ($1::uuid[] IS NULL OR i.id = ANY($1::uuid[]))
         ORDER BY i.finalized_at DESC
         LIMIT $2`,
        [params.invoice_ids ?? null, params.limit],
      );
      invoices = invRes.rows;
      const invIds = invoices.map((r) => String(r.id));
      if (invIds.length > 0) {
        const liRes = await client.query<Record<string, unknown>>(
          `SELECT li.*, i.id AS invoice_id
           FROM invoices i
           JOIN line_items li ON li.ro_id = i.ro_id
           JOIN jobs j ON j.id = li.job_id
           WHERE i.id = ANY($1::uuid[])
             AND j.approval_status NOT IN ('DECLINED', 'DEFERRED')
           ORDER BY li.sort_order ASC`,
          [invIds],
        );
        for (const lr of liRes.rows) {
          const invId = String(lr.invoice_id);
          const list = linesByInvoice.get(invId) ?? [];
          list.push(lr);
          linesByInvoice.set(invId, list);
        }
      }
    }

    let payments: Array<Record<string, unknown>> = [];
    const existingQboInvoiceExtMap = new Map<string, string>();
    if (targetTypes.has('PAYMENT')) {
      const payRes = await client.query<Record<string, unknown>>(
        `SELECT p.*, c.first_name, c.last_name, c.company_name
         FROM payments p
         JOIN customers c ON c.id = p.customer_id
         WHERE p.status = 'SETTLED'
           AND ($1::uuid[] IS NULL OR p.id = ANY($1::uuid[]))
         ORDER BY p.created_at DESC
         LIMIT $2`,
        [params.payment_ids ?? null, params.limit],
      );
      payments = payRes.rows;
      const payInvIds = Array.from(
        new Set(payments.map((p) => p.invoice_id).filter((v): v is string => typeof v === 'string')),
      );
      if (payInvIds.length > 0) {
        const extRes = await client.query<{ local_entity_id: string; external_id: string | null }>(
          `SELECT local_entity_id, external_id
           FROM accounting_sync_records
           WHERE shop_id = $1 AND provider = 'quickbooks' AND entity_type = 'INVOICE'
             AND status = 'SYNCED' AND local_entity_id = ANY($2::uuid[])`,
          [shopId, payInvIds],
        );
        for (const row of extRes.rows) {
          if (row.external_id) existingQboInvoiceExtMap.set(row.local_entity_id, row.external_id);
        }
      }
    }

    let pos: Array<Record<string, unknown>> = [];
    const poLinesByPo = new Map<string, Array<Record<string, unknown>>>();
    if (targetTypes.has('BILL')) {
      const poRes = await client.query<Record<string, unknown>>(
        `SELECT po.*, v.name AS vendor_name
         FROM purchase_orders po
         JOIN vendors v ON v.id = po.vendor_id
         WHERE po.status <> 'CANCELLED'
           AND ($1::uuid[] IS NULL OR po.id = ANY($1::uuid[]))
         ORDER BY po.created_at DESC
         LIMIT $2`,
        [params.po_ids ?? null, params.limit],
      );
      pos = poRes.rows;
      const poIds = pos.map((p) => String(p.id));
      if (poIds.length > 0) {
        const polRes = await client.query<Record<string, unknown>>(
          `SELECT * FROM po_lines WHERE po_id = ANY($1::uuid[]) ORDER BY id ASC`,
          [poIds],
        );
        for (const pol of polRes.rows) {
          const pid = String(pol.po_id);
          const list = poLinesByPo.get(pid) ?? [];
          list.push(pol);
          poLinesByPo.set(pid, list);
        }
      }
    }

    return {
      replayed: false as const,
      coaMapping,
      cachedAccounts,
      invoices,
      linesByInvoice,
      payments,
      existingQboInvoiceExtMap,
      pos,
      poLinesByPo,
    };
  });

  if (phase1.replayed) {
    return { status: phase1.status, payload: phase1.payload, replayed: true };
  }

  // Phase 2: Execute Intuit HTTP calls completely outside PG locks
  interface EntitySyncOutcome {
    entityType: 'INVOICE' | 'PAYMENT' | 'BILL';
    localEntityId: string;
    externalId: string | null;
    syncToken: string | null;
    status: 'SYNCED' | 'FAILED';
    payloadSha256: string;
    lastError: string | null;
  }

  const outcomes: EntitySyncOutcome[] = [];

  if (mode === 'SANDBOX') {
    for (const inv of phase1.invoices) {
      const payloadObj = {
        DocNumber: `INV-${inv.invoice_number}`,
        TxnDate: new Date(String(inv.finalized_at)).toISOString().slice(0, 10),
        TotalAmt: formatCentsToDecimal(asBigInt(inv.grand_total_cents)),
        Balance: formatCentsToDecimal(asBigInt(inv.balance_due_cents)),
      };
      outcomes.push({
        entityType: 'INVOICE',
        localEntityId: String(inv.id),
        externalId: `sandbox-qbo-INVOICE-${inv.id}`,
        syncToken: '0',
        status: 'SYNCED',
        payloadSha256: sha256Json(payloadObj),
        lastError: null,
      });
    }
    for (const pay of phase1.payments) {
      const payloadObj = {
        TotalAmt: formatCentsToDecimal(asBigInt(pay.amount_cents)),
        PaymentMethodRef: { name: String(pay.tender_type) },
        PaymentRefNum: pay.provider_payment_id ?? pay.id,
      };
      outcomes.push({
        entityType: 'PAYMENT',
        localEntityId: String(pay.id),
        externalId: `sandbox-qbo-PAYMENT-${pay.id}`,
        syncToken: '0',
        status: 'SYNCED',
        payloadSha256: sha256Json(payloadObj),
        lastError: null,
      });
    }
    for (const po of phase1.pos) {
      const payloadObj = {
        DocNumber: String(po.po_number),
        VendorRef: { name: String(po.vendor_name ?? 'Vendor') },
      };
      outcomes.push({
        entityType: 'BILL',
        localEntityId: String(po.id),
        externalId: `sandbox-qbo-BILL-${po.id}`,
        syncToken: '0',
        status: 'SYNCED',
        payloadSha256: sha256Json(payloadObj),
        lastError: null,
      });
    }
  } else {
    // Live QBO v3 execution with automatic refresh + single 401 retry
    await executeWithQboRetry(ctx, shopId, userId, async (qboSession) => {
      outcomes.length = 0;
      const customerRefCache = new Map<string, string>();
      const vendorRefCache = new Map<string, string>();
      const inBatchInvExtMap = new Map(phase1.existingQboInvoiceExtMap);

      const getCustomerName = (r: Record<string, unknown>) =>
        String(r.company_name ?? '').trim() ||
        `${String(r.first_name ?? 'Customer')} ${String(r.last_name ?? '')}`.trim();

      for (const inv of phase1.invoices) {
        const localId = String(inv.id);
        const custId = String(inv.customer_id);
        const custName = getCustomerName(inv);
        const lines = phase1.linesByInvoice.get(localId) ?? [];
        try {
          let qboCustId = customerRefCache.get(custId);
          if (!qboCustId) {
            const ref = await resolveQboNamedEntityRef(
              qboSession,
              ctx.qboFetchFn,
              'Customer',
              custName,
            );
            qboCustId = ref.value;
            customerRefCache.set(custId, qboCustId);
          }
          const payloadObj = buildQboInvoicePayload(inv, lines, custName, {
            coaMapping: phase1.coaMapping,
            qboAccounts: phase1.cachedAccounts,
            qboCustomerId: qboCustId,
          });
          const res = await postQboEntity(qboSession, ctx.qboFetchFn, 'invoice', payloadObj);
          inBatchInvExtMap.set(localId, res.externalId);
          outcomes.push({
            entityType: 'INVOICE',
            localEntityId: localId,
            externalId: res.externalId,
            syncToken: res.syncToken,
            status: 'SYNCED',
            payloadSha256: sha256Json(payloadObj),
            lastError: null,
          });
        } catch (err) {
          if (err instanceof ApiError && (err.statusCode === 401 || err.code === 'QBO_UNAUTHORIZED')) {
            throw err;
          }
          outcomes.push({
            entityType: 'INVOICE',
            localEntityId: localId,
            externalId: null,
            syncToken: null,
            status: 'FAILED',
            payloadSha256: sha256Json({ id: localId, docNum: inv.invoice_number }),
            lastError: (err instanceof Error ? err.message : 'QBO Invoice sync failed').slice(0, 400),
          });
        }
      }

      for (const pay of phase1.payments) {
        const localId = String(pay.id);
        const custId = String(pay.customer_id);
        const custName = getCustomerName(pay);
        const qboInvoiceId =
          (typeof pay.invoice_id === 'string' && inBatchInvExtMap.get(pay.invoice_id)) ||
          String(pay.invoice_id ?? localId);
        try {
          let qboCustId = customerRefCache.get(custId);
          if (!qboCustId) {
            const ref = await resolveQboNamedEntityRef(
              qboSession,
              ctx.qboFetchFn,
              'Customer',
              custName,
            );
            qboCustId = ref.value;
            customerRefCache.set(custId, qboCustId);
          }
          const payloadObj = buildQboPaymentPayload(pay, qboInvoiceId, custName, {
            coaMapping: phase1.coaMapping,
            qboAccounts: phase1.cachedAccounts,
            qboCustomerId: qboCustId,
          });
          const res = await postQboEntity(qboSession, ctx.qboFetchFn, 'payment', payloadObj);
          outcomes.push({
            entityType: 'PAYMENT',
            localEntityId: localId,
            externalId: res.externalId,
            syncToken: res.syncToken,
            status: 'SYNCED',
            payloadSha256: sha256Json(payloadObj),
            lastError: null,
          });
        } catch (err) {
          if (err instanceof ApiError && (err.statusCode === 401 || err.code === 'QBO_UNAUTHORIZED')) {
            throw err;
          }
          outcomes.push({
            entityType: 'PAYMENT',
            localEntityId: localId,
            externalId: null,
            syncToken: null,
            status: 'FAILED',
            payloadSha256: sha256Json({ id: localId, amount: pay.amount_cents }),
            lastError: (err instanceof Error ? err.message : 'QBO Payment sync failed').slice(0, 400),
          });
        }
      }

      for (const po of phase1.pos) {
        const localId = String(po.id);
        const vendorId = String(po.vendor_id);
        const vendorName = String(po.vendor_name ?? 'Parts Vendor');
        const poLines = phase1.poLinesByPo.get(localId) ?? [];
        try {
          let qboVendorId = vendorRefCache.get(vendorId);
          if (!qboVendorId) {
            const ref = await resolveQboNamedEntityRef(
              qboSession,
              ctx.qboFetchFn,
              'Vendor',
              vendorName,
            );
            qboVendorId = ref.value;
            vendorRefCache.set(vendorId, qboVendorId);
          }
          const payloadObj = buildQboBillPayload(po, poLines, vendorName, {
            coaMapping: phase1.coaMapping,
            qboAccounts: phase1.cachedAccounts,
            qboVendorId,
          });
          const res = await postQboEntity(qboSession, ctx.qboFetchFn, 'bill', payloadObj);
          outcomes.push({
            entityType: 'BILL',
            localEntityId: localId,
            externalId: res.externalId,
            syncToken: res.syncToken,
            status: 'SYNCED',
            payloadSha256: sha256Json(payloadObj),
            lastError: null,
          });
        } catch (err) {
          if (err instanceof ApiError && (err.statusCode === 401 || err.code === 'QBO_UNAUTHORIZED')) {
            throw err;
          }
          outcomes.push({
            entityType: 'BILL',
            localEntityId: localId,
            externalId: null,
            syncToken: null,
            status: 'FAILED',
            payloadSha256: sha256Json({ id: localId, po_number: po.po_number }),
            lastError: (err instanceof Error ? err.message : 'QBO Bill sync failed').slice(0, 400),
          });
        }
      }
    });
  }

  // Phase 3: Short atomic PG commit transaction
  const committed = await runTenantTx(ctx, shopId, userId, async (client) => {
    const records: AccountingSyncRecordDto[] = [];
    let syncedCount = 0;
    let failedCount = 0;

    for (const o of outcomes) {
      if (o.status === 'SYNCED') syncedCount += 1;
      else failedCount += 1;

      const res = await client.query(
        `INSERT INTO accounting_sync_records (
           shop_id, provider, entity_type, local_entity_id,
           external_id, sync_token, mode, status, payload_sha256, last_error, synced_at
         ) VALUES (
           $1, 'quickbooks', $2, $3,
           $4, $5, $6, $7, $8, $9, CASE WHEN $7 = 'SYNCED' THEN now() ELSE NULL END
         )
         ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO UPDATE SET
           external_id = COALESCE(EXCLUDED.external_id, accounting_sync_records.external_id),
           sync_token = COALESCE(EXCLUDED.sync_token, accounting_sync_records.sync_token),
           mode = EXCLUDED.mode,
           status = EXCLUDED.status,
           payload_sha256 = EXCLUDED.payload_sha256,
           last_error = EXCLUDED.last_error,
           synced_at = CASE WHEN EXCLUDED.status = 'SYNCED' THEN now() ELSE accounting_sync_records.synced_at END,
           updated_at = now()
         RETURNING *`,
        [
          shopId,
          o.entityType,
          o.localEntityId,
          o.externalId,
          o.syncToken,
          mode,
          o.status,
          o.payloadSha256,
          o.lastError,
        ],
      );
      records.push(formatSyncRecordRow(res.rows[0]!));
    }

    const responsePayload: Record<string, unknown> = {
      mode,
      synced_count: syncedCount,
      failed_count: failedCount,
      records,
      idempotent_replay: false,
      ...(mode === 'SANDBOX'
        ? { sandbox_warning: 'SANDBOX PREVIEW — NOT LIVE QUICKBOOKS ONLINE' }
        : {}),
    };

    await client.query(
      `INSERT INTO idempotency_keys (
         shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
       ) VALUES ($1, 'QBO_SYNC', $2, $3, 200, $4::jsonb)
       ON CONFLICT (shop_id, scope, idempotency_key) DO NOTHING`,
      [shopId, idempotencyKey, requestHash, JSON.stringify(responsePayload)],
    );

    await appendAuditLog(client, {
      shopId,
      actorUserId: userId,
      actorRole: params.auditRole ?? 'SYSTEM',
      entityType: 'accounting_sync',
      entityId: shopId,
      action: 'QBO_SYNC_PUSH',
      after: { mode, synced_count: syncedCount, failed_count: failedCount },
      ipAddress: params.ipAddress,
    });

    return responsePayload;
  });

  ctx.events.publish(shopId, 'accounting.synced', {
    mode,
    syncedCount: committed['synced_count'],
  });
  return { status: 200, payload: committed, replayed: false };
}

export async function runQboPullSync(
  ctx: AppContext,
  params: {
    shopId: string;
    userId: string;
    mode: 'LIVE' | 'SANDBOX';
    sinceIso?: string;
    ipAddress?: string;
  },
): Promise<{
  mode: 'LIVE' | 'SANDBOX';
  reconciled_invoices: number;
  recorded_payments: number;
  sandbox_warning?: string;
}> {
  const { shopId, userId, mode, sinceIso } = params;

  // Phase 1: Validate credentials in short read Tx
  const qboState = await runTenantTx(ctx, shopId, userId, (client) =>
    loadQboIntegrationState(client, ctx, shopId),
  );
  if (mode === 'LIVE' && (!qboState.connected || !qboState.accessToken || !qboState.realmId)) {
    throw new ApiError(
      428,
      'PARTNER_CREDENTIALS_REQUIRED',
      'QuickBooks Online pull requires an active OAuth connection',
      {
        provider: 'quickbooks',
        reconnect_required: qboState.reconnectRequired,
        missing_fields: qboState.missingFields,
        sandbox_available: true,
      },
    );
  }

  // Phase 2: Intuit Query API outside PG locks
  interface PulledQboPayment {
    externalPaymentId: string;
    qboInvoiceId: string | null;
    docNumber: string | null;
    amountCents: number;
    paymentMethod: string | null;
    txnDate: string;
    syncToken: string | null;
  }
  interface PulledQboInvoice {
    externalInvoiceId: string;
    docNumber: string | null;
    balanceCents: number;
    totalCents: number;
    syncToken: string | null;
  }

  let pulledPayments: PulledQboPayment[] = [];
  let pulledInvoices: PulledQboInvoice[] = [];

  if (mode === 'LIVE') {
    const pulled = await executeWithQboRetry(ctx, shopId, userId, async (qboSession) => {
      const baseUrl = qboBaseUrl(qboSession.realmId, qboSession.environment);
      const sinceFilter = sinceIso
        ? ` WHERE MetaData.LastUpdatedTime >= '${sinceIso.slice(0, 10)}'`
        : '';

      const runQuery = async (entity: 'Payment' | 'Invoice') => {
        const q = encodeURIComponent(`SELECT * FROM ${entity}${sinceFilter} MAXRESULTS 50`);
        const res = await intuitFetch(ctx.qboFetchFn, `${baseUrl}/query?query=${q}&minorversion=73`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${qboSession.accessToken}`,
            Accept: 'application/json',
          },
        });
        if (res.status === 401) {
          throw new ApiError(401, 'QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)');
        }
        if (!res.ok) {
          throw new ApiError(502, 'QBO_API_ERROR', `QBO ${entity} query returned HTTP ${res.status}`);
        }
        return (await res.json()) as {
          QueryResponse?: {
            Payment?: Array<{
              Id: string;
              SyncToken?: string;
              TotalAmt?: number;
              TxnDate?: string;
              PaymentRefNum?: string;
              PaymentMethodRef?: { name?: string };
              Line?: Array<{ LinkedTxn?: Array<{ TxnId?: string; TxnType?: string }> }>;
            }>;
            Invoice?: Array<{
              Id: string;
              DocNumber?: string;
              Balance?: number;
              TotalAmt?: number;
              SyncToken?: string;
            }>;
          };
        };
      };

      const [payJson, invJson] = await Promise.all([runQuery('Payment'), runQuery('Invoice')]);
      const pList: PulledQboPayment[] = (payJson.QueryResponse?.Payment ?? []).map((p) => {
        const linkedInv = p.Line?.flatMap((l) => l.LinkedTxn ?? []).find(
          (lt) => lt.TxnType === 'Invoice',
        );
        return {
          externalPaymentId: p.Id,
          qboInvoiceId: linkedInv?.TxnId ?? null,
          docNumber: p.PaymentRefNum ?? null,
          amountCents: Math.round((p.TotalAmt ?? 0) * 100),
          paymentMethod: p.PaymentMethodRef?.name ?? null,
          txnDate: p.TxnDate ?? new Date().toISOString().slice(0, 10),
          syncToken: p.SyncToken ?? null,
        };
      });
      const iList: PulledQboInvoice[] = (invJson.QueryResponse?.Invoice ?? []).map((inv) => ({
        externalInvoiceId: inv.Id,
        docNumber: inv.DocNumber ?? null,
        balanceCents: Math.round((inv.Balance ?? 0) * 100),
        totalCents: Math.round((inv.TotalAmt ?? 0) * 100),
        syncToken: inv.SyncToken ?? null,
      }));
      return { pList, iList };
    });
    pulledPayments = pulled.pList;
    pulledInvoices = pulled.iList;
  }

  // Phase 3: Atomic reconciliation in short PG Tx with FOR UPDATE OF i
  const realmKey = qboState.realmId ?? 'sandbox-realm';
  const out = await runTenantTx(ctx, shopId, userId, async (client) => {
    let reconciledInvoices = 0;
    let recordedPayments = 0;
    const settledRoIds: string[] = [];

    const applyInvoicePayment = async (p: {
      openInv: {
        id: string;
        ro_id: string;
        invoice_number: number;
        grand_total_cents: string;
        customer_id: string;
        lane_status: string;
      };
      extPayId: string;
      amountCents: bigint;
      methodName: string | null;
      syncToken: string | null;
    }) => {
      if (p.amountCents <= 0n) return;
      const idemKey = `qbo-pull:${realmKey}:${p.extPayId}`;
      const existingPay = await client.query(
        'SELECT id FROM payments WHERE shop_id = $1 AND idempotency_key = $2',
        [shopId, idemKey],
      );
      if (existingPay.rows[0]) return;

      const lowerMethod = (p.methodName ?? '').toLowerCase();
      const tenderType = lowerMethod.includes('check')
        ? 'CHECK'
        : lowerMethod.includes('cash')
          ? 'CASH'
          : lowerMethod.includes('card')
            ? 'CARD_PRESENT'
            : 'FLEET_ON_ACCOUNT';

      await client.query(
        `INSERT INTO payments (
           shop_id, invoice_id, ro_id, customer_id, idempotency_key,
           provider, tender_type, amount_cents, tip_cents, provider_payment_id,
           status, settled_at, created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, 'ACH', $6, $7, 0, $8, 'SETTLED', now(), $9)`,
        [
          shopId,
          p.openInv.id,
          p.openInv.ro_id,
          p.openInv.customer_id,
          idemKey,
          tenderType,
          p.amountCents.toString(),
          p.extPayId,
          userId,
        ],
      );
      recordedPayments += 1;
      settledRoIds.push(p.openInv.ro_id);

      const [payRes, refRes, cmRes] = await Promise.all([
        client.query<{ amount_cents: string; status: string }>(
          'SELECT amount_cents, status FROM payments WHERE invoice_id = $1',
          [p.openInv.id],
        ),
        client.query<{ amount_cents: string; status: string }>(
          'SELECT amount_cents, status FROM refunds WHERE invoice_id = $1',
          [p.openInv.id],
        ),
        client.query<{ total_cents: string }>(
          'SELECT total_cents FROM credit_memos WHERE invoice_id = $1',
          [p.openInv.id],
        ),
      ]);

      const bal = calculateInvoiceBalance({
        grandTotalCents: toBigInt(p.openInv.grand_total_cents),
        payments: payRes.rows.map((r) => ({
          amountCents: toBigInt(r.amount_cents),
          status: r.status as 'PENDING' | 'SETTLED' | 'FAILED',
        })),
        refunds: refRes.rows.map((r) => ({
          amountCents: toBigInt(r.amount_cents),
          status: r.status as 'PENDING' | 'SETTLED' | 'FAILED',
        })),
        creditMemos: cmRes.rows.map((m) => ({ totalCents: toBigInt(m.total_cents) })),
      });

      await client.query(
        `UPDATE invoices SET amount_paid_cents = $1, balance_due_cents = $2, status = $3 WHERE id = $4`,
        [
          bal.amountPaidCents.toString(),
          bal.balanceDueCents.toString(),
          bal.derivedStatus,
          p.openInv.id,
        ],
      );
      if (bal.derivedStatus === 'PAID' && p.openInv.lane_status === 'INVOICED') {
        assertTransitionRepairOrder('INVOICED', 'CLOSED');
        await client.query(
          `UPDATE repair_orders SET lane_status = 'CLOSED', version = version + 1, updated_at = now() WHERE id = $1`,
          [p.openInv.ro_id],
        );
        await harvestConfirmedFixesForRo({
          client,
          shopId,
          roId: p.openInv.ro_id,
          userId,
        });
      }

      await client.query(
        `INSERT INTO accounting_sync_records (
           shop_id, provider, entity_type, local_entity_id,
           external_id, sync_token, mode, status, payload_sha256, synced_at
         ) VALUES ($1, 'quickbooks', 'INVOICE', $2, $3, $4, $5, 'SYNCED', $6, now())
         ON CONFLICT (shop_id, provider, entity_type, local_entity_id) DO UPDATE SET
           sync_token = COALESCE(EXCLUDED.sync_token, accounting_sync_records.sync_token),
           mode = EXCLUDED.mode,
           status = 'SYNCED',
           last_error = NULL,
           synced_at = now(),
           updated_at = now()`,
        [
          shopId,
          p.openInv.id,
          mode === 'SANDBOX' ? `sandbox-qbo-INVOICE-${p.openInv.id}` : p.extPayId,
          p.syncToken ?? '1',
          mode,
          sha256Json({ pulled: true, invoiceId: p.openInv.id, extPayId: p.extPayId }),
        ],
      );
      reconciledInvoices += 1;
    };

    if (mode === 'SANDBOX') {
      const openInvRes = await client.query<{
        id: string;
        ro_id: string;
        invoice_number: number;
        grand_total_cents: string;
        balance_due_cents: string;
        customer_id: string;
        lane_status: string;
      }>(
        `SELECT i.id, i.ro_id, i.invoice_number, i.grand_total_cents, i.balance_due_cents,
                ro.customer_id, ro.lane_status
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         WHERE i.status IN ('OPEN', 'PARTIALLY_PAID') AND i.balance_due_cents > 0
         ORDER BY i.finalized_at ASC
         LIMIT 1
         FOR UPDATE OF i`,
      );
      const openInv = openInvRes.rows[0];
      if (openInv) {
        await applyInvoicePayment({
          openInv,
          extPayId: `sandbox-qbo-pull-pay-${openInv.invoice_number}`,
          amountCents: toBigInt(openInv.balance_due_cents),
          methodName: 'ACH',
          syncToken: '1',
        });
      }
    } else {
      for (const p of pulledPayments) {
        if (p.amountCents <= 0) continue;

        let localInvRow: {
          id: string;
          ro_id: string;
          invoice_number: number;
          grand_total_cents: string;
          customer_id: string;
          lane_status: string;
        } | null = null;

        if (p.qboInvoiceId) {
          const r = await client.query<typeof localInvRow & Record<string, unknown>>(
            `SELECT i.id, i.ro_id, i.invoice_number, i.grand_total_cents,
                    ro.customer_id, ro.lane_status
             FROM accounting_sync_records asr
             JOIN invoices i ON i.id = asr.local_entity_id
             JOIN repair_orders ro ON ro.id = i.ro_id
             WHERE asr.shop_id = $1 AND asr.provider = 'quickbooks'
               AND asr.entity_type = 'INVOICE' AND asr.external_id = $2
               AND i.status <> 'VOIDED'
             FOR UPDATE OF i`,
            [shopId, p.qboInvoiceId],
          );
          localInvRow = r.rows[0] ?? null;
        }
        if (!localInvRow && p.docNumber && /^\d+$/.test(p.docNumber.trim())) {
          const r = await client.query<typeof localInvRow & Record<string, unknown>>(
            `SELECT i.id, i.ro_id, i.invoice_number, i.grand_total_cents,
                    ro.customer_id, ro.lane_status
             FROM invoices i
             JOIN repair_orders ro ON ro.id = i.ro_id
             WHERE i.invoice_number = $1 AND i.status <> 'VOIDED'
             FOR UPDATE OF i`,
            [Number(p.docNumber.trim())],
          );
          localInvRow = r.rows[0] ?? null;
        }

        if (localInvRow) {
          await applyInvoicePayment({
            openInv: localInvRow,
            extPayId: p.externalPaymentId,
            amountCents: BigInt(p.amountCents),
            methodName: p.paymentMethod,
            syncToken: p.syncToken,
          });
        }
      }

      for (const inv of pulledInvoices) {
        if (!inv.docNumber || !/^\d+$/.test(inv.docNumber.trim())) continue;
        await client.query(
          `UPDATE accounting_sync_records asr
           SET sync_token = COALESCE($1, asr.sync_token),
               synced_at = now(),
               updated_at = now()
           FROM invoices i
           WHERE asr.local_entity_id = i.id
             AND asr.provider = 'quickbooks'
             AND asr.entity_type = 'INVOICE'
             AND i.invoice_number = $2`,
          [inv.syncToken, Number(inv.docNumber.trim())],
        );
      }
    }

    return {
      mode,
      reconciled_invoices: reconciledInvoices,
      recorded_payments: recordedPayments,
      settledRoIds,
      ...(mode === 'SANDBOX'
        ? { sandbox_warning: 'SANDBOX PREVIEW — SIMULATED QUICKBOOKS ONLINE PULL' }
        : {}),
    };
  });

  for (const roId of out.settledRoIds) {
    ctx.events.publish(shopId, 'invoice.payment_recorded', { roId });
  }
  ctx.events.publish(shopId, 'accounting.synced', { kind: 'qbo_pull', mode });

  return {
    mode: out.mode,
    reconciled_invoices: out.reconciled_invoices,
    recorded_payments: out.recorded_payments,
    ...(out.sandbox_warning ? { sandbox_warning: out.sandbox_warning } : {}),
  };
}

export async function getOrBuildQboSyncSettings(
  client: PoolClient,
  shopId: string,
): Promise<QboSyncSettingsDto> {
  const res = await client.query<{
    shop_id: string;
    auto_sync_on_finalize: boolean;
    daily_auto_sync_enabled: boolean;
    daily_sync_hour_local: number;
    coa_mapping_jsonb: unknown;
    cached_accounts_jsonb: unknown;
    accounts_fetched_at: Date | string | null;
    last_auto_sync_at: Date | string | null;
    last_auto_sync_status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | null;
    last_auto_sync_error: string | null;
    updated_at: Date | string;
  }>('SELECT * FROM qbo_sync_settings WHERE shop_id = $1', [shopId]);

  const row = res.rows[0];
  if (!row) {
    return QboSyncSettingsDtoSchema.parse({
      shop_id: shopId,
      auto_sync_on_finalize: false,
      daily_auto_sync_enabled: false,
      daily_sync_hour_local: 22,
      coa_mapping: QboCoaMappingSchema.parse({}),
      cached_accounts: [],
      accounts_fetched_at: null,
      last_auto_sync_at: null,
      last_auto_sync_status: null,
      last_auto_sync_error: null,
      updated_at: new Date().toISOString(),
    });
  }

  return QboSyncSettingsDtoSchema.parse({
    shop_id: row.shop_id,
    auto_sync_on_finalize: Boolean(row.auto_sync_on_finalize),
    daily_auto_sync_enabled: Boolean(row.daily_auto_sync_enabled),
    daily_sync_hour_local: Number(row.daily_sync_hour_local ?? 22),
    coa_mapping: QboCoaMappingSchema.parse(row.coa_mapping_jsonb ?? {}),
    cached_accounts: Array.isArray(row.cached_accounts_jsonb)
      ? row.cached_accounts_jsonb.map((a) => QboAccountOptionSchema.parse(a))
      : [],
    accounts_fetched_at: row.accounts_fetched_at
      ? new Date(String(row.accounts_fetched_at)).toISOString()
      : null,
    last_auto_sync_at: row.last_auto_sync_at
      ? new Date(String(row.last_auto_sync_at)).toISOString()
      : null,
    last_auto_sync_status: row.last_auto_sync_status ?? null,
    last_auto_sync_error: row.last_auto_sync_error ?? null,
    updated_at: new Date(String(row.updated_at)).toISOString(),
  });
}

/**
 * Best-effort post-finalize auto-sync hook: never fails customer invoice finalization.
 */
export async function triggerAutoSyncOnFinalize(
  ctx: AppContext,
  params: { shopId: string; userId: string; invoiceId: string },
): Promise<void> {
  try {
    const check = await runTenantTx(ctx, params.shopId, params.userId, async (client) => {
      const [settings, qbo] = await Promise.all([
        getOrBuildQboSyncSettings(client, params.shopId),
        loadQboIntegrationState(client, ctx, params.shopId),
      ]);
      return {
        enabled: settings.auto_sync_on_finalize && qbo.connected,
      };
    });
    if (!check.enabled) return;

    await runQboPushSync(ctx, {
      shopId: params.shopId,
      userId: params.userId,
      mode: 'LIVE',
      entity_types: ['INVOICE'],
      invoice_ids: [params.invoiceId],
      limit: 1,
      idempotencyKey: `auto-finalize:${params.invoiceId}`,
      auditRole: 'SYSTEM_AUTO_SYNC',
    });
  } catch {
    // Best-effort: transient QBO failures must never fail customer invoice 201 creation
  }
}
