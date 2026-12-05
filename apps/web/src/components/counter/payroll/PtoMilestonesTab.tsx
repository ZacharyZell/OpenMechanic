'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CalendarCheck,
  CheckCircle2,
  Gift,
  RefreshCw,
  Save,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle, Input } from '@/components/ui';
import {
  ApiError,
  payrollApi,
  type EmployeePtoProfileDto,
  type PtoRequestDto,
  type PtoRequestStatus,
  type ShopPayrollSettingsResponse,
  type ShopPayrollV126Settings,
  type UpdateShopPayrollV126SettingsBody,
  type VacationMilestoneTier,
} from '@/lib/api-client';
import {
  PTO_STATUS_LABELS,
  PTO_TYPE_LABELS,
  formatEnumDisplayLabel,
} from '@/lib/display-labels';
import { formatMinutesAsHoursBigInt } from '@/lib/payroll-format';

const DEFAULT_MILESTONES: VacationMilestoneTier[] = [
  { min_years: 0, annual_hours: 0 },
  { min_years: 1, annual_hours: 40 },
  { min_years: 3, annual_hours: 80 },
  { min_years: 5, annual_hours: 120 },
];

export interface PtoMilestonesTabProps {
  canManagePayroll: boolean;
  settings: (ShopPayrollSettingsResponse | ShopPayrollV126Settings) | null;
  onSaveMilestones: (body: UpdateShopPayrollV126SettingsBody) => Promise<void>;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}

