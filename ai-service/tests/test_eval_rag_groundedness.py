"""Tests for the RAG eval groundedness/hallucination measure."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

_EVAL_PATH = Path(__file__).resolve().parent.parent / "eval" / "eval_rag.py"
_spec = importlib.util.spec_from_file_location("eval_rag", _EVAL_PATH)
assert _spec is not None and _spec.loader is not None
eval_rag = importlib.util.module_from_spec(_spec)
sys.modules["eval_rag"] = eval_rag
_spec.loader.exec_module(eval_rag)

CORPUS = ["Lentil Soup", "Beef Pho", "Pesto Pasta"]


def test_grounded_when_only_retrieved_dishes_named():
    score, mentioned, hallucinated, mentions = eval_rag.groundedness_of(
        "Try the Lentil Soup tonight.", ["Lentil Soup"], CORPUS
    )
    assert score == 1.0
    assert mentioned == ["Lentil Soup"]
    assert hallucinated == []
    assert mentions is True


def test_hallucinated_dish_name_lowers_score():
    score, mentioned, hallucinated, mentions = eval_rag.groundedness_of(
        "Lentil Soup is great, or Beef Pho.", ["Lentil Soup"], CORPUS
    )
    assert score == 0.5
    assert hallucinated == ["Beef Pho"]
    assert mentions is True


def test_generic_answer_scores_one_but_mentions_nothing():
    score, mentioned, hallucinated, mentions = eval_rag.groundedness_of(
        "I suggest something warm.", ["Lentil Soup"], CORPUS
    )
    assert score == 1.0
    assert mentioned == []
    assert hallucinated == []
    assert mentions is False


def test_benchmark_includes_dietary_scenarios():
    dietary = [s for s in eval_rag.BENCHMARK_SCENARIOS if s.dietary]
    assert {tuple(s.dietary) for s in dietary} == {("vegan",), ("vegetarian",)}
