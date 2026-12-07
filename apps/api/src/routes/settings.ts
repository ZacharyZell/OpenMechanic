import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  BusinessHoursMapSchema,
  ComplianceProfileSchema,
  LaborMatrixModeSchema,
  LineTypeSchema,
  ModerateCustomerReviewBodySchema,
  PartsMatrixModeSchema,
  ShopAmenitySchema,
  StateRegLabelSchema,
  TaxCalculationModeSchema,
  UpsertMechanicProfileBodySchema,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toSafeNumber } from '../financial-service.js';

const LOGO_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

export function buildShopLogoUrl(
  shopId: string,
  logoStorageKey: unknown,
  logoUpdatedAt?: unknown,
): string | null {
  if (typeof logoStorageKey !== 'string' || !logoStorageKey.trim()) return null;
  const ts = logoUpdatedAt ? new Date(String(logoUpdatedAt)).getTime() : Date.now();
  const ver = Number.isFinite(ts) && ts > 0 ? ts : 1;
  return `/v1/public/shops/${encodeURIComponent(shopId)}/logo?v=${ver}`;
}

export async function resolveShopLogoViaRpc(
  pool: Pool,
  shopId: string,
): Promise<string | null> {
  if (!LOGO_UUID_REGEX.test(shopId)) return null;
  const res = await pool.query<{
    logo_storage_key: string | null;
    logo_updated_at: string | null;
  }>('SELECT logo_storage_key, logo_updated_at FROM public.resolve_shop_logo($1)', [shopId]);
  const row = res.rows[0];
  if (!row) return null;
  return buildShopLogoUrl(shopId, row.logo_storage_key, row.logo_updated_at);
}

