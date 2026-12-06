'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { ThemeToggle } from '@/components/ui';

export function getPortalHeaderTitle(pathname: string | null): string {
  if (!pathname) return 'Digital Estimate & Inspection';
  if (pathname.startsWith('/book')) return 'Book Service Online';
  if (pathname.startsWith('/kiosk')) return 'After-Hours Key Drop';
  if (pathname.startsWith('/invite')) return 'Staff Account Setup';
  if (pathname.startsWith('/setup')) return 'Shop Setup';
  if (pathname.startsWith('/unsubscribe')) return 'Notification Preferences';
  return 'Digital Estimate & Inspection';
}

const ORDERED_DAYS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'mon', label: 'Mon' },
  { key: 'tue', label: 'Tue' },
  { key: 'wed', label: 'Wed' },
  { key: 'thu', label: 'Thu' },
  { key: 'fri', label: 'Fri' },
  { key: 'sat', label: 'Sat' },
  { key: 'sun', label: 'Sun' },
];

function format24hPartTo12h(hhmm: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return hhmm.trim();
  const h24 = Number.parseInt(match[1]!, 10);
  const mins = match[2]!;
  if (Number.isNaN(h24) || h24 < 0 || h24 > 24) return hhmm.trim();
  const period = h24 >= 12 && h24 < 24 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mins} ${period}`;
}

function formatDayHoursRange(raw: unknown): string {
  if (raw == null || raw === '') return 'Closed';
  const str = String(raw).trim();
  if (!str || /^closed$/i.test(str)) return 'Closed';
  const rangeMatch = /^(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})$/.exec(str);
  if (rangeMatch) {
    return `${format24hPartTo12h(rangeMatch[1]!)} – ${format24hPartTo12h(rangeMatch[2]!)}`;
  }
  return str;
}

/**
 * Formats shop business_hours JSON into clean Mon–Sun 12-hour groups,
 * e.g. "Mon–Fri: 8:00 AM – 5:00 PM · Sat: 8:30 AM – 2:00 PM · Sun: Closed".
 */
export function formatShopHoursSummary(
  businessHours: Record<string, unknown> | null | undefined,
): string | null {
  if (!businessHours || typeof businessHours !== 'object' || Array.isArray(businessHours)) {
    return null;
  }

  const normalizedEntries = ORDERED_DAYS.map(({ key, label }) => {
    const val =
      businessHours[key] ??
      businessHours[key.toUpperCase()] ??
      businessHours[label] ??
      null;
    return {
      label,
      text: formatDayHoursRange(val),
    };
  });

  const groups: Array<{ startLabel: string; endLabel: string; text: string }> = [];
  for (const item of normalizedEntries) {
    const last = groups[groups.length - 1];
    if (last && last.text === item.text) {
      last.endLabel = item.label;
    } else {
      groups.push({
        startLabel: item.label,
        endLabel: item.label,
        text: item.text,
      });
    }
  }

  return groups
    .map((g) => {
      const daySpan =
        g.startLabel === g.endLabel ? g.startLabel : `${g.startLabel}–${g.endLabel}`;
      return `${daySpan}: ${g.text}`;
    })
    .join(' · ');
}

export function PortalHeaderBar() {
  const pathname = usePathname();
  const title = getPortalHeaderTitle(pathname);

  return (
    <header className="w-full border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] safe-pt">
      <div className="max-w-2xl mx-auto px-3 sm:px-5 py-2 flex items-center justify-between gap-2 min-w-0">
        <span
          data-testid="portal-layout-title"
          className="text-sm sm:text-base font-bold text-[var(--text-primary)] truncate"
        >
          {title}
        </span>
        <ThemeToggle size="compact" compactLabel={true} className="min-h-[44px]" />
      </div>
    </header>
  );
}
