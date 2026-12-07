'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CalendarOff,
  CalendarRange,
  CheckCircle2,
  Clock,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  Select,
} from '@/components/ui';
import {
  ApiError,
  getEventsStreamUrl,
  schedulerApi,
  type BusinessHoursMap,
  type EmployeeDayScheduleInput,
  type ScheduleExceptionType,
  type SchedulerWorkspaceResponse,
  type TeamMemberScheduleDto,
  type TimeOffType,
} from '@/lib/api-client';

const SHOP_DAYS = [
  { key: 'mon', label: 'Monday', dow: 1 },
  { key: 'tue', label: 'Tuesday', dow: 2 },
  { key: 'wed', label: 'Wednesday', dow: 3 },
  { key: 'thu', label: 'Thursday', dow: 4 },
  { key: 'fri', label: 'Friday', dow: 5 },
  { key: 'sat', label: 'Saturday', dow: 6 },
  { key: 'sun', label: 'Sunday', dow: 0 },
] as const;

type ShopDayKey = (typeof SHOP_DAYS)[number]['key'];

interface DayHoursForm {
  closed: boolean;
  open: string;
  close: string;
}

function parseHoursWindow(raw: string | null | undefined): DayHoursForm {
  if (!raw || !raw.includes('-')) {
    return { closed: true, open: '08:00', close: '17:00' };
  }
  const [open, close] = raw.split('-').map((s) => s.trim().slice(0, 5));
  if (!open || !close) {
    return { closed: true, open: '08:00', close: '17:00' };
  }
  return { closed: false, open, close };
}

function defaultWeekDays(primaryBay: string | null): EmployeeDayScheduleInput[] {
  return [0, 1, 2, 3, 4, 5, 6].map((dow) => {
    const isWeekday = dow >= 1 && dow <= 5;
    const isSat = dow === 6;
    return {
      day_of_week: dow,
      is_working: isWeekday || isSat,
      shift_start_local: isSat ? '08:30' : '08:00',
      shift_end_local: isSat ? '14:00' : '17:00',
      lunch_start_local: isWeekday ? '12:00' : null,
      lunch_end_local: isWeekday ? '13:00' : null,
      primary_bay_label: primaryBay,
    };
  });
}

function normalizeTeamDays(
  member: TeamMemberScheduleDto,
  defaultBay: string | null,
): EmployeeDayScheduleInput[] {
  const base = defaultWeekDays(defaultBay);
  return base.map((def) => {
    const match = member.days.find((d) => d.day_of_week === def.day_of_week);
    if (!match) return def;
    return {
      day_of_week: match.day_of_week,
      is_working: match.is_working,
      shift_start_local: match.shift_start_local.slice(0, 5),
      shift_end_local: match.shift_end_local.slice(0, 5),
      lunch_start_local: match.lunch_start_local
        ? match.lunch_start_local.slice(0, 5)
        : null,
      lunch_end_local: match.lunch_end_local
        ? match.lunch_end_local.slice(0, 5)
        : null,
      primary_bay_label: match.primary_bay_label ?? defaultBay,
    };
  });
}

