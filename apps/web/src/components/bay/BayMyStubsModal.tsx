'use client';

import React, { useEffect, useState } from 'react';
import type { TechPendingWeekSummaryDto, TechShiftStateDto } from '@openmechanic/contracts';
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
  const [loadingPending, setLoadingPending] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingPending(true);
    apiFetch<PendingTimecardView>('/v1/tech/timecard')
      .then((res) => {
        if (cancelled) return;
        setPendingWeek(res.current_week_pending ?? null);
        setFallbackSummary(res.summary ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setPendingWeek(null);
          setFallbackSummary(null);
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
