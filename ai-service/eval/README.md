# Recommender evaluation

Run the offline harness:

```powershell
cd mealmate/ai-service
.\.venv\Scripts\python.exe eval/run_eval.py
```

Outputs:

- `reports/eval_results.json` — raw metrics per strategy
- `reports/eval_report.md` — paper-ready Markdown table

## What it measures

We use a leave-one-out pantry-completion proxy: for each recipe in the corpus
we sample 30 % of its ingredients as the user pantry, ask each strategy
(`tfidf` / `lsa` / `collab` / `hybrid`) for its top-10 predictions, and check
whether the held-out recipe re-appears.

The collaborative strategy additionally receives one synthetic "liked" recipe
drawn from a tag-matched neighbour, simulating a user with at least one
previous like.

Metrics: **Recall@5**, **Recall@10**, **Mean Reciprocal Rank (MRR)**,
**NDCG@10**, and **median request latency**.

## Limitations

This is an offline proxy — the synthetic pantry comes from the held-out
recipe itself, which biases the lexical signal upward. The intended use of
the harness is to track *relative* improvement from adding the LSA and
collaborative signals to the TF-IDF baseline, and to set a sanity-check
baseline before any online A/B test.

## Labeled retrieval + safety evaluation

```powershell
.\.venv\Scripts\python.exe eval/run_ai_eval.py
```

Scores semantic search, hybrid recommendation and similar-recipe
lookup against `datasets/ai_eval_dataset.json` over the expanded
134-recipe corpus (below): precision@5/@10, ceiling-normalized
precision@5 [raw P@5 as a share of the highest P@5 the label-set
sizes allow; 1.0 means the top 5 held every labeled relevant recipe
it could hold], recall@10, MRR, hit@5, median/p95 in-process
latency, plus safety checks (dietary/allergen cases,
ingredient-matching pairs). Outputs `reports/ai_eval_results.json`
and `reports/ai_eval_report.md`. Current dataset (Dec 27, 2026):
75 search / 42 recommend / 42 similar cases, 18 dietary cases,
56 ingredient-matching pairs. Dec 27, 2026 run: search P@5 0.3787
(ceiling-normalized 0.6593), hit@5 0.9467, MRR 0.8446; recommend
P@5 0.4333 (ceiling-normalized 0.7008), hit@5 1.00, MRR 0.9484;
similar P@5 0.3905 (ceiling-normalized 0.4992), hit@5 0.8810,
MRR 0.7226 (before the Dec 27 similar-ranking change below);
allergen violations 0/272, dietary-tag violations 0/90.
One author labeler, 1-8 relevant recipes per case, no user
interaction data — a regression signal, not an absolute quality
claim. (The earlier 50/30/30-case bundled-corpus run is superseded
by the expanded-corpus runs below.)

## RAG grounding / hallucination evaluation

```powershell
.\.venv\Scripts\python.exe eval/eval_rag.py
```

Eight hand-written pantry scenarios (including vegan and vegetarian
requests) through the RAG suggest path: context precision (share of
retrieved recipes sharing a pantry ingredient), allergen safety
(product whole-word allergen semantics), and groundedness — the share
of corpus dish names mentioned in the generated suggestion that were
actually retrieved; a named dish retrieval never supplied counts as a
hallucinated dish name. Outputs `reports/rag_eval_results.json` and
`reports/rag_eval_report.md`. Dec 24, 2026 run (no LLM key configured,
so the local fallback suggestion text was measured, not Gemini):
context precision 1.00, allergen safety 1.00, groundedness 1.00,
0 hallucinated dish names, retrieved recipe named in 8/8 scenarios.
Invented ingredients, quantities or nutrition claims in prose are not
measured; 8 scenarios over 64 recipes are a regression signal only.

## Expanded corpus (Dec 24, 2026)

