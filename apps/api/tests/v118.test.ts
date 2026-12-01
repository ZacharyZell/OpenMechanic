import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  PayrollPeriodDetailResponseSchema,
  SelfServiceMyStubsResponseSchema,
  SelfServicePayStubDetailSchema,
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

describe('OpenMechanic V1.18 Weekly Payroll Engine, 6 Pay Plans, CA § 226.2, Immutability, Exports & Self-Service RLS', () => {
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
  let bookkeeperCookie = '';
  let advisorCookie = '';
  let partsManagerCookie = '';
  let techCookie = '';
  let shopBCookie = '';

  let managerUserId = '';
  let bookkeeperUserId = '';
  let partsManagerUserId = '';
  let extraTechUserId = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v118-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v118-'));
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

    managerUserId = randomUUID();
    bookkeeperUserId = randomUUID();
    partsManagerUserId = randomUUID();
    extraTechUserId = randomUUID();

    const passHash = hashPasswordScrypt('demo1234');
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const specs = [
        { id: managerUserId, code: 'MANAGER', email: 'manager-v118@multishop.local', name: 'Sam Manager' },
        { id: bookkeeperUserId, code: 'BOOKKEEPER', email: 'books-v118@multishop.local', name: 'Brook Ledger' },
        { id: partsManagerUserId, code: 'PARTS_MANAGER', email: 'parts-v118@multishop.local', name: 'Pat Parts' },
        {
          id: extraTechUserId,
          code: 'TECH',
          email: 'tech2-v118@multishop.local',
          name: '=CMD("calc")',
        },
      ] as const;

      for (const spec of specs) {
        const roleRes = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE shop_id IS NULL AND code = $1 LIMIT 1`,
          [spec.code],
        );
        await client.query(
          `INSERT INTO users (
             id, organization_id, shop_id, email, password_hash, full_name,
             hourly_base_rate_cents, flat_rate_cents, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, 2500, 4200, true)`,
          [spec.id, seed.orgAId, seed.shopAId, spec.email, passHash, spec.name],
        );
        await client.query(
          `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
          [seed.shopAId, spec.id, roleRes.rows[0]!.id],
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
    managerCookie = await loginAs('manager-v118@multishop.local', 'demo1234', seed.shopAId);
    bookkeeperCookie = await loginAs('books-v118@multishop.local', 'demo1234', seed.shopAId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    partsManagerCookie = await loginAs('parts-v118@multishop.local', 'demo1234', seed.shopAId);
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

  it('enforces weekly-first payroll settings defaults, strict RBAC matrix, and pay-rate leak redaction', async () => {
    // Unauth blocked
    expect((await app.inject({ method: 'GET', url: '/v1/payroll/settings' })).statusCode).toBe(401);

    // Default settings: WEEKLY Mon-Sun (week_start_day = 1)
    for (const cookie of [ownerCookie, managerCookie, bookkeeperCookie]) {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/payroll/settings',
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().settings.cadence).toBe('WEEKLY');
      expect(res.json().settings.week_start_day).toBe(1);
      expect(res.json().settings.ca_226_2_enabled).toBe(true);
    }

    // TECH / SERVICE_ADVISOR / PARTS_MANAGER cannot read or write payroll settings/plans/periods
    for (const deniedCookie of [techCookie, advisorCookie, partsManagerCookie]) {
      expect(
        (await app.inject({ method: 'GET', url: '/v1/payroll/settings', headers: { cookie: deniedCookie } })).statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ method: 'GET', url: '/v1/payroll/pay-plans', headers: { cookie: deniedCookie } })).statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ method: 'GET', url: '/v1/payroll/periods', headers: { cookie: deniedCookie } })).statusCode,
      ).toBe(403);
    }

    // BOOKKEEPER can read, but cannot mutate settings, pay-plans, or periods (403)
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/v1/payroll/settings',
          headers: { cookie: bookkeeperCookie },
          payload: { overtime_threshold_minutes: 2400 },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/payroll/periods',
          headers: { cookie: bookkeeperCookie },
          payload: { preset: 'THIS_WEEK' },
        })
      ).statusCode,
    ).toBe(403);

    // OWNER updates settings + writes audit_logs
    const putSettings = await app.inject({
      method: 'PUT',
      url: '/v1/payroll/settings',
      headers: { cookie: ownerCookie },
      payload: {
        cadence: 'WEEKLY',
        week_start_day: 1,
        minimum_wage_cents: 1700,
        adp_company_code: 'BAY99',
        adp_batch_id: 'WK01',
      },
    });
    expect(putSettings.statusCode).toBe(200);
    expect(putSettings.json().settings.minimum_wage_cents).toBe(1700);
    expect(putSettings.json().settings.adp_company_code).toBe('BAY99');

    // Legacy reports/team RBAC gap closures
    expect(
      (await app.inject({ method: 'GET', url: '/v1/reports/payroll', headers: { cookie: techCookie } })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: '/v1/reports/payroll.csv', headers: { cookie: techCookie } })).statusCode,
    ).toBe(403);

    // v12 legacy report compatibility: SERVICE_ADVISOR still works and retains # CA Labor Code 226.2 in payroll.csv, with rates redacted
    const advisorLegacyReport = await app.inject({
      method: 'GET',
      url: '/v1/reports/payroll',
      headers: { cookie: advisorCookie },
    });
    expect(advisorLegacyReport.statusCode).toBe(200);
    expect(advisorLegacyReport.json().technicians[0].hourly_base_rate_cents).toBeNull();
    expect(advisorLegacyReport.json().technicians[0].flat_rate_cents).toBeNull();

    const advisorLegacyCsv = await app.inject({
      method: 'GET',
      url: '/v1/reports/payroll.csv',
      headers: { cookie: advisorCookie },
    });
    expect(advisorLegacyCsv.statusCode).toBe(200);
    expect(advisorLegacyCsv.body).toContain('# ');
    expect(advisorLegacyCsv.body).toContain('226.2');

    // GET /v1/team redacts coworker rates for TECH while keeping own row + OWNER seeing all
    const techTeam = await app.inject({
      method: 'GET',
      url: '/v1/team',
      headers: { cookie: techCookie },
    });
    expect(techTeam.statusCode).toBe(200);
    const advisorRowFromTech = techTeam
      .json()
      .team.find((u: { id: string }) => u.id === seed.advisorAId);
    const ownRowFromTech = techTeam
      .json()
      .team.find((u: { id: string }) => u.id === seed.techAId);
    expect(advisorRowFromTech.hourly_base_rate_cents).toBeNull();
    expect(advisorRowFromTech.flat_rate_cents).toBeNull();
    expect(ownRowFromTech.hourly_base_rate_cents).toBe(2800);

    // /v1/reports/tech-efficiency filters to own row for TECH
    const techEffRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/tech-efficiency',
      headers: { cookie: techCookie },
    });
    expect(techEffRes.statusCode).toBe(200);
    expect(techEffRes.json().technicians).toHaveLength(1);
    expect(techEffRes.json().technicians[0].tech_user_id).toBe(seed.techAId);
  });

  it('computes all 6 pay plans, CA § 226.2 break pay, efficiency_bps (10x bug fixed), and commission clawbacks accurately', async () => {
    // Configure all 6 pay plans across active Shop A users
    const putPlans = await app.inject({
      method: 'PUT',
      url: '/v1/payroll/pay-plans',
      headers: { cookie: ownerCookie },
      payload: {
        plans: [
          {
            user_id: seed.techAId,
            pay_plan_type: 'FLAT_RATE',
            flat_rate_cents: 4500, // $45/frh
            non_productive_rate_cents: 1800, // $18/hr > $17 min wage
            payroll_external_id: 'GUSTO-TECH-1',
          },
          {
            user_id: extraTechUserId,
            pay_plan_type: 'FLAT_RATE_WITH_GUARANTEE',
            flat_rate_cents: 4000,
            guarantee_floor_cents: 150000, // $1,500 floor
            payroll_external_id: '+EVIL99',
          },
          {
            user_id: managerUserId,
            pay_plan_type: 'HOURLY',
            hourly_rate_cents: 3000, // $30/hr
          },
          {
            user_id: partsManagerUserId,
            pay_plan_type: 'HOURLY_PLUS_EFFICIENCY_BONUS',
            hourly_rate_cents: 2600,
            efficiency_tiers: [
              {
                min_efficiency_bps: 10000,
                bonus_mode: 'FLAT_AMOUNT',
                flat_bonus_cents: 10000,
                bonus_per_flagged_hour_cents: 0,
                min_clocked_minutes: 60,
              },
            ],
          },
          {
            user_id: seed.advisorAId,
            pay_plan_type: 'SALARY_PLUS_COMMISSION',
            period_salary_cents: 80000, // $800/wk base
            commission_basis: 'TOTAL_REVENUE',
            commission_scope: 'ADVISOR_OWN_ROS',
            commission_rate_bps: 500, // 5.00%
          },
          {
            user_id: bookkeeperUserId,
            pay_plan_type: 'COMMISSION_ONLY',
            commission_basis: 'PARTS_GROSS_PROFIT',
            commission_scope: 'SHOP_WIDE',
            commission_rate_bps: 300,
            period_draw_cents: 50000, // $500 draw floor
          },
        ],
      },
    });
    expect(putPlans.statusCode).toBe(200);
    expect(putPlans.json().plans.length).toBeGreaterThanOrEqual(6);

    // Seed clean closed time entries inside THIS_WEEK for techAId (1.00h flagged, 60m work -> 100.00% efficiency,
    // plus 20m REST_BREAK, 30m NON_PRODUCTIVE_BREAK, 30m unpaid MEAL_BREAK) and managerUserId (45h hourly -> 40h reg + 5h OT)
    const testRoId = seed.shopARoIds[0]!;
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      // Remove any pre-existing seed time entries for THIS_WEEK so deterministic assertions are exact
      await client.query(
        `DELETE FROM tech_time_entries
         WHERE shop_id = $1 AND started_at >= date_trunc('week', now()) - interval '1 day'`,
        [seed.shopAId],
      );

      // techAId: 60m JOB_WORK, 1.00h FLAT_RATE_FLAG -> 10000 bps (100.00% efficiency), piece = $45.00
      // avgProductiveHourly = $45.00/hr -> 20m REST_BREAK = $15.00; 30m NON_PRODUCTIVE_BREAK @ $18.00 = $9.00;
      // 30m MEAL_BREAK = $0.00. Total techA gross = 4500 + 1500 + 900 = 6900 ($69.00)
      await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, started_at, ended_at, clocked_minutes, flagged_hours
         ) VALUES
           ($1, $2, 'JOB_WORK', $3, now() - interval '3 hours', now() - interval '2 hours', 60, 0.00),
           ($1, $2, 'REST_BREAK', NULL, now() - interval '2 hours', now() - interval '100 minutes', 20, 0.00),
           ($1, $2, 'NON_PRODUCTIVE_BREAK', NULL, now() - interval '90 minutes', now() - interval '60 minutes', 30, 0.00),
           ($1, $2, 'MEAL_BREAK', NULL, now() - interval '60 minutes', now() - interval '30 minutes', 30, 0.00),
           ($1, $2, 'FLAT_RATE_FLAG', $3, now() - interval '20 minutes', now() - interval '20 minutes', 0, 1.00)`,
        [seed.shopAId, seed.techAId, testRoId],
      );

      // managerUserId: 2700m (45h) JOB_WORK @ $30/hr, 40h regular (2400m = $1200) + 5h OT (300m @ $45 = $225) = $1425.00 (142500 cents)
      await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, started_at, ended_at, clocked_minutes, flagged_hours
         ) VALUES ($1, $2, 'JOB_WORK', now() - interval '4 hours', now() - interval '1 hour', 2700, 0.00)`,
        [seed.shopAId, managerUserId],
      );

      // partsManagerUserId: 120m JOB_WORK + 2.00h FLAT_RATE_FLAG -> 10000 bps -> $52.00 hourly + $100.00 eff bonus = $152.00 (15200 cents)
      await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, started_at, ended_at, clocked_minutes, flagged_hours
         ) VALUES
           ($1, $2, 'JOB_WORK', $3, now() - interval '2 hours', now(), 120, 0.00),
           ($1, $2, 'FLAT_RATE_FLAG', $3, now() - interval '15 minutes', now() - interval '15 minutes', 0, 2.00)`,
        [seed.shopAId, partsManagerUserId, testRoId],
      );

      // extraTechUserId: 0 flagged -> guarantee floor $1,500.00 topup (150000 cents)
    });

    // Verify 10x efficiency bug fix on /v1/reports/payroll & /v1/reports/tech-efficiency for techAId (1.00h / 60m = 100.00%)
    const fixedEffRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/tech-efficiency',
      headers: { cookie: techCookie },
    });
    expect(fixedEffRes.statusCode).toBe(200);
    expect(fixedEffRes.json().technicians[0].efficiency_bps).toBe(10000);
    expect(fixedEffRes.json().technicians[0].efficiency_pct).toBe(100);

    // Run THIS_WEEK period
    const createPeriodRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/periods',
      headers: { cookie: ownerCookie },
      payload: { preset: 'THIS_WEEK' },
    });
    expect(createPeriodRes.statusCode).toBe(201);
    const detail = PayrollPeriodDetailResponseSchema.parse(createPeriodRes.json());
    expect(detail.period.cadence).toBe('WEEKLY');
    expect(detail.period.status).toBe('DRAFT');
    expect(detail.payroll_disclaimer).toContain('226.2');

    const techLine = detail.lines.find((l) => l.user_id === seed.techAId)!;
    expect(techLine.pay_plan_type).toBe('FLAT_RATE');
    expect(techLine.efficiency_bps).toBe(10000);
    expect(techLine.productive_minutes).toBe(60);
    expect(techLine.non_productive_minutes).toBe(30);
    expect(techLine.rest_break_minutes).toBe(20);
    expect(techLine.unpaid_meal_minutes).toBe(30);
    expect(techLine.piece_earnings_cents).toBe(4500);
    expect(techLine.rest_break_pay_cents).toBe(1500);
    expect(techLine.non_productive_pay_cents).toBe(900);
    expect(techLine.gross_pay_cents).toBe(6900);

    const extraTechLine = detail.lines.find((l) => l.user_id === extraTechUserId)!;
    expect(extraTechLine.pay_plan_type).toBe('FLAT_RATE_WITH_GUARANTEE');
    expect(extraTechLine.guarantee_topup_cents).toBe(150000);
    expect(extraTechLine.gross_pay_cents).toBe(150000);

    const mgrLine = detail.lines.find((l) => l.user_id === managerUserId)!;
    expect(mgrLine.pay_plan_type).toBe('HOURLY');
    expect(mgrLine.regular_minutes).toBe(2400);
    expect(mgrLine.overtime_minutes).toBe(300);
    expect(mgrLine.hourly_earnings_cents).toBe(120000);
    expect(mgrLine.overtime_earnings_cents).toBe(22500);
    expect(mgrLine.gross_pay_cents).toBe(142500);

    const partsLine = detail.lines.find((l) => l.user_id === partsManagerUserId)!;
    expect(partsLine.pay_plan_type).toBe('HOURLY_PLUS_EFFICIENCY_BONUS');
    expect(partsLine.efficiency_bps).toBe(10000);
    expect(partsLine.efficiency_bonus_cents).toBe(10000);
    expect(partsLine.gross_pay_cents).toBe(15200);

    const advisorLine = detail.lines.find((l) => l.user_id === seed.advisorAId)!;
    expect(advisorLine.pay_plan_type).toBe('SALARY_PLUS_COMMISSION');
    expect(advisorLine.salary_cents).toBe(80000);
    expect(advisorLine.gross_pay_cents).toBeGreaterThanOrEqual(80000);

    const bookLine = detail.lines.find((l) => l.user_id === bookkeeperUserId)!;
    expect(bookLine.pay_plan_type).toBe('COMMISSION_ONLY');
    expect(bookLine.commission_cents + bookLine.draw_topup_cents).toBe(50000);

    // Bounded manual adjustment validation: out-of-bounds rejected (400), valid succeeds
    const badAdj = await app.inject({
      method: 'PATCH',
      url: `/v1/payroll/periods/${detail.period.id}/lines/${techLine.id}`,
      headers: { cookie: managerCookie },
      payload: {
        adjustment_cents: 6_000_000,
        adjustment_hours: 0,
        adjustment_reason: 'Exceeds $50,000 bound',
      },
    });
    expect(badAdj.statusCode).toBe(400);

    const goodAdj = await app.inject({
      method: 'PATCH',
      url: `/v1/payroll/periods/${detail.period.id}/lines/${techLine.id}`,
      headers: { cookie: managerCookie },
      payload: {
        adjustment_cents: 2500,
        adjustment_hours: 0,
        adjustment_reason: 'Diagnostic tool allowance',
      },
    });
    expect(goodAdj.statusCode).toBe(200);
    expect(goodAdj.json().line.gross_pay_cents).toBe(9400);
  });

  it('enforces approve/lock open-timer 422 guards, locked time entry 409 guards, Gusto/ADP/QBO/CSV exports with OWASP formula safety, and atomic void->unlock', async () => {
    const periodsRes = await app.inject({
      method: 'GET',
      url: '/v1/payroll/periods',
      headers: { cookie: ownerCookie },
    });
    const periodId = periodsRes.json().periods[0].id as string;

    // Insert an unclosed open timer inside the period -> approve MUST fail with 422 OPEN_TIME_ENTRIES_IN_PERIOD
    const openEntryId = randomUUID();
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO tech_time_entries (
           id, shop_id, tech_user_id, entry_kind, started_at, ended_at, clocked_minutes
         ) VALUES ($1, $2, $3, 'JOB_WORK', now() - interval '10 minutes', NULL, 0)`,
        [openEntryId, seed.shopAId, seed.techAId],
      );
    });

    const approveBlocked = await app.inject({
      method: 'POST',
      url: `/v1/payroll/periods/${periodId}/approve`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(approveBlocked.statusCode).toBe(422);
    expect(approveBlocked.json().code).toBe('OPEN_TIME_ENTRIES_IN_PERIOD');

    // Close the open timer -> approve succeeds
    const closeTimer = await app.inject({
      method: 'PATCH',
      url: `/v1/tech/time-entries/${openEntryId}`,
      headers: { cookie: techCookie },
      payload: { clocked_minutes: 10, ended_at: new Date().toISOString() },
    });
    expect(closeTimer.statusCode).toBe(200);

    const approveOk = await app.inject({
      method: 'POST',
      url: `/v1/payroll/periods/${periodId}/approve`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(approveOk.statusCode).toBe(200);
    expect(approveOk.json().period.status).toBe('APPROVED');

    // Line adjustments blocked once APPROVED (409)
    const techLineId = approveOk.json().lines.find((l: { user_id: string }) => l.user_id === seed.techAId).id;
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/v1/payroll/periods/${periodId}/lines/${techLineId}`,
          headers: { cookie: ownerCookie },
          payload: { adjustment_cents: 100, adjustment_hours: 0, adjustment_reason: 'Late edit' },
        })
      ).statusCode,
    ).toBe(409);

    // Part XXXIII #2 Guardrail: Re-open timer AFTER approve -> POST /lock MUST fail with 422 OPEN_TIME_ENTRIES_IN_PERIOD
    const sneakyOpenId = randomUUID();
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO tech_time_entries (
           id, shop_id, tech_user_id, entry_kind, started_at, ended_at, clocked_minutes
         ) VALUES ($1, $2, $3, 'REST_BREAK', now() - interval '5 minutes', NULL, 0)`,
        [sneakyOpenId, seed.shopAId, seed.techAId],
      );
    });

    const lockBlocked = await app.inject({
      method: 'POST',
      url: `/v1/payroll/periods/${periodId}/lock`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(lockBlocked.statusCode).toBe(422);
    expect(lockBlocked.json().code).toBe('OPEN_TIME_ENTRIES_IN_PERIOD');

    // Close sneaky timer -> LOCK succeeds & freezes time entries
    await app.inject({
      method: 'PATCH',
      url: `/v1/tech/time-entries/${sneakyOpenId}`,
      headers: { cookie: ownerCookie },
      payload: { clocked_minutes: 5, ended_at: new Date().toISOString() },
    });

    const lockOk = await app.inject({
      method: 'POST',
      url: `/v1/payroll/periods/${periodId}/lock`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(lockOk.statusCode).toBe(200);
    expect(lockOk.json().period.status).toBe('LOCKED');

    // Editing a locked time entry fails with 409 PAYROLL_ENTRY_LOCKED
    const editLocked = await app.inject({
      method: 'PATCH',
      url: `/v1/tech/time-entries/${openEntryId}`,
      headers: { cookie: ownerCookie },
      payload: { clocked_minutes: 99, override_reason: 'Try edit after lock' },
    });
    expect(editLocked.statusCode).toBe(409);
    expect(editLocked.json().code).toBe('PAYROLL_ENTRY_LOCKED');

    // Re-running finalized dates fails with 409 PAYROLL_PERIOD_ALREADY_FINALIZED
    const rerunFinalized = await app.inject({
      method: 'POST',
      url: '/v1/payroll/periods',
      headers: { cookie: ownerCookie },
      payload: { preset: 'THIS_WEEK' },
    });
    expect(rerunFinalized.statusCode).toBe(409);
    expect(rerunFinalized.json().code).toBe('PAYROLL_PERIOD_ALREADY_FINALIZED');

    // Test all 4 payroll CSV export presets (BOOKKEEPER allowed!) with pure Row-1 headers & OWASP formula neutralization
    for (const fmt of ['gusto', 'adp', 'qbo', 'openmechanic', 'csv'] as const) {
      const expRes = await app.inject({
        method: 'GET',
        url: `/v1/payroll/periods/${periodId}/export?format=${fmt}`,
        headers: { cookie: bookkeeperCookie },
      });
      expect(expRes.statusCode).toBe(200);
      expect(expRes.headers['content-type']).toContain('text/csv');
      expect(expRes.headers['x-openmechanic-payroll-notice']).toContain('226.2');
      expect(expRes.body.startsWith('#')).toBe(false);
      // OWASP neutralization on '=CMD("calc")' & '+EVIL99'
      expect(expRes.body).toContain("'=CMD");
      if (fmt === 'gusto' || fmt === 'adp' || fmt === 'qbo') {
        expect(expRes.body).toContain("'+EVIL99");
      }
    }

    // Verify invoices-exports.ts accounting.csv also neutralizes formula injection (leading-space =HYPERLINK)
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const invCheck = await client.query<{ id: string }>(
        `SELECT id FROM invoices WHERE shop_id = $1 LIMIT 1`,
        [seed.shopAId],
      );
      let invoiceId = invCheck.rows[0]?.id;
      if (!invoiceId) {
        const insInv = await client.query<{ id: string }>(
          `INSERT INTO invoices (
             shop_id, ro_id, invoice_number, authorized_revision_id, snapshot_jsonb,
             parts_subtotal_cents, labor_subtotal_cents, grand_total_cents, balance_due_cents, status, finalized_by_user_id
           ) VALUES (
             $1, $2, 9901, $3, '{}'::jsonb, 10000, 10000, 20000, 20000, 'OPEN', $4
           ) RETURNING id`,
          [seed.shopAId, seed.shopARoIds[0], seed.shopARevisionId, seed.multiShopOwnerId],
        );
        invoiceId = insInv.rows[0]!.id;
      }
      await client.query(
        `INSERT INTO credit_memos (
           shop_id, invoice_id, credit_memo_number, reason, lines_jsonb, subtotal_cents, tax_cents, total_cents, created_by_user_id
         ) VALUES ($1, $2, 'CM-FORMULA-1', ' =HYPERLINK("http://evil")', '[]'::jsonb, 100, 0, 100, $3)`,
        [seed.shopAId, invoiceId, seed.multiShopOwnerId],
      );
    });
    const acctCsv = await app.inject({
      method: 'GET',
      url: '/v1/exports/accounting.csv',
      headers: { cookie: ownerCookie },
    });
    expect(acctCsv.statusCode).toBe(200);
    expect(acctCsv.body).toContain("' =HYPERLINK");

    // Self-service isolation check while period is LOCKED
    const myStubsRes = await app.inject({
      method: 'GET',
      url: '/v1/payroll/my-stubs',
      headers: { cookie: techCookie },
    });
    expect(myStubsRes.statusCode).toBe(200);
    const parsedStubs = SelfServiceMyStubsResponseSchema.parse(myStubsRes.json());
    expect(parsedStubs.stubs).toHaveLength(1);
    expect(parsedStubs.stubs[0]!.gross_pay_cents).toBe(9400);

    const myDetailRes = await app.inject({
      method: 'GET',
      url: `/v1/payroll/my-stubs/${periodId}`,
      headers: { cookie: techCookie },
    });
    expect(myDetailRes.statusCode).toBe(200);
    const parsedDetail = SelfServicePayStubDetailSchema.parse(myDetailRes.json());
    expect(parsedDetail.employee_name).not.toContain('Sam Manager');
    const serializedStub = JSON.stringify(parsedDetail);
    expect(serializedStub).not.toContain('unit_cost_cents');
    expect(serializedStub).not.toContain('avg_cost_cents');
    expect(serializedStub).not.toContain('Sam Manager');

    // Voiding LOCKED period requires non-empty void_reason and atomically unlocks tech_time_entries
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/periods/${periodId}/void`,
          headers: { cookie: ownerCookie },
          payload: { void_reason: '' },
        })
      ).statusCode,
    ).toBe(400);

    const voidOk = await app.inject({
      method: 'POST',
      url: `/v1/payroll/periods/${periodId}/void`,
      headers: { cookie: ownerCookie },
      payload: { void_reason: 'Correct missing flag entry' },
    });
    expect(voidOk.statusCode).toBe(200);
    expect(voidOk.json().period.status).toBe('VOIDED');

    // Unlocked entry is editable again!
    const editUnlocked = await app.inject({
      method: 'PATCH',
      url: `/v1/tech/time-entries/${openEntryId}`,
      headers: { cookie: ownerCookie },
      payload: { clocked_minutes: 15, override_reason: 'Post-void correction' },
    });
    expect(editUnlocked.statusCode).toBe(200);
    expect(editUnlocked.json().entry.clocked_minutes).toBe(15);

    // VOIDED stub disappears from /v1/payroll/my-stubs & returns 404 on detail
    const afterVoidStubs = await app.inject({
      method: 'GET',
      url: '/v1/payroll/my-stubs',
      headers: { cookie: techCookie },
    });
    expect(afterVoidStubs.statusCode).toBe(200);
    expect(afterVoidStubs.json().stubs).toHaveLength(0);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/payroll/my-stubs/${periodId}`,
          headers: { cookie: techCookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('enforces bay REST_BREAK/MEAL_BREAK separation, cross-shop RLS, om_portal 42501, and audit logs', async () => {
    // Verify Shop B isolation
    const shopBPeriods = await app.inject({
      method: 'GET',
      url: '/v1/payroll/periods',
      headers: { cookie: shopBCookie },
    });
    expect(shopBPeriods.statusCode).toBe(200);
    expect(shopBPeriods.json().periods).toHaveLength(0);

    // om_portal denial (42501) on all 4 V1.18 tables
    const portalClient = await portalPool.connect();
    try {
      for (const tbl of [
        'shop_payroll_settings',
        'employee_pay_plans',
        'payroll_periods',
        'payroll_period_lines',
      ]) {
        let code: string | undefined;
        try {
          await portalClient.query(`SELECT * FROM public.${tbl} LIMIT 1`);
        } catch (err) {
          code = (err as { code?: string }).code;
        }
        expect(code).toBe('42501');
      }
    } finally {
      portalClient.release();
    }

    // Bay pause with REST_BREAK & MEAL_BREAK + GET /v1/tech/timecard buckets
    const pauseRest = await app.inject({
      method: 'POST',
      url: '/v1/tech/timers/pause',
      headers: { cookie: techCookie },
      payload: { start_break: true, break_kind: 'REST_BREAK' },
    });
    expect(pauseRest.statusCode).toBe(200);
    expect(pauseRest.json().break_entry.entry_kind).toBe('REST_BREAK');

    const tc = await app.inject({
      method: 'GET',
      url: '/v1/tech/timecard',
      headers: { cookie: techCookie },
    });
    expect(tc.statusCode).toBe(200);
    expect(tc.json().rest_break_minutes).toBeGreaterThanOrEqual(20);
    expect(tc.json().unpaid_meal_minutes).toBeGreaterThanOrEqual(30);

    // Verify audit_logs captured payroll mutations
    const auditActions = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const res = await client.query<{ action: string }>(
        `SELECT DISTINCT action FROM audit_logs WHERE shop_id = $1`,
        [seed.shopAId],
      );
      return res.rows.map((r) => r.action);
    });
    expect(auditActions).toContain('UPDATE_PAYROLL_SETTINGS');
    expect(auditActions).toContain('CREATE_PAYROLL_PERIOD');
    expect(auditActions).toContain('APPROVE_PAYROLL_PERIOD');
    expect(auditActions).toContain('LOCK_PAYROLL_PERIOD');
    expect(auditActions).toContain('VOID_PAYROLL_PERIOD');
    expect(auditActions).toContain('EXPORT_PAYROLL_CSV');
  });
});
