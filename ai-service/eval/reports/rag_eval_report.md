# MealMate RAG Pipeline Evaluation Report

- **Mean Context Precision**: 100.0%
- **Allergen Safety Compliance**: 100.0%
- **Groundedness Score**: 100.0%
- **Hallucinated dish names**: 0 mentions across 0 of 8 scenarios; 8 scenarios named a retrieved recipe.
- **P50 Latency**: 70.8 ms
- **P95 Latency**: 202.7 ms


Method: context precision is the share of retrieved recipes sharing at least one pantry ingredient; allergen safety is 1.0 only when no retrieved recipe contains a scenario allergen; groundedness is the share of corpus dish names mentioned in the generated suggestion that were actually retrieved (a named dish retrieval never supplied counts as hallucinated). Limits: only 8 hand-written scenarios over the bundled corpus; the suggestion text depends on whether an LLM key is configured (without one, the local fallback text is measured); invented ingredients, quantities or nutrition claims in prose are not measured; dietary scenarios check retrieval filtering, not the generated text. Treat as a regression signal, not a quality guarantee.

## Scenario Details

| Scenario | Retrieved | Precision | Safety | Latency (ms) |
| :--- | :---: | :---: | :---: | :---: |
| Mediterranean Pasta | 5 | 100.0% | 100.0% | 202.7 |
| Strict Gluten-Free Dinner | 5 | 100.0% | 100.0% | 70.8 |
| Dairy-Free Curry | 5 | 100.0% | 100.0% | 18.2 |
| Mexican Avocado Bowl | 5 | 100.0% | 100.0% | 10.7 |
| Minimal Pantry Breakfast | 5 | 100.0% | 100.0% | 3.0 |
| Vegan Lentil Dinner | 5 | 100.0% | 100.0% | 189.1 |
| Vegetarian Pasta Night | 5 | 100.0% | 100.0% | 116.0 |
| Nut-Free Stir Fry | 5 | 100.0% | 100.0% | 19.8 |
