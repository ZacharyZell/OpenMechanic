import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import {
  AccountingSyncEntityTypeSchema,
  AccountingSyncModeSchema,
  AccountingSyncStatusSchema,
  InventoryCategorySchema,
  InventoryMovementTypeSchema,
  InventoryPartConditionSchema,
  SmsDeliveryStatusSchema,
  TirePositionSchema,
  TireRegistrationStatusSchema,
  TpmsRelearnModeSchema,
} from './enums.js';

// ============================================================================
// 49 CFR § 574.5 DOT Tire Identification Number (TIN) Helpers & Schemas
// ============================================================================

export const DOT_TIN_REGEX = /^[A-Z0-9]{4,9}(0[1-9]|[1-4][0-9]|5[0-3])[0-9]{2}$/;

export interface ParsedDotTin {
  normalizedTin: string;
  plantCode: string;
  dateCodeWwYy: string;
  manufacturedWeek: number;
  manufacturedYear: number;
  ageYears: number;
  isAgedWarning: boolean;
}

/**
 * Normalizes a raw DOT TIN by trimming, uppercasing, removing whitespace/hyphens,
 * and stripping an optional leading "DOT" prefix.
 */
export function normalizeDotTin(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.startsWith('DOT') && cleaned.length >= 11) {
    return cleaned.slice(3);
  }
  return cleaned;
}

/**
 * Parses and validates a 49 CFR § 574.5 tire DOT TIN (8-13 alphanumeric chars ending in WWYY,
 * 01 <= WW <= 53) and computes tire age + 6-year safety advisory flag.
 */
export function parseDotTin(raw: string, referenceDate: Date = new Date()): ParsedDotTin | null {
  const normalizedTin = normalizeDotTin(raw);
  if (!DOT_TIN_REGEX.test(normalizedTin)) {
    return null;
  }

  const dateCodeWwYy = normalizedTin.slice(-4);
  const plantCode = normalizedTin.slice(0, normalizedTin.length - 4);
  const manufacturedWeek = Number.parseInt(dateCodeWwYy.slice(0, 2), 10);
  const yy = Number.parseInt(dateCodeWwYy.slice(2, 4), 10);
  const manufacturedYear = 2000 + yy;

  if (manufacturedWeek < 1 || manufacturedWeek > 53) {
    return null;
  }

  // Approximate tire manufacturing date from year + ISO week index (0-based * 7 days)
  const jan1Ms = Date.UTC(manufacturedYear, 0, 1);
  const mfgMs = jan1Ms + (manufacturedWeek - 1) * 7 * 86_400_000;
  const ageYears = Math.max(0, (referenceDate.getTime() - mfgMs) / (365.2425 * 86_400_000));

  return {
    normalizedTin,
    plantCode,
    dateCodeWwYy,
    manufacturedWeek,
    manufacturedYear,
    ageYears: Number(ageYears.toFixed(2)),
    isAgedWarning: ageYears >= 6,
  };
}

export const DotTinSchema = z
  .string()
  .trim()
  .transform((val) => normalizeDotTin(val))
  .refine((val) => DOT_TIN_REGEX.test(val), {
    message: 'Invalid 49 CFR § 574.5 DOT TIN (expected 8-13 alphanumeric chars ending in WWYY)',
  });

export const CreateTireDotRegistrationBodySchema = z
  .object({
    vehicle_id: UuidSchema,
    ro_id: UuidSchema.nullable().optional(),
    inventory_item_id: UuidSchema.nullable().optional(),
    position: TirePositionSchema,
    dot_tin: DotTinSchema,
    tire_brand: z.string().trim().max(100).nullable().optional(),
    tire_model: z.string().trim().max(120).nullable().optional(),
    tire_size: z.string().trim().max(60).nullable().optional(),
    tread_depth_32nds: z.number().min(0).max(32).nullable().optional(),
    mounted_odometer: z.number().int().nonnegative().nullable().optional(),
    road_hazard_enrolled: z.boolean().optional().default(false),
    road_hazard_expires_at: IsoDateTimeSchema.nullable().optional(),
    road_hazard_max_miles: z.number().int().positive().nullable().optional(),
    tpms_sensor_id: z.string().trim().max(80).nullable().optional(),
    tpms_relearn_mode: TpmsRelearnModeSchema.optional().default('OBD_TOOL'),
    tpms_reset_notes: z.string().trim().max(500).nullable().optional(),
    registration_status: TireRegistrationStatusSchema.optional().default('REGISTERED'),
  })
  .strict();
export type CreateTireDotRegistrationBody = z.infer<typeof CreateTireDotRegistrationBodySchema>;

