"""record_llm_tokens / llm_calls_total wiring at every LLM call site.

No network, no Gemini quota: providers are the in-repo mock or fakes
injected over the SDK/HTTP boundary. Assertions are counter *deltas*
(the Prometheus registry is process-global) and check exact
chars/4 estimates, so a double-count (e.g. a delegating provider also
recording) or a missing record fails here.

Callers above the provider boundary (chat, planner, recipe_gen, rag,
recipe_verifier, pantry_parser, agent) all reach an LLM only through
``app.gemini`` / ``app.llm_provider`` / ``app.vision``, so wiring those
three modules covers them without per-caller double counting.
"""

import base64
import sys
import types
import uuid
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import gemini, llm_provider, metrics, vision
from app.llm_provider import (
    FailoverLLMProvider,
    MockLLMProvider,
    OpenAIProvider,
)

pytestmark = pytest.mark.skipif(
    not metrics.PROMETHEUS_AVAILABLE, reason="prometheus_client not installed"
)


def _value(name, labels):
    val = metrics.REGISTRY.get_sample_value(name, labels)
    return val or 0.0


def _tokens(operation, direction):
    return _value(
        "llm_tokens_estimated_total", {"operation": operation, "direction": direction}
    )


def _calls(provider, operation, outcome):
    return _value(
        "llm_calls_total",
        {"provider": provider, "operation": operation, "outcome": outcome},
    )


def _uniq(prefix):
    return f"{prefix}-{uuid.uuid4().hex}"


# --- Mock provider (the path agent/tests use) -------------------------------


def test_mock_text_chat_embed_record_calls_and_tokens():
    mock = MockLLMProvider(responses={"hello-metrics": "world!"})
    before = (
        _calls("mock", "mock_text", "ok"),
        _tokens("mock_text", "prompt"),
        _tokens("mock_text", "output"),
        _calls("mock", "mock_chat", "ok"),
        _tokens("mock_chat", "prompt"),
        _tokens("mock_chat", "output"),
        _calls("mock", "mock_embed", "ok"),
        _tokens("mock_embed", "prompt"),
    )
    assert mock.generate_text(user="hello-metrics", system="sys!") == "world!"
    reply = mock.generate_chat(
        system="sys!",
        history=[{"role": "user", "content": "hist"}],
        user_message="hello-metrics",
    )
    assert reply == "world!"
    assert mock.embed_text("embed-me-please") is not None
    after = (
        _calls("mock", "mock_text", "ok"),
        _tokens("mock_text", "prompt"),
        _tokens("mock_text", "output"),
        _calls("mock", "mock_chat", "ok"),
        _tokens("mock_chat", "prompt"),
        _tokens("mock_chat", "output"),
        _calls("mock", "mock_embed", "ok"),
        _tokens("mock_embed", "prompt"),
    )
    deltas = [a - b for a, b in zip(after, before, strict=True)]
    assert deltas == [
        1,  # mock_text call
        (4 + len("hello-metrics")) / 4,
        len("world!") / 4,
        1,  # mock_chat call
        (4 + 4 + len("hello-metrics")) / 4,
        len("world!") / 4,
        1,  # mock_embed call
        len("embed-me-please") / 4,
    ]


def test_failover_records_tokens_once_via_delegate():
    class Boom(MockLLMProvider):
        @property
        def name(self):
            return "boom"

        def generate_text(self, **kwargs):
            raise RuntimeError("down")

    failover = FailoverLLMProvider(
        providers=[Boom(), MockLLMProvider(responses={"ping-metrics": "pong"})]
    )
    before_tokens = _tokens("mock_text", "prompt")
    before_ok = _calls("mock", "failover_text", "ok")
    before_err = _calls("boom", "failover_text", "error_boom")
    assert failover.generate_text(user="ping-metrics", system="s") == "pong"
    # Only the mock delegate records tokens: exactly one prompt counted.
    assert _tokens("mock_text", "prompt") - before_tokens == (1 + len("ping-metrics")) / 4
    assert _calls("mock", "failover_text", "ok") - before_ok == 1
    assert _calls("boom", "failover_text", "error_boom") - before_err == 1


# --- Gemini (fake SDK) -------------------------------------------------------


class _FakeResp:
    def __init__(self, text):
        self.text = text


def _fake_genai(text="gemini reply", stream_chunks=None, exc=None):
    class FakeChat:
        def send_message(self, message, generation_config=None, stream=False, request_options=None):
            if exc is not None:
                raise exc
            if stream:
                return iter(_FakeResp(c) for c in (stream_chunks or []))
            return _FakeResp(text)

    class FakeModel:
        def __init__(self, model_name=None, system_instruction=None):
            pass

        def generate_content(self, user, generation_config=None, request_options=None):
            if exc is not None:
                raise exc
            return _FakeResp(text)

        def start_chat(self, history=None):
            return FakeChat()

    return types.SimpleNamespace(
        GenerativeModel=FakeModel,
        embed_content=lambda model, content, request_options=None: {"embedding": [0.1, 0.2]},
    )


