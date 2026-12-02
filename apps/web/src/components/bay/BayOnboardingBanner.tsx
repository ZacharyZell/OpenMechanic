'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Wrench, X } from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import {
  roleOnboardingApi,
  type RoleOnboardingStateResponse,
} from '@/lib/api-client';

export function BayOnboardingBanner() {
  const [state, setState] = useState<RoleOnboardingStateResponse | null>(null);
  const [dismissing, setDismissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    roleOnboardingApi
      .getMe()
      .then((res) => {
        if (!cancelled) setState(res);
      })
      .catch(() => {
        // Ignore banner fetch errors when unauthenticated
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!state || state.is_complete || state.is_dismissed) {
    return null;
  }

  async function handleDismiss() {
    setDismissing(true);
    try {
      const updated = await roleOnboardingApi.updateMe({ dismissed: true });
      setState(updated);
    } catch {
      // Allow retry
    } finally {
      setDismissing(false);
    }
  }

  return (
    <div
      data-testid="z62-bay-onboarding-banner"
      role="region"
      aria-label="Technician Bay Setup Checklist"
      className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 sm:px-3.5 sm:py-3 flex flex-wrap items-center justify-between gap-2 sm:gap-[14px] min-w-0"
    >
      <div className="flex items-center gap-2 min-w-0">
        <Wrench
          className="h-4 w-4 sm:h-5 sm:w-5 text-[var(--accent-primary)] shrink-0"
          aria-hidden="true"
        />
        <span className="sm:hidden text-[13px] font-bold text-[var(--text-primary)] tabular-nums truncate">
          Bay Setup: {state.progress_pct}%
        </span>
        <span className="hidden sm:inline text-sm sm:text-base font-bold text-[var(--text-primary)] tabular-nums">
          Bay Setup: {state.progress_done} of {state.progress_total} steps ready (
          {state.progress_pct}%)
        </span>
        <Badge variant="accent" size="md" mono className="hidden sm:inline-flex tabular-nums">
          {state.progress_pct}%
        </Badge>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <Link
          href="/bay/onboarding"
          data-testid="bay-onboarding-banner-launch"
          className="min-h-[44px] sm:min-h-[48px] px-3 sm:px-4 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-[13px] sm:text-sm font-bold inline-flex items-center gap-1.5 sm:gap-2 hover:opacity-95"
        >
          <span className="sm:hidden">Open</span>
          <span className="hidden sm:inline">Open Bay Guide</span>
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
        <Button
          type="button"
          variant="secondary"
          size="touch"
          className="min-h-[44px] min-w-[44px] px-2.5 sm:px-4"
          loading={dismissing}
          onClick={() => void handleDismiss()}
          aria-label="Dismiss bay setup banner"
          leftIcon={<X className="h-4 w-4" aria-hidden="true" />}
          data-testid="bay-onboarding-banner-dismiss"
        >
          <span className="hidden sm:inline">Dismiss</span>
        </Button>
      </div>
    </div>
  );
}
