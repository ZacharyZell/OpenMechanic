/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
  saveLocatorCloseup as saveCloseupToDir,
  setTheme,
  startFrontDoorProxy,
  waitForHttpOk,
} from './e2e-server.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const ELENA_UNSUB_TOKEN = 'shopA_marketing_unsub_token_seed_value';

function toLaDateKey(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

async function saveLocatorCloseup(
  locator: Parameters<typeof saveCloseupToDir>[0],
  filename: string,
) {
  return saveCloseupToDir(locator, SCREENSHOT_DIR, filename);
}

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

describe('V1.10 Business Scheduler App, Lifecycle Retention, Promo Attribution & TCPA Compliance (Z47–Z50)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v110-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v110-'));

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

  it('configures Business Scheduler (Z47), syncs holiday closures, weekly shifts, and approved PTO into live /drivers/[slug] booking availability', async () => {
    const beforeRes = await fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`);
    expect(beforeRes.status).toBe(200);
    const beforeDetail = (await beforeRes.json()) as {
      slots: Array<{
        start_iso: string;
        end_iso: string;
        available_tech_user_ids: string[];
      }>;
    };
    const distinctDates = Array.from(
      new Set(beforeDetail.slots.map((s) => toLaDateKey(s.start_iso))),
    );
    expect(distinctDates.length).toBeGreaterThanOrEqual(4);
    expect(beforeDetail.slots.every((s) => s.available_tech_user_ids.length === 0)).toBe(true);
    const targetClosedDate = distinctDates[2]!;
    const targetClosedSlot = beforeDetail.slots.find(
      (s) => toLaDateKey(s.start_iso) === targetClosedDate,
    )!;
    const ptoDate = distinctDates[3]!;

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
      await page.getByTestId('nav-scheduler').click();
      await page.waitForURL('**/counter/scheduler');

      const root = page.getByTestId('z47-business-scheduler');
      await root.waitFor({ state: 'visible' });
      await page.getByTestId('scheduler-capacity-strip').waitFor({ state: 'visible' });
      await page.getByTestId('scheduler-hours-form').waitFor({ state: 'visible' });
      await page.getByTestId('scheduler-exceptions-card').waitFor({ state: 'visible' });
      await page.getByTestId('scheduler-staff-roster').waitFor({ state: 'visible' });
      await page.getByTestId('scheduler-timeoff-queue').waitFor({ state: 'visible' });

      // Save operating hours cleanly
      await page.getByTestId('scheduler-save-hours-btn').click();
      await page.getByText('Shop operating hours updated').waitFor({ state: 'visible' });

      // Add a CLOSED holiday exception on a previously-open public slot date
      await page.getByTestId('scheduler-exception-date').fill(targetClosedDate);
      await page.getByTestId('scheduler-exception-type').selectOption('CLOSED');
      await page.getByTestId('scheduler-exception-label').fill('Shop Calibration Holiday');
      await page.getByTestId('scheduler-add-exception-btn').click();
      await page.getByTestId(`scheduler-exception-${targetClosedDate}`).waitFor({ state: 'visible' });

      // Verify holiday immediately removes slots from /drivers/genuine-motors and blocks booking with 409
      const afterClosureRes = await fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`);
      expect(afterClosureRes.status).toBe(200);
      const afterClosureDetail = (await afterClosureRes.json()) as {
        slots: Array<{ start_iso: string }>;
        upcoming_closures: Array<{ exception_date: string; exception_type: string; label: string }>;
      };
      expect(
        afterClosureDetail.slots.some((s) => toLaDateKey(s.start_iso) === targetClosedDate),
      ).toBe(false);
      expect(
        afterClosureDetail.upcoming_closures.some(
          (c) => c.exception_date === targetClosedDate && c.exception_type === 'CLOSED',
        ),
      ).toBe(true);

      const blockedBookRes = await fetch(`${webUrl}/api/v1/public/book/genuine-motors/requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          first_name: 'Holiday',
          last_name: 'Caller',
          phone_e164: '+14155550141',
          vehicle_year: 2020,
          vehicle_make: 'Honda',
          vehicle_model: 'Civic',
          scheduled_start: targetClosedSlot.start_iso,
          scheduled_end: targetClosedSlot.end_iso,
          concern_summary: 'Brake check',
          is_waiter: false,
          marketing_sms_opt_in: false,
          marketing_email_opt_in: false,
        }),
      });
      expect(blockedBookRes.status).toBe(409);

      // Apply Mon-Fri 8-5 + Lunch preset for techA and save weekly shift roster
      await page.getByTestId(`scheduler-staff-tab-${seed.techAId}`).click();
      await page.getByTestId('scheduler-preset-btn').click();
      await page.getByTestId('scheduler-save-shifts-btn').click();
      await page.getByText('Saved weekly shift roster').waitFor({ state: 'visible' });

      // Submit PTO for techA on ptoDate & approve it as Owner
      const ptoQueue = page.getByTestId('scheduler-timeoff-queue');
      await ptoQueue.locator('select').first().selectOption(seed.techAId);
      await page.getByTestId('scheduler-pto-start').fill(ptoDate);
      await page.getByTestId('scheduler-pto-end').fill(ptoDate);
      const createPtoPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/scheduler/time-off') && res.request().method() === 'POST',
      );
      await page.getByTestId('scheduler-pto-submit-btn').click();
      const createPtoRes = await createPtoPromise;
      expect(createPtoRes.status()).toBe(201);
      const { time_off: createdPto } = (await createPtoRes.json()) as {
        time_off: { id: string };
      };

      const approveBtn = page.getByTestId(`timeoff-approve-${createdPto.id}`);
      await approveBtn.waitFor({ state: 'visible' });
      await approveBtn.click();
      await page.getByText('Marked time-off request as APPROVED').waitFor({ state: 'visible' });

      // Verify public slots emit zero tech IDs (zero public PTO/schedule leak) while /counter/scheduler tracks approved PTO internally
      const afterPtoRes = await fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`);
      const afterPtoDetail = (await afterPtoRes.json()) as {
        slots: Array<{ start_iso: string; available_tech_user_ids: string[] }>;
      };
      const ptoDateSlots = afterPtoDetail.slots.filter((s) => toLaDateKey(s.start_iso) === ptoDate);
      expect(ptoDateSlots.length).toBeGreaterThan(0);
      expect(
        afterPtoDetail.slots.every((s) => s.available_tech_user_ids.length === 0),
      ).toBe(true);
      const ptoQueueText = await ptoQueue.innerText();
      expect(ptoQueueText).toContain('APPROVED');
      expect(ptoQueueText).toContain(ptoDate);

      // Capture Daylight & Under-Lift screenshots cleanly below sticky CounterShell bar
      await page.setViewportSize({ width: 1440, height: 1100 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-scheduler-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-scheduler-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z47-BUSINESS-SCHEDULER.png'),
        clip: { x: 240, y: 64, width: 1200, height: 980 },
      });

      await sweepViewportsAndThemes(page, '/counter/scheduler (Z47)');
    } finally {
      await ctx.close();
    }
  });

  it('manages Promos, Automations, Campaigns with TCPA opt-out suppression & quiet-hours drain (Z48), and applies RO Promo Attribution via ro-apply-promo-btn', async () => {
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
      await page.getByTestId('nav-campaigns').click();
      await page.waitForURL('**/counter/campaigns');

      const hub = page.getByTestId('z48-campaigns-hub');
      await hub.waitFor({ state: 'visible' });
      await page.getByTestId('campaigns-roi-strip').waitFor({ state: 'visible' });
      await page.getByTestId('promo-card-BRAKE25').waitFor({ state: 'visible' });
      await page.getByTestId('promo-card-OIL15').waitFor({ state: 'visible' });

      // Seeded attribution ROI is visible right away
      const initialRevText = await page.getByTestId('campaigns-attributed-revenue').innerText();
      expect(initialRevText).toContain('$');
      expect(initialRevText).not.toBe('$0.00');

      // Create storefront promo SUMMER40
      await page.getByTestId('promo-code-input').fill('SUMMER40');
      await page.getByTestId('promo-title-input').fill('$40 Off Suspension & Alignment');
      await page.getByTestId('promo-value-input').fill('40');
      const storeCb = page.getByTestId('promo-storefront-checkbox');
      if (!(await storeCb.isChecked())) {
        await storeCb.check();
      }
      await page.getByTestId('create-promo-btn').click();
      await page.getByTestId('promo-card-SUMMER40').waitFor({ state: 'visible' });

      // Toggle Declined Work Follow-Up automation rule & wait for completion before running rules
      const toggleDeclined = page.getByTestId('toggle-rule-DECLINED_JOB_FOLLOWUP');
      const togglePromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/campaigns/automations/DECLINED_JOB_FOLLOWUP') &&
          res.request().method() === 'PUT',
      );
      await toggleDeclined.click();
      const toggleRes = await togglePromise;
      expect(toggleRes.status()).toBe(200);
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="run-automations-btn"]')?.hasAttribute('disabled'),
      );

      const runAutoPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/campaigns/automations/run') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('run-automations-btn').click();
      const runAutoRes = await runAutoPromise;
      expect(runAutoRes.status()).toBe(200);
      await page.getByText('Automation run complete:').waitFor({ state: 'visible' });

      // Preview reachability & launch segmented broadcast campaign
      await page.getByTestId('campaign-name-input').fill('V110 Brake & Alignment Blast');
      const previewPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/campaigns/preview-audience') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('preview-audience-btn').click();
      const previewRes = await previewPromise;
      expect(previewRes.status()).toBe(200);
      const previewJson = (await previewRes.json()) as {
        total_matching: number;
        opted_out_count: number;
      };
      expect(previewJson.opted_out_count).toBeGreaterThanOrEqual(1);
      await page.getByTestId('campaign-audience-preview').waitFor({ state: 'visible' });

      const sendPromise = page.waitForResponse(
        (res) => res.url().includes('/send') && res.request().method() === 'POST',
      );
      await page.getByTestId('launch-campaign-btn').click();
      const sendRes = await sendPromise;
      expect(sendRes.status()).toBe(200);
      const sendJson = (await sendRes.json()) as {
        campaign: { id: string; status: string; suppressed_count: number };
      };
      expect(sendJson.campaign.suppressed_count).toBeGreaterThanOrEqual(1);

      // If launched outside 08:00-20:00 PT, drain via daytime override and verify transition to SENT + 409 duplicate send guard
      if (sendJson.campaign.status === 'SCHEDULED') {
        const drainJson = await page.evaluate(async () => {
          const r = await fetch('/api/v1/campaigns/drain-deferred', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ now_override_iso: '2026-11-28T20:00:00Z' }),
          });
          return { status: r.status, body: await r.json() };
        });
        expect(drainJson.status).toBe(200);
      }

      // Duplicate non-idempotent send on a SENT campaign must fail with 409 CAMPAIGN_ALREADY_SENT
      const dupSendStatus = await page.evaluate(async (campId: string) => {
        const r = await fetch(`/api/v1/campaigns/${campId}/send`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': `dup-check-${Date.now()}`,
          },
          credentials: 'include',
          body: JSON.stringify({ now_override_iso: '2026-11-28T20:00:00Z' }),
        });
        return r.status;
      }, sendJson.campaign.id);
      expect(dupSendStatus).toBe(409);

      await page.reload({ waitUntil: 'networkidle' });
      await page.getByTestId(`campaign-row-${sendJson.campaign.id}`).waitFor({ state: 'visible' });

      // Verify opted-out Shop A customer never received SENT/MANUAL_URI marketing delivery in DB
      const suppressedCountDb = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
        const res = await client.query<{ sent_cnt: string; skip_cnt: string }>(
          `SELECT
             COUNT(*) FILTER (WHERE c.marketing_sms_opt_in = false AND cd.status IN ('SENT', 'MANUAL_URI'))::text AS sent_cnt,
             COUNT(*) FILTER (WHERE c.marketing_sms_opt_in = false AND cd.status = 'SKIPPED_OPT_OUT')::text AS skip_cnt
           FROM campaign_deliveries cd
           JOIN customers c ON c.id = cd.customer_id
           WHERE cd.campaign_id = $1`,
          [sendJson.campaign.id],
        );
        return res.rows[0]!;
      });
      expect(Number(suppressedCountDb.sent_cnt)).toBe(0);
      expect(Number(suppressedCountDb.skip_cnt)).toBeGreaterThanOrEqual(1);

      // Capture Daylight & Under-Lift Z48 screenshots + sweep viewports
      await page.setViewportSize({ width: 1440, height: 1100 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-campaigns-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-campaigns-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'Z48-CAMPAIGNS-HUB.png'),
        clip: { x: 240, y: 64, width: 1200, height: 980 },
      });

      await sweepViewportsAndThemes(page, '/counter/campaigns (Z48)');

      // Apply SUMMER40 promo coupon cleanly on an open RO via ro-apply-promo-btn
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${webUrl}/counter/ro/${seed.fiftyLineRoId}`, {
        waitUntil: 'networkidle',
      });
      const applyBtn = page.getByTestId('ro-apply-promo-btn');
      await applyBtn.waitFor({ state: 'visible' });
      await applyBtn.click();
      await page.getByTestId('apply-promo-modal').waitFor({ state: 'visible' });
      await page.getByTestId('ro-promo-chip-SUMMER40').click();
      await page.getByTestId('apply-promo-confirm-btn').click();

      await page.getByText('Promo: SUMMER40').waitFor({ state: 'visible' });
      expect(await applyBtn.isDisabled()).toBe(true);
    } finally {
      await ctx.close();
    }
  });

  it('displays Storefront Shop Specials (Z49) with unbundled TCPA opt-in & ?promo pre-fill, and verifies zero-PII 1-click Unsubscribe (Z50)', async () => {
    // Public Shop Detail must not leak internal promo counters or tech/customer PII
    const shopRes = await fetch(`${webUrl}/api/v1/public/drivers/shops/genuine-motors`);
    expect(shopRes.status).toBe(200);
    const shopText = await shopRes.text();
    expect(shopText).not.toContain('redemption_count');
    expect(shopText).not.toContain('max_redemptions');
    expect(shopText).not.toContain('unit_cost_cents');
    expect(shopText).not.toContain('@shopa.local');

    const ctx: BrowserContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    try {
      await page.goto(`${webUrl}/drivers/genuine-motors?promo=SUMMER40`, {
        waitUntil: 'networkidle',
      });
      const specialsCard = page.getByTestId('z49-driver-specials');
      await specialsCard.waitFor({ state: 'visible' });
      await page.getByTestId('driver-special-card-BRAKE25').waitFor({ state: 'visible' });
      await page.getByTestId('driver-special-card-OIL15').waitFor({ state: 'visible' });
      await page.getByTestId('driver-special-card-SUMMER40').waitFor({ state: 'visible' });

      // Query param ?promo=SUMMER40 pre-fills promo input
      expect(await page.getByTestId('driver-booking-promo-code').inputValue()).toBe('SUMMER40');

      // Clicking Apply Offer updates promo code input cleanly
      await page.getByTestId('driver-special-apply-BRAKE25').click();
      expect(await page.getByTestId('driver-booking-promo-code').inputValue()).toBe('BRAKE25');

      // Unbundled marketing consent checkbox starts unchecked (false)
      expect(await page.getByTestId('driver-booking-marketing-optin').isChecked()).toBe(false);

      // Capture Z49 screenshots cleanly
      await page.setViewportSize({ width: 1440, height: 1100 });
      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-driver-specials-daylight.png'),
        fullPage: true,
      });
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-driver-specials-underlift.png'),
        fullPage: true,
      });
      await setTheme(page, 'daylight');
      await saveLocatorCloseup(specialsCard, 'Z49-DRIVER-SPECIALS.png');

      await sweepViewportsAndThemes(page, '/drivers/genuine-motors (Z49)');

      // Submit storefront booking leaving marketing checkbox UNCHECKED and verify DB promo_code & opt-out invariant
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByTestId('driver-slot-0').click();
      await page.getByTestId('driver-booking-first-name').fill('Jordan');
      await page.getByTestId('driver-booking-last-name').fill('Specials');
      await page.getByTestId('driver-booking-phone').fill('+14155550189');
      await page.getByTestId('driver-booking-email').fill('jordan.specials@driver.example');
      await page.getByTestId('driver-booking-year').fill('2020');
      await page.getByTestId('driver-booking-make').fill('Toyota');
      await page.getByTestId('driver-booking-model').fill('Camry');
      await page.getByTestId('driver-booking-concern').fill('Front brake pad & rotor inspection');

      const bookPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/public/book/genuine-motors/requests') &&
          res.request().method() === 'POST',
      );
      await page.getByTestId('driver-booking-submit-btn').click();
      const bookRes = await bookPromise;
      expect(bookRes.status()).toBe(201);
      await page.getByTestId('driver-booking-confirmation').waitFor({ state: 'visible' });

      const bookingDbCheck = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
        const res = await client.query<{
          promo_code: string | null;
          marketing_sms_opt_in: boolean;
          marketing_email_opt_in: boolean;
        }>(
          `SELECT a.promo_code, c.marketing_sms_opt_in, c.marketing_email_opt_in
           FROM appointments a
           JOIN customers c ON c.id = a.customer_id
           WHERE c.phone_e164 = '+14155550189'
           ORDER BY a.created_at DESC
           LIMIT 1`,
        );
        return res.rows[0];
      });
      expect(bookingDbCheck?.promo_code).toBe('BRAKE25');
      expect(bookingDbCheck?.marketing_sms_opt_in).toBe(false);
      expect(bookingDbCheck?.marketing_email_opt_in).toBe(false);

      // Z50 Public 1-Click Unsubscribe — zero PII exposed in API JSON or DOM
      await page.setViewportSize({ width: 720, height: 1024 });
      const unsubStatusPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/v1/public/unsubscribe/${ELENA_UNSUB_TOKEN}`) &&
          res.request().method() === 'GET',
      );
      await page.goto(`${webUrl}/unsubscribe/${ELENA_UNSUB_TOKEN}`, {
        waitUntil: 'networkidle',
      });
      const unsubStatusRes = await unsubStatusPromise;
      expect(unsubStatusRes.status()).toBe(200);
      const unsubApiText = await unsubStatusRes.text();
      for (const pii of ['Elena', 'Vance', 'phone_e164', '@', '+1']) {
        expect(unsubApiText).not.toContain(pii);
      }

      const unsubRoot = page.getByTestId('z50-public-unsubscribe');
      await unsubRoot.waitFor({ state: 'visible' });
      const unsubDomText = await unsubRoot.innerText();
      for (const pii of ['Elena', 'Vance', '@', '+1']) {
        expect(unsubDomText).not.toContain(pii);
      }

      await setTheme(page, 'daylight');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-unsubscribe-daylight.png'),
      });

      await page.getByTestId('unsubscribe-confirm-btn').click();
      await page.getByTestId('unsubscribe-confirmed-banner').waitFor({ state: 'visible' });

      await saveLocatorCloseup(unsubRoot, 'Z50-PUBLIC-UNSUBSCRIBE.png');
      await setTheme(page, 'underlift');
      await page.screenshot({
        path: join(SCREENSHOT_DIR, 'full-unsubscribe-underlift.png'),
      });
      await setTheme(page, 'daylight');

      const dbOptOut = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
        const res = await client.query<{
          marketing_sms_opt_in: boolean;
          marketing_email_opt_in: boolean;
        }>(
          'SELECT marketing_sms_opt_in, marketing_email_opt_in FROM customers WHERE id = $1',
          [seed.customerAId],
        );
        return res.rows[0]!;
      });
      expect(dbOptOut.marketing_sms_opt_in).toBe(false);
      expect(dbOptOut.marketing_email_opt_in).toBe(false);

      await sweepViewportsAndThemes(page, `/unsubscribe/${ELENA_UNSUB_TOKEN} (Z50)`);
    } finally {
      await ctx.close();
    }
  });
});
