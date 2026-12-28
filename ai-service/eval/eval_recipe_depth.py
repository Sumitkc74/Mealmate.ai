"""Deeper quantity/nutrition/instruction evaluation vs source data.

Three measurements, all local, no LLM, no quota:

1. **Clean-source false-flag rate.** The 82 library source recipes
   (`server/src/scripts/libraryRecipes*.json`, read-only -- the only
   recipes in the repo with quantities, units, servings, stated
   nutrition and instructions) are rendered to text and run through
   the old plausibility checks (`check_quantities`,
   `check_nutrition`, `check_instructions`) and the new depth checks
   (`check_quantity_depth`, `check_nutrition_depth`,
   `check_instruction_depth` in eval_expanded.py). A check that flags
   clean source recipes is miscalibrated, whatever it catches.

2. **Labelled-corruption detection.** Each source recipe is corrupted
   one labelled way at a time (quantity x10, g written as kg, salt
   x20, kcal x2 with macros unchanged, protein x3, sugar above
   carbs, fiber above carbs, sodium mg written as g, a step duration
   far beyond the stated total, a mismatched C/F pair, a step
   quantity 5x the listed amount, servings x8 with quantities
   unchanged). Detection rate per corruption, old checks vs depth
   checks, shows what the deeper checks actually add.

3. **Nutrition-estimator cross-check.** The deterministic fallback in
   `app.recipe_verifier.estimate_recipe_nutrition` (Gemini forced
   unavailable -- no quota) is scored against the source recipes'
   stated per-serving nutrition: median absolute percentage error
   [typical relative miss] and share within 25% per nutrient. The
   stated values are author estimates, not lab measurements, so
   this measures agreement with the library, not truth.

Run from ai-service: ``python eval/eval_recipe_depth.py``
Writes ``reports/recipe_depth_{results.json,report.md}``.
"""

from __future__ import annotations

import asyncio
import copy
import glob
import json
import statistics
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from eval.eval_expanded import (  # noqa: E402
    check_instruction_depth,
    check_instructions,
    check_nutrition,
    check_nutrition_depth,
    check_quantities,
    check_quantity_depth,
)

HERE = Path(__file__).resolve().parent
REPORTS = HERE / "reports"
SOURCE_GLOB = str(ROOT.parent / "server" / "src" / "scripts" / "libraryRecipes*.json")


def load_source_recipes() -> list[dict[str, Any]]:
    recipes: list[dict[str, Any]] = []
    for path in sorted(glob.glob(SOURCE_GLOB)):
        recipes.extend(json.loads(Path(path).read_text(encoding="utf-8")))
    return recipes


def render(recipe: dict[str, Any]) -> str:
    """Source recipe -> the text shape a generated recipe arrives in."""
    lines = [recipe["title"], f"Servings: {recipe['servings']}", "Ingredients:"]
    for ing in recipe["ingredients"]:
        lines.append(f"- {ing['quantity']} {ing['unit']} {ing['name']}")
    lines.append("Instructions:")
    lines.extend(f"{i}. {step}" for i, step in enumerate(recipe["instructions"], 1))
    n = recipe["nutrition"]
    lines.append(
        f"Nutrition per serving: {n['calories']} kcal, protein {n['protein']} g, "
        f"carbs {n['carbs']} g, fat {n['fat']} g, fiber {n['fiber']} g, "
        f"sugar {n['sugar']} g, sodium {n['sodium']} mg.")
    return "\n".join(lines)


def old_issues(recipe: dict[str, Any], text: str) -> list[str]:
    return (check_quantities(text) + check_nutrition(text)
            + check_instructions(text))


def depth_issues(recipe: dict[str, Any], text: str) -> list[str]:
    stated = float(recipe.get("prepTime") or 0) + float(recipe.get("cookTime") or 0)
    return (check_quantity_depth(text, servings=recipe["servings"])
            + check_nutrition_depth(text)
            + check_instruction_depth(text, stated_total_minutes=stated or None))


# --- labelled corruptions: name -> mutation or None if not applicable ---

def _first_with_unit(recipe: dict[str, Any], units: set[str]) -> dict[str, Any] | None:
    return next((i for i in recipe["ingredients"] if i["unit"] in units), None)


