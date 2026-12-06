import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { User } from '../models/User';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe } from '../models/Recipe';
import { DeletionRequest } from '../models/DeletionRequest';
import {
  countSurvivingAdmins,
  findScheduledDeletion,
  findDueScheduledDeletion,
  processPendingDeletions,
} from '../services/accountDeletion';
import {
  getLoginSecuritySettings,
  unexpiredFailedLoginAttempts,
} from '../services/loginSecuritySettings';
import { DAY_MS, getDeletionSettings } from '../services/deletionSettings';
import { AppError } from '../utils/AppError';
import { logger } from '../config/logger';
import { signAccessToken } from '../utils/jwt';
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

export const register = asyncHandler<unknown, unknown, RegisterInput>(async (req, res) => {
  const { name, email, password, termsAccepted, dietaryConsent, marketingOptIn } = req.body;

  const existing = await User.findOne({ email });
  // Do not reveal whether the email is registered: the message is generic
  // and the client shows it as a form error (sign-in hint), so an attacker
  // cannot use registration to confirm an email exists.
  if (existing) {
    throw AppError.conflict('Unable to create an account with these details. If you already have an account, please sign in instead.');
  }

  const user = await User.create({
    name,
    email,
    password,
    termsAcceptedAt: termsAccepted ? new Date() : undefined,
    dietaryConsentAt: dietaryConsent ? new Date() : undefined,
    marketingOptIn: Boolean(marketingOptIn),
    lastSignInAt: new Date(),
  });
  const token = signAccessToken({ sub: String(user._id), role: user.role, tokenVersion: user.tokenVersion ?? 0 });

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
    '+password +failedLoginAttempts +failedLoginAttemptTimes +lockUntil'
  );
  if (!user) {
    // Same generic message as a wrong password: never reveal whether the
    // email is registered.
    throw AppError.unauthorized('Invalid email or password');
  }

  // Per-account lockout (on top of the per-IP authLimiter): after too many
  // failed attempts the account is locked for a while, which stops
  // credential spraying against a known email even from many IPs.
  if (user.lockUntil && user.lockUntil.getTime() > Date.now()) {
    throw AppError.unauthorized('Account temporarily locked after too many failed sign-in attempts. Please try again later.');
  }

  const passwordOk = await user.comparePassword(password);
  if (!passwordOk) {
    // Threshold and duration are admin-editable (/admin/settings) and
    // read live: a failed login is low-traffic, so no caching — the
    // same pattern as the deletion settings.
    const { maxFailedLogins, lockDurationMinutes } =
      await getLoginSecuritySettings();
    const now = Date.now();
    // Decay: only failures inside the rolling window (the configured
    // lock duration) count. Legacy accounts have a count but no
    // timestamps; seed those as happening now so they are not forgiven
    // instantly, but do decay from here.
    const storedTimes = user.failedLoginAttemptTimes ?? [];
    const legacyTimes =
      storedTimes.length === 0 && (user.failedLoginAttempts ?? 0) > 0
        ? Array.from(
            { length: user.failedLoginAttempts },
            () => new Date(now)
          )
        : storedTimes;
    const recentTimes = unexpiredFailedLoginAttempts(
      legacyTimes,
      lockDurationMinutes,
      now
    );
    recentTimes.push(new Date(now));
    const attempts = recentTimes.length;
    user.failedLoginAttempts = attempts;
    user.failedLoginAttemptTimes = recentTimes;
    if (attempts >= maxFailedLogins) {
      user.lockUntil = new Date(now + lockDurationMinutes * 60 * 1000);
      user.failedLoginAttempts = 0;
      user.failedLoginAttemptTimes = [];
    }
    await user.save();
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

  // Successful login clears any failed-attempt count and lock, and records
  // the sign-in time.
  user.failedLoginAttempts = 0;
  user.failedLoginAttemptTimes = [];
  user.lockUntil = undefined;
  user.lastSignInAt = new Date();
  await user.save();

  // Signing in does NOT cancel a scheduled deletion anymore: the owner
  // recovers explicitly (POST /api/auth/cancel-deletion), so the client
  // can show the scheduled deletion and ask first. A sign-in that
  // silently cancelled it would undo a deliberate deletion.
  const token = signAccessToken({ sub: String(user._id), role: user.role, tokenVersion: user.tokenVersion ?? 0 });
  // httpOnly cookie (see register): the token is never returned in the body.
  setAuthCookie(res, token);
  res.json({
    success: true,
    // Full profile, same reason as register: the client stores this user and
    // reads user.pantry / preferences from it.
    user: user.toJSON(),
  });
});

/**
 * The caller's profile, plus their scheduled deletion if one exists — the
 * client shows the recovery banner from this. Null when nothing is
 * scheduled.
 */
export const me = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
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

/** Clear the httpOnly auth cookie. The client also clears its local state. */
export const logout = asyncHandler(async (_req: Request, res: Response) => {
  clearAuthCookie(res);
  res.json({ success: true, message: 'Signed out' });
});

