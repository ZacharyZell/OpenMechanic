import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  decryptTenantSecret,
  EncryptedSecretEnvelopeSchema,
  encryptTenantSecret,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { resolveValidatedPlateEndpoint, type PlateDnsLookupFn } from '../plate-service.js';

export const INTEGRATION_PROVIDERS = [
  'twilio',
  'stripe',
  'partstech',
  'worldpac',
  'nexpart',
  'carfax',
  'smtp',
  'motor_daas',
  'autodata',
  'haynespro',
  'quickbooks',
  'plate_to_vin',
] as const;

export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const IntegrationProviderSchema = z.enum(INTEGRATION_PROVIDERS);

const PutIntegrationBodySchema = z.object({
  account_label: z.string().trim().max(120).nullable().optional(),
  is_active: z.boolean().optional().default(true),
  config: z.record(z.string(), z.string()).optional(),
  credentials: z.record(z.string(), z.string()).optional(),
  // Optional flat credential convenience fields
  account_sid: z.string().trim().optional(),
  auth_token: z.string().trim().optional(),
  from_number: z.string().trim().optional(),
  secret_key: z.string().trim().optional(),
  publishable_key: z.string().trim().optional(),
  webhook_secret: z.string().trim().optional(),
  api_key: z.string().trim().optional(),
  username: z.string().trim().optional(),
  password: z.string().trim().optional(),
  account_number: z.string().trim().optional(),
  host: z.string().trim().optional(),
  port: z.string().trim().optional(),
  from_email: z.string().trim().optional(),
  from_name: z.string().trim().optional(),
  secure: z.string().trim().optional(),
  partner_key: z.string().trim().optional(),
  partner_id: z.string().trim().optional(),
  client_id: z.string().trim().optional(),
  client_secret: z.string().trim().optional(),
  distributor_id: z.string().trim().optional(),
  api_token: z.string().trim().optional(),
  seller_id: z.string().trim().optional(),
  realm_id: z.string().trim().optional(),
  refresh_token: z.string().trim().optional(),
  access_token: z.string().trim().optional(),
  environment: z.string().trim().optional(),
  terminal_location_id: z.string().trim().optional(),
  vendor_driver: z.string().trim().optional(),
  base_url: z.string().trim().optional(),
  api_secret: z.string().trim().optional(),
});

export function maskSecretValue(value: string | undefined | null): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) return 'Configured';
  if (trimmed.length <= 4) return '****';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function extractNormalizedCredentials(
  body: z.infer<typeof PutIntegrationBodySchema>,
): Record<string, string> {
  const creds: Record<string, string> = {};
  for (const bag of [body.config, body.credentials]) {
    if (bag) {
      for (const [k, v] of Object.entries(bag)) {
        if (v.trim()) creds[k] = v.trim();
      }
    }
  }
  const flatKeys = [
    'account_sid',
    'auth_token',
    'from_number',
    'secret_key',
    'publishable_key',
    'webhook_secret',
    'api_key',
    'username',
    'password',
    'account_number',
    'host',
    'port',
    'from_email',
    'from_name',
    'secure',
    'partner_key',
    'partner_id',
    'client_id',
    'client_secret',
    'distributor_id',
    'api_token',
    'seller_id',
    'realm_id',
    'refresh_token',
    'access_token',
    'environment',
    'terminal_location_id',
    'vendor_driver',
    'base_url',
    'api_secret',
  ] as const;
  for (const k of flatKeys) {
    const val = body[k];
    if (val && val.trim()) {
      creds[k] = val.trim();
    }
  }
  return creds;
}

