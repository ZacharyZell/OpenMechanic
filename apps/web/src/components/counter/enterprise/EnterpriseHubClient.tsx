'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Download,
  PackageCheck,
  Plus,
  RefreshCw,
  ShieldAlert,
  Truck,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle, Select } from '@/components/ui';
import { useCounterShell } from '@/components/counter/CounterShell';
import {
  CancelTransferModal,
  CreateTransferModal,
} from '@/components/counter/enterprise/EnterpriseTransferModal';
import {
  ApiError,
  enterpriseApi,
  type CreateInterShopTransferBody,
  type EnterpriseRollupPeriodPreset,
  type EnterpriseRollupResponse,
  type InterShopTransferDto,
  type InterShopTransferStatus,
} from '@/lib/api-client';
import {
  ENTERPRISE_VIEW_ROLES,
  TRANSFER_MUTATE_ROLES,
  TRANSFER_STATUS_META,
  computePresetRangeIso,
  extractTransfersList,
  formatIsoCompact,
} from '@/lib/enterprise-format';
import { formatBpsAsPercentBigInt, formatCentsBigInt } from '@/lib/payroll-format';

type PeriodPreset = Exclude<EnterpriseRollupPeriodPreset, 'CUSTOM'>;

export function EnterpriseHubClient() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;

  const canViewEnterprise = Boolean(roleCode && ENTERPRISE_VIEW_ROLES.has(roleCode));
  const canMutateTransfers = Boolean(roleCode && TRANSFER_MUTATE_ROLES.has(roleCode));

  const [preset, setPreset] = useState<PeriodPreset>('30D');
  const [scopeShopId, setScopeShopId] = useState<string>('');
  const [transferFilter, setTransferFilter] = useState<'ALL' | InterShopTransferStatus>(
    'ALL',
  );

  const [rollup, setRollup] = useState<EnterpriseRollupResponse | null>(null);
  const [transfers, setTransfers] = useState<InterShopTransferDto[]>([]);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [cancellingTransfer, setCancellingTransfer] =
    useState<InterShopTransferDto | null>(null);

  const loadEnterprise = useCallback(async () => {
    if (!authChecked) return;
    if (!canViewEnterprise) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const range = computePresetRangeIso(preset);
      const [rollupRes, transfersRes] = await Promise.all([
        enterpriseApi.getRollup({
          from: range.from,
          to: range.to,
          ...(scopeShopId ? { shop_id: scopeShopId } : {}),
        }),
        enterpriseApi.listTransfers(
          scopeShopId ? { shop_id: scopeShopId } : undefined,
        ),
      ]);
      setRollup(rollupRes);
      setTransfers(extractTransfersList(transfersRes));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load multi-location rollup & transfers.',
      );
    } finally {
      setLoading(false);
    }
  }, [authChecked, canViewEnterprise, preset, scopeShopId]);

  useEffect(() => {
    void loadEnterprise();
  }, [loadEnterprise]);

  async function handleExportCsv() {
    const range = computePresetRangeIso(preset);
    const url = enterpriseApi.getRollupCsvUrl({
      from: range.from,
      to: range.to,
      ...(scopeShopId ? { shop_id: scopeShopId } : {}),
    });
    setBusyKey('csv');
    setErrorMsg(null);
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        setErrorMsg(`CSV export failed (${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = `openmechanic-enterprise-rollup-${preset.toLowerCase()}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objectUrl);
      setNoticeMsg(`Downloaded ${preset} multi-location rollup CSV.`);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateTransfer(body: CreateInterShopTransferBody) {
    await enterpriseApi.createTransfer(body);
    await loadEnterprise();
    setNoticeMsg('Inter-shop parts transfer created.');
  }

  async function handleLifecycleAction(
    transfer: InterShopTransferDto,
    action: 'approve' | 'ship' | 'receive',
  ) {
    setBusyKey(`trf:${transfer.id}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (action === 'approve') {
        await enterpriseApi.approveTransfer(transfer.id, {});
      } else if (action === 'ship') {
        await enterpriseApi.shipTransfer(transfer.id, {});
      } else {
        await enterpriseApi.receiveTransfer(transfer.id, {});
      }
      await loadEnterprise();
      setNoticeMsg(
        `Transfer ${transfer.transfer_number} updated (${action}).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : `Unable to ${action} transfer ${transfer.transfer_number}.`,
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmCancel(transferId: string, reason: string) {
    await enterpriseApi.cancelTransfer(transferId, { reason });
    await loadEnterprise();
    setNoticeMsg('Transfer cancelled.');
  }

  const filteredTransfers = useMemo(() => {
    if (transferFilter === 'ALL') return transfers;
    return transfers.filter((t) => t.status === transferFilter);
  }, [transfers, transferFilter]);

  if (!authChecked) {
    return (
      <div className="p-6 text-sm text-[var(--text-muted)]">
        Checking permissions...
      </div>
    );
  }

  if (!canViewEnterprise) {
    return (
      <Card
        density="compact"
        padding="lg"
        data-testid="z68-enterprise-forbidden"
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
              Multi-Location Rollup &amp; Transfers Restricted
            </h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              This workspace is restricted to Owner, Manager, Bookkeeper, and Parts Manager roles. Your current role ({roleCode ?? 'NONE'}) cannot view consolidated cross-location financials.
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

  const consolidated = rollup?.consolidated;
  const authorizedShops = rollup?.authorized_shops ?? [];
  const shopMetrics = rollup?.shops ?? [];

  return (
    <div
      data-testid="z68-enterprise-hub"
      className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
    >
      {/* Header & Controls */}
      <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="min-w-0 flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Building2
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
              Multi-Location Rollup &amp; Transfers
            </h1>
            {consolidated && (
              <Badge variant="accent" size="sm">
                {consolidated.shop_count} Location(s)
              </Badge>
            )}
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Compare location revenue, average ticket, gross profit, effective labor rate, and manage instant inter-shop parts transfers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="Rollup period preset"
            className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-0.5"
          >
            {(['30D', '90D', 'YTD'] as const).map((p) => (
              <Button
                key={p}
                type="button"
                size="compact"
                variant={preset === p ? 'primary' : 'ghost'}
                onClick={() => setPreset(p)}
                data-testid={`enterprise-period-${p}`}
              >
                {p}
              </Button>
            ))}
          </div>

          <div className="min-w-[170px]">
            <Select
              aria-label="Filter by location"
              value={scopeShopId}
              onChange={(e) => setScopeShopId(e.target.value)}
              data-testid="enterprise-shop-scope-select"
            >
              <option value="">All Locations</option>
              {authorizedShops.map((s) => (
                <option key={s.shop_id} value={s.shop_id}>
                  {s.shop_name}
                </option>
              ))}
            </Select>
          </div>

          <Button
            type="button"
            size="compact"
            variant="secondary"
            loading={busyKey === 'csv'}
            onClick={() => void handleExportCsv()}
            leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="enterprise-export-csv-btn"
          >
            Export CSV
          </Button>

          <Button
            type="button"
            size="compact"
            variant="secondary"
            loading={loading}
            onClick={() => void loadEnterprise()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="enterprise-refresh-btn"
          >
            Refresh
          </Button>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          data-testid="enterprise-error-banner"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          data-testid="enterprise-notice-banner"
          className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2.5 text-xs font-semibold"
        >
          {noticeMsg}
        </div>
      )}

      {/* Executive KPI Ribbon (6 Tiles) */}
      <section
        data-testid="z68-kpi-ribbon"
        className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 tabular-nums"
      >
        <Card density="compact" padding="md">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Consolidated Revenue
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] mt-1">
            {formatCentsBigInt(consolidated?.invoiced_total_cents ?? 0)}
          </div>
          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
            {consolidated?.closed_invoice_count ?? 0} closed invoice(s)
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Average Repair Order (Avg Ticket)
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] mt-1">
            {formatCentsBigInt(consolidated?.aro_cents ?? 0)}
          </div>
          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
            {consolidated?.ro_count ?? 0} RO(s) in window
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Gross Profit %
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] mt-1">
            {formatBpsAsPercentBigInt(consolidated?.total_gp_bps ?? 0)}
          </div>
          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
            Parts Margin %: {formatBpsAsPercentBigInt(consolidated?.parts_gp_bps ?? 0)}
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Effective Labor Rate
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] mt-1">
            {formatCentsBigInt(consolidated?.effective_labor_rate_cents ?? 0)}
            <span className="text-xs font-semibold text-[var(--text-secondary)]">/hr</span>
          </div>
          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
            {((consolidated?.labor_billed_hundredths ?? 0) / 100).toFixed(2)} billed hrs
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Tech Efficiency %
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] mt-1">
            {formatBpsAsPercentBigInt(consolidated?.tech_efficiency_bps ?? 0)}
          </div>
          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
            {((consolidated?.tech_flagged_hundredths ?? 0) / 100).toFixed(1)} flagged hrs
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
            Stockroom &amp; Open WIP
          </div>
          <div className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] mt-1">
            {formatCentsBigInt(consolidated?.inventory_value_cents ?? 0)}
          </div>
          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
            WIP: {formatCentsBigInt(consolidated?.open_wip_cents ?? 0)} ({consolidated?.open_wip_count ?? 0})
          </div>
        </Card>
      </section>

      {/* Side-by-Side Shop Benchmarking Cards & Table */}
      <section
        data-testid="z68-shop-benchmark"
        className="flex flex-col gap-3 min-w-0"
      >
        <div
          data-testid="z68-shop-comparison"
          className="grid grid-cols-1 md:grid-cols-2 gap-3 tabular-nums"
        >
          {shopMetrics.map((shop) => (
            <Card
              key={shop.shop_id}
              density="compact"
              padding="md"
              data-testid={`enterprise-shop-card-${shop.shop_id}`}
              className="flex flex-col gap-3 min-w-0"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                      {shop.shop_name}
                    </h2>
                    <Badge variant="neutral" size="sm">
                      {shop.state_code}
                    </Badge>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {shop.closed_invoice_count} closed invoice(s) • {shop.open_wip_count} open WIP RO(s)
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xs text-[var(--text-muted)]">Invoiced</div>
                  <div className="text-base font-extrabold text-[var(--text-primary)]">
                    {formatCentsBigInt(shop.invoiced_total_cents)}
                  </div>
                </div>
              </div>

              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <dt className="text-[var(--text-muted)]">Avg Ticket</dt>
                  <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                    {formatCentsBigInt(shop.aro_cents)}
                  </dd>
                </div>
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <dt className="text-[var(--text-muted)]">Gross Profit / Parts Margin</dt>
                  <dd className="font-bold text-[var(--text-primary)] mt-0.5 flex flex-wrap items-center gap-1">
                    <span>{formatBpsAsPercentBigInt(shop.total_gp_bps)}</span>
                    <span>/</span>
                    <span
                      className={
                        shop.parts_gp_bps < 2000 ? 'text-[var(--urgent-fg)] font-extrabold' : ''
                      }
                    >
                      {formatBpsAsPercentBigInt(shop.parts_gp_bps)}
                    </span>
                    {shop.parts_gp_bps < 2000 && (
                      <Badge variant="urgent" solid size="sm">
                        Low Margin Alert
                      </Badge>
                    )}
                  </dd>
                </div>
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <dt className="text-[var(--text-muted)]">Effective Labor Rate</dt>
                  <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                    {formatCentsBigInt(shop.effective_labor_rate_cents)}/hr •{' '}
                    {formatBpsAsPercentBigInt(shop.tech_efficiency_bps)}
                  </dd>
                </div>
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <dt className="text-[var(--text-muted)]">Open WIP</dt>
                  <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                    {formatCentsBigInt(shop.open_wip_cents)}
                  </dd>
                </div>
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <dt className="text-[var(--text-muted)]">Stockroom Value</dt>
                  <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                    {formatCentsBigInt(shop.inventory_value_cents)} ({shop.inventory_sku_count})
                  </dd>
                </div>
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <dt className="text-[var(--text-muted)]">Open Transfers</dt>
                  <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                    In {shop.inbound_transfers_open_count} / Out {shop.outbound_transfers_open_count}
                  </dd>
                </div>
              </dl>
            </Card>
          ))}
        </div>

        {/* Desktop / Tablet Comparative Table */}
        {shopMetrics.length > 0 && (
          <Card density="compact" padding="md" className="hidden md:block">
            <CardHeader className="mb-2">
              <CardTitle>Location Benchmark Matrix</CardTitle>
            </CardHeader>
            <div
              tabIndex={0}
              role="region"
              aria-label="Shop comparison matrix"
              className="overflow-x-auto rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            >
              <table className="w-full text-xs text-left tabular-nums">
                <thead className="border-b border-[var(--border-strong)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="py-2 pr-3 font-bold">Location</th>
                    <th className="py-2 px-2 font-bold text-right">Invoiced</th>
                    <th className="py-2 px-2 font-bold text-right">Avg Ticket</th>
                    <th className="py-2 px-2 font-bold text-right">Parts Margin %</th>
                    <th className="py-2 px-2 font-bold text-right">Gross Profit %</th>
                    <th className="py-2 px-2 font-bold text-right">Effective Labor Rate ($/hr)</th>
                    <th className="py-2 px-2 font-bold text-right">Tech Eff %</th>
                    <th className="py-2 px-2 font-bold text-right">Open WIP</th>
                    <th className="py-2 pl-2 font-bold text-right">Stock Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {shopMetrics.map((shop) => {
                    const lowPartsMargin = shop.parts_gp_bps < 2000;
                    return (
                    <tr key={shop.shop_id}>
                      <td className="py-2 pr-3 font-bold text-[var(--text-primary)]">
                        {shop.shop_name}
                      </td>
                      <td className="py-2 px-2 text-right font-semibold">
                        {formatCentsBigInt(shop.invoiced_total_cents)}
                      </td>
                      <td className="py-2 px-2 text-right">
                        {formatCentsBigInt(shop.aro_cents)}
                      </td>
                      <td className="py-2 px-2 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <span
                            className={
                              lowPartsMargin
                                ? 'font-extrabold text-[var(--urgent-fg)]'
                                : ''
                            }
                          >
                            {formatBpsAsPercentBigInt(shop.parts_gp_bps)}
                          </span>
                          {lowPartsMargin && (
                            <Badge variant="urgent" solid size="sm">
                              Low Margin Alert
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right">
                        {formatBpsAsPercentBigInt(shop.total_gp_bps)}
                      </td>
                      <td className="py-2 px-2 text-right">
                        {formatCentsBigInt(shop.effective_labor_rate_cents)}
                      </td>
                      <td className="py-2 px-2 text-right">
                        {formatBpsAsPercentBigInt(shop.tech_efficiency_bps)}
                      </td>
                      <td className="py-2 px-2 text-right">
                        {formatCentsBigInt(shop.open_wip_cents)}
                      </td>
                      <td className="py-2 pl-2 text-right font-semibold">
                        {formatCentsBigInt(shop.inventory_value_cents)}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </section>

      {/* Inter-Shop Parts Transfers Queue */}
      <section
        data-testid="z68-transfers-section"
        className="flex flex-col gap-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
              Inter-Shop Parts Transfers ({transfers.length})
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  'ALL',
                  'REQUESTED',
                  'APPROVED',
                  'IN_TRANSIT',
                  'RECEIVED',
                  'CANCELLED',
                ] as const
              ).map((st) => (
                <Button
                  key={st}
                  type="button"
                  size="compact"
                  variant={transferFilter === st ? 'primary' : 'secondary'}
                  onClick={() => setTransferFilter(st)}
                  data-testid={`transfer-filter-${st.toLowerCase()}`}
                >
                  {st === 'ALL' ? 'All' : TRANSFER_STATUS_META[st].label}
                </Button>
              ))}
            </div>
          </div>

          {canMutateTransfers && (
            <Button
              type="button"
              size="compact"
              variant="primary"
              onClick={() => setCreateModalOpen(true)}
              leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="enterprise-new-transfer-btn"
            >
              New Transfer
            </Button>
          )}
        </div>

        {filteredTransfers.length === 0 ? (
          <Card density="compact" padding="lg">
            <p className="text-sm text-[var(--text-muted)]">
              No inter-shop transfers match this filter.
            </p>
          </Card>
        ) : (
          <div className="flex flex-col gap-3">
            {filteredTransfers.map((trf) => {
              const meta = TRANSFER_STATUS_META[trf.status];
              const isBusy = busyKey === `trf:${trf.id}`;

              return (
                <Card
                  key={trf.id}
                  density="compact"
                  padding="md"
                  data-testid={`enterprise-transfer-card-${trf.transfer_number}`}
                  className="flex flex-col gap-3 min-w-0"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="mono-code text-sm font-extrabold text-[var(--text-primary)] px-2 py-0.5 rounded bg-[var(--bg-surface-alt)] border border-[var(--border-strong)]">
                          {trf.transfer_number}
                        </span>
                        <Badge
                          variant={meta.variant}
                          size="sm"
                          data-testid={`transfer-status-badge-${trf.transfer_number}`}
                        >
                          {meta.label}
                        </Badge>
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                          <span>{trf.from_shop_name}</span>
                          <ArrowRight className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                          <span>{trf.to_shop_name}</span>
                        </span>
                      </div>
                      <div className="text-xs text-[var(--text-secondary)] mt-1">
                        Requested: {formatIsoCompact(trf.requested_at)}
                        {trf.shipped_at ? ` • Shipped: ${formatIsoCompact(trf.shipped_at)}` : ''}
                        {trf.received_at ? ` • Received: ${formatIsoCompact(trf.received_at)}` : ''}
                      </div>
                      {trf.notes && (
                        <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                          Note: {trf.notes}
                        </div>
                      )}
                      {trf.cancel_reason && (
                        <div className="text-xs font-semibold text-[var(--urgent-fg)] mt-0.5">
                          Cancel Reason: {trf.cancel_reason}
                        </div>
                      )}
                    </div>

                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-xs text-[var(--text-muted)]">
                        Transfer Cost
                      </div>
                      <div className="text-base font-extrabold text-[var(--text-primary)]">
                        {formatCentsBigInt(trf.total_cost_cents)}
                      </div>
                    </div>
                  </div>

                  {/* Line Items */}
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label={`Transfer ${trf.transfer_number} line items`}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <table className="w-full text-xs text-left tabular-nums">
                      <thead className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                        <tr>
                          <th className="py-1.5 px-2.5 font-bold">SKU &amp; Part</th>
                          <th className="py-1.5 px-2 font-bold text-right">Req</th>
                          <th className="py-1.5 px-2 font-bold text-right">Ship</th>
                          <th className="py-1.5 px-2 font-bold text-right">Recv</th>
                          <th className="py-1.5 px-2 font-bold text-right">Unit Cost</th>
                          <th className="py-1.5 px-2.5 font-bold text-right">Line Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {trf.lines.map((line) => (
                          <tr key={line.id}>
                            <td className="py-1.5 px-2.5">
                              <span className="mono-code font-bold text-[var(--text-primary)]">
                                {line.sku}
                              </span>{' '}
                              <span className="text-[var(--text-secondary)]">
                                — {line.description}
                              </span>
                            </td>
                            <td className="py-1.5 px-2 text-right">{line.qty_requested}</td>
                            <td className="py-1.5 px-2 text-right">{line.qty_shipped}</td>
                            <td className="py-1.5 px-2 text-right">{line.qty_received}</td>
                            <td className="py-1.5 px-2 text-right">
                              {formatCentsBigInt(line.unit_cost_cents)}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-semibold">
                              {formatCentsBigInt(line.line_cost_cents)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Contextual Lifecycle Actions */}
                  {canMutateTransfers &&
                    (trf.status === 'REQUESTED' ||
                      trf.status === 'APPROVED' ||
                      trf.status === 'IN_TRANSIT') && (
                      <div className="flex flex-wrap items-center justify-end gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
                        {(trf.status === 'REQUESTED' ||
                          trf.status === 'APPROVED') && (
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            loading={isBusy}
                            onClick={() => setCancellingTransfer(trf)}
                            leftIcon={<XCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid={`transfer-cancel-btn-${trf.id}`}
                          >
                            Cancel
                          </Button>
                        )}
                        {trf.status === 'REQUESTED' && (
                          <Button
                            type="button"
                            size="compact"
                            variant="primary"
                            loading={isBusy}
                            onClick={() => void handleLifecycleAction(trf, 'approve')}
                            leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid={`transfer-approve-btn-${trf.id}`}
                          >
                            Approve
                          </Button>
                        )}
                        {trf.status === 'APPROVED' && (
                          <Button
                            type="button"
                            size="compact"
                            variant="primary"
                            loading={isBusy}
                            onClick={() => void handleLifecycleAction(trf, 'ship')}
                            leftIcon={<Truck className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid={`transfer-ship-btn-${trf.id}`}
                          >
                            Ship
                          </Button>
                        )}
                        {trf.status === 'IN_TRANSIT' && (
                          <Button
                            type="button"
                            size="compact"
                            variant="pass"
                            loading={isBusy}
                            onClick={() => void handleLifecycleAction(trf, 'receive')}
                            leftIcon={<PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid={`transfer-receive-btn-${trf.id}`}
                          >
                            Receive
                          </Button>
                        )}
                      </div>
                    )}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <CreateTransferModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        shops={authorizedShops}
        onSubmit={handleCreateTransfer}
      />

      <CancelTransferModal
        transfer={cancellingTransfer}
        onClose={() => setCancellingTransfer(null)}
        onConfirm={handleConfirmCancel}
      />
    </div>
  );
}
