import { z } from 'zod';

export const TireMeasurementSchema = z
  .object({
    tread_32nds: z.number().finite().min(0).max(32).nullable().optional(),
    pressure_psi: z.number().finite().min(0).max(150).nullable().optional(),
    dot_code: z.string().trim().max(32).nullable().optional(),
  })
  .strict();
export type TireMeasurement = z.infer<typeof TireMeasurementSchema>;

export const BatteryHealthStatusSchema = z.enum(['GOOD', 'MARGINAL', 'REPLACE']);
export type BatteryHealthStatus = z.infer<typeof BatteryHealthStatusSchema>;

export const VehicleHealthMeasurementsSchema = z
  .object({
    tires: z
      .object({
        fl: TireMeasurementSchema.optional(),
        fr: TireMeasurementSchema.optional(),
        rl: TireMeasurementSchema.optional(),
        rr: TireMeasurementSchema.optional(),
      })
      .strict()
      .optional(),
    brakes: z
      .object({
        fl_mm: z.number().finite().min(0).max(30).nullable().optional(),
        fr_mm: z.number().finite().min(0).max(30).nullable().optional(),
        rl_mm: z.number().finite().min(0).max(30).nullable().optional(),
        rr_mm: z.number().finite().min(0).max(30).nullable().optional(),
      })
      .strict()
      .optional(),
    battery: z
      .object({
        measured_cca: z.number().int().nonnegative().nullable().optional(),
        rated_cca: z.number().int().nonnegative().nullable().optional(),
        voltage: z.number().finite().min(0).max(48).nullable().optional(),
        health_status: BatteryHealthStatusSchema.nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type VehicleHealthMeasurements = z.infer<typeof VehicleHealthMeasurementsSchema>;

export const DtcSystemSchema = z.enum(['POWERTRAIN', 'BODY', 'CHASSIS', 'NETWORK']);
export type DtcSystem = z.infer<typeof DtcSystemSchema>;

export const DtcSeveritySchema = z.enum(['CRITICAL', 'WARNING', 'INFO']);
export type DtcSeverity = z.infer<typeof DtcSeveritySchema>;

export const DtcStatusSchema = z.enum(['ACTIVE', 'PENDING', 'HISTORY', 'CLEARED']);
export type DtcStatus = z.infer<typeof DtcStatusSchema>;

export const DiagnosticTroubleCodeSchema = z
  .object({
    id: z.string().uuid(),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[PBCU][0-9A-F]{4}$/i, 'DTC must match OBD-II format (e.g. P0420)'),
    system: DtcSystemSchema,
    severity: DtcSeveritySchema,
    status: DtcStatusSchema,
    description: z.string().min(1),
    freeze_frame_note: z.string().nullable().optional(),
    scan_tool_source: z.string().nullable().optional(),
    linked_job_id: z.string().uuid().nullable().optional(),
  })
  .strict();
export type DiagnosticTroubleCode = z.infer<typeof DiagnosticTroubleCodeSchema>;