export const PatchTireDotRegistrationBodySchema = z
  .object({
    tread_depth_32nds: z.number().min(0).max(32).nullable().optional(),
    road_hazard_enrolled: z.boolean().optional(),
    road_hazard_expires_at: IsoDateTimeSchema.nullable().optional(),
    road_hazard_max_miles: z.number().int().positive().nullable().optional(),
    tpms_sensor_id: z.string().trim().max(80).nullable().optional(),
    tpms_relearn_mode: TpmsRelearnModeSchema.optional(),
    tpms_reset_notes: z.string().trim().max(500).nullable().optional(),
    registration_status: TireRegistrationStatusSchema.optional(),
  })
  .strict();
export type PatchTireDotRegistrationBody = z.infer<typeof PatchTireDotRegistrationBodySchema>;

export const TireDotRegistrationDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  vehicle_id: UuidSchema,
  ro_id: UuidSchema.nullable(),
  inventory_item_id: UuidSchema.nullable(),
  position: TirePositionSchema,
  dot_tin: z.string(),
  plant_code: z.string(),
  date_code_wwyy: z.string().length(4),
  manufactured_week: z.number().int().min(1).max(53),
  manufactured_year: z.number().int().min(2000).max(2099),
  tire_brand: z.string().nullable(),
  tire_model: z.string().nullable(),
  tire_size: z.string().nullable(),
  tread_depth_32nds: z.string().nullable(),
  mounted_odometer: z.number().int().nullable(),
  road_hazard_enrolled: z.boolean(),
  road_hazard_expires_at: z.string().nullable(),
  road_hazard_max_miles: z.number().int().nullable(),
  tpms_sensor_id: z.string().nullable(),
  tpms_relearn_mode: TpmsRelearnModeSchema,
  tpms_reset_notes: z.string().nullable(),
  registration_status: TireRegistrationStatusSchema,
  tire_age_years: z.number().nonnegative().optional(),
  is_aged_warning: z.boolean().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type TireDotRegistrationDto = z.infer<typeof TireDotRegistrationDtoSchema>;

// ============================================================================
// Parts Stockroom Inventory & Cycle Count Schemas
// ============================================================================

export const UpsertInventoryItemBodySchema = z
  .object({
    sku: z.string().trim().min(1).max(80),
    brand: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().min(1).max(300),
    bin_location: z.string().trim().max(60).nullable().optional(),
    qty_on_hand: z.number().finite().nonnegative().optional().default(0),
    reorder_point: z.number().finite().nonnegative().optional().default(0),
    avg_cost_cents: NonNegativeCentsSchema.optional().default(0),
    default_retail_cents: NonNegativeCentsSchema.optional().default(0),
    default_core_cents: NonNegativeCentsSchema.optional().default(0),
    is_consumable_supply: z.boolean().optional().default(false),
    category: InventoryCategorySchema.optional().default('PART'),
    part_condition: InventoryPartConditionSchema.optional().default('NEW_AFTERMARKET'),
    tire_size: z.string().trim().max(60).nullable().optional(),
    is_tire: z.boolean().optional().default(false),
    preferred_vendor_id: UuidSchema.nullable().optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();
export type UpsertInventoryItemBody = z.infer<typeof UpsertInventoryItemBodySchema>;

export const AdjustInventoryBodySchema = z
  .object({
    qty_delta: z
      .number()
      .finite()
      .refine((v) => v !== 0, { message: 'qty_delta must be non-zero' }),
    reason: z.string().trim().min(1).max(300),
    bin_location: z.string().trim().max(60).nullable().optional(),
    unit_cost_cents: NonNegativeCentsSchema.optional(),
  })
  .strict();
export type AdjustInventoryBody = z.infer<typeof AdjustInventoryBodySchema>;

export const CycleCountLineSchema = z
  .object({
    inventory_item_id: UuidSchema,
    counted_qty: z.number().finite().nonnegative(),
    notes: z.string().trim().max(300).optional(),
  })
  .strict();
export type CycleCountLine = z.infer<typeof CycleCountLineSchema>;

export const CommitCycleCountBodySchema = z
  .object({
    counts: z.array(CycleCountLineSchema).min(1).max(200),
    reason: z.string().trim().max(300).optional(),
  })
  .strict();
export type CommitCycleCountBody = z.infer<typeof CommitCycleCountBodySchema>;

export const InventoryMovementDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  inventory_item_id: UuidSchema,
  sku: z.string().optional(),
  description: z.string().optional(),
  ro_id: UuidSchema.nullable(),
  ro_line_item_id: UuidSchema.nullable(),
  po_id: UuidSchema.nullable(),
  movement_type: InventoryMovementTypeSchema,
  qty_delta: z.string(),
  qty_after: z.string(),
  reserved_after: z.string(),
  unit_cost_cents: NonNegativeCentsSchema,
  value_delta_cents: z.number().int(),
  bin_location: z.string().nullable(),
  reason: z.string().nullable(),
  created_by_user_id: UuidSchema.nullable(),
  created_at: z.string(),
});
export type InventoryMovementDto = z.infer<typeof InventoryMovementDtoSchema>;

// ============================================================================
// QBO Two-Way Sync & Stripe Terminal Schemas
// ============================================================================

