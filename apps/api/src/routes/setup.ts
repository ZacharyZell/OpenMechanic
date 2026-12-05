import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ComplianceProfileSchema, type RoleCode } from '@openmechanic/contracts';
import {
  appendAuditLog,
  ApiError,
  hashPasswordScrypt,
  requireAuth,
  requireRoles,
  setSessionCookie,
} from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';

const BootstrapBodySchema = z.object({
  shop_name: z.string().trim().min(1).max(160),
  public_slug: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  state_code: z.string().trim().length(2).toUpperCase().optional().default('CA'),
  compliance_profile: ComplianceProfileSchema.optional().default('STANDARD'),
  timezone: z.string().trim().min(1).max(64).optional().default('America/Los_Angeles'),
  labor_rate_cents: z.number().int().min(0).max(500_000).optional().default(15000),
  tax_rate_bps: z.number().int().min(0).max(10_000).optional().default(825),
  default_currency: z.string().trim().min(3).max(8).toUpperCase().optional().default('USD'),
  bay_labels: z.array(z.string().trim().min(1).max(40)).min(1).max(32).optional(),
  owner_email: z.string().trim().email(),
  owner_full_name: z.string().trim().min(1).max(120),
  owner_password: z.string().min(8).max(200),
});

const CreateShopBodySchema = z.object({
  name: z.string().trim().min(1).max(160),
  public_slug: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  state_code: z.string().trim().length(2).toUpperCase().optional().default('CA'),
  compliance_profile: ComplianceProfileSchema.optional().default('STANDARD'),
  timezone: z.string().trim().min(1).max(64).optional().default('America/Los_Angeles'),
  labor_rate_cents: z.number().int().min(0).max(500_000).optional().default(15000),
  tax_rate_bps: z.number().int().min(0).max(10_000).optional().default(825),
  default_currency: z.string().trim().min(3).max(8).toUpperCase().optional().default('USD'),
  bay_labels_jsonb: z.array(z.string().trim().min(1).max(40)).min(1).max(32).optional(),
});

function slugifyShopName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `shop-${randomUUID().slice(0, 6)}`;
}

