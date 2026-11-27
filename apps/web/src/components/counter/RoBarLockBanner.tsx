'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  Lock,
  PhoneCall,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type {
  AuthorizationChannel,
  OldPartsReturnPref,
  TeardownMeta,
} from '@openmechanic/contracts';
import { Badge, Button, Input, Select } from '@/components/ui';
import { formatCents } from '@/lib/api-client';
import type { NormalizedRoDetail } from './ro-types';

export interface RoBarLockBannerProps {
  detail: NormalizedRoDetail;
  busy: boolean;
  onToggleTeardown: (enabled: boolean, meta: TeardownMeta) => Promise<void>;
  onSaveTeardownMeta: (meta: TeardownMeta) => Promise<void>;
  onSendApproval: (teardownMeta?: TeardownMeta) => Promise<void>;
  onRecordManualAuth: (input: {
    ro_revision_id: string;
    channel: AuthorizationChannel;
    authorizer_name: string;
    authorizer_contact: string;
    old_parts_return_ack: OldPartsReturnPref;
  }) => Promise<void>;
}

function centsToDollarInput(cents: number | undefined): string {
  if (!cents) return '0.00';
  return (cents / 100).toFixed(2);
}

function dollarInputToCents(raw: string): number {
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

/**
 * BAR Estimate Revision Lock & Delta Banner (Z3-BAR-LOCK).
 * Enforces Draft -> Authorized v1 -> Pending Revision v2 (+$Delta) visibility
 * and the 5-field 16 CCR § 3353(c) Teardown panel.
 */
export function RoBarLockBanner({
  detail,
  busy,
  onToggleTeardown,
  onSaveTeardownMeta,
  onSendApproval,
  onRecordManualAuth,
}: RoBarLockBannerProps) {
  const { ro, shop, revisions, financials, authorizations, customer } = detail;

  const activeAuthorizedRev = revisions.find(
    (r) => r.id === ro.active_authorized_revision_id || r.status === 'AUTHORIZED',
  );
  const latestSentRev = revisions.find((r) => r.status === 'SENT');
  const latestAuthEvent = authorizations[0];

  const [teardownCost, setTeardownCost] = useState(
    centsToDollarInput(ro.teardown_meta_jsonb?.teardown_cost_cents),
  );
  const [reassemblyCost, setReassemblyCost] = useState(
    centsToDollarInput(ro.teardown_meta_jsonb?.reassembly_cost_cents),
  );
  const [destroyedPartsCost, setDestroyedPartsCost] = useState(
    centsToDollarInput(ro.teardown_meta_jsonb?.destroyed_parts_cents),
  );
  const [maxReassemblyHours, setMaxReassemblyHours] = useState(
    String(ro.teardown_meta_jsonb?.max_reassembly_hours ?? 1.5),
  );
  const [nonRestorableAck, setNonRestorableAck] = useState(
    Boolean(ro.teardown_meta_jsonb?.non_restorable_ack),
  );

  // Manual phone / in-person authorization inline form
  const [showManualAuth, setShowManualAuth] = useState(false);
  const [authChannel, setAuthChannel] =
    useState<AuthorizationChannel>('PHONE_ORAL');
  const [authorizerName, setAuthorizerName] = useState(
    [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
      customer.company_name ||
      '',
  );
  const [authorizerContact, setAuthorizerContact] = useState(
    customer.phone_e164 ?? customer.email ?? '',
  );
  const [oldPartsAck, setOldPartsAck] = useState<OldPartsReturnPref>(
    ro.old_parts_return_pref,
  );

  useEffect(() => {
    setTeardownCost(centsToDollarInput(ro.teardown_meta_jsonb?.teardown_cost_cents));
    setReassemblyCost(
      centsToDollarInput(ro.teardown_meta_jsonb?.reassembly_cost_cents),
    );
    setDestroyedPartsCost(
      centsToDollarInput(ro.teardown_meta_jsonb?.destroyed_parts_cents),
    );
    setMaxReassemblyHours(
      String(ro.teardown_meta_jsonb?.max_reassembly_hours ?? 1.5),
    );
    setNonRestorableAck(Boolean(ro.teardown_meta_jsonb?.non_restorable_ack));
  }, [ro.teardown_meta_jsonb]);

  function buildTeardownMeta(): TeardownMeta {
    const hours = Number.parseFloat(maxReassemblyHours);
    return {
      teardown_cost_cents: dollarInputToCents(teardownCost),
      reassembly_cost_cents: dollarInputToCents(reassemblyCost),
      destroyed_parts_cents: dollarInputToCents(destroyedPartsCost),
      max_reassembly_hours: Number.isFinite(hours) && hours >= 0 ? hours : 0,
      non_restorable_ack: nonRestorableAck,
    };
  }

  const barCeiling = financials.bar_ceiling;
  const requiresReauth = barCeiling.requires_reauthorization;
  const nextRevisionNum = (revisions[0]?.revision_number ?? 0) + 1;
  const teardownBlocked = ro.is_teardown && !nonRestorableAck;

  const bannerTone = requiresReauth
    ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
    : activeAuthorizedRev
      ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
      : latestSentRev
        ? 'border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)]'
        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]';

  return (
    <section
      aria-label="BAR estimate authorization and revision lock"
      data-testid="z3-bar-lock"
      className={`rounded-lg border-2 px-3.5 py-3 flex flex-col gap-2.5 ${bannerTone}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {requiresReauth ? (
            <Badge variant="urgent" solid size="md">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Pending Revision v{nextRevisionNum} (+
                {formatCents(barCeiling.overage_cents)})
              </span>
            </Badge>
          ) : activeAuthorizedRev ? (
            <Badge variant="pass" solid size="md">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Authorized v{activeAuthorizedRev.revision_number} Locked</span>
            </Badge>
          ) : latestSentRev ? (
            <Badge variant="monitor" solid size="md">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sent v{latestSentRev.revision_number} · Awaiting Customer</span>
            </Badge>
          ) : (
            <Badge variant="neutral" size="md">
              <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Draft Estimate (Editable)</span>
            </Badge>
          )}

          <Badge variant="outline" mono size="sm">
            {shop.compliance_profile ?? 'CA_BAR'}
          </Badge>

          {activeAuthorizedRev ? (
            <span className="text-xs font-semibold tabular-nums">
              Authorized Ceiling:{' '}
              {formatCents(
                latestAuthEvent?.authorized_total_cents ??
                  (barCeiling.authorized_ceiling_cents > 0
                    ? barCeiling.authorized_ceiling_cents
                    : activeAuthorizedRev.authorized_ceiling_cents),
              )}
              {requiresReauth &&
                ` · Proposed: ${formatCents(financials.grand_total_cents)} (+${formatCents(barCeiling.overage_cents)} overrun)`}
              {latestAuthEvent &&
                ` · By ${latestAuthEvent.authorizer_name} (${latestAuthEvent.channel})`}
            </span>
          ) : (
            <span className="text-xs font-medium">
              {latestSentRev
                ? `Approval link issued for ${formatCents(latestSentRev.grand_total_cents)}.`
                : 'No customer authorization recorded yet — edits freely permitted.'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] text-xs font-semibold cursor-pointer min-h-[32px]">
            <input
              type="checkbox"
              checked={Boolean(ro.is_teardown)}
              disabled={busy}
              onChange={(e) =>
                void onToggleTeardown(e.target.checked, buildTeardownMeta())
              }
              data-testid="bar-teardown-toggle"
              className="h-3.5 w-3.5 accent-[var(--accent-solid)]"
            />
            <span>Teardown (16 CCR § 3353)</span>
          </label>

          {latestSentRev && (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setShowManualAuth((prev) => !prev)}
              leftIcon={<PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="toggle-manual-auth"
            >
              Log Phone/In-Person Auth
            </Button>
          )}

          <Button
            type="button"
            variant={requiresReauth ? 'urgent' : 'primary'}
            size="compact"
            loading={busy}
            disabled={teardownBlocked}
            onClick={() =>
              void onSendApproval(ro.is_teardown ? buildTeardownMeta() : undefined)
            }
            leftIcon={<Send className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="send-customer-approval"
          >
            {requiresReauth
              ? `Send Revision v${nextRevisionNum} (+${formatCents(barCeiling.overage_cents)})`
              : activeAuthorizedRev
                ? 'Send Supplement Approval'
                : 'Send Customer Approval'}
          </Button>
        </div>
      </div>

      {/* 16 CCR § 3353(c) 5-Field Teardown Panel */}
      {ro.is_teardown && (
        <div
          data-testid="bar-teardown-panel"
          className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] p-3 flex flex-col gap-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-primary)]">
              16 CCR § 3353(c) Mandatory Teardown Disclosures (5 Fields)
            </span>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              loading={busy}
              onClick={() => void onSaveTeardownMeta(buildTeardownMeta())}
            >
              Save Teardown Fields
            </Button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <Input
              label="1. Teardown Cost ($)"
              type="number"
              step="0.01"
              min="0"
              className="tabular-nums"
              value={teardownCost}
              onChange={(e) => setTeardownCost(e.target.value)}
              data-testid="teardown-cost-input"
            />
            <Input
              label="2. Reassembly Cost ($)"
              type="number"
              step="0.01"
              min="0"
              className="tabular-nums"
              value={reassemblyCost}
              onChange={(e) => setReassemblyCost(e.target.value)}
              data-testid="teardown-reassembly-input"
            />
            <Input
              label="3. Destroyed Parts ($)"
              type="number"
              step="0.01"
              min="0"
              className="tabular-nums"
              value={destroyedPartsCost}
              onChange={(e) => setDestroyedPartsCost(e.target.value)}
              data-testid="teardown-destroyed-input"
            />
            <Input
              label="4. Max Reassembly (hrs)"
              type="number"
              step="0.1"
              min="0"
              className="tabular-nums"
              value={maxReassemblyHours}
              onChange={(e) => setMaxReassemblyHours(e.target.value)}
              data-testid="teardown-hours-input"
            />
          </div>

          <label className="flex items-start gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={nonRestorableAck}
              onChange={(e) => setNonRestorableAck(e.target.checked)}
              data-testid="teardown-ack-checkbox"
              className="mt-0.5 h-4 w-4 accent-[var(--accent-solid)]"
            />
            <span>
              <strong>5. Non-Restorable Notice Acknowledged:</strong> Customer is
              notified that disassembly may prevent restoring components to prior
              condition without additional authorized repairs.
            </span>
          </label>

          {!nonRestorableAck && (
            <p className="text-xs font-semibold text-[var(--urgent-fg)]">
              Check field #5 above before sending teardown estimate for customer
              authorization.
            </p>
          )}
        </div>
      )}

      {/* Oral / In-Person Authorization Recorder */}
      {showManualAuth && latestSentRev && (
        <div className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] p-3 flex flex-col gap-2.5">
          <div className="text-xs font-bold uppercase tracking-wide">
            Record Statutory Authorization for Revision v{latestSentRev.revision_number} (
            {formatCents(latestSentRev.grand_total_cents)})
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <Select
              label="Channel"
              value={authChannel}
              onChange={(e) =>
                setAuthChannel(e.target.value as AuthorizationChannel)
              }
              options={[
                { value: 'PHONE_ORAL', label: 'Phone (Oral Auth)' },
                { value: 'IN_PERSON_SIGN', label: 'In-Person Counter' },
                { value: 'SMS_CONFIRM', label: 'SMS Confirmation' },
                { value: 'FLEET_PO', label: 'Fleet PO Approval' },
              ]}
            />
            <Input
              label="Authorizer Name"
              value={authorizerName}
              onChange={(e) => setAuthorizerName(e.target.value)}
              placeholder="Jane Doe"
            />
            <Input
              label="Phone / Contact"
              value={authorizerContact}
              onChange={(e) => setAuthorizerContact(e.target.value)}
              placeholder="+14155550199"
            />
            <Select
              label="Old Parts Ack"
              value={oldPartsAck}
              onChange={(e) =>
                setOldPartsAck(e.target.value as OldPartsReturnPref)
              }
              options={[
                { value: 'NOT_REQUESTED', label: 'Not Requested' },
                { value: 'RETURN_REQUESTED', label: 'Return Requested' },
                { value: 'WAIVED', label: 'Waived' },
                { value: 'EXEMPT_CORE_OR_WARRANTY', label: 'Core/Warranty Exempt' },
              ]}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="compact"
              onClick={() => setShowManualAuth(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="pass"
              size="compact"
              loading={busy}
              disabled={!authorizerName.trim() || !authorizerContact.trim()}
              onClick={async () => {
                await onRecordManualAuth({
                  ro_revision_id: latestSentRev.id,
                  channel: authChannel,
                  authorizer_name: authorizerName.trim(),
                  authorizer_contact: authorizerContact.trim(),
                  old_parts_return_ack: oldPartsAck,
                });
                setShowManualAuth(false);
              }}
              leftIcon={<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Confirm Authorization
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
