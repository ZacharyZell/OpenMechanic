'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  CalendarCheck,
  CheckCircle2,
  Circle,
  Compass,
  MinusCircle,
  Rocket,
  RotateCcw,
  Smartphone,
  Stethoscope,
} from 'lucide-react';
import type {
  DriverOnboardingLocalState,
  DriverOnboardingStepId,
  ShopAmenity,
} from '@openmechanic/contracts';
import {
  Badge,
  Button,
  Card,
  DriverAppShell,
  Input,
  ThemeToggle,
} from '@/components/ui';
import {
  SHOP_AMENITY_LABELS,
  SHOP_AMENITY_VALUES,
} from '@/components/drivers/driver-constants';
import {
  DRIVER_STEP_IDS,
  completeDriverOnboarding,
  loadDriverOnboardingState,
  markDriverStepCompleted,
  resetDriverOnboarding,
  saveDriverOnboardingState,
  skipDriverStep,
} from '@/lib/driver-onboarding';

const DRIVER_STEPS: Array<{
  id: DriverOnboardingStepId;
  title: string;
  description: string;
}> = [
  {
    id: 'find_shop',
    title: 'Find Your Trusted Local Shop',
    description:
      'Filter verified independent repair shops by city, ZIP code, EV/hybrid readiness, and amenities without creating an account.',
  },
  {
    id: 'virtual_estimate',
    title: 'Preview Transparent Good / Better / Best Ranges',
    description:
      'Enter your VIN or vehicle, check open safety recalls, and explore non-binding ballpark labor + parts tiers before booking.',
  },
  {
    id: 'book_and_approve',
    title: 'Book Appointments & Approve Digital Inspections',
    description:
      'Pick an appointment window and review mechanic inspection photos, measurements, and line-item totals straight from text-message links.',
  },
  {
    id: 'pwa_install',
    title: 'Install Drivers Companion & Glare Mode',
    description:
      'Switch between Daylight and Under-Lift Dark themes and pin OpenMechanic Drivers to your phone home screen.',
  },
];

