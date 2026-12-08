import type { Pool } from 'pg';
import { createDbPool, withTenantTx, type OpenMechanicDb } from '@openmechanic/db';
import type { PoolClient } from 'pg';
import type { ApiConfig } from './config.js';
import type { MediaStore } from './media-store.js';
import type { ShopEventBus } from './events.js';

export interface AppContext {
  config: ApiConfig;
  appPool: Pool;
  portalPool: Pool;
  mediaStore: MediaStore;
  events: ShopEventBus;
  qboFetchFn: typeof fetch;
  geminiFetchFn: typeof fetch;
}

export function createPools(config: ApiConfig): { appPool: Pool; portalPool: Pool } {
  return {
    appPool: createDbPool(config.databaseUrl, { max: 20 }),
    portalPool: createDbPool(config.portalDatabaseUrl, { max: 10 }),
  };
}

export function runTenantTx<T>(
  ctx: AppContext,
  shopId: string,
  actorId: string,
  fn: (client: PoolClient, db: OpenMechanicDb) => Promise<T>,
): Promise<T> {
  return withTenantTx(ctx.appPool, shopId, actorId, fn);
}
