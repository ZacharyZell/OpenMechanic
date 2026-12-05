import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  QboCoaMappingSchema,
  QboOAuthStartBodySchema,
  QboPullBodySchema,
  QboSyncBodySchema,
  UpdateQboSyncSettingsBodySchema,
  normalizeQboReturnTo,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, extractSession, requireAuth } from '../auth.js';
import { requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  buildQboAuthorizeUrl,
  buildQboOAuthConfigDto,
  deriveQboRedirectUri,
  exchangeAuthorizationCode,
  executeWithQboRetry,
  fetchCompanyInfo,
  fetchQboAccounts,
  formatSyncRecordRow,
  getOrBuildQboSyncSettings,
  loadQboIntegrationState,
  resolveQboAppClient,
  revokeOAuthToken,
  runQboPullSync,
  runQboPushSync,
  saveQboCredsBagTx,
  suggestCoaMapping,
} from '../qbo-service.js';

function buildSafeRedirectTarget(returnTo: string, params: Record<string, string>): string {
  const safePath = normalizeQboReturnTo(returnTo);
  const url = new URL(safePath, 'http://localhost');
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return `${url.pathname}${url.search}`;
}

export function registerAccountingSyncRoutes(app: FastifyInstance, ctx: AppContext): void {
  // ============================================================================
  // 1. QBO OAuth 2.0 Config, Start, Callback & Disconnect
  // ============================================================================

  app.get('/v1/accounting/qbo/oauth/config', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const redirectUri = deriveQboRedirectUri(ctx, request);

    const dto = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const state = await loadQboIntegrationState(client, ctx, session.shopId);
      return buildQboOAuthConfigDto(ctx, state, redirectUri);
    });

    return reply.send(dto);
  });

  app.post('/v1/accounting/qbo/oauth/start', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.integrations_manage');
    const body = QboOAuthStartBodySchema.parse(request.body ?? {});
    const redirectUri = deriveQboRedirectUri(ctx, request);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const state = await loadQboIntegrationState(client, ctx, session.shopId);
      if (state.appClient.mode === 'unconfigured' || !state.appClient.clientId) {
        throw new ApiError(
          428,
          'PARTNER_CREDENTIALS_REQUIRED',
          'Configure QuickBooks OAuth Client ID and Client Secret (Shop BYO or platform env) before connecting.',
          { provider: 'quickbooks', missing_fields: ['client_id', 'client_secret'] },
        );
      }

      const environment = body.environment ?? state.environment;
      const safeReturnTo = normalizeQboReturnTo(body.return_to);
      const rawState = randomBytes(32).toString('base64url');
      const stateHash = createHash('sha256').update(rawState, 'utf8').digest('hex');

      const ins = await client.query<{ expires_at: Date | string }>(
        `INSERT INTO qbo_oauth_states (
           shop_id, user_id, state_hash, environment, redirect_uri, return_to, expires_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, now() + interval '10 minutes'
         ) RETURNING expires_at`,
        [session.shopId, session.userId, stateHash, environment, redirectUri, safeReturnTo],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'qbo_oauth_state',
        entityId: session.shopId,
        action: 'QBO_OAUTH_START',
        after: { environment, return_to: safeReturnTo },
        ipAddress: request.ip,
      });

      const authorizeUrl = buildQboAuthorizeUrl({
        clientId: state.appClient.clientId,
        redirectUri,
        state: rawState,
      });

      return {
        authorize_url: authorizeUrl,
        environment,
        redirect_uri: redirectUri,
        expires_at: new Date(String(ins.rows[0]!.expires_at)).toISOString(),
      };
    });

    return reply.send(out);
  });

  app.get('/v1/accounting/qbo/oauth/callback', async (request, reply) => {
    const session = extractSession(request, ctx.config);
    if (!session) {
      return reply.redirect(
        buildSafeRedirectTarget('/counter/settings', { qbo: 'error', reason: 'session_required' }),
      );
    }
    requirePermission(session, 'shop.integrations_manage');

    const query = request.query as {
      code?: string;
      state?: string;
      realmId?: string;
      error?: string;
    };

    const rawState = typeof query.state === 'string' ? query.state.trim() : '';
    if (!rawState) {
      return reply.redirect(
        buildSafeRedirectTarget('/counter/settings', {
          qbo: 'error',
          reason: 'invalid_or_expired_state',
        }),
      );
    }

    const stateHash = createHash('sha256').update(rawState, 'utf8').digest('hex');

    const consumed = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        environment: 'production' | 'sandbox';
        redirect_uri: string;
        return_to: string;
      }>(
        `UPDATE public.qbo_oauth_states
         SET consumed_at = now()
         WHERE state_hash = $1
           AND shop_id = $2
           AND user_id = $3
           AND consumed_at IS NULL
           AND expires_at > now()
         RETURNING id, environment, redirect_uri, return_to`,
        [stateHash, session.shopId, session.userId],
      );
      const stateRow = res.rows[0];
      if (!stateRow) return null;

      const currentQbo = await loadQboIntegrationState(client, ctx, session.shopId);
      return { stateRow, currentQbo };
    });

    if (!consumed) {
      return reply.redirect(
        buildSafeRedirectTarget('/counter/settings', {
          qbo: 'error',
          reason: 'invalid_or_expired_state',
        }),
      );
    }

    const safeReturnTo = normalizeQboReturnTo(consumed.stateRow.return_to);
    if (query.error) {
      return reply.redirect(
        buildSafeRedirectTarget(safeReturnTo, { qbo: 'error', reason: 'access_denied' }),
      );
    }

    const code = typeof query.code === 'string' ? query.code.trim() : '';
    const realmId = typeof query.realmId === 'string' ? query.realmId.trim() : '';
    if (!code || !/^[0-9]{5,24}$/.test(realmId)) {
      return reply.redirect(
        buildSafeRedirectTarget(safeReturnTo, { qbo: 'error', reason: 'invalid_realm_id' }),
      );
    }

    const appClient = resolveQboAppClient(ctx, consumed.currentQbo.bag);
    if (appClient.mode === 'unconfigured' || !appClient.clientId || !appClient.clientSecret) {
      return reply.redirect(
        buildSafeRedirectTarget(safeReturnTo, { qbo: 'error', reason: 'client_unconfigured' }),
      );
    }

    // Outside PG locks: exchange authorization code using exact persisted stateRow.redirect_uri
    let tokens;
    try {
      tokens = await exchangeAuthorizationCode({
        clientId: appClient.clientId,
        clientSecret: appClient.clientSecret,
        code,
        redirectUri: consumed.stateRow.redirect_uri,
        fetchFn: ctx.qboFetchFn,
      });
    } catch {
      return reply.redirect(
        buildSafeRedirectTarget(safeReturnTo, { qbo: 'error', reason: 'token_exchange_failed' }),
      );
    }

    let companyName: string | null = null;
    try {
      const info = await fetchCompanyInfo({
        accessToken: tokens.accessToken,
        realmId,
        environment: consumed.stateRow.environment,
        fetchFn: ctx.qboFetchFn,
      });
      companyName = info.companyName ?? info.legalName;
    } catch {
      companyName = null;
    }

    const nowMs = Date.now();
    const accessExpIso = new Date(nowMs + tokens.expiresIn * 1000).toISOString();
    const refreshExpIso = new Date(nowMs + tokens.xRefreshTokenExpiresIn * 1000).toISOString();

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const latest = await loadQboIntegrationState(client, ctx, session.shopId);
      const nextBag: Record<string, string | undefined> = {
        ...latest.bag,
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        realm_id: realmId,
        environment: consumed.stateRow.environment,
        oauth_mode: appClient.mode,
        access_token_expires_at: accessExpIso,
        refresh_token_expires_at: refreshExpIso,
        ...(companyName ? { company_name: companyName } : {}),
        reconnect_required: undefined,
        last_refresh_error: undefined,
      };
      delete nextBag['reconnect_required'];
      delete nextBag['last_refresh_error'];

      await saveQboCredsBagTx(client, ctx, session.shopId, {
        bag: nextBag,
        isActive: true,
        accountLabel: companyName ?? 'QuickBooks Online',
      });

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_integration',
        entityId: session.shopId,
        action: 'QBO_OAUTH_CONNECTED',
        after: {
          environment: consumed.stateRow.environment,
          company_name: companyName,
        },
        ipAddress: request.ip,
      });
    });

    ctx.events.publish(session.shopId, 'accounting.synced', {
      kind: 'qbo_connected',
      environment: consumed.stateRow.environment,
    });

    return reply.redirect(buildSafeRedirectTarget(safeReturnTo, { qbo: 'connected' }));
  });

  app.post('/v1/accounting/qbo/oauth/disconnect', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.integrations_manage');

    const current = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      loadQboIntegrationState(client, ctx, session.shopId),
    );

    const tokenToRevoke = current.refreshToken || current.accessToken;
    if (tokenToRevoke && current.appClient.clientId && current.appClient.clientSecret) {
      try {
        await revokeOAuthToken({
          clientId: current.appClient.clientId,
          clientSecret: current.appClient.clientSecret,
          token: tokenToRevoke,
          fetchFn: ctx.qboFetchFn,
        });
      } catch {
        // Best-effort revocation; still clear local OAuth tokens below
      }
    }

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const latest = await loadQboIntegrationState(client, ctx, session.shopId);
      const preservedBag: Record<string, string | undefined> = {
        client_id: latest.bag['client_id'] || latest.bag['clientId'],
        client_secret: latest.bag['client_secret'] || latest.bag['clientSecret'],
        environment: latest.environment,
      };
      await saveQboCredsBagTx(client, ctx, session.shopId, {
        bag: preservedBag,
        isActive: false,
        accountLabel: null,
      });
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_integration',
        entityId: latest.intRow?.id ?? session.shopId,
        action: 'QBO_OAUTH_DISCONNECTED',
        after: { preserved_byo_keys: Boolean(preservedBag.client_id && preservedBag.client_secret) },
        ipAddress: request.ip,
      });
    });

    ctx.events.publish(session.shopId, 'accounting.synced', { kind: 'qbo_disconnected' });
    return reply.send({ ok: true, connected: false });
  });

  // ============================================================================
  // 2. QBO Chart-of-Accounts Discovery & Sync Settings
  // ============================================================================

  app.get('/v1/accounting/qbo/accounts', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['accounting.closeout_tax', 'shop.integrations_manage']);
    const query = request.query as { refresh?: string };
    const forceRefresh = query.refresh === '1' || query.refresh === 'true';

    const existingSettings = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      getOrBuildQboSyncSettings(client, session.shopId),
    );

    const fetchedAtMs = existingSettings.accounts_fetched_at
      ? Date.parse(existingSettings.accounts_fetched_at)
      : NaN;
    const cacheFresh =
      existingSettings.cached_accounts.length > 0 &&
      Number.isFinite(fetchedAtMs) &&
      Date.now() - fetchedAtMs < 6 * 3600_000;

    if (!forceRefresh && cacheFresh) {
      return reply.send({
        accounts: existingSettings.cached_accounts,
        suggested_mapping: suggestCoaMapping(existingSettings.cached_accounts),
        fetched_at: existingSettings.accounts_fetched_at,
      });
    }

    const accounts = await executeWithQboRetry(ctx, session.shopId, session.userId, (qboSession) =>
      fetchQboAccounts({
        accessToken: qboSession.accessToken,
        realmId: qboSession.realmId,
        environment: qboSession.environment,
        fetchFn: ctx.qboFetchFn,
      }),
    );

    const suggestedMapping = suggestCoaMapping(accounts);
    const fetchedAtIso = new Date().toISOString();

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await client.query(
        `INSERT INTO qbo_sync_settings (
           shop_id, cached_accounts_jsonb, accounts_fetched_at, updated_at
         ) VALUES ($1, $2::jsonb, $3, now())
         ON CONFLICT (shop_id) DO UPDATE SET
           cached_accounts_jsonb = EXCLUDED.cached_accounts_jsonb,
           accounts_fetched_at = EXCLUDED.accounts_fetched_at,
           updated_at = now()`,
        [session.shopId, JSON.stringify(accounts), fetchedAtIso],
      );
    });

    return reply.send({
      accounts,
      suggested_mapping: suggestedMapping,
      fetched_at: fetchedAtIso,
    });
  });

  app.get('/v1/accounting/qbo/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const settings = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      getOrBuildQboSyncSettings(client, session.shopId),
    );

    return reply.send({ settings });
  });

  app.put('/v1/accounting/qbo/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.integrations_manage');
    const body = UpdateQboSyncSettingsBodySchema.parse(request.body ?? {});

    const settings = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const current = await getOrBuildQboSyncSettings(client, session.shopId);
      const nextAutoFinalize =
        body.auto_sync_on_finalize !== undefined
          ? body.auto_sync_on_finalize
          : current.auto_sync_on_finalize;
      const nextDailyEnabled =
        body.daily_auto_sync_enabled !== undefined
          ? body.daily_auto_sync_enabled
          : current.daily_auto_sync_enabled;
      const nextDailyHour =
        body.daily_sync_hour_local !== undefined
          ? body.daily_sync_hour_local
          : current.daily_sync_hour_local;
      const nextCoa = body.coa_mapping
        ? QboCoaMappingSchema.parse({ ...current.coa_mapping, ...body.coa_mapping })
        : current.coa_mapping;

      await client.query(
        `INSERT INTO qbo_sync_settings (
           shop_id, auto_sync_on_finalize, daily_auto_sync_enabled,
           daily_sync_hour_local, coa_mapping_jsonb, updated_at
         ) VALUES ($1, $2, $3, $4, $5::jsonb, now())
         ON CONFLICT (shop_id) DO UPDATE SET
           auto_sync_on_finalize = EXCLUDED.auto_sync_on_finalize,
           daily_auto_sync_enabled = EXCLUDED.daily_auto_sync_enabled,
           daily_sync_hour_local = EXCLUDED.daily_sync_hour_local,
           coa_mapping_jsonb = EXCLUDED.coa_mapping_jsonb,
           updated_at = now()`,
        [
          session.shopId,
          nextAutoFinalize,
          nextDailyEnabled,
          nextDailyHour,
          JSON.stringify(nextCoa),
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'qbo_sync_settings',
        entityId: session.shopId,
        action: 'QBO_SETTINGS_UPDATED',
        after: {
          auto_sync_on_finalize: nextAutoFinalize,
          daily_auto_sync_enabled: nextDailyEnabled,
          daily_sync_hour_local: nextDailyHour,
        },
        ipAddress: request.ip,
      });

      return getOrBuildQboSyncSettings(client, session.shopId);
    });

    return reply.send({ settings });
  });

  // ============================================================================
  // 3. Status, Push Sync & Pull Reconciliation (V1.13 Parity + Live QBO v3)
  // ============================================================================

  app.get('/v1/accounting/qbo/status', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const qbo = await loadQboIntegrationState(client, ctx, session.shopId);
      const settings = await getOrBuildQboSyncSettings(client, session.shopId);
      const recRes = await client.query(
        `SELECT * FROM accounting_sync_records
         WHERE provider = 'quickbooks'
         ORDER BY updated_at DESC
         LIMIT 50`,
      );
      const countsRes = await client.query<{
        synced_cnt: string;
        failed_cnt: string;
      }>(
        `SELECT count(*) FILTER (WHERE status = 'SYNCED') AS synced_cnt,
                count(*) FILTER (WHERE status = 'FAILED') AS failed_cnt
         FROM accounting_sync_records
         WHERE provider = 'quickbooks'`,
      );

      const coaMappedCount = Object.values(settings.coa_mapping).filter(
        (v) => typeof v === 'string' && v.trim().length > 0,
      ).length;

      return {
        connected: qbo.connected,
        account_label: qbo.intRow?.account_label ?? qbo.companyName ?? null,
        masked_preview: qbo.intRow?.masked_preview ?? null,
        environment: qbo.environment,
        missing_fields: qbo.missingFields,
        oauth_mode: qbo.appClient.mode,
        company_name: qbo.companyName,
        token_health: qbo.tokenHealth,
        reconnect_required: qbo.reconnectRequired,
        access_token_expires_at: qbo.accessTokenExpiresAt,
        coa_mapped_count: coaMappedCount,
        counts: {
          synced: Number(countsRes.rows[0]?.synced_cnt ?? '0'),
          failed: Number(countsRes.rows[0]?.failed_cnt ?? '0'),
        },
        records: recRes.rows.map((r) => formatSyncRecordRow(r)),
      };
    });

    return reply.send(out);
  });

  app.post('/v1/accounting/qbo/sync', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['accounting.closeout_tax', 'shop.integrations_manage']);
    const body = QboSyncBodySchema.parse(request.body ?? {});

    const headerIdem = request.headers['idempotency-key'];
    const idempotencyKey =
      (typeof headerIdem === 'string' && headerIdem.trim()) || body.idempotency_key?.trim() || '';
    if (!idempotencyKey) {
      throw new ApiError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header or body.idempotency_key is required for QBO sync',
      );
    }

    const res = await runQboPushSync(ctx, {
      shopId: session.shopId,
      userId: session.userId,
      mode: body.mode,
      entity_types: body.entity_types,
      invoice_ids: body.invoice_ids,
      payment_ids: body.payment_ids,
      po_ids: body.po_ids,
      limit: body.limit,
      idempotencyKey,
      ipAddress: request.ip,
      auditRole: session.roleCode,
    });

    return reply.code(res.status).send(res.payload);
  });

  app.post('/v1/accounting/qbo/pull', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['accounting.closeout_tax', 'shop.integrations_manage']);
    const body = QboPullBodySchema.parse(request.body ?? {});

    const out = await runQboPullSync(ctx, {
      shopId: session.shopId,
      userId: session.userId,
      mode: body.mode,
      sinceIso: body.since_iso,
      ipAddress: request.ip,
    });

    return reply.send(out);
  });
}
