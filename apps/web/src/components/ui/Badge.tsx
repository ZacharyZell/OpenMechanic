import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  MinusCircle,
  OctagonAlert,
} from 'lucide-react';
import type { InspectionCondition } from '@openmechanic/contracts';

export type BadgeVariant =
  | 'neutral'
  | 'accent'
  | 'pass'
  | 'monitor'
  | 'warn'
  | 'urgent'
  | 'outline';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  solid?: boolean;
  size?: 'sm' | 'md';
  mono?: boolean;
}

const SOFT_VARIANTS: Record<BadgeVariant, string> = {
  neutral:
    'bg-[var(--bg-surface-alt)] text-[var(--text-secondary)] border border-[var(--border-subtle)]',
  accent:
    'bg-[var(--bg-surface-alt)] text-[var(--accent-primary)] border border-[var(--accent-primary)]',
  pass: 'bg-[var(--pass-bg)] text-[var(--pass-fg)] border border-[var(--pass-solid)]',
  monitor:
    'bg-[var(--monitor-bg)] text-[var(--monitor-fg)] border border-[var(--monitor-solid)]',
  warn:
    'bg-[var(--monitor-bg)] text-[var(--monitor-fg)] border border-[var(--monitor-solid)]',
  urgent:
    'bg-[var(--urgent-bg)] text-[var(--urgent-fg)] border border-[var(--urgent-solid)]',
  outline:
    'bg-transparent text-[var(--text-primary)] border-2 border-[var(--border-strong)]',
};

const SOLID_VARIANTS: Record<BadgeVariant, string> = {
  neutral:
    'bg-[var(--text-secondary)] text-[var(--bg-canvas)] border border-transparent',
  accent:
    'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border border-transparent',
  pass: 'bg-[var(--pass-solid)] text-[var(--pass-solid-fg)] border border-transparent',
  monitor:
    'bg-[var(--monitor-solid)] text-[var(--monitor-solid-fg)] border border-transparent',
  warn:
    'bg-[var(--monitor-solid)] text-[var(--monitor-solid-fg)] border border-transparent',
  urgent:
    'bg-[var(--urgent-solid)] text-[var(--urgent-solid-fg)] border border-transparent',
  outline:
    'bg-[var(--bg-surface)] text-[var(--text-primary)] border-2 border-[var(--border-strong)]',
};

export function Badge({
  variant = 'neutral',
  solid = false,
  size = 'sm',
  mono = false,
  className = '',
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 font-semibold whitespace-nowrap rounded-md',
        size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-sm',
        mono ? 'mono-code' : '',
        solid ? SOLID_VARIANTS[variant] : SOFT_VARIANTS[variant],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </span>
  );
}

export interface InspectionStatusBadgeProps {
  condition?: InspectionCondition;
  status?: InspectionCondition;
  solid?: boolean;
  size?: 'sm' | 'md' | 'touch';
  className?: string;
}

const INSPECTION_CONFIG: Record<
  InspectionCondition,
  {
    label: string;
    variant: BadgeVariant;
    Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  }
> = {
  PASS: {
    label: 'PASS',
    variant: 'pass',
    Icon: CheckCircle2,
  },
  MONITOR: {
    label: 'MONITOR',
    variant: 'monitor',
    Icon: AlertTriangle,
  },
  URGENT: {
    label: 'URGENT',
    variant: 'urgent',
    Icon: OctagonAlert,
  },
  UNCHECKED: {
    label: 'UNCHECKED',
    variant: 'neutral',
    Icon: CircleDashed,
  },
  NA: {
    label: 'N/A',
    variant: 'outline',
    Icon: MinusCircle,
  },
};

/**
 * Colorblind-safe inspection status badge complying with WCAG 2.2 SC 1.4.1.
 * Always binds semantic color + distinct Lucide icon shape + explicit text label.
 */
export function InspectionStatusBadge({
  condition,
  status,
  solid = false,
  size = 'md',
  className = '',
}: InspectionStatusBadgeProps) {
  const resolved = condition ?? status ?? 'UNCHECKED';
  const cfg = INSPECTION_CONFIG[resolved] ?? INSPECTION_CONFIG.UNCHECKED;
  const { Icon } = cfg;

  const sizeClass =
    size === 'touch'
      ? 'min-h-[36px] px-3 py-1.5 text-sm font-bold'
      : size === 'sm'
        ? 'px-2 py-0.5 text-xs font-semibold'
        : 'px-2.5 py-1 text-xs font-bold';

  return (
    <Badge
      variant={cfg.variant}
      solid={solid}
      className={`${sizeClass} ${className}`.trim()}
    >
      <Icon
        className={size === 'touch' ? 'h-4 w-4 shrink-0' : 'h-3.5 w-3.5 shrink-0'}
        aria-hidden={true}
      />
      <span>{cfg.label}</span>
    </Badge>
  );
}
