'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  RotateCw,
  Save,
  Sparkles,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';
import {
  calculateTimecardWeek,
  deriveDayLabelFromYmd,
  formatMinutesDecimalHours,
  formatMinutesHm,
} from '@openmechanic/finance/timecard-calc';
import type {
  CommitTimecardScanResponse,
  OcrProvider,
  ScannedTimecardDay,
  TimecardOvertimeRule,
  TimecardRoundingMode,
} from '@openmechanic/contracts';
import { Badge, Button, Card, Input, ModalSheet, Select } from '@/components/ui';
import {
  ApiError,
  payrollApi,
  type TimecardGridEmployeeRow,
} from '@/lib/api-client';

function shiftIsoYmd(ymd: string, deltaDays: number): string {
  const parsed = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return ymd;
  parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
  return parsed.toISOString().slice(0, 10);
}

function defaultMondayYmd(): string {
  const now = new Date();
  const utcDay = now.getUTCDay();
  const delta = utcDay === 0 ? -6 : 1 - utcDay;
  const mon = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + delta),
  );
  return mon.toISOString().slice(0, 10);
}

function buildWeekDays(
  weekStartYmd: string,
  includeSaturday: boolean,
  existingDays?: readonly ScannedTimecardDay[],
): ScannedTimecardDay[] {
  const count = includeSaturday ? 6 : 5;
  const out: ScannedTimecardDay[] = [];
  for (let i = 0; i < count; i += 1) {
    const date = shiftIsoYmd(weekStartYmd, i);
    const prev = existingDays?.[i];
    out.push({
      date,
      day_label: deriveDayLabelFromYmd(date),
      am_in: prev?.am_in ?? null,
      lunch_out: prev?.lunch_out ?? null,
      lunch_in: prev?.lunch_in ?? null,
      pm_out: prev?.pm_out ?? null,
      confidence: prev?.confidence ?? 'medium',
      needs_review: prev?.needs_review ?? false,
      review_reason: prev?.review_reason ?? null,
      notes: prev?.notes ?? null,
    });
  }
  return out;
}

function ocrProviderMeta(provider: OcrProvider): {
  label: string;
  variant: 'pass' | 'accent' | 'monitor';
} {
  switch (provider) {
    case 'gemini_vision':
      return { label: 'Gemini Vision', variant: 'pass' };
    case 'apple_vision':
      return { label: 'Apple Vision (Local)', variant: 'accent' };
    case 'tesseract':
      return { label: 'Tesseract (Local)', variant: 'accent' };
    default:
      return { label: 'Manual Entry', variant: 'monitor' };
  }
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
}

export interface TimecardScannerModalProps {
  open: boolean;
  onClose: () => void;
  employees: TimecardGridEmployeeRow[];
  defaultWeekStart: string;
  onCommitted: (
    result: CommitTimecardScanResponse,
    employeeName: string,
  ) => Promise<void> | void;
  onNotice: (msg: string | null) => void;
}

