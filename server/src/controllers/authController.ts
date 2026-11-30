import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { User } from '../models/User';
import type { UserDocument } from '../models/User';
import { MealPlan } from '../models/MealPlan';
import { GroceryList } from '../models/GroceryList';
import { Recipe } from '../models/Recipe';
import { DeletionRequest } from '../models/DeletionRequest';
import type { DeletionRequestDocument } from '../models/DeletionRequest';
import {
  deleteUserAccount,
  cancelPendingDeletionsForUser,
  countAbuseFlags,
  countRequestsByContact,
  suspendRequesterForAbuse,
  isContactBlockedFromRequests,
} from '../services/accountDeletion';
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
  sendDeletionConfirmEmail,
  sendDeletionReviewEmail,
  sendDeletionReportNoticeToVictim,
  sendDeletionApprovedToRequester,
  sendDeletionApprovedToAccountOwner,
  sendDeletionDeclinedToRequester,
  sendContactVerifyEmail,
  type DeletionReviewDetails,
} from '../services/mailer';
import type {
  RegisterInput,
  LoginInput,
  ForgotPasswordInput,
  ResetPasswordInput,
  RequestDeletionInput,
  DeletionTokenInput,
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

/** Failed logins before the account locks, and how long the lock lasts. */
const MAX_FAILED_LOGINS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000; // 15 minutes

export const login = asyncHandler<unknown, unknown, LoginInput>(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select(
    '+password +failedLoginAttempts +lockUntil +suspendedUntil'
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
    const attempts = (user.failedLoginAttempts ?? 0) + 1;
    user.failedLoginAttempts = attempts;
    if (attempts >= MAX_FAILED_LOGINS) {
      user.lockUntil = new Date(Date.now() + LOCK_DURATION_MS);
      user.failedLoginAttempts = 0;
    }
    await user.save();
    throw AppError.unauthorized('Invalid email or password');
  }

  // Abuse suspension: checked only after the password proves the caller
  // owns the account, so the suspension is never revealed to a stranger.
  // The flag is shown ON the account, with how to dispute it — the owner
  // can report a wrong flag by emailing the owner inbox.
  if (user.suspendedUntil && user.suspendedUntil.getTime() > Date.now()) {
    const until = user.suspendedUntil.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    throw AppError.unauthorized(
      `Your account is suspended until ${until} because it was flagged for abuse in account deletion requests. If this is a mistake, email ${ownerInbox()} to report it.`
    );
  }

  // Successful login clears any failed-attempt count and lock, and records
  // the sign-in time (shown in the deletion-request review email).
  user.failedLoginAttempts = 0;
  user.lockUntil = undefined;
  user.lastSignInAt = new Date();
  await user.save();

  // Signing in cancels any live account-deletion request: the user is back,
  // so the scheduled deletion (and any unconfirmed or unapproved request)
  // is moot. The in-app Privacy page is the way to delete instead.
  await cancelPendingDeletionsForUser(String(user._id));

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

export const me = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
  const user = await User.findById(req.user.sub);
  if (!user) throw AppError.notFound('User not found');
  res.json({ success: true, user: user.toJSON() });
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

    const { name, pantry, cookingHistory, dietaryPreferences, allergies, marketingOptIn, dietaryConsent, deletionReviewHintDismissed, dismissedHints } = req.body;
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
      user.cookingHistory = cookingHistory.map((c) => ({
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
    if (deletionReviewHintDismissed !== undefined) {
      user.deletionReviewHintDismissed = deletionReviewHintDismissed;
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
 * Deletes the user profile, personal meal plans, and grocery lists, and
 * clears the auth cookie. Recipes follow the user's choice, read from the
 * request body: by default they stay in the shared library, reassigned to
 * the community owner; when `deleteRecipes` is true they are deleted with
 * the account instead.
 */
export const deleteAccount = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw AppError.unauthorized();
  const userId = req.user.sub;
  const deleteRecipes =
    (req.body as { deleteRecipes?: boolean } | undefined)?.deleteRecipes === true;

  const user = await User.findById(userId);
  if (!user) throw AppError.notFound('User not found');

  // The cleanup itself is shared with the scheduled sweep for locked-out
  // deletion requests (see services/accountDeletion): whatever one deletes,
  // the other deletes too.
  await deleteUserAccount(userId, deleteRecipes);
  // The account is gone; any pending deletion request for it is moot.
  await cancelPendingDeletionsForUser(userId);

  // The account is gone; its cookie must not keep authenticating anything.
  clearAuthCookie(res);
  res.json({
    success: true,
    message:
      'Your account and all associated personal data have been permanently deleted in accordance with GDPR / CCPA right to erasure.',
  });
});

/**
 * The deletion-flow policy values (link validity, deletion delay,
 * inactivity window, flag threshold, suspension length) live in the
 * settings document the admin edits in the app — see
 * services/deletionSettings. They are read at request time in the
 * handlers below, never cached here, so a saved change applies at once.
 * There is no hardcoded day count in this file anymore.
 */

/**
 * Locked-out account deletion request. The in-app Privacy delete needs a
 * session, so a user who cannot sign in uses this flow instead.
 *
 * Two paths, picked by `cannotAccessEmail`:
 * - Email-access path: a confirmation link goes to the registered email;
 *   clicking it schedules the deletion.
 * - Lost-email path: the request goes to the owner's inbox with the
 *   account's real details, so the owner can judge the claim; the owner's
 *   Approve click schedules the deletion.
 *
 * The response is always the same generic message, whether or not an
 * account exists for the email — never reveal that. The same generic
 * answer covers a refused request (blocked contact, or an account that
 * has been active too recently): silence, not an error, so nothing about
 * the account leaks. The confirmation/review emails are best-effort
 * (logged on failure, never an error): a failed send must not turn the
 * generic answer into an error that reveals an eligible account exists.
 *
 * Two guards live here as well: a new request never displaces an
 * already-scheduled deletion (only the owner signing in, or an admin,
 * can cancel one), and the contact email gets its own verification link
 * — a flag on the request only counts as a strike once the requester
 * proves they control that address.
 */
export const requestDeletion = asyncHandler<unknown, unknown, RequestDeletionInput>(
  async (req, res) => {
    // Checked before the user lookup so the response cannot reveal whether
    // an email is registered (same rule as forgot-password).
    if (!isMailConfigured()) {
      throw new AppError('Account deletion requests are not available right now', 503);
    }

    const { email, contactEmail, name, recipe, deleteRecipes, cannotAccessEmail } =
      req.body;
    // A contact email that hit the abuse-flag threshold (or belongs to a
    // suspended account) may not submit new requests. The answer stays the
    // generic one, so the block is never revealed.
    const settings = await getDeletionSettings();
    const contactBlocked = await isContactBlockedFromRequests(contactEmail);
    const user = await User.findOne({ email });
    // A deletion request is for an abandoned account: the account must
    // have been inactive (no sign-in) for the inactivity window. An
    // active account's owner signs in and uses the in-app Privacy delete
    // instead. No last sign-in on record falls back to the creation date.
    const lastActive = user?.lastSignInAt ?? user?.createdAt;
    const inactive =
      !!lastActive &&
      lastActive.getTime() <= Date.now() - settings.inactivityDays * DAY_MS;
    if (user && !contactBlocked && inactive) {
      // A scheduled deletion stands: a new public request must never
      // displace an approved deletion. Only the owner (signing in) or an
      // admin (from the deletion-requests page) can cancel one.
      const hasScheduled = await DeletionRequest.exists({
        user: user._id,
        status: 'scheduled',
      });
      if (hasScheduled) {
        logger.info(
          { userId: String(user._id) },
          'New deletion request ignored: a scheduled deletion already exists'
        );
      } else {
        // A new request supersedes any earlier live one for this user —
        // but only the unapproved ones (see cancelPendingDeletionsForUser).
        await cancelPendingDeletionsForUser(String(user._id), {
          includeScheduled: false,
        });

        const token = randomBytes(32).toString('hex');
        const tokenHash = createHash('sha256').update(token).digest('hex');
        const expires = new Date(Date.now() + settings.tokenTtlDays * DAY_MS);

        // The contact address must be verified before a flag on this
        // request can count as a strike: the requester proves they
        // control it by clicking the link below. Single-use, same TTL.
        const contactToken = randomBytes(32).toString('hex');
        const contactVerifyTokenHash = createHash('sha256')
          .update(contactToken)
          .digest('hex');
        const contactVerifyTokenExpires = new Date(
          Date.now() + settings.tokenTtlDays * DAY_MS
        );
        const contactVerifyUrl = `${frontendBaseUrl()}/verify-contact-email?token=${contactToken}`;

        if (cannotAccessEmail) {
          // The victim gets their own token, separate from the owner's
          // approve token: a report link that falls into the wrong hands
          // must not double as an approve link, and vice versa.
          const reportToken = randomBytes(32).toString('hex');
          const reportTokenHash = createHash('sha256').update(reportToken).digest('hex');
          const created = await DeletionRequest.create({
            user: user._id,
            requesterId: req.user ? new Types.ObjectId(req.user.sub) : undefined,
            contactEmail,
            claimedName: name,
            claimedRecipe: recipe || undefined,
            deleteRecipes,
            status: 'pending-approval',
            approveTokenHash: tokenHash,
            approveTokenExpires: expires,
            reportTokenHash,
            reportTokenExpiresAt: expires,
            contactVerifyTokenHash,
            contactVerifyTokenExpires,
          });
          const approveUrl = `${frontendBaseUrl()}/approve-deletion?token=${token}`;
          const details = await buildDeletionReviewDetails(user, {
            claimedName: name,
            claimedRecipe: recipe || undefined,
            contactEmail,
            deleteRecipes,
            requesterId: created.requesterId
              ? String(created.requesterId)
              : undefined,
          });
          // A failed review send is logged, never an error for the
          // requester: the request is created either way, and an error
          // here would reveal that an eligible account exists.
          try {
            await sendDeletionReviewEmail(
              ownerInbox(),
              {
                ...details,
                contactEmailVerified: false,
                priorFlags: await countAbuseFlags(contactEmail),
                priorRequests: await countRequestsByContact(
                  contactEmail,
                  String(created._id)
                ),
              },
              approveUrl,
              settings
            );
          } catch (err) {
            logger.error({ err }, 'Deletion review email to owner failed');
          }
          // The victim notice is a notification, not the request itself:
          // a failed send is logged, never an error for the requester.
          try {
            const reportUrl = `${frontendBaseUrl()}/report-deletion?token=${reportToken}`;
            await sendDeletionReportNoticeToVictim(user.email, user.name, reportUrl, settings);
          } catch (err) {
            logger.error({ err }, 'Deletion report notice email to account owner failed');
          }
        } else {
          await DeletionRequest.create({
            user: user._id,
            requesterId: req.user ? new Types.ObjectId(req.user.sub) : undefined,
            contactEmail,
            claimedName: name,
            claimedRecipe: recipe || undefined,
            deleteRecipes,
            status: 'pending-confirmation',
            confirmTokenHash: tokenHash,
            confirmTokenExpires: expires,
            contactVerifyTokenHash,
            contactVerifyTokenExpires,
          });
          const confirmUrl = `${frontendBaseUrl()}/confirm-deletion?token=${token}`;
          // Same best-effort rule as the review email above: a failed
          // confirm send must not turn into an error that reveals the
          // account exists.
          try {
            await sendDeletionConfirmEmail(user.email, confirmUrl, settings);
          } catch (err) {
            logger.error({ err }, 'Deletion confirmation email failed');
          }
        }

        // Best-effort like the victim notice: a failed verification send
        // is logged, never an error for the requester — and the request
        // is already created either way. An unverified contact simply
        // earns no strikes if the request is later flagged.
        try {
          await sendContactVerifyEmail(contactEmail, contactVerifyUrl, settings);
        } catch (err) {
          logger.error({ err }, 'Contact verification email failed');
        }
      }
    }
    // Always the same answer: never reveal whether the email is registered.
    res.json({
      success: true,
      message:
        'Request received. If an account exists for that email, check your inbox for next steps — if you cannot access that inbox, your request has been sent for review instead.',
    });
  }
);

/**
 * What the requester sees next after their contact email is verified.
 * The request itself is unchanged by verifying — this is only the
 * explanation shown on the verification page.
 */
function verifyNextStep(status: string): string {
  if (status === 'pending-approval') {
    return 'This request is waiting for an admin to review it.';
  }
  if (status === 'pending-confirmation') {
    return 'The account owner still needs to confirm the request from their email.';
  }
  return 'This request is no longer active.';
}

/**
 * Verify the contact email on a deletion request. The requester proves
 * they control the address by clicking the link sent to it — only then
 * can a flag on the request count as a strike toward suspension (see
 * accountDeletion.ts).
 *
 * The link is usable signed out or as the admin. A signed-in non-admin
 * is refused (409) before any token lookup, so the refusal can never
 * consume the token — the same token still verifies afterwards. The
 * token hash is kept after verifying (only the expiry is cleared): a
 * repeat click then answers "already used" instead of "invalid", and
 * reuse is still impossible because the verified flag blocks it.
 * No resend in this round; the requester submits a new request instead.
 */
export const verifyContactEmail = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    if (req.user && req.user.role !== 'admin') {
      throw AppError.conflict(
        'You are signed in. Sign out and open this link again to verify the contact email.'
      );
    }
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      contactVerifyTokenHash: tokenHash,
    }).select('+contactVerifyTokenHash +contactVerifyTokenExpires');
    if (!request) {
      throw AppError.badRequest('Invalid verification link.');
    }
    if (request.contactEmailVerified) {
      throw AppError.badRequest('This verification link has already been used.');
    }
    if (
      !request.contactVerifyTokenExpires ||
      request.contactVerifyTokenExpires.getTime() <= Date.now()
    ) {
      throw AppError.badRequest('This verification link has expired.');
    }
    request.contactEmailVerified = true;
    request.contactVerifyTokenExpires = undefined;
    await request.save();
    const account = request.user
      ? await User.findById(request.user).select('email').lean()
      : null;
    res.json({
      success: true,
      message: 'Contact email verified.',
      details: {
        accountEmail: account ? account.email : null,
        contactEmail: request.contactEmail,
        status: request.status,
        nextStep: verifyNextStep(request.status),
      },
    });
  }
);

