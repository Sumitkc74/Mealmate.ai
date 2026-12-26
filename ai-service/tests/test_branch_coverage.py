"""Targeted branch-coverage tests for pure-logic modules.

These cover decision paths the feature tests never took: LLM-parse
fallbacks in the pantry parser, unfitted/unknown-id paths in collab and
LSA, Prometheus-unavailable paths, lock re-entrancy, and cache
hit/miss/None handling. Each test asserts behaviour, not just coverage.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import numpy as np
import pytest

from app import cache as cache_mod
from app import metrics as metrics_mod
from app import pantry_parser
from app._text import Recipe
from app.collab import CollabFilter
from app.embeddings import LsaEmbedder
from app.ingredient_registry import canonical_name, resolve_ingredient, same_ingredient
from app.rwlock import ReadWriteLock
from app.schemas import PantryParseRequest


def _recipe(rid: str, tags: tuple[str, ...] = (), cuisine: str | None = None) -> Recipe:
    return Recipe(recipe_id=rid, title=rid, ingredients=("rice",), tags=tags, cuisine=cuisine)


# ----- pantry parser: heuristic edges -----


def test_heuristic_parse_edges():
    items = pantry_parser._heuristic_parse(
        "2 cups rice, rice, x, fresh, half onion and 200g lentils; two eggs"
    )
    by_name = {i.ingredient: i for i in items}
    # Duplicate "rice" kept once; 1-char and filler-only chunks dropped.
    assert list(by_name) == ["rice", "onion", "lentils", "eggs"]
    assert by_name["rice"].quantity == "2" and by_name["rice"].unit == "cups"
    assert by_name["onion"].quantity == "0.5"
    assert by_name["lentils"].quantity == "200" and by_name["lentils"].unit == "g"
    assert by_name["eggs"].quantity == "2"


def test_heuristic_parse_empty_and_quantity_only():
    assert pantry_parser._heuristic_parse("") == []
    assert pantry_parser._heuristic_parse("2 cups, and, ;") == []


# ----- pantry parser: LLM branches (mocked Gemini) -----


def _mock_gemini(monkeypatch, *, available=True, text="{}", parsed=None, raises=False):
    monkeypatch.setattr(pantry_parser.gemini, "is_available", lambda: available)

    def generate_text(**kwargs):
        if raises:
            raise RuntimeError("quota")
        return text

    monkeypatch.setattr(pantry_parser.gemini, "generate_text", generate_text)
    monkeypatch.setattr(pantry_parser.gemini, "parse_json", lambda _t: parsed)


def test_llm_parse_unavailable_and_failures_fall_back(monkeypatch):
    _mock_gemini(monkeypatch, available=False)
    assert pantry_parser._llm_parse("rice") is None
    _mock_gemini(monkeypatch, raises=True)
    assert pantry_parser._llm_parse("rice") is None
    _mock_gemini(monkeypatch, text="")
    assert pantry_parser._llm_parse("rice") is None
    _mock_gemini(monkeypatch, parsed=["not", "a", "dict"])
    assert pantry_parser._llm_parse("rice") is None
    _mock_gemini(monkeypatch, parsed={"items": "not-a-list"})
    assert pantry_parser._llm_parse("rice") is None
    _mock_gemini(monkeypatch, parsed={"items": []})
    assert pantry_parser._llm_parse("rice") is None  # empty -> heuristic


def test_llm_parse_filters_bad_items_and_normalises_fields(monkeypatch):
    _mock_gemini(monkeypatch, parsed={"items": [
        "junk",
        {"ingredient": "  "},
        {"ingredient": "Rice", "quantity": 2, "unit": "CUPS"},
        {"ingredient": "egg", "quantity": "", "unit": None},
    ]})
    items = pantry_parser._llm_parse("rice and eggs")
    assert items is not None
    assert [(i.ingredient, i.quantity, i.unit) for i in items] == [
        ("rice", "2", "cups"),
        ("egg", None, None),
    ]


def test_parse_prefers_llm_then_heuristic(monkeypatch):
    _mock_gemini(monkeypatch, parsed={"items": [{"ingredient": "rice"}]})
    resp = pantry_parser.parse(PantryParseRequest(text="rice"))
    assert resp.strategy == "llm" and resp.items[0].ingredient == "rice"
    _mock_gemini(monkeypatch, available=False)
    resp = pantry_parser.parse(PantryParseRequest(text="2 cups rice"))
    assert resp.strategy == "heuristic" and resp.items[0].ingredient == "rice"


# ----- collab filter -----


def test_collab_empty_and_untagged_fit():
    cf = CollabFilter()
    cf.fit([])
    assert not cf.is_fitted
    assert cf.score_query(["a"]).shape == (0,)
    cf.fit([_recipe("a"), _recipe("b", tags=("soup",), cuisine="thai")])
    assert cf.is_fitted
    sims = cf.similarity_to("a")
    assert sims.shape == (2,) and sims[0] == 0.0


def test_collab_unfitted_and_unknown_ids():
    cf = CollabFilter()
    with pytest.raises(RuntimeError):
        cf.similarity_to("a")
    assert cf.score_query(["a"]).shape == (0,)
    cf.fit([_recipe("a", tags=("soup",)), _recipe("b", tags=("soup",))])
    assert np.all(cf.similarity_to("missing") == 0)
    assert np.all(cf.score_query(["missing"]) == 0)
    assert np.all(cf.score_query([]) == 0)


def test_collab_interactions_boost_both_directions_only():
    cf = CollabFilter()
    cf.fit([_recipe(r, tags=(t,)) for r, t in
            [("a", "soup"), ("b", "salad"), ("c", "pasta"), ("d", "cake")]])
    assert cf.add_interactions(["a", "b", "missing"]) == 1
    assert cf.add_interactions(["c", "d"]) == 1
    # a<->b boosted from both sides; the c-d pair does not leak into a's row.
    assert cf.similarity_to("a")[1] > 0
    assert cf.similarity_to("b")[0] > 0
    assert cf.similarity_to("a")[2] == 0
    assert cf.similarity_to("c")[3] > 0


# ----- LSA embedder -----


def test_lsa_unfitted_paths():
    emb = LsaEmbedder()
    with pytest.raises(ValueError):
        emb.fit([])
    with pytest.raises(RuntimeError):
        emb.transform(["rice soup"])
    with pytest.raises(RuntimeError):
        _ = emb.matrix
    assert emb.similarity("rice").shape == (0,)


def test_lsa_similarity_subset_indices():
    emb = LsaEmbedder()
    emb.fit(["rice lentil soup", "tomato pasta basil", "rice pudding milk",
             "grilled fish lemon", "bean chili tomato"])
    full = emb.similarity("rice soup")
    subset = emb.similarity("rice soup", corpus_indices=[0, 2])
    assert full.shape == (5,) and subset.shape == (2,)
    assert subset[0] == pytest.approx(full[0])
    assert subset[1] == pytest.approx(full[2])


# ----- metrics: Prometheus unavailable + middleware paths -----


def test_metrics_unavailable_paths(monkeypatch):
    monkeypatch.setattr(metrics_mod, "PROMETHEUS_AVAILABLE", False)
    metrics_mod.record_llm_call("chat", "ok")  # no-ops, must not raise
    metrics_mod.record_recommender_call("hybrid")
    resp = metrics_mod.metrics_response()
    assert b"not installed" in resp.body


def test_metrics_middleware_paths():
    mw = metrics_mod.MetricsMiddleware(app=None)

    async def ok_next(_req):
        return SimpleNamespace(status_code=200)

    async def boom_next(_req):
        raise RuntimeError("handler failed")

    def req(path):
        return SimpleNamespace(url=SimpleNamespace(path=path))

    # /metrics itself is never counted.
    assert asyncio.run(mw.dispatch(req("/metrics"), ok_next)).status_code == 200
    assert asyncio.run(mw.dispatch(req("/chat"), ok_next)).status_code == 200
    with pytest.raises(RuntimeError):
        asyncio.run(mw.dispatch(req("/chat"), boom_next))


# ----- readers-writer lock re-entrancy -----


def test_rwlock_reentrant_read_and_write():
    lock = ReadWriteLock()
    with lock.read(), lock.read():  # nested read, same thread
        pass
    with lock.write():
        with lock.write():  # nested write, same thread
            pass
        with lock.read():  # read while holding the write lock
            pass
    # Lock is free again afterwards.
    with lock.write():
        pass


# ----- cache decorator -----


def test_cached_decorator_hit_miss_and_none_not_cached():
    calls = {"n": 0}

    @cache_mod.cached("branch-coverage-test")
    def compute(x):
        calls["n"] += 1
        return None if x < 0 else x * 2

    assert compute(3) == 6
    assert compute(3) == 6  # hit: no second call
    assert calls["n"] == 1
    assert compute(-1) is None
    assert compute(-1) is None  # None is not cached: retried
    assert calls["n"] == 3


# ----- ingredient registry edges -----


def test_registry_descriptor_only_and_unknown_names():
    # Only descriptor words: falls back to the normalised raw name.
    assert canonical_name("fresh") == "fresh"
    assert canonical_name("!!!") == ""
    entry = resolve_ingredient("dragon fruit")
    assert entry.id == "dragon-fruit"
    assert same_ingredient("scallions", "green onions")
    assert not same_ingredient("", "")
    assert not same_ingredient("rice", "lentils")
