import { z } from 'zod';
import { UuidSchema } from './entities.js';

export const TimecardRoundingModeValues = ['none', '5m', '6m', '15m'] as const;
export const TimecardRoundingModeSchema = z.enum(TimecardRoundingModeValues);
export type TimecardRoundingMode = z.infer<typeof TimecardRoundingModeSchema>;

export const TimecardOvertimeRuleValues = ['ca_daily_8h', 'standard_weekly_40h'] as const;
export const TimecardOvertimeRuleSchema = z.enum(TimecardOvertimeRuleValues);
export type TimecardOvertimeRule = z.infer<typeof TimecardOvertimeRuleSchema>;

export const OcrProviderValues = [
  'gemini_vision',
  'apple_vision',
  'tesseract',
  'manual',
] as const;
export const OcrProviderSchema = z.enum(OcrProviderValues);
export type OcrProvider = z.infer<typeof OcrProviderSchema>;

export const HhMmStringSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM 24-hour time');

export const TimecardCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((val) => {
    const [yStr, mStr, dStr] = val.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }, 'Invalid calendar date');

export const ScannedTimecardDaySchema = z
  .object({
    date: TimecardCalendarDateSchema,
    day_label: z.string().trim().min(1).max(32),
    am_in: HhMmStringSchema.nullable(),
    lunch_out: HhMmStringSchema.nullable(),
    lunch_in: HhMmStringSchema.nullable(),
    pm_out: HhMmStringSchema.nullable(),
    confidence: z.enum(['high', 'medium', 'low']),
    needs_review: z.boolean(),
    review_reason: z.string().trim().max(240).nullable().optional().default(null),
    notes: z.string().trim().max(240).nullable().optional().default(null),
  })
  .strict();
export type ScannedTimecardDay = z.infer<typeof ScannedTimecardDaySchema>;

export const TimecardScanResponseSchema = z
  .object({
    ocr_provider: OcrProviderSchema,
    ocr_warnings: z.array(z.string().max(300)),
    employee_name_detected: z.string().trim().max(160).nullable(),
    matched_user_id: UuidSchema.nullable(),
    week_start_date: TimecardCalendarDateSchema,
    rounding_mode: TimecardRoundingModeSchema,
    overtime_rule: TimecardOvertimeRuleSchema,
    days: z.array(ScannedTimecardDaySchema).min(1).max(7),
  })
  .strict();
export type TimecardScanResponse = z.infer<typeof TimecardScanResponseSchema>;

function hhMmToMins(val: string | null): number | null {
  if (!val) return null;
  const [h, m] = val.split(':').map(Number);
  return h! * 60 + m!;
}

export const CommitTimecardDayInputSchema = z
  .object({
    date: TimecardCalendarDateSchema,
    am_in: HhMmStringSchema.nullable(),
    lunch_out: HhMmStringSchema.nullable(),
    lunch_in: HhMmStringSchema.nullable(),
    pm_out: HhMmStringSchema.nullable(),
    notes: z.string().trim().max(240).nullable().optional(),
  })
  .strict()
  .superRefine((day, ctx) => {
    const hasShiftStart = day.am_in !== null;
    const hasShiftEnd = day.pm_out !== null;
    const hasLunchStart = day.lunch_out !== null;
    const hasLunchEnd = day.lunch_in !== null;

    if (hasShiftStart !== hasShiftEnd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Both am_in and pm_out are required for a worked day',
      });
      return;
    }
    if (hasLunchStart !== hasLunchEnd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Both lunch_out and lunch_in are required when entering a meal break',
      });
      return;
    }
    if (!hasShiftStart && (hasLunchStart || hasLunchEnd)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'am_in and pm_out are required when a meal break is provided',
      });
      return;
    }
    if (hasShiftStart && hasShiftEnd) {
      const amIn = hhMmToMins(day.am_in)!;
      const pmOut = hhMmToMins(day.pm_out)!;
      if (pmOut < amIn) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'pm_out must be on or after am_in',
        });
        return;
      }
      if (hasLunchStart && hasLunchEnd) {
        const lOut = hhMmToMins(day.lunch_out)!;
        const lIn = hhMmToMins(day.lunch_in)!;
        if (lOut < amIn || lIn < lOut || pmOut < lIn) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Punches must follow chronological order (am_in <= lunch_out <= lunch_in <= pm_out)',
          });
        }
      }
    }
  });
export type CommitTimecardDayInput = z.infer<typeof CommitTimecardDayInputSchema>;

export const CommitTimecardScanBodySchema = z
  .object({
    user_id: UuidSchema,
    week_start_date: TimecardCalendarDateSchema,
    rounding_mode: TimecardRoundingModeSchema.default('none'),
    overtime_rule: TimecardOvertimeRuleSchema.default('ca_daily_8h'),
    override_reason: z.string().trim().min(2).max(500).default('Paper time card scan entry'),
    replace_existing: z.boolean().default(false),
    days: z.array(CommitTimecardDayInputSchema).min(1).max(7),
  })
  .strict();
export type CommitTimecardScanBody = z.infer<typeof CommitTimecardScanBodySchema>;

export const CommitTimecardScanResponseSchema = z
  .object({
    user_id: UuidSchema,
    week_start_date: TimecardCalendarDateSchema,
    committed_days: z.number().int().nonnegative(),
    inserted_entries_count: z.number().int().nonnegative(),
    replaced_entries_count: z.number().int().nonnegative(),
    total_net_minutes: z.number().int().nonnegative(),
    total_lunch_minutes: z.number().int().nonnegative(),
    entry_ids: z.array(UuidSchema),
  })
  .strict();
export type CommitTimecardScanResponse = z.infer<typeof CommitTimecardScanResponseSchema>;

export const ExportTimecardScanBodySchema = z
  .object({
    format: z.enum(['xlsx', 'csv']).default('xlsx'),
    employee_name: z.string().trim().min(1).max(160).default('Employee'),
    week_start_date: TimecardCalendarDateSchema,
    rounding_mode: TimecardRoundingModeSchema.default('none'),
    overtime_rule: TimecardOvertimeRuleSchema.default('ca_daily_8h'),
    days: z.array(CommitTimecardDayInputSchema).min(1).max(7),
  })
  .strict();
export type ExportTimecardScanBody = z.infer<typeof ExportTimecardScanBodySchema>;
