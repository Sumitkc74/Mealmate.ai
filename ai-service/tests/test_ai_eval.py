"""Tests for the labeled AI evaluation harness (eval/run_ai_eval.py)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_EVAL_PATH = Path(__file__).resolve().parent.parent / "eval" / "run_ai_eval.py"
_spec = importlib.util.spec_from_file_location("run_ai_eval", _EVAL_PATH)
assert _spec is not None and _spec.loader is not None
run_ai_eval = importlib.util.module_from_spec(_spec)
sys.modules["run_ai_eval"] = run_ai_eval
_spec.loader.exec_module(run_ai_eval)


def test_dataset_ids_exist_in_corpus():
    dataset = run_ai_eval.load_dataset()
    problems = run_ai_eval.validate_dataset(dataset, run_ai_eval.corpus_recipe_ids())
    assert problems == []
    assert len(dataset["search_queries"]) >= 20
    assert len(dataset["recommendation_cases"]) >= 10
    assert len(dataset["similar_cases"]) >= 10
    for case in dataset["search_queries"]:
        # Broad/ambiguous queries legitimately have up to 8 relevant recipes
        # in the expanded 134-recipe corpus (see eval/build_corpus.py).
        assert 1 <= len(case["expected_recipe_ids"]) <= 8


def test_precision_and_recall_on_toy_ranking():
    ranked = ["a", "x", "b", "y", "z", "c"]
    expected = {"a", "b", "c", "d"}
    assert run_ai_eval.precision_at_k(ranked, expected, 5) == pytest.approx(2 / 5)
    assert run_ai_eval.precision_at_k(ranked, expected, 10) == pytest.approx(3 / 10)
    assert run_ai_eval.recall_at_k(ranked, expected, 5) == pytest.approx(2 / 4)
    assert run_ai_eval.recall_at_k(ranked, expected, 10) == pytest.approx(3 / 4)
    # Fewer results than k still divides by k.
    assert run_ai_eval.precision_at_k(["a"], expected, 5) == pytest.approx(1 / 5)
    assert run_ai_eval.precision_at_k([], expected, 5) == 0.0
    assert run_ai_eval.recall_at_k(ranked, set(), 5) == 0.0


def test_reciprocal_rank_and_hit_on_toy_ranking():
    expected = {"b", "c"}
    assert run_ai_eval.reciprocal_rank(["b", "x"], expected) == 1.0
    assert run_ai_eval.reciprocal_rank(["x", "y", "c"], expected) == pytest.approx(1 / 3)
    assert run_ai_eval.reciprocal_rank(["x", "y"], expected) == 0.0
    assert run_ai_eval.hit_at_k(["x", "y", "z", "w", "b"], expected, 5) == 1.0
    assert run_ai_eval.hit_at_k(["x", "y", "z", "w", "v", "b"], expected, 5) == 0.0


def test_percentile_nearest_rank():
    values = [float(i) for i in range(1, 21)]  # 1..20
    assert run_ai_eval.percentile(values, 50) == 10.0
    assert run_ai_eval.percentile(values, 95) == 19.0
    assert run_ai_eval.percentile(values, 100) == 20.0
    assert run_ai_eval.percentile([], 95) == 0.0


def test_evaluate_returns_sane_ranges_on_subset():
    results = run_ai_eval.evaluate(max_cases=3)
    assert results["corpus_size"] > 0
    for name in ("recommend", "similar"):
        task = results["tasks"][name]
        assert task["status"] == "measured"
        assert task["cases"] == 3
        for key in ("precision_at_5", "precision_at_10", "recall_at_10", "mrr", "hit_at_5"):
            assert 0.0 <= task[key] <= 1.0
        assert task["median_latency_ms"] >= 0.0
        assert task["p95_latency_ms"] >= task["median_latency_ms"]
        assert len(task["per_case"]) == 3
    search = results["tasks"]["search"]
    if search["status"] == "pending":
        # search() not landed yet: metrics must be null, never fabricated.
        assert search["precision_at_5"] is None
        assert search["mrr"] is None
    else:
        assert search["cases"] == 3
        assert 0.0 <= search["precision_at_5"] <= 1.0
        assert 0.0 <= search["mrr"] <= 1.0


def test_report_renders_methodology_and_limitations():
    results = run_ai_eval.evaluate(max_cases=2)
    report = run_ai_eval.render_report(results)
    assert "## Methodology" in report
    assert "## Limitations" in report
    assert "Author-labeled" in report


def test_baselines_and_safety_on_subset():
    results = run_ai_eval.evaluate(max_cases=5)
    b = results["baselines"]
    for key in ("search_semantic", "search_keyword", "search_popularity_proxy",
                "recommend_hybrid", "recommend_tfidf", "fallback_outage_search"):
        assert 0.0 <= b[key]["precision_at_5"] <= 1.0
    # Outage fallback is exactly the keyword ranker.
    assert b["fallback_outage_search"] == b["search_keyword"]
    sf = results["safety"]
    assert sf["ingredient_cases"] == 5
    assert sf["allergen_violations"] == 0
    assert results["cost_estimate"]["llm_calls_per_search_recommend_similar"] == 0


def test_ingredient_matcher_has_no_false_positives_on_full_dataset():
    dataset = run_ai_eval.load_dataset()
    assert len(dataset["search_queries"]) >= 50
    assert len(dataset["recommendation_cases"]) >= 30
    assert len(dataset["similar_cases"]) >= 30
    from app._text import allergen_term_matches

    for case in dataset["ingredient_match_cases"]:
        assert allergen_term_matches(case["term"], case["ingredient"]) is case["should_match"], case


def test_human_eval_sheet_rows_are_blank():
    dataset = run_ai_eval.load_dataset()
    results = run_ai_eval.evaluate(max_cases=2)
    rows = run_ai_eval.human_eval_rows(results, dataset)
    assert rows
    assert all(r["human_relevant_0_1"] == "" for r in rows)
    assert all(1 <= r["rank"] <= 5 for r in rows)


def test_ceiling_normalized_precision():
    # 2 labeled relevant, both in top 5: raw P@5 is capped at 0.4,
    # ceiling-normalized is 1.0 (top 5 held all it could hold).
    ranked = ["a", "x", "b", "y", "z"]
    expected = {"a", "b"}
    assert run_ai_eval.precision_at_k(ranked, expected, 5) == pytest.approx(0.4)
    assert run_ai_eval.precision_ceiling_at_k(expected, 5) == pytest.approx(0.4)
    assert run_ai_eval.ceiling_normalized_precision_at_k(
        ranked, expected, 5) == pytest.approx(1.0)
    # Half the attainable relevant recipes found -> 0.5.
    assert run_ai_eval.ceiling_normalized_precision_at_k(
        ["a", "x", "y", "z", "w"], expected, 5) == pytest.approx(0.5)
    # >= k labels: ceiling is 1.0, normalized equals raw.
    many = {f"r{i}" for i in range(8)}
    assert run_ai_eval.ceiling_normalized_precision_at_k(
        ["r0", "r1", "x", "y", "z"], many, 5) == pytest.approx(0.4)
    assert run_ai_eval.ceiling_normalized_precision_at_k([], set(), 5) == 0.0


def test_expanded_dataset_counts_and_allergen_cases():
    dataset = run_ai_eval.load_dataset()
    assert len(dataset["search_queries"]) == 75
    assert len(dataset["recommendation_cases"]) == 42
    assert len(dataset["similar_cases"]) == 42
    assert len(dataset["ingredient_match_cases"]) == 56
    assert len(dataset["dietary_cases"]) == 18
    ids = {c["id"] for c in dataset["search_queries"]}
    assert {"search-66", "search-75"} <= ids


def test_dietary_and_allergen_safety_full_dataset():
    # Regression: dietary-tag violations were 1/49 in an early run and
    # 0/50 in the expanded-corpus report; the full safety sweep
    # (including conflicting-constraint cases diet-13..18) must keep
    # allergen violations at zero and dietary-tag violations at zero.
    from app.recommender import RecommenderService

    service = RecommenderService(data_path=run_ai_eval.CORPUS_PATH)
    service.load()
    safety = run_ai_eval.evaluate_safety(service, run_ai_eval.load_dataset())
    assert safety["ingredient_failures"] == []
    assert safety["allergen_violations"] == 0
    assert safety["dietary_tag_violations"] == 0


def test_eval_readme_matches_report_dietary_counts():
    # The stale "dietary-tag violations 1/49" line must not return:
    # README and the generated report agree on the current counts.
    import re
    from pathlib import Path

    eval_dir = Path(__file__).resolve().parent.parent / "eval"
    readme = (eval_dir / "README.md").read_text(encoding="utf-8")
    report = (eval_dir / "reports" / "ai_eval_report.md").read_text(
        encoding="utf-8")
    assert "1/49" not in readme
    m = re.search(r"Dietary tag violations[^:]*: (\d+)/(\d+)", report)
    assert m, "report must state dietary tag violations as n/N"
    assert f"dietary-tag violations {m.group(1)}/{m.group(2)}" in readme
