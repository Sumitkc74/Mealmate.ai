"""Reproducible keyword vs semantic vs hybrid search baseline.

Same 65 hand-labeled search queries and expanded 134-recipe corpus as
`run_ai_eval.py`, three rankers:

- keyword: token overlap over title/tags/cuisine/ingredients
  (title x3, tag/cuisine x2, ingredient x1) -- a local stand-in for
  the server's keyword fallback, not byte-identical to it;
- semantic: `RecommenderService.search` (TF-IDF/LSA blend + boosts);
- hybrid: reciprocal-rank fusion (k=60) of the two lists above.

Metrics per ranker: P@5 [share of top-5 labeled relevant], hit@5
[a relevant result in the top 5], MRR [mean reciprocal rank of the
first relevant result], recall@10 [share of labeled relevant found
in the top 10], median/p95 in-process latency [typical / 95th
percentile call time, no network].

No LLM, no network, deterministic. Run from ai-service:
``python eval/baseline_compare.py``
Writes ``reports/baseline_compare_{results.json,report.md}``.
"""

from __future__ import annotations

import json
import re
import statistics
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.recommender import RecommenderService  # noqa: E402

HERE = Path(__file__).resolve().parent
CORPUS = HERE / "datasets" / "corpus_expanded.json"
DATASET = HERE / "datasets" / "ai_eval_dataset.json"
REPORTS = HERE / "reports"


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", text.lower()))


def keyword_rank(query: str, recipes: list[dict[str, Any]], top_k: int = 10) -> list[str]:
    q = _tokens(query)
    scored = []
    for r in recipes:
        score = (3 * len(q & _tokens(r["title"]))
                 + 2 * len(q & _tokens(" ".join(r.get("tags", []))))
                 + 2 * len(q & _tokens(r.get("cuisine", "")))
                 + len(q & _tokens(" ".join(r.get("ingredients", [])))))
        if score > 0:
            scored.append((-score, r.get("recipe_id") or r["id"]))
    return [rid for _, rid in sorted(scored)[:top_k]]


def rrf(lists: list[list[str]], top_k: int = 10, k: int = 60) -> list[str]:
    scores: dict[str, float] = {}
    for lst in lists:
        for rank, rid in enumerate(lst, 1):
            scores[rid] = scores.get(rid, 0.0) + 1.0 / (k + rank)
    return [rid for rid, _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))[:top_k]]


def metrics(ranked: list[str], expected: set[str]) -> dict[str, float]:
    top5, top10 = ranked[:5], ranked[:10]
    first = next((i for i, r in enumerate(ranked, 1) if r in expected), None)
    return {
        "p_at_5": len([r for r in top5 if r in expected]) / 5,
        "hit_at_5": 1.0 if any(r in expected for r in top5) else 0.0,
        "mrr": 1.0 / first if first else 0.0,
        "recall_at_10": len([r for r in top10 if r in expected]) / len(expected),
    }


def percentile(values: list[float], pct: float) -> float:
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, int(round(pct / 100 * len(ordered))) - 1))
    return ordered[idx]


def main() -> int:
    corpus = json.loads(CORPUS.read_text(encoding="utf-8"))
    recipes = corpus["recipes"] if isinstance(corpus, dict) else corpus
    queries = json.loads(DATASET.read_text(encoding="utf-8"))["search_queries"]
    service = RecommenderService(data_path=CORPUS)
    service.load()

    rankers: dict[str, Any] = {
        "keyword": lambda q: keyword_rank(q, recipes),
        "semantic": lambda q: [h.recipe_id for h in service.search(q, top_k=10)],
    }
    rankers["hybrid_rrf"] = lambda q: rrf([rankers["keyword"](q), rankers["semantic"](q)])

    results: dict[str, Any] = {"queries": len(queries), "corpus_recipes": len(recipes),
                               "rankers": {}}
    for name, rank in rankers.items():
        rows, latencies = [], []
        for case in queries:
            start = time.perf_counter()
            ranked = rank(case["query"])
            latencies.append((time.perf_counter() - start) * 1000)
            rows.append(metrics(ranked, set(case["expected_recipe_ids"])))
        agg = {key: round(statistics.fmean(r[key] for r in rows), 4)
               for key in rows[0]}
        agg["median_latency_ms"] = round(statistics.median(latencies), 2)
        agg["p95_latency_ms"] = round(percentile(latencies, 95), 2)
        results["rankers"][name] = agg

    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "baseline_compare_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Search baseline comparison: keyword vs semantic vs hybrid", "",
        f"{results['queries']} hand-labeled queries, {results['corpus_recipes']}-recipe "
        "expanded corpus, in-process, no LLM/network. Keyword is a local "
        "token-overlap stand-in for the server fallback; hybrid is "
        "reciprocal-rank fusion (k=60) of keyword + semantic. One author "
        "labeler -- a regression signal, not an absolute quality claim.", "",
        "| Ranker | P@5 [share of top-5 relevant] | Hit@5 [relevant in top 5] | "
        "MRR [mean reciprocal rank of first relevant] | Recall@10 [share of "
        "relevant found in top 10] | Median ms | p95 ms [95th percentile] |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for name, a in results["rankers"].items():
        lines.append(f"| {name} | {a['p_at_5']} | {a['hit_at_5']} | {a['mrr']} | "
                     f"{a['recall_at_10']} | {a['median_latency_ms']} | {a['p95_latency_ms']} |")
    lines += ["", "Reproduce: `python eval/baseline_compare.py` (from ai-service)."]
    (REPORTS / "baseline_compare_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    for name, a in results["rankers"].items():
        print(name, a)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
