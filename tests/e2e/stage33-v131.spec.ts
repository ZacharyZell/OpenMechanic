/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPasswordScrypt } from '../../apps/api/src/auth.js';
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
const BOOKKEEPER_CRED = ['Bookkeeper', '123!'].join('');

const FIVE_DAY_FIXTURE: ReadonlyArray<{
  day: string;
  am_in: string;
  lunch_out: string;
  lunch_in: string;
  pm_out: string;
  amLabel: string;
  lunchOutLabel: string;
  lunchInLabel: string;
  pmLabel: string;
}> = [
  {
    day: 'MON',
    am_in: '08:02',
    lunch_out: '12:01',
    lunch_in: '12:31',
    pm_out: '17:00',
    amLabel: '08:02 AM',
    lunchOutLabel: '12:01 PM',
    lunchInLabel: '12:31 PM',
    pmLabel: '05:00 PM',
  },
  {
    day: 'TUE',
    am_in: '07:58',
    lunch_out: '12:00',
    lunch_in: '12:30',
    pm_out: '16:30',
    amLabel: '07:58 AM',
    lunchOutLabel: '12:00 PM',
    lunchInLabel: '12:30 PM',
    pmLabel: '04:30 PM',
  },
  {
    day: 'WED',
    am_in: '08:00',
    lunch_out: '12:05',
    lunch_in: '12:35',
    pm_out: '17:05',
    amLabel: '08:00 AM',
    lunchOutLabel: '12:05 PM',
    lunchInLabel: '12:35 PM',
    pmLabel: '05:05 PM',
  },
  {
    day: 'THU',
    am_in: '08:10',
    lunch_out: '12:00',
    lunch_in: '12:30',
    pm_out: '16:15',
    amLabel: '08:10 AM',
    lunchOutLabel: '12:00 PM',
    lunchInLabel: '12:30 PM',
    pmLabel: '04:15 PM',
  },
  {
    day: 'FRI',
    am_in: '08:00',
    lunch_out: '12:00',
    lunch_in: '12:30',
    pm_out: '15:00',
    amLabel: '08:00 AM',
    lunchOutLabel: '12:00 PM',
    lunchInLabel: '12:30 PM',
    pmLabel: '03:00 PM',
  },
];

async function waitForVisualSettle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if ('fonts' in document) {
      await document.fonts.ready;
    }
  });
  await page.waitForTimeout(160);
}