@pytest.fixture
def fake_gemini(monkeypatch):
    def install(**kwargs):
        monkeypatch.setattr(gemini, "_configure", lambda: _fake_genai(**kwargs))
        monkeypatch.setattr(gemini, "_get_fallback_provider", lambda: None)

    return install


def test_gemini_text_records_and_cache_hit_does_not_double_count(fake_gemini):
    fake_gemini(text="abcd1234")
    user = _uniq("unique prompt for metrics")
    before = (_calls("gemini", "text", "ok"), _tokens("text", "prompt"), _tokens("text", "output"))
    assert gemini.generate_text(user=user, system="sys!") == "abcd1234"
    # Second identical call is a cache hit: no provider call, no new counts.
    assert gemini.generate_text(user=user, system="sys!") == "abcd1234"
    after = (_calls("gemini", "text", "ok"), _tokens("text", "prompt"), _tokens("text", "output"))
    assert [a - b for a, b in zip(after, before, strict=True)] == [1, (4 + len(user)) / 4, 8 / 4]


def test_gemini_chat_and_stream_record(fake_gemini):
    fake_gemini(text="chat reply!")
    msg = _uniq("chat message")
    before = (_calls("gemini", "chat", "ok"), _tokens("chat", "prompt"), _tokens("chat", "output"))
    out = gemini.generate_chat(
        system="sys!",
        history=[{"role": "user", "content": "hist"}],
        user_message=msg,
    )
    assert out == "chat reply!"
    after = (_calls("gemini", "chat", "ok"), _tokens("chat", "prompt"), _tokens("chat", "output"))
    assert [a - b for a, b in zip(after, before, strict=True)] == [
        1,
        (4 + 4 + len(msg)) / 4,
        len("chat reply!") / 4,
    ]

    fake_gemini(stream_chunks=["ab", "cdef"])
    before = (
        _calls("gemini", "chat_stream", "ok"),
        _tokens("chat_stream", "prompt"),
        _tokens("chat_stream", "output"),
    )
    stream_msg = _uniq("stream me")
    chunks = list(
        gemini.generate_chat_stream(system="sys!", history=[], user_message=stream_msg)
    )
    assert chunks == ["ab", "cdef"]
    after = (
        _calls("gemini", "chat_stream", "ok"),
        _tokens("chat_stream", "prompt"),
        _tokens("chat_stream", "output"),
    )
    assert after[0] - before[0] == 1
    assert after[1] - before[1] == (4 + len(stream_msg)) / 4
    assert after[2] - before[2] == 6 / 4


def test_gemini_quota_error_records_prompt_tokens(fake_gemini):
    fake_gemini(exc=RuntimeError("429 quota exceeded"))
    user = _uniq("quota prompt")
    before = (_calls("gemini", "text", "quota_exceeded"), _tokens("text", "prompt"))
    with pytest.raises(gemini.GeminiQuotaError):
        gemini.generate_text(user=user, system="sys!")
    after = (_calls("gemini", "text", "quota_exceeded"), _tokens("text", "prompt"))
    assert [a - b for a, b in zip(after, before, strict=True)] == [1, (4 + len(user)) / 4]


def test_gemini_embed_records_prompt_only(fake_gemini):
    fake_gemini()
    text = _uniq("embed this text")
    before = (_calls("gemini", "embed", "ok"), _tokens("embed", "prompt"))
    assert gemini.embed_text(text) == [0.1, 0.2]
    after = (_calls("gemini", "embed", "ok"), _tokens("embed", "prompt"))
    assert [a - b for a, b in zip(after, before, strict=True)] == [1, len(text) / 4]


def test_gemini_stream_no_key_records_call(monkeypatch):
    monkeypatch.setattr(gemini, "_configure", lambda: None)
    monkeypatch.setattr(gemini, "_get_fallback_provider", lambda: None)
    before = _calls("gemini", "chat_stream", "no_sdk_or_key")
    assert list(gemini.generate_chat_stream(system="s", history=[], user_message="hi")) == []
    assert _calls("gemini", "chat_stream", "no_sdk_or_key") - before == 1


# --- OpenAI-compatible provider (fake HTTP) ---------------------------------


def test_openai_chat_and_embed_record(monkeypatch):
    class FakeResponse:
        def __init__(self, payload):
            self._payload = payload

        def raise_for_status(self):
            pass

        def json(self):
            return self._payload

    class FakeClient:
        def __init__(self, timeout=None):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers=None, json=None):
            if url.endswith("/embeddings"):
                return FakeResponse({"data": [{"embedding": [0.5]}]})
            return FakeResponse({"choices": [{"message": {"content": "openai reply"}}]})

    monkeypatch.setattr(llm_provider.httpx, "Client", FakeClient)
    provider = OpenAIProvider(api_key="test-key", base_url="https://example.invalid/v1")
    user = _uniq("openai prompt")
    before = (
        _calls("openai", "openai_chat", "ok"),
        _tokens("openai_chat", "prompt"),
        _tokens("openai_chat", "output"),
        _calls("openai", "openai_embed", "ok"),
        _tokens("openai_embed", "prompt"),
    )
    assert provider.generate_text(user=user, system="sys!") == "openai reply"
    assert provider.embed_text(_uniq("openai embed")) == [0.5]
    after = (
        _calls("openai", "openai_chat", "ok"),
        _tokens("openai_chat", "prompt"),
        _tokens("openai_chat", "output"),
        _calls("openai", "openai_embed", "ok"),
        _tokens("openai_embed", "prompt"),
    )
    deltas = [a - b for a, b in zip(after, before, strict=True)]
    assert deltas[0] == 1
    assert deltas[1] == (4 + len(user)) / 4
    assert deltas[2] == len("openai reply") / 4
    assert deltas[3] == 1
    assert deltas[4] > 0


