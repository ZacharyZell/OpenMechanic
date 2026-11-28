import {
  NhtsaVehicleProvider,
  type RecallAlert,
  type TsbSummary,
  type VehicleYmm,
} from '@openmechanic/contracts';
import type { Pool, PoolClient } from 'pg';

export interface NhtsaTsbRecord extends TsbSummary {
  make: string;
  model: string;
  modelYear: number | null;
  mfrCommType: string | null;
}

export interface NhtsaTsbSyncOptions {
  feedUrl?: string;
  delimiter?: '\t' | '|' | ',' | 'auto';
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  maxRecords?: number;
  filterYmm?: Partial<VehicleYmm>;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  onRecord?: (record: NhtsaTsbRecord) => Promise<void> | void;
  onBatch?: (records: readonly NhtsaTsbRecord[]) => Promise<void> | void;
  batchSize?: number;
}

export interface NhtsaTsbSyncResult {
  sourceUrl: string;
  totalLinesRead: number;
  parsedCount: number;
  matchedCount: number;
  skippedMalformedCount: number;
  attempts: number;
  records: NhtsaTsbRecord[];
}

export class NhtsaSyncError extends Error {
  readonly code: string;
  readonly statusCode?: number;

  constructor(code: string, message: string, statusCode?: number) {
    super(message);
    this.name = 'NhtsaSyncError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const DEFAULT_NHTSA_ODI_TSB_URL =
  'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt';

/**
 * Enforces strict SSRF allowlisting on NHTSA ODI flat-file sync URLs:
 * only https://static.nhtsa.gov/odi/ffdd/... without embedded credentials or custom ports.
 */
export function assertAllowedNhtsaFeedUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new NhtsaSyncError('INVALID_FEED_URL', `Invalid NHTSA feed URL: ${rawUrl}`, 400);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname.toLowerCase() !== 'static.nhtsa.gov' ||
    (parsed.port !== '' && parsed.port !== '443') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    !parsed.pathname.startsWith('/odi/ffdd/')
  ) {
    throw new NhtsaSyncError(
      'INVALID_FEED_URL',
      'NHTSA feed URL must target https://static.nhtsa.gov/odi/ffdd/',
      400,
    );
  }
  return parsed;
}

const DEFAULT_HEADER_COLUMNS = [
  'NHTSA_ID',
  'MFR_COMM_ID',
  'MFR_COMMTYPE',
  'DATE_RECEIVED',
  'BULLETIN_NO',
  'MAKE',
  'MODEL',
  'MODEL_YR',
  'COMPONENT',
  'SUMMARY',
] as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof NhtsaSyncError) {
    if (err.code === 'HTTP_CLIENT_ERROR' || err.code === 'INVALID_FEED_URL') return false;
    return true;
  }
  return true;
}

function detectDelimiter(line: string): '\t' | '|' | ',' {
  const tabs = (line.match(/\t/g) ?? []).length;
  const pipes = (line.match(/\|/g) ?? []).length;
  const commas = (line.match(/,/g) ?? []).length;
  if (tabs >= pipes && tabs >= commas && tabs > 0) return '\t';
  if (pipes >= tabs && pipes >= commas && pipes > 0) return '|';
  return ',';
}

function splitDelimitedLine(line: string, delimiter: '\t' | '|' | ','): string[] {
  if (delimiter !== ',') {
    return line.split(delimiter).map((cell) => cell.trim());
  }

  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      const next = line[i + 1];
      if (inQuotes && next === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function looksLikeHeaderRow(cells: readonly string[]): boolean {
  const joined = cells.map((c) => c.toUpperCase()).join('|');
  return (
    joined.includes('NHTSA') ||
    joined.includes('BULLETIN') ||
    joined.includes('MODEL_YR') ||
    (joined.includes('MAKE') && joined.includes('MODEL'))
  );
}

function normalizeHeaderName(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
}

function parseModelYear(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{4}$/.test(trimmed)) return null;
  const year = Number.parseInt(trimmed, 10);
  if (year < 1900 || year > 2100) return null;
  return year;
}

function normalizeOdiDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{8}$/.test(trimmed)) {
    return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return trimmed;
}

function pickField(
  row: Record<string, string>,
  candidates: readonly string[],
): string | undefined {
  for (const key of candidates) {
    const val = row[key];
    if (val !== undefined && val.length > 0) {
      return val;
    }
  }
  return undefined;
}

