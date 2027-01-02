"""Deterministic validation of LLM output (never an LLM self-check).

The prompts in recipe_gen / planner / chat ask the model to honour
allergies, hard dietary rules and explicit "only these ingredients"
restrictions. This module is the code that checks it actually did,
reusing the existing whole-word allergen matcher
(:func:`app._text.allergen_term_matches`), the allergen-group expansion
(:meth:`KnowledgeGraph.expand_allergens`), the hard-diet term lists
(:func:`app.dietary.dietary_conflict`) and the canonical ingredient
registry. Callers retry once with a correction naming the violation,
then reject the output instead of showing/saving it.

Scope limits (deliberate, proportionate):
- Only *explicit* ingredient restrictions are enforced ("using only
  tomato, rice and garlic", "only what's in my pantry"). A plain
  "with tomato and rice" is a dish description, not a closed list, so
  it stays prompt-only rather than risking false rejections.
- Free-text ingredient detection knows the registry vocabulary
  (data/ingredient_metadata.json + aliases). An invented ingredient
  outside that vocabulary is caught in a structured ingredient list
  (compared against the allowed list) but may be missed when it only
  appears in prose.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache

from ._text import (
    allergen_term_matches,
    ingredient_names_match,
    normalize,
    stemmed_tokens,
)
from .dietary import dietary_conflict
from .ingredient_registry import registry
from .knowledge_graph import get_knowledge_graph


@dataclass(frozen=True)
class OutputViolation:
    """One deterministic reason an LLM output must not be shown/saved."""

    kind: str  # "allergy" | "dietary" | "unsupported_ingredient"
    term: str  # offending allergen / ingredient / text
    preference: str | None = None  # hard diet broken, for kind="dietary"

    def correction(self, allowed: list[str] | None = None) -> str:
        if self.kind == "allergy":
            return (
                f"Your previous answer included {self.term}, which the user "
                "is allergic to. Answer again without it or any related "
                "allergen, and do not name it as an ingredient to use."
            )
        if self.kind == "dietary":
            return (
                f"Your previous answer included {self.term}, which breaks "
                f"the user's {self.preference} diet. Answer again without "
                "it, substituting something that fits the diet."
            )
        allowed_text = ", ".join(allowed or []) or "the allowed ingredients"
        return (
            f"Your previous answer used {self.term}, which is not in the "
            f"user's allowed ingredients ({allowed_text}). Answer again "
            "using ONLY the allowed ingredients; do not add anything else, "
            "not even salt, water, oil or garnish."
        )


def _screen_texts(texts: list[str] | tuple[str, ...]) -> list[str]:
    # "stir until creamy" is a texture, not cream (same neutralisation
    # recipe_gen applies before screening).
    return [
        re.sub(r"\bcreamy\b", "smooth", t, flags=re.IGNORECASE)
        for t in texts
        if t and t.strip()
    ]


def allergy_violation(
    texts: list[str] | tuple[str, ...], allergies: list[str] | None
) -> OutputViolation | None:
    """First expanded allergen term found in any text, else None.

    Group allergies ("dairy") expand to concrete members (milk, butter,
    cheese, ...). Explicit negations ("without peanut", "instead of
    butter", "peanut-free") are handled by the matcher itself, so
    explaining a substitution away from an allergen still passes.
    """
    clean = [a for a in (allergies or []) if a and a.strip()]
    if not clean:
        return None
    expanded = get_knowledge_graph().expand_allergens(clean)
    for text in _screen_texts(texts):
        for term in sorted(expanded):
            token = term.strip().lower()
            if token and allergen_term_matches(token, text):
                return OutputViolation(kind="allergy", term=term)
    return None


def dietary_violation(
    texts: list[str] | tuple[str, ...], preferences: list[str] | None
) -> OutputViolation | None:
    """Hard-diet (vegan/vegetarian/gluten-free/...) violation, if any.
    Soft preferences (keto, mediterranean, ...) never violate."""
    conflict = dietary_conflict(_screen_texts(texts), preferences)
    if conflict is None:
        return None
    text, preference = conflict
    return OutputViolation(kind="dietary", term=text, preference=preference)


def allergy_or_dietary_violation(
    texts: list[str] | tuple[str, ...],
    allergies: list[str] | None,
    preferences: list[str] | None,
) -> OutputViolation | None:
    return allergy_violation(texts, allergies) or dietary_violation(
        texts, preferences
    )


# ---------------------------------------------------------------------------
# Explicit "only these ingredients" restrictions
# ---------------------------------------------------------------------------

# "using only X, Y and Z" / "only using ..." / "made with only ..." /
# "nothing but ..." / "just X, Y and Z" after a cooking verb. The list
# runs to the end of the sentence/clause.
_ONLY_LIST_RE = re.compile(
    r"\b(?:using only|only using|use only|only use|made (?:with|from) only|"
    r"with only|nothing but|only these ingredients?|only the following"
    r"(?: ingredients?)?)\b[:\s]*(?P<list>[^.!?\n]+)",
    re.IGNORECASE,
)
_PANTRY_ONLY_RE = re.compile(
    r"\bonly\b[^.!?\n]{0,60}\bpantry\b|\bpantry\b[^.!?\n]{0,30}\bonly\b|"
    r"\bonly (?:the )?ingredients? (?:i|we) have\b|"
    r"\bnothing (?:else|extra)\b[^.!?\n]{0,40}\bpantry\b",
    re.IGNORECASE,
)
# Trailing purpose clauses that are not part of the ingredient list.
_LIST_TAIL_RE = re.compile(
    r"\b(?:for (?:dinner|lunch|breakfast|tonight|me|us|a meal)|please|"
    r"thanks?|recipe|dish|meal)\b.*$",
    re.IGNORECASE,
)
_ITEM_LEAD_RE = re.compile(
    r"^(?:\d+(?:\.\d+)?\s*(?:g|kg|ml|l|cups?|tbsp|tsp|pieces?|cloves?)?\s+|"
    r"some\s+|a\s+|an\s+|the\s+|fresh\s+|leftover\s+)+",
    re.IGNORECASE,
)
# Words that mean the captured text is a sentence, not an ingredient
# list; parsing it would risk false rejections, so give up instead.
_NON_LIST_WORDS = frozenset(
    {
        "i", "we", "you", "what", "how", "can", "could", "should", "make",
        "cook", "suggest", "want", "have", "has", "in", "my", "pantry",
        "ingredients", "ingredient", "anything", "something", "else",
    }
)


def parse_only_ingredients(text: str) -> list[str] | None:
    """Ingredient list from an explicit "only ..." restriction, else None.

    "Make a recipe using only tomato, rice and garlic" ->
    ["tomato", "rice", "garlic"]. Returns None when there is no explicit
    closed list, or when the captured text does not look like a list
    (better prompt-only than a false rejection).
    """
    if not text:
        return None
    match = _ONLY_LIST_RE.search(text)
    if not match:
        return None
    raw = _LIST_TAIL_RE.sub("", match.group("list")).strip(" ,;:")
    if not raw:
        return None
    parts = re.split(r",|;|&|\+|\band\b", raw, flags=re.IGNORECASE)
    items: list[str] = []
    for part in parts:
        item = _ITEM_LEAD_RE.sub("", part.strip(" ,;:")).strip()
        item = re.sub(r"\s+", " ", item.lower())
        if not item:
            continue
        words = item.split()
        if len(words) > 4 or any(w in _NON_LIST_WORDS for w in words):
            return None
        if not re.fullmatch(r"[a-z][a-z\s-]*", item):
            return None
        if item not in items:
            items.append(item)
    return items or None


def pantry_only_restriction(text: str) -> bool:
    """True when the user explicitly restricts to their pantry, e.g.
    "using only what's in my pantry" / "pantry ingredients only"."""
    return bool(text and _PANTRY_ONLY_RE.search(text))


def allowed_ingredients_for(
    user_text: str, pantry: list[str] | None
) -> list[str] | None:
    """Closed allowed-ingredient list for a user request, else None.

    An explicit named list wins; a pantry-only restriction allows the
    pantry (possibly empty). None means no closed restriction was
    stated, so invented-ingredient checking does not apply.
    """
    named = parse_only_ingredients(user_text)
    if named:
        return named
    if pantry_only_restriction(user_text):
        return [p for p in (pantry or []) if p and p.strip()]
    return None


def _is_allowed(name: str, allowed: list[str]) -> bool:
    return any(ingredient_names_match(name, item) for item in allowed)


def unsupported_ingredients(
    ingredient_names: list[str] | tuple[str, ...], allowed: list[str]
) -> list[str]:
    """Structured ingredient names outside the allowed list.

    Uses the existing pantry matcher: allowed "chicken" covers
    "chicken breast", allowed "olive oil" covers "oil", but allowed
    "chicken" does not cover "chicken broth" and allowed "butter"
    does not cover "peanut butter".
    """
    return [n for n in ingredient_names if n and not _is_allowed(n, allowed)]


# Registry words that are also ordinary English in cooking prose;
# flagging them would reject safe replies ("squash the garlic" is a
# verb, "dates" is usually the calendar in chat). Structured lists are
# still checked exactly, so nothing is lost there.
_AMBIGUOUS_PROSE_WORDS = frozenset({"dates", "ice", "jam", "squash"})


@lru_cache(maxsize=1)
def _known_ingredient_names() -> tuple[tuple[str, frozenset[str]], ...]:
    names: set[str] = set()
    for entry in registry().values():
        names.add(entry.name)
        names.update(entry.aliases)
    # Longest first so "olive oil" is reported, not also "oil". Stemmed
    # tokens ride along as a cheap prefilter: a name whose words are not
    # all in the prose cannot be mentioned in it.
    return tuple(
        (n, frozenset(stemmed_tokens(n)))
        for n in sorted(
            (n for n in names if n and n not in _AMBIGUOUS_PROSE_WORDS),
            key=lambda n: (-len(n.split()), -len(n)),
        )
    )


def unsupported_mentions(
    texts: list[str] | tuple[str, ...], allowed: list[str]
) -> list[str]:
    """Known ingredients mentioned in prose but outside the allowed list.

    Catches an invented ingredient hidden in instructions/reply text
    ("serve with grated parmesan") even when the structured list is
    clean. Negated mentions ("without parmesan") pass via the matcher.
    A mention already covered by a longer allowed/flagged phrase is
    not reported twice.
    """
    screened = _screen_texts(texts)
    prose_tokens: set[str] = set()
    for text in screened:
        prose_tokens.update(stemmed_tokens(text))
    found: list[str] = []
    covered: list[str] = []
    for name, name_tokens in _known_ingredient_names():
        if not name_tokens <= prose_tokens:
            continue
        if _is_allowed(name, allowed):
            covered.append(name)
            continue
        if any(
            ingredient_names_match(name, longer) and normalize(name) != normalize(longer)
            for longer in covered
        ):
            continue
        if any(allergen_term_matches(name, text) for text in screened):
            found.append(name)
            covered.append(name)
    return found


def validate_output(
    texts: list[str] | tuple[str, ...],
    *,
    allergies: list[str] | None = None,
    preferences: list[str] | None = None,
    allowed: list[str] | None = None,
    ingredient_names: list[str] | tuple[str, ...] = (),
) -> OutputViolation | None:
    """First violation in an LLM output: allergy, then hard diet, then
    unsupported/invented ingredient (structured list, then prose)."""
    violation = allergy_or_dietary_violation(texts, allergies, preferences)
    if violation is not None:
        return violation
    if allowed is not None:
        bad = unsupported_ingredients(ingredient_names, allowed)
        if not bad:
            bad = unsupported_mentions(texts, allowed)
        if bad:
            return OutputViolation(
                kind="unsupported_ingredient", term=bad[0]
            )
    return None
