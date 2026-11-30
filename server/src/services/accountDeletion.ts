import { User, type UserDocument } from '../models/User';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { DeletionRequest, type DeletionRequestDocument } from '../models/DeletionRequest';
import { AbuseUnblock } from '../models/AbuseUnblock';
import { logger } from '../config/logger';
import { DAY_MS, getDeletionSettings } from './deletionSettings';

/**
 * The database cleanup shared by the in-app delete (DELETE /api/auth/me)
 * and the scheduled sweep for locked-out deletion requests. Factoring it
 * out keeps the two paths from drifting apart: whatever one deletes, the
 * other deletes too.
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

/** Live statuses for a deletion request (anything not yet terminal). */
const LIVE_STATUSES = ['pending-confirmation', 'pending-approval', 'scheduled'] as const;

/**
 * Abuse-flag rules for the lost-email deletion flow. The owner flags a
 * request as abuse from the review page; strikes accrue to the requester
 * (the contact email on the request), never to the victim. The threshold
 * and suspension length are policy values the admin edits in the app
 * (see services/deletionSettings) — there is no hardcoded number here.
 */

/**
 * When the admin last forgave a contact email's flags (suspension lifted
 * or contact unblocked), or null when it was never forgiven. Flags raised
 * at or before this time no longer count — see recordAbuseUnblock.
 */
export async function getAbuseUnblockedAt(
  contactEmail: string
): Promise<Date | null> {
  const doc = await AbuseUnblock.findOne({ contactEmail }).lean();
  return doc ? doc.unblockedAt : null;
}

/**
 * Forgive a contact email's flags so far. The flagged requests stay as
 * the audit trail — only the count restarts: countAbuseFlags ignores
 * flags raised at or before this time, so a later new flag starts the
 * count fresh instead of instantly re-blocking (or re-suspending).
 */
export async function recordAbuseUnblock(contactEmail: string): Promise<void> {
  await AbuseUnblock.findOneAndUpdate(
    { contactEmail },
    { $set: { unblockedAt: new Date() } },
    { upsert: true, new: true }
  );
}

/**
 * How many abuse flags a contact email has earned. A flag counts only when
 * the requester is someone other than the victim: if the contact email is
 * the victim's own address, the flag is recorded (the request is still
 * killed) but it earns no strike — otherwise an attacker could get a victim
 * suspended by putting the victim's own address as the contact.
 *
 * A flag also counts only when the contact email is verified: the
 * requester must have proved they control the address by clicking the
 * verification link sent to it. Without that, anyone could get a stranger
 * suspended by naming their address as the contact on abusive requests.
 *
 * Flags raised at or before the admin's latest unblock do not count (see
 * recordAbuseUnblock). A flagged request's updatedAt is the flag time:
 * flagging is terminal for the request — nothing after it changes the
 * status — so updatedAt only moves when the flag is raised.
 */
export async function countAbuseFlags(contactEmail: string): Promise<number> {
  const requester = await User.findOne({ email: contactEmail }).select('_id');
  const query: Record<string, unknown> = {
    contactEmail,
    status: 'flagged',
    contactEmailVerified: true,
  };
  if (requester) query.user = { $ne: requester._id };
  const unblockedAt = await getAbuseUnblockedAt(contactEmail);
  if (unblockedAt) query.updatedAt = { $gt: unblockedAt };
  return DeletionRequest.countDocuments(query);
}

/**
 * How many deletion requests a contact email has submitted before, not
 * counting the request named by `excludeRequestId` (so a request never
 * counts itself). Unlike flags, this counts every request — including
 * ones that were approved, declined, or cancelled — so the owner can see
 * whether this requester has asked before at all.
 */
export async function countRequestsByContact(
  contactEmail: string,
  excludeRequestId?: string
): Promise<number> {
  const query: Record<string, unknown> = { contactEmail };
  if (excludeRequestId) query._id = { $ne: excludeRequestId };
  return DeletionRequest.countDocuments(query);
}

/**
 * After a flag, suspend the requester's own account once they hit the
 * threshold. The suspension lasts the configured suspension length and
 * lifts itself; bumping tokenVersion kills any live sessions at the same
 * time. Returns true when an account was suspended. No account exists for
 * an unregistered contact email — that email is blocked from new requests
 * instead (see isContactBlockedFromRequests).
 */
export async function suspendRequesterForAbuse(
  contactEmail: string
): Promise<boolean> {
  const settings = await getDeletionSettings();
  const flags = await countAbuseFlags(contactEmail);
  if (flags < settings.flagThreshold) return false;
  const requester = await User.findOne({ email: contactEmail });
  if (!requester) return false;
  requester.suspendedUntil = new Date(Date.now() + settings.suspensionDays * DAY_MS);
  requester.tokenVersion = (requester.tokenVersion ?? 0) + 1;
  await requester.save();
  logger.info(
    { email: contactEmail, flags },
    'Account suspended for abuse-flagged deletion requests'
  );
  return true;
}

/**
 * Whether a contact email may submit a new deletion request. Blocked when
 * the email belongs to a currently suspended account, or when it is not a
 * registered account at all and has already hit the flag threshold (there
 * is no account to suspend, so the email itself is the block). A blocked
 * request still gets the generic "request received" answer — the block is
 * never revealed.
 */
