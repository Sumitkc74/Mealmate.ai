"""Allergen/diet screening of substitutes and generated recipes, plus
targeted branch coverage for small backend modules.

The cases here are the failure modes screening exists for: a substitute
that itself contains the allergen (pecorino for parmesan, worcestershire
for soy sauce), a substitute that breaks a hard diet (Greek yogurt for
a vegan), and a generated recipe that hides the allergen in its steps
instead of its ingredient list. Equally, explicitly safe labels
("gluten-free flour", "egg-free mayonnaise") must not be blocked.
"""

from __future__ import annotations

import pytest

from app._text import allergen_term_matches
from app.knowledge_graph import get_knowledge_graph
from app.recipe_gen import _violates_allergy, _violates_dietary
from app.schemas import GeneratedIngredient, GeneratedRecipe
from app.sustainability import FootprintIngredient, compute_footprint

# ---------------------------------------------------------------------------
# Matcher: implied allergens and explicit negations
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    ("term", "ingredient"),
    [
        ("cheese", "pecorino romano"),
        ("cheese", "gruyere"),
        ("anchovy", "worcestershire sauce"),
        ("fish", "worcestershire sauce"),
        ("hazelnut", "nutella"),
        ("milk", "nutella"),
        ("tahini", "hummus"),
        ("egg", "aioli"),
        ("butter", "croissant"),
        ("almond", "marzipan"),
        ("soy", "shoyu"),
    ],
)
def test_implied_allergen_foods_match(term: str, ingredient: str) -> None:
    assert allergen_term_matches(term, ingredient)


@pytest.mark.parametrize(
    ("term", "ingredient"),
    [
        ("gluten", "1:1 gluten-free baking blend (with xanthan gum)"),
        ("flour", "gluten-free flour"),
        ("flour", "oat flour (certified gluten-free)"),
        ("cheese", "dairy-free cheese"),
        ("egg", "egg-free mayonnaise"),
        ("mayonnaise", "egg-free mayonnaise"),
        ("peanut", "no peanut"),
        ("soy", "coconut aminos, free from soy and wheat"),
        ("wheat", "coconut aminos, free from soy and wheat"),
        ("sugar", "sugar-free jam"),
        ("egg", "egg substitute"),
        ("butter", "instead of butter, use olive oil"),
    ],
)
def test_explicitly_safe_labels_do_not_match(term: str, ingredient: str) -> None:
    assert not allergen_term_matches(term, ingredient)


def test_negation_does_not_hide_a_real_second_occurrence() -> None:
    assert allergen_term_matches("cheese", "cheese and dairy-free cheese")
    assert allergen_term_matches("peanut", "peanut-free kitchen, add peanut oil")


# ---------------------------------------------------------------------------
# Substitutes: screened against allergens AND hard diets
# ---------------------------------------------------------------------------

def _subs(ingredient: str, **kwargs: object) -> list[str]:
    return [s.substitute for s in get_knowledge_graph().find_substitutes(ingredient, **kwargs)]  # type: ignore[arg-type]


def test_dairy_allergy_blocks_pecorino_substitute() -> None:
    subs = _subs("parmesan cheese", avoid_allergens=["dairy"])
    assert not any("pecorino" in s for s in subs)
    assert any("nutritional yeast" in s for s in subs)


def test_fish_allergy_and_vegetarian_diet_block_worcestershire() -> None:
    assert not any(
        "worcestershire" in s.lower()
        for s in _subs("soy sauce", avoid_allergens=["fish"])
    )
    assert not any(
        "worcestershire" in s.lower()
        for s in _subs("soy sauce", dietary_preferences=["vegetarian"])
    )
    # Tamari is still fine for a vegetarian; coconut aminos for soy-free.
    assert any("tamari" in s for s in _subs("soy sauce", dietary_preferences=["vegetarian"]))


def test_vegan_diet_blocks_dairy_substitutes() -> None:
    subs = _subs("sour cream", dietary_preferences=["vegan"])
    assert not any("yogurt" in s.lower() for s in subs)
    assert any("cashew" in s for s in subs)
    # Soft preferences never filter.
    assert _subs("sour cream", dietary_preferences=["keto"]) == _subs("sour cream")


def test_gluten_free_diet_keeps_labelled_gluten_free_flour_substitutes() -> None:
    subs = _subs("all-purpose flour", dietary_preferences=["gluten-free"])
    assert any("gluten-free baking blend" in s for s in subs)
    assert any("oat flour" in s for s in subs)
    # Almond flour is gluten-free too, but not for a tree-nut allergy.
    assert not any(
        "almond flour" in s
        for s in _subs("all-purpose flour", avoid_allergens=["tree-nuts"])
    )


