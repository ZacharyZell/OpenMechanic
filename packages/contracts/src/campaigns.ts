import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import {
  AutomationChannelSchema,
  AutomationRuleTypeSchema,
  CampaignChannelSchema,
  CampaignSegmentTypeSchema,
  CampaignStatusSchema,
  DeliveryMessageClassSchema,
  DeliveryStatusSchema,
  PromoAppliesToScopeSchema,
  PromoDiscountTypeSchema,
} from './enums.js';

export const CreatePromoCouponBodySchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .transform((v) => v.toUpperCase()),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).nullable().optional(),
    discount_type: PromoDiscountTypeSchema,
    discount_value: z.number().int().positive(),
    min_ro_subtotal_cents: z.number().int().nonnegative().optional().default(0),
    max_discount_cents: z.number().int().positive().nullable().optional(),
    applies_to_scope: PromoAppliesToScopeSchema.optional().default('ALL'),
    starts_at: IsoDateTimeSchema.nullable().optional(),
    expires_at: IsoDateTimeSchema.nullable().optional(),
    max_redemptions: z.number().int().positive().nullable().optional(),
    show_on_storefront: z.boolean().optional().default(false),
    is_active: z.boolean().optional().default(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.discount_type === 'PERCENT_BPS' && val.discount_value > 10_000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'PERCENT_BPS discount_value must be <= 10000 (100.00%)',
      });
    }
    if (val.starts_at && val.expires_at && Date.parse(val.expires_at) <= Date.parse(val.starts_at)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'expires_at must be strictly after starts_at',
      });
    }
  });
export type CreatePromoCouponBody = z.infer<typeof CreatePromoCouponBodySchema>;

export const UpdatePromoCouponBodySchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    expires_at: IsoDateTimeSchema.nullable().optional(),
    max_redemptions: z.number().int().positive().nullable().optional(),
    show_on_storefront: z.boolean().optional(),
    is_active: z.boolean().optional(),
  })
  .strict();
export type UpdatePromoCouponBody = z.infer<typeof UpdatePromoCouponBodySchema>;

export const PromoCouponDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    code: z.string().min(2),
    title: z.string().min(1),
    description: z.string().nullable(),
    discount_type: PromoDiscountTypeSchema,
    discount_value: z.number().int().positive(),
    min_ro_subtotal_cents: NonNegativeCentsSchema,
    max_discount_cents: NonNegativeCentsSchema.nullable(),
    applies_to_scope: PromoAppliesToScopeSchema,
    starts_at: z.string().nullable(),
    expires_at: z.string().nullable(),
    max_redemptions: z.number().int().positive().nullable(),
    redemption_count: z.number().int().nonnegative(),
    show_on_storefront: z.boolean(),
    is_active: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type PromoCouponDto = z.infer<typeof PromoCouponDtoSchema>;

export const UpsertAutomationRuleBodySchema = z
  .object({
    is_enabled: z.boolean().optional(),
    channel: AutomationChannelSchema.optional(),
    delay_hours: z.number().int().nonnegative().max(720).optional(),
    delay_days: z.number().int().nonnegative().max(3650).optional(),
    cadence_days: z.number().int().nonnegative().max(3650).optional(),
    cadence_miles: z.number().int().positive().max(200_000).nullable().optional(),
    message_template: z.string().trim().min(5).max(1000).optional(),
    promo_coupon_id: UuidSchema.nullable().optional(),
  })
  .strict();
export type UpsertAutomationRuleBody = z.infer<typeof UpsertAutomationRuleBodySchema>;

export const AutomationRuleDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    rule_type: AutomationRuleTypeSchema,
    name: z.string(),
    channel: AutomationChannelSchema,
    is_enabled: z.boolean(),
    delay_hours: z.number().int().nonnegative(),
    delay_days: z.number().int().nonnegative(),
    cadence_days: z.number().int().nonnegative(),
    cadence_miles: z.number().int().positive().nullable(),
    message_template: z.string(),
    promo_coupon_id: UuidSchema.nullable(),
    promo_code: z.string().nullable().optional(),
    last_run_at: z.string().nullable(),
    sent_total: z.number().int().nonnegative().optional(),
  })
  .strict();
export type AutomationRuleDto = z.infer<typeof AutomationRuleDtoSchema>;

export const CampaignSegmentFilterSchema = z
  .object({
    make: z.string().trim().max(60).optional(),
    min_days_since_visit: z.number().int().positive().optional(),
    customer_type: z.enum(['RETAIL', 'FLEET']).optional(),
  })
  .strict();
export type CampaignSegmentFilter = z.infer<typeof CampaignSegmentFilterSchema>;

