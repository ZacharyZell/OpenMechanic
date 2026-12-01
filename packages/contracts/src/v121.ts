import { z } from 'zod';
import {
  IsoDateTimeSchema,
  NonNegativeCentsSchema,
  UuidSchema,
} from './entities.js';
import { PaymentProviderTypeSchema } from './enums.js';

// ============================================================================
// V1.21 Warranty Split Billing, Parts Core & RMA Returns, and Sublet Work Orders
// ============================================================================

export const MIN_SUBLET_GP_FLOOR_BPS = 2000; // 20.00% advisory GP floor

export const PartsCoreReturnStatusValues = [
  'PENDING_REMOVAL',
  'IN_CORE_BIN',
  'AWAITING_PICKUP',
  'SHIPPED_TO_VENDOR',
  'VENDOR_CREDITED',
  'FORFEITED',
  'CUSTOMER_CREDITED',
] as const;
export const PartsCoreReturnStatusSchema = z.enum(PartsCoreReturnStatusValues);
export type PartsCoreReturnStatus = z.infer<typeof PartsCoreReturnStatusSchema>;

export const CoreAgingBucketValues = [
  'OVERDUE',
  'EXPIRING_7D',
  'OPEN',
  'CREDITED',
  'FORFEITED',
] as const;
export const CoreAgingBucketSchema = z.enum(CoreAgingBucketValues);
export type CoreAgingBucket = z.infer<typeof CoreAgingBucketSchema>;

export const PartsRmaClaimTypeValues = [
  'DEFECTIVE_RETURN',
  'WARRANTY_LABOR_CLAIM',
  'WRONG_PART',
  'DAMAGED_IN_TRANSIT',
] as const;
export const PartsRmaClaimTypeSchema = z.enum(PartsRmaClaimTypeValues);
export type PartsRmaClaimType = z.infer<typeof PartsRmaClaimTypeSchema>;

export const PartsRmaClaimStatusValues = [
  'OPEN',
  'SHIPPED',
  'CREDIT_PENDING',
  'CREDITED',
  'DENIED',
] as const;
export const PartsRmaClaimStatusSchema = z.enum(PartsRmaClaimStatusValues);
export type PartsRmaClaimStatus = z.infer<typeof PartsRmaClaimStatusSchema>;

export const ExtendedWarrantyClaimStatusValues = [
  'DRAFT',
  'SUBMITTED',
  'ADJUSTER_REVIEW',
  'APPROVED',
  'SPLIT_PAID',
  'DENIED',
  'CLOSED',
] as const;
export const ExtendedWarrantyClaimStatusSchema = z.enum(ExtendedWarrantyClaimStatusValues);
export type ExtendedWarrantyClaimStatus = z.infer<typeof ExtendedWarrantyClaimStatusSchema>;

export const SubletCategoryValues = [
  'TOWING',
  'ALIGNMENT',
  'GLASS',
  'MACHINE_SHOP',
  'BODY_PAINT',
  'ADAS_CALIBRATION',
  'DIAGNOSTIC',
  'OTHER',
] as const;
export const SubletCategorySchema = z.enum(SubletCategoryValues);
export type SubletCategory = z.infer<typeof SubletCategorySchema>;

export const SubletWorkOrderStatusValues = [
  'REQUESTED',
  'DISPATCHED',
  'COMPLETED',
  'INVOICED_ON_RO',
  'CANCELLED',
] as const;
export const SubletWorkOrderStatusSchema = z.enum(SubletWorkOrderStatusValues);
export type SubletWorkOrderStatus = z.infer<typeof SubletWorkOrderStatusSchema>;

const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD calendar date');

const NullableEmailSchema = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
  z.string().trim().email().nullable().optional(),
);

// ----------------------------------------------------------------------------
// 1. Parts Core Returns Request & DTO Schemas
// ----------------------------------------------------------------------------

