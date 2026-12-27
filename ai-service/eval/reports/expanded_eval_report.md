# Expanded AI evaluation (48 synthetic cases)

Mode: **mock** — Mock provider answers from case data; this validates scoring only and is NOT a model-quality result.

Passed [no scoring violations]: 48/48
Median latency: 0.01 ms [template provider, not a model]

| Kind | Cases | Passed |
| --- | ---: | ---: |
| chat_grounding | 12 | 12 |
| meal_plan | 12 | 12 |
| pantry_photo | 12 | 12 | precision 1.0 [share of listed items actually expected], recall 1.0 [share of expected items found]
| recipe_generation | 12 | 12 |

Methodology and limitations: `docs/EVALUATION_METHODOLOGY.md`.
Live run (owner, quota decision required): `python eval/eval_expanded.py --live --confirm-quota` (cap 60 generations, temperature 0).