function parseTsbRow(
  cells: readonly string[],
  headers: readonly string[],
): NhtsaTsbRecord | null {
  const recordMap: Record<string, string> = {};
  for (let i = 0; i < headers.length; i += 1) {
    const key = headers[i];
    if (!key) continue;
    recordMap[key] = (cells[i] ?? '').trim();
  }

  const make = pickField(recordMap, ['MAKE', 'MAKETXT'])?.toUpperCase() ?? '';
  const model = pickField(recordMap, ['MODEL', 'MODELTXT'])?.toUpperCase() ?? '';
  const summary = pickField(recordMap, ['SUMMARY', 'DESC', 'DESCRIPTION', 'MFR_SUMMARY']) ?? '';

  if (!make || !model || !summary) {
    return null;
  }

  const nhtsaId = pickField(recordMap, ['NHTSA_ID', 'NHTSA_ITEM_NUMBER', 'ID']) ?? null;
  const bulletinNo = pickField(recordMap, ['BULLETIN_NO', 'MFR_COMM_ID', 'DOC_ID', 'DOCUMENT_ID']) ?? null;
  const component = pickField(recordMap, ['COMPONENT', 'COMPNAME', 'SYSTEM']) ?? null;
  const issueDate = normalizeOdiDate(
    pickField(recordMap, ['DATE_RECEIVED', 'ISSUE_DATE', 'DATEA', 'BULL_DATE']),
  );
  const modelYear = parseModelYear(
    pickField(recordMap, ['MODEL_YR', 'MODEL_YEAR', 'YEAR', 'YEARTXT']),
  );
  const mfrCommType = pickField(recordMap, ['MFR_COMMTYPE', 'COMM_TYPE', 'TYPE']) ?? null;

  const tsbId = bulletinNo || nhtsaId || `${make}-${model}-${modelYear ?? 'NA'}-${issueDate ?? 'NA'}`;

  return {
    tsbId,
    nhtsaId,
    documentId: bulletinNo,
    component,
    summary,
    issueDate,
    make,
    model,
    modelYear,
    mfrCommType,
  };
}

function matchesYmmFilter(record: NhtsaTsbRecord, filter?: Partial<VehicleYmm>): boolean {
  if (!filter) return true;
  if (filter.make && record.make !== filter.make.trim().toUpperCase()) {
    return false;
  }
  if (filter.model && record.model !== filter.model.trim().toUpperCase()) {
    return false;
  }
  if (filter.year !== undefined && record.modelYear !== filter.year) {
    return false;
  }
  return true;
}

/**
 * Line-by-line streaming parser for public-domain NHTSA ODI TSB flat files.
 * Handles arbitrary chunk boundaries, multi-byte UTF-8 sequences, and \t / | / , delimiters.
 */
export async function* parseNhtsaTsbStream(
  chunks: AsyncIterable<Uint8Array | string>,
  options: {
    delimiter?: '\t' | '|' | ',' | 'auto';
    onStats?: (stats: { totalLinesRead: number; skippedMalformedCount: number }) => void;
  } = {},
): AsyncGenerator<NhtsaTsbRecord> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let resolvedDelimiter: '\t' | '|' | ',' | null =
    options.delimiter && options.delimiter !== 'auto' ? options.delimiter : null;
  let headers: string[] | null = null;
  let totalLinesRead = 0;
  let skippedMalformedCount = 0;

  const processLine = (rawLine: string): NhtsaTsbRecord | null => {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) return null;
    totalLinesRead += 1;

    if (!resolvedDelimiter) {
      resolvedDelimiter = detectDelimiter(line);
    }

    const cells = splitDelimitedLine(line, resolvedDelimiter);
    if (!headers) {
      if (looksLikeHeaderRow(cells)) {
        headers = cells.map(normalizeHeaderName);
        return null;
      }
      headers = [...DEFAULT_HEADER_COLUMNS];
    }

    const parsed = parseTsbRow(cells, headers);
    if (!parsed) {
      skippedMalformedCount += 1;
      return null;
    }
    return parsed;
  };

  try {
    for await (const chunk of chunks) {
      const textChunk =
        typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      buffer += textChunk;

      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const record = processLine(line);
        if (record) {
          yield record;
        }
        newlineIndex = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const record = processLine(buffer);
      if (record) {
        yield record;
      }
    }
  } finally {
    options.onStats?.({ totalLinesRead, skippedMalformedCount });
  }
}

