/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { NhtsaVehicleProvider } from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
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
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

async function loginOwner(page: Page, webUrl: string): Promise<void> {
  await page.goto(`${webUrl}/`, { waitUntil: 'networkidle' });
  await page.getByTestId('demo-owner-login').click();
  await page.waitForURL('**/counter');
}

async function sweepViewportsAndThemes(page: Page, routeLabel: string): Promise<void> {
  for (const vp of [
    { width: 1440, height: 900, name: '1440px' },
    { width: 720, height: 1024, name: '720px' },
    { width: 344, height: 882, name: '344px' },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(100);
    for (const theme of ['daylight', 'underlift'] as const) {
      await setTheme(page, theme);
      await assertNoOverflowAndZeroContrastViolations(
        page,
        `${routeLabel} ${vp.name} [${theme}]`,
      );
    }
  }
}

describe('V1.12 Automotive Data Hub, NHTSA Bulk TSBs, Wholesaler Punchout & Commercial Labor Guides (Z52–Z53)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v112-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v112-'));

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
            Results: [],
            results: [
              {
                NHTSACampaignNumber: '24V112000',
                Component: 'FUEL SYSTEM, GASOLINE:DELIVERY:FUEL PUMP',
                Summary: 'Fuel pump impeller may swell and stall engine.',
                Consequence: 'Sudden loss of motive power.',
                Remedy: 'Replace low-pressure fuel pump assembly.',
                ReportReceivedDate: '2024-03-01',
                ParkIt: false,
                ParkOutside: false,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });

    const deterministicComplaintsFetcher: NonNullable<
      NonNullable<Parameters<typeof buildApp>[0]>['complaintsFetcher']
    > = async () => [
      {
        odiNumber: 11580001,
        components: 'SERVICE BRAKES',
        summary: 'Premature rear pad wear complaint',
        crash: false,
        fire: false,
      },
    ];

    const deterministicTsbFeedFetcher = (async () => {
      const tsv = [
        'BULID\tNHTSA_ITEM_NUMBER\tREPLACEMENT_BULLETIN\tDATE_ADDED\tTSB_ID\tMFR_COMM_TYPE\tMFR_INTERNAL_NUM\tDATE_OF_COMMUNICATION\tMAKE\tMODEL\tMODEL_YEAR\tCOMPONENT_DESCRIPTION\tSUMMARY',
        '10248811\t10248811\t\t20240501\tE2E-TSB-991\tService Bulletin\tA24-041\t20240415\tHONDA\tACCORD\t2019\tELECTRONIC STABILITY CONTROL\tUpdated VSA modulator software calibration for brake assist smoothness.',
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
      complaintsFetcher: deterministicComplaintsFetcher,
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
  });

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
        // Ignore stop errors
      }
      rmSync(pgDataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('loads Automotive Data Hub (Z52) 120+ specs dossier, evaluates DUE_NOW maintenance intervals, enforces NHTSA SSRF & imports ODI TSV TSBs, gates 428 commercial labor guides, and extends VehicleQuickSpecsCard', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginOwner(page, webUrl);
      const moreTools = page.getByTestId('sidebar-more-tools-toggle');
      if (await moreTools.isVisible() && (await moreTools.getAttribute('aria-expanded')) === 'false') {
        await moreTools.click();
      }
      await page.getByTestId('nav-data-hub').click();
      await page.waitForURL('**/counter/data-hub');

      const hub = page.getByTestId('z52-automotive-data-hub');
      await hub.waitFor({ state: 'visible' });
      await page.waitForFunction(
        () => {
          const text = document.body.innerText;
          const m = text.match(/(\d+)\s+Specs Indexed/);
          return m !== null && Number(m[1]) >= 120 && text.includes('Transmission Fluid');
        },
        { timeout: 15_000 },
      );
      await page.getByTestId('datahub-specs-panel').waitFor({ state: 'visible' });
      await page.getByTestId('datahub-maintenance-panel').waitFor({ state: 'visible' });

      // 120+ objective trims seeded & extended fluid/fuel specs visible
      const hubText = await hub.innerText();
      const specsBadgeMatch = hubText.match(/(\d+)\s+Specs Indexed/);
      expect(Number(specsBadgeMatch?.[1] ?? '0')).toBeGreaterThanOrEqual(120);
      expect(hubText.toUpperCase()).toContain('TRANSMISSION FLUID');
      expect(hubText.toUpperCase()).toContain('BRAKE FLUID');
      expect(hubText.toUpperCase()).toContain('FUEL TYPE');

      // Mileage evaluation produces DUE_NOW at 90,000 mi
      await page.getByTestId('datahub-mileage-input').fill('90000');
      const lookupPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/data-hub/dossier') && res.request().method() === 'GET',
      );
      await page.getByTestId('datahub-lookup-btn').click();
      const lookupRes = await lookupPromise;
      expect(lookupRes.status()).toBe(200);
      expect(await page.getByTestId('datahub-maintenance-panel').innerText()).toContain('DUE_NOW');

      // Capture Z52 overview screenshot cleanly in Daylight & Under-Lift
      await page.setViewportSize({ width: 1440, height: 1100 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-datahub-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-datahub-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z52-AUTOMOTIVE-DATA-HUB.png'),
        clip: { x: 240, y: 64, width: 1200, height: 980 },
      });

      await sweepViewportsAndThemes(page, '/counter/data-hub (Z52)');

      // Catalog browser shows 120+ specs
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByTestId('datahub-tab-catalog').click();
      await page.getByTestId('datahub-specs-catalog').waitFor({ state: 'visible' });

      // NHTSA tab: disclaimer, SSRF rejection on untrusted host, deterministic TSV import
      await page.getByTestId('datahub-tab-nhtsa').click();
      await page.getByTestId('datahub-nhtsa-panel').waitFor({ state: 'visible' });
      await page.getByTestId('datahub-recall-disclaimer').waitFor({ state: 'visible' });

      const ssrfStatus = await page.evaluate(async () => {
        const r = await fetch('/api/v1/data-hub/nhtsa/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            feed_url: 'http://169.254.169.254/latest/meta-data/',
          }),
        });
        return r.status;
      });
      expect(ssrfStatus).toBe(400);

      const syncPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/data-hub/nhtsa/sync') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('datahub-nhtsa-sync-btn').click();
      const syncRes = await syncPromise;
      expect(syncRes.status()).toBe(200);
      await page.getByTestId('datahub-tsb-E2E-TSB-991').waitFor({ state: 'visible' });

      // Labor guide tab & explicit 428 PARTNER_CREDENTIALS_REQUIRED check
      await page.getByTestId('datahub-tab-labor').click();
      await page.getByTestId('datahub-labor-panel').waitFor({ state: 'visible' });
      await page.getByTestId('datahub-adapters-panel').waitFor({ state: 'visible' });

      const labor428 = await page.evaluate(async () => {
        const r = await fetch(
          '/api/v1/data-hub/labor/search?q=brake&provider=motor_daas&year=2019&make=Honda&model=Accord',
          { credentials: 'include' },
        );
        return { status: r.status, body: await r.json() };
      });
      expect(labor428.status).toBe(428);

      // RO Quick-Specs Card includes Data Hub link & extended fluid specs
      await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });
      await page.getByTestId('quick-spec-data-hub-link').waitFor({ state: 'visible' });
    } finally {
      await ctx.close();
    }
  });

  it('enforces LIVE 428 wholesaler gating, runs SANDBOX PartsTech cart import -> RO line (core zero-markup) + PO + Commission Ledger (Z53), and exposes commercial settings adapters', async () => {
    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await loginOwner(page, webUrl);
      await page.goto(`${webUrl}/counter/parts`, { waitUntil: 'networkidle' });
      await page.getByTestId('parts-tab-punchout').click();

      const punchout = page.getByTestId('z53-wholesaler-punchout');
      await punchout.waitFor({ state: 'visible' });

      // LIVE PartsTech punchout must fail closed with 428 PARTNER_CREDENTIALS_REQUIRED when unconfigured
      const livePromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/wholesaler/punchout/sessions') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('punchout-live-partstech').click();
      const liveRes = await livePromise;
      expect(liveRes.status()).toBe(428);
      await page.getByTestId('punchout-error-banner').waitFor({ state: 'visible' });

      // Select target RO and launch opt-in SANDBOX PartsTech punchout cart
      await page.getByTestId('punchout-target-ro-select').selectOption(seed.fiftyLineRoId);
      await page.waitForTimeout(150);

      const sandboxPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/wholesaler/punchout/sessions') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('punchout-sandbox-partstech').click();
      const sandboxRes = await sandboxPromise;
      expect(sandboxRes.status()).toBe(201);
      const { session: createdSession } = (await sandboxRes.json()) as {
        session: { id: string; cart_items_jsonb: Array<Record<string, unknown>> };
      };

      await page.getByTestId('punchout-cart-panel').waitFor({ state: 'visible' });
      await page.getByTestId('punchout-sandbox-badge').waitFor({ state: 'visible' });

      // Capture Z53 Punchout screenshots in Daylight & Under-Lift before import
      await page.setViewportSize({ width: 1440, height: 1100 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-punchout-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-punchout-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="z53-wholesaler-punchout"]');
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 72;
          window.scrollTo(0, Math.max(0, top));
        }
      });
      await page.waitForTimeout(80);
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z53-WHOLESALER-PUNCHOUT.png'),
        clip: { x: 240, y: 64, width: 1200, height: 980 },
      });

      await sweepViewportsAndThemes(page, '/counter/parts#punchout (Z53)');

      // Import cart into RO & linked PO
      await page.setViewportSize({ width: 1440, height: 900 });
      const importPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/wholesaler/punchout/sessions/${createdSession.id}/import`) &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('punchout-import-btn').click();
      const importRes = await importPromise;
      expect(importRes.status()).toBe(201);
      const importBody = (await importRes.json()) as {
        purchase_order: { id: string; po_number: string; is_sandbox: boolean };
        imported_lines: Array<{
          ro_line_item_id: string | null;
          unit_cost_cents: number;
          core_cost_cents: number;
          computed_unit_sell_cents: number;
        }>;
      };
      await page.getByTestId('punchout-import-success').waitFor({ state: 'visible' });
      expect(importBody.purchase_order.is_sandbox).toBe(true);

      // Verify core charge passed through at 0% markup while computed_unit_sell_cents > unit_cost_cents
      const coreItem = importBody.imported_lines.find((l) => l.core_cost_cents > 0);
      expect(coreItem).toBeDefined();
      expect(coreItem!.ro_line_item_id).toBeTruthy();
      expect(coreItem!.computed_unit_sell_cents).toBeGreaterThan(coreItem!.unit_cost_cents);

      // Verify persisted RO line_item has zero markup on core_price_cents === core_cost_cents
      const dbRoLine = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
        const res = await client.query<{
          unit_cost_cents: string;
          unit_price_cents: string;
          core_cost_cents: string;
          core_price_cents: string;
        }>(
          'SELECT unit_cost_cents::text, unit_price_cents::text, core_cost_cents::text, core_price_cents::text FROM line_items WHERE id = $1',
          [coreItem!.ro_line_item_id],
        );
        return res.rows[0]!;
      });
      expect(Number(dbRoLine.core_price_cents)).toBe(Number(dbRoLine.core_cost_cents));
      expect(Number(dbRoLine.unit_price_cents)).toBe(coreItem!.computed_unit_sell_cents);

      // Single-import guard: second import with new Idempotency-Key returns 409 PUNCHOUT_ALREADY_IMPORTED
      const dupImportStatus = await page.evaluate(
        async (args: { sessionId: string; items: unknown[] }) => {
          const r = await fetch(`/api/v1/wholesaler/punchout/sessions/${args.sessionId}/import`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'idempotency-key': `dup-import-${Date.now()}`,
            },
            credentials: 'include',
            body: JSON.stringify({ auto_submit_po: true, items: args.items }),
          });
          return r.status;
        },
        { sessionId: createdSession.id, items: createdSession.cart_items_jsonb },
      );
      expect(dupImportStatus).toBe(409);

      // DB verification under om_app RLS
      const dbPo = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
        const res = await client.query<{ po_source: string; is_sandbox: boolean }>(
          'SELECT po_source, is_sandbox FROM purchase_orders WHERE id = $1',
          [importBody.purchase_order.id],
        );
        return res.rows[0];
      });
      expect(dbPo).toEqual({ po_source: 'PARTSTECH', is_sandbox: true });

      // Commission Ledger displays newly imported SANDBOX PARTSTECH PO
      await page.getByTestId('parts-tab-commissions').click();
      await page.getByTestId('z53-commission-ledger').waitFor({ state: 'visible' });
      await page
        .getByTestId(`commission-row-${importBody.purchase_order.po_number}`)
        .waitFor({ state: 'visible' });
      await sweepViewportsAndThemes(page, '/counter/parts#commissions (Z53)');

      // Counter Settings shows Commercial Labor Adapters (motor_daas, autodata, haynespro)
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
      await page.getByTestId('settings-tab-integrations').click();
      const settingsText = await page.locator('main').innerText();
      expect(settingsText).toContain('MOTOR DaaS');
      expect(settingsText).toContain('Autodata');
      expect(settingsText).toContain('HaynesPro');
    } finally {
      await ctx.close();
    }
  });
});
