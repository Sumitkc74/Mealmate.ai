# MealMate end-to-end latency measurements

## Cold start captured (2026-12-25, first touch 18:29 PST)

Services had been idle since ~18:11 PST (Render free tier sleeps after
~15 min idle), and nothing touched the site before this run. Same method
as below: guest requests via
`https://mealmate-ai.sumitkc74.com.np/api/...`, fresh connection per
sample, `curl` `time_total` [DNS + TLS + server time + full body
download], ~1 s between warm repeats. Health was timed first, then
search, so the health request itself began waking the server (and its
AI probe may have begun waking the AI service) before the first search.

| Step | Result |
| --- | --- |
| First `GET /api/health` (18:29:02 PST) | **14.85 s** [cold wake], HTTP 200, `status:"degraded"`, mongo `ok`, ai `unreachable`, `aiModel:"unknown"`, 395 B; time to first byte 14.81 s, so nearly all of it was waiting, not download |
| First `POST /api/ai/recipes/search` ("spicy noodle soup", top_k=10, immediately after) | **31.18 s**, HTTP 200 but `mode:"keyword-fallback"` [meaning search unavailable; keyword matches returned instead], 10 items, 23.6 KB |
| Warm health repeats (5) | median 0.51 s [typical], mean 0.99 s [average, pulled up by one 2.60 s sample], range 0.45–2.60 s; all still `degraded` / ai `unreachable` |
| Next search ("vegan curry") | **34.11 s**, again `keyword-fallback` |
| Following 7 searches | all `keyword-fallback`, median 0.98 s [typical], mean 1.03 s, range 0.64–1.48 s |
| Follow-up health (~18:31 PST, ~2 min after first touch) | 0.59 s, `status:"ok"`, ai `ok` (`aiModel` still `"unknown"`) |
| First `mode:"meaning"` search (same "spicy noodle soup" query) | **14.31 s** [first true semantic search, including its warm-up], 10 items |
| Health immediately after that search | 0.49 s but `degraded` / ai `unreachable` again [one flap] |
| Next 4 meaning searches | median 0.89 s [typical], mean 1.26 s, range 0.59–2.67 s; interleaved health checks all `ok` at 0.37–0.56 s |

Raw totals (s), in order: health 14.847; search 31.180 (fallback);
health 0.510, 0.462, 0.936, 2.602, 0.446; search 34.107, 1.480, 0.881,
0.644, 0.833, 1.230, 0.978, 1.187 (all fallback); health 0.595 (ok);
search 14.312 (meaning); health 0.488 (degraded); search 2.674, 1.070,
0.592, 0.712 (meaning), with health 0.557, 0.535, 0.547, 0.367 (ok)
interleaved. Every response was HTTP 200; searches returned 9–10 items.

Reading: this is a genuine cold start, unlike the runs below — the first
health body carried a probe history of exactly 1 sample starting at
that moment, i.e. the server had just woken. The server woke in ~15 s,
but the AI service took about two minutes from first touch to answer a
health probe, and the first two searches each waited ~31–34 s before
falling back to keyword results. That wait is consistent with the 30 s
AI-client timeout in the local code (`server/src/services/aiClient.ts`;
semantic search sets no shorter timeout), after which the route returns
keyword matches — consistent, not proven for the deployed build. The
fast fallback searches in between presumably failed fast rather than
timing out; the cause was not observed directly. Once meaning search
answered, its first call still took 14.31 s (the same first-search
warm-up pattern as the runs below), then settled under ~1 s typical.
Net visitor experience after ~18 min idle: health/page API usable in
~15 s, keyword search results after ~31 s on the first attempt, true
meaning search only after ~2.5 min and a 14 s first call. A real
visitor's page load wakes both services earlier than this API-only
sequence, so their first search would overlap part of that wake-up.

## Re-measurement (2026-12-25, ~17:09 PST)

Same method and site as below (guest requests, fresh connection per
sample, ~1 s apart, `curl` `time_total` [DNS + TLS + server time + full
body download]), plus the full recipe library endpoint. Search queries:
the seven from the post-fix run plus "nepali dinner", "creamy pasta" and
"grilled fish", each twice (20 samples).

