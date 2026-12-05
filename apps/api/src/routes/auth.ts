import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AcceptInviteBodySchema,
  ChangePasswordBodySchema,
  InvitePreviewResponseSchema,
  PinLoginBodySchema,
  SetPinBodySchema,
  type RoleCode,
} from '@openmechanic/contracts';
import { runTenantTx, type AppContext } from '../db.js';
import {
  ApiError,
  appendAuditLog,
  clearSessionCookie,
  hashInviteToken,
  hashPasswordScrypt,
  requireAuth,
  setSessionCookie,
  verifyPassword,
} from '../auth.js';
import { computeEffectivePermissions, parsePermissionOverrides } from '../lib/permissions.js';
import { resolveShopLogoViaRpc } from './settings.js';

const LoginBodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  shop_id: z.string().uuid().optional(),
});

const SwitchShopBodySchema = z.object({
  shop_id: z.string().uuid(),
});

interface AuthLookupV2Row {
  user_id: string;
  organization_id: string;
  default_shop_id: string;
  email: string;
  password_hash: string;
  full_name: string;
  phone: string | null;
  job_title: string | null;
  is_active: boolean;
  must_change_password: boolean;
  token_version: number;
  last_login_at: Date | string | null;
  password_changed_at: Date | string | null;
  has_pin: boolean;
  shop_memberships: Array<{
    shop_id: string;
    role_code: RoleCode;
    permission_overrides?: Record<string, boolean>;
  }>;
}

interface UserShopRow {
  shop_id: string;
  organization_id: string;
  shop_name: string;
  role_code: RoleCode;
}

interface VerifiedSessionStateRow {
  user_id: string;
  organization_id: string;
  shop_id: string;
  email: string;
  full_name: string;
  phone: string | null;
  job_title: string | null;
  is_active: boolean;
  membership_active: boolean;
  must_change_password: boolean;
  token_version: number;
  has_pin: boolean;
  last_login_at: Date | string | null;
  password_changed_at: Date | string | null;
  role_code: RoleCode;
  permission_overrides_jsonb: unknown;
}

interface PinLookupRow {
  user_id: string;
  organization_id: string;
  shop_id: string;
  shop_name: string;
  email: string;
  full_name: string;
  phone: string | null;
  job_title: string | null;
  pin_hash: string | null;
  is_active: boolean;
  membership_active: boolean;
  must_change_password: boolean;
  token_version: number;
  pin_failed_attempts: number;
  pin_locked_until: Date | string | null;
  last_login_at: Date | string | null;
  password_changed_at: Date | string | null;
  role_code: RoleCode;
  permission_overrides_jsonb: unknown;
}

interface InviteResolveRow {
  invite_id: string;
  shop_id: string;
  shop_name: string;
  organization_id: string;
  user_id: string;
  email: string;
  full_name: string;
  role_code: RoleCode;
  expires_at: Date | string;
  used_at: Date | string | null;
  revoked_at: Date | string | null;
  user_is_active: boolean;
}

