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

async function bootTempPostgresCluster(prefix: string): Promise<{
  dataDir: string;
  mediaDir: string;
  port: number;
  adminPool: Pool;
  appPool: Pool;
  portalPool: Pool;
}> {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  const mediaDir = mkdtempSync(join(tmpdir(), `${prefix}media-`));
  const port = await getEphemeralPort();

  execFileSync(
    resolvePgBin('initdb'),
    ['-D', dataDir, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'],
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

  const adminPool = createDbPool(adminUrl, { max: 4 });
  await runMigrations(adminPool);

  return {
    dataDir,
    mediaDir,
    port,
    adminPool,
    appPool: createDbPool(appUrl, { max: 4 }),
    portalPool: createDbPool(portalUrl, { max: 2 }),
  };
}

async function stopTempPostgresCluster(cluster: {
  dataDir?: string;
  mediaDir?: string;
  adminPool?: Pool;
  appPool?: Pool;
  portalPool?: Pool;
}): Promise<void> {
  await Promise.allSettled([
    cluster.appPool?.end(),
    cluster.portalPool?.end(),
    cluster.adminPool?.end(),
  ]);
  if (cluster.dataDir) {
    try {
      execFileSync(
        resolvePgBin('pg_ctl'),
        ['-D', cluster.dataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'],
        { stdio: 'pipe' },
      );
    } catch {
      // ignore
    }
    rmSync(cluster.dataDir, { recursive: true, force: true });
  }
  if (cluster.mediaDir) {
    rmSync(cluster.mediaDir, { recursive: true, force: true });
  }
}

describe('OpenMechanic V1.8 First-Run Setup, Multi-Shop Rollup, Sales Tax, Fleet Batch Payment & Quick Specs', () => {
  describe('Clean-install first-run /setup bootstrap & multi-shop OWNER flow', () => {
    let cluster: Awaited<ReturnType<typeof bootTempPostgresCluster>>;
    let app: FastifyInstance;

    beforeAll(async () => {
      cluster = await bootTempPostgresCluster('om-pg17-v18-boot-');
      const config = loadConfig({
        NODE_ENV: 'test',
        ENABLE_DEMO_LOGIN: 'false',
        DATABASE_URL: `postgresql://om_app:om_app_local_dev@127.0.0.1:${cluster.port}/postgres`,
        PORTAL_DATABASE_URL: `postgresql://om_portal:om_portal_local_dev@127.0.0.1:${cluster.port}/postgres`,
        MEDIA_STORAGE_DIR: cluster.mediaDir,
        APP_ORIGIN: 'http://127.0.0.1:3100',
      });
      const built = await buildApp({
        config,
        appPool: cluster.appPool,
        portalPool: cluster.portalPool,
        mediaStore: new LocalDiskMediaStore(cluster.mediaDir),
      });
      app = built.app;
    }, 30_000);

    afterAll(async () => {
      await app?.close();
      await stopTempPostgresCluster(cluster);
    }, 20_000);

    it('reports uninitialized status, atomically bootstraps first shop with 409 race protection, creates 2nd shop, and computes OWNER org-rollup via per-shop RLS', async () => {
      const statusBefore = await app.inject({
        method: 'GET',
        url: '/v1/public/bootstrap-status',
      });
      expect(statusBefore.statusCode).toBe(200);
      expect(statusBefore.json()).toMatchObject({
        initialized: false,
        shopCount: 0,
        shopName: null,
        publicSlug: null,
        demo_enabled: false,
      });

      // Concurrent bootstrap requests -> advisory lock ensures exactly one 201 and one 409 ALREADY_INITIALIZED
      const [boot1, boot2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/v1/public/bootstrap',
          payload: {
            shop_name: 'Redwood Precision Auto',
            public_slug: 'redwood-auto',
            phone: '+17075550101',
            address: '100 Redwood Hwy, Santa Rosa, CA',
            state_code: 'CA',
            compliance_profile: 'CA_BAR',
            labor_rate_cents: 17500,
            tax_rate_bps: 900,
            default_currency: 'USD',
            owner_email: 'owner@redwoodauto.local',
            owner_full_name: 'Elena Vance',
            owner_password: 'StrongPassword123!',
          },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/public/bootstrap',
          payload: {
            shop_name: 'Duplicate Shop',
            owner_email: 'other@dup.local',
            owner_full_name: 'Other Owner',
            owner_password: 'StrongPassword123!',
          },
        }),
      ]);

      const bootStatuses = [boot1.statusCode, boot2.statusCode].sort();
      expect(bootStatuses).toEqual([201, 409]);

      const winner = boot1.statusCode === 201 ? boot1 : boot2;
      const winnerJson = winner.json();
      expect(winnerJson.initialized).toBe(true);
      expect(winnerJson.activeShop.shop_name).toBe('Redwood Precision Auto');
      expect(winnerJson.activeShop.role_code).toBe('OWNER');
      const ownerCookie = extractSetCookie(winner.headers);

      const statusAfter = await app.inject({
        method: 'GET',
        url: '/v1/public/bootstrap-status',
      });
      expect(statusAfter.statusCode).toBe(200);
      expect(statusAfter.json()).toMatchObject({
        initialized: true,
        shopCount: 1,
        shopName: 'Redwood Precision Auto',
        publicSlug: 'redwood-auto',
        demo_enabled: false,
      });

      // Create second shop under the same organization via POST /v1/shops
      const secondShopRes = await app.inject({
        method: 'POST',
        url: '/v1/shops',
        headers: { cookie: ownerCookie },
        payload: {
          name: 'Redwood North Annex',
          state_code: 'CA',
          compliance_profile: 'CA_BAR',
          labor_rate_cents: 18500,
          tax_rate_bps: 900,
        },
      });
      expect(secondShopRes.statusCode).toBe(201);
      expect(secondShopRes.json().shops).toHaveLength(2);
      const shop2Id = secondShopRes.json().shop.id as string;

      // Owner switches to second shop and creates a customer/RO so rollup verifies both shops via per-shop RLS
      const switchRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/switch-shop',
        headers: { cookie: ownerCookie },
        payload: { shop_id: shop2Id },
      });
      expect(switchRes.statusCode).toBe(200);
      const shop2Cookie = extractSetCookie(switchRes.headers);

      const custRes = await app.inject({
        method: 'POST',
        url: '/v1/customers',
        headers: { cookie: shop2Cookie },
        payload: { first_name: 'Marcus', last_name: 'Reed', phone_e164: '+17075550199' },
      });
      expect(custRes.statusCode).toBe(201);

      const vehRes = await app.inject({
        method: 'POST',
        url: '/v1/vehicles',
        headers: { cookie: shop2Cookie },
        payload: {
          customer_id: custRes.json().customer.id,
          year: 2021,
          make: 'Toyota',
          model: 'RAV4',
        },
      });
      expect(vehRes.statusCode).toBe(201);

      const roRes = await app.inject({
        method: 'POST',
        url: '/v1/repair-orders',
        headers: { cookie: shop2Cookie },
        payload: {
          customer_id: custRes.json().customer.id,
          vehicle_id: vehRes.json().vehicle.id,
          customer_concern: '60k service check',
        },
      });
      expect(roRes.statusCode).toBe(201);

      const rollupRes = await app.inject({
        method: 'GET',
        url: '/v1/reports/org-rollup',
        headers: { cookie: shop2Cookie },
      });
      expect(rollupRes.statusCode).toBe(200);
      const rollup = rollupRes.json();
      expect(rollup.totals.shop_count).toBe(2);
      expect(rollup.totals.ro_count).toBe(1);
      expect(rollup.shops).toHaveLength(2);

      // Clean password login works with scrypt hash created during bootstrap
      const loginRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'owner@redwoodauto.local', password: 'StrongPassword123!' },
      });
      expect(loginRes.statusCode).toBe(200);
    });
  });

  describe('Seeded Sales Tax + CSV Injection Guard, Advisor Leaderboard, Fleet FIFO Batch Payment, Vehicle Quick-Specs & RLS', () => {
    let cluster: Awaited<ReturnType<typeof bootTempPostgresCluster>>;
    let seed: SeedResult;
    let app: FastifyInstance;
    let ownerCookie = '';
    let advisorCookie = '';
    let shopBCookie = '';

    beforeAll(async () => {
      cluster = await bootTempPostgresCluster('om-pg17-v18-main-');
      seed = await seedTwoShops(cluster.adminPool);
      await seedGenuineMotorsDemoExtras(cluster.adminPool, seed);

      const config = loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: `postgresql://om_app:om_app_local_dev@127.0.0.1:${cluster.port}/postgres`,
        PORTAL_DATABASE_URL: `postgresql://om_portal:om_portal_local_dev@127.0.0.1:${cluster.port}/postgres`,
        MEDIA_STORAGE_DIR: cluster.mediaDir,
        APP_ORIGIN: 'http://127.0.0.1:3100',
      });
      const built = await buildApp({
        config,
        appPool: cluster.appPool,
        portalPool: cluster.portalPool,
        mediaStore: new LocalDiskMediaStore(cluster.mediaDir),
      });
      app = built.app;

      const loginOwner = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'owner@multishop.local', password: 'demo1234' },
      });
      expect(loginOwner.statusCode).toBe(200);
      ownerCookie = extractSetCookie(loginOwner.headers);

      const loginAdvisor = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'advisor@shopa.local', password: 'demo1234' },
      });
      expect(loginAdvisor.statusCode).toBe(200);
      advisorCookie = extractSetCookie(loginAdvisor.headers);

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
      await stopTempPostgresCluster(cluster);
    }, 20_000);

    it('serves Sales Tax summary + formula-safe CSV, Advisor Leaderboard, and enforces OWNER RBAC on org-rollup & POST /v1/shops', async () => {
      // Non-owner rejected from OWNER endpoints
      const forbiddenRollup = await app.inject({
        method: 'GET',
        url: '/v1/reports/org-rollup',
        headers: { cookie: advisorCookie },
      });
      expect(forbiddenRollup.statusCode).toBe(403);

      const forbiddenCreateShop = await app.inject({
        method: 'POST',
        url: '/v1/shops',
        headers: { cookie: advisorCookie },
        payload: { name: 'Unauthorized Branch' },
      });
      expect(forbiddenCreateShop.statusCode).toBe(403);

      const ownerRollup = await app.inject({
        method: 'GET',
        url: '/v1/reports/org-rollup',
        headers: { cookie: ownerCookie },
      });
      expect(ownerRollup.statusCode).toBe(200);
      expect(ownerRollup.json().totals.shop_count).toBe(2);
      expect(
        (ownerRollup.json().shops as Array<{ shop_id: string }>).some(
          (s) => s.shop_id === seed.shopBId,
        ),
      ).toBe(false);

      const taxJson = await app.inject({
        method: 'GET',
        url: '/v1/reports/sales-tax',
        headers: { cookie: ownerCookie },
      });
      expect(taxJson.statusCode).toBe(200);
      expect(taxJson.json().summary.invoice_count).toBeGreaterThanOrEqual(1);
      expect(taxJson.json().summary.tax_collected_cents).toBeGreaterThanOrEqual(4015);

      // Formula injection guard check: create an invoice under a customer named =CMD('calc')
      const evilCust = await app.inject({
        method: 'POST',
        url: '/v1/customers',
        headers: { cookie: advisorCookie },
        payload: { first_name: "=CMD('calc')", last_name: 'Tester' },
      });
      expect(evilCust.statusCode).toBe(201);
      const evilCustId = evilCust.json().customer.id as string;

      const evilVeh = await app.inject({
        method: 'POST',
        url: '/v1/vehicles',
        headers: { cookie: advisorCookie },
        payload: { customer_id: evilCustId, year: 2020, make: 'Honda', model: 'Accord' },
      });
      const evilRo = await app.inject({
        method: 'POST',
        url: '/v1/repair-orders',
        headers: { cookie: advisorCookie },
        payload: {
          customer_id: evilCustId,
          vehicle_id: evilVeh.json().vehicle.id,
          odometer_in: 10000,
          customer_concern: 'Oil service',
        },
      });
      expect(evilRo.statusCode).toBe(201);
      const evilRoId = evilRo.json().repair_order.id as string;
      const evilJob = await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${evilRoId}/jobs`,
        headers: { cookie: advisorCookie },
        payload: { title: 'Synthetic Oil Change' },
      });
      await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${evilRoId}/line-items`,
        headers: { cookie: advisorCookie },
        payload: {
          job_id: evilJob.json().job.id,
          line_type: 'PART',
          description: '0W-20 Oil',
          qty: 1,
          unit_cost_cents: 2500,
          unit_price_cents: 5000,
        },
      });
      const revRes = await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${evilRoId}/revisions`,
        headers: { cookie: advisorCookie },
        payload: { revision_type: 'INITIAL_ESTIMATE' },
      });
      await app.inject({
        method: 'POST',
        url: `/v1/portal/${revRes.json().portalToken}/authorize`,
        payload: {
          authorizer_name: 'Tester',
          authorizer_contact: '+14155550100',
          old_parts_return_ack: true,
          signature_svg: '<svg/>',
          decisions: [{ job_id: evilJob.json().job.id, decision: 'AUTHORIZED' }],
        },
      });
      await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${evilRoId}/finalize-invoice`,
        headers: { cookie: advisorCookie },
        payload: { odometer_out: 10002 },
      });

      const taxCsv = await app.inject({
        method: 'GET',
        url: '/v1/reports/sales-tax?format=csv',
        headers: { cookie: ownerCookie },
      });
      expect(taxCsv.statusCode).toBe(200);
      expect(taxCsv.headers['content-type']).toContain('text/csv');
      expect(taxCsv.body).toContain("'=CMD('calc') Tester");

      const advRes = await app.inject({
        method: 'GET',
        url: '/v1/reports/advisor-performance',
        headers: { cookie: ownerCookie },
      });
      expect(advRes.statusCode).toBe(200);
      expect(advRes.json().advisors.length).toBeGreaterThanOrEqual(1);
    });

    it('computes Fleet AR statements and allocates concurrent idempotent batch payments strictly FIFO in BigInt cents', async () => {
      const custRes = await app.inject({
        method: 'POST',
        url: '/v1/customers',
        headers: { cookie: advisorCookie },
        payload: {
          customer_type: 'FLEET',
          first_name: 'Dana',
          last_name: 'Vance',
          company_name: 'Pacific Transit Fleet',
          payment_terms_days: 30,
        },
      });
      const fleetId = custRes.json().customer.id as string;

      const vehRes = await app.inject({
        method: 'POST',
        url: '/v1/vehicles',
        headers: { cookie: advisorCookie },
        payload: { customer_id: fleetId, year: 2021, make: 'Ford', model: 'F-150' },
      });
      const vehId = vehRes.json().vehicle.id as string;

      async function createFinalizedFleetInvoice(priceCents: number): Promise<{ roId: string; invoiceId: string; totalCents: number }> {
        const ro = await app.inject({
          method: 'POST',
          url: '/v1/repair-orders',
          headers: { cookie: advisorCookie },
          payload: {
            customer_id: fleetId,
            vehicle_id: vehId,
            odometer_in: 50000,
            customer_concern: 'Fleet PM service',
          },
        });
        expect(ro.statusCode).toBe(201);
        const roId = ro.json().repair_order.id as string;
        const job = await app.inject({
          method: 'POST',
          url: `/v1/repair-orders/${roId}/jobs`,
          headers: { cookie: advisorCookie },
          payload: { title: 'Fleet PM Job' },
        });
        await app.inject({
          method: 'POST',
          url: `/v1/repair-orders/${roId}/line-items`,
          headers: { cookie: advisorCookie },
          payload: {
            job_id: job.json().job.id,
            line_type: 'REPAIR_LABOR',
            description: 'Fleet inspection & service',
            qty: 1,
            billed_hours: 1,
            unit_price_cents: priceCents,
          },
        });
        const rev = await app.inject({
          method: 'POST',
          url: `/v1/repair-orders/${roId}/revisions`,
          headers: { cookie: advisorCookie },
          payload: { revision_type: 'INITIAL_ESTIMATE' },
        });
        await app.inject({
          method: 'POST',
          url: `/v1/portal/${rev.json().portalToken}/authorize`,
          payload: {
            authorizer_name: 'Dana Vance',
            authorizer_contact: '+14155550900',
            old_parts_return_ack: true,
            signature_svg: '<svg/>',
            decisions: [{ job_id: job.json().job.id, decision: 'AUTHORIZED' }],
          },
        });
        const inv = await app.inject({
          method: 'POST',
          url: `/v1/repair-orders/${roId}/finalize-invoice`,
          headers: { cookie: advisorCookie },
          payload: { odometer_out: 50005 },
        });
        return {
          roId,
          invoiceId: inv.json().invoice.id as string,
          totalCents: inv.json().invoice.grand_total_cents as number,
        };
      }

      const inv1 = await createFinalizedFleetInvoice(10000);
      const inv2 = await createFinalizedFleetInvoice(12000);

      const stmtBefore = await app.inject({
        method: 'GET',
        url: `/v1/customers/${fleetId}/statement`,
        headers: { cookie: advisorCookie },
      });
      expect(stmtBefore.statusCode).toBe(200);
      expect(stmtBefore.json().summary.total_ar_cents).toBe(inv1.totalCents + inv2.totalCents);
      expect(stmtBefore.json().total_ar_cents).toBe(inv1.totalCents + inv2.totalCents);
      expect(stmtBefore.json().aging.current_cents).toBe(inv1.totalCents + inv2.totalCents);
      expect(stmtBefore.json().open_invoices[0].invoice_id).toBe(inv1.invoiceId);
      expect(stmtBefore.json().open_invoices[1].invoice_id).toBe(inv2.invoiceId);

      // Overpayment rejected
      const overpayRes = await app.inject({
        method: 'POST',
        url: `/v1/customers/${fleetId}/batch-payment`,
        headers: { cookie: advisorCookie, 'idempotency-key': 'batch-overpay-1' },
        payload: { amount_cents: inv1.totalCents + inv2.totalCents + 500, tender_type: 'CHECK' },
      });
      expect(overpayRes.statusCode).toBe(422);

      // Concurrent FIFO batch payment covering full inv1 + 4000 cents of inv2
      const payAmount = inv1.totalCents + 4000;
      const [bp1, bp2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: `/v1/customers/${fleetId}/batch-payment`,
          headers: { cookie: advisorCookie, 'idempotency-key': 'batch-fifo-1' },
          payload: { amount_cents: payAmount, tender_type: 'CHECK', reference_no: 'CHK-8841' },
        }),
        app.inject({
          method: 'POST',
          url: `/v1/customers/${fleetId}/batch-payment`,
          headers: { cookie: advisorCookie, 'idempotency-key': 'batch-fifo-1' },
          payload: { amount_cents: payAmount, tender_type: 'CHECK', reference_no: 'CHK-8841' },
        }),
      ]);
      expect([bp1.statusCode, bp2.statusCode].sort()).toEqual([200, 201]);

      const winnerBp = bp1.statusCode === 201 ? bp1.json() : bp2.json();
      expect(winnerBp.allocations).toHaveLength(2);
      expect(winnerBp.allocations[0]).toMatchObject({
        invoice_id: inv1.invoiceId,
        allocated_cents: inv1.totalCents,
        new_balance_due_cents: 0,
        new_status: 'PAID',
      });
      expect(winnerBp.allocations[1]).toMatchObject({
        invoice_id: inv2.invoiceId,
        allocated_cents: 4000,
        new_balance_due_cents: inv2.totalCents - 4000,
        new_status: 'PARTIALLY_PAID',
      });

      // Reused idempotency key with different payload -> 409
      const reusedBp = await app.inject({
        method: 'POST',
        url: `/v1/customers/${fleetId}/batch-payment`,
        headers: { cookie: advisorCookie, 'idempotency-key': 'batch-fifo-1' },
        payload: { amount_cents: 1000, tender_type: 'CHECK' },
      });
      expect(reusedBp.statusCode).toBe(409);

      // Cross-tenant isolation: Shop B cannot read Shop A customer statement
      const crossStmt = await app.inject({
        method: 'GET',
        url: `/v1/customers/${fleetId}/statement`,
        headers: { cookie: shopBCookie },
      });
      expect(crossStmt.statusCode).toBe(404);
    });

    it('serves and upserts objective Vehicle Quick-Specs with external repair data URL templating and blocks om_portal / raw om_app RLS access', async () => {
      // Configure external repair data template on Shop A
      const patchSettings = await app.inject({
        method: 'PATCH',
        url: '/v1/shop/settings',
        headers: { cookie: ownerCookie },
        payload: {
          shop: {
            repair_data_url_template:
              'https://my.alldata.com/repair/#/repair/article/search?year={year}&make={make}&model={model}&vin={vin}',
          },
        },
      });
      expect(patchSettings.statusCode).toBe(200);
      expect(patchSettings.json().shop.repair_data_url_template).toContain('alldata.com');

      const lookupSeeded = await app.inject({
        method: 'GET',
        url: '/v1/vehicle-specs/lookup?year=2020&make=Honda&model=Accord',
        headers: { cookie: advisorCookie },
      });
      expect(lookupSeeded.statusCode).toBe(200);
      expect(lookupSeeded.json().spec).toBeTruthy();
      expect(lookupSeeded.json().spec.oil_viscosity).toContain('0W-20');
      expect(lookupSeeded.json().external_lookup_url).toContain('year=2020&make=Honda&model=Accord');

      // Upsert custom spec
      const upsertSpec = await app.inject({
        method: 'POST',
        url: '/v1/vehicle-specs',
        headers: { cookie: advisorCookie },
        payload: {
          year_from: 2023,
          year_to: 2025,
          make: 'Mazda',
          model: 'CX-50',
          engine: '2.5L Turbo',
          oil_viscosity: '5W-30',
          oil_capacity_quarts: '5.1 qt',
          drain_plug_torque_ft_lb: 26,
          lug_nut_torque_ft_lb: 89,
          tire_psi_front: 36,
          tire_psi_rear: 36,
          coolant_spec: 'Mazda FL22 Green',
        },
      });
      expect(upsertSpec.statusCode).toBe(201);

      const lookupCreated = await app.inject({
        method: 'GET',
        url: '/v1/vehicle-specs/lookup?year=2024&make=Mazda&model=CX-50&engine=Turbo',
        headers: { cookie: advisorCookie },
      });
      expect(lookupCreated.statusCode).toBe(200);
      expect(lookupCreated.json().spec.oil_viscosity).toBe('5W-30');
      expect(lookupCreated.json().spec.drain_plug_torque_ft_lb).toBe(26);

      // om_portal denied 42501 on vehicle_service_specs
      let portalDenied = false;
      try {
        await cluster.portalPool.query('SELECT * FROM vehicle_service_specs LIMIT 1');
      } catch (err) {
        portalDenied = (err as { code?: string })?.code === '42501';
      }
      expect(portalDenied).toBe(true);

      // om_app without active shop context sees 0 rows
      const rawAppRes = await cluster.appPool.query('SELECT * FROM vehicle_service_specs LIMIT 1');
      expect(rawAppRes.rowCount).toBe(0);
    });
  });
});
