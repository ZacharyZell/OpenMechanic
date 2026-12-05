'use client';

import React from 'react';
import type {
  CloseoutRoEntryDto,
  DailyCloseoutBatchDto,
  ShopCloseoutSettings,
} from '@/lib/api-client';
import { formatCentsBigInt } from '@/lib/payroll-format';

export interface MakeDepositsPrintSheetProps {
  shopName: string;
  batch: DailyCloseoutBatchDto;
  settings: ShopCloseoutSettings;
  ros: CloseoutRoEntryDto[];
  showOnScreen: boolean;
}

interface DepositSheetLine {
  key: string;
  receivedFrom: string;
  fromAccount: string;
  memo: string;
  methodRef: string;
  amountCents: number;
}

function buildGroupRows(
  ros: CloseoutRoEntryDto[],
  settings: ShopCloseoutSettings,
  mode: 'CARD' | 'CHECK_CASH',
): DepositSheetLine[] {
  const rows: DepositSheetLine[] = [];
  for (const ro of ros) {
    const matching = ro.payments.filter((p) => {
      const t = p.tender_type.toUpperCase();
      if (mode === 'CARD') {
        return t === 'CARD' || t === 'EXTERNAL_TERMINAL';
      }
      return t === 'CHECK' || t === 'CASH';
    });
    if (matching.length === 0) continue;

    const splitSummaryParts: string[] = [];
    if (ro.parts_cents > 0) {
      splitSummaryParts.push(`Parts ${formatCentsBigInt(ro.parts_cents)}`);
    }
    if (ro.labor_cents > 0) {
      splitSummaryParts.push(`Labor ${formatCentsBigInt(ro.labor_cents)}`);
    }
    if (ro.sublet_cents > 0) {
      splitSummaryParts.push(`Sublet ${formatCentsBigInt(ro.sublet_cents)}`);
    }
    if (ro.shop_supplies_cents > 0) {
      splitSummaryParts.push(`Supp ${formatCentsBigInt(ro.shop_supplies_cents)}`);
    }
    if (ro.hazmat_cents > 0) {
      splitSummaryParts.push(`Haz ${formatCentsBigInt(ro.hazmat_cents)}`);
    }
    if (ro.tax_cents > 0) {
      splitSummaryParts.push(`Tax ${formatCentsBigInt(ro.tax_cents)}`);
    }
    if (ro.parts_cogs_cents > 0) {
      splitSummaryParts.push(`COGS ${formatCentsBigInt(ro.parts_cogs_cents)}`);
    }

    for (const p of matching) {
      const t = p.tender_type.toUpperCase();
      const methodRef =
        t === 'CHECK'
          ? p.auth_code
            ? `Check #${p.auth_code}`
            : 'Check'
          : t === 'CASH'
            ? 'Cash'
            : p.card_last4
              ? `Card ••••${p.card_last4}`
              : 'Credit Card';

      rows.push({
        key: `${ro.ro_id}-${p.payment_id}`,
        receivedFrom: `${ro.customer_name} (RO #${ro.ro_number} / Inv #${ro.invoice_number})`,
        fromAccount:
          mode === 'CARD'
            ? settings.cc_clearing_account
            : settings.undeposited_funds_account,
        memo: splitSummaryParts.join(' · ') || `RO #${ro.ro_number} Settlement`,
        methodRef,
        amountCents: p.amount_cents,
      });
    }
  }
  return rows;
}