/**
 * The account's real details next to what the requester claimed — the same
 * shape the owner's review email carries. Shared by the review email
 * (requestDeletion) and the review page (previewDeletionRequest).
 */
export async function buildDeletionReviewDetails(
  user: UserDocument,
  claimed: {
    claimedName: string;
    claimedRecipe?: string;
    contactEmail: string;
    deleteRecipes: boolean;
    requesterId?: string;
  }
): Promise<DeletionReviewDetails> {
  const [recipes, mealPlanCount, groceryListCount, requester] = await Promise.all([
    Recipe.find({ createdBy: user._id }).select('title').lean(),
    MealPlan.countDocuments({ user: user._id }),
    GroceryList.countDocuments({ user: user._id }),
    claimed.requesterId
      ? User.findById(claimed.requesterId).select('email').lean()
      : Promise.resolve(null),
  ]);
  return {
    accountEmail: user.email,
    accountName: user.name,
    createdAt: user.createdAt,
    lastSignInAt: user.lastSignInAt,
    recipeCount: recipes.length,
    recipeTitles: recipes.map((r) => r.title),
    mealPlanCount,
    groceryListCount,
    pantryItemCount: user.pantry?.length ?? 0,
    claimedName: claimed.claimedName,
    claimedRecipe: claimed.claimedRecipe,
    contactEmail: claimed.contactEmail,
    deleteRecipes: claimed.deleteRecipes,
    requesterId: claimed.requesterId,
    requesterEmail: requester?.email,
  };
}

