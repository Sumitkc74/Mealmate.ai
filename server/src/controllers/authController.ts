import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { User, issuePasswordResetToken, type UserDocument } from '../models/User';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { MealPlan, MEAL_PLAN_SLOTS } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe } from '../models/Recipe';
import { DeletionRequest } from '../models/DeletionRequest';
import {
  bumpAdminInvariantGuard,
  countSurvivingAdmins,
  findScheduledDeletion,
  findDueScheduledDeletion,
  processPendingDeletions,
  supportsTransactions,
} from '../services/accountDeletion';
import { getLoginSecuritySettings } from '../services/loginSecuritySettings';
import { DAY_MS, getDeletionSettings } from '../services/deletionSettings';
import { AppError } from '../utils/AppError';
import { logger } from '../config/logger';
import { signAccessToken, verifyAccessToken } from '../utils/jwt';
import { extractToken } from '../middleware/authMiddleware';
import { setAuthCookie, clearAuthCookie } from '../utils/authCookie';
import { asyncHandler } from '../utils/asyncHandler';
import {
  frontendBaseUrl,
  isMailConfigured,
  sendPasswordResetEmail,
  ownerInbox,
  sendDeletionScheduledToAccountOwner,
  sendDeletionScheduledToAdmin,
  sendDeletionRecoveredToAccountOwner,
  sendDeletionRecoveredToAdmin,
} from '../services/mailer';
import type {
  RegisterInput,
  LoginInput,
  ForgotPasswordInput,
  ResetPasswordInput,
  UpdateProfileInput,
} from '../validators/authSchemas';

/**
 * A real bcrypt hash of a throwaway value, compared against when the
 * email is unknown so login takes the same time either way. Without
 * it, "no such account" answered instantly while "wrong password"
 * paid a bcrypt compare — a timing oracle for registered emails.
 * (Generated once at module load; the plaintext is irrelevant.)
 */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('mealmate-timing-equalizer', 10);

/**
 * Re-authentication for sensitive self-service actions (data export,
 * account deletion): a stolen session cookie alone must not be enough
 * to exfiltrate or destroy the account. The caller must re-enter the
 * account password. Missing password is a 400 naming the requirement
 * (the client prompts and retries); a wrong one is a generic 401.
 */
async function requirePasswordConfirmation(userId: string, presented: unknown): Promise<void> {
  if (typeof presented !== 'string' || !presented) {
    throw AppError.badRequest(
      'Password confirmation is required for this action. Please enter your password and try again.'
    );
  }
  const user = await User.findById(userId).select('+password');
  if (!user) throw AppError.notFound('User not found');

  const ok = await user.comparePassword(presented);
  if (!ok) throw AppError.unauthorized('That password is not correct. Please try again.');
}

export const register = asyncHandler<unknown, unknown, RegisterInput>(async (req, res) => {
  const { name, email, password, termsAccepted, dietaryConsent, marketingOptIn } = req.body;

  const existing = await User.findOne({ email });
  // Do not reveal whether the email is registered: the message is generic
  // and the client shows it as a form error (sign-in hint), so an attacker
  // cannot use registration to confirm an email exists.
  if (existing) {
    // Pay the same bcrypt cost a successful registration pays, so the
    // duplicate-email answer is not distinguishable by timing either.
    await bcrypt.hash(password, 10);
    throw AppError.conflict(
      'Unable to create an account with these details. If you already have an account, please sign in instead.'
    );
  }

  let user;
  try {
    user = await User.create({
      name,
      email,
      password,
      termsAcceptedAt: termsAccepted ? new Date() : undefined,
      dietaryConsentAt: dietaryConsent ? new Date() : undefined,
      marketingOptIn: Boolean(marketingOptIn),
      lastSignInAt: new Date(),
    });
  } catch (err) {
    // Concurrent registrations for the same email both pass the check
    // above; the unique index rejects the loser. That is the same
    // generic 409 as a known duplicate, never a 500.
    if ((err as { code?: unknown } | null)?.code === 11000) {
      throw AppError.conflict(
        'Unable to create an account with these details. If you already have an account, please sign in instead.'
      );
    }
    throw err;
  }
  const token = signAccessToken({
    sub: String(user._id),
    role: user.role,
    tokenVersion: user.tokenVersion ?? 0,
  });

  // The JWT goes in an httpOnly cookie (never in the response body), so
  // JavaScript cannot read it. The client stores only the user profile.
  setAuthCookie(res, token);
  res.status(201).json({
    success: true,
    // Return the full profile (pantry, preferences, allergies): the client
    // keeps this user in its store, and pages that read user.pantry directly
    // would otherwise crash on the missing field after sign-up.
    user: user.toJSON(),
  });
});

