import mongoose, { type ClientSession } from 'mongoose';
import { User } from '../models/User';
import { MealPlan, MEAL_PLAN_SLOTS, normalizeSlotIds } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { DeletionRequest, type DeletionRequestDocument } from '../models/DeletionRequest';
import { RecipeSuggestion } from '../models/RecipeSuggestion';
import { AccountTombstone } from '../models/AccountTombstone';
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
      ? (await Recipe.find({ createdBy: userId }).select('_id').session(session)).map((r) => r._id)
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
      if (ownRecipeIds.length > 0) {
        // No dangling refs in OTHER users' data: their meal-plan
        // slot boxes clear, grocery sources keep the title snapshot
        // but lose the recipe id, and favorites drop the ids — the
        // same cleanup as deleting one recipe, bulked, in this
        // transaction. (Cooking history keeps its title snapshot: it
        // is a historical record, not a live reference.)
        // Load-mutate-save per affected plan: slot boxes are arrays
        // now, but a legacy plan may still store a single ObjectId,
        // where $pull errors and $unset would drop the whole box.
        // Hydration wraps singles, filtering preserves the other
        // items, and the save persists the array shape.
        const ownIds = new Set(ownRecipeIds.map(String));
        const affectedPlans = await MealPlan.find({
          $or: MEAL_PLAN_SLOTS.map((slot) => ({
            [`days.${slot}`]: { $in: ownRecipeIds },
          })),
        }).session(session);
        for (const plan of affectedPlans) {
          for (const day of plan.days) {
            for (const slot of MEAL_PLAN_SLOTS) {
              day[slot] = normalizeSlotIds(day[slot]).filter((id) => !ownIds.has(String(id)));
            }
          }
          plan.markModified('days');
          await plan.save({ session });
        }
        await GroceryList.updateMany(
          { 'items.sources.recipe': { $in: ownRecipeIds } },
          {
            $unset: { 'items.$[].sources.$[src].recipe': '' },
            $inc: { __v: 1 },
          },
          {
            arrayFilters: [{ 'src.recipe': { $in: ownRecipeIds } }],
            session,
          }
        );
        await User.updateMany(
          { favoriteRecipes: { $in: ownRecipeIds } },
          { $pull: { favoriteRecipes: { $in: ownRecipeIds } } },
          { session }
        );
      }
      await Recipe.deleteMany({ createdBy: userId }, { session });
    } else {
      await Recipe.updateMany(
        { createdBy: userId },
        { $set: { createdBy: COMMUNITY_OWNER_ID } },
        { session }
      );
    }
    await User.findByIdAndDelete(userId, { session });
    // Tombstone in the SAME transaction, for every deletion path
    // (sweep, admin delete, account already gone): a backup taken
    // before this deletion still holds the user and their data, and
    // restoring it must not resurrect the account. Restore applies
    // tombstones before importing user data. $setOnInsert keeps the
    // first deletion's record if cleanup ever runs twice.
    await AccountTombstone.updateOne(
      { _id: userId },
      {
        $setOnInsert: {
          user: userId,
          deleteRecipes,
          deletedAt: new Date(),
        },
      },
      { upsert: true, session }
    );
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
  return adminIds.filter((id) => id !== excludeUserId && !leaving.has(id)).length;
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
/**
 * Whether this deployment can run multi-document transactions (replica
 * set or mongos). Production Atlas is a replica set; a standalone dev
 * mongod is not. Guard-serialized paths use this to fall back to their
 * atomic single-document checks on standalone instead of failing
 * outright — the fallback is weaker (no cross-document serialization)
 * and only ever taken where transactions cannot run at all.
 */
export async function supportsTransactions(): Promise<boolean> {
  const db = mongoose.connection.db;
  if (!db) return false;
  try {
    const hello = await db.admin().command({ hello: 1 });
    return Boolean(hello.setName) || hello.msg === 'isdbgrid';
  } catch {
    return false;
  }
}

