# MealMate metrics summary

Generated 2026-12-26 by `node scripts/metrics-summary.mjs` from
checked-in artifacts only. Numbers below are copied from those
artifacts, not re-measured; a row that says "not measured" means the
artifact is absent in this checkout, with the command that makes it.
The dated coverage snapshot quoted in the README/About page stays
the human-verified figure until a fresh coverage run replaces it.

## Test files present

| Layer | Test files |
| --- | --- |
| Client (Vitest) | 96 |
| Server (Jest) | 60 |
| AI service (pytest) | 28 |

## Coverage artifacts

| Layer | Coverage | Source |
| --- | --- | --- |
| Client | not measured in this checkout | run `cd client && npm run test:coverage` |
| Server | not measured in this checkout | run `cd server && npm run test:coverage` |
| AI service | not measured in this checkout | run `cd ai-service && pytest --cov=app --cov-branch --cov-report=json` |

## Seed library

Curated seed recipes in `server/src/scripts/libraryRecipes*.json`:
70 total (10 + 30 + 30), validated by
`server/src/__tests__/seedLibraryRecipes.test.ts` (dietary tags vs
ingredients, nutrition plausibility, duplicates, image credits).
The live library additionally holds older recipes that predate the
seed files, so the live count is higher than the seed count.

## AI evaluation artifacts

### RAG eval (undated)

Source: `ai-service/eval/reports/rag_eval_results.json`.

| Metric | Value |
| --- | --- |
| benchmark_scenarios_count | 8 |
| mean_context_precision | 1 |
| mean_allergen_safety | 1 |
| mean_groundedness | 1 |
| scenarios_with_hallucinated_titles | 0 |
| p50_latency_ms | 19.95 |
| p95_latency_ms | 294.99 |

### Gemini eval (2026-12-24)

Source: `ai-service/eval/reports/gemini_eval_results.json`.

| Metric | Value |
| --- | --- |
| status | measured |
| model_env | gemini-3.5-flash-lite |
| calls_made | 8 |
| max_calls_cap | 8 |

### Human eval (single rater) (2026-12-24)

Source: `ai-service/eval/reports/human_eval_results.json`.

| Metric | Value |
| --- | --- |
| cases | 50 |
| rated_rows | 233 |
| raters | 1 |
| agreement | 0.8197 |
| cohen_kappa | 0.6363 |
| human_precision_at_5 | 0.4823 |

### Live-library eval corpus (undated)

Source: `ai-service/eval/reports/live99_eval_results.json`.

| Metric | Value |
| --- | --- |
| corpus_recipes | 99 |
| cuisines | 56 |
| recipes_labeled_relevant_somewhere | 99 |

