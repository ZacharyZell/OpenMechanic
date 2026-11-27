import type {
  AccountingBatchArtifact,
  ChartOfAccountsMapping,
} from '@openmechanic/contracts';
import { withTenantTx, type OpenMechanicDb } from '@openmechanic/db';
import { FinanceMathError } from '@openmechanic/finance';
import type { Pool, PoolClient } from 'pg';

export const DEFAULT_COA_MAPPING: ChartOfAccountsMapping = {
  partsSalesAccount: 'Parts Sales',
  laborSalesAccount: 'Labor Sales',
  subletSalesAccount: 'Sublet Sales',
  feesAccount: 'Shop Supplies & Fees',
  salesTaxPayableAccount: 'Sales Tax Payable',
  coreLiabilityAccount: 'Core Deposit Liability',
  discountsAccount: 'Discounts Given',
  clearingAccount: 'Undeposited Funds / Merchant Clearing',
  accountsReceivableAccount: 'Accounts Receivable',
};

export interface AccountingBatchInvoiceInput {
  id: string;
  invoiceNumber: number;
  roNumber: number;
  customerName: string;
  finalizedAtIso: string;
  status: 'OPEN' | 'PARTIALLY_PAID' | 'PAID' | 'VOIDED';
  partsSubtotalCents: bigint;
  laborSubtotalCents: bigint;
  subletSubtotalCents: bigint;
  feesSubtotalCents: bigint;
  coresSubtotalCents: bigint;
  discountCents: bigint;
  taxCents: bigint;
  grandTotalCents: bigint;
}

export interface AccountingBatchPaymentInput {
  id: string;
  invoiceNumber: number | null;
  customerName: string;
  provider: string;
  tenderType: string;
  amountCents: bigint;
  tipCents: bigint;
  settledAtIso: string;
  status: 'PENDING' | 'SETTLED' | 'FAILED';
}

export interface AccountingBatchRefundInput {
  id: string;
  invoiceNumber: number | null;
  customerName: string;
  provider: string;
  amountCents: bigint;
  refundedAtIso: string;
  status: 'PENDING' | 'SETTLED' | 'FAILED';
}

export interface AccountingBatchCreditMemoInput {
  id: string;
  creditMemoNumber: number;
  invoiceNumber: number | null;
  customerName: string;
  reason: string;
  subtotalCents: bigint;
  taxCents: bigint;
  totalCents: bigint;
  createdAtIso: string;
}

export interface DailyAccountingSourceRecords {
  shopId: string;
  fromIso: string;
  toIso: string;
  closedBeforeIso?: string;
  invoices: readonly AccountingBatchInvoiceInput[];
  payments: readonly AccountingBatchPaymentInput[];
  refunds: readonly AccountingBatchRefundInput[];
  creditMemos: readonly AccountingBatchCreditMemoInput[];
}

export interface JournalPostingLine {
  account: string;
  postingType: 'DEBIT' | 'CREDIT';
  amountCents: bigint;
  memo: string;
  entityName: string;
}

export interface JournalTransactionEntry {
  transactionId: string;
  transactionType: 'INVOICE' | 'PAYMENT' | 'REFUND' | 'CREDIT_MEMO';
  docNum: string;
  txnDateIso: string;
  totalDebitsCents: bigint;
  totalCreditsCents: bigint;
  lines: JournalPostingLine[];
}

export interface DailyClearingAccountingBatch {
  shopId: string;
  fromIso: string;
  toIso: string;
  entries: JournalTransactionEntry[];
  totalDebitsCents: bigint;
  totalCreditsCents: bigint;
  invoiceCount: number;
  paymentCount: number;
  refundCount: number;
  creditMemoCount: number;
  csvArtifact: AccountingBatchArtifact;
  iifArtifact: AccountingBatchArtifact;
  qboBatchArtifact: AccountingBatchArtifact;
  xeroBatchArtifact: AccountingBatchArtifact;
}

