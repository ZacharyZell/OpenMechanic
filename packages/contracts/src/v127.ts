import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import { RoleCodeSchema, type RoleCode } from './enums.js';

// ============================================================================
// V1.27 Team, Employee Profiles, Staff Login & Granular Permissions (Z72)
// ============================================================================

export const PermissionCategoryValues = ['COUNTER', 'PARTS', 'ACCOUNTING', 'ADMIN'] as const;
export const PermissionCategorySchema = z.enum(PermissionCategoryValues);
export type PermissionCategory = z.infer<typeof PermissionCategorySchema>;

export const PermissionCodeValues = [
  // Group 1: Counter & Pricing
  'ro.estimate_write',
  'ro.discounts_apply',
  'billing.invoice_collect',
  'billing.void_refund',
  // Group 2: Parts & Inventory
  'parts.inventory_manage',
  'parts.po_order_receive',
  'parts.cores_rma_sublets',
  // Group 3: Accounting, Reports & Payroll
  'reports.financial_view',
  'accounting.closeout_tax',
  'payroll.view_rates',
  'payroll.run_approve',
  'enterprise.rollup_transfers',
  // Group 4: Shop Admin
  'shop.settings_edit',
  'shop.integrations_manage',
  'shop.backups_import',
  'team.manage',
] as const;

export const PermissionCodeSchema = z.enum(PermissionCodeValues);
export type PermissionCode = z.infer<typeof PermissionCodeSchema>;

const PERMISSION_CODE_SET = new Set<string>(PermissionCodeValues);
const FORBIDDEN_OVERRIDE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

export const PERMISSION_CATEGORY_MAP: Readonly<Record<PermissionCode, PermissionCategory>> = {
  'ro.estimate_write': 'COUNTER',
  'ro.discounts_apply': 'COUNTER',
  'billing.invoice_collect': 'COUNTER',
  'billing.void_refund': 'COUNTER',
  'parts.inventory_manage': 'PARTS',
  'parts.po_order_receive': 'PARTS',
  'parts.cores_rma_sublets': 'PARTS',
  'reports.financial_view': 'ACCOUNTING',
  'accounting.closeout_tax': 'ACCOUNTING',
  'payroll.view_rates': 'ACCOUNTING',
  'payroll.run_approve': 'ACCOUNTING',
  'enterprise.rollup_transfers': 'ACCOUNTING',
  'shop.settings_edit': 'ADMIN',
  'shop.integrations_manage': 'ADMIN',
  'shop.backups_import': 'ADMIN',
  'team.manage': 'ADMIN',
};

export const ROLE_DEFAULT_PERMISSIONS: Readonly<Record<RoleCode, readonly PermissionCode[]>> = {
  OWNER: PermissionCodeValues,
  MANAGER: PermissionCodeValues,
  SERVICE_ADVISOR: [
    'ro.estimate_write',
    'ro.discounts_apply',
    'billing.invoice_collect',
    'parts.inventory_manage',
    'parts.po_order_receive',
    'parts.cores_rma_sublets',
    'reports.financial_view',
    'shop.integrations_manage',
  ],
  PARTS_MANAGER: [
    'parts.inventory_manage',
    'parts.po_order_receive',
    'parts.cores_rma_sublets',
    'enterprise.rollup_transfers',
  ],
  BOOKKEEPER: [
    'billing.invoice_collect',
    'parts.cores_rma_sublets',
    'reports.financial_view',
    'accounting.closeout_tax',
    'payroll.view_rates',
  ],
  TECH: [],
};

const PROTOTYPE_REJECT_SENTINEL = Symbol('FORBIDDEN_OVERRIDE_KEY');

export const PermissionOverridesSchema = z
  .preprocess((raw) => {
    if (raw === undefined || raw === null) {
      return {};
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      for (const key of Object.getOwnPropertyNames(raw)) {
        if (FORBIDDEN_OVERRIDE_KEYS.has(key)) {
          return PROTOTYPE_REJECT_SENTINEL;
        }
      }
    }
    return raw;
  }, z.record(PermissionCodeSchema, z.boolean()))
  .default({});

