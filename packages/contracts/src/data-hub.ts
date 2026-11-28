import { z } from 'zod';
import { NonNegativeCentsSchema, UuidSchema } from './entities.js';
import {
  CommercialLaborProviderSchema,
  DeliveryMethodSchema,
  MaintenanceDueStatusSchema,
  NhtsaSyncRunStatusSchema,
  PartConditionSchema,
  PunchoutModeSchema,
  PunchoutSessionStatusSchema,
  UnifiedLaborSourceSchema,
  WholesalerProviderSchema,
  type MaintenanceDueStatus,
} from './enums.js';

/**
 * Strictly validates browser-safe http(s) URLs without embedded credentials
 * or cloud link-local/metadata SSRF targets.
 */
export const SafeHttpUrlSchema = z
  .string()
  .trim()
  .url()
  .refine(
    (raw) => {
      try {
        const u = new URL(raw);
        const host = u.hostname.toLowerCase();
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        if (u.username !== '' || u.password !== '') return false;
        if (
          host === '0.0.0.0' ||
          host === '169.254.169.254' ||
          host.startsWith('169.254.') ||
          host === 'metadata.google.internal'
        ) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    { message: 'URL must use http(s) without embedded credentials or link-local metadata hosts' },
  );

export const VehicleServiceSpecRecordSchema = z.object({
  id: UuidSchema,
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  make: z.string(),
  model: z.string(),
  engine: z.string().nullable(),
  oil_viscosity: z.string().nullable(),
  oil_capacity_quarts: z.string().nullable(),
  oil_filter_part: z.string().nullable(),
  drain_plug_torque_ft_lb: z.number().int().nullable(),
  lug_nut_torque_ft_lb: z.number().int().nullable(),
  tire_psi_front: z.number().int().nullable(),
  tire_psi_rear: z.number().int().nullable(),
  coolant_spec: z.string().nullable(),
  transmission_fluid_spec: z.string().nullable(),
  brake_fluid_spec: z.string().nullable(),
  fuel_type: z.string().nullable(),
  spark_plug_gap_in: z.string().nullable(),
  battery_bci_group: z.string().nullable(),
  notes: z.string().nullable(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type VehicleServiceSpecRecord = z.infer<typeof VehicleServiceSpecRecordSchema>;

export const MaintenanceIntervalRecordSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  make: z.string(),
  model: z.string(),
  engine: z.string().nullable(),
  fuel_type: z.string().nullable(),
  service_code: z.string(),
  title: z.string(),
  category: z.string(),
  interval_miles: z.number().int().positive().nullable(),
  interval_months: z.number().int().positive().nullable(),
  is_severe_duty: z.boolean(),
  notes: z.string().nullable(),
});
export type MaintenanceIntervalRecord = z.infer<typeof MaintenanceIntervalRecordSchema>;

export const EvaluatedMaintenanceItemSchema = MaintenanceIntervalRecordSchema.extend({
  due_status: MaintenanceDueStatusSchema,
  next_due_miles: z.number().int().nonnegative().nullable(),
  miles_until_due: z.number().int().nullable(),
  overdue_miles: z.number().int().nonnegative(),
  reason: z.string(),
});
export type EvaluatedMaintenanceItem = z.infer<typeof EvaluatedMaintenanceItemSchema>;

export interface MaintenanceIntervalInput {
  id: string;
  shop_id: string | null;
  year_from: number | null;
  year_to: number | null;
  make: string;
  model: string;
  engine: string | null;
  fuel_type: string | null;
  service_code: string;
  title: string;
  category: string;
  interval_miles: number | null;
  interval_months: number | null;
  is_severe_duty: boolean;
  notes: string | null;
  last_service_miles?: number | null;
  last_service_months_ago?: number | null;
}

export interface EvaluateMaintenanceOptions {
  upcomingWindowMiles?: number;
  upcomingWindowMonths?: number;
  monthsSinceLastService?: number | null;
}

const DUE_PRIORITY: Record<MaintenanceDueStatus, number> = {
  DUE_NOW: 0,
  UPCOMING: 1,
  OK: 2,
};

/**
 * Pure deterministic maintenance interval evaluator comparing current vehicle odometer/age
 * against mileage/month service intervals.
 */
export function evaluateMaintenanceIntervals(
  mileage: number | null | undefined,
  intervals: readonly MaintenanceIntervalInput[],
  options?: EvaluateMaintenanceOptions,
): EvaluatedMaintenanceItem[] {
  const hasValidMileage = mileage !== null && mileage !== undefined && Number.isFinite(mileage) && mileage >= 0;
  const odo = hasValidMileage ? Math.trunc(mileage!) : null;
  const upcomingMiles = Math.max(0, Math.trunc(options?.upcomingWindowMiles ?? 3000));
  const upcomingMonths = Math.max(0, Math.trunc(options?.upcomingWindowMonths ?? 2));

  const results: EvaluatedMaintenanceItem[] = intervals.map((interval) => {
    const base = {
      id: interval.id,
      shop_id: interval.shop_id,
      year_from: interval.year_from,
      year_to: interval.year_to,
      make: interval.make,
      model: interval.model,
      engine: interval.engine,
      fuel_type: interval.fuel_type,
      service_code: interval.service_code,
      title: interval.title,
      category: interval.category,
      interval_miles: interval.interval_miles,
      interval_months: interval.interval_months,
      is_severe_duty: interval.is_severe_duty,
      notes: interval.notes,
    };

    if (odo === null) {
      return {
        ...base,
        due_status: 'OK' as MaintenanceDueStatus,
        next_due_miles: interval.interval_miles,
        miles_until_due: interval.interval_miles,
        overdue_miles: 0,
        reason: 'Enter current odometer reading to calculate service window',
      };
    }

    let dueStatus: MaintenanceDueStatus = 'OK';
    let nextDueMiles: number | null = null;
    let milesUntilDue: number | null = null;
    let overdueMiles = 0;
    const reasonParts: string[] = [];

    if (interval.interval_miles !== null && interval.interval_miles > 0) {
      const step = interval.interval_miles;
      if (interval.last_service_miles != null && Number.isFinite(interval.last_service_miles)) {
        const lastMiles = Math.trunc(interval.last_service_miles);
        const elapsed = Math.max(0, odo - lastMiles);
        nextDueMiles = lastMiles + step;
        if (elapsed >= step) {
          dueStatus = 'DUE_NOW';
          overdueMiles = elapsed - step;
          milesUntilDue = 0;
          reasonParts.push(
            overdueMiles > 0
              ? `${overdueMiles.toLocaleString('en-US')} mi past ${step.toLocaleString('en-US')} mi interval`
              : `Reached ${step.toLocaleString('en-US')} mi interval since last service`,
          );
        } else if (step - elapsed <= upcomingMiles) {
          dueStatus = 'UPCOMING';
          milesUntilDue = step - elapsed;
          reasonParts.push(`Due in ${milesUntilDue.toLocaleString('en-US')} mi`);
        } else {
          dueStatus = 'OK';
          milesUntilDue = step - elapsed;
          reasonParts.push(`${milesUntilDue.toLocaleString('en-US')} mi remaining`);
        }
      } else {
        const dueGraceWindow = Math.max(500, Math.min(5000, Math.round(step * 0.15)));
        const remainder = odo % step;
        if (odo >= step && remainder <= dueGraceWindow) {
          dueStatus = 'DUE_NOW';
          overdueMiles = remainder;
          nextDueMiles = odo - remainder;
          milesUntilDue = 0;
          reasonParts.push(
            overdueMiles > 0
              ? `Within ${step.toLocaleString('en-US')} mi milestone (+${overdueMiles.toLocaleString('en-US')} mi)`
              : `At ${nextDueMiles.toLocaleString('en-US')} mi service milestone`,
          );
        } else {
          nextDueMiles = odo < step ? step : (Math.floor(odo / step) + 1) * step;
          milesUntilDue = nextDueMiles - odo;
          dueStatus = milesUntilDue <= upcomingMiles ? 'UPCOMING' : 'OK';
          reasonParts.push(
            dueStatus === 'UPCOMING'
              ? `Upcoming at ${nextDueMiles.toLocaleString('en-US')} mi (${milesUntilDue.toLocaleString('en-US')} mi away)`
              : `Next at ${nextDueMiles.toLocaleString('en-US')} mi`,
          );
        }
      }
    }

    if (interval.interval_months !== null && interval.interval_months > 0) {
      const monthsElapsed = interval.last_service_months_ago ?? options?.monthsSinceLastService ?? null;
      if (monthsElapsed !== null && Number.isFinite(monthsElapsed)) {
        if (monthsElapsed >= interval.interval_months) {
          dueStatus = 'DUE_NOW';
          reasonParts.push(`${monthsElapsed} mo elapsed (>= ${interval.interval_months} mo interval)`);
        } else if (interval.interval_months - monthsElapsed <= upcomingMonths && dueStatus === 'OK') {
          dueStatus = 'UPCOMING';
          reasonParts.push(`Due within ${interval.interval_months - monthsElapsed} mo`);
        }
      } else if (reasonParts.length === 0) {
        reasonParts.push(`Every ${interval.interval_months} months`);
      }
    }

    return {
      ...base,
      due_status: dueStatus,
      next_due_miles: nextDueMiles,
      miles_until_due: milesUntilDue,
      overdue_miles: overdueMiles,
      reason: reasonParts.join('; '),
    };
  });

  results.sort((a, b) => {
    const prioDiff = DUE_PRIORITY[a.due_status] - DUE_PRIORITY[b.due_status];
    if (prioDiff !== 0) return prioDiff;
    const aMiles = a.miles_until_due ?? Number.MAX_SAFE_INTEGER;
    const bMiles = b.miles_until_due ?? Number.MAX_SAFE_INTEGER;
    if (aMiles !== bMiles) return aMiles - bMiles;
    return a.service_code.localeCompare(b.service_code);
  });

  return results;
}

export const NhtsaTsbRecordSchema = z.object({
  id: UuidSchema,
  tsb_id: z.string(),
  nhtsa_id: z.string().nullable(),
  document_id: z.string().nullable(),
  make: z.string(),
  model: z.string(),
  model_year: z.number().int().nullable(),
  component: z.string().nullable(),
  summary: z.string(),
  issue_date: z.string().nullable(),
  mfr_comm_type: z.string().nullable(),
  source_url: z.string().nullable(),
});
export type NhtsaTsbRecordDto = z.infer<typeof NhtsaTsbRecordSchema>;

export const NhtsaRecallRecordSchema = z.object({
  id: UuidSchema.optional(),
  make: z.string(),
  model: z.string(),
  model_year: z.number().int(),
  campaign_number: z.string(),
  component: z.string(),
  summary: z.string(),
  consequence: z.string().nullable().optional(),
  remedy: z.string().nullable().optional(),
  report_received_date: z.string().nullable().optional(),
  park_it: z.boolean(),
  park_outside: z.boolean(),
  fetched_at: z.string().optional(),
});
export type NhtsaRecallRecordDto = z.infer<typeof NhtsaRecallRecordSchema>;

export const NhtsaSyncRunSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  feed_url: z.string(),
  status: NhtsaSyncRunStatusSchema,
  total_lines_read: z.number().int().nonnegative(),
  parsed_count: z.number().int().nonnegative(),
  upserted_count: z.number().int().nonnegative(),
  skipped_malformed_count: z.number().int().nonnegative(),
  error_message: z.string().nullable(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
});
export type NhtsaSyncRunDto = z.infer<typeof NhtsaSyncRunSchema>;

export const TriggerNhtsaSyncBodySchema = z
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
        { message: 'feed_url must be an https://static.nhtsa.gov/odi/ffdd/... public-domain NHTSA feed' },
      )
      .optional(),
    max_records: z.number().int().min(1).max(50000).optional().default(5000),
    make: z.string().trim().max(80).optional(),
    model: z.string().trim().max(120).optional(),
    year: z.number().int().min(1950).max(2100).optional(),
    sync_recalls: z.boolean().optional().default(false),
  })
  .strict();
