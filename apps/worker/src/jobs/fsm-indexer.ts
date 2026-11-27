import type { FsmSnippet, VehicleYmm } from '@openmechanic/contracts';
import { withTenantTx, type OpenMechanicDb } from '@openmechanic/db';
import type { Pool, PoolClient } from 'pg';

export interface FsmTextChunk {
  chunkIndex: number;
  pageNumber: number;
  content: string;
  charStart: number;
  charEnd: number;
  tokens: string[];
}

export interface ShopFsmDocumentMeta {
  id: string;
  shopId: string;
  title: string;
  make: string | null;
  modelYearRange: string | null;
  s3Key: string;
  pageCount: number | null;
  ocrStatus: 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';
}

export interface IndexedFsmSnippet extends FsmSnippet {
  score: number;
  make: string | null;
  modelYearRange: string | null;
}

export interface FsmChunkPersistenceAdapter {
  saveChunks(
    client: PoolClient,
    shopId: string,
    document: ShopFsmDocumentMeta,
    chunks: readonly FsmTextChunk[],
  ): Promise<void>;
  loadChunksForDocuments(
    client: PoolClient,
    shopId: string,
    documentIds: readonly string[],
  ): Promise<Array<{ documentId: string; chunk: FsmTextChunk }>>;
}

export class FsmGuardrailError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FsmGuardrailError';
    this.code = code;
  }
}

const FORBIDDEN_EXTERNAL_MANUAL_HOSTS = [
  'charm.li',
  'alldata.com',
  'prodemand.com',
  'identifix.com',
  'mitchell1.com',
  'motor.com',
  'rockauto.com',
  'autozone.com',
  'oreillyauto.com',
] as const;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'are',
  'was',
  'were',
  'use',
  'not',
]);

/**
 * Guardrail #5: Rejects external/scraped manual URLs.
 * Only shop-owned local/S3 object keys are allowed in shop_fsm_documents.
 */
export function assertShopOwnedFsmSource(s3KeyOrSource: string): void {
  const trimmed = s3KeyOrSource.trim().toLowerCase();
  if (!trimmed) {
    throw new FsmGuardrailError('INVALID_FSM_KEY', 'FSM document s3_key must not be empty');
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    throw new FsmGuardrailError(
      'EXTERNAL_MANUAL_URL_FORBIDDEN',
      'Guardrail #5: shop_fsm_documents may only index shop-uploaded files, never external URLs',
    );
  }
  for (const forbidden of FORBIDDEN_EXTERNAL_MANUAL_HOSTS) {
    if (trimmed.includes(forbidden)) {
      throw new FsmGuardrailError(
        'COPYRIGHT_SOURCE_FORBIDDEN',
        `Guardrail #5: forbidden third-party manual/scraping reference "${forbidden}"`,
      );
    }
  }
}

/**
 * Extracts readable text from plain UTF-8 text/markdown or simple uncompressed PDF text streams.
 */
export function extractFsmPlainText(
  rawInput: Buffer | string,
  mimeType = 'text/plain',
): string {
  const rawStr = Buffer.isBuffer(rawInput) ? rawInput.toString('utf8') : rawInput;
  const isPdf =
    mimeType.toLowerCase().includes('pdf') || rawStr.trimStart().startsWith('%PDF-');

  if (!isPdf) {
    return rawStr.replace(/\r\n/g, '\n').trim();
  }

  // Extract literal PDF text strings inside BT ... ET blocks or Tj/TJ operators
  const extractedSegments: string[] = [];
  const pdfLiteralRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g;
  let match: RegExpExecArray | null;
  while ((match = pdfLiteralRe.exec(rawStr)) !== null) {
    const token = match[1];
    if (token) {
      extractedSegments.push(
        token.replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\\(/g, '(').replace(/\\\)/g, ')'),
      );
    }
  }

  const tjArrayRe = /\[((?:[^[\]]|\([^)]*\))*)\]\s*TJ/g;
  while ((match = tjArrayRe.exec(rawStr)) !== null) {
    const inner = match[1] ?? '';
    const innerStrings = [...inner.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)]
      .map((m) => m[1] ?? '')
      .join('');
    if (innerStrings.trim()) {
      extractedSegments.push(innerStrings);
    }
  }

  if (extractedSegments.length > 0) {
    return extractedSegments.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Fallback for synthetic/test PDF wrappers containing plain ASCII paragraphs
  const printableLines = rawStr
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('%PDF-') && !/^(xref|trailer|startxref|%%EOF|\d+ \d+ obj|endobj|stream|endstream|<<|>>)/.test(line.trim()))
    .join('\n')
    .replace(/[^\x20-\x7E\n]/g, ' ')
    .trim();

  return printableLines;
}

export function tokenizeFsmText(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  return Array.from(new Set(tokens));
}

/**
 * Deterministic overlapping character/page chunker for shop-owned FSM documents.
 */
