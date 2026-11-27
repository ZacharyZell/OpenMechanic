/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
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

function findLiteralMatches(dir: string, needle: RegExp): string[] {
  const hits: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      hits.push(...findLiteralMatches(full, needle));
    } else if (/\.(ts|tsx|js|jsx|css)$/.test(entry.name)) {
      const content = readFileSync(full, 'utf8');
      if (needle.test(content)) {
        hits.push(full);
      }
    }
  }
  return hits;
}

interface IsolatedStack {
  pgDataDir: string;
  mediaDir: string;
  adminPool: Pool;
  appPool: Pool;
  portalPool: Pool;
  seed: SeedResult | null;
  apiApp: Awaited<ReturnType<typeof buildApp>>['app'];
  webProc: ChildProcess;
  proxyClose: () => Promise<void>;
  browser: Browser;
  apiUrl: string;
  webUrl: string;
}

async function startIsolatedStack(opts: {
  prefix: string;
  seedDemo: boolean;
  enableDemoLogin: boolean;
}): Promise<IsolatedStack> {
  mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const pgDataDir = mkdtempSync(join(tmpdir(), `om-pg17-${opts.prefix}-`));
  const mediaDir = mkdtempSync(join(tmpdir(), `om-media-${opts.prefix}-`));

  const [pgPort, apiPort, nextPort, proxyPort] = await Promise.all([
    getEphemeralPort(),
    getEphemeralPort(),
    getEphemeralPort(),
    getEphemeralPort(),
  ]);
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const webUrl = `http://127.0.0.1:${proxyPort}`;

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

  const adminPool = createDbPool(adminUrl, { max: 4 });
  await runMigrations(adminPool);

  let seed: SeedResult | null = null;
  if (opts.seedDemo) {
    seed = await seedTwoShops(adminPool);
    await seedGenuineMotorsDemoExtras(adminPool, seed);
  }

  const appPool = createDbPool(appUrl, { max: 8 });
  const portalPool = createDbPool(portalUrl, { max: 4 });

  const apiConfig = loadConfig({
    NODE_ENV: 'development',
    PORT: String(apiPort),
    HOST: '127.0.0.1',
    DATABASE_URL: appUrl,
    PORTAL_DATABASE_URL: portalUrl,
    APP_ORIGIN: webUrl,
    MEDIA_BACKEND: 'local',
    MEDIA_STORAGE_DIR: mediaDir,
    ENABLE_DEMO_LOGIN: opts.enableDemoLogin ? 'true' : 'false',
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
  const apiApp = built.app;
  await apiApp.listen({ port: apiPort, host: '127.0.0.1' });
  await waitForHttpOk(`${apiUrl}/v1/health`);

  const webProc = spawn(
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
  await waitForHttpOk(`${webUrl}/`, 10_000);

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  return {
    pgDataDir,
    mediaDir,
    adminPool,
    appPool,
    portalPool,
    seed,
    apiApp,
    webProc,
    proxyClose: proxy.close,
    browser,
    apiUrl,
    webUrl,
  };
}

async function stopIsolatedStack(stack: IsolatedStack | undefined): Promise<void> {
  if (!stack) return;
  await Promise.race([
    stack.browser.close().catch(() => undefined),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  await stack.proxyClose().catch(() => undefined);
  if (stack.webProc?.pid) {
    try {
      process.kill(-stack.webProc.pid, 'SIGKILL');
    } catch {
      // Ignore already-exited process group
    }
  }
  stack.apiApp.server?.closeAllConnections?.();
  await Promise.race([
    stack.apiApp.close().catch(() => undefined),
    new Promise((r) => setTimeout(r, 2000)),
  ]);
  await Promise.allSettled([
    stack.appPool.end(),
    stack.portalPool.end(),
    stack.adminPool.end(),
  ]);
  try {
    execFileSync(
      resolvePgBin('pg_ctl'),
      ['-D', stack.pgDataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'],
      { stdio: 'pipe' },
    );
  } catch {
    // Ignore stop errors
  }
  rmSync(stack.pgDataDir, { recursive: true, force: true });
  rmSync(stack.mediaDir, { recursive: true, force: true });
}

describe('V1.8 Clean First-Run /setup Bootstrap & De-Branding (Z39)', () => {
  let stack: IsolatedStack;

  beforeAll(async () => {
    stack = await startIsolatedStack({
      prefix: 'v18clean',
      seedDemo: false,
      enableDemoLogin: false,
    });
  });

  afterAll(async () => {
    await stopIsolatedStack(stack);
  });

  it('shows First-Run Setup CTA without demo pills or hardcoded shop names on clean DB, bootstraps first shop via /setup, locks re-bootstrap with 409, captures Z39, and passes axe-core', async () => {
    const ctx: BrowserContext = await stack.browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByTestId('setup-wizard-banner').waitFor({ state: 'visible' });
      await page.getByTestId('setup-shop-cta').waitFor({ state: 'visible' });

      // Zero demo login buttons & zero hardcoded demo shop branding when uninitialized
      expect(await page.getByTestId('demo-advisor-login').count()).toBe(0);
      expect(await page.getByTestId('demo-tech-login').count()).toBe(0);
      expect(await page.getByTestId('demo-owner-login').count()).toBe(0);
      const homeText = await page.locator('body').innerText();
      expect(homeText.toLowerCase()).not.toContain('genuine');

      await setTheme(page, 'daylight');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-home-uninitialized-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-home-uninitialized-underlift.png') });
      await setTheme(page, 'daylight');

      // Navigate into /setup wizard
      await page.getByTestId('setup-shop-cta').click();
      await page.waitForURL('**/setup');
      const wizard = page.getByTestId('z39-setup-wizard');
      await wizard.waitFor({ state: 'visible' });

      // Step 1: Shop Identity
      await page.getByTestId('setup-shop-name').fill('Apex Wrench & Alignment');
      await page.getByTestId('setup-public-slug').fill('apex-wrench');
      await page.getByTestId('setup-shop-phone').fill('+14155550199');
      await page.getByTestId('setup-shop-address').fill('120 Industrial Way, San Rafael, CA');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(wizard, 'Z39-SETUP-WIZARD.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-setup-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-setup-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/setup (Step 1)');

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByTestId('setup-next-btn').click();

      // Step 2: Rates & Tax
      await page.getByTestId('setup-labor-rate').waitFor({ state: 'visible' });
      await page.getByTestId('setup-labor-rate').fill('175.00');
      await page.getByTestId('setup-tax-rate').fill('8.75');
      await page.getByTestId('setup-next-btn').click();

      // Step 3: Owner Account
      await page.getByTestId('setup-owner-name').waitFor({ state: 'visible' });
      await page.getByTestId('setup-owner-name').fill('Maria Lopez');
      await page.getByTestId('setup-owner-email').fill('maria@apexwrench.local');
      await page.getByTestId('setup-owner-password').fill('StrongPass123!');
      await page.getByTestId('setup-owner-confirm-password').fill('StrongPass123!');
      await page.getByTestId('setup-complete-btn').click();

      await page.waitForURL('**/counter');
      await page.getByTestId('counter-sidebar').waitFor({ state: 'visible' });
      await expect
        .poll(async () => page.getByTestId('counter-sidebar').innerText())
        .toContain('Apex Wrench & Alignment');

      // Revisiting /setup locks cleanly & API returns 409 ALREADY_INITIALIZED
      await page.goto(`${stack.webUrl}/setup`, { waitUntil: 'networkidle' });
      await page.getByTestId('setup-already-initialized').waitFor({ state: 'visible' });
      await page.getByTestId('setup-go-signin-btn').waitFor({ state: 'visible' });

      const rebootstrapStatus = await page.evaluate(async () => {
        const res = await fetch('/api/v1/public/bootstrap', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            shop_name: 'Hijack Shop',
            public_slug: 'hijack-shop',
            owner_full_name: 'Attacker',
            owner_email: 'attacker@bad.local',
            owner_password: 'Password123!',
          }),
        });
        return res.status;
      });
      expect(rebootstrapStatus).toBe(409);
    } finally {
      await ctx.close();
    }
  });
});

describe('V1.8 Multi-Shop Rollup, Fleet AR Statement & Vehicle Quick Specs (Z40–Z42)', () => {
  let stack: IsolatedStack;

  beforeAll(async () => {
    stack = await startIsolatedStack({
      prefix: 'v18seed',
      seedDemo: true,
      enableDemoLogin: true,
    });
  });

  afterAll(async () => {
    await stopIsolatedStack(stack);
  });

  it('provisions 2nd shop, renders Multi-Shop Org Rollup, Sales Tax Summary + CSV & Advisor Leaderboard (Z40), captures screenshots, and passes axe-core', async () => {
    const ctx: BrowserContext = await stack.browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByTestId('demo-owner-login').click();
      await page.waitForURL('**/counter');

      // Add 2nd shop via Settings Add Shop modal
      await page.goto(`${stack.webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page.getByTestId('add-shop-open-btn').first().click();
      await page.getByTestId('add-shop-modal').waitFor({ state: 'visible' });
      await page.getByTestId('add-shop-name-input').fill('North Bay Diesel & Fleet');
      await page.getByTestId('submit-create-shop-btn').click();
      await page.getByTestId('add-shop-modal').waitFor({ state: 'detached' });

      // Reports Command Center: Org Rollup + Sales Tax + Advisor Leaderboard
      await page.goto(`${stack.webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      const ownerReports = page.getByTestId('z40-owner-reports');
      const orgRollup = page.getByTestId('z40-org-rollup');
      const salesTax = page.getByTestId('z40-sales-tax');
      const advisorBoard = page.getByTestId('z40-advisor-leaderboard');
      await ownerReports.waitFor({ state: 'visible' });
      await orgRollup.waitFor({ state: 'visible' });
      await salesTax.waitFor({ state: 'visible' });
      await advisorBoard.waitFor({ state: 'visible' });

      expect(await orgRollup.locator('[data-testid^="org-rollup-shop-"]').count()).toBeGreaterThanOrEqual(2);
      expect(await orgRollup.innerText()).toContain('North Bay Diesel & Fleet');
      expect(await advisorBoard.locator('[data-testid^="advisor-row-"]').count()).toBeGreaterThanOrEqual(1);

      const csvRes = await page.evaluate(async () => {
        const res = await fetch('/api/v1/reports/sales-tax?format=csv', {
          credentials: 'include',
        });
        return {
          status: res.status,
          type: res.headers.get('content-type') ?? '',
          text: await res.text(),
        };
      });
      expect(csvRes.status).toBe(200);
      expect(csvRes.type).toContain('text/csv');
      expect(csvRes.text.length).toBeGreaterThan(20);

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(ownerReports, 'Z40-OWNER-REPORTS.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-reports-v18-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-reports-v18-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/counter/reports (Z40)');
    } finally {
      await ctx.close();
    }
  });

  it('opens Printable Fleet AR Statement & executes FIFO Batch Payment (Z41), captures screenshots, and passes axe-core', async () => {
    const ctx: BrowserContext = await stack.browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByTestId('demo-owner-login').click();
      await page.waitForURL('**/counter');

      await page.goto(`${stack.webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      const stmtLink = page.locator('[data-testid^="ar-statement-link-"]').first();
      await stmtLink.waitFor({ state: 'visible' });
      await stmtLink.click();

      await page.waitForURL('**/counter/customers/*/statement');
      const stmtRoot = page.getByTestId('z41-fleet-statement');
      await stmtRoot.waitFor({ state: 'visible' });
      const initialBalanceText = await page.getByTestId('statement-total-ar').innerText();
      expect(initialBalanceText).toContain('$');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(stmtRoot, 'Z41-FLEET-STATEMENT.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-statement-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-statement-underlift.png') });
      await setTheme(page, 'daylight');

      // Record FIFO Batch Payment -> reduces total AR balance
      await page.getByTestId('batch-payment-amount').fill('50.00');
      await page.getByTestId('batch-payment-ref').fill('CHK-V18-8841');
      await page.getByTestId('submit-batch-payment-btn').click();
      await page.getByTestId('batch-payment-result').waitFor({ state: 'visible' });
      expect(await page.getByTestId('batch-payment-result').innerText()).toContain('$50.00');

      const updatedBalanceText = await page.getByTestId('statement-total-ar').innerText();
      expect(updatedBalanceText).not.toBe(initialBalanceText);

      await sweepViewportsAndThemes(page, '/counter/customers/[id]/statement (Z41)');
    } finally {
      await ctx.close();
    }
  });

  it('displays Vehicle Quick Specs & external ALLDATA/ProDemand template launcher on Counter RO & Bay DVI (Z42), enforces zero demo branding in source, and passes axe-core', async () => {
    const seed = stack.seed!;
    const ctx: BrowserContext = await stack.browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${stack.webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByTestId('demo-owner-login').click();
      await page.waitForURL('**/counter');

      // Configure custom Repair Data URL template in Shop Settings
      await page.goto(`${stack.webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page
        .getByTestId('settings-repair-data-template')
        .fill('https://repair.example.local/lookup?year={year}&make={make}&model={model}&vin={vin}');
      await page.getByTestId('save-shop-profile').click();
      await page.getByTestId('settings-success-badge').waitFor({ state: 'visible' });

      // Counter RO Detail Quick-Specs card
      await page.goto(`${stack.webUrl}/counter/ro/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });
      const quickSpecs = page.getByTestId('z42-vehicle-quick-specs');
      await quickSpecs.waitFor({ state: 'visible' });
      const specText = await quickSpecs.innerText();
      expect(specText).toContain('0W-20');

      const customHref = await page
        .getByTestId('quick-spec-custom-repair-link')
        .getAttribute('href');
      expect(customHref).toContain('year=2019');
      expect(customHref).toContain('make=Honda');
      expect(customHref).toContain('model=Accord');

      // Update objective lug nut torque spec via modal -> persists
      await page.getByTestId('edit-vehicle-specs-btn').click();
      await page.getByTestId('spec-input-lug-torque').fill('85');
      await page.getByTestId('submit-vehicle-specs-btn').click();
      await page.getByTestId('spec-input-lug-torque').waitFor({ state: 'detached' });
      await expect
        .poll(async () => quickSpecs.innerText())
        .toContain('85');

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(quickSpecs, 'Z42-VEHICLE-QUICK-SPECS.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-ro-v18-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-ro-v18-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, `/counter/ro/${seed.fiftyLineRoId} (Z42)`);
    } finally {
      await ctx.close();
    }

    // Fresh Bay context verifies Z42 Quick-Specs inside Bay DVI Builder
    const bayCtx: BrowserContext = await stack.browser.newContext({
      viewport: { width: 720, height: 1024 },
    });
    const bayPage = await bayCtx.newPage();
    try {
      await bayPage.goto(`${stack.webUrl}/`, { waitUntil: 'networkidle' });
      await bayPage.getByTestId('demo-tech-login').click();
      await bayPage.waitForURL('**/bay');
      await bayPage.goto(`${stack.webUrl}/bay/dvi/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });
      await bayPage.getByTestId('z42-vehicle-quick-specs').waitFor({ state: 'visible' });
      await sweepViewportsAndThemes(bayPage, `/bay/dvi/${seed.fiftyLineRoId} (Z42)`);
    } finally {
      await bayCtx.close();
    }

    // Repo-wide De-Brand invariant: zero hardcoded "genuine" references in apps/web/src or apps/api/src
    const webHits = findLiteralMatches(join(REPO_ROOT, 'apps/web/src'), /genuine/i);
    const apiHits = findLiteralMatches(join(REPO_ROOT, 'apps/api/src'), /genuine/i);
    expect(webHits).toEqual([]);
    expect(apiHits).toEqual([]);
  });
});
