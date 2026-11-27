import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import * as schema from './schema.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OpenMechanicDb = NodePgDatabase<typeof schema>;

/**
 * Creates a PostgreSQL connection pool configured for OpenMechanic.
 */
export function createDbPool(connectionString: string, config?: Omit<PoolConfig, 'connectionString'>): Pool {
  return new Pool({
    connectionString,
    ...config,
  });
}

/**
 * Executes a callback inside an explicit PostgreSQL transaction with
 * transaction-local RLS tenant context (`app.current_shop_id` & `app.current_user_id`).
 * Safe for PgBouncer `pool_mode = transaction`.
 */
export async function withTenantTx<T>(
  pool: Pool,
  shopId: string,
  actorId: string,
  fn: (client: PoolClient, db: OpenMechanicDb) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(shopId)) {
    throw new Error(`withTenantTx requires a valid UUID shopId, received "${shopId}"`);
  }
  if (!actorId || actorId.trim().length === 0) {
    throw new Error('withTenantTx requires a non-empty actorId');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_shop_id', $1, true)", [shopId]);
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [actorId]);

    const db = drizzle(client, { schema });
    const result = await fn(client, db);

    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve original error if rollback fails on broken connection
    }
    throw err;
  } finally {
    client.release();
  }
}
