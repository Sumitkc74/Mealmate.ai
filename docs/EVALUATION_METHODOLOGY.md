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
  1.0000, MRR 0.9484; similar P@5 0.4524, ceiling-normalized
  0.5814, hit@5 0.9762, MRR 0.8091 (after the Dec 27
  similar-ranking changes below; before them P@5 0.3905,
  ceiling-normalized 0.4992, hit@5 0.8810, MRR 0.7226).
  Ceiling-normalized P@5 is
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
- **Keyword vs TF-IDF vs semantic vs hybrid baseline, with
  statistics** (`eval/baseline_compare.py`, all 75 queries over the
  134-recipe corpus, Dec 27, 2026; supersedes the Dec 25 65-query
  run): keyword P@5 0.3600, pure TF-IDF 0.3493, semantic 0.3787,
  hybrid (reciprocal-rank fusion) 0.4000 [share of top-5 labeled
  relevant]. Every metric carries a bootstrap 95% CI [interval from
  resampling the 75 queries with replacement 10,000 times], and
  ranker pairs carry paired mean differences with CIs and sign-flip
  permutation p-values [share of random sign flips at least as
  extreme]. Semantic minus keyword P@5 is +0.0187, CI
  [-0.0267, 0.0667], p=0.4473, and semantic minus TF-IDF +0.0293,
  CI [-0.0107, 0.0693], p=0.186 — neither is significant, so this
  sample does not establish that semantic search beats keyword or
  plain TF-IDF on P@5. After Holm/Bonferroni multiple-comparison
  correction over all 16 paired comparisons (4 ranker pairs x 4
  metrics; adjusted p [raw p made stricter for running 16 tests at
  once], recomputed from the reported permutation p-values),
  exactly one result stays significant: hybrid minus keyword MRR
  +0.0919, raw p=0.0011, Holm p=0.0176, Bonferroni p=0.0176. The
  other raw p < 0.05 results do not survive: hybrid minus keyword
  P@5 +0.0400, raw p=0.0078, Holm p=0.1170; hybrid minus semantic
  recall@10 +0.0368, raw p=0.0167, Holm p=0.2338; hybrid minus
  semantic MRR +0.0589, raw p=0.0176, Holm p=0.2338 -- suggestive,
  not established. Keyword is a local token-overlap
  stand-in for the server fallback, not byte-identical to it.
  Deployment note (Dec 27, 2026): production search now serves
  this hybrid ranking — `RecommenderService.search` (POST
  `/search`, the server's "search by meaning" path) is
  reciprocal-rank fusion (k=60) of the keyword ranking and the
  semantic ranking, each arm's top-`top_k` list over the same
  hard-filtered set (allergies, hard diets, named ingredients,
  time cap), so fusion cannot surface a hard-filter violation.
  Before this change production served the semantic ranking alone
  and the hybrid existed only in `eval/baseline_compare.py`,
  which now measures the semantic arm via `search_semantic` so
  the comparison above stays reproducible. The server's keyword
  fallback (AI service unreachable) remains keyword-only, as
  there is no semantic list to fuse. The numbers above are the
  pre-deployment measurement that motivated the switch, not a
  re-measurement of the deployed path.
- **Similar-recipe ranking change + frozen held-out split**
  (Dec 27, 2026): `eval/freeze_heldout.py` froze a deterministic
  dev/held-out split (266 dev / 75 held-out; sha256 manifest,
  `--check` fails on drift). Tune on dev only, report held-out once
  per change; parameters chosen before the freeze saw all cases, so
  held-out is not pristine for them. The similar ranker now adds
  tag-set Jaccard and same-cuisine boosts to the TF-IDF cosine,
  weights selected on the 32 dev similar cases only (dev P@5
  0.3750 → 0.4437, hit@5 0.8438 → 0.9688). Held-out 10, reported
  once: P@5 0.4400 → 0.4000 and hit@5 1.0 → 0.9 (down), MRR and
  recall@10 up — a small-sample wash on precision, not a proven
  held-out gain. Detail in the eval README.
- **Recipe depth + verifier evaluation** (Dec 27, 2026):
  `eval/eval_recipe_depth.py` cross-checks quantity/nutrition/
  instruction numbers against each other and the recipe's stated
  servings/times (unit conversion, per-serving amounts,
  macro-derived calories within 20%, subset and mg-vs-g rules,
  summed step durations, C/F pairs, step vs listed quantities) on
  the 82 library source recipes plus labelled corruptions: clean
  false flags 0/82, and several corruption classes the old
  plausibility checks missed entirely are now caught at rate 1.0,
  while quantity x10 (0.50), salt x20 (0.45) and servings x8
  (0.21) remain partial. The deterministic nutrition estimator's
  median absolute error vs stated values is 30.0% on calories
  [typical relative miss; stated values are author estimates] —
  rough, now measured. `eval/eval_verifier.py` labels 60
  verification cases: first run flag precision/recall 1.0/0.696
  [share of flags correct / share of should-flag cases flagged]
  and allergen 0.794/0.931; fixes from those failures brought the
  labelled set to 1.0/1.0 (dev and held-out) with all 82 source
  recipes still verifying clean. Author-labelled regression set,
  not independent proof.
- **Gemini verifier + variability, full live** (Dec 27, 2026,
  owner, on 0c08411): verifier 60/60 cases, 44 Gemini calls,
  tp=23 fp=1 fn=0, flag precision 0.9583 [share of flags that
  should flag] / recall 1.0 [share of should-flag cases
  flagged]; sole false positive alg-05. Variability 2x48
  (96 calls), 43/48 each repeat, mean 0.8958 [average share
  passing per repeat], stdev 0.0 [spread across repeats],
  flipping 0; unanimous fails plan-04, plan-10, gen-03, gen-05,
  gen-09 (failed checks: invented_ingredients 6,
  dietary_allergen 4 across repeats). Author-labelled,
  temperature 0, spread from 2 repeats — regression/stability
  signals, not quality rates. Supersedes the 14/60 and 3x12
  subsets. **Update Dec 31, 2026:** variability re-run live on
  71407a7 after assistant self-checks (df1e3db): 45/48 each repeat,
  mean 0.9375 [average share passing per repeat], stdev 0.0,
  flipping 0; unanimous fails plan-05, plan-09, gen-01 (failed
  checks dietary_allergen 4, invented_ingredients 2). Up from
  43/48 but the failing set changed entirely — directional
  stability signal, not proof of improvement.
- **Complete live library** (`eval/eval_live_library.py`, 99 recipes,
  programmatic cases, no human labels claimed) and **RAG grounding**
  (`eval/eval_rag.py`, 8 scenarios, local fallback text — not
  Gemini): see eval README.
- **Human evaluation**: author rating Dec 24, 2026 (233 rows,
  agreement 0.820 [share matching expected labels], kappa 0.64
  [agreement above chance], precision@5 0.48 [share judged
  relevant]) plus independent evaluator Binish Kunwar Dec 30, 2026
  (blind 333 rows / 75 searches, agreement 0.7958, kappa 0.5907,
  precision@5 0.5191; agreement with the author 0.8611, kappa
  0.6965, on the 144-row overlap). One independent evaluator, not
  a panel; expected labels remain author-written. Reports:
  `human_eval_results.md`, `independent_human_eval_results.md`.
- **Labelling guideline (Dec 31, 2026, from the 68 disagreements)**:
  vague/property queries ("something warm", "comfort food", "spicy",
  "healthy dinner") label relevant = any recipe satisfying the stated
  property, not the author's shortlist; specific dish-form queries
  ("chickpea wrap", "steamed dumplings") label relevant only when the
  main ingredient AND dish form match. Future expected labels follow
  this guideline; existing labels are not rewritten after seeing
  ratings, so precision@5 0.5191 stands as measured.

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
  allowed list, so not a safety rate] — only gen-05 failed, and
  its checkpoint row (Dec 27, 2026) showed a scorer bug: it
  flagged "* 100g tofu, crumbled" though tofu was allowed
  ("crumbled" was not a known descriptor). Fixed with a
  regression test; as-run stays 47/48, no new live run.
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
- Strict precision 0.7461 [share of all named items that were
  actually labelled], vocabulary precision 0.9517 [share of named
  items within the 30-class vocabulary that were actually
  labelled], recall 0.7102 [share of labelled items named — about
  29% missed], strict F1 0.7277 / vocabulary F1 0.8134 [combined
  precision/recall scores]. Counts: tp=1005 [correctly named],
  fp strict=342 / fp vocab=51 [named but not labelled, all items /
  only the 30 classes], fn=410 [labelled but missed]; macro
  (per-image average) strict 0.7487/0.7119/0.7286, vocab
  0.9538/0.7119/0.8110. Micro_vocab filters named items to the 30
  labelled classes, so correctly named items outside that
  vocabulary do not count against vocab precision — 291 of the 342
  strict false positives were outside the 30 classes and may have
  been correctly named but unlabelled. Strict figures re-scored
  Dec 27, 2026 from the resumed checkpoint of the same run (no new
  Gemini calls): same predictions, not a new model run.
