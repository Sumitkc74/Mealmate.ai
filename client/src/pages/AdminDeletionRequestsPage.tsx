import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import {
  DELETION_REQUEST_STATUSES,
  useDeletionRequests,
  useResendReview,
} from '@/hooks/useDeletionRequests';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function flagLabel(n: number): string {
  return n === 1 ? '1 flag' : `${n} flags`;
}

const STATUS_LABELS: Record<string, string> = {
  'pending-confirmation': 'Pending confirmation',
  'pending-approval': 'Pending review',
  scheduled: 'Scheduled',
  cancelled: 'Cancelled',
  rejected: 'Disapproved',
  flagged: 'Flagged',
  completed: 'Completed',
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/**
 * Admin-only deletion-request list. Until this page existed the only way
 * to see a request was the review email — a missed email meant a request
 * nobody knew about. The list is visibility only: decisions still go
 * through the token-based review page. The one action here is re-sending
 * the review email for a request awaiting review, which rotates the
 * approve token (the raw token is never stored, so the old link stops
 * working) and needs an explicit confirm step.
 *
 * Guard mirrors the settings and suspensions pages: a signed-out visitor
 * goes to sign in, and a signed-in non-admin is told the page needs the
 * admin account.
 */
export function AdminDeletionRequestsPage() {
  usePageMetadata({
    title: 'Deletion requests | MealMate',
    description: 'Admin list of account deletion requests.',
  });

  const user = useAuthStore((s) => s.user);
  const [statusFilter, setStatusFilter] = useState<string>('');
  const requestsQuery = useDeletionRequests(statusFilter || undefined);
  const resendReview = useResendReview();
  const [confirmingResend, setConfirmingResend] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!user) {
    return (
      <Navigate to="/login" replace state={{ from: '/admin/deletion-requests' }} />
    );
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Deletion requests
          </h1>
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            You&apos;re signed in, but the deletion-request list needs the
            admin account. Sign in as the admin account.
          </div>
          <Link
            to="/login?returnTo=%2Fadmin%2Fdeletion-requests"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  async function confirmResend(requestId: string, accountEmail: string | null) {
    setActionError(null);
    setNotice(null);
    try {
      await resendReview.mutateAsync(requestId);
      setConfirmingResend(null);
      setNotice(
        `Review email re-sent for ${accountEmail ?? 'this request'} — the old review link no longer works.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not re-send the review email.')
      );
    }
  }

  const requests = requestsQuery.data ?? [];

  return (
    <div className="mx-auto mt-10 w-full max-w-2xl">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Deletion requests
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Every account-deletion request, newest first. Decisions are still
          made on the review page from the email link — this list is for
          seeing what is outstanding and re-sending a review email that was
          missed or lost.
        </p>

        <div className="mt-6">
          <label
            htmlFor="status-filter"
            className="block text-sm font-medium text-ink"
          >
            Status
          </label>
          <select
            id="status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm text-ink"
          >
            <option value="">All statuses</option>
            {DELETION_REQUEST_STATUSES.map((status) => (
              <option key={status} value={status}>
                {statusLabel(status)}
              </option>
            ))}
          </select>
        </div>

        {requestsQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : requestsQuery.isError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            Could not load deletion requests. Please try again.
          </div>
        ) : (
          <>
            {notice && (
              <p
                role="status"
                className="mt-6 rounded-md border border-brand-200 bg-brand-50 px-3.5 py-2.5 text-sm text-brand-800"
              >
                {notice}
              </p>
            )}
            {actionError && (
              <div
                role="alert"
                className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
              >
                {actionError}
              </div>
            )}

            {requests.length === 0 ? (
              <p className="mt-6 text-sm text-ink-soft">
                {statusFilter
                  ? 'No requests with this status.'
                  : 'No deletion requests yet.'}
              </p>
            ) : (
              <ul className="mt-6 flex flex-col gap-3">
                {requests.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-line bg-canvas-soft px-4 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {item.accountDeleted
                            ? 'Account deleted'
                            : item.accountEmail}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          {statusLabel(item.status)} · requested{' '}
                          {formatDate(item.createdAt)} ·{' '}
                          {flagLabel(item.flagCount)}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          Requested by {item.claimedName} ({item.contactEmail})
                        </p>
                        {item.deleteAt && (
                          <p className="mt-0.5 text-sm text-ink-soft">
                            Deletes {formatDate(item.deleteAt)}
                          </p>
                        )}
                      </div>
                      {item.status === 'pending-approval' &&
                        (confirmingResend === item.id ? (
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              loading={resendReview.isPending}
                              onClick={() =>
                                void confirmResend(item.id, item.accountEmail)
                              }
                            >
                              Confirm re-send
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setConfirmingResend(null)}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setActionError(null);
                              setNotice(null);
                              setConfirmingResend(item.id);
                            }}
                          >
                            Resend review email
                          </Button>
                        ))}
                    </div>
                    {confirmingResend === item.id && (
                      <p className="mt-2 text-sm text-ink-soft">
                        Re-send the review email for{' '}
                        {item.accountEmail ?? 'this request'}? A new review
                        link is generated, and the old one stops working.
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
