import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  NormalizedPaymentEvent,
  PaymentProvider,
  ShopCreds,
  StripeTerminalAdapter as StripeTerminalAdapterContract,
  StripeTerminalConnectionTokenResult,
  StripeTerminalPaymentIntentInput,
  StripeTerminalPaymentIntentResult,
} from '@openmechanic/contracts';
import { formatCentsToDecimal } from './accounting.js';

export class PaymentAdapterError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'PaymentAdapterError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const FORBIDDEN_PAN_KEYS = new Set([
  'pan',
  'card_number',
  'cardnumber',
  'raw_pan',
  'cvv',
  'cvc',
  'cvv2',
  'security_code',
  'track1',
  'track2',
  'magstripe',
]);

/**
 * Guardrail #7 (PCI-DSS SAQ A): Rejects any payload containing raw card PAN, CVV, or track data.
 */
export function assertSaqACompliance(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  if (Array.isArray(payload)) {
    for (const item of payload) assertSaqACompliance(item);
    return;
  }

  for (const [rawKey, value] of Object.entries(payload as Record<string, unknown>)) {
    const key = rawKey.trim().toLowerCase();
    if (FORBIDDEN_PAN_KEYS.has(key)) {
      throw new PaymentAdapterError(
        'PCI_SAQ_A_VIOLATION',
        `Raw card field "${rawKey}" is strictly forbidden under SAQ A boundary`,
        400,
      );
    }
    if (typeof value === 'object' && value !== null) {
      assertSaqACompliance(value);
    }
  }
}

/**
 * Constant-time equality comparison over UTF-8/hex/base64 digests.
 * Guards unequal byte lengths before invoking `crypto.timingSafeEqual`.
 */
export function constantTimeVerifyDigest(
  expectedDigest: Buffer,
  providedString: string,
  encoding: 'hex' | 'base64',
): boolean {
  const trimmed = providedString.trim();
  if (!trimmed) return false;

  if (encoding === 'hex' && !/^[0-9a-fA-F]+$/.test(trimmed)) {
    return false;
  }
  const actualBuf = Buffer.from(trimmed, encoding);
  if (actualBuf.length !== expectedDigest.length) {
    return false;
  }
  return timingSafeEqual(expectedDigest, actualBuf);
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v !== undefined) {
      return v;
    }
  }
  return undefined;
}

export interface CheckoutBuilderInput {
  shopId: string;
  invoiceId: string;
  amountCents: number;
  idempotencyKey: string;
  returnUrl: string;
  cancelUrl?: string;
  currency?: string;
  description?: string;
  shopCreds: ShopCreds;
}

export interface HostedCheckoutPayloadResult {
  provider: 'STRIPE' | 'SQUARE' | 'HELCIM';
  saqACompliant: true;
  endpointUrl: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Stripe SAQ A Hosted Checkout + HMAC Webhook Verifier
// ---------------------------------------------------------------------------

export function buildStripeCheckoutPayload(
  input: CheckoutBuilderInput,
): HostedCheckoutPayloadResult {
  assertSaqACompliance(input);
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new PaymentAdapterError('INVALID_AMOUNT', 'amountCents must be a positive integer');
  }
  const secretKey = input.shopCreds.plaintextSecrets?.secretKey;
  if (!secretKey) {
    throw new PaymentAdapterError(
      'PROVIDER_CREDENTIALS_REQUIRED',
      'Shop Stripe secretKey is required',
      428,
    );
  }

  return {
    provider: 'STRIPE',
    saqACompliant: true,
    endpointUrl: 'https://api.stripe.com/v1/checkout/sessions',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': input.idempotencyKey,
    },
    body: {
      mode: 'payment',
      success_url: input.returnUrl,
      cancel_url: input.cancelUrl ?? input.returnUrl,
      currency: (input.currency ?? 'usd').toLowerCase(),
      unit_amount: input.amountCents,
      quantity: 1,
      product_name: input.description ?? `OpenMechanic Invoice ${input.invoiceId}`,
      metadata: {
        shop_id: input.shopId,
        invoice_id: input.invoiceId,
      },
    },
  };
}

