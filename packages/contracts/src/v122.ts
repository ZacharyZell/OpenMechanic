import { z } from 'zod';
import {
  IsoDateTimeSchema,
  NonNegativeCentsSchema,
  UuidSchema,
} from './entities.js';

// ============================================================================
// V1.22 After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch
// ============================================================================

export const MAX_SIGNATURE_SVG_BYTES = 16_384;
export const MAX_WALKAROUND_PHOTOS = 6;
export const FALLBACK_INERT_SIGNATURE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60" width="240" height="60"/>';

export const KioskDropoffStatusValues = [
  'WAITING_KEYS',
  'CHECKED_IN',
  'CONVERTED_TO_RO',
  'CANCELLED',
] as const;
export const KioskDropoffStatusSchema = z.enum(KioskDropoffStatusValues);
export type KioskDropoffStatus = z.infer<typeof KioskDropoffStatusSchema>;

export const LoanerVehicleStatusValues = [
  'AVAILABLE',
  'CHECKED_OUT',
  'MAINTENANCE',
  'RETIRED',
] as const;
export const LoanerVehicleStatusSchema = z.enum(LoanerVehicleStatusValues);
export type LoanerVehicleStatus = z.infer<typeof LoanerVehicleStatusSchema>;

export const LoanerComplianceStatusValues = [
  'VALID',
  'EXPIRING_30D',
  'EXPIRED',
] as const;
export const LoanerComplianceStatusSchema = z.enum(LoanerComplianceStatusValues);
export type LoanerComplianceStatus = z.infer<typeof LoanerComplianceStatusSchema>;

export const LoanerAgreementStatusValues = [
  'ACTIVE',
  'RETURNED',
  'OVERDUE',
  'CANCELLED',
] as const;
export const LoanerAgreementStatusSchema = z.enum(LoanerAgreementStatusValues);
export type LoanerAgreementStatus = z.infer<typeof LoanerAgreementStatusSchema>;

export const ShuttleDirectionValues = ['DROP_OFF', 'PICK_UP', 'ROUND_TRIP'] as const;
export const ShuttleDirectionSchema = z.enum(ShuttleDirectionValues);
export type ShuttleDirection = z.infer<typeof ShuttleDirectionSchema>;

export const ShuttleRequestStatusValues = [
  'REQUESTED',
  'ASSIGNED',
  'EN_ROUTE',
  'COMPLETED',
  'CANCELLED',
] as const;
export const ShuttleRequestStatusSchema = z.enum(ShuttleRequestStatusValues);
export type ShuttleRequestStatus = z.infer<typeof ShuttleRequestStatusSchema>;

const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD calendar date');

const NullableEmailSchema = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
  z.string().trim().email().max(254).nullable().optional(),
);

// ----------------------------------------------------------------------------
// 1. Strict Signature SVG XSS Firewall & Walkaround Photo URI Allowlist
// ----------------------------------------------------------------------------

const ALLOWED_SIGNATURE_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'line',
  'polyline',
  'polygon',
]);

const ALLOWED_SIGNATURE_ATTRS: Readonly<Record<string, string>> = {
  xmlns: 'xmlns',
  viewbox: 'viewBox',
  width: 'width',
  height: 'height',
  d: 'd',
  fill: 'fill',
  stroke: 'stroke',
  'stroke-width': 'stroke-width',
  'stroke-linecap': 'stroke-linecap',
  'stroke-linejoin': 'stroke-linejoin',
  points: 'points',
  x: 'x',
  y: 'y',
  x1: 'x1',
  y1: 'y1',
  x2: 'x2',
  y2: 'y2',
  cx: 'cx',
  cy: 'cy',
  r: 'r',
  rx: 'rx',
  ry: 'ry',
  transform: 'transform',
};

export type SignatureSvgValidationResult =
  | { ok: true; sanitizedSvg: string }
  | { ok: false; code: 'UNSAFE_SVG_CONTENT'; reason: string };

