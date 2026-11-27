'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  BellRing,
  CalendarPlus,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  Send,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  ModalSheet,
  Select,
} from '@/components/ui';
import {
  ApiError,
  formatCents,
  retentionApi,
  type RetentionFollowupKind,
  type RetentionFollowupRecord,
  type RetentionFollowupStatus,
} from '@/lib/api-client';

const KIND_LABELS: Record<RetentionFollowupKind, string> = {
  DECLINED_JOB: 'Declined Job',
  OIL_SERVICE_DUE: 'Oil Service Due',
  ANNUAL_INSPECTION: 'Annual Inspection',
  POST_VISIT_CHECKIN: 'Post-Visit Check-In',
};

const STATUS_BADGE_VARIANT: Record<
  RetentionFollowupStatus,
  'monitor' | 'accent' | 'pass' | 'neutral'
> = {
  OPEN: 'monitor',
  SENT: 'accent',
  BOOKED: 'pass',
  SNOOZED: 'neutral',
  DISMISSED: 'neutral',
};

function isoDateDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
}

export default function RetentionFollowupsPage() {
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    message: string;
    smsUri?: string | null;
  } | null>(null);

  const [statusFilter, setStatusFilter] = useState<RetentionFollowupStatus | 'ALL'>('ALL');
  const [kindFilter, setKindFilter] = useState<RetentionFollowupKind | 'ALL'>('ALL');
  const [followups, setFollowups] = useState<RetentionFollowupRecord[]>([]);
  const [summary, setSummary] = useState({
    total_open_cents: 0,
    open_count: 0,
    sent_count: 0,
    booked_count: 0,
  });

  // Booking modal state
  const [bookingTarget, setBookingTarget] = useState<RetentionFollowupRecord | null>(null);
  const [bookStartLocal, setBookStartLocal] = useState(() => {
    const d = new Date(Date.now() + 24 * 3600_000);
    d.setHours(9, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
  });
  const [bookBay, setBookBay] = useState('Bay 1');
  const [bookHours, setBookHours] = useState('1.5');
  const [bookWaiter, setBookWaiter] = useState(false);

  const loadFollowups = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await retentionApi.listFollowups({
        status: statusFilter === 'ALL' ? undefined : statusFilter,
        kind: kindFilter === 'ALL' ? undefined : kindFilter,
      });
      setFollowups(res.followups ?? []);
      setSummary({
        total_open_cents: Number(res.summary?.total_open_cents ?? 0),
        open_count: Number(res.summary?.open_count ?? 0),
        sent_count: Number(res.summary?.sent_count ?? 0),
        booked_count: Number(res.summary?.booked_count ?? 0),
      });
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load retention follow-ups.',
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, kindFilter]);

  useEffect(() => {
    void loadFollowups();
  }, [loadFollowups]);

  async function handleRunScan() {
    setScanning(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await retentionApi.scan();
      setFeedback({
        message: `Retention scan complete: ${res.created_count} new follow-up(s) queued (${res.total_open_count} total open).`,
      });
      await loadFollowups();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Retention scan failed.',
      );
    } finally {
      setScanning(false);
    }
  }

  async function handleSendReminder(item: RetentionFollowupRecord) {
    setBusyId(item.id);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await retentionApi.send(item.id, { channel: 'SMS' });
      setFeedback({
        message: `Logged SMS outreach to ${item.customer_name ?? 'Customer'} (${item.title}).`,
        smsUri: res.sms_share_uri,
      });
      await loadFollowups();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to send follow-up reminder.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleStatusUpdate(
    item: RetentionFollowupRecord,
    status: 'SNOOZED' | 'DISMISSED' | 'OPEN',
  ) {
    setBusyId(item.id);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await retentionApi.updateStatus(item.id, {
        status,
        snoozed_until: status === 'SNOOZED' ? isoDateDaysFromNow(14) : null,
      });
      setFeedback({
        message:
          status === 'SNOOZED'
            ? `Snoozed "${item.title}" for 14 days.`
            : status === 'DISMISSED'
              ? `Dismissed "${item.title}".`
              : `Reopened "${item.title}".`,
      });
      await loadFollowups();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update follow-up status.',
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleBookFollowup(e: React.FormEvent) {
    e.preventDefault();
    if (!bookingTarget) return;
    setBusyId(bookingTarget.id);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const startMs = Date.parse(bookStartLocal);
      const startDate = Number.isNaN(startMs)
        ? new Date(Date.now() + 24 * 3600_000)
        : new Date(startMs);
      const estHrs = Math.max(0.5, Number.parseFloat(bookHours) || 1.5);
      const endDate = new Date(startDate.getTime() + estHrs * 3600_000);

      await retentionApi.book(bookingTarget.id, {
        scheduled_start: startDate.toISOString(),
        scheduled_end: endDate.toISOString(),
        bay_label: bookBay,
        is_waiter: bookWaiter,
        estimated_hours: estHrs,
      });
      const targetTitle = bookingTarget.title;
      setBookingTarget(null);
      setFeedback({
        message: `Booked follow-up "${targetTitle}" into ${bookBay} on Schedule.`,
      });
      await loadFollowups();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to convert follow-up into appointment.',
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div data-testid="z18-followups" className="flex flex-col gap-4 min-w-0">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <BellRing
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <span>Retention &amp; Declined-Work Follow-Up Queue</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Recover declined jobs, overdue oil services, and annual inspections with 1-click advisor outreach and bay booking.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadFollowups()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="compact"
            loading={scanning}
            onClick={() => void handleRunScan()}
            leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="retention-scan-btn"
          >
            Scan Declined &amp; Due Services
          </Button>
        </div>
      </div>

      {/* Pipeline Summary Cards */}
      <section
        aria-label="Retention Pipeline Summary"
        className="grid grid-cols-2 md:grid-cols-4 gap-3"
      >
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Open Recovery Pipeline
          </div>
          <div
            className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--accent-primary)] mt-1"
            data-testid="followups-open-pipeline"
          >
            {formatCents(summary.total_open_cents)}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 tabular-nums">
            {summary.open_count} open{' '}
            {summary.open_count === 1 ? 'opportunity' : 'opportunities'}
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Open Queue
          </div>
          <div className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--text-primary)] mt-1">
            {summary.open_count}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
            Ready for advisor contact
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Outreach Sent
          </div>
          <div className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--text-primary)] mt-1">
            {summary.sent_count}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
            Awaiting customer reply
          </div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Booked to Bays
          </div>
          <div className="tabular-nums text-xl sm:text-2xl font-bold text-[var(--pass-fg)] mt-1">
            {summary.booked_count}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
            Converted into appointments
          </div>
        </Card>
      </section>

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
          data-testid="followups-feedback"
          className="rounded-lg border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{feedback.message}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {feedback.smsUri && (
              <a
                href={feedback.smsUri}
                className="underline font-bold inline-flex items-center gap-1"
              >
                <span>Open SMS Composer</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
            <Link href="/counter/schedule" className="underline font-bold">
              View Schedule →
            </Link>
          </div>
        </div>
      )}

      {/* Filter Bar + Queue */}
      <Card density="compact" padding="md" className="flex flex-col gap-3">
        <CardHeader className="mb-0">
          <CardTitle>Follow-Up Worklist ({followups.length})</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1">
              {(['ALL', 'OPEN', 'SENT', 'BOOKED', 'SNOOZED', 'DISMISSED'] as const).map(
                (st) => (
                  <Button
                    key={st}
                    type="button"
                    variant={statusFilter === st ? 'primary' : 'secondary'}
                    size="compact"
                    onClick={() => setStatusFilter(st)}
                    data-testid={`followup-status-filter-${st}`}
                  >
                    {st}
                  </Button>
                ),
              )}
            </div>
            <select
              aria-label="Filter follow-up kind"
              value={kindFilter}
              onChange={(e) =>
                setKindFilter(e.target.value as RetentionFollowupKind | 'ALL')
              }
              className="min-h-[32px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs font-semibold text-[var(--text-primary)]"
              data-testid="followup-kind-filter"
            >
              <option value="ALL">All Types</option>
              <option value="DECLINED_JOB">Declined Jobs</option>
              <option value="OIL_SERVICE_DUE">Oil Service Due</option>
              <option value="ANNUAL_INSPECTION">Annual Inspection</option>
              <option value="POST_VISIT_CHECKIN">Post-Visit Check-In</option>
            </select>
          </div>
        </CardHeader>

        {loading && followups.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            Loading retention queue...
          </div>
        ) : followups.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            No follow-ups match the selected filters. Run Scan Declined &amp; Due Services to detect opportunities.
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {followups.map((item) => {
              const isBusy = busyId === item.id;
              return (
                <div
                  key={item.id}
                  data-testid={`followup-card-${item.id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={STATUS_BADGE_VARIANT[item.status]}
                        size="sm"
                      >
                        {item.status}
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {KIND_LABELS[item.kind]}
                      </Badge>
                      <span className="tabular-nums text-xs font-bold text-[var(--accent-primary)]">
                        Est. {formatCents(item.estimated_cents)}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] tabular-nums flex items-center gap-1">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        Due {item.due_date}
                      </span>
                      {item.source_ro_number && (
                        <span className="mono-code text-[11px] text-[var(--text-muted)]">
                          from RO #{item.source_ro_number}
                        </span>
                      )}
                    </div>

                    <div className="text-sm font-bold text-[var(--text-primary)]">
                      {item.title}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] flex flex-wrap gap-x-3 gap-y-0.5">
                      <span className="font-semibold">
                        {item.customer_name ?? 'Customer'}
                      </span>
                      {item.customer_phone && (
                        <span className="mono-code">{item.customer_phone}</span>
                      )}
                      {item.vehicle_label && <span>{item.vehicle_label}</span>}
                    </div>
                    {item.reason_summary && (
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {item.reason_summary}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {(item.status === 'OPEN' || item.status === 'SENT') && (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          loading={isBusy}
                          onClick={() => void handleSendReminder(item)}
                          leftIcon={
                            <Send className="h-3.5 w-3.5" aria-hidden="true" />
                          }
                          data-testid={`followup-send-${item.id}`}
                        >
                          {item.status === 'SENT' ? 'Resend SMS' : 'Send SMS'}
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="compact"
                          loading={isBusy}
                          onClick={() => setBookingTarget(item)}
                          leftIcon={
                            <CalendarPlus
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          }
                          data-testid={`followup-book-${item.id}`}
                        >
                          Book Appointment
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          loading={isBusy}
                          onClick={() =>
                            void handleStatusUpdate(item, 'SNOOZED')
                          }
                          data-testid={`followup-snooze-${item.id}`}
                        >
                          Snooze 14d
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="compact"
                          loading={isBusy}
                          onClick={() =>
                            void handleStatusUpdate(item, 'DISMISSED')
                          }
                          leftIcon={
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          }
                          data-testid={`followup-dismiss-${item.id}`}
                        >
                          Dismiss
                        </Button>
                      </>
                    )}

                    {(item.status === 'SNOOZED' || item.status === 'DISMISSED') && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="compact"
                        loading={isBusy}
                        onClick={() => void handleStatusUpdate(item, 'OPEN')}
                      >
                        Reopen
                      </Button>
                    )}

                    {item.status === 'BOOKED' && (
                      <Link href="/counter/schedule">
                        <Button type="button" variant="secondary" size="compact">
                          View on Schedule →
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Book Follow-Up Into Schedule Modal */}
      <ModalSheet
        open={Boolean(bookingTarget)}
        onClose={() => setBookingTarget(null)}
        title="Book Follow-Up Appointment"
        description={
          bookingTarget
            ? `${bookingTarget.customer_name ?? 'Customer'} · ${bookingTarget.vehicle_label ?? ''} · ${bookingTarget.title}`
            : ''
        }
      >
        <form
          onSubmit={(e) => void handleBookFollowup(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Select
              label="Assigned Bay"
              value={bookBay}
              onChange={(e) => setBookBay(e.target.value)}
              options={[
                { value: 'Bay 1', label: 'Bay 1' },
                { value: 'Bay 2', label: 'Bay 2' },
                { value: 'Bay 3', label: 'Bay 3' },
                { value: 'Bay 4', label: 'Bay 4' },
              ]}
            />
            <Input
              label="Start Date & Time"
              type="datetime-local"
              value={bookStartLocal}
              onChange={(e) => setBookStartLocal(e.target.value)}
            />
            <Input
              label="Est. Hours"
              type="number"
              step="0.5"
              min="0.5"
              className="tabular-nums"
              value={bookHours}
              onChange={(e) => setBookHours(e.target.value)}
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={bookWaiter}
              onChange={(e) => setBookWaiter(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>Customer is waiting on-site (Waiter)</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setBookingTarget(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={Boolean(bookingTarget && busyId === bookingTarget.id)}
              data-testid="confirm-book-followup-btn"
            >
              Confirm Booking
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
