import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useVerifyContactEmail } from '@/hooks/useAuth';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

/**
 * Landing page for the contact-verification link emailed with every
 * deletion request. Clicking it proves the requester controls the
 * contact address — only then can a flag on the request count as a
 * strike toward suspension.
 *
 * The token is single-use, so the verify call fires exactly once: the ref
 * guard stops React StrictMode's dev double-invoke from consuming it twice.
 */
export function VerifyContactEmailPage() {
  usePageMetadata({
    title: 'Verify Contact Email | MealMate',
    description: 'Verify the contact email on your MealMate account deletion request.',
  });

  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [done, setDone] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const verifyContactEmail = useVerifyContactEmail();
  const submittedRef = useRef(false);

  useEffect(() => {
    if (!token || submittedRef.current) return;
    submittedRef.current = true;
    verifyContactEmail
      .mutateAsync({ token })
      .then(() => {
        setDone(true);
      })
      .catch((err) => {
        setFormError(
          extractErrorMessage(err, 'Invalid or expired verification link.')
        );
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div className="mx-auto mt-10 w-full max-w-md">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Delete your account</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Verify <span className="italic text-brand-700">contact email</span>
        </h1>

        {!token ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            This verification link is missing its token. Submit a new
            deletion request to get a fresh one.
          </div>
        ) : done ? (
          <p
            role="status"
            className="mt-6 rounded-md border border-brand-200 bg-brand-50 px-3.5 py-2.5 text-sm text-brand-800"
          >
            Contact email verified.
          </p>
        ) : formError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            {formError}
          </div>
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
