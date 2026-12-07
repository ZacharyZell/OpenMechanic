/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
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
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const BRAIN_SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots';
const DOCS_SCREENSHOT_DIR = resolve(REPO_ROOT, 'docs/screenshots');
const DEMO_PASS = ['demo', '1234'].join('');
const BOOKKEEPER_CRED = ['Bookkeeper', '123!'].join('');

const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const JARGON_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'BigInt', regex: /\bBigInt\b/ },
  { label: 'SSRF-hardened', regex: /SSRF-hardened/i },
  { label: 'mutex', regex: /\bmutex\b/i },
  { label: '428-gated', regex: /428-gated/i },
  { label: 'UNSAFE_SVG_CONTENT', regex: /UNSAFE_SVG_CONTENT/ },
  { label: 'Canonical OpenMechanic', regex: /Canonical OpenMechanic/i },
  { label: 'GL splits', regex: /\bGL splits\b/i },
];

async function waitForVisualSettle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if ('fonts' in document) {
      await document.fonts.ready;
    }
  });
  await page.waitForTimeout(180);
}

async function saveZ74Screenshot(
  page: Page,
  filename: string,
  options: { fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {},
): Promise<string> {
  await waitForVisualSettle(page);
  const docsPath = join(DOCS_SCREENSHOT_DIR, filename);
  await page.screenshot({
    path: docsPath,
    fullPage: options.fullPage ?? false,
    clip: options.clip,
  });
  copyFileSync(docsPath, join(BRAIN_SCREENSHOT_DIR, filename));
  return docsPath;
}

async function saveZ74LocatorScreenshot(locator: Locator, filename: string): Promise<string> {
  await locator.scrollIntoViewIfNeeded();
  await waitForVisualSettle(locator.page());
  const docsPath = join(DOCS_SCREENSHOT_DIR, filename);
  await locator.screenshot({ path: docsPath });
  copyFileSync(docsPath, join(BRAIN_SCREENSHOT_DIR, filename));
  return docsPath;
}

async function assertFullAxeLightAndDark(page: Page, routeLabel: string): Promise<void> {
  for (const theme of ['daylight', 'underlift'] as const) {
    await setTheme(page, theme);
    await assertNoOverflowAndZeroContrastViolations(page, `${routeLabel} [${theme}]`);
    const fullAxe = await new AxeBuilder({ page }).analyze();
    expect(
      fullAxe.violations,
      `${routeLabel} [${theme}] full-ruleset axe violations:\n${JSON.stringify(fullAxe.violations, null, 2)}`,
    ).toHaveLength(0);
  }
  await setTheme(page, 'daylight');
}

async function assertZeroHorizontalOverflowAllViewports(
  page: Page,
  routeLabel: string,
  restoreViewport = { width: 1440, height: 900 },
): Promise<void> {
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 720, height: 1024 },
    { width: 390, height: 844 },
    { width: 344, height: 740 },
  ]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(140);
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      dims.scrollWidth,
      `${routeLabel} at ${vp.width}x${vp.height}: scrollWidth (${dims.scrollWidth}) > innerWidth (${dims.innerWidth})`,
    ).toBeLessThanOrEqual(dims.innerWidth);
  }
  await page.setViewportSize(restoreViewport);
}

async function assertZeroJargonInMain(page: Page, routeLabel: string): Promise<void> {
  const mainText = await page.evaluate(() => {
    const el = document.querySelector('main') ?? document.body;
    return el.innerText || '';
  });
  for (const { label, regex } of JARGON_PATTERNS) {
    expect(
      regex.test(mainText),
      `${routeLabel}: prohibited jargon "${label}" found in rendered text`,
    ).toBe(false);
  }
}

async function loginDemoButton(
  page: Page,
  webUrl: string,
  roleTestId: 'demo-owner-login' | 'demo-advisor-login' | 'demo-tech-login',
  expectedUrlPart: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  await page.getByTestId(roleTestId).click();
  await page.waitForURL(`**${expectedUrlPart}*`);
  await page.waitForLoadState('networkidle');
}

