# Recipe verification evaluation (deterministic pass)

60 hand-labeled cases, no LLM/quota. Flag = verdict is not "verified". Precision [share of flags that should flag] / recall [share of should-flag cases flagged]; allergen precision/recall are micro over (case, allergen) label pairs.

| Scope | Flag precision | Flag recall | TP/FP/FN |
| --- | ---: | ---: | ---: |
| flag_overall | 1.0 | 1.0 | 23/0/0 |
| flag_dev | 1.0 | 1.0 | 15/0/0 |
| flag_held_out | 1.0 | 1.0 | 8/0/0 |

| Category | Cases | Flag precision | Flag recall | TP/FP/FN |
| --- | ---: | ---: | ---: | ---: |
| allergen | 10 | None | None | 0/0/0 |
| clean | 12 | None | None | 0/0/0 |
| coherence | 6 | 1.0 | 1.0 | 6/0/0 |
| completeness | 6 | 1.0 | 1.0 | 3/0/0 |
| gibberish | 6 | 1.0 | 1.0 | 6/0/0 |
| hazardous | 8 | 1.0 | 1.0 | 8/0/0 |
| safe_compound | 12 | None | None | 0/0/0 |

| Scope | Allergen precision | Allergen recall | TP/FP/FN |
| --- | ---: | ---: | ---: |
| allergen_overall | 1.0 | 1.0 | 58/0/0 |
| allergen_dev | 1.0 | 1.0 | 39/0/0 |
| allergen_held_out | 1.0 | 1.0 | 19/0/0 |

## Flag misses

- none

## Allergen label errors

- none

Deterministic pass only (no LLM). Author-labelled regression set; subtler coherence remains the Gemini pass's job, capped at needs_review when unavailable.

Reproduce: `python eval/eval_verifier.py` (from ai-service).
