'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  CreditCard,
  Eye,
  FileDown,
  FileSpreadsheet,
  Flag,
  Landmark,
  Lock,
  Printer,
  RefreshCw,
  Settings,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react';
import { Badge, Button, Card, Input } from '@/components/ui';
import { BackOfficeNavStrip } from '@/components/counter/BackOfficeNavStrip';
import { useCounterShell } from '@/components/counter/CounterShell';
import {
  CloseDayModal,
  FlagOwnerModal,
  QbdAccountSettingsModal,
  ResolveFlagModal,
} from '@/components/counter/closeout/CloseoutModals';
import { MakeDepositsPrintSheet } from '@/components/counter/closeout/MakeDepositsPrintSheet';
import {
  ApiError,
  closeoutApi,
  type CloseoutRoEntryDto,
  type DailyCloseoutResponse,
  type UpdateShopCloseoutSettingsBody,
} from '@/lib/api-client';
import {
  AUDIT_STATUS_LABELS,
  CLOSEOUT_BATCH_STATUS_LABELS,
  ROLE_DISPLAY_LABELS,
  TENDER_TYPE_LABELS,
  formatEnumDisplayLabel,
  formatShopTimezoneLabel,
} from '@/lib/display-labels';
import { formatCentsBigInt } from '@/lib/payroll-format';

function shiftIsoDateDays(ymd: string, deltaDays: number): string {
  const parsed = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return ymd;
  parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
  return parsed.toISOString().slice(0, 10);
}

