import { z } from 'zod';
import { ShopAmenitySchema } from './drivers.js';
import { UuidSchema } from './entities.js';
import { RoleCodeSchema, type RoleCode } from './enums.js';
import {
  OnboardingMetadataSchema,
  OnboardingStepIdValues,
  OnboardingStepStatusSchema,
} from './v116.js';

// ============================================================================
// V1.17 Universal Role-Based & Public Driver Onboarding Contracts
// ============================================================================

export const OwnerManagerStepIdValues = OnboardingStepIdValues;
export const OwnerManagerStepIdSchema = z.enum(OwnerManagerStepIdValues);
export type OwnerManagerStepId = z.infer<typeof OwnerManagerStepIdSchema>;

export const ServiceAdvisorStepIdValues = [
  'advisor_desk_setup',
  'advisor_intake_vin',
  'advisor_estimates_bar',
  'advisor_comms_approvals',
  'advisor_ready',
] as const;
export const ServiceAdvisorStepIdSchema = z.enum(ServiceAdvisorStepIdValues);
export type ServiceAdvisorStepId = z.infer<typeof ServiceAdvisorStepIdSchema>;

export const PartsManagerStepIdValues = [
  'parts_catalog_bins',
  'parts_vendors_punchout',
  'parts_po_receiving',
  'parts_cores_returns',
  'parts_ready',
] as const;
export const PartsManagerStepIdSchema = z.enum(PartsManagerStepIdValues);
export type PartsManagerStepId = z.infer<typeof PartsManagerStepIdSchema>;

export const BookkeeperStepIdValues = [
  'bookkeeper_tax_tenders',
  'bookkeeper_qbo_status',
  'bookkeeper_exports',
  'bookkeeper_reports',
  'bookkeeper_ready',
] as const;
export const BookkeeperStepIdSchema = z.enum(BookkeeperStepIdValues);
export type BookkeeperStepId = z.infer<typeof BookkeeperStepIdSchema>;

export const TechStepIdValues = [
  'tech_bay_queue',
  'tech_dvi_offline',
  'tech_vin_camera',
  'tech_repair_info',
  'tech_ready',
] as const;
export const TechStepIdSchema = z.enum(TechStepIdValues);
export type TechStepId = z.infer<typeof TechStepIdSchema>;

export const RoleOnboardingStepIdValues = [
  ...OwnerManagerStepIdValues,
  ...ServiceAdvisorStepIdValues,
  ...PartsManagerStepIdValues,
  ...BookkeeperStepIdValues,
  ...TechStepIdValues,
] as const;
export const RoleOnboardingStepIdSchema = z.enum(RoleOnboardingStepIdValues);
export type RoleOnboardingStepId = z.infer<typeof RoleOnboardingStepIdSchema>;

export const ROLE_ONBOARDING_STEPS_BY_ROLE: Record<RoleCode, readonly RoleOnboardingStepId[]> = {
  OWNER: OwnerManagerStepIdValues,
  MANAGER: OwnerManagerStepIdValues,
  SERVICE_ADVISOR: ServiceAdvisorStepIdValues,
  PARTS_MANAGER: PartsManagerStepIdValues,
  BOOKKEEPER: BookkeeperStepIdValues,
  TECH: TechStepIdValues,
};

export function isStepValidForRole(roleCode: RoleCode, stepId: RoleOnboardingStepId): boolean {
  return (ROLE_ONBOARDING_STEPS_BY_ROLE[roleCode] as readonly string[]).includes(stepId);
}

export const RoleOnboardingStepSummarySchema = z.object({
  step_id: RoleOnboardingStepIdSchema,
  title: z.string(),
  description: z.string(),
  estimated_seconds: z.number().int().positive(),
  required: z.boolean(),
  status: OnboardingStepStatusSchema,
  auto_detected: z.boolean(),
  auto_signals: z.array(z.string()),
  manually_completed: z.boolean(),
  skipped: z.boolean(),
});
export type RoleOnboardingStepSummary = z.infer<typeof RoleOnboardingStepSummarySchema>;

// ============================================================================
// Role-Specific Live Signals (Strict Cost/Secret Isolation for TECH)
// ============================================================================

export const OwnerManagerRoleSignalsSchema = z
  .object({
    role_code: z.enum(['OWNER', 'MANAGER']),
    shop_configured: z.boolean(),
    labor_rate_cents: z.number().int().nonnegative(),
    tax_rate_ppm: z.number().int().nonnegative(),
    canned_jobs_count: z.number().int().nonnegative(),
    bay_count: z.number().int().nonnegative(),
    team_count: z.number().int().nonnegative(),
    qbo_connected: z.boolean(),
    customers_count: z.number().int().nonnegative(),
  })
  .strict();

export const ServiceAdvisorRoleSignalsSchema = z
  .object({
    role_code: z.literal('SERVICE_ADVISOR'),
    bay_count: z.number().int().nonnegative(),
    has_business_hours: z.boolean(),
    repair_orders_count: z.number().int().nonnegative(),
    customers_count: z.number().int().nonnegative(),
    canned_jobs_count: z.number().int().nonnegative(),
    compliance_profile: z.string(),
    twilio_configured: z.boolean(),
    inbox_messages_count: z.number().int().nonnegative(),
  })
  .strict();