export class StripePaymentProvider implements PaymentProvider {
  readonly id = 'stripe' as const;
  private readonly fetchFn: typeof fetch;
  private readonly toleranceSec: number;

  constructor(options: { fetchFn?: typeof fetch; toleranceSec?: number } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.toleranceSec = options.toleranceSec ?? 300;
  }

  async createHostedCheckout(input: CheckoutBuilderInput): Promise<{
    checkoutUrl: string;
    providerIntentId: string;
  }> {
    const payload = buildStripeCheckoutPayload(input);
    const params = new URLSearchParams({
      mode: 'payment',
      success_url: String(payload.body.success_url),
      cancel_url: String(payload.body.cancel_url),
      'line_items[0][price_data][currency]': String(payload.body.currency),
      'line_items[0][price_data][unit_amount]': String(payload.body.unit_amount),
      'line_items[0][price_data][product_data][name]': String(payload.body.product_name),
      'line_items[0][quantity]': '1',
      'metadata[shop_id]': input.shopId,
      'metadata[invoice_id]': input.invoiceId,
    });

    const res = await this.fetchFn(payload.endpointUrl, {
      method: 'POST',
      headers: payload.headers,
      body: params.toString(),
    });
    if (!res.ok) {
      throw new PaymentAdapterError(
        'STRIPE_API_ERROR',
        `Stripe checkout creation failed with HTTP ${res.status}`,
        502,
      );
    }
    const json = (await res.json()) as {
      id: string;
      url?: string;
      payment_intent?: string;
    };
    return {
      checkoutUrl: json.url ?? '',
      providerIntentId: json.payment_intent ?? json.id,
    };
  }

