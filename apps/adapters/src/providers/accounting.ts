import { createHash } from 'node:crypto';
import type {
  ChartOfAccountsMapping,
  CoaValidationReport,
  QboAccountOption,
  QboCoaMapping,
  QboSyncCredentials,
  QboSyncResult,
  QuickBooksSyncAdapter,
} from '@openmechanic/contracts';
import { z } from 'zod';

export const AccountingProviderIdSchema = z.enum(['qbo', 'xero']);
export type AccountingProviderId = z.infer<typeof AccountingProviderIdSchema>;

export const JournalPostingTypeSchema = z.enum(['DEBIT', 'CREDIT']);

export const JournalLineInputSchema = z.object({
  account: z.string().trim().min(1),
  postingType: JournalPostingTypeSchema,
  amountCents: z.union([z.bigint(), z.number().int().nonnegative(), z.string().regex(/^\d+$/)]),
  memo: z.string().trim().optional().default(''),
  entityName: z.string().trim().optional().default('Customer'),
});

export const BalancedJournalBatchInputSchema = z.object({
  provider: AccountingProviderIdSchema,
  shopId: z.string().trim().min(1),
  docNum: z.string().trim().min(1),
  txnDateIso: z.string().trim().min(10),
  currency: z.string().trim().length(3).optional().default('USD'),
  lines: z.array(JournalLineInputSchema).min(2),
});

export class AccountingAdapterError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 422) {
    super(message);
    this.name = 'AccountingAdapterError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface CoaAccountMetadata {
  name: string;
  accountType: 'BANK' | 'OTHER_CURRENT_ASSET' | 'ACCOUNTS_RECEIVABLE' | 'INCOME' | 'LIABILITY' | 'EXPENSE';
}

export interface QboJournalEntryPayload {
  provider: 'qbo';
  DocNumber: string;
  TxnDate: string;
  PrivateNote: string;
  CurrencyRef: { value: string };
  totalDebitsCents: string;
  totalCreditsCents: string;
  Line: Array<{
    Id: string;
    Description: string;
    Amount: number;
    AmountDecimal: string;
    DetailType: 'JournalEntryLineDetail';
    JournalEntryLineDetail: {
      PostingType: 'Debit' | 'Credit';
      AccountRef: { name: string };
    };
  }>;
}

export interface XeroManualJournalPayload {
  provider: 'xero';
  Narration: string;
  Date: string;
  Status: 'POSTED';
  totalDebitsCents: string;
  totalCreditsCents: string;
  JournalLines: Array<{
    LineAmount: number;
    LineAmountDecimal: string;
    AccountCodeOrName: string;
    Description: string;
    PostingType: 'DEBIT' | 'CREDIT';
  }>;
}

export type ProviderJournalPayload = QboJournalEntryPayload | XeroManualJournalPayload;

function toBigIntNonNegative(raw: bigint | number | string, label: string): bigint {
  const val = typeof raw === 'bigint' ? raw : BigInt(String(raw));
  if (val < 0n) {
    throw new AccountingAdapterError(
      'NEGATIVE_JOURNAL_AMOUNT',
      `${label} must be >= 0 cents, got ${val}`,
      400,
    );
  }
  return val;
}

/**
 * Formats non-negative or negative BigInt cents to an exact decimal string ("123.45")
 * without floating-point arithmetic.
 */