def test_notes_instruction_blocks_substitute_but_comparison_does_not() -> None:
    # Almond flour's notes say "requires extra egg": never offer it to
    # an egg-allergic or vegan user.
    assert not any(
        "almond flour" in s
        for s in _subs("all-purpose flour", avoid_allergens=["eggs"])
    )
    assert not any(
        "almond flour" in s
        for s in _subs("all-purpose flour", dietary_preferences=["vegan"])
    )
    # Aquafaba "whips like egg whites" is a comparison, not an
    # instruction: it stays available to egg-allergic vegans.
    assert any(
        "aquafaba" in s
        for s in _subs(
            "egg", avoid_allergens=["eggs"], dietary_preferences=["vegan"]
        )
    )


def test_unknown_ingredient_and_complements_branches() -> None:
    kg = get_knowledge_graph()
    assert kg.find_substitutes("unobtainium") == []
    assert kg.get_flavor_complements("unobtainium") == []
    assert kg.get_flavor_complements("egg")
    enriched = kg.enrich_recipe({"ingredients": ["egg", "unobtainium"]})
    assert enriched["kg_functional_roles"]
    summary = kg.get_summary()
    assert summary["node_count"] >= 10
    assert summary["allergen_classes"] == 12


# ---------------------------------------------------------------------------
# Generated recipes: title/description/steps are screened too
# ---------------------------------------------------------------------------

def _generated(
    ingredients: list[str],
    *,
    title: str = "Test Dish",
    description: str = "",
    instructions: list[str] | None = None,
) -> GeneratedRecipe:
    return GeneratedRecipe(
        title=title,
        description=description,
        ingredients=[GeneratedIngredient(name=n) for n in ingredients],
        instructions=instructions or ["Mix and cook."],
        prep_time=10,
        cook_time=10,
        servings=2,
    )


def test_allergen_hidden_in_instructions_is_blocked() -> None:
    recipe = _generated(
        ["rice", "tomato"],
        instructions=["Cook the rice.", "Serve with grated parmesan."],
    )
    assert _violates_allergy(recipe, ["dairy"]) is not None


def test_allergen_hidden_in_title_and_description_is_blocked() -> None:
    assert _violates_allergy(_generated(["rice"], title="Peanut Noodles"), ["peanuts"])
    recipe = _generated(["rice"], description="Finished with a peanut sauce.")
    assert _violates_allergy(recipe, ["peanuts"]) is not None


def test_negated_and_texture_mentions_in_steps_pass() -> None:
    recipe = _generated(
        ["rice", "coconut milk"],
        instructions=[
            "Stir until creamy.",
            "This is a peanut-free dish; instead of butter, use oil.",
        ],
    )
    assert _violates_allergy(recipe, ["dairy", "peanuts"]) is None
    assert _violates_dietary(recipe, ["vegan"]) is None


def test_hard_diet_violation_in_steps_is_blocked() -> None:
    recipe = _generated(
        ["rice", "beans"],
        instructions=["Cook.", "Top with a fried egg."],
    )
    bad = _violates_dietary(recipe, ["vegan"])
    assert bad is not None and bad[1] == "vegan"


# ---------------------------------------------------------------------------
# Sustainability: common ingredients get specific, labelled factors
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "name",
    [
        "vegetable oil", "water", "potato", "potatoes, cubed", "chicken",
        "couscous", "shallots, minced", "bay leaves", "instant yeast",
        "raisins", "tempeh", "paneer", "coffee", "chocolate", "apple",
        "green beans", "sausage", "prawns", "oat milk", "peanut butter",
    ],
)
def test_common_ingredients_match_specific_factor(name: str) -> None:
    fp = compute_footprint("x", [name])
    assert fp.breakdown[0].matched, name


def test_water_and_oil_factors_are_specific_not_generic() -> None:
    fp = compute_footprint("x", ["water", "vegetable oil", "olive oil"])
    by_name = {i.name: i for i in fp.breakdown}
    # 100 g fallback each: water ~0, vegetable oil below olive oil,
    # neither at the generic pantry factor (0.15 kg CO2 per 100 g).
    assert by_name["water"].co2_kg == 0.0
    assert 0 < by_name["vegetable oil"].co2_kg < by_name["olive oil"].co2_kg
    assert by_name["vegetable oil"].category == "oil"


def test_new_entries_carry_estimate_basis() -> None:
    import json
    from pathlib import Path

    meta = json.loads(
        (Path(__file__).parent.parent / "data" / "ingredient_metadata.json").read_text()
    )
    assert len(meta["ingredients"]) >= 290
    for name in ("vegetable oil", "potato", "coffee", "water"):
        assert meta["ingredients"][name]["estimate_basis"]


