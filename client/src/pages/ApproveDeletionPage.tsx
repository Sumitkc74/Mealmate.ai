import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  useApproveDeletion,
  useDeletionRequestPreview,
  useFlagDeletion,
  useRejectDeletion,
  type DeletionRequestPreview,
} from '@/hooks/useAuth';
import {
  extractErrorMessage,
  extractErrorRetryable,
  extractErrorStatus,
} from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { useAuthStore } from '@/stores/authStore';
import { useUpdateProfile } from '@/hooks/useProfile';
import { Alert } from '@/components/ui/Alert';

/**
 * Landing page for the review link in the owner's email (lost-email path).
 * The link token only identifies WHICH request is being reviewed — the
 * decision itself needs the signed-in admin account, so the link alone
 * opens nothing: without a session the page sends the owner to sign in
 * first (and back here after), and a signed-in non-admin gets told that
 * deletion reviews need the admin account. Once loaded, the owner sees
 * the account's real details next to what the requester claimed, then
 * picks Approve, Disapprove, or Flag as abuse. Nothing is decided until
 * a button is clicked — visiting the link (including an email scanner
 * prefetching it) approves nothing, and a bogus request can be declined
 * — or flagged, so a repeat offender's own account gets suspended — on
 * the spot instead of sitting pending through the grace period.
 *
 * The token is single-use, so the preview call fires exactly once: the ref
 * guard stops React StrictMode's dev double-invoke from consuming it twice.
 */
/** "1 day" / "N days" — the day values are admin-editable, so the text
 * must handle the singular. */
