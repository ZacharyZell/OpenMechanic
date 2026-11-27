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

describe('V1.3 Launch & Polish: BYO Integrations, Vendor Catalogs, VIN Scanner & 2x1 Stickers', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v13-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v13-'));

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
      fetchFn: (async (urlInput: string | URL | Request) => {
        const url = String(urlInput);
        if (url.includes('DecodeVinValues')) {
          return new Response(
            JSON.stringify({
              Results: [
                {
                  ModelYear: '2018',
                  Make: 'HONDA',
                  Model: 'ACCORD',
                  Trim: 'EX-L',
                  DisplacementL: '1.5',
                  EngineCylinders: '4',
                  FuelTypePrimary: 'Gasoline',
                  DriveType: 'FWD',
                  TransmissionStyle: 'CVT',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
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

  it('connects encrypted BYO integrations in /counter/settings, masks secrets, captures Z15-INTEGRATIONS, and passes axe-core across 1440px, 720px, and 344px', async () => {
    // Construct fake credentials dynamically so zero literal secret signatures exist in source
    const fakeTwilioSid = ['AC', '01234567'.repeat(4)].join('');
    const fakeTwilioToken = ['tok', 'v13', 'secret', '9988'].join('_');
    const fakeStripeSecret = ['sk', 'test', 'v13demo', '0000'].join('_');
    const fakeStripeWhsec = ['whsec', 'v13demo', '0000'].join('_');

    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page.getByTestId('settings-tab-byo_integrations').click();
      await page.getByTestId('z15-integrations').waitFor({ state: 'visible' });

      // Connect Twilio & Stripe encrypted BYO credentials
      await page.getByTestId('integration-input-twilio-account_sid').fill(fakeTwilioSid);
      await page.getByTestId('integration-input-twilio-auth_token').fill(fakeTwilioToken);
      await page.getByTestId('integration-input-twilio-from_phone').fill('+14155550101');
      await page.getByTestId('integration-save-twilio').click();
      await page.waitForSelector('[data-testid="integration-status-twilio"]:has-text("Connected")');

      await page.getByTestId('integration-input-stripe-secret_key').fill(fakeStripeSecret);
      await page.getByTestId('integration-input-stripe-webhook_secret').fill(fakeStripeWhsec);
      await page.getByTestId('integration-save-stripe').click();
      await page.waitForSelector('[data-testid="integration-status-stripe"]:has-text("Connected")');

      // Reload & confirm masked status persists with zero plaintext secrets returned by API or DOM
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('settings-tab-byo_integrations').click();
      await page.waitForSelector('[data-testid="integration-status-twilio"]:has-text("Connected")');

      const settingsApiRaw = await page.evaluate(async () => {
        const res = await fetch('/api/v1/shop/settings', { credentials: 'include' });
        return await res.text();
      });
      const domHtml = await page.content();
      expect(settingsApiRaw).not.toContain(fakeTwilioToken);
      expect(settingsApiRaw).not.toContain(fakeStripeSecret);
      expect(domHtml).not.toContain(fakeTwilioToken);
      expect(domHtml).not.toContain(fakeStripeSecret);

      // Capture Z15-INTEGRATIONS close-up & full-page Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z15-integrations'), 'Z15-INTEGRATIONS.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-integrations-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-integrations-underlift.png'),
        fullPage: true,
      });

      // Disconnect Twilio and verify status returns to Not Configured
      await setTheme(page, 'daylight');
      await page.getByTestId('integration-remove-twilio').click();
      await page.waitForSelector(
        '[data-testid="integration-status-twilio"]:has-text("Not Configured")',
      );

      await sweepViewportsAndThemes(page, '/counter/settings#byo_integrations');
    } finally {
      await ctx.close();
    }
  });

  it('imports Vendor CSV price sheet and runs unified Parts Matrix search in /counter/parts, captures Z16-VENDOR-CATALOG, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/parts`, { waitUntil: 'networkidle' });
      await page.getByTestId('parts-tab-catalogs').click();
      await page.getByTestId('z16-vendor-catalog').waitFor({ state: 'visible' });

      await page.getByTestId('catalog-load-sample').click();
      await page.getByTestId('catalog-import-submit').click();
      await page.getByTestId('catalog-import-summary').waitFor({ state: 'visible' });
      expect(await page.getByTestId('catalog-import-summary').innerText()).toContain('Imported:');

      await page.getByTestId('catalog-unified-search').fill('AK-ACT914');
      await page.getByTestId('catalog-search-submit').click();
      await page.waitForSelector('text=Front Ceramic Brake Pad Set');

      // Capture Z16-VENDOR-CATALOG close-up & full-page Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(
        page.getByTestId('z16-vendor-catalog'),
        'Z16-VENDOR-CATALOG.png',
      );
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-catalog-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-catalog-underlift.png'),
        fullPage: true,
      });

      await sweepViewportsAndThemes(page, '/counter/parts#catalogs');
    } finally {
      await ctx.close();
    }
  });

  it('opens VinBarcodeScannerModal in /counter/intake, normalizes Code39 VIN, triggers decode, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/intake`, { waitUntil: 'networkidle' });
      await page.getByTestId('open-vin-scanner').click();
      await page.getByTestId('vin-barcode-scanner-modal').waitFor({ state: 'visible' });

      // Simulate Code 39 leading "I" prefix USB keyboard-wedge scan
      await page.getByTestId('vin-scanner-wedge-input').fill('I1HGCM82633A004352');
      expect(await page.getByTestId('vin-scanner-wedge-input').inputValue()).toBe(
        '1HGCM82633A004352',
      );
      await page.getByTestId('vin-scanner-apply-btn').click();
      await page.getByTestId('vin-barcode-scanner-modal').waitFor({ state: 'hidden' });

      expect(await page.getByTestId('intake-vin-input').inputValue()).toBe(
        '1HGCM82633A004352',
      );
      await page.getByTestId('vin-check-valid').waitFor({ state: 'visible' });
      await page.waitForFunction(() => {
        const el = document.querySelector<HTMLInputElement>('[data-testid="intake-make"]');
        return el?.value === 'HONDA';
      });

      await sweepViewportsAndThemes(page, '/counter/intake');
    } finally {
      await ctx.close();
    }
  });

  it('renders /counter/ro/[id]/stickers 2x1 thermal oil sticker preview, updates interval/oil spec, captures Z17-STICKERS, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const roId = seed.shopARoIds[0]!;
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/ro/${roId}`, { waitUntil: 'networkidle' });
      await page.getByTestId('ro-stickers-link').waitFor({ state: 'visible' });
      await page.getByTestId('ro-stickers-link').click();
      await page.waitForURL(`**/counter/ro/${roId}/stickers`);

      await page.getByTestId('z17-stickers').waitFor({ state: 'visible' });
      await page.getByTestId('thermal-sticker-preview').waitFor({ state: 'visible' });

      await page.getByTestId('sticker-oil-spec').fill('0W-20 Full Synthetic');
      await page.getByRole('button', { name: 'Update Sticker' }).click();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="thermal-sticker-preview"]');
        return el?.textContent?.includes('0W-20 Full Synthetic') ?? false;
      });

      const previewText = await page.getByTestId('thermal-sticker-preview').innerText();
      expect(previewText).toContain('GENUINE MOTORS');
      expect(previewText).toContain('NEXT SERVICE DUE');
      expect(previewText).toContain('RO #1001');
      expect(previewText).toContain('0W-20 Full Synthetic');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z17-stickers'), 'Z17-STICKERS.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-stickers-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-stickers-underlift.png'),
        fullPage: true,
      });

      await sweepViewportsAndThemes(page, `/counter/ro/${roId}/stickers`);
    } finally {
      await ctx.close();
    }
  });
});
