import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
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

describe('OpenMechanic V1.5 Migration Presets, DVI Measurements/DTCs, Portal Health Card, Network QR & RLS', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let shopACookie = '';
  let shopBCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v15-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v15-'));
    const port = await getEphemeralPort();
    const initdbBin = resolvePgBin('initdb');
    const pgCtlBin = resolvePgBin('pg_ctl');
    const logFile = join(dataDir, 'postgres.log');

    execFileSync(
      initdbBin,
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'],
      { stdio: 'pipe' },
    );
    execFileSync(
      pgCtlBin,
      [
        '-D',
        dataDir,
        '-l',
        logFile,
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
    await seedGenuineMotorsDemoExtras(adminPool, seed);

    appPool = createDbPool(appUrl, { max: 4 });
    portalPool = createDbPool(portalUrl, { max: 2 });

    const config = loadConfig({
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

    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopa.local', password: 'demo1234' },
    });
    expect(loginA.statusCode).toBe(200);
    shopACookie = extractSetCookie(loginA.headers);

    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopb.local', password: 'demo1234' },
    });
    expect(loginB.statusCode).toBe(200);
    shopBCookie = extractSetCookie(loginB.headers);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled([appPool?.end(), portalPool?.end(), adminPool?.end()]);
    if (dataDir) {
      try {
        execFileSync(
          resolvePgBin('pg_ctl'),
          ['-D', dataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'],
          { stdio: 'pipe' },
        );
      } catch {
        // ignore
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('lists competitor presets, auto-detects SHOP_WARE/AUTOLEAP/TEKMETRIC CSV headers, flags duplicate VIN/phone merges, and commits cleanly', async () => {
    const presetsRes = await app.inject({
      method: 'GET',
      url: '/v1/import/presets',
      headers: { cookie: shopACookie },
    });
    expect(presetsRes.statusCode).toBe(200);
    const presets = presetsRes.json().presets;
    const presetIds = presets.map((p: { source_system: string }) => p.source_system);
    expect(presetIds).toEqual(
      expect.arrayContaining(['TEKMETRIC', 'SHOPMONKEY', 'SHOP_WARE', 'AUTOLEAP', 'MITCHELL1', 'RO_WRITER', 'CSV_JSON']),
    );

    // Grab an existing Shop A customer/vehicle to test duplicate VIN/phone merge counts
    const roRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}`,
      headers: { cookie: shopACookie },
    });
    const existingVin = roRes.json().vehicle.vin as string;
    const existingPhone = roRes.json().customer.phone_e164 as string;

    const shopWareCsv = [
      'Work Order #,Customer Name,Mobile,Email,VIN,Year,Make,Model,Unit No,Closed At',
      `SW-9001,Existing Customer,${existingPhone},existing@example.com,${existingVin},2019,Honda,Accord,U-1,2026-10-01`,
      'SW-9002,Brand New ShopWare,(415) 555-0888,newsw@example.com,1FA6P8CF8H5212345,2017,Ford,Mustang,U-2,2026-10-02',
    ].join('\n');

    const dryRunRes = await app.inject({
      method: 'POST',
      url: '/v1/import/dry-run',
      headers: { cookie: shopACookie },
      payload: { source_system: 'AUTO', csv_text: shopWareCsv },
    });
    expect(dryRunRes.statusCode).toBe(200);
    const dry = dryRunRes.json();
    expect(dry.detected_source_system).toBe('SHOP_WARE');
    expect(dry.source_system).toBe('SHOP_WARE');
    expect(dry.duplicate_vin_count).toBeGreaterThanOrEqual(1);
    expect(dry.duplicate_phone_count).toBeGreaterThanOrEqual(1);
    expect(dry.preview_rows[0].dedup_action).toBe('MERGE');
    expect(dry.preview_rows[1].dedup_action).toBe('CREATE');

    const commitRes = await app.inject({
      method: 'POST',
      url: '/v1/import/commit',
      headers: { cookie: shopACookie },
      payload: { dry_run_id: dry.dry_run_id },
    });
    expect(commitRes.statusCode).toBe(201);
    expect(commitRes.json().committed).toBe(true);
    expect(commitRes.json().ros_archived).toBe(2);

    // Also test AutoLeap preset auto-detect + commit
    const autoLeapCsv = [
      'Invoice #,Customer Name,Mobile Number,Customer Email,Vehicle VIN,Year,Make,Model,Plate,Invoice Date',
      'AL-3001,AutoLeap Driver,(415) 555-0777,al@example.com,5YJ3E1EA5LF654321,2020,Tesla,Model 3,8EV991,2026-10-10',
    ].join('\n');
    const alDry = await app.inject({
      method: 'POST',
      url: '/v1/import/dry-run',
      headers: { cookie: shopACookie },
      payload: { source_system: 'AUTO', csv_text: autoLeapCsv },
    });
    expect(alDry.statusCode).toBe(200);
    expect(alDry.json().detected_source_system).toBe('AUTOLEAP');
  });

  it('updates Tire/Brake/Battery DVI measurements, parses OBD-II DTCs, creates Diagnostic Labor job, and exposes clean Portal Health Card without cost leakage', async () => {
    // Seeded RO #1001 (seed.fiftyLineRoId) has V1.5 Tire/Brake/Battery measurements & P0420/P0171 DTCs
    const inspRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.fiftyLineRoId}/inspection`,
      headers: { cookie: shopACookie },
    });
    expect(inspRes.statusCode).toBe(200);
    const inspection = inspRes.json().inspection;
    expect(inspection.measurements?.tires?.fl?.tread_32nds).toBe(7);
    expect(inspection.dtcs.length).toBeGreaterThanOrEqual(2);

    // Patch measurements (update rr tire + battery) while preserving fl/brakes
    const measPatchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/inspections/${inspection.id}/measurements`,
      headers: { cookie: shopACookie },
      payload: {
        tires: { rr: { tread_32nds: 2, pressure_psi: 31, dot_code: '4421' } },
        battery: { measured_cca: 480, rated_cca: 650, voltage: 12.1, health_status: 'MARGINAL' },
      },
    });
    expect(measPatchRes.statusCode).toBe(200);
    expect(measPatchRes.json().measurements.tires.rr.tread_32nds).toBe(2);
    expect(measPatchRes.json().measurements.tires.fl.tread_32nds).toBeDefined();
    expect(measPatchRes.json().measurements.battery.health_status).toBe('MARGINAL');

    // Parse scan report text extracting P0300 & U0100
    const scanRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${inspection.id}/dtcs`,
      headers: { cookie: shopACookie },
      payload: {
        scan_text: 'Autel MaxiSYS Scan: Active P0300 misfire and U0100 lost comm with ECM',
        scan_tool_source: 'Autel MaxiSYS',
      },
    });
    expect(scanRes.statusCode).toBe(201);
    expect(scanRes.json().added_count).toBe(2);
    const addedCodes = scanRes.json().dtcs.map((d: { code: string }) => d.code);
    expect(addedCodes).toContain('P0300');
    expect(addedCodes).toContain('U0100');

    const u0100 = scanRes.json().dtcs.find((d: { code: string }) => d.code === 'U0100');
    expect(u0100.system).toBe('NETWORK');
    expect(u0100.severity).toBe('CRITICAL');

    // Delete U0100 cleanly
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/v1/inspections/${inspection.id}/dtcs/${u0100.id}`,
      headers: { cookie: shopACookie },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().ok).toBe(true);

    // Create Diagnostic Labor job from P0300
    const p0300 = scanRes.json().dtcs.find((d: { code: string }) => d.code === 'P0300');
    const createJobRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${inspection.id}/dtcs/${p0300.id}/create-job`,
      headers: { cookie: shopACookie },
      payload: { billed_hours: 1.5 },
    });
    expect(createJobRes.statusCode).toBe(201);
    expect(createJobRes.json().job.title).toContain('P0300');
    expect(createJobRes.json().dtc.linked_job_id).toBe(createJobRes.json().job.id);
    expect(createJobRes.json().ro_totals.grand_total_cents).toBeGreaterThan(0);

    // Idempotent second call returns already_linked without duplicating job
    const repeatJobRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${inspection.id}/dtcs/${p0300.id}/create-job`,
      headers: { cookie: shopACookie },
      payload: {},
    });
    expect(repeatJobRes.statusCode).toBe(200);
    expect(repeatJobRes.json().already_linked).toBe(true);
    expect(repeatJobRes.json().job.id).toBe(createJobRes.json().job.id);

    // Issue portal link for RO #1001 and inspect PortalApprovalDTO measurements + DTCs
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${seed.fiftyLineRoId}/revisions`,
      headers: { cookie: shopACookie },
      payload: { summary: 'V1.5 DVI Measurements + DTC Estimate' },
    });
    expect(revRes.statusCode).toBe(201);
    const portalToken = revRes.json().portalToken as string;

    const portalRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/${encodeURIComponent(portalToken)}`,
    });
    expect(portalRes.statusCode).toBe(200);
    const portalDto = portalRes.json();
    expect(portalDto.measurements?.tires?.rr?.tread_32nds).toBe(2);
    expect(portalDto.measurements?.battery?.health_status).toBe('MARGINAL');
    expect(portalDto.dtcs.some((d: { code: string }) => d.code === 'P0300')).toBe(true);
    // Strict redaction check
    const rawPortal = JSON.stringify(portalDto);
    expect(rawPortal).not.toContain('unit_cost_cents');
    expect(rawPortal).not.toContain('core_cost_cents');
    expect(rawPortal).not.toContain('tech_note');
  });

  it('returns LAN & QR network info and enforces cross-tenant RLS + om_portal isolation on V1.5 tables', async () => {
    const netRes = await app.inject({
      method: 'GET',
      url: '/v1/shop/network-info',
      headers: { cookie: shopACookie },
    });
    expect(netRes.statusCode).toBe(200);
    const net = netRes.json();
    expect(net.public_slug).toBe('genuine-motors');
    expect(net.primary_urls.bay_url).toContain('/bay');
    expect(net.primary_urls.counter_url).toContain('/counter');
    expect(net.primary_urls.booking_url).toContain('/book/genuine-motors');
    expect(Array.isArray(net.lan_urls)).toBe(true);

    // Get Shop A inspection ID
    const inspRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.fiftyLineRoId}/inspection`,
      headers: { cookie: shopACookie },
    });
    const shopAInspId = inspRes.json().inspection.id as string;
    const shopADtcId = inspRes.json().dtcs[0].id as string;

    // Cross-tenant Shop B cannot read/patch/delete Shop A's measurements or DTCs
    const crossMeas = await app.inject({
      method: 'PATCH',
      url: `/v1/inspections/${shopAInspId}/measurements`,
      headers: { cookie: shopBCookie },
      payload: { battery: { voltage: 11.0 } },
    });
    expect(crossMeas.statusCode).toBe(404);

    const crossDtc = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${shopAInspId}/dtcs`,
      headers: { cookie: shopBCookie },
      payload: { code: 'P0420' },
    });
    expect(crossDtc.statusCode).toBe(404);

    const crossDel = await app.inject({
      method: 'DELETE',
      url: `/v1/inspections/${shopAInspId}/dtcs/${shopADtcId}`,
      headers: { cookie: shopBCookie },
    });
    expect(crossDel.statusCode).toBe(404);

    // Direct SQL SELECT on inspection_dtcs as om_portal must fail (42501)
    let portalCode = '';
    try {
      await portalPool.query('SELECT count(*) FROM inspection_dtcs');
    } catch (err) {
      portalCode = (err as { code?: string }).code ?? '';
    }
    expect(portalCode).toBe('42501');
  });
});
