# Pantry-vision live evaluation (AICook, Dec 27, 2026)

> **Correction (Dec 28, 2026):** the scorer (`eval_vision.py`) scored
> every dataset against AICook's 30-class vocabulary and folded names
> onto AICook classes. AICook figures below are unaffected. The
> Fridge detection merged, fridge-object, and canonical-name
> vocabulary precision/F1 figures are **invalid and withdrawn** as
> comparable numbers; their strict precision/recall are provisional
> (AICook folding could change true-positive matching). Recalculation
> from these committed summaries is not possible — per-image
> predictions/expected labels and full vocabularies are owner-local.
> The fixed scorer loads each dataset's own vocabulary, but
> re-scoring these runs is **impossible** (checked Dec 28, 2026):
> every dataset shared one checkpoint file
> (`vision_eval_live_checkpoint.json`), each `--fresh` run overwrote
> the previous dataset's saved predictions, and no per-case rows for
> Fridge detection merged or fridge-object survive locally — only
> the interrupted AICook checkpoint (103/120 rows) remains.
> Corrected cross-dataset figures require fresh live runs.
> Checkpoints are now per-dataset
> (`vision_eval_live_<dataset>_checkpoint.json`; AICook keeps the
> legacy filename) so this cannot recur. This benchmark is
> image-level ingredient
> classification (set of names per image), not object detection,
> quantity estimation, or complete inventory accuracy.

Owner ran `eval/eval_vision.py --live --confirm-quota --limit 120
--stratified` locally (shelf-by-shelf prompt, restored — see below) with `GEMINI_VISION_MODEL=gemini-3.5-flash-lite`
on a 120-image stratified sample (seed 42; strata {'6+ labels': 120},
so every sampled photo was dense) of AICook v1 — 516 real fridge
photos, 30 ingredient classes, MIT licence (Karel Cornelis, Roboflow
Universe `karel-cornelis-q2qqg/aicook-lcv4d`; images not committed).
Scored through the same `app.vision.parse_image` logic as
`POST /pantry/vision`.