async function loginWithEmail(
  page: Page,
  webUrl: string,
  email: string,
  cred: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  const emailInput = page.locator('input[type="email"]');
  const passwordInput = page.locator('input[type="password"]');
  await emailInput.waitFor({ state: 'visible', timeout: 10_000 });
  await emailInput.fill(email);
  await passwordInput.fill(cred);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/counter*');
  await page.waitForLoadState('networkidle');
}

describe('V1.29 Multi-Persona UX Clarity, Concise Front & Meta Back-Office (Z74)', () => {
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
    mkdirSync(BRAIN_SCREENSHOT_DIR, { recursive: true });
    mkdirSync(DOCS_SCREENSHOT_DIR, { recursive: true });

    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v129-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v129-e2e-'));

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
    process.env['MEDIA_STORAGE_DIR'] = mediaDir;
    seed = await seedTwoShops(adminPool);
    await seedGenuineMotorsDemoExtras(adminPool, seed);

    await adminPool.query(
      `UPDATE public.users SET password_hash = $1 WHERE lower(btrim(email)) = 'bookkeeper@shopa.local'`,
      [hashPasswordScrypt(BOOKKEEPER_CRED)],
    );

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
      DEMO_PASSWORD: DEMO_PASS,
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

    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--headless=new',
      ],
    });
  }, 120_000);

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
        // ignore
      }
    }
    if (apiApp) {
      apiApp.server?.closeAllConnections?.();
      await Promise.race([
        apiApp.close().catch(() => undefined),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
    await Promise.allSettled([
      appPool?.end(),
      portalPool?.end(),
      adminPool?.end(),
    ]);
    if (pgDataDir && existsSync(pgDataDir)) {
      try {
        execFileSync(
          resolvePgBin('pg_ctl'),
          ['-D', pgDataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'],
          { stdio: 'pipe' },
        );
      } catch {
        // ignore
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  }, 30_000);

  it(
    'Part 1 (Logged-Out Concise Front, Zero-401 Guard, iOS 390px Above-Fold, Driver Isolation & Axe/Overflow)',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await ctx.newPage();

      const unexpected401s: Array<{ route: string; url: string }> = [];
      let currentRoute = '/';
      page.on('response', (res) => {
        if (res.status() === 401) {
          const url = res.url();
          if (!url.endsWith('/api/v1/auth/me')) {
            unexpected401s.push({ route: currentRoute, url });
          }
        }
      });

      try {
        // 1A. Concise Front `/` logged out
        currentRoute = '/';
        await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });

        // Topbar omits redundant Sign-In button on /
        const homeHeaderLinks = await page.locator('header a[href="/"]').count();
        expect(homeHeaderLinks).toBeLessThanOrEqual(1);

        // 3-Role Overview replaces dead-end /counter* links
        await page.getByTestId('z74-logged-out-role-overview').waitFor({ state: 'visible' });
        const deadEndCounterLinks = await page.locator('main a[href^="/counter"]').count();
        expect(deadEndCounterLinks).toBe(0);

        await page.getByTestId('driver-app-card').waitFor({ state: 'visible' });
        await page.getByTestId('login-mode-toggle').waitFor({ state: 'visible' });
        const guideBtnBox = await page.getByTestId('open-install-guide-btn').boundingBox();
        expect(guideBtnBox).not.toBeNull();
        expect(guideBtnBox!.height).toBeGreaterThanOrEqual(44);

        await assertZeroJargonInMain(page, '/ (logged out)');
        await assertFullAxeLightAndDark(page, '/ (logged out)');
        await assertZeroHorizontalOverflowAllViewports(page, '/ (logged out)');

        // Screenshots 1 & 2: Light & Dark 1440px logged-out home
        await page.setViewportSize({ width: 1440, height: 900 });
        await setTheme(page, 'daylight');
        await saveZ74Screenshot(page, 'Z74-home-loggedout-1440.png');

        await setTheme(page, 'underlift');
        await saveZ74Screenshot(page, 'Z74-home-loggedout-dark-1440.png');
        await setTheme(page, 'daylight');

        // 1B. Zero-401 gate across /counter* when logged out
        for (const route of [
          '/counter',
          '/counter/closeout',
          '/counter/reports',
          '/counter/payroll',
          '/counter/settings',
        ]) {
          currentRoute = route;
          await page.goto(`${webUrl}${route}`, { waitUntil: 'networkidle' });
          await page.getByTestId('counter-auth-required').waitFor({ state: 'visible' });
        }
        expect(
          unexpected401s,
          `Unexpected 401 responses on logged-out routes: ${JSON.stringify(unexpected401s)}`,
        ).toEqual([]);

        // 1C. Driver Mode strict isolation + jargon check
        await page.goto(`${webUrl}/?mode=driver`, { waitUntil: 'networkidle' });
        await page.getByTestId('driver-mode-directory-btn').waitFor({ state: 'visible' });
        await page.getByTestId('driver-mode-diagnose-btn').waitFor({ state: 'visible' });
        await page.getByTestId('driver-mode-book-btn').waitFor({ state: 'visible' });
        await page.getByTestId('driver-mode-token-input').waitFor({ state: 'visible' });
        await page.getByTestId('driver-mode-token-submit').waitFor({ state: 'visible' });

        expect(await page.getByTestId('demo-owner-login').count()).toBe(0);
        expect(await page.getByTestId('demo-advisor-login').count()).toBe(0);
        expect(await page.getByTestId('demo-tech-login').count()).toBe(0);
        expect(await page.getByTestId('driver-app-card').count()).toBe(0);

        const driverHomeText = await page.locator('main').innerText();
        for (const forbidden of [
          'Open Counter',
          'Open Bay PWA',
          'Service Counter',
          'RO-verified',
          'bay slot',
          'pricing matrices',
          'wholesale cost leaks',
        ]) {
          expect(driverHomeText).not.toContain(forbidden);
        }

        // /drivers directory jargon sweep
        await page.goto(`${webUrl}/drivers`, { waitUntil: 'networkidle' });
        await page.getByTestId('z43-driver-directory').waitFor({ state: 'visible' });
        const driversDirText = await page.locator('main').innerText();
        for (const forbidden of [
          'RO-verified',
          'bay slot',
          'pricing matrices',
          'wholesale cost leaks',
          'PWA',
        ]) {
          expect(driversDirText).not.toContain(forbidden);
        }
      } finally {
        await ctx.close();
      }

      // 1D. Emulated iPhone Safari UA at 390x844: login-mode-toggle above fold + IosInstallHint cleanly below Sign-In
      const iosCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        userAgent: IPHONE_SAFARI_UA,
        isMobile: true,
        hasTouch: true,
      });
      const iosPage = await iosCtx.newPage();
      try {
        await iosPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        const toggle = iosPage.getByTestId('login-mode-toggle');
        const hint = iosPage.getByTestId('ios-install-hint');
        await toggle.waitFor({ state: 'visible' });
        await hint.waitFor({ state: 'visible' });

        const toggleBox = await toggle.boundingBox();
        const hintBox = await hint.boundingBox();
        expect(toggleBox).not.toBeNull();
        expect(hintBox).not.toBeNull();
        expect(toggleBox!.y).toBeLessThan(320);
        expect(hintBox!.y).toBeGreaterThan(toggleBox!.y + toggleBox!.height);

        await assertZeroHorizontalOverflowAllViewports(iosPage, 'iOS Safari /', {
          width: 390,
          height: 844,
        });
        await setTheme(iosPage, 'daylight');
        // Screenshot 3: Z74-home-ios-390.png
        await saveZ74Screenshot(iosPage, 'Z74-home-ios-390.png');
      } finally {
        await iosCtx.close();
      }
    },
    120_000,
  );

  it(
    'Part 2 (Role-Aware Launchpad on /, CounterShell 1280x800, BackOfficeNavStrip, Reports Sales Tax, Closeout Guide/Inspector/Tenders, Payroll & Settings + Staff Invite Header)',
    async () => {
      // 2A. OWNER Launchpad, Sidebar, BackOfficeNavStrip, Reports, Closeout & Settings
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const ownerPage = await ownerCtx.newPage();

      try {
        await loginDemoButton(ownerPage, webUrl, 'demo-owner-login', '/counter');

        // Verify CounterShell at 1280x800
        await ownerPage.setViewportSize({ width: 1280, height: 800 });
        await ownerPage.waitForTimeout(160);
        await ownerPage.getByTestId('sidebar-group-front-desk').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('sidebar-group-books-office').waitFor({ state: 'visible' });
        expect(await ownerPage.getByTestId('sidebar-group-front-desk').innerText()).toMatch(/FRONT DESK/i);
        expect(await ownerPage.getByTestId('sidebar-group-books-office').innerText()).toMatch(/BOOKS & OFFICE/i);
        expect(await ownerPage.getByTestId('counter-topbar-role-badge').innerText()).toContain('Shop Owner');

        const footerText = await ownerPage.locator('footer').innerText();
        expect(footerText).toContain('Simple Mode');
        await ownerPage.getByTestId('ui-mode-pro').click();
        expect(await ownerPage.locator('footer').innerText()).toContain('Actions');
        await ownerPage.getByTestId('ui-mode-simple').click();

        const navMetrics = await ownerPage.evaluate(() => {
          const nav = document.querySelector('aside nav');
          const topLinks = document.querySelectorAll('aside nav > div:first-child a');
          return {
            topLinkCount: topLinks.length,
            scrollHeight: nav?.scrollHeight ?? 0,
            clientHeight: nav?.clientHeight ?? 0,
          };
        });
        expect(navMetrics.topLinkCount).toBeLessThanOrEqual(10);
        expect(navMetrics.scrollHeight).toBeLessThanOrEqual(navMetrics.clientHeight + 2);

        // Screenshot 6: Z74-counter-grouped-sidebar-1280.png
        await setTheme(ownerPage, 'daylight');
        await saveZ74Screenshot(ownerPage, 'Z74-counter-grouped-sidebar-1280.png');
        await assertZeroJargonInMain(ownerPage, '/counter');

        // Navigate back to / at 1440x900 for OWNER Launchpad
        await ownerPage.setViewportSize({ width: 1440, height: 900 });
        await ownerPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        const ownerLaunchpad = ownerPage.getByTestId('z74-role-launchpad');
        await ownerLaunchpad.waitFor({ state: 'visible' });

        for (const tileId of [
          'launchpad-tile-closeout',
          'launchpad-tile-sales-tax',
          'launchpad-tile-payroll',
          'launchpad-tile-reports',
          'launchpad-tile-team',
          'launchpad-tile-counter',
        ]) {
          await ownerPage.getByTestId(tileId).waitFor({ state: 'visible' });
        }

        // Screenshots 4 & 5: Z74-home-owner-launchpad-1440.png & Z74-launchpad-closeup.png
        await setTheme(ownerPage, 'daylight');
        await saveZ74Screenshot(ownerPage, 'Z74-home-owner-launchpad-1440.png');
        await saveZ74LocatorScreenshot(ownerLaunchpad, 'Z74-launchpad-closeup.png');

        // Click launchpad-tile-sales-tax -> /counter/reports?section=sales-tax (CdtfaSalesTaxCard immediately at top y < 360)
        await ownerPage.getByTestId('launchpad-tile-sales-tax').click();
        await ownerPage.waitForURL('**/counter/reports?section=sales-tax');
        await ownerPage.waitForLoadState('networkidle');
        const taxCard = ownerPage.getByTestId('z71-cdtfa-sales-tax');
        await taxCard.waitFor({ state: 'visible' });
        const taxBox = await taxCard.boundingBox();
        expect(taxBox).not.toBeNull();
        expect(taxBox!.y).toBeLessThan(360);

        // Screenshot 7: Z74-reports-sales-tax-1440.png
        await saveZ74Screenshot(ownerPage, 'Z74-reports-sales-tax-1440.png');
        await assertZeroJargonInMain(ownerPage, '/counter/reports?section=sales-tax');

        // Check BackOfficeNavStrip across reports -> closeout -> payroll -> settings
        await ownerPage.getByTestId('z74-back-office-nav').waitFor({ state: 'visible' });

        // Reports default All Reports vs tab isolation
        await ownerPage.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('z70-closed-invoiced-revenue').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('z70-who-owes-card').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('z71-cdtfa-sales-tax').waitFor({ state: 'visible' });

        await ownerPage.getByTestId('reports-tab-sales-tax').click();
        await ownerPage.getByTestId('z71-cdtfa-sales-tax').waitFor({ state: 'visible' });
        expect(await ownerPage.getByTestId('z70-closed-invoiced-revenue').count()).toBe(0);

        // Navigate via BackOfficeNavStrip to Daily Closeout
        await ownerPage.getByTestId('bo-nav-closeout').click();
        await ownerPage.waitForURL('**/counter/closeout*');
        await ownerPage.waitForLoadState('networkidle');
        await ownerPage.getByTestId('z74-back-office-nav').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('z74-closeout-guide').waitFor({ state: 'visible' });

        // Verify ACH / Bank Transfer & Extended Warranty labels (no Ach / Warranty Esc)
        const closeoutText = await ownerPage.locator('main').innerText();
        expect(closeoutText).toContain('ACH / Bank Transfer');
        expect(closeoutText).toContain('Extended Warranty');
        expect(closeoutText).not.toMatch(/\bAch\b/);
        expect(closeoutText).not.toContain('Warranty Esc');

        // Click Inspect on RO #1121 (ACH) to open inline RO Inspector
        await ownerPage.getByTestId('closeout-inspect-ro-1121').click();
        const inspector = ownerPage.getByTestId('z74-closeout-ro-inspector');
        await inspector.waitFor({ state: 'visible' });
        expect(await inspector.innerText()).toContain('ACH / Bank Transfer');

        // Screenshot 8: Z74-closeout-guide-ach-1440.png
        await saveZ74Screenshot(ownerPage, 'Z74-closeout-guide-ach-1440.png');
        await assertZeroJargonInMain(ownerPage, '/counter/closeout');
        await assertFullAxeLightAndDark(ownerPage, '/counter/closeout');
        await assertZeroHorizontalOverflowAllViewports(ownerPage, '/counter/closeout');

        // Mobile Closeout at 390x844
        await ownerPage.setViewportSize({ width: 390, height: 844 });
        await ownerPage.waitForTimeout(160);
        await ownerPage.getByTestId('z74-mobile-closeout-cards').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('mobile-closeout-inspect-ro-1121').waitFor({ state: 'visible' });
        // Screenshot 9: Z74-closeout-mobile-390.png
        await saveZ74Screenshot(ownerPage, 'Z74-closeout-mobile-390.png');
        await ownerPage.setViewportSize({ width: 1440, height: 900 });

        // Navigate via BackOfficeNavStrip to Weekly Payroll
        await ownerPage.getByTestId('bo-nav-payroll').click();
        await ownerPage.waitForURL('**/counter/payroll*');
        await ownerPage.waitForLoadState('networkidle');
        await ownerPage.getByTestId('z74-back-office-nav').waitFor({ state: 'visible' });

        await ownerPage.getByTestId('payroll-run-this-week-btn').click();
        await ownerPage.getByTestId('z63-period-table').waitFor({ state: 'visible' });
        expect(await ownerPage.getByTestId('payroll-export-adp-v126-btn').innerText()).toContain(
          'ADP RUN + PTO (.csv)',
        );
        expect(await ownerPage.getByTestId('payroll-export-openmechanic-btn').innerText()).toContain(
          'Full Payroll Spreadsheet (.csv)',
        );

        const payrollMainText = await ownerPage.locator('main').innerText();
        expect(payrollMainText).toContain('Service Advisor');
        expect(payrollMainText).toContain('Shop Time');
        const disclaimerText = await ownerPage.getByTestId('payroll-226-disclaimer').innerText();
        expect(disclaimerText).not.toContain('flagged_hours');
        expect(disclaimerText).not.toContain('clocked_minutes');
        await assertZeroJargonInMain(ownerPage, '/counter/payroll');

        // Navigate via BackOfficeNavStrip to Settings (?tab=team)
        await ownerPage.getByTestId('bo-nav-settings').click();
        await ownerPage.waitForURL('**/counter/settings*');
        await ownerPage.waitForLoadState('networkidle');
        await ownerPage.getByTestId('z74-back-office-nav').waitFor({ state: 'visible' });

        for (const tabKey of [
          'profile',
          'tax_matrices',
          'canned_jobs',
          'team',
          'integrations',
          'byo_integrations',
          'backups',
          'bay_qr',
        ]) {
          await ownerPage.getByTestId(`settings-tab-${tabKey}`).waitFor({ state: 'visible' });
        }
        expect(await ownerPage.getByTestId('settings-tab-team').innerText()).toContain(
          'Team & Permissions',
        );
        expect(await ownerPage.getByTestId('settings-tab-integrations').innerText()).toContain(
          'Reviews & Team Skills',
        );
        expect(await ownerPage.getByTestId('settings-tab-byo_integrations').innerText()).toContain(
          'Connected Apps',
        );
        await assertZeroJargonInMain(ownerPage, '/counter/settings');

        // Create a staff invite with (415) phone to test Team Roster formatting AND /invite/[token] title
        await ownerPage.getByTestId('settings-tab-team').click();
        await ownerPage.getByTestId('z72-team-roster-table').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('team-add-employee-btn').click();
        await ownerPage.getByTestId('z72-add-employee-modal').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('add-employee-name-input').fill('Clara Vance');
        await ownerPage.getByTestId('add-employee-email-input').fill('clara.v129@shopa.local');
        await ownerPage.getByTestId('add-employee-phone-input').fill('4155550199');
        await ownerPage.getByTestId('add-employee-role-select').selectOption('TECH');
        await ownerPage.getByTestId('add-employee-mode-select').selectOption('INVITE');
        await ownerPage.getByTestId('add-employee-submit-btn').click();

        await ownerPage.getByTestId('z72-credentials-share-modal').waitFor({ state: 'visible' });
        const inviteUrl = (
          await ownerPage.getByTestId('credentials-invite-url-value').innerText()
        ).trim();
        await ownerPage.getByTestId('credentials-share-done-btn').click();

        const rosterText = await ownerPage.getByTestId('z72-team-roster-table').innerText();
        expect(rosterText).toContain('(415) 555-0199');

        // Verify /invite/[token] header shows Staff Account Setup (NOT Digital Estimate & Inspection)
        const inviteCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const invitePage = await inviteCtx.newPage();
        try {
          await invitePage.goto(inviteUrl, { waitUntil: 'networkidle' });
          const portalTitle = await invitePage.getByTestId('portal-layout-title').innerText();
          expect(portalTitle.trim()).toBe('Staff Account Setup');
          expect(portalTitle).not.toContain('Digital Estimate & Inspection');
        } finally {
          await inviteCtx.close();
        }

        // Remaining Counter pages jargon sweep (/counter/parts & /counter/intake)
        await ownerPage.goto(`${webUrl}/counter/parts`, { waitUntil: 'networkidle' });
        await assertZeroJargonInMain(ownerPage, '/counter/parts');
        await ownerPage.goto(`${webUrl}/counter/intake`, { waitUntil: 'networkidle' });
        await assertZeroJargonInMain(ownerPage, '/counter/intake');
      } finally {
        await ownerCtx.close();
      }

      // 2B. BOOKKEEPER Launchpad & Closeout parity
      const bkCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const bkPage = await bkCtx.newPage();
      try {
        await loginWithEmail(bkPage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        await bkPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        await bkPage.getByTestId('z74-role-launchpad').waitFor({ state: 'visible' });
        await bkPage.getByTestId('launchpad-tile-sales-tax').waitFor({ state: 'visible' });
        await bkPage.getByTestId('launchpad-tile-closeout').waitFor({ state: 'visible' });

        await bkPage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await bkPage.getByTestId('z74-closeout-guide').waitFor({ state: 'visible' });
        await bkPage.getByTestId('z74-back-office-nav').waitFor({ state: 'visible' });
      } finally {
        await bkCtx.close();
      }

      // 2C. SERVICE_ADVISOR Launchpad
      const advCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const advPage = await advCtx.newPage();
      try {
        await loginDemoButton(advPage, webUrl, 'demo-advisor-login', '/counter');
        await advPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        await advPage.getByTestId('z74-role-launchpad').waitFor({ state: 'visible' });
        for (const tileId of [
          'launchpad-tile-counter',
          'launchpad-tile-intake',
          'launchpad-tile-parts',
          'launchpad-tile-schedule',
          'launchpad-tile-customers',
          'launchpad-tile-reports',
        ]) {
          await advPage.getByTestId(tileId).waitFor({ state: 'visible' });
        }
      } finally {
        await advCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 3 (TECH Launchpad, Counter Guard, /bay Zero-Clipping at 344/390/720, Jargon Sweep & Bay Screenshots)',
    async () => {
      const techCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const techPage = await techCtx.newPage();

      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');

        // TECH Launchpad on /
        await techPage.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('z74-role-launchpad').waitFor({ state: 'visible' });
        for (const tileId of [
          'launchpad-tile-bay',
          'launchpad-tile-dvi',
          'launchpad-tile-driver-preview',
        ]) {
          await techPage.getByTestId(tileId).waitFor({ state: 'visible' });
        }

        // TECH counter-tech-forbidden guard on /counter/closeout
        await techPage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('counter-tech-forbidden').waitFor({ state: 'visible' });

        // /bay action button zero-clipping & >= 44px height at 344x740, 390x844, 720x1024
        await techPage.goto(`${webUrl}/bay`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('bay-scan-vin-btn').waitFor({ state: 'visible' });

        const bayButtonIds = [
          'bay-scan-vin-btn',
          'bay-switch-tech-btn',
          'bay-my-stubs-btn',
          'bay-time-off-btn',
          'bay-password-pin-btn',
          'bay-onboarding-launcher',
        ] as const;

        for (const vp of [
          { width: 344, height: 740 },
          { width: 390, height: 844 },
          { width: 720, height: 1024 },
        ]) {
          await techPage.setViewportSize(vp);
          await techPage.waitForTimeout(160);
          const overflow = await techPage.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

          for (const btnId of bayButtonIds) {
            const box = await techPage.getByTestId(btnId).boundingBox();
            expect(box, `${btnId} missing boundingBox at ${vp.width}x${vp.height}`).not.toBeNull();
            expect(box!.height, `${btnId} height < 44 at ${vp.width}`).toBeGreaterThanOrEqual(44);
            expect(box!.x, `${btnId} x < 0 at ${vp.width}`).toBeGreaterThanOrEqual(0);
            expect(
              box!.x + box!.width,
              `${btnId} clipped right edge (${box!.x + box!.width} > ${vp.width})`,
            ).toBeLessThanOrEqual(vp.width + 0.5);
          }
        }

        // Screenshot 10: Z74-bay-toolbar-344.png (Light)
        await techPage.setViewportSize({ width: 344, height: 740 });
        await setTheme(techPage, 'daylight');
        await saveZ74Screenshot(techPage, 'Z74-bay-toolbar-344.png');

        // Screenshot 11: Z74-bay-tablet-720.png (Dark underlift)
        await techPage.setViewportSize({ width: 720, height: 1024 });
        await setTheme(techPage, 'underlift');
        await saveZ74Screenshot(techPage, 'Z74-bay-tablet-720.png');
        await setTheme(techPage, 'daylight');

        // Full Axe Light/Dark + Jargon sweep on /bay & /bay/onboarding
        await techPage.setViewportSize({ width: 1440, height: 900 });
        await assertFullAxeLightAndDark(techPage, '/bay');
        await assertZeroJargonInMain(techPage, '/bay');
        expect(await techPage.locator('body').innerText()).not.toMatch(/\bPWA\b/);

        await techPage.goto(`${webUrl}/bay/onboarding`, { waitUntil: 'networkidle' });
        await assertZeroJargonInMain(techPage, '/bay/onboarding');
        expect(await techPage.locator('body').innerText()).not.toMatch(/\bPWA\b/);
      } finally {
        await techCtx.close();
      }
    },
    120_000,
  );
});
