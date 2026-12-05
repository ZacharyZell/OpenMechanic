import type { FastifyInstance } from 'fastify';
import {
  CreateTireDotRegistrationBodySchema,
  PatchTireDotRegistrationBodySchema,
  TireDotRegistrationDtoSchema,
  normalizeDotTin,
  parseDotTin,
  type TireDotRegistrationDto,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';

function computeAgeFromYearWeek(year: number, week: number, refDate = new Date()): {
  ageYears: number;
  isAgedWarning: boolean;
} {
  const jan1Ms = Date.UTC(year, 0, 1);
  const mfgMs = jan1Ms + (week - 1) * 7 * 86_400_000;
  const ageYears = Number(
    Math.max(0, (refDate.getTime() - mfgMs) / (365.2425 * 86_400_000)).toFixed(2),
  );
  return { ageYears, isAgedWarning: ageYears >= 6 };
}

function formatTireRegistrationRow(r: Record<string, unknown>): TireDotRegistrationDto {
  const year = Number(r.manufactured_year);
  const week = Number(r.manufactured_week);
  const ageInfo = computeAgeFromYearWeek(year, week);
  return TireDotRegistrationDtoSchema.parse({
    id: r.id,
    shop_id: r.shop_id,
    vehicle_id: r.vehicle_id,
    ro_id: (r.ro_id as string | null) ?? null,
    inventory_item_id: (r.inventory_item_id as string | null) ?? null,
    position: r.position,
    dot_tin: String(r.dot_tin),
    plant_code: String(r.plant_code),
    date_code_wwyy: String(r.date_code_wwyy),
    manufactured_week: week,
    manufactured_year: year,
    tire_brand: (r.tire_brand as string | null) ?? null,
    tire_model: (r.tire_model as string | null) ?? null,
    tire_size: (r.tire_size as string | null) ?? null,
    tread_depth_32nds:
      r.tread_depth_32nds !== null && r.tread_depth_32nds !== undefined
        ? String(r.tread_depth_32nds)
        : null,
    mounted_odometer:
      r.mounted_odometer !== null && r.mounted_odometer !== undefined
        ? Number(r.mounted_odometer)
        : null,
    road_hazard_enrolled: Boolean(r.road_hazard_enrolled),
    road_hazard_expires_at: r.road_hazard_expires_at
      ? new Date(String(r.road_hazard_expires_at)).toISOString()
      : null,
    road_hazard_max_miles:
      r.road_hazard_max_miles !== null && r.road_hazard_max_miles !== undefined
        ? Number(r.road_hazard_max_miles)
        : null,
    tpms_sensor_id: (r.tpms_sensor_id as string | null) ?? null,
    tpms_relearn_mode: r.tpms_relearn_mode,
    tpms_reset_notes: (r.tpms_reset_notes as string | null) ?? null,
    registration_status: r.registration_status,
    tire_age_years: ageInfo.ageYears,
    is_aged_warning: ageInfo.isAgedWarning,
    created_at: new Date(String(r.created_at)).toISOString(),
    updated_at: new Date(String(r.updated_at)).toISOString(),
  });
}

export function registerTiresRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/tires/dot-registrations', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      vehicle_id?: string;
      ro_id?: string;
      q?: string;
    };

    const registrations = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (query.vehicle_id?.trim()) {
        params.push(query.vehicle_id.trim());
        clauses.push(`t.vehicle_id = $${params.length}`);
      }
      if (query.ro_id?.trim()) {
        params.push(query.ro_id.trim());
        clauses.push(`t.ro_id = $${params.length}`);
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(t.dot_tin ILIKE $${params.length} OR COALESCE(t.tire_brand, '') ILIKE $${params.length} OR COALESCE(t.tire_size, '') ILIKE $${params.length} OR COALESCE(v.vin, '') ILIKE $${params.length})`,
        );
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT t.*
         FROM tire_dot_registrations t
         LEFT JOIN vehicles v ON v.id = t.vehicle_id
         ${whereSql}
         ORDER BY t.created_at DESC
         LIMIT 200`,
        params,
      );
      return res.rows.map((r) => formatTireRegistrationRow(r));
    });

    return reply.send({ registrations });
  });

  app.post('/v1/tires/dot-registrations', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    const rawTin = typeof rawBody['dot_tin'] === 'string' ? rawBody['dot_tin'] : '';
    const parsedTin = parseDotTin(rawTin);
    if (!parsedTin) {
      throw new ApiError(
        422,
        'INVALID_DOT_TIN',
        `Invalid 49 CFR § 574.5 DOT Tire Identification Number: "${normalizeDotTin(rawTin)}"`,
      );
    }

    const parsedBody = CreateTireDotRegistrationBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      const tinIssue = parsedBody.error.issues.some((i) => i.path.includes('dot_tin'));
      if (tinIssue) {
        throw new ApiError(
          422,
          'INVALID_DOT_TIN',
          parsedBody.error.issues[0]?.message ?? 'Invalid 49 CFR § 574.5 DOT TIN',
        );
      }
      throw new ApiError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Invalid tire registration payload',
      );
    }
    const body = parsedBody.data;

    const registration = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vehRes = await client.query('SELECT id FROM vehicles WHERE id = $1', [body.vehicle_id]);
      if (!vehRes.rows[0]) {
        throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found in shop');
      }
      if (body.ro_id) {
        const roRes = await client.query('SELECT id FROM repair_orders WHERE id = $1', [body.ro_id]);
        if (!roRes.rows[0]) {
          throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found in shop');
        }
      }
      if (body.inventory_item_id) {
        const invRes = await client.query('SELECT id FROM inventory_items WHERE id = $1', [
          body.inventory_item_id,
        ]);
        if (!invRes.rows[0]) {
          throw new ApiError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found in shop');
        }
      }

      const ins = await client.query(
        `INSERT INTO tire_dot_registrations (
           shop_id, vehicle_id, ro_id, inventory_item_id, position,
           dot_tin, plant_code, date_code_wwyy, manufactured_week, manufactured_year,
           tire_brand, tire_model, tire_size, tread_depth_32nds, mounted_odometer,
           road_hazard_enrolled, road_hazard_expires_at, road_hazard_max_miles,
           tpms_sensor_id, tpms_relearn_mode, tpms_reset_notes, registration_status,
           created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15,
           $16, $17::timestamptz, $18,
           $19, $20, $21, $22,
           $23
         )
         RETURNING *`,
        [
          session.shopId,
          body.vehicle_id,
          body.ro_id ?? null,
          body.inventory_item_id ?? null,
          body.position,
          parsedTin.normalizedTin,
          parsedTin.plantCode,
          parsedTin.dateCodeWwYy,
          parsedTin.manufacturedWeek,
          parsedTin.manufacturedYear,
          body.tire_brand ?? null,
          body.tire_model ?? null,
          body.tire_size ?? null,
          body.tread_depth_32nds !== undefined && body.tread_depth_32nds !== null
            ? body.tread_depth_32nds.toFixed(1)
            : null,
          body.mounted_odometer ?? null,
          body.road_hazard_enrolled,
          body.road_hazard_expires_at ?? null,
          body.road_hazard_max_miles ?? null,
          body.tpms_sensor_id ?? null,
          body.tpms_relearn_mode,
          body.tpms_reset_notes ?? null,
          body.registration_status,
          session.userId,
        ],
      );

      const formatted = formatTireRegistrationRow(ins.rows[0]!);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'tire_dot_registration',
        entityId: formatted.id,
        action: 'REGISTER_TIRE_DOT',
        after: {
          vehicle_id: formatted.vehicle_id,
          position: formatted.position,
          dot_tin: formatted.dot_tin,
          is_aged_warning: formatted.is_aged_warning,
        },
        ipAddress: request.ip,
      });

      return formatted;
    });

    ctx.events.publish(session.shopId, 'inventory.updated', {
      kind: 'tire_dot_registered',
      registrationId: registration.id,
      vehicleId: registration.vehicle_id,
    });
    return reply.code(201).send({ registration });
  });

  app.patch('/v1/tires/dot-registrations/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'parts.inventory_manage');
    const { id } = request.params as { id: string };
    const body = PatchTireDotRegistrationBodySchema.parse(request.body ?? {});

    const registration = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query(
        'SELECT * FROM tire_dot_registrations WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!existingRes.rows[0]) {
        throw new ApiError(404, 'TIRE_REGISTRATION_NOT_FOUND', 'Tire DOT registration not found');
      }

      const upd = await client.query(
        `UPDATE tire_dot_registrations
         SET tread_depth_32nds = CASE WHEN $1::boolean THEN $2 ELSE tread_depth_32nds END,
             road_hazard_enrolled = COALESCE($3, road_hazard_enrolled),
             road_hazard_expires_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE road_hazard_expires_at END,
             road_hazard_max_miles = CASE WHEN $6::boolean THEN $7::int ELSE road_hazard_max_miles END,
             tpms_sensor_id = CASE WHEN $8::boolean THEN $9 ELSE tpms_sensor_id END,
             tpms_relearn_mode = COALESCE($10, tpms_relearn_mode),
             tpms_reset_notes = CASE WHEN $11::boolean THEN $12 ELSE tpms_reset_notes END,
             registration_status = COALESCE($13, registration_status),
             updated_at = now()
         WHERE id = $14
         RETURNING *`,
        [
          body.tread_depth_32nds !== undefined,
          body.tread_depth_32nds !== undefined && body.tread_depth_32nds !== null
            ? body.tread_depth_32nds.toFixed(1)
            : null,
          body.road_hazard_enrolled ?? null,
          body.road_hazard_expires_at !== undefined,
          body.road_hazard_expires_at ?? null,
          body.road_hazard_max_miles !== undefined,
          body.road_hazard_max_miles ?? null,
          body.tpms_sensor_id !== undefined,
          body.tpms_sensor_id ?? null,
          body.tpms_relearn_mode ?? null,
          body.tpms_reset_notes !== undefined,
          body.tpms_reset_notes ?? null,
          body.registration_status ?? null,
          id,
        ],
      );

      const formatted = formatTireRegistrationRow(upd.rows[0]!);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'tire_dot_registration',
        entityId: formatted.id,
        action: 'UPDATE_TIRE_DOT',
        after: formatted,
        ipAddress: request.ip,
      });

      return formatted;
    });

    ctx.events.publish(session.shopId, 'inventory.updated', {
      kind: 'tire_dot_updated',
      registrationId: registration.id,
    });
    return reply.send({ registration });
  });
}