export const login = asyncHandler<unknown, unknown, LoginInput>(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select(
    '+password +failedLoginAttempts +failedLoginAttemptTimes +lockUntil +loginLockEpoch'
  );
  if (!user) {
    // Same generic message AND same bcrypt cost as a wrong password:
    // never reveal whether the email is registered, by body or timing.
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw AppError.unauthorized('Invalid email or password');
  }

  const passwordOk = await user.comparePassword(password);

  // Per-account lockout (on top of the per-IP authLimiter): after too many
  // failed attempts the account is locked for a while, which stops
  // credential spraying against a known email even from many IPs.
  // Checked only AFTER the password verifies: answering "locked" to a
  // wrong password would confirm the account exists (enumeration).
  // A wrong password on a locked account falls into the failure path
  // below, whose atomic filter excludes already-locked accounts, so it
  // neither extends the lock nor reveals it.
  if (passwordOk && user.lockUntil && user.lockUntil.getTime() > Date.now()) {
    throw AppError.unauthorized(
      'Account temporarily locked after too many failed sign-in attempts. Please try again later.'
    );
  }
  if (!passwordOk) {
    // Threshold and duration are admin-editable (/admin/settings) and
    // read live: a failed login is low-traffic, so no caching — the
    // same pattern as the deletion settings.
    const { maxFailedLogins, lockDurationMinutes } = await getLoginSecuritySettings();
    const now = new Date();
    const cutoff = new Date(now.getTime() - lockDurationMinutes * 60 * 1000);
    const lockUntil = new Date(now.getTime() + lockDurationMinutes * 60 * 1000);
    // ONE atomic pipeline update computed from the CURRENT document,
    // never from the snapshot read above: parallel failed logins each
    // append their own timestamp and the count/lock decision is made
    // against the accumulated state, so N parallel failures lock
    // exactly as N sequential ones do (a stale absolute count written
    // back by each would count them as one). Decay: only failures
    // inside the rolling window (the configured lock duration) count;
    // legacy accounts with a count but no timestamps are seeded as
    // happening now so they are not forgiven instantly.
    // The filter is the other half: the attempt only counts if the
    // password hash and lockout epoch it was judged against are still
    // current and the account is not already locked. A password reset
    // or admin unlock that landed while this attempt was in flight
    // bumps the epoch (and a reset changes the hash), so this stale
    // failure cannot re-lock the account afterwards; failures past
    // the lock threshold match nothing and cannot extend the lock.
    const epoch = user.loginLockEpoch ?? 0;
    const appended = {
      $concatArrays: [
        {
          $filter: {
            input: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $size: { $ifNull: ['$failedLoginAttemptTimes', []] } }, 0] },
                    { $gt: [{ $ifNull: ['$failedLoginAttempts', 0] }, 0] },
                  ],
                },
                {
                  $map: {
                    input: {
                      $range: [0, { $min: [{ $ifNull: ['$failedLoginAttempts', 0] }, 20] }],
                    },
                    as: 'seed',
                    in: now,
                  },
                },
                { $ifNull: ['$failedLoginAttemptTimes', []] },
              ],
            },
            as: 't',
            cond: { $gt: ['$$t', cutoff] },
          },
        },
        [now],
      ],
    };
    const reachesLimit = { $gte: [{ $size: appended }, maxFailedLogins] };
    await User.updateOne(
      {
        _id: user._id,
        password: user.password,
        $and: [
          epoch === 0
            ? {
                $or: [{ loginLockEpoch: 0 }, { loginLockEpoch: { $exists: false } }],
              }
            : { loginLockEpoch: epoch },
          {
            $or: [
              { lockUntil: { $exists: false } },
              { lockUntil: null },
              { lockUntil: { $lte: now } },
            ],
          },
        ],
      },
      [
        {
          $set: {
            failedLoginAttemptTimes: {
              $cond: [reachesLimit, [], appended],
            },
            failedLoginAttempts: {
              $cond: [reachesLimit, 0, { $size: appended }],
            },
            lockUntil: { $cond: [reachesLimit, lockUntil, '$$REMOVE'] },
          },
        },
      ] as never
    );
    throw AppError.unauthorized('Invalid email or password');
  }

  // Past deleteAt the deletion is due, not soft: no new session even if
  // the sweep has not run yet. Kick the sweep, then refuse. (A held
  // request is exempt — it awaits admin review and can still recover.)
  if (await findDueScheduledDeletion(String(user._id))) {
    await processPendingDeletions().catch((err) =>
      logger.error({ err }, 'Deletion sweep on expired login failed')
    );
    throw AppError.unauthorized(
      'This account was scheduled for deletion and the deletion date has passed.'
    );
  }

  // Successful login clears any failed-attempt count and lock, and
  // records the sign-in time — as one atomic field update, not a
  // whole-document save that could overwrite a concurrent profile
  // edit, role change, or tokenVersion bump with the stale snapshot
  // read above. Bumping the lockout epoch stops failures judged
  // against the pre-login state from counting after it. The password
  // filter means a reset that landed mid-login wins: no session is
  // issued against the old password. The returned document is fresh,
  // so the JWT carries the current role/tokenVersion.
  const fresh = await User.findOneAndUpdate(
    { _id: user._id, password: user.password },
    {
      $set: {
        failedLoginAttempts: 0,
        failedLoginAttemptTimes: [],
        lastSignInAt: new Date(),
      },
      $unset: { lockUntil: '' },
      $inc: { loginLockEpoch: 1 },
    },
    { new: true }
  );
  if (!fresh) {
    throw AppError.unauthorized('Invalid email or password');
  }

  // Signing in does NOT cancel a scheduled deletion anymore: the owner
  // recovers explicitly (POST /api/auth/cancel-deletion), so the client
  // can show the scheduled deletion and ask first. A sign-in that
  // silently cancelled it would undo a deliberate deletion.
  const token = signAccessToken({
    sub: String(fresh._id),
    role: fresh.role,
    tokenVersion: fresh.tokenVersion ?? 0,
  });
  // httpOnly cookie (see register): the token is never returned in the body.
  setAuthCookie(res, token);
  res.json({
    success: true,
    // Full profile, same reason as register: the client stores this user and
    // reads user.pantry / preferences from it.
    user: fresh.toJSON(),
  });
});

