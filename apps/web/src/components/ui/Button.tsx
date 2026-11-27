'use client';

import React, { forwardRef } from 'react';
import { Loader2 } from 'lucide-react';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'pass'
  | 'monitor'
  | 'urgent';

export type ButtonSize = 'compact' | 'md' | 'touch' | 'touch-lg';

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border border-transparent hover:opacity-95',
  secondary:
    'bg-[var(--bg-surface)] text-[var(--text-primary)] border-2 border-[var(--border-strong)] hover:bg-[var(--bg-surface-alt)]',
  ghost:
    'bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-surface-alt)] hover:text-[var(--text-primary)]',
  danger:
    'bg-[var(--urgent-solid)] text-[var(--urgent-solid-fg)] border border-transparent hover:opacity-95',
  pass: 'bg-[var(--pass-solid)] text-[var(--pass-solid-fg)] border-2 border-[var(--pass-solid)] hover:opacity-95',
  monitor:
    'bg-[var(--monitor-solid)] text-[var(--monitor-solid-fg)] border-2 border-[var(--monitor-solid)] hover:opacity-95',
  urgent:
    'bg-[var(--urgent-solid)] text-[var(--urgent-solid-fg)] border-2 border-[var(--urgent-solid)] hover:opacity-95',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  compact: 'min-h-[32px] px-2.5 py-1 text-xs rounded-md gap-1.5',
  md: 'min-h-[40px] px-3.5 py-2 text-sm rounded-lg gap-2',
  touch: 'min-h-[48px] px-4 py-2.5 text-base rounded-lg gap-2',
  'touch-lg': 'min-h-[56px] px-5 py-3 text-base rounded-xl gap-2.5',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      fullWidth = false,
      leftIcon,
      rightIcon,
      disabled,
      className = '',
      type = 'button',
      children,
      ...rest
    },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={[
          'inline-flex items-center justify-center font-semibold leading-tight',
          'transition-transform duration-100 active:scale-[0.98]',
          'disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100',
          'cursor-pointer select-none whitespace-nowrap',
          VARIANT_CLASSES[variant],
          SIZE_CLASSES[size],
          fullWidth ? 'w-full' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        {...rest}
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
        ) : (
          leftIcon && <span className="shrink-0 inline-flex">{leftIcon}</span>
        )}
        <span>{children}</span>
        {!loading && rightIcon && (
          <span className="shrink-0 inline-flex">{rightIcon}</span>
        )}
      </button>
    );
  },
);