async function downloadAuthenticatedFile(url: string, filename: string): Promise<void> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Download failed (${res.status}).`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objUrl);
}

export default function CounterCloseoutPage() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;
  const canAccessCloseout =
    roleCode === 'OWNER' || roleCode === 'MANAGER' || roleCode === 'BOOKKEEPER';
  const canResolveFlag = roleCode === 'OWNER' || roleCode === 'MANAGER';

  const [selectedDate, setSelectedDate] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [data, setData] = useState<DailyCloseoutResponse | null>(null);

  // Modals & Sheet Preview
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [flaggingRo, setFlaggingRo] = useState<CloseoutRoEntryDto | null>(null);
  const [resolvingRo, setResolvingRo] = useState<CloseoutRoEntryDto | null>(null);
  const [closeDayOpen, setCloseDayOpen] = useState(false);
  const [previewSheet, setPreviewSheet] = useState(false);
  const [inspectingRo, setInspectingRo] = useState<CloseoutRoEntryDto | null>(null);

  const loadCloseout = useCallback(
    async (targetDate?: string) => {
      if (!canAccessCloseout) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const effectiveDate = targetDate ?? (selectedDate || undefined);
        const anchorForRange = effectiveDate ?? new Date().toISOString().slice(0, 10);
        const res = await closeoutApi.getDay({
          date: effectiveDate,
          from: shiftIsoDateDays(anchorForRange, -13),
          to: anchorForRange,
        });
        setData(res);
        if (!selectedDate && res.batch.batch_date) {
          setSelectedDate(res.batch.batch_date);
        }
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load daily closeout worksheet.',
        );
      } finally {
        setLoading(false);
      }
    },
    [canAccessCloseout, selectedDate],
  );

  useEffect(() => {
    if (!authChecked || !canAccessCloseout) return;
    void loadCloseout(selectedDate || undefined);
  }, [authChecked, canAccessCloseout, loadCloseout, selectedDate]);

  async function handleVerifyRo(ro: CloseoutRoEntryDto) {
    if (!data) return;
    setBusyKey(`audit:${ro.ro_id}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await closeoutApi.auditRo(ro.ro_id, {
        batch_date: data.batch.batch_date,
        audit_status: 'AUDITED',
        resolve_flag: false,
      });
      await loadCloseout(data.batch.batch_date);
      setNoticeMsg(`RO #${ro.ro_number} marked Audited OK.`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to mark RO audited.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleFlagRo(roId: string, note: string) {
    if (!data) return;
    await closeoutApi.auditRo(roId, {
      batch_date: data.batch.batch_date,
      audit_status: 'FLAGGED_FOR_OWNER',
      owner_flag_note: note,
      resolve_flag: false,
    });
    await loadCloseout(data.batch.batch_date);
    setNoticeMsg('RO flagged for owner review.');
  }

  async function handleResolveFlag(roId: string, resolutionNote: string) {
    if (!data) return;
    await closeoutApi.auditRo(roId, {
      batch_date: data.batch.batch_date,
      resolve_flag: true,
      owner_resolution_note: resolutionNote || null,
    });
    await loadCloseout(data.batch.batch_date);
    setNoticeMsg('Owner flag marked resolved.');
  }

  async function handleCloseDay(notes: string, acknowledgeFlags: boolean) {
    if (!data) return;
    await closeoutApi.closeDay(data.batch.batch_date, {
      bookkeeper_notes: notes || null,
      acknowledge_flags: acknowledgeFlags,
    });
    await loadCloseout(data.batch.batch_date);
    setNoticeMsg(`Daily closeout ${data.batch.batch_date} closed cleanly.`);
  }

  async function handleSaveSettings(body: UpdateShopCloseoutSettingsBody) {
    await closeoutApi.updateSettings(body);
    await loadCloseout(data?.batch.batch_date || selectedDate || undefined);
    setNoticeMsg('QuickBooks Desktop account mappings saved.');
  }

  async function handleDownload(kind: 'iif' | 'csv') {
    if (!data) return;
    const d = data.batch.batch_date;
    setBusyKey(`export:${kind}`);
    setErrorMsg(null);
    try {
      const url =
        kind === 'iif'
          ? closeoutApi.getDepositIifUrl(d)
          : closeoutApi.getDepositCsvUrl(d);
      const ext = kind === 'iif' ? 'iif' : 'csv';
      await downloadAuthenticatedFile(url, `openmechanic-deposit-${d}.${ext}`);
      setNoticeMsg(
        kind === 'iif'
          ? `Downloaded QuickBooks Desktop Deposit .iif for ${d}.`
          : `Downloaded Deposit Batch CSV for ${d}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setBusyKey(null);
    }
  }

  if (!authChecked) {
    return (
      <div
        data-testid="z71-closeout-page"
        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-muted)]"
      >
        Checking daily closeout permissions...
      </div>
    );
  }

  if (authChecked && !canAccessCloseout) {
    const roleDisplay = roleCode
      ? formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, roleCode)
      : 'Signed Out';
    return (
      <div
        data-testid="z71-closeout-forbidden"
        className="rounded-xl border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-start gap-2.5">
          <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-xs sm:text-sm">
            <div className="font-bold">
              Daily Closeout &amp; Bank Deposits Require Bookkeeper, Manager, or Owner Access
            </div>
            <p className="mt-1">
              Your current role (<strong>{roleDisplay}</strong>) cannot audit daily bank deposit batches or export QuickBooks Desktop deposit files.
            </p>
          </div>
        </div>
        <Link
          href="/counter"
          className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold text-xs inline-flex items-center shrink-0"
        >
          Return to Dispatch Board
        </Link>
      </div>
    );
  }

  const batch = data?.batch ?? null;
  const ros = data?.ros ?? [];
  const catchupDays = (data?.catchup_days ?? []).filter((c) => c.status !== 'CLOSED');

  const batchStatusVariant =
    batch?.status === 'CLOSED'
      ? 'pass'
      : batch?.status === 'AUDITED'
        ? 'accent'
        : 'monitor';

  return (
    <div
      data-testid="z71-closeout-page"
      className="flex flex-col gap-4 min-w-0 w-full max-w-full overflow-x-clip"
    >
      <BackOfficeNavStrip activeItem="closeout" />

      {/* Top Header & Actions Bar */}
      <section className="no-print rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col gap-3 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Landmark className="h-5 w-5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Daily Closeout &amp; Bank Deposit Audit
              </h1>
              {batch && (
                <Badge variant={batchStatusVariant} solid={batch.status === 'CLOSED'} size="sm" data-testid="closeout-batch-status">
                  {formatEnumDisplayLabel(CLOSEOUT_BATCH_STATUS_LABELS, batch.status)}
                </Badge>
              )}
              {data?.timezone && (
                <Badge variant="outline" size="sm">
                  {formatShopTimezoneLabel(data.timezone)}
                </Badge>
              )}
            </div>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Match daily settled Credit Card batches, Checks, and Cash against finalized invoices, review income categories, flag issues for the owner, and export QuickBooks Desktop deposits.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[160px]">
              <Input
                type="date"
                label="Closeout Date"
                value={selectedDate || batch?.batch_date || ''}
                onChange={(e) => setSelectedDate(e.target.value)}
                data-testid="closeout-date-input"
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setSettingsOpen(true)}
              leftIcon={<Settings className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="closeout-settings-btn"
            >
              QuickBooks Account Mapping
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="compact"
              loading={loading}
              onClick={() => void loadCloseout(selectedDate || batch?.batch_date)}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="closeout-refresh-btn"
            >
              Refresh
            </Button>
          </div>
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="compact"
              disabled={!batch}
              loading={busyKey === 'export:iif'}
              onClick={() => void handleDownload('iif')}
              leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="closeout-download-iif-btn"
            >
              Export QuickBooks Desktop (.iif)
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={!batch}
              loading={busyKey === 'export:csv'}
              onClick={() => void handleDownload('csv')}
              leftIcon={<FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="closeout-download-csv-btn"
            >
              Download Batch CSV
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={!batch}
              onClick={() => setPreviewSheet((prev) => !prev)}
              leftIcon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="closeout-preview-sheet-btn"
            >
              {previewSheet ? 'Hide Deposit Sheet' : 'Preview Make Deposits Sheet'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={!batch}
              onClick={() => window.print()}
              leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="closeout-print-sheet-btn"
            >
              Print 1-Page Sheet
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/counter/reports?section=sales-tax"
              className="min-h-[34px] px-3 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center"
            >
              Monthly Sales Tax →
            </Link>
            {batch && batch.status !== 'CLOSED' && (
              <Button
                type="button"
                variant="pass"
                size="compact"
                onClick={() => setCloseDayOpen(true)}
                leftIcon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="closeout-close-day-btn"
              >
                Close Day
              </Button>
            )}
          </div>
        </div>

        {/* Multi-Day Unclosed Catch-Up Strip */}
        {catchupDays.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-subtle)] text-xs">
            <span className="font-bold text-[var(--text-secondary)]">
              Open Catch-Up Days:
            </span>
            {catchupDays.slice(0, 7).map((day) => {
              const isActive = day.batch_date === batch?.batch_date;
              return (
                <button
                  key={day.batch_date}
                  type="button"
                  onClick={() => setSelectedDate(day.batch_date)}
                  data-testid={`closeout-catchup-${day.batch_date}`}
                  className={[
                    'min-h-[30px] px-2.5 py-1 rounded-md border text-xs font-semibold cursor-pointer tabular-nums inline-flex items-center gap-1.5',
                    isActive
                      ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                      : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-strong)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  <span>{day.batch_date}</span>
                  <span>({day.ro_count})</span>
                  {(day.mismatch_count > 0 || day.flagged_count > 0) && (
                    <Badge variant="urgent" solid size="sm">
                      !
                    </Badge>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {errorMsg && (
        <div
          role="alert"
          data-testid="closeout-error-banner"
          className="no-print rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="underline text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          data-testid="closeout-notice-banner"
          className="no-print rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2"
        >
          <span>{noticeMsg}</span>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            className="underline text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {data && batch && (
        <>
          {/* Out-of-Balance Alert Banner */}
          {batch.mismatch_count > 0 && (
            <div
              data-testid="closeout-mismatch-alert"
              className="no-print rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 text-xs sm:text-sm font-semibold flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {batch.mismatch_count} repair order{batch.mismatch_count === 1 ? '' : 's'} ha
                {batch.mismatch_count === 1 ? 's' : 've'} a payment vs. invoice balance discrepancy on {batch.batch_date}. Review highlighted rows below and either collect the difference or Flag for Owner before closing.
              </span>
            </div>
          )}

          {/* 4 Bank Deposit Batch Summary Cards */}
          <section
            data-testid="z71-closeout-kpi-strip"
            aria-label="Daily Bank Deposit Batch Totals"
            className="no-print grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums"
          >
            <Card density="compact" padding="md">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase text-[var(--text-muted)]">
                <span>Credit Card Batch</span>
                <CreditCard className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              </div>
              <div
                data-testid="closeout-cc-batch-total"
                className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] mt-1"
              >
                {formatCentsBigInt(batch.cc_batch_cents)}
              </div>
              <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                Lump-sum merchant settlement
              </div>
            </Card>

            <Card density="compact" padding="md">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase text-[var(--text-muted)]">
                <span>Checks</span>
                <Banknote className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              </div>
              <div
                data-testid="closeout-checks-total"
                className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] mt-1"
              >
                {formatCentsBigInt(batch.checks_total_cents)}
              </div>
              <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                Bank check deposit bundle
              </div>
            </Card>

            <Card density="compact" padding="md">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase text-[var(--text-muted)]">
                <span>Cash</span>
                <Wallet className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              </div>
              <div
                data-testid="closeout-cash-total"
                className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] mt-1"
              >
                {formatCentsBigInt(batch.cash_total_cents)}
              </div>
              <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                Till cash deposit envelope
              </div>
            </Card>

            <Card density="compact" padding="md">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase text-[var(--text-muted)]">
                <span>On Account / Fleet A/R</span>
                <Badge variant="neutral" size="sm">
                  Excluded
                </Badge>
              </div>
              <div
                data-testid="closeout-on-account-total"
                className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] mt-1"
              >
                {formatCentsBigInt(batch.on_account_ar_cents)}
              </div>
              <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                Billed on terms (not in cash deposit)
              </div>
            </Card>
          </section>

          {/* Secondary Reference Strip */}
          <div className="no-print rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                Total Bank Deposit:{' '}
                <strong data-testid="closeout-bank-deposit-total" className="text-sm text-[var(--pass-fg)]">
                  {formatCentsBigInt(batch.bank_deposit_total_cents)}
                </strong>
              </span>
              <span>
                Total Invoiced: <strong>{formatCentsBigInt(batch.total_invoiced_cents)}</strong>
              </span>
              <span>
                Parts COGS Reference:{' '}
                <strong data-testid="closeout-cogs-ref">{formatCentsBigInt(batch.total_cogs_cents)}</strong>
              </span>
              <span>
                Sales Tax Collected: <strong>{formatCentsBigInt(batch.total_tax_cents)}</strong>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={batch.audited_ro_count === batch.ro_count ? 'pass' : 'monitor'} size="sm">
                Audited {batch.audited_ro_count}/{batch.ro_count}
              </Badge>
              {batch.flagged_ro_count > 0 && (
                <Badge variant="urgent" solid size="sm">
                  {batch.flagged_ro_count} Flagged for Owner
                </Badge>
              )}
            </div>
          </div>

          {/* 3-Step Daily Closeout Guide */}
          <div
            data-testid="z74-closeout-guide"
            className="no-print grid grid-cols-1 md:grid-cols-3 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs"
          >
            <div className="flex flex-col gap-0.5">
              <div className="font-bold text-[var(--text-primary)]">
                Step 1 · Match Totals
              </div>
              <p className="text-[var(--text-secondary)]">
                Compare Credit Card Batch, Checks, and Cash above against your card terminal and cash drawer.
              </p>
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="font-bold text-[var(--text-primary)]">
                Step 2 · Check Today&apos;s Orders
              </div>
              <p className="text-[var(--text-secondary)]">
                Click <strong>Inspect</strong> on any order to check parts, labor, and tenders, then tap <strong>Verify OK</strong> or <strong>Flag for Owner</strong>.
              </p>
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="font-bold text-[var(--text-primary)]">
                Step 3 · Export &amp; Close Day
              </div>
              <p className="text-[var(--text-secondary)]">
                Print the <strong>1-Page Deposit Sheet</strong>, export <strong>QuickBooks Desktop (.iif)</strong>, and click <strong>Close Day</strong>.
              </p>
            </div>
          </div>

          {/* Inline RO Inspector */}
          {inspectingRo && (
            <Card
              density="compact"
              padding="md"
              data-testid="z74-closeout-ro-inspector"
              className="no-print border-2 border-[var(--accent-primary)] flex flex-col gap-3 text-xs tabular-nums"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="accent" size="sm">
                    Order Inspector
                  </Badge>
                  <span className="text-sm font-extrabold text-[var(--text-primary)]">
                    RO #{inspectingRo.ro_number} · Inv #{inspectingRo.invoice_number}
                  </span>
                  <span className="text-[var(--text-secondary)] font-semibold">
                    {inspectingRo.customer_name}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Link
                    href={`/counter/ro/${inspectingRo.ro_id}`}
                    data-testid="closeout-inspector-open-ro-link"
                    className="min-h-[34px] px-3 py-1 rounded-md border border-[var(--accent-primary)] text-[var(--accent-primary)] font-bold inline-flex items-center hover:bg-[var(--bg-surface-alt)]"
                  >
                    Open Full Repair Order →
                  </Link>
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    onClick={() => setInspectingRo(null)}
                    leftIcon={<X className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="closeout-inspector-close-btn"
                  >
                    Close
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Invoice Total</div>
                  <div className="font-bold">{formatCentsBigInt(inspectingRo.grand_total_cents)}</div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Paid</div>
                  <div className="font-bold">{formatCentsBigInt(inspectingRo.paid_total_cents)}</div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Parts / Cost</div>
                  <div className="font-bold">
                    {formatCentsBigInt(inspectingRo.parts_cents)} / {formatCentsBigInt(inspectingRo.parts_cogs_cents)}
                  </div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Labor</div>
                  <div className="font-bold">{formatCentsBigInt(inspectingRo.labor_cents)}</div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Sublet</div>
                  <div className="font-bold">{formatCentsBigInt(inspectingRo.sublet_cents)}</div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Supplies / Hazmat</div>
                  <div className="font-bold">
                    {formatCentsBigInt(inspectingRo.shop_supplies_cents)} / {formatCentsBigInt(inspectingRo.hazmat_cents)}
                  </div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Sales Tax</div>
                  <div className="font-bold">{formatCentsBigInt(inspectingRo.tax_cents)}</div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-[var(--text-muted)]">Discounts</div>
                  <div className="font-bold">{formatCentsBigInt(inspectingRo.discount_cents)}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[var(--text-secondary)]">Tenders:</span>
                {inspectingRo.payments.length > 0 ? (
                  inspectingRo.payments.map((p) => (
                    <Badge key={p.payment_id} variant="neutral" size="sm">
                      {formatEnumDisplayLabel(TENDER_TYPE_LABELS, p.tender_type)} · {formatCentsBigInt(p.amount_cents)}
                    </Badge>
                  ))
                ) : (
                  <Badge variant="accent" size="sm">On Account / Fleet A/R</Badge>
                )}
              </div>
            </Card>
          )}

          {/* Mobile Daily RO Audit Cards (< 768px) */}
          <div
            data-testid="z74-mobile-closeout-cards"
            className="no-print flex flex-col gap-2.5 md:hidden"
          >
            {ros.length === 0 ? (
              <Card density="compact" padding="md" className="text-center text-xs text-[var(--text-muted)]">
                No finalized invoices or settled payments recorded on {batch.batch_date}.
              </Card>
            ) : (
              ros.map((ro) => {
                const auditVariant =
                  ro.audit_status === 'AUDITED'
                    ? 'pass'
                    : ro.audit_status === 'FLAGGED_FOR_OWNER'
                      ? 'urgent'
                      : 'monitor';
                return (
                  <Card
                    key={ro.ro_id}
                    density="compact"
                    padding="md"
                    data-testid={`mobile-closeout-ro-card-${ro.ro_number}`}
                    className="flex flex-col gap-2.5 text-xs tabular-nums"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/counter/ro/${ro.ro_id}`}
                            className="mono-code font-bold text-[var(--accent-primary)] hover:underline"
                          >
                            RO #{ro.ro_number}
                          </Link>
                          <span className="text-[var(--text-muted)]">Inv #{ro.invoice_number}</span>
                        </div>
                        <div className="font-bold text-sm text-[var(--text-primary)] mt-0.5">
                          {ro.customer_name}
                        </div>
                      </div>
                      <Badge
                        variant={auditVariant}
                        solid={ro.audit_status === 'FLAGGED_FOR_OWNER'}
                        size="sm"
                      >
                        {formatEnumDisplayLabel(AUDIT_STATUS_LABELS, ro.audit_status)}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {ro.payments.length > 0 ? (
                        ro.payments.map((p) => (
                          <Badge key={p.payment_id} variant="neutral" size="sm">
                            {formatEnumDisplayLabel(TENDER_TYPE_LABELS, p.tender_type)}
                            {p.card_last4 ? ` ••${p.card_last4}` : ''}
                          </Badge>
                        ))
                      ) : (
                        <Badge variant="accent" size="sm">On Account / Fleet A/R</Badge>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5">
                      <span>Total: <strong>{formatCentsBigInt(ro.grand_total_cents)}</strong></span>
                      <span>Paid: <strong>{formatCentsBigInt(ro.paid_total_cents)}</strong></span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="compact"
                        variant="secondary"
                        className="min-h-[44px]"
                        onClick={() => setInspectingRo(ro)}
                        leftIcon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                        data-testid={`mobile-closeout-inspect-ro-${ro.ro_number}`}
                      >
                        Inspect
                      </Button>
                      {ro.audit_status !== 'AUDITED' && (
                        <Button
                          type="button"
                          size="compact"
                          variant="pass"
                          className="min-h-[44px]"
                          loading={busyKey === `audit:${ro.ro_id}`}
                          onClick={() => void handleVerifyRo(ro)}
                          leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                          data-testid={`mobile-closeout-verify-ro-${ro.ro_number}`}
                        >
                          Verify OK
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="compact"
                        variant="secondary"
                        className="min-h-[44px]"
                        onClick={() => setFlaggingRo(ro)}
                        leftIcon={<Flag className="h-3.5 w-3.5" aria-hidden="true" />}
                        data-testid={`mobile-closeout-flag-ro-${ro.ro_number}`}
                      >
                        Flag for Owner
                      </Button>
                      {canResolveFlag && ro.audit_status === 'FLAGGED_FOR_OWNER' && (
                        <Button
                          type="button"
                          size="compact"
                          variant="primary"
                          className="min-h-[44px]"
                          onClick={() => setResolvingRo(ro)}
                          data-testid={`mobile-closeout-resolve-ro-${ro.ro_number}`}
                        >
                          Resolve Flag
                        </Button>
                      )}
                    </div>
                  </Card>
                );
              })
            )}
          </div>

          {/* Desktop Daily RO Audit & Income Table */}
          <Card density="compact" padding="none" className="no-print hidden md:block overflow-hidden min-w-0 w-full max-w-full">
            <div className="relative w-full max-w-full min-w-0 overflow-x-auto">
              <table
                data-testid="z71-closeout-ro-table"
                className="w-full text-left border-collapse text-xs tabular-nums"
              >
                <thead>
                  <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                    <th className="py-2.5 px-3">RO / Customer</th>
                    <th className="py-2.5 px-2.5">Tender(s)</th>
                    <th className="py-2.5 px-2.5 text-right">Invoice / Paid</th>
                    <th className="py-2.5 px-2.5 text-right">Parts / COGS</th>
                    <th className="py-2.5 px-2.5 text-right">Labor</th>
                    <th className="py-2.5 px-2.5 text-right">Sublet</th>
                    <th className="py-2.5 px-2.5 text-right">Supp. / Hazmat</th>
                    <th className="py-2.5 px-2.5 text-right">Tax / Disc.</th>
                    <th className="py-2.5 px-2.5">Audit Status</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                  {ros.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-8 px-3 text-center text-[var(--text-muted)]">
                        No finalized invoices or settled payments recorded on {batch.batch_date}.
                      </td>
                    </tr>
                  ) : (
                    ros.map((ro) => {
                      const auditVariant =
                        ro.audit_status === 'AUDITED'
                          ? 'pass'
                          : ro.audit_status === 'FLAGGED_FOR_OWNER'
                            ? 'urgent'
                            : 'monitor';
                      return (
                        <tr
                          key={ro.ro_id}
                          data-testid={`closeout-ro-row-${ro.ro_number}`}
                          className={
                            ro.is_out_of_balance
                              ? 'bg-[var(--urgent-bg)]/30 hover:bg-[var(--bg-surface)]'
                              : 'hover:bg-[var(--bg-surface)]'
                          }
                        >
                          <td className="py-2.5 px-3 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Link
                                href={`/counter/ro/${ro.ro_id}`}
                                className="mono-code font-bold text-[var(--accent-primary)] hover:underline"
                              >
                                RO #{ro.ro_number}
                              </Link>
                              <span className="text-[var(--text-muted)]">
                                Inv #{ro.invoice_number}
                              </span>
                            </div>
                            <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                              {ro.customer_name}
                            </div>
                            {ro.is_reseller && ro.resale_cert_no && (
                              <div className="text-xs text-[var(--pass-fg)] font-semibold">
                                Reseller Cert #{ro.resale_cert_no}
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-2.5 align-top">
                            <div className="flex flex-col gap-1">
                              {ro.payments.length > 0 ? (
                                ro.payments.map((p) => (
                                  <Badge key={p.payment_id} variant="neutral" size="sm">
                                    {formatEnumDisplayLabel(TENDER_TYPE_LABELS, p.tender_type)}
                                    {p.card_last4 ? ` ••${p.card_last4}` : ''}
                                    {p.auth_code && p.tender_type === 'CHECK'
                                      ? ` #${p.auth_code}`
                                      : ''}
                                  </Badge>
                                ))
                              ) : (
                                <Badge variant="accent" size="sm">
                                  On Account / Fleet A/R
                                </Badge>
                              )}
                            </div>
                          </td>

                          <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                            <div className="font-bold text-[var(--text-primary)]">
                              {formatCentsBigInt(ro.grand_total_cents)}
                            </div>
                            <div className="text-[var(--text-secondary)]">
                              Paid {formatCentsBigInt(ro.paid_total_cents)}
                            </div>
                            {ro.is_out_of_balance && (
                              <div className="mt-0.5">
                                <Badge
                                  variant="urgent"
                                  solid
                                  size="sm"
                                  data-testid={`closeout-mismatch-badge-${ro.ro_number}`}
                                >
                                  Mismatch {formatCentsBigInt(ro.mismatch_cents)}
                                </Badge>
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                            <div>{formatCentsBigInt(ro.parts_cents)}</div>
                            <div className="text-[var(--text-secondary)]">
                              COGS {formatCentsBigInt(ro.parts_cogs_cents)}
                            </div>
                          </td>

                          <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                            {formatCentsBigInt(ro.labor_cents)}
                          </td>

                          <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                            {formatCentsBigInt(ro.sublet_cents)}
                          </td>

                          <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                            <div>{formatCentsBigInt(ro.shop_supplies_cents)}</div>
                            <div className="text-[var(--text-secondary)]">
                              Haz {formatCentsBigInt(ro.hazmat_cents)}
                            </div>
                          </td>

                          <td className="py-2.5 px-2.5 text-right align-top whitespace-nowrap">
                            <div>{formatCentsBigInt(ro.tax_cents)}</div>
                            {ro.discount_cents > 0 && (
                              <div className="text-[var(--monitor-fg)]">
                                -{formatCentsBigInt(ro.discount_cents)}
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-2.5 align-top max-w-[220px]">
                            <Badge
                              variant={auditVariant}
                              solid={ro.audit_status === 'FLAGGED_FOR_OWNER'}
                              size="sm"
                              data-testid={`closeout-ro-status-${ro.ro_number}`}
                            >
                              {formatEnumDisplayLabel(AUDIT_STATUS_LABELS, ro.audit_status)}
                            </Badge>
                            {ro.owner_flag_note && (
                              <div className="text-xs text-[var(--urgent-fg)] font-semibold mt-1 break-words">
                                Flag: {ro.owner_flag_note}
                              </div>
                            )}
                            {ro.owner_resolution_note && (
                              <div className="text-xs text-[var(--pass-fg)] mt-0.5 break-words">
                                Resolved: {ro.owner_resolution_note}
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <Button
                                type="button"
                                size="compact"
                                variant="ghost"
                                onClick={() =>
                                  setInspectingRo((prev) =>
                                    prev?.ro_id === ro.ro_id ? null : ro,
                                  )
                                }
                                leftIcon={<Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                                data-testid={`closeout-inspect-ro-${ro.ro_number}`}
                              >
                                Inspect
                              </Button>
                              {ro.audit_status !== 'AUDITED' && (
                                <Button
                                  type="button"
                                  size="compact"
                                  variant="pass"
                                  loading={busyKey === `audit:${ro.ro_id}`}
                                  onClick={() => void handleVerifyRo(ro)}
                                  leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                                  data-testid={`closeout-verify-ro-${ro.ro_number}`}
                                >
                                  Verify OK
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                onClick={() => setFlaggingRo(ro)}
                                leftIcon={<Flag className="h-3.5 w-3.5" aria-hidden="true" />}
                                data-testid={`closeout-flag-ro-${ro.ro_number}`}
                              >
                                Flag for Owner
                              </Button>
                              {canResolveFlag && ro.audit_status === 'FLAGGED_FOR_OWNER' && (
                                <Button
                                  type="button"
                                  size="compact"
                                  variant="primary"
                                  onClick={() => setResolvingRo(ro)}
                                  data-testid={`closeout-resolve-ro-${ro.ro_number}`}
                                >
                                  Resolve Flag
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {/* 1-Page Printable QuickBooks Desktop Make Deposits Worksheet */}
          <MakeDepositsPrintSheet
            shopName={data.shop_name}
            batch={batch}
            settings={data.settings}
            ros={ros}
            showOnScreen={previewSheet}
          />
        </>
      )}

      <QbdAccountSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={data?.settings ?? null}
        onSave={handleSaveSettings}
      />

      <FlagOwnerModal
        ro={flaggingRo}
        onClose={() => setFlaggingRo(null)}
        onSubmit={handleFlagRo}
      />

      <ResolveFlagModal
        ro={resolvingRo}
        onClose={() => setResolvingRo(null)}
        onSubmit={handleResolveFlag}
      />

      <CloseDayModal
        open={closeDayOpen}
        batchDate={batch?.batch_date ?? ''}
        flaggedCount={batch?.flagged_ro_count ?? 0}
        mismatchCount={batch?.mismatch_count ?? 0}
        existingNotes={batch?.bookkeeper_notes ?? null}
        onClose={() => setCloseDayOpen(false)}
        onConfirm={handleCloseDay}
      />
    </div>
  );
}
