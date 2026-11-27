import { z } from 'zod';
import type { EncryptedSecretEnvelope } from './crypto.js';
import { EncryptedSecretEnvelopeSchema } from './crypto.js';
import {
  DiagnosticTroubleCodeSchema,
  VehicleHealthMeasurementsSchema,
} from './portal.js';
import {
  AuthorizationChannelSchema,
  ComplianceProfile,
  ComplianceProfileSchema,
  CoreCustomerStatusSchema,
  CoreVendorStatusSchema,
  CustomerTypeSchema,
  DiscountTaxScopeSchema,
  IdempotencyScopeSchema,
  InspectionConditionSchema,
  InspectionModeSchema,
  InspectionStatusSchema,
  InvoiceStatusSchema,
  JobApprovalStatusSchema,
  JobOptionTierSchema,
  JobWorkStatusSchema,
  LaborMatrixModeSchema,
  LegacySourceSystemSchema,
  LineTypeSchema,
  MediaTypeSchema,
  MediaUploadStatusSchema,
  OdometerUnitSchema,
  OldPartsReturnPrefSchema,
  PartConditionSchema,
  PartsMatrixModeSchema,
  PaymentProviderTypeSchema,
  PaymentStatusSchema,
  PoLineStatusSchema,
  PurchaseOrderStatusSchema,
  RoLaneStatusSchema,
  RoleCodeSchema,
  RoRevisionStatusSchema,
  RoRevisionTypeSchema,
  ShopSupplyBasisSchema,
  StateRegLabelSchema,
  TaxCalculationModeSchema,
  TaxCategorySchema,
  TechTimeEntryKindSchema,
  TenderTypeSchema,
  VendorAdapterTypeSchema,
  WarrantyClaimStatusSchema,
  WarrantyClaimTypeSchema,
} from './enums.js';

export const UuidSchema = z.string().uuid();
export const IsoDateTimeSchema = z.string().datetime({ offset: true });
export const CentsSchema = z.number().int().safe();
export const NonNegativeCentsSchema = z.number().int().nonnegative().safe();
export const VinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-HJ-NPR-Z0-9]{17}$/, 'VIN must be 17 valid alphanumeric characters');
export const RatePpmSchema = z.number().int().min(0).max(1_000_000);
export const BpsSchema = z.number().int().nonnegative();
export const QtyNumericSchema = z.number().finite().nonnegative();
export const HoursNumericSchema = z.number().finite().nonnegative();

// ---------------------------------------------------------------------------
// BAR Teardown Metadata (16 CCR § 3353(c) — all 5 mandatory fields)
// ---------------------------------------------------------------------------

export const TeardownMetaSchema = z
  .object({
    teardown_cost_cents: NonNegativeCentsSchema,
    reassembly_cost_cents: NonNegativeCentsSchema,
    destroyed_parts_cents: NonNegativeCentsSchema,
    max_reassembly_hours: z.number().finite().nonnegative(),
    non_restorable_ack: z.boolean(),
  })
  .strict();
export type TeardownMeta = z.infer<typeof TeardownMetaSchema>;

export const AuthorizedTeardownMetaSchema = TeardownMetaSchema.extend({
  non_restorable_ack: z.literal(true),
}).strict();
export type AuthorizedTeardownMeta = z.infer<typeof AuthorizedTeardownMetaSchema>;

export function assertTeardownReadyForAuth(meta: unknown): AuthorizedTeardownMeta {
  return AuthorizedTeardownMetaSchema.parse(meta);
}

// ---------------------------------------------------------------------------
// Shop Compliance Profile & Statutory Rules (CA_BAR, NY_82, FL_559, STANDARD)
// ---------------------------------------------------------------------------

export const ShopComplianceProfileSchema = z
  .object({
    compliance_profile: ComplianceProfileSchema,
    state_code: z.string().trim().length(2).toUpperCase(),
    state_reg_label: StateRegLabelSchema,
    state_reg_number: z.string().trim().min(1).nullable(),
    epa_number: z.string().trim().min(1).nullable(),
    warranty_terms_text: z.string().nullable(),
    shop_supplies_disclosure_text: z.string().nullable(),
    allow_unitemized_shop_supplies: z.boolean(),
    require_odometer_out: z.boolean(),
  })
  .strict();
export type ShopComplianceProfile = z.infer<typeof ShopComplianceProfileSchema>;

export interface ComplianceProfileDefaults {
  defaultStateRegLabel: z.infer<typeof StateRegLabelSchema>;
  overrunToleranceMode: 'ZERO_TOLERANCE' | 'FL_559_CAPPED' | 'CUSTOM_PERCENT';
  allowUnitemizedShopSupplies: boolean;
  requireOdometerOut: boolean;
}

export const COMPLIANCE_PROFILE_DEFAULTS: Record<
  ComplianceProfile,
  ComplianceProfileDefaults
> = {
  CA_BAR: {
    defaultStateRegLabel: 'BAR ARD #',
    overrunToleranceMode: 'ZERO_TOLERANCE',
    allowUnitemizedShopSupplies: false,
    requireOdometerOut: true,
  },
  NY_82: {
    defaultStateRegLabel: 'NY DMV Facility #',
    overrunToleranceMode: 'ZERO_TOLERANCE',
    allowUnitemizedShopSupplies: true,
    requireOdometerOut: false,
  },
  FL_559: {
    defaultStateRegLabel: 'FL MV Repair Reg #',
    overrunToleranceMode: 'FL_559_CAPPED',
    allowUnitemizedShopSupplies: true,
    requireOdometerOut: true,
  },
  STANDARD: {
    defaultStateRegLabel: 'State Reg #',
    overrunToleranceMode: 'CUSTOM_PERCENT',
    allowUnitemizedShopSupplies: true,
    requireOdometerOut: false,
  },
};

