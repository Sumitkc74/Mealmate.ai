# MealMate end-to-end latency measurements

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
