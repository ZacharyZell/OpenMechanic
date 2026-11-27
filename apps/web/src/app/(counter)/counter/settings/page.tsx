'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  KeyRound,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react';
import type {
  ComplianceProfile,
  LaborMatrixMode,
  LineType,
  PartsMatrixMode,
  StateRegLabel,
} from '@openmechanic/contracts';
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
  apiFetch,
  formatCents,
  integrationsApi,
  settingsApi,
  type AdapterStatusSummary,
  type CannedJobDetail,
  type IntegrationProvider,
  type ShopIntegrationSummary,
  type ShopSettingsResponse,
  type TeamMemberSummary,
} from '@/lib/api-client';

type SettingsTab =
  | 'profile'
  | 'tax_matrices'
  | 'canned_jobs'
  | 'integrations'
  | 'byo_integrations';

interface ProviderFieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  placeholder: string;
}

const BYO_PROVIDER_SPECS: Array<{
  provider: IntegrationProvider;
  title: string;
  category: string;
  description: string;
  fields: ProviderFieldSpec[];
}> = [
  {
    provider: 'twilio',
    title: 'Twilio SMS & Voice',
    category: 'Customer Comms',
    description: 'Outbound RO estimate links, approval confirmations & 2-way SMS.',
    fields: [
      { key: 'account_sid', label: 'Account SID', placeholder: 'Enter Account SID (AC...)' },
      {
        key: 'auth_token',
        label: 'Auth Token',
        secret: true,
        placeholder: 'Enter Twilio Auth Token',
      },
      { key: 'from_phone', label: 'From Phone (E.164)', placeholder: '+15551234567' },
    ],
  },
  {
    provider: 'stripe',
    title: 'Stripe Checkout & Terminal',
    category: 'Payments',
    description: 'Hosted customer portal payment links & webhook settlement.',
    fields: [
      {
        key: 'secret_key',
        label: 'Secret Key',
        secret: true,
        placeholder: 'Enter Stripe Secret Key',
      },
      {
        key: 'webhook_secret',
        label: 'Webhook Signing Secret',
        secret: true,
        placeholder: 'Enter Webhook Signing Secret',
      },
    ],
  },
  {
    provider: 'partstech',
    title: 'PartsTech Wholesale',
    category: 'Parts Ordering',
    description: 'Direct PartsTech API punchout & wholesale quote lookup.',
    fields: [
      { key: 'api_key', label: 'API Key', secret: true, placeholder: 'Enter PartsTech API Key' },
      { key: 'account_number', label: 'Shop Account #', placeholder: 'Shop account number' },
    ],
  },
  {
    provider: 'worldpac',
    title: 'Worldpac speedDIAL',
    category: 'Parts Ordering',
    description: 'Import & European wholesale parts ordering credentials.',
    fields: [
      { key: 'username', label: 'Username', placeholder: 'Worldpac username' },
      { key: 'password', label: 'Password / Token', secret: true, placeholder: 'Enter Worldpac password' },
      { key: 'account_number', label: 'Account #', placeholder: 'Worldpac account number' },
    ],
  },
  {
    provider: 'nexpart',
    title: 'Nexpart Multi-Seller',
    category: 'Parts Ordering',
    description: 'WHI Nexpart distributor credentials.',
    fields: [
      { key: 'username', label: 'Username', placeholder: 'Nexpart username' },
      { key: 'password', label: 'Password / API Key', secret: true, placeholder: 'Enter Nexpart credential' },
      { key: 'seller_id', label: 'Seller / Store ID', placeholder: 'Optional seller ID' },
    ],
  },
  {
    provider: 'carfax',
    title: 'CARFAX Service & QuickVIN',
    category: 'Vehicle History',
    description: 'Service history reporting & QuickVIN lookup credentials.',
    fields: [
      { key: 'api_key', label: 'Shop Key / Token', secret: true, placeholder: 'Enter CARFAX token' },
      { key: 'location_id', label: 'Location ID', placeholder: 'CARFAX location ID' },
    ],
  },
];

interface ExtendedSettingsResponse extends ShopSettingsResponse {
  team?: TeamMemberSummary[];
  adapters_status?: Array<{
    id: string;
    name: string;
    category: string;
    mode: string;
    configured: boolean;
    description?: string;
  }>;
}

