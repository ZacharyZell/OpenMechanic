'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Archive,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Image as ImageIcon,
  KeyRound,
  ListChecks,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Wrench,
} from 'lucide-react';
import type {
  BusinessHoursMap,
  ComplianceProfile,
  LaborMatrixMode,
  LineType,
  PartsMatrixMode,
  ShopAmenity,
  StateRegLabel,
} from '@openmechanic/contracts';
import {
  SHOP_AMENITY_LABELS,
  SHOP_AMENITY_VALUES,
} from '@/components/drivers/driver-constants';
import { MechanicProfilesSettingsSection } from '@/components/drivers/MechanicProfilesSettingsSection';
import { BackOfficeNavStrip } from '@/components/counter/BackOfficeNavStrip';
import { QboSettingsCard } from '@/components/counter/QboSettingsCard';
import { useCounterShell } from '@/components/counter/CounterShell';
import { TeamAccessSection } from '@/components/counter/team/TeamAccessSection';
import { MobileAccessSettingsCard } from '@/components/counter/MobileAccessSettingsCard';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Input,
  ModalSheet,
  QrCodeSvg,
  Select,
} from '@/components/ui';
import {
  ApiError,
  apiFetch,
  backupsApi,
  formatCents,
  integrationsApi,
  onboardingApi,
  resolveApiAssetUrl,
  roleOnboardingApi,
  settingsApi,
  setupApi,
  type AdapterStatusSummary,
  type BackupRestoreSummary,
  type BackupVerifyResponse,
  type CannedJobDetail,
  type IntegrationProvider,
  type OnboardingStateResponse,
  type RoleOnboardingStateResponse,
  type ShopBackupSnapshotRecord,
  type ShopIntegrationSummary,
  type ShopNetworkInfoResponse,
  type ShopSettingsResponse,
  type TeamMemberSummary,
} from '@/lib/api-client';

type SettingsTab =
  | 'profile'
  | 'tax_matrices'
  | 'canned_jobs'
  | 'team'
  | 'integrations'
  | 'byo_integrations'
  | 'backups'
  | 'bay_qr';

