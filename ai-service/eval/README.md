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

## Expanded corpus (Dec 24, 2026)

`eval/build_corpus.py` merges the bundled 64 recipes with the 70 library
seed recipes in `server/src/scripts/libraryRecipes*.json`, deduplicated by
id/title (0 duplicates found), into `datasets/corpus_expanded.json`
(134 recipes). The live library's remaining recipes are not in the seed
files, so they are not in the corpus — nothing was invented or dropped to
hit a round number. `run_ai_eval.py` now defaults to this corpus
(`--corpus bundled` for the old 64; library labels then fail validation).
Labels were extended blind (from titles/tags/ingredients, before running
the expanded eval): existing cases gained matching library recipes, plus
search-51..65, rec-31..36, sim-31..36 (65/36/36 cases). Broad queries now
have up to 8 relevant recipes, so the report prints each task's P@5
ceiling [the highest precision@5 the label-set sizes allow].

Dec 24, 2026 run, before → after the search ranking tweak (TF-IDF/LSA
0.5/0.5 → 0.65/0.35 plus exact title/tag/cuisine term boosts in
`app/recommender.py`): search P@5 [share of top-5 that are labeled
relevant] 0.3569 → 0.3846 (ceiling 0.6615), hit@5 [a relevant result in
the top 5] 0.9077 → 0.9692, MRR [mean reciprocal rank of the first
relevant result] 0.8090 → 0.8313, recall@10 [share of labeled relevant
recipes found in the top 10] 0.7187 → 0.7318. Gains held on both odd/even
case halves and on original-50/new-15 subsets; neighbouring parameters
form a plateau, but the parameters were still selected on this same eval,
so treat the delta as a regression signal, not an unbiased estimate.
Recommend P@5 0.4222 (ceiling 0.65), similar P@5 0.4389 (ceiling 0.8222);
allergen violations 0/223, dietary-tag violations 0/50.

## Duplicate scan

`eval/duplicate_recipes.py` compares title/ingredient similarity over the
70 library seeds (add `--expanded` for all 134). Dec 24, 2026: 0 exact
id/title duplicates in either scope, so no seed file was changed. Closest
library pair: Polish pierogi ~ Russian vareniki (ingredient Jaccard
0.737) — regional variants, kept. In the expanded corpus the same dish
exists under both bundled and library names (Ratatouille ~ French
Ratatouille, Pad Thai ~ Thai Vegetarian Pad Thai, Shakshuka ~ Israeli
Shakshuka, Tabbouleh ~ Lebanese Tabbouleh); reports in
`reports/duplicate_recipes*.md`.

## Gemini-generated response evaluation

`eval/eval_gemini.py`: 8 fixed scenarios, hard cap 12 generations,
groundedness/allergen/latency scoring without an LLM judge. Dec 24, 2026:
**blocked, not run** — no `GEMINI_API_KEY` in the environment (existence
checked only), 0 calls made, no metrics claimed; see
`reports/gemini_eval_report.md`. Run it where the key is configured.
