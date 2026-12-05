import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  CreateTeamMemberBodySchema,
  CreateTeamMemberResponseSchema,
  PasswordInputSchema,
  ResetMemberPasswordBodySchema,
  ResetMemberPasswordResponseSchema,
  TeamMemberDetailDtoSchema,
  TeamMembersListResponseSchema,
  UpdateTeamMemberBodySchema,
  type RoleCode,
  type TeamMemberDetailDto,
} from '@openmechanic/contracts';
import {
  ApiError,
  appendAuditLog,
  generateReadableTempPassword,
  hashInviteToken,
  hashPasswordScrypt,
  requireAuth,
} from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toSafeNumber } from '../financial-service.js';
import {
  assertCanGrantOverrides,
  computeEffectivePermissions,
  hasPermission,
  parsePermissionOverrides,
  requireAnyPermission,
  requirePermission,
} from '../lib/permissions.js';

const INVITE_TTL_HOURS = 72;

function toIso(raw: Date | string): string {
  return raw instanceof Date ? raw.toISOString() : new Date(String(raw)).toISOString();
}

function toIsoOrNull(raw: Date | string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function resolveRoleId(
  client: PoolClient,
  shopId: string,
  roleCode: RoleCode,
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `SELECT id
     FROM roles
     WHERE (shop_id IS NULL OR shop_id = $1) AND code = $2
     ORDER BY shop_id NULLS LAST
     LIMIT 1`,
    [shopId, roleCode],
  );
  const roleId = res.rows[0]?.id;
  if (!roleId) {
    throw new ApiError(400, 'INVALID_ROLE', `Role ${roleCode} is not configured`);
  }
  return roleId;
}

async function loadTeamMemberDetail(
  client: PoolClient,
  shopId: string,
  userId: string,
  canViewRates: boolean,
): Promise<TeamMemberDetailDto | null> {
  const res = await client.query<{
    user_id: string;
    home_shop_id: string;
    email: string;
    full_name: string;
    phone: string | null;
    job_title: string | null;
    role_code: RoleCode;
    is_active: boolean;
    membership_active: boolean;
    must_change_password: boolean;
    has_pin: boolean;
    pin_locked_until: Date | string | null;
    pin_failed_attempts: number;
    hourly_base_rate_cents: string;
    flat_rate_cents: string;
    permission_overrides_jsonb: unknown;
    last_login_at: Date | string | null;
    password_changed_at: Date | string | null;
    deactivated_at: Date | string | null;
    created_at: Date | string;
    invite_expires_at: Date | string | null;
  }>(
    `SELECT DISTINCT ON (u.id)
            u.id AS user_id,
            u.shop_id AS home_shop_id,
            u.email,
            u.full_name,
            u.phone,
            u.job_title,
            r.code AS role_code,
            u.is_active,
            usr.is_active AS membership_active,
            u.must_change_password,
            (u.pin_hash IS NOT NULL) AS has_pin,
            u.pin_locked_until,
            u.pin_failed_attempts,
            u.hourly_base_rate_cents::text,
            u.flat_rate_cents::text,
            usr.permission_overrides_jsonb,
            u.last_login_at,
            u.password_changed_at,
            u.deactivated_at,
            u.created_at,
            (
              SELECT sit.expires_at
              FROM staff_invite_tokens sit
              WHERE sit.shop_id = $1
                AND sit.user_id = u.id
                AND sit.used_at IS NULL
                AND sit.revoked_at IS NULL
                AND sit.expires_at > now()
              ORDER BY sit.created_at DESC
              LIMIT 1
            ) AS invite_expires_at
     FROM user_shop_roles usr
     JOIN users u ON u.id = usr.user_id
     JOIN roles r ON r.id = usr.role_id
     WHERE usr.shop_id = $1
       AND u.id = $2
     ORDER BY u.id, usr.is_active DESC, usr.updated_at DESC, usr.created_at DESC
     LIMIT 1`,
    [shopId, userId],
  );
  const row = res.rows[0];
  if (!row) return null;

  const overrides = parsePermissionOverrides(row.permission_overrides_jsonb);
  const effective = computeEffectivePermissions(row.role_code, overrides);
  const inviteExpires = toIsoOrNull(row.invite_expires_at);

  return TeamMemberDetailDtoSchema.parse({
    id: row.user_id,
    shop_id: shopId,
    home_shop_id: row.home_shop_id,
    email: row.email,
    full_name: row.full_name,
    phone: row.phone ?? null,
    job_title: row.job_title ?? null,
    role_code: row.role_code,
    is_active: Boolean(row.is_active),
    membership_active: Boolean(row.membership_active),
    must_change_password: Boolean(row.must_change_password),
    has_pin: Boolean(row.has_pin),
    pin_locked_until: toIsoOrNull(row.pin_locked_until),
    pin_failed_attempts: Math.max(0, Number(row.pin_failed_attempts ?? 0)),
    invite_pending: inviteExpires !== null,
    invite_expires_at: inviteExpires,
    hourly_base_rate_cents: canViewRates ? toSafeNumber(row.hourly_base_rate_cents) : null,
    flat_rate_cents: canViewRates ? toSafeNumber(row.flat_rate_cents) : null,
    permission_overrides: overrides,
    effective_permissions: effective,
    last_login_at: toIsoOrNull(row.last_login_at),
    password_changed_at: toIsoOrNull(row.password_changed_at),
    deactivated_at: toIsoOrNull(row.deactivated_at),
    created_at: toIso(row.created_at),
  });
}

