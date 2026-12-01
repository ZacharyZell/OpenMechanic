import { z } from 'zod';
import { UuidSchema } from './entities.js';

// ============================================================================
// V1.18 Weekly-First Payroll, Pay Plans & Flat-Rate Commissions Contracts
// ============================================================================

export const PAYROLL_STATUTORY_DISCLAIMER =
  'Informational shop payroll and commission summary only. Strictly separates billed_hours, flagged_hours, productive_minutes, non_productive_minutes, rest_break_minutes, and unpaid_meal_minutes. OpenMechanic does NOT perform tax withholding, garnishments, or statutory FLSA / California Labor Code § 226.2 regular-rate wage-statement issuance; verify all final payouts with your payroll provider.';

export const PayrollCadenceValues = [
  'WEEKLY',
  'BIWEEKLY',
  'SEMI_MONTHLY',
  'MONTHLY',
] as const;
export const PayrollCadenceSchema = z.enum(PayrollCadenceValues);
export type PayrollCadence = z.infer<typeof PayrollCadenceSchema>;

export const PayPlanTypeValues = [
  'FLAT_RATE',
  'HOURLY',
  'FLAT_RATE_WITH_GUARANTEE',
  'HOURLY_PLUS_EFFICIENCY_BONUS',
  'SALARY_PLUS_COMMISSION',
  'COMMISSION_ONLY',
] as const;
export const PayPlanTypeSchema = z.enum(PayPlanTypeValues);
export type PayPlanType = z.infer<typeof PayPlanTypeSchema>;

export const PayrollPeriodStatusValues = [
  'DRAFT',
  'APPROVED',
  'LOCKED',
  'VOIDED',
] as const;
export const PayrollPeriodStatusSchema = z.enum(PayrollPeriodStatusValues);
export type PayrollPeriodStatus = z.infer<typeof PayrollPeriodStatusSchema>;

export const CommissionBasisValues = [
  'LABOR_REVENUE',
  'PARTS_REVENUE',
  'TOTAL_REVENUE',
  'PARTS_GROSS_PROFIT',
  'TOTAL_GROSS_PROFIT',
] as const;
export const CommissionBasisSchema = z.enum(CommissionBasisValues);
export type CommissionBasis = z.infer<typeof CommissionBasisSchema>;

export const CommissionScopeValues = [
  'ADVISOR_OWN_ROS',
  'SHOP_WIDE',
  'TECH_ASSIGNED_LINES',
] as const;
export const CommissionScopeSchema = z.enum(CommissionScopeValues);
export type CommissionScope = z.infer<typeof CommissionScopeSchema>;

export const PayrollExportFormatValues = [
  'gusto',
  'adp',
  'qbo',
  'openmechanic',
] as const;
export const PayrollExportFormatSchema = z.enum(PayrollExportFormatValues);
export type PayrollExportFormat = z.infer<typeof PayrollExportFormatSchema>;

export const PayrollExportProviderValues = [
  'GUSTO',
  'ADP',
  'QBO',
  'OPENMECHANIC',
] as const;
export const PayrollExportProviderSchema = z.enum(PayrollExportProviderValues);
export type PayrollExportProvider = z.infer<typeof PayrollExportProviderSchema>;

export const FlagAttributionModeValues = [
  'FLAG_ON_COMPLETE',
  'REQUIRE_INVOICED',
] as const;
export const FlagAttributionModeSchema = z.enum(FlagAttributionModeValues);
export type FlagAttributionMode = z.infer<typeof FlagAttributionModeSchema>;

export const EfficiencyBonusModeValues = [
  'FLAT_AMOUNT',
  'PER_FLAGGED_HOUR_ALL',
  'PER_FLAGGED_HOUR_EXCESS',
] as const;
export const EfficiencyBonusModeSchema = z.enum(EfficiencyBonusModeValues);
export type EfficiencyBonusMode = z.infer<typeof EfficiencyBonusModeSchema>;

export const PayrollPeriodPresetValues = [
  'THIS_WEEK',
  'LAST_WEEK',
  'CURRENT_PERIOD',
  'PREVIOUS_PERIOD',
] as const;
export const PayrollPeriodPresetSchema = z.enum(PayrollPeriodPresetValues);
export type PayrollPeriodPreset = z.infer<typeof PayrollPeriodPresetSchema>;

