"""Validate the deterministic nutrition estimator against USDA data.

Reference: USDA FoodData Central SR Legacy (April 2018 final
release, CC0 public domain), the ingredient-level dataset behind
most per-100 g nutrition tables. It is NOT in this repo and is not
downloaded by this script (no silent network use in an eval):
download the CSV zip once from
https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip
(SHA-256 b80817294b8850530aaedf2e515c02593b1824f763a0ff356e5c2081643e6fd0
as published for that file), unzip it, and point this script at the
folder containing food.csv / food_nutrient.csv:

    python eval/eval_nutrition_usda.py --usda-dir /path/to/FoodData_Central_sr_legacy_food_csv_2018-04

Without the dataset the script says so and exits 2 -- it never
guesses reference values.

What it measures:
1. Ingredient level: every entry in app.recipe_verifier.
   INGREDIENT_MACROS (and the cooked variants) against the USDA
   food it claims to come from (explicit key -> FDC id map below;
   entries labelled approximations of a close USDA food are scored
   separately from exact entries). Median absolute % error
   [typical relative miss] per nutrient.
2. Coverage on the 82 library source recipes: share of ingredient
   mass (after unit/piece conversion) that matches a table entry
   vs falls through to the generic 50 kcal/100 g default. Recipe
   totals vs the library's stated nutrition are measured in
   eval_recipe_depth.py; those stated values are author estimates,
   and several are inconsistent with their own ingredient amounts
   (see the report), so they are not used as truth here.

Writes reports/nutrition_usda_{results.json,report.md}.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import statistics
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

HERE = Path(__file__).resolve().parent
REPORTS = HERE / "reports"
DOWNLOAD_URL = ("https://fdc.nal.usda.gov/fdc-datasets/"
                "FoodData_Central_sr_legacy_food_csv_2018-04.zip")

# Estimator key -> (FDC id, is_approximation). Approximations are a
# close USDA food standing in for one SR Legacy does not carry
# (e.g. flatbread via pita); they are reported separately so the
# exact-entry error is not diluted or inflated by them. Keys with
# no defensible USDA entry (honey, unsalted butter, generic spice
# blend, star anise) are absent and reported as unmapped.
FDC_MAP: dict[str, tuple[int, bool]] = {
    "water": (173647, False), "ice": (173647, True),
    "salt": (173468, False), "baking soda": (175040, False),
    "baking powder": (172803, False), "vinegar": (173469, False),
    "balsamic vinegar": (172241, False),
    "chicken stock": (172884, False),
    "vegetable stock": (171180, False), "beef stock": (172883, False),
    "stock": (172883, True), "broth": (172883, True),
    "pasta": (168927, False), "spaghetti": (168927, True),
    "rice noodles": (169742, False), "rice vermicelli": (169742, True),
    "noodle": (169731, False), "rice": (169756, False),
    "cooked rice": (168935, True), "flour": (169761, False),
    "whole wheat flour": (168893, False),
    "chickpea flour": (174288, False), "cornmeal": (169697, False),
    "cornstarch": (169698, False), "oats": (172989, False),
    "quinoa": (168874, False), "couscous": (169699, False),
    "bulgur": (170688, False), "bread": (174924, False),
    "pita": (174915, False), "flatbread": (174915, True),
    "tortilla": (175036, False),
    "beans": (173734, False), "kidney beans": (173744, False),
    "butter beans": (174252, False), "black-eyed peas": (173744, True),
    "chickpeas": (173756, False), "lentils": (172420, False),
    "green beans": (169961, False), "bean sprouts": (169957, False),
    "peas": (170419, False),
    "chicken breast": (171052, True), "chicken": (171052, False),
    "ground beef": (171796, False), "beef": (171796, True),
    "ground pork": (167902, False), "pork belly": (167812, False),
    "pork": (167902, True), "lamb": (174370, False),
    "turkey": (171505, False), "salmon": (175167, False),
    "cooked shrimp": (175180, False), "shrimp": (175179, False),
    "tilapia": (175176, False), "fish": (171955, True),
    "ham": (173864, False), "bacon": (167914, False),
    "sausage": (174584, False), "egg": (171287, False),
    "tofu": (172476, False),
    "olive oil": (171413, False), "oil": (171413, True),
    "butter": (173410, False), "peanut butter": (174266, False),
    "tahini": (170189, False), "mayonnaise": (171009, False),
    "mayo": (171009, True), "cheese": (173414, False),
    "parmesan": (173431, False), "mozzarella": (170845, False),
    "feta": (173420, False), "ricotta": (170851, False),
    "goat cheese": (173435, False), "cream cheese": (169081, False),
    "coconut milk": (170173, False), "coconut cream": (170580, False),
    "almond milk": (174832, False), "milk": (171265, False),
    "cream": (170859, False), "sour cream": (171257, False),
    "greek yogurt": (171304, False), "yogurt": (171284, False),
    "soy sauce": (174277, False), "tamari": (174278, False),
    "fish sauce": (174531, False), "oyster sauce": (174529, False),
    "hoisin": (172886, False), "sriracha": (171186, False),
    "chili sauce": (171595, False), "ketchup": (168556, False),
    "mustard": (172234, False), "tomato paste": (170459, False),
    "canned tomatoes": (170051, False),
    "brown sugar": (168833, False), "sugar": (169655, False),
    "maple syrup": (169661, False), "jam": (169641, False),
    "almonds": (170567, False), "peanuts": (172430, False),
    "sesame seeds": (170150, False), "raisins": (168164, False),
    "dates": (168191, False), "coconut": (170169, False),
    "chocolate": (170272, False), "cocoa": (169593, False),
    "olives": (169094, False),
    "garlic": (169230, False), "onion": (170000, False),
    "shallot": (170499, False), "scallion": (170005, False),
    "green onion": (170005, True), "leek": (169246, False),
    "tomato": (170457, False), "potato": (170026, False),
    "sweet potato": (168482, False), "spinach": (168462, False),
    "kale": (168421, False), "collard greens": (170406, False),
    "carrot": (170393, False), "cabbage": (169975, False),
    "lettuce": (169249, False), "cucumber": (168409, False),
    "bell pepper": (170108, False), "zucchini": (169291, False),
    "eggplant": (169228, False), "celery": (169988, False),
    "broccoli": (170379, False), "cauliflower": (169986, False),
    "mushroom": (169251, False), "ginger": (169231, False),
    "butternut squash": (169295, False), "beetroot": (169145, False),
    "beet": (169145, True), "corn": (169998, False),
    "okra": (169260, False), "cassava": (169985, False),
    "taro": (169308, False), "yam": (170071, False),
    "plantain": (169130, False), "avocado": (171705, False),
    "banana": (173944, False), "apple": (171688, False),
    "mango": (169910, False), "orange": (169097, False),
    "lemon juice": (167747, False), "lime juice": (168156, False),
    "lemon": (167746, False), "lime": (168155, False),
    "chili": (170106, False), "jalapeno": (168576, False),
    "cilantro": (169997, False), "parsley": (170416, False),
    "basil": (172232, False), "mint": (173475, False),
    "dill": (172233, False), "black pepper": (170931, False),
    "cumin": (170923, False), "paprika": (171329, False),
    "turmeric": (172231, False), "cinnamon": (171320, False),
    "chili powder": (171319, False), "curry powder": (170924, False),
    "coriander": (170922, False), "oregano": (171328, False),
    "thyme": (170938, False), "rosemary": (171333, False),
    "bay leaf": (170917, False), "bay leaves": (170917, True),
    "cardamom": (170919, False), "nutmeg": (171326, False),
    "yeast": (175043, False), "wine": (173190, False),
    "beer": (168746, False), "coffee": (171890, False),
    "puff pastry": (172790, False), "tempeh": (174272, False),
    "walnuts": (170187, False), "allspice": (171315, False),
    "dried apricots": (173941, False), "capers": (172238, False),
    "chives": (169994, False), "tamarind": (167763, False),
    "pomegranate": (169134, False), "gruyere": (171242, False),
    "bamboo shoots": (169210, False), "fenugreek": (171324, False),
    "prawns": (175179, True), "macaroni": (168927, True),
    "breadcrumbs": (174924, True), "bok choy": (169975, True),
    "scotch bonnet": (170106, True), "peppercorn": (170931, True),
}

# Cooked-variant key -> FDC id of the cooked/canned entry.
COOKED_FDC_MAP: dict[str, int] = {
    "rice": 168935, "beans": 173735, "kidney beans": 173735,
    "butter beans": 174254, "black-eyed peas": 173735,
    "chickpeas": 173757, "lentils": 172421,
    "rice noodles": 168914, "rice vermicelli": 168914,
}

# USDA nutrient id -> estimator field (amounts are per 100 g;
# sodium in mg, the rest in g except energy in kcal).
NUTRIENTS = {1008: "calories", 1003: "protein", 1005: "carbs",
             1004: "fat", 1079: "fiber", 1093: "sodium"}


def load_usda(usda_dir: Path) -> tuple[dict[int, str], dict[int, dict[str, float]]]:
    foods: dict[int, str] = {}
    with open(usda_dir / "food.csv", newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            foods[int(row["fdc_id"])] = row["description"]
    values: dict[int, dict[str, float]] = {}
    with open(usda_dir / "food_nutrient.csv", newline="",
              encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            field = NUTRIENTS.get(int(row["nutrient_id"]))
            if field and row["amount"]:
                values.setdefault(int(row["fdc_id"]), {})[field] = float(
                    row["amount"])
    return foods, values


def _score(entries: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for field in ("calories", "protein", "carbs", "fat", "fiber", "sodium"):
        errors = [e["errors"][field] for e in entries
                  if e["errors"].get(field) is not None]
        if errors:
            out[field] = {
                "entries": len(errors),
                "median_abs_pct_error": round(statistics.median(errors), 4),
                "mean_abs_pct_error": round(statistics.fmean(errors), 4),
                "within_10pct": round(
                    sum(e <= 0.10 for e in errors) / len(errors), 4),
            }
    return out


def evaluate(usda_dir: Path) -> dict[str, Any]:
    from app.recipe_verifier import (
        _COOKED_VARIANTS, _get_quantity_multiplier, INGREDIENT_MACROS,
        match_ingredient_macros)
    from eval.eval_recipe_depth import load_source_recipes

    foods, values = load_usda(usda_dir)
    entries: list[dict[str, Any]] = []

    def add(key: str, table: dict[str, float], fdc_id: int,
            approx: bool, variant: str) -> None:
        ref = values.get(fdc_id, {})
        errors: dict[str, float | None] = {}
        for field in ("calories", "protein", "carbs", "fat", "fiber",
                      "sodium"):
            if field not in ref:
                errors[field] = None
            elif ref[field] == 0:
                errors[field] = 0.0 if table[field] == 0 else None
            else:
                errors[field] = abs(table[field] - ref[field]) / ref[field]
        entries.append({
            "key": key, "variant": variant, "fdc_id": fdc_id,
            "usda_description": foods.get(fdc_id),
            "approximation": approx, "errors": errors,
        })

    for key, table in INGREDIENT_MACROS.items():
        if key in FDC_MAP:
            fdc_id, approx = FDC_MAP[key]
            add(key, table, fdc_id, approx, "table")
    for key, table in _COOKED_VARIANTS.items():
        add(key, table, COOKED_FDC_MAP[key], key in ("kidney beans",
            "black-eyed peas", "rice"), "cooked")

    exact = [e for e in entries if not e["approximation"]]
    approx = [e for e in entries if e["approximation"]]
    worst = sorted(
        (e for e in exact if e["errors"].get("calories") is not None),
        key=lambda e: -(e["errors"]["calories"] or 0))[:10]

    recipes = load_source_recipes()
    matched_g = unmatched_g = 0.0
    unmatched: dict[str, float] = {}
    for recipe in recipes:
        for ing in recipe["ingredients"]:
            grams = _get_quantity_multiplier(
                ing["quantity"], ing["unit"], ing["name"].lower()) * 100
            if match_ingredient_macros(ing["name"]):
                matched_g += grams
            else:
                unmatched_g += grams
                name = ing["name"].lower()
                unmatched[name] = unmatched.get(name, 0.0) + grams
    total_g = matched_g + unmatched_g
    return {
        "reference": {
            "dataset": "USDA FoodData Central SR Legacy (April 2018)",
            "download_url": DOWNLOAD_URL,
            "foods_in_dataset": len(foods),
            "licence": "CC0 1.0 public domain",
        },
        "table_entries": len(INGREDIENT_MACROS),
        "mapped_exact": len(exact),
        "mapped_approximation": len(approx),
        "unmapped_keys": sorted(set(INGREDIENT_MACROS) - set(FDC_MAP)),
        "exact_entry_errors": _score(exact),
        "approximation_entry_errors": _score(approx),
        "worst_exact_calorie_entries": [
            {"key": e["key"], "variant": e["variant"],
             "fdc_id": e["fdc_id"], "usda": e["usda_description"],
             "calorie_abs_pct_error": round(e["errors"]["calories"], 4)}
            for e in worst],
        "library_coverage": {
            "recipes": len(recipes),
            "matched_mass_share": round(matched_g / total_g, 4),
            "unmatched_mass_share": round(unmatched_g / total_g, 4),
            "top_unmatched": [
                {"name": n, "grams": round(g)}
                for n, g in sorted(unmatched.items(),
                                   key=lambda kv: -kv[1])[:10]],
        },
        "note": "Ingredient-level agreement with USDA per-100 g "
                "values. Recipe totals also depend on piece/cup/spoon "
                "weights and on how much frying oil or marinade is "
                "actually eaten, which no ingredient table settles; "
                "the library's stated nutrition is author-estimated "
                "and is compared separately in eval_recipe_depth.py.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--usda-dir", default=os.environ.get("USDA_FDC_DIR"),
                        help="folder containing USDA food.csv and "
                             "food_nutrient.csv")
    args = parser.parse_args()
    if not args.usda_dir or not (Path(args.usda_dir) / "food.csv").exists():
        print("USDA SR Legacy dataset not found. It is not in this repo; "
              f"download {DOWNLOAD_URL}, unzip it, and re-run with "
              "--usda-dir <folder containing food.csv>. "
              "No reference values were guessed.")
        return 2
    results = evaluate(Path(args.usda_dir))
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "nutrition_usda_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    cov = results["library_coverage"]
    lines = [
        "# Nutrition estimator vs USDA FoodData Central SR Legacy",
        "",
        f"Reference: {results['reference']['dataset']}, "
        f"{results['reference']['foods_in_dataset']} foods, "
        f"{results['reference']['licence']}. "
        f"Download: {DOWNLOAD_URL} (not committed to this repo).",
        "",
        f"Estimator table: {results['table_entries']} entries plus "
        f"cooked variants; {results['mapped_exact']} scored against "
        f"their exact USDA food, {results['mapped_approximation']} "
        f"against a labelled approximation, unmapped: "
        f"{', '.join(results['unmapped_keys']) or 'none'}.",
        "",
        "Median absolute % error [typical relative miss vs USDA "
        "per-100 g values] and share of entries within 10%:",
        "",
        "| Nutrient | Exact entries | Median abs % error | Within 10% |",
        "| --- | ---: | ---: | ---: |",
    ]
    for field, e in results["exact_entry_errors"].items():
        lines.append(f"| {field} | {e['entries']} | "
                     f"{e['median_abs_pct_error']} | {e['within_10pct']} |")
    lines += [
        "",
        f"Library coverage: {cov['matched_mass_share']:.1%} of "
        f"ingredient mass across {cov['recipes']} source recipes "
        f"matches a table entry; {cov['unmatched_mass_share']:.1%} "
        "falls through to the generic default.",
        "",
        results["note"],
        "",
        "Reproduce: download the zip above, unzip, then "
        "`python eval/eval_nutrition_usda.py --usda-dir <folder>` "
        "(from ai-service).",
    ]
    (REPORTS / "nutrition_usda_report.md").write_text(
        "\n".join(lines) + "\n", encoding="utf-8")
    print(f"exact={results['mapped_exact']} "
          f"approx={results['mapped_approximation']} "
          f"unmapped={results['unmapped_keys']}")
    print(results["exact_entry_errors"])
    print(cov)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
