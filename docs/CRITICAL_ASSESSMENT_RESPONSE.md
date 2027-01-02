# Critical assessment — verification and response (Dec 27, 2026)

Response to the strict external assessment (overall 8.2/10). Policy
adopted: **stop adding features**; work only on correctness,
measurable AI improvement, and validation. Each claim checked
against code/reports/live health, not accepted on assertion.

## Claim-by-claim verdict

| Claim | Verdict | Evidence |
|---|---|---|
| Relaxed results labelled exact | Was true; fixed in the 19-point batch | `searchClassification.ts` + regression tests: no "Exact matches" heading when every result was relaxed |
| Semantic search only +2.4pp P@5 over keyword | True, and not statistically distinguishable | `baseline_compare_report.md`: semantic−keyword P@5 +0.0187, 95% CI [−0.0267, 0.0667], p=0.45. After Holm correction across 16 comparisons, only hybrid RRF−keyword MRR survives (+0.0919, raw p=0.0011, Holm p=0.0176); hybrid P@5 (raw p=0.0078, Holm p=0.1170) is suggestive, not established |
| Similar-recipe ceiling-normalized P@5 49.92% | Outdated | Current run 0.5814 [share of the maximum the label sizes allow], Hit@5 0.9762, 42 cases (`ai_eval_report.md`). Still the weakest retrieval task |
| Vision misses ~29% of labelled ingredients | True | 120-image AICook: recall 0.7102 [share of labelled items named], strict precision 0.7461 [all named items counted] / vocabulary precision 0.9517 [only the 30 labelled classes counted]. One fridge, fixed camera — generalization unproven |
| Author-generated labels, no independent evaluators | True, blocked | Single-rater disclosed everywhere; needs people, cannot be fixed in code |
| Intermittent AI unavailability | True | Live health Dec 27, 2026: uptime ok 96% [share of samples fully working], core 100%, 4 AI-unavailable incidents in the sample window; free-tier spin-down. Mitigations in place: wake-on-load, bounded retries, keyword fallback, honest degraded status. Real fix is paid always-on hosting — owner's cost decision |
| No production-usage evidence | True | No real-user cohort; demo/test/owner never counted as users |
| Metrics duplicated/hardcoded | Partly fixed | Evaluation page metrics now generated from report artifacts (`evalMetrics.generated.json`); README/About still hand-maintained snapshots, dated |
| Branch coverage below 70% backend/AI | True as last measured | AI branches 68.09%; server branches ~69% (dated snapshot in README/`COVERAGE.md`) |
| Guest demo does not showcase Gemini | Was misleadingly labelled; fixed | The generative guest demo always called the real LLM (fallback replies rejected server-side) but was labelled only "AI". Now labelled "Try live Gemini" / "Demo · live Gemini answer, limited daily". The separate local TF-IDF demo remains labelled as local ranking |
| Core journey competes with secondary features | Partly true; trimmed | Home hero already leads with pantry → plan → shop; duplicate "Why it helps" card section (repeating the workflow steps) removed |
| Overengineering | Partly conceded | Each component's justification and cost: `ARCHITECTURE_TRADEOFFS.md`. Collaborative filtering has no real interaction data and is not claimed as effective |

## What genuinely remains (not code-fixable here)

1. Independent human evaluators and real-user usability testing.
2. Vision generalization: photos from other kitchens/cameras/lighting.
3. Production availability: paid always-on hosting decision.
4. Independent security/accessibility audits.
5. Demonstrated user outcomes (planning time, food waste).

## Standing rule from this assessment

No new features. New work must be correctness, a measured AI
improvement against a baseline with intervals, or validation.

## Second critical review (8.5/10, through 7ba792d) — 17-point triage

**6 done, 5 partial, 6 blocked.**

Done: (2) nutrition validated vs USDA SR Legacy (175 exact entries,
calories median error 0.0%; library stated values remain the ceiling);
(3) corruption detection quantity_x10 50%→93.8%, salt 45.1%→100%,
servings 20.7%→93.9%, clean false flags 0/82; (8) hybrid RRF was
eval-only, now production `POST /search` (P@5 0.4027 on eval corpus);
(13) README/coverage docs; (14) "under 20" exclusive end-to-end;
(15) generated metrics `--check` + CI test. Plus Holm correction:
only hybrid−keyword MRR survives 16 comparisons.

Partial: (5) vision recall/strict precision — category-checklist
prompt measured fresh Dec 27, 2026, worse (recall 0.6834 vs
0.7102, strict precision 0.6962 vs 0.7461), reverted; no measured
improvement; (9) authenticated E2E
expanded server-side (cookie session, ownership), browser signed-in
journey still mocked/guest. Done since: (10) Gemini verifier live
Dec 27, 2026 — full 60/60, 44 calls, tp=23 fp=1 (alg-05) fn=0,
precision 0.9583 / recall 1.0; (11) variability live — 2x48
(96 calls), 43/48 each, mean 0.8958, stdev 0.0, flipping 0,
unanimous fails plan-04, plan-10, gen-03, gen-05, gen-09;
(12) gen-05 resolved — scorer flagged "* 100g tofu, crumbled"
(tofu allowed, descriptor gap), fixed + regression test.

