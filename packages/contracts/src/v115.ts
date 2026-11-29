import { z } from 'zod';
import { UuidSchema } from './entities.js';

// ============================================================================
// V1.15 QuickBooks Online OAuth 2.0, COA Auto-Mapper & Auto-Sync Schemas
// ============================================================================

export const QboEnvironmentValues = ['production', 'sandbox'] as const;
export const QboEnvironmentSchema = z.enum(QboEnvironmentValues);
export type QboEnvironment = z.infer<typeof QboEnvironmentSchema>;

export const QboOAuthModeValues = ['platform', 'byo', 'unconfigured'] as const;
export const QboOAuthModeSchema = z.enum(QboOAuthModeValues);
export type QboOAuthMode = z.infer<typeof QboOAuthModeSchema>;

export const QboTokenHealthValues = [
  'HEALTHY',
  'EXPIRING_SOON',
  'REFRESH_EXPIRED',
  'RECONNECT_REQUIRED',
  'DISCONNECTED',
] as const;
export const QboTokenHealthSchema = z.enum(QboTokenHealthValues);
export type QboTokenHealth = z.infer<typeof QboTokenHealthSchema>;

export const QBO_ALLOWED_RETURN_TO_REGEX =
  /^\/counter\/(settings|reports|onboarding)(\?[a-zA-Z0-9_=&%-]*)?$/;

/**
 * Validates that a QBO OAuth post-callback redirect path stays strictly inside
 * `/counter/settings`, `/counter/reports`, or `/counter/onboarding` (zero open-redirect bypass vectors).
 */
export function isValidQboReturnTo(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  if (/[\r\n\0\s]/.test(raw)) return false;
  const trimmed = raw.trim();
  if (
    trimmed.includes('..') ||
    trimmed.includes('//') ||
    trimmed.includes('\\') ||
    /^https?:/i.test(trimmed) ||
    /^javascript:/i.test(trimmed)
  ) {
    return false;
  }
  return QBO_ALLOWED_RETURN_TO_REGEX.test(trimmed);
}

/**
 * Normalizes and validates an optional QBO OAuth return_to path, defaulting to
 * `/counter/settings` when omitted.
 */
export function normalizeQboReturnTo(raw?: string | null): string {
  if (!raw || raw.trim().length === 0) {
    return '/counter/settings';
  }
  const trimmed = raw.trim();
  if (!isValidQboReturnTo(trimmed)) {
    throw new Error(
      'return_to must be an internal /counter/settings, /counter/reports, or /counter/onboarding path',
    );
  }
  return trimmed;
}

export const QboOAuthStartBodySchema = z
  .object({
    environment: QboEnvironmentSchema.optional(),
    return_to: z
      .string()
      .trim()
      .max(200)
      .refine(isValidQboReturnTo, {
        message:
          'return_to must be an internal /counter/settings, /counter/reports, or /counter/onboarding path',
      })
      .optional()
      .default('/counter/settings'),
  })
  .strict();
export type QboOAuthStartBody = z.infer<typeof QboOAuthStartBodySchema>;

export const QboOAuthConfigDtoSchema = z.object({
  oauth_mode: QboOAuthModeSchema,
  platform_configured: z.boolean(),
  byo_configured: z.boolean(),
  can_connect: z.boolean(),
  connected: z.boolean(),
  reconnect_required: z.boolean(),
  token_health: QboTokenHealthSchema,
  environment: QboEnvironmentSchema,
  redirect_uri: z.string(),
  company_name: z.string().nullable(),
  realm_id_masked: z.string().nullable(),
  access_token_expires_at: z.string().nullable(),
  refresh_token_expires_at: z.string().nullable(),
  last_refresh_error: z.string().nullable(),
});
export type QboOAuthConfigDto = z.infer<typeof QboOAuthConfigDtoSchema>;

export const QboAccountOptionSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  fully_qualified_name: z.string().trim().min(1),
  account_type: z.string().trim().min(1),
  account_sub_type: z.string().nullable().default(null),
  active: z.boolean().default(true),
  current_balance: z.number().nullable().default(null),
});
export type QboAccountOption = z.infer<typeof QboAccountOptionSchema>;

export const QboCoaMappingSchema = z
  .object({
    partsSalesAccount: z.string().trim().max(120).nullable().optional().default(null),
    laborSalesAccount: z.string().trim().max(120).nullable().optional().default(null),
    subletSalesAccount: z.string().trim().max(120).nullable().optional().default(null),
    feesAccount: z.string().trim().max(120).nullable().optional().default(null),
    salesTaxPayableAccount: z.string().trim().max(120).nullable().optional().default(null),
    coreLiabilityAccount: z.string().trim().max(120).nullable().optional().default(null),
    discountsAccount: z.string().trim().max(120).nullable().optional().default(null),
    clearingBankAccount: z.string().trim().max(120).nullable().optional().default(null),
  })
  .strict();
export type QboCoaMapping = z.infer<typeof QboCoaMappingSchema>;

export const QboSyncSettingsDtoSchema = z.object({
  shop_id: UuidSchema,
  auto_sync_on_finalize: z.boolean(),
  daily_auto_sync_enabled: z.boolean(),
  daily_sync_hour_local: z.number().int().min(0).max(23),
  coa_mapping: QboCoaMappingSchema,
  cached_accounts: z.array(QboAccountOptionSchema),
  accounts_fetched_at: z.string().nullable(),
  last_auto_sync_at: z.string().nullable(),
  last_auto_sync_status: z.enum(['SUCCEEDED', 'PARTIAL', 'FAILED']).nullable(),
  last_auto_sync_error: z.string().nullable(),
  updated_at: z.string(),
});
export type QboSyncSettingsDto = z.infer<typeof QboSyncSettingsDtoSchema>;

export const UpdateQboSyncSettingsBodySchema = z
  .object({
    auto_sync_on_finalize: z.boolean().optional(),
    daily_auto_sync_enabled: z.boolean().optional(),
    daily_sync_hour_local: z.number().int().min(0).max(23).optional(),
    coa_mapping: QboCoaMappingSchema.partial().optional(),
  })
  .strict();
export type UpdateQboSyncSettingsBody = z.infer<typeof UpdateQboSyncSettingsBodySchema>;
