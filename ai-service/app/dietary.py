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
    "beef",
    "pork",
    "chicken",
    "turkey",
    "duck",
    "lamb",
    "veal",
    "bacon",
    "ham",
    "sausage",
    "salami",
    "pepperoni",
    "prosciutto",
    "chorizo",
    "meatball",
    "meatballs",
    "steak",
    "mince",
    "gelatin",
    "gelatine",
    "lard",
    "anchovy",  # anchovy also in _FISH; harmless dup
    "meat",
    "poultry",
    "venison",
    "goat",
    "mutton",
    "rabbit",
    "bison",
)
_FISH = (
    "fish",
    "salmon",
    "tuna",
    "cod",
    "anchovy",
    "anchovies",
    "fish sauce",
    "tilapia",
    "trout",
    "shrimp",
    "prawn",
    "crab",
    "lobster",
    "clam",
    "mussel",
    "oyster",
    "scallop",
    "squid",
    "calamari",
    "seafood",
    "shellfish",
    "sardine",
    "mackerel",
    "haddock",
    "halibut",
    "bass",
    "perch",
    "catfish",
)
_DAIRY = (
    "milk",
    "butter",
    "cheese",
    "yogurt",
    "yoghurt",
    "cream",
    "sour cream",
    "heavy cream",
    "buttermilk",
    "ghee",
    "casein",
    "whey",
    "ricotta",
    "parmesan",
    "mozzarella",
    "cheddar",
    "brie",
    "feta",
    "paneer",
)
_EGG = ("egg", "eggs", "egg yolk", "egg white", "mayonnaise", "mayo", "meringue")
_GLUTEN = (
    "wheat",
    "flour",
    "all-purpose flour",
    "bread",
    "pasta",
    "barley",
    "rye",
    "couscous",
    "bulgur",
    "soy sauce",
    "seitan",
    "semolina",
)

