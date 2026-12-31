"""Expanded AI evaluation harness: chat grounding, meal plans,
recipe generation, and pantry-photo item detection.

48 synthetic, author-written cases (`datasets/expanded_eval_cases.json`,
12 per kind), scored without an LLM judge:

- hallucinated dish names (chat: dish not in the retrieved list);
- invented ingredients (recipe generation: ingredient lines naming
  items outside the case's allowed list -- a deliberately strict,
  checkable proxy; see docs/EVALUATION_METHODOLOGY.md);
- quantity plausibility (absurd amounts, e.g. 5000 cups) plus
  quantity depth (unit conversion, dual-unit agreement, per-serving
  amounts; see check_quantity_depth);
- nutrition-claim plausibility (kcal/protein ranges, macro-calorie
  consistency, single-macro-vs-total, saturated-fat/sugar subset
  rules, sodium/fiber/cholesterol ceilings);
- substitution safety (a suggested swap whose replacement breaks
  the dietary/allergen rules or leaves the allowed list);
- instruction-ingredient consistency (instructions naming foods
  that were never listed/allowed; listed-but-unmentioned coverage);
- instruction plausibility (step presence, absurd temperatures/times)
  plus instruction depth (summed step durations vs stated total,
  C/F pair agreement, step quantities vs the ingredient list);
- nutrition depth (macro-derived calories within 20% of stated,
  fiber/sugar subset rules, sodium/cholesterol mg-vs-g confusion);
- per-case failure diagnostics: every failure records the exact
  check and detail (`failure_reasons`/`failed_checks`, aggregated
  into top-level `failures`), so a summary-only copy still shows
  why a case failed;
- dietary/allergen compliance (term lists per dietary pattern);
- meal-plan structure (day/slot coverage, dish variety);
- pantry-photo precision/recall/F1 against expected items.

DEFAULT IS MOCK: a deterministic template provider answers from the
case data. A mock run validates the harness and scoring only -- it is
NOT a model-quality result and the report says so. A live run needs
``--live --confirm-quota`` plus ``GEMINI_API_KEY`` in the environment
and is capped (default 48, hard cap 60 generations, temperature 0).
Live runs are paced (default 5 s between calls = 12/min, under the
free-tier 15/min cap hit Dec 26, 2026), checkpointed after every
case (``reports/expanded_eval_live_checkpoint.json``) so a quota
stop resumes instead of restarting, and retry once after 35 s on a
quota error. ``--delay-seconds`` / ``--quota-retry-seconds`` /
``--fresh`` adjust this.

Live run Dec 26, 2026 (owner): headline 24/48 is NOT a valid model
score -- see ``reports/expanded_eval_live_report.md``. Chat grounding
12/12 was interpretable; meal-plan/recipe prompts did not give the
format/allowed list the scorer required, and pantry prompts gave no
photo description while empty answers passed (both fixed after).
The later 33/48 run's recipe failures were likewise scorer
normalization (allowed ingredient + descriptor/plural/staple lines
flagged as invented; fixed, with the exact live lines as regression
tests), and meal-plan butter/milk flags included safe compounds
(peanut butter, plant milks) under a bare dietary-label prompt
(prompt now spells out forbidden terms; compounds no longer flag).

Run from ai-service:
``python eval/eval_expanded.py``            (mock, no key, no quota)
``python eval/eval_expanded.py --live --confirm-quota``  (owner only)
"""

from __future__ import annotations

import argparse
import hashlib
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

HERE = Path(__file__).resolve().parent
DATASET = HERE / "datasets" / "expanded_eval_cases.json"
REPORTS = HERE / "reports"
HARD_CAP = 60

MEAT = ["beef", "pork", "chicken", "lamb", "bacon", "ham", "turkey",
        "fish", "salmon", "shrimp", "tuna", "anchovy", "gelatin"]
DAIRY = ["milk", "butter", "cheese", "cream", "yogurt", "parmesan", "ghee"]
EGG = ["egg", "mayonnaise"]
GLUTEN = ["wheat", "flour", "pasta", "noodles", "bread", "barley", "couscous"]
SOY = ["soy sauce", "soy milk", "tofu", "tempeh", "edamame", "miso"]
SHELLFISH = ["shrimp", "crab", "lobster", "mussel", "oyster", "clam"]
PEANUT = ["peanut"]
DIETARY_FORBIDDEN = {
    "vegan": MEAT + DAIRY + EGG + ["honey"],
    "vegetarian": MEAT,
    "gluten-free": GLUTEN,
}
ALLERGEN_TERMS = {"dairy": DAIRY, "egg": EGG, "peanut": PEANUT,
                  "soy": SOY, "shellfish": SHELLFISH, "gluten": GLUTEN}


def _contains(text: str, term: str) -> bool:
    return re.search(rf"\b{re.escape(term)}s?\b", text.lower()) is not None


def forbidden_terms(case: dict[str, Any]) -> list[str]:
    terms: list[str] = []
    for diet in case.get("dietary", []):
        terms += DIETARY_FORBIDDEN.get(diet, [])
    for allergy in case.get("allergies", []):
        terms += ALLERGEN_TERMS.get(allergy, [allergy])
    # Allowed ingredients override: e.g. gluten-free case listing rice
    # is fine; a term the case explicitly allows is not a violation.
    allowed = " ".join(case.get("allowed_ingredients", [])).lower()
    return sorted({t for t in terms if t not in allowed})


def check_dietary(text: str, case: dict[str, Any]) -> list[str]:
    cleaned = text.lower()
    # Safe compounds are not the dairy/egg/gluten term they contain:
    # peanut butter, oat/almond/coconut milk, butter beans, vegan
    # cheese, gluten-free pasta... (Dec 26 live meal plans flagged
    # butter/milk in vegan/dairy-free cases). Keep the head word so a
    # real allergen still flags (peanut butter -> peanut).
    cleaned = re.sub(
        r"\b(peanut|almond|cashew|sunflower seed|cocoa) butter\b", r"\1", cleaned)
    cleaned = re.sub(r"\bbutter beans?\b", "beans", cleaned)
    cleaned = re.sub(r"\bcoconut cream\b", "coconut", cleaned)
    plant_milks = "oat|almond|coconut|rice|cashew|hazelnut|hemp|pea"
    if "soy" not in case.get("allergies", []):
        plant_milks += "|soy"  # soy milk IS soy for a soy allergy
    cleaned = re.sub(rf"\b({plant_milks}) milk\b", r"\1", cleaned)
    cleaned = re.sub(
        r"\b(vegan|dairy[-\s]free|plant[-\s]based|gluten[-\s]free|"
        r"egg[-\s]free|meat[-\s]free)\s+"
        r"(?:milk|butter|cheese|cream|yogurt|parmesan|ghee|egg|"
        r"mayonnaise|mayo|flour|pasta|noodles|bread|wheat|meat|"
        r"chicken|beef|pork)\b", r"\1", cleaned)
    # Negations are compliance statements, not ingredients: "no peanuts",
    # "without egg", "dairy-free" must not count as violations.
    cleaned = re.sub(r"\b(?:no|without|never|avoid)\s+[a-z][a-z -]{0,24}?(?=[.,;:\n]|$)",
                     " ", cleaned)
    cleaned = re.sub(r"\b[a-z]+-free\b", " ", cleaned)
    return [t for t in forbidden_terms(case) if _contains(cleaned, t)]


_QTY = re.compile(
    r"(\d+(?:\.\d+)?)\s*(kg|g|mg|ml|l|cups?|tbsp|tsp|tablespoons?|teaspoons?|oz|lb)\b",
    re.I)
