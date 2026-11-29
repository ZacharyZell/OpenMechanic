'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Link2,
  RefreshCw,
  Save,
  Sparkles,
  Unlink,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  Select,
} from '@/components/ui';
import {
  ApiError,
  integrationsApi,
  qboApi,
  type QboAccountOption,
  type QboCoaMapping,
  type QboEnvironment,
  type QboOAuthConfigDto,
  type QboSyncSettingsDto,
  type QboTokenHealth,
  type ShopIntegrationSummary,
} from '@/lib/api-client';
import { copyToClipboard } from '@/lib/platform';

const EMPTY_COA: QboCoaMapping = {
  partsSalesAccount: null,
  laborSalesAccount: null,
  subletSalesAccount: null,
  feesAccount: null,
  salesTaxPayableAccount: null,
  coreLiabilityAccount: null,
  discountsAccount: null,
  clearingBankAccount: null,
};

const COA_SLOTS: Array<{
  key: keyof QboCoaMapping;
  label: string;
}> = [
  { key: 'partsSalesAccount', label: 'Parts Sales Account' },
  { key: 'laborSalesAccount', label: 'Labor Sales Account' },
  { key: 'subletSalesAccount', label: 'Sublet Sales Account' },
  { key: 'feesAccount', label: 'Shop Supplies & Fees Account' },
  { key: 'salesTaxPayableAccount', label: 'Sales Tax Payable Account' },
  { key: 'coreLiabilityAccount', label: 'Core Deposit Liability Account' },
  { key: 'discountsAccount', label: 'Discounts Given Account' },
  { key: 'clearingBankAccount', label: 'Clearing / Deposit Bank Account' },
];

function healthBadgeVariant(
  health: QboTokenHealth,
): 'pass' | 'warn' | 'urgent' | 'neutral' {
  switch (health) {
    case 'HEALTHY':
      return 'pass';
    case 'EXPIRING_SOON':
      return 'warn';
    case 'RECONNECT_REQUIRED':
    case 'REFRESH_EXPIRED':
      return 'urgent';
    default:
      return 'neutral';
  }
}

