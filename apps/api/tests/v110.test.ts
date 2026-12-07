import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  FORBIDDEN_PUBLIC_KEYS,
  NhtsaVehicleProvider,
  PublicShopDetailDTOSchema,
  PublicUnsubscribeStatusDTOSchema,
  SchedulerWorkspaceResponseSchema,
} from '@openmechanic/contracts';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedTwoShops,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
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

function collectObjectKeys(val: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(val)) {
    for (const item of val) collectObjectKeys(item, out);
  } else if (val !== null && typeof val === 'object') {
    for (const [k, child] of Object.entries(val)) {
      out.add(k);
      collectObjectKeys(child, out);
    }
  }
  return out;
}

function futureUtcDateKey(daysFromNow: number): string {
  const d = new Date(Date.now() + daysFromNow * 86400_000);
  // Pick next weekday if Sat/Sun so default shop business hours are non-null
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

describe('OpenMechanic V1.10 Scheduler, Promotions, Marketing Campaigns & TCPA Compliance', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let ownerCookie = '';
  let advisorCookie = '';
  let techCookie = '';
  let shopBCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v110-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v110-'));
    const port = await getEphemeralPort();

    execFileSync(
      resolvePgBin('initdb'),
      ['-D', dataDir, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'],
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

    const nhtsaStub = Object.assign(new NhtsaVehicleProvider(), {
      decodeVin: async (vin: string) => ({
        providerId: 'nhtsa-stub',
        vin,
        vinCheckDigitValid: true,
        decoded: true,
        year: 2022,
        make: 'HONDA',
        model: 'CIVIC',
        trim: 'EX',
        engine: '2.0L I4',
        transmission: 'CVT',
        drivetrain: 'FWD',
        gvwr: null,
        rawPayload: null,
      }),
      getSafetyAlerts: async () => ({
        recalls: [],
        tsbSummaries: [],
        vinSpecificRecallVerified: true,
        degraded: false,
      }),
    });

    const config = loadConfig({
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
      nhtsaProvider: nhtsaStub,
    });
    app = built.app;

    const [loginOwner, loginAdv, loginTech, loginB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'owner@multishop.local', password: 'demo1234' },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { email: 'advisor@shopa.local', password: 'demo1234' },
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
    expect(loginAdv.statusCode).toBe(200);
    expect(loginTech.statusCode).toBe(200);
    expect(loginB.statusCode).toBe(200);

    ownerCookie = extractSetCookie(loginOwner.headers);
    advisorCookie = extractSetCookie(loginAdv.headers);
    techCookie = extractSetCookie(loginTech.headers);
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

  it('manages shop hours, holiday exceptions, tech shifts/lunches/PTO, and enforces live driver slot & booking checks', async () => {
    // 1. Workspace load + role guards
    const wsRes = await app.inject({
      method: 'GET',
      url: '/v1/scheduler/workspace?days=7',
      headers: { cookie: ownerCookie },
    });
    expect(wsRes.statusCode).toBe(200);
    const ws = SchedulerWorkspaceResponseSchema.parse(wsRes.json());
    expect(ws.capacity_7d.length).toBe(7);
    expect(ws.team_schedules.length).toBeGreaterThanOrEqual(2);

    const techMember = ws.team_schedules.find((m) => m.user_id === seed.techAId);
    expect(techMember).toBeTruthy();

    const techBhBlock = await app.inject({
      method: 'PUT',
      url: '/v1/scheduler/business-hours',
      headers: { cookie: techCookie },
      payload: { business_hours: { ...ws.business_hours, mon: '09:00-18:00' } },
    });
    expect(techBhBlock.statusCode).toBe(403);

    // 2. Create CLOSED holiday exception on a weekday +3 days out
    const closedDate = futureUtcDateKey(3);
    const closedExcRes = await app.inject({
      method: 'POST',
      url: '/v1/scheduler/exceptions',
      headers: { cookie: ownerCookie },
      payload: {
        exception_date: closedDate,
        exception_type: 'CLOSED',
        label: 'Shop Training Closure',
        notes: 'All-hands calibration training',
      },
    });
    expect(closedExcRes.statusCode).toBe(201);
    const closedExcId = closedExcRes.json().exception.id as string;

    // Public driver shop detail reflects upcoming closure and excludes closedDate slots
    const pubDetailRes = await app.inject({
      method: 'GET',
      url: '/v1/public/drivers/shops/genuine-motors',
    });
    expect(pubDetailRes.statusCode).toBe(200);
    const pubDetail = PublicShopDetailDTOSchema.parse(pubDetailRes.json());
    expect(pubDetail.upcoming_closures.some((c) => c.exception_date === closedDate)).toBe(true);
    expect(pubDetail.slots.some((s) => s.start_iso.startsWith(closedDate))).toBe(false);

    // Booking on closedDate fails fail-closed with 409 SLOT_UNAVAILABLE
    const closedBookRes = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Holiday',
        last_name: 'Tester',
        phone_e164: '+14155550911',
        year: 2021,
        make: 'Honda',
        model: 'Accord',
        concern_summary: 'Brake check on holiday',
        scheduled_start: `${closedDate}T18:00:00.000Z`,
        scheduled_end: `${closedDate}T19:30:00.000Z`,
      },
    });
    expect(closedBookRes.statusCode).toBe(409);
    expect(closedBookRes.json().code).toBe('SLOT_UNAVAILABLE');

    // Delete exception cleans up cleanly
    const delExcRes = await app.inject({
      method: 'DELETE',
      url: `/v1/scheduler/exceptions/${closedExcId}`,
      headers: { cookie: ownerCookie },
    });
    expect(delExcRes.statusCode).toBe(200);

    // 3. Employee weekly shift with lunch break blocks booking preferred tech during lunch
    const openDate = futureUtcDateKey(5);
    const openDow = new Date(`${openDate}T12:00:00Z`).getUTCDay();
    const putShiftRes = await app.inject({
      method: 'PUT',
      url: `/v1/scheduler/employees/${seed.techAId}/weekly-schedule`,
      headers: { cookie: ownerCookie },
      payload: {
        days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
          day_of_week: dow,
          is_working: dow === openDow,
          shift_start_local: '08:00',
          shift_end_local: '17:00',
          lunch_start_local: '12:00',
          lunch_end_local: '13:00',
          primary_bay_label: 'Bay 1',
        })),
      },
    });
    expect(putShiftRes.statusCode).toBe(200);

    // Attempt to pass preferred_tech_user_id during lunch -> fail closed 422 TECH_ASSIGNMENT_SHOP_ONLY (no schedule oracle)
    const lunchBookRes = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Lunch',
        last_name: 'Conflict',
        phone_e164: '+14155550912',
        year: 2020,
        make: 'Toyota',
        model: 'Camry',
        concern_summary: 'Diagnostic check',
        scheduled_start: `${openDate}T20:00:00.000Z`,
        scheduled_end: `${openDate}T21:30:00.000Z`,
        preferred_tech_user_id: seed.techAId,
      },
    });
    expect(lunchBookRes.statusCode).toBe(422);
    expect(lunchBookRes.json().code).toBe('TECH_ASSIGNMENT_SHOP_ONLY');

    // 4. Employee time-off request & approval workflow + PTO blocking
    const ptoDate = futureUtcDateKey(8);
    const ptoReqRes = await app.inject({
      method: 'POST',
      url: '/v1/scheduler/time-off',
      headers: { cookie: techCookie },
      payload: {
        user_id: seed.techAId,
        start_date: ptoDate,
        end_date: ptoDate,
        time_off_type: 'VACATION',
        reason: 'Family trip',
      },
    });
    expect(ptoReqRes.statusCode).toBe(201);
    const ptoId = ptoReqRes.json().time_off.id as string;
    expect(ptoReqRes.json().time_off.status).toBe('PENDING');

    // Tech cannot self-approve
    const techApproveRes = await app.inject({
      method: 'PATCH',
      url: `/v1/scheduler/time-off/${ptoId}/review`,
      headers: { cookie: techCookie },
      payload: { status: 'APPROVED' },
    });
    expect(techApproveRes.statusCode).toBe(403);

    const ownerApproveRes = await app.inject({
      method: 'PATCH',
      url: `/v1/scheduler/time-off/${ptoId}/review`,
      headers: { cookie: ownerCookie },
      payload: { status: 'APPROVED', review_note: 'Approved by manager' },
    });
    expect(ownerApproveRes.statusCode).toBe(200);
    expect(ownerApproveRes.json().time_off.status).toBe('APPROVED');

    // Public booking attempting to target tech on PTO fails closed 422 TECH_ASSIGNMENT_SHOP_ONLY (no PTO oracle)
    const ptoBookRes = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Pto',
        last_name: 'Blocked',
        phone_e164: '+14155550913',
        year: 2021,
        make: 'Honda',
        model: 'Civic',
        concern_summary: 'Oil service',
        scheduled_start: `${ptoDate}T17:00:00.000Z`,
        scheduled_end: `${ptoDate}T18:30:00.000Z`,
        preferred_tech_user_id: seed.techAId,
      },
    });
    expect(ptoBookRes.statusCode).toBe(422);
    expect(ptoBookRes.json().code).toBe('TECH_ASSIGNMENT_SHOP_ONLY');

    // Public storefront emits empty available_tech_user_ids even with lunch/PTO configured
    const afterPtoPublicRes = await app.inject({
      method: 'GET',
      url: '/v1/public/drivers/shops/genuine-motors',
    });
    expect(afterPtoPublicRes.statusCode).toBe(200);
    const afterPtoDetail = PublicShopDetailDTOSchema.parse(afterPtoPublicRes.json());
    expect(afterPtoDetail.slots.every((s) => s.available_tech_user_ids.length === 0)).toBe(true);

    // Internal Counter scheduler workspace still reflects approved PTO
    const wsAfterPto = await app.inject({
      method: 'GET',
      url: '/v1/scheduler/workspace?days=14',
      headers: { cookie: ownerCookie },
    });
    expect(wsAfterPto.statusCode).toBe(200);
    expect(
      wsAfterPto.json().time_off_requests.some(
        (t: { id: string; status: string }) => t.id === ptoId && t.status === 'APPROVED',
      ),
    ).toBe(true);

    // Restore standard Mon-Fri shift for techAId without holiday/lunch issues on other days
    await app.inject({
      method: 'PUT',
      url: `/v1/scheduler/employees/${seed.techAId}/weekly-schedule`,
      headers: { cookie: ownerCookie },
      payload: {
        days: [1, 2, 3, 4, 5].map((dow) => ({
          day_of_week: dow,
          is_working: true,
          shift_start_local: '08:00',
          shift_end_local: '17:00',
          lunch_start_local: '12:00',
          lunch_end_local: '13:00',
          primary_bay_label: 'Bay 1',
        })),
      },
    });
  });

  it('enforces unbundled TCPA consent on booking/intake and supports promo coupons + idempotent RO promo redemption', async () => {
    // 1. Create promo coupon & verify duplicate code returns 409
    const promoRes = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/promos',
      headers: { cookie: ownerCookie },
      payload: {
        code: 'save20v110',
        title: '$20 Off Labor',
        description: 'Save $20 on qualifying labor over $100',
        discount_type: 'FIXED_CENTS',
        discount_value: 2000,
        min_ro_subtotal_cents: 10000,
        applies_to_scope: 'LABOR_ONLY',
        show_on_storefront: true,
      },
    });
    expect(promoRes.statusCode).toBe(201);
    const promo = promoRes.json().promo;
    expect(promo.code).toBe('SAVE20V110');

    const dupPromoRes = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/promos',
      headers: { cookie: ownerCookie },
      payload: {
        code: 'SAVE20V110',
        title: 'Duplicate',
        discount_type: 'FIXED_CENTS',
        discount_value: 1000,
      },
    });
    expect(dupPromoRes.statusCode).toBe(409);
    expect(dupPromoRes.json().code).toBe('PROMO_CODE_EXISTS');

    // Public shop detail lists SAVE20V110 with formatted discount_badge
    const pubRes = await app.inject({
      method: 'GET',
      url: '/v1/public/drivers/shops/genuine-motors',
    });
    const pubDetail = PublicShopDetailDTOSchema.parse(pubRes.json());
    const special = pubDetail.specials.find((s) => s.code === 'SAVE20V110');
    expect(special).toBeTruthy();
    expect(special!.discount_badge).toBe('$20 OFF');

    // 2. Booking with promo_code + explicit marketing_sms_opt_in=false keeps marketing_sms_opt_in false
    const bookSlot = pubDetail.slots.find((s) => s.available);
    expect(bookSlot).toBeTruthy();
    const bookRes = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Clara',
        last_name: 'OptFirewall',
        phone_e164: '+14155550777',
        email: 'clara.optfirewall@example.com',
        year: 2022,
        make: 'Honda',
        model: 'Civic',
        concern_summary: 'Brake pad inspection',
        scheduled_start: bookSlot!.start_iso,
        scheduled_end: bookSlot!.end_iso,
        promo_code: 'save20v110',
        marketing_sms_opt_in: false,
        marketing_email_opt_in: true,
      },
    });
    expect(bookRes.statusCode).toBe(201);
    const bookedAppt = bookRes.json().appointment;
    expect(bookedAppt.promo_code).toBe('SAVE20V110');

    const custCheck = await adminPool.query<{
      sms_opt_in: boolean;
      marketing_sms_opt_in: boolean;
      marketing_email_opt_in: boolean;
    }>(
      `SELECT sms_opt_in, marketing_sms_opt_in, marketing_email_opt_in
       FROM customers WHERE shop_id = $1 AND lower(email) = 'clara.optfirewall@example.com'`,
      [seed.shopAId],
    );
    expect(custCheck.rows[0]?.sms_opt_in).toBe(true);
    expect(custCheck.rows[0]?.marketing_sms_opt_in).toBe(false);
    expect(custCheck.rows[0]?.marketing_email_opt_in).toBe(true);

    // Check-in booked appointment -> RO detail surfaces booked_promo_code
    const checkInRes = await app.inject({
      method: 'POST',
      url: `/v1/appointments/${bookedAppt.id}/check-in`,
      headers: { cookie: advisorCookie },
      payload: { odometer_in: 41200 },
    });
    expect(checkInRes.statusCode).toBe(201);
    const checkedInRoId = checkInRes.json().repair_order.id as string;

    const roDetailBefore = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${checkedInRoId}`,
      headers: { cookie: advisorCookie },
    });
    expect(roDetailBefore.statusCode).toBe(200);
    expect(roDetailBefore.json().booked_promo_code).toBe('SAVE20V110');
    const jobId = roDetailBefore.json().jobs[0].id as string;

    // Add $150 labor line so SAVE20V110 minimum ($100) is satisfied
    const addLaborRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${checkedInRoId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: jobId,
        line_type: 'REPAIR_LABOR',
        description: 'Brake service labor',
        qty: 1,
        billed_hours: 1,
        labor_rate_cents: 15000,
      },
    });
    expect(addLaborRes.statusCode).toBe(201);
    const verAfterLabor = addLaborRes.json().ro.version as number;

    // Stale version fails with 409 VERSION_CONFLICT
    const stalePromoRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${checkedInRoId}/apply-promo`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'promo-idem-stale' },
      payload: { promo_code: 'SAVE20V110', expected_version: verAfterLabor - 1 },
    });
    expect(stalePromoRes.statusCode).toBe(409);
    expect(stalePromoRes.json().code).toBe('VERSION_CONFLICT');

    // Valid promo redemption succeeds and deducts 2000 cents
    const applyPromoRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${checkedInRoId}/apply-promo`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'promo-idem-1' },
      payload: { promo_code: 'SAVE20V110', expected_version: verAfterLabor },
    });
    expect(applyPromoRes.statusCode).toBe(200);
    const applied = applyPromoRes.json();
    expect(applied.promo_coupon_id).toBe(promo.id);
    expect(applied.promo_discount_cents).toBe(2000);
    expect(applied.financials.discount_cents).toBe(2000);
    expect(applied.applied_promo?.code).toBe('SAVE20V110');

    // Replay same Idempotency-Key returns idempotent_replay without double-applying
    const replayRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${checkedInRoId}/apply-promo`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'promo-idem-1' },
      payload: { promo_code: 'SAVE20V110', expected_version: verAfterLabor },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().idempotent_replay).toBe(true);

    // Different Idempotency-Key fails with 409 PROMO_ALREADY_APPLIED
    const secondApplyRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${checkedInRoId}/apply-promo`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'promo-idem-2' },
      payload: { promo_code: 'SAVE20V110', expected_version: applied.ro.version },
    });
    expect(secondApplyRes.statusCode).toBe(409);
    expect(secondApplyRes.json().code).toBe('PROMO_ALREADY_APPLIED');
  });

  it('enforces TCPA quiet hours deferral & drain, 14-day cap, multi-customer Twilio STOP/START, Zero-PII unsubscribe & om_portal isolation', async () => {
    // 1. Configure Twilio integration for Shop A to test signed webhook STOP/START
    const twilioToken = 'local-twilio-webhook-test-token';
    const putTwilio = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/twilio',
      headers: { cookie: ownerCookie },
      payload: {
        is_active: true,
        credentials: {
          account_sid: 'AC_LOCAL_TEST_0001',
          auth_token: twilioToken,
          from_number: '+14155550100',
        },
      },
    });
    expect(putTwilio.statusCode).toBe(200);

    // 2. Create 3 distinct retail customers:
    // - custOptedIn: sms_opt_in=true, marketing_sms_opt_in=true (+14155558101)
    // - custTransOnly: sms_opt_in=true, marketing_sms_opt_in=false (+14155558202)
    // - custSharedPhone: sms_opt_in=true, marketing_sms_opt_in=true (+14155558202, shared phone!)
    const [c1Res, c2Res, c3Res] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/v1/customers',
        headers: { cookie: ownerCookie },
        payload: {
          first_name: 'Marcus',
          last_name: 'OptedIn',
          phone_e164: '+14155558101',
          email: 'marcus.optedin@example.com',
          sms_opt_in: true,
          marketing_sms_opt_in: true,
          marketing_email_opt_in: true,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/customers',
        headers: { cookie: ownerCookie },
        payload: {
          first_name: 'Nora',
          last_name: 'TransOnly',
          phone_e164: '+14155558202',
          email: 'nora.transonly@example.com',
          sms_opt_in: true,
          marketing_sms_opt_in: false,
          marketing_email_opt_in: false,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/v1/customers',
        headers: { cookie: ownerCookie },
        payload: {
          first_name: 'Sam',
          last_name: 'SharedPhone',
          phone_e164: '+14155558202',
          email: 'sam.shared@example.com',
          sms_opt_in: true,
          marketing_sms_opt_in: true,
          marketing_email_opt_in: true,
        },
      }),
    ]);
    expect(c1Res.statusCode).toBe(201);
    expect(c2Res.statusCode).toBe(201);
    expect(c3Res.statusCode).toBe(201);
    const c1 = c1Res.json().customer;
    const c2 = c2Res.json().customer;
    const c3 = c3Res.json().customer;

    // 3. Preview audience & create campaign
    const previewRes = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/preview-audience',
      headers: { cookie: ownerCookie },
      payload: {
        segment_type: 'ALL_OPTED_IN',
        channel: 'SMS',
        segment_filter_jsonb: {},
      },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json().opted_out_count).toBeGreaterThanOrEqual(1);
    expect(previewRes.json().reachable_count).toBeGreaterThanOrEqual(2);

    const campCreateRes = await app.inject({
      method: 'POST',
      url: '/v1/campaigns',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'Winter Brake Special SMS',
        channel: 'SMS',
        segment_type: 'ALL_OPTED_IN',
        message_body: 'Hi {{first_name}} at {{shop_name}}! Opt out: {{unsubscribe_url}}',
      },
    });
    expect(campCreateRes.statusCode).toBe(201);
    const campId = campCreateRes.json().campaign.id as string;

    // 4. Send during quiet hours (22:30 America/Los_Angeles -> 2026-12-01T06:30:00Z)
    const quietSendRes = await app.inject({
      method: 'POST',
      url: `/v1/campaigns/${campId}/send`,
      headers: { cookie: ownerCookie, 'idempotency-key': 'camp-send-quiet-1' },
      payload: { now_override_iso: '2026-12-01T06:30:00.000Z' },
    });
    expect(quietSendRes.statusCode).toBe(200);
    const quietPayload = quietSendRes.json();
    expect(quietPayload.campaign.status).toBe('SCHEDULED');
    expect(quietPayload.campaign.sent_count).toBe(0);

    const c1QuietDel = quietPayload.deliveries.find((d: { customer_id: string }) => d.customer_id === c1.id);
    const c2QuietDel = quietPayload.deliveries.find((d: { customer_id: string }) => d.customer_id === c2.id);
    expect(c1QuietDel?.status).toBe('DEFERRED_QUIET_HOURS');
    expect(c2QuietDel?.status).toBe('SKIPPED_OPT_OUT');

    // Replay returns idempotent_replay=true
    const replaySendRes = await app.inject({
      method: 'POST',
      url: `/v1/campaigns/${campId}/send`,
      headers: { cookie: ownerCookie, 'idempotency-key': 'camp-send-quiet-1' },
      payload: { now_override_iso: '2026-12-01T06:30:00.000Z' },
    });
    expect(replaySendRes.statusCode).toBe(200);
    expect(replaySendRes.json().idempotent_replay).toBe(true);

    // Drain still during quiet hours (23:00 PST -> 07:00Z) keeps rows deferred
    const drainQuietRes = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/drain-deferred',
      headers: { cookie: ownerCookie },
      payload: { now_override_iso: '2026-12-01T07:00:00.000Z' },
    });
    expect(drainQuietRes.statusCode).toBe(200);
    expect(drainQuietRes.json().sent_count).toBe(0);
    expect(drainQuietRes.json().deferred_count).toBeGreaterThanOrEqual(2);

    // Drain during legal window (10:00 PST -> 18:00Z) sends C1 & C3 cleanly and finalizes campaign
    const drainOpenRes = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/drain-deferred',
      headers: { cookie: ownerCookie },
      payload: { now_override_iso: '2026-12-01T18:00:00.000Z' },
    });
    expect(drainOpenRes.statusCode).toBe(200);
    expect(drainOpenRes.json().sent_count).toBeGreaterThanOrEqual(2);

    // Second campaign within 14 days hits frequency cap
    const camp2Res = await app.inject({
      method: 'POST',
      url: '/v1/campaigns',
      headers: { cookie: ownerCookie },
      payload: {
        name: 'Quick Followup Blast',
        channel: 'SMS',
        segment_type: 'ALL_OPTED_IN',
        message_body: 'Followup {{first_name}}',
      },
    });
    expect(camp2Res.statusCode).toBe(201);
    const camp2Id = camp2Res.json().campaign.id as string;

    const send2Res = await app.inject({
      method: 'POST',
      url: `/v1/campaigns/${camp2Id}/send`,
      headers: { cookie: ownerCookie, 'idempotency-key': 'camp-send-2' },
      payload: { now_override_iso: '2026-12-02T18:00:00.000Z' },
    });
    expect(send2Res.statusCode).toBe(200);
    const c1CapDel = send2Res.json().deliveries.find((d: { customer_id: string }) => d.customer_id === c1.id);
    expect(c1CapDel?.status).toBe('SKIPPED_FREQUENCY_CAP');

    // Sending an already SENT campaign fails with 409 CAMPAIGN_ALREADY_SENT
    const resendBlock = await app.inject({
      method: 'POST',
      url: `/v1/campaigns/${camp2Id}/send`,
      headers: { cookie: ownerCookie, 'idempotency-key': 'camp-send-2-retry' },
      payload: {},
    });
    expect(resendBlock.statusCode).toBe(409);
    expect(resendBlock.json().code).toBe('CAMPAIGN_ALREADY_SENT');

    // Campaigns ROI list returns expected structure
    const listCampRes = await app.inject({
      method: 'GET',
      url: '/v1/campaigns',
      headers: { cookie: ownerCookie },
    });
    expect(listCampRes.statusCode).toBe(200);
    expect(listCampRes.json().roi.sent_count).toBeGreaterThanOrEqual(2);

    // 5. Automation rule enable & run
    const putAuto = await app.inject({
      method: 'PUT',
      url: '/v1/campaigns/automations/OIL_SERVICE_DUE',
      headers: { cookie: ownerCookie },
      payload: {
        channel: 'SMS',
        is_enabled: true,
        cadence_days: 90,
        message_template: 'Hi {{first_name}}, oil service due at {{shop_name}}.',
      },
    });
    expect(putAuto.statusCode).toBe(200);
    expect(putAuto.json().rule.is_enabled).toBe(true);

    // Enable DECLINED_JOB_FOLLOWUP & verify DECLINED_WORK preview + automation run execute cleanly
    const declinedPreview = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/preview-audience',
      headers: { cookie: ownerCookie },
      payload: {
        segment_type: 'DECLINED_WORK',
        channel: 'SMS',
        segment_filter_jsonb: {},
      },
    });
    expect(declinedPreview.statusCode).toBe(200);

    const putDeclinedAuto = await app.inject({
      method: 'PUT',
      url: '/v1/campaigns/automations/DECLINED_JOB_FOLLOWUP',
      headers: { cookie: ownerCookie },
      payload: {
        channel: 'SMS',
        is_enabled: true,
        delay_days: 7,
        message_template: 'Hi {{first_name}}, follow up on declined service for {{vehicle}} at {{shop_name}}.',
      },
    });
    expect(putDeclinedAuto.statusCode).toBe(200);
    expect(putDeclinedAuto.json().rule.is_enabled).toBe(true);

    const runAuto = await app.inject({
      method: 'POST',
      url: '/v1/campaigns/automations/run',
      headers: { cookie: ownerCookie },
      payload: { now_override_iso: '2026-12-01T18:00:00.000Z' },
    });
    expect(runAuto.statusCode).toBe(200);
    expect(runAuto.json().evaluated_rules).toBeGreaterThanOrEqual(2);

    // 6. Multi-customer Twilio STOP/START updates BOTH c2 and c3 sharing +14155558202
    const stopPath = `/v1/webhooks/twilio?shop_id=${seed.shopAId}`;
    const stopParams = {
      MessageSid: 'SM_LOCAL_STOP_001',
      From: '4155558202',
      Body: 'STOP',
    };
    const stopSig = computeTwilioSignature(stopPath, stopParams, twilioToken);
    const stopRes = await app.inject({
      method: 'POST',
      url: stopPath,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': stopSig,
      },
      payload: new URLSearchParams(stopParams).toString(),
    });
    expect(stopRes.statusCode).toBe(200);

    const afterStop = await adminPool.query<{
      id: string;
      sms_opt_in: boolean;
      marketing_sms_opt_in: boolean;
    }>('SELECT id, sms_opt_in, marketing_sms_opt_in FROM customers WHERE id = ANY($1::uuid[])', [
      [c2.id, c3.id],
    ]);
    expect(afterStop.rows).toHaveLength(2);
    for (const row of afterStop.rows) {
      expect(row.sms_opt_in).toBe(false);
      expect(row.marketing_sms_opt_in).toBe(false);
    }

    const startParams = {
      MessageSid: 'SM_LOCAL_START_001',
      From: '+1 (415) 555-8202',
      Body: 'START',
    };
    const startSig = computeTwilioSignature(stopPath, startParams, twilioToken);
    const startRes = await app.inject({
      method: 'POST',
      url: stopPath,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': startSig,
      },
      payload: new URLSearchParams(startParams).toString(),
    });
    expect(startRes.statusCode).toBe(200);

    const afterStart = await adminPool.query<{
      id: string;
      sms_opt_in: boolean;
      marketing_sms_opt_in: boolean;
    }>('SELECT id, sms_opt_in, marketing_sms_opt_in FROM customers WHERE id = ANY($1::uuid[])', [
      [c2.id, c3.id],
    ]);
    for (const row of afterStart.rows) {
      expect(row.sms_opt_in).toBe(true);
      expect(row.marketing_sms_opt_in).toBe(true);
    }

    // 7. Zero-PII public unsubscribe endpoint
    const c1Del = quietPayload.deliveries.find((d: { customer_id: string }) => d.customer_id === c1.id);
    const unsubMatch = /\/unsubscribe\/([0-9a-f]+)/i.exec(String(c1Del?.rendered_body ?? ''));
    expect(unsubMatch?.[1]).toBeTruthy();
    const unsubToken = unsubMatch![1]!;

    const unsubGet = await app.inject({
      method: 'GET',
      url: `/v1/public/unsubscribe/${unsubToken}`,
    });
    expect(unsubGet.statusCode).toBe(200);
    const unsubDto = PublicUnsubscribeStatusDTOSchema.parse(unsubGet.json());
    expect(unsubDto.marketing_sms_opt_in).toBe(true);

    const unsubKeys = collectObjectKeys(unsubDto);
    for (const forbidden of FORBIDDEN_PUBLIC_KEYS) {
      expect(unsubKeys.has(forbidden)).toBe(false);
    }

    const unsubPost = await app.inject({
      method: 'POST',
      url: `/v1/public/unsubscribe/${unsubToken}`,
      payload: { channel: 'ALL' },
    });
    expect(unsubPost.statusCode).toBe(200);
    expect(unsubPost.json().unsubscribed).toBe(true);
    expect(unsubPost.json().marketing_sms_opt_in).toBe(false);
    expect(unsubPost.json().marketing_email_opt_in).toBe(false);

    // 8. Shop B RLS isolation + om_portal 42501 privilege verification on all 7 V1.10 tables
    const shopBCamps = await app.inject({
      method: 'GET',
      url: '/v1/campaigns',
      headers: { cookie: shopBCookie },
    });
    expect(shopBCamps.statusCode).toBe(200);
    expect(shopBCamps.json().campaigns.some((c: { id: string }) => c.id === campId)).toBe(false);

    const v110Tables = [
      'shop_schedule_exceptions',
      'employee_weekly_schedules',
      'employee_time_off',
      'promo_coupons',
      'automation_rules',
      'campaigns',
      'campaign_deliveries',
    ];
    for (const tbl of v110Tables) {
      await expect(portalPool.query(`SELECT COUNT(*) FROM public.${tbl}`)).rejects.toThrow(
        /permission denied/i,
      );
    }
  });
});