// ---------------------------------------------------------------------------
// Sparse Per-Field DVI Patch Schema & LWW Merge (S-03)
// ---------------------------------------------------------------------------

export const SparseInspectionFieldTimestampsSchema = z
  .object({
    condition: IsoDateTimeSchema.optional(),
    measurement_text: IsoDateTimeSchema.optional(),
    tech_note: IsoDateTimeSchema.optional(),
  })
  .strict();

export const SparseInspectionItemPatchSchema = z
  .object({
    condition: InspectionConditionSchema.optional(),
    measurement_text: z.string().max(120).nullable().optional(),
    tech_note: z.string().max(4000).nullable().optional(),
    field_updated_at: SparseInspectionFieldTimestampsSchema,
    updated_by_device_id: z.string().trim().min(1).max(128).optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasCondition = val.condition !== undefined;
    const hasMeasurement = val.measurement_text !== undefined;
    const hasTechNote = val.tech_note !== undefined;

    if (!hasCondition && !hasMeasurement && !hasTechNote) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'SparseInspectionItemPatch must include at least one dirty tech field (condition, measurement_text, or tech_note)',
      });
    }
    if (hasCondition && !val.field_updated_at.condition) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['field_updated_at', 'condition'],
        message: 'field_updated_at.condition is required when patching condition',
      });
    }
    if (hasMeasurement && !val.field_updated_at.measurement_text) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['field_updated_at', 'measurement_text'],
        message:
          'field_updated_at.measurement_text is required when patching measurement_text',
      });
    }
    if (hasTechNote && !val.field_updated_at.tech_note) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['field_updated_at', 'tech_note'],
        message: 'field_updated_at.tech_note is required when patching tech_note',
      });
    }
  });

export type SparseInspectionItemPatch = z.infer<
  typeof SparseInspectionItemPatchSchema
>;

export interface InspectionItemSyncState {
  condition: z.infer<typeof InspectionConditionSchema>;
  measurement_text: string | null;
  tech_note: string | null;
  advisor_note: string | null;
  suggested_canned_job_id: string | null;
  field_updated_at: {
    condition?: string;
    measurement_text?: string;
    tech_note?: string;
  };
  updated_by_device_id: string | null;
  version: number;
}

/**
 * Merges a sparse dirty-field bay patch into server inspection item state using
 * independent per-field timestamp LWW. Never touches sibling tech fields or advisor fields.
 */
export function mergeSparseInspectionItem(
  server: InspectionItemSyncState,
  rawPatch: SparseInspectionItemPatch,
): {
  next: InspectionItemSyncState;
  appliedFields: Array<'condition' | 'measurement_text' | 'tech_note'>;
  staleFields: Array<'condition' | 'measurement_text' | 'tech_note'>;
} {
  const patch = SparseInspectionItemPatchSchema.parse(rawPatch);
  const nextTimestamps = { ...server.field_updated_at };
  let condition = server.condition;
  let measurement_text = server.measurement_text;
  let tech_note = server.tech_note;
  const appliedFields: Array<'condition' | 'measurement_text' | 'tech_note'> = [];
  const staleFields: Array<'condition' | 'measurement_text' | 'tech_note'> = [];

  const isNewerOrEqual = (incomingIso: string, existingIso?: string): boolean => {
    if (!existingIso) return true;
    return Date.parse(incomingIso) >= Date.parse(existingIso);
  };

  if (patch.condition !== undefined && patch.field_updated_at.condition) {
    if (isNewerOrEqual(patch.field_updated_at.condition, server.field_updated_at.condition)) {
      condition = patch.condition;
      nextTimestamps.condition = patch.field_updated_at.condition;
      appliedFields.push('condition');
    } else {
      staleFields.push('condition');
    }
  }

  if (patch.measurement_text !== undefined && patch.field_updated_at.measurement_text) {
    if (
      isNewerOrEqual(
        patch.field_updated_at.measurement_text,
        server.field_updated_at.measurement_text,
      )
    ) {
      measurement_text = patch.measurement_text;
      nextTimestamps.measurement_text = patch.field_updated_at.measurement_text;
      appliedFields.push('measurement_text');
    } else {
      staleFields.push('measurement_text');
    }
  }

  if (patch.tech_note !== undefined && patch.field_updated_at.tech_note) {
    if (isNewerOrEqual(patch.field_updated_at.tech_note, server.field_updated_at.tech_note)) {
      tech_note = patch.tech_note;
      nextTimestamps.tech_note = patch.field_updated_at.tech_note;
      appliedFields.push('tech_note');
    } else {
      staleFields.push('tech_note');
    }
  }

  return {
    next: {
      ...server,
      condition,
      measurement_text,
      tech_note,
      field_updated_at: nextTimestamps,
      updated_by_device_id:
        appliedFields.length > 0
          ? (patch.updated_by_device_id ?? server.updated_by_device_id)
          : server.updated_by_device_id,
      version: appliedFields.length > 0 ? server.version + 1 : server.version,
    },
    appliedFields,
    staleFields,
  };
}

// ---------------------------------------------------------------------------
// Canonical Domain Entities (§ 3.2)
// ---------------------------------------------------------------------------

export const OrganizationSchema = z.object({
  id: UuidSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  billing_tier: z.string().min(1),
  created_at: IsoDateTimeSchema,
});
export type Organization = z.infer<typeof OrganizationSchema>;

