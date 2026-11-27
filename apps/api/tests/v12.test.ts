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

describe('OpenMechanic V1.2 Owner Command Center API (Reports, CRM/Fleet, Schedule & Comms, RLS)', () => {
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
    dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-v12-'));
    mediaDir = mkdtempSync(join(tmpdir(), 'om-media-v12-'));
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

  it('computes Shop KPIs, Technician Payroll + CSV w/ CA Labor Code § 226.2 disclaimer, and Fleet AR Aging', async () => {
    const kpiRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/kpi',
      headers: { cookie: shopACookie },
    });
    expect(kpiRes.statusCode).toBe(200);
    const kpi = kpiRes.json();
    expect(kpi.from).toBeTruthy();
    expect(kpi.to).toBeTruthy();
    expect(kpi.ro_count).toBeGreaterThanOrEqual(4);
    expect(kpi.closed_invoice_count).toBeGreaterThanOrEqual(1);
    expect(kpi.total_revenue_cents).toBeGreaterThan(0);
    expect(kpi.effective_labor_rate_cents).toBeGreaterThan(0);
    expect(typeof kpi.parts_gp_bps).toBe('number');
    expect(typeof kpi.total_gp_bps).toBe('number');
    expect(kpi.open_wip_count).toBeGreaterThanOrEqual(1);

    const payrollRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/payroll',
      headers: { cookie: shopACookie },
    });
    expect(payrollRes.statusCode).toBe(200);
    const payroll = payrollRes.json();
    expect(payroll.payrollDisclaimer).toContain('226.2');
    expect(payroll.payroll_disclaimer).toContain('226.2');
    expect(payroll.technicians.length).toBeGreaterThanOrEqual(1);
    expect(payroll.technicians[0].tech_name).toBeTruthy();
    expect(typeof payroll.technicians[0].billed_hours).toBe('number');
    expect(typeof payroll.technicians[0].flagged_hours).toBe('number');

    const csvRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/payroll.csv',
      headers: { cookie: shopACookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('CA Labor Code');
    expect(csvRes.body).toContain('226.2');
    expect(csvRes.body).toContain('tech_user_id,full_name,email,billed_hours');

    const arRes = await app.inject({
      method: 'GET',
      url: '/v1/reports/ar-aging',
      headers: { cookie: shopACookie },
    });
    expect(arRes.statusCode).toBe(200);
    const ar = arRes.json();
    expect(ar.as_of).toBeTruthy();
    expect(ar.total_ar_cents).toBeGreaterThanOrEqual(100215);
    expect(ar.rows.length).toBeGreaterThanOrEqual(1);
    const fleetRow = ar.rows.find(
      (r: { customer_name: string }) => r.customer_name.includes('North Bay Fleet'),
    );
    expect(fleetRow).toBeDefined();
    expect(fleetRow.customer_type).toBe('FLEET');
    expect(fleetRow.payment_terms_days).toBe(30);
    expect(fleetRow.current_cents).toBe(100215);
    expect(fleetRow.open_invoice_count).toBeGreaterThanOrEqual(1);
  });

  it('supports Fleet CRM search, customer timeline, vehicle history/rate override w/ optimistic lock, and declined-work re-quote', async () => {
    const fleetListRes = await app.inject({
      method: 'GET',
      url: '/v1/customers?q=North%20Bay&type=FLEET',
      headers: { cookie: shopACookie },
    });
    expect(fleetListRes.statusCode).toBe(200);
    const fleetCustomers = fleetListRes.json().customers;
    expect(fleetCustomers.length).toBe(1);
    const fleetCustomer = fleetCustomers[0];
    expect(fleetCustomer.display_name).toContain('North Bay Fleet');
    expect(fleetCustomer.open_ar_cents).toBe(100215);
    expect(fleetCustomer.vehicles.length).toBeGreaterThanOrEqual(1);

    const fleetTimelineRes = await app.inject({
      method: 'GET',
      url: `/v1/customers/${fleetCustomer.id}/timeline`,
      headers: { cookie: shopACookie },
    });
    expect(fleetTimelineRes.statusCode).toBe(200);
    const fleetTimeline = fleetTimelineRes.json();
    expect(fleetTimeline.customer.display_name).toContain('North Bay Fleet');
    expect(fleetTimeline.open_invoices.length).toBeGreaterThanOrEqual(1);
    expect(fleetTimeline.repair_orders.length).toBeGreaterThanOrEqual(1);
    expect(fleetTimeline.repair_orders[0].vehicle_label).toBeTruthy();

    const silveradoId = fleetCustomer.vehicles[0].id as string;
    const vehHistoryRes = await app.inject({
      method: 'GET',
      url: `/v1/vehicles/${silveradoId}/history`,
      headers: { cookie: shopACookie },
    });
    expect(vehHistoryRes.statusCode).toBe(200);
    const vehHistory = vehHistoryRes.json();
    expect(vehHistory.vehicle.override_labor_rate_cents).toBe(16500);
    expect(vehHistory.customer.display_name).toContain('North Bay Fleet');
    expect(vehHistory.repair_orders.length).toBeGreaterThanOrEqual(1);

    const patchVehRes = await app.inject({
      method: 'PATCH',
      url: `/v1/vehicles/${silveradoId}`,
      headers: { cookie: shopACookie },
      payload: {
        expected_version: vehHistory.vehicle.version,
        override_labor_rate_cents: 17000,
        odometer_last: 51250,
      },
    });
    expect(patchVehRes.statusCode).toBe(200);
    expect(patchVehRes.json().vehicle.override_labor_rate_cents).toBe(17000);
    expect(patchVehRes.json().vehicle.odometer_last).toBe(51250);

    const staleVehRes = await app.inject({
      method: 'PATCH',
      url: `/v1/vehicles/${silveradoId}`,
      headers: { cookie: shopACookie },
      payload: {
        expected_version: vehHistory.vehicle.version,
        override_labor_rate_cents: 15000,
      },
    });
    expect(staleVehRes.statusCode).toBe(409);

    // Re-quote Shop A's seeded declined job on RO #1002 (seed.shopARoIds[1])
    const ro2DetailRes = await app.inject({
      method: 'GET',
      url: `/v1/repair-orders/${seed.shopARoIds[1]}`,
      headers: { cookie: shopACookie },
    });
    expect(ro2DetailRes.statusCode).toBe(200);
    const ro2Detail = ro2DetailRes.json();
    const declinedJob = ro2Detail.jobs.find(
      (j: { approval_status: string }) => j.approval_status === 'DECLINED',
    );
    expect(declinedJob).toBeDefined();

    const custTimelineRes = await app.inject({
      method: 'GET',
      url: `/v1/customers/${ro2Detail.ro.customer_id}/timeline`,
      headers: { cookie: shopACookie },
    });
    expect(custTimelineRes.statusCode).toBe(200);
    const custTimeline = custTimelineRes.json();
    expect(custTimeline.declined_jobs.length).toBeGreaterThanOrEqual(1);
    expect(custTimeline.declined_jobs[0].estimated_total_cents).toBeGreaterThan(0);

    const requoteRes = await app.inject({
      method: 'POST',
      url: `/v1/repair-orders/${seed.shopARoIds[1]}/requote-declined`,
      headers: { cookie: shopACookie },
      payload: { job_id: declinedJob.id },
    });
    expect(requoteRes.statusCode).toBe(201);
    const requote = requoteRes.json();
    expect(requote.created_new_ro).toBe(true);
    expect(requote.ro.lane_status).toBe('INTAKE');
    expect(requote.job.approval_status).toBe('PENDING');
    expect(requote.job.title).toBe(declinedJob.title);
    expect(requote.financial_summary.grand_total_cents).toBeGreaterThan(0);
  });

  it('manages Bay Appointments, atomic Check-In -> INTAKE RO, and Advisor Two-Way Comms', async () => {
    const listApptRes = await app.inject({
      method: 'GET',
      url: '/v1/appointments?bay_label=Bay%201',
      headers: { cookie: shopACookie },
    });
    expect(listApptRes.statusCode).toBe(200);
    expect(listApptRes.json().appointments.length).toBeGreaterThanOrEqual(1);

    const createApptRes = await app.inject({
      method: 'POST',
      url: '/v1/appointments',
      headers: { cookie: shopACookie },
      payload: {
        customer_id: seed.customerAId,
        vehicle_id: seed.vehicleAId,
        bay_label: 'Bay 2',
        scheduled_start: new Date(Date.now() + 24 * 3600_000).toISOString(),
        scheduled_end: new Date(Date.now() + 26 * 3600_000).toISOString(),
        estimated_hours: 2.0,
        is_waiter: true,
        concern_summary: 'Brake squeak & 60k service check',
      },
    });
    expect(createApptRes.statusCode).toBe(201);
    const appt = createApptRes.json().appointment;

    const patchApptRes = await app.inject({
      method: 'PATCH',
      url: `/v1/appointments/${appt.id}`,
      headers: { cookie: shopACookie },
      payload: {
        expected_version: appt.version,
        status: 'CONFIRMED',
        bay_label: 'Bay 3',
      },
    });
    expect(patchApptRes.statusCode).toBe(200);
    expect(patchApptRes.json().appointment.status).toBe('CONFIRMED');
    expect(patchApptRes.json().appointment.bay_label).toBe('Bay 3');

    const checkInRes = await app.inject({
      method: 'POST',
      url: `/v1/appointments/${appt.id}/check-in`,
      headers: { cookie: shopACookie },
      payload: { key_tag: 'TAG-309', odometer_in: 61400 },
    });
    expect(checkInRes.statusCode).toBe(201);
    const checkedIn = checkInRes.json();
    expect(checkedIn.appointment.status).toBe('CHECKED_IN');
    expect(checkedIn.repair_order.lane_status).toBe('INTAKE');
    expect(checkedIn.repair_order.key_tag).toBe('TAG-309');
    expect(checkedIn.repair_order.odometer_in).toBe(61400);

    // Idempotent repeat check-in returns same RO without creating duplicate
    const repeatCheckInRes = await app.inject({
      method: 'POST',
      url: `/v1/appointments/${appt.id}/check-in`,
      headers: { cookie: shopACookie },
      payload: {},
    });
    expect(repeatCheckInRes.statusCode).toBe(200);
    expect(repeatCheckInRes.json().repair_order.id).toBe(checkedIn.repair_order.id);

    const listMsgRes = await app.inject({
      method: 'GET',
      url: '/v1/messages?unread_only=true',
      headers: { cookie: shopACookie },
    });
    expect(listMsgRes.statusCode).toBe(200);
    const unreadMsgs = listMsgRes.json().messages;
    expect(unreadMsgs.length).toBeGreaterThanOrEqual(1);
    const firstUnread = unreadMsgs[0];

    const markReadRes = await app.inject({
      method: 'PATCH',
      url: `/v1/messages/${firstUnread.id}/read`,
      headers: { cookie: shopACookie },
      payload: {},
    });
    expect(markReadRes.statusCode).toBe(200);
    expect(markReadRes.json().message.read_at).toBeTruthy();

    const sendMsgRes = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { cookie: shopACookie },
      payload: {
        ro_id: checkedIn.repair_order.id,
        customer_id: seed.customerAId,
        channel: 'SMS',
        body: 'Your vehicle is checked into Bay 3 under TAG-309.',
      },
    });
    expect(sendMsgRes.statusCode).toBe(201);
    expect(sendMsgRes.json().message.direction).toBe('OUTBOUND');
    expect(sendMsgRes.json().smsShareUri).toContain('sms:');
  });

  it('enforces cross-tenant RLS isolation on V1.2 routes and blocks DELETE on customer_messages for om_app', async () => {
    const shopBAppts = await app.inject({
      method: 'GET',
      url: '/v1/appointments',
      headers: { cookie: shopBCookie },
    });
    expect(shopBAppts.statusCode).toBe(200);
    expect(shopBAppts.json().appointments).toHaveLength(0);

    const shopBMessages = await app.inject({
      method: 'GET',
      url: '/v1/messages',
      headers: { cookie: shopBCookie },
    });
    expect(shopBMessages.statusCode).toBe(200);
    expect(shopBMessages.json().messages).toHaveLength(0);

    const shopBAr = await app.inject({
      method: 'GET',
      url: '/v1/reports/ar-aging',
      headers: { cookie: shopBCookie },
    });
    expect(shopBAr.statusCode).toBe(200);
    expect(shopBAr.json().rows).toHaveLength(0);

    const crossTimeline = await app.inject({
      method: 'GET',
      url: `/v1/customers/${seed.customerAId}/timeline`,
      headers: { cookie: shopBCookie },
    });
    expect(crossTimeline.statusCode).toBe(404);

    const crossVehicle = await app.inject({
      method: 'GET',
      url: `/v1/vehicles/${seed.vehicleAId}/history`,
      headers: { cookie: shopBCookie },
    });
    expect(crossVehicle.statusCode).toBe(404);

    // Direct SQL DELETE on customer_messages as om_app must fail (42501 insufficient_privilege)
    let deleteErrCode = '';
    try {
      await withTenantTx(appPool, seed.shopAId, seed.advisorAId, async (client) => {
        await client.query('DELETE FROM customer_messages');
      });
    } catch (err) {
      deleteErrCode = (err as { code?: string }).code ?? '';
    }
    expect(deleteErrCode).toBe('42501');
  });
});