function toIsoOrNull(raw: Date | string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const PIN_RATE_WINDOW_MS = 5 * 60 * 1000;
const PIN_RATE_MAX_ATTEMPTS = 20;
const pinRateWindow = new Map<string, number[]>();

function checkPinRateLimit(ip: string, email: string): void {
  const key = `${ip}:${email.trim().toLowerCase()}`;
  const now = Date.now();
  const cutoff = now - PIN_RATE_WINDOW_MS;
  const existing = (pinRateWindow.get(key) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= PIN_RATE_MAX_ATTEMPTS) {
    throw new ApiError(
      429,
      'RATE_LIMITED',
      'Too many PIN attempts from this device. Please wait a few minutes and try again.',
    );
  }
  existing.push(now);
  pinRateWindow.set(key, existing);
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/auth/login', async (request, reply) => {
    const body = LoginBodySchema.parse(request.body);

    const lookupRes = await ctx.appPool.query<AuthLookupV2Row>(
      'SELECT * FROM public.authenticate_user_lookup_v2($1)',
      [body.email],
    );
    const user = lookupRes.rows[0];

    if (!user || !user.is_active) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    if (!verifyPassword(body.password, user.password_hash, ctx.config)) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const shopsRes = await ctx.appPool.query<UserShopRow>(
      'SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)',
      [user.user_id],
    );

    const shops = shopsRes.rows;
    if (shops.length === 0) {
      throw new ApiError(403, 'NO_SHOP_ACCESS', 'User has no active shop memberships');
    }

    const selected = body.shop_id
      ? shops.find((s) => s.shop_id === body.shop_id)
      : shops.find((s) => s.shop_id === user.default_shop_id) ?? shops[0];

    if (!selected) {
      throw new ApiError(403, 'SHOP_ACCESS_DENIED', 'User is not a member of the requested shop');
    }

    await ctx.appPool.query('SELECT public.record_password_login_success($1)', [user.user_id]);

    const membership = Array.isArray(user.shop_memberships)
      ? user.shop_memberships.find((m) => m.shop_id === selected.shop_id)
      : undefined;
    const permissionOverrides = parsePermissionOverrides(membership?.permission_overrides);
    const effectivePermissions = computeEffectivePermissions(
      selected.role_code,
      permissionOverrides,
    );

    const token = setSessionCookie(
      reply,
      {
        userId: user.user_id,
        organizationId: selected.organization_id,
        shopId: selected.shop_id,
        roleCode: selected.role_code,
        email: user.email,
        fullName: user.full_name,
        tokenVersion: Number(user.token_version ?? 1),
        authMethod: 'PASSWORD',
        mustChangePassword: Boolean(user.must_change_password),
      },
      ctx.config,
      request,
    );

    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, selected.shop_id);

    return reply.send({
      user: {
        id: user.user_id,
        email: user.email,
        full_name: user.full_name,
        organization_id: selected.organization_id,
        phone: user.phone ?? null,
        job_title: user.job_title ?? null,
        must_change_password: Boolean(user.must_change_password),
        has_pin: Boolean(user.has_pin),
        last_login_at: new Date().toISOString(),
        password_changed_at: toIsoOrNull(user.password_changed_at),
      },
      activeShop: {
        shop_id: selected.shop_id,
        shop_name: selected.shop_name,
        role_code: selected.role_code,
        logo_url: activeLogoUrl,
        permission_overrides: permissionOverrides,
        effective_permissions: effectivePermissions,
      },
      shops,
      token,
      auth_method: 'PASSWORD' as const,
    });
  });

  app.post('/v1/auth/pin-login', async (request, reply) => {
    const body = PinLoginBodySchema.parse(request.body ?? {});
    checkPinRateLimit(request.ip, body.email);

    const lookupRes = await ctx.appPool.query<PinLookupRow>(
      'SELECT * FROM public.authenticate_pin_lookup($1, $2, $3)',
      [body.email, body.shop_id ?? null, body.shop_slug ?? null],
    );
    const user = lookupRes.rows[0];

    // Uniform 401 without mutating pin_failed_attempts or leaking lockout state for missing/inactive/PIN-less accounts
    if (!user || !user.is_active || !user.membership_active || !user.pin_hash) {
      throw new ApiError(401, 'INVALID_PIN_CREDENTIALS', 'Invalid email or Bay PIN');
    }

    if (user.pin_locked_until) {
      const lockUntilMs = new Date(user.pin_locked_until).getTime();
      if (Number.isFinite(lockUntilMs) && lockUntilMs > Date.now()) {
        const retryAfterSeconds = Math.max(1, Math.ceil((lockUntilMs - Date.now()) / 1000));
        throw new ApiError(
          429,
          'PIN_LOCKED',
          `Bay PIN is temporarily locked after repeated incorrect tries. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s) or ask a manager to unlock it.`,
          {
            retry_after_seconds: retryAfterSeconds,
            locked_until: new Date(lockUntilMs).toISOString(),
          },
        );
      }
    }

    if (!verifyPassword(body.pin, user.pin_hash, ctx.config)) {
      const attemptRes = await ctx.appPool.query<{
        pin_failed_attempts: number;
        pin_locked_until: Date | string | null;
      }>('SELECT * FROM public.record_pin_attempt($1, false)', [user.user_id]);
      const attempt = attemptRes.rows[0];
      if (attempt && attempt.pin_failed_attempts >= 5 && attempt.pin_locked_until) {
        const lockIso = toIsoOrNull(attempt.pin_locked_until);
        await runTenantTx(ctx, user.shop_id, user.user_id, async (client) => {
          await appendAuditLog(client, {
            shopId: user.shop_id,
            actorUserId: user.user_id,
            actorRole: user.role_code,
            entityType: 'user',
            entityId: user.user_id,
            action: 'PIN_LOGIN_LOCKED',
            after: {
              pin_failed_attempts: attempt.pin_failed_attempts,
              pin_locked_until: lockIso,
            },
            ipAddress: request.ip,
          });
        });
        throw new ApiError(
          429,
          'PIN_LOCKED',
          'Too many failed Bay PIN tries. This PIN is locked for 15 minutes; use password sign-in or ask a manager to unlock it.',
          {
            retry_after_seconds: 900,
            locked_until: lockIso,
          },
        );
      }
      throw new ApiError(401, 'INVALID_PIN_CREDENTIALS', 'Invalid email or Bay PIN');
    }

    await ctx.appPool.query('SELECT * FROM public.record_pin_attempt($1, true)', [user.user_id]);

    const shopsRes = await ctx.appPool.query<UserShopRow>(
      'SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)',
      [user.user_id],
    );
    const permissionOverrides = parsePermissionOverrides(user.permission_overrides_jsonb);
    const effectivePermissions = computeEffectivePermissions(user.role_code, permissionOverrides);

    const activePinShop = shopsRes.rows.find((s) => s.shop_id === user.shop_id);
    const activeOrgId = activePinShop?.organization_id ?? user.organization_id;

    const token = setSessionCookie(
      reply,
      {
        userId: user.user_id,
        organizationId: activeOrgId,
        shopId: user.shop_id,
        roleCode: user.role_code,
        email: user.email,
        fullName: user.full_name,
        tokenVersion: Number(user.token_version ?? 1),
        authMethod: 'PIN',
        mustChangePassword: Boolean(user.must_change_password),
      },
      ctx.config,
      request,
    );

    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, user.shop_id);

    return reply.send({
      user: {
        id: user.user_id,
        email: user.email,
        full_name: user.full_name,
        organization_id: user.organization_id,
        phone: user.phone ?? null,
        job_title: user.job_title ?? null,
        must_change_password: Boolean(user.must_change_password),
        has_pin: true,
        last_login_at: new Date().toISOString(),
        password_changed_at: toIsoOrNull(user.password_changed_at),
      },
      activeShop: {
        shop_id: user.shop_id,
        shop_name: user.shop_name,
        role_code: user.role_code,
        logo_url: activeLogoUrl,
        permission_overrides: permissionOverrides,
        effective_permissions: effectivePermissions,
      },
      shops: shopsRes.rows,
      token,
      auth_method: 'PIN' as const,
    });
  });

  app.post('/v1/auth/logout', async (request, reply) => {
    clearSessionCookie(reply, ctx.config, request);
    return reply.send({ ok: true });
  });

  app.get('/v1/auth/me', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const [shopsRes, stateRes] = await Promise.all([
      ctx.appPool.query<UserShopRow>(
        'SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)',
        [session.userId],
      ),
      ctx.appPool.query<VerifiedSessionStateRow>(
        'SELECT * FROM public.verify_user_session_state($1, $2)',
        [session.userId, session.shopId],
      ),
    ]);
    const state = stateRes.rows[0];
    const baseActiveShop =
      shopsRes.rows.find((s) => s.shop_id === session.shopId) ?? {
        shop_id: session.shopId,
        organization_id: session.organizationId,
        shop_name: 'Active Shop',
        role_code: session.roleCode,
      };
    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, baseActiveShop.shop_id);
    const permissionOverrides = parsePermissionOverrides(
      state?.permission_overrides_jsonb ?? session.permissionOverrides,
    );
    const effectivePermissions = computeEffectivePermissions(
      baseActiveShop.role_code,
      permissionOverrides,
    );

    return reply.send({
      user: {
        id: session.userId,
        email: state?.email ?? session.email,
        full_name: state?.full_name ?? session.fullName,
        organization_id: session.organizationId,
        phone: state?.phone ?? null,
        job_title: state?.job_title ?? null,
        must_change_password: state
          ? Boolean(state.must_change_password)
          : Boolean(session.mustChangePassword),
        has_pin: state ? Boolean(state.has_pin) : false,
        last_login_at: toIsoOrNull(state?.last_login_at),
        password_changed_at: toIsoOrNull(state?.password_changed_at),
      },
      activeShop: {
        ...baseActiveShop,
        logo_url: activeLogoUrl,
        permission_overrides: permissionOverrides,
        effective_permissions: effectivePermissions,
      },
      shops: shopsRes.rows,
      auth_method: session.authMethod ?? 'PASSWORD',
    });
  });

  app.post('/v1/auth/switch-shop', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = SwitchShopBodySchema.parse(request.body);

    const shopsRes = await ctx.appPool.query<UserShopRow>(
      'SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)',
      [session.userId],
    );

    const target = shopsRes.rows.find((s) => s.shop_id === body.shop_id);
    if (!target) {
      throw new ApiError(403, 'SHOP_ACCESS_DENIED', 'You do not have access to that shop');
    }

    const stateRes = await ctx.appPool.query<VerifiedSessionStateRow>(
      'SELECT * FROM public.verify_user_session_state($1, $2)',
      [session.userId, target.shop_id],
    );
    const state = stateRes.rows[0];
    const permissionOverrides = parsePermissionOverrides(state?.permission_overrides_jsonb);
    const effectivePermissions = computeEffectivePermissions(
      target.role_code,
      permissionOverrides,
    );

    const token = setSessionCookie(
      reply,
      {
        userId: session.userId,
        organizationId: target.organization_id,
        shopId: target.shop_id,
        roleCode: target.role_code,
        email: state?.email ?? session.email,
        fullName: state?.full_name ?? session.fullName,
        tokenVersion: Number(state?.token_version ?? session.tokenVersion ?? 1),
        authMethod: session.authMethod ?? 'PASSWORD',
        mustChangePassword: Boolean(state?.must_change_password ?? session.mustChangePassword),
      },
      ctx.config,
      request,
    );

    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, target.shop_id);

    return reply.send({
      activeShop: {
        ...target,
        logo_url: activeLogoUrl,
        permission_overrides: permissionOverrides,
        effective_permissions: effectivePermissions,
      },
      shops: shopsRes.rows,
      token,
      auth_method: session.authMethod ?? 'PASSWORD',
    });
  });

  app.post('/v1/auth/change-password', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ChangePasswordBodySchema.parse(request.body ?? {});

    // Unconditionally verify current_password (including forced temp password & PIN sessions)
    const lookupRes = await ctx.appPool.query<AuthLookupV2Row>(
      'SELECT * FROM public.authenticate_user_lookup_v2($1)',
      [session.email],
    );
    const user = lookupRes.rows[0];
    if (!user || !user.is_active) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Account is not active');
    }
    if (!verifyPassword(body.current_password, user.password_hash, ctx.config)) {
      throw new ApiError(
        401,
        'INVALID_CURRENT_PASSWORD',
        'Current password is incorrect',
      );
    }
    if (body.new_password === body.current_password) {
      throw new ApiError(
        400,
        'SAME_PASSWORD',
        'New password must be different from your current password',
      );
    }
    if (body.new_password.trim().toLowerCase() === session.email.trim().toLowerCase()) {
      throw new ApiError(
        400,
        'WEAK_PASSWORD',
        'Password cannot match your email address',
      );
    }

    const nextHash = hashPasswordScrypt(body.new_password);
    const newVersion = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const updRes = await client.query<{ token_version: number }>(
        `UPDATE users
         SET password_hash = $2,
             must_change_password = false,
             password_changed_at = now(),
             token_version = token_version + 1
         WHERE id = $1
         RETURNING token_version`,
        [session.userId, nextHash],
      );
      const tv = Number(updRes.rows[0]!.token_version);
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user',
        entityId: session.userId,
        action: 'CHANGE_PASSWORD',
        after: { must_change_password: false, token_version: tv },
        ipAddress: request.ip,
      });
      return tv;
    });

    const token = setSessionCookie(
      reply,
      {
        userId: session.userId,
        organizationId: session.organizationId,
        shopId: session.shopId,
        roleCode: session.roleCode,
        email: session.email,
        fullName: session.fullName,
        tokenVersion: newVersion,
        authMethod: 'PASSWORD',
        mustChangePassword: false,
      },
      ctx.config,
      request,
    );

    return reply.send({ ok: true, token, must_change_password: false });
  });

  app.post('/v1/auth/set-pin', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = SetPinBodySchema.parse(request.body ?? {});

    // Gate 1 Guardrail: PIN-authenticated sessions MUST verify current_password before updating/clearing PIN
    if (session.authMethod === 'PIN') {
      if (!body.current_password) {
        throw new ApiError(
          400,
          'CURRENT_PASSWORD_REQUIRED',
          'Enter your account password to update or remove your Bay PIN while signed in via PIN.',
        );
      }
      const lookupRes = await ctx.appPool.query<AuthLookupV2Row>(
        'SELECT * FROM public.authenticate_user_lookup_v2($1)',
        [session.email],
      );
      const user = lookupRes.rows[0];
      if (!user || !verifyPassword(body.current_password, user.password_hash, ctx.config)) {
        throw new ApiError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
      }
    }

    const nextPinHash = body.pin ? hashPasswordScrypt(body.pin) : null;
    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await client.query(
        `UPDATE users
         SET pin_hash = $2,
             pin_failed_attempts = 0,
             pin_locked_until = NULL
         WHERE id = $1`,
        [session.userId, nextPinHash],
      );
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'user',
        entityId: session.userId,
        action: body.pin ? 'SET_BAY_PIN' : 'CLEAR_BAY_PIN',
        after: { has_pin: body.pin !== null },
        ipAddress: request.ip,
      });
    });

    return reply.send({ ok: true, has_pin: body.pin !== null });
  });

  app.get('/v1/public/invites/:token', async (request, reply) => {
    const { token } = request.params as { token: string };
    const tokenHash = hashInviteToken(token);
    const res = await ctx.appPool.query<InviteResolveRow>(
      'SELECT * FROM public.resolve_staff_invite_token($1)',
      [tokenHash],
    );
    const invite = res.rows[0];
    if (!invite) {
      throw new ApiError(404, 'INVITE_NOT_FOUND', 'Invite link is invalid or was not found');
    }
    if (invite.revoked_at) {
      throw new ApiError(410, 'INVITE_REVOKED', 'This invite link has been revoked');
    }
    if (invite.used_at) {
      throw new ApiError(410, 'INVITE_ALREADY_USED', 'This invite link has already been used');
    }
    if (new Date(invite.expires_at).getTime() <= Date.now()) {
      throw new ApiError(410, 'INVITE_EXPIRED', 'This invite link has expired');
    }

    return reply.send(
      InvitePreviewResponseSchema.parse({
        valid: true,
        shop_id: invite.shop_id,
        shop_name: invite.shop_name,
        full_name: invite.full_name,
        email: invite.email,
        role_code: invite.role_code,
        expires_at: toIsoOrNull(invite.expires_at)!,
      }),
    );
  });

  app.post('/v1/public/invites/:token/accept', async (request, reply) => {
    const { token } = request.params as { token: string };
    const body = AcceptInviteBodySchema.parse(request.body ?? {});
    const tokenHash = hashInviteToken(token);

    const resolveRes = await ctx.appPool.query<InviteResolveRow>(
      'SELECT * FROM public.resolve_staff_invite_token($1)',
      [tokenHash],
    );
    const invite = resolveRes.rows[0];
    if (!invite) {
      throw new ApiError(404, 'INVITE_NOT_FOUND', 'Invite link is invalid or was not found');
    }
    if (invite.revoked_at) {
      throw new ApiError(410, 'INVITE_REVOKED', 'This invite link has been revoked');
    }
    if (invite.used_at) {
      throw new ApiError(410, 'INVITE_ALREADY_USED', 'This invite link has already been used');
    }
    if (new Date(invite.expires_at).getTime() <= Date.now()) {
      throw new ApiError(410, 'INVITE_EXPIRED', 'This invite link has expired');
    }
    if (body.password.trim().toLowerCase() === invite.email.trim().toLowerCase()) {
      throw new ApiError(400, 'WEAK_PASSWORD', 'Password cannot match your email address');
    }

    const passHash = hashPasswordScrypt(body.password);
    const pinHash = body.pin ? hashPasswordScrypt(body.pin) : null;

    const accepted = await runTenantTx(ctx, invite.shop_id, invite.user_id, async (client) => {
      const redeemRes = await client.query<{ id: string }>(
        `UPDATE staff_invite_tokens
         SET used_at = now()
         WHERE id = $1
           AND token_hash = $2
           AND used_at IS NULL
           AND revoked_at IS NULL
           AND expires_at > now()
         RETURNING id`,
        [invite.invite_id, tokenHash],
      );
      if (redeemRes.rows.length === 0) {
        throw new ApiError(
          410,
          'INVITE_ALREADY_USED',
          'This invite link has already been used or expired',
        );
      }

      // Strictly BEFORE updating users so tenant_isolation_update Condition 2 (usr.is_active = true) holds
      await client.query(
        `UPDATE user_shop_roles
         SET is_active = true, updated_at = now()
         WHERE shop_id = $1 AND user_id = $2`,
        [invite.shop_id, invite.user_id],
      );

      const userUpdRes = await client.query<{
        token_version: number;
        phone: string | null;
        job_title: string | null;
        pin_hash: string | null;
        password_changed_at: Date | string | null;
      }>(
        `UPDATE users
         SET password_hash = $2,
             pin_hash = COALESCE($3, pin_hash),
             must_change_password = false,
             password_changed_at = now(),
             last_login_at = now(),
             token_version = token_version + 1,
             is_active = true,
             deactivated_at = NULL,
             pin_failed_attempts = 0,
             pin_locked_until = NULL
         WHERE id = $1
         RETURNING token_version, phone, job_title, pin_hash, password_changed_at`,
        [invite.user_id, passHash, pinHash],
      );
      const uRow = userUpdRes.rows[0]!;

      await appendAuditLog(client, {
        shopId: invite.shop_id,
        actorUserId: invite.user_id,
        actorRole: invite.role_code,
        entityType: 'staff_invite_token',
        entityId: invite.invite_id,
        action: 'ACCEPT_STAFF_INVITE',
        after: {
          user_id: invite.user_id,
          role_code: invite.role_code,
          has_pin: Boolean(uRow.pin_hash),
        },
        ipAddress: request.ip,
      });

      return uRow;
    });

    const [shopsRes, stateRes] = await Promise.all([
      ctx.appPool.query<UserShopRow>(
        'SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)',
        [invite.user_id],
      ),
      ctx.appPool.query<VerifiedSessionStateRow>(
        'SELECT * FROM public.verify_user_session_state($1, $2)',
        [invite.user_id, invite.shop_id],
      ),
    ]);

    const state = stateRes.rows[0];
    const permissionOverrides = parsePermissionOverrides(state?.permission_overrides_jsonb);
    const effectivePermissions = computeEffectivePermissions(
      invite.role_code,
      permissionOverrides,
    );

    const sessionToken = setSessionCookie(
      reply,
      {
        userId: invite.user_id,
        organizationId: invite.organization_id,
        shopId: invite.shop_id,
        roleCode: invite.role_code,
        email: invite.email,
        fullName: invite.full_name,
        tokenVersion: Number(accepted.token_version ?? 1),
        authMethod: 'INVITE',
        mustChangePassword: false,
      },
      ctx.config,
      request,
    );

    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, invite.shop_id);

    return reply.send({
      user: {
        id: invite.user_id,
        email: invite.email,
        full_name: invite.full_name,
        organization_id: invite.organization_id,
        phone: accepted.phone ?? null,
        job_title: accepted.job_title ?? null,
        must_change_password: false,
        has_pin: Boolean(accepted.pin_hash),
        last_login_at: new Date().toISOString(),
        password_changed_at: toIsoOrNull(accepted.password_changed_at),
      },
      activeShop: {
        shop_id: invite.shop_id,
        shop_name: invite.shop_name,
        role_code: invite.role_code,
        logo_url: activeLogoUrl,
        permission_overrides: permissionOverrides,
        effective_permissions: effectivePermissions,
      },
      shops: shopsRes.rows,
      token: sessionToken,
      auth_method: 'INVITE' as const,
    });
  });
}
