import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import { TechTimeEntryKindSchema } from './enums.js';

// ============================================================================
// V1.25 Plain-English, Mainstream-Familiar & Dad-Proof UX Contracts (Z70)
// ============================================================================

export const ShiftBreakKindValues = [
  'REST_BREAK',
  'MEAL_BREAK',
  'NON_PRODUCTIVE_BREAK',
] as const;
export const ShiftBreakKindSchema = z.enum(ShiftBreakKindValues);
export type ShiftBreakKind = z.infer<typeof ShiftBreakKindSchema>;

export const ShiftClockBodySchema = z
  .object({
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type ShiftClockBody = z.infer<typeof ShiftClockBodySchema>;

export const ShiftBreakBodySchema = z
  .object({
    break_kind: ShiftBreakKindSchema.default('REST_BREAK'),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export type ShiftBreakBody = z.infer<typeof ShiftBreakBodySchema>;

export const TechShiftEntryDtoSchema = z
  .object({
    id: UuidSchema,
    entry_kind: TechTimeEntryKindSchema,
    started_at: IsoDateTimeSchema,
    ended_at: IsoDateTimeSchema.nullable(),
    clocked_minutes: z.number().int().nonnegative(),
    notes: z.string().max(500).nullable(),
  })
  .strict();
export type TechShiftEntryDto = z.infer<typeof TechShiftEntryDtoSchema>;

export const TechPendingWeekSummaryDtoSchema = z
  .object({
    week_start_iso: IsoDateTimeSchema,
    week_end_iso: IsoDateTimeSchema,
    clocked_minutes: z.number().int().nonnegative(),
    flagged_hours: z.number().nonnegative(),
    rest_break_minutes: z.number().int().nonnegative(),
    unpaid_meal_minutes: z.number().int().nonnegative(),
    estimated_gross_cents: NonNegativeCentsSchema,
  })
  .strict();
export type TechPendingWeekSummaryDto = z.infer<typeof TechPendingWeekSummaryDtoSchema>;

export const TechShiftStateDtoSchema = z
  .object({
    active_shift: TechShiftEntryDtoSchema.nullable(),
    active_break: TechShiftEntryDtoSchema.nullable(),
    today_clocked_minutes: z.number().int().nonnegative(),
    current_week_pending: TechPendingWeekSummaryDtoSchema,
    payroll_notice: z.string().trim().min(1).max(300),
  })
  .strict();
export type TechShiftStateDto = z.infer<typeof TechShiftStateDtoSchema>;

export const CustomerApprovalPreviewDtoSchema = z
  .object({
    ro_id: UuidSchema,
    ro_number: z.number().int().positive(),
    ro_revision_id: UuidSchema,
    revision_number: z.number().int().positive(),
    customer_name: z.string().trim().min(1).max(160),
    recipient_phone: z.string().max(64).nullable(),
    recipient_email: z.string().max(254).nullable(),
    magic_link_url: z.string().trim().min(1).max(1000),
    sms_preview_text: z.string().trim().min(1).max(1000),
    parts_subtotal_cents: NonNegativeCentsSchema,
    labor_subtotal_cents: NonNegativeCentsSchema,
    fees_subtotal_cents: NonNegativeCentsSchema,
    discount_cents: NonNegativeCentsSchema,
    tax_cents: NonNegativeCentsSchema,
    grand_total_cents: NonNegativeCentsSchema,
    job_count: z.number().int().nonnegative(),
  })
  .strict();
export type CustomerApprovalPreviewDto = z.infer<typeof CustomerApprovalPreviewDtoSchema>;
