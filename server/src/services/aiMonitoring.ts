/**
 * AI-service monitoring summary for the admin operations page.
 *
 * The server's own Prometheus summary (middleware/metrics) only covers
 * Express traffic. This adds the AI side, from three sources:
 *
 * - a timed GET /health probe (availability + probe latency), recorded
 *   into a small history ring so the page can show recent
 *   availability, the last failure and consecutive failures. The deep
 *   health check (services/healthCheck) records into the same ring, so
 *   history builds from ordinary health polling, not only admin visits.
 *   The ring is hydrated from MongoDB and probes are persisted back
 *   (services/availabilityHistory, 30-day TTL), so history survives
 *   restarts; it still only covers moments a probe actually ran.
 * - the AI service's Prometheus exposition (GET /metrics, a public path
 *   on the AI service): request counts/failures by endpoint, mean
 *   latency by endpoint, and LLM call outcomes (ok vs quota/API errors).
 *   Counts are since the AI process started.
 * - GET /capabilities (service key when configured): whether an LLM
 *   provider is actually available right now, and which one.
 *
 * Every fetch is short-timeout and failure-tolerant: a sleeping or down
 * AI service reports `reachable: false` with the history intact instead
 * of failing the whole metrics summary.
 */
import axios from 'axios';
import { env } from '../config/env';
import {
  loadAvailabilitySamples,
  recordAvailabilitySample,
} from './availabilityHistory';

export interface AiHealthSample {
  at: string;
  ok: boolean;
  latencyMs: number | null;
}

export interface AiEndpointStat {
  endpoint: string;
  requests: number;
  failures: number;
  meanSeconds: number | null;
}

export interface AiAlert {
  id: 'ai_down' | 'ai_error_rate_high' | 'llm_quota_failures' | 'llm_unavailable';
  severity: 'warning' | 'critical';
  /** Plain-English state for the admin operations page. */
  message: string;
}

export interface AiMonitoring {
  reachable: boolean;
  checkedAt: string;
  /** Timed /health probe latency; null when unreachable. */
  probeLatencyMs: number | null;
  llm: { available: boolean | null; provider: string | null; model: string | null };
  /** AI-service requests since that process started; null if /metrics unreadable. */
  totalRequests: number | null;
  failedRequests: number | null;
  failureRate: number | null;
  slowestEndpoints: AiEndpointStat[];
  llmCalls: { total: number; ok: number; failed: number; byOutcome: Record<string, number> } | null;
  /** Point-in-time alert states (evaluateAiAlerts); empty when healthy. */
  alerts: AiAlert[];
  history: {
    samples: number;
    availabilityPercent: number | null;
    lastFailureAt: string | null;
    consecutiveFailures: number;
    meanProbeLatencyMs: number | null;
    p95ProbeLatencyMs: number | null;
    recent: AiHealthSample[];
  };
}

const HISTORY_CAP = 100;
const history: AiHealthSample[] = [];
let hydrated = false;
let hydrating: Promise<void> | null = null;

/**
 * Record one AI health probe outcome (deep health check + admin probe).
 * Admin probes persist as 'ai-probe' samples; the deep health check
 * passes persist:false because its own persisted health sample already
 * carries this probe (one row per probe, no double-counting).
 */
export function recordAiHealth(
  ok: boolean,
  latencyMs: number | null,
  at = new Date(),
  opts: { persist?: boolean } = {}
): void {
  history.push({ at: at.toISOString(), ok, latencyMs });
  if (history.length > HISTORY_CAP) history.splice(0, history.length - HISTORY_CAP);
  if (opts.persist !== false) {
    recordAvailabilitySample({
      at: at.toISOString(),
      source: 'ai-probe',
      status: null,
      mongo: null,
      ai: ok ? 'ok' : 'unreachable',
      aiModel: null,
      aiLatencyMs: latencyMs,
    });
  }
}

/**
 * One-time load of persisted AI-availability samples (health probes and
 * admin probes alike) into the ring, so availability survives restarts.
 * Best-effort; retries on a later call if Mongo was unreachable.
 */
export async function hydrateAiHistory(): Promise<void> {
  if (hydrated) return;
  if (!hydrating) {
    hydrating = (async () => {
      const samples = await loadAvailabilitySamples(HISTORY_CAP);
      if (samples === null) return;
      const seen = new Set(history.map((h) => `${h.at}|${h.ok}`));
      for (const sample of samples) {
        const ok = sample.ai === 'ok';
        const key = `${sample.at}|${ok}`;
        if (seen.has(key)) continue;
        seen.add(key);
        history.push({ at: sample.at, ok, latencyMs: sample.aiLatencyMs });
      }
      history.sort((a, b) => a.at.localeCompare(b.at));
      if (history.length > HISTORY_CAP) {
        history.splice(0, history.length - HISTORY_CAP);
      }
      hydrated = true;
    })().finally(() => {
      hydrating = null;
    });
  }
  return hydrating;
}

/** Test hook. */
export function resetAiHealthHistory(): void {
  history.length = 0;
  hydrated = false;
  hydrating = null;
}

