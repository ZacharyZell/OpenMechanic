'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Car,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  KeyRound,
  MapPin,
  Phone,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { PublicKioskPhotoUploadResponse } from '@openmechanic/contracts';
import {
  formatUsPhoneDisplay,
  normalizeUsPhoneToE164,
} from '@/lib/display-labels';
import { Badge, Button, Card, Input } from '@/components/ui';
import { SignaturePad } from '@/components/portal/SignaturePad';
import { formatShopHoursSummary } from '@/components/portal/PortalHeaderBar';
import {
  ApiError,
  apiFetch,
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

async function prepareKioskPhotoUpload(
  file: File,
): Promise<{ blob: Blob; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' }> {
  const allowed = ['image/jpeg', 'image/png', 'image/webp'] as const;
  const directAllowed = allowed.find((t) => t === file.type);
  if (directAllowed && file.size <= 1_800_000) {
    return { blob: file, mimeType: directAllowed };
  }

  // Resize/compress large camera photos client-side cleanly
  if (typeof document !== 'undefined' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height, 1));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, w, h);
        const compressed = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', 0.85),
        );
        bitmap.close?.();
        if (compressed && compressed.size > 0 && compressed.size <= 2_000_000) {
          return { blob: compressed, mimeType: 'image/jpeg' };
        }
      }
      bitmap.close?.();
    } catch {
      // Fall through to raw file
    }
  }

  return {
    blob: file,
    mimeType: directAllowed ?? 'image/jpeg',
  };
}

