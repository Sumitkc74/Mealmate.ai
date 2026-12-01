import { Recipe } from '../models/Recipe';
import {
  ReverifyRunReport,
  REVERIFY_RUN_REPORT_KEY,
} from '../models/ReverifyRunReport';
import { logger } from '../config/logger';

/** One recipe still waiting for its AI check. */
export interface ReverifyPendingItem {
  id: string;
  title: string;
  slug: string;
  /** ISO date string. */
  createdAt: string;
}

/** The outcome of the most recent re-verify run. */
export interface ReverifyLastRun {
  /** ISO date string. */
  ranAt: string;
  checked: number;
  cleared: number;
  stillPending: number;
  failed: number;
}

export interface ReverifyStatus {
  /** Total recipes waiting for their AI check (the list is capped). */
  pendingCount: number;
  pending: ReverifyPendingItem[];
  /** Null before any run has been recorded. */
  lastRun: ReverifyLastRun | null;
}

/** Outcome of one re-verify run, as returned by reverifyPendingRecipes. */
export interface ReverifyRunSummary {
  checked: number;
  cleared: number;
  stillPending: number;
  failed: number;
}

/**
 * Record the outcome of a re-verify run in the singleton report, so
 * the admin status page can show it. Called by reverifyPendingRecipes
 * itself, so the manual trigger and the 10-minute interval run both
 * land here. Never throws: a failed record must never fail the run.
 */
export async function recordReverifyRun(
  summary: ReverifyRunSummary
): Promise<void> {
  try {
    await ReverifyRunReport.findOneAndUpdate(
      { key: REVERIFY_RUN_REPORT_KEY },
      { $set: { lastRanAt: new Date(), ...summary } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  } catch (err) {
    logger.error({ err }, 'Re-verify run record failed');
  }
}

/**
 * Admin visibility into the re-verify job: recipes whose AI check is
 * still outstanding (aiReviewPending), newest first, capped at 100,
 * plus the last recorded run (or null before any run).
 */
export async function getReverifyStatus(): Promise<ReverifyStatus> {
  const [pending, pendingCount, report] = await Promise.all([
    Recipe.find({ aiReviewPending: true })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
    Recipe.countDocuments({ aiReviewPending: true }),
    ReverifyRunReport.findOne({ key: REVERIFY_RUN_REPORT_KEY }).lean(),
  ]);
  return {
    pendingCount,
    pending: pending.map((r) => ({
      id: String(r._id),
      title: r.title,
      slug: r.slug,
      createdAt: r.createdAt.toISOString(),
    })),
    lastRun:
      report?.lastRanAt != null
        ? {
            ranAt: report.lastRanAt.toISOString(),
            checked: report.checked,
            cleared: report.cleared,
            stillPending: report.stillPending,
            failed: report.failed,
          }
        : null,
  };
}
