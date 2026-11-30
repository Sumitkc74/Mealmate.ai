import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  useReportDeletion,
  useReportDeletionPreview,
  type ReportDeletionPreview,
} from '@/hooks/useAuth';
import { extractErrorMessage, extractErrorRetryable } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { Alert } from '@/components/ui/Alert';
import { DismissibleHint } from '@/components/ui/DismissibleHint';

/**
 * Landing page for the report link in the notice email sent to the
 * account's registered address (lost-email path). Someone asked to delete
 * this account; the real owner sees their own account and can report the
 * request as false. Reporting cancels the request and strikes the
 * requester, exactly like the owner's Flag button — and signing in
 * cancels it anyway, so the owner is never stuck waiting on the report.
 * Nothing is decided until the button is clicked: visiting the link
 * (including an email scanner prefetching it) reports nothing.
 *
 * The token is single-use, so the preview call fires exactly once: the ref
 * guard stops React StrictMode's dev double-invoke from consuming it twice.
 */
/** "1 day" / "N days" — the day values are admin-editable, so the text
 * must handle the singular. */
function daysText(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

export function ReportDeletionPage() {
  usePageMetadata({
    title: 'Report False Deletion Request | MealMate',
    description: 'Report a MealMate account deletion request you did not ask for.',
  });

  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [preview, setPreview] = useState<ReportDeletionPreview | null>(null);
  const [outcome, setOutcome] = useState<'reported' | null>(null);
  // The outcome copy comes from the server, not hardcoded here: a report
  // on an unverified contact is declined rather than flagged, so the
  // words must match what the server actually did.
  const [outcomeMessage, setOutcomeMessage] = useState<string | null>(null);
  const [suspended, setSuspended] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const previewRequest = useReportDeletionPreview();
  const reportDeletion = useReportDeletion();
  const loadedRef = useRef(false);

  useEffect(() => {
    if (!token || loadedRef.current) return;
    loadedRef.current = true;
    previewRequest
      .mutateAsync({ token })
      .then((data) => {
        setPreview(data.request);
      })
      .catch((err) => {
        setFormError(
          extractErrorMessage(
            err,
            'This report link is invalid or has expired.'
          )
        );
        setCanRetry(extractErrorRetryable(err));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const busy = previewRequest.isPending || reportDeletion.isPending;

  async function handleReport() {
    try {
      const data = await reportDeletion.mutateAsync({ token });
      setSuspended(data.suspended ?? false);
      setOutcomeMessage(data.message);
      setOutcome('reported');
    } catch (err) {
      setFormError(
        extractErrorMessage(err, 'This report link is invalid or has expired.')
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
          Report a <span className="italic text-brand-700">false request</span>
        </h1>

        {!token ? (
                    <Alert variant="error" className="mt-6">
            This report link is missing its token.
          </Alert>
        ) : outcome === 'reported' ? (
                    <Alert variant="success" className="mt-6">
            {outcomeMessage ??
              'Thanks — this deletion request has been cancelled and reported.'}
            {suspended
              ? ` The requester has been flagged ${preview?.flagThreshold ?? 3} times, so their account is now suspended for ${daysText(preview?.suspensionDays ?? 30)}.`
              : ''}
          </Alert>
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
              </dl>
            </div>

            <p className="mt-6 text-sm text-ink-soft">
              Someone asked to delete this account. If that wasn&apos;t you,
              report it.
            </p>
            <DismissibleHint hintKey="report-deletion-intro" className="mt-3">
              Reporting cancels the request. Signing in to your account
              cancels it too.
            </DismissibleHint>
            <button
              type="button"
              onClick={handleReport}
              disabled={busy}
              className="mt-4 block w-full rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-800 hover:bg-red-100 disabled:opacity-50"
            >
              Report this request as false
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
