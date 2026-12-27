#!/usr/bin/env node
/**
 * Measure end-to-end latency of the production MealMate endpoints
 * that need no account and spend no AI quota:
 *
 *   GET  /api/health
 *   GET  /api/recipes?limit=100
 *   POST /api/ai/recipes/search   (meaning search is TF-IDF/LSA in
 *                                  the AI service, not an LLM call;
 *                                  see server/src/routes/aiRoutes.ts)
 *
 *   node scripts/measure-latency.mjs                 # 5 samples each
 *   node scripts/measure-latency.mjs --samples 10 --json
 *   node scripts/measure-latency.mjs --base http://localhost:5000
 *   node scripts/measure-latency.mjs --dry-run       # mock, no network
 *   node scripts/measure-latency.mjs --self-test     # stats logic only
 *
 * Cold starts: the free-tier services sleep when idle, so the first
 * sample of a run may include a wake-up (Dec 25, 2026: ~15 s for the
 * server, ~2 min before true meaning search answered; docs/LATENCY.md).
 * The first sample is reported separately and never silently dropped;
 * "warm" median/p95 exclude it. This is a measurement tool, not a
 * keep-alive: run it occasionally (weekly is plenty), never in a
 * tight loop — see docs/PERFORMANCE_RELIABILITY.md.
 */
import { pathToFileURL } from 'node:url';

export const DEFAULT_BASE = 'https://mealmate-ai.sumitkc74.com.np';

export const ENDPOINTS = [
  { name: 'health', method: 'GET', path: '/api/health' },
  { name: 'recipes', method: 'GET', path: '/api/recipes?limit=100' },
  {
    name: 'search',
    method: 'POST',
    path: '/api/ai/recipes/search',
    body: { query: 'spicy noodle soup', top_k: 10 },
  },
];

/** Nearest-rank percentile: the value at ceil(p/100 * n), 1-based. */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

export function median(values) {
  return percentile(values, 50);
}

/**
 * Summarize one endpoint's samples (milliseconds). `firstMs` is the
 * possibly-cold first sample; median/p95 describe the warm rest when
 * there is a rest, and every sample is kept in `samplesMs`.
 */
export function summarize(samplesMs) {
  const warm = samplesMs.length > 1 ? samplesMs.slice(1) : samplesMs;
  return {
    n: samplesMs.length,
    firstMs: samplesMs[0] ?? null,
    medianMs: median(warm),
    p95Ms: percentile(warm, 95),
    minMs: samplesMs.length ? Math.min(...samplesMs) : null,
    maxMs: samplesMs.length ? Math.max(...samplesMs) : null,
    samplesMs,
  };
}

function parseArgs(argv) {
  const args = {
    base: DEFAULT_BASE,
    samples: 5,
    delayMs: 1000,
    timeoutMs: 60_000,
    json: false,
    dryRun: false,
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') args.json = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--self-test') args.selfTest = true;
    else if (arg === '--base') args.base = argv[++i];
    else if (arg === '--samples') args.samples = Number(argv[++i]);
    else if (arg === '--delay-ms') args.delayMs = Number(argv[++i]);
    else if (arg === '--timeout-ms') args.timeoutMs = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isInteger(args.samples) || args.samples < 1 || args.samples > 20) {
    throw new Error('--samples must be an integer between 1 and 20 (this is not a load test)');
  }
  if (!(args.delayMs >= 0) || !(args.timeoutMs > 0)) {
    throw new Error('--delay-ms must be >= 0 and --timeout-ms must be > 0');
  }
  args.base = String(args.base).replace(/\/+$/, '');
  return args;
}

/** Deterministic mock: a cold first health/search, then warm samples. */
function mockFetchFactory() {
  const counts = new Map();
  const cold = { '/api/health': 14_850, '/api/ai/recipes/search': 31_180 };
  return async (url) => {
    const { pathname } = new URL(url);
    const seen = counts.get(pathname) ?? 0;
    counts.set(pathname, seen + 1);
    const ms = seen === 0 && cold[pathname] ? cold[pathname] : 500 + seen * 100;
    return {
      status: 200,
      mockMs: ms,
      json: async () =>
        pathname.endsWith('/search')
          ? { success: true, mode: seen === 0 ? 'keyword-fallback' : 'meaning', count: 10 }
          : { success: true, status: 'ok' },
    };
  };
}

async function measureEndpoint(endpoint, args, fetchFn) {
  const samplesMs = [];
  const statuses = [];
  let mode = null;
  for (let i = 0; i < args.samples; i += 1) {
    if (i > 0 && args.delayMs > 0 && !args.dryRun) {
      await new Promise((resolve) => setTimeout(resolve, args.delayMs));
    }
    const started = performance.now();
    try {
      const response = await fetchFn(`${args.base}${endpoint.path}`, {
        method: endpoint.method,
        headers: endpoint.body ? { 'Content-Type': 'application/json' } : undefined,
        body: endpoint.body ? JSON.stringify(endpoint.body) : undefined,
        signal: AbortSignal.timeout(args.timeoutMs),
      });
      // Read the body: latency includes the full download, matching
      // the curl time_total method in docs/LATENCY.md.
      const payload = await response.json().catch(() => null);
      samplesMs.push(
        args.dryRun && typeof response.mockMs === 'number'
          ? response.mockMs
          : Math.round(performance.now() - started)
      );
      statuses.push(response.status);
      if (payload?.mode) mode = payload.mode;
    } catch (err) {
      samplesMs.push(Math.round(performance.now() - started));
      statuses.push(err?.name === 'TimeoutError' ? 'timeout' : 'error');
    }
  }
  return { endpoint: endpoint.name, path: endpoint.path, statuses, mode, ...summarize(samplesMs) };
}

export async function run(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.selfTest) {
    const checks = [
      [median([3, 1, 2]), 2],
      [percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10],
      [percentile([], 95), null],
      [summarize([14_850, 500, 600]).firstMs, 14_850],
      [summarize([14_850, 500, 600]).medianMs, 500],
      [summarize([700]).medianMs, 700],
    ];
    for (const [actual, expected] of checks) {
      if (actual !== expected) {
        throw new Error(`self-test failed: expected ${expected}, got ${actual}`);
      }
    }
    console.log('measure-latency self-test: ok');
    return 0;
  }

  const fetchFn = args.dryRun ? mockFetchFactory() : fetch;
  const results = [];
  for (const endpoint of ENDPOINTS) {
    results.push(await measureEndpoint(endpoint, args, fetchFn));
  }
  const report = {
    base: args.base,
    dryRun: args.dryRun,
    measuredAt: new Date().toISOString(),
    note: 'First sample may include a free-tier cold wake; median/p95 exclude it when n > 1.',
    results,
  };
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `${args.dryRun ? '[dry-run mock] ' : ''}Latency for ${args.base} ` +
        `(${args.samples} samples/endpoint; first may be a cold wake)`
    );
    for (const r of results) {
      console.log(
        `${r.endpoint.padEnd(8)} first=${r.firstMs}ms median=${r.medianMs}ms ` +
          `p95=${r.p95Ms}ms min=${r.minMs}ms max=${r.maxMs}ms ` +
          `status=${r.statuses.join(',')}${r.mode ? ` mode=${r.mode}` : ''}`
      );
    }
  }
  const failed = results.some((r) => r.statuses.some((s) => s !== 200));
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`measure-latency: ${err.message}`);
      process.exitCode = 1;
    });
}
