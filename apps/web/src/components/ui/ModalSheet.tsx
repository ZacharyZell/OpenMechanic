'use client';

import React, { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export interface ModalSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  footer?: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'full';
  testId?: string;
  children: React.ReactNode;
}

const SIZE_CLASSES: Record<NonNullable<ModalSheetProps['size']>, string> = {
  sm: 'sm:max-w-md',
  md: 'sm:max-w-xl',
  lg: 'sm:max-w-3xl',
  full: 'sm:max-w-5xl',
};

export function ModalSheet({
  open,
  onClose,
  title,
  description,
  footer,
  size = 'md',
  testId,
  children,
}: ModalSheetProps) {
  const titleId = useId();
  const descId = useId();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      data-testid={testId}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={[
          'w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]',
          'border-t-2 sm:border-2 border-[var(--border-strong)]',
          'rounded-t-2xl sm:rounded-xl shadow-2xl',
          'flex flex-col max-h-[92dvh] overflow-hidden',
          SIZE_CLASSES[size],
        ].join(' ')}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-base sm:text-lg font-bold text-[var(--text-primary)] leading-snug"
            >
              {title}
            </h2>
            {description && (
              <p
                id={descId}
                className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5"
              >
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer shrink-0"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          {children}
        </div>

        {footer && (
          <div className="px-4 py-3 sm:px-5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] sticky-safe-bottom">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
