import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { DeletionRequest, type DeletionRequestStatus } from '../models/DeletionRequest';
import { listDeletionRequests } from '../services/deletionRequestAdmin';
import type { AdminRequestIdInput } from '../validators/adminSchemas';

/**
 * Admin deletion-request list: the self-service deletions users
 * scheduled from the Privacy page. The list is visibility only, except
 * cancelling a scheduled deletion below.
 */
export const getDeletionRequests = asyncHandler(async (req, res) => {
  const query = req.query as Record<string, string | undefined>;
  const requests = await listDeletionRequests(
    query.status as DeletionRequestStatus | undefined
  );
  res.json({ success: true, requests });
});

/**
 * Cancel a scheduled deletion (admin only). The owner can also cancel it
 * themselves by signing in and recovering (POST /api/auth/cancel-deletion).
 * Anything that is not scheduled cannot be cancelled this way.
 *
 * The cancel is ONE atomic update filtered on status 'scheduled' — the
 * same race as the owner recover: a read-then-save could overwrite the
 * sweep's 'deleting' claim and report success while the account is
 * still deleted. A null result is answered from the live state: 404
 * when the request does not exist, 400 naming the actual status
 * otherwise.
 */
export const cancelDeletionHandler = asyncHandler<
  unknown,
  unknown,
  AdminRequestIdInput
>(async (req, res) => {
  const request = await DeletionRequest.findOneAndUpdate(
    { _id: req.body.requestId, status: 'scheduled' },
    { $set: { status: 'cancelled' } },
    { new: true }
  );
  if (!request) {
    const existing = await DeletionRequest.findById(req.body.requestId);
    if (!existing) throw AppError.notFound('No deletion request with that id.');
    throw AppError.badRequest('Only a scheduled deletion can be cancelled.');
  }
  res.json({
    success: true,
    request: { id: String(request._id), status: request.status },
  });
});
