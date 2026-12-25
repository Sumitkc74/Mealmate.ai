"""Tests for semantic search: RecommenderService.search() and POST /search."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app._text import Recipe
from app.dietary import parse_search_intent
from app.recommender import SEARCH_MIN_SCORE, RecommenderService


def _make_service() -> RecommenderService:
    s = RecommenderService()
    s.load()
    return s


def test_search_ranks_relevant_recipe_first() -> None:
    s = _make_service()
    results = s.search("tomato basil pasta", top_k=5)
    assert results
    assert results[0].recipe_id == "tomato-pasta"
    scores = [r.score for r in results]
    assert scores == sorted(scores, reverse=True)
    assert all(score > SEARCH_MIN_SCORE for score in scores)


def test_search_populates_signals_and_plain_reason() -> None:
    s = _make_service()
    results = s.search("spicy noodle soup", top_k=3)
    assert results
    for r in results:
        assert {sig.name for sig in r.signals} == {"tfidf", "lsa"}
        assert {sig.name: sig.weight for sig in r.signals} == {"tfidf": 0.65, "lsa": 0.35}
        assert r.reason.startswith("Matches your search")


def test_search_semantic_wording_finds_related_recipes() -> None:
    # "creamy" is not an ingredient/tag word-for-word match for most of
    # these; the LSA signal should still surface Italian pasta dishes.
    s = _make_service()
    results = s.search("creamy italian pasta", top_k=5)
    assert results
    italian_pasta = {
        "tomato-pasta",
        "pesto-pasta",
        "carbonara",
        "veggie-lasagna",
        "mushroom-risotto",
        "gnocchi-sage",
        "mac-and-cheese",
    }
    assert results[0].recipe_id in italian_pasta


def test_search_allergy_is_a_hard_filter() -> None:
    s = _make_service()
    results = s.search("thai peanut noodles", top_k=10, allergies=["peanut"])
    ids = {r.recipe_id for r in results}
    # Both bundled recipes containing peanut must be excluded.
    assert "pad-thai" not in ids
    assert "thai-papaya-salad" not in ids
    for r in results:
        recipe = next(rec for rec in s.recipes if rec.recipe_id == r.recipe_id)
        assert not any("peanut" in ing.lower() for ing in recipe.ingredients)


def test_search_group_allergy_expands_to_members() -> None:
    s = _make_service()
    results = s.search("cheese pasta", top_k=10, allergies=["dairy"])
    for r in results:
        recipe = next(rec for rec in s.recipes if rec.recipe_id == r.recipe_id)
        assert not any("cheese" in ing.lower() for ing in recipe.ingredients)


def test_search_empty_query_returns_nothing() -> None:
    s = _make_service()
    assert s.search("") == []
    assert s.search("   ") == []
    assert s.search("!!!") == []


def test_search_unrelated_query_returns_nothing() -> None:
    s = _make_service()
    assert s.search("quantum rocket spaceship") == []


def test_search_respects_allowed_recipe_ids() -> None:
    s = _make_service()
    allowed = {"tomato-pasta", "carbonara"}
    results = s.search("pasta", top_k=10, allowed_recipe_ids=allowed)
    assert results
    assert {r.recipe_id for r in results} <= allowed
    assert s.search("pasta", allowed_recipe_ids=set()) == []


def test_search_respects_top_k() -> None:
    s = _make_service()
    assert len(s.search("soup", top_k=2)) == 2


def test_search_endpoint_returns_ranked_results() -> None:
    client = TestClient(app)
    resp = client.post("/search", json={"query": "tomato basil pasta", "top_k": 3})
    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert body["query"] == "tomato basil pasta"
    assert body["count"] == len(body["results"]) >= 1
    assert body["results"][0]["recipe_id"] == "tomato-pasta"
    assert {sig["name"] for sig in body["results"][0]["signals"]} == {"tfidf", "lsa"}


def test_search_endpoint_constrains_to_caller_supplied_recipes() -> None:
    client = TestClient(app)
    resp = client.post(
        "/search",
        json={
            "query": "quinoa kale soup",
            "top_k": 5,
            "recipes": [
                {
                    "id": "search-test-quinoa-soup",
                    "title": "Quinoa Kale Soup",
                    "cuisine": "american",
                    "ingredients": ["quinoa", "kale", "vegetable broth"],
                    "tags": ["soup", "vegan"],
                },
                {
                    "id": "search-test-beet-salad",
                    "title": "Beet Salad",
                    "cuisine": "american",
                    "ingredients": ["beet", "walnuts", "goat cheese"],
                    "tags": ["salad"],
                },
            ],
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["count"] >= 1
    assert {r["recipe_id"] for r in body["results"]} <= {
        "search-test-quinoa-soup",
        "search-test-beet-salad",
    }
    assert body["results"][0]["recipe_id"] == "search-test-quinoa-soup"


def test_search_endpoint_rejects_invalid_input() -> None:
    client = TestClient(app)
    assert client.post("/search", json={"query": ""}).status_code == 422
    assert client.post("/search", json={"query": "soup", "top_k": 0}).status_code == 422
    assert client.post("/search", json={"query": "soup", "top_k": 51}).status_code == 422


def test_capabilities_advertises_semantic_search() -> None:
    client = TestClient(app)
    resp = client.get("/capabilities")
    assert resp.status_code == 200
    assert resp.json()["features"]["semantic_search"] is True


def test_search_plural_stemming_and_synonym_ranking() -> None:
    # "pastas" (plural) must find pasta; noodle dishes are related,
    # not identical, so they rank below real pasta.
    s = _make_service()
    results = s.search("pastas", top_k=5)
    assert results
    assert "pasta" in results[0].recipe_id or results[0].recipe_id in {
        "carbonara", "veggie-lasagna", "mac-and-cheese", "gnocchi-sage",
    }


def test_search_healthy_concept() -> None:
    s = _make_service()
    results = s.search("healthy", top_k=5)
    assert results
    healthyish = {
        "greek-salad", "caprese-salad", "quinoa-bowl", "buddha-bowl",
        "tabbouleh", "thai-papaya-salad", "cobb-salad", "lentil-soup",
        "roasted-veg", "salmon-bowl", "veggie-sushi-roll", "minestrone",
        "chickpea-curry", "smoothie-bowl", "chia-pudding", "dal-tadka",
        "falafel-wrap", "veggie-burger", "tofu-stir-fry", "ceviche",
    }
    assert results[0].recipe_id in healthyish
    assert "beef-tacos" not in {r.recipe_id for r in results[:2]}


def test_search_warm_comforting_concept() -> None:
    s = _make_service()
    results = s.search("warm comforting", top_k=5)
    assert results
    comfort = {
        "tomato-soup", "chicken-noodle-soup", "pumpkin-soup",
        "lentil-soup", "miso-soup", "minestrone", "beef-pho", "ramen",
        "mac-and-cheese", "veggie-lasagna", "beef-bourguignon",
        "butter-chicken", "veggie-chili",
    }
    assert results[0].recipe_id in comfort
    assert "greek-salad" not in {r.recipe_id for r in results[:2]}


def test_parse_search_intent_meatless_quick() -> None:
    assert parse_search_intent("quick meatless dinner") == (["vegetarian"], 30)
    assert parse_search_intent("fast vegan gluten-free nut-free") == (
        ["vegan", "gluten-free", "nut-free"],
        30,
    )
    assert parse_search_intent("non-vegetarian dinner") == ([], None)


def test_search_quick_meatless_dinner_excludes_meat_fish_and_slow() -> None:
    s = RecommenderService()
    s.fit(
        [
            Recipe("beef", "Beef Dinner", ("beef", "rice"), ("dinner", "quick"), "x", 5, 10),
            Recipe("chicken", "Chicken Dinner", ("chicken breast", "rice"), ("dinner",), "x", 5, 10),
            Recipe("salmon", "Salmon Dinner", ("salmon", "rice"), ("dinner",), "x", 5, 10),
            Recipe("slow-tofu", "Slow Tofu Dinner", ("tofu", "rice"), ("dinner", "quick"), "x", 40, 50),
            Recipe("tofu", "Tofu Dinner", ("tofu", "rice"), ("dinner",), "x", 10, 15),
        ]
    )
    results = s.search("quick meatless dinner", top_k=10)
    assert [r.recipe_id for r in results] == ["tofu"]


def test_search_nut_free_intent_and_saved_diet_are_hard() -> None:
    s = _make_service()
    results = s.search("nut-free noodles", top_k=10)
    for r in results:
        recipe = next(rec for rec in s.recipes if rec.recipe_id == r.recipe_id)
        assert not any(
            nut in ing.lower()
            for ing in recipe.ingredients
            for nut in ("peanut", "almond", "walnut", "cashew")
        )
    veg = s.search("dinner", top_k=10, dietary_preferences=["vegetarian"])
    for r in veg:
        recipe = next(rec for rec in s.recipes if rec.recipe_id == r.recipe_id)
        assert not any(
            meat in ing.lower()
            for ing in recipe.ingredients
            for meat in ("beef", "chicken", "salmon", "fish", "pork")
        )


def test_search_title_term_boost_ranks_named_dish_first() -> None:
    # Exact title terms are a strong intent signal: a query naming the
    # dish must not lose to recipes that merely share common ingredients.
    s = _make_service()
    results = s.search("bean chili", top_k=5)
    assert results
    assert results[0].recipe_id == "veggie-chili"


def test_upsert_identical_recipes_skips_refit() -> None:
    # The server sends the full visible library on every search/recommend
    # call; re-fitting TF-IDF/LSA/collab each time dominated live latency.
    s = _make_service()
    matrix_before = s._matrix
    assert s.upsert_recipes(s.recipes) == 0
    assert s._matrix is matrix_before
    # A changed recipe still re-fits so stale ingredients leave the index.
    changed = Recipe(
        recipe_id="tomato-pasta", title="Tomato Basil Pasta",
        ingredients=("spaghetti", "tomato", "unicornfruit"),
        tags=("italian",), cuisine="italian",
    )
    s.upsert_recipes([changed])
    assert s._matrix is not matrix_before
    assert s.search("unicornfruit", top_k=3)[0].recipe_id == "tomato-pasta"


def test_sync_identical_recipes_skips_refit() -> None:
    s = _make_service()
    matrix_before = s._matrix
    assert s.sync_db_recipes(s.recipes) == s.recipe_count
    assert s._matrix is matrix_before
