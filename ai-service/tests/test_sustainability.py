"""Tests for the sustainability footprint module."""

from __future__ import annotations

from app._text import Recipe
from app.sustainability import (
    FootprintIngredient,
    compute_footprint,
    compute_recipe_footprint,
    summarize_week,
)


def _recipe(rid: str, ings: tuple[str, ...]) -> Recipe:
    return Recipe(
        recipe_id=rid,
        title=rid.replace("-", " ").title(),
        ingredients=ings,
        tags=("dinner",),
        cuisine=None,
    )


def test_compute_recipe_footprint_known_ingredients() -> None:
    r = _recipe("beef-bowl", ("beef", "rice", "onion"))
    fp = compute_recipe_footprint(r)
    assert fp.recipe_id == "beef-bowl"
    # Beef should dominate emissions, pushing the recipe well above 1 kg CO2.
    assert fp.co2_kg > 1.0
    # Eco score is 0-1 and beef is firmly on the high-emission side.
    assert 0.0 <= fp.eco_score <= 1.0
    assert fp.cost_usd > 0
    assert any(item.category == "meat" for item in fp.breakdown)


def test_compute_recipe_footprint_vegetarian_better_than_beef() -> None:
    veg = compute_recipe_footprint(_recipe("veg-bowl", ("lentil", "tomato", "rice", "spinach")))
    beef = compute_recipe_footprint(_recipe("beef-bowl", ("beef", "rice", "tomato")))
    assert veg.co2_kg < beef.co2_kg
    assert veg.eco_score > beef.eco_score


def test_compute_recipe_footprint_unknown_falls_back_to_default() -> None:
    fp = compute_recipe_footprint(_recipe("mystery", ("fictional_unicorn_meat",)))
    # Falls back to defaults; still produces a sensible non-zero footprint.
    assert fp.co2_kg > 0
    assert fp.cost_usd > 0


def test_summarize_week_sums_components() -> None:
    fps = [
        compute_recipe_footprint(_recipe("a", ("tomato", "rice"))),
        compute_recipe_footprint(_recipe("b", ("chicken", "broccoli"))),
    ]
    summary = summarize_week(fps)
    assert summary["meals"] == 2
    assert summary["co2_kg"] > 0
    assert summary["cost_usd"] > 0
    assert 0.0 <= summary["eco_score"] <= 1.0


def test_summarize_week_handles_empty() -> None:
    summary = summarize_week([])
    assert summary == {"co2_kg": 0.0, "cost_usd": 0.0, "eco_score": 0.0, "meals": 0}


def test_actual_quantities_scale_by_portions_over_servings() -> None:
    # 500 g beef + 1 tbsp sugar in a 4-serving recipe, cooking 2
    # portions: half the amounts count (250 g beef, ~7.4 g sugar),
    # not a flat 100 g per ingredient.
    fp = compute_footprint(
        "stew",
        [
            FootprintIngredient("beef", 500, "g"),
            FootprintIngredient("sugar", 1, "tbsp"),
        ],
        servings=4,
        portions=2,
    )
    by_name = {item.name: item for item in fp.breakdown}
    assert by_name["beef"].mass_kg == 0.25
    assert by_name["beef"].amount_source == "recipe_quantity"
    assert abs(by_name["sugar"].mass_kg - 0.0074) < 0.0001
    assert fp.fallback_ingredient_count == 0
    # Cooking the full recipe (portions defaults to servings) counts
    # the amounts exactly as written.
    full = compute_footprint(
        "stew", [FootprintIngredient("beef", 500, "g")], servings=4
    )
    assert full.breakdown[0].mass_kg == 0.5
    assert full.portions == 4


def test_missing_quantity_uses_labelled_100g_fallback_scaled() -> None:
    fp = compute_footprint(
        "soup",
        [FootprintIngredient("salt"), FootprintIngredient("egg", 2, "pcs")],
        servings=4,
        portions=2,
    )
    by_name = {item.name: item for item in fp.breakdown}
    # Assumed 100 g in the full recipe, halved for 2 of 4 servings.
    assert by_name["salt"].mass_kg == 0.05
    assert by_name["salt"].amount_source == "assumed_100g"
    # Counted pieces use a typical piece weight (egg ~50 g), scaled.
    assert by_name["egg"].mass_kg == 0.05
    assert by_name["egg"].amount_source == "assumed_piece_weight"
    assert fp.fallback_ingredient_count == 2
    payload = fp.to_dict()
    assert payload["fallback_ingredient_count"] == 2
    assert payload["ingredient_count"] == 2


def test_eco_score_is_per_portion_not_per_batch() -> None:
    ingredients = [FootprintIngredient("lentils", 400, "g")]
    one = compute_footprint("dal", ingredients, servings=4, portions=1)
    four = compute_footprint("dal", ingredients, servings=4, portions=4)
    assert four.co2_kg == one.co2_kg * 4
    assert four.eco_score == one.eco_score


def test_two_vs_three_servings_scale_proportionally() -> None:
    # Regression: CO2 and cost use actual quantities and scale with
    # servings cooked — 3 servings is exactly 1.5x 2 servings of the
    # same 4-serving recipe, per-ingredient and in total.
    ingredients = [
        FootprintIngredient("beef", 500, "g"),
        FootprintIngredient("rice", 2, "cup"),
        FootprintIngredient("egg", 4, "pcs"),
    ]
    two = compute_footprint("stew", ingredients, servings=4, portions=2)
    three = compute_footprint("stew", ingredients, servings=4, portions=3)
    assert abs(three.co2_kg - two.co2_kg * 1.5) < 1e-9
    assert abs(three.cost_usd - two.cost_usd * 1.5) < 1e-9
    two_by_name = {item.name: item for item in two.breakdown}
    for item in three.breakdown:
        assert abs(item.mass_kg - two_by_name[item.name].mass_kg * 1.5) < 1e-9
        assert abs(item.co2_kg - two_by_name[item.name].co2_kg * 1.5) < 1e-9
    # Eco score is per portion, so it does not change with servings.
    assert three.eco_score == two.eco_score
