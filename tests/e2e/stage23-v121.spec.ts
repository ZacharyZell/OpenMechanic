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
  seedV121WarrantyCoreDemo,
  type SeedResult,
  type SeedV121WarrantyCoreDemoResult,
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
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, 'daylight');
}

describe('V1.21 Warranty Split Billing, Parts Core & RMA Returns, and Sublet Work Orders (Z66)', () => {
  let pgDataDir = '';
  let mediaDir = '';
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let v121Demo: SeedV121WarrantyCoreDemoResult;
  let apiApp: Awaited<ReturnType<typeof buildApp>>['app'];
  let webProc: ChildProcess | null = null;
  let proxyClose: (() => Promise<void>) | null = null;
  let browser: Browser;

  let apiUrl = '';
  let webUrl = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v121-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v121-e2e-'));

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
    v121Demo = await seedV121WarrantyCoreDemo(adminPool, seed);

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
    'verifies /counter/parts cross-link & nav-warranties -> /counter/warranties, seeded cores/RMAs/warranty/sublets, Sync Cores from ROs, Core & RMA reconciliation, WARRANTY_ESC split pay persistence, Sublet <20% GP warning & RO sync, /counter/ro/[id] inline summary, Light/Dark Axe & overflow sweeps, and all Z66 screenshots',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await ctx.newPage();

      try {
        // 1. Login as Advisor & check /counter/parts -> parts-open-warranties-hub cross-link
        await loginDemoButton(page, webUrl, 'demo-advisor-login', '/counter');

        await page.goto(`${webUrl}/counter/parts`, { waitUntil: 'networkidle' });
        const partsHubLink = page.getByTestId('parts-open-warranties-hub');
        await partsHubLink.waitFor({ state: 'visible', timeout: 10_000 });
        await partsHubLink.click();
        await page.waitForURL('**/counter/warranties?tab=cores');

        // Also navigate via sidebar nav-warranties directly
        await page.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });
        const moreTools = page.getByTestId('sidebar-more-tools-toggle');
        if (await moreTools.isVisible() && (await moreTools.getAttribute('aria-expanded')) === 'false') {
          await moreTools.click();
        }
        const navWarranties = page.getByTestId('nav-warranties');
        await navWarranties.waitFor({ state: 'visible', timeout: 10_000 });
        await navWarranties.click();
        await page.waitForURL('**/counter/warranties');

        const hubRoot = page.getByTestId('z66-warranty-hub');
        await hubRoot.waitFor({ state: 'visible', timeout: 15_000 });

        // 2. Verify seeded Shop A overdue/expiring/open cores & KPI summary
        await waitForTextMatch(hubRoot, /2 At Risk/);
        await waitForTextMatch(hubRoot, /Avg GP: 42\.4%/);
        await waitForTextMatch(hubRoot, /ACDelco Reman Alternator Core \(160A\)/);
        await waitForTextMatch(hubRoot, /ALT-GM-160A/);
        await waitForTextMatch(hubRoot, /Overdue/);
        await waitForTextMatch(hubRoot, /Reman Electric Steering Rack Core/);
        await waitForTextMatch(hubRoot, /STR-22841/);
        await waitForTextMatch(hubRoot, /Expiring <= 7d/);
        await waitForTextMatch(hubRoot, /Group 48 AGM Battery Core/);
        await waitForTextMatch(hubRoot, /ACD-48AGM/);

        // Capture Z66-warranty-hub-cores-light-1440.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z66-warranty-hub-cores-light-1440.png'),
          fullPage: true,
        });

        // Capture Z66-closeup-core-aging-light.png (KPI strip showing Core Risk + Avg Sublet GP% + Overdue/Expiring Core Aging rows)
        const hubPageBox = await page.getByTestId('warranty-hub-page').boundingBox();
        const coreRows = page.locator('[data-testid^="core-row-"]');
        const secondCoreBox = await coreRows.nth(1).boundingBox();
        if (hubPageBox && secondCoreBox) {
          const clipX = Math.max(0, Math.floor(hubPageBox.x - 4));
          const clipY = Math.max(0, Math.floor(hubPageBox.y - 4));
          const clipW = Math.ceil(hubPageBox.width + 8);
          const clipH = Math.ceil(secondCoreBox.y + secondCoreBox.height - clipY + 1);
          await page.screenshot({
            path: join(SCREENSHOT_DIR, 'Z66-closeup-core-aging-light.png'),
            clip: {
              x: clipX,
              y: clipY,
              width: Math.max(320, clipW),
              height: Math.max(240, clipH),
            },
          });
        } else {
          await saveLocatorCloseup(hubRoot, SCREENSHOT_DIR, 'Z66-closeup-core-aging-light.png');
        }

        // Capture Z66-warranty-hub-mobile-344.png & run Light/Dark Axe + 0px overflow sweeps across 1440px, 720px, 344px
        await page.setViewportSize({ width: 344, height: 882 });
        await setTheme(page, 'daylight');
        await page.waitForTimeout(180);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z66-warranty-hub-mobile-344.png'),
          fullPage: false,
        });

        await sweepViewportsAndThemes(page, '/counter/warranties (cores)');

        // 3. Exercise Sync Cores from ROs (seed an additional core part onto editable RO #1001, then sync)
        const seededPartStatus = await page.evaluate(async (roId) => {
          const roRes = await fetch(`/api/v1/repair-orders/${roId}`, { credentials: 'include' });
          const roJson = (await roRes.json()) as { jobs?: Array<{ id: string }> };
          const jobId = roJson.jobs?.[0]?.id;
          if (!jobId) return { ok: false, status: 0 };
          const addRes = await fetch(`/api/v1/repair-orders/${roId}/line-items`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              job_id: jobId,
              line_type: 'PART',
              part_condition: 'REBUILT',
              description: 'Reman Bosch Starter Motor (E2E Core Sync)',
              sku: 'STR-E2E-SYNC',
              qty: 1,
              unit_cost_cents: 14500,
              unit_price_cents: 22900,
              core_cost_cents: 4500,
              core_price_cents: 5500,
              is_taxable: true,
            }),
          });
          return { ok: addRes.ok, status: addRes.status };
        }, seed.fiftyLineRoId);
        expect(seededPartStatus.ok).toBe(true);

        await page.getByTestId('sync-cores-from-ro-btn').click();
        await waitForTextMatch(
          page.getByTestId('warranty-hub-notice'),
          /Synced 1 RO core item\(s\)/,
        );
        await waitForTextMatch(hubRoot, /Reman Bosch Starter Motor \(E2E Core Sync\)/);

        // Repeat Sync Cores from ROs -> verify idempotent skip
        await page.getByTestId('sync-cores-from-ro-btn').click();
        await waitForTextMatch(
          page.getByTestId('warranty-hub-notice'),
          /Synced 0 RO core item\(s\)/,
        );

        // Create & Update a manual Core Return
        await page.getByTestId('new-core-return-btn').click();
        const coreCreateModal = page.getByTestId('z66-core-create-modal');
        await coreCreateModal.waitFor({ state: 'visible', timeout: 10_000 });
        await coreCreateModal.getByLabel('Part SKU').fill('CAL-E2E-90');
        await coreCreateModal.getByLabel('Part Description').fill('E2E Rear Brake Caliper Core');
        await coreCreateModal.getByLabel('Customer Core Deposit ($)').fill('60.00');
        await coreCreateModal.getByLabel('Vendor Core Cost ($)').fill('50.00');
        await coreCreateModal.getByRole('button', { name: /Save Core Return/i }).click();
        await coreCreateModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(page.getByTestId('warranty-hub-notice'), /Logged new parts core return/);

        const manualCoreRow = page
          .locator('[data-testid^="core-row-"]')
          .filter({ hasText: 'E2E Rear Brake Caliper Core' })
          .first();
        await manualCoreRow.waitFor({ state: 'visible', timeout: 10_000 });
        const manualCoreId = (await manualCoreRow.getAttribute('data-testid'))!.replace('core-row-', '');

        await manualCoreRow.getByTestId(`core-update-btn-${manualCoreId}`).click();
        const coreUpdateModal = page.getByTestId('z66-core-update-modal');
        await coreUpdateModal.waitFor({ state: 'visible', timeout: 10_000 });
        await page.getByTestId('core-status-select').selectOption('VENDOR_CREDITED');
        await coreUpdateModal.getByLabel('Vendor Credit Memo #').fill('VCM-E2E-901');
        await page.getByTestId('core-update-save-btn').click();
        await coreUpdateModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(page.getByTestId('warranty-hub-notice'), /Updated core return ledger/);
        await waitForTextMatch(manualCoreRow, /VENDOR CREDITED/);

        // 4. RMA Tab: verify seeded RMA claim, create & reconcile a new RMA claim
        await page.getByTestId('warranties-tab-rmas').click();
        const seededRmaCard = page.getByTestId(`rma-card-${v121Demo.rmaClaimId}`);
        await waitForTextMatch(seededRmaCard, /RMA-2026-0412/);
        await waitForTextMatch(seededRmaCard, /Bosch High-Pressure Fuel Pump/);
        await waitForTextMatch(seededRmaCard, /Credit Pending/);

        await page.getByTestId('new-rma-claim-btn').click();
        const rmaCreateModal = page.getByTestId('z66-rma-create-modal');
        await rmaCreateModal.waitFor({ state: 'visible', timeout: 10_000 });
        await rmaCreateModal.getByLabel('Part SKU').fill('WP-E2E-44');
        await rmaCreateModal.getByLabel('Part Description').fill('E2E Defective Water Pump');
        await rmaCreateModal.getByLabel('Parts Claim ($)').fill('160.00');
        await rmaCreateModal.getByLabel('Warranty Labor Claim ($)').fill('140.00');
        await rmaCreateModal
          .getByLabel('Failure / Defect Reason')
          .fill('Weep hole coolant seepage after 40 miles');
        await page.getByTestId('rma-create-save-btn').click();
        await rmaCreateModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('warranty-hub-notice'),
          /Submitted defective RMA \/ warranty labor claim/,
        );

        const newRmaCard = page
          .locator('[data-testid^="rma-card-"]')
          .filter({ hasText: 'E2E Defective Water Pump' })
          .first();
        await newRmaCard.waitFor({ state: 'visible', timeout: 10_000 });
        const newRmaId = (await newRmaCard.getAttribute('data-testid'))!.replace('rma-card-', '');

        await page.getByTestId(`rma-update-btn-${newRmaId}`).click();
        const rmaUpdateModal = page.getByTestId('z66-rma-update-modal');
        await rmaUpdateModal.waitFor({ state: 'visible', timeout: 10_000 });
        await rmaUpdateModal.getByLabel('RMA Status').selectOption('CREDITED');
        await rmaUpdateModal.getByLabel('Vendor Credit Memo #').fill('RMA-VCM-77');
        await rmaUpdateModal.getByRole('button', { name: /Save Reconciliation/i }).click();
        await rmaUpdateModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(page.getByTestId('warranty-hub-notice'), /Reconciled RMA vendor credit/);
        await waitForTextMatch(newRmaCard, /Credited/);
        await waitForTextMatch(newRmaCard, /100\.0%/);

        // 5. Extended Warranty & Split Billing Tab: verify seeded claim, capture Dark screenshots, post WARRANTY_ESC split pay & verify persistence across reload
        await page.getByTestId('warranties-tab-claims').click();
        const splitCard = page.getByTestId('z66-warranty-split-card').first();
        await waitForTextMatch(splitCard, /Assurant Vehicle Care/);
        await waitForTextMatch(splitCard, /AVC-9941820/);
        await waitForTextMatch(splitCard, /CLM-2026-7710/);
        await waitForTextMatch(splitCard, /\$1,185\.04/);
        await waitForTextMatch(splitCard, /\$185\.00/);
        await waitForTextMatch(splitCard, /Due \$1,370\.04/);

        // Switch to Dark (underlift) & capture Z66-warranty-hub-splitpay-dark-1440.png
        await setTheme(page, 'underlift');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z66-warranty-hub-splitpay-dark-1440.png'),
          fullPage: true,
        });

        // Open Split Pay Modal & capture Z66-closeup-splitpay-math-dark.png
        await page.getByTestId(`post-warranty-split-pay-btn-${v121Demo.warrantyClaimId}`).click();
        const splitModal = page.getByTestId('z66-warranty-split-pay-modal');
        await splitModal.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(splitModal, /\$1,370\.04/);
        await waitForTextMatch(splitModal, /\$1,185\.04/);
        await waitForTextMatch(splitModal, /\$185\.00/);
        await page.waitForTimeout(160);
        await saveLocatorCloseup(splitModal, SCREENSHOT_DIR, 'Z66-closeup-splitpay-math-dark.png');

        // Confirm WARRANTY_ESC split payment & verify balance updates + persists across reload
        await page.getByTestId('warranty-split-pay-confirm-btn').click();
        await splitModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('warranty-hub-notice'),
          /Warranty split payment recorded/i,
        );
        await waitForTextMatch(splitCard, /Split Paid/);
        await waitForTextMatch(splitCard, /Due \$0\.00/);

        // Reload and verify persistence
        await page.goto(`${webUrl}/counter/warranties?tab=warranties`, {
          waitUntil: 'networkidle',
        });
        await setTheme(page, 'daylight');
        const reloadedSplitCard = page.getByTestId('z66-warranty-split-card').first();
        await waitForTextMatch(reloadedSplitCard, /Split Paid/);
        await waitForTextMatch(reloadedSplitCard, /Due \$0\.00/);
        await waitForTextMatch(page.getByTestId('z66-warranty-hub'), /0 awaiting warranty split payment/);

        // 6. Sublets Tab: verify seeded sublet, test <20% GP floor warning, create & sync Sublet to editable RO #1001
        await page.getByTestId('warranties-tab-sublets').click();
        const seededSubletCard = page.getByTestId(`sublet-card-${v121Demo.subletWorkOrderId}`);
        await waitForTextMatch(seededSubletCard, /SUB-2026-019/);
        await waitForTextMatch(seededSubletCard, /GP 42\.4%/);
        await waitForTextMatch(seededSubletCard, /Synced to RO/);

        await page.getByTestId('new-sublet-btn').click();
        const subletModal = page.getByTestId('z66-sublet-modal');
        await subletModal.waitFor({ state: 'visible', timeout: 10_000 });
        await subletModal.getByLabel('Repair Order').selectOption(seed.fiftyLineRoId);
        await subletModal.getByLabel('Sublet Category').selectOption('ADAS_CALIBRATION');
        await subletModal.getByLabel('Work Description').fill('E2E Front Radar ADAS Calibration');
        await subletModal.getByLabel('Vendor Cost ($)').fill('120.00');
        await subletModal.getByLabel('Customer Price ($)').fill('140.00');
        await waitForTextMatch(subletModal, /GP: 14\.3%/);
        await waitForTextMatch(subletModal, /Below 20\.0% Advisory GP Floor/);
        await page.getByTestId('sublet-save-btn').click();
        await subletModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(page.getByTestId('warranty-hub-notice'), /Sublet work order created/);

        const newSubletCard = page
          .locator('[data-testid^="sublet-card-"]')
          .filter({ hasText: 'E2E Front Radar ADAS Calibration' })
          .first();
        await newSubletCard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(newSubletCard, /GP 14\.3%/);
        const newSubletId = (await newSubletCard.getAttribute('data-testid'))!.replace(
          'sublet-card-',
          '',
        );

        // Capture 7th PNG showing Sublet GP% floor warning & healthy GP% comparison
        const subletSection = page.locator('section').filter({ has: newSubletCard }).first();
        await saveLocatorCloseup(subletSection, SCREENSHOT_DIR, 'Z66-closeup-sublet-gp-light.png');

        // Sync new sublet to editable RO #1001
        await page.getByTestId(`sublet-sync-ro-btn-${newSubletId}`).click();
        await waitForTextMatch(
          page.getByTestId('warranty-hub-notice'),
          /Synced SUB-.* onto RO #1001/,
        );
        await waitForTextMatch(newSubletCard, /Synced to RO/);

        // 7. Verify /counter/ro/[id] renders z66-ro-warranty-sublet-summary on editable RO #1001 AND seeded Warranty/Sublet Demo RO
        await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}`, {
          waitUntil: 'networkidle',
        });
        const editableRoSummary = page.getByTestId('z66-ro-warranty-sublet-summary');
        await editableRoSummary.waitFor({ state: 'visible', timeout: 15_000 });
        await waitForTextMatch(editableRoSummary, /E2E Front Radar ADAS Calibration/);
        await waitForTextMatch(editableRoSummary, /14\.3%/);

        await page.goto(`${webUrl}/counter/ro/${v121Demo.roId}`, {
          waitUntil: 'networkidle',
        });
        const demoRoSummary = page.getByTestId('z66-ro-warranty-sublet-summary');
        await demoRoSummary.waitFor({ state: 'visible', timeout: 15_000 });
        await waitForTextMatch(demoRoSummary, /Assurant Vehicle Care/);
        await waitForTextMatch(demoRoSummary, /Split Paid/);
        await waitForTextMatch(demoRoSummary, /SUB-2026-019/);
        await waitForTextMatch(demoRoSummary, /42\.4%/);
        await waitForTextMatch(demoRoSummary, /Core: Overdue/);
        await waitForTextMatch(demoRoSummary, /RMA-2026-0412/);

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await demoRoSummary.scrollIntoViewIfNeeded();
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z66-warranty-ro-inline-light-1440.png'),
          fullPage: true,
        });

        await sweepViewportsAndThemes(page, '/counter/ro/[id] (z66 summary)');

        // 8. Verify all 7 Z66 screenshots exist on disk
        for (const file of [
          'Z66-warranty-hub-cores-light-1440.png',
          'Z66-warranty-hub-splitpay-dark-1440.png',
          'Z66-warranty-ro-inline-light-1440.png',
          'Z66-warranty-hub-mobile-344.png',
          'Z66-closeup-splitpay-math-dark.png',
          'Z66-closeup-core-aging-light.png',
          'Z66-closeup-sublet-gp-light.png',
        ]) {
          expect(existsSync(join(SCREENSHOT_DIR, file)), `Missing screenshot ${file}`).toBe(true);
        }
      } finally {
        await ctx.close();
      }
    },
    240_000,
  );
});
