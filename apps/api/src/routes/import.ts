import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  LegacySourceAdapterSystemSchema,
  normalizeVin,
  validateVinCheckDigit,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { requireAnyPermission } from '../lib/permissions.js';
import { runTenantTx, type AppContext } from '../db.js';

const ImportSourceInputSchema = z.union([
  LegacySourceAdapterSystemSchema,
  z.literal('AUTO'),
]);

const ImportPayloadSchema = z.object({
  source_system: ImportSourceInputSchema.optional().default('AUTO'),
  csv_text: z.string().optional(),
  json_records: z.array(z.record(z.string(), z.unknown())).optional(),
  payload: z.unknown().optional(),
  filename: z.string().optional(),
});

const CommitImportBodySchema = z.object({
  dry_run_id: z.string().optional(),
  source_system: ImportSourceInputSchema.optional(),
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

export const COMPETITOR_IMPORT_PRESETS = [
  {
    id: 'TEKMETRIC',
    label: 'Tekmetric',
    name: 'Tekmetric',
    source_system: 'TEKMETRIC' as const,
    vendor_label: 'Tekmetric CSV Export',
    description: 'Customers, Vehicles, and Repair Order History export from Tekmetric.',
    expected_headers: ['RO #', 'Customer Name', 'Customer Phone', 'Customer Email', 'Vehicle VIN', 'Year', 'Make', 'Model', 'License Plate', 'Closed Date'],
    sample_headers: ['RO #', 'Customer Name', 'Customer Phone', 'Customer Email', 'Vehicle VIN', 'Year', 'Make', 'Model', 'License Plate', 'Closed Date'],
    sample_csv: [
      'RO #,Customer Name,Customer Phone,Customer Email,Vehicle VIN,Year,Make,Model,License Plate,Closed Date',
      'TM-4102,Marcus Vance,(415) 555-0142,marcus@example.com,1HGCV1F34JA028191,2018,Honda,Accord,8ABC123,2026-09-12',
      'TM-4109,Elena Rostova,(415) 555-0194,elena@example.com,4S4BTANC5L3114420,2020,Subaru,Outback,8SUB402,2026-10-04',
    ].join('\n'),
  },
  {
    id: 'SHOPMONKEY',
    label: 'Shopmonkey',
    name: 'Shopmonkey',
    source_system: 'SHOPMONKEY' as const,
    vendor_label: 'Shopmonkey Orders CSV',
    description: 'Orders & Customer/Vehicle CSV export from Shopmonkey.',
    expected_headers: ['Order #', 'First Name', 'Last Name', 'Phone', 'Email', 'VIN', 'Vehicle Year', 'Make', 'Model', 'License Plate', 'Invoice Date'],
    sample_headers: ['Order #', 'First Name', 'Last Name', 'Phone', 'Email', 'VIN', 'Vehicle Year', 'Make', 'Model', 'License Plate', 'Invoice Date'],
    sample_csv: [
      'Order #,First Name,Last Name,Phone,Email,VIN,Vehicle Year,Make,Model,License Plate,Invoice Date',
      'SM-2210,Devon,Keller,(415) 555-0166,devon@example.com,1GKS2CKJ4JR192831,2018,GMC,Yukon,8YKN910,2026-08-22',
    ].join('\n'),
  },
  {
    id: 'SHOP_WARE',
    label: 'Shop-Ware',
    name: 'Shop-Ware',
    source_system: 'SHOP_WARE' as const,
    vendor_label: 'Shop-Ware Work Orders CSV',
    description: 'Work Order customer/vehicle export from Shop-Ware.',
    expected_headers: ['Work Order #', 'Customer Name', 'Mobile', 'Email', 'VIN', 'Year', 'Make', 'Model', 'Unit No', 'Closed At'],
    sample_headers: ['Work Order #', 'Customer Name', 'Mobile', 'Email', 'VIN', 'Year', 'Make', 'Model', 'Unit No', 'Closed At'],
    sample_csv: [
      'Work Order #,Customer Name,Mobile,Email,VIN,Year,Make,Model,Unit No,Closed At',
      'SW-8831,North Bay Fleet,(415) 555-0188,fleet@northbay.example,1GC4YNEY0NF112233,2022,Chevrolet,Silverado 2500HD,TRK-14,2026-10-15',
    ].join('\n'),
  },
  {
    id: 'AUTOLEAP',
    label: 'AutoLeap',
    name: 'AutoLeap',
    source_system: 'AUTOLEAP' as const,
    vendor_label: 'AutoLeap Estimates & Invoices CSV',
    description: 'AutoLeap customer, vehicle, and estimate/invoice CSV export.',
    expected_headers: ['Invoice #', 'Customer Name', 'Mobile Number', 'Customer Email', 'Vehicle VIN', 'Year', 'Make', 'Model', 'Plate', 'Invoice Date'],
    sample_headers: ['Invoice #', 'Customer Name', 'Mobile Number', 'Customer Email', 'Vehicle VIN', 'Year', 'Make', 'Model', 'Plate', 'Invoice Date'],
    sample_csv: [
      'Invoice #,Customer Name,Mobile Number,Customer Email,Vehicle VIN,Year,Make,Model,Plate,Invoice Date',
      'AL-5510,Priya Patel,(415) 555-0177,priya@example.com,JTEBU5JR9M5884412,2021,Toyota,4Runner,8TRD411,2026-10-20',
    ].join('\n'),
  },
  {
    id: 'MITCHELL1',
    label: 'Mitchell 1 Manager SE',
    name: 'Mitchell 1 Manager SE',
    source_system: 'MITCHELL1' as const,
    vendor_label: 'Mitchell 1 ProDemand / Manager SE',
    description: 'Mitchell 1 Manager SE customer/vehicle & invoice CSV export.',
    expected_headers: ['Inv No', 'Cust Name', 'Phone', 'Email', 'VIN', 'Veh Yr', 'Veh Mk', 'Veh Mdl', 'Lic Plate', 'Closed Date'],
    sample_headers: ['Inv No', 'Cust Name', 'Phone', 'Email', 'VIN', 'Veh Yr', 'Veh Mk', 'Veh Mdl', 'Lic Plate', 'Closed Date'],
    sample_csv: [
      'Inv No,Cust Name,Phone,Email,VIN,Veh Yr,Veh Mk,Veh Mdl,Lic Plate,Closed Date',
      'M1-7712,Lucas Bennett,(415) 555-0155,lucas@example.com,1FTFW1E50LFA22901,2020,Ford,F-150,7FRD901,2026-09-29',
    ].join('\n'),
  },
  {
    id: 'RO_WRITER',
    label: 'R.O. Writer',
    name: 'R.O. Writer',
    source_system: 'RO_WRITER' as const,
    vendor_label: 'R.O. Writer Ticket CSV',
    description: 'R.O. Writer customer, vehicle, and repair ticket CSV export.',
    expected_headers: ['RO No', 'Customer Name', 'Telephone', 'Email', 'VIN', 'Year', 'Make', 'Model', 'Tag', 'Date'],
    sample_headers: ['RO No', 'Customer Name', 'Telephone', 'Email', 'VIN', 'Year', 'Make', 'Model', 'Tag', 'Date'],
    sample_csv: [
      'RO No,Customer Name,Telephone,Email,VIN,Year,Make,Model,Tag,Date',
      'RW-3041,Hannah Kim,(415) 555-0133,hannah@example.com,KM8J3CA46KU908812,2019,Hyundai,Tucson,8HYN202,2026-10-08',
    ].join('\n'),
  },
  {
    id: 'CSV_JSON',
    label: 'Generic CSV / JSON',
    name: 'Generic CSV / JSON',
    source_system: 'CSV_JSON' as const,
    vendor_label: 'Standard OpenMechanic CSV/JSON',
    description: 'Flexible column matching for spreadsheets and custom legacy exports.',
    expected_headers: ['first_name', 'last_name', 'phone', 'email', 'vin', 'year', 'make', 'model', 'license_plate', 'legacy_ro_number'],
    sample_headers: ['first_name', 'last_name', 'phone', 'email', 'vin', 'year', 'make', 'model', 'license_plate', 'legacy_ro_number'],
    sample_csv: [
      'first_name,last_name,phone,email,vin,year,make,model,license_plate,legacy_ro_number',
      'Alex,Rivera,(415) 555-0199,alex@example.com,1HGCM82633A004352,2003,Honda,Accord,6XYZ900,100',
    ].join('\n'),
  },
] as const;

export function detectCompetitorPreset(
  headers: string[],
): z.infer<typeof LegacySourceAdapterSystemSchema> {
  const norm = new Set(headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, '')));
  const hasAny = (...keys: string[]) => keys.some((k) => norm.has(k));

  if (hasAny('workorder', 'workordernumber', 'wonumber', 'servicewriter', 'unitno')) {
    return 'SHOP_WARE';
  }
  if (hasAny('mobilenumber', 'customeremail', 'autoleap') || (norm.has('invoice') && norm.has('vehiclevin'))) {
    return 'AUTOLEAP';
  }
  if (hasAny('invno', 'custname', 'vehyr', 'vehmk', 'vehmdl', 'licplate')) {
    return 'MITCHELL1';
  }
  if (hasAny('repairordernumber', 'vehiclevin', 'jobtitle', 'laborhours') || (norm.has('ro') && norm.has('customerphone'))) {
    return 'TEKMETRIC';
  }
  if (hasAny('order', 'ordernumber', 'shopmonkey') || (norm.has('firstname') && norm.has('vehicleyear'))) {
    return 'SHOPMONKEY';
  }
  if (hasAny('rono', 'ticketno', 'custid', 'rowriter')) {
    return 'RO_WRITER';
  }
  return 'CSV_JSON';
}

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
    const fullName = pickField(raw, ['customer_name', 'cust_name', 'customer', 'full_name', 'name']);
    let firstName = pickField(raw, ['first_name', 'firstname', 'first', 'cust_first']);
    let lastName = pickField(raw, ['last_name', 'lastname', 'last', 'cust_last']);
    const companyName = pickField(raw, ['company_name', 'company', 'fleet_name', 'business_name']);

    if ((!firstName || !lastName) && fullName) {
      const parts = fullName.split(/\s+/);
      firstName = firstName ?? parts[0] ?? 'Imported';
      lastName = lastName ?? (parts.slice(1).join(' ') || 'Customer');
    }
    firstName = firstName ?? companyName ?? 'Imported';
    lastName = lastName ?? 'Customer';

    const phone = normalizePhoneE164(
      pickField(raw, ['phone_e164', 'phone', 'customer_phone', 'mobile_number', 'mobile', 'cell', 'telephone']),
    );
    const email = pickField(raw, ['email', 'customer_email', 'email_address']);
    const rawVin = pickField(raw, ['vin', 'vehicle_vin', 'veh_vin']);
    const vin = rawVin ? normalizeVin(rawVin) : null;
    if (vin && vin.length === 17 && !validateVinCheckDigit(vin)) {
      warnings.push(`Row ${i + 1}: VIN ${vin} failed ISO 3779 check digit validation (kept verbatim)`);
    }

    const yearStr = pickField(raw, ['year', 'model_year', 'vehicle_year', 'veh_yr']);
    const yearNum = yearStr ? Number.parseInt(yearStr, 10) : null;
    const year = yearNum && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
    const make = pickField(raw, ['make', 'vehicle_make', 'veh_mk']);
    const model = pickField(raw, ['model', 'vehicle_model', 'veh_mdl']);
    const licensePlate = pickField(raw, ['license_plate', 'lic_plate', 'plate', 'tag']);
    const legacyRoNumber = pickField(raw, [
      'legacy_ro_number',
      'ro_number',
      'ro_no',
      'ro',
      'work_order',
      'wo_number',
      'invoice_number',
      'inv_no',
      'order_number',
      'ticket_no',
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
  if (src === 'CSV_JSON' || src === 'SHOP_WARE' || src === 'AUTOLEAP') {
    return 'CSV';
  }
  return src;
}

export function registerImportRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/import/presets', async (request, reply) => {
    requireAuth(request, ctx.config);
    return reply.send({ presets: COMPETITOR_IMPORT_PRESETS });
  });

  app.post('/v1/import/dry-run', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, [
      'shop.backups_import',
      'ro.estimate_write',
      'parts.inventory_manage',
      'accounting.closeout_tax',
    ]);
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

    const headers = Object.keys(rawRows[0] ?? {});
    const detectedPreset = detectCompetitorPreset(headers);
    const effectiveSourceSystem: z.infer<typeof LegacySourceAdapterSystemSchema> =
      body.source_system !== 'CSV_JSON' && body.source_system !== 'AUTO'
        ? body.source_system
        : detectedPreset;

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
      let duplicateVinCount = 0;
      let duplicatePhoneCount = 0;

      const annotatedPreviewRows: Array<
        NormalizedLegacyRecord & {
          dedup_action: 'CREATE' | 'MERGE';
          customer_dedup_action: 'CREATE' | 'MERGE';
          vehicle_dedup_action: 'CREATE' | 'MERGE';
        }
      > = [];

      for (const rec of records) {
        const phoneDup = Boolean(rec.phone_e164 && seenPhones.has(rec.phone_e164));
        const emailDup = Boolean(rec.email && seenEmails.has(rec.email.toLowerCase()));
        if (phoneDup) duplicatePhoneCount += 1;

        const custHit = phoneDup || emailDup;
        if (custHit) {
          customersMatched += 1;
        } else {
          customersToCreate += 1;
          if (rec.phone_e164) seenPhones.add(rec.phone_e164);
          if (rec.email) seenEmails.add(rec.email.toLowerCase());
        }

        let vehHit = false;
        if (rec.vin) {
          if (seenVins.has(rec.vin)) {
            vehiclesMatched += 1;
            duplicateVinCount += 1;
            vehHit = true;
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

        if (annotatedPreviewRows.length < 15) {
          const customerAction = custHit ? 'MERGE' : 'CREATE';
          const vehicleAction = vehHit ? 'MERGE' : 'CREATE';
          annotatedPreviewRows.push({
            ...rec,
            dedup_action: custHit || vehHit ? 'MERGE' : 'CREATE',
            customer_dedup_action: customerAction,
            vehicle_dedup_action: vehicleAction,
          });
        }
      }

      const dbSource = mapSourceSystemToDb(effectiveSourceSystem);
      return {
        dryRunId,
        dry_run_id: dryRunId,
        sourceSystem: dbSource,
        source_system: effectiveSourceSystem,
        detected_source_system: detectedPreset,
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
        duplicate_vin_count: duplicateVinCount,
        duplicate_phone_count: duplicatePhoneCount,
        cannedJobsToCreate: 0,
        inventoryItemsToCreate: 0,
        warnings,
        errors: [] as string[],
        preview_rows: annotatedPreviewRows,
      };
    });

    dryRunCache.set(dryRunId, {
      shopId: session.shopId,
      sourceSystem: effectiveSourceSystem,
      records,
      createdAt: Date.now(),
    });

    return reply.send(summary);
  });

  app.post('/v1/import/commit', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireAnyPermission(session, [
      'shop.backups_import',
      'ro.estimate_write',
      'parts.inventory_manage',
      'accounting.closeout_tax',
    ]);
    const body = CommitImportBodySchema.parse(request.body ?? {});

    let records: NormalizedLegacyRecord[] = [];
    let sourceSystem: z.infer<typeof LegacySourceAdapterSystemSchema> =
      body.source_system && body.source_system !== 'AUTO' ? body.source_system : 'CSV_JSON';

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
      if ((!body.source_system || body.source_system === 'AUTO') && rawRows.length > 0) {
        sourceSystem = detectCompetitorPreset(Object.keys(rawRows[0] ?? {}));
      }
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
