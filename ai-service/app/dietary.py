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

import re

from ._text import allergen_term_matches, normalize

_MEAT = (
    "beef", "pork", "chicken", "turkey", "duck", "lamb", "veal",
    "bacon", "ham", "sausage", "salami", "pepperoni", "prosciutto",
    "chorizo", "meatball", "meatballs", "steak", "mince", "gelatin",
    "gelatine", "lard", "anchovy",  # anchovy also in _FISH; harmless dup
    "meat", "poultry", "venison", "goat", "mutton", "rabbit", "bison",
)
_FISH = (
    "fish", "salmon", "tuna", "cod", "anchovy", "anchovies",
    "fish sauce", "tilapia", "trout", "shrimp", "prawn", "crab",
    "lobster", "clam", "mussel", "oyster", "scallop", "squid",
    "calamari", "seafood", "shellfish", "sardine", "mackerel",
    "haddock", "halibut", "bass", "perch", "catfish",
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

_NUTS = (
    "almond", "walnut", "cashew", "pecan", "pistachio", "macadamia",
    "hazelnut", "brazil nut", "pine nut", "chestnut", "peanut",
    "peanut butter", "nut",
)
_SOY = ("soy", "soy sauce", "tofu", "tempeh", "edamame", "miso", "tamari")
_SHELLFISH = (
    "shrimp", "prawn", "crab", "lobster", "clam", "mussel", "oyster",
    "scallop", "squid", "calamari", "shellfish",
)
_SESAME = ("sesame", "tahini")
_SUGAR = ("sugar", "honey", "syrup", "molasses", "agave")
_PORK = ("pork", "bacon", "ham", "prosciutto", "chorizo", "pepperoni", "lard")

#: Preference name (normalised) -> ingredient terms that violate it.
HARD_DIETARY_CONSTRAINTS: dict[str, tuple[str, ...]] = {
    "vegan": _MEAT + _FISH + _DAIRY + _EGG + ("honey",),
    "vegetarian": _MEAT + _FISH,
    "pescatarian": tuple(t for t in _MEAT if t != "anchovy"),
    "gluten free": _GLUTEN,
    "glutenfree": _GLUTEN,
    "dairy free": _DAIRY,
    "dairyfree": _DAIRY,
    # Query-intent / saved aliases with the same unambiguous rules.
    "meatless": _MEAT + _FISH,
    "meat free": _MEAT + _FISH,
    "no meat": _MEAT + _FISH,
    "plant based": _MEAT + _FISH + _DAIRY + _EGG + ("honey",),
    "pescetarian": tuple(t for t in _MEAT if t != "anchovy"),
    "lactose free": _DAIRY,
    "nut free": _NUTS,
    "nutfree": _NUTS,
    "peanut free": ("peanut", "peanut butter", "peanut oil"),
    "egg free": _EGG,
    "soy free": _SOY,
    "shellfish free": _SHELLFISH,
    "sesame free": _SESAME,
    "wheat free": _GLUTEN,
    "sugar free": _SUGAR,
    "pork free": _PORK,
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


_INTENT_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (re.compile(pattern), pref)
    for pattern, pref in (
        (r"\b(meatless|meat free|no meat|without meat|veggie|vegetarian)\b", "vegetarian"),
        (r"\b(vegan|plant based)\b", "vegan"),
        (r"\b(pescatarian|pescetarian)\b", "pescatarian"),
        (r"\b(gluten free|glutenfree|no gluten|without gluten|celiac|coeliac)\b", "gluten-free"),
        (r"\b(dairy free|dairyfree|no dairy|without dairy|lactose free)\b", "dairy-free"),
        (r"\b(nut free|nutfree|no nuts|without nuts)\b", "nut-free"),
        (r"\b(peanut free|no peanuts|without peanuts)\b", "peanut-free"),
        (r"\b(egg free|no eggs|without eggs)\b", "egg-free"),
        (r"\b(soy free|no soy|without soy)\b", "soy-free"),
        (r"\b(shellfish free|no shellfish|without shellfish)\b", "shellfish-free"),
        (r"\b(sesame free|no sesame|without sesame)\b", "sesame-free"),
        (r"\b(wheat free|no wheat|without wheat)\b", "wheat-free"),
        (r"\b(sugar free|no sugar|without sugar)\b", "sugar-free"),
        (r"\b(pork free|no pork|without pork)\b", "pork-free"),
        (r"\b(no fish|without fish|fish free)\b", "vegetarian"),
    )
)


def parse_search_intent(query: str) -> tuple[list[str], int | None]:
    """Hard constraints named in a free-text query, so "quick meatless
    dinner" is a filter, not just ranking words. Returns
    ``(dietary_preferences, max_total_minutes)``: meatless/vegetarian/
    vegan/gluten-free/dairy-free/nut-free (etc.) exclude conflicting
    recipes before any ranking, and quick/fast caps total time at 30
    minutes (an explicit "under 20 minutes" / "15-minute" cap wins
    when smaller). Negated diets ("non-vegetarian") do not trigger.
    Mirror: ``server/src/utils/dietary.ts`` parseSearchIntent.
    """
    text = " " + re.sub(r"[^a-z0-9 ]+", " ", query.lower().replace("-", " ").replace("_", " ")) + " "
    text = re.sub(
        r"\b(non|not|no longer)\s+(vegetarian|vegan|pescatarian|pescetarian|meatless)\b",
        " ",
        text,
    )
    prefs: list[str] = []
    for pattern, pref in _INTENT_PATTERNS:
        if pattern.search(text) and pref not in prefs:
            prefs.append(pref)
    max_total: int | None = None
    explicit = re.search(
        r"\b(?:under|within|less than|max(?:imum)?|in)?\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b",
        text,
    )
    if explicit:
        max_total = int(explicit.group(1))
    if re.search(r"\b(quick|fast|speedy)\b", text):
        max_total = 30 if max_total is None else min(max_total, 30)
    return prefs, max_total


def within_max_total_minutes(
    prep_time: int | float | None,
    cook_time: int | float | None,
    tags: list[str] | tuple[str, ...] | None,
    max_total_minutes: int | None,
) -> bool:
    """Hard total-time ceiling: a known total decides on its own (a
    "quick" tag cannot rescue a 90-minute recipe); with no recorded
    time, only an explicit quick/fast tag counts as evidence."""
    if max_total_minutes is None:
        return True
    total = (prep_time or 0) + (cook_time or 0)
    if total > 0:
        return total <= max_total_minutes
    return any(
        t.strip().lower()
        in {"quick", "fast", "15-minute", "15 minute", "30-minute", "30 minute"}
        for t in (tags or ())
    )
