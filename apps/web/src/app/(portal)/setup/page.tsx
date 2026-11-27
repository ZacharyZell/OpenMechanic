'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  ShieldCheck,
  UserCheck,
  Wrench,
} from 'lucide-react';
import type { ComplianceProfile } from '@openmechanic/contracts';
import { Badge, Button, Card, Input, Select } from '@/components/ui';
import { ApiError, setupApi } from '@/lib/api-client';

function slugifyShopName(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export default function FirstRunSetupPage() {
  const router = useRouter();

  const [checking, setChecking] = useState(true);
  const [alreadyInitialized, setAlreadyInitialized] = useState(false);
  const [existingShopName, setExistingShopName] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Step 1: Shop Info
  const [shopName, setShopName] = useState('');
  const [publicSlug, setPublicSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [stateCode, setStateCode] = useState('CA');
  const [complianceProfile, setComplianceProfile] =
    useState<ComplianceProfile>('CA_BAR');
  const [timezone, setTimezone] = useState('America/Los_Angeles');
  const [defaultCurrency, setDefaultCurrency] = useState('USD');

  // Step 2: Labor Rate, Sales Tax & Bays
  const [laborRateDollars, setLaborRateDollars] = useState('165.00');
  const [taxRatePct, setTaxRatePct] = useState('8.50');
  const [bayLabelsCsv, setBayLabelsCsv] = useState('Bay 1, Bay 2, Bay 3, Bay 4');

  // Step 3: Owner Account
  const [ownerFullName, setOwnerFullName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  useEffect(() => {
    let cancelled = false;
    setupApi
      .bootstrapStatus()
      .then((res) => {
        if (cancelled) return;
        if (res.initialized) {
          setAlreadyInitialized(true);
          setExistingShopName(res.shopName ?? res.shop_name ?? null);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function handleShopNameChange(val: string) {
    setShopName(val);
    if (!slugTouched) {
      setPublicSlug(slugifyShopName(val));
    }
  }

  function validateStep(targetStep: 1 | 2 | 3): string | null {
    if (targetStep >= 2) {
      if (!shopName.trim()) {
        return 'Enter your repair shop name.';
      }
    }
    if (targetStep >= 3) {
      const rateNum = Number.parseFloat(laborRateDollars);
      if (!Number.isFinite(rateNum) || rateNum < 0) {
        return 'Enter a valid hourly labor rate.';
      }
      const taxNum = Number.parseFloat(taxRatePct);
      if (!Number.isFinite(taxNum) || taxNum < 0 || taxNum > 25) {
        return 'Enter a sales tax percentage between 0% and 25%.';
      }
    }
    return null;
  }

  function handleNextStep() {
    setErrorMsg(null);
    const nextStep = (step + 1) as 2 | 3;
    const err = validateStep(nextStep);
    if (err) {
      setErrorMsg(err);
      return;
    }
    setStep(nextStep);
  }

  async function handleCompleteSetup(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    const stepErr = validateStep(3);
    if (stepErr) {
      setErrorMsg(stepErr);
      return;
    }
    if (!ownerFullName.trim() || !ownerEmail.trim()) {
      setErrorMsg('Enter the shop owner name and email.');
      return;
    }
    if (ownerPassword.length < 8) {
      setErrorMsg('Owner password must be at least 8 characters.');
      return;
    }
    if (ownerPassword !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const laborCents = Math.max(
        0,
        Math.round((Number.parseFloat(laborRateDollars) || 0) * 100),
      );
      const taxBps = Math.max(
        0,
        Math.min(2500, Math.round((Number.parseFloat(taxRatePct) || 0) * 100)),
      );
      const bayLabels = bayLabelsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      await setupApi.bootstrapShop({
        shop_name: shopName.trim(),
        public_slug: (publicSlug.trim() || slugifyShopName(shopName)) || 'main-shop',
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        state_code: stateCode.trim().toUpperCase().slice(0, 2) || 'CA',
        compliance_profile: complianceProfile,
        timezone: timezone.trim() || 'America/Los_Angeles',
        labor_rate_cents: laborCents,
        tax_rate_bps: taxBps,
        default_currency: defaultCurrency.trim().toUpperCase() || 'USD',
        bay_labels: bayLabels.length > 0 ? bayLabels : ['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4'],
        owner_email: ownerEmail.trim(),
        owner_full_name: ownerFullName.trim(),
        owner_password: ownerPassword,
      });

      router.push('/counter');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setAlreadyInitialized(true);
        return;
      }
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to complete initial shop setup.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (checking) {
    return (
      <div
        data-testid="z39-setup-wizard"
        className="py-12 text-center text-sm text-[var(--text-muted)]"
      >
        Checking shop initialization status...
      </div>
    );
  }

  if (alreadyInitialized) {
    return (
      <div data-testid="z39-setup-wizard" className="flex flex-col gap-4">
        <Card
          density="portal"
          padding="lg"
          data-testid="setup-already-initialized"
          className="flex flex-col gap-4"
        >
          <div className="flex items-center gap-2 text-[var(--pass-fg)]">
            <ShieldCheck className="h-6 w-6 shrink-0" aria-hidden="true" />
            <h1 className="text-xl font-bold text-[var(--text-primary)]">
              Shop Already Initialized
            </h1>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            {existingShopName
              ? `${existingShopName} is already set up on this OpenMechanic server.`
              : 'An owner account and shop workspace are already configured on this server.'}{' '}
            Sign in with your owner, advisor, or technician credentials to continue.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href="/">
              <Button variant="primary" size="touch" data-testid="setup-go-signin-btn">
                Go to Sign In
              </Button>
            </Link>
            <Link href="/counter">
              <Button variant="secondary" size="touch">
                Open Service Counter
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div data-testid="z39-setup-wizard" className="flex flex-col gap-4">
      <Card density="portal" padding="md" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="h-9 w-9 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] inline-flex items-center justify-center shrink-0">
              <Wrench className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
                First-Run Shop Setup Wizard
              </h1>
              <p className="text-xs text-[var(--text-secondary)]">
                Set up your repair shop workspace in 60 seconds — zero cloud lock-in.
              </p>
            </div>
          </div>
          <Badge variant="accent" size="sm">
            Step {step} of 3
          </Badge>
        </div>

        {/* 3-Step Indicator */}
        <div className="grid grid-cols-3 gap-2 pt-1">
          {[
            { num: 1 as const, label: '1. Shop Info', Icon: Building2 },
            { num: 2 as const, label: '2. Rates & Tax', Icon: Wrench },
            { num: 3 as const, label: '3. Owner Login', Icon: UserCheck },
          ].map(({ num, label, Icon }) => {
            const done = num < step;
            const active = num === step;
            return (
              <button
                key={num}
                type="button"
                onClick={() => {
                  if (num < step) setStep(num);
                }}
                className={[
                  'rounded-lg border px-2.5 py-2 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer',
                  done
                    ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                    : active
                      ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                ].join(' ')}
              >
                {done ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>
      </Card>

      {errorMsg && (
        <div
          role="alert"
          data-testid="setup-error-banner"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      <form onSubmit={(e) => void handleCompleteSetup(e)}>
        <Card density="portal" padding="md" className="flex flex-col gap-4">
          {step === 1 && (
            <>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Step 1: Shop Name, Contact &amp; Compliance
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Shop Name *"
                  required
                  value={shopName}
                  onChange={(e) => handleShopNameChange(e.target.value)}
                  placeholder="Valley Auto Works"
                  data-testid="setup-shop-name"
                />
                <Input
                  label="Public Online Booking Slug"
                  mono
                  value={publicSlug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setPublicSlug(slugifyShopName(e.target.value));
                  }}
                  placeholder="valley-auto-works"
                  data-testid="setup-public-slug"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Shop Phone"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+15551234567"
                  data-testid="setup-shop-phone"
                />
                <Input
                  label="Street Address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="100 Main St, Suite B"
                  data-testid="setup-shop-address"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                    { value: 'CA_BAR', label: 'California BAR' },
                    { value: 'FL_559', label: 'Florida § 559' },
                    { value: 'TX_GENERIC', label: 'Texas Standard' },
                    { value: 'STANDARD', label: 'General US / Canada' },
                  ]}
                />
                <Select
                  label="Timezone"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  options={[
                    { value: 'America/Los_Angeles', label: 'Pacific (PT)' },
                    { value: 'America/Denver', label: 'Mountain (MT)' },
                    { value: 'America/Chicago', label: 'Central (CT)' },
                    { value: 'America/New_York', label: 'Eastern (ET)' },
                  ]}
                />
              </div>
              <Input
                label="Default Currency (ISO)"
                mono
                maxLength={3}
                value={defaultCurrency}
                onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
              />
            </>
          )}

          {step === 2 && (
            <>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Step 2: Labor Rate, Sales Tax &amp; Service Bays
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Default Hourly Labor Rate ($/hr) *"
                  type="number"
                  step="0.01"
                  min="0"
                  className="tabular-nums"
                  value={laborRateDollars}
                  onChange={(e) => setLaborRateDollars(e.target.value)}
                  data-testid="setup-labor-rate"
                />
                <Input
                  label="Combined Sales Tax Rate (%) *"
                  type="number"
                  step="0.01"
                  min="0"
                  max="25"
                  className="tabular-nums"
                  value={taxRatePct}
                  onChange={(e) => setTaxRatePct(e.target.value)}
                  data-testid="setup-tax-rate"
                />
              </div>
              <Input
                label="Shop Bay Labels (comma-separated)"
                value={bayLabelsCsv}
                onChange={(e) => setBayLabelsCsv(e.target.value)}
                placeholder="Bay 1, Bay 2, Bay 3, Bay 4"
                data-testid="setup-bay-labels"
              />
            </>
          )}

          {step === 3 && (
            <>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Step 3: Create Owner Administrator Account
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Owner Full Name *"
                  required
                  value={ownerFullName}
                  onChange={(e) => setOwnerFullName(e.target.value)}
                  placeholder="Alex Morgan"
                  data-testid="setup-owner-name"
                />
                <Input
                  label="Owner Email *"
                  type="email"
                  required
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="owner@valleyauto.local"
                  data-testid="setup-owner-email"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Password (min 8 characters) *"
                  type="password"
                  required
                  value={ownerPassword}
                  onChange={(e) => setOwnerPassword(e.target.value)}
                  data-testid="setup-owner-password"
                />
                <Input
                  label="Confirm Password *"
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  data-testid="setup-owner-confirm-password"
                />
              </div>
            </>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
            {step > 1 ? (
              <Button
                type="button"
                variant="secondary"
                size="touch"
                onClick={() => setStep((step - 1) as 1 | 2)}
                leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
              >
                Back
              </Button>
            ) : (
              <Link href="/" className="text-xs font-semibold text-[var(--accent-primary)] hover:underline">
                Already have an account? Sign In
              </Link>
            )}

            {step < 3 ? (
              <Button
                type="button"
                variant="primary"
                size="touch"
                onClick={handleNextStep}
                rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                data-testid="setup-next-btn"
              >
                Next Step
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                size="touch"
                loading={submitting}
                data-testid="setup-complete-btn"
              >
                Create Shop &amp; Launch Counter
              </Button>
            )}
          </div>
        </Card>
      </form>
    </div>
  );
}
