'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Coffee,
  Cpu,
  ExternalLink,
  KeyRound,
  LogIn,
  LogOut,
  OctagonAlert,
  Pause,
  Play,
  RefreshCw,
  ScanBarcode,
  ShieldAlert,
  Tag,
  Utensils,
  Wallet,
  Wrench,
} from 'lucide-react';
import type {
  ExternalRepairLink,
  TechShiftStateDto,
  VehicleSafetyAlertsResult,
} from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  ModalSheet,
  VehicleStatusBadge,
  VinBarcodeScannerModal,
} from '@/components/ui';
import {
  ApiError,
  apiFetch,
  bayApi,
  formatCents,
  getEventsStreamUrl,
  intakeApi,
  type BayQueueItem,
  type TechTimecardResponse,
} from '@/lib/api-client';
import { BayOnboardingBanner } from '@/components/bay/BayOnboardingBanner';
import { BayMyStubsModal } from '@/components/bay/BayMyStubsModal';
import { BayPasswordPinModal } from '@/components/bay/BayPasswordPinModal';
import { BayPinSignInCard } from '@/components/bay/BayPinSignInCard';
import { BayTimeOffModal } from '@/components/bay/BayTimeOffModal';
import { formatMinutesAsHoursBigInt } from '@/lib/payroll-format';