export async function bumpAdminInvariantGuard(session: ClientSession): Promise<void> {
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
// Refcounted: concurrent restores each pause, and the worker only
// resumes when every pauser has resumed — one restore finishing must
// not unpause the sweep under another restore still importing.
let deletionWorkerPauseDepth = 0;
// Deletions the sweep has already started (past the pause recheck,
// inside deleteUserAccount). Pausing waits for these so a restore
// never imports while a deletion transaction is mid-flight.
let inFlightDeletions = 0;
let inFlightWaiters: Array<() => void> = [];

/**
 * Pause the sweep. The depth increments synchronously (a sweep that
 * checks from this moment on stops before its next claim/deletion);
 * the returned promise resolves once deletions already in flight have
 * finished, so callers that must not overlap a deletion (restore)
 * await it. Callers that only need the flag may ignore the promise.
 */
export function pauseDeletionWorker(): Promise<void> {
  deletionWorkerPauseDepth += 1;
  if (inFlightDeletions === 0) return Promise.resolve();
  return new Promise((resolve) => inFlightWaiters.push(resolve));
}

export function resumeDeletionWorker(): void {
  deletionWorkerPauseDepth = Math.max(0, deletionWorkerPauseDepth - 1);
}

export function isDeletionWorkerPaused(): boolean {
  return deletionWorkerPauseDepth > 0;
}

function beginInFlightDeletion(): void {
  inFlightDeletions += 1;
}

function endInFlightDeletion(): void {
  inFlightDeletions -= 1;
  if (inFlightDeletions === 0) {
    const waiters = inFlightWaiters;
    inFlightWaiters = [];
    for (const resolve of waiters) resolve();
  }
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
  if (isDeletionWorkerPaused()) {
    return { checked: 0, deleted: 0, due: 0, claimed: 0, failed: 0, held: 0 };
  }
  const now = new Date();
  const claimed: DeletionRequestDocument[] = [];
  // Claim due scheduled requests, one atomic update each: a concurrent
  // cancellation flips the status first, so the claim returns null and
  // the request is skipped. Held requests (restored from a backup,
  // awaiting an admin release) are skipped the same way, in the find
  // and in the atomic update — the hold is the only thing that can
  // stop a due request from being claimed. The pause flag is rechecked
  // before every claim: a restore pausing mid-run stops this sweep
  // from claiming anything further.
  const due = await DeletionRequest.find({
    status: 'scheduled',
    heldForReview: { $ne: true },
    deleteAt: { $lte: now },
  }).select('_id');
  for (const { _id } of due) {
    if (isDeletionWorkerPaused()) break;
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
  const stale = isDeletionWorkerPaused()
    ? []
    : await DeletionRequest.find({
        status: 'deleting',
        heldForReview: { $ne: true },
        ...claimable,
      }).select('_id');
  for (const { _id } of stale) {
    if (isDeletionWorkerPaused()) break;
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
  // Claimed but deliberately not processed this run (paused, or held
  // after claiming): not failures, and their claims are released so
  // the next run (or an admin) can act without waiting out staleness.
  let deferred = 0;
  const releaseClaim = async (request: DeletionRequestDocument): Promise<void> => {
    // Only ever release OUR claim (claimedAt match). If a restore held
    // the request meanwhile, keep it 'deleting' + held but clear the
    // claim so the admin cancel path (held + unclaimed) can act;
    // otherwise hand it back to 'scheduled' for the next sweep.
    const heldNow = await DeletionRequest.findOneAndUpdate(
      {
        _id: request._id,
        status: 'deleting',
        claimedAt: request.claimedAt,
        heldForReview: true,
      },
      { $unset: { claimedAt: '' } },
      { new: true }
    );
    if (!heldNow) {
      await DeletionRequest.findOneAndUpdate(
        {
          _id: request._id,
          status: 'deleting',
          claimedAt: request.claimedAt,
          heldForReview: { $ne: true },
        },
        { $set: { status: 'scheduled' }, $unset: { claimedAt: '' } },
        { new: true }
      );
    }
  };
  for (const request of claimed) {
    // Pause recheck before EACH deletion: a restore that pauses after
    // this run claimed its batch stops the remaining deletions, not
    // just the next run. Remaining claims are released, not stranded.
    if (isDeletionWorkerPaused()) {
      await releaseClaim(request);
      deferred += 1;
      continue;
    }
    // Held/claim recheck, atomically: refresh our claim only if the
    // request is still ours and still unheld. A restore that held it
    // after claiming (or another sweep that took it over) makes this
    // match nothing, and the deletion does not proceed.
    const rechecked = await DeletionRequest.findOneAndUpdate(
      {
        _id: request._id,
        status: 'deleting',
        claimedAt: request.claimedAt,
        heldForReview: { $ne: true },
      },
      { $set: { claimedAt: new Date() } },
      { new: true }
    );
    if (!rechecked) {
      await releaseClaim(request);
      deferred += 1;
      continue;
    }
    request.claimedAt = rechecked.claimedAt;
    // Final pause recheck immediately before the destructive step.
    if (isDeletionWorkerPaused()) {
      await releaseClaim(request);
      deferred += 1;
      continue;
    }
    // Last-admin recheck at execution, UNDER the shared admin guard:
    // scheduling guards can be raced or bypassed by restored/imported
    // requests, so the sweep itself must never delete the final
    // surviving admin. The recount, the hold-or-delete decision, the
    // cleanup, and completing the request all run in one transaction
    // that bumps the guard first — the same serialization demotion,
    // admin delete, promotion, scheduling, and restore use — so a
    // concurrent demotion of the other admin cannot slip between the
    // recount and the delete: one side write-conflicts, retries, and
    // recounts against the committed state. Hold the request for
    // admin review instead of deleting (status back to `scheduled`);
    // releasing it re-runs this check, so it only proceeds once
    // another admin exists who is not also leaving. Standalone
    // mongod (dev only) cannot transact: there the recount and the
    // delete fall back to separate steps, as before.
    beginInFlightDeletion();
    try {
      let outcome: 'deleted' | 'held' | 'deferred' = 'deferred';
      let ragSyncNeeded = false;
      const holdRequest = async (session?: ClientSession): Promise<boolean> => {
        const heldDoc = await DeletionRequest.findOneAndUpdate(
          {
            _id: request._id,
            status: 'deleting',
            claimedAt: request.claimedAt,
          },
          {
            $set: { status: 'scheduled', heldForReview: true },
            $unset: { claimedAt: '' },
          },
          { new: true, session }
        );
        return Boolean(heldDoc);
      };
      if (await supportsTransactions()) {
        const session = await mongoose.startSession();
        try {
          await session.withTransaction(async () => {
            outcome = 'deferred';
            ragSyncNeeded = false;
            await bumpAdminInvariantGuard(session);
            // Our claim must still be ours and unheld inside the
            // guard: a restore that held it (or another sweep that
            // took it over) after the recheck above stops this.
            const current = await DeletionRequest.findById(request._id)
              .select('status claimedAt heldForReview')
              .session(session);
            if (
              !current ||
              current.status !== 'deleting' ||
              current.heldForReview ||
              current.claimedAt?.getTime() !== request.claimedAt?.getTime()
            ) {
              return;
            }
            const target = await User.findById(request.user).select('role').session(session);
            if (
              target?.role === 'admin' &&
              (await countSurvivingAdmins(String(request.user), session)) === 0
            ) {
              outcome = (await holdRequest(session)) ? 'held' : 'deferred';
              return;
            }
            ragSyncNeeded = await deleteUserAccount(
              String(request.user),
              request.deleteRecipes,
              session
            );
            await DeletionRequest.updateOne(
              {
                _id: request._id,
                status: 'deleting',
                claimedAt: request.claimedAt,
              },
              { $set: { status: 'completed' }, $unset: { claimedAt: '' } },
              { session }
            );
            outcome = 'deleted';
          });
        } finally {
          await session.endSession();
        }
        // After commit only (see deleteUserAccount).
        if (ragSyncNeeded) void syncRecipesToRag();
      } else {
        const target = await User.findById(request.user).select('role');
        if (target?.role === 'admin' && (await countSurvivingAdmins(String(request.user))) === 0) {
          outcome = (await holdRequest()) ? 'held' : 'deferred';
        } else {
          await deleteUserAccount(String(request.user), request.deleteRecipes);
          await DeletionRequest.updateOne(
            {
              _id: request._id,
              status: 'deleting',
              claimedAt: request.claimedAt,
            },
            { $set: { status: 'completed' }, $unset: { claimedAt: '' } }
          );
          outcome = 'deleted';
        }
      }
      if (outcome === 'deleted') {
        deleted += 1;
      } else if (outcome === 'held') {
        held += 1;
        logger.warn(
          { requestId: String(request._id) },
          'Held scheduled deletion: deleting would leave no admin'
        );
      } else {
        await releaseClaim(request);
        deferred += 1;
      }
    } catch (err) {
      logger.error({ err, requestId: String(request._id) }, 'Scheduled account deletion failed');
    } finally {
      endInFlightDeletion();
    }
  }
  const summary = {
    due: due.length,
    claimed: claimed.length,
    deleted,
    held,
    failed: claimed.length - deleted - held - deferred,
  };
  const outcome: OpsOutcome =
    summary.failed === 0 ? 'ok' : summary.deleted > 0 ? 'partial' : 'failed';
  await recordOpsRun('deletion-sweep', outcome, summary);
  return { checked: claimed.length, ...summary };
}