/**
 * The caller's profile, plus their scheduled deletion if one exists — the
 * client shows the recovery banner from this. Null when nothing is
 * scheduled.
 */
export const me = asyncHandler(async (req: Request, res: Response) => {
  // Guest session check: 200 with user:null instead of 401, so the
  // app-load probe doesn't log a console error for every visitor.
  if (!req.user) {
    res.json({ success: true, user: null, scheduledDeletion: null });
    return;
  }
  const user = await User.findById(req.user.sub);
  if (!user) throw AppError.notFound('User not found');
  const scheduled = await findScheduledDeletion(req.user.sub);
  res.json({
    success: true,
    user: user.toJSON(),
    scheduledDeletion: scheduled
      ? {
          deleteAt: scheduled.deleteAt ? scheduled.deleteAt.toISOString() : null,
          requestedAt: scheduled.createdAt.toISOString(),
        }
      : null,
  });
});

/**
 * Sign out AND revoke the presented JWT: bump the user's tokenVersion
 * so the token stops working everywhere, not just in this browser
 * (clearing the cookie alone left a copied token valid for 7 days).
 * The bump is conditional on the presented token's version, so logging
 * out with a stale token cannot revoke a newer session. An absent,
 * invalid, or expired token still signs out cleanly — logout must
 * never fail. Note this revokes ALL of the user's sessions (there is
 * one tokenVersion per account, not per device).
 */
export const logout = asyncHandler(async (req: Request, res: Response) => {
  const token = extractToken(req);
  if (token) {
    try {
      const payload = verifyAccessToken(token);
      await User.updateOne(
        {
          _id: payload.sub,
          // Legacy accounts may have no tokenVersion field (treated
          // as 0 by protect); match that form too.
          ...(payload.tokenVersion === 0
            ? { $or: [{ tokenVersion: 0 }, { tokenVersion: { $exists: false } }] }
            : { tokenVersion: payload.tokenVersion }),
        },
        { $inc: { tokenVersion: 1 } }
      );
    } catch {
      // Invalid/expired token: nothing to revoke.
    }
  }
  clearAuthCookie(res);
  res.json({ success: true, message: 'Signed out' });
});

/**
 * Profile update with optimistic concurrency.
 *
 * The client sends whole-array snapshots (pantry, allergies, ...), so
 * a naive read-modify-save loses whichever concurrent edit landed
 * first. Instead:
 *
 * - Every profile write bumps `profileVersion` atomically ($inc) and
 *   the response carries the new version (as both `profileVersion`
 *   and `version`). The client sends the precondition its snapshot
 *   was taken from — `expectedUpdatedAt` and/or `expectedVersion`
 *   (= profileVersion; `expectedProfileVersion` is an accepted
 *   alias): a mismatch is a 409 and nothing is written; a match makes
 *   the snapshot authoritative, deletions included. Both are
 *   compared in the atomic update filter, not just on the read, so a
 *   write landing between read and update cannot slip past.
 * - Without an expected version, the write is a compare-and-swap on
 *   the version read at request start. If a concurrent profile write
 *   landed meanwhile, the CAS fails and the snapshot is three-way
 *   merged (base = read at start, current = the winner, incoming =
 *   this snapshot) and retried: additions from both sides survive,
 *   a deletion only wins over an item the other side did not touch.
 *   Append-only fields (dismissedHints, cookingHistory) always union,
 *   so even a stale-tab snapshot cannot un-dismiss a hint or drop a
 *   cooking-history entry. Residual, documented: a stale snapshot
 *   that arrives AFTER the concurrent write fully completed (no
 *   overlap) is indistinguishable from a deliberate deletion for
 *   pantry/allergies/dietaryPreferences — the client's
 *   expectedUpdatedAt/expectedVersion precondition (above) is what
 *   closes that; the merge path covers clients that send neither.
 * - Only the fields present are $set, so a profile write never
 *   overwrites concurrent non-profile state (lockout, tokenVersion).
 */
