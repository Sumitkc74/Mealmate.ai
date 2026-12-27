from fastapi.testclient import TestClient

from app.main import app


def test_health_endpoint() -> None:
    client = TestClient(app)
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["service"] == "mealmate-ai-service"
    assert body["model_loaded"] is True


def test_recommend_endpoint_returns_results() -> None:
    client = TestClient(app)
    response = client.post(
        "/recommend",
        json={"ingredients": ["chicken", "rice", "garlic"], "top_k": 3},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["success"] is True
    assert body["count"] == 3
    assert len(body["results"]) == 3
    assert body["results"][0]["score"] >= body["results"][1]["score"]


def test_recommend_validation_error() -> None:
    client = TestClient(app)
    response = client.post("/recommend", json={"top_k": 0})
    assert response.status_code == 422


def test_gemini_health_states_are_distinct_and_quota_free(monkeypatch):
    from app import gemini

    gemini.reset_health_state()
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    state = gemini.health_state()
    assert state["configured"] is False
    assert state["connectivity"] == "unknown"
    assert state["generation_verified"] is False
    assert state["last_success_at"] is None

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    state = gemini.health_state()
    # Configured is not verified: no call has happened yet.
    assert state["configured"] is True
    assert state["connectivity"] == "unknown"
    assert state["generation_verified"] is False

    gemini.note_generation_result(
        False, operation="text", error_kind="quota_exceeded")
    state = gemini.health_state()
    assert state["connectivity"] == "failed"
    assert state["last_error_kind"] == "quota_exceeded"
    assert state["generation_verified"] is False
    assert state["consecutive_failures"] == 1

    gemini.note_generation_result(True, operation="text")
    state = gemini.health_state()
    assert state["connectivity"] == "ok"
    assert state["generation_verified"] is True
    assert state["last_success_at"] is not None
    assert state["consecutive_failures"] == 0
    gemini.reset_health_state()


def test_health_and_capabilities_expose_gemini_state_without_calling(
        monkeypatch):
    from app import gemini

    gemini.reset_health_state()
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    def explode(*args, **kwargs):  # health must never spend quota
        raise AssertionError("provider called from a health check")

    monkeypatch.setattr(gemini, "generate_text", explode)
    monkeypatch.setattr(gemini, "generate_chat", explode)
    client = TestClient(app)
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["gemini"]["configured"] is True
    assert health.json()["gemini"]["connectivity"] == "unknown"
    caps = client.get("/capabilities")
    assert caps.status_code == 200
    llm = caps.json()["llm"]
    assert llm["gemini_health"]["configured"] is True
    assert llm["gemini_health"]["generation_verified"] is False
    gemini.reset_health_state()
