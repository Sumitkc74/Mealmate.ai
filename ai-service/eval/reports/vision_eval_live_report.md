# Pantry-vision live evaluation (AICook, Dec 27, 2026)

Owner ran `eval/eval_vision.py --live --confirm-quota` locally with
`GEMINI_VISION_MODEL=gemini-3.5-flash-lite` on a deterministic
30-image sample (seed 42) of AICook v1 — 516 real fridge photos,
30 ingredient classes, MIT licence (Karel Cornelis, Roboflow
Universe `karel-cornelis-q2qqg/aicook-lcv4d`; images not committed).
Scored through the same `app.vision.parse_image` logic as
`POST /pantry/vision`.

- Images evaluated: 30
- Precision (micro_vocab) 0.9569 [share of named items, within
  AICook's 30-class vocabulary, that were actually labelled]
- Recall (micro_vocab) 0.7093 [share of labelled items that were
  named — about 29% of labelled items were missed]
- F1 (micro_vocab) 0.8147 [combined precision/recall score]

Limits: one fridge, fixed camera, 30 classes, 30 images, one run.
Micro_vocab filters named items to the 30 labelled classes, so
correctly named items outside that vocabulary do not count against
precision; strict precision was not reported for this run.
Per-image rows remain on the owner's machine; only this summary is
committed. A regression signal, not general fridge performance.
