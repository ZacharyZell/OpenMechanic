/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedObjectiveCatalogs,
  seedTwoShops,
  seedV113DemoExtras,
  seedV114DemoExtras,
  seedV114RepairCatalogs,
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
  DEFAULT_SCREENSHOT_DIR as SCREENSHOT_DIR,
  assertNoOverflowAndZeroContrastViolations,
  getEphemeralPort,
  resolvePgBin,
  saveLocatorCloseup,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

async function loginRole(
  page: Page,
  webUrl: string,
  roleTestId: 'demo-owner-login' | 'demo-advisor-login' | 'demo-tech-login',
  expectedUrlPart: string,
): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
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

describe('V1.14 ALLDATA Repair Info Software Engine (Z57 Wiring, Z58 SOPs/Torque/FSM, Z59 DTC Trees/Confirmed Fixes)', () => {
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
  let openRoId = '';
  let manualId = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v114-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v114-e2e-'));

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
    await seedV114RepairCatalogs(adminPool);
    await seedV114DemoExtras(adminPool, seed);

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
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            Results: [
              {
                Make: 'HONDA',
                Model: 'Accord',
                ModelYear: '2019',
                Trim: 'EX-L',
                DisplacementL: '1.5',
                EngineCylinders: '4',
                FuelTypePrimary: 'Gasoline',
              },
            ],
            results: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      nhtsaProvider: deterministicNhtsa,
      complaintsFetcher: async () => [],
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
        // Ignore shutdown races during test teardown
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('Z57: renders InteractiveWiringViewer with zoom/pan/wire highlight/pinout drawer, blocks malicious SVG XSS (422 UNSAFE_SVG_CONTENT), and passes Light/Dark sweeps', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');

      // Seed open RO and a tenant-isolated Shop A FSM manual for Z58/Z59 tests
      const roRes = await authedApiJson<{ repair_order: { id: string } }>(
        page,
        '/v1/repair-orders',
        {
          method: 'POST',
          body: {
            customer_id: seed.customerAId,
            vehicle_id: seed.vehicleAId,
            odometer_in: 64600,
            concern_summary: 'Check Engine P0420 & Front Brake Inspection V1.14',
          },
        },
      );
      expect(roRes.status).toBe(201);
      openRoId = roRes.json.repair_order.id;

      const manualRes = await authedApiJson<{ manual: { id: string } }>(page, '/v1/manuals', {
        method: 'POST',
        body: {
          title: '2019 Accord Brake & Sensor Torque FSM',
          make: 'Honda',
          model_year_range: '2018-2022',
          content_text: [
            'WARNING: Support vehicle securely on rated jack stands before removing road wheels.',
            'Special Tool: Calibrated 1/2-inch Torque Wrench, Caliper Piston Retractor',
            '1. Clean caliper anchor mounting bosses and inspect rubber boots.',
            'Caliper Anchor Bracket Bolt: 85 ft-lb',
            'Wheel Lug Nut Torque: 80 ft-lb',
            '2. Torque bolts sequentially and verify smooth rotor spin.',
          ].join('\n'),
        },
      });
      expect(manualRes.status).toBe(201);
      manualId = manualRes.json.manual.id;

      // Navigate via CounterShell nav-repair-info (expand More Shop Tools in Simple mode)
      const moreTools = page.getByTestId('sidebar-more-tools-toggle');
      if (await moreTools.isVisible() && (await moreTools.getAttribute('aria-expanded')) === 'false') {
        await moreTools.click();
      }
      await page.getByTestId('nav-repair-info').click();
      await page.waitForURL('**/counter/repair-info');
      await page.getByTestId('z57-z59-repair-info').waitFor({ state: 'visible' });
      await page.getByTestId('z57-wiring-panel').waitFor({ state: 'visible' });

      // Select built-in OBD-II J1962 DLC diagram & verify interactive controls
      const dlcCard = page
        .locator('[data-testid^="wiring-diagram-item-"]')
        .filter({ hasText: 'OBD-II J1962 16-Pin DLC' });
      await dlcCard.click();
      const viewer = page.getByTestId('z57-interactive-wiring-viewer');
      await viewer.waitFor({ state: 'visible' });

      // Zoom in -> verify zoom level increases, then reset/fit
      const initialZoom = await page.getByTestId('wiring-zoom-level').innerText();
      await page.getByTestId('wiring-zoom-in-btn').click();
      const zoomedText = await page.getByTestId('wiring-zoom-level').innerText();
      expect(zoomedText).not.toBe(initialZoom);
      await page.getByTestId('wiring-zoom-reset-btn').click();

      // Click legend pill W_CAN_HIGH -> highlights circuit & renders pinout banner
      await page.getByTestId('wiring-legend-pill-W_CAN_HIGH').click();
      await waitForTextMatch(page.getByTestId('wiring-active-pin-banner'), /HS-CAN High|2\.5V/i);
      await page.getByTestId('wiring-pinout-row-6').waitFor({ state: 'visible' });
      await page.getByTestId('wiring-print-btn').waitFor({ state: 'visible' });

      // Capture Z57 cropped close-up + Daylight & Under-Lift full screenshots + responsive/axe sweep
      await saveLocatorCloseup(viewer, SCREENSHOT_DIR, 'Z57-WIRING-VIEWER.png');
      await sweepViewportsAndThemes(page, '/counter/repair-info (Z57 wiring)');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-repair-info-wiring-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-repair-info-wiring-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // Malicious SVG XSS upload MUST reject with 422 UNSAFE_SVG_CONTENT & never execute script
      await page.getByTestId('wiring-upload-open-btn').click();
      await page.getByTestId('wiring-upload-title-input').fill('Malicious XSS Diagram');
      await page
        .getByTestId('wiring-upload-svg-input')
        .fill('<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xssRan=true;</script></svg>');
      await page.getByTestId('wiring-upload-submit-btn').click();
      await waitForTextMatch(
        page.getByTestId('wiring-upload-error-banner'),
        /UNSAFE_SVG_CONTENT|script|blocked|unsafe/i,
      );
      expect(await page.evaluate(() => Boolean((window as unknown as { __xssRan?: boolean }).__xssRan))).toBe(
        false,
      );
      await page.keyboard.press('Escape');
    } finally {
      await context.close();
    }
  }, 120_000);

  it('Z58: tracks RO procedure steps & torque specs (In Spec / Out of Spec), persists across reload, and imports tenant FSM manual procedures', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');
      await page.goto(`${webUrl}/counter/repair-info?ro_id=${openRoId}&tab=procedures`, {
        waitUntil: 'networkidle',
      });
      const procPanel = page.getByTestId('z58-procedures-panel');
      await procPanel.waitFor({ state: 'visible' });

      // Select Disc Brake Pad & Rotor Replacement SOP
      const brakeProcBtn = page
        .locator('[data-testid^="procedure-item-"]')
        .filter({ hasText: 'Disc Brake Pad & Rotor Replacement' });
      await brakeProcBtn.click();
      await page.getByTestId('procedure-steps-list').waitFor({ state: 'visible' });
      await page.getByTestId('procedure-cautions-list').waitFor({ state: 'visible' });
      await page.getByTestId('procedure-special-tools').waitFor({ state: 'visible' });

      // Toggle steps 1 & 2, verify torque Out of Spec -> In Spec (85 ft-lb for Caliper Anchor Bracket Bolts)
      await page.getByTestId('procedure-step-toggle-1').check();
      await page.getByTestId('procedure-step-toggle-2').check();

      await page.getByTestId('torque-actual-input-0').fill('120');
      await waitForTextMatch(page.getByTestId('torque-spec-badge-0'), /Out of Spec/i);

      await page.getByTestId('torque-actual-input-0').fill('85');
      await waitForTextMatch(page.getByTestId('torque-spec-badge-0'), /In Spec/i);

      await page.getByTestId('procedure-save-progress-btn').click();
      await waitForTextMatch(page.getByTestId('procedure-progress-summary'), /2\s*\/\s*\d+/);

      // Capture Z58 cropped close-up + Daylight & Under-Lift full screenshots + responsive/axe sweep
      await saveLocatorCloseup(procPanel, SCREENSHOT_DIR, 'Z58-PROCEDURES-TORQUE.png');
      await sweepViewportsAndThemes(page, '/counter/repair-info (Z58 procedures)');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-repair-info-procedures-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-repair-info-procedures-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // Reload with ro_id & tab=procedures -> assert saved steps and 85 ft-lb In Spec persisted
      await page.reload({ waitUntil: 'networkidle' });
      await page
        .locator('[data-testid^="procedure-item-"]')
        .filter({ hasText: 'Disc Brake Pad & Rotor Replacement' })
        .click();
      await waitForTextMatch(page.getByTestId('torque-spec-badge-0'), /In Spec/i);
      expect(await page.getByTestId('procedure-step-toggle-1').isChecked()).toBe(true);
      expect(await page.getByTestId('procedure-step-toggle-2').isChecked()).toBe(true);
      expect(await page.getByTestId('torque-actual-input-0').inputValue()).toBe('85');

      // Import from uploaded Shop A FSM manual
      await page.getByTestId('fsm-import-open-btn').click();
      await page.getByTestId('fsm-import-manual-select').selectOption(manualId);
      await page.getByTestId('fsm-import-title-input').fill('Imported 2019 Accord Brake Torque SOP');
      await page.getByTestId('fsm-import-category-select').selectOption('BRAKES');
      await page.getByTestId('fsm-import-submit-btn').click();
      await waitForTextMatch(
        page.getByTestId('procedure-list'),
        'Imported 2019 Accord Brake Torque SOP',
      );
    } finally {
      await context.close();
    }
  }, 120_000);

  it('Z59: walks DTC diagnostic trees, adds Confirmed Fix to RO, verifies auto-harvest + zero cost leak + 428 LIVE/SANDBOX commercial hydration & bay/DVI deep links', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');
      await page.goto(`${webUrl}/counter/repair-info?ro_id=${openRoId}&tab=fixes`, {
        waitUntil: 'networkidle',
      });
      const fixesPanel = page.getByTestId('z59-fixes-panel');
      await fixesPanel.waitFor({ state: 'visible' });

      // Select & walk P0420 DTC decision tree to leaf conclusion, then reset
      const p0420Value = await page
        .getByTestId('dtc-tree-selector')
        .locator('option')
        .filter({ hasText: 'P0420' })
        .first()
        .getAttribute('value');
      if (p0420Value) {
        await page.getByTestId('dtc-tree-selector').selectOption(p0420Value);
      }
      await page.getByTestId('dtc-tree-node-card').waitFor({ state: 'visible' });
      await page.getByTestId('dtc-branch-fail-btn').click();
      await page.getByTestId('dtc-tree-conclusion-card').waitFor({ state: 'visible' });
      await page.getByTestId('dtc-branch-reset-btn').click();
      await page.getByTestId('dtc-tree-node-card').waitFor({ state: 'visible' });

      // Commercial Adapter Hydration: LIVE -> 428 banner; SANDBOX -> SANDBOX PREVIEW + results
      await page.getByTestId('commercial-provider-select').selectOption('motor_daas');
      await page.getByTestId('commercial-mode-select').selectOption('LIVE');
      await page.getByTestId('commercial-hydrate-btn').click();
      await page.getByTestId('commercial-428-banner').waitFor({ state: 'visible' });
      await waitForTextMatch(
        page.getByTestId('commercial-428-banner'),
        /Repair Data Account Required/i,
      );

      await page.getByTestId('commercial-mode-select').selectOption('SANDBOX');
      await page.getByTestId('commercial-sandbox-badge').waitFor({ state: 'visible' });
      await page.getByTestId('commercial-hydrate-btn').click();
      await page.getByTestId('commercial-results-list').waitFor({ state: 'visible' });

      // Capture Z59 cropped close-up + Daylight & Under-Lift full screenshots + responsive/axe sweep
      await saveLocatorCloseup(fixesPanel, SCREENSHOT_DIR, 'Z59-DTC-CONFIRMED-FIXES.png');
      await sweepViewportsAndThemes(page, '/counter/repair-info (Z59 fixes)');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-repair-info-fixes-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-repair-info-fixes-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // 1-Click Add Confirmed Fix to RO Estimate -> verify job & deep link back on /counter/ro/[id]
      const addFixBtn = page.locator('[data-testid^="confirmed-fix-add-to-ro-btn-"]').first();
      await addFixBtn.click();
      await page.getByTestId('confirmed-fix-added-banner').waitFor({ state: 'visible' });

      await page.goto(`${webUrl}/counter/ro/${openRoId}`, { waitUntil: 'networkidle' });
      await page.getByTestId('ro-repair-info-link').waitFor({ state: 'visible' });
      await waitForTextMatch(page.locator('body'), /Catalytic Converter|Intake Air Duct|Ignition/i);

      // Verify automatic confirmed-fix harvesting on finalized RO with active P0171 DTC
      const harvestRoRes = await authedApiJson<{ repair_order: { id: string } }>(
        page,
        '/v1/repair-orders',
        {
          method: 'POST',
          body: {
            customer_id: seed.customerAId,
            vehicle_id: seed.vehicleAId,
            odometer_in: 64700,
            concern_summary: 'Auto-harvest P0171 lean condition verified fix',
          },
        },
      );
      expect(harvestRoRes.status).toBe(201);
      const harvestRoId = harvestRoRes.json.repair_order.id;

      const hJobRes = await authedApiJson<{ job: { id: string } }>(
        page,
        `/v1/repair-orders/${harvestRoId}/jobs`,
        { method: 'POST', body: { title: 'Replace MAF O-Ring & Purge Hose' } },
      );
      const hJobId = hJobRes.json.job.id;
      await authedApiJson(page, `/v1/repair-orders/${harvestRoId}/line-items`, {
        method: 'POST',
        body: {
          job_id: hJobId,
          line_type: 'REPAIR_LABOR',
          description: 'MAF hose replacement',
          qty: 1,
          billed_hours: 1.0,
          labor_rate_cents: 18500,
        },
      });
      await authedApiJson(page, `/v1/repair-orders/${harvestRoId}/line-items`, {
        method: 'POST',
        body: {
          job_id: hJobId,
          line_type: 'PART',
          description: 'Silicone Purge Vacuum Hose',
          sku: 'VAC-HOSE-01',
          qty: 1,
          unit_cost_cents: 1200,
          unit_price_cents: 2900,
          core_cost_cents: 500,
        },
      });
      const dviCreate = await authedApiJson<{ inspection?: { id: string }; id?: string }>(
        page,
        `/v1/repair-orders/${harvestRoId}/inspection`,
        {
          method: 'POST',
          body: { template_name: 'Quick Check' },
        },
      );
      expect(dviCreate.status).toBe(201);
      const inspectionId = dviCreate.json.inspection?.id ?? dviCreate.json.id ?? '';
      expect(inspectionId).toBeTruthy();

      const dtcCreate = await authedApiJson<{ dtc: { code: string } }>(
        page,
        `/v1/inspections/${inspectionId}/dtcs`,
        {
          method: 'POST',
          body: { code: 'P0171', description: 'System Too Lean (Bank 1)', status: 'ACTIVE' },
        },
      );
      expect(dtcCreate.status).toBe(201);
      const hRev = await authedApiJson<{ revision: { id: string } }>(
        page,
        `/v1/repair-orders/${harvestRoId}/revisions`,
        { method: 'POST', body: { revision_reason: 'Estimate', send_method: 'IN_PERSON' } },
      );
      await authedApiJson(page, `/v1/repair-orders/${harvestRoId}/authorizations`, {
        method: 'POST',
        body: {
          ro_revision_id: hRev.json.revision.id,
          channel: 'IN_PERSON_SIGN',
          authorizer_name: 'Elena Vance',
          authorizer_contact: '+14155550199',
          authorized_job_ids: [hJobId],
          declined_job_ids: [],
        },
      });
      const finRes = await authedApiJson<{ invoice: { id: string } }>(
        page,
        `/v1/repair-orders/${harvestRoId}/finalize-invoice`,
        { method: 'POST', body: { odometer_out: 64705 } },
      );
      expect(finRes.status).toBe(201);

      const harvestedCheck = await authedApiJson<{
        items: Array<{
          source_ro_id: string | null;
          dtc_code: string;
          verified_parts_jsonb: Array<Record<string, unknown>>;
        }>;
      }>(page, '/v1/repair-info/confirmed-fixes?dtc_code=P0171');
      expect(harvestedCheck.status).toBe(200);
      const harvestedRow = harvestedCheck.json.items.find((i) => i.source_ro_id === harvestRoId);
      expect(harvestedRow).toBeTruthy();
      expect(harvestedRow!.verified_parts_jsonb[0]).not.toHaveProperty('unit_cost_cents');
      expect(harvestedRow!.verified_parts_jsonb[0]).not.toHaveProperty('core_cost_cents');
      expect(harvestedRow!.verified_parts_jsonb[0]?.['unit_price_cents']).toBe(2900);

      // Verify /counter/ro/[id] Repair Info deep link navigates into /counter/repair-info with ro_id
      await page.getByTestId('ro-repair-info-link').click();
      await page.waitForURL(`**/counter/repair-info?ro_id=${openRoId}*`);
      await page.getByTestId('z57-z59-repair-info').waitFor({ state: 'visible' });

      // Tech /bay and /bay/dvi/[roId] deep links (fresh context for TECH session)
      const techContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const techPage = await techContext.newPage();
        await loginRole(techPage, webUrl, 'demo-tech-login', '/bay');

        // Bay Repair Info modal -> bay-open-repair-info-engine deep link
        await techPage.getByRole('button', { name: 'Repair Info' }).first().click();
        await techPage.getByTestId('bay-open-repair-info-engine').waitFor({ state: 'visible' });
        await techPage.getByTestId('bay-open-repair-info-engine').click();
        await techPage.waitForURL('**/counter/repair-info*');
        await techPage.getByTestId('z57-z59-repair-info').waitFor({ state: 'visible' });

        // Bay DVI DTC row deep link -> dtc-repair-info-P0420
        await techPage.goto(`${webUrl}/bay/dvi/${openRoId}`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('dtc-code-input').fill('P0420');
        await techPage.getByTestId('dtc-description-input').fill('Catalyst Efficiency Below Threshold');
        await techPage.getByTestId('add-dtc-btn').click();
        await techPage.getByTestId('dtc-repair-info-P0420').waitFor({ state: 'visible' });
        await techPage.getByTestId('dtc-repair-info-P0420').click();
        await techPage.waitForURL(`**/counter/repair-info?ro_id=${openRoId}*dtc=P0420*`);
        await techPage.getByTestId('z59-fixes-panel').waitFor({ state: 'visible' });
      } finally {
        await techContext.close();
      }
    } finally {
      await context.close();
    }
  }, 120_000);
});
