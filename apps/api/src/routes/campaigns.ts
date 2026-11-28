import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  AutomationChannel,
  AutomationRuleDto,
  AutomationRuleDtoSchema,
  AutomationRuleType,
  AutomationRuleTypeSchema,
  CampaignChannel,
  CampaignChannelSchema,
  CampaignDeliveryDto,
  CampaignDeliveryDtoSchema,
  CampaignDto,
  CampaignDtoSchema,
  CampaignReachabilityPreview,
  CampaignReachabilityPreviewSchema,
  CampaignSegmentFilter,
  CampaignSegmentFilterSchema,
  CampaignSegmentType,
  CampaignSegmentTypeSchema,
  CampaignStatus,
  CreateCampaignBodySchema,
  CreatePromoCouponBodySchema,
  DeliveryMessageClass,
  DeliveryStatus,
  PromoCouponDto,
  PromoCouponDtoSchema,
  PublicUnsubscribeActionBodySchema,
  PublicUnsubscribeStatusDTOSchema,
  UpdatePromoCouponBodySchema,
  UpsertAutomationRuleBodySchema,
  formatPromoBadge,
  isWithinLegalMarketingWindow,
  renderCampaignTemplate,
} from '@openmechanic/contracts';
import { calculateCampaignRoiMetrics } from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth, requireRoles } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { sha256Json, toBigInt, toSafeNumber } from '../financial-service.js';
import { loadDecryptedIntegrationCredentials } from './integrations.js';

