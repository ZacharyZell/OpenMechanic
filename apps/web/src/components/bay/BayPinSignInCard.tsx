'use client';

import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Delete,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogIn,
  Mail,
  OctagonAlert,
  ShieldAlert,
} from 'lucide-react';
import { Badge, Button, Card, Input } from '@/components/ui';
import {
  ApiError,
  apiFetch,
  authApi,
  type AuthSessionResponse,
} from '@/lib/api-client';

const RECENT_BAY_EMAILS_STORAGE_KEY = 'om_bay_recent_emails';
const MAX_RECENT_EMAILS = 5;

export type BayAuthSession = AuthSessionResponse & {
  auth_method?: string;
};

export interface BayPinSignInCardProps {
  onSuccess: (session: BayAuthSession) => void;
  mode?: 'standalone' | 'modal';
  initialForcedPasswordSession?: BayAuthSession | null;
  onCancelForcedPassword?: () => void;
}

function readRecentEmails(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_BAY_EMAILS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.includes('@'))
      .slice(0, MAX_RECENT_EMAILS);
  } catch {
    return [];
  }
}

function rememberRecentEmail(email: string): string[] {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return readRecentEmails();
  const existing = readRecentEmails().filter((e) => e !== normalized);
  const next = [normalized, ...existing].slice(0, MAX_RECENT_EMAILS);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RECENT_BAY_EMAILS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }
  return next;
}

function formatRetryWindow(seconds: unknown): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  if (seconds < 60) {
    return `${Math.ceil(seconds)}s`;
  }
  const mins = Math.ceil(seconds / 60);
  return `${mins} minute${mins === 1 ? '' : 's'}`;
}

