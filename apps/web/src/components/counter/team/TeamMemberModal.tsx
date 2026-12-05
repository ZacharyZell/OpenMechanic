'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyRound, Lock, RotateCcw, Save, ShieldCheck, Unlock, UserCheck, UserX } from 'lucide-react';
import type { RoleCode } from '@openmechanic/contracts';
import { Badge, Button, Input, ModalSheet, Select } from '@/components/ui';
import {
  ApiError,
  teamApi,
  type PermissionCode,
  type ResetMemberPasswordResponse,
  type TeamMemberDetailDto,
} from '@/lib/api-client';
import {
  PERMISSION_CATALOG,
  PERMISSION_CATEGORY_LABELS,
  ROLE_DEFAULT_PERMISSIONS_CLIENT,
  ROLE_DISPLAY_LABELS,
  computeEffectivePermissionsClient,
  formatEnumDisplayLabel,
  parseCurrencyInputToCents,
  type ClientPermissionCategory,
  type ClientPermissionCode,
} from '@/lib/display-labels';

type MemberModalTab = 'profile' | 'permissions' | 'login';

const ROLE_OPTIONS: readonly RoleCode[] = [
  'SERVICE_ADVISOR',
  'TECH',
  'BOOKKEEPER',
  'PARTS_MANAGER',
  'MANAGER',
  'OWNER',
];

const CATEGORIES: readonly ClientPermissionCategory[] = [
  'COUNTER',
  'PARTS',
  'ACCOUNTING',
  'ADMIN',
];

export interface TeamMemberModalProps {
  member: TeamMemberDetailDto | null;
  actorUserId: string;
  actorRole: RoleCode;
  actorEffectivePermissions: readonly string[];
  canViewPayRates: boolean;
  isLastActiveOwner: boolean;
  onClose: () => void;
  onUpdated: (member: TeamMemberDetailDto, message: string) => Promise<void> | void;
  onCredentialsIssued: (res: ResetMemberPasswordResponse) => Promise<void> | void;
}

