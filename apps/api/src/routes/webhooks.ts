import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { normalizeSmsComplianceKeyword } from '@openmechanic/contracts';
import { appendAuditLog, ApiError } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadDecryptedIntegrationCredentials } from './integrations.js';
import { settleStripeTerminalPayment } from './stripe-terminal.js';

function safeEqualText(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function computeTwilioSignature(
  url: string,
  params: Record<string, string>,
  authToken: string,
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = url;
  for (const key of sortedKeys) {
    data += `${key}${params[key] ?? ''}`;
  }
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  webhookSecret: string,
  toleranceSeconds = 300,
): boolean {
  const parts = signatureHeader.split(',').map((s) => s.trim());
  let timestamp = '';
  const signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }

  if (!timestamp || signatures.length === 0) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > toleranceSeconds) {
    return false;
  }

  const expected = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');

  return signatures.some((sig) => safeEqualText(sig, expected));
}

function parseFormUrlEncoded(raw: string): Record<string, string> {
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

function resolveShopId(request: FastifyRequest): string {
  const params = request.params as { shopId?: string };
  const query = request.query as { shop_id?: string };
  const headerShop = request.headers['x-shop-id'];
  const candidate =
    params.shopId ||
    query.shop_id ||
    (typeof headerShop === 'string' ? headerShop : undefined);

  if (!candidate || !/^[0-9a-f-]{36}$/i.test(candidate)) {
    throw new ApiError(400, 'SHOP_ID_REQUIRED', 'Valid shop_id is required on webhook endpoint');
  }
  return candidate;
}

export function registerWebhookRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.register(async function webhookPlugin(scoped) {
    // Preserve exact raw bytes for HMAC webhook signature verification
    scoped.removeAllContentTypeParsers();

    scoped.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
        try {
          const rawText = buf.toString('utf8');
          const parsed = rawText.trim() ? JSON.parse(rawText) : {};
          done(null, { __rawBody: rawText, parsed });
        } catch (err) {
          done(err as Error, undefined);
        }
      },
    );

    scoped.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        const rawText = (Buffer.isBuffer(body) ? body : Buffer.from(String(body))).toString('utf8');
        done(null, { __rawBody: rawText, parsed: parseFormUrlEncoded(rawText) });
      },
    );

    async function handleWebhook(request: FastifyRequest, reply: import('fastify').FastifyReply) {
      const params = request.params as { provider: string; shopId?: string };
      const provider = String(params.provider ?? '').toLowerCase();
      const shopId = resolveShopId(request);

      const envelopeBody = (request.body ?? { __rawBody: '', parsed: {} }) as {
        __rawBody?: string;
        parsed?: Record<string, unknown>;
      };
      const rawBody = envelopeBody.__rawBody ?? JSON.stringify(request.body ?? {});
      const payload = (envelopeBody.parsed ?? request.body ?? {}) as Record<string, unknown>;

      if (provider !== 'twilio' && provider !== 'stripe' && provider !== 'payment') {
        throw new ApiError(400, 'UNSUPPORTED_WEBHOOK_PROVIDER', `Unsupported webhook provider: ${provider}`);
      }

      const normalizedProvider = provider === 'payment' ? 'stripe' : provider;

      const result = await runTenantTx(ctx, shopId, 'webhook_ingest', async (client) => {
        const creds = await loadDecryptedIntegrationCredentials(
          client,
          ctx,
          shopId,
          normalizedProvider,
        );

        let signatureVerified = false;
        let providerEventId = '';
        let eventType = '';

        if (normalizedProvider === 'twilio') {
          const authToken = creds?.['auth_token'];
          if (!authToken) {
            throw new ApiError(404, 'INTEGRATION_NOT_CONFIGURED', 'Twilio integration is not configured for shop');
          }
          const sigHeader = String(request.headers['x-twilio-signature'] ?? '');
          if (!sigHeader) {
            throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Missing X-Twilio-Signature header');
          }

          const protoHeader = String(request.headers['x-forwarded-proto'] ?? request.protocol ?? 'http');
          const hostHeader = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '127.0.0.1');
          const fullUrl = `${protoHeader}://${hostHeader}${request.url}`;

          const formParams: Record<string, string> = {};
          for (const [k, v] of Object.entries(payload)) {
            if (v !== undefined && v !== null) formParams[k] = String(v);
          }

          const expectedPrimary = computeTwilioSignature(fullUrl, formParams, authToken);
          const expectedPathOnly = computeTwilioSignature(request.url, formParams, authToken);

          if (!safeEqualText(sigHeader, expectedPrimary) && !safeEqualText(sigHeader, expectedPathOnly)) {
            throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid Twilio webhook signature');
          }
          signatureVerified = true;
          providerEventId = String(
            payload['MessageSid'] ??
              payload['SmsSid'] ??
              request.headers['i-twilio-idempotency-token'] ??
              createHash('sha256').update(rawBody).digest('hex'),
          );
          eventType = String(payload['SmsStatus'] ?? payload['MessageStatus'] ?? 'inbound.sms');
        } else {
          const webhookSecret = creds?.['webhook_secret'] || creds?.['secret_key'];
          if (!webhookSecret) {
            throw new ApiError(404, 'INTEGRATION_NOT_CONFIGURED', 'Stripe webhook secret is not configured for shop');
          }
          const sigHeader = String(request.headers['stripe-signature'] ?? '');
          if (!sigHeader || !verifyStripeWebhookSignature(rawBody, sigHeader, webhookSecret)) {
            throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid Stripe webhook signature');
          }
          signatureVerified = true;
          providerEventId = String(
            payload['id'] ?? createHash('sha256').update(rawBody).digest('hex'),
          );
          eventType = String(payload['type'] ?? 'payment.event');
        }

        const insertEvent = await client.query<{ id: string }>(
          `INSERT INTO webhook_events (
             shop_id, provider, provider_event_id, event_type,
             signature_verified, payload_jsonb, status, processed_at
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PROCESSED', now())
           ON CONFLICT (provider, provider_event_id) DO NOTHING
           RETURNING id`,
          [
            shopId,
            normalizedProvider,
            providerEventId,
            eventType,
            signatureVerified,
            JSON.stringify(payload),
          ],
        );

        if (!insertEvent.rows[0]) {
          return {
            ok: true,
            duplicate: true,
            provider: normalizedProvider,
            provider_event_id: providerEventId,
            event_type: eventType,
            message_created: false,
          };
        }

        let messageCreated = false;
        let roIdForEvent: string | null = null;
        let customerIdForEvent: string | null = null;
        let paymentSettledInvoiceId: string | null = null;
        let paymentSettledRoId: string | null = null;

        if (normalizedProvider === 'stripe' && eventType === 'payment_intent.succeeded') {
          const dataObj = (payload['data'] as { object?: Record<string, unknown> } | undefined)?.object;
          const piId = typeof dataObj?.['id'] === 'string' ? dataObj['id'] : null;
          const meta = (dataObj?.['metadata'] ?? {}) as Record<string, unknown>;
          const metaInvoiceId = typeof meta['invoice_id'] === 'string' ? meta['invoice_id'] : null;
          const metaActorId =
            typeof meta['created_by_user_id'] === 'string' ? meta['created_by_user_id'] : null;
          const amountCents = Number(dataObj?.['amount_received'] ?? dataObj?.['amount'] ?? 0);

          if (piId && metaInvoiceId && Number.isFinite(amountCents) && amountCents > 0) {
            const settled = await settleStripeTerminalPayment({
              client,
              shopId,
              invoiceId: metaInvoiceId,
              paymentIntentId: piId,
              amountCents: Math.trunc(amountCents),
              actorUserId: metaActorId,
              ipAddress: request.ip,
            });
            if (!settled.idempotent_replay) {
              paymentSettledInvoiceId = metaInvoiceId;
              paymentSettledRoId = settled.roId;
            }
          }
        }

        if (normalizedProvider === 'twilio' && typeof payload['Body'] === 'string' && payload['Body'].trim()) {
          const fromRaw = String(payload['From'] ?? '');
          const bodyText = String(payload['Body']).trim();
          const allDigits = fromRaw.replace(/\D/g, '');
          const last10 = allDigits.length >= 10 ? allDigits.slice(-10) : '';

          if (allDigits.length >= 7) {
            const matchedCustRes = last10
              ? await client.query<{ id: string }>(
                  `SELECT id FROM customers
                   WHERE right(regexp_replace(COALESCE(phone_e164, ''), '\\D', '', 'g'), 10) = $1
                   ORDER BY updated_at DESC`,
                  [last10],
                )
              : await client.query<{ id: string }>(
                  `SELECT id FROM customers
                   WHERE regexp_replace(COALESCE(phone_e164, ''), '\\D', '', 'g') = $1
                   ORDER BY updated_at DESC`,
                  [allDigits],
                );

            const matchedIds = matchedCustRes.rows.map((r) => r.id);
            const compliance = normalizeSmsComplianceKeyword(bodyText);

            if (matchedIds.length > 0 && compliance.action === 'OPT_OUT') {
              await client.query(
                `UPDATE customers
                 SET marketing_sms_opt_in = false,
                     sms_opt_in = false,
                     sms_opted_out_at = now(),
                     marketing_opt_in_updated_at = now()
                 WHERE id = ANY($1::uuid[])`,
                [matchedIds],
              );
              for (const cid of matchedIds) {
                await appendAuditLog(client, {
                  shopId,
                  actorUserId: null,
                  actorRole: 'WEBHOOK_TWILIO',
                  entityType: 'customer',
                  entityId: cid,
                  action: 'TWILIO_SMS_OPT_OUT',
                  after: { keyword: compliance.keyword, from_digits: last10 || allDigits },
                  ipAddress: request.ip,
                });
              }
            } else if (matchedIds.length > 0 && compliance.action === 'OPT_IN') {
              await client.query(
                `UPDATE customers
                 SET marketing_sms_opt_in = true,
                     sms_opt_in = true,
                     sms_opted_out_at = NULL,
                     marketing_opt_in_updated_at = now()
                 WHERE id = ANY($1::uuid[])`,
                [matchedIds],
              );
              for (const cid of matchedIds) {
                await appendAuditLog(client, {
                  shopId,
                  actorUserId: null,
                  actorRole: 'WEBHOOK_TWILIO',
                  entityType: 'customer',
                  entityId: cid,
                  action: 'TWILIO_SMS_OPT_IN',
                  after: { keyword: compliance.keyword, from_digits: last10 || allDigits },
                  ipAddress: request.ip,
                });
              }
            }

            const primaryCustomer = matchedCustRes.rows[0];
            if (primaryCustomer) {
              const roRes = await client.query<{ id: string; advisor_user_id: string | null }>(
                `SELECT id, advisor_user_id FROM repair_orders
                 WHERE customer_id = $1 AND lane_status <> 'VOIDED'
                 ORDER BY created_at DESC LIMIT 1`,
                [primaryCustomer.id],
              );
              const ro = roRes.rows[0] ?? null;
              await client.query(
                `INSERT INTO customer_messages (
                   shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
                   body, from_contact, to_contact, provider_message_sid
                 ) VALUES ($1, $2, $3, $4, 'INBOUND', 'SMS', $5, $6, $7, $8)`,
                [
                  shopId,
                  ro?.id ?? null,
                  primaryCustomer.id,
                  ro?.advisor_user_id ?? null,
                  bodyText,
                  fromRaw || null,
                  payload['To'] ? String(payload['To']) : null,
                  providerEventId,
                ],
              );
              messageCreated = true;
              roIdForEvent = ro?.id ?? null;
              customerIdForEvent = primaryCustomer.id;
            }
          }
        }

        return {
          ok: true,
          duplicate: false,
          webhook_event_id: insertEvent.rows[0].id,
          provider: normalizedProvider,
          provider_event_id: providerEventId,
          event_type: eventType,
          signature_verified: signatureVerified,
          message_created: messageCreated,
          roIdForEvent,
          customerIdForEvent,
          paymentSettledInvoiceId,
          paymentSettledRoId,
        };
      });

      if (result.message_created && result.customerIdForEvent) {
        ctx.events.publish(shopId, 'comms.message_created', {
          roId: result.roIdForEvent,
          customerId: result.customerIdForEvent,
        });
      }
      if (result.paymentSettledInvoiceId && result.paymentSettledRoId) {
        ctx.events.publish(shopId, 'invoice.payment_recorded', {
          invoiceId: result.paymentSettledInvoiceId,
          roId: result.paymentSettledRoId,
        });
      }

      return reply.code(200).send(result);
    }

    scoped.post('/v1/webhooks/:provider/:shopId', handleWebhook);
    scoped.post('/v1/webhooks/:provider', handleWebhook);
  });
}