export function formatCentsToDecimal(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

const REQUIRED_COA_KEYS: ReadonlyArray<keyof ChartOfAccountsMapping> = [
  'partsSalesAccount',
  'laborSalesAccount',
  'subletSalesAccount',
  'feesAccount',
  'salesTaxPayableAccount',
  'coreLiabilityAccount',
  'discountsAccount',
  'clearingAccount',
  'accountsReceivableAccount',
];

/**
 * Validates Chart-of-Accounts mapping for QBO/Xero clearing-account workflow.
 */
export function validateCoaMapping(
  _shopId: string,
  mapping: Partial<ChartOfAccountsMapping>,
  accountCatalog?: readonly CoaAccountMetadata[],
): CoaValidationReport {
  const missingAccounts: string[] = [];
  const warnings: string[] = [];

  for (const key of REQUIRED_COA_KEYS) {
    const val = mapping[key];
    if (!val || val.trim().length === 0) {
      missingAccounts.push(key);
    }
  }

  if (
    mapping.clearingAccount &&
    mapping.accountsReceivableAccount &&
    mapping.clearingAccount.trim().toLowerCase() ===
      mapping.accountsReceivableAccount.trim().toLowerCase()
  ) {
    warnings.push(
      'clearingAccount must be distinct from accountsReceivableAccount to isolate merchant deposits from open A/R',
    );
  }

  if (
    mapping.partsSalesAccount &&
    mapping.salesTaxPayableAccount &&
    mapping.partsSalesAccount.trim().toLowerCase() ===
      mapping.salesTaxPayableAccount.trim().toLowerCase()
  ) {
    warnings.push('partsSalesAccount and salesTaxPayableAccount should not point to the same account');
  }

  if (accountCatalog && accountCatalog.length > 0) {
    const byName = new Map(
      accountCatalog.map((acc) => [acc.name.trim().toLowerCase(), acc]),
    );

    if (mapping.clearingAccount) {
      const clearing = byName.get(mapping.clearingAccount.trim().toLowerCase());
      if (!clearing) {
        missingAccounts.push(`catalog:${mapping.clearingAccount}`);
      } else if (
        clearing.accountType !== 'BANK' &&
        clearing.accountType !== 'OTHER_CURRENT_ASSET'
      ) {
        warnings.push(
          `clearingAccount "${mapping.clearingAccount}" should have type BANK or OTHER_CURRENT_ASSET, found ${clearing.accountType}`,
        );
      }
    }

    if (mapping.salesTaxPayableAccount) {
      const taxAcc = byName.get(mapping.salesTaxPayableAccount.trim().toLowerCase());
      if (!taxAcc) {
        missingAccounts.push(`catalog:${mapping.salesTaxPayableAccount}`);
      } else if (taxAcc.accountType !== 'LIABILITY') {
        warnings.push(
          `salesTaxPayableAccount "${mapping.salesTaxPayableAccount}" should have type LIABILITY, found ${taxAcc.accountType}`,
        );
      }
    }
  }

  const valid =
    missingAccounts.length === 0 &&
    !warnings.some((w) => w.includes('must be distinct'));

  return {
    valid,
    missingAccounts,
    warnings,
  };
}

/**
 * Builds a strictly balanced double-entry QBO or Xero journal payload.
 * Enforces `totalDebitsCents === totalCreditsCents` using exact BigInt arithmetic.
 */
export function buildBalancedJournalPayload(
  rawInput: z.input<typeof BalancedJournalBatchInputSchema>,
): ProviderJournalPayload {
  const input = BalancedJournalBatchInputSchema.parse(rawInput);

  let totalDebitsCents = 0n;
  let totalCreditsCents = 0n;

  const normalizedLines = input.lines.map((line, index) => {
    const cents = toBigIntNonNegative(line.amountCents, `lines[${index}].amountCents`);
    if (cents === 0n) {
      throw new AccountingAdapterError(
        'ZERO_JOURNAL_LINE',
        `Journal line ${index} (${line.account}) must have positive cents`,
        400,
      );
    }
    if (line.postingType === 'DEBIT') {
      totalDebitsCents += cents;
    } else {
      totalCreditsCents += cents;
    }
    return {
      account: line.account,
      postingType: line.postingType,
      amountCents: cents,
      memo: line.memo || `${line.entityName} - ${input.docNum}`,
    };
  });

  if (totalDebitsCents !== totalCreditsCents) {
    throw new AccountingAdapterError(
      'UNBALANCED_JOURNAL',
      `Double-entry invariant failed for ${input.docNum}: totalDebitsCents (${totalDebitsCents}) !== totalCreditsCents (${totalCreditsCents})`,
      422,
    );
  }

  const txnDate = input.txnDateIso.slice(0, 10);

  if (input.provider === 'qbo') {
    return {
      provider: 'qbo',
      DocNumber: input.docNum,
      TxnDate: txnDate,
      PrivateNote: `OpenMechanic Shop ${input.shopId} Clearing Batch`,
      CurrencyRef: { value: input.currency.toUpperCase() },
      totalDebitsCents: totalDebitsCents.toString(),
      totalCreditsCents: totalCreditsCents.toString(),
      Line: normalizedLines.map((line, idx) => {
        const decimal = formatCentsToDecimal(line.amountCents);
        return {
          Id: String(idx + 1),
          Description: line.memo,
          Amount: Number(decimal),
          AmountDecimal: decimal,
          DetailType: 'JournalEntryLineDetail',
          JournalEntryLineDetail: {
            PostingType: line.postingType === 'DEBIT' ? 'Debit' : 'Credit',
            AccountRef: { name: line.account },
          },
        };
      }),
    };
  }

  return {
    provider: 'xero',
    Narration: `OpenMechanic ${input.docNum} (${input.shopId})`,
    Date: txnDate,
    Status: 'POSTED',
    totalDebitsCents: totalDebitsCents.toString(),
    totalCreditsCents: totalCreditsCents.toString(),
    JournalLines: normalizedLines.map((line) => {
      const signedCents =
        line.postingType === 'DEBIT' ? line.amountCents : -line.amountCents;
      const decimal = formatCentsToDecimal(signedCents);
      return {
        LineAmount: Number(decimal),
        LineAmountDecimal: decimal,
        AccountCodeOrName: line.account,
        Description: line.memo,
        PostingType: line.postingType,
      };
    }),
  };
}

export interface AccountingOAuthCreds {
  accessToken?: string;
  realmId?: string; // QBO
  tenantId?: string; // Xero
  sandbox?: boolean;
}

export async function dispatchAccountingJournal(input: {
  payload: ProviderJournalPayload;
  creds?: AccountingOAuthCreds;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<{
  dispatched: boolean;
  provider: AccountingProviderId;
  externalJournalId?: string;
  payload: ProviderJournalPayload;
}> {
  const { payload, creds } = input;
  if (!creds?.accessToken) {
    throw new AccountingAdapterError(
      'OAUTH_CREDENTIALS_REQUIRED',
      `Shop OAuth2 accessToken is required to post journal to ${payload.provider.toUpperCase()}`,
      428,
    );
  }

  if (payload.provider === 'qbo' && !creds.realmId) {
    throw new AccountingAdapterError(
      'OAUTH_CREDENTIALS_REQUIRED',
      'QBO realmId is required for JournalEntry submission',
      428,
    );
  }
  if (payload.provider === 'xero' && !creds.tenantId) {
    throw new AccountingAdapterError(
      'OAUTH_CREDENTIALS_REQUIRED',
      'Xero tenantId is required for ManualJournals submission',
      428,
    );
  }

  const fetchFn = input.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 8000);

  try {
    if (payload.provider === 'qbo') {
      const host = creds.sandbox
        ? 'https://sandbox-quickbooks.api.intuit.com'
        : 'https://quickbooks.api.intuit.com';
      const url = `${host}/v3/company/${encodeURIComponent(creds.realmId!)}/journalentry`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          DocNumber: payload.DocNumber,
          TxnDate: payload.TxnDate,
          PrivateNote: payload.PrivateNote,
          CurrencyRef: payload.CurrencyRef,
          Line: payload.Line,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new AccountingAdapterError(
          'QBO_API_ERROR',
          `QBO JournalEntry returned HTTP ${res.status}`,
          502,
        );
      }
      const json = (await res.json()) as { JournalEntry?: { Id?: string } };
      return {
        dispatched: true,
        provider: 'qbo',
        externalJournalId: json.JournalEntry?.Id,
        payload,
      };
    }

    const res = await fetchFn('https://api.xero.com/api.xro/2.0/ManualJournals', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        'xero-tenant-id': creds.tenantId!,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ManualJournals: [
          {
            Narration: payload.Narration,
            Date: payload.Date,
            Status: payload.Status,
            JournalLines: payload.JournalLines,
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new AccountingAdapterError(
        'XERO_API_ERROR',
        `Xero ManualJournals returned HTTP ${res.status}`,
        502,
      );
    }
    const json = (await res.json()) as {
      ManualJournals?: Array<{ ManualJournalID?: string }>;
    };
    return {
      dispatched: true,
      provider: 'xero',
      externalJournalId: json.ManualJournals?.[0]?.ManualJournalID,
      payload,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// QuickBooks Online (QBO) v3 Two-Way Entity Sync Adapter
// ---------------------------------------------------------------------------

function centsNumberFromRecord(raw: unknown): bigint {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return BigInt(Math.trunc(raw));
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return BigInt(raw.trim());
  return 0n;
}

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export const ALLOWED_INTUIT_HOSTNAMES = new Set<string>([
  'oauth.platform.intuit.com',
  'developer.api.intuit.com',
  'quickbooks.api.intuit.com',
  'sandbox-quickbooks.api.intuit.com',
]);

export const QBO_OAUTH_AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';
export const QBO_OAUTH_SCOPE = 'com.intuit.quickbooks.accounting';

/**
 * Enforces exact HTTPS Intuit host allowlist without userinfo/non-443 ports.
 */
export function assertAllowedIntuitUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AccountingAdapterError('QBO_HOST_FORBIDDEN', `Invalid Intuit URL: ${rawUrl}`, 403);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    (parsed.port !== '' && parsed.port !== '443') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    !ALLOWED_INTUIT_HOSTNAMES.has(host)
  ) {
    throw new AccountingAdapterError(
      'QBO_HOST_FORBIDDEN',
      `Blocked non-allowlisted Intuit URL host "${parsed.hostname}"`,
      403,
    );
  }
  return parsed;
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
      throw new AccountingAdapterError(
        'QBO_REDIRECT_BLOCKED',
        `Intuit HTTP request attempted a forbidden redirect (${res.status})`,
        502,
      );
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export interface QboOAuthTokensResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  xRefreshTokenExpiresIn: number;
  tokenType: string;
}

function buildIntuitBasicAuthHeader(clientId: string, clientSecret: string): string {
  const encoded = Buffer.from(`${clientId.trim()}:${clientSecret.trim()}`).toString('base64');
  return `Basic ${encoded}`;
}

export async function exchangeAuthorizationCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<QboOAuthTokensResult> {
  const fetchFn = input.fetchFn ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code.trim(),
    redirect_uri: input.redirectUri.trim(),
  });
  const res = await intuitFetch(
    fetchFn,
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
    const code = json.error === 'invalid_grant' ? 'QBO_INVALID_GRANT' : 'QBO_OAUTH_EXCHANGE_FAILED';
    const status = res.status === 400 || res.status === 401 ? 400 : 502;
    throw new AccountingAdapterError(
      code,
      json.error_description || json.error || `Intuit token exchange failed (${res.status})`,
      status,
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
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<QboOAuthTokensResult> {
  const fetchFn = input.fetchFn ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken.trim(),
  });
  const res = await intuitFetch(
    fetchFn,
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
      throw new AccountingAdapterError(
        'QBO_INVALID_GRANT',
        json.error_description || 'QuickBooks Online refresh token is expired or revoked',
        401,
      );
    }
    throw new AccountingAdapterError(
      'QBO_TOKEN_REFRESH_FAILED',
      json.error_description || json.error || `Intuit token refresh failed (${res.status})`,
      502,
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
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ revoked: boolean }> {
  const fetchFn = input.fetchFn ?? fetch;
  const res = await intuitFetch(
    fetchFn,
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
    throw new AccountingAdapterError(
      'QBO_REVOKE_FAILED',
      `Intuit token revoke returned HTTP ${res.status}`,
      502,
    );
  }
  return { revoked: true };
}

function resolveQboCompanyBaseUrl(creds: Pick<QboSyncCredentials, 'realmId' | 'sandbox'>): string {
  const host = creds.sandbox
    ? 'https://sandbox-quickbooks.api.intuit.com'
    : 'https://quickbooks.api.intuit.com';
  return `${host}/v3/company/${encodeURIComponent(creds.realmId.trim())}`;
}

export async function fetchCompanyInfo(input: {
  creds: Pick<QboSyncCredentials, 'accessToken' | 'realmId' | 'sandbox'>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ companyName: string | null; legalName: string | null; country: string | null }> {
  if (!input.creds.accessToken?.trim() || !input.creds.realmId?.trim()) {
    throw new AccountingAdapterError(
      'PARTNER_CREDENTIALS_REQUIRED',
      'QuickBooks Online accessToken and realmId are required',
      428,
    );
  }
  const fetchFn = input.fetchFn ?? fetch;
  const baseUrl = resolveQboCompanyBaseUrl(input.creds);
  const res = await intuitFetch(
    fetchFn,
    `${baseUrl}/companyinfo/${encodeURIComponent(input.creds.realmId.trim())}?minorversion=73`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.creds.accessToken.trim()}`,
        Accept: 'application/json',
      },
    },
    input.timeoutMs ?? 8000,
  );
  if (res.status === 401) {
    throw new AccountingAdapterError('QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)', 401);
  }
  if (!res.ok) {
    throw new AccountingAdapterError(
      'QBO_API_ERROR',
      `QBO CompanyInfo returned HTTP ${res.status}`,
      502,
    );
  }
  const json = (await res.json()) as {
    CompanyInfo?: { CompanyName?: string; LegalName?: string; Country?: string };
  };
  return {
    companyName: json.CompanyInfo?.CompanyName?.trim() || null,
    legalName: json.CompanyInfo?.LegalName?.trim() || null,
    country: json.CompanyInfo?.Country?.trim() || null,
  };
}

export async function fetchAccounts(input: {
  creds: Pick<QboSyncCredentials, 'accessToken' | 'realmId' | 'sandbox'>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<QboAccountOption[]> {
  if (!input.creds.accessToken?.trim() || !input.creds.realmId?.trim()) {
    throw new AccountingAdapterError(
      'PARTNER_CREDENTIALS_REQUIRED',
      'QuickBooks Online accessToken and realmId are required',
      428,
    );
  }
  const fetchFn = input.fetchFn ?? fetch;
  const baseUrl = resolveQboCompanyBaseUrl(input.creds);
  const q = encodeURIComponent('SELECT * FROM Account MAXRESULTS 200');
  const res = await intuitFetch(
    fetchFn,
    `${baseUrl}/query?query=${q}&minorversion=73`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${input.creds.accessToken.trim()}`,
        Accept: 'application/json',
      },
    },
    input.timeoutMs ?? 8000,
  );
  if (res.status === 401) {
    throw new AccountingAdapterError('QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)', 401);
  }
  if (!res.ok) {
    throw new AccountingAdapterError(
      'QBO_API_ERROR',
      `QBO Account query returned HTTP ${res.status}`,
      502,
    );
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
  const accounts: QboAccountOption[] = (json.QueryResponse?.Account ?? [])
    .filter((a) => Boolean(a.Id && a.Name && a.AccountType))
    .map((a) => ({
      id: String(a.Id),
      name: String(a.Name),
      fully_qualified_name: String(a.FullyQualifiedName ?? a.Name),
      account_type: String(a.AccountType),
      account_sub_type: a.AccountSubType ?? null,
      active: a.Active !== false,
      current_balance: typeof a.CurrentBalance === 'number' ? a.CurrentBalance : null,
    }));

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

/**
 * Deterministic 8-slot QuickBooks Chart-of-Accounts auto-mapper.
 */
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

  const partsSalesAccount = pickBestAccountId(active, (a) =>
    scoreIncome(a, ['salesofproductincome'], /\b(part|parts|merchandise|retail)\b/i),
  );
  const laborSalesAccount = pickBestAccountId(active, (a) =>
    scoreIncome(a, ['servicefeeincome'], /\b(labor|service|mechanic|shop\s*labor)\b/i),
  );
  const subletSalesAccount = pickBestAccountId(active, (a) =>
    scoreIncome(a, ['servicefeeincome', 'otherprimaryincome'], /\b(sublet|outside|subcontract|tow)\b/i),
  );
  const feesAccount = pickBestAccountId(active, (a) =>
    scoreIncome(a, ['servicefeeincome', 'otherprimaryincome'], /\b(suppl|hazmat|epa|env|fee|misc)\b/i),
  );

  const salesTaxPayableAccount = pickBestAccountId(active, (a) => {
    const t = a.account_type.toLowerCase();
    const st = (a.account_sub_type ?? '').toLowerCase();
    const n = a.fully_qualified_name.toLowerCase();
    if (st === 'salestaxpayable') return 100;
    if (t.includes('liability') && /\b(sales\s*tax|tax\s*payable)\b/i.test(n)) return 90;
    if (t === 'other current liability' && /\btax\b/i.test(n)) return 60;
    return t === 'other current liability' ? 15 : 0;
  });

  const coreLiabilityAccount = pickBestAccountId(active, (a) => {
    const t = a.account_type.toLowerCase();
    const st = (a.account_sub_type ?? '').toLowerCase();
    const n = a.fully_qualified_name.toLowerCase();
    if (t.includes('liability') && /\bcore\b/i.test(n)) return 100;
    if ((t === 'other current liability' || st === 'othercurrentliabilities') && /\b(deposit|clearing|core)\b/i.test(n)) return 75;
    if (t === 'other current liability' && !/\btax\b/i.test(n)) return 25;
    return 0;
  });

  const discountsAccount = pickBestAccountId(active, (a) => {
    const t = a.account_type.toLowerCase();
    const st = (a.account_sub_type ?? '').toLowerCase();
    const n = a.fully_qualified_name.toLowerCase();
    if (st === 'discountsrefundsgiven' && /\b(discount|promo|coupon|allowance)\b/i.test(n)) return 100;
    if (st === 'discountsrefundsgiven') return 90;
    if ((t === 'income' || t === 'other income' || t === 'expense') && /\b(discount|promo|coupon)\b/i.test(n)) return 75;
    return 0;
  });

  const clearingBankAccount = pickBestAccountId(active, (a) => {
    const t = a.account_type.toLowerCase();
    const st = (a.account_sub_type ?? '').toLowerCase();
    const n = a.fully_qualified_name.toLowerCase();
    if (st === 'undepositedfunds') return 100;
    if ((t === 'other current asset' || t === 'bank') && /\b(undeposited|clearing|merchant)\b/i.test(n)) return 90;
    if (t === 'bank' && /\b(checking|operating|business)\b/i.test(n)) return 70;
    if (t === 'bank') return 50;
    return 0;
  });

  return {
    partsSalesAccount,
    laborSalesAccount,
    subletSalesAccount,
    feesAccount,
    salesTaxPayableAccount,
    coreLiabilityAccount,
    discountsAccount,
    clearingBankAccount,
  };
}

function escapeQboSqlLiteral(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().replace(/'/g, "\\'");
}

export interface QboBuildOptions {
  coaMapping?: Partial<QboCoaMapping> | null;
  qboAccounts?: readonly QboAccountOption[];
  qboCustomerId?: string;
  qboVendorId?: string;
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

export class QuickBooksAdapter implements QuickBooksSyncAdapter {
  readonly id = 'quickbooks' as const;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: { fetchFn?: typeof fetch; timeoutMs?: number } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  private assertCreds(creds: QboSyncCredentials): {
    accessToken: string;
    realmId: string;
    baseUrl: string;
  } {
    if (!creds?.accessToken?.trim() || !creds?.realmId?.trim()) {
      throw new AccountingAdapterError(
        'PARTNER_CREDENTIALS_REQUIRED',
        'QuickBooks Online accessToken and realmId are required',
        428,
      );
    }
    const host = creds.sandbox
      ? 'https://sandbox-quickbooks.api.intuit.com'
      : 'https://quickbooks.api.intuit.com';
    return {
      accessToken: creds.accessToken.trim(),
      realmId: creds.realmId.trim(),
      baseUrl: `${host}/v3/company/${encodeURIComponent(creds.realmId.trim())}`,
    };
  }

  buildQboInvoicePayload(
    invoice: Record<string, unknown>,
    lines: readonly Record<string, unknown>[],
    customer: Record<string, unknown>,
    options?: QboBuildOptions,
  ): Record<string, unknown> {
    const docNum = String(invoice.invoice_number ?? invoice.id ?? 'INV');
    const txnDate = String(invoice.finalized_at ?? invoice.created_at ?? new Date().toISOString()).slice(0, 10);
    const dueDate = String(invoice.ar_due_date ?? txnDate).slice(0, 10);
    const taxCents = centsNumberFromRecord(invoice.tax_cents);
    const discountCents = centsNumberFromRecord(invoice.discount_cents);
    const customerName =
      String(customer.company_name ?? '').trim() ||
      `${String(customer.first_name ?? 'Customer')} ${String(customer.last_name ?? '')}`.trim();
    const coa = options?.coaMapping ?? null;
    const accts = options?.qboAccounts;

    const mapLineTypeAccount = (lineType: string): { value?: string; name: string } | null => {
      if (!coa) return null;
      if (lineType === 'PART') return resolveAccountRefFromMapping(coa.partsSalesAccount, 'Parts Sales', accts);
      if (lineType === 'REPAIR_LABOR' || lineType === 'DIAGNOSTIC_LABOR') {
        return resolveAccountRefFromMapping(coa.laborSalesAccount, 'Labor Sales', accts);
      }
      if (lineType === 'SUBLET') return resolveAccountRefFromMapping(coa.subletSalesAccount, 'Sublet Sales', accts);
      if (lineType === 'CORE') return resolveAccountRefFromMapping(coa.coreLiabilityAccount, 'Core Deposit Liability', accts);
      if (
        lineType === 'SHOP_SUPPLIES' ||
        lineType === 'HAZMAT' ||
        lineType === 'ENVIRONMENTAL_FEE' ||
        lineType === 'SHOP_FEE'
      ) {
        return resolveAccountRefFromMapping(coa.feesAccount, 'Shop Supplies & Fees', accts);
      }
      return null;
    };

    const qboLines: Array<Record<string, unknown>> = lines.map((line, idx) => {
      const lineSubCents = centsNumberFromRecord(line.line_subtotal_cents);
      const amountDecimal = formatCentsToDecimal(lineSubCents < 0n ? -lineSubCents : lineSubCents);
      const lineType = String(line.line_type ?? 'Services');
      if (lineType === 'DISCOUNT') {
        const discountAcctRef = coa?.discountsAccount
          ? resolveAccountRefFromMapping(coa.discountsAccount, 'Discounts Given', accts)
          : null;
        return {
          Id: String(idx + 1),
          DetailType: 'DiscountLineDetail',
          Amount: Number(amountDecimal),
          Description: String(line.description ?? 'Discount'),
          DiscountLineDetail: {
            PercentBased: false,
            ...(discountAcctRef ? { DiscountAccountRef: discountAcctRef } : {}),
          },
        };
      }
      const mappedAcctRef = mapLineTypeAccount(lineType);
      return {
        Id: String(idx + 1),
        DetailType: 'SalesItemLineDetail',
        Amount: Number(amountDecimal),
        Description: String(line.description ?? 'Service Line'),
        SalesItemLineDetail: {
          Qty: Number(line.qty ?? 1),
          ItemRef: mappedAcctRef ?? { name: lineType },
        },
      };
    });

    if (qboLines.length === 0) {
      const grandTotalCents = centsNumberFromRecord(invoice.grand_total_cents);
      const defaultSvcRef = coa?.laborSalesAccount
        ? resolveAccountRefFromMapping(coa.laborSalesAccount, 'Services', accts)
        : { name: 'Services' };
      qboLines.push({
        Id: '1',
        DetailType: 'SalesItemLineDetail',
        Amount: Number(formatCentsToDecimal(grandTotalCents)),
        Description: `Repair Order Invoice #${docNum}`,
        SalesItemLineDetail: {
          Qty: 1,
          ItemRef: defaultSvcRef,
        },
      });
    } else if (discountCents > 0n && !lines.some((l) => String(l.line_type) === 'DISCOUNT')) {
      const discountAcctRef = coa?.discountsAccount
        ? resolveAccountRefFromMapping(coa.discountsAccount, 'Discounts Given', accts)
        : null;
      qboLines.push({
        Id: String(qboLines.length + 1),
        DetailType: 'DiscountLineDetail',
        Amount: Number(formatCentsToDecimal(discountCents)),
        Description: 'Promotional Discount',
        DiscountLineDetail: {
          PercentBased: false,
          ...(discountAcctRef ? { DiscountAccountRef: discountAcctRef } : {}),
        },
      });
    }

    const salesTaxRef = coa?.salesTaxPayableAccount
      ? resolveAccountRefFromMapping(coa.salesTaxPayableAccount, 'Sales Tax Payable', accts)
      : null;

    return {
      DocNumber: docNum,
      TxnDate: txnDate,
      DueDate: dueDate,
      CustomerRef: {
        name: customerName,
        value: options?.qboCustomerId?.trim() || String(customer.id ?? '1'),
      },
      Line: qboLines,
      TxnTaxDetail: {
        TotalTax: Number(formatCentsToDecimal(taxCents)),
        ...(salesTaxRef ? { TxnTaxCodeRef: salesTaxRef } : {}),
      },
      PrivateNote: `OpenMechanic Invoice ${String(invoice.id ?? docNum)}`,
    };
  }

  buildQboPaymentPayload(
    payment: Record<string, unknown>,
    qboInvoiceId: string,
    customer: Record<string, unknown>,
    options?: QboBuildOptions,
  ): Record<string, unknown> {
    const amountCents =
      centsNumberFromRecord(payment.amount_cents) + centsNumberFromRecord(payment.tip_cents);
    const totalAmtDecimal = formatCentsToDecimal(amountCents);
    const customerName =
      String(customer.company_name ?? '').trim() ||
      `${String(customer.first_name ?? 'Customer')} ${String(customer.last_name ?? '')}`.trim();
    const clearingRef = options?.coaMapping?.clearingBankAccount
      ? resolveAccountRefFromMapping(
          options.coaMapping.clearingBankAccount,
          'Undeposited Funds',
          options.qboAccounts,
        )
      : null;

    return {
      TotalAmt: Number(totalAmtDecimal),
      TxnDate: String(payment.created_at ?? new Date().toISOString()).slice(0, 10),
      CustomerRef: {
        name: customerName,
        value: options?.qboCustomerId?.trim() || String(customer.id ?? '1'),
      },
      ...(clearingRef ? { DepositToAccountRef: clearingRef } : {}),
      PaymentRefNum: String(payment.provider_payment_id ?? payment.id ?? ''),
      Line: [
        {
          Amount: Number(totalAmtDecimal),
          LinkedTxn: [
            {
              TxnId: qboInvoiceId,
              TxnType: 'Invoice',
            },
          ],
        },
      ],
    };
  }

  buildQboBillPayload(
    po: Record<string, unknown>,
    poLines: readonly Record<string, unknown>[],
    vendor: Record<string, unknown>,
    options?: QboBuildOptions,
  ): Record<string, unknown> {
    const docNum = String(po.po_number ?? po.id ?? 'PO');
    const txnDate = String(po.ordered_at ?? po.created_at ?? new Date().toISOString()).slice(0, 10);
    const expenseAcctRef = options?.coaMapping?.partsSalesAccount
      ? resolveAccountRefFromMapping(
          options.coaMapping.partsSalesAccount,
          'Parts Inventory / COGS',
          options.qboAccounts,
        )
      : { name: 'Parts Inventory / COGS' };

    const qboLines = poLines.map((line, idx) => {
      const unitCost = centsNumberFromRecord(line.unit_cost_cents);
      const coreCost = centsNumberFromRecord(line.core_cost_cents);
      const qtyScaled = BigInt(Math.round(Number(line.qty_ordered ?? 1) * 10000));
      const extCents = ((unitCost + coreCost) * qtyScaled + 5000n) / 10000n;
      return {
        Id: String(idx + 1),
        DetailType: 'AccountBasedExpenseLineDetail',
        Amount: Number(formatCentsToDecimal(extCents)),
        Description: String(line.description ?? line.sku ?? 'Parts Purchase'),
        AccountBasedExpenseLineDetail: {
          AccountRef: expenseAcctRef,
        },
      };
    });

    return {
      DocNumber: docNum,
      TxnDate: txnDate,
      VendorRef: {
        name: String(vendor.name ?? 'Parts Vendor'),
        value: options?.qboVendorId?.trim() || String(vendor.id ?? '1'),
      },
      Line: qboLines,
    };
  }

  private async resolveNamedEntityRef(
    creds: QboSyncCredentials,
    entity: 'Customer' | 'Vendor',
    displayName: string,
  ): Promise<{ value: string; name: string }> {
    const auth = this.assertCreds(creds);
    const safeName = displayName.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim() || entity;
    const escaped = escapeQboSqlLiteral(safeName);
    const query = encodeURIComponent(
      `SELECT * FROM ${entity} WHERE DisplayName = '${escaped}' MAXRESULTS 1`,
    );
    const queryRes = await intuitFetch(
      this.fetchFn,
      `${auth.baseUrl}/query?query=${query}&minorversion=73`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          Accept: 'application/json',
        },
      },
      this.timeoutMs,
    );
    if (queryRes.status === 401) {
      throw new AccountingAdapterError('QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)', 401);
    }
    if (!queryRes.ok) {
      throw new AccountingAdapterError(
        'QBO_API_ERROR',
        `QBO ${entity} lookup returned HTTP ${queryRes.status}`,
        502,
      );
    }
    const queryJson = (await queryRes.json()) as {
      QueryResponse?: Record<string, Array<{ Id?: string; DisplayName?: string }>>;
    };
    const found = queryJson.QueryResponse?.[entity]?.[0];
    if (found?.Id) {
      return { value: found.Id, name: found.DisplayName ?? safeName };
    }

    const resource = entity.toLowerCase();
    const createRes = await intuitFetch(
      this.fetchFn,
      `${auth.baseUrl}/${resource}?minorversion=73`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ DisplayName: safeName }),
      },
      this.timeoutMs,
    );
    if (createRes.status === 401) {
      throw new AccountingAdapterError('QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)', 401);
    }
    if (!createRes.ok) {
      throw new AccountingAdapterError(
        'QBO_API_ERROR',
        `QBO ${entity} create returned HTTP ${createRes.status}`,
        502,
      );
    }
    const createJson = (await createRes.json()) as Record<
      string,
      { Id?: string; DisplayName?: string }
    >;
    const created = createJson[entity];
    return {
      value: created?.Id ?? '1',
      name: created?.DisplayName ?? safeName,
    };
  }

  async resolveCustomerRef(
    customer: Record<string, unknown>,
    creds: QboSyncCredentials,
  ): Promise<{ value: string; name: string }> {
    const displayName =
      String(customer.company_name ?? '').trim() ||
      `${String(customer.first_name ?? 'Customer')} ${String(customer.last_name ?? '')}`.trim();
    return this.resolveNamedEntityRef(creds, 'Customer', displayName);
  }

  async resolveVendorRef(
    vendor: Record<string, unknown>,
    creds: QboSyncCredentials,
  ): Promise<{ value: string; name: string }> {
    const displayName = String(vendor.name ?? 'Parts Vendor').trim();
    return this.resolveNamedEntityRef(creds, 'Vendor', displayName);
  }

  private async postEntity(
    creds: QboSyncCredentials,
    resource: 'invoice' | 'payment' | 'bill',
    entityType: 'INVOICE' | 'PAYMENT' | 'BILL',
    payload: Record<string, unknown>,
  ): Promise<QboSyncResult> {
    const auth = this.assertCreds(creds);
    const payloadSha256 = sha256Hex(payload);

    const res = await intuitFetch(
      this.fetchFn,
      `${auth.baseUrl}/${resource}?minorversion=73`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      },
      this.timeoutMs,
    );
    if (res.status === 401) {
      throw new AccountingAdapterError(
        'QBO_UNAUTHORIZED',
        `QBO ${resource} sync unauthorized (HTTP 401)`,
        401,
      );
    }
    if (!res.ok) {
      throw new AccountingAdapterError(
        'QBO_API_ERROR',
        `QBO ${resource} sync returned HTTP ${res.status}`,
        502,
      );
    }
    const json = (await res.json()) as Record<string, { Id?: string; SyncToken?: string }>;
    const key =
      resource === 'invoice' ? 'Invoice' : resource === 'payment' ? 'Payment' : 'Bill';
    const entity = json[key];
    return {
      externalId: entity?.Id ?? `qbo-${resource}-unknown`,
      syncToken: entity?.SyncToken ?? '0',
      entityType,
      payloadSha256,
    };
  }

  async syncInvoice(input: {
    invoice: Record<string, unknown>;
    lines: readonly Record<string, unknown>[];
    customer: Record<string, unknown>;
    creds: QboSyncCredentials;
    qboCustomerId?: string;
  }): Promise<QboSyncResult> {
    const payload = this.buildQboInvoicePayload(input.invoice, input.lines, input.customer, {
      coaMapping: input.creds.coaMapping,
      qboAccounts: input.creds.qboAccounts,
      qboCustomerId: input.qboCustomerId,
    });
    return this.postEntity(input.creds, 'invoice', 'INVOICE', payload);
  }

  async syncPayment(input: {
    payment: Record<string, unknown>;
    qboInvoiceId: string;
    customer: Record<string, unknown>;
    creds: QboSyncCredentials;
    qboCustomerId?: string;
  }): Promise<QboSyncResult> {
    const payload = this.buildQboPaymentPayload(
      input.payment,
      input.qboInvoiceId,
      input.customer,
      {
        coaMapping: input.creds.coaMapping,
        qboAccounts: input.creds.qboAccounts,
        qboCustomerId: input.qboCustomerId,
      },
    );
    return this.postEntity(input.creds, 'payment', 'PAYMENT', payload);
  }

  async syncBill(input: {
    po: Record<string, unknown>;
    poLines: readonly Record<string, unknown>[];
    vendor: Record<string, unknown>;
    creds: QboSyncCredentials;
    qboVendorId?: string;
  }): Promise<QboSyncResult> {
    const payload = this.buildQboBillPayload(input.po, input.poLines, input.vendor, {
      coaMapping: input.creds.coaMapping,
      qboAccounts: input.creds.qboAccounts,
      qboVendorId: input.qboVendorId,
    });
    return this.postEntity(input.creds, 'bill', 'BILL', payload);
  }

  async pullUpdates(input: {
    sinceIso?: string;
    creds: QboSyncCredentials;
  }): Promise<{
    payments: Array<{
      externalPaymentId: string;
      qboInvoiceId: string | null;
      docNumber: string | null;
      amountCents: number;
      paymentMethod: string | null;
      txnDate: string;
      syncToken: string | null;
    }>;
    invoices: Array<{
      externalInvoiceId: string;
      docNumber: string | null;
      balanceCents: number;
      totalCents: number;
      syncToken: string | null;
    }>;
  }> {
    const auth = this.assertCreds(input.creds);
    const sinceFilter = input.sinceIso
      ? ` WHERE MetaData.LastUpdatedTime >= '${input.sinceIso.slice(0, 10)}'`
      : '';

    const runQuery = async (entity: 'Payment' | 'Invoice') => {
      const q = encodeURIComponent(`SELECT * FROM ${entity}${sinceFilter} MAXRESULTS 50`);
      const res = await intuitFetch(
        this.fetchFn,
        `${auth.baseUrl}/query?query=${q}&minorversion=73`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${auth.accessToken}`,
            Accept: 'application/json',
          },
        },
        this.timeoutMs,
      );
      if (res.status === 401) {
        throw new AccountingAdapterError('QBO_UNAUTHORIZED', 'QuickBooks access token rejected (401)', 401);
      }
      if (!res.ok) {
        throw new AccountingAdapterError(
          'QBO_API_ERROR',
          `QBO ${entity} query returned HTTP ${res.status}`,
          502,
        );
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

    const payments = (payJson.QueryResponse?.Payment ?? []).map((p) => {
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

    const invoices = (invJson.QueryResponse?.Invoice ?? []).map((inv) => ({
      externalInvoiceId: inv.Id,
      docNumber: inv.DocNumber ?? null,
      balanceCents: Math.round((inv.Balance ?? 0) * 100),
      totalCents: Math.round((inv.TotalAmt ?? 0) * 100),
      syncToken: inv.SyncToken ?? null,
    }));

    return { payments, invoices };
  }
}