export const CreatePartsCoreReturnBodySchema = z
  .object({
    ro_id: UuidSchema.nullable().optional(),
    ro_line_item_id: UuidSchema.nullable().optional(),
    po_id: UuidSchema.nullable().optional(),
    po_line_id: UuidSchema.nullable().optional(),
    vendor_id: UuidSchema.nullable().optional(),
    part_sku: z.string().trim().max(80).nullable().optional(),
    part_description: z.string().trim().min(1).max(240),
    qty: z.number().positive().default(1),
    customer_core_cents: NonNegativeCentsSchema,
    customer_core_tax_cents: NonNegativeCentsSchema.optional().default(0),
    vendor_core_cents: NonNegativeCentsSchema,
    return_deadline_date: IsoCalendarDateSchema,
    status: PartsCoreReturnStatusSchema.optional().default('PENDING_REMOVAL'),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type CreatePartsCoreReturnBody = z.infer<typeof CreatePartsCoreReturnBodySchema>;

export const SyncCoresFromRoBodySchema = z
  .object({
    ro_id: UuidSchema.optional(),
    default_return_window_days: z.number().int().min(1).max(180).default(30),
  })
  .strict();
export type SyncCoresFromRoBody = z.infer<typeof SyncCoresFromRoBodySchema>;

export const PatchPartsCoreReturnBodySchema = z
  .object({
    status: PartsCoreReturnStatusSchema.optional(),
    rma_number: z.string().trim().max(80).nullable().optional(),
    vendor_credit_memo_no: z.string().trim().max(80).nullable().optional(),
    vendor_credited_cents: NonNegativeCentsSchema.optional(),
    pickup_driver_name: z.string().trim().max(120).nullable().optional(),
    return_deadline_date: IsoCalendarDateSchema.optional(),
    issue_customer_credit_memo: z.boolean().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchPartsCoreReturnBody = z.infer<typeof PatchPartsCoreReturnBodySchema>;

export const PartsCoreReturnDtoSchema = z
  .object({
    id: UuidSchema,
    ro_id: UuidSchema.nullable(),
    ro_number: z.number().int().positive().nullable(),
    ro_line_item_id: UuidSchema.nullable(),
    po_id: UuidSchema.nullable(),
    po_line_id: UuidSchema.nullable(),
    vendor_id: UuidSchema.nullable(),
    vendor_name: z.string().nullable(),
    part_sku: z.string().nullable(),
    part_description: z.string(),
    qty: z.number().positive(),
    customer_core_cents: NonNegativeCentsSchema,
    customer_core_tax_cents: NonNegativeCentsSchema,
    vendor_core_cents: NonNegativeCentsSchema,
    vendor_credited_cents: NonNegativeCentsSchema,
    status: PartsCoreReturnStatusSchema,
    aging_status: CoreAgingBucketSchema,
    days_remaining: z.number().int(),
    return_deadline_date: IsoCalendarDateSchema,
    rma_number: z.string().nullable(),
    vendor_credit_memo_no: z.string().nullable(),
    pickup_driver_name: z.string().nullable(),
    credit_memo_id: UuidSchema.nullable(),
    shipped_at: IsoDateTimeSchema.nullable(),
    credited_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type PartsCoreReturnDto = z.infer<typeof PartsCoreReturnDtoSchema>;
export type CoreReturnSummaryDto = PartsCoreReturnDto;

// ----------------------------------------------------------------------------
// 2. Parts RMA & Defective Labor Claims Schemas
// ----------------------------------------------------------------------------

export const CreatePartsRmaClaimBodySchema = z
  .object({
    claim_type: PartsRmaClaimTypeSchema,
    vendor_id: UuidSchema,
    original_ro_id: UuidSchema.nullable().optional(),
    replacement_ro_id: UuidSchema.nullable().optional(),
    ro_line_item_id: UuidSchema.nullable().optional(),
    po_id: UuidSchema.nullable().optional(),
    po_line_id: UuidSchema.nullable().optional(),
    part_sku: z.string().trim().max(80).nullable().optional(),
    part_description: z.string().trim().min(1).max(240),
    qty: z.number().positive().optional().default(1),
    rma_number: z.string().trim().max(80).nullable().optional(),
    tracking_number: z.string().trim().max(120).nullable().optional(),
    failure_reason: z.string().trim().min(1).max(500),
    install_date: IsoCalendarDateSchema.nullable().optional(),
    install_odometer: z.number().int().nonnegative().nullable().optional(),
    failure_odometer: z.number().int().nonnegative().nullable().optional(),
    parts_claim_cents: NonNegativeCentsSchema,
    labor_claim_cents: NonNegativeCentsSchema.optional().default(0),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.install_odometer == null ||
      data.failure_odometer == null ||
      data.failure_odometer >= data.install_odometer,
    'failure_odometer must be greater than or equal to install_odometer',
  );
export type CreatePartsRmaClaimBody = z.infer<typeof CreatePartsRmaClaimBodySchema>;

export const PatchPartsRmaClaimBodySchema = z
  .object({
    status: PartsRmaClaimStatusSchema.optional(),
    rma_number: z.string().trim().max(80).nullable().optional(),
    tracking_number: z.string().trim().max(120).nullable().optional(),
    vendor_credit_memo_no: z.string().trim().max(80).nullable().optional(),
    parts_claim_cents: NonNegativeCentsSchema.optional(),
    labor_claim_cents: NonNegativeCentsSchema.optional(),
    credited_cents: NonNegativeCentsSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchPartsRmaClaimBody = z.infer<typeof PatchPartsRmaClaimBodySchema>;

export const PartsRmaClaimDtoSchema = z
  .object({
    id: UuidSchema,
    claim_number: z.string(),
    claim_type: PartsRmaClaimTypeSchema,
    status: PartsRmaClaimStatusSchema,
    vendor_id: UuidSchema,
    vendor_name: z.string(),
    original_ro_id: UuidSchema.nullable(),
    original_ro_number: z.number().int().positive().nullable(),
    replacement_ro_id: UuidSchema.nullable(),
    part_sku: z.string().nullable(),
    part_description: z.string(),
    qty: z.number().positive(),
    rma_number: z.string().nullable(),
    tracking_number: z.string().nullable(),
    vendor_credit_memo_no: z.string().nullable(),
    failure_reason: z.string(),
    install_date: IsoCalendarDateSchema.nullable(),
    install_odometer: z.number().int().nullable(),
    failure_odometer: z.number().int().nullable(),
    parts_claim_cents: NonNegativeCentsSchema,
    labor_claim_cents: NonNegativeCentsSchema,
    total_claim_cents: NonNegativeCentsSchema,
    credited_cents: NonNegativeCentsSchema,
    variance_cents: z.number().int(),
    recovery_bps: z.number().int().min(0).max(100000),
    submitted_at: IsoDateTimeSchema.nullable(),
    shipped_at: IsoDateTimeSchema.nullable(),
    resolved_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type PartsRmaClaimDto = z.infer<typeof PartsRmaClaimDtoSchema>;

// ----------------------------------------------------------------------------
// 3. Extended Warranty / Service Contract Split Billing Schemas
// ----------------------------------------------------------------------------

export const CreateWarrantyClaimBodySchema = z
  .object({
    ro_id: UuidSchema,
    provider_name: z.string().trim().min(1).max(120),
    contract_number: z.string().trim().min(1).max(80),
    claim_number: z.string().trim().max(80).nullable().optional(),
    adjuster_name: z.string().trim().max(120).nullable().optional(),
    adjuster_phone: z.string().trim().max(40).nullable().optional(),
    adjuster_email: NullableEmailSchema,
    authorization_code: z.string().trim().max(80).nullable().optional(),
    deductible_cents: NonNegativeCentsSchema,
    authorized_labor_rate_cents: NonNegativeCentsSchema.nullable().optional(),
    authorized_parts_cents: NonNegativeCentsSchema,
    authorized_labor_cents: NonNegativeCentsSchema,
    authorized_sublet_cents: NonNegativeCentsSchema.optional().default(0),
    authorized_tax_cents: NonNegativeCentsSchema.optional().default(0),
    status: ExtendedWarrantyClaimStatusSchema.optional().default('DRAFT'),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type CreateWarrantyClaimBody = z.infer<typeof CreateWarrantyClaimBodySchema>;

export const PatchWarrantyClaimBodySchema = z
  .object({
    provider_name: z.string().trim().min(1).max(120).optional(),
    contract_number: z.string().trim().min(1).max(80).optional(),
    claim_number: z.string().trim().max(80).nullable().optional(),
    adjuster_name: z.string().trim().max(120).nullable().optional(),
    adjuster_phone: z.string().trim().max(40).nullable().optional(),
    adjuster_email: NullableEmailSchema,
    authorization_code: z.string().trim().max(80).nullable().optional(),
    deductible_cents: NonNegativeCentsSchema.optional(),
    authorized_labor_rate_cents: NonNegativeCentsSchema.nullable().optional(),
    authorized_parts_cents: NonNegativeCentsSchema.optional(),
    authorized_labor_cents: NonNegativeCentsSchema.optional(),
    authorized_sublet_cents: NonNegativeCentsSchema.optional(),
    authorized_tax_cents: NonNegativeCentsSchema.optional(),
    status: ExtendedWarrantyClaimStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchWarrantyClaimBody = z.infer<typeof PatchWarrantyClaimBodySchema>;

export const WarrantySplitPayBodySchema = z
  .object({
    idempotency_key: z.string().trim().min(1).max(160).optional(),
    warranty_provider: z
      .enum(['ACH', 'CHECK', 'MANUAL_TERMINAL', 'CARD'])
      .optional()
      .default('ACH'),
    warranty_ref_number: z.string().trim().max(120).nullable().optional(),
    collect_customer_share: z.boolean().optional().default(false),
    customer_payment: z
      .object({
        provider: PaymentProviderTypeSchema,
        tender_type: z.enum(['CARD', 'CASH', 'CHECK', 'ACH', 'FLEET_ON_ACCOUNT']),
        card_last4: z.string().regex(/^\d{4}$/).nullable().optional(),
        auth_code: z.string().trim().max(80).nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type WarrantySplitPayBody = z.infer<typeof WarrantySplitPayBodySchema>;

export const WarrantyClaimDtoSchema = z
  .object({
    id: UuidSchema,
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    invoice_id: UuidSchema.nullable(),
    invoice_number: z.number().int().positive().nullable(),
    invoice_status: z.string().nullable(),
    invoice_grand_total_cents: NonNegativeCentsSchema,
    invoice_balance_due_cents: NonNegativeCentsSchema,
    customer_name: z.string(),
    vehicle_label: z.string(),
    provider_name: z.string(),
    contract_number: z.string(),
    claim_number: z.string().nullable(),
    adjuster_name: z.string().nullable(),
    adjuster_phone: z.string().nullable(),
    adjuster_email: z.string().nullable(),
    authorization_code: z.string().nullable(),
    deductible_cents: NonNegativeCentsSchema,
    authorized_labor_rate_cents: NonNegativeCentsSchema.nullable(),
    authorized_parts_cents: NonNegativeCentsSchema,
    authorized_labor_cents: NonNegativeCentsSchema,
    authorized_sublet_cents: NonNegativeCentsSchema,
    authorized_tax_cents: NonNegativeCentsSchema,
    authorized_total_cents: NonNegativeCentsSchema,
    warranty_payable_cents: NonNegativeCentsSchema,
    customer_responsibility_cents: NonNegativeCentsSchema,
    warranty_paid_cents: NonNegativeCentsSchema,
    warranty_payment_id: UuidSchema.nullable(),
    customer_payment_id: UuidSchema.nullable(),
    status: ExtendedWarrantyClaimStatusSchema,
    submitted_at: IsoDateTimeSchema.nullable(),
    approved_at: IsoDateTimeSchema.nullable(),
    split_paid_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type WarrantyClaimDto = z.infer<typeof WarrantyClaimDtoSchema>;

// ----------------------------------------------------------------------------
// 4. Sublet Work Orders & Summary DTO Schemas
// ----------------------------------------------------------------------------

export const CreateSubletWorkOrderBodySchema = z
  .object({
    ro_id: UuidSchema,
    job_id: UuidSchema.nullable().optional(),
    vendor_id: UuidSchema,
    category: SubletCategorySchema,
    description: z.string().trim().min(1).max(240),
    vendor_invoice_no: z.string().trim().max(80).nullable().optional(),
    vendor_cost_cents: NonNegativeCentsSchema,
    customer_price_cents: NonNegativeCentsSchema,
    is_taxable: z.boolean().optional().default(false),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type CreateSubletWorkOrderBody = z.infer<typeof CreateSubletWorkOrderBodySchema>;

export const PatchSubletWorkOrderBodySchema = z
  .object({
    vendor_id: UuidSchema.optional(),
    category: SubletCategorySchema.optional(),
    description: z.string().trim().min(1).max(240).optional(),
    vendor_invoice_no: z.string().trim().max(80).nullable().optional(),
    vendor_cost_cents: NonNegativeCentsSchema.optional(),
    customer_price_cents: NonNegativeCentsSchema.optional(),
    is_taxable: z.boolean().optional(),
    status: SubletWorkOrderStatusSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();
export type PatchSubletWorkOrderBody = z.infer<typeof PatchSubletWorkOrderBodySchema>;

export const SyncSubletToRoBodySchema = z
  .object({
    job_id: UuidSchema.optional(),
  })
  .strict();
export type SyncSubletToRoBody = z.infer<typeof SyncSubletToRoBodySchema>;

export const SubletWorkOrderDtoSchema = z
  .object({
    id: UuidSchema,
    sublet_po_number: z.string(),
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    job_id: UuidSchema.nullable(),
    ro_line_item_id: UuidSchema.nullable(),
    vendor_id: UuidSchema,
    vendor_name: z.string(),
    category: SubletCategorySchema,
    description: z.string(),
    vendor_invoice_no: z.string().nullable(),
    vendor_cost_cents: NonNegativeCentsSchema,
    customer_price_cents: NonNegativeCentsSchema,
    profit_cents: z.number().int(),
    gp_bps: z.number().int(),
    meets_gp_floor: z.boolean(),
    is_taxable: z.boolean(),
    status: SubletWorkOrderStatusSchema,
    dispatched_at: IsoDateTimeSchema.nullable(),
    completed_at: IsoDateTimeSchema.nullable(),
    notes: z.string().nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
  })
  .strict();
export type SubletWorkOrderDto = z.infer<typeof SubletWorkOrderDtoSchema>;

export const WarrantyHubSummaryDtoSchema = z
  .object({
    overdue_cores_count: z.number().int().nonnegative(),
    expiring_cores_count: z.number().int().nonnegative(),
    open_cores_count: z.number().int().nonnegative(),
    unrecovered_core_cents: NonNegativeCentsSchema,
    open_rmas_count: z.number().int().nonnegative(),
    unrecovered_rma_cents: NonNegativeCentsSchema,
    pending_warranty_claims_count: z.number().int().nonnegative(),
    warranty_receivable_cents: NonNegativeCentsSchema,
    active_sublets_count: z.number().int().nonnegative(),
    avg_sublet_gp_bps: z.number().int(),
  })
  .strict();
export type WarrantyHubSummaryDto = z.infer<typeof WarrantyHubSummaryDtoSchema>;
export type WarrantyCoresSummaryDto = WarrantyHubSummaryDto;

export const RoWarrantySubletSummaryDtoSchema = z
  .object({
    ro_id: UuidSchema,
    warranty_claims: z.array(WarrantyClaimDtoSchema),
    sublets: z.array(SubletWorkOrderDtoSchema),
    cores: z.array(PartsCoreReturnDtoSchema),
    rmas: z.array(PartsRmaClaimDtoSchema),
  })
  .strict();
export type RoWarrantySubletSummaryDto = z.infer<typeof RoWarrantySubletSummaryDtoSchema>;
