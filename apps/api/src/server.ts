import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyMultipart from '@fastify/multipart';
import type { Pool } from 'pg';
import { ZodError } from 'zod';
import { PermissionOverridesSchema, RoleCodeSchema, type NhtsaVehicleProvider } from '@openmechanic/contracts';
import {
  FinanceMathError,
  InvalidStateTransitionError,
  ShopSupplyComplianceError,
} from '@openmechanic/finance';
import {
  ApiError,
  clearSessionCookie,
  extractSession,
  requireAuth,
  setResolvedRequestSession,
} from './auth.js';
import { computeEffectivePermissions } from './lib/permissions.js';
import { loadConfig, type ApiConfig } from './config.js';
import { createPools, type AppContext } from './db.js';
import { ShopEventBus } from './events.js';
import { createMediaStore, type MediaStore } from './media-store.js';
import { registerAccountingSyncRoutes } from './routes/accounting-sync.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBackupRoutes } from './routes/backups.js';
import { registerBayTimecardRoutes } from './routes/bay-timecard.js';
import { registerPublicBookingRoutes } from './routes/booking.js';
import { registerCampaignRoutes } from './routes/campaigns.js';
import { registerCatalogRoutes } from './routes/catalog.js';
import { registerCrmRoutes } from './routes/crm.js';
import { registerDataHubRoutes } from './routes/data-hub.js';
import { registerDriverRoutes } from './routes/drivers.js';
import { registerDviMediaRoutes } from './routes/dvi-media.js';
import { registerImportRoutes } from './routes/import.js';
import { registerIntakeRoutes } from './routes/intake.js';
import { registerFleetPortalRoutes } from './routes/fleet-portal.js';
import { registerKioskLoanersShuttleRoutes } from './routes/kiosk-loaners-shuttle.js';
import { registerEnterpriseRoutes } from './routes/enterprise.js';
import { registerGoLiveRoutes } from './routes/golive.js';
import { registerCloseoutRoutes } from './routes/closeout.js';
import { registerTeamRoutes } from './routes/team.js';
import { registerWarrantyCoresSubletsRoutes } from './routes/warranty-cores-sublets.js';
import { registerIntegrationRoutes } from './routes/integrations.js';
import { registerObdScanRoutes } from './routes/obd-scans.js';
import type { PlateDnsLookupFn } from './plate-service.js';
import { registerInvoicesExportsRoutes } from './routes/invoices-exports.js';
import { registerJobIntelRoutes, type NhtsaComplaintsFetcher } from './routes/job-intel.js';
import { registerManualsRoutes } from './routes/manuals.js';
import { registerMarketplaceRoutes } from './routes/marketplace.js';
import { registerOnboardingRoutes } from './routes/onboarding.js';
import { registerPartsRoutes } from './routes/parts.js';
import { registerPayrollRoutes } from './routes/payroll.js';
import { registerPortalRoutes } from './routes/portal.js';
import { registerPrintRoutes } from './routes/print.js';
import { registerRepairInfoRoutes } from './routes/repair-info.js';
import { registerRepairOrderRoutes } from './routes/repair-orders.js';
import { registerRoleOnboardingRoutes } from './routes/role-onboarding.js';
import { registerReportsRoutes } from './routes/reports.js';
import { registerRetentionRoutes } from './routes/retention.js';
import { registerScheduleCommsRoutes } from './routes/schedule-comms.js';
import { registerSchedulerRoutes } from './routes/scheduler.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerStripeTerminalRoutes } from './routes/stripe-terminal.js';
import { registerTiresRoutes } from './routes/tires.js';
import { registerVehicleSpecsRoutes } from './routes/vehicle-specs.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerWholesalerPunchoutRoutes } from './routes/wholesaler-punchout.js';

