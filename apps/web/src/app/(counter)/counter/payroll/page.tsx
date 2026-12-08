'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Banknote,
  CalendarDays,
  CalendarPlus,
  Camera,
  CheckCircle2,
  ClipboardList,
  FileDown,
  Gift,
  Lock,
  Play,
  Printer,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  Wallet,
} from 'lucide-react';
import { Badge, Button, Card, Input, ModalSheet } from '@/components/ui';
import { BackOfficeNavStrip } from '@/components/counter/BackOfficeNavStrip';
import { useCounterShell } from '@/components/counter/CounterShell';
import { ROLE_DISPLAY_LABELS, formatEnumDisplayLabel } from '@/lib/display-labels';
import { PayrollSettingsModal } from '@/components/counter/payroll/PayrollSettingsModal';
import { PayPlanEditorModal } from '@/components/counter/payroll/PayPlanEditorModal';
import { PrintablePayStubModal } from '@/components/counter/payroll/PrintablePayStubModal';
import { TimecardGridTab } from '@/components/counter/payroll/TimecardGridTab';
import { PtoMilestonesTab } from '@/components/counter/payroll/PtoMilestonesTab';
import { QbdPayrollJournalCard } from '@/components/counter/payroll/QbdPayrollJournalCard';
import { SelfServiceStubsPanel } from '@/components/payroll/SelfServiceStubsPanel';
import {
  ApiError,
  payrollApi,
  type CreatePayrollPeriodBody,
  type PayrollExportFormat,
  type PayrollPeriod,
  type PayrollPeriodDetailResponse,
  type PayrollPeriodLine,
  type PayrollPeriodLineV126,
  type PayrollTeamPlanMember,
  type ShopPayrollSettingsResponse,
  type ShopPayrollV126Settings,
  type UpdateShopPayrollV126SettingsBody,
  type UpsertEmployeePayPlanItem,
} from '@/lib/api-client';
import {
  PAYROLL_EXPORT_PROVIDER_OPTIONS,
  PAYROLL_STATUTORY_DISCLAIMER_TEXT,
  PAYROLL_STATUS_BADGE_MAP,
  WEEK_START_DAY_OPTIONS,
  formatBpsAsPercentBigInt,
  formatCentsBigInt,
  formatCentsPlainInput,
  formatHoursNumberBigInt,
  formatMinutesAsHoursBigInt,
  getCommissionBasisLabel,
  getPayPlanLabel,
  sanitizePayrollDisclaimer,
  parseDollarsToCentsInt,
} from '@/lib/payroll-format';

type PayrollTab = 'runs' | 'timecard-grid' | 'pto' | 'plans' | 'my-stubs';

