import { useState } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  useMetricsSummary,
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
  const metricsQuery = useMetricsSummary();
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
        `AI recipe search updated — ${summary.synced} updated, ${summary.skipped} skipped, ${summary.failed} failed.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not update AI recipe search.')
      );
    }
  }

  async function handleRunDeletionSweep() {
    clearFeedback();
    try {
      const summary = await runDeletionSweep.mutateAsync();
      setNotice(
        `Scheduled deletions done — ${summary.due} due, ${summary.claimed} started, ${summary.deleted} deleted, ${summary.failed} failed.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not run scheduled deletions.')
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
          When each scheduled job last ran.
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
            <MetricsCard
              metrics={metricsQuery.data}
              isError={metricsQuery.isError}
            />
            <AiMonitoringCard
              ai={metricsQuery.data?.ai}
              isError={metricsQuery.isError}
              isPending={metricsQuery.isPending}
            />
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
          <p className="text-sm font-semibold text-ink">AI recipe search update</p>
          {status.ragSync.lastRun && (
            <OutcomePill outcome={status.ragSync.lastRun.outcome} />
          )}
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Updates AI recipe search with the latest recipes — when the server starts and after every recipe change.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.ragSync.lastRun ? (
            `Last run ${formatDateTime(status.ragSync.lastRun.ranAt)} — ${status.ragSync.lastRun.synced} updated, ${status.ragSync.lastRun.skipped} skipped, ${status.ragSync.lastRun.failed} failed.`
          ) : (
            'Never run.'
          )}
        </p>
        <div className="mt-3">
          <Button size="sm" loading={ragSyncPending} onClick={onRunRagSync}>
            Update AI recipe search now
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
          Fixes recipe image links that stopped working after an update. Runs when the server starts.
        </p>
        <p className="mt-2 text-sm text-ink">
          {status.imageRepair.lastRun ? (
            `Last run ${formatDateTime(status.imageRepair.lastRun.ranAt)} — ${status.imageRepair.lastRun.legacyChecked} old links checked, ${status.imageRepair.lastRun.repaired} fixed, ${status.imageRepair.lastRun.skipped} skipped; ${status.imageRepair.lastRun.normalizeChecked} links checked for cleanup, ${status.imageRepair.lastRun.normalized} cleaned up, ${status.imageRepair.lastRun.stillBroken} still broken.`
          ) : (
            'Never run.'
          )}
        </p>
        <p className="mt-2 text-sm text-ink-soft">
          Runs when the server starts. There is no button to run it now.
        </p>
      </li>

      <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ink">Scheduled account deletions</p>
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
            `Last run ${formatDateTime(status.deletionSweep.lastRun.ranAt)} — ${status.deletionSweep.lastRun.due} due, ${status.deletionSweep.lastRun.claimed} started, ${status.deletionSweep.lastRun.deleted} deleted, ${status.deletionSweep.lastRun.failed} failed.`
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
            Run scheduled deletions now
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
          <p className="text-sm font-semibold text-ink">AI recipe re-check</p>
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

