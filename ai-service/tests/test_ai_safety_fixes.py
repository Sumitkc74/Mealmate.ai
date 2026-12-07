"""Regression tests: provider signatures, agent allergy authority,
Gemini timeout/streaming partial failure, recommend contract fields,
and index-mutation locking."""

from __future__ import annotations

import inspect
import json
import threading

import pytest
from fastapi.testclient import TestClient

from app import gemini
from app.agent import CulinaryAgent
from app.llm_provider import (
    AzureOpenAIProvider,
    FailoverLLMProvider,
    GeminiProvider,
    LLMProvider,
    MockLLMProvider,
    OpenAIProvider,
)
from app.main import app
from app.recommender import RecommenderService
from app.rwlock import ReadWriteLock
from app.schemas import RecommendRequest


def test_all_providers_accept_max_output_tokens():
    for cls in (
        LLMProvider,
        GeminiProvider,
        AzureOpenAIProvider,
        OpenAIProvider,
        MockLLMProvider,
        FailoverLLMProvider,
    ):
        for method in ("generate_text", "generate_chat"):
            params = inspect.signature(getattr(cls, method)).parameters
            assert "max_output_tokens" in params, f"{cls.__name__}.{method}"


def test_failover_passes_max_output_tokens_to_provider():
    mock = MockLLMProvider()
    failover = FailoverLLMProvider(providers=[mock])
    failover.generate_text(user="hi", max_output_tokens=123)
    failover.generate_chat(
        system="s", history=[], user_message="hi", max_output_tokens=45
    )
    assert mock.call_history[0]["max_tokens"] == 123
    assert mock.call_history[1]["max_tokens"] == 45


class _ScriptedProvider(MockLLMProvider):
    """Returns queued replies in order."""

    def __init__(self, replies):
        super().__init__()
        self._replies = list(replies)

    def generate_chat(self, **kwargs):
        self.call_history.append(kwargs)
        return self._replies.pop(0)


def test_agent_overrides_llm_allergy_tool_args(monkeypatch):
    captured = {}

    def fake_search(query, allergies=None, top_k=3):
        captured["allergies"] = allergies
        return [{"id": "r1", "title": "Rice Bowl", "ingredients": ["rice"]}]

    monkeypatch.setattr("app.agent.tool_search_recipes", fake_search)
    # Registry holds the original function object; patch it there too.
    from app.agent import registry

    original = registry._tools["search_recipes"]
    registry._tools["search_recipes"] = (fake_search, original[1])
    try:
        agent = CulinaryAgent()
        agent.provider = _ScriptedProvider(
            [
                json.dumps(
                    {
                        "thought": "search",
                        "tool_call": {
                            "name": "search_recipes",
                            # LLM tries to drop the user's allergies.
                            "arguments": {"query": "rice", "allergies": []},
                        },
                    }
                ),
                json.dumps({"thought": "done", "reply": "Try Rice Bowl."}),
            ]
        )
        result = agent.run("rice ideas", allergies=["peanuts", "dairy"])
    finally:
        registry._tools["search_recipes"] = original
    assert captured["allergies"] == ["peanuts", "dairy"]
    assert result.tool_traces[0].arguments["allergies"] == ["peanuts", "dairy"]


def test_gemini_request_options_include_timeout(monkeypatch):
    monkeypatch.setenv("GEMINI_TIMEOUT_SECONDS", "12")
    options = gemini._request_options()
    assert options["timeout"] == 12.0
    monkeypatch.setenv("GEMINI_TIMEOUT_SECONDS", "not-a-number")
    assert gemini._request_options()["timeout"] == 30.0


class _Chunk:
    def __init__(self, text):
        self.text = text


class _FakeChat:
    def send_message(self, *args, **kwargs):
        def gen():
            yield _Chunk('{"reply": "partial')
            raise RuntimeError("connection dropped")

        return gen()


class _FakeModel:
    def __init__(self, *args, **kwargs):
        pass

    def start_chat(self, history=None):
        return _FakeChat()


class _FakeGenai:
    GenerativeModel = _FakeModel


def test_gemini_stream_partial_failure_raises_not_fallback(monkeypatch):
    monkeypatch.setattr(gemini, "_configure", lambda: _FakeGenai())
    fallback = MockLLMProvider(responses={"hi": "full fallback reply"})
    monkeypatch.setattr(gemini, "_get_fallback_provider", lambda: fallback)
    stream = gemini.generate_chat_stream(
        system="s", history=[], user_message="hi"
    )
    chunks = []
    with pytest.raises(RuntimeError, match="partial"):
        for chunk in stream:
            chunks.append(chunk)
    # Only the partial chunk was yielded; no garbled fallback appended.
    assert chunks == ['{"reply": "partial']


def test_recommend_request_contract_fields_not_dropped():
    payload = RecommendRequest.model_validate(
        {
            "ingredients": ["rice"],
            "recipes": [
                {
                    "id": "db-1",
                    "title": "Rice Bowl",
                    "cuisine": "asian",
                    "ingredients": ["rice"],
                    "tags": ["dinner"],
                    "instructions": ["Cook rice."],
                }
            ],
            "exclude_recipe_ids": ["db-2"],
        }
    )
    assert payload.recipes is not None
    assert payload.recipes[0].id == "db-1"
    assert payload.exclude_recipe_ids == ["db-2"]


def test_recommend_endpoint_constrains_to_supplied_recipes():
    with TestClient(app) as client:
        resp = client.post(
            "/recommend",
            json={
                "ingredients": ["rice", "tomato"],
                "top_k": 5,
                "recipes": [
                    {
                        "id": "contract-rice-bowl",
                        "title": "Contract Rice Bowl",
                        "cuisine": "asian",
                        "ingredients": ["rice", "tomato"],
                        "tags": ["dinner"],
                        "instructions": ["Cook."],
                    }
                ],
            },
        )
    assert resp.status_code == 200
    ids = [r["recipe_id"] for r in resp.json()["results"]]
    assert ids == ["contract-rice-bowl"]


def test_rwlock_writer_excludes_readers():
    lock = ReadWriteLock()
    entered = threading.Event()
    release = threading.Event()
    reader_done = threading.Event()

    def writer():
        with lock.write():
            entered.set()
            release.wait(timeout=5)

    def reader():
        with lock.read():
            reader_done.set()

    w = threading.Thread(target=writer)
    w.start()
    assert entered.wait(timeout=5)
    r = threading.Thread(target=reader)
    r.start()
    # Reader must block while the writer holds the lock.
    assert not reader_done.wait(timeout=0.3)
    release.set()
    w.join(timeout=5)
    r.join(timeout=5)
    assert reader_done.is_set()


def test_recommender_concurrent_upsert_and_recommend():
    service = RecommenderService()
    service.load()
    errors: list[BaseException] = []

    def upsert():
        try:
            from app._text import Recipe

            for i in range(5):
                service.upsert_recipes(
                    [
                        Recipe(
                            recipe_id=f"concurrent-{i}",
                            title=f"Concurrent Dish {i}",
                            ingredients=("rice", "tomato"),
                            tags=("dinner",),
                            cuisine="test",
                        )
                    ]
                )
        except BaseException as exc:  # noqa: BLE001 - collected for assert
            errors.append(exc)

    def recommend():
        try:
            for _ in range(10):
                service.recommend(
                    ingredients=["rice"],
                    dietary_preferences=[],
                    top_k=3,
                    allergies=[],
                )
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=upsert), threading.Thread(target=recommend)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert errors == []
