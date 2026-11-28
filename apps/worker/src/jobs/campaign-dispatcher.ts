import { createHash, randomBytes } from 'node:crypto';
import {
  isWithinLegalMarketingWindow,
  isWithinTcpQuietHours,
  renderCampaignTemplate,
  type AutomationRuleType,
  type CampaignChannel,
  type CampaignSegmentType,
  type DeliveryMessageClass,
  type DeliveryStatus,
} from '@openmechanic/contracts';
import type { PoolClient } from 'pg';

export interface QuietHoursCheckResult {
  allowed: boolean;
  withinQuietHours: boolean;
  localHour: number;
  localMinute: number;
}

/**
 * Checks whether `now` falls inside the legal TCPA marketing window [08:00, 20:00)
 * in the shop's configured IANA timezone.
 */
export function isWithinShopQuietHours(now: Date, timeZone: string): QuietHoursCheckResult {
  let safeTz = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
  } catch {
    safeTz = 'America/Los_Angeles';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);

  const rawHour = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10);
  const localHour = rawHour === 24 ? 0 : rawHour;
  const localMinute = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10);
  const withinQuietHours = isWithinTcpQuietHours(now, safeTz);
  const allowed = isWithinLegalMarketingWindow(now, safeTz);

  return {
    allowed,
    withinQuietHours,
    localHour,
    localMinute,
  };
}

export interface RecipientComplianceCustomer {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone_e164: string | null;
  email: string | null;
  sms_opt_in: boolean;
  marketing_sms_opt_in: boolean;
  marketing_email_opt_in: boolean;
  unsubscribe_token_hash: Buffer | null;
}

export interface RecipientComplianceGateInput {
  messageClass: DeliveryMessageClass;
  channel: CampaignChannel;
  now: Date;
  shopTimezone: string;
  customer: Pick<
    RecipientComplianceCustomer,
    'sms_opt_in' | 'marketing_sms_opt_in' | 'marketing_email_opt_in' | 'phone_e164' | 'email'
  >;
  hasRecentMarketingDelivery14d: boolean;
}

export type RecipientComplianceGateDecision =
  | { eligible: true }
  | {
      eligible: false;
      status:
        | 'SKIPPED_OPT_OUT'
        | 'SKIPPED_MISSING_CONTACT'
        | 'DEFERRED_QUIET_HOURS'
        | 'SKIPPED_FREQUENCY_CAP';
      reason: string;
    };

/**
 * Pure compliance gate enforcing TCPA consent segregation, quiet hours, and 14-day caps.
 */
export function evaluateRecipientComplianceGate(
  input: RecipientComplianceGateInput,
): RecipientComplianceGateDecision {
  if (input.messageClass === 'TRANSACTIONAL') {
    if (input.channel === 'SMS') {
      if (!input.customer.sms_opt_in) {
        return {
          eligible: false,
          status: 'SKIPPED_OPT_OUT',
          reason: 'Customer transactional sms_opt_in is false',
        };
      }
      if (!input.customer.phone_e164?.trim()) {
        return {
          eligible: false,
          status: 'SKIPPED_MISSING_CONTACT',
          reason: 'Customer phone_e164 is missing',
        };
      }
      return { eligible: true };
    }

    if (!input.customer.email?.trim()) {
      return {
        eligible: false,
        status: 'SKIPPED_MISSING_CONTACT',
        reason: 'Customer email is missing',
      };
    }
    return { eligible: true };
  }

  // MARKETING messages strictly require marketing_sms_opt_in / marketing_email_opt_in
  if (input.channel === 'SMS') {
    if (!input.customer.marketing_sms_opt_in) {
      return {
        eligible: false,
        status: 'SKIPPED_OPT_OUT',
        reason: 'Customer marketing_sms_opt_in is false',
      };
    }
    if (!input.customer.phone_e164?.trim()) {
      return {
        eligible: false,
        status: 'SKIPPED_MISSING_CONTACT',
        reason: 'Customer phone_e164 is missing',
      };
    }
  } else {
    if (!input.customer.marketing_email_opt_in) {
      return {
        eligible: false,
        status: 'SKIPPED_OPT_OUT',
        reason: 'Customer marketing_email_opt_in is false',
      };
    }
    if (!input.customer.email?.trim()) {
      return {
        eligible: false,
        status: 'SKIPPED_MISSING_CONTACT',
        reason: 'Customer email is missing',
      };
    }
  }

  const quietCheck = isWithinShopQuietHours(input.now, input.shopTimezone);
  if (!quietCheck.allowed) {
    return {
      eligible: false,
      status: 'DEFERRED_QUIET_HOURS',
      reason: `Shop local time ${String(quietCheck.localHour).padStart(2, '0')}:${String(quietCheck.localMinute).padStart(2, '0')} is outside 08:00-20:00`,
    };
  }

  if (input.hasRecentMarketingDelivery14d) {
    return {
      eligible: false,
      status: 'SKIPPED_FREQUENCY_CAP',
      reason: 'Customer received a marketing delivery within the last 14 days',
    };
  }

  return { eligible: true };
}

export interface CampaignDeliverySendRequest {
  channel: CampaignChannel;
  messageClass: DeliveryMessageClass;
  toPhoneE164: string | null;
  toEmail: string | null;
  subject: string | null;
  body: string;
  unsubscribeUrl: string | null;
}

