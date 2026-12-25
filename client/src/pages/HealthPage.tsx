import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { getApiBaseUrl } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

/**
 * Public service status page. Reads the existing GET /api/health
 * probe (status + per-dependency checks) and explains it in plain
 * English. No account needed; nothing here is editable.
 */

type CheckState = 'ok' | 'unreachable';

interface HealthResponse {
  success: boolean;
  status: 'ok' | 'degraded' | 'down';
  checks: { mongo: CheckState; ai: CheckState };
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'loaded'; health: HealthResponse; checkedAt: Date }
  | { kind: 'unreachable'; checkedAt: Date };

const OVERALL: Record<
  HealthResponse['status'],
  { label: string; detail: string }
> = {
  ok: {
    label: 'Everything is working',
    detail: 'Recipes, pantry, planner, grocery lists and AI features are all available.',
  },
  degraded: {
    label: 'Mostly working — AI is unavailable',
    detail:
      'Recipes, pantry, planner and grocery lists work as normal. AI features (assistant, AI ideas, fridge photo) may not answer right now. The AI helper sometimes sleeps when nobody is using it and wakes up on its own, so this often clears in a minute.',
  },
  down: {
    label: 'MealMate is not working right now',
    detail:
      'The main service cannot reach its data, so recipes and lists may not load. Please try again in a few minutes.',
  },
};

function CheckCard({
  title,
  detail,
  state,
}: {
  title: string;
  detail: string;
  state: CheckState | 'unknown';
}) {
  const label =
    state === 'ok' ? 'Working' : state === 'unreachable' ? 'Not responding' : 'Unknown';
  return (
    <div className="rounded-2xl border border-line bg-card p-5">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-serif text-lg font-semibold text-ink">{title}</h2>
        <span
          className={
            state === 'ok'
              ? 'shrink-0 rounded-full border border-sage-500/40 bg-sage-50 px-2.5 py-0.5 text-xs font-semibold text-sage-700'
              : 'shrink-0 rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs font-semibold text-ink-soft'
          }
        >
          {label}
        </span>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-ink-soft">{detail}</p>
    </div>
  );
}

export function HealthPage() {
  usePageMetadata({
    title: 'Service status | MealMate',
    description:
      'Check whether MealMate recipes, lists and AI features are working right now.',
  });

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef(0);

  const check = useCallback(async () => {
    const request = ++requestRef.current;
    setRefreshing(true);
    try {
      // /api/health answers 503 with the same JSON body when the main
      // service is down, so read the body either way instead of
      // treating a non-200 as "no information".
      const res = await fetch(`${getApiBaseUrl()}/health`, {
        headers: { Accept: 'application/json' },
      });
      const body = (await res.json()) as Partial<HealthResponse>;
      if (request !== requestRef.current) return;
      if (
        (body.status === 'ok' || body.status === 'degraded' || body.status === 'down') &&
        body.checks &&
        (body.checks.mongo === 'ok' || body.checks.mongo === 'unreachable') &&
        (body.checks.ai === 'ok' || body.checks.ai === 'unreachable')
      ) {
        setState({
          kind: 'loaded',
          health: body as HealthResponse,
          checkedAt: new Date(),
        });
      } else {
        setState({ kind: 'unreachable', checkedAt: new Date() });
      }
    } catch {
      if (request === requestRef.current) {
        setState({ kind: 'unreachable', checkedAt: new Date() });
      }
    } finally {
      if (request === requestRef.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const overall =
    state.kind === 'loaded'
      ? OVERALL[state.health.status]
      : state.kind === 'unreachable'
        ? {
            label: 'We could not check the service',
            detail:
              'Your browser could not reach MealMate to ask. This can be your connection, or the service being down. Try again in a moment.',
          }
        : { label: 'Checking…', detail: 'Asking MealMate how it is doing.' };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="border-b border-line pb-5">
        <p className="mm-eyebrow">Service status</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold text-ink">
          Is MealMate working?
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          A live check of the parts MealMate needs. No account needed.
        </p>
      </header>

      <section
        aria-live="polite"
        className="rounded-2xl border border-line bg-card p-5 shadow-soft"
      >
        <h2 className="font-serif text-xl font-semibold text-ink">
          {overall.label}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          {overall.detail}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => void check()}
            disabled={refreshing}
          >
            {refreshing ? 'Checking…' : 'Check again'}
          </Button>
          {state.kind !== 'loading' && (
            <span className="text-xs text-ink-mute">
              Last checked{' '}
              {state.checkedAt.toLocaleTimeString([], {
                hour: 'numeric',
                minute: '2-digit',
                second: '2-digit',
              })}
            </span>
          )}
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <CheckCard
          title="Recipes, pantry and lists"
          detail="The main service and its data. If this is not responding, recipes, your pantry, planner and grocery lists may not load."
          state={state.kind === 'loaded' ? state.health.checks.mongo : 'unknown'}
        />
        <CheckCard
          title="AI helper"
          detail="Powers the assistant, AI recipe ideas and fridge-photo scanning. MealMate still works without it; it also sleeps when idle and wakes on use."
          state={state.kind === 'loaded' ? state.health.checks.ai : 'unknown'}
        />
      </div>

      <p className="text-xs leading-relaxed text-ink-mute">
        This page asks the service directly each time you check. A
        “not responding” AI helper is common on the free hosting tier
        and usually clears once someone uses an AI feature.
      </p>
    </div>
  );
}
