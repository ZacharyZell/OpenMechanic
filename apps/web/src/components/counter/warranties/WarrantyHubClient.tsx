'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUpRight,
  Edit3,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { Vendor } from '@openmechanic/contracts';
import { Badge, Button, Card, CardHeader, CardTitle } from '@/components/ui';
import { useCounterShell } from '@/components/counter/CounterShell';
import {
  CoreCreateModal,
  CoreUpdateModal,
  RmaCreateModal,
  RmaUpdateModal,
  SubletModal,
  WarrantyClaimModal,
  WarrantySplitPayModal,
} from '@/components/counter/warranties/WarrantyHubModals';
import {
  ApiError,
  dispatchApi,
  partsApi,
  warrantyHubApi,
  type CoreAgingBucket,
  type DispatchCard,
  type PartsCoreReturnDto,
  type PartsRmaClaimDto,
  type SubletWorkOrderDto,
  type WarrantyClaimDto,
  type WarrantyHubSummaryDto,
} from '@/lib/api-client';
import { formatBpsAsPercentBigInt, formatCentsBigInt } from '@/lib/payroll-format';
import {
  CORE_AGING_META,
  RMA_STATUS_META,
  SUBLET_STATUS_META,
  WARRANTY_STATUS_META,
  extractCoresList,
  extractRmasList,
  extractSubletsList,
  extractWarrantyClaimsList,
} from '@/lib/warranty-format';

type WarrantyTab = 'cores' | 'rmas' | 'warranties' | 'sublets';