export function QboSettingsCard({
  summary,
  onChanged,
  returnTo = '/counter/settings',
  onBeforeOAuthRedirect,
}: {
  summary?: ShopIntegrationSummary;
  onChanged: () => Promise<void> | void;
  returnTo?: string;
  onBeforeOAuthRedirect?: () => Promise<void> | void;
}) {
  const [oauthConfig, setOauthConfig] = useState<QboOAuthConfigDto | null>(null);
  const [syncSettings, setSyncSettings] = useState<QboSyncSettingsDto | null>(null);
  const [accounts, setAccounts] = useState<QboAccountOption[]>([]);
  const [suggestedMapping, setSuggestedMapping] = useState<QboCoaMapping | null>(
    null,
  );
  const [environment, setEnvironment] = useState<QboEnvironment>('sandbox');

  const [byoOpen, setByoOpen] = useState(false);
  const [byoInitialized, setByoInitialized] = useState(false);
  const [byoClientId, setByoClientId] = useState('');
  const [byoClientSecret, setByoClientSecret] = useState('');
  const [copiedRedirect, setCopiedRedirect] = useState(false);

  const [coaMapping, setCoaMapping] = useState<QboCoaMapping>(EMPTY_COA);
  const [autoSyncOnFinalize, setAutoSyncOnFinalize] = useState(false);
  const [dailyAutoSyncEnabled, setDailyAutoSyncEnabled] = useState(false);
  const [dailySyncHourLocal, setDailySyncHourLocal] = useState(2);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardSuccess, setCardSuccess] = useState<string | null>(null);

  const loadQboState = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, settingsRes] = await Promise.all([
        qboApi.getOAuthConfig(),
        qboApi.getSettings(),
      ]);
      setOauthConfig(cfg);
      setEnvironment(cfg.environment);
      setSyncSettings(settingsRes.settings);
      setCoaMapping(settingsRes.settings.coa_mapping ?? EMPTY_COA);
      setAccounts(settingsRes.settings.cached_accounts ?? []);
      setAutoSyncOnFinalize(settingsRes.settings.auto_sync_on_finalize);
      setDailyAutoSyncEnabled(settingsRes.settings.daily_auto_sync_enabled);
      setDailySyncHourLocal(settingsRes.settings.daily_sync_hour_local);
      if (!byoInitialized) {
        setByoOpen(cfg.oauth_mode === 'unconfigured');
        setByoInitialized(true);
      }
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load QuickBooks Online OAuth configuration.',
      );
    } finally {
      setLoading(false);
    }
  }, [byoInitialized]);

  useEffect(() => {
    void loadQboState();
  }, [loadQboState]);

  const tokenHealth: QboTokenHealth =
    oauthConfig?.token_health ?? 'DISCONNECTED';

  const modeBadgeLabel =
    oauthConfig?.oauth_mode === 'platform'
      ? 'Platform OAuth'
      : oauthConfig?.oauth_mode === 'byo'
        ? 'Self-Hosted BYO'
        : 'Setup Required';

  const companyBadgeLabel = oauthConfig?.connected
    ? `Connected: ${oauthConfig.company_name ?? summary?.account_label ?? 'QuickBooks Online'}`
    : oauthConfig?.reconnect_required
      ? 'Reconnect Required'
      : 'Not Connected';

  async function handleCopyRedirectUri() {
    if (!oauthConfig?.redirect_uri) return;
    const ok = await copyToClipboard(oauthConfig.redirect_uri);
    if (ok) {
      setCopiedRedirect(true);
      setTimeout(() => setCopiedRedirect(false), 2000);
    }
  }

  async function handleSaveByoKeys() {
    setCardError(null);
    setCardSuccess(null);
    if (!byoClientId.trim() || !byoClientSecret.trim()) {
      setCardError(
        'Enter both your Intuit Client ID and Client Secret before saving.',
      );
      return;
    }

    setBusyAction('byo-save');
    try {
      await integrationsApi.save('quickbooks', {
        account_label: 'QuickBooks Online BYO App',
        config: {
          client_id: byoClientId.trim(),
          client_secret: byoClientSecret.trim(),
          environment,
        },
      });
      setByoClientSecret('');
      setCardSuccess(
        'Self-hosted Intuit Client ID & Client Secret encrypted and saved. Click Connect to QuickBooks to authorize.',
      );
      await Promise.all([loadQboState(), Promise.resolve(onChanged())]);
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Failed to save Intuit OAuth client credentials.',
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConnect() {
    setCardError(null);
    setCardSuccess(null);
    if (!oauthConfig?.can_connect) {
      setByoOpen(true);
      setCardError(
        'Save your Intuit Client ID & Client Secret in Step 1–3 below (or enable platform QBO keys) before connecting.',
      );
      return;
    }

    setBusyAction('connect');
    try {
      await onBeforeOAuthRedirect?.();
      const res = await qboApi.startOAuth({
        environment,
        return_to: returnTo,
      });
      if (typeof window !== 'undefined') {
        window.location.assign(res.authorize_url);
      }
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Unable to initiate QuickBooks OAuth 2.0 flow.',
      );
      setBusyAction(null);
    }
  }

  async function handleDisconnect() {
    setCardError(null);
    setCardSuccess(null);
    setBusyAction('disconnect');
    try {
      await qboApi.disconnectOAuth();
      setCardSuccess(
        'Disconnected QuickBooks Online tokens. Any saved BYO app Client ID/Secret remain ready for 1-click reconnect.',
      );
      await Promise.all([loadQboState(), Promise.resolve(onChanged())]);
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Failed to disconnect QuickBooks Online.',
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleFetchAccounts() {
    setCardError(null);
    setCardSuccess(null);
    setBusyAction('fetch-accounts');
    try {
      const res = await qboApi.getAccounts({ refresh: true });
      setAccounts(res.accounts);
      setSuggestedMapping(res.suggested_mapping);
      setCoaMapping((prev) => ({
        partsSalesAccount:
          prev.partsSalesAccount ?? res.suggested_mapping.partsSalesAccount ?? null,
        laborSalesAccount:
          prev.laborSalesAccount ?? res.suggested_mapping.laborSalesAccount ?? null,
        subletSalesAccount:
          prev.subletSalesAccount ?? res.suggested_mapping.subletSalesAccount ?? null,
        feesAccount: prev.feesAccount ?? res.suggested_mapping.feesAccount ?? null,
        salesTaxPayableAccount:
          prev.salesTaxPayableAccount ??
          res.suggested_mapping.salesTaxPayableAccount ??
          null,
        coreLiabilityAccount:
          prev.coreLiabilityAccount ??
          res.suggested_mapping.coreLiabilityAccount ??
          null,
        discountsAccount:
          prev.discountsAccount ?? res.suggested_mapping.discountsAccount ?? null,
        clearingBankAccount:
          prev.clearingBankAccount ??
          res.suggested_mapping.clearingBankAccount ??
          null,
      }));
      setCardSuccess(
        `Loaded ${res.accounts.length} Chart of Accounts items from QuickBooks and applied auto-map suggestions.`,
      );
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Unable to fetch QuickBooks Chart of Accounts.',
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleApplyAutoMap() {
    setCardError(null);
    if (suggestedMapping) {
      setCoaMapping(suggestedMapping);
      setCardSuccess('Applied suggested QuickBooks Chart-of-Accounts mapping.');
      return;
    }
    setBusyAction('automap');
    try {
      const res = await qboApi.getAccounts({ refresh: false });
      setAccounts(res.accounts);
      setSuggestedMapping(res.suggested_mapping);
      setCoaMapping(res.suggested_mapping);
      setCardSuccess('Applied suggested QuickBooks Chart-of-Accounts mapping.');
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Fetch accounts first to compute COA auto-map suggestions.',
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveSettings() {
    setCardError(null);
    setCardSuccess(null);
    setBusyAction('save-settings');
    try {
      const res = await qboApi.updateSettings({
        auto_sync_on_finalize: autoSyncOnFinalize,
        daily_auto_sync_enabled: dailyAutoSyncEnabled,
        daily_sync_hour_local: dailySyncHourLocal,
        coa_mapping: coaMapping,
      });
      setSyncSettings(res.settings);
      setCoaMapping(res.settings.coa_mapping);
      setCardSuccess(
        'Saved QuickBooks Chart-of-Accounts mapping and auto-sync schedule.',
      );
    } catch (err) {
      setCardError(
        err instanceof ApiError
          ? err.message
          : 'Failed to save QuickBooks sync settings.',
      );
    } finally {
      setBusyAction(null);
    }
  }

  const accountOptions = [
    { value: '', label: '— Default / Unmapped —' },
    ...accounts.map((acc) => ({
      value: acc.id,
      label: `${acc.fully_qualified_name} (${acc.account_type})`,
    })),
  ];

  function resolveSelectedAccountValue(currentValue: string | null | undefined): string {
    if (!currentValue) return '';
    const match = accounts.find(
      (a) =>
        a.id === currentValue ||
        a.name === currentValue ||
        a.fully_qualified_name === currentValue,
    );
    return match ? match.id : currentValue;
  }

  // Ensure any previously mapped slot value still displays cleanly even before fetching live accounts
  function optionsForSlot(currentValue: string | null | undefined) {
    if (
      currentValue &&
      !accounts.some(
        (a) =>
          a.id === currentValue ||
          a.name === currentValue ||
          a.fully_qualified_name === currentValue,
      )
    ) {
      return [
        { value: '', label: '— Default / Unmapped —' },
        { value: currentValue, label: `${currentValue} (Saved)` },
        ...accounts.map((acc) => ({
          value: acc.id,
          label: `${acc.fully_qualified_name} (${acc.account_type})`,
        })),
      ];
    }
    return accountOptions;
  }

  return (
    <Card
      density="compact"
      padding="md"
      data-testid="integration-card-quickbooks"
      className="lg:col-span-2 flex flex-col gap-3 min-w-0"
    >
      <CardHeader className="flex-wrap gap-2 mb-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>QuickBooks Online (QBO) — 1-Click OAuth &amp; COA Mapper</CardTitle>
            <Badge
              variant={
                oauthConfig?.connected
                  ? 'pass'
                  : oauthConfig?.reconnect_required
                    ? 'urgent'
                    : 'neutral'
              }
              size="sm"
              mono
              data-testid="qbo-settings-company-badge"
            >
              {companyBadgeLabel}
            </Badge>
            <Badge
              variant={healthBadgeVariant(tokenHealth)}
              size="sm"
              mono
              data-testid="qbo-settings-token-health-badge"
            >
              {tokenHealth}
            </Badge>
            <Badge
              variant={oauthConfig?.oauth_mode === 'unconfigured' ? 'warn' : 'accent'}
              size="sm"
              mono
              data-testid="qbo-settings-mode-badge"
            >
              {modeBadgeLabel}
            </Badge>
          </div>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Connect via Intuit OAuth 2.0 with automatic 60-minute rolling refresh, 8-slot Chart-of-Accounts mapping, and live post-finalize/daily auto-sync.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="w-36">
            <Select
              aria-label="QuickBooks Environment"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value as QboEnvironment)}
              data-testid="qbo-settings-env-select"
              options={[
                { value: 'sandbox', label: 'Sandbox' },
                { value: 'production', label: 'Production' },
              ]}
            />
          </div>
          <Button
            type="button"
            variant="primary"
            size="md"
            loading={busyAction === 'connect'}
            disabled={loading}
            onClick={() => void handleConnect()}
            leftIcon={<Link2 className="h-4 w-4" aria-hidden="true" />}
            data-testid="qbo-connect-btn"
          >
            {oauthConfig?.reconnect_required || oauthConfig?.connected
              ? 'Reconnect QuickBooks'
              : 'Connect to QuickBooks'}
          </Button>
          {oauthConfig?.connected && (
            <Button
              type="button"
              variant="danger"
              size="md"
              loading={busyAction === 'disconnect'}
              onClick={() => void handleDisconnect()}
              leftIcon={<Unlink className="h-4 w-4" aria-hidden="true" />}
              data-testid="qbo-disconnect-btn"
            >
              Disconnect QuickBooks
            </Button>
          )}
        </div>
      </CardHeader>

      {cardError && (
        <div
          role="alert"
          className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-medium"
        >
          {cardError}
        </div>
      )}

      {cardSuccess && (
        <div
          role="status"
          className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-medium"
        >
          {cardSuccess}
        </div>
      )}

      {oauthConfig?.last_refresh_error && (
        <div className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs">
          Last OAuth Refresh Warning: {oauthConfig.last_refresh_error}
        </div>
      )}

      {/* Collapsible 3-Step Self-Hosted BYO Setup */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
        <button
          type="button"
          onClick={() => setByoOpen((prev) => !prev)}
          aria-expanded={byoOpen}
          data-testid="qbo-byo-setup-toggle"
          className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between gap-2 text-left text-xs font-bold text-[var(--text-primary)] cursor-pointer hover:bg-[var(--bg-surface-alt)] rounded-lg"
        >
          <span className="flex items-center gap-2">
            {byoOpen ? (
              <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>Self-Hosted App Credentials (3-Step Setup)</span>
          </span>
          <Badge variant="outline" size="sm" mono>
            {oauthConfig?.byo_configured ? 'BYO Keys Saved' : 'Optional / Self-Hosted'}
          </Badge>
        </button>

        {byoOpen && (
          <div className="px-3 pb-3 pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-3 text-xs">
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-[var(--text-primary)]">
                  Step 1: Add this Redirect URI to your Intuit Developer App
                </div>
                <code
                  data-testid="qbo-redirect-uri-text"
                  className="mono-code text-[11px] text-[var(--text-secondary)] break-all"
                >
                  {oauthConfig?.redirect_uri ?? '/api/v1/accounting/qbo/oauth/callback'}
                </code>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => void handleCopyRedirectUri()}
                leftIcon={
                  copiedRedirect ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )
                }
                data-testid="qbo-copy-redirect-btn"
              >
                {copiedRedirect ? 'Copied!' : 'Copy Redirect URL'}
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Input
                label="Step 2a: Intuit OAuth Client ID"
                mono
                autoComplete="off"
                placeholder="ABcdef..."
                value={byoClientId}
                onChange={(e) => setByoClientId(e.target.value)}
                data-testid="qbo-byo-client-id-input"
              />
              <Input
                label="Step 2b: Intuit OAuth Client Secret"
                type="password"
                mono
                autoComplete="off"
                placeholder="Enter Intuit Client Secret"
                value={byoClientSecret}
                onChange={(e) => setByoClientSecret(e.target.value)}
                data-testid="qbo-byo-client-secret-input"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">
                Step 3: Encrypt &amp; save your app keys, then click Connect to QuickBooks above.
              </span>
              <Button
                type="button"
                variant="primary"
                size="md"
                loading={busyAction === 'byo-save'}
                onClick={() => void handleSaveByoKeys()}
                leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                data-testid="qbo-byo-save-btn"
              >
                Save App Credentials
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 8-Slot Chart-of-Accounts Auto-Mapper */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold text-[var(--text-primary)]">
              Chart-of-Accounts (COA) 8-Slot Mapper
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Routes parts, labor, sublets, fees, sales tax, cores, discounts, and tender deposits to exact QBO accounts.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              loading={busyAction === 'fetch-accounts'}
              onClick={() => void handleFetchAccounts()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="qbo-fetch-accounts-btn"
            >
              Fetch Accounts &amp; Auto-Map
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="md"
              loading={busyAction === 'automap'}
              onClick={() => void handleApplyAutoMap()}
              leftIcon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
              data-testid="qbo-automap-btn"
            >
              Apply Auto-Map Suggestions
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {COA_SLOTS.map(({ key, label }) => (
            <Select
              key={key}
              label={label}
              value={resolveSelectedAccountValue(coaMapping[key])}
              onChange={(e) =>
                setCoaMapping((prev) => ({
                  ...prev,
                  [key]: e.target.value.trim() || null,
                }))
              }
              data-testid={`qbo-coa-select-${key}`}
              options={optionsForSlot(coaMapping[key])}
            />
          ))}
        </div>
      </div>

      {/* Auto-Sync Schedule Toggles & Save */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center">
          <label className="min-h-[44px] flex items-center gap-2.5 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={autoSyncOnFinalize}
              onChange={(e) => setAutoSyncOnFinalize(e.target.checked)}
              data-testid="qbo-toggle-auto-sync-finalize"
              className="h-5 w-5 accent-[var(--accent-primary)] shrink-0"
            />
            <span>Auto-sync invoice to QuickBooks on finalize</span>
          </label>

          <label className="min-h-[44px] flex items-center gap-2.5 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={dailyAutoSyncEnabled}
              onChange={(e) => setDailyAutoSyncEnabled(e.target.checked)}
              data-testid="qbo-toggle-daily-auto-sync"
              className="h-5 w-5 accent-[var(--accent-primary)] shrink-0"
            />
            <span>Enable daily automatic background sync</span>
          </label>

          <Select
            label="Daily Sync Hour (Shop Local Time)"
            value={String(dailySyncHourLocal)}
            onChange={(e) =>
              setDailySyncHourLocal(Number.parseInt(e.target.value, 10) || 0)
            }
            data-testid="qbo-daily-sync-hour-select"
            options={Array.from({ length: 24 }, (_, hour) => ({
              value: String(hour),
              label: `${String(hour).padStart(2, '0')}:00`,
            }))}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <span
            data-testid="qbo-last-autosync-status"
            className="text-[11px] text-[var(--text-secondary)] tabular-nums"
          >
            {syncSettings?.last_auto_sync_at
              ? `Last Auto-Sync: ${new Date(syncSettings.last_auto_sync_at).toLocaleString()} (${syncSettings.last_auto_sync_status ?? 'DONE'})`
              : 'No background auto-sync runs recorded yet.'}
          </span>

          <Button
            type="button"
            variant="primary"
            size="md"
            loading={busyAction === 'save-settings'}
            onClick={() => void handleSaveSettings()}
            leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
            data-testid="qbo-save-settings-btn"
          >
            Save QBO Mapping &amp; Auto-Sync
          </Button>
        </div>
      </div>
    </Card>
  );
}
