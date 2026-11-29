import { createHash } from 'node:crypto';
import type {
  ChartOfAccountsMapping,
  CoaValidationReport,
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
  ): Record<string, unknown> {
    const docNum = String(invoice.invoice_number ?? invoice.id ?? 'INV');
    const txnDate = String(invoice.finalized_at ?? invoice.created_at ?? new Date().toISOString()).slice(0, 10);
    const dueDate = String(invoice.ar_due_date ?? txnDate).slice(0, 10);
    const taxCents = centsNumberFromRecord(invoice.tax_cents);
    const discountCents = centsNumberFromRecord(invoice.discount_cents);
    const customerName =
      String(customer.company_name ?? '').trim() ||
      `${String(customer.first_name ?? 'Customer')} ${String(customer.last_name ?? '')}`.trim();

    const qboLines: Array<Record<string, unknown>> = lines.map((line, idx) => {
      const lineSubCents = centsNumberFromRecord(line.line_subtotal_cents);
      const amountDecimal = formatCentsToDecimal(lineSubCents < 0n ? -lineSubCents : lineSubCents);
      if (String(line.line_type) === 'DISCOUNT') {
        return {
          Id: String(idx + 1),
          DetailType: 'DiscountLineDetail',
          Amount: Number(amountDecimal),
          Description: String(line.description ?? 'Discount'),
          DiscountLineDetail: {
            PercentBased: false,
          },
        };
      }
      return {
        Id: String(idx + 1),
        DetailType: 'SalesItemLineDetail',
        Amount: Number(amountDecimal),
        Description: String(line.description ?? 'Service Line'),
        SalesItemLineDetail: {
          Qty: Number(line.qty ?? 1),
          ItemRef: { name: String(line.line_type ?? 'Services') },
        },
      };
    });

    if (qboLines.length === 0) {
      const grandTotalCents = centsNumberFromRecord(invoice.grand_total_cents);
      qboLines.push({
        Id: '1',
        DetailType: 'SalesItemLineDetail',
        Amount: Number(formatCentsToDecimal(grandTotalCents)),
        Description: `Repair Order Invoice #${docNum}`,
        SalesItemLineDetail: {
          Qty: 1,
          ItemRef: { name: 'Services' },
        },
      });
    } else if (discountCents > 0n && !lines.some((l) => String(l.line_type) === 'DISCOUNT')) {
      qboLines.push({
        Id: String(qboLines.length + 1),
        DetailType: 'DiscountLineDetail',
        Amount: Number(formatCentsToDecimal(discountCents)),
        Description: 'Promotional Discount',
        DiscountLineDetail: { PercentBased: false },
      });
    }

    return {
      DocNumber: docNum,
      TxnDate: txnDate,
      DueDate: dueDate,
      CustomerRef: {
        name: customerName,
        value: String(customer.id ?? '1'),
      },
      Line: qboLines,
      TxnTaxDetail: {
        TotalTax: Number(formatCentsToDecimal(taxCents)),
      },
      PrivateNote: `OpenMechanic Invoice ${String(invoice.id ?? docNum)}`,
    };
  }

  buildQboPaymentPayload(
    payment: Record<string, unknown>,
    qboInvoiceId: string,
    customer: Record<string, unknown>,
  ): Record<string, unknown> {
    const amountCents =
      centsNumberFromRecord(payment.amount_cents) + centsNumberFromRecord(payment.tip_cents);
    const totalAmtDecimal = formatCentsToDecimal(amountCents);
    const customerName =
      String(customer.company_name ?? '').trim() ||
      `${String(customer.first_name ?? 'Customer')} ${String(customer.last_name ?? '')}`.trim();

    return {
      TotalAmt: Number(totalAmtDecimal),
      TxnDate: String(payment.created_at ?? new Date().toISOString()).slice(0, 10),
      CustomerRef: {
        name: customerName,
        value: String(customer.id ?? '1'),
      },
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
  ): Record<string, unknown> {
    const docNum = String(po.po_number ?? po.id ?? 'PO');
    const txnDate = String(po.ordered_at ?? po.created_at ?? new Date().toISOString()).slice(0, 10);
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
          AccountRef: { name: 'Parts Inventory / COGS' },
        },
      };
    });

    return {
      DocNumber: docNum,
      TxnDate: txnDate,
      VendorRef: {
        name: String(vendor.name ?? 'Parts Vendor'),
        value: String(vendor.id ?? '1'),
      },
      Line: qboLines,
    };
  }

  private async postEntity(
    creds: QboSyncCredentials,
    resource: 'invoice' | 'payment' | 'bill',
    entityType: 'INVOICE' | 'PAYMENT' | 'BILL',
    payload: Record<string, unknown>,
  ): Promise<QboSyncResult> {
    const auth = this.assertCreds(creds);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const payloadSha256 = sha256Hex(payload);

    try {
      const res = await this.fetchFn(`${auth.baseUrl}/${resource}?minorversion=73`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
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
    } finally {
      clearTimeout(timer);
    }
  }

  async syncInvoice(input: {
    invoice: Record<string, unknown>;
    lines: readonly Record<string, unknown>[];
    customer: Record<string, unknown>;
    creds: QboSyncCredentials;
  }): Promise<QboSyncResult> {
    const payload = this.buildQboInvoicePayload(input.invoice, input.lines, input.customer);
    return this.postEntity(input.creds, 'invoice', 'INVOICE', payload);
  }

  async syncPayment(input: {
    payment: Record<string, unknown>;
    qboInvoiceId: string;
    customer: Record<string, unknown>;
    creds: QboSyncCredentials;
  }): Promise<QboSyncResult> {
    const payload = this.buildQboPaymentPayload(input.payment, input.qboInvoiceId, input.customer);
    return this.postEntity(input.creds, 'payment', 'PAYMENT', payload);
  }

  async syncBill(input: {
    po: Record<string, unknown>;
    poLines: readonly Record<string, unknown>[];
    vendor: Record<string, unknown>;
    creds: QboSyncCredentials;
  }): Promise<QboSyncResult> {
    const payload = this.buildQboBillPayload(input.po, input.poLines, input.vendor);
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
    const query = encodeURIComponent(`SELECT * FROM Payment${sinceFilter} MAXRESULTS 50`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(
        `${auth.baseUrl}/query?query=${query}&minorversion=73`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${auth.accessToken}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        throw new AccountingAdapterError(
          'QBO_API_ERROR',
          `QBO query returned HTTP ${res.status}`,
          502,
        );
      }
      const json = (await res.json()) as {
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

      const payments = (json.QueryResponse?.Payment ?? []).map((p) => {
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

      const invoices = (json.QueryResponse?.Invoice ?? []).map((inv) => ({
        externalInvoiceId: inv.Id,
        docNumber: inv.DocNumber ?? null,
        balanceCents: Math.round((inv.Balance ?? 0) * 100),
        totalCents: Math.round((inv.TotalAmt ?? 0) * 100),
        syncToken: inv.SyncToken ?? null,
      }));

      return { payments, invoices };
    } finally {
      clearTimeout(timer);
    }
  }
}
