# Repeated-run variability (expanded AI evaluation)

Mode: **mock** (mock_harness_validation) — Deterministic mock provider: repeats are identical by construction, so zero spread validates the statistics only and is NOT a model-variability result.

Repeats completed: 3 of 3 requested, 48 cases per repeat (of 48 in the dataset), 144 provider calls (mock template, no quota).

| Repeat | Passed | Pass rate | Failed cases |
| ---: | ---: | ---: | --- |
| 1 | 48/48 | 1.0 | none |
| 2 | 48/48 | 1.0 | none |
| 3 | 48/48 | 1.0 | none |

Pass rate mean [average across repeats]: 1.0
Pass rate sample stdev [spread across repeats; None means a single repeat, no spread estimate]: 0.0
Pass rate min/max/range: 1.0 / 1.0 / 0.0
Unanimous pass: 48 cases; unanimous fail: 0; flipping (pass some repeats, fail others): 0.

## Flipping cases

- none

## Failed-check frequency (across repeats)

- none

| Kind | Cases | Mean pass rate | Flipping |
| --- | ---: | ---: | --- |
| chat_grounding | 12 | 1.0 | none |
| meal_plan | 12 | 1.0 | none |
| pantry_photo | 12 | 1.0 | none |
| recipe_generation | 12 | 1.0 | none |

Single-run live numbers elsewhere (e.g. 47/48) carry no spread estimate until this harness is run live. Live run (owner, quota decision required, key in environment only): `python eval/eval_variability.py --live --confirm-quota` (default 3 repeats x 12 cases = 36 calls, hard cap 96). Full-dataset live run within the hard cap: `--repeats 2 --cases 48 --max-calls 96` (2 x 48 = 96 calls; every case covered, spread from 2 repeats only).

## Live run (Dec 27, 2026, owner)

Owner ran `--live --confirm-quota` locally on 2837563 (key from
local `ai-service/.env`, cleared after): status measured_live,
3 of 3 repeats, 12 cases per repeat (36 calls). Pass-rate mean
0.9167 [average share of cases passing per repeat; i.e. 11 of 12
each repeat], sample stdev 0.0 [spread across repeats -- none
observed], flipping cases 0 [no case passed some repeats and
failed others]. Temperature 0, 12-case subset, so this shows
stability on that subset, not a general pass rate; the failing
case is not named in the committed summary. Per-case rows remain
owner-local. The mock result above remains the
harness-validation record.
