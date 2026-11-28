'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Megaphone,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Tag,
  TrendingUp,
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
import {
  ApiError,
  campaignsApi,
  formatCents,
  generateIdempotencyKey,
  type AutomationRuleDto,
  type AutomationRuleType,
  type AutomationRunSummary,
  type CampaignChannel,
  type CampaignDeliveryDto,
  type CampaignDto,
  type CampaignReachabilityPreview,
  type CampaignRoiSummaryDTO,
  type CampaignSegmentType,
  type PromoAppliesToScope,
  type PromoCouponDto,
  type PromoDiscountType,
} from '@/lib/api-client';

const SEGMENT_OPTIONS: Array<{ value: CampaignSegmentType; label: string }> = [
  { value: 'ALL_OPTED_IN', label: 'All Opted-In Customers' },
  { value: 'DECLINED_WORK', label: 'Previously Declined Work' },
  { value: 'DUE_OIL_SERVICE', label: 'Oil Service Due' },
  { value: 'INACTIVE_180D', label: 'Inactive 180+ Days (Win-Back)' },
  { value: 'VEHICLE_MAKE', label: 'Specific Vehicle Make' },
  { value: 'FLEET_ACCOUNTS', label: 'Fleet Accounts' },
  { value: 'RETAIL_ONLY', label: 'Retail Customers Only' },
];

