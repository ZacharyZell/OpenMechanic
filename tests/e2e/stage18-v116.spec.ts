/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDbPool,
  runMigrations,
  seedObjectiveCatalogs,
  seedTwoShops,
  seedV113DemoExtras,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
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
  saveLocatorCloseup,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

async function loginRole(
  page: Page,
  webUrl: string,
  roleTestId: 'demo-owner-login' | 'demo-advisor-login' | 'demo-tech-login',
  expectedUrlPart: string,
): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  await page.getByTestId(roleTestId).click();
  await page.waitForURL(`**${expectedUrlPart}*`);
}

async function waitForTextMatch(
  locator: Locator,
  expected: string | RegExp,
  timeoutMs = 10_000,
): Promise<string> {
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });
  const deadline = Date.now() + timeoutMs;
  let lastText = '';
  while (Date.now() < deadline) {
    lastText = (await locator.innerText()).trim();
    const matched =
      typeof expected === 'string' ? lastText.includes(expected) : expected.test(lastText);
    if (matched) return lastText;
    await locator.page().waitForTimeout(100);
  }
  throw new Error(
    `Timed out waiting for text ${String(expected)}; last observed text: ${JSON.stringify(lastText)}`,
  );
}

async function sweepViewportsAndThemes(page: Page, routeLabel: string): Promise<void> {
  for (const vp of [
    { width: 1440, height: 900, name: '1440px' },
    { width: 720, height: 1024, name: '720px' },
    { width: 344, height: 882, name: '344px' },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(120);
    for (const theme of ['daylight', 'underlift'] as const) {
      await setTheme(page, theme);
      await assertNoOverflowAndZeroContrastViolations(
        page,
        `${routeLabel} ${vp.name} [${theme}]`,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, 'daylight');
}

async function authedApiJson<T>(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async ({ path: reqPath, init: reqInit }) => {
      const res = await fetch(`/api${reqPath}`, {
        method: reqInit.method ?? 'GET',
        credentials: 'include',
        headers: {
          ...(reqInit.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(reqInit.headers ?? {}),
        },
        body: reqInit.body !== undefined ? JSON.stringify(reqInit.body) : undefined,
      });
      const text = await res.text();
      return {
        status: res.status,
        json: (text ? JSON.parse(text) : null) as T,
      };
    },
    { path, init },
  );
}

describe('V1.16 7-Step Shop Onboarding Wizard, Starter Packs & Settings Reset (Z61)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v116-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v116-e2e-'));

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
    await seedObjectiveCatalogs(adminPool);
    await seedV113DemoExtras(adminPool, seed);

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

    const qboFetchStub: typeof fetch = async (input, init) => {
      const url = String(input);
      const bodyStr = typeof init?.body === 'string' ? init.body : '';

      if (url === 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer') {
        const params = new URLSearchParams(bodyStr);
        if (params.get('grant_type') === 'authorization_code') {
          return new Response(
            JSON.stringify({
              access_token: ['qbo', 'v116', 'access', '001'].join('_'),
              refresh_token: ['qbo', 'v116', 'refresh', '001'].join('_'),
              expires_in: 3600,
              x_refresh_token_expires_in: 8_640_000,
              token_type: 'bearer',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: ['qbo', 'v116', 'access', 'rot'].join('_'),
            refresh_token: ['qbo', 'v116', 'refresh', 'rot'].join('_'),
            expires_in: 3600,
            x_refresh_token_expires_in: 8_640_000,
            token_type: 'bearer',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke') {
        return new Response('', { status: 200 });
      }

      if (url.includes('/companyinfo/')) {
        return new Response(
          JSON.stringify({
            CompanyInfo: { CompanyName: 'Pacific Rim Auto Service LLC' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('/query?query=')) {
        return new Response(
          JSON.stringify({ QueryResponse: {} }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    };

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      qboFetchFn: qboFetchStub,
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
  }, 90_000);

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
        // Ignore stop errors if already exited
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  }, 30_000);

  it(
    'launches from /counter banner, completes all 7 steps with starter packs + QBO OAuth return + dry-run import + scorecard completion, and passes Light/Dark sweeps',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();

      try {
        // 1. Owner logs into /counter -> Z61 banner visible
        await loginRole(page, webUrl, 'demo-owner-login', '/counter');
        const banner = page.getByTestId('z61-onboarding-banner');
        await banner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(banner, /Shop Setup:/i);

        // Sweep /counter with Z61 banner across 1440px, 720px, 344px in Daylight + Underlift
        await sweepViewportsAndThemes(page, '/counter with Z61 banner');

        await page.setViewportSize({ width: 1440, height: 900 });
        await setTheme(page, 'daylight');
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-counter-banner-daylight.png'),
          fullPage: true,
        });
        await saveLocatorCloseup(
          banner,
          SCREENSHOT_DIR,
          'Z61-ONBOARDING-BANNER.png',
        );

        // 2. Continue Setup -> /counter/onboarding
        await page.getByTestId('onboarding-banner-continue').click();
        await page.waitForURL('**/counter/onboarding*');
        const wizardRoot = page.getByTestId('z61-onboarding-wizard');
        await wizardRoot.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /Shop Identity & Compliance/i,
        );

        // Desktop Daylight + Underlift onboarding screenshots & 1:1 close-up
        await setTheme(page, 'daylight');
        await page.waitForTimeout(120);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-onboarding-daylight.png'),
          fullPage: true,
        });
        await saveLocatorCloseup(
          wizardRoot,
          SCREENSHOT_DIR,
          'Z61-ONBOARDING-WIZARD.png',
        );

        await setTheme(page, 'underlift');
        await page.waitForTimeout(120);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-onboarding-underlift.png'),
          fullPage: true,
        });
        await setTheme(page, 'daylight');

        // Narrow mobile 344px stepper drawer open + 1:1 close-up
        await page.setViewportSize({ width: 344, height: 882 });
        await page.waitForTimeout(120);
        const mobileToggle = page.getByTestId('onboarding-mobile-steps-toggle');
        await mobileToggle.waitFor({ state: 'visible' });
        await mobileToggle.click();
        await page
          .locator('nav[aria-label="Onboarding steps mobile"]')
          .waitFor({ state: 'visible' });
        const mobileStepperCard = page
          .locator('div.lg\\:hidden')
          .filter({ has: mobileToggle })
          .first();
        await saveLocatorCloseup(
          mobileStepperCard,
          SCREENSHOT_DIR,
          'Z61-ONBOARDING-MOBILE-STEPPER.png',
        );
        await mobileToggle.click();
        await page.setViewportSize({ width: 1440, height: 900 });

        // Step 1: Shop Profile & BAR -> update and Save & Continue
        const shopNameInput = page.getByTestId('onboarding-shop-name');
        await shopNameInput.waitFor({ state: 'visible' });
        await shopNameInput.fill('Pacific Rim Auto Service LLC');
        await page.getByTestId('onboarding-next-btn').click();

        // Step 2: Rates, Parts Matrix & Starter Canned Jobs
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /Rates, Markup & Canned Jobs/i,
        );
        const starterPackCard = page.getByTestId('z61-starter-pack-card');
        await starterPackCard.waitFor({ state: 'visible' });
        await saveLocatorCloseup(
          starterPackCard,
          SCREENSHOT_DIR,
          'Z61-ONBOARDING-STARTER-PACK.png',
        );

        await page.getByTestId('onboarding-labor-rate').fill('165');
        await page.getByTestId('onboarding-tax-rate').fill('9.25');

        // Apply starter packs -> 3 missing starter canned jobs created (seedTwoShops already has 3 matching codes)
        await page.getByTestId('onboarding-apply-starter-packs-btn').click();
        await waitForTextMatch(
          page.getByTestId('onboarding-starter-packs-status'),
          /3 created,\s*3 skipped/i,
        );

        // Idempotent re-apply -> 0 duplicates created, 6 skipped
        await page.getByTestId('onboarding-apply-starter-packs-btn').click();
        await waitForTextMatch(
          page.getByTestId('onboarding-starter-packs-status'),
          /0 created,\s*6 skipped/i,
        );

        const cjRes = await authedApiJson<{ canned_jobs: Array<{ code: string }> }>(
          page,
          '/v1/canned-jobs',
        );
        expect(cjRes.status).toBe(200);
        expect(cjRes.json.canned_jobs.filter((j) => j.code === 'OIL-SYN')).toHaveLength(1);
        expect(cjRes.json.canned_jobs.filter((j) => j.code === 'BATT-SVC')).toHaveLength(1);

        await page.getByTestId('onboarding-next-btn').click();

        // Step 3: Team, Bays & Schedule
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /Hours, Bays & Team/i,
        );
        await page
          .getByTestId('onboarding-bay-labels')
          .fill('Bay 1 - Alignment, Bay 2 - Heavy Line, Bay 3 - Express, Bay 4 - EV/Hybrid');
        await page.getByTestId('onboarding-next-btn').click();

        // Step 4: Accounting (QBO) & Payments -> inline BYO OAuth connect + return_to resumption
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /QuickBooks & Payments/i,
        );
        if (!(await page.getByTestId('qbo-redirect-uri-text').isVisible())) {
          await page.getByTestId('qbo-byo-setup-toggle').click();
        }
        await waitForTextMatch(
          page.getByTestId('qbo-redirect-uri-text'),
          '/api/v1/accounting/qbo/oauth/callback',
        );

        await page
          .getByTestId('qbo-byo-client-id-input')
          .fill(['qbo', 'v116', 'client', 'id'].join('_'));
        await page
          .getByTestId('qbo-byo-client-secret-input')
          .fill(['qbo', 'v116', 'client', 'sec'].join('_'));
        await page.getByTestId('qbo-byo-save-btn').click();
        await waitForTextMatch(
          page.getByTestId('qbo-settings-mode-badge'),
          /Self-Hosted BYO/i,
        );

        await page.route('https://appcenter.intuit.com/connect/oauth2**', async (route) => {
          const reqUrl = new URL(route.request().url());
          const state = reqUrl.searchParams.get('state') ?? '';
          expect(state.length).toBeGreaterThan(10);
          await route.fulfill({
            status: 302,
            headers: {
              location: `${webUrl}/api/v1/accounting/qbo/oauth/callback?code=v116_auth_code&state=${encodeURIComponent(state)}&realmId=93414500001`,
            },
          });
        });

        await page.getByTestId('qbo-connect-btn').click();
        await page.waitForURL(
          '**/counter/onboarding*step=accounting_and_payments*qbo=connected*',
        );
        await page.unroute('https://appcenter.intuit.com/connect/oauth2**');

        await page.getByTestId('onboarding-qbo-banner').waitFor({ state: 'visible' });
        await waitForTextMatch(
          page.getByTestId('qbo-settings-company-badge'),
          /Pacific Rim Auto Service LLC/i,
        );
        await waitForTextMatch(page.getByTestId('qbo-settings-token-health-badge'), 'HEALTHY');

        await page.getByTestId('onboarding-next-btn').click();

        // Step 5: Parts Vendors & Repair Data
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /Parts & Repair Data/i,
        );
        await page
          .getByTestId('onboarding-repair-data-template')
          .fill('https://manuals.pacificrim.example/lookup?vin={vin}&year={year}&make={make}&model={model}');
        await page.getByTestId('onboarding-next-btn').click();

        // Step 6: Data Migration -> Load Sample CSV + Dry-Run Preview -> Skip step to advance
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /Import Old Shop Data/i,
        );
        await page.getByTestId('onboarding-import-sample-btn').click();
        await expect
          .poll(async () => (await page.getByTestId('onboarding-import-csv-input').inputValue()).trim().length)
          .toBeGreaterThan(40);

        await page.getByTestId('onboarding-import-dryrun-btn').click();
        const preview = page.getByTestId('onboarding-import-preview');
        await waitForTextMatch(preview, /Customers New/i);
        await waitForTextMatch(preview, /2/);

        await page.getByTestId('onboarding-skip-step-btn').click();

        // Step 7: Review & Launch Counter
        await waitForTextMatch(
          page.getByTestId('onboarding-step-heading'),
          /Review\s*&\s*Launch Counter/i,
        );
        const scorecard = page.getByTestId('onboarding-review-scorecard');
        await scorecard.waitFor({ state: 'visible' });
        await waitForTextMatch(scorecard, /\$165\.00\/hr/);
        await waitForTextMatch(scorecard, /Connected/);
        await waitForTextMatch(scorecard, /Active Canned Jobs[\s\S]*8/i);
        await waitForTextMatch(scorecard, /Service Bays[\s\S]*4/i);

        // Verify skipped_steps_jsonb recorded Step 6 skip cleanly in PostgreSQL
        const skipCheck = await adminPool.query<{ skipped_steps_jsonb: string[] }>(
          `SELECT skipped_steps_jsonb FROM shop_onboarding_state WHERE shop_id = $1`,
          [seed.shopAId],
        );
        expect(skipCheck.rows[0]?.skipped_steps_jsonb).toContain('data_migration');

        // Sweep full wizard across 1440px, 720px, 344px in Daylight + Underlift
        await sweepViewportsAndThemes(page, '/counter/onboarding launch_ready');

        await page.getByTestId('onboarding-complete-btn').click();
        await page.waitForURL((u) => u.pathname === '/counter');
        await page.waitForLoadState('networkidle');

        // Onboarding banner MUST remain hidden on /counter once completed
        await expect
          .poll(async () => page.getByTestId('z61-onboarding-banner').count())
          .toBe(0);
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForTimeout(300);
        expect(await page.getByTestId('z61-onboarding-banner').count()).toBe(0);
      } finally {
        await ctx.close();
      }
    },
    120_000,
  );

  it(
    'supports Settings re-open reset, /counter banner dismiss persistence across reload, and Technician read-only RBAC (Z61)',
    async () => {
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const ownerPage = await ownerCtx.newPage();

      try {
        await loginRole(ownerPage, webUrl, 'demo-owner-login', '/counter');

        // Reset onboarding from Settings
        await ownerPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
        const resetBtn = ownerPage.getByTestId('settings-reset-onboarding-btn');
        await resetBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await resetBtn.click();
        await ownerPage.waitForURL('**/counter/onboarding*');
        await ownerPage.getByTestId('z61-onboarding-wizard').waitFor({ state: 'visible' });

        // Banner re-appears on /counter after reset -> dismiss persists across reload
        await ownerPage.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });
        const banner = ownerPage.getByTestId('z61-onboarding-banner');
        await banner.waitFor({ state: 'visible', timeout: 10_000 });
        await ownerPage.getByTestId('onboarding-banner-dismiss').click();
        await banner.waitFor({ state: 'hidden', timeout: 10_000 });

        await ownerPage.reload({ waitUntil: 'networkidle' });
        await ownerPage.waitForTimeout(300);
        expect(await ownerPage.getByTestId('z61-onboarding-banner').count()).toBe(0);

        // Verify persisted Shop A state directly in DB
        const dbCheck = await adminPool.query<{
          name: string;
          dismissed_at: string | null;
          completed_at: string | null;
        }>(
          `SELECT s.name, o.dismissed_at, o.completed_at
           FROM shops s
           LEFT JOIN shop_onboarding_state o ON o.shop_id = s.id
           WHERE s.id = $1`,
          [seed.shopAId],
        );
        expect(dbCheck.rows[0]?.name).toBe('Pacific Rim Auto Service LLC');
        expect(dbCheck.rows[0]?.dismissed_at).not.toBeNull();
        expect(dbCheck.rows[0]?.completed_at).toBeNull();
      } finally {
        await ownerCtx.close();
      }

      // Technician read-only RBAC on /counter/onboarding & API 403 enforcement
      const techCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const techPage = await techCtx.newPage();

      try {
        await loginRole(techPage, webUrl, 'demo-tech-login', '/bay');
        await techPage.goto(`${webUrl}/counter/onboarding`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('onboarding-rbac-readonly').waitFor({ state: 'visible' });
        expect(await techPage.getByTestId('onboarding-next-btn').isDisabled()).toBe(true);

        const forbiddenStarter = await authedApiJson<{ error: string }>(
          techPage,
          '/v1/onboarding/starter-packs',
          { method: 'POST', body: {} },
        );
        expect(forbiddenStarter.status).toBe(403);
      } finally {
        await techCtx.close();
      }
    },
    60_000,
  );
});