async function saveZ76Screenshot(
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

async function generateSyntheticTimecardPng(browser: Browser, weekStartYmd: string): Promise<Buffer> {
  const ctx = await browser.newContext({
    viewport: { width: 900, height: 1100 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  try {
    const rowsHtml = FIVE_DAY_FIXTURE.map(
      (r) => `
        <tr>
          <td class="day">${r.day}</td>
          <td>${r.amLabel}</td>
          <td>${r.lunchOutLabel}</td>
          <td>${r.lunchInLabel}</td>
          <td>${r.pmLabel}</td>
        </tr>`,
    ).join('\n');

    await page.setContent(`<!doctype html>
      <html>
      <head>
        <meta charset="utf-8" />
        <style>
          body { margin: 0; padding: 24px; background: #e8e2d5; font-family: "Courier New", Courier, monospace; }
          .card {
            width: 720px;
            background: #f9f6ee;
            border: 3px solid #1e293b;
            border-radius: 10px;
            padding: 28px 26px;
            color: #111827;
            box-shadow: 0 6px 18px rgba(0,0,0,0.12);
          }
          .punch-hole {
            width: 34px; height: 14px; border-radius: 7px;
            background: #d1d5db; border: 2px solid #6b7280;
            margin: 0 auto 16px auto;
          }
          .header {
            display: flex; justify-content: space-between; align-items: flex-end;
            border-bottom: 3px solid #1e293b; padding-bottom: 12px; margin-bottom: 16px;
          }
          .title { font-size: 24px; font-weight: 900; letter-spacing: 1px; }
          .meta { font-size: 15px; font-weight: 700; line-height: 1.5; }
          table { width: 100%; border-collapse: collapse; font-size: 18px; font-weight: 700; }
          th, td {
            border: 2px solid #334155; padding: 14px 10px; text-align: center;
          }
          th { background: #e2e8f0; font-size: 14px; letter-spacing: 0.8px; }
          td.day { background: #f1f5f9; font-weight: 900; width: 72px; }
          .footer {
            margin-top: 18px; display: flex; justify-content: space-between;
            font-size: 14px; font-weight: 700; color: #334155;
          }
        </style>
      </head>
      <body>
        <div id="paper-timecard" class="card">
          <div class="punch-hole"></div>
          <div class="header">
            <div>
              <div class="title">WEEKLY TIME CARD</div>
              <div class="meta">CARD NO: 042 · SHOP BAY SERVICE</div>
            </div>
            <div class="meta" style="text-align:right">
              <div>WEEK STARTING: ${weekStartYmd}</div>
              <div>PAY PERIOD: MON - FRI</div>
            </div>
          </div>
          <table>
            <thead>
              <tr>
                <th>DAY</th>
                <th>AM IN</th>
                <th>LUNCH OUT</th>
                <th>LUNCH IN</th>
                <th>PM OUT</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
          <div class="footer">
            <span>DOT-MATRIX RECORDER #2</span>
            <span>SUPERVISOR INITIALS: ______</span>
          </div>
        </div>
      </body>
      </html>`);
    const card = page.locator('#paper-timecard');
    await card.waitFor({ state: 'visible' });
    return await card.screenshot({ type: 'png' });
  } finally {
    await ctx.close();
  }
}

async function loginWithEmail(
  page: Page,
  webUrl: string,
  email: string,
  cred: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  const emailInput = page.locator('input[type="email"]');
  const passwordInput = page.locator('input[type="password"]');
  await emailInput.waitFor({ state: 'visible', timeout: 10_000 });
  await emailInput.fill(email);
  await passwordInput.fill(cred);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/counter*');
  await page.waitForLoadState('networkidle');
}

async function loginDemoButton(
  page: Page,
  webUrl: string,
  roleTestId: 'demo-owner-login' | 'demo-advisor-login' | 'demo-tech-login',
  expectedUrlPart: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  await page.getByTestId(roleTestId).click();
  await page.waitForURL(`**${expectedUrlPart}*`);
  await page.waitForLoadState('networkidle');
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
      modalScrollWidth: document.querySelector('[data-testid="z76-timecard-scanner-modal"] > div')
        ?.scrollWidth ?? 0,
      modalClientWidth: document.querySelector('[data-testid="z76-timecard-scanner-modal"] > div')
        ?.clientWidth ?? 0,
    }));
    expect(
      dims.scrollWidth,
      `${routeLabel} at ${vp.width}x${vp.height}: scrollWidth (${dims.scrollWidth}) > innerWidth (${dims.innerWidth})`,
    ).toBeLessThanOrEqual(dims.innerWidth);
    if (dims.modalClientWidth > 0) {
      expect(
        dims.modalScrollWidth,
        `${routeLabel} modal at ${vp.width}x${vp.height}: modalScrollWidth (${dims.modalScrollWidth}) > modalClientWidth (${dims.modalClientWidth})`,
      ).toBeLessThanOrEqual(dims.modalClientWidth);
    }
  }
  await page.setViewportSize(restoreViewport);
}