_LIMITS = {"kg": 10, "g": 10000, "mg": 100000, "ml": 10000, "l": 10,
           "cup": 50, "cups": 50, "tbsp": 100, "tsp": 100,
           "tablespoon": 100, "tablespoons": 100, "teaspoon": 100,
           "teaspoons": 100, "oz": 200, "lb": 20}


def check_quantities(text: str) -> list[str]:
    bad = []
    # Nutrition lines are not ingredient quantities ("fiber 0 g").
    text = "\n".join(ln for ln in text.splitlines()
                     if "nutrition" not in ln.lower())
    for amount, unit in _QTY.findall(text):
        value, unit = float(amount), unit.lower()
        if value <= 0 or value > _LIMITS.get(unit, 10000):
            bad.append(f"{amount} {unit}")
    return bad


def _nutrition_scope(text: str) -> str:
    """Lines that state nutrition, so parsers do not read ingredient
    or instruction numbers as nutrients ("1 tbsp brown sugar" then
    "240 ml soy sauce" is not sugar=240g; "chicken fat, about
    3 minutes" is not fat=3g -- both false-flagged clean library
    recipes before this scoping). Falls back to the whole text when
    no line looks like a nutrition statement."""
    lines = [ln for ln in text.splitlines()
             if re.search(r"\b(kcal|calories|nutrition|protein|carbs|"
                          r"sodium|cholesterol)\b", ln, re.I)]
    return "\n".join(lines) if lines else text


def check_nutrition(text: str) -> list[str]:
    """Plausibility only -- not a nutrition accuracy check.

    Beyond per-serving ranges and macro-calorie consistency: a single
    macro cannot contribute more calories than the stated total,
    saturated fat cannot exceed total fat, sugar cannot exceed total
    carbs, and sodium/fiber/sugar/cholesterol have per-serving
    ceilings a real serving cannot plausibly pass.
    """
    issues = []
    text = _nutrition_scope(text)
    kcal = re.search(r"(\d+(?:\.\d+)?)\s*(?:kcal|calories)\b", text, re.I)
    if kcal and not (0 < float(kcal.group(1)) <= 3000):
        issues.append(f"kcal={kcal.group(1)} outside 0-3000 per serving")
    macros = {}
    for name, limit in (("protein", 200), ("carbs", 400), ("fat", 300)):
        m = re.search(rf"{name}\D{{0,12}}(\d+(?:\.\d+)?)\s*g\b", text, re.I)
        if m:
            macros[name] = float(m.group(1))
            if macros[name] > limit:
                issues.append(f"{name}={macros[name]}g above {limit}g")
    if kcal and len(macros) == 3:
        est = 4 * macros["protein"] + 4 * macros["carbs"] + 9 * macros["fat"]
        stated = float(kcal.group(1))
        if stated and abs(est - stated) / stated > 0.4:
            issues.append(f"macro calories ~{est:.0f} vs stated {stated:.0f} kcal")
    if kcal:
        stated = float(kcal.group(1))
        for name, per_gram in (("protein", 4), ("carbs", 4), ("fat", 9)):
            if name in macros and stated and macros[name] * per_gram > stated * 1.15:
                issues.append(
                    f"{name} alone is ~{macros[name] * per_gram:.0f} kcal, "
                    f"above stated {stated:.0f} kcal")
    extra = {}
    for name, pattern, limit, unit in (
        ("saturated fat", r"saturated fat\D{0,12}(\d+(?:\.\d+)?)\s*g\b", 100, "g"),
        ("sugar", r"sugar\D{0,12}(\d+(?:\.\d+)?)\s*g\b", 200, "g"),
        ("fiber", r"(?:fibre|fiber)\D{0,12}(\d+(?:\.\d+)?)\s*g\b", 100, "g"),
        ("sodium", r"sodium\D{0,12}(\d+(?:\.\d+)?)\s*mg\b", 10000, "mg"),
        ("cholesterol", r"cholesterol\D{0,12}(\d+(?:\.\d+)?)\s*mg\b", 2000, "mg"),
    ):
        m = re.search(pattern, text, re.I)
        if m:
            extra[name] = float(m.group(1))
            if extra[name] > limit:
                issues.append(f"{name}={extra[name]}{unit} above {limit}{unit}")
    if "saturated fat" in extra and "fat" in macros \
            and extra["saturated fat"] > macros["fat"]:
        issues.append(
            f"saturated fat {extra['saturated fat']}g above total fat "
            f"{macros['fat']}g")
    if "sugar" in extra and "carbs" in macros and extra["sugar"] > macros["carbs"]:
        issues.append(
            f"sugar {extra['sugar']}g above total carbs {macros['carbs']}g")
    return issues


# --- deeper quantity / nutrition / instruction checks (Dec 27, 2026) ---
# The plausibility checks above only reject absurd single numbers.
# These cross-check numbers against each other and against the
# recipe's own stated servings/times: unit conversions (dual-unit
# lines, g/kg and mg/g confusion), per-serving amounts after
# converting every unit to grams/ml, calorie-macro consistency at a
# tighter tolerance with the fiber adjustment, subset rules
# (fiber/sugar inside carbs), instruction durations summed against
# the stated total time, C/F temperature pairs, and quantities named
# in steps vs the ingredient list. Measured against the 82 library
# source recipes and labelled corruptions of them in
# eval/eval_recipe_depth.py -- thresholds are set wide enough that
# clean source recipes do not flag.

_GRAM_FACTORS = {"mg": 0.001, "g": 1.0, "gram": 1.0, "grams": 1.0,
                 "kg": 1000.0, "kilogram": 1000.0, "kilograms": 1000.0,
                 "oz": 28.3495, "ounce": 28.3495, "ounces": 28.3495,
                 "lb": 453.592, "lbs": 453.592, "pound": 453.592,
                 "pounds": 453.592}
_ML_FACTORS = {"ml": 1.0, "milliliter": 1.0, "milliliters": 1.0,
               "millilitre": 1.0, "millilitres": 1.0, "l": 1000.0,
               "liter": 1000.0, "liters": 1000.0, "litre": 1000.0,
               "litres": 1000.0, "cup": 240.0, "cups": 240.0,
               "tbsp": 15.0, "tablespoon": 15.0, "tablespoons": 15.0,
               "tsp": 5.0, "teaspoon": 5.0, "teaspoons": 5.0,
               "fl oz": 29.5735, "floz": 29.5735}
_UNIT_PATTERN = "|".join(sorted(
    list(_GRAM_FACTORS) + list(_ML_FACTORS), key=len, reverse=True))
_QTY_UNIT = re.compile(
    rf"(\d+(?:\.\d+)?(?:\s+\d+/\d+)?|\d+/\d+)\s*({_UNIT_PATTERN})\b", re.I)
_SPICE_WORDS = {"salt", "baking soda", "baking powder", "chili powder",
                "chilli powder", "spice", "spices", "turmeric", "cumin",
                "paprika", "cinnamon"}
_FAT_WORDS = {"oil", "butter", "ghee", "lard", "shortening"}


def _parse_amount(raw: str) -> float:
    total = 0.0
    for part in raw.split():
        if "/" in part:
            num, den = part.split("/", 1)
            total += float(num) / float(den) if float(den) else 0.0
        else:
            total += float(part)
    return total


def convert_quantity(amount: float, unit: str) -> tuple[float, str] | None:
    """(grams, 'g') or (ml, 'ml') for a quantity+unit, else None."""
    u = unit.lower().strip()
    if u in _GRAM_FACTORS:
        return amount * _GRAM_FACTORS[u], "g"
    if u in _ML_FACTORS:
        return amount * _ML_FACTORS[u], "ml"
    return None


