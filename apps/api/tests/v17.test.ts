import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  type SeedResult,
} from '@openmechanic/db';
import { calculateMarketplaceFeeCents } from '@openmechanic/finance';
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

describe('OpenMechanic V1.7 Parts Marketplace, Delivery SLA, Job Intel, Color-Coded Dispatch & RLS', () => {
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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v17-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v17-'));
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

    const nhtsaStub = Object.assign(new NhtsaVehicleProvider(), {
      getSafetyAlerts: async () => ({
        recalls: [],
        tsbSummaries: [],
        vinSpecificRecallVerified: false,
        degraded: false,
      }),
    });

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      nhtsaProvider: nhtsaStub,
      complaintsFetcher: async ({ make, model }) => [
        {
          components: 'SERVICE BRAKES, HYDRAULIC',
          summary: `${make} ${model} premature rear pad wear reported.`,
          crash: false,
          fire: false,
        },
        {
          components: 'SERVICE BRAKES, HYDRAULIC',
          summary: 'Caliper slide pin corrosion causing uneven wear.',
          crash: false,
          fire: false,
        },
      ],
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

  it('searches local marketplace branches by Haversine distance & interchange tier, places concurrent idempotent POs with exact BigInt fees, tracks SLA, and enforces verified reviews', async () => {
    const branchesRes = await app.inject({
      method: 'GET',
      url: '/v1/marketplace/branches',
      headers: { cookie: shopACookie },
    });
    expect(branchesRes.statusCode).toBe(200);
    const branches = branchesRes.json().branches;
    expect(branches.length).toBeGreaterThanOrEqual(4);

    // Search marketplace with normalized OEM/interchange lookup
    const searchRes = await app.inject({
      method: 'GET',
      url: '/v1/marketplace/search?q=13514783&max_radius_miles=50',
      headers: { cookie: shopACookie },
    });
    expect(searchRes.statusCode).toBe(200);
    const search = searchRes.json();
    expect(search.shop_coordinates.latitude).toBeCloseTo(38.0757, 2);
    expect(search.items.length).toBeGreaterThanOrEqual(1);
    const offer = search.items[0];
    expect(offer.distance_miles).not.toBeNull();
    expect(offer.sell_price_cents).toBeGreaterThan(0);

    // Create a custom branch + interchange item via API
    const createBranchRes = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/branches',
      headers: { cookie: shopACookie },
      payload: {
        vendor_id: seed.vendorAId,
        branch_code: 'NOV-TEST-1',
        branch_name: 'Novato Test Parts Depot',
        latitude: 38.081,
        longitude: -122.54,
        delivery_radius_miles: 30,
        hotshot_eta_minutes: 35,
        cutoff_time_local: '16:30:00',
        marketplace_commission_bps: 300,
      },
    });
    expect(createBranchRes.statusCode).toBe(201);
    const testBranch = createBranchRes.json().branch;

    const createIcRes = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/interchange',
      headers: { cookie: shopACookie },
      payload: {
        oem_part_number: '1920-V17-ALT',
        interchange_sku: 'ALT-9901',
        brand: 'Denso',
        brand_tier: 'OE_EQUIVALENT',
        source_type: 'SHOP_UPLOAD',
      },
    });
    expect(createIcRes.statusCode).toBe(201);

    // Concurrent idempotent marketplace PO submission (must produce only 1 PO; exclude core_cost_cents from commission)
    const orderPayload = {
      vendor_id: seed.vendorAId,
      supplier_branch_id: testBranch.id,
      ro_id: seed.shopARoIds[0],
      delivery_method: 'HOTSHOT_VAN',
      auto_submit: true,
      lines: [
        {
          sku: 'ALT-9901',
          brand: 'Denso',
          description: 'Denso 160A Alternator',
          qty_ordered: 2,
          unit_cost_cents: 15000,
          core_cost_cents: 5000, // $50 core per unit must be excluded from 300 bps fee!
        },
      ],
    };

    const [ord1, ord2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/marketplace/orders',
        headers: { cookie: shopACookie, 'idempotency-key': 'mkt-race-key-1' },
        payload: orderPayload,
      }),
      app.inject({
        method: 'POST',
        url: '/v1/marketplace/orders',
        headers: { cookie: shopACookie, 'idempotency-key': 'mkt-race-key-1' },
        payload: orderPayload,
      }),
    ]);

    const statuses = [ord1.statusCode, ord2.statusCode].sort();
    expect(statuses).toEqual([200, 201]);
    const po1 = ord1.json().purchase_order;
    const po2 = ord2.json().purchase_order;
    expect(po1.id).toBe(po2.id);

    // Verify BigInt fee: 2 * 15000 = 30000 cents * 300 bps = 900 cents (cores excluded)
    const expectedFee = Number(
      calculateMarketplaceFeeCents({ partsSubtotalCents: 30000n, commissionBps: 300 }),
    );
    expect(expectedFee).toBe(900);
    expect(po1.estimated_marketplace_fee_cents).toBe(900);

    // Reusing same key with different payload returns 409
    const mismatchRes = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/orders',
      headers: { cookie: shopACookie, 'idempotency-key': 'mkt-race-key-1' },
      payload: {
        ...orderPayload,
        lines: [{ ...orderPayload.lines[0], qty_ordered: 3 }],
      },
    });
    expect(mismatchRes.statusCode).toBe(409);

    // Review on SUBMITTED (unfulfilled) PO fails 422 PO_NOT_FULFILLED
    const prematureReview = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/reviews',
      headers: { cookie: shopACookie },
      payload: { purchase_order_id: po1.id, rating: 5, fitment_ok: true, delivery_on_time: true },
    });
    expect(prematureReview.statusCode).toBe(422);

    // Invalid timeline on PATCH delivery fails 400
    const orderedMs = Date.parse(po1.ordered_at);
    const badTimeline = await app.inject({
      method: 'PATCH',
      url: `/v1/purchase-orders/${po1.id}/delivery`,
      headers: { cookie: shopACookie },
      payload: {
        dispatched_at: new Date(orderedMs + 60_000).toISOString(),
        delivered_at: new Date(orderedMs + 10_000).toISOString(),
      },
    });
    expect(badTimeline.statusCode).toBe(400);

    // Valid delivery dispatch update
    const goodDelivery = await app.inject({
      method: 'PATCH',
      url: `/v1/purchase-orders/${po1.id}/delivery`,
      headers: { cookie: shopACookie },
      payload: {
        tracking_number: 'VAN-402',
        dispatched_at: new Date(orderedMs + 60_000).toISOString(),
      },
    });
    expect(goodDelivery.statusCode).toBe(200);
    expect(goodDelivery.json().delivery.tracking_number).toBe('VAN-402');
    expect(goodDelivery.json().purchase_order.tracking_number).toBe('VAN-402');
    expect(goodDelivery.json().lines.length).toBeGreaterThanOrEqual(1);

    const getDeliveryRes = await app.inject({
      method: 'GET',
      url: `/v1/purchase-orders/${po1.id}/delivery`,
      headers: { cookie: shopACookie },
    });
    expect(getDeliveryRes.statusCode).toBe(200);
    expect(getDeliveryRes.json().purchase_order.tracking_number).toBe('VAN-402');
    expect(getDeliveryRes.json().lines.length).toBeGreaterThanOrEqual(1);

    // Receive 1 unit good + 1 unit DAMAGED_RMA -> net kept = 1 * 15000 = 15000 -> fee recomputed to 450 cents!
    const lineId = ord1.json().lines[0].id as string;
    const receiveRes = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${po1.id}/receive`,
      headers: { cookie: shopACookie },
      payload: {
        lines: [
          {
            po_line_id: lineId,
            qty_received: 1,
            outcome: 'DAMAGED_RMA',
            rma_reason: 'Cracked pulley housing in transit',
          },
        ],
      },
    });
    expect(receiveRes.statusCode).toBe(200);
    expect(receiveRes.json().purchase_order.estimated_marketplace_fee_cents).toBe(450);

    // Now review succeeds 201, duplicate fails 409
    const revOk = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/reviews',
      headers: { cookie: shopACookie },
      payload: {
        purchase_order_id: po1.id,
        rating: 4,
        fitment_ok: true,
        delivery_on_time: true,
        comeback_flag: false,
        comment: 'Fast hotshot delivery; 1 housing cracked and RMA credited cleanly.',
      },
    });
    expect(revOk.statusCode).toBe(201);

    const revDup = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/reviews',
      headers: { cookie: shopACookie },
      payload: { purchase_order_id: po1.id, rating: 5, fitment_ok: true, delivery_on_time: true },
    });
    expect(revDup.statusCode).toBe(409);

    const scorecardsRes = await app.inject({
      method: 'GET',
      url: '/v1/marketplace/suppliers/scorecards',
      headers: { cookie: shopACookie },
    });
    expect(scorecardsRes.statusCode).toBe(200);
    const sc = scorecardsRes.json().scorecards.find(
      (s: { vendor_id: string }) => s.vendor_id === seed.vendorAId,
    );
    expect(sc).toBeDefined();
    expect(sc.review_count).toBeGreaterThanOrEqual(1);
    expect(sc.total_estimated_marketplace_fee_cents).toBeGreaterThanOrEqual(450);
  });

  it('hydrates /v1/dispatch parts_eta_summary + dispatch_stage and /v1/bay/queue parts_eta + BACKORDERED status', async () => {
    const dispatchRes = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: shopACookie },
    });
    expect(dispatchRes.statusCode).toBe(200);
    const cards = dispatchRes.json().cards;
    expect(cards.length).toBeGreaterThanOrEqual(4);
    expect(cards.some((c: { dispatch_stage: string }) => c.dispatch_stage === 'WAITING_PARTS')).toBe(
      true,
    );
    expect(
      cards.some(
        (c: { parts_eta_summary: { sla_status: string } }) =>
          c.parts_eta_summary.sla_status === 'LATE' ||
          c.parts_eta_summary.sla_status === 'ON_TRACK',
      ),
    ).toBe(true);

    // Create a backordered PO line on an open RO and verify BACKORDERED surfaces on dispatch & bay/queue
    const createBackorderPo = await app.inject({
      method: 'POST',
      url: '/v1/marketplace/orders',
      headers: { cookie: shopACookie, 'idempotency-key': 'mkt-backorder-test-1' },
      payload: {
        vendor_id: seed.vendorAId,
        ro_id: seed.shopARoIds[1],
        auto_submit: true,
        lines: [
          {
            sku: 'BO-KIT-99',
            description: 'Backordered Axle Seal Kit',
            qty_ordered: 1,
            unit_cost_cents: 4500,
          },
        ],
      },
    });
    expect(createBackorderPo.statusCode).toBe(201);
    const boPoId = createBackorderPo.json().purchase_order.id as string;
    const boLineId = createBackorderPo.json().lines[0].id as string;

    const boReceiveRes = await app.inject({
      method: 'POST',
      url: `/v1/purchase-orders/${boPoId}/receive`,
      headers: { cookie: shopACookie },
      payload: { lines: [{ po_line_id: boLineId, qty_received: 0, outcome: 'BACKORDER' }] },
    });
    expect(boReceiveRes.statusCode).toBe(200);

    const dispatchAfter = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: shopACookie },
    });
    const boCard = dispatchAfter.json().cards.find(
      (c: { id: string }) => c.id === seed.shopARoIds[1],
    );
    expect(boCard.dispatch_stage).toBe('WAITING_PARTS');
    expect(boCard.parts_eta_summary.sla_status).toBe('BACKORDERED');

    const bayRes = await app.inject({
      method: 'GET',
      url: '/v1/bay/queue',
      headers: { cookie: shopACookie },
    });
    expect(bayRes.statusCode).toBe(200);
    const bayBoCard = bayRes.json().queue.find(
      (q: { ro_id: string }) => q.ro_id === seed.shopARoIds[1],
    );
    if (bayBoCard) {
      expect(bayBoCard.parts_readiness).toBe('BACKORDERED');
    }
  });

  it('serves Job Intelligence playbooks, SAE J2012 classification, historical labor percentiles, NHTSA complaint clusters, and enforces IP/RLS guards', async () => {
    const lookupRes = await app.inject({
      method: 'GET',
      url: `/v1/job-intel/lookup?ro_id=${encodeURIComponent(seed.fiftyLineRoId)}&dtc=P0420&q=brake`,
      headers: { cookie: shopACookie },
    });
    expect(lookupRes.statusCode).toBe(200);
    const intel = lookupRes.json();
    expect(intel.dtc_classifications[0].code).toBe('P0420');
    expect(intel.dtc_classifications[0].is_generic).toBe(true);
    expect(intel.dtc_classification.code).toBe('P0420');
    expect(intel.playbooks.length).toBeGreaterThanOrEqual(1);
    expect(intel.nhtsa.complaint_clusters.length).toBeGreaterThanOrEqual(1);
    expect(intel.nhtsa.complaint_clusters[0].count).toBe(2);
    expect(intel.nhtsa_signals.complaint_clusters[0].count).toBe(2);

    // Reject COMMUNITY_CC_BY_SA without attribution
    const noAttrRes = await app.inject({
      method: 'POST',
      url: '/v1/job-intel/playbooks',
      headers: { cookie: shopACookie },
      payload: {
        job_keyword: 'alternator',
        title: 'Community Alternator Check',
        source_type: 'COMMUNITY_CC_BY_SA',
      },
    });
    expect(noAttrRes.statusCode).toBe(400);

    // Reject OEM-specific P1456 without make
    const oemNoMakeRes = await app.inject({
      method: 'POST',
      url: '/v1/job-intel/playbooks',
      headers: { cookie: shopACookie },
      payload: {
        dtc_code: 'P1456',
        job_keyword: 'evap',
        title: 'EVAP Purge Valve Check',
        source_type: 'SHOP_AUTHORED',
      },
    });
    expect(oemNoMakeRes.statusCode).toBe(400);

    // Valid SHOP_AUTHORED playbook + verify
    const createPbRes = await app.inject({
      method: 'POST',
      url: '/v1/job-intel/playbooks',
      headers: { cookie: shopACookie },
      payload: {
        make: 'Honda',
        model: 'Accord',
        year_from: 2018,
        year_to: 2022,
        dtc_code: 'P1456',
        job_keyword: 'evap leak',
        title: 'Honda EVAP Purge & Gas Cap Seal Check',
        likely_causes_jsonb: ['Fuel filler cap seal cracked', 'EVAP canister vent valve stuck'],
        pre_bid_gotchas: ['Order genuine Honda O-ring with vent valve'],
        companion_parts_jsonb: [{ description: 'EVAP Vent Valve O-Ring', qty: 1 }],
        tech_steps_jsonb: ['Smoke test EVAP system at 1 PSI'],
        typical_hours: 1.2,
        source_type: 'SHOP_AUTHORED',
      },
    });
    expect(createPbRes.statusCode).toBe(201);
    const pbId = createPbRes.json().playbook.id as string;

    const verifyRes = await app.inject({
      method: 'POST',
      url: `/v1/job-intel/playbooks/${pbId}/verify`,
      headers: { cookie: shopACookie },
      payload: {
        confirmed_hours: 1.4,
        add_gotcha: 'Check corroded two-way bypass solenoid connector',
      },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().playbook.verified_count).toBe(1);
    expect(verifyRes.json().playbook.typical_hours).toBe(1.4);
    expect(verifyRes.json().playbook.pre_bid_gotchas).toContain(
      'Check corroded two-way bypass solenoid connector',
    );

    // Cross-tenant RLS isolation as Shop B
    const shopBBranches = await app.inject({
      method: 'GET',
      url: '/v1/marketplace/branches',
      headers: { cookie: shopBCookie },
    });
    expect(shopBBranches.statusCode).toBe(200);
    expect(shopBBranches.json().branches).toHaveLength(0);

    const shopBPlaybooks = await app.inject({
      method: 'GET',
      url: '/v1/job-intel/playbooks',
      headers: { cookie: shopBCookie },
    });
    expect(shopBPlaybooks.statusCode).toBe(200);
    expect(shopBPlaybooks.json().playbooks).toHaveLength(0);

    const shopBCrossVerify = await app.inject({
      method: 'POST',
      url: `/v1/job-intel/playbooks/${pbId}/verify`,
      headers: { cookie: shopBCookie },
      payload: {},
    });
    expect(shopBCrossVerify.statusCode).toBe(404);

    // Direct SQL SELECT on all 4 V1.7 tables as om_portal must fail (42501)
    for (const tbl of [
      'supplier_branches',
      'part_interchange_codes',
      'supplier_part_reviews',
      'job_intel_playbooks',
    ]) {
      let code = '';
      try {
        await portalPool.query(`SELECT count(*) FROM ${tbl}`);
      } catch (err) {
        code = (err as { code?: string }).code ?? '';
      }
      expect(code).toBe('42501');
    }
  });
});
