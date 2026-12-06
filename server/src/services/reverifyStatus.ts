import { Recipe } from '../models/Recipe';
import { ReverifyRunReport, REVERIFY_RUN_REPORT_KEY } from '../models/ReverifyRunReport';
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
export async function recordReverifyRun(summary: ReverifyRunSummary): Promise<void> {
  try {
    try {
      await ReverifyRunReport.findOneAndUpdate(
        { key: REVERIFY_RUN_REPORT_KEY },
        { $set: { lastRanAt: new Date(), ...summary } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (err) {
      if ((err as { code?: unknown })?.code !== 11000) throw err;
      await ReverifyRunReport.updateOne(
        { key: REVERIFY_RUN_REPORT_KEY },
        { $set: { lastRanAt: new Date(), ...summary } }
      );
    }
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
    Recipe.find({ aiReviewPending: true }).sort({ createdAt: -1 }).limit(100).lean(),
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

/**
 * Persisted run claim: exactly one holder (manual trigger, interval,
 * or another instance) runs re-verify at a time. Claim is conditional
 * on no live claim; the upsert losing to an active claim surfaces as
 * duplicate-key and returns null. Expires so a crashed holder cannot
 * wedge the job forever.
 */
export async function claimReverifyRun(token: string, ttlMs = 30 * 60 * 1000): Promise<boolean> {
  const now = new Date();
  try {
    const doc = await ReverifyRunReport.findOneAndUpdate(
      {
        key: REVERIFY_RUN_REPORT_KEY,
        $or: [
          { claimToken: { $exists: false } },
          { claimToken: null },
          { claimExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          claimToken: token,
          claimedAt: now,
          claimExpiresAt: new Date(now.getTime() + ttlMs),
        },
        $setOnInsert: { key: REVERIFY_RUN_REPORT_KEY },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return doc?.claimToken === token;
  } catch (err) {
    if ((err as { code?: unknown })?.code === 11000) return false;
    throw err;
  }
}

export async function releaseReverifyRun(token: string): Promise<void> {
  try {
    await ReverifyRunReport.updateOne(
      { key: REVERIFY_RUN_REPORT_KEY, claimToken: token },
      { $unset: { claimToken: '', claimedAt: '', claimExpiresAt: '' } }
    );
  } catch (err) {
    logger.error({ err }, 'Re-verify claim release failed');
  }
}
