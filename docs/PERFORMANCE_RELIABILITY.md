# MealMate performance and reliability notes

Last updated Dec 25, 2026. Raw measurements and method:
`docs/LATENCY.md`. This page adds p95 [95th percentile — 95% of
samples at or below this] computed from those raw samples, local
load-test results, cold-start handling, monitoring/alerting, and
cost instrumentation. Nothing here was deployed by writing it.

## Latency: median and p95 (from LATENCY.md raw samples)

Guest requests via the live site, fresh connection per sample,
`curl` time_total [DNS + TLS + server + full body], single vantage
point, free-tier hosting. Small samples: p95 with n≤20 is close to
the max, so read it as "slow end", not a stable percentile.

| Endpoint / run | n | Median [typical] | p95 [slow end] | Max |
| --- | ---: | ---: | ---: | ---: |
| Health, Dec 25 warm | 10 | 1.00 s | 1.28 s | 1.28 s |
| Recipes list (99 recipes), Dec 25 | 6 | 1.31 s | 1.50 s | 1.50 s |
| Meaning search, Dec 25 warm excl. first | 19 | 1.20 s | 3.10 s | 3.10 s |
| Meaning search, Dec 24 warm excl. first | 11 | 0.90 s | 3.18 s | 3.18 s |
| Keyword-fallback search during cold start, Dec 25 | 7 | 0.98 s | 1.48 s | 1.48 s |
| Meaning search after cold first call, Dec 25 | 4 | 0.89 s | 2.67 s | 2.67 s |

Cold start (captured Dec 25, ~18 min idle): first health 14.85 s
[server waking], first two searches 31.18 s and 34.11 s before
keyword fallback, true meaning search after ~2.5 min plus a 14.31 s
first call. A real visitor's page load wakes both services earlier,
so their first search overlaps part of that wake-up.

## Cold-start handling: current state and the one open decision

- The client wakes both Render services on first page load; there is
  no continuous keep-alive (once-daily health check only, by owner
  decision).
- The 31–34 s cold searches are consistent with the 30 s AI-client
  timeout for semantic search (`server/src/services/aiClient.ts`)
  expiring before keyword fallback. Shortening that timeout (e.g.
  to 8–10 s) would return keyword results much sooner during a cold
  start, at the cost of giving up on meaning search for slow-but-
  awake calls; warm meaning search p95 is ~3.1 s, so 10 s keeps
  warm behavior intact on this data. **Not changed here**: search
  timeout/ranking is owned by a separate change, and the trade-off
  (fast fallback vs waiting for meaning results) is an owner
  decision. Recommendation: 10 s for search specifically, keeping
  longer timeouts for generation/planning calls.

## Load / concurrency (local, in-process, Dec 25, 2026)

`ai-service/eval/load_test.py`, 300 calls rotating
search/recommend/similar over the bundled 64-recipe corpus, shared
development VM (noisy CPU; compare shapes, not absolutes):

| Workers | Throughput [calls/s] | Median | p95 | Max |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 19.7 | 4.15 ms | 267 ms | 583 ms |
| 8 | 9.7 | 273 ms | 3.93 s | 6.02 s |

Reading: concurrency makes it *worse*, not better — the recommender
read lock plus Python GIL serialize CPU-bound ranking, so threads
queue. This is an in-process ranking measurement, not HTTP/auth/DB.
Practical implication: on the free tier, parallel AI requests
degrade each other; horizontal scaling (more processes) would help,
threads do not. HTTP-level script: `server/scripts/load-test.mjs`
(local/staging only, never production). Graceful-degradation
branches (unloaded service, empty/nonsense query, unknown similar
seed) are covered by `ai-service/tests/test_graceful_degradation.py`.

## Failure alerts (existing monitoring, no new service)

Already in place: AI-service Prometheus `/metrics`
(`ai_requests_total`, `ai_request_duration_seconds`,
`llm_calls_total{provider,operation,outcome}`,
`llm_tokens_estimated_total{operation,direction}` — see below),
server Prometheus summary, admin operations page with AI health
history ring (persisted, 30-day TTL), deep health check, and the
once-daily health-check hook that wakes the owner after two
failures. No external alerting service is signed up for.

Suggested alert rules if a Prometheus/Alertmanager is ever attached
(not deployed; thresholds from the data above) live in
[`docs/alerts/mealmate-alerts.yml`](alerts/mealmate-alerts.yml)
(`AiServiceDown`, `AiErrorRateHigh`, `LlmQuotaFailures`,
`AiLatencyP95High`; YAML-validated, `promtool` was not available to
check them). Two expressions were corrected while extracting them:
the error-rate division and the latency `histogram_quantile` now
`sum()` / `sum by (le)` first, because the raw series carry
different label sets and the unsummed forms would never match.

Until then, the daily health check + admin page are the alerting
path: the admin operations metrics summary now also returns an
`alerts` list evaluated in `server/src/services/aiMonitoring.ts`
(`evaluateAiAlerts`: AI not answering, error rate above 10% once at
least 20 requests have run since the AI process started, more than
5 LLM quota failures since it started, LLM not configured), shown
on the admin operations page. These are point-in-time states from
the same counters, not windowed rates like the Prometheus rules,
and nothing sends a notification by itself. A sleeping free-tier
instance will look "down" to any probe that does not wait out the
~15 s wake, so a single failed probe is a warning there, not proof
the service is down.

## Cost / token monitoring

- `llm_calls_total{provider,operation,outcome}` counts every LLM
  call by outcome (ok / quota_exceeded / api_error / failover...).