export function chunkFsmText(
  text: string,
  options: { maxChunkChars?: number; overlapChars?: number } = {},
): FsmTextChunk[] {
  const maxChunkChars = Math.max(120, options.maxChunkChars ?? 800);
  const overlapChars = Math.min(Math.floor(maxChunkChars / 3), options.overlapChars ?? 120);
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // Split by explicit form-feed page breaks (`\f`) or `--- Page N ---` markers if present
  const pages = normalized.split(/\f|\n?---\s*Page\s+\d+\s*---\n?/i);
  const chunks: FsmTextChunk[] = [];
  let globalOffset = 0;

  for (let p = 0; p < pages.length; p += 1) {
    const pageContent = (pages[p] ?? '').trim();
    const pageNumber = p + 1;
    if (!pageContent) {
      globalOffset += (pages[p] ?? '').length + 1;
      continue;
    }

    let cursor = 0;
    while (cursor < pageContent.length) {
      let end = Math.min(pageContent.length, cursor + maxChunkChars);
      if (end < pageContent.length) {
        const lastBoundary = Math.max(
          pageContent.lastIndexOf('\n', end),
          pageContent.lastIndexOf('. ', end),
          pageContent.lastIndexOf(' ', end),
        );
        if (lastBoundary > cursor + Math.floor(maxChunkChars * 0.4)) {
          end = lastBoundary + 1;
        }
      }

      const slice = pageContent.slice(cursor, end).trim();
      if (slice.length > 0) {
        chunks.push({
          chunkIndex: chunks.length,
          pageNumber,
          content: slice,
          charStart: globalOffset + cursor,
          charEnd: globalOffset + end,
          tokens: tokenizeFsmText(slice),
        });
      }

      if (end >= pageContent.length) break;
      cursor = Math.max(cursor + 1, end - overlapChars);
    }

    globalOffset += (pages[p] ?? '').length + 1;
  }

  return chunks;
}

/**
 * Tenant-partitioned in-memory chunk store (useful for unit tests and single-node sidecar indexing).
 * All entries are strictly isolated by `shopId` map key.
 */
export class InMemoryTenantFsmChunkStore implements FsmChunkPersistenceAdapter {
  private readonly byShop = new Map<string, Map<string, FsmTextChunk[]>>();

  async saveChunks(
    _client: PoolClient,
    shopId: string,
    document: ShopFsmDocumentMeta,
    chunks: readonly FsmTextChunk[],
  ): Promise<void> {
    let shopDocs = this.byShop.get(shopId);
    if (!shopDocs) {
      shopDocs = new Map();
      this.byShop.set(shopId, shopDocs);
    }
    shopDocs.set(document.id, chunks.map((c) => ({ ...c, tokens: [...c.tokens] })));
  }

  async loadChunksForDocuments(
    _client: PoolClient,
    shopId: string,
    documentIds: readonly string[],
  ): Promise<Array<{ documentId: string; chunk: FsmTextChunk }>> {
    const shopDocs = this.byShop.get(shopId);
    if (!shopDocs) return [];
    const results: Array<{ documentId: string; chunk: FsmTextChunk }> = [];
    for (const docId of documentIds) {
      const docChunks = shopDocs.get(docId);
      if (!docChunks) continue;
      for (const chunk of docChunks) {
        results.push({ documentId: docId, chunk });
      }
    }
    return results;
  }
}

export type WithTenantTxFn = <T>(
  pool: Pool,
  shopId: string,
  actorId: string,
  fn: (client: PoolClient, db: OpenMechanicDb) => Promise<T>,
) => Promise<T>;

export async function indexShopFsmDocument(input: {
  pool: Pool;
  shopId: string;
  actorId: string;
  documentId: string;
  rawContent: Buffer | string;
  mimeType?: string;
  chunkStore: FsmChunkPersistenceAdapter;
  maxChunkChars?: number;
  overlapChars?: number;
  withTenantTxFn?: WithTenantTxFn;
}): Promise<{
  document: ShopFsmDocumentMeta;
  chunkCount: number;
  pageCount: number;
  ocrStatus: 'READY' | 'FAILED';
}> {
  const runTenant = input.withTenantTxFn ?? withTenantTx;

  return runTenant(input.pool, input.shopId, input.actorId, async (client) => {
    const docRes = await client.query<{
      id: string;
      shop_id: string;
      title: string;
      make: string | null;
      model_year_range: string | null;
      s3_key: string;
      page_count: number | null;
      ocr_status: 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';
    }>(
      `SELECT id, shop_id, title, make, model_year_range, s3_key, page_count, ocr_status
       FROM shop_fsm_documents
       WHERE id = $1 AND shop_id = $2
       FOR UPDATE`,
      [input.documentId, input.shopId],
    );

    const row = docRes.rows[0];
    if (!row) {
      throw new FsmGuardrailError(
        'FSM_DOCUMENT_NOT_FOUND',
        `Shop FSM document ${input.documentId} not found in tenant scope`,
      );
    }

    assertShopOwnedFsmSource(row.s3_key);

    await client.query(
      `UPDATE shop_fsm_documents SET ocr_status = 'PROCESSING' WHERE id = $1 AND shop_id = $2`,
      [row.id, input.shopId],
    );

    const extracted = extractFsmPlainText(input.rawContent, input.mimeType);
    const chunks = chunkFsmText(extracted, {
      maxChunkChars: input.maxChunkChars,
      overlapChars: input.overlapChars,
    });

    if (chunks.length === 0) {
      await client.query(
        `UPDATE shop_fsm_documents SET ocr_status = 'FAILED' WHERE id = $1 AND shop_id = $2`,
        [row.id, input.shopId],
      );
      return {
        document: {
          id: row.id,
          shopId: row.shop_id,
          title: row.title,
          make: row.make,
          modelYearRange: row.model_year_range,
          s3Key: row.s3_key,
          pageCount: row.page_count,
          ocrStatus: 'FAILED',
        },
        chunkCount: 0,
        pageCount: 0,
        ocrStatus: 'FAILED',
      };
    }

    const pageCount = Math.max(...chunks.map((c) => c.pageNumber), 1);
    const updatedDoc: ShopFsmDocumentMeta = {
      id: row.id,
      shopId: row.shop_id,
      title: row.title,
      make: row.make,
      modelYearRange: row.model_year_range,
      s3Key: row.s3_key,
      pageCount,
      ocrStatus: 'READY',
    };

    await input.chunkStore.saveChunks(client, input.shopId, updatedDoc, chunks);

    await client.query(
      `UPDATE shop_fsm_documents
       SET ocr_status = 'READY', page_count = $1
       WHERE id = $2 AND shop_id = $3`,
      [pageCount, row.id, input.shopId],
    );

    return {
      document: updatedDoc,
      chunkCount: chunks.length,
      pageCount,
      ocrStatus: 'READY',
    };
  });
}

