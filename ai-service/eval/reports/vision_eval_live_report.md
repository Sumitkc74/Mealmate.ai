# Pantry-vision live evaluation (AICook, Dec 27, 2026)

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
