'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import {
  ApiError,
  payrollApi,
  type SelfServicePayStubDetail,
  type SelfServicePayStubSummary,
} from '@/lib/api-client';
import {
  PAYROLL_STATUTORY_DISCLAIMER_TEXT,
  PAYROLL_STATUS_BADGE_MAP,
  formatBpsAsPercentBigInt,
  formatCentsBigInt,
  formatHoursNumberBigInt,
  formatMinutesAsHoursBigInt,
  getCommissionBasisLabel,
  getPayPlanLabel,
  sanitizePayrollDisclaimer,
} from '@/lib/payroll-format';

export interface SelfServiceStubsPanelProps {
  active: boolean;
  touchSized?: boolean;
  disclaimerTestId?: string;
}

export function SelfServiceStubsPanel({
  active,
  touchSized = false,
  disclaimerTestId = 'my-stubs-226-disclaimer',
}: SelfServiceStubsPanelProps) {
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [stubs, setStubs] = useState<SelfServicePayStubSummary[]>([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SelfServicePayStubDetail | null>(null);
  const [disclaimer, setDisclaimer] = useState<string>(PAYROLL_STATUTORY_DISCLAIMER_TEXT);

  const loadStubDetail = useCallback(async (periodId: string) => {
    setSelectedPeriodId(periodId);
    setLoadingDetail(true);
    setErrorMsg(null);
    try {
      const res = await payrollApi.getMyStub(periodId);
      setDetail(res);
      const rawDisclaimer = res.payroll_disclaimer || res.payrollDisclaimer;
      if (rawDisclaimer) {
        setDisclaimer(sanitizePayrollDisclaimer(rawDisclaimer));
      }
    } catch (err) {
      setDetail(null);
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to load pay stub details.');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const loadMyStubs = useCallback(async () => {
    setLoadingList(true);
    setErrorMsg(null);
    try {
      const res = await payrollApi.listMyStubs();
      const list = Array.isArray(res?.stubs) ? res.stubs : [];
      setStubs(list);
      const rawDisclaimer = res?.payroll_disclaimer || res?.payrollDisclaimer;
      if (rawDisclaimer) {
        setDisclaimer(sanitizePayrollDisclaimer(rawDisclaimer));
      }
      if (list.length > 0) {
        const nextPeriodId =
          selectedPeriodId && list.some((s) => s.payroll_period_id === selectedPeriodId)
            ? selectedPeriodId
            : list[0]!.payroll_period_id;
        await loadStubDetail(nextPeriodId);
      } else {
        setSelectedPeriodId(null);
        setDetail(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to load your pay stubs.');
    } finally {
      setLoadingList(false);
    }
  }, [loadStubDetail, selectedPeriodId]);

  useEffect(() => {
    if (!active) return;
    void loadMyStubs();
  }, [active, loadMyStubs]);

  const earningRows = detail
    ? [
        { label: 'Flat-Rate / Piecework', cents: detail.piece_earnings_cents },
        { label: 'Regular Hourly', cents: detail.hourly_earnings_cents },
        { label: 'Overtime', cents: detail.overtime_earnings_cents },
        { label: 'Guarantee Top-Up', cents: detail.guarantee_topup_cents },
        { label: 'Efficiency Bonus', cents: detail.efficiency_bonus_cents },
        { label: 'Base Salary', cents: detail.salary_cents },
        { label: 'Commission', cents: detail.commission_cents },
        { label: 'Commission Draw Top-Up', cents: detail.draw_topup_cents },
        { label: 'CA § 226.2 Non-Prod Pay', cents: detail.non_productive_pay_cents },
        { label: 'CA § 226.2 Rest Break Pay', cents: detail.rest_break_pay_cents },
      ].filter((item) => item.cents !== 0)
    : [];

  return (
    <div className="flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
          Showing only your own finalized (<strong>Approved</strong> or <strong>Locked</strong>)
          pay period summaries.
        </p>
        <Button
          type="button"
          variant="secondary"
          size={touchSized ? 'touch' : 'compact'}
          loading={loadingList}
          onClick={() => void loadMyStubs()}
          leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
          data-testid="my-stubs-refresh-btn"
        >
          Refresh Stubs
        </Button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {loadingList && stubs.length === 0 ? (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs sm:text-sm text-[var(--text-muted)]">
          Loading your pay summaries...
        </div>
      ) : stubs.length === 0 ? (
        <div
          data-testid="my-stubs-empty"
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 text-xs sm:text-sm text-[var(--text-secondary)]"
        >
          No Approved or Locked pay periods are available for your account yet. Draft or Voided periods remain private until approved by management.
        </div>
      ) : (
        <div className="flex flex-col gap-3 min-w-0">
          {/* Period Selector Pills */}
          <div className="flex flex-wrap gap-2">
            {stubs.map((stub) => {
              const isSelected = stub.payroll_period_id === selectedPeriodId;
              const badgeMeta = PAYROLL_STATUS_BADGE_MAP[stub.status] ?? {
                label: stub.status,
                variant: 'neutral' as const,
              };
              return (
                <button
                  key={stub.id}
                  type="button"
                  onClick={() => void loadStubDetail(stub.payroll_period_id)}
                  data-testid={`my-stub-pill-${stub.payroll_period_id}`}
                  className={[
                    touchSized ? 'min-h-[48px] px-3.5 py-2' : 'min-h-[36px] px-3 py-1.5',
                    'rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors tabular-nums',
                    isSelected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  <span>
                    {stub.period_start} → {stub.period_end}
                  </span>
                  <span className="font-bold">{formatCentsBigInt(stub.gross_pay_cents)}</span>
                  <Badge variant={badgeMeta.variant} size="sm">
                    {badgeMeta.label}
                  </Badge>
                </button>
              );
            })}
          </div>

          {/* Detail Card */}
          {loadingDetail && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--text-muted)]">
              Loading stub breakdown...
            </div>
          )}

          {detail && !loadingDetail && (
            <div
              data-testid="my-stub-detail-card"
              className="flex flex-col gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 min-w-0"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
                    {detail.employee_name} · {detail.role_code}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    {detail.period_start} → {detail.period_end} ({detail.cadence}) ·{' '}
                    {getPayPlanLabel(detail.pay_plan_type)}
                  </div>
                  {detail.plan_summary.commission_basis && (
                    <div className="text-xs text-[var(--text-muted)] mt-0.5">
                      Commission Basis: {getCommissionBasisLabel(detail.plan_summary.commission_basis)} (
                      {formatBpsAsPercentBigInt(detail.plan_summary.commission_rate_bps, 2)})
                    </div>
                  )}
                </div>
                <div className="text-right tabular-nums">
                  <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
                    Gross Pay
                  </div>
                  <div className="text-xl font-extrabold text-[var(--text-primary)]">
                    {formatCentsBigInt(detail.gross_pay_cents)}
                  </div>
                </div>
              </div>

              {/* Separated Time & Pay Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 tabular-nums">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-xs text-[var(--text-muted)] font-semibold">
                    Flat-Rate Hours Flagged
                  </div>
                  <div className="text-sm font-bold text-[var(--accent-primary)]">
                    {formatHoursNumberBigInt(detail.flagged_hours)}h
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-xs text-[var(--text-muted)] font-semibold">
                    Hours Clocked (Prod.)
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    {formatMinutesAsHoursBigInt(detail.productive_minutes)}h
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-xs text-[var(--text-muted)] font-semibold">
                    Shop / Non-Prod Time
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    {formatMinutesAsHoursBigInt(detail.non_productive_minutes)}h
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-xs text-[var(--text-muted)] font-semibold">
                    Paid Rest Breaks
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    {detail.rest_break_minutes}m
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-xs text-[var(--text-muted)] font-semibold">
                    Unpaid Meal Breaks
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    {detail.unpaid_meal_minutes}m
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                  <div className="text-xs text-[var(--text-muted)] font-semibold">
                    Efficiency
                  </div>
                  <div className="text-sm font-bold text-[var(--pass-fg)]">
                    {formatBpsAsPercentBigInt(detail.efficiency_bps)}
                  </div>
                </div>
              </div>

              {/* Earnings Breakdown */}
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-subtle)]">
                {earningRows.map((row) => (
                  <div
                    key={row.label}
                    className="px-3 py-1.5 flex items-center justify-between text-xs"
                  >
                    <span className="text-[var(--text-secondary)]">{row.label}</span>
                    <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                      {formatCentsBigInt(row.cents)}
                    </span>
                  </div>
                ))}
                {(detail.adjustment_cents !== 0 ||
                  detail.adjustment_hours !== 0 ||
                  detail.adjustment_reason) && (
                  <div className="px-3 py-1.5 flex items-center justify-between text-xs bg-[var(--monitor-bg)] text-[var(--monitor-fg)]">
                    <span>
                      Adjustment ({formatHoursNumberBigInt(detail.adjustment_hours)}h)
                      {detail.adjustment_reason ? `: ${detail.adjustment_reason}` : ''}
                    </span>
                    <span className="font-bold tabular-nums">
                      {formatCentsBigInt(detail.adjustment_cents)}
                    </span>
                  </div>
                )}
              </div>

              {/* Job Breakdown */}
              {detail.job_breakdown.length > 0 && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                        <th className="py-1.5 px-2.5">RO #</th>
                        <th className="py-1.5 px-2.5">Vehicle / Job</th>
                        <th className="py-1.5 px-2.5 text-right">Flagged</th>
                        <th className="py-1.5 px-2.5 text-right">Earnings</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {detail.job_breakdown.map((job, idx) => (
                        <tr key={`${job.ro_number}-${idx}`}>
                          <td className="py-1.5 px-2.5 font-semibold mono-code whitespace-nowrap">
                            #{job.ro_number}
                          </td>
                          <td className="py-1.5 px-2.5">
                            <div className="font-semibold text-[var(--text-primary)]">
                              {job.job_title}
                            </div>
                            <div className="text-xs text-[var(--text-secondary)]">
                              {job.vehicle_label}
                              {job.override_reason ? ` · ${job.override_reason}` : ''}
                            </div>
                          </td>
                          <td className="py-1.5 px-2.5 text-right tabular-nums whitespace-nowrap">
                            {formatHoursNumberBigInt(job.flagged_hours)}h
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-semibold tabular-nums whitespace-nowrap">
                            {formatCentsBigInt(job.line_earnings_cents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Mandatory CA § 226.2 Disclaimer */}
      <div
        data-testid={disclaimerTestId}
        className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3 text-xs flex items-start gap-2"
      >
        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
        <span>{disclaimer}</span>
      </div>
    </div>
  );
}
