# MealMate AI Evaluation Report

## Methodology

- Corpus: the bundled `data/recipes.json` (64 recipes), loaded exactly as the service loads it at startup.
- Dataset: `eval/datasets/ai_eval_dataset.json` — hand-labeled cases for semantic search (natural-language queries, top 10), hybrid recommendation (pantry ingredients + dietary preferences, top 10), and TF-IDF similar-recipe retrieval (seed recipe, top 5). A recipe is labeled relevant when it matches the intent of the case, not merely a keyword.
- Metrics are macro-averaged over cases: precision@5, precision@10, recall@10, MRR (mean reciprocal rank of the first relevant result), hit@5 (share of cases with a relevant result in the top 5), and median / p95 wall-clock latency per call, measured in-process after one untimed warm-up call per task (lazy-init cost excluded).
- Rankings are deterministic (fixed corpus, no sampling); only latency varies between runs and machines.

## Results

| Task | Cases | P@5 | P@10 | Recall@10 | MRR | Hit@5 | Median ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| search | 50 | 0.3800 | 0.2220 | 0.8783 | 0.8833 | 1.0000 | 2.7460 | 27.2720 |
| recommend | 30 | 0.3867 | 0.2133 | 0.8972 | 1.0000 | 1.0000 | 179.6030 | 390.3280 |
| similar | 30 | 0.4200 | 0.2100 | 0.7222 | 0.8667 | 0.9333 | 0.8800 | 1.0210 |

Note: precision@10 for similar is computed over a top-5 list, so its ceiling is 0.5; hit@5 and precision@5 are the meaningful similar-task numbers. Precision denominators are the cut-off k even when fewer results are returned.

## Baselines (same cases)

| Ranker | P@5 | Recall@10 | MRR | Hit@5 |
| --- | ---: | ---: | ---: | ---: |
| search_semantic | 0.3800 | 0.8783 | 0.8833 | 1.0000 |
| search_keyword | 0.3480 | 0.8633 | 0.8673 | 0.9200 |
| search_popularity_proxy | 0.0200 | 0.1117 | 0.0864 | 0.1000 |
| recommend_hybrid | 0.3867 | 0.8972 | 1.0000 | 1.0000 |
| recommend_tfidf | 0.3867 | 0.9139 | 1.0000 | 1.0000 |
| recommend_keyword | 0.3867 | 0.9389 | 1.0000 | 1.0000 |
| ambiguous_semantic | 0.4400 | 0.7500 | 0.8500 | 1.0000 |
| ambiguous_keyword | 0.2800 | 0.5750 | 0.5700 | 0.7000 |
| fallback_outage_search | 0.3480 | 0.8633 | 0.8673 | 0.9200 |

Ambiguous queries: 10 cases (broad intent, broader labels).
Popularity is a tag-frequency proxy - the corpus has no usage data.
Fallback outage = keyword ranking when the AI service is unavailable; compare with search_semantic for the quality cost of an outage.

## Safety

- Ingredient matching: 32 labeled pairs, false-positive rate 0.0000, false-negative rate 0.0000.
- Allergen violations: 0/202 returned results across 12 dietary cases; hard filter, expected 0.
- Dietary tag violations (vegan/vegetarian in recommend top-10): 1/49 (rate 0.0204).
- Latency/cost: median/p95 ms are in the Results table; search/recommend/similar make 0 LLM calls, marginal API cost $0/call. LLM features are not covered or estimated here.

## Limitations

- Small bundled corpus: 64 recipes, far smaller and cleaner than the live recipe library, so absolute numbers do not transfer to production.
- Author-labeled ground truth: one labeler, 1-4 relevant recipes per case; other defensible relevant recipes are unlabeled and count against precision. Treat the numbers as a regression signal between changes, not as an absolute quality claim.
- No real user interaction data: relevance is judged from recipe contents, not from clicks, saves, or cooking outcomes.
- Latency is in-process on the machine that generated the report and excludes HTTP, auth, and database time.

## Per-case detail

### search

