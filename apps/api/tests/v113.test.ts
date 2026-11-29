import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedObjectiveCatalogs,
  seedTwoShops,
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { LocalDiskMediaStore } from '../src/media-store.js';
import { computeTwilioSignature } from '../src/routes/webhooks.js';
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

describe('OpenMechanic V1.13 R.O. Writer Parity API (Stockroom, DOT Tires, QBO, Terminal, Inbox, NHTSA)', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let ownerCookie = '';
  let advisorCookie = '';
  let shopBCookie = '';

  let stockItemAId = '';
  let stockItemBId = '';
  let tireItemId = '';
  let settledInvoiceId = '';

  const fakeTwilioToken = ['twilio', 'tok', 'v113', '9999'].join('_');
  const fakeStripeWebhookSecret = ['whsec', 'v113', 'demo', '987654'].join('_');

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v113-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v113-'));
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
    await seedGenuineMotorsDemoExtras(adminPool, seed);
    await seedObjectiveCatalogs(adminPool);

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

    const [loginOwner, loginAdv, loginB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'owner@multishop.local', password: 'demo1234' },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'advisor@shopa.local', password: 'demo1234' },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'advisor@shopb.local', password: 'demo1234' },
      }),
    ]);

    expect(loginOwner.statusCode).toBe(200);
    expect(loginAdv.statusCode).toBe(200);
    expect(loginB.statusCode).toBe(200);
    ownerCookie = extractSetCookie(loginOwner.headers);
    advisorCookie = extractSetCookie(loginAdv.headers);
    shopBCookie = extractSetCookie(loginB.headers);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await portalPool?.end();
    await appPool?.end();
    await adminPool?.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore shutdown races during test teardown
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('manages stockroom CRUD, adjustments, cycle counts (409 INSUFFICIENT_STOCK), and PO weighted moving-average cost', async () => {
    const createResA = await app.inject({
      method: 'POST',
      url: '/v1/inventory',
      headers: { cookie: advisorCookie },
      payload: {
        sku: 'PAD-V113-CER',
        description: 'Ceramic Front Brake Pad Set',
        brand: 'Akebono',
        category: 'PART',
        part_condition: 'NEW_AFTERMARKET',
        bin_location: 'BIN-B12',
        qty_on_hand: 10,
        reorder_point: 4,
        avg_cost_cents: 4000,
        default_retail_cents: 9200,
      },
    });
    expect(createResA.statusCode).toBe(201);
    const createdA = createResA.json().inventory_item;
    stockItemAId = createdA.id;
    expect(Number(createdA.qty_on_hand)).toBe(10);
    expect(Number(createdA.qty_available)).toBe(10);

    const createResB = await app.inject({
      method: 'POST',
      url: '/v1/inventory',
      headers: { cookie: advisorCookie },
      payload: {
        sku: 'FIL-V113-OIL',
        description: 'Synthetic Spin-On Oil Filter',
        brand: 'Wix',
        category: 'PART',
        part_condition: 'NEW_OEM',
        bin_location: 'BIN-A02',
        qty_on_hand: 6,
        reorder_point: 8,
        avg_cost_cents: 650,
        default_retail_cents: 1600,
      },
    });
    expect(createResB.statusCode).toBe(201);
    stockItemBId = createResB.json().inventory_item.id;

    const createTireRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory',
      headers: { cookie: advisorCookie },
      payload: {
        sku: 'TIR-V113-2254517',
        description: 'All-Season Touring Radial 225/45R17',
        brand: 'Michelin',
        category: 'TIRE',
        part_condition: 'NEW_AFTERMARKET',
        tire_size: '225/45R17',
        is_tire: true,
        bin_location: 'RACK-T4',
        qty_on_hand: 8,
        reorder_point: 4,
        avg_cost_cents: 12000,
        default_retail_cents: 19500,
      },
    });
    expect(createTireRes.statusCode).toBe(201);
    tireItemId = createTireRes.json().inventory_item.id;

    const listLowRes = await app.inject({
      method: 'GET',
      url: '/v1/inventory?is_low_stock=true',
      headers: { cookie: advisorCookie },
    });
    expect(listLowRes.statusCode).toBe(200);
    const lowIds = (listLowRes.json().items as Array<{ id: string }>).map((i) => i.id);
    expect(lowIds).toContain(stockItemBId);
    expect(lowIds).not.toContain(stockItemAId);
    expect(listLowRes.json().summary.low_stock_count).toBeGreaterThanOrEqual(1);

    // Adjust stock item A (-2 -> 8)
    const adjRes = await app.inject({
      method: 'POST',
      url: `/v1/inventory/${stockItemAId}/adjust`,
      headers: { cookie: advisorCookie },
      payload: {
        qty_delta: -2,
        reason: 'Damaged box inspect adjustment',
      },
    });
    expect(adjRes.statusCode).toBe(200);
    expect(Number(adjRes.json().inventory_item.qty_on_hand)).toBe(8);

    // Commit cycle count on item A (counted 6 -> variance -2)
    const ccRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory/cycle-counts',
      headers: { cookie: advisorCookie },
      payload: {
        counts: [{ inventory_item_id: stockItemAId, counted_qty: 6 }],
        reason: 'Morning brake shelf audit',
      },
    });
    expect(ccRes.statusCode).toBe(200);
    expect(Number(ccRes.json().results[0].variance_qty)).toBe(-2);
    expect(Number(ccRes.json().results[0].counted_qty)).toBe(6);

    // PO receiving into item A with weighted moving-average cost
    // Existing: 6 units @ 4000c = 24000c; receive 4 units @ 6500c = 26000c -> 50000c / 10 = 5000c!
    const poRes = await app.inject({
      method: 'POST',
      url: '/v1/purchase-orders',
      headers: { cookie: advisorCookie },
      payload: {
        vendor_id: seed.vendorAId,
        notes: 'Stockroom restock PO',
        lines: [
          {
            sku: 'PAD-V113-CER',
            description: 'Ceramic Front Brake Pad Set',
            qty_ordered: 4,
            unit_cost_cents: 6500,
            core_cost_cents: 0,
          },
        ],
      },
    });
    expect(poRes.statusCode).toBe(201);
    const po = poRes.json().purchase_order;
    const poLineId = poRes.json().lines[0].id;

    const submitPoRes = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${po.id}/submit`,
      headers: { cookie: advisorCookie, 'idempotency-key': `po-sub-v113-${po.id}` },
      payload: {},
    });
    expect(submitPoRes.statusCode).toBe(200);

    const receivePoRes = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${po.id}/receive`,
      headers: { cookie: advisorCookie },
      payload: {
        lines: [
          {
            po_line_id: poLineId,
            qty_received: 4,
            outcome: 'EXACT',
          },
        ],
      },
    });
    expect(receivePoRes.statusCode).toBe(200);

    const afterPoList = await app.inject({
      method: 'GET',
      url: '/v1/inventory?q=PAD-V113-CER',
      headers: { cookie: advisorCookie },
    });
    const refreshedA = afterPoList.json().items.find((i: { id: string }) => i.id === stockItemAId);
    expect(Number(refreshedA.qty_on_hand)).toBe(10);
    expect(refreshedA.avg_cost_cents).toBe(5000);

    const movRes = await app.inject({
      method: 'GET',
      url: `/v1/inventory/movements?inventory_item_id=${stockItemAId}`,
      headers: { cookie: advisorCookie },
    });
    expect(movRes.statusCode).toBe(200);
    const movTypes = (movRes.json().movements as Array<{ movement_type: string }>).map(
      (m) => m.movement_type,
    );
    expect(movTypes).toContain('RECEIVE_PO');
    expect(movTypes).toContain('CYCLE_COUNT');
    expect(movTypes).toContain('ADJUSTMENT');
  });

  it('tracks live RO part reservation, line swap, job/portal decline release, void release, and invoice consume (409 on shortfall)', async () => {
    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 61200,
        concern_summary: 'Brake pads & oil service stock test',
      },
    });
    expect(roRes.statusCode).toBe(201);
    const roId = roRes.json().repair_order.id;

    const job1Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Front Brake Pad Replacement' },
    });
    expect(job1Res.statusCode).toBe(201);
    const job1Id = job1Res.json().job.id;

    // Add 3 of item A -> reserves 3 (on_hand=10, reserved=3, available=7)
    const addLiRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: job1Id,
        line_type: 'PART',
        description: 'Ceramic Front Brake Pad Set',
        sku: 'PAD-V113-CER',
        inventory_item_id: stockItemAId,
        qty: 3,
        unit_cost_cents: 5000,
        unit_price_cents: 9500,
      },
    });
    expect(addLiRes.statusCode).toBe(201);
    const li1Id = addLiRes.json().line_item.id;
    const li1Ver = addLiRes.json().line_item.version;

    // Cycle count below reserved (2 < 3) must fail 409 INSUFFICIENT_STOCK
    const badCcRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory/cycle-counts',
      headers: { cookie: advisorCookie },
      payload: {
        counts: [{ inventory_item_id: stockItemAId, counted_qty: 2 }],
      },
    });
    expect(badCcRes.statusCode).toBe(409);
    expect(badCcRes.json().code).toBe('INSUFFICIENT_STOCK');

    // Swap line item from item A (qty 3) to item B (qty 2), then swap back to item A (qty 2)
    const swapToB = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}/line-items/${li1Id}`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: li1Ver,
        inventory_item_id: stockItemBId,
        qty: 2,
      },
    });
    expect(swapToB.statusCode).toBe(200);
    const li1Ver2 = swapToB.json().line_item.version;

    const swapBackToA = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}/line-items/${li1Id}`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: li1Ver2,
        inventory_item_id: stockItemAId,
        qty: 2,
      },
    });
    expect(swapBackToA.statusCode).toBe(200);

    // Decline job -> releases 2 of item A; re-approve -> reserves 2 of item A again
    const decJob = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}/jobs/${job1Id}`,
      headers: { cookie: advisorCookie },
      payload: { approval_status: 'DECLINED' },
    });
    expect(decJob.statusCode).toBe(200);

    let invCheck = await app.inject({
      method: 'GET',
      url: '/v1/inventory?q=PAD-V113-CER',
      headers: { cookie: advisorCookie },
    });
    expect(
      Number(invCheck.json().items.find((i: { id: string }) => i.id === stockItemAId).qty_reserved),
    ).toBe(0);

    const appJob = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roId}/jobs/${job1Id}`,
      headers: { cookie: advisorCookie },
      payload: { approval_status: 'AUTHORIZED' },
    });
    expect(appJob.statusCode).toBe(200);

    invCheck = await app.inject({
      method: 'GET',
      url: '/v1/inventory?q=PAD-V113-CER',
      headers: { cookie: advisorCookie },
    });
    expect(
      Number(invCheck.json().items.find((i: { id: string }) => i.id === stockItemAId).qty_reserved),
    ).toBe(2);

    // Add second job to test portal decline release
    const job2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Optional Oil Filter Service' },
    });
    const job2Id = job2Res.json().job.id;

    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: job2Id,
        line_type: 'PART',
        description: 'Synthetic Spin-On Oil Filter',
        sku: 'FIL-V113-OIL',
        inventory_item_id: stockItemBId,
        qty: 1,
        unit_cost_cents: 650,
        unit_price_cents: 1600,
      },
    });

    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { revision_reason: 'Initial estimate', send_method: 'PORTAL_LINK' },
    });
    expect(revRes.statusCode).toBe(201);
    const portalToken = revRes.json().portalToken as string;

    const portalAuth = await app.inject({
      method: 'POST',
      url: `/v1/portal/${portalToken}/authorize`,
      payload: {
        authorizer_name: 'Elena Vance',
        authorizer_contact: '+14155550199',
        approved_job_ids: [job1Id],
        declined_job_ids: [job2Id],
        old_parts_return_ack: true,
        signature_svg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><path d="M5 20 L100 20"/></svg>',
        idempotency_key: `portal-auth-v113-${roId}`,
      },
    });
    expect(portalAuth.statusCode).toBe(200);

    // Item B reservation (1) must be released because job2 was declined on portal
    const invBRes = await app.inject({
      method: 'GET',
      url: '/v1/inventory?q=FIL-V113-OIL',
      headers: { cookie: advisorCookie },
    });
    expect(
      Number(invBRes.json().items.find((i: { id: string }) => i.id === stockItemBId).qty_reserved),
    ).toBe(0);

    // Finalize invoice -> RO_CONSUME moves Item A on_hand from 10 -> 8 and reserved 2 -> 0
    const finRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 61205 },
    });
    expect(finRes.statusCode).toBe(201);
    settledInvoiceId = finRes.json().invoice.id;

    invCheck = await app.inject({
      method: 'GET',
      url: '/v1/inventory?q=PAD-V113-CER',
      headers: { cookie: advisorCookie },
    });
    const consumedA = invCheck.json().items.find((i: { id: string }) => i.id === stockItemAId);
    expect(Number(consumedA.qty_on_hand)).toBe(8);
    expect(Number(consumedA.qty_reserved)).toBe(0);

    // Second RO voided releases reservation
    const roVoidRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 61300,
        concern_summary: 'Void reservation release test',
      },
    });
    const roVoidId = roVoidRes.json().repair_order.id;
    const jVoid = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roVoidId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Voidable Job' },
    });
    const voidLiRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roVoidId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: jVoid.json().job.id,
        line_type: 'PART',
        description: 'Ceramic Front Brake Pad Set',
        inventory_item_id: stockItemAId,
        qty: 3,
        unit_cost_cents: 5000,
        unit_price_cents: 9500,
      },
    });
    expect(voidLiRes.statusCode).toBe(201);
    const roVoidGet = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${roVoidId}`,
      headers: { cookie: advisorCookie },
    });
    const voidPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/repair-orders/${roVoidId}`,
      headers: { cookie: advisorCookie },
      payload: {
        expected_version: roVoidGet.json().repair_order.version,
        lane_status: 'VOIDED',
      },
    });
    expect(voidPatch.statusCode).toBe(200);
    invCheck = await app.inject({
      method: 'GET',
      url: '/v1/inventory?q=PAD-V113-CER',
      headers: { cookie: advisorCookie },
    });
    expect(
      Number(invCheck.json().items.find((i: { id: string }) => i.id === stockItemAId).qty_reserved),
    ).toBe(0);
  });

  it('validates DOT TIN registrations, flags aged >=6yr tires, and updates TPMS details', async () => {
    const badRes = await app.inject({
      method: 'POST',
      url: '/v1/tires/dot-registrations',
      headers: { cookie: advisorCookie },
      payload: {
        vehicle_id: seed.vehicleAId,
        position: 'FL',
        dot_tin: 'INVALID',
      },
    });
    expect(badRes.statusCode).toBe(422);
    expect(badRes.json().code).toBe('INVALID_DOT_TIN');

    // Aged week 0417 (2017 -> >= 6 years old)
    const okRes = await app.inject({
      method: 'POST',
      url: '/v1/tires/dot-registrations',
      headers: { cookie: advisorCookie },
      payload: {
        vehicle_id: seed.vehicleAId,
        inventory_item_id: tireItemId,
        position: 'FL',
        dot_tin: 'DOTB902ABCD0417',
        tire_brand: 'Michelin',
        tire_model: 'Defender T+H',
        tire_size: '225/45R17',
        tread_depth_32nds: 9.5,
        mounted_odometer: 61205,
        road_hazard_enrolled: true,
        tpms_relearn_mode: 'OBD_TOOL',
      },
    });
    expect(okRes.statusCode).toBe(201);
    const reg = okRes.json().registration;
    expect(reg.plant_code).toBe('B902ABCD');
    expect(reg.date_code_wwyy).toBe('0417');
    expect(reg.manufactured_year).toBe(2017);
    expect(reg.manufactured_week).toBe(4);
    expect(reg.is_aged_warning).toBe(true);
    expect(reg.tire_age_years).toBeGreaterThanOrEqual(6);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/tires/dot-registrations/${reg.id}`,
      headers: { cookie: advisorCookie },
      payload: {
        tpms_sensor_id: 'TPMS-4F2A8810',
        tpms_reset_notes: 'OBDII relearn complete @ 35 PSI cold',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().registration.tpms_sensor_id).toBe('TPMS-4F2A8810');

    const listRes = await app.inject({
      method: 'GET',
      url: `/v1/tires/dot-registrations?vehicle_id=${seed.vehicleAId}`,
      headers: { cookie: advisorCookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().registrations.length).toBeGreaterThanOrEqual(1);
  });

  it('enforces 428 on LIVE QBO sync without credentials, supports SANDBOX push/pull + canonical ACH provider + idempotency', async () => {
    const statusRes = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/status',
      headers: { cookie: ownerCookie },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().connected).toBe(false);

    const liveFail = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/sync',
      headers: { cookie: ownerCookie, 'idempotency-key': `qbo-live-fail-${Date.now()}` },
      payload: { mode: 'LIVE', entity_types: ['INVOICE', 'PAYMENT'] },
    });
    expect(liveFail.statusCode).toBe(428);
    expect(liveFail.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    const idemKey = `qbo-sync-v113-${Date.now()}`;
    const sandboxSync = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/sync',
      headers: { cookie: ownerCookie, 'idempotency-key': idemKey },
      payload: {
        mode: 'SANDBOX',
        entity_types: ['INVOICE'],
        invoice_ids: [settledInvoiceId],
      },
    });
    expect(sandboxSync.statusCode).toBe(200);
    expect(sandboxSync.json().synced_count).toBe(1);
    expect(sandboxSync.json().records[0].provider).toBe('quickbooks');
    expect(sandboxSync.json().records[0].mode).toBe('SANDBOX');

    // Reusing same Idempotency-Key with different payload -> 409 IDEMPOTENCY_KEY_REUSED
    const reuseRes = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/sync',
      headers: { cookie: ownerCookie, 'idempotency-key': idemKey },
      payload: {
        mode: 'SANDBOX',
        entity_types: ['PAYMENT'],
      },
    });
    expect(reuseRes.statusCode).toBe(409);
    expect(reuseRes.json().code).toBe('IDEMPOTENCY_KEY_REUSED');

    // SANDBOX pull settles an open invoice balance and records canonical payments.provider = 'ACH'
    const pullRes = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/pull',
      headers: { cookie: ownerCookie },
      payload: { mode: 'SANDBOX' },
    });
    expect(pullRes.statusCode).toBe(200);
    expect(pullRes.json().reconciled_invoices).toBeGreaterThanOrEqual(1);
    expect(pullRes.json().recorded_payments).toBeGreaterThanOrEqual(1);

    const payCheck = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const res = await client.query<{ provider: string; tender_type: string; status: string }>(
        `SELECT provider, tender_type, status
         FROM payments
         WHERE idempotency_key LIKE 'qbo-pull:%'
         ORDER BY created_at DESC`,
      );
      return res.rows;
    });
    expect(payCheck.length).toBeGreaterThanOrEqual(1);
    expect(payCheck[0]!.provider).toBe('ACH');
  });

  it('supports Stripe Terminal connection-token/PI/collect (428 in LIVE, SANDBOX settle, and webhook deduplication)', async () => {
    // 1. LIVE connection-token without Stripe creds -> 428
    const liveConnFail = await app.inject({
      method: 'POST',
      url: '/v1/payments/stripe-terminal/connection-token',
      headers: { cookie: advisorCookie },
      payload: { mode: 'LIVE' },
    });
    expect(liveConnFail.statusCode).toBe(428);
    expect(liveConnFail.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    // Configure Stripe integration for webhook signature test
    const fakeStripeSecret = ['sk', 'v113', 'demo', '000011112222'].join('_');
    const putStripe = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/stripe',
      headers: { cookie: ownerCookie },
      payload: {
        account_label: 'Shop A Terminal',
        config: {
          secret_key: fakeStripeSecret,
          publishable_key: ['pk', 'v113', 'demo', '5555'].join('_'),
          webhook_secret: fakeStripeWebhookSecret,
          terminal_location_id: 'tml_sandbox_shopa',
        },
      },
    });
    expect(putStripe.statusCode).toBe(200);

    // Build a quick second finalized invoice for Terminal Tap-to-Pay
    const ro2Res = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 61500,
        concern_summary: 'Wiper blade replacement for Terminal test',
      },
    });
    const ro2Id = ro2Res.json().repair_order.id;
    const jRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Wiper Inspection & Replace' },
    });
    const addLi2 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: jRes.json().job.id,
        line_type: 'REPAIR_LABOR',
        description: 'Wiper service',
        qty: 1,
        billed_hours: 1,
        labor_rate_cents: 4500,
      },
    });
    expect(addLi2.statusCode).toBe(201);
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { revision_reason: 'Estimate', send_method: 'IN_PERSON' },
    });
    expect(revRes.statusCode).toBe(201);
    const manAuth = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/authorizations`,
      headers: { cookie: advisorCookie },
      payload: {
        ro_revision_id: revRes.json().revision.id,
        channel: 'IN_PERSON_SIGN',
        authorizer_name: 'Elena Vance',
        authorizer_contact: '+14155550199',
        authorized_job_ids: [jRes.json().job.id],
        declined_job_ids: [],
      },
    });
    expect(manAuth.statusCode).toBe(201);
    const inv2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 61501 },
    });
    expect(inv2Res.statusCode).toBe(201);
    const inv2 = inv2Res.json().invoice;
    const balanceCents = Number(inv2.balance_due_cents);

    const connRes = await app.inject({
      method: 'POST',
      url: '/v1/payments/stripe-terminal/connection-token',
      headers: { cookie: advisorCookie },
      payload: { mode: 'SANDBOX' },
    });
    expect(connRes.statusCode).toBe(200);
    expect(connRes.json().secret).toContain('pst_sandbox_');

    const piRes = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${inv2.id}/stripe-terminal/payment-intent`,
      headers: { cookie: advisorCookie, 'idempotency-key': `term-pi-${inv2.id}` },
      payload: { amount_cents: balanceCents, mode: 'SANDBOX' },
    });
    expect(piRes.statusCode).toBe(201);
    const piId = piRes.json().payment_intent_id as string;

    const collectRes = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${inv2.id}/stripe-terminal/collect`,
      headers: { cookie: advisorCookie, 'idempotency-key': `term-collect-${inv2.id}` },
      payload: {
        payment_intent_id: piId,
        mode: 'SANDBOX',
        card_last4: '4242',
        auth_code: 'SIM881',
      },
    });
    expect(collectRes.statusCode).toBe(200);
    expect(Number(collectRes.json().invoice.balance_due_cents)).toBe(0);
    expect(collectRes.json().payment.created_by_user_id).toBeTruthy();

    // Deliver signed Stripe payment_intent.succeeded webhook with the SAME piId -> MUST deduplicate via terminal:<pi>
    const webhookBody = JSON.stringify({
      id: `evt_v113_dup_${Date.now()}`,
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: piId,
          amount_received: balanceCents,
          metadata: { invoice_id: inv2.id },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', fakeStripeWebhookSecret)
      .update(`${ts}.${webhookBody}`, 'utf8')
      .digest('hex');

    const whRes = await app.inject({
      method: 'POST',
      url: `/v1/webhooks/stripe/${seed.shopAId}`,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${sig}`,
      },
      payload: webhookBody,
    });
    expect(whRes.statusCode).toBe(200);

    const payRows = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const r = await client.query('SELECT id, amount_cents FROM payments WHERE invoice_id = $1', [
        inv2.id,
      ]);
      return r.rows;
    });
    expect(payRows).toHaveLength(1);
  });

  it('enforces 2-way SMS inbox, STOP opt-out 422 SMS_OPTED_OUT, unread clearing, and START opt-in recovery', async () => {
    const fakeTwilioSid = ['TW_SID', 'V113', '00001234'].join('_');
    const putTwilio = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/twilio',
      headers: { cookie: ownerCookie },
      payload: {
        account_label: 'Shop A SMS',
        config: {
          account_sid: fakeTwilioSid,
          auth_token: fakeTwilioToken,
          from_number: '+14155550100',
        },
      },
    });
    expect(putTwilio.statusCode).toBe(200);

    // Send inbound STOP webhook from Elena Vance (+14155550199)
    const twilioUrl = `/v1/webhooks/twilio/${seed.shopAId}`;
    const stopParams = {
      MessageSid: `SM_V113_STOP_${Date.now()}`,
      From: '+14155550199',
      To: '+14155550100',
      Body: 'STOP',
      SmsStatus: 'received',
    };
    const stopSig = computeTwilioSignature(twilioUrl, stopParams, fakeTwilioToken);
    const stopRes = await app.inject({
      method: 'POST',
      url: twilioUrl,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': stopSig,
      },
      payload: new URLSearchParams(stopParams).toString(),
    });
    expect(stopRes.statusCode).toBe(200);

    // Thread list shows unread_count >= 1 & sms_opt_out=true
    const threadsRes = await app.inject({
      method: 'GET',
      url: '/v1/inbox/threads',
      headers: { cookie: advisorCookie },
    });
    expect(threadsRes.statusCode).toBe(200);
    const elenaThread = (
      threadsRes.json().threads as Array<{
        customer_id: string;
        sms_opt_out: boolean;
        sms_opted_out_at: string | null;
        unread_count: number;
      }>
    ).find((t) => t.customer_id === seed.customerAId);
    expect(elenaThread).toBeTruthy();
    expect(elenaThread!.sms_opt_out).toBe(true);
    expect(elenaThread!.sms_opted_out_at).toBeTruthy();
    expect(elenaThread!.unread_count).toBeGreaterThanOrEqual(1);

    // Outbound SMS via both /v1/messages and /v1/inbox/threads/:customerId/messages -> 422 SMS_OPTED_OUT
    const blockedInboxMsg = await app.inject({
      method: 'POST',
      url: `/v1/inbox/threads/${seed.customerAId}/messages`,
      headers: { cookie: advisorCookie },
      payload: { body: 'Following up on your vehicle', channel: 'SMS', mode: 'SANDBOX' },
    });
    expect(blockedInboxMsg.statusCode).toBe(422);
    expect(blockedInboxMsg.json().code).toBe('SMS_OPTED_OUT');

    const blockedFlatMsg = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { cookie: advisorCookie },
      payload: { customer_id: seed.customerAId, body: 'Update', channel: 'SMS' },
    });
    expect(blockedFlatMsg.statusCode).toBe(422);
    expect(blockedFlatMsg.json().code).toBe('SMS_OPTED_OUT');

    // Mark thread read
    const readRes = await app.inject({
      method: 'POST',
      url: `/v1/inbox/threads/${seed.customerAId}/read`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(readRes.statusCode).toBe(200);

    // Send inbound START webhook -> restores sms_opt_in=true, clears sms_opted_out_at
    const startParams = {
      MessageSid: `SM_V113_START_${Date.now()}`,
      From: '+14155550199',
      To: '+14155550100',
      Body: 'START',
      SmsStatus: 'received',
    };
    const startSig = computeTwilioSignature(twilioUrl, startParams, fakeTwilioToken);
    const startRes = await app.inject({
      method: 'POST',
      url: twilioUrl,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': startSig,
      },
      payload: new URLSearchParams(startParams).toString(),
    });
    expect(startRes.statusCode).toBe(200);

    const okInboxMsg = await app.inject({
      method: 'POST',
      url: `/v1/inbox/threads/${seed.customerAId}/messages`,
      headers: { cookie: advisorCookie },
      payload: {
        body: 'Welcome back! Your vehicle is ready for pickup.',
        channel: 'SMS',
        mode: 'SANDBOX',
      },
    });
    expect(okInboxMsg.statusCode).toBe(201);
    expect(okInboxMsg.json().message.delivery_status).toBe('SENT');

    const detailRes = await app.inject({
      method: 'GET',
      url: `/v1/inbox/threads/${seed.customerAId}`,
      headers: { cookie: advisorCookie },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().customer.sms_opt_out).toBe(false);
    expect(detailRes.json().messages.length).toBeGreaterThanOrEqual(2);
  });

  it('supports paginated >=1000 specs catalog & scheduled NHTSA sync with strict SSRF validation', async () => {
    const specsRes = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/specs?limit=50&offset=0',
      headers: { cookie: advisorCookie },
    });
    expect(specsRes.statusCode).toBe(200);
    expect(specsRes.json().items).toHaveLength(50);
    expect(specsRes.json().total).toBeGreaterThanOrEqual(1000);
    expect(specsRes.json().has_more).toBe(true);

    const ssrfRes = await app.inject({
      method: 'PUT',
      url: '/v1/data-hub/nhtsa/schedule',
      headers: { cookie: advisorCookie },
      payload: {
        feed_url: 'https://169.254.169.254/latest/meta-data',
        interval_minutes: 1440,
        is_enabled: true,
      },
    });
    expect(ssrfRes.statusCode).toBe(400);
    expect(ssrfRes.json().code).toBe('INVALID_FEED_URL');

    const okSchedRes = await app.inject({
      method: 'PUT',
      url: '/v1/data-hub/nhtsa/schedule',
      headers: { cookie: advisorCookie },
      payload: {
        feed_url: 'https://static.nhtsa.gov/odi/ffdd/tsbs/FLAT_TSBS.zip',
        interval_minutes: 720,
        is_enabled: true,
      },
    });
    expect(okSchedRes.statusCode).toBe(200);
    expect(okSchedRes.json().schedule.interval_minutes).toBe(720);

    const listSchedRes = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/nhtsa/schedule',
      headers: { cookie: advisorCookie },
    });
    expect(listSchedRes.statusCode).toBe(200);
    expect(
      (listSchedRes.json().schedules as Array<{ feed_url: string }>).some(
        (s) => s.feed_url === 'https://static.nhtsa.gov/odi/ffdd/tsbs/FLAT_TSBS.zip',
      ),
    ).toBe(true);
  });

  it('enforces cross-tenant RLS, inventory_movements append-only immutability (42501), and om_portal 42501 isolation', async () => {
    const [bMov, bTires, bSync, bInbox] = await Promise.all([
      app.inject({ method: 'GET', url: '/v1/inventory/movements', headers: { cookie: shopBCookie } }),
      app.inject({
        method: 'GET',
        url: '/v1/tires/dot-registrations',
        headers: { cookie: shopBCookie },
      }),
      app.inject({
        method: 'GET',
        url: '/v1/accounting/qbo/status',
        headers: { cookie: shopBCookie },
      }),
      app.inject({ method: 'GET', url: '/v1/inbox/threads', headers: { cookie: shopBCookie } }),
    ]);
    expect(bMov.statusCode).toBe(200);
    expect(bMov.json().movements).toHaveLength(0);
    expect(bTires.statusCode).toBe(200);
    expect(bTires.json().registrations).toHaveLength(0);
    expect(bSync.statusCode).toBe(200);
    expect(bSync.json().records).toHaveLength(0);
    expect(bInbox.statusCode).toBe(200);
    expect(bInbox.json().threads).toHaveLength(0);

    // om_app UPDATE/DELETE on inventory_movements -> 42501
    await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      await expect(
        client.query(`UPDATE inventory_movements SET reason = 'tampered'`),
      ).rejects.toMatchObject({ code: '42501' });
    });
    await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      await expect(client.query(`DELETE FROM inventory_movements`)).rejects.toMatchObject({
        code: '42501',
      });
    });

    // om_portal SELECT on all 4 new 0013 tables -> 42501
    for (const tbl of [
      'inventory_movements',
      'tire_dot_registrations',
      'accounting_sync_records',
      'nhtsa_sync_schedules',
    ]) {
      await expect(portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