export function KioskCheckinClient({ slug }: { slug: string }) {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shop, setShop] = useState<PublicKioskShopInfoDto | null>(null);
  const [receipt, setReceipt] = useState<PublicKioskReceiptDto | null>(null);
  const [optionalDetailsOpen, setOptionalDetailsOpen] = useState(false);
  const [showPhotoUrlFallback, setShowPhotoUrlFallback] = useState(false);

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

  const shopHoursText = useMemo(
    () =>
      formatShopHoursSummary(
        (shop?.business_hours_jsonb as Record<string, unknown> | null | undefined) ?? null,
      ),
    [shop],
  );

  async function handleCameraFilesSelected(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (walkaroundPhotos.length >= MAX_WALKAROUND_PHOTOS) {
      setErrorMsg(`Maximum ${MAX_WALKAROUND_PHOTOS} walkaround photos allowed.`);
      return;
    }
    const file = files[0]!;
    setUploadingPhoto(true);
    setErrorMsg(null);
    try {
      const { blob, mimeType } = await prepareKioskPhotoUpload(file);
      const uploaded = await apiFetch<PublicKioskPhotoUploadResponse>(
        `/v1/public/kiosk/${encodeURIComponent(slug)}/photos`,
        {
          method: 'POST',
          body: blob,
          headers: { 'Content-Type': mimeType },
        },
      );
      const label =
        photoLabelDraft.trim() ||
        `Walkaround Photo ${walkaroundPhotos.length + 1}`;
      setWalkaroundPhotos((prev) => [
        ...prev,
        { label, url_or_key: uploaded.url_or_key },
      ]);
      setPhotoLabelDraft('');
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to upload walkaround photo. Try a smaller JPEG/PNG image.',
      );
    } finally {
      setUploadingPhoto(false);
    }
  }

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
      const normalizedPhone =
        normalizeUsPhoneToE164(customerPhone) ?? customerPhone.trim();
      const res = await kioskPublicApi.submitDropoff(slug, {
        customer_name: customerName.trim(),
        customer_phone: normalizedPhone,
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
            <span className="text-[13px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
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
              <dt className="text-[13px] font-semibold text-[var(--text-muted)]">
                Vehicle
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5 break-words">
                {receipt.vehicle_label}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-[13px] font-semibold text-[var(--text-muted)]">
                Diagnostic Approval Limit
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                {formatCentsBigInt(receipt.authorized_diag_cents)}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-[13px] font-semibold text-[var(--text-muted)]">
                Shop &amp; Phone
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5 break-words">
                {receipt.shop_name}
                {receipt.shop_phone ? ` • ${formatUsPhoneDisplay(receipt.shop_phone)}` : ''}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              <dt className="text-[13px] font-semibold text-[var(--text-muted)]">
                Checked In At
              </dt>
              <dd className="font-bold text-[var(--text-primary)] mt-0.5">
                {formatIsoShort(receipt.created_at)}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <span className="text-[13px] text-[var(--text-secondary)]">
              Our service advisor will text or call once your keys are logged in the morning.
            </span>
            <Button
              type="button"
              variant="secondary"
              size="touch"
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
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--text-secondary)] mt-1">
                {shop.address && (
                  <span className="inline-flex items-center gap-1 min-w-0">
                    <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="break-words">{shop.address}</span>
                  </span>
                )}
                {shop.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{formatUsPhoneDisplay(shop.phone)}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div
            data-testid="kiosk-queue-badge"
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3 py-2 text-right tabular-nums shrink-0"
          >
            <div className="text-[13px] font-bold text-[var(--text-primary)]">
              {shop.pending_dropoff_count} Night-Drop Vehicle
              {shop.pending_dropoff_count === 1 ? '' : 's'} Logged
            </div>
          </div>
        </div>

        {shopHoursText && (
          <div className="flex items-start gap-2 text-[13px] text-[var(--text-secondary)] pt-2 border-t border-[var(--border-subtle)]">
            <Clock className="h-4 w-4 text-[var(--accent-primary)] shrink-0 mt-0.5" aria-hidden="true" />
            <span>{shopHoursText}</span>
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
              placeholder="(415) 555-0199"
              data-testid="kiosk-customer-phone"
            />
          </div>
          <label className="min-h-[48px] flex items-center gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm font-medium text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={smsOptIn}
              onChange={(e) => setSmsOptIn(e.target.checked)}
              className="h-6 w-6 accent-[var(--accent-solid)] shrink-0"
              data-testid="kiosk-sms-opt-in"
            />
            <span>Text me digital estimate &amp; pickup updates</span>
          </label>
        </Card>

        {/* 2. Vehicle Information */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Car className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              2. Vehicle Information
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
              label="License Plate"
              touchSize
              value={licensePlate}
              onChange={(e) => setLicensePlate(e.target.value.toUpperCase())}
              placeholder="8SUB901"
              data-testid="kiosk-license-plate"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

          {/* Native Camera Walkaround Photo Upload (max 6) */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-3 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[var(--text-primary)]">
                <Camera className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                Walkaround Photos ({walkaroundPhotos.length}/{MAX_WALKAROUND_PHOTOS})
              </span>
              <button
                type="button"
                onClick={() => setShowPhotoUrlFallback((prev) => !prev)}
                className="min-h-[44px] px-2.5 rounded-lg text-[13px] font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                {showPhotoUrlFallback ? 'Hide URL Entry' : 'Add photo link instead'}
              </button>
            </div>

            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              data-testid="kiosk-camera-file-input"
              className="hidden"
              onChange={(e) => {
                void handleCameraFilesSelected(e.target.files);
                e.currentTarget.value = '';
              }}
            />

            <Button
              type="button"
              variant="secondary"
              size="touch"
              fullWidth
              loading={uploadingPhoto}
              disabled={walkaroundPhotos.length >= MAX_WALKAROUND_PHOTOS}
              onClick={() => cameraInputRef.current?.click()}
              leftIcon={<Camera className="h-5 w-5" aria-hidden="true" />}
              className="!whitespace-normal text-center min-h-[48px]"
              data-testid="kiosk-camera-upload-btn"
            >
              Take / Upload Walkaround Photo
            </Button>

            {showPhotoUrlFallback && (
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-1">
                <div className="sm:col-span-2">
                  <Input
                    touchSize
                    placeholder="Label (e.g. Rear Bumper)"
                    value={photoLabelDraft}
                    onChange={(e) => setPhotoLabelDraft(e.target.value)}
                    data-testid="kiosk-photo-label"
                  />
                </div>
                <div className="sm:col-span-2">
                  <Input
                    touchSize
                    placeholder="https://... or /api/..."
                    value={photoUrlDraft}
                    onChange={(e) => setPhotoUrlDraft(e.target.value)}
                    data-testid="kiosk-photo-url"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="touch"
                  onClick={handleAddPhoto}
                  disabled={walkaroundPhotos.length >= MAX_WALKAROUND_PHOTOS}
                  leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                  data-testid="kiosk-add-photo-btn"
                >
                  Add
                </Button>
              </div>
            )}

            {walkaroundPhotos.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-1">
                {walkaroundPhotos.map((p, idx) => {
                  const thumbSrc = resolveApiAssetUrl(p.url_or_key) ?? p.url_or_key;
                  return (
                    <div
                      key={`${p.label}-${idx}`}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 flex flex-col gap-1.5"
                    >
                      <img
                        src={thumbSrc}
                        alt={p.label}
                        className="w-full h-24 rounded object-cover bg-[var(--bg-surface-alt)]"
                      />
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {p.label}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setWalkaroundPhotos((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={`Remove ${p.label}`}
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-md text-[var(--urgent-fg)] hover:bg-[var(--urgent-bg)] shrink-0 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>

        {/* Optional Vehicle & Locker Details Accordion */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setOptionalDetailsOpen((prev) => !prev)}
            aria-expanded={optionalDetailsOpen}
            data-testid="kiosk-optional-details-toggle"
            className="w-full min-h-[48px] flex items-center justify-between gap-2 text-left font-bold text-sm sm:text-base text-[var(--text-primary)] cursor-pointer"
          >
            <span>Optional Vehicle &amp; Locker Details</span>
            {optionalDetailsOpen ? (
              <ChevronUp className="h-5 w-5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-5 w-5 shrink-0" aria-hidden="true" />
            )}
          </button>

          {optionalDetailsOpen && (
            <div className="flex flex-col gap-3 pt-2 border-t border-[var(--border-subtle)]">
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
                  label="Vehicle Color"
                  touchSize
                  value={vehicleColor}
                  onChange={(e) => setVehicleColor(e.target.value)}
                  placeholder="Silver"
                  data-testid="kiosk-vehicle-color"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Plate State"
                  touchSize
                  maxLength={8}
                  value={plateState}
                  onChange={(e) => setPlateState(e.target.value.toUpperCase())}
                  placeholder="CA"
                  data-testid="kiosk-plate-state"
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Email (Optional)"
                  touchSize
                  type="email"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  placeholder="driver@example.com"
                  data-testid="kiosk-customer-email"
                />
                <Input
                  label="Key Drop Locker / Slot (Optional)"
                  touchSize
                  value={lockerNumber}
                  onChange={(e) => setLockerNumber(e.target.value)}
                  placeholder="Locker 3"
                  data-testid="kiosk-locker-number"
                />
              </div>
            </div>
          )}
        </Card>

        {/* 4. Diagnostic Approval Limit & Signature */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)] shrink-0" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              4. Diagnostic Approval Limit &amp; Signature
            </h2>
          </div>

          <div className="flex flex-wrap gap-2">
            {PREAUTH_PRESETS.map((preset) => {
              const selected = diagPresetCents === preset.cents;
              return (
                <Button
                  key={preset.cents}
                  type="button"
                  size="touch"
                  variant={selected ? 'primary' : 'secondary'}
                  className="min-h-[44px] !whitespace-normal text-left"
                  onClick={() => setDiagPresetCents(preset.cents)}
                  data-testid={`kiosk-diag-preset-${preset.cents}`}
                >
                  {preset.label}
                </Button>
              );
            })}
            <Button
              type="button"
              size="touch"
              variant={diagPresetCents === 'custom' ? 'primary' : 'secondary'}
              className="min-h-[44px]"
              onClick={() => setDiagPresetCents('custom')}
              data-testid="kiosk-diag-preset-custom"
            >
              Custom Limit
            </Button>
          </div>

          {diagPresetCents === 'custom' && (
            <Input
              label="Custom Diagnostic Approval Limit ($)"
              touchSize
              inputMode="decimal"
              value={customDiagDollars}
              onChange={(e) => setCustomDiagDollars(e.target.value)}
              data-testid="kiosk-custom-diag-input"
            />
          )}

          {shop.warranty_terms_text && (
            <p className="text-[13px] text-[var(--text-secondary)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] p-2.5">
              {shop.warranty_terms_text}
            </p>
          )}

          <label className="min-h-[48px] flex items-start gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 text-sm font-medium text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={authAccepted}
              onChange={(e) => setAuthAccepted(e.target.checked)}
              className="mt-0.5 h-6 w-6 accent-[var(--accent-solid)] shrink-0"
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
            className="!whitespace-normal text-center leading-snug min-h-[56px]"
            data-testid="kiosk-submit-btn"
          >
            Complete Drop-Off &amp; Get Key Code
          </Button>
        </Card>
      </form>
    </div>
  );
}
