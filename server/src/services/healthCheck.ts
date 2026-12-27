/**
 * Deep health check behind GET /api/health.
 *
 * The old route answered { success: true } unconditionally, so a probe
 * could not distinguish a running process from a working application.
 * This checks the two dependencies that matter:
 *
 * - MongoDB (ping): the core datastore. If it is unreachable nothing in
 *   the app works, so the route reports `down` and HTTP 503.
 * - AI service (GET /health, short timeout): AI features degrade without
 *   it, but the core app (recipes, pantry, planner, grocery) keeps
 *   working, and on the free tier the AI service sleeps routinely — so
 *   an unreachable AI service reports `degraded` with HTTP 200 and
 *   success: true. That also keeps the keep-alive hook (which requires
 *   success: true) from false-alarming every time the AI service naps.
 *
 * Results are cached briefly and concurrent callers share one in-flight
 * probe, so frequent polling cannot hammer Mongo or the AI service.
 *
 * The AI check distinguishes the AI *service* (process up, search model
 * loaded) from the AI *model* behind it: a parallel GET /capabilities
 * reports config presence only (is a Gemini key configured, or a
 * fallback provider?) and never calls Gemini, so it spends no quota.
 * "Service up but no model configured" is a real, different state from
 * "service asleep", and the status page labels them separately. The
 * overall status is only `ok` when a model is known to be configured
 * (Gemini or a fallback): model availability `unknown` (capabilities
 * probe failed/timed out/unrecognised) or `not_configured` reports
 * `degraded`, never a false "everything is working".
 *
 * Configured is not the same as answering. The same /capabilities
 * reply carries the AI service's in-process inference state
 * (`llm.gemini_health`: whether the last real model call succeeded,
 * when the last successful answer was, and how the last failure
 * failed). That is exposed as `checks.aiInference` so the public
 * status page can show actual inference health, not just config
 * presence. Reading it makes no model call and spends no quota.
 * A last attempt that failed reports `degraded`; no attempt yet
 * since the AI service restarted (`connectivity: 'unknown'`) does
 * not degrade on its own — the page labels it "not tested yet"
 * instead of claiming the model is proven.
 *
 * Every real probe is also kept in a small history ring so /status can
 * show recent checks, uptime and incidents. The ring is hydrated once
 * from MongoDB (services/availabilityHistory, 30-day TTL) and every
 * probe is persisted back, so the history survives restarts/deploys.
 * It only covers moments when a probe actually ran and Mongo was up
 * to store it — gaps are possible and the page says so plainly. It is
 * a recent-checks view, not a contractual uptime record.
 */
import axios from 'axios';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { recordAiHealth } from './aiMonitoring';
import {
  loadAvailabilitySamples,
  recordAvailabilitySample,
} from './availabilityHistory';

export type CheckState = 'ok' | 'unreachable';

/** What the AI service reports about its language model (config only). */
export type AiModelState = 'gemini' | 'fallback' | 'not_configured' | 'unknown';

export interface HealthHistoryEntry {
  at: string; // ISO timestamp of the probe
  status: 'ok' | 'degraded' | 'down';
  mongo: CheckState;
  ai: CheckState;
  aiModel: AiModelState;
}

export interface HealthIncident {
  startedAt: string;
  /** Null while the incident is still the latest state. */
  endedAt: string | null;
  worstStatus: 'degraded' | 'down';
  checks: number;
  /**
   * Why the run was not fully ok, in the most specific honest terms:
   * `down` (core data unreachable), `ai_unavailable` (AI helper not
   * responding, or responding with no model set up), or
   * `model_unknown` (core + AI helper responded, but the model config
   * could not be confirmed — that is not proof AI was down).
   */
  kind: 'down' | 'ai_unavailable' | 'model_unknown';
}

/**
 * Actual inference health from the AI service's last real model
 * calls (in-process state; resets when that service restarts).
 */
export interface AiInferenceState {
  /** 'ok' = last real attempt answered; 'failed' = it failed; 'unknown' = none yet. */
  connectivity: 'ok' | 'failed' | 'unknown';
  /** At least one real generation has succeeded since the AI service started. */
  generationVerified: boolean;
  /** ISO time of the last successful AI response; null if none yet. */
  lastSuccessAt: string | null;
  /** ISO time of the last failed attempt; null if none. */
  lastFailureAt: string | null;
  /** Plain error kind of the last failure (e.g. 'quota_exceeded'); null if none. */
  lastErrorKind: string | null;
  consecutiveFailures: number;
}

