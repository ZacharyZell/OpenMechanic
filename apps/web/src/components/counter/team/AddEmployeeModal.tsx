'use client';

import React, { useEffect, useState } from 'react';
import { UserPlus } from 'lucide-react';
import type { RoleCode } from '@openmechanic/contracts';
import { Button, Input, ModalSheet, Select } from '@/components/ui';
import {
  ApiError,
  teamApi,
  type CreateTeamMemberResponse,
  type StaffOnboardingMode,
} from '@/lib/api-client';
import {
  ROLE_DISPLAY_LABELS,
  formatEnumDisplayLabel,
  parseCurrencyInputToCents,
} from '@/lib/display-labels';

const CREATABLE_ROLES: readonly RoleCode[] = [
  'SERVICE_ADVISOR',
  'TECH',
  'BOOKKEEPER',
  'PARTS_MANAGER',
  'MANAGER',
  'OWNER',
];

export interface AddEmployeeModalProps {
  open: boolean;
  actorRole: RoleCode;
  canViewPayRates: boolean;
  onClose: () => void;
  onCreated: (res: CreateTeamMemberResponse) => Promise<void> | void;
}

export function AddEmployeeModal({
  open,
  actorRole,
  canViewPayRates,
  onClose,
  onCreated,
}: AddEmployeeModalProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [roleCode, setRoleCode] = useState<RoleCode>('TECH');
  const [mode, setMode] = useState<StaffOnboardingMode>('INVITE');
  const [tempPassword, setTempPassword] = useState('');
  const [initialPin, setInitialPin] = useState('');
  const [hourlyDollars, setHourlyDollars] = useState('');
  const [flatRateDollars, setFlatRateDollars] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setFullName('');
    setEmail('');
    setPhone('');
    setJobTitle('');
    setRoleCode('TECH');
    setMode('INVITE');
    setTempPassword('');
    setInitialPin('');
    setHourlyDollars('');
    setFlatRateDollars('');
  }, [open]);

  const allowedRoles = CREATABLE_ROLES.filter(
    (r) => actorRole === 'OWNER' || r !== 'OWNER',
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!fullName.trim() || !email.trim()) {
      setErrorMsg('Full name and work email are required.');
      return;
    }
    if (mode === 'TEMP_PASSWORD' && tempPassword.trim() && tempPassword.trim().length < 8) {
      setErrorMsg('Custom temporary password must be at least 8 characters (or leave blank to auto-generate).');
      return;
    }
    if (initialPin.trim() && !/^\d{4,6}$/.test(initialPin.trim())) {
      setErrorMsg('Bay PIN must be 4 to 6 digits.');
      return;
    }

    const hourlyCents = hourlyDollars.trim()
      ? parseCurrencyInputToCents(hourlyDollars)
      : undefined;
    const flatCents = flatRateDollars.trim()
      ? parseCurrencyInputToCents(flatRateDollars)
      : undefined;
    if (hourlyDollars.trim() && hourlyCents === null) {
      setErrorMsg('Enter a valid hourly base rate.');
      return;
    }
    if (flatRateDollars.trim() && flatCents === null) {
      setErrorMsg('Enter a valid flat-rate dollar amount.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await teamApi.createMember({
        full_name: fullName.trim(),
        email: email.trim(),
        phone: phone.trim() ? phone.trim() : null,
        job_title: jobTitle.trim() ? jobTitle.trim() : null,
        role_code: roleCode,
        mode,
        temp_password:
          mode === 'TEMP_PASSWORD' && tempPassword.trim()
            ? tempPassword.trim()
            : undefined,
        initial_pin: initialPin.trim() ? initialPin.trim() : null,
        ...(canViewPayRates && hourlyCents !== undefined && hourlyCents !== null
          ? { hourly_base_rate_cents: Number(hourlyCents) }
          : {}),
        ...(canViewPayRates && flatCents !== undefined && flatCents !== null
          ? { flat_rate_cents: Number(flatCents) }
          : {}),
      });
      await onCreated(res);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to add employee.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Add Employee & Access"
      description="Create a staff login with zero extra per-seat software fees. Invite links expire after 72 hours; temporary passwords force a reset on first sign-in."
      size="lg"
      testId="z72-add-employee-modal"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="z72-add-employee-form"
            variant="primary"
            loading={submitting}
            leftIcon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
            data-testid="add-employee-submit-btn"
          >
            Create Staff Account
          </Button>
        </div>
      }
    >
      <form
        id="z72-add-employee-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3"
      >
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Full Name *"
            placeholder="e.g. Jordan Vega"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            data-testid="add-employee-name-input"
            required
          />
          <Input
            label="Work Email *"
            type="email"
            placeholder="jordan@shop.local"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="add-employee-email-input"
            required
          />
          <Input
            label="Phone (Optional)"
            placeholder="(415) 555-0199"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            data-testid="add-employee-phone-input"
          />
          <Input
            label="Job Title (Optional)"
            placeholder="e.g. Lead Diagnostic Tech"
            value={jobTitle}
            onChange={(e) => setJobTitle(e.target.value)}
            data-testid="add-employee-title-input"
          />
          <Select
            label="Shop Role *"
            value={roleCode}
            onChange={(e) => setRoleCode(e.target.value as RoleCode)}
            data-testid="add-employee-role-select"
          >
            {allowedRoles.map((role) => (
              <option key={role} value={role}>
                {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, role)}
              </option>
            ))}
          </Select>

          <Select
            label="Login Onboarding Method *"
            value={mode}
            onChange={(e) => setMode(e.target.value as StaffOnboardingMode)}
            data-testid="add-employee-mode-select"
          >
            <option value="INVITE">One-Time Setup Invite Link (72h)</option>
            <option value="TEMP_PASSWORD">Temporary Password (Force Change on Login)</option>
          </Select>

          {mode === 'TEMP_PASSWORD' && (
            <Input
              label="Custom Temp Password (Blank = Auto-Generate)"
              type="text"
              placeholder="Leave blank for random 14-char password"
              value={tempPassword}
              onChange={(e) => setTempPassword(e.target.value)}
              data-testid="add-employee-temp-pw-input"
            />
          )}

          <Input
            label="Initial Bay Quick PIN (Optional, 4–6 digits)"
            inputMode="numeric"
            maxLength={6}
            placeholder="e.g. 4829"
            value={initialPin}
            onChange={(e) => setInitialPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            data-testid="add-employee-pin-input"
          />

          {canViewPayRates && (
            <>
              <Input
                label="Hourly Base Rate $ (Optional)"
                inputMode="decimal"
                placeholder="e.g. 28.00"
                value={hourlyDollars}
                onChange={(e) => setHourlyDollars(e.target.value)}
              />
              <Input
                label="Flat-Rate Flagged $/hr (Optional)"
                inputMode="decimal"
                placeholder="e.g. 44.00"
                value={flatRateDollars}
                onChange={(e) => setFlatRateDollars(e.target.value)}
              />
            </>
          )}
        </div>
      </form>
    </ModalSheet>
  );
}
