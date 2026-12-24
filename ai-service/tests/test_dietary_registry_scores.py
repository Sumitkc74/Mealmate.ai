"""Sections 1-2: canonical registry, hard dietary constraints,
relevance vs availability scores, AI recipe constraint validation."""

from __future__ import annotations

import json

from app._text import Recipe, ingredient_names_match
from app.dietary import dietary_conflict, hard_dietary_terms
from app.ingredient_registry import (
    canonical_ingredient_id,
    resolve_ingredient,
    same_ingredient,
)
from app.recommender import RecommenderService


def _service() -> RecommenderService:
    s = RecommenderService()
    s.fit(
        [
            Recipe("tofu-stir", "Tofu Stir Fry", ("tofu", "scallion", "soy sauce", "rice"), ("vegan",), "asian"),
            Recipe("fish-dish", "Grilled Fish", ("fish", "lemon", "butter"), (), "western"),
            Recipe("chicken-dish", "Chicken Rice", ("chicken breast", "rice", "garlic"), (), "western"),
            Recipe("eggplant-dish", "Eggplant Curry", ("eggplant", "coconut milk", "rice"), ("vegan",), "indian"),
        ]
    )
    return s


# --- canonical registry -------------------------------------------------

def test_registry_ids_and_aliases():
    assert canonical_ingredient_id("Scallions") == "green-onion"
    assert canonical_ingredient_id("spring onion") == "green-onion"
    assert canonical_ingredient_id("aubergine") == canonical_ingredient_id("eggplant")
    assert same_ingredient("garbanzo beans", "chickpea")
    entry = resolve_ingredient("scallion")
    assert entry.id == "green-onion"
    assert "scallion" in entry.aliases


def test_tofu_is_not_fish():
    assert canonical_ingredient_id("tofu") != canonical_ingredient_id("fish")
    assert not same_ingredient("tofu", "fish")
    assert not ingredient_names_match("tofu", "fish")
    assert not ingredient_names_match("fish", "tofu stir fry")
    # A fish allergy / vegetarian diet must not treat tofu as fish,
    # and a pantry with tofu must not count a fish recipe as covered.
    assert dietary_conflict(["tofu"], ["vegetarian"]) is None
    results = _service().recommend(
        ingredients=["tofu"], dietary_preferences=[], top_k=4
    )
    fish = next((r for r in results if r.recipe_id == "fish-dish"), None)
    if fish is not None:
        assert fish.matched_ingredients == []
        assert fish.availability_score == 0


# --- hard dietary constraints --------------------------------------------

def test_hard_diets_vs_soft_preferences():
    assert set(hard_dietary_terms(["vegan", "keto", "low-carb", "Gluten-Free"])) == {
        "vegan",
        "Gluten-Free",
    }
    assert dietary_conflict(["chicken breast"], ["vegan"]) == ("chicken breast", "vegan")
    assert dietary_conflict(["salmon"], ["vegetarian"]) is not None
    assert dietary_conflict(["salmon"], ["pescatarian"]) is None
    assert dietary_conflict(["beef"], ["pescatarian"]) is not None
    # Plant foods that merely sound like animal foods stay allowed.
    assert dietary_conflict(["eggplant", "coconut milk", "peanut butter", "coconut cream"], ["vegan"]) is None
    assert dietary_conflict(["almond flour", "rice"], ["gluten-free"]) is None
    assert dietary_conflict(["pasta"], ["gluten-free"]) is not None
    # Soft preferences never hard-filter.
    assert dietary_conflict(["pasta", "cheese"], ["keto", "mediterranean"]) is None


def test_recommend_hard_diet_excludes_and_scores_are_separate():
    results = _service().recommend(
        ingredients=["tofu", "green onion", "rice"],
        dietary_preferences=["vegan"],
        top_k=4,
    )
    ids = {r.recipe_id for r in results}
    assert "fish-dish" not in ids and "chicken-dish" not in ids
    tofu = next(r for r in results if r.recipe_id == "tofu-stir")
    # scallion in the recipe matches green onion in the pantry (alias),
    # so 3 of 4 ingredients are available; relevance is its own score.
    assert tofu.availability_score == 0.75
    assert tofu.relevance_score is not None and 0 < tofu.relevance_score <= 1
    assert tofu.missing_ingredients == ["soy sauce"]
    assert "still need soy sauce" in tofu.reason


