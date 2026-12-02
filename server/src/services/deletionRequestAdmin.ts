import { DeletionRequest, type DeletionRequestStatus } from '../models/DeletionRequest';
import { User } from '../models/User';

/** One scheduled self-deletion, as the admin list shows it. */
export interface DeletionRequestSummary {
  id: string;
  /** Null when the account is already gone (deleted directly, or the sweep). */
  accountEmail: string | null;
  accountDeleted: boolean;
  status: DeletionRequestStatus;
  createdAt: string;
  updatedAt: string;
  /** Set once the request is scheduled. */
  deleteAt: string | null;
  /** The recipe choice made when the deletion was scheduled. */
  deleteRecipes: boolean;
  /** True while the restore hold is in force: the sweep skips the request until an admin releases it. */
  heldForReview: boolean;
  /** True once a sweep worker has claimed the request — past cancelling. */
  claimed: boolean;
}

/**
 * All scheduled self-deletions, newest first, capped at 100. There are
 * only a handful in practice, so a plain list (no cursor) is enough; the
 * cap is a guard against an unbounded response.
 */
export async function listDeletionRequests(
  status?: DeletionRequestStatus
): Promise<DeletionRequestSummary[]> {
  const requests = await DeletionRequest.find(status ? { status } : {})
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  const userIds = [...new Set(requests.map((r) => String(r.user)))];
  const users = await User.find({ _id: { $in: userIds } })
    .select('email')
    .lean();
  const emailById = new Map(users.map((u) => [String(u._id), u.email]));
  return requests.map((r) => ({
    id: String(r._id),
    accountEmail: emailById.get(String(r.user)) ?? null,
    accountDeleted: !emailById.has(String(r.user)),
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deleteAt: r.deleteAt ? r.deleteAt.toISOString() : null,
    deleteRecipes: r.deleteRecipes,
    heldForReview: r.heldForReview ?? false,
    claimed: r.claimedAt != null,
  }));
}
