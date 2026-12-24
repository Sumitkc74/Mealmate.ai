"""Labeled evaluation for MealMate search, recommendation, and similar recipes.

Unlike ``run_eval.py`` (a synthetic pantry-completion proxy over the whole
corpus), this harness scores the three user-facing retrieval tasks against a
small hand-labeled dataset (``eval/datasets/ai_eval_dataset.json``):

- **search**: natural-language queries (including meaning-based ones such as
  "spicy noodle soup") via ``RecommenderService.search(query, top_k=10)``.
- **recommend**: pantry ingredients + dietary preferences via the hybrid
  strategy, top 10.
- **similar**: seed recipe via the TF-IDF strategy, top 5.

Metrics are macro-averaged over cases: precision@5, precision@10 (search and
recommend), recall@10, MRR, hit@5 (similar), plus median and p95 wall-clock
latency per task. Rankings are deterministic; only latency varies between
runs. Results are written to ``eval/reports/ai_eval_results.json`` and
``eval/reports/ai_eval_report.md``.

If ``RecommenderService.search`` is not available, the search task is
reported as ``pending`` with null metrics rather than being faked; the other
tasks still run.

Run from the ai-service directory: ``python eval/run_ai_eval.py``
"""

from __future__ import annotations

import json
import math
import statistics
import sys
import time
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.recommender import RecommenderService  # noqa: E402

DATASET_PATH = Path(__file__).resolve().parent / "datasets" / "ai_eval_dataset.json"
REPORTS_DIR = Path(__file__).resolve().parent / "reports"
CORPUS_PATH = ROOT / "data" / "recipes.json"


# ----- metric primitives (pure functions, unit-tested) -----


def precision_at_k(ranked_ids: list[str], expected: set[str], k: int) -> float:
    """Fraction of the top-k slots that are relevant (denominator is k)."""
    if k <= 0:
        return 0.0
    hits = sum(1 for rid in ranked_ids[:k] if rid in expected)
    return hits / k


def recall_at_k(ranked_ids: list[str], expected: set[str], k: int) -> float:
    """Fraction of all relevant recipes found in the top-k."""
    if not expected:
        return 0.0
    hits = sum(1 for rid in ranked_ids[:k] if rid in expected)
    return hits / len(expected)


def reciprocal_rank(ranked_ids: list[str], expected: set[str]) -> float:
    """1 / rank of the first relevant result, or 0 if none is returned."""
    for idx, rid in enumerate(ranked_ids, start=1):
        if rid in expected:
            return 1.0 / idx
    return 0.0


def hit_at_k(ranked_ids: list[str], expected: set[str], k: int) -> float:
    """1.0 if at least one relevant recipe is in the top-k, else 0.0."""
    return 1.0 if any(rid in expected for rid in ranked_ids[:k]) else 0.0


def percentile(values: list[float], pct: float) -> float:
    """Nearest-rank percentile (pct in [0, 100]); 0.0 for no values."""
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, math.ceil(pct / 100.0 * len(ordered)))
    return ordered[rank - 1]


# ----- dataset -----


def load_dataset(path: Path = DATASET_PATH) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def corpus_recipe_ids(path: Path = CORPUS_PATH) -> set[str]:
    with path.open("r", encoding="utf-8") as f:
        return {str(r["recipe_id"]) for r in json.load(f)}


def validate_dataset(dataset: dict[str, Any], corpus_ids: set[str]) -> list[str]:
    """Return a list of problems (unknown ids, empty expectations, dupes)."""
    problems: list[str] = []
    for section in ("search_queries", "recommendation_cases", "similar_cases"):
        seen_case_ids: set[str] = set()
        for case in dataset.get(section, []):
            case_id = case.get("id", "<missing id>")
            if case_id in seen_case_ids:
                problems.append(f"{section}: duplicate case id {case_id}")
            seen_case_ids.add(case_id)
            expected = case.get("expected_recipe_ids") or []
            if not expected:
                problems.append(f"{case_id}: no expected_recipe_ids")
            if len(set(expected)) != len(expected):
                problems.append(f"{case_id}: duplicate expected ids")
            for rid in expected:
                if rid not in corpus_ids:
                    problems.append(f"{case_id}: expected id not in corpus: {rid}")
            seed = case.get("seed_recipe_id")
            if seed is not None:
                if seed not in corpus_ids:
                    problems.append(f"{case_id}: seed id not in corpus: {seed}")
                if seed in expected:
                    problems.append(f"{case_id}: seed id listed as expected similar")
    return problems


