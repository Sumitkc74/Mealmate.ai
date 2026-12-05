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
import { Recipe } from '../models/Recipe';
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
      const recipes = await Recipe.find({}).lean();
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

export async function syncRecipesToRag(): Promise<RagSyncSummary> {
  const summary = await attemptSync();
  await recordOpsRun('rag-sync', summary.outcome, {
    synced: summary.synced,
    skipped: summary.skipped,
    failed: summary.failed,
  });
  return summary;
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
 * take minutes when the AI service hangs, longer than the interval).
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
