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

describe('V1.2 Owner Command Center: Reports, CRM/Fleet & Schedule/Comms', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v12-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v12-'));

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

  it('renders /counter/reports KPIs, CA § 226.2 payroll + CSV export, Fleet Net-30 A/R Aging, captures Z12-REPORTS, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      await page.getByTestId('z12-reports').waitFor({ state: 'visible' });
      await page.getByTestId('kpi-aro').waitFor({ state: 'visible' });
      await page.getByTestId('payroll-226-disclaimer').waitFor({ state: 'visible' });

      const reportText = await page.getByTestId('z12-reports').innerText();
      expect(reportText).toContain('226.2');
      expect(reportText).toContain('North Bay Fleet & Contracting');
      expect(reportText).toContain('Net 30');

      const csvCheck = await page.evaluate(async () => {
        const res = await fetch('/api/v1/reports/payroll.csv', { credentials: 'include' });
        return {
          status: res.status,
          contentType: res.headers.get('content-type') ?? '',
          body: await res.text(),
        };
      });
      expect(csvCheck.status).toBe(200);
      expect(csvCheck.contentType).toContain('text/csv');
      expect(csvCheck.body).toContain('226.2');

      // Trigger UI export button as well
      await page.getByTestId('export-payroll-csv-btn').click();

      // Capture Z12-REPORTS close-up & full-page Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z12-reports'), 'Z12-REPORTS.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-underlift.png'),
        fullPage: true,
      });

      await sweepViewportsAndThemes(page, '/counter/reports');
    } finally {
      await ctx.close();
    }
  });

  it('searches customers & fleets in /counter/customers, updates vehicle labor rate override, re-quotes declined job into RO, captures Z13-CRM-FLEET, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const declinedOwnerRes = await adminPool.query<{ customer_id: string }>(
      `SELECT ro.customer_id
       FROM jobs j
       JOIN repair_orders ro ON ro.id = j.ro_id
       WHERE j.shop_id = $1 AND j.approval_status = 'DECLINED'
       LIMIT 1`,
      [seed.shopAId],
    );
    const declinedCustomerId = declinedOwnerRes.rows[0]?.customer_id;
    expect(declinedCustomerId).toBeTruthy();

    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/customers`, { waitUntil: 'networkidle' });
      await page.getByTestId('z13-crm-fleet').waitFor({ state: 'visible' });

      // Search Fleet account and update vehicle labor rate override
      await page.getByTestId('crm-filter-FLEET').click();
      await page.getByTestId('crm-search-input').fill('North Bay');
      await page.waitForSelector('text=North Bay Fleet & Contracting');
      await page.locator('button[data-testid^="crm-customer-"]').first().click();
      await page.waitForSelector('text=Silverado');

      const rateInput = page.locator('input[data-testid^="vehicle-rate-input-"]').first();
      await rateInput.fill('175.00');
      await page.locator('button[data-testid^="save-vehicle-rate-"]').first().click();
      await page.getByTestId('crm-feedback-banner').waitFor({ state: 'visible' });
      expect(await page.getByTestId('crm-feedback-banner').innerText()).toContain('$175.00');

      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('crm-filter-FLEET').click();
      await page.locator('button[data-testid^="crm-customer-"]').first().click();
      await page.waitForSelector('text=Silverado');
      expect(await page.locator('input[data-testid^="vehicle-rate-input-"]').first().inputValue()).toBe('175.00');

      // Switch to customer with DECLINED job, capture Z13-CRM-FLEET, and re-quote into RO
      await page.getByTestId('crm-filter-ALL').click();
      await page.getByTestId('crm-search-input').fill('');
      await page.getByTestId(`crm-customer-${declinedCustomerId}`).click();
      await page.locator('button[data-testid^="requote-btn-"]').first().waitFor({ state: 'visible' });

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z13-crm-fleet'), 'Z13-CRM-FLEET.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-customers-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-customers-underlift.png'),
        fullPage: true,
      });

      await setTheme(page, 'daylight');
      await page.locator('button[data-testid^="requote-btn-"]').first().click();
      await page.getByTestId('crm-open-requoted-ro').waitFor({ state: 'visible' });
      expect(await page.getByTestId('crm-feedback-banner').innerText()).toContain('Re-quoted');

      await sweepViewportsAndThemes(page, '/counter/customers');
    } finally {
      await ctx.close();
    }
  });

  it('books appointment, executes 1-click Check In -> Open RO, sends advisor SMS/comms message in /counter/schedule, captures Z14-SCHEDULE-COMMS, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/schedule`, { waitUntil: 'networkidle' });
      await page.getByTestId('z14-schedule-comms').waitFor({ state: 'visible' });

      // Seeded appointments render & unified SMS Inbox link is visible
      await page.locator('[data-testid^="appointment-card-"]').first().waitFor({ state: 'visible' });
      await page.getByTestId('schedule-open-sms-inbox-link').waitFor({ state: 'visible' });

      // Book a new appointment via modal
      await page.getByTestId('open-book-appointment').click();
      await page.getByTestId('book-appointment-modal').waitFor({ state: 'visible' });
      await page.getByTestId('appt-concern-input').fill('V1.2 QA Brake Fluid & Alignment');
      await page.getByTestId('submit-book-appointment').click();
      await page.getByTestId('schedule-feedback').waitFor({ state: 'visible' });

      const newApptCard = page
        .locator('[data-testid^="appointment-card-"]', {
          hasText: 'V1.2 QA Brake Fluid & Alignment',
        })
        .first();
      await newApptCard.waitFor({ state: 'visible' });

      // Capture Z14-SCHEDULE-COMMS close-up & full-page Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(
        page.getByTestId('z14-schedule-comms'),
        'Z14-SCHEDULE-COMMS.png',
      );
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-schedule-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-schedule-underlift.png'),
        fullPage: true,
      });

      // 1-click Check In -> Open RO
      await setTheme(page, 'daylight');
      await newApptCard.locator('button[data-testid^="checkin-btn-"]').click();
      await page.getByTestId('checkin-open-ro-link').waitFor({ state: 'visible' });
      expect(await page.getByTestId('schedule-feedback').innerText()).toContain('Checked in');

      // Send Advisor-Routed 2-Way SMS/Comms Message via unified /counter/inbox
      await page.getByTestId('schedule-open-sms-inbox-link').click();
      await page.waitForURL('**/counter/inbox');
      await page.getByTestId('z56-sms-inbox').waitFor({ state: 'visible' });
      await page.locator('[data-testid^="inbox-message-bubble-"]').first().waitFor({ state: 'visible' });
      const uniqueSms = `Bay 1 check-in confirmed at ${Date.now()} — Genuine Motors`;
      await page.getByTestId('inbox-compose-input').fill(uniqueSms);
      await page.getByTestId('inbox-send-btn').click();
      await page.locator('[data-testid^="inbox-message-bubble-"]', { hasText: uniqueSms }).waitFor({
        state: 'visible',
      });
      await page.getByTestId('inbox-sms-uri-fallback').waitFor({ state: 'visible' });

      await sweepViewportsAndThemes(page, '/counter/inbox');
    } finally {
      await ctx.close();
    }
  });
});
