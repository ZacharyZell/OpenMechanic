/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDbPool,
  runMigrations,
  seedObjectiveCatalogs,
  seedTwoShops,
  seedV113DemoExtras,
  withTenantTx,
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
  saveLocatorCloseup,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/7efd8fff-9f28-4cf8-8c85-4e5eba92cec3/screenshots';

const FORBIDDEN_TECH_PAYROLL_LEAK_PATTERNS = [
  'unit_cost_cents',
  'avg_cost_cents',
  'min_gp_floor_bps',
  'parts_matrices',
  'tax_rate_ppm',
  'encrypted_config',
  'qbo_',
  'stripe_',
  'twilio_',
] as const;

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

async function loginWithEmail(
  page: Page,
  webUrl: string,
  email: string,
  password: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  const emailInput = page.locator('input[type="email"]');
  const passwordInput = page.locator('input[type="password"]');
  await emailInput.waitFor({ state: 'visible', timeout: 10_000 });
  await emailInput.fill(email);
  await passwordInput.fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('**/counter*');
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

async function readDownloadText(page: Page, triggerClick: () => Promise<void>): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), triggerClick()]);
  const filePath = await download.path();
  if (!filePath) {
    throw new Error('Expected Playwright download path to be non-null');
  }
  return readFileSync(filePath, 'utf8');
}

