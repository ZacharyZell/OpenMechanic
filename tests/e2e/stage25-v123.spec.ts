/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  seedV123MultiShopDemo,
  type SeedResult,
  type SeedV123MultiShopDemoResult,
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
      const hubAxe = await new AxeBuilder({ page })
        .include('[data-testid="z68-enterprise-hub"]')
        .analyze();
      expect(
        hubAxe.violations,
        `${routeLabel} ${vp.name} [${theme}] z68-enterprise-hub axe violations: ${JSON.stringify(hubAxe.violations, null, 2)}`,
      ).toHaveLength(0);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, 'daylight');
}

describe('V1.23 Multi-Location Owner Rollup & Inter-Shop Parts Transfers (Z68)', () => {
  let pgDataDir = '';
  let mediaDir = '';
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let v123: SeedV123MultiShopDemoResult;
  let apiApp: Awaited<ReturnType<typeof buildApp>>['app'];
  let webProc: ChildProcess | null = null;
  let proxyClose: (() => Promise<void>) | null = null;
  let browser: Browser;

  let apiUrl = '';
  let webUrl = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v123-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v123-e2e-'));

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
    v123 = await seedV123MultiShopDemo(adminPool, seed);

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
    'verifies TECH RBAC restriction (hidden nav-enterprise & z68-enterprise-forbidden), Owner /counter/enterprise rollup (KPI ribbon, Genuine Motors & Petaluma Branch comparison, 30D/90D/YTD toggles, CSV export, zero Org B leak), atomic inter-shop transfer workflows (TRF-2026-001 + New Transfer Approve -> Ship -> Receive with DB stock conservation), Light/Dark Axe & 0px overflow sweeps across 1440/720/344px, and all 6 Z68 screenshots',
    async () => {
      // ====================================================================
      // PART 1: TECH Role RBAC Verification (nav-enterprise hidden + 403 card)
      // ====================================================================
      const techCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const techPage = await techCtx.newPage();

      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');
        expect(await techPage.getByTestId('nav-enterprise').count()).toBe(0);

        await techPage.goto(`${webUrl}/counter/enterprise`, { waitUntil: 'networkidle' });
        const forbiddenCard = techPage.getByTestId('z68-enterprise-forbidden');
        await forbiddenCard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(forbiddenCard, /403 Access Restricted/);
        await waitForTextMatch(forbiddenCard, /TECH/);
        expect(await techPage.getByTestId('nav-enterprise').count()).toBe(0);
      } finally {
        await techCtx.close();
      }

      // ====================================================================
      // PART 2: Multi-Shop Owner on Org A (/counter/enterprise)
      // ====================================================================
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
        acceptDownloads: true,
      });
      const page = await ownerCtx.newPage();

      try {
        await loginDemoButton(page, webUrl, 'demo-owner-login', '/counter');

        const navEnterprise = page.getByTestId('nav-enterprise');
        await navEnterprise.waitFor({ state: 'visible', timeout: 10_000 });
        await navEnterprise.click();
        await page.waitForURL('**/counter/enterprise');

        const hubRoot = page.getByTestId('z68-enterprise-hub');
        await hubRoot.waitFor({ state: 'visible', timeout: 15_000 });

        // Verify KPI Ribbon & Side-by-Side Shop Comparison (Genuine Motors + Petaluma Branch ONLY)
        const kpiRibbon = page.getByTestId('z68-kpi-ribbon');
        await kpiRibbon.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(kpiRibbon, /Consolidated Revenue/i);
        await waitForTextMatch(kpiRibbon, /Average Repair Order|Avg Ticket/i);
        await waitForTextMatch(kpiRibbon, /Gross Profit %/i);
        await waitForTextMatch(kpiRibbon, /Effective Labor Rate/i);
        await waitForTextMatch(kpiRibbon, /Tech Efficiency %/i);
        await waitForTextMatch(kpiRibbon, /Stockroom & Open WIP/i);
        await waitForTextMatch(kpiRibbon, /\$[0-9,]+\.\d{2}/);

        const comparison = page.getByTestId('z68-shop-comparison');
        await comparison.waitFor({ state: 'visible', timeout: 10_000 });
        const shopACard = page.getByTestId(`enterprise-shop-card-${seed.shopAId}`);
        const shopA2Card = page.getByTestId(`enterprise-shop-card-${v123.shopA2Id}`);
        await waitForTextMatch(shopACard, /Genuine Motors/);
        await waitForTextMatch(shopA2Card, /Petaluma Branch/);

        // Ensure zero Org B / Hudson Valley Motors leakage
        const hubText = await hubRoot.innerText();
        expect(hubText).not.toContain('Hudson Valley Motors');
        expect(await page.getByTestId(`enterprise-shop-card-${seed.shopBId}`).count()).toBe(0);

        // Verify seeded TRF-2026-001 visible
        const trf001Card = page.getByTestId('enterprise-transfer-card-TRF-2026-001');
        await trf001Card.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('transfer-status-badge-TRF-2026-001'),
          /Requested/i,
        );

        // Test Period Toggles: 90D -> YTD -> 30D
        for (const period of ['90D', 'YTD', '30D'] as const) {
          const rollupPromise = page.waitForResponse(
            (res) =>
              res.url().includes('/api/v1/enterprise/rollup') &&
              !res.url().includes('format=csv') &&
              res.request().method() === 'GET',
          );
          await page.getByTestId(`enterprise-period-${period}`).click();
          const res = await rollupPromise;
          expect(res.status()).toBe(200);
        }

        // Test CSV Export download
        const csvPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/enterprise/rollup') &&
            res.url().includes('format=csv') &&
            res.request().method() === 'GET',
        );
        const downloadPromise = page.waitForEvent('download');
        await page.getByTestId('enterprise-export-csv-btn').click();
        const [csvRes, download] = await Promise.all([csvPromise, downloadPromise]);
        expect(csvRes.status()).toBe(200);
        expect(download.suggestedFilename()).toMatch(
          /^openmechanic-enterprise-rollup-30d\.csv$/,
        );
        const csvPath = await download.path();
        expect(csvPath).toBeTruthy();
        const csvBody = readFileSync(csvPath!, 'utf8');
        expect(csvBody).toContain('Genuine Motors');
        expect(csvBody).toContain('Petaluma Branch');
        expect(csvBody).not.toContain('Hudson Valley Motors');

        // Capture Z68-enterprise-rollup-light-1440.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z68-enterprise-rollup-light-1440.png'),
          fullPage: true,
        });

        // Capture Z68-enterprise-rollup-dark-1440.png & Z68-closeup-kpi-benchmark-dark.png
        await setTheme(page, 'underlift');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z68-enterprise-rollup-dark-1440.png'),
          fullPage: true,
        });

        await kpiRibbon.scrollIntoViewIfNeeded();
        await page.waitForTimeout(120);
        const kpiBox = await kpiRibbon.boundingBox();
        const benchBox = await comparison.boundingBox();
        if (kpiBox && benchBox) {
          const x = Math.max(0, Math.floor(Math.min(kpiBox.x, benchBox.x) - 8));
          const y = Math.max(0, Math.floor(kpiBox.y - 8));
          const maxRight = Math.max(kpiBox.x + kpiBox.width, benchBox.x + benchBox.width) + 8;
          const maxBottom = benchBox.y + benchBox.height + 8;
          await page.screenshot({
            path: join(SCREENSHOT_DIR, 'Z68-closeup-kpi-benchmark-dark.png'),
            clip: {
              x,
              y,
              width: Math.ceil(maxRight - x),
              height: Math.ceil(maxBottom - y),
            },
          });
        } else {
          await saveLocatorCloseup(
            page.getByTestId('z68-shop-benchmark'),
            SCREENSHOT_DIR,
            'Z68-closeup-kpi-benchmark-dark.png',
          );
        }

        // Capture Z68-enterprise-mobile-344.png
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 344, height: 882 });
        await page.waitForTimeout(180);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z68-enterprise-mobile-344.png'),
          fullPage: false,
        });

        // Full Light/Dark Axe & 0px horizontal overflow sweeps across 1440px, 720px, 344px
        await sweepViewportsAndThemes(page, '/counter/enterprise (initial)');

        // ==================================================================
        // PART 3: Inter-Shop Transfers & Stock Conservation Proof
        // ==================================================================
        const getStockQty = async (shopId: string, sku: string): Promise<number> => {
          const q = await adminPool.query<{ qty_on_hand: string }>(
            `SELECT qty_on_hand::text FROM public.inventory_items WHERE shop_id = $1 AND sku = $2 LIMIT 1`,
            [shopId, sku],
          );
          return q.rows[0] ? Number(q.rows[0].qty_on_hand) : 0;
        };

        const rotorABefore = await getStockQty(seed.shopAId, 'ACD-18A2802');
        const rotorA2Before = await getStockQty(v123.shopA2Id, 'ACD-18A2802');
        const padABefore = await getStockQty(seed.shopAId, 'ACD-17D1363CH');
        const padA2Before = await getStockQty(v123.shopA2Id, 'ACD-17D1363CH');

        // 3A. Drive seeded TRF-2026-001 (2x ACD-18A2802) through Approve -> Ship -> Receive
        await page.getByTestId(`transfer-approve-btn-${v123.transferId}`).click();
        await waitForTextMatch(
          page.getByTestId('transfer-status-badge-TRF-2026-001'),
          /Approved/i,
        );

        await page.getByTestId(`transfer-ship-btn-${v123.transferId}`).click();
        await waitForTextMatch(
          page.getByTestId('transfer-status-badge-TRF-2026-001'),
          /In Transit/i,
        );

        // Capture Z68-closeup-transfer-flow-light.png while TRF-2026-001 is In Transit (or showing action bar)
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await saveLocatorCloseup(
          trf001Card,
          SCREENSHOT_DIR,
          'Z68-closeup-transfer-flow-light.png',
        );

        await page.getByTestId(`transfer-receive-btn-${v123.transferId}`).click();
        await waitForTextMatch(
          page.getByTestId('transfer-status-badge-TRF-2026-001'),
          /Received/i,
        );

        // 3B. Create a new transfer via + New Transfer modal (2x ACD-17D1363CH, Shop A -> Petaluma Branch)
        await page.getByTestId('enterprise-new-transfer-btn').click();
        const createModal = page.getByTestId('create-transfer-modal');
        await createModal.waitFor({ state: 'visible', timeout: 10_000 });

        await createModal.getByTestId('transfer-from-shop-select').selectOption(seed.shopAId);
        await createModal.getByTestId('transfer-to-shop-select').selectOption(v123.shopA2Id);

        // Wait for source stock options to load and pick ACD-17D1363CH
        const skuSelect = createModal.getByTestId('transfer-line-sku-select-0');
        await waitForTextMatch(skuSelect, /ACD-17D1363CH/);
        const padOptionVal = await skuSelect
          .locator('option', { hasText: 'ACD-17D1363CH' })
          .first()
          .getAttribute('value');
        expect(padOptionVal).toBeTruthy();
        await skuSelect.selectOption(padOptionVal!);

        await createModal.getByTestId('transfer-line-qty-input-0').fill('2');
        await createModal
          .getByTestId('transfer-notes-input')
          .fill('E2E Z68 inter-shop pad restock');

        const createResPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/enterprise/transfers') &&
            res.request().method() === 'POST',
        );
        await createModal.getByTestId('submit-create-transfer-btn').click();
        const createRes = await createResPromise;
        expect(createRes.status()).toBe(201);
        const createdTransfer = (
          (await createRes.json()) as { transfer: { id: string; transfer_number: string } }
        ).transfer;
        await createModal.waitFor({ state: 'hidden', timeout: 10_000 });

        const newTrfCard = page.getByTestId(
          `enterprise-transfer-card-${createdTransfer.transfer_number}`,
        );
        await newTrfCard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId(`transfer-status-badge-${createdTransfer.transfer_number}`),
          /Requested/i,
        );

        // Approve -> Ship -> Receive the newly created transfer
        await page.getByTestId(`transfer-approve-btn-${createdTransfer.id}`).click();
        await waitForTextMatch(
          page.getByTestId(`transfer-status-badge-${createdTransfer.transfer_number}`),
          /Approved/i,
        );

        await page.getByTestId(`transfer-ship-btn-${createdTransfer.id}`).click();
        await waitForTextMatch(
          page.getByTestId(`transfer-status-badge-${createdTransfer.transfer_number}`),
          /In Transit/i,
        );

        await page.getByTestId(`transfer-receive-btn-${createdTransfer.id}`).click();
        await waitForTextMatch(
          page.getByTestId(`transfer-status-badge-${createdTransfer.transfer_number}`),
          /Received/i,
        );

        // Capture Z68-enterprise-transfers-light-1440.png showing transfers section in daylight
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByTestId('z68-transfers-section').scrollIntoViewIfNeeded();
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z68-enterprise-transfers-light-1440.png'),
          fullPage: true,
        });

        // Verify inventory conservation in PostgreSQL across Shop A -> Petaluma Branch
        const rotorAAfter = await getStockQty(seed.shopAId, 'ACD-18A2802');
        const rotorA2After = await getStockQty(v123.shopA2Id, 'ACD-18A2802');
        expect(rotorAAfter).toBe(rotorABefore - 2);
        expect(rotorA2After).toBe(rotorA2Before + 2);
        expect(rotorAAfter + rotorA2After).toBe(rotorABefore + rotorA2Before);

        const padAAfter = await getStockQty(seed.shopAId, 'ACD-17D1363CH');
        const padA2After = await getStockQty(v123.shopA2Id, 'ACD-17D1363CH');
        expect(padAAfter).toBe(padABefore - 2);
        expect(padA2After).toBe(padA2Before + 2);
        expect(padAAfter + padA2After).toBe(padABefore + padA2Before);

        const movCounts = await adminPool.query<{ movement_type: string; cnt: string }>(
          `SELECT movement_type, COUNT(*)::text AS cnt
           FROM public.inventory_movements
           WHERE movement_type IN ('TRANSFER_OUT', 'TRANSFER_IN')
             AND shop_id = ANY($1::uuid[])
           GROUP BY movement_type`,
          [[seed.shopAId, v123.shopA2Id]],
        );
        const movMap = new Map(movCounts.rows.map((r) => [r.movement_type, Number(r.cnt)]));
        expect(movMap.get('TRANSFER_OUT')).toBeGreaterThanOrEqual(2);
        expect(movMap.get('TRANSFER_IN')).toBeGreaterThanOrEqual(2);

        // Verify all 6 Z68 screenshots exist on disk
        for (const file of [
          'Z68-enterprise-rollup-light-1440.png',
          'Z68-enterprise-rollup-dark-1440.png',
          'Z68-enterprise-transfers-light-1440.png',
          'Z68-enterprise-mobile-344.png',
          'Z68-closeup-kpi-benchmark-dark.png',
          'Z68-closeup-transfer-flow-light.png',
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