/**
 * Formats integer BigInt cents into an exact decimal string (e.g. 12345n -> "123.45")
 * without ever touching IEEE-754 floating-point numbers.
 */
export function formatBigIntCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const dollars = abs / 100n;
  const remainder = abs % 100n;
  const centsStr = remainder.toString().padStart(2, '0');
  return `${negative ? '-' : ''}${dollars.toString()}.${centsStr}`;
}

function escapeCsvCell(val: string | number | bigint): string {
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatIifDate(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) {
    throw new FinanceMathError(`Invalid ISO date for accounting export: "${isoDate}"`);
  }
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${mm}/${dd}/${yyyy}`;
}

function sanitizeIifField(val: string): string {
  return val.replace(/[\t\r\n]/g, ' ').trim();
}

function isWithinRange(iso: string, fromMs: number, toMs: number, closedBeforeMs?: number): boolean {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return false;
  if (ms < fromMs || ms > toMs) return false;
  if (closedBeforeMs !== undefined && ms <= closedBeforeMs) return false;
  return true;
}

function addBalancedEntry(
  entries: JournalTransactionEntry[],
  entry: Omit<JournalTransactionEntry, 'totalDebitsCents' | 'totalCreditsCents'>,
): void {
  let totalDebitsCents = 0n;
  let totalCreditsCents = 0n;

  for (const line of entry.lines) {
    if (line.amountCents < 0n) {
      throw new FinanceMathError(
        `Journal line amount must be non-negative (${entry.docNum} ${line.memo})`,
      );
    }
    if (line.postingType === 'DEBIT') {
      totalDebitsCents += line.amountCents;
    } else {
      totalCreditsCents += line.amountCents;
    }
  }

  if (totalDebitsCents !== totalCreditsCents) {
    throw new FinanceMathError(
      `Unbalanced accounting entry ${entry.docNum}: debits=${totalDebitsCents} != credits=${totalCreditsCents}`,
    );
  }

  entries.push({
    ...entry,
    totalDebitsCents,
    totalCreditsCents,
  });
}

function buildCsvArtifact(entries: readonly JournalTransactionEntry[]): AccountingBatchArtifact {
  const header = [
    'ENTRY_TYPE',
    'DOC_NUM',
    'TXN_DATE',
    'POSTING_TYPE',
    'ACCOUNT',
    'ENTITY',
    'AMOUNT_CENTS',
    'AMOUNT_USD',
    'MEMO',
  ].join(',');

  const rows: string[] = [header];
  for (const entry of entries) {
    for (const line of entry.lines) {
      rows.push(
        [
          entry.transactionType,
          entry.docNum,
          entry.txnDateIso,
          line.postingType,
          line.account,
          line.entityName,
          line.amountCents.toString(),
          formatBigIntCents(line.amountCents),
          line.memo,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
  }

  return {
    exporterId: 'csv',
    filename: 'openmechanic-daily-clearing-batch.csv',
    mimeType: 'text/csv; charset=utf-8',
    content: rows.join('\n'),
    invoiceCount: entries.filter((e) => e.transactionType === 'INVOICE').length,
    creditMemoCount: entries.filter((e) => e.transactionType === 'CREDIT_MEMO').length,
    paymentCount: entries.filter((e) => e.transactionType === 'PAYMENT').length,
    refundCount: entries.filter((e) => e.transactionType === 'REFUND').length,
  };
}

function buildIifArtifact(entries: readonly JournalTransactionEntry[]): AccountingBatchArtifact {
  const rows: string[] = [
    '!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
    '!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tNAME\tAMOUNT\tDOCNUM\tMEMO',
    '!ENDTRNS',
  ];

  for (const entry of entries) {
    if (entry.lines.length === 0) continue;
    const dateStr = formatIifDate(entry.txnDateIso);
    const first = entry.lines[0]!;
    const firstSignedCents =
      first.postingType === 'DEBIT' ? first.amountCents : -first.amountCents;

    rows.push(
      `TRNS\t\tGENERAL JOURNAL\t${dateStr}\t${sanitizeIifField(first.account)}\t${sanitizeIifField(first.entityName)}\t${formatBigIntCents(firstSignedCents)}\t${sanitizeIifField(entry.docNum)}\t${sanitizeIifField(first.memo)}`,
    );

    for (let i = 1; i < entry.lines.length; i += 1) {
      const line = entry.lines[i]!;
      const signedCents =
        line.postingType === 'DEBIT' ? line.amountCents : -line.amountCents;
      rows.push(
        `SPL\t\tGENERAL JOURNAL\t${dateStr}\t${sanitizeIifField(line.account)}\t${sanitizeIifField(line.entityName)}\t${formatBigIntCents(signedCents)}\t${sanitizeIifField(entry.docNum)}\t${sanitizeIifField(line.memo)}`,
      );
    }
    rows.push('ENDTRNS');
  }

  return {
    exporterId: 'iif',
    filename: 'openmechanic-daily-clearing-batch.iif',
    mimeType: 'text/plain; charset=utf-8',
    content: rows.join('\n'),
    invoiceCount: entries.filter((e) => e.transactionType === 'INVOICE').length,
    creditMemoCount: entries.filter((e) => e.transactionType === 'CREDIT_MEMO').length,
    paymentCount: entries.filter((e) => e.transactionType === 'PAYMENT').length,
    refundCount: entries.filter((e) => e.transactionType === 'REFUND').length,
  };
}

function buildStructuredBatchArtifact(
  exporterId: 'qbo' | 'xero',
  shopId: string,
  fromIso: string,
  toIso: string,
  entries: readonly JournalTransactionEntry[],
  totalDebitsCents: bigint,
  totalCreditsCents: bigint,
): AccountingBatchArtifact {
  const payload = {
    provider: exporterId,
    shopId,
    fromIso,
    toIso,
    currency: 'USD',
    totalDebitsCents: totalDebitsCents.toString(),
    totalCreditsCents: totalCreditsCents.toString(),
    balanced: totalDebitsCents === totalCreditsCents,
    journalEntries: entries.map((entry) => ({
      transactionId: entry.transactionId,
      transactionType: entry.transactionType,
      docNum: entry.docNum,
      txnDate: entry.txnDateIso.slice(0, 10),
      totalDebitsCents: entry.totalDebitsCents.toString(),
      totalCreditsCents: entry.totalCreditsCents.toString(),
      lines: entry.lines.map((line) => ({
        account: line.account,
        postingType: line.postingType,
        amountCents: line.amountCents.toString(),
        amountDecimal: formatBigIntCents(line.amountCents),
        memo: line.memo,
        entityName: line.entityName,
      })),
    })),
  };

  return {
    exporterId,
    filename: `openmechanic-${exporterId}-batch.json`,
    mimeType: 'application/json; charset=utf-8',
    content: JSON.stringify(payload, null, 2),
    invoiceCount: entries.filter((e) => e.transactionType === 'INVOICE').length,
    creditMemoCount: entries.filter((e) => e.transactionType === 'CREDIT_MEMO').length,
    paymentCount: entries.filter((e) => e.transactionType === 'PAYMENT').length,
    refundCount: entries.filter((e) => e.transactionType === 'REFUND').length,
  };
}

/**
 * Pure deterministic integer-cent daily clearing-account accounting batch builder.
 * Generates balanced double-entry journals plus CSV, QuickBooks IIF, and structured QBO/Xero artifacts.
 */
export function buildDailyClearingAccountingBatch(
  source: DailyAccountingSourceRecords,
  coa: ChartOfAccountsMapping = DEFAULT_COA_MAPPING,
): DailyClearingAccountingBatch {
  const fromMs = Date.parse(source.fromIso);
  const toMs = Date.parse(source.toIso);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || fromMs > toMs) {
    throw new FinanceMathError('Invalid fromIso/toIso window for accounting batch');
  }
  const closedBeforeMs = source.closedBeforeIso
    ? Date.parse(source.closedBeforeIso)
    : undefined;

  const entries: JournalTransactionEntry[] = [];

  for (const inv of source.invoices) {
    if (inv.status === 'VOIDED') continue;
    if (!isWithinRange(inv.finalizedAtIso, fromMs, toMs, closedBeforeMs)) continue;

    const lines: JournalPostingLine[] = [];
    if (inv.grandTotalCents > 0n) {
      lines.push({
        account: coa.accountsReceivableAccount,
        postingType: 'DEBIT',
        amountCents: inv.grandTotalCents,
        memo: `Invoice INV-${inv.invoiceNumber} (RO #${inv.roNumber})`,
        entityName: inv.customerName,
      });
    }
    if (inv.discountCents > 0n) {
      lines.push({
        account: coa.discountsAccount,
        postingType: 'DEBIT',
        amountCents: inv.discountCents,
        memo: `Discounts INV-${inv.invoiceNumber}`,
        entityName: inv.customerName,
      });
    }

    const creditBuckets: Array<{ account: string; amount: bigint; memo: string }> = [
      { account: coa.partsSalesAccount, amount: inv.partsSubtotalCents, memo: 'Parts Sales' },
      { account: coa.laborSalesAccount, amount: inv.laborSubtotalCents, memo: 'Labor Sales' },
      { account: coa.subletSalesAccount, amount: inv.subletSubtotalCents, memo: 'Sublet Sales' },
      { account: coa.feesAccount, amount: inv.feesSubtotalCents, memo: 'Shop Supplies & Fees' },
      { account: coa.coreLiabilityAccount, amount: inv.coresSubtotalCents, memo: 'Core Deposits' },
      { account: coa.salesTaxPayableAccount, amount: inv.taxCents, memo: 'Sales Tax Payable' },
    ];

    for (const bucket of creditBuckets) {
      if (bucket.amount > 0n) {
        lines.push({
          account: bucket.account,
          postingType: 'CREDIT',
          amountCents: bucket.amount,
          memo: `${bucket.memo} INV-${inv.invoiceNumber}`,
          entityName: inv.customerName,
        });
      }
    }

    if (lines.length > 0) {
      addBalancedEntry(entries, {
        transactionId: inv.id,
        transactionType: 'INVOICE',
        docNum: `INV-${inv.invoiceNumber}`,
        txnDateIso: inv.finalizedAtIso,
        lines,
      });
    }
  }

  for (const pay of source.payments) {
    if (pay.status !== 'SETTLED') continue;
    if (!isWithinRange(pay.settledAtIso, fromMs, toMs, closedBeforeMs)) continue;

    const grossCollected = pay.amountCents + pay.tipCents;
    if (grossCollected === 0n) continue;

    const lines: JournalPostingLine[] = [
      {
        account: `${coa.clearingAccount} (${pay.provider}/${pay.tenderType})`,
        postingType: 'DEBIT',
        amountCents: grossCollected,
        memo: `Payment clearing ${pay.provider}/${pay.tenderType}`,
        entityName: pay.customerName,
      },
    ];

    if (pay.amountCents > 0n) {
      lines.push({
        account: coa.accountsReceivableAccount,
        postingType: 'CREDIT',
        amountCents: pay.amountCents,
        memo: pay.invoiceNumber ? `Apply to INV-${pay.invoiceNumber}` : 'Customer Prepayment',
        entityName: pay.customerName,
      });
    }
    if (pay.tipCents > 0n) {
      lines.push({
        account: coa.feesAccount,
        postingType: 'CREDIT',
        amountCents: pay.tipCents,
        memo: 'Customer Tip Collected',
        entityName: pay.customerName,
      });
    }

    addBalancedEntry(entries, {
      transactionId: pay.id,
      transactionType: 'PAYMENT',
      docNum: pay.invoiceNumber ? `PMT-INV-${pay.invoiceNumber}` : `PMT-${pay.id.slice(0, 8)}`,
      txnDateIso: pay.settledAtIso,
      lines,
    });
  }

  for (const ref of source.refunds) {
    if (ref.status !== 'SETTLED') continue;
    if (!isWithinRange(ref.refundedAtIso, fromMs, toMs, closedBeforeMs)) continue;
    if (ref.amountCents === 0n) continue;

    addBalancedEntry(entries, {
      transactionId: ref.id,
      transactionType: 'REFUND',
      docNum: ref.invoiceNumber ? `RFD-INV-${ref.invoiceNumber}` : `RFD-${ref.id.slice(0, 8)}`,
      txnDateIso: ref.refundedAtIso,
      lines: [
        {
          account: coa.accountsReceivableAccount,
          postingType: 'DEBIT',
          amountCents: ref.amountCents,
          memo: `Refund reversal (${ref.provider})`,
          entityName: ref.customerName,
        },
        {
          account: `${coa.clearingAccount} (${ref.provider})`,
          postingType: 'CREDIT',
          amountCents: ref.amountCents,
          memo: `Refund payout (${ref.provider})`,
          entityName: ref.customerName,
        },
      ],
    });
  }

  for (const cm of source.creditMemos) {
    if (!isWithinRange(cm.createdAtIso, fromMs, toMs, closedBeforeMs)) continue;
    if (cm.totalCents === 0n) continue;

    const lines: JournalPostingLine[] = [];
    if (cm.subtotalCents > 0n) {
      lines.push({
        account: coa.coreLiabilityAccount,
        postingType: 'DEBIT',
        amountCents: cm.subtotalCents,
        memo: `Credit Memo CM-${cm.creditMemoNumber}: ${cm.reason}`,
        entityName: cm.customerName,
      });
    }
    if (cm.taxCents > 0n) {
      lines.push({
        account: coa.salesTaxPayableAccount,
        postingType: 'DEBIT',
        amountCents: cm.taxCents,
        memo: `Sales Tax Reversal CM-${cm.creditMemoNumber}`,
        entityName: cm.customerName,
      });
    }
    lines.push({
      account: coa.accountsReceivableAccount,
      postingType: 'CREDIT',
      amountCents: cm.totalCents,
      memo: cm.invoiceNumber ? `Credit against INV-${cm.invoiceNumber}` : `Credit Memo CM-${cm.creditMemoNumber}`,
      entityName: cm.customerName,
    });

    addBalancedEntry(entries, {
      transactionId: cm.id,
      transactionType: 'CREDIT_MEMO',
      docNum: `CM-${cm.creditMemoNumber}`,
      txnDateIso: cm.createdAtIso,
      lines,
    });
  }

  let totalDebitsCents = 0n;
  let totalCreditsCents = 0n;
  for (const entry of entries) {
    totalDebitsCents += entry.totalDebitsCents;
    totalCreditsCents += entry.totalCreditsCents;
  }

  if (totalDebitsCents !== totalCreditsCents) {
    throw new FinanceMathError(
      `Batch totals unbalanced: debits=${totalDebitsCents} != credits=${totalCreditsCents}`,
    );
  }

  return {
    shopId: source.shopId,
    fromIso: source.fromIso,
    toIso: source.toIso,
    entries,
    totalDebitsCents,
    totalCreditsCents,
    invoiceCount: entries.filter((e) => e.transactionType === 'INVOICE').length,
    paymentCount: entries.filter((e) => e.transactionType === 'PAYMENT').length,
    refundCount: entries.filter((e) => e.transactionType === 'REFUND').length,
    creditMemoCount: entries.filter((e) => e.transactionType === 'CREDIT_MEMO').length,
    csvArtifact: buildCsvArtifact(entries),
    iifArtifact: buildIifArtifact(entries),
    qboBatchArtifact: buildStructuredBatchArtifact(
      'qbo',
      source.shopId,
      source.fromIso,
      source.toIso,
      entries,
      totalDebitsCents,
      totalCreditsCents,
    ),
    xeroBatchArtifact: buildStructuredBatchArtifact(
      'xero',
      source.shopId,
      source.fromIso,
      source.toIso,
      entries,
      totalDebitsCents,
      totalCreditsCents,
    ),
  };
}