export interface DeepHealth {
  status: 'ok' | 'degraded' | 'down';
  checks: {
    mongo: CheckState;
    ai: CheckState;
    aiModel: AiModelState;
    /** Provider the AI service reports (e.g. "gemini"); null if unknown/none. */
    aiProvider: string | null;
    /** Model name the AI service reports as configured; null if unknown/none. */
    aiModelName: string | null;
    /**
     * Actual inference health + last successful AI response; null
     * when the AI service is unreachable or too old to report it.
     */
    aiInference: AiInferenceState | null;
  };
  /** Recent probes, oldest first. Persisted in MongoDB; survives restarts. */
  history: HealthHistoryEntry[];
  uptime: {
    /** Probes in the recent-history window (capped ring, persisted). */
    samples: number;
    /**
     * Percent of recorded probes that were fully ok (core + AI helper
     * + a confirmed model); null before any. A probe where only the
     * model config could not be confirmed is not counted here, so
     * read it with coreOkPercent / modelUnknownSamples — 0% here does
     * not mean the app itself was down.
     */
    okPercent: number | null;
    /** Percent of probes where the core app (Mongo) answered. */
    coreOkPercent: number | null;
    /** Percent of probes where the AI helper answered. */
    aiOkPercent: number | null;
    /** Probes that were degraded only because the model was unconfirmed. */
    modelUnknownSamples: number;
    /** ISO time of the oldest recorded probe; null before any. */
    since: string | null;
  };
  incidents: HealthIncident[];
}

export interface AiProbeResult {
  ok: boolean;
  model: AiModelState;
  provider?: string | null;
  modelName?: string | null;
  inference?: AiInferenceState | null;
  /** Timed AI /health latency; null when unreachable or not timed. */
  latencyMs?: number | null;
}

export interface HealthProbes {
  mongo: () => Promise<boolean>;
  ai: () => Promise<boolean | AiProbeResult>;
}

export const HEALTH_HISTORY_MAX = 200;
const history: HealthHistoryEntry[] = [];

function summarize(): Pick<DeepHealth, 'history' | 'uptime' | 'incidents'> {
  const okCount = history.filter((h) => h.status === 'ok').length;
  const coreOkCount = history.filter((h) => h.mongo === 'ok').length;
  const aiOkCount = history.filter((h) => h.ai === 'ok').length;
  const modelUnknownSamples = history.filter(
    (h) => h.status === 'degraded' && h.mongo === 'ok' && h.ai === 'ok' && h.aiModel === 'unknown'
  ).length;
  const percent = (count: number): number | null =>
    history.length === 0 ? null : Math.round((count / history.length) * 1000) / 10;
  // An incident is a run of consecutive non-ok probes; it ends at the
  // first ok probe after the run (endedAt null while still ongoing).
  const incidents: HealthIncident[] = [];
  let open: HealthIncident | null = null;
  for (const entry of history) {
    if (entry.status === 'ok') {
      if (open) {
        open.endedAt = entry.at;
        open = null;
      }
      continue;
    }
    if (!open) {
      open = {
        startedAt: entry.at,
        endedAt: null,
        worstStatus: entry.status,
        checks: 0,
        kind: 'model_unknown',
      };
      incidents.push(open);
    }
    open.checks += 1;
    if (entry.status === 'down') open.worstStatus = 'down';
    // The run's kind is its worst honest cause: down beats a real AI
    // outage, which beats "model could not be confirmed".
    if (entry.status === 'down' || entry.mongo !== 'ok') {
      open.kind = 'down';
    } else if (
      open.kind !== 'down' &&
      (entry.ai !== 'ok' || entry.aiModel === 'not_configured')
    ) {
      open.kind = 'ai_unavailable';
    }
  }
  return {
    history: [...history],
    uptime: {
      samples: history.length,
      okPercent: percent(okCount),
      coreOkPercent: percent(coreOkCount),
      aiOkPercent: percent(aiOkCount),
      modelUnknownSamples,
      since: history[0]?.at ?? null,
    },
    incidents,
  };
}

const PROBE_TIMEOUT_MS = 2000;
export const HEALTH_CACHE_MS = 10_000;

function withTimeout(promise: Promise<unknown>, ms: number): Promise<unknown> {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), ms)),
  ]);
}

async function probeMongo(): Promise<boolean> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
  await withTimeout(mongoose.connection.db.admin().ping(), PROBE_TIMEOUT_MS);
  return true;
}

