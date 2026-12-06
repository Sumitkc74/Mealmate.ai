import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { User, type UserDocument } from '../models/User';
import { Recipe } from '../models/Recipe';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { DeletionRequest } from '../models/DeletionRequest';
import {
  bumpAdminInvariantGuard,
  countSurvivingAdmins,
  deleteUserAccount,
  findScheduledDeletion,
} from './accountDeletion';
import { syncRecipesToRag } from './ragSync';
import { AppError } from '../utils/AppError';
import {
  getLoginSecuritySettings,
  unexpiredFailedLoginAttempts,
} from './loginSecuritySettings';
import {
  frontendBaseUrl,
  isMailConfigured,
  sendPasswordResetEmail,
} from './mailer';

/** One user, as the admin list shows it. */
export interface AdminUserSummary {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'admin';
  /** ISO date string. */
  createdAt: string;
  /** ISO date string, null when the user has never signed in. */
  lastSignInAt: string | null;
  /** True while the login lockout is still in force. */
  locked: boolean;
  failedLoginAttempts: number;
}

/** One user with ownership counts and any scheduled deletion. */
export interface AdminUserDetail extends AdminUserSummary {
  recipeCount: number;
  mealPlanCount: number;
  groceryListCount: number;
  /** Null when no deletion is scheduled for this account. */
  scheduledDeletion: { deleteAt: string; heldForReview: boolean } | null;
}

/** How long an admin-sent password-reset link stays valid — the same
 * 1 hour as the forgot-password flow it reuses. */
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

function isLocked(user: Pick<UserDocument, 'lockUntil'>): boolean {
  return !!user.lockUntil && user.lockUntil.getTime() > Date.now();
}

function toSummary(
  user: UserDocument,
  lockDurationMinutes?: number
): AdminUserSummary {
  // Show only unexpired attempts when the window is known; legacy
  // counts without timestamps keep showing until the next login seeds
  // and decays them.
  const attemptTimes = user.failedLoginAttemptTimes ?? [];
  const failedLoginAttempts =
    lockDurationMinutes !== undefined && attemptTimes.length > 0
      ? unexpiredFailedLoginAttempts(attemptTimes, lockDurationMinutes).length
      : (user.failedLoginAttempts ?? 0);
  return {
    id: String(user._id),
    email: user.email,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
    lastSignInAt: user.lastSignInAt ? user.lastSignInAt.toISOString() : null,
    locked: isLocked(user),
    failedLoginAttempts,
  };
}

/** Escape user input before it becomes a regex (the search box is free text). */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * All users, newest first, capped at 100. There are only a handful in
 * practice, so a plain list (no cursor) is enough; the cap is a guard
 * against an unbounded response. With `search`, matches email or name
 * (case-insensitive substring).
 */
export async function listAdminUsers(
  search?: string
): Promise<AdminUserSummary[]> {
  const q = search?.trim();
  const filter = q
    ? {
        $or: [
          { email: { $regex: escapeRegExp(q), $options: 'i' } },
          { name: { $regex: escapeRegExp(q), $options: 'i' } },
        ],
      }
    : {};
  const [{ lockDurationMinutes }, users] = await Promise.all([
    getLoginSecuritySettings(),
    User.find(filter)
      .select('+failedLoginAttempts +failedLoginAttemptTimes +lockUntil')
      .sort({ createdAt: -1 })
      .limit(100),
  ]);
  return users.map((user) => toSummary(user, lockDurationMinutes));
}

