import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  LegacySourceAdapterSystemSchema,
  normalizeVin,
  validateVinCheckDigit,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';

const ImportPayloadSchema = z.object({
  source_system: LegacySourceAdapterSystemSchema.optional().default('CSV_JSON'),
  csv_text: z.string().optional(),
  json_records: z.array(z.record(z.string(), z.unknown())).optional(),
  payload: z.unknown().optional(),
  filename: z.string().optional(),
});

const CommitImportBodySchema = z.object({
  dry_run_id: z.string().optional(),
  source_system: LegacySourceAdapterSystemSchema.optional(),
  csv_text: z.string().optional(),
  json_records: z.array(z.record(z.string(), z.unknown())).optional(),
  payload: z.unknown().optional(),
  ro_number_offset: z.number().int().positive().optional(),
  invoice_number_offset: z.number().int().positive().optional(),
});

interface NormalizedLegacyRecord {
  first_name: string;
  last_name: string;
  company_name: string | null;
  phone_e164: string | null;
  email: string | null;
  vin: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
  license_plate: string | null;
  legacy_ro_number: string | null;
  closed_at: string | null;
  raw_jsonb: Record<string, unknown>;
}

interface CachedDryRun {
  shopId: string;
  sourceSystem: z.infer<typeof LegacySourceAdapterSystemSchema>;
  records: NormalizedLegacyRecord[];
  createdAt: number;
}

const dryRunCache = new Map<string, CachedDryRun>();

function parseCsvText(csvText: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i]!;
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) rows.push(currentRow);
      currentRow = [];
      currentCell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((c) => c.length > 0)) rows.push(currentRow);

  if (rows.length < 2) return [];
  const headers = rows[0]!.map((h) => h.trim());
  const out: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r += 1) {
    const vals = rows[r]!;
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c];
      if (key) {
        rec[key] = vals[c] ?? '';
      }
    }
    out.push(rec);
  }
  return out;
}

function pickField(rec: Record<string, unknown>, candidates: readonly string[]): string | null {
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(rec)) {
    if (v !== null && v !== undefined && String(v).trim() !== '') {
      lowerMap.set(k.toLowerCase().replace(/[^a-z0-9]/g, ''), String(v).trim());
    }
  }
  for (const cand of candidates) {
    const norm = cand.toLowerCase().replace(/[^a-z0-9]/g, '');
    const hit = lowerMap.get(norm);
    if (hit) return hit;
  }
  return null;
}

function normalizePhoneE164(raw: string | null): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 7) return `+${digits}`;
  return null;
}

function normalizeImportRecords(
  rawRecords: Array<Record<string, unknown>>,
): { records: NormalizedLegacyRecord[]; warnings: string[] } {
  const warnings: string[] = [];
  const records: NormalizedLegacyRecord[] = [];

  for (let i = 0; i < rawRecords.length; i += 1) {
    const raw = rawRecords[i]!;
    const fullName = pickField(raw, ['customer_name', 'customer', 'full_name', 'name']);
    let firstName = pickField(raw, ['first_name', 'firstname', 'first']);
    let lastName = pickField(raw, ['last_name', 'lastname', 'last']);
    const companyName = pickField(raw, ['company_name', 'company', 'fleet_name']);

    if ((!firstName || !lastName) && fullName) {
      const parts = fullName.split(/\s+/);
      firstName = firstName ?? parts[0] ?? 'Imported';
      lastName = lastName ?? (parts.slice(1).join(' ') || 'Customer');
    }
    firstName = firstName ?? companyName ?? 'Imported';
    lastName = lastName ?? 'Customer';

    const phone = normalizePhoneE164(
      pickField(raw, ['phone_e164', 'phone', 'mobile', 'cell', 'telephone']),
    );
    const email = pickField(raw, ['email', 'email_address']);
    const rawVin = pickField(raw, ['vin', 'vehicle_vin']);
    const vin = rawVin ? normalizeVin(rawVin) : null;
    if (vin && vin.length === 17 && !validateVinCheckDigit(vin)) {
      warnings.push(`Row ${i + 1}: VIN ${vin} failed ISO 3779 check digit validation (kept verbatim)`);
    }

    const yearStr = pickField(raw, ['year', 'model_year', 'vehicle_year']);
    const yearNum = yearStr ? Number.parseInt(yearStr, 10) : null;
    const year = yearNum && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
    const make = pickField(raw, ['make', 'vehicle_make']);
    const model = pickField(raw, ['model', 'vehicle_model']);
    const licensePlate = pickField(raw, ['license_plate', 'plate', 'tag']);
    const legacyRoNumber = pickField(raw, [
      'legacy_ro_number',
      'ro_number',
      'ro',
      'invoice_number',
      'order_number',
    ]);
    const rawClosedAt = pickField(raw, ['closed_at', 'closed_date', 'invoice_date', 'date']);
    let closedAt: string | null = null;
    if (rawClosedAt) {
      const parsed = Date.parse(rawClosedAt);
      if (!Number.isNaN(parsed)) {
        closedAt = new Date(parsed).toISOString();
      }
    }

    records.push({
      first_name: firstName,
      last_name: lastName,
      company_name: companyName,
      phone_e164: phone,
      email,
      vin: vin && vin.length <= 17 ? vin : null,
      year,
      make,
      model,
      license_plate: licensePlate,
      legacy_ro_number: legacyRoNumber,
      closed_at: closedAt,
      raw_jsonb: raw,
    });
  }

  return { records, warnings };
}