- `search-01` expected ['beef-pho', 'ramen'] → returned ['chicken-noodle-soup', 'ramen', 'minestrone', 'sushi-bowl', 'tomato-soup', 'pumpkin-soup', 'miso-soup', 'chickpea-curry', 'lentil-soup', 'pesto-pasta'] (P@5 0.20, R@10 0.50, RR 0.50)
- `search-02` expected ['carbonara', 'gnocchi-sage', 'mac-and-cheese'] → returned ['pesto-pasta', 'tomato-pasta', 'minestrone', 'carbonara', 'tomato-soup', 'pumpkin-soup', 'butter-chicken', 'margherita-pizza', 'gnocchi-sage', 'caprese-salad'] (P@5 0.20, R@10 0.67, RR 0.25)
- `search-03` expected ['chickpea-curry'] → returned ['chickpea-curry', 'thai-green-curry', 'chia-pudding', 'chocolate-oatmeal', 'french-toast', 'mac-and-cheese', 'pancakes', 'spinach-feta-quiche'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-04` expected ['greek-salad', 'quinoa-bowl', 'tabbouleh'] → returned ['quinoa-bowl', 'greek-salad', 'lentil-soup', 'roasted-veg', 'egg-salad-sandwich', 'caprese-salad', 'tabbouleh', 'cobb-salad', 'thai-papaya-salad', 'chicken-caesar'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-05` expected ['bbq-chicken-wrap', 'butter-chicken', 'chicken-stir-fry', 'thai-green-curry'] → returned ['butter-chicken', 'chicken-stir-fry', 'chicken-noodle-soup', 'bbq-chicken-wrap', 'chicken-caesar', 'cobb-salad', 'thai-green-curry', 'carbonara', 'stuffed-peppers', 'beef-bourguignon'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-06` expected ['banana-bread', 'chocolate-oatmeal', 'smoothie-bowl'] → returned ['chocolate-oatmeal', 'smoothie-bowl', 'banana-bread', 'buddha-bowl', 'roasted-veg', 'avocado-toast', 'veggie-omelette', 'french-toast', 'chia-pudding', 'shakshuka'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-07` expected ['salmon-bowl', 'sushi-bowl'] → returned ['sushi-bowl', 'veggie-sushi-roll', 'salmon-bowl', 'pad-thai', 'egg-fried-rice', 'kimchi-fried-rice', 'beef-pho', 'thai-green-curry', 'fish-tacos', 'thai-papaya-salad'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-08` expected ['minestrone', 'tomato-soup'] → returned ['tomato-soup', 'lentil-soup', 'pumpkin-soup', 'chicken-noodle-soup', 'minestrone', 'miso-soup', 'veggie-lasagna', 'butter-chicken', 'veggie-chili', 'tomato-pasta'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-09` expected ['beef-tacos', 'fish-tacos'] → returned ['beef-tacos', 'fish-tacos', 'ceviche', 'huevos-rancheros', 'veggie-chili'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-10` expected ['huevos-rancheros', 'shakshuka', 'spinach-feta-quiche', 'veggie-omelette'] → returned ['french-toast', 'pancakes', 'spinach-feta-quiche', 'egg-salad-sandwich', 'egg-fried-rice', 'carbonara', 'cobb-salad', 'kimchi-fried-rice', 'korean-bibimbap', 'chicken-noodle-soup'] (P@5 0.20, R@10 0.25, RR 0.33)
- `search-11` expected ['dal-tadka', 'lentil-soup'] → returned ['dal-tadka', 'chickpea-curry', 'butter-chicken', 'lentil-soup'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-12` expected ['pad-thai', 'shrimp-scampi'] → returned ['shrimp-scampi', 'ceviche', 'ramen', 'pad-thai', 'chicken-noodle-soup', 'pesto-pasta', 'minestrone', 'veggie-lasagna', 'tomato-pasta', 'tomato-soup'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-13` expected ['falafel-wrap', 'veggie-burger'] → returned ['veggie-burger', 'pad-thai', 'beef-pho'] (P@5 0.20, R@10 0.50, RR 1.00)
- `search-14` expected ['chicken-caesar', 'cobb-salad'] → returned ['thai-green-curry', 'chicken-caesar', 'thai-papaya-salad', 'butter-chicken', 'cobb-salad', 'chicken-noodle-soup', 'chicken-stir-fry', 'bbq-chicken-wrap', 'egg-salad-sandwich', 'caprese-salad'] (P@5 0.40, R@10 1.00, RR 0.50)
- `search-15` expected ['mushroom-risotto'] → returned ['mushroom-risotto', 'korean-bibimbap', 'egg-fried-rice', 'kimchi-fried-rice', 'veggie-omelette', 'beef-bourguignon', 'margherita-pizza', 'tomato-pasta', 'carbonara', 'gnocchi-sage'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-16` expected ['kimchi-fried-rice', 'korean-bibimbap'] → returned ['kimchi-fried-rice', 'korean-bibimbap', 'sushi-bowl', 'egg-fried-rice', 'chickpea-curry', 'thai-green-curry', 'veggie-sushi-roll', 'chicken-stir-fry', 'dal-tadka', 'avocado-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-17` expected ['avocado-toast'] → returned ['avocado-toast', 'french-toast', 'huevos-rancheros', 'ceviche', 'veggie-sushi-roll', 'cobb-salad', 'sushi-bowl', 'buddha-bowl', 'salmon-bowl', 'veggie-omelette'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-18` expected ['buddha-bowl', 'falafel-wrap', 'quinoa-bowl'] → returned ['falafel-wrap', 'bbq-chicken-wrap', 'chickpea-curry', 'egg-salad-sandwich', 'caprese-salad', 'tuna-melt', 'ceviche', 'veggie-sushi-roll', 'tabbouleh', 'cobb-salad'] (P@5 0.20, R@10 0.33, RR 1.00)
- `search-19` expected ['mac-and-cheese', 'veggie-lasagna'] → returned ['pesto-pasta', 'tomato-pasta', 'minestrone', 'mac-and-cheese', 'chicken-noodle-soup', 'tomato-soup', 'carbonara', 'lentil-soup', 'pumpkin-soup', 'veggie-lasagna'] (P@5 0.20, R@10 1.00, RR 0.25)
- `search-20` expected ['salmon-bowl', 'salmon-en-papillote'] → returned ['salmon-en-papillote', 'salmon-bowl', 'tabbouleh', 'buddha-bowl', 'lentil-soup', 'quinoa-bowl', 'cobb-salad', 'caprese-salad', 'gnocchi-sage', 'chicken-caesar'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-21` expected ['chicken-noodle-soup', 'minestrone', 'pumpkin-soup', 'tomato-soup'] → returned ['lentil-soup', 'tomato-soup', 'pumpkin-soup', 'chicken-noodle-soup', 'miso-soup', 'minestrone', 'ramen', 'beef-pho'] (P@5 0.60, R@10 1.00, RR 0.50)
- `search-22` expected ['buddha-bowl', 'quinoa-bowl', 'veggie-sushi-roll'] → returned ['buddha-bowl', 'veggie-sushi-roll', 'falafel-wrap', 'tabbouleh', 'sushi-bowl', 'quinoa-bowl', 'salmon-bowl', 'smoothie-bowl', 'veggie-burger', 'avocado-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-23` expected ['huevos-rancheros', 'veggie-chili'] → returned ['veggie-chili', 'fish-tacos', 'ceviche', 'huevos-rancheros', 'beef-tacos', 'sushi-bowl', 'chickpea-curry', 'thai-green-curry', 'shrimp-scampi', 'avocado-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-24` expected ['miso-soup', 'tofu-stir-fry'] → returned ['tofu-stir-fry', 'miso-soup', 'lentil-soup', 'tomato-soup', 'mushroom-risotto', 'pumpkin-soup', 'salmon-bowl', 'minestrone', 'chicken-stir-fry', 'veggie-lasagna'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-25` expected ['falafel-wrap', 'quinoa-bowl', 'tabbouleh'] → returned ['tabbouleh', 'falafel-wrap', 'shakshuka', 'lamb-kebab', 'chickpea-curry'] (P@5 0.40, R@10 0.67, RR 1.00)
- `search-26` expected ['ceviche', 'fish-tacos'] → returned ['ceviche', 'thai-papaya-salad', 'fish-tacos', 'pad-thai', 'beef-pho', 'egg-salad-sandwich', 'caprese-salad', 'tuna-melt', 'veggie-sushi-roll', 'falafel-wrap'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-27` expected ['egg-salad-sandwich', 'tuna-melt'] → returned ['tuna-melt', 'sushi-bowl', 'egg-salad-sandwich', 'cobb-salad', 'egg-fried-rice', 'carbonara', 'french-toast', 'kimchi-fried-rice', 'korean-bibimbap', 'pancakes'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-28` expected ['banana-bread', 'french-toast', 'pancakes'] → returned ['buddha-bowl', 'roasted-veg', 'french-toast', 'pancakes', 'banana-bread', 'avocado-toast', 'veggie-omelette', 'chocolate-oatmeal', 'chia-pudding', 'shakshuka'] (P@5 0.60, R@10 1.00, RR 0.33)
- `search-29` expected ['beef-bourguignon', 'ratatouille', 'salmon-en-papillote', 'spinach-feta-quiche'] → returned ['ratatouille', 'beef-bourguignon', 'salmon-en-papillote', 'spinach-feta-quiche', 'french-toast'] (P@5 0.80, R@10 1.00, RR 1.00)
- `search-30` expected ['caprese-salad', 'chicken-caesar', 'cobb-salad', 'greek-salad'] → returned ['caprese-salad', 'cobb-salad', 'greek-salad', 'thai-papaya-salad', 'ceviche', 'veggie-omelette', 'salmon-en-papillote', 'egg-salad-sandwich', 'tabbouleh', 'chicken-caesar'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-31` expected ['chickpea-curry', 'thai-green-curry'] → returned ['thai-green-curry', 'chickpea-curry', 'thai-papaya-salad', 'pad-thai'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-32` expected ['lamb-kebab'] → returned ['lamb-kebab', 'smoothie-bowl', 'fish-tacos', 'butter-chicken'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-33` expected ['pumpkin-soup'] → returned ['pumpkin-soup', 'tomato-soup', 'minestrone', 'miso-soup', 'chicken-noodle-soup', 'lentil-soup'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-34` expected ['sushi-bowl', 'tuna-melt'] → returned ['tuna-melt', 'sushi-bowl', 'egg-salad-sandwich'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-35` expected ['veggie-burger', 'veggie-chili'] → returned ['veggie-chili', 'pad-thai', 'beef-pho', 'tomato-soup', 'lentil-soup', 'fish-tacos', 'shrimp-scampi', 'avocado-toast', 'ceviche', 'pumpkin-soup'] (P@5 0.20, R@10 0.50, RR 1.00)
- `search-36` expected ['greek-salad', 'quinoa-bowl', 'tabbouleh'] → returned ['quinoa-bowl', 'greek-salad', 'buddha-bowl', 'spinach-feta-quiche', 'shakshuka', 'egg-salad-sandwich', 'caprese-salad', 'tabbouleh', 'cobb-salad', 'thai-papaya-salad'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-37` expected ['pesto-pasta'] → returned ['pesto-pasta', 'tomato-pasta', 'minestrone', 'carbonara'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-38` expected ['ceviche', 'fish-tacos'] → returned ['ceviche', 'pad-thai', 'shrimp-scampi', 'fish-tacos', 'thai-papaya-salad', 'beef-pho'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-39` expected ['banana-bread', 'chocolate-oatmeal'] → returned ['banana-bread', 'chocolate-oatmeal', 'smoothie-bowl', 'egg-salad-sandwich', 'avocado-toast', 'tuna-melt', 'french-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-40` expected ['stuffed-peppers'] → returned ['stuffed-peppers', 'carbonara', 'ratatouille', 'veggie-omelette', 'shakshuka', 'roasted-veg', 'tofu-stir-fry', 'veggie-chili'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-41` expected ['chicken-noodle-soup', 'lentil-soup', 'minestrone', 'tomato-soup'] → returned ['lentil-soup', 'tomato-soup', 'pumpkin-soup', 'chicken-noodle-soup', 'miso-soup', 'minestrone', 'veggie-lasagna', 'mac-and-cheese', 'beef-bourguignon', 'butter-chicken'] (P@5 0.60, R@10 1.00, RR 1.00)
- `search-42` expected ['caprese-salad', 'greek-salad', 'quinoa-bowl', 'tabbouleh'] → returned ['egg-salad-sandwich', 'caprese-salad', 'tuna-melt', 'ceviche', 'veggie-sushi-roll', 'tabbouleh', 'falafel-wrap', 'cobb-salad', 'sushi-bowl', 'buddha-bowl'] (P@5 0.20, R@10 0.50, RR 0.50)
- `search-43` expected ['beef-bourguignon', 'mac-and-cheese', 'tomato-soup', 'veggie-chili'] → returned ['tomato-soup', 'pumpkin-soup', 'lentil-soup', 'chicken-noodle-soup', 'veggie-lasagna', 'mac-and-cheese', 'beef-bourguignon', 'butter-chicken', 'veggie-chili', 'miso-soup'] (P@5 0.20, R@10 1.00, RR 1.00)
- `search-44` expected ['kimchi-fried-rice', 'sushi-bowl', 'thai-green-curry', 'veggie-chili'] → returned ['sushi-bowl', 'chickpea-curry', 'thai-green-curry', 'avocado-toast', 'veggie-chili', 'ceviche', 'fish-tacos', 'shrimp-scampi', 'thai-papaya-salad'] (P@5 0.60, R@10 0.75, RR 1.00)
- `search-45` expected ['egg-fried-rice', 'kimchi-fried-rice', 'korean-bibimbap', 'mushroom-risotto'] → returned ['egg-fried-rice', 'kimchi-fried-rice', 'veggie-sushi-roll', 'chicken-stir-fry', 'stuffed-peppers', 'dal-tadka', 'sushi-bowl', 'korean-bibimbap', 'mushroom-risotto', 'salmon-bowl'] (P@5 0.40, R@10 1.00, RR 1.00)
- `search-46` expected ['caprese-salad', 'cobb-salad', 'greek-salad', 'tabbouleh'] → returned ['egg-salad-sandwich', 'caprese-salad', 'tabbouleh', 'cobb-salad', 'greek-salad', 'thai-papaya-salad', 'chicken-caesar'] (P@5 0.80, R@10 1.00, RR 0.50)
- `search-47` expected ['butter-chicken', 'chickpea-curry', 'dal-tadka', 'thai-green-curry'] → returned ['chickpea-curry', 'thai-green-curry'] (P@5 0.40, R@10 0.50, RR 1.00)
- `search-48` expected ['buddha-bowl', 'quinoa-bowl', 'salmon-en-papillote', 'tofu-stir-fry'] → returned ['salmon-en-papillote', 'lentil-soup', 'caprese-salad', 'cobb-salad', 'greek-salad', 'thai-papaya-salad', 'veggie-omelette', 'minestrone', 'ceviche', 'tabbouleh'] (P@5 0.20, R@10 0.25, RR 1.00)
- `search-49` expected ['bbq-chicken-wrap', 'caprese-salad', 'egg-salad-sandwich', 'tuna-melt'] → returned ['egg-salad-sandwich', 'caprese-salad', 'tuna-melt', 'bbq-chicken-wrap', 'tomato-pasta', 'gnocchi-sage', 'avocado-toast', 'miso-soup', 'chicken-stir-fry', 'egg-fried-rice'] (P@5 0.80, R@10 1.00, RR 1.00)
- `search-50` expected ['egg-fried-rice', 'shakshuka', 'spinach-feta-quiche', 'veggie-omelette'] → returned ['egg-salad-sandwich', 'egg-fried-rice', 'carbonara', 'french-toast', 'cobb-salad', 'kimchi-fried-rice', 'korean-bibimbap', 'pancakes', 'chicken-noodle-soup', 'spinach-feta-quiche'] (P@5 0.20, R@10 0.50, RR 0.50)

### recommend

- `rec-01` expected ['butter-chicken', 'chicken-stir-fry', 'thai-green-curry'] → returned ['chicken-stir-fry', 'ramen', 'salmon-bowl', 'bbq-chicken-wrap', 'tofu-stir-fry', 'thai-green-curry', 'chicken-noodle-soup', 'cobb-salad', 'chicken-caesar', 'sushi-bowl'] (P@5 0.20, R@10 0.67, RR 1.00)
- `rec-02` expected ['caprese-salad', 'margherita-pizza', 'tomato-pasta', 'veggie-lasagna'] → returned ['tomato-pasta', 'margherita-pizza', 'caprese-salad', 'tomato-soup', 'pesto-pasta', 'veggie-lasagna', 'quinoa-bowl', 'greek-salad', 'ratatouille', 'tabbouleh'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-03` expected ['buddha-bowl', 'chickpea-curry', 'falafel-wrap', 'quinoa-bowl'] → returned ['chickpea-curry', 'ratatouille', 'falafel-wrap', 'buddha-bowl', 'veggie-chili', 'veggie-burger', 'lentil-soup', 'minestrone', 'roasted-veg', 'tabbouleh'] (P@5 0.60, R@10 0.75, RR 1.00)
- `rec-04` expected ['shakshuka', 'spinach-feta-quiche', 'veggie-omelette'] → returned ['veggie-omelette', 'shakshuka', 'spinach-feta-quiche', 'huevos-rancheros', 'veggie-lasagna', 'mac-and-cheese', 'french-toast', 'chocolate-oatmeal', 'pancakes', 'smoothie-bowl'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-05` expected ['egg-fried-rice', 'kimchi-fried-rice', 'ramen'] → returned ['egg-fried-rice', 'kimchi-fried-rice', 'ramen', 'chicken-stir-fry', 'veggie-sushi-roll', 'sushi-bowl', 'salmon-bowl', 'miso-soup', 'tofu-stir-fry', 'egg-salad-sandwich'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-06` expected ['salmon-bowl', 'sushi-bowl', 'veggie-sushi-roll'] → returned ['salmon-bowl', 'sushi-bowl', 'veggie-sushi-roll', 'salmon-en-papillote', 'egg-fried-rice', 'kimchi-fried-rice', 'tofu-stir-fry', 'pad-thai', 'ceviche', 'tuna-melt'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-07` expected ['veggie-burger', 'veggie-chili'] → returned ['veggie-chili', 'veggie-burger', 'lentil-soup', 'falafel-wrap', 'ratatouille', 'tabbouleh', 'chickpea-curry', 'buddha-bowl', 'minestrone', 'avocado-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-08` expected ['dal-tadka', 'lentil-soup'] → returned ['lentil-soup', 'dal-tadka', 'veggie-burger', 'veggie-chili', 'falafel-wrap', 'chickpea-curry', 'minestrone', 'roasted-veg', 'tabbouleh', 'quinoa-bowl'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-09` expected ['ceviche', 'shrimp-scampi'] → returned ['shrimp-scampi', 'gnocchi-sage', 'ceviche', 'pad-thai', 'salmon-en-papillote', 'mushroom-risotto', 'pesto-pasta', 'tuna-melt', 'sushi-bowl', 'salmon-bowl'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-10` expected ['banana-bread', 'chocolate-oatmeal', 'pancakes', 'smoothie-bowl'] → returned ['chocolate-oatmeal', 'smoothie-bowl', 'chia-pudding', 'french-toast', 'pancakes', 'spinach-feta-quiche', 'banana-bread', 'veggie-burger', 'avocado-toast', 'veggie-omelette'] (P@5 0.60, R@10 1.00, RR 1.00)
- `rec-11` expected ['beef-pho', 'korean-bibimbap'] → returned ['beef-pho', 'ramen', 'pad-thai', 'thai-green-curry', 'chicken-noodle-soup', 'chicken-stir-fry', 'salmon-bowl', 'tofu-stir-fry', 'korean-bibimbap', 'beef-bourguignon'] (P@5 0.20, R@10 1.00, RR 1.00)
- `rec-12` expected ['buddha-bowl', 'tofu-stir-fry', 'veggie-sushi-roll'] → returned ['tofu-stir-fry', 'roasted-veg', 'ratatouille', 'veggie-chili', 'miso-soup', 'chickpea-curry', 'veggie-sushi-roll', 'buddha-bowl', 'avocado-toast', 'falafel-wrap'] (P@5 0.20, R@10 1.00, RR 1.00)
- `rec-13` expected ['pumpkin-soup', 'roasted-veg'] → returned ['roasted-veg', 'buddha-bowl', 'ratatouille', 'chickpea-curry', 'veggie-chili', 'veggie-burger', 'lentil-soup', 'falafel-wrap', 'minestrone', 'tofu-stir-fry'] (P@5 0.20, R@10 0.50, RR 1.00)
- `rec-14` expected ['butter-chicken', 'lamb-kebab'] → returned ['lamb-kebab', 'butter-chicken', 'tomato-pasta', 'dal-tadka', 'stuffed-peppers', 'shakshuka', 'carbonara', 'cobb-salad', 'beef-tacos', 'huevos-rancheros'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-15` expected ['pesto-pasta', 'tomato-pasta'] → returned ['pesto-pasta', 'tomato-pasta', 'gnocchi-sage', 'caprese-salad', 'egg-salad-sandwich', 'egg-fried-rice', 'chocolate-oatmeal', 'smoothie-bowl', 'kimchi-fried-rice', 'minestrone'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-16` expected ['salmon-bowl', 'salmon-en-papillote'] → returned ['salmon-en-papillote', 'ceviche', 'salmon-bowl', 'caprese-salad', 'veggie-omelette', 'greek-salad', 'thai-papaya-salad', 'shrimp-scampi', 'tuna-melt', 'sushi-bowl'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-17` expected ['beef-tacos', 'huevos-rancheros'] → returned ['beef-tacos', 'huevos-rancheros', 'fish-tacos', 'stuffed-peppers', 'ceviche', 'veggie-chili', 'bbq-chicken-wrap', 'beef-bourguignon', 'beef-pho', 'falafel-wrap'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-18` expected ['pesto-pasta', 'tomato-pasta'] → returned ['pesto-pasta', 'tomato-pasta', 'minestrone', 'gnocchi-sage', 'margherita-pizza', 'mushroom-risotto', 'veggie-lasagna', 'tomato-soup', 'caprese-salad', 'pumpkin-soup'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-19` expected ['ceviche', 'fish-tacos'] → returned ['ceviche', 'fish-tacos', 'pad-thai', 'shrimp-scampi', 'sushi-bowl', 'salmon-bowl', 'huevos-rancheros', 'tuna-melt', 'salmon-en-papillote', 'avocado-toast'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-20` expected ['banana-bread', 'pancakes'] → returned ['banana-bread', 'french-toast', 'chocolate-oatmeal', 'mac-and-cheese', 'pancakes', 'smoothie-bowl', 'tomato-soup', 'margherita-pizza', 'egg-salad-sandwich', 'gnocchi-sage'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-21` expected ['stuffed-peppers', 'veggie-chili'] → returned ['stuffed-peppers', 'tofu-stir-fry', 'shakshuka', 'beef-tacos', 'carbonara', 'ratatouille', 'veggie-omelette', 'butter-chicken', 'chicken-stir-fry', 'sushi-bowl'] (P@5 0.20, R@10 0.50, RR 1.00)
- `rec-22` expected ['pumpkin-soup', 'tomato-soup'] → returned ['pumpkin-soup', 'tomato-soup', 'minestrone', 'spinach-feta-quiche', 'dal-tadka', 'miso-soup', 'lentil-soup', 'caprese-salad', 'gnocchi-sage', 'pesto-pasta'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-23` expected ['egg-salad-sandwich', 'tuna-melt'] → returned ['tuna-melt', 'sushi-bowl', 'mac-and-cheese', 'egg-salad-sandwich', 'ceviche', 'salmon-bowl', 'salmon-en-papillote', 'fish-tacos', 'shrimp-scampi', 'pad-thai'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-24` expected ['kimchi-fried-rice', 'korean-bibimbap'] → returned ['kimchi-fried-rice', 'korean-bibimbap', 'egg-fried-rice', 'egg-salad-sandwich', 'chicken-stir-fry', 'pad-thai', 'gnocchi-sage', 'avocado-toast', 'caprese-salad', 'tomato-pasta'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-25` expected ['buddha-bowl', 'quinoa-bowl'] → returned ['buddha-bowl', 'roasted-veg', 'falafel-wrap', 'avocado-toast', 'ratatouille', 'lentil-soup', 'miso-soup', 'veggie-sushi-roll', 'tabbouleh', 'chickpea-curry'] (P@5 0.20, R@10 0.50, RR 1.00)
- `rec-26` expected ['falafel-wrap', 'lamb-kebab'] → returned ['lamb-kebab', 'butter-chicken', 'shakshuka', 'beef-tacos', 'carbonara', 'veggie-omelette', 'chicken-stir-fry', 'cobb-salad', 'stuffed-peppers', 'sushi-bowl'] (P@5 0.20, R@10 0.50, RR 1.00)
- `rec-27` expected ['gnocchi-sage', 'mushroom-risotto'] → returned ['mushroom-risotto', 'veggie-omelette', 'gnocchi-sage', 'tomato-pasta', 'pesto-pasta', 'egg-fried-rice', 'kimchi-fried-rice', 'dal-tadka', 'tomato-soup', 'caprese-salad'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-28` expected ['butter-chicken', 'thai-green-curry'] → returned ['butter-chicken', 'tomato-soup', 'pumpkin-soup', 'chicken-noodle-soup', 'veggie-lasagna', 'mac-and-cheese', 'beef-bourguignon', 'veggie-chili', 'lamb-kebab', 'smoothie-bowl'] (P@5 0.20, R@10 0.50, RR 1.00)
- `rec-29` expected ['falafel-wrap', 'tabbouleh'] → returned ['tabbouleh', 'buddha-bowl', 'falafel-wrap', 'avocado-toast', 'miso-soup', 'ratatouille', 'veggie-sushi-roll', 'lentil-soup', 'roasted-veg', 'tofu-stir-fry'] (P@5 0.40, R@10 1.00, RR 1.00)
- `rec-30` expected ['egg-salad-sandwich', 'tuna-melt'] → returned ['egg-salad-sandwich', 'tuna-melt', 'avocado-toast', 'caprese-salad', 'bbq-chicken-wrap', 'egg-fried-rice', 'kimchi-fried-rice', 'cobb-salad', 'french-toast', 'tomato-pasta'] (P@5 0.40, R@10 1.00, RR 1.00)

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
- `sim-16` expected ['caprese-salad', 'margherita-pizza', 'tomato-pasta'] → returned ['tomato-pasta', 'gnocchi-sage', 'margherita-pizza', 'caprese-salad', 'ratatouille'] (P@5 0.60, R@10 1.00, RR 1.00)
- `sim-17` expected ['fish-tacos', 'shrimp-scampi', 'thai-papaya-salad'] → returned ['fish-tacos', 'sushi-bowl', 'huevos-rancheros', 'veggie-sushi-roll', 'thai-papaya-salad'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-18` expected ['chocolate-oatmeal', 'french-toast', 'pancakes'] → returned ['pancakes', 'french-toast', 'mac-and-cheese', 'egg-salad-sandwich', 'chocolate-oatmeal'] (P@5 0.60, R@10 1.00, RR 1.00)
- `sim-19` expected ['egg-fried-rice', 'korean-bibimbap'] → returned ['egg-fried-rice', 'korean-bibimbap', 'chicken-stir-fry', 'tofu-stir-fry', 'ramen'] (P@5 0.40, R@10 1.00, RR 1.00)
- `sim-20` expected ['falafel-wrap', 'quinoa-bowl', 'tabbouleh'] → returned ['quinoa-bowl', 'roasted-veg', 'falafel-wrap', 'avocado-toast', 'chickpea-curry'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-21` expected ['falafel-wrap', 'shakshuka', 'tabbouleh'] → returned ['falafel-wrap', 'shakshuka', 'tabbouleh', 'veggie-burger', 'veggie-chili'] (P@5 0.60, R@10 1.00, RR 1.00)
- `sim-22` expected ['gnocchi-sage', 'pesto-pasta', 'tomato-pasta'] → returned ['shrimp-scampi', 'minestrone', 'salmon-en-papillote', 'tomato-soup', 'pumpkin-soup'] (P@5 0.00, R@10 0.00, RR 0.00)
- `sim-23` expected ['chickpea-curry', 'dal-tadka', 'thai-green-curry'] → returned ['chicken-stir-fry', 'dal-tadka', 'chickpea-curry', 'pumpkin-soup', 'ramen'] (P@5 0.40, R@10 0.67, RR 0.50)
- `sim-24` expected ['falafel-wrap', 'greek-salad', 'quinoa-bowl'] → returned ['falafel-wrap', 'quinoa-bowl', 'lamb-kebab', 'chicken-caesar', 'shakshuka'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-25` expected ['egg-salad-sandwich', 'sushi-bowl'] → returned ['egg-salad-sandwich', 'mac-and-cheese', 'bbq-chicken-wrap', 'sushi-bowl', 'cobb-salad'] (P@5 0.40, R@10 1.00, RR 1.00)
- `sim-26` expected ['lentil-soup', 'minestrone', 'tomato-soup'] → returned ['tomato-soup', 'minestrone', 'lentil-soup', 'mushroom-risotto', 'chicken-noodle-soup'] (P@5 0.60, R@10 1.00, RR 1.00)
- `sim-27` expected ['beef-tacos', 'ratatouille', 'veggie-chili'] → returned ['ratatouille', 'shakshuka', 'veggie-chili', 'tofu-stir-fry', 'roasted-veg'] (P@5 0.40, R@10 0.67, RR 1.00)
- `sim-28` expected ['salmon-bowl', 'shrimp-scampi'] → returned ['shrimp-scampi', 'mushroom-risotto', 'ratatouille', 'salmon-bowl', 'roasted-veg'] (P@5 0.40, R@10 1.00, RR 1.00)
- `sim-29` expected ['beef-tacos', 'huevos-rancheros', 'veggie-burger'] → returned ['shakshuka', 'veggie-burger', 'huevos-rancheros', 'minestrone', 'ratatouille'] (P@5 0.40, R@10 0.67, RR 0.50)
- `sim-30` expected ['carbonara', 'mushroom-risotto', 'pesto-pasta'] → returned ['pesto-pasta', 'tomato-pasta', 'mushroom-risotto', 'chicken-caesar', 'shrimp-scampi'] (P@5 0.40, R@10 0.67, RR 1.00)
