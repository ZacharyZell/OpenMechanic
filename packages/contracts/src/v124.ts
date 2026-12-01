import { z } from 'zod';
import { IsoDateTimeSchema, UuidSchema } from './entities.js';

// ============================================================================
// V1.24 Real-Shop Go-Live Hardening & Production Readiness Suite (Z69)
// ============================================================================

export const GoLiveOverallStatusValues = ['READY', 'WARNINGS', 'BLOCKED'] as const;
export const GoLiveOverallStatusSchema = z.enum(GoLiveOverallStatusValues);
export type GoLiveOverallStatus = z.infer<typeof GoLiveOverallStatusSchema>;

export const GoLiveCheckStatusValues = ['PASS', 'WARN', 'FAIL'] as const;
export const GoLiveCheckStatusSchema = z.enum(GoLiveCheckStatusValues);
export type GoLiveCheckStatus = z.infer<typeof GoLiveCheckStatusSchema>;

export const GoLiveCheckCategoryValues = [
  'DATABASE',
  'BACKUP',
  'SHOP_CONFIG',
  'FINANCE_TAX',
  'PRINTING',
  'INTEGRATIONS',
  'SECURITY',
] as const;
export const GoLiveCheckCategorySchema = z.enum(GoLiveCheckCategoryValues);
export type GoLiveCheckCategory = z.infer<typeof GoLiveCheckCategorySchema>;

export const BackupDrillStatusValues = ['PASSED', 'FAILED'] as const;
export const BackupDrillStatusSchema = z.enum(BackupDrillStatusValues);
export type BackupDrillStatus = z.infer<typeof BackupDrillStatusSchema>;

export const CsvDryRunDatasetValues = ['CUSTOMERS', 'VEHICLES', 'PARTS'] as const;
export const CsvDryRunDatasetSchema = z.enum(CsvDryRunDatasetValues);
export type CsvDryRunDataset = z.infer<typeof CsvDryRunDatasetSchema>;

export const PrintCalibrationFormatValues = [
  'thermal_80mm',
  'oil_sticker',
  'key_tag',
] as const;
export const PrintCalibrationFormatSchema = z.enum(PrintCalibrationFormatValues);
export type PrintCalibrationFormat = z.infer<typeof PrintCalibrationFormatSchema>;

export const IntegrationPreflightProviderValues = [
  'twilio',
  'stripe',
  'quickbooks',
  'plate_to_vin',
  'smtp',
] as const;
export const IntegrationPreflightProviderSchema = z.enum(IntegrationPreflightProviderValues);
export type IntegrationPreflightProvider = z.infer<typeof IntegrationPreflightProviderSchema>;

export const IntegrationPreflightStatusValues = [
  'CONFIGURED',
  'INACTIVE',
  'UNCONFIGURED',
] as const;
export const IntegrationPreflightStatusSchema = z.enum(IntegrationPreflightStatusValues);
export type IntegrationPreflightStatus = z.infer<typeof IntegrationPreflightStatusSchema>;

export const GoLiveReadinessCheckItemSchema = z
  .object({
    key: z.string().trim().min(1).max(80),
    category: GoLiveCheckCategorySchema,
    label: z.string().trim().min(1).max(160),
    status: GoLiveCheckStatusSchema,
    blocking: z.boolean(),
    detail: z.string().trim().min(1).max(500),
    fix_href: z.string().trim().min(1).max(200),
    fix_label: z.string().trim().min(1).max(80),
  })
  .strict();
export type GoLiveReadinessCheckItem = z.infer<typeof GoLiveReadinessCheckItemSchema>;

/**
 * Strictly metadata-only preflight DTO — zero raw secrets, OAuth tokens, or encrypted blobs permitted.
 */
export const IntegrationPreflightItemSchema = z
  .object({
    provider: IntegrationPreflightProviderSchema,
    label: z.string().trim().min(1).max(80),
    category: z.string().trim().min(1).max(64),
    configured: z.boolean(),
    is_active: z.boolean(),
    status: IntegrationPreflightStatusSchema,
    masked_preview: z.string().trim().max(120).nullable(),
    last_verified_at: IsoDateTimeSchema.nullable(),
    fix_href: z.string().trim().min(1).max(200),
  })
  .strict();
export type IntegrationPreflightItem = z.infer<typeof IntegrationPreflightItemSchema>;

export const BackupVerificationDrillDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    backup_job_id: UuidSchema.nullable(),
    encryption_algo: z.literal('AES-256-GCM'),
    sha256_checksum: z.string().regex(/^[0-9a-f]{64}$/),
    verified_table_counts: z.record(z.string(), z.number().int().nonnegative()),
    restore_duration_ms: z.number().int().nonnegative(),
    status: BackupDrillStatusSchema,
    error_summary: z.string().max(1000).nullable(),
    run_by_user_id: UuidSchema.nullable(),
    verified_at: IsoDateTimeSchema,
  })
  .strict();
export type BackupVerificationDrillDto = z.infer<typeof BackupVerificationDrillDtoSchema>;

export const GoLiveReadinessResponseSchema = z
  .object({
    shop_id: UuidSchema,
    shop_name: z.string().trim().min(1).max(160),
    migration_head: z.string().trim().min(1).max(120),
    rls_enforced_tables: z.number().int().nonnegative(),
    storage_backend: z.enum(['local', 's3']),
    storage_writable: z.boolean(),
    overall_status: GoLiveOverallStatusSchema,
    score_pct: z.number().int().min(0).max(100),
    pass_count: z.number().int().nonnegative(),
    warning_count: z.number().int().nonnegative(),
    blocking_count: z.number().int().nonnegative(),
    checked_at: IsoDateTimeSchema,
    snapshot_id: UuidSchema.nullable(),
    checks: z.array(GoLiveReadinessCheckItemSchema),
    latest_backup_drill: BackupVerificationDrillDtoSchema.nullable(),
    backup_drill_history: z.array(BackupVerificationDrillDtoSchema),
    integrations_preflight: z.array(IntegrationPreflightItemSchema),
  })
  .strict();
