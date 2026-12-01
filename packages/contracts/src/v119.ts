import { z } from 'zod';
import {
  ELM327_ALLOWED_AT_COMMANDS,
  ELM327_ALLOWED_OBD_PREFIXES,
  isReadOnlyObdCommand,
} from './elm327.js';
import { UuidSchema } from './entities.js';
import { DtcStatusSchema } from './enums.js';
import { DtcSeveritySchema, DtcSystemSchema } from './portal.js';

// ============================================================================
// V1.19 Live OBD-II Bluetooth Scanner & Hardened Plate-to-VIN Contracts
// ============================================================================

export const MAX_ELM327_FRAME_LEN = 4096;
export const MAX_OBD_RAW_SUMMARY_LEN = 16384;
export const MAX_OBD_DTCS_PER_SCAN = 64;

export const ObdScanPhaseValues = ['PRE_SCAN', 'DIAGNOSTIC', 'POST_SCAN'] as const;
export const ObdScanPhaseSchema = z.enum(ObdScanPhaseValues);
export type ObdScanPhase = z.infer<typeof ObdScanPhaseSchema>;

export const ObdTransportTypeValues = [
  'ANDROID_SPP',
  'WEB_BLE',
  'SIMULATOR',
  'MANUAL_PASTE',
] as const;
export const ObdTransportTypeSchema = z.enum(ObdTransportTypeValues);
export type ObdTransportType = z.infer<typeof ObdTransportTypeSchema>;

export const VinMatchStatusValues = [
  'MATCH',
  'MISMATCH',
  'VEHICLE_VIN_MISSING',
  'NOT_AVAILABLE',
] as const;
export const VinMatchStatusSchema = z.enum(VinMatchStatusValues);
export type VinMatchStatus = z.infer<typeof VinMatchStatusSchema>;

export const PlateLookupSourceValues = [
  'LOCAL_VEHICLE',
  'CACHE',
  'COMMERCIAL_LIVE',
  'SANDBOX',
] as const;
export const PlateLookupSourceSchema = z.enum(PlateLookupSourceValues);
export type PlateLookupSource = z.infer<typeof PlateLookupSourceSchema>;

export const PlateVendorDriverValues = [
  'carfax',
  'vinaudit',
  'vehicledatabases',
  'autocheck',
  'custom_https',
] as const;
export const PlateVendorDriverSchema = z.enum(PlateVendorDriverValues);
export type PlateVendorDriver = z.infer<typeof PlateVendorDriverSchema>;

function hasForbiddenCommandToken(text: string): boolean {
  const lines = text.split(/[\r\n>]+/);
  for (const rawLine of lines) {
    const norm = rawLine.trim().toUpperCase().replace(/\s+/g, '');
    if (!norm) continue;
    if (
      norm === '04' ||
      norm === '08' ||
      norm === '14' ||
      norm.startsWith('ATBI') ||
      norm.startsWith('ATPP') ||
      norm.startsWith('ATBRD') ||
      norm.startsWith('ATBRT')
    ) {
      return true;
    }
  }
  return false;
}

const BoundedFrameFieldSchema = z
  .string()
  .max(MAX_ELM327_FRAME_LEN)
  .refine((val) => !hasForbiddenCommandToken(val), 'Mode 04 clear commands are strictly forbidden');

export const Elm327RawFramesInputSchema = z
  .object({
    atrv: BoundedFrameFieldSchema.optional(),
    atdpn: BoundedFrameFieldSchema.optional(),
    pid0101: BoundedFrameFieldSchema.optional(),
    mode03: BoundedFrameFieldSchema.optional(),
    mode07: BoundedFrameFieldSchema.optional(),
    mode0A: BoundedFrameFieldSchema.optional(),
    mode0902: BoundedFrameFieldSchema.optional(),
    pid01A6: BoundedFrameFieldSchema.optional(),
    freezeFrame: z
      .record(
        z.string().refine((k) => isReadOnlyObdCommand(k), 'Unsupported or forbidden Mode 02 command'),
        BoundedFrameFieldSchema.optional(),
      )
      .optional(),
    rawTranscript: z
      .string()
      .max(MAX_OBD_RAW_SUMMARY_LEN)
      .refine((val) => !hasForbiddenCommandToken(val), 'Mode 04 clear commands are strictly forbidden')
      .optional(),
  })
  .strict();
export type Elm327RawFramesBody = z.infer<typeof Elm327RawFramesInputSchema>;

