import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendAuditLog, ApiError } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { resolveShopLogoViaRpc } from './settings.js';

const PublicBookingRequestBodySchema = z
  .object({
    first_name: z.string().trim().min(1),
    last_name: z.string().trim().min(1),
    phone_e164: z.string().trim().min(7).optional(),
    phone: z.string().trim().min(7).optional(),
    email: z.string().trim().email().nullable().optional(),
    year: z.number().int().min(1950).max(2100).nullable().optional(),
    vehicle_year: z.number().int().min(1950).max(2100).nullable().optional(),
    make: z.string().trim().min(1).optional(),
    vehicle_make: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1).optional(),
    vehicle_model: z.string().trim().min(1).optional(),
    vin: z.string().trim().max(17).nullable().optional(),
    license_plate: z.string().trim().max(16).nullable().optional(),
    concern_summary: z.string().trim().min(2),
    scheduled_start: z.string().datetime({ offset: true }).optional(),
    preferred_start: z.string().datetime({ offset: true }).optional(),
    scheduled_end: z.string().datetime({ offset: true }).optional(),
    preferred_end: z.string().datetime({ offset: true }).optional(),
    is_waiter: z.boolean().optional().default(false),
    notes: z.string().trim().nullable().optional(),
  })
  .refine((v) => Boolean(v.phone_e164 || v.phone), { message: 'Phone number is required' })
  .refine((v) => Boolean(v.make || v.vehicle_make), { message: 'Vehicle make is required' })
  .refine((v) => Boolean(v.model || v.vehicle_model), { message: 'Vehicle model is required' })
  .refine((v) => Boolean(v.scheduled_start || v.preferred_start), {
    message: 'Preferred appointment time is required',
  });

interface ResolvedBookingShop {
  shop_id: string;
  name: string;
  phone: string | null;
  address: string | null;
  timezone: string;
  state_code: string;
  warranty_terms_text: string | null;
}

async function resolvePublicShop(ctx: AppContext, slug: string): Promise<ResolvedBookingShop> {
  const res = await ctx.portalPool.query<ResolvedBookingShop>(
    `SELECT shop_id, name, phone, address, timezone, state_code, warranty_terms_text
     FROM public.resolve_public_booking_shop($1)`,
    [slug],
  );
  const shop = res.rows[0];
  if (!shop) {
    throw new ApiError(
      404,
      'SHOP_BOOKING_NOT_FOUND',
      'Online booking page not found or disabled for this shop',
    );
  }
  return shop;
}

function normalizeUsPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return raw.trim();
}

function buildUpcomingSlotWindows(
  existingAppointments: Array<{ scheduled_start: string; scheduled_end: string; status: string }>,
) {
  const slots: Array<{
    start_iso: string;
    end_iso: string;
    start: string;
    end: string;
    label: string;
    day_label: string;
    available_bays: number;
    available: boolean;
  }> = [];

  const activeBookings = existingAppointments.filter(
    (a) => a.status !== 'CANCELLED' && a.status !== 'NO_SHOW',
  );

  const slotHoursUtc = [
    { hour: 15, minute: 30, label: '8:30 AM' },
    { hour: 17, minute: 30, label: '10:30 AM' },
    { hour: 20, minute: 0, label: '1:00 PM' },
    { hour: 22, minute: 0, label: '3:00 PM' },
  ];

  const today = new Date();
  let addedDays = 0;
  let offset = 1;

  while (addedDays < 7 && offset < 20) {
    const dayDate = new Date(today.getTime() + offset * 86400_000);
    offset += 1;
    const dow = dayDate.getUTCDay();
    if (dow === 0) continue;

    addedDays += 1;
    const dayLabel = dayDate.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });

    for (const windowDef of slotHoursUtc) {
      const startDate = new Date(
        Date.UTC(
          dayDate.getUTCFullYear(),
          dayDate.getUTCMonth(),
          dayDate.getUTCDate(),
          windowDef.hour,
          windowDef.minute,
          0,
          0,
        ),
      );
      const endDate = new Date(startDate.getTime() + 90 * 60_000);
      const startMs = startDate.getTime();
      const endMs = endDate.getTime();

      const overlappingCount = activeBookings.filter((b) => {
        const bStart = Date.parse(b.scheduled_start);
        const bEnd = Date.parse(b.scheduled_end);
        return bStart < endMs && bEnd > startMs;
      }).length;

      const availableBays = Math.max(0, 4 - overlappingCount);
      const isoStart = startDate.toISOString();
      const isoEnd = endDate.toISOString();

      slots.push({
        start_iso: isoStart,
        end_iso: isoEnd,
        start: isoStart,
        end: isoEnd,
        label: windowDef.label,
        day_label: dayLabel,
        available_bays: availableBays,
        available: availableBays > 0,
      });
    }
  }

  return slots;
}

