/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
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

const FLEET_DEMO_TOKEN = 'v120-north-bay-fleet-demo-token';
const PUBLIC_SLUG = 'genuine-motors';

function crc32Png(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32Png(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildTestPngBuffer(width = 64, height = 64): Buffer {
  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0;
    for (let x = 0; x < width; x += 1) {
      const off = 1 + x * 3;
      row[off] = 40;
      row[off + 1] = 120;
      row[off + 2] = 200;
    }
    rawRows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = deflateSync(Buffer.concat(rawRows));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function saveZ70Screenshot(page: Page, filename: string, fullPage = false): Promise<string> {
  const primary = join(BRAIN_SCREENSHOT_DIR, filename);
  const mirror = join(DOCS_SCREENSHOT_DIR, filename);
  await page.screenshot({ path: primary, fullPage });
  copyFileSync(primary, mirror);
  return primary;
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

async function waitForTextMatch(
  locator: Locator,
  expected: string | RegExp,
  timeoutMs = 12_000,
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
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Signature canvas missing bounding box');
  const startX = box.x + box.width * 0.2;
  const startY = box.y + box.height * 0.55;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + box.width * 0.35, startY - 14, { steps: 6 });
  await page.mouse.move(startX + box.width * 0.6, startY + 8, { steps: 6 });
  await page.mouse.up();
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
): Promise<void> {
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 720, height: 1024 },
    { width: 390, height: 844 },
    { width: 344, height: 740 },
  ]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(140);
    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      dims.scrollWidth,
      `${routeLabel} at ${vp.width}x${vp.height}: scrollWidth (${dims.scrollWidth}) > clientWidth (${dims.clientWidth})`,
    ).toBeLessThanOrEqual(dims.clientWidth);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function assertTapTargetsMinSize(
  page: Page,
  routeLabel: string,
  minPx = 44,
): Promise<void> {
  const smallTargets = await page.evaluate((minSize) => {
    const root = document.querySelector('[role="dialog"]') ?? document.querySelector('main') ?? document.body;
    const candidates = Array.from(
      root.querySelectorAll<HTMLElement>(
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]',
      ),
    );
    const violations: Array<{ tag: string; text: string; width: number; height: number }> = [];
    for (const el of candidates) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }
      if (el.classList.contains('sr-only') || el.closest('.sr-only')) {
        continue;
      }
      let measureEl: HTMLElement = el;
      if (
        el instanceof HTMLInputElement &&
        (el.type === 'checkbox' || el.type === 'radio')
      ) {
        const lbl = el.closest('label');
        if (lbl) measureEl = lbl;
      }
      const rect = measureEl.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      // Only enforce on controls visible in layout (not clipped sr-only or decorative 0-area)
      if (rect.width < minSize - 0.5 || rect.height < minSize - 0.5) {
        violations.push({
          tag: measureEl.tagName.toLowerCase(),
          text: (measureEl.innerText || measureEl.getAttribute('aria-label') || measureEl.getAttribute('data-testid') || '').trim().slice(0, 60),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    }
    return violations;
  }, minPx);

  expect(
    smallTargets,
    `${routeLabel}: tap targets < ${minPx}x${minPx}px found:\n${JSON.stringify(smallTargets, null, 2)}`,
  ).toEqual([]);
}

async function assertZeroSub12PxText(page: Page, routeLabel: string): Promise<void> {
  const tinyNodes = await page.evaluate(() => {
    const root = document.querySelector('main') ?? document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const failures: Array<{ text: string; fontSize: number; tag: string; className: string }> = [];
    const seen = new Set<HTMLElement>();
    let node: Node | null = walker.nextNode();
    while (node) {
      const raw = (node.textContent ?? '').trim();
      if (raw.length > 0 && node.parentElement) {
        const el = node.parentElement;
        if (!seen.has(el)) {
          seen.add(el);
          const style = window.getComputedStyle(el);
          if (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            !el.classList.contains('sr-only') &&
            !el.closest('.sr-only') &&
            !el.closest('svg')
          ) {
            const rect = el.getBoundingClientRect();
            const fs = Number.parseFloat(style.fontSize);
            if (rect.width > 0 && rect.height > 0 && Number.isFinite(fs) && fs < 12) {
              failures.push({
                text: raw.slice(0, 50),
                fontSize: fs,
                tag: el.tagName.toLowerCase(),
                className: String(el.className).slice(0, 80),
              });
            }
          }
        }
      }
      node = walker.nextNode();
    }
    return failures;
  });

  expect(
    tinyNodes,
    `${routeLabel}: text elements < 12px found:\n${JSON.stringify(tinyNodes, null, 2)}`,
  ).toEqual([]);
}

async function assertMobileInputsAtLeast16Px(page: Page, routeLabel: string): Promise<void> {
  const smallInputs = await page.evaluate(() => {
    const inputs = Array.from(
      document.querySelectorAll<HTMLElement>('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), select, textarea'),
    );
    const bad: Array<{ tag: string; name: string; fontSize: number }> = [];
    for (const el of inputs) {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const fs = Number.parseFloat(style.fontSize);
      if (fs < 16) {
        bad.push({
          tag: el.tagName.toLowerCase(),
          name: el.getAttribute('data-testid') || el.getAttribute('placeholder') || el.tagName,
          fontSize: fs,
        });
      }
    }
    return bad;
  });

  expect(
    smallInputs,
    `${routeLabel}: mobile inputs < 16px found:\n${JSON.stringify(smallInputs, null, 2)}`,
  ).toEqual([]);
}

describe('V1.25 Plain-English, Mainstream-Familiar & Dad-Proof UX Overhaul (Z70)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v125-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v125-e2e-'));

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
        // already exited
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
        // already stopped
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  }, 30_000);

  it(
    'Part 1 (Frank Owner): pre-login scrub, Simple mode sidebar <=10 links no scroll, Dispatch WIP/Kiosk, ModalSheet full backdrop, Reports/AR/Enterprise/Backups, and Z70 screenshots 1 & 3',
    async () => {
      // ====================================================================
      // PART 1: Pre-login / + Frank Owner Counter & Multi-Location Workflows
      // ====================================================================
      const ownerCtx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
      });
      const page = await ownerCtx.newPage();

      try {
        // 1A. Pre-login / scrubbed of dev jargon & counter module links + Axe/Overflow
        await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
        const homeText = await page.locator('body').innerText();
        for (const jargon of [
          'IndexedDB DVI photo outbox',
          'timer mutex',
          'Idempotent PO submission',
          'Caddy 2 in deploy/compose.yaml',
          'BAR revision locks',
          '48–60px touch targets',
        ]) {
          expect(homeText).not.toContain(jargon);
        }
        const topBarNavLinks = await page.locator('header nav a').allInnerTexts();
        for (const hiddenStaffLink of ['Schedule', 'CRM', 'Parts', 'Reports', 'Bay', 'Import', 'Settings']) {
          expect(topBarNavLinks).not.toContain(hiddenStaffLink);
        }
        await assertFullAxeLightAndDark(page, '/ (pre-login)');
        await assertZeroHorizontalOverflowAllViewports(page, '/ (pre-login)');

        // 1B. Sign in as Owner -> Simple mode sidebar fits 1280x800 fold + Dispatch KPIs
        await loginDemoButton(page, webUrl, 'demo-owner-login', '/counter');
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForTimeout(200);

        const sidebarNav = page.locator('[data-testid="counter-sidebar"] nav');
        await sidebarNav.waitFor({ state: 'visible' });
        const sidebarDims = await sidebarNav.evaluate((el) => ({
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          topLinkCount: el.querySelectorAll(':scope > div:first-child a').length,
        }));
        expect(sidebarDims.topLinkCount).toBeLessThanOrEqual(10);
        expect(sidebarDims.scrollHeight).toBeLessThanOrEqual(sidebarDims.clientHeight + 2);

        await waitForTextMatch(page.getByTestId('z70-open-wip-card'), /Open WIP on Floor:\s*\$[0-9,.]+/);
        await waitForTextMatch(page.getByTestId('z70-night-drop-chip'), /Night-Drop Keys Waiting \(\d+\)/);

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForTimeout(160);
        await saveZ70Screenshot(page, 'Z70-simple-sidebar-dispatch-1280.png', false);

        await assertFullAxeLightAndDark(page, '/counter');
        await assertZeroHorizontalOverflowAllViewports(page, '/counter');
        await assertZeroSub12PxText(page, '/counter');

        // 1C. ModalSheet backdrop covers 100% viewport + sidebar
        await page.setViewportSize({ width: 1280, height: 800 });
        const moreToolsBtn = page.getByTestId('sidebar-more-tools-toggle');
        if ((await moreToolsBtn.getAttribute('aria-expanded')) === 'false') {
          await moreToolsBtn.click();
        }
        await page.getByTestId('sidebar-add-shop-btn').click();
        const modalBackdrop = page.locator('[role="dialog"]').first();
        await modalBackdrop.waitFor({ state: 'visible' });
        const modalBox = await modalBackdrop.boundingBox();
        expect(modalBox?.x).toBe(0);
        expect(modalBox?.y).toBe(0);
        expect(modalBox?.width).toBeGreaterThanOrEqual(1280);
        expect(modalBox?.height).toBeGreaterThanOrEqual(800);
        await page.keyboard.press('Escape');

        // 1D. Money & Reports: Closed Revenue vs Open WIP, Elena Vance OVERDUE + Due on Receipt, Realistic Tech Eff
        await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
        await waitForTextMatch(page.getByTestId('z70-closed-invoiced-revenue'), /\$[0-9,.]+/);
        await waitForTextMatch(page.getByTestId('z70-open-estimates-wip'), /\$[0-9,.]+/);
        await waitForTextMatch(page.getByTestId('z70-who-owes-card'), /Who Owes Me Money/i);
        const reportsText = await page.locator('main').innerText();
        expect(reportsText).not.toMatch(/988\.9%|1,029\.2%|1029\.2%/);

        const elenaRow = page.locator('tr').filter({ hasText: 'Elena Vance' }).first();
        await elenaRow.waitFor({ state: 'visible' });
        const elenaRowText = await elenaRow.innerText();
        expect(elenaRowText).toContain('OVERDUE');
        expect(elenaRowText).toContain('Due on Receipt');

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await saveZ70Screenshot(page, 'Z70-reports-ar-multishop-honest.png', false);

        await assertFullAxeLightAndDark(page, '/counter/reports');
        await assertZeroHorizontalOverflowAllViewports(page, '/counter/reports');
        await assertZeroSub12PxText(page, '/counter/reports');

        // Check Elena Vance Statement matches Due on Receipt
        const elenaCustId = (
          await adminPool.query<{ id: string }>(
            `SELECT id FROM public.customers WHERE shop_id = $1 AND first_name = 'Elena' AND last_name = 'Vance' LIMIT 1`,
            [seed.shopAId],
          )
        ).rows[0]!.id;
        await page.goto(`${webUrl}/counter/customers/${elenaCustId}/statement`, {
          waitUntil: 'networkidle',
        });
        await waitForTextMatch(page.getByTestId('z41-fleet-statement'), /Due on Receipt/);

        // 1E. Multi-Location (/counter/enterprise): Petaluma Branch 9.8% Parts GP% -> Low Margin Alert
        await page.goto(`${webUrl}/counter/enterprise`, { waitUntil: 'networkidle' });
        const enterpriseHub = page.getByTestId('z68-enterprise-hub');
        await enterpriseHub.waitFor({ state: 'visible' });
        await waitForTextMatch(enterpriseHub, /Petaluma Branch/);
        await waitForTextMatch(enterpriseHub, /Low Margin Alert/);
        await assertFullAxeLightAndDark(page, '/counter/enterprise');
        await assertZeroHorizontalOverflowAllViewports(page, '/counter/enterprise');
        await assertZeroSub12PxText(page, '/counter/enterprise');

        // 1F. Settings -> Backups unified summary
        await page.goto(`${webUrl}/counter/settings?tab=backups`, { waitUntil: 'networkidle' });
        await waitForTextMatch(
          page.getByTestId('z70-backup-status-summary'),
          /Automatic Daily Backup: Active/,
        );
      } finally {
        await ownerCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 2 (Linda Advisor): Intake blank customer & E.164 phone, RO $45.00 currency + Review & Send Approval preview, Cores & SMS sync, humanized /print, and Z70 screenshot 2',
    async () => {
      const advCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const page = await advCtx.newPage();

      try {
        await loginDemoButton(page, webUrl, 'demo-advisor-login', '/counter');

        // 2A. /counter/intake: Blank customer default "" + 415-555-8899 -> +14155558899
        await page.goto(`${webUrl}/counter/intake`, { waitUntil: 'networkidle' });
        const custSelectVal = await page.getByTestId('intake-customer-select').inputValue();
        expect(custSelectVal).toBe('');
        await assertFullAxeLightAndDark(page, '/counter/intake');
        await assertZeroHorizontalOverflowAllViewports(page, '/counter/intake');
        await assertZeroSub12PxText(page, '/counter/intake');

        await page.getByTestId('toggle-create-customer').click();
        await page.getByTestId('new-cust-first').fill('LindaTest');
        await page.getByTestId('new-cust-last').fill('Walkin');
        await page.getByTestId('new-cust-phone').fill('415-555-8899');
        await page.getByTestId('intake-year').fill('2021');
        await page.getByTestId('intake-make').fill('Honda');
        await page.getByTestId('intake-model').fill('Civic');
        await page.getByTestId('intake-concern').fill('Front brake squeak check');

        const createCustPromise = page.waitForResponse(
          (res) => res.url().includes('/api/v1/customers') && res.request().method() === 'POST',
        );
        await page.getByRole('button', { name: /Create Repair Order/i }).click();
        const custCreateRes = await createCustPromise;
        expect(custCreateRes.status()).toBe(201);
        const createdCustJson = (await custCreateRes.json()) as {
          customer: { phone_e164: string | null };
        };
        expect(createdCustJson.customer.phone_e164).toBe('+14155558899');
        await page.waitForURL('**/counter/ro/*');
        await page.waitForLoadState('networkidle');

        // 2B. RO Add Line: typing $45.00 into Cost persists 4500 cents ($45.00), NEVER $0.45
        await page.locator('[data-testid^="add-line-btn-"]').first().click();
        await page.getByPlaceholder('e.g. Reman Brake Caliper').fill('OEM Brake Hardware Kit');
        const costInput = page.getByTestId('ro-quick-add-cost');
        await costInput.click();
        await costInput.fill('$45.00');
        await page.getByTestId('ro-quick-add-price').fill('89.00');
        const addLinePromise = page.waitForResponse(
          (res) => res.url().includes('/line-items') && res.request().method() === 'POST',
        );
        await page.getByRole('button', { name: /^Add$/ }).click();
        const addLineRes = await addLinePromise;
        expect(addLineRes.status()).toBe(201);
        const roPageText = await page.locator('main').innerText();
        expect(roPageText).toContain('$45.00');
        expect(roPageText).not.toContain('$0.45');

        // 2C. Review & Send Approval modal + Z70-ro-currency-approval-preview.png
        await page.getByTestId('ro-guided-next-cta').click();
        const approvalModal = page.getByTestId('z70-approval-preview-modal');
        await approvalModal.waitFor({ state: 'visible' });
        await waitForTextMatch(approvalModal, /LindaTest Walkin/);
        await waitForTextMatch(approvalModal, /Send & Copy Link/);

        await setTheme(page, 'daylight');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(160);
        await saveZ70Screenshot(page, 'Z70-ro-currency-approval-preview.png', false);

        await page.getByTestId('z70-confirm-send-approval-btn').click();
        await approvalModal.waitFor({ state: 'hidden' });

        // Also verify Axe/Overflow/Typography on seeded RO #1001 & humanized /print
        await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}`, { waitUntil: 'networkidle' });
        await assertFullAxeLightAndDark(page, '/counter/ro/[id]');
        await assertZeroHorizontalOverflowAllViewports(page, '/counter/ro/[id]');
        await assertZeroSub12PxText(page, '/counter/ro/[id]');

        await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}/print`, {
          waitUntil: 'networkidle',
        });
        const printText = await page.getByTestId('z10-print-bar').innerText();
        expect(printText).toContain('Shop Disposal (Standard)');
        expect(printText).toContain('Labor');
        expect(printText).not.toContain('NOT_REQUESTED');
        expect(printText).not.toContain('REPAIR_LABOR');

        // 2D. Parts -> Cores matches Warranties
        await page.goto(`${webUrl}/counter/parts`, { waitUntil: 'networkidle' });
        const partsCoresLabel = await page.getByTestId('parts-tab-cores').innerText();
        const partsCoresMatch = partsCoresLabel.match(/\((\d+)\)/);
        expect(partsCoresMatch).not.toBeNull();
        await page.goto(`${webUrl}/counter/warranties?tab=cores`, { waitUntil: 'networkidle' });
        const warrantiesCoresLabel = await page.getByTestId('warranties-tab-cores').innerText();
        const warrantiesCoresMatch = warrantiesCoresLabel.match(/\((\d+)\)/);
        expect(warrantiesCoresMatch?.[1]).toBe(partsCoresMatch?.[1]);

        // 2E. Schedule -> Open SMS Inbox synced count
        await page.goto(`${webUrl}/counter/schedule`, { waitUntil: 'networkidle' });
        const scheduleInboxLink = page.getByTestId('schedule-open-sms-inbox-link');
        const badgeCount = (await page.getByTestId('nav-inbox-unread-badge').innerText()).trim();
        await waitForTextMatch(scheduleInboxLink, badgeCount);
      } finally {
        await advCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 3 (Ray Tech): TECH counter guard, Repair Info HD torque gate, 344px Bay Shift Clock + My Pay Stubs, 344px DVI sticky Next + 1-col OBD transport, >=44px tap targets, and Z70 screenshots 4, 5, 6',
    async () => {
      // ====================================================================
      // PART 3: Ray Technician (RBAC, HD Torque Banner, 344px Bay + DVI + OBD, Tap Targets)
      // ====================================================================
      const techCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const techPage = await techCtx.newPage();

      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');

        // 3A. TECH blocked on /counter admin routes
        await techPage.goto(`${webUrl}/counter`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('counter-tech-forbidden').waitFor({ state: 'visible' });
        await techPage.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('counter-tech-forbidden').waitFor({ state: 'visible' });

        // 3B. /counter/repair-info works with <- Back to Bay & HD Torque Safety Banner for 2023 Ford Transit 350 HD
        await techPage.goto(
          `${webUrl}/counter/repair-info?year=2023&make=Ford&model=Transit+350+HD&tab=procedures`,
          { waitUntil: 'networkidle' },
        );
        await waitForTextMatch(techPage.getByTestId('z70-back-to-bay-bar'), /Back to Bay Workbench/);
        await waitForTextMatch(
          techPage.getByTestId('z70-torque-safety-banner'),
          /Generic Shop Reference — Verify Vehicle-Specific Torque in OEM \/ ALLDATA \/ Mitchell 1 Before Tightening/,
        );

        await setTheme(techPage, 'daylight');
        await techPage.setViewportSize({ width: 1440, height: 900 });
        await techPage.waitForTimeout(160);
        await saveZ70Screenshot(techPage, 'Z70-repair-info-hd-torque-gate.png', false);

        await assertFullAxeLightAndDark(techPage, '/counter/repair-info');
        await assertZeroHorizontalOverflowAllViewports(techPage, '/counter/repair-info');
        await assertTapTargetsMinSize(techPage, '/counter/repair-info (1440)', 44);
        await assertZeroSub12PxText(techPage, '/counter/repair-info');

        // 3C. /bay at 344x740: Shift Clock-In / Rest Break / Meal Break + Assigned Bay above fold
        await techPage.goto(`${webUrl}/bay`, { waitUntil: 'networkidle' });
        await techPage.setViewportSize({ width: 344, height: 740 });
        await techPage.waitForTimeout(180);

        const clockInBtn = techPage.getByTestId('bay-shift-clock-in-btn');
        if (await clockInBtn.isVisible()) {
          await clockInBtn.click();
          await techPage.getByTestId('bay-shift-rest-break-btn').waitFor({ state: 'visible' });
        }
        await techPage.getByTestId('bay-shift-rest-break-btn').click();
        await techPage.getByTestId('bay-shift-break-end-btn').waitFor({ state: 'visible' });
        await techPage.getByTestId('bay-shift-break-end-btn').click();
        await techPage.getByTestId('bay-shift-meal-break-btn').waitFor({ state: 'visible' });

        // Verify Shift Bar + My Active Bay vehicle card fit above 740px fold
        const firstBayQueueSection = techPage.locator('section[aria-label="Assigned Bay Queue"]').first();
        await firstBayQueueSection.waitFor({ state: 'visible' });
        const queueBox = await firstBayQueueSection.boundingBox();
        expect(queueBox?.y ?? 9999).toBeLessThan(740);

        await setTheme(techPage, 'daylight');
        await techPage.setViewportSize({ width: 344, height: 740 });
        await techPage.evaluate(() => window.scrollTo(0, 0));
        await techPage.waitForTimeout(160);
        await saveZ70Screenshot(techPage, 'Z70-bay-shift-clock-344.png', false);

        // My Pay Stubs plain-English pending hours
        await techPage.getByTestId('bay-my-stubs-btn').click();
        const stubsDialog = techPage.locator('[role="dialog"]').first();
        await stubsDialog.waitFor({ state: 'visible' });
        const stubsText = await stubsDialog.innerText();
        expect(stubsText).toContain("This Week's Pending Hours");
        for (const rawCol of ['billed_hours', 'flagged_hours', 'rest_break_minutes']) {
          expect(stubsText).not.toContain(rawCol);
        }
        await techPage.keyboard.press('Escape');

        await assertTapTargetsMinSize(techPage, '/bay (344x740)', 44);
        await assertZeroSub12PxText(techPage, '/bay');
        await assertFullAxeLightAndDark(techPage, '/bay');
        await assertZeroHorizontalOverflowAllViewports(techPage, '/bay');

        // 3D. /bay/dvi/[id] at 344x740: non-clipping sticky Next footer & 1-col OBD transport
        await techPage.goto(`${webUrl}/bay/dvi/${seed.fiftyLineRoId}`, {
          waitUntil: 'networkidle',
        });
        await techPage.setViewportSize({ width: 344, height: 740 });
        await techPage.waitForTimeout(180);

        const nextBtn = techPage.locator('button', { hasText: /Next \(|Submit/ }).last();
        await nextBtn.waitFor({ state: 'visible' });
        const nextBox = await nextBtn.boundingBox();
        expect(nextBox).not.toBeNull();
        expect(nextBox!.x + nextBox!.width).toBeLessThanOrEqual(344);

        await assertTapTargetsMinSize(techPage, '/bay/dvi/[id] (344x740)', 44);
        await assertZeroSub12PxText(techPage, '/bay/dvi/[id]');

        await techPage.getByTestId('dvi-live-obd-btn').click();
        const obdModal = techPage.getByTestId('z64-obd-scanner-modal');
        await obdModal.waitFor({ state: 'visible' });
        const transportCards = await obdModal
          .locator('[data-testid^="obd-transport-"]')
          .evaluateAll((els) =>
            els.map((el) => {
              const r = el.getBoundingClientRect();
              return { x: r.x, y: r.y, right: r.right };
            }),
          );
        expect(transportCards.length).toBeGreaterThanOrEqual(2);
        for (const box of transportCards) {
          expect(box.right).toBeLessThanOrEqual(344);
        }
        // Assert 1-column stacked layout on 344px (unique y coordinates)
        const uniqueYs = new Set(transportCards.map((c) => Math.round(c.y)));
        expect(uniqueYs.size).toBe(transportCards.length);

        await setTheme(techPage, 'daylight');
        await techPage.setViewportSize({ width: 344, height: 740 });
        await techPage.waitForTimeout(160);
        await saveZ70Screenshot(techPage, 'Z70-bay-dvi-obd-344.png', false);

        await techPage.keyboard.press('Escape');
        await assertFullAxeLightAndDark(techPage, '/bay/dvi/[id]');
        await assertZeroHorizontalOverflowAllViewports(techPage, '/bay/dvi/[id]');
      } finally {
        await techCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 4 (Bob Customer & Gary Fleet): /approve 2mm diagram/photo/tax, /book >=16px & chips, /kiosk PNG upload & CTA wrap, /fleet 390px inline PO & itemized INV #1001 & print scope, and Z70 screenshots 7 & 8',
    async () => {
      // ====================================================================
      // PART 4: Bob Customer (/approve, /book, /kiosk) & Gary Fleet (/fleet)
      // ====================================================================
      const publicCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
      });
      const pubPage = await publicCtx.newPage();

      try {
        // 4A. /approve/[token]: 2mm diagram match, <img> brake photo, partial default (<$7,775), CA tax > $0.00, plain OBD
        await pubPage.goto(`${webUrl}/approve/${seed.rawApprovalTokenA}`, {
          waitUntil: 'networkidle',
        });
        await pubPage.setViewportSize({ width: 390, height: 844 });
        const healthCard = pubPage.getByTestId('z24-portal-health-card');
        await healthCard.waitFor({ state: 'visible' });
        const healthText = await healthCard.innerText();
        expect(healthText).toMatch(/2\s*mm/i);
        expect(healthText).toMatch(/Needs Brake/i);
        expect(healthText).not.toContain('Good (8 mm)');

        const brakeImg = pubPage.locator('[data-testid="z7-portal-cards"] img').first();
        await brakeImg.waitFor({ state: 'visible' });
        await pubPage.waitForFunction(
          () => {
            const img = document.querySelector<HTMLImageElement>('[data-testid="z7-portal-cards"] img');
            return Boolean(img && img.complete && img.naturalWidth > 0);
          },
          { timeout: 10_000 },
        );

        const stickyText = await pubPage.getByTestId('portal-sticky-total').innerText();
        expect(stickyText).not.toContain('$7,775');
        const taxText = await pubPage.locator('body').innerText();
        expect(taxText).toMatch(/Est\.\s*tax\s*\$[1-9][0-9,.]*/i);

        await setTheme(pubPage, 'daylight');
        await pubPage.setViewportSize({ width: 390, height: 844 });
        await pubPage.waitForTimeout(160);
        await saveZ70Screenshot(pubPage, 'Z70-customer-approve-kiosk-390.png', false);

        await assertZeroSub12PxText(pubPage, '/approve/[token]');
        await assertFullAxeLightAndDark(pubPage, '/approve/[token]');
        await assertZeroHorizontalOverflowAllViewports(pubPage, '/approve/[token]');

        // 4B. /book/[slug]: >=16px inputs, quick-pick chips, (415) 382-0368, Mon-Sun hours
        await pubPage.goto(`${webUrl}/book/${PUBLIC_SLUG}`, { waitUntil: 'networkidle' });
        await pubPage.setViewportSize({ width: 390, height: 844 });
        await pubPage.getByTestId('booking-quick-pick-oil-change').waitFor({ state: 'visible' });
        await pubPage.getByTestId('booking-quick-pick-oil-change').click();
        expect(await pubPage.getByTestId('booking-concern').inputValue()).toContain('Oil Change');
        const bookBody = await pubPage.locator('body').innerText();
        expect(bookBody).toContain('(415) 382-0368');
        expect(bookBody).toMatch(/Mon.*Sun|Sat–Sun|Sun:/i);
        await assertMobileInputsAtLeast16Px(pubPage, '/book/[slug] (390x844)');
        await assertZeroSub12PxText(pubPage, '/book/[slug]');
        await assertFullAxeLightAndDark(pubPage, '/book/[slug]');
        await assertZeroHorizontalOverflowAllViewports(pubPage, '/book/[slug]');

        // 4C. /kiosk/[slug]: >=16px inputs, wrapped CTA, real PNG upload, collapsed optional fields
        await pubPage.goto(`${webUrl}/kiosk/${PUBLIC_SLUG}`, { waitUntil: 'networkidle' });
        await pubPage.setViewportSize({ width: 390, height: 844 });
        expect(await pubPage.getByTestId('kiosk-vin').count()).toBe(0);
        await assertMobileInputsAtLeast16Px(pubPage, '/kiosk/[slug] (390x844)');

        const kioskSubmitBox = await pubPage.getByTestId('kiosk-submit-btn').boundingBox();
        expect(kioskSubmitBox).not.toBeNull();
        expect(kioskSubmitBox!.x + kioskSubmitBox!.width).toBeLessThanOrEqual(390);

        const pngFile = join(mediaDir, 'test-walkaround.png');
        const { writeFileSync } = await import('node:fs');
        writeFileSync(pngFile, buildTestPngBuffer());
        const uploadResPromise = pubPage.waitForResponse(
          (res) =>
            res.url().includes(`/api/v1/public/kiosk/${PUBLIC_SLUG}/photos`) &&
            res.request().method() === 'POST',
        );
        await pubPage.getByTestId('kiosk-camera-file-input').setInputFiles(pngFile);
        const uploadRes = await uploadResPromise;
        expect(uploadRes.status()).toBe(201);
        await pubPage.locator('[data-testid="z67-public-kiosk"] img').last().waitFor({
          state: 'visible',
        });

        await assertZeroSub12PxText(pubPage, '/kiosk/[slug]');
        await assertFullAxeLightAndDark(pubPage, '/kiosk/[slug]');
        await assertZeroHorizontalOverflowAllViewports(pubPage, '/kiosk/[slug]');

        // 4D. /fleet/[token] at 390x844: inline PO error, $50 Shop Supplies math, DOT Expiring, In Shop RO #1102, INV #1001 modal, Print Scope
        await pubPage.goto(`${webUrl}/fleet/${FLEET_DEMO_TOKEN}`, { waitUntil: 'networkidle' });
        await pubPage.setViewportSize({ width: 390, height: 844 });
        await pubPage.waitForTimeout(180);

        const fleetRoot = pubPage.getByTestId('fleet-portal-page');
        await fleetRoot.waitFor({ state: 'visible' });
        const fleetText = await fleetRoot.innerText();
        expect(fleetText).toContain('Shop Supplies $50.00');
        expect(fleetText).toContain('$1,183.56');
        expect(fleetText).toContain('In Shop · RO #1102');
        expect(fleetText).toContain('DOT Expiring');

        // Trigger inline PO validation error directly below PO input
        await pubPage.getByTestId('po-authorize-submit-btn').first().click();
        const poInput = pubPage.getByTestId('fleet-po-number-input').first();
        expect(await poInput.getAttribute('placeholder')).toContain('e.g., NBF-PO-2026-01');
        const inlineError = pubPage.getByText(/e\.g\., NBF-PO-2026-01/).first();
        await inlineError.waitFor({ state: 'visible' });
        const poBox = await poInput.boundingBox();
        const errBox = await inlineError.boundingBox();
        expect(errBox!.y).toBeGreaterThanOrEqual(poBox!.y);
        expect(errBox!.y).toBeLessThan(844);

        await setTheme(pubPage, 'daylight');
        await pubPage.setViewportSize({ width: 390, height: 844 });
        await pubPage.waitForTimeout(160);
        await saveZ70Screenshot(pubPage, 'Z70-fleet-po-inline-390.png', false);

        // Clickable itemized INV #1001
        await pubPage.getByTestId('fleet-invoice-btn-1001').first().click();
        const invModal = pubPage.getByTestId('fleet-invoice-detail-modal');
        await invModal.waitFor({ state: 'visible' });
        await waitForTextMatch(invModal, /Invoice #1001/);
        await pubPage.keyboard.press('Escape');

        // Print scope toggle check (Print Statement hides DOT section with print:hidden; Print DOT hides Statement)
        await pubPage.evaluate(() => {
          window.print = () => undefined;
        });
        await pubPage.getByTestId('fleet-portal-print-statement-btn').click();
        await pubPage.waitForTimeout(80);
        expect(
          await pubPage.getByTestId('z65-fleet-portal-vehicles').getAttribute('class'),
        ).toContain('print:hidden');
        await pubPage.getByTestId('fleet-portal-print-dot-btn').click();
        await pubPage.waitForTimeout(80);
        expect(
          await pubPage.getByTestId('z65-fleet-portal-statement').getAttribute('class'),
        ).toContain('print:hidden');

        await assertTapTargetsMinSize(pubPage, '/fleet/[token] (390x844)', 44);
        await assertZeroSub12PxText(pubPage, '/fleet/[token]');
        await assertFullAxeLightAndDark(pubPage, '/fleet/[token]');
        await assertZeroHorizontalOverflowAllViewports(pubPage, '/fleet/[token]');
      } finally {
        await publicCtx.close();
      }

      // Verify all 8 Z70 screenshots exist in BOTH directories
      const requiredShots = [
        'Z70-simple-sidebar-dispatch-1280.png',
        'Z70-ro-currency-approval-preview.png',
        'Z70-reports-ar-multishop-honest.png',
        'Z70-repair-info-hd-torque-gate.png',
        'Z70-bay-shift-clock-344.png',
        'Z70-bay-dvi-obd-344.png',
        'Z70-customer-approve-kiosk-390.png',
        'Z70-fleet-po-inline-390.png',
      ];
      for (const shot of requiredShots) {
        expect(existsSync(join(BRAIN_SCREENSHOT_DIR, shot))).toBe(true);
        expect(existsSync(join(DOCS_SCREENSHOT_DIR, shot))).toBe(true);
      }
    },
    180_000,
  );
});
