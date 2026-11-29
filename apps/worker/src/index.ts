import { pathToFileURL } from 'node:url';
import { createDbPool } from '@openmechanic/db';
import type { Pool } from 'pg';
import {
  DEFAULT_COA_MAPPING,
  buildDailyClearingAccountingBatch,
  formatBigIntCents,
  runDailyAccountingBatchJob,
} from './jobs/accounting-batch.js';
import {
  FsmGuardrailError,
  InMemoryTenantFsmChunkStore,
  assertShopOwnedFsmSource,
  chunkFsmText,
  extractFsmPlainText,
  indexShopFsmDocument,
  searchShopFsmSnippets,
  tokenizeFsmText,
} from './jobs/fsm-indexer.js';
import {
  DEFAULT_NHTSA_ODI_TSB_URL,
  NhtsaSyncError,
  assertAllowedNhtsaFeedUrl,
  parseNhtsaTsbStream,
  syncNhtsaRecallsAndTsbs,
  syncNhtsaTsbs,
  syncNhtsaTsbsToDatabase,
  upsertNhtsaRecallsBatch,
  upsertNhtsaTsbBatch,
} from './jobs/nhtsa-tsb-sync.js';
import {
  runDueNhtsaSyncSchedules,
  type NhtsaScheduledRunOutcome,
  type RunDueNhtsaSchedulesResult,
} from './jobs/nhtsa-scheduler.js';
import {
  scanShopRetentionFollowups,
  type RetentionScanResult,
} from './jobs/retention-scanner.js';
import {
  dispatchDeferredQuietHoursDeliveries,
  dispatchShopCampaignOrRules,
  evaluateRecipientComplianceGate,
  isWithinShopQuietHours,
  reconcileCampaignCounters,
  runShopAutomationSweep,
  type AutomationSweepResult,
  type CampaignDeliverySendRequest,
  type CampaignDeliverySendResponse,
  type CampaignDispatchContext,
  type CampaignDispatchResult,
  type DeferredDrainResult,
  type QuietHoursCheckResult,
  type RecipientComplianceCustomer,
  type RecipientComplianceGateDecision,
  type RecipientComplianceGateInput,
} from './jobs/campaign-dispatcher.js';

export {
  DEFAULT_COA_MAPPING,
  DEFAULT_NHTSA_ODI_TSB_URL,
  FsmGuardrailError,
  InMemoryTenantFsmChunkStore,
  NhtsaSyncError,
  assertAllowedNhtsaFeedUrl,
  assertShopOwnedFsmSource,
  buildDailyClearingAccountingBatch,
  chunkFsmText,
  dispatchDeferredQuietHoursDeliveries,
  dispatchShopCampaignOrRules,
  evaluateRecipientComplianceGate,
  extractFsmPlainText,
  formatBigIntCents,
  indexShopFsmDocument,
  isWithinShopQuietHours,
  parseNhtsaTsbStream,
  reconcileCampaignCounters,
  runDailyAccountingBatchJob,
  runDueNhtsaSyncSchedules,
  runShopAutomationSweep,
  scanShopRetentionFollowups,
  searchShopFsmSnippets,
  syncNhtsaRecallsAndTsbs,
  syncNhtsaTsbs,
  syncNhtsaTsbsToDatabase,
  tokenizeFsmText,
  upsertNhtsaRecallsBatch,
  upsertNhtsaTsbBatch,
  type AutomationSweepResult,
  type CampaignDeliverySendRequest,
  type CampaignDeliverySendResponse,
  type CampaignDispatchContext,
  type CampaignDispatchResult,
  type DeferredDrainResult,
  type NhtsaScheduledRunOutcome,
  type QuietHoursCheckResult,
  type RecipientComplianceCustomer,
  type RecipientComplianceGateDecision,
  type RecipientComplianceGateInput,
  type RetentionScanResult,
  type RunDueNhtsaSchedulesResult,
};

export interface WorkerRuntimeConfig {
  databaseUrl: string;
  nhtsaOdiTsbUrl: string;
  pollIntervalMs: number;
}

export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerRuntimeConfig {
  return {
    databaseUrl:
      env.DATABASE_URL ??
      'postgres://om_app:om_app_dev@127.0.0.1:5432/openmechanic',
    nhtsaOdiTsbUrl: env.NHTSA_ODI_TSB_URL ?? DEFAULT_NHTSA_ODI_TSB_URL,
    pollIntervalMs: Number.parseInt(env.WORKER_POLL_INTERVAL_MS ?? '60000', 10) || 60_000,
  };
}

export interface WorkerRuntime {
  config: WorkerRuntimeConfig;
  pool: Pool;
  chunkStore: InMemoryTenantFsmChunkStore;
  close: () => Promise<void>;
}

export function createWorkerRuntime(
  env: Record<string, string | undefined> = process.env,
): WorkerRuntime {
  const config = loadWorkerConfig(env);
  const pool = createDbPool(config.databaseUrl);
  const chunkStore = new InMemoryTenantFsmChunkStore();
  return {
    config,
    pool,
    chunkStore,
    close: async () => {
      await pool.end();
    },
  };
}

export async function tickWorkerOnce(
  runtime: WorkerRuntime,
  options: { now?: Date; fetchFn?: typeof fetch } = {},
): Promise<RunDueNhtsaSchedulesResult> {
  return runDueNhtsaSyncSchedules(runtime.pool, options);
}

export function startWorkerLoop(
  runtime: WorkerRuntime,
  options: { fetchFn?: typeof fetch; onError?: (err: unknown) => void } = {},
): () => void {
  const intervalMs = Math.max(5_000, runtime.config.pollIntervalMs);
  let running = false;

  const runTick = async () => {
    if (running) return;
    running = true;
    try {
      await tickWorkerOnce(runtime, { fetchFn: options.fetchFn });
    } catch (err) {
      options.onError?.(err);
    } finally {
      running = false;
    }
  };

  void runTick();
  const handle = setInterval(() => void runTick(), intervalMs);
  return () => clearInterval(handle);
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  const runtime = createWorkerRuntime();
  const stopLoop = startWorkerLoop(runtime, {
    onError: (err) => {
      console.error(JSON.stringify({ level: 'error', msg: err instanceof Error ? err.message : String(err) }));
    },
  });
  console.log(
    JSON.stringify({
      service: '@openmechanic/worker',
      license: 'AGPL-3.0-only',
      status: 'ready',
      pollIntervalMs: runtime.config.pollIntervalMs,
    }),
  );

  const shutdown = async () => {
    stopLoop();
    await runtime.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
