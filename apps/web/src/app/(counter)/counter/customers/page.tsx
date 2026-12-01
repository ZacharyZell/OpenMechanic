'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Archive,
  Building2,
  Car,
  CheckCircle2,
  ClipboardList,
  Plus,
  Receipt,
  Search,
  Sparkles,
  User,
} from 'lucide-react';
import type { Customer, Vehicle } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
} from '@/components/ui';
import {
  ApiError,
  apiFetch,
  crmApi,
  formatCents,
  type CrmCustomerListItem,
  type LegacyRoArchiveItem,
} from '@/lib/api-client';

interface NormalizedTimeline {
  customer: Customer & { display_name: string };
  vehicles: Vehicle[];
  repair_orders: Array<{
    id: string;
    ro_number: number;
    lane_status: string;
    vehicle_label: string;
    customer_concern: string | null;
    subtotal_cents: number;
    created_at: string;
  }>;
  declined_jobs: Array<{
    id: string;
    ro_id: string;
    ro_number: number;
    vehicle_id: string;
    vehicle_label: string;
    title: string;
    customer_description: string | null;
    approval_status: string;
    estimated_subtotal_cents: number;
  }>;
  open_invoices: Array<{
    id: string;
    invoice_number: number;
    ro_number?: number;
    balance_due_cents: number;
    grand_total_cents: number;
    ar_due_date: string | null;
    status: string;
  }>;
  legacy_history: Array<{
    id: string;
    source_system: string;
    legacy_ro_number: string;
    vin: string | null;
    customer_name: string | null;
    closed_at: string | null;
  }>;
}

function normalizeTimeline(raw: Record<string, unknown>): NormalizedTimeline {
  const cust = (raw.customer ?? {}) as Customer & { display_name?: string };
  const displayName =
    cust.display_name ||
    cust.company_name ||
    [cust.first_name, cust.last_name].filter(Boolean).join(' ') ||
    'Customer';

  const rawRos = Array.isArray(raw.recent_ros)
    ? raw.recent_ros
    : Array.isArray(raw.repair_orders)
      ? raw.repair_orders
      : [];

  const rawDeclined = Array.isArray(raw.declined_jobs) ? raw.declined_jobs : [];
  const rawLegacy = Array.isArray(raw.legacy_history)
    ? raw.legacy_history
    : Array.isArray(raw.legacy_archive)
      ? raw.legacy_archive
      : [];

  return {
    customer: { ...cust, display_name: displayName },
    vehicles: Array.isArray(raw.vehicles) ? (raw.vehicles as Vehicle[]) : [],
    repair_orders: rawRos.map((r) => {
      const row = r as Record<string, unknown>;
      return {
        id: String(row.id ?? ''),
        ro_number: Number(row.ro_number ?? 0),
        lane_status: String(row.lane_status ?? ''),
        vehicle_label:
          (row.vehicle_label as string) ||
          [row.year, row.make, row.model].filter(Boolean).join(' ') ||
          'Vehicle',
        customer_concern: (row.customer_concern as string | null) ?? null,
        subtotal_cents: Number(row.grand_total_cents ?? row.subtotal_cents ?? 0),
        created_at: String(row.created_at ?? ''),
      };
    }),
    declined_jobs: rawDeclined.map((j) => {
      const row = j as Record<string, unknown>;
      return {
        id: String(row.id ?? ''),
        ro_id: String(row.ro_id ?? ''),
        ro_number: Number(row.ro_number ?? 0),
        vehicle_id: String(row.vehicle_id ?? ''),
        vehicle_label: String(row.vehicle_label ?? 'Vehicle'),
        title: String(row.title ?? 'Declined Job'),
        customer_description: (row.customer_description as string | null) ?? null,
        approval_status: String(row.approval_status ?? 'DECLINED'),
        estimated_subtotal_cents: Number(
          row.estimated_subtotal_cents ?? row.estimated_total_cents ?? 0,
        ),
      };
    }),
    open_invoices: Array.isArray(raw.open_invoices)
      ? (raw.open_invoices as NormalizedTimeline['open_invoices'])
      : [],
    legacy_history: rawLegacy as Array<
      Pick<
        LegacyRoArchiveItem,
        'id' | 'source_system' | 'legacy_ro_number' | 'vin' | 'customer_name' | 'closed_at'
      >
    >,
  };
}