function mapSourceSystemToDb(
  src: z.infer<typeof LegacySourceAdapterSystemSchema>,
): 'RO_WRITER' | 'MITCHELL1' | 'TEKMETRIC' | 'SHOPMONKEY' | 'CSV' {
  return src === 'CSV_JSON' ? 'CSV' : src;
}

export function registerImportRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/v1/import/dry-run', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = ImportPayloadSchema.parse(request.body ?? {});

    const rawRows: Array<Record<string, unknown>> = body.json_records?.length
      ? body.json_records
      : Array.isArray(body.payload)
        ? (body.payload as Array<Record<string, unknown>>)
        : body.csv_text
          ? parseCsvText(body.csv_text)
          : typeof body.payload === 'string'
            ? parseCsvText(body.payload)
            : [];

    if (rawRows.length === 0) {
      throw new ApiError(400, 'EMPTY_IMPORT', 'Provide non-empty csv_text or json_records');
    }

    const { records, warnings } = normalizeImportRecords(rawRows);
    const dryRunId = randomUUID();

    const summary = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingCusts = await client.query<{
        id: string;
        phone_e164: string | null;
        email: string | null;
      }>('SELECT id, phone_e164, email FROM customers');

      const existingVehs = await client.query<{ id: string; vin: string | null }>(
        'SELECT id, vin FROM vehicles WHERE vin IS NOT NULL',
      );

      const seenPhones = new Set(
        existingCusts.rows.map((c) => c.phone_e164).filter((v): v is string => Boolean(v)),
      );
      const seenEmails = new Set(
        existingCusts.rows.map((c) => c.email?.toLowerCase()).filter((v): v is string => Boolean(v)),
      );
      const seenVins = new Set(
        existingVehs.rows.map((v) => v.vin?.toUpperCase()).filter((v): v is string => Boolean(v)),
      );

      let customersMatched = 0;
      let customersToCreate = 0;
      let vehiclesMatched = 0;
      let vehiclesToCreate = 0;
      let rosToArchive = 0;

      for (const rec of records) {
        const custHit =
          (rec.phone_e164 && seenPhones.has(rec.phone_e164)) ||
          (rec.email && seenEmails.has(rec.email.toLowerCase()));
        if (custHit) {
          customersMatched += 1;
        } else {
          customersToCreate += 1;
          if (rec.phone_e164) seenPhones.add(rec.phone_e164);
          if (rec.email) seenEmails.add(rec.email.toLowerCase());
        }

        if (rec.vin) {
          if (seenVins.has(rec.vin)) {
            vehiclesMatched += 1;
          } else {
            vehiclesToCreate += 1;
            seenVins.add(rec.vin);
          }
        } else if (rec.make || rec.model || rec.license_plate) {
          vehiclesToCreate += 1;
        }

        if (rec.legacy_ro_number) {
          rosToArchive += 1;
        }
      }

      const dbSource = mapSourceSystemToDb(body.source_system);
      return {
        dryRunId,
        dry_run_id: dryRunId,
        sourceSystem: dbSource,
        source_system: body.source_system,
        customersMatched,
        customersToCreate,
        vehiclesMatched,
        vehiclesToCreate,
        rosToArchive,
        customers_matched: customersMatched,
        customers_to_create: customersToCreate,
        vehicles_matched: vehiclesMatched,
        vehicles_to_create: vehiclesToCreate,
        ros_to_archive: rosToArchive,
        cannedJobsToCreate: 0,
        inventoryItemsToCreate: 0,
        warnings,
        errors: [] as string[],
        preview_rows: records.slice(0, 10),
      };
    });

    dryRunCache.set(dryRunId, {
      shopId: session.shopId,
      sourceSystem: body.source_system,
      records,
      createdAt: Date.now(),
    });

    return reply.send(summary);
  });

  app.post('/v1/import/commit', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const body = CommitImportBodySchema.parse(request.body ?? {});

    let records: NormalizedLegacyRecord[] = [];
    let sourceSystem: z.infer<typeof LegacySourceAdapterSystemSchema> =
      body.source_system ?? 'CSV_JSON';

    if (body.dry_run_id && dryRunCache.has(body.dry_run_id)) {
      const cached = dryRunCache.get(body.dry_run_id)!;
      if (cached.shopId !== session.shopId) {
        throw new ApiError(403, 'FORBIDDEN', 'Dry run belongs to a different shop');
      }
      records = cached.records;
      sourceSystem = cached.sourceSystem;
    } else if (body.json_records?.length || body.csv_text || body.payload) {
      const rawRows = body.json_records?.length
        ? body.json_records
        : Array.isArray(body.payload)
          ? (body.payload as Array<Record<string, unknown>>)
          : parseCsvText(body.csv_text ?? (typeof body.payload === 'string' ? body.payload : ''));
      records = normalizeImportRecords(rawRows).records;
    } else {
      throw new ApiError(
        400,
        'IMPORT_DATA_REQUIRED',
        'Provide a valid dry_run_id or inline csv_text/json_records',
      );
    }

    const dbSourceSystem = mapSourceSystemToDb(sourceSystem);

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (body.ro_number_offset || body.invoice_number_offset) {
        await client.query(
          `UPDATE shops
           SET ro_number_offset = COALESCE($1, ro_number_offset),
               next_ro_number = GREATEST(next_ro_number, COALESCE($1, next_ro_number)),
               invoice_number_offset = COALESCE($2, invoice_number_offset),
               next_invoice_number = GREATEST(next_invoice_number, COALESCE($2, next_invoice_number))
           WHERE id = $3`,
          [body.ro_number_offset ?? null, body.invoice_number_offset ?? null, session.shopId],
        );
      }

      const custMapByPhone = new Map<string, string>();
      const custMapByEmail = new Map<string, string>();
      const existingCusts = await client.query<{
        id: string;
        phone_e164: string | null;
        email: string | null;
      }>('SELECT id, phone_e164, email FROM customers');
      for (const c of existingCusts.rows) {
        if (c.phone_e164) custMapByPhone.set(c.phone_e164, c.id);
        if (c.email) custMapByEmail.set(c.email.toLowerCase(), c.id);
      }

      const vehMapByVin = new Map<string, string>();
      const existingVehs = await client.query<{ id: string; vin: string | null }>(
        'SELECT id, vin FROM vehicles WHERE vin IS NOT NULL',
      );
      for (const v of existingVehs.rows) {
        if (v.vin) vehMapByVin.set(v.vin.toUpperCase(), v.id);
      }

      let customersCreated = 0;
      let vehiclesCreated = 0;
      let rosArchived = 0;

      for (const rec of records) {
        let customerId =
          (rec.phone_e164 ? custMapByPhone.get(rec.phone_e164) : undefined) ??
          (rec.email ? custMapByEmail.get(rec.email.toLowerCase()) : undefined);

        if (!customerId) {
          const custIns = await client.query<{ id: string }>(
            `INSERT INTO customers (
               shop_id, customer_type, first_name, last_name, company_name, phone_e164, email
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [
              session.shopId,
              rec.company_name ? 'FLEET' : 'RETAIL',
              rec.first_name,
              rec.last_name,
              rec.company_name,
              rec.phone_e164,
              rec.email,
            ],
          );
          customerId = custIns.rows[0]!.id;
          customersCreated += 1;
          if (rec.phone_e164) custMapByPhone.set(rec.phone_e164, customerId);
          if (rec.email) custMapByEmail.set(rec.email.toLowerCase(), customerId);
        }

        if (rec.vin && !vehMapByVin.has(rec.vin)) {
          const vinValid = rec.vin.length === 17 && validateVinCheckDigit(rec.vin);
          const vehIns = await client.query<{ id: string }>(
            `INSERT INTO vehicles (
               shop_id, customer_id, vin, vin_check_digit_valid, license_plate, year, make, model
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [
              session.shopId,
              customerId,
              rec.vin,
              vinValid,
              rec.license_plate,
              rec.year,
              rec.make,
              rec.model,
            ],
          );
          vehMapByVin.set(rec.vin, vehIns.rows[0]!.id);
          vehiclesCreated += 1;
        } else if (!rec.vin && (rec.make || rec.model || rec.license_plate)) {
          await client.query(
            `INSERT INTO vehicles (
               shop_id, customer_id, vin, vin_check_digit_valid, license_plate, year, make, model
             ) VALUES ($1, $2, NULL, false, $3, $4, $5, $6)`,
            [session.shopId, customerId, rec.license_plate, rec.year, rec.make, rec.model],
          );
          vehiclesCreated += 1;
        }

        if (rec.legacy_ro_number) {
          const customerDisplay = rec.company_name || `${rec.first_name} ${rec.last_name}`.trim();
          await client.query(
            `INSERT INTO legacy_ro_archive (
               shop_id, source_system, legacy_ro_number, vin, customer_name, closed_at, raw_jsonb
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
            [
              session.shopId,
              dbSourceSystem,
              rec.legacy_ro_number,
              rec.vin,
              customerDisplay,
              rec.closed_at,
              JSON.stringify(rec.raw_jsonb),
            ],
          );
          rosArchived += 1;
        }
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'legacy_import',
        entityId: session.shopId,
        action: 'COMMIT_IMPORT',
        after: {
          source_system: dbSourceSystem,
          customersCreated,
          vehiclesCreated,
          rosArchived,
        },
        ipAddress: request.ip,
      });

      return {
        dryRunId: body.dry_run_id ?? randomUUID(),
        committed: true,
        customersCreated,
        vehiclesCreated,
        rosArchived,
        customers_created: customersCreated,
        vehicles_created: vehiclesCreated,
        ros_archived: rosArchived,
        cannedJobsCreated: 0,
        inventoryItemsCreated: 0,
      };
    });

    if (body.dry_run_id) {
      dryRunCache.delete(body.dry_run_id);
    }

    return reply.code(201).send(result);
  });

  app.get('/v1/legacy-archive', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string };
    const q = query.q?.trim();

    const records = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      if (q) {
        const res = await client.query(
          `SELECT id, source_system, legacy_ro_number, vin, customer_name, closed_at, raw_jsonb, created_at
           FROM legacy_ro_archive
           WHERE search_tsv @@ plainto_tsquery('english', $1)
              OR legacy_ro_number ILIKE $2
              OR vin ILIKE $2
              OR customer_name ILIKE $2
           ORDER BY closed_at DESC NULLS LAST, created_at DESC
           LIMIT 100`,
          [q, `%${q}%`],
        );
        return res.rows;
      }

      const res = await client.query(
        `SELECT id, source_system, legacy_ro_number, vin, customer_name, closed_at, raw_jsonb, created_at
         FROM legacy_ro_archive
         ORDER BY closed_at DESC NULLS LAST, created_at DESC
         LIMIT 100`,
      );
      return res.rows;
    });

    return reply.send({ items: records, records });
  });
}
