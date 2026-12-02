'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  CalendarClock,
  Car,
  CheckCircle2,
  Clock,
  MapPin,
  OctagonAlert,
  Phone,
  ShieldCheck,
} from 'lucide-react';
import {
  formatUsPhoneDisplay,
  normalizeUsPhoneToE164,
} from '@/lib/display-labels';
import { Badge, Button, Card, Input } from '@/components/ui';
import { formatShopHoursSummary } from '@/components/portal/PortalHeaderBar';
import {
  ApiError,
  bookingApi,
  resolveApiAssetUrl,
  type PublicBookingRequestResponse,
  type PublicBookingShopResponse,
  type PublicBookingSlot,
} from '@/lib/api-client';

const QUICK_PICK_SERVICES = [
  'Oil Change',
  'Brake Inspection',
  'Check Engine Light',
  'Tire / Alignment',
  'Battery / No-Start',
] as const;

export default function PublicBookingPage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;
  const errorSummaryRef = useRef<HTMLDivElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [shopData, setShopData] = useState<PublicBookingShopResponse | null>(null);
  const [confirmation, setConfirmation] =
    useState<PublicBookingRequestResponse | null>(null);

  const [selectedSlot, setSelectedSlot] = useState<PublicBookingSlot | null>(
    null,
  );
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phoneE164, setPhoneE164] = useState('');
  const [email, setEmail] = useState('');
  const [year, setYear] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [vin, setVin] = useState('');
  const [licensePlate, setLicensePlate] = useState('');
  const [isWaiter, setIsWaiter] = useState(false);
  const [concernSummary, setConcernSummary] = useState('');
  const [notes, setNotes] = useState('');

  const loadShop = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await bookingApi.getPublicShop(slug);
      setShopData(res);
      if (res.slots[0]) {
        setSelectedSlot((prev) => prev ?? res.slots[0] ?? null);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Online booking is unavailable for this shop.',
      );
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadShop();
  }, [loadShop]);

  function toggleQuickService(service: string) {
    setConcernSummary((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return service;
      const parts = trimmed.split(/\s*,\s*/).filter(Boolean);
      const exists = parts.some((p) => p.toLowerCase() === service.toLowerCase());
      if (exists) {
        return parts.filter((p) => p.toLowerCase() !== service.toLowerCase()).join(', ');
      }
      return `${trimmed}, ${service}`;
    });
    setValidationErrors((prev) => {
      const next = { ...prev };
      delete next.concern;
      return next;
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const fieldErrs: Record<string, string> = {};
    if (!slug || !selectedSlot) {
      fieldErrs.slot = 'Choose an available drop-off window.';
    }
    if (!make.trim()) {
      fieldErrs.make = 'Enter your vehicle make (e.g. Honda).';
    }
    if (!model.trim()) {
      fieldErrs.model = 'Enter your vehicle model (e.g. Accord).';
    }
    if (!concernSummary.trim()) {
      fieldErrs.concern = 'Select a service chip or describe what you need.';
    }
    if (!firstName.trim()) {
      fieldErrs.firstName = 'Enter your first name.';
    }
    if (!lastName.trim()) {
      fieldErrs.lastName = 'Enter your last name.';
    }
    const normalizedPhone = normalizeUsPhoneToE164(phoneE164);
    if (!phoneE164.trim() || !normalizedPhone) {
      fieldErrs.phone = 'Enter a valid 10-digit US mobile phone number (e.g. (415) 555-0199).';
    }

    if (Object.keys(fieldErrs).length > 0) {
      setValidationErrors(fieldErrs);
      setErrorMsg(
        `Please check ${Object.keys(fieldErrs).length} required field(s): ${Object.values(fieldErrs).join(' ')}`,
      );
      window.requestAnimationFrame(() => {
        errorSummaryRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        errorSummaryRef.current?.focus();
      });
      return;
    }

    setValidationErrors({});
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : null;
      const res = await bookingApi.submitRequest(slug, {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        phone_e164: normalizedPhone ?? phoneE164.trim(),
        email: email.trim() || null,
        year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : null,
        make: make.trim(),
        model: model.trim(),
        vin: vin.trim().toUpperCase() || null,
        license_plate: licensePlate.trim().toUpperCase() || null,
        scheduled_start: selectedSlot!.start_iso,
        scheduled_end: selectedSlot!.end_iso,
        is_waiter: isWaiter,
        concern_summary: concernSummary.trim(),
        notes: notes.trim() || null,
      });
      setConfirmation(res);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit booking request.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div
        data-testid="z19-public-booking"
        className="py-10 text-center text-sm text-[var(--text-muted)]"
      >
        Loading available service windows...
      </div>
    );
  }

  if (!shopData) {
    return (
      <Card density="portal" padding="lg" data-testid="z19-public-booking">
        <div role="alert" className="text-sm font-semibold text-[var(--urgent-fg)]">
          {errorMsg ?? 'Shop booking page not found.'}
        </div>
      </Card>
    );
  }

  if (confirmation) {
    return (
      <div
        data-testid="z19-public-booking"
        className="flex flex-col gap-4 min-w-0"
      >
        <Card density="portal" padding="lg" className="flex flex-col gap-3">
          <div className="flex items-center gap-2 text-[var(--pass-fg)]">
            <CheckCircle2 className="h-6 w-6 shrink-0" aria-hidden="true" />
            <h1 className="text-lg font-bold text-[var(--text-primary)]">
              Appointment Request Received
            </h1>
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            {confirmation.shop_name} has received your service request and will assign a bay shortly.
          </p>
          <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold uppercase text-[var(--text-muted)]">
                Reference Code
              </div>
              <div
                className="mono-code text-lg font-bold text-[var(--accent-primary)]"
                data-testid="booking-request-ref"
              >
                {confirmation.request_ref}
              </div>
            </div>
            <Badge variant="monitor" size="md">
              {confirmation.status}
            </Badge>
          </div>
          {selectedSlot && (
            <div className="text-[13px] text-[var(--text-secondary)] tabular-nums">
              Requested window: <strong className="text-[var(--text-primary)]">{selectedSlot.day_label} · {selectedSlot.label}</strong>
            </div>
          )}
          <div className="text-[13px] text-[var(--text-muted)]">
            Questions? Call {confirmation.shop_name} at{' '}
            <span className="mono-code text-[var(--text-primary)]">
              {formatUsPhoneDisplay(confirmation.shop_phone)}
            </span>
          </div>
        </Card>
      </div>
    );
  }

  const shopHoursText = formatShopHoursSummary(
    (shopData.shop as typeof shopData.shop & {
      business_hours?: Record<string, unknown> | null;
      business_hours_jsonb?: Record<string, unknown> | null;
    }).business_hours ??
      (shopData.shop as typeof shopData.shop & {
        business_hours_jsonb?: Record<string, unknown> | null;
      }).business_hours_jsonb ??
      null,
  );

  return (
    <div data-testid="z19-public-booking" className="flex flex-col gap-4 min-w-0">
      {/* Shop Identity Banner */}
      <Card density="portal" padding="md" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-3 min-w-0">
            {resolveApiAssetUrl(shopData.shop.logo_url) && (
              <img
                src={resolveApiAssetUrl(shopData.shop.logo_url)!}
                alt={`${shopData.shop.name} logo`}
                data-testid="booking-shop-logo"
                className="h-11 w-11 rounded-lg object-contain bg-white border border-[var(--border-subtle)] shrink-0"
              />
            )}
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)]">
                {shopData.shop.name} — Book Service Online
              </h1>
            <div className="text-[13px] text-[var(--text-secondary)] flex flex-wrap items-center gap-x-3 gap-y-1 mt-1">
              {shopData.shop.phone && (
                <span className="inline-flex items-center gap-1 mono-code">
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  {formatUsPhoneDisplay(shopData.shop.phone)}
                </span>
              )}
              {shopData.shop.address && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  {shopData.shop.address}
                </span>
              )}
            </div>
            </div>
          </div>
          <Badge variant="pass" size="sm">
            No Login Required
          </Badge>
        </div>
        {shopHoursText && (
          <div className="text-[13px] text-[var(--text-secondary)] flex items-start gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
            <Clock className="h-4 w-4 shrink-0 mt-0.5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>{shopHoursText}</span>
          </div>
        )}
        {shopData.shop.warranty_terms_text && (
          <div className="text-[13px] text-[var(--text-muted)] flex items-start gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--pass-fg)]" aria-hidden="true" />
            <span>{shopData.shop.warranty_terms_text}</span>
          </div>
        )}
      </Card>

      {errorMsg && (
        <div
          ref={errorSummaryRef}
          tabIndex={-1}
          role="alert"
          data-testid="booking-error-summary"
          className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-4 py-3 text-sm font-semibold flex items-start gap-2.5 focus:outline-none focus:ring-2 focus:ring-[var(--urgent-solid)]"
        >
          <OctagonAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      <form noValidate onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
        {/* Step 1: Available Slot Windows */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-1.5">
              <CalendarClock className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              <span>1. Select Preferred Drop-Off Window</span>
            </h2>
            <span className="text-[13px] text-[var(--text-muted)] tabular-nums">
              {shopData.slots.length} windows open
            </span>
          </div>

          {shopData.slots.length === 0 ? (
            <div className="text-[13px] text-[var(--text-muted)] py-4 text-center">
              No online windows are currently available. Please call the shop directly.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {shopData.slots.slice(0, 10).map((slot, idx) => {
                const active = selectedSlot?.start_iso === slot.start_iso;
                return (
                  <button
                    key={slot.start_iso}
                    type="button"
                    onClick={() => setSelectedSlot(slot)}
                    data-testid={`booking-slot-${idx}`}
                    aria-pressed={active}
                    className={[
                      'min-h-[48px] rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer flex items-center justify-between gap-2',
                      active
                        ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                    ].join(' ')}
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] sm:text-sm font-bold truncate">
                        {slot.day_label}
                      </div>
                      <div className="text-[13px] text-[var(--text-secondary)] tabular-nums flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{slot.label}</span>
                      </div>
                    </div>
                    <Badge variant={active ? 'accent' : 'outline'} size="sm">
                      <span>Available</span>
                    </Badge>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {/* Step 2: Vehicle & Concern */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] flex items-center gap-1.5">
            <Car className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>2. Vehicle &amp; Requested Service</span>
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <Input
              touchSize
              label="Year"
              type="number"
              mono
              value={year}
              onChange={(e) => setYear(e.target.value)}
              placeholder="2020"
              data-testid="booking-vehicle-year"
            />
            <Input
              touchSize
              label="Make *"
              value={make}
              onChange={(e) => setMake(e.target.value)}
              placeholder="Honda"
              required
              error={validationErrors.make}
              data-testid="booking-vehicle-make"
            />
            <Input
              touchSize
              label="Model *"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="Accord"
              required
              error={validationErrors.model}
              data-testid="booking-vehicle-model"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              touchSize
              label="License Plate (optional)"
              mono
              value={licensePlate}
              onChange={(e) => setLicensePlate(e.target.value.toUpperCase())}
              placeholder="8XYZ123"
            />
            <Input
              touchSize
              label="VIN (optional)"
              mono
              maxLength={17}
              value={vin}
              onChange={(e) => setVin(e.target.value.toUpperCase())}
              placeholder="17-char VIN"
            />
          </div>

          {/* Quick-Pick Service Chips */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-semibold text-[var(--text-secondary)]">
              Common Services (Tap to Select)
            </span>
            <div className="flex flex-wrap gap-2">
              {QUICK_PICK_SERVICES.map((svc) => {
                const selected = concernSummary.toLowerCase().includes(svc.toLowerCase());
                return (
                  <Button
                    key={svc}
                    type="button"
                    size="touch"
                    variant={selected ? 'primary' : 'secondary'}
                    className="min-h-[44px] text-[13px] sm:text-sm"
                    onClick={() => toggleQuickService(svc)}
                    data-testid={`booking-quick-pick-${svc.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                  >
                    {svc}
                  </Button>
                );
              })}
            </div>
          </div>

          <Input
            touchSize
            label="What service or concern can we help with? *"
            value={concernSummary}
            onChange={(e) => setConcernSummary(e.target.value)}
            placeholder="e.g. 60k maintenance, brake inspection, oil change"
            required
            error={validationErrors.concern}
            data-testid="booking-concern"
          />

          <Input
            touchSize
            label="Additional Notes (optional)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Morning drop-off, noise on cold start..."
          />

          <label className="min-h-[44px] inline-flex items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] sm:text-sm font-semibold text-[var(--text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={isWaiter}
              onChange={(e) => setIsWaiter(e.target.checked)}
              className="h-6 w-6 accent-[var(--accent-solid)] shrink-0"
              data-testid="booking-waiter-checkbox"
            />
            <span>I plan to wait in the lobby during service</span>
          </label>
        </Card>

        {/* Step 3: Contact Info */}
        <Card density="portal" padding="md" className="flex flex-col gap-3">
          <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
            3. Your Contact Details
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              touchSize
              label="First Name *"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              placeholder="Jordan"
              required
              error={validationErrors.firstName}
              data-testid="booking-first-name"
            />
            <Input
              touchSize
              label="Last Name *"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              placeholder="Rivera"
              required
              error={validationErrors.lastName}
              data-testid="booking-last-name"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Input
              touchSize
              label="Mobile Phone *"
              type="tel"
              mono
              value={phoneE164}
              onChange={(e) => setPhoneE164(e.target.value)}
              placeholder="(415) 555-0199"
              required
              error={validationErrors.phone}
              data-testid="booking-phone"
            />
            <Input
              touchSize
              label="Email (optional)"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jordan@example.com"
            />
          </div>

          <Button
            type="submit"
            variant="primary"
            size="touch-lg"
            fullWidth
            loading={submitting}
            disabled={!selectedSlot}
            data-testid="submit-booking-request"
          >
            Request Appointment
          </Button>
        </Card>
      </form>
    </div>
  );
}