export function registerSetupRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/public/bootstrap-status', async (_request, reply) => {
    const res = await ctx.appPool.query<{
      initialized: boolean;
      shop_count: number;
      default_shop_name: string | null;
      default_slug: string | null;
    }>('SELECT initialized, shop_count, default_shop_name, default_slug FROM public.bootstrap_status()');

    const row = res.rows[0];
    const initialized = Boolean(row?.initialized);
    const shopCount = Number(row?.shop_count ?? 0);
    const shopName = row?.default_shop_name ?? null;
    const publicSlug = row?.default_slug ?? null;

    return reply.send({
      initialized,
      shopCount,
      shopName,
      publicSlug,
      demo_enabled: initialized && ctx.config.allowDemoPasswordAuth,
      shop_count: shopCount,
      shop_name: shopName,
      public_slug: publicSlug,
      default_shop_name: shopName,
      default_slug: publicSlug,
    });
  });

  app.post('/v1/public/bootstrap', async (request, reply) => {
    const body = BootstrapBodySchema.parse(request.body ?? {});
    const passwordHash = hashPasswordScrypt(body.owner_password);
    const normalizedEmail = body.owner_email.trim().toLowerCase();

    let created: {
      org_id: string;
      shop_id: string;
      user_id: string;
      public_slug: string;
    };

    try {
      const res = await ctx.appPool.query<{
        org_id: string;
        shop_id: string;
        user_id: string;
        public_slug: string;
      }>(
        `SELECT org_id, shop_id, user_id, public_slug
         FROM public.bootstrap_first_shop(
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
         )`,
        [
          body.shop_name,
          body.public_slug ?? null,
          body.phone ?? null,
          body.address ?? null,
          body.state_code,
          body.compliance_profile,
          body.timezone,
          body.labor_rate_cents,
          body.tax_rate_bps,
          body.default_currency,
          normalizedEmail,
          body.owner_full_name,
          passwordHash,
        ],
      );
      created = res.rows[0]!;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('ALREADY_INITIALIZED')) {
        throw new ApiError(409, 'ALREADY_INITIALIZED', 'OpenMechanic is already initialized');
      }
      if (
        msg.includes('SHOP_NAME_REQUIRED') ||
        msg.includes('OWNER_EMAIL_REQUIRED') ||
        msg.includes('OWNER_PASSWORD_HASH_REQUIRED')
      ) {
        throw new ApiError(400, 'VALIDATION_ERROR', msg);
      }
      throw err;
    }

    await runTenantTx(ctx, created.shop_id, created.user_id, async (client) => {
      if (body.bay_labels && body.bay_labels.length > 0) {
        await client.query(
          'UPDATE shops SET bay_labels_jsonb = $1::jsonb WHERE id = $2',
          [JSON.stringify(body.bay_labels), created.shop_id],
        );
      }
      await appendAuditLog(client, {
        shopId: created.shop_id,
        actorUserId: created.user_id,
        actorRole: 'OWNER',
        entityType: 'shop',
        entityId: created.shop_id,
        action: 'BOOTSTRAP_FIRST_SHOP',
        after: {
          organization_id: created.org_id,
          shop_name: body.shop_name,
          public_slug: created.public_slug,
          state_code: body.state_code,
          compliance_profile: body.compliance_profile,
        },
        ipAddress: request.ip,
      });
    });

    const token = setSessionCookie(
      reply,
      {
        userId: created.user_id,
        organizationId: created.org_id,
        shopId: created.shop_id,
        roleCode: 'OWNER',
        email: normalizedEmail,
        fullName: body.owner_full_name,
      },
      ctx.config,
      request,
    );

    return reply.code(201).send({
      initialized: true,
      org_id: created.org_id,
      organization_id: created.org_id,
      shop_id: created.shop_id,
      user_id: created.user_id,
      public_slug: created.public_slug,
      shop_name: body.shop_name,
      user: {
        id: created.user_id,
        email: normalizedEmail,
        full_name: body.owner_full_name,
        organization_id: created.org_id,
      },
      activeShop: {
        shop_id: created.shop_id,
        organization_id: created.org_id,
        shop_name: body.shop_name,
        role_code: 'OWNER' as RoleCode,
        logo_url: null,
      },
      token,
    });
  });

  app.post('/v1/shops', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER']);
    const body = CreateShopBodySchema.parse(request.body ?? {});

    // Verify active OWNER role and authoritative organization_id inside active shop's RLS context
    const orgId = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const checkRes = await client.query<{ organization_id: string }>(
        `SELECT s.organization_id
         FROM shops s
         JOIN user_shop_roles usr ON usr.shop_id = s.id AND usr.user_id = $2
         JOIN roles r ON r.id = usr.role_id
         WHERE s.id = $1 AND r.code = 'OWNER'
         LIMIT 1`,
        [session.shopId, session.userId],
      );
      if (!checkRes.rows[0]) {
        throw new ApiError(403, 'FORBIDDEN', 'Only an organization OWNER can create additional shops');
      }
      return checkRes.rows[0].organization_id;
    });

    const newShopId = randomUUID();
    const explicitSlug = body.public_slug ? slugifyShopName(body.public_slug) : null;
    const baseSlug = explicitSlug ?? slugifyShopName(body.name);
    const ratePpm = Math.min(1_000_000, Math.max(0, body.tax_rate_bps * 100));

    let createdShop: Record<string, unknown>;
    const insertForSlug = async (candidateSlug: string) =>
      runTenantTx(ctx, newShopId, session.userId, async (client) => {
        const roleRes = await client.query<{ id: string }>(
          `SELECT id FROM roles WHERE shop_id IS NULL AND code = 'OWNER' LIMIT 1`,
        );
        const ownerRoleId = roleRes.rows[0]?.id;
        if (!ownerRoleId) {
          throw new ApiError(500, 'ROLE_MISSING', 'System OWNER role not seeded');
        }

        const bayLabels =
          body.bay_labels_jsonb && body.bay_labels_jsonb.length > 0
            ? JSON.stringify(body.bay_labels_jsonb)
            : '["Bay 1","Bay 2","Bay 3","Bay 4"]';

        const shopRes = await client.query(
          `INSERT INTO shops (
             id, organization_id, name, phone, address, state_code, compliance_profile,
             timezone, public_slug, online_booking_enabled, default_currency, bay_labels_jsonb
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10, $11::jsonb
           )
           RETURNING *`,
          [
            newShopId,
            orgId,
            body.name,
            body.phone ?? null,
            body.address ?? null,
            body.state_code,
            body.compliance_profile,
            body.timezone,
            candidateSlug,
            body.default_currency,
            bayLabels,
          ],
        );

        await client.query(
          `INSERT INTO tax_jurisdiction_profiles (
             shop_id, name, parts_taxable, repair_labor_taxable, diag_labor_taxable,
             sublet_taxable, shop_supply_taxable, hazmat_taxable, core_taxable,
             refund_tax_on_core_return, tax_calculation_mode, combined_rate_ppm, is_default
           ) VALUES (
             $1, 'Default Shop Tax', true, false, false, false, false, false, false,
             true, 'BUCKET_HALF_UP', $2, true
           )`,
          [newShopId, ratePpm],
        );

        await client.query(
          `INSERT INTO labor_matrices (
             shop_id, name, base_rate_cents, mode, tiers_jsonb, is_default
           ) VALUES ($1, 'Standard Retail Labor', $2, 'FLAT', '[]'::jsonb, true)`,
          [newShopId, body.labor_rate_cents],
        );

        await client.query(
          `INSERT INTO parts_matrices (
             shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default
           ) VALUES (
             $1, 'Standard Parts Matrix', 'MULTIPLIER', 4000,
             '[{"minCostCents":0,"maxCostCents":10000000,"multiplierBps":18500}]'::jsonb, true
           )`,
          [newShopId],
        );

        await client.query(
          `INSERT INTO user_shop_roles (shop_id, user_id, role_id)
           VALUES ($1, $2, $3)`,
          [newShopId, session.userId, ownerRoleId],
        );

        await appendAuditLog(client, {
          shopId: newShopId,
          actorUserId: session.userId,
          actorRole: 'OWNER',
          entityType: 'shop',
          entityId: newShopId,
          action: 'CREATE_SHOP',
          after: {
            organization_id: orgId,
            name: body.name,
            public_slug: candidateSlug,
            state_code: body.state_code,
          },
          ipAddress: request.ip,
        });

        return shopRes.rows[0]!;
      });

    try {
      createdShop = await insertForSlug(baseSlug);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === '23505') {
        if (explicitSlug) {
          throw new ApiError(409, 'SLUG_TAKEN', `Shop slug "${explicitSlug}" is already in use`);
        }
        createdShop = await insertForSlug(`${baseSlug}-${randomUUID().slice(0, 4)}`);
      } else {
        throw err;
      }
    }

    const shopsRes = await ctx.appPool.query<{
      shop_id: string;
      organization_id: string;
      shop_name: string;
      role_code: RoleCode;
    }>('SELECT shop_id, organization_id, shop_name, role_code FROM public.list_user_shops($1)', [
      session.userId,
    ]);

    return reply.code(201).send({
      shop: createdShop,
      shops: shopsRes.rows,
    });
  });
}
