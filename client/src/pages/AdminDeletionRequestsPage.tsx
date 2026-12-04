import { useState } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  DELETION_REQUEST_STATUSES,
  useDeletionRequests,
  useCancelDeletion,
  useReleaseDeletion,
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

const STATUS_LABELS: Record<string, string> = {
  scheduled: 'Scheduled',
  deleting: 'Deleting',
  cancelled: 'Cancelled',
  completed: 'Completed',
};

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/** Pill colors, one per status, so the state reads at a glance. */
const STATUS_PILL: Record<string, string> = {
  scheduled: 'border-rose-200 bg-rose-50 text-rose-800',
  deleting: 'border-purple-200 bg-purple-50 text-purple-800',
  completed: 'border-green-200 bg-green-50 text-green-800',
  cancelled: 'border-line bg-canvas text-ink-soft',
};

/** Requests that still need someone's attention. */
const ACTIVE_STATUSES = ['scheduled', 'deleting'];
/** Requests whose story is over — kept out of the way until asked for. */
const COMPLETED_STATUSES = ['completed', 'cancelled'];

function matchesSearch(
  item: { accountEmail: string | null },
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (item.accountEmail ?? '').toLowerCase().includes(q);
}

/**
 * Admin-only deletion-request list. Every entry is a self-service
 * deletion scheduled from the account's Privacy page: the owner can
 * still cancel it by signing in and choosing Recover my account, and the admin can cancel it here.
 * The list is visibility plus that one action — there is no public
 * request flow anymore, so nothing here needs a review email.
 *
 * Guard mirrors the settings page: a signed-out visitor goes to sign
 * in, and a signed-in non-admin is told the page needs the admin
 * account.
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
  const cancelDeletion = useCancelDeletion();
  const releaseDeletion = useReleaseDeletion();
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

  async function confirmCancel(requestId: string, accountEmail: string | null) {
    setActionError(null);
    setNotice(null);
    try {
      await cancelDeletion.mutateAsync(requestId);
      setConfirmingCancel(null);
      setNotice(
        `Deletion cancelled for ${accountEmail ?? 'this request'} — the account will not be deleted.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not cancel the deletion.')
      );
    }
  }

  async function releaseHeld(requestId: string, accountEmail: string | null) {
    setActionError(null);
    setNotice(null);
    try {
      await releaseDeletion.mutateAsync(requestId);
      setNotice(
        `Deletion released for ${accountEmail ?? 'this request'} — the sweep can now process it on its normal schedule.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not release the held deletion.')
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
    <div className="mx-auto mt-6 w-full max-w-4xl">
      <AdminNav />
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Deletion requests
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Every account-deletion request, newest first.
        </p>
        <DismissibleHint hintKey="deletion-requests-intro" className="mt-3">
          These are self-service deletions scheduled from the Privacy page.
          Cancel one here, or the owner can cancel it by signing in and choosing Recover my account.
          Requests restored from a backup are held until released here —
          the sweep will not touch them before then.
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
              placeholder="Search by email…"
              className="mt-1 h-11 w-full rounded-md border border-line bg-canvas px-3.5 text-base text-ink sm:text-sm outline-none transition placeholder:text-ink-mute focus:border-brand-500 focus:ring-2 focus:ring-brand-200"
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
              className="mt-1 h-11 w-full rounded-xl border border-line bg-canvas px-3 text-base text-ink sm:text-sm"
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
                  confirmingCancel={confirmingCancel}
                  cancelPending={cancelDeletion.isPending}
                  releasePending={releaseDeletion.isPending}
                  onConfirmCancel={confirmCancel}
                  onRelease={releaseHeld}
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
                      confirmingCancel={confirmingCancel}
                      cancelPending={cancelDeletion.isPending}
                      releasePending={releaseDeletion.isPending}
                      onConfirmCancel={confirmCancel}
                      onRelease={releaseHeld}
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
  confirmingCancel: string | null;
  cancelPending: boolean;
  releasePending: boolean;
  onConfirmCancel: (requestId: string, accountEmail: string | null) => void;
  onRelease: (requestId: string, accountEmail: string | null) => void;
  onAskCancel: (requestId: string) => void;
  onCancelCancel: () => void;
}

function RequestGroup({
  title,
  items,
  emptyText,
  confirmingCancel,
  cancelPending,
  releasePending,
  onConfirmCancel,
  onRelease,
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
                <span className="flex flex-wrap items-center gap-2">
                  {item.heldForReview && (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                      Held for review
                    </span>
                  )}
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                      STATUS_PILL[item.status] ??
                      'border-line bg-canvas text-ink-soft'
                    }`}
                  >
                    {statusLabel(item.status)}
                  </span>
                </span>
              </div>

              <dl className="mt-3 space-y-1.5 text-sm">
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Requested</dt>
                  <dd className="text-ink">{formatDate(item.createdAt)}</dd>
                </div>
                {item.deleteAt && (
                  <div className="flex gap-3">
                    <dt className="w-24 shrink-0 text-ink-soft">Deletes on</dt>
                    <dd className="text-ink">{formatDate(item.deleteAt)}</dd>
                  </div>
                )}
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Recipes</dt>
                  <dd className="text-ink">
                    {item.deleteRecipes
                      ? 'Deleted with the account'
                      : 'Left as community recipes'}
                  </dd>
                </div>
              </dl>

              {(item.status === 'scheduled' || item.heldForReview) && (
                <div className="mt-4 border-t border-line pt-3">
                  {item.heldForReview && (
                    <p className="text-sm text-ink-soft">
                      Restored from a backup — the sweep will not process
                      this deletion until it is released.
                    </p>
                  )}
                  {confirmingCancel === item.id && (
                    <p className="text-sm text-ink-soft">
                      Cancel the deletion for{' '}
                      {item.accountEmail ?? 'this request'}? The account will
                      not be deleted.
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                    {item.heldForReview && (
                      <Button
                        size="sm"
                        loading={releasePending}
                        onClick={() => onRelease(item.id, item.accountEmail)}
                      >
                        Release
                      </Button>
                    )}
                    {(item.status === 'scheduled' ||
                      (item.status === 'deleting' &&
                        item.heldForReview &&
                        !item.claimed)) &&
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