export function TeamMemberModal({
  member,
  actorUserId,
  actorRole,
  actorEffectivePermissions,
  canViewPayRates,
  isLastActiveOwner,
  onClose,
  onUpdated,
  onCredentialsIssued,
}: TeamMemberModalProps) {
  const [activeTab, setActiveTab] = useState<MemberModalTab>('profile');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Profile & Role fields
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [roleCode, setRoleCode] = useState<RoleCode>('TECH');
  const [hourlyDollars, setHourlyDollars] = useState('');
  const [flatRateDollars, setFlatRateDollars] = useState('');

  // Permissions overrides
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  // Login & PIN fields
  const [customTempPw, setCustomTempPw] = useState('');
  const [newPin, setNewPin] = useState('');
  const prevMemberIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!member) {
      prevMemberIdRef.current = null;
      return;
    }
    const isDifferentMember = member.id !== prevMemberIdRef.current;
    prevMemberIdRef.current = member.id;
    if (isDifferentMember) {
      setActiveTab('profile');
      setErrorMsg(null);
      setNoticeMsg(null);
      setCustomTempPw('');
      setNewPin('');
    }
    setFullName(member.full_name);
    setPhone(member.phone ?? '');
    setJobTitle(member.job_title ?? '');
    setRoleCode(member.role_code);
    setHourlyDollars(
      member.hourly_base_rate_cents !== null && member.hourly_base_rate_cents !== undefined
        ? (Number(member.hourly_base_rate_cents) / 100).toFixed(2)
        : '',
    );
    setFlatRateDollars(
      member.flat_rate_cents !== null && member.flat_rate_cents !== undefined
        ? (Number(member.flat_rate_cents) / 100).toFixed(2)
        : '',
    );
    setOverrides({ ...(member.permission_overrides ?? {}) });
  }, [member]);

  const effectiveSet = useMemo(() => {
    return new Set<string>(computeEffectivePermissionsClient(roleCode, overrides));
  }, [roleCode, overrides]);

  const roleDefaultSet = useMemo(() => {
    return new Set<string>(ROLE_DEFAULT_PERMISSIONS_CLIENT[roleCode] ?? []);
  }, [roleCode]);

  const actorPermSet = useMemo(() => new Set<string>(actorEffectivePermissions), [actorEffectivePermissions]);

  if (!member) return null;

  const isSelf = member.id === actorUserId;
  const targetIsOwner = member.role_code === 'OWNER';
  const blockedTargetOwnerEdit = actorRole !== 'OWNER' && targetIsOwner;
  const allowedRoles = ROLE_OPTIONS.filter(
    (r) => actorRole === 'OWNER' || r !== 'OWNER' || r === member.role_code,
  );

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!member) return;
    setErrorMsg(null);
    setNoticeMsg(null);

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
      setErrorMsg('Enter a valid flat rate.');
      return;
    }

    setBusyKey('save-profile');
    try {
      const res = await teamApi.updateMember(member.id, {
        full_name: fullName.trim(),
        phone: phone.trim() ? phone.trim() : null,
        job_title: jobTitle.trim() ? jobTitle.trim() : null,
        ...(roleCode !== member.role_code ? { role_code: roleCode } : {}),
        ...(canViewPayRates && hourlyCents !== undefined && hourlyCents !== null
          ? { hourly_base_rate_cents: Number(hourlyCents) }
          : {}),
        ...(canViewPayRates && flatCents !== undefined && flatCents !== null
          ? { flat_rate_cents: Number(flatCents) }
          : {}),
      });
      await onUpdated(res.member, `Updated profile for ${res.member.full_name}.`);
      setNoticeMsg('Profile & role saved.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to save member profile.');
    } finally {
      setBusyKey(null);
    }
  }

  function handleTogglePermission(code: ClientPermissionCode) {
    if (roleCode === 'OWNER') return;
    const currentlyChecked = effectiveSet.has(code);
    const nextChecked = !currentlyChecked;
    const isDefault = roleDefaultSet.has(code);
    setOverrides((prev) => {
      const next = { ...prev };
      if (nextChecked === isDefault) {
        delete next[code];
      } else {
        next[code] = nextChecked;
      }
      return next;
    });
  }

  async function handleSavePermissions(resetAll = false) {
    if (!member) return;
    setBusyKey(resetAll ? 'reset-perms' : 'save-perms');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const payloadOverrides: Record<string, boolean> = {};
      if (!resetAll) {
        for (const [k, v] of Object.entries(overrides)) {
          if (typeof v === 'boolean') {
            payloadOverrides[k] = v;
          }
        }
      }
      const res = await teamApi.updateMember(member.id, {
        ...(roleCode !== member.role_code ? { role_code: roleCode } : {}),
        ...(resetAll
          ? { clear_overrides: true, permission_overrides: {} }
          : {
              clear_overrides: Object.keys(payloadOverrides).length === 0,
              permission_overrides: payloadOverrides as Partial<Record<PermissionCode, boolean>>,
            }),
      });
      if (resetAll) {
        setOverrides({});
      } else {
        setOverrides({ ...(res.member.permission_overrides ?? {}) });
      }
      await onUpdated(
        res.member,
        resetAll
          ? `Reset ${res.member.full_name} to ${formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, res.member.role_code)} defaults.`
          : `Saved permission overrides for ${res.member.full_name}.`,
      );
      setNoticeMsg(resetAll ? 'Reset to role defaults.' : 'Permissions saved.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to save permissions.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeactivateToggle(deactivate: boolean) {
    if (!member) return;
    setBusyKey('toggle-active');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = deactivate
        ? await teamApi.deactivateMember(member.id)
        : await teamApi.reactivateMember(member.id);
      await onUpdated(
        res.member,
        deactivate
          ? `Deactivated ${res.member.full_name} and revoked active sessions.`
          : `Reactivated ${res.member.full_name}.`,
      );
      setNoticeMsg(deactivate ? 'Account deactivated.' : 'Account reactivated.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update active status.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleResetCredentials(mode: 'TEMP_PASSWORD' | 'INVITE') {
    if (!member) return;
    if (mode === 'TEMP_PASSWORD' && customTempPw.trim() && customTempPw.trim().length < 8) {
      setErrorMsg('Custom temporary password must be at least 8 characters.');
      return;
    }
    setBusyKey(`reset:${mode}`);
    setErrorMsg(null);
    try {
      const res = await teamApi.resetPassword(member.id, {
        mode,
        temp_password:
          mode === 'TEMP_PASSWORD' && customTempPw.trim() ? customTempPw.trim() : undefined,
      });
      setCustomTempPw('');
      await onCredentialsIssued(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to issue credentials.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePinAction(action: 'set' | 'clear' | 'unlock') {
    if (!member) return;
    if (action === 'set' && !/^\d{4,6}$/.test(newPin.trim())) {
      setErrorMsg('Bay PIN must be 4 to 6 digits.');
      return;
    }
    setBusyKey(`pin:${action}`);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await teamApi.updateMember(
        member.id,
        action === 'set'
          ? { pin: newPin.trim() }
          : action === 'clear'
            ? { clear_pin: true }
            : { unlock_pin: true },
      );
      if (action === 'set') setNewPin('');
      const msg =
        action === 'set'
          ? `Updated Bay PIN for ${res.member.full_name}.`
          : action === 'clear'
            ? `Cleared Bay PIN for ${res.member.full_name}.`
            : `Unlocked Bay PIN for ${res.member.full_name}.`;
      await onUpdated(res.member, msg);
      setNoticeMsg(msg);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update Bay PIN.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <ModalSheet
      open={Boolean(member)}
      onClose={onClose}
      title={`${member.full_name} · ${formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, member.role_code)}`}
      description={`${member.email}${member.job_title ? ` · ${member.job_title}` : ''}`}
      size="lg"
      testId="z72-team-member-modal"
      footer={
        <div className="flex justify-end">
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {blockedTargetOwnerEdit && (
          <div className="rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2 text-xs font-semibold">
            Shop Owners can only be modified or reset by another Shop Owner.
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
          >
            {errorMsg}
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold"
          >
            {noticeMsg}
          </div>
        )}

        {/* Modal Tabs */}
        <div role="tablist" aria-label="Employee details tabs" className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] pb-2">
          {(
            [
              { key: 'profile' as const, label: 'Profile & Role' },
              { key: 'permissions' as const, label: 'Permissions (16)' },
              { key: 'login' as const, label: 'Login & Bay PIN' },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={activeTab === t.key}
              onClick={() => setActiveTab(t.key)}
              data-testid={`team-member-tab-${t.key}`}
              className={[
                'min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors',
                activeTab === t.key
                  ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                  : 'border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
              ].join(' ')}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* TAB 1: PROFILE & ROLE */}
        {activeTab === 'profile' && (
          <form onSubmit={(e) => void handleSaveProfile(e)} className="flex flex-col gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Full Name"
                value={fullName}
                disabled={blockedTargetOwnerEdit}
                onChange={(e) => setFullName(e.target.value)}
                required
              />
              <Input
                label="Phone"
                value={phone}
                disabled={blockedTargetOwnerEdit}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="(415) 555-0199"
              />
              <Input
                label="Job Title"
                value={jobTitle}
                disabled={blockedTargetOwnerEdit}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder="e.g. Service Advisor"
              />
              <Select
                label="Shop Role"
                value={roleCode}
                disabled={blockedTargetOwnerEdit || isLastActiveOwner}
                onChange={(e) => setRoleCode(e.target.value as RoleCode)}
                data-testid="team-member-role-select"
              >
                {allowedRoles.map((r) => (
                  <option key={r} value={r}>
                    {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, r)}
                  </option>
                ))}
              </Select>
              {canViewPayRates && (
                <>
                  <Input
                    label="Hourly Base Rate ($)"
                    inputMode="decimal"
                    disabled={blockedTargetOwnerEdit}
                    value={hourlyDollars}
                    onChange={(e) => setHourlyDollars(e.target.value)}
                  />
                  <Input
                    label="Flat Rate Flagged ($/hr)"
                    inputMode="decimal"
                    disabled={blockedTargetOwnerEdit}
                    value={flatRateDollars}
                    onChange={(e) => setFlatRateDollars(e.target.value)}
                  />
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <div>
                {member.membership_active && member.is_active ? (
                  <Button
                    type="button"
                    variant="danger"
                    size="compact"
                    disabled={blockedTargetOwnerEdit || isSelf || isLastActiveOwner}
                    loading={busyKey === 'toggle-active'}
                    onClick={() => void handleDeactivateToggle(true)}
                    leftIcon={<UserX className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="team-member-deactivate-btn"
                  >
                    Deactivate Access
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="pass"
                    size="compact"
                    disabled={blockedTargetOwnerEdit}
                    loading={busyKey === 'toggle-active'}
                    onClick={() => void handleDeactivateToggle(false)}
                    leftIcon={<UserCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="team-member-reactivate-btn"
                  >
                    Reactivate Access
                  </Button>
                )}
              </div>

              <Button
                type="submit"
                variant="primary"
                size="compact"
                disabled={blockedTargetOwnerEdit}
                loading={busyKey === 'save-profile'}
                leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="team-member-save-profile-btn"
              >
                Save Profile &amp; Role
              </Button>
            </div>
          </form>
        )}

        {/* TAB 2: GRANULAR PERMISSIONS */}
        {activeTab === 'permissions' && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[var(--text-secondary)]">
                Overrides apply on top of the selected role&apos;s defaults (
                <strong>{formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, roleCode)}</strong>).
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  disabled={blockedTargetOwnerEdit || roleCode === 'OWNER'}
                  loading={busyKey === 'reset-perms'}
                  onClick={() => void handleSavePermissions(true)}
                  leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="team-member-reset-perms-btn"
                >
                  Reset to Role Defaults
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  disabled={blockedTargetOwnerEdit || roleCode === 'OWNER'}
                  loading={busyKey === 'save-perms'}
                  onClick={() => void handleSavePermissions(false)}
                  leftIcon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="team-member-save-perms-btn"
                >
                  Save Permissions
                </Button>
              </div>
            </div>

            {roleCode === 'OWNER' && (
              <div className="rounded border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold">
                Shop Owners always hold all 16 permissions to prevent accidental lockout.
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {CATEGORIES.map((cat) => {
                const items = PERMISSION_CATALOG.filter((p) => p.category === cat);
                return (
                  <div
                    key={cat}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
                  >
                    <h3 className="text-xs font-extrabold uppercase tracking-wide text-[var(--text-primary)]">
                      {PERMISSION_CATEGORY_LABELS[cat]}
                    </h3>
                    {items.map((item) => {
                      const checked = effectiveSet.has(item.code);
                      const isDefault = roleDefaultSet.has(item.code);
                      const statusTag =
                        checked === isDefault
                          ? 'Default'
                          : checked
                            ? 'Granted'
                            : 'Revoked';
                      const actorHolds =
                        actorRole === 'OWNER' || actorPermSet.has(item.code);
                      const disabled =
                        blockedTargetOwnerEdit || roleCode === 'OWNER' || !actorHolds;

                      return (
                        <label
                          key={item.code}
                          className={[
                            'rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 flex items-start gap-2.5 text-xs',
                            disabled ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer hover:border-[var(--accent-primary)]',
                          ].join(' ')}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={() => handleTogglePermission(item.code)}
                            data-testid={`perm-toggle-${item.code}`}
                            className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)] shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <span className="font-bold text-[var(--text-primary)]">
                                {item.title}
                              </span>
                              <Badge
                                variant={
                                  statusTag === 'Granted'
                                    ? 'pass'
                                    : statusTag === 'Revoked'
                                      ? 'urgent'
                                      : 'neutral'
                                }
                                size="sm"
                              >
                                {statusTag}
                              </Badge>
                            </div>
                            <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                              {item.description}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: LOGIN & BAY PIN */}
        {activeTab === 'login' && (
          <div className="flex flex-col gap-4">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    Password &amp; Onboarding Invite
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    Resetting password or issuing a new 72h invite revokes any active sessions for this user immediately.
                  </div>
                </div>
                {member.must_change_password && (
                  <Badge variant="monitor" size="sm">
                    Must Change Password
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                <Input
                  label="Custom Temp Password (Blank = Auto-Generate)"
                  type="text"
                  placeholder="Optional 8+ chars"
                  disabled={blockedTargetOwnerEdit}
                  value={customTempPw}
                  onChange={(e) => setCustomTempPw(e.target.value)}
                  data-testid="team-member-temp-pw-input"
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    size="compact"
                    disabled={blockedTargetOwnerEdit}
                    loading={busyKey === 'reset:TEMP_PASSWORD'}
                    onClick={() => void handleResetCredentials('TEMP_PASSWORD')}
                    leftIcon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="team-member-reset-temp-pw-btn"
                  >
                    Issue Temp Password
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    disabled={blockedTargetOwnerEdit}
                    loading={busyKey === 'reset:INVITE'}
                    onClick={() => void handleResetCredentials('INVITE')}
                    data-testid="team-member-reinvite-btn"
                  >
                    Re-Issue 72h Invite Link
                  </Button>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    Shop-Floor Bay Quick PIN (4–6 Digits)
                  </div>
                  <div className="text-xs text-[var(--text-secondary)]">
                    Status:{' '}
                    <strong>{member.has_pin ? 'PIN Active' : 'No PIN Set'}</strong>
                    {member.pin_locked_until
                      ? ` · Locked until ${new Date(member.pin_locked_until).toLocaleTimeString()}`
                      : member.pin_failed_attempts > 0
                        ? ` · ${member.pin_failed_attempts} failed attempt(s)`
                        : ''}
                  </div>
                </div>
                {member.pin_locked_until && (
                  <Button
                    type="button"
                    variant="pass"
                    size="compact"
                    disabled={blockedTargetOwnerEdit}
                    loading={busyKey === 'pin:unlock'}
                    onClick={() => void handlePinAction('unlock')}
                    leftIcon={<Unlock className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="team-member-unlock-pin-btn"
                  >
                    Unlock PIN
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                <Input
                  label="New 4–6 Digit Bay PIN"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="e.g. 2468"
                  disabled={blockedTargetOwnerEdit}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  data-testid="team-member-pin-input"
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    disabled={blockedTargetOwnerEdit}
                    loading={busyKey === 'pin:set'}
                    onClick={() => void handlePinAction('set')}
                    leftIcon={<Lock className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="team-member-set-pin-btn"
                  >
                    Save Bay PIN
                  </Button>
                  {member.has_pin && (
                    <Button
                      type="button"
                      variant="danger"
                      size="compact"
                      disabled={blockedTargetOwnerEdit}
                      loading={busyKey === 'pin:clear'}
                      onClick={() => void handlePinAction('clear')}
                      data-testid="team-member-clear-pin-btn"
                    >
                      Clear PIN
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
