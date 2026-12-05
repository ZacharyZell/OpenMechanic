'use client';

import React, { useEffect, useState } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { Badge, Button, Input, ModalSheet } from '@/components/ui';
import {
  ApiError,
  authApi,
  type AuthSessionResponse,
} from '@/lib/api-client';
import {
  PERMISSION_CATALOG,
  ROLE_DISPLAY_LABELS,
  formatEnumDisplayLabel,
} from '@/lib/display-labels';

export interface AccountSecurityModalProps {
  open: boolean;
  forced?: boolean;
  session: AuthSessionResponse | null;
  onClose: () => void;
  onSessionRefresh: () => Promise<void> | void;
}

export function AccountSecurityModal({
  open,
  forced = false,
  session,
  onClose,
  onSessionRefresh,
}: AccountSecurityModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pinValue, setPinValue] = useState('');
  const [pinCurrentPassword, setPinCurrentPassword] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPinValue('');
    setPinCurrentPassword('');
  }, [open]);

  if (!session) return null;

  const isPinSession = session.auth_method === 'PIN';
  const effectivePerms = new Set<string>(session.activeShop.effective_permissions ?? []);

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!currentPassword) {
      setErrorMsg('Enter your current or temporary password.');
      return;
    }
    if (newPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }
    if (newPassword === currentPassword) {
      setErrorMsg('New password must be different from your current password.');
      return;
    }

    setBusyKey('pw');
    try {
      await authApi.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      await onSessionRefresh();
      setNoticeMsg('Password updated cleanly.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update password.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveOrClearPin(clear: boolean) {
    setErrorMsg(null);
    setNoticeMsg(null);
    if (!clear && !/^\d{4,6}$/.test(pinValue.trim())) {
      setErrorMsg('Bay PIN must be 4 to 6 digits.');
      return;
    }
    if (isPinSession && !pinCurrentPassword) {
      setErrorMsg('Current password is required to change your Bay PIN from a PIN session.');
      return;
    }

    setBusyKey(clear ? 'clear-pin' : 'set-pin');
    try {
      await authApi.setPin({
        pin: clear ? null : pinValue.trim(),
        ...(isPinSession ? { current_password: pinCurrentPassword } : {}),
      });
      setPinValue('');
      setPinCurrentPassword('');
      await onSessionRefresh();
      setNoticeMsg(clear ? 'Bay Quick PIN cleared.' : 'Bay Quick PIN saved.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update Bay Quick PIN.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={forced ? () => undefined : onClose}
      title={forced ? 'Password Change Required' : 'Account Password, Bay PIN & Permissions'}
      description={
        forced
          ? 'Your temporary password must be updated before continuing into OpenMechanic.'
          : `${session.user.full_name} · ${formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, session.activeShop.role_code)}`
      }
      size="md"
      testId="z72-account-security-modal"
      footer={
        !forced ? (
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {errorMsg && (
          <div
            role="alert"
            data-testid="account-security-error"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="account-security-notice"
            className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold"
          >
            {noticeMsg}
          </div>
        )}

        {/* Section 1: Password Change */}
        <form
          onSubmit={(e) => void handleChangePassword(e)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5"
        >
          <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
            <KeyRound className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Change Account Password</span>
          </div>
          <Input
            type="password"
            label="Current / Temporary Password *"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            data-testid="security-current-password-input"
            required
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              type="password"
              label="New Password (8+ chars) *"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              data-testid="security-new-password-input"
              required
            />
            <Input
              type="password"
              label="Confirm New Password *"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              data-testid="security-confirm-password-input"
              required
            />
          </div>
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="compact"
              loading={busyKey === 'pw'}
              data-testid="security-change-password-btn"
            >
              Update Password
            </Button>
          </div>
        </form>

        {/* Section 2: Bay Quick PIN */}
        {!forced && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                <Lock className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                <span>Bay Quick PIN (4–6 Digits)</span>
              </div>
              <Badge variant={session.user.has_pin ? 'pass' : 'neutral'} size="sm">
                {session.user.has_pin ? 'PIN Active' : 'Not Set'}
              </Badge>
            </div>

            {isPinSession && (
              <Input
                type="password"
                label="Current Password (Required to change PIN from a PIN session) *"
                value={pinCurrentPassword}
                onChange={(e) => setPinCurrentPassword(e.target.value)}
                data-testid="security-pin-current-password-input"
              />
            )}

            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[160px]">
                <Input
                  label="New 4–6 Digit PIN"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="e.g. 2468"
                  value={pinValue}
                  onChange={(e) => setPinValue(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  data-testid="security-pin-input"
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                loading={busyKey === 'set-pin'}
                onClick={() => void handleSaveOrClearPin(false)}
                data-testid="security-set-pin-btn"
              >
                Save Bay PIN
              </Button>
              {session.user.has_pin && (
                <Button
                  type="button"
                  variant="danger"
                  size="compact"
                  loading={busyKey === 'clear-pin'}
                  onClick={() => void handleSaveOrClearPin(true)}
                  data-testid="security-clear-pin-btn"
                >
                  Clear PIN
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Section 3: Read-Only Effective Permissions */}
        {!forced && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2">
            <div className="text-xs font-extrabold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
              <span>Your Active Shop Permissions ({effectivePerms.size}/16)</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PERMISSION_CATALOG.filter((p) => effectivePerms.has(p.code)).map((p) => (
                <Badge key={p.code} variant="outline" size="sm">
                  {p.title}
                </Badge>
              ))}
              {effectivePerms.size === 0 && (
                <span className="text-xs text-[var(--text-muted)]">
                  Bay Technician Workbench &amp; Self-Service Time / Pay Stubs / PTO.
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