def test_search_and_similar_respect_hard_diet_and_allergies():
    s = _service()
    hits = s.search("rice", top_k=4, dietary_preferences=["vegan"])
    assert {r.recipe_id for r in hits} <= {"tofu-stir", "eggplant-dish"}
    similar = s.similar("tofu-stir", top_k=4, allergies=["fish"], dietary_preferences=["vegan"])
    assert all(r.recipe_id not in {"fish-dish", "chicken-dish"} for r in similar)


# --- AI recipe validation vs constraints ----------------------------------

def _payload(*ingredients: str) -> str:
    return json.dumps(
        {
            "title": "Test Dish",
            "ingredients": [{"name": n} for n in ingredients],
            "instructions": ["Cook it."],
            "prep_time": 5,
            "cook_time": 10,
            "servings": 2,
        }
    )


def test_generated_recipe_dietary_violation_retries_then_succeeds(monkeypatch):
    from app import recipe_gen
    from app.schemas import GenerateRecipeRequest

    replies = iter([_payload("chicken breast", "rice"), _payload("tofu", "rice")])
    prompts: list[str] = []

    def fake_generate(**kwargs):
        prompts.append(kwargs["user"])
        return next(replies)

    monkeypatch.setattr(recipe_gen.gemini, "is_available", lambda: True)
    monkeypatch.setattr(recipe_gen.gemini, "generate_text", fake_generate)
    monkeypatch.setattr(recipe_gen, "_fetch_wikipedia_image_with_credit", lambda q: None)
    monkeypatch.setattr(recipe_gen, "_fetch_commons_image_with_credit", lambda q: None)
    result = recipe_gen.generate(
        GenerateRecipeRequest(query="rice bowl", dietary_preferences=["vegan"])
    )
    assert result.success is True
    assert len(prompts) == 2
    assert "CORRECTION" in prompts[1] and "vegan" in prompts[1]


def test_generated_recipe_still_violating_after_retry_is_rejected(monkeypatch):
    from app import recipe_gen
    from app.schemas import GenerateRecipeRequest

    monkeypatch.setattr(recipe_gen.gemini, "is_available", lambda: True)
    monkeypatch.setattr(
        recipe_gen.gemini, "generate_text", lambda **kw: _payload("milk", "flour")
    )
    result = recipe_gen.generate(
        GenerateRecipeRequest(query="pancakes", allergies=["dairy"])
    )
    assert result.success is False
    assert result.recipe is None
    assert "allergy list" in (result.message or "")


def test_allergy_check_is_per_ingredient_not_joined(monkeypatch):
    # "coconut" + "milk" as separate ingredients is real milk, not
    # coconut milk — the old joined-haystack check missed this.
    from app.recipe_gen import _violates_allergy
    from app.schemas import GeneratedIngredient, GeneratedRecipe

    recipe = GeneratedRecipe(
        title="Test",
        ingredients=[GeneratedIngredient(name="coconut"), GeneratedIngredient(name="milk")],
        instructions=["Mix."],
        prep_time=1,
        cook_time=1,
        servings=1,
    )
    assert _violates_allergy(recipe, ["dairy"]) is not None


def test_sustainability_lookup_uses_registry_aliases():
    from app.sustainability import _lookup_ingredient

    # scallion scores as green onion, aubergine as eggplant — same
    # category/factors, not the unknown-ingredient default.
    assert _lookup_ingredient("scallion") == _lookup_ingredient("green onion")
    assert _lookup_ingredient("aubergine") == _lookup_ingredient("eggplant")
    # tofu and fish keep their own (very different) factors.
    assert _lookup_ingredient("tofu") != _lookup_ingredient("salmon")
