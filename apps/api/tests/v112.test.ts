import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  ImportWholesalerCartResponseSchema,
  NhtsaVehicleProvider,
  UnifiedLaborSearchResponseSchema,
  VehicleDossierResponseSchema,
  WholesalerCommissionLedgerResponseSchema,
} from '@openmechanic/contracts';
import { calculatePartSellPrice } from '@openmechanic/finance';
import {
  createDbPool,
  runMigrations,
  seedGenuineMotorsDemoExtras,
  seedObjectiveCatalogs,
  seedTwoShops,
  type SeedResult,
} from '@openmechanic/db';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { parsePartsMatrixRow } from '../src/financial-service.js';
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

describe('OpenMechanic V1.12 Automotive Data Hub, NHTSA Bulk TSBs, Labor Guides & Wholesaler Punchout', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let app: FastifyInstance;

  let ownerCookie = '';
  let advisorCookie = '';
  let shopBCookie = '';
  let recallFetchCalls = 0;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v112-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v112-'));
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
    await seedObjectiveCatalogs(adminPool);

    appPool = createDbPool(appUrl, { max: 4 });
    portalPool = createDbPool(portalUrl, { max: 2 });

    const nhtsaStub = Object.assign(new NhtsaVehicleProvider(), {
      decodeVin: async (vin: string) => ({
        providerId: 'nhtsa-stub',
        vin,
        vinCheckDigitValid: true,
        decoded: true,
        year: 2021,
        make: 'HONDA',
        model: 'ACCORD',
        trim: 'EX-L',
        engine: '1.5L I4 Turbo',
        transmission: 'CVT',
        drivetrain: 'FWD',
        gvwr: null,
        rawPayload: null,
      }),
      getSafetyAlerts: async (ymm: { make: string; model: string; year: number }) => {
        recallFetchCalls += 1;
        return {
          recalls: [
            {
              campaignNumber: `25V-${ymm.year}-01`,
              component: 'FUEL SYSTEM',
              summary: 'Inspection recall for high-pressure fuel pump seal.',
              consequence: 'Fuel leak',
              remedy: 'Replace pump seal',
              reportReceivedDate: '2025-02-15',
              parkIt: false,
              parkOutside: false,
            },
          ],
          tsbSummaries: [],
          vinSpecificRecallVerified: false,
          degraded: false,
        };
      },
    });

    const tsbFeedStub: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('redirect-ssrf')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://169.254.169.254/latest/meta-data' },
        });
      }
      const tsv = [
        'NHTSA_ID\tTSB_ID\tDATE_REC\tMFR_COMM_TYPE\tCOMP\tUNUSED\tMAKE\tMODEL\tMODEL_YEAR\tCOMPONENT\tSUMMARY',
        '11009901\tSB-2024-88A\t20240501\tTSB\tENG\t\tHONDA\tACCORD\t2021\tENGINE AND ENGINE COOLING\tUpdated PCM software calibration for cold-start misfire.',
        '11009902\tSB-2024-89B\t20240615\tTSB\tBRK\t\tTOYOTA\tCAMRY\t2021\tSERVICE BRAKES\tRear caliper slide pin grease update.',
        'MALFORMED_MISSING_COLS',
      ].join('\n');
      return new Response(tsv, {
        status: 200,
        headers: { 'content-type': 'text/tab-separated-values' },
      });
    };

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
      complaintsFetcher: async () => [
        {
          components: 'SERVICE BRAKES',
          summary: 'Premature rear pad wear under city driving.',
          crash: false,
          fire: false,
        },
      ],
      tsbFeedFetcher: tsbFeedStub,
    });
    app = built.app;

    const [loginOwner, loginAdv, loginB] = await Promise.all([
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
        payload: { email: 'advisor@shopb.local', password: 'demo1234' },
      }),
    ]);

    expect(loginOwner.statusCode).toBe(200);
    expect(loginAdv.statusCode).toBe(200);
    expect(loginB.statusCode).toBe(200);

    ownerCookie = extractSetCookie(loginOwner.headers);
    advisorCookie = extractSetCookie(loginAdv.headers);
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

  it('serves 120+ objective specs, maintenance due evaluation, cached NHTSA recalls, and blocks cross-tenant dossier lookups', async () => {
    // 1. Catalog list confirms 120+ specs seeded
    const specsRes = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/specs?limit=150',
      headers: { cookie: advisorCookie },
    });
    expect(specsRes.statusCode).toBe(200);
    const specsJson = specsRes.json();
    expect(specsJson.total).toBeGreaterThanOrEqual(120);
    expect(specsJson.items.some((s: { transmission_fluid_spec: string | null }) => Boolean(s.transmission_fluid_spec))).toBe(true);

    // 2. Upsert spec with transmission_fluid_spec, brake_fluid_spec, fuel_type
    const upsertSpecRes = await app.inject({
      method: 'POST',
      url: '/v1/vehicle-specs',
      headers: { cookie: advisorCookie },
      payload: {
        year_from: 2020,
        year_to: 2024,
        make: 'HONDA',
        model: 'ACCORD',
        engine: '1.5L I4 Turbo',
        oil_viscosity: '0W-20 Synthetic',
        oil_capacity_quarts: '3.7',
        transmission_fluid_spec: 'Honda HCF-2 CVT Fluid',
        brake_fluid_spec: 'DOT 3',
        fuel_type: 'GASOLINE',
      },
    });
    expect(upsertSpecRes.statusCode).toBe(201);
    expect(upsertSpecRes.json().spec.transmission_fluid_spec).toBe('Honda HCF-2 CVT Fluid');

    // Legacy V1.8 endpoint keeps working
    const legacyLookup = await app.inject({
      method: 'GET',
      url: '/v1/vehicle-specs/lookup?year=2021&make=HONDA&model=ACCORD',
      headers: { cookie: advisorCookie },
    });
    expect(legacyLookup.statusCode).toBe(200);
    expect(legacyLookup.json().matched).toBe(true);
    expect(legacyLookup.json().spec.brake_fluid_spec).toBe('DOT 3');

    // 3. Vehicle Dossier evaluates DUE_NOW maintenance at 60,000 mi and caches recalls (2nd hit avoids live NHTSA call)
    const callsBefore = recallFetchCalls;
    const dossierRes1 = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/dossier?year=2021&make=HONDA&model=ACCORD&mileage=60000&q=brake',
      headers: { cookie: advisorCookie },
    });
    expect(dossierRes1.statusCode).toBe(200);
    const d1 = VehicleDossierResponseSchema.parse(dossierRes1.json());
    expect(d1.vin_specific_recall_verified).toBe(false);
    expect(d1.recalls_cache_hit).toBe(false);
    expect(recallFetchCalls).toBe(callsBefore + 1);
    expect(d1.maintenance_intervals.some((m) => m.due_status === 'DUE_NOW')).toBe(true);
    expect(d1.specs?.transmission_fluid_spec).toBe('Honda HCF-2 CVT Fluid');

    const dossierRes2 = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/dossier?year=2021&make=HONDA&model=ACCORD&mileage=60000',
      headers: { cookie: advisorCookie },
    });
    expect(dossierRes2.statusCode).toBe(200);
    const d2 = VehicleDossierResponseSchema.parse(dossierRes2.json());
    expect(d2.recalls_cache_hit).toBe(true);
    expect(recallFetchCalls).toBe(callsBefore + 1);

    // 4. Cross-tenant RO dossier returns 404
    const crossRoDossier = await app.inject({
      method: 'GET',
      url: `/v1/data-hub/dossier?ro_id=${seed.shopBRoId}`,
      headers: { cookie: advisorCookie },
    });
    expect(crossRoDossier.statusCode).toBe(404);
  });

  it('enforces NHTSA ODI SSRF allowlisting, parses bulk TSV TSBs, and enforces 428 commercial labor gates', async () => {
    // 1. SSRF URL rejections
    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data',
      'https://evil.example.com/odi/ffdd/tsbs.txt',
      'https://static.nhtsa.gov/other/bad.txt',
    ]) {
      const badSync = await app.inject({
        method: 'POST',
        url: '/v1/data-hub/nhtsa/sync',
        headers: { cookie: ownerCookie },
        payload: { feed_url: badUrl },
      });
      expect(badSync.statusCode).toBe(400);
    }

    // Redirect off static.nhtsa.gov blocked
    const redirectBlocked = await app.inject({
      method: 'POST',
      url: '/v1/data-hub/nhtsa/sync',
      headers: { cookie: ownerCookie },
      payload: { feed_url: 'https://static.nhtsa.gov/odi/ffdd/tsbs/redirect-ssrf.txt' },
    });
    expect(redirectBlocked.statusCode).toBe(400);
    expect(redirectBlocked.json().code).toBe('INVALID_FEED_URL');

    // 2. Valid NHTSA ODI flat-file sync parses & upserts records cleanly
    const goodSync = await app.inject({
      method: 'POST',
      url: '/v1/data-hub/nhtsa/sync',
      headers: { cookie: ownerCookie },
      payload: {
        feed_url: 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt',
        max_records: 50,
      },
    });
    expect(goodSync.statusCode).toBe(200);
    const syncRun = goodSync.json().sync_run;
    expect(syncRun.status).toBe('SUCCEEDED');
    expect(syncRun.parsed_count).toBe(2);
    expect(syncRun.upserted_count).toBe(2);
    expect(syncRun.skipped_malformed_count).toBe(1);

    const tsbSearch = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/tsbs?make=HONDA&model=ACCORD&q=cold-start',
      headers: { cookie: advisorCookie },
    });
    expect(tsbSearch.statusCode).toBe(200);
    expect(tsbSearch.json().items.some((t: { tsb_id: string }) => t.tsb_id === 'SB-2024-88A')).toBe(true);
    expect(tsbSearch.json().last_sync_run?.status).toBe('SUCCEEDED');

    // 3. Explicit commercial labor provider returns 428 without credentials
    const unconfiguredLabor = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/labor/search?q=brake&provider=motor_daas',
      headers: { cookie: advisorCookie },
    });
    expect(unconfiguredLabor.statusCode).toBe(428);
    expect(unconfiguredLabor.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    // Unfiltered search degrades gracefully and returns built-in sources + statuses
    const builtInLabor = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/labor/search?q=brake',
      headers: { cookie: advisorCookie },
    });
    expect(builtInLabor.statusCode).toBe(200);
    const parsedLabor = UnifiedLaborSearchResponseSchema.parse(builtInLabor.json());
    expect(parsedLabor.provider_statuses.some((p) => p.provider === 'motor_daas' && !p.configured)).toBe(true);

    // Configuring motor_daas via /v1/shop/integrations passes 428 gate & appears in settings
    const putMotor = await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/motor_daas',
      headers: { cookie: ownerCookie },
      payload: {
        is_active: true,
        api_key: 'motor-test-api-key-9999',
        partner_id: 'motor-partner-01',
      },
    });
    expect(putMotor.statusCode).toBe(200);

    const configuredLabor = await app.inject({
      method: 'GET',
      url: '/v1/data-hub/labor/search?q=brake&provider=motor_daas',
      headers: { cookie: advisorCookie },
    });
    expect(configuredLabor.statusCode).toBe(200);
    expect(
      configuredLabor
        .json()
        .provider_statuses.find((p: { provider: string }) => p.provider === 'motor_daas')
        ?.configured,
    ).toBe(true);

    const settingsRes = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: ownerCookie },
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(
      settingsRes.json().adapters_status.some(
        (a: { id: string; configured: boolean }) => a.id === 'motor_daas' && a.configured === true,
      ),
    ).toBe(true);
  });

  it('enforces wholesaler LIVE 428 gate, SafeHttpUrl, SANDBOX cart import w/ BigInt core exclusion, 409 double-import guard, commission ledger & om_portal 42501', async () => {
    // 1. LIVE mode fails with 428 without partner credentials
    const liveDenied = await app.inject({
      method: 'POST',
      url: '/v1/wholesaler/punchout/sessions',
      headers: { cookie: advisorCookie },
      payload: { provider: 'partstech', mode: 'LIVE', ro_id: seed.shopARoIds[0] },
    });
    expect(liveDenied.statusCode).toBe(428);
    expect(liveDenied.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    // Unsafe callback_url fails Zod validation (400)
    const unsafeUrlRes = await app.inject({
      method: 'POST',
      url: '/v1/wholesaler/punchout/sessions',
      headers: { cookie: advisorCookie },
      payload: {
        provider: 'partstech',
        mode: 'SANDBOX',
        callback_url: 'javascript:alert(1)',
      },
    });
    expect(unsafeUrlRes.statusCode).toBe(400);

    // 2. Create SANDBOX punchout session attached to a Shop A RO
    const targetRoId = seed.shopARoIds[0]!;
    const roBeforeRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${targetRoId}`,
      headers: { cookie: advisorCookie },
    });
    expect(roBeforeRes.statusCode).toBe(200);
    const roBefore = roBeforeRes.json();
    const versionBefore = Number(roBefore.ro.version);
    const jobId = roBefore.jobs[0].id as string;

    const sbSessionRes = await app.inject({
      method: 'POST',
      url: '/v1/wholesaler/punchout/sessions',
      headers: { cookie: advisorCookie },
      payload: {
        provider: 'partstech',
        mode: 'SANDBOX',
        ro_id: targetRoId,
        job_id: jobId,
        callback_url: 'https://shop.example.com/punchout/return',
      },
    });
    expect(sbSessionRes.statusCode).toBe(201);
    const sbBody = sbSessionRes.json();
    expect(sbBody.sandbox_warning).toContain('SANDBOX');
    const sessionId = sbBody.session.id as string;

    // Status exposes providers and recent_sessions
    const statusRes = await app.inject({
      method: 'GET',
      url: '/v1/wholesaler/status',
      headers: { cookie: advisorCookie },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().recent_sessions.some((s: { id: string }) => s.id === sessionId)).toBe(true);

    // 3. Missing Idempotency-Key returns 400
    const missingIdem = await app.inject({
      method: 'POST',
      url: `/v1/wholesaler/punchout/sessions/${sessionId}/import`,
      headers: { cookie: advisorCookie },
      payload: {
        ro_id: targetRoId,
        job_id: jobId,
        items: [
          {
            sku: 'PT-CAL-CORE-01',
            description: 'Reman Caliper w/ Core',
            part_condition: 'REBUILT',
            qty: 1,
            unit_cost_cents: 12000,
            core_cost_cents: 4000,
          },
        ],
      },
    });
    expect(missingIdem.statusCode).toBe(400);
    expect(missingIdem.json().code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // 4. Import cart with Idempotency-Key -> verifies BigInt core exclusion + RO version increment + PO creation
    const settingsBefore = await app.inject({
      method: 'GET',
      url: '/v1/shop/settings',
      headers: { cookie: ownerCookie },
    });
    const partsMatrix = settingsBefore.json().parts_matrix;
    const expectedSellCents = partsMatrix
      ? Number(calculatePartSellPrice(12000n, parsePartsMatrixRow(partsMatrix)).unitSellCents)
      : 12000;
    const sellWithCoreCheck = partsMatrix
      ? Number(calculatePartSellPrice(12000n + 4000n, parsePartsMatrixRow(partsMatrix)).unitSellCents)
      : 16000;
    expect(expectedSellCents).toBeLessThan(sellWithCoreCheck);

    const importRes = await app.inject({
      method: 'POST',
      url: `/v1/wholesaler/punchout/sessions/${sessionId}/import`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'whs-cart-idem-1' },
      payload: {
        ro_id: targetRoId,
        job_id: jobId,
        items: [
          {
            sku: 'PT-CAL-CORE-01',
            description: 'Reman Caliper w/ Core',
            part_condition: 'REBUILT',
            qty: 1,
            unit_cost_cents: 12000,
            core_cost_cents: 4000,
          },
        ],
      },
    });
    expect(importRes.statusCode).toBe(201);
    const imported = ImportWholesalerCartResponseSchema.parse(importRes.json());
    expect(imported.ro_updated).toBe(true);
    expect(imported.purchase_order.po_source).toBe('PARTSTECH');
    expect(imported.purchase_order.is_sandbox).toBe(true);
    expect(imported.imported_lines[0]!.computed_unit_sell_cents).toBe(expectedSellCents);

    // Verify RO version incremented and line item core_price_cents === 4000 (not marked up)
    const roAfterRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${targetRoId}`,
      headers: { cookie: advisorCookie },
    });
    const roAfter = roAfterRes.json();
    expect(roAfter.ro.version).toBe(versionBefore + 1);
    const importedRoLine = roAfter.line_items.find(
      (l: { sku: string | null }) => l.sku === 'PT-CAL-CORE-01',
    );
    expect(importedRoLine).toBeTruthy();
    expect(importedRoLine.unit_price_cents).toBe(expectedSellCents);
    expect(importedRoLine.core_cost_cents).toBe(4000);
    expect(importedRoLine.core_price_cents).toBe(4000);

    // 5. Same Idempotency-Key replays cleanly; DIFFERENT Idempotency-Key returns 409 PUNCHOUT_ALREADY_IMPORTED
    const replayRes = await app.inject({
      method: 'POST',
      url: `/v1/wholesaler/punchout/sessions/${sessionId}/import`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'whs-cart-idem-1' },
      payload: {
        ro_id: targetRoId,
        job_id: jobId,
        items: [
          {
            sku: 'PT-CAL-CORE-01',
            description: 'Reman Caliper w/ Core',
            part_condition: 'REBUILT',
            qty: 1,
            unit_cost_cents: 12000,
            core_cost_cents: 4000,
          },
        ],
      },
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.json().idempotent_replay).toBe(true);

    const doubleImport = await app.inject({
      method: 'POST',
      url: `/v1/wholesaler/punchout/sessions/${sessionId}/import`,
      headers: { cookie: advisorCookie, 'idempotency-key': 'whs-cart-idem-2' },
      payload: {
        ro_id: targetRoId,
        job_id: jobId,
        items: [
          {
            sku: 'PT-CAL-CORE-01',
            description: 'Reman Caliper w/ Core',
            part_condition: 'REBUILT',
            qty: 1,
            unit_cost_cents: 12000,
            core_cost_cents: 4000,
          },
        ],
      },
    });
    expect(doubleImport.statusCode).toBe(409);
    expect(doubleImport.json().code).toBe('PUNCHOUT_ALREADY_IMPORTED');

    // 6. Commission Ledger reports sandbox spend and estimated fee cleanly
    const ledgerRes = await app.inject({
      method: 'GET',
      url: '/v1/wholesaler/commissions',
      headers: { cookie: ownerCookie },
    });
    expect(ledgerRes.statusCode).toBe(200);
    const ledger = WholesalerCommissionLedgerResponseSchema.parse(ledgerRes.json());
    expect(ledger.summary.sandbox_parts_spend_cents).toBeGreaterThanOrEqual(12000);
    expect(ledger.summary.total_po_count).toBeGreaterThanOrEqual(1);

    // 7. Shop B RLS isolation & om_portal 42501 privilege revocation across all 5 V1.12 tables
    const shopBStatus = await app.inject({
      method: 'GET',
      url: '/v1/wholesaler/status',
      headers: { cookie: shopBCookie },
    });
    expect(shopBStatus.statusCode).toBe(200);
    expect(shopBStatus.json().recent_sessions.some((s: { id: string }) => s.id === sessionId)).toBe(false);

    const v112Tables = [
      'vehicle_maintenance_schedules',
      'nhtsa_tsb_records',
      'nhtsa_recall_records',
      'nhtsa_sync_runs',
      'wholesaler_punchout_sessions',
    ];
    for (const tbl of v112Tables) {
      await expect(portalPool.query(`SELECT COUNT(*) FROM public.${tbl}`)).rejects.toThrow(
        /permission denied/i,
      );
    }
  });
});
