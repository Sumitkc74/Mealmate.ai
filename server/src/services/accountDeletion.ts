import { User } from '../models/User';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { DeletionRequest, type DeletionRequestDocument } from '../models/DeletionRequest';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { syncRecipesToRag } from './ragSync';
import { logger } from '../config/logger';
import { recordOpsRun, type OpsOutcome } from './opsStatus';

/**
 * The database cleanup shared by the scheduled sweep (see
 * processPendingDeletions): whatever the sweep deletes, it deletes here.
 *
 * Recipes follow the stored choice: delete them, or keep them in the shared
 * library reassigned to the community owner so the library does not lose
 * recipes when someone leaves.
 */
export async function deleteUserAccount(
  userId: string,
  deleteRecipes: boolean
): Promise<void> {
  // Suggestions the user submitted never outlive the account; when their
  // recipes are deleted too, suggestions targeting those recipes go as
  // well (they would point at a recipe that no longer exists).
  const ownRecipeIds = deleteRecipes
    ? (await Recipe.find({ createdBy: userId }).select('_id')).map((r) => r._id)
    : [];
  await Promise.all([
    MealPlan.deleteMany({ user: userId }),
    GroceryList.deleteMany({ user: userId }),
    RecipeSuggestion.deleteMany(
      ownRecipeIds.length > 0
        ? { $or: [{ suggestedBy: userId }, { targetRecipeId: { $in: ownRecipeIds } }] }
        : { suggestedBy: userId }
    ),
    deleteRecipes
      ? Recipe.deleteMany({ createdBy: userId })
      : Recipe.updateMany(
          { createdBy: userId },
          { $set: { createdBy: COMMUNITY_OWNER_ID } }
        ),
    User.findByIdAndDelete(userId),
  ]);
  if (deleteRecipes && ownRecipeIds.length > 0) {
    // Re-sync the RAG index so deleted recipes stop being served from it.
    void syncRecipesToRag();
  }
}

/**
 * The caller's scheduled deletion whose deleteAt has passed and which is
 * not held for admin review — past this point the account must not sign
 * in or recover, even if the sweep has not run yet.
 */
export async function findDueScheduledDeletion(
  userId: string
): Promise<DeletionRequestDocument | null> {
  return DeletionRequest.findOne({
    user: userId,
    status: 'scheduled',
    heldForReview: { $ne: true },
    deleteAt: { $lte: new Date() },
  });
}

/**
 * The caller's live scheduled deletion, if one exists — the shape the
 * /auth/me response surfaces so the client can show the recovery banner,
 * and the shape the recovery endpoint cancels. At most one scheduled
 * deletion exists per user (scheduling while one is live is a 409).
 */
export async function findScheduledDeletion(
  userId: string
): Promise<DeletionRequestDocument | null> {
  return DeletionRequest.findOne({ user: userId, status: 'scheduled' });
}

/**
 * The deletion worker can be paused — a backup restore pauses it while
 * it imports and reconciles, so the sweep cannot delete an account out
 * from under the restore. The 10-minute interval in server.ts keeps
 * firing while paused; processPendingDeletions just returns immediately.
 * Module-level on purpose: the worker is process-wide, not per-request.
 */
let deletionWorkerPaused = false;

export function pauseDeletionWorker(): void {
  deletionWorkerPaused = true;
}

export function resumeDeletionWorker(): void {
  deletionWorkerPaused = false;
}

export function isDeletionWorkerPaused(): boolean {
  return deletionWorkerPaused;
}

/** A claim older than this is stale — its run crashed mid-delete. */
const STALE_CLAIM_MS = 10 * 60 * 1000;

