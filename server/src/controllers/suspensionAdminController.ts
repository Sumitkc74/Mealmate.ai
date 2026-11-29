import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { User } from '../models/User';
import {
  countAbuseFlags,
  isContactBlockedFromRequests,
  liftSuspension,
  listBlockedContacts,
  listSuspendedUsers,
  recordAbuseUnblock,
} from '../services/accountDeletion';
import type { AdminEmailInput } from '../validators/adminSchemas';

/**
 * Admin suspension management (admin only). Until this existed, the only
 * way to lift a suspension or unblock a contact was a hand edit in
 * MongoDB Atlas — now the admin does it in the app.
 */

/** Accounts currently suspended, soonest to lift first. */
export const getSuspendedUsers = asyncHandler(async (_req, res) => {
  const suspendedUsers = await listSuspendedUsers();
  res.json({ success: true, suspendedUsers });
});

/**
 * Lift a suspension. The account can sign in again, and the strikes so
 * far are forgiven (see liftSuspension) — without that, one more flag
 * would re-suspend instantly, which would make the lift meaningless for
 * the mistaken-flag case it exists for.
 */
export const liftSuspensionHandler = asyncHandler<
  unknown,
  unknown,
  AdminEmailInput
>(async (req, res) => {
  const user = await User.findOne({ email: req.body.email }).select(
    '+suspendedUntil'
  );
  if (!user) throw AppError.notFound('No account with that email.');
  if (!user.suspendedUntil || user.suspendedUntil.getTime() <= Date.now()) {
    throw AppError.badRequest('That account is not currently suspended.');
  }
  await liftSuspension(user);
  res.json({
    success: true,
    user: { id: String(user._id), email: user.email, name: user.name, suspended: false },
  });
});

/** Unregistered contact emails blocked from new deletion requests. */
export const getBlockedContacts = asyncHandler(async (_req, res) => {
  const blockedContacts = await listBlockedContacts();
  res.json({ success: true, blockedContacts });
});

/**
 * Unblock a contact: forgive its flags so far (recordAbuseUnblock). The
 * flagged requests stay as the audit trail — only the count restarts, so
 * a later new flag starts fresh instead of instantly re-blocking.
 */
export const unblockContactHandler = asyncHandler<
  unknown,
  unknown,
  AdminEmailInput
>(async (req, res) => {
  const { email } = req.body;
  const registered = await User.findOne({ email }).select('_id');
  if (registered) {
    throw AppError.badRequest(
      'That email belongs to a registered account — lift its suspension instead.'
    );
  }
  if (!(await isContactBlockedFromRequests(email))) {
    throw AppError.badRequest('That contact is not currently blocked.');
  }
  await recordAbuseUnblock(email);
  res.json({
    success: true,
    contact: {
      contactEmail: email,
      blocked: false,
      flagCount: await countAbuseFlags(email),
    },
  });
});
