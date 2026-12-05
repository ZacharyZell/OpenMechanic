import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  CreateTeamMemberResponseSchema,
  InvitePreviewResponseSchema,
  ResetMemberPasswordResponseSchema,
  TeamMembersListResponseSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  seedV127TeamDemo,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('OpenMechanic V1.27 Team Management, Staff Auth, Bay PIN & Granular Permissions', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerACookie = '';
  let ownerAId = '';
  let ownerBCookie = '';
  let advisorACookie = '';
  let managerACookie = '';

  const loginAs = async (email: string, password: string, shopId?: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email, password, ...(shopId ? { shop_id: shopId } : {}) },
    });
    return res;
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-v127-pg-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-v127-media-'));

    const pgPort = await getEphemeralPort();
    execFileSync(
      resolvePgBin('initdb'),
      ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8'],
      { stdio: 'ignore' },
    );
    execFileSync(
      resolvePgBin('pg_ctl'),
      ['-D', dataDir, '-o', `-p ${pgPort} -k ${dataDir}`, '-l', join(dataDir, 'pg.log'), 'start'],
      { stdio: 'ignore' },
    );

    const adminUrl = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
    const appUrl = `postgres://om_app:om_app_dev@127.0.0.1:${pgPort}/postgres`;
    const portalUrl = `postgres://om_portal:om_portal_dev@127.0.0.1:${pgPort}/postgres`;

    adminPool = createDbPool(adminUrl);
    await runMigrations(adminPool);

    await adminPool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_app') THEN
          CREATE ROLE om_app LOGIN PASSWORD 'om_app_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_portal') THEN
          CREATE ROLE om_portal LOGIN PASSWORD 'om_portal_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO om_app, om_portal;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO om_app;
      REVOKE ALL ON public.staff_invite_tokens FROM om_portal;
    `);

    seed = await seedTwoShops(adminPool);
    await seedV127TeamDemo(adminPool, seed);
    await adminPool.query(
      `UPDATE public.user_shop_roles usr
       SET permission_overrides_jsonb = '{"team.manage": true}'::jsonb
       FROM public.users u
       WHERE u.id = usr.user_id
         AND lower(btrim(u.email)) = 'advisor@shopb.local'
         AND usr.shop_id = $1`,
      [seed.shopBId],
    );

    appPool = createDbPool(appUrl);
    portalPool = createDbPool(portalUrl);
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
    });
    app = built.app;
    await app.ready();

    const ownerARes = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    expect(ownerARes.statusCode).toBe(200);
    ownerACookie = extractSetCookie(ownerARes.headers);
    ownerAId = ownerARes.json().user.id as string;

    const ownerBRes = await loginAs('advisor@shopb.local', 'demo1234', seed.shopBId);
    expect(ownerBRes.statusCode).toBe(200);
    ownerBCookie = extractSetCookie(ownerBRes.headers);

    const advisorARes = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    expect(advisorARes.statusCode).toBe(200);
    advisorACookie = extractSetCookie(advisorARes.headers);

    const mgrPinRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'manager@shopa.local', pin: '1357', shop_id: seed.shopAId },
    });
    expect(mgrPinRes.statusCode).toBe(200);
    managerACookie = extractSetCookie(mgrPinRes.headers);
  }, 60_000);

  afterAll(async () => {
    if (app) await app.close();
    if (appPool) await appPool.end();
    if (portalPool) await portalPool.end();
    if (adminPool) await adminPool.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, 'stop', '-m', 'immediate'], {
          stdio: 'ignore',
        });
      } catch {
        // ignore
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('lists team members with RBAC rate redaction and verifies portal isolation', async () => {
    const ownerListRes = await app.inject({
      method: 'GET',
      url: '/v1/team/members',
      headers: { cookie: ownerACookie },
    });
    expect(ownerListRes.statusCode).toBe(200);
    const ownerList = TeamMembersListResponseSchema.parse(ownerListRes.json());
    expect(ownerList.can_view_pay_rates).toBe(true);
    expect(ownerList.invite_ttl_hours).toBe(72);

    const seededTech = ownerList.members.find((m) => m.email === 'tech@shopa.local');
    expect(seededTech).toBeTruthy();
    expect(seededTech!.has_pin).toBe(true);
    expect(seededTech!.hourly_base_rate_cents).toBeGreaterThan(0);

    // Give advisor team.manage WITHOUT payroll.view_rates -> rates must be null
    const grantRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: ownerACookie },
      payload: {
        permission_overrides: {
          'team.manage': true,
          'payroll.view_rates': false,
        },
      },
    });
    expect(grantRes.statusCode).toBe(200);

    const advListRes = await app.inject({
      method: 'GET',
      url: '/v1/team/members',
      headers: { cookie: advisorACookie },
    });
    expect(advListRes.statusCode).toBe(200);
    const advList = TeamMembersListResponseSchema.parse(advListRes.json());
    expect(advList.can_view_pay_rates).toBe(false);
    for (const member of advList.members) {
      expect(member.hourly_base_rate_cents).toBeNull();
      expect(member.flat_rate_cents).toBeNull();
    }

    // Restore advisor overrides
    await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: ownerACookie },
      payload: { permission_overrides: {} },
    });

    // Portal role must be completely blocked from reading staff_invite_tokens
    await expect(
      portalPool.query('SELECT id FROM public.staff_invite_tokens LIMIT 1'),
    ).rejects.toThrow(/permission denied/i);
  });

  it('enforces the full 72h staff invite lifecycle: hash storage, 404/410 states, single-use accept & PIN setup', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/team/members',
      headers: { cookie: ownerACookie },
      payload: {
        full_name: 'Elena Vargas',
        email: 'elena.vargas@shopa.local',
        role_code: 'SERVICE_ADVISOR',
        phone: '+14155550199',
        job_title: 'Junior Service Advisor',
        hourly_base_rate_cents: 3200,
        mode: 'INVITE',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = CreateTeamMemberResponseSchema.parse(createRes.json());
    expect(created.mode).toBe('INVITE');
    expect(created.invite_token).toBeTruthy();
    expect(created.invite_url).toBe(`/invite/${created.invite_token}`);
    expect(created.temp_password).toBeNull();
    expect(created.member.is_active).toBe(false);

    const rawToken = created.invite_token!;
    const expectedHash = createHash('sha256').update(rawToken, 'utf8').digest();

    const dbTokenRow = await adminPool.query<{ token_hash: Buffer; expires_at: Date }>(
      `SELECT token_hash, expires_at FROM public.staff_invite_tokens WHERE user_id = $1`,
      [created.member.id],
    );
    expect(dbTokenRow.rows.length).toBe(1);
    expect(Buffer.compare(dbTokenRow.rows[0]!.token_hash, expectedHash)).toBe(0);

    // Invalid token -> 404
    const notFoundRes = await app.inject({
      method: 'GET',
      url: '/v1/public/invites/definitely-not-a-valid-invite-token-12345',
    });
    expect(notFoundRes.statusCode).toBe(404);

    // Preview valid invite -> 200
    const previewRes = await app.inject({
      method: 'GET',
      url: `/v1/public/invites/${rawToken}`,
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = InvitePreviewResponseSchema.parse(previewRes.json());
    expect(preview.valid).toBe(true);
    expect(preview.email).toBe('elena.vargas@shopa.local');
    expect(preview.role_code).toBe('SERVICE_ADVISOR');

    // Re-issuing invite revokes prior token (410 INVITE_REVOKED)
    const reissueRes = await app.inject({
      method: 'POST',
      url: `/v1/team/members/${created.member.id}/reset-password`,
      headers: { cookie: ownerACookie },
      payload: { mode: 'INVITE' },
    });
    expect(reissueRes.statusCode).toBe(200);
    const reissued = ResetMemberPasswordResponseSchema.parse(reissueRes.json());
    expect(reissued.invite_token).toBeTruthy();
    expect(reissued.invite_token).not.toBe(rawToken);

    const revokedRes = await app.inject({
      method: 'GET',
      url: `/v1/public/invites/${rawToken}`,
    });
    expect(revokedRes.statusCode).toBe(410);
    expect(revokedRes.json().code).toBe('INVITE_REVOKED');

    // Simulate expired token -> 410 INVITE_EXPIRED, then restore for accept test
    await adminPool.query(
      `UPDATE public.staff_invite_tokens SET expires_at = now() - interval '1 hour' WHERE user_id = $1 AND revoked_at IS NULL`,
      [created.member.id],
    );
    const expiredRes = await app.inject({
      method: 'GET',
      url: `/v1/public/invites/${reissued.invite_token}`,
    });
    expect(expiredRes.statusCode).toBe(410);
    expect(expiredRes.json().code).toBe('INVITE_EXPIRED');

    await adminPool.query(
      `UPDATE public.staff_invite_tokens SET expires_at = now() + interval '48 hours' WHERE user_id = $1 AND revoked_at IS NULL`,
      [created.member.id],
    );

    // Accept invite with password + 4-digit Bay PIN
    const acceptRes = await app.inject({
      method: 'POST',
      url: `/v1/public/invites/${reissued.invite_token}/accept`,
      payload: {
        password: 'ElenaSecurePassword!27',
        pin: '4821',
      },
    });
    expect(acceptRes.statusCode).toBe(200);
    const acceptJson = acceptRes.json();
    expect(acceptJson.auth_method).toBe('INVITE');
    expect(acceptJson.user.has_pin).toBe(true);
    expect(acceptJson.user.must_change_password).toBe(false);
    const elenaCookie = extractSetCookie(acceptRes.headers);

    // Accepted session immediately works on dispatch
    const dispatchRes = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: elenaCookie },
    });
    expect(dispatchRes.statusCode).toBe(200);

    // Replay same invite token -> 410 INVITE_ALREADY_USED
    const replayRes = await app.inject({
      method: 'POST',
      url: `/v1/public/invites/${reissued.invite_token}/accept`,
      payload: { password: 'AnotherPassword!99' },
    });
    expect(replayRes.statusCode).toBe(410);
    expect(replayRes.json().code).toBe('INVITE_ALREADY_USED');
  });

  it('enforces temp-password forced rotation, token_version revocation, and auth/me unlock', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/team/members',
      headers: { cookie: ownerACookie },
      payload: {
        full_name: 'Marcus Bell',
        email: 'marcus.bell@shopa.local',
        role_code: 'SERVICE_ADVISOR',
        mode: 'TEMP_PASSWORD',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = CreateTeamMemberResponseSchema.parse(createRes.json());
    expect(created.temp_password).toBeTruthy();
    expect(created.temp_password!.length).toBeGreaterThanOrEqual(10);
    expect(created.member.must_change_password).toBe(true);

    const loginRes = await loginAs('marcus.bell@shopa.local', created.temp_password!, seed.shopAId);
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().user.must_change_password).toBe(true);
    const staleTempCookie = extractSetCookie(loginRes.headers);

    // Operational route blocked until password changed
    const blockedDispatch = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: staleTempCookie },
    });
    expect(blockedDispatch.statusCode).toBe(403);
    expect(blockedDispatch.json().code).toBe('PASSWORD_CHANGE_REQUIRED');

    // /v1/auth/me remains allowed
    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: staleTempCookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.must_change_password).toBe(true);

    // Wrong current_password rejected unconditionally
    const wrongCurRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/change-password',
      headers: { cookie: staleTempCookie },
      payload: {
        current_password: 'WrongTempPassword!',
        new_password: 'MarcusRotatedPassword!27',
      },
    });
    expect(wrongCurRes.statusCode).toBe(401);
    expect(wrongCurRes.json().code).toBe('INVALID_CURRENT_PASSWORD');

    // Valid password rotation bumps token_version and unlocks routes
    const rotateRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/change-password',
      headers: { cookie: staleTempCookie },
      payload: {
        current_password: created.temp_password!,
        new_password: 'MarcusRotatedPassword!27',
      },
    });
    expect(rotateRes.statusCode).toBe(200);
    expect(rotateRes.json().must_change_password).toBe(false);
    const freshCookie = extractSetCookie(rotateRes.headers);

    // Old token invalidated immediately via token_version check
    const staleAfterRotate = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: staleTempCookie },
    });
    expect(staleAfterRotate.statusCode).toBe(401);
    expect(staleAfterRotate.json().code).toBe('SESSION_REVOKED');

    // Fresh token works
    const unlockedDispatch = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: freshCookie },
    });
    expect(unlockedDispatch.statusCode).toBe(200);
  });

  it('enforces Bay PIN login, PIN-session password checks, uniform 401 anti-enumeration, 5-attempt lockout & unlock', async () => {
    // Seeded tech@shopa.local PIN login
    const techPinRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'tech@shopa.local', pin: '2468', shop_id: seed.shopAId },
    });
    expect(techPinRes.statusCode).toBe(200);
    expect(techPinRes.json().auth_method).toBe('PIN');
    const techPinCookie = extractSetCookie(techPinRes.headers);

    // PIN-authenticated set-pin requires current_password
    const missingPwdRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/set-pin',
      headers: { cookie: techPinCookie },
      payload: { pin: '5555' },
    });
    expect(missingPwdRes.statusCode).toBe(400);
    expect(missingPwdRes.json().code).toBe('CURRENT_PASSWORD_REQUIRED');

    const badPwdRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/set-pin',
      headers: { cookie: techPinCookie },
      payload: { pin: '5555', current_password: 'wrong-password' },
    });
    expect(badPwdRes.statusCode).toBe(401);
    expect(badPwdRes.json().code).toBe('INVALID_CURRENT_PASSWORD');

    const goodPwdRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/set-pin',
      headers: { cookie: techPinCookie },
      payload: { pin: '2468', current_password: 'demo1234' },
    });
    expect(goodPwdRes.statusCode).toBe(200);

    // Anti-enumeration: non-existent email and PIN-less advisor return identical 401
    const missingUserRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'nonexistent@shopa.local', pin: '1234', shop_id: seed.shopAId },
    });
    const pinlessUserRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'advisor@shopa.local', pin: '1234', shop_id: seed.shopAId },
    });
    expect(missingUserRes.statusCode).toBe(401);
    expect(pinlessUserRes.statusCode).toBe(401);
    expect(missingUserRes.json().code).toBe(pinlessUserRes.json().code);
    expect(missingUserRes.json().message).toBe(pinlessUserRes.json().message);

    // 5 bad PIN tries on tech@shopa.local -> 1..4 401, 5th 429 PIN_LOCKED
    for (let i = 1; i <= 4; i += 1) {
      const badRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/pin-login',
        payload: { email: 'tech@shopa.local', pin: '9999', shop_id: seed.shopAId },
      });
      expect(badRes.statusCode).toBe(401);
    }
    const fifthRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'tech@shopa.local', pin: '9999', shop_id: seed.shopAId },
    });
    expect(fifthRes.statusCode).toBe(429);
    expect(fifthRes.json().code).toBe('PIN_LOCKED');

    // Even valid PIN is blocked while locked
    const lockedGoodPinRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'tech@shopa.local', pin: '2468', shop_id: seed.shopAId },
    });
    expect(lockedGoodPinRes.statusCode).toBe(429);
    expect(lockedGoodPinRes.json().code).toBe('PIN_LOCKED');

    // Manager unlocks tech's PIN via PATCH /v1/team/members/:userId
    const unlockRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.techAId}`,
      headers: { cookie: managerACookie },
      payload: { unlock_pin: true },
    });
    expect(unlockRes.statusCode).toBe(200);
    expect(unlockRes.json().member.pin_locked_until).toBeNull();
    expect(unlockRes.json().member.pin_failed_attempts).toBe(0);

    // Unlocked tech immediately logs in with valid PIN
    const unlockedLoginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      payload: { email: 'tech@shopa.local', pin: '2468', shop_id: seed.shopAId },
    });
    expect(unlockedLoginRes.statusCode).toBe(200);
  });

  it('enforces real-time granular permission overrides without re-login and blocks manager privilege escalation', async () => {
    // Pick an open Shop A RO or create one via Customer + Vehicle + RO
    const custRes = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: ownerACookie },
      payload: {
        first_name: 'Perm',
        last_name: 'Tester',
        phone: '+14155550177',
      },
    });
    expect(custRes.statusCode).toBe(201);
    const customerId = custRes.json().customer.id as string;

    const vehRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: ownerACookie },
      payload: {
        customer_id: customerId,
        year: 2022,
        make: 'Honda',
        model: 'Civic',
      },
    });
    expect(vehRes.statusCode).toBe(201);
    const vehicleId = vehRes.json().vehicle.id as string;

    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: ownerACookie },
      payload: {
        customer_id: customerId,
        vehicle_id: vehicleId,
        customer_concern: 'Brake inspection & promo test',
        odometer_in: 41200,
      },
    });
    expect(roRes.statusCode).toBe(201);
    const roId = roRes.json().repair_order.id as string;

    const jobRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/jobs`,
      headers: { cookie: ownerACookie },
      payload: { title: 'Front Brake Service' },
    });
    expect(jobRes.statusCode).toBe(201);
    const jobId = jobRes.json().job.id as string;

    // Revoke ro.discounts_apply on advisor@shopa.local
    const revokeRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: ownerACookie },
      payload: { permission_overrides: { 'ro.discounts_apply': false } },
    });
    expect(revokeRes.statusCode).toBe(200);

    // Same advisorACookie (NO re-login) sees live effective_permissions update
    const meRevoked = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: advisorACookie },
    });
    expect(meRevoked.statusCode).toBe(200);
    expect(meRevoked.json().activeShop.effective_permissions).not.toContain('ro.discounts_apply');
    expect(meRevoked.json().activeShop.effective_permissions).toContain('ro.estimate_write');

    // Discount line & apply-promo immediately return 403 MISSING_PERMISSION
    const blockedLineRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorACookie },
      payload: {
        job_id: jobId,
        line_type: 'DISCOUNT',
        discount_tax_scope: 'PRE_TAX_NON_TAXABLE',
        description: 'Loyalty Discount',
        qty: 1,
        unit_price_cents: 500,
      },
    });
    expect(blockedLineRes.statusCode).toBe(403);
    expect(blockedLineRes.json().code).toBe('MISSING_PERMISSION');

    const blockedPromoRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/apply-promo`,
      headers: { cookie: advisorACookie },
      payload: { promo_code: 'SAVE10' },
    });
    expect(blockedPromoRes.statusCode).toBe(403);
    expect(blockedPromoRes.json().code).toBe('MISSING_PERMISSION');

    // Non-discount labor line still succeeds (advisor retains ro.estimate_write)
    const allowedLineRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorACookie },
      payload: {
        job_id: jobId,
        line_type: 'REPAIR_LABOR',
        description: 'Brake pad replacement labor',
        qty: 1,
        billed_hours: 1.5,
        unit_price_cents: 15000,
      },
    });
    expect(allowedLineRes.statusCode).toBe(201);

    // Restore ro.discounts_apply -> same cookie immediately succeeds on DISCOUNT line
    const restoreRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: ownerACookie },
      payload: { permission_overrides: {} },
    });
    expect(restoreRes.statusCode).toBe(200);

    const restoredLineRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorACookie },
      payload: {
        job_id: jobId,
        line_type: 'DISCOUNT',
        discount_tax_scope: 'PRE_TAX_NON_TAXABLE',
        description: 'Restored Discount',
        qty: 1,
        unit_price_cents: 500,
      },
    });
    expect(restoredLineRes.statusCode).toBe(201);

    // Manager anti-escalation:
    // 1) Manager cannot promote anyone to OWNER
    const promoteOwnerRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: managerACookie },
      payload: { role_code: 'OWNER' },
    });
    expect(promoteOwnerRes.statusCode).toBe(403);

    // 2) Manager cannot grant a permission they do not hold (revoke payroll.run_approve on manager first)
    const mgrMeRes = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: managerACookie },
    });
    const managerId = mgrMeRes.json().user.id as string;
    await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${managerId}`,
      headers: { cookie: ownerACookie },
      payload: { permission_overrides: { 'payroll.run_approve': false } },
    });

    const escalateRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: managerACookie },
      payload: { permission_overrides: { 'payroll.run_approve': true } },
    });
    expect(escalateRes.statusCode).toBe(403);
    expect(escalateRes.json().code).toBe('MISSING_PERMISSION');

    await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${managerId}`,
      headers: { cookie: ownerACookie },
      payload: { permission_overrides: {} },
    });
  });

  it('enforces Last-Owner protection, self-deactivation block, manager vs OWNER guard, multi-shop attach & zero-secret audit logs', async () => {
    // Self-deactivation blocked
    const selfDeactivateRes = await app.inject({
      method: 'POST',
      url: `/v1/team/members/${ownerAId}/deactivate`,
      headers: { cookie: ownerACookie },
    });
    expect(selfDeactivateRes.statusCode).toBe(409);
    expect(selfDeactivateRes.json().code).toBe('CANNOT_DEACTIVATE_SELF');

    // Last-Owner demotion blocked
    const demoteLastOwnerRes = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${ownerAId}`,
      headers: { cookie: ownerACookie },
      payload: { role_code: 'MANAGER' },
    });
    expect(demoteLastOwnerRes.statusCode).toBe(409);
    expect(demoteLastOwnerRes.json().code).toBe('LAST_OWNER_PROTECTED');

    // Manager cannot modify or deactivate OWNER
    const mgrEditOwner = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${ownerAId}`,
      headers: { cookie: managerACookie },
      payload: { job_title: 'Hijacked' },
    });
    expect(mgrEditOwner.statusCode).toBe(403);

    const mgrDeactivateOwner = await app.inject({
      method: 'POST',
      url: `/v1/team/members/${ownerAId}/deactivate`,
      headers: { cookie: managerACookie },
    });
    expect(mgrDeactivateOwner.statusCode).toBe(403);

    // Cross-org isolation: Shop B owner cannot read/modify Shop A advisor or claim Shop A email
    const crossShopPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/team/members/${seed.advisorAId}`,
      headers: { cookie: ownerBCookie },
      payload: { job_title: 'Cross Org' },
    });
    expect(crossShopPatch.statusCode).toBe(404);

    const crossOrgEmail = await app.inject({
      method: 'POST',
      url: '/v1/team/members',
      headers: { cookie: ownerBCookie },
      payload: {
        full_name: 'Duplicate Email',
        email: 'advisor@shopa.local',
        role_code: 'SERVICE_ADVISOR',
        mode: 'INVITE',
      },
    });
    expect(crossOrgEmail.statusCode).toBe(409);
    expect(crossOrgEmail.json().code).toBe('EMAIL_UNAVAILABLE');

    // Create Shop A2 in Org A via OWNER so we can test same-org multi-shop attach & selective deactivation
    const newShopRes = await app.inject({
      method: 'POST',
      url: '/v1/shops',
      headers: { cookie: ownerACookie },
      payload: {
        name: 'Bay Area Multi-Shop #2',
        state_code: 'CA',
        compliance_profile: 'CA_BAR',
      },
    });
    expect(newShopRes.statusCode).toBe(201);
    const shopA2Id = newShopRes.json().shop.id as string;

    // Create a fresh Org A staff member in Shop A
    const staffRes = await app.inject({
      method: 'POST',
      url: '/v1/team/members',
      headers: { cookie: ownerACookie },
      payload: {
        full_name: 'Multi Loc Advisor',
        email: 'multiloc.advisor@shopa.local',
        role_code: 'SERVICE_ADVISOR',
        mode: 'TEMP_PASSWORD',
        temp_password: 'MultiLocPassword!27',
      },
    });
    expect(staffRes.statusCode).toBe(201);
    const multiUserId = staffRes.json().member.id as string;

    // Clear must_change_password so user has active session
    const multiLogin1 = await loginAs('multiloc.advisor@shopa.local', 'MultiLocPassword!27', seed.shopAId);
    const multiTempCookie = extractSetCookie(multiLogin1.headers);
    const rotateMulti = await app.inject({
      method: 'POST',
      url: '/v1/auth/change-password',
      headers: { cookie: multiTempCookie },
      payload: {
        current_password: 'MultiLocPassword!27',
        new_password: 'MultiLocRotated!27',
      },
    });
    expect(rotateMulti.statusCode).toBe(200);
    const multiActiveCookie = extractSetCookie(rotateMulti.headers);

    // Owner switches into Shop A2 and attaches existing Org A staff member preserving credentials
    const switchRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/switch-shop',
      headers: { cookie: ownerACookie },
      payload: { shop_id: shopA2Id },
    });
    expect(switchRes.statusCode).toBe(200);
    const ownerA2Cookie = extractSetCookie(switchRes.headers);

    const attachRes = await app.inject({
      method: 'POST',
      url: '/v1/team/members',
      headers: { cookie: ownerA2Cookie },
      payload: {
        full_name: 'Multi Loc Advisor',
        email: 'multiloc.advisor@shopa.local',
        role_code: 'MANAGER',
        mode: 'INVITE',
      },
    });
    expect(attachRes.statusCode).toBe(201);
    expect(attachRes.json().attached_existing_org_user).toBe(true);
    expect(attachRes.json().invite_token).toBeNull();
    expect(attachRes.json().temp_password).toBeNull();

    // Switch back to Shop A and deactivate multiUserId in Shop A ONLY
    const deactShopARes = await app.inject({
      method: 'POST',
      url: `/v1/team/members/${multiUserId}/deactivate`,
      headers: { cookie: ownerACookie },
    });
    expect(deactShopARes.statusCode).toBe(200);
    expect(deactShopARes.json().member.is_active).toBe(true); // Still active globally (Shop A2!)
    expect(deactShopARes.json().member.membership_active).toBe(false);

    // Multi-shop user's Shop A session is immediately revoked
    const revokedShopASession = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: multiActiveCookie },
    });
    expect(revokedShopASession.statusCode).toBe(401);
    expect(revokedShopASession.json().code).toBe('SESSION_REVOKED');

    // Yet multiUserId can still log into Shop A2 with preserved password!
    const shopA2LoginRes = await loginAs('multiloc.advisor@shopa.local', 'MultiLocRotated!27', shopA2Id);
    expect(shopA2LoginRes.statusCode).toBe(200);
    expect(shopA2LoginRes.json().activeShop.role_code).toBe('MANAGER');

    // Deactivating their final shop (Shop A2) globally deactivates the user
    const deactShopA2Res = await app.inject({
      method: 'POST',
      url: `/v1/team/members/${multiUserId}/deactivate`,
      headers: { cookie: ownerA2Cookie },
    });
    expect(deactShopA2Res.statusCode).toBe(200);
    expect(deactShopA2Res.json().member.is_active).toBe(false);

    const lockedOutLogin = await loginAs('multiloc.advisor@shopa.local', 'MultiLocRotated!27', shopA2Id);
    expect(lockedOutLogin.statusCode).toBe(401);

    // Reactivate in Shop A2 restores login
    const reactivateRes = await app.inject({
      method: 'POST',
      url: `/v1/team/members/${multiUserId}/reactivate`,
      headers: { cookie: ownerA2Cookie },
    });
    expect(reactivateRes.statusCode).toBe(200);
    expect(reactivateRes.json().member.is_active).toBe(true);

    // Zero-secret audit log assertion across all V1.27 user/invite events
    const auditRes = await adminPool.query<{
      action: string;
      before_jsonb: unknown;
      after_jsonb: unknown;
    }>(
      `SELECT action, before_jsonb, after_jsonb
       FROM public.audit_logs
       WHERE action IN (
         'INVITE_STAFF', 'ACCEPT_STAFF_INVITE', 'CREATE_STAFF_TEMP_PASSWORD',
         'ATTACH_ORG_STAFF', 'SET_TEMP_PASSWORD', 'CHANGE_PASSWORD',
         'SET_BAY_PIN', 'CLEAR_BAY_PIN', 'PIN_LOGIN_LOCKED',
         'UPDATE_STAFF_ROLE_PERMS', 'ADMIN_UPDATE_STAFF_AND_PIN',
         'DEACTIVATE_STAFF', 'REACTIVATE_STAFF'
       )`,
    );
    expect(auditRes.rows.length).toBeGreaterThan(0);
    const serializedAudit = JSON.stringify(auditRes.rows);
    for (const secretFragment of [
      'ElenaSecurePassword!27',
      'MarcusRotatedPassword!27',
      'MultiLocPassword!27',
      'MultiLocRotated!27',
      'password_hash',
      'pin_hash',
      'token_hash',
      '4821',
      '2468',
      '1357',
    ]) {
      expect(serializedAudit).not.toContain(secretFragment);
    }
  });
});
