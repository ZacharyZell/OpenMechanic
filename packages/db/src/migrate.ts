import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool, PoolClient } from 'pg';
import { createDbPool } from './client.js';

const DEFAULT_MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../migrations');

async function syncRuntimeRolePasswords(client: PoolClient): Promise<void> {
  const rolePasswords: Array<{ role: 'om_app' | 'om_portal'; password: string | undefined }> = [
    { role: 'om_app', password: process.env['OM_APP_PASSWORD'] },
    { role: 'om_portal', password: process.env['OM_PORTAL_PASSWORD'] },
  ];

  for (const { role, password } of rolePasswords) {
    if (!password || password.trim().length === 0) {
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query("SELECT set_config('om.sync_role', $1, true)", [role]);
      await client.query("SELECT set_config('om.sync_pw', $1, true)", [password]);
      await client.query(`
        DO $$
        BEGIN
          EXECUTE format(
            'ALTER ROLE %I WITH LOGIN PASSWORD %L',
            current_setting('om.sync_role'),
            current_setting('om.sync_pw')
          );
        END
        $$;
      `);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
}

/**
 * Deterministically runs SQL migrations from `packages/db/migrations` as the
 * migrator/owner role. Uses a PostgreSQL advisory lock to serialize concurrent runners.
 */
export async function runMigrations(
  pool: Pool,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  const client = await pool.connect();
  const appliedNow: string[] = [];

  try {
    await client.query('SELECT pg_advisory_lock(74629183)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS _schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const existingResult = await client.query<{ filename: string }>(
      'SELECT filename FROM _schema_migrations ORDER BY filename ASC',
    );
    const appliedSet = new Set(existingResult.rows.map((r) => r.filename));

    const entries = await readdir(migrationsDir);
    const sqlFiles = entries.filter((f) => f.endsWith('.sql')).sort((a, b) => a.localeCompare(b));

    for (const filename of sqlFiles) {
      if (appliedSet.has(filename)) {
        continue;
      }
      const sql = await readFile(join(migrationsDir, filename), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO _schema_migrations (filename) VALUES ($1)', [filename]);
        await client.query('COMMIT');
        appliedNow.push(filename);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${filename} failed: ${err instanceof Error ? err.message : String(err)}`, {
          cause: err,
        });
      }
    }

    await syncRuntimeRolePasswords(client);

    return appliedNow;
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(74629183)');
    } catch {
      // Ignore unlock failure on closed connection
    }
    client.release();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dbUrl = process.env['MIGRATION_DATABASE_URL'] ?? process.env['DATABASE_URL'];
  if (!dbUrl) {
    console.error('MIGRATION_DATABASE_URL or DATABASE_URL is required');
    process.exit(1);
  }
  const pool = createDbPool(dbUrl);
  runMigrations(pool)
    .then((applied) => {
      console.log(`Applied migrations: ${applied.length === 0 ? 'none (up to date)' : applied.join(', ')}`);
      return pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end();
      process.exit(1);
    });
}