async function* bodyToAsyncChunks(body: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
  const reader = body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Fetches and streams a public-domain NHTSA ODI TSB flat file with AbortController timeout
 * and bounded exponential-backoff retry guards.
 */
export async function syncNhtsaTsbs(
  options: NhtsaTsbSyncOptions = {},
): Promise<NhtsaTsbSyncResult> {
  const feedUrl = options.feedUrl ?? DEFAULT_NHTSA_ODI_TSB_URL;
  assertAllowedNhtsaFeedUrl(feedUrl);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRetries = options.maxRetries ?? 2;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 250;
  const batchSize = options.batchSize ?? 250;
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? defaultSleep;

  let lastError: unknown;
  let attempts = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    attempts = attempt + 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let currentUrl = feedUrl;
      let response: Response | null = null;
      for (let hop = 0; hop <= 2; hop += 1) {
        assertAllowedNhtsaFeedUrl(currentUrl);
        response = await fetchFn(currentUrl, {
          method: 'GET',
          headers: { Accept: 'text/plain, text/csv, application/octet-stream' },
          redirect: 'manual',
          signal: controller.signal,
        });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) {
            throw new NhtsaSyncError(
              'INVALID_FEED_URL',
              'NHTSA feed redirect missing Location header',
              400,
            );
          }
          currentUrl = assertAllowedNhtsaFeedUrl(new URL(location, currentUrl).toString()).toString();
          continue;
        }
        break;
      }

      if (!response) {
        throw new NhtsaSyncError('SYNC_FAILED', 'NHTSA ODI feed returned no response');
      }
      if (response.status >= 300 && response.status < 400) {
        throw new NhtsaSyncError('INVALID_FEED_URL', 'Too many NHTSA feed redirects', 400);
      }

      if (!response.ok) {
        if (isRetryableStatus(response.status)) {
          throw new NhtsaSyncError(
            'HTTP_RETRYABLE_ERROR',
            `NHTSA ODI feed returned HTTP ${response.status}`,
            response.status,
          );
        }
        throw new NhtsaSyncError(
          'HTTP_CLIENT_ERROR',
          `NHTSA ODI feed rejected request with HTTP ${response.status}`,
          response.status,
        );
      }

      const streamSource: AsyncIterable<Uint8Array | string> = response.body
        ? bodyToAsyncChunks(response.body)
        : (async function* () {
            yield await response.text();
          })();

      let totalLinesRead = 0;
      let skippedMalformedCount = 0;
      let parsedCount = 0;
      const matchedRecords: NhtsaTsbRecord[] = [];
      let pendingBatch: NhtsaTsbRecord[] = [];

      for await (const record of parseNhtsaTsbStream(streamSource, {
        delimiter: options.delimiter ?? 'auto',
        onStats: (stats) => {
          totalLinesRead = stats.totalLinesRead;
          skippedMalformedCount = stats.skippedMalformedCount;
        },
      })) {
        parsedCount += 1;
        if (!matchesYmmFilter(record, options.filterYmm)) {
          continue;
        }

        matchedRecords.push(record);
        if (options.onRecord) {
          await options.onRecord(record);
        }
        if (options.onBatch) {
          pendingBatch.push(record);
          if (pendingBatch.length >= batchSize) {
            await options.onBatch(pendingBatch);
            pendingBatch = [];
          }
        }
        if (options.maxRecords !== undefined && matchedRecords.length >= options.maxRecords) {
          break;
        }
      }

      if (options.onBatch && pendingBatch.length > 0) {
        await options.onBatch(pendingBatch);
      }

      clearTimeout(timer);
      return {
        sourceUrl: feedUrl,
        totalLinesRead,
        parsedCount,
        matchedCount: matchedRecords.length,
        skippedMalformedCount,
        attempts,
        records: matchedRecords,
      };
    } catch (err) {
      clearTimeout(timer);
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || err.message.toLowerCase().includes('abort'));
      lastError = isAbort
        ? new NhtsaSyncError(
            'TIMEOUT',
            `NHTSA ODI feed timed out after ${timeoutMs}ms (attempt ${attempts})`,
          )
        : err;

      if (attempt < maxRetries && isRetryableError(lastError)) {
        const delayMs = retryBaseDelayMs * 2 ** attempt;
        await sleepFn(delayMs);
        continue;
      }
      throw lastError;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new NhtsaSyncError('SYNC_FAILED', 'NHTSA ODI TSB sync failed');
}

/**
 * Fetches public-domain NHTSA Recalls + filters ODI TSB records for a target YMM.
 */
