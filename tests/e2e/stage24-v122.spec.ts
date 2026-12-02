/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  seedV122KioskLoanerDemo,
  type SeedResult,
  type SeedV122KioskLoanerDemoResult,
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

async function drawSignatureStroke(page: Page, canvas: Locator): Promise<void> {
  await canvas.scrollIntoViewIfNeeded();
  await canvas.waitFor({ state: 'visible', timeout: 10_000 });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Signature canvas boundingBox not found');

  const startX = box.x + box.width * 0.18;
  const startY = box.y + box.height * 0.65;
  const midX = box.x + box.width * 0.48;
  const midY = box.y + box.height * 0.32;
  const endX = box.x + box.width * 0.82;
  const endY = box.y + box.height * 0.58;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(midX, midY, { steps: 10 });
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();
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
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, 'daylight');
}

describe('V1.22 After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch (Z67)', () => {
  let pgDataDir = '';
  let mediaDir = '';
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let v122Demo: SeedV122KioskLoanerDemoResult;
  let apiApp: Awaited<ReturnType<typeof buildApp>>['app'];
  let webProc: ChildProcess | null = null;
  let proxyClose: (() => Promise<void>) | null = null;
  let browser: Browser;

  let apiUrl = '';
  let webUrl = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v122-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v122-e2e-'));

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
    v122Demo = await seedV122KioskLoanerDemo(adminPool, seed);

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
    'verifies public /kiosk/genuine-motors flow (fresh cookie-less context, SignaturePad, z67-kiosk-receipt, zero PII/cost leak), staff /counter/loaners 3-tab hub (Convert to RO, LNR-02 checkout/print/BigInt return, shuttle dispatch), Light/Dark Axe & 0px overflow sweeps across 1440/720/344px, and all 6 Z67 screenshots',
    async () => {
      expect(v122Demo.kioskDropoffIds.length).toBeGreaterThanOrEqual(2);
      expect(v122Demo.loanerVehicleIds.length).toBeGreaterThanOrEqual(2);

      // ====================================================================
      // PART 1: Public After-Hours Kiosk in fresh cookie-less browser context
      // ====================================================================
      const publicCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const publicPage = await publicCtx.newPage();
      let submittedKeyTag = '';

      try {
        const publicGetPromise = publicPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/kiosk/genuine-motors') &&
            res.request().method() === 'GET',
        );
        await publicPage.goto(`${webUrl}/kiosk/genuine-motors`, { waitUntil: 'networkidle' });
        const publicGetRes = await publicGetPromise;
        expect(publicGetRes.status()).toBe(200);
        const publicShopPayload = (await publicGetRes.json()) as Record<string, unknown>;
        const serializedPublicShop = JSON.stringify(publicShopPayload);
        for (const leakToken of [
          'Jordan Morales',
          'Elena Vance',
          '4155550188',
          'daily_rate_cents',
          'unit_cost_cents',
          'total_charge_cents',
          'driver_license',
        ]) {
          expect(serializedPublicShop).not.toContain(leakToken);
        }

        const kioskRoot = publicPage.getByTestId('z67-public-kiosk');
        await kioskRoot.waitFor({ state: 'visible', timeout: 15_000 });
        await waitForTextMatch(kioskRoot, /Genuine Motors/);
        await waitForTextMatch(kioskRoot, /After-Hours Key Drop/);
        await waitForTextMatch(publicPage.getByTestId('kiosk-queue-badge'), /2 Night-Drop Vehicles Logged/);

        // Light & Dark Axe + 0px overflow sweep on /kiosk/genuine-motors form
        await sweepViewportsAndThemes(publicPage, '/kiosk/genuine-motors (form)');

        // Expand collapsed Optional Vehicle & Locker Details accordion before filling optional fields
        await publicPage.getByTestId('kiosk-optional-details-toggle').click();

        // Fill drop-off form + draw SignaturePad stroke
        await publicPage.getByTestId('kiosk-customer-name').fill('Taylor Chen');
        await publicPage.getByTestId('kiosk-customer-phone').fill('+14155550173');
        await publicPage.getByTestId('kiosk-customer-email').fill('taylor.chen@example.com');
        await publicPage.getByTestId('kiosk-vehicle-year').fill('2022');
        await publicPage.getByTestId('kiosk-vehicle-make').fill('Toyota');
        await publicPage.getByTestId('kiosk-vehicle-model').fill('RAV4 Hybrid');
        await publicPage.getByTestId('kiosk-vehicle-color').fill('Blueprint');
        await publicPage.getByTestId('kiosk-license-plate').fill('9TOY418');
        await publicPage.getByTestId('kiosk-plate-state').fill('CA');
        await publicPage.getByTestId('kiosk-odometer').fill('31840');
        await publicPage
          .getByTestId('kiosk-concern-summary')
          .fill('Intermittent front-left suspension rattle over bumps and 30k inspection.');
        await publicPage
          .getByTestId('kiosk-walkaround-notes')
          .fill('Small stone chip on hood; wheel lock socket in center console.');
        await publicPage.getByTestId('kiosk-diag-preset-18500').click();
        await publicPage.getByTestId('kiosk-locker-number').fill('Locker 4');
        await publicPage.getByTestId('kiosk-auth-checkbox').check();

        await drawSignatureStroke(publicPage, publicPage.getByTestId('portal-signature-canvas'));
        await waitForTextMatch(kioskRoot, /Signature captured\./);

        // Capture Z67-kiosk-public-light-1440.png
        await setTheme(publicPage, 'daylight');
        await publicPage.setViewportSize({ width: 1440, height: 900 });
        await publicPage.waitForTimeout(160);
        await publicPage.screenshot({
          path: join(SCREENSHOT_DIR, 'Z67-kiosk-public-light-1440.png'),
          fullPage: true,
        });

        // Submit and inspect POST receipt payload for zero PII/cost leaks
        const submitPromise = publicPage.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/public/kiosk/genuine-motors') &&
            res.request().method() === 'POST',
        );
        await publicPage.getByTestId('kiosk-submit-btn').click();
        const submitRes = await submitPromise;
        expect(submitRes.status()).toBe(201);
        const submitJson = (await submitRes.json()) as Record<string, unknown>;
        const serializedReceipt = JSON.stringify(submitJson);
        for (const forbidden of [
          'taylor.chen@example.com',
          '4155550173',
          'daily_rate_cents',
          'unit_cost_cents',
          'source_ip',
        ]) {
          expect(serializedReceipt).not.toContain(forbidden);
        }

        const receiptCard = publicPage.getByTestId('z67-kiosk-receipt');
        await receiptCard.waitFor({ state: 'visible', timeout: 10_000 });
        submittedKeyTag = (await publicPage.getByTestId('z67-kiosk-receipt-keytag').innerText()).trim();
        expect(submittedKeyTag).toMatch(/^KD-[A-Z0-9]+$/);
        await waitForTextMatch(receiptCard, /2022 Toyota RAV4 Hybrid/);
        await waitForTextMatch(receiptCard, /\$185\.00/);
        await waitForTextMatch(receiptCard, /Locker 4/);

        // Ensure no customer PII leaks into the receipt DOM
        const receiptText = await receiptCard.innerText();
        expect(receiptText).not.toContain('taylor.chen@example.com');
        expect(receiptText).not.toContain('4155550173');

        // Capture Z67-kiosk-receipt-mobile-344.png & run Light/Dark Axe + 0px overflow sweep
        await publicPage.setViewportSize({ width: 344, height: 882 });
        await setTheme(publicPage, 'daylight');
        await publicPage.waitForTimeout(180);
        await publicPage.screenshot({
          path: join(SCREENSHOT_DIR, 'Z67-kiosk-receipt-mobile-344.png'),
          fullPage: false,
        });

        await sweepViewportsAndThemes(publicPage, '/kiosk/genuine-motors (receipt)');
      } finally {
        await publicCtx.close();
      }

      // ====================================================================
      // PART 2: Staff 3-Tab Hub (/counter/loaners via nav-loaners)
      // ====================================================================
      const staffCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await staffCtx.newPage();

      try {
        await loginDemoButton(page, webUrl, 'demo-advisor-login', '/counter');

        const moreTools = page.getByTestId('sidebar-more-tools-toggle');
        if (await moreTools.isVisible() && (await moreTools.getAttribute('aria-expanded')) === 'false') {
          await moreTools.click();
        }
        const navLoaners = page.getByTestId('nav-loaners');
        await navLoaners.waitFor({ state: 'visible', timeout: 10_000 });
        await navLoaners.click();
        await page.waitForURL('**/counter/loaners');

        const hubRoot = page.getByTestId('z67-loaners-hub');
        await hubRoot.waitFor({ state: 'visible', timeout: 15_000 });

        // ------------------------------------------------------------------
        // Tab 1: After-Hours Kiosk Queue (KD-101, KD-102, new submission)
        // ------------------------------------------------------------------
        const kd101Card = page.getByTestId('kiosk-dropoff-card-KD-101');
        const kd102Card = page.getByTestId('kiosk-dropoff-card-KD-102');
        const newKdCard = page.getByTestId(`kiosk-dropoff-card-${submittedKeyTag}`);

        await waitForTextMatch(kd101Card, /Jordan Morales/);
        await waitForTextMatch(kd101Card, /Waiting Keys/);
        await waitForTextMatch(kd102Card, /Elena Vance/);
        await waitForTextMatch(kd102Card, /Keys Received/);
        await waitForTextMatch(newKdCard, /Taylor Chen/);
        await waitForTextMatch(newKdCard, /Toyota RAV4 Hybrid/);

        // Capture Z67-loaners-kiosk-tab-light-1440.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z67-loaners-kiosk-tab-light-1440.png'),
          fullPage: true,
        });

        await sweepViewportsAndThemes(page, '/counter/loaners (kiosk tab)');

        // Click Convert to RO on the newly submitted dropoff & verify RO link
        const convertBtn = newKdCard.locator('[data-testid^="kiosk-convert-ro-btn-"]');
        const dropoffId = (await convertBtn.getAttribute('data-testid'))!.replace(
          'kiosk-convert-ro-btn-',
          '',
        );
        await convertBtn.click();

        const noticeBanner = page.getByTestId('loaners-notice-banner');
        await waitForTextMatch(
          noticeBanner,
          new RegExp(`Converted night-drop ${submittedKeyTag} into RO #\\d+`),
        );
        const roCardLink = page.getByTestId(`kiosk-converted-ro-link-${dropoffId}`);
        await roCardLink.waitFor({ state: 'visible', timeout: 10_000 });
        const roHref = await roCardLink.getAttribute('href');
        expect(roHref).toMatch(/^\/counter\/ro\/[0-9a-f-]+$/);
        await roCardLink.click();
        await page.waitForURL(`**${roHref}`);
        await waitForTextMatch(page.locator('body'), /Taylor Chen/);

        // Return to /counter/loaners?tab=fleet
        await page.goto(`${webUrl}/counter/loaners?tab=fleet`, { waitUntil: 'networkidle' });
        await hubRoot.waitFor({ state: 'visible', timeout: 15_000 });

        // ------------------------------------------------------------------
        // Tab 2: Loaner Fleet & Agreements (LNR-01, LNR-02, checkout, print, BigInt return)
        // ------------------------------------------------------------------
        const lnr01Card = page.getByTestId('loaner-vehicle-card-LNR-01');
        const lnr02Card = page.getByTestId('loaner-vehicle-card-LNR-02');
        await waitForTextMatch(lnr01Card, /Checked Out/);
        await waitForTextMatch(lnr02Card, /Available/);
        await waitForTextMatch(
          page.getByTestId('loaner-compliance-badge-LNR-02'),
          /Expiring <= 30d/,
        );

        // Switch to Dark (underlift) & capture Z67-loaners-fleet-dark-1440.png
        await setTheme(page, 'underlift');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z67-loaners-fleet-dark-1440.png'),
          fullPage: true,
        });

        await sweepViewportsAndThemes(page, '/counter/loaners (fleet tab)');

        // Check out LNR-02
        await page.getByTestId('loaner-checkout-unit-btn-LNR-02').click();
        const checkoutModal = page.getByTestId('checkout-loaner-modal');
        await checkoutModal.waitFor({ state: 'visible', timeout: 10_000 });
        await checkoutModal.getByTestId('checkout-loaner-dl-number').fill('D8821044');
        await checkoutModal.getByTestId('checkout-loaner-ins-carrier').fill('Geico');
        await checkoutModal.getByTestId('checkout-loaner-ins-policy').fill('GCO-449102');
        await drawSignatureStroke(
          page,
          checkoutModal.getByTestId('portal-signature-canvas'),
        );
        await waitForTextMatch(checkoutModal, /Signature captured\./);
        await checkoutModal.getByTestId('confirm-checkout-loaner-btn').click();
        await checkoutModal.waitFor({ state: 'hidden', timeout: 10_000 });

        await waitForTextMatch(noticeBanner, /Issued loaner agreement LA-.*\(LNR-02\)/);
        await waitForTextMatch(lnr02Card, /Checked Out/);

        // Locate the new ACTIVE agreement card for LNR-02
        const lnr02AgreementCard = page
          .locator('[data-testid^="loaner-agreement-card-"]')
          .filter({ hasText: 'LNR-02' })
          .first();
        await lnr02AgreementCard.waitFor({ state: 'visible', timeout: 10_000 });
        const newAgreementNumber = (
          await lnr02AgreementCard.getAttribute('data-testid')
        )!.replace('loaner-agreement-card-', '');
        const printLink = lnr02AgreementCard.locator('[data-testid^="loaner-print-link-"]');
        const newAgreementId = (await printLink.getAttribute('data-testid'))!.replace(
          'loaner-print-link-',
          '',
        );

        // Visit Printable Loaner Agreement (/counter/loaners/agreements/[id]/print)
        await printLink.click();
        await page.waitForURL(`**/counter/loaners/agreements/${newAgreementId}/print`);
        const printRoot = page.getByTestId('z67-loaner-print');
        await printRoot.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(printRoot, new RegExp(newAgreementNumber));
        await waitForTextMatch(printRoot, /LNR-02/);
        await waitForTextMatch(printRoot, /D8821044/);
        await waitForTextMatch(printRoot, /GCO-449102/);
        expect(
          await page.getByTestId('loaner-print-signature').locator('svg').count(),
        ).toBe(1);

        await sweepViewportsAndThemes(page, '/counter/loaners/agreements/[id]/print');

        // Return to /counter/loaners?tab=fleet and exercise Return Loaner with BigInt delta
        await page.goto(`${webUrl}/counter/loaners?tab=fleet`, { waitUntil: 'networkidle' });
        await page.getByTestId(`loaner-return-btn-${newAgreementId}`).click();
        const returnModal = page.getByTestId('return-loaner-modal');
        await returnModal.waitFor({ state: 'visible', timeout: 10_000 });

        // LNR-02: odoOut=9150, fuelOut=100%, daily=$35, incl=120mi, excess=$0.50/mi, fullFuel=$85
        // odoIn=9320 -> 170 mi driven -> 50 excess mi * $0.50 = $25.00
        // fuelIn=80  -> 20% deficit * $85.00 = $17.00
        // 1 day rental ($35.00) + $25.00 + $17.00 = $77.00
        await returnModal.getByTestId('return-loaner-odo-in').fill('9320');
        await returnModal.getByTestId('return-loaner-fuel-in').fill('80');
        const previewPanel = returnModal.getByTestId('z67-loaner-return-preview');
        await waitForTextMatch(previewPanel, /50 excess/);
        await waitForTextMatch(previewPanel, /Fuel deficit 20%/);
        await waitForTextMatch(previewPanel, /\$35\.00/);
        await waitForTextMatch(previewPanel, /\$25\.00/);
        await waitForTextMatch(previewPanel, /\$17\.00/);
        await waitForTextMatch(returnModal.getByTestId('loaner-return-total-cents'), /\$77\.00/);

        // Capture Z67-closeup-loaner-return-math-dark.png in Dark (underlift) theme
        await setTheme(page, 'underlift');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await saveLocatorCloseup(
          returnModal,
          SCREENSHOT_DIR,
          'Z67-closeup-loaner-return-math-dark.png',
        );
        await setTheme(page, 'daylight');

        await returnModal.getByTestId('confirm-return-loaner-btn').click();
        await returnModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(noticeBanner, /total charges \$77\.00/);
        await waitForTextMatch(lnr02Card, /Available/);
        await waitForTextMatch(
          page.getByTestId(`loaner-agreement-total-${newAgreementNumber}`),
          /\$77\.00/,
        );
        await waitForTextMatch(lnr02AgreementCard, /Returned/);

        // ------------------------------------------------------------------
        // Tab 3: Shuttle Dispatch (REQUESTED -> ASSIGNED -> EN_ROUTE -> COMPLETED)
        // ------------------------------------------------------------------
        await page.getByTestId('loaners-tab-shuttle').click();
        const shuttlePanel = page.getByTestId('loaners-panel-shuttle');
        await shuttlePanel.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(shuttlePanel, /Marcus Sterling/);
        await waitForTextMatch(shuttlePanel, /Elena Vance/);

        // Create new shuttle ride
        await page.getByTestId('new-shuttle-request-btn').click();
        const shuttleModal = page.getByTestId('create-shuttle-modal');
        await shuttleModal.waitFor({ state: 'visible', timeout: 10_000 });
        await shuttleModal.getByTestId('shuttle-passenger-name').fill('Devon Brooks');
        await shuttleModal.getByTestId('shuttle-passenger-phone').fill('+14155550164');
        await shuttleModal
          .getByTestId('shuttle-pickup-address')
          .fill('68 Hamilton Dr, Suite H, Novato, CA 94949');
        await shuttleModal
          .getByTestId('shuttle-dropoff-address')
          .fill('900 Ignacio Blvd, Novato, CA 94949');
        await shuttleModal.getByTestId('save-shuttle-request-btn').click();
        await shuttleModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(noticeBanner, /Shuttle request scheduled for Devon Brooks/);

        const devonCard = page
          .locator('[data-testid^="shuttle-request-card-"]')
          .filter({ hasText: 'Devon Brooks' })
          .first();
        await devonCard.waitFor({ state: 'visible', timeout: 10_000 });
        const shuttleId = (await devonCard.getAttribute('data-testid'))!.replace(
          'shuttle-request-card-',
          '',
        );
        await waitForTextMatch(devonCard, /Requested/);

        // REQUESTED -> ASSIGNED
        await page.getByTestId(`shuttle-assign-btn-${shuttleId}`).click();
        await waitForTextMatch(devonCard, /Assigned/);

        // ASSIGNED -> EN_ROUTE
        await page.getByTestId(`shuttle-start-btn-${shuttleId}`).click();
        await waitForTextMatch(devonCard, /En Route/);

        // Capture Z67-shuttle-dispatch-light-1440.png & sweep viewports/themes
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z67-shuttle-dispatch-light-1440.png'),
          fullPage: true,
        });

        await sweepViewportsAndThemes(page, '/counter/loaners (shuttle tab)');

        // EN_ROUTE -> COMPLETED
        await page.getByTestId(`shuttle-complete-btn-${shuttleId}`).click();
        await waitForTextMatch(devonCard, /Completed/);

        // Verify all 6 Z67 screenshots exist on disk
        for (const file of [
          'Z67-kiosk-public-light-1440.png',
          'Z67-kiosk-receipt-mobile-344.png',
          'Z67-loaners-kiosk-tab-light-1440.png',
          'Z67-loaners-fleet-dark-1440.png',
          'Z67-shuttle-dispatch-light-1440.png',
          'Z67-closeup-loaner-return-math-dark.png',
        ]) {
          expect(existsSync(join(SCREENSHOT_DIR, file)), `Missing screenshot ${file}`).toBe(true);
        }
      } finally {
        await staffCtx.close();
      }
    },
    240_000,
  );
});