function detectRasterLogoFormat(
  buf: Buffer,
): { mime: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

function resolveSafeShopLogoPath(
  mediaStorageDir: string,
  shopId: string,
  storageKey: string,
): string {
  if (!LOGO_UUID_REGEX.test(shopId)) {
    throw new ApiError(400, 'INVALID_SHOP_ID', 'Invalid shop identifier');
  }
  const baseDir = path.resolve(mediaStorageDir, 'logos', shopId);
  const resolved = path.resolve(mediaStorageDir, 'logos', storageKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new ApiError(400, 'INVALID_LOGO_PATH', 'Logo path failed containment check');
  }
  return resolved;
}

const UpdateSettingsBodySchema = z.object({
  shop: z
    .object({
      name: z.string().trim().min(1).optional(),
      phone: z.string().trim().nullable().optional(),
      address: z.string().trim().nullable().optional(),
      state_code: z.string().trim().length(2).toUpperCase().optional(),
      compliance_profile: ComplianceProfileSchema.optional(),
      state_reg_label: StateRegLabelSchema.nullable().optional(),
      state_reg_number: z.string().trim().nullable().optional(),
      epa_number: z.string().trim().nullable().optional(),
      warranty_terms_text: z.string().nullable().optional(),
      shop_supplies_disclosure_text: z.string().nullable().optional(),
      timezone: z.string().trim().min(1).optional(),
      ro_number_offset: z.number().int().positive().optional(),
      invoice_number_offset: z.number().int().positive().optional(),
      default_currency: z.string().trim().min(3).max(8).toUpperCase().optional(),
      bay_labels_jsonb: z.array(z.string().trim().min(1).max(40)).min(1).max(32).optional(),
      repair_data_url_template: z.string().trim().max(500).nullable().optional(),
      amenities_jsonb: z.array(ShopAmenitySchema).optional(),
      business_hours_jsonb: BusinessHoursMapSchema.optional(),
    })
    .optional(),
  tax_profile: z
    .object({
      name: z.string().trim().min(1).optional(),
      parts_taxable: z.boolean().optional(),
      repair_labor_taxable: z.boolean().optional(),
      diag_labor_taxable: z.boolean().optional(),
      sublet_taxable: z.boolean().optional(),
      shop_supply_taxable: z.boolean().optional(),
      hazmat_taxable: z.boolean().optional(),
      core_taxable: z.boolean().optional(),
      refund_tax_on_core_return: z.boolean().optional(),
      tax_calculation_mode: TaxCalculationModeSchema.optional(),
      combined_rate_ppm: z.number().int().min(0).max(1_000_000).optional(),
      components_jsonb: z.array(z.record(z.string(), z.unknown())).optional(),
      shop_supply_rule_jsonb: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  labor_matrix: z
    .object({
      name: z.string().trim().min(1).optional(),
      base_rate_cents: z.number().int().nonnegative().optional(),
      mode: LaborMatrixModeSchema.optional(),
      tiers_jsonb: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .optional(),
  parts_matrix: z
    .object({
      name: z.string().trim().min(1).optional(),
      mode: PartsMatrixModeSchema.optional(),
      min_gp_floor_bps: z.number().int().min(0).max(9899).optional(),
      tiers_jsonb: z.array(z.record(z.string(), z.unknown())).optional(),
    })
    .optional(),
});

const CannedJobLineInputSchema = z.object({
  line_type: LineTypeSchema,
  description: z.string().trim().min(1),
  qty: z.number().finite().positive().optional().default(1),
  billed_hours: z.number().finite().nonnegative().optional().default(0),
  unit_cost_cents: z.number().int().nonnegative().optional().default(0),
  unit_price_cents: z.number().int().nonnegative().optional().default(0),
  is_placeholder: z.boolean().optional().default(false),
});

const CreateCannedJobBodySchema = z.object({
  code: z.string().trim().min(1).max(32),
  title: z.string().trim().min(1),
  category: z.string().trim().min(1).optional().default('GENERAL'),
  customer_description: z.string().nullable().optional(),
  default_hours: z.number().finite().nonnegative().optional().default(0),
  is_smart_job: z.boolean().optional().default(false),
  lines: z.array(CannedJobLineInputSchema).optional().default([]),
});

const UpdateCannedJobBodySchema = z.object({
  code: z.string().trim().min(1).max(32).optional(),
  title: z.string().trim().min(1).optional(),
  category: z.string().trim().min(1).nullable().optional(),
  customer_description: z.string().nullable().optional(),
  default_hours: z.number().finite().nonnegative().optional(),
  is_smart_job: z.boolean().optional(),
  is_active: z.boolean().optional(),
  lines: z.array(CannedJobLineInputSchema).optional(),
});

async function loadSettingsSnapshot(
  client: import('pg').PoolClient,
  shopId: string,
) {
  const shopRes = await client.query(
    `SELECT id, organization_id, name, phone, address, state_code, compliance_profile,
            state_reg_label, state_reg_number, epa_number, warranty_terms_text,
            shop_supplies_disclosure_text, timezone, public_slug, online_booking_enabled,
            default_currency, bay_labels_jsonb, repair_data_url_template,
            amenities_jsonb, business_hours_jsonb,
            next_ro_number, next_invoice_number,
            ro_number_offset, invoice_number_offset, logo_storage_key, logo_mime_type,
            logo_updated_at, created_at
     FROM shops WHERE id = $1`,
    [shopId],
  );
  const taxRes = await client.query(
    `SELECT * FROM tax_jurisdiction_profiles WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [shopId],
  );
  const laborRes = await client.query(
    `SELECT * FROM labor_matrices WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [shopId],
  );
  const partsRes = await client.query(
    `SELECT * FROM parts_matrices WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1`,
    [shopId],
  );
  const teamRes = await client.query(
    `SELECT u.id, u.email, u.full_name, u.hourly_base_rate_cents, u.flat_rate_cents, u.is_active,
            r.code AS role_code
     FROM user_shop_roles usr
     JOIN users u ON u.id = usr.user_id
     JOIN roles r ON r.id = usr.role_id
     WHERE usr.shop_id = $1
     ORDER BY u.full_name ASC`,
    [shopId],
  );
  const cjRes = await client.query(
    `SELECT * FROM canned_jobs WHERE shop_id = $1 AND is_active = true ORDER BY category, title`,
    [shopId],
  );
  const cjlRes = await client.query(
    `SELECT * FROM canned_job_lines WHERE shop_id = $1 ORDER BY sort_order ASC`,
    [shopId],
  );
  const linesByJob = new Map<string, Array<Record<string, unknown>>>();
  for (const line of cjlRes.rows) {
    const arr = linesByJob.get(line.canned_job_id as string) ?? [];
    arr.push({
      ...line,
      qty: Number(line.qty),
      billed_hours: Number(line.billed_hours),
      unit_cost_cents: toSafeNumber(line.unit_cost_cents),
      unit_price_cents: toSafeNumber(line.unit_price_cents),
    });
    linesByJob.set(line.canned_job_id as string, arr);
  }

  const integrationsRes = await client.query<{
    id: string;
    shop_id: string;
    provider: string;
    encryption_key_id: string;
    masked_preview: string | null;
    account_label: string | null;
    is_active: boolean;
    last_verified_at: string | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, shop_id, provider, encryption_key_id, masked_preview,
            account_label, is_active, last_verified_at, created_at, updated_at
     FROM shop_integrations
     WHERE shop_id = $1
     ORDER BY provider ASC`,
    [shopId],
  );
  const activeProviders = new Set(
    integrationsRes.rows.filter((r) => r.is_active).map((r) => r.provider.toLowerCase()),
  );

  const labor = laborRes.rows[0] ?? null;
  const parts = partsRes.rows[0] ?? null;

  const adapters = [
    { id: 'nhtsa-public', name: 'NHTSA vPIC & Recalls', category: 'VEHICLE_DATA', mode: 'BUILT_IN_FREE', configured: true, description: 'Public-domain VIN decoding & YMM safety recalls' },
    { id: 'csv-iif-export', name: 'CSV / QuickBooks IIF / JSON Backup', category: 'ACCOUNTING', mode: 'BUILT_IN_FREE', configured: true, description: 'Zero-cost accounting & relational data portability' },
    { id: 'external-terminal', name: 'Counter Terminal / Cash / Check / Fleet AR', category: 'PAYMENTS', mode: 'BUILT_IN_FREE', configured: true, description: 'Zero-spread external terminal & split-tender settlement' },
    { id: 'sms-share-uri', name: 'Zero-Config OS SMS Share & Copy Link', category: 'SMS', mode: 'BUILT_IN_FREE', configured: true, description: 'Native sms: launcher & clipboard approval links' },
    { id: 'stripe-byo', name: 'Stripe Hosted Checkout (BYO Key)', category: 'PAYMENTS', mode: 'BYO_CREDENTIALS', configured: activeProviders.has('stripe') || Boolean(process.env['STRIPE_SECRET_KEY']), description: 'SAQ A tokenized Stripe Elements & webhooks' },
    { id: 'square-byo', name: 'Square Web Payments (BYO Key)', category: 'PAYMENTS', mode: 'BYO_CREDENTIALS', configured: Boolean(process.env['SQUARE_ACCESS_TOKEN']), description: 'SAQ A Square hosted checkout & terminal sync' },
    { id: 'helcim-byo', name: 'HelcimPay.js (BYO Key)', category: 'PAYMENTS', mode: 'BYO_CREDENTIALS', configured: Boolean(process.env['HELCIM_API_TOKEN']), description: 'Interchange-plus HelcimPay.js checkout' },
    { id: 'qbo-xero', name: 'QuickBooks Online / Xero Clearing Sync', category: 'ACCOUNTING', mode: 'OUT_OF_PROCESS', configured: activeProviders.has('quickbooks') || Boolean(process.env['QBO_CLIENT_ID'] || process.env['QBO_ACCESS_TOKEN'] || process.env['XERO_CLIENT_ID']), description: 'Two-way QuickBooks Online entity sync & clearing-account journal export' },
    { id: 'twilio-byo', name: 'Twilio SMS Dispatch (BYO Key)', category: 'SMS', mode: 'BYO_CREDENTIALS', configured: activeProviders.has('twilio') || Boolean(process.env['TWILIO_ACCOUNT_SID']), description: 'Automated SMS approval links via shop Twilio SID' },
    { id: 'partstech-nexpart-worldpac', name: 'PartsTech / WHI Nexpart / Worldpac', category: 'PARTS', mode: 'OUT_OF_PROCESS', configured: activeProviders.has('partstech') || activeProviders.has('worldpac') || activeProviders.has('nexpart') || Boolean(process.env['PARTSTECH_API_KEY'] || process.env['NEXPART_API_KEY'] || process.env['WORLDPAC_API_KEY']), description: 'Certified partner-gated punchout & OMS ordering' },
    { id: 'nhtsa-tsb-sync', name: 'NHTSA ODI Bulk TSBs & Maintenance Schedules', category: 'VEHICLE_DATA', mode: 'BUILT_IN_FREE', configured: true, description: 'Public-domain NHTSA ODI flat-file TSB ingestion & objective maintenance intervals' },
    { id: 'motor_daas', name: 'MOTOR DaaS Estimated Work Times', category: 'LABOR_DATA', mode: 'BYO_CREDENTIALS', configured: activeProviders.has('motor_daas') || Boolean(process.env['MOTOR_DAAS_API_KEY']), description: 'Official licensed labor-time & DTC lookup (428-gated BYO credentials)' },
    { id: 'autodata', name: 'Autodata Repair Times & Service Data', category: 'LABOR_DATA', mode: 'BYO_CREDENTIALS', configured: activeProviders.has('autodata') || Boolean(process.env['AUTODATA_API_KEY'] || process.env['AUTODATA_CLIENT_ID']), description: 'Official licensed repair times & diagnostic data (428-gated BYO credentials)' },
    { id: 'haynespro', name: 'HaynesPro WorkshopData WebService', category: 'LABOR_DATA', mode: 'BYO_CREDENTIALS', configured: activeProviders.has('haynespro') || Boolean(process.env['HAYNESPRO_API_KEY']), description: 'Official licensed workshop labor & DTC data (428-gated BYO credentials)' },
  ];

  const shopRow = shopRes.rows[0] ?? null;

  return {
    shop: shopRow
      ? {
          ...shopRow,
          logo_url: buildShopLogoUrl(
            shopId,
            shopRow.logo_storage_key,
            shopRow.logo_updated_at,
          ),
        }
      : null,
    tax_profile: taxRes.rows[0] ?? null,
    labor_matrix: labor
      ? { ...labor, base_rate_cents: toSafeNumber(labor.base_rate_cents) }
      : null,
    parts_matrix: parts ?? null,
    team: teamRes.rows.map((u) => ({
      ...u,
      hourly_base_rate_cents: toSafeNumber(u.hourly_base_rate_cents),
      flat_rate_cents: toSafeNumber(u.flat_rate_cents),
    })),
    canned_jobs: cjRes.rows.map((j) => ({
      ...j,
      default_hours: Number(j.default_hours),
      lines: linesByJob.get(j.id as string) ?? [],
    })),
    integrations: integrationsRes.rows,
    adapters,
    adapters_status: adapters,
  };
}

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/shop/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const snapshot = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      return loadSettingsSnapshot(client, session.shopId);
    });
    return reply.send(snapshot);
  });

  app.post('/v1/shop/logo', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');

    let rawBuffer: Buffer | null = null;
    if (request.isMultipart()) {
      const part = await request.file({ limits: { fileSize: MAX_LOGO_BYTES + 1024 } });
      if (!part) {
        throw new ApiError(400, 'LOGO_REQUIRED', 'Multipart logo file is required');
      }
      rawBuffer = await part.toBuffer();
    } else {
      const body = (request.body ?? {}) as { data_url?: string; base64?: string };
      const dataUrl = typeof body.data_url === 'string' ? body.data_url.trim() : '';
      if (dataUrl) {
        const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
        if (!match) {
          throw new ApiError(400, 'INVALID_LOGO_IMAGE', 'Invalid base64 image data URL');
        }
        const declaredMime = match[1]!.toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(declaredMime)) {
          throw new ApiError(
            400,
            'INVALID_LOGO_IMAGE',
            'Only PNG, JPEG, and WebP raster images are permitted for shop logos',
          );
        }
        rawBuffer = Buffer.from(match[2]!, 'base64');
      } else if (typeof body.base64 === 'string' && body.base64.trim()) {
        rawBuffer = Buffer.from(body.base64.trim(), 'base64');
      }
    }

    if (!rawBuffer || rawBuffer.length === 0) {
      throw new ApiError(400, 'LOGO_REQUIRED', 'Logo image payload is required');
    }
    if (rawBuffer.length > MAX_LOGO_BYTES) {
      throw new ApiError(400, 'LOGO_TOO_LARGE', 'Shop logo must be 2 MB or smaller');
    }

    const detected = detectRasterLogoFormat(rawBuffer);
    if (!detected) {
      throw new ApiError(
        400,
        'INVALID_LOGO_IMAGE',
        'Logo failed raster magic-byte validation (must be PNG, JPEG, or WebP)',
      );
    }

    const storageKey = `${session.shopId}/logo.${detected.ext}`;
    const targetPath = resolveSafeShopLogoPath(
      ctx.config.mediaStorageDir,
      session.shopId,
      storageKey,
    );

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await mkdir(path.dirname(targetPath), { recursive: true });
      for (const ext of ['png', 'jpg', 'webp'] as const) {
        if (ext !== detected.ext) {
          const oldPath = resolveSafeShopLogoPath(
            ctx.config.mediaStorageDir,
            session.shopId,
            `${session.shopId}/logo.${ext}`,
          );
          await rm(oldPath, { force: true });
        }
      }

      const tmpPath = `${targetPath}.tmp`;
      await writeFile(tmpPath, rawBuffer);
      await rename(tmpPath, targetPath);

      const updRes = await client.query<{
        logo_storage_key: string;
        logo_mime_type: string;
        logo_updated_at: string;
      }>(
        `UPDATE shops
         SET logo_storage_key = $1,
             logo_mime_type = $2,
             logo_updated_at = now()
         WHERE id = $3
         RETURNING logo_storage_key, logo_mime_type, logo_updated_at`,
        [storageKey, detected.mime, session.shopId],
      );
      const row = updRes.rows[0]!;

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop',
        entityId: session.shopId,
        action: 'UPLOAD_SHOP_LOGO',
        after: {
          mime_type: detected.mime,
          byte_size: rawBuffer.length,
        },
        ipAddress: request.ip,
      });

      return {
        logo_url: buildShopLogoUrl(session.shopId, row.logo_storage_key, row.logo_updated_at)!,
        mime_type: row.logo_mime_type,
        byte_size: rawBuffer.length,
      };
    });

    return reply.send(updated);
  });

  app.delete('/v1/shop/logo', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const prevRes = await client.query<{ logo_storage_key: string | null }>(
        'SELECT logo_storage_key FROM shops WHERE id = $1 FOR UPDATE',
        [session.shopId],
      );
      const prevKey = prevRes.rows[0]?.logo_storage_key;

      await client.query(
        `UPDATE shops
         SET logo_storage_key = NULL,
             logo_mime_type = NULL,
             logo_updated_at = NULL
         WHERE id = $1`,
        [session.shopId],
      );

      for (const ext of ['png', 'jpg', 'webp'] as const) {
        const p = resolveSafeShopLogoPath(
          ctx.config.mediaStorageDir,
          session.shopId,
          `${session.shopId}/logo.${ext}`,
        );
        await rm(p, { force: true });
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop',
        entityId: session.shopId,
        action: 'DELETE_SHOP_LOGO',
        before: { logo_storage_key: prevKey ?? null },
        ipAddress: request.ip,
      });
    });

    return reply.send({ ok: true });
  });

  app.get('/v1/public/shops/:shopId/logo', async (request, reply) => {
    const { shopId } = request.params as { shopId: string };
    if (!LOGO_UUID_REGEX.test(shopId)) {
      throw new ApiError(400, 'INVALID_SHOP_ID', 'Invalid shop identifier');
    }

    const res = await ctx.portalPool.query<{
      logo_storage_key: string;
      logo_mime_type: string;
    }>('SELECT logo_storage_key, logo_mime_type FROM public.resolve_shop_logo($1)', [shopId]);
    const row = res.rows[0];
    if (!row || !row.logo_storage_key || !row.logo_mime_type) {
      throw new ApiError(404, 'LOGO_NOT_FOUND', 'Shop logo not found');
    }

    if (!['image/png', 'image/jpeg', 'image/webp'].includes(row.logo_mime_type)) {
      throw new ApiError(404, 'LOGO_NOT_FOUND', 'Unsupported shop logo format');
    }

    const logoPath = resolveSafeShopLogoPath(
      ctx.config.mediaStorageDir,
      shopId,
      row.logo_storage_key,
    );

    let bytes: Buffer;
    try {
      bytes = await readFile(logoPath);
    } catch {
      throw new ApiError(404, 'LOGO_NOT_FOUND', 'Shop logo file not found');
    }

    return reply
      .header('Content-Type', row.logo_mime_type)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'public, max-age=300')
      .send(bytes);
  });

  app.get('/v1/shop/network-info', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const shopMeta = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{ name: string; public_slug: string | null }>(
        'SELECT name, public_slug FROM shops WHERE id = $1',
        [session.shopId],
      );
      return res.rows[0];
    });

    const slug = shopMeta?.public_slug?.trim() || '';
    const appOrigin = ctx.config.appOrigin.replace(/\/+$/, '');
    const appIsHttps = /^https:\/\//i.test(appOrigin);
    let parsedPort = '3100';
    let parsedScheme = 'http:';
    try {
      const parsed = new URL(appOrigin);
      parsedScheme = parsed.protocol || 'http:';
      parsedPort = parsed.port || (parsedScheme === 'https:' ? '443' : '3100');
    } catch {
      // keep defaults
    }

    // RFC1918/LAN IP addresses never hold public TLS certs; advertise http:// on local LAN even when APP_ORIGIN is https://
    const lanScheme = appIsHttps ? 'http:' : parsedScheme;
    const lanPort = appIsHttps ? process.env['WEB_PORT']?.trim() || '3100' : parsedPort;

    const lanEntries: Array<{
      interface_name: string;
      address: string;
      origin: string;
      bay_url: string;
      counter_url: string;
      booking_url: string | null;
    }> = [];
    const seenAddrs = new Set<string>();
    const ifaces = networkInterfaces();
    for (const [ifaceName, entries] of Object.entries(ifaces)) {
      if (!entries) continue;
      for (const info of entries) {
        if (info.family === 'IPv4' && !info.internal && !seenAddrs.has(info.address)) {
          seenAddrs.add(info.address);
          const origin = `${lanScheme}//${info.address}${lanPort && lanPort !== '80' && lanPort !== '443' ? `:${lanPort}` : ''}`;
          lanEntries.push({
            interface_name: ifaceName,
            address: info.address,
            origin,
            bay_url: `${origin}/bay`,
            counter_url: `${origin}/counter`,
            booking_url: slug ? `${origin}/book/${encodeURIComponent(slug)}` : null,
          });
        }
      }
    }

    const lanUrls = lanEntries.map(({ interface_name, address, bay_url, counter_url, booking_url }) => ({
      interface_name,
      address,
      bay_url,
      counter_url,
      booking_url,
    }));

    const isLoopbackAppOrigin = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(
      appOrigin,
    );
    const primaryOrigin =
      appIsHttps || !isLoopbackAppOrigin ? appOrigin : (lanEntries[0]?.origin ?? appOrigin);
    const primaryUrls = {
      bay_url: `${primaryOrigin}/bay`,
      counter_url: `${primaryOrigin}/counter`,
      booking_url: slug ? `${primaryOrigin}/book/${encodeURIComponent(slug)}` : null,
    };

    const hosts = [
      ...lanEntries.map((e) => ({
        label: `Shop Wi-Fi LAN (${e.address})`,
        origin: e.origin,
        bay_url: e.bay_url,
        counter_url: e.counter_url,
        booking_url: e.booking_url,
      })),
      {
        label: 'Configured App Origin',
        origin: appOrigin,
        bay_url: `${appOrigin}/bay`,
        counter_url: `${appOrigin}/counter`,
        booking_url: slug ? `${appOrigin}/book/${encodeURIComponent(slug)}` : null,
      },
    ];

    return reply.send({
      shop_name: shopMeta?.name ?? 'OpenMechanic Shop',
      public_slug: slug,
      app_origin: appOrigin,
      primary_origin: primaryOrigin,
      lan_ips: Array.from(seenAddrs),
      lan_urls: lanUrls,
      primary_urls: primaryUrls,
      bay_url: primaryUrls.bay_url,
      counter_url: primaryUrls.counter_url,
      booking_url: primaryUrls.booking_url,
      hosts,
    });
  });

  app.get('/v1/team', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const team = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT u.id, u.email, u.full_name, u.hourly_base_rate_cents, u.flat_rate_cents, u.is_active,
                r.code AS role_code
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         JOIN roles r ON r.id = usr.role_id
         WHERE usr.shop_id = $1
         ORDER BY u.full_name ASC`,
        [session.shopId],
      );
      const canViewAllPayRates =
        session.roleCode === 'OWNER' ||
        session.roleCode === 'MANAGER' ||
        session.roleCode === 'BOOKKEEPER';
      return res.rows.map((u) => {
        const canSeeRates = canViewAllPayRates || u.id === session.userId;
        return {
          ...u,
          hourly_base_rate_cents: canSeeRates ? toSafeNumber(u.hourly_base_rate_cents) : null,
          flat_rate_cents: canSeeRates ? toSafeNumber(u.flat_rate_cents) : null,
        };
      });
    });
    return reply.send({ team });
  });

  app.patch('/v1/shop/settings', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['shop.settings_edit', 'ro.estimate_write']);
    const body = UpdateSettingsBodySchema.parse(request.body ?? {});

    const updated = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const before = await loadSettingsSnapshot(client, session.shopId);

      if (body.shop) {
        const s = body.shop;
        await client.query(
          `UPDATE shops
           SET name = COALESCE($1, name),
               phone = CASE WHEN $2::boolean THEN $3 ELSE phone END,
               address = CASE WHEN $4::boolean THEN $5 ELSE address END,
               state_code = COALESCE($6, state_code),
               compliance_profile = COALESCE($7, compliance_profile),
               state_reg_label = CASE WHEN $8::boolean THEN $9 ELSE state_reg_label END,
               state_reg_number = CASE WHEN $10::boolean THEN $11 ELSE state_reg_number END,
               epa_number = CASE WHEN $12::boolean THEN $13 ELSE epa_number END,
               warranty_terms_text = CASE WHEN $14::boolean THEN $15 ELSE warranty_terms_text END,
               shop_supplies_disclosure_text = CASE WHEN $16::boolean THEN $17 ELSE shop_supplies_disclosure_text END,
               timezone = COALESCE($18, timezone),
               ro_number_offset = COALESCE($19, ro_number_offset),
               invoice_number_offset = COALESCE($20, invoice_number_offset),
               default_currency = COALESCE($21, default_currency),
               bay_labels_jsonb = CASE WHEN $22::boolean THEN $23::jsonb ELSE bay_labels_jsonb END,
               repair_data_url_template = CASE WHEN $24::boolean THEN $25 ELSE repair_data_url_template END,
               amenities_jsonb = CASE WHEN $26::boolean THEN $27::jsonb ELSE amenities_jsonb END,
               business_hours_jsonb = CASE WHEN $28::boolean THEN $29::jsonb ELSE business_hours_jsonb END
           WHERE id = $30`,
          [
            s.name ?? null,
            s.phone !== undefined,
            s.phone ?? null,
            s.address !== undefined,
            s.address ?? null,
            s.state_code ?? null,
            s.compliance_profile ?? null,
            s.state_reg_label !== undefined,
            s.state_reg_label ?? null,
            s.state_reg_number !== undefined,
            s.state_reg_number ?? null,
            s.epa_number !== undefined,
            s.epa_number ?? null,
            s.warranty_terms_text !== undefined,
            s.warranty_terms_text ?? null,
            s.shop_supplies_disclosure_text !== undefined,
            s.shop_supplies_disclosure_text ?? null,
            s.timezone ?? null,
            s.ro_number_offset ?? null,
            s.invoice_number_offset ?? null,
            s.default_currency ?? null,
            s.bay_labels_jsonb !== undefined,
            s.bay_labels_jsonb ? JSON.stringify(s.bay_labels_jsonb) : null,
            s.repair_data_url_template !== undefined,
            s.repair_data_url_template ?? null,
            s.amenities_jsonb !== undefined,
            s.amenities_jsonb ? JSON.stringify(s.amenities_jsonb) : null,
            s.business_hours_jsonb !== undefined,
            s.business_hours_jsonb ? JSON.stringify(s.business_hours_jsonb) : null,
            session.shopId,
          ],
        );
      }

      if (body.tax_profile) {
        const tp = body.tax_profile;
        const existingTax = await client.query<{ id: string }>(
          'SELECT id FROM tax_jurisdiction_profiles WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
          [session.shopId],
        );
        if (existingTax.rows[0]) {
          await client.query(
            `UPDATE tax_jurisdiction_profiles
             SET name = COALESCE($1, name),
                 parts_taxable = COALESCE($2, parts_taxable),
                 repair_labor_taxable = COALESCE($3, repair_labor_taxable),
                 diag_labor_taxable = COALESCE($4, diag_labor_taxable),
                 sublet_taxable = COALESCE($5, sublet_taxable),
                 shop_supply_taxable = COALESCE($6, shop_supply_taxable),
                 hazmat_taxable = COALESCE($7, hazmat_taxable),
                 core_taxable = COALESCE($8, core_taxable),
                 refund_tax_on_core_return = COALESCE($9, refund_tax_on_core_return),
                 tax_calculation_mode = COALESCE($10, tax_calculation_mode),
                 combined_rate_ppm = COALESCE($11, combined_rate_ppm),
                 components_jsonb = COALESCE($12::jsonb, components_jsonb),
                 shop_supply_rule_jsonb = COALESCE($13::jsonb, shop_supply_rule_jsonb)
             WHERE id = $14`,
            [
              tp.name ?? null,
              tp.parts_taxable ?? null,
              tp.repair_labor_taxable ?? null,
              tp.diag_labor_taxable ?? null,
              tp.sublet_taxable ?? null,
              tp.shop_supply_taxable ?? null,
              tp.hazmat_taxable ?? null,
              tp.core_taxable ?? null,
              tp.refund_tax_on_core_return ?? null,
              tp.tax_calculation_mode ?? null,
              tp.combined_rate_ppm ?? null,
              tp.components_jsonb ? JSON.stringify(tp.components_jsonb) : null,
              tp.shop_supply_rule_jsonb ? JSON.stringify(tp.shop_supply_rule_jsonb) : null,
              existingTax.rows[0].id,
            ],
          );
        } else {
          await client.query(
            `INSERT INTO tax_jurisdiction_profiles (
               shop_id, name, parts_taxable, repair_labor_taxable, diag_labor_taxable,
               sublet_taxable, shop_supply_taxable, hazmat_taxable, core_taxable,
               refund_tax_on_core_return, tax_calculation_mode, combined_rate_ppm,
               components_jsonb, shop_supply_rule_jsonb, is_default
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, true)`,
            [
              session.shopId,
              tp.name ?? 'Default Shop Tax',
              tp.parts_taxable ?? true,
              tp.repair_labor_taxable ?? false,
              tp.diag_labor_taxable ?? false,
              tp.sublet_taxable ?? false,
              tp.shop_supply_taxable ?? false,
              tp.hazmat_taxable ?? false,
              tp.core_taxable ?? true,
              tp.refund_tax_on_core_return ?? true,
              tp.tax_calculation_mode ?? 'BUCKET_HALF_UP',
              tp.combined_rate_ppm ?? 85000,
              JSON.stringify(tp.components_jsonb ?? []),
              JSON.stringify(tp.shop_supply_rule_jsonb ?? {}),
            ],
          );
        }
      }

      if (body.labor_matrix) {
        const lm = body.labor_matrix;
        const existingLm = await client.query<{ id: string }>(
          'SELECT id FROM labor_matrices WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
          [session.shopId],
        );
        if (existingLm.rows[0]) {
          await client.query(
            `UPDATE labor_matrices
             SET name = COALESCE($1, name),
                 base_rate_cents = COALESCE($2, base_rate_cents),
                 mode = COALESCE($3, mode),
                 tiers_jsonb = COALESCE($4::jsonb, tiers_jsonb)
             WHERE id = $5`,
            [
              lm.name ?? null,
              lm.base_rate_cents ?? null,
              lm.mode ?? null,
              lm.tiers_jsonb ? JSON.stringify(lm.tiers_jsonb) : null,
              existingLm.rows[0].id,
            ],
          );
        } else {
          await client.query(
            `INSERT INTO labor_matrices (shop_id, name, base_rate_cents, mode, tiers_jsonb, is_default)
             VALUES ($1, $2, $3, $4, $5::jsonb, true)`,
            [
              session.shopId,
              lm.name ?? 'Standard Retail Labor',
              lm.base_rate_cents ?? 17500,
              lm.mode ?? 'FLAT',
              JSON.stringify(lm.tiers_jsonb ?? []),
            ],
          );
        }
      }

      if (body.parts_matrix) {
        const pm = body.parts_matrix;
        const existingPm = await client.query<{ id: string }>(
          'SELECT id FROM parts_matrices WHERE shop_id = $1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
          [session.shopId],
        );
        if (existingPm.rows[0]) {
          await client.query(
            `UPDATE parts_matrices
             SET name = COALESCE($1, name),
                 mode = COALESCE($2, mode),
                 min_gp_floor_bps = COALESCE($3, min_gp_floor_bps),
                 tiers_jsonb = COALESCE($4::jsonb, tiers_jsonb)
             WHERE id = $5`,
            [
              pm.name ?? null,
              pm.mode ?? null,
              pm.min_gp_floor_bps ?? null,
              pm.tiers_jsonb ? JSON.stringify(pm.tiers_jsonb) : null,
              existingPm.rows[0].id,
            ],
          );
        } else {
          await client.query(
            `INSERT INTO parts_matrices (shop_id, name, mode, min_gp_floor_bps, tiers_jsonb, is_default)
             VALUES ($1, $2, $3, $4, $5::jsonb, true)`,
            [
              session.shopId,
              pm.name ?? 'Standard Parts Markup',
              pm.mode ?? 'COMPOUND_GRADUATED',
              pm.min_gp_floor_bps ?? 4000,
              JSON.stringify(pm.tiers_jsonb ?? []),
            ],
          );
        }
      }

      const after = await loadSettingsSnapshot(client, session.shopId);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_settings',
        entityId: session.shopId,
        action: 'UPDATE_SHOP_SETTINGS',
        before: {
          shop: before.shop,
          tax_profile: before.tax_profile,
          labor_matrix: before.labor_matrix,
          parts_matrix: before.parts_matrix,
        },
        after: {
          shop: after.shop,
          tax_profile: after.tax_profile,
          labor_matrix: after.labor_matrix,
          parts_matrix: after.parts_matrix,
        },
        ipAddress: request.ip,
      });

      return after;
    });

    return reply.send(updated);
  });

  app.post('/v1/canned-jobs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['shop.settings_edit', 'ro.estimate_write']);
    const body = CreateCannedJobBodySchema.parse(request.body);

    const cannedJob = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const inserted = await client.query(
        `INSERT INTO canned_jobs (
           shop_id, code, title, category, customer_description, default_hours, is_smart_job
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          session.shopId,
          body.code.toUpperCase(),
          body.title,
          body.category,
          body.customer_description ?? null,
          body.default_hours.toFixed(2),
          body.is_smart_job,
        ],
      );
      const cj = inserted.rows[0]!;
      const lines: Array<Record<string, unknown>> = [];

      for (let idx = 0; idx < body.lines.length; idx += 1) {
        const l = body.lines[idx]!;
        const lineRes = await client.query(
          `INSERT INTO canned_job_lines (
             shop_id, canned_job_id, line_type, description, qty, billed_hours,
             unit_cost_cents, unit_price_cents, is_placeholder, sort_order
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [
            session.shopId,
            cj.id,
            l.line_type,
            l.description,
            l.qty.toFixed(4),
            l.billed_hours.toFixed(2),
            l.unit_cost_cents,
            l.unit_price_cents,
            l.is_placeholder,
            idx + 1,
          ],
        );
        lines.push({
          ...lineRes.rows[0]!,
          qty: Number(lineRes.rows[0]!.qty),
          billed_hours: Number(lineRes.rows[0]!.billed_hours),
          unit_cost_cents: toSafeNumber(lineRes.rows[0]!.unit_cost_cents),
          unit_price_cents: toSafeNumber(lineRes.rows[0]!.unit_price_cents),
        });
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'canned_job',
        entityId: cj.id as string,
        action: 'CREATE_CANNED_JOB',
        after: { code: cj.code, title: cj.title, line_count: lines.length },
        ipAddress: request.ip,
      });

      return {
        ...cj,
        default_hours: Number(cj.default_hours),
        lines,
      };
    });

    return reply.code(201).send({ canned_job: cannedJob });
  });

  app.patch('/v1/canned-jobs/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['shop.settings_edit', 'ro.estimate_write']);
    const { id } = request.params as { id: string };
    const body = UpdateCannedJobBodySchema.parse(request.body ?? {});

    const cannedJob = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query('SELECT * FROM canned_jobs WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'CANNED_JOB_NOT_FOUND', 'Canned job not found');
      }

      const updatedRes = await client.query(
        `UPDATE canned_jobs
         SET code = COALESCE($1, code),
             title = COALESCE($2, title),
             category = CASE WHEN $3::boolean THEN $4 ELSE category END,
             customer_description = CASE WHEN $5::boolean THEN $6 ELSE customer_description END,
             default_hours = COALESCE($7, default_hours),
             is_smart_job = COALESCE($8, is_smart_job),
             is_active = COALESCE($9, is_active)
         WHERE id = $10
         RETURNING *`,
        [
          body.code ? body.code.toUpperCase() : null,
          body.title ?? null,
          body.category !== undefined,
          body.category ?? 'GENERAL',
          body.customer_description !== undefined,
          body.customer_description ?? null,
          body.default_hours !== undefined ? body.default_hours.toFixed(2) : null,
          body.is_smart_job ?? null,
          body.is_active ?? null,
          id,
        ],
      );

      if (body.lines) {
        await client.query('DELETE FROM canned_job_lines WHERE canned_job_id = $1', [id]);
        for (let idx = 0; idx < body.lines.length; idx += 1) {
          const l = body.lines[idx]!;
          await client.query(
            `INSERT INTO canned_job_lines (
               shop_id, canned_job_id, line_type, description, qty, billed_hours,
               unit_cost_cents, unit_price_cents, is_placeholder, sort_order
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              session.shopId,
              id,
              l.line_type,
              l.description,
              l.qty.toFixed(4),
              l.billed_hours.toFixed(2),
              l.unit_cost_cents,
              l.unit_price_cents,
              l.is_placeholder,
              idx + 1,
            ],
          );
        }
      }

      const linesRes = await client.query(
        'SELECT * FROM canned_job_lines WHERE canned_job_id = $1 ORDER BY sort_order ASC',
        [id],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'canned_job',
        entityId: id,
        action: 'UPDATE_CANNED_JOB',
        before: { code: existing.code, title: existing.title },
        after: { code: updatedRes.rows[0]!.code, title: updatedRes.rows[0]!.title },
        ipAddress: request.ip,
      });

      return {
        ...updatedRes.rows[0]!,
        default_hours: Number(updatedRes.rows[0]!.default_hours),
        lines: linesRes.rows.map((l) => ({
          ...l,
          qty: Number(l.qty),
          billed_hours: Number(l.billed_hours),
          unit_cost_cents: toSafeNumber(l.unit_cost_cents),
          unit_price_cents: toSafeNumber(l.unit_price_cents),
        })),
      };
    });

    return reply.send({ canned_job: cannedJob });
  });

  app.get('/v1/shop/mechanics', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const mechanics = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        user_id: string;
        email: string;
        full_name: string;
        role_code: string;
        is_active: boolean;
        profile_id: string | null;
        display_name: string | null;
        title: string | null;
        bio: string | null;
        years_experience: number | null;
        ase_certifications: unknown;
        specialties: unknown;
        avatar_color: string | null;
        is_public: boolean | null;
        accepting_requests: boolean | null;
        review_count: string;
        avg_overall: string | null;
        avg_communication: string | null;
        avg_transparency: string | null;
        avg_workmanship: string | null;
        avg_timeliness: string | null;
      }>(
        `SELECT u.id AS user_id, u.email, u.full_name, r.code AS role_code, u.is_active,
                mp.id AS profile_id, mp.display_name, mp.title, mp.bio,
                mp.years_experience, mp.ase_certifications, mp.specialties,
                mp.avatar_color, mp.is_public, mp.accepting_requests,
                COALESCE(rev.cnt, 0) AS review_count,
                rev.avg_overall, rev.avg_communication, rev.avg_transparency,
                rev.avg_workmanship, rev.avg_timeliness
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         JOIN roles r ON r.id = usr.role_id
         LEFT JOIN mechanic_profiles mp ON mp.shop_id = usr.shop_id AND mp.user_id = u.id
         LEFT JOIN (
           SELECT tech_user_id, count(*) AS cnt,
                  ROUND(AVG(overall_rating)::numeric, 2) AS avg_overall,
                  ROUND(AVG(communication_rating)::numeric, 2) AS avg_communication,
                  ROUND(AVG(transparency_rating)::numeric, 2) AS avg_transparency,
                  ROUND(AVG(workmanship_rating)::numeric, 2) AS avg_workmanship,
                  ROUND(AVG(timeliness_rating)::numeric, 2) AS avg_timeliness
           FROM customer_reviews
           WHERE is_published = true AND is_verified_ro = true AND tech_user_id IS NOT NULL
           GROUP BY tech_user_id
         ) rev ON rev.tech_user_id = u.id
         WHERE usr.shop_id = $1 AND u.is_active = true
         ORDER BY (mp.id IS NOT NULL) DESC, u.full_name ASC`,
        [session.shopId],
      );
      return res.rows.map((m) => {
        const yearsExp = m.years_experience !== null ? Number(m.years_experience) : 1;
        const aseCerts = Array.isArray(m.ase_certifications) ? m.ase_certifications : [];
        const specialties = Array.isArray(m.specialties) ? m.specialties : [];
        const avatarColor = m.avatar_color ?? '#1D4ED8';
        const isPublic = false;
        const acceptingRequests = false;

        return {
          user_id: m.user_id,
          email: m.email,
          full_name: m.full_name,
          role_code: m.role_code,
          is_active: m.is_active,
          profile: m.profile_id
            ? {
                id: m.profile_id,
                display_name: m.display_name ?? m.full_name,
                title: m.title ?? 'Certified Automotive Technician',
                bio: m.bio,
                years_experience: yearsExp,
                ase_certifications: aseCerts,
                specialties,
                avatar_color: avatarColor,
                is_public: isPublic,
                accepting_requests: acceptingRequests,
              }
            : null,
          rating_summary: {
            avg_overall: m.avg_overall !== null ? Number(m.avg_overall) : null,
            avg_communication: m.avg_communication !== null ? Number(m.avg_communication) : null,
            avg_transparency: m.avg_transparency !== null ? Number(m.avg_transparency) : null,
            avg_workmanship: m.avg_workmanship !== null ? Number(m.avg_workmanship) : null,
            avg_timeliness: m.avg_timeliness !== null ? Number(m.avg_timeliness) : null,
            review_count: Number(m.review_count ?? '0'),
          },
          display_name: m.display_name,
          title: m.title,
          bio: m.bio,
          years_experience: yearsExp,
          ase_certifications: aseCerts,
          specialties,
          avatar_color: avatarColor,
          is_public: isPublic,
          accepting_requests: acceptingRequests,
          review_count: Number(m.review_count ?? '0'),
          avg_overall: m.avg_overall !== null ? Number(m.avg_overall) : null,
        };
      });
    });

    return reply.send({ mechanics });
  });

  app.patch('/v1/shop/mechanics/:userId', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const { userId } = request.params as { userId: string };
    const body = UpsertMechanicProfileBodySchema.parse(request.body ?? {});

    const mechanic = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const memberRes = await client.query<{
        user_id: string;
        full_name: string;
        role_code: string;
        is_active: boolean;
      }>(
        `SELECT usr.user_id, u.full_name, r.code AS role_code, u.is_active
         FROM user_shop_roles usr
         JOIN users u ON u.id = usr.user_id
         JOIN roles r ON r.id = usr.role_id
         WHERE usr.shop_id = $1 AND usr.user_id = $2 AND u.is_active = true
         LIMIT 1`,
        [session.shopId, userId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new ApiError(404, 'TEAM_MEMBER_NOT_FOUND', 'Team member not found in active shop');
      }

      const ENFORCED_IS_PUBLIC = false;
      const ENFORCED_ACCEPTING_REQUESTS = false;

      const upsertRes = await client.query(
        `INSERT INTO mechanic_profiles (
           shop_id, user_id, display_name, title, bio, years_experience,
           ase_certifications, specialties, avatar_color, is_public, accepting_requests
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7::jsonb, $8::jsonb, $9, $10, $11
         )
         ON CONFLICT (shop_id, user_id) DO UPDATE SET
           display_name = EXCLUDED.display_name,
           title = EXCLUDED.title,
           bio = EXCLUDED.bio,
           years_experience = EXCLUDED.years_experience,
           ase_certifications = EXCLUDED.ase_certifications,
           specialties = EXCLUDED.specialties,
           avatar_color = EXCLUDED.avatar_color,
           is_public = EXCLUDED.is_public,
           accepting_requests = EXCLUDED.accepting_requests,
           updated_at = now()
         RETURNING *`,
        [
          session.shopId,
          userId,
          body.display_name,
          body.title,
          body.bio ?? null,
          body.years_experience,
          JSON.stringify(body.ase_certifications),
          JSON.stringify(body.specialties),
          body.avatar_color ?? '#1D4ED8',
          ENFORCED_IS_PUBLIC,
          ENFORCED_ACCEPTING_REQUESTS,
        ],
      );
      const mp = upsertRes.rows[0]!;

      const aggRes = await client.query<{
        review_count: string;
        avg_overall: string | null;
        avg_communication: string | null;
        avg_transparency: string | null;
        avg_workmanship: string | null;
        avg_timeliness: string | null;
      }>(
        `SELECT count(*) AS review_count,
                ROUND(AVG(overall_rating)::numeric, 2) AS avg_overall,
                ROUND(AVG(communication_rating)::numeric, 2) AS avg_communication,
                ROUND(AVG(transparency_rating)::numeric, 2) AS avg_transparency,
                ROUND(AVG(workmanship_rating)::numeric, 2) AS avg_workmanship,
                ROUND(AVG(timeliness_rating)::numeric, 2) AS avg_timeliness
         FROM customer_reviews
         WHERE is_published = true AND is_verified_ro = true AND tech_user_id = $1`,
        [userId],
      );
      const agg = aggRes.rows[0];

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'mechanic_profile',
        entityId: mp.id as string,
        action: 'UPSERT_MECHANIC_PROFILE',
        after: {
          user_id: userId,
          display_name: body.display_name,
          is_public: ENFORCED_IS_PUBLIC,
          accepting_requests: ENFORCED_ACCEPTING_REQUESTS,
        },
        ipAddress: request.ip,
      });

      const yearsExp = Number(mp.years_experience);
      return {
        ...mp,
        user_id: member.user_id,
        full_name: member.full_name,
        role_code: member.role_code,
        is_active: member.is_active,
        years_experience: yearsExp,
        profile: {
          id: mp.id,
          display_name: mp.display_name,
          title: mp.title,
          bio: mp.bio,
          years_experience: yearsExp,
          ase_certifications: Array.isArray(mp.ase_certifications) ? mp.ase_certifications : [],
          specialties: Array.isArray(mp.specialties) ? mp.specialties : [],
          avatar_color: mp.avatar_color,
          is_public: Boolean(mp.is_public),
          accepting_requests: Boolean(mp.accepting_requests),
        },
        rating_summary: {
          avg_overall: agg?.avg_overall ? Number(agg.avg_overall) : null,
          avg_communication: agg?.avg_communication ? Number(agg.avg_communication) : null,
          avg_transparency: agg?.avg_transparency ? Number(agg.avg_transparency) : null,
          avg_workmanship: agg?.avg_workmanship ? Number(agg.avg_workmanship) : null,
          avg_timeliness: agg?.avg_timeliness ? Number(agg.avg_timeliness) : null,
          review_count: Number(agg?.review_count ?? '0'),
        },
      };
    });

    return reply.send({ mechanic });
  });

  app.get('/v1/shop/reviews', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const revRes = await client.query(
        `SELECT cr.*, mp.display_name AS tech_display_name, ro.ro_number
         FROM customer_reviews cr
         LEFT JOIN mechanic_profiles mp ON mp.shop_id = cr.shop_id AND mp.user_id = cr.tech_user_id
         LEFT JOIN repair_orders ro ON ro.id = cr.ro_id
         ORDER BY cr.created_at DESC
         LIMIT 100`,
      );
      const aggRes = await client.query<{
        total_reviews: string;
        overall_avg: string | null;
        comm_avg: string | null;
        trans_avg: string | null;
        work_avg: string | null;
        time_avg: string | null;
      }>(
        `SELECT count(*) AS total_reviews,
                ROUND(AVG(overall_rating)::numeric, 2) AS overall_avg,
                ROUND(AVG(communication_rating)::numeric, 2) AS comm_avg,
                ROUND(AVG(transparency_rating)::numeric, 2) AS trans_avg,
                ROUND(AVG(workmanship_rating)::numeric, 2) AS work_avg,
                ROUND(AVG(timeliness_rating)::numeric, 2) AS time_avg
         FROM customer_reviews
         WHERE is_published = true AND is_verified_ro = true`,
      );
      const agg = aggRes.rows[0];
      return {
        breakdown: {
          overall_avg: agg?.overall_avg ? Number(agg.overall_avg) : null,
          communication_avg: agg?.comm_avg ? Number(agg.comm_avg) : null,
          transparency_avg: agg?.trans_avg ? Number(agg.trans_avg) : null,
          workmanship_avg: agg?.work_avg ? Number(agg.work_avg) : null,
          timeliness_avg: agg?.time_avg ? Number(agg.time_avg) : null,
          total_reviews: Number(agg?.total_reviews ?? '0'),
        },
        reviews: revRes.rows.map((r) => ({
          ...r,
          overall_rating: Number(r.overall_rating),
          communication_rating: Number(r.communication_rating),
          transparency_rating: Number(r.transparency_rating),
          workmanship_rating: Number(r.workmanship_rating),
          timeliness_rating: Number(r.timeliness_rating),
          shop_responded_at: r.shop_responded_at
            ? new Date(r.shop_responded_at as string).toISOString()
            : null,
          created_at: new Date(r.created_at as string).toISOString(),
        })),
      };
    });

    return reply.send(data);
  });

  app.patch('/v1/shop/reviews/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.settings_edit');
    const { id } = request.params as { id: string };
    const body = ModerateCustomerReviewBodySchema.parse(request.body ?? {});

    const review = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query(
        'SELECT * FROM customer_reviews WHERE id = $1 FOR UPDATE',
        [id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new ApiError(404, 'REVIEW_NOT_FOUND', 'Customer review not found');
      }

      const updRes = await client.query(
        `UPDATE customer_reviews
         SET shop_response_text = CASE WHEN $1::boolean THEN $2 ELSE shop_response_text END,
             shop_responded_at = CASE WHEN $1::boolean AND $2 IS NOT NULL THEN now()
                                      WHEN $1::boolean AND $2 IS NULL THEN NULL
                                      ELSE shop_responded_at END,
             is_published = COALESCE($3, is_published)
         WHERE id = $4
         RETURNING *`,
        [
          body.shop_response_text !== undefined,
          body.shop_response_text ?? null,
          body.is_published ?? null,
          id,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'customer_review',
        entityId: id,
        action: 'MODERATE_CUSTOMER_REVIEW',
        before: {
          shop_response_text: existing.shop_response_text,
          is_published: existing.is_published,
        },
        after: {
          shop_response_text: updRes.rows[0]!.shop_response_text,
          is_published: updRes.rows[0]!.is_published,
        },
        ipAddress: request.ip,
      });

      const r = updRes.rows[0]!;
      return {
        ...r,
        overall_rating: Number(r.overall_rating),
        communication_rating: Number(r.communication_rating),
        transparency_rating: Number(r.transparency_rating),
        workmanship_rating: Number(r.workmanship_rating),
        timeliness_rating: Number(r.timeliness_rating),
        shop_responded_at: r.shop_responded_at
          ? new Date(r.shop_responded_at as string).toISOString()
          : null,
        created_at: new Date(r.created_at as string).toISOString(),
      };
    });

    return reply.send({ review });
  });

  app.delete('/v1/canned-jobs/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, ['shop.settings_edit', 'ro.estimate_write']);
    const { id } = request.params as { id: string };

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query('SELECT * FROM canned_jobs WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      if (!existingRes.rows[0]) {
        throw new ApiError(404, 'CANNED_JOB_NOT_FOUND', 'Canned job not found');
      }

      await client.query('UPDATE canned_jobs SET is_active = false WHERE id = $1', [id]);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'canned_job',
        entityId: id,
        action: 'ARCHIVE_CANNED_JOB',
        before: { is_active: true },
        after: { is_active: false },
        ipAddress: request.ip,
      });
    });

    return reply.send({ ok: true, id });
  });
}
