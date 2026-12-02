import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  ConvertKioskDropoffToRoBodySchema,
  CreateLoanerAgreementBodySchema,
  CreateLoanerVehicleBodySchema,
  CreateShuttleRequestBodySchema,
  KioskDropoffDtoSchema,
  KioskLoanersShuttleSummaryDtoSchema,
  LoanerAgreementDtoSchema,
  LoanerVehicleDtoSchema,
  normalizeUsPhoneToE164,
  normalizeVin,
  PatchKioskDropoffStatusBodySchema,
  PatchLoanerVehicleBodySchema,
  PatchShuttleRequestStatusBodySchema,
  PublicKioskPhotoUploadResponseSchema,
  PublicKioskReceiptDtoSchema,
  PublicKioskShopInfoDtoSchema,
  PublicKioskSubmitBodySchema,
  ReturnLoanerAgreementBodySchema,
  sanitizeSignatureSvgForRender,
  ShuttleRequestDtoSchema,
  UuidSchema,
  validateAndSanitizeSignatureSvg,
  validateVinCheckDigit,
  WalkaroundPhotoItemSchema,
  type KioskDropoffDto,
  type KioskLoanersShuttleSummaryDto,
  type LoanerAgreementDto,
  type LoanerVehicleDto,
  type PublicKioskReceiptDto,
  type PublicKioskShopInfoDto,
  type ShuttleRequestDto,
} from '@openmechanic/contracts';
import {
  computeLoanerReturnSummary,
  evaluateVehicleComplianceStatus,
} from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth, requireRoles } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { sanitizeBusinessHours } from './drivers.js';
import { toBigInt, toSafeNumber } from '../financial-service.js';
import { buildShopLogoUrl } from './settings.js';

const KIOSK_STAFF_WRITE_ROLES = ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'] as const;
const LOANER_ADMIN_WRITE_ROLES = [
  'OWNER',
  'MANAGER',
  'SERVICE_ADVISOR',
  'BOOKKEEPER',
] as const;

const PUBLIC_KIOSK_RATE_WINDOW_MS = 5 * 60 * 1000;
const PUBLIC_KIOSK_RATE_MAX = 15;

function safeNum(v: unknown): number {
  return toSafeNumber(v as string | number | bigint | null | undefined);
}

function safeBig(v: unknown): bigint {
  return toBigInt(v as string | number | bigint | null | undefined);
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').trim().slice(0, 10);
}

function toIsoTs(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const str = String(value ?? '');
  const ms = Date.parse(str);
  return Number.isNaN(ms) ? str : new Date(ms).toISOString();
}

function toIsoTsOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return toIsoTs(value);
}

function normalizeUsPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (raw.trim().startsWith('+')) return raw.trim();
  return raw.trim();
}

function splitCustomerName(rawName: string): { firstName: string; lastName: string } {
  const parts = rawName.trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] || 'Customer';
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : '-';
  return { firstName, lastName };
}