export const PartsManagerRoleSignalsSchema = z
  .object({
    role_code: z.literal('PARTS_MANAGER'),
    inventory_count: z.number().int().nonnegative(),
    low_stock_count: z.number().int().nonnegative(),
    vendors_count: z.number().int().nonnegative(),
    wholesale_parts_configured: z.boolean(),
    open_po_count: z.number().int().nonnegative(),
    received_po_count: z.number().int().nonnegative(),
    open_core_returns_count: z.number().int().nonnegative(),
  })
  .strict();

export const BookkeeperRoleSignalsSchema = z
  .object({
    role_code: z.literal('BOOKKEEPER'),
    tax_rate_ppm: z.number().int().nonnegative(),
    parts_taxable: z.boolean(),
    repair_labor_taxable: z.boolean(),
    invoices_count: z.number().int().nonnegative(),
    payments_count: z.number().int().nonnegative(),
    fleet_ar_open_count: z.number().int().nonnegative(),
    qbo_connected: z.boolean(),
    qbo_coa_mapped_count: z.number().int().nonnegative(),
  })
  .strict();

// TECH signals strictly omit ALL part costs, markup floors, labor/tax rates, payroll rates, and BYO secrets/statuses
export const TechRoleSignalsSchema = z
  .object({
    role_code: z.literal('TECH'),
    bay_count: z.number().int().nonnegative(),
    assigned_ro_count: z.number().int().nonnegative(),
    active_timer_running: z.boolean(),
    dvi_count: z.number().int().nonnegative(),
    fsm_documents_count: z.number().int().nonnegative(),
  })
  .strict();

export const RoleOnboardingSignalsSchema = z.discriminatedUnion('role_code', [
  OwnerManagerRoleSignalsSchema,
  ServiceAdvisorRoleSignalsSchema,
  PartsManagerRoleSignalsSchema,
  BookkeeperRoleSignalsSchema,
  TechRoleSignalsSchema,
]);
export type RoleOnboardingSignals = z.infer<typeof RoleOnboardingSignalsSchema>;

// Reuses V1.16 OnboardingMetadataSchema (<= 4096 bytes, <= 32 keys, no __proto__/constructor/prototype)
export const RoleOnboardingPreferencesSchema = OnboardingMetadataSchema;

export const RoleOnboardingStateResponseSchema = z.object({
  shop_id: UuidSchema,
  user_id: UuidSchema,
  role_code: RoleCodeSchema,
  current_step: RoleOnboardingStepIdSchema,
  completed_steps: z.array(RoleOnboardingStepIdSchema),
  skipped_steps: z.array(RoleOnboardingStepIdSchema),
  dismissed_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  is_complete: z.boolean(),
  is_dismissed: z.boolean(),
  progress_done: z.number().int().nonnegative(),
  progress_total: z.number().int().positive(),
  progress_pct: z.number().int().min(0).max(100),
  preferences: z.record(z.string(), z.unknown()),
  steps: z.array(RoleOnboardingStepSummarySchema),
  signals: RoleOnboardingSignalsSchema,
  updated_at: z.string().nullable(),
});
export type RoleOnboardingStateResponse = z.infer<typeof RoleOnboardingStateResponseSchema>;

export const UpdateRoleOnboardingRequestSchema = z
  .object({
    current_step: RoleOnboardingStepIdSchema.optional(),
    mark_completed: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    unmark_completed: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    mark_skipped: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    unmark_skipped: z.array(RoleOnboardingStepIdSchema).max(7).optional(),
    dismissed: z.boolean().optional(),
    preferences: RoleOnboardingPreferencesSchema.optional(),
  })
  .strict();
export type UpdateRoleOnboardingRequest = z.infer<typeof UpdateRoleOnboardingRequestSchema>;

// ============================================================================
// Public Driver Client-Side Onboarding Contract (localStorage: om.driver.onboarding.v1)
// ============================================================================

export const DRIVER_ONBOARDING_STORAGE_KEY = 'om.driver.onboarding.v1' as const;

export const DriverOnboardingStepIdValues = [
  'find_shop',
  'virtual_estimate',
  'book_and_approve',
  'pwa_install',
] as const;
export const DriverOnboardingStepIdSchema = z.enum(DriverOnboardingStepIdValues);
export type DriverOnboardingStepId = z.infer<typeof DriverOnboardingStepIdSchema>;

export const DriverOnboardingPreferencesSchema = z
  .object({
    preferred_city_or_zip: z.string().trim().max(80).optional(),
    preferred_amenities: z.array(ShopAmenitySchema).max(12).optional(),
  })
  .strict();

export const DriverOnboardingLocalStateSchema = z
  .object({
    version: z.literal(1),
    current_step: DriverOnboardingStepIdSchema,
    completed_steps: z.array(DriverOnboardingStepIdSchema).max(4),
    skipped_steps: z.array(DriverOnboardingStepIdSchema).max(4),
    dismissed_at: z.string().nullable(),
    completed_at: z.string().nullable(),
    preferences: DriverOnboardingPreferencesSchema,
    updated_at: z.string().nullable(),
  })
  .strict();
export type DriverOnboardingLocalState = z.infer<typeof DriverOnboardingLocalStateSchema>;
