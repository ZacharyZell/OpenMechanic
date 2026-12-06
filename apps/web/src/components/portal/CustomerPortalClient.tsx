'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  CreditCard,
  Expand,
  MessageSquare,
  OctagonAlert,
  Phone,
  Printer,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type {
  AuthorizationEvent,
  OldPartsReturnPref,
  PortalApprovalDTO,
  VehicleHealthMeasurements,
} from '@openmechanic/contracts';
import {
  formatEnumDisplayLabel,
  formatUsPhoneDisplay,
  JOB_TIER_LABELS,
  translateDtcPlainEnglish,
} from '@/lib/display-labels';
import {
  Badge,
  Button,
  Card,
  CardTitle,
  Input,
  InspectionStatusBadge,
  ModalSheet,
  VehicleHealthVisualCard,
} from '@/components/ui';
import {
  ApiError,
  buildApiUrl,
  formatCents,
  generateIdempotencyKey,
  portalApi,
  resolveApiAssetUrl,
} from '@/lib/api-client';
import { buildCrossPlatformSmsUri, detectPlatform } from '@/lib/platform';
import { DTC_STATUS_BADGE_MAP } from '@/lib/obd-client';
import { SignaturePad } from './SignaturePad';

export interface CustomerPortalClientProps {
  token: string;
  initialData?: PortalApprovalDTO | null;
  initialError?: { status: number; message: string } | null;
}

