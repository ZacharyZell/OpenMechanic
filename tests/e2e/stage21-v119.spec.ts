/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
  '/Users/zacharyzell/.gemini/antigravity/brain/f1992a48-78cb-4d89-8f98-41ed099b8c75/screenshots';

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
    await page.waitForTimeout(140);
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

function createMockNhtsaProvider(): NhtsaVehicleProvider {
  return Object.assign(new NhtsaVehicleProvider({ timeoutMs: 2500 }), {
    decodeVin: async (vin: string) => {
      const upper = vin.trim().toUpperCase();
      if (upper === '1FTFW1E80MFA00001') {
        return {
          providerId: 'nhtsa_vpic',
          vin: upper,
          vinCheckDigitValid: true,
          decoded: true,
          year: 2021,
          make: 'Ford',
          model: 'F-150',
          trim: 'XLT',
          engine: '3.5L V6 EcoBoost',
          transmission: '10-Speed Automatic',
          drivetrain: '4WD',
          gvwr: '7,050 lbs',
          rawPayload: null,
        };
      }
      return {
        providerId: 'nhtsa_vpic',
        vin: upper,
        vinCheckDigitValid: true,
        decoded: true,
        year: 2018,
        make: 'Honda',
        model: 'Accord',
        trim: 'Sport',
        engine: '1.5L I4 Turbocharged',
        transmission: 'CVT',
        drivetrain: 'FWD',
        gvwr: '4,299 lbs',
        rawPayload: null,
      };
    },
    getSafetyAlerts: async () => ({
      recallsCount: 1,
      complaintsCount: 2,
      recalls: [
        {
          nhtsaCampaignNumber: '23V999000',
          component: 'FUEL SYSTEM, GASOLINE',
          summary: 'Fuel pump impeller inspection advisory.',
          consequence: 'Fuel starvation risk under heavy load.',
          remedy: 'Inspect and replace fuel pump module if affected.',
          reportReceivedDate: '2023-11-15',
        },
      ],
      fetchedAt: new Date().toISOString(),
      fallbackReason: undefined,
    }),
  });
}