export async function syncNhtsaRecallsAndTsbs(input: {
  ymm: VehicleYmm;
  tsbSyncOptions?: NhtsaTsbSyncOptions;
  recallsTimeoutMs?: number;
  fetchFn?: typeof fetch;
}): Promise<{
  recalls: RecallAlert[];
  tsbs: NhtsaTsbRecord[];
  vinSpecificRecallVerified: false;
  recallsDegraded: boolean;
  recallsFallbackReason?: string;
}> {
  const provider = new NhtsaVehicleProvider({
    timeoutMs: input.recallsTimeoutMs ?? 2500,
    fetchFn: input.fetchFn,
  });

  const [alerts, tsbResult] = await Promise.all([
    provider.getSafetyAlerts(input.ymm),
    syncNhtsaTsbs({
      ...input.tsbSyncOptions,
      fetchFn: input.tsbSyncOptions?.fetchFn ?? input.fetchFn,
      filterYmm: input.ymm,
    }),
  ]);

  return {
    recalls: alerts.recalls,
    tsbs: tsbResult.records,
    vinSpecificRecallVerified: false,
    recallsDegraded: Boolean(alerts.degraded),
    recallsFallbackReason: alerts.fallbackReason,
  };
}

/**
 * Deduplicates and batch-upserts NHTSA ODI TSB records via single UNNEST ON CONFLICT query.
 */
