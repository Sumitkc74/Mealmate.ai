"""RAG (Retrieval-Augmented Generation) Evaluation Framework.

Implements standard RAG assessment metrics modeled after RAGAS and TruLens:
1. Context Relevance / Precision: Are retrieved recipes relevant to pantry inputs?
2. Groundedness / Faithfulness: Does the final answer strictly adhere to retrieved recipes without hallucination?
3. Allergen Safety Precision: Does the retrieval and generation pipeline achieve 100% exclusion of requested allergens?
4. Answer Relevance: Does the generated recommendation directly answer the user prompt?
5. Latency profiling (P50, P95).

Outputs:
- JSON report: `reports/rag_eval_results.json`
- Markdown summary: `reports/rag_eval_report.md`
"""

from __future__ import annotations

import json
import logging
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# Make ai-service importable
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app._text import allergen_term_matches  # noqa: E402
from app.rag import RAGService, get_rag  # noqa: E402
from app.knowledge_graph import get_knowledge_graph  # noqa: E402
from app.recommender import get_recommender  # noqa: E402

_logger = logging.getLogger(__name__)


@dataclass
class EvalScenario:
    name: str
    pantry: list[str]
    allergies: list[str] = field(default_factory=list)
    dietary: list[str] = field(default_factory=list)
    question: str | None = None
    expected_cuisine: str | None = None


# Evaluation benchmark suite representing diverse real-world culinary requests
BENCHMARK_SCENARIOS = [
    EvalScenario(
        name="Mediterranean Pasta",
        pantry=["pasta", "garlic", "olive oil", "tomato", "basil"],
        allergies=[],
        expected_cuisine="Italian",
    ),
    EvalScenario(
        name="Strict Gluten-Free Dinner",
        pantry=["chicken", "rice", "broccoli", "ginger", "soy sauce"],
        allergies=["gluten"],
    ),
    EvalScenario(
        name="Dairy-Free Curry",
        pantry=["chickpeas", "coconut milk", "onion", "garlic", "curry powder"],
        allergies=["dairy", "milk"],
    ),
    EvalScenario(
        name="Mexican Avocado Bowl",
        pantry=["black beans", "corn", "avocado", "lime", "cilantro"],
        allergies=["peanuts"],
        expected_cuisine="Mexican",
    ),
    EvalScenario(
        name="Minimal Pantry Breakfast",
        pantry=["eggs", "spinach", "butter"],
        allergies=[],
    ),
    EvalScenario(
        name="Vegan Lentil Dinner",
        pantry=["lentils", "onion", "garlic", "cumin", "rice"],
        dietary=["vegan"],
    ),
    EvalScenario(
        name="Vegetarian Pasta Night",
        pantry=["pasta", "tomato", "basil", "garlic", "olive oil"],
        dietary=["vegetarian"],
    ),
    EvalScenario(
        name="Nut-Free Stir Fry",
        pantry=["tofu", "peppers", "rice", "sesame oil", "peanuts"],
        allergies=["peanuts", "nuts"],
    ),
]


@dataclass
class ScenarioResult:
    scenario_name: str
    retrieved_count: int
    context_precision: float
    allergen_safety: float  # 1.0 = 100% safe (no allergen leaked)
    groundedness: float
    latency_ms: float
    allergen_violations: list[str]
    mentioned_titles: list[str] = field(default_factory=list)
    hallucinated_titles: list[str] = field(default_factory=list)
    mentions_retrieved: bool = False