export const ShopSchema = z.object({
  id: UuidSchema,
  organization_id: UuidSchema,
  name: z.string().min(1),
  phone: z.string().min(1),
  address: z.string().min(1),
  state_code: z.string().length(2),
  compliance_profile: ComplianceProfileSchema,
  state_reg_label: StateRegLabelSchema,
  state_reg_number: z.string().nullable(),
  epa_number: z.string().nullable(),
  warranty_terms_text: z.string().nullable(),
  shop_supplies_disclosure_text: z.string().nullable(),
  encrypted_provider_secrets_jsonb: EncryptedSecretEnvelopeSchema.nullable(),
  encryption_key_id: z.string().nullable(),
  timezone: z.string().min(1),
  next_ro_number: z.number().int().positive(),
  next_invoice_number: z.number().int().positive(),
  ro_number_offset: z.number().int().nonnegative(),
  invoice_number_offset: z.number().int().nonnegative(),
  created_at: IsoDateTimeSchema,
});
export type Shop = z.infer<typeof ShopSchema>;

export const RoleSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  code: RoleCodeSchema,
  permissions_jsonb: z.record(z.string(), z.boolean()),
});
export type Role = z.infer<typeof RoleSchema>;

export const UserSchema = z.object({
  id: UuidSchema,
  organization_id: UuidSchema,
  shop_id: UuidSchema,
  email: z.string().email(),
  full_name: z.string().min(1),
  hourly_base_rate_cents: NonNegativeCentsSchema.nullable(),
  flat_rate_cents: NonNegativeCentsSchema.nullable(),
  is_active: z.boolean(),
});
export type User = z.infer<typeof UserSchema>;

export const UserShopRoleSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  user_id: UuidSchema,
  role_id: UuidSchema,
});
export type UserShopRole = z.infer<typeof UserShopRoleSchema>;

export const CustomerSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  customer_type: CustomerTypeSchema,
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  company_name: z.string().nullable(),
  phone_e164: z.string().nullable(),
  email: z.string().email().nullable(),
  sms_opt_in: z.boolean(),
  tax_exempt: z.boolean(),
  tax_exempt_cert_no: z.string().nullable(),
  fee_exempt: z.boolean(),
  fleet_credit_limit_cents: NonNegativeCentsSchema.nullable(),
  payment_terms_days: z.union([z.literal(0), z.literal(15), z.literal(30)]),
  default_labor_matrix_id: UuidSchema.nullable(),
  default_parts_matrix_id: UuidSchema.nullable(),
  version: z.number().int().positive(),
});
export type Customer = z.infer<typeof CustomerSchema>;

export const VehicleSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  customer_id: UuidSchema,
  vin: VinSchema.nullable(),
  vin_check_digit_valid: z.boolean(),
  license_plate: z.string().nullable(),
  plate_state: z.string().nullable(),
  year: z.number().int().min(1900).max(2100).nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  trim: z.string().nullable(),
  engine: z.string().nullable(),
  transmission: z.string().nullable(),
  drivetrain: z.string().nullable(),
  gvwr: z.string().nullable(),
  odometer_last: z.number().int().nonnegative().nullable(),
  odometer_unit: OdometerUnitSchema,
  nhtsa_decode_jsonb: z.record(z.string(), z.unknown()).nullable(),
  override_labor_rate_cents: NonNegativeCentsSchema.nullable(),
  notes: z.string().nullable(),
  version: z.number().int().positive(),
});
export type Vehicle = z.infer<typeof VehicleSchema>;

export const InspectionSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  vehicle_id: UuidSchema,
  tech_user_id: UuidSchema.nullable(),
  template_name: z.string().min(1),
  mode: InspectionModeSchema,
  status: InspectionStatusSchema,
  intro_video_media_id: UuidSchema.nullable(),
  tech_summary: z.string().nullable(),
  submitted_at: IsoDateTimeSchema.nullable(),
  version: z.number().int().positive(),
});
export type Inspection = z.infer<typeof InspectionSchema>;

export const InspectionItemSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  inspection_id: UuidSchema,
  category: z.string().min(1),
  label: z.string().min(1),
  sort_order: z.number().int().nonnegative(),
  condition: InspectionConditionSchema,
  measurement_text: z.string().nullable(),
  tech_note: z.string().nullable(),
  advisor_note: z.string().nullable(),
  suggested_canned_job_id: UuidSchema.nullable(),
  updated_by_device_id: z.string().nullable(),
  updated_at: IsoDateTimeSchema,
  version: z.number().int().positive(),
});
export type InspectionItem = z.infer<typeof InspectionItemSchema>;

export const InspectionMediaSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  inspection_id: UuidSchema,
  inspection_item_id: UuidSchema.nullable(),
  client_media_uuid: UuidSchema,
  media_type: MediaTypeSchema,
  s3_key: z.string().min(1),
  thumb_s3_key: z.string().nullable(),
  annotation_jsonb: z.record(z.string(), z.unknown()).nullable(),
  mime_type: z.string().min(1),
  byte_size: z.number().int().nonnegative(),
  duration_sec: z.number().int().nonnegative().nullable(),
  upload_status: MediaUploadStatusSchema,
  created_at: IsoDateTimeSchema,
});
export type InspectionMedia = z.infer<typeof InspectionMediaSchema>;

