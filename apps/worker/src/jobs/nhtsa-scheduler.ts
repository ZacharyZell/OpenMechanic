import type { Pool, PoolClient } from 'pg';
import {
  DEFAULT_NHTSA_ODI_TSB_URL,
  NhtsaSyncError,
  assertAllowedNhtsaFeedUrl,
  syncNhtsaTsbsToDatabase,
  type NhtsaTsbSyncOptions,
} from './nhtsa-tsb-sync.js';

export interface NhtsaScheduledRunOutcome {
  schedule_id: string;
  shop_id: string | null;
  feed_url: string;
  status: 'SUCCEEDED' | 'FAILED';
  upserted_count: number;
  error_message: string | null;
}

export interface RunDueNhtsaSchedulesResult {
  schedules_checked: number;
  succeeded_count: number;
  failed_count: number;
  outcomes: NhtsaScheduledRunOutcome[];
}

/**
 * Claims due enabled NHTSA ODI sync schedules (`FOR UPDATE SKIP LOCKED`), validates
 * every feed_url against https://static.nhtsa.gov/odi/ffdd/, runs the streaming sync
 * (`redirect: 'manual'`), and always advances next_run_at so failures cannot tight-loop.
 */
export async function runDueNhtsaSyncSchedules(
  poolOrClient: Pool | PoolClient,
  options: {
    now?: Date;
    fetchFn?: typeof fetch;
    maxRecords?: number;
    limit?: number;
  } = {},
): Promise<RunDueNhtsaSchedulesResult> {
  const isPool =
    'connect' in poolOrClient && typeof (poolOrClient as Pool).connect === 'function';
  const client: PoolClient = isPool
    ? await (poolOrClient as Pool).connect()
    : (poolOrClient as PoolClient);

  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(25, Math.trunc(options.limit ?? 5)));
  const outcomes: NhtsaScheduledRunOutcome[] = [];

  try {
    if (isPool) {
      await client.query('BEGIN');
    }

    const dueRes = await client.query<{
      id: string;
      shop_id: string | null;
      feed_url: string;
      interval_minutes: number;
    }>(
      `SELECT id, shop_id, feed_url, interval_minutes
       FROM public.nhtsa_sync_schedules
       WHERE is_enabled = true
         AND next_run_at <= $1::timestamptz
       ORDER BY next_run_at ASC
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      [now.toISOString(), limit],
    );

    let succeededCount = 0;
    let failedCount = 0;

    for (const sched of dueRes.rows) {
      const feedUrl = sched.feed_url || DEFAULT_NHTSA_ODI_TSB_URL;
      const nextRunIso = new Date(
        now.getTime() + Math.max(60, sched.interval_minutes) * 60_000,
      ).toISOString();

      let syncRunId: string | null = null;
      let status: 'SUCCEEDED' | 'FAILED' = 'FAILED';
      let upsertedCount = 0;
      let errorMessage: string | null = null;

      try {
        assertAllowedNhtsaFeedUrl(feedUrl);
        const syncOpts: NhtsaTsbSyncOptions & {
          shopId?: string | null;
          triggeredByUserId?: string | null;
        } = {
          feedUrl,
          shopId: sched.shop_id,
          triggeredByUserId: null,
          maxRecords: options.maxRecords ?? 5000,
          fetchFn: options.fetchFn,
        };
        const result = await syncNhtsaTsbsToDatabase(client, syncOpts);
        syncRunId = result.syncRun.id;
        upsertedCount = result.upsertedCount;
        status = 'SUCCEEDED';
        succeededCount += 1;
      } catch (err) {
        failedCount += 1;
        errorMessage =
          err instanceof NhtsaSyncError
            ? `${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : 'Scheduled NHTSA sync failed';
      }

      await client.query(
        `UPDATE public.nhtsa_sync_schedules
         SET last_run_at = $1::timestamptz,
             next_run_at = $2::timestamptz,
             last_sync_run_id = COALESCE($3::uuid, last_sync_run_id),
             last_status = $4,
             last_error = $5,
             updated_at = now()
         WHERE id = $6`,
        [now.toISOString(), nextRunIso, syncRunId, status, errorMessage, sched.id],
      );

      outcomes.push({
        schedule_id: sched.id,
        shop_id: sched.shop_id,
        feed_url: feedUrl,
        status,
        upserted_count: upsertedCount,
        error_message: errorMessage,
      });
    }

    if (isPool) {
      await client.query('COMMIT');
    }

    return {
      schedules_checked: dueRes.rows.length,
      succeeded_count: succeededCount,
      failed_count: failedCount,
      outcomes,
    };
  } catch (err) {
    if (isPool) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}
