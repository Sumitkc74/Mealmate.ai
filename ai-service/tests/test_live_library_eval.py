"""Tests for the live-library evaluation harness (eval/eval_live_library.py).

Case derivation is pure and deterministic, so it is tested on a small
fixture corpus; the committed 99-recipe snapshot is checked for shape
only (its exact contents change whenever it is re-fetched).
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

_EVAL_PATH = Path(__file__).resolve().parent.parent / "eval" / "eval_live_library.py"
_spec = importlib.util.spec_from_file_location("eval_live_library", _EVAL_PATH)
assert _spec is not None and _spec.loader is not None
live = importlib.util.module_from_spec(_spec)
sys.modules["eval_live_library"] = live
_spec.loader.exec_module(live)

FIXTURE = [
    {"recipe_id": "a", "title": "A", "cuisine": "nepali", "tags": ["vegan", "dinner"],
     "ingredients": ["rice", "lentils", "garlic", "ginger"]},
    {"recipe_id": "b", "title": "B", "cuisine": "nepali", "tags": ["vegan", "soup"],
     "ingredients": ["lentils", "tomato", "garlic", "cumin"]},
    {"recipe_id": "c", "title": "C", "cuisine": "nepali", "tags": ["dinner"],
     "ingredients": ["rice", "chicken", "garlic", "turmeric"]},
    {"recipe_id": "d", "title": "D", "cuisine": "thai", "tags": ["soup", "spicy"],
     "ingredients": ["coconut milk", "lemongrass", "chili", "lime"]},
    {"recipe_id": "e", "title": "E", "cuisine": "thai", "tags": ["soup"],
     "ingredients": ["rice noodles", "peanut", "lime", "sprouts"]},
    {"recipe_id": "f", "title": "F", "cuisine": "thai", "tags": ["dinner", "spicy"],
     "ingredients": ["rice", "basil", "chili", "garlic"]},
]


def test_to_corpus_maps_live_api_shape_without_inventing():
    items = [{
        "_id": "abc", "slug": "dal-bhat-x", "title": "Dal Bhat",
        "ingredients": [{"name": "rice", "quantity": 1}, {"name": "lentils"}],
        "tags": ["vegan"], "cuisine": "nepali", "prepTime": 10, "cookTime": 30,
        "difficulty": "easy",
    }, {
        "_id": "def", "title": "No Slug", "ingredients": [], "tags": None,
        "cuisine": None,
    }]
    corpus = live.to_corpus(items)
    assert corpus[0]["recipe_id"] == "dal-bhat-x"
    assert corpus[0]["ingredients"] == ["rice", "lentils"]
    assert corpus[0]["prep_time"] == 10
    # Missing slug falls back to the Mongo id; missing tags/cuisine stay empty.
    assert corpus[1]["recipe_id"] == "def"
    assert corpus[1]["tags"] == [] and corpus[1]["cuisine"] == ""


def test_build_cases_derives_labels_by_the_stated_rules():
    cases = live.build_cases(FIXTURE)
    meta = {c["id"]: c for c in cases["search_metadata"]}
    # Cuisine with 3 recipes and tag with 3 recipes both become queries.
    assert meta["meta-cuisine-nepali"]["expected_recipe_ids"] == ["a", "b", "c"]
    assert meta["meta-tag-soup"]["expected_recipe_ids"] == ["b", "d", "e"]
    # Cuisine+tag combo needs both to match.
    assert meta["meta-nepali-vegan"]["expected_recipe_ids"] == ["a", "b"]
    assert meta["meta-nepali-vegan"]["query"] == "nepali vegan"
    # Every case carries its derivation rule (no silent labels).
    for section in cases.values():
        for case in section:
            assert case["rule"]
            assert case["expected_recipe_ids"]


def test_pantry_cases_use_every_second_ingredient_of_the_expected_recipe():
    cases = live.build_cases(FIXTURE)
    pantry = {c["id"]: c for c in cases["recommend_pantry"]}
    assert len(pantry) == len(FIXTURE)
    assert pantry["pantry-a"]["pantry_ingredients"] == ["rice", "garlic"]
    assert pantry["pantry-a"]["expected_recipe_ids"] == ["a"]


def test_similar_cases_require_same_cuisine_and_a_shared_tag():
    cases = live.build_cases(FIXTURE)
    similar = {c["seed_recipe_id"]: c for c in cases["similar"]}
    # a (nepali, vegan+dinner): b shares vegan, c shares dinner.
    assert similar["a"]["expected_recipe_ids"] == ["b", "c"]
    # d (thai, soup+spicy): e shares soup, f shares spicy; b is soup but nepali.
    assert similar["d"]["expected_recipe_ids"] == ["e", "f"]
    for case in cases["similar"]:
        assert case["seed_recipe_id"] not in case["expected_recipe_ids"]


def test_ingredient_cases_need_a_shared_token_in_range():
    cases = live.build_cases(FIXTURE)
    ing = {c["query"]: c for c in cases["search_ingredient"]}
    # garlic is in a, b, c, f (4 recipes, in the 3-12 band).
    assert ing["garlic"]["expected_recipe_ids"] == ["a", "b", "c", "f"]
    # lemongrass appears once: no case. Stopwords never become queries.
    assert "lemongrass" not in ing
    assert "fresh" not in ing


def test_committed_snapshot_is_the_full_live_library_shape():
    corpus = json.loads(live.CORPUS_PATH.read_text(encoding="utf-8"))
    provenance = json.loads(
        (live.DATASETS / "corpus_live99.provenance.json").read_text(encoding="utf-8"))
    assert len(corpus) == provenance["api_total"] == provenance["fetched"]
    assert len(corpus) >= 90  # complete library, not a sample
    ids = [r["recipe_id"] for r in corpus]
    assert len(set(ids)) == len(ids)
    for recipe in corpus:
        assert recipe["title"] and recipe["ingredients"]
    cases = live.build_cases(corpus)
    covered = {rid for section in cases.values() for c in section
               for rid in c["expected_recipe_ids"]}
    assert covered == set(ids)  # every live recipe is labeled somewhere