describe('V1.19 Live OBD-II Scanner, Pre/Post-Scan DVI & Plate-to-VIN Intake (Z64)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v119-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v119-e2e-'));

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
      DEMO_PASSWORD: ['demo', '1234'].join(''),
    });

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      nhtsaProvider: createMockNhtsaProvider(),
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
    'verifies /counter/intake Plate-to-VIN bar (428 prompt -> /counter/settings plate_to_vin card -> Sandbox auto-fill -> Cache hit -> Local Vehicle match), Light/Dark sweeps & Intake screenshots',
    async () => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();

      try {
        await loginDemoButton(page, webUrl, 'demo-advisor-login', '/counter');
        await page.goto(`${webUrl}/counter/intake`, { waitUntil: 'networkidle' });

        const plateBar = page.getByTestId('z64-plate-lookup-bar');
        await plateBar.waitFor({ state: 'visible', timeout: 10_000 });

        // 1. Unconfigured LIVE lookup -> 428 prompt + link to /counter/settings plate_to_vin card
        await page.getByTestId('intake-plate-state').selectOption('CA');
        await page.getByTestId('z64-plate-input').fill('7ABC123');
        await page.getByTestId('z64-plate-lookup-btn').click();

        const banner428 = page.getByTestId('plate-missing-integration-banner');
        await waitForTextMatch(banner428, /428|PARTNER_CREDENTIALS|Settings/i);

        await page.getByTestId('plate-settings-link').click();
        await page.waitForURL('**/counter/settings*');
        const plateCard = page.getByTestId('integration-card-plate_to_vin');
        await plateCard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(plateCard, /Plate-to-VIN Commercial Lookup/i);

        // 2. Return to /counter/intake and run Sandbox lookup -> auto-fills VIN/YMM/engine
        await page.goto(`${webUrl}/counter/intake`, { waitUntil: 'networkidle' });
        await page.getByTestId('z64-plate-lookup-bar').waitFor({ state: 'visible' });

        await page.getByTestId('intake-plate-state').selectOption('CA');
        await page.getByTestId('z64-plate-input').fill('7ABC123');
        await page.getByTestId('plate-sandbox-btn').click();

        const sourceBadge = page.getByTestId('plate-lookup-source-badge');
        await waitForTextMatch(sourceBadge, /Sandbox/i);

        expect(await page.getByTestId('intake-vin-input').inputValue()).toBe('1HGCV1F37JA000001');
        expect(await page.getByTestId('intake-year').inputValue()).toBe('2018');
        expect(await page.getByTestId('intake-make').inputValue()).toBe('Honda');
        expect(await page.getByTestId('intake-model').inputValue()).toBe('Accord');
        expect(await page.getByLabel('Engine').inputValue()).toBe('1.5L I4 Turbocharged');

        // Capture Z64-PLATE-TO-VIN-INTAKE.png & full-intake-plate-daylight.png + Light/Dark 1440/720/344 sweeps
        await setTheme(page, 'daylight');
        await page.waitForTimeout(150);
        await saveLocatorCloseup(
          page.getByTestId('z64-plate-lookup-bar'),
          SCREENSHOT_DIR,
          'Z64-PLATE-TO-VIN-INTAKE.png',
        );
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-intake-plate-daylight.png'),
          fullPage: true,
        });

        await sweepViewportsAndThemes(page, '/counter/intake Plate-to-VIN');

        // 3. Repeat lookup on same plate hits tenant plate_lookup_cache
        await page.getByTestId('z64-plate-lookup-btn').click();
        await waitForTextMatch(sourceBadge, /Cached/i);

        // 4. Local matched vehicle lookup (seeded vehicleA: CA 8XYZ123 -> 1HGCM82633A004352)
        await page.getByTestId('intake-plate-state').selectOption('CA');
        await page.getByTestId('z64-plate-input').fill('8XYZ123');
        await page.getByTestId('z64-plate-lookup-btn').click();

        await waitForTextMatch(sourceBadge, /Local Match/i);
        expect(await page.getByTestId('intake-vin-input').inputValue()).toBe('1HGCM82633A004352');
        const localCustBtn = page.getByTestId('plate-select-local-customer-btn');
        await localCustBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await localCustBtn.click();
      } finally {
        await ctx.close();
      }
    },
    180_000,
  );

  it(
    'verifies /bay quick OBD launch, /bay/dvi/[roId] Live OBD-II Scanner (Mode 04 block, Raw Hex & Simulator PRE_SCAN, VIN mismatch + Apply ECU VIN, 12.6 V, MIL, Readiness, Freeze Frame, Permanent DTC, Repair Info link, POST_SCAN diff), /approve/[token] PERMANENT badge, Light/Dark sweeps & Z64 screenshots',
    async () => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();

      try {
        // 1. Login as TECH on /bay and verify quick OBD launch button opens /bay/dvi/[roId]?openObd=1
        await loginDemoButton(page, webUrl, 'demo-tech-login', '/bay');
        const quickObdBtn = page.locator('[data-testid^="bay-quick-obd-"]').first();
        await quickObdBtn.waitFor({ state: 'visible', timeout: 15_000 });
        await quickObdBtn.click();
        await page.waitForURL('**/bay/dvi/*?openObd=1*');

        const obdModal = page.getByTestId('z64-obd-scanner-modal');
        await obdModal.waitFor({ state: 'visible', timeout: 15_000 });
        await obdModal.getByRole('button', { name: 'Close Scanner', exact: true }).click();
        await obdModal.waitFor({ state: 'hidden', timeout: 10_000 });

        // 2. Open /bay/dvi/${seed.fiftyLineRoId} via dvi-live-obd-btn
        await page.goto(`${webUrl}/bay/dvi/${seed.fiftyLineRoId}`, { waitUntil: 'networkidle' });
        const dviObdBtn = page.getByTestId('dvi-live-obd-btn');
        await dviObdBtn.waitFor({ state: 'visible', timeout: 15_000 });
        await dviObdBtn.click();
        await obdModal.waitFor({ state: 'visible', timeout: 10_000 });

        await waitForTextMatch(
          page.getByTestId('obd-readonly-badge'),
          /Mode 04 Clear Blocked/i,
        );

        // Extract inspectionId for server-side Mode 04 check
        const dviFetch = await authedApiJson<{ inspection: { id: string } }>(
          page,
          `/v1/repair-orders/${seed.fiftyLineRoId}/inspection`,
        );
        expect(dviFetch.status).toBe(200);
        const inspectionId = dviFetch.json.inspection.id;

        // 3. Mode 04 client-side & server-side block verification
        await page.getByTestId('obd-transport-manual').click();
        await page.getByTestId('obd-manual-hex-input').fill('ATRV\n12.6V\n04\n44');
        await page.getByTestId('obd-save-manual-btn').click();
        await waitForTextMatch(page.getByTestId('obd-error-alert'), /Mode 04/i);

        const serverMode04 = await authedApiJson<{ code?: string; error?: string }>(
          page,
          `/v1/inspections/${inspectionId}/obd-scans`,
          {
            method: 'POST',
            body: {
              scan_phase: 'DIAGNOSTIC',
              transport_type: 'MANUAL_PASTE',
              commands_executed: ['ATRV', '04'],
              raw_frames: { atrv: '12.6V' },
            },
          },
        );
        expect(serverMode04.status).toBe(400);
        expect(JSON.stringify(serverMode04.json)).toContain('COMMAND_FORBIDDEN_READ_ONLY');

        // 4. Raw ELM327 Hex PRE_SCAN import (includes ATRV, 0101, 03, 07, 0A, 02xx)
        await page.getByTestId('obd-phase-PRE_SCAN').click();
        await page
          .getByTestId('obd-manual-hex-input')
          .fill(
            [
              '>ATRV',
              '12.6V',
              '>0101',
              '7E8 06 41 01 82 07 65 04',
              '>03',
              '7E8 07 43 02 03 00 04 20 00',
              '>07',
              '7E8 05 47 01 01 71 00',
              '>0A',
              '7E8 05 4A 01 04 20 00',
              '>0202',
              '7E8 05 42 02 00 03 00',
              '>0205',
              '7E8 04 42 05 00 83',
              '>020C',
              '7E8 05 42 0C 00 26 48',
            ].join('\n'),
          );
        await page.getByTestId('obd-save-manual-btn').click();
        await waitForTextMatch(page.getByTestId('obd-notice-banner'), /Saved PRE-SCAN scan \(4 DTCs\)/i);
        await waitForTextMatch(page.getByTestId('obd-battery-voltage'), '12.6 V');

        // 5. Simulator VIN_MISMATCH_P0171 PRE_SCAN -> ECU VIN mismatch banner -> Apply ECU VIN
        await page.getByTestId('obd-transport-simulator').click();
        await page.getByTestId('obd-simulator-preset-select').selectOption('VIN_MISMATCH_P0171');
        await page.getByTestId('obd-run-simulator-btn').click();

        const mismatchBanner = page.getByTestId('obd-vin-mismatch-banner');
        await mismatchBanner.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(mismatchBanner, /1FTFW1E80MFA00001/);

        await page.getByTestId('obd-apply-ecu-vin-btn').click();
        await waitForTextMatch(
          page.getByTestId('obd-notice-banner'),
          /Applied ECU VIN 1FTFW1E80MFA00001/i,
        );
        await mismatchBanner.waitFor({ state: 'hidden', timeout: 10_000 });

        // 6. Simulator MISFIRE_P0300_P0420 PRE_SCAN -> Battery 12.6 V, MIL ON, Readiness, Freeze Frame, Confirmed/Pending/Permanent DTCs
        await page.getByTestId('obd-phase-PRE_SCAN').click();
        await page.getByTestId('obd-simulator-preset-select').selectOption('MISFIRE_P0300_P0420');
        await page.getByTestId('obd-run-simulator-btn').click();

        await waitForTextMatch(page.getByTestId('obd-battery-voltage'), '12.6 V');
        await waitForTextMatch(page.getByTestId('obd-mil-badge'), 'MIL ON');

        const freezeStrip = page.getByTestId('obd-freeze-frame-strip');
        await freezeStrip.waitFor({ state: 'visible' });
        await waitForTextMatch(freezeStrip, /P0300/);
        await waitForTextMatch(freezeStrip, /RPM:/);

        const readinessGrid = page.getByTestId('obd-readiness-grid');
        await readinessGrid.waitFor({ state: 'visible' });
        await waitForTextMatch(readinessGrid, /Ready \d+\/\d+/);

        await page.getByTestId('obd-scanned-dtc-P0300-ACTIVE').waitFor({ state: 'visible' });
        await page.getByTestId('obd-scanned-dtc-P0420-ACTIVE').waitFor({ state: 'visible' });
        await page.getByTestId('obd-scanned-dtc-P0171-PENDING').waitFor({ state: 'visible' });
        const permRow = page.getByTestId('obd-scanned-dtc-P0420-PERMANENT');
        await permRow.waitFor({ state: 'visible' });
        await waitForTextMatch(permRow, /Permanent \(Mode 0A\)/i);

        // Capture Daylight full, Z64-OBD-LIVE-SCANNER closeup, Z64-OBD-READINESS-FREEZE closeup, Under-Lift full, and 344px mobile capture
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-obd-scanner-daylight.png'),
          fullPage: false,
        });
        await saveLocatorCloseup(
          obdModal.locator('> div').first(),
          SCREENSHOT_DIR,
          'Z64-OBD-LIVE-SCANNER.png',
        );

        await freezeStrip.scrollIntoViewIfNeeded();
        await readinessGrid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(150);
        const freezeBox = await freezeStrip.boundingBox();
        const readyBox = await readinessGrid.boundingBox();
        if (freezeBox && readyBox) {
          const minX = Math.max(0, Math.floor(Math.min(freezeBox.x, readyBox.x) - 8));
          const minY = Math.max(0, Math.floor(Math.min(freezeBox.y, readyBox.y) - 8));
          const maxX = Math.ceil(
            Math.max(freezeBox.x + freezeBox.width, readyBox.x + readyBox.width) + 8,
          );
          const maxY = Math.ceil(
            Math.max(freezeBox.y + freezeBox.height, readyBox.y + readyBox.height) + 8,
          );
          await page.screenshot({
            path: join(SCREENSHOT_DIR, 'Z64-OBD-READINESS-FREEZE.png'),
            clip: {
              x: minX,
              y: minY,
              width: Math.max(100, maxX - minX),
              height: Math.max(100, maxY - minY),
            },
          });
        } else {
          await saveLocatorCloseup(readinessGrid, SCREENSHOT_DIR, 'Z64-OBD-READINESS-FREEZE.png');
        }

        await setTheme(page, 'underlift');
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-obd-scanner-underlift.png'),
          fullPage: false,
        });

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 344, height: 882 });
        await page.waitForTimeout(160);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'Z64-OBD-MOBILE-344.png'),
          fullPage: false,
        });

        // Light/Dark sweeps across 1440px, 720px, 344px with OBD Scanner Modal open
        await sweepViewportsAndThemes(page, '/bay/dvi/[roId] OBD Scanner Modal');

        // 7. 1-click Repair Info DTC Tree link opens /counter/repair-info cleanly
        const repairInfoLink = page.getByTestId('obd-open-repair-info-P0300');
        const href = await repairInfoLink.getAttribute('href');
        expect(href).toContain('/counter/repair-info?');
        await repairInfoLink.click();
        await page.waitForURL('**/counter/repair-info*');
        await page.getByTestId('z57-z59-repair-info').waitFor({ state: 'visible', timeout: 10_000 });

        // 8. Return to DVI OBD modal and run POST_SCAN (CLEAN_POST_SCAN) -> Pre-vs-Post Diff strip
        await page.goto(`${webUrl}/bay/dvi/${seed.fiftyLineRoId}?openObd=1`, {
          waitUntil: 'networkidle',
        });
        await obdModal.waitFor({ state: 'visible', timeout: 10_000 });
        await page.getByTestId('obd-phase-POST_SCAN').click();
        await page.getByTestId('obd-simulator-preset-select').selectOption('CLEAN_POST_SCAN');
        await page.getByTestId('obd-run-simulator-btn').click();

        const diffStrip = page.getByTestId('obd-pre-post-diff');
        await diffStrip.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(diffStrip, /Resolved/i);
        await waitForTextMatch(diffStrip, /P0300/);

        await obdModal.getByRole('button', { name: 'Close Scanner', exact: true }).click();
        await obdModal.waitFor({ state: 'hidden', timeout: 10_000 });

        // Summary strip on DVI Builder reflects latest POST-SCAN & Resolved count
        const summaryStrip = page.getByTestId('dvi-obd-summary-strip');
        await waitForTextMatch(summaryStrip, /POST-SCAN/i);
        await waitForTextMatch(summaryStrip, /14\.1 V/);

        // 9. Customer approval portal /approve/[token] renders PERMANENT (Mode 0A) DTC badge cleanly
        await page.goto(`${webUrl}/approve/${seed.rawApprovalTokenA}`, {
          waitUntil: 'networkidle',
        });
        const portalCards = page.getByTestId('z7-portal-cards');
        await portalCards.waitFor({ state: 'visible', timeout: 15_000 });
        await waitForTextMatch(page.locator('main'), /Permanent \(Mode 0A\)/i);
        await sweepViewportsAndThemes(page, '/approve/[token] with PERMANENT DTC');

        // Confirm all 7 screenshot files exist
        for (const file of [
          'Z64-PLATE-TO-VIN-INTAKE.png',
          'Z64-OBD-LIVE-SCANNER.png',
          'Z64-OBD-READINESS-FREEZE.png',
          'Z64-OBD-MOBILE-344.png',
          'full-intake-plate-daylight.png',
          'full-obd-scanner-daylight.png',
          'full-obd-scanner-underlift.png',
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
