import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import { RoleCodeSchema } from './enums.js';
import {
  PayrollCadenceSchema,
  PayrollPeriodStatusSchema,
  PayPlanTypeSchema,
} from './v118.js';

// ============================================================================
// V1.26 Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon–Fri ADP/PTO
// ============================================================================

const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD calendar date')
  .refine((val) => {
    const parsed = new Date(`${val}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === val;
  }, 'Invalid calendar date');

export const DailyCloseoutStatusValues = ['OPEN', 'AUDITED', 'CLOSED'] as const;
export const DailyCloseoutStatusSchema = z.enum(DailyCloseoutStatusValues);
export type DailyCloseoutStatus = z.infer<typeof DailyCloseoutStatusSchema>;

export const RoAuditStatusValues = ['PENDING', 'AUDITED', 'FLAGGED_FOR_OWNER'] as const;
export const RoAuditStatusSchema = z.enum(RoAuditStatusValues);
export type RoAuditStatus = z.infer<typeof RoAuditStatusSchema>;

export const PtoTypeValues = ['SICK', 'VACATION'] as const;
export const PtoTypeSchema = z.enum(PtoTypeValues);
export type PtoType = z.infer<typeof PtoTypeSchema>;

export const PtoRequestStatusValues = ['PENDING', 'APPROVED', 'DENIED', 'APPLIED'] as const;
export const PtoRequestStatusSchema = z.enum(PtoRequestStatusValues);
export type PtoRequestStatus = z.infer<typeof PtoRequestStatusSchema>;

export const PtoLedgerEntryKindValues = [
  'JAN1_SICK_RESET_EXPIRE',
  'JAN1_SICK_GRANT',
  'VACATION_ACCRUAL',
  'REQUEST_USAGE_DEBIT',
  'MANUAL_ADJUSTMENT',
] as const;
export const PtoLedgerEntryKindSchema = z.enum(PtoLedgerEntryKindValues);
export type PtoLedgerEntryKind = z.infer<typeof PtoLedgerEntryKindSchema>;

// ----------------------------------------------------------------------------
// 1. Shop Closeout Settings & Daily Bank Deposit Closeout DTOs
// ----------------------------------------------------------------------------

export const ShopCloseoutSettingsSchema = z
  .object({
    shop_id: UuidSchema,
    bank_account_name: z.string().trim().min(1).max(120),
    undeposited_funds_account: z.string().trim().min(1).max(120),
    cc_clearing_account: z.string().trim().min(1).max(120),
    parts_sales_account: z.string().trim().min(1).max(120),
    parts_cogs_account: z.string().trim().min(1).max(120),
    inventory_asset_account: z.string().trim().min(1).max(120),
    labor_sales_account: z.string().trim().min(1).max(120),
    sublet_sales_account: z.string().trim().min(1).max(120),
    shop_supplies_account: z.string().trim().min(1).max(120),
    hazmat_fees_account: z.string().trim().min(1).max(120),
    sales_tax_payable_account: z.string().trim().min(1).max(120),
    discounts_given_account: z.string().trim().min(1).max(120),
    include_cogs_journal_in_iif: z.boolean(),
    cdtfa_sellers_permit_no: z.string().trim().max(64).nullable(),
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type ShopCloseoutSettings = z.infer<typeof ShopCloseoutSettingsSchema>;

export const UpdateShopCloseoutSettingsBodySchema = z
  .object({
    bank_account_name: z.string().trim().min(1).max(120).optional(),
    undeposited_funds_account: z.string().trim().min(1).max(120).optional(),
    cc_clearing_account: z.string().trim().min(1).max(120).optional(),
    parts_sales_account: z.string().trim().min(1).max(120).optional(),
    parts_cogs_account: z.string().trim().min(1).max(120).optional(),
    inventory_asset_account: z.string().trim().min(1).max(120).optional(),
    labor_sales_account: z.string().trim().min(1).max(120).optional(),
    sublet_sales_account: z.string().trim().min(1).max(120).optional(),
    shop_supplies_account: z.string().trim().min(1).max(120).optional(),
    hazmat_fees_account: z.string().trim().min(1).max(120).optional(),
    sales_tax_payable_account: z.string().trim().min(1).max(120).optional(),
    discounts_given_account: z.string().trim().min(1).max(120).optional(),
    include_cogs_journal_in_iif: z.boolean().optional(),
    cdtfa_sellers_permit_no: z.string().trim().max(64).nullable().optional(),
  })
  .strict();
export type UpdateShopCloseoutSettingsBody = z.infer<
  typeof UpdateShopCloseoutSettingsBodySchema
>;

export const CloseoutRoPaymentSplitSchema = z
  .object({
    payment_id: UuidSchema,
    tender_type: z.string().trim().min(1).max(40),
    amount_cents: NonNegativeCentsSchema,
    card_last4: z.string().max(4).nullable(),
    auth_code: z.string().max(80).nullable(),
    settled_at: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CloseoutRoPaymentSplit = z.infer<typeof CloseoutRoPaymentSplitSchema>;

export const CloseoutRoEntryDtoSchema = z
  .object({
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    invoice_id: UuidSchema,
    invoice_number: z.number().int().positive(),
    customer_id: UuidSchema,
    customer_name: z.string().trim().min(1).max(160),
    is_reseller: z.boolean(),
    resale_cert_no: z.string().max(80).nullable(),
    finalized_at: IsoDateTimeSchema,
    parts_cents: NonNegativeCentsSchema,
    parts_cogs_cents: NonNegativeCentsSchema,
    labor_cents: NonNegativeCentsSchema,
    sublet_cents: NonNegativeCentsSchema,
    shop_supplies_cents: NonNegativeCentsSchema,
    hazmat_cents: NonNegativeCentsSchema,
    tax_cents: NonNegativeCentsSchema,
    discount_cents: NonNegativeCentsSchema,
    grand_total_cents: NonNegativeCentsSchema,
    cc_cents: NonNegativeCentsSchema,
    check_cents: NonNegativeCentsSchema,
    cash_cents: NonNegativeCentsSchema,
    on_account_ar_cents: NonNegativeCentsSchema,
    paid_total_cents: NonNegativeCentsSchema,
    mismatch_cents: z.number().int(),
    is_out_of_balance: z.boolean(),
    payments: z.array(CloseoutRoPaymentSplitSchema),
    audit_status: RoAuditStatusSchema,
    owner_flag_note: z.string().max(1000).nullable(),
    owner_flag_resolved_at: IsoDateTimeSchema.nullable(),
    owner_resolution_note: z.string().max(1000).nullable(),
    audited_by_name: z.string().max(160).nullable(),
    audited_at: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CloseoutRoEntryDto = z.infer<typeof CloseoutRoEntryDtoSchema>;

export const DailyCloseoutBatchDtoSchema = z
  .object({
    id: UuidSchema.nullable(),
    shop_id: UuidSchema,
    batch_date: IsoCalendarDateSchema,
    status: DailyCloseoutStatusSchema,
    cc_batch_cents: NonNegativeCentsSchema,
    checks_total_cents: NonNegativeCentsSchema,
    cash_total_cents: NonNegativeCentsSchema,
    on_account_ar_cents: NonNegativeCentsSchema,
    bank_deposit_total_cents: NonNegativeCentsSchema,
    total_invoiced_cents: NonNegativeCentsSchema,
    total_tax_cents: NonNegativeCentsSchema,
    total_cogs_cents: NonNegativeCentsSchema,
    mismatch_count: z.number().int().nonnegative(),
    flagged_ro_count: z.number().int().nonnegative(),
    audited_ro_count: z.number().int().nonnegative(),
    ro_count: z.number().int().nonnegative(),
    bookkeeper_notes: z.string().max(1500).nullable(),
    closed_by_user_id: UuidSchema.nullable(),
    closed_at: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type DailyCloseoutBatchDto = z.infer<typeof DailyCloseoutBatchDtoSchema>;

export const CloseoutCatchupDayDtoSchema = z
  .object({
    batch_date: IsoCalendarDateSchema,
    status: DailyCloseoutStatusSchema,
    ro_count: z.number().int().nonnegative(),
    deposit_total_cents: NonNegativeCentsSchema,
    mismatch_count: z.number().int().nonnegative(),
    flagged_count: z.number().int().nonnegative(),
  })
  .strict();
export type CloseoutCatchupDayDto = z.infer<typeof CloseoutCatchupDayDtoSchema>;

export const DailyCloseoutResponseSchema = z
  .object({
    shop_name: z.string().trim().min(1).max(160),
    timezone: z.string().trim().min(1).max(64),
    batch: DailyCloseoutBatchDtoSchema,
    settings: ShopCloseoutSettingsSchema,
    ros: z.array(CloseoutRoEntryDtoSchema),
    catchup_days: z.array(CloseoutCatchupDayDtoSchema),
  })
  .strict();
export type DailyCloseoutResponse = z.infer<typeof DailyCloseoutResponseSchema>;

export const AuditRoCloseoutBodySchema = z
  .object({
    batch_date: IsoCalendarDateSchema,
    audit_status: RoAuditStatusSchema.optional(),
    owner_flag_note: z.string().trim().max(1000).nullable().optional(),
    resolve_flag: z.boolean().optional().default(false),
    owner_resolution_note: z.string().trim().max(1000).nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.audit_status === 'FLAGGED_FOR_OWNER' &&
      (!val.owner_flag_note || val.owner_flag_note.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['owner_flag_note'],
        message: 'owner_flag_note is required when flagging an RO for the owner',
      });
    }
    if (!val.resolve_flag && !val.audit_status) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['audit_status'],
        message: 'Provide either audit_status or resolve_flag=true',
      });
    }
  });
export type AuditRoCloseoutBody = z.infer<typeof AuditRoCloseoutBodySchema>;

export const CloseDailyBatchBodySchema = z
  .object({
    bookkeeper_notes: z.string().trim().max(1500).nullable().optional(),
    acknowledge_flags: z.boolean().optional().default(false),
  })
  .strict();
export type CloseDailyBatchBody = z.infer<typeof CloseDailyBatchBodySchema>;

// ----------------------------------------------------------------------------
// 2. CA CDTFA-401-A Monthly Sales Tax Workbench & Flat 1-Row-per-RO DTOs
// ----------------------------------------------------------------------------

export const Cdtfa401ASummaryDtoSchema = z
  .object({
    sellers_permit_no: z.string().max(64).nullable(),
    period_label: z.string().trim().min(1).max(64),
    line_1_total_gross_sales_cents: NonNegativeCentsSchema,
    line_4_sales_for_resale_cents: NonNegativeCentsSchema,
    line_6_non_taxable_labor_cents: NonNegativeCentsSchema,
    line_10_other_deductions_cents: NonNegativeCentsSchema,
    line_11_total_deductions_cents: NonNegativeCentsSchema,
    line_12_net_taxable_sales_cents: NonNegativeCentsSchema,
    line_13_state_tax_cents: NonNegativeCentsSchema,
    line_14_county_tax_cents: NonNegativeCentsSchema,
    line_15_local_tax_cents: NonNegativeCentsSchema,
    line_16_district_tax_cents: NonNegativeCentsSchema,
    line_17_total_calculated_tax_cents: NonNegativeCentsSchema,
    line_18_excess_tax_collected_cents: NonNegativeCentsSchema,
    line_19_total_tax_due_cents: NonNegativeCentsSchema,
    collected_tax_cents: NonNegativeCentsSchema,
    combined_rate_ppm: z.number().int().nonnegative(),
  })
  .strict();
export type Cdtfa401ASummaryDto = z.infer<typeof Cdtfa401ASummaryDtoSchema>;

export const SalesTaxCategoryTotalsSchema = z
  .object({
    parts_taxable_cents: NonNegativeCentsSchema,
    labor_non_taxable_cents: NonNegativeCentsSchema,
    shop_supplies_cents: NonNegativeCentsSchema,
    hazmat_env_fees_cents: NonNegativeCentsSchema,
    sublet_taxable_cents: NonNegativeCentsSchema,
    sublet_non_taxable_cents: NonNegativeCentsSchema,
    sales_to_resellers_cents: NonNegativeCentsSchema,
    discounts_cents: NonNegativeCentsSchema,
  })
  .strict();
export type SalesTaxCategoryTotals = z.infer<typeof SalesTaxCategoryTotalsSchema>;

export const SalesTaxResellerSummaryDtoSchema = z
  .object({
    customer_id: UuidSchema,
    customer_name: z.string().trim().min(1).max(160),
    resale_cert_no: z.string().trim().min(1).max(80),
    invoice_count: z.number().int().positive(),
    reseller_sales_cents: NonNegativeCentsSchema,
  })
  .strict();
export type SalesTaxResellerSummaryDto = z.infer<typeof SalesTaxResellerSummaryDtoSchema>;

export const SalesTaxRoFlatRowDtoSchema = z
  .object({
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    invoice_id: UuidSchema,
    invoice_number: z.number().int().positive(),
    finalized_date: IsoCalendarDateSchema,
    customer_name: z.string().trim().min(1).max(160),
    resale_cert_no: z.string().max(80).nullable(),
    parts_taxable_cents: NonNegativeCentsSchema,
    labor_non_taxable_cents: NonNegativeCentsSchema,
    shop_supplies_cents: NonNegativeCentsSchema,
    hazmat_env_fees_cents: NonNegativeCentsSchema,
    sublet_taxable_cents: NonNegativeCentsSchema,
    sublet_non_taxable_cents: NonNegativeCentsSchema,
    sales_to_resellers_cents: NonNegativeCentsSchema,
    discounts_cents: NonNegativeCentsSchema,
    net_taxable_sales_cents: NonNegativeCentsSchema,
    tax_collected_cents: NonNegativeCentsSchema,
    invoice_gross_total_cents: NonNegativeCentsSchema,
  })
  .strict();
export type SalesTaxRoFlatRowDto = z.infer<typeof SalesTaxRoFlatRowDtoSchema>;

export const EnhancedSalesTaxReportResponseSchema = z
  .object({
    shop_name: z.string().trim().min(1).max(160),
    month: z.string().regex(/^\d{4}-\d{2}$/).nullable(),
    from_date: IsoCalendarDateSchema,
    to_date: IsoCalendarDateSchema,
    sellers_permit_no: z.string().max(64).nullable(),
    taxable_sales_cents: NonNegativeCentsSchema,
    exempt_sales_cents: NonNegativeCentsSchema,
    non_taxable_labor_cents: NonNegativeCentsSchema,
    collected_tax_cents: NonNegativeCentsSchema,
    cdtfa_401a: Cdtfa401ASummaryDtoSchema,
    category_totals: SalesTaxCategoryTotalsSchema,
    resellers: z.array(SalesTaxResellerSummaryDtoSchema),
    invoices: z.array(SalesTaxRoFlatRowDtoSchema),
  })
  .strict();
export type EnhancedSalesTaxReportResponse = z.infer<
  typeof EnhancedSalesTaxReportResponseSchema
>;

// ----------------------------------------------------------------------------
// 3. Mon–Fri Workweek Settings, PTO Profiles, Milestones & Timecard Grid
// ----------------------------------------------------------------------------

export const VacationMilestoneTierSchema = z
  .object({
    min_years: z.number().int().min(0).max(50),
    annual_hours: z.number().int().min(0).max(400),
  })
  .strict();
export type VacationMilestoneTier = z.infer<typeof VacationMilestoneTierSchema>;

export const ShopPayrollV126SettingsSchema = z
  .object({
    shop_id: UuidSchema,
    cadence: PayrollCadenceSchema,
    week_start_day: z.number().int().min(0).max(6),
    biweekly_anchor_date: IsoCalendarDateSchema.nullable(),
    overtime_threshold_minutes: z.number().int().min(0).max(10080),
    overtime_multiplier_bps: z.number().int().min(10000).max(30000),
    ca_226_2_enabled: z.boolean(),
    minimum_wage_cents: NonNegativeCentsSchema,
    flag_attribution_mode: z.enum(['FLAG_ON_COMPLETE', 'REQUIRE_INVOICED']),
    default_export_provider: z.enum(['GUSTO', 'ADP', 'QBO', 'OPENMECHANIC']),
    adp_company_code: z.string().max(64).nullable(),
    adp_batch_id: z.string().max(64).nullable(),
    workweek_days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    payday_offset_days: z.number().int().min(0).max(31),
    prep_cutoff_day: z.number().int().min(0).max(6),
    sick_frontload_minutes: z.number().int().min(0).max(12000),
    sick_reset_month: z.number().int().min(1).max(12),
    sick_reset_day: z.number().int().min(1).max(31),
    sick_allow_rollover: z.boolean(),
    sick_waiting_period_days: z.number().int().min(0).max(365),
    vacation_milestones: z.array(VacationMilestoneTierSchema).min(1).max(12),
    vacation_cap_multiplier_bps: z.number().int().min(10000).max(50000).nullable(),
    adp_sick_code: z.string().trim().min(1).max(24),
    adp_vacation_code: z.string().trim().min(1).max(24),
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type ShopPayrollV126Settings = z.infer<typeof ShopPayrollV126SettingsSchema>;

export const UpdateShopPayrollV126SettingsBodySchema = z
  .object({
    cadence: PayrollCadenceSchema.optional(),
    week_start_day: z.number().int().min(0).max(6).optional(),
    biweekly_anchor_date: IsoCalendarDateSchema.nullable().optional(),
    overtime_threshold_minutes: z.number().int().min(0).max(10080).optional(),
    overtime_multiplier_bps: z.number().int().min(10000).max(30000).optional(),
    ca_226_2_enabled: z.boolean().optional(),
    minimum_wage_cents: NonNegativeCentsSchema.optional(),
    flag_attribution_mode: z.enum(['FLAG_ON_COMPLETE', 'REQUIRE_INVOICED']).optional(),
    default_export_provider: z.enum(['GUSTO', 'ADP', 'QBO', 'OPENMECHANIC']).optional(),
    adp_company_code: z.string().trim().max(64).nullable().optional(),
    adp_batch_id: z.string().trim().max(64).nullable().optional(),
    workweek_days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    payday_offset_days: z.number().int().min(0).max(31).optional(),
    prep_cutoff_day: z.number().int().min(0).max(6).optional(),
    sick_frontload_minutes: z.number().int().min(0).max(12000).optional(),
    sick_reset_month: z.number().int().min(1).max(12).optional(),
    sick_reset_day: z.number().int().min(1).max(31).optional(),
    sick_allow_rollover: z.boolean().optional(),
    sick_waiting_period_days: z.number().int().min(0).max(365).optional(),
    vacation_milestones: z.array(VacationMilestoneTierSchema).min(1).max(12).optional(),
    vacation_cap_multiplier_bps: z.number().int().min(10000).max(50000).nullable().optional(),
    adp_sick_code: z.string().trim().min(1).max(24).optional(),
    adp_vacation_code: z.string().trim().min(1).max(24).optional(),
  })
  .strict();
export type UpdateShopPayrollV126SettingsBody = z.infer<
  typeof UpdateShopPayrollV126SettingsBodySchema
>;

export const EmployeePtoProfileDtoSchema = z
  .object({
    id: UuidSchema.nullable(),
    shop_id: UuidSchema,
    user_id: UuidSchema,
    employee_name: z.string().trim().min(1).max(160),
    employee_email: z.string().trim().email(),
    role_code: RoleCodeSchema,
    hire_date: IsoCalendarDateSchema,
    completed_years: z.number().int().nonnegative(),
    vacation_annual_hours: z.number().int().nonnegative(),
    sick_granted_year: z.number().int().nullable(),
    sick_balance_minutes: z.number().int().nonnegative(),
    vacation_balance_minutes: z.number().int().nonnegative(),
    vacation_accrued_ytd_minutes: z.number().int().nonnegative(),
    last_accrued_through: IsoCalendarDateSchema.nullable(),
    sick_eligible_date: IsoCalendarDateSchema,
    is_sick_eligible: z.boolean(),
  })
  .strict();
export type EmployeePtoProfileDto = z.infer<typeof EmployeePtoProfileDtoSchema>;

export const UpsertEmployeePtoProfileItemSchema = z
  .object({
    user_id: UuidSchema,
    hire_date: IsoCalendarDateSchema,
    sick_balance_minutes: z.number().int().nonnegative().max(24000).optional(),
    vacation_balance_minutes: z.number().int().nonnegative().max(120000).optional(),
    adjustment_note: z.string().trim().max(300).nullable().optional(),
  })
  .strict();
export type UpsertEmployeePtoProfileItem = z.infer<
  typeof UpsertEmployeePtoProfileItemSchema
>;

export const UpsertEmployeePtoProfilesBodySchema = z
  .object({
    profiles: z.array(UpsertEmployeePtoProfileItemSchema).min(1).max(100),
  })
  .strict();
export type UpsertEmployeePtoProfilesBody = z.infer<
  typeof UpsertEmployeePtoProfilesBodySchema
>;

export const RunJan1SickResetBodySchema = z
  .object({
    year: z.number().int().min(2000).max(2100).optional(),
  })
  .strict();
export type RunJan1SickResetBody = z.infer<typeof RunJan1SickResetBodySchema>;

export const AccrueVacationBodySchema = z
  .object({
    as_of_date: IsoCalendarDateSchema.optional(),
  })
  .strict();
export type AccrueVacationBody = z.infer<typeof AccrueVacationBodySchema>;

export const PtoRequestDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    user_id: UuidSchema,
    employee_name: z.string().trim().min(1).max(160),
    pto_type: PtoTypeSchema,
    request_date: IsoCalendarDateSchema,
    hours_requested_hundredths: z.number().int().positive(),
    minutes_requested: z.number().int().positive(),
    reason: z.string().trim().min(1).max(500),
    status: PtoRequestStatusSchema,
    reviewed_by_user_id: UuidSchema.nullable(),
    reviewed_by_name: z.string().max(160).nullable(),
    reviewed_at: IsoDateTimeSchema.nullable(),
    review_note: z.string().max(500).nullable(),
    applied_payroll_period_id: UuidSchema.nullable(),
    created_at: IsoDateTimeSchema,
  })
  .strict();
export type PtoRequestDto = z.infer<typeof PtoRequestDtoSchema>;

export const CreatePtoRequestBodySchema = z
  .object({
    pto_type: PtoTypeSchema,
    request_date: IsoCalendarDateSchema,
    hours_requested: z.number().finite().positive().max(40),
    reason: z.string().trim().min(2).max(500),
  })
  .strict();
export type CreatePtoRequestBody = z.infer<typeof CreatePtoRequestBodySchema>;

export const DecisionPtoRequestBodySchema = z
  .object({
    decision: z.enum(['APPROVE', 'DENY']),
    review_note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type DecisionPtoRequestBody = z.infer<typeof DecisionPtoRequestBodySchema>;

export const PtoLedgerEntryDtoSchema = z
  .object({
    id: UuidSchema,
    user_id: UuidSchema,
    pto_type: PtoTypeSchema,
    entry_kind: PtoLedgerEntryKindSchema,
    delta_minutes: z.number().int(),
    balance_after_minutes: z.number().int().nonnegative(),
    effective_date: IsoCalendarDateSchema,
    reference_key: z.string().trim().min(1).max(120),
    note: z.string().max(500).nullable(),
    created_at: IsoDateTimeSchema,
  })
  .strict();
export type PtoLedgerEntryDto = z.infer<typeof PtoLedgerEntryDtoSchema>;

export const TechPtoSummaryResponseSchema = z
  .object({
    profile: EmployeePtoProfileDtoSchema,
    milestones: z.array(VacationMilestoneTierSchema),
    sick_allow_rollover: z.boolean(),
    sick_frontload_minutes: z.number().int().nonnegative(),
    requests: z.array(PtoRequestDtoSchema),
    ledger: z.array(PtoLedgerEntryDtoSchema),
  })
  .strict();
export type TechPtoSummaryResponse = z.infer<typeof TechPtoSummaryResponseSchema>;

// ----------------------------------------------------------------------------
// 4. Weekly Mon–Fri Timecard Grid & QuickBooks Desktop Payroll Journal
// ----------------------------------------------------------------------------

export const TimecardGridPunchSchema = z
  .object({
    id: UuidSchema,
    entry_kind: z.string().trim().min(1).max(40),
    started_at: IsoDateTimeSchema,
    ended_at: IsoDateTimeSchema.nullable(),
    clocked_minutes: z.number().int().nonnegative(),
    flagged_hours: z.number().nonnegative(),
    override_reason: z.string().max(500).nullable(),
    is_locked_for_payroll: z.boolean(),
  })
  .strict();
export type TimecardGridPunch = z.infer<typeof TimecardGridPunchSchema>;

export const TimecardGridDayCellSchema = z
  .object({
    date: IsoCalendarDateSchema,
    day_label: z.string().trim().min(1).max(16),
    clocked_minutes: z.number().int().nonnegative(),
    break_minutes: z.number().int().nonnegative(),
    flagged_hours_hundredths: z.number().int().nonnegative(),
    sick_minutes: z.number().int().nonnegative(),
    vacation_minutes: z.number().int().nonnegative(),
    has_open_punch: z.boolean(),
    punches: z.array(TimecardGridPunchSchema),
  })
  .strict();
export type TimecardGridDayCell = z.infer<typeof TimecardGridDayCellSchema>;

export const TimecardGridEmployeeRowSchema = z
  .object({
    user_id: UuidSchema,
    employee_name: z.string().trim().min(1).max(160),
    role_code: RoleCodeSchema,
    pay_plan_type: PayPlanTypeSchema.nullable(),
    total_clocked_minutes: z.number().int().nonnegative(),
    total_break_minutes: z.number().int().nonnegative(),
    total_flagged_hours_hundredths: z.number().int().nonnegative(),
    total_sick_minutes: z.number().int().nonnegative(),
    total_vacation_minutes: z.number().int().nonnegative(),
    open_punch_count: z.number().int().nonnegative(),
    days: z.array(TimecardGridDayCellSchema),
  })
  .strict();
export type TimecardGridEmployeeRow = z.infer<typeof TimecardGridEmployeeRowSchema>;

export const WeeklyTimecardGridResponseSchema = z
  .object({
    period_start: IsoCalendarDateSchema,
    period_end: IsoCalendarDateSchema,
    payday_date: IsoCalendarDateSchema,
    prep_cutoff_date: IsoCalendarDateSchema,
    weekend_punch_count: z.number().int().nonnegative(),
    open_punch_total: z.number().int().nonnegative(),
    days: z.array(
      z
        .object({
          date: IsoCalendarDateSchema,
          day_label: z.string().trim().min(1).max(16),
        })
        .strict(),
    ),
    employees: z.array(TimecardGridEmployeeRowSchema),
  })
  .strict();
export type WeeklyTimecardGridResponse = z.infer<
  typeof WeeklyTimecardGridResponseSchema
>;

export const BookkeeperPatchTimeEntryBodySchema = z
  .object({
    started_at: IsoDateTimeSchema.optional(),
    ended_at: IsoDateTimeSchema.nullable().optional(),
    clocked_minutes: z.number().int().min(0).max(1440).optional(),
    override_reason: z.string().trim().min(2).max(500),
  })
  .strict();
export type BookkeeperPatchTimeEntryBody = z.infer<
  typeof BookkeeperPatchTimeEntryBodySchema
>;

export const BookkeeperCreateTimeEntryBodySchema = z
  .object({
    user_id: UuidSchema,
    entry_kind: z.enum(['SHIFT_CLOCK', 'REST_BREAK', 'MEAL_BREAK', 'NON_PRODUCTIVE_BREAK']),
    started_at: IsoDateTimeSchema,
    ended_at: IsoDateTimeSchema,
    override_reason: z.string().trim().min(2).max(500),
  })
  .strict()
  .refine(
    (data) => Date.parse(data.ended_at) >= Date.parse(data.started_at),
    'ended_at must be on or after started_at',
  );
export type BookkeeperCreateTimeEntryBody = z.infer<
  typeof BookkeeperCreateTimeEntryBodySchema
>;

export const QbdPayrollJournalLineSchema = z
  .object({
    account_name: z.string().trim().min(1).max(120),
    memo: z.string().trim().min(1).max(240),
    debit_cents: NonNegativeCentsSchema,
    credit_cents: NonNegativeCentsSchema,
  })
  .strict();
export type QbdPayrollJournalLine = z.infer<typeof QbdPayrollJournalLineSchema>;

export const QbdPayrollJournalResponseSchema = z
  .object({
    payroll_period_id: UuidSchema,
    period_start: IsoCalendarDateSchema,
    period_end: IsoCalendarDateSchema,
    payday_date: IsoCalendarDateSchema,
    status: PayrollPeriodStatusSchema,
    total_debits_cents: NonNegativeCentsSchema,
    total_credits_cents: NonNegativeCentsSchema,
    balanced: z.literal(true),
    lines: z.array(QbdPayrollJournalLineSchema),
  })
  .strict();
export type QbdPayrollJournalResponse = z.infer<typeof QbdPayrollJournalResponseSchema>;