`eval/build_corpus.py` merges the bundled 64 recipes with the 70 library
seed recipes in `server/src/scripts/libraryRecipes*.json`, deduplicated by
id/title (0 duplicates found), into `datasets/corpus_expanded.json`
(134 recipes). The live library's remaining recipes are not in the seed
files, so they are not in the corpus — nothing was invented or dropped to
hit a round number. `run_ai_eval.py` now defaults to this corpus
(`--corpus bundled` for the old 64; library labels then fail validation).
Labels were extended blind (from titles/tags/ingredients, before running
the expanded eval): existing cases gained matching library recipes, plus
search-51..65, rec-31..36, sim-31..36 (65/36/36 cases). Broad queries now
have up to 8 relevant recipes, so the report prints each task's P@5
ceiling [the highest precision@5 the label-set sizes allow].

Dec 24, 2026 run, before → after the search ranking tweak (TF-IDF/LSA
0.5/0.5 → 0.65/0.35 plus exact title/tag/cuisine term boosts in
`app/recommender.py`): search P@5 [share of top-5 that are labeled
relevant] 0.3569 → 0.3846 (ceiling 0.6615), hit@5 [a relevant result in
the top 5] 0.9077 → 0.9692, MRR [mean reciprocal rank of the first
relevant result] 0.8090 → 0.8313, recall@10 [share of labeled relevant
recipes found in the top 10] 0.7187 → 0.7318. Gains held on both odd/even
case halves and on original-50/new-15 subsets; neighbouring parameters
form a plateau, but the parameters were still selected on this same eval,
so treat the delta as a regression signal, not an unbiased estimate.
Recommend P@5 0.4222 (ceiling 0.65), similar P@5 0.4389 (ceiling 0.8222);
allergen violations 0/223, dietary-tag violations 0/50.

Dec 27, 2026 expansion: search-66..75, rec-37..42, sim-37..42 added
(labels written from corpus titles/tags/ingredients before running
the ranker on the new cases), ingredient-match cases ing-33..56
(allergen derivatives — lactose/whey/ghee/albumin/seitan — alternative
names — groundnut/prawn/tahini/shoyu — and safe compounds —
sunflower seed butter, butter beans, cream of tartar, coconut
yogurt, vegan cheese; the matcher in `app/_text.py` was fixed where
the new cases exposed misses), and dietary cases diet-13..18
(conflicting allergy + diet + pantry constraints). The report now
also prints ceiling-normalized P@5 per task and per baseline.
Dec 27 run (75/42/42 cases): search P@5 0.3787
[share of top-5 labeled relevant] / ceiling-normalized 0.6593,
hit@5 0.9467, MRR 0.8446, recall@10 0.7285; recommend P@5 0.4333 /
0.7008, hit@5 1.00, MRR 0.9484; similar P@5 0.3905 / 0.4992,
hit@5 0.8810, MRR 0.7226 (pre-change; see below); allergen
violations 0/272, dietary-tag
violations 0/90, ingredient-match FP/FN rates 0. The new search
cases are harder (search-68/69 returned no labeled relevant recipe
in the top 5), so headline numbers are not directly comparable to
the Dec 24 run — that is the point of adding them.

## Duplicate scan

`eval/duplicate_recipes.py` compares title/ingredient similarity over the
70 library seeds (add `--expanded` for all 134). Dec 24, 2026: 0 exact
id/title duplicates in either scope, so no seed file was changed. Closest
library pair: Polish pierogi ~ Russian vareniki (ingredient Jaccard
0.737) — regional variants, kept. In the expanded corpus the same dish
exists under both bundled and library names (Ratatouille ~ French
Ratatouille, Pad Thai ~ Thai Vegetarian Pad Thai, Shakshuka ~ Israeli
Shakshuka, Tabbouleh ~ Lebanese Tabbouleh); reports in
`reports/duplicate_recipes*.md`.

## Gemini-generated response evaluation

