import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDbPool, runMigrations, seedTwoShops, type SeedResult } from '@openmechanic/db';
import type { Pool } from 'pg';

export interface EphemeralPgCluster {
  dataDir: string;
  port: number;
  adminPool: Pool;
  appPool: Pool;
  portalPool: Pool;
  seed: SeedResult;
  cleanup: () => Promise<void>;
}

function resolvePgBin(binary: string): string {
  const homebrewPath = `/opt/homebrew/bin/${binary}`;
  if (existsSync(homebrewPath)) {
    return homebrewPath;
  }
  return binary;
}

async function getEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate ephemeral TCP port')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

/**
 * Boots an isolated local PostgreSQL 17 cluster in a temp directory, runs
 * `packages/db` migrations and the 2-shop seed, and exposes pools for
 * `postgres` (migrator/owner), `om_app` (`max: 1` simulating PgBouncer
 * connection reuse), and `om_portal`.
 */
export async function startEphemeralPg17(): Promise<EphemeralPgCluster> {
  const dataDir = mkdtempSync(join(tmpdir(), 'om-pg17-rls-'));
  const port = await getEphemeralPort();
  const initdbBin = resolvePgBin('initdb');
  const pgCtlBin = resolvePgBin('pg_ctl');
  const logFile = join(dataDir, 'postgres.log');

  try {
    execFileSync(initdbBin, ['-D', dataDir, '-U', 'postgres', '--auth=trust', '--encoding=UTF8', '--locale=C'], {
      stdio: 'pipe',
    });

    execFileSync(
      pgCtlBin,
      [
        '-D',
        dataDir,
        '-l',
        logFile,
        '-w',
        '-t',
        '20',
        '-o',
        `-p ${port} -k ${dataDir} -h 127.0.0.1 -F`,
        'start',
      ],
      { stdio: 'pipe' },
    );
  } catch (err) {
    rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }

  const adminConnStr = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  const appConnStr = `postgresql://om_app:om_app_local_dev@127.0.0.1:${port}/postgres`;
  const portalConnStr = `postgresql://om_portal:om_portal_local_dev@127.0.0.1:${port}/postgres`;

  const adminPool = createDbPool(adminConnStr, { max: 4 });
  await runMigrations(adminPool);
  const seed = await seedTwoShops(adminPool);
  await adminPool.query('ANALYZE');

  // max: 1 intentionally simulates PgBouncer transaction-mode single-backend connection reuse
  const appPool = createDbPool(appConnStr, { max: 1 });
  const portalPool = createDbPool(portalConnStr, { max: 2 });

  let cleanedUp = false;
  const cleanup = async (): Promise<void> => {
    if (cleanedUp) return;
    cleanedUp = true;
    await Promise.allSettled([appPool.end(), portalPool.end(), adminPool.end()]);
    try {
      execFileSync(pgCtlBin, ['-D', dataDir, '-m', 'immediate', '-w', '-t', '10', 'stop'], {
        stdio: 'pipe',
      });
    } catch {
      // Ignore stop errors if already exited
    }
    rmSync(dataDir, { recursive: true, force: true });
  };

  return {
    dataDir,
    port,
    adminPool,
    appPool,
    portalPool,
    seed,
    cleanup,
  };
}