export function PtoMilestonesTab({
  canManagePayroll,
  settings,
  onSaveMilestones,
  onError,
  onNotice,
}: PtoMilestonesTabProps) {
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<EmployeePtoProfileDto[]>([]);
  const [requests, setRequests] = useState<PtoRequestDto[]>([]);
  const [requestFilter, setRequestFilter] = useState<PtoRequestStatus | 'ALL'>('ALL');
  const [hireDates, setHireDates] = useState<Record<string, string>>({});
  const [milestones, setMilestones] = useState<VacationMilestoneTier[]>(DEFAULT_MILESTONES);
  const [resetYear, setResetYear] = useState<string>(() =>
    String(new Date().getFullYear()),
  );
  const [accrueAsOf, setAccrueAsOf] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const loadPtoData = useCallback(async () => {
    setLoading(true);
    try {
      const [profilesRes, requestsRes] = await Promise.all([
        payrollApi.getPtoProfiles(),
        payrollApi.listPtoRequests(requestFilter),
      ]);
      const profList = profilesRes.profiles ?? [];
      setProfiles(profList);
      const nextHireDates: Record<string, string> = {};
      for (const p of profList) {
        nextHireDates[p.user_id] = p.hire_date;
      }
      setHireDates(nextHireDates);

      const loadedMilestones =
        profilesRes.milestones ??
        (settings && 'vacation_milestones' in settings
          ? settings.vacation_milestones
          : undefined);
      if (loadedMilestones && loadedMilestones.length > 0) {
        setMilestones(loadedMilestones);
      }

      const reqList = Array.isArray(requestsRes)
        ? requestsRes
        : (requestsRes.requests ?? []);
      setRequests(reqList);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to load PTO & hire-date profiles.');
    } finally {
      setLoading(false);
    }
  }, [onError, requestFilter, settings]);

  useEffect(() => {
    void loadPtoData();
  }, [loadPtoData]);

  async function handleDecision(req: PtoRequestDto, decision: 'APPROVE' | 'DENY') {
    setBusyKey(`decide:${req.id}`);
    onError(null);
    onNotice(null);
    try {
      await payrollApi.decidePtoRequest(req.id, {
        decision,
        review_note: reviewNotes[req.id]?.trim() || null,
      });
      await loadPtoData();
      onNotice(
        decision === 'APPROVE'
          ? `Approved ${req.employee_name}'s ${formatEnumDisplayLabel(PTO_TYPE_LABELS, req.pto_type)} request.`
          : `Denied ${req.employee_name}'s time-off request.`,
      );
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to update PTO request.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveHireDates() {
    if (profiles.length === 0) return;
    setBusyKey('save-profiles');
    onError(null);
    onNotice(null);
    try {
      await payrollApi.updatePtoProfiles({
        profiles: profiles.map((p) => ({
          user_id: p.user_id,
          hire_date: hireDates[p.user_id] || p.hire_date,
        })),
      });
      await loadPtoData();
      onNotice('Employee hire dates & vacation tenure tiers updated.');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to save hire dates.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRunJan1Reset() {
    const parsedYear = Number.parseInt(resetYear, 10);
    setBusyKey('jan1-reset');
    onError(null);
    onNotice(null);
    try {
      const res = await payrollApi.runJan1SickReset(
        Number.isFinite(parsedYear) ? { year: parsedYear } : {},
      );
      await loadPtoData();
      onNotice(
        `Jan 1 40h CA Sick Leave reset complete for ${res.year ?? resetYear} (${res.reset_count ?? 0} employee(s) refreshed, unused prior-year sick balance expired).`,
      );
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to run Jan 1 Sick Leave reset.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleAccrueVacation() {
    setBusyKey('accrue-vac');
    onError(null);
    onNotice(null);
    try {
      const res = await payrollApi.accrueVacation(
        accrueAsOf ? { as_of_date: accrueAsOf } : {},
      );
      await loadPtoData();
      onNotice(
        `Weekly vacation accrual synced through ${res.as_of_date ?? accrueAsOf} (${res.accrued_count ?? 0} employee(s) updated).`,
      );
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to run vacation accrual.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveMilestonesClick() {
    setBusyKey('save-milestones');
    onError(null);
    onNotice(null);
    try {
      const sorted = [...milestones].sort((a, b) => a.min_years - b.min_years);
      await onSaveMilestones({ vacation_milestones: sorted });
      await loadPtoData();
      onNotice('Vacation tenure milestone tiers saved.');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to save milestone tiers.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section data-testid="z71-pto-milestones-section" className="flex flex-col gap-4 min-w-0">
      {/* CA SB 616 Jan-1 Sick Reset & Weekly Vacation Accrual Strip */}
      <Card density="compact" padding="md" className="flex flex-col gap-3 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)] flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--pass-fg)] shrink-0" aria-hidden="true" />
              <span>CA Sick Leave (40h Jan 1 Front-Load) &amp; Earned Vacation Accrual</span>
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              CA Sick resets cleanly to <strong>40.00h</strong> on Jan 1 with <strong>no carryover</strong>. Earned Vacation carries over and steps up automatically on each employee&apos;s hire anniversary.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="w-[100px]">
              <Input
                type="number"
                min={2000}
                max={2100}
                label="Sick Year"
                value={resetYear}
                onChange={(e) => setResetYear(e.target.value)}
                data-testid="pto-reset-year-input"
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              loading={busyKey === 'jan1-reset'}
              onClick={() => void handleRunJan1Reset()}
              leftIcon={<CalendarCheck className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="pto-run-jan1-reset-btn"
            >
              Run Jan 1 40h Sick Reset
            </Button>
            <div className="min-w-[155px]">
              <Input
                type="date"
                label="Accrue Through"
                value={accrueAsOf}
                onChange={(e) => setAccrueAsOf(e.target.value)}
                data-testid="pto-accrue-date-input"
              />
            </div>
            <Button
              type="button"
              variant="primary"
              size="compact"
              loading={busyKey === 'accrue-vac'}
              onClick={() => void handleAccrueVacation()}
              leftIcon={<Gift className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="pto-accrue-vacation-btn"
            >
              Accrue Weekly Vacation
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="compact"
              loading={loading}
              onClick={() => void loadPtoData()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Refresh
            </Button>
          </div>
        </div>
      </Card>

      {/* PTO Requests Inbox */}
      <Card density="compact" padding="md" className="flex flex-col gap-3 min-w-0">
        <CardHeader className="mb-0 flex-wrap">
          <div className="flex items-center gap-2">
            <CardTitle>Digital PTO Requests Inbox</CardTitle>
            <Badge variant="monitor" size="sm">
              {requests.filter((r) => r.status === 'PENDING').length} Pending
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'PENDING', 'APPROVED', 'DENIED', 'APPLIED'] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setRequestFilter(status)}
                className={[
                  'min-h-[30px] px-2.5 py-1 rounded-md border text-xs font-semibold cursor-pointer',
                  requestFilter === status
                    ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                    : 'bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-strong)] hover:bg-[var(--bg-surface-alt)]',
                ].join(' ')}
              >
                {status === 'ALL' ? 'All' : formatEnumDisplayLabel(PTO_STATUS_LABELS, status)}
              </button>
            ))}
          </div>
        </CardHeader>

        <div className="relative w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
          <table
            data-testid="pto-requests-inbox"
            className="w-full text-left border-collapse text-xs tabular-nums"
          >
            <thead>
              <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2 px-3">Employee</th>
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3">Date</th>
                <th className="py-2 px-3 text-right">Hours</th>
                <th className="py-2 px-3">Reason</th>
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3 text-right">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {requests.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-3 text-center text-[var(--text-muted)]">
                    No PTO requests match this filter yet.
                  </td>
                </tr>
              ) : (
                requests.map((req) => {
                  const statusVariant =
                    req.status === 'APPROVED' || req.status === 'APPLIED'
                      ? 'pass'
                      : req.status === 'DENIED'
                        ? 'urgent'
                        : 'monitor';
                  return (
                    <tr key={req.id} data-testid={`pto-request-row-${req.id}`}>
                      <td className="py-2 px-3 font-bold text-[var(--text-primary)]">
                        {req.employee_name}
                      </td>
                      <td className="py-2 px-3">
                        <Badge variant="outline" size="sm">
                          {formatEnumDisplayLabel(PTO_TYPE_LABELS, req.pto_type)}
                        </Badge>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">{req.request_date}</td>
                      <td className="py-2 px-3 text-right font-bold">
                        {(req.hours_requested_hundredths / 100).toFixed(2)}h
                      </td>
                      <td className="py-2 px-3 max-w-[260px]">
                        <div>{req.reason}</div>
                        {req.review_note && (
                          <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                            Note: {req.review_note}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3">
                        <Badge variant={statusVariant} size="sm">
                          {formatEnumDisplayLabel(PTO_STATUS_LABELS, req.status)}
                        </Badge>
                      </td>
                      <td className="py-2 px-3 text-right">
                        {req.status === 'PENDING' ? (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <input
                              type="text"
                              placeholder="Optional note..."
                              value={reviewNotes[req.id] ?? ''}
                              onChange={(e) =>
                                setReviewNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                              }
                              className="min-h-[32px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-base sm:text-xs w-[140px]"
                            />
                            <Button
                              type="button"
                              size="compact"
                              variant="pass"
                              loading={busyKey === `decide:${req.id}`}
                              onClick={() => void handleDecision(req, 'APPROVE')}
                              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                              data-testid={`pto-approve-${req.id}`}
                            >
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="compact"
                              variant="danger"
                              loading={busyKey === `decide:${req.id}`}
                              onClick={() => void handleDecision(req, 'DENY')}
                              leftIcon={<XCircle className="h-3.5 w-3.5" aria-hidden="true" />}
                              data-testid={`pto-deny-${req.id}`}
                            >
                              Deny
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-[var(--text-muted)]">
                            {req.reviewed_by_name ? `By ${req.reviewed_by_name}` : 'Recorded'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Hire Dates & Balances + Tenure Milestone Tiers */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <Card density="compact" padding="md" className="xl:col-span-8 flex flex-col gap-3 min-w-0">
          <CardHeader className="mb-0 flex-wrap">
            <CardTitle>Hire Dates &amp; Sick / Vacation Balances</CardTitle>
            <Button
              type="button"
              variant="primary"
              size="compact"
              loading={busyKey === 'save-profiles'}
              onClick={() => void handleSaveHireDates()}
              leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="pto-save-profiles-btn"
            >
              Save Hire Dates
            </Button>
          </CardHeader>

          <div className="relative w-full max-w-full min-w-0 overflow-x-auto rounded-lg border border-[var(--border-subtle)]">
            <table
              data-testid="pto-profiles-table"
              className="w-full text-left border-collapse text-xs tabular-nums"
            >
              <thead>
                <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                  <th className="py-2 px-3">Employee</th>
                  <th className="py-2 px-3">Hire Date</th>
                  <th className="py-2 px-3">Tenure / Vac Tier</th>
                  <th className="py-2 px-3 text-right">CA Paid Sick (No Rollover)</th>
                  <th className="py-2 px-3 text-right">Earned Vacation (Carries Over)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                {profiles.map((p) => (
                  <tr key={p.user_id} data-testid={`pto-profile-row-${p.user_id}`}>
                    <td className="py-2 px-3">
                      <div className="font-bold text-[var(--text-primary)]">
                        {p.employee_name}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {p.role_code}
                      </div>
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="date"
                        value={hireDates[p.user_id] ?? p.hire_date}
                        onChange={(e) =>
                          setHireDates((prev) => ({ ...prev, [p.user_id]: e.target.value }))
                        }
                        data-testid={`pto-hire-date-${p.user_id}`}
                        className="min-h-[34px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-base sm:text-xs"
                      />
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-bold">{p.completed_years} yr(s)</div>
                      <div className="text-xs text-[var(--accent-primary)] font-semibold">
                        {p.vacation_annual_hours}h/yr tier
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right">
                      <div className="font-extrabold text-[var(--text-primary)]">
                        {formatMinutesAsHoursBigInt(p.sick_balance_minutes)}h
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {p.is_sick_eligible
                          ? `Granted ${p.sick_granted_year ?? '—'}`
                          : `Eligible ${p.sick_eligible_date}`}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right">
                      <div className="font-extrabold text-[var(--pass-fg)]">
                        {formatMinutesAsHoursBigInt(p.vacation_balance_minutes)}h
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        YTD {formatMinutesAsHoursBigInt(p.vacation_accrued_ytd_minutes)}h
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Tenure Vacation Milestone Tiers */}
        <Card
          density="compact"
          padding="md"
          data-testid="pto-milestones-card"
          className="xl:col-span-4 flex flex-col gap-3 min-w-0"
        >
          <CardHeader className="mb-0 flex-wrap">
            <CardTitle>Tenure Vacation Milestones</CardTitle>
            {canManagePayroll ? (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                loading={busyKey === 'save-milestones'}
                onClick={() => void handleSaveMilestonesClick()}
                data-testid="pto-save-milestones-btn"
              >
                Save Tiers
              </Button>
            ) : (
              <Badge variant="outline" size="sm">
                Owner/Mgr Policy
              </Badge>
            )}
          </CardHeader>

          <div className="flex flex-col gap-2 text-xs tabular-nums">
            {milestones.map((tier, idx) => (
              <div
                key={`${tier.min_years}-${idx}`}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2"
              >
                <span className="font-bold text-[var(--text-primary)]">
                  {tier.min_years}+ Year{tier.min_years === 1 ? '' : 's'} Completed
                </span>
                {canManagePayroll ? (
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={400}
                      value={tier.annual_hours}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value || '0', 10);
                        setMilestones((prev) =>
                          prev.map((m, i) =>
                            i === idx
                              ? { ...m, annual_hours: Number.isFinite(val) ? val : 0 }
                              : m,
                          ),
                        );
                      }}
                      className="min-h-[32px] w-[74px] px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-right font-bold text-base sm:text-xs"
                    />
                    <span className="text-[var(--text-secondary)]">hrs/yr</span>
                  </label>
                ) : (
                  <Badge variant="accent" size="sm">
                    {tier.annual_hours} hrs/yr
                  </Badge>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </section>
  );
}