function computeFollowingFridayYmd(periodEnd?: string | null, offsetDays = 7): string {
  if (periodEnd && /^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
    const dt = new Date(`${periodEnd}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime())) {
      dt.setUTCDate(dt.getUTCDate() + offsetDays);
      return dt.toISOString().slice(0, 10);
    }
  }
  const now = new Date();
  const day = now.getUTCDay();
  const daysToThisFriday = (5 - day + 7) % 7;
  now.setUTCDate(now.getUTCDate() + daysToThisFriday + offsetDays);
  return now.toISOString().slice(0, 10);
}

function extractSettingsPayload(
  raw:
    | ShopPayrollSettingsResponse
    | ShopPayrollV126Settings
    | { settings: ShopPayrollSettingsResponse; timezone?: string },
): { settings: ShopPayrollSettingsResponse; timezone?: string } {
  if ('settings' in raw && raw.settings) {
    return { settings: raw.settings, timezone: raw.timezone };
  }
  const flat = raw as ShopPayrollSettingsResponse & { timezone?: string };
  return { settings: flat, timezone: flat.timezone };
}

function extractPayPlanRows(
  raw:
    | { plans?: PayrollTeamPlanMember[]; members?: PayrollTeamPlanMember[] }
    | PayrollTeamPlanMember[],
): PayrollTeamPlanMember[] {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.plans)) return raw.plans;
  if (Array.isArray(raw.members)) return raw.members;
  return [];
}

function extractPeriodsList(
  raw: { periods: PayrollPeriod[] } | PayrollPeriod[],
): PayrollPeriod[] {
  if (Array.isArray(raw)) return raw;
  return Array.isArray(raw?.periods) ? raw.periods : [];
}

function extractCreatedPeriodId(
  raw: PayrollPeriodDetailResponse | { period: PayrollPeriod } | PayrollPeriod,
): string | null {
  if ('period' in raw && raw.period?.id) return raw.period.id;
  if ('id' in raw && typeof raw.id === 'string') return raw.id;
  return null;
}

function getMemberDisplayName(member: PayrollTeamPlanMember): string {
  return (
    member.full_name ||
    member.name ||
    member.employee_name ||
    member.employee_email ||
    member.email ||
    member.user_id
  );
}

function describeMemberPlan(member: PayrollTeamPlanMember): string {
  const plan = member.plan;
  const type =
    plan?.pay_plan_type ??
    member.pay_plan_type ??
    (member.role_code === 'TECH' ? 'FLAT_RATE' : 'HOURLY');
  const flatCents = plan?.flat_rate_cents ?? member.flat_rate_cents ?? 0;
  const hourlyCents =
    plan?.hourly_rate_cents ?? member.hourly_rate_cents ?? member.hourly_base_rate_cents ?? 0;
  const salaryCents = plan?.period_salary_cents ?? member.period_salary_cents ?? 0;
  const commBps = plan?.commission_rate_bps ?? member.commission_rate_bps ?? 0;
  const commBasis = plan?.commission_basis ?? member.commission_basis ?? null;

  const parts: string[] = [];
  if (flatCents > 0) parts.push(`Flat ${formatCentsBigInt(flatCents)}/hr`);
  if (hourlyCents > 0) parts.push(`Hourly ${formatCentsBigInt(hourlyCents)}/hr`);
  if (salaryCents > 0) parts.push(`Salary ${formatCentsBigInt(salaryCents)}/pd`);
  if (commBasis && commBps > 0) {
    parts.push(
      `${formatBpsAsPercentBigInt(commBps, 2)} on ${getCommissionBasisLabel(commBasis)}`,
    );
  }
  if (parts.length === 0) return getPayPlanLabel(type, true);
  return parts.join(' · ');
}

export default function CounterPayrollPage() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;
  const shopName = session?.activeShop.shop_name ?? 'OpenMechanic Shop';
  const canManagePayroll = roleCode === 'OWNER' || roleCode === 'MANAGER';
  const canViewShopPayroll =
    roleCode === 'OWNER' || roleCode === 'MANAGER' || roleCode === 'BOOKKEEPER';

  const [activeTab, setActiveTab] = useState<PayrollTab>('runs');
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [settings, setSettings] = useState<ShopPayrollSettingsResponse | null>(null);
  const [shopTimezone, setShopTimezone] = useState<string | undefined>(undefined);
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string | null>(null);
  const [periodDetail, setPeriodDetail] = useState<PayrollPeriodDetailResponse | null>(null);
  const [payPlans, setPayPlans] = useState<PayrollTeamPlanMember[]>([]);
  const [disclaimer, setDisclaimer] = useState<string>(PAYROLL_STATUTORY_DISCLAIMER_TEXT);

  // Modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customPeriodOpen, setCustomPeriodOpen] = useState(false);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [editingMember, setEditingMember] = useState<PayrollTeamPlanMember | null>(null);
  const [stubLine, setStubLine] = useState<PayrollPeriodLine | null>(null);
  const [adjustingLine, setAdjustingLine] = useState<PayrollPeriodLine | null>(null);
  const [adjDollars, setAdjDollars] = useState('0.00');
  const [adjHours, setAdjHours] = useState('0');
  const [adjReason, setAdjReason] = useState('');
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [openScannerFromHeader, setOpenScannerFromHeader] = useState(false);

  const loadPeriodDetail = useCallback(async (periodId: string) => {
    setSelectedPeriodId(periodId);
    try {
      const detail = await payrollApi.getPeriod(periodId);
      setPeriodDetail(detail);
      if (detail.payroll_disclaimer || detail.payrollDisclaimer) {
        setDisclaimer(
          sanitizePayrollDisclaimer(
            detail.payroll_disclaimer || detail.payrollDisclaimer,
          ),
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to load payroll period.');
    }
  }, []);

  const loadShopPayroll = useCallback(async () => {
    if (!canViewShopPayroll) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [settingsRes, periodsRes, plansRes] = await Promise.all([
        payrollApi.getSettings(),
        payrollApi.listPeriods(),
        payrollApi.listPayPlans(),
      ]);

      const parsedSettings = extractSettingsPayload(settingsRes);
      setSettings(parsedSettings.settings);
      setShopTimezone(parsedSettings.timezone);

      const periodList = extractPeriodsList(periodsRes);
      setPeriods(periodList);
      setPayPlans(extractPayPlanRows(plansRes));

      if (periodList.length > 0) {
        const targetId =
          selectedPeriodId && periodList.some((p) => p.id === selectedPeriodId)
            ? selectedPeriodId
            : periodList[0]!.id;
        await loadPeriodDetail(targetId);
      } else {
        setSelectedPeriodId(null);
        setPeriodDetail(null);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to load weekly payroll workspace.',
      );
    } finally {
      setLoading(false);
    }
  }, [canViewShopPayroll, loadPeriodDetail, selectedPeriodId]);

  useEffect(() => {
    if (!authChecked || !canViewShopPayroll) return;
    void loadShopPayroll();
  }, [authChecked, canViewShopPayroll, loadShopPayroll]);

  async function handleCreatePeriod(body: CreatePayrollPeriodBody, key: string) {
    setBusyKey(key);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await payrollApi.createPeriod(body);
      const createdId = extractCreatedPeriodId(created);
      const periodsRes = await payrollApi.listPeriods();
      const periodList = extractPeriodsList(periodsRes);
      setPeriods(periodList);
      const targetId = createdId ?? periodList[0]?.id ?? null;
      if (targetId) {
        await loadPeriodDetail(targetId);
      }
      setActiveTab('runs');
      setNoticeMsg('Payroll period generated from live timecards, flagged hours & pay plans.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to generate payroll period.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveSettings(body: UpdateShopPayrollV126SettingsBody) {
    const res = await payrollApi.updateSettings(body);
    const parsed = extractSettingsPayload(res);
    setSettings(parsed.settings);
    if (parsed.timezone) setShopTimezone(parsed.timezone);
    setNoticeMsg('Weekly payroll settings updated.');
  }

  async function handleSavePayPlan(item: UpsertEmployeePayPlanItem) {
    await payrollApi.upsertPayPlan(item);
    const plansRes = await payrollApi.listPayPlans();
    setPayPlans(extractPayPlanRows(plansRes));
    setNoticeMsg('Employee pay plan saved.');
  }

  function openAdjustModal(line: PayrollPeriodLine) {
    setAdjustingLine(line);
    setAdjDollars(formatCentsPlainInput(line.adjustment_cents));
    setAdjHours(String(line.adjustment_hours));
    setAdjReason(line.adjustment_reason ?? '');
    setErrorMsg(null);
  }

  async function handleSubmitAdjustment(e: React.FormEvent) {
    e.preventDefault();
    if (!periodDetail || !adjustingLine) return;
    const cents = parseDollarsToCentsInt(adjDollars, true);
    const hours = Number(adjHours || '0');
    if (cents === null || cents < -5_000_000 || cents > 5_000_000) {
      setErrorMsg('Adjustment dollars must be between -$50,000.00 and +$50,000.00.');
      return;
    }
    if (!Number.isFinite(hours) || hours < -200 || hours > 200) {
      setErrorMsg('Adjustment hours must be between -200 and +200.');
      return;
    }
    if (!adjReason.trim()) {
      setErrorMsg('An adjustment reason is required for the audit log.');
      return;
    }

    setBusyKey('adjust');
    setErrorMsg(null);
    try {
      await payrollApi.adjustLine(periodDetail.period.id, adjustingLine.id, {
        adjustment_cents: cents,
        adjustment_hours: hours,
        adjustment_reason: adjReason.trim(),
      });
      setAdjustingLine(null);
      await loadPeriodDetail(periodDetail.period.id);
      const listRes = await payrollApi.listPeriods();
      setPeriods(extractPeriodsList(listRes));
      setNoticeMsg('Manual payroll adjustment recorded.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to apply adjustment.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTransitionPeriod(action: 'approve' | 'lock') {
    if (!periodDetail) return;
    setBusyKey(action);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (action === 'approve') {
        await payrollApi.approvePeriod(periodDetail.period.id);
        setNoticeMsg('Payroll period approved. Employees can now view their finalized stubs.');
      } else {
        await payrollApi.lockPeriod(periodDetail.period.id);
        setNoticeMsg('Payroll period locked and associated time punches frozen.');
      }
      await loadPeriodDetail(periodDetail.period.id);
      const listRes = await payrollApi.listPeriods();
      setPeriods(extractPeriodsList(listRes));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : `Failed to ${action} payroll period.`,
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSubmitVoid(e: React.FormEvent) {
    e.preventDefault();
    if (!periodDetail) return;
    if (!voidReason.trim()) {
      setErrorMsg('A void reason is required.');
      return;
    }
    setBusyKey('void');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await payrollApi.voidPeriod(periodDetail.period.id, {
        void_reason: voidReason.trim(),
      });
      setVoidOpen(false);
      setVoidReason('');
      await loadPeriodDetail(periodDetail.period.id);
      const listRes = await payrollApi.listPeriods();
      setPeriods(extractPeriodsList(listRes));
      setNoticeMsg('Payroll period voided and any locked bay time entries unlocked.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to void payroll period.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleExportCsv(format: PayrollExportFormat) {
    if (!periodDetail) return;
    setBusyKey(`export:${format}`);
    setErrorMsg(null);
    try {
      const url = payrollApi.getExportUrl(periodDetail.period.id, format);
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        setErrorMsg(text || `CSV export failed (${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `payroll-${periodDetail.period.period_start}-to-${periodDetail.period.period_end}-${format}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(objectUrl);
      await loadPeriodDetail(periodDetail.period.id);
      setNoticeMsg(`Downloaded ${format.toUpperCase()} payroll CSV.`);
    } catch {
      setErrorMsg('Failed to download payroll CSV export.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleExportAdpV126Csv() {
    if (!periodDetail) return;
    setBusyKey('export:adp-v126');
    setErrorMsg(null);
    try {
      const url = payrollApi.getAdpCsvUrl(periodDetail.period.id);
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        setErrorMsg(text || `ADP CSV export failed (${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `adp-run-${periodDetail.period.period_start}-to-${periodDetail.period.period_end}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(objectUrl);
      setNoticeMsg('Downloaded ADP RUN CSV (with Sick & Vacation hours).');
    } catch {
      setErrorMsg('Failed to download ADP RUN CSV export.');
    } finally {
      setBusyKey(null);
    }
  }

  const activePeriod = periodDetail?.period ?? null;
  const activeLines = periodDetail?.lines ?? [];
  const activeReadiness = periodDetail?.readiness ?? null;
  const paydayPreviewDate = computeFollowingFridayYmd(
    activePeriod?.period_end,
    settings?.payday_offset_days ?? 7,
  );

  const periodTotals = useMemo(() => {
    let billedHundredths = 0;
    let prodMinutes = 0;
    let nonProdMinutes = 0;
    let restMinutes = 0;
    let mealMinutes = 0;
    for (const line of activeLines) {
      billedHundredths += Math.round(line.billed_hours * 100);
      prodMinutes += line.productive_minutes;
      nonProdMinutes += line.non_productive_minutes;
      restMinutes += line.rest_break_minutes;
      mealMinutes += line.unpaid_meal_minutes;
    }
    return {
      billedHours: billedHundredths / 100,
      prodMinutes,
      nonProdMinutes,
      restMinutes,
      mealMinutes,
    };
  }, [activeLines]);

  const weekStartLabel =
    WEEK_START_DAY_OPTIONS.find((w) => w.value === (settings?.week_start_day ?? 1))?.label ??
    'Monday (Mon–Sun)';

  if (!authChecked) {
    return (
      <div
        data-testid="z63-payroll-page"
        className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
      >
        <div
          data-testid="z63-counter-payroll"
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-muted)]"
        >
          Verifying payroll session permissions...
        </div>
      </div>
    );
  }

  if (authChecked && !canViewShopPayroll) {
    const roleDisplay = roleCode
      ? formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, roleCode)
      : 'Signed Out';
    return (
      <div
        data-testid="z63-payroll-page"
        className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
      >
        <div data-testid="z63-counter-payroll" className="flex flex-col gap-4 min-w-0">
          <div
            data-testid="payroll-rbac-readonly"
            className="rounded-xl border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="text-xs sm:text-sm">
                <div className="font-bold">
                  Shop-Wide Payroll Management Requires Owner, Manager, or Bookkeeper Access
                </div>
                <p className="mt-1">
                  Your current role (<strong>{roleDisplay}</strong>) cannot view coworker pay rates or shop payroll runs. You can review your own finalized pay stubs below.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              {roleCode === 'TECH' ? (
                <Link
                  href="/bay"
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold text-xs inline-flex items-center"
                >
                  Return to Bay Workbench
                </Link>
              ) : (
                <Link
                  href="/counter"
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold text-xs inline-flex items-center"
                >
                  Return to Dispatch Board
                </Link>
              )}
            </div>
          </div>

          <Card density="compact" padding="md" className="flex flex-col gap-3 min-w-0">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              <h2 className="text-sm font-bold text-[var(--text-primary)]">My Pay Stubs</h2>
            </div>
            <SelfServiceStubsPanel active disclaimerTestId="payroll-226-disclaimer" />
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="z63-payroll-page"
      className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
    >
      <div data-testid="z63-counter-payroll" className="flex flex-col gap-4 min-w-0">
        <BackOfficeNavStrip activeItem="payroll" />

        {/* Weekly-First Quick-Run Header */}
        <section
          data-testid="z63-weekly-bar"
          className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
        >
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Banknote className="h-5 w-5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Weekly Payroll &amp; Commissions
              </h1>
              <Badge variant="accent" size="sm">
                {settings?.cadence === 'WEEKLY' ? 'Weekly' : 'Bi-Weekly'} · {weekStartLabel}
              </Badge>
              <Badge variant="outline" size="sm" data-testid="z71-mon-fri-payday-badge">
                Mon–Fri Workweek · Payday: Following Fri ({paydayPreviewDate})
              </Badge>
              {settings?.ca_226_2_enabled !== false && (
                <Badge variant="pass" size="sm">
                  CA Piece-Rate Break Pay: On
                </Badge>
              )}
            </div>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Track flat-rate hours flagged, hours clocked, paid rest &amp; meal breaks, weekly pay floors, advisor commissions, and Gusto/ADP/QuickBooks exports.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canManagePayroll && (
              <>
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  loading={busyKey === 'this-week'}
                  onClick={() =>
                    void handleCreatePeriod({ preset: 'THIS_WEEK' }, 'this-week')
                  }
                  leftIcon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="payroll-run-this-week-btn"
                >
                  Run This Week
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  loading={busyKey === 'last-week'}
                  onClick={() =>
                    void handleCreatePeriod({ preset: 'LAST_WEEK' }, 'last-week')
                  }
                  leftIcon={<CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="payroll-run-last-week-btn"
                >
                  Run Last Week
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => {
                    setErrorMsg(null);
                    setCustomPeriodOpen(true);
                  }}
                  leftIcon={<SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="payroll-custom-period-btn"
                >
                  Custom Range
                </Button>
              </>
            )}

            {canViewShopPayroll && (
              <Button
                type="button"
                variant="secondary"
                size="compact"
                className="min-h-[44px] sm:min-h-[34px]"
                onClick={() => {
                  setActiveTab('timecard-grid');
                  setOpenScannerFromHeader(true);
                }}
                leftIcon={<Camera className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="z76-header-scan-timecard-btn"
              >
                Scan Time Card
              </Button>
            )}

            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setSettingsOpen(true)}
              leftIcon={<Settings className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="payroll-settings-btn"
            >
              Payroll Settings
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="compact"
              loading={loading}
              onClick={() => void loadShopPayroll()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="payroll-refresh-btn"
            >
              Refresh
            </Button>
          </div>
        </section>

        {/* Mandatory CA Labor Code § 226.2 Disclaimer */}
        <div
          data-testid="payroll-226-disclaimer"
          className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs font-medium flex items-start gap-2"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{disclaimer}</span>
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="payroll-error-banner"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="underline text-xs cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="payroll-notice-banner"
            className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{noticeMsg}</span>
            <button
              type="button"
              onClick={() => setNoticeMsg(null)}
              className="underline text-xs cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Payroll workspace tabs"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'runs'}
            onClick={() => setActiveTab('runs')}
            data-testid="payroll-periods-tab"
            className={[
              'min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
              activeTab === 'runs'
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Pay Periods &amp; Review ({periods.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'timecard-grid'}
            onClick={() => setActiveTab('timecard-grid')}
            data-testid="payroll-timecard-grid-tab"
            className={[
              'min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
              activeTab === 'timecard-grid'
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Mon–Fri Timecard Grid</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pto'}
            onClick={() => setActiveTab('pto')}
            data-testid="payroll-pto-tab"
            className={[
              'min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
              activeTab === 'pto'
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            <Gift className="h-3.5 w-3.5" aria-hidden="true" />
            <span>PTO &amp; Milestones</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'plans'}
            onClick={() => setActiveTab('plans')}
            data-testid="payroll-plans-tab"
            className={[
              'min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
              activeTab === 'plans'
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Employee Pay Plans ({payPlans.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'my-stubs'}
            onClick={() => setActiveTab('my-stubs')}
            data-testid="payroll-my-stubs-tab"
            className={[
              'min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
              activeTab === 'my-stubs'
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
            <span>My Pay Stubs</span>
          </button>
        </div>

        {/* TAB 1: Pay Periods & Review */}
        {activeTab === 'runs' && (
          <section data-testid="payroll-tab-runs" className="flex flex-col gap-3 min-w-0">
            {periods.length === 0 ? (
              <Card density="compact" padding="md" className="flex flex-col gap-3">
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  No Payroll Periods Generated Yet
                </div>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                  Click <strong>Run This Week</strong> or <strong>Run Last Week</strong> above to calculate flagged flat-rate hours, hours clocked, rest &amp; meal breaks, weekly pay floors, and commissions.
                </p>
              </Card>
            ) : (
              <>
                {/* Period Selector Pills */}
                <div className="flex flex-wrap items-center gap-2">
                  {periods.map((period) => {
                    const isSelected = period.id === activePeriod?.id;
                    const statusMeta = PAYROLL_STATUS_BADGE_MAP[period.status] ?? {
                      label: period.status,
                      variant: 'neutral' as const,
                    };
                    return (
                      <button
                        key={period.id}
                        type="button"
                        onClick={() => void loadPeriodDetail(period.id)}
                        data-testid={`payroll-period-pill-${period.id}`}
                        className={[
                          'min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors tabular-nums',
                          isSelected
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                            : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                        ].join(' ')}
                      >
                        <span>
                          {period.period_start} → {period.period_end}
                        </span>
                        <span className="font-bold">
                          {formatCentsBigInt(period.total_gross_cents)}
                        </span>
                        <Badge variant={statusMeta.variant} size="sm">
                          {statusMeta.label}
                        </Badge>
                      </button>
                    );
                  })}
                </div>

                {activePeriod && (
                  <>
                    {/* Readiness Alerts (Open Timers / Unflagged Completed Jobs) */}
                    {activeReadiness &&
                      (activeReadiness.open_timers_count > 0 ||
                        activeReadiness.unflagged_completed_jobs_count > 0) && (
                        <div
                          data-testid="payroll-readiness-alert"
                          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-xs flex flex-col gap-1.5"
                        >
                          <div className="font-bold flex items-center gap-1.5">
                            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                            <span>
                              Period Readiness Check:{' '}
                              {activeReadiness.open_timers_count > 0
                                ? `${activeReadiness.open_timers_count} open timer(s) still running in this window (must be closed before Approve/Lock).`
                                : `${activeReadiness.unflagged_completed_jobs_count} completed job(s) have not been flagged yet.`}
                            </span>
                          </div>
                          {activeReadiness.open_timers.length > 0 && (
                            <div className="flex flex-wrap gap-2 pl-5">
                              {activeReadiness.open_timers.map((timer) => (
                                <span
                                  key={timer.id}
                                  className="rounded border border-[var(--urgent-solid)] px-2 py-0.5 text-xs font-semibold"
                                >
                                  {timer.tech_name || timer.tech_user_id} ({timer.entry_kind}) since{' '}
                                  {new Date(timer.started_at).toLocaleString()}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                    {/* Period Summary KPI Cards */}
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
                      <Card density="compact" padding="sm">
                        <div className="text-xs font-semibold text-[var(--text-muted)]">
                          Active Employees
                        </div>
                        <div className="text-xl font-extrabold text-[var(--text-primary)] mt-0.5">
                          {activePeriod.employee_count}
                        </div>
                        <div className="text-xs text-[var(--text-secondary)]">
                          Status:{' '}
                          {PAYROLL_STATUS_BADGE_MAP[activePeriod.status]?.label ??
                            activePeriod.status}{' '}
                          ·{' '}
                          {activePeriod.cadence === 'WEEKLY'
                            ? 'Weekly'
                            : activePeriod.cadence === 'BIWEEKLY'
                              ? 'Biweekly'
                              : activePeriod.cadence}
                        </div>
                      </Card>

                      <Card density="compact" padding="sm">
                        <div className="text-xs font-semibold text-[var(--text-muted)]">
                          Flat-Rate Hours Flagged
                        </div>
                        <div className="text-xl font-extrabold text-[var(--accent-primary)] mt-0.5">
                          {formatHoursNumberBigInt(activePeriod.total_flagged_hours)}h
                        </div>
                        <div className="text-xs text-[var(--text-secondary)]">
                          Customer Billed: {formatHoursNumberBigInt(periodTotals.billedHours)}h
                        </div>
                      </Card>

                      <Card density="compact" padding="sm">
                        <div className="text-xs font-semibold text-[var(--text-muted)]">
                          Hours Clocked &amp; Breaks
                        </div>
                        <div className="text-xl font-extrabold text-[var(--text-primary)] mt-0.5">
                          {formatMinutesAsHoursBigInt(activePeriod.total_clocked_minutes)}h
                        </div>
                        <div className="text-xs text-[var(--text-secondary)]">
                          Shop Time {formatMinutesAsHoursBigInt(periodTotals.nonProdMinutes)}h · Rest{' '}
                          {periodTotals.restMinutes}m · Meal {periodTotals.mealMinutes}m
                        </div>
                      </Card>

                      <Card density="compact" padding="sm">
                        <div className="text-xs font-semibold text-[var(--text-muted)]">
                          Period Gross Total
                        </div>
                        <div
                          data-testid="payroll-period-gross-total"
                          className="text-xl font-extrabold text-[var(--pass-fg)] mt-0.5"
                        >
                          {formatCentsBigInt(activePeriod.total_gross_cents)}
                        </div>
                        {activePeriod.void_reason && (
                          <div className="text-xs text-[var(--urgent-fg)] truncate">
                            Voided: {activePeriod.void_reason}
                          </div>
                        )}
                      </Card>
                    </div>

                    {/* Period Action Bar (Approve / Lock / Void + CSV Exports) */}
                    <Card
                      density="compact"
                      padding="sm"
                      className="flex flex-col md:flex-row md:items-center justify-between gap-2.5"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {canManagePayroll && activePeriod.status === 'DRAFT' && (
                          <Button
                            type="button"
                            variant="pass"
                            size="compact"
                            loading={busyKey === 'approve'}
                            onClick={() => void handleTransitionPeriod('approve')}
                            leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid="payroll-approve-btn"
                          >
                            Approve Period
                          </Button>
                        )}
                        {canManagePayroll && activePeriod.status === 'APPROVED' && (
                          <Button
                            type="button"
                            variant="primary"
                            size="compact"
                            loading={busyKey === 'lock'}
                            onClick={() => void handleTransitionPeriod('lock')}
                            leftIcon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid="payroll-lock-btn"
                          >
                            Lock &amp; Freeze Punches
                          </Button>
                        )}
                        {canManagePayroll && activePeriod.status !== 'VOIDED' && (
                          <Button
                            type="button"
                            variant="danger"
                            size="compact"
                            loading={busyKey === 'void'}
                            onClick={() => {
                              setVoidReason('');
                              setVoidOpen(true);
                            }}
                            leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid="payroll-void-btn"
                          >
                            Void Period
                          </Button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="primary"
                          size="compact"
                          loading={busyKey === 'export:adp-v126'}
                          onClick={() => void handleExportAdpV126Csv()}
                          leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
                          data-testid="payroll-export-adp-v126-btn"
                        >
                          ADP RUN + PTO (.csv)
                        </Button>
                        {PAYROLL_EXPORT_PROVIDER_OPTIONS.map((opt) => (
                          <Button
                            key={opt.format}
                            type="button"
                            variant="secondary"
                            size="compact"
                            loading={busyKey === `export:${opt.format}`}
                            onClick={() => void handleExportCsv(opt.format)}
                            leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid={`payroll-export-${opt.format}-btn`}
                          >
                            {opt.label}
                          </Button>
                        ))}
                      </div>
                    </Card>

                    {/* Mobile Period Review Cards (< 768px) */}
                    <div
                      data-testid="z74-mobile-payroll-cards"
                      className="flex flex-col gap-2.5 md:hidden"
                    >
                      {activeLines.length === 0 ? (
                        <Card density="compact" padding="md" className="text-center text-xs text-[var(--text-muted)]">
                          No employee lines computed in this payroll period.
                        </Card>
                      ) : (
                        activeLines.map((line) => (
                          <Card
                            key={line.id}
                            density="compact"
                            padding="md"
                            data-testid={`mobile-payroll-line-card-${line.user_id}`}
                            className="flex flex-col gap-2 text-xs tabular-nums"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="font-bold text-sm text-[var(--text-primary)]">
                                  {line.employee_name}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                  <Badge variant="neutral" size="sm">
                                    {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, line.role_code)}
                                  </Badge>
                                  <Badge variant="accent" size="sm">
                                    {getPayPlanLabel(line.pay_plan_type, true)}
                                  </Badge>
                                </div>
                              </div>
                              <div className="text-right font-extrabold text-sm text-[var(--text-primary)]">
                                {formatCentsBigInt(line.gross_pay_cents)}
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2">
                              <div>
                                <div className="text-[var(--text-muted)]">Flagged</div>
                                <div className="font-bold">{formatHoursNumberBigInt(line.flagged_hours)}h</div>
                              </div>
                              <div>
                                <div className="text-[var(--text-muted)]">Clocked</div>
                                <div className="font-bold">{formatMinutesAsHoursBigInt(line.productive_minutes)}h</div>
                              </div>
                              <div>
                                <div className="text-[var(--text-muted)]">Shop Time</div>
                                <div className="font-bold">{formatMinutesAsHoursBigInt(line.non_productive_minutes)}h</div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              {canManagePayroll && activePeriod.status === 'DRAFT' && (
                                <Button
                                  type="button"
                                  size="compact"
                                  variant="secondary"
                                  className="min-h-[44px]"
                                  onClick={() => openAdjustModal(line)}
                                  data-testid={`mobile-payroll-adjust-btn-${line.user_id}`}
                                >
                                  Adjust
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                className="min-h-[44px]"
                                onClick={() => setStubLine(line)}
                                leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
                                data-testid={`mobile-payroll-print-stub-btn-${line.user_id}`}
                              >
                                Print Stub
                              </Button>
                            </div>
                          </Card>
                        ))
                      )}
                    </div>

                    {/* Desktop Period Review Table */}
                    <Card density="compact" padding="none" className="hidden md:block overflow-hidden min-w-0">
                      <div className="overflow-x-auto">
                        <table
                          data-testid="z63-period-table"
                          className="w-full text-left border-collapse text-xs tabular-nums"
                        >
                          <thead>
                            <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                              <th className="py-2.5 px-3">Employee &amp; Pay Plan</th>
                              <th className="py-2.5 px-3 text-right">Customer Billed</th>
                              <th className="py-2.5 px-3 text-right">Tech Flagged</th>
                              <th className="py-2.5 px-3 text-right">Hours Clocked</th>
                              <th className="py-2.5 px-3 text-right">Rest &amp; Meal Breaks</th>
                              <th className="py-2.5 px-3 text-right">Efficiency</th>
                              <th className="py-2.5 px-3 text-right">Gross Pay Breakdown</th>
                              <th className="py-2.5 px-3 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                            {activeLines.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={8}
                                  className="py-6 px-3 text-center text-[var(--text-muted)]"
                                >
                                  No employee lines computed in this payroll period.
                                </td>
                              </tr>
                            ) : (
                              activeLines.map((line) => {
                                const baseSub =
                                  line.piece_earnings_cents +
                                  line.hourly_earnings_cents +
                                  line.overtime_earnings_cents +
                                  line.salary_cents;
                                const bonusCommSub =
                                  line.guarantee_topup_cents +
                                  line.efficiency_bonus_cents +
                                  line.commission_cents +
                                  line.draw_topup_cents;
                                const breakPaySub =
                                  line.non_productive_pay_cents + line.rest_break_pay_cents;
                                const lineV126 = line as PayrollPeriodLineV126;
                                const sickHours =
                                  lineV126.sick_minutes_used != null
                                    ? Number(lineV126.sick_minutes_used) / 60
                                    : Number(lineV126.sick_hours_used ?? 0);
                                const vacHours =
                                  lineV126.vacation_minutes_used != null
                                    ? Number(lineV126.vacation_minutes_used) / 60
                                    : Number(lineV126.vacation_hours_used ?? 0);
                                const ptoPayCents =
                                  Number(lineV126.sick_pay_cents ?? 0) +
                                  Number(lineV126.vacation_pay_cents ?? 0);
                                return (
                                  <tr
                                    key={line.id}
                                    data-testid={`payroll-line-row-${line.user_id}`}
                                    className="hover:bg-[var(--bg-surface)] transition-colors"
                                  >
                                    <td className="py-2.5 px-3 align-top">
                                      <div className="font-bold text-[var(--text-primary)]">
                                        {line.employee_name}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                        <Badge variant="neutral" size="sm">
                                          {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, line.role_code)}
                                        </Badge>
                                        <Badge variant="accent" size="sm">
                                          {getPayPlanLabel(line.pay_plan_type, true)}
                                        </Badge>
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                                      {formatHoursNumberBigInt(line.billed_hours)}h
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top font-bold text-[var(--accent-primary)] whitespace-nowrap">
                                      {formatHoursNumberBigInt(line.flagged_hours)}h
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                                      <div>{formatMinutesAsHoursBigInt(line.productive_minutes)}h</div>
                                      {line.overtime_minutes > 0 && (
                                        <div className="text-xs text-[var(--monitor-fg)]">
                                          OT {formatMinutesAsHoursBigInt(line.overtime_minutes)}h
                                        </div>
                                      )}
                                      {(sickHours > 0 || vacHours > 0) && (
                                        <div className="text-xs text-[var(--pass-fg)] font-semibold">
                                          {sickHours > 0 ? `Sick ${sickHours.toFixed(2)}h ` : ''}
                                          {vacHours > 0 ? `Vac ${vacHours.toFixed(2)}h` : ''}
                                        </div>
                                      )}
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                                      <div>
                                        Shop Time {formatMinutesAsHoursBigInt(line.non_productive_minutes)}h
                                      </div>
                                      <div className="text-xs text-[var(--text-secondary)]">
                                        Rest {line.rest_break_minutes}m · Meal{' '}
                                        {line.unpaid_meal_minutes}m
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top font-semibold whitespace-nowrap">
                                      {formatBpsAsPercentBigInt(line.efficiency_bps)}
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                                      <div className="text-sm font-extrabold text-[var(--text-primary)]">
                                        {formatCentsBigInt(line.gross_pay_cents)}
                                      </div>
                                      <div className="text-xs text-[var(--text-secondary)]">
                                        Base {formatCentsBigInt(baseSub)}
                                        {bonusCommSub > 0
                                          ? ` · Bonus/Comm ${formatCentsBigInt(bonusCommSub)}`
                                          : ''}
                                        {ptoPayCents > 0
                                          ? ` · PTO ${formatCentsBigInt(ptoPayCents)}`
                                          : ''}
                                        {breakPaySub > 0
                                          ? ` · Break Pay ${formatCentsBigInt(breakPaySub)}`
                                          : ''}
                                        {line.adjustment_cents !== 0
                                          ? ` · Adj ${formatCentsBigInt(line.adjustment_cents)}`
                                          : ''}
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                                      <div className="inline-flex items-center justify-end gap-1.5">
                                        {canManagePayroll && activePeriod.status === 'DRAFT' && (
                                          <Button
                                            type="button"
                                            size="compact"
                                            variant="secondary"
                                            onClick={() => openAdjustModal(line)}
                                            data-testid={`payroll-adjust-btn-${line.user_id}`}
                                          >
                                            Adjust
                                          </Button>
                                        )}
                                        <Button
                                          type="button"
                                          size="compact"
                                          variant="secondary"
                                          onClick={() => setStubLine(line)}
                                          leftIcon={
                                            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                                          }
                                          data-testid={`payroll-print-stub-btn-${line.user_id}`}
                                        >
                                          Print Stub
                                        </Button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </Card>

                    <QbdPayrollJournalCard
                      period={activePeriod}
                      onError={setErrorMsg}
                      onNotice={setNoticeMsg}
                    />
                  </>
                )}
              </>
            )}
          </section>
        )}

        {/* TAB 2: Mon-Fri Weekly Timecard Grid */}
        {activeTab === 'timecard-grid' && (
          <TimecardGridTab
            onError={setErrorMsg}
            onNotice={setNoticeMsg}
            autoOpenScanner={openScannerFromHeader}
            onScannerAutoOpened={() => setOpenScannerFromHeader(false)}
            canUseScanner={canViewShopPayroll}
          />
        )}

        {/* TAB 3: PTO & Tenure Vacation Milestones */}
        {activeTab === 'pto' && (
          <PtoMilestonesTab
            canManagePayroll={canManagePayroll}
            settings={settings}
            onSaveMilestones={handleSaveSettings}
            onError={setErrorMsg}
            onNotice={setNoticeMsg}
          />
        )}

        {/* TAB 2: Employee Pay Plans */}
        {activeTab === 'plans' && (
          <section data-testid="payroll-tab-plans" className="flex flex-col gap-3 min-w-0">
            <Card density="compact" padding="none" className="overflow-hidden min-w-0">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                      <th className="py-2.5 px-3">Team Member</th>
                      <th className="py-2.5 px-3">Pay Plan</th>
                      <th className="py-2.5 px-3">Rates, Guarantees &amp; Commissions</th>
                      <th className="py-2.5 px-3">External ID</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                    {payPlans.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-6 px-3 text-center text-[var(--text-muted)]"
                        >
                          No active shop team members found.
                        </td>
                      </tr>
                    ) : (
                      payPlans.map((member) => {
                        const planType =
                          member.plan?.pay_plan_type ??
                          member.pay_plan_type ??
                          (member.role_code === 'TECH' ? 'FLAT_RATE' : 'HOURLY');
                        const extId =
                          member.plan?.payroll_external_id ?? member.payroll_external_id ?? '—';
                        return (
                          <tr
                            key={member.user_id}
                            data-testid={`payroll-plan-row-${member.user_id}`}
                            className="hover:bg-[var(--bg-surface)]"
                          >
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-[var(--text-primary)]">
                                {getMemberDisplayName(member)}
                              </div>
                              <div className="text-xs text-[var(--text-secondary)]">
                                {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, member.role_code)}
                                {member.employee_email || member.email
                                  ? ` · ${member.employee_email || member.email}`
                                  : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <Badge variant="accent" size="sm">
                                {getPayPlanLabel(planType, true)}
                              </Badge>
                            </td>
                            <td className="py-2.5 px-3 tabular-nums text-[var(--text-primary)]">
                              {describeMemberPlan(member)}
                            </td>
                            <td className="py-2.5 px-3 mono-code text-[var(--text-secondary)] whitespace-nowrap">
                              {extId}
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                onClick={() => setEditingMember(member)}
                                data-testid={`configure-plan-btn-${member.user_id}`}
                              >
                                {canManagePayroll ? 'Configure Plan' : 'View Plan'}
                              </Button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </section>
        )}

        {/* TAB 3: My Pay Stubs */}
        {activeTab === 'my-stubs' && (
          <section data-testid="payroll-tab-my-stubs" className="min-w-0">
            <Card density="compact" padding="md">
              <SelfServiceStubsPanel active={activeTab === 'my-stubs'} />
            </Card>
          </section>
        )}
      </div>

      {/* Custom Date Range Modal */}
      <ModalSheet
        open={customPeriodOpen}
        onClose={() => setCustomPeriodOpen(false)}
        title="Generate Custom Payroll Period"
        description="Creates or recalculates a Draft period using DST-safe shop timezone boundaries."
        size="sm"
        testId="z63-custom-period-modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCustomPeriodOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="z63-custom-period-form"
              variant="primary"
              loading={busyKey === 'custom-period'}
              data-testid="custom-period-submit-btn"
            >
              Generate Draft
            </Button>
          </div>
        }
      >
        <form
          id="z63-custom-period-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!customStart || !customEnd) {
              setErrorMsg('Both start and end dates are required.');
              return;
            }
            setCustomPeriodOpen(false);
            void handleCreatePeriod(
              { period_start: customStart, period_end: customEnd },
              'custom-period',
            );
          }}
          className="flex flex-col gap-3"
        >
          <Input
            type="date"
            label="Period Start"
            value={customStart}
            onChange={(e) => setCustomStart(e.target.value)}
            required
          />
          <Input
            type="date"
            label="Period End (Max 93 Days)"
            value={customEnd}
            onChange={(e) => setCustomEnd(e.target.value)}
            required
          />
        </form>
      </ModalSheet>

      {/* Manual Adjustment Modal */}
      <ModalSheet
        open={Boolean(adjustingLine)}
        onClose={() => setAdjustingLine(null)}
        title={`Manual Adjustment · ${adjustingLine?.employee_name ?? ''}`}
        description="Bounded manual adjustment (±$50,000.00 / ±200.00h) logged in audit history."
        size="sm"
        testId="z63-adjust-line-modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setAdjustingLine(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="z63-adjust-line-form"
              variant="primary"
              loading={busyKey === 'adjust'}
              data-testid="adjust-line-submit-btn"
            >
              Apply Adjustment
            </Button>
          </div>
        }
      >
        <form
          id="z63-adjust-line-form"
          onSubmit={(e) => void handleSubmitAdjustment(e)}
          className="flex flex-col gap-3"
        >
          <Input
            type="text"
            inputMode="decimal"
            label="Adjustment Amount ($)"
            value={adjDollars}
            onChange={(e) => setAdjDollars(e.target.value)}
            data-testid="adjust-line-dollars-input"
            required
          />
          <Input
            type="number"
            step="0.25"
            min="-200"
            max="200"
            label="Adjustment Hours"
            value={adjHours}
            onChange={(e) => setAdjHours(e.target.value)}
            data-testid="adjust-line-hours-input"
          />
          <Input
            type="text"
            label="Audit Reason (Required)"
            placeholder="e.g. Diagnostic carryover credit on RO #1042"
            value={adjReason}
            onChange={(e) => setAdjReason(e.target.value)}
            data-testid="adjust-line-reason-input"
            required
          />
        </form>
      </ModalSheet>

      {/* Void Period Modal */}
      <ModalSheet
        open={voidOpen}
        onClose={() => setVoidOpen(false)}
        title="Void Payroll Period"
        description={
          activePeriod?.status === 'LOCKED'
            ? 'Voiding this locked period atomically unlocks all associated bay time entries and records an immutable audit reason.'
            : 'Voiding removes this draft or approved run from payroll totals and unlocks re-running the same dates.'
        }
        size="sm"
        testId="z63-void-period-modal"
        footer={
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setVoidOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="z63-void-period-form"
              variant="danger"
              loading={busyKey === 'void'}
              data-testid="void-period-confirm-btn"
            >
              Confirm Void
            </Button>
          </div>
        }
      >
        <form
          id="z63-void-period-form"
          onSubmit={(e) => void handleSubmitVoid(e)}
          className="flex flex-col gap-3"
        >
          <Input
            type="text"
            label="Void Reason (Required)"
            placeholder="e.g. Missed diagnostic flag correction on tech punch"
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            data-testid="void-period-reason-input"
            required
          />
        </form>
      </ModalSheet>

      {/* Payroll Settings Modal */}
      <PayrollSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        shopTimezone={shopTimezone}
        canEdit={canManagePayroll}
        onSave={handleSaveSettings}
      />

      {/* Pay Plan Editor Modal */}
      <PayPlanEditorModal
        open={Boolean(editingMember)}
        onClose={() => setEditingMember(null)}
        member={editingMember}
        canEdit={canManagePayroll}
        onSave={handleSavePayPlan}
      />

      {/* Printable Pay Stub Modal */}
      <PrintablePayStubModal
        open={Boolean(stubLine)}
        onClose={() => setStubLine(null)}
        shopName={shopName}
        period={activePeriod}
        line={stubLine}
        disclaimer={disclaimer}
      />
    </div>
  );
}
