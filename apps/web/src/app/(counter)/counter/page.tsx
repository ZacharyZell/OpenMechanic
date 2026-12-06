'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Clock,
  DollarSign,
  FilterX,
  KeyRound,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Table as TableIcon,
  Wrench,
} from 'lucide-react';
import type { DispatchStage, RoLaneStatus } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  Input,
  VehicleStatusBadge,
  resolveDispatchVisualState,
} from '@/components/ui';
import {
  ApiConflictError,
  ApiError,
  apiFetch,
  formatCents,
  getEventsStreamUrl,
  roApi,
} from '@/lib/api-client';
import {
  ACTIVE_DISPATCH_LANES,
  ALL_DISPATCH_LANES,
  LANE_META,
  normalizeDispatchCards,
  type NormalizedDispatchCard,
} from '@/components/counter/ro-types';
import { useCounterShell } from '@/components/counter/CounterShell';
import { OnboardingBanner } from '@/components/counter/OnboardingBanner';

export default function DispatchBoardPage() {
  const { intakeLabel } = useCounterShell();
  const [cards, setCards] = useState<NormalizedDispatchCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionAlert, setActionAlert] = useState<{
    message: string;
    roId?: string;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [waitersOnly, setWaitersOnly] = useState(false);
  const [selectedTech, setSelectedTech] = useState('ALL');
  const [selectedLaneFilter, setSelectedLaneFilter] = useState<string>('ALL');
  const [showClosed, setShowClosed] = useState(false);
  const [viewMode, setViewMode] = useState<'kanban' | 'table'>('kanban');
  const [openWipCents, setOpenWipCents] = useState<number | null>(null);
  const [pendingKioskCount, setPendingKioskCount] = useState(0);
  const [sseStatus, setSseStatus] = useState<'connecting' | 'live' | 'offline'>(
    'connecting',
  );
  const [movingRoId, setMovingRoId] = useState<string | null>(null);
  const [draggedCardId, setDraggedCardId] = useState<string | null>(null);
  const [dragOverLane, setDragOverLane] = useState<RoLaneStatus | null>(null);
  const [macroFilter, setMacroFilter] = useState<'ALL' | DispatchStage>('ALL');

  useEffect(() => {
    try {
      const saved = localStorage.getItem('om_dispatch_view_mode');
      if (saved === 'table' || saved === 'kanban') {
        setViewMode(saved);
      }
    } catch {
      // Ignore storage failures
    }
  }, []);

  function updateViewMode(nextMode: 'kanban' | 'table') {
    setViewMode(nextMode);
    try {
      localStorage.setItem('om_dispatch_view_mode', nextMode);
    } catch {
      // Ignore storage failures
    }
  }

  const loadDispatch = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<unknown>('/v1/dispatch');
      const normalized = normalizeDispatchCards(res);
      setCards(normalized);
      if (res && typeof res === 'object') {
        const rec = res as Record<string, unknown>;
        if (typeof rec.open_wip_cents === 'number') {
          setOpenWipCents(rec.open_wip_cents);
        } else {
          setOpenWipCents(
            normalized
              .filter((c) => !['CLOSED', 'VOIDED'].includes(c.lane_status))
              .reduce((sum, c) => sum + c.subtotal_cents, 0),
          );
        }
        if (typeof rec.pending_kiosk_dropoffs_count === 'number') {
          setPendingKioskCount(rec.pending_kiosk_dropoffs_count);
        } else if (Array.isArray(rec.pending_kiosk_dropoffs)) {
          setPendingKioskCount(rec.pending_kiosk_dropoffs.length);
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setErrorMsg('Sign in on the home screen to view the live Dispatch Board.');
      } else {
        setErrorMsg(
          err instanceof ApiError ? err.message : 'Unable to load dispatch board.',
        );
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDispatch(false);
  }, [loadDispatch]);

  // Live SSE updates across bay, portal, parts, and counter
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void loadDispatch(true);
      }, 200);
    };

    const source = new EventSource(getEventsStreamUrl(), {
      withCredentials: true,
    });

    source.onopen = () => setSseStatus('live');
    source.onerror = () => setSseStatus('offline');

    const eventNames = [
      'ro.created',
      'ro.updated',
      'ro.lane_changed',
      'dvi.submitted',
      'dvi.media_synced',
      'po.parts_received',
      'portal.customer_authorized',
      'tech.timer_changed',
      'invoice.finalized',
    ];
    for (const evt of eventNames) {
      source.addEventListener(evt, scheduleRefresh);
    }
    source.onmessage = scheduleRefresh;

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      source.close();
    };
  }, [loadDispatch]);

  const techOptions = useMemo(() => {
    const names = new Set<string>();
    for (const c of cards) {
      if (c.lead_tech_name) names.add(c.lead_tech_name);
    }
    return Array.from(names).sort();
  }, [cards]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    waitersOnly ||
    selectedTech !== 'ALL' ||
    selectedLaneFilter !== 'ALL';

  const macroCounts = useMemo(() => {
    const counts = {
      TO_START: 0,
      WAITING_PARTS: 0,
      PARTS_LATE: 0,
      IN_PROGRESS: 0,
      FINISHED: 0,
    };
    for (const card of cards) {
      if (
        !showClosed &&
        (card.lane_status === 'INVOICED' ||
          card.lane_status === 'CLOSED' ||
          card.lane_status === 'VOIDED')
      ) {
        continue;
      }
      const desc = resolveDispatchVisualState(
        card.dispatch_stage,
        card.lane_status,
        card.parts_eta_summary,
      );
      if (desc.stage === 'TO_START') counts.TO_START += 1;
      if (desc.stage === 'WAITING_PARTS') counts.WAITING_PARTS += 1;
      if (desc.key === 'PARTS_LATE') counts.PARTS_LATE += 1;
      if (desc.stage === 'IN_PROGRESS') counts.IN_PROGRESS += 1;
      if (desc.stage === 'FINISHED') counts.FINISHED += 1;
    }
    return counts;
  }, [cards, showClosed]);

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((card) => {
      if (!showClosed && (card.lane_status === 'INVOICED' || card.lane_status === 'CLOSED' || card.lane_status === 'VOIDED')) {
        if (selectedLaneFilter !== card.lane_status) return false;
      }
      if (selectedLaneFilter !== 'ALL' && card.lane_status !== selectedLaneFilter) {
        return false;
      }
      if (macroFilter !== 'ALL') {
        const desc = resolveDispatchVisualState(
          card.dispatch_stage,
          card.lane_status,
          card.parts_eta_summary,
        );
        if (desc.stage !== macroFilter) return false;
      }
      if (waitersOnly && !card.is_waiter) return false;
      if (selectedTech !== 'ALL' && card.lead_tech_name !== selectedTech) return false;
      if (q) {
        const hay = [
          `#${card.ro_number}`,
          String(card.ro_number),
          card.customer_name,
          card.vehicle_label,
          card.vin ?? '',
          card.license_plate ?? '',
          card.key_tag ?? '',
          card.bay_label ?? '',
          card.customer_concern ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [cards, showClosed, selectedLaneFilter, macroFilter, waitersOnly, selectedTech, searchQuery]);

  const visibleLanes = useMemo(() => {
    if (selectedLaneFilter !== 'ALL') {
      return [selectedLaneFilter as RoLaneStatus];
    }
    return showClosed ? ALL_DISPATCH_LANES : ACTIVE_DISPATCH_LANES;
  }, [selectedLaneFilter, showClosed]);

  function clearAllFilters() {
    setSearchQuery('');
    setWaitersOnly(false);
    setSelectedTech('ALL');
    setSelectedLaneFilter('ALL');
    setMacroFilter('ALL');
  }

  async function handleMoveLane(card: NormalizedDispatchCard, targetLane: RoLaneStatus) {
    if (targetLane === card.lane_status) return;
    setMovingRoId(card.id);
    setActionAlert(null);
    try {
      await roApi.update(card.id, {
        expected_version: card.version,
        lane_status: targetLane,
      });
      await loadDispatch(true);
    } catch (err) {
      if (err instanceof ApiConflictError) {
        setActionAlert({
          message: `RO #${card.ro_number} was modified elsewhere. Board refreshed.`,
          roId: card.id,
        });
        await loadDispatch(true);
      } else if (err instanceof ApiError) {
        setActionAlert({
          message: `RO #${card.ro_number}: ${err.message}`,
          roId: card.id,
        });
      } else {
        setActionAlert({
          message: `Failed to move RO #${card.ro_number} to ${LANE_META[targetLane].label}.`,
          roId: card.id,
        });
      }
    } finally {
      setMovingRoId(null);
    }
  }

  return (
    <div className="flex flex-col gap-3 min-w-0">
      <OnboardingBanner />
      {/* Header & Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            Cars in Shop
          </h1>
          <Badge
            variant={sseStatus === 'live' ? 'pass' : sseStatus === 'connecting' ? 'monitor' : 'neutral'}
            size="sm"
          >
            <span
              className={[
                'h-2 w-2 rounded-full shrink-0',
                sseStatus === 'live'
                  ? 'bg-emerald-500'
                  : sseStatus === 'connecting'
                    ? 'bg-amber-500'
                    : 'bg-slate-400',
              ].join(' ')}
              aria-hidden="true"
            />
            <span>
              {sseStatus === 'live'
                ? 'Live'
                : sseStatus === 'connecting'
                  ? 'Connecting'
                  : 'Offline'}
            </span>
          </Badge>
          <span className="text-xs text-[var(--text-muted)] tabular-nums">
            {filteredCards.length} RO{filteredCards.length === 1 ? '' : 's'} shown
          </span>
          {openWipCents !== null && (
            <span
              data-testid="z70-open-wip-card"
              title="Open estimates and active repairs not yet invoiced"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] tabular-nums"
            >
              <DollarSign className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
              <span>Open WIP on Floor:</span>
              <strong>{formatCents(openWipCents)}</strong>
            </span>
          )}
          {pendingKioskCount > 0 && (
            <Link
              href="/counter/loaners?tab=kiosk"
              data-testid="z70-night-drop-chip"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] text-xs font-bold hover:opacity-90"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Night-Drop Keys Waiting ({pendingKioskCount})</span>
            </Link>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => updateViewMode('kanban')}
              aria-pressed={viewMode === 'kanban'}
              className={[
                'inline-flex items-center gap-1.5 min-h-[30px] px-2.5 rounded-md text-xs font-semibold cursor-pointer',
                viewMode === 'kanban'
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Kanban</span>
            </button>
            <button
              type="button"
              onClick={() => updateViewMode('table')}
              aria-pressed={viewMode === 'table'}
              className={[
                'inline-flex items-center gap-1.5 min-h-[30px] px-2.5 rounded-md text-xs font-semibold cursor-pointer',
                viewMode === 'table'
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              <TableIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Table</span>
            </button>
          </div>

          <Link
            href="/counter/closeout"
            data-testid="dispatch-open-closeout-link"
            className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5"
          >
            <span>Daily Closeout &amp; Deposits →</span>
          </Link>

          <Button
            variant="secondary"
            size="compact"
            onClick={() => void loadDispatch(false)}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Z34: Plain-English Quick Actions Bar */}
      <div
        data-testid="z34-quick-actions"
        className="grid grid-cols-2 lg:grid-cols-4 gap-2"
      >
        <Link
          href="/counter/schedule"
          className="min-h-[40px] px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-bold inline-flex items-center justify-center gap-1.5 hover:bg-[var(--bg-surface-alt)]"
        >
          <span>Book Appointment</span>
        </Link>
        <Link
          href="/counter/customers"
          className="min-h-[40px] px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-bold inline-flex items-center justify-center gap-1.5 hover:bg-[var(--bg-surface-alt)]"
        >
          <span>Look Up Customer</span>
        </Link>
        <Link
          href="/counter/parts"
          className="min-h-[40px] px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-bold inline-flex items-center justify-center gap-1.5 hover:bg-[var(--bg-surface-alt)]"
        >
          <span>Order &amp; Receive Parts</span>
        </Link>
        <Link
          href="/counter/settings?tab=bay_qr"
          className="min-h-[40px] px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-xs font-bold inline-flex items-center justify-center gap-1.5 hover:bg-[var(--bg-surface-alt)]"
        >
          <span>Bay Tablet QR Code</span>
        </Link>
      </div>

      {/* Z37: WCAG 2.2 4-State Macro-Status Shop Floor Summary Strip */}
      <div
        data-testid="dispatch-summary-strip"
        className="grid grid-cols-2 md:grid-cols-4 gap-2"
      >
        {(
          [
            {
              stage: 'TO_START' as const,
              label: 'To Start',
              count: macroCounts.TO_START,
              sub: 'Check-In / Estimating',
              badgeClass: 'dispatch-card-tostart',
            },
            {
              stage: 'WAITING_PARTS' as const,
              label: 'Waiting on Parts',
              count: macroCounts.WAITING_PARTS,
              sub:
                macroCounts.PARTS_LATE > 0
                  ? `${macroCounts.PARTS_LATE} Late / Overdue`
                  : 'Parts En Route',
              badgeClass:
                macroCounts.PARTS_LATE > 0
                  ? 'dispatch-card-partslate'
                  : 'dispatch-card-waitparts',
            },
            {
              stage: 'IN_PROGRESS' as const,
              label: 'In Progress',
              count: macroCounts.IN_PROGRESS,
              sub: 'In Bay / Road Test',
              badgeClass: 'dispatch-card-inprogress',
            },
            {
              stage: 'FINISHED' as const,
              label: 'Finished',
              count: macroCounts.FINISHED,
              sub: 'Ready for Pickup',
              badgeClass: 'dispatch-card-finished',
            },
          ] as const
        ).map((item) => {
          const active = macroFilter === item.stage;
          return (
            <button
              key={item.stage}
              type="button"
              onClick={() =>
                setMacroFilter((prev) =>
                  prev === item.stage ? 'ALL' : item.stage,
                )
              }
              aria-pressed={active}
              data-testid={`dispatch-filter-${item.stage}`}
              className={[
                item.badgeClass,
                'rounded-lg border px-3 py-2 text-left transition-all cursor-pointer flex items-center justify-between gap-2',
                active
                  ? 'ring-2 ring-[var(--accent-solid)] border-[var(--accent-solid)]'
                  : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]',
              ].join(' ')}
            >
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                  {item.label}
                </div>
                <div className="text-xs font-medium text-[var(--text-secondary)] truncate">
                  {item.sub}
                </div>
              </div>
              <span className="tabular-nums text-lg font-black text-[var(--text-primary)] shrink-0">
                {item.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filter Strip */}
      <Card density="compact" padding="sm" className="flex flex-col gap-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
          <div className="lg:col-span-5">
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search RO #, customer, VIN, plate, key tag, concern..."
              aria-label="Filter repair orders"
              leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
            />
          </div>

          <div className="lg:col-span-2">
            <select
              value={selectedLaneFilter}
              onChange={(e) => setSelectedLaneFilter(e.target.value)}
              aria-label="Filter by lane"
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)]"
            >
              <option value="ALL">All Active Lanes</option>
              {ALL_DISPATCH_LANES.map((lane) => (
                <option key={lane} value={lane}>
                  {LANE_META[lane].label}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={selectedTech}
              onChange={(e) => setSelectedTech(e.target.value)}
              aria-label="Filter by technician"
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-sm text-[var(--text-primary)]"
            >
              <option value="ALL">All Techs</option>
              {techOptions.map((tech) => (
                <option key={tech} value={tech}>
                  {tech}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setWaitersOnly((prev) => !prev)}
              aria-pressed={waitersOnly}
              className={[
                'min-h-[36px] px-3 rounded-lg border text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5',
                waitersOnly
                  ? 'bg-[var(--monitor-solid)] text-[var(--monitor-solid-fg)] border-[var(--monitor-solid)]'
                  : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-strong)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Waiters Only</span>
            </button>

            <button
              type="button"
              onClick={() => setShowClosed((prev) => !prev)}
              aria-pressed={showClosed}
              className={[
                'min-h-[36px] px-3 rounded-lg border text-xs font-semibold cursor-pointer',
                showClosed
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                  : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              {showClosed ? 'Hiding Voided Only' : '+ Invoiced / Closed'}
            </button>
          </div>
        </div>
      </Card>

      {/* Action / BAR Error Banner */}
      {actionAlert && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-medium"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionAlert.message}</span>
          </div>
          <div className="flex items-center gap-2">
            {actionAlert.roId && (
              <Link
                href={`/counter/ro/${actionAlert.roId}`}
                className="underline font-bold"
              >
                Open RO →
              </Link>
            )}
            <button
              type="button"
              onClick={() => setActionAlert(null)}
              className="px-2 py-0.5 rounded border border-current text-xs cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Error / Auth Prompt */}
      {errorMsg && (
        <Card density="compact" padding="md" className="border-[var(--urgent-solid)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-[var(--urgent-fg)]">{errorMsg}</p>
            <Link href="/">
              <Button variant="primary" size="compact">
                Go to Sign In
              </Button>
            </Link>
          </div>
        </Card>
      )}

      {/* Loading Skeleton */}
      {loading && cards.length === 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-44 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse"
            />
          ))}
        </div>
      )}

      {/* Empty States */}
      {!loading && !errorMsg && filteredCards.length === 0 && (
        <Card
          density="compact"
          padding="lg"
          className="text-center flex flex-col items-center gap-3"
          data-testid="dispatch-empty-state"
        >
          {hasActiveFilters ? (
            <>
              <FilterX
                className="h-8 w-8 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  No repair orders match your current filters
                </h2>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
                  Active filters:{' '}
                  {[
                    searchQuery && `Search "${searchQuery}"`,
                    waitersOnly && 'Waiters Only',
                    selectedTech !== 'ALL' && `Tech: ${selectedTech}`,
                    selectedLaneFilter !== 'ALL' &&
                      `Lane: ${LANE_META[selectedLaneFilter as RoLaneStatus]?.label ?? selectedLaneFilter}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Button
                variant="primary"
                size="md"
                onClick={clearAllFilters}
                data-testid="clear-all-filters"
              >
                Clear All Filters
              </Button>
            </>
          ) : (
            <>
              <Wrench
                className="h-8 w-8 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  Dispatch board is clear
                </h2>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
                  Start a 30-second vehicle intake to open your next repair order.
                </p>
              </div>
              <Link href="/counter/intake">
                <Button variant="primary" size="md">
                  + New Intake ({intakeLabel})
                </Button>
              </Link>
            </>
          )}
        </Card>
      )}

      {/* Kanban Board View */}
      {!loading && !errorMsg && filteredCards.length > 0 && viewMode === 'kanban' && (
        <div className="flex flex-col gap-2">
          <div className="hidden md:flex 2xl:hidden items-center justify-between text-xs text-[var(--text-muted)] px-1">
            <span>All 7 workflow lanes — scroll or switch to Table view anytime.</span>
            <span className="font-semibold">Tip: drag cards or use ← → arrows</span>
          </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-7 gap-3 items-start">
          {visibleLanes.map((lane) => {
            const laneCards = filteredCards.filter((c) => c.lane_status === lane);
            const meta = LANE_META[lane];
            const laneIdx = ALL_DISPATCH_LANES.indexOf(lane);
            const prevLane = laneIdx > 0 ? ALL_DISPATCH_LANES[laneIdx - 1] : null;
            const nextLane =
              laneIdx >= 0 && laneIdx < ALL_DISPATCH_LANES.length - 1
                ? ALL_DISPATCH_LANES[laneIdx + 1]
                : null;

            return (
              <section
                key={lane}
                aria-label={meta.label}
                data-testid={`dispatch-lane-${lane}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverLane !== lane) setDragOverLane(lane);
                }}
                onDragLeave={() => {
                  if (dragOverLane === lane) setDragOverLane(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverLane(null);
                  const droppedId =
                    e.dataTransfer.getData('text/plain') || draggedCardId;
                  setDraggedCardId(null);
                  if (!droppedId) return;
                  const targetCard = cards.find((c) => c.id === droppedId);
                  if (targetCard && targetCard.lane_status !== lane) {
                    void handleMoveLane(targetCard, lane);
                  }
                }}
                className={[
                  'rounded-lg border bg-[var(--bg-surface)] flex flex-col min-w-0 transition-colors',
                  dragOverLane === lane
                    ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                    : 'border-[var(--border-subtle)]',
                ].join(' ')}
              >
                <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 bg-[var(--bg-surface-alt)] rounded-t-lg">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Badge variant={meta.badgeVariant} size="sm">
                      {meta.shortLabel}
                    </Badge>
                  </div>
                  <span className="tabular-nums text-xs font-bold text-[var(--text-secondary)]">
                    {laneCards.length}
                  </span>
                </div>

                <div className="p-2 flex flex-col gap-2 max-h-[68dvh] overflow-y-auto">
                  {laneCards.length === 0 ? (
                    <div className="py-4 px-2 text-center text-xs text-[var(--text-muted)]">
                      No ROs in {meta.shortLabel}
                    </div>
                  ) : (
                    laneCards.map((card) => {
                      const isMoving = movingRoId === card.id;
                      const isDragging = draggedCardId === card.id;
                      const visual = resolveDispatchVisualState(
                        card.dispatch_stage,
                        card.lane_status,
                        card.parts_eta_summary,
                      );
                      const etaSummary = card.parts_eta_summary;
                      return (
                        <article
                          key={card.id}
                          draggable={!isMoving}
                          onDragStart={(e) => {
                            setDraggedCardId(card.id);
                            e.dataTransfer.setData('text/plain', card.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => {
                            setDraggedCardId(null);
                            setDragOverLane(null);
                          }}
                          data-testid={`dispatch-card-${card.id}`}
                          className={[
                            visual.cardClass,
                            'rounded-lg border p-2.5 flex flex-col gap-1.5 hover:border-[var(--accent-primary)] transition-colors cursor-grab active:cursor-grabbing',
                            visual.key === 'PARTS_LATE'
                              ? 'border-2 border-[var(--urgent-solid)]'
                              : 'border-[var(--border-subtle)]',
                            isDragging ? 'opacity-60 border-[var(--accent-solid)]' : '',
                          ].join(' ')}
                        >
                          <div data-testid={`ro-card-${card.ro_number}`} className="flex flex-col gap-1.5">
                          {/* Status Rail Pill + Parts ETA */}
                          <div className="flex items-center justify-between gap-1 flex-wrap">
                            <VehicleStatusBadge
                              stage={card.dispatch_stage}
                              laneStatus={card.lane_status}
                              partsEtaSummary={etaSummary}
                            />
                            {(etaSummary && etaSummary.open_po_count > 0) && (
                              <span
                                data-testid={`dispatch-parts-eta-${card.id}`}
                                className="text-xs font-semibold text-[var(--text-secondary)] truncate max-w-full"
                              >
                                {etaSummary.primary_branch_name ??
                                  etaSummary.primary_vendor_name ??
                                  `${etaSummary.open_po_count} PO`}
                              </span>
                            )}
                          </div>
                          {/* Point 1: RO # + Key Tag + Waiter */}
                          <div className="flex items-center justify-between gap-1.5 flex-wrap">
                            <Link
                              href={`/counter/ro/${card.id}`}
                              className="mono-code text-xs font-bold text-[var(--accent-primary)] hover:underline"
                            >
                              #{card.ro_number}
                            </Link>
                            <div className="flex items-center gap-1 flex-wrap">
                              {card.is_waiter && (
                                <Badge variant="monitor" solid size="sm">
                                  WAITER
                                </Badge>
                              )}
                              {card.key_tag && (
                                <Badge variant="outline" mono size="sm">
                                  <KeyRound className="h-3 w-3" aria-hidden="true" />
                                  {card.key_tag}
                                </Badge>
                              )}
                            </div>
                          </div>

                          {/* Point 2: Vehicle YMM + Plate/VIN */}
                          <Link
                            href={`/counter/ro/${card.id}`}
                            className="text-xs font-bold text-[var(--text-primary)] leading-snug hover:text-[var(--accent-primary)] truncate"
                          >
                            {card.vehicle_label}
                          </Link>

                          {/* Point 3: Customer + Plate/VIN + Tech/Bay */}
                          <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-1">
                            <span className="truncate font-medium">
                              {card.customer_name}
                            </span>
                            {(card.license_plate || card.vin) && (
                              <span className="mono-code text-xs text-[var(--text-muted)]">
                                {card.license_plate ?? card.vin?.slice(-6)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-1.5 text-xs text-[var(--text-muted)]">
                            <span className="truncate">
                              {card.bay_label ? `${card.bay_label}` : 'Unassigned Bay'}
                              {card.lead_tech_name ? ` · ${card.lead_tech_name}` : ''}
                            </span>
                            <span className="tabular-nums font-bold text-[var(--text-primary)] shrink-0">
                              {formatCents(card.subtotal_cents)}
                            </span>
                          </div>

                          {/* Lane Move Controls */}
                          <div className="pt-1.5 mt-0.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-1">
                            <button
                              type="button"
                              disabled={!prevLane || isMoving}
                              onClick={() =>
                                prevLane && void handleMoveLane(card, prevLane)
                              }
                              aria-label={`Move RO #${card.ro_number} to previous lane`}
                              title={prevLane ? `Move to ${LANE_META[prevLane].shortLabel}` : undefined}
                              className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)] disabled:opacity-35 cursor-pointer"
                            >
                              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>

                            <select
                              value={card.lane_status}
                              disabled={isMoving}
                              aria-label={`Move RO #${card.ro_number} lane`}
                              onChange={(e) =>
                                void handleMoveLane(card, e.target.value as RoLaneStatus)
                              }
                              className="flex-1 min-w-0 min-h-[34px] px-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)]"
                            >
                              {ALL_DISPATCH_LANES.map((opt) => (
                                <option key={opt} value={opt}>
                                  {LANE_META[opt].shortLabel}
                                </option>
                              ))}
                            </select>

                            <button
                              type="button"
                              disabled={!nextLane || isMoving}
                              onClick={() =>
                                nextLane && void handleMoveLane(card, nextLane)
                              }
                              aria-label={`Move RO #${card.ro_number} to next lane`}
                              title={nextLane ? `Move to ${LANE_META[nextLane].shortLabel}` : undefined}
                              className="min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)] disabled:opacity-35 cursor-pointer"
                            >
                              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
        </div>
      )}

      {/* Compact Table View */}
      {!loading && !errorMsg && filteredCards.length > 0 && viewMode === 'table' && (
        <Card density="compact" padding="none" className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2 px-3 font-semibold">RO #</th>
                <th className="py-2 px-3 font-semibold">Status</th>
                <th className="py-2 px-3 font-semibold">Vehicle</th>
                <th className="py-2 px-3 font-semibold">Customer</th>
                <th className="py-2 px-3 font-semibold">Tags / Bay</th>
                <th className="py-2 px-3 font-semibold">Tech</th>
                <th className="py-2 px-3 font-semibold">Lane</th>
                <th className="py-2 px-3 font-semibold text-right">Estimate</th>
              </tr>
            </thead>
            <tbody>
              {filteredCards.map((card) => {
                const visual = resolveDispatchVisualState(
                  card.dispatch_stage,
                  card.lane_status,
                  card.parts_eta_summary,
                );
                return (
                <tr
                  key={card.id}
                  data-testid={`dispatch-table-row-${card.id}`}
                  className={`${visual.cardClass} border-b border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)] h-[38px]`}
                >
                  <td className="py-1.5 px-3">
                    <Link
                      href={`/counter/ro/${card.id}`}
                      className="mono-code font-bold text-[var(--accent-primary)] hover:underline"
                    >
                      #{card.ro_number}
                    </Link>
                  </td>
                  <td className="py-1.5 px-3">
                    <VehicleStatusBadge
                      stage={card.dispatch_stage}
                      laneStatus={card.lane_status}
                      partsEtaSummary={card.parts_eta_summary}
                    />
                  </td>
                  <td className="py-1.5 px-3 font-semibold text-[var(--text-primary)]">
                    <Link href={`/counter/ro/${card.id}`} className="hover:underline">
                      {card.vehicle_label}
                    </Link>
                  </td>
                  <td className="py-1.5 px-3 text-[var(--text-secondary)]">
                    {card.customer_name}
                  </td>
                  <td className="py-1.5 px-3">
                    <div className="flex items-center gap-1 flex-wrap">
                      {card.is_waiter && (
                        <Badge variant="monitor" solid size="sm">
                          WAITER
                        </Badge>
                      )}
                      {card.key_tag && (
                        <Badge variant="outline" mono size="sm">
                          {card.key_tag}
                        </Badge>
                      )}
                      {card.bay_label && (
                        <Badge variant="neutral" size="sm">
                          {card.bay_label}
                        </Badge>
                      )}
                    </div>
                  </td>
                  <td className="py-1.5 px-3 text-[var(--text-secondary)]">
                    {card.lead_tech_name ?? '—'}
                  </td>
                  <td className="py-1.5 px-3">
                    <select
                      value={card.lane_status}
                      disabled={movingRoId === card.id}
                      aria-label={`Lane for RO #${card.ro_number}`}
                      onChange={(e) =>
                        void handleMoveLane(card, e.target.value as RoLaneStatus)
                      }
                      className="min-h-[28px] px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium"
                    >
                      {ALL_DISPATCH_LANES.map((opt) => (
                        <option key={opt} value={opt}>
                          {LANE_META[opt].label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-1.5 px-3 text-right tabular-nums font-bold">
                    {formatCents(card.subtotal_cents)}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
