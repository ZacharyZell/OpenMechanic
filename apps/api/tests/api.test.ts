import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import { createDbPool, runMigrations, seedTwoShops, type SeedResult } from '@openmechanic/db';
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
  const list = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === 'string'
      ? [raw]
      : [];
  const sessionCookie = list.find((c) => c.startsWith('om_session='));
  if (!sessionCookie) throw new Error('Expected om_session Set-Cookie header');
  return sessionCookie.split(';')[0]!;
}

describe('OpenMechanic Stage 2B Fastify 5 API (PG17 + RLS + Financial + DVI + Portal)', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let advisorCookie = '';
  let techCookie = '';
  let ownerCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-api-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-api-'));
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

    appPool = createDbPool(appUrl, { max: 4 });
    portalPool = createDbPool(portalUrl, { max: 2 });

    const mockNhtsa = new NhtsaVehicleProvider({
      timeoutMs: 1000,
      fetchFn: (async (urlInput: string | URL | Request) => {
        const url = String(urlInput);
        if (url.includes('DecodeVinValues')) {
          return new Response(
            JSON.stringify({
              Results: [
                {
                  ModelYear: '2021',
                  Make: 'TOYOTA',
                  Model: 'CAMRY',
                  Trim: 'SE',
                  DisplacementL: '2.5',
                  EngineCylinders: '4',
                  FuelTypePrimary: 'Gasoline',
                  TransmissionSpeeds: '8',
                  TransmissionStyle: 'Automatic',
                  DriveType: 'FWD',
                  ErrorCode: '0',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                NHTSACampaignNumber: '21V999000',
                Component: 'FUEL SYSTEM',
                Summary: 'Sample recall notice',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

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
      nhtsaProvider: mockNhtsa,
    });
    app = built.app;
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled([appPool?.end(), portalPool?.end(), adminPool?.end()]);
    if (dataDir) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // ignore
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('serves health, /api/v1 rewrite parity, login, me, multi-shop switch, and fails closed across tenants via RLS', async () => {
    const healthRes = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json()).toMatchObject({ ok: true, db: 'ok', mediaBackend: 'local' });

    // Caddy /api/v1/* direct proxy parity
    const apiPrefixHealthRes = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(apiPrefixHealthRes.statusCode).toBe(200);
    expect(apiPrefixHealthRes.json()).toMatchObject({ ok: true, db: 'ok' });

    // Login as Shop A Advisor
    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopa.local', password: 'demo1234' },
    });
    expect(loginA.statusCode).toBe(200);
    advisorCookie = extractSetCookie(loginA.headers);
    expect(loginA.json().activeShop.shop_id).toBe(seed.shopAId);

    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: advisorCookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.email).toBe('advisor@shopa.local');

    // Login as Shop A Tech
    const loginTech = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'tech@shopa.local', password: 'demo1234' },
    });
    expect(loginTech.statusCode).toBe(200);
    techCookie = extractSetCookie(loginTech.headers);

    // Multi-shop owner login + switch to Shop B
    const loginOwner = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@multishop.local', password: 'demo1234' },
    });
    expect(loginOwner.statusCode).toBe(200);
    expect(loginOwner.json().shops).toHaveLength(2);
    ownerCookie = extractSetCookie(loginOwner.headers);

    const switchRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/switch-shop',
      headers: { cookie: ownerCookie },
      payload: { shop_id: seed.shopBId },
    });
    expect(switchRes.statusCode).toBe(200);
    expect(switchRes.json().activeShop.shop_id).toBe(seed.shopBId);

    // Cross-tenant RLS isolation: Shop A advisor cannot read Shop B RO
    const crossTenantRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopBRoId}`,
      headers: { cookie: advisorCookie },
    });
    expect(crossTenantRes.statusCode).toBe(404);
  });

  it('executes full end-to-end RO lifecycle: Intake -> Estimate/BAR $0 Overrun -> DVI/Multipart -> Portal DTO/Auth -> PO/Cores -> Timer Mutex -> Invoice/Payments/Exports', async () => {
    // 1. VIN decode + Customer + Vehicle + RO
    const vinRes = await app.inject({
      method: 'POST',
      url: '/v1/intake/vin-decode',
      headers: { cookie: advisorCookie },
      payload: { vin: '4T1G11AK5MU412345' },
    });
    expect(vinRes.statusCode).toBe(200);
    expect(vinRes.json().decode.make).toBe('TOYOTA');
    expect(vinRes.json().safety_alerts.recalls).toHaveLength(1);

    const custRes = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        first_name: 'Sam',
        last_name: 'Carter',
        phone_e164: '+14155550177',
        email: 'sam.carter@example.com',
        sms_opt_in: true,
      },
    });
    expect(custRes.statusCode).toBe(201);
    const customerId = custRes.json().customer.id as string;

    const vehRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vin: '1HGCM82633A004352',
        year: 2021,
        make: 'Toyota',
        model: 'Camry',
        odometer_last: 48200,
      },
    });
    expect(vehRes.statusCode).toBe(201);
    const vehicleId = vehRes.json().vehicle.id as string;

    const roCreateRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vehicle_id: vehicleId,
        bay_label: 'Bay 2',
        key_tag: 'K-19',
        is_waiter: true,
        odometer_in: 48210,
        customer_concern: 'Front brake pulsation and oil change',
        old_parts_return_pref: 'RETURN_REQUESTED',
      },
    });
    expect(roCreateRes.statusCode).toBe(201);
    const roId = roCreateRes.json().repair_order.id as string;
    const job1Id = roCreateRes.json().initial_job.id as string;

    // Dispatch board includes new RO
    const dispatchRes = await app.inject({
      method: 'GET',
      url: '/v1/dispatch?waiter=true',
      headers: { cookie: advisorCookie },
    });
    expect(dispatchRes.statusCode).toBe(200);
    expect(dispatchRes.json().repair_orders.some((r: { id: string }) => r.id === roId)).toBe(true);

    // 2. Canned jobs & line items + optimistic locking 409
    const cjRes = await app.inject({
      method: 'GET',
      url: '/v1/canned-jobs',
      headers: { cookie: advisorCookie },
    });
    expect(cjRes.statusCode).toBe(200);
    const oilCannedJob = cjRes.json().canned_jobs.find((c: { code: string }) => c.code === 'OIL-SYN');
    expect(oilCannedJob).toBeTruthy();

    let roDetail = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${roId}`,
      headers: { cookie: advisorCookie },
    });
    let roVersion = roDetail.json().repair_order.version as number;

    // Stale expected_version returns 409 Conflict
    const staleRes = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}`,
      headers: { cookie: advisorCookie },
      payload: { expected_version: 999, bay_label: 'Bay 9' },
    });
    expect(staleRes.statusCode).toBe(409);

    // Apply canned job (creates Job 2)
    const applyCjRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/apply-canned-job`,
      headers: { cookie: advisorCookie },
      payload: { expected_version: roVersion, canned_job_id: oilCannedJob.id },
    });
    expect(applyCjRes.statusCode).toBe(201);
    roVersion = applyCjRes.json().repair_order.version as number;
    const job2Id = applyCjRes.json().jobs[1].id as string;

    // Add core-bearing alternator/caliper part line item (qty=2, core_price=2500) + labor to Job 1
    const addPartRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: roVersion,
        job_id: job1Id,
        line_type: 'PART',
        part_condition: 'REBUILT',
        description: 'Reman Front Caliper Assembly',
        sku: 'CAL-992',
        qty: 2,
        unit_cost_cents: 4500,
        core_cost_cents: 2500,
        core_price_cents: 2500,
      },
    });
    expect(addPartRes.statusCode).toBe(201);
    roVersion = addPartRes.json().repair_order.version as number;
    const caliperLine = addPartRes
      .json()
      .line_items.find((l: { sku: string | null }) => l.sku === 'CAL-992');
    expect(caliperLine).toBeTruthy();
    // Graduated matrix on $45.00 cost (2.2x) => $99.00 unit sell price = 9900 cents
    expect(caliperLine.unit_price_cents).toBe(9900);
    expect(addPartRes.json().financial_summary.counter_metrics.parts_gp_percent).toBeGreaterThan(40);

    const addLaborRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: roVersion,
        job_id: job1Id,
        line_type: 'REPAIR_LABOR',
        description: 'Front Caliper Pair R&R Labor',
        billed_hours: 1.5,
        flagged_hours: 1.5,
      },
    });
    expect(addLaborRes.statusCode).toBe(201);
    roVersion = addLaborRes.json().repair_order.version as number;

    // 3. Mobile DVI sparse merge + Multipart media upload/resume
    const insCreateRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/inspection`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(insCreateRes.statusCode).toBe(201);
    const inspectionId = insCreateRes.json().inspection.id as string;
    const firstItemId = insCreateRes.json().inspection.items[0].id as string;

    const t1 = '2026-11-27T01:50:00.000Z';
    const t2 = '2026-11-27T01:50:05.000Z';
    const patchCond = await app.inject({
      method: 'PATCH',
      url: `/v1/inspections/${inspectionId}/items/${firstItemId}`,
      headers: { cookie: techCookie },
      payload: {
        condition: 'URGENT',
        field_updated_at: { condition: t1 },
        updated_by_device_id: 'ipad-bay2',
      },
    });
    expect(patchCond.statusCode).toBe(200);

    // Sibling field patch on tech_note preserves condition = 'URGENT'
    const patchNote = await app.inject({
      method: 'PATCH',
      url: `/v1/inspections/${inspectionId}/items/${firstItemId}`,
      headers: { cookie: techCookie },
      payload: {
        tech_note: 'Internal tech note: seized slide pin on driver caliper',
        field_updated_at: { tech_note: t2 },
        updated_by_device_id: 'ipad-bay2',
      },
    });
    expect(patchNote.statusCode).toBe(200);
    expect(patchNote.json().item.condition).toBe('URGENT');
    expect(patchNote.json().item.tech_note).toContain('seized slide pin');

    // Multipart init -> PUT part 1 -> upload-status resume check -> PUT part 2 -> complete -> read blob
    const clientMediaUuid = randomUUID();
    const mediaInit = await app.inject({
      method: 'POST',
      url: '/v1/media/multipart/init',
      headers: { cookie: techCookie },
      payload: {
        inspection_id: inspectionId,
        inspection_item_id: firstItemId,
        client_media_uuid: clientMediaUuid,
        media_type: 'PHOTO',
        mime_type: 'image/jpeg',
        part_count: 2,
      },
    });
    expect(mediaInit.statusCode).toBe(201);
    const { media, uploadId } = mediaInit.json() as {
      media: { id: string };
      uploadId: string;
    };

    // Idempotent init replay returns same media.id
    const mediaInitReplay = await app.inject({
      method: 'POST',
      url: '/v1/media/multipart/init',
      headers: { cookie: techCookie },
      payload: {
        inspection_id: inspectionId,
        inspection_item_id: firstItemId,
        client_media_uuid: clientMediaUuid,
        media_type: 'PHOTO',
        mime_type: 'image/jpeg',
        part_count: 2,
      },
    });
    expect(mediaInitReplay.statusCode).toBe(200);
    expect(mediaInitReplay.json().media.id).toBe(media.id);

    const chunk1 = Buffer.from('FAKE_JPEG_HEADER_PART_1_');
    const chunk2 = Buffer.from('FAKE_JPEG_BODY_PART_2');

    const putPart1 = await app.inject({
      method: 'PUT',
      url: `/v1/media/multipart/${uploadId}/1`,
      headers: { cookie: techCookie, 'content-type': 'application/octet-stream' },
      payload: chunk1,
    });
    expect(putPart1.statusCode).toBe(200);
    expect(putPart1.headers['etag']).toBeTruthy();

    // Resume check: upload-status reports part 1 already uploaded
    const uploadStatus = await app.inject({
      method: 'GET',
      url: `/v1/media/${media.id}/upload-status`,
      headers: { cookie: techCookie },
    });
    expect(uploadStatus.statusCode).toBe(200);
    expect(uploadStatus.json().uploadedParts).toHaveLength(1);
    expect(uploadStatus.json().uploadedParts[0].partNumber).toBe(1);

    const putPart2 = await app.inject({
      method: 'PUT',
      url: `/v1/media/multipart/${uploadId}/2`,
      headers: { cookie: techCookie, 'content-type': 'application/octet-stream' },
      payload: chunk2,
    });
    expect(putPart2.statusCode).toBe(200);

    const completeMedia = await app.inject({
      method: 'POST',
      url: `/v1/media/${media.id}/complete`,
      headers: { cookie: techCookie },
      payload: {
        parts: [
          { partNumber: 1, eTag: putPart1.headers['etag'] as string },
          { partNumber: 2, eTag: putPart2.headers['etag'] as string },
        ],
      },
    });
    expect(completeMedia.statusCode).toBe(200);
    expect(completeMedia.json().media.upload_status).toBe('UPLOADED');

    const blobRes = await app.inject({
      method: 'GET',
      url: `/v1/media/${media.id}/blob`,
      headers: { cookie: advisorCookie },
    });
    expect(blobRes.statusCode).toBe(200);
    expect(blobRes.rawPayload.equals(Buffer.concat([chunk1, chunk2]))).toBe(true);

    const submitInsRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${inspectionId}/submit`,
      headers: { cookie: techCookie },
      payload: { tech_summary: 'Front brake calipers need replacement' },
    });
    expect(submitInsRes.statusCode).toBe(200);

    // 4. Teardown 5-field enforcement + BAR Revision v1
    roDetail = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${roId}`,
      headers: { cookie: advisorCookie },
    });
    roVersion = roDetail.json().repair_order.version as number;

    const toggleTeardown = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}`,
      headers: { cookie: advisorCookie },
      payload: { expected_version: roVersion, is_teardown: true },
    });
    expect(toggleTeardown.statusCode).toBe(200);
    roVersion = toggleTeardown.json().repair_order.version as number;

    // Missing 5 teardown fields -> 422
    const badRevRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(badRevRes.statusCode).toBe(422);

    // Valid 5 teardown fields -> 201 + portal token + smsShareUri
    const rev1Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: {
        teardown_meta_jsonb: {
          teardown_cost_cents: 15000,
          reassembly_cost_cents: 12000,
          destroyed_parts_cents: 0,
          max_reassembly_hours: 1.5,
          non_restorable_ack: true,
        },
      },
    });
    expect(rev1Res.statusCode).toBe(201);
    const portalToken1 = rev1Res.json().portalToken as string;
    expect(rev1Res.json().portalPath).toBe(`/approve/${portalToken1}`);
    expect(rev1Res.json().smsShareUri).toContain('sms:');

    // 5. Zero-Login Customer Portal DTO redaction + E-sign Authorization
    const portalGetRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/${portalToken1}`,
    });
    expect(portalGetRes.statusCode).toBe(200);
    const portalRawJson = portalGetRes.body;
    expect(portalRawJson).not.toContain('unit_cost_cents');
    expect(portalRawJson).not.toContain('core_cost_cents');
    expect(portalRawJson).not.toContain('vendor_id');
    expect(portalRawJson).not.toContain('tech_note');
    expect(portalRawJson).not.toContain('seized slide pin');
    expect(portalRawJson).not.toContain('parts_gp');

    const portalAuthRes = await app.inject({
      method: 'POST',
      url: `/v1/portal/${portalToken1}/authorize`,
      payload: {
        authorizer_name: 'Sam Carter',
        authorizer_contact: '+14155550177',
        signature_svg: '<svg><path d="M0 0 L50 20"/></svg>',
        old_parts_return_ack: true,
        authorized_job_ids: [job1Id, job2Id],
      },
    });
    expect(portalAuthRes.statusCode).toBe(200);
    expect(portalAuthRes.json().authorized).toBe(true);
    expect(portalAuthRes.json().lane_status).toBe('IN_BAY');

    // Idempotent replay of portal authorization
    const portalAuthReplay = await app.inject({
      method: 'POST',
      url: `/v1/portal/${portalToken1}/authorize`,
      payload: {
        authorizer_name: 'Sam Carter',
        authorizer_contact: '+14155550177',
        signature_svg: '<svg><path d="M0 0 L50 20"/></svg>',
        old_parts_return_ack: true,
        authorized_job_ids: [job1Id, job2Id],
      },
    });
    expect(portalAuthReplay.statusCode).toBe(200);
    expect(portalAuthReplay.json().idempotent_replay).toBe(true);

    // 6. BAR $0 Overrun Hard-Block test (Shop A is CA_BAR)
    roDetail = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${roId}`,
      headers: { cookie: advisorCookie },
    });
    roVersion = roDetail.json().repair_order.version as number;

    const addExtraRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: roVersion,
        job_id: job1Id,
        line_type: 'PART',
        description: 'Brake Fluid Flush Bottle',
        qty: 1,
        unit_cost_cents: 1200,
        unit_price_cents: 2500,
      },
    });
    expect(addExtraRes.statusCode).toBe(201);
    expect(addExtraRes.json().financial_summary.bar_ceiling.requires_reauthorization).toBe(true);

    // Attempting to start job or finalize invoice while exceeding $0 CA_BAR ceiling fails with 422
    const blockedJobStart = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}/jobs/${job1Id}`,
      headers: { cookie: advisorCookie },
      payload: { work_status: 'IN_PROGRESS' },
    });
    expect(blockedJobStart.statusCode).toBe(422);
    expect(blockedJobStart.json().code).toBe('BAR_CEILING_EXCEEDED');

    const blockedFinalize = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 48215 },
    });
    expect(blockedFinalize.statusCode).toBe(422);
    expect(blockedFinalize.json().code).toBe('BAR_CEILING_EXCEEDED');

    // Issue supplemental Revision v2 and re-authorize
    const rev2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(rev2Res.statusCode).toBe(201);
    const portalToken2 = rev2Res.json().portalToken as string;

    const auth2Res = await app.inject({
      method: 'POST',
      url: `/v1/portal/${portalToken2}/authorize`,
      payload: {
        authorizer_name: 'Sam Carter',
        authorizer_contact: '+14155550177',
        signature_svg: '<svg><path d="M0 0 L60 25"/></svg>',
        old_parts_return_ack: true,
        authorized_job_ids: [job1Id, job2Id],
      },
    });
    expect(auth2Res.statusCode).toBe(200);

    // 7. Parts PO Idempotency + Receive + Multi-Unit Core Returns (unit_index = 1, 2)
    const poCreateRes = await app.inject({
      method: 'POST',
      url: '/v1/purchase-orders',
      headers: { cookie: advisorCookie },
      payload: {
        vendor_id: seed.vendorAId,
        ro_id: roId,
        lines: [
          {
            ro_line_item_id: caliperLine.id,
            sku: 'CAL-992',
            description: 'Reman Front Caliper Assembly',
            qty_ordered: 2,
            unit_cost_cents: 4500,
            core_cost_cents: 2500,
          },
        ],
      },
    });
    expect(poCreateRes.statusCode).toBe(201);
    const poId = poCreateRes.json().purchase_order.id as string;
    const poLineId = poCreateRes.json().purchase_order.lines[0].id as string;

    // Missing Idempotency-Key -> 400
    const poSubmitNoKey = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${poId}/submit`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(poSubmitNoKey.statusCode).toBe(400);

    const poIdemKey = `po-submit-${poId}`;
    const poSubmit1 = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${poId}/submit`,
      headers: { cookie: advisorCookie, 'idempotency-key': poIdemKey },
      payload: {},
    });
    expect(poSubmit1.statusCode).toBe(200);
    expect(poSubmit1.json().idempotent_replay).toBe(false);

    const poSubmit2 = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${poId}/submit`,
      headers: { cookie: advisorCookie, 'idempotency-key': poIdemKey },
      payload: {},
    });
    expect(poSubmit2.statusCode).toBe(200);
    expect(poSubmit2.json().idempotent_replay).toBe(true);
    expect(poSubmit2.json().purchase_order.vendor_order_id).toBe(
      poSubmit1.json().purchase_order.vendor_order_id,
    );

    const receiveRes = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${poId}/receive`,
      headers: { cookie: advisorCookie },
      payload: {
        vendor_invoice_no: 'WP-INV-7788',
        items: [{ po_line_id: poLineId, outcome: 'EXACT', qty_received: 2, bin_location: 'B-04' }],
      },
    });
    expect(receiveRes.statusCode).toBe(200);
    expect(receiveRes.json().core_returns_created).toHaveLength(2);
    const coreUnit1Id = receiveRes.json().core_returns_created[0].id as string;

    // 8. Bay Workbench single-active-job timer mutex & Timecard
    const timer1 = await app.inject({
      method: 'POST',
      url: '/v1/tech/timers/start',
      headers: { cookie: techCookie },
      payload: { ro_id: roId, job_id: job1Id },
    });
    expect(timer1.statusCode).toBe(201);

    const timer2 = await app.inject({
      method: 'POST',
      url: '/v1/tech/timers/start',
      headers: { cookie: techCookie },
      payload: { ro_id: roId, job_id: job2Id },
    });
    expect(timer2.statusCode).toBe(201);
    expect(timer2.json().auto_paused_timer).toBeTruthy();
    expect(timer2.json().auto_paused_timer.job_id).toBe(job1Id);
    expect(timer2.json().auto_paused_timer.ended_at).toBeTruthy();

    const flagRes = await app.inject({
      method: 'POST',
      url: `/v1/tech/jobs/${job1Id}/flag-complete`,
      headers: { cookie: techCookie },
      payload: { flagged_hours: 1.5 },
    });
    expect(flagRes.statusCode).toBe(200);

    const timecardRes = await app.inject({
      method: 'GET',
      url: '/v1/tech/timecard',
      headers: { cookie: techCookie },
    });
    expect(timecardRes.statusCode).toBe(200);
    expect(timecardRes.json().clocked_minutes).toBeGreaterThanOrEqual(1);
    expect(timecardRes.json().flagged_hours).toBeGreaterThanOrEqual(1.5);
    expect(timecardRes.json().payroll_disclaimer).toContain('CA Labor Code');

    // 9. Finalize Invoice (requires odometer_out under CA_BAR) + Split-Tender Payments + Core Credit Memo + Exports
    const missingOdoRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(missingOdoRes.statusCode).toBe(422);
    expect(missingOdoRes.json().code).toBe('ODOMETER_OUT_REQUIRED');

    const finalizeRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 48215 },
    });
    expect(finalizeRes.statusCode).toBe(201);
    const invoice = finalizeRes.json().invoice;
    expect(invoice.snapshot_jsonb.odometer_out).toBe(48215);
    expect(invoice.snapshot_jsonb.shop_disclosures.state_reg_number).toBe('ARD-00294812');

    // Post-close DVI patch routes to 409 Needs Advisor Review bucket without dropping
    const postCloseDvi = await app.inject({
      method: 'PATCH',
      url: `/v1/inspections/${inspectionId}/items/${firstItemId}`,
      headers: { cookie: techCookie },
      payload: {
        measurement_text: '1.8mm',
        field_updated_at: { measurement_text: '2026-11-27T01:55:00.000Z' },
      },
    });
    expect(postCloseDvi.statusCode).toBe(409);
    expect(postCloseDvi.json().review_bucket).toBe('NEEDS_ADVISOR_REVIEW');

    // Post-close media upload preserves media in Needs Advisor Review bucket (409)
    const lateMediaUuid = randomUUID();
    const lateInit = await app.inject({
      method: 'POST',
      url: '/v1/media/multipart/init',
      headers: { cookie: techCookie },
      payload: {
        inspection_id: inspectionId,
        inspection_item_id: firstItemId,
        client_media_uuid: lateMediaUuid,
        media_type: 'PHOTO',
        mime_type: 'image/jpeg',
        part_count: 1,
      },
    });
    expect(lateInit.statusCode).toBe(201);
    expect(lateInit.json().conflictReview).toBe(true);
    const latePut = await app.inject({
      method: 'PUT',
      url: `/v1/media/multipart/${lateInit.json().uploadId}/1`,
      headers: { cookie: techCookie, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('LATE_PHOTO_BYTES'),
    });
    expect(latePut.statusCode).toBe(200);
    const lateComplete = await app.inject({
      method: 'POST',
      url: `/v1/media/${lateInit.json().mediaId}/complete`,
      headers: { cookie: techCookie },
      payload: { parts: [{ partNumber: 1, eTag: latePut.headers['etag'] as string }] },
    });
    expect(lateComplete.statusCode).toBe(409);
    expect(lateComplete.json().review_bucket).toBe('NEEDS_ADVISOR_REVIEW');
    expect(lateComplete.json().media.upload_status).toBe('UPLOADED');

    // Core return unit #1 customer credit memo + double-credit prevention
    const coreCreditRes = await app.inject({
      method: 'PATCH',
      url: `/v1/core-returns/${coreUnit1Id}`,
      headers: { cookie: advisorCookie },
      payload: { issue_customer_credit_memo: true },
    });
    expect(coreCreditRes.statusCode).toBe(200);
    expect(coreCreditRes.json().credit_memo).toBeTruthy();

    const doubleCoreCredit = await app.inject({
      method: 'PATCH',
      url: `/v1/core-returns/${coreUnit1Id}`,
      headers: { cookie: advisorCookie },
      payload: { issue_customer_credit_memo: true },
    });
    expect(doubleCoreCredit.statusCode).toBe(422);

    // Split-tender payments (Cash + Card External Terminal)
    const remainingDue =
      (invoice.balance_due_cents as number) - (coreCreditRes.json().credit_memo.total_cents as number);
    const cashPart = Math.floor(remainingDue / 2);
    const cardPart = remainingDue - cashPart;

    const pay1 = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${invoice.id}/payments`,
      headers: { cookie: advisorCookie, 'idempotency-key': `pay-cash-${invoice.id}` },
      payload: {
        provider: 'CASH',
        tender_type: 'CASH',
        amount_cents: cashPart,
      },
    });
    expect(pay1.statusCode).toBe(201);
    expect(pay1.json().invoice.status).toBe('PARTIALLY_PAID');

    const pay2 = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${invoice.id}/payments`,
      headers: { cookie: advisorCookie, 'idempotency-key': `pay-card-${invoice.id}` },
      payload: {
        provider: 'MANUAL_TERMINAL',
        tender_type: 'CARD',
        amount_cents: cardPart,
        card_last4: '4242',
        auth_code: 'AUTH99',
      },
    });
    expect(pay2.statusCode).toBe(201);
    expect(pay2.json().invoice.status).toBe('PAID');
    expect(pay2.json().invoice.balance_due_cents).toBe(0);

    const invGetRes = await app.inject({
      method: 'GET',
      url: `/v1/invoices/${invoice.id}`,
      headers: { cookie: advisorCookie },
    });
    expect(invGetRes.statusCode).toBe(200);
    expect(invGetRes.json().payments).toHaveLength(2);

    // Vendors, inventory, BACKORDER & DAMAGED_RMA PO receiving
    const vendorsRes = await app.inject({
      method: 'GET',
      url: '/v1/vendors',
      headers: { cookie: advisorCookie },
    });
    expect(vendorsRes.statusCode).toBe(200);
    expect(vendorsRes.json().vendors.length).toBeGreaterThanOrEqual(1);

    const po2Create = await app.inject({
      method: 'POST',
      url: '/v1/purchase-orders',
      headers: { cookie: advisorCookie },
      payload: {
        vendor_id: seed.vendorAId,
        ro_id: roId,
        lines: [
          { sku: 'STOCK-OIL-5W30', description: '5W-30 Synthetic Qt', qty_ordered: 4, unit_cost_cents: 600 },
          { sku: 'BAD-ALT-01', description: 'Defective Alternator', qty_ordered: 1, unit_cost_cents: 12000 },
        ],
      },
    });
    expect(po2Create.statusCode).toBe(201);
    const po2Id = po2Create.json().purchase_order.id as string;
    const po2Line1 = po2Create.json().lines[0].id as string;
    const po2Line2 = po2Create.json().lines[1].id as string;

    await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${po2Id}/submit`,
      headers: { cookie: advisorCookie, 'idempotency-key': `po2-${po2Id}` },
      payload: {},
    });

    const po2Receive = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${po2Id}/receive`,
      headers: { cookie: advisorCookie },
      payload: {
        lines: [
          { po_line_id: po2Line1, outcome: 'BACKORDER', qty_received: 2 },
          { po_line_id: po2Line2, outcome: 'DAMAGED_RMA', qty_received: 0, rma_number: 'RMA-445' },
        ],
      },
    });
    expect(po2Receive.statusCode).toBe(200);
    expect(po2Receive.json().rma_claims_created).toHaveLength(1);
    expect(po2Receive.json().lines.some((l: { status: string }) => l.status === 'BACKORDERED')).toBe(true);

    // Free CSV, QuickBooks IIF, and full JSON Backup exports (both direct and ?format= routes)
    const csvRes = await app.inject({
      method: 'GET',
      url: '/v1/exports/accounting.csv',
      headers: { cookie: advisorCookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('INVOICE');
    expect(csvRes.body).toContain('PAYMENT');
    expect(csvRes.body).toContain('CREDIT_MEMO');

    const iifRes = await app.inject({
      method: 'GET',
      url: '/v1/exports/accounting?format=iif',
      headers: { cookie: advisorCookie },
    });
    expect(iifRes.statusCode).toBe(200);
    expect(iifRes.body).toContain('!TRNS');
    expect(iifRes.body).toContain('!ENDTRNS');

    const backupRes = await app.inject({
      method: 'GET',
      url: '/v1/exports/backup',
      headers: { cookie: advisorCookie },
    });
    expect(backupRes.statusCode).toBe(200);
    expect(backupRes.json().invoices.length).toBeGreaterThanOrEqual(1);
    expect(backupRes.json().core_returns.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces CA_BAR $0 overrun against actual authorized total when Good/Better/Best options are partially declined', async () => {
    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 65000,
        customer_concern: 'Good/Better/Best brake option test',
        initial_job_title: 'Good Option: Pad Slap',
      },
    });
    expect(roRes.statusCode).toBe(201);
    const roId = roRes.json().repair_order.id as string;
    const goodJobId = roRes.json().initial_job.id as string;

    const job2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: {
        title: 'Best Option: Pads + Coated Rotors',
        option_tier: 'BEST',
      },
    });
    expect(job2Res.statusCode).toBe(201);
    const bestJobId = job2Res.json().job.id as string;
    let version = job2Res.json().repair_order.version as number;

    const addGood = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: version,
        job_id: goodJobId,
        line_type: 'REPAIR_LABOR',
        description: 'Good Option Labor',
        billed_hours: 0.5,
        labor_rate_cents: 17000,
      },
    });
    expect(addGood.statusCode).toBe(201);
    version = addGood.json().repair_order.version as number;

    const addBest = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: version,
        job_id: bestJobId,
        line_type: 'REPAIR_LABOR',
        description: 'Best Option Labor',
        billed_hours: 1.5,
        labor_rate_cents: 18000,
      },
    });
    expect(addBest.statusCode).toBe(201);

    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(revRes.statusCode).toBe(201);
    // Revision total includes BOTH options ($85 + $270 = $355)
    expect(revRes.json().revision.grand_total_cents).toBe(35500);
    const portalToken = revRes.json().portalToken as string;

    // Customer declines Good ($85) and authorizes ONLY Best ($270)
    const authRes = await app.inject({
      method: 'POST',
      url: `/v1/portal/${portalToken}/authorize`,
      payload: {
        authorizer_name: 'Elena Vance',
        authorizer_contact: '+14155550199',
        signature_svg: '<svg><path d="M0 0 L40 10"/></svg>',
        old_parts_return_ack: false,
        approved_job_ids: [bestJobId],
        declined_job_ids: [goodJobId],
      },
    });
    expect(authRes.statusCode).toBe(200);
    expect(authRes.json().authorized_total_cents).toBe(27000);

    // Reload RO and confirm ceiling is $270 (27000), NOT $355 (35500)
    const detailAfterAuth = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${roId}`,
      headers: { cookie: advisorCookie },
    });
    expect(detailAfterAuth.statusCode).toBe(200);
    expect(detailAfterAuth.json().financials.authorized_ceiling_cents).toBe(27000);
    expect(detailAfterAuth.json().financial_summary.bar_ceiling.authorized_ceiling_cents).toBe(27000);
    version = detailAfterAuth.json().repair_order.version as number;

    // Advisor adds $45 part to authorized Best job (total $315 < $355 rev snapshot, but > $270 authorized!)
    const addOverrun = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: version,
        job_id: bestJobId,
        line_type: 'PART',
        description: 'Unauthorized Brake Hardware Kit',
        qty: 1,
        unit_cost_cents: 2000,
        unit_price_cents: 4500,
        is_taxable: false,
      },
    });
    expect(addOverrun.statusCode).toBe(201);
    expect(addOverrun.json().financial_summary.bar_ceiling.requires_reauthorization).toBe(true);
    expect(addOverrun.json().financial_summary.bar_ceiling.overage_cents).toBe(4500);

    // Both starting job and finalizing invoice MUST hard-block with 422 BAR_CEILING_EXCEEDED
    const blockedStart = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}/jobs/${bestJobId}`,
      headers: { cookie: advisorCookie },
      payload: { work_status: 'IN_PROGRESS' },
    });
    expect(blockedStart.statusCode).toBe(422);
    expect(blockedStart.json().code).toBe('BAR_CEILING_EXCEEDED');

    const blockedInv = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 65005 },
    });
    expect(blockedInv.statusCode).toBe(422);
    expect(blockedInv.json().code).toBe('BAR_CEILING_EXCEEDED');
  });

  it('blocks disallowed production CORS origins with credentials and prevents intra-shop cross-RO portal media IDOR', async () => {
    // 1. Production CORS enforcement: disallow unknown origins when NODE_ENV=production
    const prodConfig = loadConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod_test_session_secret_32bytes_min_len',
      ENCRYPTION_MASTER_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      APP_ORIGIN: 'https://shop.openmechanic.example',
      MEDIA_STORAGE_DIR: mediaDir,
    });
    const prodBuilt = await buildApp({
      config: prodConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
    });

    try {
      const evilCors = await prodBuilt.app.inject({
        method: 'OPTIONS',
        url: '/v1/health',
        headers: {
          origin: 'https://evil-attacker.example',
          'access-control-request-method': 'GET',
        },
      });
      expect(evilCors.headers['access-control-allow-origin']).toBeUndefined();
      expect(evilCors.headers['access-control-allow-credentials']).toBeUndefined();

      const allowedCors = await prodBuilt.app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: {
          origin: 'https://shop.openmechanic.example',
        },
      });
      expect(allowedCors.statusCode).toBe(200);
      expect(allowedCors.headers['access-control-allow-origin']).toBe(
        'https://shop.openmechanic.example',
      );
      expect(allowedCors.headers['access-control-allow-credentials']).toBe('true');
    } finally {
      await prodBuilt.app.close();
    }

    // 2. Intra-shop cross-RO portal media IDOR & needs_advisor_review protection
    const targetRoId = seed.shopARoIds[1]!;
    const insRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${targetRoId}/inspection`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(insRes.statusCode).toBe(201);
    const insId = insRes.json().inspection.id as string;

    const initRes = await app.inject({
      method: 'POST',
      url: '/v1/media/multipart/init',
      headers: { cookie: techCookie },
      payload: {
        inspection_id: insId,
        inspection_item_id: null,
        client_media_uuid: randomUUID(),
        media_type: 'PHOTO',
        mime_type: 'image/jpeg',
        part_count: 1,
      },
    });
    expect(initRes.statusCode).toBe(201);
    const { mediaId, uploadId } = initRes.json() as { mediaId: string; uploadId: string };

    const putRes = await app.inject({
      method: 'PUT',
      url: `/v1/media/multipart/${uploadId}/1`,
      headers: { cookie: techCookie, 'content-type': 'application/octet-stream' },
      payload: Buffer.from('RO2_PRIVATE_PHOTO'),
    });
    expect(putRes.statusCode).toBe(200);

    const completeRes = await app.inject({
      method: 'POST',
      url: `/v1/media/${mediaId}/complete`,
      headers: { cookie: techCookie },
      payload: { parts: [{ partNumber: 1, eTag: putRes.headers['etag'] as string }] },
    });
    expect(completeRes.statusCode).toBe(200);

    // Valid token for Shop A's fiftyLineRoId MUST NOT access targetRoId's photo
    const crossRoBlob = await app.inject({
      method: 'GET',
      url: `/v1/media/${mediaId}/blob?token=${encodeURIComponent(seed.rawApprovalTokenA)}`,
    });
    expect(crossRoBlob.statusCode).toBe(404);

    // Token for targetRoId itself CAN read normal uploaded media, unless needs_advisor_review = true
    const revTarget = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${targetRoId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(revTarget.statusCode).toBe(201);
    const targetToken = revTarget.json().portalToken as string;

    const sameRoBlob = await app.inject({
      method: 'GET',
      url: `/v1/media/${mediaId}/blob?token=${encodeURIComponent(targetToken)}`,
    });
    expect(sameRoBlob.statusCode).toBe(200);

    // Mark photo as needs_advisor_review = true (simulating post-close attachment) -> portal token gets 404
    await adminPool.query(
      'UPDATE inspection_media SET needs_advisor_review = true WHERE id = $1',
      [mediaId],
    );
    const unreviewedBlob = await app.inject({
      method: 'GET',
      url: `/v1/media/${mediaId}/blob?token=${encodeURIComponent(targetToken)}`,
    });
    expect(unreviewedBlob.statusCode).toBe(404);
  });
});