- A category-checklist prompt revision was measured fresh on the
  same sample Dec 27, 2026 and was worse: recall 0.6834, strict
  precision 0.6962, vocabulary precision 0.9425, tp=967/fn=448.
  Reverted; figures above are the restored prompt's.
- Second dataset Dec 28, 2026: Fridge detection merged v1
  (1,831 images, 1,824 labelled, ~20 classes, CC BY 4.0 as stated;
  provenance/multi-kitchen unproven), 0 SHA-256 duplicates vs
  AICook, 120 stratified images (strata 15/45/60). Strict
  precision 0.3049 [share of all named items labelled], vocabulary
  precision 0.6974 [invalid: AICook vocabulary, withdrawn], recall 0.6783 [share of labelled items
  named], strict/vocab F1 0.4207/0.6877; counts tp=544, fp
  strict=1240 / fp vocab=236, fn=258. Sparse-label caveat: only
  6.7 labelled items/image vs AICook's 11.8 while the model named
  14.9/image, and 1,004 of 1,240 strict false positives were
  outside its classes — strict precision there mostly measures
  label completeness, not recognition. Vocabulary figure invalid/withdrawn; re-scoring impossible (all datasets shared one checkpoint file and each `--fresh` run overwrote the previous predictions — checked Dec 28, 2026, only the interrupted AICook checkpoint survives), so corrected figures need fresh live runs; checkpoints are now per-dataset. Strict/recall provisional. Headline remains AICook.
