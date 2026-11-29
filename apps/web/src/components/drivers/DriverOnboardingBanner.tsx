'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Compass, X } from 'lucide-react';
import type { DriverOnboardingLocalState } from '@openmechanic/contracts';
import { Badge, Button } from '@/components/ui';
import {
  dismissDriverOnboarding,
  loadDriverOnboardingState,
} from '@/lib/driver-onboarding';

export function DriverOnboardingBanner() {
  const [state, setState] = useState<DriverOnboardingLocalState | null>(null);

  useEffect(() => {
    setState(loadDriverOnboardingState());
  }, []);

  if (!state || state.completed_at || state.dismissed_at) {
    return null;
  }

  const doneCount = new Set([
    ...state.completed_steps,
    ...state.skipped_steps,
  ]).size;

  return (
    <div
      data-testid="z62-driver-onboarding-banner"
      role="region"
      aria-label="Driver Quick-Start Guide"
      className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-3 flex flex-wrap items-center justify-between gap-3 min-w-0"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <Compass
          className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
          aria-hidden="true"
        />
        <span className="text-sm font-bold text-[var(--text-primary)] tabular-nums">
          New to OpenMechanic? 4-Step Quick Guide ({doneCount}/4)
        </span>
        <Badge variant="accent" size="sm" mono className="tabular-nums">
          ZERO SIGNUP
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <Link
          href="/drivers/onboarding"
          data-testid="driver-onboarding-banner-start"
          className="min-h-[48px] px-4 rounded-xl bg-[var(--accent-solid)] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 hover:opacity-95"
        >
          <span>Start Guide</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
        <Button
          type="button"
          variant="secondary"
          size="touch"
          onClick={() => setState(dismissDriverOnboarding())}
          leftIcon={<X className="h-4 w-4" aria-hidden="true" />}
          data-testid="driver-onboarding-banner-dismiss"
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
