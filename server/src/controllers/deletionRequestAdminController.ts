import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { DeletionRequest, type DeletionRequestStatus } from '../models/DeletionRequest';
import { listDeletionRequests } from '../services/deletionRequestAdmin';
import { parsePagination } from '../utils/pagination';
import type { AdminRequestIdInput } from '../validators/adminSchemas';

/**
 * Admin deletion-request list: the self-service deletions users
 * scheduled from the Privacy page. The list is visibility only, except
 * cancelling a scheduled deletion below.
 */
export const getDeletionRequests = asyncHandler(async (req, res) => {
  const query = req.query as Record<string, string | undefined>;
  const { items: requests, total, limit, offset } = await listDeletionRequests(
    query.status as DeletionRequestStatus | undefined,
    parsePagination(query, 100)
  );
  res.json({ success: true, requests, total, limit, offset });
});

/**
 * Release a held deletion (admin only): clear the restore hold so the
 * sweep can process the request on its normal schedule. The hold is
 * what a backup restore puts on every imported `scheduled` /
 * `deleting` request — the sweep cannot act on a deletion decision
 * the restore could not see — so releasing is the admin's explicit
 * say-so that this deletion may proceed.
 *
 * Idempotent: releasing a request that is not held succeeds with the
 * request as it stands. A null result is answered from the live
 * state: 404 when the request does not exist.
 */
export const releaseDeletionHandler = asyncHandler(async (req, res) => {
  const { id } = req.params as { id: string };
  const request = await DeletionRequest.findOneAndUpdate(
    { _id: id, heldForReview: true },
    { $set: { heldForReview: false } },
    { new: true }
  );
  if (!request) {
    const existing = await DeletionRequest.findById(id);
    if (!existing) throw AppError.notFound('No deletion request with that id.');
    res.json({
      success: true,
      request: {
        id: String(existing._id),
        status: existing.status,
        heldForReview: false,
      },
    });
    return;
  }
  res.json({
    success: true,
    request: {
      id: String(request._id),
      status: request.status,
      heldForReview: false,
    },
  });
});
/**
 * Cancel a deletion (admin only). The owner can also cancel a scheduled
 * deletion themselves by signing in and recovering
 * (POST /api/auth/cancel-deletion).
 *
 * Two states are cancellable: 'scheduled', and a restore-held
 * 'deleting' request no worker has claimed (heldForReview with no
 * claimedAt — an imported request the backup may have predated a
 * cancellation of). A claimed 'deleting' request is the sweep's point
 * of no return and is never cancellable here.
 *
 * The cancel is ONE atomic update whose filter carries both guards —
 * the same race as the owner recover: a read-then-save could overwrite
 * the sweep's claim and report success while the account is still
 * deleted. A null result is answered from the live state: 404 when the
 * request does not exist, 400 otherwise.
 */
export const cancelDeletionHandler = asyncHandler<
  unknown,
  unknown,
  AdminRequestIdInput
>(async (req, res) => {
  const request = await DeletionRequest.findOneAndUpdate(
    {
      _id: req.body.requestId,
      $or: [
        { status: 'scheduled' },
        {
          status: 'deleting',
          heldForReview: true,
          $or: [{ claimedAt: { $exists: false } }, { claimedAt: null }],
        },
      ],
    },
    { $set: { status: 'cancelled', heldForReview: false } },
    { new: true }
  );
  if (!request) {
    const existing = await DeletionRequest.findById(req.body.requestId);
    if (!existing) throw AppError.notFound('No deletion request with that id.');
    throw AppError.badRequest(
      'Only a scheduled deletion, or a held deleting request no worker has claimed, can be cancelled.'
    );
  }
  res.json({
    success: true,
    request: { id: String(request._id), status: request.status },
  });
});