function failSvg(reason: string): SignatureSvgValidationResult {
  return { ok: false, code: 'UNSAFE_SVG_CONTENT', reason };
}

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseSignatureAttributes(
  rawAttrString: string,
): { ok: true; attrs: string } | { ok: false; reason: string } {
  const rendered: string[] = [];
  const seen = new Set<string>();
  let idx = 0;
  const len = rawAttrString.length;

  while (idx < len) {
    while (idx < len && /\s/.test(rawAttrString[idx] ?? '')) idx += 1;
    if (idx >= len) break;

    const nameStart = idx;
    while (idx < len && /[A-Za-z0-9_:-]/.test(rawAttrString[idx] ?? '')) idx += 1;
    const rawName = rawAttrString.slice(nameStart, idx);
    if (!rawName) {
      return { ok: false, reason: 'Malformed attribute token inside signature SVG' };
    }
    const lowerName = rawName.toLowerCase();
    if (lowerName.startsWith('on') || lowerName === 'href' || lowerName === 'xlink:href' || lowerName === 'style') {
      return { ok: false, reason: `Forbidden attribute "${rawName}" in signature SVG` };
    }
    const canonicalName = ALLOWED_SIGNATURE_ATTRS[lowerName];
    if (!canonicalName) {
      return { ok: false, reason: `Unallowlisted attribute "${rawName}" in signature SVG` };
    }
    if (seen.has(lowerName)) {
      return { ok: false, reason: `Duplicate attribute "${rawName}" in signature SVG` };
    }
    seen.add(lowerName);

    while (idx < len && /\s/.test(rawAttrString[idx] ?? '')) idx += 1;
    if (rawAttrString[idx] !== '=') {
      return { ok: false, reason: `Attribute "${rawName}" requires an explicit quoted value` };
    }
    idx += 1;
    while (idx < len && /\s/.test(rawAttrString[idx] ?? '')) idx += 1;

    const quote = rawAttrString[idx];
    if (quote !== '"' && quote !== "'") {
      return { ok: false, reason: `Attribute "${rawName}" must be single- or double-quoted` };
    }
    idx += 1;
    const valStart = idx;
    const closeQuoteIdx = rawAttrString.indexOf(quote, valStart);
    if (closeQuoteIdx === -1) {
      return { ok: false, reason: `Unterminated attribute value for "${rawName}"` };
    }
    const val = rawAttrString.slice(valStart, closeQuoteIdx);
    idx = closeQuoteIdx + 1;

    const lowerVal = val.toLowerCase();
    if (
      lowerVal.includes('&#') ||
      lowerVal.includes('javascript:') ||
      lowerVal.includes('vbscript:') ||
      lowerVal.includes('data:') ||
      lowerVal.includes('expression(') ||
      lowerVal.includes('url(') ||
      val.includes('<') ||
      val.includes('>')
    ) {
      return { ok: false, reason: `Unsafe value inside attribute "${rawName}"` };
    }
    if (lowerName === 'xmlns' && val.trim() !== 'http://www.w3.org/2000/svg') {
      return { ok: false, reason: 'Invalid SVG xmlns declaration' };
    }

    rendered.push(`${canonicalName}="${escapeXmlAttr(val)}"`);
  }

  return { ok: true, attrs: rendered.length > 0 ? ` ${rendered.join(' ')}` : '' };
}

/**
 * Validates and canonicalizes customer signature SVG against XSS, XXE, DTD,
 * obfuscated entities (`&#`), CSS `<style>`/`url()`, and script/event handlers.
 */