async function listShopTeamMembers(
  client: PoolClient,
  shopId: string,
  canViewRates: boolean,
): Promise<TeamMemberDetailDto[]> {
  const res = await client.query<{
    user_id: string;
    home_shop_id: string;
    email: string;
    full_name: string;
    phone: string | null;
    job_title: string | null;
    role_code: RoleCode;
    is_active: boolean;
    membership_active: boolean;
    must_change_password: boolean;
    has_pin: boolean;
    pin_locked_until: Date | string | null;
    pin_failed_attempts: number;
    hourly_base_rate_cents: string;
    flat_rate_cents: string;
    permission_overrides_jsonb: unknown;
    last_login_at: Date | string | null;
    password_changed_at: Date | string | null;
    deactivated_at: Date | string | null;
    created_at: Date | string;
    invite_expires_at: Date | string | null;
  }>(
    `SELECT DISTINCT ON (u.id)
            u.id AS user_id,
            u.shop_id AS home_shop_id,
            u.email,
            u.full_name,
            u.phone,
            u.job_title,
            r.code AS role_code,
            u.is_active,
            usr.is_active AS membership_active,
            u.must_change_password,
            (u.pin_hash IS NOT NULL) AS has_pin,
            u.pin_locked_until,
            u.pin_failed_attempts,
            u.hourly_base_rate_cents::text,
            u.flat_rate_cents::text,
            usr.permission_overrides_jsonb,
            u.last_login_at,
            u.password_changed_at,
            u.deactivated_at,
            u.created_at,
            (
              SELECT sit.expires_at
              FROM staff_invite_tokens sit
              WHERE sit.shop_id = $1
                AND sit.user_id = u.id
                AND sit.used_at IS NULL
                AND sit.revoked_at IS NULL
                AND sit.expires_at > now()
              ORDER BY sit.created_at DESC
              LIMIT 1
            ) AS invite_expires_at
     FROM user_shop_roles usr
     JOIN users u ON u.id = usr.user_id
     JOIN roles r ON r.id = usr.role_id
     WHERE usr.shop_id = $1
     ORDER BY u.id, usr.is_active DESC, usr.updated_at DESC, usr.created_at DESC`,
    [shopId],
  );

  return res.rows
    .map((row) => {
      const overrides = parsePermissionOverrides(row.permission_overrides_jsonb);
      const effective = computeEffectivePermissions(row.role_code, overrides);
      const inviteExpires = toIsoOrNull(row.invite_expires_at);
      return TeamMemberDetailDtoSchema.parse({
        id: row.user_id,
        shop_id: shopId,
        home_shop_id: row.home_shop_id,
        email: row.email,
        full_name: row.full_name,
        phone: row.phone ?? null,
        job_title: row.job_title ?? null,
        role_code: row.role_code,
        is_active: Boolean(row.is_active),
        membership_active: Boolean(row.membership_active),
        must_change_password: Boolean(row.must_change_password),
        has_pin: Boolean(row.has_pin),
        pin_locked_until: toIsoOrNull(row.pin_locked_until),
        pin_failed_attempts: Math.max(0, Number(row.pin_failed_attempts ?? 0)),
        invite_pending: inviteExpires !== null,
        invite_expires_at: inviteExpires,
        hourly_base_rate_cents: canViewRates ? toSafeNumber(row.hourly_base_rate_cents) : null,
        flat_rate_cents: canViewRates ? toSafeNumber(row.flat_rate_cents) : null,
        permission_overrides: overrides,
        effective_permissions: effective,
        last_login_at: toIsoOrNull(row.last_login_at),
        password_changed_at: toIsoOrNull(row.password_changed_at),
        deactivated_at: toIsoOrNull(row.deactivated_at),
        created_at: toIso(row.created_at),
      });
    })
    .sort((a, b) => {
      if (a.membership_active !== b.membership_active) return a.membership_active ? -1 : 1;
      return a.full_name.localeCompare(b.full_name);
    });
}

