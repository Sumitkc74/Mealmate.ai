import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  DELETION_REQUEST_STATUSES,
  useDeletionRequests,
  useResendReview,
  useCancelDeletion,
  type DeletionRequestItem,
} from '@/hooks/useDeletionRequests';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { DismissibleHint } from '@/components/ui/DismissibleHint';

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
  deleting: 'Deleting',
  cancelled: 'Cancelled',
  rejected: 'Disapproved',
  flagged: 'Flagged',
  completed: 'Completed',
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/** Pill colors, one per status, so the state reads at a glance. */
const STATUS_PILL: Record<string, string> = {
  'pending-confirmation': 'border-amber-200 bg-amber-50 text-amber-800',
  'pending-approval': 'border-blue-200 bg-blue-50 text-blue-800',
  scheduled: 'border-rose-200 bg-rose-50 text-rose-800',
  deleting: 'border-purple-200 bg-purple-50 text-purple-800',
  flagged: 'border-red-200 bg-red-50 text-red-800',
  completed: 'border-green-200 bg-green-50 text-green-800',
  cancelled: 'border-line bg-canvas text-ink-soft',
  rejected: 'border-line bg-canvas text-ink-soft',
};

/** Requests that still need someone's attention. */
const ACTIVE_STATUSES = [
  'pending-confirmation',
  'pending-approval',
  'scheduled',
  'deleting',
];
/** Requests whose story is over — kept out of the way until asked for. */
const COMPLETED_STATUSES = ['completed', 'cancelled', 'rejected', 'flagged'];