function formatElapsed(startedAtIso: string, nowMs: number): string {
  const startMs = Date.parse(startedAtIso);
  if (Number.isNaN(startMs)) return '00:00:00';
  const diffSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

function formatMinutesAsHours(minutes: number): string {
  return formatMinutesAsHoursBigInt(minutes);
}

function PartsReadinessPill({
  readiness,
  eta,
}: {
  readiness: BayQueueItem['parts_readiness'];
  eta: string | null;
}) {
  if (readiness === 'AT_COUNTER') {
    return (
      <Badge variant="pass" solid size="md">
        <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>At Counter</span>
      </Badge>
    );
  }
  if (readiness === 'ORDERED_ETA') {
    const etaLabel = eta
      ? new Date(eta).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : 'Pending';
    return (
      <Badge variant="monitor" solid size="md">
        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">Ordered · ETA {etaLabel}</span>
      </Badge>
    );
  }
  if (readiness === 'BACKORDERED') {
    return (
      <Badge variant="urgent" solid size="md">
        <OctagonAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Backordered</span>
      </Badge>
    );
  }
  return (
    <Badge variant="outline" size="md">
      <span>Parts: Stock / Labor Only</span>
    </Badge>
  );
}

const CA_LABOR_CODE_FALLBACK_NOTE =
  'CA Labor Code § 226.2 Notice: OpenMechanic logs actual clocked minutes, non-productive breaks, and flat-rate flagged hours for shop productivity. Statutory piece-rate pay, rest breaks, and overtime must be calculated in your dedicated payroll provider.';

function buildExternalRepairLinks(vehicle: {
  vin?: string;
  year?: number;
  make?: string;
  model?: string;
}): ExternalRepairLink[] {
  const providers: Array<{
    provider: ExternalRepairLink['provider'];
    label: string;
    baseUrl: string;
    hashRouted?: boolean;
  }> = [
    {
      provider: 'ALLDATA',
      label: 'ALLDATA Repair (BYO Subscription)',
      baseUrl: 'https://my.alldata.com/repair/#/search',
      hashRouted: true,
    },
    {
      provider: 'PRO_DEMAND',
      label: 'Mitchell 1 ProDemand (BYO Subscription)',
      baseUrl: 'https://www2.prodemand.com/Main/Index',
    },
    {
      provider: 'IDENTIFIX',
      label: 'Identifix Direct-Hit (BYO Subscription)',
      baseUrl: 'https://www.identifix.com/DirectHit/Search',
    },
  ];

  const params = new URLSearchParams();
  if (vehicle.vin) params.set('vin', vehicle.vin.toUpperCase());
  if (vehicle.year !== undefined) params.set('year', String(vehicle.year));
  if (vehicle.make) params.set('make', vehicle.make);
  if (vehicle.model) params.set('model', vehicle.model);
  const qs = params.toString();

  return providers.map((p) => {
    const url = new URL(p.baseUrl);
    if (p.hashRouted) {
      url.hash = qs ? `#/search?${qs}` : '#/search';
    } else {
      url.search = qs;
    }
    return {
      provider: p.provider,
      label: p.label,
      url: url.toString(),
      requiresShopSubscription: true,
      isScrapingOrProxy: false,
    };
  });
}

type ExtendedTechTimecardResponse = TechTimecardResponse & Partial<TechShiftStateDto>;

export function BayWorkbench() {
  const [queue, setQueue] = useState<BayQueueItem[]>([]);
  const [timecard, setTimecard] = useState<ExtendedTechTimecardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'queue' | 'timecard'>('queue');
  const [bayFilterMode, setBayFilterMode] = useState<'all' | 'my_active'>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [scannerOpen, setScannerOpen] = useState(false);
  const [myStubsOpen, setMyStubsOpen] = useState(false);
  const [timeOffOpen, setTimeOffOpen] = useState(false);
  const [passwordPinOpen, setPasswordPinOpen] = useState(false);
  const [switchTechOpen, setSwitchTechOpen] = useState(false);
  const [vinFilter, setVinFilter] = useState<string | null>(null);
  const [scannedVehicleLabel, setScannedVehicleLabel] = useState<{
    year?: number | null;
    make?: string | null;
    model?: string | null;
    engine?: string | null;
  } | null>(null);

  // Repair Info Modal state
  const [repairInfoRo, setRepairInfoRo] = useState<BayQueueItem | null>(null);
  const [safetyAlerts, setSafetyAlerts] = useState<VehicleSafetyAlertsResult | null>(
    null,
  );
  const [loadingAlerts, setLoadingAlerts] = useState(false);

  const loadData = useCallback(async () => {
    setErrorMsg(null);
    try {
      const [queueRes, tcRes] = await Promise.all([
        bayApi.getQueue(),
        bayApi.getTimecard(),
      ]);
      setQueue(queueRes.queue ?? []);
      setTimecard(tcRes);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Bay Queue & Timecard. Check connection.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Live elapsed timer tick every second when an active timer, shift, or break is running
  useEffect(() => {
    if (!timecard?.activeTimer && !timecard?.active_shift && !timecard?.active_break) return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [timecard?.activeTimer, timecard?.active_shift, timecard?.active_break]);

  // Subscribe to SSE real-time updates (PO receiving, timer changes, lane updates)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
    const handleEvent = () => {
      void loadData();
    };
    es.addEventListener('po.parts_received', handleEvent);
    es.addEventListener('tech.timer_changed', handleEvent);
    es.addEventListener('ro.lane_changed', handleEvent);
    es.addEventListener('portal.customer_authorized', handleEvent);
    return () => {
      es.close();
    };
  }, [loadData]);

  async function handleShiftClockIn() {
    setBusyKey('shift:clock-in');
    setErrorMsg(null);
    try {
      await apiFetch('/v1/tech/shift/clock-in', { method: 'POST', body: {} });
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to clock in for shift');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleShiftClockOut() {
    setBusyKey('shift:clock-out');
    setErrorMsg(null);
    try {
      await apiFetch('/v1/tech/shift/clock-out', { method: 'POST', body: {} });
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to clock out of shift');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleShiftBreakStart(breakKind: 'REST_BREAK' | 'MEAL_BREAK') {
    setBusyKey(`shift:break:${breakKind}`);
    setErrorMsg(null);
    try {
      await apiFetch('/v1/tech/shift/break-start', {
        method: 'POST',
        body: { break_kind: breakKind },
      });
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to start break');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleShiftBreakEnd() {
    setBusyKey('shift:break-end');
    setErrorMsg(null);
    try {
      await apiFetch('/v1/tech/shift/break-end', { method: 'POST', body: {} });
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to end break');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStartTimer(roId: string, jobId: string) {
    setBusyKey(`start:${jobId}`);
    setErrorMsg(null);
    try {
      await bayApi.startTimer({ ro_id: roId, job_id: jobId });
      await loadData();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to start job timer',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePauseTimer(
    breakKind?: 'NON_PRODUCTIVE_BREAK' | 'REST_BREAK' | 'MEAL_BREAK',
  ) {
    if (!timecard?.activeTimer) return;
    setBusyKey(breakKind ? `pause:${breakKind}` : 'pause');
    setErrorMsg(null);
    try {
      await bayApi.pauseTimer(
        breakKind
          ? {
              entry_id: timecard.activeTimer.id,
              break_kind: breakKind,
              start_break: true,
            }
          : { entry_id: timecard.activeTimer.id },
      );
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to pause timer');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleFlagComplete(jobId: string, flaggedHours?: number) {
    setBusyKey(`flag:${jobId}`);
    setErrorMsg(null);
    try {
      await bayApi.flagJobComplete(jobId, flaggedHours);
      await loadData();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to flag job complete',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function openRepairInfo(item: BayQueueItem) {
    setRepairInfoRo(item);
    setSafetyAlerts(null);
    if (item.vin && item.vin.length === 17) {
      setLoadingAlerts(true);
      try {
        const res = await intakeApi.decodeVin(item.vin, true);
        setSafetyAlerts(res.safety_alerts ?? null);
      } catch {
        setSafetyAlerts(null);
      } finally {
        setLoadingAlerts(false);
      }
    }
  }

  const activeTimerRoId = timecard?.activeTimer?.ro_id ?? null;

  const isMyActiveBayItem = useCallback(
    (item: BayQueueItem) =>
      item.ro_id === activeTimerRoId ||
      Boolean(item.bay_label && item.bay_label.trim() !== '') ||
      item.lane_status === 'IN_BAY',
    [activeTimerRoId],
  );

  const myActiveBayCount = useMemo(
    () => queue.filter(isMyActiveBayItem).length,
    [queue, isMyActiveBayItem],
  );

  const displayedQueue = useMemo(() => {
    let list = queue;
    if (vinFilter) {
      const target = vinFilter.trim().toUpperCase();
      list = list.filter((q) => (q.vin ?? '').trim().toUpperCase() === target);
    }
    if (bayFilterMode === 'my_active') {
      list = list.filter(isMyActiveBayItem);
    }
    return [...list].sort((a, b) => {
      const aActive = a.ro_id === activeTimerRoId ? 2 : isMyActiveBayItem(a) ? 1 : 0;
      const bActive = b.ro_id === activeTimerRoId ? 2 : isMyActiveBayItem(b) ? 1 : 0;
      return bActive - aActive;
    });
  }, [queue, vinFilter, bayFilterMode, activeTimerRoId, isMyActiveBayItem]);

  async function handleBayVinDetected(vin: string) {
    const clean = vin.trim().toUpperCase();
    setVinFilter(clean);
    setActiveTab('queue');
    setScannedVehicleLabel(null);
    try {
      const res = await intakeApi.decodeVin(clean, false);
      setScannedVehicleLabel({
        year: res.decode.year,
        make: res.decode.make,
        model: res.decode.model,
        engine: res.decode.engine,
      });
    } catch {
      // Offline or unauthenticated fallback still filters bay queue by VIN
    }
  }

  // Resolve active job details from queue
  const activeTimer = timecard?.activeTimer ?? null;
  const activeQueueItem = activeTimer
    ? queue.find((q) => q.ro_id === activeTimer.ro_id)
    : undefined;
  const activeJob = activeTimer
    ? activeQueueItem?.jobs.find((j) => j.id === activeTimer.job_id)
    : undefined;

  const summary = timecard?.summary ?? {
    clocked_minutes: 0,
    non_productive_minutes: 0,
    flagged_hours: 0,
    billed_hours: 0,
  };
  const clockedHoursNum = summary.clocked_minutes / 60;
  const efficiencyPct =
    clockedHoursNum > 0
      ? Math.round((summary.flagged_hours / clockedHoursNum) * 100)
      : 0;

  const repairLinks: ExternalRepairLink[] = useMemo(() => {
    if (!repairInfoRo) return [];
    const parts = repairInfoRo.vehicle_label.split(' ');
    const yearCandidate = Number.parseInt(parts[0] ?? '', 10);
    return buildExternalRepairLinks({
      vin: repairInfoRo.vin ?? undefined,
      year:
        Number.isInteger(yearCandidate) && yearCandidate >= 1900
          ? yearCandidate
          : undefined,
      make: parts[1] || undefined,
      model: parts.slice(2).join(' ') || undefined,
    });
  }, [repairInfoRo]);

  const activeShift = timecard?.active_shift ?? null;
  const activeBreak = timecard?.active_break ?? null;
  const currentWeekPending = timecard?.current_week_pending ?? null;

  return (
    <div className="flex flex-col gap-2.5 sm:gap-4 pb-8">
      <div className="order-1 flex items-center justify-between gap-2 min-w-0">
        <h1 className="text-base sm:text-2xl font-extrabold text-[var(--text-primary)] tracking-tight truncate">
          Bay Workbench
        </h1>
        <span className="text-xs sm:text-[13px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
          {queue.length} Assigned Vehicle{queue.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="order-4 sm:order-1">
        <BayOnboardingBanner />
      </div>

      {/* Top-Level Shift Clock-In / Rest Break / Meal Break / Clock Out Bar */}
      <section
        data-testid="bay-shift-clock-bar"
        aria-label="Shift clock-in and breaks"
        className="order-1 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-2 sm:px-4 sm:py-3 flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Badge
            variant={activeBreak ? 'monitor' : activeShift ? 'pass' : 'neutral'}
            solid={Boolean(activeShift || activeBreak)}
            size="md"
          >
            <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {activeBreak
                ? activeBreak.entry_kind === 'MEAL_BREAK'
                  ? 'ON MEAL BREAK'
                  : 'ON REST BREAK'
                : activeShift
                  ? 'ON SHIFT'
                  : 'OFF DUTY'}
            </span>
          </Badge>
          <div className="text-[13px] sm:text-sm font-semibold text-[var(--text-primary)] tabular-nums truncate">
            {activeBreak
              ? `Break elapsed: ${formatElapsed(activeBreak.started_at, nowMs)}`
              : activeShift
                ? `Shift elapsed: ${formatElapsed(activeShift.started_at, nowMs)}`
                : 'Clock in to start your shift'}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {!activeShift ? (
            <Button
              type="button"
              variant="pass"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-3 sm:px-4 text-xs sm:text-sm"
              loading={busyKey === 'shift:clock-in'}
              onClick={() => void handleShiftClockIn()}
              leftIcon={<LogIn className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-shift-clock-in-btn"
            >
              Shift Clock-In
            </Button>
          ) : (
            <>
              {activeBreak ? (
                <Button
                  type="button"
                  variant="primary"
                  size="touch"
                  className="min-h-[44px] sm:min-h-[48px] px-3 sm:px-4 text-xs sm:text-sm"
                  loading={busyKey === 'shift:break-end'}
                  onClick={() => void handleShiftBreakEnd()}
                  leftIcon={<Play className="h-4 w-4" aria-hidden="true" />}
                  data-testid="bay-shift-break-end-btn"
                >
                  End Break
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="touch"
                    className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-4 text-xs sm:text-sm"
                    loading={busyKey === 'shift:break:REST_BREAK'}
                    onClick={() => void handleShiftBreakStart('REST_BREAK')}
                    leftIcon={<Coffee className="h-4 w-4" aria-hidden="true" />}
                    data-testid="bay-shift-rest-break-btn"
                  >
                    Rest Break
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="touch"
                    className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-4 text-xs sm:text-sm"
                    loading={busyKey === 'shift:break:MEAL_BREAK'}
                    onClick={() => void handleShiftBreakStart('MEAL_BREAK')}
                    leftIcon={<Utensils className="h-4 w-4" aria-hidden="true" />}
                    data-testid="bay-shift-meal-break-btn"
                  >
                    Meal Break
                  </Button>
                </>
              )}
              <Button
                type="button"
                variant="urgent"
                size="touch"
                className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-4 text-xs sm:text-sm"
                loading={busyKey === 'shift:clock-out'}
                onClick={() => void handleShiftClockOut()}
                leftIcon={<LogOut className="h-4 w-4" aria-hidden="true" />}
                data-testid="bay-shift-clock-out-btn"
              >
                Clock Out
              </Button>
            </>
          )}
        </div>
      </section>

      {/* Sticky Active Job Timer Bar & Summary (data-testid="z6-timecard")
          Placed after Assigned Bay Queue on < 640px so first vehicle card sits above 740px fold */}
      <section
        data-testid="z6-timecard"
        aria-label="Active job timer and hours summary"
        className="order-3 sm:order-2 sm:sticky sm:top-0 z-20 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 sm:p-4 flex flex-col gap-2.5 sm:gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-[14px]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Badge
              variant={activeTimer ? 'pass' : 'neutral'}
              solid={Boolean(activeTimer)}
              size="md"
            >
              <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{activeTimer ? 'JOB RUNNING' : 'IDLE'}</span>
            </Badge>
            <div className="min-w-0">
              <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] truncate">
                {activeTimer
                  ? `RO #${activeQueueItem?.ro_number ?? '—'} · ${
                      activeJob?.title ?? 'Active Bay Job'
                    }`
                  : 'No Active Job Timer'}
              </div>
              <div className="text-[13px] sm:text-sm text-[var(--text-secondary)] tabular-nums">
                {activeTimer ? (
                  <>
                    Clocked Elapsed:{' '}
                    <strong className="text-[var(--text-primary)] text-base">
                      {formatElapsed(activeTimer.started_at, nowMs)}
                    </strong>{' '}
                    · Job Flagged:{' '}
                    <strong className="text-[var(--text-primary)]">
                      {(activeJob?.flagged_hours ?? activeTimer.flagged_hours ?? 0).toFixed(2)}h
                    </strong>
                  </>
                ) : (
                  'Tap Start Job on one car at a time.'
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-[14px] w-full sm:w-auto">
            <div className="rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 sm:px-3 py-1.5 flex flex-wrap items-center gap-3 sm:gap-4 tabular-nums w-full sm:w-auto justify-between sm:justify-start">
              <div>
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Clocked (Actual)
                </div>
                <div className="text-base font-bold text-[var(--text-primary)]">
                  {formatMinutesAsHours(summary.clocked_minutes)}h
                </div>
              </div>
              <div className="border-l-2 border-[var(--border-strong)] pl-3 sm:pl-4">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Flagged (Flat-Rate)
                </div>
                <div className="text-base font-bold text-[var(--accent-primary)]">
                  {summary.flagged_hours.toFixed(2)}h
                </div>
              </div>
              <div className="border-l-2 border-[var(--border-strong)] pl-3 sm:pl-4">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Flagged vs. Clocked
                </div>
                <div
                  className="text-sm sm:text-base font-bold text-[var(--pass-fg)]"
                  data-testid="bay-flagged-vs-clocked-pill"
                >
                  {efficiencyPct}% ({summary.flagged_hours.toFixed(2)}h /{' '}
                  {formatMinutesAsHours(summary.clocked_minutes)}h)
                </div>
              </div>
            </div>
          </div>
        </div>

        {activeTimer && (
          <div className="flex flex-wrap items-center gap-[14px]">
            <Button
              variant="secondary"
              size="touch-lg"
              loading={busyKey === 'pause'}
              onClick={() => void handlePauseTimer()}
              data-testid="pause-job-btn"
              leftIcon={<Pause className="h-5 w-5" aria-hidden="true" />}
            >
              Pause Job
            </Button>
            <Button
              variant="secondary"
              size="touch-lg"
              loading={busyKey === 'pause:REST_BREAK'}
              onClick={() => void handlePauseTimer('REST_BREAK')}
              data-testid="bay-rest-break-btn"
            >
              Paid Rest Break
            </Button>
            <Button
              variant="secondary"
              size="touch-lg"
              loading={busyKey === 'pause:MEAL_BREAK'}
              onClick={() => void handlePauseTimer('MEAL_BREAK')}
              data-testid="bay-meal-break-btn"
            >
              Unpaid Meal
            </Button>
            {activeTimer.job_id && (
              <Button
                variant="pass"
                size="touch-lg"
                loading={busyKey === `flag:${activeTimer.job_id}`}
                onClick={() =>
                  void handleFlagComplete(
                    activeTimer.job_id!,
                    activeJob?.flagged_hours || activeJob?.billed_hours || undefined,
                  )
                }
                data-testid="flag-complete-btn"
                leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
              >
                Flag Complete
              </Button>
            )}
          </div>
        )}
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3.5 flex items-center justify-between gap-[14px]"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <OctagonAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <Button
            variant="secondary"
            size="touch"
            onClick={() => void loadData()}
            leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
          >
            Retry
          </Button>
        </div>
      )}

      {/* Surface Switcher: Assigned Bay Queue vs. Timecard + My Active Bay Filter */}
      <div className="order-1 sm:order-3 flex flex-col gap-2 min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-[14px] min-w-0 max-w-full">
          <div className="flex flex-wrap items-center gap-2 sm:gap-[14px] min-w-0 max-w-full">
            <Button
              variant={activeTab === 'queue' ? 'primary' : 'secondary'}
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-3 sm:px-4 text-[13px] sm:text-base"
              onClick={() => setActiveTab('queue')}
              leftIcon={<Wrench className="h-4 w-4" aria-hidden="true" />}
            >
              <span className="tabular-nums">My Bay Queue ({queue.length})</span>
            </Button>
            <Button
              variant={activeTab === 'timecard' ? 'primary' : 'secondary'}
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-3 sm:px-4 text-[13px] sm:text-base"
              onClick={() => setActiveTab('timecard')}
              leftIcon={<ClipboardCheck className="h-4 w-4" aria-hidden="true" />}
            >
              Timecard &amp; Flags
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 max-w-full">
            <Button
              type="button"
              variant="secondary"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 text-xs sm:text-sm"
              onClick={() => setMyStubsOpen(true)}
              leftIcon={<Wallet className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-my-stubs-btn"
            >
              My Pay Stubs
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 text-xs sm:text-sm"
              onClick={() => setTimeOffOpen(true)}
              leftIcon={<CalendarDays className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-time-off-btn"
            >
              Time Off
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 text-xs sm:text-sm"
              onClick={() => setPasswordPinOpen(true)}
              leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-password-pin-btn"
            >
              Password &amp; PIN
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 text-xs sm:text-sm"
              onClick={() => setSwitchTechOpen(true)}
              leftIcon={<ArrowLeftRight className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-switch-tech-btn"
            >
              Switch Tech (PIN)
            </Button>
            <Link
              href="/bay/onboarding"
              data-testid="bay-onboarding-launcher"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs sm:text-sm font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Bay Guide</span>
            </Link>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 text-xs sm:text-sm"
              onClick={() => setScannerOpen(true)}
              leftIcon={<ScanBarcode className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-scan-vin-btn"
            >
              Scan VIN
            </Button>
            <Button
              variant="secondary"
              size="touch"
              className="min-h-[44px] sm:min-h-[48px] px-2.5 sm:px-3.5 text-xs sm:text-sm"
              onClick={() => void loadData()}
              leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
            >
              Refresh
            </Button>
          </div>
        </div>

        {activeTab === 'queue' && queue.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Bay queue filter">
            <Button
              type="button"
              variant={bayFilterMode === 'my_active' ? 'primary' : 'secondary'}
              size="touch"
              className="min-h-[44px] text-[13px] sm:text-sm"
              onClick={() => setBayFilterMode('my_active')}
              data-testid="bay-filter-my-active"
            >
              My Active Bay ({myActiveBayCount})
            </Button>
            <Button
              type="button"
              variant={bayFilterMode === 'all' ? 'primary' : 'secondary'}
              size="touch"
              className="min-h-[44px] text-[13px] sm:text-sm"
              onClick={() => setBayFilterMode('all')}
              data-testid="bay-filter-all"
            >
              All Assigned ({queue.length})
            </Button>
          </div>
        )}
      </div>

      {vinFilter && (
        <div
          data-testid="bay-vin-filter-banner"
          className="rounded-xl border-2 border-[var(--accent-primary)] bg-[var(--bg-surface-alt)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Badge variant="accent" size="sm" mono>
              VIN {vinFilter}
            </Badge>
            <span className="font-semibold text-[var(--text-primary)]">
              {scannedVehicleLabel
                ? [
                    scannedVehicleLabel.year,
                    scannedVehicleLabel.make,
                    scannedVehicleLabel.model,
                    scannedVehicleLabel.engine,
                  ]
                    .filter(Boolean)
                    .join(' ') || 'VIN Decoded'
                : 'Filtered Bay Queue'}
            </span>
            <span className="text-[var(--text-secondary)]">
              ({displayedQueue.length} matching RO{displayedQueue.length === 1 ? '' : 's'})
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href={`/counter/data-hub?${new URLSearchParams({
                ...(scannedVehicleLabel?.year
                  ? { year: String(scannedVehicleLabel.year) }
                  : {}),
                ...(scannedVehicleLabel?.make
                  ? { make: scannedVehicleLabel.make }
                  : {}),
                ...(scannedVehicleLabel?.model
                  ? { model: scannedVehicleLabel.model }
                  : {}),
                ...(scannedVehicleLabel?.engine
                  ? { engine: scannedVehicleLabel.engine }
                  : {}),
              }).toString()}`}
              className="font-semibold text-[var(--accent-primary)] hover:underline"
            >
              Data Hub Specs →
            </Link>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              className="min-h-[44px]"
              onClick={() => {
                setVinFilter(null);
                setScannedVehicleLabel(null);
              }}
            >
              Clear VIN
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="order-2 sm:order-4 flex flex-col gap-3">
          {[1, 2].map((n) => (
            <div
              key={n}
              className="h-36 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] animate-pulse"
            />
          ))}
        </div>
      ) : activeTab === 'queue' ? (
        <section
          aria-label="Assigned Bay Queue"
          className="order-2 sm:order-4 flex flex-col gap-4"
        >
          {displayedQueue.length === 0 ? (
            <Card density="touch" padding="lg" className="text-center">
              <Wrench
                className="h-8 w-8 mx-auto mb-2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <h2 className="text-lg font-bold text-[var(--text-primary)]">
                {vinFilter
                  ? `No bay ROs matched VIN ${vinFilter}`
                  : 'No vehicles assigned to your bay yet'}
              </h2>
              <p className="text-base text-[var(--text-secondary)] mt-1">
                {vinFilter
                  ? 'Clear the VIN filter or open Automotive Data Hub Specs above.'
                  : 'When the service counter assigns a repair order or starts an inspection, it will appear here automatically.'}
              </p>
            </Card>
          ) : (
            displayedQueue.map((item) => (
              <Card
                key={item.ro_id}
                density="touch"
                padding="md"
                className="flex flex-col gap-3.5"
              >
                <CardHeader className="mb-0 flex-wrap">
                  <div className="flex flex-col gap-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="accent" solid size="md">
                        {item.bay_label || 'Unassigned Bay'}
                      </Badge>
                      <span className="text-lg font-bold tabular-nums">
                        RO #{item.ro_number}
                      </span>
                      {item.key_tag && (
                        <Badge variant="outline" mono size="md">
                          <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Tag #{item.key_tag}</span>
                        </Badge>
                      )}
                      {item.is_waiter && (
                        <Badge variant="urgent" solid size="md">
                          WAITER
                        </Badge>
                      )}
                    </div>
                    <CardTitle className="text-lg">{item.vehicle_label}</CardTitle>
                    {item.vin && (
                      <div className="text-xs sm:text-sm text-[var(--text-secondary)] mono-code break-all">
                        VIN: {item.vin}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col items-start sm:items-end gap-2">
                    <VehicleStatusBadge
                      laneStatus={item.lane_status}
                      partsEtaSummary={item.parts_eta_summary}
                      size="md"
                    />
                    <PartsReadinessPill
                      readiness={item.parts_readiness}
                      eta={item.parts_eta}
                    />
                    <Badge variant="neutral" size="md">
                      {item.lane_status.replace(/_/g, ' ')}
                    </Badge>
                  </div>
                </CardHeader>

                {item.customer_concern && (
                  <div className="rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm sm:text-base text-[var(--text-primary)]">
                    <span className="font-bold">Concern:</span> {item.customer_concern}
                  </div>
                )}

                {/* Primary Bay Action Row (>=56px touch targets, 14px gutters) */}
                <div className="flex flex-wrap items-center gap-[14px]">
                  <Link
                    href={`/bay/dvi/${item.ro_id}`}
                    data-testid={`open-dvi-${item.ro_id}`}
                    className="min-h-[56px] px-5 py-3 rounded-xl font-semibold text-base inline-flex items-center justify-center gap-2.5 bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-2 border-[var(--accent-solid)] hover:opacity-95 whitespace-nowrap"
                  >
                    <ClipboardCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
                    <span>Open DVI</span>
                  </Link>

                  <Link
                    href={`/bay/dvi/${item.ro_id}?openObd=1`}
                    data-testid={`bay-quick-obd-${item.ro_id}`}
                    className="min-h-[56px] px-4 py-3 rounded-xl font-semibold text-base inline-flex items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[var(--text-primary)] border-2 border-[var(--border-strong)] hover:bg-[var(--bg-surface-alt)] whitespace-nowrap"
                  >
                    <Cpu className="h-5 w-5 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
                    <span>OBD Scan</span>
                  </Link>

                  <Button
                    variant="secondary"
                    size="touch-lg"
                    onClick={() => void openRepairInfo(item)}
                    leftIcon={<BookOpen className="h-5 w-5" aria-hidden="true" />}
                  >
                    Repair Info
                  </Button>
                </div>

                {/* Jobs on RO */}
                {item.jobs.length > 0 && (
                  <div className="flex flex-col gap-3 pt-2 border-t-2 border-[var(--border-strong)]">
                    {item.jobs.map((job) => {
                      const isActive = activeTimer?.job_id === job.id;
                      const isDone = job.work_status === 'COMPLETED';
                      return (
                        <div
                          key={job.id}
                          className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-[14px]"
                        >
                          <div className="min-w-0 flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-bold text-[var(--text-primary)]">
                                {job.title}
                              </span>
                              <Badge
                                variant={
                                  job.approval_status === 'AUTHORIZED'
                                    ? 'pass'
                                    : job.approval_status === 'DECLINED'
                                      ? 'urgent'
                                      : 'monitor'
                                }
                              >
                                {job.approval_status}
                              </Badge>
                              {isDone && (
                                <Badge variant="pass" solid>
                                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Flagged Done</span>
                                </Badge>
                              )}
                            </div>
                            <div className="text-sm text-[var(--text-secondary)] tabular-nums">
                              Flagged: <strong>{job.flagged_hours.toFixed(2)}h</strong> · Billed:{' '}
                              <strong>{job.billed_hours.toFixed(2)}h</strong> · Work:{' '}
                              {job.work_status.replace(/_/g, ' ')}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-[14px] shrink-0">
                            {isActive ? (
                              <Badge variant="pass" solid size="md">
                                <Play className="h-4 w-4" aria-hidden="true" />
                                <span>Timer Running</span>
                              </Badge>
                            ) : (
                              <Button
                                variant="secondary"
                                size="touch-lg"
                                loading={busyKey === `start:${job.id}`}
                                onClick={() => void handleStartTimer(item.ro_id, job.id)}
                                data-testid={`switch-timer-${job.id}`}
                                leftIcon={<Play className="h-5 w-5" aria-hidden="true" />}
                              >
                                {activeTimer ? 'Switch Job' : 'Start Job'}
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            ))
          )}
        </section>
      ) : (
        /* Timecard Tab */
        <section
          aria-label="Pay Period Timecard"
          className="order-2 sm:order-4 flex flex-col gap-4"
        >
          <Card density="touch" padding="md" className="flex flex-col gap-3">
            <CardTitle className="text-lg">
              This Week&apos;s Pending Hours &amp; Est. Pay
            </CardTitle>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
              <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Clocked Hours
                </div>
                <div className="text-xl font-bold text-[var(--text-primary)] mt-1">
                  {formatMinutesAsHours(
                    currentWeekPending?.clocked_minutes ?? summary.clocked_minutes,
                  )}
                  h
                </div>
              </div>
              <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Rest &amp; Meal Breaks
                </div>
                <div className="text-xl font-bold text-[var(--text-primary)] mt-1">
                  {(currentWeekPending?.rest_break_minutes ??
                    summary.rest_break_minutes ??
                    0) +
                    (currentWeekPending?.unpaid_meal_minutes ??
                      summary.unpaid_meal_minutes ??
                      0)}
                  m
                </div>
                <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">
                  Rest{' '}
                  {currentWeekPending?.rest_break_minutes ??
                    summary.rest_break_minutes ??
                    0}
                  m · Meal{' '}
                  {currentWeekPending?.unpaid_meal_minutes ??
                    summary.unpaid_meal_minutes ??
                    0}
                  m
                </div>
              </div>
              <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Flat-Rate Hours Flagged
                </div>
                <div className="text-xl font-bold text-[var(--accent-primary)] mt-1">
                  {(currentWeekPending?.flagged_hours ?? summary.flagged_hours).toFixed(2)}h
                </div>
              </div>
              <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  {currentWeekPending ? 'Est. Pay' : 'Efficiency'}
                </div>
                <div className="text-xl font-bold text-[var(--pass-fg)] mt-1">
                  {currentWeekPending
                    ? formatCents(currentWeekPending.estimated_gross_cents)
                    : `${efficiencyPct}%`}
                </div>
              </div>
            </div>

            {/* CA Labor Code § 226.2 Disclaimer */}
            <div className="rounded-xl border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3 flex items-start gap-2.5 text-sm">
              <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                {timecard?.payroll_notice ||
                  timecard?.payrollDisclaimer ||
                  CA_LABOR_CODE_FALLBACK_NOTE}
              </div>
            </div>
          </Card>

          <Card density="touch" padding="md" className="flex flex-col gap-3">
            <CardTitle className="text-lg">Time Entries &amp; Flag Log</CardTitle>
            {(timecard?.entries ?? []).length === 0 ? (
              <p className="text-sm text-[var(--text-secondary)]">
                No time punches recorded yet in this pay period.
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {timecard!.entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          variant={
                            entry.entry_kind === 'FLAG_ADJUSTMENT'
                              ? 'monitor'
                              : entry.entry_kind === 'FLAT_RATE_FLAG'
                                ? 'pass'
                                : 'accent'
                          }
                        >
                          {entry.entry_kind === 'SHIFT_CLOCK'
                            ? 'Shift Clock'
                            : entry.entry_kind === 'JOB_WORK'
                              ? 'Job Work'
                              : entry.entry_kind === 'REST_BREAK'
                                ? 'Rest Break'
                                : entry.entry_kind === 'MEAL_BREAK'
                                  ? 'Meal Break'
                                  : entry.entry_kind === 'NON_PRODUCTIVE_BREAK'
                                    ? 'Shop Time'
                                    : entry.entry_kind === 'FLAT_RATE_FLAG'
                                      ? 'Flat-Rate Flag'
                                      : entry.entry_kind === 'FLAG_ADJUSTMENT'
                                        ? 'Flag Adjustment'
                                        : String(entry.entry_kind).replace(/_/g, ' ')}
                        </Badge>
                        <span className="text-[13px] text-[var(--text-secondary)] tabular-nums">
                          {new Date(entry.started_at).toLocaleString()}
                        </span>
                      </div>
                      {(entry.override_reason || entry.adjusted_by_user_id) && (
                        <div className="text-[13px] font-semibold text-[var(--monitor-fg)] bg-[var(--monitor-bg)] border border-[var(--monitor-solid)] rounded-md px-2 py-1 inline-flex items-center gap-1.5 w-fit">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            Advisor Override: {entry.override_reason || 'Adjusted'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-4 tabular-nums text-sm font-bold">
                      <span>Clocked: {entry.clocked_minutes}m</span>
                      <span className="text-[var(--accent-primary)]">
                        Flagged: {Number(entry.flagged_hours).toFixed(2)}h
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </section>
      )}

      {/* Repair Info & External BYO Deep-Link Modal */}
      <ModalSheet
        open={Boolean(repairInfoRo)}
        onClose={() => setRepairInfoRo(null)}
        title={
          repairInfoRo
            ? `Repair Info · RO #${repairInfoRo.ro_number}`
            : 'Repair Info'
        }
        description={repairInfoRo?.vehicle_label}
        size="lg"
      >
        {repairInfoRo && (
          <div className="flex flex-col gap-4">
            <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5">
              <div className="text-sm font-bold text-[var(--text-primary)] mb-2">
                BYO Commercial Repair Manual Deep-Links (Zero Scraping)
              </div>
              <p className="text-xs text-[var(--text-secondary)] mb-3">
                Launches your shop&apos;s own authenticated subscription tab with VIN and YMM pre-filled.
              </p>
              <div className="flex flex-wrap gap-[14px]">
                <Link
                  href={`/counter/repair-info?${new URLSearchParams({
                    ro_id: repairInfoRo.ro_id,
                    ...(() => {
                      const parts = repairInfoRo.vehicle_label.split(' ');
                      const y = Number.parseInt(parts[0] ?? '', 10);
                      const out: Record<string, string> = {};
                      if (Number.isInteger(y) && y >= 1900) out.year = String(y);
                      if (parts[1]) out.make = parts[1];
                      if (parts.slice(2).join(' ')) out.model = parts.slice(2).join(' ');
                      return out;
                    })(),
                  }).toString()}`}
                  data-testid="bay-open-repair-info-engine"
                  className="min-h-[48px] px-4 py-2.5 rounded-lg border-2 border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] font-semibold text-sm inline-flex items-center gap-2 hover:opacity-95"
                >
                  <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Open Repair Info Engine</span>
                </Link>
                {repairLinks.map((link) => (
                  <a
                    key={link.provider}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[48px] px-4 py-2.5 rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold text-sm inline-flex items-center gap-2 hover:bg-[var(--bg-surface-alt)]"
                  >
                    <span>{link.label}</span>
                    <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </a>
                ))}
              </div>
            </div>

            <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5">
              <div className="text-sm font-bold text-[var(--text-primary)] mb-2">
                NHTSA Open Recalls &amp; ODI TSBs
              </div>
              {loadingAlerts ? (
                <p className="text-sm text-[var(--text-muted)]">
                  Checking NHTSA safety alerts...
                </p>
              ) : !safetyAlerts ? (
                <p className="text-sm text-[var(--text-secondary)]">
                  {repairInfoRo.vin
                    ? 'No cached NHTSA alerts found or offline.'
                    : 'No 17-character VIN on this RO to query NHTSA alerts.'}
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="text-xs text-[var(--text-muted)]">
                    Model-year recalls shown — verify VIN-specific open status at nhtsa.gov/recalls.
                  </div>
                  {safetyAlerts.recalls.length === 0 ? (
                    <Badge variant="pass">0 NHTSA Recalls Found</Badge>
                  ) : (
                    safetyAlerts.recalls.slice(0, 5).map((r) => (
                      <div
                        key={r.campaignNumber}
                        className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-2.5 text-sm"
                      >
                        <div className="font-bold mono-code">
                          Campaign {r.campaignNumber} · {r.component}
                        </div>
                        <div className="text-xs mt-1">{r.summary}</div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </ModalSheet>

      <VinBarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onVinDetected={(vin) => void handleBayVinDetected(vin)}
        initialVin={vinFilter ?? ''}
      />

      <BayMyStubsModal
        open={myStubsOpen}
        onClose={() => setMyStubsOpen(false)}
      />

      <BayTimeOffModal
        open={timeOffOpen}
        onClose={() => setTimeOffOpen(false)}
      />

      <BayPasswordPinModal
        open={passwordPinOpen}
        onClose={() => setPasswordPinOpen(false)}
        onSessionUpdated={() => {
          window.dispatchEvent(new Event('om:bay-session-updated'));
          void loadData();
        }}
      />

      <ModalSheet
        open={switchTechOpen}
        onClose={() => setSwitchTechOpen(false)}
        title="Switch Tech (Bay PIN)"
        description="Sign in with another technician's work email and 4–6 digit Bay PIN."
        size="md"
        testId="z72-bay-switch-tech-modal"
      >
        <BayPinSignInCard
          mode="modal"
          onSuccess={(newSession) => {
            setSwitchTechOpen(false);
            window.dispatchEvent(
              new CustomEvent('om:bay-session-updated', { detail: newSession }),
            );
            void loadData();
          }}
        />
      </ModalSheet>
    </div>
  );
}
