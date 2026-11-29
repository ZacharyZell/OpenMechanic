import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  OnboardingStateResponseSchema,
  ApplyStarterPacksResponseSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPasswordScrypt } from '../src/auth.js';
import { loadConfig, type ApiConfig } from '../src/config.js';
import { LocalDiskMediaStore } from '../src/media-store.js';
import { scaleLaborCentsBigInt } from '../src/routes/onboarding.js';
import { buildApp } from '../src/server.js';

function resolvePgBin(binary: string): string {
  const homebrewPath = `/opt/homebrew/bin/${binary}`;
  if (existsSync(homebrewPath)) return homebrewPath;
  return binary;
}

async function getEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to get ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function extractSetCookie(resHeaders: Record<string, unknown>): string {
  const raw = resHeaders['set-cookie'];
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? [raw] : [];
  const sessionCookie = list.find((c) => c.startsWith('om_session='));
  if (!sessionCookie) throw new Error('Expected om_session Set-Cookie header');
  return sessionCookie.split(';')[0]!;
}

describe('OpenMechanic V1.16 Onboarding Wizard, Starter Packs, BigInt Labor Scaling, RBAC & OAuth Resumption', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerCookie = '';
  let managerCookie = '';
  let advisorCookie = '';
  let techCookie = '';
  let partsManagerCookie = '';
  let bookkeeperCookie = '';
  let shopBCookie = '';

  const loginAs = async (email: string, password: string, shopId: string): Promise<string> => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email, password, shop_id: shopId },
    });
    expect(res.statusCode).toBe(200);
    return extractSetCookie(res.headers);
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v116-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v116-'));
    const port = await getEphemeralPort();

    execFileSync(
      resolvePgBin('initdb'),
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C'],
      { stdio: 'pipe' },
    );
    execFileSync(
      resolvePgBin('pg_ctl'),
      [
        '-D',
        dataDir,
        '-l',
        join(dataDir, 'postgres.log'),
        '-w',
        '-t',
        '20',
        '-o',
        `-p ${port} -k ${dataDir} -h 127.0.0.1 -F`,
        'start',
      ],
      { stdio: 'pipe' },
    );

    const adminUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    const appUrl = `postgresql://om_app:om_app_local_dev@127.0.0.1:${port}/postgres`;
    const portalUrl = `postgresql://om_portal:om_portal_local_dev@127.0.0.1:${port}/postgres`;

    adminPool = createDbPool(adminUrl, { max: 4 });
    await runMigrations(adminPool);
    seed = await seedTwoShops(adminPool);

    // Seed dedicated MANAGER, PARTS_MANAGER, and BOOKKEEPER accounts on Shop A
    // with valid scrypt hashes so the full 6-role RBAC matrix runs end-to-end.
    const extraRoles = [
      { code: 'MANAGER', email: 'manager-v116@multishop.local', name: 'Alex Manager' },
      { code: 'PARTS_MANAGER', email: 'parts-v116@multishop.local', name: 'Pat Parts' },
      { code: 'BOOKKEEPER', email: 'books-v116@multishop.local', name: 'Brook Books' },
    ] as const;

    const passHash = hashPasswordScrypt('demo1234');
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      for (const spec of extraRoles) {
        const roleRes = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE shop_id IS NULL AND code = $1 LIMIT 1`,
          [spec.code],
        );
        const roleId = roleRes.rows[0]!.id;
        const userId = randomUUID();
        await client.query(
          `INSERT INTO users (
             id, organization_id, shop_id, email, password_hash, full_name, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, true)`,
          [userId, seed.orgAId, seed.shopAId, spec.email, passHash, spec.name],
        );
        await client.query(
          `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
          [seed.shopAId, userId, roleId],
        );
      }
    });

    appPool = createDbPool(appUrl, { max: 4 });
    portalPool = createDbPool(portalUrl, { max: 2 });

    config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      PORTAL_DATABASE_URL: portalUrl,
      MEDIA_STORAGE_DIR: mediaDir,
      APP_ORIGIN: 'http://127.0.0.1:3100',
    });

    const qboFetchStub: typeof fetch = async (input, init) => {
      const url = String(input);
      const bodyStr = typeof init?.body === 'string' ? init.body : '';
      if (url === 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer') {
        const params = new URLSearchParams(bodyStr);
        if (params.get('grant_type') === 'authorization_code') {
          return new Response(
            JSON.stringify({
              access_token: 'v116_qbo_access_token',
              refresh_token: 'v116_qbo_refresh_token',
              expires_in: 3600,
              x_refresh_token_expires_in: 8_640_000,
              token_type: 'bearer',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
      }
      if (url.includes('/companyinfo/')) {
        return new Response(
          JSON.stringify({ CompanyInfo: { CompanyName: 'Bayshore Service Demo LLC' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected_url', url }), { status: 404 });
    };

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      qboFetchFn: qboFetchStub,
      logger: false,
    });
    app = built.app;
    await app.ready();

    ownerCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    managerCookie = await loginAs('manager-v116@multishop.local', 'demo1234', seed.shopAId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    partsManagerCookie = await loginAs('parts-v116@multishop.local', 'demo1234', seed.shopAId);
    bookkeeperCookie = await loginAs('books-v116@multishop.local', 'demo1234', seed.shopAId);
    shopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (appPool) await appPool.end();
    if (portalPool) await portalPool.end();
    if (adminPool) await adminPool.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore if already stopped
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('derives live signals on GET /v1/onboarding/state as a pure read without inserting a row, and enforces the 6-role RBAC matrix', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/v1/onboarding/state' });
    expect(unauth.statusCode).toBe(401);

    // Pure-read GET returns 200 for OWNER, MANAGER, and SERVICE_ADVISOR; 403 for TECH, PARTS_MANAGER, BOOKKEEPER
    const ownerGet = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: ownerCookie },
    });
    expect(ownerGet.statusCode).toBe(200);
    const parsedState = OnboardingStateResponseSchema.parse(ownerGet.json());
    expect(parsedState.shop_id).toBe(seed.shopAId);
    expect(parsedState.current_step).toBe('shop_profile');
    expect(parsedState.is_complete).toBe(false);
    expect(parsedState.is_dismissed).toBe(false);
    expect(parsedState.updated_at).toBeNull();
    expect(parsedState.signals.shop_configured).toBe(true);
    expect(parsedState.signals.labor_rate_cents).toBe(18500);
    expect(parsedState.signals.has_parts_matrix_tiers).toBe(true);
    expect(parsedState.signals.canned_jobs_count).toBeGreaterThanOrEqual(1);
    expect(parsedState.signals.bay_count).toBeGreaterThanOrEqual(1);
    expect(parsedState.signals.team_count).toBeGreaterThanOrEqual(4);
    expect(parsedState.signals.customers_count).toBeGreaterThanOrEqual(1);

    // Confirm pure read did NOT insert a row in shop_onboarding_state
    const persistedRows = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const res = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM shop_onboarding_state WHERE shop_id = $1`,
        [seed.shopAId],
      );
      return res.rows[0]!.cnt;
    });
    expect(persistedRows).toBe(0);

    const managerGet = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: managerCookie },
    });
    expect(managerGet.statusCode).toBe(200);

    const advisorGet = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: advisorCookie },
    });
    expect(advisorGet.statusCode).toBe(200);

    for (const deniedCookie of [techCookie, partsManagerCookie, bookkeeperCookie]) {
      const deniedGet = await app.inject({
        method: 'GET',
        url: '/v1/onboarding/state',
        headers: { cookie: deniedCookie },
      });
      expect(deniedGet.statusCode).toBe(403);
    }

    // All 4 write endpoints enforce OWNER | MANAGER only (403 for SERVICE_ADVISOR, TECH, PARTS_MANAGER, BOOKKEEPER)
    for (const deniedWriteCookie of [advisorCookie, techCookie, partsManagerCookie, bookkeeperCookie]) {
      const pRes = await app.inject({
        method: 'PATCH',
        url: '/v1/onboarding/state',
        headers: { cookie: deniedWriteCookie },
        payload: { current_step: 'rates_and_jobs' },
      });
      expect(pRes.statusCode).toBe(403);

      const spRes = await app.inject({
        method: 'POST',
        url: '/v1/onboarding/starter-packs',
        headers: { cookie: deniedWriteCookie },
        payload: {},
      });
      expect(spRes.statusCode).toBe(403);

      const cmpRes = await app.inject({
        method: 'POST',
        url: '/v1/onboarding/complete',
        headers: { cookie: deniedWriteCookie },
        payload: {},
      });
      expect(cmpRes.statusCode).toBe(403);

      const rstRes = await app.inject({
        method: 'POST',
        url: '/v1/onboarding/reset',
        headers: { cookie: deniedWriteCookie },
        payload: {},
      });
      expect(rstRes.statusCode).toBe(403);
    }
  });

  it('persists PATCH /state mutual exclusivity, dismiss/reopen, bounded metadata validation, complete & reset transitions with audit logs', async () => {
    // Reject prototype pollution / oversized metadata / unknown strict keys
    const badProto = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/state',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      payload: '{"metadata":{"constructor":{"polluted":true}}}',
    });
    expect(badProto.statusCode).toBe(400);

    const badExtraKey = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/state',
      headers: { cookie: managerCookie },
      payload: { current_step: 'rates_and_jobs', unexpected_flag: true },
    });
    expect(badExtraKey.statusCode).toBe(400);

    // MANAGER advances step, marks skipped, and sets bounded metadata
    const skipRes = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/state',
      headers: { cookie: managerCookie },
      payload: {
        current_step: 'data_migration',
        mark_skipped: ['data_migration'],
        metadata: { preferred_import_source: 'TEKMETRIC' },
      },
    });
    expect(skipRes.statusCode).toBe(200);
    const afterSkip = OnboardingStateResponseSchema.parse(skipRes.json());
    expect(afterSkip.current_step).toBe('data_migration');
    expect(afterSkip.skipped_steps).toContain('data_migration');
    expect(afterSkip.metadata).toEqual({ preferred_import_source: 'TEKMETRIC' });

    // Marking completed removes from skipped (mutual exclusivity) & dismissing hides banner
    const compStepRes = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/state',
      headers: { cookie: ownerCookie },
      payload: {
        current_step: 'launch_ready',
        mark_completed: ['data_migration'],
        dismissed: true,
      },
    });
    expect(compStepRes.statusCode).toBe(200);
    const afterCompStep = OnboardingStateResponseSchema.parse(compStepRes.json());
    expect(afterCompStep.completed_steps).toContain('data_migration');
    expect(afterCompStep.skipped_steps).not.toContain('data_migration');
    expect(afterCompStep.is_dismissed).toBe(true);
    expect(afterCompStep.dismissed_at).not.toBeNull();

    // Re-open banner (dismissed: false)
    const undismissRes = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/state',
      headers: { cookie: ownerCookie },
      payload: { dismissed: false },
    });
    expect(undismissRes.statusCode).toBe(200);
    expect(undismissRes.json().is_dismissed).toBe(false);

    // Complete wizard
    const completeRes = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/complete',
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(completeRes.statusCode).toBe(200);
    const completed = OnboardingStateResponseSchema.parse(completeRes.json());
    expect(completed.is_complete).toBe(true);
    expect(completed.completed_at).not.toBeNull();
    expect(completed.current_step).toBe('launch_ready');

    // Reset wizard while preserving real shop data
    const resetRes = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/reset',
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(resetRes.statusCode).toBe(200);
    const afterReset = OnboardingStateResponseSchema.parse(resetRes.json());
    expect(afterReset.is_complete).toBe(false);
    expect(afterReset.is_dismissed).toBe(false);
    expect(afterReset.completed_at).toBeNull();
    expect(afterReset.current_step).toBe('shop_profile');
    expect(afterReset.completed_steps).toEqual([]);
    expect(afterReset.skipped_steps).toEqual([]);
    expect(afterReset.signals.customers_count).toBeGreaterThanOrEqual(1);

    // Confirm audit_logs recorded ONBOARDING_* mutations
    const auditActions = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const res = await client.query<{ action: string }>(
        `SELECT action FROM audit_logs
         WHERE shop_id = $1 AND entity_type = 'shop_onboarding_state'
         ORDER BY created_at ASC`,
        [seed.shopAId],
      );
      return res.rows.map((r) => r.action);
    });
    expect(auditActions).toContain('ONBOARDING_STATE_UPDATED');
    expect(auditActions).toContain('ONBOARDING_COMPLETED');
    expect(auditActions).toContain('ONBOARDING_RESET');
  });

  it('installs 5-tier COMPOUND_GRADUATED parts matrix & 6 canned jobs idempotently with exact BigInt labor scaling', async () => {
    // Verify BigInt helper matches exact half-up integer cents with zero float drift
    expect(scaleLaborCentsBigInt(16500n, 0.6)).toBe(9900n);
    expect(scaleLaborCentsBigInt(16777n, 0.7)).toBe(11744n); // 16777 * 70 = 1174390; +50 => 1174440 / 100 = 11744
    expect(scaleLaborCentsBigInt(18500n, 0.5)).toBe(9250n);

    // Create a fresh shop via POST /v1/shops with /setup-style Standard Parts Matrix placeholder + odd rate
    const createShopRes = await app.inject({
      method: 'POST',
      url: '/v1/shops',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'Bayshore Fresh Onboarding Auto',
        state_code: 'CA',
        compliance_profile: 'CA_BAR',
        labor_rate_cents: 16777,
        tax_rate_bps: 825,
      },
    });
    expect(createShopRes.statusCode).toBe(201);
    const freshShopId = createShopRes.json().shop.id as string;

    // Seed the untouched 'Standard Parts Matrix' placeholder like bootstrap_first_shop creates
    await withTenantTx(appPool, freshShopId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `UPDATE parts_matrices
         SET name = 'Standard Parts Matrix',
             mode = 'MULTIPLIER',
             min_gp_floor_bps = 4000,
             tiers_jsonb = '[{"minCostCents":0,"maxCostCents":10000000,"multiplierBps":18500}]'::jsonb
         WHERE shop_id = $1 AND is_default = true`,
        [freshShopId],
      );
    });

    const freshShopCookie = await loginAs('owner@multishop.local', 'demo1234', freshShopId);

    // Live GET on fresh shop shows rates_and_jobs pending (0 canned jobs)
    const beforeGet = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: freshShopCookie },
    });
    expect(beforeGet.statusCode).toBe(200);
    expect(beforeGet.json().signals.canned_jobs_count).toBe(0);
    expect(beforeGet.json().steps.find((s: { step_id: string }) => s.step_id === 'rates_and_jobs').auto_detected).toBe(
      false,
    );

    // First starter-pack call replaces Standard Parts Matrix placeholder + creates all 6 canned jobs
    const firstPackRes = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/starter-packs',
      headers: { cookie: freshShopCookie },
      payload: {},
    });
    expect(firstPackRes.statusCode).toBe(200);
    const firstPack = ApplyStarterPacksResponseSchema.parse(firstPackRes.json());
    expect(firstPack.parts_matrix_applied).toBe(true);
    expect(firstPack.parts_matrix_skipped_reason).toBeNull();
    expect(firstPack.canned_jobs_created).toBe(6);
    expect(firstPack.canned_jobs_skipped).toBe(0);
    expect(firstPack.created_codes).toEqual([
      'OIL-SYN',
      'DIAG-CHK',
      'BRK-FRT',
      'TIRE-ROT',
      'BATT-SVC',
      'AC-SERV',
    ]);
    expect(firstPack.state.signals.parts_matrix_mode).toBe('COMPOUND_GRADUATED');
    expect(firstPack.state.signals.parts_min_gp_floor_bps).toBe(4000);
    expect(firstPack.state.signals.canned_jobs_count).toBe(6);

    // Verify exact 5-tier curve & exact BigInt unit_price_cents stored in PG
    const dbCheck = await withTenantTx(appPool, freshShopId, seed.multiShopOwnerId, async (client) => {
      const pm = await client.query<{ name: string; mode: string; tiers_jsonb: unknown[] }>(
        `SELECT name, mode, tiers_jsonb FROM parts_matrices WHERE shop_id = $1 ORDER BY is_default DESC LIMIT 1`,
        [freshShopId],
      );
      const cj = await client.query<{ code: string }>(
        `SELECT code FROM canned_jobs WHERE shop_id = $1 ORDER BY created_at ASC`,
        [freshShopId],
      );
      const tireLine = await client.query<{ unit_price_cents: string }>(
        `SELECT cjl.unit_price_cents
         FROM canned_job_lines cjl
         JOIN canned_jobs cj ON cj.id = cjl.canned_job_id
         WHERE cj.shop_id = $1 AND cj.code = 'TIRE-ROT' AND cjl.line_type = 'REPAIR_LABOR'
         LIMIT 1`,
        [freshShopId],
      );
      return {
        pm: pm.rows[0]!,
        cjCount: cj.rows.length,
        tirePriceCents: tireLine.rows[0]!.unit_price_cents,
      };
    });
    expect(dbCheck.pm.name).toBe('Industry Standard Graduated Matrix');
    expect(dbCheck.pm.mode).toBe('COMPOUND_GRADUATED');
    expect(dbCheck.pm.tiers_jsonb).toHaveLength(5);
    expect(dbCheck.cjCount).toBe(6);
    expect(dbCheck.tirePriceCents).toBe('11744'); // 16777 * 0.70 exact BigInt half-up!

    // Second call MUST be completely idempotent (0 created, 6 skipped, matrix not overwritten)
    const secondPackRes = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/starter-packs',
      headers: { cookie: freshShopCookie },
      payload: {},
    });
    expect(secondPackRes.statusCode).toBe(200);
    const secondPack = ApplyStarterPacksResponseSchema.parse(secondPackRes.json());
    expect(secondPack.parts_matrix_applied).toBe(false);
    expect(secondPack.parts_matrix_skipped_reason).toBe('STARTER_OR_CUSTOM_MATRIX_ALREADY_CONFIGURED');
    expect(secondPack.canned_jobs_created).toBe(0);
    expect(secondPack.canned_jobs_skipped).toBe(6);
    expect(secondPack.skipped_codes).toEqual(firstPack.created_codes);

    // Customize parts matrix and test overwrite_parts_matrix: true + audit before/after
    await withTenantTx(appPool, freshShopId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `UPDATE parts_matrices SET name = 'Custom Shop Curve' WHERE shop_id = $1`,
        [freshShopId],
      );
    });

    const skipCustomRes = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/starter-packs',
      headers: { cookie: freshShopCookie },
      payload: { apply_canned_jobs: false },
    });
    expect(skipCustomRes.statusCode).toBe(200);
    expect(skipCustomRes.json().parts_matrix_applied).toBe(false);
    expect(skipCustomRes.json().parts_matrix_skipped_reason).toBe('CUSTOM_PARTS_MATRIX_EXISTS');

    const overwriteRes = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/starter-packs',
      headers: { cookie: freshShopCookie },
      payload: { overwrite_parts_matrix: true, apply_canned_jobs: false },
    });
    expect(overwriteRes.statusCode).toBe(200);
    expect(overwriteRes.json().parts_matrix_applied).toBe(true);

    const overwriteAudit = await withTenantTx(appPool, freshShopId, seed.multiShopOwnerId, async (client) => {
      const res = await client.query<{ before_jsonb: Record<string, unknown> | null; after_jsonb: Record<string, unknown> }>(
        `SELECT before_jsonb, after_jsonb FROM audit_logs
         WHERE shop_id = $1 AND action = 'ONBOARDING_STARTER_PACKS_APPLIED'
         ORDER BY created_at DESC LIMIT 1`,
        [freshShopId],
      );
      return res.rows[0]!;
    });
    expect((overwriteAudit.before_jsonb?.parts_matrix as Record<string, unknown>)?.name).toBe(
      'Custom Shop Curve',
    );
    expect((overwriteAudit.after_jsonb?.parts_matrix as Record<string, unknown>)?.name).toBe(
      'Industry Standard Graduated Matrix',
    );
  });

  it('enforces cross-tenant RLS & om_portal isolation, and supports QBO OAuth return_to=/counter/onboarding resumption with open-redirect blocks', async () => {
    // Cross-tenant isolation: Shop B state stays clean & isolated from Shop A mutations
    const shopBGet = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: shopBCookie },
    });
    expect(shopBGet.statusCode).toBe(200);
    expect(shopBGet.json().shop_id).toBe(seed.shopBId);
    expect(shopBGet.json().updated_at).toBeNull();

    // Direct cross-tenant SQL write under Shop A context targeting Shop B fails RLS (42501)
    let rlsErrCode: string | undefined;
    try {
      await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
        await client.query(
          `INSERT INTO shop_onboarding_state (shop_id, current_step) VALUES ($1, 'shop_profile')`,
          [seed.shopBId],
        );
      });
    } catch (err) {
      rlsErrCode = (err as { code?: string }).code;
    }
    expect(rlsErrCode).toBe('42501');

    // om_portal privilege denial on shop_onboarding_state (42501)
    let portalErrCode: string | undefined;
    const portalClient = await portalPool.connect();
    try {
      await portalClient.query('SELECT * FROM public.shop_onboarding_state LIMIT 1');
    } catch (err) {
      portalErrCode = (err as { code?: string }).code;
    } finally {
      portalClient.release();
    }
    expect(portalErrCode).toBe('42501');

    // Configure BYO QuickBooks client on Shop A
    const putQbo = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/quickbooks',
      headers: { cookie: ownerCookie },
      payload: {
        client_id: 'v116_byo_client_id',
        client_secret: 'v116_byo_client_secret',
        environment: 'sandbox',
      },
    });
    expect(putQbo.statusCode).toBe(200);

    // Reject open redirects & traversal on QBO OAuth start
    for (const badReturnTo of [
      'https://evil.example/steal',
      '//evil.example/steal',
      '/counter/../admin',
      '/portal/login',
    ]) {
      const badStart = await app.inject({
        method: 'POST',
        url: '/v1/accounting/qbo/oauth/start',
        headers: { cookie: ownerCookie },
        payload: { environment: 'sandbox', return_to: badReturnTo },
      });
      expect(badStart.statusCode).toBe(400);
    }

    // Allow /counter/onboarding?step=accounting_and_payments and resume via callback
    const onboardingReturnTo = '/counter/onboarding?step=accounting_and_payments';
    const startOk = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/oauth/start',
      headers: { cookie: ownerCookie },
      payload: { environment: 'sandbox', return_to: onboardingReturnTo },
    });
    expect(startOk.statusCode).toBe(200);
    const authUrl = new URL(startOk.json().authorize_url as string);
    const stateParam = authUrl.searchParams.get('state')!;
    expect(stateParam.length).toBeGreaterThan(20);

    // Verify stored return_to in qbo_oauth_states
    const stateHash = createHash('sha256').update(stateParam, 'utf8').digest('hex');
    const storedState = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const res = await client.query<{ return_to: string }>(
        `SELECT return_to FROM qbo_oauth_states WHERE state_hash = $1`,
        [stateHash],
      );
      return res.rows[0]!;
    });
    expect(storedState.return_to).toBe(onboardingReturnTo);

    // Callback redirects cleanly with single ? and &qbo=connected
    const callbackOk = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?code=auth_code_v116&state=${encodeURIComponent(
        stateParam,
      )}&realmId=9341452109876543`,
      headers: { cookie: ownerCookie },
    });
    expect(callbackOk.statusCode).toBe(302);
    expect(callbackOk.headers.location).toBe(
      '/counter/onboarding?step=accounting_and_payments&qbo=connected',
    );

    // Live onboarding GET now detects QBO connected & accounting_and_payments auto_detected
    const afterQboGet = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: ownerCookie },
    });
    expect(afterQboGet.statusCode).toBe(200);
    const afterQbo = OnboardingStateResponseSchema.parse(afterQboGet.json());
    expect(afterQbo.signals.qbo_connected).toBe(true);
    expect(
      afterQbo.steps.find((s) => s.step_id === 'accounting_and_payments')?.auto_detected,
    ).toBe(true);

    // Verify error callback also safely preserves /counter/onboarding?step=accounting_and_payments&qbo=error&reason=access_denied
    const startForDenied = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/oauth/start',
      headers: { cookie: ownerCookie },
      payload: { environment: 'sandbox', return_to: onboardingReturnTo },
    });
    expect(startForDenied.statusCode).toBe(200);
    const deniedState = new URL(startForDenied.json().authorize_url as string).searchParams.get(
      'state',
    )!;

    const callbackDenied = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?error=access_denied&state=${encodeURIComponent(
        deniedState,
      )}`,
      headers: { cookie: ownerCookie },
    });
    expect(callbackDenied.statusCode).toBe(302);
    expect(callbackDenied.headers.location).toBe(
      '/counter/onboarding?step=accounting_and_payments&qbo=error&reason=access_denied',
    );
  });
});
