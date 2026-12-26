# Live-library evaluation (complete live recipe library)

Snapshot: 99 recipes (56 cuisines) from `https://mealmate-ai.sumitkc74.com.np/api/recipes?limit=100`, fetched 2026-12-26T01:12:18+00:00 (API total 99). limit=200 is rejected by the API (max 100); paged at limit=100. 99 of 99 recipes are labeled relevant in at least one derived case. Index fit 440.9 ms [time to build the TF-IDF/LSA/collab indexes over the snapshot, in-process on this machine].

Labels are **derived programmatically** by the rules in `eval/eval_live_library.py` — no human relevance judgments, and none claimed. Cases are in `eval/datasets/live99_cases.json`.

| Task | Cases | P@5 [share of top-5 labeled relevant] | Hit@5 [a relevant result in the top 5] | MRR [mean reciprocal rank of the first relevant result] | Recall@10 [share of labeled relevant found in top 10] | Median ms [typical in-process latency] | p95 ms [95th-percentile in-process latency] |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Search: cuisine/tag queries | 74 | 0.6 (ceiling 0.6649) | 0.9865 | 0.9459 | 0.9592 | 6.564 | 135.704 |
| Search: ingredient-token queries | 40 | 0.98 (ceiling 1.0) | 1.0 | 0.9875 | 0.9704 | 5.979 | 7.2 |
| Recommend: half-ingredient pantry | 99 | 0.2 (ceiling 0.2) | 1.0 | 0.9798 | 1.0 | 149.794 | 208.751 |
| Similar: same cuisine + shared tag | 54 | 0.2556 (ceiling 0.4741) | 0.7407 | 0.4966 | 0.5064 | 1.45 | 1.768 |

P@5 ceiling [highest P@5 the label-set sizes allow] is shown next to each P@5; a P@5 below 1.0 is partly the labels capping it, not only ranking misses.

Keyword baseline [plain stemmed-token overlap, no LSA/synonyms] on the same derived labels: metadata P@5 0.6216, hit@5 1.0; ingredient P@5 0.925, hit@5 1.0.

Safety: allergen violations 0/304 checked results [results whose ingredients match the requested allergy under the production matcher]; dietary-tag violations 2/20 [recommended results without the requested vegan/vegetarian tag — a missing tag can be a tagging gap rather than an animal ingredient; ids: vegan:dal-bhat-mwsourja, vegan:gundruk-mwsouyxs]. Note the keyword baseline matches or beats semantic search on metadata queries — expected, since those query words are indexed verbatim; it does not on ingredient queries.

## Limits

- Derived labels only: metadata/ingredient query words are in the indexed document, so search scores are an upper-bound sanity signal, not natural-language quality evidence.
- Pantry cases contain the expected recipe's own ingredients, biasing lexical matching upward (known-item proxy).
- A good result the rule did not label counts as not relevant; recall/precision are relative to the rule, not to human judgment.
- Snapshot, not live: the library changes; re-run with `--fetch` to refresh. In-process latency excludes network/server/AI-service hops (see `docs/LATENCY.md` for end-to-end).
- The hand-labeled harness (`run_ai_eval.py`, 134-recipe corpus) remains the relevance signal; this one adds full-library coverage.
