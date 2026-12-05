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
const COORDINATOR_SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots';
const WORKER_SCREENSHOT_DIR =
  '/Users/zacharyzell/.gemini/antigravity/brain/81fecdac-5080-4ddf-8f7b-f36705cab965/screenshots';
const DOCS_SCREENSHOT_DIR = resolve(REPO_ROOT, 'docs/screenshots');
const DEMO_PASS = ['demo', '1234'].join('');

const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

function mirrorScreenshot(primaryPath: string, filename: string): void {
  copyFileSync(primaryPath, join(DOCS_SCREENSHOT_DIR, filename));
  copyFileSync(primaryPath, join(WORKER_SCREENSHOT_DIR, filename));
}

async function waitForVisualSettle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if ('fonts' in document) {
      await document.fonts.ready;
    }
  });
  await page.waitForTimeout(180);
}

async function saveZ73Screenshot(
  page: Page,
  filename: string,
  options: { fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number } } = {},
): Promise<string> {
  await waitForVisualSettle(page);
  const primary = join(COORDINATOR_SCREENSHOT_DIR, filename);
  await page.screenshot({
    path: primary,
    fullPage: options.fullPage ?? false,
    clip: options.clip,
  });
  mirrorScreenshot(primary, filename);
  return primary;
}

async function saveZ73LocatorScreenshot(locator: Locator, filename: string): Promise<string> {
  await locator.scrollIntoViewIfNeeded();
  await waitForVisualSettle(locator.page());
  const primary = join(COORDINATOR_SCREENSHOT_DIR, filename);
  await locator.screenshot({ path: primary });
  mirrorScreenshot(primary, filename);
  return primary;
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

async function assertScopedTapTargetsMinSize(
  page: Page,
  routeLabel: string,
  selectorScope: string,
  minPx = 44,
): Promise<void> {
  const smallTargets = await page.evaluate(
    ({ minSize, scope }) => {
      const root = document.querySelector(scope);
      if (!root) return [{ tag: 'missing-root', text: scope, width: 0, height: 0 }];
      const candidates = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]',
        ),
      );
      const violations: Array<{ tag: string; text: string; width: number; height: number }> = [];
      for (const el of candidates) {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.width < minSize - 0.5 || rect.height < minSize - 0.5) {
          violations.push({
            tag: el.tagName.toLowerCase(),
            text: (
              el.innerText ||
              el.getAttribute('aria-label') ||
              el.getAttribute('data-testid') ||
              ''
            )
              .trim()
              .slice(0, 60),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }
      }
      return violations;
    },
    { minSize: minPx, scope: selectorScope },
  );

  expect(
    smallTargets,
    `${routeLabel} (${selectorScope}): tap targets < ${minPx}x${minPx}px found:\n${JSON.stringify(smallTargets, null, 2)}`,
  ).toEqual([]);
}

async function assertOfflineQrSvg(
  page: Page,
  testId: string,
  minPathLen = 400,
): Promise<void> {
  const qr = page.getByTestId(testId);
  await qr.waitFor({ state: 'visible' });
  const stats = await qr.evaluate((el) => {
    const svg = el.tagName.toLowerCase() === 'svg' ? el : el.querySelector('svg');
    const path = svg?.querySelector('path');
    const rect = svg?.querySelector('rect');
    const d = path?.getAttribute('d') ?? '';
    return {
      isSvg: Boolean(svg),
      hasRect: Boolean(rect),
      pathLen: d.length,
      viewBox: svg?.getAttribute('viewBox') ?? '',
      shapeRendering: svg?.getAttribute('shape-rendering') ?? '',
    };
  });

  expect(stats.isSvg, `${testId} must render an inline <svg>`).toBe(true);
  expect(stats.hasRect, `${testId} must include a quiet-zone background <rect>`).toBe(true);
  expect(
    stats.pathLen,
    `${testId} SVG path length (${stats.pathLen}) must be >= ${minPathLen}`,
  ).toBeGreaterThanOrEqual(minPathLen);
  expect(stats.viewBox).toMatch(/^0 0 \d+ \d+$/);
  expect(stats.shapeRendering).toBe('crispEdges');
}

