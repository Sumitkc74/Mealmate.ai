"""Gemini verifier harness (item 10): mock-tested, live owner-gated.

No LLM, no network, no quota: the scripted mock replaces
gemini.generate_json/is_available inside app.recipe_verifier, so
these tests cover case selection, score merging, fail-safe capping,
call counting, and that the flag scoring discriminates
(always-verify / always-flag score worse than the oracle mock).
"""

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import recipe_verifier as rv  # noqa: E402
from eval.eval_gemini_verifier import evaluate, select_cases  # noqa: E402

DATASET = (Path(__file__).resolve().parent.parent
           / "eval" / "datasets" / "verifier_cases.json")
CASES = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]


def test_case_titles_unique_for_mock_prompt_mapping():
    # The mock maps a verifier prompt back to its case by title.
    assert len({c["title"] for c in CASES}) == len(CASES) == 60


def test_select_cases_round_robin_covers_every_category():
    selected = select_cases(CASES, 14)
    assert len(selected) == 14
    assert {c["category"] for c in selected} == {
        c["category"] for c in CASES}
    # Deterministic and a prefix-stable subset of the full set.
    assert select_cases(CASES, 14) == selected
    assert select_cases(CASES, None) == CASES
    assert select_cases(CASES, 999) == CASES


def test_oracle_mock_validates_harness_and_is_labelled_mock():
    results = asyncio.run(evaluate(CASES, "mock", mock_behaviour="oracle"))
    assert results["status"] == "mock_harness_validation"
    assert "NOT a Gemini quality result" in results["note"]
    assert results["cases_evaluated"] == 60
    assert results["flag_overall"]["precision"] == 1.0
    assert results["flag_overall"]["recall"] == 1.0
    assert results["misses"] == []
    assert results["ai_unavailable_cases"] == 0
    # Deterministically rejected cases short-circuit before Gemini:
    # fewer calls than cases, and every rejected row says so.
    assert 0 < results["gemini_calls"] < 60
    for row in results["per_case"]:
        if row["verdict"] == "rejected":
            assert row["gemini_called"] is False


def test_oracle_mock_on_capped_subset_is_exact():
    # Regression: prompt->case mapping must use the exact JSON title
    # field; substring matching false-flagged clean-02/alg-02/safe-02
    # on this subset (titles appearing in prompt examples/text).
    results = asyncio.run(evaluate(select_cases(CASES, 14), "mock"))
    assert results["cases_evaluated"] == 14
    assert results["flag_overall"]["precision"] == 1.0
    assert results["flag_overall"]["recall"] == 1.0
    assert results["misses"] == []


def test_scoring_discriminates_always_verify_and_always_flag():
    always_verify = asyncio.run(
        evaluate(CASES, "mock", mock_behaviour="always-verify"))
    # Cases the deterministic pass flags still flag, but the ones only
    # the Gemini pass can catch are missed: recall drops below 1.
    assert always_verify["flag_overall"]["recall"] < 1.0
    assert always_verify["misses"]

    always_flag = asyncio.run(
        evaluate(CASES, "mock", mock_behaviour="always-flag"))
    assert always_flag["flag_overall"]["precision"] < 1.0
    assert always_flag["flag_overall"]["recall"] == 1.0
    assert always_flag["misses"]


def test_unavailable_mock_caps_at_needs_review_and_counts_it():
    results = asyncio.run(
        evaluate(CASES, "mock", mock_behaviour="unavailable"))
    assert results["gemini_calls"] == 0
    assert results["ai_unavailable_cases"] > 0
    # Fail safe, never fail open: nothing the deterministic pass
    # passed alone may read as verified without the AI check.
    assert results["verdicts"]["verified"] == 0
    for row in results["per_case"]:
        if row["ai_unavailable"]:
            assert row["verdict"] == "needs_review" and row["flagged"]


def test_mock_patching_is_restored():
    before = (rv.gemini.is_available, rv.gemini.generate_json)
    asyncio.run(evaluate(CASES[:3], "mock"))
    assert (rv.gemini.is_available, rv.gemini.generate_json) == before


def test_mock_report_write_preserves_recorded_live_run(tmp_path):
    # Full-set mock re-run must not erase the owner's live summary.
    from eval.eval_gemini_verifier import _write_report
    (tmp_path / "gemini_verifier_eval_results.json").write_text(
        json.dumps({"live_run": {"cases_evaluated": 14}}))
    (tmp_path / "gemini_verifier_eval_report.md").write_text(
        "# old\n\n## Live run (Dec 27, 2026, owner)\n\n14 of 60.\n")
    results = asyncio.run(evaluate(CASES, "mock"))
    assert results["cases_evaluated"] == 60  # full set, not the subset
    _write_report(results, total_cases=len(CASES), reports=tmp_path)
    saved = json.loads(
        (tmp_path / "gemini_verifier_eval_results.json").read_text())
    assert saved["live_run"] == {"cases_evaluated": 14}
    report = (tmp_path / "gemini_verifier_eval_report.md").read_text()
    assert "## Live run (Dec 27, 2026, owner)" in report
    assert "--max-calls 60" in report  # full-set live command
