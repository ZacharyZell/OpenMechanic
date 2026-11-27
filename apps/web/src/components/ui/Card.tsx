import React from 'react';

export type CardDensity = 'compact' | 'touch' | 'portal';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  density?: CardDensity;
  padding?: CardPadding;
  alt?: boolean;
}

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: 'p-0',
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-5 sm:p-6',
};

const DENSITY_CLASSES: Record<CardDensity, string> = {
  compact:
    'border border-[var(--border-subtle)] rounded-lg shadow-[var(--surface-shadow)]',
  touch: 'border-2 border-[var(--border-strong)] rounded-xl shadow-none',
  portal:
    'border border-[var(--border-subtle)] rounded-xl shadow-[var(--surface-shadow)]',
};

export function Card({
  density = 'compact',
  padding = 'md',
  alt = false,
  className = '',
  children,
  ...rest
}: CardProps) {
  return (
    <div
      className={[
        'om-card',
        alt ? 'bg-[var(--bg-surface-alt)]' : 'bg-[var(--bg-surface)]',
        'text-[var(--text-primary)]',
        DENSITY_CLASSES[density],
        PADDING_CLASSES[padding],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  className = '',
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={`flex items-start justify-between gap-3 mb-3 ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardTitle({
  className = '',
  children,
  ...rest
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={`text-base font-semibold text-[var(--text-primary)] leading-snug ${className}`}
      {...rest}
    >
      {children}
    </h2>
  );
}