export const updateProfile = asyncHandler<unknown, unknown, UpdateProfileInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const userId = req.user.sub;
    const {
      name,
      pantry,
      cookingHistory,
      dietaryPreferences,
      allergies,
      marketingOptIn,
      dietaryConsent,
      dismissedHints,
      householdSize,
    } = req.body;
    const rawExpectedVersion = req.body.expectedVersion ?? req.body.expectedProfileVersion;
    const expectedVersion =
      rawExpectedVersion === undefined
        ? undefined
        : typeof rawExpectedVersion === 'number'
          ? rawExpectedVersion
          : Number(rawExpectedVersion);
    const expectedUpdatedAt = req.body.expectedUpdatedAt
      ? new Date(req.body.expectedUpdatedAt)
      : undefined;
    const hasPrecondition = expectedVersion !== undefined || expectedUpdatedAt !== undefined;

    type PantryItem = {
      ingredient: string;
      quantity?: string;
      unit?: string;
      addedAt: Date;
      expiresAt?: Date;
      category?: string;
    };
    type HistoryEntry = {
      recipeId: string;
      recipeTitle: string;
      cookedAt: Date;
      servingsCooked?: number;
      nutritionPerServing?: {
        calories?: number; protein?: number; carbs?: number; fat?: number;
        fiber?: number; sugar?: number; sodium?: number;
      };
      rating?: number;
      notes?: string;
    };
    const pantryKey = (item: { ingredient: string; unit?: string }) =>
      `${item.ingredient.toLowerCase()}|${(item.unit ?? '').toLowerCase()}`;
    const historyKey = (entry: HistoryEntry) =>
      [
        entry.recipeId,
        entry.cookedAt.toISOString(),
        entry.recipeTitle,
        entry.servingsCooked ?? '',
        JSON.stringify(entry.nutritionPerServing ?? ''),
        entry.rating ?? '',
        entry.notes ?? '',
      ].join('|');
    const samePantryFields = (a: PantryItem, b: PantryItem) =>
      a.quantity === b.quantity &&
      a.unit === b.unit &&
      a.category === b.category &&
      (a.expiresAt?.getTime() ?? null) === (b.expiresAt?.getTime() ?? null);

    // Normalize the incoming snapshot once, so retries merge the same
    // values (a cooking-history entry without cookedAt keeps the
    // timestamp assigned here instead of minting a new one per retry).
    const incomingPantry: PantryItem[] | undefined = pantry?.map((item) => ({
      ingredient: item.ingredient,
      quantity: item.quantity,
      unit: item.unit,
      addedAt: new Date(),
      expiresAt: item.expiresAt ? new Date(item.expiresAt) : undefined,
      category: item.category,
    }));
    const incomingHistory: HistoryEntry[] | undefined = cookingHistory
      ?.slice(-500)
      .map((entry) => ({
        recipeId: entry.recipeId,
        recipeTitle: entry.recipeTitle,
        cookedAt: entry.cookedAt ? new Date(entry.cookedAt) : new Date(),
        servingsCooked: entry.servingsCooked,
        nutritionPerServing: entry.nutritionPerServing,
        rating: entry.rating,
        notes: entry.notes,
      }));

    // The snapshot this request is merging against: captured on the
    // first read, kept across CAS retries as the three-way base.
    let base:
      | {
          pantry: PantryItem[];
          allergies: string[];
          dietaryPreferences: string[];
        }
      | undefined;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await User.findById(userId);
      if (!current) throw AppError.notFound('User not found');
      const currentVersion = current.profileVersion ?? 0;
      if (
        (expectedVersion !== undefined && expectedVersion !== currentVersion) ||
        (expectedUpdatedAt !== undefined &&
          current.updatedAt.getTime() !== expectedUpdatedAt.getTime())
      ) {
        throw AppError.conflict('Your profile changed since it was loaded. Reload the page and try again.');
      }
      const plainPantry = (items: unknown): PantryItem[] =>
        ((items ?? []) as Array<Record<string, unknown>>).map((item) => {
          const plain =
            typeof (item as { toObject?: unknown }).toObject === 'function'
              ? (item as { toObject: () => Record<string, unknown> }).toObject()
              : item;
          return plain as unknown as PantryItem;
        });
      if (!base) {
        base = {
          pantry: plainPantry(current.pantry),
          allergies: [...(current.allergies ?? [])],
          dietaryPreferences: [...(current.dietaryPreferences ?? [])],
        };
      }
      const merging = attempt > 0 && !hasPrecondition;
      const set: Record<string, unknown> = {};
      const unset: Record<string, ''> = {};
      if (name !== undefined) set.name = name;
      if (householdSize !== undefined) {
        if (householdSize === null) unset.householdSize = '';
        else set.householdSize = householdSize;
      }
      if (marketingOptIn !== undefined) set.marketingOptIn = marketingOptIn;
      if (dietaryConsent !== undefined) {
        if (dietaryConsent) set.dietaryConsentAt = new Date();
        else unset.dietaryConsentAt = '';
      }
      if (incomingPantry !== undefined) {
        const currentPantry = plainPantry(current.pantry);
        if (!merging) {
          // Preserve addedAt for items that did not change, so an
          // unrelated save does not reset every item's age.
          const byKey = new Map(currentPantry.map((i) => [pantryKey(i), i]));
          set.pantry = incomingPantry.map((item) => {
            const existing = byKey.get(pantryKey(item));
            return existing && samePantryFields(existing, item)
              ? { ...item, addedAt: existing.addedAt }
              : item;
          });
        } else {
          const baseByKey = new Map(base.pantry.map((i) => [pantryKey(i), i]));
          const currentByKey = new Map(currentPantry.map((i) => [pantryKey(i), i]));
          const merged = new Map<string, PantryItem>();
          for (const item of incomingPantry) {
            const key = pantryKey(item);
            const baseItem = baseByKey.get(key);
            const currentItem = currentByKey.get(key);
            if (
              baseItem &&
              currentItem &&
              samePantryFields(baseItem, item) &&
              !samePantryFields(baseItem, currentItem)
            ) {
              // We did not touch it; the concurrent write did. Keep theirs.
              merged.set(key, currentItem);
            } else if (currentItem && samePantryFields(currentItem, item)) {
              merged.set(key, { ...item, addedAt: currentItem.addedAt });
            } else {
              merged.set(key, item);
            }
          }
          for (const item of currentPantry) {
            const key = pantryKey(item);
            if (merged.has(key)) continue;
            const baseItem = baseByKey.get(key);
            // Keep concurrent additions, and items the concurrent
            // write modified after our snapshot; an item unchanged
            // since base and absent from our snapshot was deleted by us.
            if (!baseItem || !samePantryFields(baseItem, item)) {
              merged.set(key, item);
            }
          }
          set.pantry = [...merged.values()];
        }
      }
      const mergeStringSet = (
        incoming: string[],
        baseValues: string[],
        currentValues: string[]
      ): string[] => {
        if (!merging) return incoming;
        const baseSet = new Set(baseValues);
        const incomingSet = new Set(incoming);
        const result = [...incoming];
        for (const value of currentValues) {
          // Concurrent addition (not in base, not already present).
          if (!baseSet.has(value) && !incomingSet.has(value)) {
            result.push(value);
          }
        }
        return result;
      };
      if (allergies !== undefined) {
        set.allergies = mergeStringSet(allergies, base.allergies, current.allergies ?? []);
      }
      if (dietaryPreferences !== undefined) {
        set.dietaryPreferences = mergeStringSet(
          dietaryPreferences,
          base.dietaryPreferences,
          current.dietaryPreferences ?? []
        );
      }
      if (dismissedHints !== undefined) {
        // Monotonic: a dismissal is never undone by a stale snapshot.
        set.dismissedHints = [...new Set([...(current.dismissedHints ?? []), ...dismissedHints])];
      }
      if (incomingHistory !== undefined) {
        // Append-only: union by entry identity, newest 500 kept.
        const seen = new Set<string>();
        const union: HistoryEntry[] = [];
        for (const entry of [
          ...((current.cookingHistory ?? []) as HistoryEntry[]),
          ...incomingHistory,
        ]) {
          const key = historyKey(entry);
          if (seen.has(key)) continue;
          seen.add(key);
          union.push(entry);
        }
        set.cookingHistory = union.slice(-500);
      }

      const versionFilter =
        currentVersion === 0
          ? {
              $or: [{ profileVersion: 0 }, { profileVersion: { $exists: false } }],
            }
          : { profileVersion: currentVersion };
      const updated = await User.findOneAndUpdate(
        {
          _id: userId,
          ...versionFilter,
          // Preconditions compared atomically in the filter: a
          // concurrent write between the read above and this update
          // changes updatedAt/profileVersion and makes this match
          // nothing, answered as 409 below.
          ...(expectedUpdatedAt !== undefined ? { updatedAt: expectedUpdatedAt } : {}),
          ...(expectedVersion !== undefined && expectedVersion !== 0
            ? { profileVersion: expectedVersion }
            : {}),
        },
        {
          $set: set,
          ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          $inc: { profileVersion: 1 },
        },
        { new: true, runValidators: true }
      );
      if (updated) {
        res.json({ success: true, user: updated.toJSON() });
        return;
      }
      if (hasPrecondition) {
        throw AppError.conflict('Your profile changed since it was loaded. Reload the page and try again.');
      }
      // CAS lost to a concurrent profile write: loop re-reads and
      // three-way merges against the winner.
    }
    throw AppError.conflict('Your profile changed while you were saving. Reload the page and try again.');
  }
);

