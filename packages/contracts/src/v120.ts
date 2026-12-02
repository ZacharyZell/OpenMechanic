import { z } from 'zod';
import {
  IsoDateTimeSchema,
  NonNegativeCentsSchema,
  UuidSchema,
} from './entities.js';
import {
  JobApprovalStatusSchema,
  JobOptionTierSchema,
  LineTypeSchema,
  OldPartsReturnPrefSchema,
  PartConditionSchema,
  RoRevisionStatusSchema,
  RoRevisionTypeSchema,
} from './enums.js';

// ============================================================================
// V1.20 Commercial Fleet Portal, PM Schedules & Consolidated Billing
// ============================================================================

export const MAX_FLEET_PO_LEN = 80;
export const MAX_FLEET_PO_REGEX_LEN = 128;
export const MAX_FLEET_PORTAL_LABEL_LEN = 120;

export const FleetPmTierValues = [
  'PM_A',
  'PM_B',
  'PM_C',
  'DOT_ANNUAL',
  'CUSTOM',
] as const;
export const FleetPmTierSchema = z.enum(FleetPmTierValues);
export type FleetPmTier = z.infer<typeof FleetPmTierSchema>;

export const FleetPmStatusValues = ['OVERDUE', 'DUE_SOON', 'OK'] as const;
export const FleetPmStatusSchema = z.enum(FleetPmStatusValues);
export type FleetPmStatus = z.infer<typeof FleetPmStatusSchema>;

export const FleetDotStatusValues = [
  'EXPIRED',
  'EXPIRING_30D',
  'COMPLIANT',
  'NOT_TRACKED',
] as const;
export const FleetDotStatusSchema = z.enum(FleetDotStatusValues);
export type FleetDotStatus = z.infer<typeof FleetDotStatusSchema>;

export const FleetPoDecisionValues = ['APPROVED', 'DECLINED'] as const;
export const FleetPoDecisionSchema = z.enum(FleetPoDecisionValues);
export type FleetPoDecision = z.infer<typeof FleetPoDecisionSchema>;

const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD date');

const NullableEmailSchema = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
  z.string().trim().email().nullable().optional(),
);

// ----------------------------------------------------------------------------
// 1. Staff Fleet Policy, PM Rules, Tokens, Statements & DOT Compliance
// ----------------------------------------------------------------------------

export const FleetPolicyUpsertBodySchema = z
  .object({
    po_required: z.boolean(),
    po_regex_pattern: z.string().trim().max(MAX_FLEET_PO_REGEX_LEN).nullable().optional(),
    auto_approve_cap_cents: NonNegativeCentsSchema.nullable().optional(),
    require_dot_tracking: z.boolean().optional(),
    pm_due_soon_miles: z.number().int().min(0).max(10000).optional(),
    pm_due_soon_days: z.number().int().min(0).max(180).optional(),
    dot_expiring_window_days: z.number().int().min(1).max(180).optional(),
    fleet_manager_name: z.string().trim().max(120).nullable().optional(),
    fleet_manager_phone: z.string().trim().max(40).nullable().optional(),
    fleet_manager_email: NullableEmailSchema,
    billing_cycle_day: z.number().int().min(1).max(28).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    net_terms_days: z.number().int().min(0).max(365).optional(),
    credit_limit_cents: NonNegativeCentsSchema.nullable().optional(),
    billing_email: NullableEmailSchema,
    account_code: z.string().trim().max(64).nullable().optional(),
  })
  .strict();
export type FleetPolicyUpsertBody = z.infer<typeof FleetPolicyUpsertBodySchema>;

export const FleetAccountPolicySchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  customer_id: UuidSchema,
  po_required: z.boolean(),
  po_regex_pattern: z.string().nullable(),
  auto_approve_cap_cents: z.number().int().nullable(),
  require_dot_tracking: z.boolean(),
  pm_due_soon_miles: z.number().int(),
  pm_due_soon_days: z.number().int(),
  dot_expiring_window_days: z.number().int(),
  fleet_manager_name: z.string().nullable(),
  fleet_manager_phone: z.string().nullable(),
  fleet_manager_email: z.string().nullable(),
  billing_cycle_day: z.number().int(),
  notes: z.string().nullable(),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
});
export type FleetAccountPolicy = z.infer<typeof FleetAccountPolicySchema>;