export function validateAndSanitizeSignatureSvg(rawSvg: string): SignatureSvgValidationResult {
  if (typeof rawSvg !== 'string') {
    return failSvg('Signature SVG must be a non-empty string');
  }

  const trimmed = rawSvg.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return failSvg('Signature SVG must not be empty');
  }
  const byteLen = new TextEncoder().encode(trimmed).length;
  if (byteLen > MAX_SIGNATURE_SVG_BYTES) {
    return failSvg(`Signature SVG exceeds ${MAX_SIGNATURE_SVG_BYTES} bytes`);
  }

  const lower = trimmed.toLowerCase();
  for (const forbidden of [
    '&#',
    '<?',
    '<!doctype',
    '<!entity',
    '<!element',
    '<!attlist',
    '<![cdata[',
    '<!--',
    '<script',
    '<foreignobject',
    '<style',
    '<image',
    '<use',
    '<animate',
    '<set',
    '<iframe',
    '<object',
    '<embed',
    '<link',
    '<meta',
    'javascript:',
    'vbscript:',
    'data:text/html',
    'data:image/svg',
    'url(',
  ]) {
    if (lower.includes(forbidden)) {
      return failSvg(`Forbidden SVG token "${forbidden}" detected`);
    }
  }

  const stack: string[] = [];
  const out: string[] = [];
  let cursor = 0;
  let sawRootSvg = false;
  let rootClosed = false;

  while (cursor < trimmed.length) {
    const lt = trimmed.indexOf('<', cursor);
    if (lt === -1) {
      if (trimmed.slice(cursor).trim().length > 0) {
        return failSvg('Unexpected text content outside <svg> root');
      }
      break;
    }

    if (lt > cursor) {
      if (trimmed.slice(cursor, lt).trim().length > 0) {
        return failSvg('Unexpected text content inside signature SVG');
      }
    }

    const gt = trimmed.indexOf('>', lt + 1);
    if (gt === -1) {
      return failSvg('Unclosed tag bracket in signature SVG');
    }

    const inside = trimmed.slice(lt + 1, gt).trim();
    if (!inside) {
      return failSvg('Empty tag in signature SVG');
    }
    if (inside.includes('<')) {
      return failSvg('Nested "<" inside signature SVG tag');
    }

    if (inside.startsWith('/')) {
      const closeName = inside.slice(1).trim().toLowerCase();
      if (!ALLOWED_SIGNATURE_TAGS.has(closeName)) {
        return failSvg(`Unallowlisted closing tag </${closeName}>`);
      }
      const expected = stack.pop();
      if (expected !== closeName) {
        return failSvg(`Mismatched closing tag </${closeName}>`);
      }
      out.push(`</${closeName}>`);
      if (stack.length === 0) {
        rootClosed = true;
      }
    } else {
      if (rootClosed) {
        return failSvg('Multiple root elements are forbidden in signature SVG');
      }
      const selfClosing = inside.endsWith('/');
      const body = selfClosing ? inside.slice(0, -1).trim() : inside;
      const spaceIdx = body.search(/\s/);
      const tagName = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
      const attrPart = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);

      if (!ALLOWED_SIGNATURE_TAGS.has(tagName)) {
        return failSvg(`Unallowlisted SVG element <${tagName}>`);
      }
      if (!sawRootSvg) {
        if (tagName !== 'svg') {
          return failSvg('Signature SVG root element must be <svg>');
        }
        sawRootSvg = true;
      }

      const parsedAttrs = parseSignatureAttributes(attrPart);
      if (!parsedAttrs.ok) {
        return failSvg(parsedAttrs.reason);
      }

      if (selfClosing) {
        out.push(`<${tagName}${parsedAttrs.attrs}/>`);
        if (stack.length === 0) {
          rootClosed = true;
        }
      } else {
        stack.push(tagName);
        out.push(`<${tagName}${parsedAttrs.attrs}>`);
      }
    }

    cursor = gt + 1;
  }

  if (!sawRootSvg || !rootClosed || stack.length > 0) {
    return failSvg('Signature SVG must contain one balanced <svg>...</svg> root');
  }

  return { ok: true, sanitizedSvg: out.join('') };
}

/**
 * Returns sanitized signature SVG or an inert empty SVG box if stored content fails validation.
 */
export function sanitizeSignatureSvgForRender(rawSvg: string | null | undefined): string {
  if (!rawSvg) return FALLBACK_INERT_SIGNATURE_SVG;
  const res = validateAndSanitizeSignatureSvg(rawSvg);
  return res.ok ? res.sanitizedSvg : FALLBACK_INERT_SIGNATURE_SVG;
}

/**
 * Restricts walkaround photo references strictly to safe `/api/...` routes, `https://`,
 * or non-SVG raster base64 data URIs (`data:image/(png|jpeg|webp);base64,...`).
 */
export function isSafeWalkaroundPhotoUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('javascript:') ||
    lower.includes('vbscript:') ||
    lower.includes('data:image/svg') ||
    lower.includes('data:text/') ||
    lower.includes('<script') ||
    lower.startsWith('http://') ||
    lower.startsWith('//')
  ) {
    return false;
  }

  if (trimmed.startsWith('/api/')) {
    return !trimmed.includes('..') && !trimmed.includes('\\');
  }
  if (/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[^\s]*)?$/i.test(trimmed)) {
    return !trimmed.includes('@');
  }
  if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  return false;
}

export const WalkaroundPhotoItemSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    url_or_key: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine(
        (val) => isSafeWalkaroundPhotoUrl(val),
        'Walkaround photos must use /api/..., https://..., or raster PNG/JPEG/WEBP data URLs',
      ),
  })
  .strict();
export type WalkaroundPhotoItem = z.infer<typeof WalkaroundPhotoItemSchema>;

// ----------------------------------------------------------------------------
// 2. Public Kiosk Request & Receipt DTO Schemas
// ----------------------------------------------------------------------------

export const PublicKioskShopInfoDtoSchema = z
  .object({
    shop_id: UuidSchema,
    public_slug: z.string().min(1),
    name: z.string().min(1),
    phone: z.string().nullable(),
    address: z.string().nullable(),
    timezone: z.string(),
    state_code: z.string(),
    warranty_terms_text: z.string().nullable(),
    business_hours_jsonb: z.record(z.unknown()).nullable(),
    logo_url: z.string().nullable(),
    kiosk_enabled: z.boolean(),
    pending_dropoff_count: z.number().int().nonnegative(),
  })
  .strict();
export type PublicKioskShopInfoDto = z.infer<typeof PublicKioskShopInfoDtoSchema>;

export const PublicKioskSubmitBodySchema = z
  .object({
    customer_name: z.string().trim().min(1).max(160),
    customer_phone: z.string().trim().min(7).max(32),
    customer_email: NullableEmailSchema,
    sms_opt_in: z.boolean().optional().default(true),
    vehicle_year: z.number().int().min(1950).max(2100).nullable().optional(),
    vehicle_make: z.string().trim().min(1).max(80),
    vehicle_model: z.string().trim().min(1).max(80),
    vehicle_color: z.string().trim().max(48).nullable().optional(),
    license_plate: z.string().trim().max(20).nullable().optional(),
    plate_state: z.string().trim().max(8).nullable().optional(),
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NPR-Z0-9]{17}$/, 'VIN must be 17 valid characters')
      .nullable()
      .optional(),
    odometer: z.number().int().nonnegative().nullable().optional(),
    concern_summary: z.string().trim().min(2).max(1500),
    walkaround_notes: z.string().trim().max(1500).nullable().optional(),
    walkaround_photos: z.array(WalkaroundPhotoItemSchema).max(MAX_WALKAROUND_PHOTOS).optional().default([]),
    signature_svg: z
      .string()
      .min(1)
      .refine((svg) => validateAndSanitizeSignatureSvg(svg).ok, {
        message: 'UNSAFE_SVG_CONTENT: Invalid or unsafe signature SVG payload',
      }),
    authorized_diag_cents: NonNegativeCentsSchema.optional().default(0),
    authorization_accepted: z.literal(true),
    dropoff_locker_number: z.string().trim().max(32).nullable().optional(),
    preferred_pickup_at: IsoDateTimeSchema.nullable().optional(),
  })
  .strict();
export type PublicKioskSubmitBody = z.infer<typeof PublicKioskSubmitBodySchema>;

export const SubmitKioskDropoffBodySchema = PublicKioskSubmitBodySchema;
export type SubmitKioskDropoffBody = PublicKioskSubmitBody;

export const PublicKioskReceiptDtoSchema = z
  .object({
    id: UuidSchema,
    key_tag_code: z.string(),
    status: KioskDropoffStatusSchema,
    dropoff_locker_number: z.string().nullable(),
    vehicle_label: z.string(),
    authorized_diag_cents: NonNegativeCentsSchema,
    authorized_at: IsoDateTimeSchema.nullable(),
    created_at: IsoDateTimeSchema,
    shop_name: z.string(),
    shop_phone: z.string().nullable(),
  })
  .strict();
export type PublicKioskReceiptDto = z.infer<typeof PublicKioskReceiptDtoSchema>;

// ----------------------------------------------------------------------------
// 3. Staff Kiosk Queue, Loaner Fleet, Agreements & Shuttle Dispatch DTOs
// ----------------------------------------------------------------------------

