'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  CarFront,
  CheckCircle2,
  Fuel,
  Gauge,
  KeyRound,
  Navigation,
  Plus,
  Printer,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { Customer } from '@openmechanic/contracts';
import { Badge, Button, Card, CardHeader, CardTitle, Select } from '@/components/ui';
import { useCounterShell } from '@/components/counter/CounterShell';
import {
  CheckoutLoanerModal,
  CreateLoanerVehicleModal,
  CreateShuttleModal,
  ReturnLoanerModal,
} from '@/components/counter/loaners/LoanersHubModals';
import {
  ApiError,
  dispatchApi,
  intakeApi,
  kioskLoanersShuttleApi,
  settingsApi,
  type CreateLoanerAgreementBody,
  type CreateLoanerVehicleBody,
  type CreateShuttleRequestBody,
  type DispatchCard,
  type KioskDropoffDto,
  type KioskDropoffStatus,
  type KioskLoanersShuttleSummaryDto,
  type LoanerAgreementDto,
  type LoanerVehicleDto,
  type ReturnLoanerAgreementBody,
  type ShuttleRequestDto,
  type TeamMemberSummary,
} from '@/lib/api-client';
import {
  KIOSK_STATUS_META,
  LOANER_AGREEMENT_STATUS_META,
  LOANER_COMPLIANCE_META,
  LOANER_VEHICLE_STATUS_META,
  SHUTTLE_DIRECTION_META,
  SHUTTLE_STATUS_META,
  extractKioskDropoffs,
  extractLoanerAgreements,
  extractLoanerSummary,
  extractLoanerVehicles,
  extractShuttleRequests,
  formatIsoShort,
  sanitizeSignatureSvgForRender,
} from '@/lib/loaner-format';
import { formatCentsBigInt } from '@/lib/payroll-format';

type LoanersTab = 'kiosk' | 'fleet' | 'shuttle';

