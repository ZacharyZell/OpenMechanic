import type {
  DriverOnboardingLocalState,
  DriverOnboardingStepId,
  ShopAmenity,
} from '@openmechanic/contracts';

export const DRIVER_ONBOARDING_STORAGE_KEY = 'om.driver.onboarding.v1';

export const DRIVER_STEP_IDS = [
  'find_shop',
  'virtual_estimate',
  'book_and_approve',
  'pwa_install',
] as const satisfies readonly DriverOnboardingStepId[];

const ALLOWED_AMENITIES = new Set<string>([
  'WIFI',
  'WAITER_LOUNGE',
  'SHUTTLE',
  'LOANER_CARS',
  'AFTER_HOURS_DROP',
  'WARRANTY_24_24',
  'EV_READY',
  'DIESEL_READY',
  'HYBRID_READY',
  'TIRE_CENTER',
  'ADAS_CALIBRATION',
  'FLEET_SERVICE',
]);

export function createDefaultDriverOnboardingState(): DriverOnboardingLocalState {
  return {
    version: 1,
    current_step: 'find_shop',
    completed_steps: [],
    skipped_steps: [],
    dismissed_at: null,
    completed_at: null,
    preferences: {},
    updated_at: null,
  };
}

function isStepId(val: unknown): val is DriverOnboardingStepId {
  return (
    typeof val === 'string' &&
    (DRIVER_STEP_IDS as readonly string[]).includes(val)
  );
}

function sanitizeDriverState(raw: unknown): DriverOnboardingLocalState {
  const fallback = createDefaultDriverOnboardingState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fallback;
  }
  const obj = raw as Record<string, unknown>;
  const currentStep = isStepId(obj.current_step) ? obj.current_step : 'find_shop';
  const completedSteps = Array.isArray(obj.completed_steps)
    ? Array.from(new Set(obj.completed_steps.filter(isStepId))).slice(0, 4)
    : [];
  const skippedSteps = Array.isArray(obj.skipped_steps)
    ? Array.from(
        new Set(
          obj.skipped_steps.filter(
            (s): s is DriverOnboardingStepId =>
              isStepId(s) && !completedSteps.includes(s),
          ),
        ),
      ).slice(0, 4)
    : [];

  const prefsRaw =
    obj.preferences &&
    typeof obj.preferences === 'object' &&
    !Array.isArray(obj.preferences)
      ? (obj.preferences as Record<string, unknown>)
      : {};
  const cityOrZip =
    typeof prefsRaw.preferred_city_or_zip === 'string'
      ? prefsRaw.preferred_city_or_zip.trim().slice(0, 80)
      : undefined;
  const amenities = Array.isArray(prefsRaw.preferred_amenities)
    ? Array.from(
        new Set(
          prefsRaw.preferred_amenities.filter(
            (a): a is ShopAmenity =>
              typeof a === 'string' && ALLOWED_AMENITIES.has(a),
          ),
        ),
      ).slice(0, 12)
    : undefined;

  return {
    version: 1,
    current_step: currentStep,
    completed_steps: completedSteps,
    skipped_steps: skippedSteps,
    dismissed_at:
      typeof obj.dismissed_at === 'string' ? obj.dismissed_at : null,
    completed_at:
      typeof obj.completed_at === 'string' ? obj.completed_at : null,
    preferences: {
      ...(cityOrZip ? { preferred_city_or_zip: cityOrZip } : {}),
      ...(amenities && amenities.length > 0
        ? { preferred_amenities: amenities }
        : {}),
    },
    updated_at: typeof obj.updated_at === 'string' ? obj.updated_at : null,
  };
}

export function loadDriverOnboardingState(): DriverOnboardingLocalState {
  if (typeof window === 'undefined') {
    return createDefaultDriverOnboardingState();
  }
  try {
    const raw = window.localStorage.getItem(DRIVER_ONBOARDING_STORAGE_KEY);
    if (!raw) return createDefaultDriverOnboardingState();
    return sanitizeDriverState(JSON.parse(raw));
  } catch {
    return createDefaultDriverOnboardingState();
  }
}

export function saveDriverOnboardingState(
  state: DriverOnboardingLocalState,
): DriverOnboardingLocalState {
  const sanitized = sanitizeDriverState({
    ...state,
    updated_at: new Date().toISOString(),
  });
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        DRIVER_ONBOARDING_STORAGE_KEY,
        JSON.stringify(sanitized),
      );
    } catch {
      // Ignore storage quota or private-mode restriction
    }
  }
  return sanitized;
}

export function markDriverStepCompleted(
  stepId: DriverOnboardingStepId,
  nextStep?: DriverOnboardingStepId,
): DriverOnboardingLocalState {
  const cur = loadDriverOnboardingState();
  const completed = Array.from(new Set([...cur.completed_steps, stepId]));
  const skipped = cur.skipped_steps.filter((s) => s !== stepId);
  return saveDriverOnboardingState({
    ...cur,
    current_step: nextStep ?? cur.current_step,
    completed_steps: completed,
    skipped_steps: skipped,
  });
}

export function skipDriverStep(
  stepId: DriverOnboardingStepId,
  nextStep?: DriverOnboardingStepId,
): DriverOnboardingLocalState {
  const cur = loadDriverOnboardingState();
  const completed = cur.completed_steps.filter((s) => s !== stepId);
  const skipped = Array.from(new Set([...cur.skipped_steps, stepId]));
  return saveDriverOnboardingState({
    ...cur,
    current_step: nextStep ?? cur.current_step,
    completed_steps: completed,
    skipped_steps: skipped,
  });
}

export function dismissDriverOnboarding(): DriverOnboardingLocalState {
  const cur = loadDriverOnboardingState();
  return saveDriverOnboardingState({
    ...cur,
    dismissed_at: new Date().toISOString(),
  });
}

export function completeDriverOnboarding(): DriverOnboardingLocalState {
  const cur = loadDriverOnboardingState();
  return saveDriverOnboardingState({
    ...cur,
    current_step: 'pwa_install',
    completed_steps: Array.from(new Set([...cur.completed_steps, 'pwa_install'])),
    completed_at: new Date().toISOString(),
  });
}

export function resetDriverOnboarding(): DriverOnboardingLocalState {
  const cur = loadDriverOnboardingState();
  return saveDriverOnboardingState({
    ...createDefaultDriverOnboardingState(),
    preferences: cur.preferences,
  });
}
