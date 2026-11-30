import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import {
  useLinkHealth,
  useRunLinkCheck,
  type LinkCheckItem,
} from '@/hooks/useLinkHealth';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

const KIND_LABELS: Record<LinkCheckItem['kind'], string> = {
  'recipe-image': 'Recipe image',
  'site-page': 'Site page',
  'external-link': 'External link',
};

function kindLabel(kind: LinkCheckItem['kind']): string {
  return KIND_LABELS[kind] ?? kind;
}

function statusLabel(item: LinkCheckItem): string {
  return item.status === 'error' ? 'Failed to load' : `HTTP ${item.status}`;
}

/**
 * Admin-only link-health page: the latest internal broken links/images
 * check. The server runs the check once shortly after startup and then
 * daily (it only fires while the server is awake — the free tier sleeps
 * overnight), and emails the owner inbox once about newly broken items.
 * "Check now" triggers a fresh run in the background; the page
 * refetches once after 45s to pick up the fresh report.
 *
 * Guard mirrors the other admin pages: a signed-out visitor goes to
 * sign in, and a signed-in non-admin is told the page needs the admin
 * account.
 */
export function AdminLinkHealthPage() {
  usePageMetadata({
    title: 'Link health | MealMate',
    description: 'Admin report of the internal broken links and images check.',
  });

  const user = useAuthStore((s) => s.user);
  const reportQuery = useLinkHealth();
  const runCheck = useRunLinkCheck();
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // One delayed refetch after a manual run — not polling.
  useEffect(
    () => () => {
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
    },
    []
  );

  if (!user) {
    return (
      <Navigate to="/login" replace state={{ from: '/admin/link-health' }} />
    );
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Link health
          </h1>
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            You&apos;re signed in, but the link-health report needs the
            admin account. Sign in as the admin account.
          </div>
          <Link
            to="/login?returnTo=%2Fadmin%2Flink-health"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  async function handleCheckNow() {
    setActionError(null);
    setNotice(null);
    try {
      await runCheck.mutateAsync();
      setNotice(
        'Check started — it takes about a minute. This page will refresh with the new result.'
      );
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      refetchTimer.current = setTimeout(() => {
        void reportQuery.refetch();
      }, 45_000);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not start the check.'));
    }
  }

  const report = reportQuery.data;
  const items = report?.items ?? [];
  const broken = items.filter((item) => !item.ok);
  const okCount = items.length - broken.length;

  return (
    <div className="mx-auto mt-10 w-full max-w-2xl">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Link health
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          The server checks every recipe image, site page, and attributions
          link once shortly after startup and then daily, and emails the
          owner inbox when something newly breaks. A broken Pollinations
          image is fixed on the spot when its plain form loads.
        </p>

        <div className="mt-6">
          <Button
            loading={runCheck.isPending}
            onClick={() => void handleCheckNow()}
          >
            Check now
          </Button>
        </div>

        {reportQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : reportQuery.isError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            Could not load the link-health report. Please try again.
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

            {!report || !report.lastCheckedAt ? (
              <p className="mt-6 text-sm text-ink-soft">
                No check has run yet. Use &ldquo;Check now&rdquo; to run one.
              </p>
            ) : (
              <>
                <p className="mt-6 text-sm text-ink-soft">
                  {`Last checked ${formatDate(report.lastCheckedAt)} · ${okCount} of ${items.length} OK`}
                </p>
                {broken.length === 0 ? (
                  <p className="mt-3 text-sm text-ink-soft">
                    All links and images are working.
                  </p>
                ) : (
                  <ul className="mt-3 flex flex-col gap-3">
                    {broken.map((item) => (
                      <li
                        key={`${item.kind}:${item.url}`}
                        className="rounded-xl border border-line bg-canvas-soft px-4 py-3"
                      >
                        <p className="text-sm font-semibold text-ink">
                          {item.label}
                          {item.fixed && (
                            <span className="ml-2 inline-block rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-800">
                              Fixed
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft">
                          {`${kindLabel(item.kind)} · ${statusLabel(item)}`}
                        </p>
                        <p className="mt-0.5 break-all text-sm">
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-brand-700 hover:underline"
                          >
                            {item.url}
                          </a>
                        </p>
                        {item.fixed && (
                          <p className="mt-0.5 text-sm text-ink-soft">
                            The stored image was rewritten to its plain form,
                            which loads. The next check verifies the new URL.
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
