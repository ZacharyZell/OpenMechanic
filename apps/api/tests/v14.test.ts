import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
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

describe('OpenMechanic V1.4 Retention, Online Booking, Live Tech Efficiency, Verified Backups & RLS', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let shopAAdvisorCookie = '';
  let shopATechCookie = '';
  let ownerShopACookie = '';
  let ownerShopBCookie = '';
  let shopBAdvisorCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v14-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v14-'));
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

    const loginAdvA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopa.local', password: 'demo1234' },
    });
    expect(loginAdvA.statusCode).toBe(200);
    shopAAdvisorCookie = extractSetCookie(loginAdvA.headers);

    const loginTechA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'tech@shopa.local', password: 'demo1234' },
    });
    expect(loginTechA.statusCode).toBe(200);
    shopATechCookie = extractSetCookie(loginTechA.headers);

    const loginOwnerA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'owner@multishop.local', password: 'demo1234' },
    });
    expect(loginOwnerA.statusCode).toBe(200);
    ownerShopACookie = extractSetCookie(loginOwnerA.headers);

    const switchOwnerB = await app.inject({
      method: 'POST',
      url: '/v1/auth/switch-shop',
      headers: { cookie: ownerShopACookie },
      payload: { shop_id: seed.shopBId },
    });
    expect(switchOwnerB.statusCode).toBe(200);
    ownerShopBCookie = extractSetCookie(switchOwnerB.headers);

    const loginAdvB = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'advisor@shopb.local', password: 'demo1234' },
    });
    expect(loginAdvB.statusCode).toBe(200);
    shopBAdvisorCookie = extractSetCookie(loginAdvB.headers);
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

  it('lists, scans, sends SMS reminders, snoozes, and books Retention Follow-Ups', async () => {
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/retention/followups',
      headers: { cookie: shopAAdvisorCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json();
    expect(list.followups.length).toBeGreaterThanOrEqual(3);
    expect(list.summary.total_open_cents).toBeGreaterThan(0);
    expect(list.summary.open_count).toBeGreaterThanOrEqual(3);
    expect(list.followups[0].sms_share_uri).toContain('sms:');

    const scanRes = await app.inject({
      method: 'POST',
      url: '/v1/retention/scan',
      headers: { cookie: shopAAdvisorCookie },
      payload: {},
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json().declined_scanned).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(scanRes.json().followups)).toBe(true);

    const firstId = list.followups[0].id as string;
    const sendRes = await app.inject({
      method: 'POST',
      url: `/v1/retention/followups/${firstId}/send`,
      headers: { cookie: shopAAdvisorCookie },
      payload: { channel: 'SMS', message_body: 'Ready to book your recommended service!' },
    });
    expect(sendRes.statusCode).toBe(200);
    expect(sendRes.json().followup.status).toBe('SENT');
    expect(sendRes.json().message.direction).toBe('OUTBOUND');
    expect(sendRes.json().sms_share_uri).toContain('sms:');

    const secondId = list.followups[1].id as string;
    const snoozeRes = await app.inject({
      method: 'PATCH',
      url: `/v1/retention/followups/${secondId}`,
      headers: { cookie: shopAAdvisorCookie },
      payload: { status: 'SNOOZED', snoozed_until: '2026-12-20' },
    });
    expect(snoozeRes.statusCode).toBe(200);
    expect(snoozeRes.json().followup.status).toBe('SNOOZED');

    const bookRes = await app.inject({
      method: 'POST',
      url: `/v1/retention/followups/${secondId}/book`,
      headers: { cookie: shopAAdvisorCookie },
      payload: { bay_label: 'Bay 4', is_waiter: true, estimated_hours: 1.5 },
    });
    expect(bookRes.statusCode).toBe(201);
    expect(bookRes.json().followup.status).toBe('BOOKED');
    expect(bookRes.json().appointment.source).toBe('FOLLOWUP');
    expect(bookRes.json().appointment.status).toBe('BOOKED');
    expect(bookRes.json().followup.booked_appointment_id).toBe(bookRes.json().appointment.id);
  });

  it('serves Public Online Booking via om_portal RPC with zero PII, accepts booking requests, and lets advisor confirm into Bay', async () => {
    const badSlugRes = await app.inject({
      method: 'GET',
      url: '/v1/public/book/nonexistent-shop-xyz',
    });
    expect(badSlugRes.statusCode).toBe(404);

    const pubRes = await app.inject({
      method: 'GET',
      url: '/v1/public/book/genuine-motors',
    });
    expect(pubRes.statusCode).toBe(200);
    const pub = pubRes.json();
    expect(pub.shop.name).toBe('Genuine Motors');
    expect(pub.shop.public_slug).toBe('genuine-motors');
    expect(pub.slots.length).toBeGreaterThanOrEqual(4);
    const bodyText = JSON.stringify(pub);
    expect(bodyText).not.toContain('phone_e164');
    expect(bodyText).not.toContain('email');

    const chosenSlot = pub.slots.find((s: { available_bays: number }) => s.available_bays > 0);
    expect(chosenSlot).toBeDefined();

    const submitRes = await app.inject({
      method: 'POST',
      url: '/v1/public/book/genuine-motors/requests',
      payload: {
        first_name: 'Elena',
        last_name: 'Rostova',
        phone_e164: '(415) 555-0194',
        email: 'elena.rostova@example.com',
        year: 2020,
        make: 'Subaru',
        model: 'Outback',
        concern_summary: '60k interval service + wheel bearing hum check',
        scheduled_start: chosenSlot.start_iso,
        scheduled_end: chosenSlot.end_iso,
        is_waiter: true,
      },
    });
    expect(submitRes.statusCode).toBe(201);
    const submitted = submitRes.json();
    expect(submitted.status).toBe('REQUESTED');
    expect(submitted.request_ref).toMatch(/^WEB-/);
    expect(submitted.appointment.source).toBe('ONLINE_BOOKING');

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/v1/appointments/${submitted.appointment.id}/confirm`,
      headers: { cookie: shopAAdvisorCookie },
      payload: { bay_label: 'Bay 2' },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json().appointment.status).toBe('CONFIRMED');
    expect(confirmRes.json().appointment.bay_label).toBe('Bay 2');

    // Verify om_portal cannot SELECT directly from V1.4 or booking tables
    for (const table of ['retention_followups', 'shop_backup_snapshots', 'appointments', 'customers']) {
      let code = '';
      try {
        await portalPool.query(`SELECT count(*) FROM ${table}`);
      } catch (err) {
        code = (err as { code?: string }).code ?? '';
      }
      expect(code).toBe('42501');
    }
  });

  it('reports live Bay Tech Efficiency with active timer metadata and BigInt basis points', async () => {
    // Load RO #0 jobs and start a tech timer
    const roRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopARoIds[0]}`,
      headers: { cookie: shopATechCookie },
    });
    expect(roRes.statusCode).toBe(200);
    const firstJobId = roRes.json().jobs[0].id as string;

    const startRes = await app.inject({
      method: 'POST',
      url: '/v1/tech/timers/start',
      headers: { cookie: shopATechCookie },
      payload: { ro_id: seed.shopARoIds[0], job_id: firstJobId },
    });
    expect(startRes.statusCode).toBe(201);

    const effRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/tech-efficiency',
      headers: { cookie: shopAAdvisorCookie },
    });
    expect(effRes.statusCode).toBe(200);
    const eff = effRes.json();
    expect(eff.payroll_disclaimer).toContain('226.2');
    expect(eff.technicians.length).toBeGreaterThanOrEqual(1);
    const activeTech = eff.technicians.find(
      (t: { active_timer: unknown }) => t.active_timer !== null,
    );
    expect(activeTech).toBeDefined();
    expect(activeTech.active_timer.ro_id).toBe(seed.shopARoIds[0]);
    expect(typeof activeTech.active_timer.elapsed_seconds).toBe('number');
    expect(typeof activeTech.efficiency_bps).toBe('number');
    expect(typeof activeTech.efficiency_pct).toBe('number');
  });

  it('enforces OWNER/MANAGER RBAC on Verified Backups, verifies SHA-256 without leaking secrets, runs dry-run/restore, and enforces cross-tenant RLS', async () => {
    // SERVICE_ADVISOR and TECH are forbidden (403)
    const advCreate = await app.inject({
      method: 'POST',
      url: '/v1/shop/backups',
      headers: { cookie: shopAAdvisorCookie },
      payload: { label: 'Unauthorized Advisor Backup' },
    });
    expect(advCreate.statusCode).toBe(403);

    const techList = await app.inject({
      method: 'GET',
      url: '/v1/shop/backups',
      headers: { cookie: shopATechCookie },
    });
    expect(techList.statusCode).toBe(403);

    // OWNER creates verified backup snapshot
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/shop/backups',
      headers: { cookie: ownerShopACookie },
      payload: { label: 'Pre-Upgrade Verified Backup' },
    });
    expect(createRes.statusCode).toBe(201);
    const snap = createRes.json().snapshot;
    expect(snap.sha256_checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(snap.byte_size).toBeGreaterThan(200);

    const dlRes = await app.inject({
      method: 'GET',
      url: `/v1/shop/backups/${snap.id}/download`,
      headers: { cookie: ownerShopACookie },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['x-backup-sha256']).toBe(snap.sha256_checksum);
    const dlHash = createHash('sha256').update(dlRes.rawPayload).digest('hex');
    expect(dlHash).toBe(snap.sha256_checksum);
    // Must never contain password hashes or encrypted integration secrets
    expect(dlRes.body).not.toContain('password_hash');
    expect(dlRes.body).not.toContain('encrypted_config_jsonb');
    expect(dlRes.body).not.toContain('ciphertext_b64');

    const verifyRes = await app.inject({
      method: 'POST',
      url: `/v1/shop/backups/${snap.id}/verify`,
      headers: { cookie: ownerShopACookie },
      payload: {},
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().valid).toBe(true);
    expect(verifyRes.json().actual_sha256).toBe(snap.sha256_checksum);

    const bundle = JSON.parse(dlRes.body) as Record<string, unknown>;
    const previewRes = await app.inject({
      method: 'POST',
      url: '/v1/shop/backups/restore-preview',
      headers: { cookie: ownerShopACookie },
      payload: { bundle },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json().dry_run).toBe(true);
    expect(previewRes.json().valid).toBe(true);
    expect(previewRes.json().counts.customers).toBeGreaterThanOrEqual(1);

    const restoreRes = await app.inject({
      method: 'POST',
      url: '/v1/shop/backups/restore',
      headers: { cookie: ownerShopACookie },
      payload: { bundle },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().ok).toBe(true);
    expect(restoreRes.json().checksum_verified).toBe(true);

    // Cross-tenant RLS isolation: Shop B sees 0 Shop A followups & backups, and gets 404 on Shop A IDs
    const shopBFollowups = await app.inject({
      method: 'GET',
      url: '/v1/retention/followups',
      headers: { cookie: shopBAdvisorCookie },
    });
    expect(shopBFollowups.statusCode).toBe(200);
    expect(shopBFollowups.json().followups).toHaveLength(0);

    const ownerShopBBackups = await app.inject({
      method: 'GET',
      url: '/v1/shop/backups',
      headers: { cookie: ownerShopBCookie },
    });
    expect(ownerShopBBackups.statusCode).toBe(200);
    expect(ownerShopBBackups.json().snapshots).toHaveLength(0);

    const crossVerify = await app.inject({
      method: 'POST',
      url: `/v1/shop/backups/${snap.id}/verify`,
      headers: { cookie: ownerShopBCookie },
      payload: {},
    });
    expect(crossVerify.statusCode).toBe(404);
  });
});
