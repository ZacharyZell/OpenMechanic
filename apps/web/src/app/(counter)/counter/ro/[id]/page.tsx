'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  PanelRightClose,
  PanelRightOpen,
  Printer,
  Receipt,
  RefreshCw,
  Tag,
} from 'lucide-react';
import type {
  AuthorizationChannel,
  JobOptionTier,
  LineItem,
  LineType,
  OldPartsReturnPref,
  PartCondition,
  RoLaneStatus,
  TeardownMeta,
} from '@openmechanic/contracts';
import { Badge, Button, Card, Input, ModalSheet } from '@/components/ui';
import {
  ApiConflictError,
  ApiError,
  apiFetch,
  campaignsApi,
  formatCents,
  getEventsStreamUrl,
  roApi,
  settingsApi,
  type CannedJobSummary,
  type CreateRevisionResponse,
  type CustomerApprovalPreviewDto,
  type InventoryItemSummary,
  type PromoCouponDto,
} from '@/lib/api-client';
import { formatUsPhoneDisplay } from '@/lib/display-labels';
import { copyToClipboard } from '@/lib/platform';
import { VehicleQuickSpecsCard } from '@/components/counter/VehicleQuickSpecsCard';
import { RoWarrantySubletSummary } from '@/components/counter/RoWarrantySubletSummary';
import { useCounterShell } from '@/components/counter/CounterShell';
import {
  ALL_DISPATCH_LANES,
  LANE_META,
  normalizeRoDetail,
  type NormalizedRoDetail,
} from '@/components/counter/ro-types';
import { RoGpStrip } from '@/components/counter/RoGpStrip';
import { RoBarLockBanner } from '@/components/counter/RoBarLockBanner';
import { RoLineItemGrid } from '@/components/counter/RoLineItemGrid';
import {
  RoRightSplitPane,
  type SplitPaneTab,
} from '@/components/counter/RoRightSplitPane';
import {
  ApprovalPreviewModal,
  ApprovalShareModal,
  FinalizeInvoiceModal,
} from '@/components/counter/RoModals';

