'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  KeyRound,
  RefreshCw,
  Search,
  ShieldAlert,
  UserPlus,
  Users,
} from 'lucide-react';
import type { RoleCode } from '@openmechanic/contracts';
import { Badge, Button, Card, Input, Select } from '@/components/ui';
import {
  ApiError,
  teamApi,
  type CreateTeamMemberResponse,
  type ResetMemberPasswordResponse,
  type TeamMemberDetailDto,
} from '@/lib/api-client';
import {
  ROLE_DISPLAY_LABELS,
  formatEnumDisplayLabel,
  formatUsPhoneDisplay,
} from '@/lib/display-labels';
import { AddEmployeeModal } from './AddEmployeeModal';
import {
  CredentialsShareModal,
  type CredentialsSharePayload,
} from './CredentialsShareModal';
import { TeamMemberModal } from './TeamMemberModal';

export interface TeamAccessSectionProps {
  actorUserId: string;
  actorRole: RoleCode;
  actorEffectivePermissions: readonly string[];
}

export function TeamAccessSection({
  actorUserId,
  actorRole,
  actorEffectivePermissions,
}: TeamAccessSectionProps) {
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<TeamMemberDetailDto[]>([]);
  const [canViewPayRates, setCanViewPayRates] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'PENDING' | 'DEACTIVATED'>('ALL');

  const [addOpen, setAddOpen] = useState(false);
  const [selectedMember, setSelectedMember] = useState<TeamMemberDetailDto | null>(null);
  const [sharePayload, setSharePayload] = useState<CredentialsSharePayload | null>(null);

  const loadRoster = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await teamApi.listMembers();
      setMembers(res.members ?? []);
      setCanViewPayRates(Boolean(res.can_view_pay_rates));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load shop team & access roster.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  const activeOwnersCount = useMemo(
    () =>
      members.filter(
        (m) => m.role_code === 'OWNER' && m.is_active && m.membership_active,
      ).length,
    [members],
  );

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (roleFilter !== 'ALL' && m.role_code !== roleFilter) return false;
      const isEffectivelyActive = m.is_active && m.membership_active;
      if (statusFilter === 'ACTIVE' && !isEffectivelyActive) return false;
      if (statusFilter === 'DEACTIVATED' && isEffectivelyActive) return false;
      if (statusFilter === 'PENDING' && !m.invite_pending && !m.must_change_password) {
        return false;
      }
      if (!q) return true;
      return (
        m.full_name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q) ||
        (m.job_title ?? '').toLowerCase().includes(q)
      );
    });
  }, [members, searchQuery, roleFilter, statusFilter]);

  const stats = useMemo(() => {
    const active = members.filter((m) => m.is_active && m.membership_active).length;
    const pending = members.filter((m) => m.invite_pending || m.must_change_password).length;
    const withPin = members.filter((m) => m.has_pin).length;
    return { total: members.length, active, pending, withPin };
  }, [members]);

  async function handleCreated(res: CreateTeamMemberResponse) {
    await loadRoster();
    setNoticeMsg(`Added ${res.member.full_name} to the shop team.`);
    setSharePayload({
      fullName: res.member.full_name,
      email: res.member.email,
      roleCode: res.member.role_code,
      mode: res.mode,
      attachedExistingOrgUser: res.attached_existing_org_user,
      inviteUrl: res.invite_url,
      inviteExpiresAt: res.invite_expires_at,
      tempPassword: res.temp_password,
    });
  }

  async function handleMemberUpdated(updated: TeamMemberDetailDto, message: string) {
    setMembers((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    setSelectedMember(updated);
    setNoticeMsg(message);
  }

  async function handleCredentialsIssued(res: ResetMemberPasswordResponse) {
    await loadRoster();
    setSelectedMember(res.member);
    setSharePayload({
      fullName: res.member.full_name,
      email: res.member.email,
      roleCode: res.member.role_code,
      mode: res.mode,
      inviteUrl: res.invite_url,
      inviteExpiresAt: res.invite_expires_at,
      tempPassword: res.temp_password,
    });
  }

  return (
    <div
      data-testid="z72-team-access-section"
      className="flex flex-col gap-4 min-w-0 w-full max-w-full"
    >
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <Card density="compact" padding="md">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase text-[var(--text-muted)]">
            <span>Team Members</span>
            <Badge variant="pass" size="sm">
              $0 / seat
            </Badge>
          </div>
          <div className="text-2xl font-extrabold text-[var(--text-primary)] mt-1">
            {stats.total}
          </div>
          <div className="text-xs text-[var(--text-secondary)]">Unlimited staff accounts</div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
            Active Logins
          </div>
          <div className="text-2xl font-extrabold text-[var(--pass-fg)] mt-1">
            {stats.active}
          </div>
          <div className="text-xs text-[var(--text-secondary)]">Enabled in this shop</div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
            Pending Setup / Reset
          </div>
          <div className="text-2xl font-extrabold text-[var(--monitor-fg)] mt-1">
            {stats.pending}
          </div>
          <div className="text-xs text-[var(--text-secondary)]">Invites or temp passwords</div>
        </Card>

        <Card density="compact" padding="md">
          <div className="text-xs font-semibold uppercase text-[var(--text-muted)]">
            Bay PINs Configured
          </div>
          <div className="text-2xl font-extrabold text-[var(--accent-primary)] mt-1">
            {stats.withPin}
          </div>
          <div className="text-xs text-[var(--text-secondary)]">4–6 digit floor logins</div>
        </Card>
      </div>

      {/* Filters & Add CTA */}
      <Card density="compact" padding="md" className="flex flex-col gap-3 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-2.5 flex-1 min-w-0">
            <div className="flex-1 min-w-[200px]">
              <Input
                label="Search Team"
                placeholder="Name, email, or job title..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                leftAdornment={<Search className="h-4 w-4" aria-hidden="true" />}
                data-testid="team-search-input"
              />
            </div>
            <div className="min-w-[160px]">
              <Select
                label="Role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
              >
                <option value="ALL">All Roles</option>
                {Object.entries(ROLE_DISPLAY_LABELS).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-[160px]">
              <Select
                label="Status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(
                    e.target.value as 'ALL' | 'ACTIVE' | 'PENDING' | 'DEACTIVATED',
                  )
                }
              >
                <option value="ALL">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="PENDING">Invite / Reset Pending</option>
                <option value="DEACTIVATED">Deactivated</option>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="ghost"
              size="compact"
              loading={loading}
              onClick={() => void loadRoster()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Refresh
            </Button>
            <Button
              type="button"
              variant="primary"
              size="compact"
              onClick={() => setAddOpen(true)}
              leftIcon={<UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="team-add-employee-btn"
            >
              + Add Employee
            </Button>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold flex items-center gap-2"
          >
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="team-notice-banner"
            className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{noticeMsg}</span>
            <button
              type="button"
              onClick={() => setNoticeMsg(null)}
              className="underline text-xs cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}
      </Card>

      {/* Roster Table */}
      <Card density="compact" padding="none" className="overflow-hidden min-w-0 w-full max-w-full">
        <div className="relative w-full max-w-full min-w-0 overflow-x-auto">
          <table
            data-testid="z72-team-roster-table"
            className="w-full text-left border-collapse text-xs tabular-nums"
          >
            <thead>
              <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                <th className="py-2.5 px-3">Employee</th>
                <th className="py-2.5 px-3">Contact</th>
                <th className="py-2.5 px-3">Role &amp; Permissions</th>
                <th className="py-2.5 px-3">Access &amp; PIN Status</th>
                <th className="py-2.5 px-3">Last Login</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {filteredMembers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-3 text-center text-[var(--text-muted)]">
                    <Users className="h-5 w-5 mx-auto mb-1 opacity-60" aria-hidden="true" />
                    No team members match the current filters.
                  </td>
                </tr>
              ) : (
                filteredMembers.map((m) => {
                  const isEffectivelyActive = m.is_active && m.membership_active;
                  const overrideCount = Object.keys(m.permission_overrides ?? {}).length;
                  return (
                    <tr
                      key={m.id}
                      data-testid={`team-member-row-${m.email}`}
                      className="hover:bg-[var(--bg-surface)]"
                    >
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                          <span>{m.full_name}</span>
                          {m.id === actorUserId && (
                            <Badge variant="outline" size="sm">
                              You
                            </Badge>
                          )}
                        </div>
                        {m.job_title && (
                          <div className="text-xs text-[var(--text-secondary)]">
                            {m.job_title}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        <div className="mono-code text-[var(--text-primary)]">{m.email}</div>
                        {m.phone && (
                          <div className="text-xs text-[var(--text-secondary)]">
                            {formatUsPhoneDisplay(m.phone)}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="accent" size="sm">
                            {formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, m.role_code)}
                          </Badge>
                          {overrideCount > 0 && (
                            <Badge variant="monitor" size="sm">
                              {overrideCount} custom
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] mt-0.5">
                          {m.effective_permissions.length} of 16 permissions
                        </div>
                      </td>

                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge
                            variant={isEffectivelyActive ? 'pass' : 'urgent'}
                            size="sm"
                            data-testid={`team-member-status-${m.email}`}
                          >
                            {isEffectivelyActive ? 'Active' : 'Deactivated'}
                          </Badge>
                          {m.invite_pending && (
                            <Badge variant="monitor" size="sm">
                              Invite Pending
                            </Badge>
                          )}
                          {m.must_change_password && (
                            <Badge variant="monitor" size="sm">
                              Must Change Password
                            </Badge>
                          )}
                          {m.has_pin && (
                            <Badge variant="outline" size="sm">
                              <KeyRound className="h-3 w-3" aria-hidden="true" />
                              <span>Bay PIN Set</span>
                            </Badge>
                          )}
                          {m.pin_locked_until && (
                            <Badge variant="urgent" solid size="sm">
                              PIN Locked
                            </Badge>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 align-top whitespace-nowrap text-[var(--text-secondary)]">
                        {m.last_login_at
                          ? new Date(m.last_login_at).toLocaleDateString()
                          : 'Never signed in'}
                      </td>

                      <td className="py-2.5 px-3 text-right align-top whitespace-nowrap">
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() => setSelectedMember(m)}
                          data-testid={`team-manage-member-${m.email}`}
                        >
                          Manage
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <AddEmployeeModal
        open={addOpen}
        actorRole={actorRole}
        canViewPayRates={canViewPayRates}
        onClose={() => setAddOpen(false)}
        onCreated={handleCreated}
      />

      <TeamMemberModal
        member={selectedMember}
        actorUserId={actorUserId}
        actorRole={actorRole}
        actorEffectivePermissions={actorEffectivePermissions}
        canViewPayRates={canViewPayRates}
        isLastActiveOwner={
          Boolean(
            selectedMember &&
              selectedMember.role_code === 'OWNER' &&
              selectedMember.is_active &&
              selectedMember.membership_active &&
              activeOwnersCount <= 1,
          )
        }
        onClose={() => setSelectedMember(null)}
        onUpdated={handleMemberUpdated}
        onCredentialsIssued={handleCredentialsIssued}
      />

      <CredentialsShareModal
        payload={sharePayload}
        onClose={() => setSharePayload(null)}
      />
    </div>
  );
}