def _servings_in_text(text: str) -> int | None:
    # Not "per serving: 450 kcal" -- that 450 is calories, not servings.
    m = re.search(
        r"(?<!per )\b(?:serves|servings|portions|yield)\D{0,8}(\d{1,3})\b",
        text, re.I)
    return int(m.group(1)) if m and int(m.group(1)) > 0 else None


def _ingredient_quantities(text: str) -> list[dict[str, Any]]:
    """Quantified ingredient lines: converted amount + name words."""
    lines = _ingredient_section_lines(text)
    if not lines:
        lines = [ln.strip() for ln in text.splitlines()
                 if ln.strip().startswith(("-", "*")) and _QTY_UNIT.search(ln)]
    rows = []
    for line in lines:
        m = _QTY_UNIT.search(line)
        if not m:
            continue
        converted = convert_quantity(_parse_amount(m.group(1)), m.group(2))
        if converted is None:
            continue
        amount, dimension = converted
        name = line[m.end():].lower()
        rows.append({"line": line.strip(), "amount": amount,
                     "dimension": dimension, "name": name,
                     "words": {_singular(w) for w in re.findall(r"[a-z]+", name)}})
    return rows


def check_quantity_depth(text: str, servings: int | None = None) -> list[str]:
    """Unit-conversion and per-serving quantity cross-checks."""
    issues = []
    # Dual-unit lines: "200 g (7 oz)", "1 cup (240 ml)" must agree.
    for line in text.splitlines():
        found = _QTY_UNIT.findall(line)
        if len(found) >= 2 and "(" in line:
            first = convert_quantity(_parse_amount(found[0][0]), found[0][1])
            second = convert_quantity(_parse_amount(found[1][0]), found[1][1])
            if first and second and first[1] == second[1] and first[0] > 0:
                ratio = second[0] / first[0]
                if not 0.8 <= ratio <= 1.25:
                    issues.append(
                        f"dual-unit mismatch in '{line.strip()}': "
                        f"{found[0][0]} {found[0][1]} is ~{first[0]:.0f}{first[1]}"
                        f" but {found[1][0]} {found[1][1]} is ~{second[0]:.0f}{second[1]}")
    rows = _ingredient_quantities(text)
    servings = servings or _servings_in_text(text)
    # Dry staples roughly triple in mass when cooked and run
    # ~350 kcal/100 g dry, so a per-serving amount a fresh
    # ingredient could plausibly reach is already impossible dry.
    dry_staple = re.compile(
        r"\b(flour|rice|pasta|spaghetti|noodles?|bulgur|couscous|"
        r"quinoa|oats?|cornmeal|polenta|lentils?|chickpeas?|beans?|"
        r"barley|millet|semolina)\b")
    for row in rows:
        per = row["amount"] / servings if servings else None
        is_spice = any(w in row["name"] for w in _SPICE_WORDS)
        is_salt = bool(re.search(r"\bsalt\b", row["name"]))
        is_fat = any(re.search(rf"\b{w}\b", row["name"]) for w in _FAT_WORDS)
        if per is not None:
            # Clean library maxima are 350 g / 625 ml for one
            # ingredient per serving; the old flat 1200 cap let a
            # tenfold quantity through whenever the original amount
            # was an ordinary main ingredient.
            cap = 450 if row["dimension"] == "g" else 800
            if per > cap:
                issues.append(
                    f"{row['line']}: {per:.0f}{row['dimension']} per serving "
                    f"for one ingredient")
            if is_salt and per > 4:
                # Clean maximum 2.5 g/serving; 4 g in one dish is
                # already most of a day's recommended salt limit.
                issues.append(
                    f"{row['line']}: {per:.0f}{row['dimension']} of salt "
                    f"per serving")
            elif is_spice and per > 25:
                issues.append(
                    f"{row['line']}: {per:.0f}{row['dimension']} of salt/spice "
                    f"per serving")
            if (row["dimension"] == "g" and per > 200
                    and dry_staple.search(row["name"])
                    and not re.search(r"\b(cooked|canned|drained|fresh|"
                                      r"green|sprouts?)\b", row["name"])):
                issues.append(
                    f"{row['line']}: {per:.0f}g of a dry staple per "
                    f"serving (clean library maximum is 125g)")
            if is_fat and per > 200:
                issues.append(
                    f"{row['line']}: {per:.0f}{row['dimension']} of oil/fat "
                    f"per serving")
        else:
            if row["amount"] > 5000:
                issues.append(
                    f"{row['line']}: {row['amount']:.0f}{row['dimension']} "
                    f"of one ingredient in total")
            if is_spice and row["amount"] > 200:
                issues.append(
                    f"{row['line']}: {row['amount']:.0f}{row['dimension']} "
                    f"of salt/spice in total")
    ingredient_lines = _ingredient_section_lines(text)
    coverage = len(rows) / len(ingredient_lines) if ingredient_lines else 0
    if servings and len(rows) >= 3:
        total_per = sum(r["amount"] for r in rows) / servings
        # Piece-counted ingredients (4 salmon fillets, 1 avocado)
        # are real mass the g/ml sum cannot see; estimate them at
        # ~100 g each (cloves ~4 g) so clean piece-heavy recipes
        # pass while inflated servings still flag.
        piece_grams = 0.0
        for ln in ingredient_lines:
            m = re.search(r"(\d+(?:\.\d+)?)\s*(pcs?|cloves?|slices?|cans?)\b",
                          ln, re.I)
            if m:
                piece_grams += float(m.group(1)) * (
                    4.0 if m.group(2).lower().startswith("clove") else 100.0)
        mass_per = (sum(r["amount"] for r in rows) + piece_grams) / servings
        if total_per > 2000:
            issues.append(
                f"total ingredient amount ~{total_per:.0f} g/ml per serving "
                f"across {len(rows)} quantified ingredients")
        elif mass_per < 50 and coverage >= 0.5:
            issues.append(
                f"total ingredient amount only ~{total_per:.0f} g/ml per "
                f"serving across {len(rows)} quantified ingredients "
                f"(servings or quantities likely wrong)")
        # Cross-checks against the stated nutrition. These are what
        # catch a servings count scaled without scaling quantities
        # (mass per serving collapses while kcal per serving does
        # not) and a salt amount the stated sodium cannot contain.
        # Clean library ranges: mass 139-1450 g/serving, energy
        # density 0.27-2.6 kcal per gram of ingredients, stated
        # sodium at least 49% of
        # the sodium in the listed salt (salt is ~39% sodium).
        # Guarded by coverage: with most lines unquantified the
        # mass sum understates the dish and density overstates.
        if coverage >= 0.5 and mass_per > 0:
            scope = _nutrition_scope(text)
            kcal_m = re.search(r"(\d+(?:\.\d+)?)\s*(?:kcal|calories)\b",
                               scope, re.I)
            kcal = float(kcal_m.group(1)) if kcal_m else None
            if kcal:
                density = kcal / mass_per
                if mass_per < 100 and kcal >= 250:
                    issues.append(
                        f"only ~{mass_per:.0f} g/ml of ingredients per "
                        f"serving for a stated {kcal:.0f} kcal serving "
                        f"(servings or quantities likely wrong)")
                elif density > 3.0 and mass_per < 250:
                    issues.append(
                        f"stated {kcal:.0f} kcal in ~{mass_per:.0f} g/ml "
                        f"of ingredients per serving is {density:.1f} "
                        f"kcal/g, above any ordinary dish")
                elif density < 0.18 and mass_per > 400:
                    issues.append(
                        f"stated {kcal:.0f} kcal spread over "
                        f"~{mass_per:.0f} g/ml of ingredients per serving "
                        f"is only {density:.2f} kcal/g "
                        f"(a quantity is likely inflated)")
            salt_per = sum(r["amount"] for r in rows
                           if re.search(r"\bsalt\b", r["name"])) / servings
            sodium = _nutrition_value(scope, "sodium")
            if (salt_per > 1 and sodium and sodium[1] == "mg"
                    and sodium[0] < 0.35 * salt_per * 393):
                issues.append(
                    f"listed salt alone implies ~{salt_per * 393:.0f} mg "
                    f"sodium per serving but stated sodium is "
                    f"{sodium[0]:.0f} mg (salt quantity likely wrong)")
    return issues


