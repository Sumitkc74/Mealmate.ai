#!/usr/bin/env node
/**
 * Concurrent load / stress test — LOCAL OR MOCK TARGETS ONLY.
 *
 *   node scripts/load-test.mjs --mock
 *   node scripts/load-test.mjs --base-url http://127.0.0.1:5000
 *   node scripts/load-test.mjs --mock --stages 1,10,25,50 \
 *     --requests-per-stage 200 --json /tmp/load.json
 *   node scripts/load-test.mjs --self-test
 *
 * Ramps through concurrency stages against read-only routes
 * (GET /api/health, GET /api/recipes?limit=20 in rotation) and
 * reports, per stage: throughput [requests/second], error rate,
 * status counts, and median/p95/p99/max latency [typical / slow
 * end / near-worst / worst sample]. Nothing is written and no
 * credentials are sent.
 *
 * Safety: the target host must be localhost, 127.0.0.1 or ::1.
 * Any other host — production included — is refused before a
 * single request is made. --mock starts a throwaway in-process
 * mock server (seeded artificial latency, recipe-shaped payload)
 * so the script and its statistics can be exercised with no
 * MealMate server or database running; mock numbers measure the
 * client + mock, NOT MealMate, and are labelled as such.
 */
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const PATHS = ['/api/health', '/api/recipes?limit=20'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function assertLocalTarget(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`not a valid URL: ${baseUrl}`);
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(
      `refusing to load-test non-local host "${url.hostname}": ` +
        'this script is for a local or mock target only, never production'
    );
  }
  return url.origin;
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function summarize(samples) {
  const latencies = samples.map((s) => s.ms).sort((a, b) => a - b);
  const statuses = {};
  let errors = 0;
  for (const s of samples) {
    statuses[s.status] = (statuses[s.status] ?? 0) + 1;
    if (s.status === 0 || s.status >= 400) errors += 1;
  }
  const round = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    requests: samples.length,
    errors,
    errorRate: samples.length ? errors / samples.length : 0,
    statuses,
    medianMs: round(percentile(latencies, 50)),
    p95Ms: round(percentile(latencies, 95)),
    p99Ms: round(percentile(latencies, 99)),
    maxMs: round(latencies[latencies.length - 1] ?? null),
  };
}

/** Deterministic mock: seeded LCG latency, no Math.random drift. */
function startMockServer() {
  let seed = 20270101;
  const nextRandom = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const recipes = Array.from({ length: 20 }, (_, i) => ({
    id: `mock-recipe-${i}`,
    title: `Mock recipe ${i}`,
    ingredients: Array.from({ length: 8 }, (_, j) => ({
      name: `ingredient-${j}`,
      quantity: j + 1,
      unit: 'pcs',
    })),
  }));
  const server = createServer((req, res) => {
    const isRecipes = req.url.startsWith('/api/recipes');
    // Health is cheap; the recipe list pays serialization-shaped cost.
    const delayMs = isRecipes ? 3 + nextRandom() * 12 : 0.5 + nextRandom() * 2;
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          isRecipes ? { items: recipes, total: recipes.length } : { status: 'ok', mock: true }
        )
      );
    }, delayMs);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` })
    );
  });
}

async function runStage(baseUrl, concurrency, requests, timeoutMs) {
  const samples = [];
  let next = 0;
  const wallStart = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < requests) {
        const i = next++;
        const start = performance.now();
        let status = 0;
        try {
          const res = await fetch(baseUrl + PATHS[i % PATHS.length], {
            signal: AbortSignal.timeout(timeoutMs),
          });
          await res.arrayBuffer();
          status = res.status;
        } catch {
          status = 0; // timeout / connection error counts as an error sample
        }
        samples.push({ ms: performance.now() - start, status });
      }
    })
  );
  const wallSeconds = (performance.now() - wallStart) / 1000;
  return {
    concurrency,
    wallSeconds: Math.round(wallSeconds * 100) / 100,
    throughputPerSecond: Math.round((requests / wallSeconds) * 10) / 10,
    ...summarize(samples),
  };
}

function parseArgs(argv) {
  const args = {
    mock: false,
    selfTest: false,
    baseUrl: 'http://127.0.0.1:5000',
    stages: [1, 10, 25, 50],
    requestsPerStage: 200,
    timeoutMs: 5000,
    json: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mock') args.mock = true;
    else if (arg === '--self-test') args.selfTest = true;
    else if (arg === '--base-url') args.baseUrl = argv[++i];
    else if (arg === '--stages') args.stages = argv[++i].split(',').map(Number);
    else if (arg === '--requests-per-stage') args.requestsPerStage = Number(argv[++i]);
    else if (arg === '--timeout-ms') args.timeoutMs = Number(argv[++i]);
    else if (arg === '--json') args.json = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (
    args.stages.some((n) => !Number.isInteger(n) || n < 1 || n > 200) ||
    !Number.isInteger(args.requestsPerStage) ||
    args.requestsPerStage < 1 ||
    args.requestsPerStage > 10000
  ) {
    throw new Error('stages must be 1..200 and requests-per-stage 1..10000');
  }
  return args;
}

function selfTest() {
  const sorted = [1, 2, 3, 4, 100];
  console.assert(percentile(sorted, 50) === 3, 'median');
  console.assert(percentile(sorted, 95) === 100, 'p95');
  const summary = summarize([
    { ms: 1, status: 200 },
    { ms: 2, status: 500 },
    { ms: 3, status: 0 },
  ]);
  console.assert(summary.errors === 2 && summary.requests === 3, 'error counting');
  for (const bad of ['https://mealmate-ai.sumitkc74.com.np', 'https://example.com']) {
    let refused = false;
    try {
      assertLocalTarget(bad);
    } catch {
      refused = true;
    }
    console.assert(refused, `non-local target refused: ${bad}`);
  }
  console.assert(assertLocalTarget('http://127.0.0.1:5000/') === 'http://127.0.0.1:5000');
  console.log('load-test self-test passed (percentiles, error counting, local-only guard)');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) return selfTest();

  let mockServer = null;
  let baseUrl = args.baseUrl;
  if (args.mock) {
    ({ server: mockServer, baseUrl } = await startMockServer());
  }
  try {
    baseUrl = assertLocalTarget(baseUrl);
    // Warm-up: connection setup / JIT must not pollute stage 1.
    await runStage(baseUrl, 1, 10, args.timeoutMs);
    const stages = [];
    for (const concurrency of args.stages) {
      const stage = await runStage(
        baseUrl,
        concurrency,
        args.requestsPerStage,
        args.timeoutMs
      );
      stages.push(stage);
      console.log(
        `concurrency=${stage.concurrency} requests=${stage.requests} ` +
          `throughput=${stage.throughputPerSecond} req/s ` +
          `median=${stage.medianMs}ms p95=${stage.p95Ms}ms p99=${stage.p99Ms}ms ` +
          `max=${stage.maxMs}ms errors=${stage.errors} ` +
          `statuses=${JSON.stringify(stage.statuses)}`
      );
    }
    const report = {
      target: args.mock ? 'mock (in-process, seeded artificial latency)' : baseUrl,
      paths: PATHS,
      requestsPerStage: args.requestsPerStage,
      stages,
    };
    if (args.json) {
      writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`);
      console.log(`wrote ${args.json}`);
    }
    if (stages.some((s) => s.errors > 0)) process.exitCode = 1;
  } finally {
    mockServer?.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(2);
  });
}
