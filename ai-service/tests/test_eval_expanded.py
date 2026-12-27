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
    check_dietary,
    check_invented_ingredients,
    check_nutrition,
    check_quantities,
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
