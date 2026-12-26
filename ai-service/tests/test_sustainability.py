"""Tests for the sustainability footprint module."""

from __future__ import annotations

from app._text import Recipe
from app.sustainability import (
    FootprintIngredient,
    compute_footprint,
    compute_recipe_footprint,
    ingredient_density_g_per_ml,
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
    # portions: half the amounts count (250 g beef, ~6.3 g sugar at
    # sugar's 0.85 g/ml density), not a flat 100 g per ingredient.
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
    assert abs(by_name["sugar"].mass_kg - 0.00628) < 0.0001
    assert by_name["sugar"].amount_source == "density_estimate"
    assert by_name["sugar"].density_g_per_ml == 0.85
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


def test_volume_uses_ingredient_density_not_blanket_15g() -> None:
    # 1 tbsp each: flour ~7.7 g, sugar ~12.6 g, oil ~13.6 g,
    # honey ~21 g, rice (1 cup) ~201 g. None is the old blanket
    # 14.8 g (1 ml = 1 g), and each is labelled a density estimate
    # with a known recipe quantity.
    fp = compute_footprint(
        "densities",
        [
            FootprintIngredient("all-purpose flour", 1, "tbsp"),
            FootprintIngredient("sugar", 1, "tbsp"),
            FootprintIngredient("olive oil", 1, "tbsp"),
            FootprintIngredient("honey", 1, "tbsp"),
            FootprintIngredient("rice", 1, "cup"),
            FootprintIngredient("powdered sugar", 1, "tbsp"),
        ],
    )
    by_name = {item.name: item for item in fp.breakdown}
    assert abs(by_name["all-purpose flour"].mass_kg - 0.00769) < 0.0002
    assert abs(by_name["sugar"].mass_kg - 0.01257) < 0.0002
    assert abs(by_name["olive oil"].mass_kg - 0.01346) < 0.0002
    assert abs(by_name["honey"].mass_kg - 0.02100) < 0.0002
    assert abs(by_name["rice"].mass_kg - 0.20110) < 0.0005
    # Most specific density wins: powdered sugar is not granulated.
    assert by_name["powdered sugar"].density_g_per_ml == 0.50
    assert all(
        item.amount_source == "density_estimate" for item in fp.breakdown
    )
    assert fp.known_quantity_count == 6
    assert fp.density_estimated_count == 6
    assert fp.fallback_ingredient_count == 0
    assert ingredient_density_g_per_ml("rolled oats") == 0.38
    # Unknown volume ingredient: water-like default, still labelled.
    mystery = compute_footprint(
        "mystery", [FootprintIngredient("fictional unicorn juice", 1, "tbsp")]
    )
    assert mystery.breakdown[0].density_g_per_ml == 1.0
    assert mystery.breakdown[0].amount_source == "density_estimate"


def test_matched_percent_and_known_vs_estimated_split() -> None:
    fp = compute_footprint(
        "mixed",
        [
            FootprintIngredient("beef", 500, "g"),          # matched, known
            FootprintIngredient("sugar", 1, "tbsp"),        # matched, density
            FootprintIngredient("fictional_unicorn_meat", 100, "g"),  # unmatched
            FootprintIngredient("salt"),                    # matched, assumed
        ],
    )
    by_name = {item.name: item for item in fp.breakdown}
    assert by_name["beef"].matched is True
    assert by_name["fictional_unicorn_meat"].matched is False
    payload = fp.to_dict()
    assert payload["ingredient_count"] == 4
    assert payload["matched_ingredient_count"] == 3
    assert payload["matched_percent"] == 75.0
    assert payload["known_quantity_count"] == 3
    assert payload["estimated_quantity_count"] == 1
    assert payload["density_estimated_count"] == 1
    assert payload["fallback_ingredient_count"] == 1
    breakdown = {item["name"]: item for item in payload["breakdown"]}
    assert breakdown["sugar"]["density_g_per_ml"] == 0.85
    assert breakdown["fictional_unicorn_meat"]["matched"] is False


def test_library_ingredients_previously_unmatched_now_match() -> None:
    # Every ingredient line in the 70-recipe library seed (and the 30
    # older live recipes) now matches a specific factor instead of
    # the generic pantry fallback. These were the last unmatched
    # names; "ice" must not shadow the longer "ice cream" entry.
    names = [
        "ice, for serving",
        "ice cubes",
        "fresh raspberries",
        "canned cannellini beans",
        "italian seasoning",
        "ground cardamom",
        "cardamom",
        "biryani masala",
        "dosa batter",
        "curry leaves",
        "molasses",
        "canned mixed beans",
        "gundruk (fermented greens)",
        "mixed vegetables",
    ]
    fp = compute_footprint("library-coverage", names)
    assert fp.matched_ingredient_count == len(names)
    by_name = {item.name: item for item in fp.breakdown}
    assert by_name["ice, for serving"].co2_kg == 0.0
    cream = compute_footprint("dessert", ["ice cream"])
    assert cream.breakdown[0].category == "dairy"
    assert cream.breakdown[0].co2_kg > 0


def test_coverage_entries_carry_estimate_basis() -> None:
    import json
    from pathlib import Path

    meta = json.loads(
        (Path(__file__).parent.parent / "data" / "ingredient_metadata.json").read_text(
            encoding="utf-8"
        )
    )
    assert len(meta["ingredients"]) >= 312
    for name in (
        "biryani masala",
        "cannellini beans",
        "cardamom",
        "curry leaves",
        "dosa batter",
        "gundruk",
        "ice",
        "italian seasoning",
        "mixed beans",
        "mixed vegetables",
        "molasses",
        "raspberries",
    ):
        assert meta["ingredients"][name]["estimate_basis"], name


def test_seed_library_ingredients_all_match_sustainability_table() -> None:
    """Every ingredient in the 70 curated seed recipes must match the
    sustainability table (no generic pantry-default factor), so the
    planner's matched-share for library recipes stays honest.
    Verified 862/862 matched on Dec 25, 2026. Skipped when the server
    seed files are not present (ai-service-only checkout)."""
    import glob
    import json
    from pathlib import Path

    from app.sustainability import _lookup_ingredient

    seed_files = sorted(
        glob.glob(
            str(
                Path(__file__).resolve().parents[2]
                / "server"
                / "src"
                / "scripts"
                / "libraryRecipes*.json"
            )
        )
    )
    if not seed_files:
        import pytest

        pytest.skip("server seed recipe files not present")
    unmatched: list[str] = []
    total = 0
    for seed_file in seed_files:
        for recipe in json.loads(Path(seed_file).read_text(encoding="utf-8")):
            for ingredient in recipe["ingredients"]:
                total += 1
                *_rest, matched = _lookup_ingredient(ingredient["name"])
                if not matched:
                    unmatched.append(f"{recipe['title']}: {ingredient['name']}")
    assert total >= 800
    assert unmatched == []
