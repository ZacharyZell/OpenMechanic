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
  PublicShopDirectoryItemDTOSchema,
  PublicVinDecodeResponseDTOSchema,
  PublicVirtualDiagnosisDTOSchema,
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

describe('OpenMechanic V1.9 Customer Companion App (/drivers), Virtual Triage, Mechanics & Verified Reviews', () => {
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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v19-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v19-'));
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
        year: 2021,
        make: vin.startsWith('5YJ') ? 'TESLA' : 'HONDA',
        model: vin.startsWith('5YJ') ? 'MODEL 3' : 'ACCORD',
        trim: 'EX-L',
        engine: vin.startsWith('5YJ') ? 'Electric' : '1.5L I4 Turbo',
        transmission: 'CVT',
        drivetrain: 'FWD',
        gvwr: null,
        rawPayload: { SecretRawShouldBeStripped: true },
      }),
      getSafetyAlerts: async (ymm: { make: string; model: string; year: number }) => ({
        recalls:
          ymm.make.toUpperCase() === 'TESLA'
            ? [
                {
                  campaignNumber: '26V999',
                  component: 'BRAKE HYDRAULIC LINE',
                  summary: 'Park vehicle outside and arrange tow due to brake fluid leak risk.',
                  consequence: 'Loss of braking performance',
                  remedy: 'Dealer line replacement',
                  reportReceivedDate: '2026-01-15',
                  parkIt: true,
                  parkOutside: true,
                },
              ]
            : [
                {
                  campaignNumber: '24V123',
                  component: 'FUEL PUMP',
                  summary: 'Routine fuel pump impeller inspection recall.',
                  consequence: null,
                  remedy: 'Replace impeller',
                  reportReceivedDate: '2024-03-01',
                  parkIt: false,
                  parkOutside: false,
                },
              ],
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

  it('serves zero-PII geo-ranked shop directory, anonymous shop credentials, 4-category reviews, and bay-only slots', async () => {
    const dirRes = await app.inject({
      method: 'GET',
      url: '/v1/public/drivers/shops?lat=37.97&lng=-122.53&radius_miles=25&amenity=WIFI',
    });
    expect(dirRes.statusCode).toBe(200);
    const dirJson = dirRes.json();
    expect(dirJson.shops.length).toBeGreaterThanOrEqual(1);
    const firstShop = PublicShopDirectoryItemDTOSchema.parse(dirJson.shops[0]);
    expect(firstShop.public_slug).toBe('genuine-motors');
    expect(firstShop.mechanic_count).toBe(0);
    expect(firstShop.tech_assignment_policy).toBe('SHOP_DISCRETION');
    expect(firstShop.shop_certifications.length).toBeGreaterThanOrEqual(1);
    expect(firstShop.shop_specialties.length).toBeGreaterThanOrEqual(1);
    expect(firstShop.verified_review_count).toBeGreaterThanOrEqual(6);

    const detailRes = await app.inject({
      method: 'GET',
      url: '/v1/public/drivers/shops/genuine-motors',
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = PublicShopDetailDTOSchema.parse(detailRes.json());
    expect(detail.mechanics).toEqual([]);
    expect(detail.shop.mechanic_count).toBe(0);
    expect(detail.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
    expect(detail.shop.shop_certifications.length).toBeGreaterThanOrEqual(1);
    expect(detail.shop.shop_specialties.length).toBeGreaterThanOrEqual(1);
    expect(detail.reviews.length).toBeGreaterThanOrEqual(6);
    expect(detail.slots.length).toBeGreaterThanOrEqual(4);
    for (const slot of detail.slots) {
      expect(slot.available_tech_user_ids).toEqual([]);
    }
    for (const review of detail.reviews) {
      expect(review.tech_user_id).toBeNull();
      expect(review.tech_display_name).toBeNull();
    }

    const rawDetail = JSON.stringify(detail);
    expect(rawDetail).not.toContain(seed.techAId);
    expect(rawDetail).not.toContain('Casey C.');
    expect(rawDetail).not.toContain('Marcus R.');
    expect(rawDetail).not.toContain('Master Diagnostic & Brake Specialist');
    expect(rawDetail).not.toContain('Hybrid & Underbody Specialist');

    // Zero forbidden wholesale or PII keys anywhere in public payloads
    const keys = collectObjectKeys(detail);
    for (const forbidden of FORBIDDEN_PUBLIC_KEYS) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });

  it('computes deterministic symptom safety triage, NHTSA ParkIt recall escalation, CA BAR disclaimer, and BigInt Good/Better/Best tiers', async () => {
    // 1. Follow-up escalation (brakes-squealing + pedal_soft => DO_NOT_DRIVE) + SAE P0420
    const diagRes = await app.inject({
      method: 'POST',
      url: '/v1/public/drivers/diagnose',
      payload: {
        shop_slug: 'genuine-motors',
        symptom_id: 'brakes-squealing',
        followup_answers: { pedal_soft: true },
        dtc_code: 'P0420',
        vin: '1HGCV1F34LA000001',
      },
    });
    expect(diagRes.statusCode).toBe(200);
    const diag = PublicVirtualDiagnosisDTOSchema.parse(diagRes.json());
    expect(diag.safety_level).toBe('DO_NOT_DRIVE');
    expect(diag.legal_disclaimer.binding).toBe(false);
    expect(diag.legal_disclaimer.text).toContain('16 CCR § 3353');
    expect(diag.dtc_classification?.code).toBe('P0420');
    expect(diag.dtc_classification?.is_generic).toBe(true);
    expect(diag.part_tiers).toHaveLength(3);
    expect(diag.part_tiers[0]!.total_min_cents).toBeLessThanOrEqual(diag.part_tiers[0]!.total_max_cents);
    expect(diag.part_tiers[0]!.parts_min_cents).toBeLessThanOrEqual(diag.part_tiers[1]!.parts_min_cents);
    expect(diag.part_tiers[1]!.parts_min_cents).toBeLessThanOrEqual(diag.part_tiers[2]!.parts_min_cents);

    const keys = collectObjectKeys(diag);
    for (const forbidden of FORBIDDEN_PUBLIC_KEYS) {
      expect(keys.has(forbidden)).toBe(false);
    }

    // 2. NHTSA ParkIt recall escalates routine oil maintenance -> DO_NOT_DRIVE
    const recallEscRes = await app.inject({
      method: 'POST',
      url: '/v1/public/drivers/diagnose',
      payload: {
        symptom_id: 'maint-oil-service',
        vin: '5YJ3E1EA1LF000001',
      },
    });
    expect(recallEscRes.statusCode).toBe(200);
    expect(recallEscRes.json().safety_level).toBe('DO_NOT_DRIVE');
    expect(recallEscRes.json().nhtsa_recalls[0].park_it).toBe(true);

    // 3. Manufacturer-specific DTC P1456 emits safe generic non-copyright summary
    const mfgDtcRes = await app.inject({
      method: 'POST',
      url: '/v1/public/drivers/diagnose',
      payload: {
        symptom_id: 'cel-steady',
        dtc_code: 'P1456',
      },
    });
    expect(mfgDtcRes.statusCode).toBe(200);
    expect(mfgDtcRes.json().dtc_classification.is_generic).toBe(false);
    expect(mfgDtcRes.json().dtc_classification.consumer_summary).toContain('hands-on shop scan');

    // 4. VIN decode endpoint strips rawPayload
    const vinRes = await app.inject({
      method: 'POST',
      url: '/v1/public/drivers/decode-vin',
      payload: { vin: '1HGCV1F34LA000001' },
    });
    expect(vinRes.statusCode).toBe(200);
    const vinDto = PublicVinDecodeResponseDTOSchema.parse(vinRes.json());
    expect(vinDto.make).toBe('HONDA');
    expect(collectObjectKeys(vinDto).has('rawPayload')).toBe(false);
  });

  it('enforces 422 TECH_ASSIGNMENT_SHOP_ONLY on preferred_tech_user_id, forces is_waiter=false on DO_NOT_DRIVE, strips PII, and dispatches via shop discretion on confirm', async () => {
    const detailRes = await app.inject({
      method: 'GET',
      url: '/v1/public/drivers/shops/genuine-motors',
    });
    const detail = detailRes.json();
    const chosenSlot = detail.slots.find((s: { available: boolean }) => s.available);
    expect(chosenSlot).toBeDefined();
    expect(chosenSlot.available_tech_user_ids).toEqual([]);

    const diagRes = await app.inject({
      method: 'POST',
      url: '/v1/public/drivers/diagnose',
      payload: {
        shop_slug: 'genuine-motors',
        symptom_id: 'brakes-grinding',
        year: 2020,
        make: 'Subaru',
        model: 'Outback',
      },
    });
    const diagnosis = diagRes.json();
    expect(diagnosis.safety_level).toBe('DO_NOT_DRIVE');

    // Sending preferred_tech_user_id fails closed with 422 TECH_ASSIGNMENT_SHOP_ONLY
    const rejectedPreferredTech = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Nora',
        last_name: 'Bell',
        phone_e164: '(415) 555-0881',
        email: 'nora.bell@example.com',
        year: 2020,
        make: 'Subaru',
        model: 'Outback',
        concern_summary: 'Brake grinding check from virtual diagnosis',
        scheduled_start: chosenSlot.start_iso,
        scheduled_end: chosenSlot.end_iso,
        is_waiter: true,
        preferred_tech_user_id: seed.techAId,
        virtual_diagnosis_jsonb: diagnosis,
      },
    });
    expect(rejectedPreferredTech.statusCode).toBe(422);
    expect(rejectedPreferredTech.json().code).toBe('TECH_ASSIGNMENT_SHOP_ONLY');

    // Request slot without preferred_tech_user_id -> 201, forces is_waiter: false for DO_NOT_DRIVE, preferred_tech_user_id=null, tech_user_id=null
    const book1 = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Nora',
        last_name: 'Bell',
        phone_e164: '(415) 555-0881',
        email: 'nora.bell@example.com',
        year: 2020,
        make: 'Subaru',
        model: 'Outback',
        concern_summary: 'Brake grinding check from virtual diagnosis',
        scheduled_start: chosenSlot.start_iso,
        scheduled_end: chosenSlot.end_iso,
        is_waiter: true,
        virtual_diagnosis_jsonb: diagnosis,
      },
    });
    expect(book1.statusCode).toBe(201);
    const b1Json = book1.json();
    expect(b1Json.appointment.is_waiter).toBe(false);
    expect(b1Json.appointment.safety_triage_level).toBe('DO_NOT_DRIVE');
    expect(b1Json.appointment.preferred_tech_user_id).toBeNull();
    expect(b1Json.appointment.tech_user_id).toBeNull();
    expect(b1Json.appointment.customer_id).toBeUndefined();
    expect(b1Json.appointment.vehicle_id).toBeUndefined();
    expect(b1Json.appointment.customer_phone).toBeUndefined();

    // Confirming appointment allows shop staff to assign bay & technician at shop discretion
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/v1/appointments/${b1Json.appointment.id}/confirm`,
      headers: { cookie: advisorCookie },
      payload: { bay_label: 'Bay 1', tech_user_id: seed.techAId },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().appointment.tech_user_id).toBe(seed.techAId);
    expect(confirmRes.json().appointment.preferred_tech_user_id).toBeNull();
  });

  it('enforces RO-verified anti-Sybil reviews (422 open RO, 201 completed, 409 concurrent duplicate), Counter mechanic moderation, and strict RLS', async () => {
    // 1. Open RO token (create an open revision on RO #1001) -> eligible: false, POST -> 422 RO_NOT_COMPLETED
    const openRev = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { revision_type: 'INITIAL_ESTIMATE' },
    });
    expect(openRev.statusCode).toBe(201);
    const openToken = openRev.json().portalToken as string;

    const eligOpen = await app.inject({
      method: 'GET',
      url: `/v1/portal/${openToken}/review-eligibility`,
    });
    expect(eligOpen.statusCode).toBe(200);
    expect(eligOpen.json().eligible).toBe(false);
    expect(eligOpen.json().reason).toBe('RO_NOT_COMPLETED');

    const postOpenReview = await app.inject({
      method: 'POST',
      url: `/v1/portal/${openToken}/review`,
      payload: {
        overall_rating: 5,
        communication_rating: 5,
        transparency_rating: 5,
        workmanship_rating: 5,
        timeliness_rating: 5,
        comment: 'Premature review on open RO',
      },
    });
    expect(postOpenReview.statusCode).toBe(422);
    expect(postOpenReview.json().code).toBe('RO_NOT_COMPLETED');

    // 2. Seeded completed RO token -> eligible: true; concurrent submit yields one 201 and one 409 REVIEW_ALREADY_EXISTS
    const completedToken = 'shopA_completed_ro_review_token_seed_value';
    const eligDone = await app.inject({
      method: 'GET',
      url: `/v1/portal/${completedToken}/review-eligibility`,
    });
    expect(eligDone.statusCode).toBe(200);
    expect(eligDone.json().eligible).toBe(true);
    expect(eligDone.json().tech_user_id).toBeNull();
    expect(eligDone.json().tech_display_name).toBeNull();

    const reviewPayload = {
      overall_rating: 5,
      communication_rating: 5,
      transparency_rating: 5,
      workmanship_rating: 5,
      timeliness_rating: 5,
      service_summary: 'Brake Fluid & Caliper Service',
      comment: 'Crystal clear DVI photos and zero surprise charges.',
    };
    const [rev1, rev2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/portal/${completedToken}/review`,
        payload: reviewPayload,
      }),
      app.inject({
        method: 'POST',
        url: `/v1/portal/${completedToken}/review`,
        payload: reviewPayload,
      }),
    ]);
    expect([rev1.statusCode, rev2.statusCode].sort()).toEqual([201, 409]);
    const createdReview = (rev1.statusCode === 201 ? rev1 : rev2).json().review;
    expect(createdReview.is_verified_ro).toBe(true);
    expect(createdReview.tech_user_id).toBeNull();
    expect(createdReview.tech_display_name).toBeNull();

    // 3. Shop review moderation & mechanic profile management RBAC
    const techPatchDenied = await app.inject({
      method: 'PATCH',
      url: `/v1/shop/mechanics/${seed.techAId}`,
      headers: { cookie: techCookie },
      payload: {
        display_name: 'Tech Self Edit',
        title: 'Master Tech',
        years_experience: 10,
        ase_certifications: ['A5'],
        specialties: ['Brakes'],
        is_public: true,
        accepting_requests: true,
      },
    });
    expect(techPatchDenied.statusCode).toBe(403);

    const ownerPatchMech = await app.inject({
      method: 'PATCH',
      url: `/v1/shop/mechanics/${seed.techAId}`,
      headers: { cookie: ownerCookie },
      payload: {
        display_name: 'Casey C.',
        title: 'Lead Diagnostic & Brake Specialist',
        bio: 'ASE Master tech specializing in modern brake and electrical diagnostics.',
        years_experience: 12,
        ase_certifications: ['MASTER_A1_A8', 'L1', 'A5'],
        specialties: ['Brakes', 'Diagnostics'],
        avatar_color: '#1D4ED8',
        is_public: true,
        accepting_requests: true,
      },
    });
    expect(ownerPatchMech.statusCode).toBe(200);
    expect(ownerPatchMech.json().mechanic.years_experience).toBe(12);
    expect(ownerPatchMech.json().mechanic.is_public).toBe(false);
    expect(ownerPatchMech.json().mechanic.accepting_requests).toBe(false);
    expect(ownerPatchMech.json().mechanic.profile.years_experience).toBe(12);
    expect(ownerPatchMech.json().mechanic.profile.is_public).toBe(false);
    expect(ownerPatchMech.json().mechanic.profile.accepting_requests).toBe(false);

    const replyReview = await app.inject({
      method: 'PATCH',
      url: `/v1/shop/reviews/${createdReview.id}`,
      headers: { cookie: ownerCookie },
      payload: { shop_response_text: 'Thank you for trusting our team!' },
    });
    expect(replyReview.statusCode).toBe(200);
    expect(replyReview.json().review.shop_response_text).toBe('Thank you for trusting our team!');

    // Cross-tenant RLS: Shop B cannot see Shop A reviews or edit Shop A mechanic
    const shopBReviews = await app.inject({
      method: 'GET',
      url: '/v1/shop/reviews',
      headers: { cookie: shopBCookie },
    });
    expect(shopBReviews.statusCode).toBe(200);
    expect(shopBReviews.json().reviews).toHaveLength(0);

    // om_portal strictly denied (42501) on mechanic_profiles and customer_reviews
    for (const tbl of ['mechanic_profiles', 'customer_reviews']) {
      let pgCode = '';
      try {
        await portalPool.query(`SELECT * FROM ${tbl} LIMIT 1`);
      } catch (err) {
        pgCode = (err as { code?: string })?.code ?? '';
      }
      expect(pgCode).toBe('42501');
    }
  });
});