function buildExcerptAroundQuery(content: string, queryTokens: readonly string[], maxLen = 220): string {
  const lower = content.toLowerCase();
  let firstHit = -1;
  for (const token of queryTokens) {
    const idx = lower.indexOf(token);
    if (idx !== -1 && (firstHit === -1 || idx < firstHit)) {
      firstHit = idx;
    }
  }

  if (firstHit === -1 || content.length <= maxLen) {
    return content.length <= maxLen ? content : `${content.slice(0, maxLen - 3)}...`;
  }

  const start = Math.max(0, firstHit - 60);
  const end = Math.min(content.length, start + maxLen);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < content.length ? '...' : '';
  return `${prefix}${content.slice(start, end).trim()}${suffix}`;
}

/**
 * Full-text snippet search strictly scoped to a single shop via `withTenantTx`.
 */
export async function searchShopFsmSnippets(input: {
  pool: Pool;
  shopId: string;
  actorId: string;
  query: string;
  ymm?: Partial<VehicleYmm>;
  limit?: number;
  chunkStore: FsmChunkPersistenceAdapter;
  withTenantTxFn?: WithTenantTxFn;
}): Promise<IndexedFsmSnippet[]> {
  const queryTokens = tokenizeFsmText(input.query);
  if (queryTokens.length === 0) return [];

  const runTenant = input.withTenantTxFn ?? withTenantTx;
  const limit = Math.max(1, Math.min(50, input.limit ?? 10));

  return runTenant(input.pool, input.shopId, input.actorId, async (client) => {
    const docsRes = await client.query<{
      id: string;
      shop_id: string;
      title: string;
      make: string | null;
      model_year_range: string | null;
    }>(
      `SELECT id, shop_id, title, make, model_year_range
       FROM shop_fsm_documents
       WHERE shop_id = $1 AND ocr_status = 'READY'
       ORDER BY created_at DESC`,
      [input.shopId],
    );

    const eligibleDocs = docsRes.rows.filter((doc) => {
      if (input.ymm?.make && doc.make) {
        if (doc.make.trim().toLowerCase() !== input.ymm.make.trim().toLowerCase()) {
          return false;
        }
      }
      return true;
    });

    if (eligibleDocs.length === 0) return [];

    const docMap = new Map(eligibleDocs.map((d) => [d.id, d]));
    const loaded = await input.chunkStore.loadChunksForDocuments(
      client,
      input.shopId,
      eligibleDocs.map((d) => d.id),
    );

    const scored: IndexedFsmSnippet[] = [];
    for (const entry of loaded) {
      const doc = docMap.get(entry.documentId);
      if (!doc) continue;

      const chunkLower = entry.chunk.content.toLowerCase();
      let score = 0;
      for (const token of queryTokens) {
        if (entry.chunk.tokens.includes(token)) {
          score += 2;
        } else if (chunkLower.includes(token)) {
          score += 1;
        }
      }
      if (chunkLower.includes(input.query.trim().toLowerCase())) {
        score += 3;
      }

      if (score > 0) {
        scored.push({
          documentId: doc.id,
          title: doc.title,
          pageNumber: entry.chunk.pageNumber,
          excerpt: buildExcerptAroundQuery(entry.chunk.content, queryTokens),
          score,
          make: doc.make,
          modelYearRange: doc.model_year_range,
        });
      }
    }

    scored.sort((a, b) => b.score - a.score || (a.pageNumber ?? 0) - (b.pageNumber ?? 0));
    return scored.slice(0, limit);
  });
}
