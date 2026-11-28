import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AseCertificationCodeSchema,
  ComplianceProfileSchema,
  NhtsaVehicleProvider,
  PublicCustomerReviewDTOSchema,
  PublicDriverSlotSchema,
  PublicShopDetailDTOSchema,
  PublicShopDirectoryItemDTOSchema,
  PublicUpcomingClosureSchema,
  PublicVinDecodeResponseDTOSchema,
  ShopAmenitySchema,
  StateRegLabelSchema,
  buildVirtualDiagnosisDisclaimer,
  evaluateVirtualSymptomTriage,
  findDriverSymptomRule,
  formatPromoBadge,
  isTechScheduledForWindow,
  normalizeVin,
  parseTimeToMinutes,
  toPublicVirtualDiagnosisDTO,
  validateVinCheckDigit,
  type AseCertificationCode,
  type ComplianceProfile,
  type PromoAppliesToScope,
  type PromoDiscountType,
  type PublicCustomerReviewDTO,
  type PublicDriverSlot,
  type PublicMechanicProfileDTO,
  type PublicShopDirectoryItemDTO,
  type PublicShopSpecialDTO,
  type ShopAmenity,
  type StateRegLabel,
} from '@openmechanic/contracts';
import {
  calculateVirtualRepairEstimateRange,
  type TaxProfileSpec,
} from '@openmechanic/finance';
import { ApiError } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadShopPricingContext, toSafeNumber } from '../financial-service.js';
import {
  loadSchedulerContextForShop,
  type LoadedApprovedTimeOff,
  type LoadedEmployeeWeeklyShift,
  type LoadedSchedulerException,
} from './scheduler.js';
import { buildShopLogoUrl } from './settings.js';

const DEFAULT_BUSINESS_HOURS: Record<string, string | null> = {
  mon: '08:00-17:00',
  tue: '08:00-17:00',
  wed: '08:00-17:00',
  thu: '08:00-17:00',
  fri: '08:00-17:00',
  sat: '08:30-14:00',
  sun: null,
};

const BASELINE_PUBLIC_TAX_PROFILE: TaxProfileSpec = {
  partsTaxable: true,
  repairLaborTaxable: false,
  diagLaborTaxable: false,
  subletTaxable: false,
  shopSupplyTaxable: false,
  hazmatTaxable: false,
  coreTaxable: false,
  refundTaxOnCoreReturn: true,
  taxCalculationMode: 'BUCKET_HALF_UP',
  combinedRatePpm: 85_000n,
};

export const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

const DiagnoseBodySchema = z.object({
  shop_slug: z.string().trim().max(120).nullable().optional(),
  symptom_id: z.string().trim().min(1).max(80),
  followup_answers: z.record(z.string(), z.boolean()).optional().default({}),
  dtc_code: z.string().trim().max(16).nullable().optional(),
  vin: z.string().trim().max(32).nullable().optional(),
  year: z.number().int().min(1950).max(2100).nullable().optional(),
  make: z.string().trim().max(80).nullable().optional(),
  model: z.string().trim().max(100).nullable().optional(),
  trim: z.string().trim().max(100).nullable().optional(),
  engine: z.string().trim().max(120).nullable().optional(),
});

const DecodeVinBodySchema = z.object({
  vin: z.string().trim().min(1).max(32),
});

function sanitizeAmenities(raw: unknown): ShopAmenity[] {
  if (!Array.isArray(raw)) return [];
  const out: ShopAmenity[] = [];
  for (const item of raw) {
    const parsed = ShopAmenitySchema.safeParse(item);
    if (parsed.success && !out.includes(parsed.data)) {
      out.push(parsed.data);
    }
  }
  return out;
}

export function sanitizeBusinessHours(raw: unknown): Record<string, string | null> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_BUSINESS_HOURS };
  }
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string | null> = {};
  for (const key of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    const val = obj[key];
    if (val === null) out[key] = null;
    else if (typeof val === 'string' && val.trim()) out[key] = val.trim();
    else out[key] = DEFAULT_BUSINESS_HOURS[key] ?? null;
  }
  return out;
}

function sanitizeAseCerts(raw: unknown): AseCertificationCode[] {
  if (!Array.isArray(raw)) return [];
  const out: AseCertificationCode[] = [];
  for (const item of raw) {
    const parsed = AseCertificationCodeSchema.safeParse(item);
    if (parsed.success && !out.includes(parsed.data)) {
      out.push(parsed.data);
    }
  }
  return out;
}

function sanitizeComplianceProfile(raw: unknown): ComplianceProfile {
  const parsed = ComplianceProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'STANDARD';
}