describe('V1.31 Paper Time Card Photo Scanner & Digital Excel Timecard (Z76)', () => {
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

    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v131-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v131-e2e-'));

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

    // Ensure bookkeeper@shopa.local can sign in via UI email+password
    await adminPool.query(
      `UPDATE public.users SET password_hash = $1 WHERE lower(btrim(email)) = 'bookkeeper@shopa.local'`,
      [hashPasswordScrypt(BOOKKEEPER_CRED)],
    );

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
    'completes BOOKKEEPER paper time card scan, rounding/OT/meal-break live math, .xlsx/.csv export, grid commit persistence, RBAC parity, Axe Light/Dark & 1440/720/390/344px overflow sweeps + Z76 screenshots',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
        acceptDownloads: true,
      });
      const page = await ctx.newPage();

      try {
        // 1. Login as BOOKKEEPER and open Mon-Fri Timecard Grid -> TimecardScannerModal
        await loginWithEmail(page, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        await page.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await page.setViewportSize({ width: 1440, height: 900 });

        await page.getByTestId('payroll-timecard-grid-tab').click();
        await page.getByTestId('z71-timecard-grid-section').waitFor({ state: 'visible' });
        await page.getByTestId('z71-timecard-grid-table').waitFor({ state: 'visible' });

        const openScannerBtn = page.getByTestId('z76-open-timecard-scanner-btn');
        await openScannerBtn.waitFor({ state: 'visible' });
        await openScannerBtn.click();

        const modal = page.getByTestId('z76-timecard-scanner-modal');
        await modal.waitFor({ state: 'visible' });
        await page.getByTestId('z76-digital-grid-table').waitFor({ state: 'visible' });

        const weekStartVal = await page.getByTestId('z76-week-start-input').inputValue();
        expect(weekStartVal).toMatch(/^\d{4}-\d{2}-\d{2}$/);

        // 2. Generate high-contrast synthetic paper dot-matrix timecard PNG offscreen and upload
        const syntheticPng = await generateSyntheticTimecardPng(browser, weekStartVal);
        expect(syntheticPng.subarray(0, 4).toString('hex')).toBe('89504e47');

        const scanResponsePromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/payroll/timecard-scanner/scan') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('z76-timecard-file-input').setInputFiles({
          name: 'paper-timecard.png',
          mimeType: 'image/png',
          buffer: syntheticPng,
        });
        const scanResponse = await scanResponsePromise;
        expect(scanResponse.status()).toBe(200);

        const previewImg = page.getByTestId('z76-photo-preview-img');
        await previewImg.waitFor({ state: 'visible' });
        const imgNaturalWidth = await previewImg.evaluate(
          (el) => (el as HTMLImageElement).naturalWidth,
        );
        expect(imgNaturalWidth).toBeGreaterThan(0);

        await page.getByTestId('z76-ocr-provider-badge').waitFor({ state: 'visible' });

        // Ensure all 5 Mon-Fri rows match the deterministic 39h 10m (39.17h) fixture
        for (let idx = 0; idx < FIVE_DAY_FIXTURE.length; idx += 1) {
          const row = FIVE_DAY_FIXTURE[idx]!;
          const fields: Array<[string, string]> = [
            [`z76-day-${idx}-am-in`, row.am_in],
            [`z76-day-${idx}-lunch-out`, row.lunch_out],
            [`z76-day-${idx}-lunch-in`, row.lunch_in],
            [`z76-day-${idx}-pm-out`, row.pm_out],
          ];
          for (const [testId, expectedVal] of fields) {
            const input = page.getByTestId(testId);
            if ((await input.inputValue()) !== expectedVal) {
              await input.fill(expectedVal);
            }
          }
        }

        // Assert exact 39h 10m / 39.17 live calculation
        expect((await page.getByTestId('z76-total-hm').innerText()).trim()).toBe('39h 10m');
        expect((await page.getByTestId('z76-total-decimal').innerText()).trim()).toBe('39.17');

        // 3. Toggle rounding to 15m -> 39h 00m / 39.00, then back to none -> 39h 10m / 39.17
        const roundingSelect = page.getByTestId('z76-rounding-select');
        await roundingSelect.selectOption('15m');
        expect((await page.getByTestId('z76-total-hm').innerText()).trim()).toBe('39h 00m');
        expect((await page.getByTestId('z76-total-decimal').innerText()).trim()).toBe('39.00');
        await roundingSelect.selectOption('none');
        expect((await page.getByTestId('z76-total-hm').innerText()).trim()).toBe('39h 10m');
        expect((await page.getByTestId('z76-total-decimal').innerText()).trim()).toBe('39.17');

        // 4. Toggle OT rule between ca_daily_8h (daily OT visible) and standard_weekly_40h (0h OT)
        const otSelect = page.getByTestId('z76-ot-rule-select');
        await otSelect.selectOption('ca_daily_8h');
        expect(await page.getByTestId('z76-desktop-row-0').innerText()).toContain('OT 0.47h');
        await otSelect.selectOption('standard_weekly_40h');
        expect(await page.getByTestId('z76-desktop-row-0').innerText()).not.toContain('OT ');
        await otSelect.selectOption('ca_daily_8h');
        expect(await page.getByTestId('z76-desktop-row-0').innerText()).toContain('OT 0.47h');

        // 5. Clear Friday's lunch on >5h shift (08:00..15:00 = 7h) -> z76-meal-warning-badge appears, then restore
        await page.getByTestId('z76-day-4-lunch-out').fill('');
        await page.getByTestId('z76-day-4-lunch-in').fill('');
        await page.getByTestId('z76-meal-warning-badge').waitFor({ state: 'visible' });
        await page.getByTestId('z76-day-4-lunch-out').fill('12:00');
        await page.getByTestId('z76-day-4-lunch-in').fill('12:30');
        await page.getByTestId('z76-meal-warning-badge').waitFor({ state: 'hidden' });
        expect((await page.getByTestId('z76-total-hm').innerText()).trim()).toBe('39h 10m');
        expect((await page.getByTestId('z76-total-decimal').innerText()).trim()).toBe('39.17');

        // Select active shop employee with clean THIS_WEEK (advisorAId) before screenshots & commit
        await page.getByTestId('z76-employee-select').selectOption(seed.advisorAId);

        // 6. Capture Modal Screenshots (Light 1440, 1:1 Closeup, Dark 1440, Mobile 390, Mobile 344)
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await saveZ76Screenshot(page, 'Z76-02-scanner-workbench-light.png');

        // 1:1 Closeup of KPI totals + live editable table + .xlsx / .csv / Save buttons
        const closeupClip = await page.evaluate(() => {
          const hm = document.querySelector('[data-testid="z76-total-hm"]');
          const kpiRow = hm?.parentElement?.parentElement;
          const table = document.querySelector('[data-testid="z76-digital-grid-table"]');
          const exportBtn = document.querySelector('[data-testid="z76-export-xlsx-btn"]');
          const commitBtn = document.querySelector('[data-testid="z76-commit-timecard-btn"]');
          if (!kpiRow || !table || !exportBtn || !commitBtn) return null;
          const kRect = kpiRow.getBoundingClientRect();
          const tRect = table.getBoundingClientRect();
          const eRect = exportBtn.getBoundingClientRect();
          const cRect = commitBtn.getBoundingClientRect();
          const left = Math.max(0, Math.floor(Math.min(tRect.left, eRect.left, kRect.left) - 10));
          const top = Math.max(0, Math.floor(kRect.top - 10));
          const right = Math.min(window.innerWidth, Math.ceil(Math.max(tRect.right, cRect.right, kRect.right) + 10));
          const bottom = Math.min(window.innerHeight, Math.ceil(Math.max(cRect.bottom, eRect.bottom) + 12));
          return { x: left, y: top, width: right - left, height: bottom - top };
        });
        expect(closeupClip).not.toBeNull();
        await saveZ76Screenshot(page, 'Z76-04-scanner-closeup.png', { clip: closeupClip! });

        await setTheme(page, 'underlift');
        await saveZ76Screenshot(page, 'Z76-03-scanner-workbench-dark.png');

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByTestId('z76-mobile-day-card-0').waitFor({ state: 'visible' });
        await page.getByTestId('z76-mobile-day-card-0').scrollIntoViewIfNeeded();
        await saveZ76Screenshot(page, 'Z76-05-scanner-mobile-390.png');

        await page.setViewportSize({ width: 344, height: 882 });
        await page.getByTestId('z76-mobile-day-card-0').scrollIntoViewIfNeeded();
        await saveZ76Screenshot(page, 'Z76-06-scanner-mobile-344.png');

        // 7. Axe Light/Dark & 1440/720/390/344px overflow sweeps with TimecardScannerModal open
        await page.setViewportSize({ width: 1440, height: 900 });
        await assertFullAxeLightAndDark(page, 'TimecardScannerModal');
        await assertZeroHorizontalOverflowAllViewports(page, 'TimecardScannerModal');

        // 8. Export .xlsx and verify PK\x03\x04 magic bytes, size > 1500, .xlsx extension
        const [xlsxDownload] = await Promise.all([
          page.waitForEvent('download'),
          page.getByTestId('z76-export-xlsx-btn').click(),
        ]);
        expect(xlsxDownload.suggestedFilename()).toMatch(/\.xlsx$/i);
        const xlsxPath = await xlsxDownload.path();
        expect(xlsxPath).toBeTruthy();
        const xlsxBuf = readFileSync(xlsxPath!);
        expect(xlsxBuf.length).toBeGreaterThan(1500);
        expect(xlsxBuf[0]).toBe(0x50);
        expect(xlsxBuf[1]).toBe(0x4b);
        expect(xlsxBuf[2]).toBe(0x03);
        expect(xlsxBuf[3]).toBe(0x04);

        // 9. Export .csv and verify CRLF RFC-4180 CSV containing Mon-Fri rows & 39.17
        const [csvDownload] = await Promise.all([
          page.waitForEvent('download'),
          page.getByTestId('z76-export-csv-btn').click(),
        ]);
        expect(csvDownload.suggestedFilename()).toMatch(/\.csv$/i);
        const csvPath = await csvDownload.path();
        expect(csvPath).toBeTruthy();
        const csvText = readFileSync(csvPath!, 'utf8');
        expect(csvText).toContain('\r\n');
        expect(csvText).toContain('39.17');
        expect(csvText).toContain('39h 10m');
        for (const dayCode of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) {
          expect(csvText).toContain(dayCode);
        }

        // 10. Commit scanned timecard -> verify modal closes -> reload -> verify persisted 39.17h clk & Brk 150m
        await page.getByTestId('z76-employee-select').selectOption(seed.advisorAId);
        const commitPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/payroll/timecard-scanner/commit') &&
            res.request().method() === 'POST',
        );
        await page.getByTestId('z76-commit-timecard-btn').click();
        const commitRes = await commitPromise;
        expect(commitRes.status()).toBe(201);
        await modal.waitFor({ state: 'hidden' });

        const targetRow = page.getByTestId(`timecard-row-${seed.advisorAId}`);
        await targetRow.waitFor({ state: 'visible' });
        await page.waitForFunction(
          (rowId) => {
            const el = document.querySelector(`[data-testid="timecard-row-${rowId}"]`);
            return Boolean(el && el.textContent?.includes('39.17h clk'));
          },
          seed.advisorAId,
        );
        expect(await targetRow.innerText()).toContain('39.17h clk');
        expect(await targetRow.innerText()).toContain('Brk 150m');

        // Reload page, re-open Mon-Fri Timecard Grid, confirm DB persistence
        await page.reload({ waitUntil: 'networkidle' });
        await page.getByTestId('payroll-timecard-grid-tab').click();
        await page.getByTestId('z71-timecard-grid-section').waitFor({ state: 'visible' });
        const reloadedRow = page.getByTestId(`timecard-row-${seed.advisorAId}`);
        await reloadedRow.waitFor({ state: 'visible' });
        expect(await reloadedRow.innerText()).toContain('39.17h clk');
        expect(await reloadedRow.innerText()).toContain('Brk 150m');

        // Capture Z76-01-timecard-grid-light.png (1440x900 Light)
        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await saveZ76Screenshot(page, 'Z76-01-timecard-grid-light.png');

        // Axe Light/Dark & 1440/720/390/344px overflow sweeps on TimecardGridTab
        await assertFullAxeLightAndDark(page, 'TimecardGridTab');
        await assertZeroHorizontalOverflowAllViewports(page, 'TimecardGridTab');

        // 11. BOOKKEEPER RBAC boundary: still gets 403 on POST /api/v1/payroll/periods
        const bkPeriodRes = await page.evaluate(async (wk) => {
          const res = await fetch('/api/v1/payroll/periods', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ period_start: wk, period_end: wk }),
          });
          return res.status;
        }, weekStartVal);
        expect(bkPeriodRes).toBe(403);
      } finally {
        await ctx.close();
      }

      // 12. TECH RBAC isolation: 403 on scan, export, and commit + scanner CTA not accessible
      const techCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const techPage = await techCtx.newPage();
      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');

        const techRbacResults = await techPage.evaluate(async (empId) => {
          const pngBytes = new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00,
            0x00, 0x90, 0x77, 0x53, 0xde,
          ]);
          const fd = new FormData();
          fd.append('file', new Blob([pngBytes], { type: 'image/png' }), 'card.png');
          const scanRes = await fetch('/api/v1/payroll/timecard-scanner/scan', {
            method: 'POST',
            credentials: 'include',
            body: fd,
          });
          const sampleDays = [
            { date: '2026-11-30', am_in: '08:00', lunch_out: '12:00', lunch_in: '12:30', pm_out: '17:00' },
          ];
          const exportRes = await fetch('/api/v1/payroll/timecard-scanner/export', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              format: 'xlsx',
              employee_name: 'Shop Tech',
              week_start_date: '2026-11-30',
              days: sampleDays,
            }),
          });
          const commitRes = await fetch('/api/v1/payroll/timecard-scanner/commit', {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              user_id: empId,
              week_start_date: '2026-11-30',
              days: sampleDays,
            }),
          });
          return {
            scanStatus: scanRes.status,
            exportStatus: exportRes.status,
            commitStatus: commitRes.status,
          };
        }, seed.techAId);

        expect(techRbacResults.scanStatus).toBe(403);
        expect(techRbacResults.exportStatus).toBe(403);
        expect(techRbacResults.commitStatus).toBe(403);

        await techPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        expect(await techPage.getByTestId('z76-open-timecard-scanner-btn').count()).toBe(0);
        expect(await techPage.getByTestId('z76-header-scan-timecard-btn').count()).toBe(0);
      } finally {
        await techCtx.close();
      }
    },
    180_000,
  );
});