/**
 * When a deletion confirmation / approval link fails, say what actually
 * happened instead of a generic "invalid or expired". A link can fail
 * because the token is unknown, because it expired, because the request
 * was already approved/confirmed, because the owner declined it, or
 * because the owner signed in and the request was cancelled. The token
 * is unguessable, so revealing the request's state to whoever holds it
 * is safe.
 *
 * `retryable` tells the frontend whether a "request again" button makes
 * sense: true when the user needs to submit a new request (unknown,
 * expired, or cancelled), false when the deletion is already scheduled
 * or the account is already gone.
 */
async function deletionLinkFailure(
  tokenHash: string,
  kind: 'confirm' | 'approve' | 'report'
): Promise<{ message: string; retryable: boolean }> {
  const label =
    kind === 'confirm' ? 'confirmation' : kind === 'approve' ? 'approval' : 'report';
  let request: DeletionRequestDocument | null;
  let expires: Date | undefined;
  if (kind === 'confirm') {
    request = await DeletionRequest.findOne({ confirmTokenHash: tokenHash }).select(
      '+confirmTokenHash +confirmTokenExpires'
    );
    expires = request?.confirmTokenExpires;
  } else if (kind === 'approve') {
    request = await DeletionRequest.findOne({ approveTokenHash: tokenHash }).select(
      '+approveTokenHash +approveTokenExpires'
    );
    expires = request?.approveTokenExpires;
  } else {
    request = await DeletionRequest.findOne({ reportTokenHash: tokenHash }).select(
      '+reportTokenHash +reportTokenExpiresAt'
    );
    expires = request?.reportTokenExpiresAt;
  }
  if (!request) return { message: `Invalid or expired ${label} link`, retryable: true };
  if (request.status === 'cancelled') {
    return {
      message:
        'This deletion request was cancelled because the account owner signed in. Submit a new request if the account should still be deleted.',
      retryable: true,
    };
  }
  if (request.status === 'rejected') {
    return {
      message:
        'This deletion request was declined by the account owner. Submit a new request if the account should still be deleted.',
      retryable: true,
    };
  }
  if (request.status === 'flagged') {
    return {
      message:
        'This deletion request was flagged as abuse by the account owner. Submit a new request if the account should still be deleted.',
      retryable: true,
    };
  }
  if (request.status === 'scheduled') {
    const when = request.deleteAt
      ? ` on ${request.deleteAt.toISOString().slice(0, 10)}`
      : '';
    return {
      message: `This deletion request was already approved. The account is scheduled for deletion${when}.`,
      retryable: false,
    };
  }
  if (request.status === 'completed') {
    return { message: 'This account has already been deleted.', retryable: false };
  }
  if (expires && expires.getTime() <= Date.now()) {
    return {
      message: `This ${label} link has expired. Submit a new deletion request.`,
      retryable: true,
    };
  }
  return { message: `Invalid or expired ${label} link`, retryable: true };
}

