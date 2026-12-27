# MealMate AI evaluation methodology and limitations

Last updated Dec 27, 2026. This page is the honest index of what has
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

- **Labeled retrieval** (`eval/run_ai_eval.py`, 75 search / 42
  recommend / 42 similar hand-labeled cases, 134-recipe expanded
  corpus — bundled 64 + 70 library seed recipes): search P@5 0.3787
  [share of the top 5 labeled relevant], P@5 ceiling-normalized
  0.6593 [raw P@5 as a share of the highest P@5 the label-set sizes
  allow; 1.0 means the top 5 held every labeled relevant recipe it
  could hold], hit@5 0.9467 [a labeled-relevant result in the top
  5], MRR 0.8446 [mean reciprocal rank of the first relevant
  result]; recommend P@5 0.4333, ceiling-normalized 0.7008, hit@5
  1.0000, MRR 0.9484; similar P@5 0.3905, ceiling-normalized
  0.4992, hit@5 0.8810, MRR 0.7226. Ceiling-normalized P@5 is
  reported alongside raw P@5 because small label sets cap raw P@5
  well below 1.0 (ceilings: search 0.6453, recommend 0.6524,
  similar 0.8190), so raw precision alone would read label-set size
  as ranker error. Allergen violations 0/272 across 18 dietary
  cases, dietary-tag violations 0/90, ingredient-matching
  false-positive/false-negative rates 0.0000 over 56 labeled pairs.
  These cases are harder than the earlier 50/30/30 run over the
  64-recipe corpus, so the numbers are not comparable with that run.
  One author labeler; ranking parameters were selected on this same
  eval, so deltas are regression signals, not unbiased estimates.
  Full table, baselines and per-case detail:
  `ai-service/eval/reports/ai_eval_report.md`.
- **Keyword vs semantic vs hybrid baseline**
  (`eval/baseline_compare.py`, earlier 65-query set over the same
  134-recipe corpus, Dec 25, 2026 — a tuning-set comparison, not
  the current 75-case labeled run above):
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

## Expanded harness live run (Dec 26, 2026, scorer-fixed harness)

- Owner ran `eval/eval_expanded.py --live --confirm-quota --fresh`
  on 9bcc139 (48 synthetic, author-written cases, 5 s pacing):
  **47/48 passed** [cases passing every check for their category],
  median latency 1108.78 ms [typical call time]. Chat grounding
  12/12; meal plan 12/12 [complete day/slot coverage, no term
  violations]; pantry photo 12/12, precision/recall 1.0 [every
  listed item expected / every expected item found] on synthetic
  text descriptions, not images, so not a vision score; recipe
  generation 11/12 [all-or-nothing against a strict 20-ingredient
  allowed list, so not a safety rate] — only gen-05 failed, exact
  failing check in the owner's local per-case rows.
- Earlier same-day runs passed 33/48 twice (meal plan 6/12 then
  7/12, recipe generation 3/12 then 2/12). Per-case rows showed
  those failures were mostly measurement bugs, not model output:
  the scorer flagged allowed ingredients plus prep
  descriptors/units/plurals or staples ("1 cup lentils, rinsed",
  "Water as needed") and safe compounds (peanut butter, plant
  milks, vegan cheese), and the meal-plan prompt gave only a bare
  dietary label ("Dietary: vegan") instead of spelling out
  forbidden terms. The scorer now normalizes descriptors/plurals
  and safe compounds (genuine dairy, peanut butter for a peanut
  allergy, and soy milk for a soy allergy still flag), and the
  live prompt spells out every forbidden term. So 33/48 → 47/48
  mainly reflects fixing the measurement, not a proven model
  improvement; do not quote it as one.
- An earlier same-day run printed 24/48 and is **invalid,
  superseded**: prompts omitted the required format/allowed list
  and pantry prompts had no description while empty answers
  passed. Detail: `ai-service/eval/reports/expanded_eval_live_report.md`.
- Limits: 48 synthetic cases, one run, temperature 0, one model
  (`gemini-3.5-flash-lite`) — a regression signal, not a quality
  or safety rate. Meal-plan scoring checks structure/coverage and
  term violations, not whether meals are good.

## Real-photo vision live run (Dec 27, 2026, AICook)

- Owner ran `eval/eval_vision.py --live --confirm-quota --limit 120
  --stratified` locally (`GEMINI_VISION_MODEL=gemini-3.5-flash-lite`)
  on a 120-image stratified sample (seed 42; strata all '6+ labels',
  so every sampled photo was dense) of AICook v1 — 516 real fridge photos,
  30 ingredient classes, MIT licence (Karel Cornelis, Roboflow
  Universe `karel-cornelis-q2qqg/aicook-lcv4d`; images not
  committed), through the same `app.vision.parse_image` logic as
  `POST /pantry/vision`. Report:
  `ai-service/eval/reports/vision_eval_live_report.md`.
- Precision 0.9517 [share of named items within the 30-class
  vocabulary that were actually labelled], recall 0.7102 [share of
  labelled items named — about 29% missed], F1 0.8134 [combined
  precision/recall score], all micro_vocab [named items filtered
  to the 30 labelled classes, so correctly named items outside
  that vocabulary do not count against precision; strict
  precision was not reported for this run].
- Limits: one fridge, fixed camera, 30 classes, 120 images, one
  run, per-image rows on the owner's machine only — a regression
  signal, not general fridge performance. An earlier 30-image run
  scored 0.9569/0.7093/0.8147, so the larger sample confirms the
  estimate rather than showing improvement. This replaces the
  earlier "true image-input evaluation still needs real photos"
  caveat for the expanded harness's synthetic pantry cases.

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
  real-photo vision is measured separately (AICook section above).

## Hallucination checks

- Groundedness harnesses (`eval/eval_rag.py`, `eval/eval_gemini.py`)
  check hallucinated dish names [dishes named in a reply that
  retrieval never supplied] and unsafe (allergen) recommendations;
  the expanded harness (`eval/eval_expanded.py`) adds invented
  ingredient lines [ingredients outside a strict allowed list],
  instruction–ingredient consistency [steps naming ingredients that
  were never listed], substitution safety, and nutrition/quantity/
  temperature plausibility, reported as hallucination sub-scores
  (1.0 = no issue found by that check, null = check not applicable).
  These are proxies: invented quantities or nutrition claims in
  prose are only plausibility-checked, not verified against a
  source, and a clean run does not prove the model never invents.

## Gemini health states (what "configured" does not mean)

- Health reporting separates three facts (`app/gemini.py`
  `health_state()`): configured [an API key is present],
  connectivity [what the last real Gemini attempt in this process
  did: `unknown` until one happens, then `ok` or `failed` with
  `last_error_kind` such as quota_exceeded or model_not_found], and
  generation_verified [at least one real Gemini generation has
  succeeded in this process]. Reading the state never makes a
  network/quota call. So "configured" alone is never evidence the
  model works, and an eval or demo claim should cite a real
  generation result, not the health flag.

## Vision harness sampling (stratified option)

- `eval/eval_vision.py` scores pantry-photo item detection on a
  deterministic sample (seed 42; 30 images by default, hard cap 120
  calls). `--stratified` draws the sample proportionally from
  label-count strata (1–2 / 3–5 / 6+ labelled items, seed 42) so
  sparse and dense photos are both represented; the sampling method
  and strata counts are recorded in the results. The Dec 27, 2026
  AICook run above used the 120-image stratified draw, but every
  sampled photo fell in the '6+ labels' stratum, so its numbers
  describe dense photos only. Mock
  mode echoes ground-truth labels and validates
  loading/sampling/scoring only — not a model result.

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
