'use client';

import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '@/lib/theme';

export interface ThemeToggleProps {
  size?: 'compact' | 'touch';
  compactLabel?: boolean;
  className?: string;
}

/**
 * Persistent 1-tap theme toggle switching between Daylight (high-contrast Light)
 * and Under-Lift (dim-bay Dark) modes.
 */
export function ThemeToggle({
  size = 'compact',
  compactLabel = false,
  className = '',
}: ThemeToggleProps) {
  const { theme, toggleTheme, isDark } = useTheme();

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-pressed={isDark}
      aria-label={
        isDark
          ? 'Under-Lift — switch to Daylight light mode'
          : 'Daylight — switch to Under-Lift dark mode'
      }
      title={
        theme === 'daylight'
          ? 'Switch to Under-Lift Dark'
          : 'Switch to Daylight Light'
      }
      data-testid="theme-toggle"
      className={[
        'inline-flex items-center justify-center gap-2 font-semibold rounded-lg',
        'border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]',
        'hover:bg-[var(--bg-surface-alt)] active:scale-[0.98] transition-transform cursor-pointer select-none whitespace-nowrap',
        size === 'touch'
          ? 'min-h-[48px] min-w-[48px] px-3 sm:px-3.5 py-2 text-sm'
          : 'min-h-[36px] px-2.5 py-1.5 text-xs sm:text-sm',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {isDark ? (
        <>
          <Moon className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
          <span className={compactLabel ? 'hidden sm:inline' : ''}>
            Under-Lift
          </span>
        </>
      ) : (
        <>
          <Sun className="h-4 w-4 text-[var(--monitor-fg)] shrink-0" aria-hidden="true" />
          <span className={compactLabel ? 'hidden sm:inline' : ''}>
            Daylight
          </span>
        </>
      )}
    </button>
  );
}
