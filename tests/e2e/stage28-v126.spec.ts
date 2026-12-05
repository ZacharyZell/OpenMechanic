/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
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

function addDaysYmd(ymd: string, delta: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function formatYmdToMdy(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${m}/${d}/${y}`;
}

function parseCsvRows(csvText: string): string[][] {
  const lines = csvText.split('\r\n').filter((l) => l.length > 0);
  return lines.map((line) => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        cells.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current);
    return cells;
  });
}

async function saveZ71Screenshot(page: Page, filename: string, fullPage = false): Promise<string> {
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

async function authedApiJson<T>(
  page: Page,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; data: T }> {
  return page.evaluate(
    async ({ path: reqPath, init: reqInit }) => {
      const hasBody = reqInit.body !== undefined;
      const res = await fetch(reqPath, {
        method: reqInit.method ?? 'GET',
        credentials: 'include',
        headers: {
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
          ...(reqInit.headers ?? {}),
        },
        body: hasBody ? JSON.stringify(reqInit.body) : undefined,
      });
      const text = await res.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: res.status, data: data as T };
    },
    { path, init },
  );
}

async function authedApiText(
  page: Page,
  path: string,
): Promise<{ status: number; body: string; contentType: string | null }> {
  return page.evaluate(async (reqPath) => {
    const res = await fetch(reqPath, { credentials: 'include' });
    const body = await res.text();
    return { status: res.status, body, contentType: res.headers.get('content-type') };
  }, path);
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
  selectorScope?: string,
): Promise<void> {
  const smallTargets = await page.evaluate(
    ({ minSize, scope }) => {
      const root =
        (scope ? document.querySelector(scope) : null) ??
        document.querySelector('[role="dialog"]') ??
        document.querySelector('main') ??
        document.body;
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
        if (rect.width < minSize - 0.5 || rect.height < minSize - 0.5) {
          violations.push({
            tag: measureEl.tagName.toLowerCase(),
            text: (
              measureEl.innerText ||
              measureEl.getAttribute('aria-label') ||
              measureEl.getAttribute('data-testid') ||
              ''
            )
              .trim()
              .slice(0, 60),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }
      }
      return violations;
    },
    { minSize: minPx, scope: selectorScope },
  );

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
      document.querySelectorAll<HTMLElement>(
        'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]), select, textarea',
      ),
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

describe('V1.26 Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon–Fri ADP/PTO (Z71)', () => {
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
  let todayDate = '';

  beforeAll(async () => {
    mkdirSync(BRAIN_SCREENSHOT_DIR, { recursive: true });
    mkdirSync(DOCS_SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v126-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v126-e2e-'));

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

    todayDate = (
      await adminPool.query<{ today_date: string }>(
        `SELECT ((now() AT TIME ZONE COALESCE(timezone, 'America/Los_Angeles'))::date)::text AS today_date
         FROM public.shops WHERE id = $1 LIMIT 1`,
        [seed.shopAId],
      )
    ).rows[0]!.today_date;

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
    await Promise.allSettled([
      appPool?.end(),
      portalPool?.end(),
      adminPool?.end(),
    ]);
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
    'Part 1 (Sidebar, RBAC & Daily Closeout): CounterShell 1280x800 fold, TECH 403s, BOOKKEEPER parity, $5 short-pay mismatch, Owner flag/resolve, QBD .iif zero-sum check & Make Deposits sheet',
    async () => {
      // 1A. OWNER CounterShell 1280x800 fold check + create a $5.00 short-paid Cash RO today
      const ownerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const ownerPage = await ownerCtx.newPage();
      let shortRoId = '';
      let shortRoNumber = 0;

      try {
        await loginDemoButton(ownerPage, webUrl, 'demo-owner-login', '/counter');
        await ownerPage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await ownerPage.setViewportSize({ width: 1280, height: 800 });
        await ownerPage.getByTestId('z71-closeout-page').waitFor({ state: 'visible' });

        // CounterShell Simple mode at 1280x800: topLinkCount <= 10 & scrollHeight <= clientHeight + 2
        await ownerPage.getByTestId('nav-closeout').waitFor({ state: 'visible' });
        const navMetrics = await ownerPage.evaluate(() => {
          const nav = document.querySelector('aside nav');
          const topLinks = document.querySelectorAll('aside nav > div:first-child a');
          return {
            topLinkCount: topLinks.length,
            scrollHeight: nav?.scrollHeight ?? 0,
            clientHeight: nav?.clientHeight ?? 0,
          };
        });
        expect(navMetrics.topLinkCount).toBeLessThanOrEqual(10);
        expect(navMetrics.scrollHeight).toBeLessThanOrEqual(navMetrics.clientHeight + 2);

        // Create a $5.00 short-paid Cash RO today via API for mismatch alert QA
        const custRes = await authedApiJson<{ customer: { id: string } }>(
          ownerPage,
          '/api/v1/customers',
          {
            method: 'POST',
            body: { first_name: 'Marcus', last_name: 'Shortpay' },
          },
        );
        expect(custRes.status).toBe(201);
        const custId = custRes.data.customer.id;

        const vehRes = await authedApiJson<{ vehicle: { id: string } }>(
          ownerPage,
          '/api/v1/vehicles',
          {
            method: 'POST',
            body: { customer_id: custId, year: 2020, make: 'Honda', model: 'Civic' },
          },
        );
        expect(vehRes.status).toBe(201);

        const roRes = await authedApiJson<{
          repair_order: { id: string; ro_number: number };
        }>(ownerPage, '/api/v1/repair-orders', {
          method: 'POST',
          body: {
            customer_id: custId,
            vehicle_id: vehRes.data.vehicle.id,
            odometer_in: 52000,
            customer_concern: 'Cash short-pay mismatch test',
          },
        });
        expect(roRes.status).toBe(201);
        shortRoId = roRes.data.repair_order.id;
        shortRoNumber = roRes.data.repair_order.ro_number;

        const jobRes = await authedApiJson<{ job: { id: string } }>(
          ownerPage,
          `/api/v1/repair-orders/${shortRoId}/jobs`,
          { method: 'POST', body: { title: 'Front Brake Pad Replacement' } },
        );
        const jobId = jobRes.data.job.id;

        await authedApiJson(ownerPage, `/api/v1/repair-orders/${shortRoId}/line-items`, {
          method: 'POST',
          body: {
            job_id: jobId,
            line_type: 'PART',
            description: 'Ceramic Front Brake Pads',
            qty: 1,
            unit_cost_cents: 4500,
            unit_price_cents: 10000,
          },
        });

        const revRes = await authedApiJson<{ portalToken: string }>(
          ownerPage,
          `/api/v1/repair-orders/${shortRoId}/revisions`,
          { method: 'POST', body: { revision_type: 'INITIAL_ESTIMATE' } },
        );

        await authedApiJson(
          ownerPage,
          `/api/v1/portal/${revRes.data.portalToken}/authorize`,
          {
            method: 'POST',
            body: {
              authorizer_name: 'Marcus Shortpay',
              authorizer_contact: '+14155550194',
              old_parts_return_ack: true,
              signature_svg: '<svg/>',
              decisions: [{ job_id: jobId, decision: 'AUTHORIZED' }],
            },
          },
        );

        const invRes = await authedApiJson<{
          invoice: { id: string; grand_total_cents: number | string };
        }>(ownerPage, `/api/v1/repair-orders/${shortRoId}/finalize-invoice`, {
          method: 'POST',
          body: { odometer_out: 52002 },
        });
        expect(invRes.status).toBe(201);
        const invId = invRes.data.invoice.id;
        const invTotal = Number(invRes.data.invoice.grand_total_cents);

        const pmtRes = await authedApiJson(ownerPage, `/api/v1/invoices/${invId}/payments`, {
          method: 'POST',
          headers: { 'idempotency-key': `shortpay-e2e-${shortRoNumber}` },
          body: { provider: 'CASH', tender_type: 'CASH', amount_cents: invTotal - 500 },
        });
        expect(pmtRes.status).toBe(201);
      } finally {
        await ownerCtx.close();
      }

      // 1B. TECH RBAC check: counter-tech-forbidden on /counter/closeout & 403 across V1.26 endpoints
      const techCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const techPage = await techCtx.newPage();
      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');
        await techPage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await techPage.getByTestId('counter-tech-forbidden').waitFor({ state: 'visible' });

        for (const restrictedPath of [
          '/api/v1/closeout',
          `/api/v1/closeout/${todayDate}/deposit.iif`,
          '/api/v1/reports/sales-tax',
          '/api/v1/payroll/pto/profiles',
          '/api/v1/payroll/pto/requests',
          '/api/v1/payroll/timecard-grid',
        ]) {
          const r = await authedApiJson(techPage, restrictedPath);
          expect(r.status, `TECH must receive 403 on ${restrictedPath}`).toBe(403);
        }
      } finally {
        await techCtx.close();
      }

      // 1C. BOOKKEEPER workbench: stage20-v118 RBAC parity + Daily Closeout + .iif parser + Make Deposits sheet
      const bkCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const bkPage = await bkCtx.newPage();
      try {
        await loginWithEmail(bkPage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);

        // Verify stage20-v118 BOOKKEEPER RBAC parity on /counter/payroll
        await bkPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await bkPage.getByTestId('z63-counter-payroll').waitFor({ state: 'visible' });
        expect(await bkPage.getByTestId('payroll-run-this-week-btn').count()).toBe(0);
        expect(await bkPage.getByTestId('payroll-approve-btn').count()).toBe(0);
        expect(await bkPage.getByTestId('payroll-lock-btn').count()).toBe(0);
        expect(await bkPage.getByTestId('payroll-void-btn').count()).toBe(0);
        await bkPage.getByTestId('payroll-timecard-grid-tab').waitFor({ state: 'visible' });
        await bkPage.getByTestId('payroll-pto-tab').waitFor({ state: 'visible' });
        await bkPage.getByTestId('payroll-export-adp-v126-btn').waitFor({ state: 'visible' });
        await bkPage.getByTestId('z71-qbd-payroll-journal').waitFor({ state: 'visible' });

        // Navigate to /counter/closeout
        await bkPage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await bkPage.setViewportSize({ width: 1440, height: 900 });
        await bkPage.getByTestId('z71-closeout-kpi-strip').waitFor({ state: 'visible' });

        // Verify KPI totals & $5.00 mismatch alert + RO rows
        const ccText = await bkPage.getByTestId('closeout-cc-batch-total').innerText();
        const chkText = await bkPage.getByTestId('closeout-checks-total').innerText();
        const cashText = await bkPage.getByTestId('closeout-cash-total').innerText();
        const arText = await bkPage.getByTestId('closeout-on-account-total').innerText();
        expect(ccText).toContain('$1,459.75'); // 674.75 + 785.00
        expect(chkText).toContain('$252.25');
        expect(cashText).toMatch(/\$404\./); // 300.00 + (invTotal - 5.00)
        expect(arText).toContain('$1,192.00'); // 792.00 + 400.00

        await bkPage.getByTestId('closeout-mismatch-alert').waitFor({ state: 'visible' });
        await bkPage.getByTestId(`closeout-mismatch-badge-${shortRoNumber}`).waitFor({
          state: 'visible',
        });

        // Verify RO #1120 OK
        await bkPage.getByTestId('closeout-verify-ro-1120').click();
        await waitForTextMatch(bkPage.getByTestId('closeout-ro-status-1120'), /Audited/i);

        // Capture Screenshot 1: Z71-closeout-workbench-1440.png
        await setTheme(bkPage, 'daylight');
        await bkPage.setViewportSize({ width: 1440, height: 900 });
        await bkPage.waitForTimeout(180);
        await saveZ71Screenshot(bkPage, 'Z71-closeout-workbench-1440.png', false);

        // Flag short-paid RO for Owner
        await bkPage.getByTestId(`closeout-flag-ro-${shortRoNumber}`).click();
        await bkPage.getByTestId('z71-closeout-flag-modal').waitFor({ state: 'visible' });
        await bkPage
          .getByTestId('closeout-flag-note-input')
          .fill('Cash drawer $5.00 short vs invoice total');
        await bkPage.getByTestId('closeout-flag-submit-btn').click();
        await waitForTextMatch(
          bkPage.getByTestId(`closeout-ro-status-${shortRoNumber}`),
          /Flagged for Owner/i,
        );

        // Toggle 5-column Make Deposits preview sheet
        await bkPage.getByTestId('closeout-preview-sheet-btn').click();
        const sheet = bkPage.getByTestId('z71-make-deposits-sheet');
        await sheet.waitFor({ state: 'visible' });
        const sheetText = await sheet.innerText();
        for (const colHeader of [
          'Received From / RO #',
          'From Account',
          'Memo',
          'Chk No. / Method',
          'Amount',
        ]) {
          expect(sheetText).toContain(colHeader);
        }
        expect(sheetText).toContain('Excluded On-Account / Fleet A/R');
        expect(sheetText).toContain('Flagged for Owner');

        // Capture Screenshot 2: Z71-closeout-flag-print-sheet.png (scroll sheet cleanly into view)
        await sheet.scrollIntoViewIfNeeded();
        await bkPage.waitForTimeout(160);
        await saveZ71Screenshot(bkPage, 'Z71-closeout-flag-print-sheet.png', false);

        // Line-by-line QBD Deposit .iif verification
        const iifRes = await authedApiText(
          bkPage,
          `/api/v1/closeout/${todayDate}/deposit.iif`,
        );
        expect(iifRes.status).toBe(200);
        expect(iifRes.body).toContain('\r\n');
        expect(iifRes.body).not.toContain('PO-NBF-1122');
        expect(iifRes.body).not.toContain('Bayshore Logistics');
        expect(iifRes.body).not.toContain('WARR-ESC-908');

        const expectedMdy = formatYmdToMdy(todayDate);
        const iifLines = iifRes.body.split('\r\n').filter(Boolean);
        let inBlock = false;
        let blockSumCents = 0n;
        let blocksCount = 0;
        for (const line of iifLines) {
          const cols = line.split('\t');
          if (cols[0] === 'TRNS') {
            inBlock = true;
            expect(cols[3]).toBe(expectedMdy);
            blockSumCents = BigInt(Math.round(Number(cols[6]) * 100));
          } else if (cols[0] === 'SPL' && inBlock) {
            expect(cols[3]).toBe(expectedMdy);
            blockSumCents += BigInt(Math.round(Number(cols[6]) * 100));
          } else if (cols[0] === 'ENDTRNS' && inBlock) {
            expect(blockSumCents).toBe(0n);
            blocksCount += 1;
            inBlock = false;
          }
        }
        expect(blocksCount).toBe(3);

        // Open flags block Close Day without acknowledge_flags
        const blockedClose = await authedApiJson<{ code: string }>(
          bkPage,
          `/api/v1/closeout/${todayDate}/close`,
          { method: 'POST', body: { bookkeeper_notes: 'Should block' } },
        );
        expect(blockedClose.status).toBe(422);
        expect(blockedClose.data.code).toBe('CLOSEOUT_OPEN_FLAGS');

        // Accessibility & Responsive check on /counter/closeout
        await assertZeroSub12PxText(bkPage, '/counter/closeout');
        await assertFullAxeLightAndDark(bkPage, '/counter/closeout');
        await assertZeroHorizontalOverflowAllViewports(bkPage, '/counter/closeout');

        // Capture Screenshot 8: Z71-closeout-mobile-390.png
        await setTheme(bkPage, 'daylight');
        await bkPage.setViewportSize({ width: 390, height: 844 });
        await bkPage.evaluate(() => window.scrollTo(0, 0));
        await bkPage.waitForTimeout(180);
        await saveZ71Screenshot(bkPage, 'Z71-closeout-mobile-390.png', false);
      } finally {
        await bkCtx.close();
      }

      // Owner resolves flag -> Bookkeeper closes day
      const ownerResolveCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const ownerResolvePage = await ownerResolveCtx.newPage();
      try {
        await loginDemoButton(ownerResolvePage, webUrl, 'demo-owner-login', '/counter');
        await ownerResolvePage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await ownerResolvePage.getByTestId(`closeout-resolve-ro-${shortRoNumber}`).click();
        await ownerResolvePage.getByTestId('z71-closeout-resolve-modal').waitFor({ state: 'visible' });
        await ownerResolvePage
          .getByTestId('closeout-resolve-note-input')
          .fill('Approved $5 petty cash till adjustment');
        await ownerResolvePage.getByTestId('closeout-resolve-submit-btn').click();
        await waitForTextMatch(
          ownerResolvePage.getByTestId(`closeout-ro-status-${shortRoNumber}`),
          /Audited/i,
        );
      } finally {
        await ownerResolveCtx.close();
      }

      const bkCloseCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const bkClosePage = await bkCloseCtx.newPage();
      try {
        await loginWithEmail(bkClosePage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        await bkClosePage.goto(`${webUrl}/counter/closeout`, { waitUntil: 'networkidle' });
        await bkClosePage.getByTestId('closeout-close-day-btn').click();
        await bkClosePage.getByTestId('z71-closeout-close-day-modal').waitFor({ state: 'visible' });
        await bkClosePage
          .getByTestId('closeout-notes-input')
          .fill('Daily deposit balanced and closed');
        await bkClosePage.getByTestId('closeout-confirm-close-day-btn').click();
        await waitForTextMatch(bkClosePage.getByTestId('closeout-batch-status'), /Closed/i);
      } finally {
        await bkCloseCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 2 (CA CDTFA-401-A Monthly Sales Tax): /counter/reports ?month=YYYY-MM breakdown, Line 1-19 worksheet, reseller certs, flat 1-row-per-RO CSV & zero Core/Tire/Fleet columns',
    async () => {
      const bkCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const bkPage = await bkCtx.newPage();
      try {
        await loginWithEmail(bkPage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        await bkPage.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
        await bkPage.setViewportSize({ width: 1440, height: 900 });

        await bkPage.getByTestId('reports-open-closeout-link').waitFor({ state: 'visible' });
        const taxCard = bkPage.getByTestId('z71-cdtfa-sales-tax');
        await taxCard.waitFor({ state: 'visible' });

        const monthStr = todayDate.slice(0, 7);
        await bkPage.getByTestId('sales-tax-month-input').fill(monthStr);
        await bkPage.waitForTimeout(300);

        const breakdownText = await bkPage.getByTestId('cdtfa-category-breakdown').innerText();
        expect(breakdownText).toContain('Parts (Taxable)');
        expect(breakdownText).toContain('Labor (Repair + Diagnostic Combined)');
        expect(breakdownText).toContain('Shop Supplies');
        expect(breakdownText).toContain('Hazmat / Environmental Fees');
        expect(breakdownText).toContain('Sublet (Taxable)');
        expect(breakdownText).toContain('Sublet (Non-Taxable)');
        expect(breakdownText).toContain('Sales to Resellers');
        expect(breakdownText).not.toMatch(/\bCore\b|\bTire\b|\bBattery\b|\bFleet\b/i);

        const worksheetText = await bkPage.getByTestId('cdtfa-401a-worksheet').innerText();
        expect(worksheetText).toContain('Line 1 · Total Gross Sales');
        expect(worksheetText).toContain('Sec. A Line 4 · Sales for Resale');
        expect(worksheetText).toContain('Sec. A Line 6 · Non-Taxable Labor');
        expect(worksheetText).toContain('Line 12 · Net Taxable Transactions');
        expect(worksheetText).toContain('Line 19 · Total Tax Due');

        const resellerText = await bkPage.getByTestId('cdtfa-reseller-table').innerText();
        expect(resellerText).toContain('Apex Independent Garage');
        expect(resellerText).toContain('SR-EA-248105-91');

        // Capture Screenshot 3: Z71-reports-cdtfa-sales-tax-1440.png
        await setTheme(bkPage, 'daylight');
        await taxCard.scrollIntoViewIfNeeded();
        await bkPage.waitForTimeout(160);
        await saveZ71Screenshot(bkPage, 'Z71-reports-cdtfa-sales-tax-1440.png', false);

        // Verify 1-page print button invokes window.print() cleanly
        const printed = await bkPage.evaluate(() => {
          let called = false;
          window.print = () => {
            called = true;
          };
          const btn = document.querySelector<HTMLButtonElement>(
            '[data-testid="print-sales-tax-summary-btn"]',
          );
          btn?.click();
          return called;
        });
        expect(printed).toBe(true);

        // Parse & verify flat 1-row-per-RO CSV export
        const reportRes = await authedApiJson<{ invoices: Array<{ invoice_id: string }> }>(
          bkPage,
          `/api/v1/reports/sales-tax?month=${monthStr}`,
        );
        expect(reportRes.status).toBe(200);
        const csvRes = await authedApiText(
          bkPage,
          `/api/v1/reports/sales-tax?month=${monthStr}&format=csv`,
        );
        expect(csvRes.status).toBe(200);
        expect(csvRes.body).toContain('\r\n');
        const rows = parseCsvRows(csvRes.body);
        const header = rows[0]!;
        expect(header.join(',')).toBe(
          'Period,RO #,Invoice #,Finalized Date,Customer Name,Resale Cert #,Parts (Taxable),Labor (Repair+Diag Non-Taxable),Shop Supplies,Hazmat / Env Fees,Sublet (Taxable),Sublet (Non-Taxable),Sales to Resellers,Discounts,Net Taxable Sales,Tax Collected,Invoice Gross Total',
        );
        expect(header.join(',')).not.toMatch(/core|tire|battery|fleet/i);
        expect(rows.length - 1).toBe(reportRes.data.invoices.length);
        expect(csvRes.body).toContain('SR-EA-248105-91');

        await assertZeroSub12PxText(bkPage, '/counter/reports');
        await assertFullAxeLightAndDark(bkPage, '/counter/reports');
        await assertZeroHorizontalOverflowAllViewports(bkPage, '/counter/reports');
      } finally {
        await bkCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 3 (Bay Time Off, PTO Engine, Mon–Fri Timecard Grid, ADP RUN CSV & QBD Payroll Journal): End-to-end PTO lifecycle, Jan-1 40h Sick reset, punch editor, ADP/QBD exports & remaining Z71 screenshots',
    async () => {
      // Fetch THIS_WEEK Mon-Fri dates via API as bookkeeper first
      let thisWeekStart = '';
      let thisWeekEnd = '';
      let tuesdayDate = '';
      let wednesdayDate = '';

      const initCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const initPage = await initCtx.newPage();
      try {
        await loginWithEmail(initPage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        const gridRes = await authedApiJson<{ period_start: string; period_end: string }>(
          initPage,
          `/api/v1/payroll/timecard-grid?week=${todayDate}`,
        );
        expect(gridRes.status).toBe(200);
        thisWeekStart = gridRes.data.period_start;
        thisWeekEnd = gridRes.data.period_end;
        tuesdayDate = addDaysYmd(thisWeekStart, 1);
        wednesdayDate = addDaysYmd(thisWeekStart, 2);
      } finally {
        await initCtx.close();
      }

      // 3A. Bay Technician submits Vacation + Sick PTO requests at 390x844 and 344x740
      const techCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
      });
      const techPage = await techCtx.newPage();
      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');
        await techPage.setViewportSize({ width: 390, height: 844 });
        await techPage.getByTestId('bay-time-off-btn').waitFor({ state: 'visible' });
        await assertTapTargetsMinSize(techPage, '/bay (390x844)', 44);

        await techPage.getByTestId('bay-time-off-btn').click();
        const modal = techPage.getByTestId('z71-bay-time-off-modal');
        await modal.waitFor({ state: 'visible' });
        await techPage.getByTestId('bay-pto-sick-card').waitFor({ state: 'visible' });
        await techPage.getByTestId('bay-pto-vacation-card').waitFor({ state: 'visible' });

        // Verify >= 48px interactive tap targets on PTO modal at 390x844 and 344x740
        for (const vp of [
          { width: 390, height: 844 },
          { width: 344, height: 740 },
        ]) {
          await techPage.setViewportSize(vp);
          await techPage.waitForTimeout(100);
          await assertMobileInputsAtLeast16Px(
            techPage,
            `/bay Time Off modal (${vp.width}x${vp.height})`,
          );
          for (const btnId of [
            'bay-pto-type-sick',
            'bay-pto-type-vacation',
            'bay-pto-hours-4h',
            'bay-pto-hours-8h',
            'bay-pto-submit-btn',
          ]) {
            const box = await techPage.getByTestId(btnId).boundingBox();
            expect(box, `${btnId} must have boundingBox`).not.toBeNull();
            expect(box!.height, `${btnId} height >= 48px at ${vp.width}`).toBeGreaterThanOrEqual(48);
          }
        }

        await techPage.setViewportSize({ width: 390, height: 844 });
        await techPage.getByTestId('bay-pto-type-vacation').click();
        await techPage.getByTestId('bay-pto-date-input').fill(tuesdayDate);
        await techPage.getByTestId('bay-pto-hours-4h').click();
        await techPage.getByTestId('bay-pto-reason-input').fill('Family appointment Tuesday');
        await techPage.getByTestId('bay-pto-submit-btn').click();
        await techPage.getByTestId('bay-pto-form-success').waitFor({ state: 'visible' });

        // Capture Screenshot 7: Z71-bay-time-off-modal-390.png
        await setTheme(techPage, 'daylight');
        await techPage.setViewportSize({ width: 390, height: 844 });
        await techPage.waitForTimeout(160);
        await saveZ71Screenshot(techPage, 'Z71-bay-time-off-modal-390.png', false);

        // Also submit a 4h SICK request on Wednesday of THIS_WEEK so ADP RUN CSV exercises both SICK and VAC codes
        await techPage.getByTestId('bay-pto-type-sick').click();
        await techPage.getByTestId('bay-pto-date-input').fill(wednesdayDate);
        await techPage.getByTestId('bay-pto-hours-4h').click();
        await techPage.getByTestId('bay-pto-reason-input').fill('Dental checkup Wednesday');
        await techPage.getByTestId('bay-pto-submit-btn').click();
        await techPage.getByTestId('bay-pto-form-success').waitFor({ state: 'visible' });

        await techPage.keyboard.press('Escape');
        await assertZeroSub12PxText(techPage, '/bay');
        await assertFullAxeLightAndDark(techPage, '/bay');
        await assertZeroHorizontalOverflowAllViewports(techPage, '/bay');
      } finally {
        await techCtx.close();
      }

      // 3B. Bookkeeper operates Mon-Fri Timecard Grid + PTO & Milestones
      const bkCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const bkPage = await bkCtx.newPage();
      try {
        await loginWithEmail(bkPage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        await bkPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await bkPage.setViewportSize({ width: 1440, height: 900 });
        await bkPage.getByTestId('z71-mon-fri-payday-badge').waitFor({ state: 'visible' });

        // Tab: Mon-Fri Timecard Grid
        await bkPage.getByTestId('payroll-timecard-grid-tab').click();
        await bkPage.getByTestId('z71-timecard-grid-section').waitFor({ state: 'visible' });
        await bkPage.getByTestId('timecard-grid-range-badge').waitFor({ state: 'visible' });
        await bkPage.getByTestId('timecard-grid-payday-badge').waitFor({ state: 'visible' });

        // Click tech's Monday cell -> add missed 8.00h SHIFT_CLOCK punch -> save -> reopen & patch +30m
        const mondayCell = bkPage.getByTestId(`timecard-cell-${seed.techAId}-${thisWeekStart}`);
        const initialCellText = await mondayCell.innerText();
        const initialHoursMatch = /(\d+\.\d{2})h/.exec(initialCellText);
        const initialHundredths = initialHoursMatch
          ? Math.round(Number.parseFloat(initialHoursMatch[1]!) * 100)
          : 0;
        const expectedAfterAdd = ((initialHundredths + 800) / 100).toFixed(2);
        const expectedAfterPatch = ((initialHundredths + 850) / 100).toFixed(2);

        await mondayCell.click();
        await bkPage.getByTestId('z71-timecard-punch-modal').waitFor({ state: 'visible' });
        await bkPage.getByTestId('timecard-punch-selector').selectOption('__NEW__');
        await bkPage.getByTestId('timecard-punch-start-input').fill(`${thisWeekStart}T08:00`);
        await bkPage.getByTestId('timecard-punch-end-input').fill(`${thisWeekStart}T16:00`);
        await bkPage
          .getByTestId('timecard-punch-reason-input')
          .fill('Added missed Monday shift for weekly payroll');
        await bkPage.getByTestId('timecard-punch-save-btn').click();
        await waitForTextMatch(mondayCell, expectedAfterAdd);

        // Reopen cell, pick the SHIFT_CLOCK punch, and verify PATCH flow
        await mondayCell.click();
        await bkPage.getByTestId('z71-timecard-punch-modal').waitFor({ state: 'visible' });
        const shiftOptionValue = await bkPage
          .getByTestId('timecard-punch-selector')
          .locator('option', { hasText: /SHIFT_CLOCK/ })
          .last()
          .getAttribute('value');
        expect(shiftOptionValue).toBeTruthy();
        await bkPage.getByTestId('timecard-punch-selector').selectOption(shiftOptionValue!);
        await bkPage.getByTestId('timecard-punch-end-input').fill(`${thisWeekStart}T16:30`);
        await bkPage
          .getByTestId('timecard-punch-reason-input')
          .fill('Adjusted Monday clock-out by 30m');
        await bkPage.getByTestId('timecard-punch-save-btn').click();
        await waitForTextMatch(mondayCell, expectedAfterPatch);

        // Capture Screenshot 4: Z71-payroll-mon-fri-timecard-grid.png
        await setTheme(bkPage, 'daylight');
        await bkPage.setViewportSize({ width: 1440, height: 900 });
        await bkPage.waitForTimeout(160);
        await saveZ71Screenshot(bkPage, 'Z71-payroll-mon-fri-timecard-grid.png', false);

        // Tab: PTO & Milestones
        await bkPage.getByTestId('payroll-pto-tab').click();
        await bkPage.getByTestId('z71-pto-milestones-section').waitFor({ state: 'visible' });
        await bkPage.getByTestId('pto-requests-inbox').waitFor({ state: 'visible' });

        // Fetch requests via API to identify exact IDs to Approve (THIS_WEEK Vac & Sick) & Deny (seeded next_week_wed Sick)
        const reqsRes = await authedApiJson<{
          requests: Array<{
            id: string;
            pto_type: string;
            request_date: string;
            status: string;
            reason: string;
          }>;
        }>(bkPage, '/api/v1/payroll/pto/requests?status=PENDING');
        expect(reqsRes.status).toBe(200);

        const thisWeekVacReq = reqsRes.data.requests.find(
          (r) => r.request_date === tuesdayDate && r.pto_type === 'VACATION',
        )!;
        const thisWeekSickReq = reqsRes.data.requests.find(
          (r) => r.request_date === wednesdayDate && r.pto_type === 'SICK',
        )!;
        const seededPendingSick = reqsRes.data.requests.find(
          (r) => r.reason.includes('Dental appointment and follow-up recovery'),
        );
        expect(thisWeekVacReq).toBeDefined();
        expect(thisWeekSickReq).toBeDefined();

        // Approve both THIS_WEEK requests via UI
        await bkPage.getByTestId(`pto-approve-${thisWeekVacReq.id}`).click();
        await waitForTextMatch(
          bkPage.getByTestId(`pto-request-row-${thisWeekVacReq.id}`),
          /Approved/i,
        );
        await bkPage.getByTestId(`pto-approve-${thisWeekSickReq.id}`).click();
        await waitForTextMatch(
          bkPage.getByTestId(`pto-request-row-${thisWeekSickReq.id}`),
          /Approved/i,
        );

        // Deny seeded future pending request via UI
        if (seededPendingSick) {
          await bkPage.getByTestId(`pto-deny-${seededPendingSick.id}`).click();
          await waitForTextMatch(
            bkPage.getByTestId(`pto-request-row-${seededPendingSick.id}`),
            /Denied/i,
          );
        }

        // Verify Vacation carryover vs Jan-1 40h Sick Reset (expires unused prior sick balance -> 2,400 mins = 40.00h)
        const profilesBeforeReset = await authedApiJson<{
          profiles: Array<{
            user_id: string;
            sick_balance_minutes: number;
            vacation_balance_minutes: number;
          }>;
        }>(bkPage, '/api/v1/payroll/pto/profiles');
        const techBeforeReset = profilesBeforeReset.data.profiles.find(
          (p) => p.user_id === seed.techAId,
        )!;
        expect(techBeforeReset.sick_balance_minutes).toBeLessThan(2400); // used 4h -> 1680m

        const nextResetYear = String(new Date().getFullYear() + 1);
        await bkPage.getByTestId('pto-reset-year-input').fill(nextResetYear);
        await bkPage.getByTestId('pto-run-jan1-reset-btn').click();
        await waitForTextMatch(
          bkPage.getByTestId('payroll-notice-banner'),
          /Jan 1 40h CA Sick Leave reset complete/i,
        );

        const profilesAfterReset = await authedApiJson<{
          profiles: Array<{
            user_id: string;
            sick_balance_minutes: number;
            vacation_balance_minutes: number;
          }>;
        }>(bkPage, '/api/v1/payroll/pto/profiles');
        const techAfterReset = profilesAfterReset.data.profiles.find(
          (p) => p.user_id === seed.techAId,
        )!;
        expect(techAfterReset.sick_balance_minutes).toBe(2400); // 40.00h exact, zero rollover
        expect(techAfterReset.vacation_balance_minutes).toBe(
          techBeforeReset.vacation_balance_minutes,
        ); // Vacation carried over untouched!

        // Run weekly vacation accrual
        await bkPage.getByTestId('pto-accrue-date-input').fill(addDaysYmd(thisWeekEnd, 14));
        await bkPage.getByTestId('pto-accrue-vacation-btn').click();
        await waitForTextMatch(
          bkPage.getByTestId('payroll-notice-banner'),
          /Weekly vacation accrual synced/i,
        );

        // Capture Screenshot 5: Z71-payroll-pto-inbox-milestones.png
        await setTheme(bkPage, 'daylight');
        await bkPage.setViewportSize({ width: 1440, height: 900 });
        await bkPage.waitForTimeout(160);
        await saveZ71Screenshot(bkPage, 'Z71-payroll-pto-inbox-milestones.png', false);
      } finally {
        await bkCtx.close();
      }

      // 3C. OWNER runs THIS_WEEK payroll period, approves & locks it so approved SICK + VAC flow into ADP & QBD Journal
      let thisWeekPeriodId = '';
      const ownerPayrollCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const ownerPayrollPage = await ownerPayrollCtx.newPage();
      try {
        await loginDemoButton(ownerPayrollPage, webUrl, 'demo-owner-login', '/counter');
        await ownerPayrollPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await ownerPayrollPage.getByTestId('payroll-run-this-week-btn').click();
        await waitForTextMatch(
          ownerPayrollPage.getByTestId(`payroll-line-row-${seed.techAId}`),
          /Sick.*4\.00h|Vac.*4\.00h/i,
        );
        await ownerPayrollPage.getByTestId('payroll-approve-btn').click();
        await ownerPayrollPage.getByTestId('payroll-lock-btn').waitFor({ state: 'visible' });
        await ownerPayrollPage.getByTestId('payroll-lock-btn').click();
        await waitForTextMatch(ownerPayrollPage.getByTestId('payroll-notice-banner'), /LOCKED/i);

        const periodsList = await authedApiJson<{
          periods: Array<{ id: string; period_start: string; status: string }>;
        }>(ownerPayrollPage, '/api/v1/payroll/periods');
        thisWeekPeriodId = periodsList.data.periods.find(
          (p) => p.period_start === thisWeekStart && p.status === 'LOCKED',
        )!.id;
      } finally {
        await ownerPayrollCtx.close();
      }

      // 3D. BOOKKEEPER inspects Pay Periods & Review -> ADP RUN CSV & QBD Payroll Journal + Screenshot 6 + Accessibility
      const bkVerifyCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const bkVerifyPage = await bkVerifyCtx.newPage();
      try {
        await loginWithEmail(bkVerifyPage, webUrl, 'bookkeeper@shopa.local', BOOKKEEPER_CRED);
        await bkVerifyPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await bkVerifyPage.setViewportSize({ width: 1440, height: 900 });
        await bkVerifyPage.getByTestId(`payroll-period-pill-${thisWeekPeriodId}`).click();

        const qbdCard = bkVerifyPage.getByTestId('z71-qbd-payroll-journal');
        await qbdCard.waitFor({ state: 'visible' });
        await waitForTextMatch(qbdCard, /Balanced \(Debits = Credits\)/i);

        // Verify ADP RUN CSV (Row 1 headers, \r\n, SICK & VAC hours)
        const adpRes = await authedApiText(
          bkVerifyPage,
          `/api/v1/payroll/periods/${thisWeekPeriodId}/adp.csv`,
        );
        expect(adpRes.status).toBe(200);
        expect(adpRes.body).toContain('\r\n');
        const adpLines = adpRes.body.split('\r\n').filter(Boolean);
        expect(adpLines[0]).toBe(
          'Co Code,Batch ID,File #,Employee Name,Reg Hours,O/T Hours,Hours 3 Code,Hours 3 Amount,Hours 4 Code,Hours 4 Amount,Hours 5 Code,Hours 5 Amount,Hours 6 Code,Hours 6 Amount,Earnings 3 Code,Earnings 3 Amount,Earnings 4 Code,Earnings 4 Amount',
        );
        expect(adpRes.body).toContain(',SICK,4.00,');
        expect(adpRes.body).toContain(',VAC,4.00,');

        // Verify QBD Payroll Journal balanced (debits === credits)
        const qbdRes = await authedApiJson<{
          balanced: boolean;
          total_debits_cents: number;
          total_credits_cents: number;
        }>(bkVerifyPage, `/api/v1/payroll/periods/${thisWeekPeriodId}/qbd-journal`);
        expect(qbdRes.status).toBe(200);
        expect(qbdRes.data.balanced).toBe(true);
        expect(qbdRes.data.total_debits_cents).toBeGreaterThan(0);
        expect(qbdRes.data.total_debits_cents).toBe(qbdRes.data.total_credits_cents);

        // Capture Screenshot 6: Z71-payroll-qbd-journal-adp.png
        await setTheme(bkVerifyPage, 'daylight');
        await qbdCard.scrollIntoViewIfNeeded();
        await bkVerifyPage.waitForTimeout(160);
        await saveZ71Screenshot(bkVerifyPage, 'Z71-payroll-qbd-journal-adp.png', false);

        // Accessibility & Responsive check on /counter/payroll
        await assertZeroSub12PxText(bkVerifyPage, '/counter/payroll');
        await assertFullAxeLightAndDark(bkVerifyPage, '/counter/payroll');
        await assertZeroHorizontalOverflowAllViewports(bkVerifyPage, '/counter/payroll');
      } finally {
        await bkVerifyCtx.close();
      }

      // Verify all 8 Z71 screenshots exist in BOTH directories
      const requiredShots = [
        'Z71-closeout-workbench-1440.png',
        'Z71-closeout-flag-print-sheet.png',
        'Z71-reports-cdtfa-sales-tax-1440.png',
        'Z71-payroll-mon-fri-timecard-grid.png',
        'Z71-payroll-pto-inbox-milestones.png',
        'Z71-payroll-qbd-journal-adp.png',
        'Z71-bay-time-off-modal-390.png',
        'Z71-closeout-mobile-390.png',
      ];
      for (const shot of requiredShots) {
        expect(existsSync(join(BRAIN_SCREENSHOT_DIR, shot)), `Missing brain ${shot}`).toBe(true);
        expect(existsSync(join(DOCS_SCREENSHOT_DIR, shot)), `Missing docs ${shot}`).toBe(true);
      }
    },
    180_000,
  );
});
