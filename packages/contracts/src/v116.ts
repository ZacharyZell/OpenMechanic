import { z } from 'zod';
import { UuidSchema } from './entities.js';

// ============================================================================
// V1.16 7-Step Shop Onboarding Wizard, Starter Packs & OAuth Resumption
// ============================================================================

export const OnboardingStepIdValues = [
  'shop_profile',
  'rates_and_jobs',
  'team_and_schedule',
  'accounting_and_payments',
  'parts_and_repair_data',
  'data_migration',
  'launch_ready',
] as const;

export const OnboardingStepIdSchema = z.enum(OnboardingStepIdValues);
export type OnboardingStepId = z.infer<typeof OnboardingStepIdSchema>;

export const OnboardingStepStatusValues = [
  'COMPLETED',
  'SKIPPED',
  'IN_PROGRESS',
  'PENDING',
] as const;
export const OnboardingStepStatusSchema = z.enum(OnboardingStepStatusValues);
export type OnboardingStepStatus = z.infer<typeof OnboardingStepStatusSchema>;

export const OnboardingStepSummarySchema = z.object({
  step_id: OnboardingStepIdSchema,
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
export type OnboardingStepSummary = z.infer<typeof OnboardingStepSummarySchema>;

export const OnboardingSignalsDtoSchema = z.object({
  shop_configured: z.boolean(),
  has_logo: z.boolean(),
  has_compliance_reg: z.boolean(),
  labor_rate_cents: z.number().int().nonnegative(),
  tax_rate_ppm: z.number().int().nonnegative(),
  has_parts_matrix_tiers: z.boolean(),
  parts_matrix_mode: z.string().nullable(),
  parts_min_gp_floor_bps: z.number().int().nonnegative(),
  canned_jobs_count: z.number().int().nonnegative(),
  has_business_hours: z.boolean(),
  bay_count: z.number().int().nonnegative(),
  team_count: z.number().int().nonnegative(),
  qbo_connected: z.boolean(),
  qbo_coa_mapped_count: z.number().int().nonnegative(),
  stripe_configured: z.boolean(),
  twilio_configured: z.boolean(),
  wholesale_parts_configured: z.boolean(),
  repair_data_template_configured: z.boolean(),
  commercial_labor_data_configured: z.boolean(),
  fsm_documents_count: z.number().int().nonnegative(),
  customers_count: z.number().int().nonnegative(),
  vehicles_count: z.number().int().nonnegative(),
  legacy_ro_archive_count: z.number().int().nonnegative(),
});
export type OnboardingSignalsDto = z.infer<typeof OnboardingSignalsDtoSchema>;

export const OnboardingStateResponseSchema = z.object({
  shop_id: UuidSchema,
  current_step: OnboardingStepIdSchema,
  completed_steps: z.array(OnboardingStepIdSchema),
  skipped_steps: z.array(OnboardingStepIdSchema),
  dismissed_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  starter_packs_applied_at: z.string().nullable(),
  is_complete: z.boolean(),
  is_dismissed: z.boolean(),
  progress_done: z.number().int().nonnegative(),
  progress_total: z.number().int().positive(),
  progress_pct: z.number().int().min(0).max(100),
  metadata: z.record(z.string(), z.unknown()),
  steps: z.array(OnboardingStepSummarySchema),
  signals: OnboardingSignalsDtoSchema,
  updated_at: z.string().nullable(),
});
export type OnboardingStateResponse = z.infer<typeof OnboardingStateResponseSchema>;

export const MAX_ONBOARDING_METADATA_BYTES = 4096;
export const MAX_ONBOARDING_METADATA_KEYS = 32;
const FORBIDDEN_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasForbiddenPrototypeKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenPrototypeKeys(item, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return true;
    }
    const child = (value as Record<string, unknown>)[key];
    if (hasForbiddenPrototypeKeys(child, depth + 1)) {
      return true;
    }
  }
  return false;
}

export const OnboardingMetadataSchema = z
  .unknown()
  .superRefine((val, ctx) => {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'metadata must be a JSON object',
      });
      return;
    }
    if (hasForbiddenPrototypeKeys(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'metadata must not contain prototype keys (__proto__, constructor, prototype)',
      });
      return;
    }
    if (Object.getOwnPropertyNames(val).length > MAX_ONBOARDING_METADATA_KEYS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `metadata must have at most ${MAX_ONBOARDING_METADATA_KEYS} top-level keys`,
      });
      return;
    }
    const encoded = JSON.stringify(val);
    if (encoded === undefined || Buffer.byteLength(encoded, 'utf8') > MAX_ONBOARDING_METADATA_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `metadata must serialize to <= ${MAX_ONBOARDING_METADATA_BYTES} bytes`,
      });
    }
  })
  .pipe(z.record(z.string().min(1).max(64), z.unknown()));

export const UpdateOnboardingStateRequestSchema = z
  .object({
    current_step: OnboardingStepIdSchema.optional(),
    mark_completed: z.array(OnboardingStepIdSchema).max(7).optional(),
    unmark_completed: z.array(OnboardingStepIdSchema).max(7).optional(),
    mark_skipped: z.array(OnboardingStepIdSchema).max(7).optional(),
    unmark_skipped: z.array(OnboardingStepIdSchema).max(7).optional(),
    dismissed: z.boolean().optional(),
    metadata: OnboardingMetadataSchema.optional(),
  })
  .strict();
export type UpdateOnboardingStateRequest = z.infer<
  typeof UpdateOnboardingStateRequestSchema
>;

export const ApplyStarterPacksRequestSchema = z
  .object({
    apply_parts_matrix: z.boolean().optional().default(true),
    overwrite_parts_matrix: z.boolean().optional().default(false),
    apply_canned_jobs: z.boolean().optional().default(true),
    overwrite_canned_jobs: z.boolean().optional().default(false),
  })
  .strict();
export type ApplyStarterPacksRequest = z.infer<typeof ApplyStarterPacksRequestSchema>;

export const ApplyStarterPacksResponseSchema = z.object({
  parts_matrix_applied: z.boolean(),
  parts_matrix_skipped_reason: z.string().nullable(),
  canned_jobs_created: z.number().int().nonnegative(),
  canned_jobs_skipped: z.number().int().nonnegative(),
  created_codes: z.array(z.string()),
  skipped_codes: z.array(z.string()),
  state: OnboardingStateResponseSchema,
});
export type ApplyStarterPacksResponse = z.infer<
  typeof ApplyStarterPacksResponseSchema
>;
