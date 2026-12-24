# Recommender evaluation

Run the offline harness:

```powershell
cd mealmate/ai-service
.\.venv\Scripts\python.exe eval/run_eval.py
```

Outputs:

- `reports/eval_results.json` — raw metrics per strategy
- `reports/eval_report.md` — paper-ready Markdown table

## What it measures

We use a leave-one-out pantry-completion proxy: for each recipe in the corpus
we sample 30 % of its ingredients as the user pantry, ask each strategy
(`tfidf` / `lsa` / `collab` / `hybrid`) for its top-10 predictions, and check
whether the held-out recipe re-appears.

The collaborative strategy additionally receives one synthetic "liked" recipe
drawn from a tag-matched neighbour, simulating a user with at least one
previous like.

Metrics: **Recall@5**, **Recall@10**, **Mean Reciprocal Rank (MRR)**,
**NDCG@10**, and **median request latency**.

## Limitations

This is an offline proxy — the synthetic pantry comes from the held-out
recipe itself, which biases the lexical signal upward. The intended use of
the harness is to track *relative* improvement from adding the LSA and
collaborative signals to the TF-IDF baseline, and to set a sanity-check
baseline before any online A/B test.

## Labeled retrieval + safety evaluation

```powershell
.\.venv\Scripts\python.exe eval/run_ai_eval.py
```

Scores semantic search (50 queries), hybrid recommendation (30 pantry
cases) and similar-recipe lookup (30 seeds) against
`datasets/ai_eval_dataset.json` over the bundled 64-recipe corpus:
precision@5/@10, recall@10, MRR, hit@5, median/p95 in-process latency,
plus safety checks (12 dietary/allergen cases, 32 ingredient-matching
pairs). Outputs `reports/ai_eval_results.json` and
`reports/ai_eval_report.md`. Dec 24, 2026 run: search hit@5 1.00 /
MRR 0.88, recommend hit@5 1.00 / MRR 1.00, similar hit@5 0.93 /
MRR 0.87; allergen violations 0/201, dietary-tag violations 1/49.
One author labeler, 1-4 relevant recipes per case, no user interaction
data — a regression signal, not an absolute quality claim.

## RAG grounding / hallucination evaluation

```powershell
.\.venv\Scripts\python.exe eval/eval_rag.py
```

Eight hand-written pantry scenarios (including vegan and vegetarian
requests) through the RAG suggest path: context precision (share of
retrieved recipes sharing a pantry ingredient), allergen safety
(product whole-word allergen semantics), and groundedness — the share
of corpus dish names mentioned in the generated suggestion that were
actually retrieved; a named dish retrieval never supplied counts as a
hallucinated dish name. Outputs `reports/rag_eval_results.json` and
`reports/rag_eval_report.md`. Dec 24, 2026 run (no LLM key configured,
so the local fallback suggestion text was measured, not Gemini):
context precision 1.00, allergen safety 1.00, groundedness 1.00,
0 hallucinated dish names, retrieved recipe named in 8/8 scenarios.
Invented ingredients, quantities or nutrition claims in prose are not
measured; 8 scenarios over 64 recipes are a regression signal only.