def test_openai_embed_no_key_records_call():
    provider = OpenAIProvider(api_key="")
    before = _calls("openai", "openai_embed", "no_sdk_or_key")
    assert provider.embed_text("something") is None
    assert _calls("openai", "openai_embed", "no_sdk_or_key") - before == 1


# --- Vision ------------------------------------------------------------------


def test_vision_records_prompt_and_output_chars(monkeypatch):
    reply = '[{"ingredient": "egg", "quantity": "2", "unit": "item", "confidence": 0.9}]'

    class FakeModel:
        def __init__(self, model_name=None):
            pass

        def generate_content(self, prompt, generation_config=None):
            return _FakeResp(reply)

    fake_sdk = types.ModuleType("google.generativeai")
    fake_sdk.configure = lambda api_key=None: None
    fake_sdk.GenerativeModel = FakeModel
    google_pkg = types.ModuleType("google")
    google_pkg.generativeai = fake_sdk
    monkeypatch.setitem(sys.modules, "google", google_pkg)
    monkeypatch.setitem(sys.modules, "google.generativeai", fake_sdk)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(vision.gemini, "is_available", lambda: True)

    hint = _uniq("fridge")
    image_b64 = base64.b64encode(b"\xff\xd8fake-jpeg-bytes").decode()
    before = (
        _calls("gemini", "vision_pantry", "ok"),
        _tokens("vision_pantry", "prompt"),
        _tokens("vision_pantry", "output"),
    )
    items = vision.parse_image(image_b64, hint=hint)
    assert items and items[0].ingredient == "egg"
    after = (
        _calls("gemini", "vision_pantry", "ok"),
        _tokens("vision_pantry", "prompt"),
        _tokens("vision_pantry", "output"),
    )
    deltas = [a - b for a, b in zip(after, before, strict=True)]
    assert deltas[0] == 1
    # System prompt + hint text; image bytes are not counted as chars.
    assert deltas[1] > len(hint) / 4
    assert deltas[2] == len(reply) / 4


def test_vision_preserves_confidence_and_flags_uncertain(monkeypatch):
    monkeypatch.setattr(
        vision, "_call_gemini_vision_uncached",
        lambda data, mime, hint: [
            {"ingredient": "egg", "confidence": 0.9},
            {"ingredient": "cheese", "confidence": 0.4},
            {"ingredient": "yogurt", "confidence": 0.7},
            {"ingredient": "butter", "confidence": 0.8},
            {"ingredient": "milk"},
            {"ingredient": "rice", "confidence": 7},
        ])
    image_b64 = base64.b64encode(b"\xff\xd8confidence-test").decode()
    items = vision.parse_image(image_b64, hint=_uniq("conf"), use_cache=False)
    assert [(i.ingredient, i.confidence, i.uncertain) for i in items] == [
        ("egg", 0.9, False),
        ("cheese", 0.4, True),
        # 0.6-0.8 bin was only ~1/3 labelled in calibration runs,
        # so the uncertain threshold is 0.8 (0.8 itself is not).
        ("yogurt", 0.7, True),
        ("butter", 0.8, False),
        ("milk", None, True),
        ("rice", 1.0, False),
    ]


def test_vision_cache_is_model_prompt_aware_and_bypassable(monkeypatch):
    calls = []

    def fake_uncached(data, mime, hint):
        calls.append(1)
        return [{"ingredient": "egg", "confidence": 0.9}]

    monkeypatch.setattr(vision, "_call_gemini_vision_uncached", fake_uncached)
    image_b64 = base64.b64encode(b"\xff\xd8cache-test-unique").decode()
    hint = _uniq("cache")
    vision.parse_image(image_b64, hint=hint)
    vision.parse_image(image_b64, hint=hint)
    assert len(calls) == 1  # second is a cache hit
    vision.parse_image(image_b64, hint=hint, use_cache=False)
    assert len(calls) == 2  # benchmark bypass always infers
    monkeypatch.setenv("GEMINI_VISION_MODEL", "another-model")
    vision.parse_image(image_b64, hint=hint)
    assert len(calls) == 3  # model change misses the cache
    monkeypatch.setattr(vision, "VISION_SYSTEM_PROMPT", "changed prompt")
    vision.parse_image(image_b64, hint=hint)
    assert len(calls) == 4  # prompt change misses the cache
