'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ListChecks, X } from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import {
  onboardingApi,
  roleOnboardingApi,
  type OnboardingStateResponse,
  type RoleOnboardingStateResponse,
} from '@/lib/api-client';
import { useCounterShell } from './CounterShell';

function roleBannerLabel(roleCode: string): string {
  switch (roleCode) {
    case 'SERVICE_ADVISOR':
      return 'Service Advisor Checklist';
    case 'PARTS_MANAGER':
      return 'Parts Desk Checklist';
    case 'BOOKKEEPER':
      return 'Bookkeeper Checklist';
    default:
      return 'Role Checklist';
  }
}

export function OnboardingBanner({
  collapsible = true,
}: {
  collapsible?: boolean;
}) {
  const { session } = useCounterShell();
  const [ownerState, setOwnerState] =
    useState<OnboardingStateResponse | null>(null);
  const [roleState, setRoleState] =
    useState<RoleOnboardingStateResponse | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [expanded, setExpanded] = useState(!collapsible);

  const roleCode = session?.activeShop.role_code ?? '';
  const isOwnerOrManager = roleCode === 'OWNER' || roleCode === 'MANAGER';
  const isCounterRole =
    roleCode === 'SERVICE_ADVISOR' ||
    roleCode === 'PARTS_MANAGER' ||
    roleCode === 'BOOKKEEPER';

  useEffect(() => {
    let cancelled = false;
    if (isOwnerOrManager) {
      onboardingApi
        .getState()
        .then((res) => {
          if (!cancelled) setOwnerState(res);
        })
        .catch(() => undefined);
    } else if (isCounterRole) {
      roleOnboardingApi
        .getMe()
        .then((res) => {
          if (!cancelled) setRoleState(res);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [isOwnerOrManager, isCounterRole]);

  if (isOwnerOrManager) {
    if (!ownerState || ownerState.is_complete || ownerState.is_dismissed) {
      return null;
    }

    async function handleOwnerDismiss() {
      setDismissing(true);
      try {
        const updated = await onboardingApi.updateState({ dismissed: true });
        setOwnerState(updated);
      } catch {
        // Allow retry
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
            Shop Setup: {ownerState.progress_done} of{' '}
            {ownerState.progress_total} steps ready ({ownerState.progress_pct}%)
          </span>
          <Badge variant="accent" size="sm" mono className="tabular-nums">
            {ownerState.progress_pct}% READY
          </Badge>
          {expanded && (
            <span className="text-xs text-[var(--text-secondary)]">
              Configure shop rates, canned jobs, QuickBooks, and bays in minutes.
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {collapsible && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              data-testid="onboarding-banner-toggle"
              className="min-h-[36px] px-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
            >
              {expanded ? 'Hide Details' : 'View Setup'}
            </button>
          )}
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
            onClick={() => void handleOwnerDismiss()}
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

  if (isCounterRole) {
    if (!roleState || roleState.is_complete || roleState.is_dismissed) {
      return null;
    }

    async function handleRoleDismiss() {
      setDismissing(true);
      try {
        const updated = await roleOnboardingApi.updateMe({ dismissed: true });
        setRoleState(updated);
      } catch {
        // Allow retry
      } finally {
        setDismissing(false);
      }
    }

    return (
      <div
        data-testid="z62-role-onboarding-banner"
        role="region"
        aria-label={roleBannerLabel(roleCode)}
        className="rounded-lg border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 min-w-0"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <ListChecks
            className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
            aria-hidden="true"
          />
          <span className="text-xs sm:text-sm font-bold text-[var(--text-primary)] tabular-nums">
            {roleBannerLabel(roleCode)}: {roleState.progress_done} of{' '}
            {roleState.progress_total} steps ready ({roleState.progress_pct}%)
          </span>
          <Badge variant="accent" size="sm" mono className="tabular-nums">
            {roleState.progress_pct}% READY
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            href="/counter/onboarding"
            data-testid="role-onboarding-banner-continue"
            className="min-h-[44px] sm:min-h-[36px] px-3 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-xs font-bold inline-flex items-center gap-1.5 hover:opacity-95"
          >
            <span>Open Checklist</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </Link>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            loading={dismissing}
            onClick={() => void handleRoleDismiss()}
            leftIcon={<X className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="role-onboarding-banner-dismiss"
            className="min-h-[44px] sm:min-h-[36px]"
          >
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  return null;
}
