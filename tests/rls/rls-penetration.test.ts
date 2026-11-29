import { randomUUID } from 'node:crypto';
import { withTenantTx } from '@openmechanic/db';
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

    // om_app DELETE revoked on protected financial/audit/movement tables
    for (const tbl of ['audit_logs', 'authorization_events', 'invoices', 'ro_revisions', 'credit_memos', 'payments', 'refunds', 'inventory_movements']) {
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
    ]) {
      await expect(pg.portalPool.query(`SELECT count(*) FROM ${tbl}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
