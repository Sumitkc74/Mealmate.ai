"""Graceful-degradation branches: bad input / unloaded service must
fail predictably (empty result or a clear RuntimeError the API layer
turns into a fallback), never crash with an opaque error or hang.
No LLM, no network.
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.metrics import record_llm_tokens  # noqa: E402
from app.recommender import RecommenderService  # noqa: E402


@pytest.fixture(scope="module")
def service():
    svc = RecommenderService()
    svc.load()
    return svc


def test_unloaded_service_raises_clear_error():
    svc = RecommenderService()
    with pytest.raises(RuntimeError, match="not loaded"):
        svc.search("soup")
    with pytest.raises(RuntimeError, match="not loaded"):
        svc.similar("tomato-pasta")


def test_empty_and_punctuation_queries_return_empty(service):
    assert service.search("") == []
    assert service.search("   ") == []
    assert service.search("!!!???") == []
    assert service.search("soup", top_k=0) == []


def test_unknown_similar_seed_returns_empty_not_crash(service):
    assert service.similar("no-such-recipe-id") == []


def test_nonsense_query_returns_few_or_no_results(service):
    hits = service.search("zxqwkj vbnmpt", top_k=10)
    assert isinstance(hits, list) and len(hits) <= 10


def test_record_llm_tokens_never_raises_on_bad_input():
    # Cost/token counter helper must be a safe no-op for junk input so
    # instrumentation can never break a user request.
    record_llm_tokens("text", prompt_chars=-5, output_chars=0)
    record_llm_tokens("", prompt_chars=400, output_chars=200)
