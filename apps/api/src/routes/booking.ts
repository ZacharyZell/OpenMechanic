import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  PublicVirtualDiagnosisDTOSchema,
  toPublicVirtualDiagnosisDTO,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { buildDriverSlotsForShop, sanitizeBusinessHours } from './drivers.js';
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
    preferred_tech_user_id: z.string().uuid().nullable().optional(),
    virtual_diagnosis_jsonb: PublicVirtualDiagnosisDTOSchema.nullable().optional(),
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
  bay_labels_jsonb: unknown;
  business_hours_jsonb: unknown;
}

async function resolvePublicShop(ctx: AppContext, slug: string): Promise<ResolvedBookingShop> {
  const res = await ctx.portalPool.query<ResolvedBookingShop>(
    `SELECT shop_id, name, phone, address, timezone, state_code, warranty_terms_text,
            bay_labels_jsonb, business_hours_jsonb
     FROM public.resolve_public_driver_shop($1)`,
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

export function registerPublicBookingRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/public/book/:slug', async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const shop = await resolvePublicShop(ctx, slug);
    const bayCount =
      Array.isArray(shop.bay_labels_jsonb) && shop.bay_labels_jsonb.length > 0
        ? shop.bay_labels_jsonb.length
        : 4;
    const businessHours = sanitizeBusinessHours(shop.business_hours_jsonb);

    const slots = await runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => {
      // Strictly select non-PII slot timestamps & statuses only
      const res = await client.query<{
        scheduled_start: string;
        scheduled_end: string;
        status: string;
        tech_user_id: string | null;
        preferred_tech_user_id: string | null;
      }>(
        `SELECT scheduled_start, scheduled_end, status, tech_user_id, preferred_tech_user_id
         FROM appointments
         WHERE scheduled_end >= now()
           AND scheduled_start <= now() + interval '21 days'`,
      );
      const mechRes = await client.query<{ user_id: string }>(
        `SELECT mp.user_id
         FROM mechanic_profiles mp
         JOIN users u ON u.id = mp.user_id
         WHERE mp.is_public = true AND mp.accepting_requests = true AND u.is_active = true`,
      );
      return buildDriverSlotsForShop({
        timezone: shop.timezone,
        bayCount,
        businessHours,
        existingAppointments: res.rows,
        acceptingTechIds: mechRes.rows.map((m) => m.user_id),
      });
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

    const validatedDiagnosis = body.virtual_diagnosis_jsonb
      ? toPublicVirtualDiagnosisDTO(body.virtual_diagnosis_jsonb as unknown as Record<string, unknown>)
      : null;
    const safetyTriageLevel = validatedDiagnosis?.safety_level ?? null;
    const effectiveIsWaiter = safetyTriageLevel === 'DO_NOT_DRIVE' ? false : body.is_waiter;
    const bayCount =
      Array.isArray(shop.bay_labels_jsonb) && shop.bay_labels_jsonb.length > 0
        ? shop.bay_labels_jsonb.length
        : 4;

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
      await client.query(
        `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext($1 || ':' || $2))`,
        [shop.shop_id, preferredStart.toISOString()],
      );

      const overlapRes = await client.query<{
        id: string;
        tech_user_id: string | null;
        preferred_tech_user_id: string | null;
      }>(
        `SELECT id, tech_user_id, preferred_tech_user_id
         FROM appointments
         WHERE status NOT IN ('CANCELLED', 'NO_SHOW')
           AND scheduled_start < $2::timestamptz
           AND scheduled_end > $1::timestamptz`,
        [preferredStart.toISOString(), preferredEnd.toISOString()],
      );
      if (overlapRes.rows.length >= bayCount) {
        throw new ApiError(409, 'SLOT_UNAVAILABLE', 'Selected appointment slot is full');
      }

      if (body.preferred_tech_user_id) {
        const techCheck = await client.query<{ user_id: string }>(
          `SELECT mp.user_id
           FROM mechanic_profiles mp
           JOIN users u ON u.id = mp.user_id
           WHERE mp.user_id = $1
             AND mp.is_public = true
             AND mp.accepting_requests = true
             AND u.is_active = true
           LIMIT 1`,
          [body.preferred_tech_user_id],
        );
        if (!techCheck.rows[0]) {
          throw new ApiError(
            422,
            'INVALID_PREFERRED_TECH',
            'Requested technician profile is not available for booking requests',
          );
        }
        const techBusy = overlapRes.rows.some(
          (a) =>
            a.tech_user_id === body.preferred_tech_user_id ||
            a.preferred_tech_user_id === body.preferred_tech_user_id,
        );
        if (techBusy) {
          throw new ApiError(
            409,
            'TECH_SLOT_UNAVAILABLE',
            'Requested mechanic is already booked for that slot',
          );
        }
      }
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
           shop_id, customer_id, vehicle_id, tech_user_id, preferred_tech_user_id,
           scheduled_start, scheduled_end, estimated_hours, is_waiter, status, source,
           request_ref, concern_summary, notes, virtual_diagnosis_jsonb, safety_triage_level
         ) VALUES (
           $1, $2, $3, $4, $4,
           $5::timestamptz, $6::timestamptz, '1.50', $7, 'REQUESTED', 'ONLINE_BOOKING',
           $8, $9, $10, $11::jsonb, $12
         )
         RETURNING id, shop_id, ro_id, advisor_user_id, tech_user_id, preferred_tech_user_id,
                   bay_label, scheduled_start, scheduled_end, estimated_hours, is_waiter,
                   status, source, request_ref, concern_summary, notes,
                   virtual_diagnosis_jsonb, safety_triage_level, version, created_at`,
        [
          shop.shop_id,
          customerId,
          vehicleId,
          body.preferred_tech_user_id ?? null,
          preferredStart.toISOString(),
          preferredEnd.toISOString(),
          effectiveIsWaiter,
          requestRef,
          body.concern_summary,
          body.notes ?? null,
          validatedDiagnosis ? JSON.stringify(validatedDiagnosis) : null,
          safetyTriageLevel,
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
          preferred_tech_user_id: body.preferred_tech_user_id ?? null,
          safety_triage_level: safetyTriageLevel,
          source: 'ONLINE_BOOKING',
        },
        ipAddress: request.ip,
      });

      return {
        ...appt,
        estimated_hours: Number(appt.estimated_hours),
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
