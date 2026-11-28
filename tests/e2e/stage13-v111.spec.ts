/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

describe('V1.11 Unified Login Mode Toggle, Capability Isolation & Bidirectional Driver Switch (Z51)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v111-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v111-'));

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

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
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

  it('defaults / to Shop Staff, cleanly isolates Customer / Driver mode (?mode=driver), normalizes approval URLs, and supports bidirectional return via DriverAppShell (Z51)', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });

      const toggle = page.getByTestId('login-mode-toggle');
      const staffBtn = page.getByTestId('login-mode-staff');
      const driverBtn = page.getByTestId('login-mode-driver');

      await toggle.waitFor({ state: 'visible' });
      expect(await staffBtn.getAttribute('aria-pressed')).toBe('true');
      expect(await driverBtn.getAttribute('aria-pressed')).toBe('false');

      // Existing staff mode CTAs preserved cleanly
      await page.getByTestId('book-service-online-cta').waitFor({ state: 'visible' });
      await page.getByTestId('driver-app-cta').waitFor({ state: 'visible' });
      await page.getByTestId('demo-advisor-login').waitFor({ state: 'visible' });
      await page.getByTestId('demo-tech-login').waitFor({ state: 'visible' });
      await page.getByTestId('demo-owner-login').waitFor({ state: 'visible' });

      await page.setViewportSize({ width: 1440, height: 1000 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-home-staff-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-home-staff-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, '/?mode=staff (Z51)');

      // Switch to Customer / Driver mode and assert strict capability isolation
      await page.setViewportSize({ width: 1440, height: 900 });
      await driverBtn.click();
      await page.waitForURL('**/?mode=driver');
      expect(await driverBtn.getAttribute('aria-pressed')).toBe('true');
      expect(await staffBtn.getAttribute('aria-pressed')).toBe('false');

      await page.getByTestId('driver-mode-directory-btn').waitFor({ state: 'visible' });
      await page.getByTestId('driver-mode-diagnose-btn').waitFor({ state: 'visible' });
      await page.getByTestId('driver-mode-book-btn').waitFor({ state: 'visible' });
      await page.getByTestId('driver-mode-token-input').waitFor({ state: 'visible' });
      await page.getByTestId('driver-mode-token-submit').waitFor({ state: 'visible' });

      // Staff login, demo accounts, setup banners, and shop launch cards must NOT be in DOM
      expect(await page.getByTestId('demo-advisor-login').count()).toBe(0);
      expect(await page.getByTestId('demo-tech-login').count()).toBe(0);
      expect(await page.getByTestId('demo-owner-login').count()).toBe(0);
      expect(await page.getByTestId('setup-wizard-banner').count()).toBe(0);
      expect(await page.getByTestId('driver-app-card').count()).toBe(0);
      expect(await page.getByText('Open Counter').count()).toBe(0);
      expect(await page.getByText('Open Bay PWA').count()).toBe(0);
      expect(await page.getByText('Service Counter').count()).toBe(0);

      await page.setViewportSize({ width: 1440, height: 1000 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-home-driver-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-home-driver-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // Capture 1:1 close-up of the Unified Entry Card with mode toggle in Customer / Driver state
      const entryCard = toggle.locator('xpath=ancestor::div[1]');
      await saveLocatorCloseup(entryCard, 'Z51-UNIFIED-LOGIN-TOGGLE.png');

      await sweepViewportsAndThemes(page, '/?mode=driver (Z51)');

      // Direct ?mode=driver load + approval link extraction
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${webUrl}/?mode=driver`, { waitUntil: 'networkidle' });
      await page.getByTestId('driver-mode-token-submit').click();
      await page
        .getByText('Enter the approval code or link sent by your shop.')
        .waitFor({ state: 'visible' });

      await page
        .getByTestId('driver-mode-token-input')
        .fill(`https://shop.openmechanic.local/approve/${seed.rawApprovalTokenA}?utm=sms`);
      await page.getByTestId('driver-mode-token-submit').click();
      await page.waitForURL(`**/approve/${seed.rawApprovalTokenA}`);

      // Bidirectional return via DriverAppShell across narrow & desktop
      await page.goto(`${webUrl}/?mode=driver`, { waitUntil: 'networkidle' });
      await page.getByTestId('driver-mode-directory-btn').click();
      await page.waitForURL('**/drivers');
      await sweepViewportsAndThemes(page, '/drivers header switchback (Z51)');

      await page.setViewportSize({ width: 344, height: 882 });
      const switchToStaff = page.getByTestId('driver-switch-to-staff');
      await switchToStaff.waitFor({ state: 'visible' });
      await switchToStaff.click();
      await page.waitForURL('**/?mode=staff');
      expect(await page.getByTestId('login-mode-staff').getAttribute('aria-pressed')).toBe('true');
    } finally {
      await ctx.close();
    }
  });

  it('routes TECH email/password login to /bay and SERVICE_ADVISOR email/password login to /counter', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      // TECH sign-in -> /bay
      await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByLabel('Work Email').fill('tech@shopa.local');
      await page.getByLabel('Password').fill('demo1234');
      await page.getByRole('button', { name: 'Sign In', exact: true }).click();
      await page.waitForURL('**/bay');

      // Log out and sign in as SERVICE_ADVISOR -> /counter
      await page.evaluate(async () => {
        await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include' });
      });
      await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByLabel('Work Email').fill('advisor@shopa.local');
      await page.getByLabel('Password').fill('demo1234');
      await page.getByRole('button', { name: 'Sign In', exact: true }).click();
      await page.waitForURL('**/counter');
    } finally {
      await ctx.close();
    }
  });
});
