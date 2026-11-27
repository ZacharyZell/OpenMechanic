'use client';

import { useEffect, useState } from 'react';
import {
  detectPlatform,
  getShortcutLabel,
  isMacPlatform,
  type PlatformKind,
} from '@/lib/platform';

export interface CounterShortcutOptions {
  /** Called when Cmd/Ctrl+K is pressed. */
  onTogglePalette?: () => void;
  /** Called when F9 is pressed (New Intake). */
  onNewIntake?: () => void;
  /** Called when F10 is pressed (Schedule / Appointments). */
  onSchedule?: () => void;
  /** Called when D is pressed (Dispatch Board). */
  onDispatchBoard?: () => void;
  /** Called when `/` is pressed outside editable inputs (e.g., Canned Job picker). */
  onSlashTrigger?: () => void;
  /** Optional single-key shortcuts (`N`, `D`, `P`, etc.) when focus is outside inputs. */
  onNavigateParts?: () => void;
  /** Disable shortcuts while a blocking dialog is open if desired. */
  enabled?: boolean;
}

export interface ShortcutPlatformState {
  platform: PlatformKind;
  isMac: boolean;
  paletteLabel: string;
  intakeLabel: string;
  dispatchLabel: string;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

/**
 * OS-aware keyboard command engine for the Service Counter.
 * Binds ⌘K (macOS) / Ctrl+K (Windows/Linux), F9 (New Intake), F10 (Dispatch Board),
 * and `/` canned-job insertion trigger.
 */
export function useCounterShortcuts(
  options: CounterShortcutOptions,
): ShortcutPlatformState {
  const [platform, setPlatform] = useState<PlatformKind>('other');

  useEffect(() => {
    setPlatform(detectPlatform());
  }, []);

  const {
    onTogglePalette,
    onNewIntake,
    onSchedule,
    onDispatchBoard,
    onSlashTrigger,
    onNavigateParts,
    enabled = true,
  } = options;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const keyLower = event.key.toLowerCase();
      const modPressed = event.metaKey || event.ctrlKey;

      // Cmd+K (Mac) or Ctrl+K (Windows/Linux) works even inside inputs
      if (modPressed && !event.altKey && keyLower === 'k') {
        if (onTogglePalette) {
          event.preventDefault();
          onTogglePalette();
        }
        return;
      }

      // F9 -> New Intake, F10 -> Dispatch Board (always active unless Alt/Ctrl modified)
      if (event.key === 'F9' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (onNewIntake) {
          event.preventDefault();
          onNewIntake();
        }
        return;
      }

      if (event.key === 'F10' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const targetFn = onSchedule ?? onDispatchBoard;
        if (targetFn) {
          event.preventDefault();
          targetFn();
        }
        return;
      }

      // Remaining shortcuts only trigger when not typing inside a form field
      if (isEditableTarget(event.target) || modPressed || event.altKey) {
        return;
      }

      if (event.key === '/' && onSlashTrigger) {
        event.preventDefault();
        onSlashTrigger();
        return;
      }

      if (keyLower === 'n' && onNewIntake) {
        event.preventDefault();
        onNewIntake();
        return;
      }

      if (keyLower === 'd' && onDispatchBoard) {
        event.preventDefault();
        onDispatchBoard();
        return;
      }

      if (keyLower === 'p' && onNavigateParts) {
        event.preventDefault();
        onNavigateParts();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    enabled,
    onTogglePalette,
    onNewIntake,
    onSchedule,
    onDispatchBoard,
    onSlashTrigger,
    onNavigateParts,
  ]);

  return {
    platform,
    isMac: isMacPlatform(platform),
    paletteLabel: getShortcutLabel('K', platform),
    intakeLabel: getShortcutLabel('F9', platform),
    dispatchLabel: getShortcutLabel('F10', platform),
  };
}