/**
 * Confirm a deletion request from the email-access path. The link click is
 * the verification, so this schedules the deletion: deleteAt is now + the
 * grace period. The token is single-use. Signing in before deleteAt cancels it.
 */
export const confirmDeletion = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      confirmTokenHash: tokenHash,
      confirmTokenExpires: { $gt: new Date() },
      status: 'pending-confirmation',
    }).select('+confirmTokenHash +confirmTokenExpires');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'confirm');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }

    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to do.
      request.status = 'completed';
      await request.save();
      res.json({
        success: true,
        message: 'This account has already been deleted.',
      });
      return;
    }

    const settings = await getDeletionSettings();
    request.status = 'scheduled';
    request.deleteAt = new Date(Date.now() + settings.graceDays * DAY_MS);
    request.confirmTokenHash = undefined;
    request.confirmTokenExpires = undefined;
    await request.save();
    res.json({
      success: true,
      message:
        'Your account deletion is scheduled. Signing in at any point before the deletion date cancels it.',
      deleteAt: request.deleteAt.toISOString(),
    });
  }
);

/**
 * Approve a deletion request from the lost-email path (owner's Approve
 * button on the review page). On approval the app sends two emails: one
 * to the requesting (contact) email — no sign-in link, the requester
 * cannot sign in — and one to the registered email WITH a sign-in link,
 * so the real owner can sign in and cancel the deletion.
 */
