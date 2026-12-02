/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import { createDbPool, runMigrations, seedTwoShops, type SeedResult } from '@openmechanic/db';
import type { Pool } from 'pg';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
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
let API_URL = '';
let WEB_URL = '';

async function saveLocatorCloseup(locator: Parameters<typeof saveCloseupToDir>[0], filename: string) {
  return saveCloseupToDir(locator, SCREENSHOT_DIR, filename);
}

/**
 * Generates a valid 64x64 solid-color RGBA PNG buffer without native canvas deps.
 */
function createTestPngBuffer(width = 64, height = 64): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 4);
    row[0] = 0;
    for (let x = 0; x < width; x += 1) {
      const idx = 1 + x * 4;
      row[idx] = 220;
      row[idx + 1] = 38;
      row[idx + 2] = 38;
      row[idx + 3] = 255;
    }
    rawRows.push(row);
  }
  const idat = deflateSync(Buffer.concat(rawRows));

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('Stage 2B / Stage 3 End-to-End, Accessibility & 1:1 Visual QA', () => {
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

  let createdRoId = '';
  let approvalPath = '';
  let rawPortalToken = '';
  let portalPayloadSnapshots: unknown[] = [];

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-e2e-'));

    const [pgPort, apiPort, nextPort, proxyPort] = await Promise.all([
      getEphemeralPort(),
      getEphemeralPort(),
      getEphemeralPort(),
      getEphemeralPort(),
    ]);
    API_URL = `http://127.0.0.1:${apiPort}`;
    WEB_URL = `http://127.0.0.1:${proxyPort}`;

    const initdbBin = resolvePgBin('initdb');
    const pgCtlBin = resolvePgBin('pg_ctl');

    execFileSync(
      initdbBin,
      ['-D', pgDataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'],
      { stdio: 'pipe' },
    );
    execFileSync(
      pgCtlBin,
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

    // Seed Shop A inventory items (including a core-bearing caliper) so Parts Lookup & PO tests work cleanly
    await adminPool.query(
      `INSERT INTO inventory_items (
         shop_id, sku, brand, description, bin_location, qty_on_hand, avg_cost_cents,
         default_retail_cents, default_core_cents
       ) VALUES
       ($1, 'BP-1942', 'Bosch', 'QuietCast Front Ceramic Brake Pads', 'A-12', '8.0000', 4200, 10500, 0),
       ($1, 'CAL-881', 'Cardone', 'Reman Front Brake Caliper', 'B-04', '2.0000', 6800, 14960, 3500)`,
      [seed.shopAId],
    );

    appPool = createDbPool(appUrl, { max: 8 });
    portalPool = createDbPool(portalUrl, { max: 4 });

    const apiConfig = loadConfig({
      NODE_ENV: 'development',
      PORT: String(apiPort),
      HOST: '127.0.0.1',
      DATABASE_URL: appUrl,
      PORTAL_DATABASE_URL: portalUrl,
      APP_ORIGIN: WEB_URL,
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
                  EngineCylinders: '4',
                  FuelTypePrimary: 'Gasoline',
                  DriveType: 'FWD',
                  TransmissionStyle: 'CVT',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                NHTSACampaignNumber: '23V858000',
                Component: 'FUEL SYSTEM, GASOLINE',
                Summary: 'Fuel pump impeller may deform under high heat.',
                Consequence: 'Engine stall while driving.',
                Remedy: 'Dealers will replace the fuel pump module free of charge.',
                ParkIt: false,
                ParkOutside: false,
              },
            ],
          }),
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
    await waitForHttpOk(`${API_URL}/v1/health`);

    // Launch production Next.js server + isolated front-door proxy
    webProc = spawn(
      'pnpm',
      ['--filter', '@openmechanic/web', 'exec', 'next', 'start', '-H', '127.0.0.1', '-p', String(nextPort)],
      {
        cwd: REPO_ROOT,
        detached: true,
        env: {
          ...process.env,
          API_INTERNAL_URL: API_URL,
          PORT: String(nextPort),
        },
        stdio: 'pipe',
      },
    );
    await waitForHttpOk(`http://127.0.0.1:${nextPort}/`, 45_000);

    const proxy = await startFrontDoorProxy({ proxyPort, apiPort, nextPort });
    proxyClose = proxy.close;
    await waitForHttpOk(`${WEB_URL}/`, 10_000);

    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  });

  afterAll(async () => {
    if (browser) {
      await Promise.race([browser.close().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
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
      await Promise.race([apiApp.close().catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
    }
    await Promise.allSettled([
      appPool?.end(),
      portalPool?.end(),
      adminPool?.end(),
    ]);
    if (pgDataDir) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', pgDataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore stop errors
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('executes full Counter -> Bay Timer & Offline DVI -> Customer Portal -> Parts PO/Core -> Invoice/Payment/Export E2E loop and captures all Gate 2 screenshots', async () => {
    // -----------------------------------------------------------------------
    // 1. Advisor Login + 30s Intake + Counter RO + Canned Job + BAR Block
    // -----------------------------------------------------------------------
    const advisorCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const advisorPage = await advisorCtx.newPage();

    try {
      await advisorPage.goto(`${WEB_URL}/`, { waitUntil: 'networkidle' });
      await advisorPage.getByTestId('demo-advisor-login').click();
      await advisorPage.waitForURL('**/counter');

      // Verify Dispatch Board loads seeded ROs
      await advisorPage.waitForSelector('text=Cars in Shop');

      // Navigate to 30-Second Intake via F9 or link
      await advisorPage.goto(`${WEB_URL}/counter/intake`, { waitUntil: 'networkidle' });
      await advisorPage.getByTestId('intake-vin-input').fill('1HGCM82633A004352');
      await advisorPage.getByTestId('vin-check-valid').waitFor({ state: 'visible' });
      await advisorPage.waitForSelector('text=23V858000');
      expect(await advisorPage.getByTestId('intake-make').inputValue()).toBe('HONDA');

      await advisorPage.getByTestId('intake-odometer').fill('68420');
      await advisorPage.getByTestId('intake-key-tag').fill('TAG-09');
      await advisorPage.getByTestId('intake-concern').fill('Grinding noise when braking');

      // Create a fresh customer Jane Doe
      await advisorPage.getByTestId('toggle-create-customer').click();
      await advisorPage.getByTestId('new-cust-first').fill('Jane');
      await advisorPage.getByTestId('new-cust-last').fill('Doe');
      await advisorPage.getByTestId('new-cust-phone').fill('+14155550199');

      await advisorPage.getByTestId('create-ro-submit').click();
      await advisorPage.waitForURL('**/counter/ro/**');
      createdRoId = advisorPage.url().split('/counter/ro/')[1]!.split('?')[0]!;
      expect(createdRoId).toMatch(/^[0-9a-f-]{36}$/i);

      // Apply Canned Job via `/` combobox
      await advisorPage.getByTestId('open-canned-job-picker').click();
      await advisorPage.getByTestId('canned-job-combobox').waitFor({ state: 'visible' });
      const firstCannedBtn = advisorPage
        .getByTestId('canned-job-combobox')
        .locator('button[data-testid^="canned-job-option-"]')
        .first();
      await firstCannedBtn.click();
      await advisorPage.waitForSelector('[data-testid^="ro-line-row-"]');

      // Add a Good / Better / Best option group via Counter session API so Customer Portal exercises option cards
      await advisorPage.evaluate(async (roId) => {
        const groupId = crypto.randomUUID();
        const goodRes = await fetch(`/api/v1/repair-orders/${roId}/jobs`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Standard Ceramic Brake Kit',
            customer_description: '12-month pads replacement',
            option_group_id: groupId,
            option_tier: 'GOOD',
          }),
        });
        const goodData = (await goodRes.json()) as { jobs: Array<{ id: string; option_tier: string }> };
        const goodJob = goodData.jobs.find((j) => j.option_tier === 'GOOD')!;
        await fetch(`/api/v1/repair-orders/${roId}/line-items`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            job_id: goodJob.id,
            line_type: 'PART',
            part_condition: 'NEW',
            description: 'Economy Brake Pad Set',
            unit_cost_cents: 3200,
            unit_price_cents: 8500,
            qty: 1,
          }),
        });

        const bestRes = await fetch(`/api/v1/repair-orders/${roId}/jobs`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'OEM Pads + Coated Rotors + Fluid Flush',
            customer_description: '36-month nationwide warranty',
            option_group_id: groupId,
            option_tier: 'BEST',
          }),
        });
        const bestData = (await bestRes.json()) as { jobs: Array<{ id: string; option_tier: string }> };
        const bestJob = bestData.jobs.find((j) => j.option_tier === 'BEST')!;
        await fetch(`/api/v1/repair-orders/${roId}/line-items`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            job_id: bestJob.id,
            line_type: 'PART',
            part_condition: 'OEM',
            description: 'OEM Ceramic Pads & Coated Rotors Kit',
            unit_cost_cents: 12000,
            unit_price_cents: 26500,
            qty: 1,
          }),
        });
      }, createdRoId);

      await advisorPage.reload({ waitUntil: 'networkidle' });
      await advisorPage.getByTestId('z1-gp-strip').waitFor({ state: 'visible' });

      // Verify BAR authorization block: transition INTAKE -> AWAITING_AUTH, then try AWAITING_AUTH -> IN_BAY without customer auth
      await advisorPage.getByTestId('ro-lane-select').selectOption('AWAITING_AUTH');
      await advisorPage.waitForTimeout(250);
      await advisorPage.getByTestId('ro-lane-select').selectOption('IN_BAY');
      await advisorPage.getByTestId('ro-error-banner').waitFor({ state: 'visible' });
      const barErrText = await advisorPage.getByTestId('ro-error-banner').innerText();
      expect(barErrText).toMatch(/without customer estimate authorization/i);
      await advisorPage.getByTestId('ro-error-banner').getByRole('button', { name: 'Dismiss' }).click();

      // Verify 5-field Teardown guard blocks Send Approval until field #5 is checked
      await advisorPage.getByTestId('bar-teardown-toggle').click();
      await advisorPage.getByTestId('bar-teardown-panel').waitFor({ state: 'visible' });
      expect(await advisorPage.getByTestId('send-customer-approval').isDisabled()).toBe(true);
      await advisorPage.getByTestId('bar-teardown-toggle').click(); // turn teardown back off for standard estimate
      await advisorPage.getByTestId('bar-teardown-panel').waitFor({ state: 'hidden' });

      // Create Revision v1 & extract magic approval link
      await advisorPage.getByTestId('send-customer-approval').click();
      await advisorPage.getByTestId('approval-share-modal').waitFor({ state: 'visible' });
      const magicUrl = await advisorPage.getByTestId('approval-magic-url').inputValue();
      const parsedMagic = new URL(magicUrl);
      approvalPath = parsedMagic.pathname;
      rawPortalToken = approvalPath.split('/approve/')[1]!;
      expect(rawPortalToken.length).toBeGreaterThan(20);
      await advisorPage.getByTestId('approval-share-modal').getByRole('button', { name: 'Done' }).click();

      // Capture Full-Window Light & Dark Counter RO screenshots + Z1-GP-STRIP & Z2-RO-GRID 1:1 close-ups
      await setTheme(advisorPage, 'daylight');
      await advisorPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-counter-daylight.png') });
      await saveLocatorCloseup(advisorPage.getByTestId('z1-gp-strip'), 'Z1-GP-STRIP.png');
      await saveLocatorCloseup(advisorPage.getByTestId('z2-ro-grid'), 'Z2-RO-GRID.png');

      await setTheme(advisorPage, 'underlift');
      await advisorPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-counter-underlift.png') });
      await setTheme(advisorPage, 'daylight');

      // ---------------------------------------------------------------------
      // 2. Bay Tech Workbench (Single-Active-Job Mutex) + Offline DVI Outbox
      // ---------------------------------------------------------------------
      const bayCtx = await browser.newContext({
        viewport: { width: 720, height: 1024 },
      });
      const bayPage = await bayCtx.newPage();

      try {
        await bayPage.goto(`${WEB_URL}/`, { waitUntil: 'networkidle' });
        await bayPage.getByTestId('demo-tech-login').click();
        await bayPage.waitForURL('**/bay');
        await bayPage.getByTestId('z6-timecard').waitFor({ state: 'visible' });

        // Test single-active-job mutex across two Switch Timer Here buttons
        const switchBtns = bayPage.locator('button[data-testid^="switch-timer-"]');
        await switchBtns.first().waitFor({ state: 'visible' });
        expect(await switchBtns.count()).toBeGreaterThanOrEqual(2);

        await switchBtns.nth(0).click();
        await bayPage.waitForSelector('text=JOB RUNNING');
        const firstActiveText = await bayPage.getByTestId('z6-timecard').innerText();
        expect(firstActiveText).toContain('JOB RUNNING');

        // Switch to second job -> atomically pauses first job
        await bayPage.locator('button[data-testid^="switch-timer-"]').first().click();
        await bayPage.waitForTimeout(250);
        expect(await bayPage.locator('text=Timer Running').count()).toBe(1);

        // Capture Z6-TIMECARD 1:1 close-up + full Bay Light/Dark screenshots
        await setTheme(bayPage, 'daylight');
        await bayPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-bay-daylight.png') });
        await saveLocatorCloseup(bayPage.getByTestId('z6-timecard'), 'Z6-TIMECARD.png');

        await setTheme(bayPage, 'underlift');
        await bayPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-bay-underlift.png') });
        await setTheme(bayPage, 'daylight');

        // Navigate to Mobile DVI Builder for createdRoId
        await bayPage.getByTestId(`open-dvi-${createdRoId}`).click();
        await bayPage.waitForURL(`**/bay/dvi/${createdRoId}`);
        await bayPage.getByTestId('z4-dvi-touch').waitFor({ state: 'visible' });

        // Measure touch target heights >= 48px (PASS/MONITOR/URGENT >= 56px) and gutters >= 12px
        const geometry = await bayPage.evaluate(() => {
          const passBtn = document.querySelector('[data-testid="dvi-condition-PASS"]')!;
          const monBtn = document.querySelector('[data-testid="dvi-condition-MONITOR"]')!;
          const urgBtn = document.querySelector('[data-testid="dvi-condition-URGENT"]')!;
          const r1 = passBtn.getBoundingClientRect();
          const r2 = monBtn.getBoundingClientRect();
          const r3 = urgBtn.getBoundingClientRect();
          const gap12 = r2.left - r1.right >= 12 || r2.top - r1.bottom >= 12;
          const gap23 = r3.left - r2.right >= 12 || r3.top - r2.bottom >= 12;
          return {
            passH: r1.height,
            monH: r2.height,
            urgH: r3.height,
            gap12,
            gap23,
            gutterPx: Math.max(r2.left - r1.right, r2.top - r1.bottom),
          };
        });
        expect(geometry.passH).toBeGreaterThanOrEqual(56);
        expect(geometry.monH).toBeGreaterThanOrEqual(56);
        expect(geometry.urgH).toBeGreaterThanOrEqual(56);
        expect(geometry.gap12).toBe(true);
        expect(geometry.gap23).toBe(true);
        expect(geometry.gutterPx).toBeGreaterThanOrEqual(12);

        // Mark point 1 URGENT + measurement chip + private tech note (must NEVER leak to Portal!)
        await bayPage.getByTestId('dvi-condition-URGENT').click();
        await bayPage.getByRole('button', { name: '2mm', exact: true }).click();
        const noteTextarea = bayPage.getByPlaceholder('Tap phrase chips, dictate, or type inspection findings...');
        await noteTextarea.fill('PRIVATE_TECH_NOTE_INTERNAL_ONLY: 2mm inner pad LF');
        await noteTextarea.blur();
        await bayPage.waitForTimeout(250);

        // Capture Z4-DVI-TOUCH 1:1 close-up while URGENT is active on point 1
        await saveLocatorCloseup(bayPage.getByTestId('z4-dvi-touch'), 'Z4-DVI-TOUCH.png');

        // Mark point 2 MONITOR and point 3 PASS so Customer Portal shows all 3 triage tiers
        const nextBtn = bayPage.getByRole('button', { name: /Next Unchecked/i });
        if ((await nextBtn.count()) > 0) {
          await nextBtn.click();
          await bayPage.getByTestId('dvi-condition-MONITOR').click();
          await bayPage.waitForTimeout(150);
          await nextBtn.click();
          await bayPage.getByTestId('dvi-condition-PASS').click();
          await bayPage.waitForTimeout(150);
          // Return to point 1 before capturing photo
          await bayPage.getByRole('button', { name: 'Prev Item' }).click();
          await bayPage.getByRole('button', { name: 'Prev Item' }).click();
        }

        // Switch Bay offline, capture & annotate photo -> verify IndexedDB outbox -> reconnect & sync!
        await bayCtx.setOffline(true);
        await bayPage.evaluate(() => window.dispatchEvent(new Event('offline')));
        await bayPage.waitForSelector('text=Offline Mode — Changes Saved Locally');

        const pngBuf = createTestPngBuffer(80, 60);
        await bayPage.getByTestId('dvi-media-file-input').setInputFiles({
          name: 'brake-pad-2mm.png',
          mimeType: 'image/png',
          buffer: pngBuf,
        });

        await bayPage.getByTestId('photo-annotator-overlay').waitFor({ state: 'visible' });
        const annotatorCanvas = bayPage.getByTestId('photo-annotator-overlay').locator('canvas');
        const box = await annotatorCanvas.boundingBox();
        if (box) {
          await bayPage.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
          await bayPage.mouse.down();
          await bayPage.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.65);
          await bayPage.mouse.up();
        }
        await bayPage.getByTestId('annotator-save-btn').click();
        await bayPage.getByTestId('photo-annotator-overlay').waitFor({ state: 'hidden' });

        // Open Outbox Drawer while offline and capture Z5-OFFLINE-OUTBOX 1:1 close-up
        await bayPage.waitForSelector('text=1 queued');
        await bayPage.getByTestId('outbox-trigger-btn').click();
        await bayPage.getByTestId('z5-offline-outbox').waitFor({ state: 'visible' });
        await bayPage.waitForSelector('text=Queued Offline');
        await saveLocatorCloseup(bayPage.getByTestId('z5-offline-outbox'), 'Z5-OFFLINE-OUTBOX.png');

        // Reconnect and verify Outbox flushes automatically to Synced!
        await bayCtx.setOffline(false);
        await bayPage.evaluate(() => window.dispatchEvent(new Event('online')));
        await bayPage.waitForSelector('text=Synced', { timeout: 15_000 });
        await bayPage.getByRole('button', { name: 'Close outbox drawer' }).click();

        // Submit DVI to Advisor
        await bayPage.getByTestId('submit-dvi-btn').click();
        await bayPage.getByTestId('confirm-submit-dvi-btn').click();
        await bayPage.waitForSelector('text=DVI submitted to Service Advisor');
      } finally {
        await bayCtx.close();
      }

      // ---------------------------------------------------------------------
      // 3. Zero-Login Customer Portal (/approve/:token) — Redaction + E-Sign
      // ---------------------------------------------------------------------
      const portalCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const portalPage = await portalCtx.newPage();

      portalPage.on('response', async (res) => {
        if (res.url().includes(`/v1/portal/${rawPortalToken}`) && res.request().method() === 'GET') {
          try {
            portalPayloadSnapshots.push(await res.json());
          } catch {
            // ignore non-json
          }
        }
      });

      try {
        // Verify expired/invalid token screen first
        await portalPage.goto(`${WEB_URL}/approve/invalid_tampered_token_xyz`, {
          waitUntil: 'networkidle',
        });
        await portalPage.getByTestId('portal-expired-screen').waitFor({ state: 'visible' });

        // Load real zero-login SSR portal link
        await portalPage.goto(`${WEB_URL}${approvalPath}`, { waitUntil: 'networkidle' });
        await portalPage.getByTestId('z7-portal-cards').waitFor({ state: 'visible' });

        // Fetch portal JSON directly AND inspect full SSR HTML/hydration props for zero leakage
        const directPortalRes = await fetch(`${API_URL}/v1/portal/${encodeURIComponent(rawPortalToken)}`);
        expect(directPortalRes.status).toBe(200);
        const portalJson = await directPortalRes.json();
        const rawJsonStr = JSON.stringify(portalJson);
        const ssrHtmlAndProps = await portalPage.content();
        const portalBodyText = await portalPage.locator('body').innerText();

        for (const forbidden of [
          'unit_cost_cents',
          'core_cost_cents',
          'vendor_id',
          'total_gp_percent',
          'parts_gp_percent',
          'tech_note',
          'PRIVATE_TECH_NOTE_INTERNAL_ONLY',
        ]) {
          expect(rawJsonStr, `Portal JSON leaked ${forbidden}`).not.toContain(forbidden);
          expect(ssrHtmlAndProps, `Portal SSR HTML/hydration leaked ${forbidden}`).not.toContain(
            forbidden,
          );
        }
        expect(portalBodyText).not.toContain('PRIVATE_TECH_NOTE_INTERNAL_ONLY');
        expect(portalBodyText).not.toContain('Total GP');

        // Select BEST option in Good/Better/Best group and verify sticky total updates
        const optionBtns = portalPage.locator('button[data-testid^="portal-option-"]');
        expect(await optionBtns.count()).toBeGreaterThanOrEqual(2);
        const totalBefore = await portalPage.getByTestId('portal-sticky-total').innerText();
        await optionBtns.last().click();
        const totalAfter = await portalPage.getByTestId('portal-sticky-total').innerText();
        expect(totalAfter).not.toBe(totalBefore);

        // Capture full Portal Light & Dark screenshots + Z7-PORTAL-CARDS 1:1 close-up
        await setTheme(portalPage, 'daylight');
        await portalPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-daylight.png') });
        await saveLocatorCloseup(portalPage.getByTestId('z7-portal-cards'), 'Z7-PORTAL-CARDS.png');

        await setTheme(portalPage, 'underlift');
        await portalPage.screenshot({ path: join(SCREENSHOT_DIR, 'full-portal-underlift.png') });
        await setTheme(portalPage, 'daylight');

        // Open BAR Authorization & Signature Sheet
        await portalPage.getByTestId('portal-review-authorize-btn').click();
        await portalPage.getByTestId('z8-portal-sign').waitFor({ state: 'visible' });
        await portalPage.getByTestId('portal-old-parts-checkbox').check();

        // Draw thumb signature on canvas
        const sigCanvas = portalPage.getByTestId('portal-signature-canvas');
        const sigBox = await sigCanvas.boundingBox();
        expect(sigBox).not.toBeNull();
        await portalPage.mouse.move(sigBox!.x + 30, sigBox!.y + sigBox!.height * 0.5);
        await portalPage.mouse.down();
        await portalPage.mouse.move(sigBox!.x + 140, sigBox!.y + sigBox!.height * 0.3);
        await portalPage.mouse.move(sigBox!.x + 220, sigBox!.y + sigBox!.height * 0.7);
        await portalPage.mouse.up();

        await portalPage.getByTestId('portal-authorizer-name').fill('Jane Doe');
        await portalPage.getByTestId('portal-consent-checkbox').check();

        // Capture Z8-PORTAL-SIGN 1:1 close-up before submitting
        await saveLocatorCloseup(portalPage.getByTestId('z8-portal-sign'), 'Z8-PORTAL-SIGN.png');

        await portalPage.getByTestId('portal-authorize-submit-btn').click();
        await portalPage.getByTestId('portal-authorized-confirmation').waitFor({ state: 'visible' });
      } finally {
        await portalCtx.close();
      }

      // ---------------------------------------------------------------------
      // 4. Counter RO Verified AUTHORIZED + BAR v2 Overrun Lock + Z3-BAR-LOCK
      // ---------------------------------------------------------------------
      await advisorPage.reload({ waitUntil: 'networkidle' });
      await advisorPage.getByTestId('z3-bar-lock').waitFor({ state: 'visible' });
      expect(await advisorPage.getByTestId('z3-bar-lock').innerText()).toContain('Authorized v1 Locked');

      // Add a supplemental line item ($45.00 shop consumable) to trigger CA_BAR $0 overrun lock
      await advisorPage.locator('button[data-testid^="add-line-btn-"]').first().click();
      const quickAddForm = advisorPage.getByTestId('z2-ro-grid').locator('form').last();
      await quickAddForm.locator('select').selectOption('SHOP_SUPPLY');
      await quickAddForm.locator('input[placeholder*="Caliper"]').fill('Brake Cleaner & Hardware Kit');
      await quickAddForm.locator('input[placeholder="Auto"]').fill('45.00');
      await quickAddForm.getByRole('button', { name: 'Add', exact: true }).click();

      await advisorPage.waitForSelector('text=Pending Revision v2');
      await saveLocatorCloseup(advisorPage.getByTestId('z3-bar-lock'), 'Z3-BAR-LOCK.png');

      // Confirm BAR $0 overrun blocks advancing to QC_ROAD_TEST until Revision v2 is authorized
      await advisorPage.getByTestId('ro-lane-select').selectOption('QC_ROAD_TEST');
      await advisorPage.getByTestId('ro-error-banner').waitFor({ state: 'visible' });
      expect(await advisorPage.getByTestId('ro-error-banner').innerText()).toMatch(
        /exceeds authorized ceiling|BAR|authorization/i,
      );
      await advisorPage.getByTestId('ro-error-banner').getByRole('button', { name: 'Dismiss' }).click();

      // Send Revision v2 & record phone/in-person authorization
      await advisorPage.getByTestId('send-customer-approval').click();
      await advisorPage.getByTestId('approval-share-modal').waitFor({ state: 'visible' });
      await advisorPage.getByTestId('approval-share-modal').getByRole('button', { name: 'Done' }).click();

      await advisorPage.getByTestId('toggle-manual-auth').click();
      await advisorPage.getByRole('button', { name: /Confirm Authorization/i }).click();
      await advisorPage.waitForSelector('text=Authorized v2 Locked');

      // ---------------------------------------------------------------------
      // 5. Parts Hub Idempotent PO Submit, Receive & Core Ledger (/counter/parts)
      // ---------------------------------------------------------------------
      // Create an RO-line-linked Draft PO (so receiving auto-generates per-unit core_returns)
      const linkedPoNumber = await advisorPage.evaluate(async (roId) => {
        const [roRes, venRes] = await Promise.all([
          fetch(`/api/v1/repair-orders/${roId}`, { credentials: 'include' }),
          fetch('/api/v1/vendors', { credentials: 'include' }),
        ]);
        const roJson = (await roRes.json()) as {
          line_items: Array<{ id: string; line_type: string; sku: string | null; description: string }>;
        };
        const venJson = (await venRes.json()) as { vendors: Array<{ id: string }> };
        const partLine = roJson.line_items.find((l) => l.line_type === 'PART') ?? roJson.line_items[0]!;
        const vendorId = venJson.vendors[0]!.id;
        const poRes = await fetch('/api/v1/purchase-orders', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            vendor_id: vendorId,
            ro_id: roId,
            lines: [
              {
                ro_line_item_id: partLine.id,
                sku: partLine.sku || 'CAL-881',
                brand: 'Cardone',
                description: 'Reman Front Brake Caliper (Core Linked)',
                qty_ordered: 1,
                unit_cost_cents: 6800,
                core_cost_cents: 3500,
              },
            ],
          }),
        });
        const poJson = (await poRes.json()) as { purchase_order: { po_number: string } };
        return poJson.purchase_order.po_number;
      }, createdRoId);

      await advisorPage.goto(`${WEB_URL}/counter/parts`, { waitUntil: 'networkidle' });
      await advisorPage.waitForSelector('text=CAL-881');

      // Stage CAL-881 via UI & idempotently submit PO
      await advisorPage.getByPlaceholder('Search inventory SKU, brand, description...').fill('CAL-881');
      await advisorPage.waitForTimeout(200);
      await advisorPage.getByRole('button', { name: 'Stage', exact: true }).first().click();
      await advisorPage.getByTestId('submit-staged-po').click();
      await advisorPage.waitForSelector('text=created and submitted idempotently');

      // Submit the RO-line-linked Draft PO in Open POs and receive it so Unit #1 core_return is created
      await advisorPage.getByTestId('parts-tab-open_pos').click();
      const linkedRow = advisorPage.locator('tr', { hasText: linkedPoNumber });
      await linkedRow.getByRole('button', { name: 'Submit PO', exact: true }).click();
      await linkedRow.getByRole('button', { name: 'Receive Shipment →' }).waitFor({ state: 'visible' });
      await linkedRow.getByRole('button', { name: 'Receive Shipment →' }).click();
      await advisorPage.getByTestId('confirm-receive-po').waitFor({ state: 'visible' });
      await advisorPage.getByTestId('confirm-receive-po').click();
      await advisorPage.waitForSelector('text=Receiving processed');

      await advisorPage.getByTestId('parts-tab-cores').click();
      await advisorPage.waitForSelector('text=Unit #1');

      // ---------------------------------------------------------------------
      // 6. Finalize Invoice (odometer_out enforced) + Split-Tender + Free Exports
      // ---------------------------------------------------------------------
      await advisorPage.goto(`${WEB_URL}/counter/ro/${createdRoId}`, { waitUntil: 'networkidle' });
      await advisorPage.getByTestId('open-finalize-invoice').click();
      await advisorPage.getByTestId('finalize-invoice-modal').waitFor({ state: 'visible' });

      // Clear odometer_out to prove CA_BAR mandatory odometer_out enforcement
      await advisorPage.getByTestId('finalize-odometer-out').fill('');
      await advisorPage.getByTestId('confirm-finalize-invoice').click();
      await advisorPage.waitForSelector('text=Odometer Out is mandatory');

      // Enter odometer_out and finalize
      await advisorPage.getByTestId('finalize-odometer-out').fill('68425');
      await advisorPage.getByTestId('confirm-finalize-invoice').click();
      await advisorPage.getByTestId('invoice-balance-due').waitFor({ state: 'visible' });
      await advisorPage.waitForLoadState('networkidle');
      await advisorPage.waitForTimeout(300);

      // Split-tender payment 1: $50.00 CASH
      await advisorPage.getByTestId('payment-provider-select').selectOption('CASH');
      await advisorPage.getByTestId('payment-amount-input').fill('50.00');
      await advisorPage.getByTestId('record-payment-submit').click();
      await advisorPage.waitForSelector('text=PARTIALLY_PAID');

      // Split-tender payment 2: remaining balance via External Card Terminal
      await advisorPage.getByTestId('payment-provider-select').selectOption('MANUAL_TERMINAL');
      await advisorPage.getByTestId('record-payment-submit').click();
      await advisorPage.waitForSelector('text=Invoice Paid in Full');

      // Verify free CSV, QuickBooks IIF, and JSON Backup exports return 200 with valid content
      const exportsCheck = await advisorPage.evaluate(async () => {
        const [csvRes, iifRes, jsonRes] = await Promise.all([
          fetch('/api/v1/exports/accounting.csv', { credentials: 'include' }),
          fetch('/api/v1/exports/accounting.iif', { credentials: 'include' }),
          fetch('/api/v1/exports/shop-backup.json', { credentials: 'include' }),
        ]);
        return {
          csvStatus: csvRes.status,
          csvBody: await csvRes.text(),
          iifStatus: iifRes.status,
          iifBody: await iifRes.text(),
          jsonStatus: jsonRes.status,
          jsonBody: await jsonRes.text(),
        };
      });

      expect(exportsCheck.csvStatus).toBe(200);
      expect(exportsCheck.csvBody).toContain('record_type,doc_number,ro_number');
      expect(exportsCheck.csvBody).toContain('INVOICE,1001');
      expect(exportsCheck.csvBody).toContain('CASH/CASH');
      expect(exportsCheck.csvBody).toContain('MANUAL_TERMINAL/CARD');
      expect(exportsCheck.iifStatus).toBe(200);
      expect(exportsCheck.iifBody).toContain('!TRNS');
      expect(exportsCheck.iifBody).toContain('!ENDTRNS');
      expect(exportsCheck.jsonStatus).toBe(200);
      expect(JSON.parse(exportsCheck.jsonBody)).toHaveProperty('invoices');
    } finally {
      await advisorCtx.close();
    }
  });

  it('passes Dual-Theme (Daylight & Under-Lift) Responsive & axe-core color-contrast sweep across VP-NARROW, VP-MOBILE, VP-TABLET, and VP-DESKTOP', async () => {
    expect(createdRoId).not.toBe('');
    expect(approvalPath).not.toBe('');

    const matrix: Array<{
      name: string;
      viewport: { width: number; height: number };
      loginAs: 'advisor' | 'tech' | 'portal';
      path: string;
      checkTouchGeometry?: boolean;
    }> = [
      {
        name: 'VP-DESKTOP Counter Dispatch',
        viewport: { width: 1440, height: 900 },
        loginAs: 'advisor',
        path: '/counter',
      },
      {
        name: 'VP-DESKTOP Counter RO Builder',
        viewport: { width: 1440, height: 900 },
        loginAs: 'advisor',
        path: `/counter/ro/${createdRoId}`,
      },
      {
        name: 'VP-TABLET Bay Workbench',
        viewport: { width: 720, height: 1024 },
        loginAs: 'tech',
        path: '/bay',
        checkTouchGeometry: true,
      },
      {
        name: 'VP-TABLET Bay DVI',
        viewport: { width: 720, height: 1024 },
        loginAs: 'tech',
        path: `/bay/dvi/${createdRoId}`,
        checkTouchGeometry: true,
      },
      {
        name: 'VP-MOBILE Bay Workbench',
        viewport: { width: 390, height: 844 },
        loginAs: 'tech',
        path: '/bay',
        checkTouchGeometry: true,
      },
      {
        name: 'VP-NARROW Bay Workbench',
        viewport: { width: 344, height: 882 },
        loginAs: 'tech',
        path: '/bay',
        checkTouchGeometry: true,
      },
      {
        name: 'VP-MOBILE Customer Portal',
        viewport: { width: 390, height: 844 },
        loginAs: 'portal',
        path: approvalPath,
      },
      {
        name: 'VP-NARROW Customer Portal',
        viewport: { width: 344, height: 882 },
        loginAs: 'portal',
        path: approvalPath,
      },
    ];

    for (const cell of matrix) {
      const ctx: BrowserContext = await browser.newContext({ viewport: cell.viewport });
      const page = await ctx.newPage();
      try {
        if (cell.loginAs !== 'portal') {
          await page.goto(`${WEB_URL}/`, { waitUntil: 'networkidle' });
          const testId =
            cell.loginAs === 'advisor' ? 'demo-advisor-login' : 'demo-tech-login';
          await page.getByTestId(testId).click();
          await page.waitForURL(cell.loginAs === 'advisor' ? '**/counter' : '**/bay');
        }

        await page.goto(`${WEB_URL}${cell.path}`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);

        for (const theme of ['daylight', 'underlift'] as const) {
          await setTheme(page, theme);
          await assertNoOverflowAndZeroContrastViolations(page, `${cell.name} [${theme}]`);
        }

        if (cell.checkTouchGeometry) {
          const minHeights = await page.evaluate(() => {
            const btns = Array.from(
              document.querySelectorAll<HTMLElement>(
                '[data-testid="z6-timecard"] button, [data-testid="z4-dvi-touch"] button',
              ),
            );
            return btns
              .filter((el) => el.offsetParent !== null)
              .map((el) => ({
                text: (el.innerText || el.getAttribute('aria-label') || '').trim(),
                height: Math.round(el.getBoundingClientRect().height),
              }));
          });
          for (const b of minHeights) {
            expect(
              b.height,
              `${cell.name}: Bay button "${b.text}" height ${b.height}px < 48px`,
            ).toBeGreaterThanOrEqual(48);
          }
        }
      } finally {
        await ctx.close();
      }
    }
  });
});
