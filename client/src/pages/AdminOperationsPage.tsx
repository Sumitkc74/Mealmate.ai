import { useState } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  useOpsStatus,
  useRunRagSync,
  useRunDeletionSweep,
  type OpsOutcome,
  type OpsStatus,
} from '@/hooks/useOpsStatus';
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

const OUTCOME_PILL: Record<OpsOutcome, string> = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  partial: 'border-amber-200 bg-amber-50 text-amber-800',
  failed: 'border-rose-200 bg-rose-50 text-rose-800',
};

const OUTCOME_LABEL: Record<OpsOutcome, string> = {
  ok: 'OK',
  partial: 'Partial',
  failed: 'Failed',
};

/**
 * Admin-only operations view: the last recorded run of every
 * background job, newest first by job, with run-now triggers for the
 * RAG sync and the deletion sweep. Link check and re-verify already
 * have their own status pages — this page only points at them.
 *
 * Guard mirrors the other admin pages: a signed-out visitor goes to
 * sign in, and a signed-in non-admin is told the page needs the admin
 * account.
 */
export function AdminOperationsPage() {
  usePageMetadata({
    title: 'Operations | MealMate',
    description: 'Admin status of the background jobs.',
  });

  const user = useAuthStore((s) => s.user);
  const opsQuery = useOpsStatus();
  const runRagSync = useRunRagSync();
  const runDeletionSweep = useRunDeletionSweep();
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!user) {
    return (
      <Navigate to="/login" replace state={{ from: '/admin/operations' }} />
    );
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Operations
          </h1>
          <Alert variant="error" className="mt-6">
            You&apos;re signed in, but operations need the admin account.
            Sign in as the admin account.
          </Alert>
          <Link
            to="/login?returnTo=%2Fadmin%2Foperations"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  function clearFeedback() {
    setActionError(null);
    setNotice(null);
  }

  async function handleRunRagSync() {
    clearFeedback();
    try {
      const summary = await runRagSync.mutateAsync();
      setNotice(
        `RAG sync done — ${summary.synced} synced, ${summary.skipped} skipped, ${summary.failed} failed.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not run the RAG sync.')
      );
    }
  }

  async function handleRunDeletionSweep() {
    clearFeedback();
    try {
      const summary = await runDeletionSweep.mutateAsync();
      setNotice(
        `Deletion sweep done — ${summary.due} due, ${summary.claimed} claimed, ${summary.deleted} deleted, ${summary.failed} failed.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not run the deletion sweep.')
      );
    }
  }

  return (
    <div className="mx-auto mt-6 w-full max-w-4xl">
      <AdminNav />
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Operations
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Background jobs: what ran last, and run one now if needed.
        </p>
        <DismissibleHint hintKey="admin-operations-intro" className="mt-3">
          Jobs that run on a schedule record their last run here. Link
          check and re-verify have their own pages — this page only
          shows when they last ran.
        </DismissibleHint>

        {opsQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : opsQuery.isError ? (
          <Alert variant="error" className="mt-6">
            Could not load operations status. Please try again.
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
            <OpsJobList
              status={opsQuery.data}
              ragSyncPending={runRagSync.isPending}
              sweepPending={runDeletionSweep.isPending}
              onRunRagSync={() => void handleRunRagSync()}
              onRunDeletionSweep={() => void handleRunDeletionSweep()}
            />
          </>
        )}
      </div>
    </div>
  );
}

interface OpsJobListProps {
  status: OpsStatus;
  ragSyncPending: boolean;
  sweepPending: boolean;
  onRunRagSync: () => void;
  onRunDeletionSweep: () => void;
}