def test_piece_weight_and_unknown_unit_branches() -> None:
    fp = compute_footprint(
        "x",
        [
            FootprintIngredient("salt", 1, "pinch"),
            FootprintIngredient("garlic", 2, "cloves"),
            FootprintIngredient("tomatoes", 1, "can"),
            FootprintIngredient("onion", 2, "whole"),
            FootprintIngredient("lemon", 1, "whole"),
            FootprintIngredient("mystery", 2, "scoops"),
            FootprintIngredient("", 1, "g"),
        ],
    )
    by_name = {i.name: i for i in fp.breakdown}
    assert by_name["salt"].mass_kg == pytest.approx(0.0005)
    assert by_name["garlic"].mass_kg == pytest.approx(0.008)
    assert by_name["tomatoes"].mass_kg == pytest.approx(0.4)
    assert by_name["onion"].mass_kg == pytest.approx(0.3)
    assert by_name["lemon"].mass_kg == pytest.approx(0.1)
    assert by_name["mystery"].amount_source == "assumed_100g"
    assert "" not in by_name


def test_eco_score_extremes() -> None:
    green = compute_footprint("x", [FootprintIngredient("lentils", 100, "g")])
    heavy = compute_footprint("x", [FootprintIngredient("beef", 500, "g")])
    assert green.eco_score == 1.0
    assert heavy.eco_score == 0.0


# ---------------------------------------------------------------------------
# Branch coverage: dietary helpers, cache decorator, experiments
# ---------------------------------------------------------------------------

def test_dietary_helper_branches() -> None:
    from app.dietary import dietary_conflict, parse_search_intent, within_max_total_minutes

    assert dietary_conflict(["", "rice"], ["vegan"]) is None
    assert dietary_conflict(["rice"], ["keto"]) is None
    prefs, minutes = parse_search_intent("quick vegan dinner under 20 minutes")
    assert prefs == ["vegan"] and minutes == 20
    prefs, minutes = parse_search_intent("fast lunch")
    assert prefs == [] and minutes == 30
    assert within_max_total_minutes(None, None, ["quick"], 30)
    assert not within_max_total_minutes(None, None, [], 30)
    assert within_max_total_minutes(90, 0, ["quick"], 30) is False
    assert within_max_total_minutes(90, 0, None, None) is True


def test_cache_decorator_and_env_branches(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import cache as cache_mod

    monkeypatch.setenv("LLM_CACHE_TTL_SECONDS", "not-a-number")
    monkeypatch.setenv("LLM_CACHE_MAX_ENTRIES", "nope")
    assert cache_mod._ttl_seconds() == 900
    assert cache_mod._max_entries() == 512

    calls = {"n": 0}

    @cache_mod.cached("test-screening-bucket")
    def compute(x: int) -> int | None:
        calls["n"] += 1
        return x * 2 if x else None

    assert compute(3) == 6
    assert compute(3) == 6  # served from cache
    assert calls["n"] == 1
    assert compute(0) is None  # None is never cached
    assert compute(0) is None
    assert calls["n"] == 3
    snapshot = cache_mod.caches_snapshot()
    assert snapshot["test-screening-bucket"]["entries"] == 1
    cache_mod.clear_all_caches()
    assert cache_mod.caches_snapshot()["test-screening-bucket"]["entries"] == 0


def test_experiment_manager_branches() -> None:
    from app.experiments import Experiment, ExperimentManager, Variant

    manager = ExperimentManager()
    assert manager.assign("no-such-experiment", "user-1") is None
    assert manager.get_experiment("no-such-experiment") is None
    variant = manager.assign("recommender_algorithm_v2", "user-1")
    assert variant is not None
    # Deterministic assignment for the same user.
    assert manager.assign("recommender_algorithm_v2", "user-1") == variant
    manager.record_conversion("recommender_algorithm_v2", variant.name, "recipe_cooked")
    single = Experiment(
        name="single", description="d",
        variants=[Variant(name="only", weight=1, config={})], active=True,
    )
    assert single.assign_variant("anyone").name == "only"


def test_agent_heuristic_substitutes_respect_hard_diet() -> None:
    from app.agent import CulinaryAgent

    agent = CulinaryAgent.__new__(CulinaryAgent)
    result = agent._heuristic_fallback(
        "What can I substitute for butter?", None, None, ["vegan"]
    )
    assert "ghee" not in result.response.lower()
    assert "olive oil" in result.response.lower()