export const approveDeletion = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    if (!isMailConfigured()) {
      throw new AppError('Account deletion requests are not available right now', 503);
    }
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      approveTokenHash: tokenHash,
      approveTokenExpires: { $gt: new Date() },
      status: 'pending-approval',
    }).select('+approveTokenHash +approveTokenExpires');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'approve');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }

    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to do.
      request.status = 'completed';
      await request.save();
      res.json({
        success: true,
        message: 'This account has already been deleted.',
      });
      return;
    }

    const settings = await getDeletionSettings();
    request.status = 'scheduled';
    request.deleteAt = new Date(Date.now() + settings.graceDays * DAY_MS);
    request.approveTokenHash = undefined;
    request.approveTokenExpires = undefined;
    request.reportTokenHash = undefined;
    request.reportTokenExpiresAt = undefined;
    await request.save();

    // The approval is already saved above: a failed notification email must
    // never turn it into an error page for the owner. Log and continue.
    try {
      await sendDeletionApprovedToRequester(request.contactEmail, request.deleteAt);
    } catch (err) {
      logger.error({ err }, 'Approval receipt email to requester failed');
    }
    try {
      await sendDeletionApprovedToAccountOwner(
        user.email,
        request.deleteAt,
        `${frontendBaseUrl()}/login`
      );
    } catch (err) {
      logger.error({ err }, 'Approval warning email to account owner failed');
    }
    res.json({
      success: true,
      // No email claim here: the notifications above are best-effort, and
      // the message must stay true whether or not they were delivered.
      message: 'Deletion approved. The account is scheduled for deletion.',
      deleteAt: request.deleteAt.toISOString(),
    });
  }
);

