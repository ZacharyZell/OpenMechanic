import { z } from 'zod';
import { UuidSchema } from './entities.js';
import {
  ScheduleExceptionTypeSchema,
  TimeOffStatusSchema,
  TimeOffTypeSchema,
} from './enums.js';

export const LocalTimeStringSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Expected HH:MM or HH:MM:SS 24-hour time');

export const IsoDateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD date');

/**
 * Parses an HH:MM or HH:MM:SS 24-hour local time string into integer minutes [0, 1439].
 */
export function parseTimeToMinutes(hhmm: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(hhmm.trim());
  if (!match) {
    throw new Error(`Invalid local time string: "${hhmm}"`);
  }
  return Number.parseInt(match[1]!, 10) * 60 + Number.parseInt(match[2]!, 10);
}

/**
 * Formats [openMin, closeMin] integer minutes as canonical "HH:MM-HH:MM".
 */
export function formatMinutesWindow(openMin: number, closeMin: number): string {
  const fmt = (totalMinutes: number): string => {
    const clamped = Math.max(0, Math.min(24 * 60, Math.trunc(totalMinutes)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  };
  return `${fmt(openMin)}-${fmt(closeMin)}`;
}

export const UpsertScheduleExceptionBodySchema = z
  .object({
    exception_date: IsoDateOnlySchema,
    exception_type: ScheduleExceptionTypeSchema,
    open_time: LocalTimeStringSchema.nullable().optional(),
    close_time: LocalTimeStringSchema.nullable().optional(),
    label: z.string().trim().min(1).max(120),
    notes: z.string().trim().max(400).nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.exception_type === 'CLOSED') {
      if (val.open_time != null || val.close_time != null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'CLOSED exception must not specify open_time or close_time',
        });
      }
      return;
    }
    if (!val.open_time || !val.close_time) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'MODIFIED_HOURS exception requires both open_time and close_time',
      });
      return;
    }
    if (parseTimeToMinutes(val.close_time) <= parseTimeToMinutes(val.open_time)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'close_time must be strictly after open_time',
      });
    }
  });
export type UpsertScheduleExceptionBody = z.infer<typeof UpsertScheduleExceptionBodySchema>;

export const ShopScheduleExceptionSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    exception_date: IsoDateOnlySchema,
    exception_type: ScheduleExceptionTypeSchema,
    open_time: z.string().nullable(),
    close_time: z.string().nullable(),
    label: z.string().min(1),
    notes: z.string().nullable(),
    created_by_user_id: UuidSchema.nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type ShopScheduleException = z.infer<typeof ShopScheduleExceptionSchema>;

export const EmployeeDayScheduleInputSchema = z
  .object({
    day_of_week: z.number().int().min(0).max(6),
    is_working: z.boolean(),
    shift_start_local: LocalTimeStringSchema,
    shift_end_local: LocalTimeStringSchema,
    lunch_start_local: LocalTimeStringSchema.nullable().optional(),
    lunch_end_local: LocalTimeStringSchema.nullable().optional(),
    primary_bay_label: z.string().trim().max(40).nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const startMin = parseTimeToMinutes(val.shift_start_local);
    const endMin = parseTimeToMinutes(val.shift_end_local);
    if (val.is_working && endMin <= startMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'shift_end_local must be strictly after shift_start_local when working',
      });
    }
    const hasLunchStart = val.lunch_start_local != null;
    const hasLunchEnd = val.lunch_end_local != null;
    if (hasLunchStart !== hasLunchEnd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'lunch_start_local and lunch_end_local must both be set or both omitted',
      });
      return;
    }
    if (hasLunchStart && hasLunchEnd) {
      const lunchStart = parseTimeToMinutes(val.lunch_start_local!);
      const lunchEnd = parseTimeToMinutes(val.lunch_end_local!);
      if (lunchEnd <= lunchStart) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'lunch_end_local must be after lunch_start_local',
        });
      }
      if (lunchStart < startMin || lunchEnd > endMin) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'lunch window must fall inside shift_start_local..shift_end_local',
        });
      }
    }
  });
export type EmployeeDayScheduleInput = z.infer<typeof EmployeeDayScheduleInputSchema>;

export const EmployeeWeeklyShiftSchema = z
  .object({
    id: UuidSchema.optional(),
    shop_id: UuidSchema.optional(),
    user_id: UuidSchema.optional(),
    day_of_week: z.number().int().min(0).max(6),
    is_working: z.boolean(),
    shift_start_local: LocalTimeStringSchema,
    shift_end_local: LocalTimeStringSchema,
    lunch_start_local: LocalTimeStringSchema.nullable(),
    lunch_end_local: LocalTimeStringSchema.nullable(),
    primary_bay_label: z.string().nullable(),
  })
  .strict();
export type EmployeeWeeklyShift = z.infer<typeof EmployeeWeeklyShiftSchema>;

export const UpsertEmployeeWeeklyScheduleBodySchema = z
  .object({
    days: z.array(EmployeeDayScheduleInputSchema).min(1).max(7),
  })
  .strict();
export type UpsertEmployeeWeeklyScheduleBody = z.infer<
  typeof UpsertEmployeeWeeklyScheduleBodySchema
>;

export const CreateTimeOffBodySchema = z
  .object({
    user_id: UuidSchema.optional(),
    start_date: IsoDateOnlySchema,
    end_date: IsoDateOnlySchema,
    time_off_type: TimeOffTypeSchema.optional().default('VACATION'),
    reason: z.string().trim().max(400).nullable().optional(),
  })
  .strict()
  .refine((val) => val.end_date >= val.start_date, {
    message: 'end_date must be on or after start_date',
  });
