import { z } from 'zod';
import {
  BrandTierSchema,
  DeliveryMethodSchema,
  DispatchPartsSlaSchema,
  DispatchStageSchema,
  InterchangeSourceTypeSchema,
  PoSlaStatusSchema,
  PoSourceSchema,
} from './enums.js';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';

export const CreateSupplierBranchBodySchema = z.object({
  vendor_id: UuidSchema,
  branch_code: z.string().trim().min(1).max(64),
  branch_name: z.string().trim().min(1).max(160),
  address: z.string().trim().nullable().optional(),
  city: z.string().trim().nullable().optional(),
  state_code: z.string().trim().max(8).nullable().optional(),
  postal_code: z.string().trim().max(20).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  delivery_radius_miles: z.number().int().min(0).max(500).optional().default(25),
  hotshot_eta_minutes: z.number().int().min(5).max(10080).optional().default(45),
  cutoff_time_local: z
    .string()
    .regex(/^\d{2}:\d{2}(:\d{2})?$/)
    .optional()
    .default('16:30:00'),
  timezone: z.string().trim().min(1).optional().default('America/Los_Angeles'),
  supports_hotshot: z.boolean().optional().default(true),
  supports_will_call: z.boolean().optional().default(true),
  marketplace_commission_bps: z.number().int().min(0).max(2500).optional().default(0),
});
export type CreateSupplierBranchBody = z.infer<typeof CreateSupplierBranchBodySchema>;

export const CreatePartInterchangeBodySchema = z
  .object({
    vendor_catalog_item_id: UuidSchema.nullable().optional(),
    oem_part_number: z.string().trim().min(1).max(64),
    interchange_sku: z.string().trim().min(1).max(64),
    brand: z.string().trim().nullable().optional(),
    brand_tier: BrandTierSchema,
    year_from: z.number().int().min(1950).max(2100).nullable().optional(),
    year_to: z.number().int().min(1950).max(2100).nullable().optional(),
    make_norm: z.string().trim().nullable().optional(),
    model_norm: z.string().trim().nullable().optional(),
    engine_spec: z.string().trim().nullable().optional(),
    source_type: InterchangeSourceTypeSchema.optional().default('SHOP_UPLOAD'),
    confidence_score: z.number().int().min(0).max(100).optional().default(80),
  })
  .superRefine((val, ctx) => {
    if (
      val.year_from !== undefined &&
      val.year_from !== null &&
      val.year_to !== undefined &&
      val.year_to !== null &&
      val.year_from > val.year_to
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['year_to'],
        message: 'year_to must be >= year_from',
      });
    }
  });
export type CreatePartInterchangeBody = z.infer<typeof CreatePartInterchangeBodySchema>;

export const MarketplaceOrderLineInputSchema = z.object({
  ro_line_item_id: UuidSchema.nullable().optional(),
  sku: z.string().trim().min(1).max(80),
  brand: z.string().trim().nullable().optional(),
  description: z.string().trim().min(1).max(300),
  qty_ordered: z.number().finite().positive(),
  unit_cost_cents: NonNegativeCentsSchema,
  core_cost_cents: NonNegativeCentsSchema.optional().default(0),
  bin_location: z.string().trim().nullable().optional(),
});
export type MarketplaceOrderLineInput = z.infer<typeof MarketplaceOrderLineInputSchema>;

export const CreateMarketplaceOrderBodySchema = z.object({
  vendor_id: UuidSchema,
  supplier_branch_id: UuidSchema.nullable().optional(),
  ro_id: UuidSchema.nullable().optional(),
  delivery_method: DeliveryMethodSchema.optional().default('HOTSHOT_VAN'),
  auto_submit: z.boolean().optional().default(true),
  expected_at: IsoDateTimeSchema.nullable().optional(),
  idempotency_key: z.string().trim().min(1).optional(),
  po_source: PoSourceSchema.optional().default('MARKETPLACE'),
  lines: z.array(MarketplaceOrderLineInputSchema).min(1),
});
export type CreateMarketplaceOrderBody = z.infer<typeof CreateMarketplaceOrderBodySchema>;

export const UpdatePoDeliveryBodySchema = z.object({
  expected_version: z.number().int().positive().optional(),
  delivery_method: DeliveryMethodSchema.optional(),
  tracking_number: z.string().trim().max(120).nullable().optional(),
  promised_eta_at: IsoDateTimeSchema.nullable().optional(),
  dispatched_at: IsoDateTimeSchema.nullable().optional(),
  delivered_at: IsoDateTimeSchema.nullable().optional(),
  sla_status: PoSlaStatusSchema.optional(),
});
export type UpdatePoDeliveryBody = z.infer<typeof UpdatePoDeliveryBodySchema>;

export const CreateSupplierPartReviewBodySchema = z.object({
  purchase_order_id: UuidSchema,
  supplier_branch_id: UuidSchema.nullable().optional(),
  rating: z.number().int().min(1).max(5),
  fitment_ok: z.boolean().default(true),
  delivery_on_time: z.boolean().default(true),
  comeback_flag: z.boolean().default(false),
  comment: z.string().trim().max(1000).nullable().optional(),
});
export type CreateSupplierPartReviewBody = z.infer<typeof CreateSupplierPartReviewBodySchema>;

export const DispatchPartsEtaSummarySchema = z.object({
  open_po_count: z.number().int().nonnegative(),
  received_po_count: z.number().int().nonnegative(),
  earliest_eta_at: IsoDateTimeSchema.nullable(),
  sla_status: DispatchPartsSlaSchema,
  late_minutes: z.number().int().nonnegative(),
  primary_vendor_name: z.string().nullable(),
  primary_branch_name: z.string().nullable(),
  delivery_method: DeliveryMethodSchema.nullable(),
});
export type DispatchPartsEtaSummary = z.infer<typeof DispatchPartsEtaSummarySchema>;

export const DispatchStageSummarySchema = z.object({
  stage: DispatchStageSchema,
  parts_eta_summary: DispatchPartsEtaSummarySchema,
});
export type DispatchStageSummary = z.infer<typeof DispatchStageSummarySchema>;
