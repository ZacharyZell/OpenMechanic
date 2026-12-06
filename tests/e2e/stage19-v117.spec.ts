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
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPasswordScrypt } from '../../apps/api/src/auth.js';
import { loadConfig } from '../../apps/api/src/config.js';
import { LocalDiskMediaStore } from '../../apps/api/src/media-store.js';
import { buildApp } from '../../apps/api/src/server.js';
import {
  CHROME_PATH,
  assertNoOverflowAndZeroContrastViolations,
  getEphemeralPort,
  resolvePgBin,
  saveLocatorCloseup,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/9a240584-1806-4d61-b2c0-4da3cba3a604/screenshots';

const FORBIDDEN_TECH_LEAK_PATTERNS = [
  'unit_cost_cents',
  'avg_cost_cents',
  'min_gp_floor_bps',
  'parts_matrices',
  'labor_rate_cents',
  'hourly_base_rate_cents',
  'flat_rate_cents',
  'tax_rate_ppm',
  'encrypted_config',
  'qbo_',
  'stripe_',
  'twilio_',
] as const;

async function loginDemoButton(
  page: Page,
  webUrl: string,
  roleTestId: 'demo-owner-login' | 'demo-advisor-login' | 'demo-tech-login',
  expectedUrlPart: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  await page.getByTestId(roleTestId).click();
  await page.waitForURL(`**${expectedUrlPart}*`);
}

async function loginWithEmail(
  page: Page,
  webUrl: string,
  email: string,
  password: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  const emailInput = page.locator('input[type="email"]');
  const passwordInput = page.locator('input[type="password"]');
  await emailInput.waitFor({ state: 'visible', timeout: 10_000 });
  await emailInput.fill(email);
  await passwordInput.fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/counter*');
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

describe('V1.17 Universal Role-Based & Public Driver Onboarding (Z62)', () => {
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

  const partsUser = {
    id: '',
    email: 'parts-v117@shopa.local',
    password: ['demo', '1234'].join(''),
    name: 'Pat Stockroom',
  };
  const bookkeeperUser = {
    id: '',
    email: 'books-v117@shopa.local',
    password: ['demo', '1234'].join(''),
    name: 'Brook Ledger',
  };

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v117-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v117-e2e-'));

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

    // Seed PARTS_MANAGER and BOOKKEEPER demo fixtures in Shop A cleanly
    const passHash = hashPasswordScrypt(partsUser.password);
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      for (const spec of [
        { role: 'PARTS_MANAGER', user: partsUser },
        { role: 'BOOKKEEPER', user: bookkeeperUser },
      ] as const) {
        const roleRow = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE shop_id IS NULL AND code = $1 LIMIT 1`,
          [spec.role],
        );
        const roleId = roleRow.rows[0]!.id;
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO users (
             organization_id, shop_id, email, password_hash, full_name, is_active
           ) VALUES ($1, $2, $3, $4, $5, true)
           RETURNING id`,
          [seed.orgAId, seed.shopAId, spec.user.email, passHash, spec.user.name],
        );
        const userId = inserted.rows[0]!.id;
        spec.user.id = userId;
        await client.query(
          `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
          [seed.shopAId, userId, roleId],
        );
      }
    });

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
      DEMO_PASSWORD: ['demo', '1234'].join(''),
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
    'verifies SERVICE_ADVISOR, PARTS_MANAGER, and BOOKKEEPER role-tailored banners, 5-step wizards, preferences, completion, dismissal, and /counter/settings reset',
    async () => {
      // 1. SERVICE_ADVISOR full workflow + sweeps + mobile closeup + settings reset + dismiss
      const advisorCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const advisorPage = await advisorCtx.newPage();

      try {
        await loginDemoButton(advisorPage, webUrl, 'demo-advisor-login', '/counter');

        const banner = advisorPage.getByTestId('z62-role-onboarding-banner');
        await banner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(banner, /Service Advisor Checklist:/i);

        await sweepViewportsAndThemes(advisorPage, '/counter with Z62 Advisor banner');

        await advisorPage.getByTestId('role-onboarding-banner-continue').click();
        await advisorPage.waitForURL('**/counter/onboarding*');

        const wizard = advisorPage.getByTestId('z62-role-onboarding-wizard');
        await wizard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          advisorPage.getByTestId('role-onboarding-step-heading'),
          /Counter Desk & UI Mode/i,
        );

        await setTheme(advisorPage, 'daylight');
        await advisorPage.waitForTimeout(120);
        await advisorPage.screenshot({
          path: join(SCREENSHOT_DIR, 'full-advisor-onboarding-daylight.png'),
          fullPage: true,
        });
        await saveLocatorCloseup(
          wizard,
          SCREENSHOT_DIR,
          'Z62-ROLE-WIZARD-ADVISOR.png',
        );

        await sweepViewportsAndThemes(advisorPage, '/counter/onboarding SERVICE_ADVISOR');

        // 344px mobile stepper drawer open closeup
        await advisorPage.setViewportSize({ width: 344, height: 882 });
        await advisorPage.waitForTimeout(120);
        const mobileToggle = advisorPage.getByTestId('role-onboarding-mobile-steps-toggle');
        await mobileToggle.waitFor({ state: 'visible' });
        await mobileToggle.click();
        await advisorPage.locator('nav[aria-label="Role onboarding steps mobile"]').waitFor({
          state: 'visible',
        });
        const mobileStepperCard = advisorPage
          .locator('div.lg\\:hidden')
          .filter({ has: mobileToggle })
          .first();
        await saveLocatorCloseup(
          mobileStepperCard,
          SCREENSHOT_DIR,
          'Z62-MOBILE-ROLE-ONBOARDING.png',
        );
        await mobileToggle.click();
        await advisorPage.setViewportSize({ width: 1440, height: 900 });

        // Toggle Pro Mode preference and Save & Continue -> persists in DB across reload
        await advisorPage.getByTestId('advisor-uimode-pro-btn').click();
        await advisorPage.getByTestId('role-onboarding-next-btn').click();
        await waitForTextMatch(
          advisorPage.getByTestId('role-onboarding-step-heading'),
          /Check-In & VIN Decode/i,
        );

        await advisorPage.reload({ waitUntil: 'networkidle' });
        await wizard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          advisorPage.getByTestId('role-onboarding-step-heading'),
          /Check-In & VIN Decode/i,
        );

        const advisorDbRow = await adminPool.query<{
          current_step: string;
          preferences_jsonb: Record<string, unknown>;
        }>(
          `SELECT current_step, preferences_jsonb
           FROM user_role_onboarding
           WHERE shop_id = $1 AND user_id = $2 AND role_code = 'SERVICE_ADVISOR'`,
          [seed.shopAId, seed.advisorAId],
        );
        expect(advisorDbRow.rows[0]?.current_step).toBe('advisor_intake_vin');
        expect(advisorDbRow.rows[0]?.preferences_jsonb['ui_mode']).toBe('pro');

        // Skip Step 2, complete Steps 3 & 4, and Complete Setup on Step 5
        await advisorPage.getByTestId('role-onboarding-skip-btn').click();
        await waitForTextMatch(
          advisorPage.getByTestId('role-onboarding-step-heading'),
          /Estimates, Canned Jobs & Compliance/i,
        );
        await advisorPage.getByTestId('role-onboarding-next-btn').click();
        await waitForTextMatch(
          advisorPage.getByTestId('role-onboarding-step-heading'),
          /Customer Portal & Inbox/i,
        );
        await advisorPage.getByTestId('role-onboarding-next-btn').click();
        await waitForTextMatch(
          advisorPage.getByTestId('role-onboarding-step-heading'),
          /Launch Advisor Dispatch/i,
        );

        await advisorPage.getByTestId('role-onboarding-complete-btn').click();
        await advisorPage.waitForURL((u) => u.pathname === '/counter');
        await advisorPage.waitForLoadState('networkidle');

        await expect
          .poll(async () => advisorPage.getByTestId('z62-role-onboarding-banner').count())
          .toBe(0);
        await advisorPage.reload({ waitUntil: 'networkidle' });
        await advisorPage.waitForTimeout(250);
        expect(await advisorPage.getByTestId('z62-role-onboarding-banner').count()).toBe(0);

        // /counter/settings reset restores wizard + banner -> dismiss persists across reload
        await advisorPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
        const resetBtn = advisorPage.getByTestId('settings-reset-onboarding-btn');
        await resetBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await resetBtn.click();
        await advisorPage.waitForURL('**/counter/onboarding*');
        await wizard.waitFor({ state: 'visible' });

        await advisorPage.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });
        await banner.waitFor({ state: 'visible', timeout: 10_000 });
        await advisorPage.getByTestId('role-onboarding-banner-dismiss').click();
        await banner.waitFor({ state: 'hidden', timeout: 10_000 });

        await advisorPage.reload({ waitUntil: 'networkidle' });
        await advisorPage.waitForTimeout(250);
        expect(await advisorPage.getByTestId('z62-role-onboarding-banner').count()).toBe(0);
      } finally {
        await advisorCtx.close();
      }

      // 2. PARTS_MANAGER banner, 5-step wizard, completion -> /counter/parts, and 403 RBAC check
      const partsCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const partsPage = await partsCtx.newPage();

      try {
        await loginWithEmail(partsPage, webUrl, partsUser.email, partsUser.password);
        const banner = partsPage.getByTestId('z62-role-onboarding-banner');
        await banner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(banner, /Parts Desk Checklist:/i);

        await partsPage.getByTestId('role-onboarding-banner-continue').click();
        await partsPage.waitForURL('**/counter/onboarding*');
        const wizard = partsPage.getByTestId('z62-role-onboarding-wizard');
        await wizard.waitFor({ state: 'visible' });
        await waitForTextMatch(wizard, /Parts Manager Stockroom & PO Checklist/i);
        await waitForTextMatch(
          partsPage.getByTestId('role-onboarding-step-heading'),
          /Inventory Bins & Reorder Points/i,
        );

        for (const expectedHeading of [
          /Vendors & Wholesale Ordering/i,
          /Purchase Orders & Receiving/i,
          /Core Tracking & Vendor Credits/i,
          /Open Parts Hub/i,
        ]) {
          await partsPage.getByTestId('role-onboarding-next-btn').click();
          await waitForTextMatch(
            partsPage.getByTestId('role-onboarding-step-heading'),
            expectedHeading,
          );
        }

        await partsPage.getByTestId('role-onboarding-complete-btn').click();
        await partsPage.waitForURL((u) => u.pathname === '/counter/parts');
        await partsPage.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });
        await partsPage.waitForTimeout(250);
        expect(await partsPage.getByTestId('z62-role-onboarding-banner').count()).toBe(0);

        const forbiddenStarter = await authedApiJson<{ error: string }>(
          partsPage,
          '/v1/onboarding/starter-packs',
          { method: 'POST', body: {} },
        );
        expect(forbiddenStarter.status).toBe(403);
      } finally {
        await partsCtx.close();
      }

      // 3. BOOKKEEPER banner, 5-step wizard, Z62 closeup, completion -> /counter/reports, and /counter/settings reset
      const bookkeeperCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const bookkeeperPage = await bookkeeperCtx.newPage();

      try {
        await loginWithEmail(
          bookkeeperPage,
          webUrl,
          bookkeeperUser.email,
          bookkeeperUser.password,
        );
        const banner = bookkeeperPage.getByTestId('z62-role-onboarding-banner');
        await banner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(banner, /Bookkeeper Checklist:/i);

        await bookkeeperPage.getByTestId('role-onboarding-banner-continue').click();
        await bookkeeperPage.waitForURL('**/counter/onboarding*');
        const wizard = bookkeeperPage.getByTestId('z62-role-onboarding-wizard');
        await wizard.waitFor({ state: 'visible' });
        await waitForTextMatch(wizard, /Bookkeeper Accounting & Tax Checklist/i);
        await waitForTextMatch(
          bookkeeperPage.getByTestId('role-onboarding-step-heading'),
          /Sales Tax & Tender Rules/i,
        );

        await setTheme(bookkeeperPage, 'daylight');
        await bookkeeperPage.waitForTimeout(120);
        await saveLocatorCloseup(
          wizard,
          SCREENSHOT_DIR,
          'Z62-BOOKKEEPER-WIZARD.png',
        );

        for (const expectedHeading of [
          /QuickBooks Sync & COA Review/i,
          /Free CSV, IIF & Backup Exports/i,
          /Sales Tax, AR Aging & Close Reports/i,
          /Open Reports & Close/i,
        ]) {
          await bookkeeperPage.getByTestId('role-onboarding-next-btn').click();
          await waitForTextMatch(
            bookkeeperPage.getByTestId('role-onboarding-step-heading'),
            expectedHeading,
          );
        }

        await bookkeeperPage.getByTestId('role-onboarding-complete-btn').click();
        await bookkeeperPage.waitForURL((u) => u.pathname === '/counter/reports');

        const forbiddenStarter = await authedApiJson<{ error: string }>(
          bookkeeperPage,
          '/v1/onboarding/starter-packs',
          { method: 'POST', body: {} },
        );
        expect(forbiddenStarter.status).toBe(403);

        await bookkeeperPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
        const resetBtn = bookkeeperPage.getByTestId('settings-reset-onboarding-btn');
        await resetBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await resetBtn.click();
        await bookkeeperPage.waitForURL('**/counter/onboarding*');
        await wizard.waitFor({ state: 'visible' });
      } finally {
        await bookkeeperCtx.close();
      }
    },
    180_000,
  );

  it(
    'verifies TECH on /bay -> /bay/onboarding, VIN scanner preference, completion, zero /v1/shop/settings or /v1/onboarding/state calls, zero cost/margin/pay-rate leaks, and /counter/onboarding RBAC',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();

      const bayRequests: string[] = [];
      const mePayloads: string[] = [];

      page.on('request', (req) => {
        const url = req.url();
        if (url.includes('/api/v1/')) {
          bayRequests.push(url);
        }
      });
      page.on('response', async (res) => {
        if (res.url().includes('/api/v1/onboarding/me')) {
          try {
            mePayloads.push(await res.text());
          } catch {
            // Ignore aborted stream
          }
        }
      });

      try {
        await loginDemoButton(page, webUrl, 'demo-tech-login', '/bay');

        const bayBanner = page.getByTestId('z62-bay-onboarding-banner');
        await bayBanner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(bayBanner, /Bay Setup:/i);
        await page.getByTestId('bay-onboarding-launcher').waitFor({ state: 'visible' });

        await sweepViewportsAndThemes(page, '/bay with Z62 banner');

        await page.getByTestId('bay-onboarding-banner-launch').click();
        await page.waitForURL('**/bay/onboarding*');

        const bayWizard = page.getByTestId('z62-bay-onboarding-wizard');
        await bayWizard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('bay-onboarding-step-heading'),
          /Bay Queue & Job Timers/i,
        );

        await setTheme(page, 'daylight');
        await page.waitForTimeout(120);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-bay-onboarding-daylight.png'),
          fullPage: true,
        });
        await saveLocatorCloseup(
          bayWizard,
          SCREENSHOT_DIR,
          'Z62-BAY-TECH-ONBOARDING.png',
        );

        await setTheme(page, 'underlift');
        await page.waitForTimeout(120);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-bay-onboarding-underlift.png'),
          fullPage: true,
        });
        await setTheme(page, 'daylight');

        await sweepViewportsAndThemes(page, '/bay/onboarding TECH');

        // Step 1 -> Step 2
        await page.getByTestId('bay-onboarding-next-btn').click();
        await waitForTextMatch(
          page.getByTestId('bay-onboarding-step-heading'),
          /Digital Inspections & Lift-Bay Sync/i,
        );

        // Step 2 -> Step 3 (Camera & Barcode VIN Check)
        await page.getByTestId('bay-onboarding-next-btn').click();
        await waitForTextMatch(
          page.getByTestId('bay-onboarding-step-heading'),
          /Camera & Barcode VIN Check/i,
        );

        await page.getByTestId('bay-onboarding-test-camera-btn').click();
        const modal = page.getByTestId('vin-barcode-scanner-modal');
        await modal.waitFor({ state: 'visible', timeout: 10_000 });
        await page.getByTestId('vin-scanner-wedge-input').fill('1HGCM82633A004352');
        await page.getByTestId('vin-scanner-apply-btn').click();
        await modal.waitFor({ state: 'hidden', timeout: 10_000 });

        await waitForTextMatch(
          page.getByTestId('bay-onboarding-camera-ready-badge'),
          /VIN Scanner Ready.*1HGCM82633A004352/i,
        );

        // Confirm camera_tested preference persisted in PostgreSQL
        const techDbRow = await adminPool.query<{
          preferences_jsonb: Record<string, unknown>;
        }>(
          `SELECT preferences_jsonb
           FROM user_role_onboarding
           WHERE shop_id = $1 AND user_id = $2 AND role_code = 'TECH'`,
          [seed.shopAId, seed.techAId],
        );
        expect(techDbRow.rows[0]?.preferences_jsonb['camera_tested']).toBe(true);

        // Assert zero forbidden cost/margin/pay-rate/secret strings in DOM or /v1/onboarding/me payload
        const domText = await bayWizard.innerText();
        const combinedPayloads = mePayloads.join('\n');
        expect(mePayloads.length).toBeGreaterThanOrEqual(1);
        for (const forbidden of FORBIDDEN_TECH_LEAK_PATTERNS) {
          expect(combinedPayloads).not.toContain(forbidden);
          expect(domText).not.toContain(forbidden);
        }

        // Step 3 -> Step 4 -> Step 5 -> Complete
        await page.getByTestId('bay-onboarding-next-btn').click();
        await waitForTextMatch(
          page.getByTestId('bay-onboarding-step-heading'),
          /Specs, Recalls & FSM Manuals/i,
        );
        await page.getByTestId('bay-onboarding-next-btn').click();
        await waitForTextMatch(
          page.getByTestId('bay-onboarding-step-heading'),
          /Start Wrenching/i,
        );

        await page.getByTestId('bay-onboarding-complete-btn').click();
        await page.waitForURL((u) => u.pathname === '/bay');
        await page.waitForLoadState('networkidle');

        await expect
          .poll(async () => page.getByTestId('z62-bay-onboarding-banner').count())
          .toBe(0);
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForTimeout(250);
        expect(await page.getByTestId('z62-bay-onboarding-banner').count()).toBe(0);
        await page.getByTestId('bay-onboarding-launcher').waitFor({ state: 'visible' });

        // Zero calls to /v1/shop/settings, /v1/shop/integrations, or /v1/onboarding/state from /bay or /bay/onboarding
        for (const url of bayRequests) {
          expect(url).not.toContain('/v1/shop/settings');
          expect(url).not.toContain('/v1/shop/integrations');
          expect(url).not.toContain('/v1/onboarding/state');
        }

        // Preserve V1.16 RBAC guard when TECH visits /counter/onboarding
        await page.goto(`${webUrl}/counter/onboarding`, { waitUntil: 'networkidle' });
        await page.getByTestId('onboarding-rbac-readonly').waitFor({ state: 'visible' });
        expect(await page.getByTestId('onboarding-next-btn').isDisabled()).toBe(true);
        await page.getByTestId('onboarding-go-bay-onboarding').waitFor({ state: 'visible' });

        const forbiddenState = await authedApiJson<{ error: string }>(
          page,
          '/v1/onboarding/state',
        );
        expect(forbiddenState.status).toBe(403);
        const forbiddenStarter = await authedApiJson<{ error: string }>(
          page,
          '/v1/onboarding/starter-packs',
          { method: 'POST', body: {} },
        );
        expect(forbiddenStarter.status).toBe(403);
      } finally {
        await ctx.close();
      }
    },
    120_000,
  );

  it(
    'verifies public Driver / Customer onboarding on /drivers -> /drivers/onboarding, om.driver.onboarding.v1 persistence, zero PII/wholesale leakage, launch to /drivers & /drivers/diagnose, and Light/Dark sweeps',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();

      try {
        await page.goto(`${webUrl}/drivers`, { waitUntil: 'networkidle' });
        await page.getByTestId('z43-driver-directory').waitFor({ state: 'visible' });
        const driverBanner = page.getByTestId('z62-driver-onboarding-banner');
        await driverBanner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(driverBanner, /4-Step Quick Guide/i);
        await page.getByTestId('driver-onboarding-launcher').waitFor({ state: 'visible' });

        await sweepViewportsAndThemes(page, '/drivers with Z62 banner');

        await page.getByTestId('driver-onboarding-banner-start').click();
        await page.waitForURL('**/drivers/onboarding*');

        const driverWizard = page.getByTestId('z62-driver-onboarding-wizard');
        await driverWizard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('driver-onboarding-step-heading'),
          /Find Your Trusted Local Shop/i,
        );

        await setTheme(page, 'daylight');
        await page.waitForTimeout(120);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-driver-onboarding-daylight.png'),
          fullPage: true,
        });
        await saveLocatorCloseup(
          driverWizard,
          SCREENSHOT_DIR,
          'Z62-DRIVER-ONBOARDING.png',
        );

        await sweepViewportsAndThemes(page, '/drivers/onboarding');

        // Step 1: Save non-PII city/ZIP & amenities locally
        await page.getByTestId('driver-onboarding-city-input').fill('Redwood City, CA');
        await page.getByTestId('driver-onboarding-amenity-WIFI').click();
        await page.getByTestId('driver-onboarding-amenity-LOANER_CARS').click();
        await page.getByTestId('driver-onboarding-next-btn').click();

        await waitForTextMatch(
          page.getByTestId('driver-onboarding-step-heading'),
          /Preview Transparent Good \/ Better \/ Best Ranges/i,
        );

        const storedRaw = await page.evaluate(() =>
          window.localStorage.getItem('om.driver.onboarding.v1'),
        );
        expect(storedRaw).toBeTruthy();
        const stored = JSON.parse(storedRaw!) as {
          version: number;
          current_step: string;
          completed_steps: string[];
          preferences: { preferred_city_or_zip?: string; preferred_amenities?: string[] };
        };
        expect(stored.version).toBe(1);
        expect(stored.current_step).toBe('virtual_estimate');
        expect(stored.completed_steps).toContain('find_shop');
        expect(stored.preferences.preferred_city_or_zip).toBe('Redwood City, CA');
        expect(stored.preferences.preferred_amenities).toEqual(
          expect.arrayContaining(['WIFI', 'LOANER_CARS']),
        );

        // Zero PII or wholesale leakage in localStorage or DOM
        const wizardDom = await driverWizard.innerText();
        for (const forbidden of [
          'unit_cost_cents',
          'min_gp_floor_bps',
          'hourly_base_rate_cents',
          '"email"',
          '"phone"',
          '"full_name"',
          '"vin"',
        ]) {
          expect(storedRaw!).not.toContain(forbidden);
          expect(wizardDom).not.toContain(forbidden);
        }

        // Advance Step 2 -> Step 3 -> Step 4 -> Complete -> /drivers
        await page.getByTestId('driver-onboarding-next-btn').click();
        await waitForTextMatch(
          page.getByTestId('driver-onboarding-step-heading'),
          /Book (?:Bay Slots|Appointments) & Approve Digital Inspections/i,
        );
        await page.getByTestId('driver-onboarding-next-btn').click();
        await waitForTextMatch(
          page.getByTestId('driver-onboarding-step-heading'),
          /Install Drivers Companion & Glare Mode/i,
        );
        await page.getByTestId('driver-onboarding-complete-btn').click();
        await page.waitForURL((u) => u.pathname === '/drivers');
        await page.waitForLoadState('networkidle');

        await expect
          .poll(async () => page.getByTestId('z62-driver-onboarding-banner').count())
          .toBe(0);
        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        expect(await page.getByTestId('z62-driver-onboarding-banner').count()).toBe(0);

        // Launcher re-opens /drivers/onboarding & Virtual Pre-Diagnosis CTA reaches /drivers/diagnose
        await page.getByTestId('driver-onboarding-launcher').click();
        await page.waitForURL('**/drivers/onboarding*');
        await page.getByTestId('driver-onboarding-step-nav-virtual_estimate').click();
        await page.locator('a[href="/drivers/diagnose"]').first().click();
        await page.waitForURL('**/drivers/diagnose*');
      } finally {
        await ctx.close();
      }
    },
    120_000,
  );
});
