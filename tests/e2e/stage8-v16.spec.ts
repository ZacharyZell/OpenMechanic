/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config.js';
import { LocalDiskMediaStore } from '../../apps/api/src/media-store.js';
import { buildApp } from '../../apps/api/src/server.js';
import {
  CHROME_PATH,
  DEFAULT_SCREENSHOT_DIR as SCREENSHOT_DIR,
  assertNoOverflowAndZeroContrastViolations,
  getEphemeralPort,
  resolvePgBin,
  saveLocatorCloseup as saveCloseupToDir,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildShopLogoPng(size = 64): Buffer {
  const rawRows: Buffer[] = [];
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // filter None
    for (let x = 0; x < size; x += 1) {
      const idx = 1 + x * 4;
      const border = x < 4 || y < 4 || x >= size - 4 || y >= size - 4;
      const stripe = Math.abs(x - y) < 6 && x > 12 && x < size - 12;
      if (border) {
        row[idx] = 29;
        row[idx + 1] = 78;
        row[idx + 2] = 216;
        row[idx + 3] = 255;
      } else if (stripe) {
        row[idx] = 245;
        row[idx + 1] = 158;
        row[idx + 2] = 11;
        row[idx + 3] = 255;
      } else {
        row[idx] = 15;
        row[idx + 1] = 23;
        row[idx + 2] = 42;
        row[idx + 3] = 255;
      }
    }
    rawRows.push(row);
  }
  const idat = deflateSync(Buffer.concat(rawRows));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function saveLocatorCloseup(
  locator: Parameters<typeof saveCloseupToDir>[0],
  filename: string,
) {
  return saveCloseupToDir(locator, SCREENSHOT_DIR, filename);
}

async function loginAdvisor(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  await page.getByTestId('demo-advisor-login').click();
  await page.waitForURL('**/counter');
}

async function loginOwner(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  const status = await page.evaluate(async () => {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'owner@multishop.local',
        password: 'demo1234',
      }),
    });
    return res.status;
  });
  expect(status).toBe(200);
}

