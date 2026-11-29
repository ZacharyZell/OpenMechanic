'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  Boxes,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  FileDown,
  ListChecks,
  MessageSquare,
  MinusCircle,
  Package,
  Rocket,
  RotateCcw,
} from 'lucide-react';
import { Badge, Button, Card } from '@/components/ui';
import {
  ApiError,
  roleOnboardingApi,
  type OnboardingStepStatus,
  type RoleOnboardingStateResponse,
  type RoleOnboardingStepId,
} from '@/lib/api-client';
import { useCounterShell } from './CounterShell';

function roleTitle(roleCode: string): string {
  switch (roleCode) {
    case 'SERVICE_ADVISOR':
      return 'Service Advisor Desk Checklist';
    case 'PARTS_MANAGER':
      return 'Parts Manager Stockroom & PO Checklist';
    case 'BOOKKEEPER':
      return 'Bookkeeper Accounting & Tax Checklist';
    default:
      return 'Role Setup Checklist';
  }
}

function roleCompleteDestination(roleCode: string): string {
  switch (roleCode) {
    case 'PARTS_MANAGER':
      return '/counter/parts';
    case 'BOOKKEEPER':
      return '/counter/reports';
    default:
      return '/counter';
  }
}

function stepStatusDisplay(status: OnboardingStepStatus): {
  label: string;
  variant: 'pass' | 'accent' | 'neutral';
} {
  switch (status) {
    case 'COMPLETED':
      return { label: 'Done', variant: 'pass' };
    case 'SKIPPED':
      return { label: 'Skipped', variant: 'neutral' };
    case 'IN_PROGRESS':
      return { label: 'Current', variant: 'accent' };
    default:
      return { label: 'Pending', variant: 'neutral' };
  }
}