export const RepairOrderSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_number: z.number().int().positive(),
  customer_id: UuidSchema,
  vehicle_id: UuidSchema,
  advisor_user_id: UuidSchema.nullable(),
  lead_tech_user_id: UuidSchema.nullable(),
  bay_label: z.string().nullable(),
  key_tag: z.string().nullable(),
  is_waiter: z.boolean(),
  fleet_po_number: z.string().nullable(),
  lane_status: RoLaneStatusSchema,
  odometer_in: z.number().int().nonnegative().nullable(),
  odometer_out: z.number().int().nonnegative().nullable(),
  customer_concern: z.string().nullable(),
  is_teardown: z.boolean(),
  teardown_meta_jsonb: TeardownMetaSchema.nullable(),
  old_parts_return_pref: OldPartsReturnPrefSchema,
  promised_at: IsoDateTimeSchema.nullable(),
  active_authorized_revision_id: UuidSchema.nullable(),
  locked_financial_version: z.number().int().nonnegative(),
  finalized_invoice_id: UuidSchema.nullable(),
  promised_ceiling_cents: NonNegativeCentsSchema.nullable(),
  version: z.number().int().positive(),
});
export type RepairOrder = z.infer<typeof RepairOrderSchema>;

export const RoRevisionSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  revision_number: z.number().int().positive(),
  revision_type: RoRevisionTypeSchema,
  status: RoRevisionStatusSchema,
  snapshot_jsonb: z.record(z.string(), z.unknown()),
  snapshot_sha256: z.string().min(64).max(64),
  authorized_ceiling_cents: NonNegativeCentsSchema,
  parts_subtotal_cents: NonNegativeCentsSchema,
  labor_subtotal_cents: NonNegativeCentsSchema,
  sublet_subtotal_cents: NonNegativeCentsSchema,
  fees_subtotal_cents: NonNegativeCentsSchema,
  cores_subtotal_cents: NonNegativeCentsSchema,
  discount_cents: NonNegativeCentsSchema,
  tax_cents: NonNegativeCentsSchema,
  grand_total_cents: NonNegativeCentsSchema,
  created_by_user_id: UuidSchema,
  created_at: IsoDateTimeSchema,
});
export type RoRevision = z.infer<typeof RoRevisionSchema>;

export const AuthorizationEventSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  ro_revision_id: UuidSchema,
  channel: AuthorizationChannelSchema,
  authorizer_name: z.string().min(1),
  authorizer_contact: z.string().min(1),
  ip_address: z.string().nullable(),
  user_agent: z.string().nullable(),
  signature_svg_or_s3_key: z.string().nullable(),
  old_parts_return_ack: OldPartsReturnPrefSchema,
  delta_cents: CentsSchema,
  authorized_total_cents: NonNegativeCentsSchema,
  recorded_by_user_id: UuidSchema.nullable(),
  authorized_at: IsoDateTimeSchema,
});
export type AuthorizationEvent = z.infer<typeof AuthorizationEventSchema>;

export const JobSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  option_group_id: UuidSchema.nullable(),
  option_tier: JobOptionTierSchema,
  title: z.string().min(1),
  customer_description: z.string().nullable(),
  tech_user_id: UuidSchema.nullable(),
  canned_job_id: UuidSchema.nullable(),
  inspection_item_id: UuidSchema.nullable(),
  approval_status: JobApprovalStatusSchema,
  work_status: JobWorkStatusSchema,
  authorized_revision_id: UuidSchema.nullable(),
  sort_order: z.number().int().nonnegative(),
  version: z.number().int().positive(),
});
export type Job = z.infer<typeof JobSchema>;

export const LineItemSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  job_id: UuidSchema,
  line_type: LineTypeSchema,
  discount_tax_scope: DiscountTaxScopeSchema.nullable(),
  part_condition: PartConditionSchema,
  description: z.string().min(1),
  sku: z.string().nullable(),
  brand: z.string().nullable(),
  vendor_id: UuidSchema.nullable(),
  inventory_item_id: UuidSchema.nullable(),
  po_line_id: UuidSchema.nullable(),
  qty: QtyNumericSchema,
  billed_hours: HoursNumericSchema,
  flagged_hours: HoursNumericSchema,
  unit_cost_cents: NonNegativeCentsSchema,
  unit_price_cents: NonNegativeCentsSchema,
  core_cost_cents: NonNegativeCentsSchema,
  core_price_cents: NonNegativeCentsSchema,
  discount_cents: NonNegativeCentsSchema,
  line_subtotal_cents: CentsSchema,
  is_taxable: z.boolean(),
  tax_category: TaxCategorySchema,
  labor_rate_cents: NonNegativeCentsSchema,
  matrix_tier_label: z.string().nullable(),
  tech_user_id: UuidSchema.nullable(),
  is_locked_by_auth: z.boolean(),
  sort_order: z.number().int().nonnegative(),
  version: z.number().int().positive(),
});
export type LineItem = z.infer<typeof LineItemSchema>;

export const LaborMatrixTierSchema = z.object({
  minHoursHundredths: z.number().int().nonnegative(),
  maxHoursHundredths: z.number().int().positive().nullable(),
  rateCents: NonNegativeCentsSchema.optional(),
  multiplierBps: BpsSchema.optional(),
  label: z.string().optional(),
});

export const LaborMatrixSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  name: z.string().min(1),
  base_rate_cents: NonNegativeCentsSchema,
  mode: LaborMatrixModeSchema,
  tiers_jsonb: z.array(LaborMatrixTierSchema),
  is_default: z.boolean(),
});
export type LaborMatrix = z.infer<typeof LaborMatrixSchema>;

export const PartsMatrixTierSchema = z.object({
  minCostCents: NonNegativeCentsSchema,
  maxCostCents: NonNegativeCentsSchema.nullable(),
  multiplierBps: BpsSchema.optional(),
  targetGpBps: z.number().int().min(0).max(9899).optional(),
  label: z.string().optional(),
});