export type PermissionOverrides = z.infer<typeof PermissionOverridesSchema>;

/**
 * Computes canonical effective capabilities for a shop role + per-shop overrides.
 * OWNER always retains all 16 capabilities to prevent self-lockout.
 */
export function computeEffectivePermissions(
  roleCode: RoleCode,
  overrides?: Record<string, boolean> | null,
): PermissionCode[] {
  if (roleCode === 'OWNER') {
    return [...PermissionCodeValues];
  }
  const effective = new Set<PermissionCode>(ROLE_DEFAULT_PERMISSIONS[roleCode] ?? []);
  if (overrides && typeof overrides === 'object') {
    for (const key of Object.getOwnPropertyNames(overrides)) {
      if (FORBIDDEN_OVERRIDE_KEYS.has(key) || !PERMISSION_CODE_SET.has(key)) {
        continue;
      }
      const val = overrides[key];
      if (val === true) {
        effective.add(key as PermissionCode);
      } else if (val === false) {
        effective.delete(key as PermissionCode);
      }
    }
  }
  return PermissionCodeValues.filter((code) => effective.has(code));
}

export const BayPinSchema = z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits');
export type BayPin = z.infer<typeof BayPinSchema>;

export const PasswordInputSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const StaffOnboardingModeValues = ['INVITE', 'TEMP_PASSWORD'] as const;
export const StaffOnboardingModeSchema = z.enum(StaffOnboardingModeValues);
export type StaffOnboardingMode = z.infer<typeof StaffOnboardingModeSchema>;

export const AuthMethodValues = ['PASSWORD', 'PIN', 'INVITE'] as const;
export const AuthMethodSchema = z.enum(AuthMethodValues);
export type AuthMethod = z.infer<typeof AuthMethodSchema>;

export const CreateTeamMemberBodySchema = z
  .object({
    email: z.string().trim().email().max(254),
    full_name: z.string().trim().min(1).max(160),
    phone: z.string().trim().max(40).nullable().optional(),
    job_title: z.string().trim().max(120).nullable().optional(),
    role_code: RoleCodeSchema,
    mode: StaffOnboardingModeSchema.default('INVITE'),
    temp_password: PasswordInputSchema.optional(),
    initial_pin: BayPinSchema.nullable().optional(),
    hourly_base_rate_cents: NonNegativeCentsSchema.optional(),
    flat_rate_cents: NonNegativeCentsSchema.optional(),
    permission_overrides: PermissionOverridesSchema.optional(),
  })
  .strict();

export type CreateTeamMemberBody = z.infer<typeof CreateTeamMemberBodySchema>;

export const UpdateTeamMemberBodySchema = z
  .object({
    full_name: z.string().trim().min(1).max(160).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    job_title: z.string().trim().max(120).nullable().optional(),
    role_code: RoleCodeSchema.optional(),
    hourly_base_rate_cents: NonNegativeCentsSchema.optional(),
    flat_rate_cents: NonNegativeCentsSchema.optional(),
    permission_overrides: PermissionOverridesSchema.optional(),
    clear_overrides: z.boolean().optional(),
    pin: BayPinSchema.nullable().optional(),
    clear_pin: z.boolean().optional(),
    unlock_pin: z.boolean().optional(),
  })
  .strict();

export type UpdateTeamMemberBody = z.infer<typeof UpdateTeamMemberBodySchema>;

export const ResetMemberPasswordBodySchema = z
  .object({
    mode: StaffOnboardingModeSchema,
    temp_password: PasswordInputSchema.optional(),
  })
  .strict();

export type ResetMemberPasswordBody = z.infer<typeof ResetMemberPasswordBodySchema>;

