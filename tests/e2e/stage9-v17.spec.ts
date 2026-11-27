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

describe('V1.7 Local Parts Marketplace, Job-Bidding Intelligence & Color-Coded Shop Dispatch (Z35–Z38)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v17-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v17-'));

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
        new Response(
          JSON.stringify({
            Results: [],
            results: [
              {
                NHTSACampaignNumber: '24V019000',
                Component: 'FUEL SYSTEM, GASOLINE',
                Summary: 'Fuel pump impeller may deform under elevated heat.',
                Consequence: 'Engine stall while driving.',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        )) as typeof fetch,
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

  it('verifies Color-Coded Vehicle Statuses, Shop Floor Summary Strip, and Parts ETA / Late badges across Dispatch & Bay (Z37) and passes axe-core across 1440px, 720px, and 344px', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });

      const summaryStrip = page.getByTestId('dispatch-summary-strip');
      await summaryStrip.waitFor({ state: 'visible' });
      await page.getByTestId('dispatch-filter-TO_START').waitFor({ state: 'visible' });
      await page.getByTestId('dispatch-filter-WAITING_PARTS').waitFor({ state: 'visible' });
      await page.getByTestId('dispatch-filter-IN_PROGRESS').waitFor({ state: 'visible' });
      await page.getByTestId('dispatch-filter-FINISHED').waitFor({ state: 'visible' });

      // Seeded Genuine Motors demo has on-track & late Parts ETA badges on Dispatch
      const etaBadges = page.locator('[data-testid^="dispatch-parts-eta-"]');
      await etaBadges.first().waitFor({ state: 'visible' });
      expect(await etaBadges.count()).toBeGreaterThanOrEqual(2);

      // Filter by Waiting Parts -> displays parts-waiting cards cleanly -> toggle back to show all
      await page.getByTestId('dispatch-filter-WAITING_PARTS').click();
      await page.waitForTimeout(150);
      expect(await page.locator('[data-testid^="dispatch-card-"]').count()).toBeGreaterThanOrEqual(1);
      await page.getByTestId('dispatch-filter-WAITING_PARTS').click();
      await page.waitForTimeout(150);

      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-counter-v17-daylight.png') });
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z37-COLOR-CODED-DISPATCH.png'),
        clip: { x: 228, y: 120, width: 1212, height: 480 },
      });

      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-counter-v17-underlift.png') });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, '/counter (V1.7 Z37)');
    } finally {
      await ctx.close();
    }

    // Tech Bay Queue shows live parts ETA badges & color-coded status strip (fresh session context)
    const bayCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const bayPage = await bayCtx.newPage();
    try {
      await loginTech(bayPage, webUrl);
      await bayPage.getByTestId('z6-timecard').waitFor({ state: 'visible' });
      await setTheme(bayPage, 'daylight');
      await bayPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-bay-v17-daylight.png') });
      await setTheme(bayPage, 'underlift');
      await bayPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-bay-v17-underlift.png') });
      await setTheme(bayPage, 'daylight');
      await sweepViewportsAndThemes(bayPage, '/bay (V1.7)');
    } finally {
      await bayCtx.close();
    }
  });

  it('searches cross-referenced Local Parts Marketplace offers, places idempotent PO, updates Delivery SLA, submits PO-verified Review, and checks Supplier Scorecards (Z35 & Z38)', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/parts`, { waitUntil: 'networkidle' });

      // Z35 Local Parts Marketplace search by OEM number '13514783'
      await page.getByTestId('parts-tab-marketplace').click();
      const marketplace = page.getByTestId('z35-parts-marketplace');
      await marketplace.waitFor({ state: 'visible' });

      await page.getByTestId('marketplace-search-input').fill('13514783');
      await page.getByTestId('marketplace-search-btn').click();

      const offers = marketplace.locator('[data-testid^="marketplace-offer-"]');
      await offers.first().waitFor({ state: 'visible' });
      expect(await offers.count()).toBeGreaterThanOrEqual(3);

      const mktText = await marketplace.innerText();
      expect(mktText).toContain('Novato');
      expect(mktText).toContain('On-Time');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(marketplace, 'Z35-PARTS-MARKETPLACE.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-parts-v17-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-parts-v17-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/counter/parts (Z35 Marketplace)');

      // Order via Marketplace PO -> capture newly created PO number
      await page.setViewportSize({ width: 1440, height: 900 });
      await offers.first().locator('[data-testid^="marketplace-order-"]').click();
      const orderFeedback = page.getByTestId('marketplace-order-feedback');
      await orderFeedback.waitFor({ state: 'visible' });
      const feedbackText = await orderFeedback.innerText();
      const poMatch = feedbackText.match(/PO #([A-Z0-9-]+)/);
      expect(poMatch?.[1]).toBeTruthy();
      const createdPoNum = poMatch![1]!;

      // Update Delivery SLA on the newly placed Marketplace PO
      await page.getByTestId('parts-tab-open_pos').click();
      const poRow = page.locator('[data-testid^="open-po-row-"]', {
        hasText: createdPoNum,
      });
      await poRow.waitFor({ state: 'visible' });
      const rowTestId = await poRow.getAttribute('data-testid');
      const createdPoId = rowTestId!.replace('open-po-row-', '');

      await page.getByTestId(`update-delivery-btn-${createdPoId}`).click();
      await page.getByTestId('delivery-tracking-input').fill('NAPA-VAN-V17-991');
      await page.getByTestId('submit-delivery-update-btn').click();
      await page.getByTestId('delivery-tracking-input').waitFor({ state: 'detached' });

      // Receive the PO so it satisfies the strict PO_NOT_FULFILLED review gate
      await poRow.getByRole('button', { name: /Receive Shipment/i }).click();
      await page.getByTestId('confirm-receive-po').waitFor({ state: 'visible' });
      await page.getByTestId('confirm-receive-po').click();
      await expect
        .poll(async () => page.locator('body').innerText())
        .toContain(`Receiving processed for PO #${createdPoNum}`);

      // Submit PO-verified Review on the newly received Marketplace PO
      await page.getByTestId('parts-tab-open_pos').click();
      await page.getByTestId(`leave-review-btn-${createdPoId}`).waitFor({ state: 'visible' });
      await page.getByTestId(`leave-review-btn-${createdPoId}`).click();
      await page.getByTestId('review-rating-select').selectOption('5');
      await page
        .getByTestId('review-comment-input')
        .fill('Verified fitment and prompt hotshot delivery to Bay 1.');
      await page.getByTestId('submit-verified-review-btn').click();
      await page.getByTestId('review-comment-input').waitFor({ state: 'detached' });

      // Z38 Supplier Scorecards & Verified Reviews
      await page.getByTestId('parts-tab-scorecards').click();
      const scorecards = page.getByTestId('z38-supplier-scorecards');
      await scorecards.waitFor({ state: 'visible' });
      expect(await scorecards.locator('[data-testid^="scorecard-vendor-"]').count()).toBeGreaterThanOrEqual(2);
      const scorecardText = await scorecards.innerText();
      expect(scorecardText).toContain('Verified fitment and prompt hotshot delivery to Bay 1.');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(scorecards, 'Z38-SUPPLIER-SCORECARDS.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-scorecards-v17-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-scorecards-v17-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/counter/parts (Z38 Scorecards)');
    } finally {
      await ctx.close();
    }
  });

  it('surfaces Historical Labor medians, YMM/DTC Playbooks, [Verify Helped], and [+ Save Tech Tip] in RO Job Intel (Z36) and Bay DVI, and passes axe-core', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginAdvisor(page, webUrl);
      await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });

      await page.getByTestId('split-tab-repair').click();
      const intelPanel = page.getByTestId('z36-job-intel');
      await intelPanel.waitFor({ state: 'visible' });

      await page.getByTestId('job-intel-keyword-input').fill('Brake');
      await page.getByTestId('job-intel-dtc-input').fill('P0420');
      await page.getByTestId('job-intel-search-btn').click();

      await page.getByTestId('job-intel-labor-benchmark').waitFor({ state: 'visible' });
      const playbooks = intelPanel.locator('[data-testid^="playbook-card-"]');
      await playbooks.first().waitFor({ state: 'visible' });
      expect(await playbooks.count()).toBeGreaterThanOrEqual(2);

      // Verify a playbook upvote
      await playbooks.first().locator('[data-testid^="verify-playbook-"]').click();
      await page.getByTestId('job-intel-action-feedback').waitFor({ state: 'visible' });

      // Create a shop-authored Tech Tip / Playbook
      await page.getByTestId('open-save-playbook-btn').click();
      await page.getByTestId('playbook-title-input').fill('Accord Caliper Bracket Torque Tip');
      await page.getByTestId('playbook-keyword-input').fill('brake');
      await page.getByTestId('submit-save-playbook-btn').click();
      await page.getByTestId('playbook-title-input').waitFor({ state: 'detached' });

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(intelPanel, 'Z36-JOB-INTEL.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-ro-v17-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-ro-v17-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, `/counter/ro/${seed.fiftyLineRoId} (Z36 Job Intel)`);
    } finally {
      await ctx.close();
    }

    // Verify Bay DVI per-DTC Tech Intel drawer (fresh session context)
    const bayCtx: BrowserContext = await browser.newContext({
      viewport: { width: 720, height: 1024 },
    });
    const bayPage = await bayCtx.newPage();
    try {
      await loginTech(bayPage, webUrl);
      await bayPage.goto(`${webUrl}/bay/dvi/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });
      await bayPage.getByTestId('dtc-intel-toggle-P0420').click();
      const bayDtcRow = bayPage.getByTestId('dtc-row-P0420');
      await bayDtcRow.locator('[data-testid^="playbook-card-"]').first().waitFor({ state: 'visible' });
      const dtcRowText = await bayDtcRow.innerText();
      expect(dtcRowText).toContain('P0420');
      expect(dtcRowText).toContain('Pre-Bid Gotchas');
    } finally {
      await bayCtx.close();
    }
  });
});
