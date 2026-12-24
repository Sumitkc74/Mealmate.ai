"""False ingredient matches: whole-word allergen/pantry matching.

"egg" must not match "eggplant", "rice" must not match "licorice",
"pea" must not match "peanut" — in every copy of the matcher
(recommender, planner, rag, recipe_gen, knowledge_graph).
"""

from __future__ import annotations

import pytest

from app._text import allergen_term_matches, ingredient_names_match, stem_word
from app.knowledge_graph import _term_matches
from app.planner import _term_matches_ingredient as planner_matches
from app.rag import _term_matches_ingredient as rag_matches
from app.recipe_gen import _term_matches_ingredient as gen_matches
from app.recommender import _term_matches_ingredient as rec_matches

ALL_MATCHERS = [allergen_term_matches, _term_matches, planner_matches,
                rag_matches, gen_matches, rec_matches]


@pytest.mark.parametrize("matcher", ALL_MATCHERS)
@pytest.mark.parametrize(
    "term,ingredient,expected",
    [
        ("egg", "eggplant", False),
        ("eggs", "eggplant", False),
        ("egg", "egg white", True),
        ("egg", "eggs", True),
        ("pea", "peanut", False),
        ("pea", "peas", True),
        ("rice", "licorice", False),
        ("rice", "brown rice", True),
        ("nut", "coconut", False),
        ("nut", "pine nuts", True),
        ("milk", "coconut milk", False),
        ("milk", "buttermilk", True),
        ("milk", "whole milk", True),
        ("butter", "peanut butter", False),
        ("butter", "salted butter", True),
        ("flour", "almond flour", False),
        ("flour", "all-purpose flour", True),
        ("soy", "soy sauce", True),
        ("peanut", "peanut butter", True),
    ],
)
def test_allergen_whole_word(matcher, term, ingredient, expected) -> None:
    assert matcher(term, ingredient) is expected


@pytest.mark.parametrize(
    "a,b,expected",
    [
        ("egg", "eggplant", False),
        ("rice", "licorice", False),
        ("pea", "peanut", False),
        ("butter", "peanut butter", False),
        ("milk", "coconut milk", False),
        ("olive oil", "sesame oil", False),
        ("rice", "rice vinegar", False),
        ("chicken", "chicken broth", False),
        ("chicken", "chicken breast", True),
        ("olive oil", "extra virgin olive oil", True),
        ("tomatoes", "tomato", True),
        ("scallions", "green onions", True),
    ],
)
def test_pantry_ingredient_match(a, b, expected) -> None:
    assert ingredient_names_match(a, b) is expected


def test_stemming_never_truncates_into_another_food() -> None:
    assert stem_word("eggplant") == "eggplant"
    assert stem_word("peanut") == "peanut"
    assert stem_word("pastas") == "pasta"
    assert stem_word("comforting") == "comfort"
    assert stem_word("berries") == stem_word("berry") == "berry"
