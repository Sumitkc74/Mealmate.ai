"""Repeated-run variability harness (item 11) + failure_reasons
persistence (item 12). No LLM, no network, no quota.

Item 12 background: the Dec 26, 2026 live expanded run passed
47/48 with only gen-05 failing, but the committed summary
(``eval/reports/expanded_eval_live_results.json``) retained only
the pass count and the failed id -- no per-case rows, no raw
response, no failing check. That raw response is unrecoverable and
the exact check remains unknown; it is documented in
``eval/README.md`` and not guessed anywhere. These tests pin the
fix: every failure now records ``failure_reasons`` /
``failed_checks`` per case, aggregated at top level, in the
checkpoint file, and (via the variability harness) with a raw
response excerpt, so a summary-only copy still shows why a case
failed.
"""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from eval.eval_expanded import mock_provider, run, score_case  # noqa: E402
from eval.eval_variability import (  # noqa: E402
    run_variability,
    select_cases,
    summarize,
)

DATASET = (Path(__file__).resolve().parent.parent
           / "eval" / "datasets" / "expanded_eval_cases.json")
CASES = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]
GEN05 = next(c for c in CASES if c["id"] == "gen-05")


def _bad_gen05(case):
    """A gen-05-shaped failure: eggs break its dietary/allergen rules."""
    if case["id"] == "gen-05":
        return ("Ingredients:\n- 200 g rice\n- 2 eggs\n"
                "Instructions:\n1. Cook the rice.\n"
                "2. Scramble the eggs.\n"
                "Nutrition per serving: 450 kcal, protein 15 g, "
                "carbs 60 g, fat 15 g.")
    return mock_provider(case)


# --- item 11: variability statistics -------------------------------------

def test_mock_repeats_have_zero_spread_and_are_labelled_mock():
    results = run_variability(lambda _r: mock_provider, CASES, 3, "mock")
    assert results["status"] == "mock_harness_validation"
    assert "NOT a model-variability result" in results["note"]
    assert results["repeats_completed"] == 3
    assert [r["passed"] for r in results["per_repeat"]] == [48, 48, 48]
    assert results["pass_rate_mean"] == 1.0
    assert results["pass_rate_stdev"] == 0.0
    assert results["pass_rate_range"] == 0.0
    assert results["unanimous_pass"] == 48
    assert results["flipping_cases"] == []
    assert results["failed_check_frequency"] == {}


def test_flaky_provider_flips_are_measured_not_assumed_away():
    # gen-05 fails on repeats 0 and 2, passes on repeat 1.
    def factory(repeat):
        return _bad_gen05 if repeat != 1 else mock_provider

    results = run_variability(factory, CASES, 3, "mock")
    assert [r["passed"] for r in results["per_repeat"]] == [47, 48, 47]
    assert results["pass_rate_min"] == round(47 / 48, 4)
    assert results["pass_rate_max"] == 1.0
    assert results["pass_rate_stdev"] > 0
    assert [f["id"] for f in results["flipping_cases"]] == ["gen-05"]
    flip = results["flipping_cases"][0]
    assert flip["passes"] == 1 and flip["repeats"] == 3
    assert results["unanimous_pass"] == 47
    assert results["unanimous_fail"] == 0
    # The flipping case names the exact check it flips on, counted
    # once per failing repeat.
    assert results["failed_check_frequency"]["dietary_allergen"] == 2
    assert results["per_kind"]["recipe_generation"][
        "flipping_case_ids"] == ["gen-05"]
    # Raw excerpt retained for the failure in each failing repeat.
    for failures in (results["failures_by_repeat"][0],
                     results["failures_by_repeat"][2]):
        assert [f["id"] for f in failures] == ["gen-05"]
        assert "2 eggs" in failures[0]["response_excerpt"]
    assert results["failures_by_repeat"][1] == []


def test_single_repeat_has_no_spread_estimate():
    results = run_variability(lambda _r: mock_provider, CASES, 1, "mock")
    assert results["pass_rate_stdev"] is None  # not 0: unmeasurable
    with pytest.raises(ValueError):
        summarize([], CASES)
    with pytest.raises(ValueError):
        run_variability(lambda _r: mock_provider, CASES, 0, "mock")


