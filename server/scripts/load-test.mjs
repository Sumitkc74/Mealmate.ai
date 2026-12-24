#!/usr/bin/env node
/**
 * HTTP load test against a running MealMate server (read-only routes).
 *
 * Usage:
 *   BASE_URL=http://localhost:5000 node scripts/load-test.mjs [calls] [concurrency]
 *
 * Hits GET /api/health and GET /api/recipes in rotation — both are
 * public reads, so no credentials are needed and nothing is written.
 * Reports throughput and latency percentiles. Do not point this at
 * production: it is a local/staging check.
 */
const base = (process.env.BASE_URL || 'http://localhost:5000').replace(/\/$/, '');
const calls = Number(process.argv[2] || 200);
const concurrency = Number(process.argv[3] || 10);
const paths = ['/api/health', '/api/recipes?limit=20'];

async function one(i) {
  const start = performance.now();
  const res = await fetch(base + paths[i % paths.length]);
  await res.arrayBuffer();
  return { ms: performance.now() - start, status: res.status };
}

const latencies = [];
const statuses = {};
let next = 0;
const wallStart = performance.now();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < calls) {
      const i = next++;
      const { ms, status } = await one(i);
      latencies.push(ms);
      statuses[status] = (statuses[status] || 0) + 1;
    }
  })
);
const wall = (performance.now() - wallStart) / 1000;
latencies.sort((a, b) => a - b);
const pct = (p) => latencies[Math.max(0, Math.ceil((p / 100) * latencies.length) - 1)];
console.log(
  `calls=${calls} concurrency=${concurrency} base=${base} wall=${wall.toFixed(2)}s ` +
    `throughput=${(calls / wall).toFixed(1)} req/s median=${pct(50).toFixed(1)}ms ` +
    `p95=${pct(95).toFixed(1)}ms max=${latencies[latencies.length - 1].toFixed(1)}ms ` +
    `statuses=${JSON.stringify(statuses)}`
);
