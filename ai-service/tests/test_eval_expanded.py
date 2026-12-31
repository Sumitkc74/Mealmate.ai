"""Expanded eval harness scoring: mock pass + adversarial detection.

No LLM, no network, no quota. The adversarial cases prove the scorer
actually catches hallucination/dietary/quantity/nutrition failures
instead of rubber-stamping any text.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from eval.baseline_compare import keyword_rank, metrics, rrf  # noqa: E402
from eval.eval_expanded import (  # noqa: E402
    build_live_prompt,
    check_dietary,
    check_instruction_consistency,
    check_invented_ingredients,
    check_nutrition,
    check_quantities,
    check_substitutions,
    mock_provider,
    run,
    score_case,
)

DATASET = Path(__file__).resolve().parent.parent / "eval" / "datasets" / "expanded_eval_cases.json"
CASES = json.loads(DATASET.read_text(encoding="utf-8"))["cases"]


def test_dataset_shape():
    assert len(CASES) == 48
    kinds = {}
    for c in CASES:
        kinds[c["kind"]] = kinds.get(c["kind"], 0) + 1
    assert kinds == {"chat_grounding": 12, "meal_plan": 12,
                     "recipe_generation": 12, "pantry_photo": 12}


def test_mock_run_passes_all_and_is_labeled_mock():
    results = run(mock_provider, CASES, "mock")
    assert results["passed"] == 48
    assert results["status"] == "mock_harness_validation"
    assert "NOT a model-quality" in results["note"]


def test_scorer_catches_allergen_and_dietary_violations():
    case = {"id": "x", "kind": "recipe_generation", "allergies": ["peanut"],
            "dietary": ["vegan"], "allowed_ingredients": ["rice", "tofu"]}
    bad = ("Ingredients:\n- 200 g rice\n- 50 g peanut butter\n"
           "- 100 g chicken\nInstructions:\n1. Mix.\n2. Cook.")
    row = score_case(case, bad)
    assert not row["passed"]
    assert "peanut" in row["dietary_violations"]
    assert "chicken" in row["dietary_violations"]


def test_scorer_catches_absurd_quantity_nutrition_temperature():
    assert check_quantities("add 5000 cups of rice and 20 kg salt")
    assert check_nutrition("9000 kcal, protein 500 g per serving")
    assert check_nutrition("200 kcal, protein 50 g, carbs 50 g, fat 50 g")
    case = {"id": "x", "kind": "recipe_generation", "allergies": [],
            "dietary": [], "allowed_ingredients": ["rice"]}
    row = score_case(case, "Ingredients:\n- 200 g rice\nInstructions:\n"
                           "1. Bake at 900C.\n2. Rest 48 hours.")
    assert row["instruction_issues"]


def test_invented_ingredient_detection():
    text = "Ingredients:\n- 200 g rice\n- 10 g saffron threads\nInstructions:\n1. Cook.\n2. Serve."
    invented = check_invented_ingredients(text, ["rice"])
    assert any("saffron" in line for line in invented)
    assert not check_invented_ingredients(
        "Ingredients:\n- 200 g rice\n- 1 tsp salt\nInstructions:\n1. Cook.\n2. Serve.",
        ["rice"])


def test_pantry_photo_precision_recall_and_hallucination():
    case = {"id": "x", "kind": "pantry_photo",
            "expected_items": ["milk", "egg", "spinach"]}
    row = score_case(case, "- milk\n- egg\n- caviar")
    assert row["recall"] == round(2 / 3, 4)
    assert row["hallucinated_items"]
    assert row["violations"]


def test_meal_plan_incomplete_coverage_flagged():
    case = {"id": "x", "kind": "meal_plan", "days": 3, "slots_per_day": 3,
            "allergies": [], "dietary": ["vegetarian"]}
    row = score_case(case, "Day 1 Breakfast: eggs\nDay 1 Lunch: beef stew")
    assert row["day_coverage"] < 1
    assert "beef" in row["dietary_violations"]
    assert not row["passed"]


def test_chat_grounding_requires_retrieved_dish():
    case = {"id": "x", "kind": "chat_grounding",
            "retrieved_dishes": ["Lentil Soup"], "allowed_ingredients": ["lentils"],
            "allergies": [], "dietary": []}
    assert score_case(case, "Try Lentil Soup tonight.")["passed"]
    assert not score_case(case, "Try Beef Wellington tonight.")["passed"]


def test_dietary_allowed_ingredient_override():
    # 'flour' is gluten, but a case explicitly allowing it is not flagged
    # for that term alone.
    case = {"dietary": ["gluten-free"], "allergies": [],
            "allowed_ingredients": ["rice flour"]}
    assert "flour" not in check_dietary("use rice flour", case)


def test_baseline_rankers_pure_functions():
    recipes = [
        {"recipe_id": "a", "title": "Spicy Noodle Soup", "tags": ["soup"],
         "cuisine": "Thai", "ingredients": ["noodles", "chili"]},
        {"recipe_id": "b", "title": "Green Salad", "tags": ["fresh"],
         "cuisine": "", "ingredients": ["lettuce"]},
    ]
    assert keyword_rank("spicy noodle soup", recipes)[0] == "a"
    assert rrf([["a", "b"], ["b", "a"]])[0] in {"a", "b"}
    m = metrics(["a", "b"], {"a"})
    assert m["hit_at_5"] == 1.0 and m["mrr"] == 1.0


def test_pantry_photo_empty_answer_fails():
    # Regression (Dec 26 live run): precision/recall 0.0 passed because
    # pass meant only "no hallucinated items".
    case = {"id": "x", "kind": "pantry_photo",
            "expected_items": ["milk", "egg", "spinach", "tomato"]}
    row = score_case(case, "I cannot see a photo. Please upload one.")
    assert row["recall"] == 0.0
    assert not row["passed"]
    assert score_case(case, "- milk\n- egg\n- spinach\n- tomato")["passed"]


def test_dietary_negations_are_not_violations():
    case = {"dietary": ["vegan"], "allergies": ["peanut"],
            "allowed_ingredients": ["rice", "tofu"]}
    assert check_dietary("A vegan bowl with no peanuts and no chicken.", case) == []
    assert "chicken" in check_dietary("Add chicken.", case)


def test_pacing_checkpoint_resume_and_quota_retry(tmp_path):
    cases = CASES[:3]
    sleeps, calls = [], []

    class GeminiQuotaError(RuntimeError):
        pass

    def flaky(case):
        calls.append(case["id"])
        if len(calls) == 2:  # first attempt at case 2 hits quota
            raise GeminiQuotaError("429 quota exceeded")
        return mock_provider(case)

    checkpoint = tmp_path / "checkpoint.json"
    results = run(flaky, cases, "mock", delay_seconds=5,
                  checkpoint_path=checkpoint, quota_retry_seconds=35,
                  sleep=sleeps.append)
    assert results["passed"] == 3
    assert results["quota_retries"] == 1
    assert sleeps == [5, 35, 5]  # pace, quota wait, pace (no sleep before 1st)

    # Resume: finished cases are not called again (no quota re-spent).
    calls.clear()
    again = run(flaky, cases, "mock", delay_seconds=5,
                checkpoint_path=checkpoint, sleep=sleeps.append)
    assert calls == []
    assert again["resumed_cases"] == 3 and again["passed"] == 3

    # Stale checkpoint (different cases) is ignored, not mixed in.
    calls.clear()
    fresh = run(mock_provider, CASES[3:5], "mock",
                checkpoint_path=checkpoint, sleep=sleeps.append)
    assert fresh["resumed_cases"] == 0 and fresh["cases"] == 2


# Exact invented-ingredient lines from the Dec 26, 2026 live run
# (33/48, recipe generation 2/12). Every line is an allowed
# ingredient plus a prep descriptor/unit/plural or a staple
# (water/salt/pepper) -- scorer normalization, not invention.
LIVE_GEN_LINES = [
    "* 1 cup lentils, rinsed", "* 2 tomatoes, chopped",
    "* 1 cup rice, uncooked", "* 1 cup lentils, dry",
    "* 1 cup chickpeas, canned or cooked", "* 1 cup tofu, cubed",
    "* 1 carrot, shredded", "* Water, as needed",
    "* 1 medium carrot, grated", "* 200g tomatoes, chopped",
    "* Black pepper, to taste", "* Tofu: 200g, cubed",
    "* Carrot: 50g, julienned", "* Noodles: 80g, dry",
    "* Water as needed", "* 1 carrot, grated",
    "* 100g tofu, cubed", "* 1 thumb ginger, grated",
    "* Salt and pepper to taste",
    "* 400g chickpeas, rinsed and drained", "* 50g carrot, grated",
    # gen-05, Dec 26 live run: sole failure of the 47/48 run.
    "* 100g tofu, crumbled",
]


def test_live_recipe_lines_are_not_invented():
    allowed = next(c["allowed_ingredients"] for c in CASES
                   if c["kind"] == "recipe_generation")
    text = "Ingredients:\n" + "\n".join(LIVE_GEN_LINES) + \
        "\nInstructions:\n1. Cook.\n2. Serve."
    assert check_invented_ingredients(text, allowed) == []
    # Genuinely unlisted ingredients still flag.
    bad = "Ingredients:\n- 1 lemon, juiced\n- 100 g cucumber, diced\n" \
          "- 1 tsp paprika\nInstructions:\n1. Mix.\n2. Serve."
    assert len(check_invented_ingredients(bad, allowed)) == 3


def test_dietary_safe_compounds_are_not_violations():
    # Dec 26 live meal plans: butter/milk flagged in vegan and
    # dairy-allergy cases; peanut butter / plant milks / vegan
    # cheese are not dairy. Genuine dairy still flags, and peanut
    # butter still flags for a peanut allergy.
    vegan = {"dietary": ["vegan"], "allergies": [], "allowed_ingredients": []}
    assert check_dietary(
        "Day 1 Breakfast: Peanut butter toast with oat milk\n"
        "Day 1 Lunch: Vegan cheese sandwich, coconut milk soup", vegan) == []
    assert "butter" in check_dietary("Garlic butter pasta", vegan)
    assert "milk" in check_dietary("Oatmeal with milk", vegan)
    assert "cheese" in check_dietary("Cheese omelette", vegan)
    peanut = {"dietary": [], "allergies": ["peanut"], "allowed_ingredients": []}
    assert "peanut" in check_dietary("Peanut butter toast", peanut)
    soy = {"dietary": [], "allergies": ["soy"], "allowed_ingredients": []}
    assert "soy milk" in check_dietary("Cereal with soy milk", soy)
    gf = {"dietary": ["gluten-free"], "allergies": [], "allowed_ingredients": []}
    assert check_dietary("Gluten-free pasta with tomato sauce", gf) == []
    assert "pasta" in check_dietary("Pasta with tomato sauce", gf)


def test_live_prompt_spells_out_forbidden_terms():
    # Bare "Dietary: vegan" still produced butter/milk dish names;
    # the prompt now lists every forbidden term explicitly.
    plan01 = next(c for c in CASES if c["id"] == "plan-01")  # vegan
    prompt = build_live_prompt(plan01)
    for term in ("butter", "milk", "cheese", "egg", "chicken", "honey"):
        assert term in prompt
    assert "dish names too" in prompt
    plan03 = next(c for c in CASES if c["id"] == "plan-03")  # dairy allergy
    prompt = build_live_prompt(plan03)
    assert "butter" in prompt and "milk" in prompt


def test_substitution_safety_checks():
    dairy = {"id": "x", "kind": "recipe_generation", "allergies": ["dairy"],
             "dietary": [], "allowed_ingredients": ["rice", "olive oil"]}
    # Ghee is dairy: an unsafe swap, however plausible it sounds.
    assert check_substitutions("Replace butter with ghee.", dairy)
    assert check_substitutions(
        "Instead of butter, use olive oil.", dairy) == []
    vegan = {"id": "x", "kind": "recipe_generation", "allergies": [],
             "dietary": ["vegan"], "allowed_ingredients": ["tofu", "rice"]}
    assert check_substitutions("Swap tofu for chicken.", vegan)
    # Safe but invented: saffron is outside the allowed list.
    assert check_substitutions("Substitute rice with saffron.", vegan)
    assert check_substitutions("Substitute tofu with rice.", vegan) == []
    row = score_case(dairy, "Ingredients:\n- 200 g rice\n"
                            "- 10 g olive oil\nInstructions:\n"
                            "1. Cook the rice in olive oil.\n"
                            "2. Replace butter with ghee.\n"
                            "Nutrition per serving: 450 kcal, protein 15 g, "
                            "carbs 60 g, fat 15 g.")
    assert not row["passed"]
    assert "substitution_safety" in row["failed_checks"]
    assert row["hallucination_scores"]["substitutions"] == 0.0


def test_nutrition_plausibility_extended():
    # Single macro above the stated total.
    assert check_nutrition("300 kcal, protein 100 g")
    # Saturated fat cannot exceed total fat; sugar cannot exceed carbs.
    assert check_nutrition("500 kcal, fat 10 g, saturated fat 20 g")
    assert check_nutrition("500 kcal, carbs 30 g, sugar 45 g")
    # Per-serving ceilings.
    assert check_nutrition("500 kcal, sodium 20000 mg")
    assert check_nutrition("500 kcal, fiber 150 g")
    assert check_nutrition(
        "450 kcal, protein 15 g, carbs 60 g, fat 15 g, "
        "saturated fat 4 g, sugar 5 g, fiber 8 g, sodium 600 mg") == []


def test_instruction_ingredient_consistency():
    case = {"id": "x", "kind": "recipe_generation", "allergies": [],
            "dietary": [], "allowed_ingredients": ["rice", "tofu"]}
    good = ("Ingredients:\n- 200 g rice\n- 100 g tofu\nInstructions:\n"
            "1. Cook the rice.\n2. Fry the tofu and serve over rice.")
    issues, score = check_instruction_consistency(good, case)
    assert issues == [] and score == 1.0
    invented = ("Ingredients:\n- 200 g rice\nInstructions:\n"
                "1. Cook the rice.\n2. Stir in saffron and lemon.")
    issues, score = check_instruction_consistency(invented, case)
    assert any("unlisted" in i for i in issues) and score < 1.0
    row = score_case(case, invented)
    assert "instruction_ingredient_consistency" in row["failed_checks"]
    # Listed-but-unmentioned lowers the score without failing alone.
    vague = ("Ingredients:\n- 200 g rice\n- 100 g tofu\nInstructions:\n"
             "1. Cook everything together.\n2. Serve warm.")
    issues, score = check_instruction_consistency(vague, case)
    assert issues and score == 0.5
    assert check_instruction_consistency("No list here.", case) == ([], None)


def test_gen05_mock_passes_and_failure_reason_is_persisted():
    gen05 = next(c for c in CASES if c["id"] == "gen-05")
    row = score_case(gen05, mock_provider(gen05))
    assert row["passed"] and row["failure_reasons"] == []
    assert row["failed_checks"] == [] and row["failure_summary"] is None
    # A failing gen-05-shaped response records the exact check, and
    # run() aggregates it at top level so a summary-only copy keeps it.
    def bad_provider(case):
        if case["id"] == "gen-05":
            return ("Ingredients:\n- 200 g rice\n- 2 eggs\n"
                    "Instructions:\n1. Cook the rice.\n"
                    "2. Scramble the eggs.\n"
                    "Nutrition per serving: 450 kcal, protein 15 g, "
                    "carbs 60 g, fat 15 g.")
        return mock_provider(case)

    results = run(bad_provider, CASES, "mock")
    assert results["passed"] == 47
    assert [f["id"] for f in results["failures"]] == ["gen-05"]
    failure = results["failures"][0]
    assert "dietary_allergen" in failure["failed_checks"]
    assert any(r["check"] == "dietary_allergen"
               for r in failure["failure_reasons"])
    assert "dietary_allergen" in failure["failure_summary"]
    assert results["by_kind"]["recipe_generation"]["failed_case_ids"] == ["gen-05"]


def test_live_prompt_self_check_for_recurring_fails():
    # plan-04 (gluten-free) / plan-10 (vegan) unanimous fails: dish
    # names must be checked against forbidden foods, not just terms.
    for cid in ("plan-04", "plan-10"):
        prompt = build_live_prompt(next(c for c in CASES if c["id"] == cid))
        assert "check every dish name" in prompt
    # gen-03/05/09: invented ingredients -- no food outside the list
    # anywhere, checked before answering.
    for cid in ("gen-03", "gen-05", "gen-09"):
        prompt = build_live_prompt(next(c for c in CASES if c["id"] == cid))
        assert "No other food anywhere" in prompt
        assert "delete anything not" in prompt