function OutcomePill({ outcome }: { outcome: OpsOutcome }) {
  return (
    <span
      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${OUTCOME_PILL[outcome]}`}
    >
      {OUTCOME_LABEL[outcome]}
    </span>
  );
}

function OpsJobList({
  status,
  ragSyncPending,
  sweepPending,
  onRunRagSync,
  onRunDeletionSweep,
}: OpsJobListProps) {
  return (
    <ul className="mt-6 grid gap-4 lg:grid-cols-2">
      <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">RAG sync</p>
          {status.ragSync.lastRun && (
            <OutcomePill outcome={status.ragSync.lastRun.outcome} />
          )}
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Syncs the recipe library into the AI service&apos;s search
          index — at startup and after every recipe change.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.ragSync.lastRun ? (
            `Last run ${formatDateTime(status.ragSync.lastRun.ranAt)} — ${status.ragSync.lastRun.synced} synced, ${status.ragSync.lastRun.skipped} skipped, ${status.ragSync.lastRun.failed} failed.`
          ) : (
            'Never run.'
          )}
        </p>
        <div className="mt-3">
          <Button size="sm" loading={ragSyncPending} onClick={onRunRagSync}>
            Run RAG sync now
          </Button>
        </div>
      </li>

      <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">Image repair</p>
          {status.imageRepair.lastRun && (
            <OutcomePill outcome={status.imageRepair.lastRun.outcome} />
          )}
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Rewrites image URLs that point at server-disk files a deploy
          wiped, and strips query strings off Pollinations URLs — at
          server startup.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.imageRepair.lastRun ? (
            `Last run ${formatDateTime(status.imageRepair.lastRun.ranAt)} — legacy ${status.imageRepair.lastRun.legacyChecked} checked, ${status.imageRepair.lastRun.repaired} repaired, ${status.imageRepair.lastRun.skipped} skipped; normalize ${status.imageRepair.lastRun.normalizeChecked} checked, ${status.imageRepair.lastRun.normalized} normalized, ${status.imageRepair.lastRun.stillBroken} still broken.`
          ) : (
            'Never run.'
          )}
        </p>
        <p className="mt-2 text-sm text-ink-soft">
          Runs at server startup — no run-now trigger.
        </p>
      </li>

      <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">Deletion sweep</p>
          {status.deletionSweep.lastRun && (
            <OutcomePill outcome={status.deletionSweep.lastRun.outcome} />
          )}
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Deletes accounts whose scheduled-deletion date has passed —
          every 10 minutes.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.deletionSweep.lastRun ? (
            `Last run ${formatDateTime(status.deletionSweep.lastRun.ranAt)} — ${status.deletionSweep.lastRun.due} due, ${status.deletionSweep.lastRun.claimed} claimed, ${status.deletionSweep.lastRun.deleted} deleted, ${status.deletionSweep.lastRun.failed} failed.`
          ) : (
            'Never run.'
          )}
        </p>
        <div className="mt-3">
          <Button
            size="sm"
            loading={sweepPending}
            onClick={onRunDeletionSweep}
          >
            Run deletion sweep now
          </Button>
        </div>
      </li>

      <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">Link check</p>
          {status.linkCheck.lastRun && (
            <OutcomePill outcome={status.linkCheck.lastRun.outcome} />
          )}
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Checks every recipe image, site page, and attributions link —
          shortly after startup and daily.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.linkCheck.lastRun
            ? `Last run ${formatDateTime(status.linkCheck.lastRun.ranAt)}`
            : 'Never run.'}
        </p>
        <p className="mt-2 text-sm">
          <Link
            to={status.linkCheck.href}
            className="font-semibold text-brand-700 hover:underline"
          >
            Open link health
          </Link>
        </p>
      </li>

      <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">Re-verify</p>
          {status.reverify.lastRun && (
            <OutcomePill outcome={status.reverify.lastRun.outcome} />
          )}
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Re-checks recipes whose AI check was unavailable — every 10
          minutes.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.reverify.lastRun
            ? `Last run ${formatDateTime(status.reverify.lastRun.ranAt)}`
            : 'Never run.'}
        </p>
        <p className="mt-2 text-sm">
          <Link
            to={status.reverify.href}
            className="font-semibold text-brand-700 hover:underline"
          >
            Open review queue
          </Link>
        </p>
      </li>
    </ul>
  );
}