export type TriggerNhtsaSyncBody = z.infer<typeof TriggerNhtsaSyncBodySchema>;

export const UnifiedLaborEntrySchema = z.object({
  id: z.string(),
  source: UnifiedLaborSourceSchema,
  source_label: z.string(),
  provider_id: z.string().nullable(),
  operation_code: z.string().nullable(),
  title: z.string(),
  category: z.string().nullable(),
  labor_hours: z.number().nonnegative(),
  p50_hours: z.number().nonnegative().nullable().optional(),
  p75_hours: z.number().nonnegative().nullable().optional(),
  billed_median_hours: z.number().nonnegative().nullable().optional(),
  sample_count: z.number().int().nonnegative().optional(),
  underbilled_warning: z.boolean().optional(),
  notes: z.string().nullable(),
  is_commercial: z.boolean(),
});
export type UnifiedLaborEntry = z.infer<typeof UnifiedLaborEntrySchema>;

export const CommercialProviderStatusSchema = z.object({
  provider: CommercialLaborProviderSchema,
  name: z.string(),
  configured: z.boolean(),
  masked_preview: z.string().nullable(),
  error: z.string().optional(),
});
export type CommercialProviderStatus = z.infer<typeof CommercialProviderStatusSchema>;

export const UnifiedLaborSearchResponseSchema = z.object({
  vehicle: z.object({
    year: z.number().int().nullable(),
    make: z.string().nullable(),
    model: z.string().nullable(),
    engine: z.string().nullable(),
    vin: z.string().nullable(),
  }),
  keyword: z.string(),
  entries: z.array(UnifiedLaborEntrySchema),
  provider_statuses: z.array(CommercialProviderStatusSchema),
});
export type UnifiedLaborSearchResponse = z.infer<typeof UnifiedLaborSearchResponseSchema>;

