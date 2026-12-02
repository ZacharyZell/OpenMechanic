import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  InboxThreadDtoSchema,
  SendInboxMessageBodySchema,
  buildSmsShareUri,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadDecryptedIntegrationCredentials } from './integrations.js';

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
  mode: z.enum(['AUTO', 'LIVE', 'SANDBOX']).optional().default('AUTO'),
});

async function dispatchAndRecordCustomerMessage(params: {
  client: PoolClient;
  ctx: AppContext;
  shopId: string;
  userId: string;
  roId: string | null;
  customerId: string | null;
  advisorUserId: string | null;
  direction: 'INBOUND' | 'OUTBOUND';
  channel: 'SMS' | 'CALL_NOTE' | 'EMAIL' | 'PORTAL';
  body: string;
  toContact: string | null;
  fromContact: string | null;
  mode: 'AUTO' | 'LIVE' | 'SANDBOX';
}) {
  const { client, ctx, shopId, userId, direction, channel, body, mode } = params;
  let customerId = params.customerId;
  let roNumber = 0;

  if (params.roId) {
    const roRes = await client.query<{
      customer_id: string;
      ro_number: number;
      advisor_user_id: string | null;
    }>('SELECT customer_id, ro_number, advisor_user_id FROM repair_orders WHERE id = $1', [
      params.roId,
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
    [shopId],
  );
  const custRes = await client.query<{
    first_name: string;
    last_name: string;
    company_name: string | null;
    phone_e164: string | null;
    sms_opt_in: boolean;
    sms_opt_out: boolean;
    sms_opted_out_at: Date | string | null;
  }>(
    `SELECT first_name, last_name, company_name, phone_e164,
            sms_opt_in, sms_opt_out, sms_opted_out_at
     FROM customers
     WHERE id = $1`,
    [customerId],
  );
  const cust = custRes.rows[0];
  if (!cust) {
    throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
  }
  const shop = shopRes.rows[0]!;

  // TCPA / A2P 10DLC guard: never send outbound SMS when customer opted out or STOP was received.
  if (direction === 'OUTBOUND' && channel === 'SMS') {
    if (cust.sms_opted_out_at !== null || cust.sms_opt_out || !cust.sms_opt_in) {
      throw new ApiError(
        422,
        'SMS_OPTED_OUT',
        'Customer has opted out of SMS messages. They must reply START before texting.',
      );
    }
  }

  let toContact = params.toContact ?? cust.phone_e164 ?? null;
  let fromContact = params.fromContact ?? shop.phone ?? null;
  let deliveryStatus: 'LOCAL' | 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' = 'LOCAL';
  let providerMessageSid: string | null = null;
  let deliveryError: string | null = null;

  if (direction === 'OUTBOUND' && channel === 'SMS') {
    if (mode === 'SANDBOX') {
      deliveryStatus = 'SENT';
      providerMessageSid = `SM_SANDBOX_${Date.now().toString(36)}`;
    } else {
      const twilioCreds = await loadDecryptedIntegrationCredentials(client, ctx, shopId, 'twilio');
      const accountSid = twilioCreds?.account_sid?.trim() ?? '';
      const authToken = twilioCreds?.auth_token?.trim() ?? '';
      const configuredFrom =
        twilioCreds?.from_number?.trim() || twilioCreds?.from_phone?.trim() || '';

      if (!accountSid || !authToken || !configuredFrom) {
        if (mode === 'LIVE') {
          throw new ApiError(
            428,
            'PARTNER_CREDENTIALS_REQUIRED',
            'Twilio Account SID, Auth Token, and From Number are required in Settings -> Integrations before sending LIVE SMS.',
          );
        }
      } else {
        if (!toContact) {
          throw new ApiError(
            422,
            'CUSTOMER_PHONE_REQUIRED',
            'Customer phone_e164 is required to send SMS via Twilio.',
          );
        }
        fromContact = fromContact ?? configuredFrom;
        const form = new URLSearchParams({
          To: toContact,
          From: configuredFrom,
          Body: body,
        });
        const authHeader = Buffer.from(`${accountSid}:${authToken}`, 'utf8').toString('base64');
        const twRes = await fetch(
          `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
          {
            method: 'POST',
            headers: {
              Authorization: `Basic ${authHeader}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: form.toString(),
          },
        );
        if (!twRes.ok) {
          const errText = await twRes.text().catch(() => '');
          deliveryStatus = 'FAILED';
          deliveryError = `Twilio HTTP ${twRes.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`;
          if (mode === 'LIVE') {
            throw new ApiError(502, 'TWILIO_DISPATCH_FAILED', deliveryError);
          }
        } else {
          const twJson = (await twRes.json().catch(() => ({}))) as {
            sid?: string;
            status?: string;
          };
          providerMessageSid = twJson.sid ?? null;
          deliveryStatus = twJson.status?.toLowerCase() === 'sent' ? 'SENT' : 'QUEUED';
        }
      }
    }
  }

  const ins = await client.query(
    `INSERT INTO customer_messages (
       shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
       body, from_contact, to_contact, provider_message_sid,
       delivery_status, delivery_error, read_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
       CASE WHEN $5 = 'OUTBOUND' THEN now() ELSE NULL END
     )
     RETURNING *`,
    [
      shopId,
      params.roId ?? null,
      customerId,
      params.advisorUserId ?? userId,
      direction,
      channel,
      body,
      fromContact,
      toContact,
      providerMessageSid,
      deliveryStatus,
      deliveryError,
    ],
  );

  const smsShareUri = toContact
    ? `sms:${toContact.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(body)}`
    : buildSmsShareUri({
        toPhoneE164: '',
        shopName: shop.name,
        roNumber,
        vehicleLabel: '',
        approvalUrl: '',
      }).split('?&body=')[0] + `?&body=${encodeURIComponent(body)}`;

  return {
    message: {
      ...ins.rows[0]!,
      customer_name: cust.company_name || `${cust.first_name} ${cust.last_name}`.trim(),
      customer_phone: cust.phone_e164 ?? null,
      ro_number: roNumber || null,
    },
    smsShareUri,
  };
}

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

      const unreadRes = await client.query<{ cnt: string; threads_cnt: string }>(
        `SELECT count(*) AS cnt, count(DISTINCT customer_id) AS threads_cnt
         FROM customer_messages
         WHERE direction = 'INBOUND' AND read_at IS NULL`,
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
        unread_threads_count: Number(unreadRes.rows[0]?.threads_cnt ?? '0'),
      };
    });

    return reply.send(data);
  });

  app.post('/v1/messages', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CreateMessageBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      dispatchAndRecordCustomerMessage({
        client,
        ctx,
        shopId: session.shopId,
        userId: session.userId,
        roId: body.ro_id ?? null,
        customerId: body.customer_id ?? null,
        advisorUserId: body.advisor_user_id ?? null,
        direction: body.direction,
        channel: body.channel,
        body: body.body,
        toContact: body.to_contact ?? null,
        fromContact: body.from_contact ?? null,
        mode: body.mode,
      }),
    );

    ctx.events.publish(session.shopId, 'comms.message_created', {
      messageId: out.message.id,
      roId: body.ro_id ?? null,
      customerId: out.message.customer_id,
    });
    ctx.events.publish(session.shopId, 'inbox.updated', {
      customerId: out.message.customer_id,
      messageId: out.message.id,
      action: 'MESSAGE_CREATED',
    });

    return reply.code(201).send(out);
  });

  app.get('/v1/inbox/threads', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string; unread_only?: string };

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = ['r.rn = 1'];
      const params: unknown[] = [];

      if (query.unread_only === 'true') {
        clauses.push('r.unread_count > 0');
      }
      if (query.q && query.q.trim().length > 0) {
        params.push(`%${query.q.trim()}%`);
        const p = `$${params.length}`;
        clauses.push(
          `(c.first_name ILIKE ${p} OR c.last_name ILIKE ${p} OR COALESCE(c.company_name, '') ILIKE ${p} OR COALESCE(c.phone_e164, '') ILIKE ${p} OR r.body ILIKE ${p})`,
        );
      }

      const res = await client.query<{
        customer_id: string;
        customer_name: string;
        phone_e164: string | null;
        sms_opt_in: boolean;
        sms_opt_out: boolean;
        sms_opted_out_at: Date | string | null;
        unread_count: number;
        last_message_body: string;
        last_message_direction: 'INBOUND' | 'OUTBOUND';
        last_message_at: Date | string;
        latest_ro_id: string | null;
        latest_ro_number: number | null;
        delivery_status: 'LOCAL' | 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED';
      }>(
        `WITH ranked AS (
           SELECT
             cm.*,
             ROW_NUMBER() OVER (PARTITION BY cm.customer_id ORDER BY cm.created_at DESC, cm.id DESC) AS rn,
             COUNT(*) FILTER (WHERE cm.direction = 'INBOUND' AND cm.read_at IS NULL)
               OVER (PARTITION BY cm.customer_id) AS unread_count
           FROM customer_messages cm
         ),
         latest_ro AS (
           SELECT DISTINCT ON (ro.customer_id)
             ro.customer_id,
             ro.id AS ro_id,
             ro.ro_number
           FROM repair_orders ro
           ORDER BY ro.customer_id, ro.updated_at DESC
         )
         SELECT
           c.id AS customer_id,
           COALESCE(NULLIF(trim(c.company_name), ''), trim(concat_ws(' ', c.first_name, c.last_name))) AS customer_name,
           c.phone_e164,
           c.sms_opt_in,
           c.sms_opt_out,
           c.sms_opted_out_at,
           r.unread_count::int AS unread_count,
           r.body AS last_message_body,
           r.direction AS last_message_direction,
           r.created_at AS last_message_at,
           COALESCE(r.ro_id, lr.ro_id) AS latest_ro_id,
           COALESCE(msg_ro.ro_number, lr.ro_number) AS latest_ro_number,
           r.delivery_status
         FROM ranked r
         JOIN customers c ON c.id = r.customer_id
         LEFT JOIN repair_orders msg_ro ON msg_ro.id = r.ro_id
         LEFT JOIN latest_ro lr ON lr.customer_id = c.id
         WHERE ${clauses.join(' AND ')}
         ORDER BY r.unread_count DESC, r.created_at DESC
         LIMIT 200`,
        params,
      );

      const threads = res.rows.map((row) =>
        InboxThreadDtoSchema.parse({
          customer_id: row.customer_id,
          customer_name: row.customer_name,
          phone_e164: row.phone_e164 ?? null,
          sms_opt_in: Boolean(row.sms_opt_in),
          sms_opt_out: Boolean(row.sms_opt_out),
          sms_opted_out_at: row.sms_opted_out_at
            ? row.sms_opted_out_at instanceof Date
              ? row.sms_opted_out_at.toISOString()
              : String(row.sms_opted_out_at)
            : null,
          unread_count: Number(row.unread_count ?? 0),
          last_message_body: row.last_message_body,
          last_message_direction: row.last_message_direction,
          last_message_at:
            row.last_message_at instanceof Date
              ? row.last_message_at.toISOString()
              : String(row.last_message_at),
          latest_ro_id: row.latest_ro_id ?? null,
          latest_ro_number: row.latest_ro_number ?? null,
          delivery_status: row.delivery_status ?? 'LOCAL',
        }),
      );

      const totalUnread = threads.reduce((acc, t) => acc + t.unread_count, 0);
      return { threads, total_unread: totalUnread };
    });

    return reply.send(data);
  });

  app.get('/v1/inbox/threads/:customerId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { customerId } = z.object({ customerId: z.string().uuid() }).parse(request.params);

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<{
        id: string;
        first_name: string;
        last_name: string;
        company_name: string | null;
        phone_e164: string | null;
        email: string | null;
        sms_opt_in: boolean;
        sms_opt_out: boolean;
        sms_opted_out_at: Date | string | null;
      }>(
        `SELECT id, first_name, last_name, company_name, phone_e164, email,
                sms_opt_in, sms_opt_out, sms_opted_out_at
         FROM customers
         WHERE id = $1`,
        [customerId],
      );
      const cust = custRes.rows[0];
      if (!cust) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const rosRes = await client.query(
        `SELECT ro.id, ro.ro_number, ro.lane_status, ro.updated_at,
                v.year, v.make, v.model, v.license_plate
         FROM repair_orders ro
         LEFT JOIN vehicles v ON v.id = ro.vehicle_id
         WHERE ro.customer_id = $1 AND ro.lane_status NOT IN ('CLOSED', 'VOIDED')
         ORDER BY ro.updated_at DESC
         LIMIT 10`,
        [customerId],
      );

      const msgsRes = await client.query(
        `SELECT cm.*, ro.ro_number, u.full_name AS advisor_name
         FROM customer_messages cm
         LEFT JOIN repair_orders ro ON ro.id = cm.ro_id
         LEFT JOIN users u ON u.id = cm.advisor_user_id
         WHERE cm.customer_id = $1
         ORDER BY cm.created_at ASC, cm.id ASC
         LIMIT 500`,
        [customerId],
      );

      return {
        customer: {
          ...cust,
          customer_name: cust.company_name || `${cust.first_name} ${cust.last_name}`.trim(),
        },
        active_ros: rosRes.rows,
        messages: msgsRes.rows,
      };
    });

    return reply.send(data);
  });

  app.post('/v1/inbox/threads/:customerId/read', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { customerId } = z.object({ customerId: z.string().uuid() }).parse(request.params);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custCheck = await client.query('SELECT id FROM customers WHERE id = $1', [customerId]);
      if (!custCheck.rows[0]) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      const res = await client.query(
        `UPDATE customer_messages
         SET read_at = now()
         WHERE customer_id = $1 AND direction = 'INBOUND' AND read_at IS NULL`,
        [customerId],
      );
      return { ok: true, updated_count: res.rowCount ?? 0 };
    });

    ctx.events.publish(session.shopId, 'inbox.updated', {
      customerId,
      action: 'THREAD_MARKED_READ',
      updatedCount: out.updated_count,
    });

    return reply.send(out);
  });

  app.post('/v1/inbox/threads/:customerId/messages', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { customerId } = z.object({ customerId: z.string().uuid() }).parse(request.params);
    const body = SendInboxMessageBodySchema.parse(request.body);

    const out = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      dispatchAndRecordCustomerMessage({
        client,
        ctx,
        shopId: session.shopId,
        userId: session.userId,
        roId: body.ro_id ?? null,
        customerId,
        advisorUserId: session.userId,
        direction: 'OUTBOUND',
        channel: body.channel,
        body: body.body,
        toContact: null,
        fromContact: null,
        mode: body.mode,
      }),
    );

    ctx.events.publish(session.shopId, 'comms.message_created', {
      messageId: out.message.id,
      roId: body.ro_id ?? null,
      customerId: out.message.customer_id,
    });
    ctx.events.publish(session.shopId, 'inbox.updated', {
      customerId: out.message.customer_id,
      messageId: out.message.id,
      action: 'MESSAGE_CREATED',
    });
    ctx.events.publish(session.shopId, 'inbox.updated', {
      customerId: out.message.customer_id,
      messageId: out.message.id,
      action: 'OUTBOUND_MESSAGE_SENT',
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

    ctx.events.publish(session.shopId, 'inbox.updated', {
      customerId: message.customer_id,
      messageId: message.id,
      action: 'MESSAGE_MARKED_READ',
    });

    return reply.send({ message });
  });
}