export interface CampaignDeliverySendResponse {
  status: 'SENT' | 'MANUAL_URI' | 'FAILED';
  providerMessageId: string | null;
  smsShareUri: string | null;
  errorMessage: string | null;
}

export interface CampaignDispatchContext {
  appOrigin?: string;
  sendDelivery?: (
    req: CampaignDeliverySendRequest,
  ) => Promise<CampaignDeliverySendResponse>;
}

export interface CampaignDispatchResult {
  shop_id: string;
  campaign_id: string | null;
  status: 'SENT' | 'SCHEDULED' | 'COMPLETED';
  recipients_targeted: number;
  sent_count: number;
  failed_count: number;
  suppressed_count: number;
  deferred_count: number;
}

export interface DeferredDrainResult {
  shop_id: string;
  checked_count: number;
  sent_count: number;
  suppressed_count: number;
  failed_count: number;
  deferred_remaining: number;
}

export interface AutomationSweepResult {
  shop_id: string;
  rules_evaluated: number;
  sent_count: number;
  suppressed_count: number;
  deferred_count: number;
  failed_count: number;
}

function appendComplianceFooter(
  body: string,
  channel: CampaignChannel,
  messageClass: DeliveryMessageClass,
  unsubscribeUrl: string | null,
): string {
  const trimmed = body.trim();
  if (channel === 'SMS') {
    if (/reply\s+stop/i.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}\n\nReply STOP to opt out.`;
  }
  if (messageClass === 'MARKETING' && unsubscribeUrl && !trimmed.includes(unsubscribeUrl)) {
    return `${trimmed}\n\nUnsubscribe: ${unsubscribeUrl}`;
  }
  return trimmed;
}

function buildCampaignSmsShareUri(toPhoneE164: string, body: string): string {
  const sanitizedPhone = toPhoneE164.trim().replace(/[^\d+]/g, '');
  return `sms:${sanitizedPhone}?&body=${encodeURIComponent(body)}`;
}

function defaultCampaignTransport(req: CampaignDeliverySendRequest): CampaignDeliverySendResponse {
  if (req.channel === 'SMS' && req.toPhoneE164) {
    return {
      status: 'MANUAL_URI',
      providerMessageId: null,
      smsShareUri: buildCampaignSmsShareUri(req.toPhoneE164, req.body),
      errorMessage: null,
    };
  }
  return {
    status: 'SENT',
    providerMessageId: `local-${req.channel.toLowerCase()}-${randomBytes(6).toString('hex')}`,
    smsShareUri: null,
    errorMessage: null,
  };
}

async function ensureCustomerUnsubscribeUrl(
  client: PoolClient,
  shopId: string,
  customerId: string,
  existingHash: Buffer | null,
  appOrigin: string,
): Promise<string> {
  if (existingHash !== null) {
    // Rotate a fresh token only when none exists; when a hash already exists, keep link route valid
    // without minting and invalidating previously emailed hashes.
    return `${appOrigin}/unsubscribe`;
  }
  const rawToken = randomBytes(24).toString('hex');
  const tokenHash = createHash('sha256').update(rawToken).digest();
  await client.query(
    `UPDATE public.customers
     SET unsubscribe_token_hash = $1
     WHERE shop_id = $2 AND id = $3 AND unsubscribe_token_hash IS NULL`,
    [tokenHash, shopId, customerId],
  );
  return `${appOrigin}/unsubscribe/${rawToken}`;
}

async function upsertDeliveryRecord(
  client: PoolClient,
  params: {
    shopId: string;
    campaignId: string | null;
    automationRuleId: string | null;
    customerId: string;
    vehicleId: string | null;
    appointmentId: string | null;
    roId: string | null;
    messageClass: DeliveryMessageClass;
    channel: CampaignChannel;
    status: DeliveryStatus;
    dedupKey: string;
    renderedBody: string;
    providerMessageId: string | null;
    smsShareUri: string | null;
    errorMessage: string | null;
    sentAt: Date | null;
  },
): Promise<{ id: string; status: DeliveryStatus } | null> {
  const res = await client.query<{ id: string; status: DeliveryStatus }>(
    `INSERT INTO public.campaign_deliveries (
       shop_id, campaign_id, automation_rule_id, customer_id,
       vehicle_id, appointment_id, ro_id, message_class, channel, status,
       dedup_key, rendered_body, provider_message_id, sms_share_uri, error_message, sent_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (shop_id, dedup_key) DO UPDATE SET
       status = EXCLUDED.status,
       rendered_body = EXCLUDED.rendered_body,
       provider_message_id = EXCLUDED.provider_message_id,
       sms_share_uri = EXCLUDED.sms_share_uri,
       error_message = EXCLUDED.error_message,
       sent_at = EXCLUDED.sent_at
     WHERE public.campaign_deliveries.status = 'DEFERRED_QUIET_HOURS'
     RETURNING id, status`,
    [
      params.shopId,
      params.campaignId,
      params.automationRuleId,
      params.customerId,
      params.vehicleId,
      params.appointmentId,
      params.roId,
      params.messageClass,
      params.channel,
      params.status,
      params.dedupKey,
      params.renderedBody,
      params.providerMessageId,
      params.smsShareUri,
      params.errorMessage,
      params.sentAt ? params.sentAt.toISOString() : null,
    ],
  );
  return res.rows[0] ?? null;
}

async function logOutboundCustomerMessage(
  client: PoolClient,
  params: {
    shopId: string;
    roId: string | null;
    customerId: string;
    channel: CampaignChannel;
    body: string;
    toContact: string | null;
    providerMessageSid: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO public.customer_messages (
       shop_id, ro_id, customer_id, advisor_user_id,
       direction, channel, body, from_contact, to_contact, provider_message_sid
     ) VALUES ($1, $2, $3, NULL, 'OUTBOUND', $4, $5, 'SHOP_AUTOMATION', $6, $7)`,
    [
      params.shopId,
      params.roId,
      params.customerId,
      params.channel,
      params.body,
      params.toContact,
      params.providerMessageSid,
    ],
  );
}

/**
 * Reconciles campaign counters deterministically via GROUP BY status so deferred drains
 * and retries never double-count.
 */
export async function reconcileCampaignCounters(
  client: PoolClient,
  shopId: string,
  campaignId: string,
  now: Date,
): Promise<{
  recipients_targeted: number;
  sent_count: number;
  failed_count: number;
  suppressed_count: number;
  deferred_count: number;
  status: 'SENT' | 'SCHEDULED';
}> {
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
  const nextStatus: 'SENT' | 'SCHEDULED' = deferredCount > 0 ? 'SCHEDULED' : 'SENT';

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
    [
      targeted,
      sentCount,
      failedCount,
      suppressedCount,
      nextStatus,
      now.toISOString(),
      shopId,
      campaignId,
    ],
  );

  return {
    recipients_targeted: targeted,
    sent_count: sentCount,
    failed_count: failedCount,
    suppressed_count: suppressedCount,
    deferred_count: deferredCount,
    status: nextStatus,
  };
}