export default function DriversOnboardingPage() {
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const userNavigatedRef = useRef(false);

  const [state, setState] = useState<DriverOnboardingLocalState | null>(null);
  const [cityOrZip, setCityOrZip] = useState('');
  const [selectedAmenities, setSelectedAmenities] = useState<ShopAmenity[]>([]);
  const [mobileStepsOpen, setMobileStepsOpen] = useState(false);

  useEffect(() => {
    const loaded = loadDriverOnboardingState();
    setState(loaded);
    setCityOrZip(loaded.preferences.preferred_city_or_zip ?? '');
    setSelectedAmenities(loaded.preferences.preferred_amenities ?? []);
  }, []);

  const currentStep = state?.current_step ?? 'find_shop';
  const currentIdx = DRIVER_STEP_IDS.indexOf(currentStep);

  useEffect(() => {
    if (userNavigatedRef.current) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [currentStep]);

  function selectStep(stepId: DriverOnboardingStepId) {
    if (!state) return;
    userNavigatedRef.current = true;
    setMobileStepsOpen(false);
    setState(saveDriverOnboardingState({ ...state, current_step: stepId }));
  }

  function toggleAmenity(am: ShopAmenity) {
    setSelectedAmenities((prev) =>
      prev.includes(am) ? prev.filter((a) => a !== am) : [...prev, am],
    );
  }

  function handleSaveAndContinue() {
    if (!state) return;
    const saved = saveDriverOnboardingState({
      ...state,
      preferences: {
        ...(cityOrZip.trim() ? { preferred_city_or_zip: cityOrZip.trim() } : {}),
        ...(selectedAmenities.length > 0
          ? { preferred_amenities: selectedAmenities }
          : {}),
      },
    });
    const nextStep =
      DRIVER_STEP_IDS[Math.min(DRIVER_STEP_IDS.length - 1, currentIdx + 1)]!;
    userNavigatedRef.current = true;
    setState(markDriverStepCompleted(saved.current_step, nextStep));
  }

  function handleSkip() {
    const nextStep =
      DRIVER_STEP_IDS[Math.min(DRIVER_STEP_IDS.length - 1, currentIdx + 1)]!;
    userNavigatedRef.current = true;
    setState(skipDriverStep(currentStep, nextStep));
  }

  function handleFinish() {
    completeDriverOnboarding();
    router.push('/drivers');
  }

  const activeMeta = DRIVER_STEPS[Math.max(0, currentIdx)] ?? DRIVER_STEPS[0]!;
  const doneCount = state
    ? new Set([...state.completed_steps, ...state.skipped_steps]).size
    : 0;

  return (
    <DriverAppShell activeTab="directory">
      <div
        data-testid="z62-driver-onboarding-wizard"
        className="flex flex-col gap-4 min-w-0 overflow-x-clip"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
              <Compass
                className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
                aria-hidden="true"
              />
              <span>Driver Companion Quick-Start (Zero Login Required)</span>
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Private client-side guide saved locally on your device — zero account or personal contact details needed.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent" size="md" mono className="tabular-nums">
              {doneCount} / 4 Ready
            </Badge>
            {state?.completed_at && (
              <Button
                type="button"
                variant="secondary"
                size="touch"
                onClick={() => setState(resetDriverOnboarding())}
                leftIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
              >
                Re-open Guide
              </Button>
            )}
            <Link
              href="/drivers"
              className="min-h-[44px] px-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs sm:text-sm font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Find Shops</span>
            </Link>
          </div>
        </div>

        {/* Mobile Sticky Stepper */}
        <div className="lg:hidden sticky top-[60px] z-20 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold text-[var(--text-primary)] tabular-nums">
                Step {currentIdx + 1} of 4
              </div>
              <div className="text-xs text-[var(--text-secondary)] truncate">
                {activeMeta.title}
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              aria-expanded={mobileStepsOpen}
              onClick={() => setMobileStepsOpen((p) => !p)}
              data-testid="driver-onboarding-mobile-steps-toggle"
            >
              All Steps
            </Button>
          </div>

          {mobileStepsOpen && (
            <nav aria-label="Driver onboarding steps mobile">
              <ol className="flex flex-col gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
                {DRIVER_STEPS.map((step, idx) => {
                  const isCurrent = step.id === currentStep;
                  const isDone = state?.completed_steps.includes(step.id);
                  const isSkipped = state?.skipped_steps.includes(step.id);
                  return (
                    <li key={step.id}>
                      <button
                        type="button"
                        aria-current={isCurrent ? 'step' : undefined}
                        onClick={() => selectStep(step.id)}
                        className={[
                          'w-full min-h-[44px] px-3 py-2 rounded-lg border text-left flex items-center justify-between gap-2 cursor-pointer',
                          isCurrent
                            ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                        ].join(' ')}
                      >
                        <span className="text-xs font-bold truncate">
                          {idx + 1}. {step.title}
                        </span>
                        <Badge
                          variant={isDone ? 'pass' : isCurrent ? 'accent' : 'neutral'}
                          size="sm"
                          mono
                        >
                          {isDone
                            ? 'Done'
                            : isSkipped
                              ? 'Skipped'
                              : isCurrent
                                ? 'Current'
                                : 'Pending'}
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
          data-testid="z62-driver-onboarding"
          className="flex flex-col lg:flex-row gap-4 items-start min-w-0"
        >
          <aside className="hidden lg:block w-[280px] shrink-0">
            <Card density="portal" padding="sm">
              <nav aria-label="Driver onboarding steps">
                <ol className="flex flex-col gap-2">
                  {DRIVER_STEPS.map((step, idx) => {
                    const isCurrent = step.id === currentStep;
                    const isDone = state?.completed_steps.includes(step.id);
                    const isSkipped = state?.skipped_steps.includes(step.id);
                    return (
                      <li key={step.id}>
                        <button
                          type="button"
                          aria-current={isCurrent ? 'step' : undefined}
                          data-testid={`driver-onboarding-step-nav-${step.id}`}
                          onClick={() => selectStep(step.id)}
                          className={[
                            'w-full min-h-[48px] rounded-xl border px-3 py-2 text-left flex items-start justify-between gap-2 cursor-pointer transition-colors',
                            isCurrent
                              ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                          ].join(' ')}
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            {isDone ? (
                              <CheckCircle2
                                className="h-4 w-4 text-[var(--pass-fg)] shrink-0 mt-0.5"
                                aria-hidden="true"
                              />
                            ) : isSkipped ? (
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
                            <span className="text-xs font-bold text-[var(--text-primary)] leading-snug">
                              {idx + 1}. {step.title}
                            </span>
                          </div>
                          <Badge
                            variant={isDone ? 'pass' : isCurrent ? 'accent' : 'neutral'}
                            size="sm"
                            mono
                            className="shrink-0"
                          >
                            {isDone
                              ? 'Done'
                              : isSkipped
                                ? 'Skipped'
                                : isCurrent
                                  ? 'Current'
                                  : 'Pending'}
                          </Badge>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </nav>
            </Card>
          </aside>

          <Card
            density="portal"
            padding="md"
            className="flex-1 min-w-0 w-full flex flex-col gap-4"
          >
            <div className="border-b border-[var(--border-subtle)] pb-2.5">
              <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                Step {currentIdx + 1} of 4
              </div>
              <h2
                ref={headingRef}
                tabIndex={-1}
                data-testid="driver-onboarding-step-heading"
                className="text-base sm:text-lg font-bold text-[var(--text-primary)] outline-none"
              >
                {activeMeta.title}
              </h2>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
                {activeMeta.description}
              </p>
            </div>

            {currentStep === 'find_shop' && (
              <div className="flex flex-col gap-3">
                <Input
                  touchSize
                  label="Preferred City or ZIP Code (stored locally only)"
                  placeholder="e.g. Redwood City, CA or 94063"
                  value={cityOrZip}
                  onChange={(e) => setCityOrZip(e.target.value)}
                  data-testid="driver-onboarding-city-input"
                />
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    Preferred Shop Amenities
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {SHOP_AMENITY_VALUES.slice(0, 6).map((am) => {
                      const active = selectedAmenities.includes(am);
                      return (
                        <button
                          key={am}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleAmenity(am)}
                          data-testid={`driver-onboarding-amenity-${am}`}
                          className={[
                            'min-h-[44px] px-3 rounded-lg border text-xs font-semibold cursor-pointer transition-colors',
                            active
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                          ].join(' ')}
                        >
                          {SHOP_AMENITY_LABELS[am]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {currentStep === 'virtual_estimate' && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-2.5 text-xs sm:text-sm">
                <div className="font-bold flex items-center gap-2">
                  <Stethoscope className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                  <span>Free VIN Recall Check &amp; Non-Binding Ballpark Calculator</span>
                </div>
                <p className="text-[var(--text-secondary)]">
                  Enter symptoms or your vehicle VIN to view NHTSA safety recalls and Good / Better / Best parts &amp; labor tiers before booking an appointment.
                </p>
                <Link
                  href="/drivers/diagnose"
                  className="font-bold text-[var(--accent-primary)] hover:underline"
                >
                  Try Virtual Pre-Diagnosis Tool →
                </Link>
              </div>
            )}

            {currentStep === 'book_and_approve' && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-2 text-xs sm:text-sm">
                <div className="font-bold flex items-center gap-2">
                  <CalendarCheck className="h-4 w-4 text-[var(--pass-fg)]" aria-hidden="true" />
                  <span>1-Tap Digital Inspection &amp; Estimate Authorizations</span>
                </div>
                <p className="text-[var(--text-secondary)]">
                  When your car is in a bay, the shop sends a direct link showing annotated inspection photos, tire tread depths, and exact Good/Better/Best totals — zero app login required.
                </p>
              </div>
            )}

            {currentStep === 'pwa_install' && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
                <div className="min-w-0 max-w-lg">
                  <div className="font-bold flex items-center gap-2">
                    <Smartphone className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                    <span>Daylight / Under-Lift Theme &amp; Home Screen Install</span>
                  </div>
                  <p className="text-[var(--text-secondary)] mt-1">
                    Toggle bright Sunlight or dark Under-Lift contrast anytime, or use your mobile browser&apos;s Share / Add to Home Screen option for instant return access.
                  </p>
                </div>
                <ThemeToggle size="touch" compactLabel />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
              <Button
                type="button"
                variant="secondary"
                size="touch"
                disabled={currentIdx <= 0}
                onClick={() =>
                  selectStep(
                    DRIVER_STEP_IDS[Math.max(0, currentIdx - 1)] ?? 'find_shop',
                  )
                }
                leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
              >
                Back
              </Button>

              <div className="flex flex-wrap items-center gap-2">
                {currentIdx < 3 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="touch"
                    onClick={handleSkip}
                  >
                    Skip for now
                  </Button>
                )}

                {currentIdx === 3 ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="touch-lg"
                    onClick={handleFinish}
                    leftIcon={<Rocket className="h-5 w-5" aria-hidden="true" />}
                    data-testid="driver-onboarding-complete-btn"
                  >
                    Done &amp; Browse Local Shops
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="touch-lg"
                    onClick={handleSaveAndContinue}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    data-testid="driver-onboarding-next-btn"
                  >
                    Save &amp; Continue
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </DriverAppShell>
  );
}
