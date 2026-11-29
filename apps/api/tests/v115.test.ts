import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  EncryptedSecretEnvelopeSchema,
  decryptTenantSecret,
  encryptTenantSecret,
} from '@openmechanic/contracts';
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

describe('OpenMechanic V1.15 QuickBooks Online OAuth 2.0, Auto Refresh, Live v3 Sync, COA Auto-Mapper & RLS', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerCookie = '';
  let techCookie = '';
  let shopBCookie = '';

  let openInvoiceId = '';
  let secondInvoiceId = '';

  const mockQboState = {
    refreshMode: 'rotate' as 'rotate' | 'invalid_grant' | 'fail_once_401',
    rejectFirstApiWith401: false,
    failInvoicePost: false,
    failInvoiceIdSubstring: '',
    lastInvoicePayload: null as Record<string, unknown> | null,
    lastPaymentPayload: null as Record<string, unknown> | null,
    exchangeCount: 0,
    refreshCount: 0,
    revokeCount: 0,
    pullAmount: 0,
    pullLinkedInvoiceExtId: '',
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v115-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v115-'));
    const port = await getEphemeralPort();

    execFileSync(
      resolvePgBin('initdb'),
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C'],
      { stdio: 'pipe' },
    );
    execFileSync(
      resolvePgBin('pg_ctl'),
      [
        '-D',
        dataDir,
        '-l',
        join(dataDir, 'postgres.log'),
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

    const qboFetchStub: typeof fetch = async (input, init) => {
      const url = String(input);
      const bodyStr = typeof init?.body === 'string' ? init.body : '';

      if (url === 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer') {
        const params = new URLSearchParams(bodyStr);
        const grantType = params.get('grant_type');
        if (grantType === 'authorization_code') {
          mockQboState.exchangeCount += 1;
          return new Response(
            JSON.stringify({
              access_token: 'qbo_access_initial_01',
              refresh_token: 'qbo_refresh_initial_01',
              expires_in: 3600,
              x_refresh_token_expires_in: 8_640_000,
              token_type: 'bearer',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (grantType === 'refresh_token') {
          mockQboState.refreshCount += 1;
          if (mockQboState.refreshMode === 'invalid_grant') {
            return new Response(
              JSON.stringify({
                error: 'invalid_grant',
                error_description: 'Refresh token revoked',
              }),
              { status: 400, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              access_token: `qbo_access_rotated_${mockQboState.refreshCount}`,
              refresh_token: `qbo_refresh_rotated_${mockQboState.refreshCount}`,
              expires_in: 3600,
              x_refresh_token_expires_in: 8_640_000,
              token_type: 'bearer',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
      }

      if (url === 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke') {
        mockQboState.revokeCount += 1;
        return new Response('', { status: 200 });
      }

      if (mockQboState.rejectFirstApiWith401) {
        mockQboState.rejectFirstApiWith401 = false;
        return new Response(JSON.stringify({ Fault: { Error: [{ Message: 'Token expired' }] } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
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
            JSON.stringify({ QueryResponse: { Vendor: [{ Id: 'vend_qbo_88', DisplayName: 'Demo Parts Vendor' }] } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (q.includes('FROM Payment')) {
          return new Response(
            JSON.stringify({
              QueryResponse: {
                Payment: mockQboState.pullAmount > 0
                  ? [
                      {
                        Id: 'qbo_pay_live_901',
                        SyncToken: '0',
                        TotalAmt: mockQboState.pullAmount,
                        TxnDate: '2026-11-28',
                        PaymentRefNum: 'CHK-901',
                        PaymentMethodRef: { name: 'Check' },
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
        if (mockQboState.failInvoicePost || (mockQboState.failInvoiceIdSubstring && bodyStr.includes(mockQboState.failInvoiceIdSubstring))) {
          return new Response('Service Unavailable', { status: 503 });
        }
        const parsed = JSON.parse(bodyStr) as Record<string, unknown>;
        mockQboState.lastInvoicePayload = parsed;
        return new Response(
          JSON.stringify({ Invoice: { Id: `qbo_inv_${String(parsed['DocNumber'] ?? '1')}`, SyncToken: '0' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('/payment?minorversion=73')) {
        const parsed = JSON.parse(bodyStr) as Record<string, unknown>;
        mockQboState.lastPaymentPayload = parsed;
        return new Response(
          JSON.stringify({ Payment: { Id: 'qbo_pay_out_1', SyncToken: '0' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('/bill?minorversion=73')) {
        return new Response(
          JSON.stringify({ Bill: { Id: 'qbo_bill_1', SyncToken: '0' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    };

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      qboFetchFn: qboFetchStub,
    });
    app = built.app;

    const [loginOwner, loginTech, loginB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'owner@multishop.local', password: 'demo1234' },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'tech@shopa.local', password: 'demo1234' },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'advisor@shopb.local', password: 'demo1234' },
      }),
    ]);

    expect(loginOwner.statusCode).toBe(200);
    expect(loginTech.statusCode).toBe(200);
    expect(loginB.statusCode).toBe(200);
    ownerCookie = extractSetCookie(loginOwner.headers);
    techCookie = extractSetCookie(loginTech.headers);
    shopBCookie = extractSetCookie(loginB.headers);

    // Create an open finalized invoice on Shop A for live push & pull tests
    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: ownerCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 66000,
        customer_concern: 'Live QBO OAuth invoice sync test',
      },
    });
    const roId = roRes.json().repair_order.id as string;
    const jRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/jobs`,
      headers: { cookie: ownerCookie },
      payload: { title: 'Alternator & Belt Service' },
    });
    const jobId = jRes.json().job.id as string;
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: ownerCookie },
      payload: { job_id: jobId, line_type: 'REPAIR_LABOR', description: 'Alternator Labor', qty: 1, billed_hours: 1.5 },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: ownerCookie },
      payload: { job_id: jobId, line_type: 'PART', description: 'OEM Alternator', qty: 1, unit_cost_cents: 18000, unit_price_cents: 32000 },
    });
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: ownerCookie },
      payload: { revision_reason: 'Initial', send_method: 'IN_PERSON' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/authorizations`,
      headers: { cookie: ownerCookie },
      payload: {
        ro_revision_id: revRes.json().revision.id,
        channel: 'IN_PERSON_SIGN',
        authorizer_name: 'Elena Vance',
        authorizer_contact: '+14155550199',
        authorized_job_ids: [jobId],
        declined_job_ids: [],
      },
    });
    const finRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: ownerCookie },
      payload: { odometer_out: 66005 },
    });
    expect(finRes.statusCode).toBe(201);
    openInvoiceId = finRes.json().invoice.id as string;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await portalPool?.end();
    await appPool?.end();
    await adminPool?.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore shutdown races
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('supports dual-mode OAuth config (unconfigured -> byo -> platform), open-redirect block, and single-use CSRF callback guards', async () => {
    const unconfRes = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/oauth/config',
      headers: { cookie: ownerCookie },
    });
    expect(unconfRes.statusCode).toBe(200);
    expect(unconfRes.json().oauth_mode).toBe('unconfigured');
    expect(unconfRes.json().can_connect).toBe(false);
    expect(unconfRes.json().token_health).toBe('DISCONNECTED');

    const startUnconf = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/oauth/start',
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(startUnconf.statusCode).toBe(428);

    // Save BYO client_id / client_secret
    const byoClientId = ['qbo', 'byo', 'client', '123'].join('_');
    const byoClientSecret = ['qbo', 'byo', 'secret', '999'].join('_');
    const putByo = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/quickbooks',
      headers: { cookie: ownerCookie },
      payload: {
        is_active: false,
        config: {
          client_id: byoClientId,
          client_secret: byoClientSecret,
          environment: 'sandbox',
        },
      },
    });
    expect(putByo.statusCode).toBe(200);
    expect(JSON.stringify(putByo.json())).not.toContain(byoClientSecret);

    const byoCfg = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/oauth/config',
      headers: { cookie: ownerCookie },
    });
    expect(byoCfg.statusCode).toBe(200);
    expect(byoCfg.json().oauth_mode).toBe('byo');
    expect(byoCfg.json().can_connect).toBe(true);
    expect(byoCfg.json().connected).toBe(false);
    expect(JSON.stringify(byoCfg.json())).not.toContain(byoClientSecret);

    // Open-redirect attempts rejected 400
    for (const evil of ['https://evil.example/steal', '//evil.example/a', '/portal/login']) {
      const badStart = await app.inject({
        method: 'POST',
        url: '/v1/accounting/qbo/oauth/start',
        headers: { cookie: ownerCookie },
        payload: { return_to: evil },
      });
      expect(badStart.statusCode).toBe(400);
    }

    // Start OAuth with ?tab=byo_integrations return_to (verifies no double-? on callback)
    const startOk = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/oauth/start',
      headers: { cookie: ownerCookie },
      payload: { environment: 'sandbox', return_to: '/counter/settings?tab=byo_integrations' },
    });
    expect(startOk.statusCode).toBe(200);
    const authUrl = new URL(startOk.json().authorize_url as string);
    const stateParam = authUrl.searchParams.get('state')!;
    expect(stateParam).toBeTruthy();

    // Missing session on callback -> redirect session_required without exchange
    const noSessCb = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?code=c1&state=${encodeURIComponent(stateParam)}&realmId=91303500112233`,
    });
    expect(noSessCb.statusCode).toBe(302);
    expect(noSessCb.headers['location']).toContain('reason=session_required');

    // Cross-shop user cannot consume Shop A state -> invalid_or_expired_state
    const shopBCb = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?code=c1&state=${encodeURIComponent(stateParam)}&realmId=91303500112233`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBCb.statusCode).toBe(302);
    expect(shopBCb.headers['location']).toContain('reason=invalid_or_expired_state');

    // Non-advisor role (TECH) rejected 403
    const techCb = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?code=c1&state=${encodeURIComponent(stateParam)}&realmId=91303500112233`,
      headers: { cookie: techCookie },
    });
    expect(techCb.statusCode).toBe(403);

    // Valid Shop A owner callback consumes state once, exchanges code, fetches CompanyName, stores encrypted tokens
    const okCb = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?code=auth_code_ok&state=${encodeURIComponent(stateParam)}&realmId=91303500112233`,
      headers: { cookie: ownerCookie },
    });
    expect(okCb.statusCode).toBe(302);
    expect(okCb.headers['location']).toBe('/counter/settings?tab=byo_integrations&qbo=connected');
    expect(mockQboState.exchangeCount).toBe(1);

    // Replaying same state fails invalid_or_expired_state without re-exchanging
    const replayCb = await app.inject({
      method: 'GET',
      url: `/v1/accounting/qbo/oauth/callback?code=auth_code_ok&state=${encodeURIComponent(stateParam)}&realmId=91303500112233`,
      headers: { cookie: ownerCookie },
    });
    expect(replayCb.statusCode).toBe(302);
    expect(replayCb.headers['location']).toContain('reason=invalid_or_expired_state');
    expect(mockQboState.exchangeCount).toBe(1);

    const statusRes = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/status',
      headers: { cookie: ownerCookie },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().connected).toBe(true);
    expect(statusRes.json().company_name).toBe('Pacific Rim Auto Service LLC');
    expect(statusRes.json().token_health).toBe('HEALTHY');
    expect(JSON.stringify(statusRes.json())).not.toContain('qbo_access_initial_01');
  });

  it('fetches QBO accounts, auto-maps 8 COA slots, persists settings, and runs 3-phase LIVE push & pull closing the RO', async () => {
    const acctRes = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/accounts?refresh=1',
      headers: { cookie: ownerCookie },
    });
    expect(acctRes.statusCode).toBe(200);
    expect(acctRes.json().accounts).toHaveLength(8);
    expect(acctRes.json().suggested_mapping).toEqual({
      partsSalesAccount: '10',
      laborSalesAccount: '11',
      subletSalesAccount: '12',
      feesAccount: '13',
      salesTaxPayableAccount: '20',
      coreLiabilityAccount: '21',
      discountsAccount: '30',
      clearingBankAccount: '40',
    });

    const putSettings = await app.inject({
      method: 'PUT',
      url: '/v1/accounting/qbo/settings',
      headers: { cookie: ownerCookie },
      payload: {
        auto_sync_on_finalize: true,
        daily_auto_sync_enabled: true,
        daily_sync_hour_local: 22,
        coa_mapping: acctRes.json().suggested_mapping,
      },
    });
    expect(putSettings.statusCode).toBe(200);
    expect(putSettings.json().settings.auto_sync_on_finalize).toBe(true);
    expect(putSettings.json().settings.coa_mapping.partsSalesAccount).toBe('10');

    // LIVE Push sync of openInvoiceId
    const syncRes = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/sync',
      headers: { cookie: ownerCookie, 'idempotency-key': `v115-live-push-${openInvoiceId}` },
      payload: {
        mode: 'LIVE',
        entity_types: ['INVOICE'],
        invoice_ids: [openInvoiceId],
      },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().synced_count).toBe(1);
    const syncedExtId = syncRes.json().records[0].external_id as string;
    expect(syncedExtId).toMatch(/^qbo_inv_/);
    expect(mockQboState.lastInvoicePayload?.['CustomerRef']).toMatchObject({ value: 'cust_qbo_77' });

    // LIVE Pull reconciles a Check payment against syncedExtId -> closes RO cleanly
    const invRow = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const r = await client.query<{ balance_due_cents: string }>(
        'SELECT balance_due_cents FROM invoices WHERE id = $1',
        [openInvoiceId],
      );
      return r.rows[0]!;
    });
    mockQboState.pullAmount = Number(invRow.balance_due_cents) / 100;
    mockQboState.pullLinkedInvoiceExtId = syncedExtId;

    const pullRes = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/pull',
      headers: { cookie: ownerCookie },
      payload: { mode: 'LIVE' },
    });
    expect(pullRes.statusCode).toBe(200);
    expect(pullRes.json().recorded_payments).toBe(1);
    expect(pullRes.json().reconciled_invoices).toBe(1);

    const closedCheck = await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const r = await client.query<{
        inv_status: string;
        balance_due_cents: string;
        lane_status: string;
      }>(
        `SELECT i.status AS inv_status, i.balance_due_cents, ro.lane_status
         FROM invoices i JOIN repair_orders ro ON ro.id = i.ro_id
         WHERE i.id = $1`,
        [openInvoiceId],
      );
      return r.rows[0]!;
    });
    expect(closedCheck.inv_status).toBe('PAID');
    expect(Number(closedCheck.balance_due_cents)).toBe(0);
    expect(closedCheck.lane_status).toBe('CLOSED');
  });

  it('auto-refreshes expiring tokens with rolling rotation, retries once on 401, and triggers best-effort auto_sync_on_finalize without breaking 201 invoicing', async () => {
    // Force access_token_expires_at into the past & enable single 401 retry test
    await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const res = await client.query<{ encrypted_config_jsonb: unknown }>(
        `SELECT encrypted_config_jsonb FROM shop_integrations WHERE shop_id = $1 AND provider = 'quickbooks'`,
        [seed.shopAId],
      );
      const env = EncryptedSecretEnvelopeSchema.parse(res.rows[0]!.encrypted_config_jsonb);
      const bag = JSON.parse(
        decryptTenantSecret(env, { keyring: config.keyring, shopId: seed.shopAId, entityId: 'shop' }),
      ) as Record<string, string>;
      bag['access_token_expires_at'] = new Date(Date.now() - 60_000).toISOString();
      const updatedEnv = encryptTenantSecret(JSON.stringify(bag), {
        keyring: config.keyring,
        shopId: seed.shopAId,
        entityId: 'shop',
      });
      await client.query(
        `UPDATE shop_integrations SET encrypted_config_jsonb = $1::jsonb WHERE shop_id = $2 AND provider = 'quickbooks'`,
        [JSON.stringify(updatedEnv), seed.shopAId],
      );
    });

    const refreshesBefore = mockQboState.refreshCount;
    const accountsRes = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/accounts?refresh=1',
      headers: { cookie: ownerCookie },
    });
    expect(accountsRes.statusCode).toBe(200);
    expect(mockQboState.refreshCount).toBe(refreshesBefore + 1);

    // Trigger single 401 retry during live pull
    mockQboState.pullAmount = 0;
    mockQboState.rejectFirstApiWith401 = true;
    const pullRetry = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/pull',
      headers: { cookie: ownerCookie },
      payload: { mode: 'LIVE' },
    });
    expect(pullRetry.statusCode).toBe(200);
    expect(mockQboState.refreshCount).toBe(refreshesBefore + 2);

    // Best-effort auto_sync_on_finalize when Intuit returns 503 MUST STILL return 201 Created!
    mockQboState.failInvoicePost = true;
    const ro2Res = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: ownerCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 66100,
        customer_concern: 'Resilient finalize auto-sync test',
      },
    });
    const ro2Id = ro2Res.json().repair_order.id as string;
    const j2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/jobs`,
      headers: { cookie: ownerCookie },
      payload: { title: 'Battery Service' },
    });
    const j2Id = j2Res.json().job.id as string;
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/line-items`,
      headers: { cookie: ownerCookie },
      payload: { job_id: j2Id, line_type: 'REPAIR_LABOR', description: 'Battery Install', qty: 1, billed_hours: 0.5 },
    });
    const rev2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/revisions`,
      headers: { cookie: ownerCookie },
      payload: { revision_reason: 'Estimate', send_method: 'IN_PERSON' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/authorizations`,
      headers: { cookie: ownerCookie },
      payload: {
        ro_revision_id: rev2Res.json().revision.id,
        channel: 'IN_PERSON_SIGN',
        authorizer_name: 'Elena Vance',
        authorizer_contact: '+14155550199',
        authorized_job_ids: [j2Id],
        declined_job_ids: [],
      },
    });
    const fin2Res = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/finalize-invoice`,
      headers: { cookie: ownerCookie },
      payload: { odometer_out: 66101 },
    });
    expect(fin2Res.statusCode).toBe(201);
    secondInvoiceId = fin2Res.json().invoice.id as string;
    mockQboState.failInvoicePost = false;

    const failRec = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/status',
      headers: { cookie: ownerCookie },
    });
    const failedMatch = (
      failRec.json().records as Array<{ local_entity_id: string; status: string }>
    ).find((r) => r.local_entity_id === secondInvoiceId);
    expect(failedMatch?.status).toBe('FAILED');
  });

  it('handles invalid_grant cleanly (reconnect_required while preserving BYO keys), disconnect, and 0015 RLS/om_portal 42501 isolation', async () => {
    // Force expired token + invalid_grant -> 428 PARTNER_CREDENTIALS_REQUIRED & reconnect_required = true
    await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
      const res = await client.query<{ encrypted_config_jsonb: unknown }>(
        `SELECT encrypted_config_jsonb FROM shop_integrations WHERE shop_id = $1 AND provider = 'quickbooks'`,
        [seed.shopAId],
      );
      const env = EncryptedSecretEnvelopeSchema.parse(res.rows[0]!.encrypted_config_jsonb);
      const bag = JSON.parse(
        decryptTenantSecret(env, { keyring: config.keyring, shopId: seed.shopAId, entityId: 'shop' }),
      ) as Record<string, string>;
      bag['access_token_expires_at'] = new Date(Date.now() - 60_000).toISOString();
      const updatedEnv = encryptTenantSecret(JSON.stringify(bag), {
        keyring: config.keyring,
        shopId: seed.shopAId,
        entityId: 'shop',
      });
      await client.query(
        `UPDATE shop_integrations SET encrypted_config_jsonb = $1::jsonb WHERE shop_id = $2 AND provider = 'quickbooks'`,
        [JSON.stringify(updatedEnv), seed.shopAId],
      );
    });

    mockQboState.refreshMode = 'invalid_grant';
    const revokedPull = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/pull',
      headers: { cookie: ownerCookie },
      payload: { mode: 'LIVE' },
    });
    expect(revokedPull.statusCode).toBe(428);
    expect(revokedPull.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    const cfgAfterRevoke = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/oauth/config',
      headers: { cookie: ownerCookie },
    });
    expect(cfgAfterRevoke.json().reconnect_required).toBe(true);
    expect(cfgAfterRevoke.json().token_health).toBe('RECONNECT_REQUIRED');
    expect(cfgAfterRevoke.json().byo_configured).toBe(true);

    // Disconnect preserves BYO keys cleanly
    const discRes = await app.inject({
      method: 'POST',
      url: '/v1/accounting/qbo/oauth/disconnect',
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(discRes.statusCode).toBe(200);
    expect(discRes.json().connected).toBe(false);

    const cfgAfterDisc = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/oauth/config',
      headers: { cookie: ownerCookie },
    });
    expect(cfgAfterDisc.json().connected).toBe(false);
    expect(cfgAfterDisc.json().byo_configured).toBe(true);
    expect(cfgAfterDisc.json().token_health).toBe('DISCONNECTED');

    // Cross-tenant Shop B cannot see Shop A settings
    const shopBSettings = await app.inject({
      method: 'GET',
      url: '/v1/accounting/qbo/settings',
      headers: { cookie: shopBCookie },
    });
    expect(shopBSettings.statusCode).toBe(200);
    expect(shopBSettings.json().settings.auto_sync_on_finalize).toBe(false);

    // om_portal receives 42501 on both 0015 tables
    for (const tbl of ['qbo_oauth_states', 'qbo_sync_settings']) {
      await expect(portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
