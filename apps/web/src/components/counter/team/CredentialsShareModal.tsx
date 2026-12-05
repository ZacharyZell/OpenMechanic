'use client';

import React, { useState } from 'react';
import { Check, Copy, KeyRound, Mail, Printer, ShieldAlert } from 'lucide-react';
import { Badge, Button, ModalSheet } from '@/components/ui';
import type { StaffOnboardingMode } from '@/lib/api-client';
import { ROLE_DISPLAY_LABELS, formatEnumDisplayLabel } from '@/lib/display-labels';

export interface CredentialsSharePayload {
  fullName: string;
  email: string;
  roleCode: string;
  mode: StaffOnboardingMode;
  attachedExistingOrgUser?: boolean;
  inviteUrl: string | null;
  inviteExpiresAt: string | null;
  tempPassword: string | null;
}

export interface CredentialsShareModalProps {
  payload: CredentialsSharePayload | null;
  onClose: () => void;
}

export function CredentialsShareModal({ payload, onClose }: CredentialsShareModalProps) {
  const [copiedField, setCopiedField] = useState<'invite' | 'password' | null>(null);

  if (!payload) return null;

  const fullInviteUrl =
    payload.inviteUrl && typeof window !== 'undefined' && payload.inviteUrl.startsWith('/')
      ? `${window.location.origin}${payload.inviteUrl}`
      : payload.inviteUrl;

  async function handleCopy(text: string, field: 'invite' | 'password') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Clipboard blocked in some contexts; text remains selectable in DOM
    }
  }

  return (
    <ModalSheet
      open={Boolean(payload)}
      onClose={onClose}
      title="Staff Login Credentials"
      description="Shown once — save or share these credentials with the employee before closing this window."
      size="md"
      testId="z72-credentials-share-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => window.print()}
            leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Print Summary
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={onClose}
            data-testid="credentials-share-done-btn"
          >
            Done
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-xs sm:text-sm">
        <div className="rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 flex items-start gap-2 text-xs font-semibold">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            Shown once — save or share before closing. For security, OpenMechanic never stores or displays plaintext passwords or invite tokens again.
          </span>
        </div>

        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-[var(--text-primary)]">{payload.fullName}</span>
            <Badge variant="accent" size="sm">
              {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, payload.roleCode)}
            </Badge>
          </div>
          <div className="text-xs text-[var(--text-secondary)]">
            Work Email: <strong className="mono-code text-[var(--text-primary)]">{payload.email}</strong>
          </div>
        </div>

        {payload.attachedExistingOrgUser ? (
          <div className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 text-xs font-semibold">
            Existing organization employee attached to this shop. Their existing password and Bay PIN remain active with zero reset required.
          </div>
        ) : null}

        {fullInviteUrl && (
          <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                <span>One-Time 72-Hour Setup Invite Link</span>
              </span>
              {payload.inviteExpiresAt && (
                <span className="text-xs text-[var(--text-muted)]">
                  Expires {new Date(payload.inviteExpiresAt).toLocaleString()}
                </span>
              )}
            </div>
            <div
              data-testid="credentials-invite-url-value"
              className="mono-code text-xs bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-2.5 py-2 break-all select-all text-[var(--text-primary)]"
            >
              {fullInviteUrl}
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => void handleCopy(fullInviteUrl, 'invite')}
                leftIcon={
                  copiedField === 'invite' ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )
                }
                data-testid="credentials-copy-invite-btn"
              >
                {copiedField === 'invite' ? 'Copied Invite Link' : 'Copy Invite Link'}
              </Button>
            </div>
          </div>
        )}

        {payload.tempPassword && (
          <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)] flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Temporary Password (Must Change on First Sign-In)</span>
            </div>
            <div
              data-testid="credentials-temp-password-value"
              className="mono-code text-base font-extrabold bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded px-3 py-2 select-all text-[var(--text-primary)]"
            >
              {payload.tempPassword}
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => void handleCopy(payload.tempPassword!, 'password')}
                leftIcon={
                  copiedField === 'password' ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )
                }
                data-testid="credentials-copy-password-btn"
              >
                {copiedField === 'password' ? 'Copied Password' : 'Copy Password'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