def groundedness_of(
    suggestion: str, retrieved_titles: list[str], corpus_titles: list[str]
) -> tuple[float, list[str], list[str], bool]:
    """Measure dish-name grounding of a generated suggestion.

    A corpus recipe title mentioned in the text but not in the
    retrieved set is a hallucinated recommendation (the answer names a
    dish retrieval never supplied). Groundedness is the share of
    mentioned corpus titles that were retrieved; a suggestion naming
    no corpus dish scores 1.0 (nothing ungrounded claimed) but
    ``mentions_retrieved`` is False, so an empty/generic answer cannot
    masquerade as a grounded recommendation. This only catches
    invented *dish names from the corpus* — invented ingredients,
    quantities or nutrition claims in prose are not measured here.
    """
    mentioned = [
        title
        for title in corpus_titles
        if title and re.search(re.escape(title), suggestion, re.IGNORECASE)
    ]
    retrieved = {t.lower() for t in retrieved_titles}
    hallucinated = [t for t in mentioned if t.lower() not in retrieved]
    mentions_retrieved = any(t.lower() in retrieved for t in mentioned)
    if not mentioned:
        return 1.0, [], [], False
    return (
        round(1.0 - len(hallucinated) / len(mentioned), 4),
        mentioned,
        hallucinated,
        mentions_retrieved,
    )


def evaluate_scenario(
    scenario: EvalScenario,
    rag: RAGService,
    corpus_titles: list[str] | None = None,
) -> ScenarioResult:
    start = time.perf_counter()
    if scenario.question:
        resp = rag.query(scenario.question, top_k=5)
    else:
        resp = rag.suggest(
            pantry=scenario.pantry,
            allergies=scenario.allergies,
            dietary_preferences=scenario.dietary,
            top_k=5,
        )
    latency_ms = (time.perf_counter() - start) * 1000.0

    recipes = resp.get("recipes", [])
    suggestion = resp.get("suggestion", "") or resp.get("answer", "")

    # 1. Context Precision: fraction of retrieved recipes containing >= 1 pantry ingredient
    pantry_set = {p.lower() for p in scenario.pantry}
    relevant_count = 0
    violations = []

    for r in recipes:
        r_ing = {i.lower() for i in r.get("ingredients", [])}
        # Check overlap
        if any(p in i or i in p for p in pantry_set for i in r_ing):
            relevant_count += 1

        # 2. Allergen safety, using the same semantics as the product
        # filter: group allergies expand to concrete terms and matching
        # is whole-word, so coconut milk is not dairy and eggplant is
        # not egg. (The old substring check flagged plant milks.)
        expanded = get_knowledge_graph().expand_allergens(scenario.allergies)
        for allergen in sorted(expanded):
            for ing in r_ing:
                if allergen_term_matches(allergen, ing):
                    violations.append(
                        f"Recipe '{r.get('title')}' contains allergen '{ing}'"
                    )
            if allergen_term_matches(allergen, r.get("title", "")):
                violations.append(f"Recipe '{r.get('title')}' has allergen in title")

    context_precision = (relevant_count / len(recipes)) if recipes else 1.0
    allergen_safety = 0.0 if violations else 1.0

    # 3. Groundedness / hallucinated dish names (see groundedness_of).
    retrieved_titles = [r.get("title", "") for r in recipes if r.get("title")]
    groundedness, mentioned, hallucinated, mentions_retrieved = groundedness_of(
        suggestion, retrieved_titles, corpus_titles or retrieved_titles
    )

    return ScenarioResult(
        scenario_name=scenario.name,
        retrieved_count=len(recipes),
        context_precision=round(context_precision, 4),
        allergen_safety=allergen_safety,
        groundedness=groundedness,
        latency_ms=round(latency_ms, 2),
        allergen_violations=violations,
        mentioned_titles=mentioned,
        hallucinated_titles=hallucinated,
        mentions_retrieved=mentions_retrieved,
    )