- Third dataset Dec 28, 2026: fridge-object v1 (7,358 images,
  76,800 annotations, 10.44 annotations/image, CC BY 4.0;
  provenance/multi-kitchen unproven), 0 SHA-256 duplicates vs
  AICook and the merged set, 120 stratified images (strata
  4/24/92). Strict precision 0.4869 [share of all named items
  labelled], vocabulary precision 0.8271 [invalid: AICook vocabulary, withdrawn], recall 0.3618 [share
  of labelled items named — about 64% missed], strict/vocab F1
  0.4151/0.5034; counts tp=373, fp strict=393 / fp vocab=78,
  fn=658; macro strict 0.4830/0.3473/0.3747, macro vocab
  0.7816/0.3473/0.4531; median latency 2468.23 ms [typical call
  time]. Dense labels (8.6 scored labelled items/image in sample
  vs merged 6.7, AICook 11.8; model named only 6.4/image vs 11.2
  AICook) remove the sparse-label excuse: recall is genuinely
  far worse than AICook's 0.7102 and the merged set's 0.6783, or
  label granularity/definitions differ inseparably from the
  summary. No generalization claim survives; headline remains
  AICook, labelled as one-fridge only.

- Canonical-name prompt re-run Dec 28, 2026 (partial): prompt now
  encourages simple canonical ingredient names. fridge-object
  120/120: strict precision 0.5013 [share of all named items
  labelled; was 0.4869], recall 0.3637 [share of labelled items
  named; was 0.3618], strict F1 0.4216 [was 0.4151], vocab
  precision invalid/withdrawn [scorer bug]; counts tp=375, fp strict=373 /
  fp vocab=83, fn=656. Tiny gain (+2 tp), within one-run noise,
  recall collapse not fixed. AICook re-run incomplete at 103/120
  (vision unavailable error, checkpoint owner-local, no report), so
  no headline-dataset comparison yet; prompt kept pending that.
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
  and pantry-photo ingredient classification. Scoring covers hallucinated dish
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
  prose are plausibility- and consistency-checked (unit conversion,
  per-serving amounts, macro-calorie agreement, step-vs-listed
  quantities -- see recipe depth above), not verified against a
  nutrition database, and a clean run does not prove the model
  never invents.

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

