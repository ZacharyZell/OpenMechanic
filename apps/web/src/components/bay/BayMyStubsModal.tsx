'use client';

import React, { useEffect, useState } from 'react';
import type {
  EmployeePtoProfileDto,
  TechPendingWeekSummaryDto,
  TechPtoSummaryResponse,
  TechShiftStateDto,
} from '@openmechanic/contracts';
import { Button, ModalSheet } from '@/components/ui';
import { SelfServiceStubsPanel } from '@/components/payroll/SelfServiceStubsPanel';
import { apiFetch, formatCents, type TechTimecardResponse } from '@/lib/api-client';
import { formatMinutesAsHoursBigInt } from '@/lib/payroll-format';

export interface BayMyStubsModalProps {
  open: boolean;
  onClose: () => void;
}

type PendingTimecardView = TechTimecardResponse & Partial<TechShiftStateDto>;

export function BayMyStubsModal({ open, onClose }: BayMyStubsModalProps) {
  const [pendingWeek, setPendingWeek] = useState<TechPendingWeekSummaryDto | null>(null);
  const [fallbackSummary, setFallbackSummary] = useState<TechTimecardResponse['summary'] | null>(
    null,
  );
  const [ptoProfile, setPtoProfile] = useState<EmployeePtoProfileDto | null>(null);
  const [ptoMeta, setPtoMeta] = useState<{
    sickFrontloadMinutes: number;
    sickAllowRollover: boolean;
  } | null>(null);
  const [loadingPending, setLoadingPending] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingPending(true);
    Promise.allSettled([
      apiFetch<PendingTimecardView>('/v1/tech/timecard'),
      apiFetch<TechPtoSummaryResponse>('/v1/tech/pto'),
    ])
      .then(([tcResult, ptoResult]) => {
        if (cancelled) return;
        if (tcResult.status === 'fulfilled') {
          setPendingWeek(tcResult.value.current_week_pending ?? null);
          setFallbackSummary(tcResult.value.summary ?? null);
        } else {
          setPendingWeek(null);
          setFallbackSummary(null);
        }
        if (ptoResult.status === 'fulfilled') {
          setPtoProfile(ptoResult.value.profile ?? null);
          setPtoMeta({
            sickFrontloadMinutes: ptoResult.value.sick_frontload_minutes,
            sickAllowRollover: ptoResult.value.sick_allow_rollover,
          });
        } else {
          setPtoProfile(null);
          setPtoMeta(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const clockedMins = pendingWeek?.clocked_minutes ?? fallbackSummary?.clocked_minutes ?? 0;
  const flaggedHours = pendingWeek?.flagged_hours ?? fallbackSummary?.flagged_hours ?? 0;
  const restBreakMins =
    pendingWeek?.rest_break_minutes ?? fallbackSummary?.rest_break_minutes ?? 0;
  const unpaidMealMins =
    pendingWeek?.unpaid_meal_minutes ?? fallbackSummary?.unpaid_meal_minutes ?? 0;
  const estPayCents = pendingWeek?.estimated_gross_cents ?? null;

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="My Pay Stubs"
      description="This week's live progress plus approved pay period summaries."
      size="lg"
      testId="z63-bay-my-stubs-modal"
      footer={
        <div className="flex justify-end">
          <Button type="button" variant="secondary" size="touch" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Live Pending Week Summary above archived stubs */}
        <section
          aria-label="This Week's Pending Hours and Estimated Pay"
          data-testid="bay-pending-week-summary"
          className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
              This Week&apos;s Pending Hours &amp; Est. Pay
            </h3>
            {pendingWeek?.week_start_iso && pendingWeek?.week_end_iso && (
              <span className="text-[13px] font-medium text-[var(--text-secondary)] tabular-nums">
                {new Date(pendingWeek.week_start_iso).toLocaleDateString()} –{' '}
                {new Date(pendingWeek.week_end_iso).toLocaleDateString()}
              </span>
            )}
          </div>

          {loadingPending && !pendingWeek && !fallbackSummary ? (
            <p className="text-[13px] text-[var(--text-secondary)]">
              Loading current week time and pay estimate...
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Clocked Hours
                </div>
                <div className="text-lg font-bold text-[var(--text-primary)] mt-0.5">
                  {formatMinutesAsHoursBigInt(clockedMins)}h
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Flat-Rate Hours Flagged
                </div>
                <div className="text-lg font-bold text-[var(--accent-primary)] mt-0.5">
                  {flaggedHours.toFixed(2)}h
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Rest &amp; Meal Breaks
                </div>
                <div className="text-sm sm:text-base font-bold text-[var(--text-primary)] mt-1">
                  Rest {restBreakMins}m · Meal {unpaidMealMins}m
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5">
                <div className="text-[13px] font-semibold text-[var(--text-muted)]">
                  Est. Pay
                </div>
                <div className="text-lg font-bold text-[var(--pass-fg)] mt-0.5">
                  {estPayCents !== null ? formatCents(estPayCents) : 'Pending Plan'}
                </div>
              </div>
            </div>
          )}
          <p className="text-[13px] text-[var(--text-secondary)]">
            Estimated gross reflects live clocked time and flagged flat-rate jobs before final payroll review.
          </p>

          {/* CA Labor Code § 246(i) Paid Sick Leave & Earned Vacation Visibility */}
          <div
            data-testid="bay-stubs-pto-balances"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-[var(--border-subtle)] tabular-nums"
          >
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5">
              <div className="text-[13px] font-semibold text-[var(--text-secondary)]">
                CA Paid Sick Leave (CA § 246(i))
              </div>
              <div
                data-testid="bay-stubs-sick-balance"
                className="text-lg font-bold text-[var(--text-primary)] mt-0.5"
              >
                {ptoProfile
                  ? `${formatMinutesAsHoursBigInt(ptoProfile.sick_balance_minutes)}h available`
                  : loadingPending
                    ? 'Loading...'
                    : '0.00h available'}
              </div>
              <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">
                {ptoMeta
                  ? `${formatMinutesAsHoursBigInt(ptoMeta.sickFrontloadMinutes)}h Jan 1 grant · ${ptoMeta.sickAllowRollover ? 'Rolls over' : 'Does not roll over'}`
                  : '40.00h Jan 1 grant · Does not roll over'}
                {ptoProfile && !ptoProfile.is_sick_eligible
                  ? ` · Eligible ${ptoProfile.sick_eligible_date}`
                  : ''}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5">
              <div className="text-[13px] font-semibold text-[var(--text-secondary)]">
                Earned Vacation
              </div>
              <div
                data-testid="bay-stubs-vacation-balance"
                className="text-lg font-bold text-[var(--text-primary)] mt-0.5"
              >
                {ptoProfile
                  ? `${formatMinutesAsHoursBigInt(ptoProfile.vacation_balance_minutes)}h available`
                  : loadingPending
                    ? 'Loading...'
                    : '0.00h available'}
              </div>
              <div className="text-[13px] text-[var(--text-secondary)] mt-0.5">
                {ptoProfile
                  ? `Carries over · Tier: ${ptoProfile.completed_years} yrs → ${ptoProfile.vacation_annual_hours}h/yr`
                  : 'Carries over · Accrues weekly by tenure'}
              </div>
            </div>
          </div>
        </section>

        <SelfServiceStubsPanel
          active={open}
          touchSized
          disclaimerTestId="bay-my-stubs-disclaimer"
        />
      </div>
    </ModalSheet>
  );
}
