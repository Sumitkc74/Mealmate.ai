# MealMate AI Evaluation Report

## Methodology

- Corpus: the bundled `data/recipes.json` (64 recipes), loaded exactly as the service loads it at startup.
- Dataset: `eval/datasets/ai_eval_dataset.json` — hand-labeled cases for semantic search (natural-language queries, top 10), hybrid recommendation (pantry ingredients + dietary preferences, top 10), and TF-IDF similar-recipe retrieval (seed recipe, top 5). A recipe is labeled relevant when it matches the intent of the case, not merely a keyword.
- Metrics are macro-averaged over cases: precision@5, precision@10, recall@10, MRR (mean reciprocal rank of the first relevant result), hit@5 (share of cases with a relevant result in the top 5), and median / p95 wall-clock latency per call, measured in-process after one untimed warm-up call per task (lazy-init cost excluded).
- Rankings are deterministic (fixed corpus, no sampling); only latency varies between runs and machines.

## Results

| Task | Cases | P@5 | P@10 | Recall@10 | MRR | Hit@5 | Median ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| search | 30 | 0.3800 | 0.2200 | 0.9139 | 0.8831 | 0.9667 | 2.0150 | 8.4760 |
| recommend | 15 | 0.4267 | 0.2533 | 0.9389 | 1.0000 | 1.0000 | 2.8890 | 18.0220 |
| similar | 15 | 0.4133 | 0.2067 | 0.6667 | 0.8667 | 0.9333 | 0.7660 | 0.9830 |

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
- `search-21` expected ['chicken-noodle-soup', 'minestrone', 'pumpkin-soup', 'tomato-soup'] → returned ['tomato-soup', 'pumpkin-soup', 'lentil-soup', 'miso-soup', 'chicken-noodle-soup', 'minestrone', 'ramen', 'beef-pho'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-22` expected ['buddha-bowl', 'quinoa-bowl', 'veggie-sushi-roll'] → returned ['buddha-bowl', 'veggie-sushi-roll', 'falafel-wrap', 'tabbouleh', 'sushi-bowl', 'quinoa-bowl', 'salmon-bowl', 'smoothie-bowl', 'veggie-burger', 'avocado-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-23` expected ['huevos-rancheros', 'veggie-chili'] → returned ['veggie-chili', 'huevos-rancheros', 'beef-tacos', 'fish-tacos', 'ceviche', 'sushi-bowl', 'margherita-pizza', 'gnocchi-sage', 'tomato-pasta', 'dal-tadka'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-24` expected ['miso-soup', 'tofu-stir-fry'] → returned ['tofu-stir-fry', 'miso-soup', 'salmon-bowl', 'lentil-soup', 'tomato-soup', 'mushroom-risotto', 'pumpkin-soup', 'minestrone', 'chicken-stir-fry', 'veggie-lasagna'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-25` expected ['falafel-wrap', 'quinoa-bowl', 'tabbouleh'] → returned ['tabbouleh', 'falafel-wrap', 'shakshuka', 'lamb-kebab', 'chickpea-curry'] (P@5 0.40, R@10 0.67, RR 1.00)
- `search-26` expected ['ceviche', 'fish-tacos'] → returned ['ceviche', 'thai-papaya-salad', 'fish-tacos', 'pad-thai', 'beef-pho', 'egg-salad-sandwich', 'caprese-salad', 'tuna-melt', 'veggie-sushi-roll', 'falafel-wrap'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-27` expected ['egg-salad-sandwich', 'tuna-melt'] → returned ['tuna-melt', 'sushi-bowl', 'egg-salad-sandwich', 'cobb-salad', 'egg-fried-rice', 'carbonara', 'french-toast', 'kimchi-fried-rice', 'korean-bibimbap', 'pancakes'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-28` expected ['banana-bread', 'french-toast', 'pancakes'] → returned ['buddha-bowl', 'roasted-veg', 'french-toast', 'pancakes', 'banana-bread', 'avocado-toast', 'veggie-omelette', 'chocolate-oatmeal', 'chia-pudding', 'shakshuka'] (P@5 0.60, R@10 1.00, RR 0.33)
- `search-29` expected ['beef-bourguignon', 'ratatouille', 'salmon-en-papillote', 'spinach-feta-quiche'] → returned ['ratatouille', 'beef-bourguignon', 'salmon-en-papillote', 'spinach-feta-quiche', 'french-toast'] (P@5 0.80, R@10 1.00, RR 1.00)
- `search-30` expected ['caprese-salad', 'chicken-caesar', 'cobb-salad', 'greek-salad'] → returned ['caprese-salad', 'cobb-salad', 'greek-salad', 'thai-papaya-salad', 'ceviche', 'veggie-omelette', 'salmon-en-papillote', 'egg-salad-sandwich', 'tabbouleh', 'chicken-caesar'] (P@5 0.60, R@10 1.00, RR 1.00)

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
- `rec-11` expected ['beef-pho', 'korean-bibimbap'] → returned ['beef-pho', 'ramen', 'pad-thai', 'thai-green-curry', 'chicken-noodle-soup', 'chicken-stir-fry', 'salmon-bowl', 'tofu-stir-fry', 'korean-bibimbap', 'beef-bourguignon'] (P@5 0.20, R@10 1.00, RR 1.00)
- `rec-12` expected ['buddha-bowl', 'tofu-stir-fry', 'veggie-sushi-roll'] → returned ['tofu-stir-fry', 'roasted-veg', 'ratatouille', 'veggie-chili', 'stuffed-peppers', 'miso-soup', 'chickpea-curry', 'shakshuka', 'veggie-sushi-roll', 'chicken-stir-fry'] (P@5 0.20, R@10 0.67, RR 1.00)
- `rec-13` expected ['pumpkin-soup', 'roasted-veg'] → returned ['roasted-veg', 'buddha-bowl', 'pumpkin-soup', 'ratatouille', 'chickpea-curry', 'veggie-chili', 'tomato-soup', 'veggie-burger', 'lentil-soup', 'falafel-wrap'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-14` expected ['butter-chicken', 'lamb-kebab'] → returned ['lamb-kebab', 'butter-chicken', 'tomato-pasta', 'dal-tadka', 'stuffed-peppers', 'shakshuka', 'carbonara', 'cobb-salad', 'beef-tacos', 'huevos-rancheros'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-15` expected ['pesto-pasta', 'tomato-pasta'] → returned ['pesto-pasta', 'tomato-pasta', 'gnocchi-sage', 'caprese-salad', 'egg-salad-sandwich', 'egg-fried-rice', 'chocolate-oatmeal', 'smoothie-bowl', 'kimchi-fried-rice', 'minestrone'] (P@5 0.40, R@10 1.00, RR 1.00)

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
- `sim-11` expected ['caprese-salad', 'margherita-pizza', 'tomato-pasta', 'veggie-lasagna'] → returned ['tomato-pasta', 'gnocchi-sage', 'margherita-pizza', 'caprese-salad', 'ratatouille'] (P@5 0.60, R@10 0.75, RR 1.00)
- `sim-12` expected ['chicken-stir-fry', 'egg-fried-rice', 'thai-green-curry'] → returned ['chicken-stir-fry', 'roasted-veg', 'egg-fried-rice', 'kimchi-fried-rice', 'salmon-bowl'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-13` expected ['chicken-noodle-soup', 'lentil-soup', 'minestrone', 'tomato-soup'] → returned ['tomato-soup', 'minestrone', 'lentil-soup', 'mushroom-risotto', 'chicken-noodle-soup'] (P@5 0.80, R@10 1.00, RR 1.00)
- `sim-14` expected ['butter-chicken', 'falafel-wrap'] → returned ['falafel-wrap', 'shakshuka', 'tabbouleh', 'veggie-burger', 'veggie-chili'] (P@5 0.20, R@10 0.50, RR 1.00)
- `sim-15` expected ['bbq-chicken-wrap', 'egg-salad-sandwich'] → returned ['egg-salad-sandwich', 'mac-and-cheese', 'bbq-chicken-wrap', 'sushi-bowl', 'cobb-salad'] (P@5 0.40, R@10 1.00, RR 1.00)
