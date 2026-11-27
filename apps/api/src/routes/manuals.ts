import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendAuditLog, ApiError, requireAuth } from '../auth.js';
import { runTenantTx, type AppContext } from '../db.js';

const JsonManualUploadSchema = z.object({
  title: z.string().trim().min(1),
  make: z.string().trim().nullable().optional(),
  model_year_range: z.string().trim().nullable().optional(),
  content_text: z.string().min(1),
  page_count: z.number().int().positive().optional(),
  filename: z.string().trim().optional(),
});

interface ManualPageChunk {
  pageNumber: number;
  text: string;
}

interface StoredManualIndex {
  title: string;
  make: string | null;
  model_year_range: string | null;
  chunks: ManualPageChunk[];
}

function extractReadableTextFromPdfOrText(buf: Buffer, mimeType: string): string {
  const raw = buf.toString('utf8');
  if (!mimeType.includes('pdf') && !raw.startsWith('%PDF')) {
    return raw;
  }

  // Extract printable text literals / streams cleanly from shop-uploaded PDFs without external binaries
  const parenthesized: string[] = [];
  const parenRegex = /\(([^()\\]{3,200})\)/g;
  let match: RegExpExecArray | null;
  while ((match = parenRegex.exec(raw)) !== null) {
    const candidate = match[1]?.replace(/[^\x20-\x7E\n\r\t]/g, ' ').trim();
    if (candidate && /[A-Za-z0-9]{2,}/.test(candidate)) {
      parenthesized.push(candidate);
    }
  }
  if (parenthesized.length > 0) {
    return parenthesized.join(' ');
  }

  return raw.replace(/[^\x20-\x7E\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim();
}

function splitIntoChunks(text: string): ManualPageChunk[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const chunkSize = 1400;
  const chunks: ManualPageChunk[] = [];
  let pageNumber = 1;
  for (let i = 0; i < normalized.length; i += chunkSize) {
    chunks.push({
      pageNumber,
      text: normalized.slice(i, i + chunkSize),
    });
    pageNumber += 1;
  }
  return chunks;
}

function indexKeyFor(s3Key: string): string {
  return `${s3Key}.index.json`;
}

export function registerManualsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/v1/manuals', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    const manuals = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `SELECT id, shop_id, title, make, model_year_range, s3_key, page_count, ocr_status,
                uploaded_by_user_id, created_at
         FROM shop_fsm_documents
         ORDER BY created_at DESC`,
      );
      return res.rows;
    });

    return reply.send({ manuals });
  });

  app.post('/v1/manuals', async (request, reply) => {
    const session = requireAuth(request, ctx.config);

    let title = '';
    let make: string | null = null;
    let modelYearRange: string | null = null;
    let contentText = '';
    let rawBytes: Buffer;
    let mimeType = 'text/plain; charset=utf-8';
    let filename = 'manual.txt';
    let explicitPageCount: number | null = null;

    if (request.isMultipart()) {
      const fields: Record<string, string> = {};
      let fileBuffer: Buffer | null = null;
      let fileMime = 'application/pdf';
      let fileName = 'manual.pdf';

      for await (const part of request.parts()) {
        if (part.type === 'file') {
          fileBuffer = await part.toBuffer();
          fileMime = part.mimetype || fileMime;
          fileName = part.filename || fileName;
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }

      title = (fields['title'] || fileName).trim();
      make = fields['make']?.trim() || null;
      modelYearRange = fields['model_year_range']?.trim() || null;
      filename = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
      mimeType = fileMime;

      const textNote = fields['content_text']?.trim() || '';
      rawBytes = fileBuffer ?? Buffer.from(textNote, 'utf8');
      const extracted = fileBuffer ? extractReadableTextFromPdfOrText(fileBuffer, fileMime) : '';
      contentText = [textNote, extracted].filter(Boolean).join('\n');
    } else {
      const body = JsonManualUploadSchema.parse(request.body);
      title = body.title;
      make = body.make ?? null;
      modelYearRange = body.model_year_range ?? null;
      contentText = body.content_text;
      filename = (body.filename || 'manual.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
      rawBytes = Buffer.from(contentText, 'utf8');
      explicitPageCount = body.page_count ?? null;
    }

    if (!title || !contentText.trim()) {
      throw new ApiError(400, 'MANUAL_CONTENT_REQUIRED', 'Manual title and readable content are required');
    }

    const chunks = splitIntoChunks(contentText);
    const pageCount = explicitPageCount ?? Math.max(1, chunks.length);
    const docId = randomUUID();
    const s3Key = `shops/${session.shopId}/manuals/${docId}/${filename}`;

    await ctx.mediaStore.putObject(s3Key, rawBytes, mimeType);
    const indexPayload: StoredManualIndex = {
      title,
      make,
      model_year_range: modelYearRange,
      chunks,
    };
    await ctx.mediaStore.putObject(
      indexKeyFor(s3Key),
      Buffer.from(JSON.stringify(indexPayload), 'utf8'),
      'application/json',
    );

    const doc = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query(
        `INSERT INTO shop_fsm_documents (
           id, shop_id, title, make, model_year_range, s3_key, page_count, ocr_status, uploaded_by_user_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'READY', $8)
         RETURNING *`,
        [
          docId,
          session.shopId,
          title,
          make,
          modelYearRange,
          s3Key,
          pageCount,
          session.userId,
        ],
      );

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_fsm_document',
        entityId: docId,
        action: 'UPLOAD_FSM_MANUAL',
        after: { title, make, model_year_range: modelYearRange, page_count: pageCount },
        ipAddress: request.ip,
      });

      return res.rows[0]!;
    });

    return reply.code(201).send({ manual: doc });
  });

  app.get('/v1/manuals/search', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const query = request.query as { q?: string; make?: string };
    const q = query.q?.trim() ?? '';

    if (!q) {
      return reply.send({ query: '', matches: [], snippets: [] });
    }

    // Strict RLS isolation: shop_fsm_documents returns ONLY active shop's uploaded manuals
    const docs = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = query.make?.trim()
        ? await client.query(
            `SELECT * FROM shop_fsm_documents
             WHERE ocr_status = 'READY' AND (make IS NULL OR make ILIKE $1)
             ORDER BY created_at DESC`,
            [`%${query.make.trim()}%`],
          )
        : await client.query(
            `SELECT * FROM shop_fsm_documents WHERE ocr_status = 'READY' ORDER BY created_at DESC`,
          );
      return res.rows;
    });

    const terms = q
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    const snippets: Array<{
      documentId: string;
      document_id: string;
      title: string;
      make: string | null;
      model_year_range: string | null;
      pageNumber: number | null;
      page_number: number | null;
      excerpt: string;
      snippet: string;
    }> = [];

    for (const doc of docs) {
      try {
        const indexObj = await ctx.mediaStore.readObject(indexKeyFor(doc.s3_key as string));
        const parsed = JSON.parse(indexObj.buffer.toString('utf8')) as StoredManualIndex;

        for (const chunk of parsed.chunks) {
          const lower = chunk.text.toLowerCase();
          const titleLower = parsed.title.toLowerCase();
          const matched =
            lower.includes(q.toLowerCase()) ||
            titleLower.includes(q.toLowerCase()) ||
            (terms.length > 0 && terms.every((t) => lower.includes(t) || titleLower.includes(t)));

          if (matched) {
            const idx = lower.indexOf(terms[0] ?? q.toLowerCase());
            const start = Math.max(0, idx - 80);
            const end = Math.min(chunk.text.length, start + 260);
            const excerpt =
              (start > 0 ? '...' : '') +
              chunk.text.slice(start, end).trim() +
              (end < chunk.text.length ? '...' : '');

            snippets.push({
              documentId: doc.id as string,
              document_id: doc.id as string,
              title: doc.title as string,
              make: (doc.make as string | null) ?? null,
              model_year_range: (doc.model_year_range as string | null) ?? null,
              pageNumber: chunk.pageNumber,
              page_number: chunk.pageNumber,
              excerpt,
              snippet: excerpt,
            });
          }
        }
      } catch {
        // Ignore missing index blob
      }
    }

    const capped = snippets.slice(0, 25);
    return reply.send({ query: q, matches: capped, snippets: capped });
  });

  app.delete('/v1/manuals/:id', async (request, reply) => {
    const session = requireAuth(request, ctx.config);
    const { id } = request.params as { id: string };

    const deleted = await runTenantTx(ctx, session.shopId, session.userId, async (client) => {
      const res = await client.query<{ id: string; s3_key: string; title: string }>(
        'DELETE FROM shop_fsm_documents WHERE id = $1 RETURNING id, s3_key, title',
        [id],
      );
      const row = res.rows[0];
      if (!row) {
        throw new ApiError(404, 'MANUAL_NOT_FOUND', 'Shop manual not found');
      }

      await appendAuditLog(client, {
        shopId: session.shopId,
        actorUserId: session.userId,
        actorRole: session.roleCode,
        entityType: 'shop_fsm_document',
        entityId: id,
        action: 'DELETE_FSM_MANUAL',
        before: { title: row.title },
        ipAddress: request.ip,
      });

      return row;
    });

    await ctx.mediaStore.deleteObject(deleted.s3_key);
    await ctx.mediaStore.deleteObject(indexKeyFor(deleted.s3_key));

    return reply.send({ ok: true, id: deleted.id });
  });
}
