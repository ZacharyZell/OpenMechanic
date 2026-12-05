'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, Clock, OctagonAlert, RefreshCw } from 'lucide-react';
import type {
  CreatePtoRequestBody,
  PtoRequestDto,
  PtoRequestStatus,
  PtoType,
  TechPtoSummaryResponse,
} from '@openmechanic/contracts';
import { Badge, Button, Input, ModalSheet } from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api-client';
import { formatMinutesAsHoursBigInt } from '@/lib/payroll-format';

export interface BayTimeOffModalProps {
  open: boolean;
  onClose: () => void;
}

const PTO_TYPE_LABELS: Record<PtoType, string> = {
  SICK: 'Sick',
  VACATION: 'Vacation',
};

const PTO_STATUS_BADGE_MAP: Record<
  PtoRequestStatus,
  { label: string; variant: 'monitor' | 'pass' | 'urgent' | 'accent' }
> = {
  PENDING: { label: 'Pending', variant: 'monitor' },
  APPROVED: { label: 'Approved', variant: 'pass' },
  DENIED: { label: 'Denied', variant: 'urgent' },
  APPLIED: { label: 'Applied to Payroll', variant: 'accent' },
};

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatCalendarDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(utc.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utc);
}

function formatHundredthsHours(hundredths: number): string {
  const safe = Number.isFinite(hundredths) ? Math.max(0, Math.round(hundredths)) : 0;
  const whole = Math.floor(safe / 100);
  const frac = String(safe % 100).padStart(2, '0');
  return `${whole}.${frac}h`;
}

