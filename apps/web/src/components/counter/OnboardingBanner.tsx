'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ListChecks, X } from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import { onboardingApi, type OnboardingStateResponse } from '@/lib/api-client';
import { useCounterShell } from './CounterShell';

export function OnboardingBanner() {
  const { session } = useCounterShell();
  const [state, setState] = useState<OnboardingStateResponse | null>(null);
  const [dismissing, setDismissing] = useState(false);

  const canManage =
    session?.activeShop.role_code === 'OWNER' ||
    session?.activeShop.role_code === 'MANAGER';

  useEffect(() => {
    if (!canManage) return undefined;
    let cancelled = false;
    onboardingApi
      .getState()
      .then((res) => {
        if (!cancelled) setState(res);
      })
      .catch(() => {
        // Ignore banner fetch errors on unauthenticated / transient state
      });
    return () => {
      cancelled = true;
    };
  }, [canManage]);

  if (!canManage || !state || state.is_complete || state.is_dismissed) {
    return null;
  }

  async function handleDismiss() {
    setDismissing(true);
    try {
      const updated = await onboardingApi.updateState({ dismissed: true });
      setState(updated);
    } catch {
      // Allow immediate UI dismiss retry if offline
    } finally {
      setDismissing(false);
    }
  }

  return (
    <div
      data-testid="z61-onboarding-banner"
      role="region"
      aria-label="Shop Setup Onboarding Progress"
      className="rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 min-w-0"
    >
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <ListChecks
          className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
          aria-hidden="true"
        />
        <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] tabular-nums">
          Shop Setup: {state.progress_done} of {state.progress_total} steps ready (
          {state.progress_pct}%)
        </span>
        <Badge variant="accent" size="sm" mono className="tabular-nums">
          {state.progress_pct}% COMPLETE
        </Badge>
        <span className="text-xs text-[var(--text-secondary)]">
          Configure shop rates, canned jobs, QuickBooks, and bays in minutes.
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <Link
          href="/counter/onboarding"
          data-testid="onboarding-banner-continue"
          className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-xs font-bold inline-flex items-center gap-1.5 hover:opacity-95"
        >
          <span>Continue Setup</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </Link>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          loading={dismissing}
          onClick={() => void handleDismiss()}
          leftIcon={<X className="h-3.5 w-3.5" aria-hidden="true" />}
          data-testid="onboarding-banner-dismiss"
          className="min-h-[44px] sm:min-h-[36px]"
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
