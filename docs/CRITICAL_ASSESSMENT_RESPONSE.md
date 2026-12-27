# Critical assessment — verification and response (Dec 27, 2026)

Response to the strict external assessment (overall 8.2/10). Policy
adopted: **stop adding features**; work only on correctness,
measurable AI improvement, and validation. Each claim checked
against code/reports/live health, not accepted on assertion.

## Claim-by-claim verdict

| Claim | Verdict | Evidence |
|---|---|---|
| Relaxed results labelled exact | Was true; fixed in the 19-point batch | `searchClassification.ts` + regression tests: no "Exact matches" heading when every result was relaxed |
| Semantic search only +2.4pp P@5 over keyword | True, and not statistically distinguishable | `baseline_compare_report.md`: semantic−keyword P@5 +0.0187, 95% CI [−0.0267, 0.0667], p=0.45. Hybrid RRF−keyword is significant (+0.04, p=0.0078; MRR +0.0919, p=0.0011) — the defensible claim is hybrid, not semantic alone |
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