/** One user with ownership counts and any scheduled deletion. Null when unknown. */
export async function getAdminUserDetail(
  id: string
): Promise<AdminUserDetail | null> {
  const user = await User.findById(id).select('+failedLoginAttempts +failedLoginAttemptTimes +lockUntil');
  if (!user) return null;
  const { lockDurationMinutes } = await getLoginSecuritySettings();
  const [recipeCount, mealPlanCount, groceryListCount, scheduled] =
    await Promise.all([
      Recipe.countDocuments({ createdBy: user._id }),
      MealPlan.countDocuments({ user: user._id }),
      GroceryList.countDocuments({ user: user._id }),
      findScheduledDeletion(String(user._id)),
    ]);
  return {
    ...toSummary(user, lockDurationMinutes),
    recipeCount,
    mealPlanCount,
    groceryListCount,
    scheduledDeletion: scheduled?.deleteAt
      ? {
          deleteAt: scheduled.deleteAt.toISOString(),
          heldForReview: scheduled.heldForReview ?? false,
        }
      : null,
  };
}

/** The target user, or a 404. Shared by every action below. */
async function requireTarget(id: string): Promise<UserDocument> {
  const user = await User.findById(id).select('+failedLoginAttempts +failedLoginAttemptTimes +lockUntil');
  if (!user) throw AppError.notFound('No user with that id.');
  return user;
}


/**
 * Delete a user (admin only). Reuses the shared cleanup: meal plans and
 * grocery lists go. Recipes follow the user's own stored deletion
 * choice when they had scheduled a deletion (deleteRecipes); with no
 * scheduled deletion they are reassigned to the community owner.
 * Any scheduled deletion for the account is cleared with it:
 * the sweep would only have marked it completed once it found the user
 * gone, so this does the same thing up front.
 *
 * Guards: an admin cannot delete their own account, and the last
 * remaining admin cannot be deleted. (The last-admin guard is
 * defense-in-depth — through the API it is unreachable, because the
 * caller is an admin and differs from the target, so at least two
 * admins always exist at that point — but the service must not be the
 * thing that deletes the only admin if it is ever called another way.)
 */
export async function deleteAdminUser(
  adminId: string,
  targetId: string
): Promise<{ email: string }> {
  const target = await requireTarget(targetId);
  if (String(target._id) === adminId) {
    throw AppError.badRequest('You cannot delete your own account.');
  }
  // The survivor recount and the delete run in one transaction behind
  // the shared admin guard: concurrent removals (mutual demote/delete)
  // serialize on the guard document, and the loser recounts against
  // the winner's committed state instead of both passing a stale
  // check. Cleanup and completing the scheduled deletion commit in
  // the same transaction: a failure between them must not leave a
  // deleted user with a live deletion request (or a completed
  // request for a live user).
  const session = await mongoose.startSession();
  let ragSyncNeeded = false;
  let email = target.email;
  try {
    await session.withTransaction(async () => {
      ragSyncNeeded = false;
      await bumpAdminInvariantGuard(session);
      const current = await User.findById(targetId).session(session);
      if (!current) throw AppError.notFound('No user with that id.');
      email = current.email;
      if (
        current.role === 'admin' &&
        (await countSurvivingAdmins(String(current._id), session)) === 0
      ) {
        throw AppError.badRequest('Cannot delete the last remaining admin.');
      }
      const scheduled = await DeletionRequest.findOne({
        user: current._id,
        status: { $in: ['scheduled', 'deleting'] },
      })
        .sort({ createdAt: -1 })
        .session(session);
      ragSyncNeeded = await deleteUserAccount(
        targetId,
        scheduled?.deleteRecipes ?? false,
        session
      );
      await DeletionRequest.updateMany(
        { user: current._id, status: { $in: ['scheduled', 'deleting'] } },
        { $set: { status: 'completed' } },
        { session }
      );
    });
  } finally {
    await session.endSession();
  }
  // After commit only: syncing inside the transaction reads the
  // pre-commit snapshot and re-indexes the just-deleted recipes.
  if (ragSyncNeeded) {
    void syncRecipesToRag();
  }
  return { email };
}

