/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import { createDbPool, runMigrations, seedTwoShops, type SeedResult } from '@openmechanic/db';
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

async function saveLocatorCloseup(locator: Parameters<typeof saveCloseupToDir>[0], filename: string) {
  return saveCloseupToDir(locator, SCREENSHOT_DIR, filename);
}

async function loginAdvisor(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  await page.getByTestId('demo-advisor-login').click();
  await page.waitForURL('**/counter');
}

describe('Stage 3 V1.1 Features: Settings, Legacy Importer, BAR Print & Shop FSM Search', () => {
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

  const UPDATED_WARRANTY =
    '24-month / 24,000-mile Genuine Motors Nationwide Warranty (BAR Compliant)';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v11-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v11-'));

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
        return new Response(
          JSON.stringify({
            results: [
              {
                NHTSACampaignNumber: '23V858000',
                Component: 'FUEL SYSTEM, GASOLINE',
                Summary: 'Fuel pump impeller may deform under high heat.',
                Consequence: 'Engine stall while driving.',
                Remedy: 'Dealers will replace the fuel pump module free of charge.',
                ParkIt: false,
                ParkOutside: false,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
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
      ['--filter', '@openmechanic/web', 'exec', 'next', 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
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
      await Promise.race([browser.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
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
      await Promise.race([apiApp.close().catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
    }
    await Promise.allSettled([appPool?.end(), portalPool?.end(), adminPool?.end()]);
    if (pgDataDir) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', pgDataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore stop errors
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('loads Genuine Motors in /counter/settings, updates warranty + audit log, captures Z9-SETTINGS, and passes axe-core at 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page.getByTestId('z9-settings').waitFor({ state: 'visible' });

      expect(await page.getByTestId('settings-shop-name').inputValue()).toBe('Genuine Motors');
      expect(await page.getByTestId('settings-shop-address').inputValue()).toContain('68 Hamilton Dr');

      await page.getByTestId('settings-warranty-terms').fill(UPDATED_WARRANTY);
      await page.getByTestId('save-shop-profile').click();
      await page.getByTestId('settings-success-badge').waitFor({ state: 'visible' });

      await page.reload({ waitUntil: 'networkidle' });
      expect(await page.getByTestId('settings-warranty-terms').inputValue()).toBe(UPDATED_WARRANTY);

      const auditCheck = await adminPool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM audit_logs
         WHERE shop_id = $1 AND action = 'UPDATE_SHOP_SETTINGS'`,
        [seed.shopAId],
      );
      expect(Number(auditCheck.rows[0]?.count ?? '0')).toBeGreaterThanOrEqual(1);

      // Capture Z9-SETTINGS close-up & full-page Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z9-settings'), 'Z9-SETTINGS.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-settings-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-settings-underlift.png'),
        fullPage: true,
      });

      // Responsive & axe-core color-contrast sweep across 1440px, 720px, and 344px in both themes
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
            `/counter/settings ${vp.name} [${theme}]`,
          );
        }
      }
    } finally {
      await ctx.close();
    }
  });

  it('executes /counter/import CSV dry-run, commits legacy ROs, searches Legacy Archive, and captures Z11-IMPORTER', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/import`, { waitUntil: 'networkidle' });
      await page.getByTestId('z11-importer').waitFor({ state: 'visible' });

      await page.getByTestId('load-sample-csv-btn').click();
      await page.getByTestId('run-dry-run-btn').click();
      await page.getByTestId('dry-run-preview').waitFor({ state: 'visible' });
      expect(await page.getByTestId('dry-run-preview').innerText()).toContain('2');

      // Capture Z11-IMPORTER close-up & full-page Light/Dark screenshots with dry-run preview active
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z11-importer'), 'Z11-IMPORTER.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-import-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-import-underlift.png'),
        fullPage: true,
      });

      // Commit import & verify via Legacy Archive Search
      await setTheme(page, 'daylight');
      await page.getByTestId('commit-import-btn').click();
      await page.getByTestId('import-commit-summary').waitFor({ state: 'visible' });

      await page.getByTestId('import-tab-archive').click();
      await page.getByTestId('archive-search-input').fill('Marcus');
      await page.getByTestId('archive-search-btn').click();
      await page.getByTestId('archive-row-RO-9002').waitFor({ state: 'visible' });
      expect(await page.getByTestId('archive-row-RO-9002').innerText()).toContain('Marcus Vance');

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
            `/counter/import ${vp.name} [${theme}]`,
          );
        }
      }
    } finally {
      await ctx.close();
    }
  });

  it('renders /counter/ro/[id]/print with Genuine Motors BAR disclosures and zero internal cost/GP% strings + captures Z10-PRINT-BAR', async () => {
    const roId = seed.shopARoIds[0]!;
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/ro/${roId}/print`, { waitUntil: 'networkidle' });
      await page.getByTestId('z10-print-bar').waitFor({ state: 'visible' });

      const printText = await page.getByTestId('z10-print-bar').innerText();
      expect(printText).toContain('Genuine Motors');
      expect(printText).toContain('68 Hamilton Dr');
      expect(printText).toContain('BAR ARD #');
      expect(printText).toContain('EPA #');
      expect(printText).toContain(UPDATED_WARRANTY);

      // Verify zero internal cost or GP% leakage in both API print-payload JSON and rendered HTML/text
      const apiPayloadText = await page.evaluate(async (id) => {
        const res = await fetch(`/api/v1/repair-orders/${encodeURIComponent(id)}/print-payload`, {
          credentials: 'include',
        });
        return await res.text();
      }, roId);
      const htmlText = await page.content();

      for (const forbidden of [
        'unit_cost_cents',
        'core_cost_cents',
        'vendor_id',
        'total_gp_percent',
        'parts_gp_percent',
        'labor_gp_percent',
        'flagged_hours',
        'tech_note',
        'GP%',
      ]) {
        expect(apiPayloadText, `API print-payload leaked ${forbidden}`).not.toContain(forbidden);
        expect(printText, `Rendered print view leaked ${forbidden}`).not.toContain(forbidden);
        expect(htmlText, `Print DOM/HTML leaked ${forbidden}`).not.toContain(forbidden);
      }

      // Capture Z10-PRINT-BAR & full Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z10-print-bar').locator('.print-paper'), 'Z10-PRINT-BAR.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-print-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-print-underlift.png'),
        fullPage: true,
      });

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
            `/counter/ro/${roId}/print ${vp.name} [${theme}]`,
          );
        }
      }
    } finally {
      await ctx.close();
    }
  });

  it('uploads and searches shop-owned FSM manual inside /counter/ro/[id] Repair Info tab', async () => {
    const roId = seed.shopARoIds[0]!;
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/ro/${roId}`, { waitUntil: 'networkidle' });
      await page.getByTestId('ro-print-link').waitFor({ state: 'visible' });

      await page.getByTestId('split-tab-repair').click();
      await page.getByTestId('shop-fsm-section').waitFor({ state: 'visible' });

      await page.getByTestId('toggle-fsm-upload').click();
      await page.getByTestId('fsm-title-input').fill('2018 Accord Brake Torque Specs');
      await page
        .getByTestId('fsm-content-input')
        .fill('Torque caliper bracket bolts to 108 Nm (80 lb-ft). Lubricate slide pins.');
      await page.getByTestId('fsm-upload-submit').click();

      await page.waitForSelector('text=Shop-Owned FSM Manuals (1)');

      await page.getByTestId('fsm-search-input').fill('bracket bolts');
      await page.getByTestId('fsm-search-btn').click();
      await page.getByTestId('fsm-search-results').waitFor({ state: 'visible' });

      const snippetText = await page.getByTestId('fsm-search-results').innerText();
      expect(snippetText).toContain('2018 Accord Brake Torque Specs');
      expect(snippetText).toContain('108 Nm');
    } finally {
      await ctx.close();
    }
  });
});
