'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BookOpen,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle, Select } from '@/components/ui';
import {
  ApiError,
  getEventsStreamUrl,
  qboApi,
  type AccountingSyncMode,
  type AccountingSyncRecordDto,
} from '@/lib/api-client';

function syncStatusVariant(
  status: AccountingSyncRecordDto['status'],
  recMode: AccountingSyncMode,
): 'pass' | 'warn' | 'urgent' | 'neutral' {
  if (recMode === 'SANDBOX' && status === 'SYNCED') return 'warn';
  switch (status) {
    case 'SYNCED':
      return 'pass';
    case 'FAILED':
      return 'urgent';
    default:
      return 'neutral';
  }
}

export function QboSyncPanel() {
  const [configured, setConfigured] = useState(false);
  const [accountLabel, setAccountLabel] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<string>('sandbox');
  const [records, setRecords] = useState<AccountingSyncRecordDto[]>([]);
  const [mode, setMode] = useState<AccountingSyncMode>('LIVE');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'push' | 'pull' | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await qboApi.getStatus();
      setConfigured(res.connected);
      setAccountLabel(res.account_label ?? res.masked_preview);
      setEnvironment(res.environment);
      setRecords(res.records);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load QuickBooks Online sync ledger.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
      const onSynced = () => {
        void loadStatus();
      };
      es.addEventListener('accounting.synced', onSynced);
      return () => {
        es?.removeEventListener('accounting.synced', onSynced);
        es?.close();
      };
    } catch {
      return undefined;
    }
  }, [loadStatus]);

  async function handlePush() {
    setBusy('push');
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const res = await qboApi.sync({ mode, limit: 25 });
      const failedCount = res.records.filter((r) => r.status === 'FAILED').length;
      setStatusMessage(
        `${res.mode === 'SANDBOX' ? 'Sandbox dry-run' : 'Live QBO push'} complete: ${res.synced_count} synced${failedCount ? `, ${failedCount} failed` : ''}.`,
      );
      await loadStatus();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'QuickBooks push sync failed.',
      );
    } finally {
      setBusy(null);
    }
  }

  async function handlePull() {
    setBusy('pull');
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const res = await qboApi.pull({ mode });
      setStatusMessage(
        `${res.mode === 'SANDBOX' ? 'Sandbox pull preview' : 'Live QBO pull'} reconciled ${res.reconciled_invoices} invoices and ${res.recorded_payments} payments.`,
      );
      await loadStatus();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'QuickBooks pull failed.',
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card
      density="compact"
      padding="md"
      data-testid="z55-qbo-sync-panel"
      className="min-w-0"
    >
      <CardHeader className="flex-wrap gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <BookOpen
            className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
            aria-hidden="true"
          />
          <CardTitle>QuickBooks Online (QBO) Two-Way Accounting Sync</CardTitle>
          <Badge variant={configured ? 'pass' : 'neutral'} size="sm" mono>
            {configured
              ? `QBO CONNECTED${accountLabel ? ` · ${accountLabel}` : ''}`
              : '428 BYO CREDENTIALS'}
          </Badge>
          {environment && (
            <Badge variant="neutral" size="sm" mono>
              {environment.toUpperCase()}
            </Badge>
          )}
          {mode === 'SANDBOX' && (
            <Badge
              variant="warn"
              size="sm"
              mono
              data-testid="qbo-sandbox-badge"
            >
              SANDBOX PREVIEW — NOT LIVE QBO
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-40">
            <Select
              aria-label="QuickBooks Sync Mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as AccountingSyncMode)}
              data-testid="qbo-mode-select"
              options={[
                { value: 'LIVE', label: 'LIVE (BYO QBO)' },
                { value: 'SANDBOX', label: 'SANDBOX (Dry-Run)' },
              ]}
            />
          </div>
          <Button
            type="button"
            variant="primary"
            size="compact"
            loading={busy === 'push'}
            onClick={() => void handlePush()}
            leftIcon={<ArrowUpFromLine className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="qbo-sync-push-btn"
          >
            Push Invoices &amp; POs
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={busy === 'pull'}
            onClick={() => void handlePull()}
            leftIcon={<ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="qbo-sync-pull-btn"
          >
            Pull QBO Ledger
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="compact"
            onClick={() => void loadStatus()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            aria-label="Refresh QBO sync ledger"
          >
            Refresh
          </Button>
        </div>
      </CardHeader>

      <div
        data-testid="qbo-sync-status-banner"
        role={errorMsg ? 'alert' : 'status'}
        className={[
          'rounded-md border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 mb-3',
          errorMsg
            ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
            : statusMessage
              ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
        ].join(' ')}
      >
        <div className="flex items-center gap-2 min-w-0">
          {errorMsg ? (
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>
            {errorMsg ??
              statusMessage ??
              (configured
                ? 'QuickBooks Online BYO OAuth credentials configured. Push finalized invoices, payments, and PO bills or run a SANDBOX dry-run.'
                : 'QuickBooks BYO credentials are not configured (HTTP 428 guard in LIVE mode). Configure keys in Settings or switch mode to SANDBOX.')}
          </span>
        </div>
        {!configured && (
          <Link
            href="/counter/settings"
            className="font-semibold underline hover:no-underline shrink-0"
          >
            Configure in Settings →
          </Link>
        )}
      </div>

      {loading ? (
        <div className="h-20 rounded bg-[var(--bg-surface-alt)] animate-pulse" />
      ) : records.length === 0 ? (
        <div className="rounded-md border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 text-center text-xs text-[var(--text-secondary)]">
          No QBO sync records yet. Finalize an invoice or run a Push/Sandbox batch above.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                <th className="py-2 pr-3 font-semibold">Entity</th>
                <th className="py-2 pr-3 font-semibold">OpenMechanic ID</th>
                <th className="py-2 pr-3 font-semibold">QBO External ID</th>
                <th className="py-2 pr-3 font-semibold">Mode</th>
                <th className="py-2 pr-3 font-semibold">Status</th>
                <th className="py-2 pr-3 font-semibold">Last Synced</th>
                <th className="py-2 font-semibold">Notes</th>
              </tr>
            </thead>
            <tbody>
              {records.slice(0, 25).map((rec) => (
                <tr
                  key={rec.id}
                  data-testid={`qbo-sync-record-row-${rec.id}`}
                  className="border-b border-[var(--border-subtle)] last:border-b-0"
                >
                  <td className="py-2 pr-3 font-bold">{rec.entity_type}</td>
                  <td className="py-2 pr-3 mono-code text-[11px]">
                    {rec.local_entity_id}
                  </td>
                  <td className="py-2 pr-3 mono-code text-[11px]">
                    {rec.external_id ?? '—'}
                  </td>
                  <td className="py-2 pr-3">
                    <Badge
                      variant={rec.mode === 'SANDBOX' ? 'warn' : 'neutral'}
                      size="sm"
                      mono
                    >
                      {rec.mode}
                    </Badge>
                  </td>
                  <td className="py-2 pr-3">
                    <Badge
                      variant={syncStatusVariant(rec.status, rec.mode)}
                      size="sm"
                      mono
                    >
                      {rec.mode === 'SANDBOX' && rec.status === 'SYNCED'
                        ? 'SANDBOX_PREVIEW'
                        : rec.status}
                    </Badge>
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-[var(--text-secondary)]">
                    {rec.synced_at
                      ? new Date(rec.synced_at).toLocaleString()
                      : '—'}
                  </td>
                  <td className="py-2 text-[var(--text-secondary)]">
                    {rec.last_error ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