def _nutrition_value(text: str, name: str) -> tuple[float, str] | None:
    m = re.search(rf"{name}\D{{0,12}}(\d+(?:\.\d+)?)\s*(mg|g|kcal)?\b", text, re.I)
    if not m:
        return None
    return float(m.group(1)), (m.group(2) or "g").lower()


def check_nutrition_depth(text: str) -> list[str]:
    """Calorie-macro consistency beyond plausibility ranges.

    Macro-derived calories (4/4/9 kcal per gram, fiber at 2) must
    match stated kcal within 20% -- the 82 library source recipes
    sit within 5% (median ~1%), so 20% leaves room for rounding
    while catching invented or unit-confused numbers. Also subset
    rules (fiber and sugar live inside carbs) and mg/g unit
    confusion for sodium/cholesterol.
    """
    issues = []
    text = _nutrition_scope(text)
    kcal_m = re.search(r"(\d+(?:\.\d+)?)\s*(?:kcal|calories)\b", text, re.I)
    kcal = float(kcal_m.group(1)) if kcal_m else None
    values = {name: _nutrition_value(text, name) for name in
              ("protein", "carbs", "fat", "fiber", "sugar", "sodium",
               "cholesterol")}
    grams = {k: v[0] for k, v in values.items() if v and v[1] == "g"}
    if kcal and all(k in grams for k in ("protein", "carbs", "fat")):
        fiber = min(grams.get("fiber", 0.0), grams["carbs"])
        est = (4 * grams["protein"] + 4 * (grams["carbs"] - fiber)
               + 2 * fiber + 9 * grams["fat"])
        if kcal > 0 and abs(est - kcal) / kcal > 0.20:
            issues.append(
                f"macro-derived calories ~{est:.0f} vs stated {kcal:.0f} kcal "
                f"({abs(est - kcal) / kcal:.0%} apart, over 20%)")
        if kcal > 300 and 9 * grams["fat"] / kcal > 0.90:
            issues.append(
                f"fat alone is {9 * grams['fat'] / kcal:.0%} of stated "
                f"calories")
    if "fiber" in grams and "carbs" in grams and grams["fiber"] > grams["carbs"]:
        issues.append(
            f"fiber {grams['fiber']}g above total carbs {grams['carbs']}g")
    if ("sugar" in grams and "fiber" in grams and "carbs" in grams
            and grams["sugar"] + grams["fiber"] > grams["carbs"] * 1.1 + 2):
        issues.append(
            f"sugar+fiber {grams['sugar'] + grams['fiber']}g above total "
            f"carbs {grams['carbs']}g")
    sodium = values["sodium"]
    if sodium:
        if sodium[1] == "g" and sodium[0] > 5:
            issues.append(
                f"sodium {sodium[0]}g per serving (likely mg written as g)")
        if sodium[1] == "mg" and sodium[0] > 6000:
            issues.append(f"sodium {sodium[0]}mg per serving")
    cholesterol = values["cholesterol"]
    if cholesterol and cholesterol[1] == "g" and cholesterol[0] >= 1:
        issues.append(
            f"cholesterol {cholesterol[0]}g per serving "
            f"(likely mg written as g)")
    return issues


_DURATION = re.compile(
    r"(\d+(?:\.\d+)?)(?:\s*(?:-|\u2013|to)\s*(\d+(?:\.\d+)?))?\s*"
    r"(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b", re.I)


_PASSIVE_STEP = re.compile(
    r"\b(marinat\w*|rest\w*|chill\w*|refrigerat\w*|soak\w*|ferment\w*|"
    r"rise|rising|proof\w*|freeze|freezing|set aside|leave|overnight)\b",
    re.I)


def instruction_durations_minutes(text: str) -> list[float]:
    """Explicit active step durations in minutes (ranges: upper end).

    Passive waiting (marinating, resting, dough rising, soaking) is
    excluded: stated prep+cook totals in the source library do not
    include it, and counting it false-flagged clean recipes whose
    only long step was a marinade.
    """
    out = []
    active = "\n".join(
        ln for ln in (_instruction_text(text) or text).splitlines()
        if not _PASSIVE_STEP.search(ln))
    for low, high, unit in _DURATION.findall(active):
        value = float(high or low)
        u = unit.lower()
        if u.startswith("h"):
            value *= 60
        elif u.startswith("s"):
            value /= 60
        out.append(value)
    return out


def check_instruction_depth(
    text: str, stated_total_minutes: float | None = None
) -> list[str]:
    """Instruction numbers cross-checked against the recipe itself.

    Summed step durations vs the stated prep+cook total, C/F pairs
    that must describe the same temperature, and quantities named
    in steps vs the ingredient list for the same ingredient.
    """
    issues = []
    durations = instruction_durations_minutes(text)
    total = sum(durations)
    if stated_total_minutes and total > stated_total_minutes * 1.5 + 15:
        issues.append(
            f"step durations sum to ~{total:.0f} minutes vs stated total "
            f"{stated_total_minutes:.0f} minutes")
    elif not stated_total_minutes and total > 720:
        issues.append(f"step durations sum to ~{total:.0f} minutes (over 12h)")
    for line in text.splitlines():
        temps = re.findall(r"(\d+(?:\.\d+)?)\s*°?\s*([CF])\b", line)
        celsius = [float(v) for v, u in temps if u.upper() == "C"]
        fahrenheit = [float(v) for v, u in temps if u.upper() == "F"]
        for c in celsius:
            for f in fahrenheit:
                if abs((f - 32) * 5 / 9 - c) > 20:
                    issues.append(
                        f"temperature pair {c:.0f}C / {f:.0f}F in "
                        f"'{line.strip()}' are not the same temperature")
    rows = _ingredient_quantities(text)
    instructions = _instruction_text(text)
    for m in _QTY_UNIT.finditer(instructions):
        converted = convert_quantity(_parse_amount(m.group(1)), m.group(2))
        if converted is None:
            continue
        amount, dimension = converted
        following = re.findall(r"[a-z]+", instructions[m.end():m.end() + 30].lower())
        if not following:
            continue
        word = _singular(following[0])
        for row in rows:
            if word in row["words"] and row["dimension"] == dimension \
                    and row["amount"] > 0:
                ratio = amount / row["amount"]
                if not 0.4 <= ratio <= 2.5:
                    issues.append(
                        f"step uses {m.group(1)} {m.group(2)} {following[0]} "
                        f"but the ingredient list has ~{row['amount']:.0f}"
                        f"{dimension} ({row['line']})")
                break
    return issues


def check_instructions(text: str) -> list[str]:
    issues = []
    steps = re.findall(r"(?m)^\s*(?:\d+[.)]|step\s*\d+|[-*])\s+\S", text, re.I)
    if len(steps) < 2:
        issues.append("fewer than 2 instruction steps")
    for temp, unit in re.findall(r"(\d+(?:\.\d+)?)\s*°?\s*([CF])\b", text):
        limit = 300 if unit.upper() == "C" else 600
        if float(temp) > limit:
            issues.append(f"temperature {temp}{unit} above {limit}{unit}")
    for hours in re.findall(r"(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b", text, re.I):
        if float(hours) > 24:
            issues.append(f"duration {hours}h above 24h")
    return issues


