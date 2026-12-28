"""Reproducible keyword vs TF-IDF vs semantic vs hybrid search baseline.

Same hand-labeled search queries and expanded 134-recipe corpus as
`run_ai_eval.py` (75 queries since Dec 27, 2026), four rankers:

- keyword: token overlap over title/tags/cuisine/ingredients
  (title x3, tag/cuisine x2, ingredient x1) -- a local stand-in for
  the server's keyword fallback, not byte-identical to it;
- tfidf: pure TF-IDF cosine over the same recipe documents the
  recommender indexes (`app._text.doc_text`), no query expansion,
  no LSA, no exact-term boosts -- the lexical baseline the semantic
  blend has to beat;
- semantic: `RecommenderService.search_semantic` (TF-IDF/LSA blend + boosts);
- hybrid: reciprocal-rank fusion (k=60) of keyword + semantic.

Production `RecommenderService.search` (POST /search) deploys the
hybrid ranking since Dec 27, 2026; this script keeps measuring
the semantic arm separately via `search_semantic` so the four-way
comparison stays valid. (Production keyword arm runs over the
same hard-filtered set as the semantic arm; the keyword arm here
is the unfiltered stand-in originally measured.)

Metrics per ranker: P@5 [share of top-5 labeled relevant], hit@5
[a relevant result in the top 5], MRR [mean reciprocal rank of the
first relevant result], recall@10 [share of labeled relevant found
in the top 10], median/p95 in-process latency [typical / 95th
percentile call time, no network].

Statistics (Dec 27, 2026): every metric mean carries a bootstrap
95% CI [interval from resampling the 75 queries with replacement
10,000 times, seeded -- the range the mean plausibly sits in given
this sample size], and each ranker pair carries a paired comparison
on the same queries: mean difference, bootstrap 95% CI of the
difference, a paired sign-flip permutation p-value [share of random
sign flips of the per-query differences at least as extreme as the
observed mean difference; small = the difference is unlikely to be
sampling noise], and win/tie/loss counts. The 16 paired p-values
(4 ranker pairs x 4 metrics) also carry Holm and Bonferroni
multiple-comparison adjusted p-values [the same p-values made
stricter to account for running 16 tests at once, so one lucky
small p is not read as a real difference]; only a comparison whose
Holm-adjusted p stays at or under 0.05 is called significant after
correction. With 75 queries a few points of P@5 is within noise;
the report says so instead of declaring a winner the sample cannot
support.

No LLM, no network, deterministic. Run from ai-service:
``python eval/baseline_compare.py``
Writes ``reports/baseline_compare_{results.json,report.md}``.
"""

from __future__ import annotations

import json
import random
import re
import statistics
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app._text import Recipe, doc_text  # noqa: E402
from app.recommender import RecommenderService  # noqa: E402

HERE = Path(__file__).resolve().parent
CORPUS = HERE / "datasets" / "corpus_expanded.json"
DATASET = HERE / "datasets" / "ai_eval_dataset.json"
REPORTS = HERE / "reports"
METRIC_KEYS = ("p_at_5", "hit_at_5", "mrr", "recall_at_10")
BOOTSTRAP_RESAMPLES = 10_000
PERMUTATIONS = 10_000
SEED = 20261227


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"[a-z0-9]+", text.lower()))


def keyword_rank(query: str, recipes: list[dict[str, Any]], top_k: int = 10) -> list[str]:
    q = _tokens(query)
    scored = []
    for r in recipes:
        score = (3 * len(q & _tokens(r["title"]))
                 + 2 * len(q & _tokens(" ".join(r.get("tags", []))))
                 + 2 * len(q & _tokens(r.get("cuisine", "")))
                 + len(q & _tokens(" ".join(r.get("ingredients", [])))))
        if score > 0:
            scored.append((-score, r.get("recipe_id") or r["id"]))
    return [rid for _, rid in sorted(scored)[:top_k]]


