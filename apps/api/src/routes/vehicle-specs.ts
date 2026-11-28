import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';

const UpsertVehicleSpecBodySchema = z.object({
  year: z.number().int().min(1950).max(2100).optional(),
  year_from: z.number().int().min(1950).max(2100).optional(),
  year_to: z.number().int().min(1950).max(2100).optional(),
  make: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(120),
  engine: z.string().trim().max(120).nullable().optional(),
  oil_viscosity: z.string().trim().max(64).nullable().optional(),
  oil_capacity_quarts: z
    .union([z.number().nonnegative().max(1000), z.string().trim().max(64)])
    .nullable()
    .optional(),
  oil_filter_part: z.string().trim().max(120).nullable().optional(),
  drain_plug_torque_ft_lb: z.number().int().min(0).max(2000).nullable().optional(),
  lug_nut_torque_ft_lb: z.number().int().min(0).max(2000).nullable().optional(),
  tire_psi_front: z.number().int().min(0).max(200).nullable().optional(),
  tire_psi_rear: z.number().int().min(0).max(200).nullable().optional(),
  coolant_spec: z.string().trim().max(120).nullable().optional(),
  transmission_fluid_spec: z.string().trim().max(120).nullable().optional(),
  brake_fluid_spec: z.string().trim().max(120).nullable().optional(),
  fuel_type: z.string().trim().max(80).nullable().optional(),
  spark_plug_gap_in: z.string().trim().max(40).nullable().optional(),
  battery_bci_group: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(600).nullable().optional(),
});

function interpolateRepairDataUrl(
  template: string | null | undefined,
  vehicle: { year: number | null; make: string | null; model: string | null; vin: string | null },
): string | null {
  if (!template || !template.trim()) return null;
  let url = template.trim();
  const safeProtocol = /^https?:\/\//i.test(url);
  if (!safeProtocol) return null;
  url = url
    .replaceAll('{year}', encodeURIComponent(vehicle.year ? String(vehicle.year) : ''))
    .replaceAll('{make}', encodeURIComponent(vehicle.make ?? ''))
    .replaceAll('{model}', encodeURIComponent(vehicle.model ?? ''))
    .replaceAll('{vin}', encodeURIComponent(vehicle.vin ?? ''));
  return url;
}

