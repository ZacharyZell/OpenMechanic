'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  FileDown,
  Lock,
  Printer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Truck,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle, Input, Select } from '@/components/ui';
import type { OldPartsReturnPref } from '@openmechanic/contracts';
import {
  ApiError,
  generateIdempotencyKey,
  publicFleetApi,
  type FleetPoDecision,
  type FleetPortalPendingApprovalDTO,
  type FleetPortalSnapshotDTO,
} from '@/lib/api-client';
import { formatCentsBigInt } from '@/lib/payroll-format';
import {
  FLEET_DOT_STATUS_META,
  FLEET_PM_STATUS_META,
  buildVehicleDisplayName,
  formatUtilizationBps,
  getPmTierLabel,
} from '@/lib/fleet-format';

export interface FleetManagerPortalClientProps {
  token: string;
  initialData?: FleetPortalSnapshotDTO | null;
  initialError?: { status: number; message: string } | null;
}

interface ApprovalFormState {
  poNumber: string;
  authorizerName: string;
  authorizerContact: string;
  oldPartsPref: OldPartsReturnPref;
  confirmOverCap: boolean;
  notes: string;
  idempotencyKey: string;
}

type VehicleFilter = 'ALL' | 'PM_ATTENTION' | 'DOT_ALERTS';

export function FleetManagerPortalClient({
  token,
  initialData = null,
  initialError = null,
}: FleetManagerPortalClientProps) {
  const [data, setData] = useState<FleetPortalSnapshotDTO | null>(initialData);
  const [loading, setLoading] = useState(!initialData && !initialError);
  const [loadError, setLoadError] = useState<{ status: number; message: string } | null>(
    initialError,
  );
  const [vehicleFilter, setVehicleFilter] = useState<VehicleFilter>('ALL');
  const [formByRevId, setFormByRevId] = useState<Record<string, ApprovalFormState>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const snap = await publicFleetApi.getSnapshot(token);
      setData(snap);
    } catch (err) {
      if (err instanceof ApiError) {
        setLoadError({ status: err.status, message: err.message });
      } else {
        setLoadError({
          status: 500,
          message: 'Unable to load Fleet Manager Portal. Verify your link and try again.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!initialData && !initialError) {
      void loadSnapshot();
    }
  }, [initialData, initialError, loadSnapshot]);

  function getFormState(pa: FleetPortalPendingApprovalDTO): ApprovalFormState {
    const existing = formByRevId[pa.ro_revision_id];
    if (existing) return existing;
    return {
      poNumber: pa.fleet_po_number ?? '',
      authorizerName: data?.policy.fleet_manager_name ?? '',
      authorizerContact:
        data?.policy.fleet_manager_phone ?? data?.fleet_account.billing_email ?? '',
      oldPartsPref: 'NOT_REQUESTED',
      confirmOverCap: false,
      notes: '',
      idempotencyKey: generateIdempotencyKey(),
    };
  }

  function updateFormState(
    pa: FleetPortalPendingApprovalDTO,
    patch: Partial<ApprovalFormState>,
  ) {
    setFormByRevId((prev) => ({
      ...prev,
      [pa.ro_revision_id]: {
        ...getFormState(pa),
        ...patch,
      },
    }));
  }

  async function handleSubmitDecision(
    pa: FleetPortalPendingApprovalDTO,
    decision: FleetPoDecision,
  ) {
    if (!data) return;
    const form = getFormState(pa);
    setActionError(null);
    setActionNotice(null);

    if (!form.authorizerName.trim() || !form.authorizerContact.trim()) {
      setActionError('Authorizer name and contact are required before submitting.');
      return;
    }

    if (decision === 'APPROVED') {
      if (data.policy.po_required && !form.poNumber.trim()) {
        setActionError('A valid Fleet PO # is required by this account policy.');
        return;
      }
      if ((!pa.within_auto_approve_cap || pa.exceeds_credit_limit) && !form.confirmOverCap) {
        setActionError(
          'Confirm the over-cap / over-credit authorization checkbox to approve this estimate.',
        );
        return;
      }
    }

    setBusyKey(`${decision}:${pa.ro_revision_id}`);
    try {
      await publicFleetApi.submitApproval(
        token,
        {
          ro_id: pa.ro_id,
          ro_revision_id: pa.ro_revision_id,
          decision,
          fleet_po_number: form.poNumber.trim() || null,
          authorizer_name: form.authorizerName.trim(),
          authorizer_contact: form.authorizerContact.trim(),
          old_parts_return_ack: form.oldPartsPref,
          old_parts_return_pref: form.oldPartsPref,
          confirm_over_cap: form.confirmOverCap,
          notes: form.notes.trim() || null,
          idempotency_key: form.idempotencyKey,
        },
        form.idempotencyKey,
      );
      setActionNotice(
        decision === 'APPROVED'
          ? `RO #${pa.ro_number} authorized${form.poNumber.trim() ? ` with PO #${form.poNumber.trim()}` : ''}.`
          : `RO #${pa.ro_number} marked declined.`,
      );
      await loadSnapshot();
    } catch (err) {
      setActionError(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit Fleet PO decision. Please try again.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  const filteredVehicles = useMemo(() => {
    const vehicles = data?.vehicles ?? [];
    if (vehicleFilter === 'PM_ATTENTION') {
      return vehicles.filter((v) => v.worst_pm_status !== 'OK');
    }
    if (vehicleFilter === 'DOT_ALERTS') {
      return vehicles.filter(
        (v) => v.dot_status === 'EXPIRED' || v.dot_status === 'EXPIRING_30D',
      );
    }
    return vehicles;
  }, [data?.vehicles, vehicleFilter]);

  if (loading && !data) {
    return (
      <div
        data-testid="fleet-portal-page"
        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-muted)]"
      >
        Loading Fleet Manager Portal...
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div
        data-testid="fleet-portal-page"
        className="flex flex-col gap-4 min-w-0"
      >
        <Card
          density="portal"
          padding="md"
          data-testid="fleet-portal-error"
          className="border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] flex flex-col gap-2"
        >
          <div className="flex items-center gap-2 text-base font-bold">
            <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>Fleet Portal Link Unavailable</span>
          </div>
          <p className="text-sm">
            {loadError?.message ||
              'This fleet portal token is invalid, expired, or revoked. Ask your service advisor to issue a new Fleet Portal invite link.'}
          </p>
        </Card>
      </div>
    );
  }

  const utilizationPctNum = Math.min(100, Math.round(data.fleet_account.utilization_bps / 100));
  const pmAttentionCount = data.summary.overdue_pm_count + data.summary.due_soon_pm_count;
  const dotAlertCount = data.summary.dot_expired_count + data.summary.dot_expiring_30d_count;

  return (
    <div
      data-testid="fleet-portal-page"
      className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
    >
      {/* Portal Header Card */}
      <Card
        density="portal"
        padding="md"
        data-testid="z65-fleet-portal-header"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
              <Building2 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              <span className="font-semibold text-[var(--text-primary)]">{data.shop.name}</span>
              {data.shop.phone && <span>· {data.shop.phone}</span>}
              {data.shop.state_reg_label && data.shop.state_reg_number && (
                <span>
                  · {data.shop.state_reg_label} {data.shop.state_reg_number}
                </span>
              )}
            </div>
            <h1 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)] break-words">
              {data.fleet_account.company_name || data.fleet_account.display_name}
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {data.fleet_account.account_code && (
                <Badge variant="accent" mono size="sm">
                  {data.fleet_account.account_code}
                </Badge>
              )}
              <Badge variant="neutral" size="sm">
                Net {data.fleet_account.net_terms_days} Terms
              </Badge>
              {data.policy.po_required && (
                <Badge variant="monitor" size="sm">
                  PO # Required
                </Badge>
              )}
              {data.policy.auto_approve_cap_cents !== null && (
                <Badge variant="pass" size="sm">
                  Auto-Approve Cap: {formatCentsBigInt(data.policy.auto_approve_cap_cents)}
                </Badge>
              )}
            </div>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              loading={loading}
              onClick={() => void loadSnapshot()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Refresh
            </Button>
          </div>
        </div>

        {/* Credit Utilization Strip (when statement scope permitted) */}
        {data.permissions.can_view_statements &&
          data.fleet_account.credit_limit_cents !== null && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5 text-xs tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--text-secondary)]">
                  Fleet Credit Utilization ({formatUtilizationBps(data.fleet_account.utilization_bps)})
                </span>
                <span className="font-bold text-[var(--text-primary)]">
                  {formatCentsBigInt(data.fleet_account.open_ar_cents)} /{' '}
                  {formatCentsBigInt(data.fleet_account.credit_limit_cents)}
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-[var(--bg-surface-alt)] overflow-hidden border border-[var(--border-subtle)]">
                <div
                  className={[
                    'h-full transition-all',
                    utilizationPctNum >= 90
                      ? 'bg-[var(--urgent-solid)]'
                      : utilizationPctNum >= 70
                        ? 'bg-[var(--monitor-solid)]'
                        : 'bg-[var(--pass-solid)]',
                  ].join(' ')}
                  style={{ width: `${utilizationPctNum}%` }}
                />
              </div>
            </div>
          )}
      </Card>

      {/* 4-Card KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <Card density="portal" padding="sm">
          <div className="text-[11px] font-semibold text-[var(--text-muted)]">Tracked Units</div>
          <div className="text-xl font-extrabold text-[var(--text-primary)] mt-0.5">
            {data.summary.vehicle_count}
          </div>
        </Card>
        <Card density="portal" padding="sm">
          <div className="text-[11px] font-semibold text-[var(--text-muted)]">
            Pending PO Approvals
          </div>
          <div className="text-xl font-extrabold text-[var(--accent-primary)] mt-0.5">
            {data.summary.pending_approval_count}
          </div>
        </Card>
        <Card density="portal" padding="sm">
          <div className="text-[11px] font-semibold text-[var(--text-muted)]">
            PM / DOT Attention
          </div>
          <div className="text-xl font-extrabold text-[var(--monitor-fg)] mt-0.5">
            {pmAttentionCount} PM
            {data.permissions.can_view_dot_compliance ? ` · ${dotAlertCount} DOT` : ''}
          </div>
        </Card>
        <Card density="portal" padding="sm">
          <div className="text-[11px] font-semibold text-[var(--text-muted)]">
            Net-{data.fleet_account.net_terms_days} Balance
          </div>
          <div className="text-xl font-extrabold text-[var(--text-primary)] mt-0.5">
            {data.permissions.can_view_statements && data.statement
              ? formatCentsBigInt(data.statement.total_ar_cents)
              : 'Restricted'}
          </div>
        </Card>
      </div>

      {actionError && (
        <div
          role="alert"
          data-testid="fleet-portal-action-error"
          className="no-print rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-xs sm:text-sm font-semibold flex items-start gap-2"
        >
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {actionNotice && (
        <div
          role="status"
          data-testid="fleet-portal-action-notice"
          className="no-print rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-xs sm:text-sm font-semibold flex items-center gap-2"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{actionNotice}</span>
        </div>
      )}

      {/* Pending PO Approvals */}
      <section
        data-testid="z65-fleet-portal-approvals"
        className="flex flex-col gap-3 min-w-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Estimates Awaiting PO Approval ({data.pending_approvals.length})</span>
          </h2>
          {!data.permissions.can_approve_estimates && (
            <Badge variant="neutral" size="sm">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Read-Only Token (Approvals Disabled)</span>
            </Badge>
          )}
        </div>

        {data.pending_approvals.length === 0 ? (
          <Card density="portal" padding="md" className="text-sm text-[var(--text-secondary)]">
            No fleet estimates are currently awaiting PO authorization.
          </Card>
        ) : (
          data.pending_approvals.map((pa) => {
            const form = getFormState(pa);
            const requiresOverCapConfirm =
              !pa.within_auto_approve_cap || pa.exceeds_credit_limit;
            return (
              <Card
                key={pa.ro_revision_id}
                density="portal"
                padding="md"
                data-testid={`fleet-portal-approval-card-${pa.ro_id}`}
                className="flex flex-col gap-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                  <div className="min-w-0 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-extrabold text-[var(--text-primary)] tabular-nums">
                        RO #{pa.ro_number}
                      </span>
                      <Badge variant="accent" size="sm">
                        Rev v{pa.revision_number} ({pa.revision_type})
                      </Badge>
                      <Badge
                        variant={pa.within_auto_approve_cap ? 'pass' : 'monitor'}
                        size="sm"
                      >
                        {pa.within_auto_approve_cap
                          ? 'Within Auto-Approve Cap'
                          : `Exceeds Cap by ${formatCentsBigInt(pa.over_cap_cents)} (Confirmation Required)`}
                      </Badge>
                      {pa.exceeds_credit_limit && (
                        <Badge variant="urgent" size="sm">
                          Exceeds Credit Limit
                        </Badge>
                      )}
                    </div>
                    <div className="text-sm font-bold text-[var(--text-primary)]">
                      {pa.vehicle_label}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] flex flex-wrap gap-2">
                      {pa.vin && <span className="mono-code">VIN {pa.vin}</span>}
                      {pa.license_plate && (
                        <span className="mono-code">Plate {pa.license_plate}</span>
                      )}
                      {pa.odometer_in !== null && (
                        <span className="tabular-nums">
                          Odo {pa.odometer_in.toLocaleString()} mi
                        </span>
                      )}
                    </div>
                    {pa.customer_concern && (
                      <div className="text-xs text-[var(--text-secondary)]">
                        Concern: {pa.customer_concern}
                      </div>
                    )}
                  </div>

                  <div className="text-left sm:text-right tabular-nums shrink-0">
                    <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
                      Estimate Total
                    </div>
                    <div className="text-xl font-extrabold text-[var(--text-primary)]">
                      {formatCentsBigInt(pa.grand_total_cents)}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      Parts {formatCentsBigInt(pa.parts_subtotal_cents)} · Labor{' '}
                      {formatCentsBigInt(pa.labor_subtotal_cents)} · Tax{' '}
                      {formatCentsBigInt(pa.tax_cents)}
                    </div>
                  </div>
                </div>

                {/* Jobs & Customer-Safe Line Items */}
                <div className="flex flex-col gap-2">
                  {pa.jobs.map((job) => (
                    <div
                      key={job.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                          {job.title}
                        </span>
                        <Badge variant="outline" size="sm">
                          {job.option_tier}
                        </Badge>
                      </div>
                      {job.customer_description && (
                        <p className="text-xs text-[var(--text-secondary)]">
                          {job.customer_description}
                        </p>
                      )}
                      <div className="divide-y divide-[var(--border-subtle)]">
                        {job.line_items.map((li) => (
                          <div
                            key={li.id}
                            className="py-1 flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="text-[var(--text-primary)] min-w-0 truncate">
                              <span className="font-semibold text-[var(--text-muted)] mr-1.5">
                                [{li.line_type}]
                              </span>
                              {li.description}
                              {li.qty > 1 ? ` × ${li.qty}` : ''}
                            </span>
                            <span className="font-semibold tabular-nums shrink-0 text-[var(--text-primary)]">
                              {formatCentsBigInt(li.line_subtotal_cents)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                {/* PO Sign-Off Form */}
                {data.permissions.can_approve_estimates && (
                  <div className="no-print rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3 flex flex-col gap-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      <Input
                        label={`Fleet PO #${data.policy.po_required ? ' (Required)' : ''}`}
                        mono
                        placeholder={
                          data.policy.po_regex_pattern
                            ? `Matches ${data.policy.po_regex_pattern}`
                            : 'e.g. PO-2026-4412'
                        }
                        value={form.poNumber}
                        onChange={(e) =>
                          updateFormState(pa, { poNumber: e.target.value })
                        }
                        data-testid="fleet-po-number-input"
                      />
                      <Input
                        label="Authorizer Name"
                        placeholder="Fleet Manager Name"
                        value={form.authorizerName}
                        onChange={(e) =>
                          updateFormState(pa, { authorizerName: e.target.value })
                        }
                        data-testid="fleet-authorizer-name-input"
                      />
                      <Input
                        label="Authorizer Contact"
                        placeholder="Email or Phone"
                        value={form.authorizerContact}
                        onChange={(e) =>
                          updateFormState(pa, { authorizerContact: e.target.value })
                        }
                        data-testid="fleet-authorizer-contact-input"
                      />
                      <Select
                        label="Old Parts Disposition"
                        value={form.oldPartsPref}
                        onChange={(e) =>
                          updateFormState(pa, {
                            oldPartsPref: e.target.value as OldPartsReturnPref,
                          })
                        }
                      >
                        <option value="NOT_REQUESTED">Shop Disposal (Standard)</option>
                        <option value="RETURN_TO_CUSTOMER">Return Old Parts</option>
                      </Select>
                    </div>

                    {requiresOverCapConfirm && (
                      <label className="rounded-md border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 flex items-start gap-2 text-xs font-semibold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={form.confirmOverCap}
                          onChange={(e) =>
                            updateFormState(pa, { confirmOverCap: e.target.checked })
                          }
                          data-testid="fleet-over-cap-checkbox"
                          className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
                        />
                        <span>
                          I confirm authorization above the account auto-approve spending cap / credit limit for {formatCentsBigInt(pa.grand_total_cents)}.
                        </span>
                      </label>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button
                        type="button"
                        variant="danger"
                        size="compact"
                        loading={busyKey === `DECLINED:${pa.ro_revision_id}`}
                        onClick={() => void handleSubmitDecision(pa, 'DECLINED')}
                        leftIcon={<XCircle className="h-4 w-4" aria-hidden="true" />}
                        data-testid="fleet-decline-po-btn"
                      >
                        Decline
                      </Button>
                      <Button
                        type="button"
                        variant="pass"
                        size="compact"
                        loading={busyKey === `APPROVED:${pa.ro_revision_id}`}
                        onClick={() => void handleSubmitDecision(pa, 'APPROVED')}
                        leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                        data-testid="po-authorize-submit-btn"
                      >
                        Authorize with PO
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            );
          })
        )}
      </section>

      {/* Fleet Roster, PM & DOT Compliance */}
      <section
        data-testid="z65-fleet-portal-vehicles"
        className="flex flex-col gap-3 min-w-0"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Truck className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Fleet Roster, PM Schedules &amp; DOT Compliance ({data.vehicles.length})</span>
          </h2>
          <div className="no-print flex flex-wrap items-center gap-2">
            {(['ALL', 'PM_ATTENTION', 'DOT_ALERTS'] as const).map((f) => (
              <Button
                key={f}
                type="button"
                size="compact"
                variant={vehicleFilter === f ? 'primary' : 'secondary'}
                onClick={() => setVehicleFilter(f)}
              >
                {f === 'ALL'
                  ? 'All Units'
                  : f === 'PM_ATTENTION'
                    ? 'PM Attention'
                    : 'DOT Alerts'}
              </Button>
            ))}
            {data.permissions.can_view_dot_compliance && (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                onClick={() => window.print()}
                leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="fleet-portal-print-dot-btn"
              >
                Print DOT / PM Compliance Sheet
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredVehicles.map((veh) => {
            const pmMeta = FLEET_PM_STATUS_META[veh.worst_pm_status];
            const dotMeta = FLEET_DOT_STATUS_META[veh.dot_status];
            return (
              <Card
                key={veh.id}
                density="portal"
                padding="md"
                data-testid={`fleet-portal-vehicle-${veh.id}`}
                className="flex flex-col gap-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-[var(--text-primary)]">
                      {buildVehicleDisplayName(veh)}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] flex flex-wrap gap-2 mt-0.5">
                      {veh.vin && <span className="mono-code">VIN {veh.vin}</span>}
                      {veh.license_plate && (
                        <span className="mono-code">
                          {veh.plate_state ? `${veh.plate_state} ` : ''}
                          {veh.license_plate}
                        </span>
                      )}
                      {veh.odometer_last !== null && (
                        <span className="tabular-nums">
                          {veh.odometer_last.toLocaleString()} {veh.odometer_unit.toLowerCase()}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant={pmMeta.variant} size="sm">
                      PM: {pmMeta.label}
                    </Badge>
                    {data.permissions.can_view_dot_compliance && (
                      <Badge variant={dotMeta.variant} size="sm">
                        {dotMeta.label}
                      </Badge>
                    )}
                  </div>
                </div>

                {veh.pm_rules.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">No active PM schedules.</p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {veh.pm_rules.map((rule) => {
                      const rMeta = FLEET_PM_STATUS_META[rule.pm_status];
                      return (
                        <div
                          key={rule.id}
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs flex flex-col gap-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold text-[var(--text-primary)]">
                              {getPmTierLabel(rule.pm_tier, true)} · {rule.title}
                            </span>
                            <Badge variant={rMeta.variant} size="sm">
                              {rMeta.label}
                            </Badge>
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)] flex flex-wrap gap-2 tabular-nums">
                            {rule.next_due_mileage !== null && (
                              <span>Next: {rule.next_due_mileage.toLocaleString()} mi</span>
                            )}
                            {rule.next_due_date && <span>Due: {rule.next_due_date}</span>}
                            {data.permissions.can_view_dot_compliance &&
                              rule.dot_inspection_tracked &&
                              rule.dot_annual_due_date && (
                                <span className="inline-flex items-center gap-1">
                                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                                  DOT Due: {rule.dot_annual_due_date}
                                  {rule.dot_decal_number ? ` (Decal ${rule.dot_decal_number})` : ''}
                                </span>
                              )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </section>

      {/* Consolidated Monthly Net-30 Statement (rendered ONLY when statement !== null) */}
      {data.statement !== null && (
        <section
          data-testid="z65-fleet-portal-statement"
          className="flex flex-col gap-3 min-w-0"
        >
          <Card density="portal" padding="md" className="flex flex-col gap-3">
            <CardHeader className="mb-0">
              <div className="flex items-center gap-2">
                <CardTitle>Consolidated Net-{data.statement.net_terms_days} Statement</CardTitle>
                <Badge variant="neutral" size="sm">
                  {data.statement.open_invoice_count} Open Invoice
                  {data.statement.open_invoice_count === 1 ? '' : 's'}
                </Badge>
              </div>
              <div className="no-print flex flex-wrap items-center gap-2">
                <a
                  href={publicFleetApi.getStatementCsvUrl(token)}
                  download
                  data-testid="fleet-portal-download-csv-btn"
                  className="min-h-[34px] px-3 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
                >
                  <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Download CSV Statement</span>
                </a>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  onClick={() => window.print()}
                  leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="fleet-portal-print-statement-btn"
                >
                  Print Statement
                </Button>
              </div>
            </CardHeader>

            {/* Aging Buckets */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 tabular-nums text-xs">
              {[
                { label: 'Current', val: data.statement.aging.current_cents },
                { label: '1–30 Days', val: data.statement.aging.days_1_30_cents },
                { label: '31–60 Days', val: data.statement.aging.days_31_60_cents },
                { label: '61–90 Days', val: data.statement.aging.days_61_90_cents },
                { label: '90+ Days', val: data.statement.aging.days_90_plus_cents },
              ].map((bucket) => (
                <div
                  key={bucket.label}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
                >
                  <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                    {bucket.label}
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                    {formatCentsBigInt(bucket.val)}
                  </div>
                </div>
              ))}
            </div>

            {/* Open Invoices — Mobile Cards (< sm) */}
            <div className="flex flex-col gap-2 sm:hidden">
              {data.statement.open_invoices.map((inv) => (
                <div
                  key={inv.invoice_id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs flex flex-col gap-1 tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2 font-bold">
                    <span>
                      INV #{inv.invoice_number} · RO #{inv.ro_number}
                    </span>
                    <span>{formatCentsBigInt(inv.balance_due_cents)}</span>
                  </div>
                  <div className="text-[var(--text-secondary)]">
                    {inv.vehicle_label || 'Fleet Unit'}
                    {inv.fleet_po_number ? ` · PO #${inv.fleet_po_number}` : ''}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Due {inv.ar_due_date ?? 'Upon Receipt'}
                    {inv.days_past_due > 0 ? ` (${inv.days_past_due}d past due)` : ''}
                  </div>
                </div>
              ))}
            </div>

            {/* Open Invoices — Desktop/Tablet Table (sm+) */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                    <th className="py-2 px-3">Invoice / RO</th>
                    <th className="py-2 px-3">PO #</th>
                    <th className="py-2 px-3">Unit</th>
                    <th className="py-2 px-3">Due Date</th>
                    <th className="py-2 px-3 text-right">Total</th>
                    <th className="py-2 px-3 text-right">Paid</th>
                    <th className="py-2 px-3 text-right">Balance Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {data.statement.open_invoices.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-4 px-3 text-center text-[var(--text-muted)]">
                        $0.00 open AR balance.
                      </td>
                    </tr>
                  ) : (
                    data.statement.open_invoices.map((inv) => (
                      <tr key={inv.invoice_id}>
                        <td className="py-2 px-3 font-semibold whitespace-nowrap">
                          #{inv.invoice_number} (RO #{inv.ro_number})
                        </td>
                        <td className="py-2 px-3 mono-code whitespace-nowrap">
                          {inv.fleet_po_number || '—'}
                        </td>
                        <td className="py-2 px-3">
                          {inv.vehicle_label || '—'}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          {inv.ar_due_date ?? '—'}
                          {inv.days_past_due > 0 ? ` (${inv.days_past_due}d)` : ''}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {formatCentsBigInt(inv.grand_total_cents)}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {formatCentsBigInt(inv.amount_paid_cents)}
                        </td>
                        <td className="py-2 px-3 text-right font-bold whitespace-nowrap">
                          {formatCentsBigInt(inv.balance_due_cents)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </section>
      )}
    </div>
  );
}
