'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ExternalLink,
  FileDown,
  KeyRound,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Truck,
  UserPlus,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader, CardTitle, Input, QrCodeSvg, Select } from '@/components/ui';
import { useCounterShell } from '@/components/counter/CounterShell';
import { AddPmRuleModal, MarkPmServicedModal } from '@/components/counter/fleet/FleetPmModals';
import type { Customer } from '@openmechanic/contracts';
import {
  ApiError,
  fleetApi,
  intakeApi,
  type CreateFleetPmRuleBody,
  type FleetAccountDetailResponse,
  type FleetAccountSummary,
  type FleetPortalPmRuleDTO,
  type FleetPortalTokenCreateResponse,
  type FleetStaffVehicleDetail,
  type MarkFleetPmServicedBody,
} from '@/lib/api-client';
import {
  formatCentsBigInt,
  formatCentsPlainInput,
  parseDollarsToCentsInt,
} from '@/lib/payroll-format';
import {
  FLEET_DOT_STATUS_META,
  FLEET_PM_STATUS_META,
  buildVehicleDisplayName,
  extractFleetAccountIdentity,
  extractFleetAccountsList,
  extractFleetStatement,
  extractFleetTokensList,
  formatUtilizationBps,
  getPmTierLabel,
  resolveTokenLifecycleStatus,
} from '@/lib/fleet-format';

type FleetTab = 'pm' | 'approvals' | 'billing' | 'portal';

