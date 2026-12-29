#!/usr/bin/env node
/**
 * Capped end-to-end AI probe: one real Gemini answer through the
 * public guest-demo endpoint, proving inference works — not just
 * that the model is configured (health checks never spend quota).
 *
 *   node scripts/ai-probe.mjs --confirm-quota   # ONE live call
 *   node scripts/ai-probe.mjs --dry-run         # mock, no network
 *   node scripts/ai-probe.mjs --self-test
 *
 * Hard cap: exactly 1 AI call per run, fixed prompt, no retries.
 * Server caps also apply (guest demo 3/IP/day, 30/day total).
 * Schedule at most once daily with the existing health check;
 * never loop — each run spends real Gemini quota.
 */
import { pathToFileURL } from 'node:url';
export const DEFAULT_BASE = 'https://mealmate-ai.sumitkc74.com.np';
export function evaluateProbe(httpStatus, payload) {
  const demo = payload?.demo;
  if (httpStatus === 200 && demo?.ok === true && demo.answer) return { ok: true, exitCode: 0, summary: 'AI answered end-to-end' };
  return { ok: false, exitCode: 1, summary: `AI probe failed (${demo?.reason ?? 'HTTP ' + httpStatus})` };
}
function parseArgs(argv) {
  const a = { base: DEFAULT_BASE, timeoutMs: 90000, json: false, dryRun: false, selfTest: false, confirmQuota: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--json') a.json = true;
    else if (x === '--dry-run') a.dryRun = true;
    else if (x === '--self-test') a.selfTest = true;
    else if (x === '--confirm-quota') a.confirmQuota = true;
    else if (x === '--base') a.base = argv[++i];
    else if (x === '--timeout-ms') a.timeoutMs = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${x}`);
  }
  if (!(a.timeoutMs > 0)) throw new Error('--timeout-ms must be > 0');
  a.base = String(a.base).replace(/\/+$/, '');
  return a;
}
export async function run(argv = process.argv.slice(2)) {
  const a = parseArgs(argv);
  if (a.selfTest) {
    const cases = [[evaluateProbe(200,{demo:{ok:true,answer:'x'}}).exitCode,0],[evaluateProbe(200,{demo:{ok:false,reason:'cappedGlobal'}}).exitCode,1],[evaluateProbe(503,null).exitCode,1]];
    for (const [x,y] of cases) if (x!==y) throw new Error('self-test failed');
    console.log('ai-probe self-test: ok'); return 0;
  }
  if (!a.dryRun && !a.confirmQuota) { console.error('Refusing: pass --confirm-quota (spends 1 Gemini call).'); return 2; }
  const started = performance.now(); let status = 0, payload = null;
  try {
    const r = a.dryRun ? { status: 200, json: async () => ({ demo: { ok: true, answer: 'mock', remainingToday: 29 } }) }
      : await fetch(`${a.base}/api/guest-demo/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ promptId: 'quick-vegetarian' }), signal: AbortSignal.timeout(a.timeoutMs) });
    status = r.status; payload = await r.json().catch(() => null);
  } catch { /* evaluated below */ }
  const ev = evaluateProbe(status, payload);
  const report = { base: a.base, dryRun: a.dryRun, checkedAt: new Date().toISOString(), callsSpent: a.dryRun ? 0 : 1, elapsedMs: a.dryRun ? 0 : Math.round(performance.now()-started), remainingToday: payload?.demo?.remainingToday ?? null, ...ev };
  console.log(a.json ? JSON.stringify(report, null, 2) : `${a.dryRun ? '[dry-run mock] ' : ''}${ev.summary} in ${report.elapsedMs}ms (1 call cap)`);
  return ev.exitCode;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then(c => { process.exitCode = c; }).catch(e => { console.error(`ai-probe: ${e.message}`); process.exitCode = 1; });
}