function buildMaskedPreview(
  provider: IntegrationProvider,
  creds: Record<string, string>,
): string {
  if (provider === 'twilio') {
    const sid = creds['account_sid'];
    const from = creds['from_number'];
    const parts = [sid ? maskSecretValue(sid) : null, from || null].filter(Boolean);
    return parts.join(' • ') || maskSecretValue(creds['auth_token']);
  }
  if (provider === 'stripe') {
    const pk = creds['publishable_key'];
    const sk = creds['secret_key'];
    return maskSecretValue(sk || pk || creds['webhook_secret']);
  }
  if (provider === 'smtp') {
    const host = creds['host'];
    const fromEmail = creds['from_email'] || creds['username'];
    const parts = [host || null, fromEmail || null].filter(Boolean);
    return parts.join(' • ') || maskSecretValue(creds['password']);
  }
  if (provider === 'quickbooks') {
    const realmId = creds['realm_id'] || creds['realmId'];
    const clientId = creds['client_id'] || creds['clientId'];
    const envLabel = creds['environment'] || 'production';
    const parts = [
      realmId ? `Realm ${maskSecretValue(realmId)}` : clientId ? `Client ${maskSecretValue(clientId)}` : null,
      envLabel,
    ].filter(Boolean);
    return parts.join(' • ') || 'Configured';
  }
  if (provider === 'motor_daas' || provider === 'autodata' || provider === 'haynespro') {
    const key = creds['api_key'] || creds['client_id'];
    const partner = creds['partner_id'] || creds['distributor_id'];
    const parts = [key ? maskSecretValue(key) : null, partner ? maskSecretValue(partner) : null].filter(Boolean);
    return parts.join(' • ') || 'Configured';
  }
  if (provider === 'plate_to_vin') {
    const driver = creds['vendor_driver'] || 'carfax';
    const key = creds['api_key'] || creds['api_token'] || creds['partner_key'];
    const parts = [driver, key ? maskSecretValue(key) : 'Configured'];
    return parts.join(' • ');
  }
  return maskSecretValue(
    creds['api_key'] || creds['api_token'] || creds['account_number'] || creds['username'],
  );
}

export async function loadDecryptedIntegrationCredentials(
  client: import('pg').PoolClient,
  ctx: AppContext,
  shopId: string,
  provider: IntegrationProvider,
): Promise<Record<string, string> | null> {
  const res = await client.query<{
    encrypted_config_jsonb: unknown;
    is_active: boolean;
  }>(
    `SELECT encrypted_config_jsonb, is_active
     FROM shop_integrations
     WHERE shop_id = $1 AND provider = $2 AND is_active = true`,
    [shopId, provider],
  );
  const row = res.rows[0];
  if (!row || !row.encrypted_config_jsonb) return null;

  const envelope = EncryptedSecretEnvelopeSchema.parse(row.encrypted_config_jsonb);
  const plaintext = decryptTenantSecret(envelope, {
    keyring: ctx.config.keyring,
    shopId,
    entityId: 'shop',
  });
  return JSON.parse(plaintext) as Record<string, string>;
}

export interface IntegrationRouteOptions {
  plateDnsLookupFn?: PlateDnsLookupFn;
}

