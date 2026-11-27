/// <reference lib="dom" />
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from 'playwright-core';
import { expect } from 'vitest';

export const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const DEFAULT_SCREENSHOT_DIR =
  process.env['E2E_SCREENSHOT_DIR'] ??
  '/Users/zacharyzell/.gemini/antigravity/brain/e9bf0211-b67d-4aeb-9a69-07d381c445b0/screenshots';

export function resolvePgBin(binary: string): string {
  const homebrewPath = `/opt/homebrew/bin/${binary}`;
  if (existsSync(homebrewPath)) return homebrewPath;
  return binary;
}

export async function getEphemeralPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

export async function waitForHttpOk(url: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not started';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

/**
 * Ephemeral front-door HTTP reverse proxy on `proxyPort` that routes `/api/v1/*`
 * directly to the test's isolated Fastify API (`apiPort`) and everything else to
 * the test's Next.js server (`nextPort`), bypassing build-time Next.js rewrite URLs
 * and avoiding collisions with any host server on :3100/:4100.
 */
export async function startFrontDoorProxy(opts: {
  proxyPort: number;
  apiPort: number;
  nextPort: number;
}): Promise<{ server: HttpServer; close: () => Promise<void> }> {
  const { proxyPort, apiPort, nextPort } = opts;
  const server = createHttpServer((req, res) => {
    const url = req.url ?? '/';
    const isApi = url === '/api/v1' || url.startsWith('/api/v1/');
    const targetPort = isApi ? apiPort : nextPort;
    const targetPath = isApi ? url.replace(/^\/api\/v1/, '/v1') : url;

    const proxyReq = httpRequest(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        path: targetPath,
        method: req.method,
        agent: false,
        headers: {
          ...req.headers,
          host: `127.0.0.1:${targetPort}`,
          connection: 'close',
        },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' });
      }
      res.end(`E2E Proxy Error: ${err.message}`);
    });

    req.pipe(proxyReq);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(proxyPort, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  return {
    server,
    close: () =>
      Promise.race([
        new Promise<void>((resolveClose) => {
          server.close(() => resolveClose());
          server.closeAllConnections();
        }),
        new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 1000)),
      ]),
  };
}

export async function setTheme(page: Page, theme: 'daylight' | 'underlift'): Promise<void> {
  await page.evaluate((next) => {
    window.localStorage.setItem('openmechanic.theme', next);
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.style.colorScheme = next === 'underlift' ? 'dark' : 'light';
  }, theme);
  await page.waitForTimeout(120);
}

export async function assertNoOverflowAndZeroContrastViolations(
  page: Page,
  label: string,
): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    overflow.scrollWidth,
    `${label}: horizontal overflow detected (${overflow.scrollWidth} > ${overflow.innerWidth})`,
  ).toBeLessThanOrEqual(overflow.innerWidth);

  const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect(
    axe.violations,
    `${label}: color-contrast violations: ${JSON.stringify(axe.violations, null, 2)}`,
  ).toHaveLength(0);
}

export async function saveLocatorCloseup(
  locator: Locator,
  screenshotDir: string,
  filename: string,
): Promise<string> {
  await locator.scrollIntoViewIfNeeded();
  await locator.page().waitForTimeout(150);
  const target = join(screenshotDir, filename);
  await locator.screenshot({ path: target });
  return target;
}
