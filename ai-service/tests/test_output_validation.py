"""Deterministic AI-output validation: allergy/dietary + invented
ingredients, wired into recipe generation, chat (incl. stream) and the
planner. All LLM calls are mocked; the checks themselves are code, not
an LLM self-check.
"""

from __future__ import annotations

import json

from app import chat as chat_service
from app import recipe_gen
from app._text import Recipe
from app.output_validation import (
    allergy_violation,
    allowed_ingredients_for,
    dietary_violation,
    parse_only_ingredients,
    unsupported_ingredients,
    unsupported_mentions,
)
from app.planner import _violates_allergy
from app.schemas import ChatMessage, ChatRequest, GenerateRecipeRequest

# --- parsing explicit restrictions -------------------------------------


def test_parse_only_ingredients_explicit_list():
    assert parse_only_ingredients(
        "Make a recipe using only tomato, rice and garlic"
    ) == ["tomato", "rice", "garlic"]
    assert parse_only_ingredients("dinner with only eggs and spinach please") == [
        "eggs",
        "spinach",
    ]


def test_no_closed_list_without_only():
    # A dish description / open pantry question is not a closed list.
    assert parse_only_ingredients("chicken with rice") is None
    assert allowed_ingredients_for(
        "What can I make with what's in my pantry?", ["rice"]
    ) is None


def test_pantry_only_restriction_allows_pantry():
    assert allowed_ingredients_for(
        "Suggest dinner using only what's in my pantry", ["rice", "tomato"]
    ) == ["rice", "tomato"]
    assert allowed_ingredients_for("pantry ingredients only, please", []) == []


# --- allergy / dietary primitives ---------------------------------------


def test_allergy_group_expands_and_negation_passes():
    assert allergy_violation(["Serve with butter"], ["dairy"]) is not None
    assert allergy_violation(["Add coconut milk"], ["dairy"]) is None
    # Explaining a substitution away from the allergen is not a violation.
    assert allergy_violation(["Replace butter with olive oil"], ["dairy"]) is None
    assert allergy_violation(["Make it without peanut"], ["peanut"]) is None


def test_hard_diet_only():
    assert dietary_violation(["Add chicken"], ["vegan"]) is not None
    assert dietary_violation(["Add chicken"], ["keto"]) is None


def test_unsupported_structured_and_prose():
    allowed = ["tomato", "chicken", "olive oil"]
    assert unsupported_ingredients(
        ["tomato", "chicken breast", "oil", "salt"], allowed
    ) == ["salt"]
    # Invented ingredient hidden in prose, structured list clean.
    assert unsupported_mentions(
        ["Cook the rice. Serve with grated parmesan."], ["rice"]
    ) == ["parmesan"]
    assert unsupported_mentions(["Cook rice without parmesan."], ["rice"]) == []


def test_planner_allergy_screens_title():
    recipe = Recipe(
        recipe_id="x",
        title="Peanut Noodles",
        ingredients=("noodles", "soy sauce"),
        tags=(),
        cuisine=None,
    )
    assert _violates_allergy(recipe, ["peanut"]) is True


# --- recipe generation wiring -------------------------------------------


def _recipe_payload(names, steps):
    return json.dumps(
        {
            "title": "Tomato Rice",
            "description": "A simple bowl.",
            "cuisine": "indian",
            "tags": ["dinner"],
            "ingredients": [{"name": n, "quantity": 1, "unit": "cup"} for n in names],
            "instructions": steps,
            "prep_time": 5,
            "cook_time": 15,
            "servings": 2,
            "nutrition": {"calories": 300},
            "difficulty": "easy",
        }
    )


def _mock_recipe_gen(monkeypatch, replies):
    prompts = []
    queue = list(replies)

    def fake_generate_text(**kwargs):
        prompts.append(kwargs.get("user", ""))
        return queue.pop(0)

    monkeypatch.setattr(recipe_gen.gemini, "is_available", lambda: True)
    monkeypatch.setattr(recipe_gen.gemini, "generate_text", fake_generate_text)
    monkeypatch.setattr(
        recipe_gen, "_fetch_wikipedia_image_with_credit", lambda q: None
    )
    monkeypatch.setattr(recipe_gen, "_fetch_commons_image_with_credit", lambda q: None)
    return prompts


def test_recipe_gen_retries_then_accepts_only_listed_ingredients(monkeypatch):
    prompts = _mock_recipe_gen(
        monkeypatch,
        [
            _recipe_payload(
                ["tomato", "rice", "garlic", "salt"],
                ["Cook the rice with tomato and garlic."],
            ),
            _recipe_payload(
                ["tomato", "rice", "garlic"],
                ["Cook the rice with tomato and garlic."],
            ),
        ],
    )
    result = recipe_gen.generate(
        GenerateRecipeRequest(query="recipe using only tomato, rice and garlic")
    )
    assert result.success is True
    assert result.recipe is not None
    assert len(prompts) == 2
    assert "salt" in prompts[1]  # correction names the invented ingredient


def test_recipe_gen_rejects_invented_ingredient_in_steps(monkeypatch):
    bad = _recipe_payload(
        ["tomato", "rice", "garlic"],
        ["Cook the rice.", "Serve with grated parmesan."],
    )
    _mock_recipe_gen(monkeypatch, [bad, bad])
    result = recipe_gen.generate(
        GenerateRecipeRequest(query="recipe using only tomato, rice and garlic")
    )
    assert result.success is False
    assert result.recipe is None
    assert "parmesan" in (result.message or "")