export const ObdReadinessMonitorSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  category: z.enum(['CONTINUOUS', 'NON_CONTINUOUS']),
  supported: z.boolean(),
  ready: z.boolean(),
});

export const ObdReadinessSummarySchema = z.object({
  mil_on: z.boolean(),
  confirmed_dtc_count: z.number().int().min(0),
  ignition_type: z.enum(['SPARK', 'COMPRESSION']),
  monitors: z.array(ObdReadinessMonitorSchema),
  supported_count: z.number().int().min(0),
  ready_count: z.number().int().min(0),
  incomplete_count: z.number().int().min(0),
});

export const ObdFreezeFrameSnapshotSchema = z.object({
  trigger_dtc: z.string().nullable().optional(),
  coolant_temp_c: z.number().int().nullable().optional(),
  coolant_temp_f: z.number().int().nullable().optional(),
  engine_rpm: z.number().int().min(0).nullable().optional(),
  vehicle_speed_kmh: z.number().int().min(0).nullable().optional(),
  vehicle_speed_mph: z.number().int().min(0).nullable().optional(),
  stft_b1_pct_tenths: z.number().int().nullable().optional(),
  ltft_b1_pct_tenths: z.number().int().nullable().optional(),
  summary_note: z.string().max(1000).nullable().optional(),
});

export const ParsedObdDtcBodySchema = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[PBCU][0-9A-F]{4}$/),
    system: DtcSystemSchema,
    severity: DtcSeveritySchema,
    status: z.enum(['ACTIVE', 'PENDING', 'PERMANENT']),
  })
  .strict();

export const CreateObdScanBodySchema = z
  .object({
    scan_phase: ObdScanPhaseSchema,
    transport_type: ObdTransportTypeSchema,
    adapter_name: z.string().trim().max(120).nullable().optional(),
    protocol_name: z.string().trim().max(64).nullable().optional(),
    odometer_km: z.number().int().min(0).max(5_000_000).nullable().optional(),
    raw_frames: Elm327RawFramesInputSchema.optional(),
    ecu_vin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-HJ-NPR-Z0-9]{17}$/)
      .nullable()
      .optional(),
    battery_voltage_mv: z.number().int().min(0).max(60_000).nullable().optional(),
    readiness: ObdReadinessSummarySchema.nullable().optional(),
    freeze_frame: ObdFreezeFrameSnapshotSchema.optional(),
    dtcs: z.array(ParsedObdDtcBodySchema).max(MAX_OBD_DTCS_PER_SCAN).optional(),
    raw_summary_text: z.string().max(MAX_OBD_RAW_SUMMARY_LEN).nullable().optional(),
    mark_missing_active_cleared: z.boolean().default(false),
    commands_executed: z
      .array(z.string())
      .max(64)
      .refine(
        (cmds) => cmds.every((cmd) => isReadOnlyObdCommand(cmd)),
        `Only read-only ELM327 commands (${[...ELM327_ALLOWED_AT_COMMANDS, ...ELM327_ALLOWED_OBD_PREFIXES].join(', ')}) are permitted`,
      )
      .optional(),
  })
  .strict();
export type CreateObdScanBody = z.infer<typeof CreateObdScanBodySchema>;

export const ApplyEcuVinBodySchema = z
  .object({
    force_overwrite: z.boolean().default(false),
  })
  .strict();
export type ApplyEcuVinBody = z.infer<typeof ApplyEcuVinBodySchema>;

export const ObdScanMatchedDtcSchema = z.object({
  code: z.string(),
  system: DtcSystemSchema,
  severity: DtcSeveritySchema,
  status: DtcStatusSchema,
  description: z.string(),
  freeze_frame_note: z.string().nullable(),
  matched_tree: z
    .object({
      id: UuidSchema,
      title: z.string(),
      source_type: z.string(),
    })
    .nullable(),
  confirmed_fixes_count: z.number().int().min(0),
  top_confirmed_fix: z
    .object({
      id: UuidSchema,
      fix_title: z.string(),
      median_labor_hours: z.number().nullable(),
      success_count: z.number().int().min(0),
    })
    .nullable(),
  repair_info_url: z.string(),
  alldata_url: z.string(),
});
export type ObdScanMatchedDtc = z.infer<typeof ObdScanMatchedDtcSchema>;

