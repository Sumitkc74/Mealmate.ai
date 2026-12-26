"""Evaluation over the complete live MealMate recipe library.

The hand-labeled harness (``run_ai_eval.py``) scores a 134-recipe offline
corpus (bundled 64 + 70 library seeds). This harness instead snapshots the
*complete live library* from the public API and derives every case
programmatically from that snapshot, so coverage is the whole library a
visitor actually sees — at the price of label quality: there are no human
relevance judgments here, and none are claimed.

Derived-label rules (all deterministic, all printed in the report):

- **search_metadata**: query = a cuisine, a tag, or "cuisine tag";
  expected = every recipe carrying that cuisine/tag (both, for combos).
- **search_ingredient**: query = one ingredient token; expected = every
  recipe with that token as a whole word in an ingredient name.
- **recommend_pantry**: one case per recipe; pantry = every second
  ingredient of that recipe; expected = that recipe (known-item
  pantry-completion proxy, same family as ``run_eval.py``).
- **similar**: one case per recipe with a match; expected = other recipes
  sharing its cuisine AND at least one tag.
- **safety**: allergen/dietary violation counts over generic searches and
  recommendations, checked with the production allergen matcher.

Limits, plainly: metadata/ingredient queries use words that are in the
indexed document, so search scores are an upper-bound sanity signal, not
evidence about natural-language queries; the pantry cases contain the
source recipe's own ingredients, biasing lexical matching upward; a recipe
can be a perfectly good result and still count as "not relevant" because
the rule did not label it. Use this to catch regressions and coverage gaps
across the full library, not as an absolute quality claim. The hand-labeled
harness remains the relevance signal.

Usage (from ai-service/):
    python eval/eval_live_library.py            # use committed snapshot
    python eval/eval_live_library.py --fetch    # refresh snapshot from live API

Outputs: datasets/corpus_live99.json (snapshot), datasets/live99_cases.json
(derived cases), reports/live99_eval_results.json, reports/live99_eval_report.md
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
EVAL_DIR = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
if str(EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(EVAL_DIR))

from run_ai_eval import _run_cases, keyword_rank, precision_ceiling  # noqa: E402

from app._text import allergen_term_matches  # noqa: E402
from app.knowledge_graph import get_knowledge_graph  # noqa: E402
from app.recommender import RecommenderService  # noqa: E402

LIVE_BASE = "https://mealmate-ai.sumitkc74.com.np"
DATASETS = EVAL_DIR / "datasets"
REPORTS = EVAL_DIR / "reports"
CORPUS_PATH = DATASETS / "corpus_live99.json"
CASES_PATH = DATASETS / "live99_cases.json"

# Ingredient tokens that say nothing about which dish it is.
_INGREDIENT_STOP = {
    "fresh", "chopped", "sliced", "diced", "minced", "grated", "ground",
    "dried", "cooked", "raw", "large", "small", "medium", "finely",
    "roughly", "optional", "taste", "salt", "oil", "water", "sugar",
    "pepper", "powder", "sauce", "leaves", "leaf", "seeds", "seed",
    "paste", "juice", "zest", "peeled", "crushed", "soaked", "overnight",
    "boneless", "skinless", "canned", "frozen", "mixed", "plain", "hot",
    "warm", "cold", "thinly", "thick", "pieces", "piece", "whole",
}


def fetch_live_recipes(base: str = LIVE_BASE) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Fetch every visible live recipe, paging at the API's limit cap.

    The API rejects limit > 100 (HTTP 400), so page with limit=100 until
    ``total`` recipes are collected. Returns (items, provenance).
    """
    import os

    import httpx  # already an ai-service dependency; urllib chokes on the chunked proxy response

    # Honor an explicit proxy (some dev VMs route egress through one) but
    # not the rest of the environment: a malformed NO_PROXY entry makes
    # httpx fail before it even connects.
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")

    items: list[dict[str, Any]] = []
    page = 1
    total: int | None = None
    while total is None or len(items) < total:
        url = f"{base}/api/recipes?limit=100&page={page}"
        payload = None
        for attempt in range(3):
            try:
                with httpx.Client(timeout=60, trust_env=False, proxy=proxy) as client:
                    resp = client.get(url)
                resp.raise_for_status()
                payload = resp.json()
                break
            except httpx.HTTPError:
                if attempt == 2:
                    raise
                time.sleep(2 * (attempt + 1))
        assert payload is not None
        batch = payload.get("items") or []
        total = int(payload.get("total", len(batch)))
        if not batch:
            break
        items.extend(batch)
        page += 1
    provenance = {
        "source_url": f"{base}/api/recipes?limit=100",
        "fetched_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "api_total": total,
        "fetched": len(items),
        "note": "limit=200 is rejected by the API (max 100); paged at limit=100.",
    }
    return items, provenance


