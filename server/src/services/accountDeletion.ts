import { User } from '../models/User';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { DeletionRequest, type DeletionRequestDocument } from '../models/DeletionRequest';
import { logger } from '../config/logger';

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
  await Promise.all([
    MealPlan.deleteMany({ user: userId }),
    GroceryList.deleteMany({ user: userId }),
    deleteRecipes
      ? Recipe.deleteMany({ createdBy: userId })
      : Recipe.updateMany(
          { createdBy: userId },
          { $set: { createdBy: COMMUNITY_OWNER_ID } }
        ),
    User.findByIdAndDelete(userId),
  ]);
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
 * the server's 10-minute interval (see server.ts). A request whose user is
 * already gone (e.g. deleted directly from the database) is just marked
 * completed. One bad request never blocks the rest.
 *
 * Each due request is claimed atomically first (status `scheduled` ->
 * `deleting`, with `claimedAt`): the claim is the point of no return, so
 * a recovery that lands after the claim is ignored — only a cancellation
 * that succeeded before the claim is honored. A claim whose run crashed
 * is reclaimed here when it goes stale (claimedAt older than 10 minutes),
 * so a crashed run cannot strand a request.
 */
export async function processPendingDeletions(): Promise<{
  checked: number;
  deleted: number;
}> {
  if (deletionWorkerPaused) return { checked: 0, deleted: 0 };
  const now = new Date();
  const claimed: DeletionRequestDocument[] = [];
  // Claim due scheduled requests, one atomic update each: a concurrent
  // cancellation flips the status first, so the claim returns null and
  // the request is skipped.
  const due = await DeletionRequest.find({
    status: 'scheduled',
    deleteAt: { $lte: now },
  }).select('_id');
  for (const { _id } of due) {
    const doc = await DeletionRequest.findOneAndUpdate(
      { _id, status: 'scheduled', deleteAt: { $lte: now } },
      { $set: { status: 'deleting', claimedAt: now } },
      { new: true }
    );
    if (doc) claimed.push(doc);
  }
  // Re-claim stale claims: a run that crashed after claiming left the
  // request in `deleting` with an old claimedAt. Refreshing claimedAt
  // re-runs the claim update, so two sweeps cannot process it twice.
  const stale = await DeletionRequest.find({
    status: 'deleting',
    claimedAt: { $lt: new Date(now.getTime() - STALE_CLAIM_MS) },
  }).select('_id');
  for (const { _id } of stale) {
    const doc = await DeletionRequest.findOneAndUpdate(
      {
        _id,
        status: 'deleting',
        claimedAt: { $lt: new Date(now.getTime() - STALE_CLAIM_MS) },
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
  return { checked: claimed.length, deleted };
}
