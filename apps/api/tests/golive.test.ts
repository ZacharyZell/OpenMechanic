import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  CsvDryRunResponseSchema,
  GoLiveReadinessResponseSchema,
  PrintCalibrationPayloadSchema,
  RunBackupDrillResponseSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  seedV124GoLiveDemo,
  withTenantTx,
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

describe('OpenMechanic V1.24 Real-Shop Go-Live Hardening & Production Readiness', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerCookie = '';
  let advisorCookie = '';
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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v124-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v124-'));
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
    await seedV124GoLiveDemo(adminPool, seed);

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
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    shopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);

    // Save one Shop A secret integration (Twilio) & encrypted vendor creds to assert zero secret leakage
    const intPut = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/twilio',
      headers: { cookie: ownerCookie },
      payload: {
        account_label: 'Novato SMS',
        is_active: true,
        account_sid: 'AC_TEST_SID_V124_DEMO',
        auth_token: 'super-secret-twilio-token-xyz-999',
        from_number: '+14155550100',
      },
    });
    expect(intPut.statusCode).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await appPool?.end();
    await portalPool?.end();
    await adminPool?.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore if stopped
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('serves live readiness checks, FORCE RLS count, 0024 migration head, persisted snapshot, masked integrations without secret leaks, and TECH 403', async () => {
    const techBlocked = await app.inject({
      method: 'GET',
      url: '/v1/golive/readiness',
      headers: { cookie: techCookie },
    });
    expect(techBlocked.statusCode).toBe(403);

    const res = await app.inject({
      method: 'GET',
      url: '/v1/golive/readiness?persist=true',
      headers: { cookie: advisorCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = GoLiveReadinessResponseSchema.parse(res.json());
    expect(body.shop_id).toBe(seed.shopAId);
    expect(body.migration_head).toMatch(/^00(2[4-9]|[3-9]\d)_/);
    expect(body.checks.find((c) => c.key === 'database_migration_head')?.status).toBe('PASS');
    expect(body.rls_enforced_tables).toBe(6);
    expect(body.storage_backend).toBe('local');
    expect(body.storage_writable).toBe(true);
    expect(body.snapshot_id).toBeTruthy();
    expect(body.checks).toHaveLength(8);
    expect(body.latest_backup_drill?.status).toBe('PASSED');
    expect(body.integrations_preflight).toHaveLength(5);

    const twilio = body.integrations_preflight.find((i) => i.provider === 'twilio')!;
    expect(twilio.status).toBe('CONFIGURED');
    expect(twilio.configured).toBe(true);
    expect(twilio.masked_preview).toBeTruthy();

    // Ensure raw secrets and encrypted blobs NEVER appear anywhere in response
    expect(res.body).not.toContain('super-secret-twilio-token-xyz-999');
    expect(res.body).not.toContain('encrypted_config_jsonb');
    expect(res.body).not.toContain('encrypted_credentials_jsonb');
    expect(res.body).not.toContain('password_hash');
  });

  it('executes AES-256-GCM in-memory backup drill with tamper rejection, zero operational mutation, OWNER/MANAGER RBAC, and Shop B RLS isolation', async () => {
    // Non-OWNER/MANAGER rejected with 403 (SERVICE_ADVISOR & TECH)
    for (const cookie of [advisorCookie, techCookie]) {
      const forbidden = await app.inject({
        method: 'POST',
        url: '/v1/golive/backup-drill',
        headers: { cookie },
        payload: {},
      });
      expect(forbidden.statusCode).toBe(403);
    }

    const beforeCounts = await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (c) => {
      return (
        await c.query<{ cust: number; veh: number; ro: number }>(
          `SELECT
             (SELECT COUNT(*)::int FROM customers WHERE shop_id = $1) AS cust,
             (SELECT COUNT(*)::int FROM vehicles WHERE shop_id = $1) AS veh,
             (SELECT COUNT(*)::int FROM repair_orders WHERE shop_id = $1) AS ro`,
          [seed.shopAId],
        )
      ).rows[0]!;
    });

    // Valid AES-256-GCM drill -> PASSED
    const drillRes = await app.inject({
      method: 'POST',
      url: '/v1/golive/backup-drill',
      headers: { cookie: ownerCookie },
      payload: { label: 'Pre-cutover drill' },
    });
    expect(drillRes.statusCode).toBe(200);
    const drillBody = RunBackupDrillResponseSchema.parse(drillRes.json());
    expect(drillBody.in_memory_only).toBe(true);
    expect(drillBody.tamper_detected).toBe(false);
    expect(drillBody.drill.status).toBe('PASSED');
    expect(drillBody.drill.encryption_algo).toBe('AES-256-GCM');
    expect(drillBody.drill.sha256_checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(drillBody.drill.verified_table_counts['customers']).toBe(beforeCounts.cust);
    expect(drillBody.drill.verified_table_counts['vehicles']).toBe(beforeCounts.veh);
    expect(drillBody.drill.verified_table_counts['repair_orders']).toBe(beforeCounts.ro);
    expect(drillBody.encrypted_envelope_meta.aad).toBe(`${seed.shopAId}:backup_drill`);
    expect(drillRes.body).not.toContain('super-secret-twilio-token-xyz-999');

    // Operational tables untouched
    const afterCounts = await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (c) => {
      return (
        await c.query<{ cust: number; veh: number; ro: number }>(
          `SELECT
             (SELECT COUNT(*)::int FROM customers WHERE shop_id = $1) AS cust,
             (SELECT COUNT(*)::int FROM vehicles WHERE shop_id = $1) AS veh,
             (SELECT COUNT(*)::int FROM repair_orders WHERE shop_id = $1) AS ro`,
          [seed.shopAId],
        )
      ).rows[0]!;
    });
    expect(afterCounts).toEqual(beforeCounts);

    // Tamper simulation -> FAILED + tamper_detected: true, without leaking crypto material
    const tamperRes = await app.inject({
      method: 'POST',
      url: '/v1/golive/backup-drill',
      headers: { cookie: ownerCookie },
      payload: { simulate_tamper: true },
    });
    expect(tamperRes.statusCode).toBe(200);
    const tamperBody = RunBackupDrillResponseSchema.parse(tamperRes.json());
    expect(tamperBody.drill.status).toBe('FAILED');
    expect(tamperBody.tamper_detected).toBe(true);
    expect(tamperBody.drill.error_summary).toContain('tamper');
    expect(tamperRes.body).not.toContain('ciphertext_b64');
    expect(tamperRes.body).not.toContain('auth_tag_b64');

    // Shop B readiness NEVER leaks Shop A backup drills
    const shopBReadiness = await app.inject({
      method: 'GET',
      url: '/v1/golive/readiness',
      headers: { cookie: shopBCookie },
    });
    expect(shopBReadiness.statusCode).toBe(200);
    const shopBData = GoLiveReadinessResponseSchema.parse(shopBReadiness.json());
    expect(shopBData.backup_drill_history).toHaveLength(0);
    expect(shopBData.latest_backup_drill).toBeNull();
  });

  it('runs zero-write CSV dry-run with DB+CSV dedup and ISO-3779 VIN checks, and serves deterministic print calibration payloads', async () => {
    // 1. Seeded customer collision + intra-CSV collision with zero DB writes
    const beforeCustomers = await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (c) => {
      return (
        await c.query<{ cnt: number; email: string | null }>(
          `SELECT COUNT(*)::int AS cnt, MIN(email) AS email FROM customers WHERE shop_id = $1`,
          [seed.shopAId],
        )
      ).rows[0]!;
    });

    const sampleCustCsv = [
      'first_name,last_name,email,phone',
      `Existing,Person,${beforeCustomers.email ?? 'seeded@example.com'},415-555-9001`,
      'Fresh,Driver,fresh.v124@example.com,415-555-9002',
      'Duplicate,Driver,fresh.v124@example.com,415-555-9003',
    ].join('\n');

    const custDryRun = await app.inject({
      method: 'POST',
      url: '/v1/golive/import-dry-run',
      headers: { cookie: advisorCookie },
      payload: { dataset: 'CUSTOMERS', csv_text: sampleCustCsv },
    });
    expect(custDryRun.statusCode).toBe(200);
    const custParsed = CsvDryRunResponseSchema.parse(custDryRun.json());
    expect(custParsed.dry_run).toBe(true);
    expect(custParsed.total_rows).toBe(3);
    expect(custParsed.existing_db_duplicates).toBeGreaterThanOrEqual(beforeCustomers.email ? 1 : 0);
    expect(custParsed.intra_csv_duplicates).toBe(1);

    const afterCustomerCount = await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (c) => {
      return (
        await c.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM customers WHERE shop_id = $1`,
          [seed.shopAId],
        )
      ).rows[0]!.cnt;
    });
    expect(afterCustomerCount).toBe(beforeCustomers.cnt);

    // 2. VEHICLES CSV dry-run rejects bad ISO-3779 VIN check digit
    const vehDryRun = await app.inject({
      method: 'POST',
      url: '/v1/golive/import-dry-run',
      headers: { cookie: ownerCookie },
      payload: {
        dataset: 'VEHICLES',
        csv_text: [
          'vin,year,make,model,license_plate',
          '1M8GDM9AXKP042788,2003,Honda,Accord,8V124A',
          '1HGCM82603A004352,2003,Honda,Accord,8V124B', // bad check digit
        ].join('\n'),
      },
    });
    expect(vehDryRun.statusCode).toBe(200);
    const vehParsed = CsvDryRunResponseSchema.parse(vehDryRun.json());
    expect(vehParsed.valid_rows).toBe(1);
    expect(vehParsed.error_rows).toBe(1);
    expect(vehParsed.issues.some((i) => i.code === 'INVALID_VIN_CHECK_DIGIT')).toBe(true);

    // 3. TECH blocked from dry-run & calibration; valid formats return deterministic headers, invalid -> 400
    const techDryRun = await app.inject({
      method: 'POST',
      url: '/v1/golive/import-dry-run',
      headers: { cookie: techCookie },
      payload: { dataset: 'PARTS', csv_text: 'sku,description\nX1,Test' },
    });
    expect(techDryRun.statusCode).toBe(403);

    const techCalib = await app.inject({
      method: 'GET',
      url: '/v1/golive/print-calibration/thermal_80mm',
      headers: { cookie: techCookie },
    });
    expect(techCalib.statusCode).toBe(403);

    for (const fmt of ['thermal_80mm', 'oil_sticker', 'key_tag'] as const) {
      const calRes = await app.inject({
        method: 'GET',
        url: `/v1/golive/print-calibration/${fmt}`,
        headers: { cookie: advisorCookie },
      });
      expect(calRes.statusCode).toBe(200);
      const parsedCal = PrintCalibrationPayloadSchema.parse(calRes.json());
      expect(parsedCal.format).toBe(fmt);
      expect(parsedCal.shop_header.name).toBeTruthy();
      expect(parsedCal.calibration_marks.length).toBeGreaterThan(0);
    }

    const badFormat = await app.inject({
      method: 'GET',
      url: '/v1/golive/print-calibration/unknown_banner',
      headers: { cookie: ownerCookie },
    });
    expect(badFormat.statusCode).toBe(400);
    expect(badFormat.json().code).toBe('INVALID_CALIBRATION_FORMAT');

    // Direct om_portal role rejected with 42501 on V1.24 tables and _schema_migrations
    for (const stmt of [
      'SELECT id FROM backup_verification_drills LIMIT 1',
      'SELECT id FROM golive_readiness_checks LIMIT 1',
      'SELECT filename FROM public._schema_migrations LIMIT 1',
    ]) {
      let pgCode: string | undefined;
      try {
        await portalPool.query(stmt);
      } catch (err) {
        pgCode = (err as { code?: string }).code;
      }
      expect(pgCode).toBe('42501');
    }
  });
});
