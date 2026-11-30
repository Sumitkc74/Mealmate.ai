import { createHash, randomBytes } from 'node:crypto';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { DeletionRequest, type DeletionRequestStatus } from '../models/DeletionRequest';
import { User } from '../models/User';
import { buildDeletionReviewDetails } from './authController';
import {
  countAbuseFlags,
  countRequestsByContact,
} from '../services/accountDeletion';
import { DAY_MS, getDeletionSettings } from '../services/deletionSettings';
import { listDeletionRequests } from '../services/deletionRequestAdmin';
import {
  frontendBaseUrl,
  isMailConfigured,
  ownerInbox,
  sendDeletionReviewEmail,
} from '../services/mailer';
import type { AdminRequestIdInput } from '../validators/adminSchemas';

/**
 * Admin deletion-request list. Until this existed the only way to see a
 * request was the review email — a missed email meant a request nobody
 * knew about. The list is visibility only: decisions still go through
 * the token-based review page, except re-send (below).
 */
export const getDeletionRequests = asyncHandler(async (req, res) => {
  const query = req.query as Record<string, string | undefined>;
  const requests = await listDeletionRequests(
    query.status as DeletionRequestStatus | undefined
  );
  res.json({ success: true, requests });
});

/**
 * Re-send the review email for a request awaiting review. The raw
 * approve token is never stored (only its hash), so a re-send must
 * rotate the token: a fresh 32-byte token is generated, its hash +
 * new expiry replace the old ones, and the review email carries the
 * new link — the old link stops working. The victim's separate report
 * token is untouched: the victim already holds that link, and this
 * re-send is only about the owner's review email.
 */
export const resendDeletionReviewHandler = asyncHandler<
  unknown,
  unknown,
  AdminRequestIdInput
>(async (req, res) => {
  if (!isMailConfigured()) {
    throw new AppError(
      'Account deletion requests are not available right now',
      503
    );
  }
  const request = await DeletionRequest.findById(req.body.requestId);
  if (!request) throw AppError.notFound('No deletion request with that id.');
  if (request.status !== 'pending-approval') {
    throw AppError.badRequest(
      'Only a request awaiting review can have its review email re-sent.'
    );
  }
  const user = await User.findById(request.user);
  if (!user) {
    throw AppError.badRequest('The account for this request no longer exists.');
  }
  const settings = await getDeletionSettings();
  const token = randomBytes(32).toString('hex');
  request.approveTokenHash = createHash('sha256')
    .update(token)
    .digest('hex');
  request.approveTokenExpires = new Date(
    Date.now() + settings.tokenTtlDays * DAY_MS
  );
  await request.save();
  const approveUrl = `${frontendBaseUrl()}/approve-deletion?token=${token}`;
  const details = await buildDeletionReviewDetails(user, {
    claimedName: request.claimedName,
    claimedRecipe: request.claimedRecipe,
    contactEmail: request.contactEmail,
    deleteRecipes: request.deleteRecipes,
  });
  await sendDeletionReviewEmail(
    ownerInbox(),
    {
      ...details,
      priorFlags: await countAbuseFlags(request.contactEmail),
      priorRequests: await countRequestsByContact(
        request.contactEmail,
        String(request._id)
      ),
    },
    approveUrl,
    settings
  );
  res.json({
    success: true,
    request: { id: String(request._id), status: request.status },
  });
});