function MetricsCard({
  metrics,
  isError,
}: {
  metrics: ReturnType<typeof useMetricsSummary>['data'];
  isError: boolean;
}) {
  return (
    <div className="mt-6 rounded-xl border border-line bg-canvas-soft px-4 py-4">
      <p className="text-sm font-semibold text-ink">Server traffic</p>
      <p className="mt-1 text-sm text-ink-soft">
        Requests handled since the server last started, and the slowest
        routes on average.
      </p>
      {isError || !metrics ? (
        <p className="mt-2 text-sm text-ink">
          {isError ? 'Could not load traffic numbers.' : 'Loading…'}
        </p>
      ) : !metrics.available ? (
        <p className="mt-2 text-sm text-ink">Traffic numbers are not available.</p>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink">
            {metrics.totalRequests} requests
            {Object.entries(metrics.byStatusClass)
              .sort()
              .map(([cls, n]) => ` · ${n} ${cls}`)
              .join('')}
            {` · up ${Math.floor(metrics.uptimeSeconds / 60)} min`}
          </p>
          {metrics.slowestRoutes.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-ink-soft">
              {metrics.slowestRoutes.map((r) => (
                <li key={`${r.method} ${r.route}`}>
                  {r.method} {r.route} — {r.meanSeconds.toFixed(3)}s average,{' '}
                  {r.count} requests
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}


function AiMonitoringCard({
  ai,
  isError,
  isPending,
}: {
  ai: NonNullable<ReturnType<typeof useMetricsSummary>['data']>['ai'];
  isError: boolean;
  isPending: boolean;
}) {
  return (
    <div className="mt-4 rounded-xl border border-line bg-canvas-soft px-4 py-4">
      <p className="text-sm font-semibold text-ink">AI service</p>
      <p className="mt-1 text-sm text-ink-soft">
        Whether the AI service is answering, how fast, and how often it
        fails. Counts restart when the AI service restarts.
      </p>
      {isPending ? (
        <p className="mt-2 text-sm text-ink">Checking the AI service…</p>
      ) : isError || !ai ? (
        <p className="mt-2 text-sm text-ink">
          Could not load AI service numbers.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink">
            {ai.reachable
              ? `Answering${ai.probeLatencyMs !== null ? ` (${ai.probeLatencyMs} ms health check)` : ''}`
              : 'Not answering right now (it may be asleep or down; the rest of the app keeps working)'}
            {ai.llm.available === null
              ? ' · AI model not confirmed (the capabilities check got no answer; that alone does not mean the model is down)'
              : ` · AI model ${ai.llm.available ? `configured${ai.llm.provider ? ` via ${ai.llm.provider}` : ''}${ai.llm.model ? ` (${ai.llm.model})` : ''}` : 'not configured'}`}
          </p>
          {ai.alerts && ai.alerts.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-ink">
              {ai.alerts.map((alert) => (
                <li key={alert.id}>
                  {alert.severity === 'critical' ? 'Alert: ' : 'Warning: '}
                  {alert.message}
                </li>
              ))}
            </ul>
          )}
          {ai.totalRequests !== null && (
            <p className="mt-1 text-sm text-ink-soft">
              {ai.totalRequests} AI requests since it last started
              {ai.failedRequests !== null &&
                ` · ${ai.failedRequests} failed${ai.failureRate !== null ? ` (${ai.failureRate}%)` : ''}`}
              {ai.llmCalls &&
                ai.llmCalls.total > 0 &&
                ` · model calls ${ai.llmCalls.ok} ok / ${ai.llmCalls.failed} failed`}
            </p>
          )}
          {ai.slowestEndpoints.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-ink-soft">
              {ai.slowestEndpoints.map((e) => (
                <li key={e.endpoint}>
                  {e.endpoint}
                  {e.meanSeconds !== null &&
                    ` — ${e.meanSeconds.toFixed(3)}s average`}
                  , {e.requests} requests
                  {e.failures > 0 && `, ${e.failures} failed`}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-sm text-ink-soft">
            {ai.history.samples === 0
              ? 'No health-check history yet in this server run.'
              : `Recent health checks: ${ai.history.availabilityPercent ?? '—'}% answered (${ai.history.samples} checks since the server started)` +
                (ai.history.meanProbeLatencyMs !== null
                  ? ` · average ${ai.history.meanProbeLatencyMs} ms, p95 ${ai.history.p95ProbeLatencyMs ?? '—'} ms`
                  : '') +
                (ai.history.consecutiveFailures > 0
                  ? ` · last ${ai.history.consecutiveFailures} check${ai.history.consecutiveFailures === 1 ? '' : 's'} failed`
                  : ai.history.lastFailureAt
                    ? ` · last failure ${formatDateTime(ai.history.lastFailureAt)}`
                    : ' · no failures recorded')}
          </p>
        </>
      )}
    </div>
  );
}
