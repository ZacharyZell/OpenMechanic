'use client';

import React from 'react';
import Link from 'next/link';
import {
  BarChart3,
  Landmark,
  Receipt,
  Settings,
  Users,
} from 'lucide-react';
import { useCounterShell } from './CounterShell';

export type BackOfficeNavItem =
  | 'closeout'
  | 'sales-tax'
  | 'payroll'
  | 'reports'
  | 'settings';

export interface BackOfficeNavStripProps {
  activeItem: BackOfficeNavItem;
}

export function BackOfficeNavStrip({ activeItem }: BackOfficeNavStripProps) {
  const { session } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? '';
  const effectivePerms = Array.isArray(session?.activeShop.effective_permissions)
    ? new Set<string>(session.activeShop.effective_permissions)
    : null;

  const canSeeCloseout = Boolean(
    roleCode !== 'TECH' &&
      (effectivePerms
        ? effectivePerms.has('accounting.closeout_tax')
        : roleCode === 'OWNER' ||
          roleCode === 'MANAGER' ||
          roleCode === 'BOOKKEEPER'),
  );

  const items = [
    ...(canSeeCloseout
      ? [
          {
            id: 'closeout' as const,
            href: '/counter/closeout',
            label: 'Daily Closeout',
            testId: 'bo-nav-closeout',
            Icon: Landmark,
          },
        ]
      : []),
    {
      id: 'sales-tax' as const,
      href: '/counter/reports?section=sales-tax',
      label: 'Monthly Sales Tax',
      testId: 'bo-nav-sales-tax',
      Icon: Receipt,
    },
    {
      id: 'payroll' as const,
      href: '/counter/payroll',
      label: 'Weekly Payroll',
      testId: 'bo-nav-payroll',
      Icon: Users,
    },
    {
      id: 'reports' as const,
      href: '/counter/reports',
      label: 'Money & Profit',
      testId: 'bo-nav-reports',
      Icon: BarChart3,
    },
    {
      id: 'settings' as const,
      href: '/counter/settings?tab=team',
      label: 'Team & Settings',
      testId: 'bo-nav-settings',
      Icon: Settings,
    },
  ];

  return (
    <nav
      aria-label="Back-Office Quick Navigation"
      data-testid="z74-back-office-nav"
      className="no-print flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      {items.map(({ id, href, label, testId, Icon }) => {
        const isActive = activeItem === id;
        return (
          <Link
            key={id}
            href={href}
            data-testid={testId}
            aria-current={isActive ? 'page' : undefined}
            className={[
              'min-h-[38px] px-3 py-1.5 rounded-lg text-xs sm:text-[13px] font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap',
              isActive
                ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] shadow-sm'
                : 'text-[var(--text-primary)] bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