export default function CampaignsAndRetentionPage() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [roi, setRoi] = useState<CampaignRoiSummaryDTO | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignDto[]>([]);
  const [promos, setPromos] = useState<PromoCouponDto[]>([]);
  const [rules, setRules] = useState<AutomationRuleDto[]>([]);
  const [lastRunSummary, setLastRunSummary] =
    useState<AutomationRunSummary | null>(null);
  const [lastDeliveries, setLastDeliveries] = useState<CampaignDeliveryDto[]>(
    [],
  );

  // Promo Creator
  const [promoCode, setPromoCode] = useState('');
  const [promoTitle, setPromoTitle] = useState('');
  const [promoDesc, setPromoDesc] = useState('');
  const [promoType, setPromoType] = useState<PromoDiscountType>('FIXED_CENTS');
  const [promoValueInput, setPromoValueInput] = useState('25');
  const [promoMinSpendDollars, setPromoMinSpendDollars] = useState('150');
  const [promoScope, setPromoScope] = useState<PromoAppliesToScope>('ALL');
  const [promoStorefront, setPromoStorefront] = useState(true);

  // Campaign Launcher
  const [campName, setCampName] = useState('');
  const [campChannel, setCampChannel] = useState<CampaignChannel>('SMS');
  const [campSegment, setCampSegment] =
    useState<CampaignSegmentType>('ALL_OPTED_IN');
  const [campMakeFilter, setCampMakeFilter] = useState('');
  const [campPromoId, setCampPromoId] = useState('');
  const [campSubject, setCampSubject] = useState('');
  const [campBody, setCampBody] = useState(
    'Hi {{first_name}}, it is time for a quick safety & brake inspection at {{shop_name}}. Use code {{promo_code}} when booking!',
  );
  const [audiencePreview, setAudiencePreview] =
    useState<CampaignReachabilityPreview | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [campRes, promoRes, autoRes] = await Promise.all([
        campaignsApi.listCampaigns(),
        campaignsApi.listPromos(),
        campaignsApi.listAutomations(),
      ]);
      setCampaigns(campRes.campaigns);
      setRoi(campRes.roi);
      setPromos(promoRes.promos);
      setRules(autoRes.rules);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Unable to load Campaigns & Promotions hub.',
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  async function handleCreatePromo(e: React.FormEvent) {
    e.preventDefault();
    if (!promoCode.trim() || !promoTitle.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const parsedVal = Number.parseFloat(promoValueInput) || 0;
      const discountValue =
        promoType === 'FIXED_CENTS'
          ? Math.max(100, Math.round(parsedVal * 100))
          : Math.max(100, Math.min(10_000, Math.round(parsedVal * 100)));
      const minCents = Math.max(
        0,
        Math.round((Number.parseFloat(promoMinSpendDollars) || 0) * 100),
      );
      const res = await campaignsApi.createPromo({
        code: promoCode.trim().toUpperCase(),
        title: promoTitle.trim(),
        description: promoDesc.trim() || null,
        discount_type: promoType,
        discount_value: discountValue,
        min_ro_subtotal_cents: minCents,
        applies_to_scope: promoScope,
        show_on_storefront: promoStorefront,
        is_active: true,
      });
      setPromoCode('');
      setPromoTitle('');
      setPromoDesc('');
      await loadAll(true);
      setSuccessMsg(`Created promo coupon ${res.promo.code}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to create coupon.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePromo(
    promo: PromoCouponDto,
    patch: { is_active?: boolean; show_on_storefront?: boolean },
  ) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await campaignsApi.updatePromo(promo.id, patch);
      await loadAll(true);
      setSuccessMsg(`Updated coupon ${promo.code}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update coupon.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleRule(rule: AutomationRuleDto) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await campaignsApi.updateAutomation(rule.rule_type as AutomationRuleType, {
        is_enabled: !rule.is_enabled,
      });
      await loadAll(true);
      setSuccessMsg(
        `${rule.name} ${!rule.is_enabled ? 'enabled' : 'paused'}.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to update automation rule.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateRuleTemplate(
    rule: AutomationRuleDto,
    promoCouponId: string | null,
  ) {
    setBusy(true);
    setErrorMsg(null);
    try {
      await campaignsApi.updateAutomation(rule.rule_type as AutomationRuleType, {
        promo_coupon_id: promoCouponId,
      });
      await loadAll(true);
      setSuccessMsg(`Updated offer for ${rule.name}.`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to update rule offer.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAutomations() {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const summary = await campaignsApi.runAutomations();
      setLastRunSummary(summary);
      setLastDeliveries(summary.deliveries);
      await loadAll(true);
      setSuccessMsg(
        `Automation run complete: ${summary.sent_count} sent, ${summary.deferred_count} deferred (quiet hours), ${summary.skipped_count} skipped.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to run automations.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePreviewAudience() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const preview = await campaignsApi.previewAudience({
        segment_type: campSegment,
        channel: campChannel,
        segment_filter_jsonb:
          campSegment === 'VEHICLE_MAKE' && campMakeFilter.trim()
            ? { make: campMakeFilter.trim() }
            : {},
      });
      setAudiencePreview(preview);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : 'Failed to preview segment audience.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAndMaybeSend(sendImmediately: boolean) {
    if (!campName.trim() || !campBody.trim()) {
      setErrorMsg('Enter campaign name and message copy.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const created = await campaignsApi.createCampaign({
        name: campName.trim(),
        channel: campChannel,
        segment_type: campSegment,
        segment_filter_jsonb:
          campSegment === 'VEHICLE_MAKE' && campMakeFilter.trim()
            ? { make: campMakeFilter.trim() }
            : {},
        subject_line:
          campChannel === 'EMAIL' ? campSubject.trim() || campName.trim() : null,
        message_body: campBody.trim(),
        promo_coupon_id: campPromoId || null,
      });

      if (sendImmediately) {
        const sendRes = await campaignsApi.sendCampaign(
          created.campaign.id,
          generateIdempotencyKey(),
        );
        setLastDeliveries(sendRes.deliveries);
        setSuccessMsg(
          `Campaign "${sendRes.campaign.name}" processed (${sendRes.campaign.status}: ${sendRes.campaign.sent_count} sent, ${sendRes.campaign.suppressed_count} suppressed).`,
        );
      } else {
        setSuccessMsg(`Saved draft campaign "${created.campaign.name}".`);
      }

      setCampName('');
      await loadAll(true);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to create campaign.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSendExisting(campaignId: string) {
    setBusy(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await campaignsApi.sendCampaign(
        campaignId,
        generateIdempotencyKey(),
      );
      setLastDeliveries(res.deliveries);
      await loadAll(true);
      setSuccessMsg(
        `Campaign "${res.campaign.name}" status: ${res.campaign.status} (${res.campaign.sent_count} sent).`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : 'Failed to send campaign.',
      );
    } finally {
      setBusy(false);
    }
  }

  const totalPromoRedemptions =
    roi?.promo_redemptions ??
    promos.reduce((sum, p) => sum + p.redemption_count, 0);

  return (
    <div
      data-testid="z48-campaigns-hub"
      className="flex flex-col gap-4 min-w-0 overflow-x-clip"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Megaphone
              className="h-5 w-5 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Specials, Retention Automations &amp; Campaigns</span>
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Track closed-RO revenue attribution, configure TCPA/CAN-SPAM safe
            lifecycle rules, publish storefront coupons, and send segmented
            offers.
          </p>
        </div>

        <Button
          type="button"
          variant="secondary"
          size="compact"
          loading={loading}
          onClick={() => void loadAll(false)}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Refresh
        </Button>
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
        <Badge variant="pass" size="md">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>{successMsg}</span>
        </Badge>
      )}

      {/* Closed-RO Attribution ROI Strip */}
      <div
        data-testid="campaigns-roi-strip"
        className="grid grid-cols-2 lg:grid-cols-4 gap-3"
      >
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Messages Sent
          </div>
          <div className="text-xl font-bold tabular-nums text-[var(--text-primary)] mt-1">
            {roi?.sent_count ?? 0}
          </div>
        </Card>
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Promo Redemptions
          </div>
          <div className="text-xl font-bold tabular-nums text-[var(--accent-primary)] mt-1">
            {totalPromoRedemptions}
          </div>
        </Card>
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)]">
            Attributed Closed ROs
          </div>
          <div className="text-xl font-bold tabular-nums text-[var(--pass-fg)] mt-1">
            {roi?.attributed_ro_count ?? 0}
          </div>
        </Card>
        <Card density="compact" padding="md">
          <div className="text-[11px] font-semibold uppercase text-[var(--text-muted)] flex items-center gap-1">
            <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Attributed Revenue</span>
          </div>
          <div
            data-testid="campaigns-attributed-revenue"
            className="text-xl font-bold tabular-nums text-[var(--pass-fg)] mt-1"
          >
            {formatCents(roi?.attributed_gross_revenue_cents ?? 0)}
          </div>
          {roi && (
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              Discounts: {formatCents(roi.attributed_discount_cents)} · Conv:{' '}
              {(roi.conversion_rate_bps / 100).toFixed(1)}%
            </div>
          )}
        </Card>
      </div>

      {/* Automated Lifecycle Rules */}
      <Card
        density="compact"
        padding="md"
        data-testid="campaigns-automations-section"
        className="flex flex-col gap-3"
      >
        <CardHeader className="mb-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Sparkles
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>Automated Lifecycle Retention Rules</span>
            </CardTitle>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Marketing automations strictly require explicit marketing opt-in,
              respect shop-local quiet hours (08:00–20:00), and enforce a 14-day
              frequency cap.
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            size="compact"
            loading={busy}
            onClick={() => void handleRunAutomations()}
            leftIcon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
            data-testid="run-automations-btn"
          >
            Run Eligible Rules Now
          </Button>
        </CardHeader>

        {lastRunSummary && (
          <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] px-3 py-2 text-xs tabular-nums flex flex-wrap gap-3">
            <span>Sent: <strong>{lastRunSummary.sent_count}</strong></span>
            <span>Deferred (Quiet Hours): <strong>{lastRunSummary.deferred_count}</strong></span>
            <span>Skipped (Opt-Out/Cap): <strong>{lastRunSummary.skipped_count}</strong></span>
            <span>Failed: <strong>{lastRunSummary.failed_count}</strong></span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {rules.map((rule) => {
            const isTransactional =
              rule.rule_type === 'APPT_REMINDER_48H' ||
              rule.rule_type === 'APPT_REMINDER_2H' ||
              (rule.rule_type === 'POST_VISIT_REVIEW' && !rule.promo_coupon_id);
            return (
              <div
                key={rule.id}
                data-testid={`automation-rule-${rule.rule_type}`}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-[var(--text-primary)]">
                      {rule.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Channel: {rule.channel} · Sent: {rule.sent_total ?? 0}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-pressed={rule.is_enabled}
                    onClick={() => void handleToggleRule(rule)}
                    data-testid={`toggle-rule-${rule.rule_type}`}
                    className={[
                      'min-h-[32px] px-2.5 rounded border text-[11px] font-bold cursor-pointer',
                      rule.is_enabled
                        ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                        : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
                    ].join(' ')}
                  >
                    {rule.is_enabled ? 'Enabled' : 'Paused'}
                  </button>
                </div>

                <Badge
                  variant={isTransactional ? 'pass' : 'monitor'}
                  size="sm"
                >
                  {isTransactional
                    ? 'Transactional Notice'
                    : 'Marketing Opt-In Required'}
                </Badge>

                <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                  {rule.message_template}
                </p>

                <select
                  aria-label={`Attached promo for ${rule.name}`}
                  value={rule.promo_coupon_id ?? ''}
                  onChange={(e) =>
                    void handleUpdateRuleTemplate(rule, e.target.value || null)
                  }
                  className="min-h-[32px] rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px]"
                >
                  <option value="">No Promo Attached</option>
                  {promos.map((p) => (
                    <option key={p.id} value={p.id}>
                      Attach {p.code} — {p.title}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Promo Coupons & Storefront Specials */}
      <Card
        density="compact"
        padding="md"
        data-testid="campaigns-promos-section"
        className="flex flex-col gap-3"
      >
        <CardHeader className="mb-0">
          <CardTitle className="flex items-center gap-2">
            <Tag
              className="h-4 w-4 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            <span>Promo Coupons &amp; Public Storefront Specials</span>
          </CardTitle>
        </CardHeader>

        <form
          onSubmit={(e) => void handleCreatePromo(e)}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end"
        >
          <Input
            label="Code *"
            mono
            required
            placeholder="SPRING30"
            value={promoCode}
            onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
            data-testid="promo-code-input"
          />
          <Input
            label="Offer Title *"
            required
            placeholder="$30 Off Brake Service"
            value={promoTitle}
            onChange={(e) => setPromoTitle(e.target.value)}
            data-testid="promo-title-input"
          />
          <Select
            label="Discount Type"
            value={promoType}
            onChange={(e) => setPromoType(e.target.value as PromoDiscountType)}
            options={[
              { value: 'FIXED_CENTS', label: 'Fixed $ Off' },
              { value: 'PERCENT_BPS', label: 'Percent % Off' },
            ]}
          />
          <Input
            label={promoType === 'FIXED_CENTS' ? 'Amount ($)' : 'Percent (%)'}
            type="number"
            min="1"
            step="1"
            value={promoValueInput}
            onChange={(e) => setPromoValueInput(e.target.value)}
            data-testid="promo-value-input"
          />
          <Input
            label="Min RO Spend ($)"
            type="number"
            min="0"
            step="1"
            value={promoMinSpendDollars}
            onChange={(e) => setPromoMinSpendDollars(e.target.value)}
          />
          <Select
            label="Applies To"
            value={promoScope}
            onChange={(e) =>
              setPromoScope(e.target.value as PromoAppliesToScope)
            }
            options={[
              { value: 'ALL', label: 'Parts & Labor' },
              { value: 'LABOR_ONLY', label: 'Labor Only' },
              { value: 'PARTS_ONLY', label: 'Parts Only' },
            ]}
          />
          <div className="sm:col-span-2 lg:col-span-4">
            <Input
              label="Customer Description (optional)"
              value={promoDesc}
              onChange={(e) => setPromoDesc(e.target.value)}
              placeholder="Valid on brake pad/rotor replacement $150+"
            />
          </div>
          <label className="min-h-[36px] flex items-center gap-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={promoStorefront}
              onChange={(e) => setPromoStorefront(e.target.checked)}
              data-testid="promo-storefront-checkbox"
            />
            <span>Show on /drivers</span>
          </label>
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={busy}
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            data-testid="create-promo-btn"
          >
            Create Coupon
          </Button>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
          {promos.map((p) => (
            <div
              key={p.id}
              data-testid={`promo-card-${p.code}`}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <Badge variant="accent" mono size="md">
                  {p.code}
                </Badge>
                <span className="font-bold tabular-nums text-[var(--pass-fg)]">
                  {p.discount_type === 'FIXED_CENTS'
                    ? `${formatCents(p.discount_value)} OFF`
                    : `${(p.discount_value / 100).toFixed(0)}% OFF`}
                </span>
              </div>
              <div className="font-bold text-[var(--text-primary)]">
                {p.title}
              </div>
              <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                Min Spend: {formatCents(p.min_ro_subtotal_cents)} · Redeemed:{' '}
                {p.redemption_count}
                {p.max_redemptions ? ` / ${p.max_redemptions}` : ''}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    void handleTogglePromo(p, {
                      show_on_storefront: !p.show_on_storefront,
                    })
                  }
                  className={[
                    'min-h-[30px] px-2 rounded border text-[11px] font-semibold cursor-pointer',
                    p.show_on_storefront
                      ? 'border-[var(--accent-solid)] bg-[var(--bg-surface-alt)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]',
                  ].join(' ')}
                >
                  {p.show_on_storefront ? 'On /drivers' : 'Counter Only'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleTogglePromo(p, { is_active: !p.is_active })
                  }
                  className={[
                    'min-h-[30px] px-2 rounded border text-[11px] font-semibold cursor-pointer',
                    p.is_active
                      ? 'border-[var(--pass-solid)] bg-[var(--pass-bg)] text-[var(--pass-fg)]'
                      : 'border-[var(--urgent-solid)] bg-[var(--urgent-bg)] text-[var(--urgent-fg)]',
                  ].join(' ')}
                >
                  {p.is_active ? 'Active' : 'Paused'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Segmented Broadcast Campaign Launcher */}
      <Card
        density="compact"
        padding="md"
        data-testid="campaigns-launcher-section"
        className="flex flex-col gap-3"
      >
        <CardHeader className="mb-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck
                className="h-4 w-4 text-[var(--accent-primary)]"
                aria-hidden="true"
              />
              <span>Segmented Broadcast Campaign Launcher</span>
            </CardTitle>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Automatically skips opted-out customers, appends TCPA STOP /
              CAN-SPAM unsubscribe links, and defers quiet-hours sends cleanly.
            </p>
          </div>
        </CardHeader>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <Input
            label="Campaign Name *"
            placeholder="Spring Brake Safety Campaign"
            value={campName}
            onChange={(e) => setCampName(e.target.value)}
            data-testid="campaign-name-input"
          />
          <Select
            label="Channel"
            value={campChannel}
            onChange={(e) => setCampChannel(e.target.value as CampaignChannel)}
            options={[
              { value: 'SMS', label: 'SMS (Twilio / sms: fallback)' },
              { value: 'EMAIL', label: 'Email (BYO SMTP)' },
            ]}
            data-testid="campaign-channel-select"
          />
          <Select
            label="Audience Segment"
            value={campSegment}
            onChange={(e) =>
              setCampSegment(e.target.value as CampaignSegmentType)
            }
            options={SEGMENT_OPTIONS}
            data-testid="campaign-segment-select"
          />
          <Select
            label="Attach Promo Coupon (optional)"
            value={campPromoId}
            onChange={(e) => setCampPromoId(e.target.value)}
            options={[
              { value: '', label: 'None' },
              ...promos.map((p) => ({
                value: p.id,
                label: `${p.code} — ${p.title}`,
              })),
            ]}
          />
        </div>

        {campSegment === 'VEHICLE_MAKE' && (
          <Input
            label="Target Vehicle Make"
            placeholder="Honda"
            value={campMakeFilter}
            onChange={(e) => setCampMakeFilter(e.target.value)}
          />
        )}

        {campChannel === 'EMAIL' && (
          <Input
            label="Email Subject Line"
            placeholder="Spring Brake Inspection Offer"
            value={campSubject}
            onChange={(e) => setCampSubject(e.target.value)}
          />
        )}

        <div className="flex flex-col gap-1">
          <label
            htmlFor="campaign-message-body"
            className="text-xs font-semibold text-[var(--text-primary)]"
          >
            Message Copy (tokens: {'{{first_name}}'}, {'{{shop_name}}'},{' '}
            {'{{promo_code}}'}, {'{{booking_url}}'})
          </label>
          <textarea
            id="campaign-message-body"
            rows={3}
            value={campBody}
            onChange={(e) => setCampBody(e.target.value)}
            data-testid="campaign-body-input"
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
          />
        </div>

        {audiencePreview && (
          <div
            data-testid="campaign-audience-preview"
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-alt)] p-3 flex flex-wrap items-center gap-3 text-xs tabular-nums"
          >
            <span>
              Matching Segment: <strong>{audiencePreview.total_matching}</strong>
            </span>
            <Badge variant="pass" size="sm">
              Reachable Now: {audiencePreview.reachable_count}
            </Badge>
            <Badge variant="urgent" size="sm">
              Opted Out Excluded: {audiencePreview.opted_out_count}
            </Badge>
            <Badge variant="monitor" size="sm">
              14d Cap Excluded: {audiencePreview.frequency_capped_count}
            </Badge>
            {audiencePreview.within_quiet_hours && (
              <Badge variant="monitor" size="sm">
                Currently Quiet Hours (Will Defer Until 08:00 Local)
              </Badge>
            )}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="md"
            loading={busy}
            onClick={() => void handlePreviewAudience()}
            leftIcon={<Eye className="h-4 w-4" aria-hidden="true" />}
            data-testid="preview-audience-btn"
          >
            Preview Reachability
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="md"
            loading={busy}
            onClick={() => void handleCreateAndMaybeSend(false)}
            data-testid="create-campaign-draft-btn"
          >
            Save Draft
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            loading={busy}
            onClick={() => void handleCreateAndMaybeSend(true)}
            leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
            data-testid="launch-campaign-btn"
          >
            Launch Campaign
          </Button>
        </div>

        {lastDeliveries.some((d) => d.sms_share_uri) && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 flex flex-col gap-1 text-xs">
            <div className="font-bold text-[var(--text-primary)]">
              Zero-Config Device SMS Links Ready
            </div>
            <div className="flex flex-wrap gap-2">
              {lastDeliveries
                .filter((d) => d.sms_share_uri)
                .slice(0, 5)
                .map((d) => (
                  <a
                    key={d.id}
                    href={d.sms_share_uri!}
                    className="rounded border border-[var(--accent-solid)] px-2 py-1 text-[11px] font-semibold text-[var(--accent-primary)] hover:underline"
                  >
                    Open SMS Composer →
                  </a>
                ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-subtle)]">
          {campaigns.map((c) => (
            <div
              key={c.id}
              data-testid={`campaign-row-${c.id}`}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <div className="min-w-0 flex flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-[var(--text-primary)]">
                    {c.name}
                  </span>
                  <Badge
                    variant={
                      c.status === 'SENT'
                        ? 'pass'
                        : c.status === 'SCHEDULED'
                          ? 'monitor'
                          : 'outline'
                    }
                    size="sm"
                  >
                    {c.status}
                  </Badge>
                  <Badge variant="outline" mono size="sm">
                    {c.channel} · {c.segment_type}
                  </Badge>
                  {c.promo_code && (
                    <Badge variant="accent" mono size="sm">
                      {c.promo_code}
                    </Badge>
                  )}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                  Targeted: {c.recipients_targeted} · Sent: {c.sent_count} ·
                  Suppressed: {c.suppressed_count}
                </div>
              </div>

              {c.status === 'DRAFT' && (
                <Button
                  type="button"
                  variant="primary"
                  size="compact"
                  loading={busy}
                  onClick={() => void handleSendExisting(c.id)}
                  data-testid={`send-campaign-${c.id}`}
                >
                  Send Now
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