def tfidf_ranker(recipes: list[dict[str, Any]]) -> Any:
    """Pure TF-IDF cosine ranker over doc_text documents (no boosts)."""
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import cosine_similarity

    rows = [
        Recipe(
            recipe_id=r.get("recipe_id") or r["id"],
            title=r["title"],
            ingredients=tuple(r.get("ingredients", [])),
            tags=tuple(r.get("tags", [])),
            cuisine=r.get("cuisine"),
        )
        for r in recipes
    ]
    vectorizer = TfidfVectorizer(
        ngram_range=(1, 2), min_df=1, sublinear_tf=True, stop_words="english")
    matrix = vectorizer.fit_transform([doc_text(r) for r in rows])

    def rank(query: str, top_k: int = 10) -> list[str]:
        sims = cosine_similarity(vectorizer.transform([query]), matrix)[0]
        scored = sorted(
            (-float(sims[i]), rows[i].recipe_id) for i in range(len(rows))
             if sims[i] > 0)
        return [rid for _, rid in scored[:top_k]]

    return rank


def rrf(lists: list[list[str]], top_k: int = 10, k: int = 60) -> list[str]:
    scores: dict[str, float] = {}
    for lst in lists:
        for rank, rid in enumerate(lst, 1):
            scores[rid] = scores.get(rid, 0.0) + 1.0 / (k + rank)
    return [rid for rid, _ in sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))[:top_k]]


def metrics(ranked: list[str], expected: set[str]) -> dict[str, float]:
    top5, top10 = ranked[:5], ranked[:10]
    first = next((i for i, r in enumerate(ranked, 1) if r in expected), None)
    return {
        "p_at_5": len([r for r in top5 if r in expected]) / 5,
        "hit_at_5": 1.0 if any(r in expected for r in top5) else 0.0,
        "mrr": 1.0 / first if first else 0.0,
        "recall_at_10": len([r for r in top10 if r in expected]) / len(expected),
    }


def percentile(values: list[float], pct: float) -> float:
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, int(round(pct / 100 * len(ordered))) - 1))
    return ordered[idx]


def bootstrap_ci(values: list[float], resamples: int = BOOTSTRAP_RESAMPLES,
                 seed: int = SEED) -> tuple[float, float]:
    """95% CI for the mean by resampling cases with replacement."""
    if not values:
        return (0.0, 0.0)
    rng = random.Random(seed)
    n = len(values)
    means = sorted(sum(rng.choices(values, k=n)) / n for _ in range(resamples))
    return (means[int(0.025 * resamples)], means[min(resamples - 1, int(0.975 * resamples))])


def paired_comparison(a: list[float], b: list[float],
                      resamples: int = BOOTSTRAP_RESAMPLES,
                      permutations: int = PERMUTATIONS,
                      seed: int = SEED) -> dict[str, Any]:
    """Paired per-query comparison of ranker A minus ranker B.

    Returns the mean difference, its bootstrap 95% CI, a two-sided
    paired sign-flip permutation p-value, and win/tie/loss counts
    (queries where A scored higher / equal / lower than B).
    """
    diffs = [x - y for x, y in zip(a, b, strict=True)]
    observed = statistics.fmean(diffs) if diffs else 0.0
    lo, hi = bootstrap_ci(diffs, resamples=resamples, seed=seed)
    rng = random.Random(seed + 1)
    extreme = 0
    for _ in range(permutations):
        flipped = (sum(d if rng.random() < 0.5 else -d for d in diffs) / len(diffs)
                   if diffs else 0.0)
        if abs(flipped) >= abs(observed):
            extreme += 1
    return {
        "mean_diff": round(observed, 4),
        "ci95": [round(lo, 4), round(hi, 4)],
        "permutation_p": round((extreme + 1) / (permutations + 1), 4),
        "wins": sum(1 for d in diffs if d > 0),
        "ties": sum(1 for d in diffs if d == 0),
        "losses": sum(1 for d in diffs if d < 0),
        "significant_at_0_05": bool(lo > 0 or hi < 0),
    }


def holm_adjusted_pvalues(pvalues: list[float]) -> list[float]:
    """Holm step-down adjusted p-values, in the input order.

    Sort ascending; the i-th smallest (0-based) is multiplied by
    (m - i), capped at 1, and forced non-decreasing along the sorted
    order so a later (larger) raw p never gets a smaller adjusted p
    than an earlier one.
    """
    m = len(pvalues)
    order = sorted(range(m), key=lambda i: pvalues[i])
    adjusted = [1.0] * m
    running_max = 0.0
    for rank, idx in enumerate(order):
        running_max = max(running_max, min(1.0, (m - rank) * pvalues[idx]))
        adjusted[idx] = running_max
    return adjusted