export const PartsMatrixSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  name: z.string().min(1),
  mode: PartsMatrixModeSchema,
  min_gp_floor_bps: z.number().int().min(0).max(9899),
  tiers_jsonb: z.array(PartsMatrixTierSchema),
  is_default: z.boolean(),
});
export type PartsMatrix = z.infer<typeof PartsMatrixSchema>;

export const VendorSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  name: z.string().min(1),
  account_number: z.string().nullable(),
  adapter_type: VendorAdapterTypeSchema,
  encrypted_credentials_jsonb: EncryptedSecretEnvelopeSchema.nullable(),
  encryption_key_id: z.string().nullable(),
  payment_terms: z.string().nullable(),
  is_active: z.boolean(),
});
export type Vendor = z.infer<typeof VendorSchema>;

export const PurchaseOrderSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  po_number: z.string().min(1),
  ro_id: UuidSchema.nullable(),
  vendor_id: UuidSchema,
  idempotency_key: z.string().min(1),
  vendor_order_id: z.string().nullable(),
  vendor_invoice_no: z.string().nullable(),
  status: PurchaseOrderStatusSchema,
  expected_at: IsoDateTimeSchema.nullable(),
  ordered_at: IsoDateTimeSchema.nullable(),
  version: z.number().int().positive(),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;

export const PoLineSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  po_id: UuidSchema,
  ro_line_item_id: UuidSchema.nullable(),
  sku: z.string().nullable(),
  brand: z.string().nullable(),
  description: z.string().min(1),
  qty_ordered: QtyNumericSchema,
  qty_received: QtyNumericSchema,
  qty_returned: QtyNumericSchema,
  unit_cost_cents: NonNegativeCentsSchema,
  core_cost_cents: NonNegativeCentsSchema,
  status: PoLineStatusSchema,
  received_at: IsoDateTimeSchema.nullable(),
  bin_location: z.string().nullable(),
});
export type PoLine = z.infer<typeof PoLineSchema>;

export const CoreReturnSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  ro_line_item_id: UuidSchema,
  po_line_id: UuidSchema.nullable(),
  unit_index: z.number().int().positive(),
  vendor_id: UuidSchema.nullable(),
  part_sku: z.string().nullable(),
  description: z.string().min(1),
  customer_core_cents: NonNegativeCentsSchema,
  customer_core_tax_cents: NonNegativeCentsSchema,
  vendor_core_cents: NonNegativeCentsSchema,
  customer_status: CoreCustomerStatusSchema,
  vendor_status: CoreVendorStatusSchema,
  vendor_credit_memo_no: z.string().nullable(),
  pickup_driver_name: z.string().nullable(),
  pickup_slip_media_key: z.string().nullable(),
  credited_at: IsoDateTimeSchema.nullable(),
});
export type CoreReturn = z.infer<typeof CoreReturnSchema>;

export const WarrantyRmaClaimSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  original_ro_id: UuidSchema,
  original_po_line_id: UuidSchema.nullable(),
  replacement_ro_id: UuidSchema.nullable(),
  vendor_id: UuidSchema,
  claim_type: WarrantyClaimTypeSchema,
  rma_number: z.string().nullable(),
  install_date: IsoDateTimeSchema.nullable(),
  install_odometer: z.number().int().nonnegative().nullable(),
  failure_odometer: z.number().int().nonnegative().nullable(),
  part_credit_cents: NonNegativeCentsSchema,
  labor_claim_cents: NonNegativeCentsSchema,
  status: WarrantyClaimStatusSchema,
});
export type WarrantyRmaClaim = z.infer<typeof WarrantyRmaClaimSchema>;

export const InvoiceSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  invoice_number: z.number().int().positive(),
  authorized_revision_id: UuidSchema,
  snapshot_jsonb: z.record(z.string(), z.unknown()),
  parts_subtotal_cents: NonNegativeCentsSchema,
  labor_subtotal_cents: NonNegativeCentsSchema,
  sublet_subtotal_cents: NonNegativeCentsSchema,
  fees_subtotal_cents: NonNegativeCentsSchema,
  cores_subtotal_cents: NonNegativeCentsSchema,
  discount_cents: NonNegativeCentsSchema,
  tax_cents: NonNegativeCentsSchema,
  grand_total_cents: NonNegativeCentsSchema,
  amount_paid_cents: NonNegativeCentsSchema,
  balance_due_cents: CentsSchema,
  ar_due_date: IsoDateTimeSchema.nullable(),
  status: InvoiceStatusSchema,
  void_reason: z.string().nullable(),
  finalized_at: IsoDateTimeSchema,
  finalized_by_user_id: UuidSchema,
});
export type Invoice = z.infer<typeof InvoiceSchema>;

export const CreditMemoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  invoice_id: UuidSchema,
  credit_memo_number: z.string().min(1),
  reason: z.string().min(1),
  lines_jsonb: z.array(z.record(z.string(), z.unknown())),
  subtotal_cents: NonNegativeCentsSchema,
  tax_cents: NonNegativeCentsSchema,
  total_cents: NonNegativeCentsSchema,
  core_return_id: UuidSchema.nullable(),
  created_by_user_id: UuidSchema,
  created_at: IsoDateTimeSchema,
});
export type CreditMemo = z.infer<typeof CreditMemoSchema>;

