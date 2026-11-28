'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { BellOff, CheckCircle2, Mail, MessageSquare, ShieldCheck } from 'lucide-react';
import { Badge, Button, Card, CardTitle } from '@/components/ui';
import {
  ApiError,
  unsubscribeApi,
  type PublicUnsubscribeStatusDTO,
} from '@/lib/api-client';

export default function PublicUnsubscribePage() {
  const params = useParams<{ token: string }>();
  const token = params.token;

  const [status, setStatus] = useState<PublicUnsubscribeStatusDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setLoading(true);
    setErrorMsg(null);
    unsubscribeApi
      .getStatus(token)
      .then((res) => {
        if (cancelled) return;
        setStatus(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'This unsubscribe link is invalid or expired.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleUnsubscribe(channel: 'ALL' | 'EMAIL' | 'SMS') {
    if (!token) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await unsubscribeApi.unsubscribe(token, { channel });
      setStatus({
        valid: true,
        shop_name: res.shop_name,
        marketing_sms_opt_in: res.marketing_sms_opt_in,
        marketing_email_opt_in: res.marketing_email_opt_in,
      });
      setConfirmed(true);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to update communication preferences right now.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid="z50-public-unsubscribe"
      className="max-w-lg mx-auto w-full py-4 px-1 flex flex-col gap-4 min-w-0"
    >
      <Card density="portal" padding="lg" className="flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <span className="h-11 w-11 rounded-xl bg-[var(--accent-solid)] text-white flex items-center justify-center shrink-0">
            <BellOff className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <CardTitle className="text-lg sm:text-xl">
              Promotional Communication Preferences
            </CardTitle>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
              Zero-login TCPA &amp; CAN-SPAM preference center. No personal
              profile data is displayed on this page.
            </p>
          </div>
        </div>

        {loading ? (
          <p className="text-sm text-[var(--text-muted)] py-4 text-center">
            Verifying preference link...
          </p>
        ) : errorMsg ? (
          <div
            role="alert"
            className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3.5 text-sm font-semibold"
          >
            {errorMsg}
          </div>
        ) : status ? (
          <>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-2">
              <div className="text-sm font-bold text-[var(--text-primary)]">
                Shop: {status.shop_name}
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <Badge
                  variant={status.marketing_sms_opt_in ? 'monitor' : 'pass'}
                  size="sm"
                >
                  Promo SMS:{' '}
                  {status.marketing_sms_opt_in ? 'Subscribed' : 'Opted Out'}
                </Badge>
                <Badge
                  variant={status.marketing_email_opt_in ? 'monitor' : 'pass'}
                  size="sm"
                >
                  Promo Email:{' '}
                  {status.marketing_email_opt_in ? 'Subscribed' : 'Opted Out'}
                </Badge>
              </div>
            </div>

            {confirmed && (
              <div
                data-testid="unsubscribe-confirmed-banner"
                className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3.5 flex items-start gap-2.5 text-xs sm:text-sm"
              >
                <CheckCircle2
                  className="h-5 w-5 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div>
                  <div className="font-bold">Preferences Updated</div>
                  <p className="mt-0.5">
                    You have been opted out from promotional offers as
                    requested. Essential repair status, digital estimate, and
                    safety inspection updates for active shop visits remain
                    unaffected unless you reply <span className="mono-code">STOP</span>{' '}
                    by SMS.
                  </p>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2.5">
              <Button
                type="button"
                variant="primary"
                size="touch-lg"
                fullWidth
                loading={busy}
                onClick={() => void handleUnsubscribe('ALL')}
                data-testid="unsubscribe-confirm-btn"
              >
                Unsubscribe from All Promotional Messages
              </Button>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="touch"
                  loading={busy}
                  onClick={() => void handleUnsubscribe('EMAIL')}
                  leftIcon={<Mail className="h-4 w-4" aria-hidden="true" />}
                  data-testid="unsubscribe-email-btn"
                >
                  Promo Email Only
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="touch"
                  loading={busy}
                  onClick={() => void handleUnsubscribe('SMS')}
                  leftIcon={
                    <MessageSquare className="h-4 w-4" aria-hidden="true" />
                  }
                  data-testid="unsubscribe-sms-btn"
                >
                  Promo SMS Only
                </Button>
              </div>
            </div>

            <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck
                  className="h-4 w-4 text-[var(--pass-fg)]"
                  aria-hidden="true"
                />
                <span>Instant zero-PII opt-out</span>
              </span>
              <Link
                href="/drivers"
                className="font-semibold text-[var(--accent-primary)] hover:underline"
              >
                Browse OpenMechanic Drivers →
              </Link>
            </div>
          </>
        ) : null}
      </Card>
    </div>
  );
}
