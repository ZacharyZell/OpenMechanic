import {
  seedObjectiveCatalogs,
  seedV114DemoExtras,
  seedV114RepairCatalogs,
  seedV120FleetDemo,
  seedV121WarrantyCoreDemo,
  seedV122KioskLoanerDemo,
  seedV123MultiShopDemo,
  seedV124GoLiveDemo,
  seedV126BookkeeperDemo,
  seedV127TeamDemo,
  withTenantTx,
} from '@openmechanic/db';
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

  it('executes V1.13 inventory, movement ledger, 1,000+ vehicle specs, and SMS inbox queries in < 15 ms using composite & GIN indexes', async () => {
    const { shopAId, advisorAId, customerAId } = pg.seed;
    await seedObjectiveCatalogs(pg.adminPool);

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const invRes = await client.query<{ id: string }>(
        `INSERT INTO inventory_items (shop_id, sku, description, bin_location, qty_on_hand, qty_reserved, reorder_point, avg_cost_cents, category)
         VALUES ($1, 'SKU-EXP-001', 'Synthetic Filter', 'A1-01', 2.0000, 1.0000, 4.0000, 950, 'PART')
         RETURNING id`,
        [shopAId],
      );
      const itemId = invRes.rows[0]!.id;
      await client.query(
        `INSERT INTO inventory_movements (shop_id, inventory_item_id, movement_type, qty_delta, qty_after, reserved_after, unit_cost_cents, value_delta_cents, bin_location)
         VALUES ($1, $2, 'OPENING_BALANCE', 2.0000, 2.0000, 1.0000, 950, 1900, 'A1-01')`,
        [shopAId, itemId],
      );
      await client.query(
        `INSERT INTO customer_messages (shop_id, customer_id, direction, channel, body, delivery_status)
         VALUES ($1, $2, 'INBOUND', 'SMS', 'Can I drop off at 8am?', 'DELIVERED')`,
        [shopAId, customerAId],
      );
    });

    await pg.adminPool.query('ANALYZE inventory_items, inventory_movements, vehicle_service_specs, customer_messages');

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const invBin = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sku, bin_location FROM inventory_items
           WHERE shop_id = $1 AND bin_location = 'A1-01'
           ORDER BY sku ASC LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const invLow = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sku, reorder_point FROM inventory_items
           WHERE shop_id = $1 AND (qty_on_hand - qty_reserved) <= reorder_point
           LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const invMoves = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, movement_type, created_at FROM inventory_movements
           WHERE shop_id = $1 AND inventory_item_id IS NOT NULL
           ORDER BY created_at DESC LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const specsCount = await client.query<{ cnt: number }>('SELECT count(*)::int AS cnt FROM vehicle_service_specs');
      const specsSort = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, make, model, year_to, engine
           FROM vehicle_service_specs
           ORDER BY lower(make), lower(model), year_to DESC NULLS LAST, lower(coalesce(engine, ''))
           LIMIT 50`,
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const inboxUnread = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, customer_id, created_at FROM customer_messages
           WHERE shop_id = $1 AND direction = 'INBOUND' AND read_at IS NULL
           ORDER BY created_at DESC LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return { invBin, invLow, invMoves, specsCount: specsCount.rows[0]!.cnt, specsSort, inboxUnread };
    });

    expect(plans.specsCount).toBeGreaterThanOrEqual(1000);
    for (const [label, qPlan, expectedIdx, rel] of [
      ['inventory_items bin', plans.invBin, 'idx_inventory_items_shop_bin', 'inventory_items'],
      ['inventory_items low_stock', plans.invLow, 'idx_inventory_items_shop_low_stock', 'inventory_items'],
      ['inventory_movements history', plans.invMoves, 'idx_inventory_movements_shop_item_created', 'inventory_movements'],
      ['vehicle_service_specs sort (1000+)', plans.specsSort, 'idx_vehicle_service_specs_sort', 'vehicle_service_specs'],
      ['customer_messages unread', plans.inboxUnread, 'idx_customer_messages_shop_unread', 'customer_messages'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      expect(seqScans, `${label} must not Seq Scan ${rel}: ${JSON.stringify(qPlan.Plan)}`).toHaveLength(0);
      expect(idxScans.length, `${label} must use ${expectedIdx}`).toBeGreaterThanOrEqual(1);
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(`[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${expectedIdx}`);
    }
  });

  it('executes V1.14 repair info wiring, procedure, DTC tree, and confirmed-fix queries in < 15 ms using composite & pg_trgm GIN indexes', async () => {
    const { shopAId, advisorAId } = pg.seed;
    await seedV114RepairCatalogs(pg.adminPool);
    await seedV114DemoExtras(pg.adminPool, pg.seed);

    await pg.adminPool.query(
      'ANALYZE repair_wiring_diagrams, repair_procedures, ro_procedure_progress, dtc_diagnostic_trees, confirmed_fixes',
    );

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const wiringLookup = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, title, system_category
           FROM repair_wiring_diagrams
           WHERE is_active = true
             AND system_category = 'OBD_DLC'
           ORDER BY updated_at DESC
           LIMIT 25`,
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const procLookup = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, title, system_category
           FROM repair_procedures
           WHERE is_active = true
             AND system_category = 'BRAKES'
           ORDER BY updated_at DESC
           LIMIT 25`,
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const dtcLookup = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, dtc_code, title
           FROM dtc_diagnostic_trees
           WHERE lower(dtc_code) = 'p0420'
           LIMIT 10`,
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const fixLookup = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, dtc_code, fix_title, success_count
           FROM confirmed_fixes
           WHERE shop_id = $1
             AND lower(dtc_code) = 'p0420'
           ORDER BY success_count DESC
           LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const fixTrgm = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, dtc_code, symptom
           FROM confirmed_fixes
           WHERE symptom ILIKE '%catalyst%'
           LIMIT 25`,
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return { wiringLookup, procLookup, dtcLookup, fixLookup, fixTrgm };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdxs, rel] of [
      ['repair_wiring_diagrams lookup', plans.wiringLookup, ['idx_repair_wiring_diagrams_lookup'], 'repair_wiring_diagrams'],
      ['repair_procedures lookup', plans.procLookup, ['idx_repair_procedures_lookup'], 'repair_procedures'],
      ['dtc_diagnostic_trees lookup', plans.dtcLookup, ['idx_dtc_trees_code_ymm', 'idx_dtc_trees_active_code'], 'dtc_diagnostic_trees'],
      ['confirmed_fixes shop+dtc lookup', plans.fixLookup, ['idx_confirmed_fixes_shop_dtc_ymm'], 'confirmed_fixes'],
      ['confirmed_fixes symptom search', plans.fixTrgm, ['idx_confirmed_fixes_symptom_trgm', 'idx_confirmed_fixes_shop_dtc_ymm'], 'confirmed_fixes'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          typeof n['Index Name'] === 'string' &&
          (expectedIdxs as readonly string[]).includes(n['Index Name']),
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdxs.join(' or ')}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(`[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`);
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.15 QBO OAuth state and sync settings queries in < 15 ms using indexes without Seq Scan', async () => {
    const { shopAId, advisorAId } = pg.seed;
    const stateHash = 'sha256_explain_v115_state_hash';

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO qbo_oauth_states (
           shop_id, user_id, state_hash, environment, redirect_uri, return_to, expires_at
         ) VALUES ($1, $2, $3, 'sandbox', 'http://127.0.0.1:3100/api/v1/accounting/qbo/oauth/callback', '/counter/settings', now() + interval '10 minutes')`,
        [shopAId, advisorAId, stateHash],
      );
      await client.query(
        `INSERT INTO qbo_sync_settings (
           shop_id, auto_sync_on_finalize, daily_auto_sync_enabled, daily_sync_hour_local
         ) VALUES ($1, true, true, 22)
         ON CONFLICT (shop_id) DO UPDATE SET daily_auto_sync_enabled = true, daily_sync_hour_local = 22`,
        [shopAId],
      );
    });

    await pg.adminPool.query('ANALYZE qbo_oauth_states, qbo_sync_settings');

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const stateByHash = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, shop_id, expires_at FROM qbo_oauth_states
           WHERE state_hash = $1 LIMIT 1`,
          [stateHash],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const stateByShopExpires = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, expires_at FROM qbo_oauth_states
           WHERE shop_id = $1 AND consumed_at IS NULL
           ORDER BY expires_at DESC LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const settingsByPk = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, auto_sync_on_finalize, daily_auto_sync_enabled FROM qbo_sync_settings
           WHERE shop_id = $1`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return { stateByHash, stateByShopExpires, settingsByPk };
    });

    const dailyDuePlan = await (async () => {
      const client = await pg.adminPool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL enable_seqscan = off');
        const res = await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, daily_sync_hour_local, last_auto_sync_at
           FROM qbo_sync_settings
           WHERE daily_auto_sync_enabled = true
           ORDER BY last_auto_sync_at ASC NULLS FIRST`,
        );
        await client.query('COMMIT');
        return res.rows[0]!['QUERY PLAN'][0]!;
      } finally {
        client.release();
      }
    })();

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      ['qbo_oauth_states state_hash lookup', plans.stateByHash, 'qbo_oauth_states_state_hash_key', 'qbo_oauth_states'],
      ['qbo_oauth_states shop+expires lookup', plans.stateByShopExpires, 'idx_qbo_oauth_states_shop_expires', 'qbo_oauth_states'],
      ['qbo_sync_settings PK lookup', plans.settingsByPk, 'qbo_sync_settings_pkey', 'qbo_sync_settings'],
      ['qbo_sync_settings daily_due scan', dailyDuePlan, 'idx_qbo_sync_settings_daily_due', 'qbo_sync_settings'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(`[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`);
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.16 shop_onboarding_state PK and incomplete-shop index queries in < 15 ms without Seq Scan', async () => {
    const { shopAId, advisorAId } = pg.seed;

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO shop_onboarding_state (
           shop_id, current_step, completed_steps_jsonb
         ) VALUES ($1, 'rates_and_jobs', '["shop_profile"]'::jsonb)
         ON CONFLICT (shop_id) DO UPDATE SET current_step = EXCLUDED.current_step`,
        [shopAId],
      );
    });

    await pg.adminPool.query('ANALYZE shop_onboarding_state');

    const pkPlan = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');
      return (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, current_step, completed_steps_jsonb, dismissed_at, completed_at
           FROM shop_onboarding_state
           WHERE shop_id = $1`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;
    });

    const incompletePlan = await (async () => {
      const client = await pg.adminPool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL enable_seqscan = off');
        const res = await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, current_step, updated_at
           FROM shop_onboarding_state
           WHERE completed_at IS NULL AND dismissed_at IS NULL
           ORDER BY updated_at DESC
           LIMIT 25`,
        );
        await client.query('COMMIT');
        return res.rows[0]!['QUERY PLAN'][0]!;
      } finally {
        client.release();
      }
    })();

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx] of [
      ['shop_onboarding_state PK lookup', pkPlan, 'shop_onboarding_state_pkey'],
      ['shop_onboarding_state incomplete scan', incompletePlan, 'idx_shop_onboarding_state_incomplete'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter(
        (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'shop_onboarding_state',
      );
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.17 user_role_onboarding composite PK and idx_user_role_onboarding_incomplete index queries in < 15 ms without Seq Scan', async () => {
    const { shopAId, advisorAId, techAId } = pg.seed;

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step, completed_steps_jsonb
         ) VALUES ($1, $2, 'SERVICE_ADVISOR', 'advisor_intake_vin', '["advisor_desk_setup"]'::jsonb)
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET current_step = EXCLUDED.current_step`,
        [shopAId, advisorAId],
      );
    });

    await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step, completed_at
         ) VALUES ($1, $2, 'TECH', 'tech_ready', now())
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET completed_at = EXCLUDED.completed_at`,
        [shopAId, techAId],
      );
    });

    await pg.adminPool.query('ANALYZE user_role_onboarding');

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const pkPlan = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, user_id, role_code, current_step, completed_steps_jsonb, preferences_jsonb
           FROM user_role_onboarding
           WHERE shop_id = $1 AND user_id = $2 AND role_code = 'SERVICE_ADVISOR'`,
          [shopAId, advisorAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const incompletePlan = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, user_id, role_code, current_step, updated_at
           FROM user_role_onboarding
           WHERE shop_id = $1
             AND user_id = $2
             AND completed_at IS NULL
             AND dismissed_at IS NULL
           ORDER BY updated_at DESC
           LIMIT 10`,
          [shopAId, advisorAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return { pkPlan, incompletePlan };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx] of [
      ['user_role_onboarding PK lookup', plans.pkPlan, 'user_role_onboarding_pkey'],
      ['user_role_onboarding incomplete scan', plans.incompletePlan, 'idx_user_role_onboarding_incomplete'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter(
        (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'user_role_onboarding',
      );
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.18 payroll_periods, payroll_period_lines, employee_pay_plans, and idx_tech_time_entries_shop_pay_period queries in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, multiShopOwnerId, techAId, shopARoIds } = pg.seed;
    const roId = shopARoIds[7]!;

    const seeded = await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO employee_pay_plans (shop_id, user_id, pay_plan_type, flat_rate_cents)
         VALUES ($1, $2, 'FLAT_RATE', 4500)`,
        [shopAId, techAId],
      );

      let targetPeriodId = '';
      for (let i = 0; i < 15; i += 1) {
        const startDay = `2026-${String(Math.floor(i / 4) + 1).padStart(2, '0')}-${String((i % 4) * 7 + 1).padStart(2, '0')}`;
        const endDay = `2026-${String(Math.floor(i / 4) + 1).padStart(2, '0')}-${String((i % 4) * 7 + 7).padStart(2, '0')}`;
        const pid = (
          await client.query<{ id: string }>(
            `INSERT INTO payroll_periods (
               shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
               status, employee_count, total_flagged_hours, total_clocked_minutes, total_gross_cents,
               payroll_disclaimer, created_by_user_id
             ) VALUES (
               $1, 'WEEKLY', $2::date, $3::date, ($2::date)::timestamptz, (($3::date + 1))::timestamptz,
               'LOCKED', 1, 8.00, 480, 36000, 'CA Labor Code 226.2 summary.', $4
             ) RETURNING id`,
            [shopAId, startDay, endDay, multiShopOwnerId],
          )
        ).rows[0]!.id;
        if (i === 0) targetPeriodId = pid;

        await client.query(
          `INSERT INTO payroll_period_lines (
             shop_id, payroll_period_id, user_id, status, employee_name, employee_email,
             role_code, pay_plan_type, flagged_hours, productive_minutes, piece_earnings_cents, gross_pay_cents
           ) VALUES (
             $1, $2, $3, 'LOCKED', 'Tech A', 'tech@shopa.local',
             'TECH', 'FLAT_RATE', 8.00, 480, 36000, 36000
           )`,
          [shopAId, pid, techAId],
        );
      }

      const periodId = targetPeriodId;

      await client.query(
        `INSERT INTO tech_time_entries (
           shop_id, tech_user_id, entry_kind, ro_id, started_at, ended_at,
           clocked_minutes, flagged_hours, is_locked_for_payroll, pay_period_id
         )
         SELECT
           $1, $2, 'JOB_WORK', $3,
           '2026-11-24T16:00:00Z'::timestamptz + (g * interval '5 minutes'),
           '2026-11-24T16:04:00Z'::timestamptz + (g * interval '5 minutes'),
           4, 0.00, (g = 0), CASE WHEN g = 0 THEN $4::uuid ELSE NULL::uuid END
         FROM generate_series(0, 29) AS g`,
        [shopAId, techAId, roId, periodId],
      );

      return { periodId };
    });

    await pg.adminPool.query(
      'ANALYZE employee_pay_plans, payroll_periods, payroll_period_lines, tech_time_entries',
    );

    const plans = await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const periodsByShopStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, period_start, period_end, status, total_gross_cents
           FROM payroll_periods
           WHERE shop_id = $1 AND status = 'LOCKED'
           ORDER BY period_start DESC
           LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const linesByPeriodUser = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, user_id, gross_pay_cents
           FROM payroll_period_lines
           WHERE shop_id = $1 AND payroll_period_id = $2`,
          [shopAId, seeded.periodId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const linesSelfService = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, payroll_period_id, status, gross_pay_cents, created_at
           FROM payroll_period_lines
           WHERE shop_id = $1 AND user_id = $2 AND status IN ('APPROVED', 'LOCKED')
           ORDER BY created_at DESC
           LIMIT 25`,
          [shopAId, techAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const activePayPlans = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, user_id, pay_plan_type
           FROM employee_pay_plans
           WHERE shop_id = $1 AND is_active = true AND user_id = $2`,
          [shopAId, techAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const entriesByPayPeriod = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, tech_user_id, clocked_minutes, started_at
           FROM tech_time_entries
           WHERE shop_id = $1 AND pay_period_id = $2`,
          [shopAId, seeded.periodId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const entriesByStarted = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, tech_user_id, entry_kind, clocked_minutes
           FROM tech_time_entries
           WHERE shop_id = $1
             AND started_at >= '2026-11-23T08:00:00Z'::timestamptz
             AND started_at < '2026-11-30T08:00:00Z'::timestamptz`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        periodsByShopStatus,
        linesByPeriodUser,
        linesSelfService,
        activePayPlans,
        entriesByPayPeriod,
        entriesByStarted,
      };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdxs, rel] of [
      [
        'payroll_periods shop+status+start',
        plans.periodsByShopStatus,
        ['idx_payroll_periods_shop_status_start'],
        'payroll_periods',
      ],
      [
        'payroll_period_lines period+user',
        plans.linesByPeriodUser,
        ['idx_payroll_period_lines_period_user', 'payroll_period_lines_shop_id_payroll_period_id_user_id_key'],
        'payroll_period_lines',
      ],
      [
        'payroll_period_lines self-service user+status',
        plans.linesSelfService,
        ['idx_payroll_period_lines_user_status'],
        'payroll_period_lines',
      ],
      [
        'employee_pay_plans shop+active+user',
        plans.activePayPlans,
        ['idx_employee_pay_plans_shop_active', 'uq_employee_pay_plans_shop_user_active'],
        'employee_pay_plans',
      ],
      [
        'tech_time_entries shop+pay_period',
        plans.entriesByPayPeriod,
        ['idx_tech_time_entries_shop_pay_period'],
        'tech_time_entries',
      ],
      [
        'tech_time_entries shop+started window',
        plans.entriesByStarted,
        ['idx_tech_time_entries_shop_started'],
        'tech_time_entries',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          typeof n['Index Name'] === 'string' &&
          (expectedIdxs as readonly string[]).includes(n['Index Name']),
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdxs.join(' or ')}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.19 obd_scan_sessions, plate_lookup_cache, and normalized vehicles plate lookup in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, advisorAId, techAId, vehicleAId, shopARoIds } = pg.seed;
    const roId = shopARoIds[9]!;

    const seeded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const inspId = (
        await client.query<{ id: string }>(
          `INSERT INTO inspections (shop_id, ro_id, vehicle_id, template_name, tech_user_id)
           VALUES ($1, $2, $3, 'V1.19 EXPLAIN Inspection', $4)
           RETURNING id`,
          [shopAId, roId, vehicleAId, techAId],
        )
      ).rows[0]!.id;

      for (let i = 0; i < 12; i += 1) {
        await client.query(
          `INSERT INTO obd_scan_sessions (
             shop_id, ro_id, inspection_id, vehicle_id, scanned_by_user_id,
             scan_phase, transport_type, battery_voltage_mv, mil_on, confirmed_dtc_count
           ) VALUES (
             $1, $2, $3, $4, $5,
             'DIAGNOSTIC', 'SIMULATOR', 12600, true, 1
           )`,
          [shopAId, roId, inspId, vehicleAId, techAId],
        );
      }

      await client.query(
        `UPDATE vehicles
         SET license_plate = '7ABC-123', plate_state = 'CA'
         WHERE id = $1`,
        [vehicleAId],
      );

      for (let i = 0; i < 15; i += 1) {
        await client.query(
          `INSERT INTO plate_lookup_cache (
             shop_id, state_code, plate_normalized, provider, vin, vin_check_digit_valid
           ) VALUES (
             $1, 'CA', $2, 'sandbox_plate', '1HGCV1F37JA000001', true
           )
           ON CONFLICT (shop_id, state_code, plate_normalized) DO NOTHING`,
          [shopAId, i === 0 ? '7ABC123' : `PLT${String(i).padStart(4, '0')}`],
        );
      }

      return { inspId };
    });

    await pg.adminPool.query('ANALYZE obd_scan_sessions, plate_lookup_cache, vehicles');

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const obdByInsp = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, scan_phase, transport_type, battery_voltage_mv, created_at
           FROM obd_scan_sessions
           WHERE shop_id = $1 AND inspection_id = $2
           ORDER BY created_at DESC
           LIMIT 25`,
          [shopAId, seeded.inspId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const plateCacheLookup = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, vin, year, make, model, expires_at
           FROM plate_lookup_cache
           WHERE shop_id = $1
             AND state_code = 'CA'
             AND plate_normalized = '7ABC123'
             AND expires_at > now()
           ORDER BY expires_at DESC
           LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const vehiclePlateNorm = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, customer_id, vin
           FROM vehicles
           WHERE shop_id = $1
             AND license_plate IS NOT NULL
             AND plate_state IS NOT NULL
             AND upper(plate_state) = 'CA'
             AND upper(regexp_replace(license_plate, '[^A-Za-z0-9]', '', 'g')) = '7ABC123'
           LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return { obdByInsp, plateCacheLookup, vehiclePlateNorm };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdxs, rel] of [
      [
        'obd_scan_sessions shop+insp+created',
        plans.obdByInsp,
        ['idx_obd_scan_sessions_shop_insp_created'],
        'obd_scan_sessions',
      ],
      [
        'plate_lookup_cache shop+plate+exp',
        plans.plateCacheLookup,
        [
          'idx_plate_lookup_cache_shop_plate_exp',
          'plate_lookup_cache_shop_id_state_code_plate_normalized_key',
        ],
        'plate_lookup_cache',
      ],
      [
        'vehicles normalized plate lookup',
        plans.vehiclePlateNorm,
        ['idx_vehicles_shop_plate_norm'],
        'vehicles',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          typeof n['Index Name'] === 'string' &&
          (expectedIdxs as readonly string[]).includes(n['Index Name']),
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdxs.join(' or ')}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.20 0020_fleet_portal_and_pm.sql composite & partial index queries in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, advisorAId, customerAId, vehicleAId } = pg.seed;
    const fleetDemo = await seedV120FleetDemo(pg.adminPool, pg.seed);

    const seeded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const revRes = await client.query<{ id: string }>(
        `SELECT id FROM ro_revisions WHERE shop_id = $1 AND ro_id = $2 LIMIT 1`,
        [shopAId, fleetDemo.awaitingAuthRoId],
      );
      const revId = revRes.rows[0]!.id;

      // Insert additional PM rules on another customer/vehicle so customer+vehicle selectivity favors idx_fleet_vehicle_pm_rules_shop_cust_veh
      for (let i = 0; i < 20; i += 1) {
        await client.query(
          `INSERT INTO fleet_vehicle_pm_rules (
             shop_id, customer_id, vehicle_id, pm_tier, title, interval_miles, next_due_mileage, is_active
           ) VALUES ($1, $2, $3, 'PM_A', $4, 5000, 70000, false)`,
          [shopAId, customerAId, vehicleAId, `Archived PM Rule ${i}`],
        );
      }

      for (let i = 0; i < 6; i += 1) {
        await client.query(
          `INSERT INTO fleet_po_authorizations (
             shop_id, customer_id, ro_id, ro_revision_id, authorizer_name, authorizer_contact,
             authorized_total_cents, decision
           ) VALUES ($1, $2, $3, $4, 'Travis Holden', 'ap@northbayfleet.example', 118500, 'DECLINED')`,
          [shopAId, fleetDemo.customerId, fleetDemo.awaitingAuthRoId, revId],
        );
      }

      return { revId };
    });

    await pg.adminPool.query(
      'ANALYZE customers, fleet_account_policies, fleet_vehicle_pm_rules, fleet_portal_tokens, fleet_po_authorizations',
    );

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const customersFleet = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, company_name, net_terms_days, account_code
           FROM customers
           WHERE shop_id = $1 AND (is_fleet = true OR customer_type = 'FLEET')
           ORDER BY company_name ASC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const policyByUpdated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, customer_id, auto_approve_cap_cents, updated_at
           FROM fleet_account_policies
           WHERE shop_id = $1
           ORDER BY updated_at DESC
           LIMIT 25`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const pmCustVeh = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, pm_tier, title, next_due_mileage
           FROM fleet_vehicle_pm_rules
           WHERE shop_id = $1 AND customer_id = $2 AND vehicle_id = $3 AND is_active = true`,
          [shopAId, fleetDemo.customerId, fleetDemo.silveradoVehicleId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const pmVehDue = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, pm_tier, next_due_date, next_due_mileage
           FROM fleet_vehicle_pm_rules
           WHERE shop_id = $1 AND vehicle_id = $2
           ORDER BY next_due_date ASC NULLS LAST, next_due_mileage ASC NULLS LAST`,
          [shopAId, fleetDemo.silveradoVehicleId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const pmDot = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, vehicle_id, dot_annual_due_date
           FROM fleet_vehicle_pm_rules
           WHERE shop_id = $1
             AND customer_id = $2
             AND is_active = true
             AND dot_inspection_tracked = true
           ORDER BY dot_annual_due_date ASC NULLS LAST`,
          [shopAId, fleetDemo.customerId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const portalTokens = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, label, expires_at, revoked_at, created_at
           FROM fleet_portal_tokens
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY created_at DESC
           LIMIT 25`,
          [shopAId, fleetDemo.customerId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const poAuthCust = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, fleet_po_number, decision, authorized_at
           FROM fleet_po_authorizations
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY authorized_at DESC
           LIMIT 25`,
          [shopAId, fleetDemo.customerId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const poAuthRo = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, fleet_po_number, decision, authorized_at
           FROM fleet_po_authorizations
           WHERE shop_id = $1 AND ro_id = $2
           ORDER BY authorized_at DESC
           LIMIT 25`,
          [shopAId, fleetDemo.awaitingAuthRoId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const poAuthRev = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, fleet_po_number, decision
           FROM fleet_po_authorizations
           WHERE shop_id = $1 AND ro_revision_id = $2`,
          [shopAId, seeded.revId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        customersFleet,
        policyByUpdated,
        pmCustVeh,
        pmVehDue,
        pmDot,
        portalTokens,
        poAuthCust,
        poAuthRo,
        poAuthRev,
      };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      ['customers shop+fleet', plans.customersFleet, 'idx_customers_shop_fleet', 'customers'],
      [
        'fleet_account_policies shop+updated',
        plans.policyByUpdated,
        'idx_fleet_account_policies_shop_updated',
        'fleet_account_policies',
      ],
      [
        'fleet_vehicle_pm_rules shop+cust+veh',
        plans.pmCustVeh,
        'idx_fleet_vehicle_pm_rules_shop_cust_veh',
        'fleet_vehicle_pm_rules',
      ],
      [
        'fleet_vehicle_pm_rules shop+veh+due',
        plans.pmVehDue,
        'idx_fleet_vehicle_pm_rules_shop_veh_due',
        'fleet_vehicle_pm_rules',
      ],
      [
        'fleet_vehicle_pm_rules partial dot',
        plans.pmDot,
        'idx_fleet_vehicle_pm_rules_shop_dot',
        'fleet_vehicle_pm_rules',
      ],
      [
        'fleet_portal_tokens shop+cust+created',
        plans.portalTokens,
        'idx_fleet_portal_tokens_shop_cust_created',
        'fleet_portal_tokens',
      ],
      [
        'fleet_po_authorizations shop+cust+auth',
        plans.poAuthCust,
        'idx_fleet_po_auth_shop_cust_auth',
        'fleet_po_authorizations',
      ],
      [
        'fleet_po_authorizations shop+ro+auth',
        plans.poAuthRo,
        'idx_fleet_po_auth_shop_ro_auth',
        'fleet_po_authorizations',
      ],
      [
        'fleet_po_authorizations shop+rev',
        plans.poAuthRev,
        'idx_fleet_po_auth_shop_rev',
        'fleet_po_authorizations',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.21 0021_warranty_cores_rma_and_sublets.sql all 13 composite & partial index queries in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, advisorAId, vendorAId, shopARoIds } = pg.seed;
    const v121Demo = await seedV121WarrantyCoreDemo(pg.adminPool, pg.seed);
    const otherRoId = shopARoIds[10]!;

    const seeded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const partLineRes = await client.query<{ id: string }>(
        `SELECT ro_line_item_id AS id FROM parts_core_returns
         WHERE shop_id = $1 AND ro_line_item_id IS NOT NULL LIMIT 1`,
        [shopAId],
      );
      const targetLineItemId = partLineRes.rows[0]!.id;

      const altVendorId = (
        await client.query<{ id: string }>(
          `INSERT INTO vendors (shop_id, name, account_number, payment_terms)
           VALUES ($1, 'V1.21 Secondary Core Vendor', 'V2-121', 'NET_30')
           RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;

      // Seed enough varied rows across statuses, ROs, vendors, and invoices so the planner selects each specific index
      for (let i = 0; i < 20; i += 1) {
        await client.query(
          `INSERT INTO parts_core_returns (
             shop_id, ro_id, vendor_id, part_sku, part_description,
             customer_core_cents, vendor_core_cents, status, return_deadline_date
           ) VALUES (
             $1, $2, $3, $4, $5,
             5000, 5000, 'VENDOR_CREDITED', (CURRENT_DATE + ($6::int * interval '1 day'))::date
           )`,
          [shopAId, otherRoId, altVendorId, `EX-CORE-${i}`, `Credited Core ${i}`, i + 1],
        );

        await client.query(
          `INSERT INTO parts_rma_claims (
             shop_id, claim_number, claim_type, status, vendor_id, original_ro_id,
             part_description, failure_reason, parts_claim_cents, labor_claim_cents
           ) VALUES (
             $1, $2, 'DEFECTIVE_RETURN', 'CREDITED', $3, $4,
             $5, 'Historical RMA', 10000, 0
           )`,
          [shopAId, `RMA-HIST-${i}`, altVendorId, otherRoId, `Historical Part ${i}`],
        );

        await client.query(
          `INSERT INTO warranty_claims (
             shop_id, ro_id, invoice_id, provider_name, contract_number, status
           ) VALUES (
             $1, $2, NULL, 'Historical Warranty Co', $3, 'CLOSED'
           )`,
          [shopAId, otherRoId, `HIST-WC-${i}`],
        );

        await client.query(
          `INSERT INTO sublet_work_orders (
             shop_id, sublet_po_number, ro_id, vendor_id, category, description,
             vendor_cost_cents, customer_price_cents, status
           ) VALUES (
             $1, $2, $3, $4, 'TOWING', $5,
             8000, 12500, 'CANCELLED'
           )`,
          [shopAId, `SUB-HIST-${i}`, otherRoId, altVendorId, `Historical Sublet ${i}`],
        );
      }

      return { targetLineItemId };
    });

    await pg.adminPool.query(
      'ANALYZE parts_core_returns, parts_rma_claims, warranty_claims, sublet_work_orders',
    );

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const coreRoLine = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, status, vendor_core_cents
           FROM parts_core_returns
           WHERE shop_id = $1 AND ro_line_item_id = $2 AND ro_line_item_id IS NOT NULL`,
          [shopAId, seeded.targetLineItemId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const coreStatusDeadline = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, part_description, return_deadline_date
           FROM parts_core_returns
           WHERE shop_id = $1 AND status = 'IN_CORE_BIN'
           ORDER BY return_deadline_date ASC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const coreShopRo = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, part_description, created_at
           FROM parts_core_returns
           WHERE shop_id = $1 AND ro_id = $2
           ORDER BY created_at DESC`,
          [shopAId, v121Demo.roId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const coreVendorDeadline = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, part_description, return_deadline_date
           FROM parts_core_returns
           WHERE shop_id = $1 AND vendor_id = $2
           ORDER BY return_deadline_date ASC`,
          [shopAId, vendorAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const rmaStatusCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, claim_number, status, created_at
           FROM parts_rma_claims
           WHERE shop_id = $1 AND status = 'CREDIT_PENDING'
           ORDER BY created_at DESC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const rmaVendorStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, claim_number, status
           FROM parts_rma_claims
           WHERE shop_id = $1 AND vendor_id = $2 AND status = 'CREDIT_PENDING'`,
          [shopAId, vendorAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const rmaShopRo = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, claim_number
           FROM parts_rma_claims
           WHERE shop_id = $1 AND original_ro_id = $2`,
          [shopAId, v121Demo.roId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const wcStatusCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, provider_name, status, created_at
           FROM warranty_claims
           WHERE shop_id = $1 AND status = 'APPROVED'
           ORDER BY created_at DESC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const wcRoCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, provider_name, created_at
           FROM warranty_claims
           WHERE shop_id = $1 AND ro_id = $2
           ORDER BY created_at DESC`,
          [shopAId, v121Demo.roId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const wcInvoice = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, provider_name, warranty_payable_cents
           FROM warranty_claims
           WHERE shop_id = $1 AND invoice_id = $2`,
          [shopAId, v121Demo.invoiceId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const subStatusCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sublet_po_number, status, created_at
           FROM sublet_work_orders
           WHERE shop_id = $1 AND status = 'INVOICED_ON_RO'
           ORDER BY created_at DESC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const subRoCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sublet_po_number, created_at
           FROM sublet_work_orders
           WHERE shop_id = $1 AND ro_id = $2
           ORDER BY created_at DESC`,
          [shopAId, v121Demo.roId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const subVendorStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sublet_po_number, status
           FROM sublet_work_orders
           WHERE shop_id = $1 AND vendor_id = $2 AND status = 'INVOICED_ON_RO'`,
          [shopAId, vendorAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        coreRoLine,
        coreStatusDeadline,
        coreShopRo,
        coreVendorDeadline,
        rmaStatusCreated,
        rmaVendorStatus,
        rmaShopRo,
        wcStatusCreated,
        wcRoCreated,
        wcInvoice,
        subStatusCreated,
        subRoCreated,
        subVendorStatus,
      };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      [
        'parts_core_returns partial uq shop+ro_line',
        plans.coreRoLine,
        'uq_parts_core_returns_shop_ro_line',
        'parts_core_returns',
      ],
      [
        'parts_core_returns shop+status+deadline',
        plans.coreStatusDeadline,
        'idx_parts_core_returns_shop_status_deadline',
        'parts_core_returns',
      ],
      [
        'parts_core_returns shop+ro',
        plans.coreShopRo,
        'idx_parts_core_returns_shop_ro',
        'parts_core_returns',
      ],
      [
        'parts_core_returns shop+vendor+deadline',
        plans.coreVendorDeadline,
        'idx_parts_core_returns_shop_vendor_deadline',
        'parts_core_returns',
      ],
      [
        'parts_rma_claims shop+status+created',
        plans.rmaStatusCreated,
        'idx_parts_rma_claims_shop_status_created',
        'parts_rma_claims',
      ],
      [
        'parts_rma_claims shop+vendor+status',
        plans.rmaVendorStatus,
        'idx_parts_rma_claims_shop_vendor_status',
        'parts_rma_claims',
      ],
      [
        'parts_rma_claims shop+ro',
        plans.rmaShopRo,
        'idx_parts_rma_claims_shop_ro',
        'parts_rma_claims',
      ],
      [
        'warranty_claims shop+status+created',
        plans.wcStatusCreated,
        'idx_warranty_claims_shop_status_created',
        'warranty_claims',
      ],
      [
        'warranty_claims shop+ro+created',
        plans.wcRoCreated,
        'idx_warranty_claims_shop_ro_created',
        'warranty_claims',
      ],
      [
        'warranty_claims shop+invoice',
        plans.wcInvoice,
        'idx_warranty_claims_shop_invoice',
        'warranty_claims',
      ],
      [
        'sublet_work_orders shop+status+created',
        plans.subStatusCreated,
        'idx_sublet_work_orders_shop_status_created',
        'sublet_work_orders',
      ],
      [
        'sublet_work_orders shop+ro+created',
        plans.subRoCreated,
        'idx_sublet_work_orders_shop_ro_created',
        'sublet_work_orders',
      ],
      [
        'sublet_work_orders shop+vendor+status',
        plans.subVendorStatus,
        'idx_sublet_work_orders_shop_vendor_status',
        'sublet_work_orders',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.22 0022_kiosk_loaners_and_shuttle.sql all 14 unique, composite & partial index queries in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, advisorAId, techAId, customerAId, shopARoIds } = pg.seed;
    const v122Demo = await seedV122KioskLoanerDemo(pg.adminPool, pg.seed);
    const primaryRoId = shopARoIds[0]!;
    const otherRoId = shopARoIds[10]!;

    const seeded = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const lnr01Id = (
        await client.query<{ id: string }>(
          `SELECT id FROM loaner_vehicles WHERE shop_id = $1 AND unit_number = 'LNR-01' LIMIT 1`,
          [shopAId],
        )
      ).rows[0]!.id;

      const altCustomerId = (
        await client.query<{ id: string }>(
          `INSERT INTO customers (shop_id, customer_type, first_name, last_name, phone_e164)
           VALUES ($1, 'RETAIL', 'Alt', 'Borrower', '+14155550999')
           RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;

      // Seed enough varied rows across statuses, ROs, vehicles, customers & drivers so Postgres picks each specific index
      for (let i = 0; i < 20; i += 1) {
        await client.query(
          `INSERT INTO kiosk_dropoffs (
             shop_id, key_tag_code, customer_name, customer_phone, vehicle_make, vehicle_model,
             concern_summary, status, converted_ro_id
           ) VALUES (
             $1, $2, $3, '+14155550100', 'Toyota', 'Camry',
             'Routine maintenance', 'CONVERTED_TO_RO', $4
           )`,
          [shopAId, `KD-HIST-${i}`, `Historical Kiosk ${i}`, otherRoId],
        );

        const histVehId = (
          await client.query<{ id: string }>(
            `INSERT INTO loaner_vehicles (
               shop_id, unit_number, year, make, model, license_plate,
               insurance_expires_date, registration_expires_date, status
             ) VALUES (
               $1, $2, 2023, 'Honda', 'Civic', $3,
               (CURRENT_DATE + ($4::int * interval '1 day'))::date,
               (CURRENT_DATE + ($4::int * interval '1 day'))::date,
               'RETIRED'
             ) RETURNING id`,
            [shopAId, `LNR-H-${i}`, `HPLT${i}`, 60 + i],
          )
        ).rows[0]!.id;

        await client.query(
          `INSERT INTO loaner_agreements (
             shop_id, agreement_number, loaner_vehicle_id, ro_id, customer_id,
             driver_license_number, driver_license_state, driver_license_expires_date,
             customer_insurance_carrier, customer_insurance_policy_no, customer_insurance_expires_date,
             status, checked_out_at, due_back_at, returned_at, odometer_out, odometer_in, fuel_out_pct, fuel_in_pct
           ) VALUES (
             $1, $2, $3, $4, $5,
             'D800000', 'CA', CURRENT_DATE + 365,
             'Geico', 'POL-H', CURRENT_DATE + 180,
             'RETURNED', now() - interval '10 days', now() - interval '8 days', now() - interval '8 days',
             10000, 10050, 100, 100
           )`,
          [shopAId, `LA-HIST-${i}`, histVehId, otherRoId, altCustomerId],
        );

        await client.query(
          `INSERT INTO shuttle_requests (
             shop_id, ro_id, customer_id, passenger_name, passenger_phone, direction,
             pickup_address, dropoff_address, scheduled_window_start, scheduled_window_end,
             assigned_driver_user_id, status
           ) VALUES (
             $1, $2, $3, $4, '+14155550199', 'DROP_OFF',
             'Shop', 'Home', now() - interval '2 days', now() - interval '1 day',
             $5, 'COMPLETED'
           )`,
          [shopAId, otherRoId, altCustomerId, `Hist Rider ${i}`, techAId],
        );
      }

      return { lnr01Id };
    });

    await pg.adminPool.query(
      'ANALYZE kiosk_dropoffs, loaner_vehicles, loaner_agreements, shuttle_requests',
    );

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const kdByTag = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, key_tag_code, status
           FROM kiosk_dropoffs
           WHERE shop_id = $1 AND key_tag_code = 'KD-101'`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const kdStatusCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, key_tag_code, status, created_at
           FROM kiosk_dropoffs
           WHERE shop_id = $1 AND status = 'WAITING_KEYS'
           ORDER BY created_at DESC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const kdConvertedRo = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, key_tag_code, converted_ro_id
           FROM kiosk_dropoffs
           WHERE shop_id = $1 AND converted_ro_id = $2 AND converted_ro_id IS NOT NULL`,
          [shopAId, otherRoId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const lvByUnit = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, unit_number, status
           FROM loaner_vehicles
           WHERE shop_id = $1 AND unit_number = 'LNR-02'`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const lvStatusUnit = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, unit_number, status
           FROM loaner_vehicles
           WHERE shop_id = $1 AND status = 'AVAILABLE'
           ORDER BY unit_number ASC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const lvCompliance = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, unit_number, insurance_expires_date, registration_expires_date
           FROM loaner_vehicles
           WHERE shop_id = $1
             AND insurance_expires_date <= (CURRENT_DATE + interval '30 days')::date
           ORDER BY insurance_expires_date ASC, registration_expires_date ASC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const laByNumber = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, agreement_number, status
           FROM loaner_agreements
           WHERE shop_id = $1 AND agreement_number = 'LA-2026-001'`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const laActiveVehicle = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, agreement_number, status
           FROM loaner_agreements
           WHERE shop_id = $1
             AND loaner_vehicle_id = $2
             AND status IN ('ACTIVE', 'OVERDUE')`,
          [shopAId, seeded.lnr01Id],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const laStatusDue = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, agreement_number, due_back_at
           FROM loaner_agreements
           WHERE shop_id = $1 AND status = 'ACTIVE'
           ORDER BY due_back_at ASC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const laByRo = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, agreement_number, ro_id
           FROM loaner_agreements
           WHERE shop_id = $1 AND ro_id = $2 AND ro_id IS NOT NULL`,
          [shopAId, primaryRoId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const laByCustomer = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, agreement_number, created_at
           FROM loaner_agreements
           WHERE shop_id = $1 AND customer_id = $2
           ORDER BY created_at DESC`,
          [shopAId, customerAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const srStatusWindow = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, passenger_name, scheduled_window_start
           FROM shuttle_requests
           WHERE shop_id = $1 AND status = 'REQUESTED'
           ORDER BY scheduled_window_start ASC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const srDriverStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, passenger_name, status
           FROM shuttle_requests
           WHERE shop_id = $1 AND assigned_driver_user_id = $2 AND status = 'ASSIGNED'`,
          [shopAId, advisorAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const srByRo = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, passenger_name, ro_id
           FROM shuttle_requests
           WHERE shop_id = $1 AND ro_id = $2 AND ro_id IS NOT NULL`,
          [shopAId, primaryRoId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        kdByTag,
        kdStatusCreated,
        kdConvertedRo,
        lvByUnit,
        lvStatusUnit,
        lvCompliance,
        laByNumber,
        laActiveVehicle,
        laStatusDue,
        laByRo,
        laByCustomer,
        srStatusWindow,
        srDriverStatus,
        srByRo,
      };
    });

    expect(v122Demo.kioskDropoffIds.length).toBeGreaterThanOrEqual(2);

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      ['kiosk_dropoffs uq shop+key_tag', plans.kdByTag, 'uq_kiosk_dropoffs_shop_key_tag', 'kiosk_dropoffs'],
      [
        'kiosk_dropoffs shop+status+created',
        plans.kdStatusCreated,
        'idx_kiosk_dropoffs_shop_status_created',
        'kiosk_dropoffs',
      ],
      [
        'kiosk_dropoffs partial shop+converted_ro',
        plans.kdConvertedRo,
        'idx_kiosk_dropoffs_shop_converted_ro',
        'kiosk_dropoffs',
      ],
      ['loaner_vehicles uq shop+unit', plans.lvByUnit, 'uq_loaner_vehicles_shop_unit', 'loaner_vehicles'],
      [
        'loaner_vehicles shop+status+unit',
        plans.lvStatusUnit,
        'idx_loaner_vehicles_shop_status_unit',
        'loaner_vehicles',
      ],
      [
        'loaner_vehicles shop+compliance',
        plans.lvCompliance,
        'idx_loaner_vehicles_shop_compliance',
        'loaner_vehicles',
      ],
      [
        'loaner_agreements uq shop+number',
        plans.laByNumber,
        'uq_loaner_agreements_shop_number',
        'loaner_agreements',
      ],
      [
        'loaner_agreements partial uq active vehicle',
        plans.laActiveVehicle,
        'uq_loaner_agreements_active_vehicle',
        'loaner_agreements',
      ],
      [
        'loaner_agreements shop+status+due',
        plans.laStatusDue,
        'idx_loaner_agreements_shop_status_due',
        'loaner_agreements',
      ],
      [
        'loaner_agreements partial shop+ro',
        plans.laByRo,
        'idx_loaner_agreements_shop_ro',
        'loaner_agreements',
      ],
      [
        'loaner_agreements shop+customer+created',
        plans.laByCustomer,
        'idx_loaner_agreements_shop_customer',
        'loaner_agreements',
      ],
      [
        'shuttle_requests shop+status+window',
        plans.srStatusWindow,
        'idx_shuttle_requests_shop_status_window',
        'shuttle_requests',
      ],
      [
        'shuttle_requests shop+driver+status',
        plans.srDriverStatus,
        'idx_shuttle_requests_shop_driver_status',
        'shuttle_requests',
      ],
      [
        'shuttle_requests partial shop+ro',
        plans.srByRo,
        'idx_shuttle_requests_shop_ro',
        'shuttle_requests',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.23 0023_multi_location_and_transfers.sql all composite, unique, partial & BitmapOr index queries in < 15 ms with 0 Seq Scan', async () => {
    const { orgAId, orgBId, shopAId, shopBId, advisorAId, advisorBId } = pg.seed;
    const v123 = await seedV123MultiShopDemo(pg.adminPool, pg.seed);

    // Seed Shop B2 + Org B transfers so Shop A / Shop A2 queries are selectively filtered in BitmapOr plans
    const shopB2Id = (
      await pg.adminPool.query<{ id: string }>(
        `INSERT INTO public.shops (
           organization_id, name, public_slug, phone, address, state_code, compliance_profile, timezone
         ) VALUES (
           $1, 'Yonkers Annex', 'shop-b-yonkers', '+19145550199', '100 Main St, Yonkers, NY 10701',
           'NY', 'NY_82', 'America/New_York'
         ) RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const shopBItemId = (
      await pg.adminPool.query<{ id: string }>(
        `INSERT INTO public.inventory_items (
           shop_id, sku, brand, description, bin_location, qty_on_hand, reorder_point, avg_cost_cents, default_retail_cents
         ) VALUES ($1, 'ORGB-PAD-1', 'OEM', 'Org B Brake Pad', 'B-1', '50.0000', '2.0000', 3000, 6000)
         ON CONFLICT (shop_id, sku) DO UPDATE SET qty_on_hand = '50.0000'
         RETURNING id`,
        [shopBId],
      )
    ).rows[0]!.id;

    for (let i = 0; i < 40; i += 1) {
      const trfBId = (
        await pg.adminPool.query<{ id: string }>(
          `INSERT INTO inter_shop_transfers (
             organization_id, transfer_number, from_shop_id, to_shop_id, status,
             total_cost_cents, requested_by_user_id, created_at
           ) VALUES (
             $1, $2, $3, $4, 'REQUESTED', 3000, $5, now() - ($6::int * interval '1 hour')
           ) RETURNING id`,
          [orgBId, `TRF-ORGB-${100 + i}`, shopBId, shopB2Id, advisorBId, i + 1],
        )
      ).rows[0]!.id;
      await pg.adminPool.query(
        `INSERT INTO inter_shop_transfer_lines (
           transfer_id, source_stock_item_id, sku, description, qty_requested_micro, unit_cost_cents, line_cost_cents
         ) VALUES ($1, $2, 'ORGB-PAD-1', 'Org B Brake Pad', 10000, 3000, 3000)`,
        [trfBId, shopBItemId],
      );
    }

    const { sourceRotorId, destPadId, multiLineTransferId } = await withTenantTx(
      pg.appPool,
      shopAId,
      advisorAId,
      async (client) => {
        const rotorId = (
          await client.query<{ id: string }>(
            `SELECT id FROM inventory_items WHERE shop_id = $1 AND sku = 'ACD-18A2802' LIMIT 1`,
            [shopAId],
          )
        ).rows[0]!.id;

        const padAId = (
          await client.query<{ id: string }>(
            `SELECT id FROM inventory_items WHERE shop_id = $1 AND sku = 'ACD-17D1363CH' LIMIT 1`,
            [shopAId],
          )
        ).rows[0]?.id;

        const padA2Id = (
          await pg.adminPool.query<{ id: string }>(
            `SELECT id FROM inventory_items WHERE shop_id = $1 AND sku = 'ACD-17D1363CH' LIMIT 1`,
            [v123.shopA2Id],
          )
        ).rows[0]!.id;

        // Seed 120 varied historical transfers across statuses & directions so Postgres picks each specific index cleanly
        for (let i = 0; i < 120; i += 1) {
          const isReverse = i % 2 === 1;
          const fromId = isReverse ? v123.shopA2Id : shopAId;
          const toId = isReverse ? shopAId : v123.shopA2Id;
          const status = i < 4 ? 'REQUESTED' : i < 8 ? 'IN_TRANSIT' : 'RECEIVED';

          const trfId = (
            await pg.adminPool.query<{ id: string }>(
              `INSERT INTO inter_shop_transfers (
                 organization_id, transfer_number, from_shop_id, to_shop_id, status,
                 total_cost_cents, requested_by_user_id, created_at
               ) VALUES (
                 $1, $2, $3, $4, $5, 5400, $6, now() - ($7::int * interval '1 hour')
               ) RETURNING id`,
              [orgAId, `TRF-HIST-${100 + i}`, fromId, toId, status, advisorAId, i + 1],
            )
          ).rows[0]!.id;

          const srcId = isReverse ? padA2Id : i % 4 === 0 ? rotorId : (padAId ?? rotorId);
          const dstId = status === 'RECEIVED' ? (isReverse ? padAId ?? rotorId : padA2Id) : null;
          await pg.adminPool.query(
            `INSERT INTO inter_shop_transfer_lines (
               transfer_id, source_stock_item_id, destination_stock_item_id,
               sku, description, qty_requested_micro, qty_shipped_micro, qty_received_micro,
               unit_cost_cents, line_cost_cents, sort_order
             ) VALUES (
               $1, $2, $3, $4, 'Historical Transfer Line',
               10000, $5, $6, 4600, 4600, 0
             )`,
            [
              trfId,
              srcId,
              dstId,
              srcId === rotorId ? 'ACD-18A2802' : 'ACD-17D1363CH',
              status === 'REQUESTED' ? 0 : 10000,
              status === 'RECEIVED' ? 10000 : 0,
            ],
          );
        }

        // Create 1 multi-line transfer with 16 distinct SKUs so (transfer_id, source_stock_item_id) is strictly more selective than (transfer_id, sort_order)
        const multiLineTransferId = (
          await pg.adminPool.query<{ id: string }>(
            `INSERT INTO inter_shop_transfers (
               organization_id, transfer_number, from_shop_id, to_shop_id, status,
               total_cost_cents, requested_by_user_id
             ) VALUES ($1, 'TRF-MULTILINE-EXPLAIN', $2, $3, 'REQUESTED', 16000, $4)
             RETURNING id`,
            [orgAId, shopAId, v123.shopA2Id, advisorAId],
          )
        ).rows[0]!.id;

        await pg.adminPool.query(
          `INSERT INTO inter_shop_transfer_lines (
             transfer_id, source_stock_item_id, sku, description, qty_requested_micro, unit_cost_cents, line_cost_cents, sort_order
           ) VALUES ($1, $2, 'ACD-18A2802', 'Coated Front Brake Rotor', 10000, 5400, 5400, 0)`,
          [multiLineTransferId, rotorId],
        );
        for (let k = 1; k < 16; k += 1) {
          const itemRes = await pg.adminPool.query<{ id: string }>(
            `INSERT INTO inventory_items (
               shop_id, sku, brand, description, bin_location, qty_on_hand, reorder_point, avg_cost_cents, default_retail_cents
             ) VALUES ($1, $2, 'OEM', $3, 'A-999', '10.0000', '1.0000', 1000, 2000)
             RETURNING id`,
            [shopAId, `V123-EXPLAIN-SKU-${k}`, `Explain SKU ${k}`],
          );
          await pg.adminPool.query(
            `INSERT INTO inter_shop_transfer_lines (
               transfer_id, source_stock_item_id, sku, description, qty_requested_micro, unit_cost_cents, line_cost_cents, sort_order
             ) VALUES ($1, $2, $3, $4, 10000, 1000, 1000, $5)`,
            [multiLineTransferId, itemRes.rows[0]!.id, `V123-EXPLAIN-SKU-${k}`, `Explain SKU ${k}`, k],
          );
        }

        return { sourceRotorId: rotorId, destPadId: padA2Id, multiLineTransferId };
      },
    );

    await pg.adminPool.query('ANALYZE inter_shop_transfers, inter_shop_transfer_lines');

    // A. Tenant-scoped queries under om_app RLS
    const appPlans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const rlsDualShopBitmapOr = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, transfer_number, status, created_at
           FROM inter_shop_transfers
           ORDER BY created_at DESC`,
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const fromShopStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, transfer_number, status, created_at
           FROM inter_shop_transfers
           WHERE from_shop_id = $1 AND status = 'REQUESTED'
           ORDER BY created_at DESC`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const linesByTransfer = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sku, qty_requested_micro, sort_order
           FROM inter_shop_transfer_lines
           WHERE transfer_id = $1
           ORDER BY sort_order ASC`,
          [v123.transferId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const linesUqTransferSource = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, sku
           FROM inter_shop_transfer_lines
           WHERE transfer_id = $1 AND source_stock_item_id = $2`,
          [multiLineTransferId, sourceRotorId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const linesBySource = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, transfer_id
           FROM inter_shop_transfer_lines
           WHERE source_stock_item_id = $1`,
          [sourceRotorId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const linesByDest = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, transfer_id
           FROM inter_shop_transfer_lines
           WHERE destination_stock_item_id = $1 AND destination_stock_item_id IS NOT NULL`,
          [destPadId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        rlsDualShopBitmapOr,
        fromShopStatus,
        linesByTransfer,
        linesUqTransferSource,
        linesBySource,
        linesByDest,
      };
    });

    const toShopPlans = await withTenantTx(
      pg.appPool,
      v123.shopA2Id,
      v123.partsUserId,
      async (client) => {
        await client.query('SET LOCAL enable_seqscan = off');
        const toShopStatus = (
          await client.query<ExplainJsonRow>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
             SELECT id, transfer_number, status, created_at
             FROM inter_shop_transfers
             WHERE to_shop_id = $1 AND status = 'REQUESTED'
             ORDER BY created_at DESC`,
            [v123.shopA2Id],
          )
        ).rows[0]!['QUERY PLAN'][0]!;
        return { toShopStatus };
      },
    );

    // B. Org-level queries matching SECURITY DEFINER RPC / unique number lookup (bypassing dual-shop RLS)
    const adminClient = await pg.adminPool.connect();
    let orgCreatedPlan: ExplainJsonRow['QUERY PLAN'][0];
    let orgNumberPlan: ExplainJsonRow['QUERY PLAN'][0];
    try {
      await adminClient.query('BEGIN');
      await adminClient.query('SET LOCAL enable_seqscan = off');

      orgCreatedPlan = (
        await adminClient.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, transfer_number, created_at
           FROM inter_shop_transfers
           WHERE organization_id = $1
           ORDER BY created_at DESC
           LIMIT 10`,
          [orgAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      orgNumberPlan = (
        await adminClient.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, transfer_number, status
           FROM inter_shop_transfers
           WHERE organization_id = $1 AND transfer_number = 'TRF-2026-001'`,
          [orgAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      await adminClient.query('ROLLBACK');
    } finally {
      adminClient.release();
    }

    // Verify dual-shop RLS uses BitmapOr across both from_shop and to_shop indexes with 0 Seq Scan
    const rlsNodes = collectPlanNodes(appPlans.rlsDualShopBitmapOr.Plan);
    expect(
      rlsNodes.filter(
        (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'inter_shop_transfers',
      ),
    ).toHaveLength(0);
    expect(
      rlsNodes.some((n) => n['Node Type'] === 'BitmapOr'),
      `Expected BitmapOr in plan: ${JSON.stringify(appPlans.rlsDualShopBitmapOr.Plan)}`,
    ).toBe(true);
    expect(
      rlsNodes.some((n) => n['Index Name'] === 'idx_inter_shop_transfers_from_shop'),
    ).toBe(true);
    expect(
      rlsNodes.some((n) => n['Index Name'] === 'idx_inter_shop_transfers_to_shop'),
    ).toBe(true);
    expect(appPlans.rlsDualShopBitmapOr['Execution Time']).toBeLessThan(15);
    console.info(
      `[EXPLAIN ANALYZE] inter_shop_transfers dual-shop RLS BitmapOr: ${appPlans.rlsDualShopBitmapOr['Execution Time'].toFixed(3)} ms`,
    );

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      [
        'inter_shop_transfers from_shop+status+created',
        appPlans.fromShopStatus,
        'idx_inter_shop_transfers_from_shop',
        'inter_shop_transfers',
      ],
      [
        'inter_shop_transfers to_shop+status+created',
        toShopPlans.toShopStatus,
        'idx_inter_shop_transfers_to_shop',
        'inter_shop_transfers',
      ],
      [
        'inter_shop_transfers org+created',
        orgCreatedPlan,
        'idx_inter_shop_transfers_org_created',
        'inter_shop_transfers',
      ],
      [
        'inter_shop_transfers uq org+number',
        orgNumberPlan,
        'uq_inter_shop_transfers_org_number',
        'inter_shop_transfers',
      ],
      [
        'inter_shop_transfer_lines transfer+sort_order',
        appPlans.linesByTransfer,
        'idx_inter_shop_transfer_lines_transfer',
        'inter_shop_transfer_lines',
      ],
      [
        'inter_shop_transfer_lines uq transfer+source_item',
        appPlans.linesUqTransferSource,
        'uq_inter_shop_transfer_lines_source',
        'inter_shop_transfer_lines',
      ],
      [
        'inter_shop_transfer_lines source_stock_item_id',
        appPlans.linesBySource,
        'idx_inter_shop_transfer_lines_source',
        'inter_shop_transfer_lines',
      ],
      [
        'inter_shop_transfer_lines partial destination_stock_item_id',
        appPlans.linesByDest,
        'idx_inter_shop_transfer_lines_dest',
        'inter_shop_transfer_lines',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.24 0024_golive_backup_and_diagnostics.sql all 5 composite & partial index queries in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId } = pg.seed;
    const v124 = await seedV124GoLiveDemo(pg.adminPool, pg.seed);
    expect(v124.backupDrillId).toBeTruthy();
    expect(v124.readinessSnapshotId).toBeTruthy();

    const validSha = 'b'.repeat(64);
    const targetSnapshotId = (
      await pg.adminPool.query<{ id: string }>(
        `INSERT INTO public.shop_backup_snapshots (
           shop_id, created_by_user_id, label, schema_version, record_counts_jsonb,
           sha256_checksum, byte_size, storage_path
         ) VALUES ($1, $2, 'V1.24 Explain Target', '0024', '{}'::jsonb, $3, 1024, 'backups/explain-target.json')
         RETURNING id`,
        [shopAId, advisorAId, validSha],
      )
    ).rows[0]!.id;

    // Seed varied Shop A & Shop B history so PostgreSQL selects each specific 0024 index cleanly
    for (let i = 0; i < 60; i += 1) {
      const drillStatus = i < 3 ? 'FAILED' : 'PASSED';
      const checkStatus = i < 3 ? 'BLOCKED' : i < 20 ? 'READY' : 'WARNINGS';
      await pg.adminPool.query(
        `INSERT INTO public.backup_verification_drills (
           shop_id, backup_job_id, encryption_algo, sha256_checksum,
           restore_duration_ms, status, error_summary, run_by_user_id, verified_at
         ) VALUES ($1, $2, 'AES-256-GCM', $3, 12, $4, $5, $6, now() - ($7::int * interval '1 hour'))`,
        [
          shopAId,
          i === 5 ? targetSnapshotId : null,
          validSha,
          drillStatus,
          drillStatus === 'FAILED' ? 'Simulated explain failure' : null,
          advisorAId,
          i + 1,
        ],
      );
      await pg.adminPool.query(
        `INSERT INTO public.golive_readiness_checks (
           shop_id, overall_status, score_pct, checks_jsonb, run_by_user_id, created_at
         ) VALUES ($1, $2, $3, '[]'::jsonb, $4, now() - ($5::int * interval '1 hour'))`,
        [shopAId, checkStatus, checkStatus === 'READY' ? 100 : 75, advisorAId, i + 1],
      );
    }

    for (let i = 0; i < 40; i += 1) {
      await pg.adminPool.query(
        `INSERT INTO public.backup_verification_drills (
           shop_id, encryption_algo, sha256_checksum, restore_duration_ms, status, run_by_user_id, verified_at
         ) VALUES ($1, 'AES-256-GCM', $2, 10, 'PASSED', $3, now() - ($4::int * interval '1 hour'))`,
        [shopBId, validSha, advisorBId, i + 1],
      );
      await pg.adminPool.query(
        `INSERT INTO public.golive_readiness_checks (
           shop_id, overall_status, score_pct, checks_jsonb, run_by_user_id, created_at
         ) VALUES ($1, 'WARNINGS', 80, '[]'::jsonb, $2, now() - ($3::int * interval '1 hour'))`,
        [shopBId, advisorBId, i + 1],
      );
    }

    await pg.adminPool.query('ANALYZE backup_verification_drills, golive_readiness_checks');

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const drillsShopVerified = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, status, verified_at
           FROM backup_verification_drills
           WHERE shop_id = $1
           ORDER BY verified_at DESC
           LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const drillsShopStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, status, verified_at
           FROM backup_verification_drills
           WHERE shop_id = $1 AND status = 'FAILED'
           ORDER BY verified_at DESC
           LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const drillsByJob = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, backup_job_id, status
           FROM backup_verification_drills
           WHERE shop_id = $1 AND backup_job_id = $2 AND backup_job_id IS NOT NULL`,
          [shopAId, targetSnapshotId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const checksShopCreated = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, overall_status, score_pct, created_at
           FROM golive_readiness_checks
           WHERE shop_id = $1
           ORDER BY created_at DESC
           LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const checksShopStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, overall_status, score_pct, created_at
           FROM golive_readiness_checks
           WHERE shop_id = $1 AND overall_status = 'BLOCKED'
           ORDER BY created_at DESC
           LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        drillsShopVerified,
        drillsShopStatus,
        drillsByJob,
        checksShopCreated,
        checksShopStatus,
      };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      [
        'backup_verification_drills shop+verified_at',
        plans.drillsShopVerified,
        'idx_backup_verification_drills_shop_verified',
        'backup_verification_drills',
      ],
      [
        'backup_verification_drills shop+status+verified_at',
        plans.drillsShopStatus,
        'idx_backup_verification_drills_shop_status',
        'backup_verification_drills',
      ],
      [
        'backup_verification_drills partial shop+backup_job_id',
        plans.drillsByJob,
        'idx_backup_verification_drills_job',
        'backup_verification_drills',
      ],
      [
        'golive_readiness_checks shop+created_at',
        plans.checksShopCreated,
        'idx_golive_readiness_checks_shop_created',
        'golive_readiness_checks',
      ],
      [
        'golive_readiness_checks shop+overall_status+created_at',
        plans.checksShopStatus,
        'idx_golive_readiness_checks_shop_status',
        'golive_readiness_checks',
      ],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.25 0025_v125_ux_hardening.sql kiosk_walkaround_photos shop+created_at index query in < 15 ms with 0 Seq Scan', async () => {
    const { shopAId, shopBId } = pg.seed;
    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );

    for (let i = 0; i < 60; i += 1) {
      await pg.adminPool.query(
        `INSERT INTO public.kiosk_walkaround_photos (shop_id, mime_type, byte_size, blob_bytes, created_at)
         VALUES ($1, 'image/png', $2, $3, now() - ($4::int * interval '1 minute'))`,
        [i % 2 === 0 ? shopAId : shopBId, pngBytes.length, pngBytes, i + 1],
      );
    }
    await pg.adminPool.query('ANALYZE public.kiosk_walkaround_photos');

    const qPlan = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');
      return (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, mime_type, byte_size, created_at
           FROM public.kiosk_walkaround_photos
           WHERE shop_id = $1
           ORDER BY created_at DESC
           LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;
    });

    const nodes = collectPlanNodes(qPlan.Plan);
    const seqScans = nodes.filter(
      (n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'kiosk_walkaround_photos',
    );
    const idxScans = nodes.filter(
      (n) =>
        (n['Node Type'] === 'Index Scan' ||
          n['Node Type'] === 'Index Only Scan' ||
          n['Node Type'] === 'Bitmap Index Scan') &&
        n['Index Name'] === 'idx_kiosk_walkaround_photos_shop_created',
    );
    expect(seqScans).toHaveLength(0);
    expect(idxScans.length).toBeGreaterThanOrEqual(1);
    expect(qPlan['Execution Time']).toBeLessThan(15);
    console.info(
      `[EXPLAIN ANALYZE] kiosk_walkaround_photos shop+created_at: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name']}`,
    );
  });

  it('executes V1.26 0026_bookkeeper_closeout_tax_and_pto.sql all 6 tables and 0026 partial indexes in < 15 ms with 0 unintended Seq Scan', async () => {
    const { shopAId, shopBId, advisorAId, techAId } = pg.seed;
    const v126 = await seedV126BookkeeperDemo(pg.adminPool, pg.seed);
    expect(v126.seededRoNumbers).toEqual([1120, 1121, 1122, 1123]);

    // Seed history rows across Shop A & Shop B so planner cleanly exercises every 0026 index
    for (let i = 1; i <= 40; i += 1) {
      await pg.adminPool.query(
        `INSERT INTO public.daily_closeout_batches (shop_id, business_date, status, ro_count)
         VALUES ($1, ($2::date - ($3::int)), $4, 3)
         ON CONFLICT (shop_id, business_date) DO NOTHING`,
        [i % 2 === 0 ? shopAId : shopBId, v126.businessDate, i, i < 10 ? 'OPEN' : 'CLOSED'],
      );
      await pg.adminPool.query(
        `INSERT INTO public.pto_requests (shop_id, user_id, pto_type, start_date, end_date, requested_minutes, status, reason)
         VALUES ($1, $2, 'VACATION', ($3::date + ($4::int)), ($3::date + ($4::int)), 240, $5, 'Explain plan fixture')`,
        [i % 2 === 0 ? shopAId : shopBId, techAId, v126.businessDate, i, i % 3 === 0 ? 'PENDING' : 'APPROVED'],
      );
      await pg.adminPool.query(
        `INSERT INTO public.pto_ledger_entries (shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes, effective_date, notes)
         VALUES ($1, $2, 'VACATION', 'WEEKLY_ACCRUAL', 60, 2400 + ($3::int * 60), $4::date, 'Explain ledger fixture')`,
        [i % 2 === 0 ? shopAId : shopBId, techAId, i, v126.businessDate],
      );
    }

    await pg.adminPool.query(
      'ANALYZE public.shop_closeout_settings, public.daily_closeout_batches, public.ro_bookkeeper_audits, public.employee_pto_profiles, public.pto_requests, public.pto_ledger_entries, public.invoices, public.payments',
    );

    const plans = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query('SET LOCAL enable_seqscan = off');

      const closeoutSettings = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT shop_id, qbd_deposit_bank_account, enable_iif_cogs_split
           FROM public.shop_closeout_settings
           WHERE shop_id = $1`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const batchesByDate = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, business_date, status
           FROM public.daily_closeout_batches
           WHERE shop_id = $1
           ORDER BY business_date DESC
           LIMIT 14`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const batchesByStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, business_date, status
           FROM public.daily_closeout_batches
           WHERE shop_id = $1 AND status = 'OPEN'
           ORDER BY business_date DESC
           LIMIT 10`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const auditsByDateStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, ro_id, audit_status
           FROM public.ro_bookkeeper_audits
           WHERE shop_id = $1 AND business_date = $2::date AND audit_status = 'PENDING'`,
          [shopAId, v126.businessDate],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const ptoProfileByUser = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, hire_date, sick_balance_minutes, vacation_balance_minutes
           FROM public.employee_pto_profiles
           WHERE shop_id = $1 AND user_id = $2`,
          [shopAId, techAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const ptoRequestsByStatus = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, user_id, status, start_date
           FROM public.pto_requests
           WHERE shop_id = $1 AND status = 'PENDING'
           ORDER BY start_date DESC
           LIMIT 20`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const ptoRequestsByUser = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, pto_type, start_date, status
           FROM public.pto_requests
           WHERE shop_id = $1 AND user_id = $2
           ORDER BY start_date DESC
           LIMIT 20`,
          [shopAId, techAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const ptoLedgerByUser = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, pto_type, delta_minutes, created_at
           FROM public.pto_ledger_entries
           WHERE shop_id = $1 AND user_id = $2
           ORDER BY created_at DESC
           LIMIT 25`,
          [shopAId, techAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const invoicesFinalized = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, ro_id, finalized_at
           FROM public.invoices
           WHERE shop_id = $1 AND status <> 'VOIDED'
           ORDER BY finalized_at DESC
           LIMIT 20`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      const paymentsSettled = (
        await client.query<ExplainJsonRow>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
           SELECT id, invoice_id, settled_at
           FROM public.payments
           WHERE shop_id = $1 AND status = 'SETTLED'
           ORDER BY settled_at DESC
           LIMIT 20`,
          [shopAId],
        )
      ).rows[0]!['QUERY PLAN'][0]!;

      return {
        closeoutSettings,
        batchesByDate,
        batchesByStatus,
        auditsByDateStatus,
        ptoProfileByUser,
        ptoRequestsByStatus,
        ptoRequestsByUser,
        ptoLedgerByUser,
        invoicesFinalized,
        paymentsSettled,
      };
    });

    const failures: string[] = [];
    for (const [label, qPlan, expectedIdx, rel] of [
      ['shop_closeout_settings pkey', plans.closeoutSettings, 'shop_closeout_settings_pkey', 'shop_closeout_settings'],
      ['daily_closeout_batches shop+date', plans.batchesByDate, 'idx_daily_closeout_batches_shop_date', 'daily_closeout_batches'],
      ['daily_closeout_batches shop+status+date', plans.batchesByStatus, 'idx_daily_closeout_batches_shop_status', 'daily_closeout_batches'],
      ['ro_bookkeeper_audits shop+date+status', plans.auditsByDateStatus, 'idx_ro_bookkeeper_audits_shop_date_status', 'ro_bookkeeper_audits'],
      ['employee_pto_profiles shop+user', plans.ptoProfileByUser, 'idx_employee_pto_profiles_shop_user', 'employee_pto_profiles'],
      ['pto_requests shop+status+dates', plans.ptoRequestsByStatus, 'idx_pto_requests_shop_status_dates', 'pto_requests'],
      ['pto_requests shop+user+dates', plans.ptoRequestsByUser, 'idx_pto_requests_shop_user_dates', 'pto_requests'],
      ['pto_ledger_entries shop+user+created', plans.ptoLedgerByUser, 'idx_pto_ledger_entries_shop_user_created', 'pto_ledger_entries'],
      ['invoices partial shop+finalized_at', plans.invoicesFinalized, 'idx_invoices_shop_finalized_at', 'invoices'],
      ['payments partial shop+settled_at', plans.paymentsSettled, 'idx_payments_shop_settled_at', 'payments'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          (n['Node Type'] === 'Index Scan' ||
            n['Node Type'] === 'Index Only Scan' ||
            n['Node Type'] === 'Bitmap Index Scan') &&
          n['Index Name'] === expectedIdx,
      );
      if (seqScans.length > 0 || idxScans.length === 0) {
        failures.push(`${label} (expected ${expectedIdx}): ${JSON.stringify(qPlan.Plan)}`);
      }
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? seqScans[0]?.['Node Type']}`,
      );
    }
    expect(failures).toEqual([]);
  });

  it('executes V1.27 0027 session-state, PIN lookup, and staff_invite_tokens index queries in < 15 ms without unintended Seq Scan', async () => {
    const { shopAId, techAId, multiShopOwnerId } = pg.seed;
    await seedV127TeamDemo(pg.adminPool, pg.seed);

    const tokenHash = Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex');
    await pg.adminPool.query(
      `INSERT INTO public.staff_invite_tokens (shop_id, user_id, created_by_user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '72 hours')
       ON CONFLICT (token_hash) DO NOTHING`,
      [shopAId, techAId, multiShopOwnerId, tokenHash],
    );
    await pg.adminPool.query('ANALYZE users, user_shop_roles, staff_invite_tokens');

    const plans = await (async () => {
      const adminClient = await pg.adminPool.connect();
      let sessionVerify: ExplainJsonRow['QUERY PLAN'][0];
      let pinEmailLookup: ExplainJsonRow['QUERY PLAN'][0];
      let inviteResolveByHash: ExplainJsonRow['QUERY PLAN'][0];
      try {
        await adminClient.query('BEGIN');
        await adminClient.query('SET LOCAL enable_seqscan = off');
        sessionVerify = (
          await adminClient.query<ExplainJsonRow>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
             SELECT u.id, u.is_active, usr.is_active AS membership_active, u.token_version
             FROM public.users u
             JOIN public.user_shop_roles usr ON usr.user_id = u.id AND usr.shop_id = $2
             WHERE u.id = $1
             LIMIT 1`,
            [techAId, shopAId],
          )
        ).rows[0]!['QUERY PLAN'][0]!;

        pinEmailLookup = (
          await adminClient.query<ExplainJsonRow>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
             SELECT u.id, u.pin_hash
             FROM public.users u
             WHERE pg_catalog.lower(pg_catalog.btrim(u.email)) = pg_catalog.lower(pg_catalog.btrim($1))
             LIMIT 1`,
            ['tech@shopa.local'],
          )
        ).rows[0]!['QUERY PLAN'][0]!;

        inviteResolveByHash = (
          await adminClient.query<ExplainJsonRow>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
             SELECT sit.id, sit.shop_id, sit.user_id, sit.expires_at
             FROM public.staff_invite_tokens sit
             WHERE sit.token_hash = $1
             LIMIT 1`,
            [tokenHash],
          )
        ).rows[0]!['QUERY PLAN'][0]!;
        await adminClient.query('ROLLBACK');
      } finally {
        adminClient.release();
      }

      const tenantPlans = await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query('SET LOCAL enable_seqscan = off');

        const inviteTokenByShopHash = (
          await client.query<ExplainJsonRow>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
             SELECT id, shop_id, user_id, expires_at
             FROM public.staff_invite_tokens
             WHERE shop_id = $1 AND token_hash = $2
             LIMIT 1`,
            [shopAId, tokenHash],
          )
        ).rows[0]!['QUERY PLAN'][0]!;

        const inviteTokensByShopUser = (
          await client.query<ExplainJsonRow>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
             SELECT id, expires_at, created_at
             FROM public.staff_invite_tokens
             WHERE shop_id = $1 AND user_id = $2
             ORDER BY created_at DESC
             LIMIT 5`,
            [shopAId, techAId],
          )
        ).rows[0]!['QUERY PLAN'][0]!;

        return { inviteTokenByShopHash, inviteTokensByShopUser };
      });

      return {
        sessionVerify,
        pinEmailLookup,
        inviteResolveByHash,
        ...tenantPlans,
      };
    })();

    for (const [label, qPlan, rel] of [
      ['verify_user_session_state join', plans.sessionVerify, 'user_shop_roles'],
      ['authenticate_pin_lookup lower(btrim(email))', plans.pinEmailLookup, 'users'],
      ['resolve_staff_invite_token hash', plans.inviteResolveByHash, 'staff_invite_tokens'],
      ['staff_invite_tokens shop+token_hash', plans.inviteTokenByShopHash, 'staff_invite_tokens'],
      ['staff_invite_tokens shop+user+created', plans.inviteTokensByShopUser, 'staff_invite_tokens'],
    ] as const) {
      const nodes = collectPlanNodes(qPlan.Plan);
      const seqScans = nodes.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === rel);
      const idxScans = nodes.filter(
        (n) =>
          n['Node Type'] === 'Index Scan' ||
          n['Node Type'] === 'Index Only Scan' ||
          n['Node Type'] === 'Bitmap Index Scan',
      );
      expect(seqScans, `${label} must not Seq Scan ${rel}: ${JSON.stringify(qPlan.Plan)}`).toHaveLength(0);
      expect(idxScans.length, `${label} must use an index scan`).toBeGreaterThanOrEqual(1);
      expect(qPlan['Execution Time']).toBeLessThan(15);
      console.info(
        `[EXPLAIN ANALYZE] ${label}: ${qPlan['Execution Time'].toFixed(3)} ms via ${idxScans[0]?.['Index Name'] ?? 'index'}`,
      );
    }
  });
});
