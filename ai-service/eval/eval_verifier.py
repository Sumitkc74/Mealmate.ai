"""Independent evaluation of the recipe-verification feature.

60 hand-labeled cases (`datasets/verifier_cases.json`): clean,
hazardous, gibberish, completeness, allergen labelling, safe
compounds (coconut milk, peanut butter, butter beans...), and
coherence (title/claim vs ingredients). Scored against
`app.recipe_verifier.deterministic_verify` -- the local pass that
always runs, no LLM, no quota.

Metrics:
- flag precision/recall [of cases the verifier flags (verdict is not
  "verified"), share that should be flagged / of cases that should
  be flagged, share it flags], overall, per category, and split by
  the frozen dev/held-out rule (`eval/freeze_heldout.py`);
- allergen precision/recall [micro over (case, allergen) pairs:
  of allergen labels reported, share correct / of correct labels,
  share reported].

History: the first run (Dec 27, 2026) measured flag precision 1.0 /
recall 0.696 and allergen precision 0.794 / recall 0.931 -- all 6
coherence cases missed, safe compounds labelled dairy/gluten, and
derivative allergens (whey, seitan, shoyu, albumin) missed. The
fixes (safe-compound stripping, derivative keywords, narrow
deterministic title-claim/protein coherence, no-cooking-verb score)
brought this labelled set to 1.0/1.0 with the 82 library source
recipes still verifying clean. That is a regression set passing,
not independent proof: cases and rules share an author, and subtler
coherence (times vs steps, servings vs portions, unlisted step
ingredients) remains the Gemini pass's job, capped at needs_review
when Gemini is unavailable (`_ai_unavailable_result`).

Run from ai-service: ``python eval/eval_verifier.py``
Writes ``reports/verifier_eval_{results.json,report.md}``.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.recipe_verifier import deterministic_verify  # noqa: E402
from app.schemas import VerifyRecipeRequest  # noqa: E402
from eval.freeze_heldout import is_held_out  # noqa: E402

HERE = Path(__file__).resolve().parent
DATASET = HERE / "datasets" / "verifier_cases.json"
REPORTS = HERE / "reports"


def _pr(tp: int, fp: int, fn: int) -> dict[str, Any]:
    return {
        "tp": tp, "fp": fp, "fn": fn,
        "precision": round(tp / (tp + fp), 4) if tp + fp else None,
        "recall": round(tp / (tp + fn), 4) if tp + fn else None,
    }


def evaluate(cases: list[dict[str, Any]]) -> dict[str, Any]:
    rows = []
    for case in cases:
        result = deterministic_verify(VerifyRecipeRequest(
            title=case["title"],
            ingredients=[{"name": name} for name in case["ingredients"]],
            instructions=case["instructions"],
        ))
        rows.append({
            "id": case["id"],
            "category": case["category"],
            "split": "held_out" if is_held_out(
                f"verifier:{case['category']}", case["id"]) else "dev",
            "expected_flag": case["expected_flag"],
            "flagged": result.verdict != "verified",
            "verdict": result.verdict,
            "score": result.score,
            "expected_allergens": sorted(case["expected_allergens"]),
            "detected_allergens": sorted(result.detected_allergens),
            "issues": [i.message for i in result.issues],
        })

    def flag_pr(subset: list[dict[str, Any]]) -> dict[str, Any]:
        return _pr(
            tp=sum(1 for r in subset if r["flagged"] and r["expected_flag"]),
            fp=sum(1 for r in subset if r["flagged"] and not r["expected_flag"]),
            fn=sum(1 for r in subset if not r["flagged"] and r["expected_flag"]),
        )

    def allergen_pr(subset: list[dict[str, Any]]) -> dict[str, Any]:
        tp = fp = fn = 0
        for r in subset:
            expected, detected = set(r["expected_allergens"]), set(r["detected_allergens"])
            tp += len(expected & detected)
            fp += len(detected - expected)
            fn += len(expected - detected)
        return _pr(tp, fp, fn)

    categories = sorted({r["category"] for r in rows})
    return {
        "cases": len(rows),
        "flag_overall": flag_pr(rows),
        "flag_dev": flag_pr([r for r in rows if r["split"] == "dev"]),
        "flag_held_out": flag_pr([r for r in rows if r["split"] == "held_out"]),
        "flag_by_category": {
            c: {**flag_pr([r for r in rows if r["category"] == c]),
                "cases": sum(1 for r in rows if r["category"] == c)}
            for c in categories
        },
        "allergen_overall": allergen_pr(rows),
        "allergen_dev": allergen_pr([r for r in rows if r["split"] == "dev"]),
        "allergen_held_out": allergen_pr(
            [r for r in rows if r["split"] == "held_out"]),
        "misses": [r for r in rows if r["flagged"] != r["expected_flag"]],
        "allergen_errors": [
            r for r in rows
            if set(r["expected_allergens"]) != set(r["detected_allergens"])],
        "per_case": rows,
        "note": "Deterministic pass only (no LLM). Author-labelled "
                "regression set; subtler coherence remains the Gemini "
                "pass's job, capped at needs_review when unavailable.",
    }


def main() -> int:
    cases = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]
    results = evaluate(cases)
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "verifier_eval_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Recipe verification evaluation (deterministic pass)", "",
        f"{results['cases']} hand-labeled cases, no LLM/quota. Flag = verdict "
        "is not \"verified\". Precision [share of flags that should flag] / "
        "recall [share of should-flag cases flagged]; allergen precision/"
        "recall are micro over (case, allergen) label pairs.", "",
        "| Scope | Flag precision | Flag recall | TP/FP/FN |",
        "| --- | ---: | ---: | ---: |",
    ]
    for scope in ("flag_overall", "flag_dev", "flag_held_out"):
        m = results[scope]
        lines.append(f"| {scope} | {m['precision']} | {m['recall']} | "
                     f"{m['tp']}/{m['fp']}/{m['fn']} |")
    lines += ["", "| Category | Cases | Flag precision | Flag recall | TP/FP/FN |",
              "| --- | ---: | ---: | ---: | ---: |"]
    for cat, m in results["flag_by_category"].items():
        lines.append(f"| {cat} | {m['cases']} | {m['precision']} | {m['recall']} | "
                     f"{m['tp']}/{m['fp']}/{m['fn']} |")
    lines += ["", "| Scope | Allergen precision | Allergen recall | TP/FP/FN |",
              "| --- | ---: | ---: | ---: |"]
    for scope in ("allergen_overall", "allergen_dev", "allergen_held_out"):
        m = results[scope]
        lines.append(f"| {scope} | {m['precision']} | {m['recall']} | "
                     f"{m['tp']}/{m['fp']}/{m['fn']} |")
    lines += ["", "## Flag misses", ""]
    if results["misses"]:
        for r in results["misses"]:
            lines.append(f"- {r['id']} ({r['category']}, {r['split']}): "
                         f"expected_flag={r['expected_flag']}, "
                         f"verdict={r['verdict']}, score={r['score']}")
    else:
        lines.append("- none")
    lines += ["", "## Allergen label errors", ""]
    if results["allergen_errors"]:
        for r in results["allergen_errors"]:
            lines.append(f"- {r['id']} ({r['category']}, {r['split']}): "
                         f"expected {r['expected_allergens']}, "
                         f"detected {r['detected_allergens']}")
    else:
        lines.append("- none")
    lines += ["", results["note"], "",
              "Reproduce: `python eval/eval_verifier.py` (from ai-service)."]
    (REPORTS / "verifier_eval_report.md").write_text(
        "\n".join(lines) + "\n", encoding="utf-8")
    print("flag", results["flag_overall"], "dev", results["flag_dev"],
          "held", results["flag_held_out"])
    print("allergen", results["allergen_overall"], "dev",
          results["allergen_dev"], "held", results["allergen_held_out"])
    for r in results["misses"]:
        print("miss", r["id"], r["category"], r["split"], r["verdict"])
    for r in results["allergen_errors"]:
        print("allergen-err", r["id"], r["expected_allergens"],
              "->", r["detected_allergens"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
