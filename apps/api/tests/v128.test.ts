import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  seedV127TeamDemo,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isRequestHttps } from '../src/auth.js';
import { loadConfig, type ApiConfig } from '../src/config.js';
import { LocalDiskMediaStore } from '../src/media-store.js';
import { buildApp } from '../src/server.js';

function resolvePgBin(binary: string): string {
  const homebrewPath = `/opt/homebrew/bin/${binary}`;
  if (existsSync(homebrewPath)) return homebrewPath;
  return binary;
}

async function getEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to get ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function getSessionSetCookies(resHeaders: Record<string, unknown>): string[] {
  const raw = resHeaders['set-cookie'];
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? [raw] : [];
  return list.filter((c) => c.startsWith('om_session='));
}

function firstSessionSetCookie(resHeaders: Record<string, unknown>): string {
  const cookies = getSessionSetCookies(resHeaders);
  if (cookies.length === 0) {
    throw new Error('Expected om_session Set-Cookie header');
  }
  return cookies[cookies.length - 1]!;
}

function cookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(';')[0]!;
}

function mockRequest(opts: {
  headers?: Record<string, string | string[] | undefined>;
  protocol?: string;
}): FastifyRequest {
  return {
    headers: opts.headers ?? {},
    protocol: opts.protocol ?? 'http',
  } as unknown as FastifyRequest;
}