async function loadShopContext(
  client: PoolClient,
  shopId: string,
): Promise<{ name: string; timezone: string }> {
  const res = await client.query<{ name: string; timezone: string }>(
    `SELECT name, timezone FROM public.shops WHERE id = $1 LIMIT 1`,
    [shopId],
  );
  return {
    name: res.rows[0]?.name ?? 'Service Shop',
    timezone: res.rows[0]?.timezone ?? 'America/Los_Angeles',
  };
}

async function hasRecentMarketingDelivery(
  client: PoolClient,
  shopId: string,
  customerId: string,
  now: Date,
): Promise<boolean> {
  const cutoffIso = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const res = await client.query<{ id: string }>(
    `SELECT id
     FROM public.campaign_deliveries
     WHERE shop_id = $1
       AND customer_id = $2
       AND message_class = 'MARKETING'
       AND status IN ('SENT', 'MANUAL_URI')
       AND sent_at >= $3::timestamptz
     LIMIT 1`,
    [shopId, customerId, cutoffIso],
  );
  return res.rows.length > 0;
}

async function loadSegmentCustomers(
  client: PoolClient,
  shopId: string,
  segmentType: CampaignSegmentType,
  segmentFilter: Record<string, unknown>,
): Promise<RecipientComplianceCustomer[]> {
  if (segmentType === 'FLEET_ACCOUNTS') {
    const res = await client.query<RecipientComplianceCustomer>(
      `SELECT id, first_name, last_name, phone_e164, email,
              sms_opt_in, marketing_sms_opt_in, marketing_email_opt_in, unsubscribe_token_hash
       FROM public.customers
       WHERE shop_id = $1 AND customer_type = 'FLEET'
       ORDER BY created_at ASC`,
      [shopId],
    );
    return res.rows;
  }
  if (segmentType === 'RETAIL_ONLY') {
    const res = await client.query<RecipientComplianceCustomer>(
      `SELECT id, first_name, last_name, phone_e164, email,
              sms_opt_in, marketing_sms_opt_in, marketing_email_opt_in, unsubscribe_token_hash
       FROM public.customers
       WHERE shop_id = $1 AND customer_type = 'RETAIL'
       ORDER BY created_at ASC`,
      [shopId],
    );
    return res.rows;
  }
  if (segmentType === 'VEHICLE_MAKE' && typeof segmentFilter.make === 'string' && segmentFilter.make.trim()) {
    const res = await client.query<RecipientComplianceCustomer>(
      `SELECT DISTINCT c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash
       FROM public.customers c
       JOIN public.vehicles v ON v.customer_id = c.id AND v.shop_id = c.shop_id
       WHERE c.shop_id = $1 AND lower(COALESCE(v.make, '')) = lower($2)`,
      [shopId, segmentFilter.make.trim()],
    );
    return res.rows;
  }
  if (segmentType === 'DECLINED_WORK') {
    const res = await client.query<RecipientComplianceCustomer>(
      `SELECT DISTINCT c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash
       FROM public.customers c
       JOIN public.repair_orders ro ON ro.customer_id = c.id AND ro.shop_id = c.shop_id
       JOIN public.jobs j ON j.ro_id = ro.id AND j.shop_id = ro.shop_id
       WHERE c.shop_id = $1 AND j.approval_status IN ('DECLINED', 'DEFERRED') AND ro.lane_status <> 'VOIDED'`,
      [shopId],
    );
    return res.rows;
  }
  if (segmentType === 'DUE_OIL_SERVICE') {
    const res = await client.query<RecipientComplianceCustomer>(
      `SELECT DISTINCT c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash
       FROM public.customers c
       JOIN public.repair_orders ro ON ro.customer_id = c.id AND ro.shop_id = c.shop_id
       WHERE c.shop_id = $1 AND ro.lane_status = 'CLOSED' AND ro.updated_at <= now() - interval '90 days'`,
      [shopId],
    );
    return res.rows;
  }
  if (segmentType === 'INACTIVE_180D') {
    const minDays =
      typeof segmentFilter.min_days_since_visit === 'number' && segmentFilter.min_days_since_visit > 0
        ? Math.trunc(segmentFilter.min_days_since_visit)
        : 180;
    const res = await client.query<RecipientComplianceCustomer>(
      `SELECT c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash
       FROM public.customers c
       WHERE c.shop_id = $1
         AND NOT EXISTS (
           SELECT 1 FROM public.repair_orders ro
           WHERE ro.shop_id = c.shop_id AND ro.customer_id = c.id
             AND ro.updated_at >= now() - make_interval(days => $2::int)
         )`,
      [shopId, minDays],
    );
    return res.rows;
  }

  const res = await client.query<RecipientComplianceCustomer>(
    `SELECT id, first_name, last_name, phone_e164, email,
            sms_opt_in, marketing_sms_opt_in, marketing_email_opt_in, unsubscribe_token_hash
     FROM public.customers
     WHERE shop_id = $1
     ORDER BY created_at ASC`,
    [shopId],
  );
  return res.rows;
}