export async function isContactBlockedFromRequests(
  contactEmail: string
): Promise<boolean> {
  const requester = await User.findOne({ email: contactEmail }).select(
    '+suspendedUntil'
  );
  if (requester) {
    return (
      !!requester.suspendedUntil && requester.suspendedUntil.getTime() > Date.now()
    );
  }
  const settings = await getDeletionSettings();
  return (await countAbuseFlags(contactEmail)) >= settings.flagThreshold;
}

/** One suspended account, as the admin list shows it. */
export interface SuspendedUserSummary {
  id: string;
  email: string;
  name: string;
  suspendedUntil: Date;
  /** Live abuse-flag count (post-unblock — see countAbuseFlags). */
  flagCount: number;
}

/**
 * Accounts currently suspended, soonest to lift first. Active only:
 * a suspension that already auto-lifted needs no admin action, so it is
 * not listed.
 */
export async function listSuspendedUsers(): Promise<SuspendedUserSummary[]> {
  const users = await User.find({ suspendedUntil: { $gt: new Date() } })
    .select('+suspendedUntil')
    .lean();
  const out: SuspendedUserSummary[] = [];
  for (const u of users) {
    out.push({
      id: String(u._id),
      email: u.email,
      name: u.name,
      suspendedUntil: u.suspendedUntil as Date,
      flagCount: await countAbuseFlags(u.email),
    });
  }
  return out.sort(
    (a, b) => a.suspendedUntil.getTime() - b.suspendedUntil.getTime()
  );
}

/** One blocked unregistered contact, as the admin list shows it. */
export interface BlockedContactSummary {
  contactEmail: string;
  /** Live abuse-flag count (post-unblock — see countAbuseFlags). */
  flagCount: number;
}

/**
 * Unregistered contact emails blocked from new deletion requests: their
 * live flag count has hit the threshold and there is no account to
 * suspend. Registered accounts are excluded — their case shows up under
 * suspended users instead (or nowhere, if the suspension already lifted).
 */
export async function listBlockedContacts(): Promise<BlockedContactSummary[]> {
  const settings = await getDeletionSettings();
  const emails = await DeletionRequest.distinct('contactEmail', {
    status: 'flagged',
  });
  const blocked: BlockedContactSummary[] = [];
  for (const contactEmail of emails) {
    const registered = await User.findOne({ email: contactEmail }).select('_id');
    if (registered) continue;
    const flagCount = await countAbuseFlags(contactEmail);
    if (flagCount >= settings.flagThreshold) {
      blocked.push({ contactEmail, flagCount });
    }
  }
  return blocked.sort((a, b) => b.flagCount - a.flagCount);
}

/**
 * Lift a suspension: clear suspendedUntil and forgive the strikes so far
 * (recordAbuseUnblock). Forgiving is what makes the lift meaningful for
 * the case it exists for — flags raised by mistake: without it, the
 * account would sit one flag away from an instant re-suspension. The
 * flagged requests stay as the audit trail; only the count restarts.
 *
 * No tokenVersion bump: the suspension already bumped it when it was
 * applied, killing the live sessions, and sign-in was blocked while
 * suspended — so no new tokens exist that would need killing. The user
 * signs in fresh and gets a token with the current version.
 */
export async function liftSuspension(user: UserDocument): Promise<void> {
  user.suspendedUntil = undefined;
  await user.save();
  await recordAbuseUnblock(user.email);
}

/**
 * A sign-in cancels any live deletion request for that user: the user is
 * back, so the scheduled deletion (and any unconfirmed or unapproved
 * request) is moot. The in-app Privacy page is the way to delete instead.
 *
 * `includeScheduled` decides whether a `scheduled` (already approved)
 * deletion is cancelled too. Sign-in is the owner themselves, so it
 * cancels everything (true). A new public request must never displace an
 * approved deletion (false): an unverified submission cancelling a
 * scheduled deletion would let anyone undo an approved deletion.
 *
 * A `deleting` request is never cancelled here: the sweep has already
 * claimed it, and the claim is the point of no return — only a
 * cancellation that succeeded before the claim is honored.
 */
export async function cancelPendingDeletionsForUser(
  userId: string,
  options: { includeScheduled?: boolean } = {}
): Promise<void> {
  const { includeScheduled = true } = options;
  const statuses = includeScheduled
    ? LIVE_STATUSES
    : (['pending-confirmation', 'pending-approval'] as const);
  await DeletionRequest.updateMany(
    { user: userId, status: { $in: statuses } },
    { $set: { status: 'cancelled' } }
  );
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
 * already gone (e.g. deleted via the Privacy page) is just marked
 * completed. One bad request never blocks the rest.
 *
 * Each due request is claimed atomically first (status `scheduled` ->
 * `deleting`, with `claimedAt`): the claim is the point of no return, so
 * a sign-in cancellation that lands after the claim is ignored — only a
 * cancellation that succeeded before the claim is honored. A claim whose
 * run crashed is reclaimed here when it goes stale (claimedAt older than
 * 10 minutes), so a crashed run cannot strand a request.
 */
export async function processPendingDeletions(): Promise<{
  checked: number;
  deleted: number;
}> {
  if (deletionWorkerPaused) return { checked: 0, deleted: 0 };
  const now = new Date();
  const claimed: DeletionRequestDocument[] = [];
  // Claim due scheduled requests, one atomic update each: a concurrent
  // cancellation (sign-in) flips the status first, so the claim returns
  // null and the request is skipped.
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