export function FleetHubClient() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? null;
  const canMutatePolicyAndTokens =
    roleCode === 'OWNER' ||
    roleCode === 'MANAGER' ||
    roleCode === 'SERVICE_ADVISOR' ||
    roleCode === 'BOOKKEEPER';
  const canMutatePm =
    roleCode === 'OWNER' || roleCode === 'MANAGER' || roleCode === 'SERVICE_ADVISOR';
  const canViewBilling = roleCode !== 'TECH';

  const [activeTab, setActiveTab] = useState<FleetTab>('pm');
  const [accounts, setAccounts] = useState<FleetAccountSummary[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [detail, setDetail] = useState<FleetAccountDetailResponse | null>(null);
  const [retailCandidates, setRetailCandidates] = useState<Customer[]>([]);
  const [promoteCustomerId, setPromoteCustomerId] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // PM Modals
  const [addPmVehicle, setAddPmVehicle] = useState<FleetStaffVehicleDetail | null>(null);
  const [servicingRule, setServicingRule] = useState<{
    rule: FleetPortalPmRuleDTO;
    odometer: number | null;
  } | null>(null);

  // Policy Form State
  const [poRequired, setPoRequired] = useState(true);
  const [poRegex, setPoRegex] = useState('');
  const [autoCapDollars, setAutoCapDollars] = useState('1500.00');
  const [netTermsDays, setNetTermsDays] = useState('30');
  const [creditLimitDollars, setCreditLimitDollars] = useState('15000.00');
  const [billingEmail, setBillingEmail] = useState('');
  const [accountCode, setAccountCode] = useState('');
  const [billingCycleDay, setBillingCycleDay] = useState('1');
  const [requireDotTracking, setRequireDotTracking] = useState(true);
  const [pmDueMiles, setPmDueMiles] = useState('500');
  const [pmDueDays, setPmDueDays] = useState('14');
  const [dotWindowDays, setDotWindowDays] = useState('30');
  const [managerName, setManagerName] = useState('');
  const [managerPhone, setManagerPhone] = useState('');
  const [managerEmail, setManagerEmail] = useState('');
  const [policyNotes, setPolicyNotes] = useState('');

  // Portal Invite Form State
  const [tokenLabel, setTokenLabel] = useState('Fleet Manager Portal');
  const [tokenRecipientName, setTokenRecipientName] = useState('');
  const [tokenRecipientEmail, setTokenRecipientEmail] = useState('');
  const [canApproveEst, setCanApproveEst] = useState(true);
  const [canViewStmt, setCanViewStmt] = useState(true);
  const [canViewDot, setCanViewDot] = useState(true);
  const [expiresInDays, setExpiresInDays] = useState('30');
  const [latestIssuedToken, setLatestIssuedToken] =
    useState<FleetPortalTokenCreateResponse | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const hydratePolicyForm = useCallback((d: FleetAccountDetailResponse | null) => {
    const acct = extractFleetAccountIdentity(d);
    const pol = d?.policy;
    setPoRequired(pol?.po_required ?? true);
    setPoRegex(pol?.po_regex_pattern ?? '');
    setAutoCapDollars(
      pol?.auto_approve_cap_cents !== null && pol?.auto_approve_cap_cents !== undefined
        ? formatCentsPlainInput(pol.auto_approve_cap_cents)
        : '',
    );
    setNetTermsDays(String(acct?.net_terms_days ?? 30));
    setCreditLimitDollars(
      acct?.credit_limit_cents !== null && acct?.credit_limit_cents !== undefined
        ? formatCentsPlainInput(acct.credit_limit_cents)
        : '',
    );
    setBillingEmail(acct?.billing_email ?? '');
    setAccountCode(acct?.account_code ?? '');
    setBillingCycleDay(String(pol?.billing_cycle_day ?? 1));
    setRequireDotTracking(pol?.require_dot_tracking ?? true);
    setPmDueMiles(String(pol?.pm_due_soon_miles ?? 500));
    setPmDueDays(String(pol?.pm_due_soon_days ?? 14));
    setDotWindowDays(String(pol?.dot_expiring_window_days ?? 30));
    setManagerName(pol?.fleet_manager_name ?? '');
    setManagerPhone(pol?.fleet_manager_phone ?? '');
    setManagerEmail(pol?.fleet_manager_email ?? '');
    setPolicyNotes(pol?.notes ?? '');
  }, []);

  const loadAccountDetail = useCallback(
    async (customerId: string) => {
      setSelectedCustomerId(customerId);
      try {
        const res = await fleetApi.getAccount(customerId);
        setDetail(res);
        hydratePolicyForm(res);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError ? err.message : 'Unable to load fleet account details.',
        );
      }
    },
    [hydratePolicyForm],
  );

  const loadHub = useCallback(
    async (preferredCustomerId?: string | null) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [accountsRes, custRes] = await Promise.all([
          fleetApi.listAccounts(),
          intakeApi.listCustomers().catch(() => ({ customers: [] as Customer[] })),
        ]);
        const list = extractFleetAccountsList(accountsRes);
        setAccounts(list);
        const nonFleet = custRes.customers.filter(
          (c) => c.customer_type !== 'FLEET',
        );
        setRetailCandidates(nonFleet);
        if (nonFleet[0] && !promoteCustomerId) {
          setPromoteCustomerId(nonFleet[0].id);
        }

        const queryCust =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('customerId')
            : null;
        const desiredId = preferredCustomerId ?? selectedCustomerId ?? queryCust;
        const target =
          (desiredId &&
            list.find((a) => (a.customer_id || a.id) === desiredId)) ??
          list[0] ??
          null;
        const targetId = target ? target.customer_id || target.id || null : null;

        if (targetId) {
          await loadAccountDetail(targetId);
        } else {
          setSelectedCustomerId(null);
          setDetail(null);
        }
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError ? err.message : 'Unable to load Commercial Fleet Hub.',
        );
      } finally {
        setLoading(false);
      }
    },
    [loadAccountDetail, promoteCustomerId, selectedCustomerId],
  );

  useEffect(() => {
    if (!authChecked) return;
    void loadHub();
  }, [authChecked, loadHub]);

  async function handlePromoteCustomer() {
    if (!promoteCustomerId) return;
    setBusyKey('promote');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await fleetApi.enableAccount(promoteCustomerId);
      await loadHub(promoteCustomerId);
      setPromoteCustomerId('');
      setNoticeMsg('Customer promoted to Commercial Fleet Account with default Net-30 policy.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to promote customer.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSavePolicy(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCustomerId) return;
    setErrorMsg(null);
    setNoticeMsg(null);

    const capCents = autoCapDollars.trim()
      ? parseDollarsToCentsInt(autoCapDollars, false)
      : null;
    if (autoCapDollars.trim() && capCents === null) {
      setErrorMsg('Auto-approve cap must be a valid non-negative dollar amount.');
      return;
    }

    const limitCents = creditLimitDollars.trim()
      ? parseDollarsToCentsInt(creditLimitDollars, false)
      : null;
    if (creditLimitDollars.trim() && limitCents === null) {
      setErrorMsg('Credit limit must be a valid non-negative dollar amount.');
      return;
    }

    setBusyKey('policy');
    try {
      await fleetApi.upsertPolicy(selectedCustomerId, {
        po_required: poRequired,
        po_regex_pattern: poRegex.trim() || null,
        auto_approve_cap_cents: capCents,
        net_terms_days: Number.parseInt(netTermsDays || '30', 10) || 0,
        credit_limit_cents: limitCents,
        billing_email: billingEmail.trim() || null,
        account_code: accountCode.trim() || null,
        billing_cycle_day: Math.min(28, Math.max(1, Number.parseInt(billingCycleDay || '1', 10) || 1)),
        require_dot_tracking: requireDotTracking,
        pm_due_soon_miles: Number.parseInt(pmDueMiles || '500', 10) || 500,
        pm_due_soon_days: Number.parseInt(pmDueDays || '14', 10) || 14,
        dot_expiring_window_days: Number.parseInt(dotWindowDays || '30', 10) || 30,
        fleet_manager_name: managerName.trim() || null,
        fleet_manager_phone: managerPhone.trim() || null,
        fleet_manager_email: managerEmail.trim() || null,
        notes: policyNotes.trim() || null,
      });
      await loadHub(selectedCustomerId);
      setNoticeMsg('Fleet account policy, spending cap & Net-30 terms saved.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to save fleet policy.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreatePmRule(body: CreateFleetPmRuleBody) {
    if (!selectedCustomerId || !addPmVehicle) return;
    await fleetApi.createPmRule(selectedCustomerId, addPmVehicle.id, body);
    await loadHub(selectedCustomerId);
    setNoticeMsg('PM / DOT schedule added.');
  }

  async function handleMarkServiced(body: MarkFleetPmServicedBody) {
    if (!selectedCustomerId || !servicingRule) return;
    await fleetApi.markPmServiced(servicingRule.rule.id, body);
    await loadHub(selectedCustomerId);
    setNoticeMsg('PM rule marked serviced and next due targets advanced.');
  }

  async function handleDeletePmRule(ruleId: string) {
    if (!selectedCustomerId) return;
    setBusyKey(`del:${ruleId}`);
    setErrorMsg(null);
    try {
      await fleetApi.deletePmRule(ruleId);
      await loadHub(selectedCustomerId);
      setNoticeMsg('PM rule deleted.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to delete PM rule.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleGenerateToken(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCustomerId) return;
    setBusyKey('token');
    setErrorMsg(null);
    setNoticeMsg(null);
    setCopiedLink(false);
    try {
      const res = await fleetApi.createPortalToken(selectedCustomerId, {
        label: tokenLabel.trim() || 'Fleet Manager Portal',
        recipient_name: tokenRecipientName.trim() || null,
        recipient_email: tokenRecipientEmail.trim() || null,
        can_approve_estimates: canApproveEst,
        can_view_statements: canViewStmt,
        can_view_dot_compliance: canViewDot,
        expires_in_days: Math.min(365, Math.max(1, Number.parseInt(expiresInDays || '30', 10) || 30)),
      });
      setLatestIssuedToken(res);
      await loadHub(selectedCustomerId);
      setNoticeMsg('256-bit Fleet Manager Portal invite generated.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to generate portal invite.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRevokeToken(tokenId: string) {
    if (!selectedCustomerId) return;
    setBusyKey(`revoke:${tokenId}`);
    setErrorMsg(null);
    try {
      await fleetApi.revokePortalToken(tokenId);
      await loadHub(selectedCustomerId);
      setNoticeMsg('Fleet portal link revoked.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to revoke portal link.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDownloadCsv() {
    if (!selectedCustomerId) return;
    setBusyKey('csv');
    setErrorMsg(null);
    try {
      const url = fleetApi.getConsolidatedStatementCsvUrl(selectedCustomerId);
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        setErrorMsg(`CSV export failed (${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `fleet-statement-${accountCode || selectedCustomerId}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
      setNoticeMsg('Downloaded consolidated fleet AR statement CSV.');
    } catch {
      setErrorMsg('Failed to download consolidated statement CSV.');
    } finally {
      setBusyKey(null);
    }
  }

  const kpiTotals = useMemo(() => {
    let vehicles = 0;
    let alerts = 0;
    let openAr = 0;
    for (const a of accounts) {
      vehicles += a.vehicle_count;
      alerts +=
        a.overdue_pm_count +
        a.due_soon_pm_count +
        (a.dot_alert_count ?? (a.dot_expired_count ?? 0) + (a.dot_expiring_30d_count ?? 0));
      openAr += a.open_ar_cents;
    }
    return { vehicles, alerts, openAr };
  }, [accounts]);

  const activeIdentity = extractFleetAccountIdentity(detail);
  const activeTokens = extractFleetTokensList(detail);
  const activeStatement = extractFleetStatement(detail);
  const activeVehicles = detail?.vehicles ?? [];
  const activeApprovals = detail?.pending_approvals ?? [];
  const activePoAuths = detail?.po_authorizations ?? [];

  const issuedPortalRelativeUrl = latestIssuedToken
    ? latestIssuedToken.portal_path ||
      latestIssuedToken.portal_url ||
      `/fleet/${latestIssuedToken.raw_token}`
    : null;
  const issuedPortalFullUrl =
    issuedPortalRelativeUrl && typeof window !== 'undefined'
      ? issuedPortalRelativeUrl.startsWith('http')
        ? issuedPortalRelativeUrl
        : `${window.location.origin}${issuedPortalRelativeUrl}`
      : issuedPortalRelativeUrl;

  return (
    <div
      data-testid="z65-fleet-hub"
      className="flex flex-col gap-4 min-w-0 max-w-full overflow-x-clip"
    >
      <div data-testid="fleet-hub-page" className="flex flex-col gap-4 min-w-0">
        {/* Header Bar */}
        <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0 flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Truck className="h-5 w-5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
              <h1 className="text-base sm:text-lg font-extrabold text-[var(--text-primary)]">
                Commercial Fleet Hub · PM, DOT &amp; Net-30 Billing
              </h1>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Manage fleet spending caps, PO enforcement, mileage/day preventive maintenance schedules, FMCSA DOT compliance, and Fleet Manager Portal links.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canMutatePolicyAndTokens && retailCandidates.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="Select customer to promote to fleet"
                  value={promoteCustomerId}
                  onChange={(e) => setPromoteCustomerId(e.target.value)}
                  className="min-h-[34px] rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
                >
                  {retailCandidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {[c.first_name, c.last_name].filter(Boolean).join(' ') ||
                        c.company_name ||
                        c.email ||
                        c.id}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  loading={busyKey === 'promote'}
                  onClick={() => void handlePromoteCustomer()}
                  leftIcon={<UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="fleet-promote-customer-btn"
                >
                  + Promote Customer to Fleet
                </Button>
              </div>
            )}
            <Button
              type="button"
              size="compact"
              variant="secondary"
              loading={loading}
              onClick={() => void loadHub()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Refresh
            </Button>
          </div>
        </section>

        {/* Global Fleet KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Fleet Accounts
            </div>
            <div className="text-xl font-extrabold text-[var(--text-primary)] mt-0.5">
              {accounts.length}
            </div>
          </Card>
          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Tracked Vehicles
            </div>
            <div className="text-xl font-extrabold text-[var(--text-primary)] mt-0.5">
              {kpiTotals.vehicles}
            </div>
          </Card>
          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              PM &amp; DOT Alerts
            </div>
            <div className="text-xl font-extrabold text-[var(--monitor-fg)] mt-0.5">
              {kpiTotals.alerts}
            </div>
          </Card>
          <Card density="compact" padding="sm">
            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
              Open Fleet AR Balance
            </div>
            <div className="text-xl font-extrabold text-[var(--accent-primary)] mt-0.5">
              {canViewBilling ? formatCentsBigInt(kpiTotals.openAr) : 'Restricted'}
            </div>
          </Card>
        </div>

        {errorMsg && (
          <div
            role="alert"
            data-testid="fleet-error-banner"
            className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {noticeMsg && (
          <div
            role="status"
            data-testid="fleet-notice-banner"
            className="rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2"
          >
            <span>{noticeMsg}</span>
            <button
              type="button"
              onClick={() => setNoticeMsg(null)}
              className="underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {accounts.length === 0 && !loading ? (
          <Card density="compact" padding="md">
            <div className="text-sm font-bold text-[var(--text-primary)]">
              No Fleet Accounts Found
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              Use <strong>+ Promote Customer to Fleet</strong> above or create a Fleet customer in{' '}
              <Link href="/counter/customers" className="underline font-semibold">
                Customers &amp; Cars
              </Link>
              .
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
            {/* Left Account Switcher */}
            <aside className="lg:col-span-3 flex flex-col gap-2 min-w-0">
              <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)] px-1">
                Fleet Accounts ({accounts.length})
              </div>
              <div className="flex flex-col gap-2">
                {accounts.map((acct) => {
                  const id = acct.customer_id || acct.id || '';
                  const isSelected = id === selectedCustomerId;
                  const alertCount =
                    acct.overdue_pm_count +
                    acct.due_soon_pm_count +
                    (acct.dot_alert_count ??
                      (acct.dot_expired_count ?? 0) + (acct.dot_expiring_30d_count ?? 0));
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => void loadAccountDetail(id)}
                      data-testid={`fleet-account-item-${id}`}
                      className={[
                        'w-full text-left rounded-xl border p-3 flex flex-col gap-1 cursor-pointer transition-colors',
                        isSelected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                      ].join(' ')}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs sm:text-sm truncate">
                          {acct.company_name || acct.display_name}
                        </span>
                        {acct.account_code && (
                          <span
                            className={[
                              'mono-code text-[11px] font-semibold shrink-0',
                              isSelected
                                ? 'text-[var(--accent-solid-fg)]'
                                : 'text-[var(--text-secondary)]',
                            ].join(' ')}
                          >
                            {acct.account_code}
                          </span>
                        )}
                      </div>
                      <div
                        className={[
                          'text-[11px] flex flex-wrap gap-2 tabular-nums',
                          isSelected
                            ? 'text-[var(--accent-solid-fg)]'
                            : 'text-[var(--text-secondary)]',
                        ].join(' ')}
                      >
                        <span>{acct.vehicle_count} units</span>
                        <span>· Net {acct.net_terms_days}</span>
                        {alertCount > 0 && <span>· {alertCount} alerts</span>}
                      </div>
                      {canViewBilling && (
                        <div className="text-[11px] font-semibold tabular-nums">
                          AR: {formatCentsBigInt(acct.open_ar_cents)}
                          {acct.credit_limit_cents !== null
                            ? ` / ${formatCentsBigInt(acct.credit_limit_cents)}`
                            : ''}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Active Account Workspace */}
            <div className="lg:col-span-9 flex flex-col gap-3 min-w-0">
              {activeIdentity && (
                <Card density="compact" padding="md" className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Building2
                          className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                          aria-hidden="true"
                        />
                        <h2 className="text-base font-extrabold text-[var(--text-primary)]">
                          {activeIdentity.company_name || activeIdentity.display_name}
                        </h2>
                        {activeIdentity.account_code && (
                          <Badge variant="accent" mono size="sm">
                            {activeIdentity.account_code}
                          </Badge>
                        )}
                        <Badge variant="neutral" size="sm">
                          Net {activeIdentity.net_terms_days}
                        </Badge>
                      </div>
                      <div className="text-xs text-[var(--text-secondary)] mt-0.5 flex flex-wrap gap-2">
                        {activeIdentity.billing_email && (
                          <span>Billing: {activeIdentity.billing_email}</span>
                        )}
                        {detail?.policy?.fleet_manager_name && (
                          <span>
                            · Manager: {detail.policy.fleet_manager_name}
                            {detail.policy.fleet_manager_phone
                              ? ` (${detail.policy.fleet_manager_phone})`
                              : ''}
                          </span>
                        )}
                      </div>
                    </div>

                    <Link
                      href={`/counter/customers/${activeIdentity.id}/statement`}
                      className="min-h-[32px] px-3 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
                    >
                      <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Record Batch AR Payment →</span>
                    </Link>
                  </div>
                </Card>
              )}

              {/* Workspace Tabs */}
              <div
                role="tablist"
                aria-label="Fleet hub workspace tabs"
                className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2"
              >
                {[
                  { id: 'pm' as const, label: `Vehicles & PM / DOT (${activeVehicles.length})`, testId: 'fleet-tab-pm' },
                  {
                    id: 'approvals' as const,
                    label: `Pending Approvals & PO Log (${activeApprovals.length})`,
                    testId: 'fleet-tab-approvals',
                  },
                  { id: 'billing' as const, label: 'Consolidated Billing', testId: 'fleet-tab-billing' },
                  {
                    id: 'portal' as const,
                    label: `Policy & Portal Links (${activeTokens.length})`,
                    testId: 'fleet-tab-portal',
                  },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    data-testid={tab.testId}
                    className={[
                      'min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors',
                      activeTab === tab.id
                        ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)]'
                        : 'bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                    ].join(' ')}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* TAB 1: Vehicles & PM / DOT */}
              {activeTab === 'pm' && (
                <div className="flex flex-col gap-3 min-w-0">
                  {activeVehicles.length === 0 ? (
                    <Card density="compact" padding="md" className="text-xs text-[var(--text-secondary)]">
                      No vehicles registered on this fleet account yet.
                    </Card>
                  ) : (
                    activeVehicles.map((veh, vIdx) => {
                      const pmMeta = FLEET_PM_STATUS_META[veh.worst_pm_status];
                      const dotMeta = FLEET_DOT_STATUS_META[veh.dot_status];
                      const activeRo = veh.active_ro ?? veh.active_ros?.[0] ?? null;
                      return (
                        <Card
                          key={veh.id}
                          density="compact"
                          padding="md"
                          data-testid={`fleet-vehicle-card-${veh.id}`}
                          className="flex flex-col gap-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-extrabold text-[var(--text-primary)]">
                                  {buildVehicleDisplayName(veh)}
                                </span>
                                <Badge variant={pmMeta.variant} size="sm">
                                  PM: {pmMeta.label}
                                </Badge>
                                <Badge variant={dotMeta.variant} size="sm">
                                  {dotMeta.label}
                                </Badge>
                                {activeRo && (
                                  <Link
                                    href={`/counter/ro/${activeRo.id}`}
                                    className="inline-flex items-center gap-1 rounded border border-[var(--accent-primary)] px-2 py-0.5 text-[11px] font-bold text-[var(--accent-primary)]"
                                  >
                                    RO #{activeRo.ro_number} (
                                    {(activeRo.lane_status || activeRo.lane || activeRo.status || 'OPEN').replace(
                                      /_/g,
                                      ' ',
                                    )}
                                    )
                                  </Link>
                                )}
                              </div>
                              <div className="text-xs text-[var(--text-secondary)] flex flex-wrap gap-2 mt-0.5">
                                {veh.vin && <span className="mono-code">VIN {veh.vin}</span>}
                                {veh.license_plate && (
                                  <span className="mono-code">
                                    {veh.plate_state ? `${veh.plate_state} ` : ''}
                                    {veh.license_plate}
                                  </span>
                                )}
                                <span className="tabular-nums">
                                  Odometer:{' '}
                                  {veh.odometer_last !== null
                                    ? `${veh.odometer_last.toLocaleString()} ${veh.odometer_unit.toLowerCase()}`
                                    : 'Not Recorded'}
                                </span>
                              </div>
                            </div>

                            {canMutatePm && (
                              <Button
                                type="button"
                                size="compact"
                                variant="secondary"
                                onClick={() => setAddPmVehicle(veh)}
                                leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                                data-testid={
                                  vIdx === 0
                                    ? 'fleet-add-pm-btn'
                                    : `fleet-add-pm-btn-${veh.id}`
                                }
                              >
                                Add PM / DOT Rule
                              </Button>
                            )}
                          </div>

                          {veh.pm_rules.length === 0 ? (
                            <p className="text-xs text-[var(--text-muted)]">
                              No preventive maintenance or DOT schedules on this unit yet.
                            </p>
                          ) : (
                            <div className="flex flex-col gap-2">
                              {veh.pm_rules.map((rule) => {
                                const rMeta = FLEET_PM_STATUS_META[rule.pm_status];
                                const dMeta = FLEET_DOT_STATUS_META[rule.dot_status];
                                return (
                                  <div
                                    key={rule.id}
                                    data-testid={`fleet-pm-rule-${rule.id}`}
                                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                                  >
                                    <div className="min-w-0 flex flex-col gap-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge variant="accent" size="sm">
                                          {getPmTierLabel(rule.pm_tier, true)}
                                        </Badge>
                                        <span className="text-xs font-bold text-[var(--text-primary)]">
                                          {rule.title}
                                        </span>
                                        <Badge variant={rMeta.variant} size="sm">
                                          {rMeta.label}
                                        </Badge>
                                        {rule.dot_inspection_tracked && (
                                          <Badge variant={dMeta.variant} size="sm">
                                            {dMeta.label}
                                          </Badge>
                                        )}
                                      </div>
                                      <div className="text-[11px] text-[var(--text-secondary)] flex flex-wrap gap-2 tabular-nums">
                                        {rule.interval_miles && (
                                          <span>Every {rule.interval_miles.toLocaleString()} mi</span>
                                        )}
                                        {rule.interval_days && (
                                          <span>Every {rule.interval_days} days</span>
                                        )}
                                        {rule.next_due_mileage !== null && (
                                          <span>
                                            Next Due: {rule.next_due_mileage.toLocaleString()} mi
                                          </span>
                                        )}
                                        {rule.next_due_date && (
                                          <span>Due Date: {rule.next_due_date}</span>
                                        )}
                                        {rule.dot_inspection_tracked &&
                                          rule.dot_annual_due_date && (
                                            <span className="inline-flex items-center gap-1">
                                              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                                              DOT Due: {rule.dot_annual_due_date}
                                            </span>
                                          )}
                                      </div>
                                    </div>

                                    {canMutatePm && (
                                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                        <Button
                                          type="button"
                                          size="compact"
                                          variant="pass"
                                          onClick={() =>
                                            setServicingRule({
                                              rule,
                                              odometer: veh.odometer_last,
                                            })
                                          }
                                          leftIcon={
                                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                          }
                                          data-testid={`fleet-mark-serviced-${rule.id}`}
                                        >
                                          Mark Serviced
                                        </Button>
                                        <Button
                                          type="button"
                                          size="compact"
                                          variant="ghost"
                                          aria-label={`Delete ${rule.title}`}
                                          loading={busyKey === `del:${rule.id}`}
                                          onClick={() => void handleDeletePmRule(rule.id)}
                                          data-testid={`fleet-delete-pm-${rule.id}`}
                                        >
                                          <Trash2
                                            className="h-3.5 w-3.5 text-[var(--urgent-fg)]"
                                            aria-hidden="true"
                                          />
                                        </Button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </Card>
                      );
                    })
                  )}
                </div>
              )}

              {/* TAB 2: Pending Approvals & PO Log */}
              {activeTab === 'approvals' && (
                <div className="flex flex-col gap-3 min-w-0">
                  <Card density="compact" padding="md" className="flex flex-col gap-2.5">
                    <CardTitle>Estimates Awaiting Fleet PO ({activeApprovals.length})</CardTitle>
                    {activeApprovals.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        No sent revisions are currently awaiting authorization for this account.
                      </p>
                    ) : (
                      activeApprovals.map((pa) => (
                        <div
                          key={pa.ro_revision_id}
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-extrabold tabular-nums">
                                RO #{pa.ro_number}
                              </span>
                              <span className="font-semibold text-[var(--text-primary)]">
                                {pa.vehicle_label}
                              </span>
                              <Badge
                                variant={pa.within_auto_approve_cap ? 'pass' : 'monitor'}
                                size="sm"
                              >
                                {pa.within_auto_approve_cap
                                  ? 'Within Auto-Approve Cap'
                                  : `Over Cap +${formatCentsBigInt(pa.over_cap_cents)}`}
                              </Badge>
                            </div>
                            <span className="text-[var(--text-secondary)] tabular-nums">
                              Total: {formatCentsBigInt(pa.grand_total_cents)} · Rev v
                              {pa.revision_number}
                            </span>
                          </div>
                          <Link
                            href={`/counter/ro/${pa.ro_id}`}
                            className="min-h-[32px] px-3 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1"
                          >
                            <span>Open Estimate</span>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          </Link>
                        </div>
                      ))
                    )}
                  </Card>

                  <Card density="compact" padding="md" className="flex flex-col gap-2.5">
                    <CardTitle>
                      Immutable PO Authorization History ({activePoAuths.length})
                    </CardTitle>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">RO #</th>
                            <th className="py-2 px-3">PO #</th>
                            <th className="py-2 px-3">Authorizer</th>
                            <th className="py-2 px-3">Decision</th>
                            <th className="py-2 px-3 text-right">Authorized Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {activePoAuths.length === 0 ? (
                            <tr>
                              <td
                                colSpan={6}
                                className="py-4 px-3 text-center text-[var(--text-muted)]"
                              >
                                No Fleet PO authorizations logged yet.
                              </td>
                            </tr>
                          ) : (
                            activePoAuths.map((po) => (
                              <tr key={po.id}>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  {new Date(po.authorized_at).toLocaleString()}
                                </td>
                                <td className="py-2 px-3 font-semibold whitespace-nowrap">
                                  <Link href={`/counter/ro/${po.ro_id}`} className="underline">
                                    #{po.ro_number ?? '—'}
                                  </Link>
                                </td>
                                <td className="py-2 px-3 mono-code whitespace-nowrap">
                                  {po.fleet_po_number || '—'}
                                </td>
                                <td className="py-2 px-3">
                                  {po.authorizer_name} ({po.authorizer_contact})
                                </td>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  <Badge
                                    variant={po.decision === 'APPROVED' ? 'pass' : 'urgent'}
                                    size="sm"
                                  >
                                    {po.decision}
                                  </Badge>
                                </td>
                                <td className="py-2 px-3 text-right font-bold whitespace-nowrap">
                                  {formatCentsBigInt(po.authorized_total_cents)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                </div>
              )}

              {/* TAB 3: Consolidated Billing */}
              {activeTab === 'billing' && (
                <div className="flex flex-col gap-3 min-w-0">
                  {!canViewBilling ? (
                    <Card density="compact" padding="md" className="text-xs text-[var(--text-secondary)]">
                      Billing statements require Advisor, Bookkeeper, Manager, or Owner permissions.
                    </Card>
                  ) : !activeStatement ? (
                    <Card density="compact" padding="md" className="text-xs text-[var(--text-secondary)]">
                      No statement data loaded for this fleet account.
                    </Card>
                  ) : (
                    <Card density="compact" padding="md" className="flex flex-col gap-3">
                      <CardHeader className="mb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle>
                            Consolidated Net-{activeStatement.net_terms_days} Billing Statement
                          </CardTitle>
                          <Badge variant="accent" size="sm">
                            Open AR: {formatCentsBigInt(activeStatement.total_ar_cents)}
                          </Badge>
                        </div>
                        <div className="no-print flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            loading={busyKey === 'csv'}
                            onClick={() => void handleDownloadCsv()}
                            leftIcon={<FileDown className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid="fleet-download-statement-csv-btn"
                          >
                            Download CSV
                          </Button>
                          <Button
                            type="button"
                            size="compact"
                            variant="secondary"
                            onClick={() => window.print()}
                            leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
                          >
                            Print Statement
                          </Button>
                        </div>
                      </CardHeader>

                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 tabular-nums text-xs">
                        {[
                          { label: 'Current', val: activeStatement.aging.current_cents },
                          { label: '1–30 Days', val: activeStatement.aging.days_1_30_cents },
                          { label: '31–60 Days', val: activeStatement.aging.days_31_60_cents },
                          { label: '61–90 Days', val: activeStatement.aging.days_61_90_cents },
                          { label: '90+ Days', val: activeStatement.aging.days_90_plus_cents },
                        ].map((b) => (
                          <div
                            key={b.label}
                            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
                          >
                            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                              {b.label}
                            </div>
                            <div className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                              {formatCentsBigInt(b.val)}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs tabular-nums">
                          <thead>
                            <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                              <th className="py-2 px-3">Invoice / RO</th>
                              <th className="py-2 px-3">PO #</th>
                              <th className="py-2 px-3">Vehicle</th>
                              <th className="py-2 px-3">Due Date</th>
                              <th className="py-2 px-3 text-right">Total</th>
                              <th className="py-2 px-3 text-right">Balance Due</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)]">
                            {activeStatement.open_invoices.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={6}
                                  className="py-4 px-3 text-center text-[var(--text-muted)]"
                                >
                                  $0.00 open AR invoices.
                                </td>
                              </tr>
                            ) : (
                              activeStatement.open_invoices.map((inv) => (
                                <tr key={inv.invoice_id}>
                                  <td className="py-2 px-3 font-semibold whitespace-nowrap">
                                    #{inv.invoice_number} (RO #{inv.ro_number})
                                  </td>
                                  <td className="py-2 px-3 mono-code whitespace-nowrap">
                                    {inv.fleet_po_number || '—'}
                                  </td>
                                  <td className="py-2 px-3">{inv.vehicle_label || '—'}</td>
                                  <td className="py-2 px-3 whitespace-nowrap">
                                    {inv.ar_due_date ?? '—'}
                                    {inv.days_past_due > 0 ? ` (${inv.days_past_due}d)` : ''}
                                  </td>
                                  <td className="py-2 px-3 text-right whitespace-nowrap">
                                    {formatCentsBigInt(inv.grand_total_cents)}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold whitespace-nowrap">
                                    {formatCentsBigInt(inv.balance_due_cents)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </Card>
                  )}
                </div>
              )}

              {/* TAB 4: Policy & Portal Links */}
              {activeTab === 'portal' && (
                <div className="flex flex-col gap-4 min-w-0">
                  {/* Account Policy Form */}
                  <Card density="compact" padding="md">
                    <CardHeader>
                      <CardTitle>Account Policy, Spending Cap &amp; Net-30 Terms</CardTitle>
                    </CardHeader>
                    <form
                      onSubmit={(e) => void handleSavePolicy(e)}
                      className="flex flex-col gap-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <Input
                          label="Account Code"
                          mono
                          value={accountCode}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setAccountCode(e.target.value)}
                          placeholder="NBF-001"
                        />
                        <Input
                          label="Auto-Approve Spending Cap ($)"
                          inputMode="decimal"
                          value={autoCapDollars}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setAutoCapDollars(e.target.value)}
                          placeholder="1500.00"
                          data-testid="fleet-policy-cap-input"
                        />
                        <Input
                          label="Credit Limit ($)"
                          inputMode="decimal"
                          value={creditLimitDollars}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setCreditLimitDollars(e.target.value)}
                          placeholder="15000.00"
                        />
                        <Input
                          label="Net Terms (Days)"
                          type="number"
                          min="0"
                          max="365"
                          value={netTermsDays}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setNetTermsDays(e.target.value)}
                        />
                        <Input
                          label="Billing Email"
                          type="email"
                          value={billingEmail}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setBillingEmail(e.target.value)}
                        />
                        <Input
                          label="Billing Cycle Day (1–28)"
                          type="number"
                          min="1"
                          max="28"
                          value={billingCycleDay}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setBillingCycleDay(e.target.value)}
                        />
                        <Input
                          label="PO # Regex Pattern (Optional)"
                          mono
                          value={poRegex}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setPoRegex(e.target.value)}
                          placeholder="^PO-[0-9]{4,}$"
                          data-testid="fleet-policy-regex-input"
                        />
                        <Input
                          label="PM Due Soon Miles"
                          type="number"
                          min="0"
                          value={pmDueMiles}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setPmDueMiles(e.target.value)}
                        />
                        <Input
                          label="PM Due Soon Days"
                          type="number"
                          min="0"
                          value={pmDueDays}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setPmDueDays(e.target.value)}
                        />
                        <Input
                          label="DOT Expiring Window (Days)"
                          type="number"
                          min="1"
                          value={dotWindowDays}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setDotWindowDays(e.target.value)}
                        />
                        <Input
                          label="Fleet Manager Name"
                          value={managerName}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setManagerName(e.target.value)}
                        />
                        <Input
                          label="Fleet Manager Phone"
                          value={managerPhone}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setManagerPhone(e.target.value)}
                        />
                        <Input
                          label="Fleet Manager Email"
                          type="email"
                          value={managerEmail}
                          disabled={!canMutatePolicyAndTokens}
                          onChange={(e) => setManagerEmail(e.target.value)}
                        />
                        <div className="sm:col-span-2">
                          <Input
                            label="Policy Notes"
                            value={policyNotes}
                            disabled={!canMutatePolicyAndTokens}
                            onChange={(e) => setPolicyNotes(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-4 text-xs">
                        <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                          <input
                            type="checkbox"
                            checked={poRequired}
                            disabled={!canMutatePolicyAndTokens}
                            onChange={(e) => setPoRequired(e.target.checked)}
                            className="h-4 w-4 accent-[var(--accent-primary)]"
                          />
                          <span>Require PO # for Portal Estimate Approval</span>
                        </label>
                        <label className="inline-flex items-center gap-2 cursor-pointer font-semibold">
                          <input
                            type="checkbox"
                            checked={requireDotTracking}
                            disabled={!canMutatePolicyAndTokens}
                            onChange={(e) => setRequireDotTracking(e.target.checked)}
                            className="h-4 w-4 accent-[var(--accent-primary)]"
                          />
                          <span>Enable FMCSA DOT Annual Inspection Tracking</span>
                        </label>
                      </div>

                      {canMutatePolicyAndTokens && (
                        <div className="flex justify-end">
                          <Button
                            type="submit"
                            variant="primary"
                            size="compact"
                            loading={busyKey === 'policy'}
                            leftIcon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid="fleet-save-policy-btn"
                          >
                            Save Account Policy
                          </Button>
                        </div>
                      )}
                    </form>
                  </Card>

                  {/* Fleet Manager Portal Invites */}
                  <Card density="compact" padding="md" className="flex flex-col gap-3">
                    <CardHeader className="mb-0">
                      <div className="flex items-center gap-2">
                        <KeyRound
                          className="h-4 w-4 text-[var(--accent-primary)]"
                          aria-hidden="true"
                        />
                        <CardTitle>Fleet Manager Portal Links (256-Bit Token Scoped)</CardTitle>
                      </div>
                    </CardHeader>

                    {canMutatePolicyAndTokens && (
                      <form
                        onSubmit={(e) => void handleGenerateToken(e)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                          <Input
                            label="Invite Label"
                            value={tokenLabel}
                            onChange={(e) => setTokenLabel(e.target.value)}
                            required
                          />
                          <Input
                            label="Recipient Name"
                            value={tokenRecipientName}
                            onChange={(e) => setTokenRecipientName(e.target.value)}
                            placeholder="Travis Holden"
                          />
                          <Input
                            label="Recipient Email"
                            type="email"
                            value={tokenRecipientEmail}
                            onChange={(e) => setTokenRecipientEmail(e.target.value)}
                            placeholder="fleet@company.com"
                          />
                          <Input
                            label="Expires In (Days)"
                            type="number"
                            min="1"
                            max="365"
                            value={expiresInDays}
                            onChange={(e) => setExpiresInDays(e.target.value)}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                          <div className="flex flex-wrap gap-4">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                              <input
                                type="checkbox"
                                checked={canApproveEst}
                                onChange={(e) => setCanApproveEst(e.target.checked)}
                                className="h-4 w-4 accent-[var(--accent-primary)]"
                              />
                              <span>Approve Estimates w/ PO</span>
                            </label>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                              <input
                                type="checkbox"
                                checked={canViewStmt}
                                onChange={(e) => setCanViewStmt(e.target.checked)}
                                className="h-4 w-4 accent-[var(--accent-primary)]"
                              />
                              <span>View Consolidated Statements</span>
                            </label>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                              <input
                                type="checkbox"
                                checked={canViewDot}
                                onChange={(e) => setCanViewDot(e.target.checked)}
                                className="h-4 w-4 accent-[var(--accent-primary)]"
                              />
                              <span>View DOT Compliance</span>
                            </label>
                          </div>

                          <Button
                            type="submit"
                            variant="primary"
                            size="compact"
                            loading={busyKey === 'token'}
                            leftIcon={<KeyRound className="h-3.5 w-3.5" aria-hidden="true" />}
                            data-testid="generate-fleet-token-btn"
                          >
                            Generate Fleet Portal Link
                          </Button>
                        </div>
                      </form>
                    )}

                    {/* Freshly Issued Token Output + QR */}
                    {issuedPortalFullUrl && issuedPortalRelativeUrl && (
                      <div
                        data-testid="fleet-portal-link-output"
                        className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex flex-col gap-1.5">
                          <div className="text-xs font-bold">
                            One-Time Raw Portal URL (Copy now — only SHA-256 hash stored in DB):
                          </div>
                          <div className="mono-code text-xs bg-[var(--bg-canvas)] text-[var(--text-primary)] px-2.5 py-1.5 rounded border border-[var(--border-strong)] break-all">
                            {issuedPortalFullUrl}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="compact"
                              variant="secondary"
                              onClick={() => {
                                void navigator.clipboard
                                  ?.writeText(issuedPortalFullUrl)
                                  .then(() => setCopiedLink(true))
                                  .catch(() => undefined);
                              }}
                              leftIcon={
                                copiedLink ? (
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                )
                              }
                            >
                              {copiedLink ? 'Copied!' : 'Copy URL'}
                            </Button>
                            <Link
                              href={issuedPortalRelativeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid="fleet-portal-preview-link"
                              className="min-h-[32px] px-3 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1"
                            >
                              <span>Open Fleet Portal</span>
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            </Link>
                          </div>
                        </div>
                        <div className="bg-white p-1.5 rounded border border-[var(--border-subtle)] shrink-0 self-start">
                          <QrCodeSvg value={issuedPortalFullUrl} size={76} />
                        </div>
                      </div>
                    )}

                    {/* Issued Tokens List */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-surface-alt)] text-[var(--text-secondary)]">
                            <th className="py-2 px-3">Label &amp; Recipient</th>
                            <th className="py-2 px-3">Scopes</th>
                            <th className="py-2 px-3">Status</th>
                            <th className="py-2 px-3">Expires</th>
                            <th className="py-2 px-3 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {activeTokens.length === 0 ? (
                            <tr>
                              <td
                                colSpan={5}
                                className="py-4 px-3 text-center text-[var(--text-muted)]"
                              >
                                No Fleet Portal links issued for this account yet.
                              </td>
                            </tr>
                          ) : (
                            activeTokens.map((tok) => {
                              const statusMeta = resolveTokenLifecycleStatus(tok);
                              return (
                                <tr key={tok.id} data-testid={`fleet-token-row-${tok.id}`}>
                                  <td className="py-2 px-3">
                                    <div className="font-bold text-[var(--text-primary)]">
                                      {tok.label}
                                    </div>
                                    <div className="text-[11px] text-[var(--text-secondary)]">
                                      {tok.recipient_name || 'Shared'}
                                      {tok.recipient_email ? ` · ${tok.recipient_email}` : ''}
                                    </div>
                                  </td>
                                  <td className="py-2 px-3">
                                    <div className="flex flex-wrap gap-1">
                                      {tok.can_approve_estimates && (
                                        <Badge variant="accent" size="sm">
                                          PO Approve
                                        </Badge>
                                      )}
                                      {tok.can_view_statements && (
                                        <Badge variant="neutral" size="sm">
                                          Statements
                                        </Badge>
                                      )}
                                      {tok.can_view_dot_compliance && (
                                        <Badge variant="neutral" size="sm">
                                          DOT
                                        </Badge>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-2 px-3 whitespace-nowrap">
                                    <Badge variant={statusMeta.variant} size="sm">
                                      {statusMeta.label}
                                    </Badge>
                                  </td>
                                  <td className="py-2 px-3 tabular-nums whitespace-nowrap">
                                    {new Date(tok.expires_at).toLocaleDateString()}
                                  </td>
                                  <td className="py-2 px-3 text-right whitespace-nowrap">
                                    {canMutatePolicyAndTokens && statusMeta.label === 'ACTIVE' && (
                                      <Button
                                        type="button"
                                        size="compact"
                                        variant="danger"
                                        loading={busyKey === `revoke:${tok.id}`}
                                        onClick={() => void handleRevokeToken(tok.id)}
                                        data-testid={`fleet-revoke-token-${tok.id}`}
                                      >
                                        Revoke
                                      </Button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <AddPmRuleModal
        open={Boolean(addPmVehicle)}
        onClose={() => setAddPmVehicle(null)}
        vehicleLabel={addPmVehicle ? buildVehicleDisplayName(addPmVehicle) : 'Vehicle'}
        currentOdometer={addPmVehicle?.odometer_last ?? null}
        onSubmit={handleCreatePmRule}
      />

      <MarkPmServicedModal
        open={Boolean(servicingRule)}
        onClose={() => setServicingRule(null)}
        rule={servicingRule?.rule ?? null}
        vehicleOdometer={servicingRule?.odometer ?? null}
        onSubmit={handleMarkServiced}
      />
    </div>
  );
}
