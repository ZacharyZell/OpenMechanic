import {
  NhtsaVehicleProvider,
  type RecallAlert,
  type TsbSummary,
  type VehicleYmm,
} from '@openmechanic/contracts';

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
    if (err.code === 'HTTP_CLIENT_ERROR') return false;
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

  options.onStats?.({ totalLinesRead, skippedMalformedCount });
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
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRetries = options.maxRetries ?? 2;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 250;
  const batchSize = options.batchSize ?? 100;
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? defaultSleep;

  let lastError: unknown;
  let attempts = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    attempts = attempt + 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchFn(feedUrl, {
        method: 'GET',
        headers: { Accept: 'text/plain, text/csv, application/octet-stream' },
        signal: controller.signal,
      });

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