async function sweepViewportsAndThemes(page: Page, routeLabel: string): Promise<void> {
  for (const vp of [
    { width: 1440, height: 900, name: '1440px' },
    { width: 720, height: 1024, name: '720px' },
    { width: 344, height: 882, name: '344px' },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(100);
    for (const theme of ['daylight', 'underlift'] as const) {
      await setTheme(page, theme);
      await assertNoOverflowAndZeroContrastViolations(
        page,
        `${routeLabel} ${vp.name} [${theme}]`,
      );
    }
  }
}

describe('V1.6 Boomer-Proof UX, Guided Shell, Timeline, Charts & Custom Logo Branding (Z27–Z34)', () => {
  let pgDataDir = '';
  let mediaDir = '';
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let apiApp: Awaited<ReturnType<typeof buildApp>>['app'];
  let webProc: ChildProcess | null = null;
  let proxyClose: (() => Promise<void>) | null = null;
  let browser: Browser;

  let apiUrl = '';
  let webUrl = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v16-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v16-'));

    const [pgPort, apiPort, nextPort, proxyPort] = await Promise.all([
      getEphemeralPort(),
      getEphemeralPort(),
      getEphemeralPort(),
      getEphemeralPort(),
    ]);
    apiUrl = `http://127.0.0.1:${apiPort}`;
    webUrl = `http://127.0.0.1:${proxyPort}`;

    execFileSync(
      resolvePgBin('initdb'),
      ['-D', pgDataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'],
      { stdio: 'pipe' },
    );
    execFileSync(
      resolvePgBin('pg_ctl'),
      [
        '-D',
        pgDataDir,
        '-l',
        join(pgDataDir, 'postgres.log'),
        '-w',
        '-t',
        '20',
        '-o',
        `-p ${pgPort} -k ${pgDataDir} -h 127.0.0.1 -F`,
        'start',
      ],
      { stdio: 'pipe' },
    );

    const adminUrl = `postgresql://postgres@127.0.0.1:${pgPort}/postgres`;
    const appUrl = `postgresql://om_app:om_app_local_dev@127.0.0.1:${pgPort}/postgres`;
    const portalUrl = `postgresql://om_portal:om_portal_local_dev@127.0.0.1:${pgPort}/postgres`;

    adminPool = createDbPool(adminUrl, { max: 4 });
    await runMigrations(adminPool);
    seed = await seedTwoShops(adminPool);
    await seedGenuineMotorsDemoExtras(adminPool, seed);

    appPool = createDbPool(appUrl, { max: 8 });
    portalPool = createDbPool(portalUrl, { max: 4 });

    const apiConfig = loadConfig({
      NODE_ENV: 'development',
      PORT: String(apiPort),
      HOST: '127.0.0.1',
      DATABASE_URL: appUrl,
      PORTAL_DATABASE_URL: portalUrl,
      APP_ORIGIN: webUrl,
      MEDIA_BACKEND: 'local',
      MEDIA_STORAGE_DIR: mediaDir,
      ENABLE_DEMO_LOGIN: 'true',
      DEMO_PASSWORD: 'demo1234',
    });

    const deterministicNhtsa = new NhtsaVehicleProvider({
      timeoutMs: 1000,
      fetchFn: (async () =>
        new Response(JSON.stringify({ Results: [], results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    });

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      nhtsaProvider: deterministicNhtsa,
      logger: false,
    });
    apiApp = built.app;
    await apiApp.listen({ port: apiPort, host: '127.0.0.1' });
    await waitForHttpOk(`${apiUrl}/v1/health`);

    webProc = spawn(
      'pnpm',
      [
        '--filter',
        '@openmechanic/web',
        'exec',
        'next',
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        String(nextPort),
      ],
      {
        cwd: REPO_ROOT,
        detached: true,
        env: {
          ...process.env,
          API_INTERNAL_URL: apiUrl,
          PORT: String(nextPort),
        },
        stdio: 'pipe',
      },
    );
    await waitForHttpOk(`http://127.0.0.1:${nextPort}/`, 45_000);

    const proxy = await startFrontDoorProxy({ proxyPort, apiPort, nextPort });
    proxyClose = proxy.close;
    await waitForHttpOk(`${webUrl}/`, 10_000);

    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  });

  afterAll(async () => {
    if (browser) {
      await Promise.race([
        browser.close().catch(() => undefined),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
    }
    if (proxyClose) {
      await proxyClose().catch(() => undefined);
    }
    if (webProc?.pid) {
      try {
        process.kill(-webProc.pid, 'SIGKILL');
      } catch {
        // Ignore already-exited process group
      }
    }
    if (apiApp) {
      apiApp.server?.closeAllConnections?.();
      await Promise.race([
        apiApp.close().catch(() => undefined),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
    await Promise.allSettled([appPool?.end(), portalPool?.end(), adminPool?.end()]);
    if (pgDataDir) {
      try {
        execFileSync(
          resolvePgBin('pg_ctl'),
          ['-D', pgDataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'],
          { stdio: 'pipe' },
        );
      } catch {
        // Ignore stop errors
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('enforces Owner RBAC & SVG XSS rejection on /v1/shop/logo, uploads PNG logo, propagates to Sidebar/Portal/Booking/Print, verifies Top-Down Car Silhouette SVG (Z31 & Z32), and passes axe-core', async () => {
    const pngBytes = buildShopLogoPng(64);
    const pngDataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;

    // 1. Advisor must get 403 on logo upload
    const advisorCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const advisorPage = await advisorCtx.newPage();
    try {
      await loginAdvisor(advisorPage, webUrl);
      const advisorUploadStatus = await advisorPage.evaluate(async (dataUrl) => {
        const res = await fetch('/api/v1/shop/logo', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data_url: dataUrl }),
        });
        return res.status;
      }, pngDataUrl);
      expect(advisorUploadStatus).toBe(403);
    } finally {
      await advisorCtx.close();
    }

    // 2. Owner rejects SVG XSS, uploads PNG logo, verifies nosniff + UI propagation
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ownerCtx.newPage();
    try {
      await loginOwner(page, webUrl);
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });

      const brandingCard = page.getByTestId('z31-shop-branding');
      await brandingCard.waitFor({ state: 'visible' });

      // Negative security test: reject SVG payload (stored XSS risk)
      const svgStatus = await page.evaluate(async () => {
        const svgDataUrl = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')}`;
        const res = await fetch('/api/v1/shop/logo', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data_url: svgDataUrl }),
        });
        return res.status;
      });
      expect(svgStatus).toBe(400);

      // Upload genuine raster PNG via file input
      await page.getByTestId('shop-logo-file-input').setInputFiles({
        name: 'genuine-motors-logo.png',
        mimeType: 'image/png',
        buffer: pngBytes,
      });

      const previewLogo = page.getByTestId('shop-logo-preview');
      await previewLogo.waitFor({ state: 'visible' });
      const sidebarLogo = page.getByTestId('sidebar-shop-logo');
      await sidebarLogo.waitFor({ state: 'visible' });
      expect(
        await previewLogo.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
      ).toBe(true);

      // Verify public logo endpoint headers include X-Content-Type-Options: nosniff
      const logoAssetRes = await fetch(`${webUrl}/api/v1/public/shops/${seed.shopAId}/logo`);
      expect(logoAssetRes.status).toBe(200);
      expect(logoAssetRes.headers.get('content-type')).toBe('image/png');
      expect(logoAssetRes.headers.get('x-content-type-options')).toBe('nosniff');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(brandingCard, 'Z31-SHOP-BRANDING.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-settings-v16-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-settings-v16-underlift.png') });
      await setTheme(page, 'daylight');

      // BAR Print view shows custom logo
      await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}/print`, {
        waitUntil: 'networkidle',
      });
      const printLogo = page.getByTestId('print-shop-logo');
      await printLogo.waitFor({ state: 'visible' });
      expect(
        await printLogo.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
      ).toBe(true);
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-print-v16-daylight.png') });
    } finally {
      await ownerCtx.close();
    }

    // 3. Unauthenticated Public Booking & Customer Approval Portal show logo + Car Silhouette SVG
    const portalCtx = await browser.newContext({ viewport: { width: 720, height: 1024 } });
    const portalPage = await portalCtx.newPage();
    try {
      await portalPage.goto(`${webUrl}/book/genuine-motors`, { waitUntil: 'networkidle' });
      const bookingLogo = portalPage.getByTestId('booking-shop-logo');
      await bookingLogo.waitFor({ state: 'visible' });
      expect(
        await bookingLogo.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
      ).toBe(true);
      await setTheme(portalPage, 'daylight');
      await portalPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-booking-v16-daylight.png') });

      await portalPage.goto(`${webUrl}/approve/${seed.rawApprovalTokenA}`, {
        waitUntil: 'networkidle',
      });
      const portalLogo = portalPage.getByTestId('portal-shop-logo');
      await portalLogo.waitFor({ state: 'visible' });
      expect(
        await portalLogo.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
      ).toBe(true);

      const silhouette = portalPage.getByTestId('vehicle-silhouette-svg');
      await silhouette.waitFor({ state: 'visible' });
      const healthCard = portalPage.getByTestId('z24-portal-health-card');
      await setTheme(portalPage, 'daylight');
      await portalPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-v16-daylight.png') });
      await saveLocatorCloseup(healthCard, 'Z32-VEHICLE-SILHOUETTE.png');
      await saveLocatorCloseup(healthCard, 'Z24-PORTAL-HEALTH-CARD.png');
      await setTheme(portalPage, 'underlift');
      await portalPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-v16-underlift.png') });
      await setTheme(portalPage, 'daylight');

      await sweepViewportsAndThemes(portalPage, `/approve/${seed.rawApprovalTokenA}`);
    } finally {
      await portalCtx.close();
    }
  });

  it('verifies Boomer-Proof single topbar, collapsible Left Sidebar, Simple/Pro mode toggle, Quick Actions, and Drag-and-Drop Dispatch Board (Z27, Z28, Z34)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    try {
      await loginOwner(page, webUrl);
      await page.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });

      const topbar = page.getByTestId('counter-topbar');
      const sidebar = page.getByTestId('counter-sidebar');
      const quickActions = page.getByTestId('z34-quick-actions');
      await topbar.waitFor({ state: 'visible' });
      await sidebar.waitFor({ state: 'visible' });
      await quickActions.waitFor({ state: 'visible' });

      // Single 52px topbar & default Simple Mode label
      expect(await topbar.count()).toBe(1);
      await expect
        .poll(async () => page.getByTestId('cmd-palette-trigger').innerText())
        .toContain('Quick Search');

      // Toggle Pro Mode -> verify persistence across reload -> restore Simple Mode
      await page.getByTestId('ui-mode-pro').click();
      await expect
        .poll(async () => page.getByTestId('cmd-palette-trigger').innerText())
        .toContain('Actions');
      await page.reload({ waitUntil: 'networkidle' });
      await expect
        .poll(async () => page.getByTestId('cmd-palette-trigger').innerText())
        .toContain('Actions');

      await page.getByTestId('ui-mode-simple').click();
      await expect
        .poll(async () => page.getByTestId('cmd-palette-trigger').innerText())
        .toContain('Quick Search');

      // Capture Daylight & Under-Lift Counter screenshots in clean Simple Mode
      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-counter-v16-daylight.png') });
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z27-GUIDED-SHELL.png'),
        clip: { x: 0, y: 0, width: 1440, height: 420 },
      });
      await saveLocatorCloseup(quickActions, 'Z34-QUICK-ACTIONS.png');

      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-counter-v16-underlift.png') });
      await setTheme(page, 'daylight');

      // Collapse & expand sidebar rail cleanly
      const initialBox = await sidebar.boundingBox();
      expect(initialBox?.width).toBeGreaterThanOrEqual(200);
      await page.getByTestId('counter-sidebar-toggle').click();
      await page.waitForTimeout(150);
      const collapsedBox = await sidebar.boundingBox();
      expect(collapsedBox?.width).toBeLessThan(100);
      await page.getByTestId('counter-sidebar-toggle').click();
      await page.waitForTimeout(150);
      const expandedBox = await sidebar.boundingBox();
      expect(expandedBox?.width).toBeGreaterThanOrEqual(200);

      // Verify HTML5 Drag-and-Drop between Dispatch Board lanes (INTAKE -> INSPECTION)
      const card = page.getByTestId(`dispatch-card-${seed.fiftyLineRoId}`);
      await card.waitFor({ state: 'visible' });
      await card.scrollIntoViewIfNeeded();
      const targetLane = page.getByTestId('dispatch-lane-INSPECTION');
      await card.dragTo(targetLane, { targetPosition: { x: 80, y: 24 } });

      await expect
        .poll(
          async () =>
            targetLane.getByTestId(`dispatch-card-${seed.fiftyLineRoId}`).count(),
          { timeout: 5000 },
        )
        .toBe(1);

      await saveLocatorCloseup(page.getByTestId('dispatch-lane-INSPECTION'), 'Z28-DISPATCH-DND.png');
      await sweepViewportsAndThemes(page, '/counter');
    } finally {
      await ctx.close();
    }
  });

  it('verifies 4-Step Guided Repair Order Stepper (Z33) preserving existing counter contracts, captures screenshots, and passes axe-core', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    try {
      await loginOwner(page, webUrl);
      await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });

      const stepper = page.getByTestId('z33-ro-guided-stepper');
      const nextCta = page.getByTestId('ro-guided-next-cta');
      await stepper.waitFor({ state: 'visible' });
      await nextCta.waitFor({ state: 'visible' });

      const stepperText = await stepper.innerText();
      expect(stepperText).toContain('Check-In & Inspect');
      expect(stepperText).toContain('Build Estimate');
      expect(stepperText).toContain('Customer Approval');
      expect(stepperText).toContain('Collect Payment & Print');

      // Existing contract elements remain present in Simple Mode
      await page.getByTestId('z1-gp-strip').waitFor({ state: 'visible' });
      await page.getByTestId('ro-lane-select').waitFor({ state: 'visible' });
      await page.getByTestId('bar-teardown-toggle').waitFor({ state: 'visible' });

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(stepper, 'Z33-RO-GUIDED-STEPPER.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-ro-v16-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-ro-v16-underlift.png') });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, `/counter/ro/${seed.fiftyLineRoId}`);
    } finally {
      await ctx.close();
    }
  });

  it('verifies Interactive Hourly Bay Timeline DnD (Z29) & Owner Report Trend Charts (Z30), verifies mobile 344px drawer & logo removal cleanup', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    try {
      await loginOwner(page, webUrl);

      // 1. Schedule Interactive Hourly Bay Timeline
      await page.goto(`${webUrl}/counter/schedule`, { waitUntil: 'networkidle' });
      await page.getByTestId('schedule-view-timeline').click();
      const timeline = page.getByTestId('z29-schedule-timeline');
      await timeline.waitFor({ state: 'visible' });

      const firstAppt = timeline.locator('[data-testid^="timeline-appt-"]').first();
      await firstAppt.waitFor({ state: 'visible' });
      const apptTestId = await firstAppt.getAttribute('data-testid');
      expect(apptTestId).toBeTruthy();

      const targetSlot = page.getByTestId('timeline-slot-Bay2-11');
      await firstAppt.dragTo(targetSlot);
      await expect
        .poll(async () => targetSlot.getByTestId(apptTestId!).count())
        .toBe(1);

      // Verify persistence across reload
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('schedule-view-timeline').click();
      await page.getByTestId('z29-schedule-timeline').waitFor({ state: 'visible' });
      expect(
        await page.getByTestId('timeline-slot-Bay2-11').getByTestId(apptTestId!).count(),
      ).toBe(1);

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z29-schedule-timeline'), 'Z29-SCHEDULE-TIMELINE.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-schedule-v16-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-schedule-v16-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/counter/schedule');

      // 2. Owner Report Trend Charts
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      const charts = page.getByTestId('z30-report-charts');
      await charts.waitFor({ state: 'visible' });
      const chartsText = await charts.innerText();
      expect(chartsText).toContain('Shop Sales Over Time');
      expect(chartsText).toContain('Parts vs. Labor Breakdown');
      expect(await charts.locator('svg').count()).toBeGreaterThanOrEqual(1);

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(charts, 'Z30-REPORT-CHARTS.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-reports-v16-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-reports-v16-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/counter/reports');

      // 3. Mobile 344px Drawer open/close without overflow
      await page.setViewportSize({ width: 344, height: 882 });
      await page.waitForTimeout(100);
      await page.getByRole('button', { name: 'Open navigation menu' }).click();
      await page.waitForTimeout(150);
      await assertNoOverflowAndZeroContrastViolations(page, 'Mobile 344px drawer open');
      const closeBtn = page.getByRole('button', { name: 'Close navigation drawer' });
      if ((await closeBtn.count()) > 0) {
        await closeBtn.click();
      }

      // 4. Logo removal lifecycle check -> returns 404 after removal
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page.getByTestId('remove-shop-logo-btn').click();
      await expect
        .poll(async () => page.getByTestId('shop-logo-preview').count())
        .toBe(0);
      const afterDeleteRes = await fetch(`${webUrl}/api/v1/public/shops/${seed.shopAId}/logo`);
      expect(afterDeleteRes.status).toBe(404);
    } finally {
      await ctx.close();
    }
  });
});
