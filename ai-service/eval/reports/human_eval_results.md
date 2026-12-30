# Human evaluation results

Rated Dec 24, 2026 by a single human rater (the project author) on the
233-row sheet (`human_eval_rated.csv`): for each of 50 search queries, the
top results returned by semantic search, judged relevant (1) or not (0)
without seeing the expected labels while rating.

- Agreement 0.820 (human and expected labels matched on 191 of 233 rows)
- Cohen's kappa 0.64 (agreement well above chance; 0 = chance, 1 = perfect)
- Human precision@5 0.48 (on average, about 48% of the shown results per
  query were judged relevant by the human, vs 0.44 by the expected labels)
- Disagreements 42 (29 results the human accepted but labels did not —
  mostly defensible-but-unlabeled recipes — and 13 the labels accepted but
  the human did not)

## Limitations

Single rater, and that rater is the project author, so this sheet alone
is not independent validation. Update Dec 30, 2026: an independent
evaluator (Binish Kunwar) rated a blind 333-row sheet — see
`independent_human_eval_results.md` (agreement 0.7958 with expected
labels, kappa 0.5907, precision@5 0.5191; agreement with the author
0.8611, kappa 0.6965, on the 144-row overlap). The corpus is the small 64-recipe bundled set. Treat as a sanity
check that the labeled metrics are not wildly off human judgment, not as a
user study.

## Rater note (2026-12-24)

The rater accepted recipes that were similar but needed an extra element (for example, adding spices to make a dish spicy), reasoning that a user can see that and adjust. Recipes where a tweak would not fix the mismatch (for example, a sweet dish for a spicy query) were not accepted. Human relevance here therefore means "usable as-is or with a small obvious adjustment", which is broader than the strict expected labels.
