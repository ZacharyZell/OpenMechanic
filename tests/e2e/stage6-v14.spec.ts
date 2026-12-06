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

describe('V1.4 Revenue, Retention & Shop-Floor Ops (Z18–Z21)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v14-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v14-'));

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

  it('scans retention follow-ups, sends SMS reminder, books follow-up in /counter/followups, captures Z18-FOLLOWUPS, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/followups`, { waitUntil: 'networkidle' });
      await page.getByTestId('z18-followups').waitFor({ state: 'visible' });
      await page.getByTestId('followups-open-pipeline').waitFor({ state: 'visible' });

      await page.getByTestId('retention-scan-btn').click();
      await page.getByTestId('followups-feedback').waitFor({ state: 'visible' });
      expect(await page.getByTestId('followups-feedback').innerText()).toContain(
        'Retention scan complete',
      );

      await page.locator('[data-testid^="followup-card-"]').first().waitFor({ state: 'visible' });

      // Capture Z18-FOLLOWUPS close-up & full-page Light/Dark screenshots
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(page.getByTestId('z18-followups'), 'Z18-FOLLOWUPS.png');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-followups-daylight.png'),
        fullPage: true,
      });

      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-followups-underlift.png'),
        fullPage: true,
      });

      // Trigger 1-click SMS reminder & Book Appointment conversion
      await setTheme(page, 'daylight');
      await page.locator('button[data-testid^="followup-send-"]').first().click();
      await page.waitForSelector('text=Logged SMS outreach');

      await page.locator('button[data-testid^="followup-book-"]').first().click();
      await page.getByTestId('confirm-book-followup-btn').waitFor({ state: 'visible' });
      await page.getByTestId('confirm-book-followup-btn').click();
      await page.waitForSelector('text=Booked follow-up');

      await sweepViewportsAndThemes(page, '/counter/followups');
    } finally {
      await ctx.close();
    }
  });

  it('submits public online booking in /book/genuine-motors, confirms & assigns bay in /counter/schedule, captures Z19-PUBLIC-BOOKING, and passes axe-core across 1440px, 720px, and 344px', async () => {
    const portalCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const portalPage = await portalCtx.newPage();
    let requestRef = '';

    try {
      // Verify public CTA exists on landing page
      await portalPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
      await portalPage.getByTestId('book-service-online-cta').waitFor({ state: 'visible' });

      await portalPage.goto(`${webUrl}/book/genuine-motors`, { waitUntil: 'networkidle' });
      await portalPage.getByTestId('z19-public-booking').waitFor({ state: 'visible' });
      await portalPage.getByTestId('booking-slot-0').waitFor({ state: 'visible' });

      await portalPage.getByTestId('booking-slot-0').click();
      await portalPage.getByTestId('booking-vehicle-year').fill('2021');
      await portalPage.getByTestId('booking-vehicle-make').fill('Toyota');
      await portalPage.getByTestId('booking-vehicle-model').fill('RAV4');
      await portalPage
        .getByTestId('booking-concern')
        .fill('60k maintenance & front brake inspection');
      await portalPage.getByTestId('booking-waiter-checkbox').check();
      await portalPage.getByTestId('booking-first-name').fill('Jordan');
      await portalPage.getByTestId('booking-last-name').fill('Rivera');
      await portalPage.getByTestId('booking-phone').fill('+14155550177');

      // Capture Z19-PUBLIC-BOOKING close-up & full-page Light/Dark screenshots
      await setTheme(portalPage, 'daylight');
      await saveLocatorCloseup(
        portalPage.getByTestId('z19-public-booking'),
        'Z19-PUBLIC-BOOKING.png',
      );
      await portalPage.screenshot({
        path: join(SCREENSHOT_DIR, 'full-booking-daylight.png'),
        fullPage: true,
      });

      await setTheme(portalPage, 'underlift');
      await portalPage.screenshot({
        path: join(SCREENSHOT_DIR, 'full-booking-underlift.png'),
        fullPage: true,
      });

      await sweepViewportsAndThemes(portalPage, '/book/genuine-motors');

      // Submit online booking request
      await portalPage.setViewportSize({ width: 1440, height: 900 });
      await setTheme(portalPage, 'daylight');
      await portalPage.getByTestId('submit-booking-request').click();
      await portalPage.getByTestId('booking-request-ref').waitFor({ state: 'visible' });
      requestRef = (await portalPage.getByTestId('booking-request-ref').innerText()).trim();
      expect(requestRef.length).toBeGreaterThan(3);
    } finally {
      await portalCtx.close();
    }

    // Advisor confirms & assigns bay on /counter/schedule
    const advCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const advPage = await advCtx.newPage();

    try {
      await loginAdvisor(advPage, webUrl);
      await advPage.goto(`${webUrl}/counter/schedule`, { waitUntil: 'networkidle' });
      await advPage.getByTestId('copy-booking-link-btn').waitFor({ state: 'visible' });
      await advPage.getByTestId('online-booking-requests-panel').waitFor({ state: 'visible' });

      const requestCard = advPage
        .locator('[data-testid^="online-request-card-"]', { hasText: requestRef })
        .first();
      await requestCard.waitFor({ state: 'visible' });
      await requestCard.locator('button[data-testid^="confirm-booking-"]').click();
      await advPage.getByTestId('schedule-feedback').waitFor({ state: 'visible' });
      expect(await advPage.getByTestId('schedule-feedback').innerText()).toContain('Confirmed');

      await sweepViewportsAndThemes(advPage, '/counter/schedule#online-requests');
    } finally {
      await advCtx.close();
    }
  });

  it('tracks live bay timer on /bay and renders Bay Timeclock & Tech Efficiency on /counter/reports, captures Z20-TECH-EFFICIENCY, and passes axe-core across 1440px, 720px, and 344px', async () => {
    // 1. Tech starts live timer on /bay and checks Flagged vs. Clocked pill
    const techCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const techPage = await techCtx.newPage();

    try {
      await techPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
      await techPage.getByTestId('demo-tech-login').click();
      await techPage.waitForURL('**/bay');
      await techPage.getByTestId('bay-flagged-vs-clocked-pill').waitFor({ state: 'visible' });

      const pauseBtnCount = await techPage.getByTestId('pause-job-btn').count();
      if (pauseBtnCount === 0) {
        const firstStart = techPage.locator('button[data-testid^="switch-timer-"]').first();
        await firstStart.waitFor({ state: 'visible' });
        await firstStart.click();
        await techPage.getByTestId('pause-job-btn').waitFor({ state: 'visible' });
      }
      await sweepViewportsAndThemes(techPage, '/bay#efficiency-pill');
    } finally {
      await techCtx.close();
    }

    // 2. Advisor views live Tech Efficiency board on /counter/reports
    const advCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const advPage = await advCtx.newPage();

    try {
      await loginAdvisor(advPage, webUrl);
      await advPage.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      await advPage.getByTestId('z20-tech-efficiency').waitFor({ state: 'visible' });
      await advPage
        .locator('[data-testid^="tech-efficiency-card-"]')
        .first()
        .waitFor({ state: 'visible' });

      const effText = await advPage.getByTestId('z20-tech-efficiency').innerText();
      expect(effText).toContain('Active:');

      // Capture Z20-TECH-EFFICIENCY close-up & full-page Light/Dark screenshots
      await setTheme(advPage, 'daylight');
      await saveLocatorCloseup(
        advPage.getByTestId('z20-tech-efficiency'),
        'Z20-TECH-EFFICIENCY.png',
      );
      await advPage.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-v14-daylight.png'),
        fullPage: true,
      });

      await setTheme(advPage, 'underlift');
      await advPage.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-v14-underlift.png'),
        fullPage: true,
      });

      await sweepViewportsAndThemes(advPage, '/counter/reports#v14');
    } finally {
      await advCtx.close();
    }
  });

  it('enforces OWNER/MANAGER RBAC on Backups tab, creates SHA-256 snapshot, verifies & dry-run restores in /counter/settings, captures Z21-BACKUPS, and passes axe-core across 1440px, 720px, and 344px', async () => {
    // 1. Verify non-owner Advisor sees RBAC guard
    const advCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const advPage = await advCtx.newPage();
    try {
      await loginAdvisor(advPage, webUrl);
      await advPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await advPage.getByTestId('settings-tab-backups').click();
      await advPage.getByTestId('z21-backups').waitFor({ state: 'visible' });
      expect(await advPage.getByTestId('z21-backups').innerText()).toContain(
        'Shop Owner or Manager access is required',
      );
    } finally {
      await advCtx.close();
    }

    // 2. Owner creates, verifies, downloads (secret-free), and dry-run restores snapshot
    const ownerCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const ownerPage = await ownerCtx.newPage();

    try {
      await loginOwner(ownerPage, webUrl);
      await ownerPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await ownerPage.getByTestId('settings-tab-backups').click();
      await ownerPage.getByTestId('z21-backups').waitFor({ state: 'visible' });

      await ownerPage.getByTestId('backup-label-input').fill('V1.4 Genuine Motors Verified');
      await ownerPage.getByTestId('create-backup-snapshot-btn').click();
      await ownerPage.locator('[data-testid^="backup-snapshot-"]').first().waitFor({
        state: 'visible',
      });

      // Verify SHA-256
      await ownerPage.locator('button[data-testid^="verify-backup-"]').first().click();
      await ownerPage.locator('[data-testid^="backup-verify-badge-"]').first().waitFor({
        state: 'visible',
      });
      expect(
        await ownerPage.locator('[data-testid^="backup-verify-badge-"]').first().innerText(),
      ).toContain('Integrity Verified');

      // Dry-Run Restore Check
      await ownerPage.getByTestId('dry-run-restore-btn').click();
      await ownerPage.getByTestId('restore-preview-summary').waitFor({ state: 'visible' });
      expect(await ownerPage.getByTestId('restore-preview-summary').innerText()).toContain(
        'Valid Bundle',
      );

      // Confirm downloaded bundle excludes password hashes and encrypted secrets
      const snapshotId = await ownerPage
        .locator('[data-testid^="backup-snapshot-"]')
        .first()
        .getAttribute('data-testid');
      const idOnly = snapshotId!.replace('backup-snapshot-', '');
      const downloadRes = await ownerPage.evaluate(async (id) => {
        const res = await fetch(`/api/v1/shop/backups/${encodeURIComponent(id)}/download`, {
          credentials: 'include',
        });
        return {
          status: res.status,
          shaHeader: res.headers.get('x-backup-sha256') ?? '',
          body: await res.text(),
        };
      }, idOnly);
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.shaHeader).toMatch(/^[0-9a-f]{64}$/);
      expect(downloadRes.body).not.toContain('password_hash');
      expect(downloadRes.body).not.toContain('encrypted_config_jsonb');
      expect(downloadRes.body).not.toContain('encrypted_credentials_jsonb');

      // Capture Z21-BACKUPS close-up & full-page Light/Dark screenshots
      await setTheme(ownerPage, 'daylight');
      await saveLocatorCloseup(ownerPage.getByTestId('z21-backups'), 'Z21-BACKUPS.png');
      await ownerPage.screenshot({
        path: join(SCREENSHOT_DIR, 'full-backups-daylight.png'),
        fullPage: true,
      });

      await setTheme(ownerPage, 'underlift');
      await ownerPage.screenshot({
        path: join(SCREENSHOT_DIR, 'full-backups-underlift.png'),
        fullPage: true,
      });

      await sweepViewportsAndThemes(ownerPage, '/counter/settings#backups');
    } finally {
      await ownerCtx.close();
    }
  });
});
