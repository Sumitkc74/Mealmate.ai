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
# inside a longer word.
_COMPOUND_ALLERGEN_WORDS: dict[str, tuple[str, ...]] = {
    "milk": ("buttermilk",),
    "egg": ("eggnog",),
    "cheese": ("cheesecake",),
    "bread": ("breadcrumb", "breadcrumbs"),
}


def _strip_qualified(tokens: list[str], qualifiers: Iterable[str], head: str) -> list[str]:
    quals = set(qualifiers)
    out: list[str] = []
    i = 0
    while i < len(tokens):
        if tokens[i] in quals and i + 1 < len(tokens) and stem_word(tokens[i + 1]) == head:
            i += 2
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
    elif term_tokens == ["flour"]:
        ing_tokens = _strip_qualified(ing_tokens, _NON_WHEAT_FLOUR_QUALIFIERS, "flour")
    elif term_tokens == ["cream"]:
        # "coconut cream" is not dairy cream (vegan/dairy-free checks
        # rely on this the same way plant milks rely on the milk rule).
        ing_tokens = _strip_qualified(ing_tokens, PLANT_MILK_QUALIFIERS, "cream")
    n = len(term_tokens)
    if any(ing_tokens[i : i + n] == term_tokens for i in range(len(ing_tokens) - n + 1)):
        return True
    if n == 1:
        compounds = _COMPOUND_ALLERGEN_WORDS.get(term_tokens[0], ())
        return any(tok in compounds for tok in ing_tokens)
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
