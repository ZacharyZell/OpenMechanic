'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  MapPin,
  MessageSquare,
  OctagonAlert,
  Phone,
  ShieldCheck,
  Sparkles,
  Star,
  Stethoscope,
  UserCheck,
  Wrench,
} from 'lucide-react';
import type { AseCertificationCode, ShopAmenity } from '@openmechanic/contracts';
import {
  ASE_CERT_LABELS,
  SHOP_AMENITY_LABELS,
} from '@/components/drivers/driver-constants';
import {
  Badge,
  Button,
  Card,
  CardTitle,
  DriverAppShell,
  Input,
  StarRatingBadge,
} from '@/components/ui';
import { DRIVER_DIAGNOSIS_STORAGE_KEY } from '@/components/drivers/VirtualDiagnosisWidget';
import {
  ApiError,
  bookingApi,
  driversApi,
  formatCents,
  resolveApiAssetUrl,
  type PublicBookingRequestResponse,
  type PublicShopDetailDTO,
  type PublicVirtualDiagnosisDTO,
} from '@/lib/api-client';

const DAY_ORDER = [
  ['mon', 'Mon'],
  ['tue', 'Tue'],
  ['wed', 'Wed'],
  ['thu', 'Thu'],
  ['fri', 'Fri'],
  ['sat', 'Sat'],
  ['sun', 'Sun'],
] as const;