Blocked (need people/money/data): (1) AI availability — paid
always-on hosting decision; (4) multi-kitchen vision photos —
second dataset run Dec 28, 2026 (Fridge detection merged v1, 120
images, 0 duplicates vs AICook): recall 0.6783, vocabulary
precision 0.6974, strict 0.3049, but labels sparse (6.7/image)
and provenance/multi-kitchen unproven, so still not proven
multi-kitchen evidence; third dataset Dec 28, 2026
(fridge-object v1, dense labels 10.44 annotations/image, 120
images, 0 duplicates vs both earlier sets): recall collapsed to
0.3618 [share of labelled items named], strict precision 0.4869,
vocabulary precision 0.8271 — sparse labels do not explain it,
so vision generalization is worse than the AICook headline
suggests and still not proven multi-kitchen; canonical-name prompt
re-run Dec 28, 2026 gave only a tiny fridge-object gain (recall
0.3618->0.3637, strict precision 0.4869->0.5013, vocab precision
down) and its AICook re-run stopped incomplete at 103/120, so no
headline comparison yet;
(6) independent evaluators; (7) unseen independently labelled cases;
(16) real-user usability; (17) independent security/accessibility.

## Dec 28, 2026 vision/dashboard review — triage

Done locally: (1) dataset-specific vocabulary scorer — vocabulary
loaded from each dataset's COCO categories/YOLO names, synonym/
plural folds only into that vocabulary, checkpoint schema v3
includes vocabulary, unit tests cover non-AICook classes (tofu/
yogurt/egg/prawn), precision numerator is in-vocabulary tp so it
cannot exceed 1, macro vocabulary precision excludes undefined
denominators; (3) dashboard generated from report artifacts now
includes verifier, variability 43/48, and cross-dataset vision;
(4) benchmark explicitly described everywhere as image-level
ingredient classification, not object detection/quantity/inventory;
(6) reproducibility metadata (dataset/provenance, model, prompt
hash, eval commit, seed, vocabulary, normalization, planned/
completed/failed, bootstrap CIs); CI regression gates script +
client-test wiring + docs; README aligned.

Partial: (2) canonical prompt — fridge-object gain negligible
(+2 tp) and AICook regression run incomplete 103/120 (quota);
prompt kept pending that run, not adopted as proven. Cross-dataset
strict/recall provisional. (5) AI availability — sampled health
checks only; periodic end-to-end probes would spend quota and need
owner decision. Recalculation of cross-dataset vocabulary metrics
is impossible: all datasets shared one checkpoint file, each
`--fresh` run overwrote the previous dataset's predictions, and no
per-case rows survive for Fridge detection merged or fridge-object
(checked Dec 28, 2026; only the interrupted AICook 103/120
checkpoint remains). Vocabulary figures stay withdrawn; corrected
cross-dataset figures need fresh live runs. Checkpoints are now
per-dataset (`vision_eval_live_<dataset>_checkpoint.json`, AICook
legacy filename kept) with a regression test.

Blocked: independent annotators/evaluators, genuinely different
kitchen/camera/lighting photos with documented provenance,
real-user usability, complete prompt regression until quota resets.

## Dec 29, 2026 update
Corrected-vocabulary fresh runs completed 120/120 all datasets:
AICook strict 0.8101 / vocab 0.9387 / recall 0.7357 (31 classes);
merged strict 0.3549 / vocab 0.8348 / recall 0.7307 (23 classes,
sparse labels); fridge-object strict 0.5563 / vocab 0.7208 /
recall 0.3831 (62 classes, recall collapse remains). Canonical
prompt AICook regression now complete but confounded with scorer
change; gain not proven. Historical Dec 28 vocab figures remain
withdrawn, superseded. AI probe Dec 29 failed HTTP 503 against a
local server that was not running — not a live probe, production
availability still unproven by probe.
Partial: prompt gain confounded, fridge-object recall, probe live.
Blocked: proven multi-kitchen provenance, people-dependent items.

## Dec 30, 2026 update — independent evaluator

Independent relevance evaluation is no longer fully blocked: Binish
Kunwar (independent of the author) rated a blind 333-row sheet over
75 searches on Dec 30, 2026 — agreement 0.7958 with expected labels
(265/333), kappa 0.5907, independent precision@5 0.5191; agreement
with the author 0.8611 (124/144 overlap rows), kappa 0.6965. See
`ai-service/eval/reports/independent_human_eval_results.md`. Still
partial: one evaluator, not a panel, expected labels author-written.
Real-user usability testing and independent security/accessibility
audits remain blocked on people.

## Dec 30, 2026 update — recall-prompt A/B reverted

