import { LinkCheckReport, LINK_CHECK_REPORT_KEY } from '../models/LinkCheckReport';
import { OpsRunReport, type OpsJobKey, type OpsOutcome } from '../models/OpsRunReport';
import { ReverifyRunReport, REVERIFY_RUN_REPORT_KEY } from '../models/ReverifyRunReport';
import { logger } from '../config/logger';

export type { OpsJobKey, OpsOutcome };

/** One run's counts, as recorded by the job itself. */
export interface OpsRunCounts {
  synced?: number;
  skipped?: number;
  failed?: number;
  legacyChecked?: number;
  repaired?: number;
  normalizeChecked?: number;
  normalized?: number;
  stillBroken?: number;
  due?: number;
  claimed?: number;
  deleted?: number;
}

export interface RagSyncLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
  synced: number;
  skipped: number;
  failed: number;
}

export interface ImageRepairLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
  legacyChecked: number;
  repaired: number;
  skipped: number;
  normalizeChecked: number;
  normalized: number;
  stillBroken: number;
}

export interface DeletionSweepLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
  due: number;
  claimed: number;
  deleted: number;
  failed: number;
}

/** A pointer row: the job already has its own status page, so the ops view links there. */
export interface OpsPointerLastRun {
  /** ISO date string. */
  ranAt: string;
  outcome: OpsOutcome;
}

export interface OpsStatus {
  ragSync: { lastRun: RagSyncLastRun | null };
  imageRepair: { lastRun: ImageRepairLastRun | null };
  deletionSweep: { lastRun: DeletionSweepLastRun | null };
  linkCheck: { lastRun: OpsPointerLastRun | null; href: '/admin/link-health' };
  reverify: { lastRun: OpsPointerLastRun | null; href: '/admin/recipe-review' };
}

/**
 * Record the outcome of a background-job run in its singleton report,
 * so the admin operations page can show it. Called by the job itself,
 * so boot runs, interval runs, mutation-triggered runs, and manual
 * run-now triggers all land here. Never throws: a failed record must
 * never fail the run.
 */
export async function recordOpsRun(
  key: OpsJobKey,
  outcome: OpsOutcome,
  counts: OpsRunCounts
): Promise<void> {
  try {
    try {
      await OpsRunReport.findOneAndUpdate(
        { key },
        { $set: { lastRanAt: new Date(), outcome, ...counts } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (err) {
      if ((err as { code?: unknown })?.code !== 11000) throw err;
      await OpsRunReport.updateOne(
        { key },
        { $set: { lastRanAt: new Date(), outcome, ...counts } }
      );
    }
  } catch (err) {
    logger.error({ err, key }, 'Ops run record failed');
  }
}

/** One image-repair pass's counts (only its own pass's fields). */
export interface ImageRepairPassCounts {
  legacyChecked?: number;
  repaired?: number;
  skipped?: number;
  normalizeChecked?: number;
  normalized?: number;
  stillBroken?: number;
}

/**
 * Record one image-repair pass. The two passes run at different times
 * at boot (legacy repair before listen, normalize after), so each pass
 * merges its counts into the stored row and keeps the other pass's
 * latest counts. Outcome: 'failed' when the pass itself threw;
 * 'partial' while any bare Pollinations URL still does not load;
 * otherwise 'ok'. Never throws.
 */
export async function recordImageRepairRun(
  partial: ImageRepairPassCounts,
  passFailed: boolean
): Promise<void> {
  try {
    const prev = await OpsRunReport.findOne({ key: 'image-repair' }).lean();
    const merged = {
      legacyChecked: partial.legacyChecked ?? prev?.legacyChecked ?? 0,
      repaired: partial.repaired ?? prev?.repaired ?? 0,
      skipped: partial.skipped ?? prev?.skipped ?? 0,
      normalizeChecked: partial.normalizeChecked ?? prev?.normalizeChecked ?? 0,
      normalized: partial.normalized ?? prev?.normalized ?? 0,
      stillBroken: partial.stillBroken ?? prev?.stillBroken ?? 0,
    };
    const outcome: OpsOutcome = passFailed ? 'failed' : merged.stillBroken > 0 ? 'partial' : 'ok';
    await recordOpsRun('image-repair', outcome, merged);
  } catch (err) {
    logger.error({ err }, 'Image repair run record failed');
  }
}

export async function getRagSyncLastRun(): Promise<RagSyncLastRun | null> {
  const doc = await OpsRunReport.findOne({ key: 'rag-sync' }).lean();
  if (!doc?.lastRanAt) return null;
  return {
    ranAt: doc.lastRanAt.toISOString(),
    outcome: doc.outcome,
    synced: doc.synced,
    skipped: doc.skipped,
    failed: doc.failed,
  };
}

export async function getImageRepairLastRun(): Promise<ImageRepairLastRun | null> {
  const doc = await OpsRunReport.findOne({ key: 'image-repair' }).lean();
  if (!doc?.lastRanAt) return null;
  return {
    ranAt: doc.lastRanAt.toISOString(),
    outcome: doc.outcome,
    legacyChecked: doc.legacyChecked,
    repaired: doc.repaired,
    skipped: doc.skipped,
    normalizeChecked: doc.normalizeChecked,
    normalized: doc.normalized,
    stillBroken: doc.stillBroken,
  };
}

export async function getDeletionSweepLastRun(): Promise<DeletionSweepLastRun | null> {
  const doc = await OpsRunReport.findOne({ key: 'deletion-sweep' }).lean();
  if (!doc?.lastRanAt) return null;
  return {
    ranAt: doc.lastRanAt.toISOString(),
    outcome: doc.outcome,
    due: doc.due,
    claimed: doc.claimed,
    deleted: doc.deleted,
    failed: doc.failed,
  };
}

/**
 * Admin visibility into the background jobs: the last recorded run of
 * each job (or null before any run). Link check and re-verify already
 * have their own reports and pages, so the ops view only carries their
 * last-run time + outcome and a link — the full data stays on their
 * own pages.
 */
export async function getOpsStatus(): Promise<OpsStatus> {
  const [ragSync, imageRepair, deletionSweep, linkCheck, reverify] = await Promise.all([
    getRagSyncLastRun(),
    getImageRepairLastRun(),
    getDeletionSweepLastRun(),
    LinkCheckReport.findOne({ key: LINK_CHECK_REPORT_KEY }).lean(),
    ReverifyRunReport.findOne({ key: REVERIFY_RUN_REPORT_KEY }).lean(),
  ]);
  return {
    ragSync: { lastRun: ragSync },
    imageRepair: { lastRun: imageRepair },
    deletionSweep: { lastRun: deletionSweep },
    linkCheck: {
      lastRun:
        linkCheck?.lastCheckedAt != null
          ? {
              ranAt: linkCheck.lastCheckedAt.toISOString(),
              outcome: (linkCheck.items ?? []).some((i) => !i.ok) ? 'partial' : 'ok',
            }
          : null,
      href: '/admin/link-health',
    },
    reverify: {
      lastRun:
        reverify?.lastRanAt != null
          ? {
              ranAt: reverify.lastRanAt.toISOString(),
              outcome: reverify.failed > 0 ? 'partial' : 'ok',
            }
          : null,
      href: '/admin/recipe-review',
    },
  };
}
