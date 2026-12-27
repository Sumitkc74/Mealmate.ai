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
type AiModelState = 'gemini' | 'fallback' | 'not_configured' | 'unknown';

/**
 * Actual inference health from the AI service's last real model
 * calls. Optional so an older server without it still renders.
 */
interface AiInference {
  connectivity: 'ok' | 'failed' | 'unknown';
  generationVerified: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastErrorKind: string | null;
  consecutiveFailures: number;
}

interface HistoryEntry {
  at: string;
  status: 'ok' | 'degraded' | 'down';
  mongo: CheckState;
  ai: CheckState;
  aiModel: AiModelState;
}

interface Incident {
  startedAt: string;
  endedAt: string | null;
  worstStatus: 'degraded' | 'down';
  checks: number;
  // Optional so an older server without it still renders.
  kind?: 'down' | 'ai_unavailable' | 'model_unknown';
}

interface HealthResponse {
  success: boolean;
  status: 'ok' | 'degraded' | 'down';
  checks: {
    mongo: CheckState;
    ai: CheckState;
    aiModel?: AiModelState;
    aiProvider?: string | null;
    aiModelName?: string | null;
    aiInference?: AiInference | null;
  };
  // Optional so an older server without history still renders.
  history?: HistoryEntry[];
  uptime?: {
    samples: number;
    okPercent: number | null;
    coreOkPercent?: number | null;
    aiOkPercent?: number | null;
    modelUnknownSamples?: number;
    since: string | null;
  };
  incidents?: Incident[];
}

const MODEL_LABEL: Record<AiModelState, { badge: string; detail: string }> = {
  gemini: {
    badge: 'Gemini ready',
    detail:
      'The AI model behind the assistant (Gemini) is set up. Set up is not the same as answering — the “Last AI answer” card below shows whether a real AI reply has actually succeeded.',
  },
  fallback: {
    badge: 'Backup model ready',
    detail:
      'Gemini is not set up, but a backup AI model is. AI features should still answer, possibly with different quality.',
  },
  not_configured: {
    badge: 'No model set up',
    detail:
      'The AI helper is running, but no AI model is set up behind it, so assistant-style features cannot answer. Recipe search by meaning does not need the model and can still work.',
  },
  unknown: {
    badge: 'Not confirmed',
    detail:
      'We could not confirm whether an AI model is set up. That is not proof the model is down — the check itself could not get an answer, so assistant-style features may or may not reply.',
  },
};

const INFERENCE_ERROR_LABEL: Record<string, string> = {
  quota_exceeded: 'the free AI quota was used up',
  model_not_found: 'the set-up model name was not found',
  empty_response: 'the model replied with nothing',
  bad_shape: 'the model reply could not be read',
  configure_failed: 'the model could not be set up',
  api_error: 'the AI provider returned an error',
};

function inferenceCard(inference: AiInference | null | undefined): {
  badge: string;
  state: CheckState | 'unknown';
  detail: string;
} {
  if (!inference) {
    return {
      badge: 'Not reported',
      state: 'unknown',
      detail:
        'The service does not report actual AI answers yet, so this page can only say a model is set up — not that it is answering.',
    };
  }
  const lastSuccess = inference.lastSuccessAt
    ? ` Last successful AI response: ${formatWhen(inference.lastSuccessAt)}.`
    : ' No successful AI response has been recorded since the AI helper last restarted.';
  if (inference.connectivity === 'ok') {
    return {
      badge: 'Answering',
      state: 'ok',
      detail:
        'A real AI reply has succeeded, so the model is not just set up — it is answering.' +
        lastSuccess,
    };
  }
  if (inference.connectivity === 'failed') {
    const reason = inference.lastErrorKind
      ? INFERENCE_ERROR_LABEL[inference.lastErrorKind] ??
        'the AI provider returned an error'
      : 'the AI provider returned an error';
    return {
      badge: 'Last try failed',
      state: 'unknown',
      detail:
        `The last real AI try failed because ${reason}` +
        (inference.consecutiveFailures > 1
          ? ` (${inference.consecutiveFailures} failed tries in a row)`
          : '') +
        '. Assistant-style features may not answer until this clears.' +
        lastSuccess,
    };
  }
  return {
    badge: 'Not tested yet',
    state: 'unknown',
    detail:
      'No AI answer has been tried since the AI helper last restarted, so the model is set up but not yet proven. This check does not send the model a message, because that would spend AI quota.' +
      lastSuccess,
  };
}