function resolvePortalMediaUrl(rawUrl: string, token: string): string {
  // Rewrite local /api/v1/media/... absolute URLs to relative same-origin paths so LAN tablets/phones load blobs cleanly
  let normalized = rawUrl;
  try {
    if (rawUrl.startsWith('http')) {
      const parsed = new URL(rawUrl);
      if (parsed.pathname.startsWith('/api/v1/media/') || parsed.pathname.startsWith('/v1/media/')) {
        normalized = `${parsed.pathname}${parsed.search}`;
      }
    }
  } catch {
    // Keep original URL
  }
  const base = normalized.startsWith('http')
    ? normalized
    : normalized.startsWith('/api/')
      ? normalized
      : buildApiUrl(normalized.replace(/^\/api(?=\/)/, ''));
  if (base.includes('token=')) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}token=${encodeURIComponent(token)}`;
}

function buildInitialJobDecisions(
  dto: PortalApprovalDTO,
): Record<string, 'APPROVED' | 'DECLINED'> {
  const next: Record<string, 'APPROVED' | 'DECLINED'> = {};
  const chosenGroupJob = new Map<string, string>();
  for (const job of dto.jobs) {
    if (job.option_group_id && job.approval_status !== 'DECLINED') {
      const existingId = chosenGroupJob.get(job.option_group_id);
      if (!existingId || job.option_tier === 'BETTER') {
        chosenGroupJob.set(job.option_group_id, job.id);
      }
    }
  }

  let standalonePendingCount = 0;
  for (const job of dto.jobs) {
    if (job.option_group_id) {
      next[job.id] =
        chosenGroupJob.get(job.option_group_id) === job.id
          ? 'APPROVED'
          : 'DECLINED';
    } else if (job.approval_status === 'DECLINED') {
      next[job.id] = 'DECLINED';
    } else if (job.approval_status === 'AUTHORIZED') {
      next[job.id] = 'APPROVED';
    } else {
      next[job.id] = standalonePendingCount === 0 ? 'APPROVED' : 'DECLINED';
      standalonePendingCount += 1;
    }
  }
  return next;
}

function reconcileMeasurementsWithDvi(
  measurements: VehicleHealthMeasurements | null | undefined,
  dviItems: PortalApprovalDTO['dvi_items'],
): VehicleHealthMeasurements | null | undefined {
  if (!measurements) return measurements;
  const urgentBrakeItems = dviItems.filter(
    (item) =>
      item.condition === 'URGENT' &&
      /brake|pad|rotor/i.test(`${item.category} ${item.label}`),
  );
  if (urgentBrakeItems.length === 0 || !measurements.brakes) {
    return measurements;
  }

  const nextBrakes = { ...measurements.brakes };
  for (const item of urgentBrakeItems) {
    const text = `${item.label} ${item.measurement_text ?? ''} ${item.advisor_note ?? ''}`;
    const mmMatch = /(\d+(?:\.\d+)?)\s*mm/i.exec(text);
    const parsedMm = mmMatch ? Number.parseFloat(mmMatch[1]!) : 2;
    const clampedMm = Number.isFinite(parsedMm) ? Math.min(parsedMm, 3) : 2;

    const isFront = /front|\bfl\b|\bfr\b|\blf\b|\brf\b/i.test(text);
    const isRear = /rear|\brl\b|\brr\b|\blr\b/i.test(text);
    if (isFront || !isRear) {
      if (nextBrakes.fl_mm == null || nextBrakes.fl_mm >= 5) nextBrakes.fl_mm = clampedMm;
      if (nextBrakes.fr_mm == null || nextBrakes.fr_mm >= 5) nextBrakes.fr_mm = clampedMm;
    }
    if (isRear) {
      if (nextBrakes.rl_mm == null || nextBrakes.rl_mm >= 5) nextBrakes.rl_mm = clampedMm;
      if (nextBrakes.rr_mm == null || nextBrakes.rr_mm >= 5) nextBrakes.rr_mm = clampedMm;
    }
  }

  return {
    ...measurements,
    brakes: nextBrakes,
  };
}

function normalizeShopSuppliesCopy(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  if (/16\s*ccr\s*3356/i.test(raw) || /itemized shop consumables/i.test(raw)) {
    return 'Shop supplies are itemized (per CA 16 CCR 3356).';
  }
  return raw;
}

const PART_CONDITION_LABELS: Readonly<Record<string, string>> = {
  NEW: 'New Part',
  REMAN: 'Remanufactured',
  USED: 'Used / Recycled',
  CUSTOMER_SUPPLIED: 'Customer-Supplied',
};

function calcJobCustomerTotalCents(job: PortalApprovalDTO['jobs'][number]): number {
  return job.line_items.reduce((sum, li) => {
    const coreExtra =
      li.line_type === 'PART' && li.core_price_cents > 0
        ? Math.round(li.core_price_cents * li.qty)
        : 0;
    return sum + li.line_subtotal_cents + coreExtra;
  }, 0);
}

export function CustomerPortalClient({
  token,
  initialData = null,
  initialError = null,
}: CustomerPortalClientProps) {
  const [data, setData] = useState<PortalApprovalDTO | null>(initialData);
  const [loading, setLoading] = useState(!initialData && !initialError);
  const [loadError, setLoadError] = useState<{ status: number; message: string } | null>(
    initialError,
  );

  // Per-job customer decision state ('APPROVED' | 'DECLINED')
  const [jobDecisions, setJobDecisions] = useState<
    Record<string, 'APPROVED' | 'DECLINED'>
  >(() => (initialData ? buildInitialJobDecisions(initialData) : {}));

  // Pass accordion collapsed by default + OBD technical toggle + photo lightbox
  const [passExpanded, setPassExpanded] = useState(false);
  const [expandedDtcIds, setExpandedDtcIds] = useState<Record<string, boolean>>({});
  const [previewPhoto, setPreviewPhoto] = useState<{ url: string; label: string } | null>(
    null,
  );

  // BAR Authorization & Signature Sheet
  const [signSheetOpen, setSignSheetOpen] = useState(false);
  const [oldPartsRequested, setOldPartsRequested] = useState(false);
  const [authorizerName, setAuthorizerName] = useState('');
  const [authorizerContact, setAuthorizerContact] = useState('');
  const [signatureSvg, setSignatureSvg] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    generateIdempotencyKey(),
  );

  const [authConfirmation, setAuthConfirmation] = useState<{
    authorization_event: AuthorizationEvent;
    promised_at: string | null;
  } | null>(null);
  const [paySheetOpen, setPaySheetOpen] = useState(false);
  const [platform, setPlatform] = useState<'mac' | 'windows' | 'ios' | 'android' | 'other'>('other');

  useEffect(() => {
    setPlatform(detectPlatform());
  }, []);

  const initializeSelections = useCallback((dto: PortalApprovalDTO) => {
    setJobDecisions(buildInitialJobDecisions(dto));
    setOldPartsRequested(dto.ro.old_parts_return_pref === 'RETURN_REQUESTED');
    if (dto.customer.display_name && dto.customer.display_name !== 'Valued Customer') {
      setAuthorizerName((prev) => prev || dto.customer.display_name);
    }
  }, []);

  useEffect(() => {
    if (initialData) {
      initializeSelections(initialData);
      return;
    }
    if (initialError) return;

    let cancelled = false;
    setLoading(true);
    portalApi
      .get(token)
      .then((dto) => {
        if (cancelled) return;
        setData(dto);
        initializeSelections(dto);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError) {
          setLoadError({ status: err.status, message: err.message });
        } else {
          setLoadError({
            status: 500,
            message: 'Unable to load your vehicle estimate right now.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, initialData, initialError, initializeSelections]);

  // Organize standalone jobs and Good/Better/Best option groups cleanly
  const jobBlocks = useMemo(() => {
    if (!data) return [];
    const seenGroups = new Set<string>();
    const blocks: Array<
      | { kind: 'single'; job: PortalApprovalDTO['jobs'][number] }
      | {
          kind: 'group';
          groupId: string;
          jobs: PortalApprovalDTO['jobs'];
        }
    > = [];

    for (const job of data.jobs) {
      if (!job.option_group_id) {
        blocks.push({ kind: 'single', job });
      } else if (!seenGroups.has(job.option_group_id)) {
        seenGroups.add(job.option_group_id);
        const groupJobs = data.jobs.filter(
          (j) => j.option_group_id === job.option_group_id,
        );
        blocks.push({
          kind: 'group',
          groupId: job.option_group_id,
          jobs: groupJobs,
        });
      }
    }
    return blocks;
  }, [data]);

  const approvedJobIds = useMemo(
    () =>
      Object.entries(jobDecisions)
        .filter(([, status]) => status === 'APPROVED')
        .map(([id]) => id),
    [jobDecisions],
  );
  const declinedJobIds = useMemo(
    () =>
      Object.entries(jobDecisions)
        .filter(([, status]) => status === 'DECLINED')
        .map(([id]) => id),
    [jobDecisions],
  );

  // Selected financials summary
  const selectedFinancials = useMemo(() => {
    if (!data) {
      return {
        partsCents: 0,
        laborCents: 0,
        subletCents: 0,
        feesCents: 0,
        coresCents: 0,
        discountCents: 0,
        subtotalCents: 0,
        estTaxCents: 0,
        grandTotalCents: 0,
      };
    }

    const revExt = data.revision as typeof data.revision & { est_tax_cents?: number };
    const effectiveTotalTaxCents =
      data.revision.tax_cents > 0
        ? data.revision.tax_cents
        : revExt.est_tax_cents && revExt.est_tax_cents > 0
          ? revExt.est_tax_cents
          : 0;

    const allApproved =
      data.jobs.length > 0 && approvedJobIds.length === data.jobs.length;
    if (allApproved) {
      const rev = data.revision;
      const subtotalCents =
        rev.parts_subtotal_cents +
        rev.labor_subtotal_cents +
        rev.sublet_subtotal_cents +
        rev.fees_subtotal_cents +
        rev.cores_subtotal_cents -
        rev.discount_cents;
      return {
        partsCents: rev.parts_subtotal_cents,
        laborCents: rev.labor_subtotal_cents,
        subletCents: rev.sublet_subtotal_cents,
        feesCents: rev.fees_subtotal_cents,
        coresCents: rev.cores_subtotal_cents,
        discountCents: rev.discount_cents,
        subtotalCents,
        estTaxCents: effectiveTotalTaxCents,
        grandTotalCents:
          rev.tax_cents > 0
            ? rev.grand_total_cents
            : Math.max(0, subtotalCents + effectiveTotalTaxCents),
      };
    }

    let partsCents = 0;
    let laborCents = 0;
    let subletCents = 0;
    let feesCents = 0;
    let coresCents = 0;
    let discountCents = 0;
    let selectedTaxableCents = 0;
    let allTaxableCents = 0;

    for (const job of data.jobs) {
      const isApproved = jobDecisions[job.id] === 'APPROVED';
      for (const li of job.line_items) {
        const coreExtra =
          li.line_type === 'PART' && li.core_price_cents > 0
            ? Math.round(li.core_price_cents * li.qty)
            : 0;
        if (li.is_taxable) {
          allTaxableCents += Math.max(0, li.line_subtotal_cents);
          if (isApproved) selectedTaxableCents += Math.max(0, li.line_subtotal_cents);
        }
        if (!isApproved) continue;
        if (li.line_type === 'PART') partsCents += li.line_subtotal_cents;
        else if (
          li.line_type === 'REPAIR_LABOR' ||
          li.line_type === 'DIAGNOSTIC_LABOR'
        )
          laborCents += li.line_subtotal_cents;
        else if (li.line_type === 'SUBLET') subletCents += li.line_subtotal_cents;
        else if (li.line_type === 'CORE_DEPOSIT') coresCents += li.line_subtotal_cents;
        else if (li.line_type === 'DISCOUNT') discountCents += Math.abs(li.line_subtotal_cents);
        else feesCents += li.line_subtotal_cents;

        coresCents += coreExtra;
      }
    }

    const estTaxCents =
      allTaxableCents > 0
        ? Math.round((effectiveTotalTaxCents * selectedTaxableCents) / allTaxableCents)
        : 0;
    const subtotalCents =
      partsCents + laborCents + subletCents + feesCents + coresCents - discountCents;
    return {
      partsCents,
      laborCents,
      subletCents,
      feesCents,
      coresCents,
      discountCents,
      subtotalCents,
      estTaxCents,
      grandTotalCents: Math.max(0, subtotalCents + estTaxCents),
    };
  }, [data, approvedJobIds, jobDecisions]);

  function selectOptionInGroup(groupId: string, chosenJobId: string | null) {
    if (!data) return;
    setJobDecisions((prev) => {
      const next = { ...prev };
      for (const j of data.jobs) {
        if (j.option_group_id === groupId) {
          next[j.id] = j.id === chosenJobId ? 'APPROVED' : 'DECLINED';
        }
      }
      return next;
    });
  }

  function setSingleJobDecision(jobId: string, decision: 'APPROVED' | 'DECLINED') {
    setJobDecisions((prev) => ({ ...prev, [jobId]: decision }));
  }

  async function handleAuthorizeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    setSubmitError(null);

    if (approvedJobIds.length === 0) {
      setSubmitError('Please select at least one repair or inspection service to authorize.');
      return;
    }
    if (!authorizerName.trim()) {
      setSubmitError('Please type your full name.');
      return;
    }
    if (!signatureSvg) {
      setSubmitError('Please sign in the signature box above.');
      return;
    }
    if (!consentChecked) {
      setSubmitError('Please check the authorization confirmation box.');
      return;
    }

    setSubmitting(true);
    try {
      const oldPartsAck: OldPartsReturnPref = oldPartsRequested
        ? 'RETURN_REQUESTED'
        : 'NOT_REQUESTED';

      const res = await portalApi.authorize(
        token,
        {
          authorizer_name: authorizerName.trim(),
          authorizer_contact: authorizerContact.trim() || undefined,
          signature_svg: signatureSvg,
          old_parts_return_ack: oldPartsAck,
          approved_job_ids: approvedJobIds,
          declined_job_ids: declinedJobIds,
        },
        idempotencyKey,
      );

      setAuthConfirmation({
        authorization_event: res.authorization_event,
        promised_at: res.promised_at,
      });
      setSignSheetOpen(false);
    } catch (err) {
      setIdempotencyKey(generateIdempotencyKey());
      setSubmitError(
        err instanceof ApiError
          ? err.message
          : 'Unable to submit authorization. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <Card density="portal" padding="lg">
        <div className="flex items-center gap-3 text-base font-semibold text-[var(--text-secondary)]">
          <Wrench className="h-5 w-5 animate-pulse" aria-hidden="true" />
          <span>Loading your vehicle estimate...</span>
        </div>
      </Card>
    );
  }

  // Friendly Expired / Revoked Token Screen
  if (loadError || !data) {
    return (
      <Card
        density="portal"
        padding="lg"
        className="flex flex-col gap-4 items-start"
        data-testid="portal-expired-screen"
      >
        <Badge variant="monitor" solid size="md">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          <span>Estimate Link Unavailable</span>
        </Badge>
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          This estimate link has expired or been replaced
        </h1>
        <p className="text-base text-[var(--text-secondary)]">
          {loadError?.message ||
            'For your security, digital repair authorization links expire automatically or when an updated estimate is issued.'}
        </p>
        <p className="text-sm text-[var(--text-muted)]">
          Please contact your service advisor so we can send you a fresh approval link or review your vehicle status by phone.
        </p>
        <a
          href="tel:"
          className="min-h-[48px] px-5 py-3 rounded-xl font-semibold text-base inline-flex items-center justify-center gap-2 bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] w-full sm:w-auto"
        >
          <Phone className="h-5 w-5" aria-hidden="true" />
          <span>Call Shop</span>
        </a>
      </Card>
    );
  }

  const { shop, customer, vehicle, ro, revision, dvi_items } = data;
  const reconciledMeasurements = useMemo(
    () => reconcileMeasurementsWithDvi(data.measurements, dvi_items),
    [data.measurements, dvi_items],
  );
  const urgentItems = dvi_items.filter((i) => i.condition === 'URGENT');
  const monitorItems = dvi_items.filter((i) => i.condition === 'MONITOR');
  const passItems = dvi_items.filter((i) => i.condition === 'PASS');

  const smsHref = buildCrossPlatformSmsUri(
    shop.phone,
    `Hi ${shop.name}, regarding RO #${ro.ro_number} (${vehicle.year ?? ''} ${vehicle.make ?? ''} ${vehicle.model ?? ''}): `,
    platform,
  );
  const telHref = `tel:${shop.phone.replace(/[^\d+]/g, '')}`;

  const isAlreadyAuthorized =
    Boolean(authConfirmation) || revision.status === 'AUTHORIZED';

  return (
    <div className="flex flex-col gap-4 pb-28 w-full max-w-full min-w-0">
      {!isAlreadyAuthorized && (
        <div
          data-testid="z74-portal-steps"
          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-[13px] font-medium text-[var(--text-secondary)]"
        >
          <span className="font-semibold text-[var(--text-primary)]">1. Review inspection</span>
          <span aria-hidden="true">→</span>
          <span>2. Choose recommended work</span>
          <span aria-hidden="true">→</span>
          <span>3. Approve below</span>
        </div>
      )}
      {/* Shop Header with 1-Tap Call & Cross-Platform SMS */}
      <Card density="portal" padding="md" className="flex flex-col gap-3 min-w-0">
        <div className="flex flex-col gap-1 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {resolveApiAssetUrl(shop.logo_url) && (
                <img
                  src={resolveApiAssetUrl(shop.logo_url)!}
                  alt={`${shop.name} logo`}
                  data-testid="portal-shop-logo"
                  className="h-10 w-10 rounded-lg object-contain bg-white border border-[var(--border-subtle)] shrink-0"
                />
              )}
              <h1 className="text-xl font-bold text-[var(--text-primary)] break-words">
                {shop.name}
              </h1>
            </div>
            <Badge variant="accent">Estimate #{ro.ro_number}-v{revision.revision_number}</Badge>
          </div>
          <p className="text-sm text-[var(--text-secondary)] break-words">
            {shop.address}
          </p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-[var(--text-muted)]">
            {shop.state_reg_number && (
              <span className="mono-code">
                {shop.state_reg_label}: {shop.state_reg_number}
              </span>
            )}
            {shop.epa_number && (
              <span className="mono-code">EPA #: {shop.epa_number}</span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <a
            href={telHref}
            className="min-h-[48px] px-3 py-2.5 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold text-sm inline-flex items-center justify-center gap-2 hover:bg-[var(--bg-surface-alt)]"
          >
            <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Call Shop</span>
          </a>
          <a
            href={smsHref}
            className="min-h-[48px] px-3 py-2.5 rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-semibold text-sm inline-flex items-center justify-center gap-2 hover:bg-[var(--bg-surface-alt)]"
          >
            <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Text Advisor</span>
          </a>
        </div>
      </Card>

      {/* Post-Sign Authorized Confirmation Banner */}
      {isAlreadyAuthorized && (
        <Card
          density="portal"
          padding="md"
          data-testid="portal-authorized-confirmation"
          className="border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)] flex flex-col gap-3"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 shrink-0" aria-hidden="true" />
            <h2 className="text-lg font-bold">Repairs Authorized</h2>
          </div>
          <p className="text-sm font-medium">
            Thank you,{' '}
            {authConfirmation?.authorization_event.authorizer_name ??
              customer.display_name}
            . Your authorization up to{' '}
            <strong className="tabular-nums">
              {formatCents(
                authConfirmation?.authorization_event.authorized_total_cents ??
                  revision.grand_total_cents,
              )}
            </strong>{' '}
            has been recorded.
          </p>
          <div className="flex flex-wrap gap-2 text-[13px] font-semibold">
            {(authConfirmation?.promised_at ?? ro.promised_at) && (
              <Badge variant="pass" solid>
                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Promised:{' '}
                  {new Date(
                    (authConfirmation?.promised_at ?? ro.promised_at)!,
                  ).toLocaleString()}
                </span>
              </Badge>
            )}
            <Badge variant="outline">
              Replaced Parts:{' '}
              {(() => {
                const ack: unknown =
                  authConfirmation?.authorization_event.old_parts_return_ack ??
                  (authConfirmation ? oldPartsRequested : ro.old_parts_return_pref);
                return ack === true || ack === 'RETURN_REQUESTED'
                  ? 'Return Requested'
                  : 'Not Requested';
              })()}
            </Badge>
          </div>

          <div className="flex flex-wrap gap-3 pt-1">
            <Button
              variant="secondary"
              size="touch"
              onClick={() => window.print()}
              leftIcon={<Printer className="h-4 w-4" aria-hidden="true" />}
            >
              Receipt / Print
            </Button>
            <Button
              variant="primary"
              size="touch"
              onClick={() => setPaySheetOpen(true)}
              leftIcon={<CreditCard className="h-4 w-4" aria-hidden="true" />}
            >
              Pay Now (Optional)
            </Button>
          </div>
        </Card>
      )}

      {/* Vehicle & RO Info Card */}
      <Card density="portal" padding="md" className="flex flex-col gap-2 min-w-0">
        <div className="text-[13px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          Prepared for {customer.display_name}
        </div>
        <h2 className="text-lg font-bold text-[var(--text-primary)] break-words">
          {[vehicle.year, vehicle.make, vehicle.model, vehicle.trim]
            .filter(Boolean)
            .join(' ') || 'Vehicle'}
        </h2>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
          {vehicle.odometer_in !== null && (
            <span className="tabular-nums">
              Odometer:{' '}
              <strong>
                {vehicle.odometer_in.toLocaleString()} {vehicle.odometer_unit}
              </strong>
            </span>
          )}
          {vehicle.license_plate && (
            <span>
              Plate: <strong className="mono-code">{vehicle.license_plate}</strong>
            </span>
          )}
        </div>
        {vehicle.vin && (
          <div className="text-[13px] text-[var(--text-muted)] mono-code break-all">
            VIN: {vehicle.vin}
          </div>
        )}
        {ro.customer_concern && (
          <div className="mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]">
            <span className="font-semibold">Concern:</span> {ro.customer_concern}
          </div>
        )}
        {ro.is_teardown && ro.teardown_meta && (
          <div className="mt-1 rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] p-3 text-[13px] flex flex-col gap-1">
            <span className="font-bold uppercase">BAR Teardown Estimate Disclosure</span>
            <span className="tabular-nums">
              Teardown: {formatCents(ro.teardown_meta.teardown_cost_cents)} · Reassembly:{' '}
              {formatCents(ro.teardown_meta.reassembly_cost_cents)} · Destroyed Parts:{' '}
              {formatCents(ro.teardown_meta.destroyed_parts_cents)} · Max Reassembly:{' '}
              {ro.teardown_meta.max_reassembly_hours}h
            </span>
          </div>
        )}
      </Card>

      {/* V1.5 Tire/Brake/Battery Health Card + OBD-II DTC Summary */}
      {(reconciledMeasurements || (data.dtcs && data.dtcs.length > 0)) && (
        <section
          data-testid="z24-portal-health-card"
          aria-label="Vehicle Health Summary & Diagnostic Trouble Codes"
          className="flex flex-col gap-3 min-w-0"
        >
          {reconciledMeasurements &&
            (reconciledMeasurements.tires ||
              reconciledMeasurements.brakes ||
              reconciledMeasurements.battery) && (
              <VehicleHealthVisualCard
                measurements={reconciledMeasurements}
                density="portal"
                title="Tire, Brake & 12V Battery Health"
              />
            )}

          {data.dtcs && data.dtcs.length > 0 && (
            <Card density="portal" padding="md" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Cpu
                    className="h-4 w-4 text-[var(--accent-primary)] shrink-0"
                    aria-hidden="true"
                  />
                  <span>Check Engine &amp; Diagnostic Scan ({data.dtcs.length})</span>
                </CardTitle>
                <Badge variant="outline" size="sm">
                  OBD-II Scan
                </Badge>
              </div>
              <div className="flex flex-col gap-2.5">
                {data.dtcs.map((dtc) => {
                  const statusMeta = DTC_STATUS_BADGE_MAP[dtc.status] ?? {
                    label: dtc.status,
                    variant: 'neutral' as const,
                  };
                  const plain = translateDtcPlainEnglish(dtc.code, dtc.description);
                  const dtcExt = dtc as typeof dtc & {
                    plain_summary?: string | null;
                    drivability_note?: string | null;
                  };
                  const plainSummary = dtcExt.plain_summary || plain.plain_summary;
                  const drivabilityNote = dtcExt.drivability_note || plain.drivability_note;
                  const detailsExpanded = Boolean(expandedDtcIds[dtc.id]);
                  return (
                    <div
                      key={dtc.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={
                              dtc.severity === 'CRITICAL'
                                ? 'urgent'
                                : dtc.severity === 'WARNING'
                                  ? 'monitor'
                                  : 'accent'
                            }
                            solid
                            mono
                            size="sm"
                          >
                            {dtc.code}
                          </Badge>
                          <Badge variant={statusMeta.variant} size="sm">
                            {statusMeta.label}
                          </Badge>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedDtcIds((prev) => ({
                              ...prev,
                              [dtc.id]: !prev[dtc.id],
                            }))
                          }
                          aria-expanded={detailsExpanded}
                          className="min-h-[44px] px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[13px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer hover:bg-[var(--bg-surface-alt)]"
                        >
                          <span>Technical Scan Details</span>
                          {detailsExpanded ? (
                            <ChevronUp className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <div className="text-sm sm:text-base font-bold text-[var(--text-primary)]">
                        {plain.title}
                      </div>
                      <p className="text-[13px] sm:text-sm text-[var(--text-secondary)]">
                        {plainSummary}
                      </p>
                      <p className="text-[13px] font-medium text-[var(--text-primary)]">
                        <strong>Driving guidance:</strong> {drivabilityNote}
                      </p>
                      {detailsExpanded && (
                        <div className="mt-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[13px] text-[var(--text-secondary)] flex flex-col gap-1">
                          <div>
                            <strong>System:</strong> {dtc.system} · <strong>Technical definition:</strong>{' '}
                            {dtc.description}
                          </div>
                          {dtc.freeze_frame_note && (
                            <div>
                              <strong>Diagnostic data:</strong> {dtc.freeze_frame_note}
                            </div>
                          )}
                          {dtc.scan_tool_source && (
                            <div>
                              <strong>Source:</strong> {dtc.scan_tool_source}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </section>
      )}

      {/* Severity-Triaged DVI Findings (data-testid="z7-portal-cards") */}
      {dvi_items.length > 0 && (
        <section
          data-testid="z7-portal-cards"
          aria-label="Digital Vehicle Inspection Findings"
          className="flex flex-col gap-3 min-w-0"
        >
          <h2 className="text-lg font-bold text-[var(--text-primary)]">
            Inspection Report
          </h2>

          {/* 1. URGENT (Expanded by default) */}
          {urgentItems.map((item) => (
            <Card
              key={item.id}
              density="portal"
              padding="md"
              className="border-2 border-[var(--urgent-solid)] flex flex-col gap-2.5 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <InspectionStatusBadge condition="URGENT" solid size="md" />
                {item.measurement_text && (
                  <Badge variant="outline" size="md">
                    <span className="tabular-nums">{item.measurement_text}</span>
                  </Badge>
                )}
              </div>
              <h3 className="text-base font-bold text-[var(--text-primary)] break-words">
                {item.label}
              </h3>
              {item.advisor_note && (
                <p className="text-sm text-[var(--text-secondary)] break-words">
                  {item.advisor_note}
                </p>
              )}
              {item.media.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {item.media.map((m) =>
                    m.media_type === 'VIDEO' ? (
                      <video
                        key={m.id}
                        src={resolvePortalMediaUrl(m.url, token)}
                        controls
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-black aspect-video"
                      />
                    ) : (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setPreviewPhoto({
                            url: resolvePortalMediaUrl(m.url, token),
                            label: item.label,
                          })
                        }
                        aria-label={`Tap to enlarge ${item.label} inspection photo`}
                        className="group relative w-full rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-surface-alt)] cursor-pointer text-left min-h-[44px]"
                      >
                        <img
                          src={resolvePortalMediaUrl(m.url, token)}
                          alt={item.label}
                          className="w-full object-cover aspect-video"
                        />
                        <span className="absolute bottom-2 right-2 rounded-md bg-black/75 text-white px-2 py-1 text-[13px] font-semibold inline-flex items-center gap-1">
                          <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Tap to enlarge</span>
                        </span>
                      </button>
                    ),
                  )}
                </div>
              )}
            </Card>
          ))}

          {/* 2. MONITOR (Expanded by default) */}
          {monitorItems.map((item) => (
            <Card
              key={item.id}
              density="portal"
              padding="md"
              className="border-2 border-[var(--monitor-solid)] flex flex-col gap-2.5 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <InspectionStatusBadge condition="MONITOR" solid size="md" />
                {item.measurement_text && (
                  <Badge variant="outline" size="md">
                    <span className="tabular-nums">{item.measurement_text}</span>
                  </Badge>
                )}
              </div>
              <h3 className="text-base font-bold text-[var(--text-primary)] break-words">
                {item.label}
              </h3>
              {item.advisor_note && (
                <p className="text-sm text-[var(--text-secondary)] break-words">
                  {item.advisor_note}
                </p>
              )}
              {item.media.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {item.media.map((m) =>
                    m.media_type === 'VIDEO' ? (
                      <video
                        key={m.id}
                        src={resolvePortalMediaUrl(m.url, token)}
                        controls
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-black aspect-video"
                      />
                    ) : (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setPreviewPhoto({
                            url: resolvePortalMediaUrl(m.url, token),
                            label: item.label,
                          })
                        }
                        aria-label={`Tap to enlarge ${item.label} inspection photo`}
                        className="group relative w-full rounded-lg border border-[var(--border-subtle)] overflow-hidden bg-[var(--bg-surface-alt)] cursor-pointer text-left min-h-[44px]"
                      >
                        <img
                          src={resolvePortalMediaUrl(m.url, token)}
                          alt={item.label}
                          className="w-full object-cover aspect-video"
                        />
                        <span className="absolute bottom-2 right-2 rounded-md bg-black/75 text-white px-2 py-1 text-[13px] font-semibold inline-flex items-center gap-1">
                          <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Tap to enlarge</span>
                        </span>
                      </button>
                    ),
                  )}
                </div>
              )}
            </Card>
          ))}

          {/* 3. PASS (Collapsed Accordion Pill) */}
          {passItems.length > 0 && (
            <div className="rounded-xl border-2 border-[var(--pass-solid)] bg-[var(--pass-bg)] overflow-hidden">
              <button
                type="button"
                onClick={() => setPassExpanded((p) => !p)}
                aria-expanded={passExpanded}
                data-testid="portal-pass-accordion"
                className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-2 text-left font-bold text-sm sm:text-base text-[var(--pass-fg)] cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span className="truncate tabular-nums">
                    {passItems.length} items inspected &amp; passed
                  </span>
                </span>
                {passExpanded ? (
                  <ChevronUp className="h-5 w-5 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-5 w-5 shrink-0" aria-hidden="true" />
                )}
              </button>

              {passExpanded && (
                <div className="px-4 pb-3 pt-1 border-t border-[var(--pass-solid)]/30 flex flex-col gap-2">
                  {passItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 text-sm text-[var(--pass-fg)]"
                    >
                      <span className="font-medium break-words">{item.label}</span>
                      {item.measurement_text && (
                        <span className="tabular-nums text-[13px] font-bold shrink-0">
                          {item.measurement_text}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Interactive Recommended Repairs & Good / Better / Best Options */}
      <section aria-label="Recommended Services" className="flex flex-col gap-3 min-w-0">
        <h2 className="text-lg font-bold text-[var(--text-primary)]">
          Recommended Repairs &amp; Options
        </h2>

        {jobBlocks.map((block) => {
          if (block.kind === 'group') {
            const selectedJobId =
              block.jobs.find((j) => jobDecisions[j.id] === 'APPROVED')?.id ?? null;

            return (
              <Card
                key={block.groupId}
                density="portal"
                padding="md"
                className="flex flex-col gap-3 min-w-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <CardTitle>Choose Your Preferred Option</CardTitle>
                  <Badge variant="accent">Good / Better / Best</Badge>
                </div>

                <div
                  role="radiogroup"
                  aria-label="Repair options"
                  className="flex flex-col gap-2.5"
                >
                  {block.jobs.map((opt) => {
                    const isSelected = selectedJobId === opt.id;
                    const optTotal = calcJobCustomerTotalCents(opt);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        disabled={isAlreadyAuthorized}
                        data-testid={`portal-option-${opt.id}`}
                        onClick={() => selectOptionInGroup(block.groupId, opt.id)}
                        className={[
                          'w-full min-h-[56px] p-3.5 rounded-xl border-2 text-left flex flex-col gap-1.5 cursor-pointer transition-colors',
                          isSelected
                            ? 'border-[var(--accent-solid)] bg-[var(--bg-surface-alt)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]',
                        ].join(' ')}
                      >
                        <div className="flex items-center justify-between gap-2 w-full">
                          <div className="flex items-center gap-2 min-w-0">
                            <Badge variant={isSelected ? 'accent' : 'neutral'} solid={isSelected}>
                              {formatEnumDisplayLabel(JOB_TIER_LABELS, opt.option_tier)}
                            </Badge>
                            <span className="font-bold text-base text-[var(--text-primary)] break-words">
                              {opt.title}
                            </span>
                          </div>
                          <span className="font-bold text-base tabular-nums text-[var(--text-primary)] shrink-0">
                            {formatCents(optTotal)}
                          </span>
                        </div>
                        {opt.customer_description && (
                          <p className="text-sm text-[var(--text-secondary)] break-words">
                            {opt.customer_description}
                          </p>
                        )}
                      </button>
                    );
                  })}

                  {!isAlreadyAuthorized && (
                    <Button
                      variant={selectedJobId === null ? 'urgent' : 'secondary'}
                      size="touch"
                      onClick={() => selectOptionInGroup(block.groupId, null)}
                    >
                      Decline All Options in This Group
                    </Button>
                  )}
                </div>

                {selectedJobId === null && (
                  <p className="text-[13px] text-[var(--text-muted)]">
                    Saved to your vehicle history so we can keep an eye on it next visit.
                  </p>
                )}
              </Card>
            );
          }

          const { job } = block;
          const decision = jobDecisions[job.id] ?? 'APPROVED';
          const isApproved = decision === 'APPROVED';
          const jobTotal = calcJobCustomerTotalCents(job);

          return (
            <Card
              key={job.id}
              density="portal"
              padding="md"
              className={[
                'flex flex-col gap-3 min-w-0 border-2',
                isApproved
                  ? 'border-[var(--pass-solid)]'
                  : 'border-[var(--border-subtle)]',
              ].join(' ')}
            >
              <div className="flex items-start justify-between gap-2 min-w-0">
                <div className="min-w-0">
                  <CardTitle className="break-words">{job.title}</CardTitle>
                  {job.customer_description && (
                    <p className="text-sm text-[var(--text-secondary)] mt-1 break-words">
                      {job.customer_description}
                    </p>
                  )}
                </div>
                <div className="text-lg font-bold tabular-nums text-[var(--text-primary)] shrink-0">
                  {formatCents(jobTotal)}
                </div>
              </div>

              {/* Customer-safe line item summary */}
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-subtle)]">
                {job.line_items.map((li) => (
                  <div
                    key={li.id}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 text-[13px] sm:text-sm min-w-0"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--text-primary)] break-words">
                        {li.description}
                      </div>
                      <div className="text-[13px] text-[var(--text-muted)] tabular-nums">
                        {li.billed_hours > 0
                          ? `${li.billed_hours.toFixed(2)} hrs`
                          : `Qty ${li.qty}`}
                        {li.part_condition !== 'NONE'
                          ? ` · ${formatEnumDisplayLabel(PART_CONDITION_LABELS, li.part_condition)}`
                          : ''}
                        {li.core_price_cents > 0
                          ? ` · Refundable Part Deposit ${formatCents(Math.round(li.core_price_cents * li.qty))}`
                          : ''}
                      </div>
                    </div>
                    <span className="font-semibold tabular-nums shrink-0">
                      {formatCents(li.line_subtotal_cents)}
                    </span>
                  </div>
                ))}
              </div>

              {!isAlreadyAuthorized && (
                <div className="grid grid-cols-2 gap-3">
                  <Button
                    variant={isApproved ? 'pass' : 'secondary'}
                    size="touch"
                    data-testid={`portal-approve-${job.id}`}
                    onClick={() => setSingleJobDecision(job.id, 'APPROVED')}
                    leftIcon={<CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                  >
                    {isApproved ? 'Approved' : 'Approve'}
                  </Button>
                  <Button
                    variant={!isApproved ? 'urgent' : 'secondary'}
                    size="touch"
                    data-testid={`portal-decline-${job.id}`}
                    onClick={() => setSingleJobDecision(job.id, 'DECLINED')}
                    leftIcon={<OctagonAlert className="h-4 w-4" aria-hidden="true" />}
                  >
                    {!isApproved ? 'Declined' : 'Decline'}
                  </Button>
                </div>
              )}

              {!isApproved && (
                <p className="text-[13px] text-[var(--text-muted)]">
                  Saved to your vehicle history so we can keep an eye on it next visit.
                </p>
              )}
            </Card>
          );
        })}
      </section>

      {/* Live Sticky Total Footer */}
      {!isAlreadyAuthorized && (
        <div className="fixed bottom-0 left-0 right-0 z-30 border-t-2 border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 sm:px-5 py-2.5 sticky-safe-bottom">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-3 min-w-0">
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--text-secondary)] tabular-nums">
                {approvedJobIds.length} selected · Est. tax{' '}
                {formatCents(selectedFinancials.estTaxCents)}
              </div>
              <div
                className="text-lg sm:text-xl font-bold text-[var(--text-primary)] tabular-nums"
                data-testid="portal-sticky-total"
              >
                {formatCents(selectedFinancials.grandTotalCents)}
              </div>
            </div>

            <Button
              variant="primary"
              size="touch-lg"
              disabled={approvedJobIds.length === 0}
              onClick={() => {
                setSubmitError(null);
                setSignSheetOpen(true);
              }}
              data-testid="portal-review-authorize-btn"
            >
              Review &amp; Authorize ({approvedJobIds.length})
            </Button>
          </div>
        </div>
      )}

      {/* BAR Authorization & Signature Sheet (data-testid="z8-portal-sign") */}
      <ModalSheet
        open={signSheetOpen}
        onClose={() => setSignSheetOpen(false)}
        title="Repair Authorization & Signature"
        description={`${shop.name} · RO #${ro.ro_number}`}
        size="md"
        testId="z8-portal-sign"
      >
        <form onSubmit={(e) => void handleAuthorizeSubmit(e)} className="flex flex-col gap-4">
          {/* Itemized Summary */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 flex flex-col gap-1.5 text-sm tabular-nums">
            <div className="flex justify-between">
              <span className="text-[var(--text-secondary)]">Parts</span>
              <span className="font-semibold">{formatCents(selectedFinancials.partsCents)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--text-secondary)]">Labor</span>
              <span className="font-semibold">{formatCents(selectedFinancials.laborCents)}</span>
            </div>
            {selectedFinancials.subletCents > 0 && (
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Sublets</span>
                <span className="font-semibold">{formatCents(selectedFinancials.subletCents)}</span>
              </div>
            )}
            {selectedFinancials.feesCents > 0 && (
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Shop Supplies &amp; Fees</span>
                <span className="font-semibold">{formatCents(selectedFinancials.feesCents)}</span>
              </div>
            )}
            {selectedFinancials.coresCents > 0 && (
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">Refundable Cores</span>
                <span className="font-semibold">{formatCents(selectedFinancials.coresCents)}</span>
              </div>
            )}
            {selectedFinancials.discountCents > 0 && (
              <div className="flex justify-between text-[var(--pass-fg)]">
                <span>Discounts</span>
                <span className="font-semibold">
                  -{formatCents(selectedFinancials.discountCents)}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-[var(--text-secondary)]">Estimated Tax</span>
              <span className="font-semibold">{formatCents(selectedFinancials.estTaxCents)}</span>
            </div>
            <div className="border-t border-[var(--border-subtle)] pt-2 mt-1 flex justify-between text-base font-bold text-[var(--text-primary)]">
              <span>Authorized Maximum Total</span>
              <span>{formatCents(selectedFinancials.grandTotalCents)}</span>
            </div>
          </div>

          {normalizeShopSuppliesCopy(shop.shop_supplies_disclosure_text) && (
            <p className="text-[13px] text-[var(--text-muted)]">
              {normalizeShopSuppliesCopy(shop.shop_supplies_disclosure_text)}
            </p>
          )}
          {shop.warranty_terms_text && (
            <p className="text-[13px] text-[var(--text-muted)]">
              <strong>Warranty:</strong> {shop.warranty_terms_text}
            </p>
          )}

          {/* BAR Request Return of Replaced Parts Checkbox */}
          <label className="min-h-[48px] rounded-xl border-2 border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-2.5 flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={oldPartsRequested}
              onChange={(e) => setOldPartsRequested(e.target.checked)}
              data-testid="portal-old-parts-checkbox"
              className="mt-0.5 h-6 w-6 shrink-0 accent-[var(--accent-solid)]"
            />
            <span className="text-sm text-[var(--text-primary)]">
              <strong>Request return of replaced parts</strong>{' '}
              <span className="text-[var(--text-secondary)]">
                (excludes warranty or core exchange parts required by manufacturer/vendor).
              </span>
            </span>
          </label>

          {/* Thumb-Friendly Signature Canvas */}
          <SignaturePad onChange={setSignatureSvg} disabled={submitting} />

          <Input
            touchSize
            required
            label="Typed Full Name"
            placeholder="Jane Doe"
            value={authorizerName}
            onChange={(e) => setAuthorizerName(e.target.value)}
            data-testid="portal-authorizer-name"
          />

          <Input
            touchSize
            label="Phone or Email (Optional)"
            placeholder="(415) 555-0199"
            value={authorizerContact}
            onChange={(e) => setAuthorizerContact(e.target.value)}
          />

          <label className="min-h-[48px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              data-testid="portal-consent-checkbox"
              className="mt-0.5 h-6 w-6 shrink-0 accent-[var(--accent-solid)]"
            />
            <span className="text-sm text-[var(--text-primary)] tabular-nums">
              I authorize {shop.name} to perform the {approvedJobIds.length} selected repair(s) up to{' '}
              <strong>{formatCents(selectedFinancials.grandTotalCents)}</strong>.
            </span>
          </label>

          {submitError && (
            <div
              role="alert"
              className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] p-3 text-sm font-semibold"
            >
              {submitError}
            </div>
          )}

          <Button
            type="submit"
            variant="pass"
            size="touch-lg"
            fullWidth
            loading={submitting}
            data-testid="portal-authorize-submit-btn"
          >
            Authorize Repairs ({formatCents(selectedFinancials.grandTotalCents)})
          </Button>
        </form>
      </ModalSheet>

      {/* Optional BYO Online Payment Info Modal (Zero Lock-In, SAQ-A safe) */}
      <ModalSheet
        open={paySheetOpen}
        onClose={() => setPaySheetOpen(false)}
        title="Payment Options"
        description={`${shop.name} · RO #${ro.ro_number}`}
        size="sm"
      >
        <div className="flex flex-col gap-3 text-sm text-[var(--text-secondary)]">
          <p>
            OpenMechanic supports zero-lock-in shop payment links (Stripe, Square, Helcim, or counter terminal upon pickup).
          </p>
          <p className="font-semibold text-[var(--text-primary)] tabular-nums">
            Authorized Estimate Total: {formatCents(selectedFinancials.grandTotalCents)}
          </p>
          <a
            href={telHref}
            className="min-h-[48px] px-4 py-2.5 rounded-xl bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] font-semibold inline-flex items-center justify-center gap-2"
          >
            <Phone className="h-4 w-4" aria-hidden="true" />
            <span>Call {formatUsPhoneDisplay(shop.phone)} for Payment Link</span>
          </a>
        </div>
      </ModalSheet>

      {/* Enlarged Inspection Photo Preview Modal */}
      <ModalSheet
        open={Boolean(previewPhoto)}
        onClose={() => setPreviewPhoto(null)}
        title={previewPhoto?.label || 'Inspection Photo'}
        size="lg"
        footer={
          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              size="touch"
              onClick={() => setPreviewPhoto(null)}
            >
              Close
            </Button>
          </div>
        }
      >
        {previewPhoto && (
          <img
            src={previewPhoto.url}
            alt={previewPhoto.label}
            className="w-full max-h-[70dvh] object-contain rounded-lg bg-black"
          />
        )}
      </ModalSheet>
    </div>
  );
}
