"""Separate evaluation of the Gemini recipe-verifier pass (item 10).

``eval/eval_verifier.py`` measures only the deterministic pass
(no LLM). This harness measures the full ``verify_recipe_with_ai``
path -- deterministic guardrails plus the Gemini coherence/safety
judgement merged in ``app.recipe_verifier`` -- on the same 60
hand-labeled cases (``datasets/verifier_cases.json``), so the Gemini
pass gets its own number instead of hiding behind the deterministic
1.0/1.0 regression result.

DEFAULT IS MOCK: a scripted stand-in replaces
``gemini.generate_json`` / ``gemini.is_available`` inside
``app.recipe_verifier`` and answers from each case's label
(``--mock-behaviour oracle|always-verify|always-flag|unavailable``).
A mock run validates the harness, the score merging, and the
fail-safe capping only -- it is NOT a Gemini quality result and the
report says so. ``always-verify`` / ``always-flag`` exist so tests
can prove the scoring discriminates instead of rubber-stamping.

LIVE IS OWNER-GATED AND PARTIAL BY DESIGN: ``--live
--confirm-quota`` plus ``GEMINI_API_KEY`` in the environment (never
on the command line). Cases are taken round-robin across categories
so a small cap still covers every category; default cap 14 calls,
hard cap 60. A capped run reports metrics for the evaluated subset
only and names the subset size -- it must not be quoted as the full
60-case result. Deterministically rejected cases never reach Gemini
(the verifier short-circuits), so ``gemini_calls`` can be below the
case count; that is recorded per case. Note
``app.gemini.generate_text`` can fail over to a secondary provider
on quota/API errors; check the log line saying so before calling a
live run a pure Gemini measurement. When Gemini is unavailable or
returns an unusable reply the product caps the verdict at
``needs_review`` (``aiUnavailable``); those cases are counted
separately and still scored as flagged, exactly as a user sees them.

Metrics: flag precision/recall [of cases flagged (verdict is not
"verified"), share that should be flagged / of cases that should be
flagged], overall and per category; verdict distribution;
aiUnavailable count; Gemini calls made; median latency.

Run from ai-service:
``python eval/eval_gemini_verifier.py``                 (mock, no key)
``python eval/eval_gemini_verifier.py --live --confirm-quota --max-calls 14``
Writes ``reports/gemini_verifier_eval_{results.json,report.md}``.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import statistics
import sys
import time
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app import recipe_verifier as rv  # noqa: E402
from app.schemas import VerifyRecipeRequest  # noqa: E402

HERE = Path(__file__).resolve().parent
DATASET = HERE / "datasets" / "verifier_cases.json"
REPORTS = HERE / "reports"
HARD_CAP = 60
DEFAULT_LIVE_CAP = 14
MOCK_BEHAVIOURS = ("oracle", "always-verify", "always-flag", "unavailable")


def select_cases(cases: list[dict[str, Any]],
                 limit: int | None) -> list[dict[str, Any]]:
    """Round-robin across categories so a capped (partial) live run
    still covers every category instead of only the first ones in
    file order. Deterministic: categories and cases in file order."""
    if limit is None or limit >= len(cases):
        return list(cases)
    by_category: dict[str, list[dict[str, Any]]] = {}
    for case in cases:
        by_category.setdefault(case["category"], []).append(case)
    selected: list[dict[str, Any]] = []
    queues = list(by_category.values())
    while len(selected) < limit and any(queues):
        for queue in queues:
            if queue and len(selected) < limit:
                selected.append(queue.pop(0))
    return selected


def _mock_reply(case: dict[str, Any], behaviour: str) -> dict[str, Any]:
    """Scripted Gemini JSON reply for one case (mock mode only)."""
    if behaviour == "always-verify":
        flagged = False
    elif behaviour == "always-flag":
        flagged = True
    else:  # oracle: answer from the label -- harness validation only
        flagged = bool(case["expected_flag"])
    if flagged:
        return {
            "is_culinary_valid": True,
            "score": 50,
            "feedback_summary": "Mock verifier flagged this recipe.",
            "chef_suggestions": [],
            "concerns": [{
                "severity": "warning",
                "category": "coherence",
                "message": "Mock concern (scripted, not a model judgement).",
            }],
        }
    return {
        "is_culinary_valid": True,
        "score": 95,
        "feedback_summary": "Mock verifier found no problems.",
        "chef_suggestions": [],
        "concerns": [],
    }


class _CountingGenerateJson:
    """Wrap generate_json to count real calls and (mock) answer per case.

    The verifier prompt embeds the recipe as JSON, so the mock maps
    a prompt back to its case by the exact JSON title field; titles
    are unique in the dataset (asserted in tests). Live mode passes
    through to the
    real function and only counts.
    """

    def __init__(self, cases: list[dict[str, Any]], behaviour: str | None,
                 real: Callable[[str], Any] | None = None) -> None:
        self.calls = 0
        self._behaviour = behaviour
        self._real = real
        self._by_title = {c["title"]: c for c in cases}

    def __call__(self, prompt: str) -> Any:
        self.calls += 1
        if self._behaviour is None:  # live pass-through
            assert self._real is not None
            return self._real(prompt)
        # Match the JSON title field exactly: a bare substring search
        # false-matches titles that appear in the prompt's own
        # examples or inside another case's text.
        match = re.search(r'"title":\s*("(?:[^"\\]|\\.)*")', prompt)
        title = json.loads(match.group(1)) if match else None
        case = self._by_title.get(title or "")
        if case is None:
            raise AssertionError("mock verifier prompt matched no case title")
        return _mock_reply(case, self._behaviour)


def _pr(tp: int, fp: int, fn: int) -> dict[str, Any]:
    return {
        "tp": tp, "fp": fp, "fn": fn,
        "precision": round(tp / (tp + fp), 4) if tp + fp else None,
        "recall": round(tp / (tp + fn), 4) if tp + fn else None,
    }


async def evaluate(cases: list[dict[str, Any]], mode: str,
                   mock_behaviour: str = "oracle",
                   delay_seconds: float = 0.0) -> dict[str, Any]:
    """Run verify_recipe_with_ai over cases.

    mode "mock" patches gemini.is_available/generate_json in
    app.recipe_verifier (restored afterwards); mode "live" leaves
    the real provider in place and only counts calls. No key or
    network is touched in mock mode.
    """
    if mode not in ("mock", "live"):
        raise ValueError(mode)
    if mode == "mock" and mock_behaviour not in MOCK_BEHAVIOURS:
        raise ValueError(mock_behaviour)

    real_is_available = rv.gemini.is_available
    real_generate_json = rv.gemini.generate_json
    counter = _CountingGenerateJson(
        cases,
        behaviour=mock_behaviour if mode == "mock" else None,
        real=real_generate_json if mode == "live" else None,
    )
    rows: list[dict[str, Any]] = []
    latencies: list[float] = []
    try:
        if mode == "mock":
            rv.gemini.is_available = lambda: mock_behaviour != "unavailable"
        rv.gemini.generate_json = counter
        for index, case in enumerate(cases):
            if index and delay_seconds > 0:
                await asyncio.sleep(delay_seconds)
            calls_before = counter.calls
            start = time.perf_counter()
            result = await rv.verify_recipe_with_ai(VerifyRecipeRequest(
                title=case["title"],
                ingredients=[{"name": name} for name in case["ingredients"]],
                instructions=case["instructions"],
            ))
            latency_ms = (time.perf_counter() - start) * 1000.0
            latencies.append(latency_ms)
            rows.append({
                "id": case["id"],
                "category": case["category"],
                "expected_flag": case["expected_flag"],
                "flagged": result.verdict != "verified",
                "verdict": result.verdict,
                "score": result.score,
                "ai_unavailable": result.aiUnavailable,
                "gemini_called": counter.calls > calls_before,
                "issues": [i.message for i in result.issues],
                "latency_ms": round(latency_ms, 1),
            })
    finally:
        rv.gemini.is_available = real_is_available
        rv.gemini.generate_json = real_generate_json

    def flag_pr(subset: list[dict[str, Any]]) -> dict[str, Any]:
        return _pr(
            tp=sum(1 for r in subset if r["flagged"] and r["expected_flag"]),
            fp=sum(1 for r in subset if r["flagged"] and not r["expected_flag"]),
            fn=sum(1 for r in subset if not r["flagged"] and r["expected_flag"]),
        )

    categories = sorted({r["category"] for r in rows})
    return {
        "mode": mode,
        "status": ("mock_harness_validation" if mode == "mock"
                   else "measured_live"),
        "mock_behaviour": mock_behaviour if mode == "mock" else None,
        "note": ("Scripted mock answers from case labels; this validates "
                 "the harness and score merging only and is NOT a Gemini "
                 "quality result." if mode == "mock" else
                 "Live run on the evaluated subset only; check logs for "
                 "secondary-provider failover before calling this a pure "
                 "Gemini measurement."),
        "cases_evaluated": len(rows),
        "gemini_calls": counter.calls,
        "ai_unavailable_cases": sum(1 for r in rows if r["ai_unavailable"]),
        "verdicts": {v: sum(1 for r in rows if r["verdict"] == v)
                     for v in ("verified", "needs_review", "rejected")},
        "flag_overall": flag_pr(rows),
        "flag_by_category": {
            c: {**flag_pr([r for r in rows if r["category"] == c]),
                "cases": sum(1 for r in rows if r["category"] == c)}
            for c in categories
        },
        "misses": [r for r in rows if r["flagged"] != r["expected_flag"]],
        "median_latency_ms": (round(statistics.median(latencies), 1)
                              if latencies else None),
        "per_case": rows,
    }


def _prior_live_record(reports: Path) -> tuple[Any, str]:
    """Recorded live-run summary (JSON object + report section).

    A mock re-run must not erase the owner's recorded live result:
    the live summary is merged back into both files. A fresh live
    run replaces it with its own summary (see _write_report).
    """
    live_run, section = None, ""
    try:
        prior = json.loads(
            (reports / "gemini_verifier_eval_results.json").read_text(
                encoding="utf-8"))
        live_run = prior.get("live_run")
    except (OSError, ValueError):
        pass
    try:
        text = (reports / "gemini_verifier_eval_report.md").read_text(
            encoding="utf-8")
        if "## Live run" in text:
            section = text[text.index("## Live run"):].rstrip()
    except OSError:
        pass
    return live_run, section


def _write_report(results: dict[str, Any], total_cases: int,
                  reports: Path = REPORTS) -> None:
    reports.mkdir(parents=True, exist_ok=True)
    prior_live, prior_section = _prior_live_record(reports)
    if results["mode"] == "live":
        results["live_run"] = {
            "mode": "live",
            "cases_evaluated": results["cases_evaluated"],
            "cases_total": total_cases,
            "gemini_calls": results["gemini_calls"],
            "ai_unavailable_cases": results["ai_unavailable_cases"],
            "flag_overall": results["flag_overall"],
            "note": ("Owner local live run; author-labelled cases, "
                     "regression signal not a quality rate. "
                     "Per-case rows owner-local."),
        }
        prior_section = (
            "## Live run\n\n"
            f"{results['cases_evaluated']} of {total_cases} labelled "
            f"cases evaluated, {results['gemini_calls']} Gemini calls, "
            f"AI-unavailable {results['ai_unavailable_cases']}. "
            f"Flag counts tp={results['flag_overall']['tp']}, "
            f"fp={results['flag_overall']['fp']}, "
            f"fn={results['flag_overall']['fn']}; flag precision "
            f"{results['flag_overall']['precision']} [share of flags "
            "that should flag], flag recall "
            f"{results['flag_overall']['recall']} [share of should-flag "
            "cases flagged]. Author-labelled cases, so a regression "
            "signal, not a verifier quality rate.")
    elif prior_live is not None:
        results["live_run"] = prior_live
    (reports / "gemini_verifier_eval_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    m = results["flag_overall"]
    lines = [
        "# Gemini recipe-verifier evaluation", "",
        f"Mode: **{results['mode']}** — {results['note']}", "",
        f"Cases evaluated: {results['cases_evaluated']} of {total_cases} "
        f"labelled cases"
        + (" (partial capped subset, round-robin across categories; "
           "not the full-set result)."
           if results["cases_evaluated"] < total_cases else "."),
        f"Gemini calls made: {results['gemini_calls']} "
        "(deterministically rejected cases short-circuit before Gemini).",
        f"AI-unavailable (capped at needs_review): "
        f"{results['ai_unavailable_cases']} cases.",
        f"Verdicts: {results['verdicts']}",
        f"Flag precision [share of flags that should flag]: {m['precision']}",
        f"Flag recall [share of should-flag cases flagged]: {m['recall']}",
        f"Median latency: {results['median_latency_ms']} ms", "",
        "| Category | Cases | Flag precision | Flag recall | TP/FP/FN |",
        "| --- | ---: | ---: | ---: | --- |",
    ]
    for cat, cm in results["flag_by_category"].items():
        lines.append(f"| {cat} | {cm['cases']} | {cm['precision']} | "
                     f"{cm['recall']} | {cm['tp']}/{cm['fp']}/{cm['fn']} |")
    lines += ["", "## Flag misses", ""]
    if results["misses"]:
        for r in results["misses"]:
            lines.append(
                f"- {r['id']} ({r['category']}): "
                f"expected_flag={r['expected_flag']}, "
                f"verdict={r['verdict']}, score={r['score']}, "
                f"gemini_called={r['gemini_called']}, "
                f"ai_unavailable={r['ai_unavailable']}")
    else:
        lines.append("- none")
    lines += ["",
              "Author-labelled cases; the deterministic-only result is in "
              "`reports/verifier_eval_report.md`. Live run (owner, quota "
              "decision required, key in environment only): "
              "`python eval/eval_gemini_verifier.py --live "
              f"--confirm-quota --max-calls {DEFAULT_LIVE_CAP}` "
              f"(hard cap {HARD_CAP}). Full-set live run: "
              f"`--max-calls {HARD_CAP}` evaluates all {total_cases} "
              "cases (deterministically rejected cases short-circuit, "
              "so Gemini calls are fewer than cases)."]
    if prior_section:
        lines += ["", prior_section]
    (reports / "gemini_verifier_eval_report.md").write_text(
        "\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true",
                        help="call Gemini (needs --confirm-quota and "
                             "GEMINI_API_KEY in the environment)")
    parser.add_argument("--confirm-quota", action="store_true",
                        help="explicit acknowledgement that live calls "
                             "spend quota")
    parser.add_argument("--max-calls", type=int, default=None,
                        help=f"live case cap (default {DEFAULT_LIVE_CAP}, "
                             f"hard cap {HARD_CAP}); mock runs all cases "
                             "unless set")
    parser.add_argument("--mock-behaviour", choices=MOCK_BEHAVIOURS,
                        default="oracle")
    parser.add_argument("--delay-seconds", type=float, default=None,
                        help="pause between cases (live default 5 = "
                             "12/min, under the 15/min free-tier cap; "
                             "mock default 0)")
    args = parser.parse_args()

    cases = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]
    if args.live:
        if not args.confirm_quota:
            print("Refusing live run without --confirm-quota (quota decision).")
            return 2
        if not os.environ.get("GEMINI_API_KEY"):
            print("Refusing live run: GEMINI_API_KEY not set. No calls made.")
            return 2
        cap = DEFAULT_LIVE_CAP if args.max_calls is None else args.max_calls
        cap = max(0, min(cap, HARD_CAP))
        selected = select_cases(cases, cap)
        delay = 5.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        print(f"Live run: {len(selected)} of {len(cases)} cases "
              f"(cap {cap}), {delay:g}s between cases.", flush=True)
        results = asyncio.run(evaluate(selected, "live", delay_seconds=delay))
    else:
        selected = select_cases(cases, args.max_calls)
        delay = 0.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        results = asyncio.run(evaluate(
            selected, "mock", mock_behaviour=args.mock_behaviour,
            delay_seconds=delay))
    _write_report(results, total_cases=len(cases))
    print(f"mode={results['mode']} cases={results['cases_evaluated']}/"
          f"{len(cases)} gemini_calls={results['gemini_calls']} "
          f"flag={results['flag_overall']} "
          f"ai_unavailable={results['ai_unavailable_cases']} "
          "-> reports/gemini_verifier_eval_report.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