  async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): Promise<NormalizedPaymentEvent> {
    const sigHeader = getHeaderCaseInsensitive(headers, 'stripe-signature');
    if (!sigHeader) {
      throw new PaymentAdapterError('WEBHOOK_SIGNATURE_MISSING', 'Missing Stripe-Signature header', 401);
    }

    const parts = sigHeader.split(',').map((p) => p.trim());
    let timestampStr = '';
    const v1Signatures: string[] = [];

    for (const part of parts) {
      const [k, v] = part.split('=');
      if (k === 't' && v) timestampStr = v;
      if (k === 'v1' && v) v1Signatures.push(v);
    }

    if (!timestampStr || v1Signatures.length === 0) {
      throw new PaymentAdapterError('WEBHOOK_SIGNATURE_INVALID', 'Malformed Stripe-Signature header', 401);
    }

    const timestampNum = Number.parseInt(timestampStr, 10);
    if (!Number.isFinite(timestampNum)) {
      throw new PaymentAdapterError('WEBHOOK_SIGNATURE_INVALID', 'Invalid Stripe timestamp', 401);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.toleranceSec > 0 && Math.abs(nowSec - timestampNum) > this.toleranceSec) {
      throw new PaymentAdapterError('WEBHOOK_TIMESTAMP_EXPIRED', 'Stripe webhook timestamp outside tolerance', 401);
    }

    const signedPayload = `${timestampStr}.${rawBody.toString('utf8')}`;
    const expected = createHmac('sha256', secret).update(signedPayload).digest();
    const verified = v1Signatures.some((sig) =>
      constantTimeVerifyDigest(expected, sig, 'hex'),
    );
    if (!verified) {
      throw new PaymentAdapterError('WEBHOOK_SIGNATURE_INVALID', 'Stripe HMAC verification failed', 401);
    }

    const event = JSON.parse(rawBody.toString('utf8')) as {
      id: string;
      type: string;
      created?: number;
      data?: {
        object?: {
          id?: string;
          amount?: number;
          amount_total?: number;
          payment_intent?: string;
          metadata?: Record<string, string>;
          charges?: { data?: Array<{ payment_method_details?: { card?: { last4?: string } } }> };
        };
      };
    };

    const obj = event.data?.object ?? {};
    const eventType: NormalizedPaymentEvent['eventType'] =
      event.type === 'payment_intent.payment_failed'
        ? 'PAYMENT_FAILED'
        : event.type === 'charge.refunded'
          ? 'REFUND_SETTLED'
          : 'PAYMENT_SUCCEEDED';

    return {
      provider: 'STRIPE',
      providerEventId: event.id,
      eventType,
      providerPaymentId: obj.payment_intent ?? obj.id ?? event.id,
      amountCents: obj.amount_total ?? obj.amount ?? 0,
      tipCents: 0,
      tenderType: 'CARD',
      cardLast4: obj.charges?.data?.[0]?.payment_method_details?.card?.last4 ?? null,
      authCode: null,
      status: eventType === 'PAYMENT_FAILED' ? 'FAILED' : 'SETTLED',
      occurredAtIso: new Date((event.created ?? nowSec) * 1000).toISOString(),
      metadata: obj.metadata ?? {},
    };
  }

  async refund(input: {
    providerPaymentId: string;
    amountCents: number;
    idempotencyKey: string;
    shopCreds: ShopCreds;
  }): Promise<{ providerRefundId: string; status: 'PENDING' | 'SETTLED' }> {
    const secretKey = input.shopCreds.plaintextSecrets?.secretKey;
    if (!secretKey) {
      throw new PaymentAdapterError('PROVIDER_CREDENTIALS_REQUIRED', 'Shop Stripe secretKey is required', 428);
    }
    const params = new URLSearchParams({
      payment_intent: input.providerPaymentId,
      amount: String(input.amountCents),
    });
    const res = await this.fetchFn('https://api.stripe.com/v1/refunds', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': input.idempotencyKey,
      },
      body: params.toString(),
    });
    if (!res.ok) {
      throw new PaymentAdapterError('STRIPE_API_ERROR', `Stripe refund failed HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { id: string; status?: string };
    return {
      providerRefundId: json.id,
      status: json.status === 'succeeded' ? 'SETTLED' : 'PENDING',
    };
  }
}

// ---------------------------------------------------------------------------
// Square SAQ A Hosted Checkout + HMAC-SHA256 Webhook Verifier
// ---------------------------------------------------------------------------

export function buildSquareCheckoutPayload(
  input: CheckoutBuilderInput,
): HostedCheckoutPayloadResult {
  assertSaqACompliance(input);
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new PaymentAdapterError('INVALID_AMOUNT', 'amountCents must be a positive integer');
  }
  const accessToken = input.shopCreds.plaintextSecrets?.accessToken;
  const locationId = input.shopCreds.plaintextSecrets?.locationId;
  if (!accessToken || !locationId) {
    throw new PaymentAdapterError(
      'PROVIDER_CREDENTIALS_REQUIRED',
      'Shop Square accessToken and locationId are required',
      428,
    );
  }

  const baseUrl =
    input.shopCreds.plaintextSecrets?.sandbox === 'true'
      ? 'https://connect.squareupsandbox.com'
      : 'https://connect.squareup.com';

  return {
    provider: 'SQUARE',
    saqACompliant: true,
    endpointUrl: `${baseUrl}/v2/online-checkout/payment-links`,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'Square-Version': '2025-01-23',
    },
    body: {
      idempotency_key: input.idempotencyKey,
      quick_pay: {
        name: input.description ?? `OpenMechanic Invoice ${input.invoiceId}`,
        price_money: {
          amount: input.amountCents,
          currency: (input.currency ?? 'USD').toUpperCase(),
        },
        location_id: locationId,
      },
      checkout_options: {
        redirect_url: input.returnUrl,
      },
      payment_note: `shop:${input.shopId};invoice:${input.invoiceId}`,
    },
  };
}

export class SquarePaymentProvider implements PaymentProvider {
  readonly id = 'square' as const;
  private readonly fetchFn: typeof fetch;
  private readonly notificationUrl: string;

  constructor(options: { fetchFn?: typeof fetch; notificationUrl?: string } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.notificationUrl = options.notificationUrl ?? '';
  }

  async createHostedCheckout(input: CheckoutBuilderInput): Promise<{
    checkoutUrl: string;
    providerIntentId: string;
  }> {
    const payload = buildSquareCheckoutPayload(input);
    const res = await this.fetchFn(payload.endpointUrl, {
      method: 'POST',
      headers: payload.headers,
      body: JSON.stringify(payload.body),
    });
    if (!res.ok) {
      throw new PaymentAdapterError('SQUARE_API_ERROR', `Square checkout failed HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as {
      payment_link?: { id: string; url: string; order_id?: string };
    };
    return {
      checkoutUrl: json.payment_link?.url ?? '',
      providerIntentId: json.payment_link?.order_id ?? json.payment_link?.id ?? '',
    };
  }

  async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
    overrideNotificationUrl?: string,
  ): Promise<NormalizedPaymentEvent> {
    const providedSig = getHeaderCaseInsensitive(headers, 'x-square-hmacsha256-signature');
    if (!providedSig) {
      throw new PaymentAdapterError(
        'WEBHOOK_SIGNATURE_MISSING',
        'Missing x-square-hmacsha256-signature header',
        401,
      );
    }

    const urlPrefix = overrideNotificationUrl ?? this.notificationUrl;
    const stringToSign = `${urlPrefix}${rawBody.toString('utf8')}`;
    const expected = createHmac('sha256', secret).update(stringToSign).digest();

    if (!constantTimeVerifyDigest(expected, providedSig, 'base64')) {
      throw new PaymentAdapterError(
        'WEBHOOK_SIGNATURE_INVALID',
        'Square HMAC-SHA256 verification failed',
        401,
      );
    }

    const payload = JSON.parse(rawBody.toString('utf8')) as {
      event_id: string;
      type: string;
      created_at?: string;
      data?: {
        object?: {
          payment?: {
            id?: string;
            amount_money?: { amount?: number };
            tip_money?: { amount?: number };
            status?: string;
            card_details?: { card?: { last_4?: string }; auth_result_code?: string };
            note?: string;
          };
          refund?: {
            id?: string;
            payment_id?: string;
            amount_money?: { amount?: number };
            status?: string;
          };
        };
      };
    };

    const payment = payload.data?.object?.payment;
    const refund = payload.data?.object?.refund;

    const eventType: NormalizedPaymentEvent['eventType'] = refund
      ? 'REFUND_SETTLED'
      : payment?.status === 'FAILED' || payload.type.includes('failed')
        ? 'PAYMENT_FAILED'
        : 'PAYMENT_SUCCEEDED';

    return {
      provider: 'SQUARE',
      providerEventId: payload.event_id,
      eventType,
      providerPaymentId: refund?.payment_id ?? payment?.id ?? payload.event_id,
      providerRefundId: refund?.id,
      amountCents: refund?.amount_money?.amount ?? payment?.amount_money?.amount ?? 0,
      tipCents: payment?.tip_money?.amount ?? 0,
      tenderType: 'CARD',
      cardLast4: payment?.card_details?.card?.last_4 ?? null,
      authCode: payment?.card_details?.auth_result_code ?? null,
      status: eventType === 'PAYMENT_FAILED' ? 'FAILED' : 'SETTLED',
      occurredAtIso: payload.created_at ?? new Date().toISOString(),
      metadata: payment?.note ? { note: payment.note } : {},
    };
  }

  async refund(input: {
    providerPaymentId: string;
    amountCents: number;
    idempotencyKey: string;
    shopCreds: ShopCreds;
  }): Promise<{ providerRefundId: string; status: 'PENDING' | 'SETTLED' }> {
    const accessToken = input.shopCreds.plaintextSecrets?.accessToken;
    if (!accessToken) {
      throw new PaymentAdapterError('PROVIDER_CREDENTIALS_REQUIRED', 'Shop Square accessToken required', 428);
    }
    const res = await this.fetchFn('https://connect.squareup.com/v2/refunds', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotency_key: input.idempotencyKey,
        payment_id: input.providerPaymentId,
        amount_money: { amount: input.amountCents, currency: 'USD' },
      }),
    });
    if (!res.ok) {
      throw new PaymentAdapterError('SQUARE_API_ERROR', `Square refund failed HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { refund?: { id: string; status?: string } };
    return {
      providerRefundId: json.refund?.id ?? '',
      status: json.refund?.status === 'COMPLETED' ? 'SETTLED' : 'PENDING',
    };
  }
}

// ---------------------------------------------------------------------------
// Helcim SAQ A HelcimPay.js Checkout + Constant-Time HMAC Webhook Verifier
// ---------------------------------------------------------------------------

export function buildHelcimCheckoutPayload(
  input: CheckoutBuilderInput,
): HostedCheckoutPayloadResult {
  assertSaqACompliance(input);
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new PaymentAdapterError('INVALID_AMOUNT', 'amountCents must be a positive integer');
  }
  const apiToken = input.shopCreds.plaintextSecrets?.apiToken;
  if (!apiToken) {
    throw new PaymentAdapterError(
      'PROVIDER_CREDENTIALS_REQUIRED',
      'Shop Helcim apiToken is required',
      428,
    );
  }

  return {
    provider: 'HELCIM',
    saqACompliant: true,
    endpointUrl: 'https://api.helcim.com/v2/helcim-pay/initialize',
    headers: {
      'api-token': apiToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: {
      paymentType: 'purchase',
      amount: Number(formatCentsToDecimal(BigInt(input.amountCents))),
      amountCents: input.amountCents,
      currency: (input.currency ?? 'USD').toUpperCase(),
      invoiceNumber: input.invoiceId,
      confirmationUrl: input.returnUrl,
      idempotencyKey: input.idempotencyKey,
      hasConvenienceFee: 0,
    },
  };
}

export class HelcimPaymentProvider implements PaymentProvider {
  readonly id = 'helcim' as const;
  private readonly fetchFn: typeof fetch;

  constructor(options: { fetchFn?: typeof fetch } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async createHostedCheckout(input: CheckoutBuilderInput): Promise<{
    checkoutUrl: string;
    providerIntentId: string;
  }> {
    const payload = buildHelcimCheckoutPayload(input);
    const res = await this.fetchFn(payload.endpointUrl, {
      method: 'POST',
      headers: payload.headers,
      body: JSON.stringify(payload.body),
    });
    if (!res.ok) {
      throw new PaymentAdapterError('HELCIM_API_ERROR', `Helcim initialize failed HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { checkoutToken: string; secretToken?: string };
    return {
      checkoutUrl: `https://secure.myhelcim.com/pay/${encodeURIComponent(json.checkoutToken)}`,
      providerIntentId: json.checkoutToken,
    };
  }

  async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string>,
    secret: string,
  ): Promise<NormalizedPaymentEvent> {
    const sigHeader =
      getHeaderCaseInsensitive(headers, 'webhook-signature') ??
      getHeaderCaseInsensitive(headers, 'helcim-signature');
    if (!sigHeader) {
      throw new PaymentAdapterError(
        'WEBHOOK_SIGNATURE_MISSING',
        'Missing Helcim webhook-signature header',
        401,
      );
    }

    const webhookId = getHeaderCaseInsensitive(headers, 'webhook-id');
    const webhookTs = getHeaderCaseInsensitive(headers, 'webhook-timestamp');
    const signedContent =
      webhookId && webhookTs
        ? `${webhookId}.${webhookTs}.${rawBody.toString('utf8')}`
        : rawBody.toString('utf8');

    const expected = createHmac('sha256', secret).update(signedContent).digest();

    // Support both Standard Webhooks `v1,<base64>`/`v1=<base64>` and raw hex/base64 HMAC signatures
    const candidates = sigHeader
      .split(/\s+/)
      .map((token) => token.replace(/^v1[,=]/, '').trim())
      .filter((token) => token.length > 0);

    const verified = candidates.some(
      (cand) =>
        constantTimeVerifyDigest(expected, cand, 'base64') ||
        constantTimeVerifyDigest(expected, cand, 'hex'),
    );

    if (!verified) {
      throw new PaymentAdapterError(
        'WEBHOOK_SIGNATURE_INVALID',
        'Helcim HMAC verification failed',
        401,
      );
    }

    const payload = JSON.parse(rawBody.toString('utf8')) as {
      id?: string;
      type?: string;
      transactionId?: string | number;
      amount?: number;
      amountCents?: number;
      status?: string;
      cardNumber?: string;
      approvalCode?: string;
      dateCreated?: string;
      invoiceNumber?: string;
    };

    const amountCents =
      typeof payload.amountCents === 'number'
        ? payload.amountCents
        : typeof payload.amount === 'number'
          ? Math.round(payload.amount * 100)
          : 0;

    const eventType: NormalizedPaymentEvent['eventType'] =
      payload.type === 'refund'
        ? 'REFUND_SETTLED'
        : payload.status === 'DECLINED' || payload.type === 'cardTransactionDeclined'
          ? 'PAYMENT_FAILED'
          : 'PAYMENT_SUCCEEDED';

    const last4 = payload.cardNumber ? payload.cardNumber.slice(-4) : null;

    return {
      provider: 'HELCIM',
      providerEventId: payload.id ?? String(payload.transactionId ?? 'helcim-evt'),
      eventType,
      providerPaymentId: String(payload.transactionId ?? payload.id ?? ''),
      amountCents,
      tipCents: 0,
      tenderType: 'CARD',
      cardLast4: last4 && /^\d{4}$/.test(last4) ? last4 : null,
      authCode: payload.approvalCode ?? null,
      status: eventType === 'PAYMENT_FAILED' ? 'FAILED' : 'SETTLED',
      occurredAtIso: payload.dateCreated ?? new Date().toISOString(),
      metadata: payload.invoiceNumber ? { invoiceNumber: payload.invoiceNumber } : {},
    };
  }

  async refund(input: {
    providerPaymentId: string;
    amountCents: number;
    idempotencyKey: string;
    shopCreds: ShopCreds;
  }): Promise<{ providerRefundId: string; status: 'PENDING' | 'SETTLED' }> {
    const apiToken = input.shopCreds.plaintextSecrets?.apiToken;
    if (!apiToken) {
      throw new PaymentAdapterError('PROVIDER_CREDENTIALS_REQUIRED', 'Shop Helcim apiToken required', 428);
    }
    const res = await this.fetchFn('https://api.helcim.com/v2/payment/refund', {
      method: 'POST',
      headers: {
        'api-token': apiToken,
        'Content-Type': 'application/json',
        'idempotency-key': input.idempotencyKey,
      },
      body: JSON.stringify({
        originalTransactionId: input.providerPaymentId,
        amount: Number(formatCentsToDecimal(BigInt(input.amountCents))),
      }),
    });
    if (!res.ok) {
      throw new PaymentAdapterError('HELCIM_API_ERROR', `Helcim refund failed HTTP ${res.status}`, 502);
    }
    const json = (await res.json()) as { transactionId?: string | number; status?: string };
    return {
      providerRefundId: String(json.transactionId ?? ''),
      status: json.status === 'APPROVED' ? 'SETTLED' : 'PENDING',
    };
  }
}