export const KioskDropoffDtoSchema = z
  .object({
    id: UuidSchema,
    key_tag_code: z.string(),
    customer_name: z.string(),
    customer_phone: z.string(),
    customer_email: z.string().nullable(),
    sms_opt_in: z.boolean(),
    vehicle_year: z.number().int().nullable(),
    vehicle_make: z.string(),
    vehicle_model: z.string(),
    vehicle_color: z.string().nullable(),
    license_plate: z.string().nullable(),
    plate_state: z.string().nullable(),
    vin: z.string().nullable(),
    odometer: z.number().int().nullable(),
    concern_summary: z.string(),
    walkaround_notes: z.string().nullable(),
    walkaround_photos: z.array(WalkaroundPhotoItemSchema),
    signature_svg: z.string().nullable(),
    authorized_diag_cents: NonNegativeCentsSchema,
    authorization_accepted: z.boolean(),
    authorized_at: IsoDateTimeSchema.nullable(),
    dropoff_locker_number: z.string().nullable(),
    key_received_at: IsoDateTimeSchema.nullable(),
    preferred_pickup_at: IsoDateTimeSchema.nullable(),
    status: KioskDropoffStatusSchema,
    customer_id: UuidSchema.nullable(),
    vehicle_id: UuidSchema.nullable(),
    converted_ro_id: UuidSchema.nullable(),
    converted_ro_number: z.number().int().positive().nullable(),
    converted_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type KioskDropoffDto = z.infer<typeof KioskDropoffDtoSchema>;

export const PatchKioskDropoffStatusBodySchema = z
  .object({
    status: z.enum(['WAITING_KEYS', 'CHECKED_IN', 'CANCELLED']),
    dropoff_locker_number: z.string().trim().max(32).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchKioskDropoffStatusBody = z.infer<typeof PatchKioskDropoffStatusBodySchema>;

export const ConvertKioskDropoffToRoBodySchema = z
  .object({
    lead_tech_user_id: UuidSchema.nullable().optional(),
    bay_label: z.string().trim().max(32).nullable().optional(),
    is_waiter: z.boolean().optional().default(false),
    promised_at: IsoDateTimeSchema.nullable().optional(),
  })
  .strict();
export type ConvertKioskDropoffToRoBody = z.infer<typeof ConvertKioskDropoffToRoBodySchema>;

export const CreateLoanerVehicleBodySchema = z
  .object({
    unit_number: z.string().trim().min(1).max(32),
    year: z.number().int().min(1990).max(2100),
    make: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(80),
    color: z.string().trim().max(48).nullable().optional(),
    vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NPR-Z0-9]{17}$/)
      .nullable()
      .optional(),
    license_plate: z.string().trim().min(1).max(20),
    plate_state: z.string().trim().max(8).nullable().optional(),
    current_odometer: z.number().int().nonnegative().default(0),
    fuel_level_pct: z.number().int().min(0).max(100).default(100),
    daily_rate_cents: NonNegativeCentsSchema.default(0),
    included_miles_per_day: z.number().int().nonnegative().default(100),
    excess_mile_rate_cents: NonNegativeCentsSchema.default(50),
    fuel_full_tank_fee_cents: NonNegativeCentsSchema.default(8000),
    late_daily_fee_cents: NonNegativeCentsSchema.default(4500),
    insurance_policy_number: z.string().trim().max(80).nullable().optional(),
    insurance_expires_date: IsoCalendarDateSchema,
    registration_expires_date: IsoCalendarDateSchema,
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type CreateLoanerVehicleBody = z.infer<typeof CreateLoanerVehicleBodySchema>;

export const PatchLoanerVehicleBodySchema = z
  .object({
    color: z.string().trim().max(48).nullable().optional(),
    current_odometer: z.number().int().nonnegative().optional(),
    fuel_level_pct: z.number().int().min(0).max(100).optional(),
    daily_rate_cents: NonNegativeCentsSchema.optional(),
    included_miles_per_day: z.number().int().nonnegative().optional(),
    excess_mile_rate_cents: NonNegativeCentsSchema.optional(),
    fuel_full_tank_fee_cents: NonNegativeCentsSchema.optional(),
    late_daily_fee_cents: NonNegativeCentsSchema.optional(),
    insurance_policy_number: z.string().trim().max(80).nullable().optional(),
    insurance_expires_date: IsoCalendarDateSchema.optional(),
    registration_expires_date: IsoCalendarDateSchema.optional(),
    status: LoanerVehicleStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchLoanerVehicleBody = z.infer<typeof PatchLoanerVehicleBodySchema>;

export const LoanerVehicleDtoSchema = z
  .object({
    id: UuidSchema,
    unit_number: z.string(),
    year: z.number().int(),
    make: z.string(),
    model: z.string(),
    color: z.string().nullable(),
    vin: z.string().nullable(),
    license_plate: z.string(),
    plate_state: z.string().nullable(),
    current_odometer: z.number().int(),
    fuel_level_pct: z.number().int(),
    daily_rate_cents: NonNegativeCentsSchema,
    included_miles_per_day: z.number().int(),
    excess_mile_rate_cents: NonNegativeCentsSchema,
    fuel_full_tank_fee_cents: NonNegativeCentsSchema,
    late_daily_fee_cents: NonNegativeCentsSchema,
    insurance_policy_number: z.string().nullable(),
    insurance_expires_date: IsoCalendarDateSchema,
    registration_expires_date: IsoCalendarDateSchema,
    compliance_status: LoanerComplianceStatusSchema,
    insurance_days_remaining: z.number().int(),
    registration_days_remaining: z.number().int(),
    status: LoanerVehicleStatusSchema,
    active_agreement_id: UuidSchema.nullable(),
    active_agreement_number: z.string().nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type LoanerVehicleDto = z.infer<typeof LoanerVehicleDtoSchema>;

export const CreateLoanerAgreementBodySchema = z
  .object({
    loaner_vehicle_id: UuidSchema,
    ro_id: UuidSchema.nullable().optional(),
    customer_id: UuidSchema,
    driver_license_number: z.string().trim().min(3).max(64),
    driver_license_state: z.string().trim().min(2).max(16),
    driver_license_expires_date: IsoCalendarDateSchema,
    customer_insurance_carrier: z.string().trim().min(1).max(120),
    customer_insurance_policy_no: z.string().trim().min(1).max(80),
    customer_insurance_expires_date: IsoCalendarDateSchema,
    checked_out_at: IsoDateTimeSchema.optional(),
    due_back_at: IsoDateTimeSchema,
    odometer_out: z.number().int().nonnegative().optional(),
    fuel_out_pct: z.number().int().min(0).max(100).optional(),
    damage_notes_out: z.string().trim().max(1500).nullable().optional(),
    signature_svg: z
      .string()
      .min(1)
      .refine((svg) => validateAndSanitizeSignatureSvg(svg).ok, {
        message: 'UNSAFE_SVG_CONTENT: Invalid or unsafe signature SVG payload',
      })
      .nullable()
      .optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type CreateLoanerAgreementBody = z.infer<typeof CreateLoanerAgreementBodySchema>;

export const ReturnLoanerAgreementBodySchema = z
  .object({
    odometer_in: z.number().int().nonnegative(),
    fuel_in_pct: z.number().int().min(0).max(100),
    returned_at: IsoDateTimeSchema.optional(),
    damage_fee_cents: NonNegativeCentsSchema.optional().default(0),
    damage_notes_in: z.string().trim().max(1500).nullable().optional(),
    mark_maintenance: z.boolean().optional().default(false),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type ReturnLoanerAgreementBody = z.infer<typeof ReturnLoanerAgreementBodySchema>;

export const LoanerAgreementDtoSchema = z
  .object({
    id: UuidSchema,
    agreement_number: z.string(),
    loaner_vehicle_id: UuidSchema,
    unit_number: z.string(),
    vehicle_label: z.string(),
    ro_id: UuidSchema.nullable(),
    ro_number: z.number().int().positive().nullable(),
    customer_id: UuidSchema,
    customer_name: z.string(),
    driver_license_number: z.string(),
    driver_license_state: z.string(),
    driver_license_expires_date: IsoCalendarDateSchema,
    customer_insurance_carrier: z.string(),
    customer_insurance_policy_no: z.string(),
    customer_insurance_expires_date: IsoCalendarDateSchema,
    status: LoanerAgreementStatusSchema,
    checked_out_at: IsoDateTimeSchema,
    due_back_at: IsoDateTimeSchema,
    returned_at: IsoDateTimeSchema.nullable(),
    odometer_out: z.number().int(),
    odometer_in: z.number().int().nullable(),
    fuel_out_pct: z.number().int(),
    fuel_in_pct: z.number().int().nullable(),
    daily_rate_cents: NonNegativeCentsSchema,
    included_miles_per_day: z.number().int(),
    excess_mile_rate_cents: NonNegativeCentsSchema,
    fuel_full_tank_fee_cents: NonNegativeCentsSchema,
    late_daily_fee_cents: NonNegativeCentsSchema,
    rental_charge_cents: NonNegativeCentsSchema,
    excess_mileage_fee_cents: NonNegativeCentsSchema,
    fuel_fee_cents: NonNegativeCentsSchema,
    late_fee_cents: NonNegativeCentsSchema,
    damage_fee_cents: NonNegativeCentsSchema,
    total_charge_cents: NonNegativeCentsSchema,
    damage_notes_out: z.string().nullable(),
    damage_notes_in: z.string().nullable(),
    signature_svg: z.string().nullable(),
    signed_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type LoanerAgreementDto = z.infer<typeof LoanerAgreementDtoSchema>;

export const CreateShuttleRequestBodySchema = z
  .object({
    ro_id: UuidSchema.nullable().optional(),
    customer_id: UuidSchema.nullable().optional(),
    passenger_name: z.string().trim().min(1).max(160),
    passenger_phone: z.string().trim().min(7).max(32),
    direction: ShuttleDirectionSchema,
    pickup_address: z.string().trim().min(3).max(300),
    dropoff_address: z.string().trim().min(3).max(300),
    scheduled_window_start: IsoDateTimeSchema,
    scheduled_window_end: IsoDateTimeSchema,
    passenger_count: z.number().int().min(1).max(8).default(1),
    needs_child_seat: z.boolean().default(false),
    assigned_driver_user_id: UuidSchema.nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict()
  .refine(
    (data) => Date.parse(data.scheduled_window_end) >= Date.parse(data.scheduled_window_start),
    'scheduled_window_end must be on or after scheduled_window_start',
  );
export type CreateShuttleRequestBody = z.infer<typeof CreateShuttleRequestBodySchema>;

export const PatchShuttleRequestStatusBodySchema = z
  .object({
    status: ShuttleRequestStatusSchema,
    assigned_driver_user_id: UuidSchema.nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchShuttleRequestStatusBody = z.infer<typeof PatchShuttleRequestStatusBodySchema>;

export const ShuttleRequestDtoSchema = z
  .object({
    id: UuidSchema,
    ro_id: UuidSchema.nullable(),
    ro_number: z.number().int().positive().nullable(),
    customer_id: UuidSchema.nullable(),
    passenger_name: z.string(),
    passenger_phone: z.string(),
    direction: ShuttleDirectionSchema,
    pickup_address: z.string(),
    dropoff_address: z.string(),
    scheduled_window_start: IsoDateTimeSchema,
    scheduled_window_end: IsoDateTimeSchema,
    passenger_count: z.number().int(),
    needs_child_seat: z.boolean(),
    assigned_driver_user_id: UuidSchema.nullable(),
    assigned_driver_name: z.string().nullable(),
    status: ShuttleRequestStatusSchema,
    dispatched_at: IsoDateTimeSchema.nullable(),
    completed_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type ShuttleRequestDto = z.infer<typeof ShuttleRequestDtoSchema>;

export const KioskLoanersShuttleSummaryDtoSchema = z
  .object({
    waiting_keys_count: z.number().int().nonnegative(),
    checked_in_count: z.number().int().nonnegative(),
    available_loaners_count: z.number().int().nonnegative(),
    active_agreements_count: z.number().int().nonnegative(),
    compliance_alerts_count: z.number().int().nonnegative(),
    open_shuttle_count: z.number().int().nonnegative(),
  })
  .strict();
export type KioskLoanersShuttleSummaryDto = z.infer<typeof KioskLoanersShuttleSummaryDtoSchema>;


export const PublicKioskPhotoUploadResponseSchema = z
  .object({
    photo_id: UuidSchema,
    url_or_key: z.string().trim().min(1).max(500),
    mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    byte_size: z.number().int().positive().max(2_097_152),
  })
  .strict();
export type PublicKioskPhotoUploadResponse = z.infer<typeof PublicKioskPhotoUploadResponseSchema>;