export default function BusinessSchedulerPage() {
  const [workspace, setWorkspace] =
    useState<SchedulerWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Shop Business Hours
  const [hoursForm, setHoursForm] = useState<Record<ShopDayKey, DayHoursForm>>({
    mon: { closed: false, open: '08:00', close: '17:00' },
    tue: { closed: false, open: '08:00', close: '17:00' },
    wed: { closed: false, open: '08:00', close: '17:00' },
    thu: { closed: false, open: '08:00', close: '17:00' },
    fri: { closed: false, open: '08:00', close: '17:00' },
    sat: { closed: false, open: '08:30', close: '14:00' },
    sun: { closed: true, open: '09:00', close: '13:00' },
  });

  // Exception Form
  const [exDate, setExDate] = useState('');
  const [exType, setExType] = useState<ScheduleExceptionType>('CLOSED');
  const [exOpen, setExOpen] = useState('09:00');
  const [exClose, setExClose] = useState('14:00');
  const [exLabel, setExLabel] = useState('');

  // Employee Weekly Shifts
  const [selectedUserId, setSelectedUserId] = useState('');
  const [staffDays, setStaffDays] = useState<
    Record<string, EmployeeDayScheduleInput[]>
  >({});

  // Time Off Request Form
  const [ptoUserId, setPtoUserId] = useState('');
  const [ptoStart, setPtoStart] = useState('');
  const [ptoEnd, setPtoEnd] = useState('');
  const [ptoType, setPtoType] = useState<TimeOffType>('VACATION');
  const [ptoReason, setPtoReason] = useState('');

  const hydrateWorkspace = useCallback((ws: SchedulerWorkspaceResponse) => {
    setWorkspace(ws);
    setHoursForm({
      mon: parseHoursWindow(ws.business_hours.mon),
      tue: parseHoursWindow(ws.business_hours.tue),
      wed: parseHoursWindow(ws.business_hours.wed),
      thu: parseHoursWindow(ws.business_hours.thu),
      fri: parseHoursWindow(ws.business_hours.fri),
      sat: parseHoursWindow(ws.business_hours.sat),
      sun: parseHoursWindow(ws.business_hours.sun),
    });

    const firstBay = ws.bay_labels[0] ?? 'Bay 1';
    const nextStaff: Record<string, EmployeeDayScheduleInput[]> = {};
    for (const member of ws.team_schedules) {
      nextStaff[member.user_id] = normalizeTeamDays(member, firstBay);
    }
    setStaffDays(nextStaff);
    setSelectedUserId((prev) =>
      prev && ws.team_schedules.some((m) => m.user_id === prev)
        ? prev
        : (ws.team_schedules.find((m) => m.role_code === 'TECH')?.user_id ??
          ws.team_schedules[0]?.user_id ??
          ''),
    );
    setPtoUserId((prev) =>
      prev && ws.team_schedules.some((m) => m.user_id === prev)
        ? prev
        : (ws.team_schedules[0]?.user_id ?? ''),
    );
  }, []);

  const loadWorkspace = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const ws = await schedulerApi.getWorkspace({ days: 7 });
        hydrateWorkspace(ws);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to load Shop Scheduler workspace.',
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [hydrateWorkspace],
  );

  useEffect(() => {
    void loadWorkspace(false);
  }, [loadWorkspace]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(getEventsStreamUrl(), { withCredentials: true });
    const onRefresh = () => void loadWorkspace(true);
    es.addEventListener('scheduler.updated', onRefresh);
    es.addEventListener('appointment.created', onRefresh);
    es.addEventListener('appointment.updated', onRefresh);
    return () => es.close();
  }, [loadWorkspace]);

  async function handleSaveBusinessHours(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const payload: BusinessHoursMap = {};
      for (const { key } of SHOP_DAYS) {
        const d = hoursForm[key];
        payload[key] = d.closed ? null : `${d.open}-${d.close}`;
      }
      await schedulerApi.updateBusinessHours(payload);
      await loadWorkspace(true);
      setSuccessMsg('Shop operating hours updated & synced to public slots.');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to save operating hours.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveException(e: React.FormEvent) {
    e.preventDefault();
    if (!exDate || !exLabel.trim()) {
      setErrorMsg('Select a date and label for the holiday or closure.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await schedulerApi.upsertException({
        exception_date: exDate,
        exception_type: exType,
        open_time: exType === 'MODIFIED_HOURS' ? exOpen : null,
        close_time: exType === 'MODIFIED_HOURS' ? exClose : null,
        label: exLabel.trim(),
      });
      setExLabel('');
      await loadWorkspace(true);
      setSuccessMsg(`Saved schedule exception for ${exDate}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to save exception.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteException(id: string) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await schedulerApi.deleteException(id);
      await loadWorkspace(true);
      setSuccessMsg('Removed schedule exception.');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to delete exception.',
      );
    } finally {
      setBusy(false);
    }
  }

  function applyStandardPreset(userId: string) {
    const bay = workspace?.bay_labels[0] ?? 'Bay 1';
    setStaffDays((prev) => ({
      ...prev,
      [userId]: defaultWeekDays(bay),
    }));
  }

  function updateMemberDay(
    userId: string,
    dow: number,
    patch: Partial<EmployeeDayScheduleInput>,
  ) {
    setStaffDays((prev) => {
      const list = prev[userId] ?? defaultWeekDays(workspace?.bay_labels[0] ?? 'Bay 1');
      return {
        ...prev,
        [userId]: list.map((d) =>
          d.day_of_week === dow ? { ...d, ...patch } : d,
        ),
      };
    });
  }

  async function handleSaveEmployeeSchedule() {
    if (!selectedUserId) return;
    const days = staffDays[selectedUserId];
    if (!days) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await schedulerApi.updateEmployeeWeeklySchedule(selectedUserId, {
        days,
      });
      await loadWorkspace(true);
      const member = workspace?.team_schedules.find(
        (m) => m.user_id === selectedUserId,
      );
      setSuccessMsg(
        `Saved weekly shift roster for ${member?.full_name ?? 'staff member'}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to update weekly shift schedule.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitTimeOff(e: React.FormEvent) {
    e.preventDefault();
    if (!ptoStart || !ptoEnd) {
      setErrorMsg('Choose start and end dates for time off.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await schedulerApi.requestTimeOff({
        user_id: ptoUserId || undefined,
        start_date: ptoStart,
        end_date: ptoEnd,
        time_off_type: ptoType,
        reason: ptoReason.trim() || null,
      });
      setPtoReason('');
      await loadWorkspace(true);
      setSuccessMsg('Time-off request submitted.');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to submit time-off request.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleReviewTimeOff(
    id: string,
    status: 'APPROVED' | 'DENIED',
  ) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await schedulerApi.reviewTimeOff(id, { status });
      await loadWorkspace(true);
      setSuccessMsg(`Marked time-off request as ${status}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to review time-off request.',
      );
    } finally {
      setBusy(false);
    }
  }

  const selectedMember =
    workspace?.team_schedules.find((m) => m.user_id === selectedUserId) ?? null;
  const selectedMemberDays = selectedUserId
    ? (staffDays[selectedUserId] ?? [])
    : [];

  return (
    <div
      data-testid="z47-business-scheduler"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <CalendarRange
              className="h-5 w-5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Shop Hours, Shifts, Holidays &amp; Bay Capacity</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Configure Mon–Sun operating hours and holiday closures synced to
            public online booking windows, plus internal technician shifts,
            lunches, and PTO for shop capacity planning.
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="compact"
          loading={loading}
          onClick={() => void loadWorkspace(false)}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Sync Capacity
        </Button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <Badge variant="pass" size="md">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{successMsg}</span>
        </Badge>
      )}

      {/* 7-Day Tech-Hour vs. Booked-Bay Capacity Strip */}
      {workspace && (
        <Card
          density="compact"
          padding="md"
          data-testid="scheduler-capacity-strip"
          className="flex flex-col gap-3"
        >
          <CardHeader className="mb-0">
            <CardTitle className="flex items-center gap-2">
              <Clock
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>
                Next 7 Days Capacity ({workspace.shop_timezone})
              </span>
            </CardTitle>
            <Badge variant="outline" size="sm">
              {workspace.bay_labels.length} Bays Configured
            </Badge>
          </CardHeader>

          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2.5">
            {workspace.capacity_7d.map((day) => {
              const badgeVariant = day.is_closed
                ? 'neutral'
                : day.overbooked
                  ? 'urgent'
                  : day.utilization_pct >= 80
                    ? 'monitor'
                    : 'pass';
              const badgeLabel = day.is_closed
                ? 'Closed'
                : day.overbooked
                  ? 'Overbooked'
                  : day.utilization_pct >= 80
                    ? 'Busy'
                    : 'Open';
              return (
                <div
                  key={day.date}
                  data-testid={`capacity-day-${day.date}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1.5 min-w-0"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                      {day.day_label}
                    </span>
                    <Badge variant={badgeVariant} size="sm">
                      {badgeLabel}
                    </Badge>
                  </div>
                  <div className="text-[11px] mono-code text-[var(--text-muted)]">
                    {day.date}
                  </div>
                  <div className="text-xs font-bold tabular-nums text-[var(--text-primary)]">
                    {day.booked_hours.toFixed(1)} /{' '}
                    {day.effective_capacity_hours.toFixed(1)} hrs
                  </div>
                  <div className="text-[11px] tabular-nums text-[var(--text-secondary)]">
                    Utilization: {day.utilization_pct}% · Tech{' '}
                    {day.tech_scheduled_hours.toFixed(1)}h
                  </div>
                  {day.exception_label && (
                    <div className="text-[11px] font-semibold text-[var(--urgent-fg)] truncate">
                      {day.exception_label}
                    </div>
                  )}
                  {day.pending_time_off_count > 0 && (
                    <Badge variant="monitor" size="sm">
                      {day.pending_time_off_count} Pending PTO
                    </Badge>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Shop Operating Hours (5 cols) */}
        <Card
          density="compact"
          padding="md"
          data-testid="scheduler-hours-form"
          className="lg:col-span-5 flex flex-col gap-3"
        >
          <CardHeader className="mb-0">
            <CardTitle>Mon–Sun Shop Operating Hours</CardTitle>
          </CardHeader>
          <form
            onSubmit={(e) => void handleSaveBusinessHours(e)}
            className="flex flex-col gap-2"
          >
            {SHOP_DAYS.map(({ key, label }) => {
              const row = hoursForm[key];
              return (
                <div
                  key={key}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="font-bold w-20 text-[var(--text-primary)]">
                    {label}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="time"
                      disabled={row.closed}
                      aria-label={`${label} open time`}
                      value={row.open}
                      onChange={(e) =>
                        setHoursForm((prev) => ({
                          ...prev,
                          [key]: { ...prev[key], open: e.target.value },
                        }))
                      }
                      className="min-h-[34px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 mono-code text-xs disabled:opacity-50"
                    />
                    <span>–</span>
                    <input
                      type="time"
                      disabled={row.closed}
                      aria-label={`${label} close time`}
                      value={row.close}
                      onChange={(e) =>
                        setHoursForm((prev) => ({
                          ...prev,
                          [key]: { ...prev[key], close: e.target.value },
                        }))
                      }
                      className="min-h-[34px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 mono-code text-xs disabled:opacity-50"
                    />
                  </div>
                  <button
                    type="button"
                    aria-pressed={row.closed}
                    onClick={() =>
                      setHoursForm((prev) => ({
                        ...prev,
                        [key]: { ...prev[key], closed: !prev[key].closed },
                      }))
                    }
                    className={[
                      'min-h-[36px] px-2.5 rounded border text-xs font-semibold cursor-pointer',
                      row.closed
                        ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                        : 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]',
                    ].join(' ')}
                  >
                    {row.closed ? 'Closed' : 'Open'}
                  </button>
                </div>
              );
            })}
            <div className="flex justify-end pt-2">
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={busy}
                leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                data-testid="scheduler-save-hours-btn"
              >
                Save Shop Hours
              </Button>
            </div>
          </form>
        </Card>

        {/* Holiday & Closure Exceptions (7 cols) */}
        <Card
          density="compact"
          padding="md"
          data-testid="scheduler-exceptions-card"
          className="lg:col-span-7 flex flex-col gap-3"
        >
          <CardHeader className="mb-0">
            <CardTitle className="flex items-center gap-2">
              <CalendarOff
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>Holidays &amp; Closure Overrides</span>
            </CardTitle>
          </CardHeader>

          <form
            onSubmit={(e) => void handleSaveException(e)}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 items-end"
          >
            <Input
              label="Date *"
              type="date"
              required
              value={exDate}
              onChange={(e) => setExDate(e.target.value)}
              data-testid="scheduler-exception-date"
            />
            <Select
              label="Exception Type"
              value={exType}
              onChange={(e) =>
                setExType(e.target.value as ScheduleExceptionType)
              }
              options={[
                { value: 'CLOSED', label: 'Closed All Day' },
                { value: 'MODIFIED_HOURS', label: 'Modified Hours' },
              ]}
              data-testid="scheduler-exception-type"
            />
            <Input
              label="Label *"
              required
              placeholder="Memorial Day / Calibration"
              value={exLabel}
              onChange={(e) => setExLabel(e.target.value)}
              data-testid="scheduler-exception-label"
            />
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={busy}
              leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
              data-testid="scheduler-add-exception-btn"
            >
              Add Holiday
            </Button>

            {exType === 'MODIFIED_HOURS' && (
              <>
                <Input
                  label="Modified Open"
                  type="time"
                  value={exOpen}
                  onChange={(e) => setExOpen(e.target.value)}
                />
                <Input
                  label="Modified Close"
                  type="time"
                  value={exClose}
                  onChange={(e) => setExClose(e.target.value)}
                />
              </>
            )}
          </form>

          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
            {!workspace || workspace.exceptions.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                No holiday or closure exceptions scheduled.
              </p>
            ) : (
              workspace.exceptions.map((ex) => (
                <div
                  key={ex.id}
                  data-testid={`scheduler-exception-${ex.exception_date}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" mono size="sm">
                      {ex.exception_date}
                    </Badge>
                    <Badge
                      variant={ex.exception_type === 'CLOSED' ? 'urgent' : 'monitor'}
                      size="sm"
                    >
                      {ex.exception_type === 'CLOSED'
                        ? 'CLOSED'
                        : `${ex.open_time?.slice(0, 5)}–${ex.close_time?.slice(0, 5)}`}
                    </Badge>
                    <span className="font-bold text-[var(--text-primary)]">
                      {ex.label}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="danger"
                    size="compact"
                    loading={busy}
                    onClick={() => void handleDeleteException(ex.id)}
                    leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Remove
                  </Button>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      {/* Employee Weekly Shifts & Lunch Roster */}
      <Card
        density="compact"
        padding="md"
        data-testid="scheduler-staff-roster"
        className="flex flex-col gap-3"
      >
        <CardHeader className="mb-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Users
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>Technician &amp; Staff Weekly Shift Roster</span>
            </CardTitle>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Employees without explicit shifts default cleanly to Shop
              Operating Hours. Configured shifts and lunch blocks adjust internal
              bay capacity and team scheduling without exposing individual
              technician schedules publicly.
            </p>
          </div>

          {selectedUserId && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => applyStandardPreset(selectedUserId)}
                data-testid="scheduler-preset-btn"
              >
                Apply Mon–Fri 8–5 + Lunch
              </Button>
              <Button
                type="button"
                variant="primary"
                size="compact"
                loading={busy}
                onClick={() => void handleSaveEmployeeSchedule()}
                leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="scheduler-save-shifts-btn"
              >
                Save Shift Roster
              </Button>
            </div>
          )}
        </CardHeader>

        {workspace && workspace.team_schedules.length > 0 && (
          <>
            <div className="flex flex-wrap gap-2">
              {workspace.team_schedules.map((m) => {
                const active = m.user_id === selectedUserId;
                return (
                  <button
                    key={m.user_id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedUserId(m.user_id)}
                    data-testid={`scheduler-staff-tab-${m.user_id}`}
                    className={[
                      'min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer flex items-center gap-2',
                      active
                        ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                    ].join(' ')}
                  >
                    <span>{m.full_name}</span>
                    <Badge variant="outline" mono size="sm">
                      {m.role_code}
                    </Badge>
                    {m.has_explicit_schedule && (
                      <Badge variant="pass" size="sm">
                        Custom
                      </Badge>
                    )}
                  </button>
                );
              })}
            </div>

            {selectedMember && (
              <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-lg">
                <table className="w-full min-w-[720px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[var(--bg-surface-alt)] border-b border-[var(--border-strong)]">
                      <th className="py-2 px-3">Day</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3">Shift Start</th>
                      <th className="py-2 px-3">Shift End</th>
                      <th className="py-2 px-3">Lunch Start</th>
                      <th className="py-2 px-3">Lunch End</th>
                      <th className="py-2 px-3">Primary Bay</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {SHOP_DAYS.map(({ label, dow }) => {
                      const d = selectedMemberDays.find(
                        (item) => item.day_of_week === dow,
                      );
                      if (!d) return null;
                      return (
                        <tr key={dow} className="bg-[var(--bg-canvas)]">
                          <td className="py-2 px-3 font-bold">{label}</td>
                          <td className="py-2 px-3">
                            <button
                              type="button"
                              aria-pressed={d.is_working}
                              onClick={() =>
                                updateMemberDay(selectedMember.user_id, dow, {
                                  is_working: !d.is_working,
                                })
                              }
                              className={[
                                'min-h-[32px] px-2.5 rounded border text-xs font-semibold cursor-pointer',
                                d.is_working
                                  ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                                  : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
                              ].join(' ')}
                            >
                              {d.is_working ? 'Working' : 'Off'}
                            </button>
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="time"
                              disabled={!d.is_working}
                              value={d.shift_start_local.slice(0, 5)}
                              onChange={(e) =>
                                updateMemberDay(selectedMember.user_id, dow, {
                                  shift_start_local: e.target.value,
                                })
                              }
                              className="min-h-[32px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 mono-code"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="time"
                              disabled={!d.is_working}
                              value={d.shift_end_local.slice(0, 5)}
                              onChange={(e) =>
                                updateMemberDay(selectedMember.user_id, dow, {
                                  shift_end_local: e.target.value,
                                })
                              }
                              className="min-h-[32px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 mono-code"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="time"
                              disabled={!d.is_working}
                              value={d.lunch_start_local?.slice(0, 5) ?? ''}
                              onChange={(e) =>
                                updateMemberDay(selectedMember.user_id, dow, {
                                  lunch_start_local: e.target.value || null,
                                  lunch_end_local: e.target.value
                                    ? (d.lunch_end_local ?? '13:00')
                                    : null,
                                })
                              }
                              className="min-h-[32px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 mono-code"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="time"
                              disabled={!d.is_working || !d.lunch_start_local}
                              value={d.lunch_end_local?.slice(0, 5) ?? ''}
                              onChange={(e) =>
                                updateMemberDay(selectedMember.user_id, dow, {
                                  lunch_end_local: e.target.value || null,
                                })
                              }
                              className="min-h-[32px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 mono-code"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <select
                              disabled={!d.is_working}
                              value={d.primary_bay_label ?? ''}
                              onChange={(e) =>
                                updateMemberDay(selectedMember.user_id, dow, {
                                  primary_bay_label: e.target.value || null,
                                })
                              }
                              className="min-h-[32px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2"
                            >
                              <option value="">Any Bay</option>
                              {workspace.bay_labels.map((b) => (
                                <option key={b} value={b}>
                                  {b}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Card>

      {/* Time-Off / PTO Request & Manager Approval Queue */}
      <Card
        density="compact"
        padding="md"
        data-testid="scheduler-timeoff-queue"
        className="flex flex-col gap-3"
      >
        <CardHeader className="mb-0">
          <CardTitle>Time-Off Requests &amp; Manager Approvals</CardTitle>
        </CardHeader>

        <form
          onSubmit={(e) => void handleSubmitTimeOff(e)}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end"
        >
          <Select
            label="Team Member"
            value={ptoUserId}
            onChange={(e) => setPtoUserId(e.target.value)}
            options={
              workspace?.team_schedules.map((m) => ({
                value: m.user_id,
                label: m.full_name,
              })) ?? []
            }
          />
          <Input
            label="Start Date *"
            type="date"
            required
            value={ptoStart}
            onChange={(e) => setPtoStart(e.target.value)}
            data-testid="scheduler-pto-start"
          />
          <Input
            label="End Date *"
            type="date"
            required
            value={ptoEnd}
            onChange={(e) => setPtoEnd(e.target.value)}
            data-testid="scheduler-pto-end"
          />
          <Select
            label="Type"
            value={ptoType}
            onChange={(e) => setPtoType(e.target.value as TimeOffType)}
            options={[
              { value: 'VACATION', label: 'Vacation' },
              { value: 'TRAINING', label: 'Training' },
              { value: 'SICK', label: 'Sick' },
              { value: 'PERSONAL', label: 'Personal' },
            ]}
          />
          <Input
            label="Reason (optional)"
            value={ptoReason}
            onChange={(e) => setPtoReason(e.target.value)}
            placeholder="ASE Training / PTO"
          />
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={busy}
            data-testid="scheduler-pto-submit-btn"
          >
            Submit Time-Off
          </Button>
        </form>

        <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
          {!workspace || workspace.time_off_requests.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No time-off requests recorded.
            </p>
          ) : (
            workspace.time_off_requests.map((req) => (
              <div
                key={req.id}
                data-testid={`timeoff-row-${req.id}`}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-[var(--text-primary)]">
                    {req.employee_name ?? 'Team Member'}
                  </span>
                  <Badge variant="outline" mono size="sm">
                    {req.start_date} → {req.end_date}
                  </Badge>
                  <Badge variant="accent" size="sm">
                    {req.time_off_type}
                  </Badge>
                  <Badge
                    variant={
                      req.status === 'APPROVED'
                        ? 'pass'
                        : req.status === 'DENIED'
                          ? 'urgent'
                          : 'monitor'
                    }
                    size="sm"
                  >
                    {req.status}
                  </Badge>
                  {req.reason && (
                    <span className="text-[var(--text-secondary)]">
                      {req.reason}
                    </span>
                  )}
                </div>

                {req.status === 'PENDING' && (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="pass"
                      size="compact"
                      loading={busy}
                      onClick={() => void handleReviewTimeOff(req.id, 'APPROVED')}
                      leftIcon={
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      }
                      data-testid={`timeoff-approve-${req.id}`}
                    >
                      Approve
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      size="compact"
                      loading={busy}
                      onClick={() => void handleReviewTimeOff(req.id, 'DENIED')}
                      leftIcon={
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      }
                      data-testid={`timeoff-deny-${req.id}`}
                    >
                      Deny
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
