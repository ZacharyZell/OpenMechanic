'use client';

import React, { forwardRef, useId } from 'react';
import { ChevronDown, OctagonAlert } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
  touchSize?: boolean;
  options?: SelectOption[];
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  function Select(
    {
      label,
      hint,
      error,
      touchSize = false,
      options,
      children,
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
          <select
            ref={ref}
            id={id}
            aria-invalid={Boolean(error)}
            aria-describedby={errorId ?? hintId}
            className={[
              'w-full appearance-none rounded-lg bg-[var(--bg-canvas)] text-[var(--text-primary)] pr-9',
              error
                ? 'border-2 border-[var(--urgent-solid)]'
                : 'border border-[var(--border-strong)] focus:border-[var(--accent-primary)]',
              touchSize
                ? 'min-h-[48px] px-3.5 py-2.5 text-base'
                : 'min-h-[40px] px-3 py-2 text-sm',
              'disabled:opacity-60 disabled:bg-[var(--bg-surface-alt)]',
              className,
            ]
              .filter(Boolean)
              .join(' ')}
            {...rest}
          >
            {options
              ? options.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    disabled={opt.disabled}
                  >
                    {opt.label}
                  </option>
                ))
              : children}
          </select>
          <ChevronDown
            className="h-4 w-4 text-[var(--text-muted)] absolute right-3 pointer-events-none"
            aria-hidden="true"
          />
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
  },
);