export function registerVehicleSpecsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/vehicle-specs/lookup', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      year?: string;
      make?: string;
      model?: string;
      engine?: string;
      vin?: string;
      ro_id?: string;
    };

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let year: number | null =
        query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;
      let make = query.make?.trim() || null;
      let model = query.model?.trim() || null;
      let engine = query.engine?.trim() || null;
      let vin = query.vin?.trim() || null;

      if (query.ro_id) {
        const roRes = await client.query<{
          year: number | null;
          make: string | null;
          model: string | null;
          engine: string | null;
          vin: string | null;
        }>(
          `SELECT v.year, v.make, v.model, v.engine, v.vin
           FROM repair_orders ro
           JOIN vehicles v ON v.id = ro.vehicle_id
           WHERE ro.id = $1`,
          [query.ro_id],
        );
        const roVeh = roRes.rows[0];
        if (!roVeh) {
          throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        }
        year = year ?? roVeh.year;
        make = make ?? roVeh.make;
        model = model ?? roVeh.model;
        engine = engine ?? roVeh.engine;
        vin = vin ?? roVeh.vin;
      }

      const shopRes = await client.query<{ repair_data_url_template: string | null }>(
        'SELECT repair_data_url_template FROM shops WHERE id = $1',
        [session.shopId],
      );
      const urlTemplate = shopRes.rows[0]?.repair_data_url_template ?? null;
      const externalLookupUrl = interpolateRepairDataUrl(urlTemplate, {
        year,
        make,
        model,
        vin,
      });

      if (!make || !model) {
        return {
          matched: false,
          vehicle: { year, make, model, engine, vin },
          spec: null,
          matches: [],
          candidates: [],
          repair_data_url_template: urlTemplate,
          external_lookup_url: externalLookupUrl,
        };
      }

      const specsRes = await client.query<{
        id: string;
        year_from: number | null;
        year_to: number | null;
        make: string;
        model: string;
        engine: string | null;
        oil_viscosity: string | null;
        oil_capacity_quarts: string | null;
        oil_filter_part: string | null;
        drain_plug_torque_ft_lb: number | null;
        lug_nut_torque_ft_lb: number | null;
        tire_psi_front: number | null;
        tire_psi_rear: number | null;
        coolant_spec: string | null;
        transmission_fluid_spec: string | null;
        brake_fluid_spec: string | null;
        fuel_type: string | null;
        spark_plug_gap_in: string | null;
        battery_bci_group: string | null;
        notes: string | null;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT *
         FROM vehicle_service_specs
         WHERE lower(make) = lower($1)
           AND lower(model) = lower($2)
           AND ($3::integer IS NULL OR (
             (year_from IS NULL OR year_from <= $3)
             AND (year_to IS NULL OR year_to >= $3)
           ))
         ORDER BY updated_at DESC`,
        [make, model, year],
      );

      const engineLower = engine?.toLowerCase() ?? '';
      const scored = specsRes.rows
        .map((row) => {
          let score = 10;
          const rowEng = row.engine?.toLowerCase() ?? '';
          if (engineLower && rowEng) {
            if (rowEng === engineLower) score += 50;
            else if (rowEng.includes(engineLower) || engineLower.includes(rowEng)) score += 35;
            else score -= 5;
          } else if (!rowEng) {
            score += 5;
          }
          if (row.year_from !== null && row.year_to !== null) {
            const span = Math.max(0, row.year_to - row.year_from);
            score += Math.max(0, 20 - span);
          }
          return { row, score };
        })
        .sort((a, b) => b.score - a.score)
        .map((s) => s.row);

      return {
        matched: scored.length > 0,
        vehicle: { year, make, model, engine, vin },
        spec: scored[0] ?? null,
        matches: scored,
        candidates: scored,
        repair_data_url_template: urlTemplate,
        external_lookup_url: externalLookupUrl,
      };
    });

    return reply.send(result);
  });

  app.post('/v1/vehicle-specs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = UpsertVehicleSpecBodySchema.parse(request.body ?? {});

    const yearFrom = body.year_from ?? body.year ?? body.year_to ?? 1990;
    const yearTo = body.year_to ?? body.year ?? body.year_from ?? 2099;
    if (yearFrom > yearTo) {
      throw new ApiError(400, 'INVALID_YEAR_RANGE', 'year_from cannot exceed year_to');
    }

    const spec = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `INSERT INTO vehicle_service_specs (
           year_from, year_to, make, model, engine,
           oil_viscosity, oil_capacity_quarts, oil_filter_part,
           drain_plug_torque_ft_lb, lug_nut_torque_ft_lb,
           tire_psi_front, tire_psi_rear, coolant_spec,
           transmission_fluid_spec, brake_fluid_spec, fuel_type,
           spark_plug_gap_in, battery_bci_group, notes
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9, $10,
           $11, $12, $13,
           $14, $15, $16,
           $17, $18, $19
         )
         ON CONFLICT (lower(make), lower(model), year_from, year_to, coalesce(lower(engine), ''))
         DO UPDATE SET
           oil_viscosity = COALESCE(EXCLUDED.oil_viscosity, vehicle_service_specs.oil_viscosity),
           oil_capacity_quarts = COALESCE(EXCLUDED.oil_capacity_quarts, vehicle_service_specs.oil_capacity_quarts),
           oil_filter_part = COALESCE(EXCLUDED.oil_filter_part, vehicle_service_specs.oil_filter_part),
           drain_plug_torque_ft_lb = COALESCE(EXCLUDED.drain_plug_torque_ft_lb, vehicle_service_specs.drain_plug_torque_ft_lb),
           lug_nut_torque_ft_lb = COALESCE(EXCLUDED.lug_nut_torque_ft_lb, vehicle_service_specs.lug_nut_torque_ft_lb),
           tire_psi_front = COALESCE(EXCLUDED.tire_psi_front, vehicle_service_specs.tire_psi_front),
           tire_psi_rear = COALESCE(EXCLUDED.tire_psi_rear, vehicle_service_specs.tire_psi_rear),
           coolant_spec = COALESCE(EXCLUDED.coolant_spec, vehicle_service_specs.coolant_spec),
           transmission_fluid_spec = COALESCE(EXCLUDED.transmission_fluid_spec, vehicle_service_specs.transmission_fluid_spec),
           brake_fluid_spec = COALESCE(EXCLUDED.brake_fluid_spec, vehicle_service_specs.brake_fluid_spec),
           fuel_type = COALESCE(EXCLUDED.fuel_type, vehicle_service_specs.fuel_type),
           spark_plug_gap_in = COALESCE(EXCLUDED.spark_plug_gap_in, vehicle_service_specs.spark_plug_gap_in),
           battery_bci_group = COALESCE(EXCLUDED.battery_bci_group, vehicle_service_specs.battery_bci_group),
           notes = COALESCE(EXCLUDED.notes, vehicle_service_specs.notes),
           updated_at = now()
         RETURNING *`,
        [
          yearFrom,
          yearTo,
          body.make,
          body.model,
          body.engine ?? null,
          body.oil_viscosity ?? null,
          body.oil_capacity_quarts !== undefined && body.oil_capacity_quarts !== null
            ? String(body.oil_capacity_quarts)
            : null,
          body.oil_filter_part ?? null,
          body.drain_plug_torque_ft_lb ?? null,
          body.lug_nut_torque_ft_lb ?? null,
          body.tire_psi_front ?? null,
          body.tire_psi_rear ?? null,
          body.coolant_spec ?? null,
          body.transmission_fluid_spec ?? null,
          body.brake_fluid_spec ?? null,
          body.fuel_type ?? null,
          body.spark_plug_gap_in ?? null,
          body.battery_bci_group ?? null,
          body.notes ?? null,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'vehicle_service_spec',
        entityId: res.rows[0]!.id as string,
        action: 'UPSERT_VEHICLE_SERVICE_SPEC',
        after: {
          make: body.make,
          model: body.model,
          year_from: yearFrom,
          year_to: yearTo,
          engine: body.engine ?? null,
        },
        ipAddress: request.ip,
      });

      return res.rows[0]!;
    });

    return reply.code(201).send({ spec });
  });
}
