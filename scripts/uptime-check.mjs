#!/usr/bin/env node
/**
 * One-shot uptime check for MealMate production: a single
 * GET /api/health, which already probes MongoDB and the AI service
 * and returns the recent-probe history/uptime/incidents shown on the
 * status page (server/src/app.ts, services/healthCheck.ts).
 *
 *   node scripts/uptime-check.mjs              # one check, human output
 *   node scripts/uptime-check.mjs --json
 *   node scripts/uptime-check.mjs --dry-run --mock-status degraded
 *   node scripts/uptime-check.mjs --self-test  # evaluation logic only
 *
 * Exit codes: 0 = up (`ok`, or `degraded` = core app up, AI service
 * asleep/unreachable — routine on the free tier), 1 = down or
 * unreachable. This script checks once and exits; it is not a
 * keep-alive and must not be looped. The existing once-daily health
 * check is the alerting path (docs/PERFORMANCE_RELIABILITY.md); run
 * this manually, or from that same daily schedule, not continuously
 * — every probe can wake a sleeping free-tier instance and burn its
 * monthly hours.
 */
import { pathToFileURL } from 'node:url';

export const DEFAULT_BASE = 'https://mealmate-ai.sumitkc74.com.np';

/**
 * Classify one health response. `degraded` still exits 0: the core
 * app works without the AI service, and a sleeping AI instance looks
 * exactly like this until it wakes.
 */
export function evaluateHealth(httpStatus, payload) {
  const status = payload?.status ?? null;
  if (httpStatus === 200 && status === 'ok') {
    return { up: true, exitCode: 0, summary: 'up (server, database and AI service ok)' };
  }
  if (httpStatus === 200 && status === 'degraded') {
    return {
      up: true,
      exitCode: 0,
      summary: 'up but degraded (core app ok; AI service asleep or unreachable)',
    };
  }
  return {
    up: false,
    exitCode: 1,
    summary: `down (HTTP ${httpStatus}, status ${status ?? 'unknown'})`,
  };
}

/** Compact status-history summary; never dumps the whole history. */
export function summarizeHistory(payload) {
  const uptime = payload?.uptime;
  if (!uptime || typeof uptime.samples !== 'number') return null;
  return {
    samples: uptime.samples,
    okPercent: uptime.okPercent ?? null,
    coreOkPercent: uptime.coreOkPercent ?? null,
    since: uptime.since ?? null,
    incidents: Array.isArray(payload.incidents) ? payload.incidents.length : null,
  };
}

function parseArgs(argv) {
  const args = {
    base: DEFAULT_BASE,
    timeoutMs: 60_000,
    json: false,
    dryRun: false,
    mockStatus: 'ok',
    selfTest: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') args.json = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--self-test') args.selfTest = true;
    else if (arg === '--base') args.base = argv[++i];
    else if (arg === '--timeout-ms') args.timeoutMs = Number(argv[++i]);
    else if (arg === '--mock-status') args.mockStatus = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!(args.timeoutMs > 0)) throw new Error('--timeout-ms must be > 0');
  if (!['ok', 'degraded', 'down'].includes(args.mockStatus)) {
    throw new Error('--mock-status must be ok, degraded, or down');
  }
  args.base = String(args.base).replace(/\/+$/, '');
  return args;
}

function mockResponse(status) {
  return {
    status: status === 'down' ? 503 : 200,
    json: async () => ({
      success: status !== 'down',
      status,
      checks: { mongo: status === 'down' ? 'unreachable' : 'ok', ai: status === 'ok' ? 'ok' : 'unreachable' },
      history: [{ at: new Date().toISOString(), status }],
      uptime: { samples: 1, okPercent: status === 'ok' ? 100 : 0, coreOkPercent: status === 'down' ? 0 : 100, since: null },
      incidents: status === 'ok' ? [] : [{ startedAt: new Date().toISOString(), status }],
    }),
  };
}

export async function run(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.selfTest) {
    const cases = [
      [evaluateHealth(200, { status: 'ok' }).exitCode, 0],
      [evaluateHealth(200, { status: 'degraded' }).exitCode, 0],
      [evaluateHealth(503, { status: 'down' }).exitCode, 1],
      [evaluateHealth(200, null).exitCode, 1],
      [summarizeHistory({ uptime: { samples: 3, okPercent: 66.7 }, incidents: [{}] }).incidents, 1],
      [summarizeHistory(null), null],
    ];
    for (const [actual, expected] of cases) {
      if (actual !== expected) {
        throw new Error(`self-test failed: expected ${expected}, got ${actual}`);
      }
    }
    console.log('uptime-check self-test: ok');
    return 0;
  }

  const started = performance.now();
  let httpStatus = 0;
  let payload = null;
  let error = null;
  try {
    const response = args.dryRun
      ? mockResponse(args.mockStatus)
      : await fetch(`${args.base}/api/health`, {
          // Generous default: a sleeping free-tier server needs
          // ~15 s to wake before it can answer at all.
          signal: AbortSignal.timeout(args.timeoutMs),
        });
    httpStatus = response.status;
    payload = await response.json().catch(() => null);
  } catch (err) {
    error = err?.name === 'TimeoutError' ? 'timed out waiting for the server to wake' : 'could not reach the server';
  }
  const elapsedMs = args.dryRun ? 0 : Math.round(performance.now() - started);
  const evaluation = error
    ? { up: false, exitCode: 1, summary: `down (${error})` }
    : evaluateHealth(httpStatus, payload);
  const report = {
    base: args.base,
    dryRun: args.dryRun,
    checkedAt: new Date().toISOString(),
    httpStatus: httpStatus || null,
    status: payload?.status ?? null,
    checks: payload?.checks ?? null,
    elapsedMs,
    history: summarizeHistory(payload),
    ...evaluation,
  };
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `${args.dryRun ? '[dry-run mock] ' : ''}${args.base}/api/health: ${evaluation.summary} ` +
        `in ${elapsedMs}ms` +
        (report.history
          ? `; recent history ${report.history.samples} probes, ` +
            `${report.history.okPercent}% fully ok, ${report.history.incidents} incident(s)`
          : '')
    );
  }
  return evaluation.exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`uptime-check: ${err.message}`);
      process.exitCode = 1;
    });
}
