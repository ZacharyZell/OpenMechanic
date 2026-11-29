import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import {
  CommercialProviderStatusSchema,
  ExternalDeepLinkLauncher,
  NhtsaRecallRecordSchema,
  NhtsaSyncRunSchema,
  NhtsaTsbRecordSchema,
  NhtsaVehicleProvider,
  TriggerNhtsaSyncBodySchema,
  UnifiedLaborEntrySchema,
  UnifiedLaborSearchResponseSchema,
  UpsertNhtsaSyncScheduleBodySchema,
  VehicleDossierResponseSchema,
  VehicleServiceSpecRecordSchema,
  evaluateMaintenanceIntervals,
  type CommercialLaborProvider,
  type CommercialProviderStatus,
  type MaintenanceIntervalInput,
  type NhtsaRecallRecordDto,
  type NhtsaSyncRunDto,
  type NhtsaTsbRecordDto,
  type RecallAlert,
  type UnifiedLaborEntry,
  type VehicleDataProvider,
  type VehicleServiceSpecRecord,
} from '@openmechanic/contracts';
import { appendAuditLog, ApiError, requireAuth, requireRoles } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';
import { loadDecryptedIntegrationCredentials, maskSecretValue } from './integrations.js';
import type { NhtsaComplaintsFetcher } from './job-intel.js';

const DEFAULT_NHTSA_ODI_TSB_URL =
  'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt';

interface ParsedTsbRecord {
  tsbId: string;
  nhtsaId: string | null;
  documentId: string | null;
  make: string;
  model: string;
  modelYear: number | null;
  component: string | null;
  summary: string;
  issueDate: string | null;
  mfrCommType: string | null;
  sourceUrl: string;
}

export function assertAllowedNhtsaFeedUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError(400, 'INVALID_FEED_URL', `Invalid NHTSA feed URL: ${rawUrl}`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname.toLowerCase() !== 'static.nhtsa.gov' ||
    (parsed.port !== '' && parsed.port !== '443') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    !parsed.pathname.startsWith('/odi/ffdd/')
  ) {
    throw new ApiError(
      400,
      'INVALID_FEED_URL',
      'feed_url must target https://static.nhtsa.gov/odi/ffdd/ without credentials or custom ports',
    );
  }
  return parsed;
}

