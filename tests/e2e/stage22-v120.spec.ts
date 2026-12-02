/// <reference lib="dom" />
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  seedV120FleetDemo,
  type SeedResult,
  type SeedV120FleetDemoResult,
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
  '/Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots';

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
    await page.waitForTimeout(150);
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

describe('V1.20 Commercial Fleet Portal, PM/DOT Schedules & Consolidated Net-30 Billing (Z65)', () => {
  let pgDataDir = '';
  let mediaDir = '';
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let fleetDemo: SeedV120FleetDemoResult;
  let apiApp: Awaited<ReturnType<typeof buildApp>>['app'];
  let webProc: ChildProcess | null = null;
  let proxyClose: (() => Promise<void>) | null = null;
  let browser: Browser;

  let apiUrl = '';
  let webUrl = '';

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v120-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v120-e2e-'));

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
    fleetDemo = await seedV120FleetDemo(adminPool, seed);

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
    'verifies /counter/customers -> /counter/fleet (KPIs, PM/DOT pills, policy edit, PM rule create & mark serviced, portal link mint/revoke), unauthenticated /fleet/[token] zero-leakage & PO authorization persistence, Light/Dark Axe & overflow sweeps, and all 7 Z65 screenshots',
    async () => {
      const staffCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const staffPage = await staffCtx.newPage();

      let generatedTokenPath = '';
      let generatedTokenId = '';

      try {
        // 1. Login as Advisor and verify /counter/customers cross-link -> /counter/fleet
        await loginDemoButton(staffPage, webUrl, 'demo-advisor-login', '/counter');
        await staffPage.goto(`${webUrl}/counter/customers`, { waitUntil: 'networkidle' });

        await staffPage.getByTestId('crm-filter-FLEET').click();
        const northBayRow = staffPage.getByTestId(`crm-customer-${fleetDemo.customerId}`);
        await northBayRow.waitFor({ state: 'visible', timeout: 10_000 });
        await northBayRow.click();

        const openFleetHubLink = staffPage.getByTestId('customer-open-fleet-hub');
        await openFleetHubLink.waitFor({ state: 'visible', timeout: 10_000 });
        await openFleetHubLink.click();
        await staffPage.waitForURL('**/counter/fleet*');

        const fleetHubPage = staffPage.getByTestId('fleet-hub-page');
        await fleetHubPage.waitFor({ state: 'visible', timeout: 10_000 });

        // 2. Verify seeded North Bay Fleet & Contracting KPIs, units & PM/DOT pills
        await waitForTextMatch(fleetHubPage, /North Bay Fleet & Contracting/);
        await waitForTextMatch(fleetHubPage, /NBF-001/);
        await waitForTextMatch(fleetHubPage, /2022 Chevrolet Silverado 2500HD/);
        await waitForTextMatch(fleetHubPage, /2023 Ford Transit 350 HD/);
        await waitForTextMatch(fleetHubPage, /\$1,002\.15/);

        const silveradoCard = staffPage.getByTestId(
          `fleet-vehicle-card-${fleetDemo.silveradoVehicleId}`,
        );
        const transitCard = staffPage.getByTestId(
          `fleet-vehicle-card-${fleetDemo.transitVehicleId}`,
        );
        await waitForTextMatch(silveradoCard, /Overdue/i);
        await waitForTextMatch(silveradoCard, /DOT Expiring/i);
        await waitForTextMatch(transitCard, /Due Soon/i);
        await waitForTextMatch(transitCard, /DOT Compliant/i);

        // Verify raw API status enums (OVERDUE, DUE_SOON, EXPIRING_30D, COMPLIANT)
        const staffDetailJson = await staffPage.evaluate(async (custId) => {
          const res = await fetch(`/api/v1/fleet/accounts/${custId}`, { credentials: 'include' });
          return res.json() as Promise<{
            vehicles: Array<{
              worst_pm_status: string;
              dot_status: string;
              pm_rules: Array<{ pm_status: string; dot_status: string }>;
            }>;
          }>;
        }, fleetDemo.customerId);
        const allPmStatuses = staffDetailJson.vehicles.flatMap((v) =>
          v.pm_rules.map((r) => r.pm_status),
        );
        const allDotStatuses = staffDetailJson.vehicles.flatMap((v) =>
          v.pm_rules.map((r) => r.dot_status),
        );
        expect(allPmStatuses).toEqual(expect.arrayContaining(['OVERDUE', 'DUE_SOON']));
        expect(allDotStatuses).toEqual(expect.arrayContaining(['EXPIRING_30D', 'COMPLIANT']));

        // Capture Z65-fleet-hub-light-1440.png, Z65-closeup-pm-badges-light.png, Z65-fleet-hub-dark-1440.png
        await setTheme(staffPage, 'daylight');
        await staffPage.setViewportSize({ width: 1440, height: 900 });
        await staffPage.waitForTimeout(160);
        await staffPage.screenshot({
          path: join(SCREENSHOT_DIR, 'Z65-fleet-hub-light-1440.png'),
          fullPage: true,
        });

        await silveradoCard.scrollIntoViewIfNeeded();
        await transitCard.scrollIntoViewIfNeeded();
        await staffPage.waitForTimeout(140);
        const silBox = await silveradoCard.boundingBox();
        const trnBox = await transitCard.boundingBox();
        if (silBox && trnBox) {
          const minX = Math.max(0, Math.floor(Math.min(silBox.x, trnBox.x) - 6));
          const minY = Math.max(0, Math.floor(Math.min(silBox.y, trnBox.y) - 6));
          const maxX = Math.ceil(
            Math.max(silBox.x + silBox.width, trnBox.x + trnBox.width) + 6,
          );
          const maxY = Math.ceil(
            Math.max(silBox.y + silBox.height, trnBox.y + trnBox.height) + 6,
          );
          await staffPage.screenshot({
            path: join(SCREENSHOT_DIR, 'Z65-closeup-pm-badges-light.png'),
            clip: {
              x: minX,
              y: minY,
              width: Math.max(200, maxX - minX),
              height: Math.max(120, maxY - minY),
            },
          });
        } else {
          await saveLocatorCloseup(silveradoCard, SCREENSHOT_DIR, 'Z65-closeup-pm-badges-light.png');
        }

        await setTheme(staffPage, 'underlift');
        await staffPage.waitForTimeout(160);
        await staffPage.screenshot({
          path: join(SCREENSHOT_DIR, 'Z65-fleet-hub-dark-1440.png'),
          fullPage: true,
        });

        // Light & Dark Axe + overflow sweeps across 1440px, 720px, 344px on /counter/fleet
        await sweepViewportsAndThemes(staffPage, '/counter/fleet');

        // 3. Edit account policy (auto-approve cap + PO regex supporting PO-NBF-YYYY-##)
        await staffPage.getByTestId('fleet-tab-portal').click();
        const capInput = staffPage.getByTestId('fleet-policy-cap-input');
        await capInput.waitFor({ state: 'visible', timeout: 10_000 });
        await capInput.fill('2000.00');
        await staffPage
          .getByTestId('fleet-policy-regex-input')
          .fill('^(PO-NBF|NBF-PO)-[0-9]{4}-[0-9]{2,}$');
        await staffPage.getByTestId('fleet-save-policy-btn').click();
        await waitForTextMatch(staffPage.getByTestId('fleet-notice-banner'), /saved/i);

        // 4. Create a new PM rule on Transit 350 HD and mark it serviced
        await staffPage.getByTestId('fleet-tab-pm').click();
        await transitCard.locator('[data-testid^="fleet-add-pm-btn"]').click();
        const addPmModal = staffPage.getByTestId('z65-add-pm-modal');
        await addPmModal.waitFor({ state: 'visible', timeout: 10_000 });
        await staffPage.getByTestId('fleet-pm-tier-select').selectOption('PM_C');
        await staffPage.getByTestId('fleet-pm-title-input').fill('E2E Driveline & Hub Check');
        await staffPage.getByTestId('fleet-pm-miles-input').fill('15000');
        await staffPage.getByTestId('fleet-save-pm-rule-btn').click();
        await addPmModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(staffPage.getByTestId('fleet-notice-banner'), /PM \/ DOT schedule added/i);

        const newRuleCard = transitCard
          .locator('[data-testid^="fleet-pm-rule-"]')
          .filter({ hasText: 'E2E Driveline & Hub Check' })
          .first();
        await newRuleCard.waitFor({ state: 'visible', timeout: 10_000 });
        const newRuleTestId = await newRuleCard.getAttribute('data-testid');
        const newRuleId = newRuleTestId!.replace('fleet-pm-rule-', '');

        await staffPage.getByTestId(`fleet-mark-serviced-${newRuleId}`).click();
        const servicedModal = staffPage.getByTestId('z65-mark-serviced-modal');
        await servicedModal.waitFor({ state: 'visible', timeout: 10_000 });
        await staffPage.getByTestId('fleet-serviced-odometer-input').fill('62480');
        await staffPage.getByTestId('fleet-confirm-mark-serviced-btn').click();
        await servicedModal.waitFor({ state: 'hidden', timeout: 10_000 });
        await waitForTextMatch(staffPage.getByTestId('fleet-notice-banner'), /marked serviced/i);
        await waitForTextMatch(newRuleCard, /Next Due: 77,480 mi/i);

        // 5. Generate a fresh Fleet Manager Portal link (generate-fleet-token-btn -> fleet-portal-link-output)
        await staffPage.getByTestId('fleet-tab-portal').click();
        const tokenBtn = staffPage.getByTestId('generate-fleet-token-btn');
        await tokenBtn.waitFor({ state: 'visible', timeout: 10_000 });
        const mintRespPromise = staffPage.waitForResponse(
          (res) =>
            res.url().includes('/v1/fleet/accounts/') &&
            res.url().endsWith('/portal-tokens') &&
            res.request().method() === 'POST',
        );
        await tokenBtn.click();
        const mintResp = await mintRespPromise;
        expect(mintResp.status()).toBe(201);
        const mintBody = (await mintResp.json()) as {
          raw_token: string;
          portal_url: string;
          token_meta: { id: string };
        };
        generatedTokenId = mintBody.token_meta.id;
        generatedTokenPath = mintBody.portal_url || `/fleet/${mintBody.raw_token}`;

        const linkOutput = staffPage.getByTestId('fleet-portal-link-output');
        await linkOutput.waitFor({ state: 'visible', timeout: 10_000 });
        await waitForTextMatch(linkOutput, generatedTokenPath);

        // 6. Open /fleet/[token] in an UNAUTHENTICATED fresh browser context (ZERO cookies)
        const portalCtx = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 2,
        });
        const portalPage = await portalCtx.newPage();
        try {
          const cookies = await portalCtx.cookies();
          expect(cookies).toHaveLength(0);

          await portalPage.goto(`${webUrl}${generatedTokenPath}`, { waitUntil: 'networkidle' });
          const portalRoot = portalPage.getByTestId('fleet-portal-page');
          await portalRoot.waitFor({ state: 'visible', timeout: 15_000 });

          // Intercept live GET .../v1/public/fleet/:token JSON via Refresh click
          const snapshotResponsePromise = portalPage.waitForResponse(
            (res) =>
              res.url().includes(`/v1/public/fleet/${encodeURIComponent(mintBody.raw_token)}`) &&
              res.request().method() === 'GET',
          );
          await portalPage.getByRole('button', { name: 'Refresh', exact: true }).click();
          const snapshotResponse = await snapshotResponsePromise;
          expect(snapshotResponse.status()).toBe(200);
          const rawJsonText = await snapshotResponse.text();

          const renderedPageText = await portalPage.locator('body').innerText();
          for (const forbidden of [
            'unit_cost_cents',
            'core_cost_cents',
            'gp_percent',
            'margin_bps',
            'vendor_id',
            'flagged_hours',
            'tech_note',
            'token_hash',
            'Apex Auto',
            seed.shopBId,
            seed.customerBId,
            seed.customerAId,
          ]) {
            expect(rawJsonText, `Public fleet JSON leaked ${forbidden}`).not.toContain(forbidden);
            expect(renderedPageText, `Portal page leaked ${forbidden}`).not.toContain(forbidden);
          }

          // Verify vehicle roster, PM/DOT compliance view, consolidated Net-30 statement + aging
          await waitForTextMatch(portalRoot, /North Bay Fleet & Contracting/);
          await waitForTextMatch(portalRoot, /Auto-Approve Cap: \$2,000\.00/);
          const portalVehicles = portalPage.getByTestId('z65-fleet-portal-vehicles');
          await waitForTextMatch(portalVehicles, /2022 Chevrolet Silverado 2500HD/);
          await waitForTextMatch(portalVehicles, /2023 Ford Transit 350 HD/);
          await waitForTextMatch(portalVehicles, /Overdue/i);
          await waitForTextMatch(portalVehicles, /Due Soon/i);
          await waitForTextMatch(portalVehicles, /DOT Expiring/i);
          await waitForTextMatch(portalVehicles, /DOT Compliant/i);

          const portalStatement = portalPage.getByTestId('z65-fleet-portal-statement');
          await waitForTextMatch(portalStatement, /Consolidated Net-30 Statement/);
          await waitForTextMatch(portalStatement, /1001/);
          await waitForTextMatch(portalStatement, /\$1,002\.15/);
          await waitForTextMatch(portalStatement, /Current/);
          await waitForTextMatch(portalStatement, /1–30 Days/);

          // Capture Z65-fleet-portal-light-1440.png, Z65-fleet-portal-dark-1440.png,
          // Z65-closeup-po-approval-dark.png, and Z65-fleet-portal-mobile-344.png
          await setTheme(portalPage, 'daylight');
          await portalPage.setViewportSize({ width: 1440, height: 900 });
          await portalPage.waitForTimeout(160);
          await portalPage.screenshot({
            path: join(SCREENSHOT_DIR, 'Z65-fleet-portal-light-1440.png'),
            fullPage: true,
          });

          await setTheme(portalPage, 'underlift');
          await portalPage.waitForTimeout(160);
          await portalPage.screenshot({
            path: join(SCREENSHOT_DIR, 'Z65-fleet-portal-dark-1440.png'),
            fullPage: true,
          });

          const approvalCard = portalPage.getByTestId(
            `fleet-portal-approval-card-${fleetDemo.awaitingAuthRoId}`,
          );
          await approvalCard.waitFor({ state: 'visible', timeout: 10_000 });
          await saveLocatorCloseup(
            approvalCard,
            SCREENSHOT_DIR,
            'Z65-closeup-po-approval-dark.png',
          );

          await setTheme(portalPage, 'daylight');
          await portalPage.setViewportSize({ width: 344, height: 882 });
          await portalPage.waitForTimeout(160);
          await portalPage.screenshot({
            path: join(SCREENSHOT_DIR, 'Z65-fleet-portal-mobile-344.png'),
            fullPage: false,
          });

          // Run Light/Dark Axe contrast & 0px overflow checks across 1440px, 720px, 344px
          await sweepViewportsAndThemes(portalPage, '/fleet/[token]');

          // Fill PO # (PO-NBF-2026-042) & submit po-authorize-submit-btn -> verify succeeds & persists across reload
          await approvalCard.getByTestId('fleet-po-number-input').fill('PO-NBF-2026-042');
          await approvalCard.getByTestId('po-authorize-submit-btn').click();
          await waitForTextMatch(
            portalPage.getByTestId('fleet-portal-action-notice'),
            /authorized with PO #PO-NBF-2026-042/i,
          );
          await waitForTextMatch(
            portalPage.getByTestId('z65-fleet-portal-approvals'),
            /No fleet estimates are currently awaiting PO authorization/i,
          );

          await portalPage.reload({ waitUntil: 'networkidle' });
          await waitForTextMatch(
            portalPage.getByTestId('z65-fleet-portal-approvals'),
            /Estimates Awaiting PO Approval \(0\)/,
          );
          await waitForTextMatch(
            portalPage.getByTestId('z65-fleet-portal-approvals'),
            /No fleet estimates are currently awaiting PO authorization/i,
          );

          // 7. Back on /counter/fleet -> verify PO authorization logged, then revoke token
          await staffPage.getByTestId('fleet-tab-approvals').click();
          await staffPage.getByRole('button', { name: 'Refresh', exact: true }).click();
          await waitForTextMatch(staffPage.getByTestId('fleet-hub-page'), /PO-NBF-2026-042/);

          await staffPage.getByTestId('fleet-tab-portal').click();
          const revokeBtn = staffPage.getByTestId(`fleet-revoke-token-${generatedTokenId}`);
          await revokeBtn.waitFor({ state: 'visible', timeout: 10_000 });
          await revokeBtn.click();
          await waitForTextMatch(staffPage.getByTestId('fleet-notice-banner'), /revoked/i);
          await waitForTextMatch(
            staffPage.getByTestId(`fleet-token-row-${generatedTokenId}`),
            /REVOKED/,
          );

          // 8. Unauthenticated /fleet/[token] now renders fleet-portal-error cleanly
          await portalPage.goto(`${webUrl}${generatedTokenPath}`, { waitUntil: 'networkidle' });
          const errorCard = portalPage.getByTestId('fleet-portal-error');
          await errorCard.waitFor({ state: 'visible', timeout: 10_000 });
          await waitForTextMatch(errorCard, /Fleet Portal Link Unavailable/i);
          await assertNoOverflowAndZeroContrastViolations(
            portalPage,
            '/fleet/[token] revoked error view',
          );
        } finally {
          await portalCtx.close();
        }

        // 9. Confirm all 7 required Z65 screenshots exist on disk
        for (const file of [
          'Z65-fleet-hub-light-1440.png',
          'Z65-fleet-hub-dark-1440.png',
          'Z65-fleet-portal-light-1440.png',
          'Z65-fleet-portal-dark-1440.png',
          'Z65-fleet-portal-mobile-344.png',
          'Z65-closeup-po-approval-dark.png',
          'Z65-closeup-pm-badges-light.png',
        ]) {
          expect(existsSync(join(SCREENSHOT_DIR, file)), `Missing screenshot ${file}`).toBe(true);
        }
      } finally {
        await staffCtx.close();
      }
    },
    240_000,
  );
});
