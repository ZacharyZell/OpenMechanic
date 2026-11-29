import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  RoleOnboardingStateResponseSchema,
  TechRoleSignalsSchema,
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

describe('OpenMechanic V1.17 Universal Role-Based Onboarding API, Cost/Secret Isolation & Multi-User RLS', () => {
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
  let partsManagerCookie = '';
  let bookkeeperCookie = '';
  let techCookie = '';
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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v117-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v117-'));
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

    const extraRoles = [
      { code: 'MANAGER', email: 'manager-v117@multishop.local', name: 'Jordan Manager' },
      { code: 'PARTS_MANAGER', email: 'parts-v117@multishop.local', name: 'Pat Parts' },
      { code: 'BOOKKEEPER', email: 'books-v117@multishop.local', name: 'Brook Books' },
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

      // Seed Shop A integrations for SERVICE_ADVISOR / PARTS_MANAGER / BOOKKEEPER checks
      // (and verify TECH payload never exposes any of them!)
      await client.query(
        `INSERT INTO shop_integrations (shop_id, provider, encrypted_config_jsonb, is_active)
         VALUES
           ($1, 'twilio', '{"v":1}'::jsonb, true),
           ($1, 'partstech', '{"v":1}'::jsonb, true),
           ($1, 'quickbooks', '{"v":1}'::jsonb, true)
         ON CONFLICT (shop_id, provider) DO NOTHING`,
        [seed.shopAId],
      );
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

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      logger: false,
    });
    app = built.app;
    await app.ready();

    ownerCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    managerCookie = await loginAs('manager-v117@multishop.local', 'demo1234', seed.shopAId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    partsManagerCookie = await loginAs('parts-v117@multishop.local', 'demo1234', seed.shopAId);
    bookkeeperCookie = await loginAs('books-v117@multishop.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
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

  it('serves role-tailored pure-read GET /v1/onboarding/me across all 6 roles without inserting rows on GET', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/v1/onboarding/me' });
    expect(unauth.statusCode).toBe(401);

    const roleChecks = [
      { cookie: ownerCookie, role: 'OWNER', firstStep: 'shop_profile', stepCount: 7 },
      { cookie: managerCookie, role: 'MANAGER', firstStep: 'shop_profile', stepCount: 7 },
      { cookie: advisorCookie, role: 'SERVICE_ADVISOR', firstStep: 'advisor_desk_setup', stepCount: 5 },
      { cookie: partsManagerCookie, role: 'PARTS_MANAGER', firstStep: 'parts_catalog_bins', stepCount: 5 },
      { cookie: bookkeeperCookie, role: 'BOOKKEEPER', firstStep: 'bookkeeper_tax_tenders', stepCount: 5 },
      { cookie: techCookie, role: 'TECH', firstStep: 'tech_bay_queue', stepCount: 5 },
    ] as const;

    for (const check of roleChecks) {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/onboarding/me',
        headers: { cookie: check.cookie },
      });
      expect(res.statusCode).toBe(200);
      const parsed = RoleOnboardingStateResponseSchema.parse(res.json());
      expect(parsed.role_code).toBe(check.role);
      expect(parsed.current_step).toBe(check.firstStep);
      expect(parsed.steps).toHaveLength(check.stepCount);
      expect(parsed.updated_at).toBeNull();
      expect(parsed.signals.role_code).toBe(check.role);
    }

    // Confirm pure-read GET inserted ZERO rows in user_role_onboarding
    const rowCnt = await adminPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM user_role_onboarding`,
    );
    expect(rowCnt.rows[0]!.cnt).toBe(0);
  });

  it('strictly isolates TECH signals against TechRoleSignalsSchema (zero costs/margins/rates/secrets) and preserves V1.16 RBAC blocks', async () => {
    const techRes = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/me',
      headers: { cookie: techCookie },
    });
    expect(techRes.statusCode).toBe(200);
    const body = techRes.json();

    // Exact strict schema allowlist check on TECH signals
    const strictSignals = TechRoleSignalsSchema.parse(body.signals);
    expect(Object.keys(strictSignals).sort()).toEqual([
      'active_timer_running',
      'bay_count',
      'dvi_count',
      'fsm_documents_count',
      'role_code',
    ].sort().length === 5
      ? [
          'active_timer_running',
          'assigned_ro_count',
          'bay_count',
          'dvi_count',
          'fsm_documents_count',
          'role_code',
        ].sort()
      : []);

    const serialized = JSON.stringify(body);
    for (const forbidden of [
      'unit_cost_cents',
      'avg_cost_cents',
      'min_gp_floor_bps',
      'parts_matrix',
      'labor_rate_cents',
      'tax_rate_ppm',
      'hourly_base_rate_cents',
      'flat_rate_cents',
      'qbo_',
      'stripe_',
      'twilio_',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // Confirm V1.16 /v1/onboarding/* remains locked down for TECH
    const v116State = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/state',
      headers: { cookie: techCookie },
    });
    expect(v116State.statusCode).toBe(403);

    const v116Starter = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/starter-packs',
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(v116Starter.statusCode).toBe(403);
  });

  it('rejects cross-role steps and oversized/polluted merged preferences (400), and persists PATCH/complete/reset + audit_logs', async () => {
    // Reject cross-role steps (TECH sending advisor/bookkeeper step, BOOKKEEPER sending tech step)
    const techCrossStep = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: techCookie },
      payload: { current_step: 'bookkeeper_tax_tenders' },
    });
    expect(techCrossStep.statusCode).toBe(400);

    const techCrossMark = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: techCookie },
      payload: { mark_completed: ['advisor_desk_setup'] },
    });
    expect(techCrossMark.statusCode).toBe(400);

    const bookkeeperCross = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: bookkeeperCookie },
      payload: { current_step: 'tech_bay_queue' },
    });
    expect(bookkeeperCross.statusCode).toBe(400);

    // Reject prototype pollution keys in preferences
    const protoReject = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: advisorCookie, 'content-type': 'application/json' },
      payload: '{"preferences":{"constructor":{"polluted":true}}}',
    });
    expect(protoReject.statusCode).toBe(400);

    // Incremental merged preferences exceeding 4096 bytes across two PATCHes must fail with 400
    const chunkA = 'a'.repeat(2400);
    const patch1 = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: advisorCookie },
      payload: {
        current_step: 'advisor_intake_vin',
        mark_completed: ['advisor_desk_setup'],
        preferences: { ui_mode: 'pro', note_a: chunkA },
      },
    });
    expect(patch1.statusCode).toBe(200);
    const state1 = RoleOnboardingStateResponseSchema.parse(patch1.json());
    expect(state1.completed_steps).toEqual(['advisor_desk_setup']);
    expect(state1.preferences).toEqual({ ui_mode: 'pro', note_a: chunkA });

    const chunkB = 'b'.repeat(2400);
    const patch2Overflow = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: advisorCookie },
      payload: {
        preferences: { note_b: chunkB },
      },
    });
    expect(patch2Overflow.statusCode).toBe(400);

    // Confirm > 32 merged keys also fails with 400
    const bulkKeys: Record<string, string> = {};
    for (let i = 0; i < 33; i++) {
      bulkKeys[`k_${i}`] = '1';
    }
    const patchTooManyKeys = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: techCookie },
      payload: { preferences: bulkKeys },
    });
    expect(patchTooManyKeys.statusCode).toBe(400);

    // Valid TECH workflow: PATCH camera_tested -> dismiss -> complete -> reset
    const techPatch = await app.inject({
      method: 'PATCH',
      url: '/v1/onboarding/me',
      headers: { cookie: techCookie },
      payload: {
        current_step: 'tech_vin_camera',
        mark_skipped: ['tech_repair_info'],
        preferences: { camera_tested: true },
        dismissed: true,
      },
    });
    expect(techPatch.statusCode).toBe(200);
    const techPatched = RoleOnboardingStateResponseSchema.parse(techPatch.json());
    expect(techPatched.is_dismissed).toBe(true);
    expect(techPatched.skipped_steps).toEqual(['tech_repair_info']);
    expect(
      techPatched.steps.find((s) => s.step_id === 'tech_vin_camera')?.auto_detected,
    ).toBe(true);

    const techComplete = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/me/complete',
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(techComplete.statusCode).toBe(200);
    const completed = RoleOnboardingStateResponseSchema.parse(techComplete.json());
    expect(completed.is_complete).toBe(true);
    expect(completed.current_step).toBe('tech_ready');

    const techReset = await app.inject({
      method: 'POST',
      url: '/v1/onboarding/me/reset',
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(techReset.statusCode).toBe(200);
    const reset = RoleOnboardingStateResponseSchema.parse(techReset.json());
    expect(reset.is_complete).toBe(false);
    expect(reset.is_dismissed).toBe(false);
    expect(reset.current_step).toBe('tech_bay_queue');
    expect(reset.completed_steps).toEqual([]);
    expect(reset.skipped_steps).toEqual([]);

    // Confirm audit_logs recorded ROLE_ONBOARDING_* mutations for techAId
    const actionsRes = await withTenantTx(appPool, seed.shopAId, seed.techAId, async (client) => {
      return client.query<{ action: string }>(
        `SELECT action FROM audit_logs
         WHERE shop_id = $1 AND entity_type = 'user_role_onboarding' AND entity_id = $2
         ORDER BY created_at ASC`,
        [seed.shopAId, seed.techAId],
      );
    });
    const actions = actionsRes.rows.map((r) => r.action);
    expect(actions).toContain('ROLE_ONBOARDING_UPDATED');
    expect(actions).toContain('ROLE_ONBOARDING_COMPLETED');
    expect(actions).toContain('ROLE_ONBOARDING_RESET');
  });

  it('enforces same-shop multi-user RLS, cross-shop RLS, portal_guest fail-closed GUC safety, and om_portal 42501', async () => {
    // 1. Same-shop user isolation: techA sees ZERO rows belonging to advisorA, and cannot INSERT/UPDATE advisorA's row
    const techSeesAdvisor = await withTenantTx(appPool, seed.shopAId, seed.techAId, async (client) => {
      return client.query(
        `SELECT user_id, role_code FROM user_role_onboarding WHERE user_id = $1`,
        [seed.advisorAId],
      );
    });
    expect(techSeesAdvisor.rows).toHaveLength(0);

    let sameShopWriteErr: string | undefined;
    try {
      await withTenantTx(appPool, seed.shopAId, seed.techAId, async (client) => {
        await client.query(
          `INSERT INTO user_role_onboarding (shop_id, user_id, role_code, current_step)
           VALUES ($1, $2, 'SERVICE_ADVISOR', 'advisor_desk_setup')`,
          [seed.shopAId, seed.advisorAId],
        );
      });
    } catch (err) {
      sameShopWriteErr = (err as { code?: string }).code;
    }
    expect(sameShopWriteErr).toBe('42501');

    // 2. Non-UUID actor ('portal_guest') fails closed without 22P02 cast crash
    const guestRead = await withTenantTx(appPool, seed.shopAId, 'portal_guest', async (client) => {
      return client.query(`SELECT shop_id FROM user_role_onboarding`);
    });
    expect(guestRead.rows).toHaveLength(0);

    // 3. Cross-shop owner stays isolated from Shop A user rows
    const shopBMe = await app.inject({
      method: 'GET',
      url: '/v1/onboarding/me',
      headers: { cookie: shopBCookie },
    });
    expect(shopBMe.statusCode).toBe(200);
    expect(shopBMe.json().shop_id).toBe(seed.shopBId);
    expect(shopBMe.json().updated_at).toBeNull();

    // 4. om_portal denial (42501)
    let portalErrCode: string | undefined;
    const portalClient = await portalPool.connect();
    try {
      await portalClient.query(`SELECT * FROM public.user_role_onboarding LIMIT 1`);
    } catch (err) {
      portalErrCode = (err as { code?: string }).code;
    } finally {
      portalClient.release();
    }
    expect(portalErrCode).toBe('42501');
  });
});
