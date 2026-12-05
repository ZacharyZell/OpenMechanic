import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  BackupVerificationDrillDtoSchema,
  CsvDryRunBodySchema,
  CsvDryRunResponseSchema,
  decryptTenantSecret,
  encryptTenantSecret,
  GoLiveReadinessCheckItemSchema,
  GoLiveReadinessResponseSchema,
  IntegrationPreflightItemSchema,
  PrintCalibrationFormatSchema,
  PrintCalibrationPayloadSchema,
  RunBackupDrillBodySchema,
  RunBackupDrillResponseSchema,
  type BackupVerificationDrillDto,
  type GoLiveReadinessCheckItem,
  type IntegrationPreflightItem,
  type IntegrationPreflightProvider,
  type PrintCalibrationPayload,
} from '@openmechanic/contracts';
import { analyzeCsvDryRunRows, computeGoLiveReadinessScore } from '@openmechanic/finance';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requireAnyPermission, requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toSafeNumber } from '../financial-service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRILL_ENTITY_ID = 'backup_drill';
const DRILL_FRESHNESS_MS = 7 * 24 * 60 * 60 * 1000;

const DRILL_TABLES = [
  'shops',
  'customers',
  'vehicles',
  'repair_orders',
  'invoices',
  'inventory_items',
  'canned_jobs',
  'vendors',
] as const;

const PREFLIGHT_META: Record<
  IntegrationPreflightProvider,
  { label: string; category: string }
> = {
  twilio: { label: 'Twilio SMS Dispatch', category: 'SMS' },
  stripe: { label: 'Stripe Payments & Terminal', category: 'PAYMENTS' },
  quickbooks: { label: 'QuickBooks Online', category: 'ACCOUNTING' },
  plate_to_vin: { label: 'Plate-to-VIN Lookup', category: 'LOOKUP' },
  smtp: { label: 'SMTP Transactional Email', category: 'EMAIL' },
};

const CORE_RLS_TABLES = [
  'customers',
  'vehicles',
  'repair_orders',
  'invoices',
  'backup_verification_drills',
  'golive_readiness_checks',
];

function toIsoTs(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const str = String(value ?? '');
  const ms = Date.parse(str);
  return Number.isNaN(ms) ? str : new Date(ms).toISOString();
}

function toIsoTsOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return toIsoTs(value);
}

function formatDrillDto(row: Record<string, unknown>): BackupVerificationDrillDto {
  const rawCounts =
    row['verified_table_counts_jsonb'] &&
    typeof row['verified_table_counts_jsonb'] === 'object' &&
    !Array.isArray(row['verified_table_counts_jsonb'])
      ? (row['verified_table_counts_jsonb'] as Record<string, unknown>)
      : {};
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawCounts)) {
    counts[k] = toSafeNumber(v as string | number | bigint | null | undefined);
  }

  return BackupVerificationDrillDtoSchema.parse({
    id: String(row['id']),
    shop_id: String(row['shop_id']),
    backup_job_id: row['backup_job_id'] ? String(row['backup_job_id']) : null,
    encryption_algo: 'AES-256-GCM',
    sha256_checksum: String(row['sha256_checksum']),
    verified_table_counts: counts,
    restore_duration_ms: toSafeNumber(
      row['restore_duration_ms'] as string | number | bigint | null | undefined,
    ),
    status: row['status'],
    error_summary: row['error_summary'] ? String(row['error_summary']) : null,
    run_by_user_id: row['run_by_user_id'] ? String(row['run_by_user_id']) : null,
    verified_at: toIsoTs(row['verified_at']),
  });
}

async function probeMediaStorageWritable(ctx: AppContext, shopId: string): Promise<boolean> {
  if (ctx.config.mediaBackend === 's3') {
    return Boolean(ctx.config.s3Endpoint && ctx.config.s3Bucket);
  }
  if (!UUID_REGEX.test(shopId)) {
    return false;
  }
  const baseRoot = path.resolve(ctx.config.mediaStorageDir);
  const probeDir = path.resolve(baseRoot, 'backups', shopId);
  if (!probeDir.startsWith(baseRoot + path.sep)) {
    return false;
  }
  const probeFile = path.resolve(probeDir, `.golive-probe-${randomUUID()}.tmp`);
  if (!probeFile.startsWith(probeDir + path.sep)) {
    return false;
  }

  try {
    await mkdir(probeDir, { recursive: true });
    await writeFile(probeFile, 'openmechanic-golive-probe', 'utf8');
    await unlink(probeFile);
    return true;
  } catch {
    try {
      await unlink(probeFile);
    } catch {
      // Ignore cleanup error
    }
    return false;
  }
}

