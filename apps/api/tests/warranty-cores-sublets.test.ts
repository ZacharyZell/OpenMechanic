import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  PartsCoreReturnDtoSchema,
  PartsRmaClaimDtoSchema,
  RoWarrantySubletSummaryDtoSchema,
  SubletWorkOrderDtoSchema,
  WarrantyClaimDtoSchema,
  WarrantyHubSummaryDtoSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedTwoShops,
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

describe('OpenMechanic V1.21 Warranty Split Billing, Parts Core/RMA Returns & Sublet Work Orders', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let advisorCookie = '';
  let partsCookie = '';
  let bookkeeperCookie = '';
  let techCookie = '';
  let shopBCookie = '';

  let vendorId = '';
  let ro1Id = '';
  let ro1PortalToken = '';
  let ro2Id = '';
  let ro2JobId = '';
  let ro2PortalToken = '';
  let syncedCoreId = '';
  let subletId = '';
  let warrantyClaimId = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v121-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v121-'));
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

    const partsId = randomUUID();
    const bookkeeperId = randomUUID();
    vendorId = randomUUID();
    const passHash = hashPasswordScrypt('demo1234');

    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      for (const spec of [
        { id: partsId, code: 'PARTS_MANAGER', email: 'parts-v121@shopa.local', name: 'Pat Parts' },
        { id: bookkeeperId, code: 'BOOKKEEPER', email: 'books-v121@shopa.local', name: 'Brook Books' },
      ] as const) {
        const roleRes = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE shop_id IS NULL AND code = $1 LIMIT 1`,
          [spec.code],
        );
        await client.query(
          `INSERT INTO users (id, organization_id, shop_id, email, password_hash, full_name, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, true)`,
          [spec.id, seed.orgAId, seed.shopAId, spec.email, passHash, spec.name],
        );
        await client.query(
          `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
          [seed.shopAId, spec.id, roleRes.rows[0]!.id],
        );
      }

      await client.query(
        `INSERT INTO vendors (id, shop_id, name, account_number, payment_terms)
         VALUES ($1, $2, 'Metro Alternator & Alignment Supply', 'MAAS-100', 'NET_30')`,
        [vendorId, seed.shopAId],
      );

      // Enable core_taxable = true + refund_tax_on_core_return = true on Shop A tax profile for scaling check
      await client.query(
        `UPDATE tax_jurisdiction_profiles
         SET core_taxable = true, refund_tax_on_core_return = true
         WHERE shop_id = $1`,
        [seed.shopAId],
      );

      // Seed qbo_sync_settings with a clearing bank account mapping
      await client.query(
        `INSERT INTO qbo_sync_settings (shop_id, coa_mapping_jsonb)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (shop_id) DO UPDATE SET coa_mapping_jsonb = EXCLUDED.coa_mapping_jsonb`,
        [
          seed.shopAId,
          JSON.stringify({
            clearingBankAccount: '1090-Warranty-Escrow',
            subletSalesAccount: '4200-Sublet-Sales',
            coreLiabilityAccount: '2150-Core-Liability',
          }),
        ],
      );
    });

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
      logger: false,
    });
    app = built.app;
    await app.ready();

    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    partsCookie = await loginAs('parts-v121@shopa.local', 'demo1234', seed.shopAId);
    bookkeeperCookie = await loginAs('books-v121@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    shopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);

    const custRes = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        first_name: 'Elena',
        last_name: 'Warranty',
        phone_e164: '+14155550888',
      },
    });
    expect(custRes.statusCode).toBe(201);
    const customerId = custRes.json().customer.id as string;

    const vehRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vin: '1HGCV1F37JA000001',
        year: 2020,
        make: 'Honda',
        model: 'Accord',
        odometer_last: 52100,
      },
    });
    expect(vehRes.statusCode).toBe(201);
    const vehicleId = vehRes.json().vehicle.id as string;

    // RO 1: Reman alternator qty=2 with core charges -> test core qty scaling + credit memo
    const r1 = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vehicle_id: vehicleId,
        odometer_in: 52100,
        initial_job_title: 'Dual Alternator Core Job',
      },
    });
    expect(r1.statusCode).toBe(201);
    ro1Id = r1.json().repair_order.id as string;
    const job1Id = r1.json().initial_job.id as string;

    const addPart1 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro1Id}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: job1Id,
        line_type: 'PART',
        part_condition: 'REBUILT',
        description: 'Reman High-Output Alternator',
        sku: 'ALT-240',
        vendor_id: vendorId,
        qty: 2,
        unit_cost_cents: 15000,
        unit_price_cents: 24000,
        core_cost_cents: 5000,
        core_price_cents: 6000,
        is_taxable: true,
      },
    });
    expect(addPart1.statusCode).toBe(201);

    const rev1 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro1Id}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { is_teardown: false },
    });
    expect(rev1.statusCode).toBe(201);
    ro1PortalToken = rev1.json().portalToken as string;

    const auth1 = await app.inject({
      method: 'POST',
      url: `/v1/portal/${ro1PortalToken}/authorize`,
      payload: {
        authorizer_name: 'Elena Warranty',
        authorizer_contact: '+14155550888',
        signature_svg: '<svg/>',
        old_parts_return_ack: false,
      },
    });
    expect(auth1.statusCode).toBe(200);

    const fin1 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro1Id}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 52105 },
    });
    expect(fin1.statusCode).toBe(201);

    // RO 2: Sublet + Extended Warranty Split Pay + Confirmed Fixes Harvest (with P0300 DTC)
    const r2 = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        vehicle_id: vehicleId,
        odometer_in: 52110,
        initial_job_title: 'P0300 Misfire & Sublet Calibration',
      },
    });
    expect(r2.statusCode).toBe(201);
    ro2Id = r2.json().repair_order.id as string;
    ro2JobId = r2.json().initial_job.id as string;

    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: ro2JobId,
        line_type: 'REPAIR_LABOR',
        description: 'Engine Diagnostic & Coil Replacement Labor',
        billed_hours: 3.0,
      },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: ro2JobId,
        line_type: 'PART',
        description: 'Ignition Coil Pack',
        qty: 1,
        unit_cost_cents: 8000,
        unit_price_cents: 16000,
      },
    });

    // Attach P0300 DTC to RO2 inspection so CLOSED transition triggers harvestConfirmedFixesForRo
    const ins2 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/inspection`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect([200, 201]).toContain(ins2.statusCode);
    const ins2Id = ins2.json().inspection.id as string;
    await app.inject({
      method: 'POST',
      url: `/v1/inspections/${ins2Id}/dtcs`,
      headers: { cookie: techCookie },
      payload: { code: 'P0300', status: 'ACTIVE' },
    });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await appPool?.end();
    await portalPool?.end();
    await adminPool?.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore if stopped
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('enforces RBAC (TECH 403, PARTS_MANAGER 403 on warranty claims), scales RO core qty, and issues customer credit memos without core_return_id 23503', async () => {
    // TECH read succeeds, TECH write gets 403
    const techSum = await app.inject({
      method: 'GET',
      url: '/v1/warranty-hub/summary',
      headers: { cookie: techCookie },
    });
    expect(techSum.statusCode).toBe(200);
    WarrantyHubSummaryDtoSchema.parse(techSum.json());

    const techSync = await app.inject({
      method: 'POST',
      url: '/v1/parts-cores/sync-from-ro',
      headers: { cookie: techCookie },
      payload: { ro_id: ro1Id },
    });
    expect(techSync.statusCode).toBe(403);

    // Parts Manager syncs cores from RO1 (qty=2 -> scales 6000 -> 12000 & 5000 -> 10000)
    const sync1 = await app.inject({
      method: 'POST',
      url: '/v1/parts-cores/sync-from-ro',
      headers: { cookie: partsCookie },
      payload: { ro_id: ro1Id, default_return_window_days: 20 },
    });
    expect(sync1.statusCode).toBe(200);
    expect(sync1.json().synced_count).toBe(1);
    const core = PartsCoreReturnDtoSchema.parse(sync1.json().cores[0]);
    syncedCoreId = core.id;
    expect(core.customer_core_cents).toBe(12000);
    expect(core.vendor_core_cents).toBe(10000);
    expect(core.customer_core_tax_cents).toBeGreaterThan(0);

    // Repeat sync is idempotent (skipped_count = 1, synced_count = 0)
    const sync2 = await app.inject({
      method: 'POST',
      url: '/v1/parts-cores/sync-from-ro',
      headers: { cookie: partsCookie },
      payload: { ro_id: ro1Id },
    });
    expect(sync2.statusCode).toBe(200);
    expect(sync2.json().synced_count).toBe(0);
    expect(sync2.json().skipped_count).toBe(1);

    // Create overdue manual core to verify aging filter
    const overdueRes = await app.inject({
      method: 'POST',
      url: '/v1/parts-cores',
      headers: { cookie: partsCookie },
      payload: {
        vendor_id: vendorId,
        part_description: 'Overdue Steering Rack Core',
        customer_core_cents: 8500,
        vendor_core_cents: 7500,
        return_deadline_date: '2024-01-01',
      },
    });
    expect(overdueRes.statusCode).toBe(201);
    expect(overdueRes.json().core.aging_status).toBe('OVERDUE');

    // Issue customer credit memo on synced parts_core_returns (core_return_id = NULL prevents 23503!)
    const cmRes = await app.inject({
      method: 'PATCH',
      url: `/v1/parts-cores/${syncedCoreId}`,
      headers: { cookie: advisorCookie },
      payload: {
        status: 'CUSTOMER_CREDITED',
        rma_number: 'CORE-RMA-771',
        vendor_credit_memo_no: 'VCM-882',
        vendor_credited_cents: 10000,
        issue_customer_credit_memo: true,
      },
    });
    expect(cmRes.statusCode).toBe(200);
    const cmCore = PartsCoreReturnDtoSchema.parse(cmRes.json().core);
    expect(cmCore.credit_memo_id).toBeTruthy();

    // Second issue_customer_credit_memo blocked with 409 CORE_CREDIT_MEMO_ALREADY_ISSUED
    const cmDup = await app.inject({
      method: 'PATCH',
      url: `/v1/parts-cores/${syncedCoreId}`,
      headers: { cookie: advisorCookie },
      payload: { issue_customer_credit_memo: true },
    });
    expect(cmDup.statusCode).toBe(409);
    expect(cmDup.json().code).toBe('CORE_CREDIT_MEMO_ALREADY_ISSUED');

    // Parts RMA claim creation, odometer validation, and variance reconciliation
    const badRma = await app.inject({
      method: 'POST',
      url: '/v1/parts-rmas',
      headers: { cookie: partsCookie },
      payload: {
        claim_type: 'DEFECTIVE_RETURN',
        vendor_id: vendorId,
        part_description: 'Water Pump',
        failure_reason: 'Weep hole leak',
        install_odometer: 50000,
        failure_odometer: 49000,
        parts_claim_cents: 12000,
      },
    });
    expect(badRma.statusCode).toBe(400);

    const rmaCreate = await app.inject({
      method: 'POST',
      url: '/v1/parts-rmas',
      headers: { cookie: partsCookie },
      payload: {
        claim_type: 'WARRANTY_LABOR_CLAIM',
        vendor_id: vendorId,
        original_ro_id: ro1Id,
        part_sku: 'ALT-240',
        part_description: 'Reman Alternator Bearing Noise',
        failure_reason: 'Premature bearing failure within 60 days',
        install_odometer: 51000,
        failure_odometer: 52100,
        parts_claim_cents: 18000,
        labor_claim_cents: 12000,
      },
    });
    expect(rmaCreate.statusCode).toBe(201);
    const rmaDto = PartsRmaClaimDtoSchema.parse(rmaCreate.json().rma);

    const rmaPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/parts-rmas/${rmaDto.id}`,
      headers: { cookie: partsCookie },
      payload: {
        status: 'CREDITED',
        rma_number: 'RMA-VENDOR-12',
        credited_cents: 25000,
      },
    });
    expect(rmaPatch.statusCode).toBe(200);
    const rmaPatched = PartsRmaClaimDtoSchema.parse(rmaPatch.json().rma);
    expect(rmaPatched.total_claim_cents).toBe(30000);
    expect(rmaPatched.variance_cents).toBe(5000);
    expect(rmaPatched.recovery_bps).toBe(8333);
  });

  it('tracks sublets with 20% GP floor, syncs SUBLET line to RO, enforces BAR RO_ESTIMATE_LOCKED, and executes atomic Warranty Split-Pay + QBO queue + confirmed fix harvest', async () => {
    // 1. Sublet creation & GP floor check
    const subCreate = await app.inject({
      method: 'POST',
      url: '/v1/sublets',
      headers: { cookie: partsCookie },
      payload: {
        ro_id: ro2Id,
        job_id: ro2JobId,
        vendor_id: vendorId,
        category: 'ADAS_CALIBRATION',
        description: 'Front Radar ADAS Calibration',
        vendor_cost_cents: 9000,
        customer_price_cents: 10000,
      },
    });
    expect(subCreate.statusCode).toBe(201);
    const sub1 = SubletWorkOrderDtoSchema.parse(subCreate.json().sublet);
    subletId = sub1.id;
    expect(sub1.meets_gp_floor).toBe(false);
    expect(sub1.gp_bps).toBe(1000);

    // Raise customer price -> meets >= 20% GP floor
    const subPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/sublets/${subletId}`,
      headers: { cookie: advisorCookie },
      payload: { customer_price_cents: 15000, vendor_invoice_no: 'INV-SUB-44' },
    });
    expect(subPatch.statusCode).toBe(200);
    expect(subPatch.json().sublet.meets_gp_floor).toBe(true);
    expect(subPatch.json().sublet.gp_bps).toBe(4000);

    // Sync sublet to RO2 before revision is authorized -> adds SUBLET line item cleanly
    const syncSub = await app.inject({
      method: 'POST',
      url: `/v1/sublets/${subletId}/sync-to-ro`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(syncSub.statusCode).toBe(200);
    expect(syncSub.json().ro_line_item_id).toBeTruthy();

    // Freeze revision and authorize RO2 via customer portal
    const rev2 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { is_teardown: false },
    });
    expect(rev2.statusCode).toBe(201);
    ro2PortalToken = rev2.json().portalToken as string;

    const auth2 = await app.inject({
      method: 'POST',
      url: `/v1/portal/${ro2PortalToken}/authorize`,
      payload: {
        authorizer_name: 'Elena Warranty',
        authorizer_contact: '+14155550888',
        signature_svg: '<svg/>',
        old_parts_return_ack: true,
      },
    });
    expect(auth2.statusCode).toBe(200);

    // Attempting sublet sync-to-ro or cost/price patch after AUTHORIZED without DRAFT -> 422 RO_ESTIMATE_LOCKED
    const lockedSync = await app.inject({
      method: 'POST',
      url: `/v1/sublets/${subletId}/sync-to-ro`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(lockedSync.statusCode).toBe(422);
    expect(lockedSync.json().code).toBe('RO_ESTIMATE_LOCKED');

    // Finalize invoice on RO2
    const fin2 = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${ro2Id}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 52125 },
    });
    expect(fin2.statusCode).toBe(201);
    const inv2GrandTotal = Number(fin2.json().invoice.grand_total_cents);

    // PARTS_MANAGER cannot create warranty claims or split-pay (403)
    const partsWc = await app.inject({
      method: 'POST',
      url: '/v1/warranty-claims',
      headers: { cookie: partsCookie },
      payload: {
        ro_id: ro2Id,
        provider_name: 'Fidelity Warranty Services',
        contract_number: 'FWS-90122',
        deductible_cents: 10000,
        authorized_parts_cents: 16000,
        authorized_labor_cents: 35000,
        status: 'APPROVED',
      },
    });
    expect(partsWc.statusCode).toBe(403);

    // BOOKKEEPER creates warranty claim and executes split-pay
    const wcCreate = await app.inject({
      method: 'POST',
      url: '/v1/warranty-claims',
      headers: { cookie: bookkeeperCookie },
      payload: {
        ro_id: ro2Id,
        provider_name: 'Fidelity Warranty Services',
        contract_number: 'FWS-90122',
        claim_number: 'CLM-5541',
        authorization_code: 'AUTH-9988',
        deductible_cents: 10000,
        authorized_parts_cents: 16000,
        authorized_labor_cents: 35000,
        authorized_sublet_cents: 15000,
        authorized_tax_cents: 0,
        status: 'APPROVED',
      },
    });
    expect(wcCreate.statusCode).toBe(201);
    const wcDto = WarrantyClaimDtoSchema.parse(wcCreate.json().warranty_claim);
    warrantyClaimId = wcDto.id;
    expect(wcDto.warranty_payable_cents + wcDto.customer_responsibility_cents).toBe(inv2GrandTotal);

    // Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED
    const noIdem = await app.inject({
      method: 'POST',
      url: `/v1/warranty-claims/${warrantyClaimId}/split-pay`,
      headers: { cookie: bookkeeperCookie },
      payload: { warranty_provider: 'CARD', collect_customer_share: true },
    });
    expect(noIdem.statusCode).toBe(400);
    expect(noIdem.json().code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const idemKey = `wsp-${randomUUID()}`;
    const splitPayPayload = {
      warranty_provider: 'CARD',
      warranty_ref_number: 'AUTH-9988',
      collect_customer_share: true,
      customer_payment: {
        provider: 'STRIPE',
        tender_type: 'CARD',
        card_last4: '4242',
        auth_code: 'CH-1122',
      },
    };
    const sp1 = await app.inject({
      method: 'POST',
      url: `/v1/warranty-claims/${warrantyClaimId}/split-pay`,
      headers: { cookie: bookkeeperCookie, 'idempotency-key': idemKey },
      payload: splitPayPayload,
    });
    expect(sp1.statusCode).toBe(200);
    expect(sp1.json().idempotent_replay).toBe(false);
    expect(sp1.json().invoice.status).toBe('PAID');
    expect(sp1.json().invoice.balance_due_cents).toBe(0);
    expect(sp1.json().warranty_payment_id).toBeTruthy();
    expect(sp1.json().customer_payment_id).toBeTruthy();

    // Idempotent replay + 409 conflict + 422 CLAIM_ALREADY_SPLIT_PAID
    const spReplay = await app.inject({
      method: 'POST',
      url: `/v1/warranty-claims/${warrantyClaimId}/split-pay`,
      headers: { cookie: bookkeeperCookie, 'idempotency-key': idemKey },
      payload: splitPayPayload,
    });
    expect(spReplay.statusCode).toBe(200);
    expect(spReplay.json().idempotent_replay).toBe(true);

    const spConflict = await app.inject({
      method: 'POST',
      url: `/v1/warranty-claims/${warrantyClaimId}/split-pay`,
      headers: { cookie: bookkeeperCookie, 'idempotency-key': idemKey },
      payload: { ...splitPayPayload, warranty_ref_number: 'DIFFERENT' },
    });
    expect(spConflict.statusCode).toBe(409);
    expect(spConflict.json().code).toBe('IDEMPOTENCY_KEY_REUSED');

    const patchAfterPaid = await app.inject({
      method: 'PATCH',
      url: `/v1/warranty-claims/${warrantyClaimId}`,
      headers: { cookie: advisorCookie },
      payload: { deductible_cents: 5000 },
    });
    expect(patchAfterPaid.statusCode).toBe(422);
    expect(patchAfterPaid.json().code).toBe('CLAIM_ALREADY_SPLIT_PAID');

    // Verify QBO sync queue entry, RO CLOSED, and confirmed_fixes auto-harvest
    await withTenantTx(appPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const qboRec = await client.query<{ status: string }>(
        `SELECT status FROM accounting_sync_records
         WHERE shop_id = $1 AND entity_type = 'PAYMENT' AND local_entity_id = $2`,
        [seed.shopAId, sp1.json().warranty_payment_id],
      );
      expect(qboRec.rows[0]?.status).toBe('PENDING');

      const roStatus = await client.query<{ lane_status: string }>(
        'SELECT lane_status FROM repair_orders WHERE id = $1',
        [ro2Id],
      );
      expect(roStatus.rows[0]?.lane_status).toBe('CLOSED');

      const fixes = await client.query<{ dtc_code: string }>(
        `SELECT dtc_code FROM confirmed_fixes WHERE source_ro_id = $1`,
        [ro2Id],
      );
      expect(fixes.rows.some((r) => r.dtc_code === 'P0300')).toBe(true);
    });

    // Verify RO summary endpoint
    const roSumRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${ro2Id}/warranty-sublet-summary`,
      headers: { cookie: techCookie },
    });
    expect(roSumRes.statusCode).toBe(200);
    const roSum = RoWarrantySubletSummaryDtoSchema.parse(roSumRes.json());
    expect(roSum.warranty_claims.length).toBe(1);
    expect(roSum.sublets.length).toBe(1);
  });

  it('enforces cross-tenant Shop B RLS isolation and om_portal 42501 denials across all 4 V1.21 tables', async () => {
    const shopBCores = await app.inject({
      method: 'GET',
      url: '/v1/parts-cores',
      headers: { cookie: shopBCookie },
    });
    expect(shopBCores.statusCode).toBe(200);
    expect(shopBCores.json().cores.length).toBe(0);

    const shopBRoSum = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${ro2Id}/warranty-sublet-summary`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBRoSum.statusCode).toBe(404);

    for (const table of [
      'parts_core_returns',
      'parts_rma_claims',
      'warranty_claims',
      'sublet_work_orders',
    ] as const) {
      await expect(portalPool.query(`SELECT count(*) FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
