'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  Edit3,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { Badge, Button, Card, Input, ModalSheet, Select } from '@/components/ui';
import {
  ApiError,
  payrollApi,
  type TimecardGridDayCell,
  type TimecardGridEmployeeRow,
  type TimecardGridPunch,
  type WeeklyTimecardGridResponse,
} from '@/lib/api-client';
import { formatEnumDisplayLabel, ROLE_DISPLAY_LABELS } from '@/lib/display-labels';
import { formatMinutesAsHoursBigInt } from '@/lib/payroll-format';
import { TimecardScannerModal } from './TimecardScannerModal';

function shiftIsoYmd(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function toDatetimeLocalInput(iso: string | null | undefined, fallbackYmd?: string): string {
  if (!iso) {
    return fallbackYmd ? `${fallbackYmd}T17:00` : '';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface TimecardGridTabProps {
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
  autoOpenScanner?: boolean;
  onScannerAutoOpened?: () => void;
  canUseScanner?: boolean;
}

export function TimecardGridTab({
  onError,
  onNotice,
  autoOpenScanner = false,
  onScannerAutoOpened,
  canUseScanner = true,
}: TimecardGridTabProps) {
  const [selectedWeek, setSelectedWeek] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [grid, setGrid] = useState<WeeklyTimecardGridResponse | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Modal state for editing an existing punch or creating a missed Mon-Fri punch
  const [editingCell, setEditingCell] = useState<{
    employee: TimecardGridEmployeeRow;
    cell: TimecardGridDayCell;
  } | null>(null);
  const [selectedPunchId, setSelectedPunchId] = useState<string>('__NEW__');
  const [entryKind, setEntryKind] = useState<
    'SHIFT_CLOCK' | 'REST_BREAK' | 'MEAL_BREAK' | 'NON_PRODUCTIVE_BREAK'
  >('SHIFT_CLOCK');
  const [startedLocal, setStartedLocal] = useState('');
  const [endedLocal, setEndedLocal] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadGrid = useCallback(
    async (weekParam?: string) => {
      setLoading(true);
      try {
        const res = await payrollApi.getTimecardGrid(weekParam || selectedWeek || undefined);
        setGrid(res);
        if (!selectedWeek && res.period_start) {
          setSelectedWeek(res.period_start);
        }
      } catch (err) {
        onError(
          err instanceof ApiError ? err.message : 'Unable to load Mon–Fri weekly timecard grid.',
        );
      } finally {
        setLoading(false);
      }
    },
    [onError, selectedWeek],
  );

  useEffect(() => {
    void loadGrid(selectedWeek || undefined);
  }, [loadGrid, selectedWeek]);

  useEffect(() => {
    if (!autoOpenScanner || !canUseScanner) return;
    setScannerOpen(true);
    onScannerAutoOpened?.();
  }, [autoOpenScanner, canUseScanner, onScannerAutoOpened]);

  function openCellModal(employee: TimecardGridEmployeeRow, cell: TimecardGridDayCell) {
    setEditingCell({ employee, cell });
    setModalError(null);
    const openOrFirst: TimecardGridPunch | undefined =
      cell.punches.find((p) => !p.ended_at) ?? cell.punches[0];
    if (openOrFirst) {
      setSelectedPunchId(openOrFirst.id);
      setStartedLocal(toDatetimeLocalInput(openOrFirst.started_at, cell.date));
      setEndedLocal(
        openOrFirst.ended_at
          ? toDatetimeLocalInput(openOrFirst.ended_at, cell.date)
          : `${cell.date}T17:00`,
      );
      setOverrideReason(openOrFirst.override_reason ?? '');
    } else {
      setSelectedPunchId('__NEW__');
      setEntryKind('SHIFT_CLOCK');
      setStartedLocal(`${cell.date}T08:00`);
      setEndedLocal(`${cell.date}T17:00`);
      setOverrideReason('Bookkeeper Mon–Fri missed punch entry');
    }
  }

  function selectExistingPunch(punchId: string, cell: TimecardGridDayCell) {
    setSelectedPunchId(punchId);
    setModalError(null);
    if (punchId === '__NEW__') {
      setEntryKind('SHIFT_CLOCK');
      setStartedLocal(`${cell.date}T08:00`);
      setEndedLocal(`${cell.date}T17:00`);
      setOverrideReason('Bookkeeper Mon–Fri missed punch entry');
      return;
    }
    const found = cell.punches.find((p) => p.id === punchId);
    if (found) {
      setStartedLocal(toDatetimeLocalInput(found.started_at, cell.date));
      setEndedLocal(
        found.ended_at
          ? toDatetimeLocalInput(found.ended_at, cell.date)
          : `${cell.date}T17:00`,
      );
      setOverrideReason(found.override_reason ?? '');
    }
  }

  async function handleSavePunch(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCell) return;
    if (!startedLocal || !endedLocal) {
      setModalError('Both start and end times are required.');
      return;
    }
    const startIso = new Date(startedLocal).toISOString();
    const endIso = new Date(endedLocal).toISOString();
    if (Date.parse(endIso) < Date.parse(startIso)) {
      setModalError('Clock-out time must be on or after clock-in time.');
      return;
    }
    if (!overrideReason.trim() || overrideReason.trim().length < 2) {
      setModalError('An audit override reason is required.');
      return;
    }

    setSaving(true);
    setModalError(null);
    try {
      if (selectedPunchId === '__NEW__') {
        await payrollApi.createTimeEntry({
          user_id: editingCell.employee.user_id,
          entry_kind: entryKind,
          started_at: startIso,
          ended_at: endIso,
          override_reason: overrideReason.trim(),
        });
        onNotice(`Added missed punch for ${editingCell.employee.employee_name} on ${editingCell.cell.date}.`);
      } else {
        await payrollApi.patchTimeEntry(selectedPunchId, {
          started_at: startIso,
          ended_at: endIso,
          override_reason: overrideReason.trim(),
        });
        onNotice(`Updated timecard punch for ${editingCell.employee.employee_name} on ${editingCell.cell.date}.`);
      }
      setEditingCell(null);
      await loadGrid(selectedWeek || grid?.period_start);
    } catch (err) {
      setModalError(
        err instanceof ApiError
          ? err.message
          : 'Unable to save punch correction (check if period is locked).',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section data-testid="z71-timecard-grid-section" className="flex flex-col gap-3 min-w-0">
      {/* Week Controls & Payday Summary */}
      <Card density="compact" padding="md" className="flex flex-col gap-3 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <CalendarDays className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <h2 className="text-sm sm:text-base font-extrabold text-[var(--text-primary)]">
              Mon–Fri Weekly Timecard Grid
            </h2>
            {grid && (
              <>
                <Badge variant="accent" size="sm" data-testid="timecard-grid-range-badge">
                  {grid.period_start} → {grid.period_end}
                </Badge>
                <Badge variant="pass" size="sm" data-testid="timecard-grid-payday-badge">
                  Payday: Following Fri ({grid.payday_date})
                </Badge>
                <Badge variant="outline" size="sm">
                  Prep Cutoff: Mon {grid.prep_cutoff_date}
                </Badge>
                {grid.open_punch_total > 0 && (
                  <Badge variant="urgent" solid size="sm">
                    {grid.open_punch_total} Open Punch(es)
                  </Badge>
                )}
                {grid.weekend_punch_count > 0 && (
                  <Badge variant="monitor" size="sm">
                    {grid.weekend_punch_count} Weekend Punch(es)
                  </Badge>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[165px]">
              <Input
                type="date"
                label="Week Anchor Date"
                value={selectedWeek || grid?.period_start || ''}
                onChange={(e) => setSelectedWeek(e.target.value)}
                data-testid="timecard-grid-week-input"
              />
            </div>
            {grid && (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => setSelectedWeek(shiftIsoYmd(grid.period_start, -7))}
                  data-testid="timecard-grid-prev-week-btn"
                >
                  ← Prev Mon–Fri
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => setSelectedWeek(shiftIsoYmd(grid.period_start, 7))}
                  data-testid="timecard-grid-next-week-btn"
                >
                  Next Mon–Fri →
                </Button>
              </>
            )}
            {canUseScanner && (
              <Button
                type="button"
                variant="primary"
                size="compact"
                className="min-h-[44px] sm:min-h-[34px]"
                onClick={() => setScannerOpen(true)}
                leftIcon={<Camera className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="z76-open-timecard-scanner-btn"
              >
                Scan Paper Time Card
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="compact"
              loading={loading}
              onClick={() => void loadGrid(selectedWeek || grid?.period_start)}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="timecard-grid-refresh-btn"
            >
              Refresh
            </Button>
          </div>
        </div>

        <p className="text-xs text-[var(--text-secondary)]">
          Click any Mon–Fri cell to fix a missed clock-out, add an overlooked punch, or verify approved Sick &amp; Vacation hours flowing into Friday&apos;s payroll.
        </p>
      </Card>

      {/* Mon–Fri Matrix Table */}
      <Card density="compact" padding="none" className="overflow-hidden min-w-0 w-full max-w-full">
        <div className="relative w-full max-w-full min-w-0 overflow-x-auto">
          <table
            data-testid="z71-timecard-grid-table"
            className="w-full text-left border-collapse text-xs tabular-nums"
          >
            <thead>
              <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2.5 px-3">Employee</th>
                {(grid?.days ?? []).map((d) => (
                  <th key={d.date} className="py-2.5 px-2.5 min-w-[125px]">
                    <div className="font-bold text-[var(--text-primary)]">{d.day_label}</div>
                    <div className="text-xs text-[var(--text-muted)]">{d.date}</div>
                  </th>
                ))}
                <th className="py-2.5 px-3 text-right">Week Totals</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {!grid || grid.employees.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 px-3 text-center text-[var(--text-muted)]">
                    No active shop employees found for this Mon–Fri week.
                  </td>
                </tr>
              ) : (
                grid.employees.map((emp) => (
                  <tr key={emp.user_id} data-testid={`timecard-row-${emp.user_id}`}>
                    <td className="py-2.5 px-3 align-top">
                      <div className="font-bold text-[var(--text-primary)]">
                        {emp.employee_name}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, emp.role_code)}
                      </div>
                      {emp.open_punch_count > 0 && (
                        <Badge variant="urgent" solid size="sm">
                          {emp.open_punch_count} Open Punch
                        </Badge>
                      )}
                    </td>

                    {emp.days.map((cell) => (
                      <td key={cell.date} className="py-2 px-2 align-top">
                        <button
                          type="button"
                          onClick={() => openCellModal(emp, cell)}
                          data-testid={`timecard-cell-${emp.user_id}-${cell.date}`}
                          className={[
                            'w-full text-left rounded-lg border p-2 cursor-pointer transition-colors flex flex-col gap-0.5 min-h-[64px]',
                            cell.has_open_punch
                              ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                              : cell.clocked_minutes > 0 || cell.sick_minutes > 0 || cell.vacation_minutes > 0
                                ? 'border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent-primary)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface)] text-[var(--text-muted)]',
                          ].join(' ')}
                        >
                          <div className="flex items-center justify-between gap-1 font-bold">
                            <span>{formatMinutesAsHoursBigInt(cell.clocked_minutes)}h</span>
                            {cell.has_open_punch ? (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            ) : cell.punches.length > 0 ? (
                              <Edit3 className="h-3 w-3 opacity-60 shrink-0" aria-hidden="true" />
                            ) : (
                              <Plus className="h-3 w-3 opacity-60 shrink-0" aria-hidden="true" />
                            )}
                          </div>
                          {cell.break_minutes > 0 && (
                            <div className="text-xs text-[var(--text-secondary)]">
                              Brk {cell.break_minutes}m
                            </div>
                          )}
                          {cell.flagged_hours_hundredths > 0 && (
                            <div className="text-xs text-[var(--accent-primary)] font-semibold">
                              Flag {(cell.flagged_hours_hundredths / 100).toFixed(1)}h
                            </div>
                          )}
                          {cell.sick_minutes > 0 && (
                            <div className="text-xs text-[var(--pass-fg)] font-semibold">
                              Sick {formatMinutesAsHoursBigInt(cell.sick_minutes)}h
                            </div>
                          )}
                          {cell.vacation_minutes > 0 && (
                            <div className="text-xs text-[var(--pass-fg)] font-semibold">
                              Vac {formatMinutesAsHoursBigInt(cell.vacation_minutes)}h
                            </div>
                          )}
                        </button>
                      </td>
                    ))}

                    <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                      <div className="font-extrabold text-[var(--text-primary)]">
                        {formatMinutesAsHoursBigInt(emp.total_clocked_minutes)}h clk
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        Brk {emp.total_break_minutes}m
                      </div>
                      {emp.total_flagged_hours_hundredths > 0 && (
                        <div className="text-xs text-[var(--accent-primary)] font-semibold">
                          Flag {(emp.total_flagged_hours_hundredths / 100).toFixed(2)}h
                        </div>
                      )}
                      {(emp.total_sick_minutes > 0 || emp.total_vacation_minutes > 0) && (
                        <div className="text-xs text-[var(--pass-fg)] font-semibold">
                          PTO{' '}
                          {formatMinutesAsHoursBigInt(
                            emp.total_sick_minutes + emp.total_vacation_minutes,
                          )}
                          h
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Inline Punch Editor / Missed Punch Modal */}
      <ModalSheet
        open={Boolean(editingCell)}
        onClose={() => setEditingCell(null)}
        title={
          editingCell
            ? `Timecard Punch · ${editingCell.employee.employee_name} (${editingCell.cell.date})`
            : 'Edit Timecard Punch'
        }
        description="Fix missed clock-outs or insert overlooked Mon–Fri shifts and breaks with an auditable reason."
        size="sm"
        testId="z71-timecard-punch-modal"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setEditingCell(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="z71-timecard-punch-form"
              variant="primary"
              loading={saving}
              leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
              data-testid="timecard-punch-save-btn"
            >
              Save Punch
            </Button>
          </div>
        }
      >
        {editingCell && (
          <form
            id="z71-timecard-punch-form"
            onSubmit={(e) => void handleSavePunch(e)}
            className="flex flex-col gap-3"
          >
            {modalError && (
              <div
                role="alert"
                className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
              >
                {modalError}
              </div>
            )}

            <Select
              label="Select Punch or Add New"
              value={selectedPunchId}
              onChange={(e) => selectExistingPunch(e.target.value, editingCell.cell)}
              data-testid="timecard-punch-selector"
            >
              {editingCell.cell.punches.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.entry_kind} · {new Date(p.started_at).toLocaleTimeString()} →{' '}
                  {p.ended_at ? new Date(p.ended_at).toLocaleTimeString() : 'OPEN'}
                  {p.is_locked_for_payroll ? ' (Locked)' : ''}
                </option>
              ))}
              <option value="__NEW__">+ Add Missed Punch on {editingCell.cell.date}</option>
            </Select>

            {selectedPunchId === '__NEW__' && (
              <Select
                label="Punch Type"
                value={entryKind}
                onChange={(e) =>
                  setEntryKind(
                    e.target.value as
                      | 'SHIFT_CLOCK'
                      | 'REST_BREAK'
                      | 'MEAL_BREAK'
                      | 'NON_PRODUCTIVE_BREAK',
                  )
                }
              >
                <option value="SHIFT_CLOCK">Shift Clock (Worked Time)</option>
                <option value="REST_BREAK">Paid Rest Break</option>
                <option value="MEAL_BREAK">Unpaid Meal Break</option>
                <option value="NON_PRODUCTIVE_BREAK">Shop / Non-Productive Time</option>
              </Select>
            )}

            <Input
              type="datetime-local"
              label="Clock In"
              value={startedLocal}
              onChange={(e) => setStartedLocal(e.target.value)}
              data-testid="timecard-punch-start-input"
              required
            />

            <Input
              type="datetime-local"
              label="Clock Out"
              value={endedLocal}
              onChange={(e) => setEndedLocal(e.target.value)}
              data-testid="timecard-punch-end-input"
              required
            />

            <Input
              type="text"
              label="Bookkeeper Override Reason (Required)"
              placeholder="e.g. Forgot to clock out at 5:00 PM Friday"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              data-testid="timecard-punch-reason-input"
              required
            />

            <div className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)] flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Locked payroll period punches cannot be edited until that period is voided.
              </span>
            </div>
          </form>
        )}
      </ModalSheet>

      <TimecardScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        employees={grid?.employees ?? []}
        defaultWeekStart={selectedWeek || grid?.period_start || ''}
        onCommitted={async (result, employeeName) => {
          setSelectedWeek(result.week_start_date);
          await loadGrid(result.week_start_date);
          onNotice(
            `Saved ${result.committed_days} scanned day(s) (${result.inserted_entries_count} punches) to ${employeeName}'s weekly timecard.`,
          );
        }}
        onNotice={onNotice}
      />
    </section>
  );
}