export const CreateCampaignBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    channel: CampaignChannelSchema,
    segment_type: CampaignSegmentTypeSchema,
    segment_filter_jsonb: CampaignSegmentFilterSchema.optional().default({}),
    subject_line: z.string().trim().max(160).nullable().optional(),
    message_body: z.string().trim().min(5).max(1200),
    promo_coupon_id: UuidSchema.nullable().optional(),
    scheduled_for: IsoDateTimeSchema.nullable().optional(),
  })
  .strict();
export type CreateCampaignBody = z.infer<typeof CreateCampaignBodySchema>;

export const CampaignDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    name: z.string(),
    channel: CampaignChannelSchema,
    segment_type: CampaignSegmentTypeSchema,
    segment_filter_jsonb: z.record(z.string(), z.unknown()),
    subject_line: z.string().nullable(),
    message_body: z.string(),
    promo_coupon_id: UuidSchema.nullable(),
    promo_code: z.string().nullable().optional(),
    status: CampaignStatusSchema,
    scheduled_for: z.string().nullable(),
    sent_at: z.string().nullable(),
    recipients_targeted: z.number().int().nonnegative(),
    sent_count: z.number().int().nonnegative(),
    failed_count: z.number().int().nonnegative(),
    suppressed_count: z.number().int().nonnegative(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type CampaignDto = z.infer<typeof CampaignDtoSchema>;

export const CampaignDeliveryDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    campaign_id: UuidSchema.nullable(),
    automation_rule_id: UuidSchema.nullable(),
    customer_id: UuidSchema,
    message_class: DeliveryMessageClassSchema,
    channel: CampaignChannelSchema,
    status: DeliveryStatusSchema,
    dedup_key: z.string(),
    rendered_body: z.string(),
    provider_message_id: z.string().nullable(),
    sms_share_uri: z.string().nullable(),
    error_message: z.string().nullable(),
    sent_at: z.string().nullable(),
    created_at: z.string(),
  })
  .strict();
export type CampaignDeliveryDto = z.infer<typeof CampaignDeliveryDtoSchema>;

export const CampaignReachabilityPreviewSchema = z
  .object({
    total_matching: z.number().int().nonnegative(),
    reachable_count: z.number().int().nonnegative(),
    opted_out_count: z.number().int().nonnegative(),
    frequency_capped_count: z.number().int().nonnegative(),
    missing_contact_count: z.number().int().nonnegative(),
    within_quiet_hours: z.boolean(),
  })
  .strict();
export type CampaignReachabilityPreview = z.infer<typeof CampaignReachabilityPreviewSchema>;

