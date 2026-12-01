import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DtcSeveritySchema,
  DtcStatusSchema,
  DtcSystemSchema,
  MediaTypeSchema,
  SparseInspectionItemPatchSchema,
  VehicleHealthMeasurementsSchema,
  mergeSparseInspectionItem,
  type InspectionItemSyncState,
  type VehicleHealthMeasurements,
} from '@openmechanic/contracts';
import { assertTransitionRepairOrder } from '@openmechanic/finance';
import { appendAuditLog, ApiError, extractSession, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import {
  computeRoFinancialSummary,
  loadCustomerAndVehiclePricing,
  loadShopPricingContext,
  resolveNewLineItemFinancials,
  type DbLineItemRow,
} from '../financial-service.js';

const SAE_J2012_GENERIC_DTCS: Record<string, { description: string; severity?: 'CRITICAL' | 'WARNING' | 'INFO' }> = {
  P0101: { description: 'Mass or Volume Air Flow Sensor "A" Circuit Range/Performance', severity: 'WARNING' },
  P0113: { description: 'Intake Air Temperature Sensor 1 Circuit High', severity: 'WARNING' },
  P0128: { description: 'Coolant Thermostat (Coolant Temperature Below Thermostat Regulating Temperature)', severity: 'WARNING' },
  P0133: { description: 'O2 Sensor Circuit Slow Response (Bank 1 Sensor 1)', severity: 'WARNING' },
  P0171: { description: 'System Too Lean (Bank 1)', severity: 'CRITICAL' },
  P0172: { description: 'System Too Rich (Bank 1)', severity: 'WARNING' },
  P0174: { description: 'System Too Lean (Bank 2)', severity: 'CRITICAL' },
  P0300: { description: 'Random/Multiple Cylinder Misfire Detected', severity: 'CRITICAL' },
  P0301: { description: 'Cylinder 1 Misfire Detected', severity: 'CRITICAL' },
  P0302: { description: 'Cylinder 2 Misfire Detected', severity: 'CRITICAL' },
  P0303: { description: 'Cylinder 3 Misfire Detected', severity: 'CRITICAL' },
  P0304: { description: 'Cylinder 4 Misfire Detected', severity: 'CRITICAL' },
  P0305: { description: 'Cylinder 5 Misfire Detected', severity: 'CRITICAL' },
  P0306: { description: 'Cylinder 6 Misfire Detected', severity: 'CRITICAL' },
  P0340: { description: 'Camshaft Position Sensor "A" Circuit (Bank 1)', severity: 'CRITICAL' },
  P0401: { description: 'Exhaust Gas Recirculation "A" Flow Insufficient Detected', severity: 'WARNING' },
  P0420: { description: 'Catalyst System Efficiency Below Threshold (Bank 1)', severity: 'WARNING' },
  P0430: { description: 'Catalyst System Efficiency Below Threshold (Bank 2)', severity: 'WARNING' },
  P0442: { description: 'Evaporative Emission System Leak Detected (Small Leak)', severity: 'INFO' },
  P0455: { description: 'Evaporative Emission System Leak Detected (Gross Leak/No Flow)', severity: 'WARNING' },
  P0456: { description: 'Evaporative Emission System Leak Detected (Very Small Leak)', severity: 'INFO' },
  P0507: { description: 'Idle Air Control System RPM Higher Than Expected', severity: 'WARNING' },
  P0700: { description: 'Transmission Control System (MIL Request)', severity: 'CRITICAL' },
  C0035: { description: 'Left Front Wheel Speed Sensor Circuit', severity: 'CRITICAL' },
  C0040: { description: 'Right Front Wheel Speed Sensor Circuit', severity: 'CRITICAL' },
  B1000: { description: 'Body Control Module (BCM) Internal Diagnostic Condition', severity: 'WARNING' },
  U0100: { description: 'Lost Communication With ECM/PCM "A"', severity: 'CRITICAL' },
  U0121: { description: 'Lost Communication With Anti-Lock Brake System (ABS) Control Module', severity: 'CRITICAL' },
};

function inferDtcSystem(code: string): z.infer<typeof DtcSystemSchema> {
  const prefix = code.trim().toUpperCase()[0];
  if (prefix === 'B') return 'BODY';
  if (prefix === 'C') return 'CHASSIS';
  if (prefix === 'U') return 'NETWORK';
  return 'POWERTRAIN';
}

export function describeGenericDtc(code: string): {
  description: string;
  severity: z.infer<typeof DtcSeveritySchema>;
  system: z.infer<typeof DtcSystemSchema>;
} {
  const upper = code.trim().toUpperCase();
  const hit = SAE_J2012_GENERIC_DTCS[upper];
  const system = inferDtcSystem(upper);
  if (hit) {
    return {
      description: hit.description,
      severity: hit.severity ?? 'WARNING',
      system,
    };
  }
  return {
    description: `SAE J2012 Generic ${system.charAt(0) + system.slice(1).toLowerCase()} Trouble Code ${upper}`,
    severity: 'WARNING',
    system,
  };
}

const AddDtcsBodySchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[PBCU][0-9A-F]{4}$/i)
    .optional(),
  scan_text: z.string().trim().optional(),
  system: DtcSystemSchema.optional(),
  severity: DtcSeveritySchema.optional(),
  status: DtcStatusSchema.optional().default('ACTIVE'),
  description: z.string().trim().min(1).optional(),
  freeze_frame_note: z.string().trim().nullable().optional(),
  scan_tool_source: z.string().trim().nullable().optional(),
});