- `eval/eval_vision.py` scores pantry-photo image-level ingredient classification (set of names per image, not object detection/quantity/inventory) on a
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
- Nutrition checks are plausibility and internal-consistency
  bounds, not verification against a nutrition database; the
  deterministic estimator's measured median error vs stated
  library values is ~30% on calories.
- Small samples: differences of a few points between rankers or
  runs are within noise for 48–75 cases; where a comparison
  matters, the baseline harness now reports bootstrap CIs, paired
  permutation p-values, and Holm/Bonferroni correction across its
  16 comparisons instead of bare means.

## Reproducibility metadata and CI regression gates (Dec 28, 2026)

- Vision runs now record: dataset name/version and provenance
  (`--dataset-name` / `--dataset-provenance`), model, prompt
  sha256, eval code commit, sample seed, the dataset's own
  vocabulary and its source, normalization rules, planned /
  completed / failed-or-incomplete image counts, and per-image
  bootstrap 95% confidence intervals (images resampled, not items,
  because items in one photo are correlated). Per-image predictions
  and expected labels remain in the local `*_results.json`;
  the publishable anonymized file carries hashed ids + counts +
  the same metadata. Publishing full per-image predictions for the
  Dec 28 cross-dataset runs is blocked on the owner's local rows.
- Dashboard sync: `scripts/generate-eval-metrics.mjs` now also
  copies the live verifier summary, repeated-run variability
  (45/48, Dec 31, 2026), and cross-dataset vision strict/recall (labelled
  provisional; invalid vocabulary figures are not copied) into
  `client/src/data/evalMetrics.generated.json`; the Evaluation page
  renders those, so it shows the latest comparable evidence rather
  than only the AICook headline and single 47/48 run. Its `--check`
  mode runs in the client test suite in CI.
- Regression gates: `node scripts/check-eval-gates.mjs` fails if
  headline metrics drop below floors (search/recommend/similar
  Hit@5, hybrid MRR, expanded passed, variability mean, verifier
  precision/recall, AICook vision strict precision/recall, human
  agreement, cross-dataset vision strict/recall/vocab floors) or
  safety ceilings are exceeded (allergen/dietary
  violations, hallucinated/unsafe Gemini answers must stay 0).
  It runs in the client test suite (`evalMetricsGenerated.test.ts`),
  so existing CI enforces it without a workflow change. Optional
  explicit CI step, if the workflow is edited via the GitHub web UI
  (push-files cannot carry workflow files):

  ```yaml
  - name: Eval regression gates
    run: node scripts/check-eval-gates.mjs
  ```

  Floors sit below measured values with small-sample headroom;
  they catch regressions and are not quality claims. Live-model
  gates are deliberately not in CI (quota, nondeterminism); CI
  gates the checked-in measured artifacts plus offline evals.
  Gates are version-bound: vision model, prompt sha256, prompt
  source hash recomputed from `ai-service/app/vision.py`, scorer
  version and dataset manifest must match the recorded benchmark,
  so a prompt edit fails the gates until the eval is re-run.
  Extended Jan 1, 2027 to every other gated result where the
  source report records provenance (`bindings.*` in the generated
  file, copied/computed by the generator and covered by its
  `--check`): search/rankers are bound to the sha256 of
  `ai_eval_dataset.json` + `corpus_expanded.json` and the ranker
  statistics config (seed 20261227, 10000 resamples/permutations);
  expanded/variability to live mode, measured status, recorded
  commit and the sha256 of `expanded_eval_cases.json`; the
  verifier to live mode/commit/command, zero unavailable cases,
  the full 60-case set and the sha256 of `verifier_cases.json`;
  the Gemini check to its model, temperature 0, call cap and the
  corpus hash; vision cross-dataset runs to their named datasets
  with no scorer-bug figures; human ratings to counts that
  reproduce the agreement rate, the independent rating to
  blind/independent/complete coverage. Tamper tests for each
  binding live in `client/src/__tests__/evalMetricsGenerated.test.ts`
  (which also fails `--check` when a source report, not just the
  generated file, is edited). Not bound, because the reports do
  not record it and it is not invented here: the expanded and
  variability runs' model, the verifier's model, and any scorer
  version for the non-vision harnesses — a model change there
  would not fail the gates until those runs record it.

