'use client';

import React, { useEffect, useState } from 'react';
import { BookOpenCheck, CheckCircle2, FileDown } from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle } from '@/components/ui';
import {
  payrollApi,
  type PayrollPeriod,
  type QbdPayrollJournalResponse,
} from '@/lib/api-client';
import { formatCentsBigInt } from '@/lib/payroll-format';

export interface QbdPayrollJournalCardProps {
  period: PayrollPeriod;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
}

export function QbdPayrollJournalCard({
  period,
  onError,
  onNotice,
}: QbdPayrollJournalCardProps) {
  const [journal, setJournal] = useState<QbdPayrollJournalResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    payrollApi
      .getQbdJournal(period.id)
      .then((res) => {
        if (!cancelled) setJournal(res);
      })
      .catch(() => {
        if (!cancelled) setJournal(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [period.id, period.total_gross_cents, period.status]);

  async function handleDownloadIif() {
    setDownloading(true);
    try {
      const url = payrollApi.getQbdJournalIifUrl(period.id);
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        onError(text || `Failed to download QBD journal .iif (${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `payroll-journal-${period.period_start}-to-${period.period_end}.iif`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
      onNotice('Downloaded QuickBooks Desktop Payroll Journal (.iif).');
    } catch {
      onError('Unable to download QuickBooks Desktop Payroll Journal.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <Card
      density="compact"
      padding="md"
      data-testid="z71-qbd-payroll-journal"
      className="flex flex-col gap-3 min-w-0 w-full max-w-full"
    >
      <CardHeader className="mb-0 flex-wrap">
        <div className="flex flex-wrap items-center gap-2">
          <BookOpenCheck
            className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
            aria-hidden="true"
          />
          <CardTitle>QuickBooks Desktop Payroll Journal Entry</CardTitle>
          {journal && (
            <>
              <Badge variant="pass" size="sm">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                <span>Balanced (Debits = Credits)</span>
              </Badge>
              <Badge variant="outline" size="sm">
                Payday: {journal.payday_date}
              </Badge>
            </>
          )}
        </div>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          loading={downloading}
          onClick={() => void handleDownloadIif()}
          leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
          data-testid="payroll-export-qbd-journal-iif-btn"
        >
          Download QBD Journal (.iif)
        </Button>
      </CardHeader>

      {loading && !journal ? (
        <div className="py-4 text-xs text-[var(--text-muted)]">
          Calculating QuickBooks Desktop journal splits...
        </div>
      ) : !journal ? (
        <div className="py-4 text-xs text-[var(--text-muted)]">
          Generate or select a payroll period to preview the QuickBooks Desktop journal entry.
        </div>
      ) : (
        <div className="relative w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2 px-3">QBD Account</th>
                <th className="py-2 px-3">Memo</th>
                <th className="py-2 px-3 text-right">Debit</th>
                <th className="py-2 px-3 text-right">Credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {journal.lines.map((line, idx) => (
                <tr key={`${line.account_name}-${idx}`}>
                  <td className="py-1.5 px-3 font-bold text-[var(--text-primary)]">
                    {line.account_name}
                  </td>
                  <td className="py-1.5 px-3 text-[var(--text-secondary)]">{line.memo}</td>
                  <td className="py-1.5 px-3 text-right font-semibold">
                    {line.debit_cents > 0 ? formatCentsBigInt(line.debit_cents) : '—'}
                  </td>
                  <td className="py-1.5 px-3 text-right font-semibold">
                    {line.credit_cents > 0 ? formatCentsBigInt(line.credit_cents) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] font-extrabold">
                <td colSpan={2} className="py-2 px-3">
                  Journal Totals
                </td>
                <td className="py-2 px-3 text-right">
                  {formatCentsBigInt(journal.total_debits_cents)}
                </td>
                <td className="py-2 px-3 text-right">
                  {formatCentsBigInt(journal.total_credits_cents)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Card>
  );
}
