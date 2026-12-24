"""Sustainability scoring for recipes.

Computes **CO2-equivalent emissions (kg)**, **estimated cost (USD)** and a
normalised **eco score (0-1, higher is greener)** by joining each recipe's
ingredient list against a curated lookup table sourced from peer-reviewed
emission datasets (Poore & Nemecek 2018; Our World in Data, 2023).

Quantities: when the caller supplies an ingredient's quantity and unit
(the planner does, from the saved recipe), the actual amount is used,
scaled by ``portions / servings`` — the servings the user plans to cook
over the servings the recipe as written makes, the same scaling grocery
amounts use. Weight units convert exactly; volume units are treated as
roughly the same number of grams (1 ml ≈ 1 g), so a tablespoon of sugar
counts as about 15 g, not a flat 100 g. Count units (2 eggs, 4 cloves)
use a typical piece weight. Only an ingredient with no usable quantity
falls back to an assumed 100 g in the full recipe (scaled the same way);
every breakdown line is labelled with which of these produced its mass
(``amount_source``) so the UI can say how much of the total is assumed.

This module is intentionally dependency-light (pure stdlib) so it stays
fast and works offline. Unknown ingredients fall back to a sensible
"pantry default" factor so a missing entry never breaks the pipeline.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Iterable, Literal, Union

from ._text import Recipe, normalize, stemmed_tokens
from .ingredient_registry import canonical_name

METADATA_PATH = Path(__file__).resolve().parent.parent / "data" / "ingredient_metadata.json"

#: How an ingredient's mass was derived, surfaced to the UI so assumed
#: amounts are labelled instead of presented as measured.
AmountSource = Literal["recipe_quantity", "assumed_piece_weight", "assumed_100g"]


@dataclass(frozen=True)
class FootprintIngredient:
    """One ingredient as written in a recipe (quantity for the full recipe)."""

    name: str
    quantity: float | None = None
    unit: str | None = None


@dataclass(frozen=True)
class IngredientFootprint:
    name: str
    category: str
    co2_kg: float
    cost_usd: float
    #: Edible mass counted, after portions/servings scaling.
    mass_kg: float = 0.1
    amount_source: AmountSource = "assumed_100g"


@dataclass(frozen=True)
class RecipeFootprint:
    recipe_id: str
    co2_kg: float
    cost_usd: float
    eco_score: float  # 0.0 (worst) .. 1.0 (best), from the per-portion CO2
    breakdown: tuple[IngredientFootprint, ...]
    categories: tuple[str, ...]
    #: Servings the recipe as written makes, and servings being cooked.
    servings: float = 1.0
    portions: float = 1.0

    @property
    def fallback_ingredient_count(self) -> int:
        """Ingredients whose mass was assumed, not taken from the recipe."""
        return sum(1 for item in self.breakdown if item.amount_source != "recipe_quantity")

    def to_dict(self) -> dict[str, object]:
        return {
            "recipe_id": self.recipe_id,
            "co2_kg": round(self.co2_kg, 3),
            "cost_usd": round(self.cost_usd, 2),
            "eco_score": round(self.eco_score, 3),
            "categories": list(self.categories),
            "servings": self.servings,
            "portions": self.portions,
            "ingredient_count": len(self.breakdown),
            "fallback_ingredient_count": self.fallback_ingredient_count,
            "breakdown": [
                {
                    "name": item.name,
                    "category": item.category,
                    "co2_kg": round(item.co2_kg, 3),
                    "cost_usd": round(item.cost_usd, 2),
                    "mass_kg": round(item.mass_kg, 4),
                    "amount_source": item.amount_source,
                }
                for item in self.breakdown
            ],
        }


@lru_cache(maxsize=1)
def _load_metadata() -> dict[str, object]:
    with METADATA_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def _lookup_ingredient(name: str) -> tuple[str, float, float, float]:
    """Return ``(category, co2_kg_per_kg, cost_usd_per_kg, serving_kg)``."""
    meta = _load_metadata()
    defaults = meta["defaults"]  # type: ignore[index]
    ingredients: dict[str, dict] = meta["ingredients"]  # type: ignore[assignment,index]
    categories: dict[str, dict] = meta["categories"]  # type: ignore[assignment,index]

    # Canonical registry name first (scallion -> green onion,
    # aubergine -> eggplant) so aliases score as the same food.
    norm = canonical_name(name)

    entry = ingredients.get(norm) or ingredients.get(normalize(name))
    if entry is None:
        # Forgiving match on whole words only, longest key first, so
        # "egg" never matches "eggplant" (or vice versa) while
        # "chicken" still matches "chicken breast".
        norm_tokens = stemmed_tokens(norm)
        best: tuple[int, dict] | None = None
        for key, value in ingredients.items():
            key_tokens = stemmed_tokens(key)
            if not key_tokens:
                continue
            short, long = (
                (key_tokens, norm_tokens)
                if len(key_tokens) <= len(norm_tokens)
                else (norm_tokens, key_tokens)
            )
            n = len(short)
            if any(long[i : i + n] == short for i in range(len(long) - n + 1)):
                if best is None or len(key_tokens) > best[0]:
                    best = (len(key_tokens), value)
        if best is not None:
            entry = best[1]

    if entry is None:
        return (
            str(defaults["category"]),
            float(defaults["co2_kg_per_kg"]),
            float(defaults["cost_usd_per_kg"]),
            float(defaults["default_serving_kg"]),
        )

    category = str(entry.get("category", defaults["category"]))
    cat_defaults = categories.get(category, {})
    co2 = float(entry.get("co2_kg_per_kg", cat_defaults.get("co2_kg_per_kg", defaults["co2_kg_per_kg"])))
    cost = float(entry.get("cost_usd_per_kg", cat_defaults.get("cost_usd_per_kg", defaults["cost_usd_per_kg"])))
    serving = float(entry.get("default_serving_kg", defaults["default_serving_kg"]))
    return category, co2, cost, serving


# Kilograms per weight unit.
_WEIGHT_KG: dict[str, float] = {
    "mg": 0.000001,
    "g": 0.001,
    "gm": 0.001,
    "gms": 0.001,
    "gram": 0.001,
    "grams": 0.001,
    "kg": 1.0,
    "kilogram": 1.0,
    "kilograms": 1.0,
    "oz": 0.0283495,
    "ounce": 0.0283495,
    "ounces": 0.0283495,
    "lb": 0.453592,
    "lbs": 0.453592,
    "pound": 0.453592,
    "pounds": 0.453592,
}

# Millilitres per volume unit; mass is approximated as 1 ml ≈ 1 g.
_VOLUME_ML: dict[str, float] = {
    "ml": 1.0,
    "mls": 1.0,
    "milliliter": 1.0,
    "milliliters": 1.0,
    "millilitre": 1.0,
    "millilitres": 1.0,
    "l": 1000.0,
    "liter": 1000.0,
    "liters": 1000.0,
    "litre": 1000.0,
    "litres": 1000.0,
    "cup": 236.588,
    "cups": 236.588,
    "tbsp": 14.787,
    "tbs": 14.787,
    "tbsps": 14.787,
    "tablespoon": 14.787,
    "tablespoons": 14.787,
    "tsp": 4.929,
    "tsps": 4.929,
    "teaspoon": 4.929,
    "teaspoons": 4.929,
    "fl oz": 29.5735,
    "floz": 29.5735,
    "fluid ounce": 29.5735,
    "fluid ounces": 29.5735,
}

# Units that count pieces; the mass per piece is a typical-weight guess.
_COUNT_UNITS = {
    "",
    "pc",
    "pcs",
    "piece",
    "pieces",
    "item",
    "items",
    "whole",
    "clove",
    "cloves",
    "slice",
    "slices",
    "stalk",
    "stalks",
    "sprig",
    "sprigs",
    "leaf",
    "leaves",
    "head",
    "heads",
    "bunch",
    "bunches",
    "can",
    "cans",
    "tin",
    "tins",
    "pack",
    "packs",
    "packet",
    "packets",
    "pinch",
    "pinches",
    "dash",
    "dashes",
    "handful",
    "handfuls",
}


def _piece_kg(name: str, unit: str) -> float:
    """Typical mass of one counted piece, mirroring the nutrition estimator."""
    if unit in ("pinch", "pinches", "dash", "dashes"):
        return 0.0005
    if unit in ("clove", "cloves") or "garlic" in stemmed_tokens(name):
        return 0.004
    if unit in ("can", "cans", "tin", "tins"):
        return 0.4
    norm = normalize(name)
    if "egg" in stemmed_tokens(norm):
        return 0.05
    if any(word in stemmed_tokens(norm) for word in ("onion", "tomato", "potato", "avocado", "banana", "apple", "orange", "mango", "pepper")):
        return 0.15
    if "lemon" in stemmed_tokens(norm) or "lime" in stemmed_tokens(norm):
        return 0.1
    return 0.1


def _ingredient_mass_kg(
    ingredient: FootprintIngredient, fallback_kg: float
) -> tuple[float, AmountSource]:
    """Mass in the full recipe (before portions/servings scaling) + source."""
    quantity = ingredient.quantity
    unit = (ingredient.unit or "").strip().lower()
    if quantity is None or not math.isfinite(quantity) or quantity <= 0:
        # No usable amount written: assume the fallback (100 g) in the
        # full recipe. Labelled, never presented as the recipe's amount.
        return fallback_kg, "assumed_100g"
    if unit in _WEIGHT_KG:
        return quantity * _WEIGHT_KG[unit], "recipe_quantity"
    if unit in _VOLUME_ML:
        # 1 ml ≈ 1 g: close for water-like and spooned dry ingredients,
        # and far closer than a flat 100 g for a teaspoon of spice.
        return quantity * _VOLUME_ML[unit] / 1000.0, "recipe_quantity"
    if unit in _COUNT_UNITS:
        return quantity * _piece_kg(ingredient.name, unit), "assumed_piece_weight"
    # A quantity with a unit we cannot convert ("2 scoops"): keep the
    # count, assume the fallback mass each, and label it assumed.
    return quantity * fallback_kg, "assumed_100g"


# Reference per-portion footprint range for the bundled corpus. Used to
# normalise into a 0-1 eco score. Values calibrated so an all-vegan recipe
# scores near 1.0 and a heavy beef recipe scores near 0.0.
ECO_BEST_KG = 0.3   # very green recipe, per portion
ECO_WORST_KG = 8.0  # very emissive recipe, per portion


def _eco_score(co2_kg_per_portion: float) -> float:
    if co2_kg_per_portion <= ECO_BEST_KG:
        return 1.0
    if co2_kg_per_portion >= ECO_WORST_KG:
        return 0.0
    return 1.0 - (co2_kg_per_portion - ECO_BEST_KG) / (ECO_WORST_KG - ECO_BEST_KG)


def _positive(value: float | None, default: float) -> float:
    if value is None or not math.isfinite(value) or value <= 0:
        return default
    return float(value)


def compute_footprint(
    recipe_id: str,
    ingredients: Iterable[Union[str, FootprintIngredient]],
    *,
    servings: float | None = None,
    portions: float | None = None,
) -> RecipeFootprint:
    """Footprint for the servings being cooked of one planned meal.

    ``ingredients`` carry the amounts for the full recipe (``servings``
    servings as written); ``portions`` is how many servings are cooked.
    Masses scale by ``portions / servings``, so cooking the full recipe
    (portions == servings, the default) counts the amounts as written,
    and cooking half of it counts half of each ingredient. Bare name
    strings (the AI dataset, the chat tool) have no amounts and use the
    labelled 100 g fallback at scale 1.
    """
    servings_value = _positive(servings, 1.0)
    portions_value = _positive(portions, servings_value)
    scale = portions_value / servings_value

    items: list[IngredientFootprint] = []
    cats: list[str] = []
    total_co2 = 0.0
    total_cost = 0.0
    for raw in ingredients:
        ing = raw if isinstance(raw, FootprintIngredient) else FootprintIngredient(name=str(raw))
        name = ing.name.strip()
        if not name:
            continue
        category, co2_kg_per_kg, cost_per_kg, fallback_kg = _lookup_ingredient(name)
        mass_kg, source = _ingredient_mass_kg(ing, fallback_kg)
        mass_kg *= scale
        co2 = co2_kg_per_kg * mass_kg
        cost = cost_per_kg * mass_kg
        total_co2 += co2
        total_cost += cost
        items.append(
            IngredientFootprint(
                name=name,
                category=category,
                co2_kg=co2,
                cost_usd=cost,
                mass_kg=mass_kg,
                amount_source=source,
            )
        )
        if category not in cats:
            cats.append(category)

    items.sort(key=lambda it: it.co2_kg, reverse=True)
    return RecipeFootprint(
        recipe_id=recipe_id,
        co2_kg=total_co2,
        cost_usd=total_cost,
        # Per portion, so cooking more servings of the same dish does
        # not by itself make the dish look less eco-friendly.
        eco_score=_eco_score(total_co2 / portions_value),
        breakdown=tuple(items),
        categories=tuple(cats),
        servings=servings_value,
        portions=portions_value,
    )


def compute_recipe_footprint(recipe: Recipe) -> RecipeFootprint:
    """Footprint for a dataset recipe (ingredient names only, fallback masses)."""
    return compute_footprint(recipe.recipe_id, recipe.ingredients)


def summarize_week(footprints: Iterable[RecipeFootprint]) -> dict[str, float]:
    """Aggregate per-day footprints into a weekly summary block."""
    fps = list(footprints)
    if not fps:
        return {"co2_kg": 0.0, "cost_usd": 0.0, "eco_score": 0.0, "meals": 0}
    co2 = sum(f.co2_kg for f in fps)
    cost = sum(f.cost_usd for f in fps)
    eco = sum(f.eco_score for f in fps) / len(fps)
    return {
        "co2_kg": round(co2, 2),
        "cost_usd": round(cost, 2),
        "eco_score": round(eco, 3),
        "meals": len(fps),
    }