/**
 * Delete every account whose scheduled deletion date has passed. Called by
 * the server's 10-minute interval (see server.ts) and by the admin
 * run-now endpoint. A request whose user is already gone (e.g. deleted
 * directly from the database) is just marked completed. One bad request
 * never blocks the rest.
 *
 * Every run records its outcome for the admin operations page
 * (GET /api/admin/ops-status) — the record never throws, so it cannot
 * break the sweep. A paused run is not a run: it returns immediately
 * without recording, so the last real run stays on the page.
 *
 * Each due request is claimed atomically first (status `scheduled` ->
 * `deleting`, with `claimedAt`): the claim is the point of no return, so
 * a recovery that lands after the claim is ignored — only a cancellation
 * that succeeded before the claim is honored. A claim whose run crashed
 * is reclaimed here when it goes stale (claimedAt older than 10 minutes),
 * so a crashed run cannot strand a request.
 */
export async function processPendingDeletions(): Promise<{
  /** Requests claimed this run (newly due + stale reclaims). */
  checked: number;
  deleted: number;
  /** Newly-due scheduled requests found this run. */
  due: number;
  /** Requests claimed this run (newly due + stale reclaims). */
  claimed: number;
  /** Claimed requests whose delete threw. */
  failed: number;
}> {
  if (deletionWorkerPaused) {
    return { checked: 0, deleted: 0, due: 0, claimed: 0, failed: 0 };
  }
  const now = new Date();
  const claimed: DeletionRequestDocument[] = [];
  // Claim due scheduled requests, one atomic update each: a concurrent
  // cancellation flips the status first, so the claim returns null and
  // the request is skipped. Held requests (restored from a backup,
  // awaiting an admin release) are skipped the same way, in the find
  // and in the atomic update — the hold is the only thing that can
  // stop a due request from being claimed.
  const due = await DeletionRequest.find({
    status: 'scheduled',
    heldForReview: { $ne: true },
    deleteAt: { $lte: now },
  }).select('_id');
  for (const { _id } of due) {
    const doc = await DeletionRequest.findOneAndUpdate(
      { _id, status: 'scheduled', heldForReview: { $ne: true }, deleteAt: { $lte: now } },
      { $set: { status: 'deleting', claimedAt: now } },
      { new: true }
    );
    if (doc) claimed.push(doc);
  }
  // Re-claim stale claims: a run that crashed after claiming left the
  // request in `deleting` with an old claimedAt. Refreshing claimedAt
  // re-runs the claim update, so two sweeps cannot process it twice.
  // Held requests are skipped here too — a restored in-flight request
  // waits for an admin release before the sweep touches it.
  // Also claimable: a `deleting` request with NO claim at all — a
  // restore-held request an admin released. It has no claimedAt, so the
  // stale-claim filter alone stranded it forever.
  const claimable = {
    $or: [
      { claimedAt: { $lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
      { claimedAt: { $exists: false } },
      { claimedAt: null },
    ],
  };
  const stale = await DeletionRequest.find({
    status: 'deleting',
    heldForReview: { $ne: true },
    ...claimable,
  }).select('_id');
  for (const { _id } of stale) {
    const doc = await DeletionRequest.findOneAndUpdate(
      {
        _id,
        status: 'deleting',
        heldForReview: { $ne: true },
        ...claimable,
      },
      { $set: { claimedAt: now } },
      { new: true }
    );
    if (doc) claimed.push(doc);
  }
  let deleted = 0;
  for (const request of claimed) {
    try {
      const user = await User.findById(request.user);
      if (user) {
        await deleteUserAccount(String(user._id), request.deleteRecipes);
      }
      request.status = 'completed';
      await request.save();
      deleted += 1;
    } catch (err) {
      logger.error(
        { err, requestId: String(request._id) },
        'Scheduled account deletion failed'
      );
    }
  }
  const summary = {
    due: due.length,
    claimed: claimed.length,
    deleted,
    failed: claimed.length - deleted,
  };
  const outcome: OpsOutcome =
    summary.failed === 0 ? 'ok' : summary.deleted > 0 ? 'partial' : 'failed';
  await recordOpsRun('deletion-sweep', outcome, summary);
  return { checked: claimed.length, ...summary };
}