export type GoLiveReadinessResponse = z.infer<typeof GoLiveReadinessResponseSchema>;

export const RunBackupDrillBodySchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    backup_job_id: UuidSchema.nullable().optional(),
    simulate_tamper: z.boolean().optional().default(false),
  })
  .strict();
export type RunBackupDrillBody = z.infer<typeof RunBackupDrillBodySchema>;

export const BackupEncryptedEnvelopeMetaSchema = z
  .object({
    version: z.literal(1),
    algorithm: z.literal('aes-256-gcm'),
    encryption_key_id: z.string().trim().min(1).max(64),
    aad: z.string().trim().min(1).max(256),
    ciphertext_byte_size: z.number().int().nonnegative(),
  })
  .strict();
export type BackupEncryptedEnvelopeMeta = z.infer<typeof BackupEncryptedEnvelopeMetaSchema>;

export const RunBackupDrillResponseSchema = z
  .object({
    drill: BackupVerificationDrillDtoSchema,
    in_memory_only: z.literal(true),
    tamper_detected: z.boolean(),
    encrypted_envelope_meta: BackupEncryptedEnvelopeMetaSchema,
  })
  .strict();
export type RunBackupDrillResponse = z.infer<typeof RunBackupDrillResponseSchema>;

export const CsvDryRunBodySchema = z
  .object({
    dataset: CsvDryRunDatasetSchema,
    csv_text: z.string().min(1).max(2_000_000),
    source_hint: z.string().trim().max(64).optional(),
  })
  .strict();
export type CsvDryRunBody = z.infer<typeof CsvDryRunBodySchema>;

export const CsvDryRunIssueSchema = z
  .object({
    row_number: z.number().int().positive(),
    severity: z.enum(['ERROR', 'WARNING']),
    code: z.string().trim().min(1).max(64),
    field: z.string().trim().min(1).max(64),
    message: z.string().trim().min(1).max(300),
  })
  .strict();
export type CsvDryRunIssue = z.infer<typeof CsvDryRunIssueSchema>;

export const CsvDryRunDuplicateSchema = z
  .object({
    row_number: z.number().int().positive(),
    match_source: z.enum(['INTRA_CSV', 'EXISTING_DB']),
    match_key: z.string().trim().min(1).max(200),
    field: z.string().trim().min(1).max(64),
    existing_id: UuidSchema.nullable(),
  })
  .strict();
export type CsvDryRunDuplicate = z.infer<typeof CsvDryRunDuplicateSchema>;

export const CsvDryRunPreviewRowSchema = z
  .object({
    row_number: z.number().int().positive(),
    status: z.enum(['VALID', 'WARNING', 'ERROR']),
    is_duplicate: z.boolean(),
    normalized: z.record(z.string(), z.unknown()),
  })
  .strict();
export type CsvDryRunPreviewRow = z.infer<typeof CsvDryRunPreviewRowSchema>;

export const CsvDryRunResponseSchema = z
  .object({
    dry_run: z.literal(true),
    dataset: CsvDryRunDatasetSchema,
    detected_headers: z.array(z.string()),
    total_rows: z.number().int().nonnegative(),
    valid_rows: z.number().int().nonnegative(),
    warning_rows: z.number().int().nonnegative(),
    error_rows: z.number().int().nonnegative(),
    duplicate_count: z.number().int().nonnegative(),
    existing_db_duplicates: z.number().int().nonnegative(),
    intra_csv_duplicates: z.number().int().nonnegative(),
    issues: z.array(CsvDryRunIssueSchema),
    duplicates: z.array(CsvDryRunDuplicateSchema),
    preview_rows: z.array(CsvDryRunPreviewRowSchema),
  })
  .strict();
export type CsvDryRunResponse = z.infer<typeof CsvDryRunResponseSchema>;

export const PrintCalibrationShopHeaderSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    phone: z.string().max(64).nullable(),
    address: z.string().max(300).nullable(),
    state_reg_label: z.string().max(64).nullable(),
    state_reg_number: z.string().max(80).nullable(),
    epa_number: z.string().max(80).nullable(),
    public_slug: z.string().max(120).nullable(),
  })
  .strict();
export type PrintCalibrationShopHeader = z.infer<typeof PrintCalibrationShopHeaderSchema>;

export const PrintCalibrationPayloadSchema = z
  .object({
    format: PrintCalibrationFormatSchema,
    label: z.string().trim().min(1).max(80),
    dimensions_mm: z
      .object({
        width: z.number().positive(),
        height: z.number().positive().nullable(),
      })
      .strict(),
    dimensions_in: z
      .object({
        width: z.number().positive(),
        height: z.number().positive().nullable(),
      })
      .strict(),
    shop_header: PrintCalibrationShopHeaderSchema,
    sample_payload: z.record(z.string(), z.unknown()),
    calibration_marks: z.array(z.string()),
    printer_profile_hints: z.array(z.string()),
    generated_at: IsoDateTimeSchema,
  })
  .strict();
export type PrintCalibrationPayload = z.infer<typeof PrintCalibrationPayloadSchema>;