const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD calendar date')
  .refine((val) => {
    const parsed = new Date(`${val}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === val;
  }, 'Invalid calendar date');

// ----------------------------------------------------------------------------
// 1. Shop Payroll Settings
// ----------------------------------------------------------------------------

export const ShopPayrollSettingsSchema = z.object({
  shop_id: UuidSchema,
  cadence: PayrollCadenceSchema.default('WEEKLY'),
  week_start_day: z.number().int().min(0).max(6).default(1),
  biweekly_anchor_date: IsoCalendarDateSchema.nullable().default(null),
  overtime_threshold_minutes: z.number().int().min(0).max(10080).default(2400),
  overtime_multiplier_bps: z.number().int().min(10000).max(30000).default(15000),
  ca_226_2_enabled: z.boolean().default(true),
  minimum_wage_cents: z.number().int().min(0).default(1650),
  flag_attribution_mode: FlagAttributionModeSchema.default('FLAG_ON_COMPLETE'),
  default_export_provider: PayrollExportProviderSchema.default('GUSTO'),
  adp_company_code: z.string().trim().max(64).nullable().default(null),
  adp_batch_id: z.string().trim().max(64).nullable().default(null),
  created_at: z.string().datetime().optional(),
  updated_at: z.string().datetime().optional(),
});
export type ShopPayrollSettings = z.infer<typeof ShopPayrollSettingsSchema>;

export const UpdateShopPayrollSettingsBodySchema = z
  .object({
    cadence: PayrollCadenceSchema.optional(),
    week_start_day: z.number().int().min(0).max(6).optional(),
    biweekly_anchor_date: IsoCalendarDateSchema.nullable().optional(),
    overtime_threshold_minutes: z.number().int().min(0).max(10080).optional(),
    overtime_multiplier_bps: z.number().int().min(10000).max(30000).optional(),
    ca_226_2_enabled: z.boolean().optional(),
    minimum_wage_cents: z.number().int().min(0).optional(),
    flag_attribution_mode: FlagAttributionModeSchema.optional(),
    default_export_provider: PayrollExportProviderSchema.optional(),
    adp_company_code: z.string().trim().max(64).nullable().optional(),
    adp_batch_id: z.string().trim().max(64).nullable().optional(),
  })
  .strict();
export type UpdateShopPayrollSettingsBody = z.infer<typeof UpdateShopPayrollSettingsBodySchema>;

// ----------------------------------------------------------------------------
// 2. Employee Pay Plans & Tiers
// ----------------------------------------------------------------------------

export const EfficiencyTierSchema = z
  .object({
    min_efficiency_bps: z.number().int().min(0).max(50000),
    bonus_mode: EfficiencyBonusModeSchema,
    bonus_per_flagged_hour_cents: z.number().int().min(0).default(0),
    flat_bonus_cents: z.number().int().min(0).default(0),
    min_clocked_minutes: z.number().int().min(0).default(0),
  })
  .strict();
export type EfficiencyTier = z.infer<typeof EfficiencyTierSchema>;

export const CommissionTierSchema = z
  .object({
    min_gp_bps: z.number().int().min(0).max(10000),
    rate_bps: z.number().int().min(0).max(10000),
  })
  .strict();
export type CommissionTier = z.infer<typeof CommissionTierSchema>;

export const EmployeePayPlanSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  user_id: UuidSchema,
  pay_plan_type: PayPlanTypeSchema,
  hourly_rate_cents: z.number().int().min(0).default(0),
  flat_rate_cents: z.number().int().min(0).default(0),
  non_productive_rate_cents: z.number().int().min(0).default(0),
  guarantee_hours_hundredths: z.number().int().min(0).default(0),
  guarantee_floor_cents: z.number().int().min(0).default(0),
  period_salary_cents: z.number().int().min(0).default(0),
  efficiency_tiers: z.array(EfficiencyTierSchema).max(50).default([]),
  commission_basis: CommissionBasisSchema.nullable().default(null),
  commission_scope: CommissionScopeSchema.default('ADVISOR_OWN_ROS'),
  commission_rate_bps: z.number().int().min(0).max(10000).default(0),
  commission_tiers: z.array(CommissionTierSchema).max(50).default([]),
  min_gp_gate_bps: z.number().int().min(0).max(10000).default(0),
  period_draw_cents: z.number().int().min(0).default(0),
  payroll_external_id: z.string().trim().max(64).nullable().default(null),
  effective_from: IsoCalendarDateSchema.optional(),
  is_active: z.boolean().default(true),
  notes: z.string().trim().max(1000).nullable().default(null),
  created_at: z.string().datetime().optional(),
  updated_at: z.string().datetime().optional(),
});
export type EmployeePayPlan = z.infer<typeof EmployeePayPlanSchema>;

export const UpsertEmployeePayPlanItemSchema = z
  .object({
    user_id: UuidSchema,
    pay_plan_type: PayPlanTypeSchema,
    hourly_rate_cents: z.number().int().min(0).default(0),
    flat_rate_cents: z.number().int().min(0).default(0),
    non_productive_rate_cents: z.number().int().min(0).default(0),
    guarantee_hours_hundredths: z.number().int().min(0).default(0),
    guarantee_floor_cents: z.number().int().min(0).default(0),
    period_salary_cents: z.number().int().min(0).default(0),
    efficiency_tiers: z.array(EfficiencyTierSchema).max(50).default([]),
    commission_basis: CommissionBasisSchema.nullable().default(null),
    commission_scope: CommissionScopeSchema.default('ADVISOR_OWN_ROS'),
    commission_rate_bps: z.number().int().min(0).max(10000).default(0),
    commission_tiers: z.array(CommissionTierSchema).max(50).default([]),
    min_gp_gate_bps: z.number().int().min(0).max(10000).default(0),
    period_draw_cents: z.number().int().min(0).default(0),
    payroll_external_id: z.string().trim().max(64).nullable().optional(),
    effective_from: IsoCalendarDateSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type UpsertEmployeePayPlanItem = z.infer<typeof UpsertEmployeePayPlanItemSchema>;

export const UpsertEmployeePayPlansBodySchema = z.union([
  UpsertEmployeePayPlanItemSchema,
  z.array(UpsertEmployeePayPlanItemSchema).min(1).max(100),
  z
    .object({
      plans: z.array(UpsertEmployeePayPlanItemSchema).min(1).max(100),
    })
    .strict(),
]);
export type UpsertEmployeePayPlansBody = z.infer<typeof UpsertEmployeePayPlansBodySchema>;

// ----------------------------------------------------------------------------
// 3. Payroll Periods & Period Lines
// ----------------------------------------------------------------------------

export const CreatePayrollPeriodBodySchema = z.union([
  z
    .object({
      preset: PayrollPeriodPresetSchema,
    })
    .strict(),
  z
    .object({
      period_start: IsoCalendarDateSchema,
      period_end: IsoCalendarDateSchema,
    })
    .strict()
    .superRefine((data, ctx) => {
      if (data.period_end < data.period_start) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['period_end'],
          message: 'period_end must be on or after period_start',
        });
        return;
      }
      const startMs = Date.parse(`${data.period_start}T00:00:00Z`);
      const endMs = Date.parse(`${data.period_end}T00:00:00Z`);
      const days = Math.round((endMs - startMs) / 86_400_000);
      if (days > 93) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['period_end'],
          message: 'Payroll period window cannot exceed 93 days',
        });
      }
    }),
]);
export type CreatePayrollPeriodBody = z.infer<typeof CreatePayrollPeriodBodySchema>;

export const PayrollPeriodLineJobBreakdownSchema = z.object({
  ro_id: UuidSchema.optional(),
  ro_number: z.union([z.number().int(), z.string()]),
  job_id: UuidSchema.optional(),
  vehicle_label: z.string(),
  job_title: z.string(),
  completed_at: z.string().datetime().nullable(),
  billed_hours: z.number().min(0).optional(),
  flagged_hours: z.number().min(0),
  line_earnings_cents: z.number().int().min(0),
  override_reason: z.string().nullable().default(null),
});
export type PayrollPeriodLineJobBreakdown = z.infer<typeof PayrollPeriodLineJobBreakdownSchema>;

export const PayrollPeriodSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  cadence: PayrollCadenceSchema,
  period_start: IsoCalendarDateSchema,
  period_end: IsoCalendarDateSchema,
  period_start_at: z.string().datetime(),
  period_end_at: z.string().datetime(),
  status: PayrollPeriodStatusSchema,
  employee_count: z.number().int().min(0),
  total_flagged_hours: z.number().min(0),
  total_clocked_minutes: z.number().int().min(0),
  total_gross_cents: z.number().int().min(0),
  payroll_disclaimer: z.string(),
  approved_by_user_id: UuidSchema.nullable(),
  approved_at: z.string().datetime().nullable(),
  locked_by_user_id: UuidSchema.nullable(),
  locked_at: z.string().datetime().nullable(),
  voided_by_user_id: UuidSchema.nullable(),
  voided_at: z.string().datetime().nullable(),
  void_reason: z.string().nullable(),
  last_exported_at: z.string().datetime().nullable(),
  last_export_provider: z.string().nullable(),
  created_by_user_id: UuidSchema,
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type PayrollPeriod = z.infer<typeof PayrollPeriodSchema>;

export const PayrollPeriodLineSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  payroll_period_id: UuidSchema,
  user_id: UuidSchema,
  status: PayrollPeriodStatusSchema,
  employee_name: z.string(),
  employee_email: z.string(),
  role_code: z.string(),
  payroll_external_id: z.string().nullable(),
  pay_plan_type: PayPlanTypeSchema,
  plan_snapshot: z.record(z.unknown()),
  billed_hours: z.number().min(0),
  flagged_hours: z.number().min(0),
  productive_minutes: z.number().int().min(0),
  non_productive_minutes: z.number().int().min(0),
  rest_break_minutes: z.number().int().min(0),
  unpaid_meal_minutes: z.number().int().min(0),
  regular_minutes: z.number().int().min(0),
  overtime_minutes: z.number().int().min(0),
  efficiency_bps: z.number().int().min(0),
  piece_earnings_cents: z.number().int().min(0),
  hourly_earnings_cents: z.number().int().min(0),
  overtime_earnings_cents: z.number().int().min(0),
  guarantee_topup_cents: z.number().int().min(0),
  efficiency_bonus_cents: z.number().int().min(0),
  salary_cents: z.number().int().min(0),
  commission_basis_cents: z.number().int().min(0),
  realized_gp_bps: z.number().int(),
  commission_cents: z.number().int().min(0),
  draw_topup_cents: z.number().int().min(0),
  non_productive_pay_cents: z.number().int().min(0),
  rest_break_pay_cents: z.number().int().min(0),
  adjustment_cents: z.number().int().min(-5_000_000).max(5_000_000),
  adjustment_hours: z.number().min(-200).max(200),
  adjustment_reason: z.string().nullable(),
  adjusted_by_user_id: UuidSchema.nullable(),
  adjusted_at: z.string().datetime().nullable(),
  gross_pay_cents: z.number().int().min(0),
  job_breakdown: z.array(PayrollPeriodLineJobBreakdownSchema),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type PayrollPeriodLine = z.infer<typeof PayrollPeriodLineSchema>;

export const PayrollOpenTimerItemSchema = z.object({
  id: UuidSchema,
  tech_user_id: UuidSchema,
  tech_name: z.string().optional(),
  entry_kind: z.string(),
  started_at: z.string().datetime(),
});
export type PayrollOpenTimerItem = z.infer<typeof PayrollOpenTimerItemSchema>;

export const PayrollPeriodReadinessSchema = z.object({
  open_timers_count: z.number().int().min(0),
  open_timers: z.array(PayrollOpenTimerItemSchema),
  unflagged_completed_jobs_count: z.number().int().min(0),
});
export type PayrollPeriodReadiness = z.infer<typeof PayrollPeriodReadinessSchema>;

export const PayrollPeriodDetailResponseSchema = z.object({
  period: PayrollPeriodSchema,
  lines: z.array(PayrollPeriodLineSchema),
  readiness: PayrollPeriodReadinessSchema,
  payroll_disclaimer: z.string(),
  payrollDisclaimer: z.string(),
});
export type PayrollPeriodDetailResponse = z.infer<typeof PayrollPeriodDetailResponseSchema>;

export const AdjustPayrollPeriodLineBodySchema = z
  .object({
    adjustment_cents: z.number().int().min(-5_000_000).max(5_000_000),
    adjustment_hours: z.number().finite().min(-200).max(200),
    adjustment_reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type AdjustPayrollPeriodLineBody = z.infer<typeof AdjustPayrollPeriodLineBodySchema>;

export const VoidPayrollPeriodBodySchema = z
  .object({
    void_reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type VoidPayrollPeriodBody = z.infer<typeof VoidPayrollPeriodBodySchema>;

// ----------------------------------------------------------------------------
// 4. Self-Service Pay Stub DTOs (.strict() — Zero Cost / Coworker Leakage)
// ----------------------------------------------------------------------------

export const SelfServiceStubJobLineSchema = z
  .object({
    ro_number: z.union([z.number().int(), z.string()]),
    vehicle_label: z.string(),
    job_title: z.string(),
    completed_at: z.string().datetime().nullable(),
    flagged_hours: z.number().min(0),
    line_earnings_cents: z.number().int().min(0),
    override_reason: z.string().nullable(),
  })
  .strict();
export type SelfServiceStubJobLine = z.infer<typeof SelfServiceStubJobLineSchema>;

export const SelfServicePayStubSummarySchema = z
  .object({
    id: UuidSchema,
    payroll_period_id: UuidSchema,
    cadence: PayrollCadenceSchema,
    period_start: IsoCalendarDateSchema,
    period_end: IsoCalendarDateSchema,
    status: z.enum(['APPROVED', 'LOCKED']),
    pay_plan_type: PayPlanTypeSchema,
    flagged_hours: z.number().min(0),
    productive_minutes: z.number().int().min(0),
    non_productive_minutes: z.number().int().min(0),
    rest_break_minutes: z.number().int().min(0),
    unpaid_meal_minutes: z.number().int().min(0),
    efficiency_bps: z.number().int().min(0),
    gross_pay_cents: z.number().int().min(0),
    locked_at: z.string().datetime().nullable(),
  })
  .strict();
export type SelfServicePayStubSummary = z.infer<typeof SelfServicePayStubSummarySchema>;

export const SelfServicePlanSummarySchema = z
  .object({
    pay_plan_type: PayPlanTypeSchema,
    hourly_rate_cents: z.number().int().min(0),
    flat_rate_cents: z.number().int().min(0),
    non_productive_rate_cents: z.number().int().min(0),
    guarantee_hours_hundredths: z.number().int().min(0),
    guarantee_floor_cents: z.number().int().min(0),
    period_salary_cents: z.number().int().min(0),
    commission_basis: CommissionBasisSchema.nullable(),
    commission_rate_bps: z.number().int().min(0).max(10000),
    period_draw_cents: z.number().int().min(0),
  })
  .strict();
export type SelfServicePlanSummary = z.infer<typeof SelfServicePlanSummarySchema>;

export const SelfServicePayStubDetailSchema = SelfServicePayStubSummarySchema.extend({
  employee_name: z.string(),
  role_code: z.string(),
  regular_minutes: z.number().int().min(0),
  overtime_minutes: z.number().int().min(0),
  piece_earnings_cents: z.number().int().min(0),
  hourly_earnings_cents: z.number().int().min(0),
  overtime_earnings_cents: z.number().int().min(0),
  guarantee_topup_cents: z.number().int().min(0),
  efficiency_bonus_cents: z.number().int().min(0),
  salary_cents: z.number().int().min(0),
  commission_basis_cents: z.number().int().min(0),
  commission_cents: z.number().int().min(0),
  draw_topup_cents: z.number().int().min(0),
  non_productive_pay_cents: z.number().int().min(0),
  rest_break_pay_cents: z.number().int().min(0),
  adjustment_cents: z.number().int().min(-5_000_000).max(5_000_000),
  adjustment_hours: z.number().min(-200).max(200),
  adjustment_reason: z.string().nullable(),
  plan_summary: SelfServicePlanSummarySchema,
  job_breakdown: z.array(SelfServiceStubJobLineSchema),
  payroll_disclaimer: z.string(),
  payrollDisclaimer: z.string(),
}).strict();
export type SelfServicePayStubDetail = z.infer<typeof SelfServicePayStubDetailSchema>;

export const SelfServiceMyStubsResponseSchema = z
  .object({
    stubs: z.array(SelfServicePayStubSummarySchema),
    payroll_disclaimer: z.string(),
    payrollDisclaimer: z.string(),
  })
  .strict();
export type SelfServiceMyStubsResponse = z.infer<typeof SelfServiceMyStubsResponseSchema>;
