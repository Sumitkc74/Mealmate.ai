# Nutrition estimator vs USDA FoodData Central SR Legacy

Reference: USDA FoodData Central SR Legacy (April 2018), 7793 foods, CC0 1.0 public domain. Download: https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip (not committed to this repo).

Estimator table: 196 entries plus cooked variants; 175 scored against their exact USDA food, 26 against a labelled approximation, unmapped: honey, spice, star anise, unsalted butter.

Median absolute % error [typical relative miss vs USDA per-100 g values] and share of entries within 10%:

| Nutrient | Exact entries | Median abs % error | Within 10% |
| --- | ---: | ---: | ---: |
| calories | 175 | 0.0 | 1.0 |
| protein | 175 | 0.0032 | 0.9543 |
| carbs | 175 | 0.0008 | 0.9886 |
| fat | 175 | 0.004 | 0.8514 |
| fiber | 170 | 0.0 | 0.9941 |
| sodium | 175 | 0.0 | 1.0 |

Library coverage: 99.0% of ingredient mass across 82 source recipes matches a table entry; 1.0% falls through to the generic default.

Ingredient-level agreement with USDA per-100 g values. Recipe totals also depend on piece/cup/spoon weights and on how much frying oil or marinade is actually eaten, which no ingredient table settles; the library's stated nutrition is author-estimated and is compared separately in eval_recipe_depth.py.

Reproduce: download the zip above, unzip, then `python eval/eval_nutrition_usda.py --usda-dir <folder>` (from ai-service).
