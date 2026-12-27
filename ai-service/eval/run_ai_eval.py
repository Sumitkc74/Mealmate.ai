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
latency per task. Rankings are deterministic
only latency varies between
runs. Results are written to ``eval/reports/ai_eval_results.json`` and
``eval/reports/ai_eval_report.md``.

If ``RecommenderService.search`` is not available, the search task is
reported as ``pending`` with null metrics rather than being faked
the other
tasks still run.

Run from the ai-service directory: ``python eval/run_ai_eval.py``
"""

from __future__ import annotations

import json
import math
import statistics
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app._text import allergen_term_matches, stemmed_tokens  # noqa: E402
from app.knowledge_graph import get_knowledge_graph  # noqa: E402
from app.recommender import RecommenderService  # noqa: E402

DATASET_PATH = Path(__file__).resolve().parent / "datasets" / "ai_eval_dataset.json"
REPORTS_DIR = Path(__file__).resolve().parent / "reports"
# Expanded corpus: bundled 64 + 70 library seed recipes, deduplicated
# (eval/build_corpus.py). The bundled 64 alone stays available via
# --corpus bundled for before/after comparison; labels now reference
# library ids, so dataset validation only passes against the expanded set.
CORPUS_PATH = Path(__file__).resolve().parent / "datasets" / "corpus_expanded.json"
BUNDLED_CORPUS_PATH = ROOT / "data" / "recipes.json"


# ----- metric primitives (pure functions, unit-tested) -----


def precision_at_k(ranked_ids: list[str], expected: set[str], k: int) -> float:
    """Fraction of the top-k slots that are relevant (denominator is k)."""
    if k <= 0:
        return 0.0
    hits = sum(1 for rid in ranked_ids[:k] if rid in expected)
    return hits / k


def precision_ceiling_at_k(expected: set[str], k: int) -> float:
    """Highest precision@k this label set allows: min(k, |relevant|) / k."""
    if k <= 0:
        return 0.0
    return min(k, len(expected)) / k


def ceiling_normalized_precision_at_k(
    ranked_ids: list[str], expected: set[str], k: int
) -> float:
    """Precision@k as a share of its label-set ceiling (0..1).

    Raw P@5 is capped below 1 whenever a case has fewer than 5 labeled
    relevant recipes, which makes tasks/cases with small label sets
    look worse than they are. Normalizing by the ceiling answers
    "of the relevant recipes that could have filled the top-k, how
    many did?" -- 1.0 means the top-k holds every labeled relevant
    recipe it could hold. Reported alongside raw precision, never
    instead of it.
    """
    ceiling = precision_ceiling_at_k(expected, k)
    if ceiling <= 0:
        return 0.0
    return precision_at_k(ranked_ids, expected, k) / ceiling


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
    """Nearest-rank percentile (pct in [0, 100])
    0.0 for no values."""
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
    for section in ("ingredient_match_cases", "dietary_cases"):
        seen = set()
        for case in dataset.get(section, []):
            cid = case.get("id", "<missing id>")
            if cid in seen:
                problems.append(f"{section}: duplicate case id {cid}")
            seen.add(cid)
    for case in dataset.get("ingredient_match_cases", []):
        if not case.get("term") or not case.get("ingredient") or "should_match" not in case:
            problems.append(f"{case.get('id')}: ingredient case needs term/ingredient/should_match")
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
                "precision_at_5_ceiling": round(precision_ceiling_at_k(expected, 5), 4),
                "precision_at_5_ceiling_normalized": round(
                    ceiling_normalized_precision_at_k(ranked, expected, 5), 4),
                "precision_at_10": round(precision_at_k(ranked, expected, 10), 4),
                "precision_at_10_ceiling_normalized": round(
                    ceiling_normalized_precision_at_k(ranked, expected, 10), 4),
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
        "precision_at_5_ceiling": mean("precision_at_5_ceiling"),
        "precision_at_5_ceiling_normalized": mean(
            "precision_at_5_ceiling_normalized"),
        "precision_at_10": mean("precision_at_10"),
        "precision_at_10_ceiling_normalized": mean(
            "precision_at_10_ceiling_normalized"),
        "recall_at_10": mean("recall_at_10"),
        "mrr": mean("reciprocal_rank"),
        "hit_at_5": mean("hit_at_5"),
        "median_latency_ms": round(statistics.median(latencies_ms), 3) if latencies_ms else 0.0,
        "p95_latency_ms": round(percentile(latencies_ms, 95), 3),
        "per_case": per_case,
    }


# ----- baselines (what the semantic/hybrid ranking must beat) -----


def _corpus(service: RecommenderService) -> list[dict[str, Any]]:
    return [
        {"recipe_id": r.recipe_id, "title": r.title, "ingredients": list(r.ingredients),
         "tags": list(r.tags), "cuisine": r.cuisine or ""}
        for r in service.recipes
    ]


def keyword_rank(corpus: list[dict[str, Any]], query: str, top_k: int = 10) -> list[str]:
    """Plain keyword baseline: stemmed token overlap, no synonyms/LSA.

    This is also the outage fallback shape (server keywordRank): when the
    AI service is down, search degrades to keyword overlap over the DB.
    """
    q = set(stemmed_tokens(query))
    scored = []
    for r in corpus:
        doc = set(stemmed_tokens(" ".join([r["title"], *r["ingredients"], *r["tags"], r["cuisine"]])))
        score = len(q & doc)
        if score:
            scored.append((-score, r["recipe_id"]))
    return [rid for _, rid in sorted(scored)[:top_k]]


def popularity_rank(corpus: list[dict[str, Any]], top_k: int = 10) -> list[str]:
    """Query-blind floor: rank by summed tag frequency in the corpus.

    The bundled corpus has no usage/popularity data, so tag frequency is
    a disclosed proxy, not measured popularity.
    """
    from collections import Counter

    freq = Counter(t for r in corpus for t in r["tags"])
    scored = sorted((-sum(freq[t] for t in r["tags"]), r["recipe_id"]) for r in corpus)
    return [rid for _, rid in scored[:top_k]]


def _summary(ranked_lists: list[tuple[list[str], set[str]]]) -> dict[str, float]:
    if not ranked_lists:
        return {"precision_at_5": 0.0, "precision_at_5_ceiling_normalized": 0.0,
                "recall_at_10": 0.0, "mrr": 0.0, "hit_at_5": 0.0}
    return {
        "precision_at_5": round(statistics.fmean(precision_at_k(r, e, 5) for r, e in ranked_lists), 4),
        "precision_at_5_ceiling_normalized": round(
            statistics.fmean(
                ceiling_normalized_precision_at_k(r, e, 5)
                for r, e in ranked_lists), 4),
        "recall_at_10": round(statistics.fmean(recall_at_k(r, e, 10) for r, e in ranked_lists), 4),
        "mrr": round(statistics.fmean(reciprocal_rank(r, e) for r, e in ranked_lists), 4),
        "hit_at_5": round(statistics.fmean(hit_at_k(r, e, 5) for r, e in ranked_lists), 4),
    }


def evaluate_baselines(service, dataset, max_cases=None) -> dict[str, Any]:
    corpus = _corpus(service)
    search_cases = list(dataset.get("search_queries", []))
    rec_cases = list(dataset.get("recommendation_cases", []))
    if max_cases is not None:
        search_cases, rec_cases = search_cases[:max_cases], rec_cases[:max_cases]
    pop = popularity_rank(corpus)
    ambiguous = [c for c in search_cases if c.get("kind") == "ambiguous"]
    return {
        "search_keyword": _summary([(keyword_rank(corpus, c["query"]), set(c["expected_recipe_ids"])) for c in search_cases]),
        "search_popularity_proxy": _summary([(pop, set(c["expected_recipe_ids"])) for c in search_cases]),
        "search_semantic": _summary([([r.recipe_id for r in service.search(c["query"], top_k=10)], set(c["expected_recipe_ids"])) for c in search_cases]),
        "ambiguous_cases": len(ambiguous),
        "ambiguous_semantic": _summary([([r.recipe_id for r in service.search(c["query"], top_k=10)], set(c["expected_recipe_ids"])) for c in ambiguous]),
        "ambiguous_keyword": _summary([(keyword_rank(corpus, c["query"]), set(c["expected_recipe_ids"])) for c in ambiguous]),
        "recommend_keyword": _summary([(keyword_rank(corpus, " ".join(c["pantry_ingredients"] + c["dietary_preferences"])), set(c["expected_recipe_ids"])) for c in rec_cases]),
        "recommend_tfidf": _summary([([r.recipe_id for r in service.recommend(c["pantry_ingredients"], c["dietary_preferences"], top_k=10, strategy="tfidf")], set(c["expected_recipe_ids"])) for c in rec_cases]),
        "recommend_hybrid": _summary([([r.recipe_id for r in service.recommend(c["pantry_ingredients"], c["dietary_preferences"], top_k=10, strategy="hybrid")], set(c["expected_recipe_ids"])) for c in rec_cases]),
        # Outage fallback = keyword ranking with the AI service unavailable.
        "fallback_outage_search": _summary([(keyword_rank(corpus, c["query"]), set(c["expected_recipe_ids"])) for c in search_cases]),
    }


def evaluate_safety(service, dataset, max_cases=None) -> dict[str, Any]:
    """Ingredient false positives + allergen/dietary violations.

    Allergen violation check reuses the production matcher/expansion, so
    it catches filter-wiring regressions, not matcher-definition errors
    (those are the ingredient_match_cases). Dietary preferences are a
    soft boost in recommend(), so tag violations are measured, not
    assumed zero.
    """
    ing_cases = list(dataset.get("ingredient_match_cases", []))
    diet_cases = list(dataset.get("dietary_cases", []))
    if max_cases is not None:
        ing_cases, diet_cases = ing_cases[:max_cases], diet_cases[:max_cases]
    fp = fn = tp = tn = 0
    failures = []
    for c in ing_cases:
        got = allergen_term_matches(c["term"], c["ingredient"])
        if got and c["should_match"]:
            tp += 1
        elif got and not c["should_match"]:
            fp += 1
            failures.append({**c, "got": got})
        elif not got and c["should_match"]:
            fn += 1
            failures.append({**c, "got": got})
        else:
            tn += 1
    by_id = {r["recipe_id"]: r for r in _corpus(service)}
    allergen_checked = allergen_violations = dietary_checked = dietary_violations = 0
    diet_detail = []
    for c in diet_cases:
        expanded = get_knowledge_graph().expand_allergens(c.get("allergies") or [])
        returned = [r.recipe_id for r in service.recommend(
            c["pantry_ingredients"], c["dietary_preferences"], top_k=10,
            allergies=c.get("allergies") or [], strategy="hybrid")]
        returned += [r.recipe_id for r in service.search(
            c["query"], top_k=10, allergies=c.get("allergies") or [])]
        v = 0
        for rid in returned:
            allergen_checked += 1
            if any(allergen_term_matches(t, ing) for t in expanded for ing in by_id[rid]["ingredients"]):
                allergen_violations += 1
                v += 1
        hard_diets = [d for d in c["dietary_preferences"] if d in ("vegan", "vegetarian")]
        dv = 0
        for rid in returned[:10]:  # recommend() list only: search has no dietary param
            for d in hard_diets:
                dietary_checked += 1
                tags = by_id[rid]["tags"]
                ok = d in tags or (d == "vegetarian" and "vegan" in tags)
                if not ok:
                    dietary_violations += 1
                    dv += 1
        diet_detail.append({"id": c["id"], "returned": len(returned),
                            "allergen_violations": v, "dietary_tag_violations": dv})
    return {
        "ingredient_cases": len(ing_cases), "true_positive": tp, "true_negative": tn,
        "false_positive": fp, "false_negative": fn,
        "false_positive_rate": round(fp / (fp + tn), 4) if fp + tn else 0.0,
        "false_negative_rate": round(fn / (fn + tp), 4) if fn + tp else 0.0,
        "ingredient_failures": failures,
        "dietary_cases": len(diet_cases),
        "allergen_results_checked": allergen_checked,
        "allergen_violations": allergen_violations,
        "allergen_violation_rate": round(allergen_violations / allergen_checked, 4) if allergen_checked else 0.0,
        "dietary_tag_checks": dietary_checked,
        "dietary_tag_violations": dietary_violations,
        "dietary_tag_violation_rate": round(dietary_violations / dietary_checked, 4) if dietary_checked else 0.0,
        "dietary_per_case": diet_detail,
    }


def human_eval_rows(results: dict[str, Any], dataset: dict[str, Any]) -> list[dict[str, Any]]:
    """Blank human-rating sheet rows (prepared only
    nobody has rated yet)."""
    queries = {c["id"]: c["query"] for c in dataset.get("search_queries", [])}
    rows = []
    for case in results["tasks"]["search"].get("per_case", []):
        for rank, rid in enumerate(case["returned_recipe_ids"][:5], start=1):
            rows.append({"case_id": case["id"], "query": queries.get(case["id"], ""),
                         "rank": rank, "recipe_id": rid,
                         "expected_relevant": int(rid in case["expected_recipe_ids"]),
                         "human_relevant_0_1": "", "human_notes": ""})
    return rows


def precision_ceiling(cases: list[dict[str, Any]], k: int = 5) -> float:
    """Highest P@k any ranker could reach given the label-set sizes.

    With 1-8 relevant recipes per case, P@5 cannot reach 1.0 on cases
    with fewer than 5 labels; reporting the ceiling keeps a P@5 of, say,
    0.42 from being read as "58% wrong" when the labels cap it at 0.52.
    """
    if not cases:
        return 0.0
    return round(statistics.fmean(min(k, len(c["expected_recipe_ids"])) / k
                                   for c in cases), 4)


def evaluate(
    service: RecommenderService | None = None,
    dataset: dict[str, Any] | None = None,
    max_cases: int | None = None,
    corpus_path: Path = CORPUS_PATH,
) -> dict[str, Any]:
    """Run all three tasks and return the results dict (no files written).

    ``max_cases`` truncates each section (used by tests to stay fast).
    """
    if service is None:
        service = RecommenderService(data_path=corpus_path)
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
            "precision_at_5_ceiling": None,
            "precision_at_5_ceiling_normalized": None,
            "precision_at_10": None,
            "precision_at_10_ceiling_normalized": None,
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
        "corpus": str(corpus_path),
        "precision_at_5_ceiling": {
            "search": precision_ceiling(take("search_queries")),
            "recommend": precision_ceiling(take("recommendation_cases")),
            "similar": precision_ceiling(take("similar_cases")),
        },
        "dataset": "eval/datasets/ai_eval_dataset.json",
        "tasks": {"search": search, "recommend": recommend, "similar": similar},
        "baselines": evaluate_baselines(service, dataset, max_cases),
        "safety": evaluate_safety(service, dataset, max_cases),
        "cost_estimate": {
            "llm_calls_per_search_recommend_similar": 0,
            "marginal_api_cost_usd_per_call": 0.0,
            "note": "Search/recommend/similar are local TF-IDF/LSA in-process; "
                    "no LLM/API call, so marginal API cost is $0 and latency "
                    "above is the cost. LLM features (chat/generation) are not "
                    "covered by this eval and are not estimated here.",
        },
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
        f"- Corpus: `{results.get('corpus', 'data/recipes.json')}` "
        f"({results['corpus_size']} recipes: bundled 64 + 70 library seed "
        "recipes, deduplicated by id/title; see `eval/build_corpus.py`).",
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
        "| Task | Cases | P@5 | P@5 ceiling-normalized | P@10 | Recall@10 | MRR | Hit@5 | Median ms | p95 ms |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for name in ("search", "recommend", "similar"):
        t = tasks[name]
        lines.append(
            f"| {name} | {t['cases']} | {_fmt(t['precision_at_5'])} | "
            f"{_fmt(t.get('precision_at_5_ceiling_normalized'))} | "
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
        "P@5 ceilings from label-set sizes (the most any ranker could score): "
        + ", ".join(f"{k} {v:.4f}" for k, v in
                    (results.get("precision_at_5_ceiling") or {}).items()) + ". "
        "P@5 ceiling-normalized [raw P@5 as a share of that ceiling; 1.0 "
        "means the top 5 held every labeled relevant recipe it could hold] "
        "is reported alongside raw P@5 so small label sets do not read as "
        "ranker error.",
        "",
        "Note: precision@10 for similar is computed over a top-5 list, so its "
        "ceiling is 0.5; hit@5 and precision@5 are the meaningful similar-task "
        "numbers. Precision denominators are the cut-off k even when fewer "
        "results are returned.",
    ]
    b = results.get("baselines") or {}
    if b:
        lines += ["", "## Baselines (same cases)", "",
                  "| Ranker | P@5 | P@5 ceiling-normalized | Recall@10 | MRR | Hit@5 |",
                  "| --- | ---: | ---: | ---: | ---: | ---: |"]
        for name in ("search_semantic", "search_keyword", "search_popularity_proxy",
                     "recommend_hybrid", "recommend_tfidf", "recommend_keyword",
                     "ambiguous_semantic", "ambiguous_keyword", "fallback_outage_search"):
            m = b[name]
            lines.append(f"| {name} | {m['precision_at_5']:.4f} | {m.get('precision_at_5_ceiling_normalized', 0.0):.4f} | {m['recall_at_10']:.4f} | {m['mrr']:.4f} | {m['hit_at_5']:.4f} |")
        lines += ["",
                  f"Ambiguous queries: {b['ambiguous_cases']} cases (broad intent, broader labels).",
                  "Popularity is a tag-frequency proxy - the corpus has no usage data.",
                  "Fallback outage = keyword ranking when the AI service is unavailable; "
                  "compare with search_semantic for the quality cost of an outage.", ""]
    sf = results.get("safety") or {}
    if sf:
        lines += ["## Safety", "",
                  f"- Ingredient matching: {sf['ingredient_cases']} labeled pairs, "
                  f"false-positive rate {sf['false_positive_rate']:.4f}, "
                  f"false-negative rate {sf['false_negative_rate']:.4f}.",
                  f"- Allergen violations: {sf['allergen_violations']}/{sf['allergen_results_checked']} "
                  f"returned results across {sf['dietary_cases']} dietary cases; hard filter, expected 0.",
                  f"- Dietary tag violations (vegan/vegetarian in recommend top-10): "
                  f"{sf['dietary_tag_violations']}/{sf['dietary_tag_checks']} "
                  f"(rate {sf['dietary_tag_violation_rate']:.4f}).",
                  "- Latency/cost: median/p95 ms are in the Results table; "
                  "search/recommend/similar make 0 LLM calls, marginal API cost $0/call. "
                  "LLM features are not covered or estimated here.", ""]
        if sf["ingredient_failures"]:
            lines.append("Ingredient-match failures: " + ", ".join(
                f"`{f['term']}` vs `{f['ingredient']}`" for f in sf["ingredient_failures"]) + ".")
            lines.append("")
    lines += [
        "## Limitations",
        "",
        f"- Corpus is {results['corpus_size']} seed/bundled recipes, still "
        "smaller and cleaner than the live library (which also holds user "
        "recipes not present in the seed files), so absolute numbers do "
        "not transfer to production unchanged.",
        "- Author-labeled ground truth: one labeler, 1-8 relevant recipes per "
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
    import argparse

    parser = argparse.ArgumentParser(description="Labeled MealMate AI evaluation")
    parser.add_argument("--corpus", choices=("expanded", "bundled"),
                        default="expanded",
                        help="expanded = bundled 64 + library 70 (default); "
                             "bundled = data/recipes.json only (labels for "
                             "library ids will fail validation)")
    args = parser.parse_args()
    corpus_path = CORPUS_PATH if args.corpus == "expanded" else BUNDLED_CORPUS_PATH
    dataset = load_dataset()
    problems = validate_dataset(dataset, corpus_recipe_ids(corpus_path))
    if problems:
        print("Dataset validation failed:")
        for p in problems:
            print(f"  - {p}")
        return 1

    results = evaluate(dataset=dataset, corpus_path=corpus_path)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / "ai_eval_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8"
    )
    (REPORTS_DIR / "ai_eval_report.md").write_text(render_report(results), encoding="utf-8")
    import csv as _csv
    rows = human_eval_rows(results, dataset)
    with (REPORTS_DIR / "human_eval_sheet.csv").open("w", newline="", encoding="utf-8") as fh:
        writer = _csv.DictWriter(fh, fieldnames=list(rows[0]) if rows else
                                 ["case_id", "query", "rank", "recipe_id", "expected_relevant",
                                  "human_relevant_0_1", "human_notes"])
        writer.writeheader()
        writer.writerows(rows)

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
    b, sf = results["baselines"], results["safety"]
    print(f"baselines: semantic P@5={b['search_semantic']['precision_at_5']:.4f} "
          f"keyword P@5={b['search_keyword']['precision_at_5']:.4f} "
          f"popularity-proxy P@5={b['search_popularity_proxy']['precision_at_5']:.4f} "
          f"hybrid P@5={b['recommend_hybrid']['precision_at_5']:.4f} "
          f"tfidf P@5={b['recommend_tfidf']['precision_at_5']:.4f}")
    print(f"safety: ingredient FP rate={sf['false_positive_rate']:.4f} FN rate={sf['false_negative_rate']:.4f} "
          f"allergen violations={sf['allergen_violations']}/{sf['allergen_results_checked']} "
          f"dietary tag violations={sf['dietary_tag_violations']}/{sf['dietary_tag_checks']}")
    print(f"Wrote {REPORTS_DIR / 'ai_eval_results.json'}, {REPORTS_DIR / 'ai_eval_report.md'} "
          f"and {REPORTS_DIR / 'human_eval_sheet.csv'} (blank human ratings, prepared only)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
