# Recipe depth evaluation: quantity / nutrition / instruction cross-checks

82 library source recipes (quantities, units, servings, stated nutrition, instructions), rendered to text. Old = plausibility checks; depth = unit-conversion / per-serving / macro-consistency / stated-time cross-checks. No LLM, no quota.

Clean source recipes falsely flagged: old checks 0/82, depth checks 0/82.

| Labelled corruption | Applicable | Detected (old) | Detected (depth) |
| --- | ---: | ---: | ---: |
| quantity_x10 | 80 | 2 (0.025) | 40 (0.5) |
| grams_written_as_kg | 79 | 79 (1.0) | 79 (1.0) |
| salt_x20 | 71 | 0 (0.0) | 32 (0.4507) |
| kcal_x2_macros_unchanged | 82 | 82 (1.0) | 82 (1.0) |
| protein_x3 | 82 | 25 (0.3049) | 53 (0.6463) |
| sugar_above_carbs | 82 | 82 (1.0) | 82 (1.0) |
| fiber_above_carbs | 82 | 2 (0.0244) | 82 (1.0) |
| sodium_mg_written_as_g | 82 | 0 (0.0) | 82 (1.0) |
| step_duration_beyond_stated_total | 82 | 0 (0.0) | 82 (1.0) |
| celsius_fahrenheit_mismatch | 82 | 0 (0.0) | 82 (1.0) |
| step_quantity_5x_listed | 80 | 0 (0.0) | 80 (1.0) |
| servings_x8_quantities_unchanged | 82 | 0 (0.0) | 17 (0.2073) |

## Deterministic nutrition estimator vs stated nutrition

Median absolute % error [typical relative miss vs the library's author-estimated values, not lab truth] and share of recipes within 25%:

| Nutrient | Median abs % error | Mean abs % error | Within 25% |
| --- | ---: | ---: | ---: |
| calories | 0.3002 | 0.5619 | 0.3659 |
| protein | 0.4859 | 0.6814 | 0.1951 |
| carbs | 0.4186 | 0.6419 | 0.3293 |
| fat | 0.3232 | 0.9516 | 0.3537 |

Source nutrition is author-estimated, not lab-measured; corruptions are synthetic single-field edits. Detection rates measure the checks, not model output quality.

Reproduce: `python eval/eval_recipe_depth.py` (from ai-service).
