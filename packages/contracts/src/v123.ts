import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import { ComplianceProfileSchema, RoleCodeSchema } from './enums.js';

// ============================================================================
// V1.23 Multi-Location Owner Rollup & Inter-Shop Parts Transfers (Z68)
// ============================================================================

export const InterShopTransferStatusValues = [
  'REQUESTED',
  'APPROVED',
  'IN_TRANSIT',
  'RECEIVED',
  'CANCELLED',
] as const;
export const InterShopTransferStatusSchema = z.enum(InterShopTransferStatusValues);
export type InterShopTransferStatus = z.infer<typeof InterShopTransferStatusSchema>;

export const EnterpriseRollupPeriodPresetValues = ['30D', '90D', 'YTD', 'CUSTOM'] as const;
export const EnterpriseRollupPeriodPresetSchema = z.enum(EnterpriseRollupPeriodPresetValues);
export type EnterpriseRollupPeriodPreset = z.infer<typeof EnterpriseRollupPeriodPresetSchema>;

export const EnterpriseAuthorizedShopDtoSchema = z
  .object({
    shop_id: UuidSchema,
    organization_id: UuidSchema,
    shop_name: z.string().trim().min(1).max(160),
    state_code: z.string().trim().min(2).max(8),
    timezone: z.string().trim().min(1).max(64),
    compliance_profile: ComplianceProfileSchema,
    public_slug: z.string().trim().min(1).max(120).nullable(),
    role_code: RoleCodeSchema,
  })
  .strict();
export type EnterpriseAuthorizedShopDto = z.infer<typeof EnterpriseAuthorizedShopDtoSchema>;

export const EnterpriseShopRollupMetricsSchema = z
  .object({
    shop_id: UuidSchema,
    shop_name: z.string().trim().min(1).max(160),
    state_code: z.string().trim().min(2).max(8),
    ro_count: z.number().int().nonnegative(),
    open_wip_count: z.number().int().nonnegative(),
    open_wip_cents: NonNegativeCentsSchema,
    closed_invoice_count: z.number().int().nonnegative(),
    invoiced_total_cents: NonNegativeCentsSchema,
    sales_tax_collected_cents: NonNegativeCentsSchema,
    parts_revenue_cents: NonNegativeCentsSchema,
    parts_cost_cents: NonNegativeCentsSchema,
    parts_gp_bps: z.number().int(),
    parts_gp_percent: z.number().finite(),
    labor_revenue_cents: NonNegativeCentsSchema,
    labor_billed_hundredths: z.number().int().nonnegative(),
    effective_labor_rate_cents: NonNegativeCentsSchema,
    total_revenue_cents: NonNegativeCentsSchema,
    total_cost_cents: NonNegativeCentsSchema,
    total_gp_bps: z.number().int(),
    total_gp_percent: z.number().finite(),
    aro_cents: NonNegativeCentsSchema,
    tech_flagged_hundredths: z.number().int().nonnegative(),
    tech_clocked_minutes: z.number().int().nonnegative(),
    tech_efficiency_bps: z.number().int().nonnegative(),
    tech_efficiency_percent: z.number().finite().nonnegative(),
    inventory_sku_count: z.number().int().nonnegative(),
    inventory_value_cents: NonNegativeCentsSchema,
    inbound_transfers_open_count: z.number().int().nonnegative(),
    outbound_transfers_open_count: z.number().int().nonnegative(),
  })
  .strict();
export type EnterpriseShopRollupMetrics = z.infer<typeof EnterpriseShopRollupMetricsSchema>;