export function aiHealthHistorySummary(): AiMonitoring['history'] {
  const okCount = history.filter((s) => s.ok).length;
  const latencies = history
    .map((s) => s.latencyMs)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  let consecutiveFailures = 0;
  for (let i = history.length - 1; i >= 0 && !history[i]?.ok; i -= 1) {
    consecutiveFailures += 1;
  }
  const lastFailure = [...history].reverse().find((s) => !s.ok);
  return {
    samples: history.length,
    availabilityPercent:
      history.length === 0 ? null : Math.round((okCount / history.length) * 1000) / 10,
    lastFailureAt: lastFailure?.at ?? null,
    consecutiveFailures,
    meanProbeLatencyMs:
      latencies.length === 0
        ? null
        : Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length),
    p95ProbeLatencyMs:
      latencies.length === 0
        ? null
        : (latencies[Math.min(latencies.length - 1, Math.ceil(0.95 * latencies.length) - 1)] ??
          null),
    recent: history.slice(-20),
  };
}

interface PromSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

/** Minimal Prometheus text parser for the three AI metric families. */
export function parsePrometheusText(text: string): PromSample[] {
  const samples: PromSample[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{([^}]*)\})?\s+(-?[\d.eE+-]+|\+Inf|-Inf|NaN)$/.exec(
      trimmed
    );
    if (!match) continue;
    const labels: Record<string, string> = {};
    if (match[3]) {
      for (const part of match[3].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) {
        labels[part[1] as string] = (part[2] as string).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      }
    }
    const value = Number(match[4]);
    if (Number.isFinite(value)) samples.push({ name: match[1] as string, labels, value });
  }
  return samples;
}

export function summarizeAiMetrics(text: string): {
  totalRequests: number;
  failedRequests: number;
  slowestEndpoints: AiEndpointStat[];
  llmCalls: NonNullable<AiMonitoring['llmCalls']>;
} {
  const samples = parsePrometheusText(text);
  const byEndpoint = new Map<
    string,
    AiEndpointStat & { latencySum: number; latencyCount: number }
  >();
  let totalRequests = 0;
  let failedRequests = 0;
  const llmByOutcome: Record<string, number> = {};
  let llmTotal = 0;
  let llmOk = 0;

  const endpointStat = (endpoint: string) => {
    let stat = byEndpoint.get(endpoint);
    if (!stat) {
      stat = {
        endpoint,
        requests: 0,
        failures: 0,
        meanSeconds: null,
        latencySum: 0,
        latencyCount: 0,
      };
      byEndpoint.set(endpoint, stat);
    }
    return stat;
  };

  for (const sample of samples) {
    if (sample.name === 'ai_requests_total') {
      const stat = endpointStat(sample.labels.endpoint ?? 'unknown');
      stat.requests += sample.value;
      totalRequests += sample.value;
      if (Number(sample.labels.status ?? 0) >= 400) {
        stat.failures += sample.value;
        failedRequests += sample.value;
      }
    } else if (sample.name === 'ai_request_duration_seconds_sum') {
      endpointStat(sample.labels.endpoint ?? 'unknown').latencySum += sample.value;
    } else if (sample.name === 'ai_request_duration_seconds_count') {
      endpointStat(sample.labels.endpoint ?? 'unknown').latencyCount += sample.value;
    } else if (sample.name === 'llm_calls_total') {
      const outcome = sample.labels.outcome ?? 'unknown';
      llmByOutcome[outcome] = (llmByOutcome[outcome] ?? 0) + sample.value;
      llmTotal += sample.value;
      if (outcome === 'ok') llmOk += sample.value;
    }
  }

  const slowestEndpoints = [...byEndpoint.values()]
    .filter((s) => s.requests > 0)
    .map(({ latencySum, latencyCount, ...stat }) => ({
      ...stat,
      meanSeconds: latencyCount > 0 ? Math.round((latencySum / latencyCount) * 1000) / 1000 : null,
    }))
    .sort((a, b) => (b.meanSeconds ?? 0) - (a.meanSeconds ?? 0) || b.requests - a.requests)
    .slice(0, 5);

  return {
    totalRequests,
    failedRequests,
    slowestEndpoints,
    llmCalls: { total: llmTotal, ok: llmOk, failed: llmTotal - llmOk, byOutcome: llmByOutcome },
  };
}

/**
 * Simple alert-state evaluation for the admin operations page: the
 * point-in-time counterpart of docs/alerts/mealmate-alerts.yml (the
 * Prometheus rules, not deployed — no external alerting service).
 * Thresholds mirror those rules where the available counters allow:
 * counts here are since the AI process started, not windowed rates,
 * so the error-rate alert also requires a minimum request count and
 * the quota alert counts since start rather than per hour. Nothing
 * notifies by itself; the daily health-check hook remains the path
 * that wakes the owner. A single failed probe is only a warning —
 * a sleeping free-tier instance looks down to a short probe.
 */
