import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { z, ZodError } from 'zod';
import type { ShopCreds, ShopVendorCreds } from '@openmechanic/contracts';
import {
  AccountingAdapterError,
  BalancedJournalBatchInputSchema,
  buildBalancedJournalPayload,
  dispatchAccountingJournal,
  validateCoaMapping,
  type AccountingOAuthCreds,
} from './providers/accounting.js';
import {
  NexpartAdapter,
  PartsAdapterError,
  PartsTechAdapter,
  WorldpacAdapter,
  parseVendorPriceSheetCsv,
} from './providers/parts.js';
import {
  AutodataAdapter,
  HaynesProAdapter,
  MotorDaasAdapter,
} from './providers/labor-data.js';
import {
  HelcimPaymentProvider,
  PaymentAdapterError,
  SquarePaymentProvider,
  StripePaymentProvider,
  buildHelcimCheckoutPayload,
  buildSquareCheckoutPayload,
  buildStripeCheckoutPayload,
} from './providers/payments.js';
import {
  ByoTwilioSmsNotifier,
  SmsAdapterError,
  SmsUriFallbackNotifier,
} from './providers/sms.js';

export interface AdaptersServerOptions {
  sharedSecret?: string;
  logger?: boolean;
  fetchFn?: typeof fetch;
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

function verifyBearerSecret(authHeader: string | undefined, expectedSecret: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  const providedBuf = Buffer.from(token, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

const CoaValidateBodySchema = z.object({
  shopId: z.string().min(1),
  mapping: z.record(z.string(), z.string()),
  accountCatalog: z
    .array(
      z.object({
        name: z.string(),
        accountType: z.enum([
          'BANK',
          'OTHER_CURRENT_ASSET',
          'ACCOUNTS_RECEIVABLE',
          'INCOME',
          'LIABILITY',
          'EXPENSE',
        ]),
      }),
    )
    .optional(),
});

const JournalRouteBodySchema = z.object({
  journal: BalancedJournalBatchInputSchema,
  dispatch: z.boolean().optional().default(false),
  creds: z
    .object({
      accessToken: z.string().optional(),
      realmId: z.string().optional(),
      tenantId: z.string().optional(),
      sandbox: z.boolean().optional(),
    })
    .optional(),
});

const CheckoutBodySchema = z.object({
  shopId: z.string().min(1),
  invoiceId: z.string().min(1),
  amountCents: z.number().int().positive(),
  idempotencyKey: z.string().min(1),
  returnUrl: z.string().url(),
  cancelUrl: z.string().url().optional(),
  currency: z.string().length(3).optional(),
  description: z.string().optional(),
  plaintextSecrets: z.record(z.string(), z.string()).optional(),
  execute: z.boolean().optional().default(false),
});

const SmsSendBodySchema = z.object({
  mode: z.enum(['SMS_URI', 'BYO_TWILIO']).optional().default('SMS_URI'),
  toPhoneE164: z.string().min(1),
  shopName: z.string().min(1),
  roNumber: z.number().int().positive(),
  vehicleLabel: z.string().min(1),
  approvalUrl: z.string().url(),
  totalFormatted: z.string().optional(),
  shopId: z.string().optional().default('default-shop'),
  plaintextSecrets: z.record(z.string(), z.string()).optional(),
  fallbackOnMissingCreds: z.boolean().optional().default(false),
});

const PartsPunchoutBodySchema = z.object({
  shopId: z.string().min(1),
  roId: z.string().min(1),
  vin: z.string().min(1),
  ymm: z.object({
    year: z.number().int(),
    make: z.string().min(1),
    model: z.string().min(1),
  }),
  callbackUrl: z.string().url(),
  vendorId: z.string().optional().default('vendor-default'),
  plaintextCredentials: z.record(z.string(), z.string()).optional(),
});

const PartsSearchBodySchema = z.object({
  shopId: z.string().min(1),
  vendorId: z.string().optional().default('vendor-default'),
  vin: z.string().optional(),
  sku: z.string().optional(),
  keyword: z.string().optional(),
  plaintextCredentials: z.record(z.string(), z.string()).optional(),
});

const PartsOrderBodySchema = z.object({
  shopId: z.string().min(1),
  vendorId: z.string().min(1),
  poId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  lines: z.array(
    z.object({
      roLineItemId: z.string().nullable(),
      sku: z.string().min(1),
      brand: z.string().nullable(),
      description: z.string().min(1),
      qty: z.string().min(1),
      unitCostCents: z.number().int().nonnegative(),
      coreCostCents: z.number().int().nonnegative(),
    }),
  ),
  plaintextCredentials: z.record(z.string(), z.string()).optional(),
});

const CsvParseBodySchema = z.object({
  vendorId: z.string().min(1),
  vendorName: z.string().min(1),
  csvText: z.string().min(1),
});

const LaborSearchBodySchema = z.object({
  shopId: z.string().min(1),
  userId: z.string().optional().default('system'),
  vin: z.string().optional(),
  ymm: z.object({
    year: z.number().int(),
    make: z.string().min(1),
    model: z.string().min(1),
    engine: z.string().nullable().optional(),
  }),
  keyword: z.string().min(1),
  plaintextCredentials: z.record(z.string(), z.string()).optional(),
});

const LaborDtcBodySchema = z.object({
  shopId: z.string().min(1),
  userId: z.string().optional().default('system'),
  code: z.string().min(2),
  ymm: z
    .object({
      year: z.number().int(),
      make: z.string().min(1),
      model: z.string().min(1),
    })
    .optional(),
  plaintextCredentials: z.record(z.string(), z.string()).optional(),
});

export async function buildAdaptersServer(
  options: AdaptersServerOptions = {},
): Promise<FastifyInstance> {
  const sharedSecret =
    options.sharedSecret !== undefined
      ? options.sharedSecret
      : process.env.ADAPTER_SHARED_SECRET;
  const fetchFn = options.fetchFn ?? fetch;

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 10 * 1024 * 1024,
  });

  // Preserve exact raw payload Buffer for constant-time webhook HMAC verification
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req, body: Buffer, done) => {
      req.rawBody = body;
      if (body.length === 0) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(body.toString('utf8')));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  app.setErrorHandler((err, _req, reply) => {
    if (
      err instanceof AccountingAdapterError ||
      err instanceof PaymentAdapterError ||
      err instanceof SmsAdapterError ||
      err instanceof PartsAdapterError
    ) {
      return reply.code(err.statusCode).send({
        error: err.code,
        code: err.code,
        message: err.message,
        ...(err instanceof PartsAdapterError && err.details ? err.details : {}),
      });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: 'Invalid adapter request payload',
        issues: err.issues,
      });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? ((err as { statusCode: number }).statusCode)
        : 500;
    return reply.code(statusCode).send({
      error: 'ADAPTER_INTERNAL_ERROR',
      code: 'ADAPTER_INTERNAL_ERROR',
      message: err instanceof Error ? err.message : 'Unknown error',
    });
  });

  app.addHook('preHandler', async (request, reply) => {
    if (!request.url.startsWith('/v1/adapters/')) {
      return;
    }
    if (!sharedSecret) {
      return;
    }
    const authHeader = request.headers.authorization;
    if (!verifyBearerSecret(authHeader, sharedSecret)) {
      return reply.code(401).send({
        error: 'UNAUTHORIZED',
        code: 'UNAUTHORIZED',
        message: 'Valid ADAPTER_SHARED_SECRET bearer token is required',
      });
    }
  });

  app.get('/health', async (_request, reply) => {
    return reply.send({
      ok: true,
      service: '@openmechanic/adapters',
      license: 'Apache-2.0',
      boundary: 'out-of-process-http',
    });
  });

  // -------------------------------------------------------------------------
  // Accounting Routes (QBO & Xero)
  // -------------------------------------------------------------------------
  app.post('/v1/adapters/accounting/validate-coa', async (request, reply) => {
    const body = CoaValidateBodySchema.parse(request.body);
    const report = validateCoaMapping(body.shopId, body.mapping, body.accountCatalog);
    return reply.send(report);
  });

  app.post('/v1/adapters/accounting/journal', async (request, reply) => {
    const body = JournalRouteBodySchema.parse(request.body);
    const payload = buildBalancedJournalPayload(body.journal);
    if (!body.dispatch) {
      return reply.send({ dispatched: false, payload });
    }
    const result = await dispatchAccountingJournal({
      payload,
      creds: body.creds as AccountingOAuthCreds | undefined,
      fetchFn,
    });
    return reply.send(result);
  });

  // -------------------------------------------------------------------------
  // Payment Routes (Stripe, Square, Helcim SAQ A)
  // -------------------------------------------------------------------------
  const stripe = new StripePaymentProvider({ fetchFn });
  const square = new SquarePaymentProvider({ fetchFn });
  const helcim = new HelcimPaymentProvider({ fetchFn });

  app.post('/v1/adapters/payments/:provider/checkout', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const body = CheckoutBodySchema.parse(request.body);
    const shopCreds: ShopCreds = {
      shopId: body.shopId,
      encryptedSecrets: null,
      plaintextSecrets: body.plaintextSecrets,
    };

    const checkoutInput = {
      shopId: body.shopId,
      invoiceId: body.invoiceId,
      amountCents: body.amountCents,
      idempotencyKey: body.idempotencyKey,
      returnUrl: body.returnUrl,
      cancelUrl: body.cancelUrl,
      currency: body.currency,
      description: body.description,
      shopCreds,
    };

    const normalized = provider.toLowerCase();
    if (normalized === 'stripe') {
      if (body.execute) return reply.send(await stripe.createHostedCheckout(checkoutInput));
      return reply.send(buildStripeCheckoutPayload(checkoutInput));
    }
    if (normalized === 'square') {
      if (body.execute) return reply.send(await square.createHostedCheckout(checkoutInput));
      return reply.send(buildSquareCheckoutPayload(checkoutInput));
    }
    if (normalized === 'helcim') {
      if (body.execute) return reply.send(await helcim.createHostedCheckout(checkoutInput));
      return reply.send(buildHelcimCheckoutPayload(checkoutInput));
    }

    throw new PaymentAdapterError('UNSUPPORTED_PROVIDER', `Unsupported payment provider "${provider}"`, 404);
  });

  app.post('/v1/adapters/payments/:provider/webhook', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const secret =
      (request.headers['x-adapter-webhook-secret'] as string | undefined) ?? '';
    if (!secret) {
      throw new PaymentAdapterError(
        'WEBHOOK_SECRET_REQUIRED',
        'x-adapter-webhook-secret header is required for webhook verification',
        400,
      );
    }

    const rawBody =
      request.rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}), 'utf8');
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers)) {
      if (typeof v === 'string') headers[k] = v;
      else if (Array.isArray(v) && v[0]) headers[k] = v[0];
    }

    const normalized = provider.toLowerCase();
    if (normalized === 'stripe') {
      return reply.send(await stripe.verifyAndParseWebhook(rawBody, headers, secret));
    }
    if (normalized === 'square') {
      const notificationUrl =
        (request.headers['x-square-notification-url'] as string | undefined) ?? '';
      return reply.send(
        await square.verifyAndParseWebhook(rawBody, headers, secret, notificationUrl),
      );
    }
    if (normalized === 'helcim') {
      return reply.send(await helcim.verifyAndParseWebhook(rawBody, headers, secret));
    }

    throw new PaymentAdapterError('UNSUPPORTED_PROVIDER', `Unsupported payment provider "${provider}"`, 404);
  });

  // -------------------------------------------------------------------------
  // SMS Routes (BYO Twilio + sms: URI fallback)
  // -------------------------------------------------------------------------
  const twilio = new ByoTwilioSmsNotifier({ fetchFn });
  const smsFallback = new SmsUriFallbackNotifier();

  app.post('/v1/adapters/sms/send', async (request, reply) => {
    const body = SmsSendBodySchema.parse(request.body);
    const msgInput = {
      toPhoneE164: body.toPhoneE164,
      shopName: body.shopName,
      roNumber: body.roNumber,
      vehicleLabel: body.vehicleLabel,
      approvalUrl: body.approvalUrl,
      totalFormatted: body.totalFormatted,
    };

    if (body.mode === 'SMS_URI') {
      return reply.send(await smsFallback.sendApprovalLink(msgInput));
    }

    return reply.send(
      await twilio.sendApprovalLink(
        msgInput,
        {
          shopId: body.shopId,
          encryptedSecrets: null,
          plaintextSecrets: body.plaintextSecrets,
        },
        { fallbackOnMissingCreds: body.fallbackOnMissingCreds },
      ),
    );
  });

  // -------------------------------------------------------------------------
  // Parts Routes (Official Partner APIs + Vendor CSV Price-Sheet Parser)
  // -------------------------------------------------------------------------
  const partsTech = new PartsTechAdapter({ fetchFn });
  const nexpart = new NexpartAdapter({ fetchFn });
  const worldpac = new WorldpacAdapter({ fetchFn });

  const resolvePartsAdapter = (provider: string) => {
    const normalized = provider.toLowerCase();
    if (normalized === 'partstech') return partsTech;
    if (normalized === 'nexpart') return nexpart;
    if (normalized === 'worldpac') return worldpac;
    throw new PartsAdapterError(
      'UNSUPPORTED_PARTS_PROVIDER',
      `Unsupported parts provider "${provider}" (allowed: partstech, nexpart, worldpac)`,
      404,
    );
  };

  app.post('/v1/adapters/parts/:provider/punchout', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const body = PartsPunchoutBodySchema.parse(request.body);
    const adapter = resolvePartsAdapter(provider);
    if (!('createPunchoutSession' in adapter) || !adapter.createPunchoutSession) {
      throw new PartsAdapterError(
        'PUNCHOUT_UNSUPPORTED',
        `Provider "${provider}" does not support punchout sessions`,
        400,
      );
    }
    const vendorCreds: ShopVendorCreds = {
      shopId: body.shopId,
      vendorId: body.vendorId,
      encryptedCredentials: null,
      plaintextCredentials: body.plaintextCredentials,
    };
    return reply.send(
      await adapter.createPunchoutSession({
        shopId: body.shopId,
        roId: body.roId,
        vin: body.vin,
        ymm: body.ymm,
        callbackUrl: body.callbackUrl,
        vendorCreds,
      }),
    );
  });

  app.post('/v1/adapters/parts/:provider/search', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const body = PartsSearchBodySchema.parse(request.body);
    const adapter = resolvePartsAdapter(provider);
    if (!('searchCatalog' in adapter) || !adapter.searchCatalog) {
      throw new PartsAdapterError(
        'DIRECT_SEARCH_UNSUPPORTED',
        `Provider "${provider}" uses punchout rather than direct catalog search`,
        400,
      );
    }
    return reply.send({
      offers: await adapter.searchCatalog({
        vin: body.vin,
        sku: body.sku,
        keyword: body.keyword,
        shopCreds: {
          shopId: body.shopId,
          vendorId: body.vendorId,
          encryptedCredentials: null,
          plaintextCredentials: body.plaintextCredentials,
        },
      }),
    });
  });

  app.post('/v1/adapters/parts/:provider/order', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const body = PartsOrderBodySchema.parse(request.body);
    const adapter = resolvePartsAdapter(provider);
    return reply.send(
      await adapter.submitOrder({
        poId: body.poId,
        idempotencyKey: body.idempotencyKey,
        vendorId: body.vendorId,
        lines: body.lines,
        shopCreds: {
          shopId: body.shopId,
          vendorId: body.vendorId,
          encryptedCredentials: null,
          plaintextCredentials: body.plaintextCredentials,
        },
      }),
    );
  });

  app.post('/v1/adapters/parts/csv/parse', async (request, reply) => {
    const body = CsvParseBodySchema.parse(request.body);
    return reply.send(
      parseVendorPriceSheetCsv(body.csvText, {
        vendorId: body.vendorId,
        vendorName: body.vendorName,
      }),
    );
  });

  // -------------------------------------------------------------------------
  // Commercial Labor-Guide & DTC Routes (428 Partner-Gated)
  // -------------------------------------------------------------------------
  const motorDaas = new MotorDaasAdapter({ fetchFn });
  const autodata = new AutodataAdapter({ fetchFn });
  const haynespro = new HaynesProAdapter({ fetchFn });

  const resolveLaborAdapter = (provider: string) => {
    const normalized = provider.toLowerCase();
    if (normalized === 'motor_daas') return motorDaas;
    if (normalized === 'autodata') return autodata;
    if (normalized === 'haynespro') return haynespro;
    throw new PartsAdapterError(
      'UNSUPPORTED_LABOR_PROVIDER',
      `Unsupported commercial labor provider "${provider}" (allowed: motor_daas, autodata, haynespro)`,
      404,
    );
  };

  app.post('/v1/adapters/labor/:provider/search', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const body = LaborSearchBodySchema.parse(request.body);
    const adapter = resolveLaborAdapter(provider);
    const entries = await adapter.searchLaborTimes(
      { vin: body.vin, ymm: body.ymm, keyword: body.keyword },
      {
        shopId: body.shopId,
        userId: body.userId,
        plaintextCredentials: body.plaintextCredentials,
      },
    );
    return reply.send({ provider: adapter.id, entries });
  });

  app.post('/v1/adapters/labor/:provider/dtc', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    const body = LaborDtcBodySchema.parse(request.body);
    const adapter = resolveLaborAdapter(provider);
    const dtcs = await adapter.lookupDtc(
      body.code,
      body.ymm,
      {
        shopId: body.shopId,
        userId: body.userId,
        plaintextCredentials: body.plaintextCredentials,
      },
    );
    return reply.send({ provider: adapter.id, dtcs });
  });

  return app;
}
