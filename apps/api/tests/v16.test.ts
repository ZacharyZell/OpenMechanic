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

// Valid 1x1 transparent PNG
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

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

describe('OpenMechanic V1.6 Shop Logo Branding & Report Trends API', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let ownerACookie = '';
  let advisorACookie = '';
  let techACookie = '';
  let ownerBCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v16-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v16-'));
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

    const loginOwner = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@multishop.local', password: 'demo1234' },
    });
    expect(loginOwner.statusCode).toBe(200);
    ownerACookie = extractSetCookie(loginOwner.headers);

    const switchOwnerB = await app.inject({
      method: 'POST',
      url: '/v1/auth/switch-shop',
      headers: { cookie: ownerACookie },
      payload: { shop_id: seed.shopBId },
    });
    expect(switchOwnerB.statusCode).toBe(200);
    ownerBCookie = extractSetCookie(switchOwnerB.headers);

    const loginAdvA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopa.local', password: 'demo1234' },
    });
    expect(loginAdvA.statusCode).toBe(200);
    advisorACookie = extractSetCookie(loginAdvA.headers);

    const loginTechA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'tech@shopa.local', password: 'demo1234' },
    });
    expect(loginTechA.statusCode).toBe(200);
    techACookie = extractSetCookie(loginTechA.headers);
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

  it('enforces OWNER/MANAGER RBAC and strict raster magic-byte validation (blocking SVG XSS), propagates logo_url across all 5 endpoints, and serves with nosniff', async () => {
    const validDataUrl = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

    // SERVICE_ADVISOR and TECH get 403
    const advUpload = await app.inject({
      method: 'POST',
      url: '/v1/shop/logo',
      headers: { cookie: advisorACookie },
      payload: { data_url: validDataUrl },
    });
    expect(advUpload.statusCode).toBe(403);

    const techUpload = await app.inject({
      method: 'POST',
      url: '/v1/shop/logo',
      headers: { cookie: techACookie },
      payload: { data_url: validDataUrl },
    });
    expect(techUpload.statusCode).toBe(403);

    // SVG and spoofed SVG-as-PNG must fail 400
    const svgXml = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const rejectSvgMime = await app.inject({
      method: 'POST',
      url: '/v1/shop/logo',
      headers: { cookie: ownerACookie },
      payload: { data_url: `data:image/svg+xml;base64,${svgXml.toString('base64')}` },
    });
    expect(rejectSvgMime.statusCode).toBe(400);

    const rejectSpoofedPng = await app.inject({
      method: 'POST',
      url: '/v1/shop/logo',
      headers: { cookie: ownerACookie },
      payload: { data_url: `data:image/png;base64,${svgXml.toString('base64')}` },
    });
    expect(rejectSpoofedPng.statusCode).toBe(400);

    // OWNER uploads valid PNG
    const uploadRes = await app.inject({
      method: 'POST',
      url: '/v1/shop/logo',
      headers: { cookie: ownerACookie },
      payload: { data_url: validDataUrl },
    });
    expect(uploadRes.statusCode).toBe(200);
    const { logo_url: logoUrl, mime_type } = uploadRes.json();
    expect(mime_type).toBe('image/png');
    expect(logoUrl).toContain(`/v1/public/shops/${seed.shopAId}/logo`);

    // Public logo endpoint serves with nosniff + exact bytes
    const publicLogoRes = await app.inject({
      method: 'GET',
      url: logoUrl,
    });
    expect(publicLogoRes.statusCode).toBe(200);
    expect(publicLogoRes.headers['content-type']).toBe('image/png');
    expect(publicLogoRes.headers['x-content-type-options']).toBe('nosniff');
    expect(publicLogoRes.rawPayload.equals(VALID_PNG_BYTES)).toBe(true);

    // Propagates to all 5 endpoints: auth/me, shop/settings, public/book, portal, print-data
    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: advisorACookie },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().activeShop.logo_url).toBe(logoUrl);

    const settingsRes = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: advisorACookie },
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(settingsRes.json().shop.logo_url).toBe(logoUrl);

    const bookingRes = await app.inject({
      method: 'GET',
      url: '/v1/public/book/genuine-motors',
    });
    expect(bookingRes.statusCode).toBe(200);
    expect(bookingRes.json().shop.logo_url).toBe(logoUrl);

    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}/revisions`,
      headers: { cookie: advisorACookie },
      payload: { summary: 'V1.6 Logo Portal Check' },
    });
    expect(revRes.statusCode).toBe(201);
    const portalRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/${encodeURIComponent(revRes.json().portalToken)}`,
    });
    expect(portalRes.statusCode).toBe(200);
    expect(portalRes.json().shop.logo_url).toBe(logoUrl);

    const printRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}/print-data`,
      headers: { cookie: advisorACookie },
    });
    expect(printRes.statusCode).toBe(200);
    expect(printRes.json().shop.logo_url).toBe(logoUrl);

    // Shop B stays completely isolated (null logo_url)
    const shopBSettings = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: ownerBCookie },
    });
    expect(shopBSettings.statusCode).toBe(200);
    expect(shopBSettings.json().shop.logo_url).toBeNull();

    // Direct SQL SELECT on shops as om_portal must fail (42501)
    let portalCode = '';
    try {
      await portalPool.query('SELECT logo_storage_key FROM shops LIMIT 1');
    } catch (err) {
      portalCode = (err as { code?: string }).code ?? '';
    }
    expect(portalCode).toBe('42501');

    // Advisor cannot delete logo (403); Owner deletes cleanly -> 404 on public fetch
    const advDel = await app.inject({
      method: 'DELETE',
      url: '/v1/shop/logo',
      headers: { cookie: advisorACookie },
    });
    expect(advDel.statusCode).toBe(403);

    const ownerDel = await app.inject({
      method: 'DELETE',
      url: '/v1/shop/logo',
      headers: { cookie: ownerACookie },
    });
    expect(ownerDel.statusCode).toBe(200);

    const afterDelPublic = await app.inject({
      method: 'GET',
      url: logoUrl,
    });
    expect(afterDelPublic.statusCode).toBe(404);

    const afterDelSettings = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: ownerACookie },
    });
    expect(afterDelSettings.json().shop.logo_url).toBeNull();
  });

  it('computes BigInt time-bucketed revenue & GP trends on /v1/reports/trends with strict cross-tenant RLS', async () => {
    const resA = await app.inject({
      method: 'GET',
      url: '/v1/reports/trends',
      headers: { cookie: advisorACookie },
    });
    expect(resA.statusCode).toBe(200);
    const trendsA = resA.json();
    expect(Array.isArray(trendsA.buckets)).toBe(true);
    expect(trendsA.buckets.length).toBeGreaterThanOrEqual(1);
    expect(trendsA.buckets[0].ro_count).toBeGreaterThanOrEqual(1);
    expect(trendsA.buckets[0].revenue_cents).toBeGreaterThan(0);
    expect(typeof trendsA.buckets[0].gp_bps).toBe('number');
    expect(typeof trendsA.buckets[0].gp_pct).toBe('number');
    expect(trendsA.mix.parts_cents + trendsA.mix.labor_cents).toBeGreaterThan(0);

    // Daily granularity when <= 21 days
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400_000);
    const dailyRes = await app.inject({
      method: 'GET',
      url: `/v1/reports/trends?from=${encodeURIComponent(sevenDaysAgo.toISOString())}&to=${encodeURIComponent(now.toISOString())}`,
      headers: { cookie: advisorACookie },
    });
    expect(dailyRes.statusCode).toBe(200);
    expect(dailyRes.json().granularity).toBe('DAY');

    // Shop B gets strictly its own tenant data (distinct from Shop A's multi-RO revenue)
    const resB = await app.inject({
      method: 'GET',
      url: '/v1/reports/trends',
      headers: { cookie: ownerBCookie },
    });
    expect(resB.statusCode).toBe(200);
    const trendsB = resB.json();
    const totalRevA = trendsA.buckets.reduce(
      (sum: number, b: { revenue_cents: number }) => sum + b.revenue_cents,
      0,
    );
    const totalRevB = trendsB.buckets.reduce(
      (sum: number, b: { revenue_cents: number }) => sum + b.revenue_cents,
      0,
    );
    expect(totalRevB).toBeLessThan(totalRevA);
  });
});
