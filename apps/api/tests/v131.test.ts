import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  CommitTimecardScanResponseSchema,
  TimecardScanResponseSchema,
  WeeklyTimecardGridResponseSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  seedV123MultiShopDemo,
  seedV126BookkeeperDemo,
  seedV127TeamDemo,
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPasswordScrypt } from '../src/auth.js';
import { loadConfig, type ApiConfig } from '../src/config.js';
import { parseDotMatrixOcrLines } from '../src/lib/timecard-ocr.js';
import { buildTimecardCsvString, buildTimecardXlsxBuffer } from '../src/lib/timecard-xlsx.js';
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

// Valid minimal 1x1 transparent PNG
const MINIMAL_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const SAMPLE_5_DAY_PUNCHES = [
  { date: '2026-11-30', am_in: '08:02', lunch_out: '12:01', lunch_in: '12:31', pm_out: '17:00' },
  { date: '2026-12-01', am_in: '07:58', lunch_out: '12:00', lunch_in: '12:30', pm_out: '16:30' },
  { date: '2026-12-02', am_in: '08:00', lunch_out: '12:05', lunch_in: '12:35', pm_out: '17:05' },
  { date: '2026-12-03', am_in: '08:10', lunch_out: '12:00', lunch_in: '12:30', pm_out: '16:15' },
  { date: '2026-12-04', am_in: '08:00', lunch_out: '12:00', lunch_in: '12:30', pm_out: '15:00' },
];

// Historical week (Mon 2025-11-03 .. Fri 2025-11-07) guaranteed outside seeded current/last-week payroll periods
const COMMIT_5_DAY_PUNCHES = [
  { date: '2025-11-03', am_in: '08:02', lunch_out: '12:01', lunch_in: '12:31', pm_out: '17:00' },
  { date: '2025-11-04', am_in: '07:58', lunch_out: '12:00', lunch_in: '12:30', pm_out: '16:30' },
  { date: '2025-11-05', am_in: '08:00', lunch_out: '12:05', lunch_in: '12:35', pm_out: '17:05' },
  { date: '2025-11-06', am_in: '08:10', lunch_out: '12:00', lunch_in: '12:30', pm_out: '16:15' },
  { date: '2025-11-07', am_in: '08:00', lunch_out: '12:00', lunch_in: '12:30', pm_out: '15:00' },
];

function buildMultipartImageBody(opts: {
  filename: string;
  mime: string;
  fileBuf: Buffer;
  fields?: Record<string, string>;
}): { contentType: string; payload: Buffer } {
  const boundary = '----OpenMechanicTestBoundaryV131';
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(opts.fields ?? {})) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        'utf8',
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${opts.filename}"\r\nContent-Type: ${opts.mime}\r\n\r\n`,
      'utf8',
    ),
    opts.fileBuf,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  );
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(parts),
  };
}

