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
 */
import axios from 'axios';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { recordAiHealth } from './aiMonitoring';

export type CheckState = 'ok' | 'unreachable';

export interface DeepHealth {
  status: 'ok' | 'degraded' | 'down';
  checks: { mongo: CheckState; ai: CheckState };
}

export interface HealthProbes {
  mongo: () => Promise<boolean>;
  ai: () => Promise<boolean>;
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

async function probeAi(): Promise<boolean> {
  const started = Date.now();
  let ok = false;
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
  return ok;
}

const defaultProbes: HealthProbes = { mongo: probeMongo, ai: probeAi };

async function runProbes(probes: HealthProbes): Promise<DeepHealth> {
  const [mongoOk, aiOk] = await Promise.all([
    probes.mongo().catch(() => false),
    probes.ai().catch(() => false),
  ]);
  const checks = {
    mongo: mongoOk ? ('ok' as const) : ('unreachable' as const),
    ai: aiOk ? ('ok' as const) : ('unreachable' as const),
  };
  const status = !mongoOk ? 'down' : !aiOk ? 'degraded' : 'ok';
  return { status, checks };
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

/** Test hook: drop the cached result so the next call re-probes. */
export function resetHealthCache(): void {
  cached = null;
  inFlight = null;
}