export default function ShopSettingsPage() {
  const [activeTab, setActiveTab] = useState<SettingsTab>('profile');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Shop profile & BAR disclosures
  const [shopName, setShopName] = useState('');
  const [shopPhone, setShopPhone] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [stateCode, setStateCode] = useState('CA');
  const [complianceProfile, setComplianceProfile] =
    useState<ComplianceProfile>('CA_BAR');
  const [stateRegLabel, setStateRegLabel] =
    useState<StateRegLabel>('BAR ARD #');
  const [stateRegNumber, setStateRegNumber] = useState('');
  const [epaNumber, setEpaNumber] = useState('');
  const [warrantyTerms, setWarrantyTerms] = useState('');
  const [suppliesDisclosure, setSuppliesDisclosure] = useState('');
  const [timezone, setTimezone] = useState('America/Los_Angeles');
  const [roOffset, setRoOffset] = useState('1001');
  const [invOffset, setInvOffset] = useState('1001');

  // Tax & Matrices
  const [taxName, setTaxName] = useState('Novato / Marin CA');
  const [taxRatePct, setTaxRatePct] = useState('9.25');
  const [partsTaxable, setPartsTaxable] = useState(true);
  const [repairLaborTaxable, setRepairLaborTaxable] = useState(false);
  const [diagLaborTaxable, setDiagLaborTaxable] = useState(false);
  const [subletTaxable, setSubletTaxable] = useState(false);
  const [shopSupplyTaxable, setShopSupplyTaxable] = useState(false);
  const [hazmatTaxable, setHazmatTaxable] = useState(false);
  const [coreTaxable, setCoreTaxable] = useState(true);
  const [refundCoreTax, setRefundCoreTax] = useState(true);

  const [laborMatrixName, setLaborMatrixName] = useState('Standard Labor');
  const [laborBaseDollars, setLaborBaseDollars] = useState('165.00');
  const [laborMode, setLaborMode] = useState<LaborMatrixMode>('FLAT');

  const [partsMatrixName, setPartsMatrixName] = useState('Standard Parts Matrix');
  const [partsMode, setPartsMode] = useState<PartsMatrixMode>('MULTIPLIER');
  const [partsMinGpPct, setPartsMinGpPct] = useState('40.00');

  // Canned Jobs
  const [cannedJobs, setCannedJobs] = useState<CannedJobDetail[]>([]);
  const [cjCode, setCjCode] = useState('');
  const [cjTitle, setCjTitle] = useState('');
  const [cjCategory, setCjCategory] = useState('MAINTENANCE');
  const [cjHours, setCjHours] = useState('1.0');
  const [cjDesc, setCjDesc] = useState('');
  const [cjLineDesc, setCjLineDesc] = useState('');
  const [cjLineType, setCjLineType] = useState<LineType>('REPAIR_LABOR');
  const [editingCjId, setEditingCjId] = useState<string | null>(null);

  // Team & Adapters
  const [team, setTeam] = useState<TeamMemberSummary[]>([]);
  const [adapters, setAdapters] = useState<
    Array<{
      id: string;
      name: string;
      category: string;
      mode: string;
      configured: boolean;
      description?: string;
    }>
  >([]);

  // Encrypted BYO Integrations (V1.3)
  const [byoIntegrations, setByoIntegrations] = useState<
    ShopIntegrationSummary[]
  >([]);
  const [integrationLabels, setIntegrationLabels] = useState<
    Partial<Record<IntegrationProvider, string>>
  >({});
  const [integrationForms, setIntegrationForms] = useState<
    Partial<Record<IntegrationProvider, Record<string, string>>>
  >({});
  const [busyProvider, setBusyProvider] = useState<IntegrationProvider | null>(
    null,
  );

  const hydrateFromSettings = useCallback((data: ExtendedSettingsResponse) => {
    if (data.shop) {
      setShopName(data.shop.name ?? '');
      setShopPhone(data.shop.phone ?? '');
      setShopAddress(data.shop.address ?? '');
      setStateCode(data.shop.state_code ?? 'CA');
      setComplianceProfile(data.shop.compliance_profile ?? 'CA_BAR');
      setStateRegLabel(data.shop.state_reg_label ?? 'BAR ARD #');
      setStateRegNumber(data.shop.state_reg_number ?? '');
      setEpaNumber(data.shop.epa_number ?? '');
      setWarrantyTerms(data.shop.warranty_terms_text ?? '');
      setSuppliesDisclosure(data.shop.shop_supplies_disclosure_text ?? '');
      setTimezone(data.shop.timezone ?? 'America/Los_Angeles');
      setRoOffset(String(data.shop.ro_number_offset ?? data.shop.next_ro_number ?? 1001));
      setInvOffset(
        String(data.shop.invoice_number_offset ?? data.shop.next_invoice_number ?? 1001),
      );
    }

    if (data.tax_profile) {
      setTaxName(data.tax_profile.name ?? 'Local Jurisdiction');
      setTaxRatePct(((data.tax_profile.combined_rate_ppm ?? 0) / 10_000).toFixed(3).replace(/0+$/, '').replace(/\.$/, ''));
      setPartsTaxable(Boolean(data.tax_profile.parts_taxable));
      setRepairLaborTaxable(Boolean(data.tax_profile.repair_labor_taxable));
      setDiagLaborTaxable(Boolean(data.tax_profile.diag_labor_taxable));
      setSubletTaxable(Boolean(data.tax_profile.sublet_taxable));
      setShopSupplyTaxable(Boolean(data.tax_profile.shop_supply_taxable));
      setHazmatTaxable(Boolean(data.tax_profile.hazmat_taxable));
      setCoreTaxable(Boolean(data.tax_profile.core_taxable));
      setRefundCoreTax(Boolean(data.tax_profile.refund_tax_on_core_return));
    }

    if (data.labor_matrix) {
      setLaborMatrixName(data.labor_matrix.name ?? 'Standard Labor');
      setLaborBaseDollars(
        ((data.labor_matrix.base_rate_cents ?? 0) / 100).toFixed(2),
      );
      setLaborMode(data.labor_matrix.mode ?? 'FLAT');
    }

    if (data.parts_matrix) {
      setPartsMatrixName(data.parts_matrix.name ?? 'Standard Parts Matrix');
      setPartsMode(data.parts_matrix.mode ?? 'MULTIPLIER');
      setPartsMinGpPct(
        ((data.parts_matrix.min_gp_floor_bps ?? 0) / 100).toFixed(2),
      );
    }

    if (Array.isArray(data.canned_jobs)) {
      setCannedJobs(data.canned_jobs);
    }
    if (Array.isArray(data.team)) {
      setTeam(data.team);
    }
    const rawAdapters = data.adapters_status ?? (data.adapters as AdapterStatusSummary[] | undefined) ?? [];
    setAdapters(rawAdapters);
    if (Array.isArray(data.integrations)) {
      setByoIntegrations(data.integrations);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [settingsRes, teamRes, integrationsRes] = await Promise.all([
        settingsApi.getSettings() as Promise<ExtendedSettingsResponse>,
        settingsApi.getTeam().catch(() => ({ team: [] })),
        apiFetch<{ integrations: ShopIntegrationSummary[] }>(
          '/v1/shop/integrations',
        ).catch(() => ({ integrations: [] })),
      ]);
      hydrateFromSettings(settingsRes);
      if (teamRes.team.length > 0) {
        setTeam(teamRes.team);
      }
      if (integrationsRes.integrations.length > 0) {
        setByoIntegrations(integrationsRes.integrations);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Shop Settings. Sign in first.',
      );
    } finally {
      setLoading(false);
    }
  }, [hydrateFromSettings]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  async function handleSaveIntegration(provider: IntegrationProvider) {
    setErrorMsg(null);
    setSuccessMsg(null);
    const rawFields = integrationForms[provider] ?? {};
    const config: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawFields)) {
      if (v && v.trim()) {
        config[k] = v.trim();
      }
    }
    const existing = byoIntegrations.find((i) => i.provider === provider);
    const labelValue = integrationLabels[provider]?.trim();
    if (Object.keys(config).length === 0 && !(existing && labelValue !== undefined)) {
      setErrorMsg(`Enter at least one credential field for ${provider}.`);
      return;
    }

    setBusyProvider(provider);
    try {
      const res = await integrationsApi.save(provider, {
        account_label: labelValue || null,
        is_active: true,
        config,
      });
      setByoIntegrations((prev) => {
        const next = prev.filter((item) => item.provider !== provider);
        next.push(res.integration);
        return next;
      });
      setIntegrationForms((prev) => ({ ...prev, [provider]: {} }));
      setSuccessMsg(
        `Encrypted ${provider} credentials saved (${res.integration.masked_preview ?? 'masked'}).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : `Failed to save ${provider} credentials.`,
      );
    } finally {
      setBusyProvider(null);
    }
  }

  async function handleRemoveIntegration(provider: IntegrationProvider) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusyProvider(provider);
    try {
      await integrationsApi.remove(provider);
      setByoIntegrations((prev) =>
        prev.filter((item) => item.provider !== provider),
      );
      setSuccessMsg(`Removed ${provider} credentials.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : `Failed to remove ${provider} integration.`,
      );
    } finally {
      setBusyProvider(null);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const parsedRoOffset = Math.max(1, Number.parseInt(roOffset, 10) || 1);
      const parsedInvOffset = Math.max(1, Number.parseInt(invOffset, 10) || 1);
      const res = (await settingsApi.updateSettings({
        shop: {
          name: shopName.trim(),
          phone: shopPhone.trim() || undefined,
          address: shopAddress.trim() || undefined,
          state_code: stateCode.trim().toUpperCase().slice(0, 2),
          compliance_profile: complianceProfile,
          state_reg_label: stateRegLabel,
          state_reg_number: stateRegNumber.trim() || null,
          epa_number: epaNumber.trim() || null,
          warranty_terms_text: warrantyTerms.trim() || null,
          shop_supplies_disclosure_text: suppliesDisclosure.trim() || null,
          timezone: timezone.trim() || 'America/Los_Angeles',
          ro_number_offset: parsedRoOffset,
          invoice_number_offset: parsedInvOffset,
        },
      })) as ExtendedSettingsResponse;
      hydrateFromSettings(res);
      setSuccessMsg('Shop profile & BAR disclosures saved (audit logged).');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save shop profile.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveTaxAndMatrices(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const ratePpm = Math.max(
        0,
        Math.min(1_000_000, Math.round((Number.parseFloat(taxRatePct) || 0) * 10_000)),
      );
      const baseRateCents = Math.max(
        0,
        Math.round((Number.parseFloat(laborBaseDollars) || 0) * 100),
      );
      const minGpBps = Math.max(
        0,
        Math.min(9899, Math.round((Number.parseFloat(partsMinGpPct) || 0) * 100)),
      );

      const res = (await settingsApi.updateSettings({
        tax_profile: {
          name: taxName.trim() || 'Shop Tax Profile',
          combined_rate_ppm: ratePpm,
          parts_taxable: partsTaxable,
          repair_labor_taxable: repairLaborTaxable,
          diag_labor_taxable: diagLaborTaxable,
          sublet_taxable: subletTaxable,
          shop_supply_taxable: shopSupplyTaxable,
          hazmat_taxable: hazmatTaxable,
          core_taxable: coreTaxable,
          refund_tax_on_core_return: refundCoreTax,
        },
        labor_matrix: {
          name: laborMatrixName.trim() || 'Default Labor Matrix',
          base_rate_cents: baseRateCents,
          mode: laborMode,
        },
        parts_matrix: {
          name: partsMatrixName.trim() || 'Default Parts Matrix',
          mode: partsMode,
          min_gp_floor_bps: minGpBps,
        },
      })) as ExtendedSettingsResponse;
      hydrateFromSettings(res);
      setSuccessMsg('Tax jurisdiction & pricing matrices saved.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save matrices.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveCannedJob(e: React.FormEvent) {
    e.preventDefault();
    if (!cjCode.trim() || !cjTitle.trim()) return;
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const hours = Math.max(0, Number.parseFloat(cjHours) || 0);
      if (editingCjId) {
        await settingsApi.updateCannedJob(editingCjId, {
          code: cjCode.trim().toUpperCase(),
          title: cjTitle.trim(),
          category: cjCategory.trim() || 'GENERAL',
          customer_description: cjDesc.trim() || null,
          default_hours: hours,
        });
        setSuccessMsg(`Updated canned job ${cjCode.trim().toUpperCase()}.`);
      } else {
        await settingsApi.createCannedJob({
          code: cjCode.trim().toUpperCase(),
          title: cjTitle.trim(),
          category: cjCategory.trim() || 'GENERAL',
          customer_description: cjDesc.trim() || null,
          default_hours: hours,
          lines: cjLineDesc.trim()
            ? [
                {
                  line_type: cjLineType,
                  description: cjLineDesc.trim(),
                  qty: 1,
                  billed_hours: cjLineType.includes('LABOR') ? hours : 0,
                  unit_cost_cents: 0,
                  unit_price_cents: 0,
                },
              ]
            : [],
        });
        setSuccessMsg(`Created canned job ${cjCode.trim().toUpperCase()}.`);
      }
      setCjCode('');
      setCjTitle('');
      setCjDesc('');
      setCjHours('1.0');
      setCjLineDesc('');
      setEditingCjId(null);
      const listRes = await settingsApi.listCannedJobs();
      setCannedJobs(listRes.canned_jobs);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to save canned job.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteCannedJob(id: string) {
    setSaving(true);
    setErrorMsg(null);
    try {
      await settingsApi.deleteCannedJob(id);
      const listRes = await settingsApi.listCannedJobs();
      setCannedJobs(listRes.canned_jobs);
      setSuccessMsg('Canned job deactivated.');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to remove canned job.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="z9-settings" className="flex flex-col gap-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            Shop Settings, BAR Disclosures &amp; Pricing Matrices
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Configure statutory compliance disclosures, tax rates, labor/parts markup matrices, canned jobs, and BYO adapters.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="compact"
          loading={loading}
          onClick={() => void loadSettings()}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Reload
        </Button>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Shop Settings Sections"
        className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2"
      >
        {[
          { key: 'profile' as const, label: 'Shop Profile & BAR', Icon: ShieldCheck },
          { key: 'tax_matrices' as const, label: 'Tax & Matrices', Icon: Wrench },
          {
            key: 'canned_jobs' as const,
            label: `Canned Jobs (${cannedJobs.length})`,
            Icon: Sparkles,
          },
          { key: 'integrations' as const, label: 'Team & Adapters', Icon: Cpu },
          {
            key: 'byo_integrations' as const,
            label: 'BYO Integrations',
            Icon: KeyRound,
          },
        ].map(({ key, label, Icon }) => (
          <Button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            variant={activeTab === key ? 'primary' : 'secondary'}
            size="compact"
            onClick={() => setActiveTab(key)}
            leftIcon={<Icon className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid={`settings-tab-${key}`}
          >
            {label}
          </Button>
        ))}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <Badge variant="pass" size="md" data-testid="settings-success-badge">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{successMsg}</span>
        </Badge>
      )}

      {/* TAB 1: SHOP PROFILE & BAR DISCLOSURES */}
      {activeTab === 'profile' && (
        <form onSubmit={(e) => void handleSaveProfile(e)} className="flex flex-col gap-4">
          <Card density="compact" padding="md">
            <CardHeader>
              <CardTitle>Shop Identity &amp; Statutory Registration</CardTitle>
              <Badge variant="outline" mono>
                {complianceProfile}
              </Badge>
            </CardHeader>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <Input
                label="Shop Name"
                required
                value={shopName}
                onChange={(e) => setShopName(e.target.value)}
                data-testid="settings-shop-name"
              />
              <Input
                label="Phone"
                value={shopPhone}
                onChange={(e) => setShopPhone(e.target.value)}
                data-testid="settings-shop-phone"
              />
              <Input
                label="Street Address"
                value={shopAddress}
                onChange={(e) => setShopAddress(e.target.value)}
                data-testid="settings-shop-address"
              />
              <Input
                label="State Code"
                mono
                maxLength={2}
                value={stateCode}
                onChange={(e) => setStateCode(e.target.value.toUpperCase())}
              />
              <Select
                label="Compliance Profile"
                value={complianceProfile}
                onChange={(e) =>
                  setComplianceProfile(e.target.value as ComplianceProfile)
                }
                options={[
                  { value: 'CA_BAR', label: 'California BAR (Zero Overrun Buffer)' },
                  { value: 'NY_82', label: 'New York DMV (Zero Overrun Buffer)' },
                  { value: 'FL_559', label: 'Florida F.S. 559 ($10 / 10% / $50)' },
                  { value: 'STANDARD', label: 'Standard US Shop Profile' },
                ]}
              />
              <Select
                label="Registration Label"
                value={stateRegLabel}
                onChange={(e) => setStateRegLabel(e.target.value as StateRegLabel)}
                options={[
                  { value: 'BAR ARD #', label: 'BAR ARD #' },
                  { value: 'NY DMV Facility #', label: 'NY DMV Facility #' },
                  { value: 'FL MV Repair Reg #', label: 'FL MV Repair Reg #' },
                  { value: 'State Reg #', label: 'State Reg #' },
                ]}
              />
              <Input
                label="State Registration #"
                mono
                value={stateRegNumber}
                onChange={(e) => setStateRegNumber(e.target.value)}
                data-testid="settings-reg-number"
              />
              <Input
                label="EPA / Hazmat ID #"
                mono
                value={epaNumber}
                onChange={(e) => setEpaNumber(e.target.value)}
                data-testid="settings-epa-number"
              />
              <Input
                label="Timezone"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
              />
              <Input
                label="Starting RO # Offset"
                type="number"
                min={1}
                className="tabular-nums"
                value={roOffset}
                onChange={(e) => setRoOffset(e.target.value)}
              />
              <Input
                label="Starting Invoice # Offset"
                type="number"
                min={1}
                className="tabular-nums"
                value={invOffset}
                onChange={(e) => setInvOffset(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 mt-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="settings-warranty-terms"
                  className="text-sm font-semibold text-[var(--text-primary)]"
                >
                  Warranty Terms Text
                </label>
                <textarea
                  id="settings-warranty-terms"
                  rows={3}
                  value={warrantyTerms}
                  onChange={(e) => setWarrantyTerms(e.target.value)}
                  data-testid="settings-warranty-terms"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="settings-supplies-disclosure"
                  className="text-sm font-semibold text-[var(--text-primary)]"
                >
                  Shop Supplies Disclosure (16 CCR § 3356)
                </label>
                <textarea
                  id="settings-supplies-disclosure"
                  rows={3}
                  value={suppliesDisclosure}
                  onChange={(e) => setSuppliesDisclosure(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="mt-4 flex justify-end">
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={saving}
                leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
                data-testid="save-shop-profile"
              >
                Save Shop Profile
              </Button>
            </div>
          </Card>
        </form>
      )}

      {/* TAB 2: TAX & MATRICES */}
      {activeTab === 'tax_matrices' && (
        <form
          onSubmit={(e) => void handleSaveTaxAndMatrices(e)}
          className="flex flex-col gap-4"
        >
          <Card density="compact" padding="md">
            <CardHeader>
              <CardTitle>Tax Jurisdiction Profile</CardTitle>
              <Badge variant="accent" mono>
                {taxRatePct}%
              </Badge>
            </CardHeader>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Jurisdiction Name"
                value={taxName}
                onChange={(e) => setTaxName(e.target.value)}
              />
              <Input
                label="Combined Tax Rate (%)"
                type="number"
                step="0.001"
                min="0"
                max="100"
                className="tabular-nums"
                value={taxRatePct}
                onChange={(e) => setTaxRatePct(e.target.value)}
                data-testid="settings-tax-rate"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3">
              {[
                { label: 'Parts Taxable', checked: partsTaxable, set: setPartsTaxable },
                {
                  label: 'Repair Labor Taxable',
                  checked: repairLaborTaxable,
                  set: setRepairLaborTaxable,
                },
                {
                  label: 'Diag Labor Taxable',
                  checked: diagLaborTaxable,
                  set: setDiagLaborTaxable,
                },
                { label: 'Sublet Taxable', checked: subletTaxable, set: setSubletTaxable },
                {
                  label: 'Shop Supply Taxable',
                  checked: shopSupplyTaxable,
                  set: setShopSupplyTaxable,
                },
                { label: 'Hazmat Taxable', checked: hazmatTaxable, set: setHazmatTaxable },
                { label: 'Core Deposit Taxable', checked: coreTaxable, set: setCoreTaxable },
                {
                  label: 'Refund Tax on Core Return',
                  checked: refundCoreTax,
                  set: setRefundCoreTax,
                },
              ].map((item) => (
                <label
                  key={item.label}
                  className="flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs font-medium cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={(e) => item.set(e.target.checked)}
                    className="h-4 w-4 accent-[var(--accent-solid)]"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card density="compact" padding="md">
              <CardHeader>
                <CardTitle>Labor Rate Matrix</CardTitle>
              </CardHeader>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <Input
                  label="Matrix Name"
                  value={laborMatrixName}
                  onChange={(e) => setLaborMatrixName(e.target.value)}
                />
                <Input
                  label="Base Rate ($/hr)"
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={laborBaseDollars}
                  onChange={(e) => setLaborBaseDollars(e.target.value)}
                />
                <Select
                  label="Mode"
                  value={laborMode}
                  onChange={(e) => setLaborMode(e.target.value as LaborMatrixMode)}
                  options={[
                    { value: 'FLAT', label: 'Flat Rate' },
                    { value: 'TIERED_HOURS', label: 'Tiered Hours' },
                  ]}
                />
              </div>
            </Card>

            <Card density="compact" padding="md">
              <CardHeader>
                <CardTitle>Parts Markup Matrix</CardTitle>
              </CardHeader>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <Input
                  label="Matrix Name"
                  value={partsMatrixName}
                  onChange={(e) => setPartsMatrixName(e.target.value)}
                />
                <Select
                  label="Mode"
                  value={partsMode}
                  onChange={(e) => setPartsMode(e.target.value as PartsMatrixMode)}
                  options={[
                    { value: 'MULTIPLIER', label: 'Cost Multiplier' },
                    { value: 'TARGET_GP', label: 'Target GP%' },
                    { value: 'COMPOUND_GRADUATED', label: 'Compound Graduated' },
                  ]}
                />
                <Input
                  label="Min GP Floor (%)"
                  type="number"
                  step="0.5"
                  min="0"
                  max="98"
                  className="tabular-nums"
                  value={partsMinGpPct}
                  onChange={(e) => setPartsMinGpPct(e.target.value)}
                />
              </div>
            </Card>
          </div>

          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={saving}
              leftIcon={<Save className="h-4 w-4" aria-hidden="true" />}
              data-testid="save-tax-matrices"
            >
              Save Tax &amp; Matrices
            </Button>
          </div>
        </form>
      )}

      {/* TAB 3: CANNED JOBS */}
      {activeTab === 'canned_jobs' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <Card density="compact" padding="md" className="lg:col-span-5">
            <CardHeader>
              <CardTitle>
                {editingCjId ? 'Edit Canned Job' : 'Create Canned Job'}
              </CardTitle>
            </CardHeader>
            <form onSubmit={(e) => void handleSaveCannedJob(e)} className="flex flex-col gap-2.5">
              <div className="grid grid-cols-2 gap-2.5">
                <Input
                  label="Code"
                  mono
                  required
                  value={cjCode}
                  onChange={(e) => setCjCode(e.target.value.toUpperCase())}
                  placeholder="ALIGN-4W"
                />
                <Input
                  label="Default Hours"
                  type="number"
                  step="0.1"
                  min="0"
                  className="tabular-nums"
                  value={cjHours}
                  onChange={(e) => setCjHours(e.target.value)}
                />
              </div>
              <Input
                label="Title"
                required
                value={cjTitle}
                onChange={(e) => setCjTitle(e.target.value)}
                placeholder="Four-Wheel Alignment & Suspension Check"
              />
              <Input
                label="Category"
                value={cjCategory}
                onChange={(e) => setCjCategory(e.target.value.toUpperCase())}
                placeholder="STEERING_SUSPENSION"
              />
              <Input
                label="Customer Description"
                value={cjDesc}
                onChange={(e) => setCjDesc(e.target.value)}
                placeholder="Plain-language scope for customer portal & printouts"
              />
              {!editingCjId && (
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <Select
                    label="Starter Line"
                    value={cjLineType}
                    onChange={(e) => setCjLineType(e.target.value as LineType)}
                    options={[
                      { value: 'REPAIR_LABOR', label: 'LABOR' },
                      { value: 'DIAGNOSTIC_LABOR', label: 'DIAG' },
                      { value: 'PART', label: 'PART' },
                    ]}
                  />
                  <div className="col-span-2">
                    <Input
                      label="Starter Line Description"
                      value={cjLineDesc}
                      onChange={(e) => setCjLineDesc(e.target.value)}
                      placeholder="4-Wheel Precision Alignment"
                    />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                {editingCjId && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    onClick={() => {
                      setEditingCjId(null);
                      setCjCode('');
                      setCjTitle('');
                      setCjDesc('');
                    }}
                  >
                    Cancel Edit
                  </Button>
                )}
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={saving}
                  leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                >
                  {editingCjId ? 'Update Canned Job' : 'Add Canned Job'}
                </Button>
              </div>
            </form>
          </Card>

          <Card density="compact" padding="none" className="lg:col-span-7 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-alt)]">
                  <th className="py-2 px-3">Code</th>
                  <th className="py-2 px-3">Title</th>
                  <th className="py-2 px-3">Category</th>
                  <th className="py-2 px-3 text-right">Hrs</th>
                  <th className="py-2 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {cannedJobs.map((cj) => (
                  <tr
                    key={cj.id}
                    className="border-b border-[var(--border-subtle)] h-[38px]"
                  >
                    <td className="py-1.5 px-3 mono-code font-bold">{cj.code}</td>
                    <td className="py-1.5 px-3 font-medium">{cj.title}</td>
                    <td className="py-1.5 px-3 text-[var(--text-muted)]">
                      {cj.category ?? 'GENERAL'}
                    </td>
                    <td className="py-1.5 px-3 text-right tabular-nums">
                      {cj.default_hours.toFixed(2)}h
                    </td>
                    <td className="py-1.5 px-3 text-right">
                      <div className="inline-flex gap-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() => {
                            setEditingCjId(cj.id);
                            setCjCode(cj.code);
                            setCjTitle(cj.title);
                            setCjCategory(cj.category ?? 'GENERAL');
                            setCjHours(String(cj.default_hours));
                            setCjDesc(cj.customer_description ?? '');
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="compact"
                          onClick={() => void handleDeleteCannedJob(cj.id)}
                          aria-label={`Deactivate ${cj.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-[var(--urgent-fg)]" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {/* TAB 4: TEAM & INTEGRATIONS */}
      {activeTab === 'integrations' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <Card density="compact" padding="md">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-[var(--accent-primary)]" />
                <CardTitle>Shop Team &amp; Zero-Seat-Tax Roster</CardTitle>
              </div>
              <Badge variant="pass">$0 / seat</Badge>
            </CardHeader>

            <div className="flex flex-col gap-2">
              {team.map((member) => (
                <div
                  key={member.id}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-bold">{member.full_name}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {member.email}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="accent" mono>
                      {member.role_code}
                    </Badge>
                    {member.flat_rate_cents ? (
                      <span className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                        {formatCents(member.flat_rate_cents)}/flag hr
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card density="compact" padding="md">
            <CardHeader>
              <CardTitle>Built-In Free Tools &amp; BYO Ecosystem Adapters</CardTitle>
            </CardHeader>

            <div className="flex flex-col gap-2">
              {adapters.map((ad) => (
                <div
                  key={ad.id}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-bold">{ad.name}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {ad.category} · {ad.mode.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <Badge variant={ad.configured ? 'pass' : 'neutral'}>
                    {ad.configured ? 'Active' : 'BYO Env Key'}
                  </Badge>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* TAB 5: ENCRYPTED BYO INTEGRATIONS (V1.3) */}
      {activeTab === 'byo_integrations' && (
        <div className="flex flex-col gap-4" data-testid="z15-integrations">
          <Card density="compact" padding="md">
            <CardHeader>
              <div>
                <CardTitle>Encrypted BYO Credentials (AES-256-GCM)</CardTitle>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Bring your own Twilio, Stripe, wholesale parts, or CARFAX accounts. Secrets are encrypted per shop at rest and never returned in plaintext after save.
                </p>
              </div>
              <Badge variant="pass" size="sm">
                Zero Credential Markup
              </Badge>
            </CardHeader>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {BYO_PROVIDER_SPECS.map((spec) => {
              const summary = byoIntegrations.find(
                (i) => i.provider === spec.provider,
              );
              const formValues = integrationForms[spec.provider] ?? {};
              const isConfigured = Boolean(summary && summary.is_active);
              const isBusy = busyProvider === spec.provider;

              return (
                <Card
                  key={spec.provider}
                  density="compact"
                  padding="md"
                  data-testid={`integration-card-${spec.provider}`}
                >
                  <CardHeader>
                    <div className="min-w-0">
                      <CardTitle>{spec.title}</CardTitle>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                        {spec.description}
                      </p>
                    </div>
                    <Badge
                      variant={isConfigured ? 'pass' : 'neutral'}
                      size="sm"
                      data-testid={`integration-status-${spec.provider}`}
                    >
                      {isConfigured ? 'Connected' : 'Not Configured'}
                    </Badge>
                  </CardHeader>

                  {summary && (
                    <div className="mt-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2">
                      <span className="mono-code text-[var(--text-primary)]">
                        Masked: {summary.masked_preview ?? '••••••••'}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        {summary.account_label || spec.category}
                        {summary.encryption_key_id
                          ? ` · key ${summary.encryption_key_id}`
                          : ''}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-col gap-2.5 mt-3">
                    <Input
                      label="Account Label (optional)"
                      value={
                        integrationLabels[spec.provider] ??
                        summary?.account_label ??
                        ''
                      }
                      onChange={(e) =>
                        setIntegrationLabels((prev) => ({
                          ...prev,
                          [spec.provider]: e.target.value,
                        }))
                      }
                      placeholder={`Primary ${spec.title}`}
                    />

                    {spec.fields.map((field) => (
                      <Input
                        key={field.key}
                        label={field.label}
                        type={field.secret ? 'password' : 'text'}
                        autoComplete="off"
                        mono
                        value={formValues[field.key] ?? ''}
                        onChange={(e) =>
                          setIntegrationForms((prev) => ({
                            ...prev,
                            [spec.provider]: {
                              ...(prev[spec.provider] ?? {}),
                              [field.key]: e.target.value,
                            },
                          }))
                        }
                        placeholder={
                          isConfigured && field.secret
                            ? 'Enter new value to rotate secret'
                            : field.placeholder
                        }
                        data-testid={`integration-input-${spec.provider}-${field.key}`}
                      />
                    ))}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      {summary ? (
                        <Button
                          type="button"
                          variant="danger"
                          size="compact"
                          loading={isBusy}
                          onClick={() =>
                            void handleRemoveIntegration(spec.provider)
                          }
                          leftIcon={
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          }
                          data-testid={`integration-remove-${spec.provider}`}
                        >
                          Disconnect
                        </Button>
                      ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">
                          Category: {spec.category}
                        </span>
                      )}

                      <Button
                        type="button"
                        variant="primary"
                        size="compact"
                        loading={isBusy}
                        onClick={() => void handleSaveIntegration(spec.provider)}
                        leftIcon={
                          <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        }
                        data-testid={`integration-save-${spec.provider}`}
                      >
                        {isConfigured ? 'Rotate / Update Keys' : 'Connect & Encrypt'}
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