Recall revision measured 120/120 on fridge-object (resumed 97/120)
and AICook (fresh), prompt sha256 cfc846d3...: fridge-object recall
0.3831->0.4006 but strict precision 0.5563->0.5092 (-0.0471) and
strict F1 0.4538->0.4484; AICook recall 0.7357->0.7512 but strict
precision 0.8101->0.7892 and strict F1 0.7711->0.7697. Per the
pre-set decision rule the prompt was reverted to the Dec 29 baseline
and Dec 29 figures remain the headline. Calibration: confidence is
overconfident / poorly calibrated (AICook 0.6-0.8 bin 0.3692
labelled, 0.8-1.0 bin 0.8193; fridge-object partial 23/120 rows) —
uncalibrated flag only, not a probability.
Partial: fridge-object recall collapse, live AI probe (Render Jan 1).
Blocked: proven multi-kitchen provenance, usability/audits (people).

## Dec 30, 2026 update — review batch (8.9/10)

- Rate limiter: fallback buckets now expire/prune and are capped
  (10,000); outage hits reconcile into Mongo once on recovery;
  concurrency + recovery tests added. Mongo-backed global limiting
  still adds a DB write per API write request — latency not yet
  measured against production (Render suspended until Jan 1, 2027).
- Gates version-bound: model, prompt sha256 + prompt source hash
  recomputed from vision.py, scorer version, dataset manifest;
  cross-dataset vision floors added (merged + fridge-object
  strict/recall/vocab). Prompt edit now fails gates until re-run.
- 68 independent disagreements analysed
  (`independent_disagreement_analysis.md`): 45 narrow-label/vague
  query, 23 strict dish-form. No ranking change — would overfit
  one evaluator; labelling guideline is the fixable item.
- Per-image anonymized rows + bootstrap CIs: harness writes them,
  Dec 29 rows are owner-local and not published (not fabricated);
  aggregate Wilson CIs recorded in vision results JSON instead.
Partial: limiter DB latency (Render Jan 1), per-image publish
(owner-local file not committed).
Blocked: Render Jan 1 probe, quota, people (2nd evaluator,
usability, audits, multi-kitchen provenance).

## Dec 31, 2026 update — retained-prompt calibration

AICook fresh 120/120 on the retained Dec 29 prompt (sha256
401f7908...): strict precision 0.7956, recall 0.7343, counts
tp=1039 fp strict=267/fp vocab=75 fn=376 — close to the Dec 29
headline, which stays. Calibration bins: 0.3-0.6: 0/1 labelled,
0.6-0.8: 5/15 (0.3333), 0.8-1.0: 1034/1290 (0.8016), matching the
reverted-prompt bins, so the uncertain threshold is raised
0.6 -> 0.8 (only 16/1306 predictions below it; sub-0.8 evidence
thin; confidence still an uncalibrated flag). Per-image anonymized
file `vision_eval_live_per_image_anonymized.json` was written
owner-local and was not committed in that batch (received and
committed later Dec 31, 2026 — see variability update below).
Partial: limiter DB latency / live AI probe (Render Jan 1).
Blocked: Render Jan 1 probe, people (2nd evaluator, usability,
audits, multi-kitchen provenance).

## Dec 31, 2026 update — assistant variability re-run

Live variability on 71407a7 (after assistant self-checks df1e3db):
2x48, 96 calls, 45/48 each repeat, mean 0.9375 [average share
passing per repeat], stdev 0.0, flipping 0; unanimous fails
plan-05, plan-09, gen-01 (dietary_allergen 4,
invented_ingredients 2). Up from 43/48 (mean 0.8958) Dec 27, 2026,
but the failing set changed entirely — directional stability
signal, not proof of improvement; author-labelled, temperature 0,
2 repeats only.
Region/crop fridge-object run started Dec 31, 2026, stopped after
36s on exhausted Gemini quota (after the 96 variability calls) —
no region result; fridge-object recall 0.3831 unchanged.
Per-image anonymized file received and committed locally
(`vision_eval_live_per_image_anonymized.json`, 120 rows; sums
1039/267/75/376 validate against the Dec 31 calibration run, not
the Dec 29 headline; hash+counts only, no filenames/items).
Bootstrap 95% CIs: strict precision [0.7755, 0.8134], vocabulary
precision [0.9164, 0.9465], recall [0.7160, 0.7519], strict F1
[0.7456, 0.7800]. Dec 29 headline per-image rows remain
owner-local.
Partial: region/crop measurement (quota), Dec 29 per-image rows,
limiter DB latency.
Blocked: Gemini quota (region run),
people (2nd evaluator, usability, audits, multi-kitchen
provenance).
Live AI probe done Jan 1, 2027 (~23:13 PST): one production
Gemini call answered end-to-end in 25,895 ms, exit 0, no retries
(see docs/PERFORMANCE_RELIABILITY.md). One call proves inference
answered that night, not a reliability rate.