async function defaultFetchNhtsaComplaints(ymm: {
  make: string;
  model: string;
  year: number;
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const url = `https://api.nhtsa.gov/complaints/complaintsByVehicle?make=${encodeURIComponent(
      ymm.make,
    )}&model=${encodeURIComponent(ymm.model)}&modelYear=${ymm.year}`;
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ components?: string; summary?: string; crash?: boolean; fire?: boolean }>;
    };
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function splitLineDelimiter(line: string, delimiter: '\t' | '|' | ','): string[] {
  if (delimiter !== ',') {
    return line.split(delimiter).map((s) => s.trim());
  }
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function parseNhtsaTsbFeedText(
  rawText: string,
  sourceUrl: string,
  maxRecords: number,
  filter: { make?: string; model?: string; year?: number },
): {
  totalLinesRead: number;
  skippedMalformedCount: number;
  records: ParsedTsbRecord[];
} {
  const lines = rawText.split(/\r?\n/);
  let delimiter: '\t' | '|' | ',' = '\t';
  let headerMap: Map<string, number> | null = null;
  let totalLinesRead = 0;
  let skippedMalformedCount = 0;
  const records: ParsedTsbRecord[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    totalLinesRead += 1;

    if (totalLinesRead === 1) {
      if (line.includes('\t')) delimiter = '\t';
      else if (line.includes('|')) delimiter = '|';
      else if (line.includes(',')) delimiter = ',';
      const firstCols = splitLineDelimiter(line, delimiter);
      const upperCols = firstCols.map((c) => c.toUpperCase());
      if (upperCols.some((c) => c.includes('NHTSA') || c.includes('TSB') || c.includes('MAKE'))) {
        headerMap = new Map(upperCols.map((c, idx) => [c, idx]));
        continue;
      }
    }

    const cols = splitLineDelimiter(line, delimiter);
    const getCol = (names: string[], fallbackIdx: number): string => {
      if (headerMap) {
        for (const n of names) {
          const idx = headerMap.get(n);
          if (idx !== undefined && cols[idx] !== undefined) return cols[idx]!;
        }
      }
      return cols[fallbackIdx] ?? '';
    };

    const nhtsaId = getCol(['NHTSA_ID', 'NHTSAID', 'ODI_ID'], 0) || null;
    const tsbId = getCol(['TSB_ID', 'BULNO', 'DOCUMENT_ID', 'DOC_ID'], 1) || nhtsaId || '';
    const issueDate = getCol(['DATE_REC', 'ISSUE_DATE', 'BULLETIN_DATE'], 2) || null;
    const mfrCommType = getCol(['MFR_COMM_TYPE', 'COMM_TYPE'], 3) || null;
    const make = getCol(['MAKE', 'MAKETXT'], 6).trim().toUpperCase();
    const model = getCol(['MODEL', 'MODELTXT'], 7).trim().toUpperCase();
    const yearStr = getCol(['MODEL_YEAR', 'YEARTXT', 'YEAR'], 8).trim();
    const component = getCol(['COMPONENT', 'COMPNAME'], 9) || null;
    const summary = getCol(['SUMMARY', 'DESCR'], 10).trim();
    const documentId = getCol(['DOCUMENT_ID', 'DOC_ID'], 1) || tsbId || null;

    if (!tsbId || !make || !model || !summary) {
      skippedMalformedCount += 1;
      continue;
    }

    const parsedYear =
      yearStr && /^\d{4}$/.test(yearStr) && Number(yearStr) >= 1900 && Number(yearStr) <= 2100
        ? Number(yearStr)
        : null;

    if (filter.make && make !== filter.make.trim().toUpperCase()) continue;
    if (filter.model && model !== filter.model.trim().toUpperCase()) continue;
    if (filter.year !== undefined && parsedYear !== filter.year) continue;

    records.push({
      tsbId,
      nhtsaId,
      documentId,
      make,
      model,
      modelYear: parsedYear,
      component,
      summary,
      issueDate,
      mfrCommType,
      sourceUrl,
    });

    if (records.length >= maxRecords) break;
  }

  return { totalLinesRead, skippedMalformedCount, records };
}

async function upsertNhtsaTsbBatch(
  client: PoolClient,
  records: readonly ParsedTsbRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  const dedup = new Map<string, ParsedTsbRecord>();
  for (const r of records) {
    const key = `${r.make.toLowerCase()}|${r.model.toLowerCase()}|${r.modelYear ?? 0}|${r.tsbId}|${r.nhtsaId ?? ''}`;
    dedup.set(key, r);
  }
  const unique = Array.from(dedup.values());

  const res = await client.query<{ id: string }>(
    `INSERT INTO public.nhtsa_tsb_records (
       tsb_id, nhtsa_id, document_id, make, model, model_year,
       component, summary, issue_date, mfr_comm_type, source_url
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[],
       $7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
     )
     ON CONFLICT (lower(make), lower(model), coalesce(model_year, 0), tsb_id, coalesce(nhtsa_id, ''))
     DO UPDATE SET
       document_id = COALESCE(EXCLUDED.document_id, public.nhtsa_tsb_records.document_id),
       component = COALESCE(EXCLUDED.component, public.nhtsa_tsb_records.component),
       summary = EXCLUDED.summary,
       issue_date = COALESCE(EXCLUDED.issue_date, public.nhtsa_tsb_records.issue_date),
       mfr_comm_type = COALESCE(EXCLUDED.mfr_comm_type, public.nhtsa_tsb_records.mfr_comm_type),
       source_url = EXCLUDED.source_url,
       updated_at = now()
     RETURNING id`,
    [
      unique.map((r) => r.tsbId),
      unique.map((r) => r.nhtsaId),
      unique.map((r) => r.documentId),
      unique.map((r) => r.make),
      unique.map((r) => r.model),
      unique.map((r) => r.modelYear),
      unique.map((r) => r.component),
      unique.map((r) => r.summary),
      unique.map((r) => r.issueDate),
      unique.map((r) => r.mfrCommType),
      unique.map((r) => r.sourceUrl),
    ],
  );
  return res.rowCount ?? unique.length;
}

async function upsertNhtsaRecallsBatch(
  client: PoolClient,
  ymm: { make: string; model: string; year: number },
  recalls: readonly RecallAlert[],
): Promise<number> {
  if (recalls.length === 0) return 0;
  const dedup = new Map<string, RecallAlert>();
  for (const r of recalls) {
    if (r.campaignNumber) dedup.set(r.campaignNumber, r);
  }
  const unique = Array.from(dedup.values());
  if (unique.length === 0) return 0;

  const res = await client.query(
    `INSERT INTO public.nhtsa_recall_records (
       make, model, model_year, campaign_number, component, summary,
       consequence, remedy, report_received_date, park_it, park_outside, fetched_at
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::text[], $3::int[], $4::text[], $5::text[], $6::text[],
       $7::text[], $8::text[], $9::text[], $10::boolean[], $11::boolean[], $12::timestamptz[]
     )
     ON CONFLICT (lower(make), lower(model), model_year, campaign_number)
     DO UPDATE SET
       component = EXCLUDED.component,
       summary = EXCLUDED.summary,
       consequence = EXCLUDED.consequence,
       remedy = EXCLUDED.remedy,
       report_received_date = EXCLUDED.report_received_date,
       park_it = EXCLUDED.park_it,
       park_outside = EXCLUDED.park_outside,
       fetched_at = EXCLUDED.fetched_at,
       updated_at = now()`,
    [
      unique.map(() => ymm.make.trim().toUpperCase()),
      unique.map(() => ymm.model.trim().toUpperCase()),
      unique.map(() => ymm.year),
      unique.map((r) => r.campaignNumber),
      unique.map((r) => r.component),
      unique.map((r) => r.summary),
      unique.map((r) => r.consequence ?? null),
      unique.map((r) => r.remedy ?? null),
      unique.map((r) => r.reportReceivedDate ?? null),
      unique.map((r) => Boolean(r.parkIt)),
      unique.map((r) => Boolean(r.parkOutside)),
      unique.map(() => new Date().toISOString()),
    ],
  );
  return res.rowCount ?? unique.length;
}

function formatSpecRecord(r: Record<string, unknown>): VehicleServiceSpecRecord {
  return VehicleServiceSpecRecordSchema.parse({
    id: r.id,
    year_from: r.year_from !== null && r.year_from !== undefined ? Number(r.year_from) : null,
    year_to: r.year_to !== null && r.year_to !== undefined ? Number(r.year_to) : null,
    make: String(r.make),
    model: String(r.model),
    engine: (r.engine as string | null) ?? null,
    oil_viscosity: (r.oil_viscosity as string | null) ?? null,
    oil_capacity_quarts: (r.oil_capacity_quarts as string | null) ?? null,
    oil_filter_part: (r.oil_filter_part as string | null) ?? null,
    drain_plug_torque_ft_lb:
      r.drain_plug_torque_ft_lb !== null && r.drain_plug_torque_ft_lb !== undefined
        ? Number(r.drain_plug_torque_ft_lb)
        : null,
    lug_nut_torque_ft_lb:
      r.lug_nut_torque_ft_lb !== null && r.lug_nut_torque_ft_lb !== undefined
        ? Number(r.lug_nut_torque_ft_lb)
        : null,
    tire_psi_front:
      r.tire_psi_front !== null && r.tire_psi_front !== undefined ? Number(r.tire_psi_front) : null,
    tire_psi_rear:
      r.tire_psi_rear !== null && r.tire_psi_rear !== undefined ? Number(r.tire_psi_rear) : null,
    coolant_spec: (r.coolant_spec as string | null) ?? null,
    transmission_fluid_spec: (r.transmission_fluid_spec as string | null) ?? null,
    brake_fluid_spec: (r.brake_fluid_spec as string | null) ?? null,
    fuel_type: (r.fuel_type as string | null) ?? null,
    spark_plug_gap_in: (r.spark_plug_gap_in as string | null) ?? null,
    battery_bci_group: (r.battery_bci_group as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    created_at: r.created_at ? new Date(String(r.created_at)).toISOString() : undefined,
    updated_at: r.updated_at ? new Date(String(r.updated_at)).toISOString() : undefined,
  });
}

function formatTsbRow(r: Record<string, unknown>): NhtsaTsbRecordDto {
  return NhtsaTsbRecordSchema.parse({
    id: r.id,
    tsb_id: String(r.tsb_id),
    nhtsa_id: (r.nhtsa_id as string | null) ?? null,
    document_id: (r.document_id as string | null) ?? null,
    make: String(r.make),
    model: String(r.model),
    model_year: r.model_year !== null && r.model_year !== undefined ? Number(r.model_year) : null,
    component: (r.component as string | null) ?? null,
    summary: String(r.summary),
    issue_date: (r.issue_date as string | null) ?? null,
    mfr_comm_type: (r.mfr_comm_type as string | null) ?? null,
    source_url: (r.source_url as string | null) ?? null,
  });
}

function formatRecallRow(r: Record<string, unknown>): NhtsaRecallRecordDto {
  return NhtsaRecallRecordSchema.parse({
    id: r.id as string | undefined,
    make: String(r.make),
    model: String(r.model),
    model_year: Number(r.model_year),
    campaign_number: String(r.campaign_number),
    component: String(r.component),
    summary: String(r.summary),
    consequence: (r.consequence as string | null) ?? null,
    remedy: (r.remedy as string | null) ?? null,
    report_received_date: (r.report_received_date as string | null) ?? null,
    park_it: Boolean(r.park_it),
    park_outside: Boolean(r.park_outside),
    fetched_at: r.fetched_at ? new Date(String(r.fetched_at)).toISOString() : undefined,
  });
}

function formatSyncRunRow(r: Record<string, unknown>): NhtsaSyncRunDto {
  return NhtsaSyncRunSchema.parse({
    id: r.id,
    shop_id: (r.shop_id as string | null) ?? null,
    feed_url: String(r.feed_url),
    status: r.status,
    total_lines_read: Number(r.total_lines_read ?? 0),
    parsed_count: Number(r.parsed_count ?? 0),
    upserted_count: Number(r.upserted_count ?? 0),
    skipped_malformed_count: Number(r.skipped_malformed_count ?? 0),
    error_message: (r.error_message as string | null) ?? null,
    started_at: new Date(String(r.started_at)).toISOString(),
    finished_at: r.finished_at ? new Date(String(r.finished_at)).toISOString() : null,
  });
}

export async function resolveCommercialLaborStatuses(
  client: PoolClient,
  ctx: AppContext,
  shopId: string,
): Promise<
  Array<{
    provider: CommercialLaborProvider;
    name: string;
    configured: boolean;
    masked_preview: string | null;
    creds: Record<string, string> | null;
    missing_fields: string[];
  }>
> {
  const defs: Array<{ provider: CommercialLaborProvider; name: string }> = [
    { provider: 'motor_daas', name: 'MOTOR DaaS Estimated Work Times' },
    { provider: 'autodata', name: 'Autodata Repair Times' },
    { provider: 'haynespro', name: 'HaynesPro WorkshopData' },
  ];

  const out = [];
  for (const def of defs) {
    const dbCreds = await loadDecryptedIntegrationCredentials(client, ctx, shopId, def.provider).catch(
      () => null,
    );
    const merged: Record<string, string> = { ...(dbCreds ?? {}) };
    if (def.provider === 'motor_daas') {
      if (!merged['api_key'] && !merged['apiKey'] && process.env['MOTOR_DAAS_API_KEY']) {
        merged['api_key'] = process.env['MOTOR_DAAS_API_KEY']!;
      }
      if (!merged['partner_id'] && !merged['partnerId'] && process.env['MOTOR_DAAS_PARTNER_ID']) {
        merged['partner_id'] = process.env['MOTOR_DAAS_PARTNER_ID']!;
      }
      const hasKey = Boolean((merged['api_key'] || merged['apiKey'])?.trim());
      const hasPartner = Boolean(
        (merged['partner_id'] || merged['partnerId'] || merged['secret_key'])?.trim(),
      );
      const missing: string[] = [];
      if (!hasKey) missing.push('api_key');
      if (!hasPartner) missing.push('partner_id');
      const configured = missing.length === 0;
      out.push({
        provider: def.provider,
        name: def.name,
        configured,
        masked_preview: configured
          ? maskSecretValue(merged['api_key'] || merged['apiKey'])
          : null,
        creds: configured ? merged : null,
        missing_fields: missing,
      });
    } else if (def.provider === 'autodata') {
      if (!merged['api_key'] && !merged['apiKey'] && process.env['AUTODATA_API_KEY']) {
        merged['api_key'] = process.env['AUTODATA_API_KEY']!;
      }
      if (!merged['client_id'] && !merged['clientId'] && process.env['AUTODATA_CLIENT_ID']) {
        merged['client_id'] = process.env['AUTODATA_CLIENT_ID']!;
      }
      if (!merged['client_secret'] && !merged['clientSecret'] && process.env['AUTODATA_CLIENT_SECRET']) {
        merged['client_secret'] = process.env['AUTODATA_CLIENT_SECRET']!;
      }
      const hasKey = Boolean((merged['api_key'] || merged['apiKey'])?.trim());
      const hasOAuth = Boolean(
        (merged['client_id'] || merged['clientId'])?.trim() &&
          (merged['client_secret'] || merged['clientSecret'])?.trim(),
      );
      const configured = hasKey || hasOAuth;
      out.push({
        provider: def.provider,
        name: def.name,
        configured,
        masked_preview: configured
          ? maskSecretValue(merged['api_key'] || merged['apiKey'] || merged['client_id'])
          : null,
        creds: configured ? merged : null,
        missing_fields: configured ? [] : ['api_key'],
      });
    } else {
      if (!merged['api_key'] && !merged['apiKey'] && process.env['HAYNESPRO_API_KEY']) {
        merged['api_key'] = process.env['HAYNESPRO_API_KEY']!;
      }
      if (!merged['distributor_id'] && !merged['distributorId'] && process.env['HAYNESPRO_DISTRIBUTOR_ID']) {
        merged['distributor_id'] = process.env['HAYNESPRO_DISTRIBUTOR_ID']!;
      }
      const hasKey = Boolean((merged['api_key'] || merged['apiKey'])?.trim());
      const hasDist = Boolean(
        (merged['distributor_id'] || merged['distributorId'] || merged['username'])?.trim(),
      );
      const missing: string[] = [];
      if (!hasKey) missing.push('api_key');
      if (!hasDist) missing.push('distributor_id');
      const configured = missing.length === 0;
      out.push({
        provider: def.provider,
        name: def.name,
        configured,
        masked_preview: configured
          ? maskSecretValue(merged['api_key'] || merged['apiKey'])
          : null,
        creds: configured ? merged : null,
        missing_fields: missing,
      });
    }
  }
  return out;
}

export function registerDataHubRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  nhtsaProvider: VehicleDataProvider = new NhtsaVehicleProvider({ timeoutMs: 2500 }),
  complaintsFetcher: NhtsaComplaintsFetcher = defaultFetchNhtsaComplaints,
  tsbFeedFetcher: typeof fetch = fetch,
): void {
  app.get('/v1/data-hub/specs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      q?: string;
      make?: string;
      model?: string;
      year?: string;
      fuel_type?: string;
      limit?: string;
      offset?: string;
    };

    const limit = Math.min(150, Math.max(1, Number(query.limit ?? 50) || 50));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const yearNum =
      query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.make?.trim()) {
        params.push(query.make.trim().toLowerCase());
        clauses.push(`lower(make) = $${params.length}`);
      }
      if (query.model?.trim()) {
        params.push(query.model.trim().toLowerCase());
        clauses.push(`lower(model) = $${params.length}`);
      }
      if (yearNum !== null) {
        params.push(yearNum);
        clauses.push(
          `(year_from IS NULL OR year_from <= $${params.length}) AND (year_to IS NULL OR year_to >= $${params.length})`,
        );
      }
      if (query.fuel_type?.trim()) {
        params.push(query.fuel_type.trim().toLowerCase());
        clauses.push(`lower(COALESCE(fuel_type, '')) = $${params.length}`);
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(make ILIKE $${params.length} OR model ILIKE $${params.length} OR COALESCE(engine, '') ILIKE $${params.length} OR COALESCE(oil_viscosity, '') ILIKE $${params.length} OR COALESCE(transmission_fluid_spec, '') ILIKE $${params.length})`,
        );
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const countRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM vehicle_service_specs ${whereSql}`,
        params,
      );
      const listRes = await client.query(
        `SELECT * FROM vehicle_service_specs ${whereSql}
         ORDER BY make ASC, model ASC, year_to DESC NULLS LAST, engine ASC NULLS LAST
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      );

      const total = Number(countRes.rows[0]?.total ?? '0');
      const items = listRes.rows.map((r) => formatSpecRecord(r));
      return {
        total,
        limit,
        offset,
        has_more: offset + items.length < total,
        items,
      };
    });

    return reply.send(data);
  });

  app.get('/v1/data-hub/tsbs', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      make?: string;
      model?: string;
      year?: string;
      component?: string;
      q?: string;
      limit?: string;
    };

    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 50) || 50));
    const yearNum =
      query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;

    const data = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const clauses: string[] = [];
      const params: unknown[] = [];

      if (query.make?.trim()) {
        params.push(query.make.trim().toLowerCase());
        clauses.push(`lower(make) = $${params.length}`);
      }
      if (query.model?.trim()) {
        params.push(query.model.trim().toLowerCase());
        clauses.push(`lower(model) = $${params.length}`);
      }
      if (yearNum !== null) {
        params.push(yearNum);
        clauses.push(`(model_year IS NULL OR model_year = $${params.length})`);
      }
      if (query.component?.trim()) {
        params.push(`%${query.component.trim()}%`);
        clauses.push(`COALESCE(component, '') ILIKE $${params.length}`);
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`);
        clauses.push(
          `(summary ILIKE $${params.length} OR tsb_id ILIKE $${params.length} OR COALESCE(component, '') ILIKE $${params.length})`,
        );
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const tsbRes = await client.query(
        `SELECT * FROM nhtsa_tsb_records ${whereSql}
         ORDER BY model_year DESC NULLS LAST, issue_date DESC NULLS LAST, created_at DESC
         LIMIT $${params.length + 1}`,
        [...params, limit],
      );
      const runRes = await client.query(
        `SELECT * FROM nhtsa_sync_runs ORDER BY started_at DESC LIMIT 1`,
      );

      return {
        items: tsbRes.rows.map((r) => formatTsbRow(r)),
        last_sync_run: runRes.rows[0] ? formatSyncRunRow(runRes.rows[0]) : null,
      };
    });

    return reply.send(data);
  });

  app.post('/v1/data-hub/nhtsa/sync', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER']);
    const body = TriggerNhtsaSyncBodySchema.parse(request.body ?? {});
    const feedUrl = body.feed_url ?? DEFAULT_NHTSA_ODI_TSB_URL;
    assertAllowedNhtsaFeedUrl(feedUrl);

    const runId = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO nhtsa_sync_runs (shop_id, triggered_by_user_id, feed_url, status)
         VALUES ($1, $2, $3, 'RUNNING')
         RETURNING id`,
        [session.shopId, session.userId, feedUrl],
      );
      return ins.rows[0]!.id;
    });

    let totalLinesRead = 0;
    let parsedCount = 0;
    let upsertedCount = 0;
    let skippedMalformedCount = 0;
    let recallsRefreshed = 0;

    try {
      let currentUrl = feedUrl;
      let res: Response | null = null;
      for (let hop = 0; hop <= 2; hop += 1) {
        assertAllowedNhtsaFeedUrl(currentUrl);
        res = await tsbFeedFetcher(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'text/plain, text/tab-separated-values, */*' },
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc || hop === 2) {
            throw new ApiError(400, 'INVALID_FEED_URL', 'Blocked unsafe or excessive NHTSA feed redirect');
          }
          currentUrl = new URL(loc, currentUrl).toString();
          assertAllowedNhtsaFeedUrl(currentUrl);
          continue;
        }
        break;
      }

      if (!res || !res.ok) {
        throw new ApiError(502, 'NHTSA_FEED_FETCH_FAILED', `NHTSA feed HTTP ${res?.status ?? 0}`);
      }

      const text = await res.text();
      const parsed = parseNhtsaTsbFeedText(text, feedUrl, body.max_records, {
        make: body.make,
        model: body.model,
        year: body.year,
      });
      totalLinesRead = parsed.totalLinesRead;
      parsedCount = parsed.records.length;
      skippedMalformedCount = parsed.skippedMalformedCount;

      let recallAlerts: RecallAlert[] = [];
      if (body.sync_recalls && body.make && body.model && body.year) {
        const safety = await nhtsaProvider
          .getSafetyAlerts({ make: body.make, model: body.model, year: body.year })
          .catch(() => null);
        if (safety?.recalls) recallAlerts = safety.recalls;
      }

      const syncRun = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
        for (let i = 0; i < parsed.records.length; i += 250) {
          upsertedCount += await upsertNhtsaTsbBatch(client, parsed.records.slice(i, i + 250));
        }

        if (recallAlerts.length > 0 && body.make && body.model && body.year) {
          recallsRefreshed = await upsertNhtsaRecallsBatch(
            client,
            { make: body.make, model: body.model, year: body.year },
            recallAlerts,
          );
        }

        const upd = await client.query(
          `UPDATE nhtsa_sync_runs
           SET status = 'SUCCEEDED',
               total_lines_read = $1,
               parsed_count = $2,
               upserted_count = $3,
               skipped_malformed_count = $4,
               finished_at = now()
           WHERE id = $5
           RETURNING *`,
          [totalLinesRead, parsedCount, upsertedCount, skippedMalformedCount, runId],
        );

        await appendAuditLog(client, {
          shopId: session.shopId,
          actorUserId: session.userId,
          actorRole: session.roleCode,
          entityType: 'nhtsa_sync_run',
          entityId: runId,
          action: 'SYNC_NHTSA_DATA_HUB',
          after: {
            feed_url: feedUrl,
            parsed_count: parsedCount,
            upserted_count: upsertedCount,
            recalls_refreshed: recallsRefreshed,
          },
          ipAddress: request.ip,
        });

        return formatSyncRunRow(upd.rows[0]!);
      });

      ctx.events.publish(session.shopId, 'data_hub.updated', { syncRunId: runId });
      return reply.send({ sync_run: syncRun, recalls_refreshed: recallsRefreshed });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'NHTSA TSB sync failed';
      await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
        await client.query(
          `UPDATE nhtsa_sync_runs
           SET status = 'FAILED',
               total_lines_read = $1,
               parsed_count = $2,
               upserted_count = $3,
               skipped_malformed_count = $4,
               error_message = $5,
               finished_at = now()
           WHERE id = $6`,
          [totalLinesRead, parsedCount, upsertedCount, skippedMalformedCount, msg, runId],
        );
      });
      throw err;
    }
  });

  app.get('/v1/data-hub/dossier', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      ro_id?: string;
      vehicle_id?: string;
      year?: string;
      make?: string;
      model?: string;
      engine?: string;
      fuel_type?: string;
      vin?: string;
      mileage?: string;
      q?: string;
      dtc?: string;
    };

    const dbPart = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      let vehicleId: string | null = query.vehicle_id ?? null;
      let year: number | null =
        query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;
      let make = query.make?.trim() || null;
      let model = query.model?.trim() || null;
      let engine = query.engine?.trim() || null;
      let vin = query.vin?.trim() || null;
      let mileage: number | null =
        query.mileage && Number.isFinite(Number(query.mileage)) && Number(query.mileage) >= 0
          ? Math.trunc(Number(query.mileage))
          : null;
      let dtc = query.dtc?.trim().toUpperCase() || null;

      if (query.ro_id) {
        const roRes = await client.query<{
          vehicle_id: string;
          odometer_in: number | null;
          year: number | null;
          make: string | null;
          model: string | null;
          engine: string | null;
          vin: string | null;
          odometer_last: number | null;
        }>(
          `SELECT ro.vehicle_id, ro.odometer_in, v.year, v.make, v.model, v.engine, v.vin, v.odometer_last
           FROM repair_orders ro
           JOIN vehicles v ON v.id = ro.vehicle_id
           WHERE ro.id = $1`,
          [query.ro_id],
        );
        const r = roRes.rows[0];
        if (!r) throw new ApiError(404, 'RO_NOT_FOUND', 'Repair order not found');
        vehicleId = r.vehicle_id;
        year = year ?? r.year;
        make = make ?? r.make;
        model = model ?? r.model;
        engine = engine ?? r.engine;
        vin = vin ?? r.vin;
        mileage = mileage ?? r.odometer_in ?? r.odometer_last ?? null;
        if (!dtc) {
          const dtcRes = await client.query<{ code: string }>(
            'SELECT code FROM inspection_dtcs WHERE ro_id = $1 ORDER BY created_at ASC LIMIT 1',
            [query.ro_id],
          );
          dtc = dtcRes.rows[0]?.code ?? null;
        }
      } else if (query.vehicle_id) {
        const vehRes = await client.query<{
          id: string;
          year: number | null;
          make: string | null;
          model: string | null;
          engine: string | null;
          vin: string | null;
          odometer_last: number | null;
        }>(
          `SELECT id, year, make, model, engine, vin, odometer_last FROM vehicles WHERE id = $1`,
          [query.vehicle_id],
        );
        const v = vehRes.rows[0];
        if (!v) throw new ApiError(404, 'VEHICLE_NOT_FOUND', 'Vehicle not found');
        vehicleId = v.id;
        year = year ?? v.year;
        make = make ?? v.make;
        model = model ?? v.model;
        engine = engine ?? v.engine;
        vin = vin ?? v.vin;
        mileage = mileage ?? v.odometer_last ?? null;
      }

      let specCandidates: VehicleServiceSpecRecord[] = [];
      if (make && model) {
        const specsRes = await client.query(
          `SELECT * FROM vehicle_service_specs
           WHERE lower(make) = lower($1)
             AND lower(model) = lower($2)
             AND ($3::int IS NULL OR (
               (year_from IS NULL OR year_from <= $3)
               AND (year_to IS NULL OR year_to >= $3)
             ))
           ORDER BY updated_at DESC`,
          [make, model, year],
        );
        const engineLower = engine?.toLowerCase() ?? '';
        specCandidates = specsRes.rows
          .map((row) => {
            let score = 10;
            const rowEng = (row.engine as string | null)?.toLowerCase() ?? '';
            if (engineLower && rowEng) {
              if (rowEng === engineLower) score += 50;
              else if (rowEng.includes(engineLower) || engineLower.includes(rowEng)) score += 35;
              else score -= 5;
            } else if (!rowEng) {
              score += 5;
            }
            if (row.year_from !== null && row.year_to !== null) {
              score += Math.max(0, 20 - Math.max(0, Number(row.year_to) - Number(row.year_from)));
            }
            return { spec: formatSpecRecord(row), score };
          })
          .sort((a, b) => b.score - a.score)
          .map((s) => s.spec);
      }

      const bestSpec = specCandidates[0] ?? null;
      const effectiveFuelType = query.fuel_type?.trim() || bestSpec?.fuel_type || null;

      let maintenanceItems: ReturnType<typeof evaluateMaintenanceIntervals> = [];
      if (make && model) {
        const schedRes = await client.query<MaintenanceIntervalInput>(
          `SELECT id, shop_id, year_from, year_to, make, model, engine, fuel_type,
                  service_code, title, category, interval_miles, interval_months,
                  is_severe_duty, notes
           FROM vehicle_maintenance_schedules
           WHERE ((lower(make) = lower($1) AND lower(model) = lower($2)) OR (make = '*' AND model = '*'))
             AND ($3::int IS NULL OR (
               (year_from IS NULL OR year_from <= $3)
               AND (year_to IS NULL OR year_to >= $3)
             ))
             AND (fuel_type IS NULL OR $4::text IS NULL OR lower(fuel_type) = lower($4))
             AND (engine IS NULL OR $5::text IS NULL OR lower(engine) = lower($5) OR engine ILIKE '%' || $5 || '%')
           ORDER BY CASE WHEN shop_id IS NOT NULL THEN 0 ELSE 1 END,
                    CASE WHEN make <> '*' THEN 0 ELSE 1 END,
                    interval_miles ASC NULLS LAST`,
          [make, model, year, effectiveFuelType, engine],
        );

        const dedupSched = new Map<string, MaintenanceIntervalInput>();
        for (const row of schedRes.rows) {
          const k = `${row.service_code}|${row.is_severe_duty}`;
          if (!dedupSched.has(k)) dedupSched.set(k, row);
        }
        maintenanceItems = evaluateMaintenanceIntervals(mileage, Array.from(dedupSched.values()));
      }

      let tsbs: NhtsaTsbRecordDto[] = [];
      if (make && model) {
        const params: unknown[] = [make, model, year];
        let qSql = '';
        if (query.q?.trim()) {
          params.push(`%${query.q.trim()}%`);
          qSql = `AND (summary ILIKE $4 OR COALESCE(component, '') ILIKE $4 OR tsb_id ILIKE $4)`;
        }
        const tsbRes = await client.query(
          `SELECT * FROM nhtsa_tsb_records
           WHERE lower(make) = lower($1)
             AND lower(model) = lower($2)
             AND ($3::int IS NULL OR model_year IS NULL OR model_year = $3)
             ${qSql}
           ORDER BY model_year DESC NULLS LAST, issue_date DESC NULLS LAST
           LIMIT 30`,
          params,
        );
        tsbs = tsbRes.rows.map((r) => formatTsbRow(r));
      }

      let cachedRecalls: NhtsaRecallRecordDto[] = [];
      let recallCacheFresh = false;
      if (make && model && year !== null) {
        const recRes = await client.query(
          `SELECT * FROM nhtsa_recall_records
           WHERE lower(make) = lower($1) AND lower(model) = lower($2) AND model_year = $3
           ORDER BY report_received_date DESC NULLS LAST, campaign_number ASC`,
          [make, model, year],
        );
        cachedRecalls = recRes.rows.map((r) => formatRecallRow(r));
        if (recRes.rows.length > 0) {
          const maxFetchedMs = Math.max(
            ...recRes.rows.map((r) => new Date(String(r.fetched_at)).getTime()),
          );
          recallCacheFresh = Date.now() - maxFetchedMs < 24 * 3600_000;
        }
      }

      const playbooksRes = await client.query(
        `SELECT * FROM job_intel_playbooks
         WHERE ($1::text IS NULL OR make IS NULL OR lower(make) = lower($1))
           AND ($2::text IS NULL OR dtc_code = $2 OR job_keyword ILIKE '%' || $2 || '%')
         ORDER BY verified_count DESC, updated_at DESC
         LIMIT 12`,
        [make, query.q?.trim() || dtc || null],
      );

      const cannedRes = await client.query(
        `SELECT id, code, title, category, customer_description, default_hours, is_smart_job
         FROM canned_jobs
         WHERE is_active = true
         ORDER BY title ASC
         LIMIT 20`,
      );

      const histParams: unknown[] = [];
      let histYmmClause = '';
      if (make && model) {
        histParams.push(make, model);
        histYmmClause = `AND lower(COALESCE(v.make, '')) = lower($1) AND lower(COALESCE(v.model, '')) = lower($2)`;
      }
      const histRes = await client.query<{
        title: string;
        sample_count: string;
        p50_hours: string | null;
        p75_hours: string | null;
        billed_median_hours: string | null;
      }>(
        `WITH job_samples AS (
           SELECT j.id,
                  MAX(j.title) AS title,
                  ROUND((SUM(tte.clocked_minutes) / 60.0)::numeric, 2) AS actual_hours,
                  COALESCE((
                    SELECT SUM(li.billed_hours) FROM line_items li
                    WHERE li.job_id = j.id AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
                  ), 0) AS billed_hours
           FROM tech_time_entries tte
           JOIN jobs j ON j.id = tte.job_id
           JOIN repair_orders ro ON ro.id = j.ro_id
           JOIN vehicles v ON v.id = ro.vehicle_id
           WHERE tte.entry_kind = 'JOB_WORK'
             AND tte.ended_at IS NOT NULL
             AND tte.clocked_minutes BETWEEN 5 AND 1440
             AND ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')
             ${histYmmClause}
           GROUP BY j.id
         )
         SELECT title,
                count(*) AS sample_count,
                percentile_cont(0.50) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS p50_hours,
                percentile_cont(0.75) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS p75_hours,
                percentile_cont(0.50) WITHIN GROUP (ORDER BY billed_hours)::numeric(10,2) AS billed_median_hours
         FROM job_samples
         GROUP BY title
         ORDER BY count(*) DESC, title ASC
         LIMIT 10`,
        histParams,
      );

      const historicalLabor: UnifiedLaborEntry[] = histRes.rows.map((r, idx) => {
        const p50 = r.p50_hours !== null ? Number(r.p50_hours) : 0;
        const p75 = r.p75_hours !== null ? Number(r.p75_hours) : null;
        const billed = r.billed_median_hours !== null ? Number(r.billed_median_hours) : null;
        return UnifiedLaborEntrySchema.parse({
          id: `hist-${idx}-${r.title.slice(0, 24)}`,
          source: 'HISTORICAL_P50',
          source_label: 'Shop Historical Median (P50)',
          provider_id: null,
          operation_code: null,
          title: r.title,
          category: 'SHOP_HISTORY',
          labor_hours: p50,
          p50_hours: p50,
          p75_hours: p75,
          billed_median_hours: billed,
          sample_count: Number(r.sample_count),
          underbilled_warning: Boolean(billed !== null && billed > 0 && p50 > billed * 1.2),
          notes: `${r.sample_count} closed shop jobs analyzed`,
          is_commercial: false,
        });
      });

      const shopRes = await client.query<{ repair_data_url_template: string | null }>(
        'SELECT repair_data_url_template FROM shops WHERE id = $1',
        [session.shopId],
      );
      const customTemplate = shopRes.rows[0]?.repair_data_url_template ?? null;

      return {
        vehicle: {
          id: vehicleId,
          year,
          make,
          model,
          engine,
          fuel_type: effectiveFuelType,
          vin,
          mileage,
        },
        bestSpec,
        specCandidates,
        maintenanceItems,
        tsbs,
        cachedRecalls,
        recallCacheFresh,
        dtc,
        playbooks: playbooksRes.rows.map((pb) => ({
          ...pb,
          typical_hours: pb.typical_hours !== null ? Number(pb.typical_hours) : null,
        })),
        cannedJobs: cannedRes.rows.map((cj) => ({
          ...cj,
          default_hours: Number(cj.default_hours),
        })),
        historicalLabor,
        customTemplate,
      };
    });

    let recalls = dbPart.cachedRecalls;
    let recallsCacheHit = dbPart.recallCacheFresh;
    let recallsDegraded = false;
    let complaintClusters: Array<Record<string, unknown>> = [];

    if (dbPart.vehicle.year && dbPart.vehicle.make && dbPart.vehicle.model) {
      const ymm = {
        year: dbPart.vehicle.year,
        make: dbPart.vehicle.make,
        model: dbPart.vehicle.model,
      };

      if (!dbPart.recallCacheFresh) {
        try {
          const alerts = await nhtsaProvider.getSafetyAlerts(ymm);
          if (alerts.degraded) {
            recallsDegraded = true;
          } else {
            await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
              await upsertNhtsaRecallsBatch(client, ymm, alerts.recalls);
            });
            recalls = alerts.recalls.map((r) =>
              NhtsaRecallRecordSchema.parse({
                make: ymm.make.toUpperCase(),
                model: ymm.model.toUpperCase(),
                model_year: ymm.year,
                campaign_number: r.campaignNumber,
                component: r.component,
                summary: r.summary,
                consequence: r.consequence ?? null,
                remedy: r.remedy ?? null,
                report_received_date: r.reportReceivedDate ?? null,
                park_it: Boolean(r.parkIt),
                park_outside: Boolean(r.parkOutside),
                fetched_at: new Date().toISOString(),
              }),
            );
            recallsCacheHit = false;
          }
        } catch {
          recallsDegraded = true;
        }
      }

      try {
        const complaints = await complaintsFetcher(ymm);
        const clusterMap = new Map<
          string,
          { count: number; crash_count: number; fire_count: number; summaries: string[] }
        >();
        for (const c of complaints) {
          const comp = (c.components || 'GENERAL').trim() || 'GENERAL';
          const prev = clusterMap.get(comp) ?? {
            count: 0,
            crash_count: 0,
            fire_count: 0,
            summaries: [],
          };
          prev.count += 1;
          if (c.crash) prev.crash_count += 1;
          if (c.fire) prev.fire_count += 1;
          if (c.summary && prev.summaries.length < 2) prev.summaries.push(c.summary.slice(0, 220));
          clusterMap.set(comp, prev);
        }
        complaintClusters = Array.from(clusterMap.entries())
          .map(([component, stats]) => ({
            component,
            count: stats.count,
            crash_count: stats.crash_count,
            fire_count: stats.fire_count,
            sample_summaries: stats.summaries,
          }))
          .sort((a, b) => Number(b.count) - Number(a.count))
          .slice(0, 8);
      } catch {
        complaintClusters = [];
      }
    }

    const externalLinks = new ExternalDeepLinkLauncher().buildAllLinks(
      {
        vin: dbPart.vehicle.vin ?? undefined,
        year: dbPart.vehicle.year ?? undefined,
        make: dbPart.vehicle.make ?? undefined,
        model: dbPart.vehicle.model ?? undefined,
        engine: dbPart.vehicle.engine ?? undefined,
      },
      dbPart.dtc ?? undefined,
    );

    return reply.send(
      VehicleDossierResponseSchema.parse({
        vehicle: dbPart.vehicle,
        specs: dbPart.bestSpec,
        spec_candidates: dbPart.specCandidates,
        maintenance_intervals: dbPart.maintenanceItems,
        recalls,
        vin_specific_recall_verified: false,
        recalls_cache_hit: recallsCacheHit,
        recalls_degraded: recallsDegraded,
        tsbs: dbPart.tsbs,
        complaint_clusters: complaintClusters,
        playbooks: dbPart.playbooks,
        canned_jobs: dbPart.cannedJobs,
        historical_labor: dbPart.historicalLabor,
        external_repair_links: externalLinks,
      }),
    );
  });

  app.get('/v1/data-hub/labor/search', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as {
      year?: string;
      make?: string;
      model?: string;
      engine?: string;
      vin?: string;
      q?: string;
      provider?: CommercialLaborProvider;
    };

    const keyword = query.q?.trim() || 'brake';
    const yearNum =
      query.year && Number.isFinite(Number(query.year)) ? Math.trunc(Number(query.year)) : null;
    const make = query.make?.trim() || null;
    const model = query.model?.trim() || null;
    const engine = query.engine?.trim() || null;
    const vin = query.vin?.trim() || null;

    const result = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const providerStatusesRaw = await resolveCommercialLaborStatuses(client, ctx, session.shopId);

      if (query.provider) {
        const targetStatus = providerStatusesRaw.find((p) => p.provider === query.provider);
        if (!targetStatus) {
          throw new ApiError(400, 'INVALID_LABOR_PROVIDER', `Unknown labor provider: ${query.provider}`);
        }
        if (!targetStatus.configured) {
          throw new ApiError(
            428,
            'PARTNER_CREDENTIALS_REQUIRED',
            `${targetStatus.name} requires partner credentials configured in Shop Settings`,
            {
              provider: targetStatus.provider,
              missing_fields: targetStatus.missing_fields,
              configured: false,
            },
          );
        }
      }

      const entries: UnifiedLaborEntry[] = [];
      const tokenLike = `%${keyword.toLowerCase()}%`;

      const histParams: unknown[] = [tokenLike];
      let histYmmSql = '';
      if (make && model) {
        histParams.push(make, model);
        histYmmSql = `AND lower(COALESCE(v.make, '')) = lower($2) AND lower(COALESCE(v.model, '')) = lower($3)`;
      }

      const histRes = await client.query<{
        title: string;
        sample_count: string;
        p50_hours: string | null;
        p75_hours: string | null;
        billed_median_hours: string | null;
      }>(
        `WITH job_samples AS (
           SELECT j.id,
                  MAX(j.title) AS title,
                  ROUND((SUM(tte.clocked_minutes) / 60.0)::numeric, 2) AS actual_hours,
                  COALESCE((
                    SELECT SUM(li.billed_hours) FROM line_items li
                    WHERE li.job_id = j.id AND li.line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')
                  ), 0) AS billed_hours
           FROM tech_time_entries tte
           JOIN jobs j ON j.id = tte.job_id
           JOIN repair_orders ro ON ro.id = j.ro_id
           JOIN vehicles v ON v.id = ro.vehicle_id
           WHERE tte.entry_kind = 'JOB_WORK'
             AND tte.ended_at IS NOT NULL
             AND tte.clocked_minutes BETWEEN 5 AND 1440
             AND ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')
             AND (lower(j.title) LIKE $1 OR lower(COALESCE(j.customer_description, '')) LIKE $1)
             ${histYmmSql}
           GROUP BY j.id
         )
         SELECT title,
                count(*) AS sample_count,
                percentile_cont(0.50) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS p50_hours,
                percentile_cont(0.75) WITHIN GROUP (ORDER BY actual_hours)::numeric(10,2) AS p75_hours,
                percentile_cont(0.50) WITHIN GROUP (ORDER BY billed_hours)::numeric(10,2) AS billed_median_hours
         FROM job_samples
         GROUP BY title
         ORDER BY count(*) DESC
         LIMIT 10`,
        histParams,
      );

      for (let idx = 0; idx < histRes.rows.length; idx += 1) {
        const r = histRes.rows[idx]!;
        const p50 = r.p50_hours !== null ? Number(r.p50_hours) : 0;
        const p75 = r.p75_hours !== null ? Number(r.p75_hours) : null;
        const billed = r.billed_median_hours !== null ? Number(r.billed_median_hours) : null;
        const underbilled = Boolean(billed !== null && billed > 0 && p50 > billed * 1.2);

        entries.push(
          UnifiedLaborEntrySchema.parse({
            id: `hist-p50-${idx}`,
            source: 'HISTORICAL_P50',
            source_label: 'Shop Historical Median (P50)',
            provider_id: null,
            operation_code: null,
            title: r.title,
            category: 'SHOP_HISTORY',
            labor_hours: p50,
            p50_hours: p50,
            p75_hours: p75,
            billed_median_hours: billed,
            sample_count: Number(r.sample_count),
            underbilled_warning: underbilled,
            notes: `${r.sample_count} completed shop jobs`,
            is_commercial: false,
          }),
        );
        if (p75 !== null && p75 > p50) {
          entries.push(
            UnifiedLaborEntrySchema.parse({
              id: `hist-p75-${idx}`,
              source: 'HISTORICAL_P75',
              source_label: 'Shop Historical 75th Percentile (P75)',
              provider_id: null,
              operation_code: null,
              title: r.title,
              category: 'SHOP_HISTORY',
              labor_hours: p75,
              p50_hours: p50,
              p75_hours: p75,
              billed_median_hours: billed,
              sample_count: Number(r.sample_count),
              underbilled_warning: underbilled,
              notes: 'Recommended severe/rust allowance based on shop P75 actuals',
              is_commercial: false,
            }),
          );
        }
      }

      const pbRes = await client.query<{
        id: string;
        job_keyword: string;
        title: string;
        typical_hours: string | null;
        attribution_text: string;
        dtc_code: string | null;
      }>(
        `SELECT id, job_keyword, title, typical_hours, attribution_text, dtc_code
         FROM job_intel_playbooks
         WHERE (job_keyword ILIKE $1 OR title ILIKE $1)
           AND ($2::text IS NULL OR make IS NULL OR lower(make) = lower($2))
         ORDER BY verified_count DESC
         LIMIT 10`,
        [tokenLike, make],
      );
      for (const pb of pbRes.rows) {
        if (pb.typical_hours === null) continue;
        entries.push(
          UnifiedLaborEntrySchema.parse({
            id: `pb-${pb.id}`,
            source: 'PLAYBOOK',
            source_label: 'Verified Shop Playbook',
            provider_id: null,
            operation_code: pb.dtc_code,
            title: pb.title,
            category: 'PLAYBOOK',
            labor_hours: Number(pb.typical_hours),
            notes: pb.attribution_text,
            is_commercial: false,
          }),
        );
      }

      const cjRes = await client.query<{
        id: string;
        code: string;
        title: string;
        category: string | null;
        default_hours: string;
        customer_description: string | null;
      }>(
        `SELECT id, code, title, category, default_hours, customer_description
         FROM canned_jobs
         WHERE is_active = true AND (title ILIKE $1 OR code ILIKE $1 OR COALESCE(category, '') ILIKE $1)
         ORDER BY title ASC
         LIMIT 10`,
        [tokenLike],
      );
      for (const cj of cjRes.rows) {
        entries.push(
          UnifiedLaborEntrySchema.parse({
            id: `cj-${cj.id}`,
            source: 'CANNED_JOB',
            source_label: 'Shop Canned Job',
            provider_id: null,
            operation_code: cj.code,
            title: cj.title,
            category: cj.category,
            labor_hours: Number(cj.default_hours),
            notes: cj.customer_description,
            is_commercial: false,
          }),
        );
      }

      const statuses: CommercialProviderStatus[] = providerStatusesRaw.map((st) =>
        CommercialProviderStatusSchema.parse({
          provider: st.provider,
          name: st.name,
          configured: st.configured,
          masked_preview: st.masked_preview,
          ...(st.configured
            ? {}
            : { error: `428 PARTNER_CREDENTIALS_REQUIRED (${st.missing_fields.join(', ')})` }),
        }),
      );

      return UnifiedLaborSearchResponseSchema.parse({
        vehicle: { year: yearNum, make, model, engine, vin },
        keyword,
        entries,
        provider_statuses: statuses,
      });
    });

    return reply.send(result);
  });

  app.get('/v1/data-hub/nhtsa/schedule', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const schedules = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT * FROM nhtsa_sync_schedules
         ORDER BY CASE WHEN shop_id IS NOT NULL THEN 0 ELSE 1 END, feed_url ASC`,
      );
      return res.rows.map((r) => ({
        ...r,
        last_run_at: r.last_run_at ? new Date(String(r.last_run_at)).toISOString() : null,
        next_run_at: new Date(String(r.next_run_at)).toISOString(),
        created_at: new Date(String(r.created_at)).toISOString(),
        updated_at: new Date(String(r.updated_at)).toISOString(),
      }));
    });

    return reply.send({ schedules });
  });

  app.put('/v1/data-hub/nhtsa/schedule', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR']);
    const rawBody = (request.body ?? {}) as Record<string, unknown>;
    if (typeof rawBody['feed_url'] === 'string') {
      assertAllowedNhtsaFeedUrl(rawBody['feed_url']);
    }
    const body = UpsertNhtsaSyncScheduleBodySchema.parse(rawBody);
    assertAllowedNhtsaFeedUrl(body.feed_url);

    const schedule = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const existingRes = await client.query<{ id: string }>(
        `SELECT id FROM nhtsa_sync_schedules
         WHERE shop_id = $1 AND feed_url = $2
         FOR UPDATE`,
        [session.shopId, body.feed_url],
      );

      let saved;
      if (existingRes.rows[0]) {
        const upd = await client.query(
          `UPDATE nhtsa_sync_schedules
           SET interval_minutes = $1,
               is_enabled = $2,
               updated_at = now()
           WHERE id = $3
           RETURNING *`,
          [body.interval_minutes, body.is_enabled, existingRes.rows[0].id],
        );
        saved = upd.rows[0]!;
      } else {
        const ins = await client.query(
          `INSERT INTO nhtsa_sync_schedules (
             shop_id, feed_url, interval_minutes, is_enabled, next_run_at
           ) VALUES ($1, $2, $3, $4, now())
           RETURNING *`,
          [session.shopId, body.feed_url, body.interval_minutes, body.is_enabled],
        );
        saved = ins.rows[0]!;
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'nhtsa_sync_schedule',
        entityId: String(saved.id),
        action: 'UPSERT_NHTSA_SYNC_SCHEDULE',
        after: {
          feed_url: body.feed_url,
          interval_minutes: body.interval_minutes,
          is_enabled: body.is_enabled,
        },
        ipAddress: request.ip,
      });

      return {
        ...saved,
        last_run_at: saved.last_run_at ? new Date(String(saved.last_run_at)).toISOString() : null,
        next_run_at: new Date(String(saved.next_run_at)).toISOString(),
        created_at: new Date(String(saved.created_at)).toISOString(),
        updated_at: new Date(String(saved.updated_at)).toISOString(),
      };
    });

    ctx.events.publish(session.shopId, 'data_hub.updated', { scheduleId: schedule.id });
    return reply.send({ schedule });
  });
}
