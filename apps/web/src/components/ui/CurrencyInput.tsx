'use client';

import React, { useEffect, useState } from 'react';
import { Input, type InputProps } from './Input';
import { parseCurrencyInputToCents } from '@/lib/display-labels';
import { formatCentsPlainInput } from '@/lib/payroll-format';

export interface CurrencyInputProps
  extends Omit<
    InputProps,
    'type' | 'value' | 'defaultValue' | 'onChange' | 'inputMode'
  > {
  valueCents: number;
  onChangeCents: (cents: number) => void;
  selectAllOnFocus?: boolean;
}

/**
 * Plain-text decimal currency input that selects all on focus and parses via
 * pure BigInt string math so typing "$45.00" yields 4500 cents (never "0.450000").
 */
export function CurrencyInput({
  valueCents,
  onChangeCents,
  selectAllOnFocus = true,
  onFocus,
  onBlur,
  ...rest
}: CurrencyInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => formatCentsPlainInput(valueCents));

  useEffect(() => {
    if (!focused) {
      setDraft(formatCentsPlainInput(valueCents));
    }
  }, [valueCents, focused]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    const stripped = raw.replace(/[$,\s]/g, '');
    setDraft(raw);
    if (stripped === '') {
      onChangeCents(0);
      return;
    }
    const parsed = parseCurrencyInputToCents(raw);
    if (parsed !== null) {
      onChangeCents(Number(parsed));
    }
  }

  function handleFocus(e: React.FocusEvent<HTMLInputElement>) {
    setFocused(true);
    if (selectAllOnFocus) {
      const target = e.currentTarget;
      requestAnimationFrame(() => {
        target.select();
      });
    }
    onFocus?.(e);
  }

  function handleBlur(e: React.FocusEvent<HTMLInputElement>) {
    setFocused(false);
    const parsed = parseCurrencyInputToCents(draft);
    const finalCents = parsed !== null ? Number(parsed) : valueCents;
    if (parsed !== null && Number(parsed) !== valueCents) {
      onChangeCents(finalCents);
    }
    setDraft(formatCentsPlainInput(finalCents));
    onBlur?.(e);
  }

  return (
    <Input
      type="text"
      inputMode="decimal"
      value={draft}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      {...rest}
    />
  );
}
