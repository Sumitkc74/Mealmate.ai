"""Track B eval additions: baseline statistics, held-out freeze,
recipe-depth checks, verifier allergen/coherence, similar boosts.

No LLM, no network, no quota.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app._text import Recipe
from app.recipe_verifier import _detect_allergens, deterministic_verify
from app.recommender import RecommenderService
from app.schemas import VerifyRecipeRequest
from eval.baseline_compare import (
    apply_multiple_comparison_correction,
    bonferroni_adjusted_pvalues,
    bootstrap_ci,
    holm_adjusted_pvalues,
    paired_comparison,
)
from eval.eval_expanded import (
    check_instruction_depth,
    check_nutrition_depth,
    check_quantity_depth,
    convert_quantity,
)
from eval.freeze_heldout import build_split, is_held_out

DATASETS = Path(__file__).resolve().parent.parent / "eval" / "datasets"


def test_bootstrap_ci_contains_mean_and_is_deterministic():
    values = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0] * 5
    lo, hi = bootstrap_ci(values, resamples=2000)
    assert lo <= 0.5 <= hi
    assert (lo, hi) == bootstrap_ci(values, resamples=2000)


def test_paired_comparison_detects_consistent_difference():
    a = [0.6] * 20
    b = [0.4] * 20
    result = paired_comparison(a, b, resamples=2000, permutations=2000)
    assert result["mean_diff"] == 0.2
    assert result["wins"] == 20 and result["losses"] == 0
    assert result["significant_at_0_05"] is True
    assert result["permutation_p"] < 0.05


def test_paired_comparison_identical_rankers_not_significant():
    values = [0.2, 0.4, 0.6] * 10
    result = paired_comparison(values, values, resamples=2000,
                               permutations=2000)
    assert result["mean_diff"] == 0.0
    assert result["ties"] == 30
    assert result["significant_at_0_05"] is False


def test_holm_and_bonferroni_adjustment():
    # Sorted raw p: 0.001 (x4), 0.01 (x3), 0.04 (x2), 0.5 (x1);
    # Holm is forced non-decreasing along that order.
    raw = [0.04, 0.001, 0.5, 0.01]
    assert holm_adjusted_pvalues(raw) == [0.08, 0.004, 0.5, 0.03]
    assert bonferroni_adjusted_pvalues(raw) == [0.16, 0.004, 1.0, 0.04]
    assert holm_adjusted_pvalues([]) == []
    assert holm_adjusted_pvalues([0.9, 0.95]) == [1.0, 1.0]


def test_baseline_report_corrections_recompute_from_report_data():
    """The checked-in report's Holm/Bonferroni values must be exactly
    what the correction produces from its 16 raw permutation
    p-values -- no hand-edited adjusted numbers."""
    report = json.loads(
        (DATASETS.parent / "reports" / "baseline_compare_results.json")
        .read_text())
    paired = report["paired_comparisons"]
    entries = [entry for by_metric in paired.values()
               for entry in by_metric.values()]
    assert len(entries) == 16
    stored = [(e["holm_adjusted_p"], e["bonferroni_adjusted_p"],
               e["significant_after_holm_at_0_05"]) for e in entries]
    stripped = {comp: {metric: {"permutation_p": e["permutation_p"]}
                       for metric, e in by_metric.items()}
                for comp, by_metric in paired.items()}
    assert apply_multiple_comparison_correction(stripped) == 16
    recomputed = [(e["holm_adjusted_p"], e["bonferroni_adjusted_p"],
                   e["significant_after_holm_at_0_05"])
                  for by_metric in stripped.values()
                  for e in by_metric.values()]
    assert recomputed == stored
    # Honest headline: only hybrid-minus-keyword MRR survives Holm.
    survivors = [(comp, metric)
                 for comp, by_metric in paired.items()
                 for metric, e in by_metric.items()
                 if e["significant_after_holm_at_0_05"]]
    assert survivors == [("hybrid_rrf_minus_keyword", "mrr")]


def test_heldout_split_is_deterministic_and_matches_file():
    split = build_split()
    on_disk = json.loads((DATASETS / "heldout_split.json").read_text())
    assert split == on_disk
    assert split["totals"]["held_out"] > 0
    for section, parts in split["sections"].items():
        assert not set(parts["dev"]) & set(parts["held_out"])
        for case_id in parts["held_out"]:
            assert is_held_out(section, case_id)


def test_convert_quantity_units():
    assert convert_quantity(1, "kg") == (1000.0, "g")
    assert convert_quantity(1, "cup") == (240.0, "ml")
    assert convert_quantity(2, "tbsp") == (30.0, "ml")
    assert convert_quantity(1, "pcs") is None


def test_quantity_depth_catches_unit_and_serving_errors():
    text = ("Servings: 4\nIngredients:\n- 200 g (20 oz) rice\n"
            "- 500 g salt\n- 100 g onion\nInstructions:\n1. Cook.\n2. Serve.")
    issues = check_quantity_depth(text)
    assert any("dual-unit" in i for i in issues)
    assert any("of salt per serving" in i for i in issues)
    clean = ("Servings: 4\nIngredients:\n- 200 g (7 oz) rice\n"
             "- 1 tsp salt\n- 100 g onion\nInstructions:\n1. Cook.\n2. Serve.")
    assert check_quantity_depth(clean) == []


def test_quantity_depth_tenfold_salt_and_servings_corruptions():
    # Tenfold main ingredient: 200 g rice for 4 -> 2000 g.
    tenfold = ("Servings: 4\nIngredients:\n- 2000 g rice\n"
               "- 100 g onion\n- 1 tsp salt\n"
               "Instructions:\n1. Cook.\n2. Serve.\n"
               "Nutrition per serving: 450 kcal, protein 15 g, "
               "carbs 60 g, fat 15 g, sodium 600 mg.")
    issues = check_quantity_depth(tenfold)
    assert any("per serving for one ingredient" in i for i in issues)
    assert any("dry staple" in i for i in issues)
    # Excessive salt that a spice cap alone would pass, caught by
    # the salt cap and by stated sodium below the salt's own sodium.
    salty = ("Servings: 4\nIngredients:\n- 200 g rice\n"
             "- 100 g onion\n- 40 g salt\n"
             "Instructions:\n1. Cook.\n2. Serve.\n"
             "Nutrition per serving: 450 kcal, protein 15 g, "
             "carbs 60 g, fat 15 g, sodium 600 mg.")
    issues = check_quantity_depth(salty)
    assert any("of salt per serving" in i for i in issues)
    assert any("listed salt alone implies" in i for i in issues)
    # Servings scaled x8, quantities unchanged: mass per serving
    # collapses while stated kcal per serving does not.
    scaled = ("Servings: 32\nIngredients:\n- 400 g rice\n"
              "- 200 g onion\n- 2 tbsp olive oil\n- 1 tsp salt\n"
              "Instructions:\n1. Cook.\n2. Serve.\n"
              "Nutrition per serving: 450 kcal, protein 15 g, "
              "carbs 60 g, fat 15 g, sodium 600 mg.")
    issues = check_quantity_depth(scaled)
    assert any("servings or quantities likely wrong" in i
               or "kcal/g" in i for i in issues)
    # The uncorrupted version of the same recipe stays clean.
    clean = scaled.replace("Servings: 32", "Servings: 4")
    assert check_quantity_depth(clean) == []


def test_nutrition_usda_map_covers_table():
    # No dataset needed: every estimator entry is either mapped to
    # a USDA FDC id or on the short unmapped list in the report.
    from app.recipe_verifier import _COOKED_VARIANTS, INGREDIENT_MACROS
    from eval.eval_nutrition_usda import COOKED_FDC_MAP, FDC_MAP

    assert set(FDC_MAP) <= set(INGREDIENT_MACROS)
    assert set(INGREDIENT_MACROS) - set(FDC_MAP) == {
        "honey", "spice", "star anise", "unsalted butter"}
    assert set(COOKED_FDC_MAP) == set(_COOKED_VARIANTS)


def test_nutrition_depth_macro_and_unit_confusion():
    bad = ("Nutrition per serving: 900 kcal, protein 10 g, carbs 10 g, "
           "fat 10 g, fiber 30 g, sugar 5 g, sodium 620 g.")
    issues = check_nutrition_depth(bad)
    assert any("macro-derived" in i for i in issues)
    assert any("fiber" in i for i in issues)
    assert any("sodium" in i for i in issues)
    clean = ("Nutrition per serving: 450 kcal, protein 15 g, carbs 60 g, "
             "fat 15 g, fiber 5 g, sugar 6 g, sodium 620 mg.")
    assert check_nutrition_depth(clean) == []


def test_nutrition_depth_ignores_ingredient_numbers():
    # "brown sugar" in the ingredient list must not be read as the
    # nutrition sugar value (clean library recipes false-flagged).
    text = ("Ingredients:\n- 1 tbsp brown sugar\n- 240 ml soy sauce\n"
            "Instructions:\n1. Simmer.\n2. Serve.\n"
            "Nutrition per serving: 680 kcal, protein 48 g, carbs 38 g, "
            "fat 36 g, fiber 2 g, sugar 6 g, sodium 1420 mg.")
    assert check_nutrition_depth(text) == []


def test_instruction_depth_time_temp_and_step_quantity():
    text = ("Ingredients:\n- 200 g rice\n- 100 g onion\n"
            "Instructions:\n1. Bake at 180C (500F) for 90 minutes.\n"
            "2. Add 1000 g rice and serve.")
    issues = check_instruction_depth(text, stated_total_minutes=30)
    assert any("step durations" in i for i in issues)
    assert any("temperature pair" in i for i in issues)
    assert any("step uses" in i for i in issues)
    # Passive marinating does not count against the stated total.
    passive = ("Ingredients:\n- 200 g chicken\n"
               "Instructions:\n1. Marinate for 4 hours.\n"
               "2. Grill for 10 minutes and serve.")
    assert check_instruction_depth(passive, stated_total_minutes=30) == []


def test_verifier_allergen_safe_compounds_and_derivatives():
    def detect(name: str) -> list[str]:
        return _detect_allergens([{"name": name}])

    assert detect("coconut milk") == []
    assert detect("peanut butter") == ["peanut"]
    assert detect("butter beans") == []
    assert detect("vegan cheese") == []
    assert detect("rice flour") == []
    assert detect("almond flour") == ["tree nut"]
    assert detect("soy milk") == ["soy"]
    assert detect("whey protein") == ["dairy"]
    assert detect("seitan") == ["gluten"]
    assert detect("shoyu") == ["soy"]
    assert detect("egg albumin") == ["egg"]


def test_verifier_coherence_flags_claim_and_missing_protein():
    vegan_beef = deterministic_verify(VerifyRecipeRequest(
        title="Vegan Beef Stew",
        ingredients=[{"name": "beef chunks"}, {"name": "potato"}],
        instructions=["Brown the beef and simmer with potato. Serve."]))
    assert vegan_beef.verdict == "needs_review"
    missing = deterministic_verify(VerifyRecipeRequest(
        title="Chicken Biryani",
        ingredients=[{"name": "mushrooms"}, {"name": "basmati rice"}],
        instructions=["Fry mushrooms, layer with rice, steam and serve."]))
    assert missing.verdict == "needs_review"
    qualified = deterministic_verify(VerifyRecipeRequest(
        title="Vegan Chicken-Style Curry",
        ingredients=[{"name": "seitan"}, {"name": "coconut milk"},
                     {"name": "curry powder"}, {"name": "rice"}],
        instructions=["Simmer seitan in coconut milk with curry powder.",
                      "Serve over rice."]))
    assert qualified.verdict == "verified"


def test_similar_boosts_prefer_shared_tags_and_cuisine():
    service = RecommenderService()
    service.fit([
        Recipe("seed", "Tomato Pasta", ("spaghetti", "tomato", "garlic",
               "basil", "olive oil", "salt"),
               ("italian", "vegetarian", "dinner"), "italian"),
        Recipe("tag-match", "Baked Ziti", ("ziti", "tomato", "mozzarella",
               "basil"), ("italian", "vegetarian", "dinner"), "italian"),
        Recipe("staple-match", "Garlic Oil Noodles", ("noodles", "garlic",
               "olive oil", "salt", "chili"), ("quick", "dinner"), "fusion"),
        Recipe("other", "Beef Stew", ("beef", "potato", "carrot", "onion"),
               ("dinner", "comfort"), "american"),
    ])
    out = service.similar("seed", top_k=3, strategy="tfidf")
    assert out[0].recipe_id == "tag-match"
    assert "seed" not in [r.recipe_id for r in out]