/**
 * Show the owner what a lost-email deletion request asks for, so the
 * review page can display the details before any decision is made. The
 * link no longer approves on load: nothing changes until the owner picks
 * Approve or Disapprove.
 */
export const previewDeletionRequest = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      approveTokenHash: tokenHash,
      approveTokenExpires: { $gt: new Date() },
      status: 'pending-approval',
    }).select('+approveTokenHash +approveTokenExpires');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'approve');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }
    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to review.
      request.status = 'completed';
      await request.save();
      const failure = await deletionLinkFailure(tokenHash, 'approve');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }
    // How many times this requester has been flagged before, and how many
    // requests they have submitted before, so the owner can spot a repeat
    // offender at a glance. The live policy values ride along so the page
    // never hardcodes a day count: the hint renders the grace period, and
    // the flag outcome renders the threshold and suspension length.
    const details = await buildDeletionReviewDetails(user, {
      claimedName: request.claimedName,
      claimedRecipe: request.claimedRecipe,
      contactEmail: request.contactEmail,
      deleteRecipes: request.deleteRecipes,
      requesterId: request.requesterId ? String(request.requesterId) : undefined,
    });
    const settings = await getDeletionSettings();
    res.json({
      success: true,
      request: {
        ...details,
        contactEmailVerified: request.contactEmailVerified,
        priorFlags: await countAbuseFlags(request.contactEmail),
        priorRequests: await countRequestsByContact(
          request.contactEmail,
          String(request._id)
        ),
        graceDays: settings.graceDays,
        tokenTtlDays: settings.tokenTtlDays,
        flagThreshold: settings.flagThreshold,
        suspensionDays: settings.suspensionDays,
      },
    });
  }
);