export default function CrmCustomersPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'RETAIL' | 'FLEET'>('ALL');
  const [customers, setCustomers] = useState<CrmCustomerListItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [timeline, setTimeline] = useState<NormalizedTimeline | null>(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    message: string;
    roId?: string;
    roNumber?: number;
  } | null>(null);

  // Per-vehicle inline labor rate override draft state
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});

  const loadCustomers = useCallback(async () => {
    setLoadingList(true);
    setErrorMsg(null);
    try {
      const res = await crmApi.listCustomers({
        q: searchQuery.trim() || undefined,
        type: typeFilter === 'ALL' ? undefined : typeFilter,
      });
      const mapped = (res.customers ?? []).map((c) => {
        const raw = c as CrmCustomerListItem & { ro_count?: number };
        return {
          ...raw,
          display_name:
            raw.display_name ||
            raw.company_name ||
            [raw.first_name, raw.last_name].filter(Boolean).join(' ') ||
            'Customer',
        };
      });
      setCustomers(mapped);
      setSelectedCustomerId((prev) => {
        if (prev && mapped.some((c) => c.id === prev)) return prev;
        return mapped[0]?.id ?? '';
      });
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load customers. Sign in first.',
      );
    } finally {
      setLoadingList(false);
    }
  }, [searchQuery, typeFilter]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  const loadTimeline = useCallback(async (customerId: string) => {
    if (!customerId) {
      setTimeline(null);
      return;
    }
    setLoadingTimeline(true);
    try {
      const raw = await apiFetch<Record<string, unknown>>(
        `/v1/customers/${encodeURIComponent(customerId)}/timeline`,
      );
      const norm = normalizeTimeline(raw);
      setTimeline(norm);
      const nextDrafts: Record<string, string> = {};
      for (const v of norm.vehicles) {
        nextDrafts[v.id] =
          v.override_labor_rate_cents !== null &&
          v.override_labor_rate_cents !== undefined
            ? (v.override_labor_rate_cents / 100).toFixed(2)
            : '';
      }
      setRateDrafts(nextDrafts);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to load customer timeline.',
      );
    } finally {
      setLoadingTimeline(false);
    }
  }, []);

  useEffect(() => {
    void loadTimeline(selectedCustomerId);
  }, [selectedCustomerId, loadTimeline]);

  async function handleSaveVehicleRate(vehicle: Vehicle, clear = false) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const draftVal = rateDrafts[vehicle.id] ?? '';
      const overrideCents =
        clear || draftVal.trim() === ''
          ? null
          : Math.round((Number.parseFloat(draftVal) || 0) * 100);

      await crmApi.updateVehicle(vehicle.id, {
        override_labor_rate_cents: overrideCents,
        expected_version: vehicle.version,
      });
      setFeedback({
        message:
          overrideCents !== null
            ? `Saved vehicle labor rate override (${formatCents(overrideCents)}/hr).`
            : 'Cleared vehicle labor rate override.',
      });
      await loadTimeline(selectedCustomerId);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update vehicle rate.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRequoteDeclined(job: NormalizedTimeline['declined_jobs'][number]) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        target_ro_id?: string;
        ro_number?: number;
        ro?: { id: string; ro_number: number };
      }>(`/v1/repair-orders/${encodeURIComponent(job.ro_id)}/requote-declined`, {
        method: 'POST',
        body: { declined_job_id: job.id },
      });
      const targetRoId = res.target_ro_id ?? res.ro?.id;
      const targetRoNum = res.ro_number ?? res.ro?.ro_number;
      setFeedback({
        message: `Re-quoted "${job.title}" into RO #${targetRoNum ?? ''}.`,
        roId: targetRoId,
        roNumber: targetRoNum,
      });
      await loadTimeline(selectedCustomerId);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to re-quote declined job.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="z13-crm-fleet" className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            CRM, Fleet Accounts &amp; Vehicle History
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Search customers, fleets, VINs &amp; plates; configure per-vehicle fleet labor rate overrides; and re-quote declined recommendations.
          </p>
        </div>

        <Link href="/counter/intake">
          <Button
            type="button"
            variant="primary"
            size="compact"
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            New Vehicle Intake
          </Button>
        </Link>
      </div>

      {/* Search & Filter Strip */}
      <Card density="compact" padding="sm">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex-1 min-w-[220px]">
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, company, phone, email, VIN, or license plate..."
              leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
              data-testid="crm-search-input"
            />
          </div>
          <div className="flex items-center gap-1.5">
            {(['ALL', 'RETAIL', 'FLEET'] as const).map((t) => (
              <Button
                key={t}
                type="button"
                variant={typeFilter === t ? 'primary' : 'secondary'}
                size="compact"
                onClick={() => setTypeFilter(t)}
                data-testid={`crm-filter-${t}`}
              >
                {t}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {feedback && (
        <div
          data-testid="crm-feedback-banner"
          className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{feedback.message}</span>
          </div>
          {feedback.roId && (
            <Link
              href={`/counter/ro/${feedback.roId}`}
              className="underline font-bold"
              data-testid="crm-open-requoted-ro"
            >
              Open RO #{feedback.roNumber ?? ''} →
            </Link>
          )}
        </div>
      )}

      {/* Split Pane: Customer Directory (4 cols) + Customer Timeline (8 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <Card
          density="compact"
          padding="sm"
          className="lg:col-span-4 flex flex-col gap-2 max-h-[72dvh] overflow-y-auto"
        >
          <div className="text-xs font-bold uppercase text-[var(--text-muted)] px-1">
            Accounts ({customers.length})
          </div>
          {loadingList && customers.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              Loading accounts...
            </div>
          ) : customers.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              No matching customers or fleets.
            </div>
          ) : (
            customers.map((c) => {
              const active = c.id === selectedCustomerId;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedCustomerId(c.id)}
                  data-testid={`crm-customer-${c.id}`}
                  className={[
                    'w-full text-left rounded-lg border p-2.5 flex flex-col gap-1 transition-colors cursor-pointer',
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)] ring-2 ring-[var(--focus-ring)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface)]',
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--text-primary)] truncate flex items-center gap-1.5">
                      {c.customer_type === 'FLEET' ? (
                        <Building2 className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      ) : (
                        <User className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                      )}
                      <span className="truncate">{c.display_name}</span>
                    </span>
                    <Badge
                      variant={c.customer_type === 'FLEET' ? 'accent' : 'neutral'}
                      size="sm"
                    >
                      {c.customer_type}
                    </Badge>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-1">
                    <span className="mono-code">{c.phone_e164 ?? c.email ?? 'No contact'}</span>
                    <span className="tabular-nums">
                      {c.vehicle_count ?? 0} veh ·{' '}
                      {(c.open_ar_cents ?? 0) > 0
                        ? `AR ${formatCents(c.open_ar_cents ?? 0)}`
                        : 'Paid'}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </Card>

        {/* Timeline Detail */}
        <div className="lg:col-span-8 flex flex-col gap-4 min-w-0">
          {loadingTimeline || !timeline ? (
            <Card density="compact" padding="lg">
              <div className="text-xs text-[var(--text-muted)]">
                {loadingTimeline
                  ? 'Loading customer & vehicle timeline...'
                  : 'Select an account to view vehicles, declined work, and history.'}
              </div>
            </Card>
          ) : (
            <>
              {/* Account Header */}
              <Card density="compact" padding="md">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
                        {timeline.customer.display_name}
                      </h2>
                      <Badge
                        variant={
                          timeline.customer.customer_type === 'FLEET'
                            ? 'accent'
                            : 'neutral'
                        }
                      >
                        {timeline.customer.customer_type}
                      </Badge>
                      {timeline.customer.payment_terms_days > 0 && (
                        <Badge variant="outline">
                          Net {timeline.customer.payment_terms_days}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-1 flex flex-wrap gap-3">
                      {timeline.customer.phone_e164 && (
                        <span className="mono-code">
                          {timeline.customer.phone_e164}
                        </span>
                      )}
                      {timeline.customer.email && (
                        <span>{timeline.customer.email}</span>
                      )}
                      {timeline.customer.fleet_credit_limit_cents ? (
                        <span className="tabular-nums">
                          Credit Limit:{' '}
                          {formatCents(timeline.customer.fleet_credit_limit_cents)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {timeline.customer.customer_type === 'FLEET' && (
                      <Link
                        href={`/counter/fleet?customerId=${encodeURIComponent(timeline.customer.id)}`}
                        data-testid="customer-open-fleet-hub"
                        className="min-h-[32px] px-3 py-1 rounded-md border border-[var(--accent-primary)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--accent-primary)] inline-flex items-center gap-1.5"
                      >
                        <span>Manage in Fleet Hub →</span>
                      </Link>
                    )}
                    <Link
                      href={`/counter/customers/${timeline.customer.id}/statement`}
                      data-testid="crm-open-statement-link"
                    >
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        leftIcon={<Receipt className="h-3.5 w-3.5" aria-hidden="true" />}
                      >
                        AR Statement →
                      </Button>
                    </Link>
                  </div>
                </div>
              </Card>

              {/* Vehicles + Fleet Labor Rate Override Editor */}
              <Card density="compact" padding="md">
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <Car className="h-4 w-4 text-[var(--accent-primary)]" />
                    <CardTitle>
                      Vehicles &amp; Per-Vehicle Labor Rate Override (
                      {timeline.vehicles.length})
                    </CardTitle>
                  </div>
                </CardHeader>

                <div className="flex flex-col gap-2.5">
                  {timeline.vehicles.map((v) => {
                    const label =
                      [v.year, v.make, v.model, v.trim]
                        .filter(Boolean)
                        .join(' ') || 'Vehicle';
                    return (
                      <div
                        key={v.id}
                        data-testid={`crm-vehicle-${v.id}`}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-wrap items-end justify-between gap-3"
                      >
                        <div>
                          <div className="text-xs font-bold text-[var(--text-primary)]">
                            {label}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap gap-2 mt-0.5">
                            {v.vin && <span className="mono-code">VIN {v.vin}</span>}
                            {v.license_plate && (
                              <span className="mono-code">
                                Plate {v.license_plate} {v.plate_state ?? ''}
                              </span>
                            )}
                            {v.odometer_last !== null && (
                              <span className="tabular-nums">
                                {v.odometer_last.toLocaleString()} {v.odometer_unit}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-end gap-2">
                          <div className="w-36">
                            <Input
                              label="Override Rate ($/hr)"
                              type="number"
                              step="0.01"
                              min="0"
                              className="tabular-nums"
                              value={rateDrafts[v.id] ?? ''}
                              onChange={(e) =>
                                setRateDrafts((prev) => ({
                                  ...prev,
                                  [v.id]: e.target.value,
                                }))
                              }
                              placeholder="Shop Default"
                              data-testid={`vehicle-rate-input-${v.id}`}
                            />
                          </div>
                          <Button
                            type="button"
                            variant="primary"
                            size="md"
                            loading={busy}
                            onClick={() => void handleSaveVehicleRate(v, false)}
                            data-testid={`save-vehicle-rate-${v.id}`}
                          >
                            Save Rate
                          </Button>
                          {v.override_labor_rate_cents !== null && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="md"
                              loading={busy}
                              onClick={() => void handleSaveVehicleRate(v, true)}
                            >
                              Clear
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>

              {/* Declined / Deferred Recommendations -> 1-Click Re-Quote */}
              <Card density="compact" padding="md">
                <CardHeader>
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[var(--monitor-fg)]" />
                    <CardTitle>
                      Declined &amp; Deferred Recommendations (
                      {timeline.declined_jobs.length})
                    </CardTitle>
                  </div>
                </CardHeader>

                {timeline.declined_jobs.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    No declined or deferred recommendations on file.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {timeline.declined_jobs.map((dj) => (
                      <div
                        key={dj.id}
                        data-testid={`declined-job-${dj.id}`}
                        className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] p-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-[var(--text-primary)]">
                              {dj.title}
                            </span>
                            <Badge variant="monitor" size="sm">
                              {dj.approval_status}
                            </Badge>
                            <span className="mono-code text-[11px] text-[var(--text-muted)]">
                              From RO #{dj.ro_number} · {dj.vehicle_label}
                            </span>
                          </div>
                          {dj.customer_description && (
                            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                              {dj.customer_description}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5">
                          <span className="tabular-nums text-xs font-bold">
                            Est. {formatCents(dj.estimated_subtotal_cents)}
                          </span>
                          <Button
                            type="button"
                            variant="primary"
                            size="compact"
                            loading={busy}
                            onClick={() => void handleRequoteDeclined(dj)}
                            data-testid={`requote-btn-${dj.id}`}
                          >
                            Re-Quote into RO
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              {/* Active / Recent ROs + Open A/R + Legacy History */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Card density="compact" padding="md">
                  <CardHeader>
                    <div className="flex items-center gap-2">
                      <ClipboardList className="h-4 w-4 text-[var(--accent-primary)]" />
                      <CardTitle>
                        Repair Orders ({timeline.repair_orders.length})
                      </CardTitle>
                    </div>
                  </CardHeader>
                  <div className="flex flex-col gap-1.5">
                    {timeline.repair_orders.map((ro) => (
                      <Link
                        key={ro.id}
                        href={`/counter/ro/${ro.id}`}
                        className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs hover:border-[var(--accent-primary)]"
                      >
                        <div className="min-w-0">
                          <span className="mono-code font-bold text-[var(--accent-primary)]">
                            #{ro.ro_number}
                          </span>{' '}
                          <span className="font-semibold">{ro.vehicle_label}</span>
                          <div className="text-[11px] text-[var(--text-muted)] truncate">
                            {ro.customer_concern ?? ro.lane_status}
                          </div>
                        </div>
                        <span className="tabular-nums font-bold shrink-0">
                          {formatCents(ro.subtotal_cents)}
                        </span>
                      </Link>
                    ))}
                  </div>
                </Card>

                <Card density="compact" padding="md" className="flex flex-col gap-3">
                  <div>
                    <div className="flex items-center gap-2 mb-2">
                      <Receipt className="h-4 w-4 text-[var(--monitor-fg)]" />
                      <span className="text-sm font-bold">
                        Open A/R Invoices ({timeline.open_invoices.length})
                      </span>
                    </div>
                    {timeline.open_invoices.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)]">
                        No open invoices.
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {timeline.open_invoices.map((inv) => (
                          <div
                            key={inv.id}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between text-xs"
                          >
                            <span className="mono-code font-bold">
                              INV #{inv.invoice_number}
                            </span>
                            <span className="tabular-nums font-bold text-[var(--urgent-fg)]">
                              Due {formatCents(inv.balance_due_cents)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-[var(--border-subtle)]">
                    <div className="flex items-center gap-2 mb-2">
                      <Archive className="h-4 w-4 text-[var(--text-muted)]" />
                      <span className="text-sm font-bold">
                        Legacy Archive ({timeline.legacy_history.length})
                      </span>
                    </div>
                    {timeline.legacy_history.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)]">
                        No imported legacy ROs matched.
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {timeline.legacy_history.map((leg) => (
                          <div
                            key={leg.id}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 flex items-center justify-between text-xs"
                          >
                            <span className="mono-code font-semibold">
                              {leg.source_system} · {leg.legacy_ro_number}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {leg.closed_at
                                ? new Date(leg.closed_at).toLocaleDateString()
                                : 'Archived'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