_NUTS = (
    "almond",
    "walnut",
    "cashew",
    "pecan",
    "pistachio",
    "macadamia",
    "hazelnut",
    "brazil nut",
    "pine nut",
    "chestnut",
    "peanut",
    "peanut butter",
    "nut",
)
_SOY = ("soy", "soy sauce", "tofu", "tempeh", "edamame", "miso", "tamari")
_SHELLFISH = (
    "shrimp",
    "prawn",
    "crab",
    "lobster",
    "clam",
    "mussel",
    "oyster",
    "scallop",
    "squid",
    "calamari",
    "shellfish",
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


def _stricter_cap(
    a: tuple[int, bool] | None, b: tuple[int, bool] | None
) -> tuple[int, bool] | None:
    """Stricter of two (minutes, exclusive) ceilings: smaller wins,
    and at the same count the exclusive bound wins ("under 20" +
    "up to 20" is still under 20; "quick" (<=30) + "under 45" is
    <=30). Mirror: ``combineTimeCaps`` in the TS dietary modules."""
    if a is None:
        return b
    if b is None:
        return a
    if a[0] != b[0]:
        return a if a[0] < b[0] else b
    return (a[0], a[1] or b[1])


def parse_search_intent_detailed(query: str) -> tuple[list[str], int | None, bool]:
    """Hard constraints named in a free-text query, so "quick meatless
    dinner" is a filter, not just ranking words. Returns
    ``(dietary_preferences, max_total_minutes, exclusive)``:
    meatless/vegetarian/vegan/gluten-free/dairy-free/nut-free (etc.)
    exclude conflicting recipes before any ranking, and quick/fast
    caps total time at 30 minutes (an explicit "under 20 minutes" /
    "15-minute" cap wins when smaller). "under"/"less than"/"<20"
    is an EXCLUSIVE bound (total < 20, so exactly 20 does not fit);
    "within"/"at most"/"20 minutes or less"/"<=20", a bare
    "20-minute" and "quick" (30) are inclusive (total <= cap).
    Negated diets ("non-vegetarian") do not trigger.
    Mirror: ``server/src/utils/dietary.ts`` parseSearchIntent.
    """
    text = (
        " " + re.sub(r"[^a-z0-9 ]+", " ", query.lower().replace("-", " ").replace("_", " ")) + " "
    )
    text = re.sub(
        r"\b(non|not|no longer)\s+(vegetarian|vegan|pescatarian|pescetarian|meatless)\b",
        " ",
        text,
    )
    prefs: list[str] = []
    for pattern, pref in _INTENT_PATTERNS:
        if pattern.search(text) and pref not in prefs:
            prefs.append(pref)
    cap: tuple[int, bool] | None = None
    # Symbolic bounds are read from the raw query: the punctuation
    # stripping above would turn "<20 minutes" into a bare
    # (inclusive) "20 minutes".
    symbolic = re.search(
        r"(<=|<)\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b", query.lower()
    )
    explicit = re.search(
        r"\b(under|below|less than|fewer than|within|at most|no more than"
        r"|max(?:imum)?|in)?\s*(\d{1,3})\s*(?:min|mins|minute|minutes)"
        r"(?:\s+or\s+(less|under|fewer))?\b",
        text,
    )
    if symbolic:
        cap = (int(symbolic.group(2)), symbolic.group(1) == "<")
    elif explicit:
        # "20 minutes or less/under" states the endpoint is allowed,
        # so it is inclusive however it is phrased.
        exclusive = not explicit.group(3) and explicit.group(1) in {
            "under",
            "below",
            "less than",
            "fewer than",
        }
        cap = (int(explicit.group(2)), exclusive)
    if re.search(r"\b(quick|fast|speedy)\b", text):
        cap = _stricter_cap(cap, (30, False))
    if cap is None:
        return prefs, None, False
    return prefs, cap[0], cap[1]


def parse_search_intent(query: str) -> tuple[list[str], int | None]:
    """Two-value form of :func:`parse_search_intent_detailed` for
    callers that do not enforce the time bound themselves. Anything
    filtering on the cap must use the detailed form so an exclusive
    "under 20" bound is not silently treated as "<= 20"."""
    prefs, max_total, _exclusive = parse_search_intent_detailed(query)
    return prefs, max_total


def within_max_total_minutes(
    prep_time: int | float | None,
    cook_time: int | float | None,
    tags: list[str] | tuple[str, ...] | None,
    max_total_minutes: int | None,
    exclusive: bool = False,
) -> bool:
    """Hard total-time ceiling: a known total decides on its own (a
    "quick" tag cannot rescue a 90-minute recipe); with no recorded
    time, only an explicit quick/fast tag counts as evidence.
    ``exclusive`` is the "under N" bound: total must be < N, so a
    recipe taking exactly N minutes does not fit."""
    if max_total_minutes is None:
        return True
    total = (prep_time or 0) + (cook_time or 0)
    if total > 0:
        return total < max_total_minutes if exclusive else total <= max_total_minutes
    for raw in tags or ():
        tag = raw.strip().lower()
        if tag in {"quick", "fast"}:
            return True
        # A numeric tag is evidence only up to its own number: a
        # "30-minute" tag does not prove "under 30" (it may take
        # exactly 30), and proves nothing for a 20-minute cap either.
        numeric = re.match(r"^(\d{1,3})[ -]minutes?$", tag)
        if numeric:
            tag_minutes = int(numeric.group(1))
            if tag_minutes < max_total_minutes if exclusive else tag_minutes <= max_total_minutes:
                return True
    return False


# Ingredients the search words ask for by name ("chicken dinner",
# "mushroom rice", "egg or tuna sandwich") are mandatory, not ranking
# hints: a recipe without the named ingredient is not a match and must
# never be offered as a "closest alternative" either — when nothing
# satisfies every constraint, time/cuisine/other preferences are
# relaxed and labelled, but the named ingredient, saved allergies and
# hard dietary rules are kept. Generic words expand to their members
# ("fish" is satisfied by salmon, "cheese" by feta) and same-food
# aliases count (shrimp = prawn, aubergine = eggplant);
# related-but-different foods do not (pasta is not noodles, tofu is
# not chicken). Negated mentions ("without soy", "no mushroom",
# "mushroom-free", "egg substitute") are exclusions, never required.
# Each inner tuple is an any-of group ("egg or tuna"); every group
# must be satisfied. Mirror: ``server/src/utils/dietary.ts``
# requiredIngredientGroups — keep the term lists in sync.
_REQUIRED_INGREDIENT_GROUPS: dict[str, tuple[str, ...]] = {
    "arugula": ("arugula", "rocket"),
    "aubergine": ("aubergine", "eggplant"),
    "capsicum": ("capsicum", "bell pepper"),
    "cheese": (
        "cheese",
        "feta",
        "mozzarella",
        "parmesan",
        "cheddar",
        "ricotta",
        "brie",
        "paneer",
        "pecorino",
        "halloumi",
        "mascarpone",
        "burrata",
        "provolone",
        "gouda",
        "gruyere",
    ),
    "chickpea": ("chickpea", "garbanzo"),
    "courgette": ("courgette", "zucchini"),
    "eggplant": ("eggplant", "aubergine"),
    "fish": (
        "fish",
        "salmon",
        "tuna",
        "cod",
        "anchovy",
        "tilapia",
        "trout",
        "sardine",
        "mackerel",
        "haddock",
        "halibut",
        "bass",
        "perch",
        "catfish",
    ),
    "garbanzo": ("garbanzo", "chickpea"),
    "meat": (
        "meat",
        "beef",
        "pork",
        "chicken",
        "turkey",
        "duck",
        "lamb",
        "veal",
        "bacon",
        "ham",
        "sausage",
        "steak",
        "venison",
        "goat",
        "mutton",
        "rabbit",
        "bison",
    ),
    "nut": (
        "nut",
        "almond",
        "walnut",
        "cashew",
        "pecan",
        "pistachio",
        "macadamia",
        "hazelnut",
        "chestnut",
        "peanut",
    ),
    "oatmeal": ("oatmeal", "oat"),
    "prawn": ("prawn", "shrimp"),
    "rocket": ("rocket", "arugula"),
    "seafood": (
        "seafood",
        "fish",
        "salmon",
        "tuna",
        "cod",
        "anchovy",
        "tilapia",
        "trout",
        "sardine",
        "mackerel",
        "haddock",
        "halibut",
        "bass",
        "perch",
        "catfish",
        "shrimp",
        "prawn",
        "crab",
        "lobster",
        "clam",
        "mussel",
        "oyster",
        "scallop",
        "squid",
        "calamari",
    ),
    "shellfish": (
        "shellfish",
        "shrimp",
        "prawn",
        "crab",
        "lobster",
        "clam",
        "mussel",
        "oyster",
        "scallop",
        "squid",
        "calamari",
    ),
    "shrimp": ("shrimp", "prawn"),
    "soy": ("soy", "tofu", "tempeh", "edamame", "miso", "tamari"),
    "yoghurt": ("yoghurt", "yogurt"),
    "yogurt": ("yogurt", "yoghurt"),
    "zucchini": ("zucchini", "courgette"),
}

# Two-word asks consumed as one ingredient, so "coconut milk" does not
# also require dairy milk and "peanut butter" does not require butter.
_REQUIRED_INGREDIENT_PHRASES: dict[str, tuple[str, ...]] = {
    "almond butter": ("almond butter",),
    "almond milk": ("almond milk",),
    "bell pepper": ("bell pepper", "capsicum"),
    "black bean": ("black bean",),
    "cashew butter": ("cashew butter",),
    "cashew milk": ("cashew milk",),
    "chicken breast": ("chicken",),
    "chicken thigh": ("chicken",),
    "coconut milk": ("coconut milk", "coconut"),
    "cream cheese": ("cream cheese",),
    "egg white": ("egg",),
    "egg yolk": ("egg",),
    "fish sauce": ("fish sauce",),
    "green onion": ("green onion", "spring onion", "scallion"),
    "ground beef": ("beef",),
    "heavy cream": ("heavy cream", "double cream"),
    "kidney bean": ("kidney bean",),
    "minced beef": ("beef",),
    "oat milk": ("oat milk",),
    "peanut butter": ("peanut butter",),
    "peanut sauce": ("peanut",),
    "rice milk": ("rice milk",),
    "sour cream": ("sour cream",),
    "soy milk": ("soy milk",),
    "soy sauce": ("soy sauce", "tamari", "shoyu"),
    "spring onion": ("spring onion", "green onion", "scallion"),
    "sweet potato": ("sweet potato", "yam"),
    "tomato sauce": ("tomato",),
}

_REQUIRED_INGREDIENT_TERMS = frozenset(
    (
        "beef",
        "pork",
        "chicken",
        "turkey",
        "duck",
        "lamb",
        "veal",
        "bacon",
        "ham",
        "sausage",
        "salami",
        "pepperoni",
        "prosciutto",
        "chorizo",
        "steak",
        "mince",
        "meatball",
        "venison",
        "goat",
        "mutton",
        "rabbit",
        "bison",
        "gelatin",
        "salmon",
        "tuna",
        "cod",
        "anchovy",
        "tilapia",
        "trout",
        "shrimp",
        "prawn",
        "crab",
        "lobster",
        "clam",
        "mussel",
        "oyster",
        "scallop",
        "squid",
        "calamari",
        "sardine",
        "mackerel",
        "haddock",
        "halibut",
        "bass",
        "perch",
        "catfish",
        "tofu",
        "tempeh",
        "edamame",
        "miso",
        "tamari",
        "seitan",
        "egg",
        "paneer",
        "feta",
        "mozzarella",
        "parmesan",
        "cheddar",
        "ricotta",
        "brie",
        "yogurt",
        "yoghurt",
        "butter",
        "milk",
        "cream",
        "ghee",
        "chickpea",
        "garbanzo",
        "lentil",
        "bean",
        "pea",
        "peanut",
        "almond",
        "walnut",
        "cashew",
        "pecan",
        "pistachio",
        "hazelnut",
        "chestnut",
        "sesame",
        "tahini",
        "coconut",
        "avocado",
            "pesto",
        "hummus",
        "kimchi",
        "quinoa",
        "oat",
        "potato",
        "corn",
        "yam",
        "mushroom",
        "tomato",
                    "spinach",
        "kale",
        "broccoli",
        "cauliflower",
        "carrot",
        "zucchini",
        "courgette",
        "eggplant",
        "aubergine",
        "cucumber",
        "pepper",
                        "banana",
        "apple",
        "mango",
        "pineapple",
        "strawberry",
        "blueberry",
        "raspberry",
        "peach",
        "pear",
        "pumpkin",
        "squash",
        "beet",
        "celery",
        "cabbage",
        "lettuce",
        "arugula",
        "rocket",
                                                            "chocolate",
                            "capsicum",
        "asparagus",
    )
) | frozenset(_REQUIRED_INGREDIENT_GROUPS)

_REQUIRED_NEGATORS = frozenset(
    ("no", "without", "not", "never", "avoid", "omit", "skip", "exclude", "excluding")
)
# Words that may sit between a negator and the food it excludes
# ("not vegan", "no longer vegetarian", "without any soy").
_REQUIRED_NEGATION_FILLERS = frozenset(
    (
        "any",
        "the",
        "adding",
        "use",
        "using",
        "longer",
        "more",
        "vegan",
        "vegetarian",
        "meatless",
        "pescatarian",
        "pescetarian",
        "gluten",
        "dairy",
        "lactose",
    )
)


def _stem_required_token(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith("oes"):
        return word[:-2]
    if re.search(r"(?:ses|xes|zes|ches|shes)$", word):
        return word[:-2]
    if len(word) > 2 and word.endswith("s") and not re.search(r"(?:ss|us|is)$", word):
        return word[:-1]
    return word


# After "with", only a protein/main food stays mandatory; a garnish
# there ("salmon with lemon", "quinoa with feta") is a preference the
# ranking already rewards, not a hard filter.
_REQUIRED_WITH_KEPT_TERMS = frozenset(
    (
        "beef", "pork", "chicken", "turkey", "duck", "lamb", "veal", "bacon",
        "ham", "sausage", "salami", "pepperoni", "prosciutto", "chorizo",
        "steak", "mince", "meatball", "venison", "goat", "mutton", "rabbit",
        "bison", "salmon", "tuna", "cod", "anchovy", "tilapia", "trout",
        "shrimp", "prawn", "crab", "lobster", "clam", "mussel", "oyster",
        "scallop", "squid", "calamari", "sardine", "mackerel", "haddock",
        "halibut", "bass", "perch", "catfish", "fish", "seafood", "shellfish",
        "meat", "tofu", "tempeh", "edamame", "seitan", "egg", "chickpea",
        "garbanzo", "lentil", "bean", "peanut",
    )
)


def required_ingredient_groups(query: str) -> list[tuple[str, ...]]:
    """Mandatory ingredient groups named in a search query (see above)."""
    tokens = [
        _stem_required_token(t)
        for t in re.sub(r"[^a-z0-9]+", " ", query.lower().replace("/", " or ")).split()
    ]
    groups: list[tuple[str, ...]] = []
    pending_negation = False
    # Just consumed an excluded ingredient: a following "or"/"and"
    # keeps the exclusion going ("no mushroom or onion").
    negation_continues = False
    previous_token = ""
    after_with = False
    i = 0
    while i < len(tokens):
        token = tokens[i]
        if token in _REQUIRED_NEGATORS:
            pending_negation = True
            negation_continues = False
            previous_token = token
            i += 1
            continue
        if token == "free" and i + 1 < len(tokens) and tokens[i + 1] in ("from", "of"):
            pending_negation = True
            negation_continues = False
            previous_token = token
            i += 2  # consume free + from/of
            continue
        if token in ("or", "and") and negation_continues:
            pending_negation = True
            negation_continues = False
            previous_token = token
            i += 1
            continue
        if token == "with":
            after_with = True
            previous_token = token
            i += 1
            continue
        phrase = f"{token} {tokens[i + 1]}" if i + 1 < len(tokens) else ""
        phrase_terms = _REQUIRED_INGREDIENT_PHRASES.get(phrase)
        if phrase_terms is None and token not in _REQUIRED_INGREDIENT_TERMS:
            # An ordinary word between a negator and a later food ends
            # the exclusion ("not too spicy chicken" asks for chicken).
            if token not in _REQUIRED_NEGATION_FILLERS:
                pending_negation = False
            negation_continues = False
            previous_token = token
            i += 1
            continue
        after_index = i + (2 if phrase_terms else 1)
        after = tokens[after_index] if after_index < len(tokens) else ""
        secondary_with_ask = after_with and token not in _REQUIRED_WITH_KEPT_TERMS
        negated = (
            secondary_with_ask
            or pending_negation
            or after in ("free", "substitute", "alternative")
        )
        pending_negation = False
        if negated:
            negation_continues = True
        else:
            negation_continues = False
            terms = phrase_terms or _REQUIRED_INGREDIENT_GROUPS.get(token) or (token,)
            # "egg or tuna": one any-of group, not two mandatory foods.
            if previous_token == "or" and groups:
                merged = list(groups[-1])
                for term in terms:
                    if term not in merged:
                        merged.append(term)
                groups[-1] = tuple(merged)
            elif terms not in groups:
                groups.append(tuple(terms))
        previous_token = tokens[i + 1] if phrase_terms else token
        i += 2 if phrase_terms else 1
    return groups


def has_required_ingredients(
    names: list[str] | tuple[str, ...],
    groups: list[tuple[str, ...]],
) -> bool:
    """True when every mandatory group is present in the recipe's
    title, ingredient names or tags (whole-word matching, so
    "eggplant" is not egg and "chicken stock" alone is not a chicken
    dish — stock/broth/seasoning mentions are stripped before
    matching, as are "-free" qualifiers so "dairy-free cheese"
    counts as cheese)."""
    if not groups:
        return True
    cleaned = []
    for name in names:
        if not name:
            continue
        text = " " + re.sub(r"[^a-z0-9]+", " ", name.lower()) + " "
        text = re.sub(r"\b[a-z]+ free\b", " ", text)
        text = re.sub(
            r"\b(?:[a-z]+ or )*[a-z]+ (?:stock|broth|bouillon|flavoring|flavouring|"
            r"seasoning|powder|extract|flavored|flavoured)\b",
            " ",
            text,
        )
        cleaned.append(text)
    for group in groups:
        satisfied = False
        for term in group:
            for name in cleaned:
                # Seasoning-only mentions are not the vegetable/grain
                # asked for, unless that phrase itself was asked.
                if term == "pepper":
                    scoped = re.sub(r"\b(?:black|white) pepper\b", " ", name)
                elif term == "rice":
                    scoped = re.sub(r"\bcauliflower rice\b", " cauliflower ", name)
                else:
                    scoped = name
                if allergen_term_matches(term, scoped):
                    satisfied = True
                    break
            if satisfied:
                break
        if not satisfied:
            return False
    return True