`eval/eval_gemini.py`: 8 fixed scenarios, hard cap 12 generations,
groundedness/allergen/latency scoring without an LLM judge. Measured
Dec 24, 2026 by the project owner locally (key in local `.env`, not
committed; model `gemini-3.5-flash-lite`, 8 calls at temperature 0):
**mean groundedness 1.0** (every corpus dish named was one retrieval
supplied), 0 hallucinated dish names, a retrieved dish named in 8/8
scenarios, 0 unsafe (allergen) recommendations, median latency
1810.2 ms. See `reports/gemini_eval_report.md` and
`reports/gemini_eval_results.json` (summary only; per-scenario rows
were not retained). Limits: 8 fixed scenarios is a regression signal,
not a quality claim, and invented ingredients/quantities in prose are
not measured. An earlier run with `GEMINI_MODEL=gemini-1.5-flash`
failed all 8 calls (404 model not found) and is not a result.

## Complete live library (Dec 25, 2026)

`eval/eval_live_library.py` snapshots the complete live library from the
public API (`GET /api/recipes?limit=100` — limit=200 is rejected, max
100; paged until the API total is collected) into
`datasets/corpus_live99.json` (99 recipes, 56 cuisines on Dec 25, 2026)
and derives every case programmatically (`datasets/live99_cases.json`):
cuisine/tag search (74 cases), ingredient-token search (40), half-
ingredient pantry recommend (one per recipe, 99), same-cuisine+shared-tag
similar (54), plus allergen/dietary safety counts. No human labels are
claimed; the rules and limits are printed in
`reports/live99_eval_report.md`. Dec 25, 2026 run: metadata search P@5
[share of top-5 labeled relevant] 0.60 (ceiling 0.6649), hit@5 [a
relevant result in the top 5] 0.9865; ingredient search P@5 0.98,
hit@5 1.0; pantry recommend hit@5 1.0, MRR [mean reciprocal rank of the
first relevant result] 0.9798; similar hit@5 0.7407. Allergen violations
0/304; dietary-tag violations 2/20 (missing vegan tags on dal-bhat and
gundruk, not animal ingredients). The keyword baseline beats semantic
search on metadata queries (0.6216 vs 0.60 P@5) — expected, those words
are indexed verbatim. Re-run with `--fetch` to refresh the snapshot;
without it, the committed snapshot is used. This adds full-library
coverage; the hand-labeled harness above remains the relevance signal.

## Expanded harness + baseline comparison (Dec 25, 2026)

`eval/eval_expanded.py`: 48 synthetic cases (12 each chat grounding /
meal plan / recipe generation / pantry photo) scoring hallucinated
dishes, invented ingredients, quantity/nutrition/instruction
plausibility, dietary compliance, plan coverage/variety, and
photo-item precision/recall. Dec 27, 2026 the scorer also gained
substitution-safety checks (a suggested swap must not break the
dietary/allergen rules or leave the allowed list), extended
nutrition plausibility (single-macro-vs-total, saturated-fat/sugar
subset rules, sodium/fiber/cholesterol ceilings), and
instruction-ingredient consistency scoring (instructions naming
unlisted foods fail; listed-but-unmentioned coverage is scored),
each reported as a per-case hallucination sub-score. Every failure
now records its exact check and detail (`failure_reasons` /
`failed_checks`, aggregated into top-level `failures` and a
Failures section in the report), so a summary-only copy still shows
why a case failed. The Dec 26 gen-05 failure was initially
unrecoverable from the committed summary; the owner's checkpoint
(Dec 27, 2026) showed its only violation was the scorer flagging
"* 100g tofu, crumbled" — tofu was allowed, "crumbled" was not a
known descriptor. Scorer fixed (bullet/quantity strip + descriptor)
with the exact line as a regression test; as-run stays 47/48. Mock
48/48 (harness validation, not a
model result). Live Dec 26, 2026 (scorer-fixed harness, 9bcc139):
**47/48 passed** [cases passing every check for their category],
median 1108.78 ms [typical call time] — chat 12/12, meal plan
12/12, pantry 12/12 precision/recall 1.0 [every listed item
expected / every expected item found; synthetic text, not images,
so not a vision score], recipe generation 11/12 [strict
all-or-nothing 20-ingredient list, not a safety rate; only gen-05
failed]. Earlier same-day runs passed 33/48 twice because the
scorer flagged allowed ingredients with descriptors/plurals/staples
("lentils, rinsed", "Water as needed") and safe compounds (peanut
butter, plant milks), and the meal-plan prompt gave only a bare
dietary label; scorer normalization + spelled-out forbidden terms
fixed that, so the rise is mainly a measurement fix, not a proven
model improvement. An earlier same-day 24/48 run was
harness-flawed and is superseded — see
`reports/expanded_eval_live_report.md`. Live runs pace 5 s between calls
(12/min, under the 15/min free-tier cap; `--delay-seconds` to
change), checkpoint after every case
(`reports/expanded_eval_live_checkpoint.json`, resume by re-running
the same command, `--fresh` to restart), and retry once after 35 s
on a quota error.
`eval/baseline_compare.py`: keyword vs semantic vs hybrid-RRF on the
65 labeled queries (hybrid P@5 0.3908, hit@5 0.9846, MRR 0.8669;
see `reports/baseline_compare_report.md`). Methodology/limitations:
`docs/EVALUATION_METHODOLOGY.md`.