/**
 * Dispatches either a specific campaign or enabled lifecycle automation rules for one shop
 * inside an active RLS transaction.
 */
export async function dispatchShopCampaignOrRules(
  client: PoolClient,
  ctx: CampaignDispatchContext,
  shopId: string,
  options: { campaignId?: string; now?: Date },
): Promise<CampaignDispatchResult> {
  const now = options.now ?? new Date();
  if (!options.campaignId) {
    const sweep = await runShopAutomationSweep(client, ctx, shopId, now);
    return {
      shop_id: shopId,
      campaign_id: null,
      status: 'COMPLETED',
      recipients_targeted:
        sweep.sent_count + sweep.suppressed_count + sweep.deferred_count + sweep.failed_count,
      sent_count: sweep.sent_count,
      failed_count: sweep.failed_count,
      suppressed_count: sweep.suppressed_count,
      deferred_count: sweep.deferred_count,
    };
  }

  const appOrigin = (ctx.appOrigin ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const shop = await loadShopContext(client, shopId);
  const campaignRes = await client.query<{
    id: string;
    channel: CampaignChannel;
    segment_type: CampaignSegmentType;
    segment_filter_jsonb: Record<string, unknown>;
    subject_line: string | null;
    message_body: string;
    promo_code: string | null;
  }>(
    `SELECT c.id, c.channel, c.segment_type, c.segment_filter_jsonb,
            c.subject_line, c.message_body, pc.code AS promo_code
     FROM public.campaigns c
     LEFT JOIN public.promo_coupons pc ON pc.id = c.promo_coupon_id
     WHERE c.shop_id = $1 AND c.id = $2
     FOR UPDATE`,
    [shopId, options.campaignId],
  );

  const campaign = campaignRes.rows[0];
  if (!campaign) {
    throw new Error(`Campaign ${options.campaignId} not found in shop ${shopId}`);
  }

  const customers = await loadSegmentCustomers(
    client,
    shopId,
    campaign.segment_type,
    campaign.segment_filter_jsonb ?? {},
  );

  for (const customer of customers) {
    const hasRecent = await hasRecentMarketingDelivery(client, shopId, customer.id, now);
    const gate = evaluateRecipientComplianceGate({
      messageClass: 'MARKETING',
      channel: campaign.channel,
      now,
      shopTimezone: shop.timezone,
      customer,
      hasRecentMarketingDelivery14d: hasRecent,
    });

    const rawRendered = renderCampaignTemplate(campaign.message_body, {
      first_name: customer.first_name ?? 'there',
      last_name: customer.last_name ?? '',
      shop_name: shop.name,
      promo_code: campaign.promo_code ?? '',
    });

    const dedupKey = `campaign:${campaign.id}:customer:${customer.id}:${campaign.channel}`;

    if (!gate.eligible) {
      const renderedWithFooter = appendComplianceFooter(
        rawRendered,
        campaign.channel,
        'MARKETING',
        null,
      );
      await upsertDeliveryRecord(client, {
        shopId,
        campaignId: campaign.id,
        automationRuleId: null,
        customerId: customer.id,
        vehicleId: null,
        appointmentId: null,
        roId: null,
        messageClass: 'MARKETING',
        channel: campaign.channel,
        status: gate.status,
        dedupKey,
        renderedBody: renderedWithFooter,
        providerMessageId: null,
        smsShareUri: null,
        errorMessage: gate.reason,
        sentAt: null,
      });
      continue;
    }

    const unsubUrl = await ensureCustomerUnsubscribeUrl(
      client,
      shopId,
      customer.id,
      customer.unsubscribe_token_hash,
      appOrigin,
    );
    const finalBody = appendComplianceFooter(rawRendered, campaign.channel, 'MARKETING', unsubUrl);

    const transportResult = ctx.sendDelivery
      ? await ctx.sendDelivery({
          channel: campaign.channel,
          messageClass: 'MARKETING',
          toPhoneE164: customer.phone_e164,
          toEmail: customer.email,
          subject: campaign.subject_line ?? `${shop.name} Service Update`,
          body: finalBody,
          unsubscribeUrl: unsubUrl,
        })
      : defaultCampaignTransport({
          channel: campaign.channel,
          messageClass: 'MARKETING',
          toPhoneE164: customer.phone_e164,
          toEmail: customer.email,
          subject: campaign.subject_line ?? `${shop.name} Service Update`,
          body: finalBody,
          unsubscribeUrl: unsubUrl,
        });

    const inserted = await upsertDeliveryRecord(client, {
      shopId,
      campaignId: campaign.id,
      automationRuleId: null,
      customerId: customer.id,
      vehicleId: null,
      appointmentId: null,
      roId: null,
      messageClass: 'MARKETING',
      channel: campaign.channel,
      status: transportResult.status,
      dedupKey,
      renderedBody: finalBody,
      providerMessageId: transportResult.providerMessageId,
      smsShareUri: transportResult.smsShareUri,
      errorMessage: transportResult.errorMessage,
      sentAt:
        transportResult.status === 'SENT' || transportResult.status === 'MANUAL_URI' ? now : null,
    });

    if (
      inserted &&
      (transportResult.status === 'SENT' || transportResult.status === 'MANUAL_URI')
    ) {
      await logOutboundCustomerMessage(client, {
        shopId,
        roId: null,
        customerId: customer.id,
        channel: campaign.channel,
        body: finalBody,
        toContact: campaign.channel === 'SMS' ? customer.phone_e164 : customer.email,
        providerMessageSid: transportResult.providerMessageId,
      });
    }
  }

  const reconciled = await reconcileCampaignCounters(client, shopId, campaign.id, now);
  return {
    shop_id: shopId,
    campaign_id: campaign.id,
    status: reconciled.status,
    recipients_targeted: reconciled.recipients_targeted,
    sent_count: reconciled.sent_count,
    failed_count: reconciled.failed_count,
    suppressed_count: reconciled.suppressed_count,
    deferred_count: reconciled.deferred_count,
  };
}

/**
 * Drains DEFERRED_QUIET_HOURS deliveries once shop-local time enters [08:00, 20:00).
 * Re-verifies opt-in and 14d frequency cap before transmitting, and reconciles parent
 * campaign counters via GROUP BY status.
 */
export async function dispatchDeferredQuietHoursDeliveries(
  client: PoolClient,
  ctx: CampaignDispatchContext,
  shopId: string,
  now: Date = new Date(),
): Promise<DeferredDrainResult> {
  const shop = await loadShopContext(client, shopId);
  const quiet = isWithinShopQuietHours(now, shop.timezone);

  if (!quiet.allowed) {
    const remaining = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM public.campaign_deliveries
       WHERE shop_id = $1 AND status = 'DEFERRED_QUIET_HOURS'`,
      [shopId],
    );
    return {
      shop_id: shopId,
      checked_count: 0,
      sent_count: 0,
      suppressed_count: 0,
      failed_count: 0,
      deferred_remaining: Number(remaining.rows[0]?.cnt ?? 0),
    };
  }

  const appOrigin = (ctx.appOrigin ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const pendingRes = await client.query<{
    id: string;
    campaign_id: string | null;
    ro_id: string | null;
    customer_id: string;
    message_class: DeliveryMessageClass;
    channel: CampaignChannel;
    rendered_body: string;
    subject_line: string | null;
    phone_e164: string | null;
    email: string | null;
    sms_opt_in: boolean;
    marketing_sms_opt_in: boolean;
    marketing_email_opt_in: boolean;
    unsubscribe_token_hash: Buffer | null;
  }>(
    `SELECT d.id, d.campaign_id, d.ro_id, d.customer_id, d.message_class, d.channel,
            d.rendered_body, camp.subject_line,
            c.phone_e164, c.email, c.sms_opt_in, c.marketing_sms_opt_in,
            c.marketing_email_opt_in, c.unsubscribe_token_hash
     FROM public.campaign_deliveries d
     JOIN public.customers c ON c.id = d.customer_id AND c.shop_id = d.shop_id
     LEFT JOIN public.campaigns camp ON camp.id = d.campaign_id
     WHERE d.shop_id = $1 AND d.status = 'DEFERRED_QUIET_HOURS'
     ORDER BY d.created_at ASC
     FOR UPDATE OF d SKIP LOCKED`,
    [shopId],
  );

  let sentCount = 0;
  let suppressedCount = 0;
  let failedCount = 0;
  const touchedCampaignIds = new Set<string>();

  for (const row of pendingRes.rows) {
    if (row.campaign_id) touchedCampaignIds.add(row.campaign_id);

    const hasRecent =
      row.message_class === 'MARKETING'
        ? await hasRecentMarketingDelivery(client, shopId, row.customer_id, now)
        : false;

    const gate = evaluateRecipientComplianceGate({
      messageClass: row.message_class,
      channel: row.channel,
      now,
      shopTimezone: shop.timezone,
      customer: row,
      hasRecentMarketingDelivery14d: hasRecent,
    });

    if (!gate.eligible) {
      await client.query(
        `UPDATE public.campaign_deliveries
         SET status = $1, error_message = $2
         WHERE shop_id = $3 AND id = $4`,
        [gate.status, gate.reason, shopId, row.id],
      );
      suppressedCount += 1;
      continue;
    }

    const unsubUrl =
      row.message_class === 'MARKETING'
        ? await ensureCustomerUnsubscribeUrl(
            client,
            shopId,
            row.customer_id,
            row.unsubscribe_token_hash,
            appOrigin,
          )
        : null;
    const finalBody = appendComplianceFooter(
      row.rendered_body,
      row.channel,
      row.message_class,
      unsubUrl,
    );

    const transportResult = ctx.sendDelivery
      ? await ctx.sendDelivery({
          channel: row.channel,
          messageClass: row.message_class,
          toPhoneE164: row.phone_e164,
          toEmail: row.email,
          subject: row.subject_line ?? `${shop.name} Service Update`,
          body: finalBody,
          unsubscribeUrl: unsubUrl,
        })
      : defaultCampaignTransport({
          channel: row.channel,
          messageClass: row.message_class,
          toPhoneE164: row.phone_e164,
          toEmail: row.email,
          subject: row.subject_line ?? `${shop.name} Service Update`,
          body: finalBody,
          unsubscribeUrl: unsubUrl,
        });

    const isSent = transportResult.status === 'SENT' || transportResult.status === 'MANUAL_URI';
    await client.query(
      `UPDATE public.campaign_deliveries
       SET status = $1,
           rendered_body = $2,
           provider_message_id = $3,
           sms_share_uri = $4,
           error_message = $5,
           sent_at = $6
       WHERE shop_id = $7 AND id = $8`,
      [
        transportResult.status,
        finalBody,
        transportResult.providerMessageId,
        transportResult.smsShareUri,
        transportResult.errorMessage,
        isSent ? now.toISOString() : null,
        shopId,
        row.id,
      ],
    );

    if (isSent) {
      sentCount += 1;
      await logOutboundCustomerMessage(client, {
        shopId,
        roId: row.ro_id,
        customerId: row.customer_id,
        channel: row.channel,
        body: finalBody,
        toContact: row.channel === 'SMS' ? row.phone_e164 : row.email,
        providerMessageSid: transportResult.providerMessageId,
      });
    } else {
      failedCount += 1;
    }
  }

  for (const campaignId of touchedCampaignIds) {
    await reconcileCampaignCounters(client, shopId, campaignId, now);
  }

  const remaining = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM public.campaign_deliveries
     WHERE shop_id = $1 AND status = 'DEFERRED_QUIET_HOURS'`,
    [shopId],
  );

  return {
    shop_id: shopId,
    checked_count: pendingRes.rows.length,
    sent_count: sentCount,
    suppressed_count: suppressedCount,
    failed_count: failedCount,
    deferred_remaining: Number(remaining.rows[0]?.cnt ?? 0),
  };
}

interface AutomationCandidate {
  customer: RecipientComplianceCustomer;
  vehicleId: string | null;
  vehicleSummary: string;
  appointmentId: string | null;
  appointmentWindow: string;
  roId: string | null;
  dedupKey: string;
}

function classifyRuleMessageClass(
  ruleType: AutomationRuleType,
  promoCouponId: string | null,
): DeliveryMessageClass {
  if (ruleType === 'APPT_REMINDER_48H' || ruleType === 'APPT_REMINDER_2H') {
    return 'TRANSACTIONAL';
  }
  if (ruleType === 'POST_VISIT_REVIEW' && promoCouponId === null) {
    return 'TRANSACTIONAL';
  }
  return 'MARKETING';
}

function expandRuleChannels(channel: 'SMS' | 'EMAIL' | 'BOTH'): CampaignChannel[] {
  if (channel === 'BOTH') return ['SMS', 'EMAIL'];
  return [channel];
}

async function loadAutomationCandidates(
  client: PoolClient,
  shopId: string,
  rule: {
    rule_type: AutomationRuleType;
    delay_hours: number;
    delay_days: number;
    cadence_days: number;
  },
  now: Date,
): Promise<AutomationCandidate[]> {
  if (rule.rule_type === 'APPT_REMINDER_48H' || rule.rule_type === 'APPT_REMINDER_2H') {
    const windowHours = rule.delay_hours > 0 ? rule.delay_hours : rule.rule_type === 'APPT_REMINDER_48H' ? 48 : 2;
    const windowEndIso = new Date(now.getTime() + windowHours * 3600_000).toISOString();
    const res = await client.query<
      RecipientComplianceCustomer & {
        appointment_id: string;
        vehicle_id: string | null;
        ro_id: string | null;
        scheduled_start: string;
        year: number | null;
        make: string | null;
        model: string | null;
      }
    >(
      `SELECT c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
              a.id AS appointment_id, a.vehicle_id, a.ro_id, a.scheduled_start,
              v.year, v.make, v.model
       FROM public.appointments a
       JOIN public.customers c ON c.id = a.customer_id AND c.shop_id = a.shop_id
       LEFT JOIN public.vehicles v ON v.id = a.vehicle_id AND v.shop_id = a.shop_id
       WHERE a.shop_id = $1
         AND a.status IN ('BOOKED', 'CONFIRMED')
         AND a.scheduled_start > $2::timestamptz
         AND a.scheduled_start <= $3::timestamptz`,
      [shopId, now.toISOString(), windowEndIso],
    );
    return res.rows.map((r) => ({
      customer: r,
      vehicleId: r.vehicle_id,
      vehicleSummary: [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle',
      appointmentId: r.appointment_id,
      appointmentWindow: new Date(r.scheduled_start).toISOString().slice(0, 16).replace('T', ' '),
      roId: r.ro_id,
      dedupKey: `rule:${rule.rule_type}:appt:${r.appointment_id}`,
    }));
  }

  if (rule.rule_type === 'DECLINED_JOB_FOLLOWUP') {
    const minAgeDays = rule.delay_days > 0 ? rule.delay_days : 14;
    const cutoffIso = new Date(now.getTime() - minAgeDays * 86_400_000).toISOString();
    const periodKey = now.toISOString().slice(0, 7);
    const res = await client.query<
      RecipientComplianceCustomer & {
        ro_id: string;
        vehicle_id: string;
        job_id: string;
        year: number | null;
        make: string | null;
        model: string | null;
      }
    >(
      `SELECT DISTINCT ON (c.id, j.id)
              c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
              ro.id AS ro_id, ro.vehicle_id, j.id AS job_id,
              v.year, v.make, v.model
       FROM public.jobs j
       JOIN public.repair_orders ro ON ro.id = j.ro_id AND ro.shop_id = j.shop_id
       JOIN public.customers c ON c.id = ro.customer_id AND c.shop_id = ro.shop_id
       JOIN public.vehicles v ON v.id = ro.vehicle_id AND v.shop_id = ro.shop_id
       WHERE j.shop_id = $1
         AND j.approval_status IN ('DECLINED', 'DEFERRED')
         AND ro.lane_status <> 'VOIDED'
         AND j.updated_at <= $2::timestamptz`,
      [shopId, cutoffIso],
    );
    return res.rows.map((r) => ({
      customer: r,
      vehicleId: r.vehicle_id,
      vehicleSummary: [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle',
      appointmentId: null,
      appointmentWindow: '',
      roId: r.ro_id,
      dedupKey: `rule:${rule.rule_type}:job:${r.job_id}:${periodKey}`,
    }));
  }

  if (rule.rule_type === 'POST_VISIT_REVIEW') {
    const res = await client.query<
      RecipientComplianceCustomer & {
        ro_id: string;
        vehicle_id: string;
        year: number | null;
        make: string | null;
        model: string | null;
      }
    >(
      `SELECT c.id, c.first_name, c.last_name, c.phone_e164, c.email,
              c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
              ro.id AS ro_id, ro.vehicle_id, v.year, v.make, v.model
       FROM public.repair_orders ro
       JOIN public.customers c ON c.id = ro.customer_id AND c.shop_id = ro.shop_id
       JOIN public.vehicles v ON v.id = ro.vehicle_id AND v.shop_id = ro.shop_id
       WHERE ro.shop_id = $1
         AND ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')
         AND NOT EXISTS (
           SELECT 1 FROM public.customer_reviews cr WHERE cr.shop_id = ro.shop_id AND cr.ro_id = ro.id
         )`,
      [shopId],
    );
    return res.rows.map((r) => ({
      customer: r,
      vehicleId: r.vehicle_id,
      vehicleSummary: [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle',
      appointmentId: null,
      appointmentWindow: '',
      roId: r.ro_id,
      dedupKey: `rule:${rule.rule_type}:ro:${r.ro_id}`,
    }));
  }

  // OIL_SERVICE_DUE / WIN_BACK_INACTIVE
  const cadenceDays = rule.cadence_days > 0 ? rule.cadence_days : 180;
  const cutoffIso = new Date(now.getTime() - cadenceDays * 86_400_000).toISOString();
  const periodKey = now.toISOString().slice(0, 7);
  const res = await client.query<
    RecipientComplianceCustomer & {
      ro_id: string | null;
      vehicle_id: string | null;
      year: number | null;
      make: string | null;
      model: string | null;
    }
  >(
    `SELECT DISTINCT ON (c.id)
            c.id, c.first_name, c.last_name, c.phone_e164, c.email,
            c.sms_opt_in, c.marketing_sms_opt_in, c.marketing_email_opt_in, c.unsubscribe_token_hash,
            ro.id AS ro_id, ro.vehicle_id, v.year, v.make, v.model
     FROM public.customers c
     LEFT JOIN public.repair_orders ro ON ro.customer_id = c.id AND ro.shop_id = c.shop_id AND ro.lane_status = 'CLOSED'
     LEFT JOIN public.vehicles v ON v.id = ro.vehicle_id AND v.shop_id = c.shop_id
     WHERE c.shop_id = $1
       AND (ro.updated_at IS NULL OR ro.updated_at <= $2::timestamptz)
     ORDER BY c.id, ro.updated_at DESC NULLS LAST`,
    [shopId, cutoffIso],
  );
  return res.rows.map((r) => ({
    customer: r,
    vehicleId: r.vehicle_id,
    vehicleSummary: [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle',
    appointmentId: null,
    appointmentWindow: '',
    roId: r.ro_id,
    dedupKey: `rule:${rule.rule_type}:customer:${r.id}:${periodKey}`,
  }));
}

/**
 * Evaluates and dispatches all enabled lifecycle automation rules for a single shop.
 * Also drains eligible DEFERRED_QUIET_HOURS deliveries if now is within [08:00, 20:00).
 */
export async function runShopAutomationSweep(
  client: PoolClient,
  ctx: CampaignDispatchContext,
  shopId: string,
  now: Date = new Date(),
): Promise<AutomationSweepResult> {
  const appOrigin = (ctx.appOrigin ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const shop = await loadShopContext(client, shopId);

  const drained = await dispatchDeferredQuietHoursDeliveries(client, ctx, shopId, now);

  const rulesRes = await client.query<{
    id: string;
    rule_type: AutomationRuleType;
    name: string;
    channel: 'SMS' | 'EMAIL' | 'BOTH';
    delay_hours: number;
    delay_days: number;
    cadence_days: number;
    message_template: string;
    promo_coupon_id: string | null;
    promo_code: string | null;
  }>(
    `SELECT r.id, r.rule_type, r.name, r.channel, r.delay_hours, r.delay_days,
            r.cadence_days, r.message_template, r.promo_coupon_id, pc.code AS promo_code
     FROM public.automation_rules r
     LEFT JOIN public.promo_coupons pc ON pc.id = r.promo_coupon_id
     WHERE r.shop_id = $1 AND r.is_enabled = true
     ORDER BY r.rule_type ASC`,
    [shopId],
  );

  let sentCount = drained.sent_count;
  let suppressedCount = drained.suppressed_count;
  let deferredCount = 0;
  let failedCount = drained.failed_count;

  for (const rule of rulesRes.rows) {
    const messageClass = classifyRuleMessageClass(rule.rule_type, rule.promo_coupon_id);
    const channels = expandRuleChannels(rule.channel);
    const candidates = await loadAutomationCandidates(client, shopId, rule, now);

    for (const candidate of candidates) {
      for (const ch of channels) {
        const hasRecent =
          messageClass === 'MARKETING'
            ? await hasRecentMarketingDelivery(client, shopId, candidate.customer.id, now)
            : false;

        const gate = evaluateRecipientComplianceGate({
          messageClass,
          channel: ch,
          now,
          shopTimezone: shop.timezone,
          customer: candidate.customer,
          hasRecentMarketingDelivery14d: hasRecent,
        });

        const rawBody = renderCampaignTemplate(rule.message_template, {
          first_name: candidate.customer.first_name ?? 'there',
          shop_name: shop.name,
          vehicle_summary: candidate.vehicleSummary,
          appointment_window: candidate.appointmentWindow,
          promo_code: rule.promo_code ?? '',
          review_url: `${appOrigin}/drivers`,
        });

        const dedupKey = `${candidate.dedupKey}:${ch}`;

        if (!gate.eligible) {
          const renderedWithFooter = appendComplianceFooter(rawBody, ch, messageClass, null);
          const upserted = await upsertDeliveryRecord(client, {
            shopId,
            campaignId: null,
            automationRuleId: rule.id,
            customerId: candidate.customer.id,
            vehicleId: candidate.vehicleId,
            appointmentId: candidate.appointmentId,
            roId: candidate.roId,
            messageClass,
            channel: ch,
            status: gate.status,
            dedupKey,
            renderedBody: renderedWithFooter,
            providerMessageId: null,
            smsShareUri: null,
            errorMessage: gate.reason,
            sentAt: null,
          });
          if (upserted) {
            if (gate.status === 'DEFERRED_QUIET_HOURS') deferredCount += 1;
            else suppressedCount += 1;
          }
          continue;
        }

        const unsubUrl =
          messageClass === 'MARKETING'
            ? await ensureCustomerUnsubscribeUrl(
                client,
                shopId,
                candidate.customer.id,
                candidate.customer.unsubscribe_token_hash,
                appOrigin,
              )
            : null;
        const finalBody = appendComplianceFooter(rawBody, ch, messageClass, unsubUrl);

        const transportResult = ctx.sendDelivery
          ? await ctx.sendDelivery({
              channel: ch,
              messageClass,
              toPhoneE164: candidate.customer.phone_e164,
              toEmail: candidate.customer.email,
              subject: `${shop.name} — ${rule.name}`,
              body: finalBody,
              unsubscribeUrl: unsubUrl,
            })
          : defaultCampaignTransport({
              channel: ch,
              messageClass,
              toPhoneE164: candidate.customer.phone_e164,
              toEmail: candidate.customer.email,
              subject: `${shop.name} — ${rule.name}`,
              body: finalBody,
              unsubscribeUrl: unsubUrl,
            });

        const isSent = transportResult.status === 'SENT' || transportResult.status === 'MANUAL_URI';
        const upserted = await upsertDeliveryRecord(client, {
          shopId,
          campaignId: null,
          automationRuleId: rule.id,
          customerId: candidate.customer.id,
          vehicleId: candidate.vehicleId,
          appointmentId: candidate.appointmentId,
          roId: candidate.roId,
          messageClass,
          channel: ch,
          status: transportResult.status,
          dedupKey,
          renderedBody: finalBody,
          providerMessageId: transportResult.providerMessageId,
          smsShareUri: transportResult.smsShareUri,
          errorMessage: transportResult.errorMessage,
          sentAt: isSent ? now : null,
        });

        if (upserted) {
          if (isSent) {
            sentCount += 1;
            await logOutboundCustomerMessage(client, {
              shopId,
              roId: candidate.roId,
              customerId: candidate.customer.id,
              channel: ch,
              body: finalBody,
              toContact: ch === 'SMS' ? candidate.customer.phone_e164 : candidate.customer.email,
              providerMessageSid: transportResult.providerMessageId,
            });
          } else {
            failedCount += 1;
          }
        }
      }
    }

    await client.query(
      `UPDATE public.automation_rules SET last_run_at = $1, updated_at = now() WHERE shop_id = $2 AND id = $3`,
      [now.toISOString(), shopId, rule.id],
    );
  }

  return {
    shop_id: shopId,
    rules_evaluated: rulesRes.rows.length,
    sent_count: sentCount,
    suppressed_count: suppressedCount,
    deferred_count: deferredCount,
    failed_count: failedCount,
  };
}
