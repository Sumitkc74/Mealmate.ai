# Independent human evaluation results

Rated Dec 30, 2026 by **Binish Kunwar**, an evaluator independent of the
project author, on a blind 333-row sheet
(`independent_human_eval_rated.csv`): search results for 75 queries, judged
relevant (1) or not (0). Expected labels, the author's ratings and result
rank were hidden while rating, and recipe order was shuffled within each
query (seed 20261230). The evaluator saw only the item code, query, recipe
title, cuisine, tags and ingredients. Relevant meant fits as-is or with
one small obvious change; not relevant meant it breaks the
diet/allergy/time/cuisine/main ingredient.

- Coverage 333/333 (every row rated)
- Agreement with expected labels **0.7958** (matched on 265 of 333 rows;
  share of rows where the independent judgment and the expected label agree)
- Cohen's kappa vs expected labels **0.5907** (agreement above chance;
  0 = chance, 1 = perfect)
- Independent precision@5 **0.5191** (mean per-query share of shown results
  judged relevant; some queries returned fewer than five results)
- Disagreements with expected labels 68 (45 accepted by the evaluator but
  not labelled relevant, 23 labelled relevant but rejected by the evaluator;
  both-relevant 119, both-not-relevant 146)

## Agreement with the author (overlap subset)

144 of the 333 rows overlap the author's Dec 24, 2026 sheet
(`human_eval_results.md`, 233 rows). On that subset only:

- Agreement with the author **0.8611** (124 of 144 rows; share of overlap
  rows where the two human judgments agree)
- Cohen's kappa vs the author **0.6965** (agreement above chance;
  0 = chance, 1 = perfect)
- Both relevant 83, evaluator-only relevant 11, author-only relevant 9,
  both not relevant 41

The author's own Dec 24 figures (agreement 0.820 with expected labels,
kappa 0.64, human precision@5 0.48 on 233 rows) are unchanged and remain
in `human_eval_results.md`; they are a different, smaller sheet, so the
two agreement figures are not a head-to-head on identical rows except
through the 144-row overlap above.

## Limitations

One independent evaluator, not a panel, so this is a single independent
judgment set, not a consensus. The expected labels being compared against
are still author-written, and the corpus is the small bundled recipe set.
This is independent relevance judgment of search results, not real-user
usability testing and not cooking-outcome evidence.