describe('OpenMechanic V1.31 Paper Time Card Photo Scanner & Digital Excel Timecard Workbench', () => {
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
  let partsCookie = '';
  let techCookie = '';
  let shopBAdvisorCookie = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-v131-pg-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-v131-media-'));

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
    await seedV123MultiShopDemo(adminPool, seed);
    await seedV126BookkeeperDemo(adminPool, seed);
    await seedV127TeamDemo(adminPool, seed);

    const testHash = hashPasswordScrypt('ScannerTest123!');
    await adminPool.query(
      `UPDATE public.users
       SET password_hash = $1
       WHERE lower(btrim(email)) IN ('bookkeeper@shopa.local', 'manager@shopa.local')`,
      [testHash],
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

    ownerCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    managerCookie = await loginAs('manager@shopa.local', 'ScannerTest123!', seed.shopAId);
    bookkeeperCookie = await loginAs('bookkeeper@shopa.local', 'ScannerTest123!', seed.shopAId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    partsCookie = await loginAs('parts@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    shopBAdvisorCookie = await loginAs('advisor@shopb.local', 'demo1234', seed.shopBId);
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

  it('parses noisy dot-matrix OCR lines, normalizes ribbon confusions, and flags faint rows', () => {
    const parsed = parseDotMatrixOcrLines(
      [
        'NAME: Alex Rivera',
        'WEEK STARTING NOV 80',
        'MON NOV 80  O8:02 AH   12:01 PH   12:31 PV   0500 Px',
        'TUE DEC 0I  07:58 AM   12:00 PM   12:30 PM   4:30 PM',
        'WED 12/02   0800 AM    12:05 PM   12:35 PM   05:05 PM',
        'THU 12/03   08:10 AM   12:00 PM   04:15 PM', // faint ribbon dropped Lunch In -> 3 stamps
        'FRI 12/04   08:00 AM   12:00 PM   12:30 PM   03:00 PM',
      ],
      '2026-11-30',
    );

    expect(parsed.employee_name_detected).toBe('Alex Rivera');
    expect(parsed.extractedStampCount).toBe(19);
    expect(parsed.days[0]).toMatchObject({
      date: '2026-11-30',
      am_in: '08:02',
      lunch_out: '12:01',
      lunch_in: '12:31',
      pm_out: '17:00',
      confidence: 'medium',
      needs_review: false,
    });
    expect(parsed.days[1]).toMatchObject({
      date: '2026-12-01',
      am_in: '07:58',
      lunch_out: '12:00',
      lunch_in: '12:30',
      pm_out: '16:30',
      confidence: 'high',
      needs_review: false,
    });
    expect(parsed.days[2]).toMatchObject({
      date: '2026-12-02',
      am_in: '08:00',
      pm_out: '17:05',
      needs_review: false,
    });
    expect(parsed.days[3]).toMatchObject({
      date: '2026-12-03',
      am_in: '08:10',
      lunch_out: '12:00',
      lunch_in: null,
      pm_out: '16:15',
      confidence: 'low',
      needs_review: true,
    });
    expect(parsed.days[3]!.review_reason).toContain('Odd number of punches');
    expect(parsed.days[4]).toMatchObject({
      date: '2026-12-04',
      am_in: '08:00',
      pm_out: '15:00',
    });
  });

  it('builds valid OOXML .xlsx with formulas + cached values and formula-safe RFC-4180 .csv', () => {
    const xlsxBuf = buildTimecardXlsxBuffer({
      employeeName: '=CMD|\' /C calc\'!A0 & <Alex>',
      weekStartDate: '2026-11-30',
      roundingMode: 'none',
      overtimeRule: 'ca_daily_8h',
      days: SAMPLE_5_DAY_PUNCHES,
    });

    // ZIP local file header magic bytes PK\x03\x04
    expect(xlsxBuf.subarray(0, 4).toString('hex')).toBe('504b0304');
    const rawZipAscii = xlsxBuf.toString('utf8');
    for (const partName of [
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]) {
      expect(rawZipAscii).toContain(partName);
    }
    expect(rawZipAscii).toContain('<patternFill patternType="gray125"/>');
    expect(rawZipAscii).toContain('<f>SUM(H5:H9)</f><v>39.17</v>');
    expect(rawZipAscii).toContain('t="inlineStr"');
    expect(rawZipAscii).toContain('&lt;Alex&gt;');

    const csvText = buildTimecardCsvString({
      employeeName: '=SUM(1,2)',
      weekStartDate: '2026-11-30',
      roundingMode: 'none',
      overtimeRule: 'ca_daily_8h',
      days: SAMPLE_5_DAY_PUNCHES,
    });
    expect(csvText.includes('\r\n')).toBe(true);
    expect(csvText).toContain("'=SUM(1,2)");
    expect(csvText).toContain('39h 10m');
    expect(csvText).toContain('39.17');
  });

  it('validates image magic bytes (400 INVALID_IMAGE), mocks Tier 1 Gemini Vision, and falls back gracefully to Tier 3 manual', async () => {
    // Reject non-image text/PDF bytes
    const badMultipart = buildMultipartImageBody({
      filename: 'fake.png',
      mime: 'image/png',
      fileBuf: Buffer.from('not-a-real-image-just-plain-text'),
    });
    const badRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/scan',
      headers: { cookie: bookkeeperCookie, 'content-type': badMultipart.contentType },
      payload: badMultipart.payload,
    });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.json().code).toBe('INVALID_IMAGE');

    // Tier 3 manual fallback on blank 1x1 PNG when GEMINI_API_KEY is absent
    const blankMultipart = buildMultipartImageBody({
      filename: 'blank.png',
      mime: 'image/png',
      fileBuf: MINIMAL_PNG_BUFFER,
      fields: { week_start_date: '2026-11-30', rounding_mode: '5m', overtime_rule: 'ca_daily_8h' },
    });
    const manualRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/scan',
      headers: { cookie: bookkeeperCookie, 'content-type': blankMultipart.contentType },
      payload: blankMultipart.payload,
    });
    expect(manualRes.statusCode).toBe(200);
    const manualDto = TimecardScanResponseSchema.parse(manualRes.json());
    expect(manualDto.ocr_provider).toBe('manual');
    expect(manualDto.week_start_date).toBe('2026-11-30');
    expect(manualDto.rounding_mode).toBe('5m');
    expect(manualDto.days).toHaveLength(5);

    // Tier 1 Gemini Vision mocked cleanly on isolated app instance with GEMINI_API_KEY
    const gemConfig = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: config.databaseUrl,
      PORTAL_DATABASE_URL: config.portalDatabaseUrl,
      MEDIA_STORAGE_DIR: mediaDir,
      APP_ORIGIN: config.appOrigin,
      GEMINI_API_KEY: 'test-gemini-placeholder-key',
    });
    let capturedApiKeyHeader: string | null = null;
    const gemBuilt = await buildApp({
      config: gemConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      geminiFetchFn: async (_url, init) => {
        const headers = new Headers(init?.headers);
        capturedApiKeyHeader = headers.get('x-goog-api-key');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        employee_name: 'Casey Chen',
                        days: SAMPLE_5_DAY_PUNCHES.map((d, idx) => ({
                          day_index: idx,
                          am_in: d.am_in,
                          lunch_out: d.lunch_out,
                          lunch_in: d.lunch_in,
                          pm_out: d.pm_out,
                          confidence: 'high',
                          needs_review: false,
                        })),
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    await gemBuilt.app.ready();
    try {
      const gemMultipart = buildMultipartImageBody({
        filename: 'card.png',
        mime: 'image/png',
        fileBuf: MINIMAL_PNG_BUFFER,
        fields: { week_start_date: '2026-11-30' },
      });
      const gemRes = await gemBuilt.app.inject({
        method: 'POST',
        url: '/v1/payroll/timecard-scanner/scan',
        headers: { cookie: ownerCookie, 'content-type': gemMultipart.contentType },
        payload: gemMultipart.payload,
      });
      expect(gemRes.statusCode).toBe(200);
      expect(capturedApiKeyHeader).toBe('test-gemini-placeholder-key');
      const gemDto = TimecardScanResponseSchema.parse(gemRes.json());
      expect(gemDto.ocr_provider).toBe('gemini_vision');
      expect(gemDto.employee_name_detected).toBe('Casey Chen');
      expect(gemDto.matched_user_id).toBe(seed.techAId);
      expect(gemDto.days[0]?.am_in).toBe('08:02');
    } finally {
      await gemBuilt.app.close();
    }
  });

  it('commits 2 SHIFT_CLOCK segments + MEAL_BREAK with zero lunch double-counting across grid & payroll periods, enforces 409 lock, and preserves JOB_WORK', async () => {
    // Add an existing JOB_WORK row on Monday 2025-11-03 to verify replace_existing NEVER deletes JOB_WORK
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO public.tech_time_entries (
           shop_id, tech_user_id, entry_kind, started_at, ended_at,
           clocked_minutes, flagged_hours, override_reason, adjusted_by_user_id
         ) VALUES (
           $1, $2, 'JOB_WORK',
           (('2025-11-03'::date + '09:00'::time)::timestamp AT TIME ZONE 'America/Los_Angeles'),
           (('2025-11-03'::date + '10:00'::time)::timestamp AT TIME ZONE 'America/Los_Angeles'),
           60, 1.00, 'Job work preservation check', $3
         )`,
        [seed.shopAId, seed.techAId, seed.multiShopOwnerId],
      );
    });

    // Export endpoints (.xlsx & .csv)
    const xlsxExportRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/export',
      headers: { cookie: bookkeeperCookie },
      payload: {
        format: 'xlsx',
        employee_name: 'Casey Chen',
        week_start_date: '2025-11-03',
        days: COMMIT_5_DAY_PUNCHES,
      },
    });
    expect(xlsxExportRes.statusCode).toBe(200);
    expect(xlsxExportRes.rawPayload.subarray(0, 4).toString('hex')).toBe('504b0304');

    const csvExportRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/export',
      headers: { cookie: bookkeeperCookie },
      payload: {
        format: 'csv',
        employee_name: 'Casey Chen',
        week_start_date: '2025-11-03',
        days: COMMIT_5_DAY_PUNCHES,
      },
    });
    expect(csvExportRes.statusCode).toBe(200);
    expect(csvExportRes.body).toContain('39h 10m');

    // BOOKKEEPER commits 5-day 39h 10m (2350 net min, 150 meal min) card -> 15 rows (10 SHIFT_CLOCK + 5 MEAL_BREAK)
    const commitRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/commit',
      headers: { cookie: bookkeeperCookie },
      payload: {
        user_id: seed.techAId,
        week_start_date: '2025-11-03',
        rounding_mode: 'none',
        overtime_rule: 'ca_daily_8h',
        override_reason: 'Weekly paper card import',
        replace_existing: false,
        days: COMMIT_5_DAY_PUNCHES,
      },
    });
    expect(commitRes.statusCode).toBe(201);
    const committed = CommitTimecardScanResponseSchema.parse(commitRes.json());
    expect(committed.committed_days).toBe(5);
    expect(committed.inserted_entries_count).toBe(15);
    expect(committed.total_net_minutes).toBe(2350);
    expect(committed.total_lunch_minutes).toBe(150);

    // Retry without replace_existing -> 409 TIMECARD_DAY_ALREADY_EXISTS
    const dupRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/commit',
      headers: { cookie: bookkeeperCookie },
      payload: {
        user_id: seed.techAId,
        week_start_date: '2025-11-03',
        replace_existing: false,
        days: COMMIT_5_DAY_PUNCHES,
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().code).toBe('TIMECARD_DAY_ALREADY_EXISTS');

    // Timecard Grid reports exact 2350 + 60 JOB_WORK = 2410 clocked min & 150 break min (zero lunch double-counting)
    const gridRes = await app.inject({
      method: 'GET',
      url: '/v1/payroll/timecard-grid?week=2025-11-03',
      headers: { cookie: bookkeeperCookie },
    });
    expect(gridRes.statusCode).toBe(200);
    const grid = WeeklyTimecardGridResponseSchema.parse(gridRes.json());
    const techRow = grid.employees.find((e) => e.user_id === seed.techAId)!;
    expect(techRow.total_clocked_minutes).toBe(2350 + 60);
    expect(techRow.total_break_minutes).toBe(150);

    // Clear our temporary JOB_WORK row so payroll period tests exact 2350 scanned net minutes
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `DELETE FROM public.tech_time_entries
         WHERE shop_id = $1 AND tech_user_id = $2 AND entry_kind = 'JOB_WORK' AND override_reason = 'Job work preservation check'`,
        [seed.shopAId, seed.techAId],
      );
    });

    // Payroll period calculation matches 2350 productive minutes & 150 unpaid meal minutes exactly
    const periodRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/periods',
      headers: { cookie: ownerCookie },
      payload: { period_start: '2025-11-03', period_end: '2025-11-09' },
    });
    expect(periodRes.statusCode).toBe(201);
    const periodId = periodRes.json().period.id as string;
    const techLine = periodRes
      .json()
      .lines.find((l: { user_id: string }) => l.user_id === seed.techAId);
    expect(techLine.productive_minutes).toBe(2350);
    expect(techLine.unpaid_meal_minutes).toBe(150);
    expect(periodRes.json().period.total_clocked_minutes).toBe(2350);

    // Approve + Lock period -> commit returns 409 PAYROLL_ENTRY_LOCKED
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/periods/${periodId}/approve`,
          headers: { cookie: ownerCookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/periods/${periodId}/lock`,
          headers: { cookie: ownerCookie },
        })
      ).statusCode,
    ).toBe(200);

    const lockedCommit = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/commit',
      headers: { cookie: bookkeeperCookie },
      payload: {
        user_id: seed.techAId,
        week_start_date: '2025-11-03',
        replace_existing: true,
        days: COMMIT_5_DAY_PUNCHES,
      },
    });
    expect(lockedCommit.statusCode).toBe(409);
    expect(lockedCommit.json().code).toBe('PAYROLL_ENTRY_LOCKED');

    // Void period unlocks and allows replace_existing: true commit with 15m rounding -> 2340 net min
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/periods/${periodId}/void`,
          headers: { cookie: ownerCookie },
          payload: { void_reason: 'Re-scanning rounded punches' },
        })
      ).statusCode,
    ).toBe(200);

    const replaceRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/commit',
      headers: { cookie: managerCookie },
      payload: {
        user_id: seed.techAId,
        week_start_date: '2025-11-03',
        rounding_mode: '15m',
        replace_existing: true,
        days: COMMIT_5_DAY_PUNCHES,
      },
    });
    expect(replaceRes.statusCode).toBe(201);
    const replaced = CommitTimecardScanResponseSchema.parse(replaceRes.json());
    expect(replaced.replaced_entries_count).toBe(15);
    expect(replaced.inserted_entries_count).toBe(15);
    expect(replaced.total_net_minutes).toBe(2340);
  });

  it('enforces RBAC (OWNER/MANAGER/BOOKKEEPER allowed; TECH/ADVISOR/PARTS 403; BOOKKEEPER still 403 on period ops) and cross-tenant isolation', async () => {
    for (const deniedCookie of [techCookie, advisorCookie, partsCookie]) {
      const mp = buildMultipartImageBody({
        filename: 'card.png',
        mime: 'image/png',
        fileBuf: MINIMAL_PNG_BUFFER,
      });
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/payroll/timecard-scanner/scan',
            headers: { cookie: deniedCookie, 'content-type': mp.contentType },
            payload: mp.payload,
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/payroll/timecard-scanner/export',
            headers: { cookie: deniedCookie },
            payload: {
              format: 'csv',
              week_start_date: '2026-12-07',
              days: [SAMPLE_5_DAY_PUNCHES[0]!],
            },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/payroll/timecard-scanner/commit',
            headers: { cookie: deniedCookie },
            payload: {
              user_id: seed.techAId,
              week_start_date: '2026-12-07',
              days: [{ ...SAMPLE_5_DAY_PUNCHES[0]!, date: '2026-12-07' }],
            },
          })
        ).statusCode,
      ).toBe(403);
    }

    // BOOKKEEPER remains 403 on payroll period mutations and payroll settings writes
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/payroll/periods',
          headers: { cookie: bookkeeperCookie },
          payload: { period_start_date: '2026-12-07', period_end_date: '2026-12-13' },
        })
      ).statusCode,
    ).toBe(403);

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

    // Cross-tenant isolation: Shop B user with closeout/payroll perms cannot commit to Shop A employee
    await withTenantTx(adminPool, seed.shopBId, seed.advisorBId, async (client) => {
      await client.query(
        `UPDATE user_shop_roles usr
         SET permission_overrides_jsonb = '{"accounting.closeout_tax": true}'::jsonb
         FROM users u
         WHERE u.id = usr.user_id AND lower(btrim(u.email)) = 'advisor@shopb.local'`,
      );
    });
    const crossTenantRes = await app.inject({
      method: 'POST',
      url: '/v1/payroll/timecard-scanner/commit',
      headers: { cookie: shopBAdvisorCookie },
      payload: {
        user_id: seed.techAId,
        week_start_date: '2026-12-07',
        days: [{ ...SAMPLE_5_DAY_PUNCHES[0]!, date: '2026-12-07' }],
      },
    });
    expect(crossTenantRes.statusCode).toBe(404);
    expect(crossTenantRes.json().code).toBe('EMPLOYEE_NOT_FOUND');
  });
});
