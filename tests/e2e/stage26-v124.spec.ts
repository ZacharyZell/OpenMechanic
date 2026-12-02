/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  seedV124GoLiveDemo,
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
  saveLocatorCloseup,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots';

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
    await page.waitForTimeout(150);
    for (const theme of ['daylight', 'underlift'] as const) {
      await setTheme(page, theme);
      await assertNoOverflowAndZeroContrastViolations(
        page,
        `${routeLabel} ${vp.name} [${theme}]`,
      );
      const fullAxe = await new AxeBuilder({ page })
        .include('[data-testid="z69-golive-hub"]')
        .analyze();
      expect(
        fullAxe.violations,
        `${routeLabel} ${vp.name} [${theme}] z69-golive-hub full-ruleset axe violations: ${JSON.stringify(fullAxe.violations, null, 2)}`,
      ).toHaveLength(0);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, 'daylight');
}

async function saveCombinedClip(
  page: Page,
  locators: [Locator, Locator],
  screenshotDir: string,
  filename: string,
): Promise<void> {
  await locators[0].scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  const boxA = await locators[0].boundingBox();
  const boxB = await locators[1].boundingBox();
  if (boxA && boxB) {
    const x = Math.max(0, Math.floor(Math.min(boxA.x, boxB.x) - 8));
    const y = Math.max(0, Math.floor(Math.min(boxA.y, boxB.y) - 8));
    const maxRight = Math.max(boxA.x + boxA.width, boxB.x + boxB.width) + 8;
    const maxBottom = Math.max(boxA.y + boxA.height, boxB.y + boxB.height) + 8;
    await page.screenshot({
      path: join(screenshotDir, filename),
      clip: {
        x,
        y,
        width: Math.ceil(maxRight - x),
        height: Math.ceil(maxBottom - y),
      },
    });
  } else {
    await saveLocatorCloseup(locators[0], screenshotDir, filename);
  }
}