function daysText(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

export function ApproveDeletionPage() {
  usePageMetadata({
    title: 'Approve Account Deletion | MealMate',
    description: 'Review a MealMate account deletion request.',
  });

  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const navigate = useNavigate();
  const reviewUrl = `/approve-deletion?token=${token}`;
  const [preview, setPreview] = useState<DeletionRequestPreview | null>(null);
  const [outcome, setOutcome] = useState<'approved' | 'declined' | 'flagged' | null>(null);
  // The outcome copy comes from the server, not hardcoded here: a flag on
  // an unverified contact is refused, and a victim report on one is
  // declined rather than flagged, so the words must match what the server
  // actually did.
  const [outcomeMessage, setOutcomeMessage] = useState<string | null>(null);
  const [deleteAt, setDeleteAt] = useState<string | null>(null);
  const [suspended, setSuspended] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [adminRequired, setAdminRequired] = useState(false);
  const previewRequest = useDeletionRequestPreview();
  const approveDeletion = useApproveDeletion();
  const rejectDeletion = useRejectDeletion();
  const flagDeletion = useFlagDeletion();
  const loadedRef = useRef(false);

  // First-time hint: shown until the signed-in admin dismisses it. The
  // dismissal is stored on the user (PATCH /auth/me), so it stays hidden
  // on every browser and device afterwards. A missing flag (older
  // sessions) counts as not dismissed. The local state hides the hint
  // immediately on click; a failed PATCH brings it back.
  const user = useAuthStore((s) => s.user);
  const updateProfile = useUpdateProfile();
  const [hintDismissed, setHintDismissed] = useState(false);
  const showHint = !user?.deletionReviewHintDismissed && !hintDismissed;

  function handleDismissHint() {
    setHintDismissed(true);
    updateProfile.mutate(
      { deletionReviewHintDismissed: true },
      { onError: () => setHintDismissed(false) }
    );
  }

  /**
   * A 401 means no admin session: send the owner to sign in, then back
   * here. A 403 means a signed-in non-admin: explain that deletion
   * reviews need the admin account. Returns true when the error was an
   * auth error (and is handled); anything else falls through to the
   * generic link error.
   */
  function handleAuthError(err: unknown): boolean {
    const status = extractErrorStatus(err);
    if (status === 401) {
      navigate(`/login?returnTo=${encodeURIComponent(reviewUrl)}`);
      return true;
    }
    if (status === 403) {
      setAdminRequired(true);
      return true;
    }
    return false;
  }

  useEffect(() => {
    if (!token || loadedRef.current) return;
    loadedRef.current = true;
    previewRequest
      .mutateAsync({ token })
      .then((data) => {
        setPreview(data.request);
      })
      .catch((err) => {
        if (handleAuthError(err)) return;
        setFormError(
          extractErrorMessage(
            err,
            'This review link is invalid or has expired.'
          )
        );
        setCanRetry(extractErrorRetryable(err));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const busy =
    previewRequest.isPending ||
    approveDeletion.isPending ||
    rejectDeletion.isPending ||
    flagDeletion.isPending;

  async function handleApprove() {
    try {
      const data = await approveDeletion.mutateAsync({ token });
      setDeleteAt(data.deleteAt ?? null);
      setOutcome('approved');
    } catch (err) {
      if (handleAuthError(err)) return;
      setFormError(
        extractErrorMessage(err, 'This review link is invalid or has expired.')
      );
      setCanRetry(extractErrorRetryable(err));
    }
  }

  async function handleDisapprove() {
    try {
      await rejectDeletion.mutateAsync({ token });
      setOutcome('declined');
    } catch (err) {
      if (handleAuthError(err)) return;
      setFormError(
        extractErrorMessage(err, 'This review link is invalid or has expired.')
      );
      setCanRetry(extractErrorRetryable(err));
    }
  }

  async function handleFlag() {
    try {
      const data = await flagDeletion.mutateAsync({ token });
      setSuspended(data.suspended ?? false);
      setOutcomeMessage(data.message);
      setOutcome('flagged');
    } catch (err) {
      if (handleAuthError(err)) return;
      setFormError(
        extractErrorMessage(err, 'This review link is invalid or has expired.')
      );
      setCanRetry(extractErrorRetryable(err));
    }
  }

  function formatDate(value: string): string {
    return new Date(value).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }

  return (
    <div className="mx-auto mt-10 w-full max-w-md">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Delete an account</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Review <span className="italic text-brand-700">deletion request</span>
        </h1>

        {!token ? (
                    <Alert variant="error" className="mt-6">
            This review link is missing its token.
          </Alert>
        ) : outcome === 'approved' ? (
                    <Alert variant="success" className="mt-6">
            Deletion approved.
            {deleteAt
              ? ` The account will be deleted on ${formatDate(deleteAt)}`
              : ''}
            {' '}unless the owner signs in first.
          </Alert>
        ) : outcome === 'declined' ? (
                    <Alert variant="success" className="mt-6">
            Deletion request declined. The account will not be deleted.
          </Alert>
        ) : outcome === 'flagged' ? (
                    <Alert variant="success" className="mt-6">
            {outcomeMessage ??
              'Deletion request flagged as abuse. The account will not be deleted.'}
            {suspended
              ? ` The requester has been flagged ${preview?.flagThreshold ?? 3} times, so their account is now suspended for ${daysText(preview?.suspensionDays ?? 30)}.`
              : ''}
          </Alert>
        ) : adminRequired ? (
          <>
                        <Alert variant="error" className="mt-6">
              You&apos;re signed in, but deletion reviews need the admin
              account. Sign in as the admin account.
            </Alert>
            <Link
              to={`/login?returnTo=${encodeURIComponent(reviewUrl)}`}
              className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
            >
              Sign in as admin
            </Link>
          </>
        ) : formError ? (
          <>
                        <Alert variant="error" className="mt-6">
              {formError}
            </Alert>
            {canRetry && (
              <Link
                to="/request-deletion"
                className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
              >
                Request deletion again
              </Link>
            )}
          </>
        ) : !preview ? (
          <p className="mt-6 text-sm text-ink-soft">Loading the request…</p>
        ) : (
          <>
            <div className="mt-6 text-sm">
              <h2 className="font-semibold text-ink">Account</h2>
              <dl className="mt-2 space-y-1 text-ink-soft">
                <div className="flex justify-between gap-4">
                  <dt>Name</dt>
                  <dd className="text-right text-ink">{preview.accountName}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Email</dt>
                  <dd className="text-right text-ink">{preview.accountEmail}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Created</dt>
                  <dd className="text-right text-ink">
                    {formatDate(preview.createdAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Last sign-in</dt>
                  <dd className="text-right text-ink">
                    {preview.lastSignInAt
                      ? formatDate(preview.lastSignInAt)
                      : 'never'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Recipes</dt>
                  <dd className="text-right text-ink">
                    {preview.recipeCount > 0
                      ? `${preview.recipeCount} — ${preview.recipeTitles.join(', ')}`
                      : '0'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Meal plans</dt>
                  <dd className="text-right text-ink">{preview.mealPlanCount}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Grocery lists</dt>
                  <dd className="text-right text-ink">{preview.groceryListCount}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Pantry items</dt>
                  <dd className="text-right text-ink">{preview.pantryItemCount}</dd>
                </div>
              </dl>
            </div>

            <div className="mt-6 text-sm">
              <h2 className="font-semibold text-ink">
                What the requester claimed
              </h2>
              <dl className="mt-2 space-y-1 text-ink-soft">
                <div className="flex justify-between gap-4">
                  <dt>Name</dt>
                  <dd className="text-right text-ink">{preview.claimedName}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>A recipe they created</dt>
                  <dd className="text-right text-ink">
                    {preview.claimedRecipe ?? '(not given)'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Contact email</dt>
                  <dd className="text-right text-ink">{preview.contactEmail}</dd>
                </div>
                {preview.requesterEmail && (
                  <div className="flex justify-between gap-4">
                    <dt>Submitted by</dt>
                    <dd className="text-right text-ink">{preview.requesterEmail}</dd>
                  </div>
                )}
                <div className="flex justify-between gap-4">
                  <dt>Contact email verified</dt>
                  <dd className="text-right text-ink">
                    {preview.contactEmailVerified ? 'Yes' : 'No'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Recipes on deletion</dt>
                  <dd className="text-right text-ink">
                    {preview.deleteRecipes
                      ? 'Delete them'
                      : 'Leave them as community recipes'}
                  </dd>
                </div>
              </dl>
            </div>

            <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              This requester has submitted{' '}
              {preview.priorRequests ?? 0} deletion request
              {(preview.priorRequests ?? 0) === 1 ? '' : 's'} before and has
              been flagged{' '}
              {(preview.priorFlags ?? 0) === 1
                ? 'once'
                : `${preview.priorFlags ?? 0} times`}
              .
            </p>

            {showHint && (
              <div className="mt-4 flex items-start gap-2 rounded-xl border border-line bg-canvas-soft px-3 py-2 text-sm text-ink-soft">
                <p className="flex-1">
                  Approve only if the claim matches the account — approving
                  deletes it {daysText(preview.graceDays)} later unless the
                  owner signs in. Flag it instead if the request looks
                  abusive.
                </p>
                <button
                  type="button"
                  onClick={handleDismissHint}
                  aria-label="Dismiss hint"
                  className="shrink-0 rounded-md px-1 text-base font-semibold leading-none text-ink-soft hover:text-ink"
                >
                  ×
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleApprove}
              disabled={busy}
              className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-50"
            >
              Approve deletion
            </button>
            <button
              type="button"
              onClick={handleDisapprove}
              disabled={busy}
              className="mt-3 block w-full rounded-xl border border-line bg-card px-4 py-2.5 text-sm font-semibold text-ink hover:bg-canvas disabled:opacity-50"
            >
              Disapprove
            </button>
            <button
              type="button"
              onClick={handleFlag}
              disabled={busy}
              className="mt-3 block w-full rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
            >
              Flag as abuse
            </button>
          </>
        )}

        <p className="mt-7 text-center text-sm text-ink-soft">
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