function toBigIntCents(val: string | number | bigint | null | undefined): bigint {
  if (val === null || val === undefined) return 0n;
  return typeof val === 'bigint' ? val : BigInt(String(val));
}

function formatCustomerDisplay(row: {
  company_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
}): string {
  return (
    row.company_name?.trim() ||
    `${row.first_name ?? ''} ${row.last_name ?? ''}`.trim() ||
    'Customer'
  );
}

/**
 * Loads shop accounting records strictly inside `withTenantTx` and constructs the balanced batch.
 */
export async function runDailyAccountingBatchJob(input: {
  pool: Pool;
  shopId: string;
  actorId: string;
  fromIso: string;
  toIso: string;
  closedBeforeIso?: string;
  coa?: ChartOfAccountsMapping;
  withTenantTxFn?: <T>(
    pool: Pool,
    shopId: string,
    actorId: string,
    fn: (client: PoolClient, db: OpenMechanicDb) => Promise<T>,
  ) => Promise<T>;
}): Promise<DailyClearingAccountingBatch> {
  const runTenant = input.withTenantTxFn ?? withTenantTx;

  const source = await runTenant(input.pool, input.shopId, input.actorId, async (client) => {
    const invRes = await client.query<{
      id: string;
      invoice_number: number;
      ro_number: number;
      company_name: string | null;
      first_name: string | null;
      last_name: string | null;
      finalized_at: string | Date;
      status: 'OPEN' | 'PARTIALLY_PAID' | 'PAID' | 'VOIDED';
      parts_subtotal_cents: string | number;
      labor_subtotal_cents: string | number;
      sublet_subtotal_cents: string | number;
      fees_subtotal_cents: string | number;
      cores_subtotal_cents: string | number;
      discount_cents: string | number;
      tax_cents: string | number;
      grand_total_cents: string | number;
    }>(
      `SELECT i.id, i.invoice_number, ro.ro_number, c.company_name, c.first_name, c.last_name,
              i.finalized_at, i.status, i.parts_subtotal_cents, i.labor_subtotal_cents,
              i.sublet_subtotal_cents, i.fees_subtotal_cents, i.cores_subtotal_cents,
              i.discount_cents, i.tax_cents, i.grand_total_cents
       FROM invoices i
       JOIN repair_orders ro ON ro.id = i.ro_id
       JOIN customers c ON c.id = ro.customer_id
       WHERE i.status <> 'VOIDED' AND i.finalized_at >= $1 AND i.finalized_at <= $2
       ORDER BY i.invoice_number ASC`,
      [input.fromIso, input.toIso],
    );

    const payRes = await client.query<{
      id: string;
      invoice_number: number | null;
      company_name: string | null;
      first_name: string | null;
      last_name: string | null;
      provider: string;
      tender_type: string;
      amount_cents: string | number;
      tip_cents: string | number;
      settled_at: string | Date | null;
      status: 'PENDING' | 'SETTLED' | 'FAILED';
    }>(
      `SELECT p.id, i.invoice_number, c.company_name, c.first_name, c.last_name,
              p.provider, p.tender_type, p.amount_cents, p.tip_cents, p.settled_at, p.status
       FROM payments p
       LEFT JOIN invoices i ON i.id = p.invoice_id
       JOIN customers c ON c.id = p.customer_id
       WHERE p.status = 'SETTLED' AND p.settled_at >= $1 AND p.settled_at <= $2
       ORDER BY p.settled_at ASC`,
      [input.fromIso, input.toIso],
    );

    const refRes = await client.query<{
      id: string;
      invoice_number: number | null;
      company_name: string | null;
      first_name: string | null;
      last_name: string | null;
      provider: string;
      amount_cents: string | number;
      refunded_at: string | Date | null;
      status: 'PENDING' | 'SETTLED' | 'FAILED';
    }>(
      `SELECT r.id, i.invoice_number, c.company_name, c.first_name, c.last_name,
              p.provider, r.amount_cents, r.refunded_at, r.status
       FROM refunds r
       JOIN payments p ON p.id = r.payment_id
       LEFT JOIN invoices i ON i.id = r.invoice_id
       JOIN customers c ON c.id = p.customer_id
       WHERE r.status = 'SETTLED' AND r.refunded_at >= $1 AND r.refunded_at <= $2
       ORDER BY r.refunded_at ASC`,
      [input.fromIso, input.toIso],
    );

    const cmRes = await client.query<{
      id: string;
      credit_memo_number: number;
      invoice_number: number | null;
      company_name: string | null;
      first_name: string | null;
      last_name: string | null;
      reason: string;
      subtotal_cents: string | number;
      tax_cents: string | number;
      total_cents: string | number;
      created_at: string | Date;
    }>(
      `SELECT cm.id, cm.credit_memo_number, i.invoice_number, c.company_name, c.first_name, c.last_name,
              cm.reason, cm.subtotal_cents, cm.tax_cents, cm.total_cents, cm.created_at
       FROM credit_memos cm
       JOIN invoices i ON i.id = cm.invoice_id
       JOIN repair_orders ro ON ro.id = i.ro_id
       JOIN customers c ON c.id = ro.customer_id
       WHERE cm.created_at >= $1 AND cm.created_at <= $2
       ORDER BY cm.credit_memo_number ASC`,
      [input.fromIso, input.toIso],
    );

    return {
      shopId: input.shopId,
      fromIso: input.fromIso,
      toIso: input.toIso,
      closedBeforeIso: input.closedBeforeIso,
      invoices: invRes.rows.map((r) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        roNumber: r.ro_number,
        customerName: formatCustomerDisplay(r),
        finalizedAtIso: new Date(r.finalized_at).toISOString(),
        status: r.status,
        partsSubtotalCents: toBigIntCents(r.parts_subtotal_cents),
        laborSubtotalCents: toBigIntCents(r.labor_subtotal_cents),
        subletSubtotalCents: toBigIntCents(r.sublet_subtotal_cents),
        feesSubtotalCents: toBigIntCents(r.fees_subtotal_cents),
        coresSubtotalCents: toBigIntCents(r.cores_subtotal_cents),
        discountCents: toBigIntCents(r.discount_cents),
        taxCents: toBigIntCents(r.tax_cents),
        grandTotalCents: toBigIntCents(r.grand_total_cents),
      })),
      payments: payRes.rows.map((r) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        customerName: formatCustomerDisplay(r),
        provider: r.provider,
        tenderType: r.tender_type,
        amountCents: toBigIntCents(r.amount_cents),
        tipCents: toBigIntCents(r.tip_cents),
        settledAtIso: new Date(r.settled_at ?? input.fromIso).toISOString(),
        status: r.status,
      })),
      refunds: refRes.rows.map((r) => ({
        id: r.id,
        invoiceNumber: r.invoice_number,
        customerName: formatCustomerDisplay(r),
        provider: r.provider,
        amountCents: toBigIntCents(r.amount_cents),
        refundedAtIso: new Date(r.refunded_at ?? input.fromIso).toISOString(),
        status: r.status,
      })),
      creditMemos: cmRes.rows.map((r) => ({
        id: r.id,
        creditMemoNumber: r.credit_memo_number,
        invoiceNumber: r.invoice_number,
        customerName: formatCustomerDisplay(r),
        reason: r.reason,
        subtotalCents: toBigIntCents(r.subtotal_cents),
        taxCents: toBigIntCents(r.tax_cents),
        totalCents: toBigIntCents(r.total_cents),
        createdAtIso: new Date(r.created_at).toISOString(),
      })),
    };
  });

  return buildDailyClearingAccountingBatch(source, input.coa);
}
