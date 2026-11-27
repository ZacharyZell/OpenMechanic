import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CustomerTypeSchema,
  NhtsaVehicleProvider,
  OdometerUnitSchema,
  OldPartsReturnPrefSchema,
  normalizeVin,
  validateVinCheckDigit,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toSafeNumber } from '../financial-service.js';

const VinDecodeBodySchema = z.object({
  vin: z.string().trim().min(1).max(32),
  include_safety_alerts: z.boolean().optional().default(true),
});

const CreateCustomerBodySchema = z.object({
  customer_type: CustomerTypeSchema.optional().default('RETAIL'),
  first_name: z.string().trim().min(1),
  last_name: z.string().trim().min(1),
  company_name: z.string().trim().nullable().optional(),
  phone_e164: z.string().trim().nullable().optional(),
  email: z.string().email().nullable().optional(),
  sms_opt_in: z.boolean().optional().default(false),
  tax_exempt: z.boolean().optional().default(false),
  tax_exempt_cert_no: z.string().trim().nullable().optional(),
  fee_exempt: z.boolean().optional().default(false),
  payment_terms_days: z.union([z.literal(0), z.literal(15), z.literal(30)]).optional().default(0),
});

const CreateVehicleBodySchema = z.object({
  customer_id: z.string().uuid(),
  vin: z.string().trim().max(32).nullable().optional(),
  license_plate: z.string().trim().nullable().optional(),
  plate_state: z.string().trim().max(4).nullable().optional(),
  year: z.number().int().min(1900).max(2100).nullable().optional(),
  make: z.string().trim().nullable().optional(),
  model: z.string().trim().nullable().optional(),
  trim: z.string().trim().nullable().optional(),
  engine: z.string().trim().nullable().optional(),
  transmission: z.string().trim().nullable().optional(),
  drivetrain: z.string().trim().nullable().optional(),
  gvwr: z.string().trim().nullable().optional(),
  odometer_last: z.number().int().nonnegative().nullable().optional(),
  odometer_unit: OdometerUnitSchema.optional().default('MI'),
  nhtsa_decode_jsonb: z.record(z.string(), z.unknown()).nullable().optional(),
  override_labor_rate_cents: z.number().int().nonnegative().nullable().optional(),
  notes: z.string().nullable().optional(),
});

const CreateRoBodySchema = z.object({
  customer_id: z.string().uuid(),
  vehicle_id: z.string().uuid(),
  lead_tech_user_id: z.string().uuid().nullable().optional(),
  bay_label: z.string().trim().nullable().optional(),
  key_tag: z.string().trim().nullable().optional(),
  is_waiter: z.boolean().optional().default(false),
  fleet_po_number: z.string().trim().nullable().optional(),
  odometer_in: z.number().int().nonnegative().nullable().optional(),
  customer_concern: z.string().trim().nullable().optional(),
  old_parts_return_pref: OldPartsReturnPrefSchema.optional().default('NOT_REQUESTED'),
  promised_at: z.string().datetime({ offset: true }).nullable().optional(),
  create_initial_job: z.boolean().optional().default(true),
  initial_job_title: z.string().trim().optional(),
});

