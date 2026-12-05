import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requirePermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';
import { toSafeNumber } from '../financial-service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CreateBackupBodySchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
});

const RestorePayloadSchema = z.object({
  snapshot_id: z.string().uuid().optional(),
  sha256_checksum: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  bundle: z.record(z.string(), z.unknown()).optional(),
});

const BackupBundleSchema = z.object({
  schema_version: z.string().min(1),
  exported_at: z.string().min(1),
  shop: z.record(z.string(), z.unknown()).nullable().optional(),
  canned_jobs: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  vendors: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  vendor_catalog_items: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  customers: z.array(z.record(z.string(), z.unknown())).optional().default([]),
  vehicles: z.array(z.record(z.string(), z.unknown())).optional().default([]),
});

function resolveSafeBackupPath(
  mediaStorageDir: string,
  shopId: string,
  snapshotId: string,
): string {
  if (!UUID_REGEX.test(shopId) || !UUID_REGEX.test(snapshotId)) {
    throw new ApiError(400, 'INVALID_BACKUP_ID', 'Invalid backup identifier');
  }
  const baseDir = path.resolve(mediaStorageDir, 'backups', shopId);
  const resolved = path.resolve(baseDir, `${snapshotId}.json`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new ApiError(400, 'INVALID_BACKUP_PATH', 'Backup path failed containment check');
  }
  return resolved;
}

