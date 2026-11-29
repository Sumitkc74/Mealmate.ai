import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import {
  useBlockedContacts,
  useLiftSuspension,
  useSuspendedUsers,
  useUnblockContact,
} from '@/hooks/useSuspensionAdmin';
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

/**
 * Admin-only suspension management. Until this page existed, the only way
 * to lift a suspension or unblock a contact was a hand edit in the
 * database — now the admin does it here. The flagged requests themselves
 * stay as the audit trail; lifting or unblocking only restarts the flag
 * count, so a later new flag starts fresh instead of instantly
 * re-suspending or re-blocking.
 *
 * Guard mirrors the settings page: a signed-out visitor goes to sign in,
 * and a signed-in non-admin is told the page needs the admin account.
 * Both actions need an explicit confirm step — a misclick must not
 * silently lift a suspension.
 */
export function AdminSuspensionsPage() {
  usePageMetadata({
    title: 'Suspensions | MealMate',
    description: 'Admin management of suspended accounts and blocked contacts.',
  });

  const user = useAuthStore((s) => s.user);
  const suspendedQuery = useSuspendedUsers();
  const blockedQuery = useBlockedContacts();
  const liftSuspension = useLiftSuspension();
  const unblockContact = useUnblockContact();
  const [confirmingLift, setConfirmingLift] = useState<string | null>(null);
  const [confirmingUnblock, setConfirmingUnblock] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!user) {
    return <Navigate to="/login" replace state={{ from: '/admin/suspensions' }} />;
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Suspensions
          </h1>
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            You&apos;re signed in, but suspension management needs the admin
            account. Sign in as the admin account.
          </div>
          <Link
            to="/login?returnTo=%2Fadmin%2Fsuspensions"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  async function confirmLift(email: string) {
    setActionError(null);
    setNotice(null);
    try {
      await liftSuspension.mutateAsync(email);
      setConfirmingLift(null);
      setNotice(`Suspension lifted for ${email}.`);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not lift the suspension.'));
    }
  }

  async function confirmUnblock(email: string) {
    setActionError(null);
    setNotice(null);
    try {
      await unblockContact.mutateAsync(email);
      setConfirmingUnblock(null);
      setNotice(`Contact unblocked: ${email}.`);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not unblock the contact.'));
    }
  }

  const loading = suspendedQuery.isPending || blockedQuery.isPending;
  const loadError = suspendedQuery.isError || blockedQuery.isError;

  return (
    <div className="mx-auto mt-10 w-full max-w-2xl">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Suspensions
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Accounts suspended for abuse-flagged deletion requests, and
          unregistered contacts blocked from new requests. Lifting a
          suspension or unblocking a contact forgives the flags so far — the
          flagged requests stay on record, but a later new flag starts the
          count fresh.
        </p>

        {loading ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : loadError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            Could not load suspensions. Please try again.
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

            <h2 className="mt-8 text-lg font-semibold text-ink">
              Suspended accounts
            </h2>
            {suspendedQuery.data?.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">No suspended accounts.</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {(suspendedQuery.data ?? []).map((account) => (
                  <li
                    key={account.id}
                    className="rounded-xl border border-line bg-canvas-soft px-4 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {account.name} · {account.email}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          Suspended until {formatDate(account.suspendedUntil)} ·{' '}
                          {flagLabel(account.flagCount)}
                        </p>
                      </div>
                      {confirmingLift === account.email ? (
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            loading={liftSuspension.isPending}
                            onClick={() => void confirmLift(account.email)}
                          >
                            Confirm lift
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setConfirmingLift(null)}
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
                            setConfirmingLift(account.email);
                          }}
                        >
                          Lift suspension
                        </Button>
                      )}
                    </div>
                    {confirmingLift === account.email && (
                      <p className="mt-2 text-sm text-ink-soft">
                        Lift the suspension for {account.email}? They will be
                        able to sign in again, and their earlier flags will
                        not count against them.
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <h2 className="mt-8 text-lg font-semibold text-ink">
              Blocked contacts
            </h2>
            {blockedQuery.data?.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">No blocked contacts.</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {(blockedQuery.data ?? []).map((contact) => (
                  <li
                    key={contact.contactEmail}
                    className="rounded-xl border border-line bg-canvas-soft px-4 py-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-ink">
                          {contact.contactEmail}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          {flagLabel(contact.flagCount)} · cannot submit new
                          deletion requests
                        </p>
                      </div>
                      {confirmingUnblock === contact.contactEmail ? (
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            loading={unblockContact.isPending}
                            onClick={() => void confirmUnblock(contact.contactEmail)}
                          >
                            Confirm unblock
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setConfirmingUnblock(null)}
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
                            setConfirmingUnblock(contact.contactEmail);
                          }}
                        >
                          Unblock
                        </Button>
                      )}
                    </div>
                    {confirmingUnblock === contact.contactEmail && (
                      <p className="mt-2 text-sm text-ink-soft">
                        Unblock {contact.contactEmail}? They will be able to
                        submit deletion requests again. Earlier flags will not
                        count against them.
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