function sanitizeStateRegLabel(raw: unknown): StateRegLabel | null {
  const parsed = StateRegLabelSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function getLocalDateParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dow: number;
} {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(date);
  } catch {
    tz = 'America/Los_Angeles';
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const wd = (map.get('weekday') ?? 'Mon').slice(0, 3).toLowerCase();
  const dowIdx = WEEKDAY_KEYS.indexOf(wd as (typeof WEEKDAY_KEYS)[number]);
  return {
    year: Number(map.get('year') ?? date.getUTCFullYear()),
    month: Number(map.get('month') ?? date.getUTCMonth() + 1),
    day: Number(map.get('day') ?? date.getUTCDate()),
    hour: Number(map.get('hour') ?? '0') % 24,
    minute: Number(map.get('minute') ?? '0'),
    dow: dowIdx >= 0 ? dowIdx : 1,
  };
}

function localWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 2; i += 1) {
    const p = getLocalDateParts(new Date(guess), timeZone);
    const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const diff = desiredAsUtc - localAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

export function parseHoursWindow(windowStr: string): { openMin: number; closeMin: number } | null {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(windowStr.trim());
  if (!m) return null;
  const openMin = Number(m[1]) * 60 + Number(m[2]);
  const closeMin = Number(m[3]) * 60 + Number(m[4]);
  if (closeMin <= openMin + 90) return null;
  return { openMin, closeMin };
}

export function buildDriverSlotsForShop(input: {
  timezone: string;
  bayCount: number;
  businessHours: Record<string, string | null>;
  existingAppointments: Array<{
    scheduled_start: string;
    scheduled_end: string;
    status: string;
    tech_user_id?: string | null;
    preferred_tech_user_id?: string | null;
  }>;
  acceptingTechIds: string[];
  scheduleExceptionsByDate?: Map<string, LoadedSchedulerException>;
  shiftsByUser?: Map<string, Map<number, LoadedEmployeeWeeklyShift>>;
  approvedTimeOffByUser?: Map<string, LoadedApprovedTimeOff[]>;
  now?: Date;
}): PublicDriverSlot[] {
  const now = input.now ?? new Date();
  const tz = (() => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: input.timezone }).format(now);
      return input.timezone;
    } catch {
      return 'America/Los_Angeles';
    }
  })();

  const bayCap = Math.max(1, input.bayCount);
  const minStartMs = now.getTime() + 90 * 60_000;
  const activeBookings = input.existingAppointments.filter(
    (a) => a.status !== 'CANCELLED' && a.status !== 'NO_SHOW',
  );

  const slots: PublicDriverSlot[] = [];
  const todayLocal = getLocalDateParts(now, tz);
  let addedDays = 0;

  for (let offset = 0; offset < 18 && addedDays < 7; offset += 1) {
    const noonGuess = new Date(
      Date.UTC(todayLocal.year, todayLocal.month - 1, todayLocal.day + offset, 12, 0, 0, 0),
    );
    const dayParts = getLocalDateParts(noonGuess, tz);
    const dateKey = `${dayParts.year}-${String(dayParts.month).padStart(2, '0')}-${String(dayParts.day).padStart(2, '0')}`;
    const exc = input.scheduleExceptionsByDate?.get(dateKey);
    if (exc?.exception_type === 'CLOSED') continue;

    let parsedWindow: { openMin: number; closeMin: number } | null = null;
    if (exc?.exception_type === 'MODIFIED_HOURS' && exc.open_time && exc.close_time) {
      const openMin = parseTimeToMinutes(exc.open_time);
      const closeMin = parseTimeToMinutes(exc.close_time);
      if (closeMin <= openMin + 90) continue;
      parsedWindow = { openMin, closeMin };
    } else {
      const dayKey = WEEKDAY_KEYS[dayParts.dow] ?? 'mon';
      const rawHours = input.businessHours[dayKey];
      if (!rawHours) continue;
      parsedWindow = parseHoursWindow(rawHours) ?? { openMin: 8 * 60, closeMin: 17 * 60 };
    }

    const daySlots: PublicDriverSlot[] = [];

    for (
      let startMin = parsedWindow.openMin + 30;
      startMin + 90 <= parsedWindow.closeMin && daySlots.length < 4;
      startMin += 120
    ) {
      const hour = Math.floor(startMin / 60);
      const minute = startMin % 60;
      const startDate = localWallClockToUtc(
        dayParts.year,
        dayParts.month,
        dayParts.day,
        hour,
        minute,
        tz,
      );
      const startMs = startDate.getTime();
      if (startMs < minStartMs) continue;

      const endDate = new Date(startMs + 90 * 60_000);
      const endMs = endDate.getTime();

      const overlapping = activeBookings.filter((b) => {
        const bStart = Date.parse(b.scheduled_start);
        const bEnd = Date.parse(b.scheduled_end);
        return bStart < endMs && bEnd > startMs;
      });

      const availableBays = Math.max(0, bayCap - overlapping.length);
      const busyTechIds = new Set<string>();
      for (const appt of overlapping) {
        if (appt.tech_user_id) busyTechIds.add(appt.tech_user_id);
        if (appt.preferred_tech_user_id) busyTechIds.add(appt.preferred_tech_user_id);
      }

      const availableTechIds =
        availableBays > 0
          ? input.acceptingTechIds.filter((id) => {
              if (busyTechIds.has(id)) return false;
              const userShifts = input.shiftsByUser?.get(id);
              const userTimeOff = input.approvedTimeOffByUser?.get(id) ?? [];
              const onPto = userTimeOff.some(
                (pto) => dateKey >= pto.start_date && dateKey <= pto.end_date,
              );
              const hasExplicitSchedule = Boolean(userShifts && userShifts.size > 0);
              const daySchedule = userShifts?.get(dayParts.dow) ?? null;
              return isTechScheduledForWindow({
                hasExplicitSchedule,
                daySchedule,
                slotStartMin: startMin,
                slotEndMin: startMin + 90,
                onApprovedTimeOff: onPto,
              });
            })
          : [];

      const isoStart = startDate.toISOString();
      const isoEnd = endDate.toISOString();
      const label = startDate.toLocaleTimeString('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      });
      const dayLabel = startDate.toLocaleDateString('en-US', {
        timeZone: tz,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });

      daySlots.push(
        PublicDriverSlotSchema.parse({
          start_iso: isoStart,
          end_iso: isoEnd,
          start: isoStart,
          end: isoEnd,
          label,
          day_label: dayLabel,
          available_bays: availableBays,
          available: availableBays > 0,
          available_tech_user_ids: availableTechIds,
        }),
      );
    }

    if (daySlots.length > 0) {
      addedDays += 1;
      slots.push(...daySlots);
    }
  }

  return slots;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function registerDriverRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  nhtsaProvider: NhtsaVehicleProvider = new NhtsaVehicleProvider(),
): void {
  app.get('/v1/public/drivers/shops', async (request, reply) => {
    const query = request.query as {
      lat?: string;
      lng?: string;
      radius_miles?: string;
      q?: string;
      amenity?: string;
      limit?: string;
    };

    const lat =
      query.lat !== undefined && query.lat !== '' && Number.isFinite(Number(query.lat))
        ? Number(query.lat)
        : null;
    const lng =
      query.lng !== undefined && query.lng !== '' && Number.isFinite(Number(query.lng))
        ? Number(query.lng)
        : null;
    const radiusMiles =
      query.radius_miles !== undefined && Number.isFinite(Number(query.radius_miles))
        ? Number(query.radius_miles)
        : 50;
    const limit =
      query.limit !== undefined && Number.isFinite(Number(query.limit))
        ? Math.min(100, Math.max(1, Math.trunc(Number(query.limit))))
        : 50;

    const amenityFilterParsed = query.amenity ? ShopAmenitySchema.safeParse(query.amenity) : null;
    const amenityFilter = amenityFilterParsed?.success ? amenityFilterParsed.data : null;

    const rowsRes = await ctx.portalPool.query<{
      shop_id: string;
      public_slug: string;
      name: string;
      phone: string | null;
      address: string | null;
      state_code: string;
      compliance_profile: string;
      state_reg_label: string | null;
      state_reg_number: string | null;
      warranty_terms_text: string | null;
      timezone: string;
      latitude: number | null;
      longitude: number | null;
      bay_count: number;
      amenities_jsonb: unknown;
      business_hours_jsonb: unknown;
      logo_storage_key: string | null;
      logo_updated_at: string | null;
      distance_miles: number | null;
      mechanic_count: number;
      avg_overall_rating: number | null;
      verified_review_count: number;
    }>('SELECT * FROM public.list_public_shops($1, $2, $3, $4, $5)', [
      lat,
      lng,
      radiusMiles,
      query.q?.trim() || null,
      limit,
    ]);

    const shops: PublicShopDirectoryItemDTO[] = [];
    for (const row of rowsRes.rows) {
      const amenities = sanitizeAmenities(row.amenities_jsonb);
      if (amenityFilter && !amenities.includes(amenityFilter)) {
        continue;
      }

      shops.push(
        PublicShopDirectoryItemDTOSchema.parse({
          shop_id: row.shop_id,
          public_slug: row.public_slug,
          name: row.name,
          phone: row.phone,
          address: row.address,
          state_code: row.state_code,
          compliance_profile: sanitizeComplianceProfile(row.compliance_profile),
          state_reg_label: sanitizeStateRegLabel(row.state_reg_label),
          state_reg_number: row.state_reg_number,
          warranty_terms_text: row.warranty_terms_text,
          timezone: row.timezone,
          bay_count: Math.max(1, Number(row.bay_count ?? 4)),
          amenities,
          business_hours: sanitizeBusinessHours(row.business_hours_jsonb),
          logo_url: buildShopLogoUrl(row.shop_id, row.logo_storage_key, row.logo_updated_at),
          distance_miles:
            row.distance_miles !== null && row.distance_miles !== undefined
              ? Number(Number(row.distance_miles).toFixed(1))
              : null,
          mechanic_count: Number(row.mechanic_count ?? 0),
          avg_overall_rating:
            row.avg_overall_rating !== null && row.avg_overall_rating !== undefined
              ? Number(row.avg_overall_rating)
              : null,
          verified_review_count: Number(row.verified_review_count ?? 0),
        }),
      );
    }

    return reply.send({ shops });
  });

  app.get('/v1/public/drivers/shops/:slug', async (request, reply) => {
    const { slug } = request.params as { slug: string };

    const shopRes = await ctx.portalPool.query<{
      shop_id: string;
      public_slug: string;
      name: string;
      phone: string | null;
      address: string | null;
      state_code: string;
      compliance_profile: string;
      state_reg_label: string | null;
      state_reg_number: string | null;
      warranty_terms_text: string | null;
      timezone: string;
      latitude: number | null;
      longitude: number | null;
      bay_labels_jsonb: unknown;
      amenities_jsonb: unknown;
      business_hours_jsonb: unknown;
      logo_storage_key: string | null;
      logo_updated_at: string | null;
    }>('SELECT * FROM public.resolve_public_driver_shop($1)', [slug]);

    const shopRow = shopRes.rows[0];
    if (!shopRow) {
      throw new ApiError(404, 'SHOP_NOT_FOUND', 'Public shop storefront not found or disabled');
    }

    const bayCount =
      Array.isArray(shopRow.bay_labels_jsonb) && shopRow.bay_labels_jsonb.length > 0
        ? shopRow.bay_labels_jsonb.length
        : 4;
    const amenities = sanitizeAmenities(shopRow.amenities_jsonb);
    const businessHours = sanitizeBusinessHours(shopRow.business_hours_jsonb);

    const detail = await runTenantTx(ctx, shopRow.shop_id, 'portal_guest', async (client) => {
      const mechRes = await client.query<{
        user_id: string;
        display_name: string;
        title: string;
        bio: string | null;
        years_experience: number;
        ase_certifications: unknown;
        specialties: unknown;
        avatar_color: string;
        accepting_requests: boolean;
      }>(
        `SELECT mp.user_id, mp.display_name, mp.title, mp.bio, mp.years_experience,
                mp.ase_certifications, mp.specialties, mp.avatar_color, mp.accepting_requests
         FROM mechanic_profiles mp
         JOIN users u ON u.id = mp.user_id
         WHERE mp.is_public = true AND u.is_active = true
         ORDER BY mp.years_experience DESC, mp.display_name ASC`,
      );

      const shopAggRes = await client.query<{
        total_reviews: string;
        overall_avg: string | null;
        comm_avg: string | null;
        trans_avg: string | null;
        work_avg: string | null;
        time_avg: string | null;
      }>(
        `SELECT count(*) AS total_reviews,
                ROUND(AVG(overall_rating)::numeric, 2) AS overall_avg,
                ROUND(AVG(communication_rating)::numeric, 2) AS comm_avg,
                ROUND(AVG(transparency_rating)::numeric, 2) AS trans_avg,
                ROUND(AVG(workmanship_rating)::numeric, 2) AS work_avg,
                ROUND(AVG(timeliness_rating)::numeric, 2) AS time_avg
         FROM customer_reviews
         WHERE is_published = true AND is_verified_ro = true`,
      );
      const sAgg = shopAggRes.rows[0];

      const techAggRes = await client.query<{
        tech_user_id: string;
        review_count: string;
        avg_overall: string | null;
        avg_communication: string | null;
        avg_transparency: string | null;
        avg_workmanship: string | null;
        avg_timeliness: string | null;
      }>(
        `SELECT tech_user_id,
                count(*) AS review_count,
                ROUND(AVG(overall_rating)::numeric, 2) AS avg_overall,
                ROUND(AVG(communication_rating)::numeric, 2) AS avg_communication,
                ROUND(AVG(transparency_rating)::numeric, 2) AS avg_transparency,
                ROUND(AVG(workmanship_rating)::numeric, 2) AS avg_workmanship,
                ROUND(AVG(timeliness_rating)::numeric, 2) AS avg_timeliness
         FROM customer_reviews
         WHERE is_published = true AND is_verified_ro = true AND tech_user_id IS NOT NULL
         GROUP BY tech_user_id`,
      );
      const techAggMap = new Map(techAggRes.rows.map((r) => [r.tech_user_id, r]));

      const mechanics: PublicMechanicProfileDTO[] = mechRes.rows.map((m) => {
        const agg = techAggMap.get(m.user_id);
        const specialties = Array.isArray(m.specialties)
          ? m.specialties.map((s) => String(s).trim()).filter(Boolean)
          : [];
        return {
          user_id: m.user_id,
          display_name: m.display_name,
          title: m.title,
          bio: m.bio,
          years_experience: Number(m.years_experience),
          ase_certifications: sanitizeAseCerts(m.ase_certifications),
          specialties,
          avatar_color: m.avatar_color,
          accepting_requests: Boolean(m.accepting_requests),
          rating_summary: {
            avg_overall: agg?.avg_overall ? Number(agg.avg_overall) : null,
            avg_communication: agg?.avg_communication ? Number(agg.avg_communication) : null,
            avg_transparency: agg?.avg_transparency ? Number(agg.avg_transparency) : null,
            avg_workmanship: agg?.avg_workmanship ? Number(agg.avg_workmanship) : null,
            avg_timeliness: agg?.avg_timeliness ? Number(agg.avg_timeliness) : null,
            review_count: agg ? Number(agg.review_count) : 0,
          },
        };
      });

      const reviewsRes = await client.query<{
        id: string;
        tech_user_id: string | null;
        tech_display_name: string | null;
        overall_rating: number;
        communication_rating: number;
        transparency_rating: number;
        workmanship_rating: number;
        timeliness_rating: number;
        reviewer_display_name: string;
        vehicle_summary: string;
        service_summary: string | null;
        comment: string | null;
        shop_response_text: string | null;
        shop_responded_at: string | null;
        created_at: string;
      }>(
        `SELECT cr.id, cr.tech_user_id, mp.display_name AS tech_display_name,
                cr.overall_rating, cr.communication_rating, cr.transparency_rating,
                cr.workmanship_rating, cr.timeliness_rating,
                cr.reviewer_display_name, cr.vehicle_summary, cr.service_summary,
                cr.comment, cr.shop_response_text, cr.shop_responded_at, cr.created_at
         FROM customer_reviews cr
         LEFT JOIN mechanic_profiles mp ON mp.shop_id = cr.shop_id AND mp.user_id = cr.tech_user_id
         WHERE cr.is_published = true AND cr.is_verified_ro = true
         ORDER BY cr.created_at DESC
         LIMIT 25`,
      );

      const reviews: PublicCustomerReviewDTO[] = reviewsRes.rows.map((r) =>
        PublicCustomerReviewDTOSchema.parse({
          id: r.id,
          tech_user_id: r.tech_user_id,
          tech_display_name: r.tech_display_name,
          overall_rating: Number(r.overall_rating),
          communication_rating: Number(r.communication_rating),
          transparency_rating: Number(r.transparency_rating),
          workmanship_rating: Number(r.workmanship_rating),
          timeliness_rating: Number(r.timeliness_rating),
          reviewer_display_name: r.reviewer_display_name,
          vehicle_summary: r.vehicle_summary,
          service_summary: r.service_summary,
          comment: r.comment,
          shop_response_text: r.shop_response_text,
          shop_responded_at: r.shop_responded_at
            ? new Date(r.shop_responded_at).toISOString()
            : null,
          is_verified_ro: true,
          created_at: new Date(r.created_at).toISOString(),
        }),
      );

      const apptRes = await client.query<{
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

      const schedulerCtx = await loadSchedulerContextForShop(client);
      const acceptingTechIds = mechanics
        .filter((m) => m.accepting_requests)
        .map((m) => m.user_id);

      const slots = buildDriverSlotsForShop({
        timezone: shopRow.timezone,
        bayCount,
        businessHours,
        existingAppointments: apptRes.rows,
        acceptingTechIds,
        scheduleExceptionsByDate: schedulerCtx.exceptionsByDate,
        shiftsByUser: schedulerCtx.shiftsByUser,
        approvedTimeOffByUser: schedulerCtx.approvedTimeOffByUser,
      });

      const promoRes = await client.query<{
        id: string;
        code: string;
        title: string;
        description: string | null;
        discount_type: PromoDiscountType;
        discount_value: string | number;
        min_ro_subtotal_cents: string | number;
        max_discount_cents: string | number | null;
        applies_to_scope: PromoAppliesToScope;
        expires_at: string | Date | null;
      }>(
        `SELECT id, code, title, description, discount_type, discount_value,
                min_ro_subtotal_cents, max_discount_cents, applies_to_scope, expires_at
         FROM promo_coupons
         WHERE is_active = true
           AND show_on_storefront = true
           AND (starts_at IS NULL OR starts_at <= now())
           AND (expires_at IS NULL OR expires_at > now())
           AND (max_redemptions IS NULL OR redemption_count < max_redemptions)
         ORDER BY created_at DESC
         LIMIT 12`,
      );

      const specials: PublicShopSpecialDTO[] = promoRes.rows.map((p) => {
        const discountValue = toSafeNumber(p.discount_value);
        return {
          id: p.id,
          code: p.code,
          title: p.title,
          description: p.description ?? null,
          discount_type: p.discount_type,
          discount_value: discountValue,
          min_ro_subtotal_cents: toSafeNumber(p.min_ro_subtotal_cents),
          max_discount_cents:
            p.max_discount_cents !== null && p.max_discount_cents !== undefined
              ? toSafeNumber(p.max_discount_cents)
              : null,
          applies_to_scope: p.applies_to_scope,
          expires_at: p.expires_at ? new Date(p.expires_at).toISOString() : null,
          discount_badge: formatPromoBadge(p.discount_type, discountValue),
        };
      });

      const todayParts = getLocalDateParts(new Date(), shopRow.timezone);
      const todayKey = `${todayParts.year}-${String(todayParts.month).padStart(2, '0')}-${String(todayParts.day).padStart(2, '0')}`;
      const cutoffDate = new Date(Date.now() + 60 * 86400_000);
      const cutoffParts = getLocalDateParts(cutoffDate, shopRow.timezone);
      const cutoffKey = `${cutoffParts.year}-${String(cutoffParts.month).padStart(2, '0')}-${String(cutoffParts.day).padStart(2, '0')}`;

      const upcomingClosures = schedulerCtx.exceptions
        .filter((ex) => ex.exception_date >= todayKey && ex.exception_date <= cutoffKey)
        .map((ex) =>
          PublicUpcomingClosureSchema.parse({
            exception_date: ex.exception_date,
            exception_type: ex.exception_type,
            open_time: ex.open_time,
            close_time: ex.close_time,
            label: ex.label,
          }),
        );

      const totalReviews = Number(sAgg?.total_reviews ?? '0');

      return PublicShopDetailDTOSchema.parse({
        shop: {
          shop_id: shopRow.shop_id,
          public_slug: shopRow.public_slug,
          name: shopRow.name,
          phone: shopRow.phone,
          address: shopRow.address,
          state_code: shopRow.state_code,
          compliance_profile: sanitizeComplianceProfile(shopRow.compliance_profile),
          state_reg_label: sanitizeStateRegLabel(shopRow.state_reg_label),
          state_reg_number: shopRow.state_reg_number,
          warranty_terms_text: shopRow.warranty_terms_text,
          timezone: shopRow.timezone,
          bay_count: bayCount,
          amenities,
          business_hours: businessHours,
          logo_url: buildShopLogoUrl(
            shopRow.shop_id,
            shopRow.logo_storage_key,
            shopRow.logo_updated_at,
          ),
          distance_miles: null,
          mechanic_count: mechanics.length,
          avg_overall_rating: sAgg?.overall_avg ? Number(sAgg.overall_avg) : null,
          verified_review_count: totalReviews,
        },
        mechanics,
        review_breakdown: {
          overall_avg: sAgg?.overall_avg ? Number(sAgg.overall_avg) : null,
          communication_avg: sAgg?.comm_avg ? Number(sAgg.comm_avg) : null,
          transparency_avg: sAgg?.trans_avg ? Number(sAgg.trans_avg) : null,
          workmanship_avg: sAgg?.work_avg ? Number(sAgg.work_avg) : null,
          timeliness_avg: sAgg?.time_avg ? Number(sAgg.time_avg) : null,
          total_reviews: totalReviews,
        },
        reviews,
        slots,
        specials,
        upcoming_closures: upcomingClosures,
      });
    });

    return reply.send(detail);
  });

  app.post('/v1/public/drivers/diagnose', async (request, reply) => {
    const body = DiagnoseBodySchema.parse(request.body ?? {});
    const rule = findDriverSymptomRule(body.symptom_id);
    if (!rule) {
      throw new ApiError(400, 'INVALID_SYMPTOM_ID', `Unknown symptom_id "${body.symptom_id}"`);
    }

    let year = body.year ?? null;
    let make = body.make?.trim() || null;
    let model = body.model?.trim() || null;
    let trim = body.trim?.trim() || null;
    let engine = body.engine?.trim() || null;
    const cleanVin = body.vin ? normalizeVin(body.vin) : null;
    const vinProvided = Boolean(cleanVin && cleanVin.length >= 11);

    if (cleanVin && cleanVin.length === 17) {
      const decoded = await withTimeout(nhtsaProvider.decodeVin(cleanVin), 2500, null);
      if (decoded?.decoded) {
        year = year ?? decoded.year;
        make = make ?? decoded.make;
        model = model ?? decoded.model;
        trim = trim ?? decoded.trim;
        engine = engine ?? decoded.engine;
      }
    }

    let nhtsaRecalls: Array<{
      campaign_number: string;
      component: string;
      summary: string;
      remedy: string | null;
      park_it: boolean;
      park_outside: boolean;
    }> = [];

    if (year && make && model) {
      const alerts = await withTimeout(
        nhtsaProvider.getSafetyAlerts({ year, make, model }),
        2500,
        null,
      );
      if (alerts?.recalls) {
        nhtsaRecalls = alerts.recalls.map((r) => ({
          campaign_number: r.campaignNumber,
          component: r.component,
          summary: r.summary,
          remedy: r.remedy ?? null,
          park_it: Boolean(r.parkIt),
          park_outside: Boolean(r.parkOutside),
        }));
      }
    }

    const triage = evaluateVirtualSymptomTriage({
      rule,
      followupAnswers: body.followup_answers,
      dtcCode: body.dtc_code ?? null,
      nhtsaRecalls: nhtsaRecalls.map((r) => ({
        parkIt: r.park_it,
        parkOutside: r.park_outside,
      })),
    });

    let laborRateCents = 16500n;
    let partsMatrix = null;
    let taxProfile = BASELINE_PUBLIC_TAX_PROFILE;
    let complianceProfile: ComplianceProfile = 'CA_BAR';
    let resolvedSlug: string | null = null;

    if (body.shop_slug) {
      const shopRes = await ctx.portalPool.query<{
        shop_id: string;
        public_slug: string;
        compliance_profile: string;
      }>(
        'SELECT shop_id, public_slug, compliance_profile FROM public.resolve_public_driver_shop($1)',
        [body.shop_slug],
      );
      const shopRow = shopRes.rows[0];
      if (!shopRow) {
        throw new ApiError(404, 'SHOP_NOT_FOUND', 'Requested shop not found or booking disabled');
      }
      resolvedSlug = shopRow.public_slug;
      complianceProfile = sanitizeComplianceProfile(shopRow.compliance_profile);

      const pricing = await runTenantTx(ctx, shopRow.shop_id, 'portal_guest', async (client) => {
        return loadShopPricingContext(client, shopRow.shop_id);
      });
      laborRateCents = pricing.shopBaseRateCents;
      partsMatrix = pricing.defaultPartsMatrix;
      taxProfile = pricing.taxProfile;
    }

    const hoursMinHundredths = BigInt(Math.round(rule.typical_hours_min * 100));
    const hoursMaxHundredths = BigInt(Math.round(rule.typical_hours_max * 100));

    const range = calculateVirtualRepairEstimateRange({
      laborRateCents,
      laborHoursMinHundredths: hoursMinHundredths,
      laborHoursMaxHundredths: hoursMaxHundredths,
      basePartsCostMinCents: BigInt(rule.base_parts_cost_min_cents),
      basePartsCostMaxCents: BigInt(rule.base_parts_cost_max_cents),
      partsMatrix,
      taxProfile,
      isDiagnosticLabor: rule.is_diagnostic_labor,
    });

    const tierMeta: Record<
      'ECONOMY' | 'OE_EQUIVALENT' | 'OEM',
      { label: string; condition: string; warranty: string }
    > = {
      ECONOMY: {
        label: 'Good · Economy Aftermarket',
        condition: 'New Economy Aftermarket Parts',
        warranty: '12 mo / 12,000 mi Parts & Labor',
      },
      OE_EQUIVALENT: {
        label: 'Better · OE-Equivalent',
        condition: 'New OE-Equivalent Specification Parts',
        warranty: '24 mo / 24,000 mi Nationwide Warranty',
      },
      OEM: {
        label: 'Best · Factory OEM',
        condition: 'New Original Equipment (OEM) Parts',
        warranty: '36 mo / 36,000 mi OEM Warranty',
      },
    };

    const dto = toPublicVirtualDiagnosisDTO({
      diagnosis_id: randomUUID(),
      shop_slug: resolvedSlug,
      symptom_id: rule.id,
      symptom_label: rule.label,
      category: rule.category,
      safety_level: triage.safety_level,
      safety_headline: triage.safety_headline,
      safety_guidance: triage.safety_guidance,
      followup_answers: body.followup_answers,
      vehicle: {
        year,
        make,
        model,
        trim,
        engine,
        vin_provided: vinProvided,
      },
      dtc_classification: triage.dtc_classification,
      nhtsa_recalls: nhtsaRecalls,
      possible_systems: [...rule.possible_systems],
      likely_causes: [...rule.likely_causes],
      expected_part_keywords: [...rule.expected_part_keywords],
      recommended_inspection: rule.recommended_inspection,
      part_tiers: range.tiers.map((t) => ({
        option_tier: t.optionTier,
        brand_tier: t.brandTier,
        label: tierMeta[t.brandTier].label,
        part_condition_label: tierMeta[t.brandTier].condition,
        warranty_label: tierMeta[t.brandTier].warranty,
        labor_hours_min: rule.typical_hours_min,
        labor_hours_max: rule.typical_hours_max,
        parts_min_cents: Number(t.partsLowCents),
        parts_max_cents: Number(t.partsHighCents),
        labor_min_cents: Number(t.laborLowCents),
        labor_max_cents: Number(t.laborHighCents),
        tax_min_cents: Number(t.taxLowCents),
        tax_max_cents: Number(t.taxHighCents),
        total_min_cents: Number(t.totalLowCents),
        total_max_cents: Number(t.totalHighCents),
      })),
      legal_disclaimer: buildVirtualDiagnosisDisclaimer(complianceProfile),
      generated_at: new Date().toISOString(),
    });

    return reply.send(dto);
  });

  app.post('/v1/public/drivers/decode-vin', async (request, reply) => {
    const body = DecodeVinBodySchema.parse(request.body ?? {});
    const vin = normalizeVin(body.vin);
    const checkDigitValid = validateVinCheckDigit(vin);

    const decoded = await withTimeout(nhtsaProvider.decodeVin(vin), 2500, {
      providerId: 'nhtsa-fallback',
      vin,
      vinCheckDigitValid: checkDigitValid,
      decoded: false,
      year: null,
      make: null,
      model: null,
      trim: null,
      engine: null,
      transmission: null,
      drivetrain: null,
      gvwr: null,
      rawPayload: null,
      fallbackReason: 'NHTSA VIN lookup timed out; please verify YMM manually.',
    });

    let recalls: Array<{
      campaign_number: string;
      component: string;
      summary: string;
      remedy: string | null;
      park_it: boolean;
      park_outside: boolean;
    }> = [];

    if (decoded.decoded && decoded.year && decoded.make && decoded.model) {
      const alerts = await withTimeout(
        nhtsaProvider.getSafetyAlerts({
          year: decoded.year,
          make: decoded.make,
          model: decoded.model,
        }),
        2500,
        null,
      );
      if (alerts?.recalls) {
        recalls = alerts.recalls.map((r) => ({
          campaign_number: r.campaignNumber,
          component: r.component,
          summary: r.summary,
          remedy: r.remedy ?? null,
          park_it: Boolean(r.parkIt),
          park_outside: Boolean(r.parkOutside),
        }));
      }
    }

    const dto = PublicVinDecodeResponseDTOSchema.parse({
      vin,
      vin_check_digit_valid: checkDigitValid,
      decoded: Boolean(decoded.decoded),
      year: decoded.year ?? null,
      make: decoded.make ?? null,
      model: decoded.model ?? null,
      trim: decoded.trim ?? null,
      engine: decoded.engine ?? null,
      transmission: decoded.transmission ?? null,
      drivetrain: decoded.drivetrain ?? null,
      recalls,
      fallback_reason: decoded.fallbackReason ?? null,
    });

    return reply.send(dto);
  });
}
