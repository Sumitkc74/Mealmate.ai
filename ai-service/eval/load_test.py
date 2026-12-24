"""In-process load test for search/recommend/similar (no HTTP, no LLM).

Runs N calls across W threads against the bundled corpus and reports
throughput and latency percentiles. This measures the ranking code
under concurrency (including its read lock and caches), not network,
auth, or database time. For HTTP-level load use
``server/scripts/load-test.mjs`` against a running server.

Run from ai-service: ``python eval/load_test.py [--calls 300] [--workers 8]``
"""

from __future__ import annotations

import argparse
import statistics
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.recommender import RecommenderService  # noqa: E402
from eval.run_ai_eval import load_dataset, percentile  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--calls", type=int, default=300)
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    service = RecommenderService()
    service.load()
    dataset = load_dataset()
    queries = [c["query"] for c in dataset["search_queries"]]
    recs = [(c["pantry_ingredients"], c["dietary_preferences"]) for c in dataset["recommendation_cases"]]
    seeds = [c["seed_recipe_id"] for c in dataset["similar_cases"]]

    def one(i: int) -> float:
        start = time.perf_counter()
        kind = i % 3
        if kind == 0:
            service.search(queries[i % len(queries)], top_k=10)
        elif kind == 1:
            pantry, prefs = recs[i % len(recs)]
            service.recommend(pantry, prefs, top_k=10, strategy="hybrid")
        else:
            service.similar(seeds[i % len(seeds)], top_k=5, strategy="tfidf")
        return (time.perf_counter() - start) * 1000.0

    one(0)  # warm-up: lazy init excluded
    wall_start = time.perf_counter()
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        latencies = list(pool.map(one, range(args.calls)))
    wall = time.perf_counter() - wall_start
    print(
        f"calls={args.calls} workers={args.workers} corpus={service.recipe_count} "
        f"wall={wall:.2f}s throughput={args.calls / wall:.1f} calls/s "
        f"median={statistics.median(latencies):.2f}ms "
        f"p95={percentile(latencies, 95):.2f}ms max={max(latencies):.2f}ms"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