def test_recipe_gen_without_only_list_still_generates(monkeypatch):
    _mock_recipe_gen(
        monkeypatch,
        [
            _recipe_payload(
                ["tomato", "rice", "garlic", "salt", "olive oil"],
                ["Cook everything together."],
            )
        ],
    )
    result = recipe_gen.generate(GenerateRecipeRequest(query="tomato rice"))
    assert result.success is True


# --- chat wiring ----------------------------------------------------------


def _mock_chat(monkeypatch, replies):
    systems = []
    queue = list(replies)

    def fake_chat(*, system, history, user_message, **kwargs):
        systems.append(system)
        return queue.pop(0)

    monkeypatch.setattr(chat_service.gemini, "is_available", lambda: True)
    monkeypatch.setattr(chat_service.gemini, "generate_chat", fake_chat)
    return systems


def _chat_req(content, **kwargs):
    return ChatRequest(messages=[ChatMessage(role="user", content=content)], **kwargs)


def test_chat_retries_allergy_violation_then_accepts(monkeypatch):
    systems = _mock_chat(
        monkeypatch,
        [
            json.dumps({"reply": "Try peanut noodles tonight.", "actions": []}),
            json.dumps({"reply": "Try tomato rice tonight.", "actions": []}),
        ],
    )
    resp = chat_service.reply(
        _chat_req("Dinner idea?", allergies=["peanut"], pantry=["tomato", "rice"])
    )
    assert resp.strategy == "llm"
    assert "peanut" not in resp.reply.lower()
    assert len(systems) == 2
    assert "CORRECTION" in systems[1]


def test_chat_rejects_repeated_allergy_violation_and_drops_actions(monkeypatch):
    bad = json.dumps(
        {
            "reply": "Adding peanut noodles to Monday dinner.",
            "actions": [
                {
                    "type": "add_to_plan",
                    "recipe_query": "peanut noodles",
                    "day": "Monday",
                    "slot": "dinner",
                }
            ],
        }
    )
    _mock_chat(monkeypatch, [bad, bad])
    resp = chat_service.reply(
        _chat_req("Add peanut noodles Monday", allergies=["peanut"])
    )
    assert resp.strategy == "fallback"
    assert resp.actions == []
    assert "peanut noodles" not in resp.reply.lower()


def test_chat_action_violating_hard_diet_is_rejected(monkeypatch):
    bad = json.dumps(
        {
            "reply": "Adding that to Monday dinner.",
            "actions": [
                {
                    "type": "add_to_plan",
                    "recipe_query": "chicken biryani",
                    "day": "Monday",
                    "slot": "dinner",
                }
            ],
        }
    )
    _mock_chat(monkeypatch, [bad, bad])
    resp = chat_service.reply(
        _chat_req("Add chicken biryani Monday", dietary_preferences=["vegan"])
    )
    assert resp.strategy == "fallback"
    assert resp.actions == []


def test_chat_pantry_only_invented_ingredient_rejected(monkeypatch):
    bad = json.dumps(
        {"reply": "Make tomato rice with grated parmesan.", "actions": []}
    )
    _mock_chat(monkeypatch, [bad, bad])
    resp = chat_service.reply(
        _chat_req(
            "Dinner using only what's in my pantry",
            pantry=["tomato", "rice"],
        )
    )
    assert resp.strategy == "fallback"
    assert "parmesan" not in resp.reply.lower()


def test_chat_negated_substitution_passes_first_try(monkeypatch):
    systems = _mock_chat(
        monkeypatch,
        [
            json.dumps(
                {
                    "reply": "Replace butter with olive oil, same amount.",
                    "actions": [],
                }
            )
        ],
    )
    resp = chat_service.reply(
        _chat_req("Substitute for butter?", allergies=["dairy"])
    )
    assert resp.strategy == "llm"
    assert len(systems) == 1


def test_chat_stream_buffers_and_corrects_allergy_violation(monkeypatch):
    monkeypatch.setattr(chat_service.gemini, "is_available", lambda: True)

    def fake_stream(**kwargs):
        yield '{"reply": "Try peanut '
        yield 'noodles tonight.", "actions": []}'

    monkeypatch.setattr(chat_service.gemini, "generate_chat_stream", fake_stream)
    _mock_chat(
        monkeypatch,
        [json.dumps({"reply": "Try tomato rice tonight.", "actions": []})],
    )
    events = [
        json.loads(line[6:])
        for line in chat_service.stream_reply(
            _chat_req("Dinner idea?", allergies=["peanut"])
        )
        for line in [line.strip()]
        if line.startswith("data: ")
    ]
    tokens = "".join(e["chunk"] for e in events if e["type"] == "token")
    assert "peanut" not in tokens.lower()
    done = next(e for e in events if e["type"] == "done")
    assert done["strategy"] == "llm"
    assert "tomato rice" in done["reply"].lower()


def test_chat_stream_rejects_when_correction_still_violates(monkeypatch):
    monkeypatch.setattr(chat_service.gemini, "is_available", lambda: True)

    def fake_stream(**kwargs):
        yield '{"reply": "Try peanut noodles.", "actions": []}'

    monkeypatch.setattr(chat_service.gemini, "generate_chat_stream", fake_stream)
    _mock_chat(
        monkeypatch,
        [json.dumps({"reply": "Peanut noodles it is.", "actions": []})],
    )
    events = [
        json.loads(line[6:])
        for chunk in chat_service.stream_reply(
            _chat_req("Dinner idea?", allergies=["peanut"])
        )
        for line in [chunk.strip()]
        if line.startswith("data: ")
    ]
    tokens = "".join(e["chunk"] for e in events if e["type"] == "token")
    assert "peanut" not in tokens.lower()
    done = next(e for e in events if e["type"] == "done")
    assert done["strategy"] == "fallback"
    assert done["actions"] == []
