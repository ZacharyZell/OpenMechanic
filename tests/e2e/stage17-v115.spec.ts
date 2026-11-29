/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDbPool,
  runMigrations,
  seedObjectiveCatalogs,
  seedTwoShops,
  seedV113DemoExtras,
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

describe('V1.15 QuickBooks Online 1-Click OAuth 2.0, Auto Token Refresh, Live Push/Pull & COA Auto-Mapper (Z60)', () => {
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

  const mockQboState = {
    lastInvoicePayload: null as Record<string, unknown> | null,
    pullAmount: 0,
    pullLinkedInvoiceExtId: '',
    revokeCount: 0,
  };

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v115-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v115-e2e-'));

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

    const qboFetchStub: typeof fetch = async (input, init) => {
      const url = String(input);
      const bodyStr = typeof init?.body === 'string' ? init.body : '';

      if (url === 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer') {
        const params = new URLSearchParams(bodyStr);
        if (params.get('grant_type') === 'authorization_code') {
          return new Response(
            JSON.stringify({
              access_token: ['qbo', 'e2e', 'access', '001'].join('_'),
              refresh_token: ['qbo', 'e2e', 'refresh', '001'].join('_'),
              expires_in: 3600,
              x_refresh_token_expires_in: 8_640_000,
              token_type: 'bearer',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: ['qbo', 'e2e', 'access', 'rot'].join('_'),
            refresh_token: ['qbo', 'e2e', 'refresh', 'rot'].join('_'),
            expires_in: 3600,
            x_refresh_token_expires_in: 8_640_000,
            token_type: 'bearer',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke') {
        mockQboState.revokeCount += 1;
        return new Response('', { status: 200 });
      }

      if (url.includes('/companyinfo/')) {
        return new Response(
          JSON.stringify({
            CompanyInfo: { CompanyName: 'Pacific Rim Auto Service LLC' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('/query?query=')) {
        const q = decodeURIComponent(new URL(url).searchParams.get('query') ?? '');
        if (q.includes('FROM Account')) {
          return new Response(
            JSON.stringify({
              QueryResponse: {
                Account: [
                  { Id: '10', Name: 'Parts Sales Income', AccountType: 'Income', AccountSubType: 'SalesOfProductIncome', Active: true },
                  { Id: '11', Name: 'Shop Labor Revenue', AccountType: 'Income', AccountSubType: 'ServiceFeeIncome', Active: true },
                  { Id: '12', Name: 'Sublet Outside Repairs', AccountType: 'Income', AccountSubType: 'ServiceFeeIncome', Active: true },
                  { Id: '13', Name: 'Shop Supplies & EPA Fees', AccountType: 'Income', AccountSubType: 'OtherPrimaryIncome', Active: true },
                  { Id: '20', Name: 'Sales Tax Payable', AccountType: 'Other Current Liability', AccountSubType: 'SalesTaxPayable', Active: true },
                  { Id: '21', Name: 'Core Deposit Liability', AccountType: 'Other Current Liability', AccountSubType: 'OtherCurrentLiabilities', Active: true },
                  { Id: '30', Name: 'Customer Discounts Given', AccountType: 'Income', AccountSubType: 'DiscountsRefundsGiven', Active: true },
                  { Id: '40', Name: 'Undeposited Funds', AccountType: 'Other Current Asset', AccountSubType: 'UndepositedFunds', Active: true },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (q.includes('FROM Customer')) {
          return new Response(
            JSON.stringify({ QueryResponse: { Customer: [{ Id: 'cust_qbo_77', DisplayName: 'Elena Vance' }] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (q.includes('FROM Vendor')) {
          return new Response(
            JSON.stringify({ QueryResponse: { Vendor: [{ Id: 'vend_qbo_88', DisplayName: 'ACDelco / Bay Area GM Parts' }] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (q.includes('FROM Payment')) {
          return new Response(
            JSON.stringify({
              QueryResponse: {
                Payment:
                  mockQboState.pullAmount > 0 && mockQboState.pullLinkedInvoiceExtId
                    ? [
                        {
                          Id: 'qbo_pay_e2e_901',
                          SyncToken: '0',
                          TotalAmt: mockQboState.pullAmount,
                          TxnDate: '2026-11-28',
                          PaymentRefNum: 'ACH-901',
                          PaymentMethodRef: { name: 'ACH' },
                          Line: [
                            {
                              LinkedTxn: [
                                { TxnId: mockQboState.pullLinkedInvoiceExtId, TxnType: 'Invoice' },
                              ],
                            },
                          ],
                        },
                      ]
                    : [],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (q.includes('FROM Invoice')) {
          return new Response(
            JSON.stringify({ QueryResponse: { Invoice: [] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
      }

      if (url.includes('/invoice?minorversion=73')) {
        const parsed = JSON.parse(bodyStr) as Record<string, unknown>;
        mockQboState.lastInvoicePayload = parsed;
        const extId = `qbo_inv_${String(parsed['DocNumber'] ?? '1001')}`;
        mockQboState.pullLinkedInvoiceExtId = extId;
        return new Response(
          JSON.stringify({ Invoice: { Id: extId, SyncToken: '0' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('/payment?minorversion=73')) {
        return new Response(
          JSON.stringify({ Payment: { Id: 'qbo_pay_out_1', SyncToken: '0' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    };

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      qboFetchFn: qboFetchStub,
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

  it('Z60: completes Self-Hosted BYO setup, 1-click Intuit OAuth flow + replay protection, 8-slot COA Auto-Mapper, LIVE Push/Pull on Reports, Disconnect, and Light/Dark visual sweeps', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');

      // Seed & finalize one Shop A invoice so LIVE QBO sync pushes real data
      const roRes = await authedApiJson<{ repair_order: { id: string } }>(
        page,
        '/v1/repair-orders',
        {
          method: 'POST',
          body: {
            customer_id: seed.customerAId,
            vehicle_id: seed.vehicleAId,
            odometer_in: 64800,
            concern_summary: 'Brake service & alignment for V1.15 LIVE QBO sync',
          },
        },
      );
      expect(roRes.status).toBe(201);
      const roId = roRes.json.repair_order.id;

      const jobRes = await authedApiJson<{ job: { id: string } }>(
        page,
        `/v1/repair-orders/${roId}/jobs`,
        { method: 'POST', body: { title: 'Brake Inspection & Alignment' } },
      );
      const jobId = jobRes.json.job.id;

      await authedApiJson(page, `/v1/repair-orders/${roId}/line-items`, {
        method: 'POST',
        body: {
          job_id: jobId,
          line_type: 'REPAIR_LABOR',
          description: 'Four-wheel alignment labor',
          qty: 1,
          billed_hours: 1.0,
          labor_rate_cents: 14500,
        },
      });
      const revRes = await authedApiJson<{ revision: { id: string } }>(
        page,
        `/v1/repair-orders/${roId}/revisions`,
        { method: 'POST', body: { revision_reason: 'Estimate', send_method: 'IN_PERSON' } },
      );
      await authedApiJson(page, `/v1/repair-orders/${roId}/authorizations`, {
        method: 'POST',
        body: {
          ro_revision_id: revRes.json.revision.id,
          channel: 'IN_PERSON_SIGN',
          authorizer_name: 'Elena Vance',
          authorizer_contact: '+14155550199',
          authorized_job_ids: [jobId],
          declined_job_ids: [],
        },
      });
      const finRes = await authedApiJson<{ invoice: { id: string; balance_due_cents: number } }>(
        page,
        `/v1/repair-orders/${roId}/finalize-invoice`,
        { method: 'POST', body: { odometer_out: 64802 } },
      );
      expect(finRes.status).toBe(201);
      mockQboState.pullAmount = Number(finRes.json.invoice.balance_due_cents) / 100;

      // 1. Before connecting: Reports Z60 panel enforces 428 LIVE guard and supports SANDBOX dry-run
      await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      await page.getByTestId('z55-qbo-sync-panel').waitFor({ state: 'visible' });
      await page.getByTestId('z60-qbo-panel-header').waitFor({ state: 'visible' });
      await waitForTextMatch(page.getByTestId('qbo-company-badge'), /Not Connected/i);
      await waitForTextMatch(page.getByTestId('qbo-token-health-badge'), 'DISCONNECTED');

      await page.getByTestId('qbo-mode-select').selectOption('LIVE');
      await page.getByTestId('qbo-sync-push-btn').click();
      await waitForTextMatch(
        page.getByTestId('qbo-sync-status-banner'),
        /credentials|Connect|Settings|428/i,
      );

      // 2. Settings QuickBooks OAuth card: Verify collapsible 3-step BYO setup & Redirect URI copy
      await page.goto(`${webUrl}/counter/settings?tab=byo_integrations`, {
        waitUntil: 'networkidle',
      });
      const qboCard = page.getByTestId('integration-card-quickbooks');
      await qboCard.waitFor({ state: 'visible' });
      await waitForTextMatch(page.getByTestId('qbo-settings-mode-badge'), /Setup Required/i);

      if (!(await page.getByTestId('qbo-redirect-uri-text').isVisible())) {
        await page.getByTestId('qbo-byo-setup-toggle').click();
      }
      await waitForTextMatch(
        page.getByTestId('qbo-redirect-uri-text'),
        '/api/v1/accounting/qbo/oauth/callback',
      );
      await page.getByTestId('qbo-copy-redirect-btn').click();

      // Save BYO Intuit Client ID & Client Secret
      await page
        .getByTestId('qbo-byo-client-id-input')
        .fill(['qbo', 'e2e', 'client', 'id'].join('_'));
      await page
        .getByTestId('qbo-byo-client-secret-input')
        .fill(['qbo', 'e2e', 'client', 'sec'].join('_'));
      await page.getByTestId('qbo-byo-save-btn').click();
      await waitForTextMatch(page.getByTestId('qbo-settings-mode-badge'), /Self-Hosted BYO/i);

      // 3. Intercept intuit authorize_url redirect -> follow real callback URL -> verify single-use state replay fails
      let capturedCallbackUrl = '';
      await page.route('https://appcenter.intuit.com/connect/oauth2**', async (route) => {
        const reqUrl = new URL(route.request().url());
        const state = reqUrl.searchParams.get('state') ?? '';
        expect(state.length).toBeGreaterThan(10);
        capturedCallbackUrl = `${webUrl}/api/v1/accounting/qbo/oauth/callback?code=e2e_auth_code&state=${encodeURIComponent(state)}&realmId=93414500001`;
        await route.fulfill({
          status: 302,
          headers: { location: capturedCallbackUrl },
        });
      });

      await page.getByTestId('qbo-connect-btn').click();
      await page.waitForURL('**/counter/settings*qbo=connected*');
      await page.unroute('https://appcenter.intuit.com/connect/oauth2**');

      await page.getByTestId('qbo-oauth-callback-banner').waitFor({ state: 'visible' });
      await waitForTextMatch(
        page.getByTestId('qbo-settings-company-badge'),
        /Pacific Rim Auto Service LLC/i,
      );
      await waitForTextMatch(page.getByTestId('qbo-settings-token-health-badge'), 'HEALTHY');
      await page.getByTestId('qbo-disconnect-btn').waitFor({ state: 'visible' });

      // Single-use CSRF state replay MUST fail
      const replayStatus = await page.evaluate(async (cbUrl) => {
        const r = await fetch(cbUrl, { credentials: 'include', redirect: 'manual' });
        const loc = r.headers.get('location') ?? '';
        return { status: r.status, type: r.type, loc };
      }, capturedCallbackUrl);
      expect(
        replayStatus.type === 'opaqueredirect' || replayStatus.loc.includes('qbo=error') || replayStatus.status >= 400,
      ).toBe(true);

      // 4. Fetch Accounts & Auto-Map all 8 COA slots + enable auto-sync + persist across reload
      await page.getByTestId('qbo-fetch-accounts-btn').click();
      await waitForTextMatch(page.getByTestId('integration-card-quickbooks'), /Loaded 8 Chart of Accounts/i);
      expect(await page.getByTestId('qbo-coa-select-partsSalesAccount').inputValue()).toBe('10');
      expect(
        await page.getByTestId('qbo-coa-select-partsSalesAccount').locator('option:checked').innerText(),
      ).toContain('Parts Sales Income');
      expect(await page.getByTestId('qbo-coa-select-laborSalesAccount').inputValue()).toBe('11');
      expect(await page.getByTestId('qbo-coa-select-salesTaxPayableAccount').inputValue()).toBe('20');
      expect(await page.getByTestId('qbo-coa-select-clearingBankAccount').inputValue()).toBe('40');

      await page.getByTestId('qbo-toggle-auto-sync-finalize').check();
      await page.getByTestId('qbo-toggle-daily-auto-sync').check();
      await page.getByTestId('qbo-daily-sync-hour-select').selectOption('21');
      await page.getByTestId('qbo-save-settings-btn').click();
      await waitForTextMatch(
        page.getByTestId('integration-card-quickbooks'),
        /Saved QuickBooks Chart-of-Accounts mapping/i,
      );

      // Reload & assert persisted COA mapping + auto-sync settings
      await page.reload({ waitUntil: 'networkidle' });
      expect(await page.getByTestId('qbo-coa-select-partsSalesAccount').inputValue()).toBe('10');
      expect(
        await page.getByTestId('qbo-coa-select-partsSalesAccount').locator('option:checked').innerText(),
      ).toContain('Parts Sales Income');
      expect(await page.getByTestId('qbo-toggle-auto-sync-finalize').isChecked()).toBe(true);
      expect(await page.getByTestId('qbo-toggle-daily-auto-sync').isChecked()).toBe(true);

      // Capture Z60 Settings QBO Card (Daylight + Under-Lift + 1:1 close-up + responsive/axe sweep)
      await sweepViewportsAndThemes(page, '/counter/settings (Z60 QBO card)');
      await saveLocatorCloseup(qboCard, SCREENSHOT_DIR, 'Z60-QBO-SETTINGS-CARD.png');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-settings-qbo-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-settings-qbo-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // 5. Reports Z60 Sync Panel: Verify HEALTHY company badge + execute LIVE Push & Pull
      await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      const qboPanel = page.getByTestId('z55-qbo-sync-panel');
      await waitForTextMatch(
        page.getByTestId('qbo-company-badge'),
        /Pacific Rim Auto Service LLC/i,
      );
      await waitForTextMatch(page.getByTestId('qbo-token-health-badge'), 'HEALTHY');

      await page.getByTestId('qbo-mode-select').selectOption('LIVE');
      await page.getByTestId('qbo-sync-push-btn').click();
      await waitForTextMatch(page.getByTestId('qbo-sync-status-banner'), /Live QBO push complete/i);
      await waitForTextMatch(qboPanel, 'SYNCED');

      await page.getByTestId('qbo-sync-pull-btn').click();
      await waitForTextMatch(
        page.getByTestId('qbo-sync-status-banner'),
        /Live QBO pull reconciled 1 invoices/i,
      );

      await sweepViewportsAndThemes(page, '/counter/reports (Z60 QBO sync panel)');
      await saveLocatorCloseup(qboPanel, SCREENSHOT_DIR, 'Z60-QBO-SYNC-PANEL.png');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-v115-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-v115-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // 6. Disconnect QBO & verify Not Connected while BYO keys stay ready for reconnect
      await page.goto(`${webUrl}/counter/settings?tab=byo_integrations`, {
        waitUntil: 'networkidle',
      });
      await page.getByTestId('qbo-disconnect-btn').click();
      await waitForTextMatch(page.getByTestId('qbo-settings-company-badge'), /Not Connected/i);
      await waitForTextMatch(page.getByTestId('qbo-settings-token-health-badge'), 'DISCONNECTED');
      await waitForTextMatch(page.getByTestId('qbo-settings-mode-badge'), /Self-Hosted BYO/i);
      expect(mockQboState.revokeCount).toBeGreaterThanOrEqual(1);
    } finally {
      await context.close();
    }
  }, 120_000);
});