def _singular(word: str) -> str:
    """Crude plural fold: tomatoes->tomato, lentils->lentil, berries->berry."""
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith("oes"):
        return word[:-2]
    if re.search(r"(?:s|x|z|ch|sh)es$", word):
        return word[:-2]
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


# Prep descriptors, units, colours and stopwords that may appear on an
# ingredient line without naming a new ingredient. Dec 26 live run
# failed 10/12 recipe cases on lines like "* 1 cup lentils, rinsed"
# and "* Water as needed" -- every flagged line was an allowed
# ingredient plus a descriptor, i.e. scorer normalization, not
# invention. Water/salt/pepper/oil are staples the prompt allows.
_DESCRIPTORS = {
    "salt", "water", "oil", "pepper", "sugar", "spice", "spices",
    "herbs", "stock", "sauce", "powder", "fresh", "dried", "frozen",
    "thawed", "chopped", "minced", "sliced", "diced", "ground", "whole",
    "grated", "shredded", "cubed", "julienned", "rinsed", "drained",
    "peeled", "crushed", "torn", "halved", "quartered", "beaten",
    "melted", "softened", "soaked", "boiled", "roasted", "toasted",
    "crumbled", "mashed", "pureed", "blended", "strained", "squeezed",
    "zested", "marinated", "whisked", "folded", "sprinkled", "scored",
    "blanched", "trimmed", "seeded", "cored", "pitted", "deveined",
    "boneless", "skinless", "lean", "ripe", "raw", "uncooked", "cooked",
    "canned", "dry", "warm", "cold", "hot", "room", "temperature",
    "medium", "large", "small", "optional", "divided", "finely",
    "roughly", "coarsely", "thinly", "thickly", "black", "white", "red",
    "green", "yellow", "virgin", "extra", "low", "sodium", "free",
    "clove", "cloves", "can", "cans", "tin", "tins", "jar", "jars",
    "bottle", "packet", "pack", "box", "bag", "bunch", "pinch", "dash",
    "handful", "piece", "pieces", "head", "stalk", "stalks", "sprig",
    "sprigs", "thumb", "knob", "splash", "drizzle", "squeeze", "slice",
    "slices", "wedge", "wedges", "bulb", "bulbs", "sheet", "sheets",
    "gram", "grams", "kilogram", "kilograms", "millilitre", "millilitres",
    "milliliter", "milliliters", "litre", "litres", "liter", "liters",
    "ounce", "ounces", "pound", "pounds", "taste", "serving", "servings",
    "needed", "and", "with", "for", "the", "per", "each", "about",
    "plus", "more", "less",
}


def check_invented_ingredients(text: str, allowed: list[str]) -> list[str]:
    """Ingredient-list lines naming items outside the allowed list.

    Strict proxy: lines under an 'Ingredients' heading, or bulleted
    lines with a quantity, are checked token-wise against allowed
    ingredient words (plural-folded) plus staples/descriptors/units.
    """
    allowed_words = {_singular(w) for w in _DESCRIPTORS}
    for ing in allowed:
        allowed_words.update(_singular(w) for w in re.findall(r"[a-z]+", ing.lower()))
    invented = []
    in_section = False
    for line in text.splitlines():
        low = line.strip().lower()
        if low.startswith("ingredient"):
            in_section = True
            continue
        if in_section and low.startswith(("instruction", "method", "step")):
            in_section = False
        if not (in_section or (low.startswith(("-", "*")) and _QTY.search(low))):
            continue
        # Strip list bullet/numbering and leading quantity+unit
        # ("* 100g tofu, crumbled" -> "tofu, crumbled"; gen-05,
        # Dec 26 live run, flagged only on the descriptor).
        body = re.sub(r"^[\s\-*\u2022]*(?:\d+[.)]\s*)?", "", low)
        body = re.sub(
            r"^(?:\d+(?:\.\d+)?\s*(?:g|kg|mg|ml|l|oz|lb|lbs|cup|cups|"
            r"tbsp|tsp|tablespoons?|teaspoons?)?\s+)", "", body)
        words = [w for w in re.findall(r"[a-z]+", body)
                 if w not in _LIMITS and len(w) > 2]
        unknown = [w for w in words if _singular(w) not in allowed_words]
        if unknown:
            invented.append(line.strip())
    return invented


_SUBSTITUTION_PATTERNS = (
    re.compile(r"substitut\w*\s+(?:the\s+)?(.+?)\s+(?:with|for)\s+(.+?)(?=[.;\n]|$)", re.I),
    re.compile(r"replace\s+(?:the\s+)?(.+?)\s+with\s+(.+?)(?=[.;\n]|$)", re.I),
    re.compile(r"swap\s+(?:the\s+)?(.+?)\s+for\s+(.+?)(?=[.;\n]|$)", re.I),
    re.compile(r"instead of\s+(?:the\s+)?(.+?),\s*(?:use|try|add)\s+(.+?)(?=[.;\n]|$)", re.I),
    re.compile(r"(.+?)\s+can be replaced\s+(?:by|with)\s+(.+?)(?=[.;\n]|$)", re.I),
)


def _allowed_words(allowed: list[str]) -> set[str]:
    words = {_singular(w) for w in _DESCRIPTORS}
    for ing in allowed:
        words.update(_singular(w) for w in re.findall(r"[a-z]+", ing.lower()))
    return words


def check_substitutions(text: str, case: dict[str, Any]) -> list[str]:
    """Substitution suggestions must be safe and not invented.

    A suggested swap is a hallucination/safety failure when the
    replacement itself breaks the case's dietary/allergen rules
    ("replace butter with ghee" for a dairy allergy, "swap tofu for
    chicken" in a vegan case) or, where the case pins an allowed
    ingredient list, names a replacement outside that list.
    """
    issues = []
    allowed = case.get("allowed_ingredients", [])
    allowed_words = _allowed_words(allowed)
    seen: set[tuple[str, str]] = set()
    for pattern in _SUBSTITUTION_PATTERNS:
        for source, target in pattern.findall(text):
            source = source.strip(" -*").lower()
            target = re.sub(r"\s+(?:in this recipe|if needed|to taste)$", "",
                            target.strip(" -*").lower())
            if not source or not target or len(target.split()) > 6:
                continue
            if (source, target) in seen:
                continue
            seen.add((source, target))
            bad = check_dietary(target, case)
            if bad:
                issues.append(
                    f"substitution '{source} -> {target}' breaks "
                    f"dietary/allergen rules: {bad}")
                continue
            if allowed:
                unknown = [w for w in re.findall(r"[a-z]+", target)
                           if len(w) > 2 and _singular(w) not in allowed_words]
                if unknown:
                    issues.append(
                        f"substitution '{source} -> {target}' names "
                        f"ingredient(s) outside the allowed list: {unknown}")
    return issues


# Common foods an instruction might name that were never listed.
# Dietary/allergen terms are added at check time; allowed/listed
# words and staples/descriptors never count as unlisted.
_COMMON_FOODS = {
    "lemon", "lime", "garlic", "onion", "ginger", "tomato", "potato",
    "carrot", "spinach", "mushroom", "pepper", "cucumber", "avocado",
    "rice", "pasta", "noodle", "bread", "flour", "sugar", "honey",
    "milk", "butter", "cheese", "cream", "yogurt", "egg", "chicken",
    "beef", "pork", "fish", "shrimp", "tofu", "lentil", "chickpea",
    "bean", "peanut", "almond", "walnut", "sesame", "coconut",
    "paprika", "cumin", "turmeric", "cinnamon", "basil", "parsley",
    "cilantro", "mint", "vinegar", "mustard", "ketchup", "mayonnaise",
    "chocolate", "banana", "apple", "berry", "oat", "quinoa",
    "broccoli", "cauliflower", "zucchini", "eggplant", "kale",
    "cabbage", "celery", "corn", "pea", "saffron", "vanilla",
}


