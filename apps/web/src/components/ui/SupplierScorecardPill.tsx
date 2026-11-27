'use client';

import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  MapPin,
  OctagonAlert,
  Truck,
} from 'lucide-react';
import { StarRatingBadge } from './StarRatingBadge';

export interface SupplierScorecardPillProps {
  onTimePct: number | null | undefined;
  fitmentAccuracyPct?: number | null | undefined;
  avgRating?: number | null | undefined;
  reviewCount?: number | null | undefined;
  hotshotEtaMinutes?: number | null | undefined;
  distanceMiles?: number | null | undefined;
  compact?: boolean;
  className?: string;
  testId?: string;
}

function metricColors(pct: number | null | undefined) {
  if (pct === null || pct === undefined) {
    return {
      bg: 'var(--bg-surface-alt)',
      fg: 'var(--text-secondary)',
      border: 'var(--border-subtle)',
      Icon: Truck,
    };
  }
  if (pct >= 90) {
    return {
      bg: 'var(--pass-bg)',
      fg: 'var(--pass-fg)',
      border: 'var(--pass-solid)',
      Icon: CheckCircle2,
    };
  }
  if (pct >= 75) {
    return {
      bg: 'var(--monitor-bg)',
      fg: 'var(--monitor-fg)',
      border: 'var(--dispatch-waitparts-rail)',
      Icon: AlertTriangle,
    };
  }
  return {
    bg: 'var(--urgent-bg)',
    fg: 'var(--urgent-fg)',
    border: 'var(--urgent-solid)',
    Icon: OctagonAlert,
  };
}

export function SupplierScorecardPill({
  onTimePct,
  fitmentAccuracyPct,
  avgRating,
  reviewCount,
  hotshotEtaMinutes,
  distanceMiles,
  compact = false,
  className = '',
  testId,
}: SupplierScorecardPillProps) {
  const sla = metricColors(onTimePct);
  const SlaIcon = sla.Icon;

  return (
    <div
      data-testid={testId}
      className={`inline-flex flex-wrap items-center gap-1.5 tabular-nums ${className}`.trim()}
    >
      <span
        style={{
          backgroundColor: sla.bg,
          color: sla.fg,
          borderColor: sla.border,
        }}
        className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-bold whitespace-nowrap"
      >
        <SlaIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>
          {onTimePct !== null && onTimePct !== undefined
            ? `${Math.round(onTimePct)}% On-Time`
            : 'SLA Pending'}
        </span>
      </span>

      {!compact &&
        fitmentAccuracyPct !== null &&
        fitmentAccuracyPct !== undefined && (
          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap">
            <span>{Math.round(fitmentAccuracyPct)}% Fitment</span>
          </span>
        )}

      {(distanceMiles != null || hotshotEtaMinutes != null) && (
        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap">
          <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            {distanceMiles != null ? `${distanceMiles.toFixed(1)} mi` : ''}
            {distanceMiles != null && hotshotEtaMinutes != null ? ' · ' : ''}
            {hotshotEtaMinutes != null ? `${hotshotEtaMinutes}m ETA` : ''}
          </span>
        </span>
      )}

      {(avgRating != null || (reviewCount ?? 0) > 0) && (
        <StarRatingBadge rating={avgRating} reviewCount={reviewCount} />
      )}
    </div>
  );
}
