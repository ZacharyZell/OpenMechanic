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
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config.js';
import { LocalDiskMediaStore } from '../../apps/api/src/media-store.js';
import { computeTwilioSignature } from '../../apps/api/src/routes/webhooks.js';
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

describe('V1.13 R.O. Writer Parity Suite (Z54 Stockroom/DOT, Z55 QBO/Terminal, Z56 Inbox/Thermal Print/VIN Scanner)', () => {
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
  let stockRoId = '';
  let terminalRoId = '';

  const fakeTwilioToken = ['twilio', 'e2e', 'tok', '9191'].join('_');
  const fakeStripeWebhookSecret = ['whsec', 'e2e', 'v113', '7777'].join('_');

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v113-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v113-e2e-'));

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
            results: [
              {
                NHTSACampaignNumber: '24V113000',
                Component: 'FUEL SYSTEM, GASOLINE',
                Summary: 'Fuel pump impeller may degrade under heat.',
                Consequence: 'Engine stall risk.',
                Remedy: 'Replace fuel pump assembly.',
                ReportReceivedDate: '2024-03-10',
                ParkIt: false,
                ParkOutside: false,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });

    const deterministicTsbFeedFetcher = (async () => {
      const tsv = [
        'BULID\tNHTSA_ITEM_NUMBER\tREPLACEMENT_BULLETIN\tDATE_ADDED\tTSB_ID\tMFR_COMM_TYPE\tMFR_INTERNAL_NUM\tDATE_OF_COMMUNICATION\tMAKE\tMODEL\tMODEL_YEAR\tCOMPONENT_DESCRIPTION\tSUMMARY',
        '10248811\t10248811\t\t20240501\tE2E-TSB-V113-991\tService Bulletin\tA24-041\t20240415\tHONDA\tACCORD\t2019\tELECTRONIC STABILITY CONTROL\tUpdated VSA modulator calibration for brake assist smoothness.',
      ].join('\n');
      return new Response(tsv, {
        status: 200,
        headers: { 'content-type': 'text/tab-separated-values; charset=utf-8' },
      });
    }) as typeof fetch;

    const built = await buildApp({
      config: apiConfig,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      nhtsaProvider: deterministicNhtsa,
      complaintsFetcher: async () => [],
      tsbFeedFetcher: deterministicTsbFeedFetcher,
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

  it('Z54: manages stockroom CRUD, RO reserve/consume, 409 cycle count shortfall guard, and 49 CFR 574.5 DOT TIN tires', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');

      // Sidebar nav-inventory link -> /counter/inventory (expand More Shop Tools in Simple mode)
      const moreTools = page.getByTestId('sidebar-more-tools-toggle');
      if (await moreTools.isVisible() && (await moreTools.getAttribute('aria-expanded')) === 'false') {
        await moreTools.click();
      }
      await page.getByTestId('nav-inventory').click();
      await page.waitForURL('**/counter/inventory');
      await page.getByTestId('z54-inventory').waitFor({ state: 'visible' });
      await page.getByTestId('inventory-row-MICH-DEF2-2256517').waitFor({ state: 'visible' });

      // Add a new stockroom SKU via UI modal
      await page.getByTestId('inventory-add-item-btn').click();
      const addForm = page.locator('form').filter({ hasText: 'Save Stock SKU' });
      await addForm.getByPlaceholder('TIRE-2256517').fill('BRK-V113-E2E');
      await addForm.getByPlaceholder('Michelin').fill('Akebono');
      await addForm.getByPlaceholder('All-Season Touring Tire').fill('Ceramic Brake Pad Kit E2E');
      await addForm.getByPlaceholder('TIRE-R1').fill('BIN-E2E');
      const numberInputs = addForm.locator('input[type="number"]');
      await numberInputs.nth(0).fill('10'); // qty_on_hand
      await numberInputs.nth(1).fill('4'); // reorder_point
      await numberInputs.nth(2).fill('40.00'); // avg_cost
      await numberInputs.nth(3).fill('92.00'); // retail
      await addForm.getByRole('button', { name: 'Save Stock SKU' }).click();

      const createdRow = page.getByTestId('inventory-row-BRK-V113-E2E');
      await createdRow.waitFor({ state: 'visible' });

      // Adjust -2 -> 8 via UI adjust modal
      await page.getByTestId('inventory-adjust-btn-BRK-V113-E2E').click();
      await page.getByTestId('inventory-adjust-modal').waitFor({ state: 'visible' });
      await page.getByTestId('inventory-adjust-delta-input').fill('-2');
      await page.getByTestId('inventory-adjust-reason-input').fill('Initial E2E shelf recount');
      await page.getByTestId('inventory-adjust-submit-btn').click();
      await page.getByTestId('inventory-adjust-modal').waitFor({ state: 'hidden' });

      // Fetch created SKU id and reserve 3 units on an RO
      const invRes = await authedApiJson<{
        items: Array<{ id: string; sku: string; qty_on_hand: number; qty_reserved: number }>;
      }>(page, '/v1/inventory?q=BRK-V113-E2E');
      const brkItem = invRes.json.items.find((i) => i.sku === 'BRK-V113-E2E');
      expect(brkItem).toBeTruthy();
      expect(Number(brkItem!.qty_on_hand)).toBe(8);

      const roCreate = await authedApiJson<{ repair_order: { id: string } }>(
        page,
        '/v1/repair-orders',
        {
          method: 'POST',
          body: {
            customer_id: seed.customerAId,
            vehicle_id: seed.vehicleAId,
            odometer_in: 64300,
            concern_summary: 'V1.13 Synthetic oil & front pad stockroom E2E',
          },
        },
      );
      expect(roCreate.status).toBe(201);
      stockRoId = roCreate.json.repair_order.id;

      const jobRes = await authedApiJson<{ job: { id: string } }>(
        page,
        `/v1/repair-orders/${stockRoId}/jobs`,
        {
          method: 'POST',
          body: { title: 'Front Brake Pad & Oil Service' },
        },
      );
      expect(jobRes.status).toBe(201);
      const jobId = jobRes.json.job.id;

      const liPartRes = await authedApiJson<{ line_item: { id: string } }>(
        page,
        `/v1/repair-orders/${stockRoId}/line-items`,
        {
          method: 'POST',
          body: {
            job_id: jobId,
            line_type: 'PART',
            description: 'Ceramic Brake Pad Kit E2E',
            sku: 'BRK-V113-E2E',
            inventory_item_id: brkItem!.id,
            qty: 3,
            unit_cost_cents: 4000,
            unit_price_cents: 9200,
          },
        },
      );
      expect(liPartRes.status).toBe(201);

      const revRes = await authedApiJson<{ revision: { id: string } }>(
        page,
        `/v1/repair-orders/${stockRoId}/revisions`,
        {
          method: 'POST',
          body: { revision_reason: 'Initial quote', send_method: 'IN_PERSON' },
        },
      );
      expect(revRes.status).toBe(201);

      const authRes = await authedApiJson<{ authorization: { id: string } }>(
        page,
        `/v1/repair-orders/${stockRoId}/authorizations`,
        {
          method: 'POST',
          body: {
            ro_revision_id: revRes.json.revision.id,
            channel: 'IN_PERSON_SIGN',
            authorizer_name: 'Elena Vance',
            authorizer_contact: '+14155550199',
            authorized_job_ids: [jobId],
            declined_job_ids: [],
          },
        },
      );
      expect(authRes.status).toBe(201);

      // Reload /counter/inventory and confirm qty_reserved = 3
      await page.reload({ waitUntil: 'networkidle' });
      await waitForTextMatch(page.getByTestId('inventory-row-BRK-V113-E2E'), '8');
      await waitForTextMatch(page.getByTestId('inventory-row-BRK-V113-E2E'), '3');

      // Capture Stockroom full Daylight + Under-Lift + Z54 close-up + viewport/a11y sweep
      await sweepViewportsAndThemes(page, '/counter/inventory stockroom');
      await saveLocatorCloseup(
        page.getByTestId('z54-inventory'),
        SCREENSHOT_DIR,
        'Z54-STOCKROOM.png',
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-inventory-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-inventory-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // Cycle Count: enter count=2 (< reserved 3) -> MUST show 409 INSUFFICIENT_STOCK error banner
      await page.getByTestId('inventory-tab-cycle-count').click();
      await page.getByTestId('cycle-count-input-BRK-V113-E2E').fill('2');
      await waitForTextMatch(page.getByTestId('cycle-count-variance-BRK-V113-E2E'), '-6');
      await page.getByTestId('cycle-count-commit-btn').click();
      const errBannerText = await waitForTextMatch(
        page.getByTestId('inventory-error-banner'),
        /RESERV|INSUFFICIENT|SHORTFALL|STOCK/i,
      );
      expect(errBannerText.toUpperCase()).toMatch(/RESERV|INSUFFICIENT|SHORTFALL|STOCK/);

      // Enter valid count=6 (>= reserved 3, variance -2 -> $80.00 shrinkage) & commit
      await page.getByTestId('cycle-count-input-BRK-V113-E2E').fill('6');
      await waitForTextMatch(page.getByTestId('cycle-count-variance-BRK-V113-E2E'), '-2');
      await waitForTextMatch(page.getByTestId('cycle-count-shrinkage-total'), '$80.00');
      await page.getByTestId('cycle-count-commit-btn').click();
      await page.getByTestId('inventory-error-banner').waitFor({ state: 'hidden' });

      // Finalize invoice via UI -> triggers RO_CONSUME (on_hand 6 -> 3, reserved 3 -> 0)
      await page.goto(`${webUrl}/counter/ro/${stockRoId}`, { waitUntil: 'networkidle' });
      await page.getByTestId('open-finalize-invoice').click();
      await page.getByTestId('finalize-odometer-out').fill('64305');
      await page.getByTestId('confirm-finalize-invoice').click();
      await page.getByTestId('invoice-balance-due').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');

      // Return to Inventory -> Movements Ledger shows RO_CONSUME, RO_RESERVE, CYCLE_COUNT, ADJUSTMENT
      await page.goto(`${webUrl}/counter/inventory`, { waitUntil: 'networkidle' });
      await page.getByTestId('inventory-tab-movements').click();
      const movTableText = await waitForTextMatch(page.getByTestId('z54-inventory'), 'RO_CONSUME');
      expect(movTableText).toContain('RO_CONSUME');
      expect(movTableText).toContain('RO_RESERVE');
      expect(movTableText).toContain('CYCLE_COUNT');
      expect(movTableText).toContain('ADJUSTMENT');

      // Switch to Tires & DOT tab -> invalid TIN rejection + valid aged DOT registration
      await page.getByTestId('inventory-tab-tires').click();
      await page.getByTestId('dot-registration-form').waitFor({ state: 'visible' });
      await waitForTextMatch(page.getByTestId('z54-inventory'), '6+ YR TIRE AGE ADVISORY');

      await page.getByTestId('dot-tin-input').fill('BAD');
      await waitForTextMatch(page.getByTestId('dot-tin-validation-badge'), 'Invalid DOT TIN');

      const badDotApi = await authedApiJson<{ code: string }>(
        page,
        '/v1/tires/dot-registrations',
        {
          method: 'POST',
          body: {
            vehicle_id: seed.vehicleAId,
            position: 'RR',
            dot_tin: 'BAD',
          },
        },
      );
      expect(badDotApi.status).toBe(422);
      expect(badDotApi.json.code).toBe('INVALID_DOT_TIN');

      // Submit valid 49 CFR § 574.5 DOT TIN via UI form
      await page.getByTestId('dot-position-select').selectOption('FR');
      await page.getByTestId('dot-tin-input').fill('DOT1M8XABCD2425');
      await waitForTextMatch(page.getByTestId('dot-tin-validation-badge'), 'Valid TIN');
      await page.getByTestId('dot-tpms-mode-select').selectOption('OBD_TOOL');
      await page.getByTestId('dot-tpms-notes-input').fill('OBD-II TPMS reset 35 PSI cold');
      await page.getByTestId('dot-road-hazard-toggle').check();
      await page.getByTestId('dot-register-submit-btn').click();
      await waitForTextMatch(page.getByTestId('z54-inventory'), '1M8XABCD2425');

      await saveLocatorCloseup(
        page.getByTestId('z54-inventory'),
        SCREENSHOT_DIR,
        'Z54-TIRES-DOT.png',
      );
      await sweepViewportsAndThemes(page, '/counter/inventory tires');
    } finally {
      await context.close();
    }
  }, 120_000);

  it('Z55: enforces 428/SANDBOX QuickBooks Online sync, Stripe Terminal Tap-to-Pay settlement, and thermal print leak-free views', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');

      // Verify /counter/settings shows QuickBooks Online BYO card + Stripe terminal_location_id
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page.getByTestId('settings-tab-byo_integrations').click();
      await page.getByTestId('integration-card-quickbooks').waitFor({ state: 'visible' });
      await page
        .getByTestId('integration-input-stripe-terminal_location_id')
        .waitFor({ state: 'visible' });

      // LIVE Stripe Terminal without Stripe BYO credentials -> 428 PARTNER_CREDENTIALS_REQUIRED
      const liveTermFail = await authedApiJson<{ code: string }>(
        page,
        '/v1/payments/stripe-terminal/connection-token',
        { method: 'POST', body: { mode: 'LIVE' } },
      );
      expect(liveTermFail.status).toBe(428);
      expect(liveTermFail.json.code).toBe('PARTNER_CREDENTIALS_REQUIRED');

      // Configure Stripe BYO sandbox credentials + Twilio credentials via API for webhook/terminal parity tests
      const putStripe = await authedApiJson<{ integration: { provider: string } }>(
        page,
        '/v1/shop/integrations/stripe',
        {
          method: 'PUT',
          body: {
            account_label: 'Shop A Terminal',
            config: {
              secret_key: ['sk', 'e2e', 'v113', '00001111'].join('_'),
              publishable_key: ['pk', 'e2e', 'v113', '2222'].join('_'),
              webhook_secret: fakeStripeWebhookSecret,
              terminal_location_id: 'tml_e2e_shopa',
            },
          },
        },
      );
      expect(putStripe.status).toBe(200);

      const putTwilio = await authedApiJson<{ integration: { provider: string } }>(
        page,
        '/v1/shop/integrations/twilio',
        {
          method: 'PUT',
          body: {
            account_label: 'Shop A SMS',
            config: {
              account_sid: ['TW_SID', 'E2E', '00001234'].join('_'),
              auth_token: fakeTwilioToken,
              from_number: '+14155550100',
            },
          },
        },
      );
      expect(putTwilio.status).toBe(200);

      // Navigate to /counter/reports and verify Z55 QBO panel (428 LIVE guard -> SANDBOX push -> pull)
      await page.goto(`${webUrl}/counter/reports`, { waitUntil: 'networkidle' });
      const qboPanel = page.getByTestId('z55-qbo-sync-panel');
      await qboPanel.waitFor({ state: 'visible' });

      // LIVE push without QBO credentials -> 428 error banner
      await page.getByTestId('qbo-mode-select').selectOption('LIVE');
      await page.getByTestId('qbo-sync-push-btn').click();
      await waitForTextMatch(
        page.getByTestId('qbo-sync-status-banner'),
        /QuickBooks|credentials|428|Settings/i,
      );

      // SANDBOX push -> renders badge + synced table rows
      await page.getByTestId('qbo-mode-select').selectOption('SANDBOX');
      await page.getByTestId('qbo-sandbox-badge').waitFor({ state: 'visible' });
      await page.getByTestId('qbo-sync-push-btn').click();
      await page.locator('[data-testid^="qbo-sync-record-row-"]').first().waitFor({
        state: 'visible',
      });
      await waitForTextMatch(qboPanel, 'SANDBOX_PREVIEW');

      // Capture Z55 QBO Sync panel + reports Daylight/Under-Lift + viewport sweep BEFORE pull
      await sweepViewportsAndThemes(page, '/counter/reports qbo');
      await saveLocatorCloseup(qboPanel, SCREENSHOT_DIR, 'Z55-QBO-SYNC.png');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-v113-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-reports-v113-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // Now run SANDBOX pull to reconcile stockRo's invoice
      await page.getByTestId('qbo-mode-select').selectOption('SANDBOX');
      await page.getByTestId('qbo-sync-pull-btn').click();
      await waitForTextMatch(
        page.getByTestId('qbo-sync-status-banner'),
        /reconciled 1 invoices/i,
      );

      // Build a second finalized RO for Stripe Terminal Tap-to-Pay UI settlement
      const ro2Create = await authedApiJson<{ repair_order: { id: string } }>(
        page,
        '/v1/repair-orders',
        {
          method: 'POST',
          body: {
            customer_id: seed.customerAId,
            vehicle_id: seed.vehicleAId,
            odometer_in: 64400,
            concern_summary: 'Synthetic oil change & 2x2 sticker / 80mm receipt E2E',
          },
        },
      );
      expect(ro2Create.status).toBe(201);
      terminalRoId = ro2Create.json.repair_order.id;

      const j2 = await authedApiJson<{ job: { id: string } }>(
        page,
        `/v1/repair-orders/${terminalRoId}/jobs`,
        {
          method: 'POST',
          body: { title: 'Full Synthetic 0W-20 Oil & Filter Change' },
        },
      );
      const j2Id = j2.json.job.id;

      await authedApiJson(page, `/v1/repair-orders/${terminalRoId}/line-items`, {
        method: 'POST',
        body: {
          job_id: j2Id,
          line_type: 'REPAIR_LABOR',
          description: 'Synthetic oil service & multipoint inspection',
          qty: 1,
          billed_hours: 1,
          labor_rate_cents: 8500,
        },
      });
      const rev2 = await authedApiJson<{ revision: { id: string } }>(
        page,
        `/v1/repair-orders/${terminalRoId}/revisions`,
        {
          method: 'POST',
          body: { revision_reason: 'Estimate', send_method: 'IN_PERSON' },
        },
      );
      await authedApiJson(page, `/v1/repair-orders/${terminalRoId}/authorizations`, {
        method: 'POST',
        body: {
          ro_revision_id: rev2.json.revision.id,
          channel: 'IN_PERSON_SIGN',
          authorizer_name: 'Elena Vance',
          authorizer_contact: '+14155550199',
          authorized_job_ids: [j2Id],
          declined_job_ids: [],
        },
      });
      const fin2 = await authedApiJson<{ invoice: { id: string; balance_due_cents: number } }>(
        page,
        `/v1/repair-orders/${terminalRoId}/finalize-invoice`,
        {
          method: 'POST',
          body: { odometer_out: 64402 },
        },
      );
      expect(fin2.status).toBe(201);

      // Navigate to RO detail -> open Finalize / Payments modal -> connect SANDBOX Terminal & collect
      await page.goto(`${webUrl}/counter/ro/${terminalRoId}`, { waitUntil: 'networkidle' });
      await page.getByTestId('open-finalize-invoice').click();
      const drawer = page.getByTestId('z55-stripe-terminal-drawer');
      await drawer.waitFor({ state: 'visible' });

      // SANDBOX connect & collect
      await page.getByTestId('terminal-mode-select').selectOption('SANDBOX');
      await page.getByTestId('terminal-sandbox-badge').waitFor({ state: 'visible' });
      await page.getByTestId('terminal-connect-btn').click();
      await waitForTextMatch(page.getByTestId('terminal-status-badge'), /PAIRED|CONNECTED/i);

      await page.getByTestId('terminal-collect-btn').click();
      await waitForTextMatch(page.getByTestId('invoice-balance-due'), '$0.00');
      await saveLocatorCloseup(drawer, SCREENSHOT_DIR, 'Z55-STRIPE-TERMINAL.png');

      // Verify Z56 2in x 2in Oil Sticker & zero cost/GP% leakage
      await page.keyboard.press('Escape');
      await page.getByTestId('ro-sticker-2x2-link').click();
      await page.waitForURL(`**/counter/ro/${terminalRoId}/sticker`);
      await page.getByTestId('z56-oil-sticker-2x2').waitFor({ state: 'visible' });
      await page.getByTestId('sticker-preview-card').waitFor({ state: 'visible' });
      await page.getByPlaceholder('0W-20 Full Synthetic').fill('0W-20 Full Synthetic');
      await page.getByRole('button', { name: 'Update Preview' }).click();
      const stickerCard = page.getByTestId('sticker-preview-card');
      const stickerText = await waitForTextMatch(stickerCard, '0W-20 Full Synthetic');
      expect(stickerText).toContain('NEXT OIL SERVICE DUE');
      expect(stickerText.toUpperCase()).not.toContain('GP%');
      expect(stickerText.toUpperCase()).not.toContain('AVG_COST');
      await sweepViewportsAndThemes(page, '/counter/ro/[id]/sticker');
      await saveLocatorCloseup(stickerCard, SCREENSHOT_DIR, 'Z56-OIL-STICKER-2X2.png');

      // Verify Z56 80mm Thermal POS Receipt & zero internal cost/GP% leakage
      await page.goto(`${webUrl}/counter/ro/${terminalRoId}`, { waitUntil: 'networkidle' });
      await page.getByTestId('ro-receipt-80mm-link').click();
      await page.waitForURL(`**/counter/ro/${terminalRoId}/receipt`);
      await page.getByTestId('z56-thermal-receipt-80mm').waitFor({ state: 'visible' });
      const receiptPaper = page.getByTestId('receipt-preview-paper');
      const receiptText = await waitForTextMatch(receiptPaper, 'BALANCE DUE');
      expect(receiptText).toContain('GRAND TOTAL');
      expect(receiptText).toContain('$0.00');
      expect(receiptText.toUpperCase()).not.toContain('GP%');
      expect(receiptText.toUpperCase()).not.toContain('AVG_COST');
      expect(receiptText.toUpperCase()).not.toContain('COST_CENTS');
      await sweepViewportsAndThemes(page, '/counter/ro/[id]/receipt');
      await saveLocatorCloseup(receiptPaper, SCREENSHOT_DIR, 'Z56-THERMAL-RECEIPT-80MM.png');
    } finally {
      await context.close();
    }
  }, 120_000);

  it('Z56: enforces live 2-way SMS inbox with TCPA STOP 422 guard, 1,316 specs catalog, NHTSA schedule, and mobile VIN scanner', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    try {
      await loginRole(page, webUrl, 'demo-owner-login', '/counter');

      // Deliver signed inbound Twilio customer SMS -> triggers unread badge
      const twilioPath = `/v1/webhooks/twilio/${seed.shopAId}`;
      const inboundParams = {
        MessageSid: `SM_E2E_INBOUND_${Date.now()}`,
        From: '+14155550199',
        To: '+14155550100',
        Body: 'Hi! Is my Honda Accord ready for pickup today?',
        SmsStatus: 'received',
      };
      const inboundSig = computeTwilioSignature(twilioPath, inboundParams, fakeTwilioToken);
      const inboundRes = await page.evaluate(
        async ({ path, body, sig }) => {
          const r = await fetch(`/api${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              'x-twilio-signature': sig,
            },
            body,
          });
          return r.status;
        },
        {
          path: twilioPath,
          body: new URLSearchParams(inboundParams).toString(),
          sig: inboundSig,
        },
      );
      expect(inboundRes).toBe(200);

      // Navigate via CounterShell nav-inbox
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId('nav-inbox-unread-badge').waitFor({ state: 'visible' });
      await page.getByTestId('nav-inbox').click();
      await page.waitForURL('**/counter/inbox');
      await page.getByTestId('z56-sms-inbox').waitFor({ state: 'visible' });

      // Select Elena thread -> auto marks read & loads inbound bubble
      await page.getByTestId(`inbox-thread-item-${seed.customerAId}`).click();
      await waitForTextMatch(
        page.getByTestId('inbox-message-list'),
        'Is my Honda Accord ready for pickup today?',
      );

      // Send SANDBOX reply
      await page.getByTestId('inbox-send-mode-select').selectOption('SANDBOX');
      await page
        .getByTestId('inbox-compose-input')
        .fill('Yes! Total settled at $0.00 — keys are at the service counter.');
      await page.getByTestId('inbox-send-btn').click();
      await waitForTextMatch(
        page.getByTestId('inbox-message-list'),
        'keys are at the service counter.',
      );

      await sweepViewportsAndThemes(page, '/counter/inbox');
      await saveLocatorCloseup(page.getByTestId('z56-sms-inbox'), SCREENSHOT_DIR, 'Z56-SMS-INBOX.png');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-inbox-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-inbox-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');

      // Send signed Twilio STOP webhook -> UI locks compose & displays inbox-optout-banner; API rejects 422 SMS_OPTED_OUT
      const stopParams = {
        MessageSid: `SM_E2E_STOP_${Date.now()}`,
        From: '+14155550199',
        To: '+14155550100',
        Body: 'STOP',
        SmsStatus: 'received',
      };
      const stopSig = computeTwilioSignature(twilioPath, stopParams, fakeTwilioToken);
      await page.evaluate(
        async ({ path, body, sig }) => {
          const r = await fetch(`/api${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              'x-twilio-signature': sig,
            },
            body,
          });
          if (!r.ok) throw new Error(`STOP webhook failed: ${r.status}`);
        },
        {
          path: twilioPath,
          body: new URLSearchParams(stopParams).toString(),
          sig: stopSig,
        },
      );

      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId(`inbox-thread-item-${seed.customerAId}`).click();
      await page.getByTestId('inbox-optout-banner').waitFor({ state: 'visible' });
      expect(await page.getByTestId('inbox-compose-input').isDisabled()).toBe(true);

      const blockedRes = await authedApiJson<{ code: string }>(
        page,
        `/v1/inbox/threads/${seed.customerAId}/messages`,
        {
          method: 'POST',
          body: { body: 'Should be blocked by TCPA STOP', channel: 'SMS', mode: 'SANDBOX' },
        },
      );
      expect(blockedRes.status).toBe(422);
      expect(blockedRes.json.code).toBe('SMS_OPTED_OUT');

      // Data Hub: verify >= 1,000 specs catalog, scheduled NHTSA sync, & VinBarcodeScannerModal
      await page.goto(`${webUrl}/counter/data-hub`, { waitUntil: 'networkidle' });
      await page.getByTestId('z52-automotive-data-hub').waitFor({ state: 'visible' });
      await waitForTextMatch(page.getByTestId('datahub-tab-catalog'), /1,\d{3}|1\d{3}/);

      // Scan VIN with Code 39 'I' prefix -> strips prefix and decodes 2019 Honda Accord
      await page.getByTestId('datahub-scan-vin-btn').click();
      await page.getByTestId('vin-barcode-scanner-modal').waitFor({ state: 'visible' });
      await page.getByTestId('vin-scanner-wedge-input').fill('I1HGCM82633A004352');
      expect(await page.getByTestId('vin-scanner-wedge-input').inputValue()).toBe(
        '1HGCM82633A004352',
      );
      expect(await page.getByTestId('vin-scanner-apply-btn').isEnabled()).toBe(true);
      await saveLocatorCloseup(
        page.getByTestId('vin-barcode-scanner-modal'),
        SCREENSHOT_DIR,
        'Z56-VIN-SCANNER.png',
      );
      await page.getByTestId('vin-scanner-apply-btn').click();
      await page.getByTestId('vin-barcode-scanner-modal').waitFor({ state: 'hidden' });
      await waitForTextMatch(page.getByTestId('datahub-specs-panel'), /honda/i);

      // Verify NHTSA sync schedule endpoint & TSB sync button
      const schedRes = await authedApiJson<{ schedules: Array<{ feed_url: string }> }>(
        page,
        '/v1/data-hub/nhtsa/schedule',
      );
      expect(schedRes.status).toBe(200);
      expect(schedRes.json.schedules.length).toBeGreaterThanOrEqual(1);

      await page.getByTestId('datahub-tab-nhtsa').click();
      await page.getByTestId('datahub-nhtsa-sync-btn').click();
      await page.getByTestId('datahub-tsb-E2E-TSB-V113-991').waitFor({ state: 'visible' });

      // Tech /bay VIN barcode scanner check (fresh unauthenticated context so '/' renders login card)
      const techContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const techPage = await techContext.newPage();
        await loginRole(techPage, webUrl, 'demo-tech-login', '/bay');
        await techPage.getByTestId('bay-scan-vin-btn').click();
        await techPage.getByTestId('vin-barcode-scanner-modal').waitFor({ state: 'visible' });
        await techPage.getByTestId('vin-scanner-wedge-input').fill('1HGCM82633A004352');
        await techPage.getByTestId('vin-scanner-apply-btn').click();
        await techPage.getByTestId('bay-vin-filter-banner').waitFor({ state: 'visible' });
        await waitForTextMatch(techPage.getByTestId('bay-vin-filter-banner'), '1HGCM82633A004352');
        await sweepViewportsAndThemes(techPage, '/bay vin-scanner');
      } finally {
        await techContext.close();
      }
    } finally {
      await context.close();
    }
  }, 120_000);
});