export function registerIntegrationRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  options: IntegrationRouteOptions = {},
): void {
  app.get('/v1/shop/integrations', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const rows = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT id, shop_id, provider, encryption_key_id, masked_preview,
                account_label, is_active, last_verified_at, created_at, updated_at
         FROM shop_integrations
         ORDER BY provider ASC`,
      );
      return res.rows;
    });

    return reply.send({ integrations: rows });
  });

  app.put('/v1/shop/integrations/:provider', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.integrations_manage');

    const rawProvider = String((request.params as { provider: string }).provider ?? '').toLowerCase();
    const parsedProvider = IntegrationProviderSchema.safeParse(rawProvider);
    if (!parsedProvider.success) {
      throw new ApiError(400, 'INVALID_PROVIDER', `Unsupported integration provider: ${rawProvider}`);
    }
    const provider = parsedProvider.data;

    const body = PutIntegrationBodySchema.parse(request.body ?? {});
    const incomingCreds = extractNormalizedCredentials(body);
    if (Object.keys(incomingCreds).length === 0) {
      throw new ApiError(400, 'CREDENTIALS_REQUIRED', 'At least one credential field is required');
    }

    if (provider === 'plate_to_vin') {
      await resolveValidatedPlateEndpoint(
        incomingCreds['vendor_driver'],
        incomingCreds['base_url'],
        { dnsLookupFn: options.plateDnsLookupFn },
      );
    }

    const saved = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let mergedCreds = { ...incomingCreds };
      if (provider === 'quickbooks') {
        const existingRes = await client.query<{ encrypted_config_jsonb: unknown }>(
          `SELECT encrypted_config_jsonb
           FROM shop_integrations
           WHERE shop_id = $1 AND provider = 'quickbooks'`,
          [session.shopId],
        );
        const rawEnv = existingRes.rows[0]?.encrypted_config_jsonb;
        if (rawEnv) {
          try {
            const parsedEnv = EncryptedSecretEnvelopeSchema.parse(rawEnv);
            const existingPlain = JSON.parse(
              decryptTenantSecret(parsedEnv, {
                keyring: ctx.config.keyring,
                shopId: session.shopId,
                entityId: 'shop',
              }),
            ) as Record<string, string>;
            mergedCreds = { ...existingPlain, ...incomingCreds };
          } catch {
            mergedCreds = { ...incomingCreds };
          }
        }
      }

      const envelope = encryptTenantSecret(JSON.stringify(mergedCreds), {
        keyring: ctx.config.keyring,
        shopId: session.shopId,
        entityId: 'shop',
      });
      const maskedPreview = buildMaskedPreview(provider, mergedCreds);

      const res = await client.query(
        `INSERT INTO shop_integrations (
           shop_id, provider, encrypted_config_jsonb, encryption_key_id,
           masked_preview, account_label, is_active, last_verified_at, updated_at
         ) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, now(), now())
         ON CONFLICT (shop_id, provider) DO UPDATE SET
           encrypted_config_jsonb = EXCLUDED.encrypted_config_jsonb,
           encryption_key_id = EXCLUDED.encryption_key_id,
           masked_preview = EXCLUDED.masked_preview,
           account_label = EXCLUDED.account_label,
           is_active = EXCLUDED.is_active,
           last_verified_at = now(),
           updated_at = now()
         RETURNING id, shop_id, provider, encryption_key_id, masked_preview,
                   account_label, is_active, last_verified_at, created_at, updated_at`,
        [
          session.shopId,
          provider,
          JSON.stringify(envelope),
          envelope.encryption_key_id,
          maskedPreview,
          body.account_label ?? null,
          body.is_active,
        ],
      );

      const row = res.rows[0]!;
      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_integration',
        entityId: row.id as string,
        action: 'UPSERT_SHOP_INTEGRATION',
        after: {
          provider,
          account_label: row.account_label,
          masked_preview: row.masked_preview,
          encryption_key_id: row.encryption_key_id,
          is_active: row.is_active,
        },
        ipAddress: request.ip,
      });

      return row;
    });

    return reply.send({ integration: saved });
  });

  app.delete('/v1/shop/integrations/:provider', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.integrations_manage');

    const rawProvider = String((request.params as { provider: string }).provider ?? '').toLowerCase();
    const parsedProvider = IntegrationProviderSchema.safeParse(rawProvider);
    if (!parsedProvider.success) {
      throw new ApiError(400, 'INVALID_PROVIDER', `Unsupported integration provider: ${rawProvider}`);
    }
    const provider = parsedProvider.data;

    await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const del = await client.query<{ id: string; masked_preview: string | null }>(
        `DELETE FROM shop_integrations
         WHERE provider = $1
         RETURNING id, masked_preview`,
        [provider],
      );
      if (!del.rows[0]) {
        throw new ApiError(404, 'INTEGRATION_NOT_FOUND', `Integration ${provider} is not configured`);
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_integration',
        entityId: del.rows[0].id,
        action: 'DELETE_SHOP_INTEGRATION',
        before: { provider, masked_preview: del.rows[0].masked_preview },
        ipAddress: request.ip,
      });
    });

    return reply.send({ ok: true, provider });
  });
}
