'use client';

import React, { forwardRef, useId } from 'react';
import { OctagonAlert } from 'lucide-react';

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  mono?: boolean;
  touchSize?: boolean;
  leftAdornment?: React.ReactNode;
  rightAdornment?: React.ReactNode;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    hint,
    error,
    mono = false,
    touchSize = false,
    leftAdornment,
    rightAdornment,
    id: providedId,
    className = '',
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const id = providedId ?? generatedId;
  const errorId = error ? `${id}-error` : undefined;
  const hintId = hint && !error ? `${id}-hint` : undefined;

  return (
    <div className="flex flex-col gap-1.5 w-full">
      {label && (
        <label
          htmlFor={id}
          className="text-sm font-semibold text-[var(--text-primary)]"
        >
          {label}
        </label>
      )}
      <div className="relative flex items-center">
        {leftAdornment && (
          <div className="absolute left-3 text-[var(--text-muted)] pointer-events-none flex items-center">
            {leftAdornment}
          </div>
        )}
        <input
          ref={ref}
          id={id}
          aria-invalid={Boolean(error)}
          aria-describedby={errorId ?? hintId}
          className={[
            'w-full rounded-lg bg-[var(--bg-canvas)] text-[var(--text-primary)]',
            'placeholder:text-[var(--text-muted)]',
            error
              ? 'border-2 border-[var(--urgent-solid)]'
              : 'border border-[var(--border-strong)] focus:border-[var(--accent-primary)]',
            touchSize
              ? 'min-h-[48px] px-3.5 py-2.5 text-base'
              : 'min-h-[40px] px-3 py-2 text-base md:text-sm',
            leftAdornment ? 'pl-10' : '',
            rightAdornment ? 'pr-10' : '',
            mono ? 'mono-code' : '',
            'disabled:opacity-60 disabled:bg-[var(--bg-surface-alt)]',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
          {...rest}
        />
        {rightAdornment && (
          <div className="absolute right-2.5 flex items-center">
            {rightAdornment}
          </div>
        )}
      </div>
      {error && (
        <p
          id={errorId}
          role="alert"
          className="flex items-center gap-1.5 text-xs font-medium text-[var(--urgent-fg)]"
        >
          <OctagonAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {hint && !error && (
        <p id={hintId} className="text-xs text-[var(--text-muted)]">
          {hint}
        </p>
      )}
    </div>
  );
});
