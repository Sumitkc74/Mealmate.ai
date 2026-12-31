# Independent-evaluation disagreement analysis (Dec 30, 2026)

68 of 333 ratings by Binish Kunwar disagreed with the author-written
expected labels. Analysed before any retrieval change, per review.

## Split

- Evaluator relevant, expected not: **45/68**. Mostly vague or
  subjective queries where the expected label set was too narrow:
  "something warm" (4), "comfort food" (4), "spicy" (4),
  "healthy dinner" (4), "salad", "curry", "rice dish", "egg dish",
  "light lunch". Example: all four "something warm" disagreements
  are warm cheese/potato dishes the evaluator accepted and the
  labels did not. These are label-definition disagreements, not
  evidence the ranker returned wrong recipes.
- Evaluator not relevant, expected relevant: **23/68**. Mostly
  specific queries where the evaluator applied the main-ingredient /
  dish-form rule strictly: "chickpea wrap" vs bowls (2),
  "steamed dumplings" vs pierogi/vareniki (2), "tuna sandwich" vs
  sushi bowl, "banana bread snack" vs oatmeal, "shrimp garlic
  noodles" / "shrimp ceviche" vs spring rolls. These are the
  genuine false-positive candidates.
- By rank: rank 1 only 6/68; ranks 2–5 are 17/17/15/13. Top
  results rarely disagree, consistent with Hit@5 [share of queries
  with a relevant result in the top five] being high while
  precision@5 [share of shown results judged relevant] is ~0.52.

## Decision

No ranking change from this alone. Tuning to one evaluator's
45 narrow-label disagreements would overfit the label definition,
and the 23 strict disagreements point at dish-form matching that
the mandatory-main-ingredient rule already partly covers. The
fixable item is labelling: future expected labels for vague
queries should accept any recipe satisfying the stated property,
and specific dish-form queries should state the form rule in the
label guidelines. Re-measure with a second evaluator and
independently written queries before changing retrieval.

Search precision therefore stays as measured: independent
precision@5 0.5191 [mean per-query share judged relevant],
agreement 0.7958 [share matching expected labels], kappa 0.5907
[agreement above chance]. One evaluator, author-written labels.

## Guideline adopted (Dec 31, 2026)

Vague/property queries: relevant = any recipe satisfying the stated
property. Specific dish-form queries: relevant only when main
ingredient and dish form both match. Recorded in
`docs/EVALUATION_METHODOLOGY.md`; existing labels unchanged.
