'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  BatteryCharging,
  CalendarClock,
  CheckCircle2,
  Cpu,
  Disc,
  Gauge,
  OctagonAlert,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  ThermometerSun,
  Wrench,
} from 'lucide-react';
import type { SymptomCategoryId } from '@openmechanic/contracts';
import {
  DRIVER_SYMPTOM_RULES_LIST,
  SYMPTOM_CATEGORY_IDS,
} from '@/components/drivers/driver-constants';
import {
  Badge,
  Button,
  Card,
  CardTitle,
  Input,
  Select,
} from '@/components/ui';
import {
  ApiError,
  driversApi,
  formatCents,
  type PublicShopDirectoryItemDTO,
  type PublicVinDecodeResponseDTO,
  type PublicVirtualDiagnosisDTO,
} from '@/lib/api-client';

export const DRIVER_DIAGNOSIS_STORAGE_KEY = 'om-driver-virtual-diagnosis';

const CATEGORY_META: Record<
  SymptomCategoryId,
  {
    label: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  }
> = {
  BRAKES: {
    label: 'Brakes & Stopping',
    subtitle: 'Grinding, squealing, shaking, soft pedal',
    icon: Disc,
  },
  CHECK_ENGINE: {
    label: 'Check Engine & Misfire',
    subtitle: 'Warning light, rough idle, hesitation',
    icon: Cpu,
  },
  COOLING_AC: {
    label: 'Overheating, Leaks & A/C',
    subtitle: 'Temp warning, steam, fluid drip, warm A/C',
    icon: ThermometerSun,
  },
  BATTERY_ELECTRICAL: {
    label: 'Battery & No-Start',
    subtitle: 'Clicking, slow crank, battery light',
    icon: BatteryCharging,
  },
  STEERING_SUSPENSION: {
    label: 'Steering, Clunks & Tires',
    subtitle: 'Pulling, bumps, highway vibration',
    icon: Gauge,
  },
  MAINTENANCE_TIRES: {
    label: 'Oil & Routine Service',
    subtitle: 'Synthetic oil, multi-point safety check',
    icon: Wrench,
  },
};

export interface VirtualDiagnosisWidgetProps {
  initialShopSlug?: string | null;
}