| Endpoint | Samples | Median [typical] | Mean [average, pulled up by slow samples] | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| `GET /api/health` | 10 | 1.00 s | 1.02 s | 0.67 s | 1.28 s |
| `GET /api/recipes?limit=100` (all 99 recipes, 229 KB) | 6 | 1.32 s | 1.25 s | 0.90 s | 1.50 s |
| `POST /api/ai/recipes/search` (top_k=10) | 20 | 1.20 s | 1.94 s | 0.66 s | 10.70 s |
| Search, excluding the first sample | 19 | 1.20 s | 1.48 s | 0.66 s | 3.10 s |

Every response was HTTP 200; every search answered `mode:"meaning"`
(the AI service, not the keyword fallback), 6–27 KB for 3–10 results
("quick meatless dinner" returned 3). Warm search median is a little
slower than the Dec 24 post-fix run (1.20 s vs 0.93 s) and health a
little slower too (1.00 s vs 0.56 s) — single-vantage-point free-tier
numbers, so read that as "same ballpark, noisy", not a proven
regression. The health body is now ~17.7 KB because it carries the
recent-probe history for the status page.

Raw search totals (s): 10.70, 2.97, 2.31, 1.27, 3.10, 1.39, 1.20, 1.02,
1.18, 1.28, 1.20, 2.86, 1.95, 1.18, 0.87, 1.01, 0.79, 1.08, 0.78, 0.66.
Raw health totals (s): 1.00, 1.10, 1.16, 1.22, 0.78, 0.96, 1.28, 0.99,
0.67, 1.00. Raw recipes totals (s): 1.27, 1.36, 0.90, 1.48, 0.96, 1.50.

Cold start: still not captured, honestly. The first request of the
session (the recipe-library fetch, minutes earlier) took 1.16 s and the
first health sample 1.00 s with the AI service reporting `ok`, so both
services were already awake. The first *search* again took ~10.7 s
while health was already fast — the same first-search warm-up pattern
as Dec 24 (12.15 s then), consistent with an index build/warm-up inside
the AI service on first search after a restart or idle period; that
cause is inferred from the pattern, not proven. Capturing a true cold
start still needs the first request after a long idle period, before
anything else touches the site.

One unrelated observation from the health body: it reported
`status:"ok"` with `aiModel:"unknown"`. The local code now reports
`degraded` when model availability is unknown, so the deployed build
predates that change; nothing here measures when it will deploy.

## Post-fix measurement (2026-12-24, ~23:55 PST)

Re-measured after the re-fit fix below was deployed, same method and
site, guest requests, fresh connection per sample, ~1 s apart.

| Endpoint | Samples | Median | Mean | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| `GET /api/health` | 8 | 0.56 s | 0.59 s | 0.39 s | 0.80 s |
| `POST /api/ai/recipes/search` (top_k=10) | 12 | 0.93 s | 2.26 s | 0.51 s | 12.15 s |
| Search, excluding the first sample | 11 | 0.90 s | 1.36 s | 0.51 s | 3.18 s |

Search median fell from 7.79 s (before, below) to 0.93 s. Every
response was HTTP 200 with `mode:"meaning"`; queries were the same five
as before plus "lentil soup" and "chicken rice bowl" (21–26 KB for 10
results; "quick meatless dinner" returned 0 items both times, an
86-byte body — a result-set fact, not a latency one).

Raw search totals (s): 12.15, 3.18, 1.46, 0.96, 0.90, 0.82, 3.02,
1.52, 0.84, 0.85, 0.51, 0.86.
Raw health totals (s): 0.77, 0.48, 0.56, 0.50, 0.55, 0.64, 0.80, 0.39.

Cold start: still not captured, honestly. The first health sample
took 0.77 s and reported the AI service `ok`, so both services were
already awake. The first *search* sample took 12.15 s while health
was already fast — consistent with a first-search index build/warm-up
inside the AI service rather than a sleeping instance, but that cause
is inferred, not proven; the remaining samples show the warm path.
Capturing a true cold start still needs the first request after a
long idle period, before anything else touches the site.

## Before-fix measurement (2026-12-24, 22:40–22:51 PST)

Measured against the live site
`https://mealmate-ai.sumitkc74.com.np` from the development VM with `curl`
timing (`time_total`, i.e. DNS + TLS + server time + full body download;
each sample is a fresh connection, ~1 s between samples, no auth — guest
requests). These are single-vantage-point numbers, not a load test.

### Results (warm services, before fix)

