import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  KioskDropoffDtoSchema,
  KioskLoanersShuttleSummaryDtoSchema,
  LoanerAgreementDtoSchema,
  LoanerVehicleDtoSchema,
  PublicKioskReceiptDtoSchema,
  PublicKioskShopInfoDtoSchema,
  ShuttleRequestDtoSchema,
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

const SAFE_SIG_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60" width="240" height="60"><path d="M 10 40 L 80 20 L 140 45" fill="none" stroke="#111827" stroke-width="2"/></svg>';

describe('OpenMechanic V1.22 After-Hours Kiosk, Loaner Fleet & Shuttle Dispatch', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let advisorCookie = '';
  let techCookie = '';
  let tech2Cookie = '';
  let shopBCookie = '';
  let techUserId = '';
  let shopBUserId = '';
  let shopASlug = '';
  let shopBSlug = '';

  let dropoffId = '';
  let cancelledDropoffId = '';
  let customerId = '';
  let loanerVehicleId = '';
  let expiredLoanerVehicleId = '';
  let agreementId = '';
  let shuttleId = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v122-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v122-'));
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

    const tech2Id = randomUUID();
    const passHash = hashPasswordScrypt('demo1234');
    await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (client) => {
      shopASlug = 'novato-motors-kiosk';
      await client.query(
        `UPDATE shops
         SET public_slug = $2,
             after_hours_kiosk_enabled = true
         WHERE id = $1`,
        [seed.shopAId, shopASlug],
      );

      const techRes = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE shop_id = $1 AND email = 'tech@shopa.local'`,
        [seed.shopAId],
      );
      techUserId = techRes.rows[0]!.id;

      const roleRes = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'TECH' LIMIT 1`,
      );
      await client.query(
        `INSERT INTO users (id, organization_id, shop_id, email, password_hash, full_name, is_active)
         VALUES ($1, $2, $3, 'tech2-v122@shopa.local', $4, 'Second Tech', true)`,
        [tech2Id, seed.orgAId, seed.shopAId, passHash],
      );
      await client.query(
        `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [seed.shopAId, tech2Id, roleRes.rows[0]!.id],
      );
    });

    await withTenantTx(adminPool, seed.shopBId, seed.multiShopOwnerId, async (client) => {
      shopBSlug = 'hudson-valley-kiosk';
      await client.query(
        `UPDATE shops
         SET public_slug = $2,
             after_hours_kiosk_enabled = true
         WHERE id = $1`,
        [seed.shopBId, shopBSlug],
      );
      shopBUserId = seed.multiShopOwnerId;
      // Add an extra Shop B-only user for driver cross-tenant check
      const bOnlyId = randomUUID();
      const roleRes = await client.query<{ id: string }>(
        `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'TECH' LIMIT 1`,
      );
      await client.query(
        `INSERT INTO users (id, organization_id, shop_id, email, password_hash, full_name, is_active)
         VALUES ($1, $2, $3, 'tech-b-v122@shopb.local', $4, 'Shop B Driver', true)`,
        [bOnlyId, seed.orgAId, seed.shopBId, passHash],
      );
      await client.query(
        `INSERT INTO user_shop_roles (shop_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [seed.shopBId, bOnlyId, roleRes.rows[0]!.id],
      );
      shopBUserId = bOnlyId;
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
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);
    tech2Cookie = await loginAs('tech2-v122@shopa.local', 'demo1234', seed.shopAId);
    shopBCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopBId);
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

  it('enforces public kiosk SVG XSS firewall, raster photo allowlist, 64KB limit, and 429 rate limit without leaking PII', async () => {
    const infoRes = await app.inject({
      method: 'GET',
      url: `/v1/public/kiosk/${shopASlug}`,
    });
    expect(infoRes.statusCode).toBe(200);
    PublicKioskShopInfoDtoSchema.parse(infoRes.json().shop);

    const notFound = await app.inject({
      method: 'GET',
      url: '/v1/public/kiosk/unknown-nonexistent-shop-xyz',
    });
    expect(notFound.statusCode).toBe(404);

    const basePayload = {
      customer_name: 'Cher',
      customer_phone: '415-555-0911',
      vehicle_year: 2021,
      vehicle_make: 'Subaru',
      vehicle_model: 'Outback',
      vin: '4S4BTAFC5M3000001',
      odometer: 41200,
      concern_summary: 'Brake squeal in reverse',
      walkaround_photos: [
        { label: 'Front Bumper', url_or_key: 'data:image/png;base64,iVBORw0KGgo=' },
      ],
      signature_svg: SAFE_SIG_SVG,
      authorized_diag_cents: 15000,
      authorization_accepted: true,
      dropoff_locker_number: 'LOCKER-3',
    };

    // Reject unsafe SVG vectors (Gate 1 #1)
    for (const evilSvg of [
      '<svg onload="alert(1)"><path d="M0 0"/></svg>',
      '<svg><path d="M0 0"/><script>alert(1)</script></svg>',
      '<svg>&#x6f;nload="alert(1)"</svg>',
      '<?xml version="1.0"?><svg><path d="M0 0"/></svg>',
      '<svg><style>body{}</style></svg>',
      '<!DOCTYPE svg><svg><path d="M0 0"/></svg>',
      '<svg><foreignObject><div>xss</div></foreignObject></svg>',
    ]) {
      const badSvgRes = await app.inject({
        method: 'POST',
        url: `/v1/public/kiosk/${shopASlug}`,
        payload: { ...basePayload, signature_svg: evilSvg },
      });
      expect(badSvgRes.statusCode).toBe(400);
      expect(badSvgRes.json().code).toBe('UNSAFE_SIGNATURE_SVG');
    }

    // Reject unsafe photo URIs
    for (const evilUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'http://insecure.example.com/photo.jpg',
    ]) {
      const badPhoto = await app.inject({
        method: 'POST',
        url: `/v1/public/kiosk/${shopASlug}`,
        payload: {
          ...basePayload,
          walkaround_photos: [{ label: 'Bad', url_or_key: evilUrl }],
        },
      });
      expect(badPhoto.statusCode).toBe(400);
    }

    // Valid kiosk submission -> 201 receipt with zero PII leak
    const okRes = await app.inject({
      method: 'POST',
      url: `/v1/public/kiosk/${shopASlug}`,
      payload: basePayload,
    });
    expect(okRes.statusCode).toBe(201);
    const receipt = PublicKioskReceiptDtoSchema.parse(okRes.json().receipt);
    dropoffId = receipt.id;
    expect(receipt.key_tag_code).toMatch(/^KD-/);
    expect(okRes.body).not.toContain('415-555-0911');
    expect(okRes.body).not.toContain('unit_cost_cents');

    // Submit a second dropoff that will be CANCELLED
    const cancelRes = await app.inject({
      method: 'POST',
      url: `/v1/public/kiosk/${shopASlug}`,
      payload: {
        ...basePayload,
        customer_name: 'Pat Cancelled',
        customer_phone: '415-555-0912',
      },
    });
    expect(cancelRes.statusCode).toBe(201);
    cancelledDropoffId = cancelRes.json().receipt.id as string;

    // Enforce 64KB bodyLimit on public kiosk submission
    const hugeRes = await app.inject({
      method: 'POST',
      url: `/v1/public/kiosk/${shopASlug}`,
      payload: {
        ...basePayload,
        walkaround_notes: 'x'.repeat(70_000),
      },
    });
    expect(hugeRes.statusCode).toBe(413);

    // Rate limit enforcement (15 allowed, 16th returns 429 KIOSK_RATE_LIMITED) on Shop B slug
    for (let i = 0; i < 15; i++) {
      const r = await app.inject({
        method: 'POST',
        url: `/v1/public/kiosk/${shopBSlug}`,
        payload: {
          ...basePayload,
          customer_name: `Rate Limit ${i}`,
          customer_phone: `41555510${String(i).padStart(2, '0')}`,
        },
      });
      expect(r.statusCode).toBe(201);
    }
    const blocked429 = await app.inject({
      method: 'POST',
      url: `/v1/public/kiosk/${shopBSlug}`,
      payload: basePayload,
    });
    expect(blocked429.statusCode).toBe(429);
    expect(blocked429.json().code).toBe('KIOSK_RATE_LIMITED');
  });

  it('converts kiosk dropoffs atomically into INTAKE ROs with single-name safety and enforces loaner compliance, mutex & BigInt return fees', async () => {
    // TECH cannot mutate kiosk dropoffs
    const techPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/kiosk/dropoffs/${dropoffId}/status`,
      headers: { cookie: techCookie },
      payload: { status: 'CHECKED_IN' },
    });
    expect(techPatch.statusCode).toBe(403);

    const techConv = await app.inject({
      method: 'POST',
      url: `/v1/kiosk/dropoffs/${dropoffId}/convert-to-ro`,
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(techConv.statusCode).toBe(403);

    // Advisor checks in keys and converts dropoff (single-token name 'Cher' defaults last_name='-')
    const checkIn = await app.inject({
      method: 'PATCH',
      url: `/v1/kiosk/dropoffs/${dropoffId}/status`,
      headers: { cookie: advisorCookie },
      payload: { status: 'CHECKED_IN', dropoff_locker_number: 'LOCKER-3B' },
    });
    expect(checkIn.statusCode).toBe(200);
    KioskDropoffDtoSchema.parse(checkIn.json().dropoff);

    const convRes = await app.inject({
      method: 'POST',
      url: `/v1/kiosk/dropoffs/${dropoffId}/convert-to-ro`,
      headers: { cookie: advisorCookie },
      payload: { bay_label: 'Bay 2' },
    });
    expect(convRes.statusCode).toBe(201);
    customerId = convRes.json().customer_id as string;
    const convertedRoId = convRes.json().ro_id as string;
    expect(convRes.json().dropoff.status).toBe('CONVERTED_TO_RO');

    // Duplicate convert -> 409 KIOSK_ALREADY_CONVERTED
    const convDup = await app.inject({
      method: 'POST',
      url: `/v1/kiosk/dropoffs/${dropoffId}/convert-to-ro`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(convDup.statusCode).toBe(409);
    expect(convDup.json().code).toBe('KIOSK_ALREADY_CONVERTED');

    // Cancel second dropoff -> cannot convert (422)
    await app.inject({
      method: 'PATCH',
      url: `/v1/kiosk/dropoffs/${cancelledDropoffId}/status`,
      headers: { cookie: advisorCookie },
      payload: { status: 'CANCELLED' },
    });
    const convCancelled = await app.inject({
      method: 'POST',
      url: `/v1/kiosk/dropoffs/${cancelledDropoffId}/convert-to-ro`,
      headers: { cookie: advisorCookie },
      payload: {},
    });
    expect(convCancelled.statusCode).toBe(422);

    // Loaner Vehicles CRUD + Duplicate unit 409 + Compliance checks
    const vehCreate = await app.inject({
      method: 'POST',
      url: '/v1/loaners/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        unit_number: 'LNR-99',
        year: 2024,
        make: 'Toyota',
        model: 'Corolla',
        license_plate: 'LOAN99',
        plate_state: 'CA',
        current_odometer: 12000,
        fuel_level_pct: 100,
        daily_rate_cents: 5000,
        included_miles_per_day: 100,
        excess_mile_rate_cents: 50,
        fuel_full_tank_fee_cents: 8000,
        late_daily_fee_cents: 4500,
        insurance_expires_date: '2030-12-31',
        registration_expires_date: '2030-12-31',
      },
    });
    expect(vehCreate.statusCode).toBe(201);
    loanerVehicleId = LoanerVehicleDtoSchema.parse(vehCreate.json().vehicle).id;

    const vehDup = await app.inject({
      method: 'POST',
      url: '/v1/loaners/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        unit_number: 'LNR-99',
        year: 2024,
        make: 'Toyota',
        model: 'Corolla',
        license_plate: 'LOAN99',
        insurance_expires_date: '2030-12-31',
        registration_expires_date: '2030-12-31',
      },
    });
    expect(vehDup.statusCode).toBe(409);

    const expVehCreate = await app.inject({
      method: 'POST',
      url: '/v1/loaners/vehicles',
      headers: { cookie: advisorCookie },
      payload: {
        unit_number: 'LNR-EXP',
        year: 2023,
        make: 'Honda',
        model: 'Civic',
        license_plate: 'EXP01',
        insurance_expires_date: '2020-01-01',
        registration_expires_date: '2030-12-31',
      },
    });
    expect(expVehCreate.statusCode).toBe(201);
    expiredLoanerVehicleId = expVehCreate.json().vehicle.id as string;
    expect(expVehCreate.json().vehicle.compliance_status).toBe('EXPIRED');

    // Checkout validation: due_back_at < checked_out_at -> 400
    const badDue = await app.inject({
      method: 'POST',
      url: '/v1/loaners/agreements',
      headers: { cookie: advisorCookie },
      payload: {
        loaner_vehicle_id: loanerVehicleId,
        ro_id: convertedRoId,
        customer_id: customerId,
        driver_license_number: 'D1234567',
        driver_license_state: 'CA',
        driver_license_expires_date: '2030-01-01',
        customer_insurance_carrier: 'GEICO',
        customer_insurance_policy_no: 'POL-999',
        customer_insurance_expires_date: '2030-01-01',
        checked_out_at: '2026-12-05T10:00:00Z',
        due_back_at: '2026-12-04T10:00:00Z',
        signature_svg: SAFE_SIG_SVG,
      },
    });
    expect(badDue.statusCode).toBe(400);

    // Expired DL -> 422 DRIVER_CREDENTIALS_EXPIRED
    const expDl = await app.inject({
      method: 'POST',
      url: '/v1/loaners/agreements',
      headers: { cookie: advisorCookie },
      payload: {
        loaner_vehicle_id: loanerVehicleId,
        customer_id: customerId,
        driver_license_number: 'D1234567',
        driver_license_state: 'CA',
        driver_license_expires_date: '2020-01-01',
        customer_insurance_carrier: 'GEICO',
        customer_insurance_policy_no: 'POL-999',
        customer_insurance_expires_date: '2030-01-01',
        due_back_at: '2026-12-10T10:00:00Z',
      },
    });
    expect(expDl.statusCode).toBe(422);
    expect(expDl.json().code).toBe('DRIVER_CREDENTIALS_EXPIRED');

    // Expired shop loaner compliance -> 422 LOANER_COMPLIANCE_EXPIRED
    const expShop = await app.inject({
      method: 'POST',
      url: '/v1/loaners/agreements',
      headers: { cookie: advisorCookie },
      payload: {
        loaner_vehicle_id: expiredLoanerVehicleId,
        customer_id: customerId,
        driver_license_number: 'D1234567',
        driver_license_state: 'CA',
        driver_license_expires_date: '2030-01-01',
        customer_insurance_carrier: 'GEICO',
        customer_insurance_policy_no: 'POL-999',
        customer_insurance_expires_date: '2030-01-01',
        due_back_at: '2026-12-10T10:00:00Z',
      },
    });
    expect(expShop.statusCode).toBe(422);
    expect(expShop.json().code).toBe('LOANER_COMPLIANCE_EXPIRED');

    // Valid checkout -> 201 ACTIVE agreement + CHECKED_OUT vehicle
    const checkout = await app.inject({
      method: 'POST',
      url: '/v1/loaners/agreements',
      headers: { cookie: advisorCookie },
      payload: {
        loaner_vehicle_id: loanerVehicleId,
        ro_id: convertedRoId,
        customer_id: customerId,
        driver_license_number: 'D1234567',
        driver_license_state: 'CA',
        driver_license_expires_date: '2030-01-01',
        customer_insurance_carrier: 'GEICO',
        customer_insurance_policy_no: 'POL-999',
        customer_insurance_expires_date: '2030-01-01',
        checked_out_at: '2026-12-01T10:00:00Z',
        due_back_at: '2026-12-02T10:00:00Z',
        signature_svg: SAFE_SIG_SVG,
      },
    });
    expect(checkout.statusCode).toBe(201);
    const agr = LoanerAgreementDtoSchema.parse(checkout.json().agreement);
    agreementId = agr.id;
    expect(checkout.json().vehicle.status).toBe('CHECKED_OUT');

    // Double checkout blocked with 409 LOANER_NOT_AVAILABLE
    const doubleCheckout = await app.inject({
      method: 'POST',
      url: '/v1/loaners/agreements',
      headers: { cookie: advisorCookie },
      payload: {
        loaner_vehicle_id: loanerVehicleId,
        customer_id: customerId,
        driver_license_number: 'D999999',
        driver_license_state: 'CA',
        driver_license_expires_date: '2030-01-01',
        customer_insurance_carrier: 'GEICO',
        customer_insurance_policy_no: 'POL-999',
        customer_insurance_expires_date: '2030-01-01',
        due_back_at: '2026-12-10T10:00:00Z',
      },
    });
    expect(doubleCheckout.statusCode).toBe(409);
    expect(doubleCheckout.json().code).toBe('LOANER_NOT_AVAILABLE');

    // Print payload check
    const printRes = await app.inject({
      method: 'GET',
      url: `/v1/loaners/agreements/${agreementId}/print-payload`,
      headers: { cookie: techCookie },
    });
    expect(printRes.statusCode).toBe(200);
    expect(printRes.json().contract.agreement.id).toBe(agreementId);

    // Return with excess miles + fuel deficit + late fee (1 day out, 1 day late, 150 miles -> 50 excess * $0.50 = $25, 25% fuel deficit * $80 = $20)
    const retRes = await app.inject({
      method: 'POST',
      url: `/v1/loaners/agreements/${agreementId}/return`,
      headers: { cookie: advisorCookie },
      payload: {
        odometer_in: 12150,
        fuel_in_pct: 75,
        returned_at: '2026-12-03T10:00:00Z',
        damage_fee_cents: 1000,
      },
    });
    expect(retRes.statusCode).toBe(200);
    expect(retRes.json().agreement.status).toBe('RETURNED');
    expect(retRes.json().vehicle.status).toBe('AVAILABLE');
    expect(retRes.json().return_summary).toMatchObject({
      days_out: 2,
      late_days: 1,
      miles_driven: 150,
      included_miles: 200,
      excess_miles: 0,
      fuel_deficit_pct: 25,
      rental_charge_cents: 10000,
      fuel_fee_cents: 2000,
      late_fee_cents: 4500,
      damage_fee_cents: 1000,
      total_charge_cents: 17500,
    });
  });

  it('enforces shuttle driver shop membership, driver-owned status RBAC, hub summary, Shop B RLS, and om_portal 42501 isolation', async () => {
    // Reject Shop B user assigned as Shop A shuttle driver (422 INVALID_ASSIGNED_DRIVER)
    const badDriver = await app.inject({
      method: 'POST',
      url: '/v1/shuttle/requests',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        passenger_name: 'Cher',
        passenger_phone: '+14155550911',
        direction: 'DROP_OFF',
        pickup_address: 'Shop Service Drive',
        dropoff_address: '100 Market St, San Francisco, CA',
        scheduled_window_start: '2026-12-01T15:00:00Z',
        scheduled_window_end: '2026-12-01T15:45:00Z',
        assigned_driver_user_id: shopBUserId,
      },
    });
    expect(badDriver.statusCode).toBe(422);
    expect(badDriver.json().code).toBe('INVALID_ASSIGNED_DRIVER');

    // Assign to Shop A TECH
    const createShuttle = await app.inject({
      method: 'POST',
      url: '/v1/shuttle/requests',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: customerId,
        passenger_name: 'Cher',
        passenger_phone: '+14155550911',
        direction: 'DROP_OFF',
        pickup_address: 'Shop Service Drive',
        dropoff_address: '100 Market St, San Francisco, CA',
        scheduled_window_start: '2026-12-01T15:00:00Z',
        scheduled_window_end: '2026-12-01T15:45:00Z',
        assigned_driver_user_id: techUserId,
      },
    });
    expect(createShuttle.statusCode).toBe(201);
    const shuttleDto = ShuttleRequestDtoSchema.parse(createShuttle.json().request);
    shuttleId = shuttleDto.id;
    expect(shuttleDto.status).toBe('ASSIGNED');

    // Unassigned second TECH gets 403 FORBIDDEN
    const unassignedTech = await app.inject({
      method: 'PATCH',
      url: `/v1/shuttle/requests/${shuttleId}/status`,
      headers: { cookie: tech2Cookie },
      payload: { status: 'EN_ROUTE' },
    });
    expect(unassignedTech.statusCode).toBe(403);

    // Assigned TECH cannot CANCEL, but CAN advance EN_ROUTE -> COMPLETED
    const driverCancel = await app.inject({
      method: 'PATCH',
      url: `/v1/shuttle/requests/${shuttleId}/status`,
      headers: { cookie: techCookie },
      payload: { status: 'CANCELLED' },
    });
    expect(driverCancel.statusCode).toBe(403);

    const enRoute = await app.inject({
      method: 'PATCH',
      url: `/v1/shuttle/requests/${shuttleId}/status`,
      headers: { cookie: techCookie },
      payload: { status: 'EN_ROUTE' },
    });
    expect(enRoute.statusCode).toBe(200);
    expect(enRoute.json().request.status).toBe('EN_ROUTE');

    const completed = await app.inject({
      method: 'PATCH',
      url: `/v1/shuttle/requests/${shuttleId}/status`,
      headers: { cookie: techCookie },
      payload: { status: 'COMPLETED' },
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().request.status).toBe('COMPLETED');

    // Hub KPI Summary
    const sumRes = await app.inject({
      method: 'GET',
      url: '/v1/kiosk-loaners-shuttle/summary',
      headers: { cookie: techCookie },
    });
    expect(sumRes.statusCode).toBe(200);
    KioskLoanersShuttleSummaryDtoSchema.parse(sumRes.json().summary);

    // Shop B RLS isolation: Shop B sees 0 Shop A loaners / agreements / shuttles
    const shopBVeh = await app.inject({
      method: 'GET',
      url: '/v1/loaners/vehicles',
      headers: { cookie: shopBCookie },
    });
    expect(shopBVeh.statusCode).toBe(200);
    expect(shopBVeh.json().vehicles.length).toBe(0);

    const shopBAgrPrint = await app.inject({
      method: 'GET',
      url: `/v1/loaners/agreements/${agreementId}/print-payload`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBAgrPrint.statusCode).toBe(404);

    // om_portal receives 42501 across all 4 new V1.22 tables
    for (const table of [
      'kiosk_dropoffs',
      'loaner_vehicles',
      'loaner_agreements',
      'shuttle_requests',
    ] as const) {
      await expect(portalPool.query(`SELECT count(*) FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