export interface BuildAppOptions {
  config?: ApiConfig;
  appPool?: Pool;
  portalPool?: Pool;
  mediaStore?: MediaStore;
  events?: ShopEventBus;
  nhtsaProvider?: NhtsaVehicleProvider;
  complaintsFetcher?: NhtsaComplaintsFetcher;
  tsbFeedFetcher?: typeof fetch;
  hydrateFetchFn?: typeof fetch;
  qboFetchFn?: typeof fetch;
  geminiFetchFn?: typeof fetch;
  plateFetchFn?: typeof fetch;
  plateDnsLookupFn?: PlateDnsLookupFn;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<{
  app: FastifyInstance;
  ctx: AppContext;
}> {
  const config = options.config ?? loadConfig();
  const ownsPools = !options.appPool || !options.portalPool;
  const pools = ownsPools
    ? createPools(config)
    : { appPool: options.appPool!, portalPool: options.portalPool! };

  const mediaStore = options.mediaStore ?? createMediaStore(config);
  const events = options.events ?? new ShopEventBus(config.valkeyUrl);

  const ctx: AppContext = {
    config,
    appPool: pools.appPool,
    portalPool: pools.portalPool,
    mediaStore,
    events,
    qboFetchFn: options.qboFetchFn ?? fetch,
    geminiFetchFn: options.geminiFetchFn ?? fetch,
  };

  const app = Fastify({
    trustProxy: true,
    logger: options.logger ?? false,
    bodyLimit: 55 * 1024 * 1024,
    rewriteUrl: (req) => {
      const url = req.url ?? '/';
      return url.startsWith('/api/v1/') ? url.slice(4) : url;
    },
  });

  await app.register(fastifyCors, {
    origin: (origin, cb) => {
      if (!origin || config.nodeEnv !== 'production' || config.corsOrigins.includes(origin)) {
        cb(null, true);
        return;
      }
      cb(null, false);
    },
    credentials: true,
    exposedHeaders: ['ETag'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  await app.register(fastifyCookie, {
    secret: config.sessionSecret,
  });

  await app.register(fastifyMultipart, {
    limits: {
      fileSize: 55 * 1024 * 1024,
    },
  });

  // Allow raw binary PUT bodies for multipart chunk uploads
  for (const mediaMime of [
    'application/octet-stream',
    'image/jpeg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/quicktime',
    'video/webm',
  ]) {
    app.addContentTypeParser(
      mediaMime,
      { parseAs: 'buffer' },
      (_req, body, done) => {
        done(null, body);
      },
    );
  }

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.statusCode).send({
        error: err.code,
        code: err.code,
        message: err.message,
        ...(err.details ?? {}),
      });
    }

    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: err.issues[0]?.message ?? 'Invalid request payload',
        issues: err.issues,
      });
    }

    if (
      err instanceof FinanceMathError ||
      err instanceof ShopSupplyComplianceError ||
      err instanceof InvalidStateTransitionError
    ) {
      return reply.code(422).send({
        error: err.name,
        code: err.name,
        message: err.message,
      });
    }

    const pgErr = err as { code?: string; message?: string };
    if (pgErr.code === '42501') {
      return reply.code(403).send({
        error: 'RLS_FORBIDDEN',
        code: 'RLS_FORBIDDEN',
        message: 'Tenant access violation',
      });
    }
    if (pgErr.code === '23505') {
      return reply.code(409).send({
        error: 'DUPLICATE_CONFLICT',
        code: 'DUPLICATE_CONFLICT',
        message: pgErr.message ?? 'Unique constraint violation',
      });
    }
    if (pgErr.code === 'P0001') {
      return reply.code(422).send({
        error: 'IMMUTABILITY_VIOLATION',
        code: 'IMMUTABILITY_VIOLATION',
        message: pgErr.message ?? 'Record is immutable',
      });
    }

    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    if (fastifyErr.statusCode === 413 || fastifyErr.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({
        error: 'PAYLOAD_TOO_LARGE',
        code: 'PAYLOAD_TOO_LARGE',
        message: fastifyErr.message ?? 'Request body exceeds maximum allowed size',
      });
    }
    if (
      typeof fastifyErr.statusCode === 'number' &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 500
    ) {
      return reply.code(fastifyErr.statusCode).send({
        error: fastifyErr.code ?? 'BAD_REQUEST',
        code: fastifyErr.code ?? 'BAD_REQUEST',
        message: fastifyErr.message ?? 'Invalid request',
      });
    }

    app.log.error(err);
    return reply.code(500).send({
      error: 'INTERNAL_SERVER_ERROR',
      code: 'INTERNAL_SERVER_ERROR',
      message: err instanceof Error ? err.message : 'Unexpected server error',
    });
  });

  app.addHook('preHandler', async (request, reply) => {
    const urlPath = (request.url ?? '/').split('?')[0] ?? '/';
    if (
      urlPath === '/v1/health' ||
      urlPath.startsWith('/v1/public/') ||
      urlPath.startsWith('/v1/portal/') ||
      urlPath.startsWith('/v1/webhooks/') ||
      urlPath === '/v1/auth/login' ||
      urlPath === '/v1/auth/pin-login' ||
      urlPath === '/v1/auth/logout'
    ) {
      return;
    }

    const parsed = extractSession(request, ctx.config);
    if (!parsed) {
      return;
    }

    const stateRes = await ctx.appPool.query<{
      user_id: string;
      organization_id: string;
      shop_id: string;
      email: string;
      full_name: string;
      is_active: boolean;
      membership_active: boolean;
      must_change_password: boolean;
      token_version: number;
      role_code: string;
      permission_overrides_jsonb: unknown;
    }>('SELECT * FROM public.verify_user_session_state($1, $2)', [
      parsed.userId,
      parsed.shopId,
    ]);
    const state = stateRes.rows[0];

    if (
      !state ||
      !state.is_active ||
      !state.membership_active ||
      Number(state.token_version) !== (parsed.tokenVersion ?? 1)
    ) {
      clearSessionCookie(reply, ctx.config, request);
      throw new ApiError(
        401,
        'SESSION_REVOKED',
        'Your session is no longer active; please sign in again.',
      );
    }

    if (state.must_change_password === true) {
      const allowedDuringPasswordChange =
        (request.method === 'GET' && urlPath === '/v1/auth/me') ||
        (request.method === 'POST' &&
          (urlPath === '/v1/auth/logout' || urlPath === '/v1/auth/change-password'));
      if (!allowedDuringPasswordChange) {
        throw new ApiError(
          403,
          'PASSWORD_CHANGE_REQUIRED',
          'You must change your temporary password before accessing shop operations.',
        );
      }
    }

    const roleCode = RoleCodeSchema.parse(state.role_code);
    const overridesParsed = PermissionOverridesSchema.safeParse(
      state.permission_overrides_jsonb ?? {},
    );
    const permissionOverrides = overridesParsed.success ? overridesParsed.data : {};
    const effectivePermissions = computeEffectivePermissions(roleCode, permissionOverrides);

    setResolvedRequestSession(request, {
      ...parsed,
      organizationId: parsed.organizationId,
      shopId: state.shop_id,
      roleCode,
      email: state.email,
      fullName: state.full_name,
      tokenVersion: Number(state.token_version),
      authMethod: parsed.authMethod ?? 'PASSWORD',
      mustChangePassword: Boolean(state.must_change_password),
      effectivePermissions,
      permissionOverrides,
    });
  });

  app.get('/v1/health', async (_request, reply) => {
    await ctx.appPool.query('SELECT 1');
    return reply.send({
      ok: true,
      service: '@openmechanic/api',
      db: 'ok',
      mediaBackend: ctx.mediaStore.backend,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/v1/events/stream', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const sendFrame = (eventName: string, id: string, data: unknown) => {
      reply.raw.write(`id: ${id}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendFrame('connected', '0', {
      shopId: session.shopId,
      userId: session.userId,
      timestamp: new Date().toISOString(),
    });

    const unsubscribe = ctx.events.subscribe(session.shopId, (ev) => {
      sendFrame(ev.type, ev.id, ev);
    });

    const heartbeat = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 20000);

    request.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    return reply;
  });

  registerAuthRoutes(app, ctx);
  registerSetupRoutes(app, ctx);
  registerOnboardingRoutes(app, ctx);
  registerRoleOnboardingRoutes(app, ctx);
  registerVehicleSpecsRoutes(app, ctx);
  registerIntakeRoutes(app, ctx, options.nhtsaProvider);
  registerRepairOrderRoutes(app, ctx);
  registerDviMediaRoutes(app, ctx);
  registerPartsRoutes(app, ctx);
  registerPayrollRoutes(app, ctx);
  registerBayTimecardRoutes(app, ctx);
  registerPortalRoutes(app, ctx);
  registerInvoicesExportsRoutes(app, ctx);
  registerSettingsRoutes(app, ctx);
  registerImportRoutes(app, ctx);
  registerManualsRoutes(app, ctx);
  registerPrintRoutes(app, ctx);
  registerReportsRoutes(app, ctx);
  registerCrmRoutes(app, ctx);
  registerScheduleCommsRoutes(app, ctx);
  registerIntegrationRoutes(app, ctx, { plateDnsLookupFn: options.plateDnsLookupFn });
  registerWebhookRoutes(app, ctx);
  registerCatalogRoutes(app, ctx);
  registerRetentionRoutes(app, ctx);
  registerPublicBookingRoutes(app, ctx);
  registerDriverRoutes(app, ctx, options.nhtsaProvider);
  registerBackupRoutes(app, ctx);
  registerMarketplaceRoutes(app, ctx);
  registerJobIntelRoutes(app, ctx, options.nhtsaProvider, options.complaintsFetcher);
  registerSchedulerRoutes(app, ctx);
  registerCampaignRoutes(app, ctx);
  registerDataHubRoutes(
    app,
    ctx,
    options.nhtsaProvider,
    options.complaintsFetcher,
    options.tsbFeedFetcher,
  );
  registerWholesalerPunchoutRoutes(app, ctx);
  registerTiresRoutes(app, ctx);
  registerAccountingSyncRoutes(app, ctx);
  registerStripeTerminalRoutes(app, ctx);
  registerRepairInfoRoutes(app, ctx, { hydrateFetchFn: options.hydrateFetchFn });
  registerObdScanRoutes(app, ctx, {
    nhtsaProvider: options.nhtsaProvider,
    plateFetchFn: options.plateFetchFn,
    plateDnsLookupFn: options.plateDnsLookupFn,
  });
  registerFleetPortalRoutes(app, ctx);
  registerWarrantyCoresSubletsRoutes(app, ctx);
  registerKioskLoanersShuttleRoutes(app, ctx);
  registerEnterpriseRoutes(app, ctx);
  registerGoLiveRoutes(app, ctx);
  registerCloseoutRoutes(app, ctx);
  registerTeamRoutes(app, ctx);

  app.addHook('onClose', async () => {
    await events.close();
    if (ownsPools) {
      await Promise.allSettled([pools.appPool.end(), pools.portalPool.end()]);
    }
  });

  return { app, ctx };
}
