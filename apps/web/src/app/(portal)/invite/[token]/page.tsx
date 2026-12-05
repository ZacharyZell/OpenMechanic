'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { CheckCircle2, KeyRound, Lock, ShieldAlert, Wrench } from 'lucide-react';
import { Badge, Button, Card, Input } from '@/components/ui';
import {
  ApiError,
  authApi,
  type InvitePreviewResponse,
} from '@/lib/api-client';
import { ROLE_DISPLAY_LABELS, formatEnumDisplayLabel } from '@/lib/display-labels';

export default function AcceptStaffInvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const token = typeof params?.token === 'string' ? params.token : '';

  const [loading, setLoading] = useState(true);
  const [invite, setInvite] = useState<InvitePreviewResponse | null>(null);
  const [invalidReason, setInvalidReason] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pin, setPin] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setInvalidReason('Missing invite token.');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    authApi
      .getInvite(token)
      .then((res) => {
        if (!cancelled) {
          setInvite(res);
          setInvalidReason(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setInvite(null);
          setInvalidReason(
            err instanceof ApiError
              ? err.message
              : 'This staff invite link is invalid, expired, or already used.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleAccept(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    if (password.length < 8) {
      setSubmitError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setSubmitError('Password and confirmation do not match.');
      return;
    }
    if (pin.trim() && !/^\d{4,6}$/.test(pin.trim())) {
      setSubmitError('Optional Bay PIN must be 4 to 6 digits.');
      return;
    }

    setSubmitting(true);
    try {
      const session = await authApi.acceptInvite(token, {
        password,
        pin: pin.trim() ? pin.trim() : null,
      });
      router.push(session.activeShop.role_code === 'TECH' ? '/bay' : '/counter');
    } catch (err) {
      setSubmitError(
        err instanceof ApiError
          ? err.message
          : 'Unable to activate invite right now.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div data-testid="z72-invite-accept-page" className="flex flex-col gap-4 min-w-0 w-full">
      {loading ? (
        <Card density="portal" padding="lg">
          <div className="text-sm text-[var(--text-muted)] py-6 text-center">
            Verifying your staff invite link...
          </div>
        </Card>
      ) : invalidReason || !invite ? (
        <Card
          density="portal"
          padding="lg"
          data-testid="invite-invalid-card"
          className="border-2 border-[var(--urgent-solid)] flex flex-col gap-4"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="h-5 w-5 text-[var(--urgent-fg)] shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h1 className="text-lg font-extrabold text-[var(--text-primary)]">
                Invite Link Unavailable
              </h1>
              <p className="text-sm text-[var(--text-secondary)] mt-1">
                {invalidReason ?? 'This invite link is expired, revoked, or has already been redeemed.'}
              </p>
            </div>
          </div>
          <div>
            <Link href="/">
              <Button variant="primary" size="touch">
                Go to Staff Sign In
              </Button>
            </Link>
          </div>
        </Card>
      ) : (
        <Card density="portal" padding="lg" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="accent" size="sm">
                <Wrench className="h-3 w-3" aria-hidden="true" />
                <span>{invite.shop_name}</span>
              </Badge>
              <Badge variant="pass" size="sm">
                {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, invite.role_code)}
              </Badge>
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)] mt-1">
              Welcome to {invite.shop_name}, {invite.full_name}
            </h1>
            <p className="text-sm text-[var(--text-secondary)]">
              Set your account password for <strong className="mono-code text-[var(--text-primary)]">{invite.email}</strong> to activate your OpenMechanic login.
            </p>
          </div>

          <form onSubmit={(e) => void handleAccept(e)} className="flex flex-col gap-3.5">
            <Input
              type="password"
              label="Create Password (8+ characters) *"
              autoComplete="new-password"
              placeholder="Choose a strong password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              touchSize
              data-testid="invite-password-input"
              required
            />
            <Input
              type="password"
              label="Confirm Password *"
              autoComplete="new-password"
              placeholder="Re-enter password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              touchSize
              data-testid="invite-confirm-password-input"
              required
            />
            <Input
              type="text"
              inputMode="numeric"
              maxLength={6}
              label="Optional Shop-Floor Bay PIN (4–6 Digits)"
              placeholder="e.g. 2468"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              touchSize
              leftAdornment={<Lock className="h-4 w-4" aria-hidden="true" />}
              data-testid="invite-pin-input"
            />

            {submitError && (
              <div
                role="alert"
                data-testid="invite-error-banner"
                className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs sm:text-sm font-semibold"
              >
                {submitError}
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              size="touch"
              fullWidth
              loading={submitting}
              leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
              data-testid="invite-accept-submit-btn"
            >
              Activate Account &amp; Sign In
            </Button>

            <div className="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Invite link expires {new Date(invite.expires_at).toLocaleString()} and can only be used once.
              </span>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
