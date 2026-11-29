'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Camera,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  MinusCircle,
  Rocket,
  RotateCcw,
  ScanBarcode,
  Wrench,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  VinBarcodeScannerModal,
} from '@/components/ui';
import {
  ApiError,
  roleOnboardingApi,
  type OnboardingStepStatus,
  type RoleOnboardingStateResponse,
  type RoleOnboardingStepId,
} from '@/lib/api-client';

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

export default function BayOnboardingPage() {
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const userNavigatedRef = useRef(false);

  const [state, setState] = useState<RoleOnboardingStateResponse | null>(null);
  const [currentStep, setCurrentStep] = useState<RoleOnboardingStepId>('tech_bay_queue');
  const [mobileStepsOpen, setMobileStepsOpen] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [testedVin, setTestedVin] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await roleOnboardingApi.getMe();
      setState(res);
      setCurrentStep(res.current_step);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Bay Technician Onboarding Wizard.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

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
        title: 'Bay Setup',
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

  async function handleMarkScannerReady(detectedVin?: string) {
    setBusy(true);
    setErrorMsg(null);
    try {
      if (detectedVin) setTestedVin(detectedVin);
      const updated = await roleOnboardingApi.updateMe({
        preferences: { camera_tested: true },
        mark_completed: ['tech_vin_camera'],
      });
      setState(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to save camera readiness.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteBay() {
    setBusy(true);
    setErrorMsg(null);
    try {
      await roleOnboardingApi.completeMe();
      router.push('/bay');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to complete Bay setup.',
      );
      setBusy(false);
    }
  }

  async function handleResetBay() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await roleOnboardingApi.resetMe();
      setState(res);
      userNavigatedRef.current = true;
      setCurrentStep(res.current_step);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Unable to reset Bay guide.',
      );
    } finally {
      setBusy(false);
    }
  }

  const isFinalStep = stepIds.length > 0 && currentIdx === stepIds.length - 1;
  const techSignals =
    state?.signals.role_code === 'TECH' ? state.signals : null;

  return (
    <div
      data-testid="z62-bay-onboarding-wizard"
      className="flex flex-col gap-4 pb-8 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Wrench
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <span>Bay Technician 5-Step Quick-Start</span>
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
            Glove-friendly setup for your bay queue, lift-bay offline DVI, VIN barcode scanner, and repair manuals.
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
              size="touch"
              loading={busy}
              onClick={() => void handleResetBay()}
              leftIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
              data-testid="bay-onboarding-reset-btn"
            >
              Re-run Guide
            </Button>
          )}
          <Link
            href="/bay"
            className="min-h-[48px] px-4 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-sm font-bold text-[var(--text-primary)] inline-flex items-center gap-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back to Bay Queue</span>
          </Link>
        </div>
      </div>

      {/* Mobile / Tablet Sticky Drawer */}
      <div className="lg:hidden sticky top-0 z-20 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-bold text-[var(--text-primary)] tabular-nums truncate">
              Step {currentIdx + 1} of {Math.max(1, stepIds.length)} ·{' '}
              {state?.progress_pct ?? 0}%
            </div>
            <div className="text-sm font-bold text-[var(--text-secondary)] truncate">
              {activeStepSummary.title}
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="touch"
            aria-expanded={mobileStepsOpen}
            onClick={() => setMobileStepsOpen((p) => !p)}
            data-testid="bay-onboarding-mobile-steps-toggle"
          >
            All Steps
          </Button>
        </div>

        {mobileStepsOpen && (
          <nav aria-label="Bay onboarding steps mobile">
            <ol className="flex flex-col gap-2 pt-2 border-t-2 border-[var(--border-subtle)]">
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
                        'w-full min-h-[48px] px-3 py-2 rounded-lg border-2 text-left flex items-center justify-between gap-2 cursor-pointer',
                        isCurrent
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                      ].join(' ')}
                    >
                      <span className="text-sm font-bold text-[var(--text-primary)] truncate">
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

      <div
        data-testid="z62-bay-onboarding"
        className="flex flex-col lg:flex-row gap-4 items-start min-w-0"
      >
        <aside className="hidden lg:block w-[290px] shrink-0 sticky top-4">
          <Card density="touch" padding="sm">
            <nav aria-label="Bay onboarding steps">
              <ol className="flex flex-col gap-2">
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
                        data-testid={`bay-onboarding-step-nav-${step.step_id}`}
                        onClick={() => goToStep(step.step_id)}
                        className={[
                          'w-full min-h-[52px] rounded-xl border-2 px-3 py-2 text-left flex items-start justify-between gap-2 cursor-pointer transition-colors',
                          isCurrent
                            ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                        ].join(' ')}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          {displayStatus === 'COMPLETED' ? (
                            <CheckCircle2
                              className="h-5 w-5 text-[var(--pass-fg)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : displayStatus === 'SKIPPED' ? (
                            <MinusCircle
                              className="h-5 w-5 text-[var(--text-muted)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : (
                            <Circle
                              className="h-5 w-5 text-[var(--accent-primary)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                          <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] leading-snug">
                            {idx + 1}. {step.title}
                          </span>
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
              className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-sm font-semibold"
            >
              {errorMsg}
            </div>
          )}

          <Card density="touch" padding="md" className="flex flex-col gap-4 min-w-0">
            <div className="border-b-2 border-[var(--border-subtle)] pb-3 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                  Step {currentIdx + 1} of {Math.max(1, stepIds.length)}
                </div>
                <h2
                  ref={headingRef}
                  tabIndex={-1}
                  data-testid="bay-onboarding-step-heading"
                  className="text-lg sm:text-xl font-bold text-[var(--text-primary)] outline-none"
                >
                  {activeStepSummary.title}
                </h2>
                {activeStepSummary.description && (
                  <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
                    {activeStepSummary.description}
                  </p>
                )}
              </div>
              {activeStepSummary.auto_signals.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeStepSummary.auto_signals.map((sig, i) => (
                    <Badge key={i} variant="pass" size="md">
                      {sig}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {loading && !state ? (
              <div className="h-36 rounded-xl bg-[var(--bg-surface-alt)] animate-pulse" />
            ) : (
              <>
                {currentStep === 'tech_bay_queue' && (
                  <div className="flex flex-col gap-3 text-sm">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
                      <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                        <div className="text-xs text-[var(--text-muted)]">Shop Bays</div>
                        <div className="text-lg font-bold">
                          {techSignals?.bay_count ?? 0}
                        </div>
                      </div>
                      <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                        <div className="text-xs text-[var(--text-muted)]">
                          Assigned Bay ROs
                        </div>
                        <div className="text-lg font-bold">
                          {techSignals?.assigned_ro_count ?? 0}
                        </div>
                      </div>
                      <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3">
                        <div className="text-xs text-[var(--text-muted)]">
                          Job Timer Mutex
                        </div>
                        <div className="text-lg font-bold">
                          {techSignals?.active_timer_running ? 'Clocked In' : 'Idle'}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border-2 border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs sm:text-sm text-[var(--text-secondary)]">
                      Use <strong>Switch Timer Here</strong> inside your Bay Queue to clock onto a single active job (mutex-enforced) and check{' '}
                      <span className="font-bold text-[var(--pass-fg)]">At Counter</span> /{' '}
                      <span className="font-bold text-[var(--monitor-fg)]">Ordered · ETA</span> /{' '}
                      <span className="font-bold text-[var(--urgent-fg)]">Backordered</span> parts readiness before lifting. Flagged flat-rate hours and CA Labor Code § 226.2 pay-period entries appear in Timecard &amp; Flags.
                    </div>
                  </div>
                )}

                {currentStep === 'tech_dvi_offline' && (
                  <div className="flex flex-col gap-3 text-sm">
                    <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 tabular-nums">
                      Inspections Recorded by You:{' '}
                      <strong>{techSignals?.dvi_count ?? 0}</strong>
                    </div>
                    <div className="rounded-xl border-2 border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs sm:text-sm text-[var(--text-secondary)]">
                      Inside any assigned vehicle&apos;s DVI, 60px{' '}
                      <strong className="text-[var(--pass-fg)]">PASS</strong> /{' '}
                      <strong className="text-[var(--monitor-fg)]">MONITOR</strong> /{' '}
                      <strong className="text-[var(--urgent-fg)]">URGENT</strong>{' '}
                      buttons, photo markup annotations, and OBD-II DTC capture automatically queue offline in the top Outbox Bar when deep under a lift and sync seamlessly once Wi-Fi returns.
                    </div>
                  </div>
                )}

                {currentStep === 'tech_vin_camera' && (
                  <div className="flex flex-col gap-3 text-sm">
                    <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-bold text-[var(--text-primary)] flex items-center gap-2">
                          <Camera className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
                          <span>Camera &amp; Code 39 VIN Barcode Test</span>
                        </div>
                        <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
                          Verify door-jamb / windshield VIN scanning or USB keyboard-wedge barcode input.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="primary"
                          size="touch"
                          onClick={() => setScannerOpen(true)}
                          leftIcon={<ScanBarcode className="h-5 w-5" aria-hidden="true" />}
                          data-testid="bay-onboarding-test-camera-btn"
                        >
                          Test VIN Scanner
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="touch"
                          loading={busy}
                          onClick={() => void handleMarkScannerReady()}
                          data-testid="bay-onboarding-mark-camera-btn"
                        >
                          Mark Scanner Ready
                        </Button>
                      </div>
                    </div>

                    {(testedVin || state?.preferences?.camera_tested === true) && (
                      <div
                        role="status"
                        data-testid="bay-onboarding-camera-ready-badge"
                        className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3.5 py-2.5 text-sm font-bold"
                      >
                        VIN Scanner Ready{testedVin ? ` · Last VIN decoded: ${testedVin}` : ''}
                      </div>
                    )}
                  </div>
                )}

                {currentStep === 'tech_repair_info' && (
                  <div className="flex flex-col gap-3 text-sm">
                    <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 tabular-nums">
                      Shop FSM Manuals Indexed:{' '}
                      <strong>{techSignals?.fsm_documents_count ?? 0}</strong>
                    </div>
                    <div className="rounded-xl border-2 border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
                      <span className="text-[var(--text-secondary)]">
                        Launch interactive SVG wiring diagrams, step-by-step torque tables, NHTSA recalls/TSBs, and DTC diagnostic trees from any RO or the Repair Info Engine.
                      </span>
                      <Link
                        href="/counter/repair-info"
                        className="font-bold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                      >
                        <BookOpen className="h-4 w-4" aria-hidden="true" />
                        <span>Open Repair Info Engine →</span>
                      </Link>
                    </div>
                  </div>
                )}

                {currentStep === 'tech_ready' && (
                  <div className="flex flex-col gap-3">
                    <div className="rounded-xl border-2 border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-sm">
                      <div className="font-bold text-[var(--text-secondary)] flex items-center gap-1.5">
                        <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                        <span>Bay Setup Checklist Summary</span>
                      </div>
                      {(state?.steps ?? []).map((s, idx) => {
                        const pill = stepStatusDisplay(s.status);
                        return (
                          <div
                            key={s.step_id}
                            className="flex items-center justify-between gap-2 py-1 border-b border-[var(--border-subtle)] last:border-b-0"
                          >
                            <span className="truncate font-semibold">
                              {idx + 1}. {s.title}
                            </span>
                            <Badge variant={pill.variant} size="sm" mono>
                              {pill.label}
                            </Badge>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Footer Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t-2 border-[var(--border-subtle)]">
              <Button
                type="button"
                variant="secondary"
                size="touch"
                disabled={currentIdx <= 0 || busy}
                onClick={() =>
                  goToStep(stepIds[Math.max(0, currentIdx - 1)] ?? currentStep)
                }
                leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                data-testid="bay-onboarding-back-btn"
              >
                Back
              </Button>

              <div className="flex flex-wrap items-center gap-2">
                {!isFinalStep && currentIdx >= 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="touch"
                    disabled={busy}
                    onClick={() => void handleSkipStep()}
                    data-testid="bay-onboarding-skip-btn"
                  >
                    Skip for now
                  </Button>
                )}

                {isFinalStep ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="touch-lg"
                    loading={busy}
                    onClick={() => void handleCompleteBay()}
                    leftIcon={<Rocket className="h-5 w-5" aria-hidden="true" />}
                    data-testid="bay-onboarding-complete-btn"
                  >
                    Complete Bay Setup &amp; Return to Queue
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="touch-lg"
                    loading={busy}
                    onClick={() => void handleSaveAndContinue()}
                    rightIcon={<ArrowRight className="h-5 w-5" aria-hidden="true" />}
                    data-testid="bay-onboarding-next-btn"
                  >
                    Save &amp; Continue
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>

      <VinBarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onVinDetected={(vin) => {
          setScannerOpen(false);
          void handleMarkScannerReady(vin);
        }}
      />
    </div>
  );
}