export function VirtualDiagnosisWidget({
  initialShopSlug = null,
}: VirtualDiagnosisWidgetProps) {
  const router = useRouter();

  const [shops, setShops] = useState<PublicShopDirectoryItemDTO[]>([]);
  const [selectedShopSlug, setSelectedShopSlug] = useState<string>(
    initialShopSlug ?? '',
  );

  // Step 1: Visual Symptom Picker
  const [selectedCategory, setSelectedCategory] =
    useState<SymptomCategoryId>('BRAKES');
  const [selectedSymptomId, setSelectedSymptomId] = useState<string>(
    DRIVER_SYMPTOM_RULES_LIST[0]?.id ?? 'brakes-grinding',
  );
  const [followupAnswers, setFollowupAnswers] = useState<
    Record<string, boolean>
  >({});

  // Step 2: Vehicle & DTC
  const [vin, setVin] = useState('');
  const [vinDecodeResult, setVinDecodeResult] =
    useState<PublicVinDecodeResponseDTO | null>(null);
  const [vinLoading, setVinLoading] = useState(false);
  const [year, setYear] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [trim, setTrim] = useState('');
  const [dtcCode, setDtcCode] = useState('');

  // Step 3: Result
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [diagnosis, setDiagnosis] =
    useState<PublicVirtualDiagnosisDTO | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const paramShop = new URLSearchParams(window.location.search).get('shop');
      if (paramShop) {
        setSelectedShopSlug(paramShop);
      }
    }
    driversApi
      .listShops({ limit: 50 })
      .then((res) => {
        setShops(res.shops);
        setSelectedShopSlug((prev) => prev || res.shops[0]?.public_slug || '');
      })
      .catch(() => {
        // Public baseline rates work even when directory fetch fails
      });
  }, []);

  const categoryRules = useMemo(
    () =>
      DRIVER_SYMPTOM_RULES_LIST.filter((r) => r.category === selectedCategory),
    [selectedCategory],
  );

  const activeRule = useMemo(
    () =>
      DRIVER_SYMPTOM_RULES_LIST.find((r) => r.id === selectedSymptomId) ??
      categoryRules[0] ??
      DRIVER_SYMPTOM_RULES_LIST[0],
    [selectedSymptomId, categoryRules],
  );

  function handleSelectCategory(catId: SymptomCategoryId) {
    setSelectedCategory(catId);
    const firstRule = DRIVER_SYMPTOM_RULES_LIST.find((r) => r.category === catId);
    if (firstRule) {
      setSelectedSymptomId(firstRule.id);
      setFollowupAnswers({});
    }
  }

  function handleSelectSymptom(ruleId: string) {
    setSelectedSymptomId(ruleId);
    setFollowupAnswers({});
  }

  async function handleDecodeVin() {
    const cleanVin = vin.trim().toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, '');
    setVin(cleanVin);
    if (cleanVin.length !== 17) {
      setErrorMsg('Enter a 17-character VIN before decoding.');
      return;
    }
    setVinLoading(true);
    setErrorMsg(null);
    try {
      const decoded = await driversApi.decodeVin(cleanVin);
      setVinDecodeResult(decoded);
      if (decoded.year) setYear(String(decoded.year));
      if (decoded.make) setMake(decoded.make);
      if (decoded.model) setModel(decoded.model);
      if (decoded.trim) setTrim(decoded.trim);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to decode VIN right now. You can enter Year, Make, and Model manually.',
      );
    } finally {
      setVinLoading(false);
    }
  }

  async function handleRunDiagnosis(e: React.FormEvent) {
    e.preventDefault();
    if (!activeRule) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : null;
      const result = await driversApi.diagnose({
        shop_slug: selectedShopSlug || null,
        symptom_id: activeRule.id,
        followup_answers: followupAnswers,
        dtc_code: dtcCode.trim().toUpperCase() || null,
        vin: vin.trim().toUpperCase() || null,
        year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : null,
        make: make.trim() || null,
        model: model.trim() || null,
        trim: trim.trim() || null,
      });
      setDiagnosis(result);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to generate virtual pre-diagnosis right now.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleBookWithDiagnosis() {
    if (!diagnosis) return;
    const targetSlug =
      selectedShopSlug || diagnosis.shop_slug || shops[0]?.public_slug;
    if (!targetSlug) {
      setErrorMsg('Select a shop below to book your hands-on inspection.');
      return;
    }
    try {
      window.sessionStorage.setItem(
        DRIVER_DIAGNOSIS_STORAGE_KEY,
        JSON.stringify(diagnosis),
      );
    } catch {
      // Ignore storage errors in restricted browsing contexts
    }
    router.push(`/drivers/${encodeURIComponent(targetSlug)}?from_diagnosis=1`);
  }

  return (
    <div
      data-testid="z44-virtual-diagnosis"
      className="flex flex-col gap-5 min-w-0"
    >
      <form
        onSubmit={(e) => void handleRunDiagnosis(e)}
        className="flex flex-col gap-5 min-w-0"
      >
        {/* Step 1: Visual Symptom Picker */}
        <Card density="portal" padding="md" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
                1. What are you noticing?
              </h2>
              <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
                Tap a vehicle area, then pick the closest plain-English
                symptom.
              </p>
            </div>
            <Badge variant="accent" size="sm">
              15 Symptom Guides
            </Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {SYMPTOM_CATEGORY_IDS.map((catId) => {
              const meta = CATEGORY_META[catId];
              const Icon = meta.icon;
              const active = selectedCategory === catId;
              return (
                <button
                  key={catId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectCategory(catId)}
                  data-testid={`symptom-category-${catId}`}
                  className={[
                    'min-h-[68px] rounded-xl border p-3 text-left transition-colors cursor-pointer flex items-center gap-3',
                    active
                      ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)] shadow-sm'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'h-10 w-10 rounded-lg flex items-center justify-center shrink-0',
                      active
                        ? 'bg-[var(--accent-solid)] text-white'
                        : 'bg-[var(--bg-surface)] text-[var(--accent-primary)] border border-[var(--border-subtle)]',
                    ].join(' ')}
                  >
                    <Icon className="h-5 w-5" aria-hidden={true} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-bold leading-snug">
                      {meta.label}
                    </span>
                    <span className="block text-xs text-[var(--text-secondary)] leading-snug">
                      {meta.subtitle}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Matching Symptoms inside Selected Category */}
          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Select Specific Symptom
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {categoryRules.map((rule) => {
                const active = activeRule?.id === rule.id;
                return (
                  <button
                    key={rule.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSelectSymptom(rule.id)}
                    data-testid={`symptom-rule-${rule.id}`}
                    className={[
                      'min-h-[56px] rounded-xl border p-3 text-left transition-colors cursor-pointer flex flex-col gap-1',
                      active
                        ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface)]',
                    ].join(' ')}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-bold text-[var(--text-primary)]">
                        {rule.label}
                      </span>
                      <Badge
                        variant={
                          rule.base_safety_level === 'DO_NOT_DRIVE'
                            ? 'urgent'
                            : rule.base_safety_level === 'SERVICE_SOON'
                              ? 'monitor'
                              : 'pass'
                        }
                        size="sm"
                      >
                        {rule.base_safety_level.replace(/_/g, ' ')}
                      </Badge>
                    </div>
                    <span className="text-xs text-[var(--text-secondary)]">
                      {rule.plain_description}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Safety Follow-up Toggles */}
          {activeRule && activeRule.followups.length > 0 && (
            <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
                Quick Safety Check (Tap any that apply)
              </div>
              <div className="flex flex-wrap gap-2">
                {activeRule.followups.map((f) => {
                  const active = Boolean(followupAnswers[f.key]);
                  return (
                    <button
                      key={f.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setFollowupAnswers((prev) => ({
                          ...prev,
                          [f.key]: !prev[f.key],
                        }))
                      }
                      data-testid={`followup-${f.key}`}
                      className={[
                        'min-h-[48px] px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold text-left cursor-pointer transition-colors',
                        active
                          ? 'border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)]',
                      ].join(' ')}
                    >
                      {active ? 'Yes: ' : 'No: '}
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </Card>

        {/* Step 2: Vehicle & Optional OBD-II / Shop */}
        <Card density="portal" padding="md" className="flex flex-col gap-3.5">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
              2. Vehicle &amp; Shop Pricing Context (Optional)
            </h2>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)]">
              Decode a 17-character VIN for live NHTSA recall checks or enter
              your Year / Make / Model.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
            <div className="flex-1 min-w-0">
              <Input
                touchSize
                mono
                maxLength={17}
                label="17-Character VIN (for NHTSA vehicle & recall lookup)"
                placeholder="1HGCV1F30LA000123"
                value={vin}
                onChange={(e) => setVin(e.target.value.toUpperCase())}
                data-testid="diagnose-vin-input"
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="touch"
              loading={vinLoading}
              onClick={() => void handleDecodeVin()}
              leftIcon={<Search className="h-4 w-4" aria-hidden="true" />}
              data-testid="diagnose-decode-vin-btn"
            >
              Decode VIN
            </Button>
          </div>

          {vinDecodeResult && (
            <div
              data-testid="diagnose-vin-result"
              className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3 flex flex-col gap-1.5 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-[var(--text-primary)]">
                  {[
                    vinDecodeResult.year,
                    vinDecodeResult.make,
                    vinDecodeResult.model,
                    vinDecodeResult.trim,
                  ]
                    .filter(Boolean)
                    .join(' ') || 'VIN Checked'}
                </span>
                <Badge
                  variant={vinDecodeResult.vin_check_digit_valid ? 'pass' : 'monitor'}
                  size="sm"
                  mono
                >
                  {vinDecodeResult.vin_check_digit_valid
                    ? 'VIN Validated'
                    : 'Check Digit Unverified'}
                </Badge>
              </div>
              {vinDecodeResult.engine && (
                <div className="text-[var(--text-secondary)]">
                  Engine: {vinDecodeResult.engine}
                </div>
              )}
              {vinDecodeResult.recalls.length > 0 && (
                <div className="text-[var(--urgent-fg)] font-semibold">
                  {vinDecodeResult.recalls.length} Open NHTSA Safety Recall
                  {vinDecodeResult.recalls.length === 1 ? '' : 's'} detected
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <Input
              touchSize
              mono
              type="number"
              label="Year"
              placeholder="2019"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              data-testid="diagnose-year-input"
            />
            <Input
              touchSize
              label="Make"
              placeholder="Honda"
              value={make}
              onChange={(e) => setMake(e.target.value)}
              data-testid="diagnose-make-input"
            />
            <Input
              touchSize
              label="Model"
              placeholder="Accord"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              data-testid="diagnose-model-input"
            />
            <Input
              touchSize
              mono
              label="OBD-II Code (optional)"
              placeholder="e.g. P0420"
              value={dtcCode}
              onChange={(e) => setDtcCode(e.target.value.toUpperCase())}
              data-testid="diagnose-dtc-input"
            />
          </div>

          {shops.length > 0 && (
            <Select
              touchSize
              label="Price Using Specific Shop Rates (Optional)"
              value={selectedShopSlug}
              onChange={(e) => setSelectedShopSlug(e.target.value)}
              options={[
                { value: '', label: 'Regional Baseline Rates ($165/hr)' },
                ...shops.map((s) => ({
                  value: s.public_slug,
                  label: `${s.name}${s.address ? ` · ${s.address}` : ''}`,
                })),
              ]}
              data-testid="diagnose-shop-select"
            />
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-4 py-3 text-sm font-semibold"
            >
              {errorMsg}
            </div>
          )}

          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="touch-lg"
              loading={submitting}
              leftIcon={<Sparkles className="h-5 w-5" aria-hidden="true" />}
              data-testid="diagnose-submit-btn"
            >
              Get Virtual Pre-Diagnosis &amp; Ballpark
            </Button>
          </div>
        </Card>
      </form>

      {/* Step 3: Safety Triage, BAR Disclaimer & Good/Better/Best Tiers */}
      {diagnosis && (
        <div
          data-testid="diagnosis-result"
          className="flex flex-col gap-4 min-w-0"
        >
          {/* Deterministic Safety Alert Banner */}
          <div
            data-testid="diagnosis-safety-banner"
            style={
              diagnosis.safety_level === 'DO_NOT_DRIVE'
                ? {
                    backgroundColor: 'var(--urgent-bg)',
                    color: 'var(--urgent-fg)',
                    borderColor: 'var(--urgent-solid)',
                  }
                : diagnosis.safety_level === 'SERVICE_SOON'
                  ? {
                      backgroundColor: 'var(--monitor-bg)',
                      color: 'var(--monitor-fg)',
                      borderColor: 'var(--dispatch-waitparts-rail)',
                    }
                  : {
                      backgroundColor: 'var(--pass-bg)',
                      color: 'var(--pass-fg)',
                      borderColor: 'var(--pass-solid)',
                    }
            }
            className="rounded-xl border-2 p-4 flex flex-col gap-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-base sm:text-lg">
                {diagnosis.safety_level === 'DO_NOT_DRIVE' ? (
                  <OctagonAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
                ) : diagnosis.safety_level === 'SERVICE_SOON' ? (
                  <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                )}
                <span>{diagnosis.safety_headline}</span>
              </div>
              <Badge
                variant={
                  diagnosis.safety_level === 'DO_NOT_DRIVE'
                    ? 'urgent'
                    : diagnosis.safety_level === 'SERVICE_SOON'
                      ? 'monitor'
                      : 'pass'
                }
                solid
                size="md"
              >
                {diagnosis.safety_level}
              </Badge>
            </div>
            <p className="text-sm font-medium">{diagnosis.safety_guidance}</p>
            {diagnosis.safety_level === 'DO_NOT_DRIVE' && (
              <p className="text-xs sm:text-sm font-bold">
                Recommendation: Arrange a tow rather than driving. Wait-in-lobby
                appointments are disabled for safety-critical warnings.
              </p>
            )}
          </div>

          {/* CA BAR 16 CCR § 3353 Non-Binding Preliminary Virtual Assessment Disclaimer */}
          <Card
            density="portal"
            padding="md"
            data-testid="diagnosis-bar-disclaimer"
            className="border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex items-start gap-3"
          >
            <ShieldAlert
              className="h-5 w-5 shrink-0 mt-0.5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <div className="flex flex-col gap-1 text-xs sm:text-sm text-[var(--text-secondary)]">
              <div className="font-bold text-[var(--text-primary)]">
                Non-Binding Preliminary Virtual Assessment (CA BAR{' '}
                <span className="mono-code">16 CCR § 3353</span> &amp;{' '}
                <span className="mono-code">B&amp;P § 9884.9</span>)
              </div>
              <p>{diagnosis.legal_disclaimer.text}</p>
            </div>
          </Card>

          {/* NHTSA Recalls & SAE J2012 DTC Details */}
          {diagnosis.nhtsa_recalls.length > 0 && (
            <Card density="portal" padding="md" className="flex flex-col gap-2">
              <CardTitle className="text-sm font-bold text-[var(--urgent-fg)]">
                NHTSA Open Safety Recalls ({diagnosis.nhtsa_recalls.length})
              </CardTitle>
              <div className="flex flex-col gap-2">
                {diagnosis.nhtsa_recalls.map((rec) => (
                  <div
                    key={rec.campaign_number}
                    className="rounded-lg border border-[var(--urgent-solid)] bg-[var(--urgent-bg)] p-3 text-xs text-[var(--urgent-fg)] flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                      <span className="mono-code">
                        Campaign #{rec.campaign_number} · {rec.component}
                      </span>
                      {(rec.park_it || rec.park_outside) && (
                        <Badge variant="urgent" solid size="sm">
                          {rec.park_it ? 'PARK IT / DO NOT DRIVE' : 'PARK OUTSIDE'}
                        </Badge>
                      )}
                    </div>
                    <p>{rec.summary}</p>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {diagnosis.dtc_classification && (
            <Card density="portal" padding="md" className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="accent" mono size="sm">
                  {diagnosis.dtc_classification.code}
                </Badge>
                <Badge variant="outline" size="sm">
                  {diagnosis.dtc_classification.system}
                </Badge>
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  {diagnosis.dtc_classification.subsystem_hint}
                </span>
              </div>
              <p className="text-sm text-[var(--text-primary)]">
                {diagnosis.dtc_classification.consumer_summary}
              </p>
            </Card>
          )}

          {/* Recommended Physical Inspection & Systems */}
          <Card density="portal" padding="md" className="flex flex-col gap-2.5">
            <CardTitle className="text-sm font-bold">
              What a Certified Technician Will Inspect Hands-On
            </CardTitle>
            <p className="text-sm text-[var(--text-secondary)]">
              {diagnosis.recommended_inspection}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {diagnosis.possible_systems.map((sys) => (
                <Badge key={sys} variant="outline" size="sm">
                  {sys}
                </Badge>
              ))}
            </div>
          </Card>

          {/* 3-Tier Good / Better / Best Ballpark Range Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {diagnosis.part_tiers.map((tier) => (
              <Card
                key={tier.option_tier}
                density="portal"
                padding="md"
                data-testid={`diagnosis-tier-${tier.brand_tier}`}
                className={[
                  'flex flex-col justify-between gap-3 min-w-0',
                  tier.option_tier === 'BETTER'
                    ? 'border-2 border-[var(--accent-solid)]'
                    : 'border border-[var(--border-subtle)]',
                ].join(' ')}
              >
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <Badge
                      variant={
                        tier.option_tier === 'BETTER' ? 'accent' : 'outline'
                      }
                      size="sm"
                    >
                      {tier.option_tier}
                    </Badge>
                    <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                      {tier.brand_tier.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    {tier.label}
                  </h3>
                  <div className="text-xs text-[var(--text-secondary)]">
                    {tier.part_condition_label} · {tier.warranty_label}
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5 text-xs tabular-nums">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Parts</span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {formatCents(tier.parts_min_cents)} –{' '}
                      {formatCents(tier.parts_max_cents)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">
                      Labor ({tier.labor_hours_min.toFixed(1)}–
                      {tier.labor_hours_max.toFixed(1)}h)
                    </span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {formatCents(tier.labor_min_cents)} –{' '}
                      {formatCents(tier.labor_max_cents)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">
                      Est. Tax
                    </span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {formatCents(tier.tax_min_cents)} –{' '}
                      {formatCents(tier.tax_max_cents)}
                    </span>
                  </div>
                  <div className="pt-1.5 mt-1 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-sm font-bold text-[var(--text-primary)]">
                    <span>Ballpark Total</span>
                    <span className="text-[var(--accent-primary)]">
                      {formatCents(tier.total_min_cents)} –{' '}
                      {formatCents(tier.total_max_cents)}
                    </span>
                  </div>
                </div>
              </Card>
            ))}
          </div>

          {/* Book Inspection CTA */}
          <Card
            density="portal"
            padding="md"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-2 border-[var(--pass-solid)]"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldCheck
                className="h-5 w-5 shrink-0 mt-0.5 text-[var(--pass-fg)]"
                aria-hidden="true"
              />
              <div className="text-xs sm:text-sm">
                <div className="font-bold text-[var(--text-primary)]">
                  Ready for a hands-on inspection and exact written estimate?
                </div>
                <div className="text-[var(--text-secondary)]">
                  Carry this triage summary directly to a certified technician&apos;s
                  schedule.
                </div>
              </div>
            </div>

            <Button
              type="button"
              variant="pass"
              size="touch-lg"
              onClick={handleBookWithDiagnosis}
              leftIcon={<CalendarClock className="h-5 w-5" aria-hidden="true" />}
              rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
              data-testid="diagnosis-book-cta"
            >
              Book Inspection at Shop
            </Button>
          </Card>
        </div>
      )}
    </div>
  );
}
