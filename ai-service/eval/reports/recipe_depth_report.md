# Recipe depth evaluation: quantity / nutrition / instruction cross-checks

82 library source recipes (quantities, units, servings, stated nutrition, instructions), rendered to text. Old = plausibility checks; depth = unit-conversion / per-serving / macro-consistency / stated-time cross-checks. No LLM, no quota.

Clean source recipes falsely flagged: old checks 0/82, depth checks 0/82.

| Labelled corruption | Applicable | Detected (old) | Detected (depth) |
| --- | ---: | ---: | ---: |
| quantity_x10 | 80 | 2 (0.025) | 75 (0.9375) |
| grams_written_as_kg | 79 | 79 (1.0) | 79 (1.0) |
| salt_x20 | 71 | 0 (0.0) | 71 (1.0) |
| kcal_x2_macros_unchanged | 82 | 82 (1.0) | 82 (1.0) |
| protein_x3 | 82 | 25 (0.3049) | 53 (0.6463) |
| sugar_above_carbs | 82 | 82 (1.0) | 82 (1.0) |
| fiber_above_carbs | 82 | 2 (0.0244) | 82 (1.0) |
| sodium_mg_written_as_g | 82 | 0 (0.0) | 82 (1.0) |
| step_duration_beyond_stated_total | 82 | 0 (0.0) | 82 (1.0) |
| celsius_fahrenheit_mismatch | 82 | 0 (0.0) | 82 (1.0) |
| step_quantity_5x_listed | 80 | 0 (0.0) | 80 (1.0) |
| servings_x8_quantities_unchanged | 82 | 0 (0.0) | 77 (0.939) |

## Deterministic nutrition estimator vs stated nutrition

Median absolute % error [typical relative miss vs the library's author-estimated values, not lab truth] and share of recipes within 25%:

| Nutrient | Median abs % error | Mean abs % error | Within 25% |
| --- | ---: | ---: | ---: |
| calories | 0.2894 | 0.2941 | 0.4268 |
| protein | 0.2779 | 0.3499 | 0.4268 |
| carbs | 0.3533 | 0.418 | 0.3659 |
| fat | 0.2766 | 0.3701 | 0.4512 |

Source nutrition is author-estimated, not lab-measured, and some stated values are inconsistent with their own ingredient amounts (e.g. 400 g dry rice plus 400 ml coconut milk cannot total 520 kcal/serving for 4), so estimator-vs-stated measures agreement, not accuracy; ingredient-level accuracy vs USDA is in eval_nutrition_usda.py. Corruptions are synthetic single-field edits. Detection rates measure the checks, not model output quality.

Reproduce: `python eval/eval_recipe_depth.py` (from ai-service).