- Images evaluated: 120
- Counts: tp=1005 [correctly named labelled items],
  fp strict=342 [named items not labelled, counting every named
  item], fp vocab=51 [named items not labelled, counting only
  AICook's 30 classes], fn=410 [labelled items missed]
- Precision (micro, strict) 0.7461 [share of all named items that
  were actually labelled], recall 0.7102 [share of labelled items
  that were named — about 29% of labelled items were missed],
  F1 0.7277 [combined precision/recall score]
- Precision (micro_vocab) 0.9517 [share of named items, within
  AICook's 30-class vocabulary, that were actually labelled],
  recall 0.7102 [same labelled items missed], F1 0.8134
  [combined precision/recall score]
- Macro (per-image average) strict: precision 0.7487, recall
  0.7119, F1 0.7286; macro vocab: precision 0.9538, recall
  0.7119, F1 0.8110 [each image weighted equally instead of
  each item]
- Median latency 2831.88 ms [typical call time]

Earlier 30-image run (same day): precision 0.9569, recall 0.7093,
F1 0.8147 — the larger sample confirms the estimate, not an
improvement.

Limits: one fridge, fixed camera, 30 classes, 120 images, one run.
Micro_vocab filters named items to the 30 labelled classes, so
correctly named items outside that vocabulary do not count against
vocab precision — that is why strict precision (0.7461) is much
lower than vocab precision (0.9517): 291 of the 342 strict false
positives were items outside the 30 classes, which may have been
correctly named but unlabelled. The strict figures were re-scored
on Dec 27, 2026 from the resumed checkpoint of this same run (no
new Gemini calls), so they describe the same predictions, not a
new model run or an improvement.
Per-image rows remain on the owner's machine; only this summary is
committed. A regression signal, not general fridge performance.

## Reverted category-checklist revision (fresh run, Dec 27, 2026)

Owner re-ran the same sample with `--fresh` after adding a category
checklist / no-merge / do-not-stop prompt revision. It was worse on
every metric: counts tp=967, fp strict=422 / fp vocab=59, fn=448;
strict precision 0.6962 [share of all named items actually labelled],
recall 0.6834 [share of labelled items named], strict F1 0.6897;
vocabulary precision 0.9425, F1 0.7923 [combined scores]; macro
strict 0.6999/0.6858/0.6917, macro vocab 0.9433/0.6858/0.7877;
median latency 3103.88 ms [typical call time]. Versus the restored
prompt above: recall -0.0268, strict precision -0.0499. The revision
was reverted Dec 27, 2026; headline figures are the restored
prompt's. One run each, so this is a regression signal, not proof
the checklist caused the drop — but there is no measured gain to
keep it.

## Second dataset: Fridge detection merged v1 (fresh run, Dec 28, 2026)

Owner downloaded Fridge detection merged v1 COCO (Roboflow Universe
`recipe-recomendation-app/fridge-detection-merged`, CC BY 4.0 as
stated on the dataset page; 1,831 images, 1,824 labelled, ~20
ingredient classes; images not committed) and verified **0 SHA-256
duplicates against AICook**, so this is not the same photos
re-scored. Provenance is not documented on the dataset page, so
multi-kitchen coverage is plausible but **unproven**. Owner ran
`eval/eval_vision.py --dataset-dir
eval/datasets/fridge-detection-merged --live --confirm-quota
--limit 120 --stratified --fresh` (restored shelf-by-shelf prompt,
`gemini-3.5-flash-lite`; strata {'1-2 labels': 15, '3-5 labels':
45, '6+ labels': 60}, seed 42).

- Counts: tp=544 [correctly named labelled items], fp strict=1240
  [named items not labelled, counting every named item], fp
  vocab=236 [named items not labelled, counting only AICook's classes — scorer bug, see correction], fn=258 [labelled items missed]
- Precision (micro, strict) 0.3049 [share of all named items that
  were actually labelled], recall 0.6783 [share of labelled items
  named — about 32% missed], F1 0.4207 [combined precision/recall
  score]
- Precision (micro_vocab) 0.6974 [share of named items, within
  AICook's vocabulary — invalid, see correction, that were actually labelled], recall
  0.6783, F1 0.6877 [combined score]
- Macro (per-image average) strict: precision 0.3355, recall
  0.7013, F1 0.4215; macro vocab: precision 0.9124, recall
  0.7013, F1 0.7185 [each image weighted equally]
- Median latency 2536.17 ms [typical call time]

Sparse-label caveat (why strict precision is not comparable with
AICook's 0.7461): this sample averages only 6.7 labelled items per
image (802 labelled / 120) against AICook's 11.8, while the model
named 14.9 items per image (1,784 / 120) against 11.2 on AICook.
1,004 of the 1,240 strict false positives were outside this
dataset's ~20 classes. With labels this sparse, strict precision
mostly measures label completeness, not recognition accuracy —
many "false positives" may be visible items nobody labelled.
Vocabulary precision here was scored against AICook's classes,
not this dataset's, so it is invalid and withdrawn (correction
above); no comparable vocabulary figure exists; re-scoring is impossible (checkpoint overwritten, see correction) and a fresh live run would be needed. Recall 0.6783 is close to AICook's 0.7102.
Headline figures above remain the AICook run's; this section is a
generalization check, not a replacement estimate. Per-image rows
remain on the owner's machine.

## Third dataset: fridge-object v1 (fresh run, Dec 28, 2026)

Owner downloaded fridge-object v1 COCO (Roboflow Universe
`fridgeingredients/fridge-object`, CC BY 4.0; 7,358 images,
76,800 annotations, averaging 10.44 annotations per image;
images not committed) and verified **0 SHA-256 duplicates against
both AICook and Fridge detection merged**, so these are not the
same photos re-scored. Provenance/multi-kitchen coverage is not
documented in the summary supplied, so that remains **unproven**.
Owner ran `eval/eval_vision.py --dataset-dir
eval/datasets/fridge-object --live --confirm-quota --limit 120
--stratified --fresh` (restored shelf-by-shelf prompt,
`gemini-3.5-flash-lite`; strata {'1-2 labels': 4, '3-5 labels':
24, '6+ labels': 92}, seed 42).

- Counts: tp=373 [correctly named labelled items], fp strict=393
  [named items not labelled, counting every named item], fp
  vocab=78 [named items not labelled, counting only AICook's classes — scorer bug, see correction], fn=658 [labelled items missed]
- Precision (micro, strict) 0.4869 [share of all named items that
  were actually labelled], recall 0.3618 [share of labelled items
  named — about 64% missed], F1 0.4151 [combined precision/recall
  score]
- Precision (micro_vocab) 0.8271 [share of named items, within
  AICook's vocabulary — invalid, see correction, that were actually labelled], recall
  0.3618, F1 0.5034 [combined score]
- Macro (per-image average) strict: precision 0.4830, recall
  0.3473, F1 0.3747; macro vocab: precision 0.7816, recall
  0.3473, F1 0.4531 [each image weighted equally]
- Median latency 2468.23 ms [typical call time]

Dense-label reading (honest): unlike Fridge detection merged,
sparse labels do not explain this result. The dataset averages
10.44 annotations per image; in the scored sample that is 8.6
labelled items per image (1,031 / 120; annotations can repeat a
class within an image, scoring counts labelled items), denser
than the merged sample's 6.7 though below AICook's 11.8. The
model named only 6.4 items per image (766 / 120), against 11.2
on AICook and 14.9 on the merged set, and missed 658 of 1,031
labelled items. Recall 0.3618 is therefore genuinely far worse
than AICook's 0.7102 and the merged set's 0.6783 on this dataset
— or its label granularity/definitions (for example many small
or partly occluded annotated objects) differ in ways the summary
cannot separate from model performance. Either way, no
generalization claim survives this run: vision recall is
dataset-dependent and can collapse outside the AICook fridge.
Strict precision 0.4869 sits between the merged set's 0.3049 and
AICook's 0.7461; 315 of 393 strict false positives were outside
this dataset's vocabulary. Vocabulary precision 0.8271 is below
AICook's 0.9517 and above the merged set's 0.6974. Headline
figures above remain the AICook run's; this section is a
generalization check that the model largely failed, not a
replacement estimate. Per-image rows remain on the owner's
machine.


## Canonical-name prompt re-run (Dec 28, 2026, partial)

Owner updated `VISION_SYSTEM_PROMPT` to encourage simple canonical
ingredient names (plainest common food name; drop brand, packaging/
container, colour and descriptive adjectives unless they distinguish
a different food; do not merge distinct foods) and re-ran both
120-image stratified fresh evaluations.

fridge-object (120/120 completed): counts tp=375, fp strict=373,
fp vocab=83, fn=656. Micro strict precision 0.5013 [share of all
named items labelled; was 0.4869], recall 0.3637 [share of labelled
items named; was 0.3618], F1 0.4216 [combined score; was 0.4151].
Micro vocab precision 0.8188 [share of named items within the
dataset vocabulary labelled; was 0.8271], recall 0.3637, F1 0.5037
[was 0.5034]. Macro strict 0.4956/0.3574/0.3875; macro vocab
0.7712/0.3574/0.4508. Median latency 2304.26 ms [typical call time].

AICook: **incomplete** — stopped at 103/120 with
`RuntimeError: vision unavailable (no key / API error)`; checkpoint
saved on the owner's machine and no final AICook report was written,
so there is no AICook comparison for this prompt yet.

Honest reading: the fridge-object gain is tiny (+2 true positives,
recall +0.0019, strict precision +0.0144, vocab precision -0.0083)
and within one-run noise; it does not fix the recall collapse
(0.3637 vs AICook headline 0.7102). The prompt is kept locally
pending the AICook re-run to check it does not regress the headline
dataset; headline figures remain the earlier AICook run's.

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
is now committed in this reports folder (received Dec 31, 2026;
1,226 lines, 120 rows). Validated before committing: row sums
tp=1039, fp strict=267, fp vocab=75, fn=376 match this Dec 31
calibration run exactly (not the Dec 29 headline counts
1041/244/68/374, whose per-image rows remain owner-local); rows
carry only a truncated SHA-256 image-id hash plus tp/fp/fn and
expected/predicted counts -- no filenames, no item names
(pseudonymous: a dataset holder could hash known filenames and
match rows back). Per-image bootstrap 95% cis (1,000 resamples, seed 42, embedded in the file): strict precision [0.7755, 0.8134], vocabulary precision [0.9164, 0.9465], recall [0.7160, 0.7519], strict f1 [0.7456, 0.7800], vocabulary f1 [0.8051, 0.8355]. An independent 10,000-resample
recompute gave near-identical intervals. AI probe still pending
Render resume Jan 1, 2027.

Region/crop experiment (`eval_vision_regions.py`, fridge-object,
120 images) was started Dec 31, 2026 and stopped after 36s with
`vision unavailable` — Gemini quota exhausted by the preceding
96-call variability run. No region result exists; single-image
figures above stand, and fridge-object recall 0.3831 is unchanged
until a quota-available region run completes.