export const PaymentSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  invoice_id: UuidSchema.nullable(),
  ro_id: UuidSchema,
  customer_id: UuidSchema,
  idempotency_key: z.string().min(1),
  provider: PaymentProviderTypeSchema,
  tender_type: TenderTypeSchema,
  amount_cents: NonNegativeCentsSchema,
  tip_cents: NonNegativeCentsSchema,
  provider_payment_id: z.string().nullable(),
  card_last4: z.string().length(4).nullable(),
  auth_code: z.string().nullable(),
  status: PaymentStatusSchema,
  settled_at: IsoDateTimeSchema.nullable(),
  created_by_user_id: UuidSchema,
});
export type Payment = z.infer<typeof PaymentSchema>;

export const RefundSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  payment_id: UuidSchema,
  invoice_id: UuidSchema,
  credit_memo_id: UuidSchema.nullable(),
  idempotency_key: z.string().min(1),
  amount_cents: NonNegativeCentsSchema,
  reason: z.string().min(1),
  provider_refund_id: z.string().nullable(),
  status: PaymentStatusSchema,
  refunded_at: IsoDateTimeSchema.nullable(),
  created_by_user_id: UuidSchema,
});
export type Refund = z.infer<typeof RefundSchema>;

export const TechTimeEntrySchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  tech_user_id: UuidSchema,
  entry_kind: TechTimeEntryKindSchema,
  ro_id: UuidSchema.nullable(),
  job_id: UuidSchema.nullable(),
  line_item_id: UuidSchema.nullable(),
  started_at: IsoDateTimeSchema,
  ended_at: IsoDateTimeSchema.nullable(),
  clocked_minutes: z.number().int().nonnegative(),
  flagged_hours: HoursNumericSchema,
  override_reason: z.string().nullable(),
  adjusted_by_user_id: UuidSchema.nullable(),
  pay_period_id: UuidSchema.nullable(),
  is_locked_for_payroll: z.boolean(),
});
export type TechTimeEntry = z.infer<typeof TechTimeEntrySchema>;

export const TaxComponentSchema = z.object({
  name: z.string().min(1),
  level: z.enum(['STATE', 'COUNTY', 'CITY', 'SPECIAL']),
  rate_ppm: RatePpmSchema,
});

export const ShopSupplyRuleSchema = z.object({
  enabled: z.boolean(),
  basis: ShopSupplyBasisSchema,
  rate_bps: BpsSchema,
  flat_cents: NonNegativeCentsSchema.default(0),
  per_tire_cents: NonNegativeCentsSchema.default(0),
  min_cents: NonNegativeCentsSchema.default(0),
  max_cap_cents: NonNegativeCentsSchema.nullable(),
  itemized_only: z.boolean().default(false),
});

export const TaxJurisdictionProfileSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  name: z.string().min(1),
  parts_taxable: z.boolean(),
  repair_labor_taxable: z.boolean(),
  diag_labor_taxable: z.boolean(),
  sublet_taxable: z.boolean(),
  shop_supply_taxable: z.boolean(),
  hazmat_taxable: z.boolean(),
  core_taxable: z.boolean(),
  refund_tax_on_core_return: z.boolean(),
  tax_calculation_mode: TaxCalculationModeSchema,
  combined_rate_ppm: RatePpmSchema,
  components_jsonb: z.array(TaxComponentSchema),
  shop_supply_rule_jsonb: ShopSupplyRuleSchema,
});
export type TaxJurisdictionProfile = z.infer<typeof TaxJurisdictionProfileSchema>;

export const IdempotencyKeySchema = z.object({
  shop_id: UuidSchema,
  scope: IdempotencyScopeSchema,
  idempotency_key: z.string().min(1),
  request_hash: z.string().min(1),
  response_status: z.number().int(),
  response_jsonb: z.record(z.string(), z.unknown()),
  created_at: IsoDateTimeSchema,
});

export const LegacyRoArchiveSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  source_system: LegacySourceSystemSchema,
  legacy_ro_number: z.string().min(1),
  vin: z.string().nullable(),
  customer_name: z.string().nullable(),
  closed_at: IsoDateTimeSchema.nullable(),
  raw_jsonb: z.record(z.string(), z.unknown()),
});

export const ShopFsmDocumentSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  title: z.string().min(1),
  make: z.string().nullable(),
  model_year_range: z.string().nullable(),
  s3_key: z.string().min(1),
  page_count: z.number().int().positive().nullable(),
  ocr_status: z.enum(['PENDING', 'READY', 'FAILED']),
  uploaded_by_user_id: UuidSchema,
});

// ---------------------------------------------------------------------------
// Strict Public Customer Portal DTO Projection & Sanitizer (Guardrail #7 / S-02)
// Explicitly strips unit_cost_cents, core_cost_cents, vendor_id, GP%, tech_note
// ---------------------------------------------------------------------------

export const PortalLineItemDTOSchema = z
  .object({
    id: UuidSchema,
    line_type: LineTypeSchema,
    part_condition: PartConditionSchema,
    description: z.string().min(1),
    sku: z.string().nullable(),
    brand: z.string().nullable(),
    qty: QtyNumericSchema,
    billed_hours: HoursNumericSchema,
    unit_price_cents: NonNegativeCentsSchema,
    core_price_cents: NonNegativeCentsSchema,
    discount_cents: NonNegativeCentsSchema,
    line_subtotal_cents: CentsSchema,
    is_taxable: z.boolean(),
    sort_order: z.number().int().nonnegative(),
  })
  .strict();

export const PortalJobDTOSchema = z
  .object({
    id: UuidSchema,
    option_group_id: UuidSchema.nullable(),
    option_tier: JobOptionTierSchema,
    title: z.string().min(1),
    customer_description: z.string().nullable(),
    approval_status: JobApprovalStatusSchema,
    sort_order: z.number().int().nonnegative(),
    line_items: z.array(PortalLineItemDTOSchema),
  })
  .strict();