async function assertNotLastOwner(
  client: PoolClient,
  shopId: string,
  targetUserId: string,
): Promise<void> {
  const ownersRes = await client.query<{ user_id: string }>(
    `SELECT usr.user_id
     FROM user_shop_roles usr
     JOIN roles r ON r.id = usr.role_id
     JOIN users u ON u.id = usr.user_id
     WHERE usr.shop_id = $1
       AND usr.is_active = true
       AND u.is_active = true
       AND r.code = 'OWNER'
     FOR UPDATE OF usr`,
    [shopId],
  );
  const ownerIds = new Set(ownersRes.rows.map((r) => r.user_id));
  if (ownerIds.has(targetUserId) && ownerIds.size <= 1) {
    throw new ApiError(
      409,
      'LAST_OWNER_PROTECTED',
      'Cannot demote or deactivate the last active Shop Owner.',
    );
  }
}

export function registerTeamRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/team/members', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['team.manage', 'payroll.view_rates']);
    const canViewRates = hasPermission(session, 'payroll.view_rates');

    const members = await runTenantTx(ctx, session.shopId, session.userId, (client) =>
      listShopTeamMembers(client, session.shopId, canViewRates),
    );

    return reply.send(
      TeamMembersListResponseSchema.parse({
        members,
        can_view_pay_rates: canViewRates,
        invite_ttl_hours: INVITE_TTL_HOURS,
      }),
    );
  });

  app.post('/v1/team/members', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'team.manage');
    const body = CreateTeamMemberBodySchema.parse(request.body ?? {});
    const canViewRates = hasPermission(session, 'payroll.view_rates');

    if (body.role_code === 'OWNER' && session.roleCode !== 'OWNER') {
      throw new ApiError(403, 'FORBIDDEN', 'Only a Shop Owner can assign the OWNER role');
    }

    const requestedOverrides = parsePermissionOverrides(body.permission_overrides);
    assertCanGrantOverrides(session, requestedOverrides);

    const normalizedEmail = body.email.trim().toLowerCase();
    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const roleId = await resolveRoleId(client, session.shopId, body.role_code);

      const orgUserRes = await client.query<{
        user_id: string | null;
        same_org: boolean;
        is_active: boolean;
        full_name: string | null;
      }>('SELECT * FROM public.find_org_user_by_email($1, $2)', [
        session.organizationId,
        normalizedEmail,
      ]);
      const orgUser = orgUserRes.rows[0];

      if (orgUser && !orgUser.same_org) {
        throw new ApiError(
          409,
          'EMAIL_UNAVAILABLE',
          'An account with this email address already exists',
        );
      }

      let targetUserId = orgUser?.user_id ?? null;
      let attachedExistingOrgUser = false;
      let rawInviteToken: string | null = null;
      let inviteExpiresAt: string | null = null;
      let issuedTempPassword: string | null = null;

      if (targetUserId) {
        attachedExistingOrgUser = true;
        const existingMemberRes = await client.query<{
          id: string;
          is_active: boolean;
          role_id: string;
        }>(
          `SELECT id, is_active, role_id
           FROM user_shop_roles
           WHERE shop_id = $1 AND user_id = $2
           ORDER BY is_active DESC, updated_at DESC
           LIMIT 1
           FOR UPDATE`,
          [session.shopId, targetUserId],
        );
        const existingMember = existingMemberRes.rows[0];
        if (existingMember?.is_active) {
          throw new ApiError(
            409,
            'TEAM_MEMBER_ALREADY_EXISTS',
            'This team member is already active in this shop',
          );
        }

        const shouldActivateImmediately =
          Boolean(orgUser?.is_active) || body.mode === 'TEMP_PASSWORD';

        if (existingMember) {
          if (existingMember.role_id !== roleId) {
            await client.query(
              `DELETE FROM user_shop_roles
               WHERE shop_id = $1 AND user_id = $2 AND role_id = $3 AND id <> $4`,
              [session.shopId, targetUserId, roleId, existingMember.id],
            );
          }
          await client.query(
            `UPDATE user_shop_roles
             SET role_id = $2,
                 permission_overrides_jsonb = $3::jsonb,
                 is_active = $4,
                 updated_at = now()
             WHERE id = $1`,
            [
              existingMember.id,
              roleId,
              JSON.stringify(requestedOverrides),
              shouldActivateImmediately,
            ],
          );
        } else {
          await client.query(
            `INSERT INTO user_shop_roles (
               shop_id, user_id, role_id, permission_overrides_jsonb, is_active
             ) VALUES ($1, $2, $3, $4::jsonb, $5)`,
            [
              session.shopId,
              targetUserId,
              roleId,
              JSON.stringify(requestedOverrides),
              shouldActivateImmediately,
            ],
          );
        }

        // Preserve existing credentials for already-active org users!
        if (!orgUser?.is_active && body.mode === 'INVITE') {
          rawInviteToken = randomBytes(32).toString('base64url');
          const tokenHash = hashInviteToken(rawInviteToken);
          const invRes = await client.query<{ expires_at: Date | string }>(
            `INSERT INTO staff_invite_tokens (
               shop_id, user_id, created_by_user_id, token_hash, expires_at
             ) VALUES (
               $1, $2, $3, $4, now() + ($5 || ' hours')::interval
             ) RETURNING expires_at`,
            [session.shopId, targetUserId, session.userId, tokenHash, String(INVITE_TTL_HOURS)],
          );
          inviteExpiresAt = toIso(invRes.rows[0]!.expires_at);
        }
      } else {
        const isInvite = body.mode === 'INVITE';
        if (!isInvite) {
          issuedTempPassword = body.temp_password
            ? PasswordInputSchema.parse(body.temp_password)
            : generateReadableTempPassword(14);
        }
        const initialPasswordHash = isInvite
          ? hashPasswordScrypt(randomBytes(32).toString('hex'))
          : hashPasswordScrypt(issuedTempPassword!);
        const initialPinHash = body.initial_pin ? hashPasswordScrypt(body.initial_pin) : null;

        try {
          const insUser = await client.query<{ id: string }>(
            `INSERT INTO users (
               organization_id, shop_id, email, password_hash, full_name,
               phone, job_title, hourly_base_rate_cents, flat_rate_cents,
               pin_hash, is_active, must_change_password
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7, $8, $9,
               $10, $11, $12
             ) RETURNING id`,
            [
              session.organizationId,
              session.shopId,
              normalizedEmail,
              initialPasswordHash,
              body.full_name,
              body.phone ?? null,
              body.job_title ?? null,
              body.hourly_base_rate_cents ?? 0,
              body.flat_rate_cents ?? 0,
              initialPinHash,
              !isInvite,
              !isInvite,
            ],
          );
          targetUserId = insUser.rows[0]!.id;
        } catch (err) {
          const pgErr = err as { code?: string };
          if (pgErr.code === '23505') {
            throw new ApiError(
              409,
              'EMAIL_UNAVAILABLE',
              'An account with this email address already exists',
            );
          }
          throw err;
        }

        await client.query(
          `INSERT INTO user_shop_roles (
             shop_id, user_id, role_id, permission_overrides_jsonb, is_active
           ) VALUES ($1, $2, $3, $4::jsonb, $5)`,
          [
            session.shopId,
            targetUserId,
            roleId,
            JSON.stringify(requestedOverrides),
            !isInvite,
          ],
        );

        if (isInvite) {
          rawInviteToken = randomBytes(32).toString('base64url');
          const tokenHash = hashInviteToken(rawInviteToken);
          const invRes = await client.query<{ expires_at: Date | string }>(
            `INSERT INTO staff_invite_tokens (
               shop_id, user_id, created_by_user_id, token_hash, expires_at
             ) VALUES (
               $1, $2, $3, $4, now() + ($5 || ' hours')::interval
             ) RETURNING expires_at`,
            [session.shopId, targetUserId, session.userId, tokenHash, String(INVITE_TTL_HOURS)],
          );
          inviteExpiresAt = toIso(invRes.rows[0]!.expires_at);
        }
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user',
        entityId: targetUserId,
        action:
          body.mode === 'INVITE' && rawInviteToken
            ? 'INVITE_STAFF'
            : attachedExistingOrgUser
              ? 'ATTACH_ORG_STAFF'
              : 'CREATE_STAFF_TEMP_PASSWORD',
        after: {
          user_id: targetUserId,
          email: normalizedEmail,
          role_code: body.role_code,
          mode: body.mode,
          attached_existing_org_user: attachedExistingOrgUser,
          has_pin: Boolean(body.initial_pin),
        },
        ipAddress: request.ip,
      });

      const member = await loadTeamMemberDetail(client, session.shopId, targetUserId, canViewRates);
      return CreateTeamMemberResponseSchema.parse({
        member: member!,
        mode: body.mode,
        attached_existing_org_user: attachedExistingOrgUser,
        invite_token: rawInviteToken,
        invite_url: rawInviteToken ? `/invite/${rawInviteToken}` : null,
        invite_expires_at: inviteExpiresAt,
        temp_password: issuedTempPassword,
      });
    });

    return reply.code(201).send(out);
  });

  app.patch('/v1/team/members/:userId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'team.manage');
    const { userId } = request.params as { userId: string };
    const body = UpdateTeamMemberBodySchema.parse(request.body ?? {});
    const canViewRates = hasPermission(session, 'payroll.view_rates');

    const requestedOverrides = body.permission_overrides
      ? parsePermissionOverrides(body.permission_overrides)
      : undefined;
    if (requestedOverrides) {
      assertCanGrantOverrides(session, requestedOverrides);
    }

    const member = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const targetRes = await client.query<{
        usr_id: string;
        role_id: string;
        role_code: RoleCode;
        permission_overrides_jsonb: unknown;
        usr_is_active: boolean;
        home_shop_id: string;
        full_name: string;
        phone: string | null;
        job_title: string | null;
        hourly_base_rate_cents: string;
        flat_rate_cents: string;
        pin_hash: string | null;
      }>(
        `SELECT usr.id AS usr_id, usr.role_id, r.code AS role_code,
                usr.permission_overrides_jsonb, usr.is_active AS usr_is_active,
                u.shop_id AS home_shop_id, u.full_name, u.phone, u.job_title,
                u.hourly_base_rate_cents::text, u.flat_rate_cents::text, u.pin_hash
         FROM user_shop_roles usr
         JOIN roles r ON r.id = usr.role_id
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2
         ORDER BY usr.is_active DESC, usr.updated_at DESC
         LIMIT 1
         FOR UPDATE OF usr`,
        [session.shopId, userId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in this shop');
      }

      if ((target.role_code === 'OWNER' || body.role_code === 'OWNER') && session.roleCode !== 'OWNER') {
        throw new ApiError(403, 'FORBIDDEN', 'Only a Shop Owner can modify or assign an OWNER role');
      }

      if (body.role_code && body.role_code !== target.role_code && target.role_code === 'OWNER') {
        await assertNotLastOwner(client, session.shopId, userId);
      }

      const nextRoleCode = body.role_code ?? target.role_code;
      const nextRoleId =
        body.role_code && body.role_code !== target.role_code
          ? await resolveRoleId(client, session.shopId, body.role_code)
          : target.role_id;

      let nextOverrides = parsePermissionOverrides(target.permission_overrides_jsonb);
      if (body.clear_overrides || (body.role_code && body.role_code !== target.role_code && !requestedOverrides)) {
        nextOverrides = {};
      }
      if (requestedOverrides) {
        nextOverrides = requestedOverrides;
      }

      if (nextRoleId !== target.role_id) {
        await client.query(
          `DELETE FROM user_shop_roles
           WHERE shop_id = $1 AND user_id = $2 AND role_id = $3 AND id <> $4`,
          [session.shopId, userId, nextRoleId, target.usr_id],
        );
      }

      await client.query(
        `UPDATE user_shop_roles
         SET role_id = $2,
             permission_overrides_jsonb = $3::jsonb,
             updated_at = now()
         WHERE id = $1`,
        [target.usr_id, nextRoleId, JSON.stringify(nextOverrides)],
      );

      const wantsUserProfileUpdate =
        body.full_name !== undefined ||
        body.phone !== undefined ||
        body.job_title !== undefined ||
        body.hourly_base_rate_cents !== undefined ||
        body.flat_rate_cents !== undefined ||
        body.pin !== undefined ||
        body.clear_pin === true ||
        body.unlock_pin === true;

      if (wantsUserProfileUpdate) {
        if (target.home_shop_id !== session.shopId && session.roleCode !== 'OWNER') {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Only a Shop Owner can modify global profile or Bay PIN fields for multi-shop staff anchored at another location',
          );
        }

        const nextPinHash = body.clear_pin
          ? null
          : body.pin !== undefined
            ? body.pin
              ? hashPasswordScrypt(body.pin)
              : null
            : target.pin_hash;
        const resetLock = Boolean(body.unlock_pin || body.clear_pin || body.pin !== undefined);

        await client.query(
          `UPDATE users
           SET full_name = $2,
               phone = $3,
               job_title = $4,
               hourly_base_rate_cents = $5,
               flat_rate_cents = $6,
               pin_hash = $7,
               pin_failed_attempts = CASE WHEN $8::boolean THEN 0 ELSE pin_failed_attempts END,
               pin_locked_until = CASE WHEN $8::boolean THEN NULL ELSE pin_locked_until END
           WHERE id = $1`,
          [
            userId,
            body.full_name ?? target.full_name,
            body.phone !== undefined ? body.phone : target.phone,
            body.job_title !== undefined ? body.job_title : target.job_title,
            body.hourly_base_rate_cents ?? toSafeNumber(target.hourly_base_rate_cents),
            body.flat_rate_cents ?? toSafeNumber(target.flat_rate_cents),
            nextPinHash,
            resetLock,
          ],
        );
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user_shop_role',
        entityId: target.usr_id,
        action:
          body.pin !== undefined || body.clear_pin
            ? 'ADMIN_UPDATE_STAFF_AND_PIN'
            : 'UPDATE_STAFF_ROLE_PERMS',
        before: {
          role_code: target.role_code,
          permission_overrides: parsePermissionOverrides(target.permission_overrides_jsonb),
        },
        after: {
          user_id: userId,
          role_code: nextRoleCode,
          permission_overrides: nextOverrides,
          pin_updated: body.pin !== undefined || Boolean(body.clear_pin),
          pin_unlocked: Boolean(body.unlock_pin),
        },
        ipAddress: request.ip,
      });

      return (await loadTeamMemberDetail(client, session.shopId, userId, canViewRates))!;
    });

    return reply.send({ member });
  });

  app.post('/v1/team/members/:userId/reset-password', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'team.manage');
    const { userId } = request.params as { userId: string };
    const body = ResetMemberPasswordBodySchema.parse(request.body ?? {});
    const canViewRates = hasPermission(session, 'payroll.view_rates');

    const out = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const targetRes = await client.query<{ role_code: RoleCode; home_shop_id: string }>(
        `SELECT r.code AS role_code, u.shop_id AS home_shop_id
         FROM user_shop_roles usr
         JOIN roles r ON r.id = usr.role_id
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2
         ORDER BY usr.is_active DESC, usr.updated_at DESC
         LIMIT 1`,
        [session.shopId, userId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in this shop');
      }
      if (target.role_code === 'OWNER' && session.roleCode !== 'OWNER') {
        throw new ApiError(403, 'FORBIDDEN', 'Only a Shop Owner can reset an OWNER password');
      }
      if (target.home_shop_id !== session.shopId && session.roleCode !== 'OWNER') {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Only a Shop Owner can reset credentials for multi-shop staff anchored at another location',
        );
      }

      let rawInviteToken: string | null = null;
      let inviteExpiresAt: string | null = null;
      let issuedTempPassword: string | null = null;

      if (body.mode === 'TEMP_PASSWORD') {
        issuedTempPassword = body.temp_password
          ? PasswordInputSchema.parse(body.temp_password)
          : generateReadableTempPassword(14);
        const passHash = hashPasswordScrypt(issuedTempPassword);
        await client.query(
          `UPDATE staff_invite_tokens
           SET revoked_at = now()
           WHERE shop_id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
          [session.shopId, userId],
        );
        await client.query(
          `UPDATE users
           SET password_hash = $2,
               must_change_password = true,
               token_version = token_version + 1,
               is_active = true,
               deactivated_at = NULL
           WHERE id = $1`,
          [userId, passHash],
        );
      } else {
        await client.query(
          `UPDATE staff_invite_tokens
           SET revoked_at = now()
           WHERE shop_id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
          [session.shopId, userId],
        );
        await client.query(
          `UPDATE users
           SET token_version = token_version + 1
           WHERE id = $1`,
          [userId],
        );
        rawInviteToken = randomBytes(32).toString('base64url');
        const tokenHash = hashInviteToken(rawInviteToken);
        const invRes = await client.query<{ expires_at: Date | string }>(
          `INSERT INTO staff_invite_tokens (
             shop_id, user_id, created_by_user_id, token_hash, expires_at
           ) VALUES (
             $1, $2, $3, $4, now() + ($5 || ' hours')::interval
           ) RETURNING expires_at`,
          [session.shopId, userId, session.userId, tokenHash, String(INVITE_TTL_HOURS)],
        );
        inviteExpiresAt = toIso(invRes.rows[0]!.expires_at);
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user',
        entityId: userId,
        action: body.mode === 'TEMP_PASSWORD' ? 'SET_TEMP_PASSWORD' : 'INVITE_STAFF',
        after: { user_id: userId, mode: body.mode, token_version_bumped: true },
        ipAddress: request.ip,
      });

      const member = await loadTeamMemberDetail(client, session.shopId, userId, canViewRates);
      return ResetMemberPasswordResponseSchema.parse({
        member: member!,
        mode: body.mode,
        invite_token: rawInviteToken,
        invite_url: rawInviteToken ? `/invite/${rawInviteToken}` : null,
        invite_expires_at: inviteExpiresAt,
        temp_password: issuedTempPassword,
      });
    });

    return reply.send(out);
  });

  app.post('/v1/team/members/:userId/deactivate', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'team.manage');
    const { userId } = request.params as { userId: string };
    const canViewRates = hasPermission(session, 'payroll.view_rates');

    if (userId === session.userId) {
      throw new ApiError(
        409,
        'CANNOT_DEACTIVATE_SELF',
        'You cannot deactivate your own active shop account',
      );
    }

    const member = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const targetRes = await client.query<{
        usr_id: string;
        role_code: RoleCode;
        home_shop_id: string;
      }>(
        `SELECT usr.id AS usr_id, r.code AS role_code, u.shop_id AS home_shop_id
         FROM user_shop_roles usr
         JOIN roles r ON r.id = usr.role_id
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2
         ORDER BY usr.is_active DESC, usr.updated_at DESC
         LIMIT 1
         FOR UPDATE OF usr`,
        [session.shopId, userId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in this shop');
      }
      if (target.role_code === 'OWNER' && session.roleCode !== 'OWNER') {
        throw new ApiError(403, 'FORBIDDEN', 'Only a Shop Owner can deactivate an OWNER');
      }
      if (target.role_code === 'OWNER') {
        await assertNotLastOwner(client, session.shopId, userId);
      }
      if (target.home_shop_id !== session.shopId && session.roleCode !== 'OWNER') {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Only a Shop Owner can deactivate multi-shop staff anchored at another location',
        );
      }

      await client.query(
        `UPDATE user_shop_roles
         SET is_active = false, updated_at = now()
         WHERE shop_id = $1 AND user_id = $2 AND is_active = true`,
        [session.shopId, userId],
      );

      await client.query(
        `UPDATE staff_invite_tokens
         SET revoked_at = now()
         WHERE shop_id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL`,
        [session.shopId, userId],
      );

      const remRes = await client.query<{ cnt: string }>(
        'SELECT public.count_active_user_memberships($1)::text AS cnt',
        [userId],
      );
      const remainingMemberships = Number(remRes.rows[0]?.cnt ?? '0');

      await client.query(
        `UPDATE users
         SET token_version = token_version + 1,
             is_active = CASE WHEN $2::int = 0 THEN false ELSE is_active END,
             deactivated_at = CASE WHEN $2::int = 0 THEN now() ELSE deactivated_at END
         WHERE id = $1`,
        [userId, remainingMemberships],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user',
        entityId: userId,
        action: 'DEACTIVATE_STAFF',
        after: {
          user_id: userId,
          shop_id: session.shopId,
          remaining_active_memberships: remainingMemberships,
          globally_deactivated: remainingMemberships === 0,
        },
        ipAddress: request.ip,
      });

      return (await loadTeamMemberDetail(client, session.shopId, userId, canViewRates))!;
    });

    return reply.send({ member });
  });

  app.post('/v1/team/members/:userId/reactivate', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'team.manage');
    const { userId } = request.params as { userId: string };
    const canViewRates = hasPermission(session, 'payroll.view_rates');

    const member = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const targetRes = await client.query<{
        usr_id: string;
        role_code: RoleCode;
        home_shop_id: string;
      }>(
        `SELECT usr.id AS usr_id, r.code AS role_code, u.shop_id AS home_shop_id
         FROM user_shop_roles usr
         JOIN roles r ON r.id = usr.role_id
         JOIN users u ON u.id = usr.user_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2
         ORDER BY usr.is_active DESC, usr.updated_at DESC
         LIMIT 1
         FOR UPDATE OF usr`,
        [session.shopId, userId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in this shop');
      }
      if (target.role_code === 'OWNER' && session.roleCode !== 'OWNER') {
        throw new ApiError(403, 'FORBIDDEN', 'Only a Shop Owner can reactivate an OWNER');
      }
      if (target.home_shop_id !== session.shopId && session.roleCode !== 'OWNER') {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Only a Shop Owner can reactivate multi-shop staff anchored at another location',
        );
      }

      await client.query(
        `UPDATE user_shop_roles
         SET is_active = true, updated_at = now()
         WHERE id = $1`,
        [target.usr_id],
      );
      await client.query(
        `UPDATE users
         SET is_active = true,
             deactivated_at = NULL
         WHERE id = $1`,
        [userId],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user',
        entityId: userId,
        action: 'REACTIVATE_STAFF',
        after: { user_id: userId, shop_id: session.shopId },
        ipAddress: request.ip,
      });

      return (await loadTeamMemberDetail(client, session.shopId, userId, canViewRates))!;
    });

    return reply.send({ member });
  });
}
