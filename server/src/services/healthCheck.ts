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
 * "service asleep", and the status page labels them separately.
 *
 * Every real probe is also kept in a small in-process history ring so
 * /status can show recent checks, uptime and incidents. It is memory
 * only: it resets when the server restarts and only covers checks made
 * since then (the page says so plainly). It is not a monitoring record.
 */
import axios from 'axios';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { recordAiHealth } from './aiMonitoring';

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
}

export interface DeepHealth {
  status: 'ok' | 'degraded' | 'down';
  checks: { mongo: CheckState; ai: CheckState; aiModel: AiModelState };
  /** Recent probes, oldest first. In-process only; resets on restart. */
  history: HealthHistoryEntry[];
  uptime: {
    /** Probes recorded since the server started (capped ring). */
    samples: number;
    /** Percent of recorded probes with status ok; null before any. */
    okPercent: number | null;
    /** ISO time of the oldest recorded probe; null before any. */
    since: string | null;
  };
  incidents: HealthIncident[];
}

export interface AiProbeResult {
  ok: boolean;
  model: AiModelState;
}

export interface HealthProbes {
  mongo: () => Promise<boolean>;
  ai: () => Promise<boolean | AiProbeResult>;
}

export const HEALTH_HISTORY_MAX = 200;
const history: HealthHistoryEntry[] = [];

function summarize(): Pick<DeepHealth, 'history' | 'uptime' | 'incidents'> {
  const okCount = history.filter((h) => h.status === 'ok').length;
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
      };
      incidents.push(open);
    }
    open.checks += 1;
    if (entry.status === 'down') open.worstStatus = 'down';
  }
  return {
    history: [...history],
    uptime: {
      samples: history.length,
      okPercent:
        history.length === 0
          ? null
          : Math.round((okCount / history.length) * 1000) / 10,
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

async function probeAiModel(): Promise<AiModelState> {
  // Config presence only: /capabilities checks whether a Gemini key (or
  // a fallback provider) is configured. It makes no Gemini call and
  // spends no quota, so it is safe on every health probe.
  try {
    const res = await axios.get(`${env.AI_SERVICE_URL}/capabilities`, {
      timeout: PROBE_TIMEOUT_MS,
      validateStatus: () => true,
    });
    if (res.status !== 200) return 'unknown';
    const llm = (res.data as { llm?: Record<string, unknown> } | undefined)?.llm;
    if (!llm) return 'unknown';
    if (llm.provider === 'gemini' && llm.available === true) return 'gemini';
    if (llm.fallback_active === true) return 'fallback';
    if (llm.available === false) return 'not_configured';
    return 'unknown';
  } catch {
    return 'unknown';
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
  // Feed the admin AI-monitoring history (availability/latency/failures)
  // from ordinary health polling, not only admin page visits.
  recordAiHealth(ok, ok ? Date.now() - started : null);
  // If the service itself is unreachable we know nothing about its
  // model config, whatever the parallel capabilities call said.
  return { ok, model: ok ? await modelPromise : 'unknown' };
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
  };
  const status = !mongoOk ? 'down' : !ai.ok ? 'degraded' : 'ok';
  history.push({
    at: new Date().toISOString(),
    status,
    mongo: checks.mongo,
    ai: checks.ai,
    aiModel: checks.aiModel,
  });
  if (history.length > HEALTH_HISTORY_MAX) {
    history.splice(0, history.length - HEALTH_HISTORY_MAX);
  }
  return { status, checks, ...summarize() };
}

let cached: { at: number; result: DeepHealth } | null = null;
let inFlight: Promise<DeepHealth> | null = null;

/**
 * Cached deep-health result. Passing explicit probes (tests) bypasses
 * the cache so each call really runs them.
 */
export async function getDeepHealth(probes?: HealthProbes): Promise<DeepHealth> {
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
  history.length = 0;
}
