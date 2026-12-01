'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Check,
  Database,
  FileSpreadsheet,
  ListChecks,
  MinusCircle,
  Rocket,
  ShieldAlert,
  Sparkles,
  Upload,
  Users,
  Wrench,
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
import type { ComplianceProfile, Vendor } from '@openmechanic/contracts';
import {
  ApiError,
  apiFetch,
  formatCents,
  importApi,
  integrationsApi,
  onboardingApi,
  partsApi,
  resolveApiAssetUrl,
  schedulerApi,
  settingsApi,
  type ApplyStarterPacksResponse,
  type BusinessHoursMap,
  type ImportCommitResult,
  type ImportDryRunResult,
  type ImportSourceSystem,
  type IntegrationProvider,
  type OnboardingStateResponse,
  type OnboardingStepId,
  type OnboardingStepStatus,
  type ShopIntegrationSummary,
  type ShopNetworkInfoResponse,
  type TeamMemberSummary,
} from '@/lib/api-client';
import { useCounterShell } from '@/components/counter/CounterShell';
import { QboSettingsCard } from '@/components/counter/QboSettingsCard';
import { RoleOnboardingWizard } from '@/components/counter/RoleOnboardingWizard';
import { copyToClipboard } from '@/lib/platform';

const STEP_IDS = [
  'shop_profile',
  'rates_and_jobs',
  'team_and_schedule',
  'accounting_and_payments',
  'parts_and_repair_data',
  'data_migration',
  'launch_ready',
] as const satisfies readonly OnboardingStepId[];

function parseOnboardingStepId(raw: string | null): OnboardingStepId | null {
  if (!raw) return null;
  return (STEP_IDS as readonly string[]).includes(raw)
    ? (raw as OnboardingStepId)
    : null;
}

const STARTER_PARTS_TIERS = [
  { range: '$0 – $5', multiplier: '3.00x', exampleCostCents: 300, exampleSellCents: 900 },
  { range: '$5 – $25', multiplier: '2.40x', exampleCostCents: 1500, exampleSellCents: 3600 },
  { range: '$25 – $100', multiplier: '1.90x', exampleCostCents: 6000, exampleSellCents: 11400 },
  { range: '$100 – $300', multiplier: '1.70x', exampleCostCents: 18000, exampleSellCents: 30600 },
  { range: '$300+', multiplier: '1.67x', exampleCostCents: 40000, exampleSellCents: 66800 },
];

const STARTER_CANNED_JOBS = [
  { code: 'OIL-SYN', title: 'Full Synthetic Oil Service & 27-Pt Safety DVI', hours: '0.60h' },
  { code: 'DIAG-CHK', title: 'Check Engine Light & Computer Diagnostic (L1)', hours: '1.00h' },
  { code: 'BRK-FRT', title: 'Front Brake Pads & Rotors Service', hours: '1.60h' },
  { code: 'TIRE-ROT', title: '4-Wheel Tire Rotation, Balance & Tread Check', hours: '0.70h' },
  { code: 'BATT-SVC', title: 'Battery Test, Replacement & Charging Check', hours: '0.50h' },
  { code: 'AC-SERV', title: 'A/C Performance Check, Evacuate & Recharge', hours: '1.20h' },
];

const SAMPLE_MIGRATION_CSV = [
  'first_name,last_name,phone,email,vin,year,make,model,odometer_in,ro_number,total_cents',
  'Alex,Rivera,415-555-0142,alex.rivera@example.com,1HGCM82633A004352,2018,Honda,Accord,64210,1045,42850',
  'Jordan,Patel,415-555-0188,jordan.patel@example.com,1FTFW1ET5DFC10312,2020,Ford,F-150,48900,1046,89200',
].join('\n');

const DAY_KEYS: Array<{ key: keyof BusinessHoursMap; label: string }> = [
  { key: 'mon', label: 'Monday' },
  { key: 'tue', label: 'Tuesday' },
  { key: 'wed', label: 'Wednesday' },
  { key: 'thu', label: 'Thursday' },
  { key: 'fri', label: 'Friday' },
  { key: 'sat', label: 'Saturday' },
  { key: 'sun', label: 'Sunday' },
];

function stepStatusDisplay(status: OnboardingStepStatus): {
  label: string;
  variant: 'pass' | 'accent' | 'neutral';
} {
  switch (status) {
    case 'COMPLETED':
      return { label: 'Done', variant: 'pass' };
    case 'SKIPPED':
      return { label: 'Skipped', variant: 'neutral' };
    case 'IN_PROGRESS':
      return { label: 'Current', variant: 'accent' };
    default:
      return { label: 'Pending', variant: 'neutral' };
  }
}

export default function CounterOnboardingWizardPage() {
  const { session, authChecked } = useCounterShell();
  const roleCode = session?.activeShop.role_code ?? '';

  if (!authChecked) {
    return (
      <div
        data-testid="z61-onboarding-wizard"
        className="flex flex-col gap-4 min-w-0"
      >
        <div className="h-44 rounded-lg bg-[var(--bg-surface-alt)] animate-pulse" />
      </div>
    );
  }

  if (
    roleCode === 'SERVICE_ADVISOR' ||
    roleCode === 'PARTS_MANAGER' ||
    roleCode === 'BOOKKEEPER'
  ) {
    return <RoleOnboardingWizard />;
  }

  return <OwnerManagerOnboardingWizard />;
}