export const EnterpriseConsolidatedRollupSchema = z
  .object({
    shop_count: z.number().int().nonnegative(),
    ro_count: z.number().int().nonnegative(),
    open_wip_count: z.number().int().nonnegative(),
    open_wip_cents: NonNegativeCentsSchema,
    closed_invoice_count: z.number().int().nonnegative(),
    invoiced_total_cents: NonNegativeCentsSchema,
    sales_tax_collected_cents: NonNegativeCentsSchema,
    parts_revenue_cents: NonNegativeCentsSchema,
    parts_cost_cents: NonNegativeCentsSchema,
    parts_gp_bps: z.number().int(),
    parts_gp_percent: z.number().finite(),
    labor_revenue_cents: NonNegativeCentsSchema,
    labor_billed_hundredths: z.number().int().nonnegative(),
    effective_labor_rate_cents: NonNegativeCentsSchema,
    total_revenue_cents: NonNegativeCentsSchema,
    total_cost_cents: NonNegativeCentsSchema,
    total_gp_bps: z.number().int(),
    total_gp_percent: z.number().finite(),
    aro_cents: NonNegativeCentsSchema,
    tech_flagged_hundredths: z.number().int().nonnegative(),
    tech_clocked_minutes: z.number().int().nonnegative(),
    tech_efficiency_bps: z.number().int().nonnegative(),
    tech_efficiency_percent: z.number().finite().nonnegative(),
    inventory_sku_count: z.number().int().nonnegative(),
    inventory_value_cents: NonNegativeCentsSchema,
    open_transfers_count: z.number().int().nonnegative(),
  })
  .strict();
export type EnterpriseConsolidatedRollup = z.infer<typeof EnterpriseConsolidatedRollupSchema>;

export const EnterpriseRollupResponseSchema = z
  .object({
    organization_id: UuidSchema,
    from_iso: IsoDateTimeSchema,
    to_iso: IsoDateTimeSchema,
    scope_shop_id: UuidSchema.nullable(),
    authorized_shops: z.array(EnterpriseAuthorizedShopDtoSchema),
    consolidated: EnterpriseConsolidatedRollupSchema,
    shops: z.array(EnterpriseShopRollupMetricsSchema),
  })
  .strict();
export type EnterpriseRollupResponse = z.infer<typeof EnterpriseRollupResponseSchema>;

export const EnterpriseRollupQuerySchema = z
  .object({
    from: z.string().trim().min(10).max(64).optional(),
    to: z.string().trim().min(10).max(64).optional(),
    shop_id: UuidSchema.optional(),
    organization_id: UuidSchema.optional(),
    format: z.enum(['json', 'csv']).optional().default('json'),
  })
  .strict();
export type EnterpriseRollupQuery = z.infer<typeof EnterpriseRollupQuerySchema>;

export const EnterpriseSourceStockItemDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    sku: z.string().trim().min(1).max(120),
    brand: z.string().trim().max(120).nullable(),
    description: z.string().trim().min(1).max(400),
    bin_location: z.string().trim().max(64).nullable(),
    qty_on_hand: z.number().finite().nonnegative(),
    qty_reserved: z.number().finite().nonnegative(),
    qty_available: z.number().finite().nonnegative(),
    avg_cost_cents: NonNegativeCentsSchema,
    default_retail_cents: NonNegativeCentsSchema,
  })
  .strict();
export type EnterpriseSourceStockItemDto = z.infer<typeof EnterpriseSourceStockItemDtoSchema>;

export const InterShopTransferLineDtoSchema = z
  .object({
    id: UuidSchema,
    transfer_id: UuidSchema,
    source_stock_item_id: UuidSchema,
    destination_stock_item_id: UuidSchema.nullable(),
    sku: z.string().trim().min(1).max(120),
    brand: z.string().trim().max(120).nullable(),
    description: z.string().trim().min(1).max(400),
    qty_requested_micro: z.number().int().positive(),
    qty_shipped_micro: z.number().int().nonnegative(),
    qty_received_micro: z.number().int().nonnegative(),
    qty_requested: z.number().finite().positive(),
    qty_shipped: z.number().finite().nonnegative(),
    qty_received: z.number().finite().nonnegative(),
    unit_cost_cents: NonNegativeCentsSchema,
    line_cost_cents: NonNegativeCentsSchema,
    sort_order: z.number().int().nonnegative(),
  })
  .strict();
export type InterShopTransferLineDto = z.infer<typeof InterShopTransferLineDtoSchema>;

