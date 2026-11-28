import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildSmsShareUri } from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';

const AppointmentStatusSchema = z.enum([
  'REQUESTED',
  'BOOKED',
  'CONFIRMED',
  'CHECKED_IN',
  'NO_SHOW',
  'CANCELLED',
]);

const ConfirmAppointmentBodySchema = z.object({
  bay_label: z.string().trim().nullable().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  advisor_user_id: z.string().uuid().nullable().optional(),
  scheduled_start: z.string().datetime({ offset: true }).optional(),
  scheduled_end: z.string().datetime({ offset: true }).optional(),
  notes: z.string().trim().nullable().optional(),
  expected_version: z.number().int().positive().optional(),
});

const CreateAppointmentBodySchema = z.object({
  customer_id: z.string().uuid(),
  vehicle_id: z.string().uuid(),
  advisor_user_id: z.string().uuid().nullable().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  bay_label: z.string().trim().nullable().optional(),
  scheduled_start: z.string().datetime({ offset: true }),
  scheduled_end: z.string().datetime({ offset: true }),
  estimated_hours: z.number().finite().nonnegative().optional().default(1),
  is_waiter: z.boolean().optional().default(false),
  status: AppointmentStatusSchema.optional().default('BOOKED'),
  concern_summary: z.string().trim().nullable().optional(),
  notes: z.string().trim().nullable().optional(),
  promo_code: z.string().trim().max(32).nullable().optional(),
});

const PatchAppointmentBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  bay_label: z.string().trim().nullable().optional(),
  scheduled_start: z.string().datetime({ offset: true }).optional(),
  scheduled_end: z.string().datetime({ offset: true }).optional(),
  estimated_hours: z.number().finite().nonnegative().optional(),
  is_waiter: z.boolean().optional(),
  status: AppointmentStatusSchema.optional(),
  advisor_user_id: z.string().uuid().nullable().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  concern_summary: z.string().trim().nullable().optional(),
  notes: z.string().trim().nullable().optional(),
  promo_code: z.string().trim().max(32).nullable().optional(),
});

const CheckInAppointmentBodySchema = z.object({
  bay_label: z.string().trim().nullable().optional(),
  key_tag: z.string().trim().nullable().optional(),
  odometer_in: z.number().int().nonnegative().nullable().optional(),
});

const CreateMessageBodySchema = z.object({
  ro_id: z.string().uuid().nullable().optional(),
  customer_id: z.string().uuid().optional(),
  advisor_user_id: z.string().uuid().nullable().optional(),
  direction: z.enum(['INBOUND', 'OUTBOUND']).optional().default('OUTBOUND'),
  channel: z.enum(['SMS', 'CALL_NOTE', 'EMAIL', 'PORTAL']).optional().default('SMS'),
  body: z.string().trim().min(1),
  to_contact: z.string().trim().nullable().optional(),
  from_contact: z.string().trim().nullable().optional(),
});

