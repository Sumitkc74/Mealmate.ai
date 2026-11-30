import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLogout, useMe, useVerifyContactEmail } from '@/hooks/useAuth';
import type { ContactVerifyDetails } from '@/hooks/useAuth';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { Alert } from '@/components/ui/Alert';

/**
 * Landing page for the contact-verification link emailed with every
 * deletion request. Clicking it proves the requester controls the
 * contact address — only then can a flag on the request count as a
 * strike toward suspension.
 *
 * The link is usable signed out or as the admin. A signed-in non-admin
 * sees a sign-out notice instead of any verify attempt: the verification
 * belongs to the contact inbox, not to whoever happens to be signed in.
 * The token is single-use, so the verify call fires exactly once: the
 * ref guard is only set when the mutation actually fires, so signing out
 * after the notice still verifies the token.
 */
export function VerifyContactEmailPage() {
  usePageMetadata({
    title: 'Verify Contact Email | MealMate',
    description: 'Verify the contact email on your MealMate account deletion request.',
  });

  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [done, setDone] = useState(false);
  const [details, setDetails] = useState<ContactVerifyDetails | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const { data: me, isLoading: sessionLoading } = useMe();
  const logout = useLogout();
  const verifyContactEmail = useVerifyContactEmail();
  const submittedRef = useRef(false);

  useEffect(() => {
    if (!token || sessionLoading || submittedRef.current) return;
    if (me && me.role !== 'admin') return;
    submittedRef.current = true;
    verifyContactEmail
      .mutateAsync({ token })
      .then((result) => {
        setDetails(result.details ?? null);
        setDone(true);
      })
      .catch((err) => {
        setFormError(
          extractErrorMessage(err, 'Invalid or expired verification link.')
        );
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, sessionLoading, me]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="mx-auto mt-10 w-full max-w-md">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Delete your account</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Verify <span className="italic text-brand-700">contact email</span>
        </h1>

        {!token ? (
          <Alert variant="error" className="mt-6">
            This verification link is missing its token. Submit a new
            deletion request to get a fresh one.
          </Alert>
        ) : sessionLoading ? (
          <p className="mt-6 text-sm text-ink-soft">Checking your session…</p>
        ) : me && me.role !== 'admin' ? (
          <>
            <Alert variant="info" className="mt-6">
              You are signed in as {me.email}. This link verifies a contact
              email for a deletion request. Sign out first, then open the
              link again.
            </Alert>
            <button
              type="button"
              onClick={handleSignOut}
              disabled={signingOut}
              className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800 disabled:opacity-50"
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </>
        ) : done ? (
          <>
            <Alert variant="success" className="mt-6">
              Contact email verified.
            </Alert>
            {details && (
              <dl className="mt-6 space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-soft">Account</dt>
                  <dd className="font-medium text-ink">
                    {details.accountEmail ?? 'Account deleted'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-soft">Contact</dt>
                  <dd className="font-medium text-ink">{details.contactEmail}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-soft">Status</dt>
                  <dd className="font-medium text-ink">{details.status}</dd>
                </div>
                <p className="pt-1 text-ink-soft">{details.nextStep}</p>
              </dl>
            )}
            {me?.role === 'admin' && (
              <p className="mt-6 text-center text-sm">
                <Link
                  to="/admin/deletion-requests"
                  className="font-medium text-brand-700 hover:underline"
                >
                  View deletion requests
                </Link>
              </p>
            )}
          </>
        ) : formError ? (
          <Alert variant="error" className="mt-6">
            {formError}
          </Alert>
        ) : (
          <p className="mt-6 text-sm text-ink-soft">Verifying your email…</p>
        )}

        <p className="mt-7 text-center text-sm text-ink-soft">
          <Link
            to="/request-deletion"
            className="font-medium text-brand-700 hover:underline"
          >
            Request deletion
          </Link>
        </p>
      </div>
    </div>
  );
}