export default function RoBuilderPage() {
  const params = useParams<{ id: string }>();
  const roId = params.id;
  const { setRoCommandContext, setSlashHandler, triggerExport } =
    useCounterShell();

  const [detail, setDetail] = useState<NormalizedRoDetail | null>(null);
  const [cannedJobs, setCannedJobs] = useState<CannedJobSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);

  const [selectedJobId, setSelectedJobId] = useState('');
  const [cannedPickerOpen, setCannedPickerOpen] = useState(false);
  const [splitPaneOpen, setSplitPaneOpen] = useState(true);
  const [splitTab, setSplitTab] = useState<SplitPaneTab>('parts');

  const [approvalModalOpen, setApprovalModalOpen] = useState(false);
  const [approvalPreviewOpen, setApprovalPreviewOpen] = useState(false);
  const [approvalPreviewLoading, setApprovalPreviewLoading] = useState(false);
  const [approvalPreviewData, setApprovalPreviewData] =
    useState<CustomerApprovalPreviewDto | null>(null);
  const [approvalCopyFlash, setApprovalCopyFlash] = useState<string | null>(null);
  const [latestRevisionResult, setLatestRevisionResult] =
    useState<CreateRevisionResponse | null>(null);
  const [finalizeModalOpen, setFinalizeModalOpen] = useState(false);
  const [promoModalOpen, setPromoModalOpen] = useState(false);
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [activePromos, setActivePromos] = useState<PromoCouponDto[]>([]);
  const [repairDataTemplate, setRepairDataTemplate] = useState<string | null>(
    null,
  );

  const loadRo = useCallback(
    async (silent = false) => {
      if (!roId) return;
      if (!silent) setLoading(true);
      setErrorMsg(null);
      try {
        const raw = await apiFetch<unknown>(`/v1/repair-orders/${roId}`);
        const normalized = normalizeRoDetail(raw);
        setDetail(normalized);
        setSelectedJobId((prev) => {
          if (prev && normalized.jobs.some((j) => j.id === prev)) return prev;
          return normalized.jobs[0]?.id ?? '';
        });
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError ? err.message : 'Unable to load Repair Order.',
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [roId],
  );

  useEffect(() => {
    void loadRo(false);
    roApi
      .listCannedJobs()
      .then((res) => setCannedJobs(res.canned_jobs))
      .catch(() => undefined);
    settingsApi
      .getSettings()
      .then((res) =>
        setRepairDataTemplate(res.shop.repair_data_url_template ?? null),
      )
      .catch(() => undefined);
    campaignsApi
      .listPromos()
      .then((res) => setActivePromos(res.promos.filter((p) => p.is_active)))
      .catch(() => undefined);
  }, [loadRo]);

  // Live SSE updates for portal approvals, DVI uploads, and parts receiving
  useEffect(() => {
    if (!roId || typeof EventSource === 'undefined') return;
    const source = new EventSource(getEventsStreamUrl(), {
      withCredentials: true,
    });
    const refreshIfMatch = () => {
      void loadRo(true);
    };
    source.addEventListener('ro.updated', refreshIfMatch);
    source.addEventListener('ro.lane_changed', refreshIfMatch);
    source.addEventListener('dvi.submitted', refreshIfMatch);
    source.addEventListener('dvi.media_synced', refreshIfMatch);
    source.addEventListener('portal.customer_authorized', refreshIfMatch);
    source.addEventListener('po.parts_received', refreshIfMatch);
    return () => source.close();
  }, [roId, loadRo]);

  const handleSendApproval = useCallback(
    async (teardownMeta?: TeardownMeta, copyLink = false) => {
      if (!detail) return;
      setBusy(true);
      setErrorMsg(null);
      try {
        const payload: Record<string, unknown> = {};
        if (teardownMeta) {
          payload.teardown_meta_jsonb = teardownMeta;
        }
        const res = await apiFetch<CreateRevisionResponse>(
          `/v1/repair-orders/${detail.ro.id}/revisions`,
          { method: 'POST', body: payload },
        );
        setLatestRevisionResult(res);
        if (copyLink && typeof window !== 'undefined' && res.portalPath) {
          await copyToClipboard(`${window.location.origin}${res.portalPath}`);
          setApprovalCopyFlash('Approval link copied to clipboard.');
          setTimeout(() => setApprovalCopyFlash(null), 3000);
        }
        setApprovalPreviewOpen(false);
        setApprovalModalOpen(true);
        await loadRo(true);
      } catch (err) {
        setErrorMsg(
          err instanceof ApiError
            ? err.message
            : 'Unable to send customer approval link.',
        );
      } finally {
        setBusy(false);
      }
    },
    [detail, loadRo],
  );

  const handleOpenApprovalPreview = useCallback(async () => {
    if (!detail) return;
    setApprovalPreviewOpen(true);
    setApprovalPreviewLoading(true);
    try {
      const preview = await roApi.getApprovalPreview(detail.ro.id);
      setApprovalPreviewData(preview);
    } catch {
      const custName =
        detail.customer.company_name ||
        [detail.customer.first_name, detail.customer.last_name]
          .filter(Boolean)
          .join(' ') ||
        'Customer';
      const vehLabel =
        [detail.vehicle.year, detail.vehicle.make, detail.vehicle.model]
          .filter(Boolean)
          .join(' ') || 'Vehicle';
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const latestRev = detail.revisions[0];
      setApprovalPreviewData({
        ro_id: detail.ro.id,
        ro_number: detail.ro.ro_number,
        ro_revision_id: latestRev?.id ?? detail.ro.id,
        revision_number: (latestRev?.revision_number ?? 0) + 1,
        customer_name: custName,
        recipient_phone: detail.customer.phone_e164,
        recipient_email: detail.customer.email,
        magic_link_url: `${origin}${latestRevisionResult?.portalPath ?? '/approve/preview'}`,
        sms_preview_text: `RO #${detail.ro.ro_number} (${vehLabel}) estimate for ${formatCents(detail.financials.grand_total_cents)} is ready for your review & approval.`,
        parts_subtotal_cents: detail.financials.parts_subtotal_cents,
        labor_subtotal_cents: detail.financials.labor_subtotal_cents,
        fees_subtotal_cents:
          detail.financials.sublet_subtotal_cents +
          detail.financials.fees_subtotal_cents,
        discount_cents: detail.financials.discount_cents,
        tax_cents: detail.financials.tax_cents,
        grand_total_cents: detail.financials.grand_total_cents,
        job_count: detail.jobs.length,
      });
    } finally {
      setApprovalPreviewLoading(false);
    }
  }, [detail, latestRevisionResult?.portalPath]);

  const handleCopyApprovalLink = useCallback(async () => {
    if (!detail) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await roApi.reissueApprovalLink(detail.ro.id);
      const url = res.magic_link_url;
      await copyToClipboard(url);
      setApprovalCopyFlash('Approval link copied to clipboard.');
      setTimeout(() => setApprovalCopyFlash(null), 3000);
      const pathOnly = url.startsWith('http')
        ? new URL(url).pathname
        : url;
      const matchedRev = detail.revisions.find((r) => r.id === res.ro_revision_id);
      if (matchedRev) {
        setLatestRevisionResult({
          revision: matchedRev,
          portalPath: pathOnly,
          portalToken: pathOnly.split('/').pop() ?? '',
          smsShareUri: `sms:?body=${encodeURIComponent(res.sms_preview_text)}`,
        });
      }
    } catch {
      await handleSendApproval(undefined, true);
    } finally {
      setBusy(false);
    }
  }, [detail, handleSendApproval]);

  const handlePreviewCustomer = useCallback(async () => {
    if (!detail) return;
    setBusy(true);
    try {
      const res = await roApi.reissueApprovalLink(detail.ro.id);
      if (typeof window !== 'undefined') {
        window.open(res.magic_link_url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      if (latestRevisionResult?.portalPath && typeof window !== 'undefined') {
        window.open(
          latestRevisionResult.portalPath,
          '_blank',
          'noopener,noreferrer',
        );
      } else {
        await handleSendApproval(undefined, false);
      }
    } finally {
      setBusy(false);
    }
  }, [detail, latestRevisionResult?.portalPath, handleSendApproval]);

  // Register Scoped RO Context & `/` shortcut with CounterShell
  useEffect(() => {
    if (!detail) {
      setRoCommandContext(null);
      setSlashHandler(null);
      return;
    }
    const vehLabel =
      [detail.vehicle.year, detail.vehicle.make, detail.vehicle.model]
        .filter(Boolean)
        .join(' ') || 'Vehicle';

    setSlashHandler(() => setCannedPickerOpen(true));
    setRoCommandContext({
      roId: detail.ro.id,
      roNumber: detail.ro.ro_number,
      vehicleLabel: vehLabel,
      onInsertCannedJob: () => setCannedPickerOpen(true),
      onOpenPartsLookup: () => {
        setSplitPaneOpen(true);
        setSplitTab('parts');
      },
      onOpenRepairInfo: () => {
        setSplitPaneOpen(true);
        setSplitTab('repair');
      },
      onOpenDviEvidence: () => {
        setSplitPaneOpen(true);
        setSplitTab('dvi');
      },
      onSendApproval: () => void handleSendApproval(),
      onOpenFinalize: () => setFinalizeModalOpen(true),
    });

    return () => {
      setRoCommandContext(null);
      setSlashHandler(null);
    };
  }, [detail, handleSendApproval, setRoCommandContext, setSlashHandler]);

  async function runRoMutation(fn: () => Promise<unknown>) {
    setBusy(true);
    setErrorMsg(null);
    setConflictBanner(null);
    try {
      const raw = await fn();
      if (raw && typeof raw === 'object' && ('repair_order' in raw || 'ro' in raw)) {
        const normalized = normalizeRoDetail(raw);
        setDetail(normalized);
        setSelectedJobId((prev) =>
          prev && normalized.jobs.some((j) => j.id === prev)
            ? prev
            : (normalized.jobs[0]?.id ?? ''),
        );
      } else {
        await loadRo(true);
      }
    } catch (err) {
      if (err instanceof ApiConflictError) {
        setConflictBanner(
          'Optimistic lock conflict (409): Another user or bay tablet modified this RO. Reloaded latest server state.',
        );
        await loadRo(true);
      } else if (err instanceof ApiError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Operation failed.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleLaneChange(nextLane: RoLaneStatus) {
    if (!detail || nextLane === detail.ro.lane_status) return;
    await runRoMutation(() =>
      roApi.update(detail.ro.id, {
        expected_version: detail.ro.version,
        lane_status: nextLane,
      }),
    );
  }

  async function handleToggleTeardown(enabled: boolean, meta: TeardownMeta) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.update(detail.ro.id, {
        expected_version: detail.ro.version,
        is_teardown: enabled,
        teardown_meta_jsonb: meta,
      }),
    );
  }

  async function handleSaveTeardownMeta(meta: TeardownMeta) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.update(detail.ro.id, {
        expected_version: detail.ro.version,
        teardown_meta_jsonb: meta,
      }),
    );
  }

  async function handleRecordManualAuth(input: {
    ro_revision_id: string;
    channel: AuthorizationChannel;
    authorizer_name: string;
    authorizer_contact: string;
    old_parts_return_ack: OldPartsReturnPref;
  }) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.recordManualAuthorization(detail.ro.id, input),
    );
  }

  async function handleApplyPromoCode(codeOverride?: string) {
    if (!detail) return;
    const code = (codeOverride ?? promoCodeInput).trim().toUpperCase();
    if (!code) {
      setErrorMsg('Enter a promo coupon code.');
      return;
    }
    await runRoMutation(async () => {
      const res = await roApi.applyPromo(detail.ro.id, {
        promo_code: code,
        job_id: selectedJobId || detail.jobs[0]?.id,
        expected_version: detail.ro.version,
      });
      setPromoModalOpen(false);
      return res;
    });
  }

  async function handleCreateJob(input: {
    title: string;
    option_tier: JobOptionTier;
  }) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.createJob(detail.ro.id, {
        title: input.title,
        option_tier: input.option_tier,
      }),
    );
  }

  async function handleApplyCannedJob(
    cannedJobId: string,
    optionTier: JobOptionTier,
  ) {
    if (!detail) return;
    await runRoMutation(() =>
      apiFetch(`/v1/repair-orders/${detail.ro.id}/apply-canned-job`, {
        method: 'POST',
        body: {
          expected_version: detail.ro.version,
          canned_job_id: cannedJobId,
          option_tier: optionTier,
        },
      }),
    );
  }

  async function handleAddLineItem(input: {
    job_id: string;
    line_type: LineType;
    part_condition: PartCondition;
    description: string;
    sku?: string | null;
    qty: number;
    billed_hours: number;
    unit_cost_cents: number;
    unit_price_cents?: number;
    core_price_cents?: number;
  }) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.addLineItem(detail.ro.id, {
        ...input,
        expected_version: detail.ro.version,
      }),
    );
  }

  async function handleUpdateLineItem(
    lineItem: LineItem,
    patch: Record<string, unknown>,
  ) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.updateLineItem(detail.ro.id, lineItem.id, {
        ...patch,
        expected_version: lineItem.version,
        ro_expected_version: detail.ro.version,
      }),
    );
  }

  async function handleDeleteLineItem(lineItem: LineItem) {
    if (!detail) return;
    await runRoMutation(() =>
      apiFetch(
        `/v1/repair-orders/${detail.ro.id}/line-items/${lineItem.id}?expected_version=${lineItem.version}`,
        { method: 'DELETE' },
      ),
    );
  }

  async function handleAddPartFromLookup(item: InventoryItemSummary) {
    if (!detail || !selectedJobId) return;
    await handleAddLineItem({
      job_id: selectedJobId,
      line_type: 'PART',
      part_condition: 'OEM',
      description: item.description,
      sku: item.sku,
      qty: 1,
      billed_hours: 0,
      unit_cost_cents: item.avg_cost_cents,
      unit_price_cents: item.default_retail_cents,
      core_price_cents: item.default_core_cents,
    });
  }

  async function handleCreateJobFromFinding(
    title: string,
    description: string | null,
  ) {
    if (!detail) return;
    await runRoMutation(() =>
      roApi.createJob(detail.ro.id, {
        title,
        customer_description: description,
      }),
    );
  }

  if (loading && !detail) {
    return (
      <div className="flex flex-col gap-3">
        <div className="h-16 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse" />
        <div className="h-24 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse" />
        <div className="h-64 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse" />
      </div>
    );
  }

  if (!detail) {
    return (
      <Card density="compact" padding="lg">
        <p className="text-sm font-semibold text-[var(--urgent-fg)]">
          {errorMsg ?? 'Repair Order not found.'}
        </p>
        <div className="mt-3">
          <Link href="/counter">
            <Button variant="secondary" size="md">
              ← Back to Dispatch Board
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  const { ro, customer, vehicle } = detail;
  const customerLabel =
    customer.company_name ||
    [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
    'Customer';
  const vehicleLabel =
    [vehicle.year, vehicle.make, vehicle.model, vehicle.trim]
      .filter(Boolean)
      .join(' ') || 'Vehicle';

  return (
    <div className="flex flex-col gap-3 min-w-0 w-full max-w-full">
      {/* RO Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Link
            href="/counter"
            aria-label="Back to Dispatch Board"
            className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)]"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Link>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base sm:text-lg font-bold text-[var(--text-primary)]">
                <span className="mono-code">RO #{ro.ro_number}</span> · {vehicleLabel}
              </h1>
              {ro.is_waiter && (
                <Badge variant="monitor" solid>
                  WAITER
                </Badge>
              )}
              {ro.key_tag && (
                <Badge variant="outline" mono>
                  Tag {ro.key_tag}
                </Badge>
              )}
              <Badge variant={LANE_META[ro.lane_status].badgeVariant}>
                {LANE_META[ro.lane_status].label}
              </Badge>
            </div>
            <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <span>{customerLabel}</span>
              {customer.phone_e164 && (
                <span className="mono-code">
                  {formatUsPhoneDisplay(customer.phone_e164)}
                </span>
              )}
              {vehicle.vin && <span className="mono-code">VIN {vehicle.vin}</span>}
              {ro.odometer_in !== null && (
                <span className="tabular-nums">
                  Odo In: {ro.odometer_in.toLocaleString()} {vehicle.odometer_unit}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={ro.lane_status}
            disabled={busy}
            aria-label="RO Workflow Lane"
            onChange={(e) => void handleLaneChange(e.target.value as RoLaneStatus)}
            data-testid="ro-lane-select"
            className="min-h-[34px] px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-xs font-semibold"
          >
            {ALL_DISPATCH_LANES.map((lane) => (
              <option key={lane} value={lane}>
                {LANE_META[lane].label}
              </option>
            ))}
          </select>

          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => void loadRo(true)}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Sync
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="compact"
            onClick={() => setSplitPaneOpen((prev) => !prev)}
            leftIcon={
              splitPaneOpen ? (
                <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
              )
            }
          >
            {splitPaneOpen ? 'Hide Tools' : 'Show Parts / Info'}
          </Button>

          <Link
            href={`/counter/ro/${ro.id}/print`}
            data-testid="ro-print-link"
          >
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Print / PDF
            </Button>
          </Link>

          <Link
            href={`/counter/ro/${ro.id}/stickers`}
            data-testid="ro-stickers-link"
          >
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leftIcon={<Tag className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Oil Sticker
            </Button>
          </Link>

          <Link
            href={`/counter/ro/${ro.id}/sticker`}
            data-testid="ro-sticker-2x2-link"
          >
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leftIcon={<Tag className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              2x2 Sticker
            </Button>
          </Link>

          <Link
            href={`/counter/ro/${ro.id}/receipt`}
            data-testid="ro-receipt-80mm-link"
          >
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leftIcon={<Printer className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              80mm Receipt
            </Button>
          </Link>

          <Link
            href={`/counter/repair-info?${new URLSearchParams({
              ro_id: ro.id,
              ...(vehicle.year ? { year: String(vehicle.year) } : {}),
              ...(vehicle.make ? { make: vehicle.make } : {}),
              ...(vehicle.model ? { model: vehicle.model } : {}),
              ...(vehicle.engine ? { engine: vehicle.engine } : {}),
            }).toString()}`}
            data-testid="ro-repair-info-link"
          >
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leftIcon={<BookOpen className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Repair Info
            </Button>
          </Link>

          <Button
            type="button"
            variant={detail.promo_coupon_id ? 'pass' : 'secondary'}
            size="compact"
            disabled={
              busy ||
              Boolean(detail.promo_coupon_id) ||
              ['INVOICED', 'CLOSED', 'VOIDED'].includes(ro.lane_status)
            }
            onClick={() => {
              setPromoCodeInput(
                (prev) => prev || detail.booked_promo_code || '',
              );
              setPromoModalOpen(true);
            }}
            leftIcon={<Tag className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="ro-apply-promo-btn"
          >
            {detail.promo_coupon_id
              ? `Promo: ${detail.applied_promo?.code ?? 'Applied'}`
              : detail.booked_promo_code
                ? `Apply ${detail.booked_promo_code}`
                : 'Apply Promo'}
          </Button>

          <Button
            type="button"
            variant="primary"
            size="compact"
            onClick={() => setFinalizeModalOpen(true)}
            leftIcon={<Receipt className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="open-finalize-invoice"
          >
            {detail.invoices.some((i) => i.status !== 'VOIDED')
              ? 'Invoice & Payments'
              : 'Finalize Invoice'}
          </Button>
        </div>
      </div>

      {/* Z1-GP-STRIP: Sticky GP% & Totals Strip */}
      <RoGpStrip financials={detail.financials} />

      {/* Z33: 4-Step Guided Repair Order Stepper */}
      {(() => {
        const totalLineItems = detail.jobs.reduce(
          (sum, j) => sum + (j.line_items?.length ?? 0),
          0,
        );
        const hasAuthorizedRev = Boolean(
          detail.revisions.some((r) => r.status === 'AUTHORIZED') ||
            detail.authorizations.length > 0,
        );
        const hasInvoice = detail.invoices.some((i) => i.status !== 'VOIDED');
        const hasDviSubmitted = detail.inspection?.status === 'SUBMITTED';

        let activeStep = 1;
        if (
          ro.lane_status === 'READY_PICKUP' ||
          ro.lane_status === 'CLOSED' ||
          ro.lane_status === 'IN_BAY' ||
          ro.lane_status === 'QC_ROAD_TEST' ||
          hasInvoice ||
          hasAuthorizedRev
        ) {
          activeStep = 4;
        } else if (
          ro.lane_status === 'AWAITING_AUTH' ||
          totalLineItems > 0
        ) {
          activeStep = 3;
        } else if (ro.lane_status === 'INSPECTION' || hasDviSubmitted) {
          activeStep = 2;
        }

        const steps = [
          { num: 1, title: '1. Check-In & Inspect' },
          { num: 2, title: '2. Build Estimate' },
          { num: 3, title: '3. Customer Approval' },
          { num: 4, title: '4. Collect Payment & Print' },
        ];

        const nextBanner =
          activeStep === 1
            ? {
                hint: 'Review the vehicle inspection findings or start adding repair items.',
                cta: 'Open Inspection Findings',
                onClick: () => {
                  setSplitPaneOpen(true);
                  setSplitTab('dvi');
                },
              }
            : activeStep === 2
              ? {
                  hint: 'Add parts, labor, or canned services to build the customer estimate.',
                  cta: 'Add Standard Service',
                  onClick: () => setCannedPickerOpen(true),
                }
              : activeStep === 3
                ? ro.lane_status === 'AWAITING_AUTH'
                  ? {
                      hint: 'Estimate link sent and waiting on customer authorization.',
                      cta: 'Copy Approval Link',
                      onClick: () => void handleCopyApprovalLink(),
                      secondaryCta: {
                        label: 'Preview as Customer',
                        onClick: () => void handlePreviewCustomer(),
                      },
                    }
                  : {
                      hint: 'Review totals and SMS preview, then send the 1-tap approval link to the customer.',
                      cta: 'Review & Send Approval',
                      onClick: () => void handleOpenApprovalPreview(),
                    }
                : {
                    hint: hasInvoice
                      ? 'Invoice recorded. Print the final customer receipt or record another payment.'
                      : 'Customer approved! Finalize invoice, record payment, or print the final bill.',
                    cta: hasInvoice ? 'Open Payments & Receipt' : 'Collect Payment & Finalize',
                    onClick: () => setFinalizeModalOpen(true),
                  };

        return (
          <Card
            density="compact"
            padding="sm"
            data-testid="z33-ro-guided-stepper"
            className="min-w-0 w-full max-w-full flex flex-col gap-2.5 border border-[var(--border-strong)] bg-[var(--bg-surface)]"
          >
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              {steps.map((s) => {
                const isDone = s.num < activeStep || (s.num === 4 && hasInvoice);
                const isCurrent = s.num === activeStep && !(s.num === 4 && hasInvoice);
                return (
                  <div
                    key={s.num}
                    className={[
                      'rounded-md border px-2.5 py-1.5 text-xs font-bold flex items-center gap-1.5',
                      isDone
                        ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                        : isCurrent
                          ? 'border-2 border-[var(--accent-solid)] bg-[var(--bg-canvas)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]',
                    ].join(' ')}
                  >
                    {isDone && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{s.title}</span>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--bg-surface-alt)] px-3 py-2 border border-[var(--border-subtle)]">
              <div className="text-xs text-[var(--text-primary)]">
                <strong className="text-[var(--accent-primary)]">
                  Next Step:
                </strong>{' '}
                {nextBanner.hint}
                {approvalCopyFlash && (
                  <span className="ml-2 font-bold text-[var(--pass-fg)]">
                    · {approvalCopyFlash}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {'secondaryCta' in nextBanner && nextBanner.secondaryCta && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="compact"
                    disabled={busy}
                    onClick={nextBanner.secondaryCta.onClick}
                    data-testid="ro-guided-preview-customer-cta"
                  >
                    {nextBanner.secondaryCta.label}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  disabled={busy}
                  onClick={nextBanner.onClick}
                  data-testid="ro-guided-next-cta"
                >
                  {nextBanner.cta}
                </Button>
              </div>
            </div>
          </Card>
        );
      })()}

      {/* Optimistic Conflict / API Error Banners */}
      {conflictBanner && (
        <div
          role="alert"
          className="rounded-lg border-2 border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2"
        >
          <span>{conflictBanner}</span>
          <button
            type="button"
            onClick={() => setConflictBanner(null)}
            className="underline text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          data-testid="ro-error-banner"
          className="rounded-lg border-2 border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)] px-3.5 py-2 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="underline text-xs cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Z3-BAR-LOCK: BAR Revision Lock & Delta Banner + Teardown Panel */}
      <RoBarLockBanner
        detail={detail}
        busy={busy}
        onToggleTeardown={handleToggleTeardown}
        onSaveTeardownMeta={handleSaveTeardownMeta}
        onSendApproval={(tm) => handleSendApproval(tm, false)}
        onCopyApprovalLink={handleCopyApprovalLink}
        onPreviewCustomer={handlePreviewCustomer}
        onRecordManualAuth={handleRecordManualAuth}
      />

      {/* Main Split Workspace: 60% Left RO Grid / 40% Right Parts + Repair Info + DVI */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0 w-full max-w-full">
        <div
          className={
            splitPaneOpen
              ? 'lg:col-span-7 min-w-0 w-full max-w-full'
              : 'lg:col-span-12 min-w-0 w-full max-w-full'
          }
        >
          <RoLineItemGrid
            detail={detail}
            cannedJobs={cannedJobs}
            cannedPickerOpen={cannedPickerOpen}
            onSetCannedPickerOpen={setCannedPickerOpen}
            selectedJobId={selectedJobId}
            onSelectJobId={setSelectedJobId}
            busy={busy}
            onCreateJob={handleCreateJob}
            onApplyCannedJob={handleApplyCannedJob}
            onAddLineItem={handleAddLineItem}
            onUpdateLineItem={handleUpdateLineItem}
            onDeleteLineItem={handleDeleteLineItem}
          />
          <div className="mt-4 flex flex-col gap-4 min-w-0 w-full max-w-full">
            <RoWarrantySubletSummary
              roId={detail.ro.id}
              activeInvoice={detail.invoices.find((i) => i.status !== 'VOIDED') ?? null}
              onRefreshRo={() => loadRo(true)}
            />
            <VehicleQuickSpecsCard
              year={vehicle.year}
              make={vehicle.make}
              model={vehicle.model}
              engine={vehicle.engine}
              vin={vehicle.vin}
              repairLinks={detail.repair_links}
              repairDataUrlTemplate={repairDataTemplate}
              compact
            />
          </div>
        </div>

        {splitPaneOpen && (
          <div className="lg:col-span-5 min-w-0 w-full max-w-full">
            <RoRightSplitPane
              detail={detail}
              activeTab={splitTab}
              onTabChange={setSplitTab}
              selectedJobId={selectedJobId}
              onAddPartToJob={handleAddPartFromLookup}
              onAddLaborToJob={async (hours, title) => {
                if (!selectedJobId) return;
                await handleAddLineItem({
                  job_id: selectedJobId,
                  line_type: 'REPAIR_LABOR',
                  part_condition: 'OEM',
                  description: title,
                  qty: 1,
                  billed_hours: hours,
                  unit_cost_cents: 0,
                });
              }}
              onCreateJobFromFinding={handleCreateJobFromFinding}
            />
          </div>
        )}
      </div>

      {/* Preview & Send Customer Approval Modal */}
      <ApprovalPreviewModal
        open={approvalPreviewOpen}
        onClose={() => setApprovalPreviewOpen(false)}
        loading={approvalPreviewLoading}
        sending={busy}
        preview={approvalPreviewData}
        onConfirmSendAndCopy={() =>
          handleSendApproval(
            ro.is_teardown ? ro.teardown_meta_jsonb ?? undefined : undefined,
            true,
          )
        }
      />

      {/* Send Customer Approval Modal */}
      <ApprovalShareModal
        open={approvalModalOpen}
        onClose={() => setApprovalModalOpen(false)}
        revisionResult={latestRevisionResult}
        roNumber={ro.ro_number}
        vehicleLabel={vehicleLabel}
        customerPhone={customer.phone_e164}
      />

      {/* Finalize Invoice & Split-Tender Payment Modal */}
      <FinalizeInvoiceModal
        open={finalizeModalOpen}
        onClose={() => setFinalizeModalOpen(false)}
        detail={detail}
        onRefreshRo={() => loadRo(true)}
        onDownloadExport={triggerExport}
      />

      {/* V1.10 Apply Promo Coupon Modal */}
      <ModalSheet
        open={promoModalOpen}
        onClose={() => setPromoModalOpen(false)}
        title={`Apply Promo Coupon · RO #${ro.ro_number}`}
        description="Applies one trackable shop special discount line (BigInt tax-scoped) and logs campaign ROI attribution."
        size="sm"
      >
        <div data-testid="apply-promo-modal" className="flex flex-col gap-3">
          {detail.booked_promo_code && (
            <div className="rounded-lg border border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] px-3 py-2 text-xs flex items-center justify-between gap-2">
              <span>
                Customer booked with promo:{' '}
                <strong className="mono-code">{detail.booked_promo_code}</strong>
              </span>
              <Button
                type="button"
                variant="primary"
                size="compact"
                loading={busy}
                onClick={() => void handleApplyPromoCode(detail.booked_promo_code!)}
              >
                Apply {detail.booked_promo_code}
              </Button>
            </div>
          )}

          {activePromos.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="text-xs font-bold uppercase text-[var(--text-muted)]">
                Active Shop Coupons
              </div>
              <div className="flex flex-wrap gap-1.5">
                {activePromos.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPromoCodeInput(p.code)}
                    data-testid={`ro-promo-chip-${p.code}`}
                    className={[
                      'min-h-[34px] px-2.5 rounded-md border text-xs font-semibold cursor-pointer flex items-center gap-1.5',
                      promoCodeInput.trim().toUpperCase() === p.code
                        ? 'border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]',
                    ].join(' ')}
                  >
                    <span className="mono-code font-bold">{p.code}</span>
                    <span className="text-xs text-[var(--text-secondary)]">
                      {p.discount_type === 'FIXED_CENTS'
                        ? `${formatCents(p.discount_value)} off`
                        : `${(p.discount_value / 100).toFixed(0)}% off`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <Input
            label="Promo Code"
            mono
            value={promoCodeInput}
            onChange={(e) => setPromoCodeInput(e.target.value.toUpperCase())}
            placeholder="BRAKE25"
            data-testid="apply-promo-code-input"
          />

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setPromoModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              size="compact"
              loading={busy}
              onClick={() => void handleApplyPromoCode()}
              data-testid="apply-promo-confirm-btn"
            >
              Apply Coupon to RO
            </Button>
          </div>
        </div>
      </ModalSheet>
    </div>
  );
}