export function registerIntakeRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  nhtsaProvider: NhtsaVehicleProvider = new NhtsaVehicleProvider({ timeoutMs: 2500 }),
): void {
  app.post('/v1/intake/vin-decode', async (request, reply) => {
    requireAuth(request, ctx.config);
    const body = VinDecodeBodySchema.parse(request.body);
    const vin = normalizeVin(body.vin);
    const checkDigitValid = validateVinCheckDigit(vin);

    const decoded = await nhtsaProvider.decodeVin(vin);
    let safetyAlerts = null;
    if (
      body.include_safety_alerts &&
      decoded.decoded &&
      decoded.year &&
      decoded.make &&
      decoded.model
    ) {
      safetyAlerts = await nhtsaProvider.getSafetyAlerts({
        year: decoded.year,
        make: decoded.make,
        model: decoded.model,
      });
    }

    return reply.send({
      vin,
      vin_check_digit_valid: checkDigitValid,
      decode: decoded,
      safety_alerts: safetyAlerts,
    });
  });

  app.get('/v1/customers', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string };
    const q = query.q?.trim();

    const customers = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (q) {
        const res = await client.query(
          `SELECT id, shop_id, customer_type, first_name, last_name, company_name,
                  phone_e164, email, sms_opt_in, tax_exempt, tax_exempt_cert_no,
                  fee_exempt, fleet_credit_limit_cents, payment_terms_days, version
           FROM customers
           WHERE first_name ILIKE $1 OR last_name ILIKE $1 OR company_name ILIKE $1
              OR phone_e164 ILIKE $1 OR email ILIKE $1
           ORDER BY updated_at DESC
           LIMIT 50`,
          [`%${q}%`],
        );
        return res.rows;
      }

      const res = await client.query(
        `SELECT id, shop_id, customer_type, first_name, last_name, company_name,
                phone_e164, email, sms_opt_in, tax_exempt, tax_exempt_cert_no,
                fee_exempt, fleet_credit_limit_cents, payment_terms_days, version
         FROM customers
         ORDER BY updated_at DESC
         LIMIT 100`,
      );
      return res.rows;
    });

    return reply.send({
      customers: customers.map((c) => ({
        ...c,
        fleet_credit_limit_cents: toSafeNumber(c.fleet_credit_limit_cents),
      })),
    });
  });

  app.post('/v1/customers', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateCustomerBodySchema.parse(request.body);

    const customer = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `INSERT INTO customers (
           shop_id, customer_type, first_name, last_name, company_name,
           phone_e164, email, sms_opt_in, tax_exempt, tax_exempt_cert_no,
           fee_exempt, payment_terms_days
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING id, shop_id, customer_type, first_name, last_name, company_name,
                   phone_e164, email, sms_opt_in, tax_exempt, tax_exempt_cert_no,
                   fee_exempt, fleet_credit_limit_cents, payment_terms_days, version`,
        [
          session.shopId,
          body.customer_type,
          body.first_name,
          body.last_name,
          body.company_name ?? null,
          body.phone_e164 ?? null,
          body.email ?? null,
          body.sms_opt_in,
          body.tax_exempt,
          body.tax_exempt_cert_no ?? null,
          body.fee_exempt,
          body.payment_terms_days,
        ],
      );
      const row = res.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'customer',
        entityId: row.id as string,
        action: 'CREATE',
        after: row,
        ipAddress: request.ip,
      });
      return row;
    });

    return reply.code(201).send({
      customer: {
        ...customer,
        fleet_credit_limit_cents: toSafeNumber(customer.fleet_credit_limit_cents),
      },
    });
  });

  app.get('/v1/vehicles', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { customer_id?: string; vin?: string };

    const vehicles = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (query.customer_id) {
        params.push(query.customer_id);
        clauses.push(`customer_id = $${params.length}`);
      }
      if (query.vin) {
        params.push(normalizeVin(query.vin));
        clauses.push(`vin = $${params.length}`);
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT id, shop_id, customer_id, vin, vin_check_digit_valid, license_plate,
                plate_state, year, make, model, trim, engine, transmission, drivetrain,
                gvwr, odometer_last, odometer_unit, override_labor_rate_cents, notes, version
         FROM vehicles ${where}
         ORDER BY updated_at DESC
         LIMIT 100`,
        params,
      );
      return res.rows;
    });

    return reply.send({
      vehicles: vehicles.map((v) => ({
        ...v,
        override_labor_rate_cents:
          v.override_labor_rate_cents !== null ? toSafeNumber(v.override_labor_rate_cents) : null,
      })),
    });
  });

  app.post('/v1/vehicles', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateVehicleBodySchema.parse(request.body);
    const normalizedVin = body.vin ? normalizeVin(body.vin) : null;
    const vinValid = normalizedVin ? validateVinCheckDigit(normalizedVin) : false;

    const vehicle = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custCheck = await client.query<{ id: string }>(
        'SELECT id FROM customers WHERE id = $1',
        [body.customer_id],
      );
      if (!custCheck.rows[0]) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found in active shop');
      }

      const res = await client.query(
        `INSERT INTO vehicles (
           shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
           year, make, model, trim, engine, transmission, drivetrain, gvwr,
           odometer_last, odometer_unit, nhtsa_decode_jsonb, override_labor_rate_cents, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18, $19)
         RETURNING id, shop_id, customer_id, vin, vin_check_digit_valid, license_plate, plate_state,
                   year, make, model, trim, engine, transmission, drivetrain, gvwr,
                   odometer_last, odometer_unit, override_labor_rate_cents, notes, version`,
        [
          session.shopId,
          body.customer_id,
          normalizedVin,
          vinValid,
          body.license_plate ?? null,
          body.plate_state ?? null,
          body.year ?? null,
          body.make ?? null,
          body.model ?? null,
          body.trim ?? null,
          body.engine ?? null,
          body.transmission ?? null,
          body.drivetrain ?? null,
          body.gvwr ?? null,
          body.odometer_last ?? null,
          body.odometer_unit,
          body.nhtsa_decode_jsonb ? JSON.stringify(body.nhtsa_decode_jsonb) : null,
          body.override_labor_rate_cents ?? null,
          body.notes ?? null,
        ],
      );
      return res.rows[0]!;
    });

    return reply.code(201).send({
      vehicle: {
        ...vehicle,
        override_labor_rate_cents:
          vehicle.override_labor_rate_cents !== null
            ? toSafeNumber(vehicle.override_labor_rate_cents)
            : null,
      },
    });
  });

  app.post('/v1/repair-orders', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateRoBodySchema.parse(request.body);

    const created = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<{
        next_ro_number: number;
        ro_number_offset: number;
      }>(
        `SELECT next_ro_number, ro_number_offset FROM shops WHERE id = $1 FOR UPDATE`,
        [session.shopId],
      );
      const shop = shopRes.rows[0];
      if (!shop) {
        throw new ApiError(404, 'SHOP_NOT_FOUND', 'Shop not found');
      }

      const roNumber = Math.max(shop.next_ro_number, shop.ro_number_offset);
      await client.query(`UPDATE shops SET next_ro_number = $1 WHERE id = $2`, [
        roNumber + 1,
        session.shopId,
      ]);

      const vehCheck = await client.query<{ id: string }>(
        'SELECT id FROM vehicles WHERE id = $1 AND customer_id = $2',
        [body.vehicle_id, body.customer_id],
      );
      if (!vehCheck.rows[0]) {
        throw new ApiError(
          404,
          'VEHICLE_NOT_FOUND',
          'Vehicle not found for the selected customer in active shop',
        );
      }

      const roRes = await client.query(
        `INSERT INTO repair_orders (
           shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
           bay_label, key_tag, is_waiter, fleet_po_number, lane_status, odometer_in,
           customer_concern, old_parts_return_pref, promised_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'INTAKE', $11, $12, $13, $14)
         RETURNING *`,
        [
          session.shopId,
          roNumber,
          body.customer_id,
          body.vehicle_id,
          session.userId,
          body.lead_tech_user_id ?? null,
          body.bay_label ?? null,
          body.key_tag ?? null,
          body.is_waiter,
          body.fleet_po_number ?? null,
          body.odometer_in ?? null,
          body.customer_concern ?? null,
          body.old_parts_return_pref,
          body.promised_at ?? null,
        ],
      );
      const ro = roRes.rows[0]!;

      if (body.odometer_in !== undefined && body.odometer_in !== null) {
        await client.query(
          `UPDATE vehicles SET odometer_last = GREATEST(COALESCE(odometer_last, 0), $1), updated_at = now() WHERE id = $2`,
          [body.odometer_in, body.vehicle_id],
        );
      }

      let initialJob = null;
      if (body.create_initial_job) {
        const jobRes = await client.query(
          `INSERT INTO jobs (shop_id, ro_id, title, customer_description, tech_user_id, sort_order)
           VALUES ($1, $2, $3, $4, $5, 1)
           RETURNING *`,
          [
            session.shopId,
            ro.id,
            body.initial_job_title?.trim() || body.customer_concern || 'Customer Concern & Inspection',
            body.customer_concern ?? null,
            body.lead_tech_user_id ?? null,
          ],
        );
        initialJob = jobRes.rows[0]!;
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'repair_order',
        entityId: ro.id as string,
        action: 'CREATE',
        after: ro,
        ipAddress: request.ip,
      });

      return { ro, initialJob };
    });

    ctx.events.publish(session.shopId, 'ro.created', {
      roId: created.ro.id,
      roNumber: created.ro.ro_number,
      laneStatus: created.ro.lane_status,
    });

    return reply.code(201).send({
      repair_order: {
        ...created.ro,
        promised_ceiling_cents: toSafeNumber(created.ro.promised_ceiling_cents),
      },
      initial_job: created.initialJob,
    });
  });
}