describe('V1.18 Weekly-First Payroll Engine, Pay Plans, CA § 226.2 & Self-Service Bay Stubs (Z63)', () => {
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

  const bookkeeperUser = {
    id: '',
    email: 'books-v118@shopa.local',
    password: ['demo', '1234'].join(''),
    name: 'Brook Ledger',
  };
  let openTimerId = '';
  let lockedPeriodId = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v118-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v118-e2e-'));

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

    const passHash = hashPasswordScrypt(bookkeeperUser.password);
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      // Seed BOOKKEEPER user in Shop A
      const roleRow = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'BOOKKEEPER' LIMIT 1`,
      );
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (
           organization_id, shop_id, email, password_hash, full_name, is_active
         ) VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [seed.orgAId, seed.shopAId, bookkeeperUser.email, passHash, bookkeeperUser.name],
      );
      bookkeeperUser.id = inserted.rows[0]!.id;
      await client.query(
        `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [seed.shopAId, bookkeeperUser.id, roleRow.rows[0]!.id],
      );

      // Seed deterministic THIS_WEEK time entries + one open timer for tech@shopa.local
      const testRoId = seed.shopARoIds[0]!;
      const jobRes = await client.query<{ id: string }>(
        `SELECT id FROM jobs WHERE shop_id = $1 AND ro_id = $2 LIMIT 1`,
        [seed.shopAId, testRoId],
      );
      const testJobId = jobRes.rows[0]?.id ?? null;

      await client.query(
        `DELETE FROM tech_time_entries
         WHERE shop_id = $1
           AND started_at >= (date_trunc('week', now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles') - interval '1 day'`,
        [seed.shopAId],
      );

      await client.query(
        `WITH win AS (
           SELECT (date_trunc('week', now() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone) AS wk_start
           FROM shops s WHERE s.id = $1::uuid
         )
         INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, job_id, started_at, ended_at, clocked_minutes, flagged_hours
         )
         SELECT $1::uuid, $2::uuid, 'JOB_WORK', $3::uuid, $4::uuid,
           GREATEST(win.wk_start + interval '2 minutes', now() - interval '180 minutes'),
           GREATEST(win.wk_start + interval '62 minutes', now() - interval '120 minutes'),
           60, 0.00
         FROM win
         UNION ALL
         SELECT $1::uuid, $2::uuid, 'REST_BREAK', NULL::uuid, NULL::uuid,
           GREATEST(win.wk_start + interval '63 minutes', now() - interval '115 minutes'),
           GREATEST(win.wk_start + interval '83 minutes', now() - interval '95 minutes'),
           20, 0.00
         FROM win
         UNION ALL
         SELECT $1::uuid, $2::uuid, 'NON_PRODUCTIVE_BREAK', NULL::uuid, NULL::uuid,
           GREATEST(win.wk_start + interval '84 minutes', now() - interval '90 minutes'),
           GREATEST(win.wk_start + interval '114 minutes', now() - interval '60 minutes'),
           30, 0.00
         FROM win
         UNION ALL
         SELECT $1::uuid, $2::uuid, 'MEAL_BREAK', NULL::uuid, NULL::uuid,
           GREATEST(win.wk_start + interval '115 minutes', now() - interval '55 minutes'),
           GREATEST(win.wk_start + interval '145 minutes', now() - interval '25 minutes'),
           30, 0.00
         FROM win
         UNION ALL
         SELECT $1::uuid, $2::uuid, 'FLAT_RATE_FLAG', $3::uuid, $4::uuid,
           GREATEST(win.wk_start + interval '146 minutes', now() - interval '20 minutes'),
           GREATEST(win.wk_start + interval '146 minutes', now() - interval '20 minutes'),
           0, 2.00
         FROM win`,
        [seed.shopAId, seed.techAId, testRoId, testJobId],
      );

      const openInsert = await client.query<{ id: string }>(
        `WITH win AS (
           SELECT (date_trunc('week', now() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone) AS wk_start
           FROM shops s WHERE s.id = $1::uuid
         )
         INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, job_id, started_at, ended_at, clocked_minutes, flagged_hours
         )
         SELECT $1::uuid, $2::uuid, 'JOB_WORK', $3::uuid, $4::uuid,
           GREATEST(win.wk_start + interval '147 minutes', now() - interval '10 minutes'),
           NULL, 0, 0.00
         FROM win
         RETURNING id`,
        [seed.shopAId, seed.techAId, testRoId, testJobId],
      );
      openTimerId = openInsert.rows[0]!.id;
    });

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
    'verifies OWNER /counter/payroll weekly settings, Pay Plans (FLAT_RATE_WITH_GUARANTEE & SALARY_PLUS_COMMISSION), Run This Week, CA § 226.2 columns, manual adjustment, open-timer 422 guard -> Approve -> Lock, Print Pay Stub, Gusto/ADP/QBO CSV exports & formula safety, Light/Dark sweeps & Z63 screenshots',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        acceptDownloads: true,
      });
      const page = await ctx.newPage();

      try {
        await loginDemoButton(page, webUrl, 'demo-owner-login', '/counter');

        // Verify /counter/reports Open Weekly Payroll shortcut exists and navigates cleanly
        await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
        const reportsPayrollLink = page.getByTestId('reports-open-payroll-link');
        await reportsPayrollLink.waitFor({ state: 'visible', timeout: 10_000 });

        // Navigate via CounterShell sidebar link to /counter/payroll
        await page.getByTestId('nav-payroll').click();
        await page.waitForURL('**/counter/payroll*');

        const payrollPage = page.getByTestId('z63-payroll-page');
        await payrollPage.waitFor({ state: 'visible', timeout: 10_000 });

        const weeklyBar = page.getByTestId('z63-weekly-bar');
        await waitForTextMatch(weeklyBar, /WEEKLY/i);
        await waitForTextMatch(weeklyBar, /Monday/i);
        await waitForTextMatch(
          page.getByTestId('payroll-226-disclaimer'),
          /Informational shop payroll and commission summary only/i,
        );

        // Verify default WEEKLY Mon-Sun settings in Payroll Settings modal
        await page.getByTestId('payroll-settings-btn').click();
        await page.getByTestId('z63-payroll-settings-modal').waitFor({ state: 'visible' });
        expect(await page.getByTestId('payroll-settings-cadence').inputValue()).toBe('WEEKLY');
        expect(await page.getByTestId('payroll-settings-week-start').inputValue()).toBe('1');
        await page.getByTestId('payroll-settings-save-btn').click();
        await page.getByTestId('z63-payroll-settings-modal').waitFor({ state: 'hidden' });

        await setTheme(page, 'daylight');
        await saveLocatorCloseup(weeklyBar, SCREENSHOT_DIR, 'Z63-PAYROLL-WEEKLY-BAR.png');

        // Edit Employee Pay Plans: tech@shopa.local -> FLAT_RATE_WITH_GUARANTEE, advisor@shopa.local -> SALARY_PLUS_COMMISSION (with formula external ID)
        await page.getByTestId('payroll-plans-tab').click();
        const plansSection = page.getByTestId('payroll-tab-plans');
        await plansSection.waitFor({ state: 'visible' });

        await page.getByTestId(`configure-plan-btn-${seed.techAId}`).click();
        await page.getByTestId('z63-pay-plan-modal').waitFor({ state: 'visible' });
        await page.getByTestId('pay-plan-type-select').selectOption('FLAT_RATE_WITH_GUARANTEE');
        await page.getByTestId('pay-plan-flat-rate-input').fill('45.00');
        await page.getByLabel('Non-Prod / Break Rate ($/hr)').fill('18.00');
        await page.getByLabel('Guarantee Floor ($ / Period)').fill('1200.00');
        await page.getByLabel('Gusto / ADP / QBO External ID').fill('TECH-01');
        await page.getByTestId('pay-plan-save-btn').click();
        await page.getByTestId('z63-pay-plan-modal').waitFor({ state: 'hidden' });
        await waitForTextMatch(
          page.getByTestId(`payroll-plan-row-${seed.techAId}`),
          /Flat \+ Guarantee/i,
        );

        await page.getByTestId(`configure-plan-btn-${seed.advisorAId}`).click();
        await page.getByTestId('z63-pay-plan-modal').waitFor({ state: 'visible' });
        await page.getByTestId('pay-plan-type-select').selectOption('SALARY_PLUS_COMMISSION');
        await page.getByTestId('pay-plan-salary-input').fill('800.00');
        await page.getByTestId('pay-plan-commission-basis').selectOption('TOTAL_REVENUE');
        await page.getByTestId('pay-plan-commission-rate').fill('5.00');
        await page.getByLabel('Gusto / ADP / QBO External ID').fill('=CMD("calc")');
        await page.getByTestId('pay-plan-save-btn').click();
        await page.getByTestId('z63-pay-plan-modal').waitFor({ state: 'hidden' });
        await waitForTextMatch(
          page.getByTestId(`payroll-plan-row-${seed.advisorAId}`),
          /Salary \+ Comm/i,
        );

        await setTheme(page, 'daylight');
        await saveLocatorCloseup(plansSection, SCREENSHOT_DIR, 'Z63-PAYROLL-PAY-PLANS.png');

        // Run This Week
        await page.getByTestId('payroll-run-this-week-btn').click();
        const periodTable = page.getByTestId('z63-period-table');
        await periodTable.waitFor({ state: 'visible', timeout: 10_000 });

        // Verify CA § 226.2 columns on Period Review Table (plain-English headers)
        const headerText = await periodTable.locator('thead').innerText();
        for (const col of [
          'Customer Billed',
          'Tech Flagged',
          'Hours Clocked',
          'Rest & Meal Breaks',
          'Efficiency',
          'Gross Pay Breakdown',
        ]) {
          expect(headerText).toContain(col);
        }

        // Open timer readiness alert visible
        await waitForTextMatch(page.getByTestId('payroll-readiness-alert'), /open timer/i);

        // Manual adjustment with reason on techAId
        await page.getByTestId(`payroll-adjust-btn-${seed.techAId}`).click();
        await page.getByTestId('z63-adjust-line-modal').waitFor({ state: 'visible' });
        await page.getByTestId('adjust-line-dollars-input').fill('25.00');
        await page.getByTestId('adjust-line-hours-input').fill('0');
        await page.getByTestId('adjust-line-reason-input').fill('Diagnostic tool allowance');
        await page.getByTestId('adjust-line-submit-btn').click();
        await page.getByTestId('z63-adjust-line-modal').waitFor({ state: 'hidden' });
        await waitForTextMatch(page.getByTestId(`payroll-line-row-${seed.techAId}`), /\$25\.00/);

        // Daylight full + Z63-COUNTER-PAYROLL closeup, viewport/theme sweep, and Under-Lift full screenshot
        await setTheme(page, 'daylight');
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-payroll-daylight.png'),
          fullPage: true,
        });
        await saveLocatorCloseup(
          page.getByTestId('z63-counter-payroll'),
          SCREENSHOT_DIR,
          'Z63-COUNTER-PAYROLL.png',
        );

        await sweepViewportsAndThemes(page, '/counter/payroll');

        await setTheme(page, 'underlift');
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-payroll-underlift.png'),
          fullPage: true,
        });
        await setTheme(page, 'daylight');

        // Approve while open timer exists -> 422 OPEN_TIME_ENTRIES_IN_PERIOD error banner
        await page.getByTestId('payroll-approve-btn').click();
        await waitForTextMatch(page.getByTestId('payroll-error-banner'), /open timer|open time/i);

        // Close open timer cleanly via API -> Approve -> Lock
        const closeRes = await authedApiJson<{ entry: { id: string } }>(
          page,
          `/v1/tech/time-entries/${openTimerId}`,
          {
            method: 'PATCH',
            body: {
              clocked_minutes: 10,
              ended_at: new Date().toISOString(),
            },
          },
        );
        expect(closeRes.status).toBe(200);

        await page.getByTestId('payroll-refresh-btn').click();
        await page.waitForTimeout(200);
        await page.getByTestId('payroll-approve-btn').click();
        await waitForTextMatch(page.getByTestId('payroll-notice-banner'), /approved/i);

        await page.getByTestId('payroll-lock-btn').click();
        await waitForTextMatch(page.getByTestId('payroll-notice-banner'), /locked/i);

        // Record locked period ID via API for downstream checks
        const periodsRes = await authedApiJson<{ periods: Array<{ id: string; status: string }> }>(
          page,
          '/v1/payroll/periods',
        );
        expect(periodsRes.status).toBe(200);
        lockedPeriodId = periodsRes.json.periods.find((p) => p.status === 'LOCKED')!.id;

        // Print Pay Stub modal & Z63-PAY-STUB-PRINT closeup
        await page.getByTestId(`payroll-print-stub-btn-${seed.techAId}`).click();
        const stubModal = page.getByTestId('z63-pay-stub-modal');
        await stubModal.waitFor({ state: 'visible' });
        await waitForTextMatch(
          page.getByTestId('z63-printable-stub-modal'),
          /Informational shop payroll and commission summary only/i,
        );
        await saveLocatorCloseup(
          stubModal.locator('> div').first(),
          SCREENSHOT_DIR,
          'Z63-PAY-STUB-PRINT.png',
        );
        await stubModal.getByRole('button', { name: 'Close', exact: true }).click();
        await stubModal.waitFor({ state: 'hidden' });

        // Gusto / ADP / QBO CSV exports: Row-1 headers & OWASP formula-injection safety
        const gustoCsv = await readDownloadText(page, () =>
          page.getByTestId('payroll-export-gusto-btn').click(),
        );
        const gustoRow1 = gustoCsv.split(/\r?\n/)[0]!;
        expect(gustoRow1).toBe(
          'first_name,last_name,employee_email,gusto_employee_id,regular_hours,overtime_hours,double_overtime_hours,pto_hours,sick_hours,non_productive_hours,rest_break_hours,flagged_hours,piece_rate_earnings,commission_amount,bonus_amount,reimbursement_amount,notes',
        );
        expect(gustoCsv).toContain("'=CMD");

        const adpCsv = await readDownloadText(page, () =>
          page.getByTestId('payroll-export-adp-btn').click(),
        );
        const adpRow1 = adpCsv.split(/\r?\n/)[0]!;
        expect(adpRow1).toBe(
          'Co Code,Batch ID,File #,Employee Name,Reg Hours,O/T Hours,Hours 3 Code,Hours 3 Amount,Hours 4 Code,Hours 4 Amount,Earnings 3 Code,Earnings 3 Amount,Earnings 4 Code,Earnings 4 Amount',
        );
        expect(adpCsv).toContain("'=CMD");

        const qboCsv = await readDownloadText(page, () =>
          page.getByTestId('payroll-export-qbo-btn').click(),
        );
        const qboRow1 = qboCsv.split(/\r?\n/)[0]!;
        expect(qboRow1).toBe(
          'Employee Name,Employee ID,Pay Period Start,Pay Period End,Regular Hours,Overtime Hours,Non-Productive Hours,Rest Break Hours,Flagged Hours,Piece Rate Earnings,Commission,Bonus,Gross Estimated',
        );
        expect(qboCsv).toContain("'=CMD");
      } finally {
        await ctx.close();
      }
    },
    180_000,
  );

  it(
    'verifies TECH /bay Paid Rest Break, My Pay Stubs (own APPROVED/LOCKED stubs only, zero coworker/wholesale leakage), 403 on shop payroll endpoints, Light/Dark sweeps & Bay screenshots',
    async () => {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      const bayRequests: string[] = [];
      page.on('request', (req) => {
        bayRequests.push(req.url());
      });

      try {
        await loginDemoButton(page, webUrl, 'demo-tech-login', '/bay');
        await page.getByTestId('z6-timecard').waitFor({ state: 'visible', timeout: 10_000 });

        // Start a job timer on /bay -> click Paid Rest Break (bay-rest-break-btn)
        const firstSwitchBtn = page.locator('[data-testid^="switch-timer-"]').first();
        await firstSwitchBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await firstSwitchBtn.click();

        const restBreakBtn = page.getByTestId('bay-rest-break-btn');
        await restBreakBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await restBreakBtn.click();

        // Confirm REST_BREAK entry recorded via tech's own timecard endpoint
        await expect
          .poll(async () => {
            const tc = await authedApiJson<{ entries: Array<{ entry_kind: string }> }>(
              page,
              '/v1/tech/timecard',
            );
            return tc.json.entries.some((e) => e.entry_kind === 'REST_BREAK');
          })
          .toBe(true);

        // Open My Pay Stubs modal on /bay
        await page.getByTestId('bay-my-stubs-btn').click();
        const bayStubsModal = page.getByTestId('z63-bay-my-stubs-modal');
        await bayStubsModal.waitFor({ state: 'visible', timeout: 10_000 });
        const detailCard = page.getByTestId('my-stub-detail-card');
        await detailCard.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(
          page.getByTestId('bay-my-stubs-disclaimer'),
          /Informational shop payroll and commission summary only/i,
        );

        const modalText = await bayStubsModal.innerText();
        expect(modalText).not.toContain('advisor@shopa.local');
        expect(modalText).not.toContain('Brook Ledger');
        for (const forbidden of FORBIDDEN_TECH_PAYROLL_LEAK_PATTERNS) {
          expect(modalText).not.toContain(forbidden);
        }

        // Capture full-bay-stubs-daylight.png (1440x900 viewport with fixed modal centered) + Z63-BAY-MY-STUBS.png
        await setTheme(page, 'daylight');
        await page.waitForTimeout(150);
        await page.screenshot({
          path: join(SCREENSHOT_DIR, 'full-bay-stubs-daylight.png'),
          fullPage: false,
        });
        await saveLocatorCloseup(
          bayStubsModal.locator('> div').first(),
          SCREENSHOT_DIR,
          'Z63-BAY-MY-STUBS.png',
        );

        // Sweep Light/Dark across 1440px, 720px, 344px with modal open
        await sweepViewportsAndThemes(page, '/bay My Pay Stubs modal');

        // Zero unauthorized calls from /bay to shop payroll or reports endpoints
        for (const url of bayRequests) {
          expect(url).not.toContain('/v1/payroll/periods');
          expect(url).not.toContain('/v1/payroll/pay-plans');
          expect(url).not.toContain('/v1/payroll/settings');
          expect(url).not.toContain('/v1/reports/payroll');
        }

        // Direct TECH calls to /v1/payroll/periods and /v1/reports/payroll return 403
        const forbiddenPeriods = await authedApiJson<{ error: string }>(
          page,
          '/v1/payroll/periods',
        );
        expect(forbiddenPeriods.status).toBe(403);

        const forbiddenLegacyReport = await authedApiJson<{ error: string }>(
          page,
          '/v1/reports/payroll',
        );
        expect(forbiddenLegacyReport.status).toBe(403);

        // Self-service API payload also contains zero coworker or wholesale data
        const myStubsApi = await authedApiJson<{
          stubs: Array<{ payroll_period_id: string }>;
        }>(page, '/v1/payroll/my-stubs');
        expect(myStubsApi.status).toBe(200);
        expect(myStubsApi.json.stubs.map((s) => s.payroll_period_id)).toEqual([lockedPeriodId]);

        const myStubDetailApi = await authedApiJson<Record<string, unknown>>(
          page,
          `/v1/payroll/my-stubs/${lockedPeriodId}`,
        );
        expect(myStubDetailApi.status).toBe(200);
        const serialized = JSON.stringify(myStubDetailApi.json);
        expect(serialized).not.toContain('advisor@shopa.local');
        for (const forbidden of FORBIDDEN_TECH_PAYROLL_LEAK_PATTERNS) {
          expect(serialized).not.toContain(forbidden);
        }

        // TECH visiting /counter/payroll gets read-only self-service notice
        await page.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await page.getByTestId('payroll-rbac-readonly').waitFor({ state: 'visible' });
      } finally {
        await ctx.close();
      }
    },
    120_000,
  );

  it(
    'verifies BOOKKEEPER read/export-only RBAC vs OWNER Void (and VOIDED stub disappears from TECH My Pay Stubs)',
    async () => {
      // 1. BOOKKEEPER can read & export CSV, but cannot Run / Approve / Lock / Void / Edit settings
      const bookCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        acceptDownloads: true,
      });
      const bookPage = await bookCtx.newPage();

      try {
        await loginWithEmail(bookPage, webUrl, bookkeeperUser.email, bookkeeperUser.password);
        await bookPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await bookPage.getByTestId('z63-period-table').waitFor({ state: 'visible', timeout: 10_000 });

        expect(await bookPage.getByTestId('payroll-run-this-week-btn').count()).toBe(0);
        expect(await bookPage.getByTestId('payroll-approve-btn').count()).toBe(0);
        expect(await bookPage.getByTestId('payroll-lock-btn').count()).toBe(0);
        expect(await bookPage.getByTestId('payroll-void-btn').count()).toBe(0);

        const bookExport = await readDownloadText(bookPage, () =>
          bookPage.getByTestId('payroll-export-gusto-btn').click(),
        );
        expect(bookExport).toContain('first_name,last_name,employee_email');

        const deniedMutate = await authedApiJson<{ error: string }>(
          bookPage,
          '/v1/payroll/periods',
          { method: 'POST', body: { preset: 'THIS_WEEK' } },
        );
        expect(deniedMutate.status).toBe(403);
      } finally {
        await bookCtx.close();
      }

      // 2. OWNER voids the LOCKED period
      const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const ownerPage = await ownerCtx.newPage();
      try {
        await loginDemoButton(ownerPage, webUrl, 'demo-owner-login', '/counter');
        await ownerPage.goto(`${webUrl}/counter/payroll`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('payroll-void-btn').waitFor({ state: 'visible', timeout: 10_000 });
        await ownerPage.getByTestId('payroll-void-btn').click();
        await ownerPage.getByTestId('z63-void-period-modal').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('void-period-reason-input').fill('QA void & unlock verification');
        await ownerPage.getByTestId('void-period-confirm-btn').click();
        await ownerPage.getByTestId('z63-void-period-modal').waitFor({ state: 'hidden' });
        await waitForTextMatch(ownerPage.getByTestId('payroll-notice-banner'), /voided/i);
      } finally {
        await ownerCtx.close();
      }

      // 3. TECH My Pay Stubs no longer displays the VOIDED period
      const techCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const techPage = await techCtx.newPage();
      try {
        await loginDemoButton(techPage, webUrl, 'demo-tech-login', '/bay');
        await techPage.getByTestId('bay-my-stubs-btn').click();
        await techPage.getByTestId('z63-bay-my-stubs-modal').waitFor({ state: 'visible' });
        await techPage.getByTestId('my-stubs-empty').waitFor({ state: 'visible', timeout: 10_000 });
      } finally {
        await techCtx.close();
      }
    },
    120_000,
  );
});
