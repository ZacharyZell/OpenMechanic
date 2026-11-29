import { describe, expect, it, vi } from 'vitest';
import { encryptTenantSecret, type SecretKeyring } from '@openmechanic/contracts';
import type { OpenMechanicDb } from '@openmechanic/db';
import type { Pool, PoolClient } from 'pg';
import {
  DEFAULT_COA_MAPPING,
  FsmGuardrailError,
  InMemoryTenantFsmChunkStore,
  NhtsaSyncError,
  assertAllowedNhtsaFeedUrl,
  buildDailyClearingAccountingBatch,
  chunkFsmText,
  dispatchDeferredQuietHoursDeliveries,
  dispatchShopCampaignOrRules,
  evaluateRecipientComplianceGate,
  extractFsmPlainText,
  formatBigIntCents,
  indexShopFsmDocument,
  isShopDueForDailyQboSync,
  isWithinShopQuietHours,
  parseNhtsaTsbStream,
  runDueNhtsaSyncSchedules,
  runDueQboAutoSyncs,
  runShopAutomationSweep,
  scanShopRetentionFollowups,
  searchShopFsmSnippets,
  syncNhtsaRecallsAndTsbs,
  syncNhtsaTsbs,
  upsertNhtsaRecallsBatch,
  upsertNhtsaTsbBatch,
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

  describe('V1.10 Campaign & Lifecycle Automation Dispatcher (TCPA quiet hours, 14d cap, deferred drain)', () => {
    it('enforces shop-local quiet hours, transactional vs marketing opt-in firewall, and 14d marketing frequency cap', () => {
      // 2026-11-27T04:30:00Z = 20:30 America/Los_Angeles (quiet hours)
      const nightPt = new Date('2026-11-27T04:30:00Z');
      // 2026-11-27T18:30:00Z = 10:30 America/Los_Angeles (legal window)
      const dayPt = new Date('2026-11-27T18:30:00Z');

      expect(isWithinShopQuietHours(nightPt, 'America/Los_Angeles').allowed).toBe(false);
      expect(isWithinShopQuietHours(dayPt, 'America/Los_Angeles').allowed).toBe(true);

      const transactionalOnlyCustomer = {
        sms_opt_in: true,
        marketing_sms_opt_in: false,
        marketing_email_opt_in: false,
        phone_e164: '+14155550101',
        email: 'driver@example.com',
      };

      // Transactional reminder IS allowed even when marketing_sms_opt_in is false and capped
      expect(
        evaluateRecipientComplianceGate({
          messageClass: 'TRANSACTIONAL',
          channel: 'SMS',
          now: nightPt,
          shopTimezone: 'America/Los_Angeles',
          customer: transactionalOnlyCustomer,
          hasRecentMarketingDelivery14d: true,
        }),
      ).toEqual({ eligible: true });

      // Marketing SMS MUST be rejected if only sms_opt_in is true (TCPA firewall)
      expect(
        evaluateRecipientComplianceGate({
          messageClass: 'MARKETING',
          channel: 'SMS',
          now: dayPt,
          shopTimezone: 'America/Los_Angeles',
          customer: transactionalOnlyCustomer,
          hasRecentMarketingDelivery14d: false,
        }),
      ).toMatchObject({ eligible: false, status: 'SKIPPED_OPT_OUT' });

      const optedInCustomer = {
        ...transactionalOnlyCustomer,
        marketing_sms_opt_in: true,
        marketing_email_opt_in: true,
      };

      expect(
        evaluateRecipientComplianceGate({
          messageClass: 'MARKETING',
          channel: 'SMS',
          now: nightPt,
          shopTimezone: 'America/Los_Angeles',
          customer: optedInCustomer,
          hasRecentMarketingDelivery14d: false,
        }),
      ).toMatchObject({ eligible: false, status: 'DEFERRED_QUIET_HOURS' });

      expect(
        evaluateRecipientComplianceGate({
          messageClass: 'MARKETING',
          channel: 'SMS',
          now: dayPt,
          shopTimezone: 'America/Los_Angeles',
          customer: optedInCustomer,
          hasRecentMarketingDelivery14d: true,
        }),
      ).toMatchObject({ eligible: false, status: 'SKIPPED_FREQUENCY_CAP' });
    });

    it('defers campaign sends during quiet hours and promotes them via dispatchDeferredQuietHoursDeliveries with GROUP BY reconciliation', async () => {
      const deliveries = new Map<
        string,
        {
          id: string;
          campaign_id: string;
          customer_id: string;
          status: string;
          rendered_body: string;
        }
      >();
      let campaignStatus = 'DRAFT';
      let sentCount = 0;
      let suppressedCount = 0;
      let unsubscribeCount = 0;

      const shopId = '00000000-0000-0000-0000-00000000000a';
      const campaignId = '00000000-0000-0000-0000-000000000ca1';
      const custOptIn = '00000000-0000-0000-0000-0000000000c1';
      const custOptOut = '00000000-0000-0000-0000-0000000000c2';

      const mockClient = {
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes('SELECT name, timezone FROM public.shops')) {
            return { rows: [{ name: 'Bayshore Service', timezone: 'America/Los_Angeles' }] };
          }
          if (sql.includes('FROM public.campaigns c')) {
            return {
              rows: [
                {
                  id: campaignId,
                  channel: 'SMS',
                  segment_type: 'ALL_OPTED_IN',
                  segment_filter_jsonb: {},
                  subject_line: null,
                  message_body: 'Hi {{first_name}}, save with {{promo_code}} at {{shop_name}}!',
                  promo_code: 'BRAKE25',
                },
              ],
            };
          }
          if (sql.includes('FROM public.customers') && !sql.includes('JOIN')) {
            return {
              rows: [
                {
                  id: custOptIn,
                  first_name: 'Elena',
                  last_name: 'Vance',
                  phone_e164: '+14155550101',
                  email: 'elena@example.com',
                  sms_opt_in: true,
                  marketing_sms_opt_in: true,
                  marketing_email_opt_in: true,
                  unsubscribe_token_hash: Buffer.from('abc'),
                },
                {
                  id: custOptOut,
                  first_name: 'Sam',
                  last_name: 'Carter',
                  phone_e164: '+14155550102',
                  email: 'sam@example.com',
                  sms_opt_in: true,
                  marketing_sms_opt_in: false,
                  marketing_email_opt_in: false,
                  unsubscribe_token_hash: null,
                },
              ],
            };
          }
          if (sql.includes("AND message_class = 'MARKETING'") && sql.includes('LIMIT 1')) {
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO public.campaign_deliveries')) {
            const dedupKey = String(params[10]);
            const nextStatus = String(params[9]);
            const existing = deliveries.get(dedupKey);
            if (!existing || existing.status === 'DEFERRED_QUIET_HOURS') {
              const row = {
                id: existing?.id ?? `deliv-${deliveries.size + 1}`,
                campaign_id: String(params[1]),
                customer_id: String(params[3]),
                status: nextStatus,
                rendered_body: String(params[11]),
              };
              deliveries.set(dedupKey, row);
              return { rows: [{ id: row.id, status: row.status }] };
            }
            return { rows: [] };
          }
          if (sql.includes("WHERE d.shop_id = $1 AND d.status = 'DEFERRED_QUIET_HOURS'")) {
            return {
              rows: Array.from(deliveries.values())
                .filter((d) => d.status === 'DEFERRED_QUIET_HOURS')
                .map((d) => ({
                  id: d.id,
                  campaign_id: d.campaign_id,
                  ro_id: null,
                  customer_id: d.customer_id,
                  message_class: 'MARKETING',
                  channel: 'SMS',
                  rendered_body: d.rendered_body,
                  subject_line: null,
                  phone_e164: '+14155550101',
                  email: 'elena@example.com',
                  sms_opt_in: true,
                  marketing_sms_opt_in: true,
                  marketing_email_opt_in: true,
                  unsubscribe_token_hash: Buffer.from('abc'),
                })),
            };
          }
          if (sql.includes('UPDATE public.campaign_deliveries')) {
            const id = String(params[7] ?? params[3]);
            const nextStatus = String(params[0]);
            for (const [k, v] of deliveries.entries()) {
              if (v.id === id) {
                deliveries.set(k, { ...v, status: nextStatus });
              }
            }
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO public.customer_messages')) {
            return { rows: [] };
          }
          if (sql.includes('GROUP BY status')) {
            const grouped = new Map<string, number>();
            for (const d of deliveries.values()) {
              grouped.set(d.status, (grouped.get(d.status) ?? 0) + 1);
            }
            return {
              rows: Array.from(grouped.entries()).map(([status, cnt]) => ({ status, cnt })),
            };
          }
          if (sql.includes('UPDATE public.campaigns')) {
            sentCount = Number(params[1]);
            suppressedCount = Number(params[3]);
            campaignStatus = String(params[4]);
            return { rows: [] };
          }
          if (sql.includes("status = 'DEFERRED_QUIET_HOURS'") && sql.includes('COUNT(*)')) {
            const cnt = Array.from(deliveries.values()).filter(
              (d) => d.status === 'DEFERRED_QUIET_HOURS',
            ).length;
            return { rows: [{ cnt }] };
          }
          if (sql.includes('SET unsubscribe_token_hash')) {
            unsubscribeCount += 1;
            return { rows: [] };
          }
          return { rows: [] };
        }),
      } as unknown as PoolClient;

      // Step 1: Launch at 21:30 PT -> custOptIn deferred, custOptOut skipped, campaign SCHEDULED
      const sendDelivery = vi.fn(async (_req: { body: string }) => ({
        status: 'SENT' as const,
        providerMessageId: 'SM_mock_123',
        smsShareUri: null,
        errorMessage: null,
      }));
      const quietLaunch = await dispatchShopCampaignOrRules(
        mockClient,
        { sendDelivery },
        shopId,
        { campaignId, now: new Date('2026-11-27T05:30:00Z') },
      );

      expect(quietLaunch.status).toBe('SCHEDULED');
      expect(quietLaunch.deferred_count).toBe(1);
      expect(quietLaunch.suppressed_count).toBe(1);
      expect(quietLaunch.sent_count).toBe(0);
      expect(sendDelivery).not.toHaveBeenCalled();

      // Step 2: Drain at 10:30 PT next morning -> deferred row promotes to SENT, campaign promotes to SENT
      const drained = await dispatchDeferredQuietHoursDeliveries(
        mockClient,
        { sendDelivery },
        shopId,
        new Date('2026-11-27T18:30:00Z'),
      );

      expect(drained.checked_count).toBe(1);
      expect(drained.sent_count).toBe(1);
      expect(drained.deferred_remaining).toBe(0);
      expect(campaignStatus).toBe('SENT');
      expect(sentCount).toBe(1);
      expect(suppressedCount).toBe(1);
      expect(sendDelivery).toHaveBeenCalledTimes(1);
      expect(sendDelivery.mock.calls[0]?.[0]?.body).toContain('Reply STOP to opt out.');
      expect(unsubscribeCount).toBe(0);
    });

    it('runs enabled automation rules without leaking marketing messages to unconsented customers', async () => {
      const mockClient = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('SELECT name, timezone FROM public.shops')) {
            return { rows: [{ name: 'Bayshore Service', timezone: 'America/Los_Angeles' }] };
          }
          if (sql.includes("status = 'DEFERRED_QUIET_HOURS'") && sql.includes('COUNT(*)')) {
            return { rows: [{ cnt: 0 }] };
          }
          if (sql.includes("WHERE d.shop_id = $1 AND d.status = 'DEFERRED_QUIET_HOURS'")) {
            return { rows: [] };
          }
          if (sql.includes('FROM public.automation_rules r')) {
            return {
              rows: [
                {
                  id: '00000000-0000-0000-0000-000000000a01',
                  rule_type: 'APPT_REMINDER_48H',
                  name: '48-Hour Appt Reminder',
                  channel: 'SMS',
                  delay_hours: 48,
                  delay_days: 0,
                  cadence_days: 0,
                  message_template: 'Reminder from {{shop_name}} at {{appointment_window}}',
                  promo_coupon_id: null,
                  promo_code: null,
                },
              ],
            };
          }
          if (sql.includes('FROM public.appointments a')) {
            return {
              rows: [
                {
                  id: '00000000-0000-0000-0000-000000000c01',
                  first_name: 'Elena',
                  last_name: 'Vance',
                  phone_e164: '+14155550101',
                  email: null,
                  sms_opt_in: true,
                  marketing_sms_opt_in: false,
                  marketing_email_opt_in: false,
                  unsubscribe_token_hash: null,
                  appointment_id: '00000000-0000-0000-0000-000000000b01',
                  vehicle_id: null,
                  ro_id: null,
                  scheduled_start: '2026-11-28T17:00:00Z',
                  year: 2019,
                  make: 'Honda',
                  model: 'Accord',
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO public.campaign_deliveries')) {
            return { rows: [{ id: 'deliv-auto-1', status: 'MANUAL_URI' }] };
          }
          return { rows: [] };
        }),
      } as unknown as PoolClient;

      const sweep = await runShopAutomationSweep(
        mockClient,
        {},
        '00000000-0000-0000-0000-00000000000a',
        new Date('2026-11-27T18:30:00Z'),
      );

      expect(sweep.rules_evaluated).toBe(1);
      expect(sweep.sent_count).toBe(1);
      expect(sweep.suppressed_count).toBe(0);
    });
  });

  describe('V1.12 NHTSA ODI SSRF Allowlist & Batch UNNEST Upserts', () => {
    it('enforces https://static.nhtsa.gov/odi/ffdd/ allowlist and blocks off-origin redirects without retry', async () => {
      expect(() =>
        assertAllowedNhtsaFeedUrl('https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt'),
      ).not.toThrow();

      for (const bad of [
        'http://static.nhtsa.gov/odi/ffdd/tsbs/x.txt',
        'https://169.254.169.254/odi/ffdd/tsbs/x.txt',
        'https://evil.example.com/odi/ffdd/tsbs/x.txt',
        'https://static.nhtsa.gov/private/x.txt',
      ]) {
        expect(() => assertAllowedNhtsaFeedUrl(bad)).toThrow(NhtsaSyncError);
      }

      let fetchCalls = 0;
      await expect(
        syncNhtsaTsbs({
          feedUrl: 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt',
          maxRetries: 2,
          fetchFn: async () => {
            fetchCalls += 1;
            return new Response(null, {
              status: 302,
              headers: { Location: 'http://169.254.169.254/latest/meta-data' },
            });
          },
        }),
      ).rejects.toThrow(NhtsaSyncError);
      expect(fetchCalls).toBe(1);
    });

    it('reports stream stats even on maxRecords early break and deduplicates UNNEST TSB & Recall batches', async () => {
      const tsv = [
        'NHTSA_ID\tMFR_COMM_ID\tMFR_COMMTYPE\tDATE_RECEIVED\tBULLETIN_NO\tMAKE\tMODEL\tMODEL_YR\tCOMPONENT\tSUMMARY',
        '10174921\tA20-023\tTSB\t20200414\tA20-023\tHONDA\tACCORD\t2019\tFUEL SYSTEM\tCold start injector check',
        '10174921\tA20-023\tTSB\t20200414\tA20-023\tHONDA\tACCORD\t2019\tFUEL SYSTEM\tDuplicate same batch row',
        '10174922\tA20-024\tTSB\t20200415\tA20-024\tHONDA\tACCORD\t2019\tBRAKES\tSecond bulletin',
      ].join('\n');

      const syncRes = await syncNhtsaTsbs({
        maxRecords: 1,
        fetchFn: async () => new Response(tsv, { status: 200 }),
      });
      expect(syncRes.matchedCount).toBe(1);
      expect(syncRes.totalLinesRead).toBeGreaterThanOrEqual(2);

      const capturedQueries: Array<{ sql: string; params: unknown[] }> = [];
      const mockClient = {
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          capturedQueries.push({ sql, params });
          return { rowCount: Array.isArray(params[0]) ? params[0].length : 0, rows: [] };
        }),
      } as unknown as PoolClient;

      const tsbCount = await upsertNhtsaTsbBatch(mockClient, [
        {
          tsbId: 'A20-023',
          nhtsaId: '10174921',
          documentId: 'A20-023',
          make: 'HONDA',
          model: 'ACCORD',
          modelYear: 2019,
          component: 'FUEL',
          summary: 'First',
          issueDate: '2020-04-14',
          mfrCommType: 'TSB',
        },
        {
          tsbId: 'A20-023',
          nhtsaId: '10174921',
          documentId: 'A20-023',
          make: 'HONDA',
          model: 'ACCORD',
          modelYear: 2019,
          component: 'FUEL',
          summary: 'Updated within batch',
          issueDate: '2020-04-14',
          mfrCommType: 'TSB',
        },
      ]);
      expect(tsbCount).toBe(1);
      expect(capturedQueries[0]?.sql).toContain('UNNEST');
      expect((capturedQueries[0]?.params[0] as unknown[]).length).toBe(1);

      const recallCount = await upsertNhtsaRecallsBatch(
        mockClient,
        { year: 2019, make: 'Honda', model: 'Accord' },
        [
          {
            campaignNumber: '23V123000',
            component: 'FUEL PUMP',
            summary: 'Fuel pump impeller swelling',
            consequence: 'Stall',
            remedy: 'Replace pump',
            reportReceivedDate: '2023-03-01',
            parkIt: false,
            parkOutside: false,
          },
          {
            campaignNumber: '23V123000',
            component: 'FUEL PUMP',
            summary: 'Duplicate campaign in batch',
            consequence: null,
            remedy: null,
            reportReceivedDate: null,
            parkIt: false,
            parkOutside: false,
          },
        ],
      );
      expect(recallCount).toBe(1);
    });
  });

  describe('V1.13 Scheduled NHTSA Background Sync (SSRF-hardened)', () => {
    it('processes due schedules, blocks SSRF URLs, and advances next_run_at even on failure', async () => {
      const updates: Array<{ id: string; status: string; nextRunAt: string; error: string | null }> = [];
      const mockClient = {
        release: vi.fn(),
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM public.nhtsa_sync_schedules')) {
            return {
              rows: [
                {
                  id: '00000000-0000-0000-0000-000000000s01',
                  shop_id: '00000000-0000-0000-0000-00000000000a',
                  feed_url: 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt',
                  interval_minutes: 1440,
                },
                {
                  id: '00000000-0000-0000-0000-000000000s02',
                  shop_id: null,
                  feed_url: 'https://169.254.169.254/odi/ffdd/evil.txt',
                  interval_minutes: 60,
                },
              ],
            };
          }
          if (sql.includes('INSERT INTO public.nhtsa_sync_runs')) {
            return { rows: [{ id: 'run-1', started_at: '2026-11-28T12:00:00Z' }] };
          }
          if (sql.includes('INSERT INTO public.nhtsa_tsb_records')) {
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes('UPDATE public.nhtsa_sync_runs')) {
            return { rows: [{ finished_at: '2026-11-28T12:00:01Z' }] };
          }
          if (sql.includes('UPDATE public.nhtsa_sync_schedules')) {
            updates.push({
              id: String(params[5]),
              status: String(params[3]),
              nextRunAt: String(params[1]),
              error: (params[4] as string | null) ?? null,
            });
            return { rows: [] };
          }
          return { rows: [] };
        }),
      } as unknown as PoolClient;

      const tsv = [
        'NHTSA_ID\tMFR_COMM_ID\tMFR_COMMTYPE\tDATE_RECEIVED\tBULLETIN_NO\tMAKE\tMODEL\tMODEL_YR\tCOMPONENT\tSUMMARY',
        '10174921\tA20-023\tTSB\t20200414\tA20-023\tHONDA\tACCORD\t2019\tFUEL SYSTEM\tCold start injector check',
      ].join('\n');

      const result = await runDueNhtsaSyncSchedules(mockClient, {
        now: new Date('2026-11-28T12:00:00Z'),
        fetchFn: async () => new Response(tsv, { status: 200 }),
      });

      expect(result.schedules_checked).toBe(2);
      expect(result.succeeded_count).toBe(1);
      expect(result.failed_count).toBe(1);
      expect(updates[0]).toMatchObject({ status: 'SUCCEEDED', error: null });
      expect(updates[1]?.status).toBe('FAILED');
      expect(updates[1]?.error).toContain('INVALID_FEED_URL');
      expect(updates[1]?.nextRunAt).toBe('2026-11-28T13:00:00.000Z');
    });
  });

  describe('V1.15 QuickBooks Daily Auto-Sync Scheduler (Timezone Idempotency & Lock-Free Refresh)', () => {
    it('evaluates isShopDueForDailyQboSync cleanly across local shop timezone boundaries', () => {
      // 2026-11-29T06:30:00Z == 2026-11-28 22:30 in America/Los_Angeles (UTC-8)
      const la2230 = new Date('2026-11-29T06:30:00Z');
      expect(
        isShopDueForDailyQboSync({
          now: la2230,
          timeZone: 'America/Los_Angeles',
          dailySyncHourLocal: 22,
          lastAutoSyncAt: null,
        }),
      ).toBe(true);

      expect(
        isShopDueForDailyQboSync({
          now: la2230,
          timeZone: 'America/Los_Angeles',
          dailySyncHourLocal: 23,
          lastAutoSyncAt: null,
        }),
      ).toBe(false);

      // Already synced earlier on same local LA calendar day (2026-11-28 15:00 LA = 2026-11-28T23:00:00Z)
      expect(
        isShopDueForDailyQboSync({
          now: la2230,
          timeZone: 'America/Los_Angeles',
          dailySyncHourLocal: 22,
          lastAutoSyncAt: '2026-11-28T23:00:00Z',
        }),
      ).toBe(false);

      // Synced yesterday in LA (2026-11-27 22:05 LA = 2026-11-28T06:05:00Z) -> due again on 2026-11-28 22:30 LA
      expect(
        isShopDueForDailyQboSync({
          now: la2230,
          timeZone: 'America/Los_Angeles',
          dailySyncHourLocal: 22,
          lastAutoSyncAt: '2026-11-28T06:05:00Z',
        }),
      ).toBe(true);
    });

    it('refreshes expired QBO token outside PG tx, pushes invoices, reconciles pulled payments, and handles invalid_grant safely', async () => {
      const keyring: SecretKeyring = {
        activeKeyId: '1',
        keys: { '1': '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' },
      };
      const shopA = '00000000-0000-4000-8000-00000000000a';
      const shopB = '00000000-0000-4000-8000-00000000000b';
      const invId = '00000000-0000-4000-8000-000000000101';
      const roId = '00000000-0000-4000-8000-000000000201';
      const userId = '00000000-0000-4000-8000-000000000301';

      const makeEnv = (shopId: string, refreshTok: string) =>
        encryptTenantSecret(
          JSON.stringify({
            client_id: 'cid-1',
            client_secret: 'csec-1',
            access_token: 'old-expired-access',
            refresh_token: refreshTok,
            realm_id: '913035',
            environment: 'sandbox',
            access_token_expires_at: '2026-11-28T01:00:00Z',
          }),
          { keyring, shopId, entityId: 'shop' },
        );

      const envs: Record<string, unknown> = {
        [shopA]: makeEnv(shopA, 'refresh-ok'),
        [shopB]: makeEnv(shopB, 'refresh-revoked'),
      };
      const settingsUpdates: Array<{ shopId: string; status: string; err: string | null }> = [];
      let insertedPayments = 0;

      const mockClient = {
        release: vi.fn(),
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.includes('set_config')) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM public.shop_integrations') && sql.includes('SELECT')) {
            const sid = String(params[0]);
            return { rows: [{ encrypted_config_jsonb: envs[sid], is_active: true }] };
          }
          if (sql.includes('UPDATE public.shop_integrations')) {
            const sid = String(params[params.length - 1]);
            envs[sid] = JSON.parse(String(params[0]));
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('FROM public.user_shop_roles')) {
            return { rows: [{ user_id: userId }] };
          }
          if (sql.includes('FROM public.qbo_sync_settings')) {
            return {
              rows: [
                {
                  coa_mapping_jsonb: { clearingBankAccount: '35' },
                  cached_accounts_jsonb: [],
                  last_auto_sync_at: null,
                },
              ],
            };
          }
          if (sql.includes('FROM public.invoices i') && !sql.includes('FOR UPDATE OF i')) {
            return {
              rows: [
                {
                  id: invId,
                  ro_id: roId,
                  invoice_number: 1001,
                  tax_cents: '1000',
                  discount_cents: '0',
                  grand_total_cents: '11000',
                  cust_id: 'cust-1',
                  first_name: 'Elena',
                  last_name: 'Vance',
                },
              ],
            };
          }
          if (sql.includes('FROM public.invoices i') && sql.includes('FOR UPDATE OF i')) {
            return {
              rows: [
                {
                  id: invId,
                  ro_id: roId,
                  customer_id: 'cust-1',
                  grand_total_cents: '11000',
                  lane_status: 'INVOICED',
                },
              ],
            };
          }
          if (sql.includes('FROM public.accounting_sync_records') && sql.includes('external_id = $2')) {
            return { rows: [{ local_entity_id: invId }] };
          }
          if (sql.includes('INSERT INTO public.payments')) {
            insertedPayments += 1;
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('FROM public.payments WHERE invoice_id')) {
            return { rows: [{ amount_cents: '11000', status: 'SETTLED' }] };
          }
          if (sql.includes('UPDATE public.qbo_sync_settings')) {
            if (sql.includes("last_auto_sync_status = 'FAILED'")) {
              settingsUpdates.push({
                shopId: String(params[2]),
                status: 'FAILED',
                err: String(params[1]),
              });
            } else {
              settingsUpdates.push({
                shopId: String(params[3]),
                status: String(params[1]),
                err: (params[2] as string | null) ?? null,
              });
            }
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }),
      } as unknown as PoolClient;

      const mockPool = {
        connect: vi.fn(async () => mockClient),
        query: vi.fn(async (sql: string) => {
          if (sql.includes('list_qbo_daily_sync_candidates')) {
            return {
              rows: [
                { shop_id: shopA, timezone: 'America/Los_Angeles', daily_sync_hour_local: 22, last_auto_sync_at: null },
                { shop_id: shopB, timezone: 'America/Los_Angeles', daily_sync_hour_local: 22, last_auto_sync_at: null },
              ],
            };
          }
          return { rows: [], rowCount: 0 };
        }),
      } as unknown as Pool;

      const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/oauth2/v1/tokens/bearer')) {
          const bodyStr = String(init?.body ?? '');
          if (bodyStr.includes('refresh-revoked')) {
            return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked' }), { status: 400 });
          }
          return new Response(
            JSON.stringify({ access_token: 'new-access-tok', refresh_token: 'new-refresh-tok', expires_in: 3600 }),
            { status: 200 },
          );
        }
        if (url.includes('/query') && decodeURIComponent(url).includes('FROM Customer')) {
          return new Response(JSON.stringify({ QueryResponse: { Customer: [{ Id: 'c-1', DisplayName: 'Elena Vance' }] } }), { status: 200 });
        }
        if (url.includes('/invoice')) {
          return new Response(JSON.stringify({ Invoice: { Id: 'qbo-inv-1001', SyncToken: '0' } }), { status: 200 });
        }
        if (url.includes('/query') && decodeURIComponent(url).includes('FROM Payment')) {
          return new Response(
            JSON.stringify({
              QueryResponse: {
                Payment: [{ Id: 'qbo-pay-55', TotalAmt: 110, TxnDate: '2026-11-28', Line: [{ LinkedTxn: [{ TxnId: 'qbo-inv-1001', TxnType: 'Invoice' }] }] }],
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ QueryResponse: { Invoice: [] } }), { status: 200 });
      };

      const res = await runDueQboAutoSyncs(mockPool, {
        now: new Date('2026-11-29T06:30:00Z'),
        fetchFn: mockFetch as typeof fetch,
        keyring,
      });

      expect(res.candidates_checked).toBe(2);
      expect(res.synced_shops).toBe(1);
      expect(res.failed_shops).toBe(1);
      expect(insertedPayments).toBe(1);
      expect(settingsUpdates.find((u) => u.shopId === shopA)?.status).toBe('SUCCEEDED');
      expect(settingsUpdates.find((u) => u.shopId === shopB)).toMatchObject({
        status: 'FAILED',
        err: expect.stringContaining('Token revoked'),
      });
    });
  });
});