def bonferroni_adjusted_pvalues(pvalues: list[float]) -> list[float]:
    """Bonferroni adjusted p-values: each raw p times the test count."""
    m = len(pvalues)
    return [min(1.0, m * p) for p in pvalues]


def apply_multiple_comparison_correction(
        paired: dict[str, dict[str, dict[str, Any]]]) -> int:
    """Add Holm/Bonferroni adjusted p-values to every paired comparison.

    The family is every comparison in ``paired`` (ranker pairs x
    metrics -- 16 for the current report). Each entry gains
    ``holm_adjusted_p``, ``bonferroni_adjusted_p`` and
    ``significant_after_holm_at_0_05``. Returns the family size.
    Adjusted values are computed from the reported (rounded)
    permutation p-values, so they can be recomputed from the report
    JSON alone.
    """
    entries = [entry for by_metric in paired.values()
               for entry in by_metric.values()]
    raw = [entry["permutation_p"] for entry in entries]
    for entry, holm, bonferroni in zip(
            entries, holm_adjusted_pvalues(raw),
            bonferroni_adjusted_pvalues(raw), strict=True):
        entry["holm_adjusted_p"] = round(holm, 4)
        entry["bonferroni_adjusted_p"] = round(bonferroni, 4)
        entry["significant_after_holm_at_0_05"] = bool(holm <= 0.05)
    return len(entries)


