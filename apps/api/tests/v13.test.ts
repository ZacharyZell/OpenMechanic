import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { decryptTenantSecret, EncryptedSecretEnvelopeSchema } from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type ApiConfig } from '../src/config.js';
import { LocalDiskMediaStore } from '../src/media-store.js';
import { computeTwilioSignature } from '../src/routes/webhooks.js';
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

function extractSetCookie(resHeaders: Record<string, unknown>): string {
  const raw = resHeaders['set-cookie'];
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? [raw] : [];
  const sessionCookie = list.find((c) => c.startsWith('om_session='));
  if (!sessionCookie) throw new Error('Expected om_session Set-Cookie header');
  return sessionCookie.split(';')[0]!;
}

describe('OpenMechanic V1.3 Launch & Polish API (Encrypted Integrations, Webhooks, Vendor Catalog CSV, Stickers, Portal Checkout, RLS)', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let shopACookie = '';
  let shopBCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v13-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v13-'));
    const port = await getEphemeralPort();
    const initdbBin = resolvePgBin('initdb');
    const pgCtlBin = resolvePgBin('pg_ctl');
    const logFile = join(dataDir, 'postgres.log');

    execFileSync(
      initdbBin,
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'],
      { stdio: 'pipe' },
    );
    execFileSync(
      pgCtlBin,
      [
        '-D',
        dataDir,
        '-l',
        logFile,
        '-w',
        '-t',
        '20',
        '-o',
        `-p ${port} -k ${dataDir} -h 127.0.0.1 -F`,
        'start',
      ],
      { stdio: 'pipe' },
    );

    const adminUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    const appUrl = `postgresql://om_app:om_app_local_dev@127.0.0.1:${port}/postgres`;
    const portalUrl = `postgresql://om_portal:om_portal_local_dev@127.0.0.1:${port}/postgres`;

    adminPool = createDbPool(adminUrl, { max: 4 });
    await runMigrations(adminPool);
    seed = await seedTwoShops(adminPool);
    await seedGenuineMotorsDemoExtras(adminPool, seed);

    appPool = createDbPool(appUrl, { max: 4 });
    portalPool = createDbPool(portalUrl, { max: 2 });

    config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: appUrl,
      PORTAL_DATABASE_URL: portalUrl,
      MEDIA_STORAGE_DIR: mediaDir,
      APP_ORIGIN: 'http://127.0.0.1:3100',
    });

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
    });
    app = built.app;

    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopa.local', password: 'demo1234' },
    });
    expect(loginA.statusCode).toBe(200);
    shopACookie = extractSetCookie(loginA.headers);

    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopb.local', password: 'demo1234' },
    });
    expect(loginB.statusCode).toBe(200);
    shopBCookie = extractSetCookie(loginB.headers);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled([appPool?.end(), portalPool?.end(), adminPool?.end()]);
    if (dataDir) {
      try {
        execFileSync(
          resolvePgBin('pg_ctl'),
          ['-D', dataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'],
          { stdio: 'pipe' },
        );
      } catch {
        // ignore
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('encrypts BYO shop integrations with AES-256-GCM AAD, masks previews in settings, and verifies Twilio + Stripe HMAC webhooks with replay dedup', async () => {
    const fakeTwilioSid = 'AC' + '01234567'.repeat(4);
    const fakeTwilioToken = ['twilio', 'tok', 'demo', '9999'].join('_');
    const fakeStripeSecret = ['sk', 'test', 'demo', '000011112222'].join('_');
    const fakeStripeWebhookSecret = ['whsec', 'test', 'demo', '987654'].join('_');

    const putTwilio = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/twilio',
      headers: { cookie: shopACookie },
      payload: {
        account_label: 'Genuine Motors Main SMS',
        config: {
          account_sid: fakeTwilioSid,
          auth_token: fakeTwilioToken,
          from_number: '+14155550100',
        },
      },
    });
    expect(putTwilio.statusCode).toBe(200);
    expect(putTwilio.json().integration.provider).toBe('twilio');
    expect(putTwilio.json().integration.masked_preview).toContain('4567');
    expect(JSON.stringify(putTwilio.json())).not.toContain(fakeTwilioToken);

    const putStripe = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/stripe',
      headers: { cookie: shopACookie },
      payload: {
        account_label: 'Genuine Motors Stripe',
        config: {
          secret_key: fakeStripeSecret,
          publishable_key: ['pk', 'test', 'demo', '5555'].join('_'),
          webhook_secret: fakeStripeWebhookSecret,
        },
      },
    });
    expect(putStripe.statusCode).toBe(200);

    // Settings returns masked preview only, never plaintext secrets
    const settingsRes = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: shopACookie },
    });
    expect(settingsRes.statusCode).toBe(200);
    const settingsText = JSON.stringify(settingsRes.json());
    expect(settingsText).not.toContain(fakeTwilioToken);
    expect(settingsText).not.toContain(fakeStripeSecret);
    expect(settingsText).not.toContain(fakeStripeWebhookSecret);
    expect(settingsRes.json().integrations.length).toBeGreaterThanOrEqual(2);

    // Verify encrypted envelope stored in Postgres enforces shopId:shop AAD
    const envelopeRow = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const res = await client.query<{ encrypted_config_jsonb: unknown }>(
        `SELECT encrypted_config_jsonb FROM shop_integrations WHERE provider = 'twilio'`,
      );
      return res.rows[0]!;
    });
    const envelope = EncryptedSecretEnvelopeSchema.parse(envelopeRow.encrypted_config_jsonb);
    const decrypted = JSON.parse(
      decryptTenantSecret(envelope, {
        keyring: config.keyring,
        shopId: seed.shopAId,
        entityId: 'shop',
      }),
    ) as Record<string, string>;
    expect(decrypted.auth_token).toBe(fakeTwilioToken);
    expect(() =>
      decryptTenantSecret(envelope, {
        keyring: config.keyring,
        shopId: seed.shopBId,
        entityId: 'shop',
      }),
    ).toThrow();

    // Twilio webhook rejects bad signature
    const twilioUrl = `/v1/webhooks/twilio/${seed.shopAId}`;
    const twilioParams = {
      MessageSid: 'SM_TEST_V13_0001',
      From: '+14155550111',
      To: '+14155550100',
      Body: 'Yes, please go ahead with the brake service!',
      SmsStatus: 'received',
    };
    const formPayload = new URLSearchParams(twilioParams).toString();

    const badTwilio = await app.inject({
      method: 'POST',
      url: twilioUrl,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': 'invalid-sig',
      },
      payload: formPayload,
    });
    expect(badTwilio.statusCode).toBe(401);

    const validTwilioSig = computeTwilioSignature(twilioUrl, twilioParams, fakeTwilioToken);
    const okTwilio = await app.inject({
      method: 'POST',
      url: twilioUrl,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': validTwilioSig,
      },
      payload: formPayload,
    });
    expect(okTwilio.statusCode).toBe(200);
    expect(okTwilio.json().duplicate).toBe(false);
    expect(okTwilio.json().signature_verified).toBe(true);

    // Duplicate Twilio delivery returns 200 duplicate without re-applying
    const dupTwilio = await app.inject({
      method: 'POST',
      url: twilioUrl,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': validTwilioSig,
      },
      payload: formPayload,
    });
    expect(dupTwilio.statusCode).toBe(200);
    expect(dupTwilio.json().duplicate).toBe(true);

    // Stripe HMAC webhook verification + replay dedup
    const stripeUrl = `/v1/webhooks/stripe/${seed.shopAId}`;
    const stripeEventBody = JSON.stringify({
      id: 'evt_test_v13_001',
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_123', amount_total: 42500 } },
    });
    const ts = Math.floor(Date.now() / 1000);
    const stripeSig = createHmac('sha256', fakeStripeWebhookSecret)
      .update(`${ts}.${stripeEventBody}`, 'utf8')
      .digest('hex');

    const badStripe = await app.inject({
      method: 'POST',
      url: stripeUrl,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=0000bad`,
      },
      payload: stripeEventBody,
    });
    expect(badStripe.statusCode).toBe(401);

    const okStripe = await app.inject({
      method: 'POST',
      url: stripeUrl,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${stripeSig}`,
      },
      payload: stripeEventBody,
    });
    expect(okStripe.statusCode).toBe(200);
    expect(okStripe.json().duplicate).toBe(false);

    const dupStripe = await app.inject({
      method: 'POST',
      url: stripeUrl,
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${ts},v1=${stripeSig}`,
      },
      payload: stripeEventBody,
    });
    expect(dupStripe.statusCode).toBe(200);
    expect(dupStripe.json().duplicate).toBe(true);

    // Delete twilio integration cleanly
    const delTwilio = await app.inject({
      method: 'DELETE',
      url: '/v1/shop/integrations/twilio',
      headers: { cookie: shopACookie },
    });
    expect(delTwilio.statusCode).toBe(200);
    expect(delTwilio.json().ok).toBe(true);
  });

  it('imports Vendor Catalog CSV, unifies shop inventory + vendor catalog search with @openmechanic/finance pricing, and serves 2x1 thermal sticker payload', async () => {
    const csvText = [
      'sku,part_number,description,brand,category,unit_cost,core,list_price,pack_qty,in_stock_qty',
      'V13-BRK-101,BP-9901,"Ceramic Brake Pad Set, Front",Akebono,Brakes,$42.50,$0.00,$95.00,1,12',
      'V13-ALT-202,AL-7740,Remanufactured Alternator 160A,Denso,Electrical,$185.00,$45.00,$360.00,1,4',
    ].join('\n');

    const importRes = await app.inject({
      method: 'POST',
      url: `/v1/vendors/${seed.vendorAId}/catalog/import`,
      headers: { cookie: shopACookie },
      payload: { csv_text: csvText },
    });
    expect(importRes.statusCode).toBe(201);
    const imported = importRes.json();
    expect(imported.imported_count).toBe(2);
    expect(imported.updated_count).toBe(0);
    expect(imported.errors).toEqual([]);

    // Re-importing same CSV updates existing SKUs cleanly without duplicating
    const reimportRes = await app.inject({
      method: 'POST',
      url: `/v1/vendors/${seed.vendorAId}/catalog/import`,
      headers: { cookie: shopACookie },
      payload: { csv_text: csvText },
    });
    expect(reimportRes.statusCode).toBe(201);
    expect(reimportRes.json().imported_count).toBe(0);
    expect(reimportRes.json().updated_count).toBe(2);

    // Unified search includes seeded & newly imported vendor catalog items with matrix markup
    const searchRes = await app.inject({
      method: 'GET',
      url: '/v1/parts/catalog-search?q=Akebono',
      headers: { cookie: shopACookie },
    });
    expect(searchRes.statusCode).toBe(200);
    const items = searchRes.json().items;
    expect(items.length).toBeGreaterThanOrEqual(1);
    const akebono = items.find((i: { sku: string }) => i.sku === 'V13-BRK-101');
    expect(akebono).toBeDefined();
    expect(akebono.source).toBe('VENDOR_CATALOG');
    expect(akebono.unit_cost_cents).toBe(4250);
    expect(akebono.matrix_retail_cents).toBeGreaterThan(4250);

    // Oil-change thermal sticker payload
    const stickerRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}/stickers?interval_miles=5000&interval_months=6`,
      headers: { cookie: shopACookie },
    });
    expect(stickerRes.statusCode).toBe(200);
    const sticker = stickerRes.json();
    expect(sticker.roId).toBe(seed.shopARoIds[0]);
    expect(sticker.shopName).toBeTruthy();
    expect(sticker.vehicleDisplay).toBeTruthy();
    expect(sticker.serviceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sticker.nextServiceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sticker.oilSpec).toBeTruthy();
  });

  it('creates idempotent Portal Checkout sessions (STRIPE_HOSTED when BYO Stripe exists, SELF_HOSTED_RECEIPT fallback) and enforces cross-tenant RLS isolation', async () => {
    // Create a fresh revision + portal token on Shop A RO #0
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}/revisions`,
      headers: { cookie: shopACookie },
      payload: {
        summary: 'V1.3 Portal Checkout Estimate',
      },
    });
    expect(revRes.statusCode).toBe(201);
    const portalToken = revRes.json().portalToken as string;
    expect(portalToken).toBeTruthy();

    // Since Stripe BYO was left configured in test #1, first checkout uses STRIPE_HOSTED
    const stripeCheckout = await app.inject({
      method: 'POST',
      url: `/v1/portal/${encodeURIComponent(portalToken)}/checkout`,
      headers: { 'idempotency-key': 'portal-chk-1' },
      payload: {},
    });
    expect(stripeCheckout.statusCode).toBe(200);
    expect(stripeCheckout.json().mode).toBe('STRIPE_HOSTED');
    expect(stripeCheckout.json().status).toBe('PENDING');
    expect(stripeCheckout.json().session_id).toContain('cs_byo_');
    expect(JSON.stringify(stripeCheckout.json())).not.toContain('sk_test');

    // Replaying same idempotency key returns identical session
    const replayCheckout = await app.inject({
      method: 'POST',
      url: `/v1/portal/${encodeURIComponent(portalToken)}/checkout`,
      headers: { 'idempotency-key': 'portal-chk-1' },
      payload: {},
    });
    expect(replayCheckout.statusCode).toBe(200);
    expect(replayCheckout.json().idempotent_replay).toBe(true);
    expect(replayCheckout.json().session_id).toBe(stripeCheckout.json().session_id);

    // Remove Stripe integration -> fresh idempotency key falls back to SELF_HOSTED_RECEIPT
    await app.inject({
      method: 'DELETE',
      url: '/v1/shop/integrations/stripe',
      headers: { cookie: shopACookie },
    });

    const receiptCheckout = await app.inject({
      method: 'POST',
      url: `/v1/portal/${encodeURIComponent(portalToken)}/checkout`,
      headers: { 'idempotency-key': 'portal-chk-2' },
      payload: {},
    });
    expect(receiptCheckout.statusCode).toBe(200);
    expect(receiptCheckout.json().mode).toBe('SELF_HOSTED_RECEIPT');
    expect(receiptCheckout.json().status).toBe('SETTLED');
    expect(receiptCheckout.json().session_id).toContain('rcpt_');

    // Cross-tenant RLS isolation checks as Shop B
    const shopBSearch = await app.inject({
      method: 'GET',
      url: '/v1/parts/catalog-search?q=Akebono',
      headers: { cookie: shopBCookie },
    });
    expect(shopBSearch.statusCode).toBe(200);
    expect(shopBSearch.json().items).toHaveLength(0);

    const shopBCrossImport = await app.inject({
      method: 'POST',
      url: `/v1/vendors/${seed.vendorAId}/catalog/import`,
      headers: { cookie: shopBCookie },
      payload: { csv_text: 'sku,description,unit_cost\nX1,Illegal,10.00' },
    });
    expect(shopBCrossImport.statusCode).toBe(404);

    const shopBCrossSticker = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}/stickers`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBCrossSticker.statusCode).toBe(404);
  });
});