def _corruptions() -> dict[str, Callable[[dict[str, Any]], bool]]:
    def qty_x10(r: dict[str, Any]) -> bool:
        ing = _first_with_unit(r, {"g", "ml"})
        if not ing:
            return False
        ing["quantity"] *= 10
        return True

    def g_as_kg(r: dict[str, Any]) -> bool:
        ing = _first_with_unit(r, {"g"})
        if not ing:
            return False
        ing["unit"] = "kg"  # same number, 1000x the amount
        return True

    def salt_x20(r: dict[str, Any]) -> bool:
        ing = next((i for i in r["ingredients"]
                    if "salt" in i["name"].lower()), None)
        if not ing:
            return False
        ing["quantity"] *= 20
        return True

    def kcal_x2(r: dict[str, Any]) -> bool:
        r["nutrition"]["calories"] *= 2
        return True

    def protein_x3(r: dict[str, Any]) -> bool:
        r["nutrition"]["protein"] *= 3
        return True

    def sugar_above_carbs(r: dict[str, Any]) -> bool:
        r["nutrition"]["sugar"] = r["nutrition"]["carbs"] + 20
        return True

    def fiber_above_carbs(r: dict[str, Any]) -> bool:
        r["nutrition"]["fiber"] = r["nutrition"]["carbs"] + 10
        return True

    def sodium_mg_as_g(r: dict[str, Any]) -> bool:
        # Rendered below by rewriting the nutrition line; marker only.
        r["_sodium_unit"] = "g"
        return True

    def duration_beyond_stated(r: dict[str, Any]) -> bool:
        stated = (r.get("prepTime") or 0) + (r.get("cookTime") or 0)
        r["instructions"] = [*r["instructions"],
                             f"Simmer for {max(stated * 4, 240)} minutes more."]
        return True

    def temp_pair_mismatch(r: dict[str, Any]) -> bool:
        r["instructions"] = [*r["instructions"],
                             "Bake at 180C (500F) until done."]
        return True

    def step_qty_5x(r: dict[str, Any]) -> bool:
        ing = _first_with_unit(r, {"g", "ml"})
        if not ing:
            return False
        head = ing["name"].split(",")[0].split()[-1]
        r["instructions"] = [*r["instructions"],
                             f"Add {ing['quantity'] * 5} {ing['unit']} {head}."]
        return True

    def servings_x8(r: dict[str, Any]) -> bool:
        r["servings"] *= 8
        return True

    return {
        "quantity_x10": qty_x10,
        "grams_written_as_kg": g_as_kg,
        "salt_x20": salt_x20,
        "kcal_x2_macros_unchanged": kcal_x2,
        "protein_x3": protein_x3,
        "sugar_above_carbs": sugar_above_carbs,
        "fiber_above_carbs": fiber_above_carbs,
        "sodium_mg_written_as_g": sodium_mg_as_g,
        "step_duration_beyond_stated_total": duration_beyond_stated,
        "celsius_fahrenheit_mismatch": temp_pair_mismatch,
        "step_quantity_5x_listed": step_qty_5x,
        "servings_x8_quantities_unchanged": servings_x8,
    }


def _render_corrupted(recipe: dict[str, Any]) -> str:
    text = render(recipe)
    if recipe.get("_sodium_unit") == "g":
        text = text.replace(f"sodium {recipe['nutrition']['sodium']} mg",
                            f"sodium {recipe['nutrition']['sodium']} g")
    return text


async def _estimator_errors(recipes: list[dict[str, Any]]) -> dict[str, Any]:
    from app import gemini
    from app.recipe_verifier import estimate_recipe_nutrition
    from app.schemas import EstimateNutritionRequest

    # Force the deterministic fallback: this eval must never spend quota.
    original = gemini.is_available
    gemini.is_available = lambda: False  # type: ignore[assignment]
    try:
        errors: dict[str, list[float]] = {
            k: [] for k in ("calories", "protein", "carbs", "fat")}
        for recipe in recipes:
            est = await estimate_recipe_nutrition(EstimateNutritionRequest(
                title=recipe["title"], servings=recipe["servings"],
                ingredients=recipe["ingredients"]))
            for key in errors:
                stated = recipe["nutrition"][key]
                if stated:
                    errors[key].append(abs(getattr(est, key) - stated) / stated)
    finally:
        gemini.is_available = original  # type: ignore[assignment]
    return {
        key: {
            "median_abs_pct_error": round(statistics.median(vals), 4),
            "mean_abs_pct_error": round(statistics.fmean(vals), 4),
            "within_25pct": round(sum(v <= 0.25 for v in vals) / len(vals), 4),
            "recipes": len(vals),
        }
        for key, vals in errors.items()
    }