const CreateInspectionBodySchema = z.object({
  template_name: z.string().trim().min(1).optional().default('Standard 27-Point Safety DVI'),
  mode: z.enum(['QUICK_CHECK', 'FULL_DVI']).optional().default('FULL_DVI'),
});

const MultipartInitBodySchema = z.object({
  inspection_id: z.string().uuid(),
  inspection_item_id: z.string().uuid().nullable().optional(),
  client_media_uuid: z.string().uuid(),
  media_type: MediaTypeSchema.optional().default('PHOTO'),
  mime_type: z.string().trim().min(1).default('image/jpeg'),
  byte_size: z.number().int().nonnegative().default(0),
  duration_sec: z.number().int().nonnegative().nullable().optional(),
  part_count: z.number().int().min(1).max(100).optional().default(1),
  annotation_jsonb: z.record(z.string(), z.unknown()).nullable().optional(),
});

const MultipartCompleteBodySchema = z.object({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1),
        eTag: z.string().min(1),
      }),
    )
    .optional()
    .default([]),
  annotation_jsonb: z.record(z.string(), z.unknown()).nullable().optional(),
});

const DEFAULT_DVI_CHECKLIST = [
  { category: 'Brakes & Tires', label: 'Front Brake Pads & Rotors' },
  { category: 'Brakes & Tires', label: 'Rear Brake Pads & Rotors' },
  { category: 'Brakes & Tires', label: 'Tires — Tread Depth & Condition' },
  { category: 'Underhood & Fluids', label: 'Engine Oil & Filter Condition' },
  { category: 'Underhood & Fluids', label: 'Battery & Charging System' },
  { category: 'Underhood & Fluids', label: 'Coolant, Belts & Hoses' },
  { category: 'Under-Car', label: 'Suspension, Ball Joints & Bushings' },
  { category: 'Safety', label: 'Wiper Blades, Exterior Lights & Horn' },
] as const;