## Corrected-vocabulary fresh runs (Dec 29, 2026) — current figures

All three datasets re-run 120/120 with each dataset's own vocabulary
and the canonical-name prompt; arithmetic recomputed from counts.
AICook (31 classes, resumed from 103/120 checkpoint): tp=1041,
fp strict=244 / fp vocab=68, fn=374; strict precision 0.8101
[share of all named items labelled], vocabulary precision 0.9387
[share within vocabulary labelled], recall 0.7357 [share of labelled
items named], strict/vocab F1 0.7711/0.8249 [combined scores]; macro
strict 0.8135/0.7355/0.7705, macro vocab 0.9392/0.7355/0.8217;
median latency 2314.2 ms [typical call time]. Vs Dec 27 headline
(0.7461/0.9517/0.7102) strict precision and recall are higher but
prompt, scorer vocabulary (31 vs 30 classes) and resume are
confounded in one run — not proof the prompt caused a gain.
Fridge detection merged (23 classes): tp=586, fp strict=1065 /
fp vocab=116, fn=216; strict precision 0.3549, vocabulary precision
0.8348, recall 0.7307, strict/vocab F1 0.4778/0.7793; macro strict
0.3730/0.7460/0.4674, macro vocab 0.8135/0.7460/0.7623; median
2579.14 ms. Sparse labels still make strict precision mostly label
completeness; vocabulary figure is now valid for this dataset.
fridge-object (62 classes): tp=395, fp strict=315 / fp vocab=153,
fn=636; strict precision 0.5563, vocabulary precision 0.7208,
recall 0.3831, strict/vocab F1 0.4538/0.5003; macro strict
0.5351/0.3750/0.4114, macro vocab 0.6843/0.3750/0.4671; median
1692.16 ms. Recall still collapses vs AICook — no generalization
claim, provenance/multi-kitchen still unproven for both later sets.
Historical Dec 28 cross-dataset vocabulary figures above remain
invalid/withdrawn; Dec 29 figures supersede them. Per-image rows
owner-local.

## Recall-prompt A/B (Dec 30, 2026) — measured, reverted

The Dec 29, 2026 recall revision (region accounting, distinct foods
listed separately, packaged form plus label fragment, confidence is
not a filter; prompt sha256
`cfc846d3ae787f165a699f21914340f9ea09b574bfec1f60cd8d98768eb03bff`)
was measured on the same stratified 120-image samples, 120/120 each,
failed/incomplete 0. Arithmetic recomputed from counts.

fridge-object (62 classes, resumed without `--fresh` from the 97/120
checkpoint, same prompt): tp=413, fp strict=398 / fp vocab=179,
fn=618; strict precision 0.5092 [share of all named items labelled]
(baseline 0.5563), vocabulary precision 0.6976 [share within
vocabulary labelled] (baseline 0.7208), recall 0.4006 [share of
labelled items named] (baseline 0.3831), strict/vocab F1
0.4484/0.5003->0.5089 [combined scores]; macro strict
0.5116/0.3969/0.4153, macro vocab 0.6802/0.3969/0.4795; median
latency 2593.07 ms [typical call time].

AICook (31 classes, fresh): tp=1063, fp strict=284 / fp vocab=76,
fn=352; strict precision 0.7892 (baseline 0.8101), vocabulary
precision 0.9333 (baseline 0.9387), recall 0.7512 (baseline 0.7357),
strict/vocab F1 0.7697/0.8324 (baseline 0.7711/0.8249); macro strict
0.7926/0.7526/0.7708, macro vocab 0.9344/0.7526/0.8310; median
latency 2857.82 ms.