export const VehicleDossierResponseSchema = z.object({
  vehicle: z.object({
    id: UuidSchema.nullable(),
    year: z.number().int().nullable(),
    make: z.string().nullable(),
    model: z.string().nullable(),
    engine: z.string().nullable(),
    fuel_type: z.string().nullable(),
    vin: z.string().nullable(),
    mileage: z.number().int().nonnegative().nullable(),
  }),
  specs: VehicleServiceSpecRecordSchema.nullable(),
  spec_candidates: z.array(VehicleServiceSpecRecordSchema),
  maintenance_intervals: z.array(EvaluatedMaintenanceItemSchema),
  recalls: z.array(NhtsaRecallRecordSchema),
  vin_specific_recall_verified: z.literal(false),
  recalls_cache_hit: z.boolean(),
  recalls_degraded: z.boolean(),
  tsbs: z.array(NhtsaTsbRecordSchema),
  complaint_clusters: z.array(z.record(z.string(), z.unknown())),
  playbooks: z.array(z.record(z.string(), z.unknown())),
  canned_jobs: z.array(z.record(z.string(), z.unknown())),
  historical_labor: z.array(UnifiedLaborEntrySchema),
  external_repair_links: z.array(
    z.object({
      provider: z.string(),
      label: z.string(),
      url: z.string().url(),
      requiresShopSubscription: z.literal(true),
      isScrapingOrProxy: z.literal(false),
    }),
  ),
});
export type VehicleDossierResponse = z.infer<typeof VehicleDossierResponseSchema>;

