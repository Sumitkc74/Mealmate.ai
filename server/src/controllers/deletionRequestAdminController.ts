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
 */
export const cancelDeletionHandler = asyncHandler<
  unknown,
  unknown,
  AdminRequestIdInput
>(async (req, res) => {
  const request = await DeletionRequest.findById(req.body.requestId);
  if (!request) throw AppError.notFound('No deletion request with that id.');
  if (request.status !== 'scheduled') {
    throw AppError.badRequest('Only a scheduled deletion can be cancelled.');
  }
  request.status = 'cancelled';
  await request.save();
  res.json({
    success: true,
    request: { id: String(request._id), status: request.status },
  });
});