export function MakeDepositsPrintSheet({
  shopName,
  batch,
  settings,
  ros,
  showOnScreen,
}: MakeDepositsPrintSheetProps) {
  const cardRows = buildGroupRows(ros, settings, 'CARD');
  const checkCashRows = buildGroupRows(ros, settings, 'CHECK_CASH');
  const onAccountRos = ros.filter((r) => r.on_account_ar_cents > 0);
  const flaggedRos = ros.filter((r) => r.audit_status === 'FLAGGED_FOR_OWNER');

  return (
    <section
      data-testid="z71-make-deposits-sheet"
      aria-label="QuickBooks Desktop Make Deposits Printable Entry Sheet"
      className={[
        showOnScreen ? 'block' : 'hidden print:block',
        'rounded-xl border-2 border-slate-400 bg-white text-slate-950 p-4 sm:p-5 print:border-0 print:p-0',
      ].join(' ')}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-slate-300 pb-3 mb-3">
        <div>
          <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
            QuickBooks Desktop · Banking → Make Deposits Worksheet
          </div>
          <h2 className="text-lg font-extrabold text-slate-950">
            {shopName} — Daily Closeout {batch.batch_date}
          </h2>
          <div className="text-xs text-slate-700 mt-0.5">
            Deposit To: <strong>{settings.bank_account_name}</strong> · Status:{' '}
            <strong>{batch.status}</strong>
          </div>
        </div>
        <div className="text-right tabular-nums">
          <div className="text-xs uppercase font-bold text-slate-600">
            Total Bank Deposit
          </div>
          <div className="text-xl font-extrabold text-slate-950">
            {formatCentsBigInt(batch.bank_deposit_total_cents)}
          </div>
          <div className="text-xs text-slate-700">
            CC Batch {formatCentsBigInt(batch.cc_batch_cents)} + Checks{' '}
            {formatCentsBigInt(batch.checks_total_cents)} + Cash{' '}
            {formatCentsBigInt(batch.cash_total_cents)}
          </div>
        </div>
      </div>

      {/* Group 1: Credit Card Batch */}
      <div className="mb-4">
        <div className="flex items-center justify-between bg-slate-100 border border-slate-300 px-3 py-1.5 rounded-t-md">
          <span className="text-xs font-extrabold uppercase tracking-wide text-slate-800">
            Deposit 1: Credit Card Batch ({settings.cc_clearing_account})
          </span>
          <span className="text-xs font-extrabold tabular-nums text-slate-950">
            Batch Total: {formatCentsBigInt(batch.cc_batch_cents)}
          </span>
        </div>
        <div className="overflow-x-auto border-x border-b border-slate-300 rounded-b-md">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="border-b border-slate-300 bg-slate-50 text-slate-700">
                <th className="py-1.5 px-2.5">Received From / RO #</th>
                <th className="py-1.5 px-2.5">From Account</th>
                <th className="py-1.5 px-2.5">Memo</th>
                <th className="py-1.5 px-2.5">Chk No. / Method</th>
                <th className="py-1.5 px-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {cardRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-3 px-2.5 text-center text-slate-500">
                    No credit card settlements on {batch.batch_date}.
                  </td>
                </tr>
              ) : (
                cardRows.map((row) => (
                  <tr key={row.key}>
                    <td className="py-1.5 px-2.5 font-semibold">{row.receivedFrom}</td>
                    <td className="py-1.5 px-2.5">{row.fromAccount}</td>
                    <td className="py-1.5 px-2.5 text-slate-700">{row.memo}</td>
                    <td className="py-1.5 px-2.5">{row.methodRef}</td>
                    <td className="py-1.5 px-2.5 text-right font-bold">
                      {formatCentsBigInt(row.amountCents)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Group 2: Checks & Cash */}
      <div className="mb-4">
        <div className="flex items-center justify-between bg-slate-100 border border-slate-300 px-3 py-1.5 rounded-t-md">
          <span className="text-xs font-extrabold uppercase tracking-wide text-slate-800">
            Deposit 2: Checks &amp; Cash ({settings.undeposited_funds_account})
          </span>
          <span className="text-xs font-extrabold tabular-nums text-slate-950">
            Subtotal: {formatCentsBigInt(batch.checks_total_cents + batch.cash_total_cents)}
          </span>
        </div>
        <div className="overflow-x-auto border-x border-b border-slate-300 rounded-b-md">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="border-b border-slate-300 bg-slate-50 text-slate-700">
                <th className="py-1.5 px-2.5">Received From / RO #</th>
                <th className="py-1.5 px-2.5">From Account</th>
                <th className="py-1.5 px-2.5">Memo</th>
                <th className="py-1.5 px-2.5">Chk No. / Method</th>
                <th className="py-1.5 px-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {checkCashRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-3 px-2.5 text-center text-slate-500">
                    No check or cash receipts on {batch.batch_date}.
                  </td>
                </tr>
              ) : (
                checkCashRows.map((row) => (
                  <tr key={row.key}>
                    <td className="py-1.5 px-2.5 font-semibold">{row.receivedFrom}</td>
                    <td className="py-1.5 px-2.5">{row.fromAccount}</td>
                    <td className="py-1.5 px-2.5 text-slate-700">{row.memo}</td>
                    <td className="py-1.5 px-2.5">{row.methodRef}</td>
                    <td className="py-1.5 px-2.5 text-right font-bold">
                      {formatCentsBigInt(row.amountCents)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Excluded On-Account A/R & Daily COGS Reference Footer */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-300 text-xs">
        <div className="rounded border border-slate-300 bg-slate-50 p-2.5">
          <div className="font-bold text-slate-900">
            Excluded On-Account / Fleet A/R ({formatCentsBigInt(batch.on_account_ar_cents)})
          </div>
          {onAccountRos.length === 0 ? (
            <div className="text-slate-600 mt-0.5">None today.</div>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5 text-slate-700">
              {onAccountRos.map((r) => (
                <li key={r.ro_id}>
                  RO #{r.ro_number} · {r.customer_name}
                  {r.resale_cert_no ? ` (Resale #${r.resale_cert_no})` : ''}:{' '}
                  <strong>{formatCentsBigInt(r.on_account_ar_cents)}</strong>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded border border-slate-300 bg-slate-50 p-2.5 tabular-nums">
          <div className="font-bold text-slate-900">
            GL Reference &amp; Owner Flags
          </div>
          <div className="mt-0.5 text-slate-700">
            Parts COGS Reference (Daily):{' '}
            <strong>{formatCentsBigInt(batch.total_cogs_cents)}</strong> · Sales Tax
            Payable: <strong>{formatCentsBigInt(batch.total_tax_cents)}</strong>
          </div>
          {flaggedRos.length > 0 && (
            <div className="mt-1 text-rose-800 font-semibold">
              Flagged for Owner ({flaggedRos.length}):{' '}
              {flaggedRos
                .map((r) => `RO #${r.ro_number} (${r.owner_flag_note ?? 'Review'})`)
                .join(' · ')}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