export function TimecardScannerModal({
  open,
  onClose,
  employees,
  defaultWeekStart,
  onCommitted,
  onNotice,
}: TimecardScannerModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoUrlRef = useRef<string | null>(null);

  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoZoom, setPhotoZoom] = useState<number>(1);
  const [photoRotation, setPhotoRotation] = useState<number>(0);

  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
  const [weekStartDate, setWeekStartDate] = useState<string>(
    defaultWeekStart || defaultMondayYmd(),
  );
  const [roundingMode, setRoundingMode] = useState<TimecardRoundingMode>('none');
  const [overtimeRule, setOvertimeRule] =
    useState<TimecardOvertimeRule>('ca_daily_8h');
  const [includeSaturday, setIncludeSaturday] = useState<boolean>(false);
  const [replaceExisting, setReplaceExisting] = useState<boolean>(false);

  const [ocrProvider, setOcrProvider] = useState<OcrProvider>('manual');
  const [ocrWarnings, setOcrWarnings] = useState<string[]>([]);
  const [detectedName, setDetectedName] = useState<string | null>(null);
  const [days, setDays] = useState<ScannedTimecardDay[]>(() =>
    buildWeekDays(defaultWeekStart || defaultMondayYmd(), false),
  );

  const [scanning, setScanning] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'csv' | null>(
    null,
  );
  const [committing, setCommitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictAlreadyExists, setConflictAlreadyExists] = useState(false);

  function replacePhotoObjectUrl(nextUrl: string | null) {
    if (photoUrlRef.current) {
      URL.revokeObjectURL(photoUrlRef.current);
    }
    photoUrlRef.current = nextUrl;
    setPhotoUrl(nextUrl);
  }

  useEffect(() => {
    return () => {
      if (photoUrlRef.current) {
        URL.revokeObjectURL(photoUrlRef.current);
        photoUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const anchor = defaultWeekStart || defaultMondayYmd();
    setWeekStartDate(anchor);
    setSelectedEmployeeId((prev) =>
      prev && employees.some((e) => e.user_id === prev)
        ? prev
        : (employees[0]?.user_id ?? ''),
    );
    setIncludeSaturday(false);
    setDays(buildWeekDays(anchor, false));
    setOcrProvider('manual');
    setOcrWarnings([]);
    setDetectedName(null);
    setErrorMsg(null);
    setConflictAlreadyExists(false);
    setPhotoZoom(1);
    setPhotoRotation(0);
    replacePhotoObjectUrl(null);
  }, [open, defaultWeekStart, employees]);

  const calc = useMemo(
    () => calculateTimecardWeek(days, roundingMode, overtimeRule),
    [days, roundingMode, overtimeRule],
  );

  const selectedEmployeeName = useMemo(() => {
    const found = employees.find((e) => e.user_id === selectedEmployeeId);
    return found?.employee_name ?? detectedName ?? 'Employee';
  }, [employees, selectedEmployeeId, detectedName]);

  function handleWeekStartChange(nextMonday: string) {
    setWeekStartDate(nextMonday);
    if (/^\d{4}-\d{2}-\d{2}$/.test(nextMonday)) {
      setDays((prev) => buildWeekDays(nextMonday, includeSaturday, prev));
    }
  }

  function handleToggleSaturday(checked: boolean) {
    setIncludeSaturday(checked);
    setDays((prev) => buildWeekDays(weekStartDate, checked, prev));
  }

  function handleStartBlankSheet() {
    setErrorMsg(null);
    setConflictAlreadyExists(false);
    setOcrProvider('manual');
    setOcrWarnings([]);
    setDetectedName(null);
    setDays(buildWeekDays(weekStartDate, includeSaturday));
  }

  function updateDayField(
    index: number,
    field: 'am_in' | 'lunch_out' | 'lunch_in' | 'pm_out' | 'notes',
    rawValue: string,
  ) {
    setConflictAlreadyExists(false);
    setDays((prev) =>
      prev.map((d, i) => {
        if (i !== index) return d;
        const normalized = rawValue.trim() ? rawValue.trim() : null;
        return {
          ...d,
          [field]: normalized,
          needs_review: field === 'notes' ? d.needs_review : false,
          review_reason: field === 'notes' ? d.review_reason : null,
        };
      }),
    );
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setConflictAlreadyExists(false);
    setScanning(true);
    setPhotoZoom(1);
    setPhotoRotation(0);
    replacePhotoObjectUrl(URL.createObjectURL(file));

    try {
      const formData = new FormData();
      formData.append('file', file);
      if (/^\d{4}-\d{2}-\d{2}$/.test(weekStartDate)) {
        formData.append('week_start_date', weekStartDate);
      }
      formData.append('rounding_mode', roundingMode);
      formData.append('overtime_rule', overtimeRule);

      const res = await payrollApi.scanTimecard(formData);
      setOcrProvider(res.ocr_provider);
      setOcrWarnings(res.ocr_warnings);
      setDetectedName(res.employee_name_detected);
      setWeekStartDate(res.week_start_date);
      const hasSat = res.days.length >= 6;
      setIncludeSaturday(hasSat);
      setDays(res.days);
      if (
        res.matched_user_id &&
        employees.some((emp) => emp.user_id === res.matched_user_id)
      ) {
        setSelectedEmployeeId(res.matched_user_id);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to read that timecard photo. Try PNG, JPEG, or WebP, or fill the digital sheet manually.',
      );
    } finally {
      setScanning(false);
    }
  }

  async function handleExport(format: 'xlsx' | 'csv') {
    if (calc.hasValidationErrors) {
      setErrorMsg('Fix highlighted punch errors before exporting.');
      return;
    }
    setErrorMsg(null);
    setExportingFormat(format);
    try {
      const { blob, filename } = await payrollApi.exportScannedTimecard({
        format,
        employee_name: selectedEmployeeName,
        week_start_date: weekStartDate,
        rounding_mode: roundingMode,
        overtime_rule: overtimeRule,
        days: days.map((d) => ({
          date: d.date,
          am_in: d.am_in,
          lunch_out: d.lunch_out,
          lunch_in: d.lunch_in,
          pm_out: d.pm_out,
          notes: d.notes ?? null,
        })),
      });
      triggerBlobDownload(blob, filename);
      onNotice(
        `Downloaded ${format.toUpperCase()} timecard (${calc.formattedTotalHm} / ${calc.formattedTotalDecimal}h) for ${selectedEmployeeName}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : `Failed to export ${format.toUpperCase()}.`,
      );
    } finally {
      setExportingFormat(null);
    }
  }

  async function handleCommit() {
    if (!selectedEmployeeId) {
      setErrorMsg('Select an employee before saving to the Timecard Grid.');
      return;
    }
    if (calc.hasValidationErrors || calc.totalNetMinutes <= 0) {
      setErrorMsg('Enter at least one valid worked day before saving.');
      return;
    }
    setErrorMsg(null);
    setConflictAlreadyExists(false);
    setCommitting(true);
    try {
      const result = await payrollApi.commitScannedTimecard({
        user_id: selectedEmployeeId,
        week_start_date: weekStartDate,
        rounding_mode: roundingMode,
        overtime_rule: overtimeRule,
        override_reason: 'Paper time card scan entry',
        replace_existing: replaceExisting,
        days: days.map((d) => ({
          date: d.date,
          am_in: d.am_in,
          lunch_out: d.lunch_out,
          lunch_in: d.lunch_in,
          pm_out: d.pm_out,
          notes: d.notes ?? null,
        })),
      });
      await onCommitted(result, selectedEmployeeName);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TIMECARD_DAY_ALREADY_EXISTS') {
        setConflictAlreadyExists(true);
      }
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to save scanned timecard entries.',
      );
    } finally {
      setCommitting(false);
    }
  }

  const providerBadge = ocrProviderMeta(ocrProvider);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Scan Paper Time Card & Digital Workbench"
      description="Snap or upload a punched time card, review or edit timestamps side-by-side, export Excel (.xlsx) or CSV, and save directly into the weekly Timecard Grid."
      size="full"
      testId="z76-timecard-scanner-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              className="min-h-[44px]"
              disabled={calc.hasValidationErrors || committing || scanning}
              loading={exportingFormat === 'xlsx'}
              onClick={() => void handleExport('xlsx')}
              leftIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              data-testid="z76-export-xlsx-btn"
            >
              Export Excel (.xlsx)
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              className="min-h-[44px]"
              disabled={calc.hasValidationErrors || committing || scanning}
              loading={exportingFormat === 'csv'}
              onClick={() => void handleExport('csv')}
              leftIcon={<FileText className="h-4 w-4" aria-hidden="true" />}
              data-testid="z76-export-csv-btn"
            >
              Export CSV (.csv)
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              className="min-h-[44px]"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              size="compact"
              className="min-h-[44px]"
              disabled={
                !selectedEmployeeId ||
                calc.hasValidationErrors ||
                calc.totalNetMinutes === 0 ||
                scanning
              }
              loading={committing}
              onClick={() => void handleCommit()}
              leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
              data-testid="z76-commit-timecard-btn"
            >
              Save to Timecard Grid
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 min-w-0">
        {/* Top Upload, Blank Sheet & OCR Provider Strip */}
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/heic,.png,.jpg,.jpeg,.webp,.heic"
              capture="environment"
              aria-label="Upload paper time card photo"
              onChange={(e) => void handleFileSelected(e)}
              className="sr-only"
              data-testid="z76-timecard-file-input"
            />
            <Button
              type="button"
              variant="primary"
              size="compact"
              className="min-h-[44px]"
              loading={scanning}
              onClick={() => fileInputRef.current?.click()}
              leftIcon={<Camera className="h-4 w-4" aria-hidden="true" />}
              data-testid="z76-upload-photo-btn"
            >
              Upload / Snap Photo
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              className="min-h-[44px]"
              disabled={scanning}
              onClick={handleStartBlankSheet}
              leftIcon={<Sparkles className="h-4 w-4" aria-hidden="true" />}
              data-testid="z76-start-blank-sheet-btn"
            >
              Start Blank Sheet
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {detectedName && (
              <Badge variant="outline" size="sm">
                Card Name: {detectedName}
              </Badge>
            )}
            <Badge
              variant={providerBadge.variant}
              size="sm"
              data-testid="z76-ocr-provider-badge"
            >
              {providerBadge.label}
            </Badge>
          </div>
        </div>

        {/* OCR Warnings Banner */}
        {ocrWarnings.length > 0 && (
          <div
            role="status"
            data-testid="z76-ocr-warnings"
            className="rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs flex flex-col gap-1"
          >
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Review Extracted Punches</span>
            </div>
            <ul className="list-disc pl-5 space-y-0.5">
              {ocrWarnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
            {ocrProvider !== 'gemini_vision' && (
              <div className="text-xs opacity-90 pt-0.5">
                Tip: Compare faint dot-matrix stamps against the photo preview—totals update live as you edit.
              </div>
            )}
          </div>
        )}

        {/* Error Banner */}
        {errorMsg && (
          <div
            role="alert"
            data-testid="z76-error-banner"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold flex flex-wrap items-center justify-between gap-2"
          >
            <span>{errorMsg}</span>
            {conflictAlreadyExists && !replaceExisting && (
              <Button
                type="button"
                size="compact"
                variant="secondary"
                className="min-h-[44px]"
                onClick={() => {
                  setReplaceExisting(true);
                  setConflictAlreadyExists(false);
                  setErrorMsg(null);
                }}
                data-testid="z76-enable-replace-btn"
              >
                Enable Replace Existing Unlocked Punches
              </Button>
            )}
          </div>
        )}

        {/* Settings Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 items-end">
          <Select
            label="Employee"
            value={selectedEmployeeId}
            onChange={(e) => setSelectedEmployeeId(e.target.value)}
            className="min-h-[44px]"
            data-testid="z76-employee-select"
          >
            {employees.length === 0 ? (
              <option value="">No active employees</option>
            ) : (
              employees.map((emp) => (
                <option key={emp.user_id} value={emp.user_id}>
                  {emp.employee_name}
                </option>
              ))
            )}
          </Select>

          <Input
            type="date"
            label="Week Start (Monday)"
            value={weekStartDate}
            onChange={(e) => handleWeekStartChange(e.target.value)}
            className="min-h-[44px]"
            data-testid="z76-week-start-input"
          />

          <Select
            label="Punch Rounding"
            value={roundingMode}
            onChange={(e) => setRoundingMode(e.target.value as TimecardRoundingMode)}
            className="min-h-[44px]"
            data-testid="z76-rounding-select"
          >
            <option value="none">Exact (None)</option>
            <option value="5m">Nearest 5m</option>
            <option value="6m">Nearest 6m (0.1h)</option>
            <option value="15m">Nearest 15m</option>
          </Select>

          <Select
            label="Overtime Rule"
            value={overtimeRule}
            onChange={(e) => setOvertimeRule(e.target.value as TimecardOvertimeRule)}
            className="min-h-[44px]"
            data-testid="z76-ot-rule-select"
          >
            <option value="ca_daily_8h">CA Daily 8h + &gt;12h DT</option>
            <option value="standard_weekly_40h">Weekly &gt;40h</option>
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="min-h-[44px] inline-flex items-center gap-2 font-semibold text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={includeSaturday}
              onChange={(e) => handleToggleSaturday(e.target.checked)}
              data-testid="z76-include-saturday-checkbox"
              className="h-5 w-5 accent-[var(--accent-primary)]"
            />
            <span>Include Saturday</span>
          </label>

          <label className="min-h-[44px] inline-flex items-center gap-2 font-semibold text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={replaceExisting}
              onChange={(e) => setReplaceExisting(e.target.checked)}
              data-testid="z76-replace-existing-checkbox"
              className="h-5 w-5 accent-[var(--accent-primary)]"
            />
            <span>Replace existing unlocked punches</span>
          </label>
        </div>

        {/* Live Calculation KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 tabular-nums">
          <Card density="compact" padding="sm" className="border-2 border-[var(--accent-primary)]">
            <div className="text-xs font-semibold text-[var(--text-muted)]">
              Net Worked
            </div>
            <div
              data-testid="z76-total-hm"
              className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]"
            >
              {calc.formattedTotalHm}
            </div>
            <div className="text-xs font-bold text-[var(--accent-primary)]">
              <span data-testid="z76-total-decimal">{calc.formattedTotalDecimal}</span> hrs
            </div>
          </Card>

          <Card density="compact" padding="sm">
            <div className="text-xs font-semibold text-[var(--text-muted)]">
              Regular (1.0x)
            </div>
            <div className="text-base font-extrabold text-[var(--text-primary)]">
              {calc.formattedTotalRegularDecimal}h
            </div>
            <div className="text-xs text-[var(--text-secondary)]">
              {formatMinutesHm(calc.totalRegularMinutes)}
            </div>
          </Card>

          <Card density="compact" padding="sm">
            <div className="text-xs font-semibold text-[var(--text-muted)]">
              Overtime (1.5x)
            </div>
            <div className="text-base font-extrabold text-[var(--monitor-fg)]">
              {calc.formattedTotalOvertimeDecimal}h
            </div>
            <div className="text-xs text-[var(--text-secondary)]">
              {formatMinutesHm(calc.totalOvertimeMinutes)}
            </div>
          </Card>

          <Card density="compact" padding="sm">
            <div className="text-xs font-semibold text-[var(--text-muted)]">
              Double Time (2.0x)
            </div>
            <div className="text-base font-extrabold text-[var(--urgent-fg)]">
              {calc.formattedTotalDoubleTimeDecimal}h
            </div>
            <div className="text-xs text-[var(--text-secondary)]">
              {formatMinutesHm(calc.totalDoubleTimeMinutes)}
            </div>
          </Card>

          <Card density="compact" padding="sm" className="col-span-2 sm:col-span-1">
            <div className="text-xs font-semibold text-[var(--text-muted)]">
              Meal Breaks
            </div>
            <div className="text-base font-extrabold text-[var(--text-primary)]">
              {calc.totalLunchMinutes}m
            </div>
            {calc.mealWarningCount > 0 ? (
              <Badge
                variant="monitor"
                size="sm"
                data-testid="z76-meal-warning-badge"
              >
                {calc.mealWarningCount} Meal Warning
              </Badge>
            ) : (
              <div className="text-xs text-[var(--pass-fg)] font-semibold">
                Meal breaks OK
              </div>
            )}
          </Card>
        </div>

        {/* Side-by-Side Photo Previewer & Digital Editable Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
          {/* Left Pane: Photo Previewer */}
          <Card
            density="compact"
            padding="sm"
            className="lg:col-span-3 flex flex-col gap-2 min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-bold text-[var(--text-primary)]">
                Time Card Photo
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  className="min-h-[44px]"
                  disabled={!photoUrl}
                  onClick={() => setPhotoZoom((z) => Math.max(0.75, z - 0.25))}
                  leftIcon={<ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Zoom Out
                </Button>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  className="min-h-[44px]"
                  disabled={!photoUrl}
                  onClick={() => setPhotoZoom((z) => Math.min(2.5, z + 0.25))}
                  leftIcon={<ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Zoom In
                </Button>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  className="min-h-[44px]"
                  disabled={!photoUrl}
                  onClick={() => {
                    setPhotoZoom(1);
                    setPhotoRotation(0);
                  }}
                  leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Reset
                </Button>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  className="min-h-[44px]"
                  disabled={!photoUrl}
                  onClick={() => setPhotoRotation((r) => (r + 90) % 360)}
                  leftIcon={<RotateCw className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Rotate 90°
                </Button>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] min-h-[200px] max-h-[380px] overflow-auto flex items-center justify-center p-2">
              {photoUrl ? (
                <img
                  src={photoUrl}
                  alt="Scanned paper timecard preview"
                  data-testid="z76-photo-preview-img"
                  style={{
                    transform: `scale(${photoZoom}) rotate(${photoRotation}deg)`,
                    transformOrigin: 'center center',
                  }}
                  className="max-w-full h-auto rounded transition-transform duration-150"
                />
              ) : (
                <div className="text-center text-xs text-[var(--text-muted)] p-6">
                  Upload or snap a paper time card photo above to verify every stamp side-by-side.
                </div>
              )}
            </div>
          </Card>

          {/* Right Pane: Editable Digital Sheet */}
          <div className="lg:col-span-9 flex flex-col gap-2.5 min-w-0">
            {/* Desktop Table (>= 768px) */}
            <Card
              density="compact"
              padding="none"
              className="hidden md:block overflow-hidden min-w-0"
            >
              <div className="overflow-x-auto">
                <table
                  data-testid="z76-digital-grid-table"
                  className="w-full text-left border-collapse text-xs tabular-nums"
                >
                  <thead>
                    <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                      <th className="py-2 px-1">Day</th>
                      <th className="py-2 px-0.5">AM In</th>
                      <th className="py-2 px-0.5">Lunch Out</th>
                      <th className="py-2 px-0.5">Lunch In</th>
                      <th className="py-2 px-0.5">PM Out</th>
                      <th className="py-2 px-1 text-right">Lunch</th>
                      <th className="py-2 px-1 text-right">Net</th>
                      <th className="py-2 px-1 text-right">Reg / OT</th>
                      <th className="py-2 px-1">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    {days.map((row, idx) => {
                      const dayCalc = calc.days[idx]!;
                      return (
                        <tr
                          key={row.date}
                          data-testid={`z76-desktop-row-${idx}`}
                          className={
                            row.needs_review
                              ? 'bg-[var(--monitor-bg)]/40'
                              : 'hover:bg-[var(--bg-surface)]'
                          }
                        >
                          <td className="py-1.5 px-1 align-top whitespace-nowrap">
                            <div className="font-bold text-[var(--text-primary)]">
                              {dayCalc.dayLabel}
                            </div>
                            <div className="text-xs text-[var(--text-muted)]">
                              {row.date.slice(5)}
                            </div>
                          </td>
                          <td className="py-1.5 px-0.5 align-top">
                            <input
                              type="time"
                              aria-label={`${dayCalc.dayLabel} AM In`}
                              value={row.am_in ?? ''}
                              onChange={(e) =>
                                updateDayField(idx, 'am_in', e.target.value)
                              }
                              data-testid={`z76-day-${idx}-am-in`}
                              className="min-h-[36px] w-[94px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-xs text-[var(--text-primary)]"
                            />
                          </td>
                          <td className="py-1.5 px-0.5 align-top">
                            <input
                              type="time"
                              aria-label={`${dayCalc.dayLabel} Lunch Out`}
                              value={row.lunch_out ?? ''}
                              onChange={(e) =>
                                updateDayField(idx, 'lunch_out', e.target.value)
                              }
                              data-testid={`z76-day-${idx}-lunch-out`}
                              className="min-h-[36px] w-[94px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-xs text-[var(--text-primary)]"
                            />
                          </td>
                          <td className="py-1.5 px-0.5 align-top">
                            <input
                              type="time"
                              aria-label={`${dayCalc.dayLabel} Lunch In`}
                              value={row.lunch_in ?? ''}
                              onChange={(e) =>
                                updateDayField(idx, 'lunch_in', e.target.value)
                              }
                              data-testid={`z76-day-${idx}-lunch-in`}
                              className="min-h-[36px] w-[94px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-xs text-[var(--text-primary)]"
                            />
                          </td>
                          <td className="py-1.5 px-0.5 align-top">
                            <input
                              type="time"
                              aria-label={`${dayCalc.dayLabel} PM Out`}
                              value={row.pm_out ?? ''}
                              onChange={(e) =>
                                updateDayField(idx, 'pm_out', e.target.value)
                              }
                              data-testid={`z76-day-${idx}-pm-out`}
                              className="min-h-[36px] w-[94px] rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1 text-xs text-[var(--text-primary)]"
                            />
                          </td>
                          <td className="py-1.5 px-1 text-right align-top whitespace-nowrap text-[var(--text-secondary)]">
                            {dayCalc.lunchMinutes}m
                          </td>
                          <td className="py-1.5 px-1 text-right align-top whitespace-nowrap">
                            <div className="font-bold text-[var(--text-primary)]">
                              {dayCalc.formattedNetHm}
                            </div>
                            <div className="text-xs text-[var(--text-muted)]">
                              {dayCalc.formattedNetDecimal}h
                            </div>
                          </td>
                          <td className="py-1.5 px-1 text-right align-top whitespace-nowrap">
                            <div>{formatMinutesDecimalHours(dayCalc.regularMinutes)}h</div>
                            {(dayCalc.overtimeMinutes > 0 ||
                              dayCalc.doubleTimeMinutes > 0) && (
                              <div className="text-xs font-semibold text-[var(--monitor-fg)]">
                                OT {formatMinutesDecimalHours(dayCalc.overtimeMinutes)}h
                                {dayCalc.doubleTimeMinutes > 0
                                  ? ` · DT ${formatMinutesDecimalHours(dayCalc.doubleTimeMinutes)}h`
                                  : ''}
                              </div>
                            )}
                          </td>
                          <td className="py-1.5 px-1 align-top whitespace-nowrap">
                            <div className="flex flex-col gap-1">
                              {dayCalc.validationError ? (
                                <Badge variant="urgent" size="sm">
                                  {dayCalc.validationError}
                                </Badge>
                              ) : dayCalc.mealBreakWarning ? (
                                <Badge variant="monitor" size="sm">
                                  Meal &lt;30m
                                </Badge>
                              ) : row.needs_review ? (
                                <Badge variant="monitor" size="sm">
                                  Needs Review
                                </Badge>
                              ) : dayCalc.hasWorkedShift ? (
                                <Badge variant="pass" size="sm">
                                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                  <span>Ready</span>
                                </Badge>
                              ) : (
                                <Badge variant="outline" size="sm">
                                  Off
                                </Badge>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

            {/* Mobile Stacked Day Cards (< 768px) */}
            <div className="flex flex-col gap-2.5 md:hidden">
              {days.map((row, idx) => {
                const dayCalc = calc.days[idx]!;
                return (
                  <Card
                    key={row.date}
                    density="compact"
                    padding="md"
                    data-testid={`z76-mobile-day-card-${idx}`}
                    className={[
                      'flex flex-col gap-2.5 text-xs tabular-nums',
                      row.needs_review ? 'border-2 border-[var(--monitor-solid)]' : '',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-[var(--text-primary)]">
                          {dayCalc.dayLabel}
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                          {row.date}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {dayCalc.mealBreakWarning && (
                          <Badge variant="monitor" size="sm">
                            Meal Break
                          </Badge>
                        )}
                        {row.needs_review && (
                          <Badge variant="monitor" size="sm">
                            Needs Review
                          </Badge>
                        )}
                        <Badge variant="accent" size="sm">
                          {dayCalc.formattedNetHm} ({dayCalc.formattedNetDecimal}h)
                        </Badge>
                      </div>
                    </div>

                    {dayCalc.validationError && (
                      <div className="rounded border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-2 py-1 text-xs font-semibold">
                        {dayCalc.validationError}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          AM In
                        </span>
                        <input
                          type="time"
                          value={row.am_in ?? ''}
                          onChange={(e) =>
                            updateDayField(idx, 'am_in', e.target.value)
                          }
                          data-testid={`z76-mobile-day-${idx}-am-in`}
                          className="min-h-[44px] w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-base text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          Lunch Out
                        </span>
                        <input
                          type="time"
                          value={row.lunch_out ?? ''}
                          onChange={(e) =>
                            updateDayField(idx, 'lunch_out', e.target.value)
                          }
                          data-testid={`z76-mobile-day-${idx}-lunch-out`}
                          className="min-h-[44px] w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-base text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          Lunch In
                        </span>
                        <input
                          type="time"
                          value={row.lunch_in ?? ''}
                          onChange={(e) =>
                            updateDayField(idx, 'lunch_in', e.target.value)
                          }
                          data-testid={`z76-mobile-day-${idx}-lunch-in`}
                          className="min-h-[44px] w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-base text-[var(--text-primary)]"
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                          PM Out
                        </span>
                        <input
                          type="time"
                          value={row.pm_out ?? ''}
                          onChange={(e) =>
                            updateDayField(idx, 'pm_out', e.target.value)
                          }
                          data-testid={`z76-mobile-day-${idx}-pm-out`}
                          className="min-h-[44px] w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-base text-[var(--text-primary)]"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)] pt-1 border-t border-[var(--border-subtle)]">
                      <span>Lunch: {dayCalc.lunchMinutes}m</span>
                      <span>
                        Reg {formatMinutesDecimalHours(dayCalc.regularMinutes)}h · OT{' '}
                        {formatMinutesDecimalHours(dayCalc.overtimeMinutes)}h
                      </span>
                    </div>
                  </Card>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </ModalSheet>
  );
}