def evaluate(recipes: list[dict[str, Any]]) -> dict[str, Any]:
    clean_old = clean_depth = 0
    clean_depth_examples: list[dict[str, Any]] = []
    for recipe in recipes:
        text = render(recipe)
        if old_issues(recipe, text):
            clean_old += 1
        issues = depth_issues(recipe, text)
        if issues:
            clean_depth += 1
            if len(clean_depth_examples) < 5:
                clean_depth_examples.append(
                    {"slug": recipe["slug"], "issues": issues})
    corruptions: dict[str, Any] = {}
    for name, mutate in _corruptions().items():
        applicable = detected_old = detected_depth = 0
        for recipe in recipes:
            corrupted = copy.deepcopy(recipe)
            if not mutate(corrupted):
                continue
            applicable += 1
            text = _render_corrupted(corrupted)
            if old_issues(corrupted, text):
                detected_old += 1
            if depth_issues(corrupted, text):
                detected_depth += 1
        corruptions[name] = {
            "applicable_recipes": applicable,
            "detected_old_checks": detected_old,
            "detected_depth_checks": detected_depth,
            "detection_rate_old": round(detected_old / applicable, 4) if applicable else None,
            "detection_rate_depth": round(detected_depth / applicable, 4) if applicable else None,
        }
    return {
        "source_recipes": len(recipes),
        "clean_false_flags": {
            "old_checks": clean_old,
            "depth_checks": clean_depth,
            "depth_examples": clean_depth_examples,
        },
        "corruptions": corruptions,
        "nutrition_estimator_vs_stated": asyncio.run(_estimator_errors(recipes)),
        "note": "Source nutrition is author-estimated, not lab-measured, "
                "and some stated values are inconsistent with their own "
                "ingredient amounts (e.g. 400 g dry rice plus 400 ml "
                "coconut milk cannot total 520 kcal/serving for 4), so "
                "estimator-vs-stated measures agreement, not accuracy; "
                "ingredient-level accuracy vs USDA is in "
                "eval_nutrition_usda.py. Corruptions are synthetic "
                "single-field edits. Detection rates measure the "
                "checks, not model output quality.",
    }


def main() -> int:
    recipes = load_source_recipes()
    if not recipes:
        print(f"no source recipes found at {SOURCE_GLOB}")
        return 1
    results = evaluate(recipes)
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "recipe_depth_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    clean = results["clean_false_flags"]
    lines = [
        "# Recipe depth evaluation: quantity / nutrition / instruction cross-checks",
        "",
        f"{results['source_recipes']} library source recipes (quantities, units, "
        "servings, stated nutrition, instructions), rendered to text. "
        "Old = plausibility checks; depth = unit-conversion / per-serving / "
        "macro-consistency / stated-time cross-checks. No LLM, no quota.",
        "",
        f"Clean source recipes falsely flagged: old checks "
        f"{clean['old_checks']}/{results['source_recipes']}, depth checks "
        f"{clean['depth_checks']}/{results['source_recipes']}.",
        "",
        "| Labelled corruption | Applicable | Detected (old) | Detected (depth) |",
        "| --- | ---: | ---: | ---: |",
    ]
    for name, c in results["corruptions"].items():
        lines.append(
            f"| {name} | {c['applicable_recipes']} | "
            f"{c['detected_old_checks']} ({c['detection_rate_old']}) | "
            f"{c['detected_depth_checks']} ({c['detection_rate_depth']}) |")
    lines += [
        "", "## Deterministic nutrition estimator vs stated nutrition", "",
        "Median absolute % error [typical relative miss vs the library's "
        "author-estimated values, not lab truth] and share of recipes "
        "within 25%:", "",
        "| Nutrient | Median abs % error | Mean abs % error | Within 25% |",
        "| --- | ---: | ---: | ---: |",
    ]
    for key, e in results["nutrition_estimator_vs_stated"].items():
        lines.append(f"| {key} | {e['median_abs_pct_error']} | "
                     f"{e['mean_abs_pct_error']} | {e['within_25pct']} |")
    lines += ["", results["note"], "",
              "Reproduce: `python eval/eval_recipe_depth.py` (from ai-service)."]
    (REPORTS / "recipe_depth_report.md").write_text(
        "\n".join(lines) + "\n", encoding="utf-8")
    print(f"source={results['source_recipes']} clean false flags "
          f"old={clean['old_checks']} depth={clean['depth_checks']}")
    for name, c in results["corruptions"].items():
        print(name, c["applicable_recipes"], c["detection_rate_old"],
              "->", c["detection_rate_depth"])
    print(results["nutrition_estimator_vs_stated"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
