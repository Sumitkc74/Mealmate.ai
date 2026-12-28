"""Repeated-run variability for the expanded AI evaluation (item 11).

Every live number so far (e.g. 47/48 on Dec 26, 2026) is a single
run: it cannot distinguish a stable pass rate from a lucky draw, and
a case that flips between runs is invisible. This harness repeats
the same expanded-eval cases (``eval/eval_expanded.py``, same scorer,
same prompts) N times and reports the spread instead of one number:

- per-repeat passed/total and pass rate;
- mean, sample standard deviation (None for a single repeat -- a
  spread cannot be estimated from one run, which is the point),
  min/max/range of the pass rate across repeats;
- per-case pass rate across repeats, split into unanimous-pass,
  unanimous-fail, and flipping cases (the unstable ones);
- per-kind mean pass rate across repeats;
- failed-check frequency across repeats, from the per-case
  ``failure_reasons`` (item 12), so a flipping case names the exact
  check it flips on; each failure also keeps a truncated raw
  response excerpt, so a future failure is recoverable -- unlike
  the Dec 26 gen-05 failure, whose raw response and exact failing
  check were not retained in the committed summary and remain
  unknown (not guessed here).

DEFAULT IS MOCK: the deterministic template provider, so repeats are
identical and the spread is zero by construction -- a mock run
validates the statistics only and is NOT a model-variability
result. Tests drive it with a deliberately flaky stub provider to
prove flips and spread are measured, not assumed away.

LIVE IS OWNER-GATED AND CAPPED ON TOTAL CALLS: ``--live
--confirm-quota`` plus ``GEMINI_API_KEY`` in the environment (never
on the command line). Total generations = repeats x cases, refused
(not silently truncated) when that exceeds ``--max-calls`` (default
36, hard cap 96). The default live shape is 3 repeats x 12 cases
(3 per kind, round-robin) = 36 calls, paced 5 s apart like the
expanded harness. The live provider runs at temperature 0 (see
``eval_expanded.live_provider``), so this measures residual
run-to-run nondeterminism at temperature 0, not sampling-temperature
variability. A quota error mid-run writes the completed repeats as
a partial result and exits 3; there is no checkpoint/resume here --
re-running repeats would mix runs, so a partial is reported as
partial. Check logs for secondary-provider failover before calling
a live run a pure Gemini measurement.

Run from ai-service:
``python eval/eval_variability.py``                     (mock, no key)
``python eval/eval_variability.py --live --confirm-quota``  (owner only)
Writes ``reports/variability_eval_{results.json,report.md}``.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from eval.eval_expanded import (  # noqa: E402
    is_quota_error,
    live_provider,
    mock_provider,
    run,
)

HERE = Path(__file__).resolve().parent
DATASET = HERE / "datasets" / "expanded_eval_cases.json"
REPORTS = HERE / "reports"
HARD_CAP = 96
DEFAULT_MAX_CALLS = 36
DEFAULT_REPEATS = 3
DEFAULT_LIVE_CASES = 12
EXCERPT_CHARS = 2000


def select_cases(cases: list[dict[str, Any]],
                 limit: int | None) -> list[dict[str, Any]]:
    """Round-robin across kinds so a capped live subset covers every
    kind (3 per kind at the default 12) instead of one kind only."""
    if limit is None or limit >= len(cases):
        return list(cases)
    by_kind: dict[str, list[dict[str, Any]]] = {}
    for case in cases:
        by_kind.setdefault(case["kind"], []).append(case)
    selected: list[dict[str, Any]] = []
    queues = list(by_kind.values())
    while len(selected) < limit and any(queues):
        for queue in queues:
            if queue and len(selected) < limit:
                selected.append(queue.pop(0))
    return selected


def summarize(repeat_results: list[dict[str, Any]],
              cases: list[dict[str, Any]]) -> dict[str, Any]:
    """Pure variability statistics over completed repeat runs.

    Each entry is an ``eval_expanded.run`` result dict. Kept pure
    (no provider, no I/O) so tests can feed hand-built repeats.
    """
    if not repeat_results:
        raise ValueError("at least one repeat is required")
    repeats = len(repeat_results)
    per_repeat = [{
        "repeat": i + 1,
        "passed": r["passed"],
        "cases": r["cases"],
        "pass_rate": round(r["passed"] / r["cases"], 4) if r["cases"] else None,
        "failed_case_ids": [f["id"] for f in r.get("failures", [])],
    } for i, r in enumerate(repeat_results)]
    rates = [r["pass_rate"] for r in per_repeat if r["pass_rate"] is not None]

    passes: Counter[str] = Counter()
    check_failures: Counter[str] = Counter()
    for result in repeat_results:
        for row in result["per_case"]:
            if row["passed"]:
                passes[row["id"]] += 1
            for reason in row.get("failure_reasons", []):
                check_failures[reason["check"]] += 1
    per_case = [{
        "id": c["id"],
        "kind": c["kind"],
        "passes": passes.get(c["id"], 0),
        "repeats": repeats,
        "pass_rate": round(passes.get(c["id"], 0) / repeats, 4),
    } for c in cases]
    flipping = [r for r in per_case if 0 < r["passes"] < repeats]

    kinds = sorted({c["kind"] for c in cases})
    per_kind = {}
    for kind in kinds:
        rows = [r for r in per_case if r["kind"] == kind]
        per_kind[kind] = {
            "cases": len(rows),
            "mean_pass_rate": round(
                statistics.fmean(r["pass_rate"] for r in rows), 4),
            "flipping_case_ids": [r["id"] for r in rows
                                  if 0 < r["passes"] < repeats],
        }
    return {
        "repeats_completed": repeats,
        "cases_per_repeat": len(cases),
        "per_repeat": per_repeat,
        "pass_rate_mean": round(statistics.fmean(rates), 4) if rates else None,
        # Sample stdev; None (not 0) for one repeat: no spread estimate.
        "pass_rate_stdev": (round(statistics.stdev(rates), 4)
                            if len(rates) > 1 else None),
        "pass_rate_min": min(rates) if rates else None,
        "pass_rate_max": max(rates) if rates else None,
        "pass_rate_range": (round(max(rates) - min(rates), 4)
                            if rates else None),
        "unanimous_pass": sum(1 for r in per_case if r["passes"] == repeats),
        "unanimous_fail": sum(1 for r in per_case if r["passes"] == 0),
        "flipping_cases": flipping,
        "per_kind": per_kind,
        "failed_check_frequency": dict(check_failures.most_common()),
        "per_case": per_case,
    }


def run_variability(provider_factory: Callable[[int], Callable[[dict[str, Any]], str]],
                    cases: list[dict[str, Any]], repeats: int, mode: str,
                    delay_seconds: float = 0.0) -> dict[str, Any]:
    """Run ``repeats`` full passes and summarize the spread.

    ``provider_factory(repeat_index)`` returns the per-case provider
    for that repeat, so tests can script a flaky provider and live
    mode can hand back the same live provider each time. Raw
    response excerpts are captured for failed cases only.
    """
    if repeats < 1:
        raise ValueError("repeats must be at least 1")
    repeat_results: list[dict[str, Any]] = []
    status = ("mock_harness_validation" if mode == "mock" else "measured_live")
    for repeat in range(repeats):
        provider = provider_factory(repeat)
        captured: dict[str, str] = {}

        def capturing(case: dict[str, Any],
                      _provider: Callable[[dict[str, Any]], str] = provider,
                      _captured: dict[str, str] = captured) -> str:
            text = _provider(case)
            _captured[case["id"]] = text
            return text

        try:
            result = run(capturing, cases, mode,
                         delay_seconds=delay_seconds)
        except Exception as exc:
            if not is_quota_error(exc) or not repeat_results:
                raise
            status = "partial_quota"
            break
        # Attach the raw excerpt to each failure so the exact
        # response behind a failure_reason stays recoverable.
        for failure in result.get("failures", []):
            failure["response_excerpt"] = captured.get(
                failure["id"], "")[:EXCERPT_CHARS]
        repeat_results.append(result)

    summary = summarize(repeat_results, cases)
    return {
        "mode": mode,
        "status": status,
        "note": ("Deterministic mock provider: repeats are identical by "
                 "construction, so zero spread validates the statistics "
                 "only and is NOT a model-variability result."
                 if mode == "mock" else
                 "Live repeats at temperature 0 (residual nondeterminism, "
                 "not sampling variability); check logs for "
                 "secondary-provider failover before quoting."),
        "repeats_requested": repeats,
        "calls_made": summary["repeats_completed"] * len(cases),
        **summary,
        "failures_by_repeat": [r.get("failures", []) for r in repeat_results],
    }


def _prior_live_record(reports: Path) -> tuple[Any, str]:
    """Recorded live-run summary (JSON object + report section).

    A mock re-run must not erase the owner's recorded live result;
    a fresh live run replaces it with its own summary.
    """
    live_run, section = None, ""
    try:
        prior = json.loads(
            (reports / "variability_eval_results.json").read_text(
                encoding="utf-8"))
        live_run = prior.get("live_run")
    except (OSError, ValueError):
        pass
    try:
        text = (reports / "variability_eval_report.md").read_text(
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
            "status": results["status"],
            "repeats_completed": results["repeats_completed"],
            "repeats_requested": results["repeats_requested"],
            "cases_per_repeat": results["cases_per_repeat"],
            "cases_total": total_cases,
            "calls_made": results["calls_made"],
            "pass_rate_mean": results["pass_rate_mean"],
            "pass_rate_stdev": results["pass_rate_stdev"],
            "flipping_cases": len(results["flipping_cases"]),
            "note": ("Owner local live run at temperature 0; "
                     "author-labelled cases, stability signal only. "
                     "Per-case rows owner-local."),
        }
        prior_section = (
            "## Live run\n\n"
            f"status {results['status']}, "
            f"{results['repeats_completed']} of "
            f"{results['repeats_requested']} repeats, "
            f"{results['cases_per_repeat']} cases per repeat "
            f"({results['calls_made']} calls). Pass-rate mean "
            f"{results['pass_rate_mean']} [average share of cases "
            "passing per repeat], sample stdev "
            f"{results['pass_rate_stdev']} [spread across repeats], "
            f"flipping cases {len(results['flipping_cases'])} "
            "[cases passing some repeats and failing others]. "
            "Temperature 0, author-labelled cases, so a stability "
            "signal, not a general pass rate.")
    elif prior_live is not None:
        results["live_run"] = prior_live
    (reports / "variability_eval_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Repeated-run variability (expanded AI evaluation)", "",
        f"Mode: **{results['mode']}** ({results['status']}) — "
        f"{results['note']}", "",
        f"Repeats completed: {results['repeats_completed']} of "
        f"{results['repeats_requested']} requested, "
        f"{results['cases_per_repeat']} cases per repeat "
        f"(of {total_cases} in the dataset), "
        f"{results['calls_made']} provider calls "
        f"({'mock template, no quota' if results['mode'] == 'mock' else 'live generations'}).", "",
        "| Repeat | Passed | Pass rate | Failed cases |",
        "| ---: | ---: | ---: | --- |",
    ]
    for r in results["per_repeat"]:
        lines.append(f"| {r['repeat']} | {r['passed']}/{r['cases']} | "
                     f"{r['pass_rate']} | "
                     f"{', '.join(r['failed_case_ids']) or 'none'} |")
    lines += [
        "",
        f"Pass rate mean [average across repeats]: "
        f"{results['pass_rate_mean']}",
        f"Pass rate sample stdev [spread across repeats; None means a "
        f"single repeat, no spread estimate]: {results['pass_rate_stdev']}",
        f"Pass rate min/max/range: {results['pass_rate_min']} / "
        f"{results['pass_rate_max']} / {results['pass_rate_range']}",
        f"Unanimous pass: {results['unanimous_pass']} cases; unanimous "
        f"fail: {results['unanimous_fail']}; flipping (pass some repeats, "
        f"fail others): {len(results['flipping_cases'])}.", "",
        "## Flipping cases", "",
    ]
    if results["flipping_cases"]:
        for r in results["flipping_cases"]:
            lines.append(f"- `{r['id']}` ({r['kind']}): passed "
                         f"{r['passes']}/{r['repeats']} repeats")
    else:
        lines.append("- none")
    lines += ["", "## Failed-check frequency (across repeats)", ""]
    if results["failed_check_frequency"]:
        for check, count in results["failed_check_frequency"].items():
            lines.append(f"- `{check}`: {count}")
    else:
        lines.append("- none")
    lines += ["", "| Kind | Cases | Mean pass rate | Flipping |",
              "| --- | ---: | ---: | --- |"]
    for kind, k in results["per_kind"].items():
        lines.append(f"| {kind} | {k['cases']} | {k['mean_pass_rate']} | "
                     f"{', '.join(k['flipping_case_ids']) or 'none'} |")
    lines += ["",
              "Single-run live numbers elsewhere (e.g. 47/48) carry no "
              "spread estimate until this harness is run live. Live run "
              "(owner, quota decision required, key in environment only): "
              "`python eval/eval_variability.py --live --confirm-quota` "
              f"(default {DEFAULT_REPEATS} repeats x {DEFAULT_LIVE_CASES} "
              f"cases = {DEFAULT_MAX_CALLS} calls, hard cap {HARD_CAP}). "
              f"Full-dataset live run within the hard cap: "
              f"`--repeats 2 --cases {total_cases} "
              f"--max-calls {HARD_CAP}` (2 x {total_cases} = "
              f"{2 * total_cases} calls; every case covered, spread "
              "from 2 repeats only)."]
    if prior_section:
        lines += ["", prior_section]
    (reports / "variability_eval_report.md").write_text(
        "\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true",
                        help="call Gemini (needs --confirm-quota and "
                             "GEMINI_API_KEY in the environment)")
    parser.add_argument("--confirm-quota", action="store_true",
                        help="explicit acknowledgement that live calls "
                             "spend quota")
    parser.add_argument("--repeats", type=int, default=DEFAULT_REPEATS)
    parser.add_argument("--cases", type=int, default=None,
                        help=f"cases per repeat (live default "
                             f"{DEFAULT_LIVE_CASES}, round-robin across "
                             "kinds; mock default all)")
    parser.add_argument("--max-calls", type=int, default=DEFAULT_MAX_CALLS,
                        help=f"live total-call cap, repeats x cases "
                             f"(default {DEFAULT_MAX_CALLS}, hard cap "
                             f"{HARD_CAP})")
    parser.add_argument("--delay-seconds", type=float, default=None,
                        help="pause between calls (live default 5 = "
                             "12/min; mock default 0)")
    args = parser.parse_args()

    cases = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]
    repeats = max(1, args.repeats)
    if args.live:
        if not args.confirm_quota:
            print("Refusing live run without --confirm-quota (quota decision).")
            return 2
        if not os.environ.get("GEMINI_API_KEY"):
            print("Refusing live run: GEMINI_API_KEY not set. No calls made.")
            return 2
        selected = select_cases(
            cases, DEFAULT_LIVE_CASES if args.cases is None else args.cases)
        cap = max(0, min(args.max_calls, HARD_CAP))
        total = repeats * len(selected)
        if total > cap:
            print(f"Refusing live run: {repeats} repeats x "
                  f"{len(selected)} cases = {total} calls exceeds cap "
                  f"{cap} (hard cap {HARD_CAP}). Lower --repeats/--cases "
                  "or raise --max-calls deliberately; repeats are never "
                  "silently truncated.")
            return 2
        delay = 5.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        print(f"Live run: {repeats} repeats x {len(selected)} cases = "
              f"{total} calls (cap {cap}), {delay:g}s between calls.",
              flush=True)
        results = run_variability(lambda _r: live_provider, selected,
                                  repeats, "live", delay_seconds=delay)
    else:
        selected = select_cases(cases, args.cases)
        delay = 0.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        results = run_variability(lambda _r: mock_provider, selected,
                                  repeats, "mock", delay_seconds=delay)
    _write_report(results, total_cases=len(cases))
    print(f"mode={results['mode']} status={results['status']} "
          f"repeats={results['repeats_completed']}/"
          f"{results['repeats_requested']} "
          f"mean={results['pass_rate_mean']} "
          f"stdev={results['pass_rate_stdev']} "
          f"flipping={len(results['flipping_cases'])} "
          "-> reports/variability_eval_report.md")
    return 3 if results["status"] == "partial_quota" else 0


if __name__ == "__main__":
    raise SystemExit(main())