export function registerScheduleCommsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/appointments', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      from?: string;
      to?: string;
      bay?: string;
      bay_label?: string;
      status?: string;
    };

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.from) {
        params.push(query.from);
        clauses.push(`a.scheduled_end >= $${params.length}::timestamptz`);
      }
      if (query.to) {
        params.push(query.to);
        clauses.push(`a.scheduled_start <= $${params.length}::timestamptz`);
      }
      const bayFilter = query.bay_label ?? query.bay;
      if (bayFilter) {
        params.push(bayFilter);
        clauses.push(`a.bay_label = $${params.length}`);
      }
      if (query.status) {
        params.push(query.status);
        clauses.push(`a.status = $${params.length}`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT a.*,
                c.first_name, c.last_name, c.company_name, c.phone_e164,
                v.year, v.make, v.model, v.license_plate, v.vin,
                adv.full_name AS advisor_name,
                tech.full_name AS tech_name,
                pref_tech.full_name AS preferred_tech_name,
                ro.ro_number, ro.lane_status
         FROM appointments a
         JOIN customers c ON c.id = a.customer_id
         JOIN vehicles v ON v.id = a.vehicle_id
         LEFT JOIN users adv ON adv.id = a.advisor_user_id
         LEFT JOIN users tech ON tech.id = a.tech_user_id
         LEFT JOIN users pref_tech ON pref_tech.id = a.preferred_tech_user_id
         LEFT JOIN repair_orders ro ON ro.id = a.ro_id
         ${whereSql}
         ORDER BY a.scheduled_start ASC
         LIMIT 200`,
        params,
      );

      const shopRes = await client.query<{ bay_labels_jsonb: unknown }>(
        'SELECT bay_labels_jsonb FROM shops WHERE id = $1',
        [session.shopId],
      );
      const rawBays = shopRes.rows[0]?.bay_labels_jsonb;
      const configuredBays =
        Array.isArray(rawBays) && rawBays.length > 0
          ? rawBays.map((b) => String(b).trim()).filter(Boolean)
          : ['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4'];

      const bayHours = new Map<string, { booked_hours: number; count: number }>();
      for (const bay of configuredBays) {
        bayHours.set(bay, { booked_hours: 0, count: 0 });
      }
      for (const row of res.rows) {
        if (row.status === 'CANCELLED' || row.status === 'NO_SHOW') continue;
        const bay = (row.bay_label as string | null) ?? 'Unassigned';
        const prev = bayHours.get(bay) ?? { booked_hours: 0, count: 0 };
        prev.booked_hours += Number(row.estimated_hours ?? 0);
        prev.count += 1;
        bayHours.set(bay, prev);
      }

      return {
        appointments: res.rows.map((r) => ({
          ...r,
          estimated_hours: Number(r.estimated_hours),
          customer_name:
            (r.company_name as string | null) ||
            `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim(),
          customer_phone: (r.phone_e164 as string | null) ?? null,
          vehicle_label:
            [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle',
        })),
        bay_capacity: Array.from(bayHours.entries()).map(([bay_label, stats]) => ({
          bay_label,
          booked_hours: Number(stats.booked_hours.toFixed(2)),
          appointment_count: stats.count,
          daily_capacity_hours: 8,
        })),
      };
    });

    return reply.send(data);
  });

  app.post('/v1/appointments', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateAppointmentBodySchema.parse(request.body);

    const appt = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const vehRes = await client.query<{ id: string }>(
        'SELECT id FROM vehicles WHERE id = $1 AND customer_id = $2',
        [body.vehicle_id, body.customer_id],
      );
      if (!vehRes.rows[0]) {
        throw new ApiError(
          404,
          'VEHICLE_NOT_FOUND',
          'Vehicle not found for selected customer',
        );
      }

      const ins = await client.query(
        `INSERT INTO appointments (
           shop_id, customer_id, vehicle_id, advisor_user_id, tech_user_id,
           bay_label, scheduled_start, scheduled_end, estimated_hours,
           is_waiter, status, concern_summary, notes, promo_code
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9, $10, $11, $12, $13, $14)
         RETURNING *`,
        [
          session.shopId,
          body.customer_id,
          body.vehicle_id,
          body.advisor_user_id ?? session.userId,
          body.tech_user_id ?? null,
          body.bay_label ?? null,
          body.scheduled_start,
          body.scheduled_end,
          body.estimated_hours.toFixed(2),
          body.is_waiter,
          body.status,
          body.concern_summary ?? null,
          body.notes ?? null,
          body.promo_code ? body.promo_code.trim().toUpperCase() : null,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'appointment',
        entityId: ins.rows[0]!.id as string,
        action: 'CREATE_APPOINTMENT',
        after: ins.rows[0]!,
        ipAddress: request.ip,
      });

      return {
        ...ins.rows[0]!,
        estimated_hours: Number(ins.rows[0]!.estimated_hours),
      };
    });

    ctx.events.publish(session.shopId, 'appointment.updated', { appointmentId: appt.id });
    return reply.code(201).send({ appointment: appt });
  });

  app.patch('/v1/appointments/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = PatchAppointmentBodySchema.parse(request.body ?? {});

    const appt = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query(
        'SELECT * FROM appointments WHERE id = $1 FOR UPDATE',
        [id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
      }

      if (body.expected_version !== undefined && existing.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Appointment version mismatch', {
          current_version: existing.version,
        });
      }

      const updatedRes = await client.query(
        `UPDATE appointments
         SET bay_label = CASE WHEN $1::boolean THEN $2 ELSE bay_label END,
             scheduled_start = COALESCE($3::timestamptz, scheduled_start),
             scheduled_end = COALESCE($4::timestamptz, scheduled_end),
             estimated_hours = COALESCE($5, estimated_hours),
             is_waiter = COALESCE($6, is_waiter),
             status = COALESCE($7, status),
             advisor_user_id = CASE WHEN $8::boolean THEN $9 ELSE advisor_user_id END,
             tech_user_id = CASE WHEN $10::boolean THEN $11 ELSE tech_user_id END,
             concern_summary = CASE WHEN $12::boolean THEN $13 ELSE concern_summary END,
             notes = CASE WHEN $14::boolean THEN $15 ELSE notes END,
             version = version + 1,
             updated_at = now()
         WHERE id = $16
         RETURNING *`,
        [
          body.bay_label !== undefined,
          body.bay_label ?? null,
          body.scheduled_start ?? null,
          body.scheduled_end ?? null,
          body.estimated_hours !== undefined ? body.estimated_hours.toFixed(2) : null,
          body.is_waiter ?? null,
          body.status ?? null,
          body.advisor_user_id !== undefined,
          body.advisor_user_id ?? null,
          body.tech_user_id !== undefined,
          body.tech_user_id ?? null,
          body.concern_summary !== undefined,
          body.concern_summary ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          id,
        ],
      );

      return {
        ...updatedRes.rows[0]!,
        estimated_hours: Number(updatedRes.rows[0]!.estimated_hours),
      };
    });

    ctx.events.publish(session.shopId, 'appointment.updated', { appointmentId: id });
    return reply.send({ appointment: appt });
  });

  app.post('/v1/appointments/:id/confirm', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = ConfirmAppointmentBodySchema.parse(request.body ?? {});

    const appt = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
      }
      if (body.expected_version !== undefined && existing.version !== body.expected_version) {
        throw new ApiError(409, 'VERSION_CONFLICT', 'Appointment version mismatch', {
          current_version: existing.version,
        });
      }
      if (existing.status === 'CANCELLED') {
        throw new ApiError(422, 'APPOINTMENT_CANCELLED', 'Cannot confirm a cancelled appointment');
      }

      const updRes = await client.query(
        `UPDATE appointments
         SET status = 'CONFIRMED',
             bay_label = COALESCE($1, bay_label, 'Bay 1'),
             tech_user_id = COALESCE($2, tech_user_id, preferred_tech_user_id),
             advisor_user_id = COALESCE($3, advisor_user_id, $4),
             scheduled_start = COALESCE($5::timestamptz, scheduled_start),
             scheduled_end = COALESCE($6::timestamptz, scheduled_end),
             notes = COALESCE($7, notes),
             version = version + 1,
             updated_at = now()
         WHERE id = $8
         RETURNING *`,
        [
          body.bay_label ?? null,
          body.tech_user_id ?? null,
          body.advisor_user_id ?? null,
          session.userId,
          body.scheduled_start ?? null,
          body.scheduled_end ?? null,
          body.notes ?? null,
          id,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'appointment',
        entityId: id,
        action: 'CONFIRM_APPOINTMENT',
        before: { status: existing.status, bay_label: existing.bay_label },
        after: {
          status: updRes.rows[0]!.status,
          bay_label: updRes.rows[0]!.bay_label,
        },
        ipAddress: request.ip,
      });

      return {
        ...updRes.rows[0]!,
        estimated_hours: Number(updRes.rows[0]!.estimated_hours),
      };
    });

    ctx.events.publish(session.shopId, 'appointment.updated', { appointmentId: id });
    return reply.send({ appointment: appt });
  });

  app.post('/v1/appointments/:id/check-in', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = CheckInAppointmentBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const apptRes = await client.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const appt = apptRes.rows[0];
      if (!appt) {
        throw new ApiError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
      }
      if (appt.status === 'CANCELLED') {
        throw new ApiError(422, 'APPOINTMENT_CANCELLED', 'Cannot check in a cancelled appointment');
      }

      if (appt.ro_id) {
        const existingRo = await client.query('SELECT * FROM repair_orders WHERE id = $1', [
          appt.ro_id,
        ]);
        if (existingRo.rows[0]) {
          return {
            appointment: { ...appt, estimated_hours: Number(appt.estimated_hours) },
            repair_order: existingRo.rows[0],
            already_checked_in: true,
          };
        }
      }

      const shopRes = await client.query<{ next_ro_number: number; ro_number_offset: number }>(
        'SELECT next_ro_number, ro_number_offset FROM shops WHERE id = $1 FOR UPDATE',
        [session.shopId],
      );
      const shop = shopRes.rows[0]!;
      const roNumber = Math.max(shop.next_ro_number, shop.ro_number_offset);
      await client.query('UPDATE shops SET next_ro_number = $1 WHERE id = $2', [
        roNumber + 1,
        session.shopId,
      ]);

      const vehRes = await client.query<{ odometer_last: number | null }>(
        'SELECT odometer_last FROM vehicles WHERE id = $1',
        [appt.vehicle_id],
      );

      const bayLabel = body.bay_label !== undefined ? body.bay_label : (appt.bay_label ?? null);
      const odometerIn =
        body.odometer_in !== undefined ? body.odometer_in : (vehRes.rows[0]?.odometer_last ?? null);

      const roRes = await client.query(
        `INSERT INTO repair_orders (
           shop_id, ro_number, customer_id, vehicle_id, advisor_user_id, lead_tech_user_id,
           bay_label, key_tag, is_waiter, lane_status, odometer_in, customer_concern
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'INTAKE', $10, $11)
         RETURNING *`,
        [
          session.shopId,
          roNumber,
          appt.customer_id,
          appt.vehicle_id,
          appt.advisor_user_id ?? session.userId,
          appt.tech_user_id ?? null,
          bayLabel,
          body.key_tag ?? null,
          Boolean(appt.is_waiter),
          odometerIn,
          appt.concern_summary ?? appt.notes ?? 'Scheduled Appointment Check-In',
        ],
      );
      const ro = roRes.rows[0]!;

      await client.query(
        `INSERT INTO jobs (shop_id, ro_id, title, customer_description, tech_user_id, sort_order)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        [
          session.shopId,
          ro.id,
          appt.concern_summary ?? 'Scheduled Service & Inspection',
          appt.notes ?? appt.concern_summary ?? null,
          appt.tech_user_id ?? null,
        ],
      );

      const updatedApptRes = await client.query(
        `UPDATE appointments
         SET ro_id = $1,
             status = 'CHECKED_IN',
             bay_label = COALESCE($2, bay_label),
             version = version + 1,
             updated_at = now()
         WHERE id = $3
         RETURNING *`,
        [ro.id, body.bay_label ?? null, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'appointment',
        entityId: id,
        action: 'CHECK_IN_APPOINTMENT',
        after: { ro_id: ro.id, ro_number: roNumber },
        ipAddress: request.ip,
      });

      return {
        appointment: {
          ...updatedApptRes.rows[0]!,
          estimated_hours: Number(updatedApptRes.rows[0]!.estimated_hours),
        },
        repair_order: ro,
        already_checked_in: false,
      };
    });

    if (!out.already_checked_in) {
      ctx.events.publish(session.shopId, 'ro.created', {
        roId: out.repair_order.id,
        roNumber: out.repair_order.ro_number,
        laneStatus: 'INTAKE',
      });
      ctx.events.publish(session.shopId, 'appointment.updated', { appointmentId: id });
    }

    return reply.code(out.already_checked_in ? 200 : 201).send(out);
  });

  app.get('/v1/messages', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      ro_id?: string;
      advisor_id?: string;
      customer_id?: string;
      unread_only?: string;
    };

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.ro_id) {
        params.push(query.ro_id);
        clauses.push(`cm.ro_id = $${params.length}`);
      }
      if (query.advisor_id) {
        params.push(query.advisor_id);
        clauses.push(`cm.advisor_user_id = $${params.length}`);
      }
      if (query.customer_id) {
        params.push(query.customer_id);
        clauses.push(`cm.customer_id = $${params.length}`);
      }
      if (query.unread_only === 'true') {
        clauses.push(`cm.direction = 'INBOUND' AND cm.read_at IS NULL`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await client.query(
        `SELECT cm.*,
                c.first_name, c.last_name, c.company_name, c.phone_e164,
                ro.ro_number,
                u.full_name AS advisor_name
         FROM customer_messages cm
         JOIN customers c ON c.id = cm.customer_id
         LEFT JOIN repair_orders ro ON ro.id = cm.ro_id
         LEFT JOIN users u ON u.id = cm.advisor_user_id
         ${whereSql}
         ORDER BY cm.created_at DESC
         LIMIT 200`,
        params,
      );

      const unreadRes = await client.query<{ cnt: string }>(
        `SELECT count(*) AS cnt FROM customer_messages WHERE direction = 'INBOUND' AND read_at IS NULL`,
      );

      return {
        messages: res.rows.map((m) => ({
          ...m,
          customer_name:
            (m.company_name as string | null) ||
            `${m.first_name ?? ''} ${m.last_name ?? ''}`.trim(),
          customer_phone: (m.phone_e164 as string | null) ?? null,
        })),
        unread_count: Number(unreadRes.rows[0]?.cnt ?? '0'),
      };
    });

    return reply.send(data);
  });

  app.post('/v1/messages', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateMessageBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let customerId = body.customer_id ?? null;
      let roNumber = 0;

      if (body.ro_id) {
        const roRes = await client.query<{
          customer_id: string;
          ro_number: number;
          advisor_user_id: string | null;
        }>('SELECT customer_id, ro_number, advisor_user_id FROM repair_orders WHERE id = $1', [
          body.ro_id,
        ]);
        if (!roRes.rows[0]) {
          throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        }
        customerId = customerId ?? roRes.rows[0].customer_id;
        roNumber = roRes.rows[0].ro_number;
      }

      if (!customerId) {
        throw new ApiError(400, 'CUSTOMER_REQUIRED', 'customer_id or ro_id is required');
      }

      const shopRes = await client.query<{ name: string; phone: string | null }>(
        'SELECT name, phone FROM shops WHERE id = $1',
        [session.shopId],
      );
      const custRes = await client.query<{
        first_name: string;
        last_name: string;
        company_name: string | null;
        phone_e164: string | null;
      }>('SELECT first_name, last_name, company_name, phone_e164 FROM customers WHERE id = $1', [
        customerId,
      ]);
      const cust = custRes.rows[0];
      if (!cust) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }
      const shop = shopRes.rows[0]!;

      const toContact = body.to_contact ?? cust.phone_e164 ?? null;
      const fromContact = body.from_contact ?? shop.phone ?? null;

      const ins = await client.query(
        `INSERT INTO customer_messages (
           shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
           body, from_contact, to_contact, read_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $5 = 'OUTBOUND' THEN now() ELSE NULL END)
         RETURNING *`,
        [
          session.shopId,
          body.ro_id ?? null,
          customerId,
          body.advisor_user_id ?? session.userId,
          body.direction,
          body.channel,
          body.body,
          fromContact,
          toContact,
        ],
      );

      const smsShareUri = toContact
        ? `sms:${toContact.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(body.body)}`
        : buildSmsShareUri({
            toPhoneE164: '',
            shopName: shop.name,
            roNumber,
            vehicleLabel: '',
            approvalUrl: '',
          }).split('?&body=')[0] + `?&body=${encodeURIComponent(body.body)}`;

      return {
        message: {
          ...ins.rows[0]!,
          customer_name:
            cust.company_name || `${cust.first_name} ${cust.last_name}`.trim(),
          customer_phone: cust.phone_e164 ?? null,
          ro_number: roNumber || null,
        },
        smsShareUri,
      };
    });

    ctx.events.publish(session.shopId, 'comms.message_created', {
      messageId: out.message.id,
      roId: body.ro_id ?? null,
      customerId: out.message.customer_id,
    });

    return reply.code(201).send(out);
  });

  app.patch('/v1/messages/:id/read', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const message = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `UPDATE customer_messages SET read_at = COALESCE(read_at, now()) WHERE id = $1 RETURNING *`,
        [id],
      );
      if (!res.rows[0]) {
        throw new ApiError(404, 'MESSAGE_NOT_FOUND', 'Message not found');
      }
      return res.rows[0]!;
    });

    return reply.send({ message });
  });
}