export function RoleOnboardingWizard() {
  const router = useRouter();
  const { uiMode, setUiMode } = useCounterShell();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const userNavigatedRef = useRef(false);

  const [state, setState] = useState<RoleOnboardingStateResponse | null>(null);
  const [currentStep, setCurrentStep] = useState<RoleOnboardingStepId>('advisor_desk_setup');
  const [mobileStepsOpen, setMobileStepsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadRoleOnboarding = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await roleOnboardingApi.getMe();
      setState(res);
      setCurrentStep(res.current_step);
      if (
        res.preferences &&
        (res.preferences.ui_mode === 'simple' || res.preferences.ui_mode === 'pro')
      ) {
        setUiMode(res.preferences.ui_mode);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load role setup checklist.',
      );
    } finally {
      setLoading(false);
    }
  }, [setUiMode]);

  useEffect(() => {
    void loadRoleOnboarding();
  }, [loadRoleOnboarding]);

  useEffect(() => {
    if (userNavigatedRef.current) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [currentStep]);

  const stepIds = useMemo(
    () => (state?.steps ?? []).map((s) => s.step_id),
    [state],
  );
  const currentIdx = Math.max(0, stepIds.indexOf(currentStep));
  const activeStepSummary = useMemo(
    () =>
      state?.steps.find((s) => s.step_id === currentStep) ?? {
        step_id: currentStep,
        title: 'Setup Step',
        description: '',
        estimated_seconds: 60,
        required: false,
        status: 'IN_PROGRESS' as OnboardingStepStatus,
        auto_detected: false,
        auto_signals: [],
        manually_completed: false,
        skipped: false,
      },
    [state, currentStep],
  );

  function goToStep(stepId: RoleOnboardingStepId) {
    userNavigatedRef.current = true;
    setCurrentStep(stepId);
    setMobileStepsOpen(false);
    setErrorMsg(null);
  }

  async function handleSaveAndContinue() {
    if (!state) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextStep =
        stepIds[Math.min(stepIds.length - 1, currentIdx + 1)] ?? currentStep;
      const updated = await roleOnboardingApi.updateMe({
        mark_completed: [currentStep],
        current_step: nextStep,
        ...(state.role_code === 'SERVICE_ADVISOR'
          ? { preferences: { ui_mode: uiMode } }
          : {}),
      });
      setState(updated);
      userNavigatedRef.current = true;
      setCurrentStep(nextStep);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to save step progress.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSkipStep() {
    if (!state) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextStep =
        stepIds[Math.min(stepIds.length - 1, currentIdx + 1)] ?? currentStep;
      const updated = await roleOnboardingApi.updateMe({
        mark_skipped: [currentStep],
        current_step: nextStep,
      });
      setState(updated);
      userNavigatedRef.current = true;
      setCurrentStep(nextStep);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to skip step.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleComplete() {
    if (!state) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await roleOnboardingApi.completeMe();
      router.push(roleCompleteDestination(state.role_code));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to complete setup.',
      );
      setBusy(false);
    }
  }

  async function handleReset() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await roleOnboardingApi.resetMe();
      setState(res);
      userNavigatedRef.current = true;
      setCurrentStep(res.current_step);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to reset checklist.',
      );
    } finally {
      setBusy(false);
    }
  }

  const isFinalStep = stepIds.length > 0 && currentIdx === stepIds.length - 1;
  const signals = state?.signals;

  return (
    <div
      data-testid="z62-role-onboarding-wizard"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <ListChecks
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <span>{roleTitle(state?.role_code ?? '')}</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Role-tailored 5-step quick-start synced automatically to your shop workspace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="accent" size="md" mono className="tabular-nums">
            {state
              ? `${state.progress_done} / ${state.progress_total} Ready (${state.progress_pct}%)`
              : 'Loading...'}
          </Badge>
          {state?.is_complete && (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              loading={busy}
              onClick={() => void handleReset()}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="role-onboarding-reset-btn"
            >
              Re-run Checklist
            </Button>
          )}
          <Link
            href="/counter"
            className="min-h-[36px] px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Counter</span>
          </Link>
        </div>
      </div>

      {/* Tablet / Narrow Mobile Step Drawer Toggle */}
      <div className="lg:hidden sticky top-0 z-20 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-bold text-[var(--text-primary)] tabular-nums truncate">
              Step {currentIdx + 1} of {Math.max(1, stepIds.length)} ·{' '}
              {state?.progress_pct ?? 0}%
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate">
              {activeStepSummary.title}
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="md"
            aria-expanded={mobileStepsOpen}
            onClick={() => setMobileStepsOpen((p) => !p)}
            data-testid="role-onboarding-mobile-steps-toggle"
            className="min-h-[48px] shrink-0"
          >
            All Steps
          </Button>
        </div>

        {mobileStepsOpen && (
          <nav aria-label="Role onboarding steps mobile">
            <ol className="flex flex-col gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
              {(state?.steps ?? []).map((step, idx) => {
                const isCurrent = step.step_id === currentStep;
                const badgeInfo = stepStatusDisplay(
                  isCurrent && step.status === 'PENDING'
                    ? 'IN_PROGRESS'
                    : step.status,
                );
                return (
                  <li key={step.step_id}>
                    <button
                      type="button"
                      aria-current={isCurrent ? 'step' : undefined}
                      onClick={() => goToStep(step.step_id)}
                      className={[
                        'w-full min-h-[44px] px-3 py-2 rounded-md border text-left flex items-center justify-between gap-2 cursor-pointer',
                        isCurrent
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                      ].join(' ')}
                    >
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        {idx + 1}. {step.title}
                      </span>
                      <Badge variant={badgeInfo.variant} size="sm" mono>
                        {badgeInfo.label}
                      </Badge>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        )}
      </div>

      {/* Master-Detail Desktop + Workspace */}
      <div className="flex flex-col lg:flex-row gap-4 items-start min-w-0">
        <aside className="hidden lg:block w-[280px] shrink-0 sticky top-4">
          <Card density="compact" padding="sm">
            <nav aria-label="Role onboarding steps">
              <ol className="flex flex-col gap-1.5">
                {(state?.steps ?? []).map((step, idx) => {
                  const isCurrent = step.step_id === currentStep;
                  const displayStatus: OnboardingStepStatus =
                    step.status === 'COMPLETED'
                      ? 'COMPLETED'
                      : step.status === 'SKIPPED'
                        ? 'SKIPPED'
                        : isCurrent
                          ? 'IN_PROGRESS'
                          : step.status;
                  const pill = stepStatusDisplay(displayStatus);

                  return (
                    <li key={step.step_id}>
                      <button
                        type="button"
                        aria-current={isCurrent ? 'step' : undefined}
                        data-testid={`role-onboarding-step-nav-${step.step_id}`}
                        onClick={() => goToStep(step.step_id)}
                        className={[
                          'w-full rounded-lg border px-2.5 py-2 text-left flex items-start justify-between gap-2 cursor-pointer transition-colors',
                          isCurrent
                            ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                        ].join(' ')}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          {displayStatus === 'COMPLETED' ? (
                            <CheckCircle2
                              className="h-4 w-4 text-[var(--pass-fg)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : displayStatus === 'SKIPPED' ? (
                            <MinusCircle
                              className="h-4 w-4 text-[var(--text-muted)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : (
                            <Circle
                              className="h-4 w-4 text-[var(--accent-primary)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[var(--text-primary)] leading-snug">
                              {idx + 1}. {step.title}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              ~{Math.max(1, Math.round(step.estimated_seconds / 60))} min
                            </div>
                          </div>
                        </div>

                        <Badge variant={pill.variant} size="sm" mono className="shrink-0">
                          {pill.label}
                        </Badge>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </Card>
        </aside>

        <div className="flex-1 min-w-0 w-full flex flex-col gap-3">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
            >
              {errorMsg}
            </div>
          )}

          <Card density="compact" padding="md" className="flex flex-col gap-4 min-w-0">
            <div className="border-b border-[var(--border-subtle)] pb-2.5 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                  Step {currentIdx + 1} of {Math.max(1, stepIds.length)}
                </div>
                <h2
                  ref={headingRef}
                  tabIndex={-1}
                  data-testid="role-onboarding-step-heading"
                  className="text-base sm:text-lg font-bold text-[var(--text-primary)] outline-none"
                >
                  {activeStepSummary.title}
                </h2>
                {activeStepSummary.description && (
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {activeStepSummary.description}
                  </p>
                )}
              </div>
              {activeStepSummary.auto_signals.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {activeStepSummary.auto_signals.map((sig, i) => (
                    <Badge key={i} variant="pass" size="sm">
                      {sig}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {loading && !state ? (
              <div className="h-36 rounded bg-[var(--bg-surface-alt)] animate-pulse" />
            ) : (
              <>
                {/* SERVICE_ADVISOR WORKSPACE */}
                {signals?.role_code === 'SERVICE_ADVISOR' && (
                  <div className="flex flex-col gap-3 text-xs">
                    {currentStep === 'advisor_desk_setup' && (
                      <div className="flex flex-col gap-3">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="font-bold text-[var(--text-primary)]">
                              Counter UI Density Mode
                            </div>
                            <div className="text-[var(--text-secondary)]">
                              Choose Simple Mode for clean guidance or Pro Mode to reveal F9/F10 &amp; Command Palette power shortcuts.
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="md"
                              variant={uiMode === 'simple' ? 'primary' : 'secondary'}
                              onClick={() => setUiMode('simple')}
                              data-testid="advisor-uimode-simple-btn"
                            >
                              Simple Mode
                            </Button>
                            <Button
                              type="button"
                              size="md"
                              variant={uiMode === 'pro' ? 'primary' : 'secondary'}
                              onClick={() => setUiMode('pro')}
                              data-testid="advisor-uimode-pro-btn"
                            >
                              Pro Mode (F9/F10/⌘K)
                            </Button>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 tabular-nums">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Active Service Bays: <strong>{signals.bay_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Business Hours:{' '}
                            <strong>{signals.has_business_hours ? 'Configured' : 'Pending'}</strong>
                          </div>
                        </div>
                      </div>
                    )}

                    {currentStep === 'advisor_intake_vin' && (
                      <div className="flex flex-col gap-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 tabular-nums">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Shop Repair Orders: <strong>{signals.repair_orders_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Customers on File: <strong>{signals.customers_count}</strong>
                          </div>
                        </div>
                        <Link
                          href="/counter/intake"
                          className="font-semibold text-[var(--accent-primary)] hover:underline"
                        >
                          Practice 30-Second VIN Check-In (/counter/intake) →
                        </Link>
                      </div>
                    )}

                    {currentStep === 'advisor_estimates_bar' && (
                      <div className="flex flex-col gap-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 tabular-nums">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Canned Jobs Ready: <strong>{signals.canned_jobs_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Compliance Profile:{' '}
                            <strong className="mono-code">{signals.compliance_profile}</strong>
                          </div>
                        </div>
                        <Link
                          href="/counter"
                          className="font-semibold text-[var(--accent-primary)] hover:underline"
                        >
                          Open Cars in Shop Dispatch Board →
                        </Link>
                      </div>
                    )}

                    {currentStep === 'advisor_comms_approvals' && (
                      <div className="flex flex-col gap-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 tabular-nums">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Twilio BYO SMS:{' '}
                            <strong>{signals.twilio_configured ? 'Connected' : 'Native sms: Fallback Ready'}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Customer Messages Logged: <strong>{signals.inbox_messages_count}</strong>
                          </div>
                        </div>
                        <Link
                          href="/counter/inbox"
                          className="font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                        >
                          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Open Two-Way SMS Inbox →</span>
                        </Link>
                      </div>
                    )}

                    {currentStep === 'advisor_ready' && (
                      <div className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 font-semibold">
                        Service Advisor desk ready! Launch Dispatch to write ROs, send digital approvals, and manage bay workflow.
                      </div>
                    )}
                  </div>
                )}

                {/* PARTS_MANAGER WORKSPACE */}
                {signals?.role_code === 'PARTS_MANAGER' && (
                  <div className="flex flex-col gap-3 text-xs">
                    {currentStep === 'parts_catalog_bins' && (
                      <div className="flex flex-col gap-2.5 tabular-nums">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Stockroom SKUs: <strong>{signals.inventory_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Low-Stock Alerts: <strong>{signals.low_stock_count}</strong>
                          </div>
                        </div>
                        <Link
                          href="/counter/inventory"
                          className="font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                        >
                          <Boxes className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Open Stockroom Inventory &amp; Tires →</span>
                        </Link>
                      </div>
                    )}

                    {currentStep === 'parts_vendors_punchout' && (
                      <div className="flex flex-col gap-2.5 tabular-nums">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Parts Vendors: <strong>{signals.vendors_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Wholesale Punchout:{' '}
                            <strong>
                              {signals.wholesale_parts_configured ? 'Connected' : 'Optional'}
                            </strong>
                          </div>
                        </div>
                        <Link
                          href="/counter/parts"
                          className="font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                        >
                          <Package className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Manage Vendors &amp; Procurement →</span>
                        </Link>
                      </div>
                    )}

                    {currentStep === 'parts_po_receiving' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 tabular-nums">
                        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                          Open POs: <strong>{signals.open_po_count}</strong>
                        </div>
                        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                          Received / Billed POs: <strong>{signals.received_po_count}</strong>
                        </div>
                      </div>
                    )}

                    {currentStep === 'parts_cores_returns' && (
                      <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 tabular-nums">
                        Open Core Returns Ledger Items:{' '}
                        <strong>{signals.open_core_returns_count}</strong>
                      </div>
                    )}

                    {currentStep === 'parts_ready' && (
                      <div className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 font-semibold">
                        Parts desk configured! Jump into Parts &amp; Orders to stage vendor POs, receive shipments, and reconcile cores.
                      </div>
                    )}
                  </div>
                )}

                {/* BOOKKEEPER WORKSPACE */}
                {signals?.role_code === 'BOOKKEEPER' && (
                  <div className="flex flex-col gap-3 text-xs">
                    {currentStep === 'bookkeeper_tax_tenders' && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 tabular-nums">
                        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                          Tax Rate:{' '}
                          <strong>{(signals.tax_rate_ppm / 10_000).toFixed(3)}%</strong>
                        </div>
                        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                          Parts Taxable:{' '}
                          <strong>{signals.parts_taxable ? 'Yes' : 'No'}</strong>
                        </div>
                        <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                          Labor Taxable:{' '}
                          <strong>{signals.repair_labor_taxable ? 'Yes' : 'Exempt'}</strong>
                        </div>
                      </div>
                    )}

                    {currentStep === 'bookkeeper_qbo_status' && (
                      <div className="flex flex-col gap-2.5 tabular-nums">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            QuickBooks Online:{' '}
                            <strong>
                              {signals.qbo_connected ? 'Connected' : 'Not Connected'}
                            </strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            COA Slots Mapped:{' '}
                            <strong>{signals.qbo_coa_mapped_count} / 8</strong>
                          </div>
                        </div>
                        <Link
                          href="/counter/reports"
                          className="font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                        >
                          <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Review QuickBooks Sync Ledger in Reports →</span>
                        </Link>
                      </div>
                    )}

                    {currentStep === 'bookkeeper_exports' && (
                      <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
                        <div className="font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                          <FileDown className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                          <span>1-Click Free Accounting Exports (Left Sidebar)</span>
                        </div>
                        <p className="text-[var(--text-secondary)]">
                          OpenMechanic never locks financial data behind paid tiers. Download QuickBooks Desktop IIF, Excel CSV, or full JSON Backup anytime from the sidebar Exports menu.
                        </p>
                      </div>
                    )}

                    {currentStep === 'bookkeeper_reports' && (
                      <div className="flex flex-col gap-2.5 tabular-nums">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Invoices: <strong>{signals.invoices_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Payments Recorded: <strong>{signals.payments_count}</strong>
                          </div>
                          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
                            Open Fleet A/R: <strong>{signals.fleet_ar_open_count}</strong>
                          </div>
                        </div>
                        <Link
                          href="/counter/reports"
                          className="font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                        >
                          <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Open Money &amp; Reports →</span>
                        </Link>
                      </div>
                    )}

                    {currentStep === 'bookkeeper_ready' && (
                      <div className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 font-semibold">
                        Bookkeeping desk ready! Launch Money &amp; Reports to verify sales tax, Fleet A/R aging, and QuickBooks sync batches.
                      </div>
                    )}
                  </div>
                )}

                {/* Role Review Summary Cards */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5 text-xs">
                  <div className="font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
                    <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>5-Step Role Checklist Progress</span>
                  </div>
                  {(state?.steps ?? []).map((s, idx) => {
                    const pill = stepStatusDisplay(s.status);
                    return (
                      <div
                        key={s.step_id}
                        className="flex items-center justify-between gap-2 py-1 border-b border-[var(--border-subtle)] last:border-b-0"
                      >
                        <span className="truncate">
                          {idx + 1}. {s.title}
                        </span>
                        <Badge variant={pill.variant} size="sm" mono>
                          {pill.label}
                        </Badge>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* Shared Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
              <Button
                type="button"
                variant="secondary"
                size="md"
                disabled={currentIdx <= 0 || busy}
                onClick={() =>
                  goToStep(stepIds[Math.max(0, currentIdx - 1)] ?? currentStep)
                }
                leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                data-testid="role-onboarding-back-btn"
              >
                Back
              </Button>

              <div className="flex flex-wrap items-center gap-2">
                {!isFinalStep && currentIdx >= 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="md"
                    disabled={busy}
                    onClick={() => void handleSkipStep()}
                    data-testid="role-onboarding-skip-btn"
                  >
                    Skip for now
                  </Button>
                )}

                {isFinalStep ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    loading={busy}
                    onClick={() => void handleComplete()}
                    leftIcon={<Rocket className="h-4 w-4" aria-hidden="true" />}
                    data-testid="role-onboarding-complete-btn"
                  >
                    Complete Setup
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    loading={busy}
                    onClick={() => void handleSaveAndContinue()}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    data-testid="role-onboarding-next-btn"
                  >
                    Save &amp; Continue
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
