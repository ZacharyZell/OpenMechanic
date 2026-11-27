'use client';

import React from 'react';
import {
  CheckCircle2,
  CircleDashed,
  Gauge,
  Hourglass,
  OctagonAlert,
  Wrench,
} from 'lucide-react';
import type {
  DispatchPartsEtaSummary,
  DispatchStage,
  RoLaneStatus,
} from '@openmechanic/contracts';

export type DispatchVisualKey =
  | 'TO_START'
  | 'WAIT_PARTS'
  | 'PARTS_LATE'
  | 'IN_PROGRESS'
  | 'FINISHED';

export interface DispatchVisualDescriptor {
  key: DispatchVisualKey;
  stage: DispatchStage;
  label: string;
  etaText: string | null;
  cardClass: string;
  bgColor: string;
  fgColor: string;
  railColor: string;
  Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
}

function formatShortEta(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function resolveDispatchVisualState(
  stage?: DispatchStage | null,
  laneStatus?: RoLaneStatus | null,
  partsEtaSummary?: DispatchPartsEtaSummary | null,
): DispatchVisualDescriptor {
  const isLateOrBackordered =
    partsEtaSummary?.sla_status === 'LATE' ||
    partsEtaSummary?.sla_status === 'BACKORDERED';

  let resolvedStage: DispatchStage = stage ?? 'TO_START';
  if (!stage && laneStatus) {
    if (
      laneStatus === 'READY_PICKUP' ||
      laneStatus === 'INVOICED' ||
      laneStatus === 'CLOSED'
    ) {
      resolvedStage = 'FINISHED';
    } else if (
      laneStatus === 'WAITING_PARTS' ||
      (isLateOrBackordered && (partsEtaSummary?.open_po_count ?? 0) > 0)
    ) {
      resolvedStage = 'WAITING_PARTS';
    } else if (laneStatus === 'IN_BAY' || laneStatus === 'QC_ROAD_TEST') {
      resolvedStage = 'IN_PROGRESS';
    } else {
      resolvedStage = 'TO_START';
    }
  }

  if (resolvedStage === 'FINISHED') {
    return {
      key: 'FINISHED',
      stage: 'FINISHED',
      label: 'FINISHED',
      etaText: null,
      cardClass: 'dispatch-card-finished',
      bgColor: 'var(--dispatch-finished-bg)',
      fgColor: 'var(--dispatch-finished-fg)',
      railColor: 'var(--dispatch-finished-rail)',
      Icon: CheckCircle2,
    };
  }

  if (resolvedStage === 'WAITING_PARTS' || isLateOrBackordered) {
    if (isLateOrBackordered) {
      const suffix =
        partsEtaSummary?.sla_status === 'BACKORDERED'
          ? 'BACKORDER'
          : (partsEtaSummary?.late_minutes ?? 0) > 0
            ? `+${partsEtaSummary?.late_minutes}m`
            : 'OVERDUE';
      return {
        key: 'PARTS_LATE',
        stage: 'WAITING_PARTS',
        label: `PARTS LATE · ${suffix}`,
        etaText: formatShortEta(partsEtaSummary?.earliest_eta_at),
        cardClass: 'dispatch-card-partslate',
        bgColor: 'var(--dispatch-partslate-bg)',
        fgColor: 'var(--dispatch-partslate-fg)',
        railColor: 'var(--dispatch-partslate-rail)',
        Icon: OctagonAlert,
      };
    }

    const eta = formatShortEta(partsEtaSummary?.earliest_eta_at);
    return {
      key: 'WAIT_PARTS',
      stage: 'WAITING_PARTS',
      label: eta ? `WAIT PARTS · ${eta}` : 'WAIT PARTS',
      etaText: eta,
      cardClass: 'dispatch-card-waitparts',
      bgColor: 'var(--dispatch-waitparts-bg)',
      fgColor: 'var(--dispatch-waitparts-fg)',
      railColor: 'var(--dispatch-waitparts-rail)',
      Icon: Hourglass,
    };
  }

  if (resolvedStage === 'IN_PROGRESS') {
    const isQc = laneStatus === 'QC_ROAD_TEST';
    return {
      key: 'IN_PROGRESS',
      stage: 'IN_PROGRESS',
      label: isQc ? 'IN PROGRESS · QC' : 'IN PROGRESS',
      etaText: null,
      cardClass: 'dispatch-card-inprogress',
      bgColor: 'var(--dispatch-inprogress-bg)',
      fgColor: 'var(--dispatch-inprogress-fg)',
      railColor: 'var(--dispatch-inprogress-rail)',
      Icon: isQc ? Gauge : Wrench,
    };
  }

  return {
    key: 'TO_START',
    stage: 'TO_START',
    label: 'TO START',
    etaText: null,
    cardClass: 'dispatch-card-tostart',
    bgColor: 'var(--dispatch-tostart-bg)',
    fgColor: 'var(--dispatch-tostart-fg)',
    railColor: 'var(--dispatch-tostart-rail)',
    Icon: CircleDashed,
  };
}

export interface VehicleStatusBadgeProps {
  stage?: DispatchStage | null;
  laneStatus?: RoLaneStatus | null;
  partsEtaSummary?: DispatchPartsEtaSummary | null;
  size?: 'sm' | 'md' | 'touch';
  className?: string;
  testId?: string;
}

/**
 * WCAG 2.2 SC 1.4.1 / 1.4.3 / 1.4.11 colorblind-safe dispatch status badge.
 * Always pairs distinct semantic hue, border rail contrast, Lucide icon, and uppercase text label.
 */
export function VehicleStatusBadge({
  stage,
  laneStatus,
  partsEtaSummary,
  size = 'sm',
  className = '',
  testId,
}: VehicleStatusBadgeProps) {
  const desc = resolveDispatchVisualState(stage, laneStatus, partsEtaSummary);
  const { Icon } = desc;

  const sizeClass =
    size === 'touch'
      ? 'min-h-[36px] px-3 py-1 text-xs font-bold'
      : size === 'md'
        ? 'px-2.5 py-1 text-xs font-bold'
        : 'px-2 py-0.5 text-[11px] font-bold';

  return (
    <span
      data-testid={testId}
      data-dispatch-state={desc.key}
      style={{
        backgroundColor: desc.bgColor,
        color: desc.fgColor,
        borderColor: desc.railColor,
      }}
      className={[
        'inline-flex items-center gap-1.5 rounded-md border whitespace-nowrap tabular-nums',
        sizeClass,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <Icon
        className={size === 'touch' ? 'h-4 w-4 shrink-0' : 'h-3.5 w-3.5 shrink-0'}
        aria-hidden={true}
      />
      <span>{desc.label}</span>
    </span>
  );
}