/**
 * GDPR / CCPA Data Portability: export all user personal data in a structured JSON bundle.
 */
export const exportData = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
  const userId = req.user.sub;
  // Re-auth: the full data bundle is exactly what a stolen cookie
  // would exfiltrate. Password in the POST body (preferred) or the
  // X-Password-Confirmation header for the legacy GET form — never a
  // query parameter, which would land in logs.
  await requirePasswordConfirmation(
    userId,
    (req.body as { password?: unknown } | undefined)?.password ??
      req.headers['x-password-confirmation']
  );

  const [user, rawMealPlans, groceryLists, authoredRecipes] = await Promise.all([
    User.findById(userId),
    MealPlan.find({ user: userId }).lean(),
    GroceryList.find({ user: userId }).lean(),
    Recipe.find({ createdBy: userId }).lean(),
  ]);

  if (!user) throw AppError.notFound('User not found');

  // lean() bypasses the schema's legacy-single wrapping, so normalize
  // slot boxes here: the export always carries arrays.
  const mealPlans = rawMealPlans.map((plan) => ({
    ...plan,
    days: (plan.days ?? []).map((day) => {
      const out: Record<string, unknown> = { ...day };
      for (const slot of MEAL_PLAN_SLOTS) {
        const value = (day as Record<string, unknown>)[slot];
        out[slot] =
          value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];
      }
      return out;
    }),
  }));

  const exportPayload = {
    exportDate: new Date().toISOString(),
    legalNotice: 'MealMate GDPR / CCPA Data Portability Archive',
    user: user.toJSON(),
    mealPlans,
    groceryLists,
    authoredRecipes,
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="mealmate-data-export-${new Date().toISOString().slice(0, 10)}.json"`
  );
  res.json({ success: true, ...exportPayload });
});

/**
 * GDPR / CCPA Right to Erasure / Right to be Forgotten:
 * Scheduling the deletion — nothing is deleted yet. The account stays
 * intact until `deleteAt` (now + the grace period from the deletion
 * settings), and the owner can recover it any time before then by
 * signing in and cancelling (POST /api/auth/cancel-deletion). The sweep
 * applies the stored recipe choice at the end: by default recipes stay
 * in the shared library, reassigned to the community owner; when
 * `deleteRecipes` is true they are deleted with the account instead.
 *
 * The schedule is announced by email to the account owner (with a
 * sign-in link, so recovering is one click away) and to the admin —
 * both best-effort, never fatal: a failed send is logged, and the
 * schedule stands either way. A second schedule while one is live is a
 * 409 naming the date.
 */
export const deleteAccount = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
  const userId = req.user.sub;
  // Re-auth before anything is scheduled: a stolen cookie must not be
  // able to destroy the account.
  await requirePasswordConfirmation(
    userId,
    (req.body as { password?: unknown } | undefined)?.password
  );
  const deleteRecipes =
    (req.body as { deleteRecipes?: boolean } | undefined)?.deleteRecipes === true;

  const settings = await getDeletionSettings();
  const deleteAt = new Date(Date.now() + settings.graceDays * DAY_MS);

  const conflictFor = (existing: { status: string; deleteAt?: Date | null }): AppError => {
    if (existing.status === 'deleting') {
      return AppError.conflict(
        'Your account deletion is already in progress and cannot be scheduled again.'
      );
    }
    if (existing.deleteAt) {
      const when = existing.deleteAt.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });
      return AppError.conflict(
        `Your account is already scheduled for deletion on ${when}. Sign in and recover it first if you want to change the deletion.`
      );
    }
    return AppError.conflict(
      'Your account is already scheduled for deletion. Sign in and recover it first if you want to change the deletion.'
    );
  };

  // Scheduling runs inside the shared admin-guard transaction: the
  // surviving-admin recount, the already-live check, and the create
  // serialize against demotions, admin deletes, promotions, restores,
  // and other schedules. Outside it, two admins could schedule in
  // parallel (each counting the other as survivor), and a second
  // schedule could land while the sweep holds the first as 'deleting'
  // — an orphan request for an account already being deleted. The
  // live check therefore covers BOTH 'scheduled' and 'deleting'
  // (backed by the one_live_deletion_per_user partial unique index).
  // Standalone mongod (dev only) cannot transact: fall back to the
  // same checks without cross-document serialization.
  let user: UserDocument | null = null;
  let scheduled: { deleteAt?: Date | null } | null = null;
  const schedule = async (session?: mongoose.ClientSession): Promise<void> => {
    user = await User.findById(userId).session(session ?? null);
    if (!user) throw AppError.notFound('User not found');
    // An admin cannot schedule deletion if no admin would survive it:
    // other admins who already have a live deletion request are
    // leaving too (scheduling leaves their role intact until the
    // sweep), so they do not count as the remaining administrator.
    if (user.role === 'admin' && (await countSurvivingAdmins(String(user._id), session)) === 0) {
      throw AppError.badRequest(
        'You are the only admin who is not scheduled for deletion. Promote another admin before deleting your account.'
      );
    }
    const existing = await DeletionRequest.findOne({
      user: userId,
      status: { $in: ['scheduled', 'deleting'] },
    }).session(session ?? null);
    if (existing) throw conflictFor(existing);
    const [created] = await DeletionRequest.create(
      [
        {
          user: user._id,
          deleteRecipes,
          status: 'scheduled' as const,
          deleteAt,
        },
      ],
      { session }
    );
    scheduled = created ?? null;
  };
  try {
    if (await supportsTransactions()) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await bumpAdminInvariantGuard(session);
          await schedule(session);
        });
      } finally {
        await session.endSession();
      }
    } else {
      await schedule();
    }
  } catch (err) {
    // A create that raced the partial unique index (standalone
    // fallback, or a direct insert): same 409 as the check above.
    if ((err as { code?: unknown } | null)?.code === 11000) {
      const raced = await DeletionRequest.findOne({
        user: userId,
        status: { $in: ['scheduled', 'deleting'] },
      });
      throw raced
        ? conflictFor(raced)
        : AppError.conflict(
            'Your account is already scheduled for deletion. Sign in and recover it first if you want to change the deletion.'
          );
    }
    throw err;
  }
  // schedule() either set both or threw. (Cast: TS cannot see the
  // assignments inside the schedule closure.)
  const accountUser = user as UserDocument | null;
  const scheduledDeletion = scheduled as { deleteAt?: Date | null } | null;
  if (!accountUser || !scheduledDeletion) {
    throw AppError.notFound('User not found');
  }

  // The schedule is already saved above: a failed notification email must
  // never turn it into an error for the owner. Log and continue.
  try {
    await sendDeletionScheduledToAccountOwner(
      accountUser.email,
      scheduledDeletion.deleteAt as Date,
      deleteRecipes,
      `${frontendBaseUrl()}/login`
    );
  } catch (err) {
    logger.error({ err }, 'Deletion scheduled email to account owner failed');
  }
  const adminInbox = ownerInbox();
  if (adminInbox) {
    try {
      await sendDeletionScheduledToAdmin(
        adminInbox,
        accountUser.email,
        scheduledDeletion.deleteAt as Date,
        deleteRecipes
      );
    } catch (err) {
      logger.error({ err }, 'Deletion scheduled email to admin failed');
    }
  }

  // The account is scheduled, not gone yet — but the session ends here:
  // the owner signs back in to recover, or the sweep deletes at deleteAt.
  clearAuthCookie(res);
  res.json({
    success: true,
    message:
      'Your account deletion is scheduled. You can cancel it any time before the deletion date by signing in and choosing Recover my account — signing in alone does not cancel it.',
    deleteAt: scheduledDeletion.deleteAt?.toISOString(),
  });
});

/**
 * Recover a scheduled deletion: the owner signed in and chose to keep
 * the account. Only the caller's own scheduled request can be cancelled
 * this way (the admin has their own cancel path). Both the owner and the
 * admin are told, best-effort like the schedule emails — a failed send
 * is logged, never an error.
 *
 * The cancel is ONE atomic update filtered on status 'scheduled'. A
 * read-then-save here would be a race: the sweep claims a due request
 * atomically (scheduled -> deleting), and a save landing after the claim
 * would overwrite 'deleting' with 'cancelled' and report success while
 * the sweep still deletes the account. With the atomic update, a cancel
 * that loses to the claim matches nothing and is answered honestly:
 * 409 when the deletion is already in progress, 404 when nothing is
 * scheduled at all. Success is only ever returned for a cancel that
 * actually landed.
 */
export const cancelDeletion = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
  const scheduled = await DeletionRequest.findOneAndUpdate(
    {
      user: req.user.sub,
      status: 'scheduled',
      // Past deleteAt (and not held) recovery is closed, sweep or not.
      $or: [
        { heldForReview: true },
        { deleteAt: { $gt: new Date() } },
        { deleteAt: { $exists: false } },
        { deleteAt: null },
      ],
    },
    { $set: { status: 'cancelled' } },
    { new: true }
  );
  if (!scheduled) {
    if (await findDueScheduledDeletion(req.user.sub)) {
      await processPendingDeletions().catch((err) =>
        logger.error({ err }, 'Deletion sweep on expired recover failed')
      );
      throw AppError.conflict(
        'Your account deletion date has passed and it can no longer be cancelled.'
      );
    }
    const existing = await DeletionRequest.findOne({ user: req.user.sub });
    if (existing?.status === 'deleting') {
      throw AppError.conflict(
        'Your account deletion is already in progress and cannot be cancelled. Your account will be deleted.'
      );
    }
    throw AppError.notFound('No scheduled deletion for this account.');
  }

  const user = await User.findById(req.user.sub);
  if (user) {
    try {
      await sendDeletionRecoveredToAccountOwner(user.email);
    } catch (err) {
      logger.error({ err }, 'Deletion recovered email to account owner failed');
    }
    const adminInbox = ownerInbox();
    if (adminInbox) {
      try {
        await sendDeletionRecoveredToAdmin(adminInbox, user.email);
      } catch (err) {
        logger.error({ err }, 'Deletion recovered email to admin failed');
      }
    }
  }
  res.json({
    success: true,
    message: 'Your account deletion was cancelled. Your account will not be deleted.',
  });
});

/** How long a password-reset link stays valid. */
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

export const forgotPassword = asyncHandler<unknown, unknown, ForgotPasswordInput>(
  async (req, res) => {
    // Checked before the user lookup so the response cannot reveal whether
    // an email is registered.
    if (!isMailConfigured()) {
      throw new AppError('Password reset is not available right now', 503);
    }

    const { email } = req.body;
    const user = await User.findOne({ email }).select('_id email');
    if (user) {
      const token = randomBytes(32).toString('hex');
      // Atomic append, not replace: a concurrent issuance (double
      // submit, or an admin reset at the same moment) does not
      // invalidate this link, and this does not invalidate theirs.
      // Outstanding links are capped and all die on first use.
      const issued = await issuePasswordResetToken(
        String(user._id),
        createHash('sha256').update(token).digest('hex'),
        new Date(Date.now() + RESET_TOKEN_TTL_MS)
      );
      if (issued) {
        const resetUrl = `${frontendBaseUrl()}/reset-password?token=${token}`;
        try {
          await sendPasswordResetEmail(user.email, resetUrl);
        } catch (err) {
          // A mail failure must not reveal that the account exists: log
          // it and still return the generic answer below.
          logger.error({ err }, 'forgotPassword: reset email failed to send');
        }
      }
    }
    // Always the same answer: never reveal whether the email is registered.
    res.json({
      success: true,
      message: 'If an account exists for that email, a password reset link is on its way.',
    });
  }
);

export const resetPassword = asyncHandler<unknown, unknown, ResetPasswordInput>(
  async (req, res) => {
    const { token, password } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    // Hash first, then claim the token in ONE atomic update whose
    // filter is the token itself: concurrent submits of the same link
    // (or a link superseded/cleared by a reset that just landed)
    // match exactly once — the winner clears every outstanding token,
    // sets the new password, clears lockout, and bumps tokenVersion
    // with $inc, all in the same write. There is no read-then-save
    // window in which a second submit, or a stale token, can also
    // win. The legacy single-token fields are honored for links
    // issued before the token list existed.
    const passwordHash = await bcrypt.hash(password, 10);
    const now = new Date();
    const user = await User.findOneAndUpdate(
      {
        $or: [
          {
            passwordResetTokens: {
              $elemMatch: { tokenHash, expiresAt: { $gt: now } },
            },
          },
          {
            passwordResetToken: tokenHash,
            passwordResetExpires: { $gt: now },
          },
        ],
      },
      {
        $set: {
          password: passwordHash,
          // A restore-forced reset (clean-database recovery) is
          // satisfied by this reset; the account signs in normally now.
          passwordResetRequired: false,
          passwordResetTokens: [],
          failedLoginAttempts: 0,
          failedLoginAttemptTimes: [],
        },
        $unset: {
          passwordResetToken: '',
          passwordResetExpires: '',
          lockUntil: '',
        },
        // Invalidate every JWT issued before this reset, and stop
        // in-flight failed logins from re-locking the account.
        $inc: { tokenVersion: 1, loginLockEpoch: 1 },
      },
      { new: true }
    );
    if (!user) throw AppError.badRequest('Invalid or expired reset link');

    res.json({ success: true, message: 'Password reset. Sign in with your new password.' });
  }
);