export function BayTimeOffModal({ open, onClose }: BayTimeOffModalProps) {
  const [summary, setSummary] = useState<TechPtoSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [ptoType, setPtoType] = useState<PtoType>('VACATION');
  const [requestDate, setRequestDate] = useState<string>(() => getLocalTodayIso());
  const [hoursInput, setHoursInput] = useState<string>('8');
  const [reason, setReason] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadPtoSummary = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch<TechPtoSummaryResponse>('/v1/tech/pto');
      setSummary(res);
    } catch (err) {
      setLoadError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load your Sick and Vacation balances. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setSuccessMsg(null);
    void loadPtoSummary();
  }, [open, loadPtoSummary]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSuccessMsg(null);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(requestDate)) {
      setFormError('Please choose a valid date for your time off request.');
      return;
    }

    const parsedHours = Number.parseFloat(hoursInput);
    if (!Number.isFinite(parsedHours) || parsedHours <= 0 || parsedHours > 40) {
      setFormError('Please enter between 0.25 and 40 hours requested.');
      return;
    }

    const trimmedReason = reason.trim();
    if (trimmedReason.length < 2) {
      setFormError('Please enter a brief reason (at least 2 characters).');
      return;
    }

    const payload: CreatePtoRequestBody = {
      pto_type: ptoType,
      request_date: requestDate,
      hours_requested: Math.round(parsedHours * 100) / 100,
      reason: trimmedReason,
    };

    setSubmitting(true);
    try {
      await apiFetch<PtoRequestDto>('/v1/tech/pto', {
        method: 'POST',
        body: payload,
      });
      setReason('');
      setSuccessMsg(
        `Submitted ${PTO_TYPE_LABELS[ptoType]} request for ${payload.hours_requested}h on ${formatCalendarDate(requestDate)}.`,
      );
      await loadPtoSummary();
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit time off request. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  const profile = summary?.profile ?? null;
  const requests = summary?.requests ?? [];
  const sickGrantHours = summary
    ? formatMinutesAsHoursBigInt(summary.sick_frontload_minutes)
    : '40.00';
  const sickRolloverNote =
    summary && summary.sick_allow_rollover ? 'Rolls over' : 'Does not roll over';

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Time Off & PTO Balances"
      description="Check your CA Paid Sick Leave and Earned Vacation hours, or submit a request."
      size="lg"
      testId="z71-bay-time-off-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="secondary"
            size="touch"
            className="min-h-[48px]"
            loading={loading}
            onClick={() => void loadPtoSummary()}
            leftIcon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}
            data-testid="bay-pto-refresh-btn"
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="touch"
            className="min-h-[48px]"
            onClick={onClose}
          >
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {loadError && (
          <div
            role="alert"
            className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-[13px] sm:text-sm font-semibold flex items-center gap-2"
          >
            <OctagonAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
        )}

        {/* Balance Cards */}
        <section
          aria-label="Available Time Off Balances"
          data-testid="bay-pto-balances"
          className="grid grid-cols-1 sm:grid-cols-2 gap-3 tabular-nums"
        >
          <div
            data-testid="bay-pto-sick-card"
            className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-[var(--text-primary)]">
                CA Paid Sick Leave
              </span>
              <Badge variant="pass" size="md">
                {profile
                  ? `${formatMinutesAsHoursBigInt(profile.sick_balance_minutes)}h available`
                  : loading
                    ? 'Loading...'
                    : '0.00h available'}
              </Badge>
            </div>
            <div className="text-2xl font-extrabold text-[var(--text-primary)]">
              {profile
                ? `${formatMinutesAsHoursBigInt(profile.sick_balance_minutes)}h`
                : '—'}
            </div>
            <p className="text-[13px] text-[var(--text-secondary)]">
              {sickGrantHours}h Jan 1 grant · {sickRolloverNote}
            </p>
            {profile && !profile.is_sick_eligible && (
              <p
                data-testid="bay-pto-sick-waiting-note"
                className="text-[13px] font-semibold text-[var(--monitor-fg)] bg-[var(--monitor-bg)] border border-[var(--monitor-solid)] rounded-lg px-2.5 py-1.5"
              >
                90-day waiting period: Eligible starting{' '}
                {formatCalendarDate(profile.sick_eligible_date)}
              </p>
            )}
          </div>

          <div
            data-testid="bay-pto-vacation-card"
            className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-[var(--text-primary)]">
                Earned Vacation
              </span>
              <Badge variant="accent" size="md">
                {profile
                  ? `${formatMinutesAsHoursBigInt(profile.vacation_balance_minutes)}h available`
                  : loading
                    ? 'Loading...'
                    : '0.00h available'}
              </Badge>
            </div>
            <div className="text-2xl font-extrabold text-[var(--text-primary)]">
              {profile
                ? `${formatMinutesAsHoursBigInt(profile.vacation_balance_minutes)}h`
                : '—'}
            </div>
            <p className="text-[13px] text-[var(--text-secondary)]">
              {profile
                ? `Carries over · Tier: ${profile.completed_years} yrs → ${profile.vacation_annual_hours}h/yr`
                : 'Carries over · Accrues weekly by tenure'}
            </p>
          </div>
        </section>

        {/* Request Time Off Form */}
        <section
          aria-label="Request Time Off"
          className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4"
        >
          <div className="flex items-center gap-2 mb-3">
            <CalendarDays className="h-5 w-5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <h3 className="text-base font-bold text-[var(--text-primary)]">
              Request Time Off
            </h3>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                Leave Type
              </span>
              <div
                role="group"
                aria-label="Leave type selector"
                className="grid grid-cols-2 gap-2.5"
              >
                <button
                  type="button"
                  aria-pressed={ptoType === 'SICK'}
                  onClick={() => setPtoType('SICK')}
                  data-testid="bay-pto-type-sick"
                  className={[
                    'min-h-[48px] px-3.5 py-2.5 rounded-lg font-bold text-sm sm:text-base border-2 cursor-pointer transition-colors',
                    ptoType === 'SICK'
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  Sick Leave
                </button>
                <button
                  type="button"
                  aria-pressed={ptoType === 'VACATION'}
                  onClick={() => setPtoType('VACATION')}
                  data-testid="bay-pto-type-vacation"
                  className={[
                    'min-h-[48px] px-3.5 py-2.5 rounded-lg font-bold text-sm sm:text-base border-2 cursor-pointer transition-colors',
                    ptoType === 'VACATION'
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  Vacation
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                type="date"
                label="Date"
                touchSize
                required
                value={requestDate}
                onChange={(e) => setRequestDate(e.target.value)}
                data-testid="bay-pto-date-input"
              />

              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  Hours Requested
                </span>
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <Input
                      type="number"
                      aria-label="Hours Requested"
                      touchSize
                      required
                      step="0.25"
                      min="0.25"
                      max="40"
                      inputMode="decimal"
                      value={hoursInput}
                      onChange={(e) => setHoursInput(e.target.value)}
                      data-testid="bay-pto-hours-input"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0" role="group" aria-label="Quick hours">
                    <button
                      type="button"
                      aria-pressed={hoursInput === '4'}
                      onClick={() => setHoursInput('4')}
                      data-testid="bay-pto-hours-4h"
                      className={[
                        'min-h-[48px] min-w-[48px] px-3 rounded-lg text-sm font-bold border-2 cursor-pointer transition-colors',
                        hoursInput === '4'
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                      ].join(' ')}
                    >
                      4h
                    </button>
                    <button
                      type="button"
                      aria-pressed={hoursInput === '8'}
                      onClick={() => setHoursInput('8')}
                      data-testid="bay-pto-hours-8h"
                      className={[
                        'min-h-[48px] min-w-[48px] px-3 rounded-lg text-sm font-bold border-2 cursor-pointer transition-colors',
                        hoursInput === '8'
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                      ].join(' ')}
                    >
                      8h
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <Input
              type="text"
              label="Reason"
              touchSize
              required
              maxLength={500}
              placeholder="e.g. Dentist appointment or family day off"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid="bay-pto-reason-input"
            />

            {formError && (
              <div
                role="alert"
                data-testid="bay-pto-form-error"
                className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-[13px] sm:text-sm font-semibold flex items-center gap-2"
              >
                <OctagonAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}

            {successMsg && (
              <div
                role="status"
                data-testid="bay-pto-form-success"
                className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-[13px] sm:text-sm font-semibold flex items-center gap-2"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{successMsg}</span>
              </div>
            )}

            <div className="flex justify-end">
              <Button
                type="submit"
                variant="primary"
                size="touch"
                className="min-h-[48px] w-full sm:w-auto"
                loading={submitting}
                data-testid="bay-pto-submit-btn"
              >
                Submit Request
              </Button>
            </div>
          </form>
        </section>

        {/* My Requests List */}
        <section
          aria-label="My Time Off Requests"
          data-testid="bay-pto-requests-list"
          className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="h-5 w-5 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                My Requests ({requests.length})
              </h3>
            </div>
          </div>

          {loading && !summary ? (
            <p className="text-[13px] sm:text-sm text-[var(--text-secondary)]">
              Loading your time off requests...
            </p>
          ) : requests.length === 0 ? (
            <p className="text-[13px] sm:text-sm text-[var(--text-secondary)]">
              No time off requests submitted yet.
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {requests.map((req) => {
                const statusMeta = PTO_STATUS_BADGE_MAP[req.status];
                return (
                  <div
                    key={req.id}
                    data-testid={`bay-pto-request-row-${req.id}`}
                    className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 tabular-nums">
                        <span className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
                          {formatCalendarDate(req.request_date)}
                        </span>
                        <Badge variant="outline" size="md">
                          {PTO_TYPE_LABELS[req.pto_type]}
                        </Badge>
                        <span className="text-sm font-bold text-[var(--text-primary)]">
                          {formatHundredthsHours(req.hours_requested_hundredths)}
                        </span>
                      </div>
                      <Badge variant={statusMeta.variant} size="md">
                        {statusMeta.label}
                      </Badge>
                    </div>
                    <p className="text-[13px] sm:text-sm text-[var(--text-primary)]">
                      {req.reason}
                    </p>
                    {req.review_note && (
                      <p className="text-[13px] text-[var(--text-secondary)]">
                        Bookkeeper note: {req.review_note}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </ModalSheet>
  );
}