def main() -> int:
    corpus = json.loads(CORPUS.read_text(encoding="utf-8"))
    recipes = corpus["recipes"] if isinstance(corpus, dict) else corpus
    queries = json.loads(DATASET.read_text(encoding="utf-8"))["search_queries"]
    service = RecommenderService(data_path=CORPUS)
    service.load()

    rankers: dict[str, Any] = {
        "keyword": lambda q: keyword_rank(q, recipes),
        "tfidf": tfidf_ranker(recipes),
        "semantic": lambda q: [h.recipe_id for h in service.search_semantic(q, top_k=10)],
    }
    rankers["hybrid_rrf"] = lambda q: rrf([rankers["keyword"](q), rankers["semantic"](q)])

    results: dict[str, Any] = {
        "queries": len(queries), "corpus_recipes": len(recipes), "rankers": {},
        "statistics": {
            "bootstrap_resamples": BOOTSTRAP_RESAMPLES,
            "permutations": PERMUTATIONS,
            "seed": SEED,
            "multiple_comparison_correction": "Holm (step-down) and "
                    "Bonferroni adjusted p-values over the family of all "
                    "paired comparisons (4 ranker pairs x 4 metrics = 16), "
                    "computed from the reported permutation p-values. "
                    "significant_at_0_05 is the uncorrected bootstrap-CI "
                    "check; significant_after_holm_at_0_05 is the "
                    "corrected claim.",
            "note": "CIs resample queries with replacement; paired tests flip "
                    "the sign of per-query differences. 75 queries cannot "
                    "resolve a few points of P@5 -- non-significant means "
                    "'not distinguishable on this sample', not 'equal'.",
        },
        "paired_comparisons": {},
    }
    per_query: dict[str, list[dict[str, float]]] = {}
    for name, rank in rankers.items():
        rows, latencies = [], []
        for case in queries:
            start = time.perf_counter()
            ranked = rank(case["query"])
            latencies.append((time.perf_counter() - start) * 1000)
            rows.append(metrics(ranked, set(case["expected_recipe_ids"])))
        per_query[name] = rows
        agg: dict[str, Any] = {}
        for key in METRIC_KEYS:
            values = [r[key] for r in rows]
            lo, hi = bootstrap_ci(values)
            agg[key] = round(statistics.fmean(values), 4)
            agg[f"{key}_ci95"] = [round(lo, 4), round(hi, 4)]
        agg["median_latency_ms"] = round(statistics.median(latencies), 2)
        agg["p95_latency_ms"] = round(percentile(latencies, 95), 2)
        results["rankers"][name] = agg

    for a, b in (("semantic", "keyword"), ("semantic", "tfidf"),
                 ("hybrid_rrf", "semantic"), ("hybrid_rrf", "keyword")):
        results["paired_comparisons"][f"{a}_minus_{b}"] = {
            key: paired_comparison([r[key] for r in per_query[a]],
                                   [r[key] for r in per_query[b]])
            for key in METRIC_KEYS
        }
    family_size = apply_multiple_comparison_correction(
        results["paired_comparisons"])

    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "baseline_compare_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Search baseline comparison: keyword vs TF-IDF vs semantic vs hybrid", "",
        f"{results['queries']} hand-labeled queries, {results['corpus_recipes']}-recipe "
        "expanded corpus, in-process, no LLM/network. Keyword is a local "
        "token-overlap stand-in for the server fallback; TF-IDF is pure "
        "lexical cosine over the indexed recipe documents (no expansion, "
        "LSA or boosts); hybrid is reciprocal-rank fusion (k=60) of "
        "keyword + semantic. One author labeler -- a regression signal, "
        "not an absolute quality claim.", "",
        "Intervals are bootstrap 95% CIs [range the mean plausibly sits "
        f"in, from resampling the {results['queries']} queries with "
        f"replacement {BOOTSTRAP_RESAMPLES:,} times, seeded].", "",
        "| Ranker | P@5 [share of top-5 relevant] | Hit@5 [relevant in top 5] | "
        "MRR [mean reciprocal rank of first relevant] | Recall@10 [share of "
        "relevant found in top 10] | Median ms | p95 ms [95th percentile] |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for name, a in results["rankers"].items():
        def cell(key: str, a: dict[str, Any] = a) -> str:
            lo, hi = a[f"{key}_ci95"]
            return f"{a[key]} [{lo}, {hi}]"
        lines.append(f"| {name} | {cell('p_at_5')} | {cell('hit_at_5')} | "
                     f"{cell('mrr')} | {cell('recall_at_10')} | "
                     f"{a['median_latency_ms']} | {a['p95_latency_ms']} |")
    lines += [
        "", "## Paired comparisons (same queries, A minus B)", "",
        "Mean difference with bootstrap 95% CI [interval for the true "
        "mean difference], paired sign-flip permutation p [share of "
        "random sign flips at least as extreme; small = unlikely to be "
        "sampling noise], Holm and Bonferroni adjusted p [the same "
        f"p-values made stricter for running {family_size} comparisons "
        "at once], and win/tie/loss query counts. A CI covering "
        "0 means the sample cannot distinguish the rankers on that "
        "metric -- not that they are equal. 'Significant (uncorrected)' "
        "is the bootstrap CI excluding 0; 'Significant after Holm' is "
        "the corrected claim and the one to quote -- with "
        f"{family_size} comparisons, a lone raw p just under 0.05 is "
        "expected by chance alone.", "",
        "| Comparison | Metric | Mean diff | 95% CI | Permutation p | "
        "Holm p | Bonferroni p | W/T/L | Significant (uncorrected) | "
        "Significant after Holm |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    ]
    for comp, by_metric in results["paired_comparisons"].items():
        for key, c in by_metric.items():
            lines.append(
                f"| {comp} | {key} | {c['mean_diff']} | "
                f"[{c['ci95'][0]}, {c['ci95'][1]}] | {c['permutation_p']} | "
                f"{c['holm_adjusted_p']} | {c['bonferroni_adjusted_p']} | "
                f"{c['wins']}/{c['ties']}/{c['losses']} | "
                f"{'yes' if c['significant_at_0_05'] else 'no'} | "
                f"{'yes' if c['significant_after_holm_at_0_05'] else 'no'} |")
    lines += ["", "Reproduce: `python eval/baseline_compare.py` (from ai-service)."]
    (REPORTS / "baseline_compare_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    for name, a in results["rankers"].items():
        print(name, {k: a[k] for k in METRIC_KEYS})
    for comp, by_metric in results["paired_comparisons"].items():
        print(comp, "p_at_5", by_metric["p_at_5"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
