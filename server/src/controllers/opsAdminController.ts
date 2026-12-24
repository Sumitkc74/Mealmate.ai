import { asyncHandler } from '../utils/asyncHandler';
import { getMetricsSummary } from '../middleware/metrics';
import { getAiMonitoring } from '../services/aiMonitoring';
import { AppError } from '../utils/AppError';
import { syncRecipesToRag } from '../services/ragSync';
import {
  processPendingDeletions,
  isDeletionWorkerPaused,
} from '../services/accountDeletion';
import {
  getOpsStatus,
  getRagSyncLastRun,
  getDeletionSweepLastRun,
  type OpsOutcome,
} from '../services/opsStatus';

/**
 * Admin operations status (audit item #5): the last recorded run of
 * every background job — RAG sync, image repair, deletion sweep, link
 * check, re-verify. Before any run a job's lastRun is null and the
 * page says it has never run. Link check and re-verify only carry
 * their last-run time + outcome here, with a link to their own pages.
 */
export const getOpsStatusHandler = asyncHandler(async (_req, res) => {
  const status = await getOpsStatus();
  res.json({ success: true, status });
});

/**
 * Run the RAG sync now (admin only). Awaits the run and returns the
 * summary it just recorded — the same summary the status shows. A cold
 * AI service makes the run retry for ~25s; the client refetches the
 * status after the call settles, so a timeout still lands on the
 * recorded run.
 */
export const runRagSyncHandler = asyncHandler(async (_req, res) => {
  const result = await syncRecipesToRag();
  const recorded = await getRagSyncLastRun();
  res.json({
    success: true,
    summary: recorded ?? {
      ranAt: new Date().toISOString(),
      outcome: result.outcome,
      synced: result.synced,
      skipped: result.skipped,
      failed: result.failed,
    },
  });
});

/**
 * Run the deletion sweep now (admin only). Safe to trigger by hand:
 * the sweep's atomic claim means a manual run and the 10-minute
 * interval run cannot process the same request twice. Refused with
 * 409 while the worker is paused for a backup restore.
 */
export const runDeletionSweepHandler = asyncHandler(async (_req, res) => {
  if (isDeletionWorkerPaused()) {
    throw new AppError(
      'Scheduled deletions are paused while a backup is being restored. Please try again when the restore finishes.',
      409
    );
  }
  const result = await processPendingDeletions();
  const recorded = await getDeletionSweepLastRun();
  const outcome: OpsOutcome =
    result.failed === 0 ? 'ok' : result.deleted > 0 ? 'partial' : 'failed';
  res.json({
    success: true,
    summary: recorded ?? {
      ranAt: new Date().toISOString(),
      outcome,
      due: result.due,
      claimed: result.claimed,
      deleted: result.deleted,
      failed: result.failed,
    },
  });
});

/**
 * Monitoring summary (admin only): request counts by status class and
 * slowest routes from the in-process Prometheus registry, for the
 * operations page, plus the AI-service monitoring summary
 * (availability/latency/failures, see services/aiMonitoring).
 * Raw /metrics stays non-production only.
 */
export const getMetricsSummaryHandler = asyncHandler(async (_req, res) => {
  const [metrics, ai] = await Promise.all([getMetricsSummary(), getAiMonitoring()]);
  res.json({ success: true, metrics, ai });
});
