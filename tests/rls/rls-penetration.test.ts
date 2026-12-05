import { createHash, randomUUID } from 'node:crypto';
import {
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

describe('Stage 2A Cross-Tenant RLS Penetration & Least-Privilege Role Enforcement', () => {
  let pg: EphemeralPgCluster;

  beforeAll(async () => {
    pg = await startEphemeralPg17();
  });

  afterAll(async () => {
    if (pg) {
      await pg.cleanup();
    }
  });

  it('verifies om_app and om_portal are non-superuser, NOBYPASSRLS, and every public domain table enforces FORCE ROW LEVEL SECURITY', async () => {
    const rolesRes = await pg.adminPool.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolinherit: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolinherit
       FROM pg_roles
       WHERE rolname IN ('om_app', 'om_portal')
       ORDER BY rolname`,
    );

    expect(rolesRes.rows).toHaveLength(2);
    for (const role of rolesRes.rows) {
      expect(role.rolsuper).toBe(false);
      expect(role.rolbypassrls).toBe(false);
      expect(role.rolcreatedb).toBe(false);
      expect(role.rolcreaterole).toBe(false);
      expect(role.rolinherit).toBe(false);
    }

    const rlsRes = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND c.relname <> '_schema_migrations'
       ORDER BY c.relname`,
    );

    expect(rlsRes.rows.length).toBeGreaterThanOrEqual(35);
    for (const table of rlsRes.rows) {
      expect(table.relrowsecurity, `${table.relname} must enable RLS`).toBe(true);
      expect(table.relforcerowsecurity, `${table.relname} must FORCE RLS`).toBe(true);
    }
  });

  it('isolates Shop A and Shop B under interleaved concurrent withTenantTx calls on a max: 1 pool (PgBouncer reuse simulation)', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, fiftyLineRoId, shopBRoId } = pg.seed;

    // Sequential interleaved calls on the exact same physical backend PID
    const pidA1 = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const ros = await client.query<{ id: string; shop_id: string }>('SELECT id, shop_id FROM repair_orders');
      const customers = await client.query<{ shop_id: string }>('SELECT shop_id FROM customers');
      const shops = await client.query<{ id: string }>('SELECT id FROM shops');
      const orgs = await client.query<{ id: string }>('SELECT id FROM organizations');
      const users = await client.query<{ email: string }>('SELECT email FROM users ORDER BY email');

      expect(ros.rows).toHaveLength(100);
      expect(ros.rows.every((r) => r.shop_id === shopAId)).toBe(true);
      expect(ros.rows.some((r) => r.id === fiftyLineRoId)).toBe(true);
      expect(ros.rows.some((r) => r.id === shopBRoId)).toBe(false);
      expect(customers.rows).toHaveLength(1);
      expect(customers.rows[0]!.shop_id).toBe(shopAId);
      expect(shops.rows.map((s) => s.id)).toEqual([shopAId]);
      expect(orgs.rows.map((o) => o.id)).toEqual([pg.seed.orgAId]);
      expect(users.rows.map((u) => u.email)).toEqual([
        'advisor@shopa.local',
        'owner@multishop.local',
        'tech@shopa.local',
      ]);
      return pid;
    });

    const pidB1 = await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const ros = await client.query<{ id: string; shop_id: string }>('SELECT id, shop_id FROM repair_orders');
      const customers = await client.query<{ shop_id: string }>('SELECT shop_id FROM customers');
      const shops = await client.query<{ id: string }>('SELECT id FROM shops');
      const orgs = await client.query<{ id: string }>('SELECT id FROM organizations');
      const users = await client.query<{ email: string }>('SELECT email FROM users ORDER BY email');

      expect(ros.rows).toHaveLength(1);
      expect(ros.rows[0]!.id).toBe(shopBRoId);
      expect(ros.rows[0]!.shop_id).toBe(shopBId);
      expect(customers.rows).toHaveLength(1);
      expect(customers.rows[0]!.shop_id).toBe(shopBId);
      expect(shops.rows.map((s) => s.id)).toEqual([shopBId]);
      expect(orgs.rows.map((o) => o.id)).toEqual([pg.seed.orgBId]);
      expect(users.rows.map((u) => u.email)).toEqual([
        'advisor@shopb.local',
        'owner@multishop.local',
      ]);
      return pid;
    });

    // Proves physical backend connection reuse (same pg_backend_pid) without GUC leakage
    expect(pidB1).toBe(pidA1);

    // Concurrent interleaved promises queued through max: 1 pool
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, idx) => {
        const isA = idx % 2 === 0;
        const shopId = isA ? shopAId : shopBId;
        const actorId = isA ? advisorAId : advisorBId;
        return withTenantTx(pg.appPool, shopId, actorId, async (client) => {
          const res = await client.query<{ cnt: string; distinct_shops: string }>(
            'SELECT count(*)::text AS cnt, count(DISTINCT shop_id)::text AS distinct_shops FROM line_items',
          );
          return {
            isA,
            cnt: Number(res.rows[0]!.cnt),
            distinctShops: Number(res.rows[0]!.distinct_shops),
          };
        });
      }),
    );

    for (const r of results) {
      expect(r.distinctShops).toBe(1);
      expect(r.cnt).toBe(r.isA ? 210 : 1);
    }
  });

  it('rejects cross-tenant INSERT and UPDATE with SQLSTATE 42501', async () => {
    const { shopAId, shopBId, advisorAId, customerAId, customerBId, vehicleBId } = pg.seed;

    // Cross-tenant INSERT into customers
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO customers (shop_id, customer_type, first_name, last_name)
           VALUES ($1, 'RETAIL', 'Intruder', 'Mallory')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant INSERT into repair_orders referencing Shop B entities while in Shop A tx
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO repair_orders (shop_id, ro_number, customer_id, vehicle_id)
           VALUES ($1, 9999, $2, $3)`,
          [shopBId, customerBId, vehicleBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant INSERT into tire_dot_registrations & accounting_sync_records fail closed with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO tire_dot_registrations (
             shop_id, vehicle_id, position, dot_tin, plant_code, date_code_wwyy,
             manufactured_week, manufactured_year
           ) VALUES ($1, $2, 'FL', 'DOTB7472124', 'B7', '2124', 21, 2024)`,
          [shopBId, vehicleBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO accounting_sync_records (
             shop_id, provider, entity_type, local_entity_id, mode, status, payload_sha256
           ) VALUES ($1, 'quickbooks', 'INVOICE', $2, 'SANDBOX', 'SYNCED', 'deadbeef')`,
          [shopBId, randomUUID()],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite Shop A customer's shop_id to Shop B (WITH CHECK)
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query('UPDATE customers SET shop_id = $1 WHERE id = $2', [shopBId, customerAId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE targeting Shop B row by ID inside Shop A tx affects 0 rows
    const updatedCount = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const res = await client.query(
        `UPDATE customers SET first_name = 'Tampered' WHERE id = $1`,
        [customerBId],
      );
      return res.rowCount;
    });
    expect(updatedCount).toBe(0);
  });

  it('fails closed outside withTenantTx (0 rows on SELECT, 42501 on INSERT, and GUC cleared after COMMIT/ROLLBACK)', async () => {
    const { shopAId, advisorAId } = pg.seed;

    // Trigger an intentional rollback inside withTenantTx and verify GUC resets cleanly
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async () => {
        throw new Error('simulated_tx_abort');
      }),
    ).rejects.toThrow('simulated_tx_abort');

    // Direct queries outside withTenantTx on the reused max: 1 connection must see zero rows
    const settingRes = await pg.appPool.query<{ val: string | null }>(
      `SELECT NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '') AS val`,
    );
    expect(settingRes.rows[0]!.val).toBeNull();

    for (const table of [
      'organizations',
      'shops',
      'roles',
      'users',
      'customers',
      'repair_orders',
      'line_items',
      'vendors',
      'invoices',
      'audit_logs',
    ]) {
      const res = await pg.appPool.query(`SELECT count(*)::int AS cnt FROM ${table}`);
      expect(res.rows[0]!.cnt, `${table} must return 0 rows outside withTenantTx`).toBe(0);
    }

    // INSERT outside withTenantTx must fail closed with 42501
    await expect(
      pg.appPool.query(
        `INSERT INTO customers (shop_id, customer_type, first_name, last_name)
         VALUES ($1, 'RETAIL', 'NoContext', 'FailClosed')`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('prevents om_app from disabling RLS or deleting/mutating audit_logs, authorization_events, invoices, ro_revisions, and prevents om_portal direct table access', async () => {
    const { shopAId, advisorAId, fiftyLineRoId, shopARevisionId } = pg.seed;

    // om_app cannot DISABLE ROW LEVEL SECURITY
    await expect(
      pg.appPool.query('ALTER TABLE repair_orders DISABLE ROW LEVEL SECURITY'),
    ).rejects.toMatchObject({ code: '42501' });

    // Seed one authorization_event and audit_log via om_app in Shop A
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           old_parts_return_ack, delta_cents, authorized_total_cents, recorded_by_user_id
         ) VALUES ($1, $2, $3, 'IN_PERSON_SIGN', 'Elena Vance', '+14155550199', true, 0, 777500, $4)`,
        [shopAId, fiftyLineRoId, shopARevisionId, advisorAId],
      );
      await client.query(
        `INSERT INTO audit_logs (shop_id, actor_user_id, actor_role, entity_type, entity_id, action, after_jsonb)
         VALUES ($1, $2, 'SERVICE_ADVISOR', 'repair_order', $3, 'CREATED', '{"test":true}'::jsonb)`,
        [shopAId, advisorAId, fiftyLineRoId],
      );
    });

    // om_app DELETE revoked on protected financial/audit/movement/payroll tables
    for (const tbl of ['audit_logs', 'authorization_events', 'invoices', 'ro_revisions', 'credit_memos', 'payments', 'refunds', 'inventory_movements', 'payroll_periods', 'payroll_period_lines']) {
      await expect(
        withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
          await client.query(`DELETE FROM ${tbl} WHERE id = $1`, [randomUUID()]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // om_app UPDATE revoked on append-only tables (incl. V1.13 inventory_movements)
    for (const tbl of ['audit_logs', 'authorization_events', 'credit_memos', 'inventory_movements']) {
      await expect(
        withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
          await client.query(`UPDATE ${tbl} SET shop_id = $1`, [shopAId]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // om_portal has zero direct SELECT privileges on any domain table (including V1.10, V1.12 & V1.13 tables)
    for (const tbl of [
      'approval_tokens',
      'repair_orders',
      'line_items',
      'vendors',
      'users',
      'shops',
      'shop_schedule_exceptions',
      'employee_weekly_schedules',
      'employee_time_off',
      'promo_coupons',
      'automation_rules',
      'campaigns',
      'campaign_deliveries',
      'vehicle_maintenance_schedules',
      'nhtsa_tsb_records',
      'nhtsa_recall_records',
      'nhtsa_sync_runs',
      'wholesaler_punchout_sessions',
      'inventory_movements',
      'tire_dot_registrations',
      'accounting_sync_records',
      'nhtsa_sync_schedules',
      'repair_wiring_diagrams',
      'repair_procedures',
      'ro_procedure_progress',
      'dtc_diagnostic_trees',
      'confirmed_fixes',
      'qbo_oauth_states',
      'qbo_sync_settings',
      'shop_onboarding_state',
      'user_role_onboarding',
      'shop_payroll_settings',
      'employee_pay_plans',
      'payroll_periods',
      'payroll_period_lines',
      'obd_scan_sessions',
      'plate_lookup_cache',
    ]) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });

  it('enforces V1.14 0014 hybrid built-in reads, strict cross-tenant isolation, and 42501 INSERT/UPDATE guards across all 5 repair info tables', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, fiftyLineRoId, shopBRoId } = pg.seed;
    await seedV114RepairCatalogs(pg.adminPool);
    await seedV114DemoExtras(pg.adminPool, pg.seed);

    let shopADiagramId = '';
    let shopAProcId = '';
    let shopAProgressId = '';
    let shopATreeId = '';
    let shopAFixId = '';

    // Create Shop A owned rows across all 5 tables
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      shopADiagramId = (
        await client.query<{ id: string }>(
          `INSERT INTO repair_wiring_diagrams (
             shop_id, title, system_category, diagram_format, svg_content, source_type
           ) VALUES ($1, 'Shop A Custom Fuse Schematic', 'POWER_DISTRIBUTION', 'SVG', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect x="1" y="1" width="10" height="10"/></svg>', 'SHOP_AUTHORED')
           RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;

      shopAProcId = (
        await client.query<{ id: string }>(
          `INSERT INTO repair_procedures (
             shop_id, title, system_category, source_type
           ) VALUES ($1, 'Shop A Custom Caliper SOP', 'BRAKES', 'SHOP_AUTHORED')
           RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;

      shopAProgressId = (
        await client.query<{ id: string }>(
          `INSERT INTO ro_procedure_progress (
             shop_id, ro_id, procedure_id, notes
           ) VALUES ($1, $2, $3, 'Verified slide pin torque')
           RETURNING id`,
          [shopAId, fiftyLineRoId, shopAProcId],
        )
      ).rows[0]!.id;

      shopATreeId = (
        await client.query<{ id: string }>(
          `INSERT INTO dtc_diagnostic_trees (
             shop_id, dtc_code, title, system_category, summary, source_type
           ) VALUES ($1, 'P0496', 'Shop A EVAP Purge Flow', 'EMISSIONS_EVAP', 'EVAP purge valve leak tree', 'SHOP_AUTHORED')
           RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;

      shopAFixId = (
        await client.query<{ id: string }>(
          `INSERT INTO confirmed_fixes (
             shop_id, dtc_code, make, model, symptom, fix_title
           ) VALUES ($1, 'P0496', 'Honda', 'Accord', 'Hard start after fueling', 'Replace EVAP Purge Solenoid')
           RETURNING id`,
          [shopAId],
        )
      ).rows[0]!.id;
    });

    // Shop B can read global built-in catalogs (shop_id IS NULL) but sees zero Shop A rows
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const globalDiagrams = await client.query('SELECT id FROM repair_wiring_diagrams WHERE shop_id IS NULL');
      const shopADiagrams = await client.query('SELECT id FROM repair_wiring_diagrams WHERE id = $1', [shopADiagramId]);
      const globalProcs = await client.query('SELECT id FROM repair_procedures WHERE shop_id IS NULL');
      const shopAProcs = await client.query('SELECT id FROM repair_procedures WHERE id = $1', [shopAProcId]);
      const shopAProgress = await client.query('SELECT id FROM ro_procedure_progress WHERE id = $1', [shopAProgressId]);
      const globalTrees = await client.query('SELECT id FROM dtc_diagnostic_trees WHERE shop_id IS NULL');
      const shopATrees = await client.query('SELECT id FROM dtc_diagnostic_trees WHERE id = $1', [shopATreeId]);
      const shopAFixes = await client.query('SELECT id FROM confirmed_fixes WHERE id = $1', [shopAFixId]);

      expect(globalDiagrams.rows.length).toBeGreaterThanOrEqual(5);
      expect(shopADiagrams.rows).toHaveLength(0);
      expect(globalProcs.rows.length).toBeGreaterThanOrEqual(12);
      expect(shopAProcs.rows).toHaveLength(0);
      expect(shopAProgress.rows).toHaveLength(0);
      expect(globalTrees.rows.length).toBeGreaterThanOrEqual(12);
      expect(shopATrees.rows).toHaveLength(0);
      expect(shopAFixes.rows).toHaveLength(0);

      // Built-in global rows (shop_id IS NULL) are read-only for Shop B (UPDATE/DELETE affect 0 rows)
      const mutBuiltin = await client.query(
        `UPDATE repair_wiring_diagrams SET title = 'Tampered Builtin' WHERE shop_id IS NULL`,
      );
      expect(mutBuiltin.rowCount).toBe(0);
    });

    // Cross-tenant INSERT with Shop B shop_id inside Shop A transaction fails with 42501 across all 5 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO repair_wiring_diagrams (shop_id, title, system_category, diagram_format, svg_content)
           VALUES ($1, 'Cross Shop SVG', 'GENERAL', 'SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO repair_procedures (shop_id, title, system_category)
           VALUES ($1, 'Cross Shop SOP', 'GENERAL')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO ro_procedure_progress (shop_id, ro_id, procedure_id)
           VALUES ($1, $2, $3)`,
          [shopBId, shopBRoId, shopAProcId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO dtc_diagnostic_trees (shop_id, dtc_code, title, system_category, summary)
           VALUES ($1, 'P0499', 'Cross Shop Tree', 'EMISSIONS_EVAP', 'Spoofed')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO confirmed_fixes (shop_id, dtc_code, make, model, symptom, fix_title)
           VALUES ($1, 'P0499', 'Ford', 'F-150', 'Spoof', 'Spoof Fix')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite shop_id to Shop B fails with 42501 across all 5 tables
    for (const [tbl, rowId] of [
      ['repair_wiring_diagrams', shopADiagramId],
      ['repair_procedures', shopAProcId],
      ['ro_procedure_progress', shopAProgressId],
      ['dtc_diagnostic_trees', shopATreeId],
      ['confirmed_fixes', shopAFixId],
    ] as const) {
      await expect(
        withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
          await client.query(`UPDATE ${tbl} SET shop_id = $1 WHERE id = $2`, [shopBId, rowId]);
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('enforces V1.15 0015 strict cross-tenant isolation and 42501 INSERT/UPDATE guards on qbo_oauth_states & qbo_sync_settings', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId } = pg.seed;
    const stateHash = 'sha256_rls_v115_test_state_hash';

    let stateId = '';
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      stateId = (
        await client.query<{ id: string }>(
          `INSERT INTO qbo_oauth_states (
             shop_id, user_id, state_hash, environment, redirect_uri, return_to, expires_at
           ) VALUES ($1, $2, $3, 'sandbox', 'http://127.0.0.1:3100/api/v1/accounting/qbo/oauth/callback', '/counter/settings', now() + interval '10 minutes')
           RETURNING id`,
          [shopAId, advisorAId, stateHash],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO qbo_sync_settings (
           shop_id, auto_sync_on_finalize, daily_auto_sync_enabled, daily_sync_hour_local
         ) VALUES ($1, true, true, 22)
         ON CONFLICT (shop_id) DO UPDATE SET auto_sync_on_finalize = EXCLUDED.auto_sync_on_finalize`,
        [shopAId],
      );
    });

    // Shop B sees 0 rows on both qbo_oauth_states and qbo_sync_settings
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const states = await client.query('SELECT id FROM qbo_oauth_states WHERE id = $1', [stateId]);
      const settings = await client.query('SELECT shop_id FROM qbo_sync_settings WHERE shop_id = $1', [shopAId]);
      expect(states.rows).toHaveLength(0);
      expect(settings.rows).toHaveLength(0);
    });

    // Cross-tenant INSERT with Shop B shop_id inside Shop A tx fails with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO qbo_oauth_states (
             shop_id, user_id, state_hash, environment, redirect_uri, return_to, expires_at
           ) VALUES ($1, $2, 'spoofed_hash_v115', 'production', 'http://localhost/cb', '/counter/settings', now() + interval '10 minutes')`,
          [shopBId, advisorBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO qbo_sync_settings (shop_id, auto_sync_on_finalize) VALUES ($1, true)`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite shop_id to Shop B fails with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query('UPDATE qbo_oauth_states SET shop_id = $1 WHERE id = $2', [shopBId, stateId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query('UPDATE qbo_sync_settings SET shop_id = $1 WHERE shop_id = $2', [shopBId, shopAId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces V1.16 0016 strict cross-tenant isolation and 42501 INSERT/UPDATE guards on shop_onboarding_state', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId } = pg.seed;

    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO shop_onboarding_state (
           shop_id, current_step, completed_steps_jsonb, skipped_steps_jsonb
         ) VALUES ($1, 'rates_and_jobs', '["shop_profile"]'::jsonb, '[]'::jsonb)
         ON CONFLICT (shop_id) DO UPDATE SET current_step = EXCLUDED.current_step`,
        [shopAId],
      );
    });

    // Shop B sees 0 rows for Shop A's onboarding state
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const res = await client.query('SELECT shop_id FROM shop_onboarding_state WHERE shop_id = $1', [shopAId]);
      expect(res.rows).toHaveLength(0);
    });

    // Cross-tenant INSERT / UPDATE with Shop B shop_id inside Shop A tx fails with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO shop_onboarding_state (shop_id, current_step) VALUES ($1, 'shop_profile')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query('UPDATE shop_onboarding_state SET shop_id = $1 WHERE shop_id = $2', [shopBId, shopAId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces V1.17 0017 per-user + per-role isolation, same-shop cross-user 42501 guards, om_portal 42501, and non-UUID portal_guest fail-closed RLS on user_role_onboarding', async () => {
    const { shopAId, shopBId, advisorAId, techAId, advisorBId } = pg.seed;

    // Seed Shop A rows for advisorA and techA under their own actor contexts
    await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step, completed_steps_jsonb, preferences_jsonb
         ) VALUES ($1, $2, 'SERVICE_ADVISOR', 'advisor_intake_vin', '["advisor_desk_setup"]'::jsonb, '{"ui_mode":"pro"}'::jsonb)
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET current_step = EXCLUDED.current_step`,
        [shopAId, advisorAId],
      );
    });

    await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      await client.query(
        `INSERT INTO user_role_onboarding (
           shop_id, user_id, role_code, current_step, completed_steps_jsonb, preferences_jsonb
         ) VALUES ($1, $2, 'TECH', 'tech_dvi_offline', '["tech_bay_queue"]'::jsonb, '{"camera_tested":true}'::jsonb)
         ON CONFLICT (shop_id, user_id, role_code) DO UPDATE SET current_step = EXCLUDED.current_step`,
        [shopAId, techAId],
      );
    });

    // 1. Same-shop cross-user isolation: techA sees only techA's row (0 rows for advisorA)
    await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      const advisorRows = await client.query(
        'SELECT user_id, role_code FROM user_role_onboarding WHERE shop_id = $1 AND user_id = $2',
        [shopAId, advisorAId],
      );
      expect(advisorRows.rows).toHaveLength(0);

      const allVisible = await client.query<{ user_id: string; role_code: string }>(
        'SELECT user_id, role_code FROM user_role_onboarding',
      );
      expect(allVisible.rows).toEqual([{ user_id: techAId, role_code: 'TECH' }]);

      const crossUserUpdate = await client.query(
        `UPDATE user_role_onboarding SET current_step = 'advisor_ready' WHERE shop_id = $1 AND user_id = $2`,
        [shopAId, advisorAId],
      );
      expect(crossUserUpdate.rowCount).toBe(0);
    });

    // Cross-user INSERT and WITH CHECK UPDATE targeting advisorA inside techA tx fail with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
        await client.query(
          `INSERT INTO user_role_onboarding (shop_id, user_id, role_code, current_step)
           VALUES ($1, $2, 'SERVICE_ADVISOR', 'advisor_desk_setup')`,
          [shopAId, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
        await client.query(
          `UPDATE user_role_onboarding SET user_id = $1 WHERE shop_id = $2 AND user_id = $3`,
          [advisorAId, shopAId, techAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. Cross-shop isolation: Shop B sees 0 rows and gets 42501 on INSERT/UPDATE targeting Shop A
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const res = await client.query(
        'SELECT user_id FROM user_role_onboarding WHERE shop_id = $1',
        [shopAId],
      );
      expect(res.rows).toHaveLength(0);
    });

    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO user_role_onboarding (shop_id, user_id, role_code, current_step)
           VALUES ($1, $2, 'SERVICE_ADVISOR', 'advisor_desk_setup')`,
          [shopAId, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE user_role_onboarding SET shop_id = $1 WHERE shop_id = $2 AND user_id = $3`,
          [shopBId, shopAId, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. Non-UUID actorId ('portal_guest') fails closed safely without raising 22P02
    const guestSelect = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      return client.query('SELECT user_id FROM user_role_onboarding');
    });
    expect(guestSelect.rows).toHaveLength(0);

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO user_role_onboarding (shop_id, user_id, role_code, current_step)
           VALUES ($1, $2, 'SERVICE_ADVISOR', 'advisor_desk_setup')`,
          [shopAId, advisorAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 4. om_portal has zero direct SELECT/INSERT privileges on user_role_onboarding (42501)
    await expect(
      pg.portalPool.query('SELECT count(*) FROM user_role_onboarding'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces V1.18 0018_payroll_engine.sql om_portal 42501, Shop B cross-tenant isolation across all 4 tables, self-service user isolation, and portal_guest 22P02-safe fail-closed RLS', async () => {
    const { shopAId, shopBId, multiShopOwnerId, advisorAId, techAId, advisorBId } = pg.seed;

    // 1. Seed all 4 payroll tables in Shop A as Shop A OWNER
    const seeded = await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
      await client.query(
        `INSERT INTO shop_payroll_settings (shop_id, cadence, week_start_day)
         VALUES ($1, 'WEEKLY', 1)
         ON CONFLICT (shop_id) DO UPDATE SET cadence = EXCLUDED.cadence`,
        [shopAId],
      );

      await client.query(
        `INSERT INTO employee_pay_plans (shop_id, user_id, pay_plan_type, flat_rate_cents)
         VALUES ($1, $2, 'FLAT_RATE', 4500), ($1, $3, 'SALARY_PLUS_COMMISSION', 0)`,
        [shopAId, techAId, advisorAId],
      );

      const draftPeriodId = (
        await client.query<{ id: string }>(
          `INSERT INTO payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             status, employee_count, total_gross_cents, payroll_disclaimer, created_by_user_id
           ) VALUES (
             $1, 'WEEKLY', '2026-11-16', '2026-11-22', '2026-11-16T08:00:00Z', '2026-11-23T08:00:00Z',
             'DRAFT', 2, 100000, 'CA Labor Code 226.2 informational summary.', $2
           ) RETURNING id`,
          [shopAId, multiShopOwnerId],
        )
      ).rows[0]!.id;

      const approvedPeriodId = (
        await client.query<{ id: string }>(
          `INSERT INTO payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             status, employee_count, total_gross_cents, payroll_disclaimer, created_by_user_id, approved_by_user_id, approved_at
           ) VALUES (
             $1, 'WEEKLY', '2026-11-23', '2026-11-29', '2026-11-23T08:00:00Z', '2026-11-30T08:00:00Z',
             'APPROVED', 2, 200000, 'CA Labor Code 226.2 informational summary.', $2, $2, now()
           ) RETURNING id`,
          [shopAId, multiShopOwnerId],
        )
      ).rows[0]!.id;

      const voidedPeriodId = (
        await client.query<{ id: string }>(
          `INSERT INTO payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             status, employee_count, total_gross_cents, payroll_disclaimer, created_by_user_id, voided_by_user_id, voided_at, void_reason
           ) VALUES (
             $1, 'WEEKLY', '2026-11-09', '2026-11-15', '2026-11-09T08:00:00Z', '2026-11-16T08:00:00Z',
             'VOIDED', 1, 50000, 'CA Labor Code 226.2 informational summary.', $2, $2, now(), 'Superseded test run'
           ) RETURNING id`,
          [shopAId, multiShopOwnerId],
        )
      ).rows[0]!.id;

      await client.query(
        `INSERT INTO payroll_period_lines (
           shop_id, payroll_period_id, user_id, status, employee_name, employee_email, role_code, pay_plan_type, gross_pay_cents
         ) VALUES
           ($1, $2, $4, 'DRAFT', 'Tech A', 'tech@shopa.local', 'TECH', 'FLAT_RATE', 45000),
           ($1, $3, $4, 'APPROVED', 'Tech A', 'tech@shopa.local', 'TECH', 'FLAT_RATE', 90000),
           ($1, $3, $5, 'APPROVED', 'Advisor A', 'advisor@shopa.local', 'SERVICE_ADVISOR', 'SALARY_PLUS_COMMISSION', 110000),
           ($1, $6, $4, 'VOIDED', 'Tech A', 'tech@shopa.local', 'TECH', 'FLAT_RATE', 50000)`,
        [shopAId, draftPeriodId, approvedPeriodId, techAId, advisorAId, voidedPeriodId],
      );

      return { draftPeriodId, approvedPeriodId, voidedPeriodId };
    });

    // 2. om_portal has 0 privileges (42501) on all 4 V1.18 payroll tables
    for (const tbl of [
      'shop_payroll_settings',
      'employee_pay_plans',
      'payroll_periods',
      'payroll_period_lines',
    ]) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      pg.portalPool.query(
        `INSERT INTO shop_payroll_settings (shop_id) VALUES ($1)`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. Shop B cross-tenant isolation across all 4 tables (0 rows visible & 42501 on cross-tenant INSERT/UPDATE)
    await withTenantTx(pg.appPool, shopBId, multiShopOwnerId, async (client) => {
      for (const tbl of [
        'shop_payroll_settings',
        'employee_pay_plans',
        'payroll_periods',
        'payroll_period_lines',
      ]) {
        const res = await client.query(`SELECT shop_id FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
        expect(res.rows, `Shop B must see 0 Shop A rows in ${tbl}`).toHaveLength(0);
      }
    });

    // Cross-tenant INSERT targeting Shop B from Shop A OWNER tx fails with 42501 across all 4 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(`INSERT INTO shop_payroll_settings (shop_id) VALUES ($1)`, [shopBId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `INSERT INTO employee_pay_plans (shop_id, user_id, pay_plan_type) VALUES ($1, $2, 'HOURLY')`,
          [shopBId, advisorBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `INSERT INTO payroll_periods (
             shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
             payroll_disclaimer, created_by_user_id
           ) VALUES ($1, 'WEEKLY', '2026-11-23', '2026-11-29', '2026-11-23T08:00:00Z', '2026-11-30T08:00:00Z', 'd', $2)`,
          [shopBId, multiShopOwnerId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `INSERT INTO payroll_period_lines (
             shop_id, payroll_period_id, user_id, employee_name, employee_email, role_code, pay_plan_type
           ) VALUES ($1, $2, $3, 'Intruder', 'x@shopb.local', 'TECH', 'HOURLY')`,
          [shopBId, seeded.approvedPeriodId, advisorBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite Shop A shop_id to Shop B fails with 42501 across all 4 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(`UPDATE shop_payroll_settings SET shop_id = $1 WHERE shop_id = $2`, [
          shopBId,
          shopAId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(`UPDATE employee_pay_plans SET shop_id = $1 WHERE user_id = $2`, [
          shopBId,
          techAId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(`UPDATE payroll_periods SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          seeded.draftPeriodId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, async (client) => {
        await client.query(
          `UPDATE payroll_period_lines SET shop_id = $1 WHERE payroll_period_id = $2 AND user_id = $3`,
          [shopBId, seeded.draftPeriodId, techAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 4. Self-service user isolation: TECH sees ONLY own APPROVED|LOCKED lines & own plan (0 DRAFT/VOIDED, 0 coworker lines)
    await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      const settingsRows = await client.query('SELECT shop_id FROM shop_payroll_settings');
      expect(settingsRows.rows).toHaveLength(0);

      const planRows = await client.query<{ user_id: string }>('SELECT user_id FROM employee_pay_plans');
      expect(planRows.rows).toEqual([{ user_id: techAId }]);

      const visibleLines = await client.query<{
        payroll_period_id: string;
        user_id: string;
        status: string;
      }>('SELECT payroll_period_id, user_id, status FROM payroll_period_lines');
      expect(visibleLines.rows).toEqual([
        { payroll_period_id: seeded.approvedPeriodId, user_id: techAId, status: 'APPROVED' },
      ]);
    });

    // Non-manager roles (TECH / SERVICE_ADVISOR) receive 42501 on writes to all 4 payroll tables
    for (const actorId of [techAId, advisorAId]) {
      await expect(
        withTenantTx(pg.appPool, shopAId, actorId, async (client) => {
          await client.query(`INSERT INTO shop_payroll_settings (shop_id) VALUES ($1)`, [shopAId]);
        }),
      ).rejects.toMatchObject({ code: '42501' });

      await expect(
        withTenantTx(pg.appPool, shopAId, actorId, async (client) => {
          await client.query(
            `INSERT INTO employee_pay_plans (shop_id, user_id, pay_plan_type) VALUES ($1, $2, 'HOURLY')`,
            [shopAId, actorId],
          );
        }),
      ).rejects.toMatchObject({ code: '42501' });

      await expect(
        withTenantTx(pg.appPool, shopAId, actorId, async (client) => {
          await client.query(
            `INSERT INTO payroll_periods (
               shop_id, cadence, period_start, period_end, period_start_at, period_end_at,
               payroll_disclaimer, created_by_user_id
             ) VALUES ($1, 'WEEKLY', '2026-12-07', '2026-12-13', '2026-12-07T08:00:00Z', '2026-12-14T08:00:00Z', 'd', $2)`,
            [shopAId, actorId],
          );
        }),
      ).rejects.toMatchObject({ code: '42501' });

      await expect(
        withTenantTx(pg.appPool, shopAId, actorId, async (client) => {
          await client.query(
            `INSERT INTO payroll_period_lines (
               shop_id, payroll_period_id, user_id, employee_name, employee_email, role_code, pay_plan_type
             ) VALUES ($1, $2, $3, 'Tamper', 't@shopa.local', 'TECH', 'HOURLY')`,
            [shopAId, seeded.draftPeriodId, actorId],
          );
        }),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // 5. Non-UUID actor ('portal_guest') fails closed cleanly without raising 22P02
    const guestChecks = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      const settingsRes = await client.query('SELECT shop_id FROM shop_payroll_settings');
      const plansRes = await client.query('SELECT id FROM employee_pay_plans');
      const linesRes = await client.query('SELECT id FROM payroll_period_lines');
      return {
        settings: settingsRes.rows.length,
        plans: plansRes.rows.length,
        lines: linesRes.rows.length,
      };
    });
    expect(guestChecks).toEqual({ settings: 0, plans: 0, lines: 0 });

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO payroll_period_lines (
             shop_id, payroll_period_id, user_id, employee_name, employee_email, role_code, pay_plan_type
           ) VALUES ($1, $2, $3, 'Guest', 'guest@shopa.local', 'TECH', 'HOURLY')`,
          [shopAId, seeded.draftPeriodId, techAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces V1.19 0019_obd_scans_and_plate_lookup.sql om_portal 42501, Shop B cross-tenant isolation across obd_scan_sessions & plate_lookup_cache, and portal_guest 22P02 safety', async () => {
    const {
      shopAId,
      shopBId,
      advisorAId,
      advisorBId,
      techAId,
      vehicleAId,
      vehicleBId,
      fiftyLineRoId,
      shopBRoId,
    } = pg.seed;

    // 1. Seed inspection, obd_scan_sessions, and plate_lookup_cache rows in Shop A
    const seeded = await withTenantTx(pg.appPool, shopAId, techAId, async (client) => {
      const inspRes = await client.query<{ id: string }>(
        `INSERT INTO inspections (shop_id, ro_id, vehicle_id, template_name, tech_user_id)
         VALUES ($1, $2, $3, 'V1.19 OBD Test Inspection', $4)
         RETURNING id`,
        [shopAId, fiftyLineRoId, vehicleAId, techAId],
      );
      const inspectionId = inspRes.rows[0]!.id;

      const scanRes = await client.query<{ id: string }>(
        `INSERT INTO obd_scan_sessions (
           shop_id, ro_id, inspection_id, vehicle_id, scanned_by_user_id,
           scan_phase, transport_type, adapter_name, protocol_name,
           ecu_vin, vin_match_status, battery_voltage_mv, odometer_km,
           mil_on, confirmed_dtc_count, readiness_jsonb, freeze_frame_jsonb, dtcs_jsonb
         ) VALUES (
           $1, $2, $3, $4, $5,
           'PRE_SCAN', 'SIMULATOR', 'OM Simulator', 'ISO 15765-4 (CAN 11/500)',
           '1HGCV1F37JA000001', 'MATCH', 12600, 74200,
           true, 1, '{"mil_on":true}'::jsonb, '{"engine_rpm":2450}'::jsonb, '[{"code":"P0300","status":"ACTIVE"}]'::jsonb
         )
         RETURNING id`,
        [shopAId, fiftyLineRoId, inspectionId, vehicleAId, techAId],
      );

      const cacheRes = await client.query<{ id: string }>(
        `INSERT INTO plate_lookup_cache (
           shop_id, state_code, plate_normalized, provider, vin, vin_check_digit_valid,
           year, make, model
         ) VALUES (
           $1, 'CA', '7ABC123', 'sandbox_plate', '1HGCV1F37JA000001', true,
           2018, 'Honda', 'Accord'
         )
         RETURNING id`,
        [shopAId],
      );

      return {
        inspectionId,
        scanId: scanRes.rows[0]!.id,
        cacheId: cacheRes.rows[0]!.id,
      };
    });

    // 2. om_portal has zero SELECT/INSERT privileges (42501) on obd_scan_sessions and plate_lookup_cache
    for (const tbl of ['obd_scan_sessions', 'plate_lookup_cache']) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      pg.portalPool.query(
        `INSERT INTO plate_lookup_cache (shop_id, state_code, plate_normalized, provider, vin)
         VALUES ($1, 'CA', '9PORTAL', 'sandbox_plate', '1HGCV1F37JA000001')`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. Shop B sees 0 Shop A rows on both obd_scan_sessions & plate_lookup_cache
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const scans = await client.query(
        `SELECT id FROM obd_scan_sessions WHERE id = $1 OR shop_id = $2`,
        [seeded.scanId, shopAId],
      );
      const cache = await client.query(
        `SELECT id FROM plate_lookup_cache WHERE id = $1 OR shop_id = $2`,
        [seeded.cacheId, shopAId],
      );
      expect(scans.rows).toHaveLength(0);
      expect(cache.rows).toHaveLength(0);

      // Cross-tenant UPDATE targeting Shop A cache row from Shop B affects 0 rows
      const crossUpdate = await client.query(
        `UPDATE plate_lookup_cache SET vin = '1FTFW1E80MFA00001' WHERE id = $1`,
        [seeded.cacheId],
      );
      expect(crossUpdate.rowCount).toBe(0);
    });

    // 4. Cross-tenant INSERT targeting Shop B from Shop A fails closed with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO obd_scan_sessions (
             shop_id, ro_id, inspection_id, vehicle_id, scan_phase, transport_type
           ) VALUES ($1, $2, $3, $4, 'PRE_SCAN', 'SIMULATOR')`,
          [shopBId, shopBRoId, seeded.inspectionId, vehicleBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO plate_lookup_cache (
             shop_id, state_code, plate_normalized, provider, vin
           ) VALUES ($1, 'TX', 'CROSS99', 'sandbox_plate', '1HGCV1F37JA000001')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite Shop A plate_lookup_cache shop_id to Shop B fails with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE plate_lookup_cache SET shop_id = $1 WHERE id = $2`,
          [shopBId, seeded.cacheId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 5. Non-UUID actor ('portal_guest') runs cleanly without raising 22P02 and cross-tenant writes fail closed with 42501
    const guestResult = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      const scanSelect = await client.query('SELECT id FROM obd_scan_sessions');
      const cacheSelect = await client.query('SELECT id FROM plate_lookup_cache');
      return {
        scanCount: scanSelect.rows.length,
        cacheCount: cacheSelect.rows.length,
      };
    });
    expect(guestResult.scanCount).toBeGreaterThanOrEqual(1);
    expect(guestResult.cacheCount).toBeGreaterThanOrEqual(1);

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO plate_lookup_cache (
             shop_id, state_code, plate_normalized, provider, vin
           ) VALUES ($1, 'CA', 'GUEST99', 'sandbox_plate', '1HGCV1F37JA000001')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('enforces V1.20 0020_fleet_portal_and_pm.sql FORCE RLS, om_portal 42501, Shop B cross-tenant isolation across all 4 fleet tables, and portal_guest/NULL 22P02-safe fail-closed RLS', async () => {
    const {
      shopAId,
      shopBId,
      advisorAId,
      advisorBId,
      customerBId,
      vehicleBId,
      shopBRoId,
    } = pg.seed;

    const fleetDemo = await seedV120FleetDemo(pg.adminPool, pg.seed);
    expect(fleetDemo.awaitingAuthRoId).toBeTruthy();

    // Verify ENABLE + FORCE ROW LEVEL SECURITY on all 4 V1.20 tables
    const rlsMeta = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN (
           'fleet_account_policies',
           'fleet_vehicle_pm_rules',
           'fleet_portal_tokens',
           'fleet_po_authorizations'
         )
       ORDER BY c.relname`,
    );
    expect(rlsMeta.rows).toHaveLength(4);
    for (const row of rlsMeta.rows) {
      expect(row.relrowsecurity, `${row.relname} must enable RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must force RLS`).toBe(true);
    }

    // Seed a fleet_po_authorizations row in Shop A so all 4 V1.20 tables have Shop A rows
    const seededShopA = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const revRes = await client.query<{ id: string }>(
        `SELECT id FROM ro_revisions WHERE shop_id = $1 AND ro_id = $2 LIMIT 1`,
        [shopAId, fleetDemo.awaitingAuthRoId],
      );
      const revId = revRes.rows[0]!.id;

      const authEvtRes = await client.query<{ id: string }>(
        `INSERT INTO authorization_events (
           shop_id, ro_id, ro_revision_id, channel, authorizer_name, authorizer_contact,
           delta_cents, authorized_total_cents, recorded_by_user_id
         ) VALUES ($1, $2, $3, 'FLEET_PO', 'Travis Holden', 'ap@northbayfleet.example', 0, 118500, $4)
         RETURNING id`,
        [shopAId, fleetDemo.awaitingAuthRoId, revId, advisorAId],
      );

      const poAuthRes = await client.query<{ id: string }>(
        `INSERT INTO fleet_po_authorizations (
           shop_id, customer_id, ro_id, ro_revision_id, authorization_event_id,
           fleet_po_number, authorizer_name, authorizer_contact, authorized_total_cents, decision
         ) VALUES ($1, $2, $3, $4, $5, 'NBF-PO-2026-100', 'Travis Holden', 'ap@northbayfleet.example', 118500, 'APPROVED')
         RETURNING id`,
        [shopAId, fleetDemo.customerId, fleetDemo.awaitingAuthRoId, revId, authEvtRes.rows[0]!.id],
      );

      const tokenRes = await client.query<{ id: string }>(
        `SELECT id FROM fleet_portal_tokens WHERE shop_id = $1 AND customer_id = $2 LIMIT 1`,
        [shopAId, fleetDemo.customerId],
      );
      const ruleRes = await client.query<{ id: string }>(
        `SELECT id FROM fleet_vehicle_pm_rules WHERE shop_id = $1 AND customer_id = $2 LIMIT 1`,
        [shopAId, fleetDemo.customerId],
      );

      return {
        revId,
        poAuthId: poAuthRes.rows[0]!.id,
        tokenId: tokenRes.rows[0]!.id,
        ruleId: ruleRes.rows[0]!.id,
      };
    });

    // 1. om_portal has zero direct SELECT / INSERT / UPDATE / DELETE privileges (42501) on all 4 V1.20 tables
    for (const tbl of [
      'fleet_account_policies',
      'fleet_vehicle_pm_rules',
      'fleet_portal_tokens',
      'fleet_po_authorizations',
    ] as const) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      pg.portalPool.query(
        `INSERT INTO fleet_account_policies (shop_id, customer_id) VALUES ($1, $2)`,
        [shopAId, fleetDemo.customerId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. Shop B sees 0 Shop A rows across all 4 tables, and cross-tenant UPDATE affects 0 rows
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      for (const tbl of [
        'fleet_account_policies',
        'fleet_vehicle_pm_rules',
        'fleet_portal_tokens',
        'fleet_po_authorizations',
      ] as const) {
        const res = await client.query(`SELECT id FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
        expect(res.rows, `Shop B must see 0 Shop A rows in ${tbl}`).toHaveLength(0);
      }

      const updPolicy = await client.query(
        `UPDATE fleet_account_policies SET auto_approve_cap_cents = 1 WHERE customer_id = $1`,
        [fleetDemo.customerId],
      );
      expect(updPolicy.rowCount).toBe(0);

      const updRule = await client.query(
        `UPDATE fleet_vehicle_pm_rules SET title = 'Tampered' WHERE id = $1`,
        [seededShopA.ruleId],
      );
      expect(updRule.rowCount).toBe(0);

      const updToken = await client.query(
        `UPDATE fleet_portal_tokens SET revoked_at = now() WHERE id = $1`,
        [seededShopA.tokenId],
      );
      expect(updToken.rowCount).toBe(0);
    });

    // 3. Cross-tenant INSERT targeting Shop B from Shop A fails closed with 42501 across all 4 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO fleet_account_policies (shop_id, customer_id) VALUES ($1, $2)`,
          [shopBId, customerBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO fleet_vehicle_pm_rules (shop_id, customer_id, vehicle_id, pm_tier, title, interval_miles)
           VALUES ($1, $2, $3, 'PM_A', 'Cross-Shop Rule', 5000)`,
          [shopBId, customerBId, vehicleBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO fleet_portal_tokens (shop_id, customer_id, token_hash, label, expires_at)
           VALUES ($1, $2, $3, 'Cross-Shop Token', now() + interval '1 day')`,
          [shopBId, customerBId, createHash('sha256').update('cross-shop-tok').digest()],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO fleet_po_authorizations (
             shop_id, customer_id, ro_id, ro_revision_id, authorizer_name, authorizer_contact,
             authorized_total_cents, decision
           ) VALUES ($1, $2, $3, $4, 'Intruder', '+1', 1000, 'DECLINED')`,
          [shopBId, customerBId, shopBRoId, seededShopA.revId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite Shop A shop_id -> Shop B fails with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE fleet_account_policies SET shop_id = $1 WHERE customer_id = $2`,
          [shopBId, fleetDemo.customerId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE fleet_vehicle_pm_rules SET shop_id = $1 WHERE id = $2`,
          [shopBId, seededShopA.ruleId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `UPDATE fleet_portal_tokens SET shop_id = $1 WHERE id = $2`,
          [shopBId, seededShopA.tokenId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 4. 'portal_guest' actor & NULL/empty app.current_shop_id never raise 22P02 and fail closed on cross-tenant / missing-tenant writes
    const guestSummary = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      const pol = await client.query('SELECT id FROM fleet_account_policies');
      const pm = await client.query('SELECT id FROM fleet_vehicle_pm_rules');
      const tok = await client.query('SELECT id FROM fleet_portal_tokens');
      const auth = await client.query('SELECT id FROM fleet_po_authorizations');
      return {
        policies: pol.rows.length,
        pmRules: pm.rows.length,
        tokens: tok.rows.length,
        poAuths: auth.rows.length,
      };
    });
    expect(guestSummary.policies).toBeGreaterThanOrEqual(1);
    expect(guestSummary.pmRules).toBeGreaterThanOrEqual(4);
    expect(guestSummary.tokens).toBeGreaterThanOrEqual(1);
    expect(guestSummary.poAuths).toBeGreaterThanOrEqual(1);

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO fleet_account_policies (shop_id, customer_id) VALUES ($1, $2)`,
          [shopBId, customerBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Empty/unset app.current_shop_id evaluates NULLIF(..., '')::uuid -> NULL without 22P02 and returns 0 rows
    const emptyShopClient = await pg.appPool.connect();
    try {
      await emptyShopClient.query('BEGIN');
      await emptyShopClient.query("SELECT set_config('app.current_shop_id', '', true)");
      await emptyShopClient.query("SELECT set_config('app.current_user_id', '', true)");
      for (const tbl of [
        'fleet_account_policies',
        'fleet_vehicle_pm_rules',
        'fleet_portal_tokens',
        'fleet_po_authorizations',
      ] as const) {
        const res = await emptyShopClient.query(`SELECT id FROM ${tbl}`);
        expect(res.rows).toHaveLength(0);
      }
      await expect(
        emptyShopClient.query(
          `INSERT INTO fleet_account_policies (shop_id, customer_id) VALUES ($1, $2)`,
          [shopAId, fleetDemo.customerId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await emptyShopClient.query('ROLLBACK');
    } finally {
      emptyShopClient.release();
    }
  });

  it('enforces V1.21 FORCE RLS, om_portal 42501 denials, Shop B isolation, and portal_guest/NULL 22P02-safe fail-closed RLS on all 4 V1.21 tables', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, shopBRoId, vendorAId } = pg.seed;
    const v121Demo = await seedV121WarrantyCoreDemo(pg.adminPool, pg.seed);

    const v121Tables = [
      'parts_core_returns',
      'parts_rma_claims',
      'warranty_claims',
      'sublet_work_orders',
    ] as const;

    // 0. Verify ENABLE + FORCE ROW LEVEL SECURITY explicitly on all 4 V1.21 tables
    const rlsMeta = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [v121Tables],
    );
    expect(rlsMeta.rows).toHaveLength(4);
    for (const row of rlsMeta.rows) {
      expect(row.relrowsecurity, `${row.relname} must ENABLE RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE RLS`).toBe(true);
    }

    const seededCoreId = (
      await pg.adminPool.query<{ id: string }>(
        `SELECT id FROM parts_core_returns WHERE shop_id = $1 LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    // Seed a Shop B vendor so cross-tenant FK checks don't mask RLS 42501
    const vendorBId = (
      await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        return client.query<{ id: string }>(
          `INSERT INTO vendors (shop_id, name, account_number, payment_terms)
           VALUES ($1, 'Shop B Supply', 'SB-100', 'NET_30')
           RETURNING id`,
          [shopBId],
        );
      })
    ).rows[0]!.id;

    // 1. om_portal has zero direct SELECT / INSERT / UPDATE / DELETE privileges (42501) on all 4 V1.21 tables
    for (const tbl of v121Tables) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      pg.portalPool.query(
        `INSERT INTO parts_core_returns (shop_id, part_description, return_deadline_date)
         VALUES ($1, 'Portal Probe Core', CURRENT_DATE)`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query(
        `INSERT INTO parts_rma_claims (
           shop_id, claim_number, claim_type, vendor_id, part_description, failure_reason
         ) VALUES ($1, 'RMA-PORTAL-1', 'DEFECTIVE_RETURN', $2, 'Portal Probe', 'Probe')`,
        [shopAId, vendorAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query(
        `INSERT INTO warranty_claims (shop_id, ro_id, provider_name, contract_number)
         VALUES ($1, $2, 'Portal Probe', 'P-001')`,
        [shopAId, v121Demo.roId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query(
        `INSERT INTO sublet_work_orders (
           shop_id, sublet_po_number, ro_id, vendor_id, category, description
         ) VALUES ($1, 'SUB-PORTAL-1', $2, $3, 'TOWING', 'Portal Probe')`,
        [shopAId, v121Demo.roId, vendorAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. Shop B sees 0 Shop A rows across all 4 tables, and cross-tenant UPDATE/DELETE affects 0 rows
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      for (const tbl of v121Tables) {
        const res = await client.query(`SELECT id FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
        expect(res.rows, `Shop B must see 0 Shop A rows in ${tbl}`).toHaveLength(0);
      }

      const updCore = await client.query(
        `UPDATE parts_core_returns SET status = 'FORFEITED' WHERE id = $1`,
        [seededCoreId],
      );
      expect(updCore.rowCount).toBe(0);

      const updRma = await client.query(
        `UPDATE parts_rma_claims SET status = 'DENIED' WHERE id = $1`,
        [v121Demo.rmaClaimId],
      );
      expect(updRma.rowCount).toBe(0);

      const updWc = await client.query(
        `UPDATE warranty_claims SET status = 'DENIED' WHERE id = $1`,
        [v121Demo.warrantyClaimId],
      );
      expect(updWc.rowCount).toBe(0);

      const updSub = await client.query(
        `UPDATE sublet_work_orders SET status = 'CANCELLED' WHERE id = $1`,
        [v121Demo.subletWorkOrderId],
      );
      expect(updSub.rowCount).toBe(0);

      for (const tbl of v121Tables) {
        const del = await client.query(`DELETE FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
        expect(del.rowCount, `Shop B DELETE on ${tbl} must affect 0 Shop A rows`).toBe(0);
      }
    });

    // 3. Cross-tenant INSERT targeting Shop B from Shop A fails closed with 42501 across all 4 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO parts_core_returns (shop_id, part_description, return_deadline_date)
           VALUES ($1, 'Cross-Shop Core', CURRENT_DATE)`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO parts_rma_claims (
             shop_id, claim_number, claim_type, vendor_id, part_description, failure_reason
           ) VALUES ($1, 'RMA-CROSS-1', 'DEFECTIVE_RETURN', $2, 'Cross-Shop Part', 'Fail')`,
          [shopBId, vendorBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO warranty_claims (shop_id, ro_id, provider_name, contract_number)
           VALUES ($1, $2, 'Cross-Shop Warranty', 'CS-999')`,
          [shopBId, shopBRoId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO sublet_work_orders (
             shop_id, sublet_po_number, ro_id, vendor_id, category, description
           ) VALUES ($1, 'SUB-CROSS-1', $2, $3, 'ALIGNMENT', 'Cross-Shop Sublet')`,
          [shopBId, shopBRoId, vendorBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Cross-tenant UPDATE attempting to rewrite Shop A shop_id -> Shop B fails with 42501 across all 4 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE parts_core_returns SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          seededCoreId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE parts_rma_claims SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          v121Demo.rmaClaimId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE warranty_claims SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          v121Demo.warrantyClaimId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE sublet_work_orders SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          v121Demo.subletWorkOrderId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 4. 'portal_guest' actor & NULL/empty app.current_shop_id never raise 22P02 and fail closed
    const guestCounts = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      const c = await client.query('SELECT id FROM parts_core_returns');
      const r = await client.query('SELECT id FROM parts_rma_claims');
      const w = await client.query('SELECT id FROM warranty_claims');
      const s = await client.query('SELECT id FROM sublet_work_orders');
      return {
        cores: c.rows.length,
        rmas: r.rows.length,
        warranties: w.rows.length,
        sublets: s.rows.length,
      };
    });
    expect(guestCounts.cores).toBeGreaterThanOrEqual(3);
    expect(guestCounts.rmas).toBeGreaterThanOrEqual(1);
    expect(guestCounts.warranties).toBeGreaterThanOrEqual(1);
    expect(guestCounts.sublets).toBeGreaterThanOrEqual(1);

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO parts_core_returns (shop_id, part_description, return_deadline_date)
           VALUES ($1, 'Guest Cross Core', CURRENT_DATE)`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    const emptyShopClient = await pg.appPool.connect();
    try {
      await emptyShopClient.query('BEGIN');
      await emptyShopClient.query("SELECT set_config('app.current_shop_id', '', true)");
      await emptyShopClient.query("SELECT set_config('app.current_user_id', '', true)");
      for (const tbl of v121Tables) {
        const res = await emptyShopClient.query(`SELECT id FROM ${tbl}`);
        expect(res.rows, `Empty shop_id must return 0 rows on ${tbl}`).toHaveLength(0);
      }
      await expect(
        emptyShopClient.query(
          `INSERT INTO warranty_claims (shop_id, ro_id, provider_name, contract_number)
           VALUES ($1, $2, 'No Tenant', 'NT-1')`,
          [shopAId, v121Demo.roId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await emptyShopClient.query('ROLLBACK');
    } finally {
      emptyShopClient.release();
    }

    // Unset (NULL) app.current_shop_id on a fresh connection evaluates current_setting(..., true) -> NULL without 22P02
    const nullShopClient = await pg.appPool.connect();
    try {
      await nullShopClient.query('BEGIN');
      for (const tbl of v121Tables) {
        const res = await nullShopClient.query(`SELECT id FROM ${tbl}`);
        expect(res.rows, `NULL shop_id must return 0 rows on ${tbl}`).toHaveLength(0);
      }
      await expect(
        nullShopClient.query(
          `INSERT INTO sublet_work_orders (
             shop_id, sublet_po_number, ro_id, vendor_id, category, description
           ) VALUES ($1, 'SUB-NULL-1', $2, $3, 'TOWING', 'Null Tenant Probe')`,
          [shopAId, v121Demo.roId, vendorAId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await nullShopClient.query('ROLLBACK');
    } finally {
      nullShopClient.release();
    }
  });

  it('enforces V1.22 ENABLE + FORCE RLS, om_portal denial + resolve_shop_kiosk_slug RPC, Shop A/B isolation, and 22P02-safe portal_guest/NULL/empty fail-closed RLS', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, customerAId, customerBId, shopBRoId } = pg.seed;
    await pg.adminPool.query(
      `UPDATE public.shops SET public_slug = 'genuine-motors', after_hours_kiosk_enabled = true WHERE id = $1`,
      [shopAId],
    );
    const v122Demo = await seedV122KioskLoanerDemo(pg.adminPool, pg.seed);

    const v122Tables = [
      'kiosk_dropoffs',
      'loaner_vehicles',
      'loaner_agreements',
      'shuttle_requests',
    ] as const;

    const rlsMeta = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [v122Tables],
    );
    expect(rlsMeta.rows).toHaveLength(4);
    for (const row of rlsMeta.rows) {
      expect(row.relrowsecurity, `${row.relname} must ENABLE RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE RLS`).toBe(true);
    }

    const seededDropoffId = v122Demo.kioskDropoffIds[0]!;
    const seededLoanerId = v122Demo.loanerVehicleIds[0]!;
    const seededAvailableLoanerId = v122Demo.loanerVehicleIds[1]!;
    const seededAgreementId = v122Demo.loanerAgreementId!;
    const seededShuttleId = v122Demo.shuttleRequestIds[0]!;

    // Seed a Shop B loaner vehicle so cross-tenant FK checks don't mask RLS 42501 on loaner_agreements
    const shopBLoanerId = (
      await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        return client.query<{ id: string }>(
          `INSERT INTO loaner_vehicles (
             shop_id, unit_number, year, make, model, license_plate,
             insurance_expires_date, registration_expires_date
           ) VALUES (
             $1, 'LNR-B01', 2024, 'Honda', 'Civic', 'SB-LNR1',
             (CURRENT_DATE + interval '180 days')::date, (CURRENT_DATE + interval '180 days')::date
           ) RETURNING id`,
          [shopBId],
        );
      })
    ).rows[0]!.id;

    // 1. om_portal has zero direct SELECT / INSERT / UPDATE / DELETE privileges (42501) on all 4 V1.22 tables
    for (const tbl of v122Tables) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        pg.portalPool.query(`UPDATE ${tbl} SET updated_at = now() WHERE shop_id = $1`, [shopAId]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        pg.portalPool.query(`DELETE FROM ${tbl} WHERE shop_id = $1`, [shopAId]),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      pg.portalPool.query(
        `INSERT INTO kiosk_dropoffs (
           shop_id, key_tag_code, customer_name, customer_phone, vehicle_make, vehicle_model, concern_summary
         ) VALUES ($1, 'KD-PORTAL', 'Portal Probe', '+14155550100', 'Honda', 'Civic', 'Oil change')`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query(
        `INSERT INTO loaner_vehicles (
           shop_id, unit_number, year, make, model, license_plate,
           insurance_expires_date, registration_expires_date
         ) VALUES ($1, 'LNR-P1', 2024, 'Toyota', 'Corolla', 'P123', CURRENT_DATE + 90, CURRENT_DATE + 90)`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query(
        `INSERT INTO loaner_agreements (
           shop_id, agreement_number, loaner_vehicle_id, customer_id,
           driver_license_number, driver_license_state, driver_license_expires_date,
           customer_insurance_carrier, customer_insurance_policy_no, customer_insurance_expires_date,
           due_back_at, odometer_out, fuel_out_pct
         ) VALUES (
           $1, 'LA-PORTAL', $2, $3,
           'D12345', 'CA', CURRENT_DATE + 365,
           'Geico', 'POL-1', CURRENT_DATE + 180,
           now() + interval '1 day', 1000, 100
         )`,
        [shopAId, seededAvailableLoanerId, customerAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pg.portalPool.query(
        `INSERT INTO shuttle_requests (
           shop_id, passenger_name, passenger_phone, direction,
           pickup_address, dropoff_address, scheduled_window_start, scheduled_window_end
         ) VALUES (
           $1, 'Portal Rider', '+14155550101', 'DROP_OFF',
           'Shop', '123 Main St', now(), now() + interval '30 minutes'
         )`,
        [shopAId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. resolve_shop_kiosk_slug('genuine-motors') succeeds via om_portal and leaks zero PII/cost fields
    const rpcRes = await pg.portalPool.query<Record<string, unknown>>(
      `SELECT * FROM public.resolve_shop_kiosk_slug('genuine-motors')`,
    );
    expect(rpcRes.rows).toHaveLength(1);
    const rpcRow = rpcRes.rows[0]!;
    expect(rpcRow['shop_id']).toBe(shopAId);
    expect(rpcRow['public_slug']).toBe('genuine-motors');
    expect(rpcRow['kiosk_enabled']).toBe(true);
    expect(Number(rpcRow['pending_dropoff_count'])).toBeGreaterThanOrEqual(2);
    const rpcKeys = Object.keys(rpcRow);
    for (const forbidden of [
      'customer_name',
      'customer_phone',
      'customer_email',
      'driver_license_number',
      'daily_rate_cents',
      'total_charge_cents',
      'vin',
      'license_plate',
      'source_ip',
    ]) {
      expect(rpcKeys).not.toContain(forbidden);
    }
    expect(JSON.stringify(rpcRow)).not.toContain('Jordan Morales');
    expect(JSON.stringify(rpcRow)).not.toContain('4155550188');

    const unknownRpc = await pg.portalPool.query(
      `SELECT * FROM public.resolve_shop_kiosk_slug('non-existent-kiosk-slug')`,
    );
    expect(unknownRpc.rows).toHaveLength(0);

    // 3. Shop B sees 0 Shop A rows across all 4 tables, and cross-tenant UPDATE/DELETE affects 0 rows
    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      for (const tbl of v122Tables) {
        const res = await client.query(`SELECT id FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
        expect(res.rows, `Shop B must see 0 Shop A rows in ${tbl}`).toHaveLength(0);
      }

      const updKd = await client.query(
        `UPDATE kiosk_dropoffs SET status = 'CANCELLED' WHERE id = $1`,
        [seededDropoffId],
      );
      expect(updKd.rowCount).toBe(0);

      const updLv = await client.query(
        `UPDATE loaner_vehicles SET status = 'MAINTENANCE' WHERE id = $1`,
        [seededLoanerId],
      );
      expect(updLv.rowCount).toBe(0);

      const updLa = await client.query(
        `UPDATE loaner_agreements SET status = 'CANCELLED' WHERE id = $1`,
        [seededAgreementId],
      );
      expect(updLa.rowCount).toBe(0);

      const updSr = await client.query(
        `UPDATE shuttle_requests SET status = 'CANCELLED' WHERE id = $1`,
        [seededShuttleId],
      );
      expect(updSr.rowCount).toBe(0);

      for (const tbl of v122Tables) {
        const del = await client.query(`DELETE FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
        expect(del.rowCount, `Shop B DELETE on ${tbl} must affect 0 Shop A rows`).toBe(0);
      }
    });

    // 4. Cross-tenant INSERT & UPDATE targeting Shop B from Shop A fail closed with 42501 across all 4 tables
    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO kiosk_dropoffs (
             shop_id, key_tag_code, customer_name, customer_phone, vehicle_make, vehicle_model, concern_summary
           ) VALUES ($1, 'KD-CROSS', 'Cross', '+14155550199', 'Subaru', 'Outback', 'Cross check')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO loaner_vehicles (
             shop_id, unit_number, year, make, model, license_plate,
             insurance_expires_date, registration_expires_date
           ) VALUES ($1, 'LNR-X1', 2024, 'Ford', 'Escape', 'X123', CURRENT_DATE + 90, CURRENT_DATE + 90)`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO loaner_agreements (
             shop_id, agreement_number, loaner_vehicle_id, ro_id, customer_id,
             driver_license_number, driver_license_state, driver_license_expires_date,
             customer_insurance_carrier, customer_insurance_policy_no, customer_insurance_expires_date,
             due_back_at, odometer_out, fuel_out_pct
           ) VALUES (
             $1, 'LA-CROSS', $2, $3, $4,
             'D99999', 'NY', CURRENT_DATE + 365,
             'Allstate', 'ALL-1', CURRENT_DATE + 180,
             now() + interval '1 day', 500, 100
           )`,
          [shopBId, shopBLoanerId, shopBRoId, customerBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(
          `INSERT INTO shuttle_requests (
             shop_id, passenger_name, passenger_phone, direction,
             pickup_address, dropoff_address, scheduled_window_start, scheduled_window_end
           ) VALUES (
             $1, 'Cross Rider', '+14155550122', 'PICK_UP',
             'Home', 'Shop', now(), now() + interval '30 minutes'
           )`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE kiosk_dropoffs SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          seededDropoffId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE loaner_vehicles SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          seededLoanerId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE loaner_agreements SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          seededAgreementId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
        await client.query(`UPDATE shuttle_requests SET shop_id = $1 WHERE id = $2`, [
          shopBId,
          seededShuttleId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 5. 'portal_guest' actor & NULL/empty app.current_shop_id never raise 22P02 and fail closed
    const guestCounts = await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
      const k = await client.query('SELECT id FROM kiosk_dropoffs');
      const v = await client.query('SELECT id FROM loaner_vehicles');
      const a = await client.query('SELECT id FROM loaner_agreements');
      const s = await client.query('SELECT id FROM shuttle_requests');
      return {
        kiosk: k.rows.length,
        vehicles: v.rows.length,
        agreements: a.rows.length,
        shuttles: s.rows.length,
      };
    });
    expect(guestCounts.kiosk).toBeGreaterThanOrEqual(2);
    expect(guestCounts.vehicles).toBeGreaterThanOrEqual(2);
    expect(guestCounts.agreements).toBeGreaterThanOrEqual(1);
    expect(guestCounts.shuttles).toBeGreaterThanOrEqual(2);

    await expect(
      withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        await client.query(
          `INSERT INTO kiosk_dropoffs (
             shop_id, key_tag_code, customer_name, customer_phone, vehicle_make, vehicle_model, concern_summary
           ) VALUES ($1, 'KD-G-CROSS', 'Guest Cross', '+14155550133', 'Mazda', 'CX-5', 'Check brakes')`,
          [shopBId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    const emptyShopClient = await pg.appPool.connect();
    try {
      await emptyShopClient.query('BEGIN');
      await emptyShopClient.query("SELECT set_config('app.current_shop_id', '', true)");
      await emptyShopClient.query("SELECT set_config('app.current_user_id', '', true)");
      for (const tbl of v122Tables) {
        const res = await emptyShopClient.query(`SELECT id FROM ${tbl}`);
        expect(res.rows, `Empty shop_id must return 0 rows on ${tbl}`).toHaveLength(0);
      }
      await expect(
        emptyShopClient.query(
          `INSERT INTO kiosk_dropoffs (
             shop_id, key_tag_code, customer_name, customer_phone, vehicle_make, vehicle_model, concern_summary
           ) VALUES ($1, 'KD-EMPTY', 'Empty Tenant', '+14155550144', 'Toyota', 'Camry', 'No tenant')`,
          [shopAId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await emptyShopClient.query('ROLLBACK');
    } finally {
      emptyShopClient.release();
    }

    const nullShopClient = await pg.appPool.connect();
    try {
      await nullShopClient.query('BEGIN');
      for (const tbl of v122Tables) {
        const res = await nullShopClient.query(`SELECT id FROM ${tbl}`);
        expect(res.rows, `NULL shop_id must return 0 rows on ${tbl}`).toHaveLength(0);
      }
      await expect(
        nullShopClient.query(
          `INSERT INTO shuttle_requests (
             shop_id, passenger_name, passenger_phone, direction,
             pickup_address, dropoff_address, scheduled_window_start, scheduled_window_end
           ) VALUES (
             $1, 'Null Tenant', '+14155550155', 'DROP_OFF',
             'Shop', 'Home', now(), now() + interval '30 minutes'
           )`,
          [shopAId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await nullShopClient.query('ROLLBACK');
    } finally {
      nullShopClient.release();
    }
  });

  it('enforces V1.23 dual-shop FORCE RLS on inter_shop_transfers & inter_shop_transfer_lines (from_shop_id OR to_shop_id), Shop B isolation, om_portal 42501 denials, same-org FK guard, and 22P02-safe portal_guest/empty/NULL fail-closed handling', async () => {
    const { orgAId, shopAId, shopBId, advisorAId, advisorBId, multiShopOwnerId } = pg.seed;
    const v123 = await seedV123MultiShopDemo(pg.adminPool, pg.seed);

    // 1. Verify ENABLE + FORCE ROW LEVEL SECURITY and UUID-regex CASE policy on both V1.23 tables
    const v123Tables = ['inter_shop_transfers', 'inter_shop_transfer_lines'] as const;
    const rlsRes = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [v123Tables],
    );
    expect(rlsRes.rows).toHaveLength(2);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity, `${row.relname} must enable RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE RLS`).toBe(true);
    }

    const policyRes = await pg.adminPool.query<{
      tablename: string;
      policyname: string;
      qual: string;
      with_check: string;
    }>(
      `SELECT tablename, policyname, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])
       ORDER BY tablename`,
      [v123Tables],
    );
    expect(policyRes.rows).toHaveLength(2);
    for (const pol of policyRes.rows) {
      expect(pol.policyname).toBe('tenant_isolation');
      expect(pol.qual).toContain('~*');
      expect(pol.qual).toContain('from_shop_id');
      expect(pol.qual).toContain('to_shop_id');
      expect(pol.with_check).toContain('~*');
    }

    // 2. Both Shop A (from_shop_id) and Petaluma Branch (to_shop_id) see TRF-2026-001 & its lines via om_app
    const shopATransferRows = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const trf = await client.query<{ id: string; transfer_number: string }>(
        `SELECT id, transfer_number FROM inter_shop_transfers WHERE id = $1`,
        [v123.transferId],
      );
      const lines = await client.query<{ id: string; sku: string }>(
        `SELECT id, sku FROM inter_shop_transfer_lines WHERE transfer_id = $1`,
        [v123.transferId],
      );
      return { trf: trf.rows, lines: lines.rows };
    });
    expect(shopATransferRows.trf).toHaveLength(1);
    expect(shopATransferRows.trf[0]!.transfer_number).toBe('TRF-2026-001');
    expect(shopATransferRows.lines).toHaveLength(1);
    expect(shopATransferRows.lines[0]!.sku).toBe('ACD-18A2802');

    const shopA2TransferRows = await withTenantTx(
      pg.appPool,
      v123.shopA2Id,
      v123.partsUserId,
      async (client) => {
        const trf = await client.query<{ id: string; transfer_number: string }>(
          `SELECT id, transfer_number FROM inter_shop_transfers WHERE id = $1`,
          [v123.transferId],
        );
        const lines = await client.query<{ id: string; sku: string }>(
          `SELECT id, sku FROM inter_shop_transfer_lines WHERE transfer_id = $1`,
          [v123.transferId],
        );
        return { trf: trf.rows, lines: lines.rows };
      },
    );
    expect(shopA2TransferRows.trf).toHaveLength(1);
    expect(shopA2TransferRows.lines).toHaveLength(1);

    const shopASourceItemId = (
      await pg.adminPool.query<{ id: string }>(
        `SELECT id FROM inventory_items WHERE shop_id = $1 AND sku = 'ACD-18A2802' LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    // 3. Shop B (both advisorB and multiShopOwner switched into Shop B) sees 0 Shop A/A2 transfers & lines
    for (const actorId of [advisorBId, multiShopOwnerId]) {
      await withTenantTx(pg.appPool, shopBId, actorId, async (client) => {
        const trfRes = await client.query(`SELECT id FROM inter_shop_transfers`);
        expect(trfRes.rows, `Shop B actor ${actorId} must see 0 Org A transfers`).toHaveLength(0);

        const lineRes = await client.query(`SELECT id FROM inter_shop_transfer_lines`);
        expect(lineRes.rows, `Shop B actor ${actorId} must see 0 Org A transfer lines`).toHaveLength(0);

        const updTrf = await client.query(
          `UPDATE inter_shop_transfers SET notes = 'hijacked' WHERE id = $1`,
          [v123.transferId],
        );
        expect(updTrf.rowCount).toBe(0);

        const delTrf = await client.query(
          `DELETE FROM inter_shop_transfers WHERE id = $1`,
          [v123.transferId],
        );
        expect(delTrf.rowCount).toBe(0);

        const delLines = await client.query(
          `DELETE FROM inter_shop_transfer_lines WHERE transfer_id = $1`,
          [v123.transferId],
        );
        expect(delLines.rowCount).toBe(0);
      });
    }

    // Cross-org INSERT from Shop B targeting Shop A <-> Shop A2 fails closed with 42501
    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO inter_shop_transfers (
             organization_id, transfer_number, from_shop_id, to_shop_id, status
           ) VALUES ($1, 'TRF-CROSS-ORG', $2, $3, 'REQUESTED')`,
          [orgAId, shopAId, v123.shopA2Id],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO inter_shop_transfer_lines (
             transfer_id, source_stock_item_id, sku, description, qty_requested_micro
           ) VALUES ($1, $2, 'CROSS-SKU', 'Cross-org line', 10000)`,
          [v123.transferId, shopASourceItemId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Same-org composite FK rejects cross-org Shop A -> Shop B transfer even as admin
    await expect(
      pg.adminPool.query(
        `INSERT INTO inter_shop_transfers (
           organization_id, transfer_number, from_shop_id, to_shop_id, status
         ) VALUES ($1, 'TRF-CROSS-FK', $2, $3, 'REQUESTED')`,
        [orgAId, shopAId, shopBId],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // 4. om_portal is denied 42501 on SELECT, INSERT, UPDATE, DELETE on both V1.23 tables
    const portalStmts = [
      `SELECT id FROM inter_shop_transfers LIMIT 1`,
      `SELECT id FROM inter_shop_transfer_lines LIMIT 1`,
      `INSERT INTO inter_shop_transfers (organization_id, transfer_number, from_shop_id, to_shop_id) VALUES ('${orgAId}'::uuid, 'TRF-PORTAL', '${shopAId}'::uuid, '${v123.shopA2Id}'::uuid)`,
      `INSERT INTO inter_shop_transfer_lines (transfer_id, source_stock_item_id, sku, description, qty_requested_micro) VALUES ('${v123.transferId}'::uuid, '${shopASourceItemId}'::uuid, 'PORTAL', 'Portal', 10000)`,
      `UPDATE inter_shop_transfers SET status = 'CANCELLED' WHERE id = '${v123.transferId}'::uuid`,
      `UPDATE inter_shop_transfer_lines SET qty_received_micro = 10000 WHERE transfer_id = '${v123.transferId}'::uuid`,
      `DELETE FROM inter_shop_transfers WHERE id = '${v123.transferId}'::uuid`,
      `DELETE FROM inter_shop_transfer_lines WHERE transfer_id = '${v123.transferId}'::uuid`,
    ];
    for (const sql of portalStmts) {
      await expect(pg.portalPool.query(sql)).rejects.toMatchObject({ code: '42501' });
    }

    // 5. 'portal_guest', non-UUID strings, empty string '', and NULL app.current_shop_id never raise 22P02 and fail closed
    for (const badShopSetting of ['portal_guest', 'not-a-uuid', '', null] as const) {
      const client = await pg.appPool.connect();
      try {
        await client.query('BEGIN');
        if (badShopSetting === null) {
          await client.query(`SELECT set_config('app.current_shop_id', '', true)`);
          await client.query(`RESET app.current_shop_id`);
        } else {
          await client.query(`SELECT set_config('app.current_shop_id', $1, true)`, [badShopSetting]);
        }
        await client.query(`SELECT set_config('app.current_user_id', 'portal_guest', true)`);

        const trfRes = await client.query(`SELECT id FROM inter_shop_transfers`);
        expect(trfRes.rows, `setting=${String(badShopSetting)} must return 0 transfers`).toHaveLength(0);

        const lineRes = await client.query(`SELECT id FROM inter_shop_transfer_lines`);
        expect(lineRes.rows, `setting=${String(badShopSetting)} must return 0 lines`).toHaveLength(0);

        await expect(
          client.query(
            `INSERT INTO inter_shop_transfers (
               organization_id, transfer_number, from_shop_id, to_shop_id, status
             ) VALUES ($1, 'TRF-FAIL-CLOSED', $2, $3, 'REQUESTED')`,
            [orgAId, shopAId, v123.shopA2Id],
          ),
        ).rejects.toMatchObject({ code: '42501' });

        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  it('enforces V1.24 ENABLE + FORCE RLS on backup_verification_drills & golive_readiness_checks, om_portal 42501 denials (including _schema_migrations), Shop B isolation, and 22P02-safe fail-closed handling', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, multiShopOwnerId } = pg.seed;
    const v124 = await seedV124GoLiveDemo(pg.adminPool, pg.seed);

    const v124Tables = ['backup_verification_drills', 'golive_readiness_checks'] as const;

    // 1. Verify ENABLE + FORCE ROW LEVEL SECURITY & UUID-regex CASE tenant_isolation policy
    const rlsRes = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [v124Tables],
    );
    expect(rlsRes.rows).toHaveLength(2);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity, `${row.relname} must ENABLE RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE RLS`).toBe(true);
    }

    const policyRes = await pg.adminPool.query<{
      tablename: string;
      policyname: string;
      qual: string;
      with_check: string;
    }>(
      `SELECT tablename, policyname, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])
       ORDER BY tablename`,
      [v124Tables],
    );
    expect(policyRes.rows).toHaveLength(2);
    for (const pol of policyRes.rows) {
      expect(pol.policyname).toBe('tenant_isolation');
      expect(pol.qual).toContain('~*');
      expect(pol.with_check).toContain('~*');
    }

    // 2. om_app can SELECT public._schema_migrations (0024_*), while om_portal is denied with 42501
    const appMigRes = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      return client.query<{ filename: string }>(
        `SELECT filename FROM public._schema_migrations WHERE filename LIKE '0024_%'`,
      );
    });
    expect(appMigRes.rows.length).toBeGreaterThanOrEqual(1);
    expect(appMigRes.rows[0]!.filename).toMatch(/^0024_/);

    await expect(
      pg.portalPool.query(`SELECT filename FROM public._schema_migrations LIMIT 1`),
    ).rejects.toMatchObject({ code: '42501' });

    // 3. om_portal gets 42501 across SELECT / INSERT / UPDATE / DELETE on both V1.24 tables
    const validSha = 'a'.repeat(64);
    const portalStmts = [
      `SELECT id FROM public.backup_verification_drills LIMIT 1`,
      `SELECT id FROM public.golive_readiness_checks LIMIT 1`,
      `INSERT INTO public.backup_verification_drills (shop_id, encryption_algo, sha256_checksum, status) VALUES ('${shopAId}'::uuid, 'AES-256-GCM', '${validSha}', 'PASSED')`,
      `INSERT INTO public.golive_readiness_checks (shop_id, overall_status, score_pct) VALUES ('${shopAId}'::uuid, 'READY', 100)`,
      `UPDATE public.backup_verification_drills SET status = 'FAILED' WHERE id = '${v124.backupDrillId}'::uuid`,
      `UPDATE public.golive_readiness_checks SET score_pct = 0 WHERE id = '${v124.readinessSnapshotId}'::uuid`,
      `DELETE FROM public.backup_verification_drills WHERE id = '${v124.backupDrillId}'::uuid`,
      `DELETE FROM public.golive_readiness_checks WHERE id = '${v124.readinessSnapshotId}'::uuid`,
    ];
    for (const sql of portalStmts) {
      await expect(pg.portalPool.query(sql)).rejects.toMatchObject({ code: '42501' });
    }

    // 4. Shop A reads its seeded V1.24 rows; Shop B sees 0 Shop A rows & cannot mutate/write Shop A rows
    const shopARead = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const drills = await client.query<{ id: string }>(
        `SELECT id FROM backup_verification_drills WHERE shop_id = $1`,
        [shopAId],
      );
      const checks = await client.query<{ id: string }>(
        `SELECT id FROM golive_readiness_checks WHERE shop_id = $1`,
        [shopAId],
      );
      return { drills: drills.rows, checks: checks.rows };
    });
    expect(shopARead.drills.length).toBeGreaterThanOrEqual(1);
    expect(shopARead.checks.length).toBeGreaterThanOrEqual(1);

    for (const actorId of [advisorBId, multiShopOwnerId]) {
      await withTenantTx(pg.appPool, shopBId, actorId, async (client) => {
        const drills = await client.query(`SELECT id FROM backup_verification_drills WHERE shop_id = $1`, [shopAId]);
        expect(drills.rows, `Shop B actor ${actorId} must see 0 Shop A drills`).toHaveLength(0);

        const checks = await client.query(`SELECT id FROM golive_readiness_checks WHERE shop_id = $1`, [shopAId]);
        expect(checks.rows, `Shop B actor ${actorId} must see 0 Shop A readiness checks`).toHaveLength(0);

        const updDrill = await client.query(
          `UPDATE backup_verification_drills SET status = 'FAILED' WHERE id = $1`,
          [v124.backupDrillId],
        );
        expect(updDrill.rowCount).toBe(0);

        const updCheck = await client.query(
          `UPDATE golive_readiness_checks SET score_pct = 0 WHERE id = $1`,
          [v124.readinessSnapshotId],
        );
        expect(updCheck.rowCount).toBe(0);

        const delDrill = await client.query(
          `DELETE FROM backup_verification_drills WHERE shop_id = $1`,
          [shopAId],
        );
        expect(delDrill.rowCount).toBe(0);

        const delCheck = await client.query(
          `DELETE FROM golive_readiness_checks WHERE shop_id = $1`,
          [shopAId],
        );
        expect(delCheck.rowCount).toBe(0);
      });
    }

    // Cross-tenant INSERT & UPDATE with Shop A shop_id under Shop B session fail closed with 42501
    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO backup_verification_drills (shop_id, encryption_algo, sha256_checksum, status)
           VALUES ($1, 'AES-256-GCM', $2, 'PASSED')`,
          [shopAId, validSha],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO golive_readiness_checks (shop_id, overall_status, score_pct)
           VALUES ($1, 'READY', 100)`,
          [shopAId],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Seed a Shop B row and verify Shop B cannot UPDATE its shop_id to Shop A (WITH CHECK -> 42501)
    const shopBDrillId = (
      await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        return client.query<{ id: string }>(
          `INSERT INTO backup_verification_drills (shop_id, encryption_algo, sha256_checksum, status)
           VALUES ($1, 'AES-256-GCM', $2, 'PASSED')
           RETURNING id`,
          [shopBId, validSha],
        );
      })
    ).rows[0]!.id;

    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(`UPDATE backup_verification_drills SET shop_id = $1 WHERE id = $2`, [
          shopAId,
          shopBDrillId,
        ]);
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 5. 'portal_guest', 'not-a-uuid', '', and NULL app.current_shop_id never raise 22P02 and fail closed
    for (const badShopSetting of ['portal_guest', 'not-a-uuid', '', null] as const) {
      const client = await pg.appPool.connect();
      try {
        await client.query('BEGIN');
        if (badShopSetting === null) {
          await client.query(`SELECT set_config('app.current_shop_id', '', true)`);
          await client.query(`RESET app.current_shop_id`);
        } else {
          await client.query(`SELECT set_config('app.current_shop_id', $1, true)`, [badShopSetting]);
        }
        await client.query(`SELECT set_config('app.current_user_id', 'portal_guest', true)`);

        for (const tbl of v124Tables) {
          const res = await client.query(`SELECT id FROM ${tbl}`);
          expect(res.rows, `setting=${String(badShopSetting)} must return 0 rows on ${tbl}`).toHaveLength(0);
        }

        await client.query('SAVEPOINT v124_bad_insert_1');
        await expect(
          client.query(
            `INSERT INTO backup_verification_drills (shop_id, encryption_algo, sha256_checksum, status)
             VALUES ($1, 'AES-256-GCM', $2, 'PASSED')`,
            [shopAId, validSha],
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK TO SAVEPOINT v124_bad_insert_1');

        await client.query('SAVEPOINT v124_bad_insert_2');
        await expect(
          client.query(
            `INSERT INTO golive_readiness_checks (shop_id, overall_status, score_pct)
             VALUES ($1, 'READY', 100)`,
            [shopAId],
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK TO SAVEPOINT v124_bad_insert_2');

        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  it('enforces V1.25 0025_v125_ux_hardening.sql FORCE RLS, om_portal 42501 denial, Shop A/B isolation, and 22P02-safe portal_guest/empty/NULL fail-closed RLS on kiosk_walkaround_photos', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId } = pg.seed;
    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );

    // 1. Verify FORCE ROW LEVEL SECURITY + 22P02-safe regex policy
    const rlsRes = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname = 'kiosk_walkaround_photos'`,
    );
    expect(rlsRes.rows).toHaveLength(1);
    expect(rlsRes.rows[0]!.relrowsecurity).toBe(true);
    expect(rlsRes.rows[0]!.relforcerowsecurity).toBe(true);

    const policyRes = await pg.adminPool.query<{
      policyname: string;
      qual: string;
      with_check: string;
    }>(
      `SELECT policyname, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'kiosk_walkaround_photos'`,
    );
    expect(policyRes.rows).toHaveLength(1);
    expect(policyRes.rows[0]!.policyname).toBe('tenant_isolation');
    expect(policyRes.rows[0]!.qual).toContain('~*');
    expect(policyRes.rows[0]!.with_check).toContain('~*');

    // 2. Insert a Shop A photo using om_app + 'portal_guest' (simulating public kiosk upload)
    const shopAPhotoId = (
      await withTenantTx(pg.appPool, shopAId, 'portal_guest', async (client) => {
        return client.query<{ id: string }>(
          `INSERT INTO public.kiosk_walkaround_photos (shop_id, mime_type, byte_size, blob_bytes)
           VALUES ($1, 'image/png', $2, $3)
           RETURNING id`,
          [shopAId, pngBytes.length, pngBytes],
        );
      })
    ).rows[0]!.id;
    expect(shopAPhotoId).toBeTruthy();

    // 3. om_portal gets 42501 across SELECT / INSERT / UPDATE / DELETE
    const portalStmts = [
      `SELECT id FROM public.kiosk_walkaround_photos LIMIT 1`,
      `INSERT INTO public.kiosk_walkaround_photos (shop_id, mime_type, byte_size, blob_bytes) VALUES ('${shopAId}'::uuid, 'image/png', ${pngBytes.length}, '\\x89504e47'::bytea)`,
      `UPDATE public.kiosk_walkaround_photos SET mime_type = 'image/jpeg' WHERE id = '${shopAPhotoId}'::uuid`,
      `DELETE FROM public.kiosk_walkaround_photos WHERE id = '${shopAPhotoId}'::uuid`,
    ];
    for (const sql of portalStmts) {
      await expect(pg.portalPool.query(sql)).rejects.toMatchObject({ code: '42501' });
    }

    // 4. Shop A reads its photo; Shop B sees 0 Shop A photos and cannot mutate/insert for Shop A
    const shopARows = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      return (
        await client.query<{ id: string }>(
          `SELECT id FROM public.kiosk_walkaround_photos WHERE id = $1`,
          [shopAPhotoId],
        )
      ).rows;
    });
    expect(shopARows).toHaveLength(1);

    await withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
      const readRes = await client.query<{ id: string }>(
        `SELECT id FROM public.kiosk_walkaround_photos WHERE shop_id = $1`,
        [shopAId],
      );
      expect(readRes.rows).toHaveLength(0);

      const delRes = await client.query(
        `DELETE FROM public.kiosk_walkaround_photos WHERE id = $1`,
        [shopAPhotoId],
      );
      expect(delRes.rowCount).toBe(0);
    });

    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
        await client.query(
          `INSERT INTO public.kiosk_walkaround_photos (shop_id, mime_type, byte_size, blob_bytes)
           VALUES ($1, 'image/png', $2, $3)`,
          [shopAId, pngBytes.length, pngBytes],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 5. 'portal_guest', 'not-a-uuid', '', and NULL app.current_shop_id never raise 22P02 and fail closed
    for (const badShopSetting of ['portal_guest', 'not-a-uuid', '', null] as const) {
      const client = await pg.appPool.connect();
      try {
        await client.query('BEGIN');
        if (badShopSetting === null) {
          await client.query(`SELECT set_config('app.current_shop_id', '', true)`);
          await client.query(`RESET app.current_shop_id`);
        } else {
          await client.query(`SELECT set_config('app.current_shop_id', $1, true)`, [badShopSetting]);
        }
        await client.query(`SELECT set_config('app.current_user_id', 'portal_guest', true)`);

        const selRes = await client.query(`SELECT id FROM public.kiosk_walkaround_photos`);
        expect(selRes.rows, `setting=${String(badShopSetting)} must return 0 rows`).toHaveLength(0);

        await client.query('SAVEPOINT v125_bad_insert');
        await expect(
          client.query(
            `INSERT INTO public.kiosk_walkaround_photos (shop_id, mime_type, byte_size, blob_bytes)
             VALUES ($1, 'image/png', $2, $3)`,
            [shopAId, pngBytes.length, pngBytes],
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK TO SAVEPOINT v125_bad_insert');

        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  it('enforces V1.26 0026_bookkeeper_closeout_tax_and_pto.sql FORCE RLS, om_portal 42501 denial, Shop A/B isolation, append-only pto_ledger_entries, and 22P02-safe fail-closed RLS on all 6 tables', async () => {
    const { shopAId, shopBId, advisorAId, advisorBId, multiShopOwnerId, techAId, shopBRoId } = pg.seed;
    const v126 = await seedV126BookkeeperDemo(pg.adminPool, pg.seed);
    expect(v126.seededRoNumbers).toEqual([1120, 1121, 1122, 1123]);

    const v126Tables = [
      'shop_closeout_settings',
      'daily_closeout_batches',
      'ro_bookkeeper_audits',
      'employee_pto_profiles',
      'pto_requests',
      'pto_ledger_entries',
    ] as const;

    // 1. Verify ENABLE + FORCE ROW LEVEL SECURITY and 22P02-safe regex policy on all 6 tables
    const rlsRes = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname = ANY($1::text[])
       ORDER BY relname`,
      [v126Tables],
    );
    expect(rlsRes.rows).toHaveLength(6);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity, `${row.relname} must enable RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE RLS`).toBe(true);
    }

    const policyRes = await pg.adminPool.query<{
      tablename: string;
      policyname: string;
      qual: string;
      with_check: string;
    }>(
      `SELECT tablename, policyname, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = ANY($1::text[])
       ORDER BY tablename`,
      [v126Tables],
    );
    expect(policyRes.rows).toHaveLength(6);
    for (const pol of policyRes.rows) {
      expect(pol.policyname).toBe('tenant_isolation');
      expect(pol.qual).toContain('~*');
      expect(pol.with_check).toContain('~*');
    }

    // 2. om_portal gets 42501 across SELECT / INSERT / UPDATE / DELETE on all 6 tables
    const shopARoId = (
      await pg.adminPool.query<{ id: string }>(
        `SELECT id FROM public.repair_orders WHERE shop_id = $1 AND ro_number = 1120 LIMIT 1`,
        [shopAId],
      )
    ).rows[0]!.id;

    const portalStmts = [
      `SELECT shop_id FROM public.shop_closeout_settings LIMIT 1`,
      `INSERT INTO public.shop_closeout_settings (shop_id) VALUES ('${shopBId}'::uuid)`,
      `UPDATE public.shop_closeout_settings SET qbd_deposit_bank_account = 'Tampered' WHERE shop_id = '${shopAId}'::uuid`,
      `DELETE FROM public.shop_closeout_settings WHERE shop_id = '${shopAId}'::uuid`,
      `SELECT id FROM public.daily_closeout_batches LIMIT 1`,
      `INSERT INTO public.daily_closeout_batches (shop_id, business_date) VALUES ('${shopAId}'::uuid, '2026-12-31')`,
      `UPDATE public.daily_closeout_batches SET status = 'CLOSED' WHERE shop_id = '${shopAId}'::uuid`,
      `DELETE FROM public.daily_closeout_batches WHERE shop_id = '${shopAId}'::uuid`,
      `SELECT id FROM public.ro_bookkeeper_audits LIMIT 1`,
      `INSERT INTO public.ro_bookkeeper_audits (shop_id, ro_id, business_date) VALUES ('${shopAId}'::uuid, '${shopARoId}'::uuid, '2026-12-31')`,
      `UPDATE public.ro_bookkeeper_audits SET audit_status = 'VERIFIED' WHERE shop_id = '${shopAId}'::uuid`,
      `DELETE FROM public.ro_bookkeeper_audits WHERE shop_id = '${shopAId}'::uuid`,
      `SELECT id FROM public.employee_pto_profiles LIMIT 1`,
      `INSERT INTO public.employee_pto_profiles (shop_id, user_id, hire_date) VALUES ('${shopAId}'::uuid, '${advisorAId}'::uuid, '2025-01-01')`,
      `UPDATE public.employee_pto_profiles SET sick_balance_minutes = 9999 WHERE shop_id = '${shopAId}'::uuid`,
      `DELETE FROM public.employee_pto_profiles WHERE shop_id = '${shopAId}'::uuid`,
      `SELECT id FROM public.pto_requests LIMIT 1`,
      `INSERT INTO public.pto_requests (shop_id, user_id, pto_type, start_date, end_date, requested_minutes) VALUES ('${shopAId}'::uuid, '${techAId}'::uuid, 'SICK', '2026-12-10', '2026-12-10', 240)`,
      `UPDATE public.pto_requests SET status = 'APPROVED' WHERE shop_id = '${shopAId}'::uuid`,
      `DELETE FROM public.pto_requests WHERE shop_id = '${shopAId}'::uuid`,
      `SELECT id FROM public.pto_ledger_entries LIMIT 1`,
      `INSERT INTO public.pto_ledger_entries (shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes) VALUES ('${shopAId}'::uuid, '${techAId}'::uuid, 'SICK', 'BOOKKEEPER_ADJUSTMENT', 60, 60)`,
      `UPDATE public.pto_ledger_entries SET delta_minutes = 9999 WHERE shop_id = '${shopAId}'::uuid`,
      `DELETE FROM public.pto_ledger_entries WHERE shop_id = '${shopAId}'::uuid`,
    ];
    for (const sql of portalStmts) {
      await expect(pg.portalPool.query(sql)).rejects.toMatchObject({ code: '42501' });
    }

    // 3. Shop A om_app reads all 6 seeded tables; Shop B actors see 0 rows and cannot mutate Shop A rows
    const shopARead = await withTenantTx(pg.appPool, shopAId, advisorAId, async (client) => {
      const counts: Record<string, number> = {};
      for (const tbl of v126Tables) {
        const res = await client.query(`SELECT shop_id FROM ${tbl}`);
        counts[tbl] = res.rows.length;
      }
      return counts;
    });
    for (const tbl of v126Tables) {
      expect(shopARead[tbl], `Shop A must see seeded rows on ${tbl}`).toBeGreaterThanOrEqual(1);
    }

    for (const actorId of [advisorBId, multiShopOwnerId]) {
      await withTenantTx(pg.appPool, shopBId, actorId, async (client) => {
        for (const tbl of v126Tables) {
          const readRes = await client.query(`SELECT shop_id FROM ${tbl} WHERE shop_id = $1`, [shopAId]);
          expect(readRes.rows, `Shop B actor ${actorId} must see 0 Shop A rows on ${tbl}`).toHaveLength(0);
        }

        expect(
          (await client.query(`UPDATE shop_closeout_settings SET qbd_deposit_bank_account = 'Hacked' WHERE shop_id = $1`, [shopAId])).rowCount,
        ).toBe(0);
        expect(
          (await client.query(`UPDATE daily_closeout_batches SET status = 'CLOSED' WHERE shop_id = $1`, [shopAId])).rowCount,
        ).toBe(0);
        expect(
          (await client.query(`UPDATE ro_bookkeeper_audits SET audit_status = 'VERIFIED' WHERE shop_id = $1`, [shopAId])).rowCount,
        ).toBe(0);
        expect(
          (await client.query(`UPDATE employee_pto_profiles SET sick_balance_minutes = 0 WHERE shop_id = $1`, [shopAId])).rowCount,
        ).toBe(0);
        expect(
          (await client.query(`UPDATE pto_requests SET status = 'DENIED' WHERE shop_id = $1`, [shopAId])).rowCount,
        ).toBe(0);
        expect(
          (await client.query(`DELETE FROM pto_requests WHERE shop_id = $1`, [shopAId])).rowCount,
        ).toBe(0);
      });
    }

    // 4. Cross-tenant INSERT with Shop A shop_id under Shop B session fails closed with 42501 on all 6 tables
    const crossInserts: Array<[string, string, unknown[]]> = [
      [
        'shop_closeout_settings',
        `INSERT INTO shop_closeout_settings (shop_id) VALUES ($1)`,
        [shopAId],
      ],
      [
        'daily_closeout_batches',
        `INSERT INTO daily_closeout_batches (shop_id, business_date) VALUES ($1, '2026-12-30')`,
        [shopAId],
      ],
      [
        'ro_bookkeeper_audits',
        `INSERT INTO ro_bookkeeper_audits (shop_id, ro_id, business_date) VALUES ($1, $2, '2026-12-30')`,
        [shopAId, shopBRoId],
      ],
      [
        'employee_pto_profiles',
        `INSERT INTO employee_pto_profiles (shop_id, user_id, hire_date) VALUES ($1, $2, '2025-01-01')`,
        [shopAId, advisorBId],
      ],
      [
        'pto_requests',
        `INSERT INTO pto_requests (shop_id, user_id, pto_type, start_date, end_date, requested_minutes) VALUES ($1, $2, 'SICK', '2026-12-10', '2026-12-10', 240)`,
        [shopAId, techAId],
      ],
      [
        'pto_ledger_entries',
        `INSERT INTO pto_ledger_entries (shop_id, user_id, pto_type, entry_kind, delta_minutes, balance_after_minutes) VALUES ($1, $2, 'SICK', 'BOOKKEEPER_ADJUSTMENT', 60, 60)`,
        [shopAId, techAId],
      ],
    ];
    for (const [tbl, sql, params] of crossInserts) {
      await expect(
        withTenantTx(pg.appPool, shopBId, advisorBId, async (client) => {
          await client.query(sql, params);
        }),
        `Cross-tenant INSERT on ${tbl} must fail with 42501`,
      ).rejects.toMatchObject({ code: '42501' });
    }

    // 5. Append-only enforcement on pto_ledger_entries (om_app 42501 + table owner trigger)
    const ledgerId = (
      await withTenantTx(pg.appPool, shopAId, advisorAId, (c) =>
        c.query<{ id: string }>(`SELECT id FROM pto_ledger_entries WHERE shop_id = $1 LIMIT 1`, [shopAId]),
      )
    ).rows[0]!.id;

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, (c) =>
        c.query(`UPDATE pto_ledger_entries SET delta_minutes = 0 WHERE id = $1`, [ledgerId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withTenantTx(pg.appPool, shopAId, advisorAId, (c) =>
        c.query(`DELETE FROM pto_ledger_entries WHERE id = $1`, [ledgerId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      pg.adminPool.query(`UPDATE pto_ledger_entries SET delta_minutes = 0 WHERE id = $1`, [ledgerId]),
    ).rejects.toThrow(/append-only/i);

    await expect(
      pg.adminPool.query(`DELETE FROM pto_ledger_entries WHERE id = $1`, [ledgerId]),
    ).rejects.toThrow(/append-only/i);

    // 6. 'portal_guest', 'not-a-uuid', '', and NULL app.current_shop_id never raise 22P02 and fail closed on all 6 tables
    for (const badShopSetting of ['portal_guest', 'not-a-uuid', '', null] as const) {
      const client = await pg.appPool.connect();
      try {
        await client.query('BEGIN');
        if (badShopSetting === null) {
          await client.query(`SELECT set_config('app.current_shop_id', '', true)`);
          await client.query(`RESET app.current_shop_id`);
        } else {
          await client.query(`SELECT set_config('app.current_shop_id', $1, true)`, [badShopSetting]);
        }
        await client.query(`SELECT set_config('app.current_user_id', 'portal_guest', true)`);

        for (const tbl of v126Tables) {
          const res = await client.query(`SELECT shop_id FROM ${tbl}`);
          expect(res.rows, `setting=${String(badShopSetting)} must return 0 rows on ${tbl}`).toHaveLength(0);
        }

        for (const [idx, [tbl, sql, params]] of crossInserts.entries()) {
          await client.query(`SAVEPOINT v126_bad_insert_${idx}`);
          await expect(
            client.query(sql, params),
            `bad setting=${String(badShopSetting)} INSERT on ${tbl} must fail with 42501`,
          ).rejects.toMatchObject({ code: '42501' });
          await client.query(`ROLLBACK TO SAVEPOINT v126_bad_insert_${idx}`);
        }

        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  it('enforces V1.27 0027_team_access_and_permissions.sql staff_invite_tokens FORCE RLS, om_portal 42501 denial, 22P02 guard, and users multi-shop UPDATE RLS', async () => {
    const { orgAId, shopAId, shopBId, advisorAId, advisorBId, multiShopOwnerId, techAId } = pg.seed;
    await seedV127TeamDemo(pg.adminPool, pg.seed);

    // 1. Verify staff_invite_tokens has ENABLE + FORCE ROW LEVEL SECURITY and 22P02-safe policy
    const rlsRes = await pg.adminPool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname = 'staff_invite_tokens'`,
    );
    expect(rlsRes.rows).toHaveLength(1);
    expect(rlsRes.rows[0]!.relrowsecurity).toBe(true);
    expect(rlsRes.rows[0]!.relforcerowsecurity).toBe(true);

    const policyRes = await pg.adminPool.query<{
      tablename: string;
      policyname: string;
      qual: string;
      with_check: string;
    }>(
      `SELECT tablename, policyname, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename = 'staff_invite_tokens'`,
    );
    expect(policyRes.rows).toHaveLength(1);
    expect(policyRes.rows[0]!.policyname).toBe('tenant_isolation');
    expect(policyRes.rows[0]!.qual).toContain('~*');
    expect(policyRes.rows[0]!.with_check).toContain('~*');

    // 2. Insert a Shop A invite token via adminPool and confirm om_portal is denied (42501) across all verbs
    const inviteTokenHash = createHash('sha256').update('v127-rls-invite-token-shop-a').digest();
    const insertedInvite = await pg.adminPool.query<{ id: string }>(
      `INSERT INTO public.staff_invite_tokens (shop_id, user_id, created_by_user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '72 hours')
       RETURNING id`,
      [shopAId, techAId, multiShopOwnerId, inviteTokenHash],
    );
    const inviteId = insertedInvite.rows[0]!.id;

    for (const sql of [
      `SELECT id FROM public.staff_invite_tokens LIMIT 1`,
      `INSERT INTO public.staff_invite_tokens (shop_id, user_id, token_hash, expires_at) VALUES ('${shopBId}'::uuid, '${advisorBId}'::uuid, decode('deadbeef', 'hex'), now() + interval '1 day')`,
      `UPDATE public.staff_invite_tokens SET revoked_at = now() WHERE id = '${inviteId}'::uuid`,
      `DELETE FROM public.staff_invite_tokens WHERE id = '${inviteId}'::uuid`,
    ]) {
      await expect(pg.portalPool.query(sql)).rejects.toMatchObject({ code: '42501' });
    }

    // 3. Shop A om_app sees Shop A invite; Shop B om_app sees 0 rows and cannot UPDATE/DELETE/cross-INSERT
    const shopAInvites = await withTenantTx(pg.appPool, shopAId, multiShopOwnerId, (c) =>
      c.query<{ id: string }>(`SELECT id FROM public.staff_invite_tokens WHERE id = $1`, [inviteId]),
    );
    expect(shopAInvites.rows).toHaveLength(1);

    await withTenantTx(pg.appPool, shopBId, advisorBId, async (c) => {
      expect(
        (await c.query(`SELECT id FROM public.staff_invite_tokens WHERE shop_id = $1`, [shopAId])).rows,
      ).toHaveLength(0);
      expect(
        (await c.query(`UPDATE public.staff_invite_tokens SET revoked_at = now() WHERE id = $1`, [inviteId]))
          .rowCount,
      ).toBe(0);
      expect(
        (await c.query(`DELETE FROM public.staff_invite_tokens WHERE id = $1`, [inviteId])).rowCount,
      ).toBe(0);
    });

    await expect(
      withTenantTx(pg.appPool, shopBId, advisorBId, (c) =>
        c.query(
          `INSERT INTO public.staff_invite_tokens (shop_id, user_id, token_hash, expires_at)
           VALUES ($1, $2, $3, now() + interval '72 hours')`,
          [shopAId, techAId, createHash('sha256').update('cross-tenant-invite').digest()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // 4. 22P02-safe bad settings on staff_invite_tokens AND users UPDATE
    for (const badSetting of ['portal_guest', 'not-a-uuid', '', null] as const) {
      const client = await pg.appPool.connect();
      try {
        await client.query('BEGIN');
        if (badSetting === null) {
          await client.query(`SELECT set_config('app.current_shop_id', '', true)`);
          await client.query(`RESET app.current_shop_id`);
          await client.query(`SELECT set_config('app.current_user_id', '', true)`);
          await client.query(`RESET app.current_user_id`);
        } else {
          await client.query(`SELECT set_config('app.current_shop_id', $1, true)`, [badSetting]);
          await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [badSetting]);
        }

        const tokenRead = await client.query(`SELECT id FROM public.staff_invite_tokens`);
        expect(tokenRead.rows).toHaveLength(0);

        const userUpdate = await client.query(
          `UPDATE public.users SET full_name = 'Tampered' WHERE id = $1`,
          [techAId],
        );
        expect(userUpdate.rowCount).toBe(0);

        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }

    // 5. users multi-shop UPDATE RLS: create second shop in Org A (Shop A2), attach techAId (home shop_id = Shop A) to Shop A2,
    //    and confirm: (a) self-service UPDATE in Shop A2 succeeds, (b) Org A OWNER in Shop A2 updates techAId,
    //    and (c) cross-org users.shop_id tampering (setting shop_id = shopBId) fails with 42501!
    const v123 = await seedV123MultiShopDemo(pg.adminPool, pg.seed);
    const shopA2Id = v123.shopA2Id;
    const techRoleId = (
      await pg.adminPool.query<{ id: string }>(`SELECT id FROM public.roles WHERE code = 'TECH'`)
    ).rows[0]!.id;
    await pg.adminPool.query(
      `INSERT INTO public.user_shop_roles (shop_id, user_id, role_id, is_active)
       VALUES ($1, $2, $3, true)
       ON CONFLICT (shop_id, user_id, role_id) DO UPDATE SET is_active = true`,
      [shopA2Id, techAId, techRoleId],
    );

    // Self-service update in active Shop A2 when home users.shop_id is Shop A
    const selfUpdateRes = await withTenantTx(pg.appPool, shopA2Id, techAId, (c) =>
      c.query(`UPDATE public.users SET job_title = 'Master Diag Tech' WHERE id = $1`, [techAId]),
    );
    expect(selfUpdateRes.rowCount).toBe(1);

    // Org OWNER in Shop A2 updates techAId (whose home users.shop_id is Shop A)
    const ownerUpdateRes = await withTenantTx(pg.appPool, shopA2Id, multiShopOwnerId, (c) =>
      c.query(`UPDATE public.users SET phone = '+14155550999' WHERE id = $1`, [techAId]),
    );
    expect(ownerUpdateRes.rowCount).toBe(1);

    // Cross-org shop_id tampering on users fails closed with 42501
    await expect(
      withTenantTx(pg.appPool, shopAId, multiShopOwnerId, (c) =>
        c.query(`UPDATE public.users SET shop_id = $1 WHERE id = $2`, [shopBId, advisorAId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // Non-member in Shop B cannot update Shop A user
    const crossShopUserUpdate = await withTenantTx(pg.appPool, shopBId, advisorBId, (c) =>
      c.query(`UPDATE public.users SET full_name = 'CrossOrg' WHERE id = $1`, [techAId]),
    );
    expect(crossShopUserUpdate.rowCount).toBe(0);

    // Verify Org A integrity intact
    const checkTech = await pg.adminPool.query<{ organization_id: string; job_title: string; phone: string }>(
      `SELECT organization_id, job_title, phone FROM public.users WHERE id = $1`,
      [techAId],
    );
    expect(checkTech.rows[0]).toMatchObject({
      organization_id: orgAId,
      job_title: 'Master Diag Tech',
      phone: '+14155550999',
    });
  });
});