describe('OpenMechanic V1.28 Reverse-Proxy HTTPS/HTTP Session Cookies & Network Info', () => {
  let dataDir: string;
  let mediaDir: string;
  let pgPort: number;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-v128-pg-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-v128-media-'));

    pgPort = await getEphemeralPort();
    execFileSync(
      resolvePgBin('initdb'),
      ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8'],
      { stdio: 'ignore' },
    );
    execFileSync(
      resolvePgBin('pg_ctl'),
      ['-D', dataDir, '-o', `-p ${pgPort} -k ${dataDir}`, '-l', join(dataDir, 'pg.log'), 'start'],
      { stdio: 'ignore' },
    );

    const adminUrl = `postgres://postgres@127.0.0.1:${pgPort}/postgres`;
    const appUrl = `postgres://om_app:om_app_dev@127.0.0.1:${pgPort}/postgres`;
    const portalUrl = `postgres://om_portal:om_portal_dev@127.0.0.1:${pgPort}/postgres`;

    adminPool = createDbPool(adminUrl);
    await runMigrations(adminPool);

    await adminPool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_app') THEN
          CREATE ROLE om_app LOGIN PASSWORD 'om_app_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_portal') THEN
          CREATE ROLE om_portal LOGIN PASSWORD 'om_portal_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO om_app, om_portal;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO om_app;
      REVOKE ALL ON public.staff_invite_tokens FROM om_portal;
    `);

    seed = await seedTwoShops(adminPool);
    await seedV127TeamDemo(adminPool, seed);

    appPool = createDbPool(appUrl);
    portalPool = createDbPool(portalUrl);
    config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      PORTAL_DATABASE_URL: portalUrl,
      MEDIA_STORAGE_DIR: mediaDir,
      APP_ORIGIN: 'https://shop.example.com',
    });

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
    });
    app = built.app;
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    if (app) await app.close();
    if (appPool) await appPool.end();
    if (portalPool) await portalPool.end();
    if (adminPool) await adminPool.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, 'stop', '-m', 'immediate'], {
          stdio: 'ignore',
        });
      } catch {
        // ignore
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('evaluates isRequestHttps per-request across proxy headers, protocol, origin/referer, and undefined fallback', () => {
    const httpsConfig = loadConfig({ APP_ORIGIN: 'https://shop.example.com' });
    const httpConfig = loadConfig({ APP_ORIGIN: 'http://127.0.0.1:3100' });

    // Undefined request falls back to config.appOrigin
    expect(isRequestHttps(undefined, httpsConfig)).toBe(true);
    expect(isRequestHttps(undefined, httpConfig)).toBe(false);

    // x-forwarded-proto precedence (comma-separated proxy chains)
    expect(
      isRequestHttps(mockRequest({ headers: { 'x-forwarded-proto': 'https, http' } }), httpConfig),
    ).toBe(true);
    expect(
      isRequestHttps(
        mockRequest({
          headers: { 'x-forwarded-proto': 'http', origin: 'https://shop.example.com' },
        }),
        httpsConfig,
      ),
    ).toBe(false);

    // cf-visitor JSON precedence and malformed resilience
    expect(
      isRequestHttps(
        mockRequest({ headers: { 'cf-visitor': '{"scheme":"https"}' } }),
        httpConfig,
      ),
    ).toBe(true);
    expect(
      isRequestHttps(
        mockRequest({
          headers: { 'cf-visitor': '{"scheme":"http"}', origin: 'https://shop.example.com' },
        }),
        httpsConfig,
      ),
    ).toBe(false);
    expect(
      isRequestHttps(
        mockRequest({ headers: { 'cf-visitor': '{malformed-json', origin: 'http://127.0.0.1:3100' } }),
        httpsConfig,
      ),
    ).toBe(false);

    // request.protocol fallback
    expect(isRequestHttps(mockRequest({ protocol: 'https' }), httpConfig)).toBe(true);

    // Origin / Referer fallback vs plain local HTTP even with APP_ORIGIN=https://
    expect(
      isRequestHttps(mockRequest({ headers: { origin: 'https://shop.example.com' } }), httpConfig),
    ).toBe(true);
    expect(
      isRequestHttps(
        mockRequest({ headers: { referer: 'https://shop.example.com/bay' } }),
        httpConfig,
      ),
    ).toBe(true);
    expect(
      isRequestHttps(mockRequest({ headers: { origin: 'http://127.0.0.1:3100' } }), httpsConfig),
    ).toBe(false);
    expect(
      isRequestHttps(
        mockRequest({ headers: { referer: 'http://127.0.0.1:3100/' } }),
        httpsConfig,
      ),
    ).toBe(false);
    expect(isRequestHttps(mockRequest({}), httpsConfig)).toBe(false);
  });

  it('sets Secure cookies over HTTPS proxy headers and omits Secure over plain local HTTP across auth endpoints', async () => {
    // 1. POST /v1/auth/login with x-forwarded-proto: https -> Secure, HttpOnly, SameSite=Lax, Max-Age
    const xfLoginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '203.0.113.42',
      },
      payload: { email: 'owner@multishop.local', password: 'demo1234', shop_id: seed.shopAId },
    });
    expect(xfLoginRes.statusCode).toBe(200);
    const xfCookie = firstSessionSetCookie(xfLoginRes.headers);
    expect(xfCookie).toMatch(/;\s*HttpOnly/i);
    expect(xfCookie).toMatch(/;\s*SameSite=Lax/i);
    expect(xfCookie).toMatch(/;\s*Max-Age=604800/i);
    expect(xfCookie).toMatch(/;\s*Secure/i);

    // 2. POST /v1/auth/login with cf-visitor: {"scheme":"https"} -> Secure
    const cfLoginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: {
        'cf-visitor': '{"scheme":"https"}',
      },
      payload: { email: 'owner@multishop.local', password: 'demo1234', shop_id: seed.shopAId },
    });
    expect(cfLoginRes.statusCode).toBe(200);
    const cfCookie = firstSessionSetCookie(cfLoginRes.headers);
    expect(cfCookie).toMatch(/;\s*Secure/i);

    // 3. POST /v1/auth/login over plain local HTTP (http://127.0.0.1:3100) -> usable cookie WITHOUT Secure even when APP_ORIGIN=https://shop.example.com
    const httpLoginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: {
        origin: 'http://127.0.0.1:3100',
        referer: 'http://127.0.0.1:3100/',
      },
      payload: { email: 'owner@multishop.local', password: 'demo1234', shop_id: seed.shopAId },
    });
    expect(httpLoginRes.statusCode).toBe(200);
    const httpCookie = firstSessionSetCookie(httpLoginRes.headers);
    expect(httpCookie).toMatch(/;\s*HttpOnly/i);
    expect(httpCookie).toMatch(/;\s*SameSite=Lax/i);
    expect(httpCookie).not.toMatch(/;\s*Secure/i);

    const httpOwnerPair = cookiePair(httpCookie);

    // 4. POST /v1/auth/pin-login honors trustProxy x-forwarded-for & per-request HTTPS vs HTTP
    const httpsPinRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '203.0.113.77, 127.0.0.1',
      },
      payload: { email: 'tech@shopa.local', pin: '2468', shop_id: seed.shopAId },
    });
    expect(httpsPinRes.statusCode).toBe(200);
    expect(firstSessionSetCookie(httpsPinRes.headers)).toMatch(/;\s*Secure/i);

    const httpPinRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/pin-login',
      headers: { origin: 'http://127.0.0.1:3100' },
      payload: { email: 'tech@shopa.local', pin: '2468', shop_id: seed.shopAId },
    });
    expect(httpPinRes.statusCode).toBe(200);
    expect(firstSessionSetCookie(httpPinRes.headers)).not.toMatch(/;\s*Secure/i);

    // 5. Create Shop A2 and test POST /v1/auth/switch-shop HTTPS vs HTTP
    const createShopRes = await app.inject({
      method: 'POST',
      url: '/v1/shops',
      headers: { cookie: httpOwnerPair },
      payload: { name: 'V128 Branch', state_code: 'CA', compliance_profile: 'CA_BAR' },
    });
    expect(createShopRes.statusCode).toBe(201);
    const shopA2Id = createShopRes.json().shop.id as string;

    const httpsSwitchRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/switch-shop',
      headers: { cookie: httpOwnerPair, 'x-forwarded-proto': 'https' },
      payload: { shop_id: shopA2Id },
    });
    expect(httpsSwitchRes.statusCode).toBe(200);
    expect(firstSessionSetCookie(httpsSwitchRes.headers)).toMatch(/;\s*Secure/i);

    const httpSwitchRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/switch-shop',
      headers: { cookie: httpOwnerPair, origin: 'http://127.0.0.1:3100' },
      payload: { shop_id: seed.shopAId },
    });
    expect(httpSwitchRes.statusCode).toBe(200);
    expect(firstSessionSetCookie(httpSwitchRes.headers)).not.toMatch(/;\s*Secure/i);

    // 6. Invite accept & change-password honor per-request HTTPS vs HTTP + audit_logs.ip_address honors x-forwarded-for
    const inviteRes = await app.inject({
      method: 'POST',
      url: '/v1/team/members',
      headers: {
        cookie: httpOwnerPair,
        'x-forwarded-for': '203.0.113.42',
      },
      payload: {
        full_name: 'Proxy Tester',
        email: 'proxy.tester@shopa.local',
        role_code: 'SERVICE_ADVISOR',
        mode: 'INVITE',
      },
    });
    expect(inviteRes.statusCode).toBe(201);
    const { invite_token: inviteToken, member } = inviteRes.json() as {
      invite_token: string;
      member: { id: string };
    };

    const auditIpRes = await adminPool.query<{ ip_address: string | null }>(
      `SELECT ip_address FROM public.audit_logs WHERE entity_id = $1 AND action = 'INVITE_STAFF' ORDER BY created_at DESC LIMIT 1`,
      [member.id],
    );
    expect(auditIpRes.rows[0]?.ip_address).toBe('203.0.113.42');

    const acceptHttpsRes = await app.inject({
      method: 'POST',
      url: `/v1/public/invites/${inviteToken}/accept`,
      headers: { 'x-forwarded-proto': 'https' },
      payload: { password: 'ProxyTesterPassword!28', pin: '4321' },
    });
    expect(acceptHttpsRes.statusCode).toBe(200);
    const acceptedHttpsCookie = firstSessionSetCookie(acceptHttpsRes.headers);
    expect(acceptedHttpsCookie).toMatch(/;\s*Secure/i);

    const changePwHttpRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/change-password',
      headers: {
        cookie: cookiePair(acceptedHttpsCookie),
        origin: 'http://127.0.0.1:3100',
      },
      payload: {
        current_password: 'ProxyTesterPassword!28',
        new_password: 'ProxyTesterRotated!28',
      },
    });
    expect(changePwHttpRes.statusCode).toBe(200);
    const rotatedHttpCookie = firstSessionSetCookie(changePwHttpRes.headers);
    expect(rotatedHttpCookie).not.toMatch(/;\s*Secure/i);

    // 7. POST /v1/auth/logout clears cookie with matching Secure attribute in HTTPS vs HTTP
    const httpsLogoutRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(httpsLogoutRes.statusCode).toBe(200);
    const httpsCleared = firstSessionSetCookie(httpsLogoutRes.headers);
    expect(httpsCleared).toMatch(/;\s*HttpOnly/i);
    expect(httpsCleared).toMatch(/;\s*SameSite=Lax/i);
    expect(httpsCleared).toMatch(/;\s*Secure/i);

    const httpLogoutRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      headers: { origin: 'http://127.0.0.1:3100' },
    });
    expect(httpLogoutRes.statusCode).toBe(200);
    const httpCleared = firstSessionSetCookie(httpLogoutRes.headers);
    expect(httpCleared).toMatch(/;\s*HttpOnly/i);
    expect(httpCleared).toMatch(/;\s*SameSite=Lax/i);
    expect(httpCleared).not.toMatch(/;\s*Secure/i);

    // 8. preHandler SESSION_REVOKED also clears with request-matching Secure attribute
    await app.inject({
      method: 'POST',
      url: `/v1/team/members/${member.id}/deactivate`,
      headers: { cookie: httpOwnerPair },
    });
    const revokedHttpsRes = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: cookiePair(rotatedHttpCookie), 'x-forwarded-proto': 'https' },
    });
    expect(revokedHttpsRes.statusCode).toBe(401);
    expect(firstSessionSetCookie(revokedHttpsRes.headers)).toMatch(/;\s*Secure/i);
  });

  it('supports proxy-aware Secure cookie on POST /v1/public/bootstrap on a fresh uninitialized DB', async () => {
    await adminPool.query('CREATE DATABASE v128_bootstrap');
    const bootAdminUrl = `postgres://postgres@127.0.0.1:${pgPort}/v128_bootstrap`;
    const bootAppUrl = `postgres://om_app:om_app_dev@127.0.0.1:${pgPort}/v128_bootstrap`;
    const bootPortalUrl = `postgres://om_portal:om_portal_dev@127.0.0.1:${pgPort}/v128_bootstrap`;

    const bootAdminPool = createDbPool(bootAdminUrl);
    await runMigrations(bootAdminPool);
    await bootAdminPool.query(`
      GRANT USAGE ON SCHEMA public TO om_app, om_portal;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO om_app;
    `);
    const bootAppPool = createDbPool(bootAppUrl);
    const bootPortalPool = createDbPool(bootPortalUrl);
    const bootConfig = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: bootAppUrl,
      PORTAL_DATABASE_URL: bootPortalUrl,
      MEDIA_STORAGE_DIR: mediaDir,
      APP_ORIGIN: 'https://shop.example.com',
    });
    const builtBoot = await buildApp({
      config: bootConfig,
      appPool: bootAppPool,
      portalPool: bootPortalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
    });
    await builtBoot.app.ready();

    try {
      const bootRes = await builtBoot.app.inject({
        method: 'POST',
        url: '/v1/public/bootstrap',
        headers: { 'x-forwarded-proto': 'https' },
        payload: {
          shop_name: 'Bootstrap HTTPS Shop',
          owner_email: 'owner@bootstrap.local',
          owner_full_name: 'Boot Owner',
          owner_password: 'BootPassword!28',
        },
      });
      expect(bootRes.statusCode).toBe(201);
      const bootCookie = firstSessionSetCookie(bootRes.headers);
      expect(bootCookie).toMatch(/;\s*HttpOnly/i);
      expect(bootCookie).toMatch(/;\s*SameSite=Lax/i);
      expect(bootCookie).toMatch(/;\s*Secure/i);
    } finally {
      await builtBoot.app.close();
      await bootAppPool.end();
      await bootPortalPool.end();
      await bootAdminPool.end();
    }
  });

  it('keeps /v1/shop/network-info LAN URLs on http:// while defaulting primary_origin to HTTPS APP_ORIGIN', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://127.0.0.1:3100' },
      payload: { email: 'owner@multishop.local', password: 'demo1234', shop_id: seed.shopAId },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = cookiePair(firstSessionSetCookie(loginRes.headers));

    const netRes = await app.inject({
      method: 'GET',
      url: '/v1/shop/network-info',
      headers: { cookie },
    });
    expect(netRes.statusCode).toBe(200);
    const net = netRes.json() as {
      app_origin: string;
      primary_origin: string;
      primary_urls: { bay_url: string; counter_url: string; booking_url: string | null };
      lan_urls: Array<{ address: string; bay_url: string; counter_url: string; booking_url: string | null }>;
    };
    expect(net.app_origin).toBe('https://shop.example.com');
    expect(net.primary_origin).toBe('https://shop.example.com');
    expect(net.primary_urls.bay_url).toBe('https://shop.example.com/bay');
    expect(net.primary_urls.counter_url).toBe('https://shop.example.com/counter');
    for (const lan of net.lan_urls) {
      expect(lan.bay_url.startsWith('http://')).toBe(true);
      expect(lan.counter_url.startsWith('http://')).toBe(true);
      expect(lan.bay_url).not.toMatch(/^https:\/\//i);
      if (lan.booking_url) {
        expect(lan.booking_url.startsWith('http://')).toBe(true);
      }
    }
  });
});