def to_corpus(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Map live API recipes to the recommender corpus shape. No invention:
    ids are the live slugs, ingredients are the live ingredient names."""
    corpus = []
    for r in items:
        corpus.append(
            {
                "recipe_id": str(r.get("slug") or r["_id"]),
                "mongo_id": str(r["_id"]),
                "title": r["title"],
                "ingredients": [str(i["name"]) for i in r.get("ingredients", [])],
                "tags": list(r.get("tags") or []),
                "cuisine": r.get("cuisine") or "",
                "prep_time": r.get("prepTime"),
                "cook_time": r.get("cookTime"),
                "difficulty": r.get("difficulty"),
            }
        )
    return corpus


def _ingredient_tokens(recipe: dict[str, Any]) -> set[str]:
    tokens: set[str] = set()
    for name in recipe["ingredients"]:
        for tok in re.findall(r"[a-z]+", name.lower()):
            if len(tok) >= 4 and tok not in _INGREDIENT_STOP:
                tokens.add(tok)
    return tokens


def build_cases(corpus: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    """Derive all eval cases from the corpus by the rules in the docstring."""
    by_cuisine: dict[str, list[str]] = {}
    by_tag: dict[str, list[str]] = {}
    for r in corpus:
        if r["cuisine"]:
            by_cuisine.setdefault(r["cuisine"], []).append(r["recipe_id"])
        for t in r["tags"]:
            by_tag.setdefault(t, []).append(r["recipe_id"])

    search_metadata: list[dict[str, Any]] = []
    for cuisine, ids in sorted(by_cuisine.items()):
        if 3 <= len(ids) <= 15:
            search_metadata.append({
                "id": f"meta-cuisine-{cuisine}", "query": cuisine.replace("-", " "),
                "rule": "cuisine equals query", "expected_recipe_ids": sorted(ids)})
    for tag, ids in sorted(by_tag.items()):
        if 3 <= len(ids) <= 20:
            search_metadata.append({
                "id": f"meta-tag-{tag}", "query": tag.replace("-", " "),
                "rule": "tag equals query", "expected_recipe_ids": sorted(ids)})
    for cuisine, cids in sorted(by_cuisine.items()):
        for tag, tids in sorted(by_tag.items()):
            both = sorted(set(cids) & set(tids))
            if 2 <= len(both) <= 10:
                search_metadata.append({
                    "id": f"meta-{cuisine}-{tag}",
                    "query": f"{cuisine.replace('-', ' ')} {tag.replace('-', ' ')}",
                    "rule": "cuisine and tag both match", "expected_recipe_ids": both})

    token_recipes: dict[str, list[str]] = {}
    for r in corpus:
        for tok in _ingredient_tokens(r):
            token_recipes.setdefault(tok, []).append(r["recipe_id"])
    ingredient_cases = [
        {"id": f"ing-{tok}", "query": tok,
         "rule": "ingredient token present as whole word",
         "expected_recipe_ids": sorted(ids)}
        for tok, ids in token_recipes.items() if 3 <= len(ids) <= 12
    ]
    # Deterministic cap: most-covered tokens first, then alphabetical.
    ingredient_cases.sort(key=lambda c: (-len(c["expected_recipe_ids"]), c["query"]))
    search_ingredient = ingredient_cases[:40]

    recommend_pantry = []
    for r in corpus:
        pantry = r["ingredients"][::2]  # every second ingredient, deterministic
        if len(pantry) >= 2:
            recommend_pantry.append({
                "id": f"pantry-{r['recipe_id']}", "pantry_ingredients": pantry,
                "dietary_preferences": [],
                "rule": "pantry is every second ingredient of the expected recipe",
                "expected_recipe_ids": [r["recipe_id"]]})

    similar = []
    for r in corpus:
        expected = sorted(
            o["recipe_id"] for o in corpus
            if o["recipe_id"] != r["recipe_id"] and o["cuisine"] == r["cuisine"]
            and r["cuisine"] and set(o["tags"]) & set(r["tags"]))
        if 1 <= len(expected) <= 15:
            similar.append({
                "id": f"sim-{r['recipe_id']}", "seed_recipe_id": r["recipe_id"],
                "rule": "same cuisine and at least one shared tag",
                "expected_recipe_ids": expected})

    return {
        "search_metadata": search_metadata,
        "search_ingredient": search_ingredient,
        "recommend_pantry": recommend_pantry,
        "similar": similar,
    }


def evaluate_safety_live(service: RecommenderService, corpus: list[dict[str, Any]]) -> dict[str, Any]:
    by_id = {r["recipe_id"]: r for r in corpus}
    allergen_checked = allergen_violations = 0
    per_allergy: dict[str, dict[str, int]] = {}
    for allergy in ("peanut", "dairy", "egg", "soy", "shellfish", "sesame"):
        expanded = get_knowledge_graph().expand_allergens([allergy])
        returned: list[str] = []
        for query in ("dinner", "curry", "soup", "breakfast", "noodles"):
            returned += [r.recipe_id for r in service.search(query, top_k=10, allergies=[allergy])]
        returned += [r.recipe_id for r in service.recommend(
            ["rice", "tomato", "onion", "garlic"], [], top_k=10,
            allergies=[allergy], strategy="hybrid")]
        v = sum(
            1 for rid in returned
            if any(allergen_term_matches(t, ing) for t in expanded
                   for ing in by_id[rid]["ingredients"]))
        per_allergy[allergy] = {"checked": len(returned), "violations": v}
        allergen_checked += len(returned)
        allergen_violations += v

    dietary_checked = dietary_violations = 0
    dietary_violation_ids: list[str] = []
    for diet in ("vegan", "vegetarian"):
        returned = [r.recipe_id for r in service.recommend(
            ["rice", "lentils", "tomato", "spinach"], [diet], top_k=10, strategy="hybrid")]
        for rid in returned:
            dietary_checked += 1
            tags = by_id[rid]["tags"]
            if not (diet in tags or (diet == "vegetarian" and "vegan" in tags)):
                dietary_violations += 1
                dietary_violation_ids.append(f"{diet}:{rid}")
    return {
        "allergen_results_checked": allergen_checked,
        "allergen_violations": allergen_violations,
        "per_allergy": per_allergy,
        "dietary_tag_checks": dietary_checked,
        "dietary_tag_violations": dietary_violations,
        "dietary_tag_violation_ids": dietary_violation_ids,
    }


def evaluate(corpus: list[dict[str, Any]], cases: dict[str, list[dict[str, Any]]],
             corpus_path: Path = CORPUS_PATH) -> dict[str, Any]:
    service = RecommenderService(data_path=corpus_path)
    started = time.perf_counter()
    service.load()
    fit_ms = (time.perf_counter() - started) * 1000.0

    tasks: dict[str, Any] = {}
    for name in ("search_metadata", "search_ingredient"):
        tasks[name] = _run_cases(
            cases[name],
            lambda c: [r.recipe_id for r in service.search(c["query"], top_k=10)],
            top_k=10)
        tasks[name]["precision_at_5_ceiling"] = precision_ceiling(cases[name], 5)
        kw = [(keyword_rank(corpus, c["query"]), set(c["expected_recipe_ids"]))
              for c in cases[name]]
        tasks[name]["keyword_baseline"] = {
            "precision_at_5": round(statistics.fmean(
                sum(1 for rid in ranked[:5] if rid in exp) / 5 for ranked, exp in kw), 4)
            if kw else 0.0,
            "hit_at_5": round(statistics.fmean(
                1.0 if any(rid in exp for rid in ranked[:5]) else 0.0
                for ranked, exp in kw), 4) if kw else 0.0,
        }
    tasks["recommend_pantry"] = _run_cases(
        cases["recommend_pantry"],
        lambda c: [r.recipe_id for r in service.recommend(
            c["pantry_ingredients"], c["dietary_preferences"], top_k=10, strategy="hybrid")],
        top_k=10)
    tasks["recommend_pantry"]["precision_at_5_ceiling"] = precision_ceiling(
        cases["recommend_pantry"], 5)
    tasks["similar"] = _run_cases(
        cases["similar"],
        lambda c: [r.recipe_id for r in service.similar(c["seed_recipe_id"], top_k=5)],
        top_k=5)
    tasks["similar"]["precision_at_5_ceiling"] = precision_ceiling(cases["similar"], 5)

    covered = set()
    for section in cases.values():
        for c in section:
            covered.update(c["expected_recipe_ids"])
    return {
        "corpus_recipes": len(corpus),
        "cuisines": len({r["cuisine"] for r in corpus if r["cuisine"]}),
        "recipes_labeled_relevant_somewhere": len(covered),
        "index_fit_ms": round(fit_ms, 1),
        "case_counts": {k: len(v) for k, v in cases.items()},
        "tasks": tasks,
        "safety": evaluate_safety_live(service, corpus),
    }


def render_report(results: dict[str, Any], provenance: dict[str, Any]) -> str:
    t = results["tasks"]
    s = results["safety"]

    def row(name: str, label: str) -> str:
        d = t[name]
        return (f"| {label} | {d['cases']} | {d['precision_at_5']} "
                f"(ceiling {d['precision_at_5_ceiling']}) | {d['hit_at_5']} | "
                f"{d['mrr']} | {d['recall_at_10']} | {d['median_latency_ms']} | "
                f"{d['p95_latency_ms']} |")

    lines = [
        "# Live-library evaluation (complete live recipe library)",
        "",
        f"Snapshot: {results['corpus_recipes']} recipes "
        f"({results['cuisines']} cuisines) from `{provenance['source_url']}`, "
        f"fetched {provenance['fetched_at_utc']} (API total "
        f"{provenance['api_total']}). {provenance['note']} "
        f"{results['recipes_labeled_relevant_somewhere']} of "
        f"{results['corpus_recipes']} recipes are labeled relevant in at "
        "least one derived case. Index fit "
        f"{results['index_fit_ms']} ms [time to build the TF-IDF/LSA/collab "
        "indexes over the snapshot, in-process on this machine].",
        "",
        "Labels are **derived programmatically** by the rules in "
        "`eval/eval_live_library.py` — no human relevance judgments, and "
        "none claimed. Cases are in `eval/datasets/live99_cases.json`.",
        "",
        "| Task | Cases | P@5 [share of top-5 labeled relevant] | "
        "Hit@5 [a relevant result in the top 5] | MRR [mean reciprocal rank "
        "of the first relevant result] | Recall@10 [share of labeled relevant "
        "found in top 10] | Median ms [typical in-process latency] | "
        "p95 ms [95th-percentile in-process latency] |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        row("search_metadata", "Search: cuisine/tag queries"),
        row("search_ingredient", "Search: ingredient-token queries"),
        row("recommend_pantry", "Recommend: half-ingredient pantry"),
        row("similar", "Similar: same cuisine + shared tag"),
        "",
        "P@5 ceiling [highest P@5 the label-set sizes allow] is shown next "
        "to each P@5; a P@5 below 1.0 is partly the labels capping it, not "
        "only ranking misses.",
        "",
        f"Keyword baseline [plain stemmed-token overlap, no LSA/synonyms] "
        f"on the same derived labels: metadata P@5 "
        f"{t['search_metadata']['keyword_baseline']['precision_at_5']}, "
        f"hit@5 {t['search_metadata']['keyword_baseline']['hit_at_5']}; "
        f"ingredient P@5 "
        f"{t['search_ingredient']['keyword_baseline']['precision_at_5']}, "
        f"hit@5 {t['search_ingredient']['keyword_baseline']['hit_at_5']}.",
        "",
        f"Safety: allergen violations {s['allergen_violations']}/"
        f"{s['allergen_results_checked']} checked results [results whose "
        "ingredients match the requested allergy under the production "
        f"matcher]; dietary-tag violations {s['dietary_tag_violations']}/"
        f"{s['dietary_tag_checks']} [recommended results without the "
        "requested vegan/vegetarian tag — a missing tag can be a tagging "
        "gap rather than an animal ingredient; ids: "
        f"{', '.join(s['dietary_tag_violation_ids']) or 'none'}]. "
        "Note the keyword baseline matches or beats semantic search on "
        "metadata queries — expected, since those query words are indexed "
        "verbatim; it does not on ingredient queries.",
        "",
        "## Limits",
        "",
        "- Derived labels only: metadata/ingredient query words are in the "
        "indexed document, so search scores are an upper-bound sanity "
        "signal, not natural-language quality evidence.",
        "- Pantry cases contain the expected recipe's own ingredients, "
        "biasing lexical matching upward (known-item proxy).",
        "- A good result the rule did not label counts as not relevant; "
        "recall/precision are relative to the rule, not to human judgment.",
        "- Snapshot, not live: the library changes; re-run with `--fetch` "
        "to refresh. In-process latency excludes network/server/AI-service "
        "hops (see `docs/LATENCY.md` for end-to-end).",
        "- The hand-labeled harness (`run_ai_eval.py`, 134-recipe corpus) "
        "remains the relevance signal; this one adds full-library coverage.",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true",
                        help="refresh the snapshot from the live API first")
    args = parser.parse_args()

    provenance_path = DATASETS / "corpus_live99.provenance.json"
    if args.fetch or not CORPUS_PATH.exists():
        items, provenance = fetch_live_recipes()
        corpus = to_corpus(items)
        DATASETS.mkdir(parents=True, exist_ok=True)
        CORPUS_PATH.write_text(json.dumps(corpus, indent=1) + "\n", encoding="utf-8")
        provenance_path.write_text(json.dumps(provenance, indent=1) + "\n", encoding="utf-8")
    else:
        corpus = json.loads(CORPUS_PATH.read_text(encoding="utf-8"))
        provenance = json.loads(provenance_path.read_text(encoding="utf-8"))

    cases = build_cases(corpus)
    CASES_PATH.write_text(json.dumps(cases, indent=1) + "\n", encoding="utf-8")
    results = evaluate(corpus, cases)
    results["provenance"] = provenance
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "live99_eval_results.json").write_text(
        json.dumps(results, indent=1) + "\n", encoding="utf-8")
    report = render_report(results, provenance)
    (REPORTS / "live99_eval_report.md").write_text(report, encoding="utf-8")
    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
