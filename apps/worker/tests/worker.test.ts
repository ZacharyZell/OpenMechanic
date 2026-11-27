import { describe, expect, it, vi } from 'vitest';
import type { OpenMechanicDb } from '@openmechanic/db';
import type { Pool, PoolClient } from 'pg';
import {
  DEFAULT_COA_MAPPING,
  FsmGuardrailError,
  InMemoryTenantFsmChunkStore,
  NhtsaSyncError,
  buildDailyClearingAccountingBatch,
  chunkFsmText,
  extractFsmPlainText,
  formatBigIntCents,
  indexShopFsmDocument,
  parseNhtsaTsbStream,
  scanShopRetentionFollowups,
  searchShopFsmSnippets,
  syncNhtsaRecallsAndTsbs,
  syncNhtsaTsbs,
} from '../src/index.js';

describe('OpenMechanic @openmechanic/worker Stage 3 jobs', () => {
  describe('NHTSA ODI TSB & Recalls sync processor', () => {
    it('streams and parses tab-delimited and CSV NHTSA ODI TSB chunks split across arbitrary UTF-8 boundaries', async () => {
      const tsvData = [
        'NHTSA_ID\tMFR_COMM_ID\tMFR_COMMTYPE\tDATE_RECEIVED\tBULLETIN_NO\tMAKE\tMODEL\tMODEL_YR\tCOMPONENT\tSUMMARY',
        '10234567\tTSB-24-01\tTSB\t20240515\tTSB-24-01\tTOYOTA\tCAMRY\t2021\tENGINE AND ENGINE COOLING\tInspect torque on intake manifold bolts',
        '10234568\tTSB-24-02\tTSB\t20240601\tTSB-24-02\tHONDA\tCIVIC\t2022\tBRAKES\t',
        '10234569\tTSB-24-03\tTSB\t20240610\tTSB-24-03\tFORD\tF-150\t2020\tELECTRICAL SYSTEM\tReprogram BCM for battery drain',
      ].join('\n');

      const bytes = new TextEncoder().encode(tsvData);
      async function* fragmentedChunks() {
        // Slice into small 11-byte chunks to force mid-line and mid-field splits
        for (let i = 0; i < bytes.length; i += 11) {
          yield bytes.slice(i, i + 11);
        }
      }

      let stats = { totalLinesRead: 0, skippedMalformedCount: 0 };
      const records = [];
      for await (const rec of parseNhtsaTsbStream(fragmentedChunks(), {
        onStats: (s) => {
          stats = s;
        },
      })) {
        records.push(rec);
      }

      expect(records).toHaveLength(2);
      expect(stats.totalLinesRead).toBe(4);
      expect(stats.skippedMalformedCount).toBe(1);
      expect(records[0]).toMatchObject({
        tsbId: 'TSB-24-01',
        nhtsaId: '10234567',
        make: 'TOYOTA',
        model: 'CAMRY',
        modelYear: 2021,
        issueDate: '2024-05-15',
      });
      expect(records[1]).toMatchObject({
        tsbId: 'TSB-24-03',
        make: 'FORD',
        model: 'F-150',
        modelYear: 2020,
      });
    });

    it('retries transient 503/timeout failures with backoff and succeeds via injected fetcher', async () => {
      let calls = 0;
      const sleepDelays: number[] = [];

      const csvBody = [
        'NHTSA_ID,BULLETIN_NO,DATE_RECEIVED,MAKE,MODEL,MODEL_YR,COMPONENT,SUMMARY',
        '9001,TSB-CAM-99,2024-07-01,TOYOTA,CAMRY,2019,"SERVICE BRAKES, HYDRAULIC","Replace brake booster check valve, verify vacuum"',
        '9002,TSB-CIV-10,2024-07-02,HONDA,CIVIC,2020,STEERING,"Inspect EPS rack"',
      ].join('\n');

      const mockFetch: typeof fetch = async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('Service Unavailable', { status: 503 });
        }
        if (calls === 2) {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        return new Response(csvBody, { status: 200 });
      };

      const result = await syncNhtsaTsbs({
        feedUrl: 'https://static.nhtsa.gov/odi/ffdd/tsbs/test.csv',
        maxRetries: 3,
        retryBaseDelayMs: 50,
        filterYmm: { make: 'Toyota', model: 'Camry', year: 2019 },
        fetchFn: mockFetch,
        sleepFn: async (ms) => {
          sleepDelays.push(ms);
        },
      });

      expect(calls).toBe(3);
      expect(sleepDelays).toEqual([50, 100]);
      expect(result.attempts).toBe(3);
      expect(result.parsedCount).toBe(2);
      expect(result.matchedCount).toBe(1);
      expect(result.records[0]?.component).toBe('SERVICE BRAKES, HYDRAULIC');
    });

    it('does not retry non-retryable 404 client errors and combines recalls + TSBs cleanly', async () => {
      let clientErrCalls = 0;
      await expect(
        syncNhtsaTsbs({
          feedUrl: 'https://static.nhtsa.gov/odi/ffdd/tsbs/missing.txt',
          maxRetries: 3,
          fetchFn: async () => {
            clientErrCalls += 1;
            return new Response('Not Found', { status: 404 });
          },
          sleepFn: async () => {},
        }),
      ).rejects.toThrow(NhtsaSyncError);
      expect(clientErrCalls).toBe(1);

      const combined = await syncNhtsaRecallsAndTsbs({
        ymm: { year: 2021, make: 'Subaru', model: 'Outback' },
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('recallsByVehicle')) {
            return new Response(
              JSON.stringify({
                results: [
                  {
                    NHTSACampaignNumber: '21V123000',
                    Component: 'FUEL SYSTEM',
                    Summary: 'Fuel pump impeller failure',
                    ParkIt: false,
                    ParkOutSide: false,
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(
            'NHTSA_ID|BULLETIN_NO|DATE_RECEIVED|MAKE|MODEL|MODEL_YR|COMPONENT|SUMMARY\n1|TSB-SUB-1|20230101|SUBARU|OUTBACK|2021|CVT|Update TCU calibration',
            { status: 200 },
          );
        },
      });

      expect(combined.vinSpecificRecallVerified).toBe(false);
      expect(combined.recalls).toHaveLength(1);
      expect(combined.recalls[0]?.campaignNumber).toBe('21V123000');
      expect(combined.tsbs).toHaveLength(1);
      expect(combined.tsbs[0]?.tsbId).toBe('TSB-SUB-1');
    });
  });

  describe('Shop-owned FSM PDF/text chunker & per-tenant indexer', () => {
    it('extracts PDF literal text, chunks with page tracking, and enforces strict per-tenant withTenantTx isolation', async () => {
      const shopAId = '11111111-1111-4111-8111-111111111111';
      const shopBId = '22222222-2222-4222-8222-222222222222';
      const docAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const docBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

      const fakePdf = `%PDF-1.4
1 0 obj << /Type /Page >> stream
BT (Front brake caliper bracket bolt torque: 85 ft-lbs / 115 Nm.) Tj ET
BT (Bleed sequence: RR, LR, RF, LF using DOT 3 brake fluid.) Tj ET
endstream endobj
%%EOF`;

      const extracted = extractFsmPlainText(fakePdf, 'application/pdf');
      expect(extracted).toContain('85 ft-lbs');

      const multiPageChunks = chunkFsmText(
        `Page one intro\n--- Page 2 ---\n${extracted}`,
        { maxChunkChars: 90, overlapChars: 15 },
      );
      expect(multiPageChunks.length).toBeGreaterThanOrEqual(2);
      expect(multiPageChunks[0]?.pageNumber).toBe(1);
      expect(multiPageChunks.at(-1)?.pageNumber).toBe(2);

      // Mock tenant-scoped DB rows partitioned strictly by shop_id passed to withTenantTx
      const dbDocs = new Map<
        string,
        {
          id: string;
          shop_id: string;
          title: string;
          make: string | null;
          model_year_range: string | null;
          s3_key: string;
          page_count: number | null;
          ocr_status: 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';
        }
      >([
        [
          docAId,
          {
            id: docAId,
            shop_id: shopAId,
            title: 'Shop A 2021 Camry FSM',
            make: 'Toyota',
            model_year_range: '2018-2023',
            s3_key: `${shopAId}/manuals/camry-brakes.pdf`,
            page_count: null,
            ocr_status: 'PENDING',
          },
        ],
        [
          docBId,
          {
            id: docBId,
            shop_id: shopBId,
            title: 'Shop B 2020 F-150 FSM',
            make: 'Ford',
            model_year_range: '2018-2020',
            s3_key: `${shopBId}/manuals/f150-wiring.txt`,
            page_count: null,
            ocr_status: 'READY',
          },
        ],
      ]);

      const tenantTxCalls: Array<{ shopId: string; actorId: string }> = [];
      const withTenantTxSpy = async <T>(
        _pool: Pool,
        shopId: string,
        actorId: string,
        fn: (client: PoolClient, db: OpenMechanicDb) => Promise<T>,
      ): Promise<T> => {
        tenantTxCalls.push({ shopId, actorId });
        const fakeClient = {
          query: async (sql: string, params: unknown[] = []) => {
            if (sql.includes('FROM shop_fsm_documents') && sql.includes('FOR UPDATE')) {
              const [docId, tenantId] = params as [string, string];
              const doc = dbDocs.get(docId);
              return { rows: doc && doc.shop_id === tenantId ? [doc] : [] };
            }
            if (sql.includes('UPDATE shop_fsm_documents SET ocr_status')) {
              const doc = dbDocs.get(params[1] as string);
              if (doc && doc.shop_id === shopId) {
                doc.ocr_status = sql.includes("'PROCESSING'") ? 'PROCESSING' : 'FAILED';
              }
              return { rows: [] };
            }
            if (sql.includes("SET ocr_status = 'READY'")) {
              const [pageCount, docId, tenantId] = params as [number, string, string];
              const doc = dbDocs.get(docId);
              if (doc && doc.shop_id === tenantId) {
                doc.ocr_status = 'READY';
                doc.page_count = pageCount;
              }
              return { rows: [] };
            }
            if (sql.includes("WHERE shop_id = $1 AND ocr_status = 'READY'")) {
              const [tenantId] = params as [string];
              return {
                rows: [...dbDocs.values()].filter(
                  (d) => d.shop_id === tenantId && d.ocr_status === 'READY',
                ),
              };
            }
            return { rows: [] };
          },
        } as unknown as PoolClient;
        return fn(fakeClient, {} as OpenMechanicDb);
      };

      const chunkStore = new InMemoryTenantFsmChunkStore();
      const fakePool = {} as Pool;

      const indexed = await indexShopFsmDocument({
        pool: fakePool,
        shopId: shopAId,
        actorId: 'tech-1',
        documentId: docAId,
        rawContent: fakePdf,
        mimeType: 'application/pdf',
        chunkStore,
        withTenantTxFn: withTenantTxSpy,
      });

      expect(indexed.ocrStatus).toBe('READY');
      expect(indexed.chunkCount).toBeGreaterThanOrEqual(1);
      expect(tenantTxCalls).toContainEqual({ shopId: shopAId, actorId: 'tech-1' });

      const shopAHits = await searchShopFsmSnippets({
        pool: fakePool,
        shopId: shopAId,
        actorId: 'advisor-1',
        query: 'caliper bracket torque',
        chunkStore,
        withTenantTxFn: withTenantTxSpy,
      });
      expect(shopAHits).toHaveLength(1);
      expect(shopAHits[0]?.excerpt).toContain('85 ft-lbs');

      // Shop B must see ZERO snippets from Shop A
      const shopBHits = await searchShopFsmSnippets({
        pool: fakePool,
        shopId: shopBId,
        actorId: 'advisor-2',
        query: 'caliper bracket torque',
        chunkStore,
        withTenantTxFn: withTenantTxSpy,
      });
      expect(shopBHits).toHaveLength(0);

      // Guardrail #5: Reject external/copyrighted manual sources
      dbDocs.set(docBId, {
        id: docBId,
        shop_id: shopBId,
        title: 'Blocked External Manual',
        make: 'Honda',
        model_year_range: '2010',
        s3_key: 'https://charm.li/honda/civic.html',
        page_count: null,
        ocr_status: 'PENDING',
      });
      await expect(
        indexShopFsmDocument({
          pool: fakePool,
          shopId: shopBId,
          actorId: 'tech-2',
          documentId: docBId,
          rawContent: 'test',
          chunkStore,
          withTenantTxFn: withTenantTxSpy,
        }),
      ).rejects.toThrow(FsmGuardrailError);
    });
  });

  describe('Deterministic integer-cent daily clearing-account accounting batch', () => {
    it('builds balanced CSV, QuickBooks IIF, QBO, and Xero batches with exact BigInt cents', () => {
      const batch = buildDailyClearingAccountingBatch(
        {
          shopId: '11111111-1111-4111-8111-111111111111',
          fromIso: '2026-11-26T00:00:00.000Z',
          toIso: '2026-11-26T23:59:59.999Z',
          invoices: [
            {
              id: 'inv-1',
              invoiceNumber: 1001,
              roNumber: 501,
              customerName: 'Alice Driver',
              finalizedAtIso: '2026-11-26T15:30:00.000Z',
              status: 'PAID',
              partsSubtotalCents: 24500n,
              laborSubtotalCents: 31000n,
              subletSubtotalCents: 0n,
              feesSubtotalCents: 1500n,
              coresSubtotalCents: 4500n,
              discountCents: 2000n,
              taxCents: 2681n,
              grandTotalCents: 62181n, // 24500+31000+1500+4500-2000+2681 = 62181n
            },
            {
              id: 'inv-void',
              invoiceNumber: 1002,
              roNumber: 502,
              customerName: 'Voided Test',
              finalizedAtIso: '2026-11-26T16:00:00.000Z',
              status: 'VOIDED',
              partsSubtotalCents: 10000n,
              laborSubtotalCents: 0n,
              subletSubtotalCents: 0n,
              feesSubtotalCents: 0n,
              coresSubtotalCents: 0n,
              discountCents: 0n,
              taxCents: 0n,
              grandTotalCents: 10000n,
            },
          ],
          payments: [
            {
              id: 'pay-1',
              invoiceNumber: 1001,
              customerName: 'Alice Driver',
              provider: 'STRIPE',
              tenderType: 'CARD',
              amountCents: 62181n,
              tipCents: 500n,
              settledAtIso: '2026-11-26T15:35:00.000Z',
              status: 'SETTLED',
            },
          ],
          refunds: [
            {
              id: 'ref-1',
              invoiceNumber: 1001,
              customerName: 'Alice Driver',
              provider: 'STRIPE',
              amountCents: 4916n,
              refundedAtIso: '2026-11-26T17:00:00.000Z',
              status: 'SETTLED',
            },
          ],
          creditMemos: [
            {
              id: 'cm-1',
              creditMemoNumber: 201,
              invoiceNumber: 1001,
              customerName: 'Alice Driver',
              reason: 'Core returned',
              subtotalCents: 4500n,
              taxCents: 416n,
              totalCents: 4916n,
              createdAtIso: '2026-11-26T16:55:00.000Z',
            },
          ],
        },
        DEFAULT_COA_MAPPING,
      );

      expect(batch.invoiceCount).toBe(1); // Voided excluded
      expect(batch.paymentCount).toBe(1);
      expect(batch.refundCount).toBe(1);
      expect(batch.creditMemoCount).toBe(1);
      expect(batch.totalDebitsCents).toBe(batch.totalCreditsCents);
      expect(batch.totalDebitsCents).toBe(
        (62181n + 2000n) + (62181n + 500n) + 4916n + 4916n,
      );

      // Verify CSV format and dollar formatting
      expect(batch.csvArtifact.content).toContain('INVOICE,INV-1001');
      expect(batch.csvArtifact.content).toContain('621.81');
      expect(batch.csvArtifact.content).not.toContain('INV-1002');

      // Verify QuickBooks IIF TRNS+SPL blocks sum to exact zero cents
      const iifLines = batch.iifArtifact.content.split('\n');
      let currentBlockCents = 0n;
      for (const line of iifLines) {
        if (line.startsWith('TRNS\t') || line.startsWith('SPL\t')) {
          const amtStr = line.split('\t')[6]!;
          const negative = amtStr.startsWith('-');
          const [whole, frac = '00'] = (negative ? amtStr.slice(1) : amtStr).split('.');
          const cents = BigInt(whole + frac.padEnd(2, '0'));
          currentBlockCents += negative ? -cents : cents;
        } else if (line === 'ENDTRNS') {
          expect(currentBlockCents).toBe(0n);
          currentBlockCents = 0n;
        }
      }

      // Verify structured QBO/Xero batch artifacts
      const qboJson = JSON.parse(batch.qboBatchArtifact.content);
      expect(qboJson.balanced).toBe(true);
      expect(qboJson.totalDebitsCents).toBe(qboJson.totalCreditsCents);
      expect(qboJson.journalEntries).toHaveLength(4);

      const xeroJson = JSON.parse(batch.xeroBatchArtifact.content);
      expect(xeroJson.provider).toBe('xero');
      expect(xeroJson.balanced).toBe(true);

      // Large BigInt formatting without IEEE-754 precision loss
      expect(formatBigIntCents(900719925474099312n)).toBe('9007199254740993.12');
    });
  });

  describe('Retention follow-up scanner', () => {
    it('aggregates declined job totals in BigInt cents and idempotently upserts follow-ups', async () => {
      const queries: Array<{ sql: string; params: unknown[] }> = [];
      let insertIndex = 0;

      const mockClient = {
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          queries.push({ sql, params });
          if (sql.includes('FROM jobs j')) {
            return {
              rows: [
                {
                  job_id: '00000000-0000-0000-0000-000000000101',
                  ro_id: '00000000-0000-0000-0000-000000000201',
                  ro_number: 1002,
                  customer_id: '00000000-0000-0000-0000-000000000301',
                  vehicle_id: '00000000-0000-0000-0000-000000000401',
                  title: 'Rear Differential Service',
                  customer_description: '75W-90 synthetic axle fluid',
                  updated_at: '2026-10-01T12:00:00Z',
                  year: 2018,
                  make: 'GMC',
                  model: 'Yukon',
                },
              ],
            };
          }
          if (sql.includes('FROM line_items') && sql.includes('ANY($2::uuid[])')) {
            return {
              rows: [
                { job_id: '00000000-0000-0000-0000-000000000101', line_subtotal_cents: '18500' },
                { job_id: '00000000-0000-0000-0000-000000000101', line_subtotal_cents: '13900' },
              ],
            };
          }
          if (sql.includes('FROM repair_orders ro')) {
            return {
              rows: [
                {
                  ro_id: '00000000-0000-0000-0000-000000000202',
                  ro_number: 990,
                  customer_id: '00000000-0000-0000-0000-000000000302',
                  vehicle_id: '00000000-0000-0000-0000-000000000402',
                  customer_concern: 'Oil service & filter',
                  closed_anchor: '2026-06-01T12:00:00Z',
                  year: 2020,
                  make: 'Honda',
                  model: 'Accord',
                },
              ],
            };
          }
          if (sql.includes('FROM line_items WHERE shop_id = $1 AND ro_id = $2')) {
            return {
              rows: [{ line_subtotal_cents: '12950' }],
            };
          }
          if (sql.includes('INSERT INTO retention_followups')) {
            insertIndex += 1;
            return {
              rows: [{ id: `00000000-0000-0000-0000-00000000090${insertIndex}` }],
            };
          }
          return { rows: [] };
        }),
      } as unknown as PoolClient;

      const refDate = new Date('2026-11-27T10:00:00Z');
      const result = await scanShopRetentionFollowups(
        mockClient,
        '00000000-0000-0000-0000-00000000000a',
        refDate,
      );

      expect(result.declined_scanned).toBe(1);
      expect(result.maintenance_scanned).toBe(1);
      expect(result.inserted_count).toBe(2);
      expect(result.total_estimated_cents).toBe(32400 + 12950);

      const declinedInsert = queries.find((q) => q.sql.includes("'DECLINED_JOB'"));
      expect(declinedInsert?.params).toContain('32400');
      const maintInsert = queries.find((q) => q.params.includes('OIL_SERVICE_DUE'));
      expect(maintInsert?.params).toContain('12950');
    });
  });
});