/**
 * Change a user's role. Bumping tokenVersion invalidates every session
 * the user holds, so they sign in again and the fresh JWT carries the
 * new role — a stale token can never keep the old role. Guards: an
 * admin cannot change their own role, and the last remaining admin
 * cannot be demoted (same defense-in-depth note as deleteAdminUser).
 * Changing to the role the user already has is a no-op success — it
 * does not bump tokenVersion, so it never signs anyone out pointlessly.
 */
export async function changeAdminUserRole(
  adminId: string,
  targetId: string,
  role: 'user' | 'admin'
): Promise<AdminUserSummary> {
  const target = await requireTarget(targetId);
  if (String(target._id) === adminId) {
    throw AppError.badRequest('You cannot change your own role.');
  }
  if (role === 'admin') {
    // Promotion cannot remove an admin, so it needs no guard.
    if (target.role === role) return toSummary(target);
    target.role = role;
    target.tokenVersion = (target.tokenVersion ?? 0) + 1;
    await target.save();
    return toSummary(target);
  }
  // Demotion (or a no-op already-user write that a concurrent
  // promotion could have turned into a demotion): recount and write
  // in one transaction behind the shared admin guard, so simultaneous
  // mutual demotions serialize and exactly one of them can land.
  const session = await mongoose.startSession();
  try {
    let summary: AdminUserSummary | undefined;
    await session.withTransaction(async () => {
      await bumpAdminInvariantGuard(session);
      const current = await User.findById(targetId)
        .select('+failedLoginAttempts +failedLoginAttemptTimes +lockUntil')
        .session(session);
      if (!current) throw AppError.notFound('No user with that id.');
      if (current.role === 'user') {
        summary = toSummary(current);
        return;
      }
      if (
        (await countSurvivingAdmins(String(current._id), session)) === 0
      ) {
        throw AppError.badRequest('Cannot demote the last remaining admin.');
      }
      current.role = 'user';
      current.tokenVersion = (current.tokenVersion ?? 0) + 1;
      await current.save({ session });
      summary = toSummary(current);
    });
    return summary as AdminUserSummary;
  } finally {
    await session.endSession();
  }
}

/**
 * Send a user a password-reset email — the same token flow as
 * forgot-password (32-byte token, hash stored, 1-hour expiry), so the
 * reset page and its single-use semantics are identical. The response
 * stays generic: it never says whether an email went out.
 */
export async function sendAdminPasswordReset(
  targetId: string
): Promise<{ email: string }> {
  if (!isMailConfigured()) {
    throw new AppError('Password reset is not available right now', 503);
  }
  const target = await requireTarget(targetId);
  const token = randomBytes(32).toString('hex');
  target.passwordResetToken = createHash('sha256').update(token).digest('hex');
  target.passwordResetExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS);
  await target.save();
  const resetUrl = `${frontendBaseUrl()}/reset-password?token=${token}`;
  await sendPasswordResetEmail(target.email, resetUrl);
  return { email: target.email };
}

/**
 * Force sign-out: bump tokenVersion so every JWT the user holds stops
 * working at once. This is the session-revocation lever since the old
 * suspension system (which bumped the version when it applied) went
 * away with the deletion-flow pivot.
 */
export async function signOutAdminUser(
  targetId: string
): Promise<AdminUserSummary> {
  const target = await requireTarget(targetId);
  target.tokenVersion = (target.tokenVersion ?? 0) + 1;
  await target.save();
  return toSummary(target);
}

/**
 * Clear a login lockout early (audit item #2): the failed-attempt count
 * and the lock timestamp both go, so the next sign-in attempt is judged
 * fresh. 400 when the account is not currently locked — an expired lock
 * already cleared itself on the next login attempt.
 */
export async function unlockAdminUser(
  targetId: string
): Promise<AdminUserSummary> {
  const target = await requireTarget(targetId);
  if (!isLocked(target)) {
    throw AppError.badRequest('This account is not locked.');
  }
  target.lockUntil = undefined;
  target.failedLoginAttempts = 0;
  target.failedLoginAttemptTimes = [];
  await target.save();
  return toSummary(target);
}
