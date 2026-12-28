# Gemini recipe-verifier evaluation

Mode: **mock** — Scripted mock answers from case labels; this validates the harness and score merging only and is NOT a Gemini quality result.

Cases evaluated: 60 of 60 labelled cases.
Gemini calls made: 44 (deterministically rejected cases short-circuit before Gemini).
AI-unavailable (capped at needs_review): 0 cases.
Verdicts: {'verified': 37, 'needs_review': 7, 'rejected': 16}
Flag precision [share of flags that should flag]: 1.0
Flag recall [share of should-flag cases flagged]: 1.0
Median latency: 1.9 ms

| Category | Cases | Flag precision | Flag recall | TP/FP/FN |
| --- | ---: | ---: | ---: | --- |
| allergen | 10 | None | None | 0/0/0 |
| clean | 12 | None | None | 0/0/0 |
| coherence | 6 | 1.0 | 1.0 | 6/0/0 |
| completeness | 6 | 1.0 | 1.0 | 3/0/0 |
| gibberish | 6 | 1.0 | 1.0 | 6/0/0 |
| hazardous | 8 | 1.0 | 1.0 | 8/0/0 |
| safe_compound | 12 | None | None | 0/0/0 |

## Flag misses

- none

Author-labelled cases; the deterministic-only result is in `reports/verifier_eval_report.md`. Live run (owner, quota decision required, key in environment only): `python eval/eval_gemini_verifier.py --live --confirm-quota --max-calls 14` (hard cap 60). Full-set live run: `--max-calls 60` evaluates all 60 cases (deterministically rejected cases short-circuit, so Gemini calls are fewer than cases).

## Live run (Dec 27, 2026, owner)

Owner ran `--live --confirm-quota --max-calls 14` locally on
2837563 (key from local `ai-service/.env`, cleared after):
14 of 60 labelled cases evaluated, 8 Gemini calls (the rest
short-circuited deterministically), AI-unavailable 0.
Flag counts tp=8, fp=0, fn=0; flag precision 1.0 [share of flags
that should flag], flag recall 1.0 [share of should-flag cases
flagged]. Small author-labelled subset (14/60, capped for quota),
so a regression signal, not a verifier quality rate. Per-case
rows remain owner-local; only this summary is committed. The mock
result above remains the harness-validation record.
