import { User } from '../models/User';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe, COMMUNITY_OWNER_ID } from '../models/Recipe';
import { DeletionRequest } from '../models/DeletionRequest';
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
 * How many abuse flags a contact email has earned. A flag counts only when
 * the requester is someone other than the victim: if the contact email is
 * the victim's own address, the flag is recorded (the request is still
 * killed) but it earns no strike — otherwise an attacker could get a victim
 * suspended by putting the victim's own address as the contact.
 */
export async function countAbuseFlags(contactEmail: string): Promise<number> {
  const requester = await User.findOne({ email: contactEmail }).select('_id');
  const query: Record<string, unknown> = {
    contactEmail,
    status: 'flagged',
  };
  if (requester) query.user = { $ne: requester._id };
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

/**
 * A sign-in cancels any live deletion request for that user: the user is
 * back, so the scheduled deletion (and any unconfirmed or unapproved
 * request) is moot. The in-app Privacy page is the way to delete instead.
 */
export async function cancelPendingDeletionsForUser(userId: string): Promise<void> {
  await DeletionRequest.updateMany(
    { user: userId, status: { $in: LIVE_STATUSES } },
    { $set: { status: 'cancelled' } }
  );
}

/**
 * Delete every account whose scheduled deletion date has passed. Called by
 * the server's 10-minute interval (see server.ts). A request whose user is
 * already gone (e.g. deleted via the Privacy page) is just marked
 * completed. One bad request never blocks the rest.
 */
export async function processPendingDeletions(): Promise<{
  checked: number;
  deleted: number;
}> {
  const due = await DeletionRequest.find({
    status: 'scheduled',
    deleteAt: { $lte: new Date() },
  });
  let deleted = 0;
  for (const request of due) {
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
  return { checked: due.length, deleted };
}