## Real-photo pantry-vision evaluation (image-level ingredient classification)

Task definition: a set of ingredient names per image — **not**
object detection, quantity estimation, or complete inventory
accuracy (three apples + one tomato = two labels). The scorer
loads each dataset's own vocabulary from its COCO categories /
YOLO names and folds synonyms/plurals only into that vocabulary
(fixed Dec 28, 2026; before that every dataset was scored against
AICook's 30 classes, so cross-dataset vocabulary figures below are
invalid/withdrawn and strict/recall provisional; re-scoring is
impossible — all datasets shared one checkpoint file, each
`--fresh` run overwrote the previous dataset's predictions, and no
per-case rows survive for the cross-dataset runs, so corrected
figures need fresh live runs. Checkpoints are now per-dataset). Every run records dataset
name/provenance, model, prompt sha256, eval code commit, seed,
vocabulary, normalization rules, planned/completed/failed counts,
and per-image bootstrap 95% CIs.

`eval/eval_vision.py`: 30-image deterministic sample (seed 42) of
AICook v1 — 516 real fridge photos, 30 ingredient classes, MIT
licence (Karel Cornelis, Roboflow Universe
`karel-cornelis-q2qqg/aicook-lcv4d`) — scored through the same
`app.vision.parse_image` logic as `POST /pantry/vision`:
precision [share of named items actually labelled] / recall [share
of labelled items named] / F1, micro + macro, strict and
30-class-vocabulary-filtered precision (Gemini may correctly name
visible items outside the 30 labelled classes).

Download blocker (verified Dec 26, 2026): Roboflow's export API
requires a free account API key even for this public MIT dataset —
unauthenticated export returns 401 "This method requires your API
key" — so no images are committed. Owner, once:

```powershell
$env:ROBOFLOW_API_KEY = "<free Roboflow key>"
.\.venv\Scripts\python.exe eval/eval_vision.py --download-aicook
.\.venv\Scripts\python.exe eval/eval_vision.py   # mock, no quota
$env:GEMINI_API_KEY = "<key from ai-service/.env>"
.\.venv\Scripts\python.exe eval/eval_vision.py --live --confirm-quota
```