export function evaluateAiAlerts(input: {
  reachable: boolean;
  consecutiveFailures: number;
  totalRequests: number | null;
  failureRate: number | null;
  llmCalls: AiMonitoring['llmCalls'];
  llmAvailable: boolean | null;
}): AiAlert[] {
  const alerts: AiAlert[] = [];
  if (!input.reachable) {
    const repeated = input.consecutiveFailures >= 2;
    alerts.push({
      id: 'ai_down',
      severity: repeated ? 'critical' : 'warning',
      message: repeated
        ? `AI service is not answering (last ${input.consecutiveFailures} health checks failed).`
        : 'AI service did not answer the last health check (it may just be asleep).',
    });
  }
  if (
    input.totalRequests !== null &&
    input.totalRequests >= 20 &&
    input.failureRate !== null &&
    input.failureRate > 10
  ) {
    alerts.push({
      id: 'ai_error_rate_high',
      severity: 'warning',
      message: `${input.failureRate}% of AI requests have failed since the AI service last started.`,
    });
  }
  const quotaFailures = input.llmCalls?.byOutcome.quota_exceeded ?? 0;
  if (quotaFailures > 5) {
    alerts.push({
      id: 'llm_quota_failures',
      severity: 'warning',
      message: `${quotaFailures} AI model calls have hit the quota limit since the AI service last started.`,
    });
  }
  if (input.llmAvailable === false) {
    alerts.push({
      id: 'llm_unavailable',
      severity: 'warning',
      message: 'No AI model provider is configured, so AI features are using fallbacks.',
    });
  }
  return alerts;
}

export interface AiMonitoringFetchers {
  health: () => Promise<boolean>;
  metricsText: () => Promise<string | null>;
  capabilities: () => Promise<AiMonitoring['llm']>;
}

const PROBE_TIMEOUT_MS = 2500;

const defaultFetchers: AiMonitoringFetchers = {
  health: async () => {
    const res = await axios.get(`${env.AI_SERVICE_URL}/health`, {
      timeout: PROBE_TIMEOUT_MS,
      validateStatus: () => true,
    });
    if (res.status !== 200) return false;
    const body = res.data as { success?: unknown; model_loaded?: unknown } | undefined;
    return !(body && (body.success === false || body.model_loaded === false));
  },
  metricsText: async () => {
    const res = await axios.get(`${env.AI_SERVICE_URL}/metrics`, {
      timeout: PROBE_TIMEOUT_MS,
      responseType: 'text',
      validateStatus: () => true,
    });
    return res.status === 200 && typeof res.data === 'string' ? res.data : null;
  },
  capabilities: async () => {
    const res = await axios.get(`${env.AI_SERVICE_URL}/capabilities`, {
      timeout: PROBE_TIMEOUT_MS,
      validateStatus: () => true,
      headers: env.AI_SERVICE_KEY ? { 'X-AI-Service-Key': env.AI_SERVICE_KEY } : undefined,
    });
    const llm = (res.data as { llm?: Record<string, unknown> } | undefined)?.llm;
    if (res.status !== 200 || !llm) return { available: null, provider: null, model: null };
    return {
      available: typeof llm.available === 'boolean' ? llm.available : null,
      provider: typeof llm.provider === 'string' ? llm.provider : null,
      model: typeof llm.model === 'string' ? llm.model : null,
    };
  },
};

/**
 * Probe the AI service and build the monitoring summary. Passing
 * explicit fetchers (tests) skips the network; the probe outcome is
 * still recorded into the history ring either way.
 */
export async function getAiMonitoring(
  fetchers: AiMonitoringFetchers = defaultFetchers
): Promise<AiMonitoring> {
  await hydrateAiHistory();
  const started = Date.now();
  const [healthOk, metricsText, llm] = await Promise.all([
    fetchers.health().catch(() => false),
    fetchers.metricsText().catch(() => null),
    fetchers
      .capabilities()
      .catch(() => ({ available: null, provider: null, model: null }) as AiMonitoring['llm']),
  ]);
  const probeLatencyMs = healthOk ? Date.now() - started : null;
  recordAiHealth(healthOk, probeLatencyMs);

  const summary = metricsText ? summarizeAiMetrics(metricsText) : null;
  const historySummary = aiHealthHistorySummary();
  const failureRate =
    summary && summary.totalRequests > 0
      ? Math.round((summary.failedRequests / summary.totalRequests) * 1000) / 10
      : null;
  return {
    reachable: healthOk,
    checkedAt: new Date().toISOString(),
    probeLatencyMs,
    llm,
    totalRequests: summary?.totalRequests ?? null,
    failedRequests: summary?.failedRequests ?? null,
    failureRate,
    slowestEndpoints: summary?.slowestEndpoints ?? [],
    llmCalls: summary?.llmCalls ?? null,
    alerts: evaluateAiAlerts({
      reachable: healthOk,
      consecutiveFailures: historySummary.consecutiveFailures,
      totalRequests: summary?.totalRequests ?? null,
      failureRate,
      llmCalls: summary?.llmCalls ?? null,
      llmAvailable: llm.available,
    }),
    history: historySummary,
  };
}