export function WarrantyHubClient() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;
  const canMutateCoresRmaSublets = Boolean(roleCode && roleCode !== 'TECH');
  const canMutateWarrantyClaims = Boolean(
    roleCode && roleCode !== 'TECH' && roleCode !== 'PARTS_MANAGER',
  );

  const [activeTab, setActiveTab] = useState<WarrantyTab>('cores');
  const [roFilterId, setRoFilterId] = useState<string>('');
  const [coreAgingFilter, setCoreAgingFilter] = useState<'ALL' | CoreAgingBucket>('ALL');

  const [summary, setSummary] = useState<WarrantyHubSummaryDto | null>(null);
  const [cores, setCores] = useState<PartsCoreReturnDto[]>([]);
  const [rmas, setRmas] = useState<PartsRmaClaimDto[]>([]);
  const [claims, setClaims] = useState<WarrantyClaimDto[]>([]);
  const [sublets, setSublets] = useState<SubletWorkOrderDto[]>([]);
  const [ros, setRos] = useState<DispatchCard[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Modals
  const [createCoreOpen, setCreateCoreOpen] = useState(false);
  const [updatingCore, setUpdatingCore] = useState<PartsCoreReturnDto | null>(null);
  const [createRmaOpen, setCreateRmaOpen] = useState(false);
  const [updatingRma, setUpdatingRma] = useState<PartsRmaClaimDto | null>(null);
  const [warrantyModalOpen, setWarrantyModalOpen] = useState(false);
  const [editingClaim, setEditingClaim] = useState<WarrantyClaimDto | null>(null);
  const [splitPayClaim, setSplitPayClaim] = useState<WarrantyClaimDto | null>(null);
  const [subletModalOpen, setSubletModalOpen] = useState(false);
  const [editingSublet, setEditingSublet] = useState<SubletWorkOrderDto | null>(null);

  // Hydrate initial tab / ro_id query params
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    if (tabParam === 'cores' || tabParam === 'rmas' || tabParam === 'sublets') {
      setActiveTab(tabParam);
    } else if (tabParam === 'warranties' || tabParam === 'claims') {
      setActiveTab('warranties');
    }
    const roParam = params.get('ro_id');
    if (roParam) setRoFilterId(roParam);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const roParam = roFilterId ? { ro_id: roFilterId } : undefined;
      const [sumRes, coresRes, rmasRes, claimsRes, subletsRes, dispatchRes, vendorsRes] =
        await Promise.all([
          warrantyHubApi.getSummary(),
          warrantyHubApi.listCores(roParam),
          warrantyHubApi.listRmas(roParam),
          warrantyHubApi.listWarrantyClaims(roParam),
          warrantyHubApi.listSublets(roParam),
          dispatchApi.list().catch(() => ({ repair_orders: [] as DispatchCard[] })),
          partsApi.listVendors().catch(() => ({ vendors: [] as Vendor[] })),
        ]);
      setSummary(sumRes);
      setCores(extractCoresList(coresRes));
      setRmas(extractRmasList(rmasRes));
      setClaims(extractWarrantyClaimsList(claimsRes));
      setSublets(extractSubletsList(subletsRes));
      setRos(dispatchRes.repair_orders ?? []);
      setVendors(vendorsRes.vendors ?? []);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Warranty, Cores & Sublets Hub.',
      );
    } finally {
      setLoading(false);
    }
  }, [roFilterId]);

  useEffect(() => {
    if (!authChecked) return;
    void loadAll();
  }, [authChecked, loadAll]);

  async function handleSyncCoresFromRo() {
    setBusyKey('sync-cores');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await warrantyHubApi.syncCoresFromRo(
        roFilterId
          ? { ro_id: roFilterId, default_return_window_days: 30 }
          : { default_return_window_days: 30 },
      );
      await loadAll();
      setNoticeMsg(
        `Synced ${res.synced_count} RO core item(s) (${res.skipped_count} already tracked).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to sync cores from ROs.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSyncSubletToRo(sublet: SubletWorkOrderDto) {
    setBusyKey(`sync-sublet:${sublet.id}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await warrantyHubApi.syncSubletToRo(sublet.id, sublet.job_id ? { job_id: sublet.job_id } : {});
      await loadAll();
      setNoticeMsg(`Synced ${sublet.sublet_po_number} onto RO #${sublet.ro_number}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to sync sublet to Repair Order.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  const filteredCores = useMemo(() => {
    if (coreAgingFilter === 'ALL') return cores;
    return cores.filter((c) => c.aging_status === coreAgingFilter);
  }, [cores, coreAgingFilter]);

  return (
    <div
      data-testid="z66-warranty-hub"
      className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
    >
      <div data-testid="warranty-hub-page" className="flex flex-col gap-4 min-w-0">
        {/* Header Bar */}
        <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck
                className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Warranty, Cores &amp; Sublets
              </h1>
              {roFilterId && (
                <Badge variant="accent" size="sm">
                  Filtered by RO
                </Badge>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Track vendor core return aging, defective RMA &amp; warranty labor recovery, extended warranty split billing (`WARRANTY_ESC`), and sublet vendor margins.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {roFilterId && (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                onClick={() => setRoFilterId('')}
              >
                Show All ROs
              </Button>
            )}
            <Button
              type="button"
              size="compact"
              variant="secondary"
              loading={loading}
              onClick={() => void loadAll()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="warranty-hub-refresh-btn"
            >
              Refresh
            </Button>
          </div>
        </section>

        {/* 4-Card KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Core Aging Risk
            </div>
            <div className="text-xl font-extrabold text-[var(--urgent-fg)] mt-0.5">
              {(summary?.overdue_cores_count ?? 0) + (summary?.expiring_cores_count ?? 0)} At Risk
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Unrecovered: {formatCentsBigInt(summary?.unrecovered_core_cents ?? 0)} (
              {summary?.open_cores_count ?? 0} open)
            </div>
          </Card>

          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Open RMA Claims
            </div>
            <div className="text-xl font-extrabold text-[var(--monitor-fg)] mt-0.5">
              {summary?.open_rmas_count ?? 0} Open
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Pending Recovery: {formatCentsBigInt(summary?.unrecovered_rma_cents ?? 0)}
            </div>
          </Card>

          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Warranty Receivables
            </div>
            <div className="text-xl font-extrabold text-[var(--accent-primary)] mt-0.5">
              {formatCentsBigInt(summary?.warranty_receivable_cents ?? 0)}
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              {summary?.pending_warranty_claims_count ?? 0} awaiting WARRANTY_ESC split
            </div>
          </Card>

          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Active Sublet POs
            </div>
            <div className="text-xl font-extrabold text-[var(--pass-fg)] mt-0.5">
              {summary?.active_sublets_count ?? 0} Active
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Avg GP: {formatBpsAsPercentBigInt(summary?.avg_sublet_gp_bps ?? 0)}
            </div>
          </Card>
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="warranty-hub-error"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg(null)} className="underline cursor-pointer">
              Dismiss
            </button>
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="warranty-hub-notice"
            className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{noticeMsg}</span>
            <button type="button" onClick={() => setNoticeMsg(null)} className="underline cursor-pointer">
              Dismiss
            </button>
          </div>
        )}

        {/* 4 Workspace Tabs */}
        <div
          role="tablist"
          aria-label="Warranty, Cores and Sublets tabs"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2"
        >
          {[
            { id: 'cores' as const, label: `Parts Cores & Aging (${cores.length})`, testId: 'warranties-tab-cores' },
            { id: 'rmas' as const, label: `Defective RMAs & Labor (${rmas.length})`, testId: 'warranties-tab-rmas' },
            { id: 'warranties' as const, label: `Extended Warranty & Split (${claims.length})`, testId: 'warranties-tab-claims' },
            { id: 'sublets' as const, label: `Sublet Work Orders (${sublets.length})`, testId: 'warranties-tab-sublets' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              data-testid={tab.testId}
              className={[
                'min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors',
                activeTab === tab.id
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                  : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* TAB 1: Parts Cores & Aging */}
        {activeTab === 'cores' && (
          <section className="flex flex-col gap-3 min-w-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(['ALL', 'OVERDUE', 'EXPIRING_7D', 'OPEN', 'CREDITED'] as const).map((bucket) => (
                  <Button
                    key={bucket}
                    type="button"
                    size="compact"
                    variant={coreAgingFilter === bucket ? 'primary' : 'secondary'}
                    onClick={() => setCoreAgingFilter(bucket)}
                  >
                    {bucket === 'ALL' ? 'All Cores' : CORE_AGING_META[bucket].label}
                  </Button>
                ))}
              </div>

              {canMutateCoresRmaSublets && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    loading={busyKey === 'sync-cores'}
                    onClick={() => void handleSyncCoresFromRo()}
                    leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="sync-cores-from-ro-btn"
                  >
                    Sync Cores from ROs
                  </Button>
                  <Button
                    type="button"
                    size="compact"
                    variant="primary"
                    onClick={() => setCreateCoreOpen(true)}
                    leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="new-core-return-btn"
                  >
                    Log Core Return
                  </Button>
                </div>
              )}
            </div>

            {filteredCores.length === 0 ? (
              <Card density="compact" padding="md" className="text-xs text-[var(--text-muted)]">
                No parts core return records match the selected filter.
              </Card>
            ) : (
              <>
                <div className="flex flex-col gap-2 sm:hidden">
                  {filteredCores.map((core) => {
                    const aMeta = CORE_AGING_META[core.aging_status];
                    return (
                      <Card key={core.id} density="compact" padding="sm" className="flex flex-col gap-2 text-xs tabular-nums">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-[var(--text-primary)]">{core.part_description}</div>
                            <div className="text-[11px] text-[var(--text-secondary)]">
                              {core.part_sku ? `${core.part_sku} · ` : ''}
                              {core.ro_number ? `RO #${core.ro_number}` : 'Unlinked'} · {core.vendor_name ?? 'No Vendor'}
                            </div>
                          </div>
                          <Badge variant={aMeta.variant} size="sm">
                            {aMeta.label}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap justify-between gap-2 text-[var(--text-secondary)]">
                          <span>Deadline: {core.return_deadline_date} ({core.days_remaining}d)</span>
                          <span>Cust {formatCentsBigInt(core.customer_core_cents)} · Vend {formatCentsBigInt(core.vendor_core_cents)}</span>
                        </div>
                        {canMutateCoresRmaSublets && (
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            onClick={() => setUpdatingCore(core)}
                            data-testid={`core-update-btn-${core.id}`}
                          >
                            Update / Credit
                          </Button>
                        )}
                      </Card>
                    );
                  })}
                </div>

                <Card density="compact" padding="none" className="hidden sm:block overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                          <th className="py-2.5 px-3">Part &amp; SKU</th>
                          <th className="py-2.5 px-3">RO / Vendor</th>
                          <th className="py-2.5 px-3">Deadline &amp; Aging</th>
                          <th className="py-2.5 px-3 text-right">Customer Core</th>
                          <th className="py-2.5 px-3 text-right">Vendor Core</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                        {filteredCores.map((core) => {
                          const aMeta = CORE_AGING_META[core.aging_status];
                          return (
                            <tr key={core.id} data-testid={`core-row-${core.id}`}>
                              <td className="py-2 px-3">
                                <div className="font-bold text-[var(--text-primary)]">{core.part_description}</div>
                                {core.part_sku && (
                                  <div className="mono-code text-[11px] text-[var(--text-muted)]">{core.part_sku}</div>
                                )}
                              </td>
                              <td className="py-2 px-3">
                                <div>
                                  {core.ro_id && core.ro_number ? (
                                    <Link href={`/counter/ro/${core.ro_id}`} className="underline font-semibold">
                                      RO #{core.ro_number}
                                    </Link>
                                  ) : (
                                    'Unlinked'
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--text-secondary)]">{core.vendor_name ?? 'No Vendor'}</div>
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span>{core.return_deadline_date}</span>
                                  <Badge variant={aMeta.variant} size="sm">
                                    {aMeta.label}
                                  </Badge>
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">{core.days_remaining}d remaining</div>
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                {formatCentsBigInt(core.customer_core_cents)}
                              </td>
                              <td className="py-2 px-3 text-right font-semibold whitespace-nowrap">
                                {formatCentsBigInt(core.vendor_core_cents)}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <Badge variant="neutral" size="sm">
                                  {core.status.replace(/_/g, ' ')}
                                </Badge>
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                {canMutateCoresRmaSublets && (
                                  <Button
                                    type="button"
                                    size="compact"
                                    variant="secondary"
                                    onClick={() => setUpdatingCore(core)}
                                    data-testid={`core-update-btn-${core.id}`}
                                  >
                                    Update / Credit
                                  </Button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </>
            )}
          </section>
        )}

        {/* TAB 2: Defective RMAs & Labor Claims */}
        {activeTab === 'rmas' && (
          <section className="flex flex-col gap-3 min-w-0">
            <div className="flex justify-end">
              {canMutateCoresRmaSublets && (
                <Button
                  type="button"
                  size="compact"
                  variant="primary"
                  onClick={() => setCreateRmaOpen(true)}
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="new-rma-claim-btn"
                >
                  New RMA Claim
                </Button>
              )}
            </div>

            {rmas.length === 0 ? (
              <Card density="compact" padding="md" className="text-xs text-[var(--text-muted)]">
                No vendor RMA or defective labor claims logged yet.
              </Card>
            ) : (
              <div className="flex flex-col gap-2.5">
                {rmas.map((rma) => {
                  const sMeta = RMA_STATUS_META[rma.status];
                  return (
                    <Card
                      key={rma.id}
                      density="compact"
                      padding="md"
                      data-testid={`rma-card-${rma.id}`}
                      className="flex flex-col gap-2 text-xs tabular-nums"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="accent" mono size="sm">
                              {rma.claim_number}
                            </Badge>
                            <Badge variant={sMeta.variant} size="sm">
                              {sMeta.label}
                            </Badge>
                            <Badge variant="outline" size="sm">
                              {rma.claim_type.replace(/_/g, ' ')}
                            </Badge>
                          </div>
                          <div className="text-sm font-bold text-[var(--text-primary)] mt-1">
                            {rma.part_description} · {rma.vendor_name}
                          </div>
                          <div className="text-[var(--text-secondary)]">
                            Reason: {rma.failure_reason}
                            {rma.original_ro_number ? ` · RO #${rma.original_ro_number}` : ''}
                          </div>
                        </div>

                        {canMutateCoresRmaSublets && (
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            onClick={() => setUpdatingRma(rma)}
                            data-testid={`rma-update-btn-${rma.id}`}
                          >
                            Reconcile Credit
                          </Button>
                        )}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Parts + Labor Claim</div>
                          <div className="font-bold">
                            {formatCentsBigInt(rma.total_claim_cents)} ({formatCentsBigInt(rma.parts_claim_cents)} +{' '}
                            {formatCentsBigInt(rma.labor_claim_cents)})
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Credited</div>
                          <div className="font-bold text-[var(--pass-fg)]">
                            {formatCentsBigInt(rma.credited_cents)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Variance</div>
                          <div className="font-bold">{formatCentsBigInt(rma.variance_cents)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Recovery</div>
                          <div className="font-bold">{formatBpsAsPercentBigInt(rma.recovery_bps)}</div>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 3: Extended Warranty Claims & Split Billing */}
        {activeTab === 'warranties' && (
          <section className="flex flex-col gap-3 min-w-0">
            <div className="flex justify-end">
              {canMutateWarrantyClaims && (
                <Button
                  type="button"
                  size="compact"
                  variant="primary"
                  onClick={() => {
                    setEditingClaim(null);
                    setWarrantyModalOpen(true);
                  }}
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="new-warranty-claim-btn"
                >
                  New Warranty Claim
                </Button>
              )}
            </div>

            {claims.length === 0 ? (
              <Card density="compact" padding="md" className="text-xs text-[var(--text-muted)]">
                No extended warranty claims tracked yet.
              </Card>
            ) : (
              <div className="flex flex-col gap-3">
                {claims.map((claim) => {
                  const sMeta = WARRANTY_STATUS_META[claim.status];
                  const canSplitPay =
                    canMutateWarrantyClaims &&
                    Boolean(claim.invoice_id) &&
                    claim.invoice_balance_due_cents > 0 &&
                    claim.status !== 'SPLIT_PAID' &&
                    claim.status !== 'DENIED' &&
                    claim.status !== 'CLOSED';
                  return (
                    <Card
                      key={claim.id}
                      density="compact"
                      padding="md"
                      data-testid="z66-warranty-split-card"
                      className="flex flex-col gap-3 text-xs tabular-nums"
                    >
                      <CardHeader className="mb-0">
                        <div className="min-w-0 flex flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-extrabold text-[var(--text-primary)]">
                              {claim.provider_name}
                            </span>
                            <Badge variant="outline" mono size="sm">
                              Contract {claim.contract_number}
                            </Badge>
                            {claim.claim_number && (
                              <Badge variant="neutral" mono size="sm">
                                Claim {claim.claim_number}
                              </Badge>
                            )}
                            <Badge variant={sMeta.variant} size="sm">
                              {sMeta.label}
                            </Badge>
                          </div>
                          <div className="text-[var(--text-secondary)]">
                            <Link href={`/counter/ro/${claim.ro_id}`} className="underline font-semibold">
                              RO #{claim.ro_number}
                            </Link>{' '}
                            · {claim.customer_name} · {claim.vehicle_label}
                            {claim.adjuster_name ? ` · Adjuster: ${claim.adjuster_name}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {canMutateWarrantyClaims && claim.status !== 'SPLIT_PAID' && (
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              onClick={() => {
                                setEditingClaim(claim);
                                setWarrantyModalOpen(true);
                              }}
                              leftIcon={<Edit3 className="h-3.5 w-3.5" aria-hidden="true" />}
                            >
                              Edit Claim
                            </Button>
                          )}
                          {canSplitPay && (
                            <Button
                              type="button"
                              size="compact"
                              variant="pass"
                              onClick={() => setSplitPayClaim(claim)}
                              leftIcon={<Receipt className="h-3.5 w-3.5" aria-hidden="true" />}
                              data-testid={`post-warranty-split-pay-btn-${claim.id}`}
                            >
                              Post Split Payment (WARRANTY_ESC)
                            </Button>
                          )}
                        </div>
                      </CardHeader>

                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Authorized Total</div>
                          <div className="font-bold">
                            {formatCentsBigInt(claim.authorized_total_cents)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Deductible</div>
                          <div className="font-bold">{formatCentsBigInt(claim.deductible_cents)}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Invoice Total / Due</div>
                          <div className="font-bold">
                            {formatCentsBigInt(claim.invoice_grand_total_cents)} (Due{' '}
                            {formatCentsBigInt(claim.invoice_balance_due_cents)})
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Warranty (WARRANTY_ESC)</div>
                          <div className="font-extrabold text-[var(--pass-fg)]">
                            {formatCentsBigInt(claim.warranty_payable_cents)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-muted)]">Customer Responsibility</div>
                          <div className="font-extrabold text-[var(--accent-primary)]">
                            {formatCentsBigInt(claim.customer_responsibility_cents)}
                          </div>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 4: Sublet Work Orders */}
        {activeTab === 'sublets' && (
          <section className="flex flex-col gap-3 min-w-0">
            <div className="flex justify-end">
              {canMutateCoresRmaSublets && (
                <Button
                  type="button"
                  size="compact"
                  variant="primary"
                  onClick={() => {
                    setEditingSublet(null);
                    setSubletModalOpen(true);
                  }}
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="new-sublet-btn"
                >
                  New Sublet PO
                </Button>
              )}
            </div>

            {sublets.length === 0 ? (
              <Card density="compact" padding="md" className="text-xs text-[var(--text-muted)]">
                No sublet vendor work orders created yet.
              </Card>
            ) : (
              <div className="flex flex-col gap-2.5">
                {sublets.map((sub) => {
                  const sMeta = SUBLET_STATUS_META[sub.status];
                  return (
                    <Card
                      key={sub.id}
                      density="compact"
                      padding="md"
                      data-testid={`sublet-card-${sub.id}`}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs tabular-nums"
                    >
                      <div className="min-w-0 flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="accent" mono size="sm">
                            {sub.sublet_po_number}
                          </Badge>
                          <Badge variant={sMeta.variant} size="sm">
                            {sMeta.label}
                          </Badge>
                          <Badge variant="outline" size="sm">
                            {sub.category.replace(/_/g, ' ')}
                          </Badge>
                          <Badge variant={sub.meets_gp_floor ? 'pass' : 'monitor'} size="sm">
                            {!sub.meets_gp_floor && (
                              <AlertTriangle className="h-3 w-3 mr-1" aria-hidden="true" />
                            )}
                            GP {formatBpsAsPercentBigInt(sub.gp_bps)}
                          </Badge>
                        </div>
                        <div className="text-sm font-bold text-[var(--text-primary)]">
                          {sub.description} · {sub.vendor_name}
                        </div>
                        <div className="text-[var(--text-secondary)]">
                          <Link href={`/counter/ro/${sub.ro_id}`} className="underline font-semibold">
                            RO #{sub.ro_number}
                          </Link>{' '}
                          · Vendor Cost {formatCentsBigInt(sub.vendor_cost_cents)} · Customer Price{' '}
                          {formatCentsBigInt(sub.customer_price_cents)} · Profit{' '}
                          <strong>{formatCentsBigInt(sub.profit_cents)}</strong>
                        </div>
                      </div>

                      {canMutateCoresRmaSublets && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            onClick={() => {
                              setEditingSublet(sub);
                              setSubletModalOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            size="compact"
                            variant="primary"
                            loading={busyKey === `sync-sublet:${sub.id}`}
                            onClick={() => void handleSyncSubletToRo(sub)}
                            leftIcon={<Wrench className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid={`sublet-sync-ro-btn-${sub.id}`}
                          >
                            {sub.ro_line_item_id ? 'Re-Sync to RO' : 'Sync to RO'}
                          </Button>
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Modals */}
      <CoreCreateModal
        open={createCoreOpen}
        onClose={() => setCreateCoreOpen(false)}
        ros={ros}
        vendors={vendors}
        defaultRoId={roFilterId || undefined}
        onSubmit={async (body) => {
          await warrantyHubApi.createCore(body);
          await loadAll();
          setNoticeMsg('Logged new parts core return.');
        }}
      />

      <CoreUpdateModal
        open={Boolean(updatingCore)}
        onClose={() => setUpdatingCore(null)}
        core={updatingCore}
        onSubmit={async (id, body) => {
          await warrantyHubApi.patchCore(id, body);
          await loadAll();
          setNoticeMsg('Updated core return ledger.');
        }}
      />

      <RmaCreateModal
        open={createRmaOpen}
        onClose={() => setCreateRmaOpen(false)}
        ros={ros}
        vendors={vendors}
        defaultRoId={roFilterId || undefined}
        onSubmit={async (body) => {
          await warrantyHubApi.createRma(body);
          await loadAll();
          setNoticeMsg('Submitted defective RMA / warranty labor claim.');
        }}
      />

      <RmaUpdateModal
        open={Boolean(updatingRma)}
        onClose={() => setUpdatingRma(null)}
        rma={updatingRma}
        onSubmit={async (id, body) => {
          await warrantyHubApi.patchRma(id, body);
          await loadAll();
          setNoticeMsg('Reconciled RMA vendor credit.');
        }}
      />

      <WarrantyClaimModal
        open={warrantyModalOpen}
        onClose={() => {
          setWarrantyModalOpen(false);
          setEditingClaim(null);
        }}
        ros={ros}
        editingClaim={editingClaim}
        defaultRoId={roFilterId || undefined}
        onCreate={async (body) => {
          await warrantyHubApi.createWarrantyClaim(body);
          await loadAll();
          setNoticeMsg('Extended warranty claim created.');
        }}
        onPatch={async (id, body) => {
          await warrantyHubApi.patchWarrantyClaim(id, body);
          await loadAll();
          setNoticeMsg('Extended warranty claim updated.');
        }}
      />

      <WarrantySplitPayModal
        open={Boolean(splitPayClaim)}
        onClose={() => setSplitPayClaim(null)}
        claim={splitPayClaim}
        onSubmit={async (claimId, body, idempotencyKey) => {
          await warrantyHubApi.splitPayWarrantyClaim(claimId, body, idempotencyKey);
          await loadAll();
          setNoticeMsg('Posted WARRANTY_ESC warranty split payment.');
        }}
      />

      <SubletModal
        open={subletModalOpen}
        onClose={() => {
          setSubletModalOpen(false);
          setEditingSublet(null);
        }}
        ros={ros}
        vendors={vendors}
        editingSublet={editingSublet}
        defaultRoId={roFilterId || undefined}
        onCreate={async (body) => {
          await warrantyHubApi.createSublet(body);
          await loadAll();
          setNoticeMsg('Sublet work order created.');
        }}
        onPatch={async (id, body) => {
          await warrantyHubApi.patchSublet(id, body);
          await loadAll();
          setNoticeMsg('Sublet work order updated.');
        }}
      />
    </div>
  );
}
