import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { RoleCode } from '@openmechanic/contracts';
import type { AppContext } from '../db.js';
import {
  ApiError,
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
  verifyPassword,
} from '../auth.js';
import { resolveShopLogoViaRpc } from './settings.js';

const LoginBodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  shop_id: z.string().uuid().optional(),
});

const SwitchShopBodySchema = z.object({
  shop_id: z.string().uuid(),
});

interface AuthLookupRow {
  user_id: string;
  organization_id: string;
  default_shop_id: string;
  email: string;
  password_hash: string;
  full_name: string;
  is_active: boolean;
  shop_memberships: Array<{ shop_id: string; role_code: RoleCode }>;
}

interface UserShopRow {
  shop_id: string;
  organization_id: string;
  shop_name: string;
  role_code: RoleCode;
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/auth/login', async (request, reply) => {
    const body = LoginBodySchema.parse(request.body);

    const lookupRes = await ctx.appPool.query<AuthLookupRow>(
      'SELECT * FROM public.authenticate_user_lookup($1)',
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

    const token = setSessionCookie(
      reply,
      {
        userId: user.user_id,
        organizationId: selected.organization_id,
        shopId: selected.shop_id,
        roleCode: selected.role_code,
        email: user.email,
        fullName: user.full_name,
      },
      ctx.config,
    );

    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, selected.shop_id);

    return reply.send({
      user: {
        id: user.user_id,
        email: user.email,
        full_name: user.full_name,
        organization_id: selected.organization_id,
      },
      activeShop: {
        shop_id: selected.shop_id,
        shop_name: selected.shop_name,
        role_code: selected.role_code,
        logo_url: activeLogoUrl,
      },
      shops,
      token,
    });
  });

  app.post('/v1/auth/logout', async (_request, reply) => {
    clearSessionCookie(reply);
    return reply.send({ ok: true });
  });

  app.get('/v1/auth/me', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const shopsRes = await ctx.appPool.query<UserShopRow>(
      'SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)',
      [session.userId],
    );

    const baseActiveShop =
      shopsRes.rows.find((s) => s.shop_id === session.shopId) ?? {
        shop_id: session.shopId,
        organization_id: session.organizationId,
        shop_name: 'Active Shop',
        role_code: session.roleCode,
      };
    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, baseActiveShop.shop_id);

    return reply.send({
      user: {
        id: session.userId,
        email: session.email,
        full_name: session.fullName,
        organization_id: session.organizationId,
      },
      activeShop: {
        ...baseActiveShop,
        logo_url: activeLogoUrl,
      },
      shops: shopsRes.rows,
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

    const token = setSessionCookie(
      reply,
      {
        userId: session.userId,
        organizationId: target.organization_id,
        shopId: target.shop_id,
        roleCode: target.role_code,
        email: session.email,
        fullName: session.fullName,
      },
      ctx.config,
    );

    const activeLogoUrl = await resolveShopLogoViaRpc(ctx.appPool, target.shop_id);

    return reply.send({
      activeShop: {
        ...target,
        logo_url: activeLogoUrl,
      },
      shops: shopsRes.rows,
      token,
    });
  });
}