export function registerDviMediaRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/repair-orders/:id/inspection', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const inspRes = await client.query(
        'SELECT * FROM inspections WHERE ro_id = $1 ORDER BY created_at DESC LIMIT 1',
        [id],
      );
      const inspection = inspRes.rows[0];
      if (!inspection) {
        return { inspection: null };
      }
      const itemsRes = await client.query(
        'SELECT * FROM inspection_items WHERE inspection_id = $1 ORDER BY sort_order ASC',
        [inspection.id],
      );
      const mediaRes = await client.query(
        'SELECT * FROM inspection_media WHERE inspection_id = $1 ORDER BY created_at ASC',
        [inspection.id],
      );
      const dtcsRes = await client.query(
        'SELECT * FROM inspection_dtcs WHERE inspection_id = $1 ORDER BY created_at ASC',
        [inspection.id],
      );
      const measurements =
        (inspection.measurements_jsonb as Record<string, unknown> | null) ?? {};
      return {
        inspection: {
          ...inspection,
          measurements,
          dtcs: dtcsRes.rows,
          items: itemsRes.rows,
          media: mediaRes.rows.map((m) => ({
            ...m,
            byte_size: Number(m.byte_size),
            url: `/v1/media/${m.id}/blob`,
          })),
        },
        measurements,
        dtcs: dtcsRes.rows,
        items: itemsRes.rows,
        media: mediaRes.rows.map((m) => ({
          ...m,
          byte_size: Number(m.byte_size),
          url: `/v1/media/${m.id}/blob`,
        })),
      };
    });

    return reply.send(result);
  });

  app.post('/v1/repair-orders/:id/inspection', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = CreateInspectionBodySchema.parse(request.body ?? {});

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roRes = await client.query('SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ro = roRes.rows[0];
      if (!ro) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');

      const existingRes = await client.query(
        'SELECT * FROM inspections WHERE ro_id = $1 ORDER BY created_at DESC LIMIT 1',
        [id],
      );
      let inspection = existingRes.rows[0];

      if (!inspection) {
        const ins = await client.query(
          `INSERT INTO inspections (
             shop_id, ro_id, vehicle_id, tech_user_id, template_name, mode, status
           ) VALUES ($1, $2, $3, $4, $5, $6, 'IN_PROGRESS')
           RETURNING *`,
          [
            session.shopId,
            id,
            ro.vehicle_id,
            ro.lead_tech_user_id ?? session.userId,
            body.template_name,
            body.mode,
          ],
        );
        inspection = ins.rows[0]!;

        for (let i = 0; i < DEFAULT_DVI_CHECKLIST.length; i += 1) {
          const item = DEFAULT_DVI_CHECKLIST[i]!;
          await client.query(
            `INSERT INTO inspection_items (
               shop_id, inspection_id, category, label, sort_order, condition
             ) VALUES ($1, $2, $3, $4, $5, 'UNCHECKED')`,
            [session.shopId, inspection.id, item.category, item.label, i + 1],
          );
        }

        if (ro.lane_status === 'INTAKE') {
          assertTransitionRepairOrder('INTAKE', 'INSPECTION');
          await client.query(
            `UPDATE repair_orders SET lane_status = 'INSPECTION', version = version + 1, updated_at = now() WHERE id = $1`,
            [id],
          );
        }
      }

      const itemsRes = await client.query(
        'SELECT * FROM inspection_items WHERE inspection_id = $1 ORDER BY sort_order ASC',
        [inspection.id],
      );
      const mediaRes = await client.query(
        'SELECT * FROM inspection_media WHERE inspection_id = $1 ORDER BY created_at ASC',
        [inspection.id],
      );
      const dtcsRes = await client.query(
        'SELECT * FROM inspection_dtcs WHERE inspection_id = $1 ORDER BY created_at ASC',
        [inspection.id],
      );
      const measurements =
        (inspection.measurements_jsonb as Record<string, unknown> | null) ?? {};

      const mappedMedia = mediaRes.rows.map((m) => ({
        ...m,
        byte_size: Number(m.byte_size),
        url: `/v1/media/${m.id}/blob`,
      }));

      return {
        inspection: {
          ...inspection,
          measurements,
          dtcs: dtcsRes.rows,
          items: itemsRes.rows,
          media: mappedMedia,
        },
        measurements,
        dtcs: dtcsRes.rows,
        items: itemsRes.rows,
        media: mappedMedia,
      };
    });

    return reply.code(201).send(result);
  });

  app.patch('/v1/inspections/:id/items/:itemId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id, itemId } = request.params as { id: string; itemId: string };
    const patch = SparseInspectionItemPatchSchema.parse(request.body);

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const rowRes = await client.query(
        `SELECT ii.*, ro.lane_status AS ro_lane_status, ro.id AS ro_id
         FROM inspection_items ii
         JOIN inspections ins ON ins.id = ii.inspection_id
         JOIN repair_orders ro ON ro.id = ins.ro_id
         WHERE ii.id = $1 AND ii.inspection_id = $2
         FOR UPDATE OF ii`,
        [itemId, id],
      );
      const item = rowRes.rows[0];
      if (!item) {
        throw new ApiError(404, 'INSPECTION_ITEM_NOT_FOUND', 'Inspection item not found');
      }

      if (item.ro_lane_status === 'INVOICED' || item.ro_lane_status === 'CLOSED') {
        throw new ApiError(
          409,
          'POST_CLOSE_CONFLICT_REVIEW',
          'RO is already invoiced/closed; routed DVI update to Needs Advisor Review conflict bucket',
          {
            review_bucket: 'NEEDS_ADVISOR_REVIEW',
            ro_id: item.ro_id,
            ro_lane_status: item.ro_lane_status,
            pending_patch: patch,
          },
        );
      }

      const serverState: InspectionItemSyncState = {
        condition: item.condition,
        measurement_text: item.measurement_text,
        tech_note: item.tech_note,
        advisor_note: item.advisor_note,
        suggested_canned_job_id: item.suggested_canned_job_id,
        field_updated_at: {
          condition: item.condition_updated_at
            ? new Date(item.condition_updated_at as string).toISOString()
            : undefined,
          measurement_text: item.measurement_updated_at
            ? new Date(item.measurement_updated_at as string).toISOString()
            : undefined,
          tech_note: item.tech_note_updated_at
            ? new Date(item.tech_note_updated_at as string).toISOString()
            : undefined,
        },
        updated_by_device_id: item.updated_by_device_id,
        version: item.version as number,
      };

      const merged = mergeSparseInspectionItem(serverState, patch);

      const updatedRes = await client.query(
        `UPDATE inspection_items
         SET condition = $1,
             measurement_text = $2,
             tech_note = $3,
             condition_updated_at = $4::timestamptz,
             measurement_updated_at = $5::timestamptz,
             tech_note_updated_at = $6::timestamptz,
             updated_by_device_id = $7,
             version = $8,
             updated_at = now()
         WHERE id = $9
         RETURNING *`,
        [
          merged.next.condition,
          merged.next.measurement_text,
          merged.next.tech_note,
          merged.next.field_updated_at.condition ?? null,
          merged.next.field_updated_at.measurement_text ?? null,
          merged.next.field_updated_at.tech_note ?? null,
          merged.next.updated_by_device_id,
          merged.next.version,
          itemId,
        ],
      );

      return {
        item: updatedRes.rows[0],
        applied_fields: merged.appliedFields,
        stale_fields: merged.staleFields,
        ro_id: item.ro_id as string,
      };
    });

    ctx.events.publish(session.shopId, 'dvi.updated', {
      roId: result.ro_id,
      inspectionId: id,
      itemId,
    });

    return reply.send({
      item: result.item,
      applied_fields: result.applied_fields,
      stale_fields: result.stale_fields,
    });
  });

  app.post('/v1/inspections/:id/submit', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { tech_summary?: string };

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const insRes = await client.query(
        'SELECT * FROM inspections WHERE id = $1 FOR UPDATE',
        [id],
      );
      const ins = insRes.rows[0];
      if (!ins) throw new ApiError(404, 'INSPECTION_NOT_FOUND', 'Inspection not found');

      const updated = await client.query(
        `UPDATE inspections
         SET status = 'SUBMITTED',
             tech_summary = COALESCE($1, tech_summary),
             submitted_at = COALESCE(submitted_at, now()),
             version = version + 1,
             updated_at = now()
         WHERE id = $2
         RETURNING *`,
        [body.tech_summary ?? null, id],
      );

      const roRes = await client.query('SELECT lane_status FROM repair_orders WHERE id = $1', [
        ins.ro_id,
      ]);
      if (roRes.rows[0]?.lane_status === 'INSPECTION') {
        assertTransitionRepairOrder('INSPECTION', 'AWAITING_AUTH');
        await client.query(
          `UPDATE repair_orders SET lane_status = 'AWAITING_AUTH', version = version + 1, updated_at = now() WHERE id = $1`,
          [ins.ro_id],
        );
      }

      return updated.rows[0]!;
    });

    ctx.events.publish(session.shopId, 'dvi.submitted', {
      roId: result.ro_id,
      inspectionId: id,
    });

    return reply.send({ inspection: result });
  });

  app.patch('/v1/inspections/:id/measurements', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const patch = VehicleHealthMeasurementsSchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const insRes = await client.query('SELECT * FROM inspections WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const ins = insRes.rows[0];
      if (!ins) throw new ApiError(404, 'INSPECTION_NOT_FOUND', 'Inspection not found');

      const existing =
        (ins.measurements_jsonb as VehicleHealthMeasurements | null) ?? {};

      const merged: VehicleHealthMeasurements = VehicleHealthMeasurementsSchema.parse({
        ...(existing.tires || patch.tires
          ? {
              tires: {
                ...(existing.tires ?? {}),
                ...(patch.tires ?? {}),
              },
            }
          : {}),
        ...(existing.brakes || patch.brakes
          ? {
              brakes: {
                ...(existing.brakes ?? {}),
                ...(patch.brakes ?? {}),
              },
            }
          : {}),
        ...(existing.battery || patch.battery
          ? {
              battery: {
                ...(existing.battery ?? {}),
                ...(patch.battery ?? {}),
              },
            }
          : {}),
      });

      const updRes = await client.query(
        `UPDATE inspections
         SET measurements_jsonb = $1::jsonb,
             version = version + 1,
             updated_at = now()
         WHERE id = $2
         RETURNING *`,
        [JSON.stringify(merged), id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inspection',
        entityId: id,
        action: 'UPDATE_DVI_MEASUREMENTS',
        before: existing,
        after: merged,
        ipAddress: request.ip,
      });

      return {
        inspection: updRes.rows[0]!,
        measurements: merged,
        ro_id: ins.ro_id as string,
      };
    });

    ctx.events.publish(session.shopId, 'dvi.updated', {
      roId: out.ro_id,
      inspectionId: id,
    });

    return reply.send({
      inspection: out.inspection,
      measurements: out.measurements,
    });
  });

  app.post('/v1/inspections/:id/dtcs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = AddDtcsBodySchema.parse(request.body ?? {});

    const candidates: Array<{
      code: string;
      system: z.infer<typeof DtcSystemSchema>;
      severity: z.infer<typeof DtcSeveritySchema>;
      status: z.infer<typeof DtcStatusSchema>;
      description: string;
      freeze_frame_note: string | null;
      scan_tool_source: string | null;
    }> = [];

    if (body.code) {
      const generic = describeGenericDtc(body.code);
      candidates.push({
        code: body.code.toUpperCase(),
        system: body.system ?? generic.system,
        severity: body.severity ?? generic.severity,
        status: body.status,
        description: body.description ?? generic.description,
        freeze_frame_note: body.freeze_frame_note ?? null,
        scan_tool_source: body.scan_tool_source ?? 'Manual Entry',
      });
    } else if (body.scan_text) {
      const matches = body.scan_text.match(/[PBCU][0-9A-F]{4}/gi) ?? [];
      const uniqueCodes = Array.from(new Set(matches.map((m) => m.toUpperCase())));
      if (uniqueCodes.length === 0) {
        throw new ApiError(
          400,
          'NO_DTC_CODES_FOUND',
          'No valid OBD-II codes (P/B/C/U + 4 hex chars) found in scan_text',
        );
      }
      for (const code of uniqueCodes) {
        const generic = describeGenericDtc(code);
        candidates.push({
          code,
          system: generic.system,
          severity: body.severity ?? generic.severity,
          status: body.status,
          description: generic.description,
          freeze_frame_note: body.freeze_frame_note ?? null,
          scan_tool_source: body.scan_tool_source ?? 'Scan Tool Paste',
        });
      }
    } else {
      throw new ApiError(400, 'DTC_INPUT_REQUIRED', 'Provide either code or scan_text');
    }

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const insRes = await client.query<{ id: string; ro_id: string; vehicle_id: string }>(
        'SELECT id, ro_id, vehicle_id FROM inspections WHERE id = $1 FOR UPDATE',
        [id],
      );
      const ins = insRes.rows[0];
      if (!ins) throw new ApiError(404, 'INSPECTION_NOT_FOUND', 'Inspection not found');

      const upserted: Array<Record<string, unknown>> = [];
      for (const item of candidates) {
        const res = await client.query(
          `INSERT INTO inspection_dtcs (
             shop_id, inspection_id, ro_id, vehicle_id, code, system,
             severity, status, description, freeze_frame_note, scan_tool_source
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (shop_id, inspection_id, code, status) DO UPDATE SET
             severity = EXCLUDED.severity,
             description = EXCLUDED.description,
             freeze_frame_note = COALESCE(EXCLUDED.freeze_frame_note, inspection_dtcs.freeze_frame_note),
             scan_tool_source = COALESCE(EXCLUDED.scan_tool_source, inspection_dtcs.scan_tool_source),
             updated_at = now()
           RETURNING *`,
          [
            session.shopId,
            ins.id,
            ins.ro_id,
            ins.vehicle_id,
            item.code,
            item.system,
            item.severity,
            item.status,
            item.description,
            item.freeze_frame_note,
            item.scan_tool_source,
          ],
        );
        upserted.push(res.rows[0]!);
      }

      const allRes = await client.query(
        'SELECT * FROM inspection_dtcs WHERE inspection_id = $1 ORDER BY created_at ASC',
        [id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inspection',
        entityId: id,
        action: 'ADD_INSPECTION_DTCS',
        after: { codes: candidates.map((c) => c.code), count: upserted.length },
        ipAddress: request.ip,
      });

      return {
        ro_id: ins.ro_id,
        added_count: upserted.length,
        inserted_count: upserted.length,
        added: upserted,
        dtcs: allRes.rows,
      };
    });

    ctx.events.publish(session.shopId, 'dvi.updated', {
      roId: out.ro_id,
      inspectionId: id,
    });

    return reply.code(201).send(out);
  });

  app.delete('/v1/inspections/:id/dtcs/:dtcId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id, dtcId } = request.params as { id: string; dtcId: string };

    const roId = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const del = await client.query<{ id: string; ro_id: string; code: string }>(
        'DELETE FROM inspection_dtcs WHERE id = $1 AND inspection_id = $2 RETURNING id, ro_id, code',
        [dtcId, id],
      );
      if (!del.rows[0]) {
        throw new ApiError(404, 'DTC_NOT_FOUND', 'Inspection DTC not found');
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inspection_dtc',
        entityId: dtcId,
        action: 'DELETE_INSPECTION_DTC',
        before: { code: del.rows[0].code },
        ipAddress: request.ip,
      });

      return del.rows[0].ro_id;
    });

    ctx.events.publish(session.shopId, 'dvi.updated', { roId, inspectionId: id });
    return reply.send({ ok: true, id: dtcId });
  });

  app.post('/v1/inspections/:id/dtcs/:dtcId/create-job', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id, dtcId } = request.params as { id: string; dtcId: string };
    const body = (request.body ?? {}) as { billed_hours?: number; title?: string };
    const billedHours =
      typeof body.billed_hours === 'number' && Number.isFinite(body.billed_hours) && body.billed_hours > 0
        ? body.billed_hours
        : 1.0;

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const dtcRes = await client.query(
        'SELECT * FROM inspection_dtcs WHERE id = $1 AND inspection_id = $2 FOR UPDATE',
        [dtcId, id],
      );
      const dtc = dtcRes.rows[0];
      if (!dtc) {
        throw new ApiError(404, 'DTC_NOT_FOUND', 'Inspection DTC not found');
      }

      const roRes = await client.query(
        'SELECT * FROM repair_orders WHERE id = $1 FOR UPDATE',
        [dtc.ro_id],
      );
      const ro = roRes.rows[0];
      if (!ro) {
        throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
      }

      const pricingCtx = await loadShopPricingContext(client, session.shopId);
      const custVehPricing = await loadCustomerAndVehiclePricing(
        client,
        ro.customer_id as string,
        ro.vehicle_id as string,
      );

      if (dtc.linked_job_id) {
        const existingJobRes = await client.query('SELECT * FROM jobs WHERE id = $1', [
          dtc.linked_job_id,
        ]);
        if (existingJobRes.rows[0]) {
          const allLines = await client.query<DbLineItemRow>(
            'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
            [ro.id],
          );
          const financialSummary = computeRoFinancialSummary({
            lines: allLines.rows,
            pricingCtx,
            customerTaxExempt: custVehPricing.customerTaxExempt,
            taxExemptCertNo: custVehPricing.taxExemptCertNo,
            authorizedCeilingCents: 0n,
            hasActiveAuthorizedRevision: false,
          });
          return {
            dtc,
            job: existingJobRes.rows[0],
            financial_summary: financialSummary,
            already_linked: true,
          };
        }
      }

      if (ro.lane_status === 'INVOICED' || ro.lane_status === 'CLOSED' || ro.lane_status === 'VOIDED') {
        throw new ApiError(
          422,
          'RO_LOCKED',
          `Cannot add diagnostic job to ${ro.lane_status} repair order`,
        );
      }

      const maxJobSort = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM jobs WHERE ro_id = $1',
        [ro.id],
      );
      const nextJobSort = (maxJobSort.rows[0]?.max_sort ?? 0) + 1;

      const jobTitle = body.title?.trim() || `DTC ${dtc.code} Diagnostic Testing`;
      const customerDesc = `${dtc.description}${dtc.freeze_frame_note ? ` — ${dtc.freeze_frame_note}` : ''}`;

      const jobIns = await client.query(
        `INSERT INTO jobs (
           shop_id, ro_id, option_tier, title, customer_description,
           tech_user_id, approval_status, work_status, sort_order
         ) VALUES ($1, $2, 'SINGLE', $3, $4, $5, 'PENDING', 'NOT_STARTED', $6)
         RETURNING *`,
        [
          session.shopId,
          ro.id,
          jobTitle,
          customerDesc,
          ro.lead_tech_user_id ?? session.userId,
          nextJobSort,
        ],
      );
      const job = jobIns.rows[0]!;

      const resolved = resolveNewLineItemFinancials({
        lineType: 'DIAGNOSTIC_LABOR',
        qty: 1,
        billedHours: billedHours.toFixed(2),
        unitCostCents: 0,
        pricingCtx,
        customerLaborMatrix: custVehPricing.customerLaborMatrix,
        customerPartsMatrix: custVehPricing.customerPartsMatrix,
        vehicleOverrideRateCents: custVehPricing.vehicleOverrideRateCents,
      });

      const maxLineSort = await client.query<{ max_sort: number | null }>(
        'SELECT MAX(sort_order) AS max_sort FROM line_items WHERE ro_id = $1',
        [ro.id],
      );
      const nextLineSort = (maxLineSort.rows[0]?.max_sort ?? 0) + 1;

      await client.query(
        `INSERT INTO line_items (
           shop_id, ro_id, job_id, line_type, part_condition, description,
           qty, billed_hours, flagged_hours, unit_cost_cents, unit_price_cents,
           core_cost_cents, core_price_cents, discount_cents, line_subtotal_cents,
           is_taxable, tax_category, labor_rate_cents, matrix_tier_label,
           tech_user_id, is_locked_by_auth, sort_order
         ) VALUES (
           $1, $2, $3, 'DIAGNOSTIC_LABOR', 'NONE', $4,
           '1.0000', $5, '0.00', '0', $6,
           '0', '0', '0', $7,
           $8, $9, $10, $11,
           $12, false, $13
         )`,
        [
          session.shopId,
          ro.id,
          job.id,
          `${dtc.code} Scan & Pinpoint Diagnostic Labor`,
          billedHours.toFixed(2),
          resolved.unitPriceCents.toString(),
          resolved.lineSubtotalCents.toString(),
          resolved.isTaxable,
          resolved.taxCategory,
          resolved.laborRateCents.toString(),
          resolved.matrixTierLabel,
          ro.lead_tech_user_id ?? null,
          nextLineSort,
        ],
      );

      const dtcUpd = await client.query(
        `UPDATE inspection_dtcs SET linked_job_id = $1, updated_at = now() WHERE id = $2 RETURNING *`,
        [job.id, dtcId],
      );
      await client.query(
        'UPDATE repair_orders SET version = version + 1, updated_at = now() WHERE id = $1',
        [ro.id],
      );

      const allLines = await client.query<DbLineItemRow>(
        'SELECT * FROM line_items WHERE ro_id = $1 ORDER BY sort_order ASC',
        [ro.id],
      );
      const financialSummary = computeRoFinancialSummary({
        lines: allLines.rows,
        pricingCtx,
        customerTaxExempt: custVehPricing.customerTaxExempt,
        taxExemptCertNo: custVehPricing.taxExemptCertNo,
        authorizedCeilingCents: 0n,
        hasActiveAuthorizedRevision: false,
      });

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inspection_dtc',
        entityId: dtcId,
        action: 'CREATE_JOB_FROM_DTC',
        after: { code: dtc.code, job_id: job.id, ro_id: ro.id },
        ipAddress: request.ip,
      });

      return {
        dtc: dtcUpd.rows[0]!,
        job,
        ro_totals: financialSummary,
        financial_summary: financialSummary,
        already_linked: false,
      };
    });

    if (!out.already_linked) {
      ctx.events.publish(session.shopId, 'ro.updated', { roId: out.job.ro_id });
      ctx.events.publish(session.shopId, 'dvi.updated', {
        roId: out.job.ro_id,
        inspectionId: id,
      });
    }

    return reply.code(out.already_linked ? 200 : 201).send(out);
  });

  app.post('/v1/media/multipart/init', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = MultipartInitBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      // Idempotency by (shop_id, client_media_uuid)
      const existingRes = await client.query(
        'SELECT * FROM inspection_media WHERE client_media_uuid = $1',
        [body.client_media_uuid],
      );
      const existing = existingRes.rows[0];
      if (existing) {
        const meta = (existing.annotation_jsonb as Record<string, unknown> | null) ?? {};
        const uploadId =
          typeof meta._uploadId === 'string'
            ? meta._uploadId
            : (await ctx.mediaStore.initMultipart({
                shopId: session.shopId,
                mediaId: existing.id as string,
                s3Key: existing.s3_key as string,
                mimeType: existing.mime_type as string,
                partCount: body.part_count,
              })).uploadId;

        const status = await ctx.mediaStore.listParts(
          existing.s3_key as string,
          uploadId,
          existing.id as string,
          body.part_count,
        );
        return {
          mediaId: existing.id as string,
          uploadId,
          partSizeBytes: 5 * 1024 * 1024,
          parts: status.partUrls.map((p) => ({
            partNumber: p.partNumber,
            uploadUrl: p.url,
          })),
          deduplicated: true,
          media: {
            ...existing,
            byte_size: Number(existing.byte_size),
            url: `/v1/media/${existing.id}/blob`,
          },
          partUrls: status.partUrls,
          idempotentReplay: true,
          conflictReview: Boolean(existing.needs_advisor_review),
        };
      }

      const insRes = await client.query(
        `SELECT ins.id, ro.lane_status
         FROM inspections ins
         JOIN repair_orders ro ON ro.id = ins.ro_id
         WHERE ins.id = $1`,
        [body.inspection_id],
      );
      const ins = insRes.rows[0];
      if (!ins) throw new ApiError(404, 'INSPECTION_NOT_FOUND', 'Inspection not found');

      const needsAdvisorReview =
        ins.lane_status === 'INVOICED' || ins.lane_status === 'CLOSED';
      const ext = body.mime_type.includes('video')
        ? 'mp4'
        : body.mime_type.includes('png')
          ? 'png'
          : body.mime_type.includes('webp')
            ? 'webp'
            : 'jpg';
      const s3Key = `shops/${session.shopId}/inspections/${body.inspection_id}/${body.client_media_uuid}.${ext}`;

      const insertRes = await client.query(
        `INSERT INTO inspection_media (
           shop_id, inspection_id, inspection_item_id, client_media_uuid,
           media_type, s3_key, annotation_jsonb, mime_type, byte_size,
           duration_sec, upload_status, needs_advisor_review
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, 'PENDING', $11)
         RETURNING *`,
        [
          session.shopId,
          body.inspection_id,
          body.inspection_item_id ?? null,
          body.client_media_uuid,
          body.media_type,
          s3Key,
          JSON.stringify(body.annotation_jsonb ?? {}),
          body.mime_type,
          body.byte_size,
          body.duration_sec ?? null,
          needsAdvisorReview,
        ],
      );
      const media = insertRes.rows[0]!;

      const initRes = await ctx.mediaStore.initMultipart({
        shopId: session.shopId,
        mediaId: media.id as string,
        s3Key,
        mimeType: body.mime_type,
        partCount: body.part_count,
      });

      const mergedMeta = {
        ...(body.annotation_jsonb ?? {}),
        _uploadId: initRes.uploadId,
        _partCount: body.part_count,
      };
      await client.query(
        'UPDATE inspection_media SET annotation_jsonb = $1::jsonb WHERE id = $2',
        [JSON.stringify(mergedMeta), media.id],
      );

      return {
        mediaId: media.id as string,
        uploadId: initRes.uploadId,
        partSizeBytes: 5 * 1024 * 1024,
        parts: initRes.partUrls.map((p) => ({
          partNumber: p.partNumber,
          uploadUrl: p.url,
        })),
        deduplicated: false,
        media: {
          ...media,
          annotation_jsonb: mergedMeta,
          byte_size: Number(media.byte_size),
          url: `/v1/media/${media.id}/blob`,
        },
        partUrls: initRes.partUrls,
        idempotentReplay: false,
        conflictReview: needsAdvisorReview,
      };
    });

    return reply.code(out.idempotentReplay ? 200 : 201).send(out);
  });

  // Binary PUT part upload for embedded local-disk multipart media store
  app.put('/v1/media/multipart/:uploadId/:partNumber', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { uploadId, partNumber } = request.params as {
      uploadId: string;
      partNumber: string;
    };
    const partNum = Number.parseInt(partNumber, 10);

    let buffer: Buffer;
    if (Buffer.isBuffer(request.body)) {
      buffer = request.body;
    } else if (typeof request.body === 'string') {
      buffer = Buffer.from(request.body, 'utf8');
    } else {
      buffer = Buffer.alloc(0);
    }

    const uploaded = await ctx.mediaStore.uploadPart(uploadId, partNum, buffer);
    void session;
    return reply
      .header('ETag', uploaded.eTag)
      .send({
        partNumber: partNum,
        eTag: uploaded.eTag,
        sizeBytes: uploaded.sizeBytes,
      });
  });

  app.get('/v1/media/:id/upload-status', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const status = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query('SELECT * FROM inspection_media WHERE id = $1', [id]);
      const media = res.rows[0];
      if (!media) throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Media record not found');

      const meta = (media.annotation_jsonb as Record<string, unknown> | null) ?? {};
      const uploadId = typeof meta._uploadId === 'string' ? meta._uploadId : '';
      const partCount = typeof meta._partCount === 'number' ? meta._partCount : 1;

      if (media.upload_status === 'UPLOADED' || !uploadId) {
        return {
          mediaId: media.id,
          uploadId,
          uploadStatus: media.upload_status,
          uploadedParts: [],
          missingParts: [],
          partUrls: [],
        };
      }

      const listed = await ctx.mediaStore.listParts(
        media.s3_key as string,
        uploadId,
        media.id as string,
        partCount,
      );
      const uploadedNums = new Set(listed.uploadedParts.map((p) => p.partNumber));
      const missingParts = listed.partUrls
        .filter((p) => !uploadedNums.has(p.partNumber))
        .map((p) => ({ partNumber: p.partNumber, uploadUrl: p.url }));
      return {
        mediaId: media.id,
        uploadId,
        uploadStatus: media.upload_status,
        uploadedParts: listed.uploadedParts,
        missingParts,
        partUrls: listed.partUrls,
      };
    });

    return reply.send(status);
  });

  app.post('/v1/media/:id/complete', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = MultipartCompleteBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT im.*, ro.lane_status AS ro_lane_status, ro.id AS ro_id
         FROM inspection_media im
         JOIN inspections ins ON ins.id = im.inspection_id
         JOIN repair_orders ro ON ro.id = ins.ro_id
         WHERE im.id = $1
         FOR UPDATE OF im`,
        [id],
      );
      const media = res.rows[0];
      if (!media) throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Media record not found');

      const meta = (media.annotation_jsonb as Record<string, unknown> | null) ?? {};
      const uploadId = typeof meta._uploadId === 'string' ? meta._uploadId : '';

      let finalByteSize = Number(media.byte_size);
      if (media.upload_status !== 'UPLOADED') {
        if (!uploadId) {
          throw new ApiError(400, 'MISSING_UPLOAD_ID', 'Multipart uploadId missing on media record');
        }
        const completed = await ctx.mediaStore.completeMultipart(
          media.s3_key as string,
          uploadId,
          body.parts,
          media.mime_type as string,
        );
        if (completed.byteSize > 0) {
          finalByteSize = completed.byteSize;
        }
      }

      const isPostClose =
        media.ro_lane_status === 'INVOICED' || media.ro_lane_status === 'CLOSED';
      const nextAnnotation = body.annotation_jsonb
        ? { ...meta, ...body.annotation_jsonb }
        : meta;

      const updated = await client.query(
        `UPDATE inspection_media
         SET upload_status = 'UPLOADED',
             byte_size = $1,
             needs_advisor_review = needs_advisor_review OR $2,
             annotation_jsonb = $3::jsonb
         WHERE id = $4
         RETURNING *`,
        [finalByteSize, isPostClose, JSON.stringify(nextAnnotation), id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'inspection_media',
        entityId: id,
        action: isPostClose ? 'POST_CLOSE_MEDIA_REVIEW_BUCKET' : 'MEDIA_COMPLETED',
        after: { upload_status: 'UPLOADED', byte_size: finalByteSize, needs_advisor_review: isPostClose },
        ipAddress: request.ip,
      });

      return {
        media: {
          ...updated.rows[0]!,
          byte_size: Number(updated.rows[0]!.byte_size),
          url: `/v1/media/${id}/blob`,
        },
        roId: media.ro_id as string,
        isPostClose,
      };
    });

    ctx.events.publish(session.shopId, 'dvi.media_synced', {
      roId: out.roId,
      mediaId: id,
      needsAdvisorReview: out.isPostClose,
    });

    if (out.isPostClose) {
      return reply.code(409).send({
        code: 'POST_CLOSE_CONFLICT_REVIEW',
        review_bucket: 'NEEDS_ADVISOR_REVIEW',
        message: 'Media uploaded and preserved in Needs Advisor Review bucket because RO is closed/invoiced',
        media: out.media,
      });
    }

    return reply.send({ media: out.media });
  });

  app.get('/v1/media/:id/blob', async (request, reply) => {
    const { id } = request.params as { id: string };
    const query = request.query as { token?: string };

    let shopId: string;
    let actorId: string;
    let portalRoId: string | null = null;

    const session = extractSession(request, ctx.config);
    if (session) {
      shopId = session.shopId;
      actorId = session.userId;
    } else if (query.token) {
      const tokenHash = createHash('sha256').update(query.token).digest();
      const tokenRes = await ctx.portalPool.query<{ shop_id: string; ro_id: string }>(
        'SELECT shop_id, ro_id FROM public.resolve_approval_token($1)',
        [tokenHash],
      );
      const resolved = tokenRes.rows[0];
      if (!resolved) {
        throw new ApiError(404, 'PORTAL_TOKEN_INVALID', 'Invalid or expired portal token');
      }
      shopId = resolved.shop_id;
      portalRoId = resolved.ro_id;
      actorId = 'portal_guest';
    } else {
      throw new ApiError(401, 'UNAUTHORIZED', 'Authentication or portal token required');
    }

    const media = await runTenantTx(ctx, shopId, actorId, async (client) => {
      if (actorId === 'portal_guest' && portalRoId) {
        const res = await client.query<{ s3_key: string; mime_type: string }>(
          `SELECT im.s3_key, im.mime_type
           FROM inspection_media im
           JOIN inspections ins ON ins.id = im.inspection_id
           WHERE im.id = $1
             AND ins.ro_id = $2
             AND im.needs_advisor_review = false`,
          [id, portalRoId],
        );
        return res.rows[0];
      }

      const res = await client.query<{ s3_key: string; mime_type: string }>(
        'SELECT s3_key, mime_type FROM inspection_media WHERE id = $1',
        [id],
      );
      return res.rows[0];
    });

    if (!media) {
      throw new ApiError(404, 'MEDIA_NOT_FOUND', 'Media not found');
    }

    const obj = await ctx.mediaStore.readObject(media.s3_key);
    return reply
      .header('Content-Type', media.mime_type || obj.contentType)
      .header('ETag', obj.eTag)
      .header('Cache-Control', 'private, max-age=300')
      .send(obj.buffer);
  });
}