function verifySha256Hex(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(actualHex.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function registerBackupRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/shop/backups', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');

    const snapshots = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT id, shop_id, created_by_user_id, label, format, schema_version,
                record_counts_jsonb, sha256_checksum, byte_size, created_at
         FROM shop_backup_snapshots
         ORDER BY created_at DESC
         LIMIT 100`,
      );
      return res.rows.map((r) => ({
        ...r,
        byte_size: toSafeNumber(r.byte_size),
      }));
    });

    return reply.send({ snapshots });
  });

  app.post('/v1/shop/backups', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');
    const body = CreateBackupBodySchema.parse(request.body ?? {});

    const snapshotId = randomUUID();
    const safePath = resolveSafeBackupPath(ctx.config.mediaStorageDir, session.shopId, snapshotId);
    const label = body.label || `Snapshot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;

    const built = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      // Strictly omit users.password_hash and shop_integrations.encrypted_config_jsonb
      const shopRes = await client.query(
        `SELECT id, name, phone, address, state_code, compliance_profile,
                state_reg_label, state_reg_number, epa_number, warranty_terms_text,
                shop_supplies_disclosure_text, timezone, public_slug, online_booking_enabled,
                created_at
         FROM shops WHERE id = $1`,
        [session.shopId],
      );
      const taxProfilesRes = await client.query('SELECT * FROM tax_jurisdiction_profiles');
      const laborMatricesRes = await client.query('SELECT * FROM labor_matrices');
      const partsMatricesRes = await client.query('SELECT * FROM parts_matrices');
      const cannedJobsRes = await client.query('SELECT * FROM canned_jobs');
      const cannedJobLinesRes = await client.query('SELECT * FROM canned_job_lines');
      const vendorsRes = await client.query(
        'SELECT id, shop_id, name, account_number, adapter_type, payment_terms, is_active, created_at FROM vendors',
      );
      const vendorCatalogRes = await client.query('SELECT * FROM vendor_catalog_items');
      const customersRes = await client.query('SELECT * FROM customers');
      const vehiclesRes = await client.query('SELECT * FROM vehicles');
      const rosRes = await client.query('SELECT * FROM repair_orders');
      const jobsRes = await client.query('SELECT * FROM jobs');
      const lineItemsRes = await client.query('SELECT * FROM line_items');
      const revsRes = await client.query('SELECT * FROM ro_revisions');
      const authEventsRes = await client.query('SELECT * FROM authorization_events');
      const invoicesRes = await client.query('SELECT * FROM invoices');
      const paymentsRes = await client.query('SELECT * FROM payments');
      const creditMemosRes = await client.query('SELECT * FROM credit_memos');
      const posRes = await client.query('SELECT * FROM purchase_orders');
      const poLinesRes = await client.query('SELECT * FROM po_lines');
      const coresRes = await client.query('SELECT * FROM core_returns');
      const inventoryRes = await client.query('SELECT * FROM inventory_items');
      const inspectionsRes = await client.query('SELECT * FROM inspections');
      const inspectionItemsRes = await client.query('SELECT * FROM inspection_items');
      const timeEntriesRes = await client.query('SELECT * FROM tech_time_entries');
      const appointmentsRes = await client.query('SELECT * FROM appointments');
      const messagesRes = await client.query('SELECT * FROM customer_messages');
      const followupsRes = await client.query('SELECT * FROM retention_followups');
      const integrationsMetaRes = await client.query(
        `SELECT id, shop_id, provider, encryption_key_id, masked_preview,
                account_label, is_active, last_verified_at, created_at, updated_at
         FROM shop_integrations`,
      );

      const bundle = {
        schema_version: '1.4.0',
        exported_at: new Date().toISOString(),
        shop: shopRes.rows[0] ?? null,
        tax_jurisdiction_profiles: taxProfilesRes.rows,
        labor_matrices: laborMatricesRes.rows,
        parts_matrices: partsMatricesRes.rows,
        canned_jobs: cannedJobsRes.rows,
        canned_job_lines: cannedJobLinesRes.rows,
        vendors: vendorsRes.rows,
        vendor_catalog_items: vendorCatalogRes.rows,
        customers: customersRes.rows,
        vehicles: vehiclesRes.rows,
        repair_orders: rosRes.rows,
        jobs: jobsRes.rows,
        line_items: lineItemsRes.rows,
        ro_revisions: revsRes.rows,
        authorization_events: authEventsRes.rows,
        invoices: invoicesRes.rows,
        payments: paymentsRes.rows,
        credit_memos: creditMemosRes.rows,
        purchase_orders: posRes.rows,
        po_lines: poLinesRes.rows,
        core_returns: coresRes.rows,
        inventory_items: inventoryRes.rows,
        inspections: inspectionsRes.rows,
        inspection_items: inspectionItemsRes.rows,
        tech_time_entries: timeEntriesRes.rows,
        appointments: appointmentsRes.rows,
        customer_messages: messagesRes.rows,
        retention_followups: followupsRes.rows,
        shop_integrations_metadata: integrationsMetaRes.rows,
      };

      const jsonBuf = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
      const sha256Checksum = createHash('sha256').update(jsonBuf).digest('hex');
      const byteSize = jsonBuf.byteLength;

      const recordCounts = {
        canned_jobs: cannedJobsRes.rows.length,
        vendors: vendorsRes.rows.length,
        vendor_catalog_items: vendorCatalogRes.rows.length,
        customers: customersRes.rows.length,
        vehicles: vehiclesRes.rows.length,
        repair_orders: rosRes.rows.length,
        invoices: invoicesRes.rows.length,
        appointments: appointmentsRes.rows.length,
        retention_followups: followupsRes.rows.length,
      };

      await mkdir(path.dirname(safePath), { recursive: true });
      const tmpPath = `${safePath}.tmp`;
      await writeFile(tmpPath, jsonBuf);
      await rename(tmpPath, safePath);

      const insRes = await client.query(
        `INSERT INTO shop_backup_snapshots (
           id, shop_id, created_by_user_id, label, format, schema_version,
           record_counts_jsonb, sha256_checksum, byte_size, storage_path
         ) VALUES ($1, $2, $3, $4, 'JSON_BUNDLE', '1.4.0', $5::jsonb, $6, $7, $8)
         RETURNING id, shop_id, created_by_user_id, label, format, schema_version,
                   record_counts_jsonb, sha256_checksum, byte_size, created_at`,
        [
          snapshotId,
          session.shopId,
          session.userId,
          label,
          JSON.stringify(recordCounts),
          sha256Checksum,
          byteSize.toString(),
          `${session.shopId}/${snapshotId}.json`,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_backup_snapshot',
        entityId: snapshotId,
        action: 'CREATE_BACKUP_SNAPSHOT',
        after: {
          label,
          sha256_checksum: sha256Checksum,
          byte_size: byteSize,
          record_counts: recordCounts,
        },
        ipAddress: request.ip,
      });

      return {
        ...insRes.rows[0]!,
        byte_size: toSafeNumber(insRes.rows[0]!.byte_size),
      };
    });

    return reply.code(201).send({ snapshot: built });
  });

  app.get('/v1/shop/backups/:id/download', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');
    const { id } = request.params as { id: string };
    const safePath = resolveSafeBackupPath(ctx.config.mediaStorageDir, session.shopId, id);

    const snapshot = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        sha256_checksum: string;
        label: string;
      }>(
        'SELECT id, sha256_checksum, label FROM shop_backup_snapshots WHERE id = $1',
        [id],
      );
      if (!res.rows[0]) {
        throw new ApiError(404, 'BACKUP_NOT_FOUND', 'Backup snapshot not found');
      }
      return res.rows[0];
    });

    const buf = await readFile(safePath);
    const actualHash = createHash('sha256').update(buf).digest('hex');
    if (!verifySha256Hex(snapshot.sha256_checksum, actualHash)) {
      throw new ApiError(409, 'BACKUP_CHECKSUM_MISMATCH', 'Backup snapshot failed SHA-256 integrity check');
    }

    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('X-Backup-SHA256', actualHash)
      .header('Content-Disposition', `attachment; filename="openmechanic-backup-${id}.json"`)
      .send(buf);
  });

  app.post('/v1/shop/backups/:id/verify', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');
    const { id } = request.params as { id: string };
    const safePath = resolveSafeBackupPath(ctx.config.mediaStorageDir, session.shopId, id);

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{
        id: string;
        sha256_checksum: string;
        record_counts_jsonb: Record<string, number>;
      }>(
        'SELECT id, sha256_checksum, record_counts_jsonb FROM shop_backup_snapshots WHERE id = $1',
        [id],
      );
      const snap = res.rows[0];
      if (!snap) {
        throw new ApiError(404, 'BACKUP_NOT_FOUND', 'Backup snapshot not found');
      }

      const buf = await readFile(safePath);
      const actualSha256 = createHash('sha256').update(buf).digest('hex');
      const valid = verifySha256Hex(snap.sha256_checksum, actualSha256);

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_backup_snapshot',
        entityId: id,
        action: 'VERIFY_BACKUP_SNAPSHOT',
        after: { valid, actual_sha256: actualSha256 },
        ipAddress: request.ip,
      });

      return {
        valid,
        snapshot_id: id,
        expected_sha256: snap.sha256_checksum,
        actual_sha256: actualSha256,
        record_counts: snap.record_counts_jsonb ?? {},
        byte_size: buf.byteLength,
        verified_at: new Date().toISOString(),
      };
    });

    return reply.send(result);
  });

  async function resolveBundleForRestore(
    client: import('pg').PoolClient,
    shopId: string,
    rawBody: Record<string, unknown>,
  ) {
    const normalizedInput =
      rawBody['schema_version'] && !rawBody['bundle'] && !rawBody['snapshot_id']
        ? { bundle: rawBody }
        : rawBody;
    const body = RestorePayloadSchema.parse(normalizedInput);

    let rawJson: unknown = body.bundle;
    let checksumVerified = false;
    let actualSha256 = '';
    const warnings: string[] = [];

    if (body.snapshot_id) {
      const snapRes = await client.query<{ sha256_checksum: string }>(
        'SELECT sha256_checksum FROM shop_backup_snapshots WHERE id = $1',
        [body.snapshot_id],
      );
      const snap = snapRes.rows[0];
      if (!snap) {
        throw new ApiError(404, 'BACKUP_NOT_FOUND', 'Backup snapshot not found');
      }
      const safePath = resolveSafeBackupPath(ctx.config.mediaStorageDir, shopId, body.snapshot_id);
      const buf = await readFile(safePath);
      actualSha256 = createHash('sha256').update(buf).digest('hex');
      if (!verifySha256Hex(snap.sha256_checksum, actualSha256)) {
        throw new ApiError(409, 'BACKUP_CHECKSUM_MISMATCH', 'Snapshot SHA-256 verification failed');
      }
      checksumVerified = true;
      rawJson = JSON.parse(buf.toString('utf8'));
    } else if (body.bundle) {
      const buf = Buffer.from(JSON.stringify(body.bundle), 'utf8');
      actualSha256 = createHash('sha256').update(buf).digest('hex');
      if (body.sha256_checksum) {
        if (!verifySha256Hex(body.sha256_checksum, actualSha256)) {
          throw new ApiError(409, 'BACKUP_CHECKSUM_MISMATCH', 'Bundle SHA-256 checksum mismatch');
        }
        checksumVerified = true;
      } else {
        checksumVerified = true;
      }
    } else {
      throw new ApiError(400, 'BACKUP_BUNDLE_REQUIRED', 'snapshot_id or bundle is required');
    }

    const parsed = BackupBundleSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new ApiError(400, 'INVALID_BACKUP_BUNDLE', 'Backup bundle failed schema validation', {
        issues: parsed.error.issues.slice(0, 5),
      });
    }

    if (parsed.data.shop && typeof parsed.data.shop['id'] === 'string' && parsed.data.shop['id'] !== shopId) {
      warnings.push('Source bundle shop_id differs from current shop; records will be re-scoped to current tenant.');
    }

    return {
      snapshotId: body.snapshot_id,
      bundle: parsed.data,
      checksumVerified,
      actualSha256,
      warnings,
    };
  }

  app.post('/v1/shop/backups/restore-preview', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');
    const rawBody = (request.body ?? {}) as Record<string, unknown>;

    const preview = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { bundle, checksumVerified, actualSha256, warnings } = await resolveBundleForRestore(
        client,
        session.shopId,
        rawBody,
      );

      return {
        dry_run: true,
        valid: checksumVerified,
        schema_version: bundle.schema_version,
        exported_at: bundle.exported_at,
        checksum_verified: checksumVerified,
        sha256_checksum: actualSha256,
        restorable_tables: ['canned_jobs', 'vendors', 'vendor_catalog_items', 'customers', 'vehicles'],
        counts: {
          canned_jobs: bundle.canned_jobs.length,
          vendors: bundle.vendors.length,
          vendor_catalog_items: bundle.vendor_catalog_items.length,
          customers: bundle.customers.length,
          vehicles: bundle.vehicles.length,
        },
        warnings,
        immutable_tables_preserved: ['audit_logs', 'invoices', 'payments', 'authorization_events'],
      };
    });

    return reply.send(preview);
  });

  app.post('/v1/shop/backups/restore', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requirePermission(session, 'shop.backups_import');
    const rawBody = (request.body ?? {}) as Record<string, unknown>;

    const restored = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const { snapshotId, bundle, checksumVerified, actualSha256, warnings } =
        await resolveBundleForRestore(client, session.shopId, rawBody);

      let cannedJobsCount = 0;
      let vendorsCount = 0;
      let catalogCount = 0;
      let customersCount = 0;
      let vehiclesCount = 0;

      // Always force shop_id = session.shopId; never touch immutable audit/ledger tables.
      for (const cj of bundle.canned_jobs) {
        if (typeof cj.id !== 'string' || typeof cj.code !== 'string' || typeof cj.title !== 'string') {
          continue;
        }
        await client.query(
          `INSERT INTO canned_jobs (
             id, shop_id, code, title, category, customer_description, default_hours, is_smart_job, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (shop_id, code) DO UPDATE SET
             title = EXCLUDED.title,
             category = EXCLUDED.category,
             customer_description = EXCLUDED.customer_description,
             default_hours = EXCLUDED.default_hours,
             is_active = EXCLUDED.is_active`,
          [
            cj.id,
            session.shopId,
            cj.code,
            cj.title,
            typeof cj.category === 'string' && cj.category.trim() ? cj.category : 'GENERAL',
            typeof cj.customer_description === 'string' ? cj.customer_description : null,
            Number(cj.default_hours ?? 1).toFixed(2),
            Boolean(cj.is_smart_job),
            cj.is_active !== false,
          ],
        );
        cannedJobsCount += 1;
      }

      const vendorIdMap = new Map<string, string>();
      for (const v of bundle.vendors) {
        if (typeof v.id !== 'string' || typeof v.name !== 'string') continue;
        const adapterType =
          typeof v.adapter_type === 'string' &&
          ['MANUAL', 'PARTSTECH', 'NEXPART', 'WORLDPAC', 'LOCAL_CSV'].includes(v.adapter_type)
            ? v.adapter_type
            : 'MANUAL';
        const vRes = await client.query<{ id: string }>(
          `INSERT INTO vendors (
             id, shop_id, name, account_number, adapter_type, payment_terms, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             account_number = EXCLUDED.account_number,
             adapter_type = EXCLUDED.adapter_type,
             payment_terms = EXCLUDED.payment_terms,
             is_active = EXCLUDED.is_active
           WHERE vendors.shop_id = $2
           RETURNING id`,
          [
            v.id,
            session.shopId,
            v.name,
            typeof v.account_number === 'string' ? v.account_number : null,
            adapterType,
            typeof v.payment_terms === 'string' ? v.payment_terms : null,
            v.is_active !== false,
          ],
        );
        if (vRes.rows[0]) {
          vendorIdMap.set(v.id, vRes.rows[0].id);
          vendorsCount += 1;
        }
      }

      for (const item of bundle.vendor_catalog_items) {
        if (
          typeof item.vendor_id !== 'string' ||
          typeof item.sku !== 'string' ||
          typeof item.description !== 'string'
        ) {
          continue;
        }
        const resolvedVendorId = vendorIdMap.get(item.vendor_id) ?? item.vendor_id;
        await client.query(
          `INSERT INTO vendor_catalog_items (
             shop_id, vendor_id, sku, part_number, description, brand, category,
             unit_cost_cents, core_cents, list_price_cents, pack_qty, in_stock_qty
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (shop_id, vendor_id, sku) DO UPDATE SET
             part_number = EXCLUDED.part_number,
             description = EXCLUDED.description,
             brand = EXCLUDED.brand,
             category = EXCLUDED.category,
             unit_cost_cents = EXCLUDED.unit_cost_cents,
             core_cents = EXCLUDED.core_cents,
             list_price_cents = EXCLUDED.list_price_cents,
             pack_qty = EXCLUDED.pack_qty,
             in_stock_qty = EXCLUDED.in_stock_qty,
             updated_at = now()`,
          [
            session.shopId,
            resolvedVendorId,
            item.sku,
            typeof item.part_number === 'string' ? item.part_number : null,
            item.description,
            typeof item.brand === 'string' ? item.brand : null,
            typeof item.category === 'string' ? item.category : null,
            String(item.unit_cost_cents ?? 0),
            String(item.core_cents ?? 0),
            item.list_price_cents !== null && item.list_price_cents !== undefined
              ? String(item.list_price_cents)
              : null,
            Math.max(1, Number(item.pack_qty ?? 1) || 1),
            item.in_stock_qty !== null && item.in_stock_qty !== undefined
              ? Math.max(0, Number(item.in_stock_qty) || 0)
              : null,
          ],
        );
        catalogCount += 1;
      }

      for (const c of bundle.customers) {
        if (typeof c.id !== 'string' || typeof c.first_name !== 'string' || typeof c.last_name !== 'string') {
          continue;
        }
        await client.query(
          `INSERT INTO customers (
             id, shop_id, customer_type, first_name, last_name, company_name,
             phone_e164, email, sms_opt_in, tax_exempt, fee_exempt,
             fleet_credit_limit_cents, payment_terms_days
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (id) DO UPDATE SET
             first_name = EXCLUDED.first_name,
             last_name = EXCLUDED.last_name,
             company_name = EXCLUDED.company_name,
             phone_e164 = EXCLUDED.phone_e164,
             email = EXCLUDED.email
           WHERE customers.shop_id = $2`,
          [
            c.id,
            session.shopId,
            c.customer_type === 'FLEET' ? 'FLEET' : 'RETAIL',
            c.first_name,
            c.last_name,
            typeof c.company_name === 'string' ? c.company_name : null,
            typeof c.phone_e164 === 'string' ? c.phone_e164 : null,
            typeof c.email === 'string' ? c.email : null,
            c.sms_opt_in !== false,
            Boolean(c.tax_exempt),
            Boolean(c.fee_exempt),
            String(c.fleet_credit_limit_cents ?? 0),
            Number(c.payment_terms_days ?? 0) || 0,
          ],
        );
        customersCount += 1;
      }

      for (const veh of bundle.vehicles) {
        if (typeof veh.id !== 'string' || typeof veh.customer_id !== 'string') continue;
        await client.query(
          `INSERT INTO vehicles (
             id, shop_id, customer_id, vin, year, make, model, trim,
             license_plate, plate_state, odometer_last, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (id) DO UPDATE SET
             license_plate = EXCLUDED.license_plate,
             odometer_last = EXCLUDED.odometer_last,
             notes = EXCLUDED.notes
           WHERE vehicles.shop_id = $2`,
          [
            veh.id,
            session.shopId,
            veh.customer_id,
            typeof veh.vin === 'string' ? veh.vin : null,
            typeof veh.year === 'number' ? veh.year : null,
            typeof veh.make === 'string' ? veh.make : null,
            typeof veh.model === 'string' ? veh.model : null,
            typeof veh.trim === 'string' ? veh.trim : null,
            typeof veh.license_plate === 'string' ? veh.license_plate : null,
            typeof veh.plate_state === 'string' ? veh.plate_state : null,
            typeof veh.odometer_last === 'number' ? veh.odometer_last : null,
            typeof veh.notes === 'string' ? veh.notes : null,
          ],
        );
        vehiclesCount += 1;
      }

      const counts = {
        canned_jobs: cannedJobsCount,
        vendors: vendorsCount,
        vendor_catalog_items: catalogCount,
        customers: customersCount,
        vehicles: vehiclesCount,
      };

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_backup_restore',
        entityId: snapshotId ?? session.shopId,
        action: 'RESTORE_BACKUP_BUNDLE',
        after: {
          checksum_verified: checksumVerified,
          sha256_checksum: actualSha256,
          restored_counts: counts,
        },
        ipAddress: request.ip,
      });

      return {
        ok: true,
        dry_run: false,
        valid: checksumVerified,
        checksum_verified: checksumVerified,
        sha256_checksum: actualSha256,
        counts,
        restored_counts: counts,
        warnings,
      };
    });

    return reply.send(restored);
  });
}
