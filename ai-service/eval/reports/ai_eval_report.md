# MealMate AI Evaluation Report

## Methodology

- Corpus: the bundled `data/recipes.json` (64 recipes), loaded exactly as the service loads it at startup.
- Dataset: `eval/datasets/ai_eval_dataset.json` — hand-labeled cases for semantic search (natural-language queries, top 10), hybrid recommendation (pantry ingredients + dietary preferences, top 10), and TF-IDF similar-recipe retrieval (seed recipe, top 5). A recipe is labeled relevant when it matches the intent of the case, not merely a keyword.
- Metrics are macro-averaged over cases: precision@5, precision@10, recall@10, MRR (mean reciprocal rank of the first relevant result), hit@5 (share of cases with a relevant result in the top 5), and median / p95 wall-clock latency per call, measured in-process after one untimed warm-up call per task (lazy-init cost excluded).
- Rankings are deterministic (fixed corpus, no sampling); only latency varies between runs and machines.

## Results

| Task | Cases | P@5 | P@10 | Recall@10 | MRR | Hit@5 | Median ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| search | 20 | 0.3200 | 0.1900 | 0.8875 | 0.8579 | 0.9500 | 2.1410 | 61.9790 |
| recommend | 10 | 0.4800 | 0.2800 | 0.9417 | 1.0000 | 1.0000 | 2.9160 | 3.0700 |
| similar | 10 | 0.3800 | 0.1900 | 0.6083 | 0.8000 | 0.9000 | 0.7720 | 0.8340 |

Note: precision@10 for similar is computed over a top-5 list, so its ceiling is 0.5; hit@5 and precision@5 are the meaningful similar-task numbers. Precision denominators are the cut-off k even when fewer results are returned.

## Limitations

- Small bundled corpus: 64 recipes, far smaller and cleaner than the live recipe library, so absolute numbers do not transfer to production.
- Author-labeled ground truth: one labeler, 1-4 relevant recipes per case; other defensible relevant recipes are unlabeled and count against precision. Treat the numbers as a regression signal between changes, not as an absolute quality claim.
- No real user interaction data: relevance is judged from recipe contents, not from clicks, saves, or cooking outcomes.
- Latency is in-process on the machine that generated the report and excludes HTTP, auth, and database time.

## Per-case detail

### search