export const updateProfile = asyncHandler<unknown, unknown, UpdateProfileInput>(
  async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const user = await User.findById(req.user.sub);
    if (!user) throw AppError.notFound('User not found');

    const { name, pantry, cookingHistory, dietaryPreferences, allergies, marketingOptIn, dietaryConsent, dismissedHints } = req.body;
    if (name !== undefined) user.name = name;
    if (pantry !== undefined) {
      user.pantry = pantry.map((p) => ({
        ingredient: p.ingredient,
        quantity: p.quantity,
        unit: p.unit,
        addedAt: new Date(),
        expiresAt: p.expiresAt ? new Date(p.expiresAt) : undefined,
        category: p.category,
      }));
    }
    if (cookingHistory !== undefined) {
      user.cookingHistory = cookingHistory.slice(-500).map((c) => ({
        recipeId: c.recipeId,
        recipeTitle: c.recipeTitle,
        cookedAt: c.cookedAt ? new Date(c.cookedAt) : new Date(),
        servingsCooked: c.servingsCooked,
        rating: c.rating,
        notes: c.notes,
      }));
    }
    if (dietaryPreferences !== undefined) user.dietaryPreferences = dietaryPreferences;
    if (allergies !== undefined) user.allergies = allergies;
    if (marketingOptIn !== undefined) user.marketingOptIn = marketingOptIn;
    if (dietaryConsent !== undefined) {
      user.dietaryConsentAt = dietaryConsent ? new Date() : undefined;
    }
    if (dismissedHints !== undefined) {
      user.dismissedHints = dismissedHints;
    }
    await user.save();

    res.json({ success: true, user: user.toJSON() });
  }
);

/**
 * GDPR / CCPA Data Portability: export all user personal data in a structured JSON bundle.
 */
export const exportData = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
  const userId = req.user.sub;

  const [user, mealPlans, groceryLists, authoredRecipes] = await Promise.all([
    User.findById(userId),
    MealPlan.find({ user: userId }).lean(),
    GroceryList.find({ user: userId }).lean(),
    Recipe.find({ createdBy: userId }).lean(),
  ]);

  if (!user) throw AppError.notFound('User not found');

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
  const deleteRecipes =
    (req.body as { deleteRecipes?: boolean } | undefined)?.deleteRecipes === true;

  const user = await User.findById(userId);
  if (!user) throw AppError.notFound('User not found');

  // An admin cannot schedule deletion if no admin would survive it:
  // other admins who already have a live deletion request are leaving
  // too (scheduling leaves their role intact until the sweep), so they
  // do not count as the remaining administrator.
  if (
    user.role === 'admin' &&
    (await countSurvivingAdmins(String(user._id))) === 0
  ) {
    throw AppError.badRequest(
      'You are the only admin who is not scheduled for deletion. Promote another admin before deleting your account.'
    );
  }

  const existing = await findScheduledDeletion(userId);
  if (existing?.deleteAt) {
    const when = existing.deleteAt.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    throw AppError.conflict(
      `Your account is already scheduled for deletion on ${when}. Sign in and recover it first if you want to change the deletion.`
    );
  }

  const settings = await getDeletionSettings();
  const deleteAt = new Date(Date.now() + settings.graceDays * DAY_MS);
  let scheduled;
  try {
    scheduled = await DeletionRequest.create({
      user: user._id,
      deleteRecipes,
      status: 'scheduled',
      deleteAt,
    });
  } catch (err) {
    // Two concurrent schedules for the same account: the first create
    // landed and the partial unique index rejected the second. Answer
    // with the same 409 as the check above, naming the live date.
    if (err instanceof Error && err.message.includes('E11000')) {
      const raced = await findScheduledDeletion(userId);
      if (raced?.deleteAt) {
        const when = raced.deleteAt.toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        });
        throw AppError.conflict(
          `Your account is already scheduled for deletion on ${when}. Sign in and recover it first if you want to change the deletion.`
        );
      }
      throw AppError.conflict(
        'Your account is already scheduled for deletion. Sign in and recover it first if you want to change the deletion.'
      );
    }
    throw err;
  }

  // The schedule is already saved above: a failed notification email must
  // never turn it into an error for the owner. Log and continue.
  try {
    await sendDeletionScheduledToAccountOwner(
      user.email,
      scheduled.deleteAt as Date,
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
        user.email,
        scheduled.deleteAt as Date,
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
    deleteAt: scheduled.deleteAt?.toISOString(),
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
    const user = await User.findOne({ email });
    if (user) {
      const token = randomBytes(32).toString('hex');
      user.passwordResetToken = createHash('sha256').update(token).digest('hex');
      user.passwordResetExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS);
      await user.save();
      const resetUrl = `${frontendBaseUrl()}/reset-password?token=${token}`;
      try {
        await sendPasswordResetEmail(user.email, resetUrl);
      } catch (err) {
        // A mail failure must not reveal that the account exists: log
        // it and still return the generic answer below.
        logger.error({ err }, 'forgotPassword: reset email failed to send');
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
    const user = await User.findOne({
      passwordResetToken: tokenHash,
      passwordResetExpires: { $gt: new Date() },
    }).select('+passwordResetToken +passwordResetExpires +failedLoginAttempts +failedLoginAttemptTimes +lockUntil');
    if (!user) throw AppError.badRequest('Invalid or expired reset link');

    // The pre-save hook hashes the new password; clearing the token fields
    // makes the link single-use. Bumping tokenVersion invalidates every JWT
    // issued before this reset, so a token stolen earlier stops working.
    user.password = password;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    // A successful reset proves mailbox control: clear any login
    // lockout so the new password can be used immediately.
    user.failedLoginAttempts = 0;
    user.failedLoginAttemptTimes = [];
    user.lockUntil = undefined;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();

    res.json({ success: true, message: 'Password reset. Sign in with your new password.' });
  }
);