- `llm_tokens_estimated_total{operation,direction}` (added Dec 25,
  2026, `app/metrics.py: record_llm_tokens`) estimates prompt/output
  tokens at ~4 chars/token for trend and alerting. It is an
  estimate, not provider-billed usage, and stores no prompt text.
  Wired into every LLM call site at the provider boundary
  (`app/gemini.py` text/chat/stream/embed, `app/llm_provider.py`
  Azure/OpenAI/mock, `app/vision.py` pantry vision; chat, planner,
  recipe generation, RAG, verifier and agent reach an LLM only
  through those, so each attempt is counted once — cache hits and
  no-key paths count nothing, a failed attempt that fails over
  counts both prompts, embedding/vision image bytes are not
  counted as characters). Covered by
  `ai-service/tests/test_llm_metrics_wiring.py`.
- Per-account AI rate/cost limiting already exists server-side
  (`server/src/middleware/aiCostLimiter.ts`).

## Latency/uptime automation and scheduling (added Dec 27, 2026)

Two scripts automate the manual measurements in `docs/LATENCY.md`
without spending AI quota:

- `node scripts/measure-latency.mjs [--samples N] [--json]` —
  health, recipe list, and meaning search (TF-IDF/LSA, not an LLM
  call) against production; first sample reported separately as the
  possible cold wake, warm median/p95 after it. Samples are capped
  at 20 per endpoint: it is a measurement, not a load test.
- `node scripts/uptime-check.mjs [--json]` — one `GET /api/health`
  with a 60 s wake-tolerant timeout; exit 0 for `ok` and for
  `degraded` (core app up, AI service asleep/unreachable), exit 1
  only when down/unreachable. It surfaces the persisted
  recent-probe history/uptime/incident summary already in the
  health body, so no second history store is needed.

Both support `--dry-run` (mock responses, no network) and
`--self-test` (statistics/evaluation logic); that is how they were
verified when added — neither was run against production then.

How to schedule, if at all:

- Latency: weekly at most (for example a Monday-morning cron or a
  manually dispatched CI job), appending the `--json` output to a
  dated log so medians can be compared run to run. More often
  mostly measures free-tier noise and wakes sleeping instances.
- Uptime: the existing once-daily health check (silent on success,
  wakes the owner after two failures) plus the status page's
  persisted probe history remain the alerting path. If this script
  is scheduled, put it on that same once-daily cadence — never as
  continuous pinging or a keep-alive, which the owner has ruled
  out and which burns Render free hours. A single `degraded` result
  is a sleeping AI service until proven otherwise, not an outage.

## Capped end-to-end AI probe (added Dec 28, 2026)

`node scripts/ai-probe.mjs --confirm-quota` makes exactly **one**
real Gemini call through the fixed guest-demo prompt, proving
inference answers — health checks only prove configuration.
Hard cap 1 call/run, no retries; server guest-demo caps
(3/IP/day, 30/day) also apply. `--dry-run`/`--self-test` spend
nothing. Schedule at most once daily alongside the existing
health check, never looped; each run spends quota, so enabling
the schedule is the owner's decision. Not run against production
when added (daily quota exhausted that day). Dec 29, 2026 attempt
failed HTTP 503 in 607 ms against a local server that was not
running — that is not a live probe and proves nothing about
production AI availability.

Recorded production run, Jan 1, 2027 (~23:13 PST), after Render
resumed: `node scripts/ai-probe.mjs --confirm-quota` against
https://mealmate-ai.sumitkc74.com.np returned "AI answered
end-to-end" in 25,895 ms, exit 0, exactly 1 Gemini call, no
retries. This proves one real inference answered through the
guest-demo endpoint that night; the ~26 s elapsed is consistent
with a free-tier cold wake, and one call is not a reliability or
latency rate.

## Concurrent load/stress script (added Jan 1, 2027, mock run)

`node scripts/load-test.mjs` ramps concurrency stages against the
read-only routes `GET /api/health` and `GET /api/recipes?limit=20`
(in rotation, no credentials, nothing written) and reports
throughput [requests/second], errors, status counts, and
median/p95/p99/max latency [typical / slow end / near-worst /
worst]. The target host must be localhost/127.0.0.1/::1 — any
other host, production included, is refused before any request
(verified: the production URL exits 2 with no requests made).
`--self-test` covers the percentile/error statistics and that
guard. Against a real local server:
`node scripts/load-test.mjs --base-url http://127.0.0.1:5000`
(not run here — no local MealMate server/database was up).

Recorded run, Jan 1, 2027, `--mock --stages 1,10,25,50
--requests-per-stage 200` on the shared development VM. The mock
is an in-process server with seeded artificial latency
(health ~0.5–2.5 ms, recipes ~3–15 ms), so these numbers measure
the load client + mock + noisy VM CPU, **not MealMate** — they
prove the harness, stage ramp and statistics end to end, and
nothing about production capacity:

| Concurrency | Requests | Throughput | Median | p95 | p99 | Max | Errors |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 200 | 52.9 req/s | 9.9 ms | 65.3 ms | 71.0 ms | 78.4 ms | 0 |
| 10 | 200 | 239.4 req/s | 19.4 ms | 112.0 ms | 167.8 ms | 169.7 ms | 0 |
| 25 | 200 | 300.4 req/s | 71.3 ms | 287.7 ms | 395.8 ms | 471.4 ms | 0 |
| 50 | 200 | 627.6 req/s | 69.4 ms | 294.7 ms | 308.7 ms | 309.3 ms | 0 |

All 800 responses were HTTP 200. Latencies sit well above the
mock's artificial delay, which is the shared VM's scheduling
noise; compare shapes across stages, not absolutes. A real
local-server run (with MongoDB) is still needed for any
MealMate capacity claim, and production must never be the
target.