export function registerPublicBookingRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/public/book/:slug', async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const shop = await resolvePublicShop(ctx, slug);

    const slots = await runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => {
      // Strictly select non-PII slot timestamps & statuses only
      const res = await client.query<{
        scheduled_start: string;
        scheduled_end: string;
        status: string;
      }>(
        `SELECT scheduled_start, scheduled_end, status
         FROM appointments
         WHERE scheduled_end >= now()
           AND scheduled_start <= now() + interval '21 days'`,
      );
      return buildUpcomingSlotWindows(res.rows);
    });

    const logoUrl = await resolveShopLogoViaRpc(ctx.portalPool, shop.shop_id);

    return reply.send({
      shop: {
        shop_id: shop.shop_id,
        public_slug: slug,
        name: shop.name,
        phone: shop.phone ?? '',
        address: shop.address ?? '',
        timezone: shop.timezone,
        state_code: shop.state_code,
        warranty_terms_text: shop.warranty_terms_text,
        logo_url: logoUrl,
      },
      slots,
    });
  });

  app.post('/v1/public/book/:slug/requests', async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const body = PublicBookingRequestBodySchema.parse(request.body ?? {});
    const shop = await resolvePublicShop(ctx, slug);

    const phoneRaw = (body.phone_e164 ?? body.phone)!;
    const make = (body.make ?? body.vehicle_make)!;
    const model = (body.model ?? body.vehicle_model)!;
    const year = body.year ?? body.vehicle_year ?? null;
    const startRaw = (body.scheduled_start ?? body.preferred_start)!;
    const endRaw = body.scheduled_end ?? body.preferred_end;

    const normalizedPhone = normalizeUsPhone(phoneRaw);
    const digits = normalizedPhone.replace(/\D/g, '').slice(-10);
    const preferredStart = new Date(startRaw);
    const preferredEnd = endRaw
      ? new Date(endRaw)
      : new Date(preferredStart.getTime() + 90 * 60_000);
    const requestRef = `WEB-${randomBytes(3).toString('hex').toUpperCase()}`;

    const out = await runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => {
      let customerId: string | null = null;
      if (digits.length >= 7) {
        const custRes = await client.query<{ id: string }>(
          `SELECT id FROM customers
           WHERE regexp_replace(COALESCE(phone_e164, ''), '\\D', '', 'g') LIKE '%' || $1
           LIMIT 1`,
          [digits],
        );
        customerId = custRes.rows[0]?.id ?? null;
      }
      if (!customerId && body.email) {
        const custRes = await client.query<{ id: string }>(
          `SELECT id FROM customers WHERE lower(email) = lower($1) LIMIT 1`,
          [body.email],
        );
        customerId = custRes.rows[0]?.id ?? null;
      }
      if (!customerId) {
        const insCust = await client.query<{ id: string }>(
          `INSERT INTO customers (
             shop_id, customer_type, first_name, last_name, phone_e164, email, sms_opt_in
           ) VALUES ($1, 'RETAIL', $2, $3, $4, $5, true)
           RETURNING id`,
          [shop.shop_id, body.first_name, body.last_name, normalizedPhone, body.email ?? null],
        );
        customerId = insCust.rows[0]!.id;
      }

      const cleanVin = body.vin?.trim().toUpperCase() || null;
      let vehicleId: string | null = null;
      if (cleanVin) {
        const vRes = await client.query<{ id: string }>(
          `SELECT id FROM vehicles WHERE customer_id = $1 AND upper(vin) = $2 LIMIT 1`,
          [customerId, cleanVin],
        );
        vehicleId = vRes.rows[0]?.id ?? null;
      }
      if (!vehicleId) {
        const vRes = await client.query<{ id: string }>(
          `SELECT id FROM vehicles
           WHERE customer_id = $1
             AND lower(COALESCE(make, '')) = lower($2)
             AND lower(COALESCE(model, '')) = lower($3)
           LIMIT 1`,
          [customerId, make, model],
        );
        vehicleId = vRes.rows[0]?.id ?? null;
      }
      if (!vehicleId) {
        const insVeh = await client.query<{ id: string }>(
          `INSERT INTO vehicles (
             shop_id, customer_id, vin, year, make, model, license_plate
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            shop.shop_id,
            customerId,
            cleanVin,
            year,
            make,
            model,
            body.license_plate ?? null,
          ],
        );
        vehicleId = insVeh.rows[0]!.id;
      }

      const apptRes = await client.query(
        `INSERT INTO appointments (
           shop_id, customer_id, vehicle_id, scheduled_start, scheduled_end,
           estimated_hours, is_waiter, status, source, request_ref, concern_summary, notes
         ) VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, '1.50', $6, 'REQUESTED', 'ONLINE_BOOKING', $7, $8, $9)
         RETURNING id, shop_id, customer_id, vehicle_id, ro_id, advisor_user_id, tech_user_id,
                   bay_label, scheduled_start, scheduled_end, estimated_hours, is_waiter,
                   status, source, request_ref, concern_summary, notes, version, created_at`,
        [
          shop.shop_id,
          customerId,
          vehicleId,
          preferredStart.toISOString(),
          preferredEnd.toISOString(),
          body.is_waiter,
          requestRef,
          body.concern_summary,
          body.notes ?? null,
        ],
      );
      const appt = apptRes.rows[0]!;

      await appendAuditLog(client, {
        shopId: shop.shop_id,
        actorUserId: null,
        actorRole: 'PUBLIC_BOOKING',
        entityType: 'appointment',
        entityId: appt.id as string,
        action: 'PUBLIC_BOOKING_REQUESTED',
        after: {
          request_ref: requestRef,
          scheduled_start: preferredStart.toISOString(),
          source: 'ONLINE_BOOKING',
        },
        ipAddress: request.ip,
      });

      return {
        ...appt,
        estimated_hours: Number(appt.estimated_hours),
        customer_name: `${body.first_name} ${body.last_name}`.trim(),
        customer_phone: normalizedPhone,
        vehicle_label: [year, make, model].filter(Boolean).join(' '),
      };
    });

    ctx.events.publish(shop.shop_id, 'schedule.request_created', {
      appointmentId: out.id,
      requestRef,
      concernSummary: body.concern_summary,
    });

    return reply.code(201).send({
      appointment: out,
      request_ref: requestRef,
      status: 'REQUESTED' as const,
      shop_name: shop.name,
      shop_phone: shop.phone ?? '',
    });
  });
}