- `search-01` expected ['beef-pho', 'ramen'] → returned ['chicken-noodle-soup', 'sushi-bowl', 'tomato-soup', 'pumpkin-soup', 'miso-soup', 'lentil-soup', 'minestrone', 'ramen', 'beef-pho'] (P@5 0.00, R@10 1.00, RR 0.12)
- `search-02` expected ['carbonara', 'gnocchi-sage', 'mac-and-cheese'] → returned ['pesto-pasta', 'minestrone', 'tomato-pasta', 'margherita-pizza', 'carbonara', 'gnocchi-sage', 'caprese-salad', 'veggie-lasagna', 'mushroom-risotto', 'shrimp-scampi'] (P@5 0.20, R@10 0.67, RR 0.20)
- `search-03` expected ['chickpea-curry'] → returned ['chickpea-curry', 'thai-green-curry', 'chia-pudding', 'chocolate-oatmeal', 'french-toast', 'mac-and-cheese', 'pancakes', 'spinach-feta-quiche'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-04` expected ['greek-salad', 'quinoa-bowl', 'tabbouleh'] → returned ['quinoa-bowl', 'greek-salad', 'lentil-soup', 'roasted-veg', 'egg-salad-sandwich', 'caprese-salad', 'tabbouleh', 'cobb-salad', 'thai-papaya-salad', 'chicken-caesar'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-05` expected ['bbq-chicken-wrap', 'butter-chicken', 'chicken-stir-fry', 'thai-green-curry'] → returned ['chicken-stir-fry', 'chicken-noodle-soup', 'butter-chicken', 'bbq-chicken-wrap', 'chicken-caesar', 'cobb-salad', 'thai-green-curry', 'carbonara', 'stuffed-peppers', 'beef-bourguignon'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-06` expected ['banana-bread', 'chocolate-oatmeal', 'smoothie-bowl'] → returned ['chocolate-oatmeal', 'smoothie-bowl', 'banana-bread', 'buddha-bowl', 'roasted-veg', 'avocado-toast', 'veggie-omelette', 'french-toast', 'chia-pudding', 'shakshuka'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-07` expected ['salmon-bowl', 'sushi-bowl'] → returned ['sushi-bowl', 'veggie-sushi-roll', 'salmon-bowl', 'pad-thai', 'beef-pho', 'thai-green-curry', 'fish-tacos', 'thai-papaya-salad', 'ramen', 'miso-soup'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-08` expected ['minestrone', 'tomato-soup'] → returned ['tomato-soup', 'lentil-soup', 'pumpkin-soup', 'minestrone', 'miso-soup', 'tomato-pasta', 'chicken-noodle-soup', 'margherita-pizza', 'ratatouille', 'ramen'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-09` expected ['beef-tacos', 'fish-tacos'] → returned ['beef-tacos', 'fish-tacos', 'ceviche', 'huevos-rancheros', 'veggie-chili'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-10` expected ['huevos-rancheros', 'shakshuka', 'spinach-feta-quiche', 'veggie-omelette'] → returned ['french-toast', 'pancakes', 'spinach-feta-quiche', 'egg-salad-sandwich', 'egg-fried-rice', 'carbonara', 'cobb-salad', 'kimchi-fried-rice', 'korean-bibimbap', 'chicken-noodle-soup'] (P@5 0.20, R@10 0.25, RR 0.33)
- `search-11` expected ['dal-tadka', 'lentil-soup'] → returned ['dal-tadka', 'chickpea-curry', 'butter-chicken', 'lentil-soup'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-12` expected ['pad-thai', 'shrimp-scampi'] → returned ['pad-thai', 'shrimp-scampi', 'ceviche', 'veggie-lasagna', 'chicken-noodle-soup', 'ramen', 'beef-pho', 'tomato-soup'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-13` expected ['falafel-wrap', 'veggie-burger'] → returned ['veggie-burger', 'pad-thai', 'beef-pho'] (P@5 0.20, R@10 0.50, RR 1.00)
- `search-14` expected ['chicken-caesar', 'cobb-salad'] → returned ['chicken-caesar', 'thai-green-curry', 'thai-papaya-salad', 'cobb-salad', 'chicken-noodle-soup', 'chicken-stir-fry', 'bbq-chicken-wrap', 'butter-chicken', 'egg-salad-sandwich', 'caprese-salad'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-15` expected ['mushroom-risotto'] → returned ['mushroom-risotto', 'korean-bibimbap', 'veggie-omelette', 'beef-bourguignon', 'margherita-pizza', 'tomato-pasta', 'carbonara', 'gnocchi-sage', 'caprese-salad', 'veggie-lasagna'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-16` expected ['kimchi-fried-rice', 'korean-bibimbap'] → returned ['korean-bibimbap', 'kimchi-fried-rice', 'sushi-bowl', 'veggie-sushi-roll', 'egg-fried-rice', 'chicken-stir-fry', 'dal-tadka', 'stuffed-peppers', 'salmon-bowl', 'mushroom-risotto'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-17` expected ['avocado-toast'] → returned ['avocado-toast', 'french-toast', 'huevos-rancheros', 'ceviche', 'veggie-sushi-roll', 'cobb-salad', 'sushi-bowl', 'buddha-bowl', 'salmon-bowl'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-18` expected ['buddha-bowl', 'falafel-wrap', 'quinoa-bowl'] → returned ['falafel-wrap', 'bbq-chicken-wrap', 'chickpea-curry', 'egg-salad-sandwich', 'caprese-salad', 'tuna-melt', 'ceviche', 'veggie-sushi-roll', 'tabbouleh', 'cobb-salad'] (P@5 0.20, R@10 0.33, RR 1.00)
- `search-19` expected ['mac-and-cheese', 'veggie-lasagna'] → returned ['pesto-pasta', 'mac-and-cheese', 'minestrone', 'tomato-pasta', 'tomato-soup', 'pumpkin-soup', 'veggie-lasagna', 'beef-bourguignon', 'chicken-noodle-soup', 'butter-chicken'] (P@5 0.20, R@10 1.00, RR 0.50)
- `search-20` expected ['salmon-bowl', 'salmon-en-papillote'] → returned ['salmon-en-papillote', 'salmon-bowl', 'gnocchi-sage', 'pesto-pasta', 'lamb-kebab', 'shrimp-scampi', 'avocado-toast', 'tabbouleh', 'buddha-bowl', 'quinoa-bowl'] (P@5 0.40, R@10 1.00, RR 1.00)

### recommend

- `rec-01` expected ['butter-chicken', 'chicken-stir-fry', 'thai-green-curry'] → returned ['chicken-stir-fry', 'ramen', 'salmon-bowl', 'bbq-chicken-wrap', 'tofu-stir-fry', 'thai-green-curry', 'chicken-noodle-soup', 'cobb-salad', 'chicken-caesar', 'sushi-bowl'] (P@5 0.20, R@10 0.67, RR 1.00)
- `rec-02` expected ['caprese-salad', 'margherita-pizza', 'tomato-pasta', 'veggie-lasagna'] → returned ['tomato-pasta', 'margherita-pizza', 'caprese-salad', 'tomato-soup', 'pesto-pasta', 'veggie-lasagna', 'quinoa-bowl', 'greek-salad', 'ratatouille', 'tabbouleh'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-03` expected ['buddha-bowl', 'chickpea-curry', 'falafel-wrap', 'quinoa-bowl'] → returned ['chickpea-curry', 'ratatouille', 'tomato-soup', 'veggie-lasagna', 'falafel-wrap', 'stuffed-peppers', 'buddha-bowl', 'veggie-chili', 'ceviche', 'veggie-burger'] (P@5 0.40, R@10 0.75, RR 1.00)
- `rec-04` expected ['shakshuka', 'spinach-feta-quiche', 'veggie-omelette'] → returned ['veggie-omelette', 'shakshuka', 'spinach-feta-quiche', 'huevos-rancheros', 'veggie-lasagna', 'mac-and-cheese', 'french-toast', 'chocolate-oatmeal', 'pancakes', 'smoothie-bowl'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-05` expected ['egg-fried-rice', 'kimchi-fried-rice', 'ramen'] → returned ['egg-fried-rice', 'kimchi-fried-rice', 'ramen', 'chicken-stir-fry', 'veggie-sushi-roll', 'sushi-bowl', 'salmon-bowl', 'miso-soup', 'tofu-stir-fry', 'egg-salad-sandwich'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-06` expected ['salmon-bowl', 'sushi-bowl', 'veggie-sushi-roll'] → returned ['salmon-bowl', 'sushi-bowl', 'veggie-sushi-roll', 'salmon-en-papillote', 'egg-fried-rice', 'kimchi-fried-rice', 'chicken-stir-fry', 'tofu-stir-fry', 'pad-thai', 'ceviche'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-07` expected ['veggie-burger', 'veggie-chili'] → returned ['veggie-chili', 'huevos-rancheros', 'veggie-burger', 'lentil-soup', 'falafel-wrap', 'ratatouille', 'tabbouleh', 'chickpea-curry', 'buddha-bowl', 'minestrone'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-08` expected ['dal-tadka', 'lentil-soup'] → returned ['lentil-soup', 'dal-tadka', 'veggie-burger', 'veggie-chili', 'falafel-wrap', 'chickpea-curry', 'minestrone', 'roasted-veg', 'tabbouleh', 'quinoa-bowl'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-09` expected ['ceviche', 'shrimp-scampi'] → returned ['shrimp-scampi', 'gnocchi-sage', 'ceviche', 'chicken-caesar', 'pad-thai', 'salmon-en-papillote', 'butter-chicken', 'mushroom-risotto', 'pesto-pasta', 'lamb-kebab'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-10` expected ['banana-bread', 'chocolate-oatmeal', 'pancakes', 'smoothie-bowl'] → returned ['chocolate-oatmeal', 'smoothie-bowl', 'chia-pudding', 'french-toast', 'pancakes', 'spinach-feta-quiche', 'banana-bread', 'veggie-burger', 'avocado-toast', 'veggie-omelette'] (P@5 0.60, R@10 1.00, RR 1.00)

### similar

- `sim-01` expected ['caprese-salad', 'margherita-pizza', 'pesto-pasta', 'veggie-lasagna'] → returned ['caprese-salad', 'pesto-pasta', 'tomato-soup', 'margherita-pizza', 'carbonara'] (P@5 0.60, R@10 0.75, RR 1.00)
- `sim-02` expected ['egg-fried-rice', 'thai-green-curry', 'tofu-stir-fry'] → returned ['tofu-stir-fry', 'egg-fried-rice', 'kimchi-fried-rice', 'salmon-bowl', 'korean-bibimbap'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-03` expected ['caprese-salad', 'quinoa-bowl', 'tabbouleh'] → returned ['quinoa-bowl', 'caprese-salad', 'bbq-chicken-wrap', 'shakshuka', 'spinach-feta-quiche'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-04` expected ['fish-tacos', 'huevos-rancheros', 'veggie-chili'] → returned ['huevos-rancheros', 'veggie-burger', 'cobb-salad', 'stuffed-peppers', 'beef-bourguignon'] (P@5 0.20, R@10 0.33, RR 1.00)
- `sim-05` expected ['beef-pho', 'chicken-noodle-soup', 'miso-soup'] → returned ['miso-soup', 'egg-fried-rice', 'chicken-stir-fry', 'kimchi-fried-rice', 'salmon-bowl'] (P@5 0.20, R@10 0.33, RR 1.00)
- `sim-06` expected ['banana-bread', 'chocolate-oatmeal', 'french-toast'] → returned ['french-toast', 'banana-bread', 'mac-and-cheese', 'chocolate-oatmeal', 'chickpea-curry'] (P@5 0.60, R@10 1.00, RR 1.00)
- `sim-07` expected ['salmon-en-papillote', 'sushi-bowl', 'veggie-sushi-roll'] → returned ['egg-fried-rice', 'sushi-bowl', 'chicken-stir-fry', 'tofu-stir-fry', 'veggie-sushi-roll'] (P@5 0.40, R@10 0.67, RR 0.50)
- `sim-08` expected ['butter-chicken', 'dal-tadka', 'thai-green-curry'] → returned ['dal-tadka', 'thai-green-curry', 'butter-chicken', 'stuffed-peppers', 'tomato-soup'] (P@5 0.60, R@10 1.00, RR 1.00)
- `sim-09` expected ['huevos-rancheros', 'shakshuka', 'spinach-feta-quiche'] → returned ['mushroom-risotto', 'shakshuka', 'spinach-feta-quiche', 'korean-bibimbap', 'cobb-salad'] (P@5 0.40, R@10 0.67, RR 0.50)
- `sim-10` expected ['carbonara', 'gnocchi-sage', 'veggie-lasagna'] → returned ['tuna-melt', 'bbq-chicken-wrap', 'pancakes', 'spinach-feta-quiche', 'banana-bread'] (P@5 0.00, R@10 0.00, RR 0.00)