export const PortalDviMediaDTOSchema = z
  .object({
    id: UuidSchema,
    inspection_item_id: UuidSchema.nullable(),
    media_type: MediaTypeSchema,
    url: z.string().url(),
    thumb_url: z.string().url().nullable(),
    duration_sec: z.number().int().nonnegative().nullable(),
  })
  .strict();

export const PortalDviItemDTOSchema = z
  .object({
    id: UuidSchema,
    category: z.string().min(1),
    label: z.string().min(1),
    sort_order: z.number().int().nonnegative(),
    condition: InspectionConditionSchema,
    measurement_text: z.string().nullable(),
    advisor_note: z.string().nullable(),
    media: z.array(PortalDviMediaDTOSchema),
  })
  .strict();

export const PortalApprovalDTOSchema = z
  .object({
    shop: z
      .object({
        name: z.string().min(1),
        phone: z.string().min(1),
        address: z.string().min(1),
        state_reg_label: StateRegLabelSchema,
        state_reg_number: z.string().nullable(),
        epa_number: z.string().nullable(),
        warranty_terms_text: z.string().nullable(),
        shop_supplies_disclosure_text: z.string().nullable(),
        compliance_profile: ComplianceProfileSchema,
        logo_url: z.string().nullable().optional(),
      })
      .strict(),
    customer: z
      .object({
        display_name: z.string().min(1),
      })
      .strict(),
    vehicle: z
      .object({
        year: z.number().int().nullable(),
        make: z.string().nullable(),
        model: z.string().nullable(),
        trim: z.string().nullable(),
        vin: z.string().nullable(),
        license_plate: z.string().nullable(),
        odometer_in: z.number().int().nonnegative().nullable(),
        odometer_unit: OdometerUnitSchema,
      })
      .strict(),
    ro: z
      .object({
        id: UuidSchema,
        ro_number: z.number().int().positive(),
        customer_concern: z.string().nullable(),
        is_teardown: z.boolean(),
        teardown_meta: TeardownMetaSchema.nullable(),
        old_parts_return_pref: OldPartsReturnPrefSchema,
        promised_at: IsoDateTimeSchema.nullable(),
      })
      .strict(),
    revision: z
      .object({
        id: UuidSchema,
        revision_number: z.number().int().positive(),
        revision_type: RoRevisionTypeSchema,
        status: RoRevisionStatusSchema,
        parts_subtotal_cents: NonNegativeCentsSchema,
        labor_subtotal_cents: NonNegativeCentsSchema,
        sublet_subtotal_cents: NonNegativeCentsSchema,
        fees_subtotal_cents: NonNegativeCentsSchema,
        cores_subtotal_cents: NonNegativeCentsSchema,
        discount_cents: NonNegativeCentsSchema,
        tax_cents: NonNegativeCentsSchema,
        grand_total_cents: NonNegativeCentsSchema,
        created_at: IsoDateTimeSchema,
      })
      .strict(),
    dvi_items: z.array(PortalDviItemDTOSchema),
    jobs: z.array(PortalJobDTOSchema),
    measurements: VehicleHealthMeasurementsSchema.nullable().optional(),
    dtcs: z.array(DiagnosticTroubleCodeSchema).optional(),
    expires_at: IsoDateTimeSchema,
  })
  .strict();

export type PortalApprovalDTO = z.infer<typeof PortalApprovalDTOSchema>;

export interface RawPortalSource {
  shop: Record<string, unknown>;
  customer: Record<string, unknown>;
  vehicle: Record<string, unknown>;
  ro: Record<string, unknown>;
  revision: Record<string, unknown>;
  dvi_items: Array<
    Record<string, unknown> & { media?: Array<Record<string, unknown>> }
  >;
  jobs: Array<
    Record<string, unknown> & { line_items?: Array<Record<string, unknown>> }
  >;
  measurements?: Record<string, unknown> | null;
  dtcs?: Array<Record<string, unknown>>;
  expires_at: string;
}

function projectTireMeasurement(raw: unknown) {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  return {
    tread_32nds: r.tread_32nds ?? null,
    pressure_psi: r.pressure_psi ?? null,
    dot_code: r.dot_code ?? null,
  };
}

function projectPortalMeasurements(raw: Record<string, unknown> | null | undefined) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const tiresRaw = raw.tires && typeof raw.tires === 'object' ? (raw.tires as Record<string, unknown>) : undefined;
  const brakesRaw = raw.brakes && typeof raw.brakes === 'object' ? (raw.brakes as Record<string, unknown>) : undefined;
  const batteryRaw = raw.battery && typeof raw.battery === 'object' ? (raw.battery as Record<string, unknown>) : undefined;

  return {
    ...(tiresRaw
      ? {
          tires: {
            ...(tiresRaw.fl ? { fl: projectTireMeasurement(tiresRaw.fl) } : {}),
            ...(tiresRaw.fr ? { fr: projectTireMeasurement(tiresRaw.fr) } : {}),
            ...(tiresRaw.rl ? { rl: projectTireMeasurement(tiresRaw.rl) } : {}),
            ...(tiresRaw.rr ? { rr: projectTireMeasurement(tiresRaw.rr) } : {}),
          },
        }
      : {}),
    ...(brakesRaw
      ? {
          brakes: {
            fl_mm: brakesRaw.fl_mm ?? null,
            fr_mm: brakesRaw.fr_mm ?? null,
            rl_mm: brakesRaw.rl_mm ?? null,
            rr_mm: brakesRaw.rr_mm ?? null,
          },
        }
      : {}),
    ...(batteryRaw
      ? {
          battery: {
            measured_cca: batteryRaw.measured_cca ?? null,
            rated_cca: batteryRaw.rated_cca ?? null,
            voltage: batteryRaw.voltage ?? null,
            health_status: batteryRaw.health_status ?? null,
          },
        }
      : {}),
  };
}

