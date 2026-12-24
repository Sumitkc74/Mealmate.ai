"""Hard dietary constraints vs soft preferences.

Allergies are always a hard exclusion (see the allergen hierarchy).
Among dietary *preferences*, a few name a diet whose ingredient rules
are unambiguous — vegan, vegetarian, pescatarian, gluten-free,
dairy-free — and those are enforced as hard constraints too: a vegan
user must never be recommended, searched into, or generated a recipe
containing chicken just because the preference was only a ranking
boost. Every other preference (keto, mediterranean, low-carb, custom
text, ...) stays a soft ranking signal, because its ingredient rules
are a matter of degree or interpretation.

Matching is whole-word via :func:`app._text.allergen_term_matches`, so
"eggplant" is vegan, "coconut milk"/"peanut butter"/"coconut cream"
are dairy-free, and "tofu" never counts as fish. Mirror:
``server/src/utils/dietary.ts`` — keep the term lists in sync.
"""

from __future__ import annotations

from ._text import allergen_term_matches, normalize

_MEAT = (
    "beef", "pork", "chicken", "turkey", "duck", "lamb", "veal",
    "bacon", "ham", "sausage", "salami", "pepperoni", "prosciutto",
    "chorizo", "meatball", "meatballs", "steak", "mince", "gelatin",
    "gelatine", "lard", "anchovy",  # anchovy also in _FISH; harmless dup
)
_FISH = (
    "fish", "salmon", "tuna", "cod", "anchovy", "anchovies",
    "fish sauce", "tilapia", "trout", "shrimp", "prawn", "crab",
    "lobster", "clam", "mussel", "oyster", "scallop", "squid",
    "calamari", "seafood",
)
_DAIRY = (
    "milk", "butter", "cheese", "yogurt", "yoghurt", "cream",
    "sour cream", "heavy cream", "buttermilk", "ghee", "casein",
    "whey", "ricotta", "parmesan", "mozzarella", "cheddar", "brie",
    "feta", "paneer",
)
_EGG = ("egg", "eggs", "egg yolk", "egg white", "mayonnaise", "mayo", "meringue")
_GLUTEN = (
    "wheat", "flour", "all-purpose flour", "bread", "pasta", "barley",
    "rye", "couscous", "bulgur", "soy sauce", "seitan", "semolina",
)

#: Preference name (normalised) -> ingredient terms that violate it.
HARD_DIETARY_CONSTRAINTS: dict[str, tuple[str, ...]] = {
    "vegan": _MEAT + _FISH + _DAIRY + _EGG + ("honey",),
    "vegetarian": _MEAT + _FISH,
    "pescatarian": tuple(t for t in _MEAT if t != "anchovy"),
    "gluten free": _GLUTEN,
    "glutenfree": _GLUTEN,
    "dairy free": _DAIRY,
    "dairyfree": _DAIRY,
}


def _constraint_key(preference: str) -> str:
    return normalize(preference.replace("-", " "))


def hard_dietary_terms(preferences: list[str] | None) -> dict[str, tuple[str, ...]]:
    """The subset of ``preferences`` enforced as hard constraints,
    keyed by the preference as the user saved it."""
    out: dict[str, tuple[str, ...]] = {}
    for pref in preferences or []:
        terms = HARD_DIETARY_CONSTRAINTS.get(_constraint_key(pref))
        if terms:
            out[pref] = terms
    return out


def dietary_conflict(
    ingredient_names: list[str] | tuple[str, ...],
    preferences: list[str] | None,
) -> tuple[str, str] | None:
    """First ``(ingredient, preference)`` violating a hard dietary
    constraint, or ``None``. Soft preferences never conflict."""
    constraints = hard_dietary_terms(preferences)
    if not constraints:
        return None
    for ingredient in ingredient_names:
        if not ingredient:
            continue
        for pref, terms in constraints.items():
            if any(allergen_term_matches(term, ingredient) for term in terms):
                return ingredient, pref
    return None


def violates_dietary(
    ingredient_names: list[str] | tuple[str, ...],
    preferences: list[str] | None,
) -> bool:
    return dietary_conflict(ingredient_names, preferences) is not None
