import mongoose, { type ClientSession } from 'mongoose';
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
/**
 * Returns true when recipes were deleted inside a caller-owned
 * transaction: the caller must then re-sync the RAG index AFTER its
 * transaction commits (syncing earlier reads the pre-commit snapshot
 * and re-indexes the deleted recipes). When this starts its own
 * transaction it syncs itself after commit and returns false.
 */
export async function deleteUserAccount(
  userId: string,
  deleteRecipes: boolean,
  existingSession?: ClientSession
): Promise<boolean> {
  // All cleanup writes commit together or not at all: a partial
  // cleanup (user gone, related records left) must never be the
  // outcome. Sequential, not Promise.all — operations inside one
  // transaction cannot run in parallel. A caller that already holds
  // a transaction (admin early-delete, which also completes the
  // deletion request) passes its session so everything commits as
  // one unit; otherwise this starts its own.
  let ownRecipeIds: unknown[] = [];
  const cleanup = async (session: ClientSession): Promise<void> => {
    // Suggestions the user submitted never outlive the account; when
    // their recipes are deleted too, suggestions targeting those
    // recipes go as well (they would point at a recipe that no
    // longer exists).
    ownRecipeIds = deleteRecipes
      ? (await Recipe.find({ createdBy: userId }).select('_id').session(session)).map(
          (r) => r._id
        )
      : [];
    await MealPlan.deleteMany({ user: userId }, { session });
    await GroceryList.deleteMany({ user: userId }, { session });
    await RecipeSuggestion.deleteMany(
      ownRecipeIds.length > 0
        ? { $or: [{ suggestedBy: userId }, { targetRecipeId: { $in: ownRecipeIds } }] }
        : { suggestedBy: userId },
      { session }
    );
    if (deleteRecipes) {
      await Recipe.deleteMany({ createdBy: userId }, { session });
    } else {
      await Recipe.updateMany(
        { createdBy: userId },
        { $set: { createdBy: COMMUNITY_OWNER_ID } },
        { session }
      );
    }
    await User.findByIdAndDelete(userId, { session });
  };
  if (existingSession) {
    await cleanup(existingSession);
  } else {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => cleanup(session));
    } finally {
      await session.endSession();
    }
  }
  const ragSyncNeeded = deleteRecipes && ownRecipeIds.length > 0;
  if (ragSyncNeeded && !existingSession) {
    // Own transaction has committed: re-sync the RAG index so deleted
    // recipes stop being served from it. With a caller-owned session
    // the transaction is still open — the caller syncs after commit.
    void syncRecipesToRag();
    return false;
  }
  return ragSyncNeeded;
}


/**
 * Admins who will still be admins after every active deletion request
 * runs: role `admin`, not the excluded account, and with no live
 * (`scheduled`/`deleting`, held or not) deletion request of their own.
 * Scheduling leaves roles intact, so a plain admin count lets two
 * admins schedule deletion in succession and the sweep then deletes
 * both. Every guard that can remove an admin — scheduling, the sweep,
 * admin delete, demotion — counts survivors this way instead.
 */
export async function countSurvivingAdmins(
  excludeUserId?: string,
  session?: ClientSession
): Promise<number> {
  const admins = await User.find({ role: 'admin' })
    .select('_id')
    .session(session ?? null);
  const adminIds = admins.map((a) => String(a._id));
  if (adminIds.length === 0) return 0;
  const active = await DeletionRequest.find({
    user: { $in: adminIds },
    status: { $in: ['scheduled', 'deleting'] },
  })
    .select('user')
    .session(session ?? null);
  const leaving = new Set(active.map((r) => String(r.user)));
  return adminIds.filter(
    (id) => id !== excludeUserId && !leaving.has(id)
  ).length;
}

/**
 * Serialize admin removals (demotion, admin delete) through one shared
 * guard document. The survivor check and the role/delete write used to
 * be separate operations: with two admins, simultaneous mutual
 * demotions could each count one survivor before either write landed
 * and leave zero admins. Every removal transaction $incs this single
 * document first, then recounts and writes inside the same
 * transaction — concurrent removals write-conflict on the guard, so
 * `withTransaction` retries the loser, which recounts against the
 * winner's committed state and is refused if it would leave no admin.
 * The fixed string _id needs no unique index: there is exactly one
 * guard document by construction.
 */
export async function bumpAdminInvariantGuard(
  session: ClientSession
): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Database is not connected');
  await db.collection('adminguards').updateOne(
    { _id: 'admin-invariant' as unknown as mongoose.Types.ObjectId },
    {
      $inc: { counter: 1 },
      $setOnInsert: { key: 'admin-invariant' },
    },
    { upsert: true, session }
  );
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
 * run-now endpoint. Cleanup runs by user ID even when the user record
 * is already gone (e.g. an earlier partial cleanup or a direct
 * database delete): every cleanup operation is idempotent by user ID,
 * so related records are never stranded by a missing user. One bad request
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
  /** Claimed requests held because deletion would leave no admin. */
  held: number;
}> {
  if (deletionWorkerPaused) {
    return { checked: 0, deleted: 0, due: 0, claimed: 0, failed: 0, held: 0 };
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
  let held = 0;
  for (const request of claimed) {
    // Last-admin recheck at execution: scheduling guards can be raced
    // or bypassed by restored/imported requests, so the sweep itself
    // must never delete the final surviving admin. Hold the request
    // for admin review instead (status back to `scheduled`); releasing
    // it re-runs this check, so it only proceeds once another admin
    // exists who is not also leaving.
    const target = await User.findById(request.user).select('role');
    if (
      target?.role === 'admin' &&
      (await countSurvivingAdmins(String(request.user))) === 0
    ) {
      request.status = 'scheduled';
      request.heldForReview = true;
      request.claimedAt = undefined;
      await request.save();
      held += 1;
      logger.warn(
        { requestId: String(request._id) },
        'Held scheduled deletion: deleting would leave no admin'
      );
      continue;
    }
    try {
      await deleteUserAccount(String(request.user), request.deleteRecipes);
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
    held,
    failed: claimed.length - deleted - held,
  };
  const outcome: OpsOutcome =
    summary.failed === 0 ? 'ok' : summary.deleted > 0 ? 'partial' : 'failed';
  await recordOpsRun('deletion-sweep', outcome, summary);
  return { checked: claimed.length, ...summary };
}
