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
const BRAIN_SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots';
const DOCS_SCREENSHOT_DIR = resolve(REPO_ROOT, 'docs/screenshots');
const COMPLETED_REVIEW_TOKEN = 'shopA_completed_ro_review_token_seed_value';

const DRIVER_ISOLATION_FORBIDDEN = [
  'Open Counter',
  'Open Bay PWA',
  'Service Counter',
  'RO-verified',
  'bay slot',
  'pricing matrices',
  'wholesale cost leaks',
  'PWA',
];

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

async function saveZ75Screenshot(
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

async function saveZ75LocatorScreenshot(locator: Locator, filename: string): Promise<string> {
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
    { width: 344, height: 882 },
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

async function loginOwner(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  await page.getByTestId('demo-owner-login').click();
  await page.waitForURL('**/counter*');
  await page.waitForLoadState('networkidle');
}

describe('V1.30 Shop-Discretion Dispatch & Private Team Profiles (Z75)', () => {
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

    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v130-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v130-e2e-'));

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
    await Promise.allSettled([appPool?.end(), portalPool?.end(), adminPool?.end()]);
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
    'enforces shop-first Driver Mode, anonymous storefront credentials, fail-closed 422 TECH_ASSIGNMENT_SHOP_ONLY, clean booking, and zero tech leak across Light/Dark & 1440/720/390/344px',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await ctx.newPage();

      try {
        // 1. /?mode=driver copy, isolation, and screenshot
        await page.goto(`${webUrl}/?mode=driver`, { waitUntil: 'networkidle' });
        const dirBtn = page.getByTestId('driver-mode-directory-btn');
        await dirBtn.waitFor({ state: 'visible' });
        expect(await dirBtn.innerText()).toContain('Find Local Shops');

        const driverMainText = await page.locator('main').innerText();
        expect(driverMainText).toContain('Compare Verified Shops');
        expect(driverMainText).not.toContain('Find Mechanics');
        expect(driverMainText).not.toContain('Pick Verified Mechanics');
        for (const forbidden of DRIVER_ISOLATION_FORBIDDEN) {
          expect(driverMainText).not.toContain(forbidden);
        }
        expect(await page.getByTestId('demo-owner-login').count()).toBe(0);
        expect(await page.getByTestId('driver-app-card').count()).toBe(0);
        await assertZeroJargonInMain(page, '/?mode=driver');

        await setTheme(page, 'daylight');
        await saveZ75Screenshot(page, 'Z75-driver-mode-1440.png');

        // 2. /drivers directory: bays + anonymous ASE cert count, zero technician count/names
        await page.goto(`${webUrl}/drivers`, { waitUntil: 'networkidle' });
        const shopCard = page.getByTestId('driver-shop-card-genuine-motors');
        await shopCard.waitFor({ state: 'visible' });
        const cardText = await shopCard.innerText();
        expect(cardText).toMatch(/\d+\s+Bays?/);
        expect(cardText).toMatch(/\d+\s+ASE Certs?/);
        expect(cardText).not.toMatch(/\d+\s+Technicians?/);
        expect(cardText).not.toContain('Casey');
        expect(cardText).not.toContain('Marcus');
        const dirPageText = await page.locator('main').innerText();
        for (const forbidden of DRIVER_ISOLATION_FORBIDDEN) {
          expect(dirPageText).not.toContain(forbidden);
        }
        await assertZeroJargonInMain(page, '/drivers');
        await assertFullAxeLightAndDark(page, '/drivers');
        await assertZeroHorizontalOverflowAllViewports(page, '/drivers');

        await page.setViewportSize({ width: 1440, height: 900 });
        await setTheme(page, 'daylight');
        await saveZ75Screenshot(page, 'Z75-drivers-directory-1440.png');

        // 3. Public API contracts & zero tech leak
        const [shopDetailRes, bookGetRes] = await Promise.all([
          fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`),
          fetch(`${webUrl}/api/v1/public/book/genuine-motors`),
        ]);
        expect(shopDetailRes.status).toBe(200);
        expect(bookGetRes.status).toBe(200);

        const shopDetailJson = (await shopDetailRes.json()) as {
          shop: {
            mechanic_count: number;
            tech_assignment_policy: string;
            shop_certifications: string[];
            shop_specialties: string[];
          };
          mechanics: unknown[];
          slots: Array<{ start_iso: string; end_iso: string; available: boolean; available_tech_user_ids: string[] }>;
          reviews: Array<{ tech_user_id: string | null; tech_display_name: string | null; comment?: string | null }>;
        };
        expect(shopDetailJson.mechanics).toEqual([]);
        expect(shopDetailJson.shop.mechanic_count).toBe(0);
        expect(shopDetailJson.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
        expect(shopDetailJson.shop.shop_certifications.length).toBeGreaterThanOrEqual(1);
        expect(shopDetailJson.shop.shop_specialties.length).toBeGreaterThanOrEqual(1);
        expect(shopDetailJson.slots.length).toBeGreaterThan(0);
        expect(shopDetailJson.slots.every((s) => s.available_tech_user_ids.length === 0)).toBe(true);
        expect(
          shopDetailJson.reviews.every(
            (r) => r.tech_user_id === null && r.tech_display_name === null,
          ),
        ).toBe(true);

        const bookGetJson = (await bookGetRes.json()) as {
          slots: Array<{ available_tech_user_ids: string[] }>;
        };
        expect(bookGetJson.slots.length).toBeGreaterThan(0);
        expect(bookGetJson.slots.every((s) => s.available_tech_user_ids.length === 0)).toBe(true);

        // 4. Fail-closed 422 TECH_ASSIGNMENT_SHOP_ONLY when preferred_tech_user_id is sent
        const openSlot = shopDetailJson.slots.find((s) => s.available);
        expect(openSlot).toBeDefined();
        const rejectedRes = await fetch(`${webUrl}/api/v1/public/book/genuine-motors/requests`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            first_name: 'Probe',
            last_name: 'Driver',
            phone_e164: '+14155550111',
            vehicle_year: 2021,
            vehicle_make: 'Subaru',
            vehicle_model: 'Outback',
            scheduled_start: openSlot!.start_iso,
            scheduled_end: openSlot!.end_iso,
            preferred_tech_user_id: seed.techAId,
            concern_summary: 'Brake squeal inspection',
            is_waiter: false,
            marketing_sms_opt_in: false,
            marketing_email_opt_in: false,
          }),
        });
        expect(rejectedRes.status).toBe(422);
        const rejectedBody = (await rejectedRes.json()) as { code?: string };
        expect(rejectedBody.code).toBe('TECH_ASSIGNMENT_SHOP_ONLY');

        // 5. Storefront /drivers/genuine-motors DOM, anonymous credentials & screenshots
        await page.goto(`${webUrl}/drivers/genuine-motors`, { waitUntil: 'networkidle' });
        const credentialsCard = page.getByTestId('driver-shop-credentials');
        await credentialsCard.waitFor({ state: 'visible' });
        expect(await page.getByTestId('driver-mechanics-list').count()).toBe(0);
        expect(await page.locator('[data-testid^="mechanic-card-"]').count()).toBe(0);

        const credentialsText = await credentialsCard.innerText();
        expect(credentialsText).toContain('Shop Certifications & Specialties');
        expect(credentialsText).toContain('Shop-Discretion Dispatch');
        expect(credentialsText).toMatch(/ASE\s+/);
        expect(credentialsText).not.toContain('Casey');
        expect(credentialsText).not.toContain('Marcus');

        const reviewsList = page.getByTestId('driver-reviews-list');
        await reviewsList.waitFor({ state: 'visible' });
        expect(await reviewsList.innerText()).not.toContain('Tech:');

        // Capture storefront Daylight, Underlift Dark, 1:1 Credentials Close-up, 390px & 344px Dark
        await page.setViewportSize({ width: 1440, height: 900 });
        await setTheme(page, 'daylight');
        await saveZ75Screenshot(page, 'Z75-storefront-credentials-1440.png');
        await saveZ75LocatorScreenshot(credentialsCard, 'Z75-credentials-closeup.png');

        await setTheme(page, 'underlift');
        await saveZ75Screenshot(page, 'Z75-storefront-dark-1440.png');

        await page.setViewportSize({ width: 390, height: 844 });
        await setTheme(page, 'daylight');
        await saveZ75Screenshot(page, 'Z75-storefront-mobile-390.png');

        await page.setViewportSize({ width: 344, height: 882 });
        await setTheme(page, 'underlift');
        await saveZ75Screenshot(page, 'Z75-storefront-mobile-344.png');

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await assertZeroJargonInMain(page, '/drivers/genuine-motors');
        await assertFullAxeLightAndDark(page, '/drivers/genuine-motors');
        await assertZeroHorizontalOverflowAllViewports(page, '/drivers/genuine-motors');

        // 6. Clean browser booking without tech selection -> 201 (preferred_tech_user_id: null, tech_user_id: null)
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByTestId('driver-slot-0').click();
        await page.getByTestId('driver-booking-first-name').fill('Avery');
        await page.getByTestId('driver-booking-last-name').fill('Brooks');
        await page.getByTestId('driver-booking-phone').fill('+14155550166');
        await page.getByTestId('driver-booking-email').fill('avery.brooks@driver.example');
        await page.getByTestId('driver-booking-year').fill('2022');
        await page.getByTestId('driver-booking-make').fill('Toyota');
        await page.getByTestId('driver-booking-model').fill('RAV4');
        await page
          .getByTestId('driver-booking-concern')
          .fill('60k maintenance & brake pad check');

        const bookPostPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/book/genuine-motors/requests') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('driver-booking-submit-btn').click();
        const bookPostRes = await bookPostPromise;
        expect(bookPostRes.status()).toBe(201);
        const bookPostJson = (await bookPostRes.json()) as {
          appointment: { id: string; preferred_tech_user_id: string | null; tech_user_id: string | null };
        };
        expect(bookPostJson.appointment.preferred_tech_user_id).toBeNull();
        expect(bookPostJson.appointment.tech_user_id).toBeNull();
        await page.getByTestId('driver-booking-confirmation').waitFor({ state: 'visible' });

        // 7. Customer approval portal review card (/approve/:token) omits "Serviced by"
        await page.goto(`${webUrl}/approve/${COMPLETED_REVIEW_TOKEN}`, {
          waitUntil: 'networkidle',
        });
        const portalReviewCard = page.getByTestId('portal-verified-review-card');
        await portalReviewCard.waitFor({ state: 'visible' });
        expect(await portalReviewCard.innerText()).not.toContain('Serviced by');
      } finally {
        await ctx.close();
      }
    },
    180_000,
  );

  it(
    'verifies Counter Reviews & Team Skills order, anonymous skill/cert rollup, and Shop-Discretion Schedule confirmation across Light/Dark & 1440/720/390/344px',
    async () => {
      // Seed an extra unconfirmed online booking request cleanly so /counter/schedule always has one to display
      const slotsRes = await fetch(`${webUrl}/api/v1/public/book/genuine-motors`);
      const slotsJson = (await slotsRes.json()) as {
        slots: Array<{ start_iso: string; end_iso: string; available: boolean }>;
      };
      const slot = slotsJson.slots.find((s) => s.available);
      expect(slot).toBeDefined();

      const preBookRes = await fetch(`${webUrl}/api/v1/public/book/genuine-motors/requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          first_name: 'Morgan',
          last_name: 'Ellis',
          phone_e164: '+14155550155',
          vehicle_year: 2023,
          vehicle_make: 'Hyundai',
          vehicle_model: 'Ioniq 5',
          scheduled_start: slot!.start_iso,
          scheduled_end: slot!.end_iso,
          concern_summary: 'EV coolant service & alignment check',
          is_waiter: false,
          marketing_sms_opt_in: false,
          marketing_email_opt_in: false,
        }),
      });
      expect(preBookRes.status).toBe(201);
      const { appointment: pendingAppt } = (await preBookRes.json()) as {
        appointment: { id: string; preferred_tech_user_id: string | null; tech_user_id: string | null };
      };
      expect(pendingAppt.preferred_tech_user_id).toBeNull();
      expect(pendingAppt.tech_user_id).toBeNull();

      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const ownerPage = await ownerCtx.newPage();

      try {
        await loginOwner(ownerPage, webUrl);

        // 1. Counter Settings -> Reviews & Team Skills
        await ownerPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
        const integrationsTab = ownerPage.getByTestId('settings-tab-integrations');
        await integrationsTab.waitFor({ state: 'visible' });
        expect(await integrationsTab.innerText()).toContain('Reviews & Team Skills');
        await integrationsTab.click();

        const reviewsCard = ownerPage.getByTestId('settings-customer-reviews');
        const profilesCard = ownerPage.getByTestId('settings-mechanic-profiles');
        await reviewsCard.waitFor({ state: 'visible' });
        await profilesCard.waitFor({ state: 'visible' });

        const reviewsBox = await reviewsCard.boundingBox();
        const profilesBox = await profilesCard.boundingBox();
        expect(reviewsBox).not.toBeNull();
        expect(profilesBox).not.toBeNull();
        expect(reviewsBox!.y).toBeLessThan(profilesBox!.y);

        const settingsText = await ownerPage.locator('main').innerText();
        expect(settingsText).not.toContain('Published on /drivers');
        expect(settingsText).not.toContain('Accepting Slot Requests');
        expect(await ownerPage.locator('[data-testid^="mechanic-is-public-"]').count()).toBe(0);

        // Toggle L3 + add 'EV Diagnostics' specialty on techA, save, and verify anonymous rollup
        const techACard = ownerPage.getByTestId(`settings-mechanic-card-${seed.techAId}`);
        await techACard.waitFor({ state: 'visible' });
        const l3Btn = techACard.getByRole('button', { name: 'L3', exact: true });
        if ((await l3Btn.getAttribute('aria-pressed')) !== 'true') {
          await l3Btn.click();
        }
        const specialtiesInput = techACard.getByLabel('Specialties (comma-separated)');
        const currentSpecialties = await specialtiesInput.inputValue();
        const nextSpecialties = currentSpecialties
          ? `${currentSpecialties}, EV Diagnostics`
          : 'EV Diagnostics';
        await specialtiesInput.fill(nextSpecialties);

        const saveMechPromise = ownerPage.waitForResponse(
          (res) =>
            res.url().includes(`/api/v1/shop/mechanics/${seed.techAId}`) &&
            res.request().method() === 'PATCH',
        );
        await ownerPage.getByTestId(`save-mechanic-profile-${seed.techAId}`).click();
        const saveMechRes = await saveMechPromise;
        expect(saveMechRes.status()).toBe(200);
        const savedMechJson = (await saveMechRes.json()) as {
          mechanic: {
            is_public: boolean;
            accepting_requests: boolean;
            profile: { is_public: boolean; accepting_requests: boolean };
          };
        };
        expect(savedMechJson.mechanic.is_public).toBe(false);
        expect(savedMechJson.mechanic.accepting_requests).toBe(false);
        expect(savedMechJson.mechanic.profile.is_public).toBe(false);
        expect(savedMechJson.mechanic.profile.accepting_requests).toBe(false);

        const afterRollupRes = await fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`);
        expect(afterRollupRes.status).toBe(200);
        const afterRollupJson = (await afterRollupRes.json()) as {
          shop: { shop_certifications: string[]; shop_specialties: string[] };
          mechanics: unknown[];
        };
        expect(afterRollupJson.mechanics).toEqual([]);
        expect(afterRollupJson.shop.shop_certifications).toContain('L3');
        expect(afterRollupJson.shop.shop_specialties).toContain('EV Diagnostics');

        await ownerPage.setViewportSize({ width: 1440, height: 900 });
        await setTheme(ownerPage, 'daylight');
        await ownerPage.evaluate(() => window.scrollTo(0, 0));
        await saveZ75Screenshot(ownerPage, 'Z75-settings-reviews-skills-1440.png', {
          fullPage: true,
        });
        await assertZeroJargonInMain(ownerPage, '/counter/settings#integrations');
        await assertFullAxeLightAndDark(ownerPage, '/counter/settings#integrations');
        await assertZeroHorizontalOverflowAllViewports(
          ownerPage,
          '/counter/settings#integrations',
        );

        // 2. Counter Schedule -> Shop-Discretion Dispatch & internal tech assignment
        await ownerPage.goto(`${webUrl}/counter/schedule`, { waitUntil: 'networkidle' });
        const requestsPanel = ownerPage.getByTestId('online-booking-requests-panel');
        await requestsPanel.waitFor({ state: 'visible' });
        const requestCard = ownerPage.getByTestId(`online-request-card-${pendingAppt.id}`);
        await requestCard.waitFor({ state: 'visible' });

        const scheduleText = await ownerPage.locator('main').innerText();
        expect(scheduleText).toContain('Public booking requests arrive without technician selection');
        expect(scheduleText).not.toContain('Tech Req:');

        await ownerPage.setViewportSize({ width: 1440, height: 900 });
        await setTheme(ownerPage, 'daylight');
        await saveZ75Screenshot(ownerPage, 'Z75-schedule-discretion-1440.png');

        await assertZeroJargonInMain(ownerPage, '/counter/schedule');
        await assertFullAxeLightAndDark(ownerPage, '/counter/schedule');
        await assertZeroHorizontalOverflowAllViewports(ownerPage, '/counter/schedule');

        // Confirm pending request in UI -> moves into Appointments list, then assign tech internally via shop discretion
        await ownerPage.getByTestId(`confirm-booking-${pendingAppt.id}`).click();
        await ownerPage.getByTestId(`appointment-card-${pendingAppt.id}`).waitFor({ state: 'visible' });

        const internalAssignOk = await ownerPage.evaluate(
          async ({ apptId, techId }) => {
            const res = await fetch(`/api/v1/appointments/${apptId}/confirm`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ bay_label: 'Bay 2', tech_user_id: techId }),
            });
            return res.status;
          },
          { apptId: pendingAppt.id, techId: seed.techAId },
        );
        expect(internalAssignOk).toBe(200);

        await ownerPage.reload({ waitUntil: 'networkidle' });
        const assignedBadge = ownerPage.getByTestId(`appt-assigned-tech-${pendingAppt.id}`);
        await assignedBadge.waitFor({ state: 'visible' });
        expect(await assignedBadge.innerText()).toContain('Assigned:');
      } finally {
        await ownerCtx.close();
      }
    },
    180_000,
  );
});
