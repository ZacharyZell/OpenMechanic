'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUpRight,
  DatabaseBackup,
  FileSpreadsheet,
  PlugZap,
  Printer,
  RefreshCw,
  Rocket,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle } from '@/components/ui';
import { useCounterShell } from '@/components/counter/CounterShell';
import {
  ApiError,
  goliveApi,
  type CsvDryRunDataset,
  type CsvDryRunResponse,
  type GoLiveReadinessResponse,
  type PrintCalibrationFormat,
  type PrintCalibrationPayload,
  type RunBackupDrillResponse,
} from '@/lib/api-client';
import {
  CALIBRATION_FORMAT_OPTIONS,
  CHECK_STATUS_META,
  CSV_DATASET_SAMPLES,
  DRILL_STATUS_META,
  INTEGRATION_STATUS_META,
  OVERALL_STATUS_META,
  formatIsoShort,
} from '@/lib/golive-format';

export function GoLiveHubClient() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;

  const isTechBlocked = roleCode === 'TECH';
  const canAccessGoLive = Boolean(roleCode && roleCode !== 'TECH');
  const canRunBackupDrill = Boolean(
    roleCode && (roleCode === 'OWNER' || roleCode === 'MANAGER'),
  );

  const [readiness, setReadiness] = useState<GoLiveReadinessResponse | null>(null);
  const [drillResult, setDrillResult] = useState<RunBackupDrillResponse | null>(
    null,
  );
  const [calibrationFormat, setCalibrationFormat] =
    useState<PrintCalibrationFormat>('thermal_80mm');
  const [calibration, setCalibration] = useState<PrintCalibrationPayload | null>(
    null,
  );

  // CSV Dry-Run state
  const [csvDataset, setCsvDataset] = useState<CsvDryRunDataset>('CUSTOMERS');
  const [csvText, setCsvText] = useState<string>(CSV_DATASET_SAMPLES.CUSTOMERS);
  const [dryRunResult, setDryRunResult] = useState<CsvDryRunResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [rechecking, setRechecking] = useState(false);
  const [drillBusy, setDrillBusy] = useState<'normal' | 'tamper' | null>(null);
  const [dryRunBusy, setDryRunBusy] = useState(false);
  const [calibrationBusy, setCalibrationBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const loadInitial = useCallback(async () => {
    if (!authChecked) return;
    if (!canAccessGoLive) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [readyRes, calRes] = await Promise.all([
        goliveApi.getReadiness(false),
        goliveApi.getPrintCalibration(calibrationFormat),
      ]);
      setReadiness(readyRes);
      setCalibration(calRes);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Go-Live Readiness diagnostics.',
      );
    } finally {
      setLoading(false);
    }
  }, [authChecked, canAccessGoLive, calibrationFormat]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  async function handleRecheckReadiness() {
    setRechecking(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await goliveApi.getReadiness(true);
      setReadiness(res);
      setNoticeMsg(
        `Readiness snapshot saved (${res.overall_status}, ${res.score_pct}%).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to re-check readiness.',
      );
    } finally {
      setRechecking(false);
    }
  }

  async function handleRunBackupDrill(simulateTamper: boolean) {
    setDrillBusy(simulateTamper ? 'tamper' : 'normal');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await goliveApi.runBackupDrill({
        simulate_tamper: simulateTamper,
      });
      setDrillResult(res);
      const updatedReady = await goliveApi.getReadiness(false);
      setReadiness(updatedReady);
      setNoticeMsg(
        res.tamper_detected
          ? 'Tamper simulation caught corrupted ciphertext (FAILED as expected).'
          : `AES-256-GCM verification drill PASSED in ${res.drill.restore_duration_ms} ms.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to execute AES-256-GCM backup verification drill.',
      );
    } finally {
      setDrillBusy(null);
    }
  }

  async function handleRunDryRun(e: React.FormEvent) {
    e.preventDefault();
    if (!csvText.trim()) {
      setErrorMsg('Paste CSV content or click Load Sample CSV first.');
      return;
    }
    setDryRunBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await goliveApi.runImportDryRun({
        dataset: csvDataset,
        csv_text: csvText,
      });
      setDryRunResult(res);
      setNoticeMsg(
        `Zero-write dry-run complete: ${res.valid_rows} valid, ${res.warning_rows} warning, ${res.error_rows} error, ${res.duplicate_count} duplicate(s).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to run CSV dry-run.',
      );
    } finally {
      setDryRunBusy(false);
    }
  }

  async function handleSwitchCalibration(fmt: PrintCalibrationFormat) {
    setCalibrationFormat(fmt);
    setCalibrationBusy(true);
    setErrorMsg(null);
    try {
      const res = await goliveApi.getPrintCalibration(fmt);
      setCalibration(res);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load print calibration payload.',
      );
    } finally {
      setCalibrationBusy(false);
    }
  }

  async function handleCsvFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setCsvText(text);
    } catch {
      setErrorMsg('Unable to read selected CSV file.');
    }
  }

  if (!authChecked) {
    return (
      <div className="p-6 text-sm text-[var(--text-muted)]">
        Checking permissions...
      </div>
    );
  }

  if (isTechBlocked || !canAccessGoLive) {
    return (
      <Card
        density="compact"
        padding="lg"
        data-testid="z69-golive-forbidden"
        className="max-w-xl mx-auto mt-6 flex flex-col gap-3 border-2 border-[var(--urgent-solid)]"
      >
        <div className="flex items-start gap-3">
          <span className="h-10 w-10 rounded-lg bg-[var(--urgent-bg)] text-[var(--urgent-fg)] border border-[var(--urgent-solid)] flex items-center justify-center shrink-0">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <Badge variant="urgent" size="sm">
              403 Access Restricted
            </Badge>
            <h1 className="text-base font-extrabold text-[var(--text-primary)] mt-1">
              Go-Live Readiness Suite Restricted
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              Shop diagnostics, AES-256-GCM backup verification drills, CSV migration validation, and integration pre-flight checks are restricted for role ({roleCode ?? 'NONE'}).
            </p>
          </div>
        </div>
        <div>
          <Link href="/counter">
            <Button variant="secondary" size="md">
              ← Return to Dispatch Board
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  const overallMeta = readiness
    ? OVERALL_STATUS_META[readiness.overall_status]
    : OVERALL_STATUS_META.WARNINGS;
  const latestDrill = drillResult?.drill ?? readiness?.latest_backup_drill ?? null;
  const drillHistory = readiness?.backup_drill_history ?? [];

  return (
    <div
      data-testid="z69-golive-hub"
      className="flex flex-col gap-5 min-w-0 max-w-full overflow-x-clip"
    >
      {/* Top Header */}
      <section className="no-print print:hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Rocket
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
              Go-Live Readiness &amp; Production Hardening
            </h1>
            {readiness && (
              <Badge
                variant={overallMeta.variant}
                size="sm"
                data-testid="golive-overall-status-badge"
              >
                {overallMeta.label}
              </Badge>
            )}
          </div>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
            Review shop setup status, test encrypted shop backups, validate spreadsheets before importing, and check receipt/sticker printers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            size="compact"
            variant="primary"
            loading={rechecking || loading}
            onClick={() => void handleRecheckReadiness()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="golive-recheck-btn"
          >
            Re-Check Readiness
          </Button>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          data-testid="golive-error-banner"
          className="no-print print:hidden rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          data-testid="golive-notice-banner"
          className="no-print print:hidden rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2.5 text-xs font-semibold"
        >
          {noticeMsg}
        </div>
      )}

      {/* ================================================================== */}
      {/* 1. READINESS SCORECARD & DIAGNOSTICS                               */}
      {/* ================================================================== */}
      <Card
        density="compact"
        padding="md"
        data-testid="z69-readiness-scorecard"
        className="no-print print:hidden flex flex-col gap-3.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3.5 py-2 text-center tabular-nums shrink-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Score
              </div>
              <div
                data-testid="golive-score-pct"
                className="text-2xl font-extrabold text-[var(--text-primary)]"
              >
                {readiness ? `${readiness.score_pct}%` : '—'}
              </div>
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                {readiness?.shop_name ?? 'Shop'} Readiness Scorecard
              </h2>
              <div className="flex flex-wrap items-center gap-2 mt-1 text-xs tabular-nums">
                <Badge variant="pass" size="sm">
                  {readiness?.pass_count ?? 0} Pass
                </Badge>
                <Badge variant="monitor" size="sm">
                  {readiness?.warning_count ?? 0} Warn
                </Badge>
                <Badge variant="urgent" size="sm">
                  {readiness?.blocking_count ?? 0} Blocking
                </Badge>
              </div>
            </div>
          </div>

          {readiness && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums min-w-0 max-w-full">
              <Badge variant="pass" size="sm">
                System Up to Date
              </Badge>
              <Badge variant="pass" size="sm">
                Shop Data Privacy Lock: Active
              </Badge>
              <Badge
                variant={readiness.storage_writable ? 'pass' : 'urgent'}
                size="sm"
              >
                Backup Storage: {readiness.storage_writable ? 'Ready' : 'Read-Only'}
              </Badge>
            </div>
          )}
        </div>

        {readiness && (
          <details
            data-testid="z70-tech-diagnostics-drawer"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-secondary)]"
          >
            <summary className="cursor-pointer font-semibold text-[var(--text-primary)]">
              Technical Support Diagnostics
            </summary>
            <div className="mt-2 flex flex-wrap items-center gap-2 mono-code text-xs">
              <span>Schema Head: {readiness.migration_head}</span>
              <span>· Row Isolation: FORCE RLS ({readiness.rls_enforced_tables} tables)</span>
              <span>· Storage Backend: {readiness.storage_backend}</span>
            </div>
          </details>
        )}

        {/* Diagnostic Check Rows */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
          {(readiness?.checks ?? []).map((chk) => {
            const stMeta = CHECK_STATUS_META[chk.status];
            const isHashAnchor = chk.fix_href.startsWith('#');
            return (
              <div
                key={chk.key}
                data-testid={`golive-check-${chk.key}`}
                className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col justify-between gap-2 min-w-0"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={stMeta.variant} size="sm">
                        {stMeta.label}
                      </Badge>
                      <Badge variant="neutral" size="sm">
                        {chk.category}
                      </Badge>
                      {chk.blocking && chk.status === 'FAIL' && (
                        <Badge variant="urgent" size="sm">
                          Blocking
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs font-bold text-[var(--text-primary)] mt-1.5">
                      {chk.label}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5 break-words">
                      {chk.detail}
                    </p>
                  </div>

                  {chk.status !== 'PASS' &&
                    (isHashAnchor ? (
                      <a
                        href={chk.fix_href}
                        data-testid={`golive-fix-link-${chk.key}`}
                        className="min-h-[30px] px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--accent-primary)] inline-flex items-center gap-1 shrink-0"
                      >
                        <span>{chk.fix_label}</span>
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    ) : (
                      <Link
                        href={chk.fix_href}
                        data-testid={`golive-fix-link-${chk.key}`}
                        className="min-h-[30px] px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--accent-primary)] inline-flex items-center gap-1 shrink-0"
                      >
                        <span>{chk.fix_label}</span>
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* ================================================================== */}
      {/* 2. AES-256-GCM BACKUP & RESTORE DRILL                              */}
      {/* ================================================================== */}
      <Card
        id="backup-drill"
        density="compact"
        padding="md"
        data-testid="z69-backup-drill"
        className="no-print print:hidden flex flex-col gap-3.5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <DatabaseBackup
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                Encrypted Backup Verification Drill
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
              Safely tests your shop&apos;s automatic encrypted backup &amp; restore check without changing any live shop data.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!canRunBackupDrill && (
              <Badge variant="monitor" size="sm">
                Owner / Manager required to trigger drill
              </Badge>
            )}
            <Button
              type="button"
              size="compact"
              variant="secondary"
              disabled={!canRunBackupDrill || drillBusy !== null}
              loading={drillBusy === 'tamper'}
              onClick={() => void handleRunBackupDrill(true)}
              leftIcon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="golive-tamper-drill-btn"
            >
              Simulate Tamper Check
            </Button>
            <Button
              type="button"
              size="compact"
              variant="primary"
              disabled={!canRunBackupDrill || drillBusy !== null}
              loading={drillBusy === 'normal'}
              onClick={() => void handleRunBackupDrill(false)}
              leftIcon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="golive-run-drill-btn"
            >
              Run Backup Verification Drill
            </Button>
          </div>
        </div>

        {drillResult && (
          <div
            data-testid="golive-drill-result-banner"
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
          >
            <span>
              Encrypted bundle verified ·{' '}
              {(drillResult.encrypted_envelope_meta.ciphertext_byte_size / 1024).toFixed(1)} KB •{' '}
              Read-Only Safe Check
            </span>
            <Badge
              variant={drillResult.tamper_detected ? 'urgent' : 'pass'}
              size="sm"
            >
              {drillResult.tamper_detected
                ? 'Tamper Check Triggered'
                : 'Integrity Verified'}
            </Badge>
          </div>
        )}

        {latestDrill && (
          <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={DRILL_STATUS_META[latestDrill.status].variant}
                  size="sm"
                  data-testid="golive-latest-drill-status"
                >
                  {DRILL_STATUS_META[latestDrill.status].label}
                </Badge>
                <span className="text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
                  Completed in {latestDrill.restore_duration_ms} ms • Verified{' '}
                  {formatIsoShort(latestDrill.verified_at)}
                </span>
              </div>
            </div>

            <details className="text-xs text-[var(--text-muted)]">
              <summary className="cursor-pointer font-semibold hover:text-[var(--text-primary)]">
                Technical Support Diagnostics (Encryption &amp; Checksum)
              </summary>
              <div className="mt-1.5 flex flex-col gap-1">
                <div>Cipher: <span className="mono-code">{latestDrill.encryption_algo}</span></div>
                <div>
                  SHA-256 Checksum:{' '}
                  <span
                    data-testid="golive-latest-drill-sha256"
                    className="mono-code text-[var(--text-primary)] break-all"
                  >
                    {latestDrill.sha256_checksum}
                  </span>
                </div>
              </div>
            </details>

            {latestDrill.error_summary && (
              <div className="text-xs font-semibold text-[var(--urgent-fg)]">
                Error: {latestDrill.error_summary}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs tabular-nums">
              {Object.entries(latestDrill.verified_table_counts).map(
                ([table, count]) => (
                  <div
                    key={table}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5"
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--text-muted)] truncate">
                      {table}
                    </div>
                    <div className="text-sm font-extrabold text-[var(--text-primary)]">
                      {count}
                    </div>
                  </div>
                ),
              )}
            </div>
          </div>
        )}

        {drillHistory.length > 0 && (
          <>
            {/* Mobile Drill History Cards */}
            <div className="flex flex-col gap-2 md:hidden">
              {drillHistory.slice(0, 5).map((d) => (
                <div
                  key={d.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs flex flex-col gap-1 tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={DRILL_STATUS_META[d.status].variant} size="sm">
                      {d.status}
                    </Badge>
                    <span className="text-[var(--text-secondary)]">
                      {d.restore_duration_ms} ms • {formatIsoShort(d.verified_at)}
                    </span>
                  </div>
                  <div className="mono-code text-[11px] text-[var(--text-muted)] truncate">
                    {d.sha256_checksum}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Drill History Table */}
            <div
              tabIndex={0}
              role="region"
              aria-label="Recent backup verification drills"
              className="hidden md:block overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <table className="w-full text-xs text-left tabular-nums">
                <thead className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                  <tr>
                    <th className="py-2 px-3 font-bold">Status</th>
                    <th className="py-2 px-2 font-bold">Cipher</th>
                    <th className="py-2 px-2 font-bold">SHA-256 Digest</th>
                    <th className="py-2 px-2 font-bold text-right">Duration</th>
                    <th className="py-2 px-3 font-bold text-right">Verified At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {drillHistory.slice(0, 5).map((d) => (
                    <tr key={d.id}>
                      <td className="py-2 px-3">
                        <Badge variant={DRILL_STATUS_META[d.status].variant} size="sm">
                          {d.status}
                        </Badge>
                      </td>
                      <td className="py-2 px-2 mono-code">{d.encryption_algo}</td>
                      <td className="py-2 px-2 mono-code text-[11px]">
                        {d.sha256_checksum.slice(0, 24)}…
                      </td>
                      <td className="py-2 px-2 text-right">{d.restore_duration_ms} ms</td>
                      <td className="py-2 px-3 text-right">
                        {formatIsoShort(d.verified_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      {/* ================================================================== */}
      {/* 3. ZERO-WRITE CSV MIGRATION DRY-RUN VALIDATOR                      */}
      {/* ================================================================== */}
      <Card
        density="compact"
        padding="md"
        data-testid="z69-csv-dry-run"
        className="no-print print:hidden flex flex-col gap-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FileSpreadsheet
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                Zero-Write CSV Migration Dry-Run Validator
              </h2>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Validate Tekmetric, Shopmonkey, Mitchell 1, Shop-Ware, or AutoLeap CSV exports against ISO 3779 VIN check-digits and existing DB records with zero writes.
            </p>
          </div>
          <Badge variant="accent" size="sm">
            Read-Only / Zero DB Writes
          </Badge>
        </div>

        <form onSubmit={handleRunDryRun} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['CUSTOMERS', 'VEHICLES', 'PARTS'] as const).map((ds) => (
                <Button
                  key={ds}
                  type="button"
                  size="compact"
                  variant={csvDataset === ds ? 'primary' : 'secondary'}
                  onClick={() => {
                    setCsvDataset(ds);
                    setDryRunResult(null);
                  }}
                  data-testid={`golive-csv-dataset-${ds}`}
                >
                  {ds === 'CUSTOMERS'
                    ? 'Customers'
                    : ds === 'VEHICLES'
                      ? 'Vehicles'
                      : 'Parts'}
                </Button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="compact"
                variant="secondary"
                onClick={() => setCsvText(CSV_DATASET_SAMPLES[csvDataset])}
                data-testid="golive-load-sample-csv-btn"
              >
                Load Sample CSV
              </Button>
              <label className="min-h-[32px] px-2.5 py-1 rounded-md border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Upload .CSV</span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleCsvFileSelected}
                  className="sr-only"
                  data-testid="golive-csv-file-input"
                />
              </label>
            </div>
          </div>

          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            aria-label="CSV dry-run input"
            placeholder="Paste CSV headers and rows here..."
            data-testid="golive-csv-textarea"
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-xs mono-code text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
          />

          <div className="flex justify-end">
            <Button
              type="submit"
              size="md"
              variant="primary"
              loading={dryRunBusy}
              data-testid="golive-dryrun-submit-btn"
            >
              Validate CSV (Zero Writes)
            </Button>
          </div>
        </form>

        {dryRunResult && (
          <div
            data-testid="golive-dryrun-results"
            className="flex flex-col gap-3 pt-2 border-t border-[var(--border-subtle)]"
          >
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs tabular-nums">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-[var(--text-muted)]">Total Rows</div>
                <div className="text-base font-extrabold text-[var(--text-primary)]">
                  {dryRunResult.total_rows}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-2.5">
                <div className="font-semibold">Valid</div>
                <div className="text-base font-extrabold">{dryRunResult.valid_rows}</div>
              </div>
              <div className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-2.5">
                <div className="font-semibold">Warnings</div>
                <div className="text-base font-extrabold">
                  {dryRunResult.warning_rows}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-2.5">
                <div className="font-semibold">Errors</div>
                <div className="text-base font-extrabold">{dryRunResult.error_rows}</div>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-[var(--text-muted)]">Duplicates (DB/CSV)</div>
                <div className="text-base font-extrabold text-[var(--text-primary)]">
                  {dryRunResult.duplicate_count} ({dryRunResult.existing_db_duplicates}/
                  {dryRunResult.intra_csv_duplicates})
                </div>
              </div>
            </div>

            {dryRunResult.issues.length > 0 && (
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5">
                <div className="text-xs font-bold text-[var(--text-primary)]">
                  Validation Issues ({dryRunResult.issues.length})
                </div>
                <ul className="flex flex-col gap-1 text-xs">
                  {dryRunResult.issues.slice(0, 12).map((iss, idx) => (
                    <li
                      key={`${iss.row_number}-${iss.code}-${idx}`}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <Badge
                        variant={iss.severity === 'ERROR' ? 'urgent' : 'monitor'}
                        size="sm"
                      >
                        Row {iss.row_number} • {iss.severity}
                      </Badge>
                      <span className="mono-code font-bold text-[var(--text-primary)]">
                        {iss.code}
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {iss.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {dryRunResult.preview_rows.length > 0 && (
              <>
                {/* Mobile Preview Cards */}
                <div className="flex flex-col gap-2 md:hidden">
                  {dryRunResult.preview_rows.slice(0, 10).map((row) => (
                    <div
                      key={row.row_number}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold">Row #{row.row_number}</span>
                        <div className="flex items-center gap-1.5">
                          {row.is_duplicate && (
                            <Badge variant="monitor" size="sm">
                              Duplicate
                            </Badge>
                          )}
                          <Badge
                            variant={
                              row.status === 'VALID'
                                ? 'pass'
                                : row.status === 'WARNING'
                                  ? 'monitor'
                                  : 'urgent'
                            }
                            size="sm"
                          >
                            {row.status}
                          </Badge>
                        </div>
                      </div>
                      <pre className="mono-code text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap break-all">
                        {JSON.stringify(row.normalized)}
                      </pre>
                    </div>
                  ))}
                </div>

                {/* Desktop Preview Table */}
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="CSV dry-run normalized preview rows"
                  className="hidden md:block overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <table className="w-full text-xs text-left tabular-nums">
                    <thead className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                      <tr>
                        <th className="py-2 px-3 font-bold">Row</th>
                        <th className="py-2 px-2 font-bold">Status</th>
                        <th className="py-2 px-2 font-bold">Duplicate</th>
                        <th className="py-2 px-3 font-bold">Normalized Fields</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {dryRunResult.preview_rows.slice(0, 15).map((row) => (
                        <tr key={row.row_number}>
                          <td className="py-2 px-3 font-bold">#{row.row_number}</td>
                          <td className="py-2 px-2">
                            <Badge
                              variant={
                                row.status === 'VALID'
                                  ? 'pass'
                                  : row.status === 'WARNING'
                                    ? 'monitor'
                                    : 'urgent'
                              }
                              size="sm"
                            >
                              {row.status}
                            </Badge>
                          </td>
                          <td className="py-2 px-2">
                            {row.is_duplicate ? (
                              <Badge variant="monitor" size="sm">
                                Yes
                              </Badge>
                            ) : (
                              'No'
                            )}
                          </td>
                          <td className="py-2 px-3 mono-code text-[11px] text-[var(--text-secondary)] break-all">
                            {JSON.stringify(row.normalized)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </Card>

      {/* ================================================================== */}
      {/* 4. HARDWARE PRINT CALIBRATION BENCH + 5. INTEGRATIONS PRE-FLIGHT   */}
      {/* ================================================================== */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Hardware Print Calibration Bench */}
        <Card
          density="compact"
          padding="md"
          data-testid="z69-print-calibration"
          className="xl:col-span-6 print:col-span-12 print:border-none print:shadow-none flex flex-col gap-3 min-w-0"
        >
          <div className="no-print print:hidden flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Printer
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                Hardware Print Calibration Bench
              </h2>
            </div>
            <Button
              type="button"
              size="compact"
              variant="secondary"
              onClick={() => window.print()}
              leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="golive-print-test-btn"
            >
              Print Test Sheet
            </Button>
          </div>

          <div className="no-print print:hidden flex flex-wrap gap-1.5">
            {CALIBRATION_FORMAT_OPTIONS.map((opt) => (
              <Button
                key={opt.format}
                type="button"
                size="compact"
                variant={calibrationFormat === opt.format ? 'primary' : 'secondary'}
                disabled={calibrationBusy}
                onClick={() => void handleSwitchCalibration(opt.format)}
                data-testid={`calibration-tab-${opt.format}`}
              >
                {opt.label}
              </Button>
            ))}
          </div>

          {calibration && (
            <div className="flex flex-col gap-3 items-center">
              {/* Physical High-Contrast White Calibration Sheet */}
              <div
                data-testid="golive-calibration-preview"
                className={[
                  'w-full rounded-lg border-2 border-slate-900 bg-white text-slate-900 p-4 shadow-sm print:shadow-none flex flex-col gap-2.5 tabular-nums',
                  calibration.format === 'oil_sticker'
                    ? 'max-w-[270px]'
                    : calibration.format === 'key_tag'
                      ? 'max-w-[300px]'
                      : 'max-w-[340px]',
                ].join(' ')}
              >
                {/* Ruler Bar */}
                <div className="border-b-2 border-dashed border-slate-400 pb-1.5 flex items-center justify-between text-[10px] font-bold mono-code text-slate-600">
                  <span>0 mm</span>
                  <span>
                    {calibration.dimensions_mm.width}mm
                    {calibration.dimensions_mm.height
                      ? ` × ${calibration.dimensions_mm.height}mm`
                      : ' continuous'}
                  </span>
                  <span>
                    {calibration.dimensions_in.width}&Prime;
                    {calibration.dimensions_in.height
                      ? ` × ${calibration.dimensions_in.height}"`
                      : ''}
                  </span>
                </div>

                {/* Shop Header */}
                <div className="text-center border-b border-slate-300 pb-2">
                  <div className="text-sm font-extrabold text-slate-900">
                    {calibration.shop_header.name}
                  </div>
                  {calibration.shop_header.address && (
                    <div className="text-[11px] text-slate-600">
                      {calibration.shop_header.address}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-700">
                    {calibration.shop_header.phone ?? 'Phone Not Configured'}
                    {calibration.shop_header.state_reg_number
                      ? ` • ${calibration.shop_header.state_reg_label ?? 'Reg'} ${calibration.shop_header.state_reg_number}`
                      : ''}
                  </div>
                </div>

                {/* Calibration Marks & Sample Payload */}
                <div className="text-[11px] flex flex-col gap-1">
                  <div className="font-bold uppercase tracking-wider text-slate-600 text-[10px]">
                    {calibration.label} Calibration Test
                  </div>
                  {Object.entries(calibration.sample_payload).map(([k, v]) => {
                    const isCentsKey = k.endsWith('_cents') && typeof v === 'number';
                    const displayKey = isCentsKey
                      ? k.replace(/_cents$/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
                      : k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
                    const displayVal = isCentsKey
                      ? `$${(Number(v) / 100).toFixed(2)}`
                      : typeof v === 'string' || typeof v === 'number'
                        ? String(v)
                        : JSON.stringify(v);
                    return (
                      <div key={k} className="flex justify-between gap-2">
                        <span className="text-slate-600">{displayKey}:</span>
                        <span className="mono-code font-bold text-slate-900 text-right">
                          {displayVal}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="border-t border-dashed border-slate-400 pt-1.5 flex flex-wrap gap-1">
                  {calibration.calibration_marks.map((mark, i) => (
                    <span
                      key={`${mark}-${i}`}
                      className="mono-code text-[10px] px-1.5 py-0.5 rounded border border-slate-300 bg-slate-100 text-slate-700"
                    >
                      {mark}
                    </span>
                  ))}
                </div>
              </div>

              {calibration.printer_profile_hints.length > 0 && (
                <ul className="no-print print:hidden w-full text-xs text-[var(--text-secondary)] list-disc pl-5 space-y-0.5">
                  {calibration.printer_profile_hints.map((hint, idx) => (
                    <li key={idx}>{hint}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>

        {/* Integrations Pre-Flight */}
        <Card
          density="compact"
          padding="md"
          data-testid="z69-integrations-preflight"
          className="no-print print:hidden xl:col-span-6 flex flex-col gap-3 min-w-0"
        >
          <CardHeader className="mb-0">
            <div className="flex items-center gap-2">
              <PlugZap
                className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <CardTitle>Integrations Pre-Flight (Masked Metadata)</CardTitle>
            </div>
            <Badge variant="neutral" size="sm">
              Zero Raw Secrets
            </Badge>
          </CardHeader>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {(readiness?.integrations_preflight ?? []).map((item) => {
              const meta = INTEGRATION_STATUS_META[item.status];
              return (
                <div
                  key={item.provider}
                  data-testid={`golive-integration-card-${item.provider}`}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col justify-between gap-2 min-w-0"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-extrabold text-[var(--text-primary)]">
                          {item.label}
                        </span>
                        <Badge variant={meta.variant} size="sm">
                          {meta.label}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        {item.category}
                      </div>
                      {item.masked_preview ? (
                        <div className="mono-code text-[11px] text-[var(--text-secondary)] mt-1 truncate">
                          {item.masked_preview}
                        </div>
                      ) : (
                        <div className="text-[11px] text-[var(--text-muted)] mt-1">
                          No credentials stored
                        </div>
                      )}
                      {item.last_verified_at && (
                        <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                          Verified {formatIsoShort(item.last_verified_at)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex justify-end pt-1 border-t border-[var(--border-subtle)]">
                    <Link
                      href={item.fix_href}
                      data-testid={`golive-configure-${item.provider}`}
                      className="text-xs font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                    >
                      <span>Configure</span>
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>
    </div>
  );
}