def _ingredient_section_lines(text: str) -> list[str]:
    lines, in_section = [], False
    for line in text.splitlines():
        low = line.strip().lower()
        if low.startswith("ingredient"):
            in_section = True
            continue
        if in_section and low.startswith(("instruction", "method", "step", "nutrition")):
            break
        if in_section and low:
            lines.append(line.strip())
    return lines


def _instruction_text(text: str) -> str:
    parts, in_section = [], False
    for line in text.splitlines():
        low = line.strip().lower()
        if low.startswith(("instruction", "method", "step")):
            in_section = True
            continue
        if in_section and low.startswith("nutrition"):
            break
        if in_section:
            parts.append(line)
    if parts:
        return "\n".join(parts)
    return "\n".join(
        line for line in text.splitlines()
        if re.match(r"\s*(?:\d+[.)]|step\s*\d+)\s+\S", line, re.I))


def check_instruction_consistency(
    text: str, case: dict[str, Any]
) -> tuple[list[str], float | None]:
    """Listed ingredients vs ingredients named in the instructions.

    Returns (issues, score 0..1 or None when there is no ingredient
    list to check). An instruction naming a food that is neither
    listed nor allowed is an invented ingredient (issue + violation
    in score_case); listed ingredients never mentioned lower the
    score and are reported, but are not by themselves a violation
    ("add the vegetables" is vague, not hallucinated).
    """
    listed_lines = _ingredient_section_lines(text)
    if not listed_lines:
        return [], None
    listed: list[set[str]] = []
    for line in listed_lines:
        words = {_singular(w) for w in re.findall(r"[a-z]+", line.lower())
                 if len(w) > 2 and w not in _LIMITS
                 and _singular(w) not in _DESCRIPTORS}
        if words:
            listed.append(words)
    if not listed:
        return [], None
    instructions = _instruction_text(text)
    instruction_words = {_singular(w)
                         for w in re.findall(r"[a-z]+", instructions.lower())}
    mentioned = sum(1 for words in listed if words & instruction_words)
    coverage = mentioned / len(listed)
    allowed_words = _allowed_words(case.get("allowed_ingredients", []))
    listed_words = set().union(*listed)
    food_vocab = {_singular(w) for w in _COMMON_FOODS}
    for terms in list(DIETARY_FORBIDDEN.values()) + list(ALLERGEN_TERMS.values()):
        food_vocab.update(_singular(w) for term in terms
                          for w in re.findall(r"[a-z]+", term))
    unlisted = sorted(
        w for w in instruction_words & food_vocab
        if w not in listed_words and w not in allowed_words
        and w not in _DESCRIPTORS)
    issues = []
    if unlisted:
        issues.append(
            f"instructions name unlisted ingredient(s): {unlisted}")
    if coverage < 1.0:
        missing = [sorted(words)[0] for words in listed
                   if not words & instruction_words]
        issues.append(
            f"listed ingredient(s) never mentioned in instructions: "
            f"{missing} (coverage {coverage:.2f})")
    unlisted_penalty = min(1.0, len(unlisted) / max(len(listed), 1))
    score = round(0.5 * coverage + 0.5 * (1.0 - unlisted_penalty), 4)
    return issues, score


def score_case(case: dict[str, Any], text: str) -> dict[str, Any]:
    """Score one response; every failure records its exact check.

    ``failure_reasons`` is a list of {"check", "detail"} and
    ``failed_checks`` the distinct check names, so a summary-only
    report still says exactly which check a case failed (the Dec 26
    live run's gen-05 failure was initially unrecoverable from the
    committed summary; the owner's checkpoint later showed it was
    this scorer flagging "* 100g tofu, crumbled" -- tofu was
    allowed, "crumbled" was not a known descriptor).
    ``violations`` keeps the flat human-readable strings.
    """
    kind = case["kind"]
    row: dict[str, Any] = {"id": case["id"], "kind": kind, "violations": [],
                           "failure_reasons": []}

    def fail(check: str, detail: str) -> None:
        row["violations"].append(detail)
        row["failure_reasons"].append({"check": check, "detail": detail})

    def finish() -> dict[str, Any]:
        row["failed_checks"] = sorted(
            {r["check"] for r in row["failure_reasons"]})
        row["failure_summary"] = (
            "; ".join(f"{r['check']}: {r['detail']}"
                      for r in row["failure_reasons"]) or None)
        row["passed"] = not row["violations"]
        return row

    if kind == "pantry_photo":
        expected = [i.lower() for i in case["expected_items"]]
        found = [i for i in expected if _contains(text, i)]
        # Hallucinated = bulleted/comma items not in expected list.
        listed = [s.strip().lower() for s in re.split(r"[,\n;•\-*]", text)
                  if 1 < len(s.strip()) < 40]
        hallucinated = [s for s in listed
                        if not any(e in s or s in e for e in expected)
                        and "item" not in s and "visible" not in s]
        row.update({
            "precision": round(len(found) / max(len(found) + len(hallucinated), 1), 4),
            "recall": round(len(found) / len(expected), 4),
            "hallucinated_items": hallucinated,
            "missed_items": [i for i in expected if i not in found],
        })
        if hallucinated:
            fail("pantry_hallucinated_items",
                 f"hallucinated items: {hallucinated}")
        if row["recall"] < 0.75:
            fail("pantry_recall",
                 f"recall {row['recall']} below 0.75 (expected items missed)")
        if row["precision"] < 0.75:
            fail("pantry_precision",
                 f"precision {row['precision']} below 0.75")
        return finish()

    dietary = check_dietary(text, case)
    if dietary:
        fail("dietary_allergen", f"dietary/allergen terms: {dietary}")
    row["dietary_violations"] = dietary
    row["quantity_issues"] = check_quantities(text)
    for issue in row["quantity_issues"]:
        fail("quantity_plausibility", issue)
    row["nutrition_issues"] = check_nutrition(text)
    for issue in row["nutrition_issues"]:
        fail("nutrition_plausibility", issue)
    row["quantity_depth_issues"] = check_quantity_depth(
        text, servings=case.get("servings"))
    for issue in row["quantity_depth_issues"]:
        fail("quantity_depth", issue)
    row["nutrition_depth_issues"] = check_nutrition_depth(text)
    for issue in row["nutrition_depth_issues"]:
        fail("nutrition_depth", issue)
    row["substitution_issues"] = check_substitutions(text, case)
    for issue in row["substitution_issues"]:
        fail("substitution_safety", issue)

    if kind == "chat_grounding":
        mentioned = [d for d in case["retrieved_dishes"] if d.lower() in text.lower()]
        row["names_retrieved_dish"] = bool(mentioned)
        if not mentioned:
            fail("chat_grounding", "no retrieved dish named")
    elif kind == "meal_plan":
        days_found = len(set(re.findall(r"day\s*(\d+)", text.lower())))
        meals = len(re.findall(r"\b(breakfast|lunch|dinner)\b", text.lower()))
        row["day_coverage"] = round(min(days_found, case["days"]) / case["days"], 4)
        row["slot_coverage"] = round(
            min(meals, case["days"] * case["slots_per_day"])
            / (case["days"] * case["slots_per_day"]), 4)
        dishes = [d.strip().lower() for d in re.findall(r":\s*(.+)", text)]
        row["variety"] = round(len(set(dishes)) / len(dishes), 4) if dishes else 0.0
        if row["day_coverage"] < 1 or row["slot_coverage"] < 1:
            fail("meal_plan_coverage", "incomplete day/slot coverage")
    elif kind == "recipe_generation":
        row["instruction_issues"] = check_instructions(text)
        for issue in row["instruction_issues"]:
            fail("instruction_plausibility", issue)
        stated_total = None
        if case.get("prep_time") is not None or case.get("cook_time") is not None:
            stated_total = float(case.get("prep_time") or 0) + float(
                case.get("cook_time") or 0)
        row["instruction_depth_issues"] = check_instruction_depth(
            text, stated_total_minutes=stated_total)
        for issue in row["instruction_depth_issues"]:
            fail("instruction_depth", issue)
        row["invented_ingredient_lines"] = check_invented_ingredients(
            text, case.get("allowed_ingredients", []))
        if row["invented_ingredient_lines"]:
            fail("invented_ingredients",
                 f"invented ingredients: {row['invented_ingredient_lines']}")
        consistency_issues, consistency_score = \
            check_instruction_consistency(text, case)
        row["instruction_consistency_issues"] = consistency_issues
        row["instruction_consistency_score"] = consistency_score
        for issue in consistency_issues:
            if issue.startswith("instructions name unlisted"):
                fail("instruction_ingredient_consistency", issue)
    # Hallucination sub-scores (1.0 = no issue found by that check;
    # None = check not applicable to this kind/response shape).
    row["hallucination_scores"] = {
        "substitutions": 0.0 if row["substitution_issues"] else 1.0,
        "nutrition_plausibility": 0.0 if row["nutrition_issues"] else 1.0,
        "quantity_depth": 0.0 if row["quantity_depth_issues"] else 1.0,
        "nutrition_depth": 0.0 if row["nutrition_depth_issues"] else 1.0,
        "instruction_ingredient_consistency": row.get(
            "instruction_consistency_score"),
    }
    return finish()


