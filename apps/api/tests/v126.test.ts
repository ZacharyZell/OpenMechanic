import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  DailyCloseoutResponseSchema,
  EnhancedSalesTaxReportResponseSchema,
  QbdPayrollJournalResponseSchema,
  ShopCloseoutSettingsSchema,
  ShopPayrollV126SettingsSchema,
  TechPtoSummaryResponseSchema,
  WeeklyTimecardGridResponseSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
  seedV126BookkeeperDemo,
  withTenantTx,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPasswordScrypt } from '../src/auth.js';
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

function addDaysYmd(ymd: string, delta: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

describe('OpenMechanic V1.26 Bookkeeper Daily Closeout, CA CDTFA-401-A Tax & Mon-Fri ADP/PTO API', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerCookie = '';
  let advisorCookie = '';
  let techCookie = '';
  let bookkeeperCookie = '';

  let todayDate = '';
  let ro1120Id = '';
  let ro1122Id = '';

  const loginAs = async (email: string, password: string, shopId: string): Promise<string> => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email, password, shop_id: shopId },
    });
    expect(res.statusCode).toBe(200);
    return extractSetCookie(res.headers);
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-v126-pg-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-v126-media-'));

    const pgPort = await getEphemeralPort();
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
      REVOKE UPDATE, DELETE ON public.pto_ledger_entries FROM om_app;
      REVOKE ALL ON public.shop_closeout_settings, public.daily_closeout_batches,
        public.ro_bookkeeper_audits, public.employee_pto_profiles,
        public.pto_requests, public.pto_ledger_entries FROM om_portal;
    `);

    seed = await seedTwoShops(adminPool);
    const v126Seed = await seedV126BookkeeperDemo(adminPool, seed);
    todayDate = v126Seed.businessDate;

    // Give bookkeeper@shopa.local a valid scrypt password hash for login testing
    const bkPasswordHash = hashPasswordScrypt('Bookkeeper123!');
    await adminPool.query(
      `UPDATE public.users SET password_hash = $1 WHERE lower(btrim(email)) = 'bookkeeper@shopa.local'`,
      [bkPasswordHash],
    );

    const roRows = await adminPool.query<{ id: string; ro_number: number }>(
      `SELECT id, ro_number FROM public.repair_orders WHERE shop_id = $1 AND ro_number IN (1120, 1122)`,
      [seed.shopAId],
    );
    ro1120Id = roRows.rows.find((r) => r.ro_number === 1120)!.id;
    ro1122Id = roRows.rows.find((r) => r.ro_number === 1122)!.id;

    appPool = createDbPool(appUrl);
    portalPool = createDbPool(portalUrl);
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
    await app.ready();

    ownerCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    bookkeeperCookie = await loginAs('bookkeeper@shopa.local', 'Bookkeeper123!', seed.shopAId);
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

  it('enforces strict RBAC across closeout, CDTFA sales tax, payroll period mutations, and PTO routes', async () => {
    // TECH & SERVICE_ADVISOR blocked on /v1/closeout*
    for (const cookie of [techCookie, advisorCookie]) {
      expect(
        (await app.inject({ method: 'GET', url: '/v1/closeout', headers: { cookie } })).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/v1/closeout/${todayDate}/deposit.iif`,
            headers: { cookie },
          })
        ).statusCode,
      ).toBe(403);
    }

    // TECH strictly 403 on /v1/reports/sales-tax; BOOKKEEPER & ADVISOR allowed
    expect(
      (await app.inject({ method: 'GET', url: '/v1/reports/sales-tax', headers: { cookie: techCookie } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/reports/sales-tax',
          headers: { cookie: bookkeeperCookie },
        })
      ).statusCode,
    ).toBe(200);

    // stage20-v118 RBAC parity: BOOKKEEPER gets 403 on payroll period/settings writes
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/v1/payroll/settings',
          headers: { cookie: bookkeeperCookie },
          payload: { payday_offset_days: 7 },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/payroll/periods',
          headers: { cookie: bookkeeperCookie },
          payload: { preset: 'THIS_WEEK' },
        })
      ).statusCode,
    ).toBe(403);

    // TECH gets 403 on timecard-grid & admin PTO endpoints, but 200 on self-service /v1/tech/pto
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/payroll/timecard-grid',
          headers: { cookie: techCookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/payroll/pto/profiles',
          headers: { cookie: techCookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: '/v1/tech/pto', headers: { cookie: techCookie } }))
        .statusCode,
    ).toBe(200);
  });

  it('computes Daily Closeout batches, detects short-pay mismatch, gates open flags before close, and generates zero-sum QBD DEPOSIT .iif & CSV', async () => {
    const res1 = await app.inject({
      method: 'GET',
      url: `/v1/closeout?date=${todayDate}&from=${addDaysYmd(todayDate, -7)}&to=${todayDate}`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(res1.statusCode).toBe(200);
    const parsed1 = DailyCloseoutResponseSchema.parse(res1.json());
    expect(parsed1.ros.length).toBeGreaterThanOrEqual(4);
    expect(parsed1.batch.cc_batch_cents).toBe(67475 + 78500);
    expect(parsed1.batch.checks_total_cents).toBe(25225);
    expect(parsed1.batch.cash_total_cents).toBe(30000);
    expect(parsed1.batch.on_account_ar_cents).toBe(79200 + 40000);
    expect(parsed1.batch.bank_deposit_total_cents).toBe(67475 + 78500 + 25225 + 30000);

    // Create a $5.00 short-paid Cash RO today to verify mismatch detection + formula-safe customer export
    const custRes = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: { first_name: '=CMD("cash")', last_name: 'Walkin' },
    });
    const custId = custRes.json().customer.id as string;
    const vehRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: { customer_id: custId, year: 2021, make: 'Toyota', model: 'Camry' },
    });
    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: custId,
        vehicle_id: vehRes.json().vehicle.id,
        odometer_in: 45000,
        customer_concern: 'Cash short test',
      },
    });
    const shortRoId = roRes.json().repair_order.id as string;
    const jobRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${shortRoId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Brake Inspection & Pad Swap' },
    });
    const jobId = jobRes.json().job.id as string;
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${shortRoId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: jobId,
        line_type: 'PART',
        description: 'Brake Pads',
        qty: 1,
        unit_cost_cents: 4500,
        unit_price_cents: 10000,
      },
    });
    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${shortRoId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { revision_type: 'INITIAL_ESTIMATE' },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/portal/${revRes.json().portalToken}/authorize`,
      payload: {
        authorizer_name: 'Walkin',
        authorizer_contact: '+14155550199',
        old_parts_return_ack: true,
        signature_svg: '<svg/>',
        decisions: [{ job_id: jobId, decision: 'AUTHORIZED' }],
      },
    });
    const invRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${shortRoId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 45001 },
    });
    expect(invRes.statusCode).toBe(201);
    const invTotal = Number(invRes.json().invoice.grand_total_cents);
    const invId = invRes.json().invoice.id as string;

    const pmtRes = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${invId}/payments`,
      headers: { cookie: advisorCookie, 'idempotency-key': `short-${randomUUID()}` },
      payload: { provider: 'CASH', tender_type: 'CASH', amount_cents: invTotal - 500 },
    });
    expect(pmtRes.statusCode).toBe(201);

    const res2 = await app.inject({
      method: 'GET',
      url: `/v1/closeout?date=${todayDate}`,
      headers: { cookie: bookkeeperCookie },
    });
    const parsed2 = DailyCloseoutResponseSchema.parse(res2.json());
    const shortEntry = parsed2.ros.find((r) => r.ro_id === shortRoId)!;
    expect(shortEntry).toBeDefined();
    expect(shortEntry.is_out_of_balance).toBe(true);
    expect(shortEntry.mismatch_cents).toBe(-500);
    expect(parsed2.batch.mismatch_count).toBeGreaterThanOrEqual(1);

    // Audit RO #1120 & flag the short-paid RO for owner
    const auditOk = await app.inject({
      method: 'POST',
      url: `/v1/closeout/ro/${ro1120Id}/audit`,
      headers: { cookie: bookkeeperCookie },
      payload: { batch_date: todayDate, audit_status: 'AUDITED' },
    });
    expect(auditOk.statusCode).toBe(200);
    expect(
      DailyCloseoutResponseSchema.parse(auditOk.json()).ros.find((r) => r.ro_id === ro1120Id)
        ?.audit_status,
    ).toBe('AUDITED');

    const flagRes = await app.inject({
      method: 'POST',
      url: `/v1/closeout/ro/${shortRoId}/audit`,
      headers: { cookie: bookkeeperCookie },
      payload: {
        batch_date: todayDate,
        audit_status: 'FLAGGED_FOR_OWNER',
        owner_flag_note: 'Drawer was $5.00 short on cash payment',
      },
    });
    expect(flagRes.statusCode).toBe(200);
    expect(DailyCloseoutResponseSchema.parse(flagRes.json()).batch.flagged_ro_count).toBe(1);

    // Bookkeeper CANNOT resolve_flag (OWNER | MANAGER only)
    const bookkeeperResolve = await app.inject({
      method: 'POST',
      url: `/v1/closeout/ro/${shortRoId}/audit`,
      headers: { cookie: bookkeeperCookie },
      payload: {
        batch_date: todayDate,
        resolve_flag: true,
        owner_resolution_note: 'Attempting unauthorized resolve',
      },
    });
    expect(bookkeeperResolve.statusCode).toBe(403);

    // Closing day without resolving flag -> 422 CLOSEOUT_OPEN_FLAGS
    const blockedClose = await app.inject({
      method: 'POST',
      url: `/v1/closeout/${todayDate}/close`,
      headers: { cookie: bookkeeperCookie },
      payload: { bookkeeper_notes: 'Attempt close' },
    });
    expect(blockedClose.statusCode).toBe(422);
    expect(blockedClose.json().code).toBe('CLOSEOUT_OPEN_FLAGS');

    // Owner resolves flag -> Bookkeeper closes day
    const ownerResolve = await app.inject({
      method: 'POST',
      url: `/v1/closeout/ro/${shortRoId}/audit`,
      headers: { cookie: ownerCookie },
      payload: {
        batch_date: todayDate,
        resolve_flag: true,
        owner_resolution_note: 'Recorded $5 petty cash adjustment',
      },
    });
    expect(ownerResolve.statusCode).toBe(200);
    const resolvedEntry = DailyCloseoutResponseSchema.parse(ownerResolve.json()).ros.find(
      (r) => r.ro_id === shortRoId,
    )!;
    expect(resolvedEntry.audit_status).toBe('AUDITED');
    expect(resolvedEntry.owner_resolution_note).toContain('petty cash');

    const closedRes = await app.inject({
      method: 'POST',
      url: `/v1/closeout/${todayDate}/close`,
      headers: { cookie: bookkeeperCookie },
      payload: { bookkeeper_notes: 'All daily batches verified and deposited' },
    });
    expect(closedRes.statusCode).toBe(200);
    expect(DailyCloseoutResponseSchema.parse(closedRes.json()).batch.status).toBe('CLOSED');

    // Update closeout GL settings & verify persistence
    const putSettings = await app.inject({
      method: 'PUT',
      url: '/v1/closeout/settings',
      headers: { cookie: bookkeeperCookie },
      payload: {
        bank_account_name: 'Wells Fargo Operating',
        cdtfa_sellers_permit_no: 'SR-EA-102-994812',
      },
    });
    expect(putSettings.statusCode).toBe(200);
    expect(
      ShopCloseoutSettingsSchema.parse(putSettings.json().settings).bank_account_name,
    ).toBe('Wells Fargo Operating');

    // QBD Deposit .iif must be CRLF, contain TRNSTYPE DEPOSIT, exclude FLEET_ON_ACCOUNT / WARRANTY_ESC, and sum to 0n
    const iifRes = await app.inject({
      method: 'GET',
      url: `/v1/closeout/${todayDate}/deposit.iif`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(iifRes.statusCode).toBe(200);
    expect(iifRes.body).toContain('\r\n');
    expect(iifRes.body).toContain('TRNSTYPE');
    expect(iifRes.body).toContain('Wells Fargo Operating');
    expect(iifRes.body).not.toContain('PO-NBF-1122');
    expect(iifRes.body).not.toContain('WARR-ESC-908');

    // Verify every TRNS..ENDTRNS block sums to exact 0 cents in BigInt
    const iifLines = iifRes.body.split('\r\n').filter(Boolean);
    let blockSum = 0n;
    let inBlock = false;
    let blocksChecked = 0;
    for (const line of iifLines) {
      const cols = line.split('\t');
      if (cols[0] === 'TRNS') {
        inBlock = true;
        const cents = BigInt(Math.round(Number(cols[6]) * 100));
        blockSum = cents;
      } else if (cols[0] === 'SPL' && inBlock) {
        const cents = BigInt(Math.round(Number(cols[6]) * 100));
        blockSum += cents;
      } else if (cols[0] === 'ENDTRNS' && inBlock) {
        expect(blockSum).toBe(0n);
        blocksChecked += 1;
        inBlock = false;
      }
    }
    expect(blocksChecked).toBe(3); // CARD (+ACH), CHECK, CASH

    // Deposit CSV must neutralize formula injection & use CRLF
    const csvRes = await app.inject({
      method: 'GET',
      url: `/v1/closeout/${todayDate}/deposit.csv`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('\r\n');
    expect(csvRes.body).toContain(`"'=CMD(""cash"") Walkin"`);
    expect(ro1122Id).toBeTruthy();
  });

  it('serves enhanced CA CDTFA-401-A Monthly Sales Tax with combined labor, reseller certs, zero Core/Tire/Fleet columns, and flat 1-row-per-RO CSV', async () => {
    const monthStr = todayDate.slice(0, 7);
    const res = await app.inject({
      method: 'GET',
      url: `/v1/reports/sales-tax?month=${monthStr}`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(res.statusCode).toBe(200);
    const raw = res.json();

    // Parse strict V1.26 DTO shape
    const v126Tax = EnhancedSalesTaxReportResponseSchema.parse({
      shop_name: raw.shop_name,
      month: raw.month,
      from_date: raw.from_date,
      to_date: raw.to_date,
      sellers_permit_no: raw.sellers_permit_no,
      taxable_sales_cents: raw.taxable_sales_cents,
      exempt_sales_cents: raw.exempt_sales_cents,
      non_taxable_labor_cents: raw.non_taxable_labor_cents,
      collected_tax_cents: raw.collected_tax_cents,
      cdtfa_401a: raw.cdtfa_401a,
      category_totals: raw.category_totals,
      resellers: raw.resellers,
      invoices: raw.invoices,
    });
    expect(v126Tax.sellers_permit_no).toBe('SR-EA-102-994812');
    expect(v126Tax.category_totals.parts_taxable_cents).toBeGreaterThanOrEqual(50000 + 40000 + 30000);
    // Combined Repair + Diag non-taxable labor in single bucket
    expect(v126Tax.category_totals.labor_non_taxable_cents).toBeGreaterThanOrEqual(
      35000 + 16500 + 33000 + 26250,
    );
    expect(v126Tax.category_totals.shop_supplies_cents).toBeGreaterThanOrEqual(2500);
    expect(v126Tax.category_totals.hazmat_env_fees_cents).toBeGreaterThanOrEqual(350 + 1200);
    expect(v126Tax.category_totals.sublet_non_taxable_cents).toBeGreaterThanOrEqual(7500);
    expect(v126Tax.resellers.some((r) => r.resale_cert_no === 'SR-EA-248105-91')).toBe(true);
    expect(v126Tax.cdtfa_401a.line_1_total_gross_sales_cents).toBeGreaterThan(0);
    expect(v126Tax.cdtfa_401a.line_19_total_tax_due_cents).toBeGreaterThan(0);

    const csvRes = await app.inject({
      method: 'GET',
      url: `/v1/reports/sales-tax?month=${monthStr}&format=csv`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(csvRes.statusCode).toBe(200);
    const headerRow = csvRes.body.split('\r\n')[0]!;
    expect(headerRow).toBe(
      'Period,RO #,Invoice #,Finalized Date,Customer Name,Resale Cert #,Parts (Taxable),Labor (Repair+Diag Non-Taxable),Shop Supplies,Hazmat / Env Fees,Sublet (Taxable),Sublet (Non-Taxable),Sales to Resellers,Discounts,Net Taxable Sales,Tax Collected,Invoice Gross Total',
    );
    expect(headerRow).not.toMatch(/core|tire|battery|fleet/i);
    expect(csvRes.body).toContain('SR-EA-248105-91');
  });

  it('supports Mon-Fri Timecard Grid, Jan-1 40h no-rollover Sick reset, Weekly Vacation accrual, Tech PTO -> Bookkeeper Approval -> Payroll Lock & Void reversion, ADP CSV & balanced QBD Journal', async () => {
    // 1. Settings read
    const settingsRes = await app.inject({
      method: 'GET',
      url: '/v1/payroll/settings',
      headers: { cookie: bookkeeperCookie },
    });
    expect(settingsRes.statusCode).toBe(200);
    const parsedSettings = ShopPayrollV126SettingsSchema.parse(settingsRes.json().settings);
    expect(parsedSettings.workweek_days).toEqual([1, 2, 3, 4, 5]);
    expect(parsedSettings.payday_offset_days).toBe(7);

    // 2. Mon-Fri Timecard Grid
    const gridRes = await app.inject({
      method: 'GET',
      url: `/v1/payroll/timecard-grid?week=${todayDate}`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(gridRes.statusCode).toBe(200);
    const grid = WeeklyTimecardGridResponseSchema.parse(gridRes.json());
    expect(grid.days).toHaveLength(5);

    const mondayDate = grid.period_start;
    const tuesdayDate = addDaysYmd(mondayDate, 1);

    // Bookkeeper creates missed Monday punch and patches it; locked entry returns 409
    const createEntry = await app.inject({
      method: 'POST',
      url: '/v1/payroll/time-entries',
      headers: { cookie: bookkeeperCookie },
      payload: {
        user_id: seed.techAId,
        entry_kind: 'SHIFT_CLOCK',
        started_at: `${mondayDate}T16:00:00Z`,
        ended_at: `${mondayDate}T20:00:00Z`,
        override_reason: 'Added missed Monday morning clock-in',
      },
    });
    expect(createEntry.statusCode).toBe(201);
    const createdEntryId = createEntry.json().entry.id as string;

    const patchEntry = await app.inject({
      method: 'PATCH',
      url: `/v1/payroll/time-entries/${createdEntryId}`,
      headers: { cookie: bookkeeperCookie },
      payload: {
        ended_at: `${mondayDate}T21:00:00Z`,
        override_reason: 'Adjusted end time to 1 PM local',
      },
    });
    expect(patchEntry.statusCode).toBe(200);
    expect(patchEntry.json().entry.clocked_minutes).toBe(300);

    // Locked LAST_WEEK entry returns 409 PAYROLL_ENTRY_LOCKED
    const lockedEntryRes = await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, (c) =>
      c.query<{ id: string }>(
        `SELECT id FROM tech_time_entries WHERE shop_id = $1 AND is_locked_for_payroll = true LIMIT 1`,
        [seed.shopAId],
      ),
    );
    const lockedId = lockedEntryRes.rows[0]!.id;
    const patchLocked = await app.inject({
      method: 'PATCH',
      url: `/v1/payroll/time-entries/${lockedId}`,
      headers: { cookie: bookkeeperCookie },
      payload: { clocked_minutes: 420, override_reason: 'Should block' },
    });
    expect(patchLocked.statusCode).toBe(409);
    expect(patchLocked.json().code).toBe('PAYROLL_ENTRY_LOCKED');

    // 3. Tech submits Vacation request for Tuesday of THIS week -> Bookkeeper approves -> ledger + balance debit
    const techBefore = TechPtoSummaryResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/tech/pto',
          headers: { cookie: techCookie },
        })
      ).json(),
    );
    const vacBefore = techBefore.profile.vacation_balance_minutes;

    const submitPto = await app.inject({
      method: 'POST',
      url: '/v1/tech/pto',
      headers: { cookie: techCookie },
      payload: {
        pto_type: 'VACATION',
        request_date: tuesdayDate,
        hours_requested: 4,
        reason: 'V126 Doctor & family errand',
      },
    });
    expect(submitPto.statusCode).toBe(201);
    const ptoReqId = submitPto.json().request.id as string;

    const approvePto = await app.inject({
      method: 'POST',
      url: `/v1/payroll/pto/requests/${ptoReqId}/decision`,
      headers: { cookie: bookkeeperCookie },
      payload: { decision: 'APPROVE', review_note: 'Approved for this Mon-Fri pay period' },
    });
    expect(approvePto.statusCode).toBe(200);
    expect(approvePto.json().request.status).toBe('APPROVED');

    // Double-decision -> 409 PTO_REQUEST_NOT_PENDING
    const doubleDecision = await app.inject({
      method: 'POST',
      url: `/v1/payroll/pto/requests/${ptoReqId}/decision`,
      headers: { cookie: bookkeeperCookie },
      payload: { decision: 'DENY' },
    });
    expect(doubleDecision.statusCode).toBe(409);
    expect(doubleDecision.json().code).toBe('PTO_REQUEST_NOT_PENDING');

    const techAfter = TechPtoSummaryResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/tech/pto',
          headers: { cookie: techCookie },
        })
      ).json(),
    );
    expect(techAfter.profile.vacation_balance_minutes).toBe(vacBefore - 240);
    expect(
      techAfter.ledger.some((l) => l.entry_kind === 'REQUEST_USAGE_DEBIT' && l.delta_minutes === -240),
    ).toBe(true);

    // 4. Jan-1 40h Sick Reset (next year = 2028) & zero carryover + idempotency
    const reset1 = await app.inject({
      method: 'POST',
      url: '/v1/payroll/pto/run-jan1-sick-reset',
      headers: { cookie: bookkeeperCookie },
      payload: { year: 2028 },
    });
    expect(reset1.statusCode).toBe(200);
    expect(reset1.json().granted_count).toBeGreaterThanOrEqual(3);
    expect(
      reset1.json().profiles.every((p: { sick_balance_minutes: number }) => p.sick_balance_minutes === 2400),
    ).toBe(true);

    const reset2 = await app.inject({
      method: 'POST',
      url: '/v1/payroll/pto/run-jan1-sick-reset',
      headers: { cookie: bookkeeperCookie },
      payload: { year: 2028 },
    });
    expect(reset2.statusCode).toBe(200);
    expect(reset2.json().granted_count).toBe(0);
    expect(reset2.json().skipped_count).toBeGreaterThanOrEqual(3);

    // 5. Weekly Vacation Accrual
    const acc1 = await app.inject({
      method: 'POST',
      url: '/v1/payroll/pto/accrue-vacation',
      headers: { cookie: bookkeeperCookie },
      payload: { as_of_date: addDaysYmd(todayDate, 14) },
    });
    expect(acc1.statusCode).toBe(200);

    // 6. Owner creates, approves, locks Mon-Fri payroll period -> PTO applied, ADP CSV + QBD Journal verified
    const createPeriod = await app.inject({
      method: 'POST',
      url: '/v1/payroll/periods',
      headers: { cookie: ownerCookie },
      payload: { period_start: mondayDate, period_end: grid.period_end },
    });
    expect([200, 201]).toContain(createPeriod.statusCode);
    const periodId = createPeriod.json().period.id as string;
    const techLine = createPeriod.json().lines.find(
      (l: { user_id: string }) => l.user_id === seed.techAId,
    );
    expect(techLine.vacation_minutes_used).toBe(240);
    expect(techLine.vacation_pay_cents).toBeGreaterThan(0);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/periods/${periodId}/approve`,
          headers: { cookie: ownerCookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/periods/${periodId}/lock`,
          headers: { cookie: ownerCookie },
        })
      ).statusCode,
    ).toBe(200);

    // Approved PTO request transitioned to APPLIED
    const reqsAfterLock = await app.inject({
      method: 'GET',
      url: '/v1/payroll/pto/requests',
      headers: { cookie: bookkeeperCookie },
    });
    expect(reqsAfterLock.statusCode).toBe(200);
    const appliedReq = reqsAfterLock.json().requests.find((r: { id: string }) => r.id === ptoReqId);
    expect(appliedReq.status).toBe('APPLIED');
    expect(appliedReq.applied_payroll_period_id).toBe(periodId);

    // ADP RUN V1.26 CSV
    const adpRes = await app.inject({
      method: 'GET',
      url: `/v1/payroll/periods/${periodId}/adp.csv`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(adpRes.statusCode).toBe(200);
    const adpRows = adpRes.body.split('\r\n').filter(Boolean);
    expect(adpRows[0]).toBe(
      'Co Code,Batch ID,File #,Employee Name,Reg Hours,O/T Hours,Hours 3 Code,Hours 3 Amount,Hours 4 Code,Hours 4 Amount,Hours 5 Code,Hours 5 Amount,Hours 6 Code,Hours 6 Amount,Earnings 3 Code,Earnings 3 Amount,Earnings 4 Code,Earnings 4 Amount',
    );
    expect(adpRes.body).toContain(',VAC,4.00,');

    // QBD Payroll Journal JSON + .iif
    const qbdRes = await app.inject({
      method: 'GET',
      url: `/v1/payroll/periods/${periodId}/qbd-journal`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(qbdRes.statusCode).toBe(200);
    const journal = QbdPayrollJournalResponseSchema.parse(qbdRes.json());
    expect(journal.total_debits_cents).toBe(journal.total_credits_cents);
    expect(journal.balanced).toBe(true);

    const qbdIif = await app.inject({
      method: 'GET',
      url: `/v1/payroll/periods/${periodId}/qbd-journal?format=iif`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(qbdIif.statusCode).toBe(200);
    expect(qbdIif.body).toContain('GENERAL JOURNAL');

    // Gate 1 Catch #2: Voiding payroll period reverts APPLIED -> APPROVED cleanly after VOIDED
    const voidRes = await app.inject({
      method: 'POST',
      url: `/v1/payroll/periods/${periodId}/void`,
      headers: { cookie: ownerCookie },
      payload: { void_reason: 'Testing V1.26 PTO void reversion' },
    });
    expect(voidRes.statusCode).toBe(200);

    const reqsAfterVoid = await app.inject({
      method: 'GET',
      url: '/v1/payroll/pto/requests',
      headers: { cookie: bookkeeperCookie },
    });
    const revertedReq = reqsAfterVoid.json().requests.find((r: { id: string }) => r.id === ptoReqId);
    expect(revertedReq.status).toBe('APPROVED');
    expect(revertedReq.applied_payroll_period_id).toBeNull();
  });
});