const STATUS_LABEL: Record<HistoryEntry['status'], string> = {
  ok: 'Working',
  degraded: 'Partly working',
  down: 'Not working',
};

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'loaded'; health: HealthResponse; checkedAt: Date }
  | { kind: 'unreachable'; checkedAt: Date };

const OVERALL: Record<
  | HealthResponse['status']
  | 'degradedUnknownModel'
  | 'degradedNoModel'
  | 'degradedInferenceFailed',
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
  degradedUnknownModel: {
    label: 'Mostly working — AI model not confirmed',
    detail:
      'Recipes, pantry, planner and grocery lists work as normal, and the AI helper is responding. We just could not confirm which AI model is set up behind it, so assistant-style features may or may not answer. This check does not send the model a message.',
  },
  degradedNoModel: {
    label: 'Mostly working — no AI model set up',
    detail:
      'Recipes, pantry, planner and grocery lists work as normal, and search by meaning can still work. No AI model is set up behind the AI helper, so assistant-style features cannot answer right now.',
  },
  degradedInferenceFailed: {
    label: 'Mostly working — AI answers are failing',
    detail:
      'Recipes, pantry, planner and grocery lists work as normal, and search by meaning can still work. The AI model is set up, but its last real try failed, so assistant-style features may not answer right now. The “Last AI answer” card below says when it last succeeded.',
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
  badge,
}: {
  title: string;
  detail: string;
  state: CheckState | 'unknown';
  badge?: string;
}) {
  const label =
    badge ??
    (state === 'ok' ? 'Working' : state === 'unreachable' ? 'Not responding' : 'Unknown');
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
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">{detail}</p>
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

  // Defence in depth: an older server could report overall `ok`
  // while the model check says unknown/not set up. That is degraded,
  // not "everything is working". A missing aiModel (older server
  // without the field) keeps the server's own verdict.
  const effectiveStatus: HealthResponse['status'] =
    state.kind === 'loaded' &&
    state.health.status === 'ok' &&
    (state.health.checks.aiModel === 'unknown' ||
      state.health.checks.aiModel === 'not_configured' ||
      state.health.checks.aiInference?.connectivity === 'failed')
      ? 'degraded'
      : state.kind === 'loaded'
        ? state.health.status
        : 'degraded';
  const overall =
    state.kind === 'loaded'
      ? effectiveStatus === 'degraded' &&
        state.health.checks.ai === 'ok' &&
        state.health.checks.aiModel === 'unknown'
        ? OVERALL.degradedUnknownModel
        : effectiveStatus === 'degraded' &&
            state.health.checks.ai === 'ok' &&
            state.health.checks.aiModel === 'not_configured'
          ? OVERALL.degradedNoModel
          : effectiveStatus === 'degraded' &&
              state.health.checks.ai === 'ok' &&
              state.health.checks.aiInference?.connectivity === 'failed'
            ? OVERALL.degradedInferenceFailed
            : OVERALL[effectiveStatus]
      : state.kind === 'unreachable'
        ? {
            label: 'We could not check the service',
            detail:
              'Your browser could not reach MealMate to ask. This can be your connection, or the service being down. Try again in a moment.',
          }
        : { label: 'Checking…', detail: 'Asking MealMate how it is doing.' };

  const inference = inferenceCard(
    state.kind === 'loaded' ? state.health.checks.aiInference : undefined
  );

  return (
    <div className="mx-auto max-w-3xl space-y-7 sm:space-y-8">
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
        <div className="mt-5 flex flex-wrap items-center gap-3">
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

      <div className="grid gap-5 sm:grid-cols-2">
        <CheckCard
          title="Recipes, pantry and lists"
          detail="The main service and its data. If this is not responding, recipes, your pantry, planner and grocery lists may not load."
          state={state.kind === 'loaded' ? state.health.checks.mongo : 'unknown'}
        />
        <CheckCard
          title="AI helper"
          detail="The service behind the assistant, AI recipe ideas, fridge-photo scanning and search by meaning. MealMate still works without it; it also sleeps when idle and wakes on use."
          state={state.kind === 'loaded' ? state.health.checks.ai : 'unknown'}
        />
        <CheckCard
          title="AI model"
          detail={
            MODEL_LABEL[
              state.kind === 'loaded'
                ? (state.health.checks.aiModel ?? 'unknown')
                : 'unknown'
            ].detail +
            (state.kind === 'loaded' && state.health.checks.aiModelName
              ? ` The AI helper reports the configured model as ${state.health.checks.aiModelName}.`
              : '')
          }
          state={
            state.kind === 'loaded' &&
            (state.health.checks.aiModel === 'gemini' ||
              state.health.checks.aiModel === 'fallback')
              ? 'ok'
              : 'unknown'
          }
          badge={
            MODEL_LABEL[
              state.kind === 'loaded'
                ? (state.health.checks.aiModel ?? 'unknown')
                : 'unknown'
            ].badge
          }
        />
        <CheckCard
          title="Last AI answer"
          detail={inference.detail}
          state={inference.state}
          badge={inference.badge}
        />
      </div>

      {state.kind === 'loaded' && state.health.uptime && (
        <section className="rounded-2xl border border-line bg-card p-5">
          <h2 className="font-serif text-lg font-semibold text-ink">
            Recent checks
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">
            {state.health.uptime.okPercent !== null
              ? `Fully working, including a confirmed AI model, in ${state.health.uptime.okPercent}% of the last ${state.health.uptime.samples} checks` +
                (state.health.uptime.coreOkPercent != null
                  ? `; recipes, pantry and lists answered in ${state.health.uptime.coreOkPercent}%`
                  : '') +
                (state.health.uptime.modelUnknownSamples
                  ? `; in ${state.health.uptime.modelUnknownSamples} ${state.health.uptime.modelUnknownSamples === 1 ? 'check' : 'checks'} the AI model simply could not be confirmed, which is not counted as fully working`
                  : '')
              : 'No checks recorded yet'}
            {state.health.uptime.since
              ? `, since ${formatWhen(state.health.uptime.since)}.`
              : '.'}{' '}
            Checks are saved for 30 days, so this history survives server
            restarts — but it only covers times a check actually ran, so
            it is a recent snapshot, not a full uptime record.
          </p>

          {state.health.incidents && state.health.incidents.length > 0 ? (
            <ul className="mt-4 space-y-3">
              {[...state.health.incidents].reverse().map((incident) => (
                <li
                  key={incident.startedAt}
                  className="rounded-xl border border-line bg-canvas px-4 py-3 text-sm text-ink-soft"
                >
                  <span className="font-semibold text-ink">
                    {incident.kind === 'model_unknown'
                      ? 'AI model could not be confirmed'
                      : incident.worstStatus === 'down' || incident.kind === 'down'
                        ? 'MealMate was not working'
                        : 'AI was unavailable'}
                  </span>{' '}
                  from {formatWhen(incident.startedAt)}
                  {incident.endedAt
                    ? ` until ${formatWhen(incident.endedAt)}`
                    : ' — still ongoing'}
                  {' '}({incident.checks}{' '}
                  {incident.checks === 1 ? 'check' : 'checks'})
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-ink-soft">
              No problems seen in the recorded checks.
            </p>
          )}

          {state.health.history && state.health.history.length > 0 && (
            <ul className="mt-4 space-y-2.5 text-xs text-ink-mute">
              {[...state.health.history].slice(-10).reverse().map((entry) => (
                <li key={entry.at} className="flex flex-wrap gap-x-2">
                  <span>{formatWhen(entry.at)}</span>
                  <span className="font-semibold text-ink-soft">
                    {STATUS_LABEL[entry.status]}
                  </span>
                  <span>
                    data {entry.mongo === 'ok' ? 'working' : 'not responding'} ·
                    AI helper {entry.ai === 'ok' ? 'working' : 'not responding'} ·
                    model {MODEL_LABEL[entry.aiModel ?? 'unknown'].badge.toLowerCase()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <p className="text-xs leading-relaxed text-ink-mute">
        This page asks the service directly each time you check. A
        “not responding” AI helper is common on the free hosting tier
        and usually clears once someone uses an AI feature.
      </p>
    </div>
  );
}