Decision, per the pre-set rule (keep only if fridge-object recall
rises without strict precision falling materially and AICook does
not regress): **reverted**. Recall rose on both (+0.0175 and
+0.0155) but fridge-object strict precision fell -0.0471 and strict
F1 fell on both datasets, so `vision.py` is restored to the Dec 29
prompt and the Dec 29 figures above remain the headline everywhere,
including the Evaluation dashboard. One run per dataset; per-image
rows owner-local.

Calibration (model-reported confidence vs strict labelled share):
AICook, 1347 scored predictions — 0.0-0.3: 0 predictions; 0.3-0.6:
15 predictions, 1 labelled (0.0667); 0.6-0.8: 65 predictions, 24
labelled (0.3692); 0.8-1.0: 1267 predictions, 1038 labelled
(0.8193). fridge-object, only 143 scored predictions from the 23
rows run after confidence preservation landed (97 checkpointed rows
lack confidence) — 0.3-0.6: 10 predictions, 1 labelled (0.1);
0.6-0.8: 21 predictions, 4 labelled (0.1905); 0.8-1.0: 112
predictions, 50 labelled (0.4464). Confidence is overconfident /
poorly calibrated, especially in the middle bins, and strict
labelled share also counts correctly named but unlabelled items
against it; confidence stays an uncalibrated uncertain flag, not a
probability. AI probe still pending Render resume Jan 1, 2027.

## Retained-prompt calibration run (Dec 31, 2026)

Owner pulled `d941393` and ran AICook fresh:
`eval/eval_vision.py --live --confirm-quota --limit 120
--stratified --fresh`, 120/120 completed, failed/incomplete 0,
prompt sha256
`401f7908bc74badb72e90ab671a82c04ba63ecc0ffd910f9fc0157629260c023`
(the retained Dec 29 prompt). Arithmetic recomputed from counts.

Counts tp=1039, fp strict=267 / fp vocab=75, fn=376; strict
precision 0.7956 [share of all named items labelled], vocabulary
precision 0.9327 [share within the 31-class vocabulary labelled],
recall 0.7343 [share of labelled items named], strict/vocab F1
0.7637/0.8217 [combined scores]; macro strict 0.7981/0.7335/0.7621,
macro vocab 0.9336/0.7335/0.8187; median latency 2984.18 ms
[typical call time]. This repeat of the retained prompt sits close
to the Dec 29 headline (strict 0.8101, recall 0.7357) — run-to-run
variation, not a prompt change — and the Dec 29 figures remain the
headline; this run's purpose was calibration.

Calibration (model-reported confidence vs strict labelled share),
1306 scored predictions: 0.0-0.3: 0 predictions; 0.3-0.6:
1 prediction, 0 labelled (0.0); 0.6-0.8: 15 predictions,
5 labelled (0.3333); 0.8-1.0: 1290 predictions, 1034 labelled
(0.8016). This matches the reverted-prompt calibration (0.6-0.8
bin 0.3692), so `UNCERTAIN_CONFIDENCE_THRESHOLD` in
`ai-service/app/vision.py` is raised 0.6 -> 0.8: predictions below
0.8 (or with missing confidence) start unticked as "check this
one". Only 16/1306 predictions fell below 0.8, so the extra review
burden is small; the sub-0.8 evidence is thin (16 predictions),
strict labelled share also counts correctly named but unlabelled
items against it, and confidence stays an uncalibrated flag, not a
probability. Every prediction remains user-editable.

Per-image anonymized file `vision_eval_live_per_image_anonymized.json`
is committed in `ai-service/eval/reports/` (received Dec 31, 2026;
120 rows validated: sums tp=1039/fp strict=267/fp vocab=75/fn=376
match the Dec 31 calibration run, not the Dec 29 headline; hash +
counts only, no filenames/items). It carries per-image bootstrap
95% CIs: strict precision [0.7755, 0.8134], recall
[0.7160, 0.7519]. Dec 29 headline per-image rows remain
owner-local, so per-image
bootstrap CIs from this run are not published here; only the
aggregate counts/bins above are recorded. AI probe still pending
Render resume Jan 1, 2027.