interface ProviderFieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  placeholder: string;
  options?: readonly { value: string; label: string }[];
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
      { key: 'from_phone', label: 'Shop SMS Phone (+1...)', placeholder: '+15551234567' },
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
      {
        key: 'terminal_location_id',
        label: 'Terminal Location ID (optional)',
        placeholder: 'tml_...',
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
      { key: 'partner_key', label: 'Partner Key (optional)', secret: true, placeholder: 'Partner key override' },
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
      { key: 'api_token', label: 'API Token (optional)', secret: true, placeholder: 'Optional speedDIAL token' },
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
      { key: 'partner_id', label: 'Partner ID (optional)', placeholder: 'WHI partner ID' },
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
  {
    provider: 'plate_to_vin',
    title: 'Plate-to-VIN Commercial Lookup',
    category: 'Vehicle History',
    description:
      'US License Plate-to-VIN decode via CARFAX QuickVIN, VinAudit, VehicleDatabases, AutoCheck, or a verified secure web address (HTTPS).',
    fields: [
      {
        key: 'vendor_driver',
        label: 'Provider Driver',
        placeholder: 'carfax',
        options: [
          { value: 'carfax', label: 'CARFAX QuickVIN' },
          { value: 'vinaudit', label: 'VinAudit Plate API' },
          { value: 'vehicledatabases', label: 'VehicleDatabases Plate API' },
          { value: 'autocheck', label: 'AutoCheck Plate Lookup' },
          { value: 'custom_https', label: 'Custom HTTPS Endpoint (Pinned Host)' },
        ],
      },
      { key: 'api_key', label: 'API Key', secret: true, placeholder: 'Enter Plate-to-VIN API Key' },
      {
        key: 'api_secret',
        label: 'API Secret (optional)',
        secret: true,
        placeholder: 'Optional vendor secret',
      },
      {
        key: 'base_url',
        label: 'Base URL (HTTPS optional / required for custom_https)',
        placeholder: 'https://api.vinaudit.com/v2/plate',
      },
    ],
  },
  {
    provider: 'motor_daas',
    title: 'MOTOR DaaS (Estimated Work Times)',
    category: 'Labor & Repair Data',
    description: 'Licensed MOTOR DaaS API key & partner ID (requires your own account).',
    fields: [
      { key: 'api_key', label: 'MOTOR API Key', secret: true, placeholder: 'Enter MOTOR API Key' },
      { key: 'partner_id', label: 'MOTOR Partner ID', placeholder: 'Enter MOTOR Partner ID' },
    ],
  },
  {
    provider: 'autodata',
    title: 'Autodata Repair Times & Specs',
    category: 'Labor & Repair Data',
    description: 'Licensed Autodata account API credentials.',
    fields: [
      { key: 'api_key', label: 'Autodata API Key', secret: true, placeholder: 'Enter Autodata API Key' },
      { key: 'client_id', label: 'Client ID (optional)', placeholder: 'OAuth client ID' },
      { key: 'client_secret', label: 'Client Secret (optional)', secret: true, placeholder: 'OAuth client secret' },
    ],
  },
  {
    provider: 'haynespro',
    title: 'HaynesPro WorkshopData',
    category: 'Labor & Repair Data',
    description: 'Licensed HaynesPro WebService labor-time API credentials.',
    fields: [
      { key: 'api_key', label: 'HaynesPro API Key', secret: true, placeholder: 'Enter HaynesPro API Key' },
      { key: 'distributor_id', label: 'Distributor ID', placeholder: 'Distributor ID' },
    ],
  },
  {
    provider: 'quickbooks',
    title: 'QuickBooks Online (QBO)',
    category: 'Accounting Sync',
    description:
      'Two-way Invoice, Payment, and PO Bill sync via QuickBooks Online (requires your own account).',
    fields: [
      { key: 'client_id', label: 'Client ID', placeholder: 'Intuit OAuth Client ID' },
      {
        key: 'client_secret',
        label: 'Client Secret',
        secret: true,
        placeholder: 'Intuit Client Secret',
      },
      { key: 'realm_id', label: 'Company Realm ID', placeholder: '934145...' },
      {
        key: 'access_token',
        label: 'OAuth Access Token',
        secret: true,
        placeholder: 'Enter QBO Access Token',
      },
      {
        key: 'refresh_token',
        label: 'Refresh Token (optional)',
        secret: true,
        placeholder: 'Enter Refresh Token',
      },
      {
        key: 'environment',
        label: 'Environment (production | sandbox)',
        placeholder: 'sandbox',
      },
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
  const router = useRouter();
  const { session } = useCounterShell();
  const [activeTab, setActiveTab] = useState<SettingsTab>('profile');
  const [onboardingState, setOnboardingState] =
    useState<OnboardingStateResponse | null>(null);
  const [roleOnboardingState, setRoleOnboardingState] =
    useState<RoleOnboardingStateResponse | null>(null);
  const [resettingOnboarding, setResettingOnboarding] = useState(false);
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
  const [publicSlug, setPublicSlug] = useState('');
  const [defaultCurrency, setDefaultCurrency] = useState('USD');
  const [bayLabelsCsv, setBayLabelsCsv] = useState('Bay 1, Bay 2, Bay 3, Bay 4');
  const [repairDataUrlTemplate, setRepairDataUrlTemplate] = useState('');
  const [amenities, setAmenities] = useState<ShopAmenity[]>([]);
  const [businessHours, setBusinessHours] = useState<BusinessHoursMap>({
    mon: '08:00-17:00',
    tue: '08:00-17:00',
    wed: '08:00-17:00',
    thu: '08:00-17:00',
    fri: '08:00-17:00',
    sat: '08:30-14:00',
    sun: null,
  });

  // Multi-Shop Owner Provisioning Modal (V1.8)
  const [addShopOpen, setAddShopOpen] = useState(false);
  const [newShopName, setNewShopName] = useState('');
  const [newShopSlug, setNewShopSlug] = useState('');
  const [newShopPhone, setNewShopPhone] = useState('');
  const [newShopAddress, setNewShopAddress] = useState('');
  const [addingShop, setAddingShop] = useState(false);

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

  // Verified Shop Backups (V1.4)
  const [backupSnapshots, setBackupSnapshots] = useState<
    ShopBackupSnapshotRecord[]
  >([]);
  const [backupRbacBlocked, setBackupRbacBlocked] = useState(false);
  const [backupLabel, setBackupLabel] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [verifyResults, setVerifyResults] = useState<
    Record<string, BackupVerifyResponse>
  >({});
  const [restoreJsonText, setRestoreJsonText] = useState('');
  const [restoreSummary, setRestoreSummary] =
    useState<BackupRestoreSummary | null>(null);

  // Mobile & Bay QR Network Info (V1.5)
  const [networkInfo, setNetworkInfo] = useState<ShopNetworkInfoResponse | null>(
    null,
  );
  const [selectedHostAddress, setSelectedHostAddress] = useState<string>('PRIMARY');

  // Custom Shop Logo Branding (V1.6)
  const [shopLogoUrl, setShopLogoUrl] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [qboCallbackBanner, setQboCallbackBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  // Sync deep-link ?tab=... or ?qbo=... query params
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const qs = new URLSearchParams(window.location.search);
    const tabParam = qs.get('tab');
    const qboOutcome = qs.get('qbo');
    const validTabs: SettingsTab[] = [
      'profile',
      'tax_matrices',
      'canned_jobs',
      'team',
      'integrations',
      'byo_integrations',
      'backups',
      'bay_qr',
    ];
    if (qboOutcome === 'connected') {
      setActiveTab('byo_integrations');
      setQboCallbackBanner({
        kind: 'success',
        text: 'QuickBooks Online OAuth 2.0 connected. Live sync, COA fetching, and auto-refresh are active.',
      });
    } else if (qboOutcome === 'error') {
      const reason = qs.get('reason') ?? 'QuickBooks authorization failed.';
      setActiveTab('byo_integrations');
      setQboCallbackBanner({
        kind: 'error',
        text: `QuickBooks OAuth failed: ${reason}`,
      });
    } else if (tabParam && validTabs.includes(tabParam as SettingsTab)) {
      setActiveTab(tabParam as SettingsTab);
    }
  }, []);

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
      setShopLogoUrl(data.shop.logo_url ?? null);
      setPublicSlug((data.shop as { public_slug?: string | null }).public_slug ?? '');
      setDefaultCurrency(data.shop.default_currency ?? 'USD');
      setBayLabelsCsv(
        Array.isArray(data.shop.bay_labels_jsonb) &&
          data.shop.bay_labels_jsonb.length > 0
          ? data.shop.bay_labels_jsonb.join(', ')
          : 'Bay 1, Bay 2, Bay 3, Bay 4',
      );
      setRepairDataUrlTemplate(data.shop.repair_data_url_template ?? '');
      setAmenities(
        Array.isArray(data.shop.amenities_jsonb)
          ? data.shop.amenities_jsonb
          : [],
      );
      if (data.shop.business_hours_jsonb) {
        setBusinessHours(data.shop.business_hours_jsonb);
      }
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
      const [settingsRes, teamRes, integrationsRes, backupsRes, netRes] =
        await Promise.all([
          settingsApi.getSettings() as Promise<ExtendedSettingsResponse>,
          settingsApi.getTeam().catch(() => ({ team: [] })),
          apiFetch<{ integrations: ShopIntegrationSummary[] }>(
            '/v1/shop/integrations',
          ).catch(() => ({ integrations: [] })),
          backupsApi
            .list()
            .then((res) => ({ blocked: false, snapshots: res.snapshots }))
            .catch((err) => ({
              blocked: err instanceof ApiError && err.status === 403,
              snapshots: [] as ShopBackupSnapshotRecord[],
            })),
          settingsApi.getNetworkInfo().catch(() => null),
        ]);
      hydrateFromSettings(settingsRes);
      if (teamRes.team.length > 0) {
        setTeam(teamRes.team);
      }
      if (integrationsRes.integrations.length > 0) {
        setByoIntegrations(integrationsRes.integrations);
      }
      setBackupRbacBlocked(backupsRes.blocked);
      if (!backupsRes.blocked) {
        setBackupSnapshots(backupsRes.snapshots);
      }
      if (netRes) {
        setNetworkInfo(netRes);
        if (netRes.lan_urls[0]) {
          setSelectedHostAddress((prev) =>
            prev === 'PRIMARY' ? netRes.lan_urls[0]!.address : prev,
          );
        }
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

  useEffect(() => {
    const roleCode = session?.activeShop.role_code ?? '';
    if (!roleCode) return undefined;
    let cancelled = false;
    if (
      roleCode === 'SERVICE_ADVISOR' ||
      roleCode === 'PARTS_MANAGER' ||
      roleCode === 'BOOKKEEPER'
    ) {
      setOnboardingState(null);
      roleOnboardingApi
        .getMe()
        .then((res) => {
          if (!cancelled) setRoleOnboardingState(res);
        })
        .catch(() => undefined);
    } else if (roleCode === 'OWNER' || roleCode === 'MANAGER') {
      setRoleOnboardingState(null);
      onboardingApi
        .getState()
        .then((res) => {
          if (!cancelled) setOnboardingState(res);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [session?.activeShop.role_code]);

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

  async function handleCreateBackupSnapshot(e: React.FormEvent) {
    e.preventDefault();
    setBackupBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await backupsApi.create({
        label: backupLabel.trim() || undefined,
      });
      setBackupSnapshots((prev) => [res.snapshot, ...prev]);
      setBackupLabel('');
      setSuccessMsg(
        `Created verified shop backup "${res.snapshot.label}".`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to create backup snapshot.',
      );
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleVerifyBackup(id: string) {
    setBackupBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await backupsApi.verify(id);
      setVerifyResults((prev) => ({ ...prev, [id]: res }));
      setSuccessMsg(
        res.valid
          ? `Backup checksum verified (${res.actual_sha256.slice(0, 12)}...).`
          : 'Backup checksum mismatch detected!',
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to verify backup.',
      );
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleDownloadBackup(snap: ShopBackupSnapshotRecord) {
    setErrorMsg(null);
    const url = backupsApi.getDownloadUrl(snap.id);
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        setErrorMsg(`Backup download failed (${res.status}).`);
        return;
      }
      const text = await res.text();
      setRestoreJsonText(text);
      const blob = new Blob([text], { type: 'application/json' });
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `openmechanic-backup-${snap.id.slice(0, 8)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(objUrl);
      setSuccessMsg(`Downloaded JSON snapshot "${snap.label}".`);
    } catch {
      setErrorMsg('Unable to download backup bundle.');
    }
  }

  async function handleDryRunRestoreCheck() {
    setBackupBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      let jsonText = restoreJsonText.trim();
      if (!jsonText && backupSnapshots[0]) {
        const res = await fetch(backupsApi.getDownloadUrl(backupSnapshots[0].id), {
          credentials: 'include',
        });
        if (!res.ok) {
          throw new Error(`Unable to load snapshot (${res.status}).`);
        }
        jsonText = await res.text();
        setRestoreJsonText(jsonText);
      }
      if (!jsonText) {
        setErrorMsg('Create a backup snapshot or paste/upload a JSON bundle first.');
        return;
      }
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const preview = await backupsApi.restorePreview(parsed);
      setRestoreSummary(preview);
      setSuccessMsg(
        preview.valid
          ? `Dry-run restore passed: ${preview.counts.customers} customers, ${preview.counts.vehicles} vehicles, ${preview.counts.canned_jobs} canned jobs ready.`
          : 'Dry-run restore flagged validation warnings.',
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Invalid JSON backup bundle.',
      );
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await settingsApi.uploadLogo(file);
      setShopLogoUrl(res.logo_url);
      setSuccessMsg('Custom shop logo uploaded and synced across Counter, Bay, Portal & Print.');
      window.dispatchEvent(new Event('om:shop-logo-updated'));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to upload shop logo.',
      );
    } finally {
      setLogoBusy(false);
    }
  }

  async function handleLogoDelete() {
    setLogoBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await settingsApi.deleteLogo();
      setShopLogoUrl(null);
      setSuccessMsg('Shop logo removed.');
      window.dispatchEvent(new Event('om:shop-logo-updated'));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to remove shop logo.',
      );
    } finally {
      setLogoBusy(false);
    }
  }

  async function handleCreateAdditionalShop(e: React.FormEvent) {
    e.preventDefault();
    if (!newShopName.trim()) return;
    setAddingShop(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await setupApi.createShop({
        name: newShopName.trim(),
        public_slug: newShopSlug.trim() || undefined,
        phone: newShopPhone.trim() || undefined,
        address: newShopAddress.trim() || undefined,
      });
      setAddShopOpen(false);
      setNewShopName('');
      setNewShopSlug('');
      setNewShopPhone('');
      setNewShopAddress('');
      setSuccessMsg(`Created additional shop "${res.shop.name}". Switch locations from the top bar or login.`);
      window.dispatchEvent(new Event('om:shop-logo-updated'));
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to create additional shop.',
      );
    } finally {
      setAddingShop(false);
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
      const bayLabels = bayLabelsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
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
          default_currency: defaultCurrency.trim().toUpperCase() || 'USD',
          bay_labels_jsonb: bayLabels.length > 0 ? bayLabels : undefined,
          repair_data_url_template: repairDataUrlTemplate.trim() || null,
          amenities_jsonb: amenities,
          business_hours_jsonb: businessHours,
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
      <BackOfficeNavStrip activeItem="settings" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            Shop Settings
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Set your shop info, state disclosures, tax rates, labor &amp; parts pricing, standard jobs, team permissions, and backups.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/counter/go-live"
            data-testid="settings-golive-link"
            className="min-h-[32px] px-2.5 py-1 rounded-md border-2 border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>Launch Checklist</span>
          </Link>
          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => router.push('/counter/onboarding')}
            leftIcon={<ListChecks className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="settings-launch-onboarding-btn"
          >
            Setup Wizard
          </Button>
          {(onboardingState &&
            (onboardingState.is_complete || onboardingState.is_dismissed)) ||
          (roleOnboardingState &&
            (roleOnboardingState.is_complete ||
              roleOnboardingState.is_dismissed)) ? (
              <Button
                type="button"
                variant="secondary"
                size="compact"
                loading={resettingOnboarding}
                onClick={async () => {
                  setResettingOnboarding(true);
                  setErrorMsg(null);
                  try {
                    if (roleOnboardingState) {
                      await roleOnboardingApi.resetMe();
                    } else {
                      await onboardingApi.reset();
                    }
                    router.push('/counter/onboarding');
                  } catch (err) {
                    setErrorMsg(
                      err instanceof ApiError
                        ? err.message
                        : 'Unable to re-open onboarding wizard.',
                    );
                    setResettingOnboarding(false);
                  }
                }}
                leftIcon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="settings-reset-onboarding-btn"
              >
                Re-open Setup Wizard
              </Button>
            ) : null}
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
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Shop Settings Sections"
        className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] pb-2"
      >
        {[
          { key: 'profile' as const, label: 'Shop Profile & Hours', Icon: ShieldCheck },
          { key: 'tax_matrices' as const, label: 'Tax & Pricing', Icon: Wrench },
          {
            key: 'canned_jobs' as const,
            label: `Standard Jobs (${cannedJobs.length})`,
            Icon: Sparkles,
          },
          { key: 'team' as const, label: 'Team & Permissions', Icon: Users },
          { key: 'integrations' as const, label: 'Reviews & Team Skills', Icon: Cpu },
          {
            key: 'byo_integrations' as const,
            label: 'Connected Apps',
            Icon: KeyRound,
          },
          {
            key: 'backups' as const,
            label: `Backups (${backupSnapshots.length})`,
            Icon: Archive,
          },
          {
            key: 'bay_qr' as const,
            label: 'Mobile & Bay QR',
            Icon: QrCode,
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
        <div className="flex flex-col gap-4">
        <form onSubmit={(e) => void handleSaveProfile(e)} className="flex flex-col gap-4">
          {/* V1.6 Shop Branding & Logo Uploader */}
          <Card density="compact" padding="md" data-testid="z31-shop-branding">
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <ImageIcon
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <span>Shop Branding &amp; Logo</span>
                </CardTitle>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  Upload a PNG, JPEG, or WebP logo (up to 2 MB). Appears in the Counter sidebar, Customer Approval Portal, Online Booking, and BAR Print Invoices.
                </p>
              </div>
              <Badge variant={shopLogoUrl ? 'pass' : 'neutral'} size="sm">
                {shopLogoUrl ? 'Custom Logo Active' : 'Default Icon'}
              </Badge>
            </CardHeader>

            <div className="mt-3 flex flex-wrap items-center gap-4">
              <div className="h-16 w-16 rounded-lg border border-[var(--border-strong)] bg-white flex items-center justify-center overflow-hidden shrink-0">
                {resolveApiAssetUrl(shopLogoUrl) ? (
                  <img
                    src={resolveApiAssetUrl(shopLogoUrl)!}
                    alt={`${shopName || 'Shop'} logo preview`}
                    data-testid="shop-logo-preview"
                    className="h-full w-full object-contain p-1"
                  />
                ) : (
                  <Wrench
                    className="h-7 w-7 text-slate-400"
                    aria-hidden="true"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <label className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer hover:opacity-95">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{logoBusy ? 'Uploading...' : 'Upload Logo'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={logoBusy}
                    onChange={(e) => void handleLogoUpload(e)}
                    data-testid="shop-logo-file-input"
                    className="sr-only"
                  />
                </label>

                {shopLogoUrl && (
                  <Button
                    type="button"
                    variant="danger"
                    size="compact"
                    loading={logoBusy}
                    onClick={() => void handleLogoDelete()}
                    leftIcon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="remove-shop-logo-btn"
                  >
                    Remove Logo
                  </Button>
                )}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
              <span className="text-xs text-[var(--text-secondary)]">
                Expanding to a second location? Provision another shop under your organization.
              </span>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => setAddShopOpen(true)}
                leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="add-shop-open-btn"
              >
                Add Shop Location
              </Button>
            </div>
          </Card>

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
              <Input
                label="Default Currency (ISO)"
                mono
                maxLength={3}
                value={defaultCurrency}
                onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
              />
              <Input
                label="Bay Labels (comma-separated)"
                value={bayLabelsCsv}
                onChange={(e) => setBayLabelsCsv(e.target.value)}
                placeholder="Bay 1, Bay 2, Bay 3, Bay 4"
              />
              <div className="sm:col-span-2 lg:col-span-3">
                <Input
                  label="Repair Data URL Template (ALLDATA / ProDemand BYO Subscription)"
                  mono
                  value={repairDataUrlTemplate}
                  onChange={(e) => setRepairDataUrlTemplate(e.target.value)}
                  placeholder="https://my.alldata.com/search?vin={vin}&year={year}&make={make}&model={model}"
                  data-testid="settings-repair-data-template"
                />
              </div>
            </div>

            {/* V1.9 Public Storefront Amenities & Business Hours */}
            <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] flex flex-col gap-3">
              <div>
                <div className="text-xs font-bold text-[var(--text-primary)] mb-1.5">
                  Driver Directory Amenities (`/drivers`)
                </div>
                <div className="flex flex-wrap gap-2">
                  {SHOP_AMENITY_VALUES.map((am) => {
                    const checked = amenities.includes(am);
                    return (
                      <label
                        key={am}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setAmenities((prev) =>
                              e.target.checked
                                ? [...prev, am]
                                : prev.filter((item) => item !== am),
                            )
                          }
                          data-testid={`settings-amenity-${am}`}
                        />
                        <span>{SHOP_AMENITY_LABELS[am]}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-[var(--text-primary)] mb-1.5">
                  Public Storefront Business Hours (HH:MM-HH:MM or blank for Closed)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                  {(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const).map(
                    (day) => (
                      <Input
                        key={day}
                        label={day.toUpperCase()}
                        mono
                        value={businessHours[day] ?? ''}
                        placeholder="Closed"
                        onChange={(e) => {
                          const val = e.target.value.trim();
                          setBusinessHours((prev) => ({
                            ...prev,
                            [day]: val || null,
                          }));
                        }}
                      />
                    ),
                  )}
                </div>
              </div>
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
        <MobileAccessSettingsCard
          networkInfo={networkInfo}
          publicSlug={publicSlug}
          onNotify={setSuccessMsg}
          onOpenBayQrTab={() => setActiveTab('bay_qr')}
        />
        </div>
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

      {/* TAB 4A: TEAM, LOGINS, BAY PINS & GRANULAR PERMISSIONS (V1.27) */}
      {activeTab === 'team' && (
        <TeamAccessSection
          actorUserId={session?.user.id ?? ''}
          actorRole={session?.activeShop.role_code ?? 'SERVICE_ADVISOR'}
          actorEffectivePermissions={session?.activeShop.effective_permissions ?? []}
        />
      )}

      {/* TAB 4: TEAM & INTEGRATIONS */}
      {activeTab === 'integrations' && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          <Card density="compact" padding="md">
            <CardHeader className="flex-wrap">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-[var(--accent-primary)]" />
                <CardTitle>Shop Team &amp; Zero-Seat-Tax Roster</CardTitle>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="pass">$0 / seat</Badge>
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  onClick={() => setActiveTab('team')}
                  data-testid="settings-open-team-access-btn"
                >
                  Manage Logins, PINs &amp; Permissions →
                </Button>
              </div>
            </CardHeader>

            <div className="flex flex-col gap-2">
              {team.map((member) => (
                <div
                  key={member.id}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-bold">{member.full_name}</div>
                    <div className="text-xs text-[var(--text-muted)]">
                      {member.email}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="accent" mono>
                      {member.role_code}
                    </Badge>
                    {member.flat_rate_cents ? (
                      <span className="tabular-nums text-xs text-[var(--text-secondary)]">
                        {formatCents(member.flat_rate_cents)}/flag hr
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
              <span className="text-xs text-[var(--text-secondary)]">
                Expanding to a second location? Provision another shop under your organization.
              </span>
              <Button
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => setAddShopOpen(true)}
                leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                data-testid="add-shop-open-btn"
              >
                Add Shop Location
              </Button>
            </div>
          </Card>

          <Card density="compact" padding="md">
            <CardHeader>
              <CardTitle>Built-In Tools &amp; Connected App Status</CardTitle>
            </CardHeader>

            <div className="flex flex-col gap-2">
              {adapters.map((ad) => (
                <div
                  key={ad.id}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-bold">{ad.name}</div>
                    <div className="text-xs text-[var(--text-muted)]">
                      {ad.category} · {ad.mode.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <Badge variant={ad.configured ? 'pass' : 'neutral'}>
                    {ad.configured ? 'Active' : 'Server Key Needed'}
                  </Badge>
                </div>
              ))}
            </div>
          </Card>
          </div>
          <MechanicProfilesSettingsSection />
        </div>
      )}

      {/* TAB 5: ENCRYPTED BYO INTEGRATIONS (V1.3) */}
      {activeTab === 'byo_integrations' && (
        <div className="flex flex-col gap-4" data-testid="z15-integrations">
          <Card density="compact" padding="md">
            <CardHeader>
              <div>
                <CardTitle>Connected Business Accounts</CardTitle>
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
                  Connect your own Twilio, Stripe, wholesale parts, or QuickBooks accounts. All keys are stored encrypted and locked to your shop.
                </p>
              </div>
              <Badge variant="pass" size="sm">
                Zero Credential Markup
              </Badge>
            </CardHeader>
          </Card>

          {qboCallbackBanner && (
            <div
              data-testid="qbo-oauth-callback-banner"
              role={qboCallbackBanner.kind === 'error' ? 'alert' : 'status'}
              className={[
                'rounded-md border px-3 py-2 text-xs font-semibold',
                qboCallbackBanner.kind === 'error'
                  ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                  : 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]',
              ].join(' ')}
            >
              {qboCallbackBanner.text}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {BYO_PROVIDER_SPECS.map((spec) => {
              const summary = byoIntegrations.find(
                (i) => i.provider === spec.provider,
              );
              if (spec.provider === 'quickbooks') {
                return (
                  <QboSettingsCard
                    key="quickbooks"
                    summary={summary}
                    onChanged={loadSettings}
                  />
                );
              }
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

                    {spec.fields.map((field) =>
                      field.options ? (
                        <Select
                          key={field.key}
                          label={field.label}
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
                          data-testid={`integration-input-${spec.provider}-${field.key}`}
                        >
                          <option value="">Select provider driver...</option>
                          {field.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </Select>
                      ) : (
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
                      ),
                    )}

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

      {/* TAB 6: VERIFIED SHOP BACKUPS & DRY-RUN RESTORE (V1.4) */}
      {activeTab === 'backups' && (
        <div className="flex flex-col gap-4" data-testid="z21-backups">
          {backupRbacBlocked ? (
            <Card density="compact" padding="md">
              <div className="flex items-start gap-2 text-xs sm:text-sm font-semibold text-[var(--monitor-fg)]">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Shop Owner or Manager access is required to create, check, or test backup files.
                </span>
              </div>
            </Card>
          ) : (
            <>
              <Card density="compact" padding="md">
                <CardHeader>
                  <div>
                    <CardTitle>
                      Shop Backups &amp; Exports
                    </CardTitle>
                    <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-0.5">
                      Save a portable copy of your customers, vehicles, invoices, and parts history to your computer anytime.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href="/counter/go-live#backup-drill"
                      data-testid="settings-backups-golive-link"
                      className="min-h-[34px] px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1"
                    >
                      <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                      <span>Run Verification Drill</span>
                    </Link>
                    <Badge variant="pass" size="sm">
                      Automatic Daily Backup: Active
                    </Badge>
                  </div>
                </CardHeader>

                <div
                  data-testid="z70-backup-status-summary"
                  className="mt-2 rounded-lg border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold"
                >
                  <span>
                    Automatic Daily Backup: Active ·{' '}
                    {backupSnapshots[0]
                      ? `Last saved ${new Date(backupSnapshots[0].created_at).toLocaleDateString()}`
                      : 'Verified daily safety checks active'}
                  </span>
                  {backupSnapshots[0] && (
                    <Button
                      type="button"
                      size="compact"
                      variant="pass"
                      onClick={() => void handleDownloadBackup(backupSnapshots[0]!)}
                      leftIcon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      Download Copy to Computer
                    </Button>
                  )}
                </div>

                <form
                  onSubmit={(e) => void handleCreateBackupSnapshot(e)}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end mt-3"
                >
                  <div className="sm:col-span-8">
                    <Input
                      label="Backup Label (optional)"
                      value={backupLabel}
                      onChange={(e) => setBackupLabel(e.target.value)}
                      placeholder="Month-end shop backup"
                      data-testid="backup-label-input"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <Button
                      type="submit"
                      variant="primary"
                      size="md"
                      fullWidth
                      loading={backupBusy}
                      leftIcon={<Archive className="h-4 w-4" aria-hidden="true" />}
                      data-testid="create-backup-snapshot-btn"
                    >
                      Save Backup Now
                    </Button>
                  </div>
                </form>
              </Card>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <Card density="compact" padding="md" className="lg:col-span-7 flex flex-col gap-2.5">
                  <CardHeader className="mb-0">
                    <CardTitle>
                      Saved Backups ({backupSnapshots.length})
                    </CardTitle>
                  </CardHeader>

                  {backupSnapshots.length === 0 ? (
                    <div className="py-4 px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs text-[var(--text-secondary)]">
                      Automatic daily safety checks are active. Click <strong>Save Backup Now</strong> above whenever you want to download an extra file to your computer.
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {backupSnapshots.map((snap) => {
                        const verifyRes = verifyResults[snap.id];
                        return (
                          <div
                            key={snap.id}
                            data-testid={`backup-snapshot-${snap.id}`}
                            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-[var(--text-primary)]">
                                  {snap.label}
                                </div>
                                <div className="text-xs text-[var(--text-muted)] flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5 tabular-nums">
                                  <span>
                                    {new Date(snap.created_at).toLocaleString()}
                                  </span>
                                  <span>
                                    {(snap.byte_size / 1024).toFixed(1)} KB
                                  </span>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {verifyRes ? (
                                  <Badge
                                    variant={verifyRes.valid ? 'pass' : 'urgent'}
                                    size="sm"
                                    data-testid={`backup-verify-badge-${snap.id}`}
                                  >
                                    {verifyRes.valid
                                      ? 'Integrity Verified'
                                      : 'File Check Failed'}
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" size="sm">
                                    Ready
                                  </Badge>
                                )}
                              </div>
                            </div>

                            <details className="text-xs text-[var(--text-muted)]">
                              <summary className="cursor-pointer font-medium hover:text-[var(--text-primary)]">
                                Technical Support Diagnostics
                              </summary>
                              <div className="mt-1 mono-code truncate">
                                Schema v{snap.schema_version} · SHA-256: {snap.sha256_checksum}
                              </div>
                            </details>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
                              <div className="flex flex-wrap gap-2 text-xs text-[var(--text-secondary)] tabular-nums">
                                {Object.entries(snap.record_counts_jsonb ?? {})
                                  .slice(0, 4)
                                  .map(([k, v]) => (
                                    <span key={k}>
                                      {k.replace(/_/g, ' ')}: <strong>{v}</strong>
                                    </span>
                                  ))}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="compact"
                                  loading={backupBusy}
                                  onClick={() => void handleVerifyBackup(snap.id)}
                                  data-testid={`verify-backup-${snap.id}`}
                                >
                                  Verify File
                                </Button>
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="compact"
                                  onClick={() => void handleDownloadBackup(snap)}
                                  leftIcon={
                                    <Download
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                  }
                                  data-testid={`download-backup-${snap.id}`}
                                >
                                  Download Copy to Computer
                                </Button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                <Card density="compact" padding="md" className="lg:col-span-5 flex flex-col gap-3">
                  <CardHeader className="mb-0">
                    <CardTitle>Test Backup File Before Importing</CardTitle>
                  </CardHeader>

                  <p className="text-xs text-[var(--text-secondary)]">
                    Test a backup file before importing. Nothing in your live shop data will be changed.
                  </p>

                  <input
                    type="file"
                    accept=".json,application/json"
                    data-testid="restore-file-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      void file.text().then((txt) => setRestoreJsonText(txt));
                    }}
                    className="text-xs text-[var(--text-secondary)] file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--border-strong)] file:bg-[var(--bg-surface-alt)] file:text-xs file:font-semibold file:text-[var(--text-primary)]"
                  />

                  <details className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 text-xs">
                    <summary className="cursor-pointer font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                      Advanced: Paste Backup File Text
                    </summary>
                    <textarea
                      rows={5}
                      value={restoreJsonText}
                      onChange={(e) => setRestoreJsonText(e.target.value)}
                      placeholder="Paste backup file text here, or leave blank and click Test Backup File to inspect your latest backup..."
                      data-testid="restore-json-textarea"
                      className="mt-2 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs mono-code text-[var(--text-primary)]"
                    />
                  </details>

                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    loading={backupBusy}
                    onClick={() => void handleDryRunRestoreCheck()}
                    data-testid="dry-run-restore-btn"
                  >
                    Test Backup File (No Changes)
                  </Button>

                  {restoreSummary && (
                    <div
                      data-testid="restore-preview-summary"
                      className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 text-xs flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[var(--text-primary)]">
                          Dry-Run Restore Preview
                        </span>
                        <Badge
                          variant={restoreSummary.valid ? 'pass' : 'urgent'}
                          size="sm"
                        >
                          {restoreSummary.valid ? 'Valid Bundle' : 'Invalid'}
                        </Badge>
                      </div>
                      <details className="text-xs text-[var(--text-muted)]">
                        <summary className="cursor-pointer font-medium hover:text-[var(--text-primary)]">
                          Technical Checksum
                        </summary>
                        <div className="mono-code truncate mt-1">
                          SHA-256: {restoreSummary.sha256_checksum}
                        </div>
                      </details>
                      <div className="grid grid-cols-2 gap-1.5 tabular-nums pt-1 border-t border-[var(--border-subtle)]">
                        <span>
                          Customers: <strong>{restoreSummary.counts.customers}</strong>
                        </span>
                        <span>
                          Vehicles: <strong>{restoreSummary.counts.vehicles}</strong>
                        </span>
                        <span>
                          Canned Jobs: <strong>{restoreSummary.counts.canned_jobs}</strong>
                        </span>
                        <span>
                          Vendors: <strong>{restoreSummary.counts.vendors}</strong>
                        </span>
                        <span>
                          Catalog Items:{' '}
                          <strong>{restoreSummary.counts.vendor_catalog_items}</strong>
                        </span>
                      </div>
                      {restoreSummary.warnings.length > 0 && (
                        <div className="text-[11px] text-[var(--monitor-fg)]">
                          {restoreSummary.warnings.join(' · ')}
                        </div>
                      )}
                    </div>
                  )}
                </Card>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 7: MOBILE & BAY TABLET QR CONNECT (V1.5) */}
      {activeTab === 'bay_qr' && (
        <div className="flex flex-col gap-4" data-testid="z26-bay-qr">
          <Card density="compact" padding="md">
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Smartphone
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <span>
                    Zero-App Mobile Bay &amp; Customer Booking QR Codes
                  </span>
                </CardTitle>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                  100% offline SVG QR generation (zero external services). Point any iPad, Android tablet, or phone camera to launch Bay DVI Mode or Online Booking.
                </p>
              </div>
              <Badge variant="pass" size="sm">
                Offline SVG QR
              </Badge>
            </CardHeader>

            {networkInfo && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  Target Host / LAN IP:
                </span>
                <Button
                  type="button"
                  variant={
                    selectedHostAddress === 'PRIMARY' ? 'primary' : 'secondary'
                  }
                  size="compact"
                  onClick={() => setSelectedHostAddress('PRIMARY')}
                  data-testid="qr-host-primary"
                >
                  App Origin ({networkInfo.app_origin})
                </Button>
                {networkInfo.lan_urls.map((lan) => (
                  <Button
                    key={`${lan.interface_name}-${lan.address}`}
                    type="button"
                    variant={
                      selectedHostAddress === lan.address
                        ? 'primary'
                        : 'secondary'
                    }
                    size="compact"
                    onClick={() => setSelectedHostAddress(lan.address)}
                    data-testid={`qr-host-${lan.address}`}
                  >
                    {lan.interface_name}: {lan.address}
                  </Button>
                ))}
              </div>
            )}
          </Card>

          {(() => {
            const activeLan = networkInfo?.lan_urls.find(
              (l) => l.address === selectedHostAddress,
            );
            const fallbackOrigin =
              typeof window !== 'undefined'
                ? window.location.origin
                : 'http://localhost:3000';
            const bayUrl =
              activeLan?.bay_url ??
              networkInfo?.primary_urls.bay_url ??
              `${fallbackOrigin}/bay`;
            const bookingSlug = networkInfo?.public_slug || publicSlug || 'book';
            const bookingUrl =
              activeLan?.booking_url ??
              networkInfo?.primary_urls.booking_url ??
              `${fallbackOrigin}/book/${bookingSlug}`;
            const counterUrl =
              activeLan?.counter_url ??
              networkInfo?.primary_urls.counter_url ??
              `${fallbackOrigin}/counter`;

            const copyTargetUrl = async (label: string, url: string) => {
              try {
                await navigator.clipboard.writeText(url);
                setSuccessMsg(`Copied ${label} URL: ${url}`);
              } catch {
                setSuccessMsg(`${label} URL: ${url}`);
              }
            };

            return (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <Card
                  density="compact"
                  padding="md"
                  className="flex flex-col items-center gap-3 text-center"
                >
                  <div className="w-full flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[var(--text-primary)]">
                      Shop-Floor Bay Tablet Mode
                    </span>
                    <Badge variant="accent" size="sm">
                      /bay
                    </Badge>
                  </div>
                  <QrCodeSvg
                    value={bayUrl}
                    size={184}
                    label={`QR code for Shop-Floor Bay Tablet (${bayUrl})`}
                    testId="qr-code-bay"
                  />
                  <div
                    className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs mono-code text-[var(--text-primary)] break-all"
                    data-testid="qr-url-bay"
                  >
                    {bayUrl}
                  </div>
                  <div className="w-full flex flex-wrap items-center justify-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="compact"
                      onClick={() => void copyTargetUrl('Bay Mode', bayUrl)}
                      leftIcon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="copy-bay-url-btn"
                    >
                      Copy URL
                    </Button>
                    <a
                      href={bayUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 min-h-[34px] px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                      <span>Open Bay</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                </Card>

                <Card
                  density="compact"
                  padding="md"
                  className="flex flex-col items-center gap-3 text-center"
                >
                  <div className="w-full flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[var(--text-primary)]">
                      Customer Self-Booking Portal
                    </span>
                    <Badge variant="pass" size="sm">
                      /book/{networkInfo?.public_slug || publicSlug || 'book'}
                    </Badge>
                  </div>
                  <QrCodeSvg
                    value={bookingUrl}
                    size={184}
                    label={`QR code for Online Service Booking (${bookingUrl})`}
                    testId="qr-code-booking"
                  />
                  <div
                    className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs mono-code text-[var(--text-primary)] break-all"
                    data-testid="qr-url-booking"
                  >
                    {bookingUrl}
                  </div>
                  <div className="w-full flex flex-wrap items-center justify-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="compact"
                      onClick={() =>
                        void copyTargetUrl('Public Booking', bookingUrl)
                      }
                      leftIcon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="copy-booking-url-btn"
                    >
                      Copy URL
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="compact"
                      onClick={() => void copyTargetUrl('Counter', counterUrl)}
                      leftIcon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="copy-counter-url-btn"
                    >
                      Copy Counter URL
                    </Button>
                  </div>
                </Card>
              </div>
            );
          })()}
        </div>
      )}

      {/* Owner Multi-Shop Creation Modal (V1.8) */}
      <ModalSheet
        open={addShopOpen}
        onClose={() => setAddShopOpen(false)}
        title="Add New Shop Location"
        description="Provision an additional repair shop under your organization."
      >
        <form
          onSubmit={(e) => void handleCreateAdditionalShop(e)}
          className="flex flex-col gap-3"
          data-testid="add-shop-modal"
        >
          <Input
            label="Shop Name *"
            required
            value={newShopName}
            onChange={(e) => setNewShopName(e.target.value)}
            placeholder="Northside Auto Service"
            data-testid="add-shop-name-input"
          />
          <Input
            label="Public Booking Slug (optional)"
            mono
            value={newShopSlug}
            onChange={(e) =>
              setNewShopSlug(
                e.target.value
                  .toLowerCase()
                  .replace(/[^a-z0-9-]+/g, '-')
                  .replace(/^-+|-+$/g, ''),
              )
            }
            placeholder="northside-auto"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              label="Phone (optional)"
              value={newShopPhone}
              onChange={(e) => setNewShopPhone(e.target.value)}
              placeholder="+15559876543"
            />
            <Input
              label="Address (optional)"
              value={newShopAddress}
              onChange={(e) => setNewShopAddress(e.target.value)}
              placeholder="250 Oak Blvd"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => setAddShopOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={addingShop}
              data-testid="submit-create-shop-btn"
            >
              Create Shop Location
            </Button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
