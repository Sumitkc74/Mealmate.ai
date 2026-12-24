"""Sustainability scoring for recipes.

Computes **CO2-equivalent emissions (kg)**, **estimated cost (USD)** and a
normalised **eco score (0-1, higher is greener)** by joining each recipe's
ingredient list against a curated lookup table sourced from peer-reviewed
emission datasets (Poore & Nemecek 2018; Our World in Data, 2023).

Quantities: when the caller supplies an ingredient's quantity and unit
(the planner does, from the saved recipe), the actual amount is used,
scaled by ``portions / servings`` — the servings the user plans to cook
over the servings the recipe as written makes, the same scaling grocery
amounts use. Weight units convert exactly. Volume units convert through an
ingredient-specific density table (grams per millilitre), so a
tablespoon of flour counts as about 8 g, sugar about 13 g and oil
about 14 g — not a blanket 15 g for everything; an ingredient with no
density entry uses a water-like 1.0 g/ml and is still labelled a
density estimate. Count units (2 eggs, 4 cloves) use a typical piece
weight. Only an ingredient with no usable quantity falls back to an
assumed 100 g in the full recipe (scaled the same way). Every
breakdown line is labelled with which of these produced its mass
(``amount_source``) and whether the ingredient matched the
sustainability table at all (``matched``), so the UI can show what
share of ingredients matched and how much of the total rests on known
recipe quantities versus assumed amounts.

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
AmountSource = Literal[
    "recipe_quantity",  # weight unit, converted exactly
    "density_estimate",  # volume unit, converted via the density table
    "assumed_piece_weight",  # counted pieces, typical weight assumed
    "assumed_100g",  # no usable quantity, 100 g assumed
]

#: Sources where the recipe's own quantity is known (only the
#: volume-to-mass conversion, if any, is estimated).
KNOWN_QUANTITY_SOURCES = ("recipe_quantity", "density_estimate")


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
    #: True when the ingredient matched the sustainability lookup table;
    #: False means the generic pantry-default factor was used.
    matched: bool = False
    #: Density (g/ml) used for a volume amount; None for other sources.
    density_g_per_ml: float | None = None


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
        return sum(
            1
            for item in self.breakdown
            if item.amount_source not in KNOWN_QUANTITY_SOURCES
        )

    @property
    def matched_ingredient_count(self) -> int:
        """Ingredients found in the sustainability lookup table."""
        return sum(1 for item in self.breakdown if item.matched)

    @property
    def known_quantity_count(self) -> int:
        """Ingredients whose amount came from the recipe (weight exactly,
        or volume via the density table)."""
        return sum(
            1
            for item in self.breakdown
            if item.amount_source in KNOWN_QUANTITY_SOURCES
        )

    @property
    def density_estimated_count(self) -> int:
        """Known quantities converted from spoon/cup volume by density."""
        return sum(
            1 for item in self.breakdown if item.amount_source == "density_estimate"
        )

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
            "matched_ingredient_count": self.matched_ingredient_count,
            "matched_percent": (
                round(100 * self.matched_ingredient_count / len(self.breakdown), 1)
                if self.breakdown
                else 0.0
            ),
            "known_quantity_count": self.known_quantity_count,
            "estimated_quantity_count": self.fallback_ingredient_count,
            "density_estimated_count": self.density_estimated_count,
            "breakdown": [
                {
                    "name": item.name,
                    "category": item.category,
                    "co2_kg": round(item.co2_kg, 3),
                    "cost_usd": round(item.cost_usd, 2),
                    "mass_kg": round(item.mass_kg, 4),
                    "amount_source": item.amount_source,
                    "matched": item.matched,
                    "density_g_per_ml": item.density_g_per_ml,
                }
                for item in self.breakdown
            ],
        }


@lru_cache(maxsize=1)
def _load_metadata() -> dict[str, object]:
    with METADATA_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def _lookup_ingredient(name: str) -> tuple[str, float, float, float, bool]:
    """Return ``(category, co2, cost, serving_kg, matched)``.

    ``matched`` is False when nothing in the table matched and the
    generic pantry-default factor is being used instead.
    """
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
            False,
        )

    category = str(entry.get("category", defaults["category"]))
    cat_defaults = categories.get(category, {})
    co2 = float(entry.get("co2_kg_per_kg", cat_defaults.get("co2_kg_per_kg", defaults["co2_kg_per_kg"])))
    cost = float(entry.get("cost_usd_per_kg", cat_defaults.get("cost_usd_per_kg", defaults["cost_usd_per_kg"])))
    serving = float(entry.get("default_serving_kg", defaults["default_serving_kg"]))
    return category, co2, cost, serving, True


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

# Millilitres per volume unit; mass = volume x ingredient density.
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


# Ingredient densities in grams per millilitre, for converting spoon/cup
# volume to mass. Values are the usual kitchen references (grams per
# cup / 236.588 ml): all-purpose flour ~125 g/cup, granulated sugar
# ~200 g/cup, uncooked rice ~185-200 g/cup, rolled oats ~90 g/cup,
# oil ~216 g/cup, honey ~340 g/cup, grated cheese ~113 g/cup.
# Ordered most-specific first; the first whole-word match wins, so
# "powdered sugar" is not scored at granulated-sugar density and
# "almond flour" is not scored as wheat flour. An ingredient with no
# entry uses DEFAULT_DENSITY_G_PER_ML (water-like) and is still
# labelled a density estimate, never an exact weight.
_DENSITY_G_PER_ML: tuple[tuple[str, float], ...] = (
    ("powdered sugar", 0.50),
    ("icing sugar", 0.50),
    ("brown sugar", 0.93),
    ("coconut flour", 0.48),
    ("almond flour", 0.40),
    ("rice flour", 0.67),
    ("corn flour", 0.52),
    ("whole wheat flour", 0.51),
    ("flour", 0.52),
    ("cornmeal", 0.65),
    ("cornstarch", 0.54),
    ("corn starch", 0.54),
    ("cocoa powder", 0.42),
    ("cocoa", 0.42),
    ("rolled oats", 0.38),
    ("oats", 0.38),
    ("cooked rice", 0.79),
    ("rice", 0.85),
    ("quinoa", 0.72),
    ("couscous", 0.72),
    ("bulgur", 0.72),
    ("lentils", 0.85),
    ("lentil", 0.85),
    ("chickpeas", 0.80),
    ("beans", 0.80),
    ("pasta", 0.42),
    ("breadcrumbs", 0.45),
    ("breadcrumb", 0.45),
    ("grated cheese", 0.48),
    ("parmesan", 0.42),
    ("cheese", 0.48),
    ("peanut butter", 1.06),
    ("almond butter", 1.02),
    ("honey", 1.42),
    ("maple syrup", 1.32),
    ("jam", 1.33),
    ("sugar", 0.85),
    ("salt", 1.20),
    ("baking powder", 0.90),
    ("baking soda", 0.93),
    ("olive oil", 0.91),
    ("coconut oil", 0.92),
    ("oil", 0.92),
    ("butter", 0.96),
    ("ghee", 0.91),
    ("soy sauce", 1.06),
    ("vinegar", 1.01),
    ("yogurt", 1.03),
    ("yoghurt", 1.03),
    ("milk", 1.03),
    ("cream", 1.00),
    ("water", 1.00),
    ("stock", 1.00),
    ("broth", 1.00),
    ("nuts", 0.55),
    ("almonds", 0.46),
    ("walnuts", 0.50),
    ("seeds", 0.60),
    ("raisins", 0.61),
    ("ground spice", 0.50),
    ("spice", 0.50),
    ("powder", 0.50),
)

DEFAULT_DENSITY_G_PER_ML = 1.0


def ingredient_density_g_per_ml(name: str) -> float:
    """Density for converting a volume of ``name`` to grams.

    Whole-word matching on the canonical name, longest/most specific
    table entry first, so "egg" style substring accidents cannot pick
    a density. Unknown ingredients return the water-like default.
    """
    tokens = stemmed_tokens(canonical_name(name)) or stemmed_tokens(name)
    for key, density in _DENSITY_G_PER_ML:
        key_tokens = stemmed_tokens(key)
        n = len(key_tokens)
        if n and any(tokens[i : i + n] == key_tokens for i in range(len(tokens) - n + 1)):
            return density
    return DEFAULT_DENSITY_G_PER_ML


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
) -> tuple[float, AmountSource, float | None]:
    """Mass in the full recipe (before scaling), its source, and the
    density used when the amount was a volume (else None)."""
    quantity = ingredient.quantity
    unit = (ingredient.unit or "").strip().lower()
    if quantity is None or not math.isfinite(quantity) or quantity <= 0:
        # No usable amount written: assume the fallback (100 g) in the
        # full recipe. Labelled, never presented as the recipe's amount.
        return fallback_kg, "assumed_100g", None
    if unit in _WEIGHT_KG:
        return quantity * _WEIGHT_KG[unit], "recipe_quantity", None
    if unit in _VOLUME_ML:
        # Volume x this ingredient's density: 1 tbsp flour ≈ 7.7 g,
        # sugar ≈ 12.6 g, oil ≈ 13.6 g, honey ≈ 21 g — not 15 g for
        # everything. The quantity is the recipe's own; only the
        # volume-to-mass conversion is estimated, and it is labelled.
        density = ingredient_density_g_per_ml(ingredient.name)
        mass_kg = quantity * _VOLUME_ML[unit] * density / 1000.0
        return mass_kg, "density_estimate", density
    if unit in _COUNT_UNITS:
        return quantity * _piece_kg(ingredient.name, unit), "assumed_piece_weight", None
    # A quantity with a unit we cannot convert ("2 scoops"): keep the
    # count, assume the fallback mass each, and label it assumed.
    return quantity * fallback_kg, "assumed_100g", None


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
        category, co2_kg_per_kg, cost_per_kg, fallback_kg, matched = (
            _lookup_ingredient(name)
        )
        mass_kg, source, density = _ingredient_mass_kg(ing, fallback_kg)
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
                matched=matched,
                density_g_per_ml=density,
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
