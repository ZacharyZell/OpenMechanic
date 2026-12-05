'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  OctagonAlert,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Badge, Button, Input, ModalSheet } from '@/components/ui';
import {
  ApiError,
  apiFetch,
  type AuthSessionResponse,
} from '@/lib/api-client';

export interface BayPasswordPinModalProps {
  open: boolean;
  onClose: () => void;
  onSessionUpdated?: () => void;
}

type MeSecurityResponse = AuthSessionResponse & {
  auth_method?: 'PASSWORD' | 'PIN' | 'INVITE' | string;
  user: AuthSessionResponse['user'] & {
    has_pin?: boolean;
    must_change_password?: boolean;
  };
};

type SecurityTab = 'pin' | 'password';

export function BayPasswordPinModal({
  open,
  onClose,
  onSessionUpdated,
}: BayPasswordPinModalProps) {
  const [activeTab, setActiveTab] = useState<SecurityTab>('pin');
  const [loadingMe, setLoadingMe] = useState(false);
  const [authMethod, setAuthMethod] = useState<string>('PASSWORD');
  const [hasPin, setHasPin] = useState(false);
  const [userEmail, setUserEmail] = useState<string>('');

  // Bay PIN form state
  const [pinInput, setPinInput] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [pinCurrentPassword, setPinCurrentPassword] = useState('');
  const [pinBusy, setPinBusy] = useState<'save' | 'clear' | null>(null);

  // Password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);

  // Feedback banners
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadSessionSecurityState = useCallback(async () => {
    setLoadingMe(true);
    try {
      const me = await apiFetch<MeSecurityResponse>('/v1/auth/me');
      setAuthMethod(me.auth_method ?? 'PASSWORD');
      setHasPin(Boolean(me.user?.has_pin));
      setUserEmail(me.user?.email ?? '');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load your current sign-in security details.',
      );
    } finally {
      setLoadingMe(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setPinInput('');
    setPinCurrentPassword('');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    void loadSessionSecurityState();
  }, [open, loadSessionSecurityState]);

  const requiresPasswordForPin = authMethod === 'PIN';

  async function handleSavePin(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!/^\d{4,6}$/.test(pinInput)) {
      setErrorMsg('Bay PIN must be 4 to 6 digits (0–9).');
      return;
    }

    if (requiresPasswordForPin && !pinCurrentPassword) {
      setErrorMsg(
        'Because you signed in with a Bay PIN, enter your current password to update your PIN.',
      );
      return;
    }

    setPinBusy('save');
    try {
      await apiFetch('/v1/auth/set-pin', {
        method: 'POST',
        body: {
          pin: pinInput,
          ...(requiresPasswordForPin ? { current_password: pinCurrentPassword } : {}),
        },
      });
      setPinInput('');
      setPinCurrentPassword('');
      setHasPin(true);
      setSuccessMsg('Your Bay PIN has been updated.');
      await loadSessionSecurityState();
      onSessionUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to update Bay PIN. Please check your password and try again.',
      );
    } finally {
      setPinBusy(null);
    }
  }

  async function handleClearPin() {
    setErrorMsg(null);
    setSuccessMsg(null);

    if (requiresPasswordForPin && !pinCurrentPassword) {
      setErrorMsg(
        'Because you signed in with a Bay PIN, enter your current password to clear your PIN.',
      );
      return;
    }

    setPinBusy('clear');
    try {
      await apiFetch('/v1/auth/set-pin', {
        method: 'POST',
        body: {
          pin: null,
          ...(requiresPasswordForPin ? { current_password: pinCurrentPassword } : {}),
        },
      });
      setPinInput('');
      setPinCurrentPassword('');
      setHasPin(false);
      setSuccessMsg('Your Bay PIN has been cleared.');
      await loadSessionSecurityState();
      onSessionUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to clear Bay PIN. Please try again.',
      );
    } finally {
      setPinBusy(null);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!currentPassword) {
      setErrorMsg('Enter your current or temporary password.');
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      setErrorMsg('New password must be between 8 and 128 characters.');
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMsg('New password must differ from your current password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }

    setPasswordBusy(true);
    try {
      await apiFetch('/v1/auth/change-password', {
        method: 'POST',
        body: {
          current_password: currentPassword,
          new_password: newPassword,
        },
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMsg('Your password has been updated.');
      await loadSessionSecurityState();
      onSessionUpdated?.();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to update password. Check your current password and try again.',
      );
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Password & Bay PIN"
      description={
        userEmail
          ? `Manage sign-in credentials for ${userEmail}.`
          : 'Manage your 4–6 digit Bay PIN and account password.'
      }
      size="md"
      testId="z72-bay-password-pin-modal"
      footer={
        <div className="flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="touch"
            className="min-h-[48px]"
            onClick={onClose}
            data-testid="bay-password-pin-close-btn"
          >
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Session & PIN Status Bar */}
        <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={hasPin ? 'pass' : 'neutral'} size="md">
              <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{loadingMe ? 'Checking PIN...' : hasPin ? 'Bay PIN Set' : 'No Bay PIN Set'}</span>
            </Badge>
            <Badge variant={requiresPasswordForPin ? 'monitor' : 'accent'} size="md">
              <span>Session: {authMethod}</span>
            </Badge>
          </div>
          {requiresPasswordForPin && (
            <div
              data-testid="bay-pin-session-notice"
              className="w-full text-[13px] font-semibold text-[var(--monitor-fg)] bg-[var(--monitor-bg)] border border-[var(--monitor-solid)] rounded-lg px-2.5 py-2 flex items-start gap-2"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Signed in via Bay PIN — enter your account password to update or clear your Bay PIN.
              </span>
            </div>
          )}
        </div>

        {/* Tab Selector */}
        <div
          role="tablist"
          aria-label="Security settings sections"
          className="grid grid-cols-2 gap-2.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pin'}
            onClick={() => {
              setActiveTab('pin');
              setErrorMsg(null);
              setSuccessMsg(null);
            }}
            data-testid="bay-security-tab-pin"
            className={[
              'min-h-[48px] px-3.5 py-2.5 rounded-xl border-2 font-bold text-sm sm:text-base cursor-pointer transition-colors',
              activeTab === 'pin'
                ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            Bay PIN
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'password'}
            onClick={() => {
              setActiveTab('password');
              setErrorMsg(null);
              setSuccessMsg(null);
            }}
            data-testid="bay-security-tab-password"
            className={[
              'min-h-[48px] px-3.5 py-2.5 rounded-xl border-2 font-bold text-sm sm:text-base cursor-pointer transition-colors',
              activeTab === 'password'
                ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
            ].join(' ')}
          >
            Password
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="bay-security-error"
            className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-sm font-semibold flex items-start gap-2"
          >
            <OctagonAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {successMsg && (
          <div
            role="status"
            data-testid="bay-security-success"
            className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-sm font-semibold flex items-start gap-2"
          >
            <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        {activeTab === 'pin' ? (
          <form
            onSubmit={(e) => void handleSavePin(e)}
            data-testid="bay-set-pin-form"
            className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col gap-3.5"
          >
            <Input
              type={showPin ? 'text' : 'password'}
              label="New Bay PIN (4–6 digits)"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              autoComplete="off"
              touchSize
              mono
              value={pinInput}
              onChange={(e) => {
                setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                setErrorMsg(null);
              }}
              placeholder="Enter 4–6 digits"
              hint="Use 4 to 6 numeric digits for quick shop-floor sign-in."
              leftAdornment={<KeyRound className="h-5 w-5" aria-hidden="true" />}
              rightAdornment={
                <button
                  type="button"
                  onClick={() => setShowPin((prev) => !prev)}
                  aria-label={showPin ? 'Hide new PIN' : 'Show new PIN'}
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
              data-testid="bay-set-pin-input"
            />

            {requiresPasswordForPin && (
              <Input
                type="password"
                label="Current Password (Required)"
                autoComplete="current-password"
                touchSize
                required
                value={pinCurrentPassword}
                onChange={(e) => {
                  setPinCurrentPassword(e.target.value);
                  setErrorMsg(null);
                }}
                placeholder="Enter your account password"
                leftAdornment={<Lock className="h-5 w-5" aria-hidden="true" />}
                data-testid="bay-pin-current-password-input"
              />
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <Button
                type="submit"
                variant="primary"
                size="touch-lg"
                fullWidth
                className="min-h-[48px]"
                loading={pinBusy === 'save'}
                disabled={pinBusy === 'clear'}
                leftIcon={<KeyRound className="h-5 w-5" aria-hidden="true" />}
                data-testid="bay-save-pin-btn"
              >
                Save Bay PIN
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="touch-lg"
                className="min-h-[48px] sm:w-auto"
                loading={pinBusy === 'clear'}
                disabled={pinBusy === 'save'}
                onClick={() => void handleClearPin()}
                leftIcon={<Trash2 className="h-5 w-5" aria-hidden="true" />}
                data-testid="bay-clear-pin-btn"
              >
                Clear PIN
              </Button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={(e) => void handleChangePassword(e)}
            data-testid="bay-change-password-form"
            className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col gap-3.5"
          >
            <Input
              type="password"
              label="Current / Temporary Password"
              autoComplete="current-password"
              touchSize
              required
              value={currentPassword}
              onChange={(e) => {
                setCurrentPassword(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="Enter current password"
              leftAdornment={<Lock className="h-5 w-5" aria-hidden="true" />}
              data-testid="bay-password-current-input"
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
              onChange={(e) => {
                setNewPassword(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="At least 8 characters"
              data-testid="bay-password-new-input"
            />

            <Input
              type="password"
              label="Confirm Password"
              autoComplete="new-password"
              touchSize
              required
              minLength={8}
              maxLength={128}
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                setErrorMsg(null);
              }}
              placeholder="Re-enter new password"
              data-testid="bay-password-confirm-input"
            />

            <Button
              type="submit"
              variant="primary"
              size="touch-lg"
              fullWidth
              className="min-h-[48px]"
              loading={passwordBusy}
              leftIcon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
              data-testid="bay-save-password-btn"
            >
              Update Password
            </Button>
          </form>
        )}
      </div>
    </ModalSheet>
  );
}