// ---------------------------------------------------------------------------
// Stripe Terminal (SAQ A Tap-to-Pay Connection Token & Card-Present Intent)
// ---------------------------------------------------------------------------

export class StripeTerminalAdapter implements StripeTerminalAdapterContract {
  readonly id = 'stripe_terminal' as const;
  private readonly fetchFn: typeof fetch;

  constructor(options: { fetchFn?: typeof fetch } = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private getSecretKey(shopCreds: ShopCreds): string {
    const plain = shopCreds.plaintextSecrets ?? {};
    const key = plain.secretKey ?? plain.secret_key;
    if (!key || key.trim().length === 0) {
      throw new PaymentAdapterError(
        'PARTNER_CREDENTIALS_REQUIRED',
        'Stripe secretKey is required for live Terminal tap-to-pay',
        428,
      );
    }
    return key.trim();
  }

  async createConnectionToken(input: {
    shopCreds: ShopCreds;
    locationId?: string;
  }): Promise<StripeTerminalConnectionTokenResult> {
    assertSaqACompliance(input);
    const secretKey = this.getSecretKey(input.shopCreds);
    const params = new URLSearchParams();
    if (input.locationId?.trim()) {
      params.set('location', input.locationId.trim());
    }

    const res = await this.fetchFn('https://api.stripe.com/v1/terminal/connection_tokens', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    if (!res.ok) {
      throw new PaymentAdapterError(
        'STRIPE_TERMINAL_ERROR',
        `Stripe Terminal connection_token HTTP ${res.status}`,
        502,
      );
    }
    const json = (await res.json()) as { secret: string; location?: string | null };
    return {
      secret: json.secret,
      locationId: json.location ?? input.locationId ?? null,
    };
  }

  async createTerminalPaymentIntent(
    input: StripeTerminalPaymentIntentInput,
  ): Promise<StripeTerminalPaymentIntentResult> {
    assertSaqACompliance(input);
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
      throw new PaymentAdapterError('INVALID_AMOUNT', 'amountCents must be a positive integer');
    }
    const tipCents = input.tipCents ?? 0;
    if (!Number.isInteger(tipCents) || tipCents < 0) {
      throw new PaymentAdapterError('INVALID_AMOUNT', 'tipCents must be a non-negative integer');
    }
    const totalAmountCents = input.amountCents + tipCents;
    const secretKey = this.getSecretKey(input.shopCreds);

    const params = new URLSearchParams({
      amount: String(totalAmountCents),
      currency: 'usd',
      'payment_method_types[]': 'card_present',
      capture_method: 'automatic',
      'metadata[shop_id]': input.shopId,
      'metadata[invoice_id]': input.invoiceId,
      'metadata[ro_id]': input.roId,
    });
    if (input.createdByUserId) {
      params.set('metadata[created_by_user_id]', input.createdByUserId);
    }

    const res = await this.fetchFn('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': input.idempotencyKey,
      },
      body: params.toString(),
    });
    if (!res.ok) {
      throw new PaymentAdapterError(
        'STRIPE_TERMINAL_ERROR',
        `Stripe Terminal PaymentIntent HTTP ${res.status}`,
        502,
      );
    }
    const json = (await res.json()) as {
      id: string;
      client_secret: string;
      amount?: number;
      status?: string;
    };
    return {
      paymentIntentId: json.id,
      clientSecret: json.client_secret,
      amountCents: json.amount ?? totalAmountCents,
      status: json.status ?? 'requires_payment_method',
    };
  }

  async retrievePaymentIntent(input: {
    paymentIntentId: string;
    shopCreds: ShopCreds;
  }): Promise<{
    paymentIntentId: string;
    status: string;
    amountReceivedCents: number;
    cardLast4: string | null;
    authCode: string | null;
  }> {
    assertSaqACompliance(input);
    const secretKey = this.getSecretKey(input.shopCreds);
    const res = await this.fetchFn(
      `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(input.paymentIntentId)}?expand[]=latest_charge`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: 'application/json',
        },
      },
    );
    if (!res.ok) {
      throw new PaymentAdapterError(
        'STRIPE_TERMINAL_ERROR',
        `Stripe Terminal retrieve PaymentIntent HTTP ${res.status}`,
        502,
      );
    }
    const json = (await res.json()) as {
      id: string;
      status: string;
      amount_received?: number;
      amount?: number;
      latest_charge?: {
        payment_method_details?: {
          card_present?: {
            last4?: string;
            authorization_code?: string;
          };
        };
      };
    };
    const cp = json.latest_charge?.payment_method_details?.card_present;
    return {
      paymentIntentId: json.id,
      status: json.status,
      amountReceivedCents: json.amount_received ?? json.amount ?? 0,
      cardLast4: cp?.last4 && /^\d{4}$/.test(cp.last4) ? cp.last4 : null,
      authCode: cp?.authorization_code ?? null,
    };
  }
}