export type CreateTimeOffBody = z.infer<typeof CreateTimeOffBodySchema>;

export const ReviewTimeOffBodySchema = z
  .object({
    status: z.enum(['APPROVED', 'DENIED']),
    review_note: z.string().trim().max(400).nullable().optional(),
  })
  .strict();
export type ReviewTimeOffBody = z.infer<typeof ReviewTimeOffBodySchema>;

export const EmployeeTimeOffSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    user_id: UuidSchema,
    employee_name: z.string().optional(),
    start_date: IsoDateOnlySchema,
    end_date: IsoDateOnlySchema,
    time_off_type: TimeOffTypeSchema,
    status: TimeOffStatusSchema,
    reason: z.string().nullable(),
    reviewed_by_user_id: UuidSchema.nullable(),
    reviewed_by_name: z.string().nullable().optional(),
    reviewed_at: z.string().nullable(),
    review_note: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();
export type EmployeeTimeOff = z.infer<typeof EmployeeTimeOffSchema>;

export const DailyCapacityBarSchema = z
  .object({
    date: IsoDateOnlySchema,
    day_label: z.string(),
    is_closed: z.boolean(),
    exception_label: z.string().nullable(),
    shop_open_hours: z.string().nullable(),
    bay_capacity_hours: z.number().nonnegative(),
    tech_scheduled_hours: z.number().nonnegative(),
    booked_hours: z.number().nonnegative(),
    effective_capacity_hours: z.number().nonnegative(),
    utilization_pct: z.number().int().nonnegative(),
    pending_time_off_count: z.number().int().nonnegative(),
    overbooked: z.boolean(),
  })
  .strict();
export type DailyCapacityBar = z.infer<typeof DailyCapacityBarSchema>;

export const TeamMemberScheduleDtoSchema = z
  .object({
    user_id: UuidSchema,
    full_name: z.string(),
    role_code: z.string(),
    is_public_mechanic: z.boolean(),
    has_explicit_schedule: z.boolean(),
    days: z.array(EmployeeWeeklyShiftSchema),
  })
  .strict();
export type TeamMemberScheduleDto = z.infer<typeof TeamMemberScheduleDtoSchema>;

export const SchedulerWorkspaceResponseSchema = z
  .object({
    shop_timezone: z.string(),
    business_hours: z.record(z.string(), z.string().nullable()),
    bay_labels: z.array(z.string()),
    exceptions: z.array(ShopScheduleExceptionSchema),
    team_schedules: z.array(TeamMemberScheduleDtoSchema),
    time_off_requests: z.array(EmployeeTimeOffSchema),
    capacity_7d: z.array(DailyCapacityBarSchema),
  })
  .strict();
export type SchedulerWorkspaceResponse = z.infer<typeof SchedulerWorkspaceResponseSchema>;

/**
 * Computes net productive weekly minutes across a technician's weekly schedule rows
 * (deducting configured lunch windows).
 */
export function computeEmployeeWeeklyScheduledMinutes(
  days: ReadonlyArray<{
    is_working: boolean;
    shift_start_local: string;
    shift_end_local: string;
    lunch_start_local?: string | null;
    lunch_end_local?: string | null;
  }>,
): number {
  let totalMinutes = 0;
  for (const day of days) {
    if (!day.is_working) continue;
    const startMin = parseTimeToMinutes(day.shift_start_local);
    const endMin = parseTimeToMinutes(day.shift_end_local);
    if (endMin <= startMin) continue;
    let dayMinutes = endMin - startMin;
    if (day.lunch_start_local && day.lunch_end_local) {
      const lunchStart = parseTimeToMinutes(day.lunch_start_local);
      const lunchEnd = parseTimeToMinutes(day.lunch_end_local);
      if (lunchEnd > lunchStart) {
        const clampedStart = Math.max(startMin, lunchStart);
        const clampedEnd = Math.min(endMin, lunchEnd);
        if (clampedEnd > clampedStart) {
          dayMinutes -= clampedEnd - clampedStart;
        }
      }
    }
    totalMinutes += Math.max(0, dayMinutes);
  }
  return totalMinutes;
}

/**
 * Pure availability gate for public slot generation & booking validation.
 * Zero-config fallback: employees with `hasExplicitSchedule === false` gracefully
 * default to shop operating hours unless blocked by approved time-off.
 */
export function isTechScheduledForWindow(input: {
  hasExplicitSchedule: boolean;
  daySchedule?: {
    is_working: boolean;
    shift_start_local: string;
    shift_end_local: string;
    lunch_start_local?: string | null;
    lunch_end_local?: string | null;
  } | null;
  slotStartMin: number;
  slotEndMin: number;
  onApprovedTimeOff?: boolean;
}): boolean {
  if (input.onApprovedTimeOff === true) return false;
  if (input.slotEndMin <= input.slotStartMin) return false;
  if (!input.hasExplicitSchedule) {
    return true;
  }
  const day = input.daySchedule;
  if (!day || !day.is_working) {
    return false;
  }
  const shiftStart = parseTimeToMinutes(day.shift_start_local);
  const shiftEnd = parseTimeToMinutes(day.shift_end_local);
  if (input.slotStartMin < shiftStart || input.slotEndMin > shiftEnd) {
    return false;
  }
  if (day.lunch_start_local && day.lunch_end_local) {
    const lunchStart = parseTimeToMinutes(day.lunch_start_local);
    const lunchEnd = parseTimeToMinutes(day.lunch_end_local);
    const overlapsLunch = input.slotStartMin < lunchEnd && input.slotEndMin > lunchStart;
    if (overlapsLunch) {
      return false;
    }
  }
  return true;
}
