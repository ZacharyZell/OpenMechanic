import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  CustomerApprovalPreviewDtoSchema,
  FleetPortalInvoiceDetailDtoSchema,
  FleetPortalSnapshotDTOSchema,
  PortalApprovalDTOSchema,
  PublicKioskPhotoUploadResponseSchema,
  TechShiftStateDtoSchema,
} from '@openmechanic/contracts';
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

// Valid 1x1 PNG pixel
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

describe('OpenMechanic V1.25 (Z70) Dad-Proof UX Hardening API', () => {
  let dataDir: string;
  let mediaDir: string;
  let adminPool: Pool;
  let appPool: Pool;
  let portalPool: Pool;
  let seed: SeedResult;
  let config: ApiConfig;
  let app: FastifyInstance;

  let ownerCookie = '';
  let advisorCookie = '';
  let techCookie = '';

  let fleetToken = '';
  let fleetPendingRoId = '';
  let fleetPendingRevId = '';
  let fleetInvoiceId = '';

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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v125-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v125-'));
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

    ownerCookie = await loginAs('owner@multishop.local', 'demo1234', seed.shopAId);
    advisorCookie = await loginAs('advisor@shopa.local', 'demo1234', seed.shopAId);
    techCookie = await loginAs('tech@shopa.local', 'demo1234', seed.shopAId);

    // Ensure a valid fleet portal token + pending approval + paid/open invoice exist for Fleet Portal assertions
    const fleetAcct = await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (c) => {
      const custRes = await c.query<{ id: string }>(
        `SELECT id FROM customers WHERE shop_id = $1 AND (is_fleet = true OR customer_type = 'FLEET') LIMIT 1`,
        [seed.shopAId],
      );
      const custId = custRes.rows[0]!.id;
      const invRes = await c.query<{ id: string }>(
        `SELECT i.id
         FROM invoices i
         JOIN repair_orders ro ON ro.id = i.ro_id
         WHERE i.shop_id = $1 AND ro.customer_id = $2 AND i.status <> 'VOIDED'
         LIMIT 1`,
        [seed.shopAId, custId],
      );
      const revRes = await c.query<{ ro_id: string; id: string }>(
        `SELECT r.ro_id, r.id
         FROM ro_revisions r
         JOIN repair_orders ro ON ro.id = r.ro_id
         WHERE ro.shop_id = $1 AND ro.customer_id = $2 AND r.status = 'SENT'
         ORDER BY r.created_at DESC LIMIT 1`,
        [seed.shopAId, custId],
      );
      return {
        custId,
        invId: invRes.rows[0]?.id ?? '',
        pendingRoId: revRes.rows[0]?.ro_id ?? '',
        pendingRevId: revRes.rows[0]?.id ?? '',
      };
    });
    fleetInvoiceId = fleetAcct.invId;
    fleetPendingRoId = fleetAcct.pendingRoId;
    fleetPendingRevId = fleetAcct.pendingRevId;

    const tokRes = await app.inject({
      method: 'POST',
      url: `/v1/fleet/accounts/${fleetAcct.custId}/portal-tokens`,
      headers: { cookie: ownerCookie },
      payload: {
        label: 'V1.25 Fleet QA Link',
        can_approve_estimates: true,
        can_view_statements: true,
        can_view_dot_compliance: true,
        expires_in_days: 30,
      },
    });
    expect(tokRes.statusCode).toBe(201);
    fleetToken = tokRes.json().raw_token as string;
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
        // Ignore
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
    if (mediaDir && existsSync(mediaDir)) {
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });

  it('supports Tech Shift Clock-In/Out & Breaks atomically, computes pending week pay, and enforces TECH 403 on admin routes', async () => {
    // Clock in (safe idempotent if seed already has a shift open or creates fresh shift)
    const inRes = await app.inject({
      method: 'POST',
      url: '/v1/tech/shift/clock-in',
      headers: { cookie: techCookie },
      payload: { notes: 'Morning bay arrival' },
    });
    expect([200, 201]).toContain(inRes.statusCode);
    const inState = TechShiftStateDtoSchema.parse({
      active_shift: inRes.json().active_shift,
      active_break: inRes.json().active_break,
      today_clocked_minutes: inRes.json().today_clocked_minutes,
      current_week_pending: inRes.json().current_week_pending,
      payroll_notice: inRes.json().payroll_notice,
    });
    expect(inState.active_shift).toBeTruthy();
    expect(inState.active_shift!.entry_kind).toBe('SHIFT_CLOCK');

    // Start REST_BREAK -> switch to MEAL_BREAK -> break-end -> clock-out
    const restRes = await app.inject({
      method: 'POST',
      url: '/v1/tech/shift/break-start',
      headers: { cookie: techCookie },
      payload: { break_kind: 'REST_BREAK' },
    });
    expect([200, 201]).toContain(restRes.statusCode);
    expect(restRes.json().active_break.entry_kind).toBe('REST_BREAK');

    const mealRes = await app.inject({
      method: 'POST',
      url: '/v1/tech/shift/break-start',
      headers: { cookie: techCookie },
      payload: { break_kind: 'MEAL_BREAK' },
    });
    expect(mealRes.statusCode).toBe(201);
    expect(mealRes.json().active_break.entry_kind).toBe('MEAL_BREAK');

    const endBreak = await app.inject({
      method: 'POST',
      url: '/v1/tech/shift/break-end',
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(endBreak.statusCode).toBe(200);
    expect(endBreak.json().active_break).toBeNull();

    const tcRes = await app.inject({
      method: 'GET',
      url: '/v1/tech/timecard',
      headers: { cookie: techCookie },
    });
    expect(tcRes.statusCode).toBe(200);
    expect(tcRes.json().current_week_pending.flagged_hours).toBeGreaterThanOrEqual(0);
    expect(tcRes.json().payroll_notice).toBeTruthy();

    const outRes = await app.inject({
      method: 'POST',
      url: '/v1/tech/shift/clock-out',
      headers: { cookie: techCookie },
      payload: {},
    });
    expect(outRes.statusCode).toBe(200);
    expect(outRes.json().active_shift).toBeNull();
    expect(outRes.json().active_break).toBeNull();

    // TECH RBAC checks: blocked on admin/counter routes, allowed on diagnostics/bay
    for (const [method, url, payload] of [
      ['POST', '/v1/import/dry-run', { csv_text: 'a,b\n1,2' }],
      ['PATCH', '/v1/shop/settings', { shop: { name: 'Hacked' } }],
      ['GET', '/v1/golive/readiness', undefined],
      ['GET', '/v1/enterprise/rollup', undefined],
      ['GET', '/v1/reports/payroll', undefined],
    ] as const) {
      const r = await app.inject({
        method,
        url,
        headers: { cookie: techCookie },
        ...(payload ? { payload } : {}),
      });
      expect(r.statusCode).toBe(403);
    }

    const techRepairInfo = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/procedures',
      headers: { cookie: techCookie },
    });
    expect(techRepairInfo.statusCode).toBe(200);
  });

  it('enforces HD Torque Safety Gate, DTC fallback, phone normalization, retail terms, unified cores, dispatch WIP/kiosk, approval preview, and realistic tech efficiency', async () => {
    // 1. HD vehicle Torque Safety Gate on generic SOP
    const hdProcRes = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/procedures?make=Ford&model=Transit%20350%20HD',
      headers: { cookie: techCookie },
    });
    expect(hdProcRes.statusCode).toBe(200);
    const procs = hdProcRes.json().items as Array<Record<string, unknown>>;
    const genericProc = procs.find((p) => p['is_generic_sop'] === true);
    if (genericProc) {
      expect(genericProc['torque_verified_for_vehicle']).toBe(false);
      expect(String(genericProc['torque_safety_warning'])).toContain('Generic SOP Template');
      const specs = genericProc['torque_specs_jsonb'] as Array<Record<string, unknown>>;
      for (const s of specs) {
        expect(s['spec_ft_lb']).toBeNull();
        expect(s['spec_nm']).toBeNull();
        expect(String(s['sequence_note'])).toContain('Verify OEM spec');
      }
    }

    // 2. DTC trees + confirmed-fixes cross-vehicle fallback on Transit 350 HD P0420
    const dtcRes = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/dtc-trees?dtc_code=P0420&make=Ford&model=Transit%20350%20HD',
      headers: { cookie: techCookie },
    });
    expect(dtcRes.statusCode).toBe(200);
    expect(dtcRes.json().items.length).toBeGreaterThanOrEqual(1);
    expect(dtcRes.json().generic_matches).toBeGreaterThanOrEqual(1);

    const fixRes = await app.inject({
      method: 'GET',
      url: '/v1/repair-info/confirmed-fixes?dtc_code=P0420&make=Ford&model=Transit%20350%20HD',
      headers: { cookie: techCookie },
    });
    expect(fixRes.statusCode).toBe(200);
    expect(fixRes.json().items.length).toBeGreaterThanOrEqual(1);

    // 3. Customer phone normalization + invalid rejection
    const custOk = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        first_name: 'Messy',
        last_name: 'Phone',
        phone_e164: '(415) 555-8899',
      },
    });
    expect(custOk.statusCode).toBe(201);
    expect(custOk.json().customer.phone_e164).toBe('+14155558899');

    const custBad = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: { cookie: advisorCookie },
      payload: {
        first_name: 'Short',
        last_name: 'Phone',
        phone_e164: '123',
      },
    });
    expect(custBad.statusCode).toBe(400);
    expect(custBad.json().code).toBe('INVALID_PHONE_NUMBER');

    // 4. Retail customer Elena Vance statement uses payment_terms_days = 0 (Due on Receipt)
    const custSearch = await app.inject({
      method: 'GET',
      url: '/v1/customers?q=Vance',
      headers: { cookie: advisorCookie },
    });
    expect(custSearch.statusCode).toBe(200);
    const elena = (custSearch.json().customers as Array<Record<string, unknown>>).find(
      (c) => c['last_name'] === 'Vance',
    );
    if (elena) {
      const stmtRes = await app.inject({
        method: 'GET',
        url: `/v1/customers/${elena['id']}/statement`,
        headers: { cookie: advisorCookie },
      });
      expect(stmtRes.statusCode).toBe(200);
      expect(stmtRes.json().summary.net_terms_days).toBe(0);
    }

    // 5. Reports: KPI invoiced vs open WIP separation, AR overdue flag, and non-inflated tech efficiency
    const kpiRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/kpi',
      headers: { cookie: ownerCookie },
    });
    expect(kpiRes.statusCode).toBe(200);
    expect(kpiRes.json().invoiced_revenue_cents).toBe(kpiRes.json().invoiced_total_cents);
    expect(kpiRes.json().estimated_pipeline_cents).toBe(kpiRes.json().total_revenue_cents);

    const payrollRep = await app.inject({
      method: 'GET',
      url: '/v1/reports/payroll',
      headers: { cookie: ownerCookie },
    });
    expect(payrollRep.statusCode).toBe(200);
    const techs = payrollRep.json().technicians as Array<Record<string, unknown>>;
    expect(techs.length).toBeGreaterThanOrEqual(1);
    for (const t of techs) {
      expect(typeof t['clocked_incomplete']).toBe('boolean');
      expect(Number(t['efficiency_pct'])).toBeLessThan(300);
    }

    const arRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/ar-aging',
      headers: { cookie: ownerCookie },
    });
    expect(arRes.statusCode).toBe(200);
    for (const acct of arRes.json().accounts as Array<Record<string, unknown>>) {
      expect(typeof acct['has_overdue']).toBe('boolean');
      expect(typeof acct['net_terms_days']).toBe('number');
    }

    // 6. Unified /v1/core-returns includes parts_core_returns & summary
    const coresRes = await app.inject({
      method: 'GET',
      url: '/v1/core-returns',
      headers: { cookie: advisorCookie },
    });
    expect(coresRes.statusCode).toBe(200);
    expect(coresRes.json().summary.open_count).toBeGreaterThanOrEqual(1);

    // 7. Dispatch includes open_wip_cents + pending_kiosk_dropoffs, & RO approval preview
    const dispatchRes = await app.inject({
      method: 'GET',
      url: '/v1/dispatch',
      headers: { cookie: advisorCookie },
    });
    expect(dispatchRes.statusCode).toBe(200);
    expect(typeof dispatchRes.json().open_wip_cents).toBe('number');
    expect(Array.isArray(dispatchRes.json().pending_kiosk_dropoffs)).toBe(true);

    if (fleetPendingRoId) {
      const prevRes = await app.inject({
        method: 'GET',
        url: `/v1/repair-orders/${fleetPendingRoId}/approval-preview`,
        headers: { cookie: advisorCookie },
      });
      expect(prevRes.statusCode).toBe(200);
      CustomerApprovalPreviewDtoSchema.parse({
        ro_id: prevRes.json().ro_id,
        ro_number: prevRes.json().ro_number,
        ro_revision_id: prevRes.json().ro_revision_id,
        revision_number: prevRes.json().revision_number,
        customer_name: prevRes.json().customer_name,
        recipient_phone: prevRes.json().recipient_phone,
        recipient_email: prevRes.json().recipient_email,
        magic_link_url: prevRes.json().magic_link_url,
        sms_preview_text: prevRes.json().sms_preview_text,
        parts_subtotal_cents: prevRes.json().parts_subtotal_cents,
        labor_subtotal_cents: prevRes.json().labor_subtotal_cents,
        fees_subtotal_cents: prevRes.json().fees_subtotal_cents,
        discount_cents: prevRes.json().discount_cents,
        tax_cents: prevRes.json().tax_cents,
        grand_total_cents: prevRes.json().grand_total_cents,
        job_count: prevRes.json().job_count,
      });

      const reissueRes = await app.inject({
        method: 'POST',
        url: `/v1/repair-orders/${fleetPendingRoId}/reissue-approval-link`,
        headers: { cookie: advisorCookie },
        payload: { expires_in_hours: 48 },
      });
      expect(reissueRes.statusCode).toBe(201);
      expect(reissueRes.json().portalPath).toMatch(/^\/approve\//);
    }
  });

  it('reconciles portal brakes & tax, serves kiosk walkaround photos with nosniff + FORCE RLS, normalizes booking phone, and upgrades Fleet Portal DTOs', async () => {
    // 1. Customer approval portal RO #1001 token -> measurements.brakes matches 2mm & tax > 0
    const portalRes = await app.inject({
      method: 'GET',
      url: '/v1/portal/shopA_valid_portal_token_256bit_entropy_seed_value',
    });
    expect(portalRes.statusCode).toBe(200);
    const portalDto = PortalApprovalDTOSchema.parse(portalRes.json());
    expect(portalDto.measurements?.brakes?.fl_mm).toBe(2);
    expect(portalDto.measurements?.brakes?.fr_mm).toBe(2);
    expect(portalDto.revision.tax_cents).toBeGreaterThan(0);

    // 2. Public Kiosk photo upload (raw PNG magic bytes) + blob fetch + invalid rejection + om_portal 42501
    const badPhoto = await app.inject({
      method: 'POST',
      url: '/v1/public/kiosk/genuine-motors/photos',
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from('not-a-real-png-just-xss-<script>alert(1)</script>'),
    });
    expect(badPhoto.statusCode).toBe(400);
    expect(badPhoto.json().code).toBe('UNSUPPORTED_IMAGE_FORMAT');

    const okPhoto = await app.inject({
      method: 'POST',
      url: '/v1/public/kiosk/genuine-motors/photos',
      headers: { 'content-type': 'image/png' },
      payload: TINY_PNG_BUFFER,
    });
    expect(okPhoto.statusCode).toBe(201);
    const photoMeta = PublicKioskPhotoUploadResponseSchema.parse(okPhoto.json());
    expect(photoMeta.mime_type).toBe('image/png');
    expect(photoMeta.url_or_key).toContain(`/v1/public/kiosk/genuine-motors/photos/${photoMeta.photo_id}`);

    const getPhoto = await app.inject({
      method: 'GET',
      url: `/v1/public/kiosk/genuine-motors/photos/${photoMeta.photo_id}`,
    });
    expect(getPhoto.statusCode).toBe(200);
    expect(getPhoto.headers['x-content-type-options']).toBe('nosniff');
    expect(getPhoto.headers['content-type']).toBe('image/png');

    // Direct om_portal query against kiosk_walkaround_photos must fail with 42501
    let portalPgErr: string | undefined;
    try {
      await portalPool.query('SELECT id FROM kiosk_walkaround_photos LIMIT 1');
    } catch (err) {
      portalPgErr = (err as { code?: string }).code;
    }
    expect(portalPgErr).toBe('42501');

    // 3. Public booking GET open_slot_count + E.164 normalization / rejection
    const bookGet = await app.inject({
      method: 'GET',
      url: '/v1/public/book/genuine-motors',
    });
    expect(bookGet.statusCode).toBe(200);
    expect(typeof bookGet.json().open_slot_count).toBe('number');
    expect(bookGet.json().shop.business_hours).toBeTruthy();

    const firstOpenSlot = (bookGet.json().slots as Array<{ start: string; available: boolean }>).find(
      (s) => s.available,
    );
    if (firstOpenSlot) {
      const bookBadPhone = await app.inject({
        method: 'POST',
        url: '/v1/public/book/genuine-motors/requests',
        payload: {
          first_name: 'Bob',
          last_name: 'Customer',
          phone: '555',
          make: 'Toyota',
          model: 'Camry',
          concern_summary: 'Oil service',
          scheduled_start: firstOpenSlot.start,
        },
      });
      expect(bookBadPhone.statusCode).toBe(400);

      const bookOk = await app.inject({
        method: 'POST',
        url: '/v1/public/book/genuine-motors/requests',
        payload: {
          first_name: 'Bob',
          last_name: 'Customer',
          phone: '415-555-2211',
          make: 'Toyota',
          model: 'Camry',
          concern_summary: 'Oil service',
          scheduled_start: firstOpenSlot.start,
        },
      });
      expect(bookOk.statusCode).toBe(201);
      expect(bookOk.json().appointment.request_ref).toBeTruthy();
      await withTenantTx(adminPool, seed.shopAId, seed.multiShopOwnerId, async (c) => {
        const custPhone = await c.query<{ phone_e164: string }>(
          `SELECT phone_e164 FROM customers WHERE shop_id = $1 AND phone_e164 = '+14155552211' LIMIT 1`,
          [seed.shopAId],
        );
        expect(custPhone.rows[0]?.phone_e164).toBe('+14155552211');
      });
    }

    // 4. Fleet Portal: active_ro exposed, sorted OVERDUE first, plain-English PO error, invoice detail endpoint
    const fleetSnapRes = await app.inject({
      method: 'GET',
      url: `/v1/public/fleet/${fleetToken}`,
    });
    expect(fleetSnapRes.statusCode).toBe(200);
    const fleetSnap = FleetPortalSnapshotDTOSchema.parse(fleetSnapRes.json());
    expect(fleetSnap.vehicles.some((v) => v.active_ro !== null && v.active_ro !== undefined)).toBe(true);

    if (fleetPendingRoId && fleetPendingRevId) {
      const badPo = await app.inject({
        method: 'POST',
        url: `/v1/public/fleet/${fleetToken}/approvals`,
        payload: {
          ro_id: fleetPendingRoId,
          ro_revision_id: fleetPendingRevId,
          decision: 'APPROVED',
          fleet_po_number: 'PO-901',
          authorizer_name: 'Gary Plumber',
          authorizer_contact: 'gary@fleet.example',
        },
      });
      expect(badPo.statusCode).toBe(422);
      expect(badPo.json().code).toBe('INVALID_FLEET_PO_FORMAT');
      expect(badPo.json().message).toContain('NBF-PO-2026-01');
      expect(badPo.json().message).not.toContain('^[0-9]');
    }

    if (fleetInvoiceId) {
      const invDetailRes = await app.inject({
        method: 'GET',
        url: `/v1/public/fleet/${fleetToken}/invoices/${fleetInvoiceId}`,
      });
      expect(invDetailRes.statusCode).toBe(200);
      const parsedInv = FleetPortalInvoiceDetailDtoSchema.parse(invDetailRes.json());
      expect(parsedInv.invoice.invoice_id).toBe(fleetInvoiceId);
      expect(parsedInv.lines.length).toBeGreaterThanOrEqual(1);
    }
  }, 25_000);
});