Images land in `eval/datasets/aicook/` (gitignored, licence note
written alongside). Live = 30 calls default (hard cap 120), 5 s
pacing, per-image checkpoint/resume (one checkpoint file per dataset; `--fresh` clears only that dataset's). `--limit N` (alias
`--sample N`) raises the sample up to the cap, and `--stratified`
draws it proportionally from label-count strata (1-2 / 3-5 / 6+
labelled items, seed 42) so sparse and dense photos are both
represented; the sampling method and strata counts are recorded in
the results. Mock echoes ground-truth labels and validates
loading/sampling/scoring only — not a model result. Limits: one
fridge, fixed camera, 30 classes.
Live-run Dec 27, 2026 by the owner
(`GEMINI_VISION_MODEL=gemini-3.5-flash-lite`,
`--live --confirm-quota --limit 120 --stratified`, 120 images,
seed 42, strata all '6+ labels'):
strict precision 0.7461 [share of all named items actually
labelled], vocabulary precision 0.9517 [share of named items
within the 30-class vocabulary actually labelled], recall 0.7102
[share of labelled items named — about 29% missed], strict F1
0.7277 / vocabulary F1 0.8134 [combined precision/recall scores];
counts tp=1005, fp strict=342 / fp vocab=51, fn=410 [correctly
named / named but not labelled / labelled but missed]. The strict
figures were re-scored Dec 27, 2026 from the resumed checkpoint
of the same run (no new Gemini calls) — same predictions, not a
new model run; 291 of the 342 strict false positives were items
outside the 30 classes, possibly correctly named but unlabelled. One fridge, fixed camera, one
run — a regression signal, not general fridge performance. The
earlier 30-image run scored 0.9569/0.7093/0.8147, so the larger
sample confirms the estimate, not an improvement.
Report: `reports/vision_eval_live_report.md`. The high precision /
low recall shape motivated a Dec 27, 2026 `parse_image` prompt
change (systematic shelf-by-shelf scan, door/crisper/edge pass,
partially visible items included at lower confidence, with an
explicit do-not-guess precision guard); the owner re-ran the
30-image sample and the 120-image stratified sample afterwards
with recall essentially unchanged (0.7093, then 0.7102), so no
recall improvement is claimed. A further prompt revision (category
checklist pass, similar items kept as separate entries, explicit
"do not stop at a short list") was then measured fresh on the same
sample Dec 27, 2026 and was worse on every metric: recall 0.6834
[share of labelled items named], strict precision 0.6962 [share of
all named items actually labelled], vocabulary precision 0.9425,
counts tp=967, fp strict=422 / fp vocab=59, fn=448. It was
reverted; the shelf-by-shelf prompt above is restored. No recall
improvement is claimed.

Second dataset Dec 28, 2026 (generalization check): Fridge
detection merged v1 (`--dataset-dir
eval/datasets/fridge-detection-merged`, 120 stratified images,
strata 15/45/60, 0 SHA-256 duplicates vs AICook, provenance/
multi-kitchen unproven): strict precision 0.3049 [share of all
named items labelled], vocabulary precision 0.6974 [invalid: AICook vocabulary, withdrawn], recall
0.6783 [share of labelled items named], counts tp=544, fp
strict=1240 / fp vocab=236, fn=258. Sparse labels (6.7 labelled
items/image vs AICook's 11.8; model named 14.9/image; 1,004 of
1,240 strict false positives outside its ~20 classes) mean strict
precision there mostly measures label completeness — not
comparable with AICook's 0.7461. Vocabulary figure invalid/withdrawn; re-scoring impossible (shared checkpoint overwritten), strict/recall provisional. Report:
`reports/vision_eval_live_report.md` (second-dataset section);
headline figures remain AICook's.

Third dataset Dec 28, 2026 (denser-label generalization check):
fridge-object v1 (`--dataset-dir eval/datasets/fridge-object`,
7,358 images, 76,800 annotations, 10.44 annotations/image,
CC BY 4.0, 120 stratified images, strata 4/24/92, 0 SHA-256
duplicates vs AICook and the merged set, provenance/multi-kitchen
unproven): strict precision 0.4869 [share of all named items
labelled], vocabulary precision 0.8271 [invalid: AICook vocabulary, withdrawn], recall 0.3618 [share of
labelled items named — about 64% missed], counts tp=373, fp
strict=393 / fp vocab=78, fn=658. Dense labels (8.6 scored
labelled items/image vs merged 6.7; model named only 6.4/image
vs 11.2 on AICook) mean sparse labels do not explain the recall
collapse vs AICook's 0.7102 — genuinely worse on this dataset, or
label granularity/definitions differ inseparably. No
generalization claim; headline figures remain AICook's,
one-fridge only.

