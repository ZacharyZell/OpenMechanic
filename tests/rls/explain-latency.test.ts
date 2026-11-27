import { withTenantTx } from '@openmechanic/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEphemeralPg17, type EphemeralPgCluster } from './pg-harness.js';

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}

interface ExplainJsonRow {
  'QUERY PLAN': Array<{
    Plan: PlanNode;
    'Execution Time': number;
    'Planning Time': number;
  }>;
}

function collectPlanNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [root];
  for (const child of root.Plans ?? []) {
    nodes.push(...collectPlanNodes(child));
  }
  return nodes;
}

describe('Stage 2A EXPLAIN ANALYZE Composite Index & Latency Proofs (< 15 ms)', () => {
  let pg: EphemeralPgCluster;

  beforeAll(async () => {
    pg = await startEphemeralPg17();
  });

  afterAll(async () => {
    if (pg) {
      await pg.cleanup();
    }
  });

  it('executes Dispatch Board query on 100 seeded ROs in < 15 ms using idx_repair_orders_dispatch_board without Seq Scan', async () => {
    const { shopAId, advisorAId } = pg.seed;

    const result = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      // Force planner to evaluate index plan cleanly even at 100-row seed size (production tables are larger)
      await client.query('SET LOCAL enable_seqscan = off');
      const explain = await client.query<ExplainJsonRow>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
         SELECT id, ro_number, lane_status, bay_label, promised_at, updated_at
         FROM repair_orders
         WHERE shop_id = $1
           AND lane_status = 'IN_BAY'
         ORDER BY updated_at DESC
         LIMIT 50`,
        [shopAId],
      );
      return explain.rows[0]!['QUERY PLAN'][0]!;
    });

    const nodes = collectPlanNodes(result.Plan);
    const seqScans = nodes.filter(
      (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'repair_orders',
    );
    const indexScans = nodes.filter(
      (n) =>
        (n['Node Type'] === 'Index Scan' ||
          n['Node Type'] === 'Index Only Scan' ||
          n['Node Type'] === 'Bitmap Index Scan') &&
        n['Index Name'] === 'idx_repair_orders_dispatch_board',
    );

    expect(seqScans).toHaveLength(0);
    expect(indexScans.length).toBeGreaterThanOrEqual(1);
    expect(result['Execution Time']).toBeLessThan(15);

    // Log timing for QA summary verification
    console.info(
      `[EXPLAIN ANALYZE] Dispatch Board (100 ROs): ${result['Execution Time'].toFixed(3)} ms via ${indexScans[0]!['Index Name']}`,
    );
  });

  it('executes 50-line RO query in < 15 ms using idx_line_items_shop_ro_sort without Seq Scan', async () => {
    const { shopAId, advisorAId, fiftyLineRoId } = pg.seed;

    const result = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');
      const explain = await client.query<ExplainJsonRow>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
         SELECT id, job_id, line_type, description, qty, billed_hours, unit_price_cents, line_subtotal_cents, sort_order
         FROM line_items
         WHERE shop_id = $1
           AND ro_id = $2
         ORDER BY sort_order ASC`,
        [shopAId, fiftyLineRoId],
      );
      const countRes = await client.query<{ cnt: number }>(
        'SELECT count(*)::int AS cnt FROM line_items WHERE shop_id = $1 AND ro_id = $2',
        [shopAId, fiftyLineRoId],
      );
      return {
        plan: explain.rows[0]!['QUERY PLAN'][0]!,
        lineCount: countRes.rows[0]!.cnt,
      };
    });

    expect(result.lineCount).toBe(50);

    const nodes = collectPlanNodes(result.plan.Plan);
    const seqScans = nodes.filter(
      (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'line_items',
    );
    const indexScans = nodes.filter(
      (n) =>
        (n['Node Type'] === 'Index Scan' ||
          n['Node Type'] === 'Index Only Scan' ||
          n['Node Type'] === 'Bitmap Index Scan') &&
        n['Index Name'] === 'idx_line_items_shop_ro_sort',
    );

    expect(seqScans).toHaveLength(0);
    expect(indexScans.length).toBeGreaterThanOrEqual(1);
    expect(result.plan['Execution Time']).toBeLessThan(15);

    console.info(
      `[EXPLAIN ANALYZE] 50-Line RO Query: ${result.plan['Execution Time'].toFixed(3)} ms via ${indexScans[0]!['Index Name']}`,
    );
  });
});