export const CreateFleetPmRuleBodySchema = z
  .object({
    pm_tier: FleetPmTierSchema,
    title: z.string().trim().min(1).max(160),
    canned_job_id: UuidSchema.nullable().optional(),
    interval_miles: z.number().int().positive().nullable().optional(),
    interval_days: z.number().int().positive().nullable().optional(),
    last_service_odometer: z.number().int().nonnegative().nullable().optional(),
    last_service_date: IsoCalendarDateSchema.nullable().optional(),
    next_due_mileage: z.number().int().nonnegative().nullable().optional(),
    next_due_date: IsoCalendarDateSchema.nullable().optional(),
    dot_inspection_tracked: z.boolean().optional().default(false),
    dot_last_inspected_date: IsoCalendarDateSchema.nullable().optional(),
    dot_annual_due_date: IsoCalendarDateSchema.nullable().optional(),
    dot_inspector_name: z.string().trim().max(120).nullable().optional(),
    dot_decal_number: z.string().trim().max(64).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.interval_miles != null ||
      data.interval_days != null ||
      data.dot_inspection_tracked === true,
    'At least one of interval_miles, interval_days, or dot_inspection_tracked = true is required',
  );
export type CreateFleetPmRuleBody = z.infer<typeof CreateFleetPmRuleBodySchema>;

export const UpdateFleetPmRuleBodySchema = z
  .object({
    pm_tier: FleetPmTierSchema.optional(),
    title: z.string().trim().min(1).max(160).optional(),
    canned_job_id: UuidSchema.nullable().optional(),
    interval_miles: z.number().int().positive().nullable().optional(),
    interval_days: z.number().int().positive().nullable().optional(),
    last_service_odometer: z.number().int().nonnegative().nullable().optional(),
    last_service_date: IsoCalendarDateSchema.nullable().optional(),
    next_due_mileage: z.number().int().nonnegative().nullable().optional(),
    next_due_date: IsoCalendarDateSchema.nullable().optional(),
    dot_inspection_tracked: z.boolean().optional(),
    dot_last_inspected_date: IsoCalendarDateSchema.nullable().optional(),
    dot_annual_due_date: IsoCalendarDateSchema.nullable().optional(),
    dot_inspector_name: z.string().trim().max(120).nullable().optional(),
    dot_decal_number: z.string().trim().max(64).nullable().optional(),
    is_active: z.boolean().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type UpdateFleetPmRuleBody = z.infer<typeof UpdateFleetPmRuleBodySchema>;

export const MarkFleetPmServicedBodySchema = z
  .object({
    service_date: IsoCalendarDateSchema,
    service_odometer: z.number().int().nonnegative().nullable().optional(),
    ro_id: UuidSchema.nullable().optional(),
    dot_inspector_name: z.string().trim().max(120).nullable().optional(),
    dot_decal_number: z.string().trim().max(64).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type MarkFleetPmServicedBody = z.infer<typeof MarkFleetPmServicedBodySchema>;

export const CreateFleetPortalTokenBodySchema = z
  .object({
    label: z.string().trim().min(1).max(MAX_FLEET_PORTAL_LABEL_LEN).optional().default('Fleet Manager Portal'),
    recipient_name: z.string().trim().max(120).nullable().optional(),
    recipient_email: NullableEmailSchema,
    can_approve_estimates: z.boolean().optional().default(true),
    can_view_statements: z.boolean().optional().default(true),
    can_view_dot_compliance: z.boolean().optional().default(true),
    expires_in_days: z.number().int().min(1).max(365).optional().default(30),
  })
  .strict();
export type CreateFleetPortalTokenBody = z.infer<typeof CreateFleetPortalTokenBodySchema>;

export const FleetPortalTokenMetaSchema = z.object({
  id: UuidSchema,
  customer_id: UuidSchema,
  label: z.string(),
  recipient_name: z.string().nullable(),
  recipient_email: z.string().nullable(),
  can_approve_estimates: z.boolean(),
  can_view_statements: z.boolean(),
  can_view_dot_compliance: z.boolean(),
  expires_at: IsoDateTimeSchema,
  revoked_at: IsoDateTimeSchema.nullable(),
  last_viewed_at: IsoDateTimeSchema.nullable(),
  created_at: IsoDateTimeSchema,
});
export type FleetPortalTokenMeta = z.infer<typeof FleetPortalTokenMetaSchema>;

export const FleetPortalApprovalBodySchema = z
  .object({
    ro_id: UuidSchema,
    ro_revision_id: UuidSchema,
    decision: FleetPoDecisionSchema,
    fleet_po_number: z.string().trim().max(MAX_FLEET_PO_LEN).nullable().optional(),
    authorizer_name: z.string().trim().min(1).max(120),
    authorizer_contact: z.string().trim().min(1).max(160),
    old_parts_return_ack: z.union([z.boolean(), OldPartsReturnPrefSchema]).optional().default(false),
    old_parts_return_pref: OldPartsReturnPrefSchema.optional(),
    authorized_job_ids: z.array(UuidSchema).optional(),
    declined_job_ids: z.array(UuidSchema).optional(),
    confirm_over_cap: z.boolean().optional().default(false),
    notes: z.string().trim().max(500).nullable().optional(),
    idempotency_key: z.string().trim().min(1).max(160).optional(),
  })
  .strict();
export type FleetPortalApprovalBody = z.infer<typeof FleetPortalApprovalBodySchema>;

export const FleetPortalAuthorizeBodySchema = FleetPortalApprovalBodySchema;
export type FleetPortalAuthorizeBody = FleetPortalApprovalBody;

export const FleetPoAuthorizationSchema = z.object({
  id: UuidSchema,
  ro_id: UuidSchema,
  ro_number: z.number().int().positive().optional(),
  ro_revision_id: UuidSchema,
  authorization_event_id: UuidSchema.nullable(),
  fleet_portal_token_id: UuidSchema.nullable(),
  fleet_po_number: z.string().nullable(),
  authorizer_name: z.string(),
  authorizer_contact: z.string(),
  authorized_total_cents: NonNegativeCentsSchema,
  policy_cap_cents: NonNegativeCentsSchema.nullable(),
  exceeded_auto_approve_cap: z.boolean(),
  credit_limit_override: z.boolean(),
  decision: FleetPoDecisionSchema,
  notes: z.string().nullable(),
  authorized_at: IsoDateTimeSchema,
});
export type FleetPoAuthorization = z.infer<typeof FleetPoAuthorizationSchema>;

// ----------------------------------------------------------------------------
// 2. Strict Customer/Fleet-Facing Portal Snapshot DTOs (.strict())
// ----------------------------------------------------------------------------

export const FleetPortalLineItemDTOSchema = z
  .object({
    id: UuidSchema,
    line_type: LineTypeSchema,
    part_condition: PartConditionSchema,
    description: z.string().min(1),
    sku: z.string().nullable(),
    brand: z.string().nullable(),
    qty: z.number().nonnegative(),
    billed_hours: z.number().nonnegative(),
    unit_price_cents: NonNegativeCentsSchema,
    core_price_cents: NonNegativeCentsSchema,
    discount_cents: NonNegativeCentsSchema,
    line_subtotal_cents: NonNegativeCentsSchema,
    is_taxable: z.boolean(),
    sort_order: z.number().int(),
  })
  .strict();
export type FleetPortalLineItemDTO = z.infer<typeof FleetPortalLineItemDTOSchema>;

export const FleetPortalJobDTOSchema = z
  .object({
    id: UuidSchema,
    option_group_id: z.string().nullable(),
    option_tier: JobOptionTierSchema,
    title: z.string().min(1),
    customer_description: z.string().nullable(),
    approval_status: JobApprovalStatusSchema,
    sort_order: z.number().int(),
    line_items: z.array(FleetPortalLineItemDTOSchema),
  })
  .strict();
export type FleetPortalJobDTO = z.infer<typeof FleetPortalJobDTOSchema>;

export const FleetPortalPendingApprovalDTOSchema = z
  .object({
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    ro_revision_id: UuidSchema,
    revision_number: z.number().int().positive(),
    revision_type: RoRevisionTypeSchema,
    status: RoRevisionStatusSchema,
    vehicle_id: UuidSchema,
    vehicle_label: z.string().min(1),
    vin: z.string().nullable(),
    license_plate: z.string().nullable(),
    odometer_in: z.number().int().nullable(),
    customer_concern: z.string().nullable(),
    fleet_po_number: z.string().nullable(),
    promised_at: IsoDateTimeSchema.nullable(),
    parts_subtotal_cents: NonNegativeCentsSchema,
    labor_subtotal_cents: NonNegativeCentsSchema,
    sublet_subtotal_cents: NonNegativeCentsSchema,
    fees_subtotal_cents: NonNegativeCentsSchema,
    cores_subtotal_cents: NonNegativeCentsSchema,
    discount_cents: NonNegativeCentsSchema,
    tax_cents: NonNegativeCentsSchema,
    grand_total_cents: NonNegativeCentsSchema,
    within_auto_approve_cap: z.boolean(),
    over_cap_cents: NonNegativeCentsSchema,
    exceeds_credit_limit: z.boolean(),
    created_at: IsoDateTimeSchema,
    jobs: z.array(FleetPortalJobDTOSchema),
  })
  .strict();
export type FleetPortalPendingApprovalDTO = z.infer<typeof FleetPortalPendingApprovalDTOSchema>;

export const FleetPortalPmRuleDTOSchema = z
  .object({
    id: UuidSchema,
    pm_tier: FleetPmTierSchema,
    title: z.string().min(1),
    interval_miles: z.number().int().positive().nullable(),
    interval_days: z.number().int().positive().nullable(),
    last_service_odometer: z.number().int().nonnegative().nullable(),
    last_service_date: IsoCalendarDateSchema.nullable(),
    next_due_mileage: z.number().int().nonnegative().nullable(),
    next_due_date: IsoCalendarDateSchema.nullable(),
    pm_status: FleetPmStatusSchema,
    miles_remaining: z.number().int().nullable(),
    days_remaining: z.number().int().nullable(),
    dot_inspection_tracked: z.boolean(),
    dot_last_inspected_date: IsoCalendarDateSchema.nullable(),
    dot_annual_due_date: IsoCalendarDateSchema.nullable(),
    dot_status: FleetDotStatusSchema,
    dot_days_remaining: z.number().int().nullable(),
    dot_inspector_name: z.string().nullable(),
    dot_decal_number: z.string().nullable(),
  })
  .strict();
export type FleetPortalPmRuleDTO = z.infer<typeof FleetPortalPmRuleDTOSchema>;

export const FleetPortalVehicleDTOSchema = z
  .object({
    id: UuidSchema,
    year: z.number().int().nullable(),
    make: z.string().nullable(),
    model: z.string().nullable(),
    trim: z.string().nullable(),
    vin: z.string().nullable(),
    license_plate: z.string().nullable(),
    plate_state: z.string().nullable(),
    odometer_last: z.number().int().nullable(),
    odometer_unit: z.string(),
    worst_pm_status: FleetPmStatusSchema,
    dot_status: FleetDotStatusSchema,
    dot_annual_due_date: IsoCalendarDateSchema.nullable(),
    active_ro: z
      .object({
        id: UuidSchema,
        ro_number: z.number().int().positive(),
        lane_status: z.string(),
        status_label: z.string(),
      })
      .nullable()
      .optional(),
    pm_rules: z.array(FleetPortalPmRuleDTOSchema),
  })
  .strict();
export type FleetPortalVehicleDTO = z.infer<typeof FleetPortalVehicleDTOSchema>;

export const FleetPortalStatementInvoiceDTOSchema = z
  .object({
    invoice_id: UuidSchema,
    invoice_number: z.number().int().positive(),
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    fleet_po_number: z.string().nullable(),
    vehicle_label: z.string().nullable(),
    vin: z.string().nullable(),
    license_plate: z.string().nullable(),
    finalized_at: IsoDateTimeSchema.nullable(),
    ar_due_date: IsoCalendarDateSchema.nullable(),
    days_past_due: z.number().int().nonnegative(),
    status: z.string(),
    grand_total_cents: NonNegativeCentsSchema,
    amount_paid_cents: NonNegativeCentsSchema,
    balance_due_cents: NonNegativeCentsSchema,
  })
  .strict();

export const FleetPortalStatementPaymentDTOSchema = z
  .object({
    payment_id: UuidSchema,
    invoice_id: UuidSchema,
    invoice_number: z.number().int().positive(),
    amount_cents: NonNegativeCentsSchema,
    tender_type: z.string(),
    reference: z.string().nullable(),
    paid_at: IsoDateTimeSchema,
  })
  .strict();

export const FleetPortalStatementDTOSchema = z
  .object({
    total_ar_cents: NonNegativeCentsSchema,
    open_invoice_count: z.number().int().nonnegative(),
    credit_limit_cents: NonNegativeCentsSchema.nullable(),
    available_credit_cents: NonNegativeCentsSchema.nullable(),
    net_terms_days: z.number().int().nonnegative(),
    aging: z
      .object({
        current_cents: NonNegativeCentsSchema,
        days_1_30_cents: NonNegativeCentsSchema,
        days_31_60_cents: NonNegativeCentsSchema,
        days_61_90_cents: NonNegativeCentsSchema,
        days_90_plus_cents: NonNegativeCentsSchema,
      })
      .strict(),
    open_invoices: z.array(FleetPortalStatementInvoiceDTOSchema),
    recent_payments: z.array(FleetPortalStatementPaymentDTOSchema),
  })
  .strict();
export type FleetPortalStatementDTO = z.infer<typeof FleetPortalStatementDTOSchema>;

export const FleetPortalPoAuthHistoryDTOSchema = z
  .object({
    id: UuidSchema,
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    fleet_po_number: z.string().nullable(),
    authorizer_name: z.string(),
    authorized_total_cents: NonNegativeCentsSchema,
    decision: FleetPoDecisionSchema,
    exceeded_auto_approve_cap: z.boolean(),
    authorized_at: IsoDateTimeSchema,
  })
  .strict();
export type FleetPortalPoAuthHistoryDTO = z.infer<typeof FleetPortalPoAuthHistoryDTOSchema>;

export const FleetPortalSnapshotDTOSchema = z
  .object({
    shop: z
      .object({
        name: z.string().min(1),
        phone: z.string().nullable(),
        address: z.string().nullable(),
        compliance_profile: z.string(),
        state_reg_label: z.string().nullable(),
        state_reg_number: z.string().nullable(),
      })
      .strict(),
    fleet_account: z
      .object({
        id: UuidSchema,
        display_name: z.string().min(1),
        company_name: z.string().nullable(),
        account_code: z.string().nullable(),
        billing_email: z.string().nullable(),
        net_terms_days: z.number().int().nonnegative(),
        credit_limit_cents: NonNegativeCentsSchema.nullable(),
        open_ar_cents: NonNegativeCentsSchema,
        utilization_bps: z.number().int().nonnegative(),
      })
      .strict(),
    permissions: z
      .object({
        can_approve_estimates: z.boolean(),
        can_view_statements: z.boolean(),
        can_view_dot_compliance: z.boolean(),
        expires_at: IsoDateTimeSchema,
      })
      .strict(),
    policy: z
      .object({
        po_required: z.boolean(),
        po_regex_pattern: z.string().nullable(),
        auto_approve_cap_cents: NonNegativeCentsSchema.nullable(),
        require_dot_tracking: z.boolean(),
        pm_due_soon_miles: z.number().int().nonnegative(),
        pm_due_soon_days: z.number().int().nonnegative(),
        dot_expiring_window_days: z.number().int().positive(),
        fleet_manager_name: z.string().nullable(),
        fleet_manager_phone: z.string().nullable(),
      })
      .strict(),
    summary: z
      .object({
        vehicle_count: z.number().int().nonnegative(),
        pending_approval_count: z.number().int().nonnegative(),
        overdue_pm_count: z.number().int().nonnegative(),
        due_soon_pm_count: z.number().int().nonnegative(),
        dot_expired_count: z.number().int().nonnegative(),
        dot_expiring_30d_count: z.number().int().nonnegative(),
      })
      .strict(),
    pending_approvals: z.array(FleetPortalPendingApprovalDTOSchema),
    vehicles: z.array(FleetPortalVehicleDTOSchema),
    statement: FleetPortalStatementDTOSchema.nullable(),
    po_authorizations: z.array(FleetPortalPoAuthHistoryDTOSchema),
  })
  .strict();
export type FleetPortalSnapshotDTO = z.infer<typeof FleetPortalSnapshotDTOSchema>;

export const FleetConsolidatedStatementDtoSchema = FleetPortalStatementDTOSchema;
export type FleetConsolidatedStatementDto = FleetPortalStatementDTO;

export const FleetDotComplianceSummaryDtoSchema = z.object({
  shop_name: z.string(),
  account_id: UuidSchema,
  account_name: z.string(),
  account_code: z.string().nullable(),
  generated_at: IsoDateTimeSchema,
  summary: z.object({
    total_vehicles: z.number().int().nonnegative(),
    compliant_count: z.number().int().nonnegative(),
    expiring_30d_count: z.number().int().nonnegative(),
    expired_count: z.number().int().nonnegative(),
    not_tracked_count: z.number().int().nonnegative(),
  }),
  vehicles: z.array(FleetPortalVehicleDTOSchema),
});
export type FleetDotComplianceSummaryDto = z.infer<typeof FleetDotComplianceSummaryDtoSchema>;

export const FleetPortalInvoiceDetailDtoSchema = z
  .object({
    invoice: FleetPortalStatementInvoiceDTOSchema.extend({
      parts_subtotal_cents: NonNegativeCentsSchema,
      labor_subtotal_cents: NonNegativeCentsSchema,
      sublet_subtotal_cents: NonNegativeCentsSchema,
      fees_subtotal_cents: NonNegativeCentsSchema,
      cores_subtotal_cents: NonNegativeCentsSchema,
      discount_cents: NonNegativeCentsSchema,
      tax_cents: NonNegativeCentsSchema,
    }).strict(),
    ro: z
      .object({
        id: UuidSchema,
        ro_number: z.number().int().positive(),
        fleet_po_number: z.string().nullable(),
        customer_concern: z.string().nullable(),
        odometer_in: z.number().int().nullable(),
        odometer_out: z.number().int().nullable(),
      })
      .strict(),
    vehicle: z
      .object({
        id: UuidSchema,
        year: z.number().int().nullable(),
        make: z.string().nullable(),
        model: z.string().nullable(),
        vin: z.string().nullable(),
        license_plate: z.string().nullable(),
      })
      .strict()
      .nullable(),
    lines: z.array(FleetPortalLineItemDTOSchema),
    payments: z.array(FleetPortalStatementPaymentDTOSchema),
  })
  .strict();
export type FleetPortalInvoiceDetailDto = z.infer<typeof FleetPortalInvoiceDetailDtoSchema>;

export interface RawFleetPortalSource {
  shop: Record<string, unknown>;
  fleet_account: Record<string, unknown>;
  permissions: {
    can_approve_estimates: boolean;
    can_view_statements: boolean;
    can_view_dot_compliance: boolean;
    expires_at: string;
  };
  policy: Record<string, unknown>;
  summary: Record<string, unknown>;
  pending_approvals: Array<Record<string, unknown>>;
  vehicles: Array<Record<string, unknown>>;
  statement: Record<string, unknown> | null;
  po_authorizations: Array<Record<string, unknown>>;
}

/**
 * Pure allowlisting redactor for unauthenticated Fleet Manager Portal responses.
 * Strips all internal wholesale cost, GP%/margin, vendor IDs, flagged_hours, tech_note,
 * token_hash, encrypted credentials, and enforces statement/DOT permission flags.
 */
export function toFleetPortalSnapshotDTO(raw: RawFleetPortalSource): FleetPortalSnapshotDTO {
  const canViewStatements = Boolean(raw.permissions.can_view_statements);
  const canViewDot = Boolean(raw.permissions.can_view_dot_compliance);

  const projected = {
    shop: {
      name: raw.shop.name,
      phone: raw.shop.phone ?? null,
      address: raw.shop.address ?? null,
      compliance_profile: raw.shop.compliance_profile,
      state_reg_label: raw.shop.state_reg_label ?? null,
      state_reg_number: raw.shop.state_reg_number ?? null,
    },
    fleet_account: {
      id: raw.fleet_account.id,
      display_name: raw.fleet_account.display_name,
      company_name: raw.fleet_account.company_name ?? null,
      account_code: raw.fleet_account.account_code ?? null,
      billing_email: raw.fleet_account.billing_email ?? null,
      net_terms_days: raw.fleet_account.net_terms_days ?? 0,
      credit_limit_cents: raw.fleet_account.credit_limit_cents ?? null,
      open_ar_cents: raw.fleet_account.open_ar_cents ?? 0,
      utilization_bps: raw.fleet_account.utilization_bps ?? 0,
    },
    permissions: {
      can_approve_estimates: Boolean(raw.permissions.can_approve_estimates),
      can_view_statements: canViewStatements,
      can_view_dot_compliance: canViewDot,
      expires_at: raw.permissions.expires_at,
    },
    policy: {
      po_required: Boolean(raw.policy.po_required),
      po_regex_pattern: raw.policy.po_regex_pattern ?? null,
      auto_approve_cap_cents: raw.policy.auto_approve_cap_cents ?? null,
      require_dot_tracking: Boolean(raw.policy.require_dot_tracking),
      pm_due_soon_miles: raw.policy.pm_due_soon_miles ?? 500,
      pm_due_soon_days: raw.policy.pm_due_soon_days ?? 14,
      dot_expiring_window_days: raw.policy.dot_expiring_window_days ?? 30,
      fleet_manager_name: raw.policy.fleet_manager_name ?? null,
      fleet_manager_phone: raw.policy.fleet_manager_phone ?? null,
    },
    summary: {
      vehicle_count: raw.summary.vehicle_count ?? raw.vehicles.length,
      pending_approval_count:
        raw.summary.pending_approval_count ?? raw.pending_approvals.length,
      overdue_pm_count: raw.summary.overdue_pm_count ?? 0,
      due_soon_pm_count: raw.summary.due_soon_pm_count ?? 0,
      dot_expired_count: canViewDot ? (raw.summary.dot_expired_count ?? 0) : 0,
      dot_expiring_30d_count: canViewDot ? (raw.summary.dot_expiring_30d_count ?? 0) : 0,
    },
    pending_approvals: raw.pending_approvals.map((pa) => ({
      ro_id: pa.ro_id,
      ro_number: pa.ro_number,
      ro_revision_id: pa.ro_revision_id,
      revision_number: pa.revision_number,
      revision_type: pa.revision_type,
      status: pa.status,
      vehicle_id: pa.vehicle_id,
      vehicle_label: pa.vehicle_label,
      vin: pa.vin ?? null,
      license_plate: pa.license_plate ?? null,
      odometer_in: pa.odometer_in ?? null,
      customer_concern: pa.customer_concern ?? null,
      fleet_po_number: pa.fleet_po_number ?? null,
      promised_at: pa.promised_at ?? null,
      parts_subtotal_cents: pa.parts_subtotal_cents ?? 0,
      labor_subtotal_cents: pa.labor_subtotal_cents ?? 0,
      sublet_subtotal_cents: pa.sublet_subtotal_cents ?? 0,
      fees_subtotal_cents: pa.fees_subtotal_cents ?? 0,
      cores_subtotal_cents: pa.cores_subtotal_cents ?? 0,
      discount_cents: pa.discount_cents ?? 0,
      tax_cents: pa.tax_cents ?? 0,
      grand_total_cents: pa.grand_total_cents ?? 0,
      within_auto_approve_cap: Boolean(pa.within_auto_approve_cap),
      over_cap_cents: pa.over_cap_cents ?? 0,
      exceeds_credit_limit: Boolean(pa.exceeds_credit_limit),
      created_at: pa.created_at,
      jobs: ((pa.jobs as Array<Record<string, unknown>> | undefined) ?? []).map((job) => ({
        id: job.id,
        option_group_id: job.option_group_id ?? null,
        option_tier: job.option_tier ?? 'SINGLE',
        title: job.title,
        customer_description: job.customer_description ?? null,
        approval_status: job.approval_status,
        sort_order: job.sort_order ?? 0,
        // NOTE: tech_note is NEVER included
        line_items: (
          (job.line_items as Array<Record<string, unknown>> | undefined) ?? []
        ).map((li) => ({
          id: li.id,
          line_type: li.line_type,
          part_condition: li.part_condition ?? 'NONE',
          description: li.description,
          sku: li.sku ?? null,
          brand: li.brand ?? null,
          qty: li.qty,
          billed_hours: li.billed_hours ?? 0,
          unit_price_cents: li.unit_price_cents,
          core_price_cents: li.core_price_cents ?? 0,
          discount_cents: li.discount_cents ?? 0,
          line_subtotal_cents: li.line_subtotal_cents,
          is_taxable: Boolean(li.is_taxable),
          sort_order: li.sort_order ?? 0,
          // NOTE: unit_cost_cents, core_cost_cents, vendor_id, flagged_hours, gp_percent NEVER included
        })),
      })),
    })),
    vehicles: raw.vehicles.map((veh) => ({
      id: veh.id,
      year: veh.year ?? null,
      make: veh.make ?? null,
      model: veh.model ?? null,
      trim: veh.trim ?? null,
      vin: veh.vin ?? null,
      license_plate: veh.license_plate ?? null,
      plate_state: veh.plate_state ?? null,
      odometer_last: veh.odometer_last ?? null,
      odometer_unit: veh.odometer_unit ?? 'MI',
      worst_pm_status: veh.worst_pm_status ?? 'OK',
      dot_status: canViewDot ? (veh.dot_status ?? 'NOT_TRACKED') : 'NOT_TRACKED',
      dot_annual_due_date: canViewDot ? (veh.dot_annual_due_date ?? null) : null,
      pm_rules: ((veh.pm_rules as Array<Record<string, unknown>> | undefined) ?? []).map(
        (rule) => ({
          id: rule.id,
          pm_tier: rule.pm_tier,
          title: rule.title,
          interval_miles: rule.interval_miles ?? null,
          interval_days: rule.interval_days ?? null,
          last_service_odometer: rule.last_service_odometer ?? null,
          last_service_date: rule.last_service_date ?? null,
          next_due_mileage: rule.next_due_mileage ?? null,
          next_due_date: rule.next_due_date ?? null,
          pm_status: rule.pm_status ?? 'OK',
          miles_remaining: rule.miles_remaining ?? null,
          days_remaining: rule.days_remaining ?? null,
          dot_inspection_tracked: canViewDot ? Boolean(rule.dot_inspection_tracked) : false,
          dot_last_inspected_date: canViewDot ? (rule.dot_last_inspected_date ?? null) : null,
          dot_annual_due_date: canViewDot ? (rule.dot_annual_due_date ?? null) : null,
          dot_status: canViewDot ? (rule.dot_status ?? 'NOT_TRACKED') : 'NOT_TRACKED',
          dot_days_remaining: canViewDot ? (rule.dot_days_remaining ?? null) : null,
          dot_inspector_name: canViewDot ? (rule.dot_inspector_name ?? null) : null,
          dot_decal_number: canViewDot ? (rule.dot_decal_number ?? null) : null,
        }),
      ),
    })),
    statement:
      canViewStatements && raw.statement
        ? {
            total_ar_cents: raw.statement.total_ar_cents ?? 0,
            open_invoice_count: raw.statement.open_invoice_count ?? 0,
            credit_limit_cents: raw.statement.credit_limit_cents ?? null,
            available_credit_cents: raw.statement.available_credit_cents ?? null,
            net_terms_days: raw.statement.net_terms_days ?? 0,
            aging: {
              current_cents:
                (raw.statement.aging as Record<string, unknown> | undefined)?.current_cents ?? 0,
              days_1_30_cents:
                (raw.statement.aging as Record<string, unknown> | undefined)?.days_1_30_cents ?? 0,
              days_31_60_cents:
                (raw.statement.aging as Record<string, unknown> | undefined)?.days_31_60_cents ?? 0,
              days_61_90_cents:
                (raw.statement.aging as Record<string, unknown> | undefined)?.days_61_90_cents ?? 0,
              days_90_plus_cents:
                (raw.statement.aging as Record<string, unknown> | undefined)?.days_90_plus_cents ??
                0,
            },
            open_invoices: (
              (raw.statement.open_invoices as Array<Record<string, unknown>> | undefined) ?? []
            ).map((inv) => ({
              invoice_id: inv.invoice_id,
              invoice_number: inv.invoice_number,
              ro_id: inv.ro_id,
              ro_number: inv.ro_number,
              fleet_po_number: inv.fleet_po_number ?? null,
              vehicle_label: inv.vehicle_label ?? null,
              vin: inv.vin ?? null,
              license_plate: inv.license_plate ?? null,
              finalized_at: inv.finalized_at ?? null,
              ar_due_date: inv.ar_due_date ?? null,
              days_past_due: inv.days_past_due ?? 0,
              status: inv.status,
              grand_total_cents: inv.grand_total_cents,
              amount_paid_cents: inv.amount_paid_cents,
              balance_due_cents: inv.balance_due_cents,
            })),
            recent_payments: (
              (raw.statement.recent_payments as Array<Record<string, unknown>> | undefined) ?? []
            ).map((pay) => ({
              payment_id: pay.payment_id,
              invoice_id: pay.invoice_id,
              invoice_number: pay.invoice_number,
              amount_cents: pay.amount_cents,
              tender_type: pay.tender_type,
              reference: pay.reference ?? null,
              paid_at: pay.paid_at,
            })),
          }
        : null,
    po_authorizations: raw.po_authorizations.map((auth) => ({
      id: auth.id,
      ro_id: auth.ro_id,
      ro_number: auth.ro_number,
      fleet_po_number: auth.fleet_po_number ?? null,
      authorizer_name: auth.authorizer_name,
      authorized_total_cents: auth.authorized_total_cents,
      decision: auth.decision,
      exceeded_auto_approve_cap: Boolean(auth.exceeded_auto_approve_cap),
      authorized_at: auth.authorized_at,
    })),
  };

  return FleetPortalSnapshotDTOSchema.parse(projected);
}