Canonical-name prompt re-run Dec 28, 2026 (partial): fridge-object
120/120 strict precision 0.5013 [share of all named items labelled;
was 0.4869], recall 0.3637 [share of labelled items named; was
0.3618], vocab precision invalid/withdrawn [scorer bug], counts tp=375, fp
strict=373 / fp vocab=83, fn=656 — tiny gain, within noise, recall
collapse not fixed. AICook incomplete 103/120 (vision unavailable,
no report); prompt kept pending AICook re-run.

Strict precision [every named item counts] is reported beside
vocabulary precision [only this dataset's labelled classes count] in the
per-case rows, the aggregate (micro + macro, with raw tp/fp/fn
counts [correctly named / named but not labelled / labelled but
missed]) and the Markdown report, so the vocabulary view never
stands alone. Each run also writes
`reports/{vision_eval|vision_eval_live}_per_image_anonymized.json`:
one row per image with only a truncated SHA-256 hash of the image
id plus tp/fp/fn counts — no filenames, no item names — sorted by
hash. That is the publishable/committable per-image file; the full
`*_results.json` (filenames + item lists) stays local. The hash is
pseudonymous, not anonymous against a dataset holder, who could
hash known filenames and match rows back — hence counts only.

## Similar-recipe ranking + held-out freeze (Dec 27, 2026)

`eval/freeze_heldout.py` froze a deterministic dev/held-out split
(`datasets/heldout_split.json`, sha256 manifest in
`datasets/heldout_manifest.json`; `--check` fails on drift):
held-out iff `sha256(section:case_id) % 4 == 0` -- 266 dev / 75
held-out across the labeled datasets (similar 32/10, search 55/20;
the 12 pantry-photo cases landed 12/0 by hash luck). Tune on dev
only, report held-out once per change. Parameters chosen before
the freeze (Dec 24 search weights) saw all cases, so held-out is
not pristine for them.

Similar ranking (`RecommenderService.similar`, tfidf strategy) now
adds tag-set Jaccard x0.15 + title-token Jaccard x0.20 + same-cuisine
0.05 to the TF-IDF cosine (curated tags/title/cuisine were diluted
by double-weighted ingredients). First weights (tag x0.10 + cuisine
0.05) were selected Dec 27, 2026 on the 32 dev cases only: dev P@5
[share of top-5 labeled relevant] 0.3750 -> 0.4437, hit@5 0.8438 ->
0.9688; held-out 10, reported once: P@5 0.4400 -> 0.4000 (down),
MRR 0.6567 -> 0.7417 (up) -- a small-sample wash. Re-tuned the same
day, again dev only (grid over tag/cuisine/ingredient/title;
ingredient Jaccard did not help): tag 0.15 / cuisine 0.05 / title
0.20, the plateau centre rather than the grid peak. Dev P@5
0.4437 -> 0.4625, hit@5 0.9688 -> 1.0000, MRR [mean reciprocal
rank of first relevant, top 10] 0.8240 -> 0.8172, recall@10
0.6501 -> 0.6725, both dev halves gaining on P@5. Held-out 10,
reported once after choosing, not iterated against: P@5 0.4000 ->
0.4200, hit@5 0.9000 unchanged, MRR 0.7417 -> 0.8000, recall@10
0.6975 -> 0.7108 -- directionally better, but 0.02 P@5 is one
extra labeled-relevant recipe in a top 5 across 10 cases, so this
is not proof of a held-out gain. All 42 cases (`run_ai_eval.py`):
P@5 0.3905 -> 0.4524 (ceiling-normalized 0.4992 -> 0.5814), hit@5
0.8810 -> 0.9762, MRR (top 5) 0.7226 -> 0.8091.
Search/recommend unchanged.

## Baseline statistics (Dec 27, 2026)

`eval/baseline_compare.py` now runs on all 75 queries with a pure
TF-IDF ranker added, bootstrap 95% CIs [interval from resampling
queries with replacement 10,000 times] on every metric, and paired
comparisons (mean difference, CI, sign-flip permutation p
[share of random sign flips at least as extreme], win/tie/loss).
Keyword P@5 0.3600, TF-IDF 0.3493, semantic 0.3787, hybrid-RRF
0.4000. Semantic minus keyword P@5 +0.0187, CI [-0.0267, 0.0667],
p=0.4473 -- not significant; semantic minus TF-IDF +0.0293,
CI [-0.0107, 0.0693], p=0.186 -- not significant. Multiple-
comparison correction over all 16 paired comparisons (4 ranker
pairs x 4 metrics; Holm step-down and Bonferroni, recomputed from
the reported permutation p-values -- adjusted p [raw p made
stricter for running 16 tests at once]) leaves exactly one
significant result: hybrid minus keyword MRR +0.0919, raw
p=0.0011, Holm p=0.0176, Bonferroni p=0.0176. The other raw
p < 0.05 results do not survive correction: hybrid minus keyword
P@5 +0.0400, raw p=0.0078, Holm p=0.1170; hybrid minus semantic
recall@10 +0.0368, raw p=0.0167, Holm p=0.2338; hybrid minus
semantic MRR +0.0589, raw p=0.0176, Holm p=0.2338. Honest read:
75 queries cannot distinguish semantic from keyword/TF-IDF on
P@5, and after correction the only supported claim is the
hybrid's MRR edge over keyword -- the hybrid P@5 and
hybrid-over-semantic gains are suggestive, not established.
Report: `reports/baseline_compare_report.md`.

## Recipe depth + verifier evaluation (Dec 27, 2026)

`eval/eval_recipe_depth.py`: quantity/nutrition/instruction depth
checks in `eval_expanded.py` (unit conversion, dual-unit agreement,
per-serving amounts, macro-derived calories within 20% of stated,
fiber/sugar subset rules, sodium mg-vs-g, summed step durations vs
stated total with passive time excluded, C/F pairs, step quantities
vs the list) measured on the 82 library source recipes and labelled
single-field corruptions of them. Clean false flags 0/82 (old
plausibility checks also 0/82 after nutrition-line scoping fixed
ingredient numbers being read as nutrients). Detection, old ->
depth: fiber-above-carbs 0.02 -> 1.0, sodium mg-as-g 0.0 -> 1.0,
step duration beyond stated total 0.0 -> 1.0, C/F mismatch
0.0 -> 1.0, step quantity 5x listed 0.0 -> 1.0, quantity x10
0.03 -> 0.50, salt x20 0.0 -> 0.45, protein x3 0.30 -> 0.65,
servings x8 0.0 -> 0.21. Deterministic nutrition estimator vs
stated nutrition: median absolute % error [typical relative miss]
calories 30.0%, protein 48.6%, carbs 41.9%, fat 32.3%; within 25%
for only 36.6% of recipes on calories -- the fallback estimator is
rough, measured here rather than assumed. Stated values are author
estimates, not lab truth. Report: `reports/recipe_depth_report.md`.

`eval/eval_verifier.py`: 60 hand-labeled verification cases
(`datasets/verifier_cases.json`) against the deterministic pass.
First run: flag precision 1.0 / recall 0.696 [share of flags that
should flag / share of should-flag cases flagged], allergen
precision 0.794 / recall 0.931. Fixes from the failures
(safe-compound allergen stripping, derivative keywords whey/
seitan/shoyu/albumin, narrow title-claim/protein coherence,
no-cooking-verb score) brought the labelled set to 1.0/1.0 on both,
dev and held-out, with all 82 source recipes still verifying
clean. Author-labelled regression set, not independent proof;
subtler coherence remains the Gemini pass's job. Report:
`reports/verifier_eval_report.md`.

`eval/eval_gemini_verifier.py` (Gemini pass separately): mock
60/60 harness validation, then live Dec 27, 2026 (owner,
`--live --confirm-quota --max-calls 60`, on 0c08411): full
60/60 cases, 44 Gemini calls (16 deterministically rejected
cases short-circuit), tp=23 fp=1 fn=0, flag precision 0.9583
[share of flags that should flag] / recall 1.0 [share of
should-flag cases flagged], AI-unavailable 0. Sole false
positive alg-05 (allergen, needs_review, score 70).
Author-labelled, regression signal only; supersedes the
earlier 14/60 subset (1.0/1.0). Report:
`reports/gemini_verifier_eval_report.md`.
`eval/eval_variability.py`: mock 3x48 harness validation, then
live Dec 31, 2026 (owner, `--live --confirm-quota --repeats 2
--cases 48 --max-calls 96`, on 71407a7, after assistant
self-checks df1e3db): 2 repeats x 48 cases (96 calls), 45/48
passing each repeat, pass-rate mean 0.9375 [average share passing
per repeat], stdev 0.0 [spread across repeats], flipping 0 [no
case changed outcome between repeats]. Unanimous fails plan-05,
plan-09, gen-01; failed-check frequency dietary_allergen 4,
invented_ingredients 2. Up from 43/48 (mean 0.8958, fails
plan-04/plan-10/gen-03/gen-05/gen-09) on Dec 27, 2026, but the
failing set changed entirely — directional stability signal only,
not proof of improvement. Temperature 0, author-labelled, spread
from 2 repeats only. Report:
`reports/variability_eval_report.md`.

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

Recall prompt revision Dec 29, 2026 was measured Dec 30, 2026 and
**reverted**: fridge-object recall 0.3831->0.4006 [share of labelled
items named] but strict precision 0.5563->0.5092 [share of all named
items labelled, -0.0471 material] and strict F1 0.4538->0.4484;
AICook recall 0.7357->0.7512 but strict precision 0.8101->0.7892 and
strict F1 0.7711->0.7697. Prompt sha256 cfc846d3...; full counts,
macro figures and calibration bins in
`reports/vision_eval_live_report.md`. The Dec 29 prompt is restored
and Dec 29 figures remain the headline. Calibration showed
model-reported confidence is overconfident / poorly calibrated
(AICook 0.6-0.8 bin only 0.3692 labelled, 0.8-1.0 bin 0.8193;
fridge-object calibration partial, 23/120 rows), so confidence is
an uncalibrated flag, not a probability. Retained-prompt
calibration Dec 31, 2026 (AICook fresh 120/120, prompt sha256
401f7908...): strict precision 0.7956 [share of all named items
labelled], recall 0.7343 [share of labelled items named], counts
tp=1039 fp strict=267/fp vocab=75 fn=376; bins 0.3-0.6: 0/1,
0.6-0.8: 5/15 labelled (0.3333), 0.8-1.0: 1034/1290 (0.8016).
Uncertain threshold raised 0.6 -> 0.8 on that basis (only 16/1306
predictions below 0.8). Per-image anonymized file
`vision_eval_live_per_image_anonymized.json` is owner-local, not
committed. Dec 29 figures remain the headline.

Independent human rating (Dec 30, 2026): Binish Kunwar, blind to
expected labels/author ratings/rank, 333/333 rows over 75 searches —
agreement 0.7958 (265/333) [share matching expected labels], kappa
0.5907 [agreement above chance], precision@5 0.5191 [mean per-query
share judged relevant]; vs author on 144 overlap rows agreement
0.8611 (124/144), kappa 0.6965. Report + rated CSV:
`reports/independent_human_eval_results.md`,
`reports/independent_human_eval_rated.csv`. One evaluator, not a panel.