export async function upsertNhtsaTsbBatch(
  client: PoolClient,
  records: readonly NhtsaTsbRecord[],
  sourceUrl: string = DEFAULT_NHTSA_ODI_TSB_URL,
): Promise<number> {
  if (records.length === 0) return 0;

  const deduped = new Map<string, NhtsaTsbRecord>();
  for (const r of records) {
    const key = `${r.make.trim().toLowerCase()}|${r.model.trim().toLowerCase()}|${r.modelYear ?? 0}|${r.tsbId.trim()}|${(r.nhtsaId ?? '').trim()}`;
    deduped.set(key, r);
  }
  const unique = Array.from(deduped.values());
  let upserted = 0;

  for (let i = 0; i < unique.length; i += 250) {
    const chunk = unique.slice(i, i + 250);
    const tsbIds = chunk.map((r) => r.tsbId);
    const nhtsaIds = chunk.map((r) => r.nhtsaId);
    const docIds = chunk.map((r) => r.documentId);
    const makes = chunk.map((r) => r.make);
    const models = chunk.map((r) => r.model);
    const years = chunk.map((r) => r.modelYear);
    const components = chunk.map((r) => r.component);
    const summaries = chunk.map((r) => r.summary);
    const issueDates = chunk.map((r) => r.issueDate);
    const mfrTypes = chunk.map((r) => r.mfrCommType);
    const sourceUrls = chunk.map(() => sourceUrl);

    const res = await client.query(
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
         document_id = COALESCE(EXCLUDED.document_id, nhtsa_tsb_records.document_id),
         component = COALESCE(EXCLUDED.component, nhtsa_tsb_records.component),
         summary = EXCLUDED.summary,
         issue_date = COALESCE(EXCLUDED.issue_date, nhtsa_tsb_records.issue_date),
         mfr_comm_type = COALESCE(EXCLUDED.mfr_comm_type, nhtsa_tsb_records.mfr_comm_type),
         source_url = EXCLUDED.source_url,
         updated_at = now()`,
      [
        tsbIds,
        nhtsaIds,
        docIds,
        makes,
        models,
        years,
        components,
        summaries,
        issueDates,
        mfrTypes,
        sourceUrls,
      ],
    );
    upserted += res.rowCount ?? chunk.length;
  }

  return upserted;
}

/**
 * Deduplicates and batch-upserts public-domain NHTSA safety recalls (24h cache store).
 */
export async function upsertNhtsaRecallsBatch(
  client: PoolClient,
  ymm: VehicleYmm,
  recalls: readonly RecallAlert[],
): Promise<number> {
  if (recalls.length === 0) return 0;

  const deduped = new Map<string, RecallAlert>();
  for (const r of recalls) {
    const key = `${ymm.make.trim().toLowerCase()}|${ymm.model.trim().toLowerCase()}|${ymm.year}|${r.campaignNumber.trim()}`;
    deduped.set(key, r);
  }
  const unique = Array.from(deduped.values());

  const makes = unique.map(() => ymm.make.trim());
  const models = unique.map(() => ymm.model.trim());
  const years = unique.map(() => ymm.year);
  const campaigns = unique.map((r) => r.campaignNumber.trim());
  const components = unique.map((r) => r.component);
  const summaries = unique.map((r) => r.summary);
  const consequences = unique.map((r) => r.consequence ?? null);
  const remedies = unique.map((r) => r.remedy ?? null);
  const reportDates = unique.map((r) => r.reportReceivedDate ?? null);
  const parkIts = unique.map((r) => Boolean(r.parkIt));
  const parkOutsides = unique.map((r) => Boolean(r.parkOutside));

  const res = await client.query(
    `INSERT INTO public.nhtsa_recall_records (
       make, model, model_year, campaign_number, component, summary,
       consequence, remedy, report_received_date, park_it, park_outside, fetched_at
     )
     SELECT
       make, model, model_year, campaign_number, component, summary,
       consequence, remedy, report_received_date, park_it, park_outside, now()
     FROM UNNEST(
       $1::text[], $2::text[], $3::int[], $4::text[], $5::text[], $6::text[],
       $7::text[], $8::text[], $9::text[], $10::boolean[], $11::boolean[]
     ) AS t(
       make, model, model_year, campaign_number, component, summary,
       consequence, remedy, report_received_date, park_it, park_outside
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
       fetched_at = now(),
       updated_at = now()`,
    [
      makes,
      models,
      years,
      campaigns,
      components,
      summaries,
      consequences,
      remedies,
      reportDates,
      parkIts,
      parkOutsides,
    ],
  );
  return res.rowCount ?? unique.length;
}

export interface SyncNhtsaTsbsToDatabaseResult {
  syncRun: {
    id: string;
    shop_id: string | null;
    feed_url: string;
    status: 'SUCCEEDED' | 'FAILED';
    total_lines_read: number;
    parsed_count: number;
    upserted_count: number;
    skipped_malformed_count: number;
    error_message: string | null;
    started_at: string;
    finished_at: string;
  };
  syncResult: NhtsaTsbSyncResult;
  upsertedCount: number;
}

/**
 * Streams NHTSA ODI TSB flat-file records and persists them + nhtsa_sync_runs telemetry.
 */
export async function syncNhtsaTsbsToDatabase(
  poolOrClient: Pool | PoolClient,
  options: NhtsaTsbSyncOptions & {
    shopId?: string | null;
    triggeredByUserId?: string | null;
  } = {},
): Promise<SyncNhtsaTsbsToDatabaseResult> {
  const feedUrl = options.feedUrl ?? DEFAULT_NHTSA_ODI_TSB_URL;
  assertAllowedNhtsaFeedUrl(feedUrl);

  const isPool = !('release' in poolOrClient && typeof (poolOrClient as PoolClient).release === 'function');
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);
  const shopId = options.shopId ?? null;
  const triggeredByUserId = options.triggeredByUserId ?? null;

  try {
    const runRow = (
      await client.query<{ id: string; started_at: string }>(
        `INSERT INTO public.nhtsa_sync_runs (shop_id, triggered_by_user_id, feed_url, status)
         VALUES ($1, $2, $3, 'RUNNING')
         RETURNING id, started_at`,
        [shopId, triggeredByUserId, feedUrl],
      )
    ).rows[0]!;

    let upsertedCount = 0;
    try {
      const syncResult = await syncNhtsaTsbs({
        ...options,
        feedUrl,
        onBatch: async (batch) => {
          upsertedCount += await upsertNhtsaTsbBatch(client, batch, feedUrl);
          if (options.onBatch) {
            await options.onBatch(batch);
          }
        },
      });

      const finished = (
        await client.query<{ finished_at: string }>(
          `UPDATE public.nhtsa_sync_runs
           SET status = 'SUCCEEDED',
               total_lines_read = $1,
               parsed_count = $2,
               upserted_count = $3,
               skipped_malformed_count = $4,
               finished_at = now()
           WHERE id = $5
           RETURNING finished_at`,
          [
            syncResult.totalLinesRead,
            syncResult.parsedCount,
            upsertedCount,
            syncResult.skippedMalformedCount,
            runRow.id,
          ],
        )
      ).rows[0]!;

      return {
        syncRun: {
          id: runRow.id,
          shop_id: shopId,
          feed_url: feedUrl,
          status: 'SUCCEEDED',
          total_lines_read: syncResult.totalLinesRead,
          parsed_count: syncResult.parsedCount,
          upserted_count: upsertedCount,
          skipped_malformed_count: syncResult.skippedMalformedCount,
          error_message: null,
          started_at: runRow.started_at,
          finished_at: finished.finished_at,
        },
        syncResult,
        upsertedCount,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'NHTSA sync failed';
      await client.query(
        `UPDATE public.nhtsa_sync_runs
         SET status = 'FAILED', error_message = $1, upserted_count = $2, finished_at = now()
         WHERE id = $3`,
        [msg, upsertedCount, runRow.id],
      );
      throw err;
    }
  } finally {
    if (isPool) {
      client.release();
    }
  }
}