export const CreateWholesalerPunchoutBodySchema = z
  .object({
    provider: WholesalerProviderSchema,
    mode: PunchoutModeSchema.optional().default('LIVE'),
    ro_id: UuidSchema.nullable().optional(),
    job_id: UuidSchema.nullable().optional(),
    vin: z.string().trim().max(17).nullable().optional(),
    year: z.number().int().min(1950).max(2100).nullable().optional(),
    make: z.string().trim().max(80).nullable().optional(),
    model: z.string().trim().max(120).nullable().optional(),
    callback_url: SafeHttpUrlSchema.optional(),
  })
  .strict();
export type CreateWholesalerPunchoutBody = z.infer<typeof CreateWholesalerPunchoutBodySchema>;

export const WholesalerCartItemInputSchema = z
  .object({
    sku: z.string().trim().min(1).max(80),
    part_number: z.string().trim().max(80).nullable().optional(),
    brand: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().min(1).max(300),
    part_condition: PartConditionSchema.optional().default('NEW'),
    qty: z.number().finite().positive().max(1000),
    unit_cost_cents: NonNegativeCentsSchema,
    core_cost_cents: NonNegativeCentsSchema.optional().default(0),
    list_price_cents: NonNegativeCentsSchema.nullable().optional(),
    bin_location: z.string().trim().max(80).nullable().optional(),
  })
  .strict();