describe('V1.28 Zero-Config Mobile Access, Permanent HTTPS & iOS Ready (Z73)', () => {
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
    mkdirSync(COORDINATOR_SCREENSHOT_DIR, { recursive: true });
    mkdirSync(WORKER_SCREENSHOT_DIR, { recursive: true });
    mkdirSync(DOCS_SCREENSHOT_DIR, { recursive: true });

    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v128-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v128-e2e-'));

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
    'Part 1 (Home Install Modal, Offline QR, Copy, Escape, Axe & Overflow across 1440/720/390/344)',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      const page = await ctx.newPage();

      const externalRequests: string[] = [];
      page.on('request', (req) => {
        const url = req.url();
        if (url.startsWith('http://') || url.startsWith('https://')) {
          if (!url.startsWith(webUrl) && !url.startsWith(apiUrl)) {
            externalRequests.push(url);
          }
        }
      });

      try {
        await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        await assertFullAxeLightAndDark(page, '/ (Home)');
        await assertZeroHorizontalOverflowAllViewports(page, '/ (Home)');

        const openGuideBtn = page.getByTestId('open-install-guide-btn');
        await openGuideBtn.scrollIntoViewIfNeeded();
        await openGuideBtn.waitFor({ state: 'visible' });
        await assertScopedTapTargetsMinSize(page, '/ (Install Guide Trigger)', '[data-testid="open-install-guide-btn"]', 44);

        await openGuideBtn.click();
        const modal = page.getByTestId('mobile-install-guide-modal');
        await modal.waitFor({ state: 'visible' });

        await assertOfflineQrSvg(page, 'install-guide-qr', 400);
        expect(externalRequests, 'Zero external HTTP/HTTPS requests permitted').toEqual([]);

        // Verify Copy button works cleanly
        const copyBtn = page.getByTestId('install-guide-copy-btn');
        await copyBtn.click();
        await page.getByTestId('install-guide-copy-btn').getByText('Copied Link').waitFor({ state: 'visible' });

        // Verify Light + Dark Axe & 44px tap targets inside modal
        await assertFullAxeLightAndDark(page, '/ (Install Guide Modal)');
        await assertScopedTapTargetsMinSize(
          page,
          '/ (Install Guide Modal)',
          '[data-testid="mobile-install-guide-modal"]',
          44,
        );
        await assertZeroHorizontalOverflowAllViewports(page, '/ (Install Guide Modal)');

        // Screenshot 1: Light 1440px / with Install Guide modal + offline QR
        await setTheme(page, 'daylight');
        await saveZ73Screenshot(page, 'Z73-home-install-modal-1440.png');

        // Verify Escape closes modal cleanly
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
      } finally {
        await ctx.close();
      }
    },
    120_000,
  );

  it(
    'Part 2 (Emulated iOS Safari UA on /: IosInstallHint, safe-area topbar, 390px/344px overflow, 44px tap targets, persistent dismiss & Z73 iOS screenshots)',
    async () => {
      const iosCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        userAgent: IPHONE_SAFARI_UA,
        isMobile: true,
        hasTouch: true,
      });
      const page = await iosCtx.newPage();

      try {
        await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        const hint = page.getByTestId('ios-install-hint');
        await hint.waitFor({ state: 'visible' });

        // Assert zero overlap between header and ios-install-hint & zero overflow on 390px and 344px
        const layoutCheck = await page.evaluate(() => {
          const header = document.querySelector('header');
          const banner = document.querySelector('[data-testid="ios-install-hint"]');
          const hRect = header?.getBoundingClientRect();
          const bRect = banner?.getBoundingClientRect();
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            headerBottom: hRect ? hRect.bottom : 0,
            bannerTop: bRect ? bRect.top : 0,
            bannerRight: bRect ? bRect.right : 0,
            bannerBottom: bRect ? bRect.bottom : 0,
          };
        });
        expect(layoutCheck.scrollWidth).toBeLessThanOrEqual(layoutCheck.innerWidth);
        expect(layoutCheck.bannerTop).toBeGreaterThanOrEqual(layoutCheck.headerBottom - 0.5);
        expect(layoutCheck.bannerRight).toBeLessThanOrEqual(390);

        await assertScopedTapTargetsMinSize(page, 'iOS Safari / (IosInstallHint)', '[data-testid="ios-install-hint"]', 44);
        await assertFullAxeLightAndDark(page, 'iOS Safari / (390px)');
        await assertZeroHorizontalOverflowAllViewports(page, 'iOS Safari /', {
          width: 390,
          height: 844,
        });

        // Screenshot 2: Light 390px iPhone Safari with iOS install hint & safe-area top bar
        await setTheme(page, 'daylight');
        await saveZ73Screenshot(page, 'Z73-ios-safari-install-hint-390.png');

        // Screenshot 6: 1:1 pixel-cropped close-up of 390px iOS header + safe-area + iOS install banner alignment & contrast
        const clipHeight = Math.min(844, Math.ceil(layoutCheck.bannerBottom + 16));
        await saveZ73Screenshot(page, 'Z73-ios-topbar-closeup-390.png', {
          clip: { x: 0, y: 0, width: 390, height: clipHeight },
        });

        // Verify dismiss sets localStorage and persists across reload
        await page.getByTestId('ios-install-hint-dismiss').click();
        await hint.waitFor({ state: 'hidden' });

        const storedDismiss = await page.evaluate(() =>
          window.localStorage.getItem('om.iosInstallHint.dismissed'),
        );
        expect(storedDismiss).toBe('1');

        await page.reload({ waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        expect(await hint.count()).toBe(0);
      } finally {
        await iosCtx.close();
      }
    },
    120_000,
  );

  it(
    'Part 3 (Counter Settings MobileAccessSettingsCard, 3 Offline QRs, Copy Links, Settings Tabs Integrity, Axe Light/Dark, Proxy Cookie Check & Z73 Settings Screenshots)',
    async () => {
      // 3A. Verify reverse-proxy HTTPS vs plain-HTTP session cookie behavior
      const httpsLoginRes = await fetch(`${apiUrl}/v1/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-proto': 'https',
        },
        body: JSON.stringify({ email: 'marcus@shopa.local', password: DEMO_PASS }),
      });
      expect(httpsLoginRes.status).toBe(200);
      const httpsSetCookie = httpsLoginRes.headers.get('set-cookie') ?? '';
      expect(httpsSetCookie).toContain('om_session=');
      expect(httpsSetCookie.toLowerCase()).toContain('; secure');

      const httpLoginRes = await fetch(`${webUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'marcus@shopa.local', password: DEMO_PASS }),
      });
      expect(httpLoginRes.status).toBe(200);
      const httpSetCookie = httpLoginRes.headers.get('set-cookie') ?? '';
      expect(httpSetCookie).toContain('om_session=');
      expect(httpSetCookie.toLowerCase()).not.toContain('; secure');

      // 3B. Counter Settings UI as authenticated Owner
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      await ownerCtx.grantPermissions(['clipboard-read', 'clipboard-write']);
      const ownerPage = await ownerCtx.newPage();

      const externalRequests: string[] = [];
      ownerPage.on('request', (req) => {
        const url = req.url();
        if (url.startsWith('http://') || url.startsWith('https://')) {
          if (!url.startsWith(webUrl) && !url.startsWith(apiUrl)) {
            externalRequests.push(url);
          }
        }
      });

      try {
        await ownerPage.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('demo-owner-login').click();
        await ownerPage.waitForURL('**/counter*');
        await ownerPage.waitForLoadState('networkidle');

        // Verify CounterShell Simple mode primaryLinks <= 10 at 1280x800
        await ownerPage.setViewportSize({ width: 1280, height: 800 });
        await ownerPage.waitForTimeout(150);
        const sidebarNav = ownerPage.locator('[data-testid="counter-sidebar"] nav');
        await sidebarNav.waitFor({ state: 'visible' });
        const sidebarDims = await sidebarNav.evaluate((el) => ({
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          topLinkCount: el.querySelectorAll(':scope > div:first-child a').length,
        }));
        expect(sidebarDims.topLinkCount).toBeLessThanOrEqual(10);
        expect(sidebarDims.scrollHeight).toBeLessThanOrEqual(sidebarDims.clientHeight + 2);

        // Navigate to Counter Settings (default profile tab) at 1440x900
        await ownerPage.setViewportSize({ width: 1440, height: 900 });
        await ownerPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });

        const mobileAccessCard = ownerPage.getByTestId('z73-mobile-access-card');
        await mobileAccessCard.waitFor({ state: 'visible' });

        // Verify card is mounted below the Shop Profile form (not inside <form>)
        const isOutsideForm = await mobileAccessCard.evaluate((el) => !el.closest('form'));
        expect(isOutsideForm, 'z73-mobile-access-card must be rendered outside <form>').toBe(true);

        // Verify all 3 offline <QrCodeSvg> cards render cleanly with zero external network requests
        await assertOfflineQrSvg(ownerPage, 'mobile-access-qr-staff', 400);
        await assertOfflineQrSvg(ownerPage, 'mobile-access-qr-bay', 400);
        await assertOfflineQrSvg(ownerPage, 'mobile-access-qr-booking', 400);
        expect(externalRequests, 'Zero external HTTP/HTTPS requests permitted').toEqual([]);

        // Verify Copy Link buttons work
        for (const key of ['staff', 'bay', 'booking'] as const) {
          const copyBtn = ownerPage.getByTestId(`mobile-access-copy-${key}`);
          await copyBtn.click();
          await copyBtn.getByText('Copied').waitFor({ state: 'visible' });
        }
        await ownerPage.getByTestId('settings-success-badge').waitFor({ state: 'visible' });

        // Verify >= 44px tap targets on MobileAccessSettingsCard controls
        await assertScopedTapTargetsMinSize(
          ownerPage,
          '/counter/settings (z73-mobile-access-card)',
          '[data-testid="z73-mobile-access-card"]',
          44,
        );

        // Screenshot 3 & 4: Light 1440px and Dark (underlift) 1440px Counter Settings -> Mobile Access card
        await mobileAccessCard.scrollIntoViewIfNeeded();
        await setTheme(ownerPage, 'daylight');
        await saveZ73Screenshot(ownerPage, 'Z73-settings-mobile-access-1440.png');

        // Screenshot 5: 1:1 pixel-cropped close-up of Mobile Access QR card & copy controls
        await saveZ73LocatorScreenshot(
          ownerPage.getByTestId('mobile-access-settings-card'),
          'Z73-mobile-qr-closeup.png',
        );

        await setTheme(ownerPage, 'underlift');
        await mobileAccessCard.scrollIntoViewIfNeeded();
        await saveZ73Screenshot(ownerPage, 'Z73-settings-mobile-access-dark-1440.png');
        await setTheme(ownerPage, 'daylight');

        // Full Axe Light/Dark + 0px horizontal overflow across 1440/720/390/344
        await assertFullAxeLightAndDark(ownerPage, '/counter/settings (profile + MobileAccess)');
        await assertZeroHorizontalOverflowAllViewports(
          ownerPage,
          '/counter/settings (profile + MobileAccess)',
        );

        // Verify "Open Full Bay QR & LAN Hosts ->" switches to settings-tab-bay_qr (z26-bay-qr intact)
        await ownerPage.getByTestId('mobile-access-open-bay-qr-btn').click();
        await ownerPage.getByTestId('z26-bay-qr').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('qr-code-bay').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('qr-code-booking').waitFor({ state: 'visible' });

        // Verify settings-tab-integrations (MechanicProfilesSettingsSection & Add Shop Location) remains intact
        await ownerPage.getByTestId('settings-tab-integrations').click();
        await ownerPage.getByTestId('settings-mechanic-profiles').waitFor({ state: 'visible' });
        await ownerPage.getByText('Add Shop Location').first().waitFor({ state: 'visible' });

        // Verify Counter mobile drawer & safe-area classes at 390x844
        await ownerPage.setViewportSize({ width: 390, height: 844 });
        await ownerPage.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });
        const topbarHasSafePt = await ownerPage
          .getByTestId('counter-topbar')
          .evaluate((el) => el.classList.contains('safe-pt'));
        expect(topbarHasSafePt).toBe(true);
        await ownerPage.getByRole('button', { name: 'Open navigation menu' }).click();
        const mobileAside = ownerPage.getByRole('complementary', { name: 'Mobile Counter Sidebar' });
        await mobileAside.waitFor({ state: 'visible' });
        const asideClasses = await mobileAside.evaluate((el) => ({
          safePt: el.classList.contains('safe-pt'),
          safePb: el.classList.contains('safe-pb'),
        }));
        expect(asideClasses.safePt).toBe(true);
        expect(asideClasses.safePb).toBe(true);
      } finally {
        await ownerCtx.close();
      }
    },
    180_000,
  );
});
