# MealMate AI evaluation methodology and limitations

Last updated Dec 26, 2026. This page is the honest index of what has
actually been measured, what is only prepared, and what each number
does and does not mean. Per-harness detail lives in
`ai-service/eval/README.md` and the reports under
`ai-service/eval/reports/`.

## What has been measured (live model)

- **Gemini groundedness, 8 scenarios** (`eval/eval_gemini.py`, run by
  the project owner locally Dec 24, 2026, model
  `gemini-3.5-flash-lite`, temperature 0): mean groundedness 1.0
  [every corpus dish named in a reply was one retrieval supplied],
  0 hallucinated dish names, a retrieved dish named in 8/8, 0 unsafe
  (allergen) recommendations, median latency 1810.2 ms [typical call
  time including network]. This is the only live-model quality result
  published. 8 fixed scenarios is a regression signal, not a quality
  claim; invented ingredients/quantities in prose were not measured
  by that harness.

## What has been measured (offline, no LLM)

- **Labeled retrieval** (`eval/run_ai_eval.py`, 65 search / 36
  recommend / 36 similar hand-labeled cases, 134-recipe expanded
  corpus): search hit@5 0.9692 [a labeled-relevant result in the top
  5], MRR 0.8313 [mean reciprocal rank of the first relevant
  result]; allergen violations 0/223, dietary-tag violations 0/50.
  One author labeler; ranking parameters were selected on this same
  eval, so deltas are regression signals, not unbiased estimates.
- **Keyword vs semantic vs hybrid baseline**
  (`eval/baseline_compare.py`, same 65 queries/corpus, Dec 25, 2026):
  keyword P@5 0.3692 / hit@5 0.9385 / MRR 0.816; semantic P@5
  0.3846 / hit@5 0.9692 / MRR 0.8313; hybrid (reciprocal-rank
  fusion) P@5 0.3908 [share of top-5 labeled relevant] / hit@5
  0.9846 / MRR 0.8669 / recall@10 0.7613 [share of labeled relevant
  found in the top 10]. Keyword here is a local token-overlap
  stand-in for the server fallback, not byte-identical to it. The
  hybrid gain is on the tuning set; it is a candidate change, not a
  proven production improvement, and search ranking is not changed
  by this document.
- **Complete live library** (`eval/eval_live_library.py`, 99 recipes,
  programmatic cases, no human labels claimed) and **RAG grounding**
  (`eval/eval_rag.py`, 8 scenarios, local fallback text — not
  Gemini): see eval README.
- **Human evaluation**: single-rater (project owner only). No
  independent reviewers; that limit is disclosed wherever the
  numbers appear.

## Expanded harness live run (Dec 26, 2026, fixed harness)

- Owner ran `eval/eval_expanded.py --live --confirm-quota` (48 cases,
  5 s pacing): **33/48 passed** [cases passing every check for their
  category], median latency 806.8 ms [typical call time]. Chat
  grounding 12/12; meal plan 7/12 [complete day/slot coverage, no
  term violations]; pantry photo 12/12, precision/recall 1.0 [every
  listed item expected / every expected item found] on synthetic
  text descriptions, not images; recipe generation 2/12
  [all-or-nothing against a strict 20-ingredient allowed list — one
  unknown ingredient word fails the case, so this is not a safety
  rate; per-case failure split unavailable, raw rows local].
- This re-run followed prompt/validation strengthening
  (ac016f4); the previous fixed-harness run also passed 33/48
  (meal plan 6/12, recipe generation 3/12, median 895.66 ms), so
  there was no overall gain — one category up, one down, within
  single-run noise.
- Per-case rows from that run (owner-supplied Dec 26, 2026) showed
  the recipe-generation failures were scorer normalization, not
  invention: every flagged line was an allowed ingredient plus a
  prep descriptor/unit/plural or a staple ("1 cup lentils, rinsed",
  "200g tomatoes, chopped", "Water as needed", "Salt and pepper to
  taste"), with no dietary/quantity/nutrition/instruction
  violations. The scorer now strips descriptors/units, folds
  plurals, and treats water/salt/pepper/oil as staples; re-scoring
  those exact lines passes them, while genuinely unlisted
  ingredients (lemon, cucumber, paprika) still flag. Meal-plan
  failures were butter/milk terms in vegan/dairy-allergy cases:
  the prompt only gave a bare dietary label, and the scorer flagged
  safe compounds (peanut butter, plant milks, vegan cheese). The
  live prompt now spells out every forbidden term, and the scorer
  no longer flags safe compounds (genuine dairy, peanut butter for
  a peanut allergy, and soy milk for a soy allergy still flag).
  The published 33/48 stands as measured; a live re-run with the
  fixed scorer/prompt is required before quoting a new score.
- An earlier same-day run printed 24/48 and is **invalid, superseded**:
  prompts omitted the required format/allowed list and pantry
  prompts had no description while empty answers passed. Detail:
  `ai-service/eval/reports/expanded_eval_live_report.md`.

## Expanded harness detail

- **Expanded harness** (`eval/eval_expanded.py` +
  `eval/datasets/expanded_eval_cases.json`): 48 synthetic cases,
  12 each of chat grounding, meal-plan structure, recipe generation,
  and pantry-photo item detection. Scoring covers hallucinated dish
  names, invented ingredient lines (strict allowed-list proxy),
  quantity plausibility (e.g. 5000 cups), nutrition-claim
  plausibility (kcal/protein ranges, macro-calorie consistency —
  plausibility, not accuracy), instruction plausibility (steps,
  absurd temperatures/times), dietary/allergen compliance,
  meal-plan day/slot coverage and variety, and pantry-photo
  precision/recall [share of listed items expected / share of
  expected items found].
- Dec 25, 2026 it was run in **mock mode**: a deterministic
  template provider answering from case data passed 48/48. That
  validates the harness and scorer (adversarial unit tests in
  `tests/test_eval_expanded.py` prove the scorer catches allergen,
  dietary, quantity, nutrition, temperature, invented-ingredient,
  and hallucinated-item failures). A mock pass is **not** a
  model-quality result and must never be quoted as one.
- Live re-run (owner only, spends quota, hard cap 60 generations,
  temperature 0): `python eval/eval_expanded.py --live
  --confirm-quota` with `GEMINI_API_KEY` in the environment.
  Pantry-photo cases are synthetic text descriptions, not images;
  true image-input evaluation still needs real photos and is not
  claimed.

## Limitations that apply to everything above

- Author-written cases and labels; no user interaction data, no
  online A/B test, no independent annotators.
- Term-list dietary/allergen checks can miss synonyms and can
  false-positive on negations ("no peanuts"); product allergen
  screening uses its own whole-word semantics and is tested
  separately.
- Nutrition checks are plausibility bounds, not verification
  against a nutrition database.
- Small samples: differences of a few points between rankers or
  runs are within noise for 48–65 cases.