interface AiModelProbe {
  model: AiModelState;
  provider: string | null;
  modelName: string | null;
  inference: AiInferenceState | null;
}

/** Epoch-seconds field from the AI service -> ISO string, or null. */
function epochToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Parse `llm.gemini_health` from /capabilities. Anything malformed
 * reads as null (not reported) rather than a guessed health claim.
 */
function parseAiInference(llm: Record<string, unknown>): AiInferenceState | null {
  const health = llm.gemini_health;
  if (!health || typeof health !== 'object') return null;
  const h = health as Record<string, unknown>;
  if (
    h.connectivity !== 'ok' &&
    h.connectivity !== 'failed' &&
    h.connectivity !== 'unknown'
  ) {
    return null;
  }
  return {
    connectivity: h.connectivity,
    generationVerified: h.generation_verified === true,
    lastSuccessAt: epochToIso(h.last_success_at),
    lastFailureAt: epochToIso(h.last_failure_at),
    lastErrorKind:
      typeof h.last_error_kind === 'string' && h.last_error_kind
        ? h.last_error_kind
        : null,
    consecutiveFailures:
      typeof h.consecutive_failures === 'number' &&
      Number.isFinite(h.consecutive_failures)
        ? Math.max(0, Math.floor(h.consecutive_failures))
        : 0,
  };
}

async function probeAiModel(): Promise<AiModelProbe> {
  // Config presence only: /capabilities checks whether a Gemini key (or
  // a fallback provider) is configured and reports the provider/model
  // names. It makes no Gemini call and spends no quota, so it is safe
  // on every health probe. /capabilities is NOT a public path on the
  // AI service (only /health is), so the shared service key must go
  // with it — without the header production answered 401 and the model
  // read as "unknown" forever, however healthy it was.
  const unknown: AiModelProbe = {
    model: 'unknown',
    provider: null,
    modelName: null,
    inference: null,
  };
  try {
    const res = await axios.get(`${env.AI_SERVICE_URL}/capabilities`, {
      timeout: PROBE_TIMEOUT_MS,
      validateStatus: () => true,
      headers: env.AI_SERVICE_KEY ? { 'X-AI-Service-Key': env.AI_SERVICE_KEY } : undefined,
    });
    if (res.status !== 200) return unknown;
    const llm = (res.data as { llm?: Record<string, unknown> } | undefined)?.llm;
    if (!llm || typeof llm.available !== 'boolean') return unknown;
    const provider = typeof llm.provider === 'string' && llm.provider ? llm.provider : null;
    const modelName = typeof llm.model === 'string' && llm.model ? llm.model : null;
    const inference = parseAiInference(llm);
    if (!llm.available) {
      return { model: 'not_configured', provider, modelName, inference };
    }
    if (!provider) return { ...unknown, inference };
    return {
      model: provider === 'gemini' && llm.fallback_active !== true ? 'gemini' : 'fallback',
      provider,
      modelName,
      inference,
    };
  } catch {
    return unknown;
  }
}

async function probeAi(): Promise<AiProbeResult> {
  const started = Date.now();
  let ok = false;
  const modelPromise = probeAiModel();
  try {
    const res = await axios.get(`${env.AI_SERVICE_URL}/health`, {
      timeout: PROBE_TIMEOUT_MS,
      validateStatus: () => true,
    });
    if (res.status === 200) {
      // A 200 whose body says the model is not loaded (or success is
      // false) is not healthy: recommend/search would fail. Bodies
      // without those fields (older deployments) still count as ok.
      const body = res.data as { success?: unknown; model_loaded?: unknown } | undefined;
      ok = !(body && (body.success === false || body.model_loaded === false));
    }
  } catch {
    ok = false;
  }
  const latencyMs = ok ? Date.now() - started : null;
  // Feed the admin AI-monitoring history (availability/latency/failures)
  // from ordinary health polling, not only admin page visits. The
  // health sample persisted in runProbes carries this probe, so the
  // AI ring must not persist a second copy of it.
  recordAiHealth(ok, latencyMs, new Date(), { persist: false });
  // If the service itself is unreachable we know nothing about its
  // model config, whatever the parallel capabilities call said.
  if (!ok) {
    return { ok, model: 'unknown', provider: null, modelName: null, inference: null, latencyMs };
  }
  const probed = await modelPromise;
  return {
    ok,
    model: probed.model,
    provider: probed.provider,
    modelName: probed.modelName,
    inference: probed.inference,
    latencyMs,
  };
}

const defaultProbes: HealthProbes = { mongo: probeMongo, ai: probeAi };