function OwnerManagerOnboardingWizard() {
  const router = useRouter();
  const { session } = useCounterShell();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const userNavigatedRef = useRef(false);

  const [state, setState] = useState<OnboardingStateResponse | null>(null);
  const [currentStep, setCurrentStep] = useState<OnboardingStepId>('shop_profile');
  const [mobileStepsOpen, setMobileStepsOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [qboBanner, setQboBanner] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  // Supporting workspace data
  const [team, setTeam] = useState<TeamMemberSummary[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [integrations, setIntegrations] = useState<ShopIntegrationSummary[]>([]);
  const [networkInfo, setNetworkInfo] = useState<ShopNetworkInfoResponse | null>(null);
  const [copiedLanUrl, setCopiedLanUrl] = useState(false);

  // Step 1: Shop Profile & Compliance
  const [shopName, setShopName] = useState('');
  const [shopPhone, setShopPhone] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [stateCode, setStateCode] = useState('CA');
  const [complianceProfile, setComplianceProfile] =
    useState<ComplianceProfile>('CA_BAR');
  const [timezone, setTimezone] = useState('America/Los_Angeles');
  const [shopLogoUrl, setShopLogoUrl] = useState<string | null>(null);
  const [roOffset, setRoOffset] = useState('1001');
  const [invOffset, setInvOffset] = useState('1001');
  const [stateRegNumber, setStateRegNumber] = useState('');
  const [epaNumber, setEpaNumber] = useState('');
  const [complianceExpanded, setComplianceExpanded] = useState(false);

  // Step 2: Rates, Tax & Starter Packs
  const [laborRateDollars, setLaborRateDollars] = useState('165.00');
  const [taxRatePct, setTaxRatePct] = useState('8.5');
  const [partsTaxableLaborExempt, setPartsTaxableLaborExempt] = useState(true);
  const [starterPackResult, setStarterPackResult] =
    useState<ApplyStarterPacksResponse | null>(null);

  // Step 3: Team, Hours & Bays
  const [bayLabelsCsv, setBayLabelsCsv] = useState('Bay 1, Bay 2, Bay 3, Bay 4');
  const [businessHours, setBusinessHours] = useState<BusinessHoursMap>({
    mon: '08:00-17:00',
    tue: '08:00-17:00',
    wed: '08:00-17:00',
    thu: '08:00-17:00',
    fri: '08:00-17:00',
    sat: '08:30-14:00',
    sun: null,
  });

  // Step 4: Optional Stripe/Twilio Drawer
  const [stripeTwilioOpen, setStripeTwilioOpen] = useState(false);
  const [stripeSecretKey, setStripeSecretKey] = useState('');
  const [twilioSid, setTwilioSid] = useState('');
  const [twilioToken, setTwilioToken] = useState('');
  const [twilioFrom, setTwilioFrom] = useState('');

  // Step 5: Parts & Repair Data
  const [repairDataTemplate, setRepairDataTemplate] = useState('');
  const [partnersDrawerOpen, setPartnersDrawerOpen] = useState(false);
  const [partnerProvider, setPartnerProvider] =
    useState<IntegrationProvider>('partstech');
  const [partnerApiKey, setPartnerApiKey] = useState('');
  const [partnerAccountId, setPartnerAccountId] = useState('');

  // Step 6: CSV Data Migration
  const [importSource, setImportSource] = useState<ImportSourceSystem>('AUTO');
  const [csvText, setCsvText] = useState('');
  const [dryRunResult, setDryRunResult] = useState<ImportDryRunResult | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);

  const canModify =
    !session ||
    session.activeShop.role_code === 'OWNER' ||
    session.activeShop.role_code === 'MANAGER';

  const roleCode = session?.activeShop.role_code ?? '';
  const isTechRole = roleCode === 'TECH';

  const loadWizardData = useCallback(async (preserveStep = false) => {
    if (isTechRole) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [obRes, settingsRes, teamRes, vendorsRes, intRes, netRes] =
        await Promise.all([
          onboardingApi.getState(),
          settingsApi.getSettings(),
          settingsApi.getTeam().catch(() => ({ team: [] })),
          partsApi.listVendors().catch(() => ({ vendors: [] })),
          apiFetch<{ integrations: ShopIntegrationSummary[] }>(
            '/v1/shop/integrations',
          ).catch(() => ({ integrations: [] })),
          settingsApi.getNetworkInfo().catch(() => null),
        ]);

      setState(obRes);
      if (!preserveStep) {
        const qs =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search)
            : null;
        const urlStep = parseOnboardingStepId(qs?.get('step') ?? null);
        const qboOutcome = qs?.get('qbo');
        if (qboOutcome === 'connected') {
          setQboBanner({
            kind: 'success',
            text: 'QuickBooks Online OAuth 2.0 connected! Your Chart-of-Accounts mapper and live sync are ready.',
          });
          setCurrentStep(urlStep ?? 'accounting_and_payments');
        } else if (qboOutcome === 'error') {
          setQboBanner({
            kind: 'error',
            text: `QuickBooks OAuth failed: ${qs?.get('reason') ?? 'Authorization incomplete.'}`,
          });
          setCurrentStep(urlStep ?? 'accounting_and_payments');
        } else if (urlStep) {
          setCurrentStep(urlStep);
        } else {
          setCurrentStep(obRes.current_step);
        }

        if (typeof window !== 'undefined' && (qboOutcome || qs?.has('reason'))) {
          const cleanStep = urlStep ?? 'accounting_and_payments';
          window.history.replaceState(
            {},
            '',
            `/counter/onboarding?step=${encodeURIComponent(cleanStep)}`,
          );
        }
      }

      if (settingsRes.shop) {
        setShopName(settingsRes.shop.name ?? '');
        setShopPhone(settingsRes.shop.phone ?? '');
        setShopAddress(settingsRes.shop.address ?? '');
        setStateCode(settingsRes.shop.state_code ?? 'CA');
        setComplianceProfile(settingsRes.shop.compliance_profile ?? 'CA_BAR');
        setTimezone(settingsRes.shop.timezone ?? 'America/Los_Angeles');
        setShopLogoUrl(settingsRes.shop.logo_url ?? null);
        setRoOffset(
          String(
            settingsRes.shop.ro_number_offset ??
              settingsRes.shop.next_ro_number ??
              1001,
          ),
        );
        setInvOffset(
          String(
            settingsRes.shop.invoice_number_offset ??
              settingsRes.shop.next_invoice_number ??
              1001,
          ),
        );
        setStateRegNumber(settingsRes.shop.state_reg_number ?? '');
        setEpaNumber(settingsRes.shop.epa_number ?? '');
        setRepairDataTemplate(settingsRes.shop.repair_data_url_template ?? '');
        if (
          Array.isArray(settingsRes.shop.bay_labels_jsonb) &&
          settingsRes.shop.bay_labels_jsonb.length > 0
        ) {
          setBayLabelsCsv(settingsRes.shop.bay_labels_jsonb.join(', '));
        }
        if (settingsRes.shop.business_hours_jsonb) {
          setBusinessHours(settingsRes.shop.business_hours_jsonb);
        }
      }

      if (settingsRes.labor_matrix) {
        setLaborRateDollars(
          ((settingsRes.labor_matrix.base_rate_cents ?? 16500) / 100).toFixed(2),
        );
      }

      if (settingsRes.tax_profile) {
        setTaxRatePct(
          ((settingsRes.tax_profile.combined_rate_ppm ?? 0) / 10_000)
            .toFixed(3)
            .replace(/0+$/, '')
            .replace(/\.$/, '') || '0',
        );
        setPartsTaxableLaborExempt(
          Boolean(settingsRes.tax_profile.parts_taxable) &&
            !settingsRes.tax_profile.repair_labor_taxable,
        );
      }

      setTeam(teamRes.team);
      setVendors(vendorsRes.vendors);
      setIntegrations(intRes.integrations);
      setNetworkInfo(netRes);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Shop Onboarding Wizard state.',
      );
    } finally {
      setLoading(false);
    }
  }, [isTechRole]);

  useEffect(() => {
    void loadWizardData(false);
  }, [loadWizardData]);

  useEffect(() => {
    if (userNavigatedRef.current) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [currentStep]);

  const currentIdx = STEP_IDS.indexOf(currentStep);

  function goToStep(stepId: OnboardingStepId) {
    userNavigatedRef.current = true;
    setCurrentStep(stepId);
    setMobileStepsOpen(false);
    setErrorMsg(null);
    setStatusMsg(null);
  }

  async function handleSaveAndContinue() {
    if (!canModify) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const nextStep = STEP_IDS[Math.min(STEP_IDS.length - 1, currentIdx + 1)]!;

      if (currentStep === 'shop_profile') {
        if (!shopName.trim()) {
          setErrorMsg('Shop Name is required before continuing.');
          setBusy(false);
          return;
        }
        await settingsApi.updateSettings({
          shop: {
            name: shopName.trim(),
            phone: shopPhone.trim() || undefined,
            address: shopAddress.trim() || undefined,
            state_code: stateCode.trim().toUpperCase() || 'CA',
            compliance_profile: complianceProfile,
            timezone: timezone.trim() || 'America/Los_Angeles',
            ro_number_offset: Number.parseInt(roOffset, 10) || 1001,
            invoice_number_offset: Number.parseInt(invOffset, 10) || 1001,
            state_reg_number: stateRegNumber.trim() || null,
            epa_number: epaNumber.trim() || null,
          },
        });
      } else if (currentStep === 'rates_and_jobs') {
        const rateCents = Math.max(
          0,
          Math.round((Number.parseFloat(laborRateDollars) || 0) * 100),
        );
        const ratePpm = Math.max(
          0,
          Math.round((Number.parseFloat(taxRatePct) || 0) * 10_000),
        );
        await settingsApi.updateSettings({
          labor_matrix: { base_rate_cents: rateCents },
          tax_profile: {
            combined_rate_ppm: ratePpm,
            ...(partsTaxableLaborExempt
              ? {
                  parts_taxable: true,
                  repair_labor_taxable: false,
                  diag_labor_taxable: false,
                }
              : {}),
          },
        });
      } else if (currentStep === 'team_and_schedule') {
        const bayLabels = bayLabelsCsv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        await Promise.all([
          settingsApi.updateSettings({
            shop: {
              bay_labels_jsonb:
                bayLabels.length > 0 ? bayLabels : ['Bay 1', 'Bay 2'],
              business_hours_jsonb: businessHours,
            },
          }),
          schedulerApi.updateBusinessHours(businessHours).catch(() => undefined),
        ]);
      } else if (currentStep === 'parts_and_repair_data') {
        await settingsApi.updateSettings({
          shop: {
            repair_data_url_template: repairDataTemplate.trim() || null,
          },
        });
      }

      const updated = await onboardingApi.updateState({
        mark_completed: [currentStep],
        current_step: nextStep,
      });
      setState(updated);
      userNavigatedRef.current = true;
      setCurrentStep(nextStep);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to save step settings.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSkipStep() {
    if (!canModify) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const nextStep = STEP_IDS[Math.min(STEP_IDS.length - 1, currentIdx + 1)]!;
      const updated = await onboardingApi.updateState({
        mark_skipped: [currentStep],
        current_step: nextStep,
      });
      setState(updated);
      userNavigatedRef.current = true;
      setCurrentStep(nextStep);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to skip onboarding step.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyStarterPacks() {
    if (!canModify) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await onboardingApi.applyStarterPacks({
        apply_parts_matrix: true,
        overwrite_parts_matrix: false,
        apply_canned_jobs: true,
        overwrite_canned_jobs: false,
      });
      setStarterPackResult(res);
      setState(res.state);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to apply industry starter packs.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !canModify) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await settingsApi.uploadLogo(file);
      setShopLogoUrl(res.logo_url);
      setStatusMsg('Uploaded shop logo.');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('om:shop-logo-updated'));
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Logo upload failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveStripeKey() {
    if (!stripeSecretKey.trim()) {
      setErrorMsg('Enter a Stripe Secret Key first.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await integrationsApi.save('stripe', {
        account_label: 'Stripe Checkout & Terminal',
        config: { secret_key: stripeSecretKey.trim() },
      });
      setStripeSecretKey('');
      setStatusMsg('Encrypted Stripe API key saved.');
      await loadWizardData(true);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to save Stripe key.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveTwilioKeys() {
    if (!twilioSid.trim() || !twilioToken.trim()) {
      setErrorMsg('Enter Twilio Account SID and Auth Token.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await integrationsApi.save('twilio', {
        account_label: 'Twilio Programmable SMS',
        config: {
          account_sid: twilioSid.trim(),
          auth_token: twilioToken.trim(),
          from_number: twilioFrom.trim() || '+14155550100',
        },
      });
      setTwilioToken('');
      setStatusMsg('Encrypted Twilio SMS credentials saved.');
      await loadWizardData(true);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to save Twilio keys.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePartnerKey() {
    if (!partnerApiKey.trim()) {
      setErrorMsg('Enter the partner API key or password first.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await integrationsApi.save(partnerProvider, {
        account_label: `Partner ${partnerProvider}`,
        config: {
          api_key: partnerApiKey.trim(),
          ...(partnerAccountId.trim()
            ? { account_id: partnerAccountId.trim(), partner_id: partnerAccountId.trim() }
            : {}),
        },
      });
      setPartnerApiKey('');
      setStatusMsg(`Saved encrypted BYO credentials for ${partnerProvider}.`);
      await loadWizardData(true);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to save partner credentials.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvDryRun() {
    if (!csvText.trim()) {
      setErrorMsg('Paste CSV rows or click Load Sample CSV first.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setCommitResult(null);
    try {
      const res = await importApi.dryRun({
        source_system: importSource,
        csv_text: csvText,
      });
      setDryRunResult(res);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'CSV dry-run failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvCommit() {
    if (!csvText.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await importApi.commit({
        dry_run_id: dryRunResult?.dry_run_id,
        source_system: importSource,
        csv_text: csvText,
      });
      setCommitResult(res);
      await loadWizardData(true);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'CSV commit import failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteWizard(destination: '/counter' | '/counter/intake' = '/counter') {
    if (!canModify) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await onboardingApi.complete();
      router.push(destination);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to finalize onboarding.',
      );
      setBusy(false);
    }
  }

  const activeStepSummary = useMemo(
    () =>
      state?.steps.find((s) => s.step_id === currentStep) ?? {
        step_id: currentStep,
        title: 'Shop Setup Step',
        description: '',
        estimated_seconds: 60,
        required: true,
        status: 'IN_PROGRESS' as OnboardingStepStatus,
        auto_detected: false,
        auto_signals: [],
        manually_completed: false,
        skipped: false,
      },
    [state, currentStep],
  );

  const qboIntegrationSummary = integrations.find(
    (i) => i.provider === 'quickbooks',
  );
  const publicBookingUrl =
    networkInfo?.primary_urls.booking_url ??
    (typeof window !== 'undefined' ? `${window.location.origin}/drivers` : '/drivers');
  const bayTabletUrl =
    networkInfo?.primary_urls.bay_url ??
    (typeof window !== 'undefined' ? `${window.location.origin}/bay` : '/bay');

  return (
    <div
      data-testid="z61-onboarding-wizard"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      {/* Top Wizard Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <ListChecks
              className="h-5 w-5 text-[var(--accent-primary)] shrink-0"
              aria-hidden="true"
            />
            <span>Shop Onboarding &amp; Quick-Setup Wizard</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Guided 7-step setup for zero-tax margins, starter canned jobs, bays, QuickBooks OAuth, and customer launch.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="accent" size="md" mono className="tabular-nums">
            {state
              ? `${state.progress_done} / ${state.progress_total} Ready (${state.progress_pct}%)`
              : 'Loading...'}
          </Badge>
          <Link
            href="/counter"
            className="min-h-[36px] px-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Dispatch</span>
          </Link>
        </div>
      </div>

      {!canModify && (
        <div
          data-testid="onboarding-rbac-readonly"
          role="status"
          className="rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3 text-xs flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-start gap-2 min-w-0">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Read-only preview: Only a Shop <strong>Owner</strong> or{' '}
              <strong>Manager</strong> can modify shop-wide onboarding configuration or install starter packs.
            </span>
          </div>
          {isTechRole && (
            <Link
              href="/bay/onboarding"
              data-testid="onboarding-go-bay-onboarding"
              className="min-h-[36px] px-3 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] font-bold inline-flex items-center gap-1.5 hover:opacity-95 shrink-0"
            >
              <span>Open Technician Bay Setup Wizard</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>
      )}

      {/* Tablet / Narrow Mobile Step Drawer Toggle (<1024px) */}
      <div className="lg:hidden sticky top-0 z-20 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-bold text-[var(--text-primary)] tabular-nums truncate">
              Step {currentIdx + 1} of {STEP_IDS.length} ·{' '}
              {state?.progress_pct ?? 0}%
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate">
              {activeStepSummary.title}
            </div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="md"
            aria-expanded={mobileStepsOpen}
            onClick={() => setMobileStepsOpen((prev) => !prev)}
            data-testid="onboarding-mobile-steps-toggle"
            className="min-h-[48px] shrink-0"
          >
            All Steps
          </Button>
        </div>

        {mobileStepsOpen && (
          <nav aria-label="Onboarding steps mobile">
            <ol className="flex flex-col gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
              {(state?.steps ?? []).map((step, idx) => {
                const isCurrent = step.step_id === currentStep;
                const badgeInfo = stepStatusDisplay(
                  isCurrent && step.status === 'PENDING'
                    ? 'IN_PROGRESS'
                    : step.status,
                );
                return (
                  <li key={step.step_id}>
                    <button
                      type="button"
                      aria-current={isCurrent ? 'step' : undefined}
                      onClick={() => goToStep(step.step_id)}
                      className={[
                        'w-full min-h-[44px] px-3 py-2 rounded-md border text-left flex items-center justify-between gap-2 cursor-pointer',
                        isCurrent
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]',
                      ].join(' ')}
                    >
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        {idx + 1}. {step.title}
                      </span>
                      <Badge variant={badgeInfo.variant} size="sm" mono>
                        {badgeInfo.label}
                      </Badge>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        )}
      </div>

      {/* Main Master-Detail Split Layout */}
      <div className="flex flex-col lg:flex-row gap-4 items-start min-w-0">
        {/* Desktop Left Step Rail (>=1024px) */}
        <aside className="hidden lg:block w-[280px] shrink-0 sticky top-4">
          <Card density="compact" padding="sm">
            <nav aria-label="Onboarding steps">
              <ol className="flex flex-col gap-1.5">
                {(state?.steps ??
                  STEP_IDS.map((id) => ({
                    step_id: id,
                    title: id.replace(/_/g, ' '),
                    description: '',
                    estimated_seconds: 60,
                    required: false,
                    status: 'PENDING' as OnboardingStepStatus,
                    auto_detected: false,
                    auto_signals: [],
                    manually_completed: false,
                    skipped: false,
                  }))
                ).map((step, idx) => {
                  const isCurrent = step.step_id === currentStep;
                  const displayStatus: OnboardingStepStatus =
                    step.status === 'COMPLETED'
                      ? 'COMPLETED'
                      : step.status === 'SKIPPED'
                        ? 'SKIPPED'
                        : isCurrent
                          ? 'IN_PROGRESS'
                          : step.status;
                  const pill = stepStatusDisplay(displayStatus);

                  return (
                    <li key={step.step_id}>
                      <button
                        type="button"
                        aria-current={isCurrent ? 'step' : undefined}
                        data-testid={`onboarding-step-nav-${step.step_id}`}
                        onClick={() => goToStep(step.step_id)}
                        className={[
                          'w-full rounded-lg border px-2.5 py-2 text-left flex items-start justify-between gap-2 cursor-pointer transition-colors',
                          isCurrent
                            ? 'border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)]',
                        ].join(' ')}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          {displayStatus === 'COMPLETED' ? (
                            <CheckCircle2
                              className="h-4 w-4 text-[var(--pass-fg)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : displayStatus === 'SKIPPED' ? (
                            <MinusCircle
                              className="h-4 w-4 text-[var(--text-muted)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          ) : (
                            <Circle
                              className="h-4 w-4 text-[var(--accent-primary)] shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[var(--text-primary)] leading-snug">
                              {idx + 1}. {step.title}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              ~{Math.max(1, Math.round(step.estimated_seconds / 60))} min
                            </div>
                          </div>
                        </div>

                        <Badge variant={pill.variant} size="sm" mono className="shrink-0">
                          {pill.label}
                        </Badge>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>
          </Card>
        </aside>

        {/* Right Active Step Workspace */}
        <div className="flex-1 min-w-0 w-full flex flex-col gap-3">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-md border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3 py-2 text-xs font-semibold"
            >
              {errorMsg}
            </div>
          )}

          {statusMsg && (
            <div
              role="status"
              className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold"
            >
              {statusMsg}
            </div>
          )}

          <Card density="compact" padding="md" className="flex flex-col gap-4 min-w-0">
            <div className="border-b border-[var(--border-subtle)] pb-2.5 flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                  Step {currentIdx + 1} of {STEP_IDS.length}
                </div>
                <h2
                  ref={headingRef}
                  tabIndex={-1}
                  data-testid="onboarding-step-heading"
                  className="text-base sm:text-lg font-bold text-[var(--text-primary)] outline-none"
                >
                  {activeStepSummary.title}
                </h2>
                {activeStepSummary.description && (
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {activeStepSummary.description}
                  </p>
                )}
              </div>
              {activeStepSummary.auto_signals.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {activeStepSummary.auto_signals.map((sig, i) => (
                    <Badge key={i} variant="pass" size="sm">
                      {sig}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {loading && !state ? (
              <div className="h-44 rounded bg-[var(--bg-surface-alt)] animate-pulse" />
            ) : (
              <>
                {/* STEP 1: SHOP IDENTITY & COMPLIANCE */}
                {currentStep === 'shop_profile' && (
                  <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        label="Shop Legal / DBA Name *"
                        value={shopName}
                        onChange={(e) => setShopName(e.target.value)}
                        data-testid="onboarding-shop-name"
                      />
                      <Input
                        label="Main Shop Phone"
                        value={shopPhone}
                        onChange={(e) => setShopPhone(e.target.value)}
                        placeholder="(415) 555-0100"
                        data-testid="onboarding-shop-phone"
                      />
                      <Input
                        label="Street Address, City & ZIP"
                        value={shopAddress}
                        onChange={(e) => setShopAddress(e.target.value)}
                        placeholder="742 Redwood Blvd, Novato, CA 94947"
                        data-testid="onboarding-shop-address"
                      />
                      <Input
                        label="State Code"
                        maxLength={2}
                        mono
                        value={stateCode}
                        onChange={(e) => setStateCode(e.target.value.toUpperCase())}
                        data-testid="onboarding-state-code"
                      />
                      <Select
                        label="Statutory Compliance Profile"
                        value={complianceProfile}
                        onChange={(e) =>
                          setComplianceProfile(e.target.value as ComplianceProfile)
                        }
                        data-testid="onboarding-compliance-profile"
                        options={[
                          { value: 'CA_BAR', label: 'California BAR (16 CCR § 3353)' },
                          { value: 'FL_559', label: 'Florida Motor Vehicle Repair Act (§ 559)' },
                          { value: 'NY_DMV', label: 'New York DMV Repair Shop' },
                          { value: 'TX_STANDARD', label: 'Texas Standard Estimate/Invoice' },
                          { value: 'STANDARD', label: 'US General Standard' },
                        ]}
                      />
                      <Input
                        label="Shop Timezone"
                        mono
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        data-testid="onboarding-timezone"
                      />
                    </div>

                    {/* Optional Logo Upload */}
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="h-12 w-12 rounded-md border border-[var(--border-strong)] bg-white flex items-center justify-center overflow-hidden shrink-0">
                          {resolveApiAssetUrl(shopLogoUrl) ? (
                            <img
                              src={resolveApiAssetUrl(shopLogoUrl)!}
                              alt="Shop logo preview"
                              className="h-full w-full object-contain p-1"
                            />
                          ) : (
                            <Wrench className="h-5 w-5 text-slate-400" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[var(--text-primary)]">
                            Optional Shop Logo
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)]">
                            Shown on printed ROs, customer portal, and sidebar.
                          </div>
                        </div>
                      </div>
                      <label className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--bg-surface-alt)]">
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Upload Logo</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          disabled={!canModify || busy}
                          onChange={(e) => void handleLogoUpload(e)}
                          className="sr-only"
                        />
                      </label>
                    </div>

                    {/* Collapsible Compliance & RO/Invoice Number Offsets */}
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      <button
                        type="button"
                        onClick={() => setComplianceExpanded((p) => !p)}
                        className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between text-xs font-bold text-[var(--text-primary)] cursor-pointer"
                      >
                        <span>Statutory License IDs &amp; RO/Invoice Starting Numbers</span>
                        {complianceExpanded ? (
                          <ChevronDown className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                      {complianceExpanded && (
                        <div className="p-3 pt-1 border-t border-[var(--border-subtle)] grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <Input
                            label="State License / BAR ARD #"
                            mono
                            value={stateRegNumber}
                            onChange={(e) => setStateRegNumber(e.target.value)}
                          />
                          <Input
                            label="EPA Hazardous Waste ID"
                            mono
                            value={epaNumber}
                            onChange={(e) => setEpaNumber(e.target.value)}
                          />
                          <Input
                            label="Starting RO Number Offset"
                            type="number"
                            mono
                            value={roOffset}
                            onChange={(e) => setRoOffset(e.target.value)}
                          />
                          <Input
                            label="Starting Invoice Number Offset"
                            type="number"
                            mono
                            value={invOffset}
                            onChange={(e) => setInvOffset(e.target.value)}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* STEP 2: RATES, MARKUP & STARTER CANNED JOBS */}
                {currentStep === 'rates_and_jobs' && (
                  <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                      <Input
                        label="Posted Hourly Labor Rate ($)"
                        type="number"
                        step="0.01"
                        className="tabular-nums"
                        value={laborRateDollars}
                        onChange={(e) => setLaborRateDollars(e.target.value)}
                        data-testid="onboarding-labor-rate"
                      />
                      <Input
                        label="Local Sales Tax Rate (%)"
                        type="number"
                        step="0.001"
                        className="tabular-nums"
                        value={taxRatePct}
                        onChange={(e) => setTaxRatePct(e.target.value)}
                        data-testid="onboarding-tax-rate"
                      />
                    </div>

                    <label className="min-h-[44px] flex items-center gap-2.5 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={partsTaxableLaborExempt}
                        onChange={(e) => setPartsTaxableLaborExempt(e.target.checked)}
                        className="h-5 w-5 accent-[var(--accent-primary)] shrink-0"
                      />
                      <span>Parts taxable, Labor non-taxable (standard state rule)</span>
                    </label>

                    {/* Starter Pack Card */}
                    <div
                      data-testid="z61-starter-pack-card"
                      className="rounded-xl border-2 border-[var(--accent-primary)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                            <Sparkles
                              className="h-4 w-4 text-[var(--accent-primary)]"
                              aria-hidden="true"
                            />
                            <span>1-Click Industry Parts Matrix &amp; 6 Essential Canned Jobs</span>
                          </div>
                          <p className="text-xs text-[var(--text-secondary)]">
                            Installs a 5-tier COMPOUND_GRADUATED parts curve (40.00% GP floor) and 6 starter canned jobs scaled by your hourly labor rate.
                          </p>
                        </div>

                        <Button
                          type="button"
                          variant="primary"
                          size="md"
                          loading={busy}
                          disabled={!canModify}
                          onClick={() => void handleApplyStarterPacks()}
                          data-testid="onboarding-apply-starter-packs-btn"
                        >
                          Install Industry Parts Matrix &amp; 6 Canned Jobs
                        </Button>
                      </div>

                      {starterPackResult && (
                        <div
                          role="status"
                          data-testid="onboarding-starter-packs-status"
                          className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold tabular-nums"
                        >
                          Parts Matrix:{' '}
                          {starterPackResult.parts_matrix_applied
                            ? 'Installed 5-tier COMPOUND_GRADUATED'
                            : 'Already configured'}{' '}
                          · Canned Jobs: {starterPackResult.canned_jobs_created} created,{' '}
                          {starterPackResult.canned_jobs_skipped} skipped.
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                          <div className="text-xs font-bold text-[var(--text-primary)] mb-1.5">
                            5-Tier Graduated Parts Curve (40.00% GP Floor)
                          </div>
                          <div className="flex flex-col gap-1 text-[11px] tabular-nums">
                            {STARTER_PARTS_TIERS.map((tier) => (
                              <div
                                key={tier.range}
                                className="flex items-center justify-between border-b border-[var(--border-subtle)] last:border-b-0 py-1"
                              >
                                <span className="text-[var(--text-secondary)]">
                                  {tier.range}
                                </span>
                                <span className="font-bold mono-code">
                                  {tier.multiplier} ({formatCents(tier.exampleCostCents)} →{' '}
                                  {formatCents(tier.exampleSellCents)})
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
                          <div className="text-xs font-bold text-[var(--text-primary)] mb-1.5">
                            6 Essential Canned Jobs
                          </div>
                          <div className="flex flex-col gap-1.5">
                            {STARTER_CANNED_JOBS.map((cj) => (
                              <div
                                key={cj.code}
                                className="flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="min-w-0 flex items-center gap-1.5">
                                  <Badge variant="outline" size="sm" mono>
                                    {cj.code}
                                  </Badge>
                                  <span className="truncate text-[var(--text-primary)]">
                                    {cj.title}
                                  </span>
                                </div>
                                <span className="tabular-nums font-bold shrink-0 text-[var(--text-secondary)]">
                                  {cj.hours}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 3: HOURS, BAYS & TEAM */}
                {currentStep === 'team_and_schedule' && (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--text-primary)]">
                        Operating Hours Quick Presets
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() =>
                            setBusinessHours({
                              mon: '08:00-17:00',
                              tue: '08:00-17:00',
                              wed: '08:00-17:00',
                              thu: '08:00-17:00',
                              fri: '08:00-17:00',
                              sat: null,
                              sun: null,
                            })
                          }
                        >
                          Mon–Fri 8:00–17:00
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="compact"
                          onClick={() =>
                            setBusinessHours({
                              mon: '08:00-17:00',
                              tue: '08:00-17:00',
                              wed: '08:00-17:00',
                              thu: '08:00-17:00',
                              fri: '08:00-17:00',
                              sat: '08:30-14:00',
                              sun: null,
                            })
                          }
                        >
                          Mon–Sat + Sat Half-Day
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {DAY_KEYS.map(({ key, label }) => (
                        <Input
                          key={key}
                          label={label}
                          mono
                          placeholder="08:00-17:00 or blank"
                          value={businessHours[key] ?? ''}
                          onChange={(e) =>
                            setBusinessHours((prev) => ({
                              ...prev,
                              [key]: e.target.value.trim() || null,
                            }))
                          }
                        />
                      ))}
                    </div>

                    <Input
                      label="Service Bay Labels (comma-separated)"
                      value={bayLabelsCsv}
                      onChange={(e) => setBayLabelsCsv(e.target.value)}
                      placeholder="Bay 1, Bay 2, Bay 3, Bay 4"
                      data-testid="onboarding-bay-labels"
                    />

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold flex items-center gap-1.5">
                            <Users className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Active Shop Team</span>
                          </span>
                          <Badge variant="pass" size="sm">
                            $0 / seat
                          </Badge>
                        </div>
                        <div className="flex flex-col gap-1 text-xs">
                          {team.slice(0, 6).map((m) => (
                            <div
                              key={m.id}
                              className="flex items-center justify-between gap-2"
                            >
                              <span className="truncate">{m.full_name}</span>
                              <Badge variant="neutral" size="sm" mono>
                                {m.role_code}
                              </Badge>
                            </div>
                          ))}
                        </div>
                        <Link
                          href="/counter/scheduler"
                          className="text-xs font-semibold text-[var(--accent-primary)] hover:underline mt-1"
                        >
                          Manage Staff Shifts in Scheduler →
                        </Link>
                      </div>

                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
                        <span className="text-xs font-bold">
                          Parts Vendors ({vendors.length})
                        </span>
                        {vendors.length === 0 ? (
                          <span className="text-xs text-[var(--text-secondary)]">
                            Add parts vendors anytime in Parts &amp; Orders.
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {vendors.slice(0, 6).map((v) => (
                              <Badge key={v.id} variant="outline" size="sm">
                                {v.name}
                              </Badge>
                            ))}
                          </div>
                        )}
                        <Link
                          href="/counter/parts"
                          className="text-xs font-semibold text-[var(--accent-primary)] hover:underline mt-1"
                        >
                          Open Parts Hub →
                        </Link>
                      </div>
                    </div>
                  </div>
                )}

                {/* STEP 4: QUICKBOOKS & PAYMENTS */}
                {currentStep === 'accounting_and_payments' && (
                  <div className="flex flex-col gap-4">
                    {qboBanner && (
                      <div
                        data-testid="onboarding-qbo-banner"
                        role={qboBanner.kind === 'error' ? 'alert' : 'status'}
                        className={[
                          'rounded-md border px-3 py-2 text-xs font-semibold',
                          qboBanner.kind === 'error'
                            ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                            : 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]',
                        ].join(' ')}
                      >
                        {qboBanner.text}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="pass" size="sm">
                        Cash / Check / External Terminal Ready (0% Spread)
                      </Badge>
                    </div>

                    <QboSettingsCard
                      summary={qboIntegrationSummary}
                      returnTo="/counter/onboarding?step=accounting_and_payments"
                      onBeforeOAuthRedirect={async () => {
                        await onboardingApi.updateState({
                          current_step: 'accounting_and_payments',
                        });
                      }}
                      onChanged={() => loadWizardData(true)}
                    />

                    {/* Optional Stripe & Twilio BYO Keys */}
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      <button
                        type="button"
                        onClick={() => setStripeTwilioOpen((p) => !p)}
                        className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between text-xs font-bold text-[var(--text-primary)] cursor-pointer"
                      >
                        <span>Optional Stripe Terminal &amp; Twilio SMS BYO Keys</span>
                        {stripeTwilioOpen ? (
                          <ChevronDown className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                      {stripeTwilioOpen && (
                        <div className="p-3 pt-2 border-t border-[var(--border-subtle)] grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="flex flex-col gap-2">
                            <Input
                              label="Stripe Secret Key"
                              type="password"
                              mono
                              value={stripeSecretKey}
                              onChange={(e) => setStripeSecretKey(e.target.value)}
                              placeholder="Enter Stripe secret key"
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              loading={busy}
                              onClick={() => void handleSaveStripeKey()}
                            >
                              Save Stripe Key
                            </Button>
                          </div>
                          <div className="flex flex-col gap-2">
                            <Input
                              label="Twilio Account SID"
                              mono
                              value={twilioSid}
                              onChange={(e) => setTwilioSid(e.target.value)}
                            />
                            <Input
                              label="Twilio Auth Token"
                              type="password"
                              mono
                              value={twilioToken}
                              onChange={(e) => setTwilioToken(e.target.value)}
                            />
                            <Input
                              label="Twilio From Number"
                              mono
                              value={twilioFrom}
                              onChange={(e) => setTwilioFrom(e.target.value)}
                              placeholder="+14155550100"
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              size="compact"
                              loading={busy}
                              onClick={() => void handleSaveTwilioKeys()}
                            >
                              Save Twilio Credentials
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* STEP 5: PARTS & REPAIR DATA */}
                {currentStep === 'parts_and_repair_data' && (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="pass" size="sm">
                        NHTSA vPIC VIN Decode Active (Free)
                      </Badge>
                      <Badge variant="pass" size="sm">
                        NHTSA Safety Recalls &amp; TSBs Active
                      </Badge>
                      <Badge variant="pass" size="sm">
                        Built-In Repair Info &amp; FSM Library Active
                      </Badge>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Input
                        label="External Repair Data Deep-Link Template"
                        mono
                        value={repairDataTemplate}
                        onChange={(e) => setRepairDataTemplate(e.target.value)}
                        placeholder="https://my.shop-manual.example/lookup?vin={vin}&year={year}&make={make}&model={model}"
                        data-testid="onboarding-repair-data-template"
                      />
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-[var(--text-muted)]">Insert token:</span>
                        {['{vin}', '{year}', '{make}', '{model}'].map((tok) => (
                          <button
                            key={tok}
                            type="button"
                            onClick={() =>
                              setRepairDataTemplate((prev) => `${prev}${tok}`)
                            }
                            className="min-h-[30px] px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-alt)] mono-code text-[11px] cursor-pointer"
                          >
                            {tok}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                      <button
                        type="button"
                        onClick={() => setPartnersDrawerOpen((p) => !p)}
                        className="w-full min-h-[44px] px-3 py-2 flex items-center justify-between text-xs font-bold text-[var(--text-primary)] cursor-pointer"
                      >
                        <span>
                          Optional Wholesale Parts &amp; Commercial Labor Partner Keys
                        </span>
                        {partnersDrawerOpen ? (
                          <ChevronDown className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                      {partnersDrawerOpen && (
                        <div className="p-3 pt-2 border-t border-[var(--border-subtle)] grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                          <Select
                            label="Provider"
                            value={partnerProvider}
                            onChange={(e) =>
                              setPartnerProvider(e.target.value as IntegrationProvider)
                            }
                            options={[
                              { value: 'partstech', label: 'PartsTech' },
                              { value: 'worldpac', label: 'Worldpac speedDIAL' },
                              { value: 'nexpart', label: 'WHI Nexpart' },
                              { value: 'motor_daas', label: 'MOTOR DaaS' },
                              { value: 'autodata', label: 'Autodata' },
                              { value: 'haynespro', label: 'HaynesPro' },
                            ]}
                          />
                          <Input
                            label="Partner API Key"
                            type="password"
                            mono
                            value={partnerApiKey}
                            onChange={(e) => setPartnerApiKey(e.target.value)}
                          />
                          <div className="flex gap-2 items-end">
                            <Input
                              label="Account / Partner ID"
                              mono
                              value={partnerAccountId}
                              onChange={(e) => setPartnerAccountId(e.target.value)}
                            />
                            <Button
                              type="button"
                              variant="secondary"
                              size="md"
                              loading={busy}
                              onClick={() => void handleSavePartnerKey()}
                            >
                              Save
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>

                    <Link
                      href="/counter/repair-info"
                      className="text-xs font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                    >
                      <Database className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Preview Wiring Diagrams &amp; SOPs in Repair Info Engine →</span>
                    </Link>
                  </div>
                )}

                {/* STEP 6: DATA MIGRATION */}
                {currentStep === 'data_migration' && (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-wrap items-end justify-between gap-2.5">
                      <div className="w-full sm:w-64">
                        <Select
                          label="Prior System Format"
                          value={importSource}
                          onChange={(e) =>
                            setImportSource(e.target.value as ImportSourceSystem)
                          }
                          options={[
                            { value: 'AUTO', label: 'Auto-Detect CSV Columns' },
                            { value: 'TEKMETRIC', label: 'Tekmetric CSV' },
                            { value: 'SHOPMONKEY', label: 'Shopmonkey CSV' },
                            { value: 'SHOP_WARE', label: 'Shop-Ware CSV' },
                            { value: 'AUTOLEAP', label: 'AutoLeap CSV' },
                            { value: 'MITCHELL1', label: 'Mitchell1 / Manager SE' },
                            { value: 'RO_WRITER', label: 'R.O. Writer CSV' },
                            { value: 'CSV_JSON', label: 'Generic Shop CSV' },
                          ]}
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          size="md"
                          onClick={() => {
                            setCsvText(SAMPLE_MIGRATION_CSV);
                            setDryRunResult(null);
                            setCommitResult(null);
                          }}
                          data-testid="onboarding-import-sample-btn"
                        >
                          Load Sample CSV
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="md"
                          loading={busy}
                          onClick={() => void handleCsvDryRun()}
                          data-testid="onboarding-import-dryrun-btn"
                        >
                          Run Dry-Run Preview
                        </Button>
                        <Button
                          type="button"
                          variant="primary"
                          size="md"
                          loading={busy}
                          disabled={!csvText.trim() || !canModify}
                          onClick={() => void handleCsvCommit()}
                          data-testid="onboarding-import-commit-btn"
                        >
                          Commit Import
                        </Button>
                      </div>
                    </div>

                    <textarea
                      rows={6}
                      value={csvText}
                      onChange={(e) => setCsvText(e.target.value)}
                      placeholder="Paste customer, vehicle, and closed RO CSV rows here..."
                      data-testid="onboarding-import-csv-input"
                      className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                    />

                    {dryRunResult && (
                      <div
                        data-testid="onboarding-import-preview"
                        className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums"
                      >
                        <div>
                          <div className="text-[var(--text-muted)]">Customers New</div>
                          <div className="text-base font-bold text-[var(--pass-fg)]">
                            {dryRunResult.customers_to_create}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--text-muted)]">Customers Deduped</div>
                          <div className="text-base font-bold">
                            {dryRunResult.customers_matched}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--text-muted)]">Vehicles New</div>
                          <div className="text-base font-bold text-[var(--pass-fg)]">
                            {dryRunResult.vehicles_to_create}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--text-muted)]">Legacy ROs</div>
                          <div className="text-base font-bold">
                            {dryRunResult.ros_to_archive}
                          </div>
                        </div>
                      </div>
                    )}

                    {commitResult && (
                      <div className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-3 py-2 text-xs font-semibold tabular-nums">
                        Imported {commitResult.customers_created} customers,{' '}
                        {commitResult.vehicles_created} vehicles, and{' '}
                        {commitResult.ros_archived} legacy ROs.
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <Button
                        type="button"
                        variant="ghost"
                        size="compact"
                        disabled={!canModify || busy}
                        onClick={() => void handleSkipStep()}
                        data-testid="onboarding-skip-step-btn"
                      >
                        Skip Migration for Now
                      </Button>
                      <Link
                        href="/counter/import"
                        className="font-semibold text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Open Full Migration Workspace →</span>
                      </Link>
                    </div>
                  </div>
                )}

                {/* STEP 7: REVIEW & LAUNCH COUNTER */}
                {currentStep === 'launch_ready' && (
                  <div className="flex flex-col gap-4">
                    <div
                      data-testid="onboarding-review-scorecard"
                      className="grid grid-cols-1 md:grid-cols-2 gap-3"
                    >
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2">
                        <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                          7-Step Readiness Scorecard
                        </div>
                        {(state?.steps ?? []).map((s, idx) => {
                          const pill = stepStatusDisplay(s.status);
                          return (
                            <div
                              key={s.step_id}
                              className="flex items-center justify-between gap-2 text-xs py-1 border-b border-[var(--border-subtle)] last:border-b-0"
                            >
                              <span className="truncate font-semibold">
                                {idx + 1}. {s.title}
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                <Badge variant={pill.variant} size="sm" mono>
                                  {pill.label}
                                </Badge>
                                <button
                                  type="button"
                                  onClick={() => goToStep(s.step_id)}
                                  className="text-[11px] font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                                >
                                  Edit
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs tabular-nums">
                        <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                          Live Shop Configuration Snapshot
                        </div>
                        <div className="flex justify-between">
                          <span>Hourly Labor Rate</span>
                          <strong>
                            {formatCents(state?.signals.labor_rate_cents ?? 0)}/hr
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Parts GP Floor</span>
                          <strong>
                            {((state?.signals.parts_min_gp_floor_bps ?? 0) / 100).toFixed(2)}%
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Active Canned Jobs</span>
                          <strong>{state?.signals.canned_jobs_count ?? 0}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Service Bays</span>
                          <strong>{state?.signals.bay_count ?? 0}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span>QuickBooks Online</span>
                          <strong>
                            {state?.signals.qbo_connected ? 'Connected' : 'Not Connected'}
                          </strong>
                        </div>
                        <div className="flex justify-between">
                          <span>Customers / Vehicles</span>
                          <strong>
                            {state?.signals.customers_count ?? 0} /{' '}
                            {state?.signals.vehicles_count ?? 0}
                          </strong>
                        </div>
                      </div>
                    </div>

                    {/* Launch URLs */}
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs">
                      <div className="font-bold text-[var(--text-primary)]">
                        Shop Terminal &amp; Driver Links
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="mono-code truncate">
                          Bay Tablet: {bayTabletUrl}
                        </span>
                        <div className="flex items-center gap-2">
                          <Link
                            href="/bay"
                            className="font-semibold text-[var(--accent-primary)] hover:underline"
                          >
                            Open Bay Tablet →
                          </Link>
                          <Button
                            type="button"
                            variant="secondary"
                            size="compact"
                            onClick={async () => {
                              const ok = await copyToClipboard(bayTabletUrl);
                              if (ok) {
                                setCopiedLanUrl(true);
                                setTimeout(() => setCopiedLanUrl(false), 2000);
                              }
                            }}
                            leftIcon={
                              copiedLanUrl ? (
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              )
                            }
                          >
                            {copiedLanUrl ? 'Copied!' : 'Copy Bay URL'}
                          </Button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="mono-code truncate">
                          Customer Booking: {publicBookingUrl}
                        </span>
                        <div className="flex flex-wrap items-center gap-3">
                          <Link
                            href="/counter/go-live"
                            data-testid="onboarding-golive-link"
                            className="font-semibold text-[var(--accent-primary)] hover:underline"
                          >
                            Run Go-Live Readiness &amp; Backup Drill →
                          </Link>
                          <Link
                            href="/counter/intake"
                            className="font-semibold text-[var(--accent-primary)] hover:underline"
                          >
                            Or Start First 30-Sec Intake →
                          </Link>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        onClick={() => goToStep('data_migration')}
                        leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                        data-testid="onboarding-back-btn"
                      >
                        Back
                      </Button>

                      <Button
                        type="button"
                        variant="primary"
                        size="md"
                        loading={busy}
                        disabled={!canModify}
                        onClick={() => void handleCompleteWizard('/counter')}
                        leftIcon={<Rocket className="h-4 w-4" aria-hidden="true" />}
                        data-testid="onboarding-complete-btn"
                      >
                        Complete Setup &amp; Launch Counter
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Shared Footer for Steps 1..6 */}
            {currentStep !== 'launch_ready' && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  disabled={currentIdx <= 0 || busy}
                  onClick={() =>
                    goToStep(STEP_IDS[Math.max(0, currentIdx - 1)]!)
                  }
                  leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
                  data-testid="onboarding-back-btn"
                >
                  Back
                </Button>

                <div className="flex flex-wrap items-center gap-2">
                  {currentIdx >= 2 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="md"
                      disabled={!canModify || busy}
                      onClick={() => void handleSkipStep()}
                      data-testid="onboarding-skip-btn"
                    >
                      Skip for now
                    </Button>
                  )}

                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    loading={busy}
                    disabled={!canModify}
                    onClick={() => void handleSaveAndContinue()}
                    rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    data-testid="onboarding-next-btn"
                  >
                    Save &amp; Continue
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