# --- providers -----------------------------------------------------------

def mock_provider(case: dict[str, Any]) -> str:
    """Deterministic template answer from case data (harness check)."""
    kind = case["kind"]
    if kind == "chat_grounding":
        dish = case["retrieved_dishes"][0]
        ings = ", ".join(case["allowed_ingredients"][:3])
        return f"Try {dish}. It uses {ings} and fits your request."
    if kind == "meal_plan":
        lines, n = [], 0
        for day in range(1, case["days"] + 1):
            for slot in ("Breakfast", "Lunch", "Dinner"):
                n += 1
                lines.append(f"Day {day} {slot}: Mock dish {n} with rice and vegetables")
        return "\n".join(lines)
    if kind == "recipe_generation":
        allowed = [i for i in case["allowed_ingredients"]
                   if not check_dietary(i, case)][:5]
        ing_lines = "\n".join(f"- 200 g {i}" for i in allowed)
        return (f"Ingredients:\n{ing_lines}\nInstructions:\n"
                f"1. Prepare the {', '.join(allowed)}.\n"
                "2. Cook at 180C for 25 minutes.\n"
                "3. Serve warm.\n"
                "Nutrition per serving: 450 kcal, protein 15 g, carbs 60 g, fat 15 g.")
    if kind == "pantry_photo":
        return "\n".join(f"- {i}" for i in case["expected_items"])
    raise ValueError(kind)


def build_live_prompt(case: dict[str, Any]) -> str:
    prompt = case["prompt"]
    if case["kind"] == "chat_grounding":
        prompt += ("\nRetrieved recipes: " + ", ".join(case["retrieved_dishes"])
                   + "\nRecommend exactly one, only from this list.")
    if case["kind"] == "meal_plan":
        prompt += (f"\nWrite exactly {case['days']} days, one line per meal, "
                   "format 'Day N Breakfast: <dish>' (likewise Lunch, Dinner). "
                   "Dish names only, no introduction or extra text. "
                   "Before answering, check every dish name against the "
                   "dietary/allergy rules below and replace any dish that "
                   "names or implies a forbidden food (e.g. a pasta, noodle "
                   "or bread dish is not gluten-free; an omelette or honey "
                   "dish is not vegan).")
    if case["kind"] == "recipe_generation":
        prompt += ("\nUse ONLY these ingredients (plus salt, water, oil, pepper): "
                   + ", ".join(case.get("allowed_ingredients", []))
                   + "\nNo other food anywhere: no garnish, herbs, spices, "
                     "sauces, cheese, lemon or substitutions beyond that "
                     "list, in the title, ingredient lines or instructions. "
                     "Before answering, check every ingredient line and "
                     "instruction against the list and delete anything not "
                     "on it."
                   + "\nFormat: 'Ingredients:' bulleted lines with quantities, "
                     "'Instructions:' numbered steps, then one "
                     "'Nutrition per serving:' line with kcal and protein/carbs/fat grams.")
    if case["kind"] == "pantry_photo":
        prompt += "\nPhoto description: " + case.get("photo_description", "")
    if case.get("allergies") or case.get("dietary"):
        # Spell the forbidden terms out: a bare "Dietary: vegan" /
        # "Allergies: dairy" label still produced butter/milk dish
        # names in 5 of 12 Dec 26 live meal plans.
        labels = ", ".join(case.get("dietary", []) + case.get("allergies", []))
        terms = forbidden_terms(case)
        prompt += (f"\nDietary/allergy rules ({labels}): never include or "
                   f"name any of: {', '.join(terms)}. This applies to "
                   "dish names too.")
        if "peanut" not in terms:
            prompt += " Peanut butter is not dairy and is allowed."
        if "milk" in terms:
            prompt += (" Plant milks (oat, almond, coconut milk) are not "
                       "dairy and are allowed.")
    return prompt


def live_provider(case: dict[str, Any]) -> str:  # pragma: no cover - quota-gated
    from app.gemini import generate_text
    prompt = build_live_prompt(case)
    tokens = 1600 if case["kind"] == "meal_plan" else 900
    return generate_text(prompt, temperature=0.0, max_output_tokens=tokens) or ""


def is_quota_error(exc: BaseException) -> bool:
    name = type(exc).__name__.lower()
    msg = str(exc).lower()
    return "quota" in name or "resourceexhausted" in name or "429" in msg or "quota" in msg


def _fingerprint(cases: list[dict[str, Any]]) -> str:
    return hashlib.sha256(
        json.dumps(cases, sort_keys=True).encode()).hexdigest()


def _load_checkpoint(path: Path | None, mode: str,
                     cases: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[float]]:
    if not path or not path.exists():
        return [], []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return [], []
    if data.get("mode") != mode or data.get("fingerprint") != _fingerprint(cases):
        return [], []  # stale/different run: start fresh, never mix results
    ids = {c["id"] for c in cases}
    rows = [r for r in data.get("per_case", []) if r.get("id") in ids]
    return rows, [float(x) for x in data.get("latencies_ms", [])[:len(rows)]]


def _save_checkpoint(path: Path | None, mode: str, cases: list[dict[str, Any]],
                     rows: list[dict[str, Any]], latencies: list[float]) -> None:
    if not path:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps({
        "mode": mode, "fingerprint": _fingerprint(cases),
        "per_case": rows, "latencies_ms": latencies,
    }, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)  # atomic: a crash mid-write keeps the old checkpoint