export default function DriverShopStorefrontPage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;

  const [detail, setDetail] = useState<PublicShopDetailDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedTechId, setSelectedTechId] = useState<string | null>(null);
  const [selectedSlotStartIso, setSelectedSlotStartIso] = useState<string>('');
  const [attachedDiagnosis, setAttachedDiagnosis] =
    useState<PublicVirtualDiagnosisDTO | null>(null);

  // Booking form state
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
  const [promoCode, setPromoCode] = useState('');
  const [marketingOptIn, setMarketingOptIn] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmation, setConfirmation] =
    useState<PublicBookingRequestResponse | null>(null);

  const loadShopDetail = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await driversApi.getShop(slug);
      setDetail(res);
      const firstOpen = res.slots.find((s) => s.available);
      if (firstOpen) {
        setSelectedSlotStartIso((prev) => prev || firstOpen.start_iso);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'This shop storefront is unavailable.',
      );
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadShopDetail();
  }, [loadShopDetail]);

  // Hydrate optional attached Virtual Diagnosis (?from_diagnosis=1) & ?promo= query param
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const qs = new URLSearchParams(window.location.search);
    const paramPromo = qs.get('promo');
    if (paramPromo && paramPromo.trim()) {
      setPromoCode(paramPromo.trim().toUpperCase());
    }
    const fromDiag = qs.get('from_diagnosis') === '1';
    if (!fromDiag) return;
    try {
      const raw = window.sessionStorage.getItem(DRIVER_DIAGNOSIS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PublicVirtualDiagnosisDTO;
      if (!parsed || typeof parsed !== 'object' || !parsed.symptom_label) {
        return;
      }
      setAttachedDiagnosis(parsed);
      if (parsed.vehicle?.year) {
        setYear((prev) => prev || String(parsed.vehicle.year));
      }
      if (parsed.vehicle?.make) {
        setMake((prev) => prev || parsed.vehicle.make || '');
      }
      if (parsed.vehicle?.model) {
        setModel((prev) => prev || parsed.vehicle.model || '');
      }
      setConcernSummary(
        (prev) =>
          prev ||
          `${parsed.symptom_label} (Virtual Triage: ${parsed.safety_level})`,
      );
      if (parsed.safety_level === 'DO_NOT_DRIVE') {
        setIsWaiter(false);
      }
    } catch {
      // Ignore malformed storage payload
    }
  }, []);

  const filteredSlots = useMemo(() => {
    if (!detail) return [];
    const openSlots = detail.slots.filter((s) => s.available);
    if (!selectedTechId) return openSlots;
    return openSlots.filter((s) =>
      s.available_tech_user_ids.includes(selectedTechId),
    );
  }, [detail, selectedTechId]);

  useEffect(() => {
    if (filteredSlots.length === 0) {
      setSelectedSlotStartIso('');
      return;
    }
    if (!filteredSlots.some((s) => s.start_iso === selectedSlotStartIso)) {
      setSelectedSlotStartIso(filteredSlots[0]!.start_iso);
    }
  }, [filteredSlots, selectedSlotStartIso]);

  const selectedSlot = useMemo(
    () =>
      filteredSlots.find((s) => s.start_iso === selectedSlotStartIso) ?? null,
    [filteredSlots, selectedSlotStartIso],
  );

  const selectedMechanic = useMemo(
    () =>
      detail?.mechanics.find((m) => m.user_id === selectedTechId) ?? null,
    [detail, selectedTechId],
  );

  const isDoNotDrive = attachedDiagnosis?.safety_level === 'DO_NOT_DRIVE';

  async function handleSubmitBooking(e: React.FormEvent) {
    e.preventDefault();
    if (!slug || !selectedSlot) {
      setSubmitError('Select an available service slot first.');
      return;
    }
    if (!firstName.trim() || !lastName.trim() || !phoneE164.trim()) {
      setSubmitError('Enter your first name, last name, and mobile phone.');
      return;
    }
    if (!make.trim() || !model.trim() || !concernSummary.trim()) {
      setSubmitError('Enter your vehicle make, model, and service concern.');
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const parsedYear = year.trim() ? Number.parseInt(year.trim(), 10) : null;
      const res = await bookingApi.submitRequest(slug, {
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        phone_e164: phoneE164.trim(),
        email: email.trim() || null,
        year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : null,
        make: make.trim(),
        model: model.trim(),
        vin: vin.trim().toUpperCase() || null,
        license_plate: licensePlate.trim().toUpperCase() || null,
        scheduled_start: selectedSlot.start_iso,
        scheduled_end: selectedSlot.end_iso,
        is_waiter: isDoNotDrive ? false : isWaiter,
        concern_summary: concernSummary.trim(),
        notes: notes.trim() || null,
        preferred_tech_user_id: selectedTechId,
        virtual_diagnosis_jsonb: attachedDiagnosis,
        promo_code: promoCode.trim().toUpperCase() || null,
        marketing_sms_opt_in: marketingOptIn,
        marketing_email_opt_in: Boolean(email.trim()) && marketingOptIn,
      });
      setConfirmation(res);
    } catch (err) {
      setSubmitError(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit booking request right now.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <DriverAppShell activeTab="shop" activeShopSlug={slug}>
      <div
        data-testid="z45-shop-storefront"
        className="flex flex-col gap-5 min-w-0"
      >
        <div>
          <Link
            href="/drivers"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to All Shops</span>
          </Link>
        </div>

        {loading ? (
          <Card density="portal" padding="lg">
            <p className="text-sm text-center text-[var(--text-muted)] py-8">
              Loading shop storefront, certified technicians, and open bays...
            </p>
          </Card>
        ) : !detail ? (
          <Card density="portal" padding="lg">
            <div
              role="alert"
              className="text-sm font-semibold text-[var(--urgent-fg)]"
            >
              {errorMsg ?? 'Shop storefront not found.'}
            </div>
          </Card>
        ) : (
          <>
            {/* Shop Hero & Storefront Metadata */}
            <Card
              density="portal"
              padding="lg"
              className="flex flex-col gap-4 min-w-0"
            >
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  {resolveApiAssetUrl(detail.shop.logo_url) && (
                    <img
                      src={resolveApiAssetUrl(detail.shop.logo_url)!}
                      alt={`${detail.shop.name} logo`}
                      className="h-14 w-14 rounded-xl object-contain bg-white border border-[var(--border-subtle)] shrink-0"
                    />
                  )}
                  <div className="min-w-0 flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] break-words">
                        {detail.shop.name}
                      </h1>
                      <StarRatingBadge
                        rating={detail.review_breakdown.overall_avg}
                        reviewCount={detail.review_breakdown.total_reviews}
                        labelSuffix="verified visits"
                        size="md"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm text-[var(--text-secondary)]">
                      {detail.shop.address && (
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin
                            className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
                            aria-hidden="true"
                          />
                          <span>{detail.shop.address}</span>
                        </span>
                      )}
                      {detail.shop.phone && (
                        <a
                          href={`tel:${detail.shop.phone}`}
                          className="inline-flex items-center gap-1.5 mono-code font-semibold text-[var(--accent-primary)] hover:underline"
                        >
                          <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>{detail.shop.phone}</span>
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <Link
                  href={`/drivers/diagnose?shop=${encodeURIComponent(detail.shop.public_slug)}`}
                  data-testid="storefront-estimate-cta"
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-4 min-h-[48px] text-xs sm:text-sm font-bold text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] whitespace-nowrap shrink-0"
                >
                  <Stethoscope className="h-4 w-4" aria-hidden="true" />
                  <span>Estimate Cost at Shop</span>
                </Link>
              </div>

              <div className="flex flex-wrap gap-2">
                {detail.shop.state_reg_number && (
                  <Badge variant="pass" size="sm" mono>
                    {detail.shop.state_reg_label ?? 'State Reg #'}{' '}
                    {detail.shop.state_reg_number}
                  </Badge>
                )}
                <Badge variant="outline" size="sm">
                  {detail.shop.bay_count} Service Bay
                  {detail.shop.bay_count === 1 ? '' : 's'}
                </Badge>
                <Badge variant="outline" size="sm" mono>
                  {detail.shop.timezone}
                </Badge>
                {detail.shop.amenities.map((am) => (
                  <Badge key={am} variant="accent" size="sm">
                    {SHOP_AMENITY_LABELS[am as ShopAmenity] ?? am}
                  </Badge>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)] text-xs">
                {detail.shop.warranty_terms_text && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex items-start gap-2 text-[var(--text-secondary)]">
                    <ShieldCheck
                      className="h-4 w-4 shrink-0 mt-0.5 text-[var(--pass-fg)]"
                      aria-hidden="true"
                    />
                    <div>
                      <div className="font-bold text-[var(--text-primary)]">
                        Written Shop Warranty
                      </div>
                      <p className="mt-0.5">{detail.shop.warranty_terms_text}</p>
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5">
                  <div className="font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
                    <span>Business Hours</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-[11px] tabular-nums">
                    {DAY_ORDER.map(([key, label]) => (
                      <div
                        key={key}
                        className="flex items-center justify-between gap-1 text-[var(--text-secondary)]"
                      >
                        <span className="font-semibold text-[var(--text-primary)]">
                          {label}:
                        </span>
                        <span>{detail.shop.business_hours[key] ?? 'Closed'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </Card>

            {/* Certified Mechanics Roster */}
            <Card
              density="portal"
              padding="md"
              data-testid="driver-mechanics-list"
              className="flex flex-col gap-3.5 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] flex items-center gap-2">
                    <Wrench
                      className="h-4 w-4 text-[var(--accent-primary)]"
                      aria-hidden="true"
                    />
                    <span>Choose Your Certified Mechanic (Optional)</span>
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Select a technician to filter booking slots by their
                    live availability, or pick Any Certified Mechanic.
                  </p>
                </div>
                {selectedMechanic && (
                  <Badge variant="accent" size="md">
                    Requested: {selectedMechanic.display_name}
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <button
                  type="button"
                  aria-pressed={selectedTechId === null}
                  onClick={() => setSelectedTechId(null)}
                  data-testid="mechanic-card-any"
                  className={[
                    'min-h-[64px] rounded-xl border p-3.5 text-left cursor-pointer transition-colors flex items-center justify-between gap-3',
                    selectedTechId === null
                      ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface)]',
                  ].join(' ')}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="h-11 w-11 rounded-full bg-[var(--accent-solid)] text-white flex items-center justify-center shrink-0 font-bold text-sm">
                      ANY
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[var(--text-primary)]">
                        Any Certified Mechanic
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        Earliest open bay assignment across the shop team.
                      </div>
                    </div>
                  </div>
                  {selectedTechId === null && (
                    <Badge variant="accent" size="sm">
                      Selected
                    </Badge>
                  )}
                </button>

                {detail.mechanics.map((mech) => {
                  const selected = selectedTechId === mech.user_id;
                  const initials = mech.display_name
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((w) => w[0]?.toUpperCase() ?? '')
                    .join('');
                  return (
                    <button
                      key={mech.user_id}
                      type="button"
                      disabled={!mech.accepting_requests}
                      aria-pressed={selected}
                      onClick={() => setSelectedTechId(mech.user_id)}
                      data-testid={`mechanic-card-${mech.user_id}`}
                      className={[
                        'rounded-xl border p-3.5 text-left transition-colors flex flex-col gap-2.5 min-w-0',
                        !mech.accepting_requests
                          ? 'opacity-60 cursor-not-allowed border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
                          : selected
                            ? 'cursor-pointer border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                            : 'cursor-pointer border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface)]',
                      ].join(' ')}
                    >
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            style={{ backgroundColor: mech.avatar_color }}
                            className="h-11 w-11 rounded-full text-white flex items-center justify-center shrink-0 font-bold text-sm"
                          >
                            {initials || 'MC'}
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[var(--text-primary)] truncate">
                              {mech.display_name}
                            </div>
                            <div className="text-xs text-[var(--text-secondary)] truncate">
                              {mech.title} · {mech.years_experience} yrs exp
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <StarRatingBadge
                            rating={mech.rating_summary.avg_overall}
                            reviewCount={mech.rating_summary.review_count}
                            size="sm"
                          />
                          {selected && (
                            <Badge variant="accent" size="sm">
                              Selected
                            </Badge>
                          )}
                        </div>
                      </div>

                      {mech.bio && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                          {mech.bio}
                        </p>
                      )}

                      {mech.ase_certifications.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {mech.ase_certifications.map((code) => (
                            <span
                              key={code}
                              title={
                                ASE_CERT_LABELS[code as AseCertificationCode] ??
                                code
                              }
                              className="rounded-md border border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] px-2 py-0.5 text-[11px] font-bold mono-code"
                            >
                              ASE {code.replace('MASTER_A1_A8', 'MASTER')}
                            </span>
                          ))}
                        </div>
                      )}

                      {mech.specialties.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {mech.specialties.map((sp) => (
                            <span
                              key={sp}
                              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                            >
                              {sp}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </Card>

            {/* Z49: Current Shop Specials & Upcoming Closures */}
            {detail.upcoming_closures && detail.upcoming_closures.length > 0 && (
              <Card
                density="portal"
                padding="md"
                data-testid="driver-upcoming-closures"
                className="border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] flex flex-col gap-1.5 text-xs"
              >
                <div className="font-bold text-[var(--text-primary)]">
                  Upcoming Holiday &amp; Schedule Notice
                </div>
                <div className="flex flex-wrap gap-2">
                  {detail.upcoming_closures.map((cl) => (
                    <Badge key={cl.exception_date} variant="monitor" size="sm">
                      {cl.exception_date} · {cl.label} (
                      {cl.exception_type === 'CLOSED'
                        ? 'Closed'
                        : `${cl.open_time?.slice(0, 5) ?? ''}–${cl.close_time?.slice(0, 5) ?? ''}`}
                      )
                    </Badge>
                  ))}
                </div>
              </Card>
            )}

            {detail.specials && detail.specials.length > 0 && (
              <Card
                density="portal"
                padding="md"
                data-testid="z49-driver-specials"
                className="flex flex-col gap-3 min-w-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] flex items-center gap-2">
                      <Sparkles
                        className="h-4 w-4 text-[var(--accent-primary)]"
                        aria-hidden="true"
                      />
                      <span>Current Shop Specials</span>
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Tap Apply Offer to attach a trackable special code to your
                      appointment request.
                    </p>
                  </div>
                  <Badge variant="pass" size="sm">
                    {detail.specials.length} Active Offer
                    {detail.specials.length === 1 ? '' : 's'}
                  </Badge>
                </div>

                <div
                  data-testid="driver-shop-specials"
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
                >
                  {detail.specials.map((sp) => {
                    const applied = promoCode.trim().toUpperCase() === sp.code;
                    return (
                      <div
                        key={sp.id}
                        data-testid={`driver-special-card-${sp.code}`}
                        className={[
                          'rounded-xl border p-3.5 flex flex-col justify-between gap-3 bg-[var(--bg-canvas)]',
                          applied
                            ? 'border-2 border-[var(--pass-solid)]'
                            : 'border-[var(--border-subtle)]',
                        ].join(' ')}
                      >
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <Badge variant="accent" mono size="sm">
                              {sp.code}
                            </Badge>
                            <Badge variant="pass" solid size="sm">
                              {sp.discount_badge}
                            </Badge>
                          </div>
                          <div className="text-sm font-bold text-[var(--text-primary)]">
                            {sp.title}
                          </div>
                          {sp.description && (
                            <p className="text-xs text-[var(--text-secondary)]">
                              {sp.description}
                            </p>
                          )}
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {sp.min_ro_subtotal_cents > 0
                              ? `Min spend ${formatCents(sp.min_ro_subtotal_cents)}`
                              : 'No minimum spend'}
                            {sp.expires_at
                              ? ` · Expires ${new Date(sp.expires_at).toLocaleDateString()}`
                              : ''}
                          </div>
                        </div>

                        <Button
                          type="button"
                          variant={applied ? 'pass' : 'secondary'}
                          size="touch"
                          fullWidth
                          onClick={() => {
                            setPromoCode(sp.code);
                            if (typeof document !== 'undefined') {
                              document
                                .getElementById('driver-booking-section')
                                ?.scrollIntoView({ behavior: 'smooth' });
                            }
                          }}
                          data-testid={`driver-special-apply-${sp.code}`}
                        >
                          {applied ? `Applied (${sp.code})` : 'Apply Offer'}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </Card>
            )}

            {/* Live Booking Slots & Intake Request Form */}
            <div id="driver-booking-section">
            {confirmation ? (
              <Card
                density="portal"
                padding="lg"
                data-testid="driver-booking-confirmation"
                className="border-2 border-[var(--pass-solid)] flex flex-col gap-3"
              >
                <div className="flex items-center gap-2 text-[var(--pass-fg)]">
                  <CheckCircle2 className="h-6 w-6 shrink-0" aria-hidden="true" />
                  <h2 className="text-lg font-bold text-[var(--text-primary)]">
                    Appointment Request Confirmed
                  </h2>
                </div>
                <p className="text-sm text-[var(--text-secondary)]">
                  {confirmation.shop_name} has logged your request
                  {selectedMechanic
                    ? ` with preferred technician ${selectedMechanic.display_name}`
                    : ''}
                  . Any attached virtual range remains non-binding until a
                  written shop estimate is inspected and authorized.
                </p>
                <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
                      Reference Code
                    </div>
                    <div
                      data-testid="driver-booking-ref"
                      className="mono-code text-lg font-bold text-[var(--accent-primary)]"
                    >
                      {confirmation.request_ref}
                    </div>
                  </div>
                  <Badge variant="pass" size="md">
                    {confirmation.status}
                  </Badge>
                </div>
              </Card>
            ) : (
              <Card
                density="portal"
                padding="md"
                data-testid="driver-booking-form"
                className="flex flex-col gap-4 min-w-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] flex items-center gap-2">
                      <CalendarClock
                        className="h-4 w-4 text-[var(--accent-primary)]"
                        aria-hidden="true"
                      />
                      <span>Book an Open Service Window</span>
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Live windows computed in {detail.shop.timezone} with
                      advisory-locked bay &amp; technician capacity.
                    </p>
                  </div>
                  <Badge variant="outline" size="sm" mono>
                    {filteredSlots.length} open slot
                    {filteredSlots.length === 1 ? '' : 's'}
                  </Badge>
                </div>

                {attachedDiagnosis && (
                  <div
                    data-testid="attached-diagnosis-banner"
                    className={[
                      'rounded-xl border-2 p-3 flex flex-wrap items-center justify-between gap-2 text-xs',
                      isDoNotDrive
                        ? 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]'
                        : 'border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]',
                    ].join(' ')}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isDoNotDrive ? (
                        <OctagonAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
                      )}
                      <div className="min-w-0">
                        <div className="font-bold">
                          Attached Virtual Triage: {attachedDiagnosis.symptom_label}
                        </div>
                        <div>
                          Safety Level: <strong>{attachedDiagnosis.safety_level}</strong>
                          {isDoNotDrive
                            ? ' — Waiter drop-off disabled; arrange tow or drop-off.'
                            : ''}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachedDiagnosis(null)}
                      className="min-h-[36px] px-2.5 rounded-lg border border-current font-semibold cursor-pointer"
                    >
                      Detach
                    </button>
                  </div>
                )}

                {filteredSlots.length === 0 ? (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 text-xs text-[var(--text-secondary)]">
                    No open slots remain for the selected technician. Switch to{' '}
                    <strong>Any Certified Mechanic</strong> or call the shop.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {filteredSlots.slice(0, 12).map((slot, idx) => {
                      const active = slot.start_iso === selectedSlotStartIso;
                      return (
                        <button
                          key={slot.start_iso}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedSlotStartIso(slot.start_iso)}
                          data-testid={`driver-slot-${idx}`}
                          className={[
                            'min-h-[48px] rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer flex items-center justify-between gap-2',
                            active
                              ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)]',
                          ].join(' ')}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold truncate">
                              {slot.day_label}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                              {slot.label}
                            </div>
                          </div>
                          <Badge variant={active ? 'accent' : 'outline'} size="sm">
                            {slot.available_bays} bay
                            {slot.available_bays === 1 ? '' : 's'}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleSubmitBooking(e)}
                  className="flex flex-col gap-3 pt-2 border-t border-[var(--border-subtle)]"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <Input
                      touchSize
                      required
                      label="First Name *"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      data-testid="driver-booking-first-name"
                    />
                    <Input
                      touchSize
                      required
                      label="Last Name *"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      data-testid="driver-booking-last-name"
                    />
                    <Input
                      touchSize
                      required
                      mono
                      label="Mobile Phone *"
                      placeholder="+15552345678"
                      value={phoneE164}
                      onChange={(e) => setPhoneE164(e.target.value)}
                      data-testid="driver-booking-phone"
                    />
                    <Input
                      touchSize
                      type="email"
                      label="Email (optional)"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      data-testid="driver-booking-email"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                    <Input
                      touchSize
                      mono
                      type="number"
                      label="Year"
                      placeholder="2020"
                      value={year}
                      onChange={(e) => setYear(e.target.value)}
                      data-testid="driver-booking-year"
                    />
                    <Input
                      touchSize
                      required
                      label="Make *"
                      placeholder="Honda"
                      value={make}
                      onChange={(e) => setMake(e.target.value)}
                      data-testid="driver-booking-make"
                    />
                    <Input
                      touchSize
                      required
                      label="Model *"
                      placeholder="Accord"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      data-testid="driver-booking-model"
                    />
                    <Input
                      touchSize
                      mono
                      maxLength={17}
                      label="VIN (optional)"
                      value={vin}
                      onChange={(e) => setVin(e.target.value.toUpperCase())}
                    />
                    <Input
                      touchSize
                      mono
                      label="Plate (optional)"
                      value={licensePlate}
                      onChange={(e) =>
                        setLicensePlate(e.target.value.toUpperCase())
                      }
                    />
                  </div>

                  <Input
                    touchSize
                    required
                    label="Concern / Requested Inspection *"
                    placeholder="e.g. Brake inspection & fluid check"
                    value={concernSummary}
                    onChange={(e) => setConcernSummary(e.target.value)}
                    data-testid="driver-booking-concern"
                  />

                  <Input
                    touchSize
                    label="Notes for Technician / Advisor (optional)"
                    placeholder="Key drop instructions or symptoms"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />

                  <Input
                    touchSize
                    mono
                    label="Promo / Special Code (optional)"
                    placeholder="e.g. BRAKE25"
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                    data-testid="driver-booking-promo-code"
                  />

                  <label className="min-h-[48px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 flex items-center gap-3 text-xs sm:text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={marketingOptIn}
                      onChange={(e) => setMarketingOptIn(e.target.checked)}
                      data-testid="driver-booking-marketing-optin"
                      className="h-5 w-5 shrink-0 accent-[var(--accent-solid)]"
                    />
                    <span>
                      Yes, send me occasional maintenance reminders &amp; shop
                      specials (optional — reply STOP or unsubscribe anytime).
                    </span>
                  </label>

                  <label
                    className={[
                      'min-h-[48px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 flex items-center gap-3 text-xs sm:text-sm',
                      isDoNotDrive
                        ? 'opacity-65 cursor-not-allowed'
                        : 'cursor-pointer',
                    ].join(' ')}
                  >
                    <input
                      type="checkbox"
                      checked={isWaiter}
                      disabled={isDoNotDrive}
                      onChange={(e) => setIsWaiter(e.target.checked)}
                      data-testid="driver-booking-waiter"
                      className="h-5 w-5 shrink-0 accent-[var(--accent-solid)]"
                    />
                    <span>
                      <strong>I plan to wait in the lounge</strong>
                      {isDoNotDrive
                        ? ' (Disabled for DO_NOT_DRIVE safety alerts — arrange tow/drop-off)'
                        : ' (Leave unchecked for drop-off)'}
                    </span>
                  </label>

                  {submitError && (
                    <div
                      role="alert"
                      className="rounded-xl border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-4 py-3 text-sm font-semibold"
                    >
                      {submitError}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      variant="primary"
                      size="touch-lg"
                      loading={submitting}
                      disabled={!selectedSlot}
                      leftIcon={
                        <UserCheck className="h-5 w-5" aria-hidden="true" />
                      }
                      data-testid="driver-booking-submit-btn"
                    >
                      Confirm Appointment Request
                    </Button>
                  </div>
                </form>
              </Card>
            )}
            </div>

            {/* Verified Customer Reviews & 4-Category Breakdown */}
            <Card
              density="portal"
              padding="md"
              data-testid="driver-reviews-list"
              className="flex flex-col gap-4 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] flex items-center gap-2">
                    <Star
                      className="h-4 w-4 text-[var(--accent-primary)]"
                      aria-hidden="true"
                    />
                    <span>Verified Customer Reviews</span>
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Submitted exclusively by customers after a completed visit
                    (one review per completed visit).
                  </p>
                </div>
                <StarRatingBadge
                  rating={detail.review_breakdown.overall_avg}
                  reviewCount={detail.review_breakdown.total_reviews}
                  labelSuffix="verified visits"
                  size="md"
                />
              </div>

              {detail.review_breakdown.total_reviews > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {(
                    [
                      [
                        'Communication',
                        detail.review_breakdown.communication_avg,
                      ],
                      [
                        'Price Transparency',
                        detail.review_breakdown.transparency_avg,
                      ],
                      [
                        'Workmanship',
                        detail.review_breakdown.workmanship_avg,
                      ],
                      [
                        'Timeliness',
                        detail.review_breakdown.timeliness_avg,
                      ],
                    ] as const
                  ).map(([label, score]) => (
                    <div
                      key={label}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1"
                    >
                      <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        {label}
                      </span>
                      <span className="text-base font-bold tabular-nums text-[var(--text-primary)]">
                        {score !== null ? `${score.toFixed(1)} / 5.0` : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {detail.reviews.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-3">
                  No verified reviews published yet for this shop.
                </p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {detail.reviews.map((rev) => (
                    <div
                      key={rev.id}
                      data-testid={`driver-review-${rev.id}`}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 flex flex-col gap-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StarRatingBadge rating={rev.overall_rating} size="sm" />
                          <span className="text-sm font-bold text-[var(--text-primary)]">
                            {rev.reviewer_display_name}
                          </span>
                          <Badge variant="pass" size="sm">
                            Verified Visit
                          </Badge>
                        </div>
                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {new Date(rev.created_at).toLocaleDateString()}
                        </span>
                      </div>

                      <div className="text-xs text-[var(--text-secondary)] flex flex-wrap gap-x-3 gap-y-0.5">
                        <span>{rev.vehicle_summary}</span>
                        {rev.service_summary && <span>· {rev.service_summary}</span>}
                        {rev.tech_display_name && (
                          <span>· Tech: {rev.tech_display_name}</span>
                        )}
                      </div>

                      {rev.comment && (
                        <p className="text-sm text-[var(--text-primary)]">
                          {rev.comment}
                        </p>
                      )}

                      {rev.shop_response_text && (
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)] flex items-start gap-2">
                          <MessageSquare
                            className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[var(--accent-primary)]"
                            aria-hidden="true"
                          />
                          <div>
                            <strong className="text-[var(--text-primary)]">
                              Shop Response:
                            </strong>{' '}
                            {rev.shop_response_text}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </DriverAppShell>
  );
}
