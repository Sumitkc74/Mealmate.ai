/**
 * Syncs all MongoDB recipes into the AI service's RAG index.
 * Called on server startup and after any recipe create/update/delete.
 * The sync is a full replace (incremental: false), not an upsert:
 * an upsert-only sync never removes deleted recipes from the index,
 * so they kept being served until a manual full reindex. An empty
 * library syncs as an empty set for the same reason — deleting the
 * last recipe must clear the index too.
 * Every run records its outcome for the admin operations page
 * (GET /api/admin/ops-status) — the record never throws, so it cannot
 * break the sync itself.
 */
import { Recipe, RECIPE_VISIBLE_FILTER } from '../models/Recipe';
import { ragIndex } from './aiClient';
import { logger } from '../config/logger';
import { getRagSyncLastRun, recordOpsRun, type OpsOutcome } from './opsStatus';

/** The outcome of one RAG sync run, as recorded for the ops status. */
export interface RagSyncSummary {
  outcome: OpsOutcome;
  /** Recipes indexed into the AI service's index. */
  synced: number;
  /** 1 when the run skipped (empty library), else 0. */
  skipped: number;
  /** 1 when every retry failed, else 0. */
  failed: number;
}

async function attemptSync(retries = 5, delayMs = 5000): Promise<RagSyncSummary> {
  for (let i = 0; i < retries; i++) {
    try {
      const recipes = await Recipe.find({ ...RECIPE_VISIBLE_FILTER }).lean();
      const payload = recipes.map((r) => ({
        id: String(r._id),
        title: r.title,
        cuisine: r.cuisine ?? '',
        ingredients: r.ingredients.map((ing) => ing.name),
        tags: r.tags ?? [],
        instructions: r.instructions ?? [],
      }));
      const result = await ragIndex(payload, false);
      // The AI service reports index failures as HTTP 200 with
      // success: false (RAG unavailable, count mismatch, recommender
      // corpus failure). That is a failed sync, not a completed one:
      // throw so the retry loop and ops failure recording engage
      // instead of recording green while deleted recipes stay indexed.
      if (!result.success) {
        throw new Error(
          `AI service reported RAG sync failure (indexed ${result.indexed} of ${payload.length})`
        );
      }
      logger.info({ indexed: result.indexed }, 'rag_sync_complete');
      return { outcome: 'ok', synced: result.indexed, skipped: 0, failed: 0 };
    } catch (err) {
      const isLast = i === retries - 1;
      if (isLast) {
        logger.error({ err }, 'rag_sync_failed after retries');
        return { outcome: 'failed', synced: 0, skipped: 0, failed: 1 };
      } else {
        logger.warn(`rag_sync attempt ${i + 1} failed, retrying in ${delayMs}ms...`);
        await new Promise((res) => setTimeout(res, delayMs));
      }
    }
  }
  // Unreachable with retries >= 1; keeps the return type total.
  return { outcome: 'failed', synced: 0, skipped: 0, failed: 1 };
}

async function runSyncOnce(): Promise<RagSyncSummary> {
  const summary = await attemptSync();
  await recordOpsRun('rag-sync', summary.outcome, {
    synced: summary.synced,
    skipped: summary.skipped,
    failed: summary.failed,
  });
  return summary;
}

/**
 * Single coordinator for every sync trigger (mutation, manual run-now,
 * startup, failed-sync retry). Each run full-replaces the index from a
 * snapshot taken at its start, so overlapping runs could publish out of
 * order: a run that read before a deletion but landed after a newer run
 * put the deleted recipe back and recorded success, leaving nothing to
 * self-heal. Runs therefore never overlap. A request that arrives while
 * a run is in flight is coalesced into one follow-up run with a fresh
 * snapshot (further requests during the same run share that follow-up),
 * and every waiting caller resolves with the final run's summary, which
 * is also what the ops record reflects.
 */
let syncRunning = false;
let syncPending = false;
let syncWaiters: Array<(summary: RagSyncSummary) => void> = [];

export function syncRecipesToRag(): Promise<RagSyncSummary> {
  return new Promise((resolve) => {
    syncWaiters.push(resolve);
    if (syncRunning) {
      syncPending = true;
    } else {
      void drainSyncQueue();
    }
  });
}

async function drainSyncQueue(): Promise<void> {
  syncRunning = true;
  try {
    let summary: RagSyncSummary;
    do {
      syncPending = false;
      try {
        summary = await runSyncOnce();
      } catch (err) {
        // attemptSync and recordOpsRun are not expected to throw; if one
        // ever does, waiting callers still get a failed summary instead
        // of hanging, and the coordinator is left usable.
        logger.error({ err }, 'rag_sync coordinator run threw');
        summary = { outcome: 'failed', synced: 0, skipped: 0, failed: 1 };
      }
    } while (syncPending);
    const waiters = syncWaiters;
    syncWaiters = [];
    for (const resolve of waiters) resolve(summary);
  } finally {
    syncRunning = false;
  }
}

/** How often a failed RAG sync is retried until it catches up. */
export const RAG_SYNC_RETRY_INTERVAL_MS = 10 * 60 * 1000;

let retryInFlight = false;

/**
 * Retry a failed RAG sync until the index catches up. A sync's own
 * retry loop is finite (~25s–5min), so an AI-service outage longer
 * than that used to leave the index stale — deleted recipes included —
 * until the next mutation, manual run-now, or restart. The failure is
 * already recorded durably in the ops report, so this periodic check
 * (wired in server.ts) simply re-runs the sync while the last recorded
 * outcome is 'failed'. Returns the retry's summary, or null when no
 * retry was due or one is already running (overlap guard: a retry can
 * take minutes when the AI service hangs, longer than the interval;
 * the coordinator above serializes it against every other trigger).
 */
export async function retryFailedRagSync(): Promise<RagSyncSummary | null> {
  if (retryInFlight) return null;
  retryInFlight = true;
  try {
    const lastRun = await getRagSyncLastRun();
    if (lastRun?.outcome !== 'failed') return null;
    logger.info('Retrying failed RAG sync');
    return await syncRecipesToRag();
  } finally {
    retryInFlight = false;
  }
}
