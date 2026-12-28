"""Tests for production search: RecommenderService.search() is hybrid
reciprocal-rank fusion (keyword + semantic), search_semantic() is the
semantic arm alone, and POST /search serves the hybrid."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app._text import Recipe
from app.dietary import parse_search_intent, parse_search_intent_detailed
from app.recommender import SEARCH_RRF_K, RecommenderService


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
    # RRF scores: at most rank 1 in both arms, 2/(k+1).
    assert all(0 < score <= 2 / (SEARCH_RRF_K + 1) + 1e-6 for score in scores)


def test_search_populates_signals_and_plain_reason() -> None:
    s = _make_service()
    results = s.search("spicy noodle soup", top_k=3)
    assert results
    for r in results:
        # Hybrid RRF: one signal per arm, contributions sum to score.
        assert {sig.name for sig in r.signals} == {"keyword", "semantic"}
        assert abs(sum(sig.score for sig in r.signals) - r.score) < 1e-6
        assert r.reason.startswith("Matches your search")


def test_search_is_rrf_fusion_of_keyword_and_semantic_arms() -> None:
    # Production search must be the hybrid ranking measured best in
    # eval/baseline_compare.py (RRF k=60 of keyword + semantic),
    # not the semantic arm alone.
    s = _make_service()
    query = "tomato basil pasta"
    semantic_ids = [r.recipe_id for r in s.search_semantic(query, top_k=5)]
    keyword_ids = s._keyword_search_ids(
        query, 5, allergies=None, allowed_recipe_ids=None, dietary_preferences=None
    )
    expected_scores: dict[str, float] = {}
    for ids in (keyword_ids, semantic_ids):
        for rank, rid in enumerate(ids, 1):
            expected_scores[rid] = expected_scores.get(rid, 0.0) + 1.0 / (SEARCH_RRF_K + rank)
    expected = [
        rid for rid, _ in sorted(expected_scores.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
    ]
    results = s.search(query, top_k=5)
    assert [r.recipe_id for r in results] == expected
    # Rank 1 in both arms for this query.
    assert results[0].recipe_id == "tomato-pasta"
    assert results[0].score == round(2 / (SEARCH_RRF_K + 1), 6)
    # The fusion actually changes the order vs semantic alone here
    # (keyword arm promotes exact title/tag matches).
    assert [r.recipe_id for r in results] != semantic_ids


def test_search_keyword_arm_respects_hard_filters() -> None:
    # An exact keyword match must not enter the fusion when a hard
    # filter excludes it (allergy here; time cap below).
    s = RecommenderService()
    s.fit(
        [
            Recipe("peanut", "Peanut Noodles", ("peanut", "noodles"), ("dinner",), "thai", 5, 10),
            Recipe("rice", "Rice Noodles", ("rice noodles",), ("dinner",), "thai", 5, 10),
            Recipe("soup", "Tomato Soup", ("tomato",), ("dinner",), "x", 5, 10),
        ]
    )
    results = s.search("peanut noodles", top_k=10, allergies=["peanut"])
    assert "peanut" not in {r.recipe_id for r in results}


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
    assert {sig["name"] for sig in body["results"][0]["signals"]} == {"keyword", "semantic"}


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
        "carbonara",
        "veggie-lasagna",
        "mac-and-cheese",
        "gnocchi-sage",
    }


def test_search_healthy_concept() -> None:
    s = _make_service()
    results = s.search("healthy", top_k=5)
    assert results
    healthyish = {
        "greek-salad",
        "caprese-salad",
        "quinoa-bowl",
        "buddha-bowl",
        "tabbouleh",
        "thai-papaya-salad",
        "cobb-salad",
        "lentil-soup",
        "roasted-veg",
        "salmon-bowl",
        "veggie-sushi-roll",
        "minestrone",
        "chickpea-curry",
        "smoothie-bowl",
        "chia-pudding",
        "dal-tadka",
        "falafel-wrap",
        "veggie-burger",
        "tofu-stir-fry",
        "ceviche",
    }
    assert results[0].recipe_id in healthyish
    assert "beef-tacos" not in {r.recipe_id for r in results[:2]}


def test_search_warm_comforting_concept() -> None:
    s = _make_service()
    results = s.search("warm comforting", top_k=5)
    assert results
    comfort = {
        "tomato-soup",
        "chicken-noodle-soup",
        "pumpkin-soup",
        "lentil-soup",
        "miso-soup",
        "minestrone",
        "beef-pho",
        "ramen",
        "mac-and-cheese",
        "veggie-lasagna",
        "beef-bourguignon",
        "butter-chicken",
        "veggie-chili",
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
            Recipe(
                "chicken", "Chicken Dinner", ("chicken breast", "rice"), ("dinner",), "x", 5, 10
            ),
            Recipe("salmon", "Salmon Dinner", ("salmon", "rice"), ("dinner",), "x", 5, 10),
            Recipe(
                "slow-tofu", "Slow Tofu Dinner", ("tofu", "rice"), ("dinner", "quick"), "x", 40, 50
            ),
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
        recipe_id="tomato-pasta",
        title="Tomato Basil Pasta",
        ingredients=("spaghetti", "tomato", "unicornfruit"),
        tags=("italian",),
        cuisine="italian",
    )
    s.upsert_recipes([changed])
    assert s._matrix is not matrix_before
    assert s.search("unicornfruit", top_k=3)[0].recipe_id == "tomato-pasta"


def test_sync_identical_recipes_skips_refit() -> None:
    s = _make_service()
    matrix_before = s._matrix
    assert s.sync_db_recipes(s.recipes) == s.recipe_count
    assert s._matrix is matrix_before


def test_search_named_ingredient_is_mandatory_before_time() -> None:
    # Live-library shape: no chicken dinner fits 20 minutes, while
    # salmon/tofu/beef dinners are quicker. Those are not matches for
    # "chicken" — search returns nothing so the client can offer
    # chicken alternatives with the time limit relaxed and labelled.
    s = RecommenderService()
    s.fit(
        [
            Recipe("salmon", "Lemon Garlic Salmon", ("salmon", "lemon"), ("dinner",), "x", 7, 15),
            Recipe("tofu", "Teriyaki Tofu Rice Bowl", ("tofu", "rice"), ("dinner",), "x", 10, 15),
            Recipe(
                "beef-tacos", "Beef Tacos", ("ground beef", "tortilla"), ("dinner",), "x", 15, 15
            ),
            Recipe(
                "mapo",
                "Chinese Mapo Tofu",
                ("tofu", "chicken or vegetable stock"),
                ("dinner",),
                "x",
                15,
                20,
            ),
            Recipe(
                "souvlaki",
                "Greek Chicken Souvlaki",
                ("chicken breast", "lemon"),
                ("dinner",),
                "x",
                20,
                20,
            ),
            Recipe(
                "quick-chicken",
                "Quick Chicken Stir Fry",
                ("chicken breast", "broccoli"),
                ("dinner",),
                "x",
                5,
                10,
            ),
        ]
    )
    results = s.search("Chicken dinner in under 20 minutes", top_k=10)
    assert [r.recipe_id for r in results] == ["quick-chicken"]
    assert "has chicken" in results[0].reason
    assert "20-minute limit" in results[0].reason
    # Without the quick chicken recipe there is no match at all —
    # never salmon/tofu/beef padding.
    s.fit(
        [
            Recipe("salmon", "Lemon Garlic Salmon", ("salmon", "lemon"), ("dinner",), "x", 7, 15),
            Recipe(
                "souvlaki",
                "Greek Chicken Souvlaki",
                ("chicken breast", "lemon"),
                ("dinner",),
                "x",
                20,
                20,
            ),
        ]
    )
    assert s.search("Chicken dinner in under 20 minutes", top_k=10) == []


def test_search_vegan_without_soy_keeps_hard_rules_when_time_cannot_fit() -> None:
    s = RecommenderService()
    s.fit(
        [
            Recipe(
                "lentil",
                "Lentil Dinner Stew",
                ("lentils", "tomato"),
                ("dinner", "vegan"),
                "x",
                15,
                30,
            ),
            Recipe("tofu", "Tofu Dinner", ("tofu", "soy sauce"), ("dinner",), "x", 2, 3),
            Recipe("egg", "Egg Dinner", ("egg", "rice"), ("dinner",), "x", 2, 3),
        ]
    )
    # Nothing vegan + soy-free fits 5 minutes: empty, not a quick
    # tofu/egg substitute. Alternatives may relax time only.
    assert s.search("Vegan dinner without soy in under 5 minutes", top_k=10) == []
    results = s.search("Vegan dinner without soy", top_k=10)
    assert [r.recipe_id for r in results] == ["lentil"]


def test_required_ingredient_groups_parsing() -> None:
    from app.dietary import required_ingredient_groups

    assert required_ingredient_groups("Chicken dinner in under 20 minutes") == [("chicken",)]
    assert required_ingredient_groups("Vegan dinner without soy in under 5 minutes") == []
    assert required_ingredient_groups("egg or tuna sandwich") == [("egg", "tuna")]
    assert required_ingredient_groups("coconut milk curry") == [("coconut milk", "coconut")]
    assert required_ingredient_groups("no mushroom or onion rice") == []
    assert required_ingredient_groups("pastas") == []
    assert required_ingredient_groups("healthy salmon dinner with lemon") == [("salmon",)]
    assert required_ingredient_groups("quinoa salad with feta") == [("quinoa",)]
    assert required_ingredient_groups("leafy green salad with chicken") == [("chicken",)]


def test_parse_search_intent_time_boundary_exclusive_vs_inclusive() -> None:
    # "under 20" is exclusive: exactly 20 minutes does not fit.
    for query in (
        "chicken dinner under 20 minutes",
        "chicken dinner in under 20 minutes",
        "dinner less than 20 minutes",
        "dinner below 20 minutes",
        "dinner <20 minutes",
        "dinner < 20 minutes",
    ):
        assert parse_search_intent_detailed(query) == ([], 20, True), query
    # "<=20" phrasings are inclusive: exactly 20 minutes fits.
    for query in (
        "dinner within 20 minutes",
        "dinner at most 20 minutes",
        "dinner no more than 20 minutes",
        "dinner max 20 minutes",
        "dinner <=20 minutes",
        "dinner in 20 minutes or less",
        "20-minute dinner",
        "dinner in 20 minutes",
    ):
        assert parse_search_intent_detailed(query) == ([], 20, False), query
    # "quick" is an inclusive 30 cap; combining keeps the stricter.
    assert parse_search_intent_detailed("quick dinner") == ([], 30, False)
    assert parse_search_intent_detailed("quick dinner under 45 minutes") == ([], 30, False)
    assert parse_search_intent_detailed("quick dinner under 20 minutes") == ([], 20, True)
    assert parse_search_intent_detailed("slow Sunday stew") == ([], None, False)


def test_search_under_20_excludes_exactly_20_within_20_includes_it() -> None:
    s = RecommenderService()
    s.fit(
        [
            Recipe("exact20", "Chicken Dinner", ("chicken", "rice"), ("dinner",), "x", 10, 10),
            Recipe("under19", "Chicken Rice Dinner", ("chicken", "rice"), ("dinner",), "x", 9, 10),
            Recipe("slow", "Chicken Stew Dinner", ("chicken", "rice"), ("dinner",), "x", 20, 20),
        ]
    )
    under = s.search("chicken dinner under 20 minutes", top_k=10)
    assert [r.recipe_id for r in under] == ["under19"]
    assert "under your 20-minute limit" in under[0].reason
    assert [r.recipe_id for r in s.search("chicken dinner <20 minutes", top_k=10)] == ["under19"]
    within = s.search("chicken dinner within 20 minutes", top_k=10)
    assert {r.recipe_id for r in within} == {"exact20", "under19"}
    assert all("fits your 20-minute limit" in r.reason for r in within)
    assert {r.recipe_id for r in s.search("chicken dinner <=20 minutes", top_k=10)} == {
        "exact20",
        "under19",
    }
    # The semantic arm enforces the same boundary.
    assert [
        r.recipe_id for r in s.search_semantic("chicken dinner under 20 minutes", top_k=10)
    ] == ["under19"]