export type WholesalerCartItemInput = z.infer<typeof WholesalerCartItemInputSchema>;

export const ImportWholesalerCartBodySchema = z
  .object({
    ro_id: UuidSchema.nullable().optional(),
    job_id: UuidSchema.nullable().optional(),
    vendor_id: UuidSchema.nullable().optional(),
    supplier_branch_id: UuidSchema.nullable().optional(),
    delivery_method: DeliveryMethodSchema.optional().default('HOTSHOT_VAN'),
    auto_submit_po: z.boolean().optional().default(true),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
    items: z.array(WholesalerCartItemInputSchema).min(1).max(100),
  })
  .strict();
export type ImportWholesalerCartBody = z.infer<typeof ImportWholesalerCartBodySchema>;

export const WholesalerPunchoutSessionSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema.nullable(),
  job_id: UuidSchema.nullable(),
  provider: WholesalerProviderSchema,
  mode: PunchoutModeSchema,
  status: PunchoutSessionStatusSchema,
  session_token: z.string(),
  launch_url: z.string().nullable(),
  callback_url: z.string().nullable(),
  vin: z.string().nullable(),
  year: z.number().int().nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  cart_items_jsonb: z.array(z.record(z.string(), z.unknown())),
  imported_po_id: UuidSchema.nullable(),
  idempotency_key: z.string().nullable(),
  created_by_user_id: UuidSchema.nullable(),
  imported_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type WholesalerPunchoutSessionDto = z.infer<typeof WholesalerPunchoutSessionSchema>;

export const ImportWholesalerCartResponseSchema = z.object({
  idempotent_replay: z.boolean().optional(),
  session: WholesalerPunchoutSessionSchema,
  purchase_order: z.record(z.string(), z.unknown()),
  imported_lines: z.array(z.record(z.string(), z.unknown())),
  ro_updated: z.boolean(),
});
export type ImportWholesalerCartResponse = z.infer<typeof ImportWholesalerCartResponseSchema>;

export const WholesalerCommissionLedgerRowSchema = z.object({
  po_id: UuidSchema,
  po_number: z.string(),
  po_source: z.string(),
  is_sandbox: z.boolean(),
  status: z.string(),
  vendor_name: z.string(),
  branch_name: z.string().nullable(),
  ro_id: UuidSchema.nullable(),
  parts_subtotal_cents: NonNegativeCentsSchema,
  core_total_cents: NonNegativeCentsSchema,
  marketplace_commission_bps: z.number().int().nonnegative(),
  estimated_marketplace_fee_cents: NonNegativeCentsSchema,
  ordered_at: z.string().nullable(),
  created_at: z.string(),
});
export type WholesalerCommissionLedgerRow = z.infer<typeof WholesalerCommissionLedgerRowSchema>;

export const WholesalerCommissionLedgerSummarySchema = z.object({
  live_parts_spend_cents: NonNegativeCentsSchema,
  live_estimated_fee_cents: NonNegativeCentsSchema,
  sandbox_parts_spend_cents: NonNegativeCentsSchema,
  sandbox_estimated_fee_cents: NonNegativeCentsSchema,
  total_po_count: z.number().int().nonnegative(),
});
export type WholesalerCommissionLedgerSummary = z.infer<
  typeof WholesalerCommissionLedgerSummarySchema
>;

export const WholesalerCommissionLedgerResponseSchema = z.object({
  rows: z.array(WholesalerCommissionLedgerRowSchema),
  summary: WholesalerCommissionLedgerSummarySchema,
});
export type WholesalerCommissionLedgerResponse = z.infer<
  typeof WholesalerCommissionLedgerResponseSchema
>;