export const QboSyncBodySchema = z
  .object({
    mode: AccountingSyncModeSchema.optional().default('LIVE'),
    entity_types: z.array(AccountingSyncEntityTypeSchema).optional(),
    invoice_ids: z.array(UuidSchema).optional(),
    payment_ids: z.array(UuidSchema).optional(),
    po_ids: z.array(UuidSchema).optional(),
    limit: z.number().int().min(1).max(100).optional().default(25),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type QboSyncBody = z.infer<typeof QboSyncBodySchema>;

export const QboPullBodySchema = z
  .object({
    mode: AccountingSyncModeSchema.optional().default('LIVE'),
    since_iso: z.string().trim().min(10).optional(),
  })
  .strict();
export type QboPullBody = z.infer<typeof QboPullBodySchema>;

export const AccountingSyncRecordDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  provider: z.literal('quickbooks'),
  entity_type: AccountingSyncEntityTypeSchema,
  local_entity_id: UuidSchema,
  external_id: z.string().nullable(),
  sync_token: z.string().nullable(),
  mode: AccountingSyncModeSchema,
  status: AccountingSyncStatusSchema,
  payload_sha256: z.string(),
  last_error: z.string().nullable(),
  synced_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type AccountingSyncRecordDto = z.infer<typeof AccountingSyncRecordDtoSchema>;

export const TerminalConnectionTokenBodySchema = z
  .object({
    mode: AccountingSyncModeSchema.optional().default('LIVE'),
    location_id: z.string().trim().max(120).optional(),
  })
  .strict();
export type TerminalConnectionTokenBody = z.infer<typeof TerminalConnectionTokenBodySchema>;

export const CreateTerminalPaymentIntentBodySchema = z
  .object({
    amount_cents: z.number().int().positive(),
    tip_cents: NonNegativeCentsSchema.optional().default(0),
    mode: AccountingSyncModeSchema.optional().default('LIVE'),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type CreateTerminalPaymentIntentBody = z.infer<typeof CreateTerminalPaymentIntentBodySchema>;

export const CollectTerminalPaymentBodySchema = z
  .object({
    payment_intent_id: z.string().trim().min(1).max(120),
    mode: AccountingSyncModeSchema.optional().default('LIVE'),
    card_last4: z.string().regex(/^\d{4}$/).optional(),
    auth_code: z.string().trim().max(32).optional(),
    tip_cents: NonNegativeCentsSchema.optional().default(0),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type CollectTerminalPaymentBody = z.infer<typeof CollectTerminalPaymentBodySchema>;

// ============================================================================
// 2-Way SMS Inbox & Scheduled NHTSA Sync Schemas
// ============================================================================

export const InboxThreadDtoSchema = z.object({
  customer_id: UuidSchema,
  customer_name: z.string(),
  phone_e164: z.string().nullable(),
  sms_opt_in: z.boolean(),
  sms_opt_out: z.boolean(),
  sms_opted_out_at: z.string().nullable(),
  unread_count: z.number().int().nonnegative(),
  last_message_body: z.string(),
  last_message_direction: z.enum(['INBOUND', 'OUTBOUND']),
  last_message_at: z.string(),
  latest_ro_id: UuidSchema.nullable(),
  latest_ro_number: z.number().int().nullable(),
  delivery_status: SmsDeliveryStatusSchema.optional(),
});
export type InboxThreadDto = z.infer<typeof InboxThreadDtoSchema>;

export const SendInboxMessageBodySchema = z
  .object({
    body: z.string().trim().min(1).max(1600),
    ro_id: UuidSchema.nullable().optional(),
    channel: z.enum(['SMS', 'CALL_NOTE', 'EMAIL', 'PORTAL']).optional().default('SMS'),
    mode: z.enum(['AUTO', 'LIVE', 'SANDBOX']).optional().default('AUTO'),
  })
  .strict();
export type SendInboxMessageBody = z.infer<typeof SendInboxMessageBodySchema>;

export const UpsertNhtsaSyncScheduleBodySchema = z
  .object({
    feed_url: z
      .string()
      .trim()
      .url()
      .refine(
        (raw) => {
          try {
            const u = new URL(raw);
            return (
              u.protocol === 'https:' &&
              u.hostname.toLowerCase() === 'static.nhtsa.gov' &&
              (u.port === '' || u.port === '443') &&
              u.username === '' &&
              u.password === '' &&
              u.pathname.startsWith('/odi/ffdd/')
            );
          } catch {
            return false;
          }
        },
        {
          message:
            'feed_url must be an https://static.nhtsa.gov/odi/ffdd/... public-domain NHTSA feed',
        },
      ),
    interval_minutes: z.number().int().min(60).max(43200),
    is_enabled: z.boolean(),
  })
  .strict();
export type UpsertNhtsaSyncScheduleBody = z.infer<typeof UpsertNhtsaSyncScheduleBodySchema>;