export const ApplyRoPromoBodySchema = z
  .object({
    promo_code: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .transform((v) => v.toUpperCase()),
    job_id: UuidSchema.optional(),
    campaign_id: UuidSchema.nullable().optional(),
    expected_version: z.number().int().positive().optional(),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type ApplyRoPromoBody = z.infer<typeof ApplyRoPromoBodySchema>;

/**
 * Strictly redacted public shop special DTO for /drivers/[slug].
 * Zero internal redemption counters, max_redemptions, created_by_user_id, or customer PII.
 */
export const PublicShopSpecialDTOSchema = z
  .object({
    id: UuidSchema,
    code: z.string().min(2),
    title: z.string().min(1),
    description: z.string().nullable(),
    discount_type: PromoDiscountTypeSchema,
    discount_value: z.number().int().positive(),
    discount_badge: z.string().min(1),
    min_ro_subtotal_cents: NonNegativeCentsSchema,
    max_discount_cents: NonNegativeCentsSchema.nullable(),
    applies_to_scope: PromoAppliesToScopeSchema,
    expires_at: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type PublicShopSpecialDTO = z.infer<typeof PublicShopSpecialDTOSchema>;

/**
 * Strictly redacted zero-PII public unsubscribe lookup response.
 */
export const PublicUnsubscribeStatusDTOSchema = z
  .object({
    valid: z.literal(true),
    shop_name: z.string().min(1),
    marketing_sms_opt_in: z.boolean(),
    marketing_email_opt_in: z.boolean(),
  })
  .strict();
export type PublicUnsubscribeStatusDTO = z.infer<typeof PublicUnsubscribeStatusDTOSchema>;

export const PublicUnsubscribeActionBodySchema = z
  .object({
    channel: z.enum(['EMAIL', 'SMS', 'ALL']).optional().default('ALL'),
  })
  .strict();
export type PublicUnsubscribeActionBody = z.infer<typeof PublicUnsubscribeActionBodySchema>;

export function formatPromoBadge(
  discountType: 'FIXED_CENTS' | 'PERCENT_BPS',
  discountValue: number,
): string {
  if (discountType === 'FIXED_CENTS') {
    if (discountValue % 100 === 0) {
      return `$${Math.trunc(discountValue / 100)} OFF`;
    }
    return `$${(discountValue / 100).toFixed(2)} OFF`;
  }
  const pct = discountValue / 100;
  return Number.isInteger(pct) ? `${pct}% OFF` : `${pct.toFixed(1)}% OFF`;
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getSafeTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return timeZone;
  } catch {
    return 'America/Los_Angeles';
  }
}

function getShopLocalParts(now: Date, timeZone: string): LocalDateTimeParts {
  const safeTz = getSafeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now);

  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? '0';
    return Number.parseInt(raw, 10);
  };

  const hour = lookup('hour') === 24 ? 0 : lookup('hour');
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour,
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

/**
 * TCPA telemarketing quiet hours check in shop-local timezone.
 * Legal calling/marketing window is strictly [08:00, 20:00) local time.
 * Returns `true` when currently inside quiet hours (< 08:00 or >= 20:00).
 */
export function isWithinTcpQuietHours(now: Date, timeZone: string): boolean {
  const local = getShopLocalParts(now, timeZone);
  const mins = local.hour * 60 + local.minute;
  return mins < 8 * 60 || mins >= 20 * 60;
}

export function isWithinLegalMarketingWindow(now: Date, timeZone: string): boolean {
  return !isWithinTcpQuietHours(now, timeZone);
}

/**
 * Computes the next legal TCPA marketing timestamp (>= 08:00 and < 20:00 in `timeZone`).
 * Returns `now` if already within legal hours, otherwise the next 08:00:00 shop-local instant.
 */
export function nextLegalMarketingWindow(now: Date, timeZone: string): Date {
  const safeTz = getSafeTimeZone(timeZone);
  const local = getShopLocalParts(now, safeTz);
  const mins = local.hour * 60 + local.minute;
  if (mins >= 8 * 60 && mins < 20 * 60) {
    return new Date(now.getTime());
  }

  // Target local date at 08:00:00: today if before 08:00, tomorrow if >= 20:00.
  const baseUtcDay = new Date(Date.UTC(local.year, local.month - 1, local.day, 8, 0, 0));
  if (local.hour >= 20) {
    baseUtcDay.setUTCDate(baseUtcDay.getUTCDate() + 1);
  }
  const targetYear = baseUtcDay.getUTCFullYear();
  const targetMonth = baseUtcDay.getUTCMonth() + 1;
  const targetDay = baseUtcDay.getUTCDate();

  // Iteratively converge UTC instant whose local wall clock in safeTz equals targetDay 08:00:00.
  let candidateMs = baseUtcDay.getTime();
  for (let i = 0; i < 4; i++) {
    const p = getShopLocalParts(new Date(candidateMs), safeTz);
    const desiredWallMs = Date.UTC(targetYear, targetMonth - 1, targetDay, 8, 0, 0);
    const actualWallMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diffMs = desiredWallMs - actualWallMs;
    if (diffMs === 0) break;
    candidateMs += diffMs;
  }
  return new Date(candidateMs);
}

/**
 * Deterministically interpolates `{{placeholder}}` tags in a campaign/automation template.
 */
export function renderCampaignTemplate(
  template: string,
  variables: Record<string, string | number | null | undefined>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, rawKey: string) => {
    const val = variables[rawKey];
    if (val === null || val === undefined) return '';
    return String(val).trim();
  });
}

const OPT_OUT_KEYWORDS = new Set([
  'STOP',
  'STOPALL',
  'UNSUBSCRIBE',
  'CANCEL',
  'END',
  'QUIT',
  'REVOKE',
  'OPTOUT',
]);

const OPT_IN_KEYWORDS = new Set(['START', 'UNSTOP', 'YES']);
const HELP_KEYWORDS = new Set(['HELP', 'INFO']);

/**
 * Classifies inbound SMS reply keywords per CTIA/TCPA rules.
 */
export function normalizeSmsComplianceKeyword(rawBody: string): {
  keyword: string | null;
  action: 'OPT_OUT' | 'OPT_IN' | 'HELP' | null;
} {
  const trimmed = rawBody.trim().toUpperCase();
  if (!trimmed) {
    return { keyword: null, action: null };
  }
  const firstWord = (trimmed.split(/\s+/)[0] ?? '').replace(/[^A-Z]/g, '');
  const compact = trimmed.replace(/[^A-Z]/g, '');
  const candidate =
    OPT_OUT_KEYWORDS.has(compact) || OPT_IN_KEYWORDS.has(compact) || HELP_KEYWORDS.has(compact)
      ? compact
      : firstWord;

  if (OPT_OUT_KEYWORDS.has(candidate)) {
    return { keyword: candidate, action: 'OPT_OUT' };
  }
  if (OPT_IN_KEYWORDS.has(candidate)) {
    return { keyword: candidate, action: 'OPT_IN' };
  }
  if (HELP_KEYWORDS.has(candidate)) {
    return { keyword: candidate, action: 'HELP' };
  }
  return { keyword: candidate || null, action: null };
}