async function runProbes(probes: HealthProbes): Promise<DeepHealth> {
  const [mongoOk, aiRaw] = await Promise.all([
    probes.mongo().catch(() => false),
    probes.ai().catch((): AiProbeResult => ({ ok: false, model: 'unknown' })),
  ]);
  const ai: AiProbeResult =
    typeof aiRaw === 'boolean' ? { ok: aiRaw, model: 'unknown' } : aiRaw;
  const checks = {
    mongo: mongoOk ? ('ok' as const) : ('unreachable' as const),
    ai: ai.ok ? ('ok' as const) : ('unreachable' as const),
    aiModel: ai.ok ? ai.model : ('unknown' as const),
    aiProvider: ai.ok ? (ai.provider ?? null) : null,
    aiModelName: ai.ok ? (ai.modelName ?? null) : null,
    aiInference: ai.ok ? (ai.inference ?? null) : null,
  };
  const modelKnownAvailable =
    checks.aiModel === 'gemini' || checks.aiModel === 'fallback';
  // A configured model whose last real attempt failed is not
  // "everything is working". No attempt yet ('unknown') is labelled
  // on the status page, not degraded here (see file header).
  const inferenceFailed = checks.aiInference?.connectivity === 'failed';
  const status = !mongoOk
    ? 'down'
    : !ai.ok || !modelKnownAvailable || inferenceFailed
      ? 'degraded'
      : 'ok';
  const entry: HealthHistoryEntry = {
    at: new Date().toISOString(),
    status,
    mongo: checks.mongo,
    ai: checks.ai,
    aiModel: checks.aiModel,
  };
  history.push(entry);
  // Persist for restart survival (fire-and-forget, skipped when Mongo
  // is down — see availabilityHistory). Explicit-probe test calls also
  // record, matching the in-process ring's existing behaviour.
  recordAvailabilitySample({
    at: entry.at,
    source: 'health',
    status: entry.status,
    mongo: entry.mongo,
    ai: entry.ai,
    aiModel: entry.aiModel,
    aiLatencyMs: ai.latencyMs ?? null,
  });
  if (history.length > HEALTH_HISTORY_MAX) {
    history.splice(0, history.length - HEALTH_HISTORY_MAX);
  }
  return { status, checks, ...summarize() };
}

let cached: { at: number; result: DeepHealth } | null = null;
let inFlight: Promise<DeepHealth> | null = null;
let hydrated = false;
let hydrating: Promise<void> | null = null;

/**
 * One-time load of persisted probe history into the ring (restart
 * survival). Best-effort: if Mongo is down/slow the load returns null
 * and hydration retries on a later probe; live probes keep appending
 * meanwhile and are merged by timestamp, never duplicated.
 */
async function ensureHydrated(): Promise<void> {
  if (hydrated) return;
  if (!hydrating) {
    hydrating = (async () => {
      const samples = await loadAvailabilitySamples(HEALTH_HISTORY_MAX, 'health');
      if (samples === null) return; // retry next probe
      const seen = new Set(history.map((h) => `${h.at}|${h.status}`));
      for (const sample of samples) {
        if (!sample.status || !sample.mongo) continue;
        const key = `${sample.at}|${sample.status}`;
        if (seen.has(key)) continue;
        seen.add(key);
        history.push({
          at: sample.at,
          status: sample.status,
          mongo: sample.mongo,
          ai: sample.ai,
          aiModel: sample.aiModel ?? 'unknown',
        });
      }
      history.sort((a, b) => a.at.localeCompare(b.at));
      if (history.length > HEALTH_HISTORY_MAX) {
        history.splice(0, history.length - HEALTH_HISTORY_MAX);
      }
      hydrated = true;
    })().finally(() => {
      hydrating = null;
    });
  }
  return hydrating;
}

/**
 * Cached deep-health result. Passing explicit probes (tests) bypasses
 * the cache so each call really runs them.
 */
export async function getDeepHealth(probes?: HealthProbes): Promise<DeepHealth> {
  await ensureHydrated();
  if (probes) return runProbes(probes);
  if (cached && Date.now() - cached.at < HEALTH_CACHE_MS) return cached.result;
  if (!inFlight) {
    inFlight = runProbes(defaultProbes)
      .then((result) => {
        cached = { at: Date.now(), result };
        return result;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** Test hook: drop the cached result (and recorded history). */
export function resetHealthCache(): void {
  cached = null;
  inFlight = null;
  hydrated = false;
  hydrating = null;
  history.length = 0;
}