/**
 * Explicitly constructs and validates a strict customer-facing PortalApprovalDTO,
 * stripping internal cost, margin/GP%, vendor_id, flagged_hours, encrypted secrets,
 * and private technician notes.
 */
export function toPortalApprovalDTO(raw: RawPortalSource): PortalApprovalDTO {
  const projected = {
    shop: {
      name: raw.shop.name,
      phone: raw.shop.phone,
      address: raw.shop.address,
      state_reg_label: raw.shop.state_reg_label,
      state_reg_number: raw.shop.state_reg_number ?? null,
      epa_number: raw.shop.epa_number ?? null,
      warranty_terms_text: raw.shop.warranty_terms_text ?? null,
      shop_supplies_disclosure_text: raw.shop.shop_supplies_disclosure_text ?? null,
      compliance_profile: raw.shop.compliance_profile,
      logo_url: raw.shop.logo_url ?? null,
    },
    customer: {
      display_name:
        (typeof raw.customer.display_name === 'string' && raw.customer.display_name) ||
        (typeof raw.customer.company_name === 'string' && raw.customer.company_name) ||
        [raw.customer.first_name, raw.customer.last_name]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' ') ||
        'Valued Customer',
    },
    vehicle: {
      year: raw.vehicle.year ?? null,
      make: raw.vehicle.make ?? null,
      model: raw.vehicle.model ?? null,
      trim: raw.vehicle.trim ?? null,
      vin: raw.vehicle.vin ?? null,
      license_plate: raw.vehicle.license_plate ?? null,
      odometer_in: raw.ro.odometer_in ?? raw.vehicle.odometer_last ?? null,
      odometer_unit: raw.vehicle.odometer_unit ?? 'MI',
    },
    ro: {
      id: raw.ro.id,
      ro_number: raw.ro.ro_number,
      customer_concern: raw.ro.customer_concern ?? null,
      is_teardown: Boolean(raw.ro.is_teardown),
      teardown_meta: raw.ro.teardown_meta ?? raw.ro.teardown_meta_jsonb ?? null,
      old_parts_return_pref: raw.ro.old_parts_return_pref,
      promised_at: raw.ro.promised_at ?? null,
    },
    revision: {
      id: raw.revision.id,
      revision_number: raw.revision.revision_number,
      revision_type: raw.revision.revision_type,
      status: raw.revision.status,
      parts_subtotal_cents: raw.revision.parts_subtotal_cents,
      labor_subtotal_cents: raw.revision.labor_subtotal_cents,
      sublet_subtotal_cents: raw.revision.sublet_subtotal_cents,
      fees_subtotal_cents: raw.revision.fees_subtotal_cents,
      cores_subtotal_cents: raw.revision.cores_subtotal_cents,
      discount_cents: raw.revision.discount_cents,
      tax_cents: raw.revision.tax_cents,
      grand_total_cents: raw.revision.grand_total_cents,
      created_at: raw.revision.created_at,
    },
    dvi_items: (raw.dvi_items ?? []).map((item) => ({
      id: item.id,
      category: item.category,
      label: item.label,
      sort_order: item.sort_order,
      condition: item.condition,
      measurement_text: item.measurement_text ?? null,
      advisor_note: item.advisor_note ?? null,
      // NOTE: tech_note is NEVER included in PortalApprovalDTO
      media: (item.media ?? []).map((m) => ({
        id: m.id,
        inspection_item_id: m.inspection_item_id ?? null,
        media_type: m.media_type,
        url: m.url,
        thumb_url: m.thumb_url ?? null,
        duration_sec: m.duration_sec ?? null,
      })),
    })),
    jobs: (raw.jobs ?? []).map((job) => ({
      id: job.id,
      option_group_id: job.option_group_id ?? null,
      option_tier: job.option_tier,
      title: job.title,
      customer_description: job.customer_description ?? null,
      approval_status: job.approval_status,
      sort_order: job.sort_order,
      line_items: (job.line_items ?? []).map((li) => ({
        id: li.id,
        line_type: li.line_type,
        part_condition: li.part_condition,
        description: li.description,
        sku: li.sku ?? null,
        brand: li.brand ?? null,
        qty: li.qty,
        billed_hours: li.billed_hours,
        unit_price_cents: li.unit_price_cents,
        core_price_cents: li.core_price_cents,
        discount_cents: li.discount_cents,
        line_subtotal_cents: li.line_subtotal_cents,
        is_taxable: li.is_taxable,
        sort_order: li.sort_order,
        // NOTE: unit_cost_cents, core_cost_cents, vendor_id, flagged_hours, GP% are NEVER included
      })),
    })),
    ...(raw.measurements !== undefined
      ? { measurements: projectPortalMeasurements(raw.measurements) }
      : {}),
    ...(raw.dtcs !== undefined
      ? {
          dtcs: (raw.dtcs ?? []).map((d) => ({
            id: d.id,
            code: d.code,
            system: d.system,
            severity: d.severity,
            status: d.status,
            description: d.description,
            freeze_frame_note: d.freeze_frame_note ?? null,
            scan_tool_source: d.scan_tool_source ?? null,
            linked_job_id: d.linked_job_id ?? null,
          })),
        }
      : {}),
    expires_at: raw.expires_at,
  };

  return PortalApprovalDTOSchema.parse(projected);
}

export type { EncryptedSecretEnvelope };
