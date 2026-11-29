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
  withTenantTx,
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

describe('OpenMechanic V1.14 ALLDATA Repair Info Engine (Wiring SVGs, SOP/FSM, Torque Progress, Confirmed Fixes, Commercial Hydrate, RLS)', () => {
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

  let hydrateNextSvgMode: 'safe' | 'xss' = 'safe';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v114-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v114-'));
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

    const hydrateFetchStub: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/procedures')) {
        return new Response(
          JSON.stringify({
            procedures: [
              {
                title: 'Commercial Coolant Thermostat R&R',
                system_category: 'COOLING',
                estimated_hours: 1.4,
                cautions: [{ severity: 'WARNING', text: 'Allow engine to cool completely.' }],
                special_tools: ['Vacuum Coolant Refill Kit'],
                torque_specs: [{ fastener: 'Thermostat Housing Bolts', spec_nm: 12 }],
                steps: [{ step_number: 1, title: 'Drain Coolant', instruction: 'Open petcock cleanly.' }],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/wiring-diagrams')) {
        const svgContent =
          hydrateNextSvgMode === 'xss'
            ? '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
            : '<svg viewBox="0 0 320 120" xmlns="http://www.w3.org/2000/svg"><path d="M10 60 L300 60" stroke="#2563eb" stroke-width="3" data-wire-id="W1"/></svg>';
        return new Response(
          JSON.stringify({
            diagrams: [
              {
                title: 'Partner Cooling Fan Relay Circuit',
                system_category: 'COOLING',
                svg_content: svgContent,
                pinouts: [],
                wire_legend: [],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          locations: [
            {
              component_name: 'ECT Sensor G62',
              connector_id: 'C204',
              bay_zone: 'Rear Cylinder Head Coolant Flange',
              access_notes: 'Remove intake resonator duct for clear tool reach.',
              harness_route: 'Top engine harness branch.',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const built = await buildApp({
      config,
      appPool,
      portalPool,
      mediaStore: new LocalDiskMediaStore(mediaDir),
      hydrateFetchFn: hydrateFetchStub,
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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await portalPool?.end();
    await appPool?.end();
    await adminPool?.end();
    if (dataDir && existsSync(dataDir)) {
      try {
        execFileSync(resolvePgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'pipe',
        });
      } catch {
        // Ignore shutdown races during test teardown
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('serves built-in global wiring schematics (5), repair SOPs (12), and SAE J2012 DTC trees (12)', async () => {
    const [wiringRes, procRes, dtcRes] = await Promise.all([
      app.inject({ method: 'GET', url: '/v1/repair-info/wiring-diagrams', headers: { cookie: advisorCookie } }),
      app.inject({ method: 'GET', url: '/v1/repair-info/procedures', headers: { cookie: advisorCookie } }),
      app.inject({ method: 'GET', url: '/v1/repair-info/dtc-trees', headers: { cookie: advisorCookie } }),
    ]);

    expect(wiringRes.statusCode).toBe(200);
    expect(wiringRes.json().total).toBeGreaterThanOrEqual(5);
    expect(wiringRes.json().items[0].svg_content).toContain('<svg');

    expect(procRes.statusCode).toBe(200);
    expect(procRes.json().total).toBeGreaterThanOrEqual(12);

    expect(dtcRes.statusCode).toBe(200);
    expect(dtcRes.json().items.length).toBeGreaterThanOrEqual(12);
    const codes = (dtcRes.json().items as Array<{ dtc_code: string }>).map((d) => d.dtc_code);
    expect(codes).toContain('P0420');
    expect(codes).toContain('P0171');
  });

  it('rejects all malicious SVG XSS attack vectors with 422 UNSAFE_SVG_CONTENT and enforces tenant delete/read boundaries', async () => {
    const maliciousVectors: Array<{ name: string; svg: string }> = [
      {
        name: 'script tag',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      },
      {
        name: 'onload event handler',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10" onload="alert(1)"/></svg>',
      },
      {
        name: 'foreignObject html payload',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body><p>xss</p></body></foreignObject></svg>',
      },
      {
        name: 'javascript href uri',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><use href="javascript:alert(1)"/></svg>',
      },
      {
        name: 'external https use href',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#a"/></svg>',
      },
      {
        name: 'DOCTYPE entity declaration',
        svg: '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
      },
      {
        name: 'CDATA section',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[text{fill:red}]]></style></svg>',
      },
      {
        name: 'numeric entity obfuscation & CSS backslash',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><style>path{background:\\75 rl(https://evil.example/a)}</style><use href="&#x23;a"/></svg>',
      },
    ];

    for (const vec of maliciousVectors) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/repair-info/wiring-diagrams',
        headers: { cookie: advisorCookie },
        payload: {
          title: `Bad SVG (${vec.name})`,
          system_category: 'GENERAL',
          diagram_format: 'SVG',
          svg_content: vec.svg,
        },
      });
      expect(res.statusCode, `Vector ${vec.name} should fail 422`).toBe(422);
      expect(res.json().code).toBe('UNSAFE_SVG_CONTENT');
    }

    // Valid custom SVG upload + pinouts succeeds 201
    const createOk = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/wiring-diagrams',
      headers: { cookie: advisorCookie },
      payload: {
        title: 'Shop A Auxiliary Trailer Brake Controller Circuit',
        system_category: 'ABS_CHASSIS',
        make: 'Ford',
        model: 'F-150',
        year_from: 2021,
        year_to: 2024,
        diagram_format: 'SVG',
        svg_content:
          '<svg viewBox="0 0 400 180" xmlns="http://www.w3.org/2000/svg"><rect x="20" y="30" width="100" height="60" fill="none" stroke="currentColor" stroke-width="2"/><path d="M120 60 L300 60" stroke="#2563eb" stroke-width="4" fill="none" data-wire-id="W_TRL_BLU"/></svg>',
        pinouts_jsonb: [
          {
            connector_id: 'C210',
            connector_name: 'Trailer Brake Module Plug',
            pin_number: '3',
            wire_id: 'W_TRL_BLU',
            wire_color: 'BLU',
            circuit_name: 'Trailer Electric Brake Output',
            signal_type: 'PWM_OUTPUT',
            expected_voltage: '0-12V modulated',
          },
        ],
        wire_legend_jsonb: [
          {
            wire_id: 'W_TRL_BLU',
            color_code: 'BLU',
            color_hex: '#2563eb',
            gauge_awg: '12 AWG',
            circuit_label: 'Electric Brake Feed',
            fuse_rating: '30A',
          },
        ],
      },
    });
    expect(createOk.statusCode).toBe(201);
    const customId = createOk.json().diagram.id as string;

    // Shop B cannot read or delete Shop A's custom diagram
    const shopBGet = await app.inject({
      method: 'GET',
      url: `/v1/repair-info/wiring-diagrams/${customId}`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBGet.statusCode).toBe(404);

    const shopBDel = await app.inject({
      method: 'DELETE',
      url: `/v1/repair-info/wiring-diagrams/${customId}`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBDel.statusCode).toBe(404);

    // Built-in global diagram cannot be deleted by a shop
    const listBuiltIn = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/wiring-diagrams',
      headers: { cookie: advisorCookie },
    });
    const builtIn = (listBuiltIn.json().items as Array<{ id: string; shop_id: string | null }>).find(
      (i) => i.shop_id === null,
    )!;
    const delBuiltIn = await app.inject({
      method: 'DELETE',
      url: `/v1/repair-info/wiring-diagrams/${builtIn.id}`,
      headers: { cookie: advisorCookie },
    });
    expect(delBuiltIn.statusCode).toBe(404);

    // Shop A can delete its own diagram
    const shopADel = await app.inject({
      method: 'DELETE',
      url: `/v1/repair-info/wiring-diagrams/${customId}`,
      headers: { cookie: advisorCookie },
    });
    expect(shopADel.statusCode).toBe(200);
  });

  it('imports procedures from tenant-isolated shop_fsm_documents and persists RO step/torque progress', async () => {
    const manualRes = await app.inject({
      method: 'POST',
      url: '/v1/manuals',
      headers: { cookie: advisorCookie },
      payload: {
        title: 'Shop A 2021 Accord Front Knuckle & Brake SOP',
        make: 'Honda',
        model_year_range: '2018-2022',
        content_text: [
          'WARNING: Support vehicle on rated jack stands before removing wheel.',
          'Special Tool: 19mm Impact Socket, Calibrated Torque Wrench',
          '1. Remove caliper anchor bolts.',
          'Caliper Bracket Bolt: 85 ft-lb',
          '2. Install new rotor and verify lateral runout.',
        ].join('\n'),
      },
    });
    expect(manualRes.statusCode).toBe(201);
    const manualId = manualRes.json().manual.id as string;

    // Cross-tenant FSM import must reject 404 MANUAL_NOT_FOUND
    const crossImport = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/procedures/import-fsm',
      headers: { cookie: shopBCookie },
      payload: { fsm_document_id: manualId, system_category: 'BRAKES' },
    });
    expect(crossImport.statusCode).toBe(404);
    expect(crossImport.json().code).toBe('MANUAL_NOT_FOUND');

    // Shop A import parses cautions, special tools, torque specs & steps
    const okImport = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/procedures/import-fsm',
      headers: { cookie: advisorCookie },
      payload: {
        fsm_document_id: manualId,
        system_category: 'BRAKES',
        estimated_hours: 1.5,
      },
    });
    expect(okImport.statusCode).toBe(201);
    const proc = okImport.json().procedure;
    expect(proc.source_type).toBe('FSM_IMPORT');
    expect(proc.cautions_jsonb.length).toBeGreaterThanOrEqual(1);
    expect(proc.special_tools_jsonb.length).toBeGreaterThanOrEqual(1);
    expect(proc.torque_specs_jsonb.length).toBeGreaterThanOrEqual(1);
    expect(proc.steps_jsonb.length).toBeGreaterThanOrEqual(2);

    // Save & read RO procedure progress
    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 65100,
        customer_concern: 'Front brake pulsation during highway stops',
      },
    });
    expect(roRes.statusCode).toBe(201);
    const roId = roRes.json().repair_order.id as string;

    const nowIso = new Date().toISOString();
    const putProg = await app.inject({
      method: 'PUT',
      url: `/v1/repair-info/ros/${roId}/procedures/${proc.id}/progress`,
      headers: { cookie: advisorCookie },
      payload: {
        completed_steps_jsonb: [{ step_number: 1, completed_at: nowIso }],
        recorded_torques_jsonb: [
          {
            fastener: 'Caliper Bracket Bolt',
            target_spec: '85 ft-lb',
            actual_value: 85,
            unit: 'FT_LB',
            in_spec: true,
            recorded_at: nowIso,
          },
        ],
        notes: 'Blue threadlocker applied per shop checklist',
      },
    });
    expect(putProg.statusCode).toBe(200);
    expect(putProg.json().progress.completed_steps_jsonb).toHaveLength(1);
    expect(putProg.json().progress.recorded_torques_jsonb[0].in_spec).toBe(true);

    const shopBProg = await app.inject({
      method: 'GET',
      url: `/v1/repair-info/ros/${roId}/procedures/${proc.id}/progress`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBProg.statusCode).toBe(404);
  });

  it('auto-harvests confirmed fixes once per (ro, dtc) on INVOICED/CLOSED without cost/PII leaks and adds confirmed fixes to RO with exact pricing', async () => {
    const roRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 65300,
        customer_concern: 'Check engine light on with rough warm idle',
      },
    });
    expect(roRes.statusCode).toBe(201);
    const roId = roRes.json().repair_order.id as string;

    const dviRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/inspection`,
      headers: { cookie: advisorCookie },
      payload: { template_name: 'Quick Check' },
    });
    expect(dviRes.statusCode).toBe(201);
    const inspectionId = (dviRes.json().inspection?.id ?? dviRes.json().id) as string;

    const dtcRes = await app.inject({
      method: 'POST',
      url: `/v1/inspections/${inspectionId}/dtcs`,
      headers: { cookie: advisorCookie },
      payload: {
        code: 'P0420',
        description: 'Catalyst System Efficiency Below Threshold',
        status: 'ACTIVE',
      },
    });
    expect(dtcRes.statusCode).toBe(201);

    const jobRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/jobs`,
      headers: { cookie: advisorCookie },
      payload: { title: 'Replace Bank 1 Downstream O2 Sensor' },
    });
    const jobId = jobRes.json().job.id as string;

    const liLabor = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: jobId,
        line_type: 'REPAIR_LABOR',
        description: 'O2 Sensor Diagnostic & Replacement',
        qty: 1,
        billed_hours: 1.5,
      },
    });
    expect(liLabor.statusCode).toBe(201);

    const liPart = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/line-items`,
      headers: { cookie: advisorCookie },
      payload: {
        job_id: jobId,
        line_type: 'PART',
        description: 'Denso Oxygen Sensor B1S2',
        sku: 'DEN-234-4902',
        brand: 'Denso',
        qty: 1,
        unit_cost_cents: 8200,
        unit_price_cents: 16500,
        core_cost_cents: 2500,
      },
    });
    expect(liPart.statusCode).toBe(201);

    const revRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/revisions`,
      headers: { cookie: advisorCookie },
      payload: { revision_reason: 'Initial estimate', send_method: 'IN_PERSON' },
    });
    expect(revRes.statusCode).toBe(201);

    const authRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/authorizations`,
      headers: { cookie: advisorCookie },
      payload: {
        ro_revision_id: revRes.json().revision.id,
        channel: 'IN_PERSON_SIGN',
        authorizer_name: 'Elena Vance',
        authorizer_contact: '+14155550199',
        authorized_job_ids: [jobId],
        declined_job_ids: [],
      },
    });
    expect(authRes.statusCode).toBe(201);

    const finRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${roId}/finalize-invoice`,
      headers: { cookie: advisorCookie },
      payload: { odometer_out: 65302 },
    });
    expect(finRes.statusCode).toBe(201);
    const invoice = finRes.json().invoice;

    // Auto-harvested P0420 confirmed_fix exists with ZERO cost fields
    const listFixes1 = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/confirmed-fixes?dtc_code=P0420',
      headers: { cookie: advisorCookie },
    });
    expect(listFixes1.statusCode).toBe(200);
    const harvested = (
      listFixes1.json().items as Array<{
        id: string;
        source_ro_id: string | null;
        is_auto_harvested: boolean;
        verified_parts_jsonb: Array<Record<string, unknown>>;
      }>
    ).find((f) => f.source_ro_id === roId);
    expect(harvested).toBeTruthy();
    expect(harvested!.is_auto_harvested).toBe(true);
    expect(harvested!.verified_parts_jsonb[0]).not.toHaveProperty('unit_cost_cents');
    expect(harvested!.verified_parts_jsonb[0]).not.toHaveProperty('core_cost_cents');
    expect(harvested!.verified_parts_jsonb[0]?.['unit_price_cents']).toBe(16500);

    // Closing RO via full payment must remain idempotent (still 1 harvested row for source_ro_id)
    const payRes = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${invoice.id}/payments`,
      headers: { cookie: advisorCookie, 'idempotency-key': `pay-v114-${invoice.id}` },
      payload: {
        provider: 'MANUAL_TERMINAL',
        tender_type: 'CASH',
        amount_cents: Number(invoice.balance_due_cents),
      },
    });
    expect(payRes.statusCode).toBe(201);

    const listFixes2 = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/confirmed-fixes?dtc_code=P0420',
      headers: { cookie: advisorCookie },
    });
    const harvestedAfterClose = (
      listFixes2.json().items as Array<{ source_ro_id: string | null }>
    ).filter((f) => f.source_ro_id === roId);
    expect(harvestedAfterClose).toHaveLength(1);

    // Locked RO rejects add-to-ro 422 RO_LOCKED
    const lockedAdd = await app.inject({
      method: 'POST',
      url: `/v1/repair-info/confirmed-fixes/${harvested!.id}/add-to-ro`,
      headers: { cookie: advisorCookie },
      payload: { ro_id: roId },
    });
    expect(lockedAdd.statusCode).toBe(422);
    expect(lockedAdd.json().code).toBe('RO_LOCKED');

    // Open target RO rejects stale version 409 and accepts valid add-to-ro 201
    const targetRoRes = await app.inject({
      method: 'POST',
      url: '/v1/repair-orders',
      headers: { cookie: advisorCookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        odometer_in: 65400,
        customer_concern: 'Repeat P0420 diagnostic check',
      },
    });
    const targetRo = targetRoRes.json().repair_order;

    const staleAdd = await app.inject({
      method: 'POST',
      url: `/v1/repair-info/confirmed-fixes/${harvested!.id}/add-to-ro`,
      headers: { cookie: advisorCookie },
      payload: { ro_id: targetRo.id, expected_version: targetRo.version + 99 },
    });
    expect(staleAdd.statusCode).toBe(409);
    expect(staleAdd.json().code).toBe('VERSION_CONFLICT');

    const okAdd = await app.inject({
      method: 'POST',
      url: `/v1/repair-info/confirmed-fixes/${harvested!.id}/add-to-ro`,
      headers: { cookie: advisorCookie },
      payload: { ro_id: targetRo.id, expected_version: targetRo.version },
    });
    expect(okAdd.statusCode).toBe(201);
    expect(okAdd.json().added_lines_count).toBeGreaterThanOrEqual(2);
    expect(okAdd.json().version).toBe(targetRo.version + 1);

    const targetDetail = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${targetRo.id}`,
      headers: { cookie: advisorCookie },
    });
    const partLine = (
      targetDetail.json().line_items as Array<{
        line_type: string;
        inventory_item_id: string | null;
        unit_price_cents: number;
      }>
    ).find((l) => l.line_type === 'PART');
    expect(partLine?.inventory_item_id).toBeNull();
    expect(partLine?.unit_price_cents).toBe(16500);
  });

  it('enforces 428 PARTNER_CREDENTIALS_REQUIRED in LIVE commercial hydrate, 403 scraping firewall, 422 SVG XSS gate, and explicit SANDBOX preview', async () => {
    const liveFail = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/commercial/hydrate',
      headers: { cookie: ownerCookie },
      payload: {
        provider: 'motor_daas',
        mode: 'LIVE',
        year: 2021,
        make: 'Honda',
        model: 'Accord',
        keyword: 'thermostat',
      },
    });
    expect(liveFail.statusCode).toBe(428);
    expect(liveFail.json().code).toBe('PARTNER_CREDENTIALS_REQUIRED');

    const sandboxOk = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/commercial/hydrate',
      headers: { cookie: ownerCookie },
      payload: {
        provider: 'motor_daas',
        mode: 'SANDBOX',
        kind: 'all',
        year: 2021,
        make: 'Honda',
        model: 'Accord',
        keyword: 'thermostat',
      },
    });
    expect(sandboxOk.statusCode).toBe(200);
    expect(sandboxOk.json().is_sandbox).toBe(true);
    expect(sandboxOk.json().sandbox_warning).toContain('SANDBOX');
    expect(sandboxOk.json().procedures.length).toBeGreaterThanOrEqual(1);
    expect(sandboxOk.json().wiring_diagrams.length).toBeGreaterThanOrEqual(1);
    expect(sandboxOk.json().component_locations.length).toBeGreaterThanOrEqual(1);

    // Scraping host configured in base_url -> 403 SCRAPING_FORBIDDEN
    await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/autodata',
      headers: { cookie: ownerCookie },
      payload: {
        account_label: 'Forbidden Host Test',
        config: {
          api_key: ['ad', 'test', '1234'].join('_'),
          base_url: 'https://www.alldata.com/proxy',
        },
      },
    });
    const scrapeBlocked = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/commercial/hydrate',
      headers: { cookie: ownerCookie },
      payload: {
        provider: 'autodata',
        mode: 'LIVE',
        year: 2021,
        make: 'Honda',
        model: 'Accord',
      },
    });
    expect(scrapeBlocked.statusCode).toBe(403);
    expect(scrapeBlocked.json().code).toBe('SCRAPING_FORBIDDEN');

    // Valid MOTOR DaaS creds: unsafe SVG fails 422, clean SVG succeeds 200
    await app.inject({
      method: 'PUT',
      url: '/v1/shop/integrations/motor_daas',
      headers: { cookie: ownerCookie },
      payload: {
        account_label: 'Shop A MOTOR License',
        config: {
          api_key: ['md', 'key', 'demo', '9999'].join('_'),
          partner_id: 'PARTNER-A-01',
        },
      },
    });

    hydrateNextSvgMode = 'xss';
    const liveXssBlocked = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/commercial/hydrate',
      headers: { cookie: ownerCookie },
      payload: {
        provider: 'motor_daas',
        mode: 'LIVE',
        kind: 'wiring',
        year: 2021,
        make: 'Honda',
        model: 'Accord',
      },
    });
    expect(liveXssBlocked.statusCode).toBe(422);
    expect(liveXssBlocked.json().code).toBe('UNSAFE_SVG_CONTENT');

    hydrateNextSvgMode = 'safe';
    const liveOk = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/commercial/hydrate',
      headers: { cookie: ownerCookie },
      payload: {
        provider: 'motor_daas',
        mode: 'LIVE',
        kind: 'all',
        year: 2021,
        make: 'Honda',
        model: 'Accord',
        keyword: 'thermostat',
      },
    });
    expect(liveOk.statusCode).toBe(200);
    expect(liveOk.json().is_sandbox).toBe(false);
    expect(liveOk.json().wiring_diagrams[0].svg_content).toContain('<svg');
  });

  it('enforces cross-tenant RLS and om_portal 42501 isolation on all five 0014 tables', async () => {
    // Shop B cannot see Shop A confirmed fixes (even demo seeded ones)
    const shopBFixes = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/confirmed-fixes',
      headers: { cookie: shopBCookie },
    });
    expect(shopBFixes.statusCode).toBe(200);
    expect(shopBFixes.json().items).toHaveLength(0);

    // Shop B can see global built-ins but not Shop A custom procedures
    const shopACustomProc = await app.inject({
      method: 'POST',
      url: '/v1/repair-info/procedures',
      headers: { cookie: advisorCookie },
      payload: {
        title: 'Shop A Private Diagnostic Check',
        system_category: 'DIAGNOSTICS',
        steps_jsonb: [{ step_number: 1, title: 'Inspect', instruction: 'Inspect harness.' }],
      },
    });
    expect(shopACustomProc.statusCode).toBe(201);
    const procAId = shopACustomProc.json().procedure.id as string;

    const shopBProcRead = await app.inject({
      method: 'GET',
      url: `/v1/repair-info/procedures/${procAId}`,
      headers: { cookie: shopBCookie },
    });
    expect(shopBProcRead.statusCode).toBe(404);

    // om_app verifies global built-in visibility while Shop B sees zero Shop A rows
    await withTenantTx(appPool, seed.shopBId, seed.advisorBId, async (client) => {
      const cf = await client.query('SELECT count(*) AS cnt FROM confirmed_fixes');
      expect(Number(cf.rows[0]?.cnt ?? 0)).toBe(0);
    });

    // om_portal receives 42501 on all 5 V1.14 tables
    for (const tbl of [
      'repair_wiring_diagrams',
      'repair_procedures',
      'ro_procedure_progress',
      'dtc_diagnostic_trees',
      'confirmed_fixes',
    ]) {
      await expect(portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