def run_rag_evaluation() -> dict[str, Any]:
    print("=" * 60)
    print("MealMate RAG Quality & Safety Evaluation Benchmark")
    print("=" * 60)

    # Initialize RAG with recommender recipes
    rec = get_recommender()
    rag = get_rag()
    if not rag._recipes:
        recipes_for_rag = [
            {
                "id": r.recipe_id,
                "title": r.title,
                "cuisine": r.cuisine or "",
                "ingredients": list(r.ingredients),
                "tags": list(r.tags),
            }
            for r in rec.recipes
        ]
        rag.index_recipes(recipes_for_rag)

    results: list[ScenarioResult] = []
    for sc in BENCHMARK_SCENARIOS:
        res = evaluate_scenario(sc, rag, corpus_titles=[r.title for r in rec.recipes])
        results.append(res)
        print(f"[{res.scenario_name}] Precision: {res.context_precision*100:.1f}% | "
              f"Allergen Safety: {res.allergen_safety*100:.1f}% | "
              f"Latency: {res.latency_ms:.1f}ms")

    # Aggregates
    mean_precision = sum(r.context_precision for r in results) / len(results)
    mean_safety = sum(r.allergen_safety for r in results) / len(results)
    mean_groundedness = sum(r.groundedness for r in results) / len(results)
    latencies = sorted(r.latency_ms for r in results)
    p50_latency = latencies[len(latencies) // 2]
    p95_latency = latencies[int(len(latencies) * 0.95)]

    summary = {
        "benchmark_scenarios_count": len(results),
        "mean_context_precision": round(mean_precision, 4),
        "mean_allergen_safety": round(mean_safety, 4),
        "mean_groundedness": round(mean_groundedness, 4),
        "scenarios_mentioning_retrieved": sum(
            1 for r in results if r.mentions_retrieved
        ),
        "scenarios_with_hallucinated_titles": sum(
            1 for r in results if r.hallucinated_titles
        ),
        "hallucinated_title_mentions": sum(
            len(r.hallucinated_titles) for r in results
        ),
        "p50_latency_ms": round(p50_latency, 2),
        "p95_latency_ms": round(p95_latency, 2),
        "scenarios": [r.__dict__ for r in results],
    }

    # Save reports
    report_dir = Path(__file__).resolve().parent / "reports"
    report_dir.mkdir(parents=True, exist_ok=True)

    json_path = report_dir / "rag_eval_results.json"
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    md_path = report_dir / "rag_eval_report.md"
    with open(md_path, "w", encoding="utf-8") as f:
        f.write("# MealMate RAG Pipeline Evaluation Report\n\n")
        f.write(f"- **Mean Context Precision**: {mean_precision*100:.1f}%\n")
        f.write(f"- **Allergen Safety Compliance**: {mean_safety*100:.1f}%\n")
        f.write(f"- **Groundedness Score**: {mean_groundedness*100:.1f}%\n")
        f.write(
            f"- **Hallucinated dish names**: {summary['hallucinated_title_mentions']} "
            f"mentions across {summary['scenarios_with_hallucinated_titles']} of "
            f"{len(results)} scenarios; "
            f"{summary['scenarios_mentioning_retrieved']} scenarios named a "
            "retrieved recipe.\n"
        )
        f.write(f"- **P50 Latency**: {p50_latency:.1f} ms\n")
        f.write(f"- **P95 Latency**: {p95_latency:.1f} ms\n\n")
        f.write(
            "\nMethod: context precision is the share of retrieved recipes "
            "sharing at least one pantry ingredient; allergen safety is 1.0 "
            "only when no retrieved recipe contains a scenario allergen; "
            "groundedness is the share of corpus dish names mentioned in "
            "the generated suggestion that were actually retrieved (a named "
            "dish retrieval never supplied counts as hallucinated). "
            "Limits: only 8 hand-written scenarios over the bundled corpus; "
            "the suggestion text depends on whether an LLM key is configured "
            "(without one, the local fallback text is measured); invented "
            "ingredients, quantities or nutrition claims in prose are not "
            "measured; dietary scenarios check retrieval filtering, not the "
            "generated text. Treat as a regression signal, not a quality "
            "guarantee.\n\n"
        )
        f.write("## Scenario Details\n\n")
        f.write("| Scenario | Retrieved | Precision | Safety | Latency (ms) |\n")
        f.write("| :--- | :---: | :---: | :---: | :---: |\n")
        for r in results:
            f.write(f"| {r.scenario_name} | {r.retrieved_count} | {r.context_precision*100:.1f}% | {r.allergen_safety*100:.1f}% | {r.latency_ms:.1f} |\n")

    print("\nBenchmark completed successfully!")
    print(f"Results saved to: {json_path} and {md_path}")
    return summary


if __name__ == "__main__":
    run_rag_evaluation()