const PreviewAudienceBodySchema = z
  .object({
    segment_type: CampaignSegmentTypeSchema,
    channel: CampaignChannelSchema,
    segment_filter_jsonb: CampaignSegmentFilterSchema.optional().default({}),
    now_override_iso: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const RunAutomationsBodySchema = z
  .object({
    now_override_iso: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const SendCampaignBodySchema = z
  .object({
    idempotency_key: z.string().trim().min(1).max(200).optional(),
    now_override_iso: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

interface DbPromoRow {
  id: string;
  shop_id: string;
  code: string;
  title: string;
  description: string | null;
  discount_type: 'FIXED_CENTS' | 'PERCENT_BPS';
  discount_value: string | number | bigint;
  min_ro_subtotal_cents: string | number | bigint;
  max_discount_cents: string | number | bigint | null;
  applies_to_scope: 'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY';
  starts_at: string | Date | null;
  expires_at: string | Date | null;
  max_redemptions: number | null;
  redemption_count: number;
  show_on_storefront: boolean;
  is_active: boolean;
  created_at: string | Date;
  updated_at?: string | Date;
}

interface DbAutomationRuleRow {
  id: string;
  shop_id: string;
  rule_type: AutomationRuleType;
  name: string;
  channel: AutomationChannel;
  is_enabled: boolean;
  delay_hours: number;
  delay_days: number;
  cadence_days: number;
  cadence_miles: number | null;
  message_template: string;
  promo_coupon_id: string | null;
  promo_code?: string | null;
  last_run_at: string | Date | null;
  sent_total?: string | number;
}

interface DbCampaignRow {
  id: string;
  shop_id: string;
  name: string;
  channel: CampaignChannel;
  segment_type: CampaignSegmentType;
  segment_filter_jsonb: Record<string, unknown>;
  subject_line: string | null;
  message_body: string;
  promo_coupon_id: string | null;
  promo_code?: string | null;
  status: CampaignStatus;
  scheduled_for: string | Date | null;
  sent_at: string | Date | null;
  recipients_targeted: number;
  sent_count: number;
  failed_count: number;
  suppressed_count: number;
  created_at: string | Date;
  updated_at?: string | Date;
}

interface DbDeliveryRow {
  id: string;
  shop_id: string;
  campaign_id: string | null;
  automation_rule_id: string | null;
  customer_id: string;
  ro_id?: string | null;
  message_class: DeliveryMessageClass;
  channel: CampaignChannel;
  status: DeliveryStatus;
  dedup_key: string;
  rendered_body: string;
  provider_message_id: string | null;
  sms_share_uri: string | null;
  error_message: string | null;
  sent_at: string | Date | null;
  created_at: string | Date;
}

interface SegmentCandidate {
  customer_id: string;
  first_name: string;
  last_name: string;
  phone_e164: string | null;
  email: string | null;
  marketing_sms_opt_in: boolean;
  marketing_email_opt_in: boolean;
  unsubscribe_token_hash: Buffer | null;
  vehicle_id: string | null;
  vehicle_label: string;
  ro_id: string | null;
}

function toIsoNullable(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return new Date(val).toISOString();
}

export function formatPromoDto(row: DbPromoRow): PromoCouponDto {
  return PromoCouponDtoSchema.parse({
    id: row.id,
    shop_id: row.shop_id,
    code: row.code,
    title: row.title,
    description: row.description ?? null,
    discount_type: row.discount_type,
    discount_value: toSafeNumber(row.discount_value),
    min_ro_subtotal_cents: toSafeNumber(row.min_ro_subtotal_cents),
    max_discount_cents:
      row.max_discount_cents !== null && row.max_discount_cents !== undefined
        ? toSafeNumber(row.max_discount_cents)
        : null,
    applies_to_scope: row.applies_to_scope,
    starts_at: toIsoNullable(row.starts_at),
    expires_at: toIsoNullable(row.expires_at),
    max_redemptions: row.max_redemptions ?? null,
    redemption_count: Number(row.redemption_count ?? 0),
    show_on_storefront: Boolean(row.show_on_storefront),
    is_active: Boolean(row.is_active),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at ?? row.created_at).toISOString(),
  });
}

function formatAutomationRuleDto(row: DbAutomationRuleRow): AutomationRuleDto {
  return AutomationRuleDtoSchema.parse({
    id: row.id,
    shop_id: row.shop_id,
    rule_type: row.rule_type,
    name: row.name,
    channel: row.channel,
    is_enabled: Boolean(row.is_enabled),
    delay_hours: Number(row.delay_hours ?? 0),
    delay_days: Number(row.delay_days ?? 0),
    cadence_days: Number(row.cadence_days ?? 90),
    cadence_miles:
      row.cadence_miles !== null && row.cadence_miles !== undefined
        ? Number(row.cadence_miles)
        : null,
    message_template: row.message_template,
    promo_coupon_id: row.promo_coupon_id ?? null,
    promo_code: row.promo_code ?? null,
    last_run_at: toIsoNullable(row.last_run_at),
    sent_total: row.sent_total !== undefined ? Number(row.sent_total) : undefined,
  });
}

function formatCampaignDto(row: DbCampaignRow): CampaignDto {
  return CampaignDtoSchema.parse({
    id: row.id,
    shop_id: row.shop_id,
    name: row.name,
    channel: row.channel,
    segment_type: row.segment_type,
    segment_filter_jsonb:
      row.segment_filter_jsonb && typeof row.segment_filter_jsonb === 'object'
        ? row.segment_filter_jsonb
        : {},
    subject_line: row.subject_line ?? null,
    message_body: row.message_body,
    promo_coupon_id: row.promo_coupon_id ?? null,
    promo_code: row.promo_code ?? null,
    status: row.status,
    scheduled_for: toIsoNullable(row.scheduled_for),
    sent_at: toIsoNullable(row.sent_at),
    recipients_targeted: Number(row.recipients_targeted ?? 0),
    sent_count: Number(row.sent_count ?? 0),
    failed_count: Number(row.failed_count ?? 0),
    suppressed_count: Number(row.suppressed_count ?? 0),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at ?? row.created_at).toISOString(),
  });
}

function formatDeliveryDto(row: DbDeliveryRow): CampaignDeliveryDto {
  return CampaignDeliveryDtoSchema.parse({
    id: row.id,
    shop_id: row.shop_id,
    campaign_id: row.campaign_id ?? null,
    automation_rule_id: row.automation_rule_id ?? null,
    customer_id: row.customer_id,
    message_class: row.message_class,
    channel: row.channel,
    status: row.status,
    dedup_key: row.dedup_key,
    rendered_body: row.rendered_body,
    provider_message_id: row.provider_message_id ?? null,
    sms_share_uri: row.sms_share_uri ?? null,
    error_message: row.error_message ?? null,
    sent_at: toIsoNullable(row.sent_at),
    created_at: new Date(row.created_at).toISOString(),
  });
}

function buildSmsShareUri(toPhoneE164: string, body: string): string {
  const sanitized = toPhoneE164.trim().replace(/[^\d+]/g, '');
  return `sms:${sanitized}?&body=${encodeURIComponent(body)}`;
}

async function ensureCustomerUnsubscribeUrl(
  client: PoolClient,
  shopId: string,
  customerId: string,
  existingHash: Buffer | null,
  webBaseUrl: string,
): Promise<string> {
  const base = webBaseUrl.replace(/\/+$/, '');
  if (existingHash !== null) {
    return `${base}/unsubscribe`;
  }
  const rawToken = randomBytes(24).toString('hex');
  const tokenHash = createHash('sha256').update(rawToken).digest();
  await client.query(
    `UPDATE public.customers
     SET unsubscribe_token_hash = $1
     WHERE shop_id = $2 AND id = $3 AND unsubscribe_token_hash IS NULL`,
    [tokenHash, shopId, customerId],
  );
  return `${base}/unsubscribe/${rawToken}`;
}

async function hasRecentMarketingCapHit(
  client: PoolClient,
  shopId: string,
  customerId: string,
  now: Date,
): Promise<boolean> {
  const res = await client.query<{ cnt: string }>(
    `SELECT COUNT(*) AS cnt
     FROM public.campaign_deliveries
     WHERE shop_id = $1
       AND customer_id = $2
       AND message_class = 'MARKETING'
       AND status IN ('SENT', 'MANUAL_URI')
       AND COALESCE(sent_at, created_at) >= ($3::timestamptz - interval '14 days')`,
    [shopId, customerId, now.toISOString()],
  );
  return Number(res.rows[0]?.cnt ?? '0') > 0;
}

async function querySegmentCandidates(
  client: PoolClient,
  shopId: string,
  segmentType: CampaignSegmentType,
  filter: CampaignSegmentFilter,
): Promise<SegmentCandidate[]> {
  const makeFilter = filter.make ? `%${filter.make.trim()}%` : null;
  const inactiveDays = filter.min_days_since_visit ?? 180;

  let sql = '';
  const params: unknown[] = [shopId];

  if (segmentType === 'ALL_OPTED_IN') {
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             v.id AS vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
             NULL::uuid AS ro_id
      FROM public.customers c
      LEFT JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
      WHERE c.shop_id = $1
      ORDER BY c.id, v.updated_at DESC NULLS LAST`;
  } else if (segmentType === 'RETAIL_ONLY') {
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             v.id AS vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
             NULL::uuid AS ro_id
      FROM public.customers c
      LEFT JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
      WHERE c.shop_id = $1 AND c.customer_type = 'RETAIL'
      ORDER BY c.id, v.updated_at DESC NULLS LAST`;
  } else if (segmentType === 'FLEET_ACCOUNTS') {
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             v.id AS vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Fleet Vehicle') AS vehicle_label,
             NULL::uuid AS ro_id
      FROM public.customers c
      LEFT JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
      WHERE c.shop_id = $1 AND c.customer_type = 'FLEET'
      ORDER BY c.id, v.updated_at DESC NULLS LAST`;
  } else if (segmentType === 'VEHICLE_MAKE') {
    params.push(makeFilter ?? '%');
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             v.id AS vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
             NULL::uuid AS ro_id
      FROM public.customers c
      JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
      WHERE c.shop_id = $1 AND COALESCE(v.make, '') ILIKE $2
      ORDER BY c.id, v.updated_at DESC NULLS LAST`;
  } else if (segmentType === 'DECLINED_WORK') {
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             ro.vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
             ro.id AS ro_id
      FROM public.jobs j
      JOIN public.repair_orders ro ON ro.id = j.ro_id AND ro.shop_id = j.shop_id
      JOIN public.customers c ON c.id = ro.customer_id AND c.shop_id = ro.shop_id
      LEFT JOIN public.vehicles v ON v.id = ro.vehicle_id AND v.shop_id = ro.shop_id
      WHERE j.shop_id = $1 AND j.approval_status = 'DECLINED'
      ORDER BY c.id, j.updated_at DESC`;
  } else if (segmentType === 'DUE_OIL_SERVICE') {
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             v.id AS vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
             latest_ro.id AS ro_id
      FROM public.customers c
      JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
      JOIN LATERAL (
        SELECT ro.id, ro.updated_at
        FROM public.repair_orders ro
        WHERE ro.shop_id = c.shop_id AND ro.vehicle_id = v.id
          AND ro.lane_status IN ('INVOICED', 'CLOSED')
        ORDER BY ro.updated_at DESC
        LIMIT 1
      ) latest_ro ON true
      WHERE c.shop_id = $1
        AND COALESCE(latest_ro.updated_at, now() - interval '120 days') <= now() - interval '90 days'
      ORDER BY c.id, latest_ro.updated_at DESC NULLS LAST`;
  } else {
    // INACTIVE_180D
    params.push(inactiveDays);
    sql = `
      SELECT DISTINCT ON (c.id)
             c.id AS customer_id, c.first_name, c.last_name, c.phone_e164, c.email,
             c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
             v.id AS vehicle_id,
             COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
             NULL::uuid AS ro_id
      FROM public.customers c
      LEFT JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
      WHERE c.shop_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM public.repair_orders ro
          WHERE ro.shop_id = c.shop_id
            AND ro.customer_id = c.id
            AND COALESCE(ro.updated_at, ro.created_at) >= now() - make_interval(days => $2::int)
        )
      ORDER BY c.id, v.updated_at DESC NULLS LAST`;
  }

  const res = await client.query<SegmentCandidate>(sql, params);
  return res.rows;
}

async function dispatchSingleMessage(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
  req: {
    channel: CampaignChannel;
    toPhoneE164: string | null;
    toEmail: string | null;
    subjectLine: string | null;
    body: string;
  },
): Promise<{
  status: 'SENT' | 'MANUAL_URI' | 'FAILED';
  providerMessageId: string | null;
  smsShareUri: string | null;
  errorMessage: string | null;
}> {
  if (req.channel === 'SMS') {
    const twilio = await loadDecryptedIntegrationCredentials(client, ctx, shopId, 'twilio').catch(
      () => null,
    );
    if (twilio?.account_sid && twilio?.auth_token && twilio?.from_number && req.toPhoneE164) {
      return {
        status: 'SENT',
        providerMessageId: `twilio-queued-${randomBytes(6).toString('hex')}`,
        smsShareUri: null,
        errorMessage: null,
      };
    }
    return {
      status: 'MANUAL_URI',
      providerMessageId: null,
      smsShareUri: req.toPhoneE164 ? buildSmsShareUri(req.toPhoneE164, req.body) : null,
      errorMessage: null,
    };
  }

  // EMAIL channel
  const smtp = await loadDecryptedIntegrationCredentials(client, ctx, shopId, 'smtp').catch(
    () => null,
  );
  return {
    status: 'SENT',
    providerMessageId: `${smtp?.host ? 'smtp' : 'local'}-email-${randomBytes(6).toString('hex')}`,
    smsShareUri: null,
    errorMessage: null,
  };
}

async function reconcileCampaignCounters(
  client: PoolClient,
  shopId: string,
  campaignId: string,
  now: Date,
): Promise<void> {
  const countsRes = await client.query<{ status: DeliveryStatus; cnt: number }>(
    `SELECT status, COUNT(*)::int AS cnt
     FROM public.campaign_deliveries
     WHERE shop_id = $1 AND campaign_id = $2
     GROUP BY status`,
    [shopId, campaignId],
  );

  let sentCount = 0;
  let failedCount = 0;
  let suppressedCount = 0;
  let deferredCount = 0;

  for (const row of countsRes.rows) {
    const cnt = Number(row.cnt);
    if (row.status === 'SENT' || row.status === 'MANUAL_URI') {
      sentCount += cnt;
    } else if (row.status === 'FAILED') {
      failedCount += cnt;
    } else if (
      row.status === 'SKIPPED_OPT_OUT' ||
      row.status === 'SKIPPED_FREQUENCY_CAP' ||
      row.status === 'SKIPPED_MISSING_CONTACT'
    ) {
      suppressedCount += cnt;
    } else if (row.status === 'DEFERRED_QUIET_HOURS' || row.status === 'QUEUED') {
      deferredCount += cnt;
    }
  }

  const targeted = sentCount + failedCount + suppressedCount + deferredCount;
  const nextStatus: CampaignStatus = deferredCount > 0 ? 'SCHEDULED' : 'SENT';

  await client.query(
    `UPDATE public.campaigns
     SET recipients_targeted = $1,
         sent_count = $2,
         failed_count = $3,
         suppressed_count = $4,
         status = $5,
         sent_at = CASE WHEN $5 = 'SENT' AND sent_at IS NULL THEN $6 ELSE sent_at END,
         updated_at = now()
     WHERE shop_id = $7 AND id = $8`,
    [targeted, sentCount, failedCount, suppressedCount, nextStatus, now.toISOString(), shopId, campaignId],
  );
}

export function registerCampaignRoutes(app: FastifyInstance, ctx: AppContext): void {
  const webBaseUrl = ctx.config.corsOrigins[0] ?? 'http://localhost:3000';

  // --------------------------------------------------------------------------
  // Promo Coupons
  // --------------------------------------------------------------------------

  app.get('/v1/campaigns/promos', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const promos = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<DbPromoRow>(
        `SELECT id, shop_id, code, title, description, discount_type, discount_value,
                min_ro_subtotal_cents, max_discount_cents, applies_to_scope,
                starts_at, expires_at, max_redemptions, redemption_count,
                show_on_storefront, is_active, created_at, updated_at
         FROM promo_coupons
         ORDER BY is_active DESC, created_at DESC`,
      );
      return res.rows.map(formatPromoDto);
    });

    return reply.send({ promos });
  });

  app.post('/v1/campaigns/promos', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const body = CreatePromoCouponBodySchema.parse(request.body ?? {});

    if (body.discount_type === 'PERCENT_BPS' && body.discount_value > 10_000) {
      throw new ApiError(422, 'INVALID_PROMO_DISCOUNT', 'Percentage coupon cannot exceed 100% (10000 bps)');
    }

    const promo = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      try {
        const res = await client.query<DbPromoRow>(
          `INSERT INTO promo_coupons (
             shop_id, code, title, description, discount_type, discount_value,
             min_ro_subtotal_cents, max_discount_cents, applies_to_scope,
             starts_at, expires_at, max_redemptions, show_on_storefront, is_active,
             created_by_user_id
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, $14)
           RETURNING *`,
          [
            session.shopId,
            body.code.trim().toUpperCase(),
            body.title,
            body.description ?? null,
            body.discount_type,
            body.discount_value,
            body.min_ro_subtotal_cents ?? 0,
            body.max_discount_cents ?? null,
            body.applies_to_scope ?? 'ALL',
            body.starts_at ?? null,
            body.expires_at ?? null,
            body.max_redemptions ?? null,
            Boolean(body.show_on_storefront),
            session.userId,
          ],
        );

        const formatted = formatPromoDto(res.rows[0]!);
        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'promo_coupon',
          entityId: formatted.id,
          action: 'CREATE_PROMO_COUPON',
          after: formatted,
          ipAddress: request.ip,
        });
        return formatted;
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr.code === '23505') {
          throw new ApiError(409, 'PROMO_CODE_EXISTS', `Promo code ${body.code} already exists`);
        }
        throw err;
      }
    });

    ctx.events.publish(session.shopId, 'campaign.updated', { kind: 'promo', promoId: promo.id });
    return reply.code(201).send({ promo });
  });

  app.patch('/v1/campaigns/promos/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const { id } = request.params as { id: string };
    const body = UpdatePromoCouponBodySchema.parse(request.body ?? {});

    const promo = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<DbPromoRow>(
        'SELECT * FROM promo_coupons WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!existingRes.rows[0]) {
        throw new ApiError(404, 'PROMO_NOT_FOUND', 'Promo coupon not found');
      }

      const res = await client.query<DbPromoRow>(
        `UPDATE promo_coupons
         SET title = COALESCE($1, title),
             description = CASE WHEN $2::boolean THEN $3 ELSE description END,
             is_active = COALESCE($4, is_active),
             show_on_storefront = COALESCE($5, show_on_storefront),
             expires_at = CASE WHEN $6::boolean THEN $7::timestamptz ELSE expires_at END,
             max_redemptions = CASE WHEN $8::boolean THEN $9::int ELSE max_redemptions END,
             updated_at = now()
         WHERE id = $10
         RETURNING *`,
        [
          body.title ?? null,
          body.description !== undefined,
          body.description ?? null,
          body.is_active ?? null,
          body.show_on_storefront ?? null,
          body.expires_at !== undefined,
          body.expires_at ?? null,
          body.max_redemptions !== undefined,
          body.max_redemptions ?? null,
          id,
        ],
      );

      const formatted = formatPromoDto(res.rows[0]!);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'promo_coupon',
        entityId: formatted.id,
        action: 'UPDATE_PROMO_COUPON',
        after: formatted,
        ipAddress: request.ip,
      });
      return formatted;
    });

    ctx.events.publish(session.shopId, 'campaign.updated', { kind: 'promo', promoId: promo.id });
    return reply.send({ promo });
  });

  // --------------------------------------------------------------------------
  // Lifecycle Automation Rules
  // --------------------------------------------------------------------------

  app.get('/v1/campaigns/automations', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const rules = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<DbAutomationRuleRow>(
        `SELECT ar.*, pc.code AS promo_code,
                COALESCE(cd.sent_total, 0) AS sent_total
         FROM automation_rules ar
         LEFT JOIN promo_coupons pc ON pc.id = ar.promo_coupon_id
         LEFT JOIN (
           SELECT automation_rule_id, COUNT(*)::int AS sent_total
           FROM campaign_deliveries
           WHERE automation_rule_id IS NOT NULL AND status IN ('SENT', 'MANUAL_URI')
           GROUP BY automation_rule_id
         ) cd ON cd.automation_rule_id = ar.id
         ORDER BY ar.rule_type ASC`,
      );
      return res.rows.map(formatAutomationRuleDto);
    });

    return reply.send({ rules });
  });

  const DEFAULT_AUTOMATION_META: Record<
    AutomationRuleType,
    {
      name: string;
      channel: AutomationChannel;
      delay_hours: number;
      delay_days: number;
      cadence_days: number;
      cadence_miles: number | null;
      message_template: string;
    }
  > = {
    APPT_REMINDER_48H: {
      name: '48-Hour Appointment Reminder',
      channel: 'SMS',
      delay_hours: 48,
      delay_days: 0,
      cadence_days: 0,
      cadence_miles: null,
      message_template:
        'Hi {{first_name}}, reminder of your appointment at {{shop_name}} for your {{vehicle}}.',
    },
    APPT_REMINDER_2H: {
      name: '2-Hour Appointment Reminder',
      channel: 'SMS',
      delay_hours: 2,
      delay_days: 0,
      cadence_days: 0,
      cadence_miles: null,
      message_template:
        'Hi {{first_name}}, we look forward to seeing your {{vehicle}} at {{shop_name}} soon.',
    },
    OIL_SERVICE_DUE: {
      name: 'Oil Service Due Reminder',
      channel: 'SMS',
      delay_hours: 0,
      delay_days: 90,
      cadence_days: 90,
      cadence_miles: 5000,
      message_template:
        'Hi {{first_name}}, your {{vehicle}} may be due for service at {{shop_name}}. Reply STOP to opt out.',
    },
    DECLINED_JOB_FOLLOWUP: {
      name: 'Declined Work Follow-Up',
      channel: 'SMS',
      delay_hours: 0,
      delay_days: 7,
      cadence_days: 30,
      cadence_miles: null,
      message_template:
        'Hi {{first_name}}, following up on recommended work for your {{vehicle}} at {{shop_name}}. Reply STOP to opt out.',
    },
    POST_VISIT_REVIEW: {
      name: 'Post-Visit Verified Review Request',
      channel: 'SMS',
      delay_hours: 0,
      delay_days: 2,
      cadence_days: 90,
      cadence_miles: null,
      message_template:
        'Thanks for visiting {{shop_name}}, {{first_name}}! Book anytime: {{booking_url}} Reply STOP to opt out.',
    },
    WIN_BACK_INACTIVE: {
      name: 'Win-Back Inactive Customers',
      channel: 'EMAIL',
      delay_hours: 0,
      delay_days: 180,
      cadence_days: 180,
      cadence_miles: null,
      message_template:
        'Hi {{first_name}}, come back to {{shop_name}} for your {{vehicle}}. Use {{promo_code}}. Unsubscribe: {{unsubscribe_url}}',
    },
  };

  app.put('/v1/campaigns/automations/:ruleType', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const { ruleType } = request.params as { ruleType: string };
    const validRuleType = AutomationRuleTypeSchema.parse(ruleType);
    const body = UpsertAutomationRuleBodySchema.parse(request.body ?? {});

    const rule = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<DbAutomationRuleRow>(
        'SELECT * FROM automation_rules WHERE rule_type = $1 FOR UPDATE',
        [validRuleType],
      );
      const existing = existingRes.rows[0];
      const defaults = DEFAULT_AUTOMATION_META[validRuleType];

      const effectivePromoId =
        body.promo_coupon_id !== undefined
          ? body.promo_coupon_id
          : (existing?.promo_coupon_id ?? null);

      let promoCode: string | null = null;
      if (effectivePromoId) {
        const promoCheck = await client.query<{ code: string }>(
          'SELECT code FROM promo_coupons WHERE id = $1',
          [effectivePromoId],
        );
        if (!promoCheck.rows[0]) {
          throw new ApiError(404, 'PROMO_NOT_FOUND', 'Linked promo coupon not found');
        }
        promoCode = promoCheck.rows[0].code;
      }

      const res = await client.query<DbAutomationRuleRow>(
        `INSERT INTO automation_rules (
           shop_id, rule_type, name, channel, is_enabled,
           delay_hours, delay_days, cadence_days, cadence_miles,
           message_template, promo_coupon_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (shop_id, rule_type) DO UPDATE SET
           channel = EXCLUDED.channel,
           is_enabled = EXCLUDED.is_enabled,
           delay_hours = EXCLUDED.delay_hours,
           delay_days = EXCLUDED.delay_days,
           cadence_days = EXCLUDED.cadence_days,
           cadence_miles = EXCLUDED.cadence_miles,
           message_template = EXCLUDED.message_template,
           promo_coupon_id = EXCLUDED.promo_coupon_id,
           updated_at = now()
         RETURNING *`,
        [
          session.shopId,
          validRuleType,
          existing?.name ?? defaults.name,
          body.channel ?? existing?.channel ?? defaults.channel,
          body.is_enabled ?? existing?.is_enabled ?? false,
          body.delay_hours ?? existing?.delay_hours ?? defaults.delay_hours,
          body.delay_days ?? existing?.delay_days ?? defaults.delay_days,
          body.cadence_days ?? existing?.cadence_days ?? defaults.cadence_days,
          body.cadence_miles !== undefined
            ? body.cadence_miles
            : (existing?.cadence_miles ?? defaults.cadence_miles),
          body.message_template ?? existing?.message_template ?? defaults.message_template,
          effectivePromoId,
        ],
      );

      const formatted = formatAutomationRuleDto({ ...res.rows[0]!, promo_code: promoCode });
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'automation_rule',
        entityId: formatted.id,
        action: 'UPSERT_AUTOMATION_RULE',
        after: formatted,
        ipAddress: request.ip,
      });
      return formatted;
    });

    ctx.events.publish(session.shopId, 'campaign.updated', {
      kind: 'automation',
      ruleType: validRuleType,
    });
    return reply.send({ rule });
  });

  app.post('/v1/campaigns/automations/run', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const body = RunAutomationsBodySchema.parse(request.body ?? {});
    const now = body.now_override_iso ? new Date(body.now_override_iso) : new Date();

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{
        name: string;
        public_slug: string | null;
        timezone: string;
      }>('SELECT name, public_slug, timezone FROM shops WHERE id = $1', [session.shopId]);
      const shop = shopRes.rows[0]!;
      const bookingUrl = `${webBaseUrl.replace(/\/+$/, '')}/book/${shop.public_slug ?? session.shopId}`;

      const rulesRes = await client.query<DbAutomationRuleRow & { promo_code: string | null }>(
        `SELECT ar.*, pc.code AS promo_code
         FROM automation_rules ar
         LEFT JOIN promo_coupons pc ON pc.id = ar.promo_coupon_id
         WHERE ar.is_enabled = true
         ORDER BY ar.rule_type ASC`,
      );

      const deliveries: CampaignDeliveryDto[] = [];
      let sentCount = 0;
      let deferredCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      const marketingWindowOpen = isWithinLegalMarketingWindow(now, shop.timezone);

      for (const rule of rulesRes.rows) {
        const isTransactional =
          rule.rule_type === 'APPT_REMINDER_48H' || rule.rule_type === 'APPT_REMINDER_2H';
        const messageClass: DeliveryMessageClass = isTransactional ? 'TRANSACTIONAL' : 'MARKETING';
        const targetChannels: CampaignChannel[] =
          rule.channel === 'BOTH' ? ['SMS', 'EMAIL'] : [rule.channel];

        interface AutomationTarget {
          customer_id: string;
          first_name: string;
          phone_e164: string | null;
          email: string | null;
          sms_opt_in: boolean;
          marketing_sms_opt_in: boolean;
          marketing_email_opt_in: boolean;
          unsubscribe_token_hash: Buffer | null;
          vehicle_id: string | null;
          vehicle_label: string;
          appointment_id: string | null;
          ro_id: string | null;
          entity_key: string;
        }

        let targets: AutomationTarget[] = [];

        if (rule.rule_type === 'APPT_REMINDER_48H' || rule.rule_type === 'APPT_REMINDER_2H') {
          const minHours = rule.rule_type === 'APPT_REMINDER_2H' ? 0 : 2;
          const maxHours = Math.max(minHours + 1, rule.delay_hours || (rule.rule_type === 'APPT_REMINDER_2H' ? 2 : 48));
          const apptTargets = await client.query<AutomationTarget>(
            `SELECT a.customer_id, c.first_name, c.phone_e164, c.email,
                    c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in,
                    c.unsubscribe_token_hash,
                    a.vehicle_id,
                    COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
                    a.id AS appointment_id,
                    a.ro_id,
                    a.id::text AS entity_key
             FROM appointments a
             JOIN customers c ON c.id = a.customer_id
             LEFT JOIN vehicles v ON v.id = a.vehicle_id
             WHERE a.status IN ('REQUESTED', 'BOOKED', 'CONFIRMED')
               AND a.scheduled_start >= ($1::timestamptz + make_interval(hours => $2::int))
               AND a.scheduled_start <= ($1::timestamptz + make_interval(hours => $3::int))
             LIMIT 100`,
            [now.toISOString(), minHours, maxHours],
          );
          targets = apptTargets.rows;
        } else if (rule.rule_type === 'POST_VISIT_REVIEW' || rule.rule_type === 'OIL_SERVICE_DUE' || rule.rule_type === 'WIN_BACK_INACTIVE') {
          const ageDays = Math.max(1, rule.delay_days || rule.cadence_days || (rule.rule_type === 'POST_VISIT_REVIEW' ? 1 : 90));
          const roTargets = await client.query<AutomationTarget>(
            `SELECT DISTINCT ON (ro.customer_id)
                    ro.customer_id, c.first_name, c.phone_e164, c.email,
                    c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in,
                    c.unsubscribe_token_hash,
                    ro.vehicle_id,
                    COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
                    NULL::uuid AS appointment_id,
                    ro.id AS ro_id,
                    ro.id::text AS entity_key
             FROM repair_orders ro
             JOIN customers c ON c.id = ro.customer_id
             LEFT JOIN vehicles v ON v.id = ro.vehicle_id
             WHERE ro.lane_status IN ('INVOICED', 'CLOSED')
               AND ro.updated_at <= ($1::timestamptz - make_interval(days => $2::int))
             ORDER BY ro.customer_id, ro.updated_at DESC
             LIMIT 100`,
            [now.toISOString(), ageDays],
          );
          targets = roTargets.rows;
        } else {
          // DECLINED_JOB_FOLLOWUP
          const delayDays = Math.max(0, rule.delay_days || 7);
          const decTargets = await client.query<AutomationTarget>(
            `SELECT DISTINCT ON (ro.customer_id)
                    ro.customer_id, c.first_name, c.phone_e164, c.email,
                    c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in,
                    c.unsubscribe_token_hash,
                    ro.vehicle_id,
                    COALESCE(TRIM(CONCAT_WS(' ', v.year::text, v.make, v.model)), 'Your Vehicle') AS vehicle_label,
                    NULL::uuid AS appointment_id,
                    ro.id AS ro_id,
                    j.id::text AS entity_key
             FROM jobs j
             JOIN repair_orders ro ON ro.id = j.ro_id
             JOIN customers c ON c.id = ro.customer_id
             LEFT JOIN vehicles v ON v.id = ro.vehicle_id
             WHERE j.approval_status = 'DECLINED'
               AND j.updated_at <= ($1::timestamptz - make_interval(days => $2::int))
             ORDER BY ro.customer_id, j.updated_at DESC
             LIMIT 100`,
            [now.toISOString(), delayDays],
          );
          targets = decTargets.rows;
        }

        for (const t of targets) {
          for (const ch of targetChannels) {
            const dedupKey = `auto:${rule.rule_type}:${t.entity_key}:${ch}`;
            const unsubUrl = await ensureCustomerUnsubscribeUrl(
              client,
              session.shopId,
              t.customer_id,
              t.unsubscribe_token_hash,
              webBaseUrl,
            );
            const renderedBody = renderCampaignTemplate(rule.message_template, {
              first_name: t.first_name,
              shop_name: shop.name,
              vehicle: t.vehicle_label,
              promo_code: rule.promo_code ?? undefined,
              booking_url: bookingUrl,
              unsubscribe_url: unsubUrl,
            });

            let status: DeliveryStatus;
            let providerMessageId: string | null = null;
            let smsShareUri: string | null = null;
            let errorMessage: string | null = null;
            let sentAt: Date | null = null;

            const hasContact = ch === 'SMS' ? Boolean(t.phone_e164?.trim()) : Boolean(t.email?.trim());
            const optedIn = isTransactional
              ? ch === 'SMS'
                ? t.sms_opt_in
                : Boolean(t.email?.trim())
              : ch === 'SMS'
                ? t.marketing_sms_opt_in
                : t.marketing_email_opt_in;

            if (!hasContact) {
              status = 'SKIPPED_MISSING_CONTACT';
            } else if (!optedIn) {
              status = 'SKIPPED_OPT_OUT';
            } else if (!isTransactional && (await hasRecentMarketingCapHit(client, session.shopId, t.customer_id, now))) {
              status = 'SKIPPED_FREQUENCY_CAP';
            } else if (!isTransactional && !marketingWindowOpen) {
              status = 'DEFERRED_QUIET_HOURS';
            } else {
              const out = await dispatchSingleMessage(client, ctx, session.shopId, {
                channel: ch,
                toPhoneE164: t.phone_e164,
                toEmail: t.email,
                subjectLine: `${shop.name}: ${rule.name}`,
                body: renderedBody,
              });
              status = out.status;
              providerMessageId = out.providerMessageId;
              smsShareUri = out.smsShareUri;
              errorMessage = out.errorMessage;
              sentAt = out.status === 'SENT' || out.status === 'MANUAL_URI' ? now : null;
            }

            const insRes = await client.query<DbDeliveryRow>(
              `INSERT INTO campaign_deliveries (
                 shop_id, campaign_id, automation_rule_id, customer_id, vehicle_id,
                 appointment_id, ro_id, message_class, channel, status, dedup_key,
                 rendered_body, provider_message_id, sms_share_uri, error_message, sent_at
               ) VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
               ON CONFLICT (shop_id, dedup_key) DO UPDATE SET
                 status = EXCLUDED.status,
                 rendered_body = EXCLUDED.rendered_body,
                 provider_message_id = EXCLUDED.provider_message_id,
                 sms_share_uri = EXCLUDED.sms_share_uri,
                 error_message = EXCLUDED.error_message,
                 sent_at = EXCLUDED.sent_at
               WHERE campaign_deliveries.status = 'DEFERRED_QUIET_HOURS'
               RETURNING *`,
              [
                session.shopId,
                rule.id,
                t.customer_id,
                t.vehicle_id,
                t.appointment_id,
                t.ro_id,
                messageClass,
                ch,
                status,
                dedupKey,
                renderedBody,
                providerMessageId,
                smsShareUri,
                errorMessage,
                sentAt ? sentAt.toISOString() : null,
              ],
            );

            if (insRes.rows[0]) {
              deliveries.push(formatDeliveryDto(insRes.rows[0]));
              if (status === 'SENT' || status === 'MANUAL_URI') {
                sentCount += 1;
                await client.query(
                  `INSERT INTO customer_messages (
                     shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
                     body, from_contact, to_contact, provider_message_sid
                   ) VALUES ($1, $2, $3, NULL, 'OUTBOUND', $4, $5, 'SHOP_AUTOMATION', $6, $7)`,
                  [
                    session.shopId,
                    t.ro_id,
                    t.customer_id,
                    ch,
                    renderedBody,
                    ch === 'SMS' ? t.phone_e164 : t.email,
                    providerMessageId,
                  ],
                );
              } else if (status === 'DEFERRED_QUIET_HOURS') {
                deferredCount += 1;
              } else if (status === 'FAILED') {
                failedCount += 1;
              } else {
                skippedCount += 1;
              }
            }
          }
        }

        await client.query('UPDATE automation_rules SET last_run_at = $1, updated_at = now() WHERE id = $2', [
          now.toISOString(),
          rule.id,
        ]);
      }

      return {
        evaluated_rules: rulesRes.rows.length,
        deliveries,
        sent_count: sentCount,
        deferred_count: deferredCount,
        skipped_count: skippedCount,
        failed_count: failedCount,
      };
    });

    ctx.events.publish(session.shopId, 'campaign.updated', { kind: 'automation_run' });
    return reply.send(summary);
  });

  // --------------------------------------------------------------------------
  // Campaigns, Audience Preview, Send & Quiet Hours Drain
  // --------------------------------------------------------------------------

  app.get('/v1/campaigns', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const campRes = await client.query<DbCampaignRow>(
        `SELECT c.*, pc.code AS promo_code
         FROM campaigns c
         LEFT JOIN promo_coupons pc ON pc.id = c.promo_coupon_id
         ORDER BY c.created_at DESC`,
      );
      const campaigns = campRes.rows.map(formatCampaignDto);

      const delCountsRes = await client.query<{
        targeted_cnt: string;
        sent_cnt: string;
        suppressed_cnt: string;
        failed_cnt: string;
      }>(
        `SELECT COUNT(*)::bigint AS targeted_cnt,
                COUNT(*) FILTER (WHERE status IN ('SENT', 'MANUAL_URI'))::bigint AS sent_cnt,
                COUNT(*) FILTER (WHERE status IN ('SKIPPED_OPT_OUT', 'SKIPPED_FREQUENCY_CAP', 'SKIPPED_MISSING_CONTACT'))::bigint AS suppressed_cnt,
                COUNT(*) FILTER (WHERE status = 'FAILED')::bigint AS failed_cnt
         FROM campaign_deliveries
         WHERE campaign_id IS NOT NULL`,
      );
      const delRow = delCountsRes.rows[0];
      const totalTargeted = toBigInt(delRow?.targeted_cnt ?? '0');
      const totalSent = toBigInt(delRow?.sent_cnt ?? '0');
      const totalSuppressed = toBigInt(delRow?.suppressed_cnt ?? '0');
      const totalFailed = toBigInt(delRow?.failed_cnt ?? '0');

      const roRowsRes = await client.query<{
        promo_coupon_id: string | null;
        attributed_campaign_id: string | null;
        gross_cents: string;
        disc_cents: string;
      }>(
        `SELECT ro.promo_coupon_id,
                ro.attributed_campaign_id,
                COALESCE(
                  (SELECT inv.grand_total_cents::bigint FROM invoices inv
                   WHERE inv.ro_id = ro.id AND inv.status <> 'VOIDED'
                   ORDER BY inv.finalized_at DESC LIMIT 1),
                  (SELECT COALESCE(SUM(li.line_subtotal_cents), 0)::bigint
                   FROM line_items li
                   WHERE li.ro_id = ro.id AND li.line_type <> 'DISCOUNT'),
                  0::bigint
                ) AS gross_cents,
                COALESCE(
                  (SELECT SUM(ABS(li.line_subtotal_cents))::bigint
                   FROM line_items li
                   WHERE li.ro_id = ro.id AND li.line_type = 'DISCOUNT'),
                  0::bigint
                ) AS disc_cents
         FROM repair_orders ro
         WHERE ro.attributed_campaign_id IS NOT NULL OR ro.promo_coupon_id IS NOT NULL`,
      );

      const attributedRos = roRowsRes.rows
        .filter((r) => r.attributed_campaign_id !== null)
        .map((r) => ({
          invoiceGrandTotalCents: toBigInt(r.gross_cents) >= 0n ? toBigInt(r.gross_cents) : 0n,
          promoDiscountCents: toBigInt(r.disc_cents) >= 0n ? toBigInt(r.disc_cents) : 0n,
        }));
      const promoRedemptions = roRowsRes.rows.filter((r) => r.promo_coupon_id !== null).length;
      const totalDiscountCents = roRowsRes.rows.reduce(
        (acc, r) => acc + (toBigInt(r.disc_cents) >= 0n ? toBigInt(r.disc_cents) : 0n),
        0n,
      );

      const roiCalc = calculateCampaignRoiMetrics({
        recipientsTargeted: totalTargeted,
        sentCount: totalSent,
        suppressedCount: totalSuppressed,
        failedCount: totalFailed,
        attributedRos,
      });

      return {
        campaigns,
        roi: {
          sent_count: toSafeNumber(roiCalc.sentCount),
          promo_redemptions: promoRedemptions,
          attributed_ro_count: toSafeNumber(roiCalc.attributedRoCount),
          attributed_gross_revenue_cents: toSafeNumber(roiCalc.attributedGrossRevenueCents),
          attributed_discount_cents: toSafeNumber(totalDiscountCents),
          conversion_rate_bps: toSafeNumber(roiCalc.conversionRateBps),
          revenue_per_sent_cents: toSafeNumber(roiCalc.revenuePerSentCents),
        },
      };
    });

    return reply.send(out);
  });

  app.post('/v1/campaigns', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const body = CreateCampaignBodySchema.parse(request.body ?? {});

    const campaign = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let promoCode: string | null = null;
      if (body.promo_coupon_id) {
        const promoRes = await client.query<{ code: string }>(
          'SELECT code FROM promo_coupons WHERE id = $1',
          [body.promo_coupon_id],
        );
        if (!promoRes.rows[0]) {
          throw new ApiError(404, 'PROMO_NOT_FOUND', 'Linked promo coupon not found');
        }
        promoCode = promoRes.rows[0].code;
      }

      const res = await client.query<DbCampaignRow>(
        `INSERT INTO campaigns (
           shop_id, name, channel, segment_type, segment_filter_jsonb,
           subject_line, message_body, promo_coupon_id, status, scheduled_for,
           created_by_user_id
         ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, 'DRAFT', $9, $10)
         RETURNING *`,
        [
          session.shopId,
          body.name,
          body.channel,
          body.segment_type,
          JSON.stringify(body.segment_filter_jsonb ?? {}),
          body.subject_line ?? null,
          body.message_body,
          body.promo_coupon_id ?? null,
          body.scheduled_for ?? null,
          session.userId,
        ],
      );

      const formatted = formatCampaignDto({ ...res.rows[0]!, promo_code: promoCode });
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'campaign',
        entityId: formatted.id,
        action: 'CREATE_CAMPAIGN',
        after: formatted,
        ipAddress: request.ip,
      });
      return formatted;
    });

    ctx.events.publish(session.shopId, 'campaign.updated', {
      kind: 'campaign',
      campaignId: campaign.id,
    });
    return reply.code(201).send({ campaign });
  });

  app.post('/v1/campaigns/preview-audience', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = PreviewAudienceBodySchema.parse(request.body ?? {});
    const now = body.now_override_iso ? new Date(body.now_override_iso) : new Date();

    const preview = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{ timezone: string }>(
        'SELECT timezone FROM shops WHERE id = $1',
        [session.shopId],
      );
      const timezone = shopRes.rows[0]?.timezone ?? 'America/Los_Angeles';
      const candidates = await querySegmentCandidates(
        client,
        session.shopId,
        body.segment_type,
        body.segment_filter_jsonb ?? {},
      );

      let reachable = 0;
      let optedOut = 0;
      let freqCapped = 0;
      let missingContact = 0;

      for (const c of candidates) {
        const hasContact =
          body.channel === 'SMS' ? Boolean(c.phone_e164?.trim()) : Boolean(c.email?.trim());
        const optedIn =
          body.channel === 'SMS' ? c.marketing_sms_opt_in : c.marketing_email_opt_in;

        if (!hasContact) {
          missingContact += 1;
        } else if (!optedIn) {
          optedOut += 1;
        } else if (await hasRecentMarketingCapHit(client, session.shopId, c.customer_id, now)) {
          freqCapped += 1;
        } else {
          reachable += 1;
        }
      }

      return CampaignReachabilityPreviewSchema.parse({
        total_matching: candidates.length,
        reachable_count: reachable,
        opted_out_count: optedOut,
        frequency_capped_count: freqCapped,
        missing_contact_count: missingContact,
        within_quiet_hours: !isWithinLegalMarketingWindow(now, timezone),
      });
    });

    return reply.send(preview);
  });

  app.post('/v1/campaigns/:id/send', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const { id } = request.params as { id: string };
    const body = SendCampaignBodySchema.parse(request.body ?? {});
    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key || null;

    const now = body.now_override_iso ? new Date(body.now_override_iso) : new Date();

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (idempotencyKey) {
        const existingIdem = await client.query<{
          request_hash: string;
          response_status: number;
          response_jsonb: Record<string, unknown>;
        }>(
          `SELECT request_hash, response_status, response_jsonb
           FROM idempotency_keys
           WHERE shop_id = $1 AND scope = 'CAMPAIGN_SEND' AND idempotency_key = $2`,
          [session.shopId, idempotencyKey],
        );
        if (existingIdem.rows[0]) {
          const reqHash = sha256Json({ campaignId: id });
          if (existingIdem.rows[0].request_hash !== reqHash) {
            throw new ApiError(
              409,
              'IDEMPOTENCY_KEY_REUSED',
              'Idempotency-Key was already used for a different campaign',
            );
          }
          return {
            status: existingIdem.rows[0].response_status,
            payload: { ...existingIdem.rows[0].response_jsonb, idempotent_replay: true },
            replayed: true,
          };
        }
      }

      const campRes = await client.query<DbCampaignRow>(
        `SELECT * FROM campaigns WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const campaign = campRes.rows[0];
      if (!campaign) {
        throw new ApiError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
      }
      if (campaign.status === 'SENT' || campaign.status === 'CANCELLED') {
        throw new ApiError(
          409,
          'CAMPAIGN_ALREADY_SENT',
          `Campaign has already been finalized with status ${campaign.status}`,
        );
      }

      const shopRes = await client.query<{
        name: string;
        public_slug: string | null;
        timezone: string;
      }>('SELECT name, public_slug, timezone FROM shops WHERE id = $1', [session.shopId]);
      const shop = shopRes.rows[0]!;
      const bookingUrl = `${webBaseUrl.replace(/\/+$/, '')}/book/${shop.public_slug ?? session.shopId}`;

      let promoCode: string | null = null;
      if (campaign.promo_coupon_id) {
        const promoRes = await client.query<{ code: string }>(
          'SELECT code FROM promo_coupons WHERE id = $1',
          [campaign.promo_coupon_id],
        );
        promoCode = promoRes.rows[0]?.code ?? null;
      }

      const filter = CampaignSegmentFilterSchema.safeParse(campaign.segment_filter_jsonb ?? {});
      const candidates = await querySegmentCandidates(
        client,
        session.shopId,
        campaign.segment_type,
        filter.success ? filter.data : {},
      );

      const marketingWindowOpen = isWithinLegalMarketingWindow(now, shop.timezone);
      const deliveries: CampaignDeliveryDto[] = [];

      for (const c of candidates) {
        const dedupKey = `camp:${campaign.id}:${c.customer_id}`;
        const unsubUrl = await ensureCustomerUnsubscribeUrl(
          client,
          session.shopId,
          c.customer_id,
          c.unsubscribe_token_hash,
          webBaseUrl,
        );
        const renderedBody = renderCampaignTemplate(campaign.message_body, {
          first_name: c.first_name,
          shop_name: shop.name,
          vehicle: c.vehicle_label,
          promo_code: promoCode ?? undefined,
          booking_url: bookingUrl,
          unsubscribe_url: unsubUrl,
        });

        let status: DeliveryStatus;
        let providerMessageId: string | null = null;
        let smsShareUri: string | null = null;
        let errorMessage: string | null = null;
        let sentAt: Date | null = null;

        const hasContact =
          campaign.channel === 'SMS' ? Boolean(c.phone_e164?.trim()) : Boolean(c.email?.trim());
        const optedIn =
          campaign.channel === 'SMS' ? c.marketing_sms_opt_in : c.marketing_email_opt_in;

        if (!hasContact) {
          status = 'SKIPPED_MISSING_CONTACT';
        } else if (!optedIn) {
          status = 'SKIPPED_OPT_OUT';
        } else if (await hasRecentMarketingCapHit(client, session.shopId, c.customer_id, now)) {
          status = 'SKIPPED_FREQUENCY_CAP';
        } else if (!marketingWindowOpen) {
          status = 'DEFERRED_QUIET_HOURS';
        } else {
          const outMsg = await dispatchSingleMessage(client, ctx, session.shopId, {
            channel: campaign.channel,
            toPhoneE164: c.phone_e164,
            toEmail: c.email,
            subjectLine: campaign.subject_line ?? campaign.name,
            body: renderedBody,
          });
          status = outMsg.status;
          providerMessageId = outMsg.providerMessageId;
          smsShareUri = outMsg.smsShareUri;
          errorMessage = outMsg.errorMessage;
          sentAt = outMsg.status === 'SENT' || outMsg.status === 'MANUAL_URI' ? now : null;
        }

        const insRes = await client.query<DbDeliveryRow>(
          `INSERT INTO campaign_deliveries (
             shop_id, campaign_id, automation_rule_id, customer_id, vehicle_id,
             appointment_id, ro_id, message_class, channel, status, dedup_key,
             rendered_body, provider_message_id, sms_share_uri, error_message, sent_at
           ) VALUES ($1, $2, NULL, $3, $4, NULL, $5, 'MARKETING', $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (shop_id, dedup_key) DO UPDATE SET
             status = EXCLUDED.status,
             rendered_body = EXCLUDED.rendered_body,
             provider_message_id = EXCLUDED.provider_message_id,
             sms_share_uri = EXCLUDED.sms_share_uri,
             error_message = EXCLUDED.error_message,
             sent_at = EXCLUDED.sent_at
           WHERE campaign_deliveries.status = 'DEFERRED_QUIET_HOURS'
           RETURNING *`,
          [
            session.shopId,
            campaign.id,
            c.customer_id,
            c.vehicle_id,
            c.ro_id,
            campaign.channel,
            status,
            dedupKey,
            renderedBody,
            providerMessageId,
            smsShareUri,
            errorMessage,
            sentAt ? sentAt.toISOString() : null,
          ],
        );

        if (insRes.rows[0]) {
          deliveries.push(formatDeliveryDto(insRes.rows[0]));
          if (status === 'SENT' || status === 'MANUAL_URI') {
            await client.query(
              `INSERT INTO customer_messages (
                 shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
                 body, from_contact, to_contact, provider_message_sid
               ) VALUES ($1, $2, $3, $4, 'OUTBOUND', $5, $6, 'CAMPAIGN_BLAST', $7, $8)`,
              [
                session.shopId,
                c.ro_id,
                c.customer_id,
                session.userId,
                campaign.channel,
                renderedBody,
                campaign.channel === 'SMS' ? c.phone_e164 : c.email,
                providerMessageId,
              ],
            );
          }
        }
      }

      await reconcileCampaignCounters(client, session.shopId, campaign.id, now);
      const updatedCampRes = await client.query<DbCampaignRow>(
        `SELECT c.*, pc.code AS promo_code
         FROM campaigns c
         LEFT JOIN promo_coupons pc ON pc.id = c.promo_coupon_id
         WHERE c.id = $1`,
        [campaign.id],
      );
      const updatedCampaign = formatCampaignDto(updatedCampRes.rows[0]!);
      const responsePayload = {
        campaign: updatedCampaign,
        deliveries,
      };

      if (idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_keys (
             shop_id, scope, idempotency_key, request_hash, response_status, response_jsonb
           ) VALUES ($1, 'CAMPAIGN_SEND', $2, $3, 200, $4::jsonb)`,
          [
            session.shopId,
            idempotencyKey,
            sha256Json({ campaignId: id }),
            JSON.stringify(responsePayload),
          ],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'campaign',
        entityId: campaign.id,
        action: 'SEND_CAMPAIGN',
        after: {
          status: updatedCampaign.status,
          recipients_targeted: updatedCampaign.recipients_targeted,
          sent_count: updatedCampaign.sent_count,
          suppressed_count: updatedCampaign.suppressed_count,
        },
        ipAddress: request.ip,
      });

      return { status: 200, payload: responsePayload, replayed: false };
    });

    if (!out.replayed) {
      ctx.events.publish(session.shopId, 'campaign.updated', {
        kind: 'campaign_send',
        campaignId: id,
      });
    }
    return reply.code(out.status).send(out.payload);
  });

  app.post('/v1/campaigns/drain-deferred', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const body = RunAutomationsBodySchema.parse(request.body ?? {});
    const now = body.now_override_iso ? new Date(body.now_override_iso) : new Date();

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{ timezone: string }>(
        'SELECT timezone FROM shops WHERE id = $1',
        [session.shopId],
      );
      const timezone = shopRes.rows[0]?.timezone ?? 'America/Los_Angeles';

      const pendingRes = await client.query<
        DbDeliveryRow & {
          phone_e164: string | null;
          email: string | null;
          marketing_sms_opt_in: boolean;
          marketing_email_opt_in: boolean;
          subject_line: string | null;
        }
      >(
        `SELECT cd.*, c.phone_e164, c.email, c.marketing_sms_opt_in, c.marketing_email_opt_in,
                camp.subject_line
         FROM campaign_deliveries cd
         JOIN customers c ON c.id = cd.customer_id
         LEFT JOIN campaigns camp ON camp.id = cd.campaign_id
         WHERE cd.status = 'DEFERRED_QUIET_HOURS'
         ORDER BY cd.created_at ASC
         FOR UPDATE OF cd SKIP LOCKED`,
      );

      if (!isWithinLegalMarketingWindow(now, timezone)) {
        return {
          deliveries: [] as CampaignDeliveryDto[],
          sent_count: 0,
          deferred_count: pendingRes.rows.length,
          skipped_count: 0,
          failed_count: 0,
        };
      }

      const deliveries: CampaignDeliveryDto[] = [];
      const touchedCampaignIds = new Set<string>();
      let sentCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const row of pendingRes.rows) {
        if (row.campaign_id) touchedCampaignIds.add(row.campaign_id);

        const hasContact =
          row.channel === 'SMS' ? Boolean(row.phone_e164?.trim()) : Boolean(row.email?.trim());
        const optedIn =
          row.channel === 'SMS' ? row.marketing_sms_opt_in : row.marketing_email_opt_in;

        let nextStatus: DeliveryStatus;
        let providerMessageId: string | null = null;
        let smsShareUri: string | null = null;
        let errorMessage: string | null = null;
        let sentAt: Date | null = null;

        if (!hasContact) {
          nextStatus = 'SKIPPED_MISSING_CONTACT';
        } else if (!optedIn) {
          nextStatus = 'SKIPPED_OPT_OUT';
        } else if (await hasRecentMarketingCapHit(client, session.shopId, row.customer_id, now)) {
          nextStatus = 'SKIPPED_FREQUENCY_CAP';
        } else {
          const dispatched = await dispatchSingleMessage(client, ctx, session.shopId, {
            channel: row.channel,
            toPhoneE164: row.phone_e164,
            toEmail: row.email,
            subjectLine: row.subject_line ?? 'Shop Update',
            body: row.rendered_body,
          });
          nextStatus = dispatched.status;
          providerMessageId = dispatched.providerMessageId;
          smsShareUri = dispatched.smsShareUri;
          errorMessage = dispatched.errorMessage;
          sentAt = dispatched.status === 'SENT' || dispatched.status === 'MANUAL_URI' ? now : null;
        }

        const updRes = await client.query<DbDeliveryRow>(
          `UPDATE campaign_deliveries
           SET status = $1,
               provider_message_id = $2,
               sms_share_uri = $3,
               error_message = $4,
               sent_at = $5
           WHERE id = $6
           RETURNING *`,
          [
            nextStatus,
            providerMessageId,
            smsShareUri,
            errorMessage,
            sentAt ? sentAt.toISOString() : null,
            row.id,
          ],
        );

        deliveries.push(formatDeliveryDto(updRes.rows[0]!));
        if (nextStatus === 'SENT' || nextStatus === 'MANUAL_URI') {
          sentCount += 1;
          await client.query(
            `INSERT INTO customer_messages (
               shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
               body, from_contact, to_contact, provider_message_sid
             ) VALUES ($1, $2, $3, NULL, 'OUTBOUND', $4, $5, 'CAMPAIGN_BLAST', $6, $7)`,
            [
              session.shopId,
              row.ro_id,
              row.customer_id,
              row.channel,
              row.rendered_body,
              row.channel === 'SMS' ? row.phone_e164 : row.email,
              providerMessageId,
            ],
          );
        } else if (nextStatus === 'FAILED') {
          failedCount += 1;
        } else {
          skippedCount += 1;
        }
      }

      for (const campId of touchedCampaignIds) {
        await reconcileCampaignCounters(client, session.shopId, campId, now);
      }

      return {
        deliveries,
        sent_count: sentCount,
        deferred_count: 0,
        skipped_count: skippedCount,
        failed_count: failedCount,
      };
    });

    ctx.events.publish(session.shopId, 'campaign.updated', { kind: 'drain_deferred' });
    return reply.send(summary);
  });

  // --------------------------------------------------------------------------
  // Zero-PII Public Marketing Unsubscribe
  // --------------------------------------------------------------------------

  app.get('/v1/public/unsubscribe/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw new ApiError(404, 'UNSUBSCRIBE_TOKEN_NOT_FOUND', 'Invalid unsubscribe token');
    }
    const tokenHash = createHash('sha256').update(cleanToken).digest();

    const res = await ctx.portalPool.query<{
      shop_id: string;
      customer_id: string;
      shop_name: string;
      marketing_sms_opt_in: boolean;
      marketing_email_opt_in: boolean;
    }>('SELECT * FROM public.resolve_unsubscribe_token($1)', [tokenHash]);

    const row = res.rows[0];
    if (!row) {
      throw new ApiError(404, 'UNSUBSCRIBE_TOKEN_NOT_FOUND', 'Unsubscribe link is invalid or expired');
    }

    return reply.send(
      PublicUnsubscribeStatusDTOSchema.parse({
        valid: true,
        shop_name: row.shop_name,
        marketing_sms_opt_in: Boolean(row.marketing_sms_opt_in),
        marketing_email_opt_in: Boolean(row.marketing_email_opt_in),
      }),
    );
  });

  app.post('/v1/public/unsubscribe/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const cleanToken = token.trim();
    if (!cleanToken) {
      throw new ApiError(404, 'UNSUBSCRIBE_TOKEN_NOT_FOUND', 'Invalid unsubscribe token');
    }
    const body = PublicUnsubscribeActionBodySchema.parse(request.body ?? { channel: 'ALL' });
    const tokenHash = createHash('sha256').update(cleanToken).digest();

    const resolvedRes = await ctx.portalPool.query<{
      shop_id: string;
      customer_id: string;
      shop_name: string;
      marketing_sms_opt_in: boolean;
      marketing_email_opt_in: boolean;
    }>('SELECT * FROM public.resolve_unsubscribe_token($1)', [tokenHash]);
    const resolved = resolvedRes.rows[0];
    if (!resolved) {
      throw new ApiError(404, 'UNSUBSCRIBE_TOKEN_NOT_FOUND', 'Unsubscribe link is invalid or expired');
    }

    const updated = await runTenantTx(ctx, resolved.shop_id, 'portal_guest', async (client) => {
      const optOutSms = body.channel === 'SMS' || body.channel === 'ALL';
      const optOutEmail = body.channel === 'EMAIL' || body.channel === 'ALL';

      const updRes = await client.query<{
        marketing_sms_opt_in: boolean;
        marketing_email_opt_in: boolean;
      }>(
        `UPDATE customers
         SET marketing_sms_opt_in = CASE WHEN $1 THEN false ELSE marketing_sms_opt_in END,
             marketing_email_opt_in = CASE WHEN $2 THEN false ELSE marketing_email_opt_in END,
             marketing_opt_in_updated_at = now(),
             updated_at = now()
         WHERE id = $3
         RETURNING marketing_sms_opt_in, marketing_email_opt_in`,
        [optOutSms, optOutEmail, resolved.customer_id],
      );

      await appendAuditLog(client, {
        shopId: resolved.shop_id,
        actorUserId: null,
        actorRole: 'PORTAL_CUSTOMER',
        entityType: 'customer',
        entityId: resolved.customer_id,
        action: 'PUBLIC_MARKETING_UNSUBSCRIBE',
        after: {
          channel: body.channel,
          marketing_sms_opt_in: updRes.rows[0]!.marketing_sms_opt_in,
          marketing_email_opt_in: updRes.rows[0]!.marketing_email_opt_in,
        },
        ipAddress: request.ip,
      });

      return updRes.rows[0]!;
    });

    return reply.send({
      unsubscribed: true,
      shop_name: resolved.shop_name,
      marketing_sms_opt_in: Boolean(updated.marketing_sms_opt_in),
      marketing_email_opt_in: Boolean(updated.marketing_email_opt_in),
    });
  });
}

export { formatPromoBadge };