| Endpoint | Samples | Median | Mean | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| `GET /api/health` | 8 | 0.61 s | 0.63 s | 0.43 s | 0.81 s |
| `POST /api/ai/recipes/search` (top_k=10) | 13 | 7.79 s | 8.52 s | 6.10 s | 12.83 s |

Health body was `{"success":true,"status":"ok","checks":{"mongo":"ok","ai":"ok"}}`
on every sample. Search queries used: "spicy noodle soup", "vegan curry",
"quick meatless dinner", "bean stew", "egg breakfast" — every response was
HTTP 200 with `mode:"meaning"` (the AI service answered; the keyword
fallback never engaged), 23–25 KB of JSON for 10 results.

Raw search totals (s): 7.79, 7.60, 8.79, 6.31, 9.00, 12.83, 7.20, 6.90,
11.58, 11.03, 7.57, 6.10, 8.03.
Raw health totals (s): 0.57, 0.43, 0.76, 0.81, 0.59, 0.49, 0.62, 0.74.

### Cold start: not captured, honestly

The services were already warm when measurement started — the very first
health sample took 0.57 s and reported the AI service `ok`, so no
cold-start (sleeping free-tier instance waking) sample exists in this data
and none is claimed. To capture one, time the first request after a long
idle period (overnight) before anything else touches the site; expect the
wake-up to dominate and measure health first, then search, since the
server and AI service wake independently. The client already wakes both
Render services on first page load, so a real visitor's first search
usually overlaps that wake-up rather than paying it in full.

## Why warm search took ~8 s, and the fix (now deployed)

Search itself is cheap: in-process on the expanded 134-recipe corpus it
runs at a 7 ms median (`ai-service/eval/run_ai_eval.py`). The live path
was slow because the server sends the full visible recipe library with
every search/recommend request, and the AI service re-fit its TF-IDF +
LSA + collaborative indexes on **every** call, even when the recipe set
was identical to the one already indexed. Locally (fast CPU) that forced
re-fit + search measured a 383 ms median vs 7 ms for search alone; on the
free-tier instance the same re-fit is the bulk of the ~8 s.

Fix, in `ai-service/app/recommender.py`: `upsert_recipes` /
`sync_db_recipes` now skip the re-fit when every incoming recipe is
already indexed verbatim (any new or edited recipe still triggers a full
re-fit, so stale ingredients cannot linger). Locally, identical-upsert +
search then measures the same 7 ms median as search alone. The fix has
since been deployed; the post-fix table at the top is the re-measurement
with the same method, and the before-fix numbers are kept for comparison.

## Reproducing

```bash
curl -s -o /dev/null -w "health total=%{time_total}\n" \
  https://mealmate-ai.sumitkc74.com.np/api/health
curl -s -o /dev/null -w "search total=%{time_total}\n" \
  -H 'Content-Type: application/json' \
  -d '{"query":"spicy noodle soup","top_k":10}' \
  https://mealmate-ai.sumitkc74.com.np/api/ai/recipes/search
```

## Automated measurement (scripts, added Dec 27, 2026)

`scripts/measure-latency.mjs` repeats the method above against the
production endpoints that need no account and spend no AI quota
(health, recipe list, and meaning search — TF-IDF/LSA, not an LLM
call), and reports the first (possibly cold-wake) sample separately
from the warm median [typical] and p95 [slow end; nearest-rank]:

```bash
node scripts/measure-latency.mjs              # 5 samples per endpoint
node scripts/measure-latency.mjs --samples 10 --json
node scripts/measure-latency.mjs --dry-run    # mock data, no network
node scripts/measure-latency.mjs --self-test  # statistics logic only
```

`scripts/uptime-check.mjs` is the one-shot companion: a single
`GET /api/health` (60 s timeout, so a sleeping server can wake),
exit 0 when up — including `degraded`, where the core app is up and
only the AI service is asleep/unreachable — and exit 1 when down.
It also prints the recent-probe history summary the health body
already carries for the status page.

Scheduling: weekly latency measurement is plenty, and the uptime
check belongs on the existing once-daily health-check schedule, if
anywhere. Do not loop either script as a keep-alive or continuous
ping — that is against the owner's decision, wakes sleeping
free-tier instances, and burns their monthly hours. See
`docs/PERFORMANCE_RELIABILITY.md` for the scheduling notes. Neither
script was run against production when added; both were verified
with `--self-test` and `--dry-run` mock data only.
