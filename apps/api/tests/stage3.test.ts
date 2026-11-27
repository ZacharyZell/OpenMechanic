import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createDbPool, runMigrations, seedTwoShops, type SeedResult } from '@openmechanic/db';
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

describe('OpenMechanic Stage 3 API (Settings, Canned Jobs, Importer, FSM Manuals RLS, Print Payload)', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let shopACookie = '';
  let shopBCookie = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-stage3-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-stage3-'));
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

  it('updates Shop Settings + Tax/Matrices + writes immutable audit_logs, and executes Canned Jobs CRUD', async () => {
    const getInitial = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: shopACookie },
    });
    expect(getInitial.statusCode).toBe(200);
    expect(getInitial.json().team.length).toBeGreaterThanOrEqual(2);
    expect(getInitial.json().adapters_status.length).toBeGreaterThanOrEqual(5);

    const patchSettings = await app.inject({
      method: 'PATCH',
      url: '/v1/shop/settings',
      headers: { cookie: shopACookie },
      payload: {
        shop: {
          name: 'Genuine Motors',
          address: '68 Hamilton Dr, Suite H, Novato, CA 94949',
          phone: '(415) 382-0368',
          state_reg_label: 'BAR ARD #',
          state_reg_number: 'ARD-294812',
          epa_number: 'CAL000492811',
          warranty_terms_text: '36 Months / 36,000 Miles Genuine Motors Warranty.',
        },
        tax_profile: {
          name: 'Novato CA 9.25%',
          combined_rate_ppm: 92500,
          parts_taxable: true,
          repair_labor_taxable: false,
        },
        labor_matrix: {
          base_rate_cents: 19500,
        },
      },
    });
    expect(patchSettings.statusCode).toBe(200);
    expect(patchSettings.json().shop.name).toBe('Genuine Motors');
    expect(patchSettings.json().tax_profile.combined_rate_ppm).toBe(92500);
    expect(patchSettings.json().labor_matrix.base_rate_cents).toBe(19500);

    // Verify audit_logs recorded UPDATE_SHOP_SETTINGS
    const auditRes = await adminPool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE shop_id = $1 AND entity_type = 'shop_settings' ORDER BY created_at DESC LIMIT 1`,
      [seed.shopAId],
    );
    expect(auditRes.rows[0]?.action).toBe('UPDATE_SHOP_SETTINGS');

    // Team endpoint
    const teamRes = await app.inject({
      method: 'GET',
      url: '/v1/team',
      headers: { cookie: shopACookie },
    });
    expect(teamRes.statusCode).toBe(200);
    expect(teamRes.json().team.some((t: { email: string }) => t.email === 'advisor@shopa.local')).toBe(
      true,
    );

    // Canned Jobs CRUD
    const createCj = await app.inject({
      method: 'POST',
      url: '/v1/canned-jobs',
      headers: { cookie: shopACookie },
      payload: {
        code: 'TIMING-V6',
        title: 'Timing Belt & Water Pump Service',
        category: 'ENGINE',
        default_hours: 4.5,
        lines: [
          {
            line_type: 'REPAIR_LABOR',
            description: 'Timing Belt & Water Pump R&R',
            qty: 1,
            billed_hours: 4.5,
          },
          {
            line_type: 'PART',
            description: 'Aisin Timing Belt Kit',
            qty: 1,
            unit_cost_cents: 18500,
            unit_price_cents: 34500,
          },
        ],
      },
    });
    expect(createCj.statusCode).toBe(201);
    const cjId = createCj.json().canned_job.id as string;

    const patchCj = await app.inject({
      method: 'PATCH',
      url: `/v1/canned-jobs/${cjId}`,
      headers: { cookie: shopACookie },
      payload: { title: 'Timing Belt, Tensioner & Water Pump Service', default_hours: 5.0 },
    });
    expect(patchCj.statusCode).toBe(200);
    expect(patchCj.json().canned_job.default_hours).toBe(5);

    const delCj = await app.inject({
      method: 'DELETE',
      url: `/v1/canned-jobs/${cjId}`,
      headers: { cookie: shopACookie },
    });
    expect(delCj.statusCode).toBe(200);
  });

  it('executes Legacy CSV Dry-Run, Commit with dedup & offsets, and Full-Text Legacy Archive Search', async () => {
    const sampleCsv = [
      'customer_name,phone,email,vin,year,make,model,ro_number,closed_at,total,concern',
      'Elena Vance,+14155550199,elena@example.com,1HGCM82633A004352,2019,Honda,Accord,LEGACY-8801,2025-11-12,485.50,Timing belt check',
      'Arthur Pendelton,415-555-0133,arthur@novato.example,JN1AZ4EH7FM701234,2015,Nissan,370Z,LEGACY-8802,2025-12-04,920.00,Clutch hydraulic flush',
    ].join('\n');

    const dryRunRes = await app.inject({
      method: 'POST',
      url: '/v1/import/dry-run',
      headers: { cookie: shopACookie },
      payload: { source_system: 'MITCHELL1', csv_text: sampleCsv },
    });
    expect(dryRunRes.statusCode).toBe(200);
    expect(dryRunRes.json().customersMatched).toBe(1);
    expect(dryRunRes.json().customersToCreate).toBe(1);
    expect(dryRunRes.json().vehiclesMatched).toBe(1);
    expect(dryRunRes.json().vehiclesToCreate).toBe(1);
    expect(dryRunRes.json().rosToArchive).toBe(2);

    const commitRes = await app.inject({
      method: 'POST',
      url: '/v1/import/commit',
      headers: { cookie: shopACookie },
      payload: {
        dry_run_id: dryRunRes.json().dryRunId,
        ro_number_offset: 5000,
        invoice_number_offset: 5000,
      },
    });
    expect(commitRes.statusCode).toBe(201);
    expect(commitRes.json().customersCreated).toBe(1);
    expect(commitRes.json().vehiclesCreated).toBe(1);
    expect(commitRes.json().rosArchived).toBe(2);

    const archiveSearch = await app.inject({
      method: 'GET',
      url: '/v1/legacy-archive?q=Pendelton',
      headers: { cookie: shopACookie },
    });
    expect(archiveSearch.statusCode).toBe(200);
    expect(archiveSearch.json().records).toHaveLength(1);
    expect(archiveSearch.json().records[0].legacy_ro_number).toBe('LEGACY-8802');
  });

  it('enforces cross-tenant RLS isolation on shop_fsm_documents and strictly redacts Print Payload costs/GP%', async () => {
    // Shop A uploads a shop-owned FSM procedure note
    const uploadManual = await app.inject({
      method: 'POST',
      url: '/v1/manuals',
      headers: { cookie: shopACookie },
      payload: {
        title: 'Honda Accord 1.5T Torque Spec Notes',
        make: 'Honda',
        model_year_range: '2018-2022',
        content_text:
          'Caliper bracket bolts torque to 108 Nm (80 lb-ft). Bleed sequence: LF, RF, RR, LR using DOT 3 fluid.',
      },
    });
    expect(uploadManual.statusCode).toBe(201);
    const manualId = uploadManual.json().manual.id as string;

    // Shop A can search and find snippet
    const searchA = await app.inject({
      method: 'GET',
      url: '/v1/manuals/search?q=108+Nm',
      headers: { cookie: shopACookie },
    });
    expect(searchA.statusCode).toBe(200);
    expect(searchA.json().snippets.length).toBeGreaterThanOrEqual(1);
    expect(searchA.json().snippets[0].excerpt).toContain('108 Nm');

    // Cross-tenant RLS: Shop B CANNOT list, search, or delete Shop A's FSM manual!
    const listB = await app.inject({
      method: 'GET',
      url: '/v1/manuals',
      headers: { cookie: shopBCookie },
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json().manuals).toHaveLength(0);

    const searchB = await app.inject({
      method: 'GET',
      url: '/v1/manuals/search?q=108+Nm',
      headers: { cookie: shopBCookie },
    });
    expect(searchB.statusCode).toBe(200);
    expect(searchB.json().snippets).toHaveLength(0);

    const deleteB = await app.inject({
      method: 'DELETE',
      url: `/v1/manuals/${manualId}`,
      headers: { cookie: shopBCookie },
    });
    expect(deleteB.statusCode).toBe(404);

    // Shop A deletes its own manual cleanly
    const deleteA = await app.inject({
      method: 'DELETE',
      url: `/v1/manuals/${manualId}`,
      headers: { cookie: shopACookie },
    });
    expect(deleteA.statusCode).toBe(200);

    // Print payload on Shop A's 50-line RO redacts internal costs, GP%, vendor_id, flagged_hours, tech_note
    const printRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.fiftyLineRoId}/print-payload`,
      headers: { cookie: shopACookie },
    });
    expect(printRes.statusCode).toBe(200);
    expect(printRes.json().shop.name).toBe('Genuine Motors');
    expect(printRes.json().shop.state_reg_number).toBe('ARD-294812');
    expect(printRes.json().jobs.length).toBe(5);

    const rawPrintJson = printRes.body;
    expect(rawPrintJson).not.toContain('unit_cost_cents');
    expect(rawPrintJson).not.toContain('core_cost_cents');
    expect(rawPrintJson).not.toContain('vendor_id');
    expect(rawPrintJson).not.toContain('flagged_hours');
    expect(rawPrintJson).not.toContain('parts_gp');
    expect(rawPrintJson).not.toContain('total_gp');
    expect(rawPrintJson).not.toContain('tech_note');
  });
});
