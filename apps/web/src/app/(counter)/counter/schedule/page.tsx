'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  Globe,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
} from 'lucide-react';
import type { Customer, Vehicle } from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  ModalSheet,
  Select,
  VehicleStatusBadge,
} from '@/components/ui';
import {
  ApiError,
  apiFetch,
  appointmentsApi,
  commsApi,
  getEventsStreamUrl,
  intakeApi,
  scheduleApi,
  settingsApi,
  type AppointmentRecord,
  type AppointmentStatus,
  type CustomerMessageRecord,
  type MessageChannel,
  type MessageDirection,
  type TeamMemberSummary,
} from '@/lib/api-client';
import { buildCrossPlatformSmsUri } from '@/lib/platform';

interface BayCapacityStat {
  bay_label: string;
  booked_hours: number;
  appointment_count: number;
  daily_capacity_hours: number;
}

export default function ScheduleAndCommsPage() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    message: string;
    roId?: string;
    roNumber?: number;
  } | null>(null);

  const [appointments, setAppointments] = useState<AppointmentRecord[]>([]);
  const [requestedBookings, setRequestedBookings] = useState<AppointmentRecord[]>([]);
  const [requestBays, setRequestBays] = useState<Record<string, string>>({});
  const [publicSlug, setPublicSlug] = useState('');
  const [bayCapacity, setBayCapacity] = useState<BayCapacityStat[]>([]);
  const [statusFilter, setStatusFilter] = useState<AppointmentStatus | 'ALL'>('ALL');
  const [viewMode, setViewMode] = useState<'list' | 'timeline'>('list');
  const [draggedApptId, setDraggedApptId] = useState<string | null>(null);
  const [timelineDropSlot, setTimelineDropSlot] = useState<string | null>(null);

  const [messages, setMessages] = useState<CustomerMessageRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [advisorFilter, setAdvisorFilter] = useState('ALL');
  const [team, setTeam] = useState<TeamMemberSummary[]>([]);

  // Book Appointment modal state
  const [bookModalOpen, setBookModalOpen] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [bookCustomerId, setBookCustomerId] = useState('');
  const [bookVehicleId, setBookVehicleId] = useState('');
  const [bookBay, setBookBay] = useState('Bay 1');
  const [bookStartLocal, setBookStartLocal] = useState(() => {
    const d = new Date(Date.now() + 3600_000);
    d.setMinutes(0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
  });
  const [bookHours, setBookHours] = useState('1.5');
  const [bookWaiter, setBookWaiter] = useState(false);
  const [bookConcern, setBookConcern] = useState('');

  // Comms composer state
  const [msgCustomerId, setMsgCustomerId] = useState('');
  const [msgChannel, setMsgChannel] = useState<MessageChannel>('SMS');
  const [msgDirection, setMsgDirection] = useState<MessageDirection>('OUTBOUND');
  const [msgBody, setMsgBody] = useState('');
  const [lastSmsUri, setLastSmsUri] = useState<string | null>(null);

  const loadScheduleAndComms = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [apptRes, reqRes, msgRes, custRes, teamRes, settingsRes] =
        await Promise.all([
          apiFetch<{
            appointments: AppointmentRecord[];
            bay_capacity?: BayCapacityStat[];
          }>(
            `/v1/appointments${statusFilter !== 'ALL' ? `?status=${statusFilter}` : ''}`,
          ),
          apiFetch<{ appointments: AppointmentRecord[] }>(
            '/v1/appointments?status=REQUESTED',
          ).catch(() => ({ appointments: [] as AppointmentRecord[] })),
          apiFetch<{
            messages: CustomerMessageRecord[];
            unread_count?: number;
          }>(
            `/v1/messages${
              unreadOnly || advisorFilter !== 'ALL'
                ? `?${new URLSearchParams({
                    ...(unreadOnly ? { unread_only: 'true' } : {}),
                    ...(advisorFilter !== 'ALL'
                      ? { advisor_id: advisorFilter }
                      : {}),
                  }).toString()}`
                : ''
            }`,
          ),
          intakeApi.listCustomers().catch(() => ({ customers: [] })),
          settingsApi.getTeam().catch(() => ({ team: [] })),
          settingsApi.getSettings().catch(() => null),
        ]);

      setAppointments(apptRes.appointments ?? []);
      setRequestedBookings(reqRes.appointments ?? []);
      setBayCapacity(apptRes.bay_capacity ?? []);
      const maybeSlug = (
        settingsRes?.shop as unknown as { public_slug?: string | null } | undefined
      )?.public_slug;
      if (maybeSlug) {
        setPublicSlug(maybeSlug);
      }
      setMessages(msgRes.messages ?? []);
      setUnreadCount(Number(msgRes.unread_count ?? 0));
      setCustomers(custRes.customers ?? []);
      setTeam(teamRes.team ?? []);

      if (!bookCustomerId && custRes.customers[0]) {
        setBookCustomerId(custRes.customers[0].id);
      }
      if (!msgCustomerId && custRes.customers[0]) {
        setMsgCustomerId(custRes.customers[0].id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load schedule & comms inbox.',
      );
    } finally {
      setLoading(false);
    }
  }, [statusFilter, unreadOnly, advisorFilter, bookCustomerId, msgCustomerId]);

  useEffect(() => {
    void loadScheduleAndComms();
  }, [loadScheduleAndComms]);

  // Load vehicles for selected customer in Book Appointment modal
  useEffect(() => {
    if (!bookCustomerId) {
      setVehicles([]);
      setBookVehicleId('');
      return;
    }
    intakeApi
      .listVehicles({ customer_id: bookCustomerId })
      .then((res) => {
        setVehicles(res.vehicles ?? []);
        if (res.vehicles[0]) {
          setBookVehicleId(res.vehicles[0].id);
        } else {
          setBookVehicleId('');
        }
      })
      .catch(() => setVehicles([]));
  }, [bookCustomerId]);

  // Real-time SSE refresh
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource(getEventsStreamUrl(), {
      withCredentials: true,
    });
    const refresh = () => void loadScheduleAndComms();
    source.addEventListener('appointment.updated', refresh);
    source.addEventListener('schedule.request_created', refresh);
    source.addEventListener('comms.message_created', refresh);
    return () => source.close();
  }, [loadScheduleAndComms]);

  async function handleCreateAppointment(e: React.FormEvent) {
    e.preventDefault();
    if (!bookCustomerId || !bookVehicleId) {
      setErrorMsg('Select both a customer and vehicle to book an appointment.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const startMs = Date.parse(bookStartLocal);
      const startDate = Number.isNaN(startMs) ? new Date() : new Date(startMs);
      const estHrs = Math.max(0.5, Number.parseFloat(bookHours) || 1);
      const endDate = new Date(startDate.getTime() + estHrs * 3600_000);

      await scheduleApi.createAppointment({
        customer_id: bookCustomerId,
        vehicle_id: bookVehicleId,
        bay_label: bookBay,
        scheduled_start: startDate.toISOString(),
        scheduled_end: endDate.toISOString(),
        estimated_hours: estHrs,
        is_waiter: bookWaiter,
        concern_summary: bookConcern.trim() || 'Scheduled Service',
      });
      setBookModalOpen(false);
      setBookConcern('');
      setFeedback({ message: 'Appointment booked.' });
      await loadScheduleAndComms();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to book appointment.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmOnlineRequest(appt: AppointmentRecord) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    const chosenBay = requestBays[appt.id] || appt.bay_label || 'Bay 1';
    try {
      await appointmentsApi.confirm(appt.id, { bay_label: chosenBay });
      setFeedback({
        message: `Confirmed online request ${appt.request_ref ?? ''} for ${appt.customer_name ?? 'Customer'} in ${chosenBay}.`,
      });
      await loadScheduleAndComms();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to confirm online booking request.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyBookingLink() {
    if (!publicSlug) {
      setErrorMsg('Configure a Public Booking Slug in Shop Settings first.');
      return;
    }
    const url = `${window.location.origin}/book/${publicSlug}`;
    try {
      await navigator.clipboard.writeText(url);
      setFeedback({ message: `Copied public booking link: ${url}` });
    } catch {
      setFeedback({ message: `Public booking link: ${url}` });
    }
  }

  async function handleTimelineDrop(
    apptId: string,
    targetBay: string,
    targetHour: number,
  ) {
    const appt = appointments.find((a) => a.id === apptId);
    if (!appt) return;
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const startDate = new Date(appt.scheduled_start);
      const safeStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;
      safeStart.setHours(targetHour, 0, 0, 0);
      const durationMs = Math.max(0.5, appt.estimated_hours || 1) * 3600_000;
      const safeEnd = new Date(safeStart.getTime() + durationMs);

      await scheduleApi.updateAppointment(appt.id, {
        bay_label: targetBay,
        scheduled_start: safeStart.toISOString(),
        scheduled_end: safeEnd.toISOString(),
        expected_version: appt.version,
      });
      setFeedback({
        message: `Moved ${appt.customer_name ?? 'Appointment'} to ${targetBay} at ${
          targetHour > 12 ? `${targetHour - 12} PM` : targetHour === 12 ? '12 PM' : `${targetHour} AM`
        }.`,
      });
      await loadScheduleAndComms();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to reassign bay timeline slot.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckIn(appt: AppointmentRecord) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await scheduleApi.checkInAppointment(appt.id);
      setFeedback({
        message: `Checked in ${appt.customer_name ?? 'Customer'} -> RO #${res.repair_order.ro_number} created.`,
        roId: res.repair_order.id,
        roNumber: res.repair_order.ro_number,
      });
      await loadScheduleAndComms();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to check in appointment.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!msgCustomerId || !msgBody.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await commsApi.sendMessage({
        customer_id: msgCustomerId,
        channel: msgChannel,
        direction: msgDirection,
        body: msgBody.trim(),
      });
      const selectedCust = customers.find((c) => c.id === msgCustomerId);
      setLastSmsUri(
        res.smsShareUri ??
          buildCrossPlatformSmsUri(selectedCust?.phone_e164 ?? '', msgBody.trim()),
      );
      setMsgBody('');
      await loadScheduleAndComms();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to record message.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="z14-schedule-comms" className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Bay Schedule &amp; 2-Way Advisor Comms Inbox</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Monitor bay capacity, book appointments, 1-click check-in into active ROs, and manage advisor-routed SMS/call threads.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('timeline')}
              aria-pressed={viewMode === 'timeline'}
              data-testid="schedule-view-timeline"
              className={[
                'min-h-[30px] px-2.5 rounded-md text-xs font-bold cursor-pointer',
                viewMode === 'timeline'
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              Bay Timeline
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-pressed={viewMode === 'list'}
              data-testid="schedule-view-list"
              className={[
                'min-h-[30px] px-2.5 rounded-md text-xs font-bold cursor-pointer',
                viewMode === 'list'
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              List
            </button>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => void handleCopyBookingLink()}
            leftIcon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="copy-booking-link-btn"
          >
            Copy Booking Link
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={loading}
            onClick={() => void loadScheduleAndComms()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
          <Button
            type="button"
            variant="primary"
            size="compact"
            onClick={() => setBookModalOpen(true)}
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="open-book-appointment"
          >
            Book Appointment
          </Button>
        </div>
      </div>

      {/* Bay Capacity Utilization Meters */}
      {bayCapacity.length > 0 && (
        <section
          aria-label="Bay capacity utilization"
          className="grid grid-cols-2 md:grid-cols-4 gap-3"
        >
          {bayCapacity.map((bay) => {
            const pct = Math.min(
              100,
              Math.round((bay.booked_hours / bay.daily_capacity_hours) * 100),
            );
            return (
              <Card key={bay.bay_label} density="compact" padding="sm">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>{bay.bay_label}</span>
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    {bay.booked_hours.toFixed(1)}h / {bay.daily_capacity_hours}h
                  </span>
                </div>
                <div className="mt-1.5 h-2 rounded-full bg-[var(--bg-surface-alt)] overflow-hidden border border-[var(--border-subtle)]">
                  <div
                    className="h-full bg-[var(--accent-solid)]"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="mt-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                  {bay.appointment_count} appointment
                  {bay.appointment_count === 1 ? '' : 's'}
                </div>
              </Card>
            );
          })}
        </section>
      )}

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
          data-testid="schedule-feedback"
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
              data-testid="checkin-open-ro-link"
            >
              Open RO #{feedback.roNumber ?? ''} →
            </Link>
          )}
        </div>
      )}

      {/* Incoming Online Booking Requests (V1.4) */}
      <Card
        density="compact"
        padding="md"
        className="flex flex-col gap-3"
        data-testid="online-booking-requests-panel"
      >
        <CardHeader className="mb-0">
          <div className="flex items-center gap-2">
            <Globe
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <CardTitle>
              Online Booking Requests ({requestedBookings.length})
            </CardTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {publicSlug && (
              <Link
                href={`/book/${publicSlug}`}
                className="text-xs font-semibold text-[var(--accent-primary)] hover:underline"
              >
                Preview /book/{publicSlug} →
              </Link>
            )}
          </div>
        </CardHeader>

        {requestedBookings.length === 0 ? (
          <div className="py-3 text-xs text-[var(--text-muted)]">
            No pending online booking requests. Share your public booking URL via Copy Booking Link above.
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {requestedBookings.map((req) => {
              const chosenBay = requestBays[req.id] || req.bay_label || 'Bay 1';
              return (
                <div
                  key={req.id}
                  data-testid={`online-request-card-${req.id}`}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="urgent" size="sm">
                        REQUESTED
                      </Badge>
                      {req.request_ref && (
                        <Badge variant="outline" mono size="sm">
                          {req.request_ref}
                        </Badge>
                      )}
                      {req.is_waiter && (
                        <Badge variant="monitor" solid size="sm">
                          WAITER
                        </Badge>
                      )}
                      {req.preferred_tech_name && (
                        <Badge variant="accent" size="sm">
                          Tech Req: {req.preferred_tech_name}
                        </Badge>
                      )}
                      {req.safety_triage_level && (
                        <Badge
                          variant={
                            req.safety_triage_level === 'DO_NOT_DRIVE'
                              ? 'urgent'
                              : req.safety_triage_level === 'SERVICE_SOON'
                                ? 'monitor'
                                : 'pass'
                          }
                          size="sm"
                        >
                          {req.safety_triage_level}
                        </Badge>
                      )}
                      <span className="tabular-nums text-xs font-bold text-[var(--text-primary)]">
                        {new Date(req.scheduled_start).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {req.customer_name ?? 'Customer'} ·{' '}
                      <span className="font-semibold text-[var(--text-secondary)]">
                        {req.vehicle_label ?? 'Vehicle'}
                      </span>
                    </div>
                    {req.concern_summary && (
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {req.concern_summary}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      aria-label={`Assign bay for ${req.customer_name ?? 'request'}`}
                      value={chosenBay}
                      onChange={(e) =>
                        setRequestBays((prev) => ({
                          ...prev,
                          [req.id]: e.target.value,
                        }))
                      }
                      className="min-h-[34px] px-2.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                      <option value="Bay 1">Bay 1</option>
                      <option value="Bay 2">Bay 2</option>
                      <option value="Bay 3">Bay 3</option>
                      <option value="Bay 4">Bay 4</option>
                    </select>
                    <Button
                      type="button"
                      variant="primary"
                      size="compact"
                      loading={busy}
                      onClick={() => void handleConfirmOnlineRequest(req)}
                      data-testid={`confirm-booking-${req.id}`}
                    >
                      Confirm &amp; Assign Bay
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Main Split: Appointments (7 cols) + Advisor Comms Inbox (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <Card density="compact" padding="md" className="lg:col-span-7 flex flex-col gap-3">
          <CardHeader className="mb-0">
            <CardTitle>Appointments ({appointments.length})</CardTitle>
            <div className="flex flex-wrap gap-1.5">
              {(['ALL', 'REQUESTED', 'BOOKED', 'CONFIRMED', 'CHECKED_IN'] as const).map((st) => (
                <Button
                  key={st}
                  type="button"
                  variant={statusFilter === st ? 'primary' : 'secondary'}
                  size="compact"
                  onClick={() => setStatusFilter(st)}
                >
                  {st.replace(/_/g, ' ')}
                </Button>
              ))}
            </div>
          </CardHeader>

          {viewMode === 'timeline' ? (
            <div
              data-testid="z29-schedule-timeline"
              className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg"
            >
              {(() => {
                const bays = ['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4'];
                const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
                const formatHour = (hr: number) =>
                  hr > 12 ? `${hr - 12} PM` : hr === 12 ? '12 PM' : `${hr} AM`;

                return (
                  <table className="w-full min-w-[680px] text-xs border-collapse">
                    <thead>
                      <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                        <th className="py-2 px-2.5 text-left font-bold text-[var(--text-secondary)] w-24">
                          Bay
                        </th>
                        {hours.map((hr) => (
                          <th
                            key={hr}
                            className="py-2 px-1.5 text-center font-bold text-[var(--text-secondary)] tabular-nums border-l border-[var(--border-subtle)]"
                          >
                            {formatHour(hr)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {bays.map((bay) => (
                        <tr
                          key={bay}
                          className="border-b border-[var(--border-subtle)] last:border-b-0"
                        >
                          <td className="py-2 px-2.5 font-bold text-[var(--text-primary)] bg-[var(--bg-surface-alt)]">
                            {bay}
                          </td>
                          {hours.map((hr) => {
                            const slotKey = `${bay}:${hr}`;
                            const slotAppts = appointments.filter((appt) => {
                              const targetBay = appt.bay_label || 'Bay 1';
                              const startHour = new Date(
                                appt.scheduled_start,
                              ).getHours();
                              const clampedHour = Math.min(
                                18,
                                Math.max(8, startHour),
                              );
                              return targetBay === bay && clampedHour === hr;
                            });
                            const isHover = timelineDropSlot === slotKey;

                            return (
                              <td
                                key={slotKey}
                                data-testid={`timeline-slot-${bay.replace(/\s+/g, '')}-${hr}`}
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = 'move';
                                  if (timelineDropSlot !== slotKey) {
                                    setTimelineDropSlot(slotKey);
                                  }
                                }}
                                onDragLeave={() => {
                                  if (timelineDropSlot === slotKey) {
                                    setTimelineDropSlot(null);
                                  }
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  setTimelineDropSlot(null);
                                  const droppedId =
                                    e.dataTransfer.getData('text/plain') ||
                                    draggedApptId;
                                  setDraggedApptId(null);
                                  if (droppedId) {
                                    void handleTimelineDrop(droppedId, bay, hr);
                                  }
                                }}
                                className={[
                                  'align-top p-1 min-h-[56px] h-[56px] border-l border-[var(--border-subtle)] transition-colors',
                                  isHover
                                    ? 'bg-[var(--bg-surface-alt)] ring-2 ring-inset ring-[var(--accent-solid)]'
                                    : 'bg-[var(--bg-canvas)]',
                                ].join(' ')}
                              >
                                <div className="flex flex-col gap-1">
                                  {slotAppts.map((appt) => (
                                    <div
                                      key={appt.id}
                                      draggable
                                      onDragStart={(e) => {
                                        setDraggedApptId(appt.id);
                                        e.dataTransfer.setData(
                                          'text/plain',
                                          appt.id,
                                        );
                                        e.dataTransfer.effectAllowed = 'move';
                                      }}
                                      onDragEnd={() => {
                                        setDraggedApptId(null);
                                        setTimelineDropSlot(null);
                                      }}
                                      data-testid={`timeline-appt-${appt.id}`}
                                      className="rounded border border-[var(--accent-solid)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] leading-tight cursor-grab active:cursor-grabbing"
                                    >
                                      <div className="font-bold text-[var(--text-primary)] truncate">
                                        {appt.customer_name ?? 'Customer'}
                                      </div>
                                      <div className="text-[var(--text-secondary)] truncate">
                                        {appt.vehicle_label ?? appt.concern_summary ?? appt.status}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                );
              })()}
            </div>
          ) : appointments.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              No appointments match this status filter.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {appointments.map((appt) => (
                <div
                  key={appt.id}
                  data-testid={`appointment-card-${appt.id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <VehicleStatusBadge
                        stage={appt.status === 'CHECKED_IN' ? 'IN_PROGRESS' : 'TO_START'}
                      />
                      <Badge variant="outline" size="sm">
                        {appt.bay_label ?? 'Unassigned'}
                      </Badge>
                      <Badge
                        variant={
                          appt.status === 'CHECKED_IN'
                            ? 'pass'
                            : appt.status === 'CONFIRMED'
                              ? 'accent'
                              : appt.status === 'REQUESTED'
                                ? 'urgent'
                                : 'monitor'
                        }
                        size="sm"
                      >
                        {appt.status}
                      </Badge>
                      {appt.is_waiter && (
                        <Badge variant="monitor" solid size="sm">
                          WAITER
                        </Badge>
                      )}
                      {appt.preferred_tech_name && (
                        <Badge variant="accent" size="sm">
                          Tech Req: {appt.preferred_tech_name}
                        </Badge>
                      )}
                      {appt.safety_triage_level && (
                        <Badge
                          variant={
                            appt.safety_triage_level === 'DO_NOT_DRIVE'
                              ? 'urgent'
                              : appt.safety_triage_level === 'SERVICE_SOON'
                                ? 'monitor'
                                : 'pass'
                          }
                          size="sm"
                        >
                          {appt.safety_triage_level}
                        </Badge>
                      )}
                      <span className="tabular-nums text-xs font-bold text-[var(--text-primary)] flex items-center gap-1">
                        <Clock className="h-3 w-3 text-[var(--text-muted)]" />
                        {new Date(appt.scheduled_start).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}{' '}
                        ({appt.estimated_hours.toFixed(1)}h)
                      </span>
                    </div>

                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      {appt.customer_name ?? 'Customer'} ·{' '}
                      <span className="font-semibold text-[var(--text-secondary)]">
                        {appt.vehicle_label ?? 'Vehicle'}
                      </span>
                    </div>
                    {appt.concern_summary && (
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {appt.concern_summary}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {appt.ro_id ? (
                      <Link href={`/counter/ro/${appt.ro_id}`}>
                        <Button type="button" variant="secondary" size="compact">
                          View RO →
                        </Button>
                      </Link>
                    ) : (
                      appt.status !== 'CANCELLED' && (
                        <Button
                          type="button"
                          variant="primary"
                          size="compact"
                          loading={busy}
                          onClick={() => void handleCheckIn(appt)}
                          data-testid={`checkin-btn-${appt.id}`}
                        >
                          Check In → Open RO
                        </Button>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Advisor-Routed 2-Way SMS / Comms Inbox */}
        <Card density="compact" padding="md" className="lg:col-span-5 flex flex-col gap-3">
          <CardHeader className="mb-0">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-[var(--accent-primary)]" />
              <CardTitle>Advisor Comms Inbox</CardTitle>
            </div>
            <Badge variant={unreadCount > 0 ? 'urgent' : 'pass'} size="sm">
              {unreadCount} Unread
            </Badge>
          </CardHeader>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setUnreadOnly((prev) => !prev)}
              className={[
                'min-h-[32px] px-2.5 rounded border text-xs font-semibold cursor-pointer',
                unreadOnly
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-[var(--accent-solid)]'
                  : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
              ].join(' ')}
            >
              Unread Only
            </button>
            <select
              value={advisorFilter}
              onChange={(e) => setAdvisorFilter(e.target.value)}
              aria-label="Filter messages by advisor"
              className="flex-1 min-h-[32px] px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs"
            >
              <option value="ALL">All Advisors</option>
              {team.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.role_code})
                </option>
              ))}
            </select>
          </div>

          {/* Message Feed */}
          <div className="max-h-72 overflow-y-auto flex flex-col gap-2">
            {messages.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                No customer messages match filter.
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  data-testid={`comms-msg-${m.id}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5">
                      <Badge
                        variant={m.direction === 'INBOUND' ? 'monitor' : 'accent'}
                        size="sm"
                      >
                        {m.direction}
                      </Badge>
                      <Badge variant="outline" mono size="sm">
                        {m.channel}
                      </Badge>
                      <span className="font-bold">
                        {m.customer_name ?? 'Customer'}
                      </span>
                    </div>
                    {m.ro_id && m.ro_number && (
                      <Link
                        href={`/counter/ro/${m.ro_id}`}
                        className="mono-code text-[11px] font-bold text-[var(--accent-primary)] hover:underline"
                      >
                        RO #{m.ro_number}
                      </Link>
                    )}
                  </div>
                  <p className="text-[var(--text-primary)]">{m.body}</p>
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                    <span>{new Date(m.created_at).toLocaleString()}</span>
                    {!m.read_at && (
                      <button
                        type="button"
                        onClick={async () => {
                          await commsApi.markRead(m.id);
                          await loadScheduleAndComms();
                        }}
                        className="text-[var(--accent-primary)] font-semibold hover:underline cursor-pointer"
                      >
                        Mark Read
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Send / Log Message Form */}
          <form
            onSubmit={(e) => void handleSendMessage(e)}
            className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-2"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Select
                label="Customer"
                value={msgCustomerId}
                onChange={(e) => setMsgCustomerId(e.target.value)}
                data-testid="comms-customer-select"
                options={
                  customers.length > 0
                    ? customers.map((c) => ({
                        value: c.id,
                        label:
                          c.company_name ||
                          [c.first_name, c.last_name].filter(Boolean).join(' ') ||
                          'Customer',
                      }))
                    : [{ value: '', label: 'No customers' }]
                }
              />
              <Select
                label="Channel"
                value={msgChannel}
                onChange={(e) => setMsgChannel(e.target.value as MessageChannel)}
                options={[
                  { value: 'SMS', label: 'SMS' },
                  { value: 'CALL_NOTE', label: 'Phone Call Note' },
                  { value: 'EMAIL', label: 'Email' },
                ]}
              />
              <Select
                label="Direction"
                value={msgDirection}
                onChange={(e) =>
                  setMsgDirection(e.target.value as MessageDirection)
                }
                options={[
                  { value: 'OUTBOUND', label: 'Outbound' },
                  { value: 'INBOUND', label: 'Inbound' },
                ]}
              />
            </div>

            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <Input
                  value={msgBody}
                  onChange={(e) => setMsgBody(e.target.value)}
                  placeholder="Write SMS update or call summary..."
                  data-testid="comms-body-input"
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={busy}
                disabled={!msgCustomerId || !msgBody.trim()}
                leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                data-testid="comms-send-btn"
              >
                Send
              </Button>
            </div>

            {lastSmsUri && (
              <a
                href={lastSmsUri}
                className="text-xs font-semibold text-[var(--accent-primary)] hover:underline"
              >
                Open in OS Messages app (sms:) →
              </a>
            )}
          </form>
        </Card>
      </div>

      {/* Book Appointment Modal */}
      <ModalSheet
        open={bookModalOpen}
        onClose={() => setBookModalOpen(false)}
        title="Book Shop Appointment"
        description="Reserve a bay slot and optionally mark customer as Waiter."
        size="md"
        testId="book-appointment-modal"
      >
        <form
          onSubmit={(e) => void handleCreateAppointment(e)}
          className="flex flex-col gap-3"
        >
          <Select
            label="Customer"
            value={bookCustomerId}
            onChange={(e) => setBookCustomerId(e.target.value)}
            data-testid="appt-customer-select"
            options={
              customers.length > 0
                ? customers.map((c) => ({
                    value: c.id,
                    label:
                      c.company_name ||
                      [c.first_name, c.last_name].filter(Boolean).join(' ') ||
                      'Customer',
                  }))
                : [{ value: '', label: 'No customers' }]
            }
          />
          <Select
            label="Vehicle"
            value={bookVehicleId}
            onChange={(e) => setBookVehicleId(e.target.value)}
            data-testid="appt-vehicle-select"
            options={
              vehicles.length > 0
                ? vehicles.map((v) => ({
                    value: v.id,
                    label:
                      [v.year, v.make, v.model, v.license_plate]
                        .filter(Boolean)
                        .join(' ') || 'Vehicle',
                  }))
                : [{ value: '', label: 'No vehicles for customer' }]
            }
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Select
              label="Bay"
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
          <Input
            label="Concern Summary"
            value={bookConcern}
            onChange={(e) => setBookConcern(e.target.value)}
            placeholder="e.g. 60k service & front brake check"
            data-testid="appt-concern-input"
          />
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
              onClick={() => setBookModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={busy}
              data-testid="submit-book-appointment"
            >
              Book Appointment
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
