import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  FleetConsolidatedStatementDtoSchema,
  FleetDotComplianceSummaryDtoSchema,
  FleetPortalSnapshotDTOSchema,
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

describe('OpenMechanic V1.20 Commercial Fleet Portal, PM/DOT Schedules & Consolidated Billing', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let advisorCookie = '';
  let bookkeeperCookie = '';
  let techCookie = '';
  let shopBCookie = '';

  let fleetCustomerId = '';
  let fleetVehicleId = '';
  let fleetRo1Id = '';
  let fleetRev1Id = '';
  let fleetRo2Id = '';
  let fleetRev2Id = '';
  let fleetRo3Id = '';
  let fleetRev3Id = '';
  let retailCustomerId = '';
  let retailVehicleId = '';
  let retailRoId = '';
  let createdRuleId = '';
  let issuedToken = '';
  let issuedTokenId = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v120-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v120-'));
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

    // Add a BOOKKEEPER user in Shop A for RBAC testing
    const bookkeeperId = randomUUID();
    const passHash = hashPasswordScrypt('demo1234');
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      const roleRes = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'BOOKKEEPER' LIMIT 1`,
      );
      await client.query(
        `INSERT INTO users (id, organization_id, shop_id, email, password_hash, full_name, is_active)
         VALUES ($1, $2, $3, 'books-v120@shopa.local', $4, 'Brook Ledger', true)`,
        [bookkeeperId, seed.orgAId, seed.shopAId, passHash],
      );
      await client.query(
        `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [seed.shopAId, bookkeeperId, roleRes.rows[0]!.id],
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
    bookkeeperCookie = await loginAs('books-v120@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    shopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);

    // 1. Create a Retail customer that will later be promoted to Fleet
    const cust1Res = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        customer_type: 'RETAIL',
        first_name: 'Marcus',
        last_name: 'Hauler',
        company_name: 'Sierra Freight Services',
        phone_e164: '+14155550111',
        email: 'dispatch@sierrafreight.local',
      },
    });
    expect(cust1Res.statusCode).toBe(201);
    fleetCustomerId = cust1Res.json().customer.id as string;

    const veh1Res = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: fleetCustomerId,
        vin: '1FTFW1E80MFA00001',
        license_plate: 'FLEET01',
        plate_state: 'CA',
        year: 2022,
        make: 'Ford',
        model: 'F-250',
        odometer_last: 48200,
        odometer_unit: 'MI',
      },
    });
    expect(veh1Res.statusCode).toBe(201);
    fleetVehicleId = veh1Res.json().vehicle.id as string;

    // 2. Create a second Retail customer (stays RETAIL) for cross-customer isolation + retail ar_due_date null check
    const cust2Res = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        customer_type: 'RETAIL',
        first_name: 'Riley',
        last_name: 'Retail',
        phone_e164: '+14155550222',
        payment_terms_days: 0,
      },
    });
    expect(cust2Res.statusCode).toBe(201);
    retailCustomerId = cust2Res.json().customer.id as string;

    const veh2Res = await app.inject({
      method: 'POST',
      url: '/v1/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: retailCustomerId,
        vin: '1HGCV1F37JA000001',
        year: 2019,
        make: 'Honda',
        model: 'Accord',
        odometer_last: 31000,
        odometer_unit: 'MI',
      },
    });
    expect(veh2Res.statusCode).toBe(201);
    retailVehicleId = veh2Res.json().vehicle.id as string;

    const createRoWithRevision = async (
      customerId: string,
      vehicleId: string,
      title: string,
      laborHours: number,
      partPriceCents: number,
    ) => {
      const roRes = await app.inject({
        method: 'POST',
        url: '/v1/repair-orders',
        headers: { cookie: advisorCookie },
        payload: {
          customer_id: customerId,
          vehicle_id: vehicleId,
          odometer_in: 48200,
          customer_concern: title,
          initial_job_title: title,
        },
      });
      expect(roRes.statusCode).toBe(201);
      const roId = roRes.json().repair_order.id as string;
      const jobId = roRes.json().initial_job.id as string;

      const li1 = await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${roId}/line-items`,
        headers: { cookie: advisorCookie },
        payload: {
          job_id: jobId,
          line_type: 'REPAIR_LABOR',
          description: `${title} Labor`,
          billed_hours: laborHours,
          flagged_hours: laborHours,
        },
      });
      expect(li1.statusCode).toBe(201);

      const li2 = await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${roId}/line-items`,
        headers: { cookie: advisorCookie },
        payload: {
          job_id: jobId,
          line_type: 'PART',
          description: `${title} Part`,
          qty: 1,
          unit_cost_cents: Math.floor(partPriceCents / 2),
          unit_price_cents: partPriceCents,
          is_taxable: true,
        },
      });
      expect(li2.statusCode).toBe(201);

      const revRes = await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${roId}/revisions`,
        headers: { cookie: advisorCookie },
        payload: { is_teardown: false },
      });
      expect(revRes.statusCode).toBe(201);
      return {
        roId,
        revId: revRes.json().revision.id as string,
        portalToken: revRes.json().portalToken as string,
      };
    };

    const r1 = await createRoWithRevision(
      fleetCustomerId,
      fleetVehicleId,
      '60k Brake & Fluid Service',
      1.0,
      25000, // Under $1,000 cap
    );
    fleetRo1Id = r1.roId;
    fleetRev1Id = r1.revId;

    const r2 = await createRoWithRevision(
      fleetCustomerId,
      fleetVehicleId,
      'Heavy Transmission Overhaul',
      8.0,
      150000, // Over $1,000 cap
    );
    fleetRo2Id = r2.roId;
    fleetRev2Id = r2.revId;

    const r3 = await createRoWithRevision(
      fleetCustomerId,
      fleetVehicleId,
      'Optional Cosmetic Trim Package',
      1.0,
      15000,
    );
    fleetRo3Id = r3.roId;
    fleetRev3Id = r3.revId;

    const ret = await createRoWithRevision(
      retailCustomerId,
      retailVehicleId,
      'Retail Tire Rotation',
      0.5,
      4000,
    );
    retailRoId = ret.roId;
    // Authorize retail RO via standard customer portal token
    const retAuth = await app.inject({
      method: 'POST',
      url: `/v1/portal/${ret.portalToken}/authorize`,
      payload: {
        authorizer_name: 'Riley Retail',
        authorizer_contact: '+14155550222',
        signature_svg: '<svg/>',
        old_parts_return_ack: false,
      },
    });
    expect(retAuth.statusCode).toBe(200);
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

  it('enforces RBAC (TECH 403, BOOKKEEPER statement/policy access), promotes account, validates PO regex, and manages PM/DOT rules', async () => {
    // TECH is blocked from fleet mutations & sensitive billing
    const techEnable = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/enable`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(techEnable.statusCode).toBe(403);

    const techStmt = await app.inject({
      method: 'GET',
      url: `/v1/fleet/accounts/${fleetCustomerId}/consolidated-statement`,
      headers: { cookie: techCookie },
    });
    expect(techStmt.statusCode).toBe(403);

    // Advisor promotes customer to FLEET
    const enableRes = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/enable`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(enableRes.statusCode, enableRes.body).toBe(200);
    expect(enableRes.json().account.is_fleet).toBe(true);

    // Invalid PO regex -> 400 INVALID_PO_REGEX
    const badRegex = await app.inject({
      method: 'PUT',
      url: `/v1/fleet/accounts/${fleetCustomerId}/policy`,
      headers: { cookie: advisorCookie },
      payload: {
        po_required: true,
        po_regex_pattern: '[unclosed-bracket',
      },
    });
    expect(badRegex.statusCode).toBe(400);
    expect(badRegex.json().code).toBe('INVALID_PO_REGEX');

    // TECH cannot upsert policy
    const techPolicy = await app.inject({
      method: 'PUT',
      url: `/v1/fleet/accounts/${fleetCustomerId}/policy`,
      headers: { cookie: techCookie },
      payload: { po_required: true },
    });
    expect(techPolicy.statusCode).toBe(403);

    // Valid policy upsert updating Net-45, $1,000 cap, $10,000 credit limit, PO regex
    const putPolicy = await app.inject({
      method: 'PUT',
      url: `/v1/fleet/accounts/${fleetCustomerId}/policy`,
      headers: { cookie: advisorCookie },
      payload: {
        po_required: true,
        po_regex_pattern: '^SFS-\\d{4}$',
        auto_approve_cap_cents: 100000,
        require_dot_tracking: true,
        net_terms_days: 45,
        credit_limit_cents: 1000000,
        billing_email: 'ap@sierrafreight.local',
        account_code: 'SFS-45',
        fleet_manager_name: 'Marcus Hauler',
      },
    });
    expect(putPolicy.statusCode).toBe(200);
    expect(putPolicy.json().policy.po_regex_pattern).toBe('^SFS-\\d{4}$');

    // BOOKKEEPER can read consolidated statement & account list
    const bkList = await app.inject({
      method: 'GET',
      url: '/v1/fleet/accounts',
      headers: { cookie: bookkeeperCookie },
    });
    expect(bkList.statusCode).toBe(200);
    expect(bkList.json().accounts.some((a: { id: string }) => a.id === fleetCustomerId)).toBe(true);

    const bkStmt = await app.inject({
      method: 'GET',
      url: `/v1/fleet/accounts/${fleetCustomerId}/consolidated-statement`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(bkStmt.statusCode).toBe(200);
    FleetConsolidatedStatementDtoSchema.parse(bkStmt.json());

    // Create PM + DOT rule (TECH 403, Advisor 201)
    const techPm = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/vehicles/${fleetVehicleId}/pm-rules`,
      headers: { cookie: techCookie },
      payload: { pm_tier: 'PM_A', title: 'Engine Oil Service', interval_miles: 5000 },
    });
    expect(techPm.statusCode).toBe(403);

    const createRule = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/vehicles/${fleetVehicleId}/pm-rules`,
      headers: { cookie: advisorCookie },
      payload: {
        pm_tier: 'DOT_ANNUAL',
        title: 'Annual DOT & PM-B Package',
        interval_miles: 10000,
        interval_days: 180,
        last_service_odometer: 38000,
        last_service_date: '2026-01-01',
        dot_inspection_tracked: true,
        dot_last_inspected_date: '2025-01-01',
      },
    });
    expect(createRule.statusCode).toBe(201);
    createdRuleId = createRule.json().pm_rule.id as string;
    expect(createRule.json().pm_rule.pm_status).toBe('OVERDUE');
    expect(createRule.json().pm_rule.dot_status).toBe('EXPIRED');

    // Mark serviced updates odometer via GREATEST and rolls DOT +365 days
    const servRes = await app.inject({
      method: 'POST',
      url: `/v1/fleet/pm-rules/${createdRuleId}/mark-serviced`,
      headers: { cookie: advisorCookie },
      payload: {
        service_date: new Date().toISOString().slice(0, 10),
        service_odometer: 49500,
        dot_inspector_name: 'Alex Certified',
        dot_decal_number: 'DOT-2026-991',
      },
    });
    expect(servRes.statusCode).toBe(200);
    expect(servRes.json().pm_rule.pm_status).toBe('OK');
    expect(servRes.json().pm_rule.dot_status).toBe('COMPLIANT');
    expect(servRes.json().vehicle_odometer_last).toBe(49500);

    // Patch and check DOT compliance summary
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/fleet/pm-rules/${createdRuleId}`,
      headers: { cookie: advisorCookie },
      payload: { notes: 'Verified clean PM service' },
    });
    expect(patchRes.statusCode).toBe(200);

    const dotRes = await app.inject({
      method: 'GET',
      url: `/v1/fleet/accounts/${fleetCustomerId}/dot-compliance`,
      headers: { cookie: techCookie },
    });
    expect(dotRes.statusCode).toBe(200);
    const dotParsed = FleetDotComplianceSummaryDtoSchema.parse(dotRes.json());
    expect(dotParsed.summary.compliant_count).toBe(1);
  });

  it('mints/revokes 256-bit portal tokens, serves zero-leakage strict snapshot DTOs, and enforces FLEET_PO approvals, caps & idempotency', async () => {
    // TECH cannot mint tokens
    const techMint = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/portal-tokens`,
      headers: { cookie: techCookie },
      payload: { label: 'Blocked Token' },
    });
    expect(techMint.statusCode).toBe(403);

    const mintRes = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/portal-tokens`,
      headers: { cookie: advisorCookie },
      payload: {
        label: 'Fleet Dispatcher Link',
        recipient_name: 'Marcus Hauler',
        recipient_email: 'dispatch@sierrafreight.local',
        can_approve_estimates: true,
        can_view_statements: true,
        can_view_dot_compliance: true,
        expires_in_days: 14,
      },
    });
    expect(mintRes.statusCode).toBe(201);
    issuedToken = mintRes.json().raw_token as string;
    issuedTokenId = mintRes.json().token_meta.id as string;
    expect(mintRes.json().portal_url).toBe(`/fleet/${issuedToken}`);

    // Unauthenticated GET /v1/public/fleet/:token -> strict DTO with zero secret/cost/tech_note leakage
    const snapRes = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${issuedToken}`,
    });
    expect(snapRes.statusCode).toBe(200);
    const rawText = snapRes.body;
    for (const forbidden of [
      'unit_cost_cents',
      'core_cost_cents',
      'gp_percent',
      'vendor_id',
      'flagged_hours',
      'tech_note',
      'token_hash',
      'encrypted_credentials_jsonb',
    ]) {
      expect(rawText).not.toContain(forbidden);
    }
    const snap = FleetPortalSnapshotDTOSchema.parse(snapRes.json());
    expect(snap.pending_approvals.length).toBe(3);
    expect(snap.vehicles.length).toBe(1);

    // 1. Missing PO when required -> 422 FLEET_PO_REQUIRED
    const noPo = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: fleetRo1Id,
        ro_revision_id: fleetRev1Id,
        decision: 'APPROVED',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(noPo.statusCode).toBe(422);
    expect(noPo.json().code).toBe('FLEET_PO_REQUIRED');

    // 2. Bad PO regex format -> 422 INVALID_FLEET_PO_FORMAT
    const badPo = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: fleetRo1Id,
        ro_revision_id: fleetRev1Id,
        decision: 'APPROVED',
        fleet_po_number: 'BADPO-9',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(badPo.statusCode).toBe(422);
    expect(badPo.json().code).toBe('INVALID_FLEET_PO_FORMAT');

    // 3. Cross-customer RO isolation -> 404 RO_NOT_FOUND
    const crossCust = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: retailRoId,
        ro_revision_id: fleetRev1Id,
        decision: 'APPROVED',
        fleet_po_number: 'SFS-1001',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(crossCust.statusCode).toBe(404);

    // 4. Approve within cap with valid PO + Idempotency-Key -> 200 & FLEET_PO authorization_events
    const idemKey = `po-idem-${randomUUID()}`;
    const approve1 = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      headers: { 'idempotency-key': idemKey },
      payload: {
        ro_id: fleetRo1Id,
        ro_revision_id: fleetRev1Id,
        decision: 'APPROVED',
        fleet_po_number: 'SFS-1001',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(approve1.statusCode).toBe(200);
    expect(approve1.json().authorized).toBe(true);
    expect(approve1.json().fleet_po_number).toBe('SFS-1001');
    expect(approve1.json().authorization_event.channel).toBe('FLEET_PO');
    expect(approve1.json().lane_status).toBe('IN_BAY');
    expect(approve1.json().idempotent_replay).toBe(false);

    // Idempotent replay with same key & payload -> 200 idempotent_replay=true
    const replay = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      headers: { 'idempotency-key': idemKey },
      payload: {
        ro_id: fleetRo1Id,
        ro_revision_id: fleetRev1Id,
        decision: 'APPROVED',
        fleet_po_number: 'SFS-1001',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().idempotent_replay).toBe(true);

    // Reuse Idempotency-Key with different payload -> 409 IDEMPOTENCY_KEY_REUSED
    const conflict = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      headers: { 'idempotency-key': idemKey },
      payload: {
        ro_id: fleetRo1Id,
        ro_revision_id: fleetRev1Id,
        decision: 'APPROVED',
        fleet_po_number: 'SFS-9999',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('IDEMPOTENCY_KEY_REUSED');

    // 5. Over-cap estimate fails without confirm_over_cap (422 FLEET_CAP_EXCEEDED), succeeds with confirm_over_cap=true
    const overCapBlocked = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: fleetRo2Id,
        ro_revision_id: fleetRev2Id,
        decision: 'APPROVED',
        fleet_po_number: 'SFS-2002',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(overCapBlocked.statusCode).toBe(422);
    expect(overCapBlocked.json().code).toBe('FLEET_CAP_EXCEEDED');

    const overCapConfirmed = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: fleetRo2Id,
        ro_revision_id: fleetRev2Id,
        decision: 'APPROVED',
        fleet_po_number: '=CMD("calc")',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
        confirm_over_cap: true,
      },
    });
    // Wait: =CMD("calc") does not match ^SFS-\d{4}$, so update policy regex null for CSV formula test or use SFS PO & test formula in RO3
    expect(overCapConfirmed.statusCode).toBe(422);

    const overCapOk = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: fleetRo2Id,
        ro_revision_id: fleetRev2Id,
        decision: 'APPROVED',
        fleet_po_number: 'SFS-2002',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
        confirm_over_cap: true,
      },
    });
    expect(overCapOk.statusCode).toBe(200);
    expect(overCapOk.json().fleet_po_authorization.exceeded_auto_approve_cap).toBe(true);

    // 6. Decline RO3 cleanly
    const declineRes = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${issuedToken}/approvals`,
      payload: {
        ro_id: fleetRo3Id,
        ro_revision_id: fleetRev3Id,
        decision: 'DECLINED',
        authorizer_name: 'Marcus Hauler',
        authorizer_contact: '+14155550111',
      },
    });
    expect(declineRes.statusCode).toBe(200);
    expect(declineRes.json().decision).toBe('DECLINED');
  });

  it('preserves retail ar_due_date = null while assigning Fleet Net-45 ar_due_date, neutralizes CSV formulas, enforces token scopes/revocation, and isolates Shop B & om_portal', async () => {
    // Finalize Fleet RO 1 -> ar_due_date set ~45 days out
    const finFleet = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${fleetRo1Id}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 49500 },
    });
    expect(finFleet.statusCode).toBe(201);
    expect(finFleet.json().invoice.ar_due_date).toBeTruthy();

    // Inject formula trigger into RO1 fleet_po_number to test CSV neutralization on statement export
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(`UPDATE repair_orders SET fleet_po_number = '=SUM(A1:A2)' WHERE id = $1`, [
        fleetRo1Id,
      ]);
    });

    // Finalize Retail RO -> ar_due_date MUST remain null even though 0009 defaulted net_terms_days=30
    const finRetail = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${retailRoId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 31010 },
    });
    expect(finRetail.statusCode).toBe(201);
    expect(finRetail.json().invoice.ar_due_date).toBeNull();

    // Consolidated CSV (staff & public) neutralizes '=SUM(A1:A2)' with leading apostrophe
    const staffCsv = await app.inject({
      method: 'GET',
      url: `/v1/fleet/accounts/${fleetCustomerId}/consolidated-statement?format=csv`,
      headers: { cookie: bookkeeperCookie },
    });
    expect(staffCsv.statusCode).toBe(200);
    expect(staffCsv.body).toContain("'=SUM(A1:A2)");

    const pubCsv = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${issuedToken}/statement.csv`,
    });
    expect(pubCsv.statusCode).toBe(200);
    expect(pubCsv.body).toContain("'=SUM(A1:A2)");

    const pubDot = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${issuedToken}/dot-compliance`,
    });
    expect(pubDot.statusCode).toBe(200);
    expect(FleetDotComplianceSummaryDtoSchema.parse(pubDot.json()).summary.compliant_count).toBe(1);

    // Mint a restricted read-only token without billing/DOT scopes
    const restrictedMint = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetCustomerId}/portal-tokens`,
      headers: { cookie: advisorCookie },
      payload: {
        label: 'Restricted View',
        can_approve_estimates: false,
        can_view_statements: false,
        can_view_dot_compliance: false,
      },
    });
    expect(restrictedMint.statusCode).toBe(201);
    const restrictedToken = restrictedMint.json().raw_token as string;

    const rSnap = await app.inject({ method: 'GET', url: `/v1/public/fleet/${restrictedToken}` });
    expect(rSnap.statusCode).toBe(200);
    expect(rSnap.json().statement).toBeNull();

    const rCsv = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${restrictedToken}/statement.csv`,
    });
    expect(rCsv.statusCode).toBe(403);

    const rDot = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${restrictedToken}/dot-compliance`,
    });
    expect(rDot.statusCode).toBe(403);

    const rApprove = await app.inject({
      method: 'POST',
      url: `/v1/public/fleet/${restrictedToken}/approvals`,
      payload: {
        ro_id: fleetRo2Id,
        ro_revision_id: fleetRev2Id,
        decision: 'DECLINED',
        authorizer_name: 'Marcus',
        authorizer_contact: '+1',
      },
    });
    expect(rApprove.statusCode).toBe(403);

    // Revoke token -> public access becomes 404
    const revTok = await app.inject({
      method: 'DELETE',
      url: `/v1/fleet/portal-tokens/${issuedTokenId}`,
      headers: { cookie: advisorCookie },
    });
    expect(revTok.statusCode).toBe(200);

    const afterRevoke = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${issuedToken}`,
    });
    expect(afterRevoke.statusCode).toBe(404);

    // Expired token -> resolve_fleet_portal_token returns 0 rows -> 404
    const expTokenRaw = 'expired-fleet-token-test';
    const expHash = createHash('sha256').update(expTokenRaw).digest();
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO fleet_portal_tokens (shop_id, customer_id, token_hash, label, expires_at)
         VALUES ($1, $2, $3, 'Expired Test', now() - interval '1 hour')`,
        [seed.shopAId, fleetCustomerId, expHash],
      );
    });
    const expRes = await app.inject({ method: 'GET', url: `/v1/public/fleet/${expTokenRaw}` });
    expect(expRes.statusCode).toBe(404);

    // Cross-tenant Shop B cannot see Shop A fleet account
    const shopBDetail = await app.inject({
      method: 'GET',
      url: `/v1/fleet/accounts/${fleetCustomerId}`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBDetail.statusCode).toBe(404);

    // Direct om_portal SQL on all 4 V1.20 tables fails with 42501
    for (const table of [
      'fleet_account_policies',
      'fleet_vehicle_pm_rules',
      'fleet_portal_tokens',
      'fleet_po_authorizations',
    ] as const) {
      await expect(portalPool.query(`SELECT count(*) FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
