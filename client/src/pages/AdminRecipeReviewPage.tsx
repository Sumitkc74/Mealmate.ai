import { useState } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  useReviewQueue,
  useApproveReviewQueueItem,
  useReverifyStatus,
  useRunReverifyPending,
  REVIEW_QUEUE_QUERY_KEY,
  type ReviewQueueItem,
} from '@/hooks/useReviewQueue';
import { useDeleteRecipe } from '@/hooks/useRecipes';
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

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return `${formatDate(iso)} at ${date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

const REASON_TEXT: Record<ReviewQueueItem['reason'], string> = {
  'ai-unavailable':
    'The AI check was unavailable when this recipe was published, so its title and ingredients were never checked against each other.',
  'needs-review':
    'The last verification marked this recipe as needing review.',
};

/**
 * Admin-only review queue: recipes published with a needs-review
 * verdict or a pending AI check, newest first. Approving is the
 * admin's judgment — no AI re-verification runs — and it clears the
 * flag and the tag so the recipe leaves the queue. The queue is
 * review + act, not a publish gate: these recipes stay published
 * with the needs-review tag until the admin acts, and Edit/Delete
 * are the existing recipe actions, reused here.
 *
 * Guard mirrors the other admin pages: a signed-out visitor goes to
 * sign in, and a signed-in non-admin is told the page needs the admin
 * account.
 */
export function AdminRecipeReviewPage() {
  usePageMetadata({
    title: 'Review queue | MealMate',
    description: 'Admin review queue for recipes needing a look.',
  });

  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const queueQuery = useReviewQueue();
  const approveItem = useApproveReviewQueueItem();
  const deleteRecipe = useDeleteRecipe();
  const reverifyStatus = useReverifyStatus();
  const runReverify = useRunReverifyPending();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!user) {
    return (
      <Navigate to="/login" replace state={{ from: '/admin/recipe-review' }} />
    );
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Review queue
          </h1>
          <Alert variant="error" className="mt-6">
            You&apos;re signed in, but the review queue needs the admin
            account. Sign in as the admin account.
          </Alert>
          <Link
            to="/login?returnTo=%2Fadmin%2Frecipe-review"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  const items = queueQuery.data ?? [];

  function clearFeedback() {
    setActionError(null);
    setNotice(null);
  }

  async function handleApprove(item: ReviewQueueItem) {
    clearFeedback();
    try {
      const result = await approveItem.mutateAsync({
        id: item.id,
        version: item.version,
      });
      if (expandedId === item.id) setExpandedId(null);
      setNotice(result.message);
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not approve the recipe.')
      );
    }
  }

  async function confirmDelete(item: ReviewQueueItem) {
    clearFeedback();
    try {
      await deleteRecipe.mutateAsync(item.id);
      await queryClient.invalidateQueries({
        queryKey: REVIEW_QUEUE_QUERY_KEY,
      });
      setConfirmingDeleteId(null);
      if (expandedId === item.id) setExpandedId(null);
      setNotice(`"${item.title}" deleted.`);
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not delete the recipe.')
      );
    }
  }

  async function handleRunReverify() {
    clearFeedback();
    try {
      const result = await runReverify.mutateAsync();
      setNotice(
        `Re-verification done — checked ${result.checked}, cleared ${result.cleared}, still pending ${result.stillPending}, failed ${result.failed}.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not run re-verification.')
      );
    }
  }

  return (
    <div className="mx-auto mt-6 w-full max-w-4xl">
      <AdminNav />
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Review queue
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Recipes flagged for review or waiting on an AI check, newest
          first.
        </p>
        <DismissibleHint hintKey="admin-review-queue-intro" className="mt-3">
          Approving a recipe here is your judgment — no AI check runs
          again. The recipe stays published either way; this queue only
          decides what still needs your eyes on it.
        </DismissibleHint>

        {queueQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : queueQuery.isError ? (
          <Alert variant="error" className="mt-6">
            Could not load the review queue. Please try again.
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

            <section className="mt-6 rounded-xl border border-line bg-canvas-soft px-4 py-4">
              <h2 className="text-base font-semibold text-ink">
                Re-verify pending
              </h2>
              <p className="mt-1 text-sm text-ink-soft">
                Recipes whose AI check was unavailable are re-checked
                automatically every 10 minutes. Run it now to retry them
                right away.
              </p>
              {reverifyStatus.isPending ? (
                <p className="mt-3 text-sm text-ink-soft">
                  Loading re-verify status…
                </p>
              ) : reverifyStatus.isError ? (
                <Alert variant="error" className="mt-3">
                  Could not load the re-verify status.
                </Alert>
              ) : (
                <>
                  <p className="mt-3 text-sm text-ink">
                    {reverifyStatus.data.pendingCount === 0
                      ? 'No recipes are waiting for the AI check.'
                      : `${reverifyStatus.data.pendingCount} recipe${reverifyStatus.data.pendingCount === 1 ? '' : 's'} waiting for the AI check.`}
                  </p>
                  <p className="mt-1 text-sm text-ink-soft">
                    {reverifyStatus.data.lastRun
                      ? `Last run ${formatDateTime(reverifyStatus.data.lastRun.ranAt)} — checked ${reverifyStatus.data.lastRun.checked}, cleared ${reverifyStatus.data.lastRun.cleared}, still pending ${reverifyStatus.data.lastRun.stillPending}, failed ${reverifyStatus.data.lastRun.failed}.`
                      : 'No re-verify run has been recorded yet.'}
                  </p>
                  <div className="mt-3">
                    <Button
                      size="sm"
                      loading={runReverify.isPending}
                      onClick={() => void handleRunReverify()}
                    >
                      Run re-verification now
                    </Button>
                  </div>
                </>
              )}
            </section>

            {items.length === 0 ? (
              <p className="mt-6 text-sm text-ink-soft">
                No recipes need review.
              </p>
            ) : (
              <ul className="mt-6 flex flex-col gap-4">
                {items.map((item) => (
                  <ReviewQueueRow
                    key={item.id}
                    item={item}
                    expanded={expandedId === item.id}
                    onToggle={() =>
                      setExpandedId((current) =>
                        current === item.id ? null : item.id
                      )
                    }
                    confirmingDelete={confirmingDeleteId === item.id}
                    approvePending={approveItem.isPending}
                    deletePending={deleteRecipe.isPending}
                    onAskDelete={() => {
                      clearFeedback();
                      setConfirmingDeleteId(item.id);
                    }}
                    onCancelDelete={() => setConfirmingDeleteId(null)}
                    onApprove={() => void handleApprove(item)}
                    onConfirmDelete={() => void confirmDelete(item)}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface ReviewQueueRowProps {
  item: ReviewQueueItem;
  expanded: boolean;
  onToggle: () => void;
  confirmingDelete: boolean;
  approvePending: boolean;
  deletePending: boolean;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onApprove: () => void;
  onConfirmDelete: () => void;
}

function ReviewQueueRow({
  item,
  expanded,
  onToggle,
  confirmingDelete,
  approvePending,
  deletePending,
  onAskDelete,
  onCancelDelete,
  onApprove,
  onConfirmDelete,
}: ReviewQueueRowProps) {
  return (
    <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">{item.title}</p>
          <p className="text-sm text-ink-soft">
            {item.submitter
              ? `${item.submitter.name}${item.submitter.email ? ` · ${item.submitter.email}` : ''}`
              : 'No submitter recorded'}{' '}
            · {formatDate(item.createdAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
            Needs review
          </span>
          {item.verification && (
            <span className="rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs font-semibold text-ink-soft">
              Score {item.verification.score}/100
            </span>
          )}
          {item.aiReviewPending && (
            <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
              AI check pending
            </span>
          )}
          <Button size="sm" variant="secondary" onClick={onToggle}>
            {expanded ? 'Hide details' : 'Details'}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-sm text-ink-soft">
            {REASON_TEXT[item.reason]}
          </p>
          {item.verification && (
            <div className="mt-3 rounded-lg border border-line bg-card px-3 py-3">
              <p className="text-sm font-semibold text-ink">
                Gatekeeper score {item.verification.score}/100
                {item.verification.aiUnavailable
                  ? ' (AI check was unavailable)'
                  : ''}
              </p>
              <p className="mt-1 text-sm text-ink-soft">
                {item.verification.summary}
              </p>
              {item.verification.issues.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-soft">
                  {item.verification.issues.map((issue, index) => (
                    <li key={index}>
                      <span className="font-medium capitalize">
                        {issue.severity}
                      </span>
                      {': '}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-ink-mute">
                Checked {formatDate(item.verification.checkedAt)}
              </p>
            </div>
          )}
          <p className="mt-2 text-sm">
            <Link
              to={`/recipes/${item.id}`}
              className="font-semibold text-brand-700 hover:underline"
            >
              View recipe
            </Link>
          </p>

          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
            <Button
              size="sm"
              loading={approvePending}
              onClick={onApprove}
            >
              Approve
            </Button>
            <Link
              to={`/recipes/${item.id}/edit`}
              className="rounded-lg border border-line bg-canvas px-3 py-1.5 text-sm font-semibold text-ink hover:bg-canvas-soft"
            >
              Edit
            </Link>
            <Button size="sm" variant="secondary" onClick={onAskDelete}>
              Delete recipe
            </Button>
          </div>
          {confirmingDelete && (
            <div className="mt-3">
              <p className="text-sm text-ink-soft">
                Delete &ldquo;{item.title}&rdquo;? This cannot be undone.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  loading={deletePending}
                  onClick={onConfirmDelete}
                >
                  Confirm delete
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onCancelDelete}
                >
                  Keep recipe
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