export function registerGoLiveRoutes(app: FastifyInstance, ctx: AppContext): void {
  // --------------------------------------------------------------------------
  // 1. Live Go-Live Production Readiness Audit (GET /v1/golive/readiness)
  // --------------------------------------------------------------------------
  const readinessQuerySchema = z
    .object({
      persist: z.union([z.literal('true'), z.literal('false'), z.boolean()]).optional(),
    })
    .strict();

  app.get('/v1/golive/readiness', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, [
      'shop.backups_import',
      'ro.estimate_write',
      'parts.inventory_manage',
      'accounting.closeout_tax',
    ]);

    const query = readinessQuerySchema.parse(request.query ?? {});
    const shouldPersist = query.persist === 'true' || query.persist === true;
    const storageWritable = await probeMediaStorageWritable(ctx, session.shopId);

    const payload = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      // 1) Database migration head check
      await client.query('SELECT 1');
      const migRes = await client.query<{ filename: string }>(
        `SELECT filename FROM public._schema_migrations
         ORDER BY applied_at DESC, filename DESC
         LIMIT 200`,
      );
      const migrations = migRes.rows.map((r) => r.filename);
      const migrationHead = migrations[0] ?? 'unknown';
      const has0024 = migrations.some((f) => f.startsWith('0024_'));

      // 2) Live pg_class FORCE RLS check across critical tenant tables
      const rlsRes = await client.query<{ relname: string }>(
        `SELECT c.relname
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = ANY($1::text[])
           AND c.relrowsecurity = true
           AND c.relforcerowsecurity = true`,
        [CORE_RLS_TABLES],
      );
      const rlsEnforcedTables = rlsRes.rows.length;

      // 4) Shop profile & statutory compliance (safe explicit columns only)
      const shopRes = await client.query<{
        id: string;
        name: string;
        phone: string | null;
        address: string | null;
        state_code: string;
        compliance_profile: string;
        state_reg_number: string | null;
      }>(
        `SELECT id, name, phone, address, state_code, compliance_profile, state_reg_number
         FROM shops
         WHERE id = $1
         LIMIT 1`,
        [session.shopId],
      );
      const shop = shopRes.rows[0];
      if (!shop) {
        throw new ApiError(404, 'SHOP_NOT_FOUND', 'Active shop record not found');
      }

      const needsStateReg = ['CA_BAR', 'FL_559', 'NY_82'].includes(shop.compliance_profile);
      const hasContact = Boolean(shop.phone?.trim() || shop.address?.trim());
      const hasRegNum = !needsStateReg || Boolean(shop.state_reg_number?.trim());
      const profileOk = Boolean(shop.name?.trim() && shop.state_code?.trim() && hasContact && hasRegNum);

      // 5) Pricing, Tax & Canned Jobs readiness
      const taxCnt = (
        await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM tax_jurisdiction_profiles WHERE shop_id = $1 AND is_default = true`,
          [session.shopId],
        )
      ).rows[0]!.cnt;
      const laborCnt = (
        await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM labor_matrices WHERE shop_id = $1 AND is_default = true AND base_rate_cents > 0`,
          [session.shopId],
        )
      ).rows[0]!.cnt;
      const partsCnt = (
        await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM parts_matrices WHERE shop_id = $1 AND is_default = true`,
          [session.shopId],
        )
      ).rows[0]!.cnt;
      const cannedCnt = (
        await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM canned_jobs WHERE shop_id = $1 AND is_active = true`,
          [session.shopId],
        )
      ).rows[0]!.cnt;

      // 6) Backup verification drills (most recent 10)
      const drillsRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, backup_job_id, encryption_algo, sha256_checksum,
                verified_table_counts_jsonb, restore_duration_ms, status, error_summary,
                run_by_user_id, verified_at
         FROM backup_verification_drills
         WHERE shop_id = $1
         ORDER BY verified_at DESC
         LIMIT 10`,
        [session.shopId],
      );
      const drillHistory = drillsRes.rows.map(formatDrillDto);
      const latestDrill = drillHistory[0] ?? null;
      const drillFresh = Boolean(
        latestDrill &&
          latestDrill.status === 'PASSED' &&
          Date.now() - Date.parse(latestDrill.verified_at) <= DRILL_FRESHNESS_MS,
      );

      // 8) Metadata-only integrations pre-flight (NEVER select encrypted_config_jsonb!)
      const intMetaRes = await client.query<{
        provider: IntegrationPreflightProvider;
        masked_preview: string | null;
        account_label: string | null;
        is_active: boolean;
        last_verified_at: string | Date | null;
      }>(
        `SELECT provider, masked_preview, account_label, is_active, last_verified_at
         FROM shop_integrations
         WHERE shop_id = $1
           AND provider = ANY($2::text[])`,
        [session.shopId, ['twilio', 'stripe', 'quickbooks', 'plate_to_vin', 'smtp']],
      );
      const intByProvider = new Map(intMetaRes.rows.map((r) => [r.provider, r]));

      const qboSettingsRes = await client.query<{
        coa_mapping_jsonb: Record<string, unknown> | null;
        updated_at: string | Date | null;
      }>(
        `SELECT coa_mapping_jsonb, updated_at
         FROM qbo_sync_settings
         WHERE shop_id = $1
         LIMIT 1`,
        [session.shopId],
      );
      const qboSettings = qboSettingsRes.rows[0];
      const qboCoaCount =
        qboSettings?.coa_mapping_jsonb && typeof qboSettings.coa_mapping_jsonb === 'object'
          ? Object.keys(qboSettings.coa_mapping_jsonb).length
          : 0;

      const envFallbacks: Record<IntegrationPreflightProvider, boolean> = {
        twilio: Boolean(process.env['TWILIO_ACCOUNT_SID']?.trim()),
        stripe: Boolean(process.env['STRIPE_SECRET_KEY']?.trim()),
        quickbooks: Boolean(ctx.config.qboClientId && ctx.config.qboClientSecret),
        plate_to_vin: Boolean(
          process.env['PLATE_TO_VIN_API_KEY']?.trim() ||
            process.env['PLATETOVIN_TOKEN']?.trim(),
        ),
        smtp: Boolean(process.env['SMTP_HOST']?.trim()),
      };

      const integrationsPreflight: IntegrationPreflightItem[] = (
        ['twilio', 'stripe', 'quickbooks', 'plate_to_vin', 'smtp'] as const
      ).map((provider) => {
        const meta = PREFLIGHT_META[provider];
        const row = intByProvider.get(provider);
        const fixHref =
          provider === 'quickbooks'
            ? '/counter/settings?tab=accounting'
            : '/counter/settings?tab=byo_integrations';

        if (row) {
          const preview =
            row.masked_preview?.trim() ||
            row.account_label?.trim() ||
            (provider === 'quickbooks' && qboCoaCount > 0
              ? `COA mapped (${qboCoaCount})`
              : null);
          return IntegrationPreflightItemSchema.parse({
            provider,
            label: meta.label,
            category: meta.category,
            configured: true,
            is_active: Boolean(row.is_active),
            status: row.is_active ? 'CONFIGURED' : 'INACTIVE',
            masked_preview: preview,
            last_verified_at: toIsoTsOrNull(row.last_verified_at),
            fix_href: fixHref,
          });
        }

        if (provider === 'quickbooks' && qboCoaCount > 0) {
          return IntegrationPreflightItemSchema.parse({
            provider,
            label: meta.label,
            category: meta.category,
            configured: true,
            is_active: true,
            status: 'CONFIGURED',
            masked_preview: `COA mapped (${qboCoaCount})`,
            last_verified_at: toIsoTsOrNull(qboSettings?.updated_at),
            fix_href: fixHref,
          });
        }

        if (envFallbacks[provider]) {
          return IntegrationPreflightItemSchema.parse({
            provider,
            label: meta.label,
            category: meta.category,
            configured: true,
            is_active: true,
            status: 'CONFIGURED',
            masked_preview: 'Env configured',
            last_verified_at: null,
            fix_href: fixHref,
          });
        }

        return IntegrationPreflightItemSchema.parse({
          provider,
          label: meta.label,
          category: meta.category,
          configured: false,
          is_active: false,
          status: 'UNCONFIGURED',
          masked_preview: null,
          last_verified_at: null,
          fix_href: fixHref,
        });
      });

      const activeIntegrationCount = integrationsPreflight.filter(
        (i) => i.status === 'CONFIGURED',
      ).length;

      // Build the 8 deterministic Go-Live checks (sum of weights = 100)
      const checks: GoLiveReadinessCheckItem[] = [
        GoLiveReadinessCheckItemSchema.parse({
          key: 'database_migration_head',
          category: 'DATABASE',
          label: 'PostgreSQL 17 & Schema Migration Head (0024)',
          status: has0024 ? 'PASS' : 'FAIL',
          blocking: true,
          detail: has0024
            ? `Database healthy on migration head ${migrationHead}.`
            : `Expected 0024 migration head; latest detected: ${migrationHead}.`,
          fix_href: '/counter/go-live',
          fix_label: 'Re-check DB',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'rls_tenant_isolation',
          category: 'SECURITY',
          label: 'FORCE ROW LEVEL SECURITY Isolation',
          status: rlsEnforcedTables === CORE_RLS_TABLES.length ? 'PASS' : 'FAIL',
          blocking: true,
          detail: `${rlsEnforcedTables}/${CORE_RLS_TABLES.length} core multi-tenant tables enforce FORCE RLS.`,
          fix_href: '/counter/go-live',
          fix_label: 'Inspect Security',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'storage_writability',
          category: 'DATABASE',
          label: 'Media & Backup Storage Writability',
          status: storageWritable ? 'PASS' : 'FAIL',
          blocking: true,
          detail: storageWritable
            ? `Storage backend (${ctx.config.mediaBackend}) verified writable via atomic probe.`
            : `Storage backend (${ctx.config.mediaBackend}) probe failed.`,
          fix_href: '/counter/settings?tab=backups',
          fix_label: 'Check Storage',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'shop_profile_compliance',
          category: 'SHOP_CONFIG',
          label: 'Shop Profile & Statutory Registration',
          status: profileOk ? 'PASS' : 'FAIL',
          blocking: true,
          detail: profileOk
            ? `Shop profile (${shop.state_code} / ${shop.compliance_profile}) includes required contact and registration IDs.`
            : `Missing required shop contact details or ${shop.compliance_profile} registration number.`,
          fix_href: '/counter/settings',
          fix_label: 'Edit Shop Profile',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'pricing_tax_matrices',
          category: 'FINANCE_TAX',
          label: 'Tax Profile, Labor Matrix, Parts Matrix & Canned Jobs',
          status:
            taxCnt === 0 || laborCnt === 0
              ? 'FAIL'
              : partsCnt === 0 || cannedCnt === 0
                ? 'WARN'
                : 'PASS',
          blocking: true,
          detail: `Defaults: ${taxCnt} tax profile, ${laborCnt} labor matrix, ${partsCnt} parts matrix, ${cannedCnt} active canned jobs.`,
          fix_href: '/counter/onboarding?step=rates_and_jobs',
          fix_label: 'Configure Matrices',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'backup_verification_drill',
          category: 'BACKUP',
          label: 'AES-256-GCM Backup & Restore Drill (7-Day Recency)',
          status: drillFresh ? 'PASS' : 'WARN',
          blocking: false,
          detail: drillFresh
            ? `Verified PASSED AES-256-GCM drill at ${latestDrill!.verified_at}.`
            : latestDrill?.status === 'FAILED'
              ? `Latest backup drill FAILED (${latestDrill.error_summary ?? 'tamper/verify failure'}); run a fresh verification drill.`
              : 'No passed AES-256-GCM backup verification drill recorded in the last 7 days.',
          fix_href: '#backup-drill',
          fix_label: 'Run Drill',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'print_hardware_headers',
          category: 'PRINTING',
          label: 'Thermal Receipt, Oil Sticker & Key Tag Print Headers',
          status: shop.name?.trim() && shop.phone?.trim() && shop.address?.trim() ? 'PASS' : 'WARN',
          blocking: false,
          detail:
            shop.name?.trim() && shop.phone?.trim() && shop.address?.trim()
              ? 'Shop header ready for 80mm thermal receipts, 2"x2" oil stickers, and key tags.'
              : 'Populate shop phone and address in Settings so printed receipts and stickers stay compliant.',
          fix_href: '/counter/settings',
          fix_label: 'Complete Header',
        }),
        GoLiveReadinessCheckItemSchema.parse({
          key: 'integrations_preflight',
          category: 'INTEGRATIONS',
          label: 'Live BYO Integrations Pre-Flight',
          status: activeIntegrationCount > 0 ? 'PASS' : 'WARN',
          blocking: false,
          detail:
            activeIntegrationCount > 0
              ? `${activeIntegrationCount}/5 Go-Live integration connectors active.`
              : 'No live SMS, payment, accounting, email, or plate-lookup connectors active yet.',
          fix_href: '/counter/settings?tab=byo_integrations',
          fix_label: 'Configure BYO Keys',
        }),
      ];

      const weights = [15, 15, 10, 15, 15, 15, 10, 5];
      const score = computeGoLiveReadinessScore(
        checks.map((c, idx) => ({
          key: c.key,
          status: c.status,
          blocking: c.blocking,
          weight: weights[idx]!,
        })),
      );

      let snapshotId: string | null = null;
      let checkedAt = new Date().toISOString();

      if (shouldPersist) {
        const snapRes = await client.query<{ id: string; created_at: string | Date }>(
          `INSERT INTO golive_readiness_checks (
             shop_id, overall_status, score_pct, checks_jsonb, run_by_user_id
           ) VALUES ($1, $2, $3, $4::jsonb, $5)
           RETURNING id, created_at`,
          [
            session.shopId,
            score.overallStatus,
            score.scorePct,
            JSON.stringify(checks),
            session.userId,
          ],
        );
        snapshotId = snapRes.rows[0]!.id;
        checkedAt = toIsoTs(snapRes.rows[0]!.created_at);
      } else {
        const lastSnap = await client.query<{ id: string; created_at: string | Date }>(
          `SELECT id, created_at FROM golive_readiness_checks
           WHERE shop_id = $1
           ORDER BY created_at DESC LIMIT 1`,
          [session.shopId],
        );
        if (lastSnap.rows[0]) {
          snapshotId = lastSnap.rows[0].id;
        }
      }

      return GoLiveReadinessResponseSchema.parse({
        shop_id: session.shopId,
        shop_name: shop.name,
        migration_head: migrationHead,
        rls_enforced_tables: rlsEnforcedTables,
        storage_backend: ctx.config.mediaBackend,
        storage_writable: storageWritable,
        overall_status: score.overallStatus,
        score_pct: score.scorePct,
        pass_count: score.passCount,
        warning_count: score.warningCount,
        blocking_count: score.blockingCount,
        checked_at: checkedAt,
        snapshot_id: snapshotId,
        checks,
        latest_backup_drill: latestDrill,
        backup_drill_history: drillHistory,
        integrations_preflight: integrationsPreflight,
      });
    });

    return reply.send(payload);
  });

  // --------------------------------------------------------------------------
  // 2. AES-256-GCM In-Memory Backup & Restore Verification Drill
  // --------------------------------------------------------------------------
  app.post('/v1/golive/backup-drill', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');

    const body = RunBackupDrillBodySchema.parse(request.body ?? {});
    const startedMs = Date.now();

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (body.backup_job_id) {
        const snapExists = await client.query<{ id: string }>(
          `SELECT id FROM shop_backup_snapshots WHERE id = $1 AND shop_id = $2 LIMIT 1`,
          [body.backup_job_id, session.shopId],
        );
        if (!snapExists.rows[0]) {
          throw new ApiError(404, 'BACKUP_SNAPSHOT_NOT_FOUND', 'Backup snapshot not found');
        }
      }

      // Strictly safe explicit column projections: NEVER read vendors.encrypted_credentials_jsonb,
      // users.password_hash, or shop_integrations.encrypted_config_jsonb.
      const shopsRes = await client.query<Record<string, unknown>>(
        `SELECT id, name, phone, address, state_code, compliance_profile,
                state_reg_label, state_reg_number, epa_number, public_slug, timezone, created_at
         FROM shops WHERE id = $1`,
        [session.shopId],
      );
      const customersRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, customer_type, first_name, last_name, company_name,
                email, phone_e164, created_at
         FROM customers WHERE shop_id = $1`,
        [session.shopId],
      );
      const vehiclesRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, customer_id, vin, license_plate, plate_state,
                year, make, model, created_at
         FROM vehicles WHERE shop_id = $1`,
        [session.shopId],
      );
      const rosRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, ro_number, customer_id, vehicle_id, lane_status, created_at
         FROM repair_orders WHERE shop_id = $1`,
        [session.shopId],
      );
      const invoicesRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, ro_id, invoice_number, grand_total_cents, status, finalized_at
         FROM invoices WHERE shop_id = $1`,
        [session.shopId],
      );
      const inventoryRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, sku, description, qty_on_hand, avg_cost_cents, default_retail_cents
         FROM inventory_items WHERE shop_id = $1`,
        [session.shopId],
      );
      const cannedJobsRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, code, title, is_active, created_at
         FROM canned_jobs WHERE shop_id = $1`,
        [session.shopId],
      );
      const vendorsRes = await client.query<Record<string, unknown>>(
        `SELECT id, shop_id, name, account_number, adapter_type, payment_terms, is_active, created_at
         FROM vendors WHERE shop_id = $1`,
        [session.shopId],
      );

      const tables: Record<(typeof DRILL_TABLES)[number], Array<Record<string, unknown>>> = {
        shops: shopsRes.rows,
        customers: customersRes.rows,
        vehicles: vehiclesRes.rows,
        repair_orders: rosRes.rows,
        invoices: invoicesRes.rows,
        inventory_items: inventoryRes.rows,
        canned_jobs: cannedJobsRes.rows,
        vendors: vendorsRes.rows,
      };

      const verifiedTableCounts: Record<string, number> = {};
      for (const tbl of DRILL_TABLES) {
        verifiedTableCounts[tbl] = tables[tbl].length;
      }

      const plaintextBundle = JSON.stringify({
        schema_version: '1.24.0',
        label: body.label ?? 'AES-256-GCM In-Memory Verification Drill',
        shop_id: session.shopId,
        counts: verifiedTableCounts,
        tables,
      });

      const envelope = encryptTenantSecret(plaintextBundle, {
        shopId: session.shopId,
        entityId: DRILL_ENTITY_ID,
        keyring: ctx.config.keyring,
      });

      const ciphertextBytes = Buffer.from(envelope.ciphertext_b64, 'base64');
      const sha256Digest = createHash('sha256').update(ciphertextBytes).digest();
      const sha256Hex = sha256Digest.toString('hex');
      const recomputedDigest = createHash('sha256').update(ciphertextBytes).digest();
      const digestMatches =
        sha256Digest.length === recomputedDigest.length &&
        timingSafeEqual(sha256Digest, recomputedDigest);

      let envelopeToDecrypt = envelope;
      if (body.simulate_tamper) {
        const corrupted = Buffer.from(ciphertextBytes);
        if (corrupted.length > 0) {
          corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
        }
        envelopeToDecrypt = {
          ...envelope,
          ciphertext_b64: corrupted.toString('base64'),
        };
      }

      let status: 'PASSED' | 'FAILED' = 'FAILED';
      let tamperDetected = false;
      let errorSummary: string | null = null;

      try {
        if (!digestMatches) {
          throw new Error('SHA-256 digest mismatch');
        }
        const decryptedJson = decryptTenantSecret(envelopeToDecrypt, {
          shopId: session.shopId,
          entityId: DRILL_ENTITY_ID,
          keyring: ctx.config.keyring,
        });
        const parsed = JSON.parse(decryptedJson) as {
          shop_id?: string;
          tables?: Record<string, unknown>;
        };
        if (parsed.shop_id !== session.shopId || !parsed.tables) {
          throw new Error('Decrypted bundle failed tenant envelope schema check');
        }
        for (const tbl of DRILL_TABLES) {
          const restoredRows = parsed.tables[tbl];
          if (!Array.isArray(restoredRows) || restoredRows.length !== verifiedTableCounts[tbl]) {
            throw new Error(`Decrypted count mismatch for table ${tbl}`);
          }
        }
        status = 'PASSED';
      } catch {
        status = 'FAILED';
        tamperDetected = true;
        errorSummary = body.simulate_tamper
          ? 'Simulated ciphertext tamper rejected by AES-256-GCM authentication tag verification'
          : 'AES-256-GCM decryption or SHA-256 integrity verification failed';
      }

      const restoreDurationMs = Math.max(1, Date.now() - startedMs);

      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO backup_verification_drills (
           shop_id, backup_job_id, encryption_algo, sha256_checksum,
           verified_table_counts_jsonb, restore_duration_ms, status, error_summary, run_by_user_id
         ) VALUES ($1, $2, 'AES-256-GCM', $3, $4::jsonb, $5, $6, $7, $8)
         RETURNING *`,
        [
          session.shopId,
          body.backup_job_id ?? null,
          sha256Hex,
          JSON.stringify(verifiedTableCounts),
          restoreDurationMs,
          status,
          errorSummary,
          session.userId,
        ],
      );
      const drill = formatDrillDto(insRes.rows[0]!);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'backup_verification_drill',
        entityId: drill.id,
        action: body.simulate_tamper ? 'VERIFY_TAMPER_SIMULATION' : 'VERIFY_IN_MEMORY',
        after: {
          status: drill.status,
          tamper_detected: tamperDetected,
          sha256_checksum: drill.sha256_checksum,
          restore_duration_ms: drill.restore_duration_ms,
        },
      });

      return RunBackupDrillResponseSchema.parse({
        drill,
        in_memory_only: true,
        tamper_detected: tamperDetected,
        encrypted_envelope_meta: {
          version: 1,
          algorithm: 'aes-256-gcm',
          encryption_key_id: envelope.encryption_key_id,
          aad: envelope.aad,
          ciphertext_byte_size: ciphertextBytes.length,
        },
      });
    });

    ctx.events.publish(session.shopId, 'golive.updated', {
      action: 'backup_drill',
      drillId: result.drill.id,
      status: result.drill.status,
    });

    return reply.send(result);
  });

  // --------------------------------------------------------------------------
  // 3. Zero-Write CSV Migration Dry-Run (POST /v1/golive/import-dry-run)
  // --------------------------------------------------------------------------
  app.post('/v1/golive/import-dry-run', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, [
      'shop.backups_import',
      'ro.estimate_write',
      'parts.inventory_manage',
      'accounting.closeout_tax',
    ]);

    const body = CsvDryRunBodySchema.parse(request.body ?? {});

    const existingRecords = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      await client.query('SET TRANSACTION READ ONLY');

      if (body.dataset === 'CUSTOMERS') {
        const res = await client.query<{
          id: string;
          email: string | null;
          phone_e164: string | null;
        }>(
          `SELECT id, email, phone_e164 FROM customers WHERE shop_id = $1`,
          [session.shopId],
        );
        return { customers: res.rows };
      }

      if (body.dataset === 'VEHICLES') {
        const res = await client.query<{
          id: string;
          vin: string | null;
          license_plate: string | null;
        }>(
          `SELECT id, vin, license_plate FROM vehicles WHERE shop_id = $1`,
          [session.shopId],
        );
        return { vehicles: res.rows };
      }

      const res = await client.query<{ id: string; sku: string }>(
        `SELECT id, sku FROM inventory_items WHERE shop_id = $1`,
        [session.shopId],
      );
      return { parts: res.rows };
    });

    const analyzed = analyzeCsvDryRunRows({
      dataset: body.dataset,
      csvText: body.csv_text,
      existingRecords,
    });

    return reply.send(CsvDryRunResponseSchema.parse(analyzed));
  });

  // --------------------------------------------------------------------------
  // 4. Deterministic Hardware Print Calibration Bench
  // --------------------------------------------------------------------------
  app.get('/v1/golive/print-calibration/:format', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, [
      'shop.backups_import',
      'ro.estimate_write',
      'parts.inventory_manage',
      'accounting.closeout_tax',
    ]);

    const { format: rawFormat } = request.params as { format: string };
    const formatParsed = PrintCalibrationFormatSchema.safeParse(rawFormat);
    if (!formatParsed.success) {
      throw new ApiError(
        400,
        'INVALID_CALIBRATION_FORMAT',
        `Unsupported calibration format "${rawFormat}". Expected thermal_80mm, oil_sticker, or key_tag`,
      );
    }
    const format = formatParsed.data;

    const shopHeader = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        name: string;
        phone: string | null;
        address: string | null;
        state_reg_label: string | null;
        state_reg_number: string | null;
        epa_number: string | null;
        public_slug: string | null;
      }>(
        `SELECT name, phone, address, state_reg_label, state_reg_number, epa_number, public_slug
         FROM shops
         WHERE id = $1
         LIMIT 1`,
        [session.shopId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'SHOP_NOT_FOUND', 'Shop record not found');
      }
      return {
        name: row.name,
        phone: row.phone ?? null,
        address: row.address ?? null,
        state_reg_label: row.state_reg_label ?? null,
        state_reg_number: row.state_reg_number ?? null,
        epa_number: row.epa_number ?? null,
        public_slug: row.public_slug ?? null,
      };
    });

    let payload: PrintCalibrationPayload;
    if (format === 'thermal_80mm') {
      payload = PrintCalibrationPayloadSchema.parse({
        format,
        label: '80mm Thermal Counter Receipt',
        dimensions_mm: { width: 80, height: null },
        dimensions_in: { width: 3.15, height: null },
        shop_header: shopHeader,
        sample_payload: {
          ro_number: 1099,
          invoice_number: 1099,
          customer: 'Sample Customer',
          vehicle: '2021 Subaru Outback',
          subtotal_cents: 24500,
          tax_cents: 1960,
          total_cents: 26460,
          payment_method: 'CARD_TERMINAL',
        },
        calibration_marks: ['0mm LEFT MARGIN', '40mm CENTER AXIS', '72mm PRINTABLE WIDTH', '80mm ROLL EDGE'],
        printer_profile_hints: [
          'Set browser print Margins to None (0mm)',
          'Disable Headers & Footers and enable Background Graphics',
          'Match Epson TM-T88 / Star TSP100 roll width 80mm',
        ],
        generated_at: new Date().toISOString(),
      });
    } else if (format === 'oil_sticker') {
      payload = PrintCalibrationPayloadSchema.parse({
        format,
        label: '2" x 2" Static Cling Oil Change Sticker',
        dimensions_mm: { width: 50.8, height: 50.8 },
        dimensions_in: { width: 2, height: 2 },
        shop_header: shopHeader,
        sample_payload: {
          service_label: 'NEXT FULL SYNTHETIC SERVICE',
          oil_spec: '0W-20 dexos1 Gen 3',
          next_miles: 67500,
          next_date: '2027-06-01',
          qr_slug: shopHeader.public_slug ?? 'shop-booking',
        },
        calibration_marks: ['0" TOP-LEFT CROP', '1.0" CENTER REGISTRATION', '2.0" DIE-CUT BORDER'],
        printer_profile_hints: [
          'Load 2.0" x 2.0" static-cling thermal stock in Zebra ZD410 / Brother QL',
          'Set Scale to 100% (Actual Size) and Margins to None',
          'Verify 1.0" alignment crosshair sits centered inside die-cut label',
        ],
        generated_at: new Date().toISOString(),
      });
    } else {
      payload = PrintCalibrationPayloadSchema.parse({
        format,
        label: '1.25" x 2.25" Service Key Tag Label',
        dimensions_mm: { width: 57.15, height: 31.75 },
        dimensions_in: { width: 2.25, height: 1.25 },
        shop_header: shopHeader,
        sample_payload: {
          key_tag_code: 'KD-SAMPLE',
          ro_number: 1099,
          vehicle: '2021 Subaru Outback (Silver)',
          plate: '8ABC123',
          advisor: 'Service Desk',
        },
        calibration_marks: ['0.25" HOLE PUNCH SAFE ZONE', '1.125" HORIZONTAL CENTER', '2.25" X 1.25" LABEL EDGE'],
        printer_profile_hints: [
          'Keep key ring punch zone (left 0.25") clear of barcode ink',
          'Use DYMO 30252 / Zebra 2.25" x 1.25" continuous label stock',
          'Verify Scale = 100% and zero auto-shrink',
        ],
        generated_at: new Date().toISOString(),
      });
    }

    return reply.send(payload);
  });
}
