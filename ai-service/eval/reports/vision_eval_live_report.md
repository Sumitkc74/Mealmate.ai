# Pantry-vision evaluation (real fridge photos)

Mode: **live** — Live Gemini vision via app.vision.parse_image (same logic as POST /pantry/vision).

Dataset: AICook v1 (516 real fridge photos, 30 classes, MIT); sample 30 images (seed 42).

- Micro precision (strict) 0.7601 [share of all named items that are labelled], recall 0.7093 [share of labelled items named], F1 0.7338
- Micro precision (30-class vocabulary only) 0.9569, F1 0.8147 [ignores correctly named items outside the 30 labelled classes]
- Macro recall 0.7072 [per-image mean], macro F1 (vocabulary) 0.8107
- Median latency 2303.56 ms

Limits: one fridge, fixed camera, 30 classes (AICook); ground truth has no items outside those classes, so strict precision understates correctness. Live run (owner): `python eval/eval_vision.py --live --confirm-quota` (default 30 calls, hard cap 60, 5 s pacing).
