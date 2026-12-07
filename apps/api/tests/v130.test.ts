import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  PublicShopDetailDTOSchema,
  PublicShopDirectoryItemDTOSchema,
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

describe('OpenMechanic V1.30 Shop-Discretion Dispatch & Private Team Profiles', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let shopASlug: string;
  let app: FastifyInstance;
  let ownerCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v130-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v130-'));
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

    const slugRes = await adminPool.query<{ public_slug: string }>(
      `SELECT public_slug FROM public.shops WHERE id = $1 LIMIT 1`,
      [seed.shopAId],
    );
    shopASlug = slugRes.rows[0]!.public_slug;

    appPool = createDbPool(appUrl, { max: 4 });
    portalPool = createDbPool(portalUrl, { max: 2 });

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
    });
    app = built.app;
    await app.ready();

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@multishop.local', password: 'demo1234', shop_id: seed.shopAId },
    });
    expect(loginRes.statusCode).toBe(200);
    ownerCookie = extractSetCookie(loginRes.headers);
  }, 60_000);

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

  it('leaks zero technician UUIDs, names, bios, or schedules across all 5 public & portal endpoints', async () => {
    const profileNamesRes = await adminPool.query<{
      user_id: string;
      display_name: string;
      bio: string | null;
    }>(
      `SELECT user_id, display_name, bio FROM public.mechanic_profiles WHERE shop_id = $1`,
      [seed.shopAId],
    );

    const dirRes = await app.inject({ method: 'GET', url: '/v1/public/drivers/shops' });
    expect(dirRes.statusCode).toBe(200);
    for (const rawShop of dirRes.json().shops) {
      const shop = PublicShopDirectoryItemDTOSchema.parse(rawShop);
      expect(shop.mechanic_count).toBe(0);
      expect(shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
    }

    const detailRes = await app.inject({
      method: 'GET',
      url: `/v1/public/drivers/shops/${shopASlug}`,
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = PublicShopDetailDTOSchema.parse(detailRes.json());
    expect(detail.mechanics).toEqual([]);
    expect(detail.shop.mechanic_count).toBe(0);
    expect(detail.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
    expect(detail.slots.length).toBeGreaterThanOrEqual(4);
    expect(detail.slots.every((s) => s.available_tech_user_ids.length === 0)).toBe(true);
    expect(
      detail.reviews.every((r) => r.tech_user_id === null && r.tech_display_name === null),
    ).toBe(true);

    const bookRes = await app.inject({
      method: 'GET',
      url: `/v1/public/book/${shopASlug}`,
    });
    expect(bookRes.statusCode).toBe(200);
    const bookJson = bookRes.json();
    expect(bookJson.shop.tech_assignment_policy).toBe('SHOP_DISCRETION');
    expect(
      bookJson.slots.every(
        (s: { available_tech_user_ids: string[] }) => s.available_tech_user_ids.length === 0,
      ),
    ).toBe(true);

    const completedToken = 'shopA_completed_ro_review_token_seed_value';
    const eligRes = await app.inject({
      method: 'GET',
      url: `/v1/portal/${completedToken}/review-eligibility`,
    });
    expect(eligRes.statusCode).toBe(200);
    expect(eligRes.json().tech_user_id).toBeNull();
    expect(eligRes.json().tech_display_name).toBeNull();

    const submitRevRes = await app.inject({
      method: 'POST',
      url: `/v1/portal/${completedToken}/review`,
      payload: {
        overall_rating: 5,
        communication_rating: 5,
        transparency_rating: 5,
        workmanship_rating: 5,
        timeliness_rating: 5,
        comment: 'Zero tech PII leaked.',
      },
    });
    expect(submitRevRes.statusCode).toBe(201);
    expect(submitRevRes.json().review.tech_user_id).toBeNull();
    expect(submitRevRes.json().review.tech_display_name).toBeNull();

    const combined = JSON.stringify([
      dirRes.json(),
      detailRes.json(),
      bookJson,
      eligRes.json(),
      submitRevRes.json(),
    ]);
    for (const forbidden of [
      seed.techAId,
      '@shopa.local',
      'unit_cost_cents',
      'password_hash',
    ]) {
      expect(combined).not.toContain(forbidden);
    }
    for (const p of profileNamesRes.rows) {
      expect(combined).not.toContain(p.user_id);
      expect(combined).not.toContain(p.display_name);
      if (p.bio) expect(combined).not.toContain(p.bio);
    }
  });

  it('rolls up internal team certifications & specialties anonymously while forcing is_public=false and accepting_requests=false', async () => {
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/shop/mechanics/${seed.techAId}`,
      headers: { cookie: ownerCookie },
      payload: {
        display_name: 'Private Tech Label',
        title: 'EV Diagnostic Specialist',
        bio: 'Strictly private internal team notes.',
        years_experience: 9,
        ase_certifications: ['A5', 'L3'],
        specialties: ['EV High-Voltage', 'ADAS Calibration'],
        is_public: true,
        accepting_requests: true,
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().mechanic.is_public).toBe(false);
    expect(patchRes.json().mechanic.accepting_requests).toBe(false);
    expect(patchRes.json().mechanic.profile.is_public).toBe(false);
    expect(patchRes.json().mechanic.profile.accepting_requests).toBe(false);

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/shop/mechanics',
      headers: { cookie: ownerCookie },
    });
    expect(listRes.statusCode).toBe(200);
    for (const m of listRes.json().mechanics) {
      expect(m.is_public).toBe(false);
      expect(m.accepting_requests).toBe(false);
    }

    const dirRes = await app.inject({ method: 'GET', url: '/v1/public/drivers/shops' });
    expect(dirRes.statusCode).toBe(200);
    const shopDir = dirRes
      .json()
      .shops.find((s: { public_slug: string }) => s.public_slug === shopASlug);
    expect(shopDir.mechanic_count).toBe(0);
    expect(shopDir.tech_assignment_policy).toBe('SHOP_DISCRETION');
    expect(shopDir.shop_certifications).toContain('L3');
    expect(shopDir.shop_specialties).toContain('EV High-Voltage');

    const detailRes = await app.inject({
      method: 'GET',
      url: `/v1/public/drivers/shops/${shopASlug}`,
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = PublicShopDetailDTOSchema.parse(detailRes.json());
    expect(detail.mechanics).toEqual([]);
    expect(detail.shop.shop_certifications).toContain('L3');
    expect(detail.shop.shop_specialties).toContain('EV High-Voltage');
    expect(JSON.stringify(detail)).not.toContain('Private Tech Label');
    expect(JSON.stringify(detail)).not.toContain('Strictly private internal team notes.');
  });

  it('fails closed with 422 TECH_ASSIGNMENT_SHOP_ONLY before any DB/schedule check and stores null tech columns', async () => {
    const detailRes = await app.inject({
      method: 'GET',
      url: `/v1/public/drivers/shops/${shopASlug}`,
    });
    const openSlot = detailRes.json().slots.find((s: { available: boolean }) => s.available);
    expect(openSlot).toBeDefined();

    // Non-matching slug + non-null preferred_tech_user_id still returns 422 (never 404 shop probe)
    const probeSlugRes = await app.inject({
      method: 'POST',
      url: '/v1/public/book/nonexistent-shop-slug-999/requests',
      payload: {
        first_name: 'Probe',
        last_name: 'Tester',
        phone_e164: '+14155550901',
        year: 2022,
        make: 'Toyota',
        model: 'RAV4',
        concern_summary: 'Probe test',
        scheduled_start: openSlot.start_iso,
        scheduled_end: openSlot.end_iso,
        preferred_tech_user_id: seed.techAId,
      },
    });
    expect(probeSlugRes.statusCode).toBe(422);
    expect(probeSlugRes.json().code).toBe('TECH_ASSIGNMENT_SHOP_ONLY');

    // Arbitrary non-UUID string also fails closed with 422 TECH_ASSIGNMENT_SHOP_ONLY
    const badStringRes = await app.inject({
      method: 'POST',
      url: `/v1/public/book/${shopASlug}/requests`,
      payload: {
        first_name: 'Probe',
        last_name: 'String',
        phone_e164: '+14155550902',
        year: 2022,
        make: 'Toyota',
        model: 'RAV4',
        concern_summary: 'Probe test',
        scheduled_start: openSlot.start_iso,
        scheduled_end: openSlot.end_iso,
        preferred_tech_user_id: 'any-non-null-string',
      },
    });
    expect(badStringRes.statusCode).toBe(422);
    expect(badStringRes.json().code).toBe('TECH_ASSIGNMENT_SHOP_ONLY');

    // Omitting or sending null succeeds cleanly under shop discretion
    const okRes = await app.inject({
      method: 'POST',
      url: `/v1/public/book/${shopASlug}/requests`,
      payload: {
        first_name: 'Shop',
        last_name: 'Discretion',
        phone_e164: '+14155550903',
        year: 2023,
        make: 'Honda',
        model: 'CR-V',
        concern_summary: '60k maintenance service',
        scheduled_start: openSlot.start_iso,
        scheduled_end: openSlot.end_iso,
        preferred_tech_user_id: null,
      },
    });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.json().appointment.preferred_tech_user_id).toBeNull();
    expect(okRes.json().appointment.tech_user_id).toBeNull();
  });

  it('computes bay availability independently of mechanic accepting_requests and enforces bay saturation', async () => {
    // Delete all mechanic_profiles rows in Shop A to prove public slots depend strictly on shop bays/hours/appointments
    await adminPool.query(`DELETE FROM public.mechanic_profiles WHERE shop_id = $1`, [
      seed.shopAId,
    ]);

    const bookRes = await app.inject({
      method: 'GET',
      url: `/v1/public/book/${shopASlug}`,
    });
    expect(bookRes.statusCode).toBe(200);
    const targetSlot = bookRes.json().slots.find(
      (s: { available: boolean; available_bays: number }) => s.available && s.available_bays > 0,
    );
    expect(targetSlot).toBeDefined();

    // Fill remaining open bays for targetSlot
    const remainingBays = Number(targetSlot.available_bays);
    for (let i = 0; i < remainingBays; i += 1) {
      const fillRes = await app.inject({
        method: 'POST',
        url: `/v1/public/book/${shopASlug}/requests`,
        payload: {
          first_name: `Bay${i}`,
          last_name: 'Filler',
          phone_e164: `+1415555092${i}`,
          year: 2021,
          make: 'Ford',
          model: 'Escape',
          concern_summary: `Bay saturation booking ${i}`,
          scheduled_start: targetSlot.start_iso,
          scheduled_end: targetSlot.end_iso,
        },
      });
      expect(fillRes.statusCode).toBe(201);
    }

    // Slot now reports available: false, available_bays: 0, and rejects the next booking with 409 SLOT_UNAVAILABLE
    const saturatedBookRes = await app.inject({
      method: 'GET',
      url: `/v1/public/book/${shopASlug}`,
    });
    const updatedSlot = saturatedBookRes
      .json()
      .slots.find((s: { start_iso: string }) => s.start_iso === targetSlot.start_iso);
    expect(updatedSlot.available_bays).toBe(0);
    expect(updatedSlot.available).toBe(false);
    expect(updatedSlot.available_tech_user_ids).toEqual([]);

    const overflowRes = await app.inject({
      method: 'POST',
      url: `/v1/public/book/${shopASlug}/requests`,
      payload: {
        first_name: 'Overflow',
        last_name: 'Driver',
        phone_e164: '+14155550999',
        year: 2021,
        make: 'Ford',
        model: 'Escape',
        concern_summary: 'Overflow booking when bays full',
        scheduled_start: targetSlot.start_iso,
        scheduled_end: targetSlot.end_iso,
      },
    });
    expect(overflowRes.statusCode).toBe(409);
    expect(overflowRes.json().code).toBe('SLOT_UNAVAILABLE');
  });
});