function matchesSearch(
  item: { accountEmail: string | null; contactEmail: string; claimedName: string },
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [item.accountEmail ?? '', item.contactEmail, item.claimedName]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

/**
 * Admin-only deletion-request list. Until this page existed the only way
 * to see a request was the review email — a missed email meant a request
 * nobody knew about. The list is visibility only: decisions still go
 * through the token-based review page. The two actions here are
 * re-sending the review email for a request awaiting review, which
 * rotates the approve token (the raw token is never stored, so the old
 * link stops working) and needs an explicit confirm step, and cancelling
 * a scheduled deletion — the admin's cancel path, since a new public
 * request can no longer displace an approved deletion.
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
  const [search, setSearch] = useState('');
  // Completed requests start collapsed — they need no action unless
  // someone goes looking. Filtering to a completed status opens the
  // section, so the filtered rows are never hidden behind the toggle.
  const [completedOpen, setCompletedOpen] = useState(false);
  const requestsQuery = useDeletionRequests(statusFilter || undefined);
  const resendReview = useResendReview();
  const cancelDeletion = useCancelDeletion();
  const [confirmingResend, setConfirmingResend] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState<string | null>(null);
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
                    <Alert variant="error" className="mt-6">
            You&apos;re signed in, but the deletion-request list needs the
            admin account. Sign in as the admin account.
          </Alert>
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

  async function confirmCancel(requestId: string, accountEmail: string | null) {
    setActionError(null);
    setNotice(null);
    try {
      await cancelDeletion.mutateAsync(requestId);
      setConfirmingCancel(null);
      setNotice(
        `Scheduled deletion cancelled for ${accountEmail ?? 'this request'} — the account will not be deleted.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not cancel the scheduled deletion.')
      );
    }
  }

  const requests = requestsQuery.data ?? [];
  const searched = requests.filter((item) => matchesSearch(item, search));
  const activeRequests = searched.filter((item) =>
    ACTIVE_STATUSES.includes(item.status)
  );
  const completedRequests = searched.filter((item) =>
    COMPLETED_STATUSES.includes(item.status)
  );
  const completedExpanded =
    completedOpen ||
    COMPLETED_STATUSES.includes(statusFilter) ||
    search.trim().length > 0;

  return (
    <div className="mx-auto mt-10 w-full max-w-2xl">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Deletion requests
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Every account-deletion request, newest first.
        </p>
        <DismissibleHint hintKey="deletion-requests-intro" className="mt-3">
          Decisions are still made on the review page from the email link —
          this list is for seeing what is outstanding, re-sending a review
          email that was missed or lost, and cancelling a scheduled deletion.
        </DismissibleHint>

        <div className="mt-6 flex flex-col gap-4 sm:flex-row">
          <div className="flex-1">
            <label
              htmlFor="request-search"
              className="block text-sm font-medium text-ink"
            >
              Search
            </label>
            <input
              id="request-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by email or name…"
              className="mt-1 h-11 w-full rounded-md border border-line bg-canvas px-3.5 text-sm text-ink outline-none transition placeholder:text-ink-mute focus:border-brand-500 focus:ring-2 focus:ring-brand-200"
            />
          </div>
          <div className="sm:w-56">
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
              className="mt-1 h-11 w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm text-ink"
            >
              <option value="">All statuses</option>
              {DELETION_REQUEST_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {requestsQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : requestsQuery.isError ? (
                    <Alert variant="error" className="mt-6">
            Could not load deletion requests. Please try again.
          </Alert>
        ) : (
          <>
            {notice && (
                            <Alert variant="success" className="mt-6">
                {notice}
              </Alert>
            )}
            {actionError && (
                            <Alert variant="error" className="mt-6">
                {actionError}
              </Alert>
            )}

            {requests.length === 0 ? (
              <p className="mt-6 text-sm text-ink-soft">
                {search.trim()
                  ? 'No requests match your search.'
                  : statusFilter
                    ? 'No requests with this status.'
                    : 'No deletion requests yet.'}
              </p>
            ) : (
              <>
                <RequestGroup
                  title="Active"
                  items={activeRequests}
                  emptyText={
                    search.trim()
                      ? 'No active requests match your search.'
                      : 'No active requests.'
                  }
                  confirmingResend={confirmingResend}
                  resendPending={resendReview.isPending}
                  onConfirmResend={confirmResend}
                  onAskResend={(id) => {
                    setActionError(null);
                    setNotice(null);
                    setConfirmingResend(id);
                  }}
                  onCancelResend={() => setConfirmingResend(null)}
                  confirmingCancel={confirmingCancel}
                  cancelPending={cancelDeletion.isPending}
                  onConfirmCancel={confirmCancel}
                  onAskCancel={(id) => {
                    setActionError(null);
                    setNotice(null);
                    setConfirmingCancel(id);
                  }}
                  onCancelCancel={() => setConfirmingCancel(null)}
                />

                <div className="mt-8 border-t border-line pt-4">
                  <button
                    type="button"
                    onClick={() => setCompletedOpen((open) => !open)}
                    aria-expanded={completedExpanded}
                    className="flex w-full items-center justify-between rounded-md px-1 py-1 text-left text-sm font-semibold text-ink hover:bg-canvas-soft"
                  >
                    <span>
                      Completed ({completedRequests.length})
                    </span>
                    <span aria-hidden className="text-ink-soft">
                      {completedExpanded ? '▾' : '▸'}
                    </span>
                  </button>
                  {completedExpanded && (
                    <RequestGroup
                      title="Completed"
                      items={completedRequests}
                      emptyText={
                        search.trim()
                          ? 'No completed requests match your search.'
                          : 'No completed requests.'
                      }
                      confirmingResend={confirmingResend}
                      resendPending={resendReview.isPending}
                      onConfirmResend={confirmResend}
                      onAskResend={(id) => {
                        setActionError(null);
                        setNotice(null);
                        setConfirmingResend(id);
                      }}
                      onCancelResend={() => setConfirmingResend(null)}
                      confirmingCancel={confirmingCancel}
                      cancelPending={cancelDeletion.isPending}
                      onConfirmCancel={confirmCancel}
                      onAskCancel={(id) => {
                        setActionError(null);
                        setNotice(null);
                        setConfirmingCancel(id);
                      }}
                      onCancelCancel={() => setConfirmingCancel(null)}
                    />
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface RequestGroupProps {
  title: string;
  items: DeletionRequestItem[];
  emptyText: string;
  confirmingResend: string | null;
  resendPending: boolean;
  onConfirmResend: (requestId: string, accountEmail: string | null) => void;
  onAskResend: (requestId: string) => void;
  onCancelResend: () => void;
  confirmingCancel: string | null;
  cancelPending: boolean;
  onConfirmCancel: (requestId: string, accountEmail: string | null) => void;
  onAskCancel: (requestId: string) => void;
  onCancelCancel: () => void;
}

function RequestGroup({
  title,
  items,
  emptyText,
  confirmingResend,
  resendPending,
  onConfirmResend,
  onAskResend,
  onCancelResend,
  confirmingCancel,
  cancelPending,
  onConfirmCancel,
  onAskCancel,
  onCancelCancel,
}: RequestGroupProps) {
  return (
    <div className="mt-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-soft">
        {title} ({items.length})
      </h2>
      {items.length === 0 ? (
        <p className="mt-3 text-sm text-ink-soft">{emptyText}</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-4">
          {items.map((item) => (
            <li
              key={item.id}
              className="rounded-xl border border-line bg-canvas-soft px-4 py-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-ink">
                  {item.accountDeleted ? 'Account deleted' : item.accountEmail}
                </p>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    STATUS_PILL[item.status] ??
                    'border-line bg-canvas text-ink-soft'
                  }`}
                >
                  {statusLabel(item.status)}
                </span>
              </div>

              <dl className="mt-3 space-y-1.5 text-sm">
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Requested</dt>
                  <dd className="text-ink">{formatDate(item.createdAt)}</dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Requested by</dt>
                  <dd className="text-ink">{item.claimedName}</dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Contact</dt>
                  <dd className="break-all text-ink">{item.contactEmail}</dd>
                </div>
                {item.requesterEmail && (
                  <div className="flex gap-3">
                    <dt className="w-24 shrink-0 text-ink-soft">Submitted by</dt>
                    <dd className="break-all text-ink">{item.requesterEmail}</dd>
                  </div>
                )}
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Flags</dt>
                  <dd className="text-ink">{flagLabel(item.flagCount)}</dd>
                </div>
                {item.deleteAt && (
                  <div className="flex gap-3">
                    <dt className="w-24 shrink-0 text-ink-soft">Deletes on</dt>
                    <dd className="text-ink">{formatDate(item.deleteAt)}</dd>
                  </div>
                )}
              </dl>

              {(item.status === 'pending-approval' ||
                item.status === 'scheduled') && (
                <div className="mt-4 border-t border-line pt-3">
                  {confirmingResend === item.id && (
                    <p className="text-sm text-ink-soft">
                      Re-send the review email for{' '}
                      {item.accountEmail ?? 'this request'}? A new review link
                      is generated, and the old one stops working.
                    </p>
                  )}
                  {confirmingCancel === item.id && (
                    <p className="text-sm text-ink-soft">
                      Cancel the scheduled deletion for{' '}
                      {item.accountEmail ?? 'this request'}? The account will
                      not be deleted.
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                    {item.status === 'pending-approval' &&
                      (confirmingResend === item.id ? (
                        <>
                          <Button
                            size="sm"
                            loading={resendPending}
                            onClick={() =>
                              onConfirmResend(item.id, item.accountEmail)
                            }
                          >
                            Confirm re-send
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={onCancelResend}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onAskResend(item.id)}
                        >
                          Resend review email
                        </Button>
                      ))}
                    {item.status === 'scheduled' &&
                      (confirmingCancel === item.id ? (
                        <>
                          <Button
                            size="sm"
                            loading={cancelPending}
                            onClick={() =>
                              onConfirmCancel(item.id, item.accountEmail)
                            }
                          >
                            Confirm cancel
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={onCancelCancel}
                          >
                            Keep deletion
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onAskCancel(item.id)}
                        >
                          Cancel deletion
                        </Button>
                      ))}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