export function LoanersHubClient() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;
  const userId = session?.user.id ?? null;

  const canManageKioskAndAgreements = Boolean(
    roleCode &&
      (roleCode === 'OWNER' ||
        roleCode === 'MANAGER' ||
        roleCode === 'SERVICE_ADVISOR'),
  );
  const canManageVehiclesAndReturn = Boolean(
    roleCode &&
      (roleCode === 'OWNER' ||
        roleCode === 'MANAGER' ||
        roleCode === 'SERVICE_ADVISOR' ||
        roleCode === 'BOOKKEEPER'),
  );
  const canDispatchShuttle = Boolean(
    roleCode &&
      (roleCode === 'OWNER' ||
        roleCode === 'MANAGER' ||
        roleCode === 'SERVICE_ADVISOR'),
  );

  const [activeTab, setActiveTab] = useState<LoanersTab>('kiosk');
  const [kioskFilter, setKioskFilter] = useState<'ALL' | KioskDropoffStatus>('ALL');

  const [summary, setSummary] = useState<KioskLoanersShuttleSummaryDto | null>(null);
  const [dropoffs, setDropoffs] = useState<KioskDropoffDto[]>([]);
  const [vehicles, setVehicles] = useState<LoanerVehicleDto[]>([]);
  const [agreements, setAgreements] = useState<LoanerAgreementDto[]>([]);
  const [shuttles, setShuttles] = useState<ShuttleRequestDto[]>([]);
  const [ros, setRos] = useState<DispatchCard[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [team, setTeam] = useState<TeamMemberSummary[]>([]);
  const [publicSlug, setPublicSlug] = useState<string>('shop');
  const [shopAddress, setShopAddress] = useState<string>('');

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [convertedRoBanner, setConvertedRoBanner] = useState<{
    roId: string;
    roNumber: number;
    keyTag: string;
  } | null>(null);

  // Per-ride driver selector state for Shuttle Dispatch
  const [driverDraftByRide, setDriverDraftByRide] = useState<Record<string, string>>(
    {},
  );

  // Modals
  const [addVehicleOpen, setAddVehicleOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutInitialVehicleId, setCheckoutInitialVehicleId] = useState<
    string | null
  >(null);
  const [returningAgreement, setReturningAgreement] =
    useState<LoanerAgreementDto | null>(null);
  const [createShuttleOpen, setCreateShuttleOpen] = useState(false);

  // Sync query tab (?tab=kiosk|fleet|shuttle)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (tab === 'kiosk' || tab === 'fleet' || tab === 'shuttle') {
      setActiveTab(tab);
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [
        sumRes,
        dropoffsRes,
        vehiclesRes,
        agreementsRes,
        shuttlesRes,
        dispatchRes,
        custRes,
        teamRes,
        settingsRes,
      ] = await Promise.all([
        kioskLoanersShuttleApi.getSummary(),
        kioskLoanersShuttleApi.listDropoffs(),
        kioskLoanersShuttleApi.listVehicles(),
        kioskLoanersShuttleApi.listAgreements(),
        kioskLoanersShuttleApi.listShuttles(),
        dispatchApi.list().catch(() => ({ repair_orders: [] as DispatchCard[] })),
        intakeApi.listCustomers().catch(() => ({ customers: [] as Customer[] })),
        settingsApi.getTeam().catch(() => ({ team: [] as TeamMemberSummary[] })),
        settingsApi.getSettings().catch(() => null),
      ]);

      setSummary(extractLoanerSummary(sumRes));
      setDropoffs(extractKioskDropoffs(dropoffsRes));
      setVehicles(extractLoanerVehicles(vehiclesRes));
      setAgreements(extractLoanerAgreements(agreementsRes));
      const shuttleRows = extractShuttleRequests(shuttlesRes);
      setShuttles(shuttleRows);
      setDriverDraftByRide((prev) => {
        const next = { ...prev };
        for (const s of shuttleRows) {
          if (next[s.id] === undefined) {
            next[s.id] = s.assigned_driver_user_id ?? '';
          }
        }
        return next;
      });
      setRos(dispatchRes.repair_orders ?? []);
      setCustomers(custRes.customers ?? []);
      setTeam(teamRes.team ?? []);

      if (settingsRes?.shop) {
        if (settingsRes.shop.public_slug) {
          setPublicSlug(settingsRes.shop.public_slug);
        }
        if (settingsRes.shop.address) {
          setShopAddress(settingsRes.shop.address);
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Kiosk, Loaners & Shuttle Hub.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authChecked) return;
    void loadAll();
  }, [authChecked, loadAll]);

  const filteredDropoffs = useMemo(() => {
    if (kioskFilter === 'ALL') return dropoffs;
    return dropoffs.filter((d) => d.status === kioskFilter);
  }, [dropoffs, kioskFilter]);

  async function handlePatchDropoffStatus(
    d: KioskDropoffDto,
    status: 'WAITING_KEYS' | 'CHECKED_IN' | 'CANCELLED',
  ) {
    setBusyKey(`kiosk-status:${d.id}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await kioskLoanersShuttleApi.patchDropoffStatus(d.id, { status });
      await loadAll();
      setNoticeMsg(`Updated ${d.key_tag_code} to ${KIOSK_STATUS_META[status].label}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to update drop-off status.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConvertDropoffToRo(d: KioskDropoffDto) {
    setBusyKey(`kiosk-convert:${d.id}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await kioskLoanersShuttleApi.convertDropoffToRo(d.id, {
        is_waiter: false,
      });
      setConvertedRoBanner({
        roId: res.ro_id,
        roNumber: res.ro_number,
        keyTag: d.key_tag_code,
      });
      await loadAll();
      setNoticeMsg(
        `Converted night-drop ${d.key_tag_code} into RO #${res.ro_number}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to convert drop-off to RO.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateVehicle(body: CreateLoanerVehicleBody) {
    await kioskLoanersShuttleApi.createVehicle(body);
    await loadAll();
    setNoticeMsg(`Added loaner unit ${body.unit_number}.`);
  }

  async function handleToggleVehicleMaintenance(v: LoanerVehicleDto) {
    const nextStatus = v.status === 'MAINTENANCE' ? 'AVAILABLE' : 'MAINTENANCE';
    setBusyKey(`veh:${v.id}`);
    setErrorMsg(null);
    try {
      await kioskLoanersShuttleApi.patchVehicle(v.id, { status: nextStatus });
      await loadAll();
      setNoticeMsg(`${v.unit_number} marked ${nextStatus}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to update vehicle status.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateAgreement(body: CreateLoanerAgreementBody) {
    const res = await kioskLoanersShuttleApi.createAgreement(body);
    await loadAll();
    setNoticeMsg(
      `Issued loaner agreement ${res.agreement.agreement_number} (${res.agreement.unit_number}).`,
    );
  }

  async function handleReturnAgreement(
    agreementId: string,
    body: ReturnLoanerAgreementBody,
  ) {
    const res = await kioskLoanersShuttleApi.returnAgreement(agreementId, body);
    await loadAll();
    const total = res.return_summary?.total_charge_cents ?? res.agreement.total_charge_cents;
    setNoticeMsg(
      `Checked in ${res.agreement.agreement_number} — total charges ${formatCentsBigInt(total)}.`,
    );
  }

  async function handleCreateShuttle(body: CreateShuttleRequestBody) {
    await kioskLoanersShuttleApi.createShuttle(body);
    await loadAll();
    setNoticeMsg(`Shuttle request scheduled for ${body.passenger_name}.`);
  }

  async function handleShuttleTransition(
    ride: ShuttleRequestDto,
    nextStatus: ShuttleRequestDto['status'],
    driverIdOverride?: string | null,
  ) {
    setBusyKey(`shuttle:${ride.id}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const chosenDriver =
        driverIdOverride !== undefined
          ? driverIdOverride
          : driverDraftByRide[ride.id] || ride.assigned_driver_user_id || null;
      await kioskLoanersShuttleApi.patchShuttleStatus(ride.id, {
        status: nextStatus,
        assigned_driver_user_id: chosenDriver,
      });
      await loadAll();
      setNoticeMsg(
        `Updated shuttle for ${ride.passenger_name} to ${SHUTTLE_STATUS_META[nextStatus].label}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to update shuttle ride.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  const activeDrivers = useMemo(
    () => team.filter((m) => m.is_active),
    [team],
  );

  return (
    <div
      data-testid="z67-loaners-hub"
      className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
    >
      <div data-testid="loaners-hub-page" className="flex flex-col gap-4 min-w-0">
        {/* Header Bar */}
        <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CarFront
                className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Kiosk, Loaners &amp; Shuttle
              </h1>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Manage after-hours key-drop intake, courtesy loaner agreements &amp; compliance, and customer shuttle dispatch.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href={`/kiosk/${encodeURIComponent(publicSlug)}`}
              data-testid="loaners-open-public-kiosk-link"
              className="min-h-[32px] px-3 py-1 rounded-md border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
            >
              <span>Open Public Kiosk →</span>
            </Link>
            <Button
              type="button"
              size="compact"
              variant="secondary"
              loading={loading}
              onClick={() => void loadAll()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="loaners-hub-refresh-btn"
            >
              Refresh
            </Button>
          </div>
        </section>

        {/* 4 KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <Card density="compact" padding="md">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Night-Drop Queue
            </div>
            <div className="text-xl font-extrabold text-[var(--text-primary)] mt-1">
              {(summary?.waiting_keys_count ?? 0) + (summary?.checked_in_count ?? 0)}
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-0.5">
              {summary?.waiting_keys_count ?? 0} Waiting Keys •{' '}
              {summary?.checked_in_count ?? 0} Keys Received
            </div>
          </Card>

          <Card density="compact" padding="md">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Loaner Fleet Availability
            </div>
            <div className="text-xl font-extrabold text-[var(--text-primary)] mt-1">
              {summary?.available_loaners_count ?? 0}{' '}
              <span className="text-sm font-semibold text-[var(--text-secondary)]">
                / {vehicles.length}
              </span>
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-0.5">
              Units ready for check-out
            </div>
          </Card>

          <Card density="compact" padding="md">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Active Agreements &amp; Alerts
            </div>
            <div className="text-xl font-extrabold text-[var(--text-primary)] mt-1">
              {summary?.active_agreements_count ?? 0}
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-0.5">
              {summary?.compliance_alerts_count ?? 0} compliance alert(s)
            </div>
          </Card>

          <Card density="compact" padding="md">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Shuttle Rides
            </div>
            <div className="text-xl font-extrabold text-[var(--text-primary)] mt-1">
              {summary?.open_shuttle_count ?? 0}
            </div>
            <div className="text-xs text-[var(--text-secondary)] mt-0.5">
              Open / dispatched rides
            </div>
          </Card>
        </div>

        {/* Feedback / Alerts */}
        {errorMsg && (
          <div
            role="alert"
            data-testid="loaners-error-banner"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2.5 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="loaners-notice-banner"
            className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2.5 text-xs font-semibold flex flex-wrap items-center justify-between gap-2"
          >
            <span>{noticeMsg}</span>
            {convertedRoBanner && (
              <Link
                href={`/counter/ro/${convertedRoBanner.roId}`}
                data-testid="kiosk-converted-ro-banner-link"
                className="inline-flex items-center gap-1 underline font-bold"
              >
                <span>Open RO #{convertedRoBanner.roNumber}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>
        )}

        {/* 3 Workspace Tabs */}
        <div
          role="tablist"
          aria-label="Kiosk, Loaners and Shuttle sections"
          className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2"
        >
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'kiosk'}
            variant={activeTab === 'kiosk' ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveTab('kiosk')}
            leftIcon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="loaners-tab-kiosk"
          >
            After-Hours Kiosk ({dropoffs.length})
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'fleet'}
            variant={activeTab === 'fleet' ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveTab('fleet')}
            leftIcon={<CarFront className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="loaners-tab-fleet"
          >
            Loaner Fleet &amp; Agreements ({vehicles.length})
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'shuttle'}
            variant={activeTab === 'shuttle' ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveTab('shuttle')}
            leftIcon={<Navigation className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="loaners-tab-shuttle"
          >
            Shuttle Dispatch ({shuttles.length})
          </Button>
        </div>

        {/* ================================================================ */}
        {/* TAB 1: AFTER-HOURS KIOSK                                         */}
        {/* ================================================================ */}
        {activeTab === 'kiosk' && (
          <section
            data-testid="loaners-panel-kiosk"
            className="flex flex-col gap-3 min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    'ALL',
                    'WAITING_KEYS',
                    'CHECKED_IN',
                    'CONVERTED_TO_RO',
                    'CANCELLED',
                  ] as const
                ).map((st) => (
                  <Button
                    key={st}
                    type="button"
                    size="compact"
                    variant={kioskFilter === st ? 'primary' : 'secondary'}
                    onClick={() => setKioskFilter(st)}
                    data-testid={`kiosk-filter-${st.toLowerCase()}`}
                  >
                    {st === 'ALL' ? 'All' : KIOSK_STATUS_META[st].label}
                  </Button>
                ))}
              </div>
            </div>

            {filteredDropoffs.length === 0 ? (
              <Card density="compact" padding="lg">
                <p className="text-sm text-[var(--text-muted)]">
                  No after-hours kiosk drop-offs match this filter.
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {filteredDropoffs.map((d) => {
                  const meta = KIOSK_STATUS_META[d.status];
                  const safeSig = sanitizeSignatureSvgForRender(d.signature_svg);
                  const canAction =
                    canManageKioskAndAgreements &&
                    (d.status === 'WAITING_KEYS' || d.status === 'CHECKED_IN');

                  return (
                    <Card
                      key={d.id}
                      density="compact"
                      padding="md"
                      data-testid={`kiosk-dropoff-card-${d.key_tag_code}`}
                      className="flex flex-col gap-3 min-w-0"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="mono-code text-sm font-extrabold text-[var(--text-primary)] px-2 py-0.5 rounded bg-[var(--bg-surface-alt)] border border-[var(--border-strong)]">
                              {d.key_tag_code}
                            </span>
                            <Badge variant={meta.variant} size="sm">
                              {meta.label}
                            </Badge>
                            {d.dropoff_locker_number && (
                              <Badge variant="neutral" size="sm">
                                {d.dropoff_locker_number}
                              </Badge>
                            )}
                          </div>
                          <div className="text-sm font-bold text-[var(--text-primary)] mt-1.5">
                            {d.customer_name}{' '}
                            <span className="text-xs font-medium text-[var(--text-secondary)]">
                              • {d.customer_phone}
                            </span>
                          </div>
                          <div className="text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
                            {[d.vehicle_year, d.vehicle_make, d.vehicle_model]
                              .filter(Boolean)
                              .join(' ')}
                            {d.vehicle_color ? ` (${d.vehicle_color})` : ''}
                            {d.license_plate
                              ? ` • Plate ${d.license_plate}${d.plate_state ? ` (${d.plate_state})` : ''}`
                              : ''}
                            {d.odometer !== null
                              ? ` • ${d.odometer.toLocaleString()} mi`
                              : ''}
                          </div>
                        </div>

                        <div className="text-right text-xs tabular-nums shrink-0">
                          <div className="text-[var(--text-muted)]">Pre-Auth Diag</div>
                          <div className="font-extrabold text-[var(--text-primary)]">
                            {formatCentsBigInt(d.authorized_diag_cents)}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            {formatIsoShort(d.created_at)}
                          </div>
                        </div>
                      </div>

                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5 text-xs">
                        <div>
                          <span className="font-bold text-[var(--text-primary)]">
                            Concern:{' '}
                          </span>
                          <span className="text-[var(--text-secondary)]">
                            {d.concern_summary}
                          </span>
                        </div>
                        {d.walkaround_notes && (
                          <div>
                            <span className="font-bold text-[var(--text-primary)]">
                              Walkaround:{' '}
                            </span>
                            <span className="text-[var(--text-secondary)]">
                              {d.walkaround_notes}
                            </span>
                          </div>
                        )}
                        {d.walkaround_photos.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {d.walkaround_photos.map((p, idx) => (
                              <Badge key={`${p.label}-${idx}`} variant="neutral" size="sm">
                                {p.label}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>

                      {d.signature_svg && (
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] font-semibold text-[var(--text-muted)] shrink-0">
                            Signature:
                          </span>
                          <div
                            aria-label={`Customer signature for ${d.key_tag_code}`}
                            className="rounded-md border border-[var(--border-strong)] bg-white text-slate-900 px-2 py-1 h-11 w-36 overflow-hidden [&>svg]:w-full [&>svg]:h-full shrink-0"
                            dangerouslySetInnerHTML={{ __html: safeSig }}
                          />
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                        {d.converted_ro_id ? (
                          <Link
                            href={`/counter/ro/${d.converted_ro_id}`}
                            data-testid={`kiosk-converted-ro-link-${d.id}`}
                            className="min-h-[32px] px-3 py-1 rounded-md bg-[var(--pass-bg)] text-[var(--pass-fg)] border border-[var(--pass-solid)] text-xs font-bold inline-flex items-center gap-1"
                          >
                            <span>
                              Open RO #{d.converted_ro_number ?? ''}
                            </span>
                            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </Link>
                        ) : (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {d.key_received_at
                              ? `Keys logged ${formatIsoShort(d.key_received_at)}`
                              : 'Awaiting morning key check-in'}
                          </span>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          {canAction && d.status === 'WAITING_KEYS' && (
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              loading={busyKey === `kiosk-status:${d.id}`}
                              onClick={() =>
                                void handlePatchDropoffStatus(d, 'CHECKED_IN')
                              }
                              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                              data-testid={`kiosk-mark-keys-btn-${d.id}`}
                            >
                              Mark Keys Received
                            </Button>
                          )}
                          {canAction && (
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              loading={busyKey === `kiosk-status:${d.id}`}
                              onClick={() =>
                                void handlePatchDropoffStatus(d, 'CANCELLED')
                              }
                              leftIcon={<XCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                              data-testid={`kiosk-cancel-btn-${d.id}`}
                            >
                              Cancel
                            </Button>
                          )}
                          {canAction && (
                            <Button
                              type="button"
                              size="compact"
                              variant="primary"
                              loading={busyKey === `kiosk-convert:${d.id}`}
                              onClick={() => void handleConvertDropoffToRo(d)}
                              data-testid={`kiosk-convert-ro-btn-${d.id}`}
                            >
                              Convert to RO
                            </Button>
                          )}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* ================================================================ */}
        {/* TAB 2: LOANER FLEET & AGREEMENTS                                 */}
        {/* ================================================================ */}
        {activeTab === 'fleet' && (
          <section
            data-testid="loaners-panel-fleet"
            className="flex flex-col gap-4 min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                Courtesy Fleet Units ({vehicles.length})
              </h2>
              {canManageVehiclesAndReturn && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="compact"
                    variant="secondary"
                    onClick={() => setAddVehicleOpen(true)}
                    leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="add-loaner-vehicle-btn"
                  >
                    Add Loaner Vehicle
                  </Button>
                  {canManageKioskAndAgreements && (
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      onClick={() => {
                        setCheckoutInitialVehicleId(null);
                        setCheckoutOpen(true);
                      }}
                      data-testid="checkout-loaner-btn"
                    >
                      Check Out Loaner
                    </Button>
                  )}
                </div>
              )}
            </div>

            {/* Fleet Cards */}
            {vehicles.length === 0 ? (
              <Card density="compact" padding="lg">
                <p className="text-sm text-[var(--text-muted)]">
                  No courtesy loaner units registered yet.
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {vehicles.map((v) => {
                  const statusMeta = LOANER_VEHICLE_STATUS_META[v.status];
                  const compMeta = LOANER_COMPLIANCE_META[v.compliance_status];
                  const canCheckoutUnit =
                    canManageKioskAndAgreements &&
                    v.status === 'AVAILABLE' &&
                    v.compliance_status !== 'EXPIRED';
                  const minDays = Math.min(
                    v.insurance_days_remaining,
                    v.registration_days_remaining,
                  );

                  return (
                    <Card
                      key={v.id}
                      density="compact"
                      padding="md"
                      data-testid={`loaner-vehicle-card-${v.unit_number}`}
                      className="flex flex-col gap-3 min-w-0"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="mono-code text-sm font-extrabold text-[var(--text-primary)] px-2 py-0.5 rounded bg-[var(--bg-surface-alt)] border border-[var(--border-strong)]">
                              {v.unit_number}
                            </span>
                            <Badge variant={statusMeta.variant} size="sm">
                              {statusMeta.label}
                            </Badge>
                            <Badge
                              variant={compMeta.variant}
                              size="sm"
                              data-testid={`loaner-compliance-badge-${v.unit_number}`}
                            >
                              {compMeta.label} ({minDays}d)
                            </Badge>
                          </div>
                          <div className="text-sm font-bold text-[var(--text-primary)] mt-1.5">
                            {v.year} {v.make} {v.model}
                            {v.color ? ` • ${v.color}` : ''}
                          </div>
                          <div className="text-xs text-[var(--text-secondary)] mono-code">
                            Plate {v.license_plate}
                            {v.plate_state ? ` (${v.plate_state})` : ''}
                            {v.vin ? ` • VIN ${v.vin}` : ''}
                          </div>
                        </div>

                        <div className="text-right text-xs tabular-nums shrink-0">
                          <div className="font-bold text-[var(--text-primary)]">
                            {formatCentsBigInt(v.daily_rate_cents)} / day
                          </div>
                          <div className="text-[var(--text-muted)]">
                            {v.included_miles_per_day} mi/day incl.
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 flex items-center gap-2">
                          <Gauge
                            className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                            aria-hidden="true"
                          />
                          <div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              Odometer
                            </div>
                            <div className="font-bold text-[var(--text-primary)]">
                              {v.current_odometer.toLocaleString()} mi
                            </div>
                          </div>
                        </div>
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 flex flex-col gap-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                              <Fuel className="h-3.5 w-3.5" aria-hidden="true" />
                              Fuel
                            </span>
                            <span className="font-bold text-[var(--text-primary)]">
                              {v.fuel_level_pct}%
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface-alt)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--accent-solid)]"
                              style={{
                                width: `${Math.min(100, Math.max(0, v.fuel_level_pct))}%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      {v.compliance_status !== 'VALID' && (
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--monitor-fg)]">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            Ins. exp {v.insurance_expires_date} ({v.insurance_days_remaining}d) • Reg. exp {v.registration_expires_date} ({v.registration_days_remaining}d)
                          </span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {v.active_agreement_number
                            ? `Active Agreement: ${v.active_agreement_number}`
                            : `Ins. Policy: ${v.insurance_policy_number ?? 'On file'}`}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {canManageVehiclesAndReturn &&
                            (v.status === 'AVAILABLE' ||
                              v.status === 'MAINTENANCE') && (
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                loading={busyKey === `veh:${v.id}`}
                                onClick={() => void handleToggleVehicleMaintenance(v)}
                                leftIcon={<Wrench className="h-3.5 w-3.5" aria-hidden="true" />}
                              >
                                {v.status === 'MAINTENANCE'
                                  ? 'Mark Available'
                                  : 'Maintenance'}
                              </Button>
                            )}
                          {canCheckoutUnit && (
                            <Button
                              type="button"
                              size="compact"
                              variant="primary"
                              onClick={() => {
                                setCheckoutInitialVehicleId(v.id);
                                setCheckoutOpen(true);
                              }}
                              data-testid={`loaner-checkout-unit-btn-${v.unit_number}`}
                            >
                              Check Out
                            </Button>
                          )}
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}

            {/* Loaner Agreements Section */}
            <Card density="compact" padding="md" className="flex flex-col gap-3">
              <CardHeader className="mb-0">
                <CardTitle>Loaner Agreements ({agreements.length})</CardTitle>
              </CardHeader>

              {agreements.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                  No loaner agreements issued yet.
                </p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {agreements.map((a) => {
                    const meta = LOANER_AGREEMENT_STATUS_META[a.status];
                    const safeSig = sanitizeSignatureSvgForRender(a.signature_svg);
                    const canReturn =
                      canManageVehiclesAndReturn &&
                      (a.status === 'ACTIVE' || a.status === 'OVERDUE');

                    return (
                      <div
                        key={a.id}
                        data-testid={`loaner-agreement-card-${a.agreement_number}`}
                        className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="mono-code text-xs font-extrabold text-[var(--text-primary)] px-2 py-0.5 rounded bg-[var(--bg-surface-alt)] border border-[var(--border-strong)]">
                                {a.agreement_number}
                              </span>
                              <Badge variant={meta.variant} size="sm">
                                {meta.label}
                              </Badge>
                              <span className="text-xs font-bold text-[var(--text-primary)]">
                                {a.unit_number} — {a.vehicle_label}
                              </span>
                              {a.ro_id && a.ro_number && (
                                <Link
                                  href={`/counter/ro/${a.ro_id}`}
                                  className="text-xs font-semibold text-[var(--accent-primary)] underline"
                                >
                                  RO #{a.ro_number}
                                </Link>
                              )}
                            </div>
                            <div className="text-xs text-[var(--text-secondary)] mt-1">
                              Driver: <strong className="text-[var(--text-primary)]">{a.customer_name}</strong>{' '}
                              • DL {a.driver_license_number} ({a.driver_license_state}) •{' '}
                              {a.customer_insurance_carrier} ({a.customer_insurance_policy_no})
                            </div>
                          </div>

                          <div className="text-right text-xs tabular-nums shrink-0">
                            <div className="text-[var(--text-muted)]">Total Charges</div>
                            <div
                              data-testid={`loaner-agreement-total-${a.agreement_number}`}
                              className="text-sm font-extrabold text-[var(--text-primary)]"
                            >
                              {formatCentsBigInt(a.total_charge_cents)}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)] tabular-nums">
                          <span>
                            Out: {formatIsoShort(a.checked_out_at)} ({a.odometer_out.toLocaleString()} mi, {a.fuel_out_pct}%) • Due:{' '}
                            {formatIsoShort(a.due_back_at)}
                            {a.odometer_in !== null && a.fuel_in_pct !== null
                              ? ` • In: ${a.odometer_in.toLocaleString()} mi, ${a.fuel_in_pct}%`
                              : ''}
                          </span>
                          {a.signature_svg && (
                            <div
                              aria-label={`Signature for ${a.agreement_number}`}
                              className="rounded border border-[var(--border-subtle)] bg-white text-slate-900 px-1.5 py-0.5 h-8 w-24 overflow-hidden [&>svg]:w-full [&>svg]:h-full shrink-0"
                              dangerouslySetInnerHTML={{ __html: safeSig }}
                            />
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
                          <Link
                            href={`/counter/loaners/agreements/${a.id}/print`}
                            data-testid={`loaner-print-link-${a.id}`}
                            className="min-h-[32px] px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
                          >
                            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Print Agreement</span>
                          </Link>
                          {canReturn && (
                            <Button
                              type="button"
                              size="compact"
                              variant="primary"
                              onClick={() => setReturningAgreement(a)}
                              data-testid={`loaner-return-btn-${a.id}`}
                            >
                              Return Loaner
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </section>
        )}

        {/* ================================================================ */}
        {/* TAB 3: SHUTTLE DISPATCH                                          */}
        {/* ================================================================ */}
        {activeTab === 'shuttle' && (
          <section
            data-testid="loaners-panel-shuttle"
            className="flex flex-col gap-3 min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                Courtesy Shuttle Queue ({shuttles.length})
              </h2>
              {canDispatchShuttle && (
                <Button
                  type="button"
                  size="compact"
                  variant="primary"
                  onClick={() => setCreateShuttleOpen(true)}
                  leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="new-shuttle-request-btn"
                >
                  New Shuttle Request
                </Button>
              )}
            </div>

            {shuttles.length === 0 ? (
              <Card density="compact" padding="lg">
                <p className="text-sm text-[var(--text-muted)]">
                  No courtesy shuttle requests scheduled yet.
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {shuttles.map((r) => {
                  const dirMeta = SHUTTLE_DIRECTION_META[r.direction];
                  const stMeta = SHUTTLE_STATUS_META[r.status];
                  const isAssignedDriver = Boolean(
                    userId && r.assigned_driver_user_id === userId,
                  );
                  const canAdvanceRide = canDispatchShuttle || isAssignedDriver;
                  const terminal =
                    r.status === 'COMPLETED' || r.status === 'CANCELLED';

                  return (
                    <Card
                      key={r.id}
                      density="compact"
                      padding="md"
                      data-testid={`shuttle-request-card-${r.id}`}
                      className="flex flex-col gap-3 min-w-0"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={stMeta.variant} size="sm">
                              {stMeta.label}
                            </Badge>
                            <Badge variant={dirMeta.variant} size="sm">
                              {dirMeta.label}
                            </Badge>
                            {r.ro_id && r.ro_number && (
                              <Link
                                href={`/counter/ro/${r.ro_id}`}
                                className="text-xs font-semibold text-[var(--accent-primary)] underline"
                              >
                                RO #{r.ro_number}
                              </Link>
                            )}
                            {r.needs_child_seat && (
                              <Badge variant="monitor" size="sm">
                                Child Seat
                              </Badge>
                            )}
                          </div>
                          <div className="text-sm font-bold text-[var(--text-primary)] mt-1.5">
                            {r.passenger_name}{' '}
                            <span className="text-xs font-medium text-[var(--text-secondary)]">
                              • {r.passenger_phone} • {r.passenger_count} pax
                            </span>
                          </div>
                        </div>

                        <div className="text-right text-xs tabular-nums shrink-0">
                          <div className="text-[var(--text-muted)]">Window</div>
                          <div className="font-semibold text-[var(--text-primary)]">
                            {formatIsoShort(r.scheduled_window_start)}
                          </div>
                        </div>
                      </div>

                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1 text-xs">
                        <div>
                          <span className="font-bold text-[var(--text-primary)]">
                            Pickup:{' '}
                          </span>
                          <span className="text-[var(--text-secondary)] break-words">
                            {r.pickup_address}
                          </span>
                        </div>
                        <div>
                          <span className="font-bold text-[var(--text-primary)]">
                            Drop-Off:{' '}
                          </span>
                          <span className="text-[var(--text-secondary)] break-words">
                            {r.dropoff_address}
                          </span>
                        </div>
                        {r.assigned_driver_name && (
                          <div className="pt-0.5 text-[var(--accent-primary)] font-semibold">
                            Driver: {r.assigned_driver_name}
                          </div>
                        )}
                      </div>

                      {!terminal && (
                        <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
                          {canDispatchShuttle && r.status === 'REQUESTED' && (
                            <div className="flex flex-wrap items-end gap-2">
                              <div className="flex-1 min-w-[160px]">
                                <Select
                                  aria-label={`Driver for ${r.passenger_name}`}
                                  value={driverDraftByRide[r.id] ?? ''}
                                  onChange={(e) =>
                                    setDriverDraftByRide((prev) => ({
                                      ...prev,
                                      [r.id]: e.target.value,
                                    }))
                                  }
                                  data-testid={`shuttle-driver-picker-${r.id}`}
                                >
                                  <option value="">Select Driver…</option>
                                  {activeDrivers.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.full_name} ({m.role_code})
                                    </option>
                                  ))}
                                </Select>
                              </div>
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                loading={busyKey === `shuttle:${r.id}`}
                                onClick={() =>
                                  void handleShuttleTransition(
                                    r,
                                    'ASSIGNED',
                                    driverDraftByRide[r.id] || activeDrivers[0]?.id || null,
                                  )
                                }
                                leftIcon={<UserCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                                data-testid={`shuttle-assign-btn-${r.id}`}
                              >
                                Assign Driver
                              </Button>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {canDispatchShuttle && (
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                loading={busyKey === `shuttle:${r.id}`}
                                onClick={() => void handleShuttleTransition(r, 'CANCELLED')}
                                data-testid={`shuttle-cancel-btn-${r.id}`}
                              >
                                Cancel
                              </Button>
                            )}
                            {canAdvanceRide &&
                              (r.status === 'REQUESTED' ||
                                r.status === 'ASSIGNED') && (
                                <Button
                                  type="button"
                                  size="compact"
                                  variant="primary"
                                  loading={busyKey === `shuttle:${r.id}`}
                                  onClick={() => void handleShuttleTransition(r, 'EN_ROUTE')}
                                  data-testid={`shuttle-start-btn-${r.id}`}
                                >
                                  Start Route
                                </Button>
                              )}
                            {canAdvanceRide && r.status === 'EN_ROUTE' && (
                              <Button
                                type="button"
                                size="compact"
                                variant="pass"
                                loading={busyKey === `shuttle:${r.id}`}
                                onClick={() => void handleShuttleTransition(r, 'COMPLETED')}
                                data-testid={`shuttle-complete-btn-${r.id}`}
                              >
                                Complete Ride
                              </Button>
                            )}
                          </div>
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
      <CreateLoanerVehicleModal
        open={addVehicleOpen}
        onClose={() => setAddVehicleOpen(false)}
        onSubmit={handleCreateVehicle}
      />

      <CheckoutLoanerModal
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        vehicles={vehicles}
        initialVehicleId={checkoutInitialVehicleId}
        customers={customers}
        ros={ros}
        onSubmit={handleCreateAgreement}
      />

      <ReturnLoanerModal
        agreement={returningAgreement}
        onClose={() => setReturningAgreement(null)}
        onSubmit={handleReturnAgreement}
      />

      <CreateShuttleModal
        open={createShuttleOpen}
        onClose={() => setCreateShuttleOpen(false)}
        ros={ros}
        team={team}
        defaultPickupAddress={shopAddress}
        onSubmit={handleCreateShuttle}
      />
    </div>
  );
}
