import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  EnterpriseRollupResponseSchema,
  EnterpriseSourceStockItemDtoSchema,
  InterShopTransferDtoSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  seedV123MultiShopDemo,
  withTenantTx,
  type SeedResult,
  type SeedV123MultiShopDemoResult,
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

describe('OpenMechanic V1.23 Multi-Location Owner Rollup & Inter-Shop Transfers', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let v123: SeedV123MultiShopDemoResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerOrgACookie = '';
  let ownerShopBCookie = '';
  let advisorCookie = '';
  let partsCookie = '';
  let techCookie = '';
  let bookkeeperCookie = '';

  let srcSharedPadId = '';
  let srcNewSkuId = '';
  let srcLowStockId = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v123-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v123-'));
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
    v123 = await seedV123MultiShopDemo(adminPool, seed);

    const bookkeeperId = randomUUID();
    const passHash = hashPasswordScrypt('demo1234');

    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const roleRes = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'BOOKKEEPER' LIMIT 1`,
      );
      await client.query(
        `INSERT INTO users (id, organization_id, shop_id, email, password_hash, full_name, is_active)
         VALUES ($1, $2, $3, 'bookkeeper-v123@shopa.local', $4, 'Shop A Bookkeeper', true)`,
        [bookkeeperId, seed.orgAId, seed.shopAId, passHash],
      );
      await client.query(
        `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [seed.shopAId, bookkeeperId, roleRes.rows[0]!.id],
      );

      // Seed Shop A source inventory for weighted-average merge, new SKU creation, and insufficient-stock tests
      srcSharedPadId = (
        await client.query<{ id: string }>(
          `INSERT INTO inventory_items (
             shop_id, sku, brand, description, bin_location,
             qty_on_hand, qty_reserved, reorder_point, avg_cost_cents, default_retail_cents
           ) VALUES ($1, 'ACD-17D1363CH', 'ACDelco Gold', 'ACDelco Gold Ceramic Front Brake Pad Set', 'A-101', '8.0000', '1.0000', '2.0000', 6000, 9800)
           ON CONFLICT (shop_id, sku) DO UPDATE
           SET qty_on_hand = '8.0000',
               qty_reserved = '1.0000',
               avg_cost_cents = 6000
           RETURNING id`,
          [seed.shopAId],
        )
      ).rows[0]!.id;

      srcNewSkuId = (
        await client.query<{ id: string }>(
          `INSERT INTO inventory_items (
             shop_id, sku, brand, description, bin_location,
             qty_on_hand, qty_reserved, reorder_point, avg_cost_cents, default_retail_cents
           ) VALUES ($1, 'V123-BRANCH-NEW', 'OEM', 'Front Hub Bearing Assembly', 'A-204', '6.0000', '0.0000', '1.0000', 3000, 6800)
           RETURNING id`,
          [seed.shopAId],
        )
      ).rows[0]!.id;

      srcLowStockId = (
        await client.query<{ id: string }>(
          `INSERT INTO inventory_items (
             shop_id, sku, brand, description, bin_location,
             qty_on_hand, qty_reserved, reorder_point, avg_cost_cents, default_retail_cents
           ) VALUES ($1, 'V123-LOW-STOCK', 'OEM', 'Limited Belt Tensioner', 'A-309', '3.0000', '2.0000', '1.0000', 2500, 5500)
           RETURNING id`,
          [seed.shopAId],
        )
      ).rows[0]!.id;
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

    ownerOrgACookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    ownerShopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    partsCookie = await loginAs('parts@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    bookkeeperCookie = await loginAs('bookkeeper-v123@shopa.local', 'demo1234', seed.shopAId);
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

  it('computes org-scoped rollup KPIs across Shop A & Petaluma Branch, isolates multiShopOwner orgA vs orgB, enforces RBAC, and neutralizes CSV formulas', async () => {
    // 1. multiShopOwner signed into orgA gets ONLY Shop A & Petaluma Branch (never Shop B in orgB)
    const rollupRes = await app.inject({
      method: 'GET',
      url: '/v1/enterprise/rollup',
      headers: { cookie: ownerOrgACookie },
    });
    expect(rollupRes.statusCode).toBe(200);
    const rollup = EnterpriseRollupResponseSchema.parse(rollupRes.json());
    expect(rollup.organization_id).toBe(seed.orgAId);
    expect(rollup.consolidated.shop_count).toBe(2);

    const shopIds = rollup.shops.map((s) => s.shop_id);
    expect(shopIds).toContain(seed.shopAId);
    expect(shopIds).toContain(v123.shopA2Id);
    expect(shopIds).not.toContain(seed.shopBId);
    expect(rollup.authorized_shops.map((s) => s.shop_id)).not.toContain(seed.shopBId);

    const petaluma = rollup.shops.find((s) => s.shop_id === v123.shopA2Id)!;
    expect(petaluma.shop_name).toBe('Petaluma Branch');
    expect(petaluma.closed_invoice_count).toBeGreaterThanOrEqual(1);
    expect(petaluma.invoiced_total_cents).toBeGreaterThanOrEqual(48_950);
    expect(petaluma.open_wip_count).toBeGreaterThanOrEqual(1);
    expect(petaluma.aro_cents).toBeGreaterThan(0);

    // 2. Scoped by shop_id within orgA succeeds
    const scopedRes = await app.inject({
      method: 'GET',
      url: `/v1/enterprise/rollup?shop_id=${v123.shopA2Id}`,
      headers: { cookie: ownerOrgACookie },
    });
    expect(scopedRes.statusCode).toBe(200);
    const scoped = EnterpriseRollupResponseSchema.parse(scopedRes.json());
    expect(scoped.shops).toHaveLength(1);
    expect(scoped.shops[0]!.shop_id).toBe(v123.shopA2Id);

    // 3. Cross-org shop_id or organization_id -> 403 CROSS_ORG_FORBIDDEN even for multiShopOwner
    const crossShopRes = await app.inject({
      method: 'GET',
      url: `/v1/enterprise/rollup?shop_id=${seed.shopBId}`,
      headers: { cookie: ownerOrgACookie },
    });
    expect(crossShopRes.statusCode).toBe(403);
    expect(crossShopRes.json().code).toBe('CROSS_ORG_FORBIDDEN');

    const crossOrgParam = await app.inject({
      method: 'GET',
      url: `/v1/enterprise/rollup?organization_id=${seed.orgBId}`,
      headers: { cookie: ownerOrgACookie },
    });
    expect(crossOrgParam.statusCode).toBe(403);
    expect(crossOrgParam.json().code).toBe('CROSS_ORG_FORBIDDEN');

    // 4. Role checks: TECH & SERVICE_ADVISOR -> 403 on rollup; TECH -> 403 on all enterprise endpoints; BOOKKEEPER -> 200 rollup
    for (const url of [
      '/v1/enterprise/rollup',
      '/v1/enterprise/transfers',
      `/v1/enterprise/source-stock?shop_id=${seed.shopAId}`,
    ]) {
      const techBlocked = await app.inject({
        method: 'GET',
        url,
        headers: { cookie: techCookie },
      });
      expect(techBlocked.statusCode).toBe(403);
    }

    const advisorRollup = await app.inject({
      method: 'GET',
      url: '/v1/enterprise/rollup',
      headers: { cookie: advisorCookie },
    });
    expect(advisorRollup.statusCode).toBe(403);

    const bookkeeperRollup = await app.inject({
      method: 'GET',
      url: '/v1/enterprise/rollup',
      headers: { cookie: bookkeeperCookie },
    });
    expect(bookkeeperRollup.statusCode).toBe(200);

    // 5. CSV export with OWASP formula-injection neutralization
    await withTenantTx(adminPool, v123.shopA2Id, seed.multiShopOwnerId, async (client) => {
      await client.query(`UPDATE shops SET name = '=SUM(1+1)' WHERE id = $1`, [v123.shopA2Id]);
    });
    try {
      const csvRes = await app.inject({
        method: 'GET',
        url: '/v1/enterprise/rollup?format=csv',
        headers: { cookie: ownerOrgACookie },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.body).toContain("'=SUM(1+1)");
      expect(csvRes.body).not.toContain(',=SUM(1+1),');
    } finally {
      await withTenantTx(adminPool, v123.shopA2Id, seed.multiShopOwnerId, async (client) => {
        await client.query(`UPDATE shops SET name = 'Petaluma Branch' WHERE id = $1`, [v123.shopA2Id]);
      });
    }
  });

  it('executes atomic inter-shop transfer lifecycle (Create -> Approve -> Ship -> Receive), stockroom conservation, weighted avg cost & cancel guards', async () => {
    // 1. Source stock lookup + cross-org block
    const stockRes = await app.inject({
      method: 'GET',
      url: `/v1/enterprise/source-stock?shop_id=${seed.shopAId}`,
      headers: { cookie: advisorCookie },
    });
    expect(stockRes.statusCode).toBe(200);
    const items = (stockRes.json().items as unknown[]).map((x) =>
      EnterpriseSourceStockItemDtoSchema.parse(x),
    );
    const sharedItem = items.find((i) => i.id === srcSharedPadId)!;
    expect(sharedItem.qty_on_hand).toBe(8);
    expect(sharedItem.qty_reserved).toBe(1);
    expect(sharedItem.qty_available).toBe(7);

    const foreignStock = await app.inject({
      method: 'GET',
      url: `/v1/enterprise/source-stock?shop_id=${seed.shopBId}`,
      headers: { cookie: ownerOrgACookie },
    });
    expect(foreignStock.statusCode).toBe(403);
    expect(foreignStock.json().code).toBe('CROSS_ORG_FORBIDDEN');

    // 2. Reject same-shop, cross-org, bookkeeper create, and insufficient-stock create
    const sameShop = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: partsCookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: seed.shopAId,
        lines: [{ source_stock_item_id: srcSharedPadId, qty_requested: 1 }],
      },
    });
    expect(sameShop.statusCode).toBe(400);

    const crossOrgTransfer = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: ownerOrgACookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: seed.shopBId,
        lines: [{ source_stock_item_id: srcSharedPadId, qty_requested: 1 }],
      },
    });
    expect(crossOrgTransfer.statusCode).toBe(403);
    expect(crossOrgTransfer.json().code).toBe('CROSS_ORG_FORBIDDEN');

    const bookkeeperCreate = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: bookkeeperCookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: v123.shopA2Id,
        lines: [{ source_stock_item_id: srcSharedPadId, qty_requested: 1 }],
      },
    });
    expect(bookkeeperCreate.statusCode).toBe(403);

    const overCreate = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: partsCookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: v123.shopA2Id,
        lines: [{ source_stock_item_id: srcLowStockId, qty_requested: 2 }], // only 1 available (3 - 2 reserved)
      },
    });
    expect(overCreate.statusCode).toBe(409);
    expect(overCreate.json().code).toBe('INSUFFICIENT_STOCK');

    // 3. Create valid multi-line transfer as SERVICE_ADVISOR (1 existing dest SKU + 1 brand-new dest SKU)
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: advisorCookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: v123.shopA2Id,
        notes: 'Urgent brake & hub restock for Petaluma',
        lines: [
          { source_stock_item_id: srcSharedPadId, qty_requested: 2 },
          { source_stock_item_id: srcNewSkuId, qty_requested: 3 },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = InterShopTransferDtoSchema.parse(createRes.json().transfer);
    expect(created.status).toBe('REQUESTED');
    expect(created.total_cost_cents).toBe(2 * 6000 + 3 * 3000);

    // 4. SERVICE_ADVISOR & BOOKKEEPER cannot approve/ship/receive/cancel; cannot skip Approve -> Ship
    const advisorApprove = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/approve`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(advisorApprove.statusCode).toBe(403);

    const shipBeforeApprove = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/ship`,
      headers: { cookie: partsCookie },
      payload: {},
    });
    expect(shipBeforeApprove.statusCode).toBe(409);

    // 5. Approve -> Ship (atomic stockroom decrement & TRANSFER_OUT movements)
    const approveRes = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/approve`,
      headers: { cookie: partsCookie },
      payload: {},
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().transfer.status).toBe('APPROVED');

    const shipRes = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/ship`,
      headers: { cookie: partsCookie },
      payload: {},
    });
    expect(shipRes.statusCode).toBe(200);
    const shipped = InterShopTransferDtoSchema.parse(shipRes.json().transfer);
    expect(shipped.status).toBe('IN_TRANSIT');

    // Verify Shop A qty decremented & immutable TRANSFER_OUT movements recorded
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const qRes = await client.query<{ sku: string; qty_on_hand: string }>(
        `SELECT sku, qty_on_hand FROM inventory_items WHERE id = ANY($1::uuid[])`,
        [[srcSharedPadId, srcNewSkuId]],
      );
      const bySku = new Map(qRes.rows.map((r) => [r.sku, Number(r.qty_on_hand)]));
      expect(bySku.get('ACD-17D1363CH')).toBe(6); // 8 - 2
      expect(bySku.get('V123-BRANCH-NEW')).toBe(3); // 6 - 3

      const movRes = await client.query<{ movement_type: string; qty_delta: string }>(
        `SELECT movement_type, qty_delta FROM inventory_movements
         WHERE shop_id = $1 AND movement_type = 'TRANSFER_OUT' AND inventory_item_id = ANY($2::uuid[])`,
        [seed.shopAId, [srcSharedPadId, srcNewSkuId]],
      );
      expect(movRes.rows).toHaveLength(2);
    });

    // 6. Cancel blocked while IN_TRANSIT (409 TRANSFER_ALREADY_IN_TRANSIT)
    const cancelInTransit = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/cancel`,
      headers: { cookie: partsCookie },
      payload: { reason: 'Too late' },
    });
    expect(cancelInTransit.statusCode).toBe(409);
    expect(cancelInTransit.json().code).toBe('TRANSFER_ALREADY_IN_TRANSIT');

    // 7. Receive overrun blocked (422 RECEIVED_EXCEEDS_SHIPPED)
    const sharedLine = shipped.lines.find((l) => l.sku === 'ACD-17D1363CH')!;
    const newSkuLine = shipped.lines.find((l) => l.sku === 'V123-BRANCH-NEW')!;
    const overReceive = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/receive`,
      headers: { cookie: partsCookie },
      payload: {
        lines: [{ line_id: sharedLine.id, qty_received: 5 }],
      },
    });
    expect(overReceive.statusCode).toBe(422);
    expect(overReceive.json().code).toBe('RECEIVED_EXCEEDS_SHIPPED');

    // 8. Receive exact quantities -> weighted avg cost & new SKU upsert & TRANSFER_IN movements
    const receiveRes = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${created.id}/receive`,
      headers: { cookie: partsCookie },
      payload: {
        lines: [
          { line_id: sharedLine.id, qty_received: 2 },
          { line_id: newSkuLine.id, qty_received: 3, destination_bin_location: 'P-NEW-1' },
        ],
      },
    });
    expect(receiveRes.statusCode).toBe(200);
    const received = InterShopTransferDtoSchema.parse(receiveRes.json().transfer);
    expect(received.status).toBe('RECEIVED');
    for (const line of received.lines) {
      expect(line.destination_stock_item_id).toBeTruthy();
    }

    // Verify exact stock conservation & weighted avg cost on Shop A2:
    // Existing ACD-17D1363CH at Shop A2 was 2.0000 @ 4600c; received 2.0000 @ 6000c => 4.0000 @ 5300c!
    // Total stockroom conservation across Shop A + Shop A2:
    // ACD-17D1363CH before = 8 + 2 = 10; after = 6 + 4 = 10 (delta 0)
    // V123-BRANCH-NEW before = 6 + 0 = 6; after = 3 + 3 = 6 (delta 0)
    await withTenantTx(adminPool, v123.shopA2Id, seed.multiShopOwnerId, async (client) => {
      const destRes = await client.query<{
        sku: string;
        qty_on_hand: string;
        avg_cost_cents: string;
        bin_location: string | null;
      }>(
        `SELECT sku, qty_on_hand, avg_cost_cents, bin_location
         FROM inventory_items
         WHERE shop_id = $1 AND sku = ANY($2::text[])`,
        [v123.shopA2Id, ['ACD-17D1363CH', 'V123-BRANCH-NEW']],
      );
      const bySku = new Map(destRes.rows.map((r) => [r.sku, r]));
      const pads = bySku.get('ACD-17D1363CH')!;
      expect(Number(pads.qty_on_hand)).toBe(4);
      expect(Number(pads.avg_cost_cents)).toBe(5300);

      const newSku = bySku.get('V123-BRANCH-NEW')!;
      expect(Number(newSku.qty_on_hand)).toBe(3);
      expect(Number(newSku.avg_cost_cents)).toBe(3000);
      expect(newSku.bin_location).toBe('P-NEW-1');

      const movRes = await client.query<{ movement_type: string }>(
        `SELECT movement_type FROM inventory_movements
         WHERE shop_id = $1 AND movement_type = 'TRANSFER_IN'`,
        [v123.shopA2Id],
      );
      expect(movRes.rows.length).toBeGreaterThanOrEqual(2);
    });

    // 9. Create + Cancel while REQUESTED -> 200 CANCELLED
    const cancelCreate = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: partsCookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: v123.shopA2Id,
        lines: [{ source_stock_item_id: srcLowStockId, qty_requested: 1 }],
      },
    });
    expect(cancelCreate.statusCode).toBe(201);
    const cancelId = cancelCreate.json().transfer.id as string;

    const cancelOk = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${cancelId}/cancel`,
      headers: { cookie: partsCookie },
      payload: { reason: 'Customer sourced locally' },
    });
    expect(cancelOk.statusCode).toBe(200);
    expect(cancelOk.json().transfer.status).toBe('CANCELLED');
    expect(cancelOk.json().transfer.cancel_reason).toBe('Customer sourced locally');
  });

  it('handles zero-qty receive safely without inventory movement, isolates Shop B from Org A transfers, and rejects om_portal with 42501', async () => {
    // 1. Create -> Approve -> Ship -> Receive with qty_received = 0
    const cr = await app.inject({
      method: 'POST',
      url: '/v1/enterprise/transfers',
      headers: { cookie: partsCookie },
      payload: {
        from_shop_id: seed.shopAId,
        to_shop_id: v123.shopA2Id,
        lines: [{ source_stock_item_id: srcLowStockId, qty_requested: 1 }],
      },
    });
    expect(cr.statusCode).toBe(201);
    const tId = cr.json().transfer.id as string;
    const lId = cr.json().transfer.lines[0].id as string;

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/enterprise/transfers/${tId}/approve`,
          headers: { cookie: partsCookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/enterprise/transfers/${tId}/ship`,
          headers: { cookie: partsCookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(200);

    const zeroRec = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${tId}/receive`,
      headers: { cookie: partsCookie },
      payload: { lines: [{ line_id: lId, qty_received: 0 }] },
    });
    expect(zeroRec.statusCode).toBe(200);
    expect(zeroRec.json().transfer.status).toBe('RECEIVED');
    expect(zeroRec.json().transfer.lines[0].qty_received_micro).toBe(0);
    expect(zeroRec.json().transfer.lines[0].destination_stock_item_id).toBeNull();

    await withTenantTx(adminPool, v123.shopA2Id, seed.multiShopOwnerId, async (client) => {
      const checkMissing = await client.query<{ id: string }>(
        `SELECT id FROM inventory_items WHERE shop_id = $1 AND sku = 'V123-LOW-STOCK'`,
        [v123.shopA2Id],
      );
      expect(checkMissing.rows).toHaveLength(0);
    });

    // 2. Shop B session (even multiShopOwner switched into Shop B) never sees Org A transfers
    const shopBTransfers = await app.inject({
      method: 'GET',
      url: '/v1/enterprise/transfers',
      headers: { cookie: ownerShopBCookie },
    });
    expect(shopBTransfers.statusCode).toBe(200);
    expect(shopBTransfers.json().transfers).toHaveLength(0);

    const shopBProbeOrgA = await app.inject({
      method: 'POST',
      url: `/v1/enterprise/transfers/${tId}/cancel`,
      headers: { cookie: ownerShopBCookie },
      payload: { reason: 'Cross-org probe' },
    });
    expect(shopBProbeOrgA.statusCode).toBe(404);

    // 3. Direct om_portal role rejected with 42501 on V1.23 tables and SECURITY DEFINER RPCs
    for (const stmt of [
      'SELECT id FROM inter_shop_transfers LIMIT 1',
      'SELECT id FROM inter_shop_transfer_lines LIMIT 1',
      `SELECT * FROM public.get_user_org_authorized_shops('${seed.multiShopOwnerId}'::uuid, '${seed.orgAId}'::uuid)`,
      `SELECT * FROM public.get_org_shop_rollup_metrics('${seed.multiShopOwnerId}'::uuid, '${seed.orgAId}'::uuid, now() - interval '30 days', now())`,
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
