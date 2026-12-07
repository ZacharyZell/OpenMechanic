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
const COMPLETED_REVIEW_TOKEN = 'shopA_completed_ro_review_token_seed_value';
const FORBIDDEN_PUBLIC_STRINGS = [
  'unit_cost_cents',
  'core_cost_cents',
  'vendor_id',
  'gp_bps',
  'markup_multiplier',
  'password_hash',
  'pin_hash',
  'phone_e164',
];

async function saveLocatorCloseup(
  locator: Parameters<typeof saveCloseupToDir>[0],
  filename: string,
) {
  return saveCloseupToDir(locator, SCREENSHOT_DIR, filename);
}

async function loginOwner(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  await page.getByTestId('demo-owner-login').click();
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

describe('V1.9 Customer Companion App (/drivers), Virtual Pre-Diagnosis, Mechanic Profiles & Anti-Sybil Reviews (Z43–Z46)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v19-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v19-'));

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
      fetchFn: (async (urlInput: string | URL | Request) => {
        const url = String(urlInput);
        if (url.includes('DecodeVinValues')) {
          return new Response(
            JSON.stringify({
              Results: [
                {
                  ModelYear: '2019',
                  Make: 'HONDA',
                  Model: 'ACCORD',
                  Trim: 'EX-L',
                  DisplacementL: '1.5',
                  FuelTypePrimary: 'Gasoline',
                  DriveType: 'FWD',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.includes('modelYear=2014')) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  NHTSACampaignNumber: '24V019000',
                  Component: 'AIR BAGS',
                  Summary: 'Do not drive urgent airbag recall.',
                  Consequence: 'Risk of serious injury.',
                  ParkIt: true,
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ Results: [], results: [] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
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

  it('serves /drivers shop directory (Z43), consumer PWA manifest, and zero PII/wholesale leakage across 1440px, 720px, and 344px', async () => {
    const manifestRes = await fetch(`${webUrl}/drivers/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    const manifestJson = (await manifestRes.json()) as { start_url?: string; scope?: string };
    expect(manifestJson.start_url).toBe('/drivers');
    expect(manifestJson.scope).toBe('/drivers');

    const shopsApiRes = await fetch(`${webUrl}/api/v1/public/drivers/shops`);
    expect(shopsApiRes.status).toBe(200);
    const shopsApiText = await shopsApiRes.text();
    for (const forbidden of FORBIDDEN_PUBLIC_STRINGS) {
      expect(shopsApiText).not.toContain(forbidden);
    }
    expect(shopsApiText).not.toContain('@shopa.local');

    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();
    try {
      await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
      await page.getByTestId('driver-app-cta').waitFor({ state: 'visible' });
      await page.getByTestId('driver-app-cta').click();
      await page.waitForURL('**/drivers');

      const dir = page.getByTestId('z43-driver-directory');
      await dir.waitFor({ state: 'visible' });
      await page.getByTestId('driver-shop-card-genuine-motors').waitFor({ state: 'visible' });

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(dir, 'Z43-DRIVER-DIRECTORY.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-drivers-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-drivers-underlift.png') });
      await setTheme(page, 'daylight');

      await sweepViewportsAndThemes(page, '/drivers (Z43)');

      // At 344px narrow mobile screen, verify consumer bottom nav renders with zero overflow
      await page.setViewportSize({ width: 344, height: 882 });
      await page.getByTestId('driver-mobile-bottom-nav').waitFor({ state: 'visible' });
    } finally {
      await ctx.close();
    }
  });

  it('runs Virtual Pre-Diagnosis, VIN decode, Good/Better/Best ballpark estimator, CA BAR disclaimer, NHTSA ParkIt escalation (Z44), and carries estimate into Shop Storefront & Mechanic Booking (Z45)', async () => {
    // Verify NHTSA ParkIt Do-Not-Drive recall escalation even on a ROUTINE symptom
    const parkItRes = await fetch(`${webUrl}/api/v1/public/drivers/diagnose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        symptom_id: 'maint-oil-service',
        year: 2014,
        make: 'Honda',
        model: 'Civic',
      }),
    });
    expect(parkItRes.status).toBe(200);
    const parkItBody = (await parkItRes.json()) as {
      safety_level: string;
      nhtsa_do_not_drive_recall?: boolean;
    };
    expect(parkItBody.safety_level).toBe('DO_NOT_DRIVE');

    // Verify public shop detail endpoint leaks zero internal cost or tech PII
    const shopDetailRes = await fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`);
    expect(shopDetailRes.status).toBe(200);
    const shopDetailText = await shopDetailRes.text();
    for (const forbidden of FORBIDDEN_PUBLIC_STRINGS) {
      expect(shopDetailText).not.toContain(forbidden);
    }
    expect(shopDetailText).not.toContain('casey@shopa.local');
    expect(shopDetailText).not.toContain('marcus@shopa.local');
    expect(shopDetailText).not.toContain('Casey C.');
    expect(shopDetailText).not.toContain('Marcus R.');
    expect(shopDetailText).not.toContain(seed.techAId);

    const shopDetailJson = JSON.parse(shopDetailText) as {
      shop: {
        mechanic_count: number;
        tech_assignment_policy: string;
        shop_certifications: string[];
        shop_specialties: string[];
      };
      mechanics: unknown[];
      slots: Array<{ available_tech_user_ids: string[] }>;
      reviews: Array<{
        tech_user_id: string | null;
        tech_display_name: string | null;
        comment?: string | null;
      }>;
    };
    expect(shopDetailJson.mechanics).toEqual([]);
    expect(shopDetailJson.shop.mechanic_count).toBe(0);
    expect(shopDetailJson.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
    expect(shopDetailJson.shop.shop_certifications.length).toBeGreaterThanOrEqual(1);
    expect(shopDetailJson.shop.shop_specialties.length).toBeGreaterThanOrEqual(1);
    expect(shopDetailJson.slots.length).toBeGreaterThan(0);
    for (const slot of shopDetailJson.slots) {
      expect(slot.available_tech_user_ids).toEqual([]);
    }
    expect(shopDetailJson.reviews.length).toBeGreaterThan(0);
    for (const rev of shopDetailJson.reviews) {
      expect(rev.tech_user_id).toBeNull();
      expect(rev.tech_display_name).toBeNull();
    }
    // Verify non-comment metadata contains zero technician names, emails, or UUIDs
    const nonCommentDetailText = JSON.stringify({
      ...shopDetailJson,
      reviews: shopDetailJson.reviews.map((r) => ({ ...r, comment: null })),
    });
    expect(nonCommentDetailText).not.toContain('Casey');
    expect(nonCommentDetailText).not.toContain('Marcus');
    expect(nonCommentDetailText).not.toContain(seed.techAId);

    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${webUrl}/drivers/diagnose`, { waitUntil: 'networkidle' });
      const widget = page.getByTestId('z44-virtual-diagnosis');
      await widget.waitFor({ state: 'visible' });

      // Live NHTSA VIN decode
      await page.getByTestId('diagnose-vin-input').fill('1HGCM82633A004352');
      await page.getByTestId('diagnose-decode-vin-btn').click();
      await page.getByTestId('diagnose-vin-result').waitFor({ state: 'visible' });
      expect((await page.getByTestId('diagnose-vin-result').innerText()).toUpperCase()).toContain(
        'ACCORD',
      );

      // Select urgent grinding brake symptom + DTC + run Good/Better/Best estimate
      await page.getByTestId('symptom-category-BRAKES').click();
      await page.getByTestId('symptom-rule-brakes-grinding').click();
      await page.getByTestId('diagnose-dtc-input').fill('P0420');

      const diagPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/drivers/diagnose') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('diagnose-submit-btn').click();
      const diagRes = await diagPromise;
      expect(diagRes.status()).toBe(200);
      const diagJsonText = await diagRes.text();
      for (const forbidden of FORBIDDEN_PUBLIC_STRINGS) {
        expect(diagJsonText).not.toContain(forbidden);
      }

      const resultBox = page.getByTestId('diagnosis-result');
      await resultBox.waitFor({ state: 'visible' });
      expect(await page.getByTestId('diagnosis-safety-banner').innerText()).toContain(
        'Do Not Drive',
      );
      expect(await page.getByTestId('diagnosis-bar-disclaimer').innerText()).toContain(
        '16 CCR § 3353',
      );
      await page.getByTestId('diagnosis-tier-ECONOMY').waitFor({ state: 'visible' });
      await page.getByTestId('diagnosis-tier-OE_EQUIVALENT').waitFor({ state: 'visible' });
      await page.getByTestId('diagnosis-tier-OEM').waitFor({ state: 'visible' });

      await page.setViewportSize({ width: 1440, height: 1200 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-diagnose-daylight.png'), fullPage: true });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-diagnose-underlift.png'), fullPage: true });
      await setTheme(page, 'daylight');

      // Frame diagnosis-result cleanly below sticky header without overlap
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="diagnosis-result"]');
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 76;
          window.scrollTo(0, Math.max(0, top));
        }
      });
      await page.waitForTimeout(80);
      const diagBox = await resultBox.boundingBox();
      if (diagBox) {
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z44-VIRTUAL-DIAGNOSIS.png'),
          clip: {
            x: Math.max(0, Math.floor(diagBox.x)),
            y: Math.max(68, Math.floor(diagBox.y)),
            width: Math.ceil(diagBox.width),
            height: Math.min(1100, Math.ceil(diagBox.height)),
          },
        });
      }
      await sweepViewportsAndThemes(page, '/drivers/diagnose (Z44)');

      // Carry diagnosis into Shop Storefront & book under Shop-Discretion Dispatch (Z45)
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByTestId('diagnosis-book-cta').click();
      await page.waitForURL('**/drivers/genuine-motors**');

      const storefront = page.getByTestId('z45-shop-storefront');
      await storefront.waitFor({ state: 'visible' });
      await page.getByTestId('attached-diagnosis-banner').waitFor({ state: 'visible' });
      await page.getByTestId('driver-shop-credentials').waitFor({ state: 'visible' });
      expect(await page.getByTestId('driver-mechanics-list').count()).toBe(0);
      expect(await storefront.locator('[data-testid^="mechanic-card-"]').count()).toBe(0);
      await page.getByTestId('driver-reviews-list').waitFor({ state: 'visible' });

      // DO_NOT_DRIVE diagnosis enforces cannot wait in shop (waiter checkbox disabled)
      expect(await page.getByTestId('driver-booking-waiter').isDisabled()).toBe(true);

      const slotBtn = page.getByTestId('driver-slot-0');
      await slotBtn.waitFor({ state: 'visible' });
      await slotBtn.click();

      await page.getByTestId('driver-booking-first-name').fill('Jordan');
      await page.getByTestId('driver-booking-last-name').fill('Miller');
      await page.getByTestId('driver-booking-phone').fill('+14155550177');
      await page.getByTestId('driver-booking-email').fill('jordan.miller@driver.example');

      const bookPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/book/genuine-motors/requests') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('driver-booking-submit-btn').click();
      const bookRes = await bookPromise;
      expect(bookRes.status()).toBe(201);
      const bookText = await bookRes.text();
      expect(bookText).not.toContain('customer_id');
      expect(bookText).not.toContain('vehicle_id');
      expect(bookText).not.toContain('customer_phone');
      expect(bookText).not.toContain('jordan.miller@driver.example');
      const bookJson = JSON.parse(bookText) as {
        appointment: { preferred_tech_user_id: string | null; tech_user_id: string | null };
      };
      expect(bookJson.appointment.preferred_tech_user_id).toBeNull();
      expect(bookJson.appointment.tech_user_id).toBeNull();

      await page.getByTestId('driver-booking-confirmation').waitFor({ state: 'visible' });
      await page.getByTestId('driver-booking-ref').waitFor({ state: 'visible' });

      await page.setViewportSize({ width: 1440, height: 1100 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z45-SHOP-STOREFRONT.png'),
        clip: { x: 0, y: 64, width: 1440, height: 1020 },
      });
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-shop-storefront-daylight.png'), fullPage: true });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-shop-storefront-underlift.png'), fullPage: true });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, '/drivers/genuine-motors (Z45)');
    } finally {
      await ctx.close();
    }
  });

  it('enforces RO-verified anti-Sybil review gates, submits Customer Portal review (Z46), verifies Counter Settings mechanic & review moderation, and passes axe-core', async () => {
    // Uncompleted RO token must fail with 422 RO_NOT_COMPLETED
    const uncompletedRes = await fetch(
      `${webUrl}/api/v1/portal/${seed.rawApprovalTokenA}/review`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          overall_rating: 5,
          communication_rating: 5,
          transparency_rating: 5,
          workmanship_rating: 5,
          timeliness_rating: 5,
          comment: 'Trying before work is finished',
        }),
      },
    );
    expect(uncompletedRes.status).toBe(422);

    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 720, height: 1024 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${webUrl}/approve/${COMPLETED_REVIEW_TOKEN}`, {
        waitUntil: 'networkidle',
      });
      const reviewCard = page.getByTestId('portal-verified-review-card');
      await reviewCard.waitFor({ state: 'visible' });

      await page.getByTestId('review-star-overall_rating-5').click();
      await page.getByTestId('review-star-workmanship_rating-5').click();
      await page
        .getByTestId('portal-review-comment')
        .fill('Clear photos, zero surprise charges, and ready right on schedule.');
      await page.getByTestId('portal-review-submit-btn').click();
      await page.getByTestId('portal-review-submitted').waitFor({ state: 'visible' });

      await setTheme(page, 'daylight');
      await saveLocatorCloseup(reviewCard, 'Z46-PORTAL-REVIEW.png');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-review-daylight.png') });
      await setTheme(page, 'underlift');
      await page.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-review-underlift.png') });
      await setTheme(page, 'daylight');
      await sweepViewportsAndThemes(page, `/approve/${COMPLETED_REVIEW_TOKEN} (Z46)`);

      // Duplicate submission on same completed RO token must fail with 409 REVIEW_ALREADY_EXISTS
      const dupRes = await fetch(`${webUrl}/api/v1/portal/${COMPLETED_REVIEW_TOKEN}/review`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          overall_rating: 5,
          communication_rating: 5,
          transparency_rating: 5,
          workmanship_rating: 5,
          timeliness_rating: 5,
          comment: 'Second duplicate Sybil attempt',
        }),
      });
      expect(dupRes.status).toBe(409);
    } finally {
      await ctx.close();
    }

    // Verify Counter Settings Mechanic Profiles & Customer Review moderation display newly verified review
    const ownerCtx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const ownerPage = await ownerCtx.newPage();
    try {
      await loginOwner(ownerPage, webUrl);
      await ownerPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await ownerPage.getByTestId('settings-tab-integrations').click();
      const profilesSection = ownerPage.getByTestId('settings-mechanic-profiles');
      await profilesSection.waitFor({ state: 'visible' });
      const reviewsMod = ownerPage.getByTestId('settings-customer-reviews');
      await reviewsMod.waitFor({ state: 'visible' });
      await reviewsMod
        .getByText('Clear photos, zero surprise charges, and ready right on schedule.')
        .waitFor({ state: 'visible' });
      const reviewsBox = await reviewsMod.boundingBox();
      const profilesBox = await profilesSection.boundingBox();
      expect(reviewsBox).not.toBeNull();
      expect(profilesBox).not.toBeNull();
      expect(reviewsBox!.y).toBeLessThan(profilesBox!.y);
      expect(await ownerPage.locator('[data-testid^="mechanic-is-public-"]').count()).toBe(0);
      await sweepViewportsAndThemes(ownerPage, '/counter/settings#integrations (V1.9)');
    } finally {
      await ownerCtx.close();
    }
  });
});
