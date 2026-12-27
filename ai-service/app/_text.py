"""Shared types and text helpers used by the recommender, planner, sustainability
and evaluation modules.

Extracted into its own module to break the circular import between
:py:mod:`app.recommender` and :py:mod:`app.collab` / :py:mod:`app.sustainability`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class Recipe:
    """In-memory recipe row used by every AI-service module."""

    recipe_id: str
    title: str
    ingredients: tuple[str, ...]
    tags: tuple[str, ...]
    cuisine: str | None
    prep_time: int | None = None
    cook_time: int | None = None


def normalize(text: str) -> str:
    """Lowercase, strip punctuation, collapse whitespace."""
    return re.sub(r"[^a-z0-9 ]+", " ", text.lower()).strip()


def normalize_list(items: Iterable[str]) -> list[str]:
    """Normalise and dedupe a list of strings, preserving first-seen order."""
    seen: set[str] = set()
    out: list[str] = []
    for it in items:
        n = normalize(it)
        if n and n not in seen:
            seen.add(n)
            out.append(n)
    return out


def doc_text(recipe: Recipe) -> str:
    """Build the bag-of-words document representing a recipe (used for TF-IDF / LSA)."""
    parts: list[str] = [normalize(recipe.title)]
    parts.extend(normalize(i) for i in recipe.ingredients)
    parts.extend(normalize(i) for i in recipe.ingredients)  # double-weight ingredients
    parts.extend(normalize(t) for t in recipe.tags)
    if recipe.cuisine:
        parts.append(normalize(recipe.cuisine))
    return " ".join(p for p in parts if p)


def query_text(ingredients: list[str], dietary_preferences: list[str]) -> str:
    """Build the bag-of-words document representing a user query."""
    return " ".join(normalize_list(ingredients) + normalize_list(dietary_preferences))


# ---------------------------------------------------------------------------
# Word-boundary ingredient matching + light stemming / synonyms.
#
# Ingredient names are matched as whole words (after light stemming),
# never as substrings: "egg" must not match "eggplant", "rice" must not
# match "licorice", and "pea" must not match "peanut". The one deliberate
# exception is a short list of compound foods that really do contain the
# allergen ("buttermilk" contains milk, "eggnog" contains egg).
# ---------------------------------------------------------------------------

_STEM_EXCEPTIONS = {"hummus", "asparagus", "couscous", "oats", "molasses", "swiss"}


def stem_word(word: str) -> str:
    """Light suffix stemmer for search/ingredient words.

    Folds plurals and common verb/adjective endings only
    (pastas->pasta, tomatoes->tomato, berries->berry,
    comforting->comfort, healthy->health). Deliberately conservative:
    it never truncates a word into a different food (eggplant stays
    eggplant, peanut stays peanut).
    """
    w = word.lower()
    if w in _STEM_EXCEPTIONS or len(w) <= 2:
        return w
    if w == "leaves":
        return "leaf"
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith("oes"):
        return w[:-2]
    if re.search(r"(?:ses|xes|zes|ches|shes)$", w):
        return w[:-2]
    if w.endswith("ing") and len(w) > 5:
        stem = w[:-3]
        if len(stem) > 2 and stem[-1] == stem[-2] and stem[-1] not in "aeiou":
            stem = stem[:-1]
        return stem
    if w.endswith("ed") and len(w) > 4:
        stem = w[:-2]
        if len(stem) > 2 and stem[-1] == stem[-2] and stem[-1] not in "aeiou":
            stem = stem[:-1]
        return stem
    if w in ("healthy", "creamy"):
        # Adjective forms whose noun stem is a real tag/ingredient word.
        # (A general -y rule would turn berry into berr.)
        return w[:-1]
    if w.endswith("s") and not re.search(r"(?:ss|us|is)$", w):
        return w[:-1]
    return w


def stemmed_tokens(text: str) -> list[str]:
    return [stem_word(t) for t in normalize(text).split()]


# Related search terms, expanded at lower weight than the words the user
# actually typed. Pasta and noodles are related, not identical, so the
# expansion only *adds* the related term once while the exact term is
# repeated by the caller.
SEARCH_SYNONYMS: dict[str, tuple[str, ...]] = {
    "pasta": ("noodle", "spaghetti"),
    "noodle": ("pasta", "ramen"),
    "healthy": ("light", "nutritious", "salad", "vegetable", "high fiber", "low carb"),
    "health": ("light", "nutritious", "salad", "vegetable", "high fiber", "low carb"),
    "warm": ("soup", "stew", "comfort", "hearty", "cozy"),
    "comfort": ("comfort", "soup", "stew", "hearty", "cozy", "casserole"),
    "cozy": ("comfort", "soup", "stew", "hearty"),
    "hearty": ("comfort", "soup", "stew", "filling"),
    "spicy": ("chili", "hot", "curry"),
    "quick": ("fast", "easy"),
    "easy": ("quick", "simple"),
    "creamy": ("cream", "cheese"),
    "cream": ("creamy", "cheese"),
    "cheesy": ("cheese",),
    "sweet": ("dessert",),
    "veggie": ("vegetable",),
    "vegetable": ("veggie",),
    "eggplant": ("aubergine",),
    "aubergine": ("eggplant",),
    "zucchini": ("courgette",),
    "courgette": ("zucchini",),
    "cilantro": ("coriander",),
    "shrimp": ("prawn",),
    "prawn": ("shrimp",),
    "chickpea": ("garbanzo",),
}

_SEARCH_STOPWORDS = {
    "a", "an", "the", "and", "or", "with", "for", "me", "please",
    "something", "anything", "recipe", "recipes", "dish", "dishes",
    "food", "meal", "meals", "idea", "ideas", "i", "want", "make",
}


def expand_search_query(query: str) -> str:
    """Query text for TF-IDF/LSA: stemmed terms (repeated, so exact
    wording dominates) plus one copy of each synonym expansion."""
    tokens = [t for t in normalize(query).split() if t not in _SEARCH_STOPWORDS]
    if not tokens:
        return normalize(query)
    parts: list[str] = []
    for token in tokens:
        stem = stem_word(token)
        # Exact + stemmed forms, weighted above expansions.
        parts.extend([token, stem, stem])
        for synonym in SEARCH_SYNONYMS.get(token, SEARCH_SYNONYMS.get(stem, ())):
            parts.append(synonym)
    return " ".join(parts)


# Plant milks / nut butters / non-wheat flours are not the dairy/gluten
# food their last word suggests. Keep in sync with the TS allergen
# matchers (server/src/utils/allergens.ts, client/src/lib/allergens.ts).
PLANT_MILK_QUALIFIERS: tuple[str, ...] = (
    "almond", "cashew", "coconut", "flax", "hazelnut", "hemp",
    "macadamia", "oat", "pea", "pecan", "pistachio", "rice",
    "soy", "sunflower", "walnut",
)
_NON_DAIRY_BUTTER_QUALIFIERS = (
    "peanut", "almond", "cashew", "hazelnut", "cocoa", "shea",
    "sunflower", "apple",
)
_NON_WHEAT_FLOUR_QUALIFIERS = (
    "almond", "rice", "coconut", "oat", "chickpea", "corn", "tapioca",
    "cassava", "buckwheat", "quinoa", "sorghum", "potato", "soy",
)
# Compound foods that genuinely contain the allergen as a whole word
# inside a longer word, plus named foods that traditionally contain the
# allergen even though their name never says so ("pecorino" is a cheese,
# "worcestershire" sauce is made with anchovies, "nutella" is hazelnut
# and milk, "hummus" is made with tahini). Screening must catch these:
# a dairy-allergic user offered pecorino as a parmesan substitute, or a
# fish-allergic user offered worcestershire for soy sauce, is exactly
# the failure substitution screening exists to prevent. Mirror:
# ``COMPOUND_ALLERGEN_WORDS`` in server/src/utils/allergens.ts.
_COMPOUND_ALLERGEN_WORDS: dict[str, tuple[str, ...]] = {
    # Derivatives whose name hides the allergen (lactose/whey/casein/
    # ghee are milk; albumin/mayonnaise/meringue are egg; seitan/
    # semolina are gluten; tahini is sesame) and alternative names
    # (groundnut = peanut, prawn = shrimp, shoyu = soy sauce).
    "milk": ("buttermilk", "nutella", "custard", "lactose", "whey",
             "casein", "caseinate", "ghee"),
    "dairy": ("buttermilk", "nutella", "custard", "lactose", "whey",
              "casein", "caseinate", "ghee", "pecorino", "gruyere",
              "gouda", "halloumi", "mascarpone", "burrata", "provolone",
              "edam", "cheesecake"),
    "egg": ("eggnog", "aioli", "hollandaise", "bearnaise", "custard",
            "brioche", "mayonnaise", "mayo", "albumin", "ovalbumin",
            "meringue", "lysozyme"),
    "cheese": (
        "cheesecake", "pecorino", "gruyere", "gouda", "halloumi",
        "mascarpone", "burrata", "provolone", "edam",
    ),
    "butter": ("croissant", "brioche", "hollandaise", "bearnaise", "ghee"),
    "flour": ("brioche", "croissant"),
    "wheat": ("brioche", "croissant", "semolina", "durum", "spelt",
              "farro", "kamut", "bulgur", "couscous", "seitan"),
    "gluten": ("seitan", "semolina", "bulgur", "couscous", "malt",
               "spelt", "farro", "kamut", "durum"),
    "bread": ("breadcrumb", "breadcrumbs"),
    "anchovy": ("worcestershire",),
    "fish": ("worcestershire",),
    "hazelnut": ("nutella",),
    "almond": ("marzipan", "frangipane"),
    "peanut": ("groundnut",),
    "shrimp": ("prawn",),
    "casein": ("caseinate",),
    "sesame": ("hummus", "tahini"),
    "tahini": ("hummus",),
    "soy": ("shoyu", "tofu", "tempeh", "edamame", "miso", "tamari"),
}

# "<group>-free <head>" labels: "gluten-free flour" is not wheat flour,
# "dairy-free cheese" is not cheese, "egg-free mayonnaise" has no egg.
# The qualifier must sit just before the head (gap of at most two
# tokens, e.g. "certified gluten-free oat flour") so an unrelated
# "-free" elsewhere in the string cannot hide a real allergen.
_FREE_QUALIFIER_SUPPRESSES: dict[str, frozenset[str]] = {
    "gluten": frozenset({
        "flour", "bread", "pasta", "couscous", "bulgur", "semolina",
        "barley", "rye", "seitan", "wheat", "all purpose flour",
    }),
    "wheat": frozenset({
        "flour", "bread", "pasta", "couscous", "bulgur", "semolina",
        "barley", "rye", "seitan", "gluten", "all purpose flour",
    }),
    "dairy": frozenset({
        "milk", "butter", "cheese", "cream", "yogurt", "yoghurt",
        "buttermilk", "ghee", "casein", "whey", "ricotta", "parmesan",
        "mozzarella", "cheddar", "brie", "feta", "paneer",
        "sour cream", "heavy cream",
    }),
    "milk": frozenset({"milk", "cheese", "butter", "cream", "yogurt", "yoghurt"}),
    "egg": frozenset({"egg", "mayonnaise", "mayo", "meringue", "egg yolk", "egg white"}),
    "eggs": frozenset({"egg", "mayonnaise", "mayo", "meringue", "egg yolk", "egg white"}),
    "soy": frozenset({
        "soy", "tofu", "tempeh", "edamame", "miso", "tamari",
        "soy sauce", "soy milk", "soy lecithin",
    }),
    "sesame": frozenset({"sesame", "tahini", "sesame oil", "sesame seed"}),
    "nut": frozenset({
        "almond", "walnut", "cashew", "pecan", "pistachio", "hazelnut",
        "macadamia", "brazil nut", "pine nut", "chestnut", "peanut",
        "peanut butter", "nut",
    }),
    "peanut": frozenset({"peanut", "peanut butter", "peanut oil"}),
    "sugar": frozenset({"sugar"}),
}

# Words that negate the allergen term right after them ("no peanut",
# "without egg", "avoid adding milk", "free from soy"). One filler
# verb may sit between the negator and the term.
_NEGATORS = frozenset({
    "no", "not", "never", "without", "avoid", "omit", "skip",
    # "replace/swap the butter with oil" names the food being removed.
    "replace", "swap", "substitute",
})
_NEGATOR_FILLERS = frozenset({"add", "adding", "use", "using", "any", "the"})


def _occurrence_is_negated(tokens: list[str], start: int, term_tokens: list[str]) -> bool:
    """True when this occurrence of the term is explicitly negated:
    "<term>-free", "free from/of <term>", "no/without <term>", or a
    "<group>-free" qualifier just before a head it suppresses."""
    end = start + len(term_tokens)
    # "<term>-free" / "<term> free" ("gluten-free blend", "sugar free"),
    # and "<term> substitute/alternative" ("egg substitute" has no egg).
    if end < len(tokens) and tokens[end] in ("free", "substitute", "alternative"):
        return True
    before = tokens[max(0, start - 4) : start]
    # "instead of butter, use oil" names the food being removed.
    if "instead" in before:
        return True
    # "free from soy", "free of wheat" (also "free from soy and wheat":
    # the second term sits within the same short window).
    if "free" in before and any(w in ("from", "of") for w in before):
        return True
    if before and before[-1] in _NEGATORS:
        return True
    if len(before) >= 2 and before[-2] in _NEGATORS and before[-1] in _NEGATOR_FILLERS:
        return True
    # "<group>-free <head>": qualifier pair ending at most one token
    # before the head ("gluten-free flour", "dairy-free ice cream").
    # A wider gap would let "peanut-free kitchen, add peanut oil"
    # hide the real peanut.
    term_text = " ".join(term_tokens)
    for i in range(max(0, start - 3), start - 1):
        if (
            tokens[i + 1] == "free"
            and start - (i + 2) <= 1
            and term_text in _FREE_QUALIFIER_SUPPRESSES.get(tokens[i], frozenset())
        ):
            return True
    return False


def _strip_qualified(tokens: list[str], qualifiers: Iterable[str], head: str) -> list[str]:
    quals = set(qualifiers)
    out: list[str] = []
    i = 0
    while i < len(tokens):
        if tokens[i] in quals and i + 1 < len(tokens) and stem_word(tokens[i + 1]) == head:
            i += 2
            continue
        # "sunflower seed butter" / "pumpkin seed butter": the seed
        # sits between qualifier and head.
        if (
            tokens[i] in quals
            and i + 2 < len(tokens)
            and tokens[i + 1] == "seed"
            and stem_word(tokens[i + 2]) == head
        ):
            i += 3
            continue
        out.append(tokens[i])
        i += 1
    return out


def _strip_phrase(tokens: list[str], phrase: tuple[str, ...]) -> list[str]:
    """Remove every occurrence of an exact token phrase (safe compound)."""
    out: list[str] = []
    i = 0
    n = len(phrase)
    while i < len(tokens):
        if tuple(tokens[i : i + n]) == phrase:
            i += n
            continue
        out.append(tokens[i])
        i += 1
    return out


def allergen_term_matches(term: str, ingredient: str) -> bool:
    """Whole-word/phrase allergen match (stemmed), never substring.

    "egg" matches "egg white"/"eggs" but not "eggplant"; "pea" does not
    match "peanut"; "rice" does not match "licorice"; a bare "milk"
    matches "buttermilk" but not "coconut milk"; "butter" does not
    match "peanut butter"; "flour" does not match "almond flour".
    """
    term_tokens = stemmed_tokens(term)
    if not term_tokens:
        return False
    ing_tokens = stemmed_tokens(ingredient)
    if term_tokens == ["milk"]:
        ing_tokens = _strip_qualified(ing_tokens, PLANT_MILK_QUALIFIERS, "milk")
    elif term_tokens == ["butter"]:
        ing_tokens = _strip_qualified(ing_tokens, _NON_DAIRY_BUTTER_QUALIFIERS, "butter")
        # "butter beans" are lima beans, not dairy.
        ing_tokens = _strip_phrase(ing_tokens, ("butter", "bean"))
    elif term_tokens == ["flour"]:
        ing_tokens = _strip_qualified(ing_tokens, _NON_WHEAT_FLOUR_QUALIFIERS, "flour")
    elif term_tokens == ["cream"]:
        # "coconut cream" is not dairy cream (vegan/dairy-free checks
        # rely on this the same way plant milks rely on the milk rule);
        # "cream of tartar" is a leavening acid, also not dairy.
        ing_tokens = _strip_qualified(ing_tokens, PLANT_MILK_QUALIFIERS, "cream")
        ing_tokens = _strip_phrase(ing_tokens, ("cream", "of", "tartar"))
    elif term_tokens in (["yogurt"], ["yoghurt"]):
        # "coconut yogurt" / "soy yogurt" are plant yogurts, not dairy
        # (a soy allergy still catches soy yogurt via the soy term).
        ing_tokens = _strip_qualified(
            ing_tokens, PLANT_MILK_QUALIFIERS, term_tokens[0])
    elif term_tokens == ["cheese"]:
        # "vegan cheese" / "plant based cheese" contain no dairy cheese.
        ing_tokens = _strip_qualified(ing_tokens, ("vegan",), "cheese")
        ing_tokens = _strip_phrase(ing_tokens, ("plant", "based", "cheese"))
    n = len(term_tokens)
    for i in range(len(ing_tokens) - n + 1):
        if ing_tokens[i : i + n] == term_tokens and not _occurrence_is_negated(
            ing_tokens, i, term_tokens
        ):
            return True
    if n == 1:
        compounds = _COMPOUND_ALLERGEN_WORDS.get(term_tokens[0], ())
        return any(
            tok in compounds and not _occurrence_is_negated(ing_tokens, i, [tok])
            for i, tok in enumerate(ing_tokens)
        )
    return False


# Descriptor dropping + same-food aliases live in the canonical
# ingredient registry (app.ingredient_registry); _canonical_tokens
# delegates to it so every matcher folds names the same way.
# Heads where a lone modifier is a different food (rice != rice vinegar,
# soy != soy sauce, chicken != chicken broth, garlic != garlic powder).
_MODIFIER_ONLY_HEADS = {
    "vinegar", "sauce", "oil", "stock", "broth", "powder", "extract",
    "juice", "paste",
}
# Heads where a non-default qualifier changes the food (butter != peanut
# butter, milk != coconut milk, flour != almond flour).
_QUALIFIED_HEADS = {"butter", "milk", "flour"}


def _canonical_tokens(name: str) -> list[str]:
    # Deferred import: the registry imports normalize/stemmed_tokens
    # from this module, so importing it at module level would cycle.
    from .ingredient_registry import canonical_name

    return canonical_name(name).split()


def ingredient_names_match(a: str, b: str) -> bool:
    """Pantry-vs-recipe ingredient match on whole words.

    "chicken" matches "chicken breast" and "olive oil" matches
    "extra virgin olive oil", but "egg"/"eggplant", "rice"/"licorice",
    "pea"/"peanut", "butter"/"peanut butter", "milk"/"coconut milk"
    and "olive oil"/"sesame oil" do not match.
    """
    ta, tb = _canonical_tokens(a), _canonical_tokens(b)
    if not ta or not tb:
        return False
    if ta == tb:
        return True
    short, long = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    n = len(short)
    starts = [i for i in range(len(long) - n + 1) if long[i : i + n] == short]
    if not starts:
        return False
    if n == 1:
        token = short[0]
        for i in starts:
            # Lone modifier before a transforming head: different food.
            if i == 0 and len(long) > 1 and long[-1] in _MODIFIER_ONLY_HEADS:
                continue
            # Lone head with a qualifier that changes the food.
            if (
                token in _QUALIFIED_HEADS
                and i > 0
                and not allergen_term_matches(token, " ".join(long))
            ):
                continue
            return True
        return False
    return True
