/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

async function loginTech(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  await page.getByTestId('demo-tech-login').click();
  await page.waitForURL('**/bay');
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

describe('V1.5 Real-Shop Migration, Bay Diagnostics, Mobile QR & Health Portal (Z22–Z26)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v15-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v15-'));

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

  it('records tire/brake/battery measurements, parses OBD-II DTCs, creates Diag Job, captures Z22 & Z23, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginTech(page, webUrl);
      await page.goto(`${webUrl}/bay/dvi/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });

      const measurementsCard = page.getByTestId('z22-dvi-measurements');
      const dtcsCard = page.getByTestId('z23-dvi-dtcs');
      await measurementsCard.waitFor({ state: 'visible' });
      await dtcsCard.waitFor({ state: 'visible' });

      // Update Rear Left tire/brake + 12V battery load test
      await page.getByTestId('tire-rl-tread').fill('4');
      await page.getByTestId('tire-rl-psi').fill('31');
      await page.getByTestId('brake-rl_mm').fill('5');
      await page.getByTestId('battery-measured-cca').fill('510');
      await page.getByTestId('battery-health-select').selectOption('MARGINAL');

      await page.getByTestId('save-dvi-measurements-btn').click();
      await page.getByTestId('dvi-measurements-saved').waitFor({ state: 'visible' });

      // Parse bulk OBD-II scan report & link P0300 to an RO diagnostic job
      await page
        .getByTestId('dtc-scan-text-input')
        .fill(
          'P0300 Random/Multiple Cylinder Misfire Detected\nU0100 Lost Communication With ECM/PCM',
        );
      await page.getByTestId('parse-dtc-report-btn').click();
      await page.getByTestId('dtc-row-P0300').waitFor({ state: 'visible' });
      await page.getByTestId('dtc-row-U0100').waitFor({ state: 'visible' });

      await page.getByTestId('dtc-create-job-P0300').click();
      await expect
        .poll(async () => page.getByTestId('dtc-row-P0300').innerText())
        .toContain('Diag Job Linked');

      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-dvi-v15-daylight.png') });
      await saveLocatorCloseup(measurementsCard, 'Z22-DVI-MEASUREMENTS.png');
      await saveLocatorCloseup(dtcsCard, 'Z23-DVI-DTCS.png');

      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-dvi-v15-underlift.png') });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, `/bay/dvi/${seed.fiftyLineRoId}`);
    } finally {
      await ctx.close();
    }
  });

  it('renders customer-safe Tire/Brake/Battery visual card & OBD-II DTCs in /approve/[token] with zero cost/GP% leakage, captures Z24, and passes axe-core', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 720, height: 1024 },
    });
    const page = await ctx.newPage();

    try {
      const portalRes = await fetch(
        `${webUrl}/api/v1/portal/${seed.rawApprovalTokenA}`,
      );
      expect(portalRes.status).toBe(200);
      const portalJsonText = await portalRes.text();

      await page.goto(`${webUrl}/approve/${seed.rawApprovalTokenA}`, {
        waitUntil: 'networkidle',
      });
      const pageHtml = await page.content();

      // Zero internal cost/GP%/tech-note keys in unauthenticated Portal payload or SSR HTML
      for (const forbidden of [
        'unit_cost_cents',
        'core_cost_cents',
        'gp_percent',
        'margin_percent',
        'tech_note',
      ]) {
        expect(portalJsonText).not.toContain(forbidden);
        expect(pageHtml).not.toContain(forbidden);
      }

      const healthCard = page.getByTestId('z24-portal-health-card');
      await healthCard.waitFor({ state: 'visible' });
      const cardText = await healthCard.innerText();
      expect(cardText).toContain('4/32');
      expect(cardText).toContain('510');
      expect(cardText).toContain('P0420');
      expect(cardText).toContain('P0300');

      const bodyText = await page.locator('body').innerText();
      expect(bodyText).not.toContain('GP%');
      expect(bodyText).not.toContain('unit_cost_cents');

      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-v15-daylight.png') });
      await saveLocatorCloseup(healthCard, 'Z24-PORTAL-HEALTH-CARD.png');

      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-v15-underlift.png') });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, `/approve/${seed.rawApprovalTokenA}`);
    } finally {
      await ctx.close();
    }
  });

  it('auto-detects Shop-Ware CSV via /counter/import presets, previews CREATE/MERGE rows, commits archive, captures Z25, and passes axe-core', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/import`, { waitUntil: 'networkidle' });

      const presetsCard = page.getByTestId('z25-import-presets');
      await presetsCard.waitFor({ state: 'visible' });
      await page.getByTestId('import-preset-card-SHOP_WARE').waitFor({ state: 'visible' });
      await page.getByTestId('import-preset-card-AUTOLEAP').waitFor({ state: 'visible' });
      await page.getByTestId('import-preset-card-TEKMETRIC').waitFor({ state: 'visible' });
      await page.getByTestId('import-preset-card-SHOPMONKEY').waitFor({ state: 'visible' });
      await page.getByTestId('import-preset-card-MITCHELL1').waitFor({ state: 'visible' });
      await page.getByTestId('import-preset-card-RO_WRITER').waitFor({ state: 'visible' });

      await page.getByTestId('preset-load-sample-SHOP_WARE').click();
      await page.getByTestId('import-source-select').selectOption('AUTO');
      await page.getByTestId('run-dry-run-btn').click();

      await page.getByTestId('dry-run-preview').waitFor({ state: 'visible' });
      const detectedText = await page.getByTestId('dry-run-detected-source').innerText();
      expect(detectedText).toContain('SHOP_WARE');

      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-import-v15-daylight.png') });
      await saveLocatorCloseup(presetsCard, 'Z25-IMPORT-PRESETS.png');

      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-import-v15-underlift.png') });
      await setTheme(page, 'daylight');

      await page.getByTestId('commit-import-btn').click();
      await page.getByTestId('import-commit-summary').waitFor({ state: 'visible' });
      const summaryText = await page.getByTestId('import-commit-summary').innerText();
      expect(summaryText).toContain('Import Committed Successfully');

      await sweepViewportsAndThemes(page, '/counter/import');
    } finally {
      await ctx.close();
    }
  });

  it('renders offline inline SVG QR codes for /bay and /book/[slug] in /counter/settings#bay_qr, captures Z26, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });

      await page.getByTestId('settings-tab-bay_qr').click();
      const qrCard = page.getByTestId('z26-bay-qr');
      await qrCard.waitFor({ state: 'visible' });

      const bayUrlText = await page.getByTestId('qr-url-bay').innerText();
      const bookingUrlText = await page.getByTestId('qr-url-booking').innerText();
      expect(bayUrlText).toContain('/bay');
      expect(bookingUrlText).toContain('/book/');

      // Verify both QR codes are pure inline SVGs with zero third-party network QR hosts
      const svgStats = await page.evaluate(() => {
        const baySvg = document.querySelector('[data-testid="qr-code-bay"] svg, svg[data-testid="qr-code-bay"]');
        const bookSvg = document.querySelector('[data-testid="qr-code-booking"] svg, svg[data-testid="qr-code-booking"]');
        const externalImgs = Array.from(document.querySelectorAll('img')).map((i) => i.src);
        return {
          bayPaths: baySvg?.querySelectorAll('path, rect').length ?? 0,
          bookPaths: bookSvg?.querySelectorAll('path, rect').length ?? 0,
          externalQrImgs: externalImgs.filter(
            (src) =>
              src.includes('qrserver') ||
              src.includes('chart.googleapis') ||
              src.includes('quickchart'),
          ),
        };
      });
      expect(svgStats.bayPaths).toBeGreaterThan(0);
      expect(svgStats.bookPaths).toBeGreaterThan(0);
      expect(svgStats.externalQrImgs).toEqual([]);

      await page.getByTestId('copy-bay-url-btn').click();
      await page.waitForTimeout(100);

      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-qr-daylight.png') });
      await saveLocatorCloseup(qrCard, 'Z26-BAY-QR.png');

      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-qr-underlift.png') });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, '/counter/settings#bay_qr');
    } finally {
      await ctx.close();
    }
  });
});