export const ObdScanDiffSchema = z.object({
  baseline_scan_id: UuidSchema,
  resolved_codes: z.array(z.string()),
  remaining_codes: z.array(z.string()),
  new_codes: z.array(z.string()),
});
export type ObdScanDiff = z.infer<typeof ObdScanDiffSchema>;

export const ObdScanSessionDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  inspection_id: UuidSchema,
  vehicle_id: UuidSchema,
  scanned_by_user_id: UuidSchema.nullable(),
  scan_phase: ObdScanPhaseSchema,
  transport_type: ObdTransportTypeSchema,
  adapter_name: z.string().nullable(),
  protocol_name: z.string().nullable(),
  ecu_vin: z.string().nullable(),
  vin_match_status: VinMatchStatusSchema,
  battery_voltage_mv: z.number().int().nullable(),
  odometer_km: z.number().int().nullable(),
  mil_on: z.boolean(),
  confirmed_dtc_count: z.number().int().min(0),
  readiness: ObdReadinessSummarySchema.nullable(),
  freeze_frame: ObdFreezeFrameSnapshotSchema,
  dtcs: z.array(ParsedObdDtcBodySchema),
  raw_summary_text: z.string().nullable(),
  created_at: z.string().datetime(),
});
export type ObdScanSessionDto = z.infer<typeof ObdScanSessionDtoSchema>;

export const CreateObdScanResponseSchema = z.object({
  scan: ObdScanSessionDtoSchema,
  matched_dtcs: z.array(ObdScanMatchedDtcSchema),
  pre_vs_post_diff: ObdScanDiffSchema.nullable(),
  vehicle_vin: z.string().nullable(),
});
export type CreateObdScanResponse = z.infer<typeof CreateObdScanResponseSchema>;

export const ListObdScansResponseSchema = z.object({
  ro_id: UuidSchema,
  inspection_id: UuidSchema,
  vehicle_vin: z.string().nullable(),
  scans: z.array(ObdScanSessionDtoSchema),
  matched_dtcs: z.array(ObdScanMatchedDtcSchema),
  pre_vs_post_diff: ObdScanDiffSchema.nullable(),
});
export type ListObdScansResponse = z.infer<typeof ListObdScansResponseSchema>;

export const ApplyEcuVinResponseSchema = z.object({
  vehicle_id: UuidSchema,
  vin: z.string(),
  vin_check_digit_valid: z.boolean(),
  year: z.number().int().nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  trim: z.string().nullable(),
  engine: z.string().nullable(),
});
export type ApplyEcuVinResponse = z.infer<typeof ApplyEcuVinResponseSchema>;

// ----------------------------------------------------------------------------
// Plate-to-VIN Schemas
// ----------------------------------------------------------------------------

export const PlateToVinBodySchema = z
  .object({
    plate: z.string().trim().min(2).max(16),
    state_code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'state_code must be a 2-letter US state code'),
    mode: z.enum(['LIVE', 'SANDBOX']).default('LIVE'),
    force_refresh: z.boolean().default(false),
    include_safety_alerts: z.boolean().default(true),
  })
  .strict();
export type PlateToVinBody = z.infer<typeof PlateToVinBodySchema>;

export const PlateToVinResponseSchema = z.object({
  source: PlateLookupSourceSchema,
  cache_hit: z.boolean(),
  is_sandbox: z.boolean(),
  provider: z.string(),
  plate_normalized: z.string(),
  state_code: z.string(),
  vin: z.string().nullable(),
  vin_check_digit_valid: z.boolean(),
  local_vehicle: z
    .object({
      vehicle_id: UuidSchema,
      customer_id: UuidSchema,
      customer_name: z.string(),
      year: z.number().int().nullable(),
      make: z.string().nullable(),
      model: z.string().nullable(),
      vin: z.string().nullable(),
    })
    .nullable(),
  decode: z
    .object({
      decoded: z.boolean(),
      year: z.number().int().nullable(),
      make: z.string().nullable(),
      model: z.string().nullable(),
      trim: z.string().nullable(),
      engine: z.string().nullable(),
      transmission: z.string().nullable(),
      drivetrain: z.string().nullable(),
      fallbackReason: z.string().optional(),
    })
    .nullable(),
  safety_alerts: z.unknown().nullable(),
  fetched_at: z.string().datetime(),
  expires_at: z.string().datetime().nullable(),
});
export type PlateToVinResponse = z.infer<typeof PlateToVinResponseSchema>;
