import { DeletionRequest, type DeletionRequestStatus } from '../models/DeletionRequest';
import { User } from '../models/User';
import { countAbuseFlags } from './accountDeletion';

/** One deletion request, as the admin list shows it. */
export interface DeletionRequestSummary {
  id: string;
  /** Null when the account is already gone (Privacy-page delete or the sweep). */
  accountEmail: string | null;
  accountDeleted: boolean;
  contactEmail: string;
  claimedName: string;
  status: DeletionRequestStatus;
  createdAt: string;
  updatedAt: string;
  /** Set once the request is scheduled. */
  deleteAt: string | null;
  /** Live abuse-flag count for the contact (post-unblock — see countAbuseFlags). */
  flagCount: number;
  /**
   * The signed-in account that submitted the request, when the form was
   * submitted with a session — and its email. Both null for signed-out
   * submissions.
   */
  requesterId: string | null;
  requesterEmail: string | null;
}

/**
 * All deletion requests, newest first, capped at 100. There are only a
 * handful of requests in practice, so a plain list (no cursor) is enough;
 * the cap is a guard against an unbounded response if abuse ever floods it.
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
  const requesterIds = [
    ...new Set(requests.map((r) => (r.requesterId ? String(r.requesterId) : ''))),
  ].filter(Boolean);
  const requesters = await User.find({ _id: { $in: requesterIds } })
    .select('email')
    .lean();
  const requesterEmailById = new Map(
    requesters.map((u) => [String(u._id), u.email])
  );
  const flagCounts = new Map<string, number>();
  for (const contact of new Set(requests.map((r) => r.contactEmail))) {
    flagCounts.set(contact, await countAbuseFlags(contact));
  }
  return requests.map((r) => ({
    id: String(r._id),
    accountEmail: emailById.get(String(r.user)) ?? null,
    accountDeleted: !emailById.has(String(r.user)),
    contactEmail: r.contactEmail,
    claimedName: r.claimedName,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    deleteAt: r.deleteAt ? r.deleteAt.toISOString() : null,
    flagCount: flagCounts.get(r.contactEmail) ?? 0,
    requesterId: r.requesterId ? String(r.requesterId) : null,
    requesterEmail: r.requesterId
      ? (requesterEmailById.get(String(r.requesterId)) ?? null)
      : null,
  }));
}
