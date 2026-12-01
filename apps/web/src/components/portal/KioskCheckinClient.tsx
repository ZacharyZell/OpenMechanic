'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Car,
  CheckCircle2,
  Clock,
  KeyRound,
  MapPin,
  Phone,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Badge, Button, Card, Input } from '@/components/ui';
import { SignaturePad } from '@/components/portal/SignaturePad';
import {
  ApiError,
  kioskPublicApi,
  resolveApiAssetUrl,
  type PublicKioskReceiptDto,
  type PublicKioskShopInfoDto,
  type WalkaroundPhotoItem,
} from '@/lib/api-client';
import {
  MAX_WALKAROUND_PHOTOS,
  extractPublicKioskReceipt,
  extractPublicKioskShop,
  formatIsoShort,
  isSafeWalkaroundPhotoUrl,
} from '@/lib/loaner-format';
import { formatCentsBigInt, parseDollarsToCentsInt } from '@/lib/payroll-format';

const PREAUTH_PRESETS = [
  { label: '$0 (Inspect & Call First)', cents: 0 },
  { label: '$185 Standard Diag', cents: 18500 },
  { label: '$250 Electrical / Check Engine', cents: 25000 },
] as const;

export function KioskCheckinClient({ slug }: { slug: string }) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shop, setShop] = useState<PublicKioskShopInfoDto | null>(null);
  const [receipt, setReceipt] = useState<PublicKioskReceiptDto | null>(null);

  // Form fields
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [smsOptIn, setSmsOptIn] = useState(true);

  const [vehicleYear, setVehicleYear] = useState('');
  const [vehicleMake, setVehicleMake] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');
  const [vehicleColor, setVehicleColor] = useState('');
  const [licensePlate, setLicensePlate] = useState('');
  const [plateState, setPlateState] = useState('');
  const [vin, setVin] = useState('');
  const [odometer, setOdometer] = useState('');

  const [concernSummary, setConcernSummary] = useState('');
  const [walkaroundNotes, setWalkaroundNotes] = useState('');
  const [walkaroundPhotos, setWalkaroundPhotos] = useState<WalkaroundPhotoItem[]>([]);
  const [photoLabelDraft, setPhotoLabelDraft] = useState('');
  const [photoUrlDraft, setPhotoUrlDraft] = useState('');

  const [diagPresetCents, setDiagPresetCents] = useState<number | 'custom'>(18500);
  const [customDiagDollars, setCustomDiagDollars] = useState('185.00');
  const [lockerNumber, setLockerNumber] = useState('');
  const [authAccepted, setAuthAccepted] = useState(false);
  const [signatureSvg, setSignatureSvg] = useState<string | null>(null);
  const [padResetKey, setPadResetKey] = useState(0);

  const loadShop = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await kioskPublicApi.getShop(slug);
      const parsed = extractPublicKioskShop(res);
      if (!parsed) {
        setErrorMsg('After-hours kiosk is unavailable for this shop.');
      } else {
        setShop(parsed);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'After-hours key-drop kiosk is unavailable for this shop.',
      );
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadShop();
  }, [loadShop]);

  const effectiveDiagCents = useMemo(() => {
    if (diagPresetCents !== 'custom') return diagPresetCents;
    return parseDollarsToCentsInt(customDiagDollars, false) ?? 0;
  }, [diagPresetCents, customDiagDollars]);

  const businessHoursLines = useMemo(() => {
    if (!shop?.business_hours_jsonb || typeof shop.business_hours_jsonb !== 'object') {
      return [];
    }
    return Object.entries(shop.business_hours_jsonb)
      .slice(0, 4)
      .map(([day, val]) => `${day}: ${typeof val === 'string' ? val : JSON.stringify(val)}`);
  }, [shop]);

  function handleAddPhoto() {
    if (walkaroundPhotos.length >= MAX_WALKAROUND_PHOTOS) {
      setErrorMsg(`Maximum ${MAX_WALKAROUND_PHOTOS} walkaround photos allowed.`);
      return;
    }
    const label = photoLabelDraft.trim();
    const url = photoUrlDraft.trim();
    if (!label || !url) {
      setErrorMsg('Enter both a photo label and an https:// or /api/ photo URL.');
      return;
    }
    if (!isSafeWalkaroundPhotoUrl(url)) {
      setErrorMsg(
        'Walkaround photo URLs must begin with https://, /api/, or be a PNG/JPEG/WEBP raster upload.',
      );
      return;
    }
    setErrorMsg(null);
    setWalkaroundPhotos((prev) => [...prev, { label, url_or_key: url }]);
    setPhotoLabelDraft('');
    setPhotoUrlDraft('');
  }

  function handleResetForm() {
    setReceipt(null);
    setErrorMsg(null);
    setCustomerName('');
    setCustomerPhone('');
    setCustomerEmail('');
    setSmsOptIn(true);
    setVehicleYear('');
    setVehicleMake('');
    setVehicleModel('');
    setVehicleColor('');
    setLicensePlate('');
    setPlateState('');
    setVin('');
    setOdometer('');
    setConcernSummary('');
    setWalkaroundNotes('');
    setWalkaroundPhotos([]);
    setLockerNumber('');
    setAuthAccepted(false);
    setSignatureSvg(null);
    setPadResetKey((k) => k + 1);
    void loadShop();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!shop) return;

    if (!customerName.trim() || customerPhone.trim().length < 7) {
      setErrorMsg('Enter your full name and a valid phone number.');
      return;
    }
    if (!vehicleMake.trim() || !vehicleModel.trim()) {
      setErrorMsg('Enter your vehicle make and model.');
      return;
    }
    if (concernSummary.trim().length < 2) {
      setErrorMsg('Describe the concern or service requested.');
      return;
    }
    const cleanVin = vin.trim().toUpperCase();
    if (cleanVin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(cleanVin)) {
      setErrorMsg('VIN must be 17 valid characters (excluding I, O, Q) or left blank.');
      return;
    }
    const parsedYear = vehicleYear.trim()
      ? Number.parseInt(vehicleYear.trim(), 10)
      : null;
    if (
      parsedYear !== null &&
      (Number.isNaN(parsedYear) || parsedYear < 1950 || parsedYear > 2100)
    ) {
      setErrorMsg('Enter a valid vehicle year between 1950 and 2100.');
      return;
    }
    const parsedOdo = odometer.trim()
      ? Number.parseInt(odometer.trim().replace(/,/g, ''), 10)
      : null;
    if (parsedOdo !== null && (Number.isNaN(parsedOdo) || parsedOdo < 0)) {
      setErrorMsg('Odometer must be a non-negative whole number.');
      return;
    }
    if (!authAccepted) {
      setErrorMsg('Please confirm the authorization checkbox before submitting.');
      return;
    }
    if (!signatureSvg) {
      setErrorMsg('Please sign inside the signature box before submitting.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await kioskPublicApi.submitDropoff(slug, {
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        customer_email: customerEmail.trim() || null,
        sms_opt_in: smsOptIn,
        vehicle_year: parsedYear,
        vehicle_make: vehicleMake.trim(),
        vehicle_model: vehicleModel.trim(),
        vehicle_color: vehicleColor.trim() || null,
        license_plate: licensePlate.trim().toUpperCase() || null,
        plate_state: plateState.trim().toUpperCase() || null,
        vin: cleanVin || null,
        odometer: parsedOdo,
        concern_summary: concernSummary.trim(),
        walkaround_notes: walkaroundNotes.trim() || null,
        walkaround_photos: walkaroundPhotos,
        signature_svg: signatureSvg,
        authorized_diag_cents: effectiveDiagCents,
        authorization_accepted: true,
        dropoff_locker_number: lockerNumber.trim() || null,
        preferred_pickup_at: null,
      });
      const rec = extractPublicKioskReceipt(res);
      if (!rec) {
        setErrorMsg('Key-drop submitted, but receipt details could not be parsed.');
      } else {
        setReceipt(rec);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit after-hours drop-off.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div
        data-testid="z67-public-kiosk"
        className="py-12 text-center text-sm text-[var(--text-muted)]"
      >
        Loading after-hours key-drop kiosk...
      </div>
    );
  }

  if (!shop) {
    return (
      <Card density="portal" padding="lg" data-testid="z67-public-kiosk">
        <div role="alert" className="text-sm font-semibold text-[var(--urgent-fg)]">
          {errorMsg ?? 'Shop key-drop kiosk not found.'}
        </div>
      </Card>
    );
  }

  if (receipt) {
    return (
      <div
        data-testid="z67-public-kiosk"
        className="flex flex-col gap-4 w-full min-w-0"
      >
        <Card
          density="portal"
          padding="lg"
          data-testid="z67-kiosk-receipt"
          className="flex flex-col gap-4 border-2 border-[var(--pass-solid)]"
        >
          <div className="flex items-start gap-3">
            <span className="h-11 w-11 rounded-full bg-[var(--pass-bg)] text-[var(--pass-fg)] border border-[var(--pass-solid)] flex items-center justify-center shrink-0">
              <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <Badge variant="pass" size="sm">
                Key-Drop Confirmed
              </Badge>
              <h1 className="text-xl font-extrabold text-[var(--text-primary)] mt-1">
                Drop Your Keys in the Night Box
              </h1>
              <p className="text-sm text-[var(--text-secondary)]">
                Write this key-tag code on your envelope before sealing and dropping your keys.
              </p>
            </div>
          </div>

          <div className="rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-4 text-center flex flex-col gap-1">
            <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              Assigned Key-Tag Code
            </span>
            <span
              data-testid="z67-kiosk-receipt-keytag"
              className="mono-code text-3xl sm:text-4xl font-extrabold tracking-widest text-[var(--text-primary)] tabular-nums"
            >
              {receipt.key_tag_code}
            </span>
            {receipt.dropoff_locker_number && (
              <span className="text-sm font-semibold text-[var(--accent-primary)] mt-1">
                Locker / Drop Slot: {receipt.dropoff_locker_number}
              </span>
            )}
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm tabular-nums">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-xs font-semibold text-[var(--text-muted)]">
                Vehicle
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5 break-words">
                {receipt.vehicle_label}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-xs font-semibold text-[var(--text-muted)]">
                Pre-Authorized Diag Limit
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                {formatCentsBigInt(receipt.authorized_diag_cents)}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-xs font-semibold text-[var(--text-muted)]">
                Shop &amp; Phone
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5 break-words">
                {receipt.shop_name}
                {receipt.shop_phone ? ` • ${receipt.shop_phone}` : ''}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-xs font-semibold text-[var(--text-muted)]">
                Checked In At
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                {formatIsoShort(receipt.created_at)}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-xs text-[var(--text-secondary)]">
              Our service advisor will text or call once your keys are logged in the morning.
            </span>
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={handleResetForm}
              data-testid="kiosk-submit-another-btn"
            >
              Submit Another Vehicle
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const logoSrc = resolveApiAssetUrl(shop.logo_url);

  return (
    <div
      data-testid="z67-public-kiosk"
      className="flex flex-col gap-4 w-full min-w-0"
    >
      {/* Shop Kiosk Header */}
      <Card density="portal" padding="md" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            {logoSrc ? (
              <img
                src={logoSrc}
                alt={`${shop.name} logo`}
                className="h-12 w-12 rounded-lg object-contain bg-white border border-[var(--border-subtle)] shrink-0"
              />
            ) : (
              <span className="h-12 w-12 rounded-lg bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] inline-flex items-center justify-center shrink-0">
                <KeyRound className="h-6 w-6" aria-hidden="true" />
              </span>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)]">
                  {shop.name}
                </h1>
                <Badge variant="accent" size="sm">
                  After-Hours Key Drop
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)] mt-1">
                {shop.address && (
                  <span className="inline-flex items-center gap-1 min-w-0">
                    <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="break-words">{shop.address}</span>
                  </span>
                )}
                {shop.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{shop.phone}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div
            data-testid="kiosk-queue-badge"
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3 py-2 text-right tabular-nums shrink-0"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Night-Drop Queue
            </div>
            <div className="text-base font-extrabold text-[var(--text-primary)]">
              {shop.pending_dropoff_count} Waiting
            </div>
          </div>
        </div>

        {businessHoursLines.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)] pt-2 border-t border-[var(--border-subtle)]">
            <Clock className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <span>{businessHoursLines.join(' • ')}</span>
          </div>
        )}
      </Card>

      {errorMsg && (
        <div
          role="alert"
          data-testid="kiosk-error-banner"
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-4 py-3 text-sm font-semibold"
        >
          {errorMsg}
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {/* 1. Customer Contact */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            1. Your Contact Details
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Full Name *"
              touchSize
              required
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Jordan Morales"
              data-testid="kiosk-customer-name"
            />
            <Input
              label="Mobile Phone *"
              touchSize
              required
              type="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="+14155550199"
              data-testid="kiosk-customer-phone"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <Input
              label="Email (Optional)"
              touchSize
              type="email"
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              placeholder="driver@example.com"
              data-testid="kiosk-customer-email"
            />
            <label className="min-h-[48px] flex items-center gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={smsOptIn}
                onChange={(e) => setSmsOptIn(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent-solid)] shrink-0"
                data-testid="kiosk-sms-opt-in"
              />
              <span>Text me digital estimate &amp; pickup updates</span>
            </label>
          </div>
        </Card>

        {/* 2. Vehicle Information */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Car className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              2. Vehicle Information
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Year"
              touchSize
              inputMode="numeric"
              value={vehicleYear}
              onChange={(e) => setVehicleYear(e.target.value)}
              placeholder="2021"
              data-testid="kiosk-vehicle-year"
            />
            <Input
              label="Make *"
              touchSize
              required
              value={vehicleMake}
              onChange={(e) => setVehicleMake(e.target.value)}
              placeholder="Subaru"
              data-testid="kiosk-vehicle-make"
            />
            <Input
              label="Model *"
              touchSize
              required
              value={vehicleModel}
              onChange={(e) => setVehicleModel(e.target.value)}
              placeholder="Outback"
              data-testid="kiosk-vehicle-model"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Color"
              touchSize
              value={vehicleColor}
              onChange={(e) => setVehicleColor(e.target.value)}
              placeholder="Silver"
              data-testid="kiosk-vehicle-color"
            />
            <Input
              label="License Plate"
              touchSize
              value={licensePlate}
              onChange={(e) => setLicensePlate(e.target.value.toUpperCase())}
              placeholder="8SUB901"
              data-testid="kiosk-license-plate"
            />
            <Input
              label="Plate State"
              touchSize
              maxLength={8}
              value={plateState}
              onChange={(e) => setPlateState(e.target.value.toUpperCase())}
              placeholder="CA"
              data-testid="kiosk-plate-state"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="VIN (Optional, 17 chars)"
              touchSize
              mono
              maxLength={17}
              value={vin}
              onChange={(e) => setVin(e.target.value.toUpperCase())}
              placeholder="1HGCM82633A004352"
              data-testid="kiosk-vin"
            />
            <Input
              label="Current Odometer"
              touchSize
              inputMode="numeric"
              value={odometer}
              onChange={(e) => setOdometer(e.target.value)}
              placeholder="54210"
              data-testid="kiosk-odometer"
            />
          </div>
        </Card>

        {/* 3. Service Concern & Walkaround */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            3. Service Concern &amp; Walkaround
          </h2>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="kiosk-concern-input"
              className="text-sm font-semibold text-[var(--text-primary)]"
            >
              What brings your vehicle in? *
            </label>
            <textarea
              id="kiosk-concern-input"
              required
              rows={3}
              value={concernSummary}
              onChange={(e) => setConcernSummary(e.target.value)}
              placeholder="Check engine light on, brake vibration on highway, or 60k service..."
              data-testid="kiosk-concern-summary"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-base text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="kiosk-walkaround-input"
              className="text-sm font-semibold text-[var(--text-primary)]"
            >
              Walkaround Condition Notes (Scratches, Dents, Personal Items)
            </label>
            <textarea
              id="kiosk-walkaround-input"
              rows={2}
              value={walkaroundNotes}
              onChange={(e) => setWalkaroundNotes(e.target.value)}
              placeholder="Minor scuff on passenger rear bumper; wheel lock key is in glovebox."
              data-testid="kiosk-walkaround-notes"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-base text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          {/* Walkaround Photo References (max 6) */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                <Camera className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                Walkaround Photo Links ({walkaroundPhotos.length}/{MAX_WALKAROUND_PHOTOS})
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              <div className="sm:col-span-2">
                <Input
                  placeholder="Label (e.g. Rear Bumper)"
                  value={photoLabelDraft}
                  onChange={(e) => setPhotoLabelDraft(e.target.value)}
                  data-testid="kiosk-photo-label"
                />
              </div>
              <div className="sm:col-span-2">
                <Input
                  placeholder="https://... or /api/..."
                  value={photoUrlDraft}
                  onChange={(e) => setPhotoUrlDraft(e.target.value)}
                  data-testid="kiosk-photo-url"
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={handleAddPhoto}
                disabled={walkaroundPhotos.length >= MAX_WALKAROUND_PHOTOS}
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                data-testid="kiosk-add-photo-btn"
              >
                Add
              </Button>
            </div>
            {walkaroundPhotos.length > 0 && (
              <ul className="flex flex-col gap-1.5 mt-1">
                {walkaroundPhotos.map((p, idx) => (
                  <li
                    key={`${p.label}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {p.label} — {p.url_or_key}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setWalkaroundPhotos((prev) => prev.filter((_, i) => i !== idx))
                      }
                      aria-label={`Remove ${p.label}`}
                      className="text-[var(--urgent-fg)] hover:underline shrink-0 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        {/* 4. Diagnostic Pre-Authorization & Signature */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              4. Pre-Authorization &amp; Drop-Box Signature
            </h2>
          </div>

          <div className="flex flex-wrap gap-2">
            {PREAUTH_PRESETS.map((preset) => {
              const selected = diagPresetCents === preset.cents;
              return (
                <Button
                  key={preset.cents}
                  type="button"
                  size="md"
                  variant={selected ? 'primary' : 'secondary'}
                  onClick={() => setDiagPresetCents(preset.cents)}
                  data-testid={`kiosk-diag-preset-${preset.cents}`}
                >
                  {preset.label}
                </Button>
              );
            })}
            <Button
              type="button"
              size="md"
              variant={diagPresetCents === 'custom' ? 'primary' : 'secondary'}
              onClick={() => setDiagPresetCents('custom')}
              data-testid="kiosk-diag-preset-custom"
            >
              Custom Limit
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {diagPresetCents === 'custom' && (
              <Input
                label="Custom Pre-Authorized Diag ($)"
                touchSize
                inputMode="decimal"
                value={customDiagDollars}
                onChange={(e) => setCustomDiagDollars(e.target.value)}
                data-testid="kiosk-custom-diag-input"
              />
            )}
            <Input
              label="Key Drop Locker / Slot (Optional)"
              touchSize
              value={lockerNumber}
              onChange={(e) => setLockerNumber(e.target.value)}
              placeholder="Locker 3"
              data-testid="kiosk-locker-number"
            />
          </div>

          {shop.warranty_terms_text && (
            <p className="text-xs text-[var(--text-secondary)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
              {shop.warranty_terms_text}
            </p>
          )}

          <label className="min-h-[48px] flex items-start gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 text-sm font-medium text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={authAccepted}
              onChange={(e) => setAuthAccepted(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent-solid)] shrink-0"
              data-testid="kiosk-auth-checkbox"
            />
            <span>
              I authorize <strong>{shop.name}</strong> to perform initial inspection and diagnostics up to{' '}
              <strong className="tabular-nums">{formatCentsBigInt(effectiveDiagCents)}</strong>{' '}
              and acknowledge my drop-off walkaround condition notes.
            </span>
          </label>

          <SignaturePad
            key={padResetKey}
            onChange={setSignatureSvg}
            disabled={submitting}
          />

          <Button
            type="submit"
            variant="primary"
            size="touch-lg"
            fullWidth
            loading={submitting}
            data-testid="kiosk-submit-btn"
          >
            Complete After-Hours Drop-Off &amp; Get Key-Tag Code
          </Button>
        </Card>
      </form>
    </div>
  );
}