# ----- evaluation -----


def _run_cases(
    cases: list[dict[str, Any]],
    run_one: Callable[[dict[str, Any]], list[str]],
    top_k: int,
) -> dict[str, Any]:
    """Run one task over its cases and macro-average the metrics."""
    per_case: list[dict[str, Any]] = []
    latencies_ms: list[float] = []
    if cases:
        run_one(cases[0])  # untimed warm-up: exclude lazy-init cost from latency
    for case in cases:
        start = time.perf_counter()
        ranked = run_one(case)
        latencies_ms.append((time.perf_counter() - start) * 1000.0)
        expected = set(case["expected_recipe_ids"])
        per_case.append(
            {
                "id": case["id"],
                "expected_recipe_ids": sorted(expected),
                "returned_recipe_ids": ranked,
                "precision_at_5": round(precision_at_k(ranked, expected, 5), 4),
                "precision_at_10": round(precision_at_k(ranked, expected, 10), 4),
                "recall_at_10": round(recall_at_k(ranked, expected, 10), 4),
                "reciprocal_rank": round(reciprocal_rank(ranked, expected), 4),
                "hit_at_5": hit_at_k(ranked, expected, 5),
            }
        )

    def mean(key: str) -> float:
        return round(statistics.fmean(c[key] for c in per_case), 4) if per_case else 0.0

    return {
        "status": "measured",
        "cases": len(per_case),
        "top_k": top_k,
        "precision_at_5": mean("precision_at_5"),
        "precision_at_10": mean("precision_at_10"),
        "recall_at_10": mean("recall_at_10"),
        "mrr": mean("reciprocal_rank"),
        "hit_at_5": mean("hit_at_5"),
        "median_latency_ms": round(statistics.median(latencies_ms), 3) if latencies_ms else 0.0,
        "p95_latency_ms": round(percentile(latencies_ms, 95), 3),
        "per_case": per_case,
    }


def evaluate(
    service: RecommenderService | None = None,
    dataset: dict[str, Any] | None = None,
    max_cases: int | None = None,
) -> dict[str, Any]:
    """Run all three tasks and return the results dict (no files written).

    ``max_cases`` truncates each section (used by tests to stay fast).
    """
    if service is None:
        service = RecommenderService()
        service.load()
    if dataset is None:
        dataset = load_dataset()

    def take(section: str) -> list[dict[str, Any]]:
        cases = list(dataset.get(section, []))
        return cases[:max_cases] if max_cases is not None else cases

    search_fn = getattr(service, "search", None)
    if callable(search_fn):
        search = _run_cases(
            take("search_queries"),
            lambda c: [r.recipe_id for r in search_fn(c["query"], top_k=10)],
            top_k=10,
        )
    else:
        search = {
            "status": "pending",
            "reason": "RecommenderService.search() is not available yet",
            "cases": len(take("search_queries")),
            "top_k": 10,
            "precision_at_5": None,
            "precision_at_10": None,
            "recall_at_10": None,
            "mrr": None,
            "hit_at_5": None,
            "median_latency_ms": None,
            "p95_latency_ms": None,
            "per_case": [],
        }

    recommend = _run_cases(
        take("recommendation_cases"),
        lambda c: [
            r.recipe_id
            for r in service.recommend(
                c["pantry_ingredients"],
                c["dietary_preferences"],
                top_k=10,
                strategy="hybrid",
            )
        ],
        top_k=10,
    )
    similar = _run_cases(
        take("similar_cases"),
        lambda c: [
            r.recipe_id
            for r in service.similar(c["seed_recipe_id"], top_k=5, strategy="tfidf")
        ],
        top_k=5,
    )

    return {
        "corpus_size": service.recipe_count,
        "dataset": "eval/datasets/ai_eval_dataset.json",
        "tasks": {"search": search, "recommend": recommend, "similar": similar},
    }


# ----- reporting -----


def _fmt(value: Any) -> str:
    return "pending" if value is None else f"{value:.4f}" if isinstance(value, float) else str(value)


