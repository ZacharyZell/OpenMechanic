import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildSmsShareUri } from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';

const PatchFollowupBodySchema = z.object({
  status: z.enum(['OPEN', 'SNOOZED', 'DISMISSED']),
  snoozed_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

const SendFollowupBodySchema = z.object({
  channel: z.enum(['SMS', 'EMAIL', 'CALL_NOTE']).optional().default('SMS'),
  message_body: z.string().trim().min(1).optional(),
  message: z.string().trim().min(1).optional(),
});

const BookFollowupBodySchema = z.object({
  bay_label: z.string().trim().nullable().optional(),
  scheduled_start: z.string().datetime({ offset: true }).optional(),
  scheduled_end: z.string().datetime({ offset: true }).optional(),
  estimated_hours: z.number().finite().positive().optional().default(1.5),
  is_waiter: z.boolean().optional().default(false),
  advisor_user_id: z.string().uuid().nullable().optional(),
  tech_user_id: z.string().uuid().nullable().optional(),
  notes: z.string().trim().nullable().optional(),
});

function addDaysIsoDate(base: Date, days: number): string {
  const d = new Date(base.getTime() + days * 86400_000);
  return d.toISOString().slice(0, 10);
}

function buildFollowupSmsUri(opts: {
  phoneE164: string | null;
  shopName: string;
  shopPhone: string | null;
  bookingUrl: string;
  roNumber: number | null;
  vehicleLabel: string;
  customBody?: string;
  title: string;
}): string {
  const sanitizedPhone = (opts.phoneE164 ?? '').trim().replace(/[^\d+]/g, '');
  if (opts.customBody?.trim()) {
    return `sms:${sanitizedPhone}?&body=${encodeURIComponent(opts.customBody.trim())}`;
  }
  const baseUri = buildSmsShareUri({
    toPhoneE164: opts.phoneE164 ?? '',
    shopName: opts.shopName,
    roNumber: opts.roNumber ?? 0,
    vehicleLabel: opts.vehicleLabel,
    approvalUrl: opts.bookingUrl,
  });
  const body = `Hi from ${opts.shopName}: reminder for your ${opts.vehicleLabel} (${opts.title}). Book online anytime: ${opts.bookingUrl}${opts.shopPhone ? ` or call ${opts.shopPhone}` : ''}`;
  const prefix = baseUri.split('?&body=')[0] ?? `sms:${sanitizedPhone}`;
  return `${prefix}?&body=${encodeURIComponent(body)}`;
}

async function runRetentionScanInTx(
  client: import('pg').PoolClient,
  shopId: string,
  referenceDate: Date = new Date(),
) {
  let insertedCount = 0;
  let totalEstimatedCents = 0n;

  const declinedRes = await client.query<{
    job_id: string;
    ro_id: string;
    ro_number: number;
    customer_id: string;
    vehicle_id: string;
    title: string;
    customer_description: string | null;
    year: number | null;
    make: string | null;
    model: string | null;
  }>(
    `SELECT j.id AS job_id, j.ro_id, ro.ro_number, ro.customer_id, ro.vehicle_id,
            j.title, j.customer_description, v.year, v.make, v.model
     FROM jobs j
     JOIN repair_orders ro ON ro.id = j.ro_id
     JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE j.shop_id = $1
       AND j.approval_status IN ('DECLINED', 'DEFERRED')
       AND ro.lane_status <> 'VOIDED'
     ORDER BY j.updated_at DESC`,
    [shopId],
  );

  const declinedIds = declinedRes.rows.map((r) => r.job_id);
  const lineSumsByJob = new Map<string, bigint>();
  if (declinedIds.length > 0) {
    const linesRes = await client.query<{ job_id: string; line_subtotal_cents: string }>(
      `SELECT job_id, line_subtotal_cents FROM line_items WHERE shop_id = $1 AND job_id = ANY($2::uuid[])`,
      [shopId, declinedIds],
    );
    for (const li of linesRes.rows) {
      const prev = lineSumsByJob.get(li.job_id) ?? 0n;
      const sub = toBigInt(li.line_subtotal_cents);
      lineSumsByJob.set(li.job_id, prev + (sub > 0n ? sub : 0n));
    }
  }

  for (const job of declinedRes.rows) {
    const estCents = lineSumsByJob.get(job.job_id) ?? 0n;
    const dueDate = addDaysIsoDate(referenceDate, 7);
    const vehicleLabel = [job.year, job.make, job.model].filter(Boolean).join(' ') || 'Vehicle';
    const ins = await client.query<{ id: string }>(
      `INSERT INTO retention_followups (
         shop_id, customer_id, vehicle_id, source_ro_id, source_job_id, kind,
         title, reason_summary, due_date, estimated_cents, status
       ) VALUES ($1, $2, $3, $4, $5, 'DECLINED_JOB', $6, $7, $8::date, $9, 'OPEN')
       ON CONFLICT (
         shop_id,
         vehicle_id,
         kind,
         COALESCE(source_job_id, source_ro_id, '00000000-0000-0000-0000-000000000000'::uuid)
       ) DO NOTHING
       RETURNING id`,
      [
        shopId,
        job.customer_id,
        job.vehicle_id,
        job.ro_id,
        job.job_id,
        `${job.title} (RO #${job.ro_number})`,
        job.customer_description?.trim() ||
          `Declined recommendation on ${vehicleLabel} from RO #${job.ro_number}.`,
        dueDate,
        estCents.toString(),
      ],
    );
    if (ins.rows[0]) {
      insertedCount += 1;
      totalEstimatedCents += estCents;
    }
  }

  const oilCutoff = addDaysIsoDate(referenceDate, -90);
  const completedRos = await client.query<{
    ro_id: string;
    ro_number: number;
    customer_id: string;
    vehicle_id: string;
    closed_anchor: string;
    year: number | null;
    make: string | null;
    model: string | null;
  }>(
    `SELECT ro.id AS ro_id, ro.ro_number, ro.customer_id, ro.vehicle_id,
            COALESCE(ro.updated_at, ro.created_at) AS closed_anchor,
            v.year, v.make, v.model
     FROM repair_orders ro
     JOIN vehicles v ON v.id = ro.vehicle_id
     WHERE ro.shop_id = $1
       AND ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')
       AND COALESCE(ro.updated_at, ro.created_at)::date <= $2::date
     ORDER BY COALESCE(ro.updated_at, ro.created_at) DESC`,
    [shopId, oilCutoff],
  );

  for (const ro of completedRos.rows) {
    const anchorDate = new Date(ro.closed_anchor);
    const ageDays = Math.floor((referenceDate.getTime() - anchorDate.getTime()) / 86400_000);
    const isAnnual = ageDays >= 330;
    const kind = isAnnual ? 'ANNUAL_INSPECTION' : 'OIL_SERVICE_DUE';
    const vehicleLabel = [ro.year, ro.make, ro.model].filter(Boolean).join(' ') || 'Vehicle';

    const lineAgg = await client.query<{ line_subtotal_cents: string }>(
      `SELECT line_subtotal_cents FROM line_items WHERE shop_id = $1 AND ro_id = $2`,
      [shopId, ro.ro_id],
    );
    let roSum = 0n;
    for (const l of lineAgg.rows) {
      const sub = toBigInt(l.line_subtotal_cents);
      if (sub > 0n) roSum += sub;
    }
    const defaultEst = isAnnual ? 16500n : 14900n;
    const estCents = roSum > 0n && roSum < 60000n ? roSum : defaultEst;
    const dueDate = addDaysIsoDate(referenceDate, isAnnual ? 14 : 3);

    const ins = await client.query<{ id: string }>(
      `INSERT INTO retention_followups (
         shop_id, customer_id, vehicle_id, source_ro_id, source_job_id, kind,
         title, reason_summary, due_date, estimated_cents, status
       ) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8::date, $9, 'OPEN')
       ON CONFLICT (
         shop_id,
         vehicle_id,
         kind,
         COALESCE(source_job_id, source_ro_id, '00000000-0000-0000-0000-000000000000'::uuid)
       ) DO NOTHING
       RETURNING id`,
      [
        shopId,
        ro.customer_id,
        ro.vehicle_id,
        ro.ro_id,
        kind,
        isAnnual
          ? `Annual Safety & Emissions Inspection (${vehicleLabel})`
          : `Full Synthetic Oil Service & 27-Pt DVI (${vehicleLabel})`,
        isAnnual
          ? `${vehicleLabel} is approaching 12 months since RO #${ro.ro_number}; schedule annual check.`
          : `${vehicleLabel} is due for routine synthetic oil & filter maintenance following RO #${ro.ro_number}.`,
        dueDate,
        estCents.toString(),
      ],
    );
    if (ins.rows[0]) {
      insertedCount += 1;
      totalEstimatedCents += estCents;
    }
  }

  return {
    shop_id: shopId,
    inserted_count: insertedCount,
    created_count: insertedCount,
    declined_scanned: declinedRes.rows.length,
    maintenance_scanned: completedRos.rows.length,
    total_estimated_cents: Number(totalEstimatedCents),
  };
}

async function loadFollowupsPayload(
  client: import('pg').PoolClient,
  shopId: string,
  appOrigin: string,
  filters: { status?: string; kind?: string } = {},
) {
  const shopRes = await client.query<{
    name: string;
    phone: string | null;
    public_slug: string | null;
  }>('SELECT name, phone, public_slug FROM shops WHERE id = $1', [shopId]);
  const shop = shopRes.rows[0];

  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`rf.status = $${params.length}`);
  }
  if (filters.kind) {
    params.push(filters.kind);
    clauses.push(`rf.kind = $${params.length}`);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const res = await client.query(
    `SELECT rf.*,
            c.first_name, c.last_name, c.company_name, c.phone_e164, c.email,
            v.year, v.make, v.model, v.vin, v.license_plate,
            ro.ro_number AS source_ro_number,
            appt.scheduled_start AS booked_scheduled_start,
            appt.bay_label AS booked_bay_label
     FROM retention_followups rf
     JOIN customers c ON c.id = rf.customer_id
     JOIN vehicles v ON v.id = rf.vehicle_id
     LEFT JOIN repair_orders ro ON ro.id = rf.source_ro_id
     LEFT JOIN appointments appt ON appt.id = rf.booked_appointment_id
     ${whereSql}
     ORDER BY
       CASE rf.status
         WHEN 'OPEN' THEN 0
         WHEN 'SENT' THEN 1
         WHEN 'SNOOZED' THEN 2
         WHEN 'BOOKED' THEN 3
         ELSE 4
       END ASC,
       rf.due_date ASC,
       rf.estimated_cents DESC`,
    params,
  );

  const aggRes = await client.query<{
    status: string;
    kind: string;
    estimated_cents: string;
  }>('SELECT status, kind, estimated_cents FROM retention_followups');

  let openPipelineCents = 0n;
  let totalPipelineCents = 0n;
  let bookedRevenueCents = 0n;
  let openCount = 0;
  let sentCount = 0;
  let bookedCount = 0;
  const byKindMap: Record<string, { count: number; estimatedCents: bigint }> = {
    DECLINED_JOB: { count: 0, estimatedCents: 0n },
    OIL_SERVICE_DUE: { count: 0, estimatedCents: 0n },
    ANNUAL_INSPECTION: { count: 0, estimatedCents: 0n },
    POST_VISIT_CHECKIN: { count: 0, estimatedCents: 0n },
  };

  for (const row of aggRes.rows) {
    const est = toBigInt(row.estimated_cents);
    const kindEntry = byKindMap[row.kind] ?? { count: 0, estimatedCents: 0n };
    kindEntry.count += 1;
    kindEntry.estimatedCents += est;
    byKindMap[row.kind] = kindEntry;

    if (row.status === 'OPEN' || row.status === 'SENT' || row.status === 'SNOOZED') {
      openPipelineCents += est;
      totalPipelineCents += est;
    }
    if (row.status === 'OPEN') openCount += 1;
    if (row.status === 'SENT') sentCount += 1;
    if (row.status === 'BOOKED') {
      bookedCount += 1;
      bookedRevenueCents += est;
      totalPipelineCents += est;
    }
  }

  const byKind: Record<string, { count: number; estimated_cents: number }> = {};
  const countsByKind: Record<string, number> = {};
  for (const [k, v] of Object.entries(byKindMap)) {
    byKind[k] = { count: v.count, estimated_cents: Number(v.estimatedCents) };
    countsByKind[k] = v.count;
  }

  const bookingSlug = shop?.public_slug?.trim() || '';
  const bookingUrl = bookingSlug
    ? `${appOrigin}/book/${encodeURIComponent(bookingSlug)}`
    : `${appOrigin}/book`;

  return {
    booking_url: bookingUrl,
    summary: {
      total_open_cents: Number(openPipelineCents),
      open_pipeline_cents: Number(openPipelineCents),
      booked_revenue_cents: Number(bookedRevenueCents),
      pipeline_total_cents: Number(totalPipelineCents),
      open_count: openCount,
      sent_count: sentCount,
      booked_count: bookedCount,
      by_kind: byKind,
      counts_by_kind: countsByKind,
    },
    followups: res.rows.map((r) => {
      const customerName =
        (r.company_name as string | null) ||
        `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim();
      const vehicleLabel =
        [r.year, r.make, r.model].filter(Boolean).join(' ') || 'Vehicle';
      const smsShareUri = buildFollowupSmsUri({
        phoneE164: (r.phone_e164 as string | null) ?? null,
        shopName: shop?.name ?? 'OpenMechanic Shop',
        shopPhone: shop?.phone ?? null,
        bookingUrl,
        roNumber: (r.source_ro_number as number | null) ?? null,
        vehicleLabel,
        title: String(r.title),
      });
      return {
        ...r,
        estimated_cents: toSafeNumber(r.estimated_cents),
        vin: (r.vin as string | null) ?? null,
        customer_name: customerName,
        customer_phone: (r.phone_e164 as string | null) ?? null,
        vehicle_label: vehicleLabel,
        sms_share_uri: smsShareUri,
      };
    }),
  };
}

export function registerRetentionRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/retention/followups', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { status?: string; kind?: string };

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      return loadFollowupsPayload(client, session.shopId, ctx.config.appOrigin, query);
    });

    return reply.send(out);
  });

  app.post('/v1/retention/scan', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const scan = await runRetentionScanInTx(client, session.shopId);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'retention_scan',
        entityId: session.shopId,
        action: 'SCAN_RETENTION_FOLLOWUPS',
        after: scan,
        ipAddress: request.ip,
      });
      const list = await loadFollowupsPayload(client, session.shopId, ctx.config.appOrigin);
      return {
        ...scan,
        total_open_count: list.summary.open_count,
        followups: list.followups,
        summary: list.summary,
      };
    });

    return reply.send(out);
  });

  app.post('/v1/retention/followups/:id/send', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = SendFollowupBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const rfRes = await client.query(
        `SELECT rf.*, c.first_name, c.last_name, c.company_name, c.phone_e164,
                v.year, v.make, v.model, v.vin, ro.ro_number AS source_ro_number
         FROM retention_followups rf
         JOIN customers c ON c.id = rf.customer_id
         JOIN vehicles v ON v.id = rf.vehicle_id
         LEFT JOIN repair_orders ro ON ro.id = rf.source_ro_id
         WHERE rf.id = $1
         FOR UPDATE OF rf`,
        [id],
      );
      const rf = rfRes.rows[0];
      if (!rf) {
        throw new ApiError(404, 'FOLLOWUP_NOT_FOUND', 'Retention follow-up not found');
      }

      const shopRes = await client.query<{
        name: string;
        phone: string | null;
        public_slug: string | null;
      }>('SELECT name, phone, public_slug FROM shops WHERE id = $1', [session.shopId]);
      const shop = shopRes.rows[0]!;
      const slug = shop.public_slug?.trim() || '';
      const bookingUrl = slug
        ? `${ctx.config.appOrigin}/book/${encodeURIComponent(slug)}`
        : `${ctx.config.appOrigin}/book`;
      const vehicleLabel = [rf.year, rf.make, rf.model].filter(Boolean).join(' ') || 'Vehicle';
      const customerName =
        (rf.company_name as string | null) ||
        `${rf.first_name ?? ''} ${rf.last_name ?? ''}`.trim();

      const customText = body.message_body ?? body.message;
      const messageBody =
        customText?.trim() ||
        `Hi from ${shop.name}: reminder for your ${vehicleLabel} — ${rf.title}. Reply to schedule or book online: ${bookingUrl}`;

      const msgRes = await client.query(
        `INSERT INTO customer_messages (
           shop_id, ro_id, customer_id, advisor_user_id, direction, channel,
           body, from_contact, to_contact, read_at
         ) VALUES ($1, $2, $3, $4, 'OUTBOUND', $5, $6, $7, $8, now())
         RETURNING *`,
        [
          session.shopId,
          rf.source_ro_id ?? null,
          rf.customer_id,
          session.userId,
          body.channel,
          messageBody,
          shop.phone ?? null,
          rf.phone_e164 ?? null,
        ],
      );

      const updatedRfRes = await client.query(
        `UPDATE retention_followups
         SET status = 'SENT', sent_at = now(), sent_channel = $1, updated_at = now()
         WHERE id = $2
         RETURNING *`,
        [body.channel, id],
      );

      const smsShareUri = buildFollowupSmsUri({
        phoneE164: (rf.phone_e164 as string | null) ?? null,
        shopName: shop.name,
        shopPhone: shop.phone ?? null,
        bookingUrl,
        roNumber: (rf.source_ro_number as number | null) ?? null,
        vehicleLabel,
        customBody: messageBody,
        title: String(rf.title),
      });

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'retention_followup',
        entityId: id,
        action: 'SEND_RETENTION_FOLLOWUP',
        after: { channel: body.channel, message_id: msgRes.rows[0]!.id },
        ipAddress: request.ip,
      });

      return {
        followup: {
          ...updatedRfRes.rows[0]!,
          estimated_cents: toSafeNumber(updatedRfRes.rows[0]!.estimated_cents),
          customer_name: customerName,
          customer_phone: (rf.phone_e164 as string | null) ?? null,
          vehicle_label: vehicleLabel,
          vin: (rf.vin as string | null) ?? null,
          source_ro_number: (rf.source_ro_number as number | null) ?? null,
          sms_share_uri: smsShareUri,
        },
        message: {
          ...msgRes.rows[0]!,
          customer_name: customerName,
          customer_phone: (rf.phone_e164 as string | null) ?? null,
        },
        sms_share_uri: smsShareUri,
      };
    });

    ctx.events.publish(session.shopId, 'comms.message_created', {
      messageId: out.message.id,
      customerId: out.message.customer_id,
      roId: out.message.ro_id ?? null,
    });

    return reply.send(out);
  });

  app.patch('/v1/retention/followups/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = PatchFollowupBodySchema.parse(request.body ?? {});

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const prevRes = await client.query('SELECT * FROM retention_followups WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      if (!prevRes.rows[0]) {
        throw new ApiError(404, 'FOLLOWUP_NOT_FOUND', 'Retention follow-up not found');
      }

      const nextSnoozed =
        body.status === 'SNOOZED'
          ? (body.snoozed_until ?? addDaysIsoDate(new Date(), 14))
          : null;

      const updRes = await client.query(
        `UPDATE retention_followups
         SET status = $1, snoozed_until = $2::date, updated_at = now()
         WHERE id = $3
         RETURNING *`,
        [body.status, nextSnoozed, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'retention_followup',
        entityId: id,
        action: 'UPDATE_RETENTION_FOLLOWUP',
        before: { status: prevRes.rows[0].status },
        after: { status: body.status, snoozed_until: nextSnoozed },
        ipAddress: request.ip,
      });

      return {
        ...updRes.rows[0]!,
        estimated_cents: toSafeNumber(updRes.rows[0]!.estimated_cents),
      };
    });

    return reply.send({ followup: updated });
  });

  app.post('/v1/retention/followups/:id/book', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };
    const body = BookFollowupBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const rfRes = await client.query('SELECT * FROM retention_followups WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const rf = rfRes.rows[0];
      if (!rf) {
        throw new ApiError(404, 'FOLLOWUP_NOT_FOUND', 'Retention follow-up not found');
      }

      const start = body.scheduled_start
        ? new Date(body.scheduled_start)
        : new Date(Date.now() + 2 * 86400_000);
      if (!body.scheduled_start) {
        start.setUTCHours(17, 0, 0, 0);
      }
      const end = body.scheduled_end
        ? new Date(body.scheduled_end)
        : new Date(start.getTime() + Math.round(body.estimated_hours * 3600_000));

      const apptRes = await client.query(
        `INSERT INTO appointments (
           shop_id, customer_id, vehicle_id, advisor_user_id, tech_user_id,
           bay_label, scheduled_start, scheduled_end, estimated_hours,
           is_waiter, status, source, concern_summary, notes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9, $10, 'BOOKED', 'FOLLOWUP', $11, $12)
         RETURNING *`,
        [
          session.shopId,
          rf.customer_id,
          rf.vehicle_id,
          body.advisor_user_id ?? session.userId,
          body.tech_user_id ?? null,
          body.bay_label ?? 'Bay 1',
          start.toISOString(),
          end.toISOString(),
          body.estimated_hours.toFixed(2),
          body.is_waiter,
          String(rf.title),
          body.notes ?? rf.reason_summary ?? null,
        ],
      );
      const appt = apptRes.rows[0]!;

      const updRfRes = await client.query(
        `UPDATE retention_followups
         SET status = 'BOOKED', booked_appointment_id = $1, updated_at = now()
         WHERE id = $2
         RETURNING *`,
        [appt.id, id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'retention_followup',
        entityId: id,
        action: 'BOOK_RETENTION_FOLLOWUP',
        after: { booked_appointment_id: appt.id },
        ipAddress: request.ip,
      });

      return {
        followup: {
          ...updRfRes.rows[0]!,
          estimated_cents: toSafeNumber(updRfRes.rows[0]!.estimated_cents),
        },
        appointment: {
          ...appt,
          estimated_hours: Number(appt.estimated_hours),
        },
      };
    });

    ctx.events.publish(session.shopId, 'appointment.updated', {
      appointmentId: out.appointment.id,
    });

    return reply.code(201).send(out);
  });
}
