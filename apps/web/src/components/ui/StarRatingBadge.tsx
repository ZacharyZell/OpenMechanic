'use client';

import React from 'react';
import { Star } from 'lucide-react';

export interface StarRatingBadgeProps {
  rating: number | null | undefined;
  reviewCount?: number | null;
  labelSuffix?: string;
  size?: 'sm' | 'md';
  className?: string;
  testId?: string;
}

export function StarRatingBadge({
  rating,
  reviewCount,
  labelSuffix,
  size = 'sm',
  className = '',
  testId,
}: StarRatingBadgeProps) {
  const hasRating = typeof rating === 'number' && Number.isFinite(rating) && rating > 0;
  const count = typeof reviewCount === 'number' ? reviewCount : 0;

  if (!hasRating) {
    return (
      <span
        data-testid={testId}
        className={[
          'inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)] font-semibold whitespace-nowrap',
          size === 'md' ? 'px-2.5 py-1 text-xs' : 'px-2 py-0.5 text-[11px]',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <Star className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>No reviews</span>
      </span>
    );
  }

  const isLow = rating < 3.5;
  const isMid = rating >= 3.5 && rating < 4.3;

  const paletteStyle = isLow
    ? {
        backgroundColor: 'var(--urgent-bg)',
        color: 'var(--urgent-fg)',
        borderColor: 'var(--urgent-solid)',
      }
    : isMid
      ? {
          backgroundColor: 'var(--monitor-bg)',
          color: 'var(--monitor-fg)',
          borderColor: 'var(--dispatch-waitparts-rail)',
        }
      : {
          backgroundColor: 'var(--pass-bg)',
          color: 'var(--pass-fg)',
          borderColor: 'var(--pass-solid)',
        };

  return (
    <span
      data-testid={testId}
      style={paletteStyle}
      className={[
        'inline-flex items-center gap-1 rounded-md border font-bold whitespace-nowrap tabular-nums',
        size === 'md' ? 'px-2.5 py-1 text-xs' : 'px-2 py-0.5 text-[11px]',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={`Rated ${rating.toFixed(1)} out of 5 across ${count}${
        labelSuffix ? ` ${labelSuffix}` : ' verified reviews'
      }`}
    >
      <Star className="h-3.5 w-3.5 fill-current shrink-0" aria-hidden="true" />
      <span>{rating.toFixed(1)}</span>
      {count > 0 && (
        <span>
          ({count}
          {labelSuffix ? ` ${labelSuffix}` : ''})
        </span>
      )}
    </span>
  );
}