export const TeamMemberDetailDtoSchema = z
  .object({
    id: UuidSchema,
    shop_id: UuidSchema,
    home_shop_id: UuidSchema,
    email: z.string().email(),
    full_name: z.string(),
    phone: z.string().nullable(),
    job_title: z.string().nullable(),
    role_code: RoleCodeSchema,
    is_active: z.boolean(),
    membership_active: z.boolean(),
    must_change_password: z.boolean(),
    has_pin: z.boolean(),
    pin_locked_until: IsoDateTimeSchema.nullable(),
    pin_failed_attempts: z.number().int().nonnegative(),
    invite_pending: z.boolean(),
    invite_expires_at: IsoDateTimeSchema.nullable(),
    hourly_base_rate_cents: z.union([z.number().int().nonnegative(), z.string()]).nullable(),
    flat_rate_cents: z.union([z.number().int().nonnegative(), z.string()]).nullable(),
    permission_overrides: PermissionOverridesSchema,
    effective_permissions: z.array(PermissionCodeSchema),
    last_login_at: IsoDateTimeSchema.nullable(),
    password_changed_at: IsoDateTimeSchema.nullable(),
    deactivated_at: IsoDateTimeSchema.nullable(),
    created_at: IsoDateTimeSchema,
  })
  .strict();

export type TeamMemberDetailDto = z.infer<typeof TeamMemberDetailDtoSchema>;

export const TeamMembersListResponseSchema = z
  .object({
    members: z.array(TeamMemberDetailDtoSchema),
    can_view_pay_rates: z.boolean(),
    invite_ttl_hours: z.number().int().positive(),
  })
  .strict();

export type TeamMembersListResponse = z.infer<typeof TeamMembersListResponseSchema>;

export const CreateTeamMemberResponseSchema = z
  .object({
    member: TeamMemberDetailDtoSchema,
    mode: StaffOnboardingModeSchema,
    attached_existing_org_user: z.boolean(),
    invite_token: z.string().nullable(),
    invite_url: z.string().nullable(),
    invite_expires_at: IsoDateTimeSchema.nullable(),
    temp_password: z.string().nullable(),
  })
  .strict();

export type CreateTeamMemberResponse = z.infer<typeof CreateTeamMemberResponseSchema>;

export const ResetMemberPasswordResponseSchema = z
  .object({
    member: TeamMemberDetailDtoSchema,
    mode: StaffOnboardingModeSchema,
    invite_token: z.string().nullable(),
    invite_url: z.string().nullable(),
    invite_expires_at: IsoDateTimeSchema.nullable(),
    temp_password: z.string().nullable(),
  })
  .strict();

export type ResetMemberPasswordResponse = z.infer<typeof ResetMemberPasswordResponseSchema>;

export const ChangePasswordBodySchema = z
  .object({
    current_password: z.string().min(1, 'Current password is required').max(128),
    new_password: PasswordInputSchema,
  })
  .strict();

export type ChangePasswordBody = z.infer<typeof ChangePasswordBodySchema>;

export const SetPinBodySchema = z
  .object({
    pin: BayPinSchema.nullable(),
    current_password: z.string().min(1).max(128).optional(),
  })
  .strict();

export type SetPinBody = z.infer<typeof SetPinBodySchema>;

export const PinLoginBodySchema = z
  .object({
    email: z.string().trim().email().max(254),
    pin: BayPinSchema,
    shop_id: UuidSchema.optional(),
    shop_slug: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type PinLoginBody = z.infer<typeof PinLoginBodySchema>;

export const InvitePreviewResponseSchema = z
  .object({
    valid: z.literal(true),
    shop_id: UuidSchema,
    shop_name: z.string(),
    full_name: z.string(),
    email: z.string().email(),
    role_code: RoleCodeSchema,
    expires_at: IsoDateTimeSchema,
  })
  .strict();

export type InvitePreviewResponse = z.infer<typeof InvitePreviewResponseSchema>;

export const AcceptInviteBodySchema = z
  .object({
    password: PasswordInputSchema,
    pin: BayPinSchema.nullable().optional(),
  })
  .strict();

export type AcceptInviteBody = z.infer<typeof AcceptInviteBodySchema>;