function formatKioskDropoffDto(row: Record<string, unknown>): KioskDropoffDto {
  const rawPhotos = Array.isArray(row['walkaround_photos_jsonb'])
    ? row['walkaround_photos_jsonb']
    : [];
  const validPhotos = rawPhotos
    .map((p) => WalkaroundPhotoItemSchema.safeParse(p))
    .filter((r) => r.success)
    .map((r) => r.data);

  return KioskDropoffDtoSchema.parse({
    id: String(row['id']),
    key_tag_code: String(row['key_tag_code']),
    customer_name: String(row['customer_name']),
    customer_phone: String(row['customer_phone']),
    customer_email: row['customer_email'] ? String(row['customer_email']) : null,
    sms_opt_in: Boolean(row['sms_opt_in']),
    vehicle_year:
      row['vehicle_year'] !== null && row['vehicle_year'] !== undefined
        ? Number(row['vehicle_year'])
        : null,
    vehicle_make: String(row['vehicle_make']),
    vehicle_model: String(row['vehicle_model']),
    vehicle_color: row['vehicle_color'] ? String(row['vehicle_color']) : null,
    license_plate: row['license_plate'] ? String(row['license_plate']) : null,
    plate_state: row['plate_state'] ? String(row['plate_state']) : null,
    vin: row['vin'] ? String(row['vin']) : null,
    odometer:
      row['odometer'] !== null && row['odometer'] !== undefined ? Number(row['odometer']) : null,
    concern_summary: String(row['concern_summary']),
    walkaround_notes: row['walkaround_notes'] ? String(row['walkaround_notes']) : null,
    walkaround_photos: validPhotos,
    signature_svg: row['signature_svg']
      ? sanitizeSignatureSvgForRender(String(row['signature_svg']))
      : null,
    authorized_diag_cents: safeNum(row['authorized_diag_cents']),
    authorization_accepted: Boolean(row['authorization_accepted']),
    authorized_at: toIsoTsOrNull(row['authorized_at']),
    dropoff_locker_number: row['dropoff_locker_number']
      ? String(row['dropoff_locker_number'])
      : null,
    key_received_at: toIsoTsOrNull(row['key_received_at']),
    preferred_pickup_at: toIsoTsOrNull(row['preferred_pickup_at']),
    status: row['status'],
    customer_id: row['customer_id'] ? String(row['customer_id']) : null,
    vehicle_id: row['vehicle_id'] ? String(row['vehicle_id']) : null,
    converted_ro_id: row['converted_ro_id'] ? String(row['converted_ro_id']) : null,
    converted_ro_number:
      row['converted_ro_number'] !== null && row['converted_ro_number'] !== undefined
        ? Number(row['converted_ro_number'])
        : null,
    converted_at: toIsoTsOrNull(row['converted_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

function formatLoanerVehicleDto(
  row: Record<string, unknown>,
  asOfDate: string,
): LoanerVehicleDto {
  const insExp = toIsoDate(row['insurance_expires_date']);
  const regExp = toIsoDate(row['registration_expires_date']);
  const comp = evaluateVehicleComplianceStatus({
    insuranceExpiresDate: insExp,
    registrationExpiresDate: regExp,
    asOfDate,
  });

  return LoanerVehicleDtoSchema.parse({
    id: String(row['id']),
    unit_number: String(row['unit_number']),
    year: Number(row['year']),
    make: String(row['make']),
    model: String(row['model']),
    color: row['color'] ? String(row['color']) : null,
    vin: row['vin'] ? String(row['vin']) : null,
    license_plate: String(row['license_plate']),
    plate_state: row['plate_state'] ? String(row['plate_state']) : null,
    current_odometer: Number(row['current_odometer'] ?? 0),
    fuel_level_pct: Number(row['fuel_level_pct'] ?? 100),
    daily_rate_cents: safeNum(row['daily_rate_cents']),
    included_miles_per_day: Number(row['included_miles_per_day'] ?? 100),
    excess_mile_rate_cents: safeNum(row['excess_mile_rate_cents']),
    fuel_full_tank_fee_cents: safeNum(row['fuel_full_tank_fee_cents']),
    late_daily_fee_cents: safeNum(row['late_daily_fee_cents']),
    insurance_policy_number: row['insurance_policy_number']
      ? String(row['insurance_policy_number'])
      : null,
    insurance_expires_date: insExp,
    registration_expires_date: regExp,
    compliance_status: comp.complianceStatus,
    insurance_days_remaining: comp.insuranceDaysRemaining,
    registration_days_remaining: comp.registrationDaysRemaining,
    status: row['status'],
    active_agreement_id: row['active_agreement_id'] ? String(row['active_agreement_id']) : null,
    active_agreement_number: row['active_agreement_number']
      ? String(row['active_agreement_number'])
      : null,
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

function formatLoanerAgreementDto(row: Record<string, unknown>): LoanerAgreementDto {
  const custName =
    row['company_name'] && String(row['company_name']).trim()
      ? String(row['company_name']).trim()
      : [row['first_name'], row['last_name']].filter(Boolean).join(' ').trim() || 'Customer';

  const vehicleLabel =
    [row['veh_year'], row['veh_make'], row['veh_model']].filter(Boolean).join(' ').trim() ||
    'Courtesy Loaner';

  return LoanerAgreementDtoSchema.parse({
    id: String(row['id']),
    agreement_number: String(row['agreement_number']),
    loaner_vehicle_id: String(row['loaner_vehicle_id']),
    unit_number: String(row['unit_number'] ?? ''),
    vehicle_label: vehicleLabel,
    ro_id: row['ro_id'] ? String(row['ro_id']) : null,
    ro_number:
      row['ro_number'] !== null && row['ro_number'] !== undefined ? Number(row['ro_number']) : null,
    customer_id: String(row['customer_id']),
    customer_name: custName,
    driver_license_number: String(row['driver_license_number']),
    driver_license_state: String(row['driver_license_state']),
    driver_license_expires_date: toIsoDate(row['driver_license_expires_date']),
    customer_insurance_carrier: String(row['customer_insurance_carrier']),
    customer_insurance_policy_no: String(row['customer_insurance_policy_no']),
    customer_insurance_expires_date: toIsoDate(row['customer_insurance_expires_date']),
    status: row['status'],
    checked_out_at: toIsoTs(row['checked_out_at']),
    due_back_at: toIsoTs(row['due_back_at']),
    returned_at: toIsoTsOrNull(row['returned_at']),
    odometer_out: Number(row['odometer_out']),
    odometer_in:
      row['odometer_in'] !== null && row['odometer_in'] !== undefined
        ? Number(row['odometer_in'])
        : null,
    fuel_out_pct: Number(row['fuel_out_pct']),
    fuel_in_pct:
      row['fuel_in_pct'] !== null && row['fuel_in_pct'] !== undefined
        ? Number(row['fuel_in_pct'])
        : null,
    daily_rate_cents: safeNum(row['daily_rate_cents']),
    included_miles_per_day: Number(row['included_miles_per_day']),
    excess_mile_rate_cents: safeNum(row['excess_mile_rate_cents']),
    fuel_full_tank_fee_cents: safeNum(row['fuel_full_tank_fee_cents']),
    late_daily_fee_cents: safeNum(row['late_daily_fee_cents']),
    rental_charge_cents: safeNum(row['rental_charge_cents']),
    excess_mileage_fee_cents: safeNum(row['excess_mileage_fee_cents']),
    fuel_fee_cents: safeNum(row['fuel_fee_cents']),
    late_fee_cents: safeNum(row['late_fee_cents']),
    damage_fee_cents: safeNum(row['damage_fee_cents']),
    total_charge_cents: safeNum(row['total_charge_cents']),
    damage_notes_out: row['damage_notes_out'] ? String(row['damage_notes_out']) : null,
    damage_notes_in: row['damage_notes_in'] ? String(row['damage_notes_in']) : null,
    signature_svg: row['signature_svg']
      ? sanitizeSignatureSvgForRender(String(row['signature_svg']))
      : null,
    signed_at: toIsoTsOrNull(row['signed_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

function formatShuttleRequestDto(row: Record<string, unknown>): ShuttleRequestDto {
  return ShuttleRequestDtoSchema.parse({
    id: String(row['id']),
    ro_id: row['ro_id'] ? String(row['ro_id']) : null,
    ro_number:
      row['ro_number'] !== null && row['ro_number'] !== undefined ? Number(row['ro_number']) : null,
    customer_id: row['customer_id'] ? String(row['customer_id']) : null,
    passenger_name: String(row['passenger_name']),
    passenger_phone: String(row['passenger_phone']),
    direction: row['direction'],
    pickup_address: String(row['pickup_address']),
    dropoff_address: String(row['dropoff_address']),
    scheduled_window_start: toIsoTs(row['scheduled_window_start']),
    scheduled_window_end: toIsoTs(row['scheduled_window_end']),
    passenger_count: Number(row['passenger_count'] ?? 1),
    needs_child_seat: Boolean(row['needs_child_seat']),
    assigned_driver_user_id: row['assigned_driver_user_id']
      ? String(row['assigned_driver_user_id'])
      : null,
    assigned_driver_name: row['assigned_driver_name']
      ? String(row['assigned_driver_name'])
      : null,
    status: row['status'],
    dispatched_at: toIsoTsOrNull(row['dispatched_at']),
    completed_at: toIsoTsOrNull(row['completed_at']),
    notes: row['notes'] ? String(row['notes']) : null,
    created_at: toIsoTs(row['created_at']),
    updated_at: toIsoTs(row['updated_at']),
  });
}

interface ResolvedKioskShop {
  shop_id: string;
  public_slug: string;
  name: string;
  phone: string | null;
  address: string | null;
  timezone: string;
  state_code: string;
  warranty_terms_text: string | null;
  business_hours_jsonb: unknown;
  logo_storage_key: string | null;
  logo_updated_at: string | Date | null;
  kiosk_enabled: boolean;
  pending_dropoff_count: string | number;
}

async function resolvePublicKioskShop(ctx: AppContext, slug: string): Promise<ResolvedKioskShop> {
  const res = await ctx.portalPool.query<ResolvedKioskShop>(
    `SELECT * FROM public.resolve_shop_kiosk_slug($1)`,
    [slug],
  );
  const shop = res.rows[0];
  if (!shop || !shop.kiosk_enabled) {
    throw new ApiError(
      404,
      'SHOP_KIOSK_NOT_FOUND',
      'After-hours key-drop kiosk not found or disabled for this shop',
    );
  }
  return shop;
}

async function generateUniqueKeyTag(client: PoolClient, shopId: string): Promise<string> {
  for (let i = 0; i < 15; i++) {
    const suffix = randomBytes(3).toString('hex').slice(0, 5).toUpperCase();
    const candidate = `KD-${suffix}`;
    const existsRes = await client.query<{ id: string }>(
      `SELECT id FROM kiosk_dropoffs WHERE shop_id = $1 AND key_tag_code = $2`,
      [shopId, candidate],
    );
    if (!existsRes.rows[0]) return candidate;
  }
  return `KD-${Date.now().toString().slice(-6)}`;
}

async function generateUniqueAgreementNumber(client: PoolClient, shopId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  const countRes = await client.query<{ cnt: string }>(
    `SELECT count(*) AS cnt FROM loaner_agreements WHERE shop_id = $1`,
    [shopId],
  );
  const base = Number(countRes.rows[0]?.cnt ?? '0') + 1;
  for (let i = 0; i < 20; i++) {
    const candidate = `LA-${year}-${String(base + i).padStart(4, '0')}`;
    const existsRes = await client.query<{ id: string }>(
      `SELECT id FROM loaner_agreements WHERE shop_id = $1 AND agreement_number = $2`,
      [shopId, candidate],
    );
    if (!existsRes.rows[0]) return candidate;
  }
  return `LA-${year}-${Date.now().toString().slice(-6)}`;
}

async function assertDriverBelongsToShop(
  client: PoolClient,
  shopId: string,
  userId: string,
): Promise<void> {
  const checkRes = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM user_shop_roles
       WHERE shop_id = $1 AND user_id = $2
     ) AS exists`,
    [shopId, userId],
  );
  if (!checkRes.rows[0]?.exists) {
    throw new ApiError(
      422,
      'INVALID_ASSIGNED_DRIVER',
      'Assigned driver does not belong to this shop',
    );
  }
}

export interface KioskLoanersShuttleRouteOptions {
  kioskRateLimitMax?: number;
}

export function registerKioskLoanersShuttleRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  options: KioskLoanersShuttleRouteOptions = {},
): void {
  const maxPublicKioskRequests = options.kioskRateLimitMax ?? PUBLIC_KIOSK_RATE_MAX;
  const kioskSlidingWindow = new Map<string, number[]>();

  // --------------------------------------------------------------------------
  // 1. Public Unauthenticated After-Hours Kiosk (/v1/public/kiosk/:slug)
  // --------------------------------------------------------------------------
  app.get('/v1/public/kiosk/:slug', async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const shop = await resolvePublicKioskShop(ctx, slug);
    const hoursMap = sanitizeBusinessHours(shop.business_hours_jsonb);
    const logoUrl = buildShopLogoUrl(shop.shop_id, shop.logo_storage_key, shop.logo_updated_at);

    const dto: PublicKioskShopInfoDto = PublicKioskShopInfoDtoSchema.parse({
      shop_id: shop.shop_id,
      public_slug: shop.public_slug,
      name: shop.name,
      phone: shop.phone ?? null,
      address: shop.address ?? null,
      timezone: shop.timezone,
      state_code: shop.state_code,
      warranty_terms_text: shop.warranty_terms_text ?? null,
      business_hours_jsonb: hoursMap as Record<string, unknown>,
      logo_url: logoUrl,
      kiosk_enabled: Boolean(shop.kiosk_enabled),
      pending_dropoff_count: Number(shop.pending_dropoff_count ?? 0),
    });

    return reply.send({ shop: dto });
  });

  app.post(
    '/v1/public/kiosk/:slug',
    { bodyLimit: 65_536 },
    async (request, reply) => {
      const { slug } = request.params as { slug: string };
      const rateKey = `${request.ip}:${slug.trim().toLowerCase()}`;
      const nowMs = Date.now();
      const recent = (kioskSlidingWindow.get(rateKey) ?? []).filter(
        (ts) => nowMs - ts < PUBLIC_KIOSK_RATE_WINDOW_MS,
      );
      if (recent.length >= maxPublicKioskRequests) {
        throw new ApiError(
          429,
          'KIOSK_RATE_LIMITED',
          'Too many after-hours kiosk submissions from this address; please try again shortly',
        );
      }
      recent.push(nowMs);
      kioskSlidingWindow.set(rateKey, recent);

      const shop = await resolvePublicKioskShop(ctx, slug);

      let body: z.infer<typeof PublicKioskSubmitBodySchema>;
      try {
        body = PublicKioskSubmitBodySchema.parse(request.body ?? {});
      } catch (err) {
        if (
          err instanceof z.ZodError &&
          err.issues.some((i) => i.message.includes('UNSAFE_SVG_CONTENT'))
        ) {
          throw new ApiError(400, 'UNSAFE_SIGNATURE_SVG', err.issues[0]!.message);
        }
        throw err;
      }

      const svgCheck = validateAndSanitizeSignatureSvg(body.signature_svg);
      if (!svgCheck.ok) {
        throw new ApiError(400, 'UNSAFE_SIGNATURE_SVG', svgCheck.reason);
      }

      const normalizedPhone =
        normalizeUsPhoneToE164(body.customer_phone) ?? normalizeUsPhone(body.customer_phone);
      const normalizedVin = body.vin ? normalizeVin(body.vin) : null;
      const authorizedAt = new Date().toISOString();

      const receipt = await runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => {
        const keyTag = await generateUniqueKeyTag(client, shop.shop_id);

        const ins = await client.query<Record<string, unknown>>(
          `INSERT INTO kiosk_dropoffs (
             shop_id, key_tag_code, customer_name, customer_phone, customer_email, sms_opt_in,
             vehicle_year, vehicle_make, vehicle_model, vehicle_color,
             license_plate, plate_state, vin, odometer,
             concern_summary, walkaround_notes, walkaround_photos_jsonb, signature_svg,
             authorized_diag_cents, authorization_accepted, authorized_at,
             dropoff_locker_number, preferred_pickup_at, status, source_ip
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10,
             $11, $12, $13, $14,
             $15, $16, $17::jsonb, $18,
             $19, true, $20,
             $21, $22, 'WAITING_KEYS', $23
           ) RETURNING *`,
          [
            shop.shop_id,
            keyTag,
            body.customer_name,
            normalizedPhone,
            body.customer_email ?? null,
            body.sms_opt_in,
            body.vehicle_year ?? null,
            body.vehicle_make,
            body.vehicle_model,
            body.vehicle_color ?? null,
            body.license_plate ?? null,
            body.plate_state ? body.plate_state.toUpperCase() : null,
            normalizedVin,
            body.odometer ?? null,
            body.concern_summary,
            body.walkaround_notes ?? null,
            JSON.stringify(body.walkaround_photos),
            svgCheck.sanitizedSvg,
            body.authorized_diag_cents,
            authorizedAt,
            body.dropoff_locker_number ?? null,
            body.preferred_pickup_at ?? null,
            request.ip,
          ],
        );
        const row = ins.rows[0]!;

        await appendAuditLog(client, {
          shopId: shop.shop_id,
          actorUserId: null,
          actorRole: 'PUBLIC_KIOSK',
          entityType: 'kiosk_dropoff',
          entityId: String(row['id']),
          action: 'SUBMIT_KIOSK_DROPOFF',
          after: {
            key_tag_code: keyTag,
            vehicle_make: body.vehicle_make,
            vehicle_model: body.vehicle_model,
            authorized_diag_cents: body.authorized_diag_cents,
          },
          ipAddress: request.ip,
        });

        const vehicleLabel = [body.vehicle_year, body.vehicle_make, body.vehicle_model]
          .filter(Boolean)
          .join(' ');

        return PublicKioskReceiptDtoSchema.parse({
          id: String(row['id']),
          key_tag_code: keyTag,
          status: row['status'],
          dropoff_locker_number: row['dropoff_locker_number']
            ? String(row['dropoff_locker_number'])
            : null,
          vehicle_label: vehicleLabel,
          authorized_diag_cents: safeNum(row['authorized_diag_cents']),
          authorized_at: toIsoTsOrNull(row['authorized_at']),
          created_at: toIsoTs(row['created_at']),
          shop_name: shop.name,
          shop_phone: shop.phone ?? null,
        }) satisfies PublicKioskReceiptDto;
      });

      ctx.events.publish(shop.shop_id, 'kiosk.updated', {
        dropoffId: receipt.id,
        keyTagCode: receipt.key_tag_code,
        action: 'SUBMITTED',
      });

      return reply.status(201).send({ receipt });
    },
  );

  // --------------------------------------------------------------------------
  // 2. Hub KPI Summary (/v1/kiosk-loaners-shuttle/summary)
  // --------------------------------------------------------------------------
  app.get('/v1/kiosk-loaners-shuttle/summary', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const kdRes = await client.query<{ status: string; cnt: string }>(
        `SELECT status, count(*) AS cnt
         FROM kiosk_dropoffs
         WHERE shop_id = $1 AND status IN ('WAITING_KEYS', 'CHECKED_IN')
         GROUP BY status`,
        [session.shopId],
      );
      const waitingKeys = Number(
        kdRes.rows.find((r) => r.status === 'WAITING_KEYS')?.cnt ?? '0',
      );
      const checkedIn = Number(kdRes.rows.find((r) => r.status === 'CHECKED_IN')?.cnt ?? '0');

      const vehRes = await client.query<{
        status: string;
        insurance_expires_date: string | Date;
        registration_expires_date: string | Date;
      }>(
        `SELECT status, insurance_expires_date, registration_expires_date
         FROM loaner_vehicles
         WHERE shop_id = $1`,
        [session.shopId],
      );
      let availableLoaners = 0;
      let complianceAlerts = 0;
      for (const v of vehRes.rows) {
        if (v.status === 'AVAILABLE') availableLoaners++;
        if (v.status !== 'RETIRED') {
          const comp = evaluateVehicleComplianceStatus({
            insuranceExpiresDate: toIsoDate(v.insurance_expires_date),
            registrationExpiresDate: toIsoDate(v.registration_expires_date),
            asOfDate,
          });
          if (comp.complianceStatus !== 'VALID') complianceAlerts++;
        }
      }

      const agrRes = await client.query<{ cnt: string }>(
        `SELECT count(*) AS cnt
         FROM loaner_agreements
         WHERE shop_id = $1 AND status IN ('ACTIVE', 'OVERDUE')`,
        [session.shopId],
      );
      const shuttleRes = await client.query<{ cnt: string }>(
        `SELECT count(*) AS cnt
         FROM shuttle_requests
         WHERE shop_id = $1 AND status IN ('REQUESTED', 'ASSIGNED', 'EN_ROUTE')`,
        [session.shopId],
      );

      return KioskLoanersShuttleSummaryDtoSchema.parse({
        waiting_keys_count: waitingKeys,
        checked_in_count: checkedIn,
        available_loaners_count: availableLoaners,
        active_agreements_count: Number(agrRes.rows[0]?.cnt ?? '0'),
        compliance_alerts_count: complianceAlerts,
        open_shuttle_count: Number(shuttleRes.rows[0]?.cnt ?? '0'),
      }) satisfies KioskLoanersShuttleSummaryDto;
    });

    return reply.send({ summary });
  });

  // --------------------------------------------------------------------------
  // 3. Staff Kiosk Dropoff Queue & RO Conversion (/v1/kiosk/dropoffs*)
  // --------------------------------------------------------------------------
  app.get('/v1/kiosk/dropoffs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { status } = z.object({ status: z.string().optional() }).parse(request.query ?? {});

    const dropoffs = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['kd.shop_id = $1'];
      const params: unknown[] = [session.shopId];
      if (status) {
        params.push(status);
        clauses.push(`kd.status = $${params.length}`);
      }
      const res = await client.query<Record<string, unknown>>(
        `SELECT kd.*, ro.ro_number AS converted_ro_number
         FROM kiosk_dropoffs kd
         LEFT JOIN repair_orders ro ON ro.id = kd.converted_ro_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY kd.created_at DESC`,
        params,
      );
      return res.rows.map(formatKioskDropoffDto);
    });

    return reply.send({ dropoffs });
  });

  app.patch('/v1/kiosk/dropoffs/:id/status', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...KIOSK_STAFF_WRITE_ROLES]);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchKioskDropoffStatusBodySchema.parse(request.body ?? {});

    const dropoff = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM kiosk_dropoffs WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'KIOSK_DROPOFF_NOT_FOUND', 'Kiosk dropoff not found');
      }
      if (existing['status'] === 'CONVERTED_TO_RO') {
        throw new ApiError(
          409,
          'KIOSK_ALREADY_CONVERTED',
          'Cannot modify status of a kiosk dropoff already converted to an RO',
        );
      }

      const updRes = await client.query<Record<string, unknown>>(
        `UPDATE kiosk_dropoffs
         SET status = $1,
             dropoff_locker_number = CASE WHEN $2::boolean THEN $3 ELSE dropoff_locker_number END,
             notes = CASE WHEN $4::boolean THEN $5 ELSE notes END,
             key_received_at = CASE
               WHEN $1 = 'CHECKED_IN' THEN COALESCE(key_received_at, now())
               ELSE key_received_at
             END,
             updated_at = now()
         WHERE id = $6
         RETURNING *`,
        [
          body.status,
          body.dropoff_locker_number !== undefined,
          body.dropoff_locker_number ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          id,
        ],
      );
      const dto = formatKioskDropoffDto(updRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'kiosk_dropoff',
        entityId: id,
        action: 'UPDATE_KIOSK_DROPOFF_STATUS',
        before: { status: existing['status'] },
        after: { status: dto.status, dropoff_locker_number: dto.dropoff_locker_number },
        ipAddress: request.ip,
      });

      return dto;
    });

    ctx.events.publish(session.shopId, 'kiosk.updated', {
      dropoffId: dropoff.id,
      status: dropoff.status,
    });
    return reply.send({ dropoff });
  });

  app.post('/v1/kiosk/dropoffs/:id/convert-to-ro', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...KIOSK_STAFF_WRITE_ROLES]);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = ConvertKioskDropoffToRoBodySchema.parse(request.body ?? {});

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const kdRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM kiosk_dropoffs WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const dropoff = kdRes.rows[0];
      if (!dropoff) {
        throw new ApiError(404, 'KIOSK_DROPOFF_NOT_FOUND', 'Kiosk dropoff not found');
      }
      if (dropoff['status'] === 'CONVERTED_TO_RO' || dropoff['converted_ro_id']) {
        throw new ApiError(
          409,
          'KIOSK_ALREADY_CONVERTED',
          'Kiosk dropoff has already been converted to a repair order',
        );
      }
      if (dropoff['status'] === 'CANCELLED') {
        throw new ApiError(
          422,
          'KIOSK_DROPOFF_CANCELLED',
          'Cancelled kiosk dropoff cannot be converted to a repair order',
        );
      }

      // Match existing customer by normalized 10-digit phone or email, preserving tax/FLEET flags (Guardrail #2)
      const phone = String(dropoff['customer_phone']);
      const digits10 = phone.replace(/\D/g, '').slice(-10);
      const email = dropoff['customer_email'] ? String(dropoff['customer_email']).trim() : null;

      let customerId: string | null = null;
      if (digits10.length >= 7) {
        const matchPhone = await client.query<{ id: string }>(
          `SELECT id FROM customers
           WHERE shop_id = $1
             AND right(regexp_replace(COALESCE(phone_e164, ''), '\\D', '', 'g'), 10) = $2
           ORDER BY updated_at DESC
           LIMIT 1`,
          [session.shopId, digits10],
        );
        customerId = matchPhone.rows[0]?.id ?? null;
      }
      if (!customerId && email) {
        const matchEmail = await client.query<{ id: string }>(
          `SELECT id FROM customers
           WHERE shop_id = $1 AND lower(email) = lower($2)
           ORDER BY updated_at DESC
           LIMIT 1`,
          [session.shopId, email],
        );
        customerId = matchEmail.rows[0]?.id ?? null;
      }

      if (customerId) {
        await client.query(
          `UPDATE customers
           SET email = COALESCE(email, $1),
               sms_opt_in = (sms_opt_in OR $2),
               updated_at = now()
           WHERE id = $3`,
          [email, Boolean(dropoff['sms_opt_in']), customerId],
        );
      } else {
        const { firstName, lastName } = splitCustomerName(String(dropoff['customer_name']));
        const custIns = await client.query<{ id: string }>(
          `INSERT INTO customers (
             shop_id, customer_type, first_name, last_name, phone_e164, email, sms_opt_in
           ) VALUES ($1, 'RETAIL', $2, $3, $4, $5, $6)
           RETURNING id`,
          [session.shopId, firstName, lastName, phone, email, Boolean(dropoff['sms_opt_in'])],
        );
        customerId = custIns.rows[0]!.id;
      }

      // Match or create vehicle for customer, updating odometer via GREATEST
      const vin = dropoff['vin'] ? normalizeVin(String(dropoff['vin'])) : null;
      const plate = dropoff['license_plate'] ? String(dropoff['license_plate']).trim() : null;
      const plateNorm = plate ? plate.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
      const odo =
        dropoff['odometer'] !== null && dropoff['odometer'] !== undefined
          ? Number(dropoff['odometer'])
          : null;

      let vehicleId: string | null = null;
      if (vin) {
        const vByVin = await client.query<{ id: string }>(
          `SELECT id FROM vehicles WHERE shop_id = $1 AND customer_id = $2 AND upper(vin) = $3 LIMIT 1`,
          [session.shopId, customerId, vin],
        );
        vehicleId = vByVin.rows[0]?.id ?? null;
      }
      if (!vehicleId && plateNorm) {
        const vByPlate = await client.query<{ id: string }>(
          `SELECT id FROM vehicles
           WHERE shop_id = $1 AND customer_id = $2
             AND upper(regexp_replace(COALESCE(license_plate, ''), '[^A-Za-z0-9]', '', 'g')) = $3
           LIMIT 1`,
          [session.shopId, customerId, plateNorm],
        );
        vehicleId = vByPlate.rows[0]?.id ?? null;
      }

      if (vehicleId) {
        await client.query(
          `UPDATE vehicles
           SET odometer_last = CASE WHEN $1::integer IS NOT NULL THEN GREATEST(COALESCE(odometer_last, 0), $1) ELSE odometer_last END,
               vin = COALESCE(vin, $2),
               license_plate = COALESCE(license_plate, $3),
               plate_state = COALESCE(plate_state, $4),
               version = version + 1,
               updated_at = now()
           WHERE id = $5`,
          [odo, vin, plate, dropoff['plate_state'] ?? null, vehicleId],
        );
      } else {
        const vehIns = await client.query<{ id: string }>(
          `INSERT INTO vehicles (
             shop_id, customer_id, vin, vin_check_digit_valid,
             license_plate, plate_state, year, make, model, odometer_last, odometer_unit
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'MI')
           RETURNING id`,
          [
            session.shopId,
            customerId,
            vin,
            vin ? validateVinCheckDigit(vin) : null,
            plate,
            dropoff['plate_state'] ?? null,
            dropoff['vehicle_year'] ?? null,
            dropoff['vehicle_make'],
            dropoff['vehicle_model'],
            odo,
          ],
        );
        vehicleId = vehIns.rows[0]!.id;
      }

      // Lock shop row FOR UPDATE to safely allocate next_ro_number
      const shopRes = await client.query<{
        next_ro_number: number;
        ro_number_offset: number;
      }>(`SELECT next_ro_number, ro_number_offset FROM shops WHERE id = $1 FOR UPDATE`, [
        session.shopId,
      ]);
      const shopRow = shopRes.rows[0]!;
      const roNumber = Math.max(shopRow.next_ro_number, shopRow.ro_number_offset);
      await client.query(`UPDATE shops SET next_ro_number = $1 WHERE id = $2`, [
        roNumber + 1,
        session.shopId,
      ]);

      const promisedAt =
        body.promised_at ?? toIsoTsOrNull(dropoff['preferred_pickup_at']) ?? null;

      const roIns = await client.query<{ id: string }>(
        `INSERT INTO repair_orders (
           shop_id, ro_number, customer_id, vehicle_id, advisor_user_id,
           lead_tech_user_id, bay_label, key_tag, is_waiter, odometer_in,
           customer_concern, lane_status, promised_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, 'INTAKE', $12
         ) RETURNING id`,
        [
          session.shopId,
          roNumber,
          customerId,
          vehicleId,
          session.userId,
          body.lead_tech_user_id ?? null,
          body.bay_label ?? null,
          dropoff['key_tag_code'],
          body.is_waiter,
          odo,
          dropoff['concern_summary'],
          promisedAt,
        ],
      );
      const roId = roIns.rows[0]!.id;

      await client.query(
        `INSERT INTO jobs (shop_id, ro_id, title, customer_description, tech_user_id, sort_order)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        [
          session.shopId,
          roId,
          String(dropoff['concern_summary']).slice(0, 120),
          dropoff['concern_summary'],
          body.lead_tech_user_id ?? null,
        ],
      );

      const updKdRes = await client.query<Record<string, unknown>>(
        `UPDATE kiosk_dropoffs
         SET status = 'CONVERTED_TO_RO',
             customer_id = $1,
             vehicle_id = $2,
             converted_ro_id = $3,
             converted_by_user_id = $4,
             converted_at = now(),
             key_received_at = COALESCE(key_received_at, now()),
             updated_at = now()
         WHERE id = $5
         RETURNING *`,
        [customerId, vehicleId, roId, session.userId, id],
      );
      const dto = formatKioskDropoffDto({
        ...updKdRes.rows[0]!,
        converted_ro_number: roNumber,
      });

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'kiosk_dropoff',
        entityId: id,
        action: 'CONVERT_KIOSK_DROPOFF_TO_RO',
        after: { ro_id: roId, ro_number: roNumber, customer_id: customerId, vehicle_id: vehicleId },
        ipAddress: request.ip,
      });

      return {
        dropoff: dto,
        ro_id: roId,
        ro_number: roNumber,
        customer_id: customerId,
        vehicle_id: vehicleId,
      };
    });

    ctx.events.publish(session.shopId, 'kiosk.updated', {
      dropoffId: id,
      status: 'CONVERTED_TO_RO',
      roId: out.ro_id,
    });
    ctx.events.publish(session.shopId, 'ro.created', {
      roId: out.ro_id,
      roNumber: out.ro_number,
      laneStatus: 'INTAKE',
    });

    return reply.status(201).send(out);
  });

  // --------------------------------------------------------------------------
  // 4. Loaner Fleet Vehicles (/v1/loaners/vehicles*)
  // --------------------------------------------------------------------------
  app.get('/v1/loaners/vehicles', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const vehicles = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT lv.*,
                active_agr.id AS active_agreement_id,
                active_agr.agreement_number AS active_agreement_number
         FROM loaner_vehicles lv
         LEFT JOIN LATERAL (
           SELECT la.id, la.agreement_number
           FROM loaner_agreements la
           WHERE la.loaner_vehicle_id = lv.id
             AND la.status IN ('ACTIVE', 'OVERDUE')
           ORDER BY la.checked_out_at DESC
           LIMIT 1
         ) active_agr ON true
         WHERE lv.shop_id = $1
         ORDER BY lv.unit_number ASC`,
        [session.shopId],
      );
      return res.rows.map((r) => formatLoanerVehicleDto(r, asOfDate));
    });

    return reply.send({ vehicles });
  });

  app.post('/v1/loaners/vehicles', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...LOANER_ADMIN_WRITE_ROLES]);
    const body = CreateLoanerVehicleBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const vehicle = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let insRes;
      try {
        insRes = await client.query<Record<string, unknown>>(
          `INSERT INTO loaner_vehicles (
             shop_id, unit_number, year, make, model, color, vin,
             license_plate, plate_state, current_odometer, fuel_level_pct,
             daily_rate_cents, included_miles_per_day, excess_mile_rate_cents,
             fuel_full_tank_fee_cents, late_daily_fee_cents,
             insurance_policy_number, insurance_expires_date, registration_expires_date, notes
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8, $9, $10, $11,
             $12, $13, $14,
             $15, $16,
             $17, $18, $19, $20
           ) RETURNING *`,
          [
            session.shopId,
            body.unit_number,
            body.year,
            body.make,
            body.model,
            body.color ?? null,
            body.vin ? normalizeVin(body.vin) : null,
            body.license_plate,
            body.plate_state ? body.plate_state.toUpperCase() : null,
            body.current_odometer,
            body.fuel_level_pct,
            body.daily_rate_cents,
            body.included_miles_per_day,
            body.excess_mile_rate_cents,
            body.fuel_full_tank_fee_cents,
            body.late_daily_fee_cents,
            body.insurance_policy_number ?? null,
            body.insurance_expires_date,
            body.registration_expires_date,
            body.notes ?? null,
          ],
        );
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new ApiError(
            409,
            'DUPLICATE_LOANER_UNIT',
            `Loaner unit number "${body.unit_number}" already exists`,
          );
        }
        throw err;
      }

      const dto = formatLoanerVehicleDto(insRes.rows[0]!, asOfDate);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'loaner_vehicle',
        entityId: dto.id,
        action: 'CREATE_LOANER_VEHICLE',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'loaner.updated', { vehicleId: vehicle.id });
    return reply.status(201).send({ vehicle });
  });

  app.patch('/v1/loaners/vehicles/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...LOANER_ADMIN_WRITE_ROLES]);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchLoanerVehicleBodySchema.parse(request.body ?? {});
    const asOfDate = new Date().toISOString().slice(0, 10);

    const vehicle = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM loaner_vehicles WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'LOANER_VEHICLE_NOT_FOUND', 'Loaner vehicle not found');
      }

      if (
        existing['status'] === 'CHECKED_OUT' &&
        body.status &&
        body.status !== 'CHECKED_OUT'
      ) {
        throw new ApiError(
          409,
          'LOANER_CHECKED_OUT',
          'Cannot change status of a loaner vehicle with an active agreement; check it in first',
        );
      }

      await client.query(
        `UPDATE loaner_vehicles
         SET color = CASE WHEN $1::boolean THEN $2 ELSE color END,
             current_odometer = COALESCE($3, current_odometer),
             fuel_level_pct = COALESCE($4, fuel_level_pct),
             daily_rate_cents = COALESCE($5, daily_rate_cents),
             included_miles_per_day = COALESCE($6, included_miles_per_day),
             excess_mile_rate_cents = COALESCE($7, excess_mile_rate_cents),
             fuel_full_tank_fee_cents = COALESCE($8, fuel_full_tank_fee_cents),
             late_daily_fee_cents = COALESCE($9, late_daily_fee_cents),
             insurance_policy_number = CASE WHEN $10::boolean THEN $11 ELSE insurance_policy_number END,
             insurance_expires_date = COALESCE($12, insurance_expires_date),
             registration_expires_date = COALESCE($13, registration_expires_date),
             status = COALESCE($14, status),
             notes = CASE WHEN $15::boolean THEN $16 ELSE notes END,
             updated_at = now()
         WHERE id = $17`,
        [
          body.color !== undefined,
          body.color ?? null,
          body.current_odometer ?? null,
          body.fuel_level_pct ?? null,
          body.daily_rate_cents ?? null,
          body.included_miles_per_day ?? null,
          body.excess_mile_rate_cents ?? null,
          body.fuel_full_tank_fee_cents ?? null,
          body.late_daily_fee_cents ?? null,
          body.insurance_policy_number !== undefined,
          body.insurance_policy_number ?? null,
          body.insurance_expires_date ?? null,
          body.registration_expires_date ?? null,
          body.status ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          id,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT lv.*,
                active_agr.id AS active_agreement_id,
                active_agr.agreement_number AS active_agreement_number
         FROM loaner_vehicles lv
         LEFT JOIN LATERAL (
           SELECT la.id, la.agreement_number
           FROM loaner_agreements la
           WHERE la.loaner_vehicle_id = lv.id AND la.status IN ('ACTIVE', 'OVERDUE')
           ORDER BY la.checked_out_at DESC LIMIT 1
         ) active_agr ON true
         WHERE lv.id = $1`,
        [id],
      );
      const dto = formatLoanerVehicleDto(fullRes.rows[0]!, asOfDate);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'loaner_vehicle',
        entityId: id,
        action: 'UPDATE_LOANER_VEHICLE',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'loaner.updated', { vehicleId: vehicle.id });
    return reply.send({ vehicle });
  });

  // --------------------------------------------------------------------------
  // 5. Loaner Agreements Checkout, Print & Return (/v1/loaners/agreements*)
  // --------------------------------------------------------------------------
  app.get('/v1/loaners/agreements', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { status, ro_id } = z
      .object({ status: z.string().optional(), ro_id: UuidSchema.optional() })
      .parse(request.query ?? {});

    const agreements = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['la.shop_id = $1'];
      const params: unknown[] = [session.shopId];
      if (status) {
        params.push(status);
        clauses.push(`la.status = $${params.length}`);
      }
      if (ro_id) {
        params.push(ro_id);
        clauses.push(`la.ro_id = $${params.length}`);
      }

      const res = await client.query<Record<string, unknown>>(
        `SELECT la.*,
                lv.unit_number, lv.year AS veh_year, lv.make AS veh_make, lv.model AS veh_model,
                c.first_name, c.last_name, c.company_name,
                ro.ro_number
         FROM loaner_agreements la
         JOIN loaner_vehicles lv ON lv.id = la.loaner_vehicle_id
         JOIN customers c ON c.id = la.customer_id
         LEFT JOIN repair_orders ro ON ro.id = la.ro_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY la.checked_out_at DESC`,
        params,
      );
      return res.rows.map(formatLoanerAgreementDto);
    });

    return reply.send({ agreements });
  });

  app.get('/v1/loaners/agreements/:id/print-payload', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const asOfDate = new Date().toISOString().slice(0, 10);

    const contract = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const shopRes = await client.query<Record<string, unknown>>(
        `SELECT id, name, phone, address, state_code, warranty_terms_text,
                logo_storage_key, logo_updated_at
         FROM shops WHERE id = $1`,
        [session.shopId],
      );
      const shop = shopRes.rows[0]!;

      const agrRes = await client.query<Record<string, unknown>>(
        `SELECT la.*,
                lv.unit_number, lv.year AS veh_year, lv.make AS veh_make, lv.model AS veh_model,
                c.first_name, c.last_name, c.company_name, c.phone_e164, c.email,
                ro.ro_number
         FROM loaner_agreements la
         JOIN loaner_vehicles lv ON lv.id = la.loaner_vehicle_id
         JOIN customers c ON c.id = la.customer_id
         LEFT JOIN repair_orders ro ON ro.id = la.ro_id
         WHERE la.id = $1 AND la.shop_id = $2`,
        [id, session.shopId],
      );
      const row = agrRes.rows[0];
      if (!row) {
        throw new ApiError(404, 'LOANER_AGREEMENT_NOT_FOUND', 'Loaner agreement not found');
      }

      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM loaner_vehicles WHERE id = $1`,
        [row['loaner_vehicle_id']],
      );

      const agreement = formatLoanerAgreementDto(row);
      const vehicle = formatLoanerVehicleDto(vehRes.rows[0]!, asOfDate);

      return {
        shop: {
          name: String(shop['name']),
          phone: shop['phone'] ? String(shop['phone']) : null,
          address: shop['address'] ? String(shop['address']) : null,
          state_code: String(shop['state_code']),
          warranty_terms_text: shop['warranty_terms_text']
            ? String(shop['warranty_terms_text'])
            : null,
          logo_url: buildShopLogoUrl(
            String(shop['id']),
            shop['logo_storage_key'],
            shop['logo_updated_at'],
          ),
        },
        customer: {
          id: agreement.customer_id,
          name: agreement.customer_name,
          phone: row['phone_e164'] ? String(row['phone_e164']) : null,
          email: row['email'] ? String(row['email']) : null,
        },
        vehicle,
        agreement,
      };
    });

    return reply.send({ contract });
  });

  app.post('/v1/loaners/agreements', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...KIOSK_STAFF_WRITE_ROLES]);

    let body: z.infer<typeof CreateLoanerAgreementBodySchema>;
    try {
      body = CreateLoanerAgreementBodySchema.parse(request.body ?? {});
    } catch (err) {
      if (
        err instanceof z.ZodError &&
        err.issues.some((i) => i.message.includes('UNSAFE_SVG_CONTENT'))
      ) {
        throw new ApiError(400, 'UNSAFE_SIGNATURE_SVG', err.issues[0]!.message);
      }
      throw err;
    }

    const checkedOutAtIso = body.checked_out_at ?? new Date().toISOString();
    const checkedOutMs = Date.parse(checkedOutAtIso);
    const dueBackMs = Date.parse(body.due_back_at);
    if (!Number.isFinite(checkedOutMs) || !Number.isFinite(dueBackMs) || dueBackMs < checkedOutMs) {
      throw new ApiError(
        400,
        'INVALID_DUE_BACK_DATE',
        'due_back_at must be on or after checked_out_at',
      );
    }

    let sanitizedSignature: string | null = null;
    if (body.signature_svg) {
      const svgCheck = validateAndSanitizeSignatureSvg(body.signature_svg);
      if (!svgCheck.ok) {
        throw new ApiError(400, 'UNSAFE_SIGNATURE_SVG', svgCheck.reason);
      }
      sanitizedSignature = svgCheck.sanitizedSvg;
    }

    const asOfDate = new Date().toISOString().slice(0, 10);
    if (
      body.driver_license_expires_date < asOfDate ||
      body.customer_insurance_expires_date < asOfDate
    ) {
      throw new ApiError(
        422,
        'DRIVER_CREDENTIALS_EXPIRED',
        'Customer driver license and personal insurance policy must not be expired for loaner checkout',
      );
    }

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const custRes = await client.query<{ id: string }>(
        `SELECT id FROM customers WHERE id = $1 AND shop_id = $2`,
        [body.customer_id, session.shopId],
      );
      if (!custRes.rows[0]) {
        throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      }

      if (body.ro_id) {
        const roRes = await client.query<{ id: string }>(
          `SELECT id FROM repair_orders WHERE id = $1 AND shop_id = $2`,
          [body.ro_id, session.shopId],
        );
        if (!roRes.rows[0]) {
          throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        }
      }

      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM loaner_vehicles WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [body.loaner_vehicle_id, session.shopId],
      );
      const veh = vehRes.rows[0];
      if (!veh) {
        throw new ApiError(404, 'LOANER_VEHICLE_NOT_FOUND', 'Loaner vehicle not found');
      }
      if (veh['status'] !== 'AVAILABLE') {
        throw new ApiError(
          409,
          'LOANER_NOT_AVAILABLE',
          `Loaner unit ${String(veh['unit_number'])} is currently ${String(veh['status'])}`,
        );
      }

      const comp = evaluateVehicleComplianceStatus({
        insuranceExpiresDate: toIsoDate(veh['insurance_expires_date']),
        registrationExpiresDate: toIsoDate(veh['registration_expires_date']),
        asOfDate,
      });
      if (!comp.isEligibleForCheckout) {
        throw new ApiError(
          422,
          'LOANER_COMPLIANCE_EXPIRED',
          `Loaner unit ${String(veh['unit_number'])} has expired shop insurance or registration`,
        );
      }

      const agreementNumber = await generateUniqueAgreementNumber(client, session.shopId);
      const odometerOut = body.odometer_out ?? Number(veh['current_odometer'] ?? 0);
      const fuelOut = body.fuel_out_pct ?? Number(veh['fuel_level_pct'] ?? 100);

      let agrId = '';
      try {
        const insRes = await client.query<{ id: string }>(
          `INSERT INTO loaner_agreements (
             shop_id, agreement_number, loaner_vehicle_id, ro_id, customer_id,
             driver_license_number, driver_license_state, driver_license_expires_date,
             customer_insurance_carrier, customer_insurance_policy_no, customer_insurance_expires_date,
             status, checked_out_at, due_back_at, odometer_out, fuel_out_pct,
             daily_rate_cents, included_miles_per_day, excess_mile_rate_cents,
             fuel_full_tank_fee_cents, late_daily_fee_cents,
             damage_notes_out, signature_svg, signed_at,
             checked_out_by_user_id, notes
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8,
             $9, $10, $11,
             'ACTIVE', $12, $13, $14, $15,
             $16, $17, $18,
             $19, $20,
             $21, $22, $23,
             $24, $25
           ) RETURNING id`,
          [
            session.shopId,
            agreementNumber,
            body.loaner_vehicle_id,
            body.ro_id ?? null,
            body.customer_id,
            body.driver_license_number,
            body.driver_license_state.toUpperCase(),
            body.driver_license_expires_date,
            body.customer_insurance_carrier,
            body.customer_insurance_policy_no,
            body.customer_insurance_expires_date,
            checkedOutAtIso,
            body.due_back_at,
            odometerOut,
            fuelOut,
            veh['daily_rate_cents'],
            veh['included_miles_per_day'],
            veh['excess_mile_rate_cents'],
            veh['fuel_full_tank_fee_cents'],
            veh['late_daily_fee_cents'],
            body.damage_notes_out ?? null,
            sanitizedSignature,
            sanitizedSignature ? new Date().toISOString() : null,
            session.userId,
            body.notes ?? null,
          ],
        );
        agrId = insRes.rows[0]!.id;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new ApiError(
            409,
            'LOANER_NOT_AVAILABLE',
            'Loaner vehicle already has an active checkout agreement',
          );
        }
        throw err;
      }

      const updVeh = await client.query<Record<string, unknown>>(
        `UPDATE loaner_vehicles
         SET status = 'CHECKED_OUT',
             current_odometer = GREATEST(current_odometer, $1),
             fuel_level_pct = $2,
             updated_at = now()
         WHERE id = $3
         RETURNING *`,
        [odometerOut, fuelOut, body.loaner_vehicle_id],
      );

      const fullAgrRes = await client.query<Record<string, unknown>>(
        `SELECT la.*,
                lv.unit_number, lv.year AS veh_year, lv.make AS veh_make, lv.model AS veh_model,
                c.first_name, c.last_name, c.company_name,
                ro.ro_number
         FROM loaner_agreements la
         JOIN loaner_vehicles lv ON lv.id = la.loaner_vehicle_id
         JOIN customers c ON c.id = la.customer_id
         LEFT JOIN repair_orders ro ON ro.id = la.ro_id
         WHERE la.id = $1`,
        [agrId],
      );

      const agreement = formatLoanerAgreementDto(fullAgrRes.rows[0]!);
      const vehicle = formatLoanerVehicleDto(
        {
          ...updVeh.rows[0]!,
          active_agreement_id: agreement.id,
          active_agreement_number: agreement.agreement_number,
        },
        asOfDate,
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'loaner_agreement',
        entityId: agreement.id,
        action: 'CREATE_LOANER_AGREEMENT',
        after: {
          agreement_number: agreement.agreement_number,
          loaner_vehicle_id: agreement.loaner_vehicle_id,
          customer_id: agreement.customer_id,
          odometer_out: agreement.odometer_out,
        },
        ipAddress: request.ip,
      });

      return { agreement, vehicle };
    });

    ctx.events.publish(session.shopId, 'loaner.updated', {
      agreementId: out.agreement.id,
      vehicleId: out.vehicle.id,
      action: 'CHECKED_OUT',
    });

    return reply.status(201).send(out);
  });

  app.post('/v1/loaners/agreements/:id/return', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...LOANER_ADMIN_WRITE_ROLES]);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = ReturnLoanerAgreementBodySchema.parse(request.body ?? {});
    const returnedAtIso = body.returned_at ?? new Date().toISOString();
    const asOfDate = new Date().toISOString().slice(0, 10);

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const agrRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM loaner_agreements WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const agr = agrRes.rows[0];
      if (!agr) {
        throw new ApiError(404, 'LOANER_AGREEMENT_NOT_FOUND', 'Loaner agreement not found');
      }
      if (agr['status'] !== 'ACTIVE' && agr['status'] !== 'OVERDUE') {
        throw new ApiError(
          409,
          'AGREEMENT_NOT_ACTIVE',
          `Loaner agreement is already ${String(agr['status'])}`,
        );
      }

      const vehRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM loaner_vehicles WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [agr['loaner_vehicle_id'], session.shopId],
      );
      const veh = vehRes.rows[0]!;

      const odometerOut = Number(agr['odometer_out']);
      if (body.odometer_in < odometerOut) {
        throw new ApiError(
          422,
          'INVALID_ODOMETER_IN',
          `odometer_in (${body.odometer_in}) must be >= odometer_out (${odometerOut})`,
        );
      }

      const feeSummary = computeLoanerReturnSummary({
        checkedOutAt: toIsoTs(agr['checked_out_at']),
        dueBackAt: toIsoTs(agr['due_back_at']),
        returnedAt: returnedAtIso,
        odometerOut,
        odometerIn: body.odometer_in,
        fuelOutPct: Number(agr['fuel_out_pct']),
        fuelInPct: body.fuel_in_pct,
        dailyRateCents: safeBig(agr['daily_rate_cents']),
        includedMilesPerDay: Number(agr['included_miles_per_day']),
        excessMileRateCents: safeBig(agr['excess_mile_rate_cents']),
        fuelFullTankFeeCents: safeBig(agr['fuel_full_tank_fee_cents']),
        lateDailyFeeCents: safeBig(agr['late_daily_fee_cents']),
        damageFeeCents: BigInt(body.damage_fee_cents),
      });

      await client.query(
        `UPDATE loaner_agreements
         SET status = 'RETURNED',
             returned_at = $1,
             odometer_in = $2,
             fuel_in_pct = $3,
             rental_charge_cents = $4,
             excess_mileage_fee_cents = $5,
             fuel_fee_cents = $6,
             late_fee_cents = $7,
             damage_fee_cents = $8,
             total_charge_cents = $9,
             damage_notes_in = COALESCE($10, damage_notes_in),
             notes = COALESCE($11, notes),
             checked_in_by_user_id = $12,
             updated_at = now()
         WHERE id = $13`,
        [
          returnedAtIso,
          body.odometer_in,
          body.fuel_in_pct,
          feeSummary.rentalChargeCents.toString(),
          feeSummary.excessMileageFeeCents.toString(),
          feeSummary.fuelFeeCents.toString(),
          feeSummary.lateFeeCents.toString(),
          feeSummary.damageFeeCents.toString(),
          feeSummary.totalChargeCents.toString(),
          body.damage_notes_in ?? null,
          body.notes ?? null,
          session.userId,
          id,
        ],
      );

      const nextVehStatus = body.mark_maintenance ? 'MAINTENANCE' : 'AVAILABLE';
      const updVeh = await client.query<Record<string, unknown>>(
        `UPDATE loaner_vehicles
         SET status = $1,
             current_odometer = GREATEST(current_odometer, $2),
             fuel_level_pct = $3,
             updated_at = now()
         WHERE id = $4
         RETURNING *`,
        [nextVehStatus, body.odometer_in, body.fuel_in_pct, veh['id']],
      );

      const fullAgrRes = await client.query<Record<string, unknown>>(
        `SELECT la.*,
                lv.unit_number, lv.year AS veh_year, lv.make AS veh_make, lv.model AS veh_model,
                c.first_name, c.last_name, c.company_name,
                ro.ro_number
         FROM loaner_agreements la
         JOIN loaner_vehicles lv ON lv.id = la.loaner_vehicle_id
         JOIN customers c ON c.id = la.customer_id
         LEFT JOIN repair_orders ro ON ro.id = la.ro_id
         WHERE la.id = $1`,
        [id],
      );

      const agreement = formatLoanerAgreementDto(fullAgrRes.rows[0]!);
      const vehicle = formatLoanerVehicleDto(updVeh.rows[0]!, asOfDate);

      const returnSummary = {
        days_out: feeSummary.daysOut,
        late_days: feeSummary.lateDays,
        miles_driven: feeSummary.milesDriven,
        included_miles: feeSummary.includedMiles,
        excess_miles: feeSummary.excessMiles,
        fuel_deficit_pct: feeSummary.fuelDeficitPct,
        rental_charge_cents: Number(feeSummary.rentalChargeCents),
        excess_mileage_fee_cents: Number(feeSummary.excessMileageFeeCents),
        fuel_fee_cents: Number(feeSummary.fuelFeeCents),
        late_fee_cents: Number(feeSummary.lateFeeCents),
        damage_fee_cents: Number(feeSummary.damageFeeCents),
        total_charge_cents: Number(feeSummary.totalChargeCents),
      };

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'loaner_agreement',
        entityId: id,
        action: 'RETURN_LOANER_AGREEMENT',
        after: { ...returnSummary, vehicle_status: vehicle.status },
        ipAddress: request.ip,
      });

      return { agreement, vehicle, return_summary: returnSummary };
    });

    ctx.events.publish(session.shopId, 'loaner.updated', {
      agreementId: out.agreement.id,
      vehicleId: out.vehicle.id,
      action: 'RETURNED',
    });

    return reply.send(out);
  });

  // --------------------------------------------------------------------------
  // 6. Courtesy Shuttle Dispatch (/v1/shuttle/requests*)
  // --------------------------------------------------------------------------
  app.get('/v1/shuttle/requests', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { status } = z.object({ status: z.string().optional() }).parse(request.query ?? {});

    const requests = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses = ['sr.shop_id = $1'];
      const params: unknown[] = [session.shopId];
      if (status) {
        params.push(status);
        clauses.push(`sr.status = $${params.length}`);
      }
      const res = await client.query<Record<string, unknown>>(
        `SELECT sr.*, ro.ro_number, u.full_name AS assigned_driver_name
         FROM shuttle_requests sr
         LEFT JOIN repair_orders ro ON ro.id = sr.ro_id
         LEFT JOIN users u ON u.id = sr.assigned_driver_user_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY sr.scheduled_window_start ASC, sr.created_at DESC`,
        params,
      );
      return res.rows.map(formatShuttleRequestDto);
    });

    return reply.send({ requests });
  });

  app.post('/v1/shuttle/requests', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, [...KIOSK_STAFF_WRITE_ROLES]);
    const body = CreateShuttleRequestBodySchema.parse(request.body ?? {});

    const shuttleReq = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (body.assigned_driver_user_id) {
        await assertDriverBelongsToShop(client, session.shopId, body.assigned_driver_user_id);
      }

      const initialStatus = body.assigned_driver_user_id ? 'ASSIGNED' : 'REQUESTED';
      const ins = await client.query<{ id: string }>(
        `INSERT INTO shuttle_requests (
           shop_id, ro_id, customer_id, passenger_name, passenger_phone,
           direction, pickup_address, dropoff_address,
           scheduled_window_start, scheduled_window_end,
           passenger_count, needs_child_seat, assigned_driver_user_id,
           status, notes, created_by_user_id
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9, $10,
           $11, $12, $13,
           $14, $15, $16
         ) RETURNING id`,
        [
          session.shopId,
          body.ro_id ?? null,
          body.customer_id ?? null,
          body.passenger_name,
          normalizeUsPhone(body.passenger_phone),
          body.direction,
          body.pickup_address,
          body.dropoff_address,
          body.scheduled_window_start,
          body.scheduled_window_end,
          body.passenger_count,
          body.needs_child_seat,
          body.assigned_driver_user_id ?? null,
          initialStatus,
          body.notes ?? null,
          session.userId,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT sr.*, ro.ro_number, u.full_name AS assigned_driver_name
         FROM shuttle_requests sr
         LEFT JOIN repair_orders ro ON ro.id = sr.ro_id
         LEFT JOIN users u ON u.id = sr.assigned_driver_user_id
         WHERE sr.id = $1`,
        [ins.rows[0]!.id],
      );
      const dto = formatShuttleRequestDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shuttle_request',
        entityId: dto.id,
        action: 'CREATE_SHUTTLE_REQUEST',
        after: dto,
        ipAddress: request.ip,
      });
      return dto;
    });

    ctx.events.publish(session.shopId, 'shuttle.updated', {
      requestId: shuttleReq.id,
      status: shuttleReq.status,
    });
    return reply.status(201).send({ request: shuttleReq });
  });

  app.patch('/v1/shuttle/requests/:id/status', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = z.object({ id: UuidSchema }).parse(request.params);
    const body = PatchShuttleRequestStatusBodySchema.parse(request.body ?? {});
    const isManagerialRole = (KIOSK_STAFF_WRITE_ROLES as readonly string[]).includes(
      session.roleCode,
    );

    const shuttleReq = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM shuttle_requests WHERE id = $1 AND shop_id = $2 FOR UPDATE`,
        [id, session.shopId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'SHUTTLE_REQUEST_NOT_FOUND', 'Shuttle request not found');
      }

      if (!isManagerialRole) {
        const isAssignedDriver =
          existing['assigned_driver_user_id'] !== null &&
          String(existing['assigned_driver_user_id']) === session.userId;
        const allowedDriverStatus = body.status === 'EN_ROUTE' || body.status === 'COMPLETED';
        if (!isAssignedDriver || !allowedDriverStatus || body.assigned_driver_user_id !== undefined) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Only managers/advisors or the assigned driver (EN_ROUTE/COMPLETED) may update this shuttle request',
          );
        }
      }

      if (body.assigned_driver_user_id) {
        await assertDriverBelongsToShop(client, session.shopId, body.assigned_driver_user_id);
      }

      const markDispatched = body.status === 'EN_ROUTE';
      const markCompleted = body.status === 'COMPLETED';

      await client.query(
        `UPDATE shuttle_requests
         SET status = $1,
             assigned_driver_user_id = CASE WHEN $2::boolean THEN $3 ELSE assigned_driver_user_id END,
             notes = CASE WHEN $4::boolean THEN $5 ELSE notes END,
             dispatched_at = CASE WHEN $6::boolean THEN COALESCE(dispatched_at, now()) ELSE dispatched_at END,
             completed_at = CASE WHEN $7::boolean THEN COALESCE(completed_at, now()) ELSE completed_at END,
             updated_at = now()
         WHERE id = $8`,
        [
          body.status,
          body.assigned_driver_user_id !== undefined,
          body.assigned_driver_user_id ?? null,
          body.notes !== undefined,
          body.notes ?? null,
          markDispatched,
          markCompleted,
          id,
        ],
      );

      const fullRes = await client.query<Record<string, unknown>>(
        `SELECT sr.*, ro.ro_number, u.full_name AS assigned_driver_name
         FROM shuttle_requests sr
         LEFT JOIN repair_orders ro ON ro.id = sr.ro_id
         LEFT JOIN users u ON u.id = sr.assigned_driver_user_id
         WHERE sr.id = $1`,
        [id],
      );
      const dto = formatShuttleRequestDto(fullRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shuttle_request',
        entityId: id,
        action: 'UPDATE_SHUTTLE_REQUEST_STATUS',
        before: {
          status: existing['status'],
          assigned_driver_user_id: existing['assigned_driver_user_id'],
        },
        after: {
          status: dto.status,
          assigned_driver_user_id: dto.assigned_driver_user_id,
        },
        ipAddress: request.ip,
      });

      return dto;
    });

    ctx.events.publish(session.shopId, 'shuttle.updated', {
      requestId: shuttleReq.id,
      status: shuttleReq.status,
    });
    return reply.send({ request: shuttleReq });
  });

  // --------------------------------------------------------------------------
  // 8. Public Kiosk Walkaround Photo Upload & Secure Blob Serve
  // --------------------------------------------------------------------------
  const detectImageMimeByMagicBytes = (
    buf: Buffer,
  ): 'image/png' | 'image/jpeg' | 'image/webp' | null => {
    if (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return 'image/png';
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    return null;
  };

  app.post(
    '/v1/public/kiosk/:slug/photos',
    { bodyLimit: 2_500_000 },
    async (request, reply) => {
      const { slug } = request.params as { slug: string };
      const rateKey = `photo:${request.ip}:${slug.trim().toLowerCase()}`;
      const nowMs = Date.now();
      const recent = (kioskSlidingWindow.get(rateKey) ?? []).filter(
        (ts) => nowMs - ts < PUBLIC_KIOSK_RATE_WINDOW_MS,
      );
      if (recent.length >= Math.max(maxPublicKioskRequests * 2, 30)) {
        throw new ApiError(
          429,
          'KIOSK_RATE_LIMITED',
          'Too many photo uploads from this address; please try again shortly',
        );
      }
      recent.push(nowMs);
      kioskSlidingWindow.set(rateKey, recent);

      const shop = await resolvePublicKioskShop(ctx, slug);

      let bytes: Buffer;
      if (Buffer.isBuffer(request.body)) {
        bytes = request.body;
      } else if (request.body && typeof request.body === 'object') {
        const rec = request.body as Record<string, unknown>;
        const rawStr =
          typeof rec['data_base64'] === 'string'
            ? rec['data_base64']
            : typeof rec['data_url'] === 'string'
              ? rec['data_url']
              : '';
        const cleaned = rawStr.includes(',') ? rawStr.split(',')[1] ?? '' : rawStr;
        bytes = Buffer.from(cleaned, 'base64');
      } else {
        throw new ApiError(
          400,
          'UNSUPPORTED_IMAGE_FORMAT',
          'Upload a PNG, JPEG, or WEBP photo',
        );
      }

      if (bytes.length === 0) {
        throw new ApiError(400, 'EMPTY_IMAGE', 'Photo upload cannot be empty');
      }
      if (bytes.length > 2_097_152) {
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Walkaround photo must be 2 MB or smaller');
      }

      const detectedMime = detectImageMimeByMagicBytes(bytes);
      if (!detectedMime) {
        throw new ApiError(
          400,
          'UNSUPPORTED_IMAGE_FORMAT',
          'Only PNG, JPEG, and WEBP walkaround photos are allowed',
        );
      }

      const created = await runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO kiosk_walkaround_photos (shop_id, mime_type, byte_size, blob_bytes)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [shop.shop_id, detectedMime, bytes.length, bytes],
        );
        return ins.rows[0]!;
      });

      const safeSlug = encodeURIComponent(shop.public_slug || slug);
      const resp = PublicKioskPhotoUploadResponseSchema.parse({
        photo_id: created.id,
        url_or_key: `/api/v1/public/kiosk/${safeSlug}/photos/${created.id}`,
        mime_type: detectedMime,
        byte_size: bytes.length,
      });
      return reply.code(201).send(resp);
    },
  );

  app.get('/v1/public/kiosk/:slug/photos/:photoId', async (request, reply) => {
    const { slug, photoId } = request.params as { slug: string; photoId: string };
    const validPhotoId = UuidSchema.parse(photoId);
    const shop = await resolvePublicKioskShop(ctx, slug);

    const row = await runTenantTx(ctx, shop.shop_id, 'portal_guest', async (client) => {
      const res = await client.query<{ mime_type: string; blob_bytes: Buffer }>(
        `SELECT mime_type, blob_bytes
         FROM kiosk_walkaround_photos
         WHERE id = $1 AND shop_id = $2
         LIMIT 1`,
        [validPhotoId, shop.shop_id],
      );
      return res.rows[0] ?? null;
    });

    if (!row) {
      throw new ApiError(404, 'PHOTO_NOT_FOUND', 'Walkaround photo not found');
    }

    return reply
      .header('Content-Type', row.mime_type)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=3600')
      .send(row.blob_bytes);
  });
}