export function BayPinSignInCard({
  onSuccess,
  mode = 'standalone',
  initialForcedPasswordSession = null,
  onCancelForcedPassword,
}: BayPinSignInCardProps) {
  const [recentEmails, setRecentEmails] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isLockedError, setIsLockedError] = useState(false);

  // Forced password-change gate state (when must_change_password === true)
  const [pendingForcedSession, setPendingForcedSession] =
    useState<BayAuthSession | null>(initialForcedPasswordSession);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSubmitting, setPasswordSubmitting] = useState(false);

  useEffect(() => {
    const stored = readRecentEmails();
    setRecentEmails(stored);
    if (stored.length > 0) {
      setEmail((prev) => (prev ? prev : stored[0] ?? ''));
    }
  }, []);

  useEffect(() => {
    setPendingForcedSession(initialForcedPasswordSession ?? null);
  }, [initialForcedPasswordSession]);

  function handleDigitPress(digit: string) {
    setErrorMsg(null);
    setIsLockedError(false);
    setPin((prev) => (prev.length >= 6 ? prev : `${prev}${digit}`));
  }

  function handleBackspace() {
    setErrorMsg(null);
    setPin((prev) => prev.slice(0, -1));
  }

  function handleClear() {
    setErrorMsg(null);
    setIsLockedError(false);
    setPin('');
  }

  async function handlePinSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setIsLockedError(false);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter your work email address to sign in.');
      return;
    }

    if (!/^\d{4,6}$/.test(pin)) {
      setErrorMsg('Enter your 4 to 6 digit Bay PIN.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<BayAuthSession>('/v1/auth/pin-login', {
        method: 'POST',
        body: { email: trimmedEmail, pin },
      });

      const updatedRecent = rememberRecentEmail(res.user?.email ?? trimmedEmail);
      setRecentEmails(updatedRecent);
      setPin('');

      const mustChange = Boolean(
        (res.user as { must_change_password?: boolean } | undefined)
          ?.must_change_password,
      );

      if (mustChange) {
        setPendingForcedSession(res);
        setPasswordError(null);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        return;
      }

      onSuccess(res);
    } catch (err) {
      setPin('');
      if (err instanceof ApiError) {
        if (err.code === 'PIN_LOCKED' || err.status === 429) {
          setIsLockedError(true);
          const retryWindow = formatRetryWindow(err.details?.retry_after_seconds);
          setErrorMsg(
            retryWindow
              ? `Bay PIN temporarily locked after too many failed attempts. Try again in ${retryWindow}, ask a manager to unlock your PIN, or sign in with your password.`
              : err.message ||
                  'Bay PIN temporarily locked after too many failed attempts. Ask a manager to unlock it or sign in with your password.',
          );
          return;
        }
        if (err.code === 'INVALID_PIN_CREDENTIALS' || err.status === 401) {
          setErrorMsg('Invalid work email or Bay PIN. Check your digits and try again.');
          return;
        }
        setErrorMsg(err.message || 'Unable to sign in with Bay PIN.');
      } else {
        setErrorMsg('Unable to reach server. Check shop Wi-Fi and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForcedPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPasswordError(null);

    if (!currentPassword) {
      setPasswordError('Enter your current or temporary password.');
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      setPasswordError('New password must be between 8 and 128 characters.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('New password must be different from your temporary password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }

    setPasswordSubmitting(true);
    try {
      const changeRes = await apiFetch<BayAuthSession>('/v1/auth/change-password', {
        method: 'POST',
        body: {
          current_password: currentPassword,
          new_password: newPassword,
        },
      });
      const latestSession = await authApi.me().catch(() => changeRes ?? pendingForcedSession);
      setPendingForcedSession(null);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      if (latestSession) {
        onSuccess(latestSession);
      }
    } catch (err) {
      setPasswordError(
        err instanceof ApiError
          ? err.message
          : 'Unable to update password. Please verify your temporary password and try again.',
      );
    } finally {
      setPasswordSubmitting(false);
    }
  }

  async function handleCancelForcedPassword() {
    await authApi.logout().catch(() => undefined);
    setPendingForcedSession(null);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    onCancelForcedPassword?.();
  }

  const cardInner = pendingForcedSession ? (
    <form
      onSubmit={(e) => void handleForcedPasswordSubmit(e)}
      data-testid="z72-bay-forced-password-gate"
      className="flex flex-col gap-4"
    >
      <div className="rounded-xl border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3.5 flex items-start gap-2.5">
        <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 flex flex-col gap-1">
          <div className="text-base font-bold">Set Your New Password</div>
          <p className="text-sm leading-snug">
            Signed in as{' '}
            <strong className="break-all">{pendingForcedSession.user.email}</strong>.
            Enter your temporary password and choose a new password before opening the Bay Workbench.
          </p>
        </div>
      </div>

      {passwordError && (
        <div
          role="alert"
          data-testid="bay-forced-password-error"
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-sm font-semibold flex items-start gap-2"
        >
          <OctagonAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{passwordError}</span>
        </div>
      )}

      <Input
        type="password"
        label="Current / Temporary Password"
        autoComplete="current-password"
        touchSize
        required
        value={currentPassword}
        onChange={(e) => setCurrentPassword(e.target.value)}
        placeholder="Enter temporary password"
        data-testid="bay-forced-current-password"
      />

      <Input
        type="password"
        label="New Password (8+ characters)"
        autoComplete="new-password"
        touchSize
        required
        minLength={8}
        maxLength={128}
        value={newPassword}
        onChange={(e) => setNewPassword(e.target.value)}
        placeholder="At least 8 characters"
        data-testid="bay-forced-new-password"
      />

      <Input
        type="password"
        label="Confirm New Password"
        autoComplete="new-password"
        touchSize
        required
        minLength={8}
        maxLength={128}
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
        placeholder="Re-enter new password"
        data-testid="bay-forced-confirm-password"
      />

      <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
        <Button
          type="submit"
          variant="primary"
          size="touch-lg"
          fullWidth
          className="min-h-[52px]"
          loading={passwordSubmitting}
          leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
          data-testid="bay-forced-password-submit"
        >
          Save Password &amp; Enter Bay
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="touch-lg"
          className="min-h-[52px] sm:w-auto"
          onClick={() => void handleCancelForcedPassword()}
          data-testid="bay-forced-password-cancel"
        >
          Cancel
        </Button>
      </div>
    </form>
  ) : (
    <form
      onSubmit={(e) => void handlePinSubmit(e)}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
          <h2 className="text-lg font-extrabold text-[var(--text-primary)]">
            Shop Bay Touch PIN Sign-In
          </h2>
        </div>
        <Badge variant="accent" size="md">
          4–6 Digit PIN
        </Badge>
      </div>

      {recentEmails.length > 0 && (
        <div
          role="group"
          className="flex flex-col gap-1.5"
          aria-label="Recent technician emails on this tablet"
        >
          <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">
            Recent on this tablet
          </span>
          <div className="flex flex-wrap gap-2">
            {recentEmails.map((recent, idx) => {
              const isSelected = email.trim().toLowerCase() === recent;
              return (
                <button
                  key={recent}
                  type="button"
                  onClick={() => {
                    setEmail(recent);
                    setErrorMsg(null);
                  }}
                  data-testid={`bay-pin-recent-email-${idx}`}
                  className={[
                    'min-h-[44px] px-3 py-2 rounded-xl border-2 text-sm font-semibold text-left break-all cursor-pointer transition-colors',
                    isSelected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                  ].join(' ')}
                >
                  {recent}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <Input
        type="email"
        label="Work Email"
        autoComplete="email"
        touchSize
        required
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          setErrorMsg(null);
        }}
        placeholder="tech@yourshop.com"
        leftAdornment={<Mail className="h-5 w-5" aria-hidden="true" />}
        data-testid="bay-pin-email-input"
      />

      <div className="flex flex-col gap-2">
        <Input
          type={showPin ? 'text' : 'password'}
          label="Bay PIN (4–6 digits)"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          autoComplete="off"
          touchSize
          mono
          value={pin}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
            setErrorMsg(null);
            setIsLockedError(false);
          }}
          placeholder="Tap digits below"
          leftAdornment={<Lock className="h-5 w-5" aria-hidden="true" />}
          rightAdornment={
            <button
              type="button"
              onClick={() => setShowPin((prev) => !prev)}
              aria-label={showPin ? 'Hide Bay PIN' : 'Show Bay PIN'}
              data-testid="bay-pin-toggle-visibility"
              className="min-h-[44px] min-w-[44px] -mr-1.5 inline-flex items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] cursor-pointer"
            >
              {showPin ? (
                <EyeOff className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Eye className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
          }
          className="pr-12 text-lg tracking-widest"
          data-testid="bay-pin-input"
        />

        {/* Visual 6-slot PIN fill indicator */}
        <span className="sr-only" aria-live="polite">
          {`${pin.length} of 6 PIN digits entered`}
        </span>
        <div
          className="grid grid-cols-6 gap-2"
          aria-hidden="true"
        >
          {[0, 1, 2, 3, 4, 5].map((slot) => {
            const filled = slot < pin.length;
            return (
              <div
                key={slot}
                className={[
                  'h-10 rounded-lg border-2 flex items-center justify-center text-lg font-extrabold tabular-nums transition-colors',
                  filled
                    ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]',
                ].join(' ')}
              >
                {filled ? (showPin ? pin[slot] : '•') : ''}
              </div>
            );
          })}
        </div>
      </div>

      {/* Touch-friendly Numeric Keypad (>= 48x48px targets) */}
      <div
        role="group"
        aria-label="Touch numeric PIN keypad"
        className="grid grid-cols-3 gap-2.5"
      >
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button
            key={digit}
            type="button"
            onClick={() => handleDigitPress(digit)}
            data-testid={`bay-pin-key-${digit}`}
            className="min-h-[52px] min-w-[48px] rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] active:scale-[0.98] text-xl font-extrabold text-[var(--text-primary)] tabular-nums cursor-pointer select-none transition-transform"
          >
            {digit}
          </button>
        ))}

        <button
          type="button"
          onClick={handleClear}
          data-testid="bay-pin-key-clear"
          aria-label="Clear PIN"
          className="min-h-[52px] min-w-[48px] rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] active:scale-[0.98] text-sm sm:text-base font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer select-none transition-transform"
        >
          Clear
        </button>

        <button
          type="button"
          onClick={() => handleDigitPress('0')}
          data-testid={`bay-pin-key-0`}
          className="min-h-[52px] min-w-[48px] rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] active:scale-[0.98] text-xl font-extrabold text-[var(--text-primary)] tabular-nums cursor-pointer select-none transition-transform"
        >
          0
        </button>

        <button
          type="button"
          onClick={handleBackspace}
          data-testid="bay-pin-key-backspace"
          aria-label="Backspace"
          className="min-h-[52px] min-w-[48px] rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] active:scale-[0.98] text-[var(--text-primary)] inline-flex items-center justify-center cursor-pointer select-none transition-transform"
        >
          <Delete className="h-5 w-5" aria-hidden="true" />
          <span className="sr-only">Backspace</span>
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          data-testid="bay-pin-error"
          data-locked={isLockedError ? 'true' : 'false'}
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-sm font-semibold flex items-start gap-2"
        >
          <OctagonAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        size="touch-lg"
        fullWidth
        className="min-h-[52px]"
        loading={submitting}
        leftIcon={<LogIn className="h-5 w-5" aria-hidden="true" />}
        data-testid="bay-pin-submit-btn"
      >
        Unlock Shop Bay
      </Button>
    </form>
  );

  if (mode === 'modal') {
    return (
      <div data-testid="z72-bay-pin-card" className="w-full">
        {cardInner}
      </div>
    );
  }

  return (
    <Card
      density="touch"
      padding="lg"
      data-testid="z72-bay-pin-card"
      className="w-full"
    >
      {cardInner}
    </Card>
  );
}