/**
 * Decline a lost-email deletion request from the review page. The request
 * is closed as `rejected`, the token is spent, and the requester is told
 * nothing will be deleted. The decline email is best-effort, like the
 * approval emails: a failed send is logged, never an error page.
 */
export const rejectDeletion = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      approveTokenHash: tokenHash,
      approveTokenExpires: { $gt: new Date() },
      status: 'pending-approval',
    }).select('+approveTokenHash +approveTokenExpires');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'approve');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }

    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to do.
      request.status = 'completed';
      await request.save();
      res.json({
        success: true,
        message: 'This account has already been deleted.',
      });
      return;
    }

    request.status = 'rejected';
    request.approveTokenHash = undefined;
    request.approveTokenExpires = undefined;
    request.reportTokenHash = undefined;
    request.reportTokenExpiresAt = undefined;
    await request.save();

    try {
      await sendDeletionDeclinedToRequester(request.contactEmail);
    } catch (err) {
      logger.error({ err }, 'Decline email to requester failed');
    }
    res.json({
      success: true,
      message: 'Deletion request declined. The account will not be deleted.',
    });
  }
);

/**
 * Flag a lost-email deletion request as abuse from the review page. The
 * request is closed (nothing is deleted) and the requester earns a strike:
 * at the configured threshold their own account is suspended for the
 * configured suspension length (see accountDeletion.ts). The flag lives
 * on the requester's account — a suspended user sees the flag at sign-in,
 * with how to report a wrong flag. No email is sent for a flag: the owner
 * is the one flagging, and the requester is not tipped off.
 */
export const flagDeletion = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      approveTokenHash: tokenHash,
      approveTokenExpires: { $gt: new Date() },
      status: 'pending-approval',
    }).select('+approveTokenHash +approveTokenExpires');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'approve');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }

    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to do.
      request.status = 'completed';
      await request.save();
      res.json({
        success: true,
        message: 'This account has already been deleted.',
      });
      return;
    }

    // A strike attaches only to a requester who proved they control the
    // contact email. Flagging an unverified contact would let anyone get
    // a stranger suspended by naming their address — so the request
    // cannot be flagged at all until it is verified; the admin's path
    // for it is Disapprove, which closes it without a strike.
    if (!request.contactEmailVerified) {
      throw AppError.badRequest(
        "This request's contact email hasn't been verified, so it can't be flagged as abuse. Disapprove it instead."
      );
    }

    request.status = 'flagged';
    request.approveTokenHash = undefined;
    request.approveTokenExpires = undefined;
    request.reportTokenHash = undefined;
    request.reportTokenExpiresAt = undefined;
    await request.save();

    const suspended = await suspendRequesterForAbuse(request.contactEmail);
    // The live threshold / suspension length, so the page states the
    // suspension in the admin's own numbers, not hardcoded ones.
    const settings = await getDeletionSettings();
    res.json({
      success: true,
      message: 'Deletion request flagged as abuse. The account will not be deleted.',
      suspended,
      flagThreshold: settings.flagThreshold,
      suspensionDays: settings.suspensionDays,
    });
  }
);

/**
 * Report a lost-email deletion request as false, from the link in the
 * notice email sent to the account's registered address. The victim is
 * the one reporting, so this is the mirror of the owner's Flag button:
 * the request is closed (nothing is deleted) and the requester earns a
 * strike — at the configured threshold their own account is suspended
 * for the configured suspension length (see accountDeletion.ts). No email
 * is sent for a report: the owner already has the review email, and the
 * requester is not tipped off.
 */