describe('V1.24 Real-Shop Go-Live Hardening & Production Readiness Suite (Z69)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v124-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v124-e2e-'));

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
    await seedV124GoLiveDemo(adminPool, seed);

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
    'verifies TECH RBAC restriction (hidden nav-golive & z69-golive-forbidden), Owner /counter/go-live workflow (scorecard, 0024/FORCE RLS/deep-link Fixes, AES-256-GCM drill + tamper check, CSV Dry-Run CUSTOMERS & VEHICLES with zero DB mutation, Print Calibration tabs, Integrations Pre-Flight masked/unconfigured zero-secret cards, settings & onboarding cross-links), Light/Dark full-ruleset Axe & 0px overflow across 1440/720/344px, and all 6 Z69 screenshots',
    async () => {
      // ====================================================================
      // PART 1: TECH Role RBAC Verification (nav-golive hidden + 403 card)
      // ====================================================================
      const techCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const techPage = await techCtx.newPage();

      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');
        expect(await techPage.getByTestId('nav-golive').count()).toBe(0);

        await techPage.goto(`${webUrl}/counter/go-live`, { waitUntil: 'networkidle' });
        const forbiddenCard = techPage.getByTestId('z69-golive-forbidden');
        await forbiddenCard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(forbiddenCard, /403 Access Restricted/);
        await waitForTextMatch(forbiddenCard, /TECH/);
        expect(await techPage.getByTestId('nav-golive').count()).toBe(0);
      } finally {
        await techCtx.close();
      }

      // ====================================================================
      // PART 2: Owner Go-Live Hub Flow (/counter/go-live)
      // ====================================================================
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await ownerCtx.newPage();

      try {
        await loginDemoButton(page, webUrl, 'demo-owner-login', '/counter');

        // Save an INACTIVE masked Twilio integration (never active so readiness check shows WARN + deep-link Fix)
        const syntheticSecret = ['tw', 'secret', 'tok', 'v124', '999'].join('-');
        const intPutRes = await page.request.put(`${webUrl}/api/v1/shop/integrations/twilio`, {
          data: {
            account_label: 'Genuine SMS Sandbox',
            is_active: false,
            account_sid: 'AC_V124_DEMO_SID',
            auth_token: syntheticSecret,
            from_number: '+14155550100',
          },
        });
        expect(intPutRes.status()).toBe(200);

        const moreTools = page.getByTestId('sidebar-more-tools-toggle');
        if (await moreTools.isVisible() && (await moreTools.getAttribute('aria-expanded')) === 'false') {
          await moreTools.click();
        }
        const navGoLive = page.getByTestId('nav-golive');
        await navGoLive.waitFor({ state: 'visible', timeout: 10_000 });
        await navGoLive.click();
        await page.waitForURL('**/counter/go-live');

        const hubRoot = page.getByTestId('z69-golive-hub');
        await hubRoot.waitFor({ state: 'visible', timeout: 15_000 });

        // 2A. Verify Readiness Scorecard (score %, 0024, FORCE RLS in tech diagnostics drawer, deep-link Fixes)
        const scorecard = page.getByTestId('z69-readiness-scorecard');
        await scorecard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(page.getByTestId('golive-score-pct'), /\d+%/);
        await waitForTextMatch(scorecard, /0024/);
        const techDrawer = page.getByTestId('z70-tech-diagnostics-drawer');
        await techDrawer.locator('summary').click();
        await waitForTextMatch(techDrawer, /FORCE RLS/);
        const fixLink = page.getByTestId('golive-fix-link-integrations_preflight');
        await fixLink.waitFor({ state: 'visible', timeout: 10_000 });
        expect(await fixLink.getAttribute('href')).toBe('/counter/settings?tab=byo_integrations');

        // Capture Z69-golive-scorecard-light-1440.png & Z69-golive-scorecard-dark-1440.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z69-golive-scorecard-light-1440.png'),
          fullPage: false,
        });

        await setTheme(page, 'underlift');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z69-golive-scorecard-dark-1440.png'),
          fullPage: false,
        });

        await setTheme(page, 'daylight');

        // 2B. AES-256-GCM Backup Drill + Tamper Simulation
        const tamperResPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/golive/backup-drill') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('golive-tamper-drill-btn').click();
        const tamperRes = await tamperResPromise;
        expect(tamperRes.status()).toBe(200);
        const tamperJson = (await tamperRes.json()) as {
          tamper_detected: boolean;
          drill: { status: string; error_summary: string | null };
        };
        expect(tamperJson.tamper_detected).toBe(true);
        expect(tamperJson.drill.status).toBe('FAILED');
        await waitForTextMatch(page.getByTestId('golive-latest-drill-status'), /FAILED/i);
        await waitForTextMatch(page.getByTestId('golive-drill-result-banner'), /Tamper Check Triggered/i);

        const drillResPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/golive/backup-drill') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('golive-run-drill-btn').click();
        const drillRes = await drillResPromise;
        expect(drillRes.status()).toBe(200);
        const drillJson = (await drillRes.json()) as {
          in_memory_only: boolean;
          tamper_detected: boolean;
          drill: {
            status: string;
            encryption_algo: string;
            sha256_checksum: string;
            verified_table_counts: Record<string, number>;
          };
        };
        expect(drillJson.in_memory_only).toBe(true);
        expect(drillJson.tamper_detected).toBe(false);
        expect(drillJson.drill.status).toBe('PASSED');
        expect(drillJson.drill.encryption_algo).toBe('AES-256-GCM');
        expect(drillJson.drill.sha256_checksum).toMatch(/^[0-9a-f]{64}$/);

        const backupCard = page.getByTestId('z69-backup-drill');
        await waitForTextMatch(page.getByTestId('golive-latest-drill-status'), /PASSED/i);
        await backupCard.locator('details summary').click();
        await waitForTextMatch(backupCard, /AES-256-GCM/);
        await waitForTextMatch(page.getByTestId('golive-latest-drill-sha256'), /^[0-9a-f]{64}$/);
        for (const tbl of ['customers', 'vehicles', 'repair_orders', 'invoices']) {
          await waitForTextMatch(backupCard, new RegExp(tbl, 'i'));
        }

        // 2C. CSV Dry-Run Validator (CUSTOMERS + VEHICLES) with zero DB mutation
        const getDbCounts = async (): Promise<{ customers: number; vehicles: number }> => {
          const r = await adminPool.query<{ customers: number; vehicles: number }>(
            `SELECT
               (SELECT COUNT(*)::int FROM public.customers WHERE shop_id = $1) AS customers,
               (SELECT COUNT(*)::int FROM public.vehicles WHERE shop_id = $1) AS vehicles`,
            [seed.shopAId],
          );
          return r.rows[0]!;
        };
        const countsBefore = await getDbCounts();

        // CUSTOMERS dry-run
        await page.getByTestId('golive-csv-dataset-CUSTOMERS').click();
        await page.getByTestId('golive-load-sample-csv-btn').click();
        const custDryRunPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/golive/import-dry-run') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('golive-dryrun-submit-btn').click();
        const custDryRunRes = await custDryRunPromise;
        expect(custDryRunRes.status()).toBe(200);
        const custDryRunJson = (await custDryRunRes.json()) as {
          dry_run: boolean;
          duplicate_count: number;
          error_rows: number;
          issues: Array<{ code: string }>;
        };
        expect(custDryRunJson.dry_run).toBe(true);
        expect(custDryRunJson.duplicate_count).toBeGreaterThanOrEqual(1);
        expect(custDryRunJson.error_rows).toBeGreaterThanOrEqual(1);
        expect(custDryRunJson.issues.some((i) => i.code === 'INVALID_EMAIL')).toBe(true);
        await waitForTextMatch(page.getByTestId('golive-dryrun-results'), /INVALID_EMAIL/);

        // VEHICLES dry-run (duplicate + invalid ISO-3779 VIN check digit)
        await page.getByTestId('golive-csv-dataset-VEHICLES').click();
        await page.getByTestId('golive-load-sample-csv-btn').click();
        const vehDryRunPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/golive/import-dry-run') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('golive-dryrun-submit-btn').click();
        const vehDryRunRes = await vehDryRunPromise;
        expect(vehDryRunRes.status()).toBe(200);
        const vehDryRunJson = (await vehDryRunRes.json()) as {
          dry_run: boolean;
          duplicate_count: number;
          error_rows: number;
          issues: Array<{ code: string }>;
        };
        expect(vehDryRunJson.dry_run).toBe(true);
        expect(vehDryRunJson.duplicate_count).toBeGreaterThanOrEqual(1);
        expect(vehDryRunJson.error_rows).toBeGreaterThanOrEqual(1);
        expect(vehDryRunJson.issues.some((i) => i.code === 'INVALID_VIN_CHECK_DIGIT')).toBe(true);
        await waitForTextMatch(
          page.getByTestId('golive-dryrun-results'),
          /INVALID_VIN_CHECK_DIGIT/,
        );

        const countsAfter = await getDbCounts();
        expect(countsAfter).toEqual(countsBefore);

        // Capture Z69-golive-backup-csv-light-1440.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await saveCombinedClip(
          page,
          [backupCard, page.getByTestId('z69-csv-dry-run')],
          SCREENSHOT_DIR,
          'Z69-golive-backup-csv-light-1440.png',
        );

        // 2D. Hardware Print Calibration Tabs (thermal_80mm, oil_sticker, key_tag)
        const calibPreview = page.getByTestId('golive-calibration-preview');
        for (const [fmt, expectedPattern] of [
          ['oil_sticker', /Oil Change Sticker/i],
          ['key_tag', /Key Tag Label/i],
          ['thermal_80mm', /80mm Thermal/i],
        ] as const) {
          const calPromise = page.waitForResponse(
            (res) =>
              res.url().includes(`/api/v1/golive/print-calibration/${fmt}`) &&
              res.request().method() === 'GET',
          );
          await page.getByTestId(`calibration-tab-${fmt}`).click();
          const calRes = await calPromise;
          expect(calRes.status()).toBe(200);
          await waitForTextMatch(calibPreview, expectedPattern);
        }

        // Capture Z69-closeup-print-calibration-light.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await saveLocatorCloseup(
          page.getByTestId('z69-print-calibration'),
          SCREENSHOT_DIR,
          'Z69-closeup-print-calibration-light.png',
        );

        // 2E. Integrations Pre-Flight cards (masked + unconfigured, zero leaked secrets)
        const intCard = page.getByTestId('z69-integrations-preflight');
        await intCard.waitFor({ state: 'visible', timeout: 10_000 });
        for (const provider of ['twilio', 'stripe', 'quickbooks', 'plate_to_vin', 'smtp']) {
          await page
            .getByTestId(`golive-integration-card-${provider}`)
            .waitFor({ state: 'visible', timeout: 10_000 });
        }
        await waitForTextMatch(page.getByTestId('golive-integration-card-twilio'), /Inactive/i);
        await waitForTextMatch(
          page.getByTestId('golive-integration-card-stripe'),
          /Not Configured/i,
        );
        const pageContent = await page.content();
        expect(pageContent).not.toContain(syntheticSecret);
        expect(pageContent).not.toContain('encrypted_config_jsonb');

        // Capture Z69-golive-print-integrations-dark-1440.png
        await setTheme(page, 'underlift');
        await page.setViewportSize({ width: 1440, height: 900 });
        await saveCombinedClip(
          page,
          [page.getByTestId('z69-print-calibration'), intCard],
          SCREENSHOT_DIR,
          'Z69-golive-print-integrations-dark-1440.png',
        );

        // Capture Z69-golive-mobile-344.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 344, height: 882 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(180);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z69-golive-mobile-344.png'),
          fullPage: false,
        });

        // 2F. Light/Dark full-ruleset @axe-core/playwright + 0px horizontal overflow across 1440/720/344px
        await sweepViewportsAndThemes(page, '/counter/go-live');

        // 2G. Cross-links on /counter/settings & /counter/onboarding
        await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
        const settingsGoLiveLink = page.getByTestId('settings-golive-link');
        await settingsGoLiveLink.waitFor({ state: 'visible', timeout: 10_000 });
        expect(await settingsGoLiveLink.getAttribute('href')).toBe('/counter/go-live');
        await settingsGoLiveLink.click();
        await page.waitForURL('**/counter/go-live');
        await page.getByTestId('z69-golive-hub').waitFor({ state: 'visible', timeout: 10_000 });

        await page.goto(`${webUrl}/counter/onboarding`, { waitUntil: 'networkidle' });
        const launchStepBtn = page.getByTestId('onboarding-step-nav-launch_ready');
        await launchStepBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await launchStepBtn.click();
        const onboardingGoLiveLink = page.getByTestId('onboarding-golive-link');
        await onboardingGoLiveLink.waitFor({ state: 'visible', timeout: 10_000 });
        expect(await onboardingGoLiveLink.getAttribute('href')).toBe('/counter/go-live');
        await onboardingGoLiveLink.click();
        await page.waitForURL('**/counter/go-live');
        await page.getByTestId('z69-golive-hub').waitFor({ state: 'visible', timeout: 10_000 });

        // Verify all 6 Z69 screenshots exist on disk
        for (const file of [
          'Z69-golive-scorecard-light-1440.png',
          'Z69-golive-scorecard-dark-1440.png',
          'Z69-golive-backup-csv-light-1440.png',
          'Z69-golive-print-integrations-dark-1440.png',
          'Z69-golive-mobile-344.png',
          'Z69-closeup-print-calibration-light.png',
        ]) {
          expect(existsSync(join(SCREENSHOT_DIR, file)), `Missing screenshot ${file}`).toBe(true);
        }
      } finally {
        await ownerCtx.close();
      }
    },
    240_000,
  );
});