export const InterShopTransferDtoSchema = z
  .object({
    id: UuidSchema,
    organization_id: UuidSchema,
    transfer_number: z.string().trim().min(3).max(48),
    from_shop_id: UuidSchema,
    from_shop_name: z.string().trim().min(1).max(160),
    to_shop_id: UuidSchema,
    to_shop_name: z.string().trim().min(1).max(160),
    status: InterShopTransferStatusSchema,
    total_cost_cents: NonNegativeCentsSchema,
    notes: z.string().max(1500).nullable(),
    requested_by_user_id: UuidSchema.nullable(),
    approved_by_user_id: UuidSchema.nullable(),
    shipped_by_user_id: UuidSchema.nullable(),
    received_by_user_id: UuidSchema.nullable(),
    cancelled_by_user_id: UuidSchema.nullable(),
    requested_at: IsoDateTimeSchema,
    approved_at: IsoDateTimeSchema.nullable(),
    shipped_at: IsoDateTimeSchema.nullable(),
    received_at: IsoDateTimeSchema.nullable(),
    cancelled_at: IsoDateTimeSchema.nullable(),
    cancel_reason: z.string().max(500).nullable(),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema,
    lines: z.array(InterShopTransferLineDtoSchema),
  })
  .strict();
export type InterShopTransferDto = z.infer<typeof InterShopTransferDtoSchema>;

export const CreateInterShopTransferLineInputSchema = z
  .object({
    source_stock_item_id: UuidSchema,
    qty_requested: z.number().finite().positive().max(100_000),
  })
  .strict();
export type CreateInterShopTransferLineInput = z.infer<
  typeof CreateInterShopTransferLineInputSchema
>;

export const CreateInterShopTransferBodySchema = z
  .object({
    from_shop_id: UuidSchema,
    to_shop_id: UuidSchema,
    notes: z.string().trim().max(1500).nullable().optional(),
    lines: z.array(CreateInterShopTransferLineInputSchema).min(1).max(50),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.from_shop_id === val.to_shop_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to_shop_id'],
        message: 'from_shop_id and to_shop_id must be distinct shops',
      });
    }
    const seen = new Set<string>();
    val.lines.forEach((line, index) => {
      if (seen.has(line.source_stock_item_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', index, 'source_stock_item_id'],
          message: 'Duplicate source_stock_item_id in transfer lines',
        });
      }
      seen.add(line.source_stock_item_id);
    });
  });
export type CreateInterShopTransferBody = z.infer<typeof CreateInterShopTransferBodySchema>;

export const ApproveInterShopTransferBodySchema = z
  .object({
    notes: z.string().trim().max(1500).nullable().optional(),
  })
  .strict();
export type ApproveInterShopTransferBody = z.infer<typeof ApproveInterShopTransferBodySchema>;

export const ShipInterShopTransferLineInputSchema = z
  .object({
    line_id: UuidSchema,
    qty_shipped: z.number().finite().positive().max(100_000),
  })
  .strict();
export type ShipInterShopTransferLineInput = z.infer<
  typeof ShipInterShopTransferLineInputSchema
>;

export const ShipInterShopTransferBodySchema = z
  .object({
    notes: z.string().trim().max(1500).nullable().optional(),
    lines: z.array(ShipInterShopTransferLineInputSchema).min(1).max(50).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.lines) {
      return;
    }
    const seen = new Set<string>();
    val.lines.forEach((line, index) => {
      if (seen.has(line.line_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', index, 'line_id'],
          message: 'Duplicate line_id in ship lines',
        });
      }
      seen.add(line.line_id);
    });
  });
export type ShipInterShopTransferBody = z.infer<typeof ShipInterShopTransferBodySchema>;

export const ReceiveInterShopTransferLineInputSchema = z
  .object({
    line_id: UuidSchema,
    qty_received: z.number().finite().nonnegative().max(100_000),
    destination_bin_location: z.string().trim().max(64).nullable().optional(),
  })
  .strict();
export type ReceiveInterShopTransferLineInput = z.infer<
  typeof ReceiveInterShopTransferLineInputSchema
>;

export const ReceiveInterShopTransferBodySchema = z
  .object({
    notes: z.string().trim().max(1500).nullable().optional(),
    lines: z.array(ReceiveInterShopTransferLineInputSchema).min(1).max(50).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.lines) {
      return;
    }
    const seen = new Set<string>();
    val.lines.forEach((line, index) => {
      if (seen.has(line.line_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines', index, 'line_id'],
          message: 'Duplicate line_id in receive lines',
        });
      }
      seen.add(line.line_id);
    });
  });
export type ReceiveInterShopTransferBody = z.infer<typeof ReceiveInterShopTransferBodySchema>;

export const CancelInterShopTransferBodySchema = z
  .object({
    reason: z.string().trim().min(2).max(500),
  })
  .strict();
export type CancelInterShopTransferBody = z.infer<typeof CancelInterShopTransferBodySchema>;
