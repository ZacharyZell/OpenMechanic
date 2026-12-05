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
const DEMO_PASS = ['demo', '1234'].join('');

async function saveZ72Screenshot(page: Page, filename: string, fullPage = false): Promise<string> {
  const primary = join(BRAIN_SCREENSHOT_DIR, filename);
  const mirror = join(DOCS_SCREENSHOT_DIR, filename);
  await page.screenshot({ path: primary, fullPage });
  copyFileSync(primary, mirror);
  return primary;
}

async function saveZ72LocatorScreenshot(locator: Locator, filename: string): Promise<string> {
  const primary = join(BRAIN_SCREENSHOT_DIR, filename);
  const mirror = join(DOCS_SCREENSHOT_DIR, filename);
  await locator.screenshot({ path: primary });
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
  waitForRedirectUrl?: string,
): Promise<void> {
  await page.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
  const emailInput = page.locator('input[type="email"]');
  const passwordInput = page.locator('input[type="password"]');
  await emailInput.waitFor({ state: 'visible', timeout: 10_000 });
  await emailInput.fill(email);
  await passwordInput.fill(cred);
  await page.locator('button[type="submit"]').click();
  if (waitForRedirectUrl) {
    await page.waitForURL(`**${waitForRedirectUrl}*`);
    await page.waitForLoadState('networkidle');
  }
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
  await page.setViewportSize(restoreViewport);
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

async function tapBayPinDigits(page: Page, digits: string): Promise<void> {
  for (const ch of digits) {
    await page.getByTestId(`bay-pin-key-${ch}`).click();
  }
}

describe('V1.27 Team, Employee Profiles, Staff Login & Granular Permissions (Z72)', () => {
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
    pgDataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v127-e2e-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v127-e2e-'));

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
      DEMO_PASSWORD: DEMO_PASS,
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
    'Part 1 (Regression, Team CRUD & Invite Flow): CounterShell Simple <= 10, settings-mechanic-profiles preserved, 72h INVITE onboarding (/bay & /counter), 410 replay, Axe & Overflow',
    async () => {
      const ownerCtx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
      });
      const ownerPage = await ownerCtx.newPage();

      try {
        // 1A. CounterShell Simple mode (1280x800): topLinkCount <= 10 & scrollHeight <= clientHeight + 2
        await loginDemoButton(ownerPage, webUrl, 'demo-owner-login', '/counter');
        await ownerPage.setViewportSize({ width: 1280, height: 800 });
        await ownerPage.waitForTimeout(180);

        const sidebarNav = ownerPage.locator('[data-testid="counter-sidebar"] nav');
        await sidebarNav.waitFor({ state: 'visible' });
        const sidebarDims = await sidebarNav.evaluate((el) => ({
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          topLinkCount: el.querySelectorAll(':scope > div:first-child a').length,
        }));
        expect(sidebarDims.topLinkCount).toBeLessThanOrEqual(10);
        expect(sidebarDims.scrollHeight).toBeLessThanOrEqual(sidebarDims.clientHeight + 2);

        // 1B. Settings -> Team & Adapters preserves settings-mechanic-profiles & Add Shop Location
        await ownerPage.goto(`${webUrl}/counter/settings`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('settings-tab-integrations').click();
        await ownerPage.getByTestId('settings-mechanic-profiles').waitFor({ state: 'visible' });
        await ownerPage.getByText('Add Shop Location').first().waitFor({ state: 'visible' });

        // 1C. Switch to Team & Access (?tab=team) at 1440x900
        await ownerPage.setViewportSize({ width: 1440, height: 900 });
        await ownerPage.goto(`${webUrl}/counter/settings?tab=team`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('z72-team-access-section').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('z72-team-roster-table').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('team-member-row-tech@shopa.local').waitFor({ state: 'visible' });

        await setTheme(ownerPage, 'daylight');
        await ownerPage.waitForTimeout(160);
        await saveZ72Screenshot(ownerPage, 'Z72-team-roster-1440.png', false);

        // Light + Dark Axe & 0px overflow across 1440/720/390/344 & >= 12px text
        await assertFullAxeLightAndDark(ownerPage, '/counter/settings?tab=team');
        await assertZeroHorizontalOverflowAllViewports(ownerPage, '/counter/settings?tab=team');
        await assertZeroSub12PxText(ownerPage, '/counter/settings?tab=team');

        // 1D. Add disposable TECH employee via INVITE mode & capture CredentialsShareModal
        await ownerPage.getByTestId('team-add-employee-btn').click();
        await ownerPage.getByTestId('z72-add-employee-modal').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('add-employee-name-input').fill('Jordan Vega');
        await ownerPage.getByTestId('add-employee-email-input').fill('jordan.tech@shopa.local');
        await ownerPage.getByTestId('add-employee-phone-input').fill('(415) 555-0188');
        await ownerPage.getByTestId('add-employee-title-input').fill('Master Diagnostic Tech');
        await ownerPage.getByTestId('add-employee-role-select').selectOption('TECH');
        await ownerPage.getByTestId('add-employee-mode-select').selectOption('INVITE');
        await ownerPage.getByTestId('add-employee-submit-btn').click();

        await ownerPage.getByTestId('z72-credentials-share-modal').waitFor({ state: 'visible' });
        const techInviteUrlText = (
          await ownerPage.getByTestId('credentials-invite-url-value').innerText()
        ).trim();
        expect(techInviteUrlText).toContain('/invite/');

        await setTheme(ownerPage, 'daylight');
        await ownerPage.waitForTimeout(140);
        await saveZ72Screenshot(ownerPage, 'Z72-add-employee-invite-1440.png', false);
        await ownerPage.getByTestId('credentials-share-done-btn').click();

        // 1E. Open /invite/[token] in a fresh isolated browser context -> Axe + Overflow + Touch inputs -> Accept -> /bay
        const techInviteCtx = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 2,
        });
        const techInvitePage = await techInviteCtx.newPage();
        try {
          await techInvitePage.goto(techInviteUrlText, { waitUntil: 'networkidle' });
          await techInvitePage.getByTestId('z72-invite-accept-page').waitFor({ state: 'visible' });
          await techInvitePage.getByTestId('invite-password-input').waitFor({ state: 'visible' });

          // Check >= 44px touch inputs
          for (const inputId of [
            'invite-password-input',
            'invite-confirm-password-input',
            'invite-pin-input',
          ]) {
            const box = await techInvitePage.getByTestId(inputId).boundingBox();
            expect(box?.height, `${inputId} must be >= 44px`).toBeGreaterThanOrEqual(44);
          }

          await setTheme(techInvitePage, 'daylight');
          await techInvitePage.waitForTimeout(150);
          await saveZ72Screenshot(techInvitePage, 'Z72-invite-accept-1440.png', false);

          await assertFullAxeLightAndDark(techInvitePage, '/invite/[token]');
          await assertZeroHorizontalOverflowAllViewports(techInvitePage, '/invite/[token]');
          await techInvitePage.setViewportSize({ width: 390, height: 844 });
          await assertMobileInputsAtLeast16Px(techInvitePage, '/invite/[token] (390px)');
          await techInvitePage.setViewportSize({ width: 1440, height: 900 });

          await techInvitePage.getByTestId('invite-password-input').fill('JordanTech!2027');
          await techInvitePage.getByTestId('invite-confirm-password-input').fill('JordanTech!2027');
          await techInvitePage.getByTestId('invite-pin-input').fill('5678');
          await techInvitePage.getByTestId('invite-accept-submit-btn').click();

          await techInvitePage.waitForURL('**/bay*');
          await techInvitePage.waitForLoadState('networkidle');
          await techInvitePage.getByRole('heading', { name: /Bay Workbench/i }).waitFor({ state: 'visible' });
        } finally {
          await techInviteCtx.close();
        }

        // 1F. Single-use invite replay in another fresh context shows clean 410 error
        const replayCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const replayPage = await replayCtx.newPage();
        try {
          const invitePath = new URL(techInviteUrlText).pathname;
          const tokenPart = invitePath.split('/').pop()!;
          const apiStatusPromise = replayPage.waitForResponse(
            (res) => res.url().includes(`/v1/public/invites/${tokenPart}`) && res.request().method() === 'GET',
          );
          await replayPage.goto(techInviteUrlText, { waitUntil: 'networkidle' });
          const apiRes = await apiStatusPromise;
          expect(apiRes.status()).toBe(410);
          await replayPage.getByTestId('invite-invalid-card').waitFor({ state: 'visible' });
        } finally {
          await replayCtx.close();
        }

        // 1G. Also verify SERVICE_ADVISOR invite redirects cleanly to /counter
        await ownerPage.getByTestId('team-add-employee-btn').click();
        await ownerPage.getByTestId('z72-add-employee-modal').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('add-employee-name-input').fill('Maya Lin');
        await ownerPage.getByTestId('add-employee-email-input').fill('maya.advisor@shopa.local');
        await ownerPage.getByTestId('add-employee-role-select').selectOption('SERVICE_ADVISOR');
        await ownerPage.getByTestId('add-employee-mode-select').selectOption('INVITE');
        await ownerPage.getByTestId('add-employee-submit-btn').click();
        await ownerPage.getByTestId('z72-credentials-share-modal').waitFor({ state: 'visible' });
        const advInviteUrl = (
          await ownerPage.getByTestId('credentials-invite-url-value').innerText()
        ).trim();
        await ownerPage.getByTestId('credentials-share-done-btn').click();

        const advInviteCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const advInvitePage = await advInviteCtx.newPage();
        try {
          await advInvitePage.goto(advInviteUrl, { waitUntil: 'networkidle' });
          await advInvitePage.getByTestId('invite-password-input').fill('MayaAdvisor!2027');
          await advInvitePage.getByTestId('invite-confirm-password-input').fill('MayaAdvisor!2027');
          await advInvitePage.getByTestId('invite-accept-submit-btn').click();
          await advInvitePage.waitForURL('**/counter*');
          await advInvitePage.waitForLoadState('networkidle');
        } finally {
          await advInviteCtx.close();
        }
      } finally {
        await ownerCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 2 (Temp Password Gate, Deactivate/Reactivate Revocation & Granular Permissions): Forced password gate blocks routes until rotated, live 401 SESSION_REVOKED, live ro.discounts_apply 403/200 & Z72 permissions/security screenshots',
    async () => {
      const ownerCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const ownerPage = await ownerCtx.newPage();

      try {
        await loginDemoButton(ownerPage, webUrl, 'demo-owner-login', '/counter');
        await ownerPage.goto(`${webUrl}/counter/settings?tab=team`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('z72-team-roster-table').waitFor({ state: 'visible' });

        // 2A. Reset Maya (disposable advisor) with Temp Password
        await ownerPage.getByTestId('team-manage-member-maya.advisor@shopa.local').click();
        await ownerPage.getByTestId('z72-team-member-modal').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('team-member-tab-login').click();
        await ownerPage.getByTestId('team-member-reset-temp-pw-btn').click();

        await ownerPage.getByTestId('z72-credentials-share-modal').waitFor({ state: 'visible' });
        const tempPassword = (
          await ownerPage.getByTestId('credentials-temp-password-value').innerText()
        ).trim();
        expect(tempPassword.length).toBeGreaterThanOrEqual(10);
        await ownerPage.getByTestId('credentials-share-done-btn').click();
        await ownerPage.keyboard.press('Escape');

        // 2B. Maya logs in on / -> hits z72-forced-password-gate; operational routes blocked until rotated
        const mayaCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const mayaPage = await mayaCtx.newPage();
        try {
          await loginWithEmail(mayaPage, webUrl, 'maya.advisor@shopa.local', tempPassword);
          await mayaPage.getByTestId('z72-forced-password-gate').waitFor({ state: 'visible' });

          const blockedApi = await authedApiJson<{ code?: string }>(mayaPage, '/api/v1/dispatch');
          expect(blockedApi.status).toBe(403);
          expect(blockedApi.data.code).toBe('PASSWORD_CHANGE_REQUIRED');

          // Rotate via current_password + new_password
          const rotatedPw = 'MayaRotated!2027';
          await mayaPage.getByTestId('forced-current-password-input').fill(tempPassword);
          await mayaPage.getByTestId('forced-new-password-input').fill(rotatedPw);
          await mayaPage.getByTestId('forced-confirm-password-input').fill(rotatedPw);
          await mayaPage.getByTestId('forced-password-submit-btn').click();

          await mayaPage.waitForURL('**/counter*');
          await mayaPage.waitForLoadState('networkidle');
          const unlockedApi = await authedApiJson(mayaPage, '/api/v1/dispatch');
          expect(unlockedApi.status).toBe(200);

          // 2C. Deactivate Maya -> immediate 401 SESSION_REVOKED on active session -> Reactivate restores login
          await ownerPage.getByTestId('team-manage-member-maya.advisor@shopa.local').click();
          await ownerPage.getByTestId('z72-team-member-modal').waitFor({ state: 'visible' });
          await ownerPage.getByTestId('team-member-deactivate-btn').click();
          await ownerPage.getByTestId('team-member-reactivate-btn').waitFor({ state: 'visible' });

          const revokedRes = await authedApiJson<{ code?: string }>(mayaPage, '/api/v1/dispatch');
          expect(revokedRes.status).toBe(401);
          expect(revokedRes.data.code).toBe('SESSION_REVOKED');

          await ownerPage.getByTestId('team-member-reactivate-btn').click();
          await ownerPage.getByTestId('team-member-deactivate-btn').waitFor({ state: 'visible' });
          await ownerPage.keyboard.press('Escape');

          await loginWithEmail(mayaPage, webUrl, 'maya.advisor@shopa.local', rotatedPw, '/counter');
          const restoredRes = await authedApiJson(mayaPage, '/api/v1/dispatch');
          expect(restoredRes.status).toBe(200);
        } finally {
          await mayaCtx.close();
        }

        // 2D. Granular Permission Overrides on advisor@shopa.local: ro.discounts_apply OFF -> 403 MISSING_PERMISSION -> ON -> 200
        // First create a test RO with >= $50 subtotal so OIL15 promo applies cleanly
        const custRes = await authedApiJson<{ customer: { id: string } }>(ownerPage, '/api/v1/customers', {
          method: 'POST',
          body: { first_name: 'E2E', last_name: 'PromoTest', phone: '+14155550166' },
        });
        expect(custRes.status).toBe(201);
        const vehRes = await authedApiJson<{ vehicle: { id: string } }>(ownerPage, '/api/v1/vehicles', {
          method: 'POST',
          body: { customer_id: custRes.data.customer.id, year: 2021, make: 'Toyota', model: 'Camry' },
        });
        expect(vehRes.status).toBe(201);
        const roRes = await authedApiJson<{ repair_order: { id: string } }>(ownerPage, '/api/v1/repair-orders', {
          method: 'POST',
          body: {
            customer_id: custRes.data.customer.id,
            vehicle_id: vehRes.data.vehicle.id,
            customer_concern: 'Oil service promo verification',
            odometer_in: 38500,
          },
        });
        expect(roRes.status).toBe(201);
        const roId = roRes.data.repair_order.id;

        const jobRes = await authedApiJson<{ job: { id: string } }>(
          ownerPage,
          `/api/v1/repair-orders/${roId}/jobs`,
          { method: 'POST', body: { title: 'Full Synthetic Oil Service' } },
        );
        expect(jobRes.status).toBe(201);
        const lineRes = await authedApiJson<{ repair_order?: { version: number } }>(
          ownerPage,
          `/api/v1/repair-orders/${roId}/line-items`,
          {
            method: 'POST',
            body: {
              job_id: jobRes.data.job.id,
              line_type: 'REPAIR_LABOR',
              description: 'Synthetic oil & OEM filter labor',
              qty: 1,
              billed_hours: 1,
              unit_price_cents: 12000,
            },
          },
        );
        expect(lineRes.status).toBe(201);
        const roDetailRes = await authedApiJson<{ repair_order: { version: number } }>(
          ownerPage,
          `/api/v1/repair-orders/${roId}`,
        );
        expect(roDetailRes.status).toBe(200);
        const roVersion = roDetailRes.data.repair_order.version;

        const advisorCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const advisorPage = await advisorCtx.newPage();
        try {
          await loginDemoButton(advisorPage, webUrl, 'demo-advisor-login', '/counter');

          // Owner opens TeamMemberModal -> Permissions tab for advisor@shopa.local
          await ownerPage.getByTestId('team-manage-member-advisor@shopa.local').click();
          await ownerPage.getByTestId('z72-team-member-modal').waitFor({ state: 'visible' });
          await ownerPage.getByTestId('team-member-tab-permissions').click();
          await ownerPage.getByTestId('perm-toggle-ro.discounts_apply').waitFor({ state: 'visible' });

          // Toggle ro.discounts_apply OFF so 'Revoked' badge shows in close-up screenshot too, save, and screenshot!
          const discountToggle = ownerPage.getByTestId('perm-toggle-ro.discounts_apply');
          expect(await discountToggle.isChecked()).toBe(true);
          await discountToggle.uncheck();
          const savePermsPromise = ownerPage.waitForResponse(
            (r) => r.url().includes('/v1/team/members/') && r.request().method() === 'PATCH',
          );
          await ownerPage.getByTestId('team-member-save-perms-btn').click();
          const savePermsRes = await savePermsPromise;
          expect(savePermsRes.status()).toBe(200);
          await ownerPage.getByTestId('team-notice-banner').waitFor({ state: 'visible' });

          await setTheme(ownerPage, 'daylight');
          await ownerPage.waitForTimeout(140);
          await saveZ72LocatorScreenshot(
            ownerPage.getByTestId('z72-team-member-modal').locator('> div'),
            'Z72-member-permissions-closeup.png',
          );

          // Same advisor session immediately gets 403 MISSING_PERMISSION without re-login
          const deniedPromo = await authedApiJson<{ code?: string; required_permission?: string }>(
            advisorPage,
            `/api/v1/repair-orders/${roId}/apply-promo`,
            { method: 'POST', body: { promo_code: 'OIL15', expected_version: roVersion } },
          );
          expect(deniedPromo.status).toBe(403);
          expect(deniedPromo.data.code).toBe('MISSING_PERMISSION');
          expect(deniedPromo.data.required_permission).toBe('ro.discounts_apply');

          // Owner toggles back ON (or resets to role defaults) -> 200 restored
          await discountToggle.check();
          const restorePermsPromise = ownerPage.waitForResponse(
            (r) => r.url().includes('/v1/team/members/') && r.request().method() === 'PATCH',
          );
          await ownerPage.getByTestId('team-member-save-perms-btn').click();
          const restorePermsRes = await restorePermsPromise;
          expect(restorePermsRes.status()).toBe(200);

          const allowedPromo = await authedApiJson(
            advisorPage,
            `/api/v1/repair-orders/${roId}/apply-promo`,
            { method: 'POST', body: { promo_code: 'OIL15', expected_version: roVersion } },
          );
          expect(allowedPromo.status).toBe(200);

          // Capture Screenshot 4: TeamMemberModal Login & Bay PIN tab at 1440x900
          await ownerPage.getByTestId('team-member-tab-login').click();
          await ownerPage.getByTestId('team-member-reset-temp-pw-btn').waitFor({ state: 'visible' });
          await setTheme(ownerPage, 'daylight');
          await ownerPage.waitForTimeout(140);
          await saveZ72Screenshot(ownerPage, 'Z72-member-pin-security-1440.png', false);
          await ownerPage.keyboard.press('Escape');
        } finally {
          await advisorCtx.close();
        }
      } finally {
        await ownerCtx.close();
      }
    },
    180_000,
  );

  it(
    'Part 3 (Home Quick Bay PIN, Bay Touch PIN Keypad 390x844, Password & PIN Modal, and 5-Attempt Lockout / Unlock)',
    async () => {
      // 3A. Home / Quick Bay PIN tab (1440x900) + Axe + Overflow
      const homeCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 2,
      });
      const homePage = await homeCtx.newPage();
      try {
        await homePage.goto(`${webUrl}/?mode=staff`, { waitUntil: 'networkidle' });
        await homePage.getByTestId('login-method-pin').click();
        await homePage.getByTestId('z72-quick-pin-login').waitFor({ state: 'visible' });
        await homePage.getByTestId('pin-login-email-input').fill('tech@shopa.local');

        await setTheme(homePage, 'daylight');
        await homePage.waitForTimeout(150);
        await saveZ72Screenshot(homePage, 'Z72-home-quick-pin-1440.png', false);

        await assertFullAxeLightAndDark(homePage, '/ (Quick Bay PIN)');
        await assertZeroHorizontalOverflowAllViewports(homePage, '/ (Quick Bay PIN)');
      } finally {
        await homeCtx.close();
      }

      // 3B. /bay (390x844): Touch PIN keypad >= 48px, Axe, Overflow, tech@shopa.local '2468' sign-in, Password & PIN modal
      const bayCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
      });
      const bayPage = await bayCtx.newPage();
      try {
        await bayPage.goto(`${webUrl}/bay`, { waitUntil: 'networkidle' });
        await bayPage.getByTestId('z72-bay-pin-card').waitFor({ state: 'visible' });

        // Verify all keypad buttons are >= 48x48px
        for (const keyId of [
          'bay-pin-key-0',
          'bay-pin-key-1',
          'bay-pin-key-2',
          'bay-pin-key-3',
          'bay-pin-key-4',
          'bay-pin-key-5',
          'bay-pin-key-6',
          'bay-pin-key-7',
          'bay-pin-key-8',
          'bay-pin-key-9',
          'bay-pin-key-clear',
          'bay-pin-key-backspace',
        ]) {
          const box = await bayPage.getByTestId(keyId).boundingBox();
          expect(box?.width, `${keyId} width >= 48px`).toBeGreaterThanOrEqual(48);
          expect(box?.height, `${keyId} height >= 48px`).toBeGreaterThanOrEqual(48);
        }

        await setTheme(bayPage, 'daylight');
        await bayPage.waitForTimeout(150);
        await saveZ72Screenshot(bayPage, 'Z72-bay-pin-pad-390.png', false);

        await assertFullAxeLightAndDark(bayPage, '/bay (PIN Card)');
        await assertZeroHorizontalOverflowAllViewports(bayPage, '/bay (PIN Card)', {
          width: 390,
          height: 844,
        });
        await assertMobileInputsAtLeast16Px(bayPage, '/bay (PIN Card 390px)');
        await assertTapTargetsMinSize(bayPage, '/bay (PIN Card 390px)', 44);

        // Sign in with tech@shopa.local + '2468' via touch keypad
        await bayPage.getByTestId('bay-pin-email-input').fill('tech@shopa.local');
        await tapBayPinDigits(bayPage, '2468');
        await bayPage.getByTestId('bay-pin-submit-btn').click();
        await bayPage.getByRole('heading', { name: /Bay Workbench/i }).waitFor({ state: 'visible' });
        await bayPage.getByTestId('bay-password-pin-btn').waitFor({ state: 'visible' });

        // Open Password & PIN modal -> verify bay-pin-current-password-input is visible & required in PIN session
        await bayPage.getByTestId('bay-password-pin-btn').click();
        await bayPage.getByTestId('z72-bay-password-pin-modal').waitFor({ state: 'visible' });
        const curPwInput = bayPage.getByTestId('bay-pin-current-password-input');
        await curPwInput.waitFor({ state: 'visible' });
        expect(await curPwInput.getAttribute('required')).not.toBeNull();

        await setTheme(bayPage, 'daylight');
        await bayPage.waitForTimeout(150);
        await saveZ72LocatorScreenshot(
          bayPage.getByTestId('z72-bay-password-pin-modal').locator('> div'),
          'Z72-bay-password-pin-closeup-390.png',
        );

        // Update PIN using current_password
        await bayPage.getByTestId('bay-set-pin-input').fill('2468');
        await curPwInput.fill(DEMO_PASS);
        await bayPage.getByTestId('bay-save-pin-btn').click();
        await bayPage.getByTestId('bay-security-success').waitFor({ state: 'visible' });
        await bayPage.getByTestId('bay-password-pin-close-btn').click();
      } finally {
        await bayCtx.close();
      }

      // 3C. 5-Attempt PIN Lockout on disposable employee (jordan.tech@shopa.local, NOT tech@shopa.local!) + Owner Unlock
      const lockoutCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const lockoutPage = await lockoutCtx.newPage();
      const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const ownerPage = await ownerCtx.newPage();
      try {
        await lockoutPage.goto(`${webUrl}/bay`, { waitUntil: 'networkidle' });
        await lockoutPage.getByTestId('z72-bay-pin-card').waitFor({ state: 'visible' });
        await lockoutPage.getByTestId('bay-pin-email-input').fill('jordan.tech@shopa.local');

        for (let attempt = 1; attempt <= 5; attempt += 1) {
          await tapBayPinDigits(lockoutPage, '9999');
          const resPromise = lockoutPage.waitForResponse(
            (r) => r.url().includes('/v1/auth/pin-login') && r.request().method() === 'POST',
          );
          await lockoutPage.getByTestId('bay-pin-submit-btn').click();
          const res = await resPromise;
          if (attempt < 5) {
            expect(res.status()).toBe(401);
          } else {
            expect(res.status()).toBe(429);
            const json = (await res.json()) as { code?: string };
            expect(json.code).toBe('PIN_LOCKED');
          }
          await lockoutPage.getByTestId('bay-pin-error').waitFor({ state: 'visible' });
        }
        expect(await lockoutPage.getByTestId('bay-pin-error').getAttribute('data-locked')).toBe('true');

        // Owner unlocks Jordan's PIN in TeamMemberModal
        await loginDemoButton(ownerPage, webUrl, 'demo-owner-login', '/counter');
        await ownerPage.goto(`${webUrl}/counter/settings?tab=team`, { waitUntil: 'networkidle' });
        await ownerPage.getByTestId('team-manage-member-jordan.tech@shopa.local').click();
        await ownerPage.getByTestId('z72-team-member-modal').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('team-member-tab-login').click();
        await ownerPage.getByTestId('team-member-unlock-pin-btn').waitFor({ state: 'visible' });
        await ownerPage.getByTestId('team-member-unlock-pin-btn').click();
        await ownerPage
          .getByTestId('z72-team-member-modal')
          .getByText(/Unlocked Bay PIN/i)
          .waitFor({ state: 'visible' });

        // Jordan immediately signs in with valid PIN '5678'
        await tapBayPinDigits(lockoutPage, '5678');
        await lockoutPage.getByTestId('bay-pin-submit-btn').click();
        await lockoutPage.getByRole('heading', { name: /Bay Workbench/i }).waitFor({ state: 'visible' });
      } finally {
        await lockoutCtx.close();
        await ownerCtx.close();
      }
    },
    180_000,
  );
});