export const reportDeletion = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      reportTokenHash: tokenHash,
      reportTokenExpiresAt: { $gt: new Date() },
      status: 'pending-approval',
    }).select('+reportTokenHash +reportTokenExpiresAt');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'report');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }

    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to do.
      request.status = 'completed';
      await request.save();
      res.json({
        success: true,
        message: 'This account has already been deleted.',
      });
      return;
    }

    // The victim is protected either way — nothing is deleted — but a
    // strike attaches only to a verified contact. An unverified contact
    // may be anyone, so the request is declined, not flagged: no strike,
    // no suspension check, and the tokens are spent like a decline.
    if (!request.contactEmailVerified) {
      request.status = 'rejected';
      request.approveTokenHash = undefined;
      request.approveTokenExpires = undefined;
      request.reportTokenHash = undefined;
      request.reportTokenExpiresAt = undefined;
      await request.save();
      res.json({
        success: true,
        message:
          'Thanks — this deletion request has been cancelled. The contact email was never verified, so the request was declined instead of flagged as abuse.',
        suspended: false,
      });
      return;
    }

    request.status = 'flagged';
    request.approveTokenHash = undefined;
    request.approveTokenExpires = undefined;
    request.reportTokenHash = undefined;
    request.reportTokenExpiresAt = undefined;
    await request.save();

    const suspended = await suspendRequesterForAbuse(request.contactEmail);
    const settings = await getDeletionSettings();
    res.json({
      success: true,
      message: 'Thanks — this deletion request has been cancelled and reported.',
      suspended,
      flagThreshold: settings.flagThreshold,
      suspensionDays: settings.suspensionDays,
    });
  }
);

/**
 * Show the victim what a lost-email deletion request asks for, so the
 * report page can display the account before any decision is made. Same
 * details shape as the owner's review page — nothing changes until the
 * victim picks "Report this request as false".
 */
export const previewReportDeletion = asyncHandler<unknown, unknown, DeletionTokenInput>(
  async (req, res) => {
    const { token } = req.body;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const request = await DeletionRequest.findOne({
      reportTokenHash: tokenHash,
      reportTokenExpiresAt: { $gt: new Date() },
      status: 'pending-approval',
    }).select('+reportTokenHash +reportTokenExpiresAt');
    if (!request) {
      const failure = await deletionLinkFailure(tokenHash, 'report');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }
    const user = await User.findById(request.user);
    if (!user) {
      // Already gone (e.g. deleted via the Privacy page): nothing to review.
      request.status = 'completed';
      await request.save();
      const failure = await deletionLinkFailure(tokenHash, 'report');
      throw AppError.badRequest(failure.message, { retryable: failure.retryable });
    }
    const details = await buildDeletionReviewDetails(user, {
      claimedName: request.claimedName,
      claimedRecipe: request.claimedRecipe,
      contactEmail: request.contactEmail,
      deleteRecipes: request.deleteRecipes,
      requesterId: request.requesterId ? String(request.requesterId) : undefined,
    });
    // Same live policy values as the owner's preview: the report page's
    // suspension outcome states them in the admin's own numbers too.
    const settings = await getDeletionSettings();
    res.json({
      success: true,
      request: {
        ...details,
        contactEmailVerified: request.contactEmailVerified,
        priorFlags: await countAbuseFlags(request.contactEmail),
        priorRequests: await countRequestsByContact(
          request.contactEmail,
          String(request._id)
        ),
        graceDays: settings.graceDays,
        tokenTtlDays: settings.tokenTtlDays,
        flagThreshold: settings.flagThreshold,
        suspensionDays: settings.suspensionDays,
      },
    });
  }
);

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
      await sendPasswordResetEmail(user.email, resetUrl);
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
    }).select('+passwordResetToken +passwordResetExpires');
    if (!user) throw AppError.badRequest('Invalid or expired reset link');

    // The pre-save hook hashes the new password; clearing the token fields
    // makes the link single-use. Bumping tokenVersion invalidates every JWT
    // issued before this reset, so a token stolen earlier stops working.
    user.password = password;
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();

    res.json({ success: true, message: 'Password reset. Sign in with your new password.' });
  }
);