def test_select_cases_round_robin_covers_every_kind():
    selected = select_cases(CASES, 12)
    assert len(selected) == 12
    kinds = [c["kind"] for c in selected]
    assert {k: kinds.count(k) for k in set(kinds)} == {
        "chat_grounding": 3, "meal_plan": 3,
        "recipe_generation": 3, "pantry_photo": 3}
    assert select_cases(CASES, None) == CASES


def test_quota_error_mid_run_reports_partial_repeats():
    class QuotaError(Exception):
        pass

    def factory(repeat):
        if repeat == 0:
            return mock_provider

        def boom(case):
            raise QuotaError("429 quota exceeded")
        return boom

    results = run_variability(factory, CASES, 3, "live")
    assert results["status"] == "partial_quota"
    assert results["repeats_completed"] == 1
    assert results["repeats_requested"] == 3
    assert results["pass_rate_stdev"] is None


# --- item 12: failure_reasons recorded and recoverable --------------------

def test_gen05_failure_reasons_survive_summary_only_copy():
    results = run(_bad_gen05, CASES, "mock")
    # Simulate the committed-summary shape that lost gen-05's reason:
    # drop the per-case rows entirely.
    summary_only = {k: v for k, v in results.items() if k != "per_case"}
    assert [f["id"] for f in summary_only["failures"]] == ["gen-05"]
    failure = summary_only["failures"][0]
    assert "dietary_allergen" in failure["failed_checks"]
    assert any(r["check"] == "dietary_allergen" and r["detail"]
               for r in failure["failure_reasons"])
    assert "dietary_allergen" in failure["failure_summary"]


def test_gen05_failure_reasons_persist_in_checkpoint(tmp_path):
    checkpoint = tmp_path / "checkpoint.json"
    run(_bad_gen05, CASES, "mock", checkpoint_path=checkpoint)
    saved = json.loads(checkpoint.read_text(encoding="utf-8"))
    row = next(r for r in saved["per_case"] if r["id"] == "gen-05")
    assert row["passed"] is False
    assert "dietary_allergen" in row["failed_checks"]
    assert row["failure_reasons"]


def test_every_failure_row_has_reasons_and_passes_have_none():
    row = score_case(GEN05, mock_provider(GEN05))
    assert row["passed"] and row["failure_reasons"] == []
    assert row["failed_checks"] == [] and row["failure_summary"] is None
    bad = score_case(GEN05, _bad_gen05(GEN05))
    assert not bad["passed"]
    assert bad["failure_reasons"]
    assert {r["check"] for r in bad["failure_reasons"]} == set(
        bad["failed_checks"])


def test_historical_live_summary_really_lacks_the_reason():
    """Pins the documented gap: the Dec 26 summary has no per-case
    rows or failures, so gen-05's exact check is unrecoverable from
    it. If a future run overwrites this file with full rows, update
    the documentation instead of this assertion silently passing."""
    live = json.loads((
        Path(__file__).resolve().parent.parent / "eval" / "reports"
        / "expanded_eval_live_results.json").read_text(encoding="utf-8"))
    assert live["passed"] == 47
    assert "per_case" not in live and "failures" not in live


def test_mock_report_write_preserves_recorded_live_run(tmp_path):
    # Full-dataset mock re-run must not erase the live summary.
    from eval.eval_variability import _write_report
    (tmp_path / "variability_eval_results.json").write_text(
        json.dumps({"live_run": {"cases_per_repeat": 12}}))
    (tmp_path / "variability_eval_report.md").write_text(
        "# old\n\n## Live run (Dec 27, 2026, owner)\n\n3x12.\n")
    results = run_variability(lambda _r: mock_provider, CASES, 3, "mock")
    assert results["cases_per_repeat"] == 48  # full dataset
    _write_report(results, total_cases=len(CASES), reports=tmp_path)
    saved = json.loads(
        (tmp_path / "variability_eval_results.json").read_text())
    assert saved["live_run"] == {"cases_per_repeat": 12}
    report = (tmp_path / "variability_eval_report.md").read_text()
    assert "## Live run (Dec 27, 2026, owner)" in report
    assert "--repeats 2 --cases 48 --max-calls 96" in report