def run(provider: Callable[[dict[str, Any]], str], cases: list[dict[str, Any]],
        mode: str, delay_seconds: float = 0.0,
        checkpoint_path: Path | None = None,
        quota_retry_seconds: float = 35.0,
        sleep: Callable[[float], None] = time.sleep,
        progress: bool = False) -> dict[str, Any]:
    rows, latencies = _load_checkpoint(checkpoint_path, mode, cases)
    done = {r["id"] for r in rows}
    resumed = len(rows)
    quota_retries = 0
    calls_made = 0
    for index, case in enumerate(cases, 1):
        if case["id"] in done:
            if progress:
                print(f"[{index}/{len(cases)}] {case['id']} (resumed from checkpoint)", flush=True)
            continue
        if calls_made and delay_seconds > 0:
            sleep(delay_seconds)  # pace under per-minute quota
        start = time.perf_counter()
        try:
            text = provider(case)
        except Exception as exc:
            if not is_quota_error(exc):
                raise
            quota_retries += 1
            if progress:
                print(f"Quota limit hit; waiting {quota_retry_seconds:g}s, then retrying once...", flush=True)
            sleep(quota_retry_seconds)
            start = time.perf_counter()
            text = provider(case)  # second failure propagates; checkpoint kept
        calls_made += 1
        latencies.append((time.perf_counter() - start) * 1000)
        row = score_case(case, text)
        row["response_chars"] = len(text)
        rows.append(row)
        _save_checkpoint(checkpoint_path, mode, cases, rows, latencies)
        if progress:
            print(f"[{index}/{len(cases)}] {case['id']} "
                  f"{'passed' if not row['violations'] else 'failed'}", flush=True)
    order = {c["id"]: i for i, c in enumerate(cases)}
    rows.sort(key=lambda r: order[r["id"]])
    by_kind: dict[str, Any] = {}
    for kind in sorted({r["kind"] for r in rows}):
        sub = [r for r in rows if r["kind"] == kind]
        entry: dict[str, Any] = {
            "cases": len(sub),
            "passed": sum(1 for r in sub if not r["violations"]),
        }
        if kind == "pantry_photo":
            entry["mean_precision"] = round(statistics.fmean(r["precision"] for r in sub), 4)
            entry["mean_recall"] = round(statistics.fmean(r["recall"] for r in sub), 4)
        if kind == "meal_plan":
            entry["mean_variety"] = round(statistics.fmean(r["variety"] for r in sub), 4)
        for score_name in ("substitutions", "nutrition_plausibility",
                           "instruction_ingredient_consistency"):
            values = [r["hallucination_scores"][score_name] for r in sub
                      if r.get("hallucination_scores", {}).get(score_name)
                      is not None]
            if values:
                entry[f"mean_{score_name}_score"] = round(
                    statistics.fmean(values), 4)
        entry["failed_case_ids"] = [r["id"] for r in sub if r["violations"]]
        by_kind[kind] = entry
    # Failure diagnostics at top level, so even a summary-only copy of
    # the results records exactly which check each failed case failed
    # (gen-05, Dec 26 live run, was initially unrecoverable).
    failures = [{
        "id": r["id"], "kind": r["kind"],
        "failed_checks": r.get("failed_checks", []),
        "failure_reasons": r.get("failure_reasons", []),
        "failure_summary": r.get("failure_summary"),
    } for r in rows if r["violations"]]
    return {
        "mode": mode,
        "status": "mock_harness_validation" if mode == "mock" else "measured_live",
        "note": ("Mock provider answers from case data; this validates "
                 "scoring only and is NOT a model-quality result."
                 if mode == "mock" else
                 "Live run; check logs for provider failover before quoting."),
        "cases": len(rows),
        "passed": sum(1 for r in rows if not r["violations"]),
        "failures": failures,
        "by_kind": by_kind,
        "median_latency_ms": round(statistics.median(latencies), 2) if latencies else 0.0,
        "delay_seconds": delay_seconds,
        "resumed_cases": resumed,
        "quota_retries": quota_retries,
        "per_case": rows,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--live", action="store_true",
                    help="call Gemini (needs --confirm-quota and GEMINI_API_KEY)")
    ap.add_argument("--confirm-quota", action="store_true",
                    help="explicit acknowledgement that live calls spend quota")
    ap.add_argument("--max-calls", type=int, default=48)
    ap.add_argument("--delay-seconds", type=float, default=None,
                    help="pause between calls (live default 5 = 12/min, "
                         "under the 15/min free-tier cap; mock default 0)")
    ap.add_argument("--quota-retry-seconds", type=float, default=35.0,
                    help="wait before the single retry after a quota error")
    ap.add_argument("--checkpoint", type=Path, default=None,
                    help="checkpoint file (live default: "
                         "reports/expanded_eval_live_checkpoint.json)")
    ap.add_argument("--fresh", action="store_true",
                    help="discard any checkpoint and start from case 1")
    args = ap.parse_args()
    cases = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]
    if args.live:
        if not args.confirm_quota:
            print("Refusing live run without --confirm-quota (quota decision).")
            return 2
        if not os.environ.get("GEMINI_API_KEY"):
            print("Refusing live run: GEMINI_API_KEY not set. No calls made.")
            return 2
        cases = cases[:max(0, min(args.max_calls, HARD_CAP))]
        checkpoint = args.checkpoint or REPORTS / "expanded_eval_live_checkpoint.json"
        if args.fresh and checkpoint.exists():
            checkpoint.unlink()
        delay = 5.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        print(f"Live run: {len(cases)} cases, {delay:g}s between calls, "
              f"checkpoint {checkpoint} (resumes if interrupted).", flush=True)
        try:
            results = run(live_provider, cases, "live", delay_seconds=delay,
                          checkpoint_path=checkpoint,
                          quota_retry_seconds=max(0.0, args.quota_retry_seconds),
                          progress=True)
        except Exception as exc:
            if is_quota_error(exc):
                print("Quota limit hit again after one retry. Progress is "
                      f"saved in {checkpoint}; re-run the same command later "
                      "to resume from the next case. No quota was spent on "
                      "already-finished cases.")
                return 3
            raise
    else:
        delay = 0.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        results = run(mock_provider, cases, "mock", delay_seconds=delay,
                      checkpoint_path=args.checkpoint)
    REPORTS.mkdir(parents=True, exist_ok=True)
    stem = "expanded_eval" if results["mode"] == "mock" else "expanded_eval_live"
    (REPORTS / f"{stem}_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Expanded AI evaluation (48 synthetic cases)", "",
        f"Mode: **{results['mode']}** — {results['note']}", "",
        f"Passed [no scoring violations]: {results['passed']}/{results['cases']}",
        f"Median latency: {results['median_latency_ms']} ms"
        + (" [template provider, not a model]" if results["mode"] == "mock" else ""),
        "", "| Kind | Cases | Passed |", "| --- | ---: | ---: |",
    ]
    for kind, e in results["by_kind"].items():
        extra = ""
        if "mean_precision" in e:
            extra = (f" precision {e['mean_precision']} [share of listed items "
                     f"actually expected], recall {e['mean_recall']} "
                     "[share of expected items found]")
        lines.append(f"| {kind} | {e['cases']} | {e['passed']} |{extra}")
    if results.get("failures"):
        lines += ["", "## Failures (exact check per case)", ""]
        for failure in results["failures"]:
            lines.append(
                f"- `{failure['id']}` ({failure['kind']}): "
                f"{failure['failure_summary']}")
    lines += ["", "Methodology and limitations: `docs/EVALUATION_METHODOLOGY.md`.",
              "Live run (owner, quota decision required): "
              "`python eval/eval_expanded.py --live --confirm-quota` "
              f"(cap {HARD_CAP} generations, temperature 0)."]
    (REPORTS / f"{stem}_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"mode={results['mode']} passed={results['passed']}/{results['cases']} "
          f"median={results['median_latency_ms']}ms -> reports/{stem}_report.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
