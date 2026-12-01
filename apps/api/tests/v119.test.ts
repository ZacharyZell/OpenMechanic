import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  CreateObdScanResponseSchema,
  generateElm327SimulatorFrames,
  ListObdScansResponseSchema,
  NhtsaVehicleProvider,
  PlateToVinResponseSchema,
  PortalApprovalDTOSchema,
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

describe('OpenMechanic V1.19 Live OBD-II Scan Sessions & Hardened Plate-to-VIN Intake', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let advisorCookie = '';
  let techCookie = '';
  let shopBCookie = '';

  let miInspectionId = '';
  let miRoId = '';
  let miVehicleId = '';
  let kmInspectionId = '';
  let kmVehicleId = '';
  let mismatchScanId = '';

  let nextPlateRedirect = false;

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v119-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v119-'));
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

    // Seed a confirmed_fixes row for P0300 on 2018 Honda Accord
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO confirmed_fixes (
           shop_id, dtc_code, make, model, year_from, year_to,
           symptom, fix_title, verified_parts_jsonb, median_labor_hours,
           success_count, created_by_user_id
         ) VALUES (
           $1, 'P0300', 'Honda', 'Accord', 2018, 2022,
           'Cold start misfire and rough idle',
           'Replace ignition coils & spark plugs',
           '[{"part_number":"30520-6A0-A01","name":"Ignition Coil Set","qty":4}]'::jsonb,
           1.50, 7, $2
         )`,
        [seed.shopAId, seed.multiShopOwnerId],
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

    const mockNhtsa = Object.assign(new NhtsaVehicleProvider({ timeoutMs: 2500 }), {
      decodeVin: async (vin: string) => {
        if (vin === '1FTFW1E80MFA00001') {
          return {
            vin,
            decoded: true,
            year: 2021,
            make: 'Ford',
            model: 'F-150',
            trim: 'XLT',
            engine: '3.5L V6 EcoBoost',
            transmission: '10-Speed Automatic',
            drivetrain: '4WD',
            gvwr: '7050 lbs',
          };
        }
        return {
          vin,
          decoded: true,
          year: 2018,
          make: 'Honda',
          model: 'Accord',
          trim: 'Sport',
          engine: '1.5L I4 Turbo',
          transmission: 'CVT',
          drivetrain: 'FWD',
          gvwr: '4299 lbs',
        };
      },
      getSafetyAlerts: async () => ({
        recalls: [{ campaignNumber: '23V-999', component: 'FUEL SYSTEM', summary: 'Mock recall' }],
        complaintsCount: 2,
      }),
    });

    const mockDnsLookup = async (hostname: string): Promise<string[]> => {
      if (hostname === 'rebind-internal.example') {
        return ['10.20.30.40'];
      }
      if (hostname === 'metadata-rebind.example') {
        return ['169.254.169.254'];
      }
      return ['93.184.216.34'];
    };

    const mockPlateFetch: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe('manual');
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (nextPlateRedirect) {
        return new Response('', {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      if (urlStr.includes('plate=9XYZ111')) {
        return new Response(
          JSON.stringify({
            vin: '1FTFW1E80MFA00001',
            year: 2021,
            make: 'Ford',
            model: 'F-150',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      nhtsaProvider: mockNhtsa,
      plateDnsLookupFn: mockDnsLookup,
      plateFetchFn: mockPlateFetch,
      logger: false,
    });
    app = built.app;
    await app.ready();

    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    shopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);

    // Create a MI customer+vehicle+RO+inspection (matching 1HGCV1F37JA000001) and a KM vehicle+RO+inspection
    const custRes = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        first_name: 'Jordan',
        last_name: 'OBD Driver',
        phone_e164: '+15550199000',
        email: 'jordan-obd@example.com',
      },
    });
    expect(custRes.statusCode).toBe(201);
    const customerId = custRes.json().customer.id as string;

    const miVehRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vin: '1HGCV1F37JA000001',
        license_plate: 'LOCAL99',
        plate_state: 'CA',
        year: 2018,
        make: 'Honda',
        model: 'Accord',
        odometer_unit: 'MI',
      },
    });
    expect(miVehRes.statusCode).toBe(201);
    miVehicleId = miVehRes.json().vehicle.id as string;

    const miRoRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vehicle_id: miVehicleId,
        customer_concern: 'Check engine light on',
      },
    });
    expect(miRoRes.statusCode).toBe(201);
    miRoId = miRoRes.json().repair_order.id as string;

    const miInsRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${miRoId}/inspection`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect([200, 201]).toContain(miInsRes.statusCode);
    miInspectionId = miInsRes.json().inspection.id as string;

    const kmVehRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vin: '2HGFC2F59JH500002',
        year: 2018,
        make: 'Honda',
        model: 'Civic',
        odometer_unit: 'KM',
      },
    });
    expect(kmVehRes.statusCode).toBe(201);
    kmVehicleId = kmVehRes.json().vehicle.id as string;

    const kmRoRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vehicle_id: kmVehicleId,
        customer_concern: 'Metric odometer check',
      },
    });
    expect(kmRoRes.statusCode).toBe(201);
    const kmRoId = kmRoRes.json().repair_order.id as string;

    const kmInsRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${kmRoId}/inspection`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect([200, 201]).toContain(kmInsRes.statusCode);
    kmInspectionId = kmInsRes.json().inspection.id as string;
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

  it('blocks Mode 04 clear-DTC commands across commands_executed and raw transcripts with 400 COMMAND_FORBIDDEN_READ_ONLY', async () => {
    const res1 = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: techCookie },
      payload: {
        scan_phase: 'PRE_SCAN',
        transport_type: 'MANUAL_PASTE',
        commands_executed: ['0100', '03', '04'],
        raw_frames: { mode03: '7E8 05 43 01 03 00 00' },
      },
    });
    expect(res1.statusCode).toBe(400);
    expect(res1.json().code).toBe('COMMAND_FORBIDDEN_READ_ONLY');

    const res2 = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: techCookie },
      payload: {
        scan_phase: 'PRE_SCAN',
        transport_type: 'MANUAL_PASTE',
        raw_frames: {
          rawTranscript: '>03\n7E8 05 43 01 03 00 00\n>04\nOK',
        },
      },
    });
    expect(res2.statusCode).toBe(400);
    expect(res2.json().code).toBe('COMMAND_FORBIDDEN_READ_ONLY');
  });

  it('ingests simulator ISO-TP PRE_SCAN, converts 01A6 km->MI on MI vehicles, preserves KM on KM vehicles, syncs battery & PERMANENT DTCs to portal, and enforces append-only scans', async () => {
    const sim = generateElm327SimulatorFrames('MISFIRE_P0300_P0420');
    const res = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: techCookie },
      payload: {
        scan_phase: 'PRE_SCAN',
        transport_type: 'SIMULATOR',
        adapter_name: sim.adapter_name,
        protocol_name: sim.protocol_name,
        raw_frames: sim.raw_frames,
      },
    });
    expect(res.statusCode).toBe(201);
    const parsed = CreateObdScanResponseSchema.parse(res.json());
    expect(parsed.scan.ecu_vin).toBe('1HGCV1F37JA000001');
    expect(parsed.scan.vin_match_status).toBe('MATCH');
    expect(parsed.scan.battery_voltage_mv).toBe(12600);
    expect(parsed.scan.odometer_km).toBe(123457);
    expect(parsed.scan.mil_on).toBe(true);
    expect(parsed.scan.confirmed_dtc_count).toBe(2);
    expect(parsed.scan.dtcs.some((d) => d.code === 'P0420' && d.status === 'PERMANENT')).toBe(true);
    expect(parsed.matched_dtcs.find((m) => m.code === 'P0300')?.top_confirmed_fix?.fix_title).toContain(
      'ignition',
    );
    expect(parsed.matched_dtcs.find((m) => m.code === 'P0300')?.alldata_url).toContain(
      'https://my.alldata.com/',
    );
    expect(parsed.matched_dtcs.find((m) => m.code === 'P0300')?.repair_info_url).toBe(
      `/counter/repair-info?ro_id=${miRoId}&dtc=P0300&tab=fixes`,
    );

    // Part XXXV #1: 123,457 km converted to integer MI: Math.round((123457 * 621371) / 1000000) = 76713
    const expectedMi = Math.round((123457 * 621371) / 1000000);
    expect(expectedMi).toBe(76713);
    const vehCheck = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) =>
      client.query<{ odometer_last: number }>(
        'SELECT odometer_last FROM vehicles WHERE id = $1',
        [miVehicleId],
      ),
    );
    expect(vehCheck.rows[0]?.odometer_last).toBe(expectedMi);

    // Check KM vehicle keeps raw 123457 km without MI conversion
    const kmSim = generateElm327SimulatorFrames('MISFIRE_P0300_P0420', '2HGFC2F59JH500002');
    const kmRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${kmInspectionId}/obd-scans`,
      headers: { cookie: techCookie },
      payload: {
        scan_phase: 'PRE_SCAN',
        transport_type: 'SIMULATOR',
        raw_frames: kmSim.raw_frames,
      },
    });
    expect(kmRes.statusCode).toBe(201);
    const kmVehCheck = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) =>
      client.query<{ odometer_last: number }>(
        'SELECT odometer_last FROM vehicles WHERE id = $1',
        [kmVehicleId],
      ),
    );
    expect(kmVehCheck.rows[0]?.odometer_last).toBe(123457);

    // Battery voltage synced to measurements_jsonb.battery.voltage
    const insRow = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${miRoId}`,
      headers: { cookie: advisorCookie },
    });
    expect(insRow.statusCode).toBe(200);
    const dviRes = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) =>
      client.query<{ measurements_jsonb: Record<string, { voltage?: number }> }>(
        'SELECT measurements_jsonb FROM inspections WHERE id = $1',
        [miInspectionId],
      ),
    );
    expect(dviRes.rows[0]?.measurements_jsonb['battery']?.voltage).toBe(12.6);

    // Part XXXV #3: Freeze a BAR revision and verify PERMANENT DTC serializes cleanly through PortalApprovalDTO
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${miRoId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Ignition & Catalyst Diagnosis' },
    });
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${miRoId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { is_teardown: false },
    });
    expect(revRes.statusCode).toBe(201);
    const portalToken = revRes.json().portalToken as string;

    const portalRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/${portalToken}`,
    });
    expect(portalRes.statusCode).toBe(200);
    const portalDto = PortalApprovalDTOSchema.parse(portalRes.json());
    expect((portalDto.dtcs ?? []).some((d) => d.code === 'P0420' && d.status === 'PERMANENT')).toBe(
      true,
    );

    // Append-only check: om_app cannot UPDATE or DELETE obd_scan_sessions
    await expect(
      withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
        await client.query(`UPDATE obd_scan_sessions SET odometer_km = 1 WHERE id = $1`, [
          parsed.scan.id,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('computes pre_vs_post_diff on CLEAN_POST_SCAN, marks resolved ACTIVE codes CLEARED, and guards ECU VIN mismatch with explicit apply-ecu-vin', async () => {
    const cleanSim = generateElm327SimulatorFrames('CLEAN_POST_SCAN');
    const postRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: techCookie },
      payload: {
        scan_phase: 'POST_SCAN',
        transport_type: 'SIMULATOR',
        raw_frames: cleanSim.raw_frames,
        mark_missing_active_cleared: true,
      },
    });
    expect(postRes.statusCode).toBe(201);
    const postBody = CreateObdScanResponseSchema.parse(postRes.json());
    expect(postBody.pre_vs_post_diff?.resolved_codes).toContain('P0300');
    expect(postBody.pre_vs_post_diff?.resolved_codes).toContain('P0420');

    // Verify ACTIVE codes became CLEARED while PERMANENT P0420 remained intact
    const dtcCheck = await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) =>
      client.query<{ code: string; status: string }>(
        'SELECT code, status FROM inspection_dtcs WHERE inspection_id = $1',
        [miInspectionId],
      ),
    );
    expect(dtcCheck.rows.some((r) => r.code === 'P0300' && r.status === 'CLEARED')).toBe(true);
    expect(dtcCheck.rows.some((r) => r.code === 'P0420' && r.status === 'PERMANENT')).toBe(true);

    // Now scan with a mismatched VIN (never silently overwrites vehicles.vin!)
    const mismatchSim = generateElm327SimulatorFrames('VIN_MISMATCH_P0171', '1FTFW1E80MFA00001');
    const mmRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: techCookie },
      payload: {
        scan_phase: 'DIAGNOSTIC',
        transport_type: 'ANDROID_SPP',
        adapter_name: 'OBDLink MX+',
        raw_frames: mismatchSim.raw_frames,
      },
    });
    expect(mmRes.statusCode).toBe(201);
    const mmBody = CreateObdScanResponseSchema.parse(mmRes.json());
    expect(mmBody.scan.vin_match_status).toBe('MISMATCH');
    expect(mmBody.vehicle_vin).toBe('1HGCV1F37JA000001');
    mismatchScanId = mmBody.scan.id;

    // apply-ecu-vin requires force_overwrite=true when overwriting existing different VIN
    const conflictRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans/${mismatchScanId}/apply-ecu-vin`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(conflictRes.statusCode).toBe(409);

    const applyRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${miInspectionId}/obd-scans/${mismatchScanId}/apply-ecu-vin`,
      headers: { cookie: advisorCookie },
      payload: { force_overwrite: true },
    });
    expect(applyRes.statusCode).toBe(200);
    expect(applyRes.json()).toMatchObject({
      vehicle_id: miVehicleId,
      vin: '1FTFW1E80MFA00001',
      year: 2021,
      make: 'Ford',
      model: 'F-150',
    });

    const listRes = await app.inject({
      method: 'GET',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: advisorCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = ListObdScansResponseSchema.parse(listRes.json());
    expect(listBody.scans.length).toBe(3);
    expect(listBody.vehicle_vin).toBe('1FTFW1E80MFA00001');
  });

  it('implements hardened Plate-to-VIN intake (LOCAL_VEHICLE -> CACHE -> SANDBOX -> COMMERCIAL_LIVE) and enforces strict SSRF + RBAC rules', async () => {
    // 1. SANDBOX fixture lookup + cache hit on repeat
    const sb1 = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: advisorCookie },
      payload: { plate: '7ABC-123', state_code: 'ca', mode: 'SANDBOX' },
    });
    expect(sb1.statusCode).toBe(200);
    const sb1Parsed = PlateToVinResponseSchema.parse(sb1.json());
    expect(sb1Parsed.source).toBe('SANDBOX');
    expect(sb1Parsed.is_sandbox).toBe(true);
    expect(sb1Parsed.vin).toBe('1HGCV1F37JA000001');

    const sb2 = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: advisorCookie },
      payload: { plate: '7ABC123', state_code: 'CA', mode: 'LIVE' },
    });
    expect(sb2.statusCode).toBe(200);
    const sb2Parsed = PlateToVinResponseSchema.parse(sb2.json());
    expect(sb2Parsed.source).toBe('CACHE');
    expect(sb2Parsed.cache_hit).toBe(true);

    // 2. LOCAL_VEHICLE hit
    const localRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: advisorCookie },
      payload: { plate: 'local 99', state_code: 'CA', mode: 'LIVE' },
    });
    expect(localRes.statusCode).toBe(200);
    const localParsed = PlateToVinResponseSchema.parse(localRes.json());
    expect(localParsed.source).toBe('LOCAL_VEHICLE');
    expect(localParsed.local_vehicle?.vehicle_id).toBe(miVehicleId);
    expect(localParsed.local_vehicle?.customer_name).toBe('Jordan OBD Driver');

    // 3. Unconfigured LIVE fails closed with 428 PARTNER_CREDENTIALS_REQUIRED
    const unconfigured = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: advisorCookie },
      payload: { plate: '9XYZ111', state_code: 'CA', mode: 'LIVE' },
    });
    expect(unconfigured.statusCode).toBe(428);
    expect(unconfigured.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    // 4. Tech role blocked from saving plate_to_vin integration (403)
    const techPut = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/plate_to_vin',
      headers: { cookie: techCookie },
      payload: { vendor_driver: 'carfax', api_key: 'demo-key-1234' },
    });
    expect(techPut.statusCode).toBe(403);

    // 5. SSRF guardrails on PUT /v1/shop/integrations/plate_to_vin
    const ssrfPayloads = [
      { vendor_driver: 'carfax', base_url: 'http://api.carfax.com/plate', api_key: 'k' },
      { vendor_driver: 'carfax', base_url: 'https://127.0.0.1/plate', api_key: 'k' },
      { vendor_driver: 'custom_https', base_url: 'https://169.254.169.254/latest', api_key: 'k' },
      { vendor_driver: 'carfax', base_url: 'https://evil.example.com/plate', api_key: 'k' },
      { vendor_driver: 'custom_https', base_url: 'https://rebind-internal.example/v1', api_key: 'k' },
      { vendor_driver: 'custom_https', base_url: 'https://metadata-rebind.example/v1', api_key: 'k' },
    ];
    for (const payload of ssrfPayloads) {
      const badRes = await app.inject({
        method: 'PUT',
        url: '/v1/shop/integrations/plate_to_vin',
        headers: { cookie: advisorCookie },
        payload,
      });
      expect(badRes.statusCode).toBe(403);
      expect(badRes.json().code).toBe('PLATE_SSRF_BLOCKED');
    }

    // custom_https without base_url -> 400
    const missingUrl = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/plate_to_vin',
      headers: { cookie: advisorCookie },
      payload: { vendor_driver: 'custom_https', api_key: 'k' },
    });
    expect(missingUrl.statusCode).toBe(400);

    // 6. Save valid custom_https integration -> masked preview never reveals plaintext secret
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/plate_to_vin',
      headers: { cookie: advisorCookie },
      payload: {
        vendor_driver: 'custom_https',
        base_url: 'https://plates.partner-lookup.example/v1/lookup',
        api_key: 'plate_live_key_998877',
        api_secret: 'super_secret_plate_hmac_val',
      },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.json().integration.masked_preview).toContain('custom_https');
    expect(saveRes.json().integration.masked_preview).not.toContain('plate_live_key_998877');
    expect(saveRes.json().integration.masked_preview).not.toContain('super_secret_plate_hmac_val');

    // 7. Commercial LIVE call succeeds & HTTP redirects are blocked
    const liveRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: advisorCookie },
      payload: { plate: '9XYZ111', state_code: 'CA', mode: 'LIVE', force_refresh: true },
    });
    expect(liveRes.statusCode).toBe(200);
    const liveParsed = PlateToVinResponseSchema.parse(liveRes.json());
    expect(liveParsed.source).toBe('COMMERCIAL_LIVE');
    expect(liveParsed.vin).toBe('1FTFW1E80MFA00001');

    nextPlateRedirect = true;
    const redirRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: advisorCookie },
      payload: { plate: '9XYZ111', state_code: 'CA', mode: 'LIVE', force_refresh: true },
    });
    nextPlateRedirect = false;
    expect(redirRes.statusCode).toBe(502);
    expect(redirRes.json().code).toBe('PLATE_REDIRECT_BLOCKED');
  });

  it('enforces cross-tenant RLS and om_portal 42501 isolation on obd_scan_sessions & plate_lookup_cache', async () => {
    // Shop B cannot access Shop A inspection scans
    const shopBList = await app.inject({
      method: 'GET',
      url: `/v1/inspections/${miInspectionId}/obd-scans`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBList.statusCode).toBe(404);

    // Shop B cannot see Shop A local vehicles or plate_lookup_cache
    const shopBPlate = await app.inject({
      method: 'POST',
      url: '/v1/vehicles/plate-to-vin',
      headers: { cookie: shopBCookie },
      payload: { plate: '7ABC123', state_code: 'CA', mode: 'LIVE' },
    });
    expect(shopBPlate.statusCode).toBe(428);

    // Direct SQL query as om_portal fails (42501) on both new V1.19 tables
    for (const table of ['obd_scan_sessions', 'plate_lookup_cache'] as const) {
      await expect(portalPool.query(`SELECT count(*) FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