def render_report(results: dict[str, Any]) -> str:
    tasks = results["tasks"]
    lines = [
        "# MealMate AI Evaluation Report",
        "",
        "## Methodology",
        "",
        f"- Corpus: the bundled `data/recipes.json` ({results['corpus_size']} recipes), "
        "loaded exactly as the service loads it at startup.",
        "- Dataset: `eval/datasets/ai_eval_dataset.json` — hand-labeled cases for "
        "semantic search (natural-language queries, top 10), hybrid recommendation "
        "(pantry ingredients + dietary preferences, top 10), and TF-IDF "
        "similar-recipe retrieval (seed recipe, top 5). A recipe is labeled "
        "relevant when it matches the intent of the case, not merely a keyword.",
        "- Metrics are macro-averaged over cases: precision@5, precision@10, "
        "recall@10, MRR (mean reciprocal rank of the first relevant result), "
        "hit@5 (share of cases with a relevant result in the top 5), and "
        "median / p95 wall-clock latency per call, measured in-process after "
        "one untimed warm-up call per task (lazy-init cost excluded).",
        "- Rankings are deterministic (fixed corpus, no sampling); only latency "
        "varies between runs and machines.",
        "",
        "## Results",
        "",
        "| Task | Cases | P@5 | P@10 | Recall@10 | MRR | Hit@5 | Median ms | p95 ms |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for name in ("search", "recommend", "similar"):
        t = tasks[name]
        lines.append(
            f"| {name} | {t['cases']} | {_fmt(t['precision_at_5'])} | "
            f"{_fmt(t['precision_at_10'])} | {_fmt(t['recall_at_10'])} | "
            f"{_fmt(t['mrr'])} | {_fmt(t['hit_at_5'])} | "
            f"{_fmt(t['median_latency_ms'])} | {_fmt(t['p95_latency_ms'])} |"
        )
    if tasks["search"]["status"] == "pending":
        lines += [
            "",
            "> Search metrics are **pending**: `RecommenderService.search()` was "
            "not available when this report was generated, so no search numbers "
            "are reported rather than estimated.",
        ]
    lines += [
        "",
        "Note: precision@10 for similar is computed over a top-5 list, so its "
        "ceiling is 0.5; hit@5 and precision@5 are the meaningful similar-task "
        "numbers. Precision denominators are the cut-off k even when fewer "
        "results are returned.",
        "",
        "## Limitations",
        "",
        "- Small bundled corpus: 64 recipes, far smaller and cleaner than the "
        "live recipe library, so absolute numbers do not transfer to production.",
        "- Author-labeled ground truth: one labeler, 1-4 relevant recipes per "
        "case; other defensible relevant recipes are unlabeled and count "
        "against precision. Treat the numbers as a regression signal between "
        "changes, not as an absolute quality claim.",
        "- No real user interaction data: relevance is judged from recipe "
        "contents, not from clicks, saves, or cooking outcomes.",
        "- Latency is in-process on the machine that generated the report and "
        "excludes HTTP, auth, and database time.",
        "",
        "## Per-case detail",
        "",
    ]
    for name in ("search", "recommend", "similar"):
        lines.append(f"### {name}")
        lines.append("")
        if tasks[name]["status"] == "pending":
            lines += ["Pending — see note above.", ""]
            continue
        for c in tasks[name]["per_case"]:
            lines.append(
                f"- `{c['id']}` expected {c['expected_recipe_ids']} → "
                f"returned {c['returned_recipe_ids']} "
                f"(P@5 {c['precision_at_5']:.2f}, R@10 {c['recall_at_10']:.2f}, "
                f"RR {c['reciprocal_rank']:.2f})"
            )
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    dataset = load_dataset()
    problems = validate_dataset(dataset, corpus_recipe_ids())
    if problems:
        print("Dataset validation failed:")
        for p in problems:
            print(f"  - {p}")
        return 1

    results = evaluate(dataset=dataset)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "ai_eval_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8"
    )
    (REPORTS_DIR / "ai_eval_report.md").write_text(render_report(results), encoding="utf-8")

    print(f"Corpus: {results['corpus_size']} recipes")
    for name, t in results["tasks"].items():
        if t["status"] == "pending":
            print(f"{name}: pending ({t['reason']}); {t['cases']} cases not run")
        else:
            print(
                f"{name}: {t['cases']} cases, P@5={t['precision_at_5']:.4f} "
                f"P@10={t['precision_at_10']:.4f} R@10={t['recall_at_10']:.4f} "
                f"MRR={t['mrr']:.4f} hit@5={t['hit_at_5']:.4f} "
                f"median={t['median_latency_ms']:.3f}ms p95={t['p95_latency_ms']:.3f}ms"
            )
    print(f"Wrote {REPORTS_DIR / 'ai_eval_results.json'} and {REPORTS_DIR / 'ai_eval_report.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
